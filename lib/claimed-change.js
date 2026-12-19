// A reply that says something was done when nothing in it did it. Asked to
// add a line to a mail draft, the chat answered that it had changed the draft
// and quoted the new wording, but no tool ran in that reply: the draft was as
// before, and only the send card showed it (2026-12-16). The prompt already
// said never to claim what no tool did, and a rule the model can talk itself
// past is not a rule, so it is checked here, in code, before the reply goes.
//
// Only replies in which no tool that changes anything ran are read (one that
// did may well be telling the truth), and only those that speak of a change
// as done, so an ordinary answer costs nothing. One short support-model call
// then says whether the reply tells the person that something they asked for
// has been done. If it does, the reply is not sent: the LLM is told once that
// nothing was changed, and does it with its tool or says plainly that it is
// not done. No answer from the check in time means the reply goes as written.

const { READ_ONLY_TOOLS } = require("./read-only-tools");

const DONE = "changed|updated|edited|amended|added|removed|deleted|dropped|moved|renamed|replaced|rewr(?:ote|itten)|reworded|created|saved|sent|booked|cancell?ed|rescheduled|scheduled|paused|resumed|switched|fixed|corrected|swapped|put|made|set|taken out|took out|turned (?:on|off)|cleared|archived|pinned|unpinned|attached|forwarded|replied|drafted|done|sorted|taken|took";
// "I've changed it", "I have now added", "Changed to ...", "Done.", "has been
// moved", "is now set", "It now reads": the shapes a reply says it did
// something in.
const SAYS_DONE = new RegExp([
  `\\bI(?:'ve|\u2019ve| have)?\\s+(?:just\\s+|now\\s+|also\\s+|already\\s+)?(?:${DONE})\\b`,
  `(?:^|[.!?:]\\s+|\\n\\s*)(?:${DONE})\\b`,
  `\\b(?:has|have)\\s+(?:now\\s+)?been\\s+(?:${DONE})\\b`,
  `\\b(?:is|are)\\s+now\\s+(?:${DONE})\\b`,
  "\\bnow\\s+(?:reads|says)\\b",
].join("|"), "i");

// Worth the check: a reply to the person's own message, in which only
// look-ups ran (or nothing did), that speaks of something as done.
function worthChecking({ reply, toolsUsed = [] }) {
  const text = String(reply || "");
  if (text.trim().length < 3) return false;
  if ([...toolsUsed].some((name) => !READ_ONLY_TOOLS.has(name))) return false;
  return SAYS_DONE.test(text);
}

const SYSTEM = "You check one thing for a personal assistant, before its reply is sent. While writing this reply the assistant changed nothing: it ran no tool that edits, sends, creates or deletes anything, and at most looked things up. Does the reply tell the person that the assistant itself has now done something they asked for in their latest message, outside this chat: an email or draft written, changed or sent, an event, reminder, routine, project, file, fact, setting or record added, changed or removed? Answer yes when it says or shows so, in any words (\"Changed to ...\", \"Done\", \"I've added it\", \"It now reads ...\"). Answer no when it says what is true, what someone else did, what was done before their latest message, or what it will do, could do or needs from them; when it offers, asks, explains how to do something, or says it has not been done; and when their latest message asked for nothing to be done: a question about how to do something or about what happened asks for nothing, while \"can you ...\" asks. Reply with only yes or no.";

function question({ userMessage, lastAssistant = "", reply }) {
  const cut = (s, n) => { s = String(s || ""); return s.length <= n ? s : `${s.slice(0, n)} [...]`; };
  return `Assistant's message before theirs: ${cut(lastAssistant || "(none)", 1200)}\n\nPerson's latest message: ${cut(userMessage, 3000)}\n\nThe reply about to be sent: ${cut(reply, 3000)}`;
}

// true when the reply says it did what nothing did, false when not, null when
// the check could not say.
async function claimsUndone({ userId, store, userMessage, lastAssistant = "", reply }) {
  try {
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const res = await require("./task-model").modelCall(client, {
      model, max_tokens: 5, effort: "fast",
      system: SYSTEM,
      messages: [{ role: "user", content: question({ userMessage, lastAssistant, reply }) }],
    }, { purpose: "claimed-change", timeoutMs: 8000 });
    const out = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
    if (/^yes\b/.test(out)) return true;
    if (/^no\b/.test(out)) return false;
    return null;
  } catch (_) {
    return null;
  }
}

// What the LLM is told when its reply claimed a change nothing made.
function note(reply) {
  const said = String(reply || "").replace(/\s+/g, " ").trim();
  return `[Before your reply went out: it said "${said.length > 400 ? said.slice(0, 400) + " [...]" : said}", but no tool that changes anything ran while you wrote it, so nothing has been changed. If they asked for it, do it now with its tool and then reply. If it can't be done, say plainly that it is not done.]`;
}

module.exports = { worthChecking, claimsUndone, question, note, SYSTEM, SAYS_DONE };
