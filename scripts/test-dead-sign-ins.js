// A Google or Microsoft sign-in its provider will never accept again is
// flagged to sign in again, so the dashboard says so instead of "connected"
// while every sync fails. Deleting the Google project a mailbox was connected
// through used to give "Project #… has been deleted" on every read, then
// deleted_client on renewal, and neither was recognised.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const google = require("../lib/services/google");
const microsoft = require("../lib/services/microsoft");

test("the refusals that never pass are recognised, and passing failures are not", () => {
  for (const msg of ["Token refresh failed: invalid_grant", "Token refresh failed: deleted_client", "Token refresh failed: invalid_client", "Token refresh failed: unauthorized_client"]) {
    assert.match(msg, google.DEAD_SIGN_IN, msg);
  }
  for (const msg of ["Token refresh failed: invalid_request", "getaddrinfo ENOTFOUND oauth2.googleapis.com", "Google API timeout", "Token refresh failed: temporarily_unavailable"]) {
    assert.doesNotMatch(msg, google.DEAD_SIGN_IN, msg);
  }
  assert.match("Microsoft token refresh failed: invalid_grant: AADSTS70000: The provided grant is not valid.", microsoft.DEAD_SIGN_IN);
  assert.match("Microsoft token refresh failed: unauthorized_client: AADSTS700016: Application not found.", microsoft.DEAD_SIGN_IN);
  assert.doesNotMatch("Microsoft token refresh failed: temporarily_unavailable", microsoft.DEAD_SIGN_IN);
});

test("a read refused because the Google project is gone flags the account", async () => {
  const deleted = new Error('Google API 403: {"error":{"code":403,"message":"Project #123456789012 has been deleted.","status":"PERMISSION_DENIED"}}');
  assert.equal(google.isDeletedAppError(deleted), true);
  assert.equal(google.isDeletedAppError(new Error("Google API 403: Rate Limit Exceeded")), false);
  const flagged = [];
  const store = { markConnectionReconnectRequired: async (service, reason) => flagged.push([service, reason]) };
  assert.equal(await google.markGoogleScopeFailure(deleted, store, "google_extra_sam"), true);
  assert.equal(await google.markGoogleScopeFailure(new Error("Google API 500: backend error"), store, "google"), false);
  assert.deepEqual(flagged, [["google_extra_sam", "its Google app is gone"]]);
});

// A box left unticked at Google's sign-in: what Google refuses is said in
// plain words with the way to give it, and only that part is set aside.
test("a read refused for want of access marks only that part, and says how to give it", async () => {
  assert.equal(google.refusedPart("GET", "https://gmail.googleapis.com/gmail/v1/users/me/messages?q=x"), "mail");
  assert.equal(google.refusedPart("GET", "https://gmail.googleapis.com/gmail/v1/users/me/drafts"), "mail");
  assert.equal(google.refusedPart("PUT", "https://gmail.googleapis.com/gmail/v1/users/me/drafts/d1"), "drafts");
  assert.equal(google.refusedPart("POST", "https://gmail.googleapis.com/gmail/v1/users/me/messages/send"), "drafts");
  assert.equal(google.refusedPart("GET", "https://www.googleapis.com/calendar/v3/calendars/primary/events"), "calendar");
  assert.equal(google.refusedPart("GET", "https://www.googleapis.com/drive/v3/files"), "drive");
  assert.equal(google.refusedPart("POST", "https://www.googleapis.com/upload/drive/v3/files"), "drive_files");
  const refused = Object.assign(new Error(google.leftOutLine("calendar")), { part: "calendar" });
  assert.equal(refused.message, "Google API 403: insufficient authentication scopes. When this Google account was connected, Closedhand wasn't allowed to use this account's calendar. Tell them to sign in to Google again from the dashboard and tick Select all on Google's last screen.");
  assert.equal(google.isMissingScopeError(refused), true, "still known as a scope refusal");
  const missing = [], flagged = [];
  const store = { markConnectionMissing: async (service, part) => missing.push([service, part]), markConnectionReconnectRequired: async (service, reason) => flagged.push([service, reason]) };
  assert.equal(await google.markGoogleScopeFailure(refused, store, "google_extra_sam"), true);
  assert.deepEqual(missing, [["google_extra_sam", "calendar"]]);
  assert.deepEqual(flagged, [], "the rest of the account keeps working");
  const src = read("lib/services/google.js");
  assert.match(src, /const part = isMissingScopeError\(e\) \? refusedPart\(method, url\) : null;\n\s+reject\(part \? Object\.assign\(new Error\(leftOutLine\(part\)\), \{ part \}\) : e\);/);
  assert.match(read("user-store.js"), /async markConnectionMissing\(service, part\) \{\n[\s\S]{0,200}if \(!conn \|\| had\.includes\(part\)\) return;\n\s+conn\.metadata = \{ \.\.\.\(conn\.metadata \|\| \{\}\), missing_access: \[\.\.\.had, part\] \};/);
  assert.match(read("lib/tools/handlers.js"), /const msg = e\.part\n\s+\? `\$\{e\.message\} Give them the revised wording meanwhile\.`/);
});

test("a renewal refused for good flags the account, for Google and Microsoft alike", () => {
  const g = read("lib/services/google.js"), m = read("lib/services/microsoft.js");
  assert.match(g, /const dead = DEAD_SIGN_IN\.exec\(e\?\.message \|\| ""\);\n\s*if \(dead\) \{/);
  assert.match(m, /const dead = DEAD_SIGN_IN\.exec\(e\?\.message \|\| ""\);\n\s*if \(dead\) \{/);
  assert.match(m, /reject\(new Error\(`Microsoft token refresh failed: \$\{data\.error\}/, "the error code survives into the message");
});

test("a Microsoft account flagged to sign in again is not used until it is", () => {
  const conns = { microsoft: { tokens: { access_token: "a", refresh_token: "r", expiry: Date.now() + 3600000 }, metadata: { email: "sam@example.com", reconnect_required: true } } };
  const store = { connections: conns, getConnection: (k) => conns[k] };
  assert.equal(microsoft.isMicrosoftConnected(store), false);
  assert.equal(microsoft.listMicrosoftAccounts(store)[0].needsSignIn, true);
  delete conns.microsoft.metadata.reconnect_required;
  assert.equal(microsoft.isMicrosoftConnected(store), true);
});
