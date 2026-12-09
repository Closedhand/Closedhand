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

test("the result says how many were found and which ones it shows", () => {
  assert.match(access, /const kept = asAsked\(deduped, max_results\);/);
  assert.match(access, /metadata\.showing = `the newest \$\{kept\.length\} of \$\{deduped\.length\} found/);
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
