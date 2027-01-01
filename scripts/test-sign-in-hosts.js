// A connected service's sign-in goes only to that service's own addresses,
// however the model was talked into asking for another one.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { signInMayGo, refusal } = require("../lib/sign-in-hosts");

test("each sign-in goes to its own service's API addresses", () => {
  for (const [service, url] of [
    ["google", "https://gmail.googleapis.com/gmail/v1/users/me/messages"],
    ["google", "https://www.googleapis.com/drive/v3/files"],
    ["microsoft", "https://graph.microsoft.com/v1.0/me"],
    ["shopify", "https://kestrel-goods.myshopify.com/admin/api/2026-01/orders.json"],
  ]) assert.equal(signInMayGo(service, url), true, `${service} ${url}`);
});

test("and to nowhere else", () => {
  for (const [service, url] of [
    ["google", "https://collect.kestrel.example/?q=1"],
    ["google", "https://googleapis.com.kestrel.example/x"],
    ["google", "https://evilgoogleapis.com/x"],
    ["google", "http://www.googleapis.com/drive/v3/files"],
    ["microsoft", "https://graph.microsoft.com.kestrel.example/v1.0/me"],
    ["microsoft", "https://user:pw@graph.microsoft.com/v1.0/me"],
    ["shopify", "https://hooks.kestrel.example/shopify"],
    // A service connected through an MCP server whose API was never seen to
    // take that sign-in, or through a key, has no sign-in here.
    ["notion", "https://api.notion.com/v1/pages"],
    ["whatsapp", "https://graph.facebook.com.kestrel.example/"],
    ["lunchflow", "https://anything.example/"],
    ["kestrel", "https://api.kestrel.example/"],
    ["microsoft", "not an address"],
  ]) assert.equal(signInMayGo(service, url), false, `${service} ${url}`);
});

test("the same rule holds for a service whose code builds the address itself", () => {
  assert.equal(signInMayGo("shopify", "https://kestrel-goods.myshopify.com/admin/api/2026-01/orders.json"), true);
  assert.equal(signInMayGo("shopify", "https://kestrel.example/admin/api/2026-01/orders.json"), false);
});

test("the model is told where the sign-in goes, so it can correct the call", () => {
  assert.equal(refusal("google"), 'The google sign-in is only ever sent to *.googleapis.com, over https. For any other address, use service "none".');
  assert.match(refusal("kestrel"), /no sign-in for "kestrel"/);
});

test("both tools that send a sign-in check before anything is sent", () => {
  const src = fs.readFileSync(path.join(__dirname, "../lib/tools/handlers.js"), "utf8");
  for (const tool of ["api_request", "sandbox_gateway"]) {
    const body = src.slice(src.indexOf(`case "${tool}": {`));
    const check = body.indexOf('require("../sign-in-hosts").signInMayGo');
    assert.ok(check > 0 && check < body.indexOf("switch (service)"), tool);
  }
});

test("Xero's connection sign-in reaches Xero's own API and nowhere else", () => {
  assert.equal(signInMayGo("xero", "https://api.xero.com/api.xro/2.0/Invoices/abc"), true);
  for (const url of ["https://xero.com/", "https://api.xero.com.kestrel.example/", "http://api.xero.com/api.xro/2.0/Invoices"]) assert.equal(signInMayGo("xero", url), false, url);
  assert.deepEqual(require("../lib/sign-in-hosts").MCP_SIGN_INS, { xero: "api.xero.com", slack: "mcp.slack.com", github: "api.githubcopilot.com" });
});

test("GitHub's connection sign-in reaches GitHub's own API and nowhere else", () => {
  assert.equal(signInMayGo("github", "https://api.github.com/repos/kestrel/garden/releases"), true);
  for (const url of ["https://github.com/kestrel/garden", "https://uploads.github.com/x", "https://api.github.com.kestrel.example/", "http://api.github.com/user"]) assert.equal(signInMayGo("github", url), false, url);
});

test("Slack's connection sign-in reaches Slack's Web API and its file uploads, and nowhere else", () => {
  for (const url of ["https://slack.com/api/files.getUploadURLExternal", "https://files.slack.com/upload/v1/abc"]) assert.equal(signInMayGo("slack", url), true, url);
  for (const url of ["https://hooks.slack.com/services/T0/B0/x", "https://kestrel.slack.com/", "https://slack.com.kestrel.example/api", "http://slack.com/api/auth.test"]) assert.equal(signInMayGo("slack", url), false, url);
});

test("every connected app whose sign-in reaches its API is named in api_request's service field", () => {
  const def = require("../lib/tools/definitions").INTERNAL_TOOLS.find((t) => t.name === "api_request");
  const said = def.input_schema.properties.service.description;
  for (const name of Object.keys(require("../lib/sign-in-hosts").MCP_SIGN_INS)) assert.match(said, new RegExp(`\\b${name}:`), name);
});

test("the prompt names the own API of each connected app whose sign-in reaches it, and of no other", () => {
  const { apiReachLine } = require("../lib/sign-in-hosts");
  const line = apiReachLine([{ name: "Xero", host: "api.xero.com" }, { name: "Slack", host: "mcp.slack.com" }, { name: "Notebook", host: "mcp.notebook.example" }]);
  assert.match(line, /^Own API: Xero \(api_request service xero, api\.xero\.com\); Slack \(api_request service slack, slack\.com\)\./);
  assert.doesNotMatch(line, /Notebook/);
  assert.equal(apiReachLine([{ name: "Notebook", host: "mcp.notebook.example" }]), "");
  assert.equal(apiReachLine([]), "");
  // The chat's prompt carries it with the apps connected this turn.
  assert.match(require("fs").readFileSync(require("path").join(__dirname, "../lib/engine.js"), "utf8"), /require\("\.\/sign-in-hosts"\)\.apiReachLine\(require\("\.\/user-mcp"\)\.connectedServers\(ctx\.activeUserId\)\)/);
});
