// A code a site texts the person while Closedhand signs them in is put in the
// way a WhatsApp or email code is (lib/sign-in-codes.js): their Mac's Messages
// app holds what their phone gets by text, and Closedhand for Mac or
// Closedhand Bridge reads the last few minutes of it, read-only, while the
// menu's Messages switch is on and macOS allows it (Full Disk Access).
// Invented senders and codes only; the Mac is a stand-in.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");

// The Mac, as the bot reaches it (lib/services/bridge-relay.js), and the
// database and WhatsApp as waysHeard reads them.
const mac = { asked: [], answer: async () => [] };
const stub = (file, exports) => {
  const p = require.resolve(path.join(ROOT, file));
  require.cache[p] = { id: p, filename: p, loaded: true, exports };
};
stub("lib/services/bridge-relay.js", {
  bridgeRequest: async (userId, action, params, timeoutMs) => { mac.asked.push({ userId, action, params, timeoutMs }); return mac.answer(userId, params); },
});
const noRows = { select: () => noRows, eq: () => noRows, gte: () => noRows, order: () => noRows, limit: async () => ({ data: [] }) };
stub("lib/db.js", { supabase: { from: () => noRows } });
stub("lib/platforms/whatsapp-linked.js", { selfChat: () => null });
const codes = require("../lib/sign-in-codes");

// Time that moves only when the test says.
let now = Date.parse("2026-11-03T09:00:00Z");
const realNow = Date.now;
test.before(() => { Date.now = () => now; });
test.after(() => { Date.now = realNow; });

test("a code texted by the site is found, by text, and the Mac is asked only for what came since the wait began", async () => {
  const since = now - 30000;
  mac.asked = [];
  mac.answer = async () => [
    { from: "+15550100", text: "See you at 7, flat 4418", at: now - 2000 },
    { from: "32665", text: "Your Instagram code is 482913. Don't share it.", at: now - 1000 },
  ];
  const found = await codes.freshCode("u-text", { site: "instagram.com", since, via: ["sms"] });
  assert.deepEqual({ code: found.code, via: found.via }, { code: "482913", via: "sms" });
  assert.deepEqual(mac.asked.map((a) => [a.action, a.params.since]), [["messages.codes", since]]);
  assert.equal(await codes.freshCode("u-text", { site: "shop.example.com", since, via: ["sms"] }), null, "another site's code");
  assert.equal(await codes.freshCode("u-text", { site: "instagram.com", since, via: ["whatsapp"] }), null, "only by the ways given");
});

test("the Mac is asked at each look, not more often, and a text read again is kept once", async () => {
  const since = now - 30000;
  mac.asked = [];
  mac.answer = async () => [{ from: "Instagram", text: "123456 is your Instagram code", at: now - 500 }];
  await codes.freshCode("u-again", { site: "instagram.com", since, via: ["sms"] });
  await codes.freshCode("u-again", { site: "instagram.com", since, via: ["sms"] });
  assert.equal(mac.asked.length, 1, "twice in the same moment: asked once");
  now += 5000; // the next look (lib/sign-in-wall.js watchSignIn, every 5 s)
  const found = await codes.freshCode("u-again", { site: "instagram.com", since, via: ["sms"], used: new Set(["123456"]) });
  assert.equal(mac.asked.length, 2);
  assert.equal(found, null, "the same text, read again, is still the one already put in");
});

test("a text from a short number that names no site counts once the page says it texted the code", async () => {
  const since = now - 30000;
  mac.answer = async () => [{ from: "54321", text: "482913 is your verification code. Do not share it.", at: now - 400 }];
  assert.equal(await codes.freshCode("u-short", { site: "instagram.com", since, via: ["sms"] }), null, "not on its own");
  now += 5000;
  assert.equal((await codes.freshCode("u-short", { site: "instagram.com", since, via: ["sms"], unnamed: true })).code, "482913");
});

test("a Mac with Messages off, macOS not allowing it, an older app or no Mac at all: nothing, and no error", async () => {
  for (const [answer, why] of [[async () => ({ error: "Messages is switched off in the Closedhand menu in the menu bar." }), "switch off"],
    [async () => ({ error: "macOS hasn't allowed Closedhand to read texts in Messages" }), "Full Disk Access off"],
    [async () => ({ error: "Unknown action: messages.codes" }), "an app from before Messages"],
    [async () => { throw new Error("Bridge not connected"); }, "no Mac connected"]]) {
    mac.answer = answer;
    now += 5000;
    assert.equal(await codes.freshCode(`u-none-${why}`, { site: "instagram.com", since: now - 30000, via: ["sms"] }), null, why);
  }
});

test("texts are a way codes reach Closedhand only while the Mac answers for them, asked at most once a minute", async () => {
  mac.asked = [];
  mac.answer = async () => [];
  assert.deepEqual(await codes.waysHeard("u-ways"), ["sms"]);
  assert.deepEqual(await codes.waysHeard("u-ways"), ["sms"]);
  assert.equal(mac.asked.length, 1, "kept for a minute");
  assert.deepEqual([mac.asked[0].action, mac.asked[0].params.since], ["messages.codes", now], "asking for nothing old");
  mac.answer = async () => ({ error: "Messages is switched off in the Closedhand menu in the menu bar." });
  now += 61000;
  assert.deepEqual(await codes.waysHeard("u-ways"), [], "switched off since");
});

test("on the code page, a texted code goes in for them", async () => {
  const tab = { url: "https://www.instagram.com/accounts/login/two_factor", title: "Instagram", ours: true, code_box: true };
  const sent = [];
  const browse = async (body) => {
    if (body.op === "where") return { result: { tabs: [tab] } };
    sent.push(body.step.mode + (body.step.code ? `:${body.step.code}` : ""));
    return { result: body.step.mode === "look" ? { code_box: true, sent_to: "sms", ways: ["whatsapp"], other_way: true } : { entered: true } };
  };
  const pending = { site: "instagram.com", pausedAt: now - 1000 };
  mac.answer = async () => [];
  now += 5000;
  assert.equal(await codes.helpWithCode("u-page", pending, { browse, ways: async () => ["sms"] }), null, "not here yet: wait for it, not another way");
  mac.answer = async () => [{ from: "54321", text: "Use 739204 to confirm your account", at: now + 2000 }];
  now += 5000;
  assert.equal(await codes.helpWithCode("u-page", pending, { browse, ways: async () => ["sms"] }), "entered");
  assert.deepEqual(sent, ["look", "look", "enter:739204"]);
  assert.equal(codes.codeVia(pending), "sms");
  const wall = require("../lib/sign-in-wall");
  assert.equal(wall.codeLine(["whatsapp", "email", "sms"]), " If it sends a code by WhatsApp, email or text, I'll put it in for you, or you can type it yourself.");
  assert.equal(wall.codeStep("entered", "instagram.com", "sms"), "Put in the code from your texts, checking it worked");
});

test("the Mac reads Messages only behind its switch and macOS's Full Disk Access, read-only, and for codes only what others sent lately", () => {
  const permission = read("bridge-app/Sources/Bridges/MacPermissions.swift");
  assert.match(permission, /case \.messages: return MessagesBridge\.readable \? \.allowed : \.off/, "checked without a popup");
  assert.match(permission, /case \.messages: return "Full Disk Access"/);
  assert.match(permission, /case \.messages: anchor = "Privacy_AllFiles"/);
  const manager = read("bridge-app/Sources/BridgeManager.swift");
  assert.match(manager, /case "messages\.codes", "messages\.list", "messages\.file": return shareMessages \? \.messages : nil/, "a task macOS says no to hears at once what to do");
  assert.match(manager, /case "messages\.codes":\n\s*guard shareMessages else \{ return \["error": "Messages is switched off in the Closedhand menu in the menu bar\."\] \}/);
  assert.match(manager, /shareMessages = kept\("shareMessages", false\)/, "off until the person turns it on");
  const reader = read("bridge-app/Sources/Bridges/MessagesBridge.swift");
  assert.match(reader, /sqlite3_open_v2\("file:\\\(path\)\?mode=ro", &db, SQLITE_OPEN_READONLY \| SQLITE_OPEN_URI, nil\)/, "read-only");
  assert.match(reader, /WHERE m\.is_from_me = 0 AND m\.date >= \?/, "only what others sent, since the wait began");
  assert.match(reader, /private static let window: TimeInterval = 15 \* 60/, "never more than a quarter of an hour back");
  assert.doesNotMatch(reader, /NSUnarchiver|NSKeyedUnarchiver/, "a damaged message can't end the app");
  const menu = read("bridge-app/Sources/MenuBarView.swift");
  assert.match(menu, /AppToggleRow\(title: "Notes"[\s\S]{0,240}\}\)\)\n\s*macApp\("Messages", icon: "message\.fill", \$bridge\.shareMessages, \.messages, info: textsTip\)/, "with the Mac apps, after Notes");
});

test("what the Mac answered is logged when it changes, never the texts themselves", async () => {
  const lines = [];
  const log = console.log;
  console.log = (...a) => { lines.push(a.join(" ")); };
  try {
    const since = now - 30000;
    mac.answer = async () => ({ error: "Messages is switched off in the Closedhand menu in the menu bar." });
    await codes.freshCode("u-said", { site: "instagram.com", since, via: ["sms"] });
    now += 5000;
    await codes.freshCode("u-said", { site: "instagram.com", since, via: ["sms"] });
    mac.answer = async () => [{ from: "32665", text: "Your Instagram code is 731905", at: now - 100 }];
    now += 5000;
    await codes.freshCode("u-said", { site: "instagram.com", since, via: ["sms"] });
    mac.answer = async () => { throw new Error("Bridge request timed out"); };
    now += 5000;
    await codes.freshCode("u-said", { site: "instagram.com", since, via: ["sms"] });
  } finally { console.log = log; }
  const said = lines.filter((l) => l.startsWith("[sign-in] Messages on the Mac"));
  assert.deepEqual(said, [
    "[sign-in] Messages on the Mac: nothing (Messages is switched off in the Closedhand menu in the menu bar.)",
    "[sign-in] Messages on the Mac: 1 text with a number that could be a code",
    "[sign-in] Messages on the Mac: nothing (Bridge request timed out)",
  ], "once per change");
  assert.ok(!lines.some((l) => l.includes("731905")), "a code is never logged");
});
