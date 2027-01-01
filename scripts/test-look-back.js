// Going back to something dealt with before: one search over everything held,
// by meaning and words, that shows what matched; every answer and older chat
// on file to be found; and deleting reaching every copy.
// Run: node --test scripts/test-look-back.js
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const T = {};
const val = (r, k) => { const [col, key] = k.split("->>"); return key ? r[col]?.[key] : r[k]; };
function from(table) {
  const where = []; let del = false, head = false, one = false, range = null, ord = null;
  const q = {
    select(_, o) { head = !!o?.head; return q; }, limit() { return q; },
    order(k, o) { ord = ord || [k, o?.ascending !== false]; return q; },
    range(a, b) { range = [a, b]; return q; }, delete() { del = true; return q; },
    single() { one = true; return q; }, maybeSingle() { one = true; return q; },
    eq(k, v) { where.push((r) => val(r, k) === v); return q; }, in(k, vs) { where.push((r) => vs.includes(val(r, k))); return q; },
    lt(k, v) { where.push((r) => r[k] < v); return q; }, gt(k, v) { where.push((r) => r[k] > v); return q; },
    then(ok, bad) {
      let hit = (T[table] || []).filter((r) => where.every((f) => f(r)));
      if (del) T[table] = T[table].filter((r) => !hit.includes(r));
      const count = hit.length;
      if (ord) hit = [...hit].sort((a, b) => (a[ord[0]] < b[ord[0]] ? -1 : 1) * (ord[1] ? 1 : -1));
      if (range) hit = hit.slice(range[0], range[1] + 1);
      // Columns asked for as data->>key come back under the key.
      const rows = hit.map((r) => ({ ...r, chat: r.data?.chat, date: r.data?.date }));
      return Promise.resolve({ data: head ? null : one ? rows[0] || null : rows, count, error: null }).then(ok, bad);
    },
  };
  return q;
}
const db = { from, rpc: async () => ({ data: [], error: null }) };
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };
stub("../user-store", { supabase: db });
const filed = []; let indexWorks = true;
stub("../lib/services/usi", {
  indexItems: async (userId, service, kind, items) => {
    if (!indexWorks) return { indexed: 0 };
    for (const i of items) { filed.push(i); T.data_vectors.push({ id: i.external_id, user_id: userId, service, external_id: i.external_id, content: i.text, source_metadata: i.metadata }); }
    return { indexed: items.length };
  },
  embedDocument: async () => null,
});
const digest = require("../lib/services/wa-digest")._test;
const rules = require("../lib/project-rules");

const DAY = 86400000;
const at = (daysAgo, h) => new Date(Math.floor(Date.now() / DAY) * DAY - daysAgo * DAY + h * 3600000).toISOString();
let n = 0;
const msg = (chat, name, sender, text, when) => ({ id: ++n, user_id: "u1", source: "whatsapp", type: "message", external_id: `wa-${n}`, received_at: when, data: { chat, chat_name: name, sender, text, date: when } });
beforeEach(() => {
  filed.length = 0; indexWorks = true;
  Object.assign(T, { profiles: [{ id: "u1", timezone: "UTC" }], chat_links: [{ user_id: "u1", platform: "whatsapp_linked", platform_user_id: "own" }], data_cache: [], data_vectors: [], user_settings: [] });
});

test("one source's search gives what its meaning found first, then what holds the words, each once", () => {
  const { withMeaning } = require("../lib/search-route");
  const words = { source: "data_cache", results: [{ _external_id: "a", text: "x" }, { _external_id: "b", text: "y" }] };
  assert.deepEqual(withMeaning(words, [{ id: "b", matched: "y" }]).results.map((r) => r._external_id || r.id), ["b", "a"]);
  assert.equal(withMeaning(words, []), words);
  assert.equal(withMeaning(null, [{ id: "b" }]).results.length, 1);
});

test("a search of everything looks in mail and the rest at once, and one failing leaves the other", async () => {
  const { withOtherSources } = require("../lib/search-route");
  const got = await withOtherSources({ query: "boiler" }, Promise.resolve({ results: [1] }), async () => [{ id: "chat" }]);
  assert.deepEqual(got, { results: [1], other_sources: [{ id: "chat" }] });
  assert.deepEqual(await withOtherSources({ query: "boiler" }, Promise.resolve({ results: [1] }), async () => { throw new Error("down"); }), { results: [1] });
});

test("a result shows the passage that matched when its text does not hold it, and never a sign-in code", () => {
  const src = read("lib/services/data-access.js");
  const matchedIn = new Function(src.slice(src.indexOf("function matchedIn"), src.indexOf("\nasync function searchCacheFn")) + "; return matchedIn;")();
  assert.deepEqual(matchedIn({ subject: "Tiles", body: "See attached.", _passage: "[File Quote.pdf] Slate, 40 a metre" }), { matched: "[File Quote.pdf] Slate, 40 a metre" });
  assert.deepEqual(matchedIn({ subject: "Tiles", body: "Slate is  40 a metre", _passage: "slate is 40 a metre" }), {}, "already in the text shown");
  assert.deepEqual(matchedIn({ subject: "Tiles", body: "x" }), {});
  const { redactEmail, WITHHELD } = require("../lib/otp-guard");
  assert.equal(redactEmail({ subject: "Your verification code", body: "Your verification code is 482913", matched: "code 482913" }, "u9").matched, WITHHELD);
});

test("whatever a search finds can be opened whole, a past exchange in its pieces too", async () => {
  T.data_vectors.push(
    { id: "v1", user_id: "u1", service: "conversation", external_id: "conv-1", content: "Person: which tiles?", source_metadata: { date: "2026-03-02" } },
    { id: "v3", user_id: "u1", service: "conversation", external_id: "conv-1#2", piece_of: "v1", content: "at 40 a metre.", source_metadata: { _piece: 2 } },
    { id: "v2", user_id: "u1", service: "conversation", external_id: "conv-1#1", piece_of: "v1", content: "Closedhand: the slate", source_metadata: { _piece: 1 } });
  const got = JSON.stringify(await require("../lib/task-retrieval").readCachedRecord(db, "u1", { id: "conv-1", source: "conversation" }));
  assert.match(got, /which tiles\?[\s\S]*the slate[\s\S]*at 40 a metre/);
  assert.ok((await require("../lib/task-retrieval").readCachedRecord(db, "u2", { id: "conv-1", source: "conversation" })).error, "only their own");
});

test("a task's answer is an exchange with what it answers, and the line that handed it over is not", () => {
  const got = rules.exchangesOf([
    { role: "user", content: "Which plumber did we use?" }, { role: "assistant", content: "[Handed to a background task, which answers here.]" },
    { role: "user", content: "And what's on today?" }, { role: "assistant", content: "Nothing." },
    { role: "assistant", content: "Hale & Sons, in May.", asked: "Which plumber did we use?" }]);
  assert.ok(got.some((x) => x.asked === "Which plumber did we use?" && x.answered === "Hale & Sons, in May."));
  assert.ok(got.some((x) => x.asked === "And what's on today?" && x.answered === "Nothing."));
  assert.equal(got.length, 2);
  const delivery = read("lib/task-delivery.js");
  assert.match(delivery, /if \(asked\) require\("\.\/conversation"\)\.indexExchanges\(row\.user_id, current\.activeThreadId, \[\{ asked, answered: sentText,/);
});

test("older chat days are filed newest first, a few at a time, then left until more arrive", async () => {
  for (let d = 8; d < 32; d++) for (let i = 0; i < 3; i++) T.data_cache.push(msg("ana", "Ana Reyes", i % 2 ? "me" : "Ana Reyes", `day ${d} line ${i}`, at(d, 9 + i)));
  T.data_cache.push(msg("ana", "Ana Reyes", "Ana Reyes", "ok", at(40, 9)));
  await digest.fileOlder(db);
  assert.equal(filed.length, 10);
  assert.match(filed.map((f) => f.text).join(), /day 8 line 0/);
  assert.ok(!filed.some((f) => /day 30 /.test(f.text)));
  for (let i = 0; i < 4; i++) await digest.fileOlder(db);
  assert.equal(filed.length, 24, "every day once; a day with next to nothing in it is left to the word search");
});

test("a day that could not be indexed is tried again, and does not hold up the rest for ever", async () => {
  for (let i = 0; i < 3; i++) T.data_cache.push(msg("ben", "Ben Okoro", "Ben Okoro", `the fence, part ${i}`, at(9, 9 + i)));
  indexWorks = false; await digest.fileOlder(db);
  assert.equal(filed.length, 0);
  indexWorks = true; await digest.fileOlder(db);
  assert.equal(filed.length, 1);
});

test("the WhatsApp chat with Closedhand is filed as who said what, only what no exchange holds; notes to self are not", async () => {
  const day = at(12, 0).slice(0, 10);
  T.data_vectors.push({ id: "x", user_id: "u1", service: "conversation", external_id: "conv-ex-1", content: "Person: what time is the ferry?\nClosedhand: It sails at 9.", source_metadata: { date: day } });
  T.data_cache.push(
    msg("own", "Me", "me", "what time is the ferry?", at(12, 8)), msg("own", "Me", "me", "✊ *Closedhand:*\nIt sails at *9*.", at(12, 8.1)),
    msg("own", "Me", "me", "which paint did we settle on for the hall, the one Ana sent a card for?", at(12, 9)),
    msg("own", "Me", "me", "✊ *Closedhand:*\nThe hall is Old Linen, from the card Ana sent on the 3rd.", at(12, 9.1)),
    ...[0, 1, 2].map((i) => msg("notes", "Me", "me", `buy milk ${i}`, at(12, 10 + i))));
  await digest.fileOlder(db);
  assert.equal(filed.length, 1);
  assert.match(filed[0].text, /Person: which paint did we settle on[\s\S]*Closedhand: The hall is Old Linen/);
  assert.doesNotMatch(filed[0].text, /ferry|sails|✊|milk/);
});

test("deleting messages takes their copy in the WhatsApp chat and the day filed from it, and nothing said another time", async () => {
  const t1 = at(1, 9), t2 = at(1, 15);
  T.data_cache.push(
    msg("own", "Me", "me", "my door code is 4417", t1), msg("own", "Me", "me", "✊ *Closedhand:*\nNoted, the door code is *4417*.", t1), msg("own", "Me", "me", "yes", t1),
    msg("own", "Me", "me", "yes", t2), msg("ana", "Ana Reyes", "me", "my door code is 4417", t1));
  T.data_vectors.push({ id: "d", user_id: "u1", service: "whatsapp", external_id: "wa-day-own", source_metadata: { chat: "own", date: t1.slice(0, 10) } },
    { id: "e", user_id: "u1", service: "whatsapp", external_id: "wa-day-ana", source_metadata: { chat: "ana", date: t1.slice(0, 10) } });
  const keep = { role: "user", content: "yes", ts: t2 };
  const r = await rules.forgetExchanges(db, "u1", "th", [{ role: "user", content: "my door code is 4417", ts: t1 }, { role: "assistant", content: "Noted, the door code is 4417.", ts: t1 }, { role: "user", content: "yes", ts: t1 }, keep], [keep]);
  assert.ok(!r.error, r.error?.message);
  assert.deepEqual(T.data_cache.map((x) => [x.data.chat, x.data.text]), [["own", "yes"], ["ana", "my door code is 4417"]]);
  assert.deepEqual(T.data_vectors.map((x) => x.id), ["e"]);
});

test("clearing every conversation clears its WhatsApp copy, so it is not filed again from there", () => {
  const src = read("lib/clear-conversations.js");
  assert.match(src, /from\("chat_links"\)[\s\S]*from\("data_cache"\)\.delete\(\)\.eq\("user_id", userId\)\.eq\("source", "whatsapp"\)\.eq\("data->>chat"/);
});

test("a task is prepared without places to look, and checked against how the person described the thing", () => {
  const src = read("lib/verification.js");
  assert.match(src, /not invented quotas, places to look or extra work/);
  assert.match(src, /a like name alone fails the check/);
});

test("a search of everything but mail measures all the rest, in a real database", { skip: !process.env.DATABASE_URL && "needs DATABASE_URL" }, async () => {
  const { Pool } = require("pg");
  const { _internals } = require("../lib/migrations");
  const admin = new Pool({ connectionString: process.env.DATABASE_URL });
  const DB = "look_back_test";
  await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.query(`CREATE DATABASE ${DB}`);
  const u = new URL(process.env.DATABASE_URL); u.pathname = "/" + DB;
  const pool = new Pool({ connectionString: u.href });
  try {
    await pool.query("CREATE EXTENSION IF NOT EXISTS vector");
    await pool.query("CREATE TABLE data_cache (user_id uuid, external_id text, received_at timestamptz)");
    await pool.query("CREATE TABLE data_vectors (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, service text, item_type text, external_id text, content text, source_metadata jsonb, enrichment_level text, embedding vector(3), piece_of uuid)");
    for (const f of ["096_search_window.sql", "113_search_all_but.sql"]) for (const s of _internals.splitStatements(read("migrations/" + f))) if (/search_data_vectors/.test(s)) await pool.query(s);
    const me = "11111111-1111-1111-1111-111111111111";
    for (let i = 0; i < 40; i++) await pool.query("INSERT INTO data_vectors (user_id, service, external_id, embedding) VALUES ($1, 'email', $2, '[1,0,0]')", [me, `m${i}`]);
    await pool.query("INSERT INTO data_vectors (user_id, service, external_id, embedding) VALUES ($1, 'conversation', 'c', '[0.9,0.1,0]'), ($1, 'whatsapp', 'w', '[0.7,0.7,0]')", [me]);
    const find = async (args) => (await pool.query(`SELECT external_id FROM search_data_vectors('[1,0,0]'::vector, '${me}', 0.3, 15${args})`)).rows.map((r) => r.external_id);
    assert.deepEqual(await find(", exclude_service => 'email'"), ["c", "w"]);
    assert.equal((await find("")).length, 15, "and as before without it");
    assert.deepEqual(await find(", exclude_service => 'email', filter_service => 'whatsapp'"), ["w"]);
    // The word search: an item with every word before one that repeats a single word.
    await pool.query("DROP TABLE data_cache");
    await pool.query("CREATE TABLE data_cache (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), user_id uuid, source text, type text, external_id text, data jsonb, fts tsvector, received_at timestamptz, synced_at timestamptz DEFAULT now())");
    await pool.query("CREATE INDEX ON data_cache USING gin (fts)");
    for (const s of _internals.splitStatements(read("migrations/115_word_search_unread.sql"))) if (/search_data_cache_lexical/.test(s)) await pool.query(s);
    const put = (id, type, source, subject, body, at) => pool.query("INSERT INTO data_cache (user_id, source, type, external_id, data, fts, received_at) VALUES ($1, $2, $3, $4, $5, to_tsvector('simple', $6), $7)", [me, source, type, id, { subject, body }, `${subject} ${body}`, at]);
    for (let i = 0; i < 40; i++) await put(`ad${i}`, "email", "gmail", "New in", "stock ".repeat(60) + "list of bestsellers", "2026-05-01");
    await put("quoted", "email", "gmail_shop", "Hello", "about the harbour stock list you sent", "2026-04-01");
    await put("titled", "email", "gmail_shop", "Harbour stock list", "Attached.", "2026-03-01");
    await put("chat", "message", "whatsapp", "", "harbour at noon", "2026-02-01");
    const words = async (extra = "") => (await pool.query(`SELECT external_id, rank FROM search_data_cache_lexical('${me}', '{Harbour,stock,list}'::text[], 10${extra})`)).rows.map((r) => r.external_id);
    assert.deepEqual((await words()).slice(0, 3), ["titled", "quoted", "chat"], "every word in the title, every word, the rare word, then the adverts");
    assert.deepEqual(await words(", filter_source => 'gmail_shop'"), ["titled", "quoted"]);
    assert.deepEqual(await words(", exclude_type => 'email'"), ["chat"]);
    assert.equal((await words(", per_type => 2")).length, 3, "each kind keeps its share");
    assert.deepEqual((await pool.query("SELECT * FROM search_data_cache_lexical($1, '{}'::text[], 10)", [me])).rows, []);
  } finally { await pool.end(); await admin.query(`DROP DATABASE IF EXISTS ${DB}`); await admin.end(); }
});

test("mail is read with its files by name, a conversation once, and never the ids that filled an answer", () => {
  const { asRead, fileNamed } = require("../lib/search-route");
  const id = (n) => "A".repeat(380) + n;
  const shots = Array.from({ length: 50 }, (_, i) => ({ filename: "image.png", mimeType: "image/png", inline: true, attachmentId: id(i) }));
  const quote = { filename: "Quote.pdf", mimeType: "application/pdf", attachmentId: id("q") };
  const found = { results: [
    { id: "m3", thread_id: "t1", from: "Ana", date: "3 May", body: "newest", attachments: shots },
    { id: "m2", thread_id: "t1", from: "me", date: "2 May", body: "older", attachments: [quote], matched: "[File Quote.pdf] Slate, 40 a metre" },
    { id: "d1", thread_id: "t1", is_draft: true, body: "unsent", attachments: [] },
    { id: "m9", thread_id: "t2", from: "Ben", date: "1 May", body: "other", attachments: [{ filename: "a.txt", attachmentId: "0" }] }] };
  const read = asRead(found, "slate price");
  assert.ok(JSON.stringify(read).length < 1200, "fifty screenshots cost a line");
  assert.deepEqual(read.results.map((r) => r.id), ["m3", "d1", "m9"], "a draft stands on its own");
  assert.deepEqual(read.results[0].attachments, ["image.png", "image.png (2)", "image.png (3)", "and 47 more pictures in its text"]);
  assert.deepEqual(read.results[0].same_conversation, [{ id: "m2", from: "me", date: "2 May", attachments: ["Quote.pdf"], matched: "[File Quote.pdf] Slate, 40 a metre" }]);
  assert.deepEqual(read.results[2].attachments, [{ name: "a.txt", attachment_id: "0" }], "a short id is given: it is the way in");
  assert.equal(asRead(found, "*").results.length, 4, "the newest asked for are each shown");
  assert.equal(fileNamed(shots, "image.png (2)").attachmentId, id(1));
  assert.equal(fileNamed([{ filename: "Plan (2).pdf", attachmentId: "x" }, quote], "Plan (2).pdf").attachmentId, "x");
  assert.equal(fileNamed([quote], "nothing.pdf"), null);
});

test("with no period named a search covers all time, says so, and shows the best matches first whenever they were sent", () => {
  const defs = read("lib/tools/definitions.js"), at = defs.indexOf('name: "search_cache"');
  assert.match(defs.slice(at, at + 3500), /Leave out to search all time/);
  assert.doesNotMatch(defs.slice(at, defs.indexOf("activityDescription", at)), /Default 7/, "a default it had to guess past: the file asked for was sent a month before its guess");
  const src = read("lib/services/data-access.js");
  assert.match(src, /searched: anyTime \? "all the mail synced so far, best matches first" : searched,/, "a copy still filling never claims to be all their mail");
  const best = new Function(src.slice(src.indexOf("function bestOfBoth"), src.indexOf("\n}\n", src.indexOf("function bestOfBoth")) + 2) + "; return bestOfBoth;")();
  const copy = Array.from({ length: 9 }, (_, i) => ({ id: `c${i}`, _arms: "both" })), mailbox = [{ id: "m0" }, { id: "m1" }, { id: "m2" }];
  assert.deepEqual(best([...copy, ...mailbox], 6).map((e) => e.id), ["c0", "c1", "c2", "c3", "m0", "m1"]);
  assert.deepEqual(best(copy, 3).map((e) => e.id), ["c0", "c1", "c2"]);
});
