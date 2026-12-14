// The tools a conversation has loaded are kept with its thread
// (lib/kept-tools.js), so a restart does not lose them and the next reply's
// tool list is the one the provider still has cached. One not used for a
// week goes, on a reply whose cache has lapsed anyway.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const kept = require("../lib/kept-tools");

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.parse("2026-03-10T09:00:00Z");

// A stand-in for the database: one table, the calls the module makes.
// noSeen: a database before migration 097, without kept_tools_seen.
function fakeDb(rows = {}, { failRead = false, failWrite = false, noSeen = false } = {}) {
  const writes = [];
  return {
    writes,
    from(table) {
      assert.equal(table, "conversation_threads");
      const where = {};
      let patch = null;
      let cols = "";
      const q = {
        select(c) { cols = c; return q; },
        update(p) { patch = p; return q; },
        eq(col, v) { where[col] = v; return q; },
        maybeSingle() {
          if (failRead) return Promise.resolve({ data: null, error: { message: 'column "kept_tools" does not exist' } });
          if (noSeen && /kept_tools_seen/.test(cols)) return Promise.resolve({ data: null, error: { message: 'column conversation_threads.kept_tools_seen does not exist' } });
          const row = rows[where.id];
          if (!row || row.user_id !== where.user_id) return Promise.resolve({ data: null, error: null });
          return Promise.resolve({ data: /kept_tools_seen/.test(cols) ? { kept_tools: row.kept_tools, kept_tools_seen: row.kept_tools_seen || {} } : { kept_tools: row.kept_tools }, error: null });
        },
        then(resolve) {
          if (failWrite) return resolve({ error: { message: "offline" } });
          if (noSeen && "kept_tools_seen" in patch) return resolve({ error: { message: 'column "kept_tools_seen" of relation "conversation_threads" does not exist' } });
          writes.push({ id: where.id, user_id: where.user_id, ...patch });
          if (rows[where.id]) Object.assign(rows[where.id], patch);
          return resolve({ error: null });
        },
      };
      return q;
    },
  };
}

test("after a restart a conversation has the tools it had, in the order it had them", async () => {
  kept._reset();
  const db = fakeDb({ t1: { user_id: "u1", kept_tools: ["sandbox_browse", "gmail_send"] } });
  const set = kept.get("u1", "t1");
  set.add("weather_lookup"); // loaded by this reply before the thread was read
  await kept.ready("u1", "t1", db);
  assert.deepEqual([...kept.get("u1", "t1")], ["sandbox_browse", "gmail_send", "weather_lookup"]);
  assert.equal(await kept.save("u1", "t1", db, T0), true, "the new one is kept");
  assert.deepEqual(db.writes, [{ id: "t1", user_id: "u1", kept_tools: ["sandbox_browse", "gmail_send", "weather_lookup"],
    kept_tools_seen: { at: new Date(T0).toISOString(), used: { sandbox_browse: "2026-03-10", gmail_send: "2026-03-10", weather_lookup: "2026-03-10" } } }]);
  assert.equal(await kept.save("u1", "t1", db, T0 + 60000), false, "nothing new a minute on, nothing written");
  assert.equal(await kept.save("u1", "t1", db, T0 + 11 * 60000), true, "the reply's time is kept at most ten minutes stale");
  assert.equal(db.writes.length, 2);
  await kept.ready("u1", "t1", db);
  assert.equal(kept.get("u1", "t1").size, 3, "read once a process");
});

test("another person's thread, a thread with nothing kept, or a database without the column starts empty, and a reply never fails on it", async () => {
  kept._reset();
  const db = fakeDb({ t1: { user_id: "someone-else", kept_tools: ["gmail_send"] } });
  await kept.ready("u1", "t1", db);
  assert.equal(kept.get("u1", "t1").size, 0);
  kept._reset();
  const quiet = console.warn; const warned = []; console.warn = (m) => warned.push(m);
  try {
    await kept.ready("u1", "t2", fakeDb({}, { failRead: true }));
    assert.equal(kept.get("u1", "t2").size, 0);
    kept.get("u1", "t2").add("gmail_send");
    assert.equal(await kept.save("u1", "t2", fakeDb({}, { failWrite: true })), false);
    assert.equal(warned.length, 1, "said once, not on every reply");
  } finally { console.warn = quiet; }
  assert.equal(await kept.save("u1", null, fakeDb({})), false, "no thread, nothing written");
});

test("a database before migration 097 still reads and keeps the list", async () => {
  kept._reset();
  const db = fakeDb({ t1: { user_id: "u1", kept_tools: ["gmail_send"] } }, { noSeen: true });
  await kept.ready("u1", "t1", db);
  assert.deepEqual([...kept.get("u1", "t1")], ["gmail_send"]);
  kept.get("u1", "t1").add("drive_read");
  assert.equal(await kept.save("u1", "t1", db, T0), true);
  assert.deepEqual(db.writes, [{ id: "t1", user_id: "u1", kept_tools: ["gmail_send", "drive_read"] }]);
});

test("a list kept for a long time holds the latest tools, not every one ever used", async () => {
  kept._reset();
  const db = fakeDb({ t1: { user_id: "u1", kept_tools: [] } });
  await kept.ready("u1", "t1", db);
  for (let i = 0; i < kept.MAX_KEPT + 5; i++) kept.get("u1", "t1").add("tool_" + i);
  await kept.save("u1", "t1", db);
  const written = db.writes.at(-1).kept_tools;
  assert.equal(written.length, kept.MAX_KEPT);
  assert.equal(written.at(-1), "tool_" + (kept.MAX_KEPT + 4));
});

test("a tool not used for three days goes, only on a reply whose cache has lapsed anyway", async () => {
  kept._reset();
  // Used on the 10th (today), the 1st and the 7th; drive_read was kept before any day was noted.
  const seen = { at: new Date(T0).toISOString(), used: { gmail_send: "2026-03-10", umcp_chat_post: "2026-03-01", maps_directions: "2026-03-07" } };
  const db = fakeDb({ t1: { user_id: "u1", kept_tools: ["umcp_chat_post", "gmail_send", "maps_directions", "drive_read"], kept_tools_seen: seen } });
  await kept.ready("u1", "t1", db);
  const list = () => [...kept.get("u1", "t1")];
  assert.deepEqual(kept.prune("u1", "t1", { now: T0 + 30 * 60000 }), [], "half an hour on, the provider may still have it all");
  assert.deepEqual(kept.prune("u1", "t1", { now: T0 + 3 * 60 * 60000, warm: true }), [], "kept ready (lib/keep-ready.js), it is still cached");
  assert.equal(list().length, 4);
  assert.deepEqual(kept.prune("u1", "t1", { now: T0 + 3 * 60 * 60000 }), ["umcp_chat_post"], "unused since the 1st goes; the 7th is three days ago today, and stays");
  assert.deepEqual(list(), ["gmail_send", "maps_directions", "drive_read"], "the rest keep their order");
  assert.deepEqual(kept.prune("u1", "t1", { now: T0 + 30 * DAY }), ["gmail_send", "maps_directions"], "drive_read has no day yet, so it stays until one is noted");
  await kept.save("u1", "t1", db, T0 + 30 * DAY);
  assert.equal(db.writes.at(-1).kept_tools_seen.used.drive_read, "2026-04-09", "a tool without a day counts from the day it is next saved");
});

test("a list never saved by this code has no last reply, and nothing goes from it", async () => {
  kept._reset();
  const db = fakeDb({ t1: { user_id: "u1", kept_tools: ["umcp_chat_post"], kept_tools_seen: { used: { umcp_chat_post: "2026-01-01" } } } });
  await kept.ready("u1", "t1", db);
  assert.deepEqual(kept.prune("u1", "t1", { now: T0 }), []);
});

test("a tool used counts from that day; one the list does not hold is not added", async () => {
  kept._reset();
  const db = fakeDb({ t1: { user_id: "u1", kept_tools: ["gmail_send"], kept_tools_seen: { at: new Date(T0).toISOString(), used: { gmail_send: "2026-03-01" } } } });
  await kept.ready("u1", "t1", db);
  kept.used("u1", "t1", new Set(["gmail_send", "web_search"]), T0);
  assert.deepEqual(kept.prune("u1", "t1", { now: T0 + 3 * 60 * 60000 }), [], "used today, it stays");
  assert.deepEqual([...kept.get("u1", "t1")], ["gmail_send"]);
});

test("the chat drops idle tools before a reply, and counts what a reply, a hand-over and a carried task used", () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  const agents = fs.readFileSync(path.join(__dirname, "..", "lib", "agents.js"), "utf8");
  assert.match(engine, /await require\("\.\/kept-tools"\)\.ready\(userId, ctx\.activeThreadId\);\n.*\n\s+const idleTools = require\("\.\/kept-tools"\)\.prune\(userId, ctx\.activeThreadId, \{ warm: require\("\.\/keep-ready"\)\.holds\(userId\) \}\);\n.*\n\s+const loadedTools = keptTools\(userId, ctx\.activeThreadId\);/);
  assert.match(engine, /function keptTools\(userId, threadId\) \{\n\s+return require\("\.\/kept-tools"\)\.get\(userId, threadId\);/);
  assert.match(engine, /else forgetTurn\(userId, ctx\.activeThreadId\);\n\s+require\("\.\/kept-tools"\)\.used\(userId, ctx\.activeThreadId, toolsUsed\);\n\s+require\("\.\/kept-tools"\)\.save\(userId, ctx\.activeThreadId\)\.catch\(/);
  assert.match(engine, /content: handover \|\| HANDED_ON \}\);\n\s+require\("\.\/kept-tools"\)\.used\(userId, ctx\.activeThreadId, toolsUsed\);\n\s+require\("\.\/kept-tools"\)\.save\(/);
  assert.match(agents, /const carriedThread = carried && resumeState\?\.runtime\?\.request\?\.threadId;[\s\S]{0,200}await kept\.ready\(userId, carriedThread\);\n\s+kept\.used\(userId, carriedThread,/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "migrations", "095_thread_kept_tools.sql"), "utf8"), /ALTER TABLE conversation_threads ADD COLUMN IF NOT EXISTS kept_tools jsonb NOT NULL DEFAULT '\[\]'::jsonb;/);
  assert.match(fs.readFileSync(path.join(__dirname, "..", "migrations", "097_thread_kept_tools_seen.sql"), "utf8"), /ALTER TABLE conversation_threads ADD COLUMN IF NOT EXISTS kept_tools_seen jsonb NOT NULL DEFAULT '\{\}'::jsonb;/);
  assert.equal(typeof require("../lib/keep-ready").holds, "function");
});
