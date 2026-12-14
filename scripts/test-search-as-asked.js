// A search gives the chat what it asked for, whole: as many emails as it asked
// for, the newest first, and nothing cut by a second model. Three accounts'
// three days came back as 117 emails, a second model kept the 7 it judged
// closest to the person's message rather than to the search, and the chat
// searched five more times for the rest.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const access = read("lib/services/data-access.js");
const box = {};
vm.runInNewContext(access.slice(access.indexOf("function asAsked"), access.indexOf("\n}\n", access.indexOf("function asAsked")) + 2) + "\nthis.f = asAsked;", box);

// Three mailboxes, each newest-first, one after another as the search joins them.
const day = (d, h) => new Date(Date.UTC(2026, 10, d, h)).toUTCString();
const box1 = [5, 3, 1].map((d) => ({ id: `a${d}`, source: "gmail", date: day(d, 9) }));
const box2 = [6, 4, 2].map((d) => ({ id: `b${d}`, source: "gmail_work", date: day(d, 10) }));
const box3 = [7, 2].map((d) => ({ id: `c${d}`, source: "gmail_home", date: day(d, 8) }));

test("more found than asked for: the newest of every account, as many as asked", () => {
  const got = Array.from(box.f([...box1, ...box2, ...box3], 4));
  assert.deepEqual(got.map((e) => e.id), ["c7", "b6", "a5", "b4"]);
});

test("no more than asked for: all of them, in the order found", () => {
  const all = [...box1, ...box2, ...box3];
  assert.deepEqual(Array.from(box.f(all, 20), (e) => e.id), all.map((e) => e.id));
  assert.equal(box.f(all, 500).length, all.length, "a hundred at most is still all of eight");
});

// The synced copy keeps bulk mail a year, so a search reaching further back
// asks the mailbox too. The copy still gives its 30 closest by meaning, most
// without the word searched for and all newer than the mailbox's year-old
// matches: cut by date alone, those took every place and the mailbox's own
// match for the word never reached the chat.
test("what holds the words searched for is kept before what the copy found by meaning alone", () => {
  const near = Array.from({ length: 30 }, (_, i) => ({ id: `n${i}`, source: "gmail", date: day(1 + (i % 28), 9), _arms: "vector" }));
  const copyWord = { id: "hotel", source: "gmail", date: new Date(Date.UTC(2025, 11, 3, 0)).toUTCString(), _arms: "both" };
  const mailbox = [3, 4, 6].map((d) => ({ id: `m${d}`, source: "gmail", date: new Date(Date.UTC(2025, 11, d, 3)).toUTCString() }));
  const got = Array.from(box.f([...near, copyWord, ...mailbox], 20), (e) => e.id);
  assert.equal(got.length, 20);
  assert.deepEqual(got.slice(0, 4), ["m6", "m4", "m3", "hotel"], "every word match, newest first, before any near one");
  assert.ok(got.slice(4).every((id) => id.startsWith("n")), "the places left go to the closest by meaning");
});

test("an email the mailbox matched by its words counts as holding them, whichever copy is kept", () => {
  const dedupe = new Function("console", access.slice(access.indexOf("function deduplicateEmails"), access.indexOf("\n}\n", access.indexOf("function deduplicateEmails")) + 2) + "\nreturn deduplicateEmails;")({ log() {} });
  const fromCopy = { messageId_header: "<x@example.test>", source: "gmail", subject: "Your flight", _arms: "vector" };
  const fromMailbox = { messageId_header: "<x@example.test>", source: "gmail", subject: "Your flight" };
  const [kept] = dedupe([fromCopy, fromMailbox]);
  assert.notEqual(kept._arms, "vector");
  assert.match(read("lib/services/data-sync.js"), /source: row\.source, _arms: arms\.get\(row\.external_id\)/, "the copy's search says which arm found each email");
});

test("the result says how many were found and which ones it shows", () => {
  assert.match(access, /const kept = asAsked\(deduped, max_results\);/);
  assert.match(access, /metadata\.showing = `\$\{kept\.length\} of \$\{deduped\.length\} found: those holding the words searched for first/);
  assert.match(access, /summary: `Found \$\{deduped\.length\} emails: /);
  // Counted from everything found, so an account whose mail was all older
  // than the newest few is not reported as having found nothing.
  assert.match(access, /const sourceCounts = \{\};\n\s*for \(const r of deduped\) \{/);
});

test("the chat reads a search's results as the search gives them, with no second model choosing", () => {
  const engine = read("lib/engine.js");
  assert.doesNotMatch(engine, /You select the most relevant emails/);
  assert.doesNotMatch(engine, /Distilled \$\{/);
  assert.match(engine, /const resultContent = JSON\.stringify\(result\);/);
});

// Postgres's default for spinning disks had it read all of a person's cached
// records for a common word instead of using the word index: 1.85 s a search,
// against 25 ms with the index.
test("the database plans for the fast disks Closedhand runs on", () => {
  const sql = read("migrations/104_planner_fast_disk.sql");
  const { splitStatements } = require("../lib/migrations")._internals;
  const statements = splitStatements(sql).filter((s) => s.trim());
  assert.equal(statements.length, 1, "one statement, run whole");
  assert.match(statements[0], /EXECUTE format\('ALTER DATABASE %I SET random_page_cost = 1\.1', current_database\(\)\);/);
  assert.match(sql, /Runner-managed: idempotent\./);
});
