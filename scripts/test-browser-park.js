// A finished job's page does not keep running: after ten quiet minutes the
// bot's own tab goes blank and keeps its mark, and other tabs are left alone.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const server = fs.readFileSync(path.join(__dirname, "../sandbox-image/agent/server.js"), "utf8");
const helper = fs.readFileSync(path.join(__dirname, "../sandbox-image/agent/browser_helper.py"), "utf8");

function parker(targets, names, { from = {}, pointer = ["x:5 y:5"] } = {}) {
  const start = server.indexOf('const TAB_MARKER = "closedhand-bot";');
  const end = server.indexOf("setInterval(() => { noteLeftTabs()", start);
  const calls = [], closed = [];
  let looks = 0;
  const box = {
    console: { log() {} }, setTimeout: (f, ms) => (ms === 15000 ? {} : f()), Promise, JSON, Date, Map, Set, String, CDP_PORT: 9222,
    DESKTOP: false,
    cdpTargets: async () => targets,
    httpJson: async () => ({ webSocketDebuggerUrl: "browser" }),
    fetch: async (url) => { closed.push(url.split("/").pop()); },
    execFile: (cmd, args, opts, done) => done(null, pointer[Math.min(looks++, pointer.length - 1)] + " screen:0 window:1"),
    cdpCall: async (ws, method, params) => {
      if (method === "Target.getTargets") return { targetInfos: targets.map((t) => ({ targetId: t.id, openerId: from[t.id] })) };
      calls.push({ ws, method, params });
      if (method === "Runtime.evaluate" && params.expression === "window.name") return { result: { value: names[ws] } };
      return {};
    },
  };
  vm.runInNewContext(server.slice(start, end) + "\nthis.park = parkIdleTab; this.idle = () => { lastOnScreenAt = 0; }; this.botTabs = botTabs; this.note = noteLeftTabs; this.leftTabs = leftTabs; this.drives = DRIVES_SCREEN;", box);
  return { box, calls, closed };
}

test("the marker is the one the browser helper stamps", () => {
  assert.match(helper, /^TAB_MARKER = "closedhand-bot"$/m);
});

test("after a quiet spell only the bot's tab goes blank, and is marked again", async () => {
  const targets = [
    { type: "page", url: "https://www.booking.com/hotel", webSocketDebuggerUrl: "bot" },
    { type: "page", url: "https://mail.example.com/", webSocketDebuggerUrl: "person" },
    { type: "service_worker", url: "https://x/sw.js", webSocketDebuggerUrl: "sw" },
  ];
  const { box, calls } = parker(targets, { bot: "closedhand-bot", person: "" });
  await box.park();
  assert.equal(calls.length, 0, "nothing happens while the bot was busy recently");
  box.idle();
  await box.park();
  assert.equal(JSON.stringify(calls.filter((c) => c.method === "Page.navigate")), JSON.stringify([{ ws: "bot", method: "Page.navigate", params: { url: "about:blank" } }]));
  const bot = calls.filter((c) => c.ws === "bot").map((c) => c.params.expression || c.params.url);
  assert.deepEqual(bot, ["window.name", "about:blank", 'window.name = "closedhand-bot"'], "blanked, then marked again so the next call finds it");
  assert.ok(!calls.some((c) => c.ws === "sw"), "only pages");
  const before = calls.length;
  await box.park();
  assert.equal(calls.length, before, "once per quiet spell");
});

const page = (id, url = `https://${id}.example/`) => ({ id, type: "page", url, webSocketDebuggerUrl: id });

test("tabs a site opened from the bot's, and tabs that opened during its steps, close; the person's stay", async () => {
  const tabs = [page("person"), page("popup"), page("bot"), page("stray"), page("popup-of-popup"), page("persons-popup")];
  const { box, calls, closed } = parker(tabs, { bot: "closedhand-bot" }, { from: { popup: "bot", "popup-of-popup": "popup", "persons-popup": "person" } });
  box.botTabs.add("stray"); box.idle();
  await box.park();
  assert.deepEqual(closed.sort(), ["popup", "popup-of-popup", "stray"]);
  assert.deepEqual(calls.filter((c) => c.method === "Page.navigate").map((c) => c.ws), ["bot"]);
});

test("a tab that lost its mark is still the bot's, and one is always kept", async () => {
  const { box, calls, closed } = parker([page("lost")], {});
  box.botTabs.add("lost"); box.idle();
  await box.park();
  assert.deepEqual(closed, [], "closing the last tab would quit the browser");
  assert.ok(calls.some((c) => c.ws === "lost" && c.params.expression === 'window.name = "closedhand-bot"'));
});

// Chrome started again brings its old tabs back, unmarked. Ones it had no note
// of stayed open for good, and one was taken for an order's page (2026-12-23).
test("tabs that come back when the browser starts again close after a quiet spell; one opened since stays", async () => {
  const tabs = [page("old"), page("older"), page("bot"), { ...page("new"), url: "chrome://newtab/" }];
  const { box, calls, closed } = parker(tabs, { bot: "closedhand-bot" });
  await box.note();
  assert.deepEqual([...box.leftTabs], ["old", "older"], "not the bot's own, nor Chrome's");
  tabs.push(page("person"));
  await box.note();
  assert.ok(!box.leftTabs.has("person"), "looked at once for each start");
  await box.park();
  assert.deepEqual(closed, [], "not at once");
  box.idle(); await box.park();
  assert.deepEqual(closed.sort(), ["old", "older"]);
  assert.deepEqual(calls.filter((c) => c.method === "Page.navigate").map((c) => c.ws), ["bot"]);
});

test("every step in the visible browser says which tabs were left from before", () => {
  assert.match(server, /if \(onScreen\) await noteLeftTabs\(\)/);
  assert.match(server, /jobFields\(req\.body\), left \}/);
  assert.match(server, /if \(DESKTOP\) return; \/\/ the person's own Mac/);
});

test("nothing is tidied while the person's pointer moves", async () => {
  const { box, calls } = parker([page("bot")], { bot: "closedhand-bot" }, { pointer: ["x:5 y:5", "x:90 y:5"] });
  await box.park(); box.idle(); await box.park();
  assert.equal(calls.length, 0);
  box.idle(); await box.park();
  assert.ok(calls.length, "tidied once they have left it alone");
});

test("only work in this browser starts the quiet spell again, not the hidden one's", () => {
  assert.match(server, /if \(DRIVES_SCREEN\.test\(String\(code \|\| ""\)\)\) \{\n\s+if \(screenRest && !\(await screenRest\.needed\(res\)\)\) return;\n\s+browserUsed\(\);/);
  assert.match(server, /const onScreen = engine !== "headless";/);
  assert.match(server, /if \(onScreen\) \{ browserUsed\(\); hiddenDoneAt = 0; \}/);
  assert.match(server, /const PARK_AFTER_MS = 10 \* 60 \* 1000;/);
  const { box } = parker([], {});
  assert.ok(box.drives.test("p.chromium.connect_over_cdp(os.environ['CDP_URL'])"));
  assert.ok(!box.drives.test('requests.get("https://tables.example/")'));
});
