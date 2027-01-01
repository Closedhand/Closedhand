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

test("a message still being judged for a quick answer will join the reply, so the reply does not step aside for it", async () => {
  let release;
  const running = ctx.queueUserMessage("u9", () => new Promise((r) => { release = r; }), { text: "Message Kestrel Tennis on Instagram", platform: "web", chatId: "u9" });
  await tick();
  const second = ctx.queueUserMessage("u9", async () => {}, { text: "on insta that is", platform: "web", chatId: "u9" });
  assert.equal(ctx.pendingIncoming.u9, 1);
  assert.equal(fold.joining("u9", "web", "u9"), 1, "not taken yet, and joining");
  assert.equal(fold.takenWaiting("u9"), 0);
  assert.equal(fold.joining("u9", "telegram", 7), 0, "a reply in another chat would not take it in");
  release();
  await running; await second;
  assert.equal(fold.joining("u9", "web", "u9"), 0);
});

test("project emoji and possible answers wait their turn, and anything while a card waits", async () => {
  const opts = (text) => ({ text, platform: "telegram", chatId: 7 });
  assert.equal(fold.arrive("u2", {}), null, "nothing said where it came from");
  for (const text of ["/clear", "voice replies on"]) {
    const command = fold.arrive("u2", opts(text));
    assert.equal(command.kind, "own", text);
    assert.deepEqual(fold.take("u2", "telegram", 7), [], "a command is never taken into a reply");
    fold.leave("u2", command);
  }
  assert.equal(fold.arrive("u2", opts("🏠 how is the move going")), null, "a project's emoji picks that project");
  ctx.openQuestions.u2 = [{ toolName: "gmail_send_draft" }];
  assert.equal(fold.arrive("u2", opts("is it from my other address?")), null, "a card is waiting for its yes or no");
  assert.equal(fold.arrive("u2", { platform: "telegram", chatId: 7, own: true }), null, "a file too, while a card waits");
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

test("a voice note sent mid-reply joins it as typed words do, once heard, and in the order sent", async () => {
  let release, hear;
  const running = ctx.queueUserMessage("u4", () => new Promise((r) => { release = r; }), { text: "What's the forecast for the Larkford fun run?", platform: "whatsapp_linked", chatId: "self" });
  await tick();
  const heard = new Promise((r) => { hear = r; });
  const voice = ctx.queueUserMessage("u4", async () => {}, { platform: "whatsapp_linked", chatId: "self", ref: "k2", heard });
  const typed = ctx.queueUserMessage("u4", async () => {}, { text: "and for Sunday", platform: "whatsapp_linked", chatId: "self", ref: "k3" });
  assert.equal(fold.joining("u4", "whatsapp_linked", "self"), 2, "the reply does not step aside while it is heard");
  assert.deepEqual(fold.take("u4", "whatsapp_linked", "self"), [], "nothing after it is taken before it");
  const late = fold.unseen("u4", "whatsapp_linked", "self");
  hear("Also check if it's on at the Corran Downs course");
  assert.equal(await late, true, "a reply about to go waits to hear it, then writes it in");
  assert.deepEqual(fold.takeAll("u4", "whatsapp_linked", "self").map((e) => [e.text, e.ref]),
    [["Also check if it's on at the Corran Downs course", "k2"], ["and for Sunday", "k3"]], "both, in the order sent");
  release();
  await Promise.all([running, voice, typed]);
});

test("a voice note that cannot be heard, or is heard as an answer to a question, waits its turn", async () => {
  const unheard = fold.arrive("u7", { platform: "telegram", chatId: 5, heard: Promise.reject(new Error("no speech")) });
  await tick(); await tick();
  assert.equal(unheard.kind, "own", "its own turn says it could not be heard");
  assert.equal(fold.joining("u7", "telegram", 5), 0);
  fold.leave("u7", unheard);
  ctx.openQuestions.u7 = [{ kind: "sign_in", site: "tidepool.test", platform: "telegram", chatId: 5, isAgent: true, taskId: "t7" }];
  const answer = fold.arrive("u7", { platform: "telegram", chatId: 5, heard: Promise.resolve("done") });
  await tick(); await tick();
  assert.equal(answer.kind, "apart", "the reply steps aside for a possible answer, as for typed words");
  delete ctx.openQuestions.u7;
  fold.leave("u7", answer);
});

test("a file or a command sent mid-reply waits for it, and the reply does not step aside", async () => {
  let release;
  const running = ctx.queueUserMessage("u6", () => new Promise((r) => { release = r; }), { text: "Summarise the Heron Lane lease", platform: "telegram", chatId: 9 });
  await tick();
  const file = ctx.queueUserMessage("u6", async () => {}, { platform: "telegram", chatId: 9, own: true });
  const command = ctx.queueUserMessage("u6", async () => {}, { text: "voice replies on", platform: "web", chatId: "u6" });
  const elsewhere = ctx.queueUserMessage("u6", async () => {}, { platform: "web", chatId: "u6", own: true });
  assert.equal(ctx.pendingIncoming.u6, 3);
  assert.equal(fold.ownTurnsWaiting("u6", "telegram", 9), 2, "a file from its chat and a command from anywhere");
  assert.deepEqual(fold.take("u6", "telegram", 9), [], "neither is taken into the reply");
  release();
  await Promise.all([running, file, command, elsewhere]);
  assert.equal(fold.ownTurnsWaiting("u6", "telegram", 9), 0);
});

test("the engine does not step aside for commands, and pictures sent together join as one, gathered as they arrive", () => {
  const engine = read("lib/engine.js");
  assert.doesNotMatch(engine, /albumEntry/, "no album of its own: an album joins in its own queued turn, as any file does");
  assert.match(engine, /const busyWith = ctx\.currentAsk\[userId\];\n\s+ctx\.pendingAsks\[userId\] = \(ctx\.pendingAsks\[userId\] \|\| 0\) \+ 1;\n\s+if \(busyWith\) \{/);
  assert.doesNotMatch(engine, /carriedNote|takeCarried|CARRIED_INTO_NEXT/, "nothing is handed on to a file's turn");
  // Telegram's album, gathered on arrival in the order sent, its own queued turn joining.
  const tg = read("lib/platforms/telegram.js");
  assert.match(tg, /batch\.files\.push\(got\);/);
  assert.match(tg, /Promise\.all\(batch\.files\.map\(\(f\) => f\.catch\(\(\) => null\)\)\)/, "in the order sent, however the downloads finish");
});

test("the engine takes messages in at each step, and the platforms say what each message is", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(ctx\.foldedIn\) \{\n\s*console\.log\([^\n]*\n\s*return null;/, "its own turn says nothing");
  assert.match(engine, /if \(opts\.fromPerson\) \{\n\s*const got = require\("\.\/fold-in"\)\.takeAll\(userId, deliverPlatform, chatId\);\n\s*if \(got\.length\) \{/);
  assert.match(engine, /const joins = \(opts\.fromPerson \? fold\.joining\(userId, deliverPlatform, chatId\) : fold\.takenWaiting\(userId\)\) \+ fold\.ownTurnsWaiting\(userId, deliverPlatform, chatId\);\n\s*const newerWaiting = \(\(\(ctx\.pendingIncoming\?\.\[userId\] \|\| 0\) - joins\) > 0\)/);
  assert.match(engine, /Take it into account, and answer it in the same reply\./);
  assert.match(engine, /m\.content\.some\(b => b\?\.type === "tool_result"\)\) continue;/, "tool results stay first in their message");
  assert.match(engine, /"I'll answer your latest message first, then come back to the one before it\."/, "which message waits is clear");
  assert.doesNotMatch(engine, /I'll follow up on this one right after/);
  const wiring = {
    "lib/platforms/whatsapp-linked.js": /\}, heard \? \{ platform: "whatsapp_linked", chatId: _selfJid, ref: key, heard \}\n\s+: doc \? \{[^\n]*\n\s+: pin \? \{[^\n]*\n\s+: media \? \{ platform: "whatsapp_linked", chatId: _selfJid, ref: key, own: true \}\n\s+: shown \? \{[^\n]*file: shown, text: engineText, caption: engineText, [^\n]* : \{ text: engineText, platform: "whatsapp_linked", chatId: _selfJid, ref: key \}\);/,
    "lib/web-chat-ws.js": /\}, \{ \.\.\.\(project \? \{\} : fileData \? \{ platform: "web", chatId: userId, file: fileData, caption: text, more \} : \{ text, platform: "web", chatId: userId \}\),\n[^\n]*\n\s*shown: \{ via: "web", text, id: cid, project, tab: ws \} \}\)\n\s*\/\/ The lock timing out[\s\S]{0,200}\.catch\(\(e\) => \{ console\.error\("\[WebChat\] turn did not finish:", e\.message\); toTurn\(userId, \{ type: "stream_end", content: "" \}\); \}\);/,
    "lib/platforms/telegram.js": /\}, msg\.text && replyFileData \? \{[^\n]*text: msg\.text, caption: msg\.text, [^\n]*\n\s+: msg\.text \? \{ text: msg\.text, platform: "telegram", chatId \} : heard \? \{ platform: "telegram", chatId, heard \}\n\s+: fetched \? \{[^\n]*\n\s+: pin \? \{[^\n]*\n\s+: msg\.location \? \{ platform: "telegram", chatId, own: true \} : \{\}\); \/\/ end queueUserMessage/,
  };
  for (const [file, re] of Object.entries(wiring)) assert.match(read(file), re, file);
});

test("a follow-up taken in is acknowledged at once, and a reply handed to the background carries it", () => {
  // Taken in silently, a follow-up about a spreadsheet looked ignored, and
  // the line saying what went on in the background named only the first
  // message, while the task worked on both (2026-12-01).
  const engine = read("lib/engine.js");
  assert.match(engine, /opts\.onStatusEvent\(\{ type: "tool_start", toolName: "taken_in", description: TAKEN_IN, refs: got\.filter\(\(e\) => !e\.answered \|\| e\.alsoWork\)\.flatMap\(\(e\) => \[\]\.concat\(e\.ref \|\| \[\]\)\) \}\);\n\s+opts\.onStatusEvent\(\{ type: "tool_end", toolName: "taken_in", success: true, description: TAKEN_IN \}\);/);
  assert.match(engine, /takenIn\.push\(\.\.\.got\.map\(\(e, i\) => \(read\[i\] \? read\[i\]\.turn\.content : e\.text\)\)\);/, "a file taken in is carried as what it is");
  assert.match(engine, /const TAKEN_IN = "Got what you added, working it in";/);
  assert.match(engine, /const asked = \[userMessage, \.\.\.takenIn\]\.join\("\\n\\n"\);\n\s+const started = await startAgent\(userId, deliverPlatform, chatId, asked, null, snapshot, waitMet === THOUGHT \? \{ thought: true \} : \{\}\);/, "the task's goal holds it");
  assert.match(engine, /const handover = lineShows && deliverPlatform !== "web" \? null\n\s+: await \(waitMet === THOUGHT && !takenIn\.length && thoughtLine \|\| composeHandover\(userId, asked, \[\.\.\.toolsUsed\], elapsed, deliverPlatform, waitMet === THOUGHT\)\);/, "and the line saying what carries on, in the web chat and where no live line says it");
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
