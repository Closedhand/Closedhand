// A background task's line in a chat app (lib/task-line.js): one message that
// says what the task is doing, kept below whatever lands meanwhile and taken
// away as its answer lands. Handed over just after it sent two map pins, a task
// once left them in the chat with nothing under them, read as the whole
// answer, until it wrote 42 s later.
// Run: node --test scripts/test-task-line.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// The task's row, as the line keeps its message on it.
const kept = [];
require.cache[require.resolve("../lib/agents-store")] = { exports: { updateTask: async (id, updates) => { kept.push([id, updates.chat_line]); } } };
const ctx = require("../lib/context");
const taskLine = require("../lib/task-line");

// A Telegram chat: what is in it, in order, and how each got there.
function telegram() {
  const chat = [], sends = [];
  let next = 1;
  const bot = {
    sendMessage: async (chatId, text, opts) => { const id = next++; chat.push({ id, text }); sends.push({ text, opts }); return { message_id: id }; },
    sendLocation: async () => { const id = next++; chat.push({ id, text: "📍" }); return { message_id: id }; },
    editMessageText: async (text, { message_id }) => { chat.find((m) => m.id === message_id).text = text; },
    deleteMessage: async (chatId, id) => { const i = chat.findIndex((m) => m.id === id); if (i >= 0) chat.splice(i, 1); },
  };
  return { bot, chat, sends };
}

test("in Telegram the task's line says what it is doing, silently, stays below whatever lands, and goes as the answer lands", async () => {
  const t = telegram();
  ctx.bot = t.bot;
  // Every send in the chat keeps the line last (lib/platforms/telegram.js).
  const src = read("lib/platforms/telegram.js");
  const wrap = new Function("require", src.match(/const SENDS = [^\n]+\n(function keepTaskLinesLast[\s\S]*?\n\})/)[0] + "\nreturn keepTaskLinesLast;")(
    (m) => require(m === "../task-line" ? "../lib/task-line" : m));
  wrap(t.bot);
  await taskLine.start("task-a", "telegram", 77, null);
  assert.ok(taskLine.has("task-a"));
  taskLine.step("task-a", "Searching places");
  await sleep(30);
  assert.deepEqual(t.chat.map((m) => m.text), ["Searching places…"]);
  assert.deepEqual(t.sends[0].opts, { disable_notification: true }, "the answer is what they hear about");
  assert.deepEqual(kept.at(-1), ["task-a", { ids: [1] }], "kept on the task, for after a restart");
  // A pin the task sends goes above the line.
  await t.bot.sendLocation(77, 54.97, -2.1);
  await sleep(30);
  assert.deepEqual(t.chat.map((m) => m.text), ["📍", "Searching places…"]);
  // Another chat's messages leave it where it is.
  await t.bot.sendMessage(88, "elsewhere");
  assert.deepEqual(t.chat.filter((m) => m.text !== "elsewhere").map((m) => m.text), ["📍", "Searching places…"]);
  // The run ends with an answer on its way: the line stays, saying so.
  await taskLine.end("task-a", true);
  await sleep(1400);
  assert.equal(t.chat.filter((m) => m.text !== "elsewhere").at(-1).text, "Writing it up…");
  // The answer lands: the line goes first, and the task forgets it.
  await taskLine.gone({ id: "task-a", platform: "telegram", chat_id: 77 });
  assert.deepEqual(t.chat.filter((m) => m.text !== "elsewhere").map((m) => m.text), ["📍"]);
  assert.equal(taskLine.has("task-a"), false);
  assert.deepEqual(kept.at(-1), ["task-a", null]);
});

test("a run that ends without an answer (stopped, waiting for a yes) takes its line away at once; one left by a restart goes when it runs again or answers", async () => {
  const t = telegram();
  ctx.bot = t.bot;
  await taskLine.start("task-b", "telegram", 77, null);
  taskLine.step("task-b", "Reading a webpage");
  await sleep(30);
  await taskLine.end("task-b", false);
  assert.deepEqual(t.chat, []);
  // Left by a restart: the next run takes it away before showing its own.
  t.chat.push({ id: 900, text: "Searching places…" });
  await taskLine.start("task-c", "telegram", 77, { ids: [900] });
  assert.equal(t.chat.some((m) => m.id === 900), false);
  assert.deepEqual(kept.at(-1), ["task-c", null]);
  await taskLine.end("task-c", false);
  // Or the answer does.
  t.chat.push({ id: 901, text: "Searching places…" });
  await taskLine.gone({ id: "task-d", platform: "telegram", chat_id: 77, chat_line: { ids: [901] } });
  assert.deepEqual(t.chat, []);
  assert.deepEqual(kept.at(-1), ["task-d", null]);
  // Not reachable yet (the app still connecting after a restart): kept, with
  // the new line's, and tried again when it ends. One already gone counts as gone.
  const deleteMessage = t.bot.deleteMessage;
  t.bot.deleteMessage = async (chatId, id) => { throw Object.assign(new Error(id === 903 ? "message to delete not found" : "socket hang up"), { code: id === 903 ? "ETELEGRAM" : "EFATAL" }); };
  await taskLine.start("task-g", "telegram", 77, { ids: [902, 903] });
  assert.deepEqual(kept.at(-1), ["task-g", { ids: [902] }]);
  taskLine.step("task-g", "Reading a webpage");
  await sleep(30);
  const shown = t.chat.at(-1).id;
  assert.deepEqual(kept.at(-1), ["task-g", { ids: [902, shown] }]);
  t.bot.deleteMessage = deleteMessage;
  t.chat.push({ id: 902, text: "Searching places…" });
  await taskLine.end("task-g", false);
  assert.deepEqual([t.chat, kept.at(-1)], [[], ["task-g", null]]);
  // Nothing for the web chat (its own line) or a task with no chat.
  await taskLine.start("task-e", "web", "chat-1", null);
  await taskLine.start("task-f", "whatsapp_linked", null, null);
  assert.equal(taskLine.has("task-e") || taskLine.has("task-f"), false);
});

test("a turn handing its work to a task gives it its own working message: the task carries on in it, never starting over", async () => {
  // Linked WhatsApp's turn message (lib/live-message.js), as the turn left it.
  const chat = [];
  let next = 1;
  const line = require("../lib/live-message").create({
    send: async (text) => { const id = `m${next++}`; chat.push({ id, text }); return id; },
    edit: async (id, text) => { chat.find((m) => m.id === id).text = text; },
    remove: async (id) => { const i = chat.findIndex((m) => m.id === id); if (i >= 0) chat.splice(i, 1); },
    gap: 0,
  });
  line.step("Searching the web");
  await sleep(30);
  assert.deepEqual(chat, [{ id: "m1", text: "_Searching the web…_" }]);
  taskLine.carryOn("task-h", line);
  await taskLine.start("task-h", "whatsapp_linked", "self@s.whatsapp.net", null);
  assert.ok(taskLine.has("task-h"));
  assert.deepEqual(kept.at(-1), ["task-h", { ids: ["m1"] }], "the message showing is kept on the task");
  // The task's opening status would read as starting over: not shown on it.
  taskLine.step("task-h", "Getting started");
  await sleep(30);
  assert.deepEqual(chat, [{ id: "m1", text: "_Searching the web…_" }]);
  taskLine.step("task-h", "Reading web pages");
  await sleep(30);
  assert.deepEqual(chat, [{ id: "m1", text: "_Reading web pages…_" }], "the same message, changed");
  await taskLine.end("task-h", false);
  assert.deepEqual([chat, kept.at(-1)], [[], ["task-h", null]]);
  // Nothing to carry on in (Telegram, the web chat): the task makes its own.
  // A line handed to a task already showing one, or to no task, goes.
  const extra = { finish: async () => { extra.gone = true; } };
  taskLine.carryOn(null, extra);
  assert.equal(extra.gone, true);
  assert.equal(taskLine.shows("whatsapp_linked"), true);
  assert.equal(taskLine.shows("web"), false, "the web chat's line is its own (lib/agents.js showLive)");
});

test("in a chat app the turn that handed work over says nothing of it; in the web chat a message says it carries on in the background", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const lineShows = deliverPlatform === "web" \|\| require\("\.\/task-line"\)\.shows\(deliverPlatform\);\n\s*if \(lineShows\) require\("\.\/task-line"\)\.carryOn\(started\?\.taskId, typeof opts\.handOnLine === "function" \? opts\.handOnLine\(\) : null\);\n\s*const handover = lineShows && deliverPlatform !== "web" \? null\n\s*: await \(waitMet === THOUGHT && [^\n]* composeHandover\(/);
  assert.match(engine, /conversation\.push\(\{ role: "assistant", content: handover \|\| HANDED_ON \}\);/);
  // Later turns read that a task is on it; the web chat's history leaves it out.
  assert.match(engine, /const HANDED_ON = "\[[^"\]]+\]";/);
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /handOnLine\(\) \{ if \(work\.handedOn\) return null; work\.handedOn = true; return live; \},/);
  assert.match(wa, /const finishLive = \(text\) => \(work\.handedOn \? Promise\.resolve\(false\) : live\.finish\(text\)\);/);
  assert.doesNotMatch(wa.slice(wa.indexOf("function atWork("), wa.indexOf("_working = work;\n  return work;")), /await live\.finish\(/, "the turn's end leaves a handed message be");
  // The web chat's working line goes as the task's own shows.
  assert.match(read("lib/web-chat-ws.js"), /\} else if \(streamStarted \|\| require\("\.\/engine"\)\.handedOverSince\(userId, turnStartedAt\)\) \{\n[^\n]*\n[^\n]*\n\s*toTurn\(userId, \{ type: "stream_end", content: "", \.\.\.\(handedTo \? \{ handedTo \} : \{\}\) \}\);/);
  assert.match(read("lib/platforms/telegram.js"), /if \(!response\) \{ if \(streamInfo\) ctx\.bot\.deleteMessage\(streamInfo\.chatId, streamInfo\.messageId\)\.catch\(\(\) => \{\}\); return; \}/);
});

test("a task's line runs with the task, and its answer arrives as a message of its own", () => {
  const agents = read("lib/agents.js");
  assert.match(agents, /if \(!task\) return;\n\s*\/\/[^\n]+\n\s*await require\("\.\/task-line"\)\.start\(taskId, platform, chatId, task\.chat_line\);/);
  assert.match(agents, /const showLive = \(status, \{ waiting = false \} = \{\}\) => \{\n\s*require\("\.\/task-line"\)\.step\(taskId, progressParts\(status, 0\)\.action\);/);
  assert.match(agents, /const left = await getTask\(taskId\)\.catch\(\(\) => null\);\n\s+await require\("\.\/task-line"\)\.end\(taskId, left\?\.delivery_status === "pending"\)/);
  // Where the line shows, no "still on it" pings and no note after a file.
  assert.match(agents, /if \(platform === "web" \|\| require\("\.\/task-line"\)\.has\(taskId\) \|\| chatPings >= CHAT_STILL_MOST\) return;/);
  assert.match(agents, /if \(platform !== "web" && deliveredNow && !require\("\.\/task-line"\)\.has\(taskId\)\) await sendToPlatform/);
  const delivery = read("lib/task-delivery.js");
  assert.match(delivery, /if \(table === "agent_tasks"\) await require\("\.\/task-line"\)\.gone\(row\)\.catch\(\(\) => \{\}\);/);
  assert.ok(delivery.indexOf("task-line\").gone(row)") < delivery.indexOf("const sent = await deliverOnce("), "gone before the answer goes");
  assert.match(read("migrations/102_agent_task_chat_line.sql"), /ALTER TABLE agent_tasks ADD COLUMN IF NOT EXISTS chat_line jsonb;/);
  const tg = read("lib/platforms/telegram.js");
  assert.match(tg, /function setup\(\) \{\n\s*keepTaskLinesLast\(ctx\.bot\);/);
  assert.match(tg, /\/\/ Their message too: a task's line still going moves below it\.\n\s*require\("\.\.\/task-line"\)\.below\("telegram", chatId\)/);
});

test("in linked WhatsApp every live message, a turn's or a task's, stays below whatever else lands", () => {
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /function liveLine\(\{ onSent = null \} = \{\}\) \{[\s\S]{0,400}?_lines\.add\(line\);/);
  assert.match(wa, /line\.finish = \(text\) => \{ _lines\.delete\(line\); return finish\(text\); \};/);
  assert.match(wa, /function atWork\(keys, sentAt\) \{[\s\S]{0,200}?const live = liveLine\(\);/);
  // Their message, a quick answer aside, a pin, picture, file or voice note,
  // a message from elsewhere, and the end of a turn all move them.
  assert.match(wa, /linesBelow\(\)\.catch\(\(\) => \{\}\);\n\s*\/\/ A reply gets its quoted referent prefixed/);
  assert.match(wa, /async function sayAside[\s\S]{0,300}?await linesBelow\(\);\n\}/);
  assert.match(wa, /async function movedUnder\(sentId\) \{\n\s*await linesBelow\(\);\n\s*return sentId;\n\}/);
  assert.match(wa, /const sentFromElsewhere = \(chatId, message, messageId\) => sendLinkedMessage\(chatId, message, messageId\)\.then\(movedUnder\);/);
  assert.match(wa, /module\.exports = \{ setup, sendLinkedMessage: sentFromElsewhere, sendLinkedReply: replyFromElsewhere, sendLinkedAlbum, removeLinkedMessage, liveLine,/);
  assert.match(wa, /async reply\(response, how\) \{ try \{ return await replied\(response, how\); \} finally \{ if \(response\) await linesBelow\(\); \} \},/);
  assert.match(wa, /if \(!\(await finishLive\(words\)\)\) await sayInSelfChat\(words\);\n\s*await linesBelow\(\);/);
  // The line's own messages never move it (they go by the file's own send).
  assert.match(wa, /send: \(text\) => sendLinkedMessage\(_selfJid, text\),\n\s*edit: \(sentId, text\) => editLinkedMessage\(sentId, text\),\n\s*remove: \(sentId\) => removeLinkedMessage\(sentId\),\n\s*onSent,/);
});
