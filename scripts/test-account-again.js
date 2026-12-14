// After "Delete my account", "Set up Closedhand again" opens setup without the
// app restarting. The account's row was gone and nothing put it back (the id
// was remembered), so every table that needs the account refused the new
// setup's rows. Setup now puts the row back (lib/admin.js ensureProfile), and
// only setup does, so work left over from the deleted account writes nothing.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const root = path.join(__dirname, "..");

function admin(profiles) {
  const query = (table) => {
    const q = {
      _f: null,
      select() { return q; }, order() { return q; }, limit() { return q; },
      maybeSingle: async () => ({ data: [...profiles][0] ? { id: [...profiles][0] } : null }),
      upsert: async (row, opts) => { if (!(opts?.ignoreDuplicates && profiles.has(row.id))) profiles.add(row.id); return { error: null }; },
    };
    assert.equal(table, "profiles");
    return q;
  };
  const sandbox = { module: { exports: {} }, process: { env: {} }, require: (n) => { assert.equal(n, "./db"); return { supabase: { from: query } }; } };
  vm.runInNewContext(fs.readFileSync(path.join(root, "lib/admin.js"), "utf8"), sandbox);
  return sandbox.module.exports;
}

test("setting up again after a deletion puts the account's row back under the same id", async () => {
  const profiles = new Set();
  const a = admin(profiles);
  const id = await a.ensureAdmin();
  assert.ok(profiles.has(id));
  profiles.delete(id); // Delete my account
  assert.equal(await a.ensureAdmin(), id, "the id is remembered, and nothing comes back by itself");
  assert.equal(profiles.has(id), false);
  assert.equal(await a.ensureProfile(), id);
  assert.ok(profiles.has(id));
});

test("setup is where the row comes back, and the two copies of admin.js match", () => {
  const server = fs.readFileSync(path.join(root, "webapp/server.js"), "utf8");
  const route = server.slice(server.indexOf('app.get("/setup", async'), server.indexOf('assets.sendPage(res, "setup.html")'));
  assert.match(route, /await require\("\.\/admin"\)\.ensureProfile\(\);/);
  assert.equal(fs.readFileSync(path.join(root, "lib/admin.js"), "utf8"), fs.readFileSync(path.join(root, "webapp/admin.js"), "utf8"));
});
