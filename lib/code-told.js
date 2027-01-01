// lib/code-told.js: Closedhand Code's news in the person's chat app, and what
// they answer. The dashboard sees a coding job end or stop for them
// (webapp/code-watch.js) and posts it to /internal/code-told; it is said where
// they get their updates, at once whatever the hour, as a task they handed
// over is.
//
// A yes or no to a command or a plan is a card like any other
// (lib/confirmation.js). Anything else they write back, as a reply to the
// message or right after it, goes to the job itself: the chat knows nothing of
// that work, and would answer "yes, push it" with a guess.
const ctx = require("./context");
const { shape } = require("./confirm-card");
const { splitReply } = require("./project-rules");

const LASTS_MS = 24 * 60 * 60 * 1000, KEPT = 20;
const CARRY_ON = "Reply to this message to carry on with it.";
const NEEDS = {
  shell: "Your yes is needed to run this command:",
  external_directory: "Your yes is needed to use a folder outside the project:",
  read: "Your yes is needed to read a file that may hold passwords or keys:",
  doom_loop: "The same step has given the same result several times. Your yes is needed to keep trying.",
};
const yesNo = (news) => news.kind === "permission" || !!news.plan;
// Questions to pick an answer to or write one for; anything else, such as a
// form to fill in, is answered where it is shown.
const open = (news) => news.kind === "form" && !!news.fields?.length && news.fields.every((f) => f.type === "string" || f.type === "multiselect");
// What they wrote as the form's answers: numbers picked, in the order asked,
// or an option's own words; otherwise all of it, for the coding LLM to read
// under each question. Null when it fits none of what may be picked.
function answersIn(fields, text) {
  const t = String(text).trim(), low = t.toLowerCase().replace(/[.)]$/, "");
  const numbers = /^\d+[.)]?(?:\s*(?:,|、|と|and|&|\s)\s*\d+[.)]?)*$/i.test(t) ? t.match(/\d+/g).map(Number) : [];
  const one = fields.length === 1 && fields[0], many = one && one.type === "multiselect";
  const out = {};
  for (const [i, f] of fields.entries()) {
    const wanted = one ? numbers : numbers.length === fields.length ? [numbers[i]] : [];
    let picked = wanted.length && (many || wanted.length === 1) ? wanted.map((n) => f.options[n - 1]?.value) : [];
    if (one && !picked.length) picked = f.options.filter((o) => o.label.trim().toLowerCase() === low).map((o) => o.value);
    if (!picked.length || picked.includes(undefined)) { if (f.own === false) return null; picked = [t]; }
    out[f.key] = f.type === "multiselect" ? picked : picked[0];
  }
  return out;
}
function howTo(news) {
  if (!open(news)) return "Answer in Closedhand Code on your Mac.";
  const { fields } = news, [one] = fields;
  if (!fields.some((f) => f.options.length)) return "Reply with your answer in your own words.";
  if (fields.length > 1) return "Reply with a number for each, in order, or in your own words.";
  return one.own === false ? "Reply with the number of your answer." : "Reply with a number or in your own words.";
}

function words(news) {
  const at = news.project;
  if (news.what === "finished") return shape({ title: `Closedhand Code has finished in ${at}`, extra: [news.text || news.title], reply: CARRY_ON });
  if (news.what === "stopped") return shape({ title: `Closedhand Code stopped in ${at}`, extra: [news.error, news.text], reply: CARRY_ON });
  if (news.kind === "permission") {
    const what = (news.resources || []).join("\n");
    return shape({ title: `Closedhand Code is waiting in ${at}`, lead: [news.title && `This is for "${news.title}".`, NEEDS[news.action] || "Your yes is needed for this:"].filter(Boolean).join("\n"),
      code: news.action === "doom_loop" ? null : NEEDS[news.action] ? what : `${news.action} ${what}`, reply: `Reply "yes" to let it, or "no" to stop it.` });
  }
  if (yesNo(news)) return shape({ title: `Closedhand Code has a plan for ${at}`, extra: [news.text || news.fields[0].ask], reply: `Reply "yes" to go ahead, or "no" to leave it. Or tell me what to change.` });
  const asked = (news.fields || []).map((f) => [f.ask, ...f.options.map((o, i) => `${i + 1}. ${o.label}${o.description ? `: ${o.description}` : ""}`)].join("\n"));
  return shape({ title: `Closedhand Code has a question in ${at}`, extra: [news.text, ...asked], reply: howTo(news) });
}

// What was said lately, newest last: what a reply to it is for.
const said = new Map();
function lately(userId, now = Date.now()) {
  const list = (said.get(userId) || []).filter((e) => now - e.at < LASTS_MS).slice(-KEPT);
  said.set(userId, list);
  return list;
}

async function tell(userId, news, deps = {}) {
  const proactive = deps.proactive || require("./proactive"), cards = require("./open-questions");
  const store = await (deps.load || ((id) => require("../user-store").UserStore.load(id)))(userId);
  if (!proactive.introduced(store)) return false;
  const { data: links, error } = await (deps.db || require("./db").supabase).from("chat_links").select("platform, platform_user_id").eq("user_id", userId);
  if (error) throw new Error(error.message);
  const text = words(news), entry = { at: Date.now(), text, news };
  const card = yesNo(news) ? cards.add(ctx, userId, { kind: "code", card: text, askedAt: entry.at, code: entry }) : null;
  const reached = await proactive.deliverUnprompted(userId, store, links || [], () => text, { theirs: true });
  if (!reached) { if (card) cards.remove(ctx, userId, card); return false; }
  said.set(userId, [...lately(userId), entry]);
  return true;
}
// Answered on the Mac or the phone, or the job is gone: no card waits.
function over(userId, ids) {
  const cards = require("./open-questions");
  for (const q of [...cards.of(ctx, userId)]) if (q.kind === "code" && ids.includes(q.code.news.id)) cards.remove(ctx, userId, q);
}

// ---- What they answer --------------------------------------------------------
const call = (body) => require("./dashboard-call").dashboardCall("POST", "/api/closedhand-code/reply", body);
// yes: true or false for a card, null for words of their own.
async function pass(entry, yes, text, send = call) {
  const { news } = entry;
  let body;
  if (news.what !== "asks") body = { kind: "message", text };
  else if (news.kind === "permission") body = { kind: "permission", id: news.id, yes: yes === true, text: yes === null ? text : "" };
  else {
    const [one] = news.fields || [];
    const answer = !open(news) ? null : news.plan && yes !== null ? { [one.key]: one.options[yes ? 0 : 1].value } : answersIn(news.fields, text);
    if (!answer) return howTo(news);
    body = { kind: "form", id: news.id, answer };
  }
  const got = await send({ session: news.session, ...body });
  if (got.error) return `Closedhand Code didn't get that: ${got.error}`;
  if (got.passed === false) return "Closedhand Code isn't waiting for that any more.";
  return yes === true ? "OK, Closedhand Code is going ahead." : yes === false ? "OK, Closedhand Code won't." : "Passed on to Closedhand Code.";
}
const answered = (pending, yes) => pass(pending.code, yes, "");

// Whether a message sent right after the news is about that job.
async function aboutIt(userId, entry, message) {
  try {
    const { client, model } = require("./llm").getInternalClient(userId, ctx.activeUserStore);
    const res = await require("./task-model").modelCall(client, { model, max_tokens: 5, effort: "fast",
      system: "You check one thing for a personal assistant. It has just passed on a message from Closedhand Code, the person's coding app, about a job there. Reply yes if what the person wrote back answers that message or says what should be done next in that code. Reply no if it is about something else, or only thanks or acknowledges. Reply with only yes or no.",
      messages: [{ role: "user", content: `The message from Closedhand Code: ${entry.text.slice(0, 1500)}${entry.text.length > 3000 ? `\n[...]\n${entry.text.slice(-1500)}` : entry.text.slice(1500)}\n\nWhat they wrote back: ${message.slice(0, 1500)}` }] }, { purpose: "code_reply", timeoutMs: 8000 });
    return /^\s*yes/i.test((res?.content || []).filter((b) => b.type === "text").map((b) => b.text).join(""));
  } catch (_) { return false; }
}

// A message of theirs, before the chat takes it: null unless it is for a job,
// or the line that says it was passed on. A plain yes or no to a card never
// gets here.
async function takes(userId, message, { about = aboutIt, send = call } = {}) {
  const list = lately(userId);
  if (!list.length) return null;
  const { quoted, rest } = splitReply(message), theirs = rest.trim();
  const { confirmationAnswer, nearlyYes } = require("./confirmation"), plain = confirmationAnswer(theirs);
  if (!theirs || theirs.startsWith("/") || nearlyYes(theirs)) return null;
  const convo = require("./conversation").getConversation(userId);
  let entry;
  if (quoted) entry = list.findLast((e) => require("./open-questions").quotes({ card: e.text }, quoted));
  else {
    // Only as the next thing said: after that the talk is about something else.
    const last = convo.at(-1);
    entry = last?.role === "assistant" ? list.findLast((e) => e.text === last.content) : null;
    const picks = entry && open(entry.news) && Object.values(answersIn(entry.news.fields, theirs) || {}).flat().some((v) => v !== theirs || entry.news.fields.some((f) => f.options.some((o) => o.value === v)));
    if (entry && !picks && !(await about(userId, entry, theirs))) entry = null;
  }
  if (!entry) return null;
  const line = await pass(entry, yesNo(entry.news) && plain ? plain === "yes" : null, theirs, send);
  if (entry.news.id) over(userId, [entry.news.id]);
  convo.push({ role: "user", content: String(message) }, { role: "assistant", content: line });
  require("./storage").saveStore();
  return line;
}

function register(app, deps = {}) {
  const verifyToken = deps.verifyToken || require("./web-chat-ws").verifyToken;
  app.post("/internal/code-told", async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    try {
      if (Array.isArray(req.body?.over)) { over(userId, req.body.over); return res.json({}); }
      res.json({ told: await (deps.tell || tell)(userId, req.body?.news || {}) });
    } catch (e) {
      console.warn("[code-told]", String(e.message).slice(0, 200));
      res.status(503).json({ error: "Not told." });
    }
  });
}

module.exports = { words, tell, over, takes, aboutIt, answered, pass, register, forget: (userId) => said.delete(userId) };
