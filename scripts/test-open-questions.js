// Several questions can wait at once, and each answer goes to the one it was
// meant for. One slot per person once let a newer question take an older
// one's place: the older task went on saying it waited, and nothing could
// answer it any more. Now a reply to a question's own message answers that
// question, a plain answer goes to the only one that can take it, and when
// two could, Closedhand asks which. Runs lib/confirmation.js with the real
// lib/open-questions.js and stand-ins for the tasks and tools it resumes.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// The sign-in words as lib/sign-in-wall.js reads them.
const wall = read("lib/sign-in-wall.js");
const signInAnswer = new Function("require", wall.slice(wall.indexOf("const WAIT = "), wall.indexOf("// The sign-in the last tool results")) + "\nreturn signInAnswer;")((name) => require(path.join(__dirname, "../lib", name)));

function load(questions, { rows = [] } = {}) {
  const resumed = [], dropped = [], ran = [], asked = [], sentAhead = [], conversation = [];
  const ctx = { openQuestions: { u1: questions }, activePlatform: "web" };
  const deps = {
    "./browser-job": require("../lib/browser-job"), "./project-rules": require("../lib/project-rules"), "./open-questions": require("../lib/open-questions"),
    "./sign-in-wall": { signInAnswer }, "./confirmation-lifetime": require("../lib/confirmation-lifetime"),
    "./context": ctx, "./storage": { saveStore() {} }, "./conversation": { getConversation: () => conversation },
    "./tools/handlers": { saidYes() {}, handleInternalTool: async (name, input) => { ran.push(name); return { success: true }; } },
    "./mcp": { callMCPTool: async () => ({}) }, "./spend-guard": { ledgerUpdate: async () => {}, orderLeft: () => "" },
    "./messaging": { sendTyping() {}, sendToPlatform: async (platform, chatId, text) => { sentAhead.push(text); } },
    "./engine": { ask: async (...args) => { asked.push(args); return "Sent to Sam."; } },
    "./agents": {
      resumeAgentAfterConfirmation: async (q, yes) => { resumed.push([q.taskId, yes]); return `${yes ? "Carrying on" : "Left"}: ${q.taskId}.`; },
      dropConfirmation: async (q, reason) => { dropped.push([q.taskId, reason]); },
      resumeReplyIsChange: async () => false,
    },
    "./db": { supabase: { from: () => ({ select: () => ({ in: async () => ({ data: rows, error: null }) }) }) } },
    "./outbound-guard": {}, "./profile-settings": {},
  };
  const context = { module: { exports: {} }, console: { log() {}, warn() {}, error() {} }, Date, JSON, require: (name) => { if (name === "./japanese-answer") return require("../lib/japanese-answer"); if (!(name in deps)) throw Error(name); return deps[name]; } };
  vm.runInNewContext(read("lib/confirmation.js"), context);
  const open = () => ctx.openQuestions.u1.map((q) => q.taskId || q.toolName);
  const say = (text, where = {}) => context.module.exports.handleConfirmation("u1", where.chatId || "u1", text, { platform: where.platform || "web" });
  return { ...context.module.exports, ctx, say, open, resumed, dropped, ran, asked, sentAhead };
}

let n = 0;
const task = (taskId, card, more = {}) => ({ id: `q${++n}`, isAgent: true, taskId, platform: "telegram", chatId: 7, askedAt: Date.now(), asked: { text: card }, toolName: "gmail_send_draft", toolInput: {}, ...more });
const signIn = (taskId, site, more = {}) => ({ id: `q${++n}`, isAgent: true, taskId, kind: "sign_in", site, platform: "telegram", chatId: 7, askedAt: Date.now(), asked: { text: `Sign in to ${site} in the sandbox computer, then say done.` }, ...more });
const chatCard = () => ({ id: `q${++n}`, askedAt: Date.now(), toolName: "gmail_send_draft", isInternal: true, card: '**Send this email**\nTo: sam@tidepool.test\n\nReply "yes" to send it, or "no" to skip it.',
  toolInput: { draft_id: "d1", _chatId: "u1", _platform: "web" }, request: "Send Sam the notes", messages: [{ role: "user", content: "Send Sam the notes" }, { role: "assistant", content: [{ type: "tool_use", id: "tu1", name: "gmail_send_draft", input: { draft_id: "d1" } }] }], toolUseId: "tu1", otherToolResults: [] });
const emailCard = (taskId) => task(taskId, '**Send this email**\nTo: ines@harbour.test\n\nReply "yes" to send it, or "no" to skip it.');
const moveCard = (taskId) => task(taskId, '**Move Friday\'s call**\nFrom 10:00 to 14:00\n\nReply "yes" to move it, or "no" to leave it.', { toolName: "calendar_update_event" });

test("two questions and a plain yes: Closedhand asks which, and the number answers that one", async () => {
  const c = load([emailCard("t-mail"), moveCard("t-cal")]);
  const which = await c.say("yes");
  assert.equal(which, "Which one is that for?\n1. Send this email\n2. Move Friday's call\nReply 1, 2 or both.");
  assert.deepEqual(c.resumed, [], "nothing is done before they pick");
  assert.deepEqual(Array.from(c.meantBy("u1", "u1", "2", "web"), (q) => q.taskId), ["t-cal"], "the engine opens a picked project's conversation by the same pick");
  assert.equal(await c.say("2"), "Carrying on: t-cal.");
  assert.deepEqual(c.resumed, [["t-cal", true]], "the yes goes to the one picked");
  assert.deepEqual(c.open(), ["t-mail"], "the other still waits");
  assert.equal(await c.say("yes"), "Carrying on: t-mail.", "with one left, a yes is its answer");
  assert.deepEqual(c.open(), []);
});

test("\"both\" brings the same answer to each, and a no is asked about the same way", async () => {
  const c = load([emailCard("t-mail"), moveCard("t-cal")]);
  assert.equal(c.noLine("u1", "no"), null, "no line at once while it could be either");
  assert.match(await c.say("no"), /^Which one is that for\?/);
  assert.equal(await c.say("both"), "Left: t-mail.\n\nLeft: t-cal.");
  assert.deepEqual(c.resumed, [["t-mail", false], ["t-cal", false]]);
  assert.deepEqual(c.open(), []);
});

test("a pick that isn't one of the numbers is read as a message of its own", async () => {
  const c = load([emailCard("t-mail"), moveCard("t-cal")]);
  await c.say("yes");
  assert.equal(await c.say("what time is it in Lisbon?"), false, "not an answer: the chat answers it, and moving on drops the cards");
  assert.equal(c.ctx.whichOne.u1, undefined, "the pick is no longer waited for");
});

test("a reply to a question's own message answers that one, with no which", async () => {
  const c = load([emailCard("t-mail"), moveCard("t-cal")]);
  assert.equal(await c.say('[Replying to: "Move Friday\'s call\nFrom 10:00 to 14:00"]\n\nyes'), "Carrying on: t-cal.");
  assert.deepEqual(c.resumed, [["t-cal", true]]);
  assert.deepEqual(c.open(), ["t-mail"]);
});

test("a 👍 on WhatsApp answers its own card, even beside another that begins the same", async () => {
  // The same email to two people: the cards differ only past where a reply's start is read.
  const head = "**Send this email**\nFrom: ana@harbour.test\nSubject: Notes from Tuesday's planning meeting at the harbour office\n";
  const a = task("t-ines", head + 'To: ines@harbour.test\n\nReply "yes" to send it, or "no" to skip it.');
  const b = task("t-sam", head + 'To: sam@tidepool.test\n\nReply "yes" to send it, or "no" to skip it.');
  const c = load([a, b]);
  assert.equal(await c.say(require("../lib/taps").asReply(b.card || b.asked?.text)), "Carrying on: t-sam.");
  assert.deepEqual(c.open(), ["t-ines"]);
});

test("a card and a sign-in: a yes is the card's, done is the sign-in's", async () => {
  const c = load([signIn("t-shop", "tidepool.test"), emailCard("t-mail")]);
  assert.equal(await c.say("yes"), "Carrying on: t-mail.");
  assert.equal(await c.say("done"), "Carrying on: t-shop.");
  assert.deepEqual(c.resumed, [["t-mail", true], ["t-shop", true]]);
});

test("moving on drops the cards and keeps the sign-in, which then takes only its own words", async () => {
  const c = load([signIn("t-shop", "tidepool.test"), emailCard("t-mail")]);
  assert.equal(await c.say("what's on tomorrow?"), false);
  assert.match(await c.dropPending("u1", "moved_on", { platform: "telegram", chatId: 7 }), /^HELD ACTION NOT DONE/);
  assert.deepEqual(c.dropped, [["t-mail", "moved_on"]], "the task asking the card stops waiting");
  assert.deepEqual(c.open(), ["t-shop"], "seeing them signed in still settles it");
  assert.equal(await c.say("yes"), false, "a later yes is about something else now");
  assert.equal(await c.say("ok I'm in"), "Carrying on: t-shop.");
});

test("an email's question is answered in that email, and an email answers only its own", async () => {
  const inMail = task("t-mail", "**Send this email**\nTo: ines@harbour.test", { platform: "email", chatId: "thread-1" });
  const c = load([inMail, moveCard("t-cal")]);
  assert.equal(await c.say("yes", { platform: "email", chatId: "thread-2" }), false, "another email thread");
  assert.equal(await c.say("yes"), "Carrying on: t-cal.", "the chat's yes is the chat question's");
  assert.equal(await c.say("yes", { platform: "email", chatId: "thread-1" }), "Carrying on: t-mail.");
});

test("a question from more than a day ago lapses, and the fresh one takes the yes", async () => {
  const old = emailCard("t-old");
  old.askedAt = Date.now() - 2 * 24 * 60 * 60 * 1000;
  const c = load([old, moveCard("t-cal")]);
  assert.equal(await c.say("yes"), "Carrying on: t-cal.");
  assert.deepEqual(c.dropped, [["t-old", "lapsed"]]);
});

test("the chat's own card is answered last, with what the tasks said sent ahead of it", async () => {
  const c = load([moveCard("t-cal"), chatCard()]);
  assert.match(await c.say("yes"), /^Which one is that for\?\n1\. Move Friday's call\n2\. Send this email\n/);
  assert.equal(await c.say("both"), "Sent to Sam.");
  assert.deepEqual(c.sentAhead, ["Carrying on: t-cal."]);
  assert.deepEqual(c.ran, ["gmail_send_draft"]);
  assert.deepEqual(c.open(), []);
});

test("a task that stopped takes its question with it", async () => {
  const c = load([emailCard("t-done"), moveCard("t-cal")], { rows: [{ id: "t-done", status: "completed" }, { id: "t-cal", status: "awaiting_confirmation" }] });
  await c.pruneStopped("u1");
  assert.deepEqual(c.open(), ["t-cal"]);
});

test("nothing refuses a question because another waits", () => {
  for (const f of ["lib/spend-guard.js", "lib/agents.js", "lib/engine.js"]) {
    assert.doesNotMatch(read(f), /One question at a time|already waiting for (an|their) answer/i, f);
  }
  assert.match(read("lib/spend-guard.js"), /require\("\.\/open-questions"\)\.add\(ctx, userId, \{/);
});

// "tes" to a payment dropped it, as if they had moved on.
test("a yes with one key wrong is asked about, and the question goes on waiting", async () => {
  for (const slip of ["tes", "Tes.", "yed", "yws", "ye", "yess", "ys"]) {
    const it = load([task("t1", "**Pay at pets.example**", { spend: { ledgerId: "l1" } })]);
    assert.equal(await it.say(slip), 'Did you mean yes? Reply "yes" to pay for it, or "no" to cancel.', slip);
    assert.deepEqual([it.open(), it.resumed], [["t1"], []], "nothing is paid for on a guess");
    assert.equal(await it.say("yes"), "Carrying on: t1.");
  }
  for (const other of ["yet", "les", "yes but blue", "what?", "is it in stock"]) {
    const it = load([task("t1", "**Pay at pets.example**")]);
    assert.equal(await it.say(other), false, other);
  }
  assert.equal(await load([]).say("tes"), false);
});
