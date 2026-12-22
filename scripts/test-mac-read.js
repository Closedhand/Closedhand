// A page the sandbox computer is signed out of is read once in the browser on
// the person's own Mac before they are asked to sign in (lib/mac-read.js):
// that address and nothing else, never in a run nobody asked for just then,
// and the reply says so. Runs the real sandbox_browse for an invented person;
// the sandbox's browser and the Mac are stood in for.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const fs = require("node:fs");
const path = require("node:path");

process.env.CTX_STRICT = "off";
function stub(name) {
  return new Proxy(function () { return stub(name); }, {
    get(_, key) {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === "then" || key === "__esModule") return undefined;
      if (key === Symbol.iterator) return function* () {};
      return stub(`${name}.${String(key)}`);
    },
    apply() { return stub(name); },
    construct() { return stub(name); },
  });
}
const root = path.join(__dirname, "..");
const resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  try { return resolve.call(this, request, parent, ...rest); }
  catch (e) { if (!request.startsWith(".") && !request.startsWith("/")) return "STUB:" + request; throw e; }
};
const nothing = new Proxy({}, { get: (_, key) => (key === "then" ? (ok) => Promise.resolve({ data: [], error: null }).then(ok) : () => nothing) });
let browsed = [], kind = null;
const signIn = (u) => ({ asked: u, url: `https://www.shop.example/ap/signin?return_to=${encodeURIComponent(u)}`, title: "Sign in", text: "Enter your email" });
const pageAt = (u) => (/shop\.example/.test(u) ? signIn(u) : { asked: u, url: u, title: "A page", text: "Words on the page." });
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain);
  const real = () => load.apply(this, arguments);
  if (String(resolved).startsWith("STUB:")) return stub(request);
  switch (path.relative(root, String(resolved))) {
    case "lib/db.js": return { supabase: { from: () => nothing, rpc: () => nothing } };
    case "lib/config.js": return { ...real(), dashboardBase: async () => "https://robin.closedhand.example" };
    case "lib/task-model.js": return { ...real(), currentTask: () => (kind ? { kind } : undefined) };
    case "lib/sandbox.js": return { ...real(), ensureSandbox: async () => {}, sandboxBrowse: async (_u, body) => {
      browsed.push(body);
      if (body.op === "read_pages") return { result: { pages: body.urls.map(pageAt) } };
      return { result: { ...pageAt(body.step.url || "https://www.shop.example/orders"), outline: "[1] textbox \"Email\"" } };
    } };
  }
  return real();
};
const quiet = console.log;
console.log = () => {};
const { handleInternalTool } = require("../lib/tools/handlers");
const ctx = require("../lib/context");
const mac = require("../lib/mac-read");
console.log = quiet;

const ORDERS = "Your orders. Clipper adapter, ordered 3 December, fits models 8 and 9 only.";
let asked = [], answer;
global.fetch = async (_url, options) => {
  const body = JSON.parse(options.body);
  asked.push([body.action, body.params.urls]);
  return { ok: true, json: async () => ({ data: typeof answer === "function" ? { pages: body.params.urls.map(answer) } : answer }) };
};
const signedIn = (url) => ({ text: ORDERS, url, title: "Your orders", browser: "Safari", truncated: false });
let person = 0;
async function browse(input, { mac: gives, as = null, same = false } = {}) {
  if (!same) person++;
  ctx.activeUserId = `u-${person}`; ctx.activeUserStore = { userId: ctx.activeUserId, profile: {}, connections: {} };
  asked = []; browsed = []; answer = gives; kind = as;
  console.log = () => {};
  try { return await handleInternalTool("sandbox_browse", input); } finally { console.log = quiet; kind = null; }
}
const outline = { action: "outline", url: "https://www.shop.example/orders" };
const both = { action: "read_pages", urls: ["https://www.shop.example/orders?q=clipper", "https://www.shop.example/orders?q=adapter"] };

test("signed out on the sandbox computer, the page is read on their Mac and nobody is asked to sign in", async () => {
  const out = await browse(outline, { mac: signedIn });
  assert.deepEqual(asked, [["browser.read_pages", [outline.url]]], "that address, once, and nothing else");
  assert.equal(out.text, ORDERS);
  assert.deepEqual(out.read_on_mac, { site: "shop.example", browser: "Safari" });
  assert.equal(out.sign_in_needed, undefined);
  assert.equal(out.outline, undefined, "the sign-in page's own boxes are not offered to click");
  assert.ok(!browsed.some((b) => b.step?.action === "clear"), "no sign-in page is put up for them");
});

test("pages read together are read there together, in one go", async () => {
  const out = await browse(both, { mac: signedIn });
  assert.deepEqual(asked, [["browser.read_pages", both.urls]]);
  assert.deepEqual(out.pages.map((p) => p.text), [ORDERS, ORDERS]);
  assert.equal(out.sign_in_needed, undefined);
});

test("not read there, they are asked to sign in on the sandbox computer as before", async () => {
  const cases = { "switched off": { error: "Browser is switched off in the Closedhand menu in the menu bar." }, "in Chrome": { skipped: "they are using Chrome" },
    "an older app": { error: "Unknown action" }, "signed out there": (url) => signIn(url), "not opened": () => ({ text: "Safari Can\u2019t Connect to the Server\nSafari can\u2019t open the page \u201cwww.shop.example/orders\u201d because Safari can\u2019t connect to the server \u201cwww.shop.example\u201d.", url: outline.url, title: "Failed to open page", browser: "Safari" }),
    "an empty page": () => ({ text: "  ", url: outline.url, title: "Shop", browser: "Chrome" }) };
  for (const [what, gives] of Object.entries(cases)) {
    const one = await browse(outline, { mac: gives });
    assert.match(one.sign_in_needed, /Ask them to sign in/, what);
    assert.equal(one.read_on_mac, undefined, what);
    const several = await browse(both, { mac: gives });
    assert.match(several.sign_in_needed, /Ask them to sign in/, what);
    assert.equal(asked.length, 1, what);
  }
});

test("of pages read together, one read there and one not: the reading goes on, and the closed one says so", async () => {
  const out = await browse(both, { mac: (url) => (/adapter/.test(url) ? signIn(url) : signedIn(url)) });
  assert.equal(out.sign_in_needed, undefined);
  assert.equal(out.pages[0].text, ORDERS);
  assert.match(out.pages[1].asks_sign_in, /open it on its own with outline/);
});

test("asked for again, the job needs more than its words, so they are asked to sign in", async () => {
  await browse(outline, { mac: signedIn });
  const again = await browse(outline, { mac: signedIn, same: true });
  assert.deepEqual(asked, []);
  assert.match(again.sign_in_needed, /Ask them to sign in/);
});

test("the later parts of a long page come from the one reading of it", async () => {
  const long = Array.from({ length: 20000 }, (_, i) => `Order ${i}`).join("\n");
  const read = { action: "read_pages", urls: [outline.url] };
  const first = await browse(read, { mac: (url) => ({ ...signedIn(url), text: long }) });
  assert.match(first.pages[0].text, /Read on with read_pages for this page, part 2/);
  const second = await browse({ ...read, part: 2 }, { mac: signedIn, same: true });
  assert.deepEqual(asked, []);
  assert.match(second.pages[0].text, /\[Part 2 of/);
});

test("a click, or a routine or reminder running by itself, never opens a page on their Mac", async () => {
  await browse({ action: "click", ref: 1, url: outline.url }, { mac: signedIn });
  assert.deepEqual(asked, []);
  for (const as of ["automation", "reminder"]) {
    const out = await browse(outline, { mac: signedIn, as });
    assert.deepEqual(asked, [], as);
    assert.match(out.sign_in_needed, /Ask them to sign in/);
  }
  await browse(outline, { mac: signedIn, as: "agent" });
  assert.equal(asked.length, 1, "a task they set going may");
});

test("an address that does something when opened, or is not a public page, is never opened there", () => {
  for (const url of ["https://www.shop.example/orders", "https://www.shop.example/gp/css/order-history?ref=nav", "https://news.example/how-senders-pay-attention", "https://bank.example/accounts/12"]) assert.equal(mac.mayRead(url), true, url);
  for (const url of ["https://shop.example/logout", "https://shop.example/sign-out?x=1", "https://shop.example/cart?action=delete&id=4", "https://list.example/unsubscribe/abc", "https://shop.example/add-to-cart/9", "https://shop.example/orders/cancel-order?id=2", "https://list.example/confirm_email?t=1",
    "https://pay.example/transfer?to=1", "https://a.example/%64elete/1", "http://shop.example/orders", "https://127.0.0.1/x", "https://192.168.1.1/", "https://robin:pw@shop.example/", "https://shop.example/login", "file:///etc/hosts", "nonsense"]) assert.equal(mac.mayRead(url), false, url);
});

test("the reply says a page was read on their Mac, once, unless it already does", () => {
  const used = (...pages) => [{ role: "user", content: [{ type: "tool_result", content: JSON.stringify({ pages: pages.map((url) => mac.noteFor({ url, browser: "Safari" })) }) }] }];
  assert.equal(mac.withMacLine("It fits models 8 and 9.", used("https://www.shop.example/a", "https://www.shop.example/b")),
    "It fits models 8 and 9.\n\nI read shop.example in Safari on your Mac, as you're signed out there on the sandbox computer.");
  assert.match(mac.withMacLine("Done.", used("https://a.example/", "https://b.example/")), /I read a\.example and b\.example in Safari/);
  const said = "I checked your orders on your Mac: it fits models 8 and 9.";
  assert.equal(mac.withMacLine(said, used("https://shop.example/a")), said);
  assert.equal(mac.withMacLine("Hello.", [{ role: "user", content: "hi" }]), "Hello.");
  for (const file of ["lib/engine.js", "lib/task-delivery.js"]) assert.match(fs.readFileSync(path.join(root, file), "utf8"), /require\("\.\/mac-read"\)\.withMacLine\(/, file);
});

test("on the Mac it is under the Browser switch, reads only, and closes only what it opened", () => {
  const manager = fs.readFileSync(path.join(root, "bridge-app/Sources/BridgeManager.swift"), "utf8");
  assert.match(manager, /case "browser\.read_pages":\s+guard shareBrowser else[^\n]+\n\s+return await PageReader\.read\(params: params, useApps: unrestrictedMode\)/);
  const reader = fs.readFileSync(path.join(root, "bridge-app/Sources/Bridges/PageReader.swift"), "utf8");
  assert.doesNotMatch(reader, /do JavaScript|execute |keystroke|System Events|AXPress|SetAttributeValue|NSPasteboard/);
  assert.match(reader, /defer \{ _ = run\("tell application \\"Safari\\" to if \\\(still\) then close \\\(tab\)"\) \}/);
  const chrome = reader.slice(reader.indexOf("static func inChrome("));
  assert.ok(chrome.indexOf("!onTop(chrome) else { return skipped") < chrome.indexOf("make new tab"), "never while they are in Chrome");
  assert.match(chrome, /if onTop\(chrome\) \{ return/, "and left at once when they go to it");
});
