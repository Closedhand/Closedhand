// lib/needs-recall.js: whether answering a message needs anything of the
// person's own (their mail, messages, calendar, files, people, earlier
// conversations), asked of the internal LLM in one word, with its reasoning
// off, beside recall (lib/engine.js). A "no" lets the reply start without
// waiting for recall, which took about 3 seconds before every reply (a haiku
// included). Anything but a clear no waits for
// recall as before, so a slow or failed check never costs anything.
//
// Measured on DeepSeek V4.1 Flash Abliterated in its TEE, reasoning off, on 44
// invented messages three times each (22 needing their information, among
// them unexplained names; 22 not, among them famous names and changes to the
// last reply): 0 of 66 needing it said no, 3 of 66 not needing it said yes,
// median 1.1 s against recall's 3.2 s on an 8 GB Mac. Without the line on
// names, "who is Marco Ferri" was taken as famous; with reasoning on, the
// median was 2 s and some took 9 s.
//
// It also says "chat" for a message wanting nothing back but a line of
// conversation, which then gets the short reply (lib/engine.js). Measured the
// same way on 48 such messages and 48 that sound like chat but need more
// ("sure" to an offer, "great, send it", "thanks, also what's 15% of 84?"):
// 45 of 48 chat (2 "yes", 1 timed out), 0 of 48 chat where it would have left
// something undone; the first wording said chat to 7 of those, "sure" to an
// offer 3 times in 3. Its yes and no stayed 30 of 30 each.

const SYSTEM = "A personal assistant keeps the person's own information: their email, messages, calendar, files, notes, contacts, projects, bookings, payments, and what was said in earlier conversations. Say whether answering their new message needs any of it, beyond the last reply shown. Answer yes when it might, and when unsure. Answer do instead of yes when the message tells the assistant to carry something out (open, run, send, book, add, change, check or make something) rather than asking what it knows. Someone or something named without saying who or what it is may be in their life: yes, unless plainly famous. Answer chat only when the message wants nothing back but a line of conversation: thanks, a greeting, an acknowledgement of something already done, a reaction. A yes, ok, sure or go ahead to anything the last reply offered, proposed or asked is never chat, and nor is a message that asks for anything, after thanks or not: the reply to those has to act or answer. Unsure, not chat. Answer no only when the message can be answered fully from general knowledge, the words in it and the last reply: a fact, a sum, a translation, a piece of writing, a picture, a joke, general advice, or a change to the last reply (shorter, brighter, in another language). Reply with only yes, do, no or chat.";

const clip = (text, n) => {
  const s = String(text || "");
  return s.length > n ? s.slice(0, n) + "…" : s;
};

// "yes" (it needs their information), "do" (the same, for a job they gave it:
// recall is waited for either way, and only the line shown meanwhile differs), "no" (none of it), "chat" (it wants
// nothing back but a line of conversation), or null when it couldn't say
// (then recall is waited for).
async function whatItNeeds({ userId, store, message, lastReply = "", deps = {} }) {
  try {
    const { client, model } = (deps.internal || require("./llm").getInternalClient)(userId, store);
    const res = await (deps.modelCall || require("./task-model").modelCall)(client, {
      model, max_tokens: 5, effort: "fast",
      system: SYSTEM,
      messages: [{ role: "user", content: JSON.stringify({ message: clip(message, 4000), last_reply: clip(lastReply, 1500) || "(none)" }) }],
    }, { purpose: "needs-recall", timeoutMs: 6000 });
    const said = (res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(" ").trim().toLowerCase();
    return (said.match(/^(yes|do|no|chat)\b/) || [])[1] || null;
  } catch (_) {
    return null;
  }
}

module.exports = { whatItNeeds, SYSTEM };
