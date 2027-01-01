// A Pinned Fact deleted stays deleted, and a copy of the person's store
// writes only the notes it changed. Merging two notes on one sister, the chat
// model rewrote one and deleted the other in the same reply: the save went
// out still holding the deleted note, the delete was sent on its own, landed
// first, and the save wrote the note back as new. And every copy wrote every
// note it held, so a background pass that loaded the notes minutes earlier
// could put back any note removed or rewritten meanwhile.
const { test } = require("node:test");
const assert = require("node:assert/strict");

// A database where writes take a while and deletes are quick, as the race had it.
function fakeDb() {
  const rows = new Map(), log = [];
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const db = {
    rows, log,
    from(table) {
      const q = { table, filters: {} };
      const chain = {
        upsert(list) {
          const all = Array.isArray(list) ? list : [list];
          return wait(30).then(() => { for (const r of all) { if (!rows.has(r.key)) log.push(`insert ${r.key}`); rows.set(r.key, r); } log.push(`upsert ${all.map((r) => r.key).join(",")}`); return { error: null }; });
        },
        delete() { q.del = true; return chain; },
        eq(col, v) { q.filters[col] = v; return chain; },
        in(col, vs) { q.filters[col] = vs; return chain; },
        then(ok, bad) {
          return wait(1).then(() => {
            if (q.del) { const keys = [].concat(q.filters.key); for (const k of keys) rows.delete(k); log.push(`delete ${keys.join(",")}`); }
            return { error: null };
          }).then(ok, bad);
        },
      };
      return chain;
    },
  };
  return db;
}

function withStore(db, fn) {
  const dbPath = require.resolve("../lib/db"), usPath = require.resolve("../user-store");
  const before = { db: require.cache[dbPath], us: require.cache[usPath] };
  require.cache[dbPath] = { id: dbPath, loaded: true, exports: { supabase: db } };
  delete require.cache[usPath];
  const restore = () => {
    if (before.db) require.cache[dbPath] = before.db; else delete require.cache[dbPath];
    if (before.us) require.cache[usPath] = before.us; else delete require.cache[usPath];
  };
  return Promise.resolve().then(() => fn(require("../user-store").UserStore)).finally(restore);
}

// A store as load() leaves it: its notes, and each as read.
function loaded(UserStore, notes) {
  const s = new UserStore("u1");
  for (const [k, v] of Object.entries(notes)) { s.facts[k] = v; if (s._factSigs) s._factSigs.set(k, JSON.stringify((({ lastAccessed, accessCount, ...said }) => said)(v))); }
  return s;
}
const note = (value, subject) => ({ value, created: "2026-01-01", lastAccessed: "2026-01-01", accessCount: 0, category: "person", subject });

test("a note rewritten and another deleted in one reply: the deleted one stays deleted", async () => {
  const db = fakeDb();
  await withStore(db, async (UserStore) => {
    const s = loaded(UserStore, { "family-sister-rowan": note("Rowan is Kit's sister.", "Rowan"), "family-sister-ro": note("Ro is Kit's sister.", "Ro") });
    for (const k of Object.keys(s.facts)) db.rows.set(k, { key: k });
    // pin_fact: the merged note, saved (saveStore marks facts dirty)...
    s.facts["family-sister-rowan"] = note("Rowan Fixture, known as Ro, is Kit's sister.", "Rowan Fixture");
    s.markDirty("facts");
    const saved = s.save();
    // ...then delete_fact, as the next tool in the same reply, before that save has run.
    await Promise.resolve();
    const deleted = s.deleteFact("family-sister-ro");
    await Promise.all([saved, deleted]);
    assert.ok(!db.rows.has("family-sister-ro"), `the deleted note came back: ${db.log.join("; ")}`);
    assert.ok(db.rows.has("family-sister-rowan"));
  });
});

test("a copy writes only the notes it changed, so an older copy never puts back a deleted note", async () => {
  const db = fakeDb();
  await withStore(db, async (UserStore) => {
    const notes = { "family-sister-ro": note("Ro is Kit's sister.", "Ro"), "family-dad": note("Ash is Kit's father.", "Ash"), "_facts-follow": note("{}") };
    for (const k of Object.keys(notes)) db.rows.set(k, { key: k });
    // A background pass holds a copy, loaded before the chat deletes a note.
    const background = loaded(UserStore, JSON.parse(JSON.stringify(notes)));
    const chat = loaded(UserStore, JSON.parse(JSON.stringify(notes)));
    await chat.deleteFact("family-sister-ro");
    // The pass reads every note (get_facts bumps when each was read) and
    // changes only its own record, then saves.
    for (const v of Object.values(background.facts)) { v.accessCount++; v.lastAccessed = "2026-12-20"; }
    background.facts["_facts-follow"].value = '{"looked":"now"}';
    background.markDirty("facts");
    db.log.length = 0;
    await background.save();
    assert.ok(!db.rows.has("family-sister-ro"), "the older copy wrote the deleted note back");
    assert.deepEqual(db.log, ["upsert _facts-follow"], "only the note it changed");
  });
});

test("a save that failed is written again next time", async () => {
  const db = fakeDb();
  let fail = true;
  await withStore(db, async (UserStore) => {
    const s = loaded(UserStore, { "family-dad": note("Ash is Kit's father.", "Ash") });
    const real = db.from;
    db.from = (t) => { const c = real(t); const up = c.upsert; c.upsert = (l) => fail ? Promise.resolve({ error: { message: "offline" } }) : up(l); return c; };
    s.facts["family-dad"] = note("Ash is Kit's father, born 1950.", "Ash");
    s.markDirty("facts");
    const quiet = console.error; console.error = () => {};
    try { await s.save(); } finally { console.error = quiet; }
    fail = false;
    s.markDirty("facts");
    await s.save();
    assert.match(db.log.join("; "), /upsert family-dad/);
  });
});

test("the chat's delete and compaction's go through the store's save queue", () => {
  const fs = require("node:fs"), path = require("node:path");
  const handlers = fs.readFileSync(path.join(__dirname, "..", "lib/tools/handlers.js"), "utf8");
  assert.doesNotMatch(handlers, /from\("facts"\)\.delete\(\)/, "no delete sent on its own");
  assert.match(handlers, /ctx\.activeUserStore\.deleteFact\(toolInput\.key\)/);
  assert.match(handlers, /ctx\.activeUserStore\.deleteFact\(key\)\.catch\(\(e\) => console\.error\(`\[Facts\] Compaction could not delete/);
});
