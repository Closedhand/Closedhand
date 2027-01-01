// lib/fold-in.js: a message sent while Closedhand is still working on the
// person's last one joins that work, as frontier chat apps do, instead of
// waiting to be answered on its own. The reply that comes covers both.
//
// Each platform says what a new message is before it joins the queue
// (lib/context.js queueUserMessage), so a reply already running can take it
// in at its next step (lib/engine.js). Its own turn, when it comes, finds it
// answered and says nothing. Whatever is sent in a burst is one thing said,
// in the order it was sent: plain text from the same chat is taken in that
// way, and so is a voice note (heard as it arrives, its words to come), a
// file or a picture (fetched as it arrives, then read in full by the reply
// that takes it in) and a pin (looked up as it arrives). "Can you check this
// contract?" and the PDF a second later were answered apart, the first reply
// asking for the file the second then read (2026-12-10). A command means
// something of its own: it waits for the reply in its chat to finish,
// without making it step aside, as does a file Closedhand does not open,
// whose own turn says so. A project's emoji means
// something of its own too, and while a question waits for a yes or no the
// message may be the answer (to a tool's question, or /clear's,
// lib/clear-command.js): those wait their turn, and the reply running steps
// aside for them as before.
//
// /bug, and the yes or no to sending it, do not wait at all: a report must go
// through when the thing being reported is the reply still running, and it
// touches nothing that reply saves (lib/bug-reports.js).

const waiting = new Map(); // userId -> [{ kind, text, platform, chatId, ref, folded, hearing, file, more, place }]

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
// running can take it in (kind "text"), or where it lets that reply finish
// ("own": a command, or something its own turn reads). Returns its entry, or
// null when it waits as before. Until what it holds is made out, it holds
// back what was sent after it: heard, a voice note's words; file, a file or
// pictures as the reply reads them (lib/engine.js readFile), or the promise
// of them, with caption, the words sent with it, and more, the other files
// of the same message (the web chat's); pin, where a shared pin is
// (lib/location.js placeOf).
// ref: what the platform knows the message by (a WhatsApp message's key, or
// several for pictures sent together), so the reply it joins can mark it as
// taken in, and answered.
function arrive(userId, { text, platform, chatId, ref = null, heard = null, own = false, file = null, caption = null, more = null, pin = null } = {}) {
  if (!platform || chatId == null) return null;
  const said = !heard && !own && !file && !pin;
  if (said && (typeof text !== "string" || !text.trim())) return null;
  // What its words are, typed or sent with a file, for what they may mean.
  const words = said ? text : file && typeof caption === "string" && caption.trim() ? caption : null;
  const ctx = require("./context");
  // While a card waits for a yes or no, every message waits its turn: one
  // that is not its answer moves on from it (lib/confirmation.js
  // supersedeOnNewMessage). While only a sign-in waits, a message that is a
  // possible answer does, and while Closedhand Code waits (lib/code-told.js).
  const openQuestions = require("./open-questions");
  if (openQuestions.of(ctx, userId).some((q) => q.kind !== "sign_in" && q.kind !== "code")) return null;
  if (words && openQuestions.has(ctx, userId) && mayAnswer(userId, words, platform, chatId)) return null;
  if (words && require("./clear-command").answersClearQuestion(userId, words)) return null;
  const marks = require("./project-rules");
  if (words && marks.firstMark(marks.splitReply(words).rest)) return null;
  const kind = own || (words && COMMAND.test(words)) ? "own" : "text";
  const entry = { kind, text: words ? words.trim() : "", platform, chatId: String(chatId), ref, folded: false };
  if (file && kind === "text") {
    // Fetched, and a kind Closedhand opens (lib/upload-types.js), it joins as
    // words do. One it does not open, or one that could not be fetched,
    // waits for its own turn, which says so.
    entry.hearing = Promise.resolve(file).then((got) => {
      if (got && require("./upload-types").acceptChatFile(got)) Object.assign(entry, { file: got, more: Array.isArray(more) && more.length ? more : null });
      else entry.kind = "own";
    }, () => { entry.kind = "own"; }).finally(() => { entry.hearing = null; });
  }
  // A pin: said as where they are now, kept as such by the reply that takes
  // it in (lib/engine.js).
  if (pin) heard = Promise.resolve(pin).then((place) => { entry.place = place; return require("./location").positionShared(place); });
  if (heard) {
    // Heard, its words join as typed ones do. Heard as a possible answer to
    // a question waiting, or with a project's emoji, it waits its turn as
    // typed words would ("apart"), and the reply running steps aside for it.
    // Not heard: its own turn says so.
    entry.hearing = Promise.resolve(heard).then((words) => {
      const w = typeof words === "string" ? words.trim() : "";
      if (!w) { entry.kind = "own"; return; }
      entry.text = w;
      if ((openQuestions.has(ctx, userId) && mayAnswer(userId, w, platform, chatId))
        || require("./clear-command").answersClearQuestion(userId, w) || marks.firstMark(marks.splitReply(w).rest)) entry.kind = "apart";
    }, () => { entry.kind = "own"; }).finally(() => { entry.hearing = null; });
  }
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

// Still waiting for its turn: not left, and not taken in.
function waits(userId, entry) {
  return !entry.folded && (waiting.get(userId) || []).includes(entry);
}

// For the reply running in this chat: the messages sent to it since, marked
// as taken in. takeAll gives each with its ref; take, the words alone.
// One still being judged for a quick answer (lib/quick-answer.js) waits for
// the next step; one answered at once comes with what was said.
function takeAll(userId, platform, chatId) {
  const taken = [];
  for (const entry of waiting.get(userId) || []) {
    if (entry.kind !== "text" || entry.folded || entry.platform !== platform || entry.chatId !== String(chatId)) continue;
    // A voice note still being heard: it and what came after it wait, so
    // they are taken in the order they were sent.
    if (entry.hearing) break;
    if (entry.quick === "pending") continue;
    entry.folded = true;
    taken.push({ text: entry.text, ref: entry.ref || null, answered: typeof entry.quick === "string" ? entry.quick : null, alsoWork: !!entry.alsoWork,
      file: entry.file || null, more: entry.more || null, place: entry.place || null });
  }
  return taken;
}
function take(userId, platform, chatId) { return takeAll(userId, platform, chatId).map((e) => e.text); }

// Before a reply that has no step left goes out: whether something sent to
// this chat while it was written is still to be taken in, so it is written
// again with it. Sent as it was, "go onto can website" was answered "Which
// site do you mean, Canva?" after they had sent "cnn*" (2026-12-09). A
// message still being judged for a quick answer, or a voice note still being
// heard, is waited for (at most waitMs); one answered at once, and asking
// nothing more of the work, is not taken in for it.
async function unseen(userId, platform, chatId, waitMs = 15000) {
  const mine = () => (waiting.get(userId) || []).filter((e) => e.kind === "text" && !e.folded && e.platform === platform && e.chatId === String(chatId));
  const judging = () => mine().map((e) => e.hearing || (e.quick === "pending" && e.quickDone)).filter(Boolean);
  const until = Date.now() + waitMs;
  // Heard, a voice note may then be judged for a quick answer: both waited for.
  for (let left = judging(); left.length && Date.now() < until; left = judging()) {
    await Promise.race([Promise.allSettled(left), new Promise((r) => setTimeout(r, until - Date.now()).unref?.())]);
  }
  return mine().some((e) => !e.hearing && e.quick !== "pending" && (typeof e.quick !== "string" || e.alsoWork));
}

// Messages already taken in but whose turn has not come yet: the reply that
// took them must not step aside for them.
function takenWaiting(userId) {
  return (waiting.get(userId) || []).filter((e) => e.folded).length;
}

// And those it will take in: sent to its chat, taken in or not yet, one still
// being judged for a quick answer or a voice note still being heard included. Counted as newer work, "on insta
// that is" made the reply it followed step aside while it was judged, and
// the two were answered apart (2026-12-10).
function joining(userId, platform, chatId) {
  return (waiting.get(userId) || []).filter((e) => e.folded || (e.kind === "text" && e.platform === platform && e.chatId === String(chatId))).length;
}

// What waits for the reply running to finish rather than join it: a file from
// its chat that Closedhand does not open, or that could not be fetched, whose
// own turn says so, and a command from anywhere. The reply does not step aside for them:
// "voice replies on" sent mid-reply had it say it would answer the newest
// message first, then answer the older one later.
function ownTurnsWaiting(userId, platform, chatId) {
  return (waiting.get(userId) || []).filter((e) => e.kind === "own" && (COMMAND.test(e.text) || (e.platform === platform && e.chatId === String(chatId)))).length;
}

module.exports = { goesStraight, arrive, leave, waits, take, takeAll, takenWaiting, joining, unseen, ownTurnsWaiting };
