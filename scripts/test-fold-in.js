// A message sent while Closedhand is still answering the last one joins that
// answer, as frontier chat apps do: the reply running takes it in at its next
// step, and the message's own turn then finds it answered and says nothing.
// It used to be answered on its own after a "new message first" line that
// read as if the new message were the one being put off. A file, a command,
// a project's emoji or a possible answer to a waiting question still waits
// its turn. /bug and the yes or no to sending it never wait at all, even
// behind a reply that has jammed. Runs the real queue (lib/context.js,
// lib/user-mutex.js) with a stand-in reply.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

let bugQuestion = false;
const stand = (rel, exports) => { const file = require.resolve(path.join(__dirname, "..", "lib", rel)); require.cache[file] = { id: file, filename: file, loaded: true, exports }; };
stand("bug-reports.js", { isBugReport: (t) => /^\s*\/bug\b/i.test(t), answersBugQuestion: (u, t) => bugQuestion && /^(yes|no)$/i.test(t.trim()) });
// Which question a message answers (lib/confirmation.js routeAnswer, run in test-open-questions): here "done" a sign-in's.
stand("confirmation.js", { routeAnswer: (u, chatId, text) => ({ targets: /^done$/i.test(text) ? ctx.openQuestions[u].filter((q) => q.kind === "sign_in") : [], here: ctx.openQuestions[u] || [] }) });
const ctx = require("../lib/context");
const fold = require("../lib/fold-in");
ctx.openQuestions = {};
const tick = () => new Promise((r) => setTimeout(r, 5));

test("a message sent mid-reply joins it, and its own turn says nothing", async () => {
  let release;
  const running = ctx.queueUserMessage("u1", () => new Promise((r) => { release = r; }), { text: "Draft a reply to Mara", platform: "whatsapp_linked", chatId: "self" });
  await tick();
  const seen = [];
  const second = ctx.queueUserMessage("u1", async () => { seen.push(ctx.foldedIn); }, { text: "and say Tuesday, not Monday", platform: "whatsapp_linked", chatId: "self" });
  assert.equal(ctx.pendingIncoming.u1, 1, "waiting for its turn");
  assert.deepEqual(fold.take("u1", "web", "u1"), [], "not taken into a reply in another chat");
  assert.deepEqual(fold.take("u1", "whatsapp_linked", "self"), ["and say Tuesday, not Monday"]);
  assert.deepEqual(fold.take("u1", "whatsapp_linked", "self"), [], "taken once");
  assert.equal(fold.takenWaiting("u1"), 1, "the running reply does not step aside for it");
  release();
  await running; await second;
  assert.deepEqual(seen, [true], "its own turn knows it was answered");
  assert.equal(fold.takenWaiting("u1"), 0);
});

test("files, commands, project emoji and possible answers wait their turn, and anything while a card waits", async () => {
  const opts = (text) => ({ text, platform: "telegram", chatId: 7 });
  assert.equal(fold.arrive("u2", {}), null, "a photo or voice note: no text before its turn");
  assert.equal(fold.arrive("u2", opts("/clear")), null);
  assert.equal(fold.arrive("u2", opts("voice replies on")), null);
  assert.equal(fold.arrive("u2", opts("🏠 how is the move going")), null, "a project's emoji picks that project");
  ctx.openQuestions.u2 = [{ toolName: "gmail_send_draft" }];
  assert.equal(fold.arrive("u2", opts("is it from my other address?")), null, "a card is waiting for its yes or no");
  ctx.openQuestions.u2 = [{ kind: "sign_in", site: "tidepool.test", platform: "telegram", chatId: 7, isAgent: true, taskId: "t2" }];
  assert.equal(fold.arrive("u2", opts("done")), null, "a sign-in's answer waits its turn");
  const joins = fold.arrive("u2", opts("and what is the tide at Porto?"));
  assert.ok(joins, "while only a sign-in waits, which can be long, anything else joins the reply");
  fold.leave("u2", joins);
  delete ctx.openQuestions.u2;
  const entry = fold.arrive("u2", opts("thanks"));
  assert.ok(entry);
  fold.leave("u2", entry);
  assert.deepEqual(fold.take("u2", "telegram", 7), [], "once its turn has come, it is not taken in");
});

test("/bug and its yes or no go straight through, never behind a reply still running", async () => {
  let release;
  const running = ctx.queueUserMessage("u3", () => new Promise((r) => { release = r; }), { text: "Plan the Lisbon weekend", platform: "web", chatId: "u3" });
  await tick();
  const order = [];
  await ctx.queueUserMessage("u3", async () => { order.push("bug"); }, { text: "/bug it is stuck", platform: "web", chatId: "u3" });
  bugQuestion = true;
  await ctx.queueUserMessage("u3", async () => { order.push("yes"); }, { text: "yes", platform: "web", chatId: "u3" });
  bugQuestion = false;
  assert.deepEqual(order, ["bug", "yes"], "both ran while the reply was still running");
  assert.equal(ctx.pendingIncoming.u3 || 0, 0, "neither makes the running reply step aside");
  release();
  await running;
});

test("the engine takes messages in at each step, and the platforms say what each message is", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(ctx\.foldedIn\) \{\n\s*console\.log\([^\n]*\n\s*return null;/, "its own turn says nothing");
  assert.match(engine, /if \(opts\.fromPerson\) \{\n\s*const got = require\("\.\/fold-in"\)\.takeAll\(userId, deliverPlatform, chatId\);\n\s*const more = got\.map\(\(e\) => e\.text\);/);
  assert.match(engine, /\(\(\(ctx\.pendingIncoming\?\.\[userId\] \|\| 0\) - require\("\.\/fold-in"\)\.takenWaiting\(userId\)\) > 0\)/);
  assert.match(engine, /Take it into account, and answer it in the same reply\./);
  assert.match(engine, /m\.content\.some\(b => b\?\.type === "tool_result"\)\) continue;/, "tool results stay first in their message");
  assert.match(engine, /"I'll answer your latest message first, then come back to the one before it\."/, "which message waits is clear");
  assert.doesNotMatch(engine, /I'll follow up on this one right after/);
  const wiring = {
    "lib/platforms/whatsapp-linked.js": /\}, media \? \{\} : \{ text: engineText, platform: "whatsapp_linked", chatId: _selfJid, ref: key \}\);/,
    "lib/web-chat-ws.js": /\}, fileData \|\| project \? \{\} : \{ text, platform: "web", chatId: userId \}\)\n\s*\/\/ The lock timing out[\s\S]{0,200}\.catch\(\(e\) => \{ console\.error\("\[WebChat\] turn did not finish:", e\.message\); toTurn\(userId, \{ type: "stream_end", content: "" \}\); \}\);/,
    "lib/platforms/telegram.js": /\}, msg\.text \? \{ text: msg\.text, platform: "telegram", chatId \} : \{\}\); \/\/ end queueUserMessage/,
  };
  for (const [file, re] of Object.entries(wiring)) assert.match(read(file), re, file);
});

test("a follow-up taken in is acknowledged at once, and a reply handed to the background carries it", () => {
  // Taken in silently, a follow-up about a spreadsheet looked ignored, and
  // the line saying what went on in the background named only the first
  // message, while the task worked on both (2026-12-01).
  const engine = read("lib/engine.js");
  assert.match(engine, /opts\.onStatusEvent\(\{ type: "tool_start", toolName: "taken_in", description: TAKEN_IN, refs: got\.filter\(\(e\) => !e\.answered \|\| e\.alsoWork\)\.map\(\(e\) => e\.ref\)\.filter\(Boolean\) \}\);\n\s+opts\.onStatusEvent\(\{ type: "tool_end", toolName: "taken_in", success: true, description: TAKEN_IN \}\);/);
  assert.match(engine, /takenIn\.push\(\.\.\.more\);/);
  assert.match(engine, /const TAKEN_IN = "Got what you added, working it in";/);
  assert.match(engine, /const asked = \[\.\.\.\(answering \? \[before\.content\] : \[\]\), userMessage, \.\.\.takenIn\]\.join\("\\n\\n"\);\n\s+const started = await startAgent\(userId, deliverPlatform, chatId, asked, null, snapshot\);/, "the task's goal holds it");
  assert.match(engine, /const handover = lineShows \? null : await composeHandover\(userId, asked, \[\.\.\.toolsUsed\], elapsed, deliverPlatform\);/, "and the line saying what carries on, where no live line says it");
  assert.match(engine, /Their request: \$\{String\(userMessage \|\| ""\)\.slice\(0, 1200\)\}/);
  assert.doesNotMatch(read("lib/status-feed.js"), /"taken_in"/, "a step every platform shows");
});

test("a message that waited says what it waited behind, and for how long", async () => {
  const lock = require("../lib/user-mutex");
  const u = "who-held-it";
  let release;
  const held = lock.acquireUserMutex(u, () => new Promise((r) => { release = r; }));
  const since = Date.now();
  const next = lock.acquireUserMutex(u, async () => lock.ranSince(u, since));
  await new Promise((r) => setTimeout(r, 30));
  release();
  await held;
  const behind = await next;
  assert.equal(behind.length, 1);
  assert.match(behind[0].by, /^scripts\/test-fold-in\.js:\d+$/, "named by the code that took the lock");
  assert.ok(behind[0].ms >= 25);
  assert.match(read("lib/context.js"), /ranSince\(userId, queuedAt\)/, "the wait log names it");
  assert.match(read("lib/context.js"), /waited > 1000 && !entry\?\.folded/, "a message taken into the reply running was answered there: its own turn's wait is not said");
});

// A reply with no step left, written while they sent a correction ("cnn*"),
// went out answering what they had corrected. Before it goes, what came
// meanwhile is looked for: it is written again with anything not answered
// at once, or answered at once but asking more of the work.
test("a reply about to go out is written again with what was sent while it was written", async () => {
  const add = (text, extra = {}) => Object.assign(fold.arrive("u7", { text, platform: "web", chatId: "u7" }), extra);
  assert.equal(await fold.unseen("u7", "web", "u7"), false, "nothing came");
  const correction = add("cnn*");
  assert.equal(await fold.unseen("u7", "web", "u7"), true, "a correction not yet in it");
  assert.equal(await fold.unseen("u7", "whatsapp_linked", "self"), false, "only this chat's");
  fold.take("u7", "web", "u7");
  assert.equal(await fold.unseen("u7", "web", "u7"), false, "taken in, not again");
  fold.leave("u7", correction);
  const answered = add("is it raining?", { quick: "No, dry all day." });
  assert.equal(await fold.unseen("u7", "web", "u7"), false, "answered at once and asking nothing of the work");
  fold.leave("u7", answered);
  let judged;
  const judging = add("and the BBC too", { quick: "pending" });
  judging.quickDone = new Promise((r) => { judged = r; });
  setTimeout(() => { judging.quick = "On it."; judging.alsoWork = true; judged(); }, 20);
  assert.equal(await fold.unseen("u7", "web", "u7", 1000), true, "waited for its judgement: it asks more of the work");
  fold.leave("u7", judging);
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(opts\.fromPerson && maxIterations > 0 && _lateTakes < 2 && await require\("\.\/fold-in"\)\.unseen\(userId, deliverPlatform, chatId\)\) \{\n\s+_lateTakes\+\+;\n\s+written\.reset\(\);/);
  assert.ok(engine.indexOf('await require("./fold-in").unseen(') < engine.indexOf('// Emit done event before returning final response'), "looked for before the reply is said to be done");
});
