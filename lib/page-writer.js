// A page made in a question handed over for careful thought (lib/engine.js
// THOUGHT; a form, an application, a contract) is written by the stronger
// model, not only the chat answer about it: the quick steps' model once kept
// an unconfirmed number in a visa form's page and called an unchecked age
// confirmed (2026-12-21). Its own call is the draft; should the stronger model
// give no page, the chat model writes it, thinking in full (lib/agents.js).
const { randomUUID } = require("crypto");

const PAGE_CALLS = ["save_report", "agent_report_update"];
const isPageCall = (b) => b?.type === "tool_use" && PAGE_CALLS.includes(b.name);

const RULES = "The person will rely on it. Fill a box only with what they or their documents say about the person that box is for. Leave open, and say so there, anything missing, anything they still have to check or count, and anything noted above as needing checking, even where another version gives it as settled. Write it as the kind of document it is: on a form or anything official, people's names as in their passports, never a nickname, and nothing it does not ask for. It is for whoever reads it: what they asked to have left out is left out without saying so, and nothing on it speaks of how it was made. Say something is required, or has to match something, only where the form itself says so. Use a form's own words for its fields and choices, and explain a foreign term with the word people use for it where they live.";
const PAGE_TURN = `[Write the page now, by making the call below yourself. It was drafted by a quicker model: check every line of it against what is above, then correct it. On a page that is there already, change only what they asked for and what is wrong, and keep the rest word for word. ${RULES}]`;
// For the last turn of a run that read a page and changed nothing: the quick
// model once took a visa form's page for finished and only a reply was
// written, its mistakes left in (2026-12-21).
const PAGE_CHECK = `[They may have asked for the page read above to be made right. Check every line of it against the form and everything else above, whatever the draft below says of it. Where they did and anything is not right yet, answer nothing: call agent_report_update with the whole corrected page. ${RULES} Otherwise, answer as below.]`;

// The step's content with its page calls written by the stronger model, or
// null to keep the step as it is. ask(messages) asks that model with the same
// tools the step had.
async function written({ content, messages, ask }) {
  const drafts = (content || []).filter(isPageCall);
  if (!drafts.length) return null;
  const asked = messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? m.content.slice() : m.content }));
  require("./task-model").addNote(asked, `${PAGE_TURN}\n${drafts.map((d) => JSON.stringify({ tool: d.name, input: d.input })).join("\n")}`);
  const calls = pageCalls(await ask(asked));
  return calls && [...content.filter((b) => !isPageCall(b)), ...calls];
}

// The page calls in a reply, or null for none, or one cut off part way. Ids of
// our own: a model may count its calls from nought in every reply.
function pageCalls(res) {
  const calls = res?.stop_reason === "max_tokens" ? [] : (res?.content || []).filter(isPageCall);
  return calls.length ? calls.map((c) => ({ type: "tool_use", id: `toolu_${randomUUID()}`, name: c.name, input: c.input })) : null;
}

// A step's request with only the page's own calls to make. Tools the chat had
// loaded are announced in its messages (lib/announced-tools.js) and join the
// list as it is sent: asked for two calls the stronger model was given 58, a
// quarter of all it read (2026-12-21).
function onlyCalls(request, defs) {
  const { isAnnouncement } = require("./announced-tools");
  return { tools: defs, messages: request.messages.filter((m) => !isAnnouncement(m)) };
}

module.exports = { written, onlyCalls, pageCalls, isPageCall, PAGE_CALLS, PAGE_TURN, PAGE_CHECK };
