// Loading the store of an account that is gone makes nothing for it. An open
// tab or a background job still holding a deleted account loaded it, and a
// new conversation was made for nobody, refused by the database (2026-12-07).
const { test } = require("node:test");
const assert = require("node:assert/strict");

const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };

// A database with one account (or none): every query reads as empty except
// the profile, and every insert is written down.
const inserts = [];
let profile = null;
function query(table) {
  const q = {
    _single: false,
    select() { return q; }, eq() { return q; }, is() { return q; }, not() { return q; }, in() { return q; },
    order() { return q; }, limit() { return q; }, gte() { return q; }, lte() { return q; },
    single() { q._single = true; return q; }, maybeSingle() { q._single = true; q._maybe = true; return q; },
    insert(row) { inserts.push([table, row]); q._inserted = true; return q; },
    update() { return q; }, upsert() { return q; }, delete() { return q; },
    then(ok, fail) {
      const data = table === "profiles" ? profile : q._inserted ? { id: "thread-1" } : q._single ? null : [];
      // maybeSingle finds nothing without an error, as PostgREST's does.
      return Promise.resolve({ data, error: data || q._maybe ? null : { code: "PGRST116" }, count: 0 }).then(ok, fail);
    },
  };
  return q;
}
stub("../lib/db", { supabase: { from: query, storage: { from: () => ({}) } } });
const { UserStore } = require("../user-store");

test("a deleted account gets no new conversation when something loads it", async () => {
  profile = null;
  inserts.length = 0;
  const store = await UserStore.load("00000000-0000-4000-8000-0000000000d1");
  assert.deepEqual(inserts.filter(([t]) => t === "conversation_threads"), []);
  assert.equal(store.activeThreadId ?? null, null);
});

test("an account that is there gets its first conversation as before", async () => {
  profile = { id: "00000000-0000-4000-8000-0000000000d2", settings: {} };
  inserts.length = 0;
  const store = await UserStore.load("00000000-0000-4000-8000-0000000000d2");
  assert.deepEqual(inserts.filter(([t]) => t === "conversation_threads").map(([, r]) => r), [{ user_id: "00000000-0000-4000-8000-0000000000d2", is_active: true }]);
  assert.equal(store.activeThreadId, "thread-1");
});

// A background job (the WhatsApp digest, indexing) still holding an account
// deleted meanwhile: its settings are not there, and that is said as the
// account being gone, once, never as a raw error (lib/account-gone.js).
test("a background job for a deleted account reads as the account gone, and one person's digest never stops the rest", async () => {
  profile = null;
  const { withSettings } = require("../lib/model-jobs");
  const failed = await withSettings("00000000-0000-4000-8000-0000000000d3", async () => "ran").then(() => null, (e) => e);
  assert.ok(failed);
  assert.equal(require("../lib/account-gone").accountGone(failed), true);
  profile = { id: "00000000-0000-4000-8000-0000000000d4", settings: { pulse: "low" } };
  assert.equal(await withSettings(profile.id, async () => "ran"), "ran", "an account that is there runs as before");
  const digest = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib/services/wa-digest.js"), "utf8");
  assert.match(digest, /try \{ await _digestForUser\(supabase, userId, msgs, kind\); \}\n\s*catch \(e\) \{\n\s*if \(require\("\.\.\/account-gone"\)\.accountGone\(e\)\) console\.log\("\[wa-digest\] the account was deleted; its digest stopped"\);/);
});
