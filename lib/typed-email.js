// lib/typed-email.js: an email written out in a task's answer and saved
// nowhere. Asked to draft a reply to a customer, a task read two emails and
// its answer was then written by the stronger model, which has no tools in
// that turn (lib/agents.js FINAL_TURN): the reply came typed in the chat, with
// no word of who it went to, from which address or with which files, no page
// to edit it on and nothing for "send" to send (2026-12-24). So an answer that
// sets out an email for the person to send goes back once, to be saved as a
// draft with the mailbox's own tool: its card then says all of that
// (lib/draft-review.js).
//
// Looked at only when the job has a mailbox's draft tools, used none of them
// and sent no mail, and the answer has wording set out like a letter. One
// short support-model call then says whose wording it is. Asked yes or no
// whether it was an email to send, it said yes to somebody else's quoted back.

const { DRAFT_TOOLS } = require("./draft-shown");
const { MAIL_SEND_TOOLS } = require("./send-gate");

const count = (text) => (String(text).match(/[\p{L}\p{N}]+/gu) || []).length;
// Set out like a letter, in any language: a quoted passage with a greeting or
// a name on a short line of its own, or opening on one ("Hi Robin, yes"); or a
// short line ending in a comma or the like with text under it ("Hi Robin,").
// A sentence quoted for a form or from a policy has neither.
function setOut(answer) {
  const lines = String(answer || "").split("\n");
  const quoted = lines.filter((l) => /^\s*>/.test(l)).map((l) => l.replace(/^[\s>]+/, "")).filter((l) => count(l));
  const opening = (quoted[0] || "").split(/[,，、:：!！]/);
  if (count(quoted.join(" ")) >= 12 && (quoted.some((l) => count(l) <= 6) || (opening.length > 1 && count(opening[0]) <= 4))) return true;
  return lines.some((l, i) => !/^\s*>/.test(l) && count(l) > 0 && count(l) <= 6 && /[,，、:：!！]\s*[*_]*\s*$/.test(l) && count(lines.slice(i + 1).filter((x) => !/^\s*>/.test(x)).join(" ")) >= 12);
}

function worthChecking({ answer, toolsUsed = [], has }) {
  if (![...DRAFT_TOOLS].some((name) => has(name))) return false;
  if ([...toolsUsed].some((name) => DRAFT_TOOLS.has(name) || MAIL_SEND_TOOLS.has(name))) return false;
  return setOut(answer);
}

const SYSTEM = `An assistant's answer to a person has some wording in it set out like a letter. Say what that wording is. Take these in order and reply with the first that fits, as one word:
RECEIVED: all of it was written by somebody else, and the answer shows, quotes or translates it for the person.
SENT: it is an email the person has already sent.
CHOICE: there are two or more versions of the same message, for the person to choose between.
ELSEWHERE: it is not for an email: it goes in a form, a WhatsApp or text message, a printed letter, a post, a listing or a web page.
PATTERN: it is a template with blanks, an example, or only a phrase or two to use.
DRAFT: it is one email or reply the assistant has just written for the person to send. This also when the answer says it has not been sent or that a file goes with it, and when the email it replies to is quoted as well.
What the person asked for, and who signs the wording, tell you which.`;
const cut = (text, n) => { const s = String(text || ""); return s.length <= n ? s : `${s.slice(0, n)} [...]`; };
const question = ({ asked, answer, name }) => `${name ? `The person's name: ${name}\n\n` : ""}What the person asked for: ${cut(asked, 3000)}\n\nThe answer about to be sent: ${cut(answer, 8000)}`;

// true when it holds an email of theirs to send; false when not, or when the
// check could not say: the answer then goes as written.
async function holdsEmail({ userId, store, asked, answer }) {
  try {
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const name = store?.profile?.settings?.preferred_name || store?.profile?.display_name;
    const res = await require("./task-model").modelCall(client, { model, max_tokens: 8, effort: "fast", system: SYSTEM,
      messages: [{ role: "user", content: question({ asked, answer, name }) }] }, { purpose: "typed-email", timeoutMs: 10000 });
    return /^\W*draft\b/i.test((res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim());
  } catch (e) {
    if (e?.code === "TASK_STOPPED" || e?.code === "TASK_BUDGET_EXCEEDED") throw e;
    return false;
  }
}

const NOTE = "[Your answer has not gone out yet. It seems to have an email for the person to send typed out in it, saved nowhere. First look at whose wording that is. If it is somebody else's email that you showed them, one already sent, wording for somewhere other than an email, or versions for them to choose between: use no tool, write no email of your own, and reply only NOTHING TO SAVE; your answer then goes out as it was. If it is an email you wrote for them to send, save it now as a draft with the mailbox's own draft tool, its wording exactly as you wrote it: a reply goes on the thread it answers, from the address that email was sent to, and any file it says goes with it is attached. If that thread already holds an unsent draft of theirs, put it in that draft. Nothing is sent. Then give the rest of your answer again as it was, without the email's wording. If a file can't be attached, say so plainly; if the draft can't be saved, say that and keep the wording in.]";

// Said for this file, never for the person.
const saysNothing = (text) => /NOTHING TO SAVE/.test(String(text || ""));

module.exports = { saysNothing, worthChecking, setOut, holdsEmail, question, SYSTEM, NOTE };
