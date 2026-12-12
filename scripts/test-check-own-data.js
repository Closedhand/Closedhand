// The push check finds details from the person's own Closedhand in what is
// about to be pushed, and leaves ordinary code alone. All values invented.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { distinctive, findMatches } = require("./check-own-data");

const stored = (value) => JSON.stringify({ value, created: "2026-10-03T19:37:04.717Z", category: "profile", source: "email" });
const rows = [
  { kind: "fact:flight-QZ417-2026-10-09", value: stored(JSON.stringify({ airline: "Northwind Airways", flightNumber: "QZ417", confirmationCode: "KQ7P2X", departure: { airport: "LIS", dateTime: "2026-10-09T14:20:00+01:00", tz: "Europe/Lisbon" }, status: "scheduled" })) },
  { kind: "fact:profile-name", value: stored("Robbie Hale") },
  { kind: "fact:profile-email", value: stored("robbie.hale@example.org") },
  { kind: "booking", value: "Harbour House, Porto" },
  { kind: "page id", value: "4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07" },
  { kind: "mail sender", value: "Harbour House <stay@harbourhouse.example>" },
  { kind: "task id", value: "00000000-0000-0000-0000-0000000000ad" },
];

test("what a stored fact holds is looked for, not the labels around it", () => {
  const values = distinctive(rows).map((v) => v.value);
  for (const v of ["QZ417", "KQ7P2X", "Robbie Hale", "Robbie", "robbie.hale@example.org", "Harbour House, Porto", "stay@harbourhouse.example", "4f0c9a2e-7b1d-4e8a-9c3f-6a5b2d1e8f07"]) {
    assert.ok(values.includes(v), `looks for ${v}`);
  }
  for (const v of ["profile", "email", "scheduled", "Northwind Airways", "Europe/Lisbon", "2026-10-09T14:20:00+01:00", "00000000-0000-0000-0000-0000000000ad", "LIS"]) {
    assert.ok(!values.includes(v), `leaves out ${v}`);
  }
});

test("a match is reported with where it is; a word inside a longer word is not one", () => {
  const values = distinctive(rows);
  const hits = findMatches(values, [
    { where: "a1b2c3d scripts/test-x.js:12", text: 'body: "QZ417 LIS-OPO, ref KQ7P2X"' },
    { where: "a1b2c3d message", text: "Robbie asked why the card said train" },
    { where: "a1b2c3d lib/y.js:4", text: "const robbieHalek = profileEmail; // source: email" },
  ]);
  assert.deepEqual(hits.map((h) => `${h.where} ${h.value}`), [
    "a1b2c3d scripts/test-x.js:12 QZ417",
    "a1b2c3d scripts/test-x.js:12 KQ7P2X",
    "a1b2c3d message Robbie",
  ]);
});

test("a Closedhand on Railway is read there, from a file that names it and is never committed", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { railwayDb } = require("./check-own-data");
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "own-data-")), ".own-data-railway");
  fs.writeFileSync(file, "11111111-2222-3333-4444-555555555555 aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee 99999999-8888-7777-6666-555555555555\n");
  assert.deepEqual(railwayDb(file), { project: "11111111-2222-3333-4444-555555555555", environment: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", service: "99999999-8888-7777-6666-555555555555" });
  fs.writeFileSync(file, "not ids; rm -rf /");
  assert.equal(railwayDb(file), null, "only ids go into the command");
  assert.equal(railwayDb(file + ".missing"), null);
  assert.match(fs.readFileSync(path.join(__dirname, "..", ".gitignore"), "utf8"), /^\.own-data-railway$/m);
  const src = fs.readFileSync(path.join(__dirname, "check-own-data.js"), "utf8");
  assert.match(src, /if \(failed\.length\) \{ console\.error\(.*\); process\.exitCode = 1; return; \}/, "configured but unreachable stops the push");
});

test("Closedhand for Mac's own database is read when the app is on this computer, and one it cannot read stops the push", () => {
  const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
  const { macDb, readOwnData } = require("./check-own-data");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-data-mac-")), psql = path.join(dir, "psql");
  assert.equal(macDb(path.join(dir, "closedhand-pg"), psql), null, "no app: not looked for");
  fs.writeFileSync(psql, ""); fs.mkdirSync(path.join(dir, "closedhand-pg"));
  assert.deepEqual(macDb(path.join(dir, "closedhand-pg"), psql), { dir: path.join(dir, "closedhand-pg"), psql, port: "54329" });
  const mac = { dir, psql, port: "54329" }, railway = { project: "p", environment: "e", service: "s" };
  const both = readOwnData({ mac, railway }, { mac: () => "mail sender\tKettle Help <help@fixturekettles.example>\n", railway: () => "project\tKnee surgery\n" });
  assert.deepEqual(both, { rows: [{ kind: "mail sender", value: "Kettle Help <help@fixturekettles.example>" }, { kind: "project", value: "Knee surgery" }], failed: [] }, "every place it keeps data, together");
  const down = readOwnData({ mac, railway: null }, { mac: () => { throw new Error("no socket"); } });
  assert.deepEqual(down.failed, ["Closedhand for Mac's database (open Closedhand)"]);
});

test("a fresh one-commit republish is compared with the tree it replaces, when OWN_DATA_BASE names it", () => {
  const { execFileSync } = require("node:child_process");
  const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
  const { outgoing } = require("./check-own-data");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-data-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
  const here = process.cwd();
  try {
    git("init", "-q");
    fs.writeFileSync(path.join(dir, "a.txt"), "Already public\n");
    git("add", "a.txt"); git("commit", "-q", "-m", "old");
    const old = git("rev-parse", "HEAD");
    fs.writeFileSync(path.join(dir, "a.txt"), "Already public\nHarbour House, Porto\n");
    git("add", "a.txt");
    const fresh = git("commit-tree", git("write-tree"), "-m", "fresh");
    process.chdir(dir);
    const texts = () => outgoing(fresh).map((l) => l.text).filter((t) => t !== "fresh" && t !== "");
    delete process.env.OWN_DATA_BASE;
    assert.deepEqual(texts(), ["Already public", "Harbour House, Porto"], "with no base, every line of a root commit is new");
    process.env.OWN_DATA_BASE = old;
    assert.deepEqual(texts(), ["Harbour House, Porto"], "with the base, only what it adds");
  } finally {
    delete process.env.OWN_DATA_BASE;
    process.chdir(here);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an email already in the public tree passes on a changed line; a new one, or a word, is still stopped", () => {
  const { execFileSync } = require("node:child_process");
  const os = require("node:os"), fs = require("node:fs"), path = require("node:path");
  const { alreadyPublic } = require("./check-own-data");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "own-data-"));
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" } }).trim();
  const here = process.cwd();
  try {
    git("init", "-q");
    fs.writeFileSync(path.join(dir, "a.txt"), "For help, write to help@lantern.example. Porto is lovely.\n");
    git("add", "a.txt"); git("commit", "-q", "-m", "old");
    const base = git("rev-parse", "HEAD");
    process.chdir(dir);
    assert.equal(alreadyPublic({ kind: "mail sender", value: "Help@Lantern.example" }, base), true, "the same address, in any case");
    assert.equal(alreadyPublic({ kind: "email", value: "mira@lantern.example" }, base), false, "a new address");
    assert.equal(alreadyPublic({ kind: "booking", value: "Porto" }, base), false, "a word, even one already public");
    assert.equal(alreadyPublic({ kind: "email", value: "help@lantern.example" }, null), false, "nothing to compare with");
  } finally {
    process.chdir(here);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
