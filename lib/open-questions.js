// lib/open-questions.js: the questions waiting for the person's answer.
//
// Several can wait at once: a task asking "Send this email to Sam?" while
// another waits for a sign-in, or a chat app's question beside the web
// chat's. One slot per person once let a newer question take the older one's
// place: the older task kept saying it waited, and nothing could answer it
// any more (2026-12-09). Each answer goes to the question it was meant for
// (lib/confirmation.js routeAnswer): a reply to that question's own message,
// or a plain answer only one of them takes, and when two could take it,
// Closedhand asks which.
//
// Kept on ctx.openQuestions[userId], oldest first. Every function takes the
// ctx it works on, so a module given its own (a test's) keeps it.

const crypto = require("node:crypto");

function of(ctx, userId) {
  if (!ctx.openQuestions) ctx.openQuestions = {};
  if (!Array.isArray(ctx.openQuestions[userId])) ctx.openQuestions[userId] = [];
  return ctx.openQuestions[userId];
}

function add(ctx, userId, question) {
  if (!question.id) question.id = crypto.randomBytes(6).toString("hex");
  // Whose browser tab it is about, when not the chat's own (lib/browser-job.js).
  const jobs = require("./browser-job"), job = jobs.now();
  if (!question.browserJob && job !== jobs.CHAT) question.browserJob = job;
  const list = of(ctx, userId);
  if (!list.includes(question)) list.push(question);
  return question;
}

function remove(ctx, userId, question) {
  const list = of(ctx, userId);
  const at = list.indexOf(question);
  if (at >= 0) list.splice(at, 1);
  return at >= 0;
}

// Any waiting, or this one still waiting.
function has(ctx, userId, question) {
  const list = ctx.openQuestions && ctx.openQuestions[userId];
  if (!Array.isArray(list)) return false;
  return question ? list.includes(question) : list.length > 0;
}

function clear(ctx, userId) {
  if (ctx.openQuestions) delete ctx.openQuestions[userId];
}

// Where it was asked: a task keeps its chat, the chat's own card the place
// its turn came from.
function placeOf(q) {
  return { platform: q.platform || q.toolInput?._platform || null, chatId: q.chatId ?? q.toolInput?._chatId ?? null };
}

// An email conversation's question is answered in that email, and an email
// answers only its own: everywhere else is one chat (lib/one-chat.js).
function answerableHere(q, where = {}) {
  const at = placeOf(q);
  if (at.platform === "email" || where.platform === "email") return at.platform === where.platform && String(at.chatId) === String(where.chatId);
  return true;
}

// What it asks, in a few words, for "which one?": the card's bold title, or
// what a sign-in waits for.
function label(q) {
  if (q.kind === "sign_in") return `Signing in to ${q.site || "the site"}`;
  const text = String(q.card || q.asked?.text || "");
  const bold = text.match(/\*\*([^*\n]+)\*\*/);
  const line = (bold ? bold[1] : text.split("\n").find((l) => l.trim()) || "").trim().replace(/[.:]$/, "");
  return line.slice(0, 80) || String(q.goal || "").split("\n")[0].slice(0, 80) || "The question before";
}

// A chat app's reply carries the message it answers (lib/project-rules.js
// splitReply): the question whose words those are. Its start is enough, as a
// chat app may set the rest out its own way; whole, all of the quote.
const squash = (s) => String(s || "").replace(/[*_`>]/g, "").replace(/\s+/g, " ").trim().toLowerCase();
function quotes(q, quoted, whole = false) {
  const text = String(q.card || q.asked?.text || "");
  // A chat app shows it in their language, so that is what a reply quotes.
  const said = squash(text) + "\n" + (/[\u3040-\u30ff]/.test(quoted) ? squash(require("./in-their-language").turned(text, "Japanese")) : ""), part = whole ? squash(quoted) : squash(quoted).slice(0, 80);
  return !!part && part.length >= 8 && said.includes(part);
}

// The question waiting for a yes or no that this message asks, or null: the
// one whose title it carries, as a /clear or bug report question sent
// meanwhile has a reply line too, and a tap on that must not answer a card.
// Not a payment, or trusting a site from now on: those take the word itself.
const ASK_YES = /Reply "yes" to ([^\n]*?),? or "no" to ([^\n.]*)\./;
function waitingIn(ctx, userId, message) {
  if (!ASK_YES.test(String(message || ""))) return null;
  const titleOf = (q) => String(q.card || q.asked?.text || "").split("\n")[0].trim();
  return of(ctx, userId).filter((q) => !q.spend && !q.outbound && q.kind !== "sign_in")
    .reverse().find((q) => titleOf(q) && String(message).includes(titleOf(q))) || null;
}

module.exports = { ASK_YES, waitingIn, of, add, remove, has, clear, placeOf, answerableHere, label, quotes };
