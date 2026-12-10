// lib/fold-in.js: a message sent while Closedhand is still working on the
// person's last one joins that work, as frontier chat apps do, instead of
// waiting to be answered on its own. The reply that comes covers both.
//
// Each platform says what a new message is before it joins the queue
// (lib/context.js queueUserMessage), so a reply already running can take it
// in at its next step (lib/engine.js). Its own turn, when it comes, finds it
// answered and says nothing. Only plain text from the same chat is taken in:
// a file or a voice note is read when its turn comes, a command or a
// project's emoji means something of its own, and while a question waits
// for a yes or no the message may be the answer (to a tool's question, or
// /clear's, lib/clear-command.js). Those wait their turn, and
// the reply running steps aside for them as before.
//
// /bug, and the yes or no to sending it, do not wait at all: a report must go
// through when the thing being reported is the reply still running, and it
// touches nothing that reply saves (lib/bug-reports.js).

const waiting = new Map(); // userId -> [{ text, platform, chatId, ref, folded }]

const COMMAND = /^\s*(\/|voice\s+replies?\s+(on|off)\s*$)/i;

function goesStraight(userId, text) {
  if (typeof text !== "string") return false;
  const bugs = require("./bug-reports");
  return bugs.isBugReport(text) || bugs.answersBugQuestion(userId, text);
}

// Whether a message could answer a sign-in waiting: its words, or a reply
// to it.
function mayAnswer(userId, text, platform, chatId) {
  const routed = require("./confirmation").routeAnswer(userId, chatId, text, platform);
  return !!routed && routed.targets.length > 0;
}

// A new message, before it waits for its turn: kept where a reply already
// running can take it in. Returns its entry, or null when it waits as before.
// ref: what the platform knows the message by (a WhatsApp message's key), so
// the reply it joins can mark it as taken in, and answered.
function arrive(userId, { text, platform, chatId, ref = null } = {}) {
  if (typeof text !== "string" || !text.trim() || !platform || chatId == null) return null;
  if (COMMAND.test(text)) return null;
  const ctx = require("./context");
  // While a card waits for a yes or no, every message waits its turn: one
  // that is not its answer moves on from it (lib/confirmation.js
  // dropPending). While only a sign-in waits, which can be for long, only a
  // possible answer does.
  const openQuestions = require("./open-questions");
  if (openQuestions.of(ctx, userId).some((q) => q.kind !== "sign_in")) return null;
  if (openQuestions.has(ctx, userId) && mayAnswer(userId, text, platform, chatId)) return null;
  if (require("./clear-command").answersClearQuestion(userId, text)) return null;
  const marks = require("./project-rules");
  if (marks.firstMark(marks.splitReply(text).rest)) return null;
  const entry = { text: text.trim(), platform, chatId: String(chatId), ref, folded: false };
  if (!waiting.has(userId)) waiting.set(userId, []);
  waiting.get(userId).push(entry);
  return entry;
}

// Its turn has come: from here it is answered on its own, or not at all.
function leave(userId, entry) {
  const list = waiting.get(userId);
  if (!entry || !list) return;
  const at = list.indexOf(entry);
  if (at >= 0) list.splice(at, 1);
  if (!list.length) waiting.delete(userId);
}

// For the reply running in this chat: the messages sent to it since, marked
// as taken in. takeAll gives each with its ref; take, the words alone.
// One still being judged for a quick answer (lib/quick-answer.js) waits for
// the next step; one answered at once comes with what was said.
function takeAll(userId, platform, chatId) {
  const taken = [];
  for (const entry of waiting.get(userId) || []) {
    if (entry.folded || entry.platform !== platform || entry.chatId !== String(chatId)) continue;
    if (entry.quick === "pending") continue;
    entry.folded = true;
    taken.push({ text: entry.text, ref: entry.ref || null, answered: typeof entry.quick === "string" ? entry.quick : null, alsoWork: !!entry.alsoWork });
  }
  return taken;
}
function take(userId, platform, chatId) { return takeAll(userId, platform, chatId).map((e) => e.text); }

// Before a reply that has no step left goes out: whether something sent to
// this chat while it was written is still to be taken in, so it is written
// again with it. Sent as it was, "go onto can website" was answered "Which
// site do you mean, Canva?" after they had sent "cnn*" (2026-12-09). A
// message still being judged for a quick answer is waited for (at most
// waitMs); one answered at once, and asking nothing more of the work, is
// not taken in for it.
async function unseen(userId, platform, chatId, waitMs = 15000) {
  const mine = () => (waiting.get(userId) || []).filter((e) => !e.folded && e.platform === platform && e.chatId === String(chatId));
  const judging = mine().filter((e) => e.quick === "pending" && e.quickDone);
  if (judging.length) await Promise.race([Promise.allSettled(judging.map((e) => e.quickDone)), new Promise((r) => setTimeout(r, waitMs).unref?.())]);
  return mine().some((e) => e.quick !== "pending" && (typeof e.quick !== "string" || e.alsoWork));
}

// Messages already taken in but whose turn has not come yet: the reply that
// took them must not step aside for them.
function takenWaiting(userId) {
  return (waiting.get(userId) || []).filter((e) => e.folded).length;
}

module.exports = { goesStraight, arrive, leave, take, takeAll, takenWaiting, unseen };
