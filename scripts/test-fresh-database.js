// A database that starts empty (Railway's, a managed Postgres) gets the whole
// schema from the bot, as Docker's first-start scripts give it: the baseline,
// then every runner-managed migration, and nothing twice.
// Run: DATABASE_URL=postgres://... (with pgvector) node --test scripts/test-fresh-database.js
const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { Pool } = require("pg");
const { runPendingMigrations, _internals } = require("../lib/migrations");

let pool;
before(async () => {
  pool = new Pool({ connectionString: process.env.DATABASE_URL });
  // It empties the database it is given, so it stops at one that holds anyone.
  const { rows: [had] } = await pool.query("SELECT to_regclass('public.profiles') IS NOT NULL AS yes");
  if (had.yes && (await pool.query("SELECT 1 FROM public.profiles LIMIT 1")).rows.length) {
    await pool.end(); pool = null;
    throw new Error("This database holds someone's Closedhand. Give the test an empty one: it deletes everything first.");
  }
  await pool.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public");
});
after(async () => { await pool?.end(); });

const tables = async () => (await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_schema = 'public'")).rows[0].n;

test("an empty database gets the baseline and every migration, once", async () => {
  assert.equal(await tables(), 0);
  await runPendingMigrations(pool);
  assert.ok((await pool.query("SELECT to_regclass('public.profiles') IS NOT NULL AS ok")).rows[0].ok, "baseline tables exist");
  const managed = fs.readdirSync(path.join(__dirname, "..", "migrations")).filter(_internals.runnerManaged).sort();
  const applied = (await pool.query("SELECT filename FROM schema_migrations ORDER BY filename")).rows.map(r => r.filename);
  assert.deepEqual(applied, managed, "every runner-managed migration is recorded");
  const count = await tables();
  await runPendingMigrations(pool);
  assert.equal(await tables(), count, "a second boot changes nothing");
});

test("a database that already has the schema is left as it is", async () => {
  await pool.query("CREATE TABLE IF NOT EXISTS marker (id int)");
  await _internals.ensureBaseline(pool);
  assert.ok((await pool.query("SELECT to_regclass('public.marker') IS NOT NULL AS ok")).rows[0].ok);
});

test("files kept in the database: saved, read back, replaced and removed, and paths can't climb out", async () => {
  const { createPgStorage } = require("../lib/storage-driver-pg");
  const files = createPgStorage({ pool, baseUrl: "https://example.test" }).from("attachments");
  assert.equal((await files.upload("u1/note.txt", Buffer.from("first"), { contentType: "text/plain", upsert: true })).error, null);
  assert.equal((await files.upload("u1/note.txt", Buffer.from("second"), { contentType: "text/plain", upsert: true })).error, null);
  const got = await files.download("u1/note.txt");
  assert.equal(Buffer.from(await got.data.arrayBuffer()).toString(), "second");
  assert.equal(got.data.type, "text/plain");
  assert.equal((await files.download("u1/missing.txt")).error.message, "Object not found");
  for (const bad of ["../logos/x", "/abs", "a//b", "a/./b", ""]) assert.match((await files.upload(bad, Buffer.from("x"))).error.message, /Invalid/, bad);
  await files.remove(["u1/note.txt"]);
  assert.equal((await files.download("u1/note.txt")).error.message, "Object not found");
  // A deleted account's folder goes whole, and nothing that only starts the
  // same ("u10", "u1_x": the _ is no wildcard).
  for (const key of ["u1/a.pdf", "u1/whatsapp-files/wa-1.json", "u10/b.pdf", "u1_x/c.pdf", "u1x/d.pdf"]) await files.upload(key, Buffer.from("x"));
  assert.equal((await files.removeFolder("u1")).error, null);
  const left = (await pool.query("SELECT key FROM storage_objects WHERE bucket = 'attachments' ORDER BY key")).rows.map((r) => r.key);
  assert.deepEqual(left, ["u10/b.pdf", "u1_x/c.pdf", "u1x/d.pdf"]);
  assert.match((await files.removeFolder("")).error.message, /Invalid/);
  assert.match((await files.removeFolder("../x")).error.message, /Invalid/);
  assert.equal(createPgStorage({ pool }).from("logos").getPublicUrl("a.svg").data.publicUrl, "/storage/logos/a.svg");
});

test("the word search finds the words inside an email or web address, not the mail provider's", async () => {
  // Invented items: an agency's address and its site, each alone in a message,
  // and an email whose only addresses are in its From and To lines.
  const me = "33333333-3333-3333-3333-333333333333";
  await pool.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING", [me]);
  await pool.query(`INSERT INTO data_cache (user_id, source, type, external_id, data, received_at) VALUES
    ($1, 'whatsapp', 'message', 'wa-1', $2, now()), ($1, 'whatsapp', 'message', 'wa-2', $3, now()), ($1, 'gmail', 'email', 'e-1', $4, now())`,
    [me, { text: "office@harbour-homes.example" }, { text: "https://www.harbour-homes.example/team" }, { from: "Sam Fixture <sam.fixture@gmail.com>", to: "me@outlook.com", body: "See you Friday" }]);
  const found = async (words) => (await pool.query("SELECT external_id FROM search_data_cache_lexical($1, $2, 20)", [me, words])).rows.map((r) => r.external_id).sort();
  assert.deepEqual(await found(["harbour", "homes"]), ["wa-1", "wa-2"], "the agency by its name, from its address and its link");
  assert.deepEqual(await found(["office@harbour-homes.example"]), ["wa-1"], "the whole address still");
  assert.deepEqual(await found(["gmail"]), [], "a free mail provider's name says nothing about whose address it is");
  assert.deepEqual(await found(["www"]), []);
  assert.deepEqual(await found(["fixture"]), ["e-1"], "the sender by name, as before");
});

// Mail search ranked all of a person's mail whatever stretch was asked, and a
// draft saved minutes earlier lost to older mail by words and by meaning
// (migration 096). Invented mail: an old email full of the word, a new one
// with it once and a second piece.
test("both searches can rank a stretch of time by itself, and rank everything as before without one", async () => {
  const me = "44444444-4444-4444-4444-444444444444";
  await pool.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING", [me]);
  await pool.query(`INSERT INTO data_cache (user_id, source, type, external_id, data, received_at) VALUES
    ($1, 'gmail', 'email', 'old-1', $2, now() - interval '40 days'), ($1, 'gmail', 'email', 'new-1', $3, now() - interval '1 day')`,
    [me, { subject: "Proforma", body: "proforma proforma proforma proforma" }, { subject: "Holding reply", body: "the proforma follows" }]);
  const vec = (a, b) => "[" + [a, b].concat(Array(1534).fill(0)).join(",") + "]";
  const item = async (ext, v) => (await pool.query("INSERT INTO data_vectors (user_id, service, item_type, external_id, content, embedding) VALUES ($1, 'email', 'email', $2, $2, $3::vector) RETURNING id", [me, ext, v])).rows[0].id;
  await item("old-1", vec(1, 0));
  const newId = await item("new-1", vec(0.6, 0.8));
  await pool.query("INSERT INTO data_vectors (user_id, service, item_type, external_id, content, embedding, piece_of, source_metadata) VALUES ($1, 'email', 'email', 'new-1#1', 'new, piece 2', $2::vector, $3, $4)",
    [me, vec(0.8, 0.6), newId, { _piece_of: "new-1", _piece: 1 }]);
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const words = async (s) => (await pool.query("SELECT external_id FROM search_data_cache_lexical(match_user_id => $1, query_tokens => $2, match_count => 20, filter_type => 'email', filter_since => $3)", [me, ["proforma"], s])).rows.map((r) => r.external_id);
  const meaning = async (s) => (await pool.query("SELECT external_id FROM search_data_vectors(query_embedding => $1::vector, match_user_id => $2, match_threshold => 0.3, match_count => 10, filter_service => 'email', filter_since => $3)", [vec(1, 0), me, s])).rows.map((r) => r.external_id);
  assert.deepEqual(await words(null), ["old-1", "new-1"], "everything, the old one first by its words");
  assert.deepEqual(await words(since), ["new-1"], "the last 3 days only");
  assert.deepEqual(await meaning(null), ["old-1", "new-1#1", "new-1"], "everything, the old one first by meaning");
  assert.deepEqual(await meaning(since), ["new-1#1", "new-1"], "the last 3 days: the new one and its piece");
  assert.deepEqual((await pool.query("SELECT external_id FROM search_data_cache_lexical($1, $2, 20, 'email')", [me, ["proforma"]])).rows.map((r) => r.external_id), ["old-1", "new-1"], "callers that pass no stretch work as before");
  await pool.query("DELETE FROM data_vectors WHERE user_id = $1", [me]);
  await pool.query("DELETE FROM data_cache WHERE user_id = $1", [me]);
  await pool.query("DELETE FROM profiles WHERE id = $1", [me]);
});

// "Delete account" and "Wipe all data" kept their lists of tables by hand, and
// both fell behind the schema: goals, pages made in chat, how far back mail
// was read and what the person pays for outlived a deleted account.
test("an account's rows go from every table that has them, whatever order they point to each other in", async () => {
  const wipe = require("../webapp/account-wipe");
  await pool.query(`DROP SCHEMA IF EXISTS wipetest CASCADE; CREATE SCHEMA wipetest;
    CREATE TABLE wipetest.people (id text PRIMARY KEY);
    CREATE TABLE wipetest.jobs (id serial PRIMARY KEY, user_id text NOT NULL);
    CREATE TABLE wipetest.papers (id serial PRIMARY KEY, user_id text NOT NULL, job_id int REFERENCES wipetest.jobs(id));
    CREATE TABLE wipetest.aims (id serial PRIMARY KEY, user_id uuid NOT NULL);
    CREATE TABLE wipetest.links (id serial PRIMARY KEY, user_id text NOT NULL);
    CREATE TABLE wipetest.settings (key text PRIMARY KEY, value text);
    CREATE VIEW wipetest.mine AS SELECT user_id FROM wipetest.jobs;
    INSERT INTO wipetest.jobs (user_id) VALUES ('u1'), ('u2');
    INSERT INTO wipetest.papers (user_id, job_id) VALUES ('u1', 1), ('u2', 2);
    INSERT INTO wipetest.aims (user_id) VALUES ('00000000-0000-4000-8000-000000000001');
    INSERT INTO wipetest.links (user_id) VALUES ('u1');
    INSERT INTO wipetest.settings VALUES ('theme', 'dark');`);
  const count = async (t, where = "") => (await pool.query(`SELECT count(*)::int AS n FROM wipetest.${t} ${where}`)).rows[0].n;
  assert.deepEqual(await wipe.userTables(pool, "wipetest"), ["aims", "jobs", "links", "papers"], "tables with a user_id, no views");

  // jobs cannot go while a paper points to it; papers comes later in the
  // alphabet, so the first pass fails on jobs and the second finishes it.
  const emptied = await wipe.wipeUser(pool, "u1", { schema: "wipetest", keep: new Set(["links", "aims"]) });
  assert.deepEqual(emptied.sort(), ["jobs", "papers"]);
  assert.equal(await count("jobs", "WHERE user_id = 'u1'"), 0);
  assert.equal(await count("papers", "WHERE user_id = 'u1'"), 0);
  assert.equal(await count("jobs", "WHERE user_id = 'u2'"), 1, "someone else's rows stay");
  assert.equal(await count("links"), 1, "what is kept stays");
  assert.equal(await count("settings"), 1);

  await wipe.wipeUser(pool, "00000000-0000-4000-8000-000000000001", { schema: "wipetest", keep: new Set(["jobs", "papers", "links"]) });
  assert.equal(await count("aims"), 0, "a uuid user_id too");

  // What cannot be emptied stops the run and is named.
  await pool.query(`CREATE TABLE wipetest.held (id serial PRIMARY KEY, job_id int REFERENCES wipetest.jobs(id)); INSERT INTO wipetest.held (job_id) VALUES (2)`);
  await assert.rejects(wipe.wipeUser(pool, "u2", { schema: "wipetest", keep: new Set(["papers", "links", "aims"]) }), /could not empty jobs/);
  await pool.query("DROP SCHEMA wipetest CASCADE");
});

test("the real schema: the tables that outlived a deleted account are found, and every table kept on a wipe exists", async () => {
  const wipe = require("../webapp/account-wipe");
  const found = new Set(await wipe.userTables(pool));
  for (const t of ["goals", "reports", "paying_for", "mail_coverage", "projects", "facts", "conversation_threads", "data_cache"]) assert.ok(found.has(t), `${t} is found`);
  for (const t of wipe.KEPT_ON_WIPE) assert.ok(found.has(t), `${t}, kept on a wipe, is a table with a user_id`);
  assert.ok(!found.has("profiles") && !found.has("schema_migrations"));
  // Deleting everything for a person the database has never seen changes
  // nothing and fails nowhere: every table takes the delete.
  const emptied = await wipe.wipeUser(pool, "00000000-0000-4000-8000-0000000000aa");
  assert.equal(emptied.length, found.size);
  await wipe.wipeShared(pool);
});

// The index sweep read every synced email and event whole, bodies and all, to
// learn their ids: about 1.9 GB held at once on the first sync after every
// start. It reads the ids alone.
test("once an account is deleted, nothing can write its rows again, in any table that holds an account's rows", async () => {
  // 2026-12-06: the mailbox backfill, running on in the bot after the account
  // was deleted, put its mail back into data_cache.
  const { rows: open } = await pool.query(`
    SELECT c.table_name AS t FROM information_schema.columns c
    JOIN information_schema.tables tb ON tb.table_schema = c.table_schema AND tb.table_name = c.table_name
    WHERE c.table_schema = 'public' AND c.column_name = 'user_id' AND c.data_type = 'uuid' AND tb.table_type = 'BASE TABLE'
      AND NOT EXISTS (SELECT 1 FROM pg_constraint k JOIN pg_attribute a ON a.attrelid = k.conrelid AND a.attnum = ANY (k.conkey)
        WHERE k.contype = 'f' AND k.confrelid = 'public.profiles'::regclass AND k.conrelid = ('public.' || quote_ident(c.table_name))::regclass AND a.attname = 'user_id')`);
  assert.deepEqual(open.map((r) => r.t), [], "every table with an account's id points at the account");
  const gone = "44444444-4444-4444-4444-444444444444";
  await pool.query("INSERT INTO profiles (id) VALUES ($1)", [gone]);
  await pool.query("INSERT INTO data_cache (user_id, source, type, external_id, data) VALUES ($1, 'gmail', 'email', 'e-gone', '{}')", [gone]);
  await require("../webapp/account-wipe").wipeUser(pool, gone);
  await pool.query("DELETE FROM profiles WHERE id = $1", [gone]);
  await assert.rejects(pool.query("INSERT INTO data_cache (user_id, source, type, external_id, data) VALUES ($1, 'gmail', 'email', 'e-late', '{}')", [gone]), /foreign key/);
  assert.equal((await pool.query("SELECT count(*)::int AS n FROM data_cache WHERE user_id = $1", [gone])).rows[0].n, 0);
});

test("which mail and events came from a connected account is read by id, never by reading them whole", async () => {
  const { createPgClient } = require("../lib/db-driver-pg");
  const { cloudMessageIds, cloudEventUids } = require("../lib/services/cloud-ids");
  const user = "00000000-0000-4000-8000-0000000000c1";
  await pool.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING", [user]);
  const put = (source, type, ext, data) => pool.query("INSERT INTO data_cache (user_id, source, type, external_id, data) VALUES ($1, $2, $3, $4, $5)", [user, source, type, ext, JSON.stringify(data)]);
  const body = "x".repeat(20000);
  await put("gmail", "email", "g1", { messageId_header: "<one@example.com>", id: "g1", body });
  await put("gmail", "email", "g2", { messageId: "<two@example.com>", id: "g2", body });
  await put("outlook", "email", "o1", { id: "o1", body });
  await put("gmail_work", "email", "g3", { messageId_header: "<three@example.com>", body });
  await put("mac_mail", "email", "m1", { messageId_header: "<mac@example.com>", body });
  await put("gcal", "event", "e1", { uid: "uid-1", description: body });
  await put("outlook_cal", "event", "e2", { iCalUID: "uid-2", description: body });
  await put("mac_calendar", "event", "e3", { uid: "uid-3" });

  const db = createPgClient({ pool });
  // What is asked of the database, so the bodies never leave it.
  const asked = [];
  const watching = { from: (t) => { const q = db.from(t); const select = q.select.bind(q); q.select = (cols, ...rest) => { asked.push(cols); return select(cols, ...rest); }; return q; } };
  assert.deepEqual([...await cloudMessageIds(watching, user, ["gmail", "outlook"])].sort(), ["<one@example.com>", "<two@example.com>", "o1"], "the header id, else the message's, else its own; other sources left out");
  assert.deepEqual([...await cloudMessageIds(watching, user, [])], [], "no connected mailbox, no query");
  assert.deepEqual([...await cloudEventUids(watching, user)].sort(), ["uid-1", "uid-2"]);
  assert.equal(asked.length, 2);
  for (const cols of asked) assert.doesNotMatch(cols, /(^|[\s,])data(\s*,|\s*$)/, "never the whole item: " + cols);
  const usi = fs.readFileSync(path.join(__dirname, "..", "lib/services/usi.js"), "utf8");
  assert.match(usi, /require\("\.\/cloud-ids"\)\.cloudMessageIds\(supabase, userId, \[\.\.\.cloudEmailSources\]\)/);
  assert.match(usi, /require\("\.\/cloud-ids"\)\.cloudEventUids\(supabase, userId\)/);
  await pool.query("DELETE FROM data_cache WHERE user_id = $1", [user]);
  await pool.query("DELETE FROM profiles WHERE id = $1", [user]);
});

// 2026-12-07: a quoted WhatsApp reply cut at 300 ended in half an emoji;
// Postgres refused it inside JSON, and the 49 messages saved with it.
test("text ending in half an emoji is saved, and so is everything written with it", async () => {
  const { createPgClient } = require("../lib/db-driver-pg");
  const user = "00000000-0000-4000-8000-0000000000c2";
  await pool.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING", [user]);
  const db = createPgClient({ pool });
  const half = "The towels are gone. Absolutely terrible \ud83d";
  const rows = [{ external_id: "wa-1", text: half }, { external_id: "wa-2", text: "see you at six \ud83d\ude00" }]
    .map((m) => ({ user_id: user, source: "whatsapp", type: "message", external_id: m.external_id, data: m }));
  const { error } = await db.from("data_cache").upsert(rows, { onConflict: "user_id,source,external_id" });
  assert.equal(error, null);
  const kept = (await pool.query("SELECT external_id, data->>'text' AS text FROM data_cache WHERE user_id = $1 ORDER BY external_id", [user])).rows;
  assert.deepEqual(kept.map((r) => r.text), ["The towels are gone. Absolutely terrible \ufffd", "see you at six \ud83d\ude00"], "the half as the replacement character; whole emoji untouched");
  await pool.query("DELETE FROM data_cache WHERE user_id = $1", [user]);
  await pool.query("DELETE FROM profiles WHERE id = $1", [user]);
});

// supabase-js gives dates and times as text and the code was written for
// that; node-postgres gives Date objects. On one the dashboard's reminders
// stopped loading (localeCompare is not a function), and elsewhere "the most
// recent" was chosen by the weekday's name.
test("dates and times come back as text, as the code that reads them expects", async () => {
  const { createPgClient } = require("../lib/db-driver-pg");
  const db = createPgClient({ pool });
  const user = "00000000-0000-4000-8000-0000000000d1";
  await pool.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING", [user]);
  // Three reminders done at different times, the latest on a day whose name sorts first.
  for (const [name, at] of [["a", "2026-11-13T10:00:00Z"], ["b", "2026-11-16T09:30:00.123Z"], ["c", "2026-11-14T22:00:00Z"]]) {
    await pool.query("INSERT INTO schedules (user_id, name, cron_expression, task, enabled, archived_at) VALUES ($1, $2, '0 9 * * *', 't', false, $3)", [user, name, at]);
  }
  const { data, error } = await db.from("schedules").select("name, archived_at, event_at").eq("user_id", user);
  assert.equal(error, null);
  for (const row of data) assert.equal(typeof row.archived_at, "string", "text, not a Date");
  assert.equal(data.find((r) => r.name === "b").archived_at, "2026-11-16T09:30:00.123Z");
  assert.equal(data[0].event_at, null, "nothing stays nothing");
  // The line that threw, as the dashboard's reminders route has it.
  const newest = [...data].sort((a, b) => (b.archived_at || "").localeCompare(a.archived_at || "")).map((r) => r.name);
  assert.deepEqual(newest, ["b", "c", "a"], "sorted by when, not by the weekday's name");
  // A write that hands its row back, and a function call, give text too.
  const { data: back, error: wrote } = await db.from("schedules").update({ task: "t2" }).eq("user_id", user).eq("name", "a").select("archived_at").single();
  assert.equal(wrote, null);
  assert.equal(back.archived_at, "2026-11-13T10:00:00.000Z");
  // A date is its own day, whatever zone this computer is in.
  const { rows: dateColumns } = await pool.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public' AND data_type = 'date' ORDER BY 1, 2 LIMIT 1");
  const { dateText } = require("../lib/db-driver-pg")._internals;
  assert.equal(dateText(new Date(2026, 11, 25), 1082), "2026-12-25", "read in this computer's zone, written back as that day");
  assert.equal(dateText(new Date("2026-11-16T13:26:06.989Z"), 1184), "2026-11-16T13:26:06.989Z");
  assert.equal(dateText("already text", 1184), "already text");
  assert.equal(dateText(null, 1184), null);
  if (dateColumns[0]) {
    const goal = (await pool.query("SELECT to_regclass('public.goals') IS NOT NULL AS there")).rows[0].there;
    if (goal) {
      await pool.query("INSERT INTO goals (user_id, title, target_date) VALUES ($1, 'Read more', '2026-12-25')", [user]);
      const { data: g } = await db.from("goals").select("target_date").eq("user_id", user).single();
      assert.equal(g.target_date, "2026-12-25");
      await pool.query("DELETE FROM goals WHERE user_id = $1", [user]);
    }
  }
  await pool.query("DELETE FROM schedules WHERE user_id = $1", [user]);
  await pool.query("DELETE FROM profiles WHERE id = $1", [user]);
});

// A one-off that did not run stayed enabled, and cron has no year: it would
// have fired twelve months on. The real table, the real driver, and the rows
// as the scheduler loads them.
test("a one-off whose time has passed is told apart on the rows the scheduler loads, and retiring it archives it", async () => {
  const { createPgClient } = require("../lib/db-driver-pg");
  const oneOffs = require("../lib/one-off-reminders");
  const db = createPgClient({ pool });
  const user = "00000000-0000-4000-8000-0000000000d2";
  await pool.query("INSERT INTO profiles (id) VALUES ($1) ON CONFLICT DO NOTHING", [user]);
  const add = (name, cron, zone, once, made) => pool.query(
    "INSERT INTO schedules (user_id, name, cron_expression, task, enabled, run_once, timezone, created_at) VALUES ($1, $2, $3, 't', true, $4, $5, $6)", [user, name, cron, once, zone, made]);
  await add("call-the-dentist", "40 22 16 10 *", "Asia/Ho_Chi_Minh", true, "2026-10-16T14:25:00Z");
  await add("water-the-ferns", "0 9 20 12 *", "Europe/Lisbon", true, "2026-11-01T00:00:00Z");
  await add("weekly-shop", "0 10 * * 6", "Europe/Lisbon", false, "2026-10-01T00:00:00Z");
  // The columns user-store.js getActiveUsers reads, mapped as it maps them.
  const { data, error } = await db.from("schedules").select("user_id, name, cron_expression, task, chat_id, platform, run_once, timezone, kind, created_at, last_run").eq("enabled", true);
  assert.equal(error, null);
  const schedules = data.filter((r) => r.user_id === user).map((r) => ({ name: r.name, cron: r.cron_expression, enabled: true, timezone: r.timezone, run_once: r.run_once, kind: r.kind || "reminder", created_at: r.created_at, last_run: r.last_run }));
  const gone = oneOffs.passed(schedules, { before: new Date("2026-11-16T12:00:00Z") });
  assert.deepEqual(gone.map((m) => [m.schedule.name, m.schedule.kind, m.schedule.last_run, m.due.toISOString()]), [["call-the-dentist", "reminder", null, "2026-10-16T15:40:00.000Z"]]);
  const quiet = console.log; console.log = () => {};
  try { assert.equal(await oneOffs.retire(db, user, "call-the-dentist"), true); } finally { console.log = quiet; }
  const { rows } = await pool.query("SELECT name, enabled, archived_at IS NOT NULL AS archived FROM schedules WHERE user_id = $1 ORDER BY name", [user]);
  assert.deepEqual(rows, [
    { name: "call-the-dentist", enabled: false, archived: true },
    { name: "water-the-ferns", enabled: true, archived: false },
    { name: "weekly-shop", enabled: true, archived: false },
  ]);
  await pool.query("DELETE FROM schedules WHERE user_id = $1", [user]);
  await pool.query("DELETE FROM profiles WHERE id = $1", [user]);
});

// A read of a table or column the schema doesn't have fails quietly as an
// empty answer: the chat's settings tool read connections.status and a
// chat_platforms table, neither of which existed, and told the LLM nothing
// was connected. Every .from(table).select(columns) in the bot and webapp is
// checked against the schema the migrations make.
test("a request to the Mac and its answer are heard from the database as they are written, not on the next timed look", async () => {
  const { createPgClient } = require("../lib/db-driver-pg");
  // The timed looks are pushed far out, so only the database's notice can be heard in time.
  process.env.REALTIME_POLL_MS = "600000";
  delete require.cache[require.resolve("../lib/realtime-driver-poll")];
  const { createPollRealtime } = require("../lib/realtime-driver-poll");
  const db = createPgClient({ pool });
  const rt = createPollRealtime(db);
  const id = "00000000-0000-4000-8000-0000000000e1";
  const heard = [];
  const asked = rt.channel("listener").on("postgres_changes", { event: "INSERT", table: "bridge_requests", filter: "status=eq.pending" }, (p) => heard.push(["asked", p.new.id, Date.now()])).subscribe();
  const answered = rt.channel("bridge-req").on("postgres_changes", { event: "UPDATE", table: "bridge_requests", filter: `id=eq.${id}` }, (p) => heard.push(["answered", p.new.status, Date.now()])).subscribe();
  const until = async (n) => { for (let i = 0; i < 100 && heard.length < n; i++) await new Promise((r) => setTimeout(r, 10)); };
  try {
    await new Promise((r) => setTimeout(r, 300)); // the listening connection is made
    const t0 = Date.now();
    await pool.query("INSERT INTO bridge_requests (id, user_id, action, status) VALUES ($1, 'u-mac', 'calendar.list', 'pending')", [id]);
    await until(1);
    await pool.query("UPDATE bridge_requests SET status = 'completed', result = '{}' WHERE id = $1", [id]);
    await until(2);
    assert.deepEqual(heard.map(([what, value]) => [what, value]), [["asked", id], ["answered", "completed"]]);
    assert.ok(heard[1][2] - t0 < 500, `both within half a second, not on a timer (took ${heard[1][2] - t0} ms)`);
  } finally {
    rt.removeChannel(asked); rt.removeChannel(answered); rt.close();
    await pool.query("DELETE FROM bridge_requests WHERE id = $1", [id]);
    delete process.env.REALTIME_POLL_MS;
  }
});

test("every table and column the code reads exists in the schema the migrations make", async () => {
  const root = path.join(__dirname, "..");
  const { rows } = await pool.query("SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = 'public'");
  const schema = new Map();
  for (const r of rows) (schema.get(r.table_name) || schema.set(r.table_name, new Set()).get(r.table_name)).add(r.column_name);
  const sources = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (["node_modules", "public", "views"].includes(e.name)) return [];
    const p = path.join(dir, e.name);
    return e.isDirectory() ? sources(p) : e.name.endsWith(".js") ? [p] : [];
  });
  const missing = [];
  for (const file of [...sources(path.join(root, "lib")), ...sources(path.join(root, "webapp")), path.join(root, "index.js"), path.join(root, "user-store.js")]) {
    const src = fs.readFileSync(file, "utf8");
    const reads = /\.from\(\s*["'](\w+)["']\s*\)(?:\s*\.select\(\s*["'`]([^"'`]*)["'`])?/g;
    for (let m; (m = reads.exec(src));) {
      // Buffer.from, Array.from and storage buckets are not tables.
      if (/(?:Buffer|Array|storage)$/.test(src.slice(Math.max(0, m.index - 8), m.index))) continue;
      const [, table, columns] = m;
      const where = `${path.relative(root, file)}:${src.slice(0, m.index).split("\n").length}`;
      if (!schema.has(table)) { missing.push(`${where} table ${table}`); continue; }
      for (const part of (columns || "").split(",").map((c) => c.trim())) {
        // Plain columns and renames (alias:column); embedded rows and JSON paths are left out.
        const column = /^\w+$/.test(part) ? part : (part.match(/^\w+:(\w+)$/) || [])[1];
        if (column && !schema.get(table).has(column)) missing.push(`${where} ${table}.${column}`);
      }
    }
  }
  assert.deepEqual(missing, []);
});
