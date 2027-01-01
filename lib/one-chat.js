// lib/one-chat.js: one conversation, whole wherever it is opened.
//
// Closedhand has one conversation with the person across every app, but each
// app showed only what passed through it: a question asked on WhatsApp was
// missing from the web chat, and an answer read in the web chat was missing
// from WhatsApp, so carrying on in another app meant carrying on half blind.
// What the person sends goes to each place that can show it as it arrives, and
// the reply as it lands (it all went with the reply once, so a question sent
// on WhatsApp was missing from the web chat for as long as answering it took,
// a median of 37 seconds, 2026-12-22):
// - the web chat, Closedhand's own, shows every message from every app, live,
//   with the app it came from, and Closedhand working on it;
// - WhatsApp linked to the person's own account gets the turn in their chat
//   with themselves: their words as theirs, the reply as its replies are,
//   silently (nothing they send themselves buzzes);
// - Telegram and LINE, where Closedhand is a bot, cannot show the person's words as theirs, and
//   copying private chats onto them is not wanted, so when they switch to one
//   mid-topic a short card shows where they left off (both sides, as a
//   quote), and the answer goes as a reply to their new message, so it is
//   plainly answering that.
// Pictures and files Closedhand sent in the turn go with it: a picture made
// in the web chat once reached WhatsApp only as the words "sent as
// ferrari_spider.jpg".
// Status lines ("Thinking…") stay where they went. A message Closedhand
// sends on its own (Pulse, a finished task, a reminder, an answer to a "yes")
// shows in the web chat and in their own WhatsApp chat, whichever it was sent
// to, a reply being written at the time or not.

// The chat apps Closedhand is talked to in, by the names people know them by.
const APP_NAMES = { whatsapp_linked: "WhatsApp", telegram: "Telegram", line: "LINE" };
const NAMES = { web: "the web chat", ...APP_NAMES, site: "closedhand.com" };
const BOT_APPS = new Set(["telegram", "line"]);
const CATCH_UP_WITHIN_MS = 3 * 3600 * 1000;

// What the person wrote, as they wrote it: a reply's quoted message and
// Closedhand's own notes are not their words.
function theirWords(text) {
  return require("./project-rules").splitReply(String(text || "")).rest.replace(/\s+/g, " ").trim();
}

// Where the person left off, when their last message was in another app not
// long ago and they now write in a bot app: their words and the start of the
// answer. Read before the turn adds this message. Null otherwise.
const short = (t) => (t.length > 120 ? t.slice(0, 120).replace(/\s+\S*$/, "") + "…" : t);
const plain = (t) => String(t || "").split(/\n|\[\[next\]\]/)[0].replace(/[*_`#>]/g, "").replace(/\s+/g, " ").trim();
function catchUp(conversation, via, { botName = "Closedhand", now = Date.now() } = {}) {
  if (!BOT_APPS.has(via)) return null;
  const list = conversation || [];
  let i = list.length - 1;
  while (i >= 0 && !(list[i] && list[i].role === "user" && typeof list[i].content === "string")) i--;
  const last = list[i];
  if (!last || !last.via || last.via === via || !NAMES[last.via]) return null;
  if (!last.ts || now - Date.parse(last.ts) > CATCH_UP_WITHIN_MS) return null;
  const you = theirWords(last.content);
  if (!you || /^\[[^\]]*\]$/.test(you)) return null;
  const answer = list.slice(i + 1).find((m) => m && m.role === "assistant" && typeof m.content === "string");
  return { from: NAMES[last.via], you: short(you), them: answer ? short(plain(answer.content)) : "", botName };
}

// The card as Telegram shows a quote.
const esc = (t) => String(t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
function catchUpMessage(card) {
  const lines = [`You: ${card.you}`, card.them && `${card.botName}: ${card.them}`].filter(Boolean);
  return { text: `Earlier, in ${card.from}:\n<blockquote>${lines.map(esc).join("\n")}</blockquote>`, html: true };
}

// Sent before the answer, in the app the person is now in. True when it went.
async function sendCatchUp(via, chatId, card) {
  // Its first line is Closedhand's own; the rest is what was said.
  const [first, ...rest] = catchUpMessage(card).text.split("\n");
  const heading = await require("./in-their-language").inTheirLanguage(first);
  if (via === "line") await require("./platforms/line").sendCard(chatId, [heading, `> You: ${card.you}`, card.them && `> ${card.botName}: ${card.them}`].filter(Boolean).join("\n"));
  else await require("./context").bot.sendMessage(chatId, [heading, ...rest].join("\n"), { parse_mode: "HTML" });
  return true;
}

// Every message the turn added carries the app it came from.
function tag(conversation, before, via) {
  let n = 0;
  for (const m of conversation || []) if (m && typeof m === "object" && !before.has(m) && !m.via) { m.via = via; n++; }
  return n;
}

// The pictures and files Closedhand sends during a turn (messaging.js), kept
// for the turn they belong to: { said, files }.
const turnFiles = new Map();
function noteFile(userId, said, file) {
  const turn = turnFiles.get(userId);
  if (turn && turn.said === said) turn.files.push(file);
  else turnFiles.set(userId, { said, files: [file] });
}

// What a picture sent this turn was seen to show, once looked at after it
// was sent (lib/image-generation.js madeChecked sends first).
function noteShows(userId, id, shows) {
  const turn = turnFiles.get(userId);
  const file = turn && turn.files.find((f) => f.id === id);
  if (file && shows) file.shows = String(shows).slice(0, 800);
}

// What the turn looked up that is drawn with its answer (lib/visuals.js),
// kept on it with its files once the answer shows what it speaks of.
function noteVisual(userId, said, visual) {
  let turn = turnFiles.get(userId);
  if (!turn || turn.said !== said) turnFiles.set(userId, (turn = { said, files: [] }));
  turn.visuals = [...(turn.visuals || []), visual].slice(-12);
}

// An event the turn put in the calendar (lib/native-cards.js).
function noteEvent(userId, said, event) {
  let turn = turnFiles.get(userId);
  if (!turn || turn.said !== said) turnFiles.set(userId, (turn = { said, files: [] }));
  turn.events = [...(turn.events || []), event].slice(-3);
}
// What follows the answer as a chat app's own kind of message: the events the
// turn made, and the person whose number the answer gives.
async function cardsOf(userId, said, reply) {
  const turn = turnFiles.get(userId);
  const events = turn && turn.said === said ? turn.events || [] : [];
  const { contactIn } = require("./native-cards");
  const contact = /\d[\d ()-]{7,}\d/.test(String(reply || "")) ? contactIn(reply, await require("./people").load(userId)) : null;
  return contact ? [...events, contact] : events;
}

// The turn's files on its answer in the conversation ({ id, name, mime, size }
// each, and for a picture Closedhand made what it was made from and what it
// showed), so looking back shows them, as they showed when they came. Before
// after(), which takes them. True when the answer changed.
function keepFiles(userId, said, conversation, before) {
  const turn = turnFiles.get(userId);
  if (!turn || turn.said !== said) return false;
  const entry = (f) => ({ id: f.id, name: f.filename, mime: f.mimeType, size: f.buffer.length, ...(f.madeFrom ? { made_from: f.madeFrom } : {}), ...(f.shows ? { shows: f.shows } : {}) });
  const kept = turn.files.filter((f) => f.id && !f.held).map(entry);
  // A picture made but held back (it missed what was asked, or came out
  // malformed) is kept apart from what was sent, never shown or passed to
  // the other apps, so "let me see it" later can send it by its id: it was
  // only in the turn's tool result, gone by then, and the next turn went
  // looking for it on the sandbox computer.
  // Deleted a day later, unseen (lib/file-expiry.js).
  const until = Date.now() + require("./file-expiry").WORKING_COPY_MS;
  const held = turn.files.filter((f) => f.id && f.held).map((f) => ({ ...entry(f), until }));
  const answer = [...(conversation || [])].reverse().find((m) => m && !before.has(m) && m.role === "assistant" && typeof m.content === "string");
  const visuals = answer ? require("./visuals").shown(turn.visuals, answer.content) : [];
  if ((!kept.length && !held.length && !visuals.length) || !answer) return false;
  if (kept.length) answer.files = [...(answer.files || []), ...kept];
  if (visuals.length) answer.visuals = visuals;
  if (held.length) answer.held = [...(answer.held || []), ...held];
  return true;
}

// What the turn looked up that its answer speaks of, before after() takes it.
function visualsOf(userId, said, reply) {
  const turn = turnFiles.get(userId);
  return turn && turn.said === said ? require("./visuals").shown(turn.visuals, reply) : [];
}

// What a file sent with no words is said to be.
function fileWords(f) {
  if (!f) return "";
  return `(${f.isImage || /^image\//.test(f.mimeType || f.mediaType || "") ? "a photo" : "a file"})`;
}

// A message of the person's, to the other places as it arrives, before it
// waits for its turn (lib/context.js queueUserMessage): their words, a voice
// note's once heard, a file's caption once it is fetched. Kept until its turn
// is over (over), so a web chat opened meanwhile shows it too (goingNow).
// Its turn's after() then passes on only the reply. Returns its record, or
// null for what is not shown: a command, a pasted key, an answer to a
// question of Closedhand's own (/clear, sending a bug report).
const going = new Map(); // userId -> [arrival]
const COMMAND = /^\s*(\/|voice\s+replies?\s+(on|off)\s*$)/i;
function keptBack(userId, words) {
  return COMMAND.test(words) || require("./clear-command").isClear(words) || require("./fold-in").goesStraight(userId, words)
    || require("./clear-command").answersClearQuestion(userId, words) || require("./key-catch").holdsKey(userId, words);
}
function arrived(userId, { platform, via = platform, text, heard, file, caption, pin, id = null, project = null, tab = null } = {}) {
  if (!userId || !NAMES[via]) return null;
  const a = { id: id || require("node:crypto").randomUUID(), via, project, words: "", whatsapp: null, answered: false, over: false };
  const show = (said) => {
    const words = require("./project-rules").splitReply(String(said || "")).rest.trim();
    if (!words || a.over || keptBack(userId, said) || keptBack(userId, words)) return;
    a.words = words;
    going.set(userId, [...(going.get(userId) || []), a]);
    try { require("./web-chat-ws").sendToUser(userId, arrivalMessage(a), { except: tab }); } catch (_) { /* no web chat open */ }
    if (via !== "whatsapp_linked") a.whatsapp = saidToWhatsApp(userId, words).catch((e) => { console.warn(`[one-chat] WhatsApp not told yet: ${e.message}`); return false; });
  };
  const later = heard ? Promise.resolve(heard)
    : pin ? Promise.resolve(pin).then((place) => place && `(a location${place.name ? `: ${place.name}` : ""})`)
    : file ? Promise.resolve(file).then((f) => f && (caption || fileWords(f))) : null;
  if (later) later.then(show).catch(() => { /* not made out: its own turn says so */ });
  else show(text);
  return a;
}
const arrivalMessage = (a) => ({ type: "elsewhere", id: a.id, messages: [{ role: "user", content: a.words, via: a.via }], project: a.project ? { id: a.project } : null });
async function saidToWhatsApp(userId, words) {
  const wa = require("./platforms/whatsapp-linked");
  return wa.selfChat(userId) ? !!(await wa.mirrorPersonToSelf(words)) : false;
}
// Its turn is over, whichever way it ended: joined to the reply running,
// answered, or failed. unanswered: nothing was passed on, so an open web chat
// looks in the conversation for what it may have missed.
function over(userId, a) {
  if (!a || a.over) return;
  a.over = true;
  if (!a.words) return;
  const left = (going.get(userId) || []).filter((x) => x !== a);
  if (left.length) going.set(userId, left); else going.delete(userId);
  try { require("./web-chat-ws").sendToUser(userId, { type: "elsewhere_over", id: a.id, ...(a.answered || a.via === "web" ? {} : { unanswered: true }) }); } catch (_) { /* no web chat open */ }
}
// For a web chat that has just connected: what is still being answered, and
// whether a reply for another app is being worked on now.
function goingNow(userId) {
  const list = going.get(userId) || [];
  const ownTurn = !working.has(userId) && list.find((a) => a.via === "web" && require("./context").currentAsk?.[userId]);
  return [...list.map((a) => ({ ...arrivalMessage(a), again: true })),
    ...(working.has(userId) ? [{ type: "typing", project: null, via: working.get(userId), again: true }] : ownTurn ? [{ type: "typing", project: ownTurn.project || null, again: true }] : [])];
}

// A turn from another app, seen in the web chat as a turn of its own is: that
// it is being worked on, its steps, and the words as they are written. The
// app's own hooks run as before. Null for a web chat turn, which shows itself.
const working = new Map(); // userId -> the app whose turn is running
function inWebToo(userId, via, opts) {
  if (via === "web" || opts.elsewhere === false) return null;
  const send = (data) => { try { require("./web-chat-ws").sendToUser(userId, { ...data, project: null, via }); } catch (_) { /* no web chat open */ } };
  const { StatusFeed, createWebRenderer } = require("./status-feed");
  const feed = new StatusFeed(createWebRenderer(userId, (_, data) => send(data)));
  let writing = false;
  return {
    start() { working.set(userId, via); send({ type: "typing" }); },
    done() { working.delete(userId); send({ type: "working_over" }); },
    hooks: {
      // Its own copy: the feed writes on the event it is given.
      onStatusEvent(event) { feed.emit({ ...event }); opts.onStatusEvent?.(event); },
      ...(typeof opts.onStreamToken === "function" ? {
        onStreamToken(token) {
          if (!writing) { writing = true; send({ type: "stream_start" }); }
          send({ type: "stream_token", content: token });
          opts.onStreamToken(token);
        },
        onStreamReset() {
          if (writing) { writing = false; send({ type: "stream_reset" }); }
          opts.onStreamReset?.();
        },
      } : {}),
    },
  };
}

// The turn, to the apps that did not see it, its words only where they did not
// go as they arrived (arrived). pictured: the reply as a chat app
// is sent it with its picture (lib/answer-pictures.js), when the turn drew one.
async function after({ userId, via, said, reply, pictured = null, fileData = null, project = null }) {
  const turn = turnFiles.get(userId);
  turnFiles.delete(userId);
  const files = turn && turn.said === said ? turn.files.filter((f) => !f.held) : [];
  const words = theirWords(said) || fileWords(fileData);
  const answer = typeof reply === "string" ? reply.trim() : "";
  const arrival = words ? require("./context").arrival : null;
  if (arrival) arrival.answered = true;
  if (!words && !answer && !files.length) return;
  const visuals = turn && turn.said === said ? require("./visuals").shown(turn.visuals, answer) : [];
  if (via !== "web") toWeb(userId, [words && { role: "user", content: words, via }, answer && { role: "assistant", content: answer, via, ...(visuals.length ? { visuals } : {}) }].filter(Boolean), project, files, { ends: true, ...(arrival?.words ? { id: arrival.id } : {}) });
  if (via !== "whatsapp_linked") await toWhatsApp(userId, { said: arrival && await arrival.whatsapp ? "" : words, reply: answer, files, visuals, pictured }).catch((e) => console.warn(`[one-chat] WhatsApp not updated: ${e.message}`));
}

// Open web chat tabs, live; their history reads the same conversation.
const MAX_WEB_FILE = 8 * 1024 * 1024;
function toWeb(userId, messages, project = null, files = [], more = {}) {
  try {
    const web = require("./web-chat-ws");
    if (!web.hasWebChatConnection(userId)) return;
    if (messages.length) web.sendToUser(userId, { type: "elsewhere", messages, project: project ? { id: project.id || null, emoji: project.emoji || null } : null, ...more });
    for (const f of files) if (f.buffer.length <= MAX_WEB_FILE) web.sendToUser(userId, { type: "file", filename: f.filename, mediaType: f.mimeType, size: f.buffer.length, base64: f.buffer.toString("base64"), ...(f.id ? { id: f.id } : {}) });
  } catch (_) { /* no web chat open */ }
}

// The person's own chat with themselves, when WhatsApp is linked to their account.
async function toWhatsApp(userId, { said, reply, files = [], visuals = [], pictured = null }) {
  const wa = require("./platforms/whatsapp-linked");
  const self = wa.selfChat(userId);
  if (!self) return;
  if (said) await wa.mirrorPersonToSelf(said);
  if (reply) {
    const drawn = pictured ? { text: reply, messages: pictured } : await require("./answer-pictures").forText(reply, "whatsapp_linked", visuals).catch(() => ({ text: reply, messages: null }));
    await wa.sendLinkedReply(self, drawn.text, drawn.messages);
  }
  for (const f of files) await wa.sendLinkedDocument(self, f.buffer, f.filename, f.mimeType, /^image\/(png|jpeg|gif|webp)$/.test(f.mimeType || ""));
}

// A message Closedhand sent on its own: the web chat shows what a chat app
// was sent, and their own WhatsApp chat what the web chat was sent. Only one
// way once, so a task finished in the web chat never reached WhatsApp, where
// they had asked for it and been told it was under way.
function sentElsewhere(userId, via, text) {
  const said = String(text || "").trim();
  if (!userId || !said) return;
  if (via === "web") toWhatsApp(userId, { reply: said }).catch((e) => console.warn(`[one-chat] WhatsApp not updated: ${e.message}`));
  else toWeb(userId, [{ role: "assistant", content: said, via }]);
}
// And a file it sent on its own (messaging.js), the same way.
function fileElsewhere(userId, via, file) {
  if (!userId || !file || !Buffer.isBuffer(file.buffer)) return;
  if (via === "web") toWhatsApp(userId, { files: [file] }).catch((e) => console.warn(`[one-chat] WhatsApp not updated: ${e.message}`));
  else toWeb(userId, [], null, [file]);
}

// The turn being written. Its own sends go to the other apps with it when it
// ends (after); anything else goes as it is sent. Told apart by the turn
// itself, not by whether one is running: a task that finished while they
// were mid-conversation once reached only the app it was sent to.
const { AsyncLocalStorage } = require("node:async_hooks");
const turnScope = new AsyncLocalStorage();
const running = new Map(); // userId -> the turn running now
function asTurn(userId, fn, live = null) {
  const turn = {};
  running.set(userId, turn);
  live?.start();
  return turnScope.run(turn, fn).finally(() => { if (running.get(userId) === turn) running.delete(userId); live?.done(); });
}
// Something sent while a turn runs that is a message of its own, not part of
// its reply (a payment request, lib/crypto-checkout.js): it goes everywhere at once.
const apart = (fn) => turnScope.exit(fn);
function turnsOwn(userId) {
  const turn = turnScope.getStore();
  return !!turn && running.get(userId) === turn;
}

// The model's copy of the conversation: each reply that sent files says so,
// with each file's id and, for a picture Closedhand made, what it was made
// from and what it showed, so the same person or thing can be shown again
// (repeated word for word, or given as a picture to work from). Without this
// the next turn knew nothing of a picture it had sent, and "her again" drew a
// stranger. The conversation keeps the reply as it was written.
function filesForModel(list, now = Date.now()) {
  const each = (files) => files.map((f) => `${f.id}${f.made_from ? `, made from "${f.made_from}"` : ""}${f.shows ? `, which shows: ${f.shows}` : ""}`).join("; ");
  return (list || []).map((m) => {
    if (!m || m.role !== "assistant" || typeof m.content !== "string") return m;
    const sent = Array.isArray(m.files) && m.files.length ? `\n\n[Sent with this reply: ${each(m.files)}]` : "";
    const kept = (Array.isArray(m.held) ? m.held : []).filter((f) => !(f.until && f.until < now));
    const gone = (Array.isArray(m.held) ? m.held : []).filter((f) => f.until && f.until < now);
    const held = (kept.length ? `\n\n[Made but held back, not sent: ${each(kept).replace(/[.\s]+$/, "")}. If they ask to see it, send it with send_file and this id.]` : "")
      // Measured on the uncensored LLM, six runs each: "say it's gone" alone
      // was looked for anyway (6 of 6 listed the attachments); saying it no
      // longer exists, so don't look for it, was said gone 6 of 6.
      + (gone.length ? `\n\n[Held back, never sent, then deleted after a day: ${gone.length > 1 ? "those pictures no longer exist, so don't look for them" : "that picture no longer exists, so don't look for it"}. If they ask to see it, say it's gone and offer to make it again from ${gone.map((f) => f.made_from ? `"${f.made_from}"` : "what they asked for").join(" and ")}.]` : "");
    return sent || held ? { ...m, content: m.content + sent + held } : m;
  });
}

// The chat apps linked to the person's Closedhand, by the names people know
// them by.
const APPS = Object.keys(APP_NAMES);
async function linkedApps(userId) {
  const { data } = await require("./db").supabase.from("chat_links").select("platform").eq("user_id", userId)
    .in("platform", APPS);
  const have = new Set((data || []).map((r) => r.platform));
  return APPS.filter((p) => have.has(p)).map((p) => NAMES[p]);
}

module.exports = { linkedApps, filesForModel, arrived, over, goingNow, inWebToo, after, tag, catchUp, catchUpMessage, sendCatchUp, sentElsewhere, fileElsewhere, asTurn, apart, turnsOwn, noteFile, noteShows, noteVisual, visualsOf, noteEvent, cardsOf, keepFiles, theirWords, NAMES, APP_NAMES, BOT_APPS };
