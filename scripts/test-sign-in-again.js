// A saved connection Google or Microsoft stopped accepting (the bot flags it
// reconnect_required) is not shown as connected: setup and the dashboard ask
// the person to sign in again, and signing in again clears the flag.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const health = require("../webapp/connection-health");

test("connections split into working ones and ones to sign in to again", () => {
  const rows = [
    { service: "google", metadata: { email: "a@example.com", reconnect_required: true, reconnect_reason: "dead refresh token" } },
    { service: "microsoft", metadata: { email: "b@example.com" } },
    { service: "shopify", metadata: null },
    { service: null },
  ];
  assert.deepEqual(health.split(rows), { working: ["microsoft", "shopify"], signInAgain: ["google"] });
  assert.deepEqual(health.split(null), { working: [], signInAgain: [] });
  assert.deepEqual(health.cleared(rows[0].metadata), { email: "a@example.com" });
  assert.equal(health.cleared(null), null);
});

// Setup's state with the database and apps stood in for.
async function setupStateWith(rows) {
  const stubs = {
    "./db": { isDbConfigured: () => true, supabase: { from: (table) => query(table, rows) } },
    "./admin": { getAdminUserId: () => "admin" },
    "./google-app": { app: () => null, canReturnTo: () => false },
    "./microsoft-app": { appId: () => null },
  };
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (parent && parent.filename && parent.filename.endsWith(path.join("webapp", "setup-state.js")) && stubs[request]) return stubs[request];
    return load.call(this, request, parent, ...rest);
  };
  try {
    delete require.cache[require.resolve("../webapp/setup-state")];
    return await require("../webapp/setup-state").getSetupState();
  } finally {
    Module._load = load;
  }
}
function query(table, rows) {
  const result = table === "connections" ? { data: rows } : table === "profiles" ? { data: { settings: {} } } : { data: [] };
  const chain = { select: () => chain, eq: () => chain, limit: () => chain, single: async () => result, then: (ok, bad) => Promise.resolve(result).then(ok, bad) };
  return chain;
}

test("setup: a flagged Google is not connected and asks to sign in again", async () => {
  const flagged = await setupStateWith([{ service: "google", metadata: { email: "a@example.com", reconnect_required: true } }]);
  assert.equal(flagged.googleConnected, false);
  assert.equal(flagged.googleSignInAgain, true);
  assert.equal(flagged.googleAccount.email, "a@example.com", "the note can say which account");
  assert.equal(flagged.steps.find((x) => x.key === "accounts").done, true, "setup stays finished, so the dashboard stays open");
  const fine = await setupStateWith([{ service: "google", metadata: { email: "a@example.com" } }]);
  assert.equal(fine.googleConnected, true);
  assert.equal(fine.googleSignInAgain, false);
  const ms = await setupStateWith([{ service: "microsoft", metadata: { reconnect_required: true } }]);
  assert.equal(ms.microsoftConnected, false);
  assert.equal(ms.microsoftSignInAgain, true);
});

test("the dashboard and setup pages say sign in again, and signing in clears the flag", () => {
  const server = read("webapp/server.js");
  assert.match(server, /services: health\.working,\n\s*signInAgain: health\.signInAgain,/, "the dashboard's status lists only working connections");
  assert.match(server, /const kept = metadata \|\| health\.cleared\(previous\?\.\[0\]\?\.metadata\);/);
  const setup = read("webapp/views/setup.html");
  for (const id of ["g-again", "g-again-badge", "m-again", "m-again-badge"]) assert.match(setup, new RegExp(`id="${id}"`), id);
  assert.match(setup, /againNote\("g", st\.googleSignInAgain, st\.googleAccount\)/);
  assert.match(setup, /againNote\("m", st\.microsoftSignInAgain, st\.microsoftAccount\)/);
  const dashboard = read("webapp/views/dashboard.html");
  assert.match(dashboard, /<span class="int-badge problem" title="\$\{stopped \? "Its sign-in stopped working" : lacks \? "Some access wasn't given when you signed in"/);
  // Yellow, as everything meaning the person's account needs them.
  assert.match(dashboard, /\.int-card \.int-badge\.problem \{[^}]*background: var\(--warn\); color: var\(--bg\);/);
  assert.match(dashboard, /\.tab\.has-attn::after \{[^}]*background: var\(--warn\);/);
  assert.match(dashboard, /\.conn-resource \.conn-badge-warn \{\n\s+font-size: 0\.8125rem;\n\s+color: var\(--warn\);/);
  assert.match(dashboard, /if \(m\.reconnect_required\) \{/);
});

// Google's last sign-in screen has a box for each kind of access. What was
// left unticked is known from Google's answer as the person signs in, said in
// setup and on the dashboard with the way back, and the parts given keep
// working: the bot's sync leaves the missing ones alone, so Google's refusal
// never stops the whole account under "stopped accepting".
const ASKED = [
  "openid", "https://www.googleapis.com/auth/userinfo.email", "https://www.googleapis.com/auth/userinfo.profile",
  "https://www.googleapis.com/auth/gmail.readonly", "https://www.googleapis.com/auth/gmail.compose",
  "https://www.googleapis.com/auth/calendar.events.owned", "https://www.googleapis.com/auth/drive.readonly", "https://www.googleapis.com/auth/drive.file",
];
test("what Google did not grant is read from its answer, and said in plain words", () => {
  // The list above is the one the app asks for: a scope renamed there would
  // otherwise never be found missing.
  const asked = read("webapp/server.js").match(/scopes: \[\n\s+"openid",[\s\S]*?\],\n\s+extraAuthParams: \{ access_type: "offline"/)[0];
  for (const scope of ASKED) assert.ok(asked.includes(`"${scope}"`), scope);
  assert.equal((asked.match(/"https:\/\/www\.googleapis\.com\/auth\//g) || []).length, ASKED.length - 1, "no scope asked for that this test leaves out");
  const all = ASKED.join(" ");
  assert.deepEqual(health.missingGoogleAccess(ASKED, all), []);
  const noCalendar = ASKED.filter((s) => !s.includes("calendar")).join(" ");
  assert.deepEqual(health.missingGoogleAccess(ASKED, noCalendar), ["calendar"]);
  const basicsOnly = "openid https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile";
  assert.deepEqual(health.missingGoogleAccess(ASKED, basicsOnly), ["mail", "drafts", "calendar", "drive", "drive_files"]);
  assert.equal(health.missingGoogleAccess(ASKED, undefined), null, "no list from Google: nothing judged");
  assert.equal(health.missingGoogleAccess(ASKED, ""), null);
  // Only what was asked for counts: a person's own project may ask for less.
  assert.deepEqual(health.missingGoogleAccess(ASKED.filter((s) => !s.includes("drive")), basicsOnly), ["mail", "drafts", "calendar"]);

  const line = (list) => `Google didn't give Closedhand full access to your ${list}. Sign in again and tick Select all on Google's last screen.`;
  assert.equal(health.lacksLine(["calendar"]), line("calendar"));
  assert.equal(health.lacksLine(["drafts", "drive_files"]), line("mail and Drive"));
  assert.equal(health.lacksLine(["mail", "drafts", "calendar", "drive", "drive_files"]), line("mail, calendar and Drive"));
  assert.equal(health.lacksLine([]), null);
  assert.equal(health.lacksLine(undefined), null);

  const rows = [
    { service: "google", metadata: { email: "a@example.com", missing_access: ["calendar"] } },
    { service: "google_extra_b", metadata: { email: "b@example.com", missing_access: ["drive"], reconnect_required: true } },
    { service: "google_extra_c", metadata: { email: "c@example.com" } },
  ];
  assert.deepEqual(health.lacking(rows), ["google"], "a flagged one asks to sign in again already");
  assert.deepEqual(health.split(rows).working, ["google", "google_extra_c"], "missing access still works");
  assert.deepEqual(health.cleared({ email: "a@example.com", missing_access: ["calendar"] }), { email: "a@example.com" }, "worked out afresh on signing in again");
});

test("setup says what a Google account lacks, and keeps it connected", async () => {
  const short = await setupStateWith([{ service: "google", metadata: { email: "a@example.com", missing_access: ["calendar", "drive"] } }]);
  assert.equal(short.googleConnected, true);
  assert.equal(short.googleSignInAgain, false);
  assert.equal(short.googleAccount.lacks, "Google didn't give Closedhand full access to your calendar and Drive. Sign in again and tick Select all on Google's last screen.");
  const whole = await setupStateWith([{ service: "google", metadata: { email: "a@example.com" } }]);
  assert.equal(whole.googleAccount.lacks, null);
});

test("signing in records what Google left out, setup and the dashboard say it, and sync leaves it alone", () => {
  const server = read("webapp/server.js");
  assert.match(server, /if \(\/\^google\(\?:\$\|_extra_\)\/\.test\(serviceKey\)\) \{\n\s+const missing = health\.missingGoogleAccess\(svc\.scopes, tokens\.raw\?\.scope\);\n\s+if \(missing\?\.length\) row\.metadata = \{ \.\.\.\(row\.metadata \|\| \{\}\), missing_access: missing \};/);
  assert.match(server, /lacks: require\("\.\/connection-health"\)\.lacksLine\(c\.metadata\?\.missing_access\),/);
  assert.match(server, /signInAgain: health\.signInAgain,\n(\s+\/\/.*\n)*\s+lacking,/);
  const setup = read("webapp/views/setup.html");
  assert.match(setup, /<p class="note warn" id="g-missing" hidden><\/p>\n\s+<a class="cta" id="g-missing-go" href="\/auth\/google\?return=setup" target="_blank" rel="noopener" hidden>Sign in again<\/a>/);
  assert.match(setup, /\$\("#g-missing"\)\.textContent = lacks;/);
  assert.match(setup, /\$\("#g-reads"\)\.hidden = !!lacks;/, "never says it reads what it can't");
  const dashboard = read("webapp/views/dashboard.html");
  assert.match(dashboard, /const stopped = signInAgain\.includes\(key\), lacks = lacking\.includes\(key\);\n\s+const again = stopped \|\| lacks;/);
  assert.match(dashboard, /\} else if \(c\.lacks\) \{\n(\s+\/\/.*\n)*\s+rows\.push\(`<p class="conn-again">\$\{escHtml\(c\.lacks\)\}<\/p>`/);
  assert.match(dashboard, /if \(ex\.lacks && !ex\.metadata\?\.reconnect_required\) \{/);
  assert.match(dashboard, /const off = \(m\.missing_access \|\| \[\]\)\.map\(p => refused\[p\]\)\.filter\(Boolean\);/, "the Permissions row strikes out what was not given");
  const sync = read("lib/services/data-sync.js");
  assert.match(sync, /if \(!loadGoogleTokens\(userStore, serviceKey\) \|\| leftOut\(userStore, serviceKey, "mail"\)\) return;/);
  assert.match(sync, /if \(!loadGoogleTokens\(userStore, serviceKey\) \|\| leftOut\(userStore, serviceKey, "calendar"\)\) return;/);
});
