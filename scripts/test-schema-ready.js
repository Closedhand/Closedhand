const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const fresh = () => { delete require.cache[require.resolve("../webapp/schema-ready")]; return require("../webapp/schema-ready"); };

test("the webapp knows the newest database update, which it is built without", () => {
  const newest = fs.readdirSync(path.join(root, "migrations")).filter((f) => /^\d{3}_.*\.sql$/.test(f)).sort().at(-1);
  assert.equal(fresh().NEWEST, newest, "webapp/schema-ready.js NEWEST must name the newest file in migrations/");
});

test("the webapp's work at start waits until the bot has brought the database up to date", async () => {
  const { schemaReady, NEWEST } = fresh();
  // Each round: not answering, then no table yet, then part way, then up to date.
  const rounds = [new Error("connect ECONNREFUSED"), "no table", "030_hybrid_lexical_search.sql", NEWEST];
  const asked = [];
  const pool = { query: async (sql) => {
    asked.push(sql);
    if (/to_regclass/.test(sql)) {
      const now = rounds[0];
      if (now instanceof Error) throw rounds.shift();
      if (now === "no table") { rounds.shift(); return { rows: [{ made: false }] }; }
      return { rows: [{ made: true }] };
    }
    return { rows: [{ latest: rounds.shift() }] };
  } };
  assert.equal(await schemaReady(pool, { every: 1 }), true);
  assert.equal(asked.filter((q) => /FROM schema_migrations/.test(q)).length, 2, "the table is read only once it exists, so the database logs no error");
  // Once up to date, everything after goes at once.
  const before = asked.length;
  assert.equal(await schemaReady(pool, { every: 1 }), true);
  assert.equal(asked.length, before);
});

test("a database that stays behind holds the webapp only so long, and the hosted one not at all", async () => {
  assert.equal(await fresh().schemaReady(null), true);
  const pool = { query: async () => ({ rows: [{ latest: "030_hybrid_lexical_search.sql" }] }) };
  assert.equal(await fresh().schemaReady(pool, { every: 1, limit: 20 }), false);
});

test("phone access and the dashboard's start-up work wait for it; pages are served meanwhile", () => {
  const server = fs.readFileSync(path.join(root, "webapp/server.js"), "utf8");
  assert.match(server, /schemaReady\(supabase\._pool\)\.then\(\(\) => phoneAccess\.boot\(\)\);/);
  assert.doesNotMatch(server, /^phoneAccess\.boot\(\);/m);
  assert.match(server, /const server = app\.listen\([^\n]+async \(\) => \{\n(\s+\/\/.*\n)*\s+await schemaReady\(supabase\._pool\);/);
});
