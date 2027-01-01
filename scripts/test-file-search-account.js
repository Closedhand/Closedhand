// A File Search source names the account whose drive it reads: a Google
// Drive tile said only "Google Drive" with three Google accounts connected.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { withAccountEmails } = require("../webapp/source-account");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const connections = [
  { service: "google", metadata: { email: "first@example.com" } },
  { service: "google_extra_work", metadata: { email: "work@example.org" } },
  { service: "microsoft", metadata: { email: "ms@example.net" } },
  { service: "dropbox", metadata: {} },
];

test("each drive source carries the email of the account it reads", () => {
  const out = withAccountEmails([
    { id: "a", origin: "gdrive", path: "root", account: "google_extra_work" },
    { id: "b", origin: "gdrive", path: "root", account: null },
    { id: "c", origin: "onedrive", path: "/", account: null },
    { id: "d", origin: "gdrive", path: "root", account: "google_extra_gone" },
    { id: "e", origin: "dropbox", path: "" },
    { id: "f", origin: "cloud", path: "/workspace" },
  ], connections);
  assert.equal(out[0].account_email, "work@example.org");
  assert.equal(out[1].account_email, "first@example.com", "no account kept: the first one");
  assert.equal(out[2].account_email, "ms@example.net");
  assert.equal(out[3].account_email, "", "a connection since removed: nothing to name");
  assert.equal("account_email" in out[4], false, "only drives read by an account");
  assert.equal("account_email" in out[5], false);
});

test("the sources list sends it and the tile names it as Add source does", () => {
  assert.match(read("webapp/server.js"), /require\("\.\/source-account"\)\.withAccountEmails\(sources, conns\)/);
  const page = read("webapp/views/index.html");
  assert.match(page, /\+ \(s\.account_email \? ' (?:\\u00b7|\u00b7) ' \+ s\.account_email : ''\)\) \+ '<\/div>'/);
  assert.match(page, /'Google Drive' \+ \(a\.email \? ' (?:\\u00b7|\u00b7) ' \+ a\.email : ''\)/, "the same form as Add source");
});

// A second Google Drive could not be added: a source was one kind of drive
// and one folder, so every Drive's "root" was the same source, and the page
// never said the add was refused.
test("one source is one folder of one account's drive", () => {
  const sql = read("migrations/098_rag_sources_per_account.sql");
  assert.match(sql, /DROP CONSTRAINT IF EXISTS rag_sources_user_id_origin_path_key;/);
  assert.match(sql, /CREATE UNIQUE INDEX IF NOT EXISTS rag_sources_user_origin_account_path ON rag_sources \(user_id, origin, COALESCE\(account, ''\), path\);/);
  const server = read("webapp/server.js");
  assert.match(server, /acct = account === prefix \? null : account;/, "the first account kept as no account, as before");
  assert.match(server, /"That's already in Search\."/);
});

test("a refused add is said where it was made, and the list offers only what opens", () => {
  const page = read("webapp/views/index.html");
  const add = page.slice(page.indexOf("async function ragAddSourceWith("), page.indexOf("async function ragConnectSource("));
  assert.match(add, /if \(!resp\.ok\) return ragAddRefused\(out\.error/);
  assert.match(add, /note\.setAttribute\('role', 'alert'\)/);
  assert.match(page, /async function ragConnectSource\(origin, path\) \{\n  return ragAddSourceWith\(/);
  assert.match(page, /return ragAddSourceWith\(\{ origin: origin, path: path, selectedFiles: files,/);
  const menu = page.slice(page.indexOf("async function ragAddSource() {"), page.indexOf("var _originLabels"));
  assert.doesNotMatch(menu, /text-transform:uppercase|Coming soon|Notion|Local computer/, "no small-capital headings, nothing that can't be used");
  assert.match(menu, /if \(sources\.bridge\) ready \+= row/, "the Mac only when Closedhand can reach it");
  assert.match(menu, /if \(sources\.cloud\) ready \+= row/);
  assert.ok(menu.indexOf("'Your Mac'") < menu.indexOf("Google Drive") && menu.indexOf("Google Drive") < menu.indexOf("'Sandbox computer'"), "the Mac, the drives, then the sandbox computer");
  assert.match(read("webapp/server.js"), /bridge: !!process\.env\.CLOSEDHAND_DESKTOP \|\| !!process\.env\.CLOSEDHAND_WINDOWS_APP \|\| !!\(live && live\.readyState === 1\) \|\| paired\?\.status === "connected",/);
});

test("a result names the account whose drive it is on", () => {
  const page = read("webapp/views/index.html");
  assert.match(page, /ragGetOriginLabel\(r\.origin\) \+ \(_ragAccountOf\[r\.source_id\] \? ' \\u00b7 ' \+ _ragAccountOf\[r\.source_id\] : ''\)/);
  assert.match(read("webapp/server.js"), /\.\.\.\(d\.source_id \? \{ source_id: d\.source_id \} : \{\}\)/);
});

test("removing a source asks in place of its buttons, on a line of its own", () => {
  const page = read("webapp/views/index.html");
  assert.match(page, /askFirst\(btn\.closest\('\.rag-source-actions'\) \|\| btn, \{ text: 'Remove this source\?/);
});

test("adding or removing a source is said at the foot of the screen, as every change is", () => {
  const page = read("webapp/views/index.html");
  assert.match(page, /<link rel="stylesheet" href="\/delight\.css">/);
  assert.match(page, /<script src="\/delight\.js"><\/script>/, "the web chat has the one toast too");
  assert.match(page, /Delight\.toast\(resp\.ok \? 'Removed from Search\.' : 'Couldn\\u2019t remove it\. Try again\.', resp\.ok \? 'success' : 'error'\);/);
  assert.match(page, /ragStartPolling\(\);\n    Delight\.toast\('Added to Search\.', 'success'\);/);
});
