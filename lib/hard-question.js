// Whether a message needs careful thought: weighing options, working through
// rules or numbers, a decision, a plan, or a form or contract they will sign. Where a stronger model exists (the
// subscription's), such a message goes to it at once as a task (lib/engine.js),
// rather than to the fast chat model, or to a task only once the reply had run
// for 100 seconds and then a slower model on top: that made a hard question the
// slowest thing to ask (2026-12-20). One short call to the support model, asked
// beside recall; no answer in time means the fast model answers, as before.
// Measured with scripts/probe-hard-question.js.

const SYSTEM = "You check one thing for a personal assistant, before it answers. Does the person's latest message need careful thought to answer well: weighing options or trade-offs, working through rules, law, tax, money or numbers, a decision, a plan, a diagnosis of why something happens, explaining something intricate, or writing or changing what goes in a form, an application, a contract or another formal document they will sign or submit, whether they ask for it or agree to the assistant's offer of it? Answer yes for those. Answer no for chat and thanks, quick facts, looking something up, finding or reading their own mail, calendar or files, a simple request or a yes to a simple offer (send, book, remind, find, check, draft an email or message), changing a list, a page or a plan of their own, or anything they want answered fast. When unsure, answer no. Examples: \"go ahead\" to an offer to fill in a job application, yes; \"change my start date on it\" about a contract, yes; \"ok\" to an offer to book a taxi or look up a number, no; \"put the beach first\" about a holiday page, no. Reply with only yes or no.";

function question({ userMessage, lastAssistant = "" }) {
  const cut = (s, n) => { s = String(s || ""); return s.length <= n ? s : `${s.slice(0, n)} [...]`; };
  // Its end is kept: what a "yes" answers is offered there.
  const end = (s, n) => (s.length <= n ? s : `[...] ${s.slice(-n)}`);
  return `Assistant's message before theirs: ${end(String(lastAssistant || "(none)"), 800)}\n\nPerson's latest message: ${cut(userMessage, 3000)}`;
}

// true, false, or null when the check could not say.
async function needsThought({ userId, store, userMessage, lastAssistant = "" }) {
  if (!String(userMessage || "").trim()) return false;
  try {
    const { client, model } = require("./llm").getInternalClient(userId, store);
    const res = await require("./task-model").modelCall(client, {
      model, max_tokens: 5, effort: "fast",
      system: SYSTEM,
      messages: [{ role: "user", content: question({ userMessage, lastAssistant }) }],
    }, { purpose: "hard-question", timeoutMs: 6000 });
    const out = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
    if (/^yes\b/.test(out)) return true;
    if (/^no\b/.test(out)) return false;
    return null;
  } catch (_) {
    return null;
  }
}

module.exports = { needsThought, question, SYSTEM };
