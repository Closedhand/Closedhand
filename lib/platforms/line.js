// lib/platforms/line.js: LINE, where Closedhand is a LINE Official Account of
// the person's own.
//
// LINE hands what they write to Closedhand's personal URL (webapp/line-door.js
// checks it is LINE), and the bot answers through lib/line-outbox.js, which
// keeps answers free. LINE shows words as they are typed, can't change a
// message once sent, and fetches pictures and videos from an address, so
// those are served from the personal URL under names nobody can guess
// (lib/line-files.js).
const ctx = require("../context");
const { queueUserMessage } = ctx;
const { UserStore, getUserByPlatform } = require("../../user-store");
const { saveStore, swapToCloudStore, cleanupUserContext } = require("../storage");
const { getConversation } = require("../conversation");
const { queuedAsk, ask } = require("../engine");
const { buildFileData, together } = require("../files");
const { transcribeAudio } = require("../voice");
const { handleOnboardingMessage } = require("../onboarding");
const { inTheirLanguage } = require("../in-their-language");
const { splitText } = require("../split-text");
const { peek } = require("../log-text");
const api = require("../line-api");
const said = require("../line-said");
const { create, LONGEST } = require("../line-outbox");

const outbox = create();
outbox.onSent = (chatId, messages) => { for (const m of messages) if (m.id && m.text) said.keep(m.id, { text: m.text }); };

const ALBUM_MS = 2500;
const LABEL = 20; // the most a button under a message holds
const base = () => require("../config").dashboardBase().catch(() => null);

// --- Sending -----------------------------------------------------------------

// Closedhand's own pages open in the phone's browser, where the person is
// signed in, rather than in LINE's own window, where they are not.
function openOutside(text, home) {
  if (!home) return text;
  const at = home.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return text.replace(new RegExp(`${at}(?=[/?#\\s)\\]]|[.,!?;:]?(?:\\s|$))([/?#][^\\s)\\]]*[^\\s)\\].,!?;:])?`, "g"), (whole) => {
    try { const url = new URL(whole); url.searchParams.set("openExternalBrowser", "1"); return url.href; } catch (_) { return whole; }
  });
}

const short = (label) => (label.length > LABEL ? `${label.slice(0, LABEL - 1).trimEnd()}…` : label);
const postback = (label, data, displayText) => ({ type: "postback", label: short(label), data, ...(displayText ? { displayText: displayText.slice(0, 300) } : {}) });
const quick = (actions) => ({ items: actions.map((action) => ({ type: "action", action })) });

// Options too long for the buttons under a message, as a list to tap.
function optionList(title, options) {
  return { type: "flex", altText: title.slice(0, 400) || options.map((o) => o.text).join(" / ").slice(0, 400),
    contents: { type: "bubble", body: { type: "box", layout: "vertical", spacing: "sm", contents: options.map((o) => ({
      type: "box", layout: "vertical", paddingAll: "12px", cornerRadius: "8px", backgroundColor: "#F1F1F1",
      action: postback(o.text, o.data, o.text), contents: [{ type: "text", text: o.text, wrap: true, align: "center", color: "#111111" }] })) } } };
}

// A message's words as LINE takes them: message objects, with what can be
// tapped under the last. choices: options to pick from (lib/choices.js).
// quote: the message of theirs it answers. copy: text a tap copies.
async function shaped(text, { choices = null, quote = null, copy = null, copyLabel = null } = {}) {
  const home = await base();
  const card = require("../draft-review").telegramCard(text);
  const owner = ctx.activeUserId || require("../admin").getAdminUserId();
  const waiting = !card && owner ? require("../open-questions").waitingIn(ctx, owner, text) : null;
  const taps = card ? [] : require("../taps").buttons(text, { choices, waiting }).flat();
  const words = require("../chat-format").formatPlain(openOutside(require("../page-links").absolutePageLinks(await inTheirLanguage(text), home), home)).trim();
  const messages = splitText(words, LONGEST).filter((t) => t.trim()).map((t) => ({ type: "text", text: t }));
  if (!messages.length) return [];
  if (quote) messages[0].quoteToken = quote;
  const actions = [];
  if (copy) actions.push({ type: "clipboard", label: short(await inTheirLanguage(copyLabel || "Copy code")), clipboardText: String(copy) });
  if (card) {
    for (const b of card.buttons.flat()) {
      const label = await inTheirLanguage(b.text);
      actions.push(b.web_app ? { type: "uri", label: short(label), uri: openOutside(b.web_app.url, home) } : postback(label, b.callback_data, label));
    }
  }
  if (taps.length) {
    const named = await Promise.all(taps.map(async (b) => ({ text: choices ? b.text : await inTheirLanguage(b.text), data: b.callback_data })));
    if (named.some((o) => o.text.length > LABEL)) messages.push(optionList(words.split("\n").at(-1), named));
    else actions.push(...named.map((o) => postback(o.text, o.data, o.text)));
  }
  if (actions.length) messages.at(-1).quickReply = quick(actions);
  return messages;
}

async function sendMessage(chatId, text, options = {}) {
  const parts = require("../follow-on").parts(text), out = [];
  for (const [i, part] of parts.entries()) {
    out.push(...await shaped(part, { ...options, quote: i ? null : options.quote, choices: i === parts.length - 1 ? options.choices : null, copy: i === parts.length - 1 ? options.copy : null }));
  }
  if (out.length) await outbox.send(chatId, out, { now: !!options.now });
}

// A turn's reply: its words, each picture before what it shows, and options
// to pick from under the last.
async function sendReply(chatId, reply, { messages = null, choices = null, quote = null } = {}) {
  const list = messages || require("../follow-on").parts(reply).map((text) => ({ text }));
  const out = [];
  for (const [i, m] of list.entries()) {
    if (m.png) {
      try { out.push(await require("../line-files").picture(m.png)); }
      catch (e) {
        console.warn(`[line] picture not sent, its words instead: ${e.message}`);
        const words = require("../answer-pictures").wordsLeft(reply, list, i).map((text) => ({ text }));
        return sendReply(chatId, reply, { messages: words.length ? words : [{ text: reply }], choices, quote });
      }
    }
    if (m.text) out.push(...await shaped(m.text, { quote: out.length ? null : quote, choices: i === list.length - 1 ? choices : null }));
  }
  if (out.length) await outbox.send(chatId, out);
}

// A picture shows and a video plays; LINE takes no other file from a bot, so
// anything else goes as a link that opens it, signed in, in the browser.
async function sendFile(chatId, buffer, filename, mimeType, id) {
  const files = require("../line-files");
  try {
    if (/^image\/(png|jpeg|gif|webp)$/.test(mimeType || "")) return void await outbox.send(chatId, [await files.picture(buffer)]);
    if (require("../playable-video").isPlayable(buffer)) return void await outbox.send(chatId, [await files.video(buffer)]);
  } catch (e) { console.warn(`[line] ${peek(filename)} goes as a link: ${e.message}`); }
  const home = await base();
  if (!id || !home) throw new Error("this file can't be sent on LINE");
  await outbox.send(chatId, [{ type: "text", text: `📎 ${filename}\n${openOutside(`${home}/file/${encodeURIComponent(id)}`, home)}` }]);
}

async function sendPlace(chatId, latitude, longitude, name, address) {
  const title = String(name || address || await inTheirLanguage("Location")).slice(0, 100);
  await outbox.send(chatId, [{ type: "location", title, address: String(address || name || `${latitude}, ${longitude}`).slice(0, 100), latitude: Number(latitude), longitude: Number(longitude) }]);
}

// Asks where they are, with LINE's own button for it (lib/location.js).
async function askWhere(chatId) {
  await outbox.send(chatId, [{ type: "text", text: await inTheirLanguage("📍 I need your location for this. Tap the button below, or tell me the area."),
    quickReply: quick([{ type: "location", label: short(await inTheirLanguage("Share location")) }]) }]);
}

// The card that shows where they left off in another app (lib/one-chat.js).
async function sendCard(chatId, text) {
  await outbox.send(chatId, [{ type: "text", text: require("../chat-format").formatPlain(text) }]);
}

// --- What arrives ------------------------------------------------------------

// LINE sends an event again when it was not sure it arrived.
const _seen = new Set();
function first(id) {
  if (!id) return true;
  if (_seen.has(id)) return false;
  _seen.add(id);
  if (_seen.size > 500) _seen.delete(_seen.values().next().value);
  return true;
}

const MADE = { "image/jpeg": "jpg", "image/png": "png", "image/gif": "gif", "image/webp": "webp", "video/mp4": "mp4", "audio/x-m4a": "m4a", "audio/m4a": "m4a", "audio/mp4": "m4a", "audio/mpeg": "mp3" };
const NAMED = { image: "photo.jpg", video: "video.mp4", audio: "recording.m4a" };
async function fetched(message) {
  const { buffer, type } = await api.content(message.id);
  const ext = MADE[type];
  return buildFileData(buffer, message.fileName || (ext ? `${NAMED[message.type].split(".")[0]}.${ext}` : NAMED[message.type]), type);
}

// Pictures sent together come as an event each, in no set order, saying which
// of how many they are: gathered, and answered as one.
const _albums = new Map();
function gather(event, done) {
  const { id, index, total } = event.message.imageSet, key = `${event.source.userId}:${id}`;
  if (!_albums.has(key)) _albums.set(key, { events: [], timer: null });
  const album = _albums.get(key);
  album.events.push({ event, index });
  clearTimeout(album.timer);
  const close = () => { _albums.delete(key); done(album.events.sort((a, b) => a.index - b.index).map((e) => e.event)); };
  if (album.events.length >= total) close(); else album.timer = setTimeout(close, ALBUM_MS);
}

async function received(event) {
  // "standby": another service answers this chat. Only the person's own chat:
  // in a group, everyone there would read what is theirs.
  if (event.mode === "standby" || event.source?.type !== "user" || !event.source.userId || !first(event.webhookEventId)) return;
  const chatId = event.source.userId;
  if (event.type === "message") console.log(`[line] message received (${event.message?.type})`);
  if (event.type === "message" && event.message?.type === "image" && event.message.imageSet?.total > 1) {
    outbox.heard(chatId, event.replyToken);
    return gather(event, (events) => turn(chatId, events).catch(notHandled));
  }
  if (event.type === "message" || event.type === "postback") {
    outbox.heard(chatId, event.replyToken);
    return turn(chatId, [event]);
  }
}
const notHandled = (e) => console.error("[line] message not handled:", e.message);

// Whoever last wrote while the account is nobody's yet. The setup page shows
// who it was and what they wrote; the person says it is them, and that
// message is answered. A stranger's is let go.
const ASKING_MS = 30 * 60 * 1000;
let _asking = null;
const asking = () => (_asking && Date.now() - _asking.at < ASKING_MS ? { id: _asking.id, name: _asking.name, text: _asking.text ? _asking.text.slice(0, 80) : null } : null);
async function itsMe(id, yes) {
  const one = asking() && _asking.id === id ? _asking : null;
  if (!one) return { status: 409, error: "That was a while ago. Send another message in LINE." };
  _asking = null;
  if (!yes) return { success: true };
  const access = require("../access");
  if (await access.boundSender("line")) return { status: 409, error: "LINE is already connected." };
  const user = await getUserByPlatform("line", id);
  if ((await access.boundSender("line")) !== id) { _asking = one; return { status: 500, error: "Could not save that. Try again." }; }
  await access.spendClaim("line").catch((e) => console.error("[access] the claim was not cleared:", e.message));
  answer(user.id, id, one.events, one.text).catch(notHandled);
  return { success: true };
}

async function turn(chatId, events) {
  const event = events[0], message = event.message || {};
  const text = message.type === "text" ? message.text : null;
  const access = require("../access");
  const verdict = await access.checkSenderAccess("line", chatId, text);
  if (!verdict.allowed) {
    access.sendRefusal("line", chatId, verdict, (words) => sendMessage(chatId, words, { now: true }));
    if (verdict.unclaimed && event.type === "message") {
      const mine = (_asking = { id: chatId, events, text, name: null, at: Date.now() });
      mine.name = await api.call("GET", `/v2/bot/profile/${encodeURIComponent(chatId)}`).then((p) => p.displayName || null, () => null);
    }
    return;
  }
  const user = await getUserByPlatform("line", chatId);
  if (verdict.claim) await access.spendClaim("line").catch((e) => console.error("[access] the claim was not cleared:", e.message));
  if (event.type === "postback") return tapped(user.id, chatId, event);
  return answer(user.id, chatId, events, verdict.claim ? "/start" : text);
}

// A button. What it answers is said as if they had typed it (lib/taps.js).
async function tapped(userId, chatId, event) {
  const data = String(event.postback?.data || "");
  if (data === "line:show") {
    if (!(await outbox.show(chatId))) await sendMessage(chatId, "Nothing is waiting. Everything I had for you is here.");
    return;
  }
  const draft = (data.match(/^draft-send:([0-9a-f-]{36})$/) || [])[1];
  if (draft) {
    const review = require("../draft-review");
    let out;
    try { out = await review.sendAsShown(userId, draft); }
    catch (e) { console.error("[line] draft send:", e.message); out = { state: "failed" }; }
    if (!out.fresh) await sendMessage(chatId, review.notSent(out.state));
    return;
  }
  const m = data.match(/^tap:([\w-]{12}):(\d)$/);
  if (!m) return;
  const taps = require("../taps");
  const picked = taps.tapped(m[1], Number(m[2]), { isOpen: (id) => require("../open-questions").of(ctx, userId).some((o) => o.id === id) });
  if (!picked) return sendMessage(chatId, taps.TOO_LATE);
  return answer(userId, chatId, [{ ...event, message: { type: "text" } }], picked.says);
}

async function answer(userId, chatId, events, text) {
  const event = events[0], message = event.message, over = outbox.working(chatId);
  let tooBig = false;
  if (text && message.id) said.keep(message.id, { text });
  else if (["image", "video", "file"].includes(message.type)) for (const e of events) said.keep(e.message.id, { type: message.type, ...(e.message.fileName ? { fileName: e.message.fileName } : {}) });
  // A sticker has no picture LINE gives out, only what it stands for.
  if (message.type === "sticker") text = `(sent a sticker${message.text || message.keywords?.length ? `: ${message.text || message.keywords.slice(0, 5).join(", ")}` : ""})`;
  // Heard, fetched or looked up as it arrives, so a reply running can take it
  // in (lib/fold-in.js); its own turn uses the same.
  const heard = message.type === "audio" ? api.content(message.id).then(async ({ buffer }) => {
    console.log(`Voice message received (${(buffer.length / 1024).toFixed(1)}KB, LINE)`);
    return transcribeAudio(buffer, { userId });
  }) : null;
  const file = ["image", "video", "file"].includes(message.type)
    ? Promise.all(events.map((e) => fetched(e.message).catch((err) => { console.warn(`[line] file not fetched: ${err.message}`); tooBig = !!err.tooBig; return null; }))).then(together) : null;
  const pin = message.type === "location" && !ctx.pendingLocationRequests?.[userId] ? require("../location").placeOf(message.latitude, message.longitude) : null;
  // The picture or file they reply to comes with their words.
  const replied = message.quotedMessageId ? said.of(message.quotedMessageId) : null;
  const repliedFile = replied?.type ? await fetched({ id: message.quotedMessageId, ...replied }).catch(() => null) : null;
  const withFile = repliedFile && require("../upload-types").acceptChatFile(repliedFile) ? repliedFile : null;
  for (const p of [heard, file, pin]) p?.catch(() => {});

  const sentAt = Number(event.timestamp) || Date.now();
  const about = !text ? {} : withFile ? { file: Promise.resolve(withFile), text, caption: text, shown: { platform: "line", text } } : { text };
  try {
    await queueUserMessage(userId, async () => {
      const userStore = await UserStore.load(userId);
      swapToCloudStore(userStore, userId, chatId);
      ctx.activePlatform = "line";
      require("../workspace-cache").maybeRefreshOnSessionStart(userStore, userId);
      try { await respond(userId, chatId, { message, text, heard, file, pin, sentAt, replied, withFile, tooBig: () => tooBig }); }
      finally { cleanupUserContext(); }
    }, heard ? { platform: "line", chatId, heard } : file ? { platform: "line", chatId, file, caption: null }
      : pin ? { platform: "line", chatId, pin } : message.type === "location" ? { platform: "line", chatId, own: true } : { platform: "line", chatId, ...about });
  } catch (e) {
    console.error("[line] turn failed:", e.message);
  } finally {
    await over().catch((e) => console.error("[line] reply not sent:", e.message));
  }
}

async function respond(userId, chatId, { message, text, heard, file, pin, sentAt, replied, withFile, tooBig }) {
  const introduced = !!ctx.store.facts["_onboarded"];
  const start = /^\/start(\s|$)/.test(text || "");
  if (!introduced && text && (start || !text.startsWith("/"))) {
    const name = await api.call("GET", `/v2/bot/profile/${encodeURIComponent(chatId)}`).then((p) => p.displayName || null, () => null);
    await handleOnboardingMessage(userId, chatId, start ? "/start" : text, { platformName: name, here: "LINE", apps: await require("../one-chat").linkedApps(userId) });
    return;
  }
  if (start) return sendMessage(chatId, require("../onboarding").hereTooLine("LINE"));

  const extras = {};
  const opts = { sentAt,
    onPicture(messages) { extras.messages = messages; },
    onChoices(options) { extras.choices = options; },
  };
  const reply = async (words, fileData = null) => {
    const response = await queuedAsk(userId, words, fileData, chatId, opts);
    // Nothing to say: their location is asked for, a task answers later, or
    // the reply already running took this in.
    if (response) await sendReply(chatId, response, { ...extras, quote: opts.caughtUp ? message.quoteToken : null });
  };

  if (file) {
    const fileData = await file.catch(() => null);
    if (!fileData && tooBig()) return sendMessage(chatId, "LINE won't let me fetch files that big. Send it in the web chat and I can open it.");
    if (!fileData) return sendMessage(chatId, message.type === "image" ? "Couldn't download that image. Try again?" : "Couldn't download that file. Try again?");
    if (ctx.foldedIn) return;
    return reply(null, fileData);
  }
  if (heard) {
    let words;
    try { words = await heard; }
    catch (e) {
      console.error("[line] voice message:", e.message);
      return sendMessage(chatId, `Couldn't transcribe that voice message: ${e.message}`);
    }
    return reply(words);
  }
  if (message.type === "location") {
    const { placeOf, keepPosition, positionShared } = require("../location");
    const place = keepPosition(await (pin || placeOf(message.latitude, message.longitude)));
    if (ctx.foldedIn) return;
    const pending = ctx.pendingLocationRequests[userId];
    delete ctx.pendingLocationRequests[userId];
    // What waited on it is asked again, now it can be answered.
    if (pending) {
      const conversation = getConversation(userId);
      if (conversation.at(-1)?.role === "user") conversation.pop();
      saveStore();
    }
    const response = await ask(userId, pending ? pending.originalMessage : positionShared(place), null, chatId, false, opts);
    if (response) await sendReply(chatId, response, extras);
    return;
  }
  if (!text) return sendMessage(chatId, "I can handle text, pictures, videos, voice messages, files, stickers and locations.");
  const quoted = replied ? replied.text || `(${{ image: "a picture", video: "a video" }[replied.type] || "a file"})` : null;
  return reply(quoted ? `[Replying to: "${quoted.slice(0, 300)}"]\n\n${text}` : text, withFile);
}

// --- Setting up --------------------------------------------------------------

const HOOK = "/line/webhook";

// Checks the two values against LINE, finds the account's name, and has LINE
// pass its messages to the personal URL. Nothing is kept here: the setup page
// keeps them once this says they work (webapp/server.js).
async function connect({ id, secret }) {
  const home = await base();
  if (!home) return { status: 409, error: "LINE reaches Closedhand at your personal URL, so claim that first. It's the step above." };
  const who = { id, secret };
  try {
    const about = await api.info({ who });
    const before = await api.webhook({ who });
    await api.setWebhook(home + HOOK, { who });
    const hook = await api.webhook({ who });
    return { basicId: about.basicId, name: about.displayName, on: hook.active === true, webhook: home + HOOK, moved: before.endpoint !== home + HOOK };
  } catch (e) {
    if (e.refused) return { status: 400, error: "LINE didn't accept those. Copy the channel ID and channel secret again from the Messaging API page." };
    console.error("[line] not connected:", e.message);
    return { status: 502, error: e.status ? `LINE said no: ${e.message.replace(/^LINE: /, "")}` : "Could not reach LINE. Try again in a minute." };
  }
}

// Whether LINE is passing messages on, kept for the setup page and the
// dashboard to say, and the address it passes them to, which follows the
// personal URL when that changes.
const WATCH_MS = 10 * 1000, SETTLED_MS = 30 * 60 * 1000;
let _checked = { key: "",  at: 0, settled: false }, _watching = false;
async function watch() {
  if (_watching) return;
  _watching = true;
  try {
    const { getConf, getConfStrict, setConf } = require("../config");
    let id;
    try { id = await getConfStrict("LINE_CHANNEL_ID"); } catch (_) { return; } // settings unreadable for a moment
    // Disconnected: nothing of the chat is left behind.
    if (!id) { if (_checked.key !== null) { outbox.forget(); said.forget(); _checked = { key: null, at: 0, settled: false }; } return; }
    const home = await base();
    if (!home) return;
    const key = `${id} ${home}`;
    if (_checked.key === key && Date.now() - _checked.at < (_checked.settled ? SETTLED_MS : WATCH_MS)) return;
    let hook = await api.webhook();
    if (hook.endpoint !== home + HOOK) { await api.setWebhook(home + HOOK); hook = await api.webhook(); }
    const on = hook.active === true;
    if ((await getConf("LINE_WEBHOOK_ON")) !== (on ? "1" : "0")) await setConf({ LINE_WEBHOOK_ON: on ? "1" : "0" });
    _checked = { key, at: Date.now(), settled: on };
  } catch (e) {
    _checked = { ..._checked, at: Date.now() };
    if (e.status !== 0) console.warn(`[line] could not check the webhook: ${e.message}`);
  } finally { _watching = false; }
}

function setup(app) {
  const { verifyToken } = require("../web-chat-ws");
  const allowed = (req, res) => !!verifyToken(req.get("x-closedhand-token")) || void res.status(401).json({ error: "Not allowed" });
  // Answered at once, as LINE asks; the work goes on after.
  app.post("/internal/line/events", require("express").json({ limit: "1mb" }), (req, res) => {
    if (!allowed(req, res)) return;
    res.json({ ok: true });
    for (const event of Array.isArray(req.body?.events) ? req.body.events : []) received(event).catch(notHandled);
  });
  app.post("/internal/line/connect", async (req, res) => {
    if (!allowed(req, res)) return;
    const { status = 200, ...out } = await connect({ id: String(req.body?.id || ""), secret: String(req.body?.secret || "") });
    res.status(status).json(out);
  });
  app.get("/internal/line/asking", (req, res) => { if (allowed(req, res)) res.json(asking() || {}); });
  app.post("/internal/line/asking", async (req, res) => {
    if (!allowed(req, res)) return;
    const { status = 200, ...out } = await itsMe(String(req.body?.id || ""), req.body?.yes === true).catch((e) => { notHandled(e); return { status: 500, error: "Could not save that. Try again." }; });
    res.status(status).json(out);
  });
  app.get("/internal/line/month", async (req, res) => {
    if (!allowed(req, res)) return;
    const m = await outbox.month().catch(() => null);
    res.json(!m || m.unknown ? {} : { limit: m.limit, used: m.used });
  });
  app.get("/internal/line/file/:name", (req, res) => { if (allowed(req, res)) require("../line-files").serve(req, res); });
  setInterval(watch, 5000).unref?.();
  require("../line-files").tidy();
}

module.exports = { setup, sendMessage, sendReply, sendFile, sendPlace, sendCard, askWhere, received, outbox, openOutside, shaped, connect, asking, itsMe };
