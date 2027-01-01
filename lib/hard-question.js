// Whether a message needs careful thought: a judgement that is easy to get wrong
// and would cost them, such as a decision, what a rule or a tax means for them,
// a plan, or a form or contract they will sign. Listed by subject alone ("money
// or numbers", "explaining"), it took in over half of everyday messages:
// errands, and short questions about files the assistant had just made, waited
// minutes for the stronger model (2026-12-28). Where a stronger model exists (the
// subscription's), such a message goes to it at once as a task (lib/engine.js),
// rather than to the fast chat model, or to a task only once the reply had run
// for 100 seconds and then a slower model on top: that made a hard question the
// slowest thing to ask (2026-12-20). One short call to the support model, asked
// beside recall; no answer in time means the fast model answers, as before.
// Measured with scripts/probe-hard-question.js.

const SYSTEM = "You check one thing for a personal assistant, before it answers. It can answer the person's latest message itself, looking up and doing whatever that takes, or pass it to a deeper thinker, which keeps them waiting minutes longer. Is the wait worth it: would the answer rest on judgement or reasoning that is easy to get wrong, where being wrong would cost them? Answer yes for advice on a decision or a trade-off, what rules, law, tax or money mean for their situation, a plan that has to balance several demands, working out why something keeps happening, and writing, changing or checking what goes in a form, an application, a contract or another formal document they will sign or submit, whether they ask for it or say yes to an offer of it. Answer no for chat and thanks, facts, finding, reading or comparing what is in their mail, calendar, files or on a website, getting something done or choosing for it, however many steps it takes (book, change, buy, convert, tidy up, send, remind), an email or message to write from what is known, changing a list, a page or a plan of their own, and a question about what the assistant itself made, sent, did or said: what it means, why it is that way, whether it is right. Deciding or checking what goes in a form or a contract, or was left out of one, is a yes even when it is short; finding what someone wrote or asked for is a no, whatever it is about. When unsure, answer no. Examples: \"go ahead\" to an offer to fill in a job application, yes; \"change my start date on it\" about a contract, yes; \"is that right?\" about tax they would owe, yes; \"is that right, and is that why there are two?\" about files it attached, no; \"ok\" to an offer to draft an email, book a taxi or look up a number, no; \"put the beach first\" about a holiday page, no. Reply with only yes or no.";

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
