// A page made in a question handed over for careful thought (lib/engine.js
// THOUGHT; a form, an application, a contract) is written by the stronger
// model, not only the chat answer about it: the quick steps' model once kept
// an unconfirmed number in a visa form's page and called an unchecked age
// confirmed (2026-12-21). Its own call is the draft; should the stronger model
// give no page, the chat model writes it, thinking in full (lib/agents.js).
const { randomUUID } = require("crypto");

const PAGE_CALLS = new Set(["save_report", "agent_report_update"]);
const isPageCall = (b) => b?.type === "tool_use" && PAGE_CALLS.has(b.name);

const PAGE_TURN = "[Write the page now, by making the call below yourself. It was drafted by a quicker model: check every line of it against what is above, then correct it or write it afresh. The person will rely on it. Fill a box only with what they or their documents say about the person that box is for. Leave open, and say so there, anything missing, anything they still have to check or count, and anything noted above as needing checking, even where another version gives it as settled. Use a form's own words for its fields and choices.]";

// The step's content with its page calls written by the stronger model, or
// null to keep the step as it is. ask(messages) asks that model with the same
// tools the step had.
async function written({ content, messages, ask }) {
  const drafts = (content || []).filter(isPageCall);
  if (!drafts.length) return null;
  const asked = messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? m.content.slice() : m.content }));
  require("./task-model").addNote(asked, `${PAGE_TURN}\n${drafts.map((d) => JSON.stringify({ tool: d.name, input: d.input })).join("\n")}`);
  const res = await ask(asked);
  if (res?.stop_reason === "max_tokens") return null;
  const calls = (res?.content || []).filter(isPageCall);
  if (!calls.length) return null;
  // Ids of our own: a model may count its calls from nought in every reply.
  return [...content.filter((b) => !isPageCall(b)), ...calls.map((c) => ({ type: "tool_use", id: `toolu_${randomUUID()}`, name: c.name, input: c.input }))];
}

module.exports = { written, isPageCall, PAGE_TURN };
