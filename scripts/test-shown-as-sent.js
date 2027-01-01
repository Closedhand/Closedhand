// What the person sends shows in the other places they talk to Closedhand as
// it is sent, with Closedhand working on it, and the reply as it lands
// (lib/one-chat.js arrived, inWebToo). It all went with the reply once, so a
// question sent on WhatsApp was missing from an open web chat for as long as
// answering it took (2026-12-22). Runs the real queue (lib/context.js) and
// the page's own functions. Invented people and messages throughout.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const web = [], wa = [];
let bugQuestion = false, waDown = false;
const stand = (rel, exports) => { const file = require.resolve(path.join(__dirname, "..", "lib", rel)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
stand("web-chat-ws.js", { hasWebChatConnection: () => true, sendToUser: (u, msg, how) => web.push(how && how.except ? { ...msg, except: how.except } : msg) });
stand("platforms/whatsapp-linked.js", { selfChat: () => (waDown ? null : "self"), mirrorPersonToSelf: async (t) => { wa.push(["me", t]); return "id"; }, sendLinkedReply: async (jid, t) => wa.push(["closedhand", t]), sayAside: async (t) => wa.push(["aside", t]) });
stand("bug-reports.js", { isBugReport: (t) => /^\s*\/bug\b/i.test(t), answersBugQuestion: (u, t) => bugQuestion && /^(yes|no)$/i.test(t.trim()) });
stand("confirmation.js", { routeAnswer: () => ({ targets: [], here: [] }) });
stand("answer-pictures.js", { forText: async (text) => ({ text, messages: null }) });
const ctx = require("../lib/context");
const oneChat = require("../lib/one-chat");
ctx.openQuestions = {};
const tick = (ms = 5) => new Promise((r) => setTimeout(r, ms));
const said = (list) => list.filter((m) => m.type === "elsewhere").flatMap((m) => m.messages.map((x) => `${x.role}: ${x.content}`));
beforeEach(() => { web.length = 0; wa.length = 0; bugQuestion = false; waDown = false; });

// A turn held open until released, then passed on as the engine does.
function turn(user, options, reply = "Yes, Tuesday 9:00.") {
  let release;
  const held = new Promise((r) => { release = r; });
  const done = ctx.queueUserMessage(user, async () => {
    await held;
    if (!ctx.foldedIn && reply !== null) await oneChat.after({ userId: user, via: options.platform || "web", said: options.text || "", reply });
  }, options);
  return { release, done };
}

test("a WhatsApp message is in the web chat before it is answered, and the reply brings no second copy", async () => {
  const t = turn("u1", { text: "Is the boiler\nservice booked?", platform: "whatsapp_linked", chatId: "self" });
  const first = web[0];
  assert.equal(web.length, 1, "at once, not when its turn comes");
  assert.deepEqual(first.messages, [{ role: "user", content: "Is the boiler\nservice booked?", via: "whatsapp_linked" }], "as they wrote it, line breaks too");
  assert.ok(first.id && !first.ends);
  assert.deepEqual(oneChat.goingNow("u1").map((m) => [m.id, m.again]), [[first.id, true]], "a web chat opened now is told too");
  t.release(); await t.done;
  const answer = web.find((m) => m.ends);
  assert.equal(answer.id, first.id, "the same message, so the page shows it once");
  assert.equal(answer.messages.at(-1).content, "Yes, Tuesday 9:00.");
  assert.deepEqual(web.at(-1), { type: "elsewhere_over", id: first.id });
  assert.deepEqual(oneChat.goingNow("u1"), []);
  assert.equal(wa.length, 0, "WhatsApp has it already");
});

test("a web chat or Telegram message reaches their own WhatsApp chat as it is sent, then only the reply; with WhatsApp away, both with the reply", async () => {
  const t = turn("u2", { shown: { via: "web", text: "And the gas check?", id: "abc123", tab: "tab1" } });
  await tick();
  assert.deepEqual(wa, [["me", "And the gas check?"]]);
  assert.deepEqual([web[0].id, web[0].except], ["abc123", "tab1"], "their other web chats too, never the one it was typed in");
  t.release(); await t.done;
  assert.deepEqual(wa, [["me", "And the gas check?"], ["closedhand", "Yes, Tuesday 9:00."]]);
  wa.length = 0; waDown = true;
  const late = turn("u2", { text: "Which engineer?", platform: "telegram", chatId: 7 }, "Marta Fixture.");
  await tick();
  waDown = false;
  late.release(); await late.done;
  assert.deepEqual(wa, [["me", "Which engineer?"], ["closedhand", "Marta Fixture."]]);
});

test("messages sent while a reply runs show at once, in order, though they join it and get no reply of their own", async () => {
  const a = turn("u3", { text: "Draft a reply to Mara", platform: "whatsapp_linked", chatId: "self" });
  await tick();
  const b = turn("u3", { text: "and say Tuesday", platform: "whatsapp_linked", chatId: "self" });
  assert.deepEqual(said(web), ["user: Draft a reply to Mara", "user: and say Tuesday"]);
  assert.equal(require("../lib/fold-in").take("u3", "whatsapp_linked", "self").length, 1);
  a.release(); b.release(); await a.done; await b.done;
  assert.equal(web.at(-1).type, "elsewhere_over");
  assert.equal(web.at(-1).unanswered, undefined, "it was answered, in the other's reply");
});

test("a voice note shows once heard, a picture as one, a pin by its place; a turn that passed nothing on says so", async () => {
  const v = turn("u4", { heard: Promise.resolve("ring the florist"), platform: "whatsapp_linked", chatId: "self" }, null);
  const p = turn("u4", { file: Promise.resolve({ isImage: true, mediaType: "image/jpeg" }), platform: "telegram", chatId: 7 }, null);
  const c = turn("u4", { file: Promise.resolve({ mediaType: "application/pdf" }), caption: "Is this right?", platform: "telegram", chatId: 7 }, null);
  const g = turn("u4", { pin: Promise.resolve({ name: "Larkford Green", latitude: 1, longitude: 2 }), platform: "whatsapp_linked", chatId: "self" }, null);
  await tick();
  assert.deepEqual(said(web), ["user: ring the florist", "user: (a photo)", "user: Is this right?", "user: (a location: Larkford Green)"]);
  for (const t of [v, p, c, g]) { t.release(); await t.done; }
  assert.equal(web.filter((m) => m.type === "elsewhere_over" && m.unanswered).length, 4);
  const lost = turn("u4", { heard: Promise.reject(new Error("no sound")), platform: "whatsapp_linked", chatId: "self" }, null);
  web.length = 0;
  lost.release(); await lost.done;
  assert.deepEqual(web, [], "not made out: nothing shown for it");
});

test("a command, a pasted key, a bug report and housekeeping are never passed on", async () => {
  const key = "sk-ant-api03-" + "Ab1".repeat(30);
  for (const text of ["/clear", "/bug it is stuck", "voice replies on", `here's my key ${key}`, "use [Fixture key withheld] please"]) {
    const t = turn("u5", { text, platform: "whatsapp_linked", chatId: "self" }, null);
    await tick(1); t.release(); await t.done;
  }
  bugQuestion = true;
  const yes = turn("u5", { heard: Promise.resolve("yes"), platform: "whatsapp_linked", chatId: "self" }, null);
  await tick(); yes.release(); await yes.done;
  await ctx.queueUserMessage("u5", async () => {}, { housekeeping: true, platform: "whatsapp_linked", text: "hello" });
  await ctx.queueUserMessage("u5", async () => {}, {});
  assert.deepEqual([web, wa], [[], []]);
});

test("the web chat sees another app's turn being worked on; the app's own hooks still run; it always ends", async () => {
  const own = [];
  const opts = { onStatusEvent: (e) => own.push(e), onStreamToken: (t) => own.push(t), onStreamReset: () => own.push("reset") };
  assert.equal(oneChat.inWebToo("u6", "web", opts), null, "the web chat shows its own");
  assert.equal(oneChat.inWebToo("u6", "telegram", { elsewhere: false }), null, "introductions show their own");
  const live = oneChat.inWebToo("u6", "whatsapp_linked", opts);
  const event = { type: "tool_start", toolName: "search_cache", input: {} };
  await assert.rejects(oneChat.asTurn("u6", async () => {
    assert.equal(oneChat.goingNow("u6").at(-1).type, "typing");
    live.hooks.onStatusEvent(event);
    live.hooks.onStreamToken("Yes"); live.hooks.onStreamToken(", booked"); live.hooks.onStreamReset();
    throw new Error("the turn failed");
  }, live));
  assert.deepEqual(web.map((m) => m.type), ["typing", "activity", "stream_start", "stream_token", "stream_token", "stream_reset", "working_over"]);
  assert.ok(web.every((m) => m.via === "whatsapp_linked" && m.project === null));
  assert.deepEqual(own, [event, "Yes", ", booked", "reset"]);
  assert.deepEqual(Object.keys(event), ["type", "toolName", "input"], "the feed keeps its notes on its own copy");
  assert.deepEqual(oneChat.goingNow("u6"), []);
  assert.equal(oneChat.inWebToo("u6", "telegram", {}).hooks.onStreamToken, undefined, "a turn that isn't streamed stays so");
  const engine = read("lib/engine.js");
  assert.match(engine, /const inWeb = require\("\.\/one-chat"\)\.inWebToo\(userId, platform, opts\);/);
  assert.match(engine, /if \(inWeb\) Object\.assign\(turnOpts, inWeb\.hooks\);/);
});

test("a question answered at once while a reply runs shows in the other places too", async () => {
  await require("../lib/quick-answer").say({ platform: "whatsapp_linked", ref: null }, "u7", "Not yet, I'm on it.");
  assert.deepEqual(said(web), ["assistant: Not yet, I'm on it."]);
  assert.equal(web[0].ends, undefined, "the reply is still coming");
});

// The page's own functions, on a stand-in conversation.
function page() {
  const src = read("webapp/views/index.html");
  const from = src.indexOf("  var _going = {}, _workingElsewhere = false;"), to = src.indexOf("  // A message from the stored conversation, with the pictures", from);
  assert.ok(from > 0 && to > from);
  const shown = [], state = { typing: false, caught: 0 };
  const make = new Function("shown", "state", `
    var hasMessages = true, _openProject = null, _awaitingReply = false;
    var messagesEl = { querySelectorAll: function (q) { return shown.filter(function (m) { return q === ".message" || q === ".message." + m.role; }); }, insertBefore: function () {} };
    var typingEl = { classList: { contains: function () { return state.typing; } } };
    var document = { getElementById: function () { return null; } };
    function setTimeout(fn) { fn(); }
    function addMessage(t, role, f, ts, via) { var el = { _raw: t, role: role, via: via, classList: { contains: function (c) { return c === role; } } }; shown.push(el); return el; }
    function shownJustNow(t, role) { return shown.some(function (m) { return m.role === role && m._raw === t; }); }
    function hideTyping() { state.typing = false; } function showTyping() { state.typing = true; }
    function dropWriting() {} function endOfThread() {} function scrollToBottom() {} function catchUp() { state.caught++; }
    ${src.slice(from, to)}
    return { showElsewhere: showElsewhere, drawGoing: drawGoing, over: elsewhereOver, rests: elsewhereRests,
      set: function (k, v) { if (k === "open") hasMessages = v; if (k === "awaiting") _awaitingReply = v; if (k === "working") _workingElsewhere = v; if (k === "project") _openProject = v; } };`);
  return { p: make(shown, state), shown, state, words: () => shown.map((m) => `${m.role}: ${m._raw}`) };
}
const sent = (id, content, more = {}) => ({ type: "elsewhere", id, project: null, messages: [{ role: "user", content, via: "whatsapp_linked" }], ...more });
const answer = (id, content, reply) => ({ ...sent(id, content, { ends: true }), messages: [{ role: "user", content, via: "whatsapp_linked" }, { role: "assistant", content: reply, via: "whatsapp_linked" }] });

test("the page shows each message once, the same words sent twice as two, and the reply in place of the work", () => {
  const { p, state, words } = page();
  p.showElsewhere(sent("a", "yes")); p.showElsewhere(sent("a", "yes", { again: true })); p.showElsewhere(sent("b", "yes"));
  assert.deepEqual(words(), ["user: yes", "user: yes"]);
  state.typing = true;
  p.showElsewhere({ type: "elsewhere", project: null, messages: [{ role: "assistant", content: "Your parcel left the depot.", via: "telegram" }] });
  assert.equal(state.typing, true, "something else said meanwhile leaves the work showing");
  p.showElsewhere(answer("a", "yes", "Done."));
  assert.equal(state.typing, false);
  assert.deepEqual(words().slice(-1), ["bot: Done."]);
  assert.equal(words().filter((w) => w === "user: yes").length, 2, "their words are not repeated with the reply");
  p.showElsewhere(sent("c", "and the other one")); p.showElsewhere(answer("c", "and the other one", "Done."));
  assert.deepEqual(words().slice(-2), ["user: and the other one", "bot: Done."], "the same answer to a later message is still an answer");
  p.over({ id: "a" }); p.over({ id: "c" });
  assert.equal(state.caught, 0);
  p.over({ id: "b", unanswered: true });
  assert.equal(state.caught, 1, "nothing was passed on: the conversation is read");
});

test("a conversation opened while a reply is worked on has the message and the work; another project's does not", () => {
  const { p, shown, state, words } = page();
  p.set("open", false); p.set("working", true);
  p.showElsewhere(sent("a", "Is it booked?"));
  assert.deepEqual(words(), [], "nothing over the opening screen");
  p.set("open", true); p.set("project", { id: "p1" });
  p.drawGoing();
  assert.deepEqual([words(), state.typing], [[], false]);
  p.set("project", null);
  p.drawGoing();
  assert.deepEqual([words(), state.typing], [["user: Is it booked?"], true]);
  shown.length = 0;
  p.showElsewhere(sent("a2", "Is it booked?"));
  p.drawGoing();
  assert.deepEqual(words().sort(), ["user: Is it booked?", "user: Is it booked?"], "two sent alike are both there after a reload");
  p.over({ id: "a2" });
  p.set("working", false); p.over({ id: "a" });
  assert.equal(state.typing, false, "over, the work goes");
  p.set("working", true); state.typing = true;
  p.showElsewhere({ ...sent("w", "And the gas check?", { again: true }), messages: [{ role: "user", content: "And the gas check?", via: "web" }] });
  p.over({ id: "w" });
  assert.equal(state.typing, false, "a reload mid-reply shows the work again, and lets it go");
  state.typing = true; p.set("awaiting", true); p.rests();
  assert.equal(state.typing, true, "a reply to this page is still coming");
});

test("wired: the page, the socket and the queue", () => {
  const html = read("webapp/views/index.html");
  assert.match(html, /if \(msg\.via && !hasMessages\) return;/);
  assert.match(html, /pollAgentStatus\(\);\n\s*drawGoing\(\);/);
  assert.match(html, /if \(mine\) mine\._arrival = payload\.cid;/, "their own message is known by its id when the page connects again");
  assert.match(read("lib/web-chat-ws.js"), /for \(const now of require\("\.\/one-chat"\)\.goingNow\(userId\)\) ws\.send\(JSON\.stringify\(now\)\);/);
  assert.match(read("lib/platforms/whatsapp-linked.js"), /\{ messageId: id \}\)\);\n\s*\/\/[^\n]*\n\s*await linesBelow\(\);\n\s*return sent;/, "a reply still being written stays last");
});
