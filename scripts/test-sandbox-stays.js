// A job in the sandbox computer's browser stays there. Asked about something
// bought from a shop, Closedhand read the shop's orders two pages at a time,
// was sent to its sign-in and not told so, and went looking through the tabs
// on the person's Mac, opening Safari in front of them (2026-12-22). Pages
// read together that lead to a sign-in now ask the person to sign in, as one
// page does; and the Mac's browser is used for a job begun in the sandbox
// only when they asked for their Mac. Runs the real queuedAsk() and the real
// sandbox_browse for an invented person: the model, the browser and the Mac
// are stood in for, with no network and no database.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

process.env.CTX_STRICT = "off";
function stub(name) {
  const fn = function () { return stub(name + "()"); };
  return new Proxy(fn, {
    get(_, key) {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === "then") return undefined;
      if (key === "__esModule") return false;
      if (key === Symbol.iterator) return function* () {};
      return stub(name + "." + String(key));
    },
    apply() { return stub(name + "()"); },
    construct() { return stub("new " + name); },
  });
}
const root = path.join(__dirname, "..");
const seen = {};
const resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  try { return resolve.call(this, request, parent, ...rest); }
  catch (e) { if (!request.startsWith(".") && !request.startsWith("/")) return "STUB:" + request; throw e; }
};
const text = (t) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } });
const nothing = new Proxy({}, { get: (_, key) => (key === "then" ? (ok) => Promise.resolve({ data: [], error: null }).then(ok) : () => nothing) });
// The shop's own pages want a sign-in; everything else reads.
const pageAt = (u) => (/shop\.example\/(orders|returns)/.test(u)
  ? { asked: u, url: `https://www.shop.example/ap/signin?return_to=${encodeURIComponent(u)}`, title: "Sign in", text: "Enter your email" }
  : { asked: u, url: u, title: "A page", text: "Words on the page." });
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain);
  const real = () => load.apply(this, arguments);
  if (String(resolved).startsWith("STUB:")) return stub(request);
  switch (path.relative(root, String(resolved))) {
    case "lib/db.js": return { supabase: { from: () => nothing, rpc: () => nothing } };
    case "lib/local-models.js": return stub("local-models");
    case "lib/storage.js": return { ...real(), saveStore: () => {} };
    case "lib/resume.js": return { ...real(), markInflight: async () => {}, clearInflight: async () => {} };
    case "lib/config.js": return { ...real(), dashboardBase: async () => "https://robin.closedhand.example" };
    case "lib/llm.js": {
      const create = async (params) => { seen.asked.push(JSON.stringify(params.messages.slice(-1))); return seen.script.shift() || text("Finished."); };
      return { ...real(), warmRole: () => {}, resolveUserModel: () => "fast-model", getUserLLMClient: () => ({ client: { messages: { create } }, provider: "custom" }),
        getInternalClient: () => ({ model: "quick", client: {} }), getStrongerClient: () => ({ client: {}, model: "deep-model" }) };
    }
    case "lib/task-model.js": return { ...real(), modelCall: async (_c, p, o) => {
      if (o?.purpose === "handover") return text("On it.");
      if (o?.purpose === "asked-for-change" && /own Mac/.test(p.system)) { seen.checks.push(p.messages[0].content); if (seen.wantsMac === null) throw new Error("busy"); return text(seen.wantsMac ? "yes" : "no"); }
      throw new Error("not in this test");
    } };
    case "lib/user-mcp.js": return { ...real(), getUserMcpTools: async () => [] };
    case "lib/brain.js": return { ...real(), fetchRelevantContext: async () => "" };
    case "lib/needs-recall.js": return { whatItNeeds: async () => "yes" };
    case "lib/hard-question.js": return { needsThought: async () => false };
    case "lib/agents.js": return { ...stub("agents"), startAgent: async () => { seen.started++; return { taskId: "task-1" }; } };
    case "lib/projects.js": return { ...real(), warm: async () => [], pickTouched: async () => null, openTurn: async () => null };
    case "lib/sandbox.js": return { ...real(), ensureSandbox: async () => {}, sandboxBrowse: async (_u, body) => {
      seen.browsed.push(body);
      if (body.op === "read_pages") return { result: { pages: body.urls.map(pageAt) } };
      return { result: { url: body.step?.url || "https://news.example/", title: "A page", outline: "[1] link \"Home\"" } };
    } };
    case "lib/tools/handlers.js": {
      const own = real();
      return new Proxy(own, { get: (t, k) => (k !== "handleInternalTool" ? t[k] : async (name, input) => {
        if (!name.startsWith("bridge_")) return t.handleInternalTool(name, input);
        seen.onMac.push(name); return { tabs: [] };
      }) });
    }
  }
  return real();
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
const handlers = require("../lib/tools/handlers");
Object.assign(console, quiet);
const gate = require("../lib/mac-gate");
const wall = require("../lib/sign-in-wall");

let n = 0;
const uses = (...calls) => ({ stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 }, content: calls.map(([name, input]) => ({ type: "tool_use", id: `t-${++n}`, name, input })) });
const reads = (...urls) => ["sandbox_browse", { action: "read_pages", browser: "headless", urls }];
const TABS = ["bridge_browser_list_tabs", { browser: "safari" }];
function person() {
  ctx.activeUserId = "u-test";
  ctx.activeUserStore = { userId: "u-test", profile: { display_name: "Robin", settings: { preferred_name: "Robin" }, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [], save: async () => {} };
  ctx.store = { conversations: { "u-test": [] }, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "whatsapp_linked";
  ctx.bridgeConnected = true;
}
async function turn(said, script, wantsMac = false) {
  Object.assign(seen, { asked: [], script: [...script], checks: [], onMac: [], browsed: [], started: 0, wantsMac });
  require("../lib/browse-engine")._reset();
  person();
  console.log = console.warn = console.error = process.env.SHOW ? console.info : () => {};
  try { return await engine.queuedAsk("u-test", said, null, "chat-1", {}); }
  finally { Object.assign(console, quiet); }
}

test("a shop's pages read together that lead to its sign-in hand the work over to ask them, and the Mac is left alone", async () => {
  await turn("The adapter I bought from the shop doesn't fit my clipper, was it meant to?",
    [uses(reads("https://www.shop.example/orders?q=clipper", "https://www.shop.example/orders?q=adapter")), uses(TABS)]);
  assert.equal(seen.started, 1, "a task takes it on, which asks them to sign in and waits");
  assert.deepEqual(seen.onMac, []);
  assert.deepEqual(seen.browsed.at(-1).step.action, "clear", "the sign-in page is put up for them in the visible browser");
});

test("a job begun in the sandbox browser does not move to the Mac's, however it tries, and is asked about once", async () => {
  const reply = await turn("Is there a table for two on Friday?", [
    uses(reads("https://tables.example/friday")), uses(TABS), uses(["bridge_launch_app", { app: "Google Chrome" }]),
    uses(["bridge_shell_run", { command: "osascript -e 'tell application \"Safari\" to get URL of front document'" }]), text("No table on Friday.")]);
  assert.equal(reply, "No table on Friday.");
  assert.deepEqual(seen.onMac, []);
  assert.equal(seen.checks.length, 1);
  assert.match(seen.checks[0], /Person's latest message: Is there a table for two on Friday\?/);
  assert.match(seen.asked[2], /Not run\. This job is in the sandbox computer's browser/, "the model is told why, and what to do");
});

test("asked for their Mac, it goes there; a check that fails keeps it off", async () => {
  await turn("Find the menu and open it in Safari on my Mac", [uses(reads("https://tables.example/menu")), uses(TABS), text("Open.")], true);
  assert.deepEqual(seen.onMac, ["bridge_browser_list_tabs"]);
  await turn("Find the menu", [uses(reads("https://tables.example/menu")), uses(TABS), text("Here.")], null);
  assert.deepEqual(seen.onMac, []);
});

test("without the sandbox browser first, the Mac is used as before and nothing is asked", async () => {
  await turn("What tabs do I have open?", [uses(TABS), text("None.")]);
  assert.deepEqual([seen.onMac, seen.checks], [["bridge_browser_list_tabs"], []]);
});

test("one closed page among others is said, and does not stop the reading", async () => {
  Object.assign(seen, { browsed: [] }); person();
  const out = await handlers.handleInternalTool("sandbox_browse", reads("https://www.shop.example/orders", "https://news.example/a")[1]);
  assert.equal(out.sign_in_needed, undefined);
  assert.match(out.pages[0].asks_sign_in, /open it on its own with outline/);
  assert.equal(out.pages[1].asks_sign_in, undefined);
});

test("which pages were sent to a sign-in, and which only look like one", () => {
  const sent = (asked, url, title = "") => wall.sentToSignIn([{ asked, url, title }]).length;
  assert.equal(sent("https://www.shop.example/orders", "https://www.shop.example/ap/signin?x=1", "Sign in"), 1);
  assert.equal(sent("https://mail.example/inbox", "https://accounts.google.com/v3/x"), 1);
  assert.equal(sent("https://help.example/how-to-log-in-to-your-account", "https://help.example/how-to-log-in-to-your-account/", "How to log in to your account"), 0);
  assert.equal(sent("https://shop.example/login", "https://www.shop.example/ap/signin"), 0, "asked for by name");
  assert.equal(wall.sentToSignIn([{ asked: "https://a.example/", error: "Not read." }]).length, 0);
});

test("what counts as the Mac's browser", () => {
  for (const [name, input] of [["bridge_browser_open_url", { url: "https://a.example" }], ["bridge_input_mouse_click", { x: 1, y: 1 }], ["bridge_launch_app", { app: "Safari" }],
    ["bridge_ax_read_ui", { app: "Google Chrome" }], ["bridge_shell_run", { command: "open https://a.example" }], ["bridge_shell_run", { command: "open -a Safari" }]]) assert.equal(gate.usesMacBrowser(name, input), true, name);
  for (const [name, input] of [["bridge_files_read", { path: "~/Downloads/receipt.pdf" }], ["bridge_launch_app", { app: "Notes" }], ["bridge_ax_click", { app: "Mail", title: "Search" }],
    ["bridge_shell_run", { command: "ls ~/Library/Safari" }], ["sandbox_browse", {}]]) assert.equal(gate.usesMacBrowser(name, input), false, name);
});

test("carrying on after a yes remembers the sandbox browser was used, for that request only", () => {
  const browsed = { role: "assistant", content: [{ type: "tool_use", id: "1", name: "sandbox_browse", input: {} }] };
  const result = { role: "user", content: [{ type: "tool_result", tool_use_id: "1", content: "{}" }] };
  assert.equal(gate.sandboxBrowsed([{ role: "user", content: "book it" }, browsed, result, { role: "assistant", content: [{ type: "tool_use", id: "2", name: "gmail_send" }] }, result]), true);
  assert.equal(gate.sandboxBrowsed([{ role: "user", content: "book it" }, browsed, result, { role: "user", content: "what's open on my Mac?" }]), false);
  assert.equal(gate.sandboxBrowsed(undefined), false);
});
