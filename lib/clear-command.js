// lib/clear-command.js: /clear, in the web chat or any chat app, asks first
// and then starts one conversation afresh (lib/conversation.js clearHistory):
// the one it was sent in, the main chat or a project's own, and the question
// names which. Every other conversation stays, and so does Memory. It used to
// empty every project's conversation as well, and never said so. In a chat
// app, where only the main chat is open, a project's is reached the way any
// message for it is: its emoji first, or a reply to one of its messages.
// Deleting conversations for good is the dashboard's Clear conversation
// history (lib/clear-conversations.js).
// Decided in lib/engine.js before the model sees anything, as /bug is. Only a
// bare yes or no within a few minutes answers it; anything else means they
// moved on, and the question is dropped so a later "yes" to something else
// is never read as this one.

const marks = require("./project-rules");
const { japaneseAnswer } = require("./japanese-answer");

const ANSWER_MS = 15 * 60 * 1000;
const YES = /^(yes|y|yep|yeah|yup|sure|ok|okay|clear|clear it|go ahead|please do)[.! ]*$/;
const NO = /^(no|n|nope|nah|don'?t|not now|cancel|keep it)[.! ]*$/;
const RECALL = "Pinned Facts and Context Notes stay, and I can still recall what was said. To delete conversations for good, use Your data in My Account.";

const waiting = new Map(); // userId -> { at, target, title }

// What was typed, without the message it replies to or a project's emoji.
function command(text) {
  const { quoted, rest } = marks.splitReply(text);
  const mark = marks.firstMark(rest);
  return { quoted, mark, words: (mark ? rest.trimStart().slice(mark.length) : rest).trim() };
}

function isClear(text) {
  return typeof text === "string" && /^\/clear$/i.test(command(text).words);
}

// The project whose conversation it is for, or null for the main chat: the
// same order a message finds its project in (lib/projects.js fileTurn).
async function targetOf(userId, text, openProject) {
  const { quoted, mark } = command(text);
  const quotedMark = quoted && marks.firstMark(quoted);
  const rows = (await require("./projects").warm(userId)).filter((p) => p.status === "active" || p.status === "archived");
  const byMark = (m) => m && [...rows].sort((a, b) => (a.status === "active" ? 0 : 1) - (b.status === "active" ? 0 : 1)).find((p) => p.emoji && marks.markKey(p.emoji) === marks.markKey(m));
  const project = byMark(mark) || byMark(quotedMark) || (openProject ? rows.find((p) => p.id === openProject) : null) || null;
  // Never the main chat in its place.
  if (openProject && !project) throw new Error("the open project was not found");
  return { project: project && { id: project.id, called: `${project.emoji || ""} ${project.name}`.trim() }, others: rows.some((p) => p.status === "active") };
}

function question({ project, others }) {
  // "Main" only where there is another conversation to tell it from.
  const chat = others ? "our main chat" : "our chat";
  const title = project ? `Clear the ${project.called} conversation` : `Clear ${chat}`;
  const lead = project
    ? `This empties only this project's conversation, so we start afresh there. The project stays, with its files and notes, and so does our main chat. ${RECALL}`
    : `This empties ${chat} so we start afresh. ${others ? "Your projects keep their conversations. " : ""}${RECALL}`;
  return { title, card: require("./confirm-card").shape({ title, lead, reply: `Reply "yes" to clear it, or "no" to keep it.` }) };
}

async function ask(userId, text = "/clear", openProject = null) {
  // Waiting from now, so whatever comes next drops it, asked yet or not.
  const entry = { at: Date.now(), target: null, title: "" };
  waiting.set(userId, entry);
  try {
    const target = await targetOf(userId, text, openProject);
    const { title, card } = question(target);
    Object.assign(entry, { target, title });
    return card;
  } catch (e) {
    console.error("[clear] which conversation not known:", e.message);
    if (waiting.get(userId) === entry) waiting.delete(userId);
    return "Couldn't clear a conversation just now. Try /clear again in a moment.";
  }
}

const inTime = (entry) => !!entry && Date.now() - entry.at <= ANSWER_MS;

// "yes", "no", or null for anything else: a reply to another message is that
// message's answer, whatever its words.
function answerIn(entry, text) {
  if (!inTime(entry) || !entry.target) return null;
  const { quoted, rest } = marks.splitReply(text);
  if (quoted && !quoted.includes(entry.title)) return null;
  const t = rest.trim().toLowerCase();
  return YES.test(t) ? "yes" : NO.test(t) ? "no" : japaneseAnswer(t);
}

// A yes or no to the question, still in time: it waits its turn and is never
// taken into a reply already running (lib/fold-in.js).
function answersClearQuestion(userId, text) {
  return !!answerIn(waiting.get(userId), text);
}

// Whether the question waits for its yes or no, still in time.
function waitsForAnswer(userId) {
  return inTime(waiting.get(userId));
}

// The answer to the question: null lets the message through, or a promise
// of the reply to send instead.
function handleClearReply(userId, text) {
  const entry = waiting.get(userId);
  if (!entry) return null;
  waiting.delete(userId);
  const answer = answerIn(entry, text);
  if (answer === "no") return Promise.resolve("Not cleared.");
  return answer ? clear(userId, entry.target) : null;
}

async function clear(userId, { project, others }) {
  try {
    await require("./conversation").clearHistory(userId, project ? project.id : null);
  } catch (e) {
    console.error("[clear] failed:", e.message);
    return "Couldn't clear the conversation just now. Try /clear again in a moment.";
  }
  require("./storage").saveStore();
  // An open web chat showing that conversation empties too, wherever the yes
  // came from.
  require("./web-chat-ws").sendToUser(userId, { type: "cleared", project: project ? project.id : null });
  return project
    ? `Cleared the ${project.called} conversation, so we're starting afresh there. The project, Pinned Facts and Context Notes stayed.`
    : `Cleared ${others ? "our main chat" : "our chat"}, so we're starting afresh. Pinned Facts and Context Notes stayed.`;
}

module.exports = { isClear, ask, answersClearQuestion, waitsForAnswer, handleClearReply, _waiting: waiting };
