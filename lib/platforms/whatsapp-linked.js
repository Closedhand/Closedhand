// lib/platforms/whatsapp-linked.js — WhatsApp as a linked device (self-host only).
//
// Speaks the multi-device web protocol via Baileys, appearing as another
// device on the USER'S OWN WhatsApp. No Business API, so none of its
// restrictions, and none of its sanction: this violates WhatsApp's terms and
// any ban lands on the user's personal number. The setup card says so before
// the QR is ever shown, and the cloud edition never loads this file.
//
// SAFETY DEFAULT, hard-coded: Closedhand SPEAKS only in the user's own
// self-chat ("Message Yourself"). Every other conversation is ingested for
// recall, files included (lib/whatsapp-files.js), and never answered: that
// would be the assistant talking to the user's contacts as the user. The one
// way to write in another chat is whatsapp_send (lib/whatsapp-send.js), held
// for the user's yes like an email.
//
// Enable flow: the webapp writes a connections row (service
// "whatsapp_linked"); this module watches for it, starts a socket, and posts
// the pairing QR back onto the row's metadata for the setup page to render.
// Session credentials live under STORAGE_DIR (a compose volume), so pairing
// survives restarts.

const path = require("path");
const fs = require("fs");
const ctx = require("../context");
const { queueUserMessage } = ctx;
const { UserStore, supabase } = require("../../user-store");
const { saveStore, swapToCloudStore, cleanupUserContext } = require("../storage");
const { queuedAsk } = require("../engine");
const { getActivityDescription } = require("../status-feed");
const { appInFront } = require("../computer-lines");
const { getConversation } = require("../conversation");
const { handleOnboardingMessage } = require("../onboarding");
const { transcribeAudio } = require("../voice");
const { buildFileData } = require("../files");
const { fileBugReport } = require("../bug-reports");
const { peek } = require("../log-text");

const SESSION_DIR = path.join(process.env.STORAGE_DIR || path.resolve(__dirname, "../../storage"), "wa-linked-session");
const WATCH_INTERVAL_MS = 5000;
const PIN_CHECK_MS = 5 * 60 * 1000;
let _pinCheckedAt = 0;
// Photos sent as an album arrive one message each; hold them briefly so the
// set is one turn, the same as the Business API handler does.
const IMAGE_DEBOUNCE_MS = 3000;
// Something WhatsApp sends alongside an album that is not itself a message we
// can read waits this long before earning a "here is what I can handle".
const UNSUPPORTED_GRACE_MS = 4000;

let _sock = null;
let _ownerUserId = null;
let _selfJid = null;
// WhatsApp also addresses the user's own chat by a "linked id" (…@lid) that
// says nothing about the phone number. A self-chat message can arrive under
// either id, so both count as self; sends always go to the phone-number id.
let _selfLid = null;
let _starting = false;
let _open = false; // between the socket's open and close; before open, a send fails partway

// --- Still hearing WhatsApp ---------------------------------------------------
// A connection can stay open, answering keep-alives and sending, while nothing
// more comes in: on 4 Dec no message, receipt or notice arrived for 48 minutes
// (the person's own messages included) until a restart brought them all in.
// So whatever comes in is timed, and an open connection that has heard
// nothing for an hour, or nothing in the quarter hour before and three
// minutes after Closedhand wrote in the self-chat (whose phone answers with a
// receipt), is closed; the watcher opens it again and the held messages
// arrive. At most once in half an hour.
const QUIET_MS = 60 * 60 * 1000;
const BEFORE_WRITING_MS = 15 * 60 * 1000;
const ANSWER_MS = 3 * 60 * 1000;
const REOPEN_GAP_MS = 30 * 60 * 1000;
let _heardAt = 0, _reopenedAt = 0;
const heard = () => { _heardAt = Date.now(); };
// The connection the computer slept with looks open when it wakes and may be
// gone: an answer sent on it was refused and never tried again (2026-12-29).
// So what goes out by itself waits until WhatsApp is heard from, or opens
// again. Nothing from it in 45 s, and it is taken as not connected.
const AFTER_WAKE_MS = 45 * 1000;
let _unsure = false;
const sure = () => { _unsure = false; };
async function settled() {
  for (const until = Date.now() + AFTER_WAKE_MS; _unsure && _open && Date.now() < until;) await new Promise((r) => setTimeout(r, 500));
  if (_unsure) throw notConnected();
}
// Refused on a connection that had closed, nothing of that message left: it is
// said so (notSent), and whoever sent it may send it again.
function sayingUnsent(send) {
  return async (...args) => {
    try { return await send(...args); }
    catch (e) {
      const error = e instanceof Error ? e : new Error("Connection Closed");
      if (/^Connection (Closed|was lost)$/.test(error.message)) error.notSent = true;
      throw error;
    }
  };
}
function deaf({ open, heardAt, since, reopenedAt, now }) {
  return !!open && heardAt <= since && now - reopenedAt >= REOPEN_GAP_MS;
}
function reopenIfDeaf(since, why) {
  const now = Date.now();
  if (!_sock || !deaf({ open: _open, heardAt: _heardAt, since, reopenedAt: _reopenedAt, now })) return;
  _reopenedAt = now;
  console.log(`[wa-linked] nothing has come in ${why}; opening the connection again`);
  try { _sock.end(new Error("nothing coming in")); } catch (_) {}
}
function afterWriting() {
  const at = Date.now();
  setTimeout(() => reopenIfDeaf(at - BEFORE_WRITING_MS, "since Closedhand wrote"), ANSWER_MS).unref?.();
}
let _watchTimer = null;
const _sentIds = new Set(); // our own sends, so self-chat echoes are not re-processed
// Messages already answered, by id, kept with the connection so a reconnect
// or restart cannot answer one twice. A message sent while the machine was
// asleep arrives on reconnect as a replay, not a live notification; it used to
// be filed for recall and never answered.
const _handled = new Set();
const HANDLED_KEEP = 300;
// What was said while Closedhand was away comes back as replays, in batches,
// once it is back. Once all of it has come (WhatsApp's end-of-backlog
// marker), what the person said that nothing answered is listed in one
// message, numbered, each with when it was sent, and they say which to pick
// back up: what was asked days ago may no longer be wanted. Answered one by
// one as each came, a backlog of hours was a stream of replies, and brought
// back a whole conversation held with another Closedhand on the same
// WhatsApp, each message answered as new (2026-12-10).
const _awaySaid = new Map(); // id -> { msg, text, kind, sentAt }
// Every live message waits behind the backlog, so a catch-up that stops
// before its end holds them all back while the connection looks fine: the
// library once asked for one batch and never the next, and nothing came in
// for 45 minutes (2026-12-10). One that has heard nothing for two minutes
// without reaching its end is opened again.
const CATCH_UP_QUIET_MS = 2 * 60 * 1000;
let _catchingUp = false; // from a connection's start to WhatsApp's end-of-backlog marker
// The marker often comes before the connection counts as open, and the last
// of the backlog just after the marker. So what came is picked up a moment
// after the last of it, once the marker is in and there is a connection to
// answer on. Read as "open, then backlog, then marker", every connection
// looked stuck in its catch-up and was opened again each half hour, and a
// message sent meanwhile was never answered (2026-12-25).
const AWAY_SETTLE_MS = 2000;
let _canAnswer = false, _awayTimer = null;
function pickUpAway() {
  clearTimeout(_awayTimer);
  if (_catchingUp || !_canAnswer || !_awaySaid.size) return;
  _awayTimer = setTimeout(() => {
    if (_catchingUp || !_canAnswer) return;
    answerAway().catch((e) => console.log(`[wa-linked] what was said while away not answered: ${e.message}`));
  }, AWAY_SETTLE_MS);
}
async function rememberHandled(id) {
  _handled.add(id);
  const list = Array.from(_handled).slice(-HANDLED_KEEP);
  _handled.clear(); for (const x of list) _handled.add(x);
  await updateConnMeta({ handled: list });
}
// What was sent, by id. A phone that could not read a message asks the sender
// for it again; without this the request cannot be answered and the phone
// shows "Waiting for this message" for good.
let _outbox = new Map();

// The signal library prints whole session records, private keys included,
// through console.info when it rotates a session. Those two lines are the
// only thing it says that way; they must not land in the log.
const _info = console.info;
console.info = function (first, ...rest) {
  if (typeof first === "string" && /^(Closing session|Removing old closed session)/.test(first)) return;
  return _info.call(console, first, ...rest);
};
let _historyIngested = 0;
let _imageBatch = null;    // { images: [{buffer, mimeType}], keys: [], caption, timer }
let _lastRealMsgAt = 0;
let _welcoming = false;

function bareJid(jid) {
  return String(jid || "").replace(/:\d+(?=@)/, "");
}

// What each chat is called (lib/whatsapp-names.js), for every message stored.
const { rememberName, learnContact } = require("../whatsapp-names");
const _chatNames = {};
const _groupTried = new Set();

// Names learned as Closedhand runs are kept with the chat's stored messages
// (migration 077): WhatsApp sends most of them once, when it is linked, and
// often after the messages they name were stored, so memory alone lost them
// at the first restart. Saved a few seconds after a burst, in one call.
const _unsaved = {};
let _saveTimer = null;
function keepNames(jids) {
  for (const jid of jids || []) if (_chatNames[jid]) _unsaved[jid] = _chatNames[jid];
  if (_saveTimer || !Object.keys(_unsaved).length) return;
  _saveTimer = setTimeout(saveNames, 5000);
  if (_saveTimer.unref) _saveTimer.unref();
}
async function saveNames() {
  _saveTimer = null;
  const known = { ..._unsaved };
  for (const jid of Object.keys(known)) delete _unsaved[jid];
  if (!_ownerUserId || !Object.keys(known).length) return;
  const { error } = await supabase.rpc("name_whatsapp_chats", { match_user_id: _ownerUserId, known }).catch((e) => ({ error: e }));
  if (!error) return;
  console.warn(`[wa-linked] chat names not kept: ${error.message}`);
  for (const [jid, name] of Object.entries(known)) if (!_unsaved[jid]) _unsaved[jid] = name;
}

// Who each id belongs to, for one person however many ids and names they
// have (lib/people.js): WhatsApp's own pairing of a private id with a number,
// the name the person saved them under and the name they give themselves.
// Never a group, never the person themselves.
const people = require("../people");
function notePeople(contact) {
  const c = contact || {};
  const ids = [...new Set([c.id, c.lid, c.jid, c.phoneNumber].filter(Boolean).map((j) => String(j).includes("@") ? bareJid(j) : `${String(j).replace(/\D/g, "")}@s.whatsapp.net`))]
    .filter((j) => !j.endsWith("@g.us") && !isSelfJid(j));
  if (!ids.length || !_ownerUserId) return;
  const handles = ids.map(people.wa);
  people.note(_ownerUserId, {
    links: handles.slice(1).map((h) => [handles[0], h, "whatsapp"]),
    names: handles.flatMap((h) => [c.name && [h, c.name, "saved"], (c.notify || c.verifiedName) && [h, c.notify || c.verifiedName, "own"]].filter(Boolean)),
  });
}

function isSelfJid(jid) {
  return !!jid && !!_selfJid && (jid === _selfJid || (!!_selfLid && jid === _selfLid));
}

// The self-chat under one name, whichever id it arrived with, so recall does
// not file the same conversation under two chats.
function selfNorm(jid) {
  return isSelfJid(jid) ? _selfJid : jid;
}

async function updateConnMeta(patch) {
  if (!_ownerUserId) return;
  try {
    const { data } = await supabase.from("connections").select("metadata")
      .eq("user_id", _ownerUserId).eq("service", "whatsapp_linked").single();
    if (!data) return;
    await supabase.from("connections")
      .update({ metadata: { ...(data.metadata || {}), ...patch }, updated_at: new Date().toISOString() })
      .eq("user_id", _ownerUserId).eq("service", "whatsapp_linked");
  } catch (_) { /* metadata is display state; the socket is the truth */ }
}

const { unwrap, quoteOf, quotedFile, sentWith, replyLine, reactionLine } = require("../whatsapp-quote");

// The kinds of message a person sends. Anything else in the self-chat is
// WhatsApp's own housekeeping (key shares, sync notices, receipts) and is
// not something to answer, let alone with a capability list.
const USER_CONTENT = ["conversation", "extendedTextMessage", "imageMessage", "audioMessage", "documentMessage",
  "videoMessage", "ptvMessage", "stickerMessage", "contactMessage", "contactsArrayMessage", "locationMessage", "liveLocationMessage", "pollCreationMessage"];

// A forwarded message carries WhatsApp's own flag on the inner content. It
// matters more here than anywhere: in the self-chat everything is "from
// me", so a forward from someone else reads as the user's own words, and a
// line like "let me know what you think tomorrow" inside it was once taken
// as an instruction to Closedhand. The marker below says what it is.
const { tagForwarded, whoWrote } = require("../forwarded");
function isForwarded(msg) {
  const m = unwrap(msg.message);
  for (const k of Object.keys(m || {})) {
    const ci = m[k] && typeof m[k] === "object" ? m[k].contextInfo : null;
    if (ci && (ci.isForwarded === true || Number(ci.forwardingScore) > 0)) return true;
  }
  return false;
}
function withForwardTag(text, msg) {
  if (!isForwarded(msg)) return text;
  return tagForwarded(text, _wrote.get(msg));
}
// Who wrote each forward, found before it is read. One at a time, so
// messages passed on together keep their order.
const _wrote = new WeakMap();
let _looking = Promise.resolve();
function findWriter(msg) {
  if (!isForwarded(msg)) return null;
  return (_looking = _looking.then(async () => {
    const by = await whoWrote(_ownerUserId, extractText(msg), { supabase, isSelf: isSelfJid });
    if (by) _wrote.set(msg, by);
  }).catch((e) => console.warn(`[wa-linked] who wrote a forward not found: ${e.message}`)));
}

// A business's message (a sign-in code, a booking) comes as a template or
// with buttons; its words were dropped, so a code sent to WhatsApp could not
// be read (2026-12-09).
// A file as sent, whichever way: a document, a video from the gallery, or a
// round video message. A video has no name of its own.
function fileOf(m) {
  const video = m?.videoMessage || m?.ptvMessage;
  if (video) return { mimetype: video.mimetype || "video/mp4", caption: video.caption || "", fileName: `video.${extFromMime(video.mimetype || "video/mp4")}` };
  return m?.documentMessage || {};
}
// Contacts shared in the chat, in words, to be read like anything typed.
function sharedContacts(m) {
  const cards = m.contactMessage ? [m.contactMessage] : m.contactsArrayMessage?.contacts;
  return cards ? require("../native-cards").contactWords(cards.map((c) => ({ name: c.displayName, vcard: c.vcard }))) || "" : "";
}
function extractText(msg) {
  const m = unwrap(msg.message);
  return m.conversation
    || m.extendedTextMessage?.text
    || m.imageMessage?.caption
    || m.videoMessage?.caption
    || m.documentMessage?.caption
    || m.templateMessage?.hydratedTemplate?.hydratedContentText
    || m.templateMessage?.hydratedFourRowTemplate?.hydratedContentText
    || m.templateMessage?.interactiveMessageTemplate?.body?.text
    || m.interactiveMessage?.body?.text
    || m.buttonsMessage?.contentText
    || "";
}


// The kinds of message read as nothing, said once each (WhatsApp's own
// housekeeping aside).
const HOUSEKEEPING = new Set(["messageContextInfo", "senderKeyDistributionMessage", "protocolMessage", "reactionMessage", "pollUpdateMessage", "keepInChatMessage", "encReactionMessage"]);
const _unreadKinds = new Set();
function unreadKind(m) {
  const kind = Object.keys(m || {}).filter((k) => !HOUSEKEEPING.has(k) && m[k] != null).sort().join("+");
  if (!kind || _unreadKinds.has(kind)) return;
  _unreadKinds.add(kind);
  console.log(`[wa-linked] a message with nothing readable in it: ${kind}`);
}

// Every readable message, any chat, is cached raw and keyword-searchable the
// moment it lands. Meaning search is NOT done here and not done per message:
// wa-digest.js writes one summary and one embedding per chat per day, once
// the day is complete. Per-message embedding was removed deliberately; a
// ten-word message has no standalone meaning and each one cost a model call.
// Reading is not speaking; the speak gate below stays self-chat only.
async function ingestMessages(userId, entries, chatNames = _chatNames) {
  const items = [];
  const files = require("../whatsapp-files");
  for (const msg of entries) {
    const caption = extractText(msg);
    const inner = unwrap(msg.message);
    const file = files.fileOf(inner);
    const album = msg.message?.messageContextInfo?.messageAssociation?.parentMessageKey?.id || null;
    const said = [file ? `[file: ${file.name}]` : "", caption || ""].filter(Boolean).join(" ");
    if (!said || !msg.key?.id) continue;
    const jid = selfNorm(bareJid(msg.key.remoteJid));
    if (!jid || jid.endsWith("@status") || jid === "status@broadcast") continue;
    // A reply keeps the message it answers, named the way that chat's
    // messages are, so "yes of course" is read later as the answer it was.
    // In a chat of two, whoever isn't the person is the chat itself.
    const quote = quoteOf(inner, _sentIds);
    const by = quote && !quote.who && quote.from ? bareJid(quote.from) : null;
    const writer = !quote ? null : quote.who || (!by ? null : isSelfJid(by) ? "me"
      : chatNames[jid.endsWith("@g.us") ? by : jid] || chatNames[by] || by.split("@")[0]);
    const text = quote ? `${replyLine(quote, writer)}\n${said}` : said;
    const ts = Number(msg.messageTimestamp || 0) * 1000 || Date.now();
    // The name a person gives themselves, or a business's verified name.
    const given = msg.pushName || msg.verifiedBizName;
    const sender = msg.key.fromMe ? "me" : (given || bareJid(msg.key.participant || jid).split("@")[0]);
    if (!msg.key.fromMe && !jid.endsWith("@g.us")) rememberName(chatNames, jid, given, { weak: true });
    if (!msg.key.fromMe) {
      const who = jid.endsWith("@g.us") ? msg.key.participant : msg.key.remoteJid;
      const alt = jid.endsWith("@g.us") ? msg.key.participantAlt : msg.key.remoteJidAlt;
      if (who) notePeople({ id: who, jid: alt, notify: given });
    }
    items.push({
      external_id: `wa-${msg.key.id}`,
      id: `wa-${msg.key.id}`,
      chat: jid,
      chat_name: chatNames[jid] || jid.split("@")[0],
      sender,
      ...(!msg.key.fromMe && jid.endsWith("@g.us") ? { writer: idsOf(msg.key) } : {}),
      text,
      date: new Date(ts).toISOString(),
      ...(file ? { file: { name: file.name, kind: file.kind, mime: file.mime, size: file.size } } : {}),
      // Pictures sent together, by the message that groups them.
      ...(file && album ? { album } : {}),
    });
    if (file) await files.keep(userId, msg, inner, file).catch((e) => console.warn(`[wa-linked] file not kept: ${e.message}`));
  }
  if (!items.length) return 0;

  const { upsertCacheItems } = require("../services/data-sync");
  await upsertCacheItems(userId, "whatsapp", "message", items);
  return items.length;
}

// A reaction in any chat but the person's own with Closedhand, kept as a
// message from whoever reacted, naming the message it is on: one per person
// per message, so a changed or taken-back reaction replaces the last.
async function keepReaction(userId, msg, reaction, chatNames = _chatNames) {
  const target = reaction?.key?.id;
  const jid = selfNorm(bareJid(msg?.key?.remoteJid));
  if (!userId || !target || !jid || jid.endsWith("@status") || jid === "status@broadcast") return 0;
  const { data: row, error } = await supabase.from("data_cache").select("data")
    .eq("user_id", userId).eq("source", "whatsapp").eq("external_id", `wa-${target}`).maybeSingle();
  if (error) throw new Error(error.message);
  const on = row?.data || null;
  const words = on ? String(on.text || "").replace(/^\[replying to [\s\S]*?"\]\n/, "") : "";
  const writer = on ? on.sender : reaction.key.fromMe ? "me" : null;
  const given = msg.pushName || msg.verifiedBizName;
  const sender = msg.key.fromMe ? "me" : (given || bareJid(msg.key.participant || jid).split("@")[0]);
  const by = msg.key.fromMe ? "me" : bareJid(msg.key.participant || msg.key.remoteJid);
  const ts = Number(msg.messageTimestamp || 0) * 1000 || Date.now();
  const item = { external_id: `wa-reaction-${target}-${by}`, id: `wa-reaction-${target}-${by}`, chat: jid, chat_name: chatNames[jid] || jid.split("@")[0],
    sender, text: reactionLine(reaction.text || "", writer, words), date: new Date(ts).toISOString(), reaction: { emoji: reaction.text || "", on: `wa-${target}` } };
  await require("../services/data-sync").upsertCacheItems(userId, "whatsapp", "message", [item]);
  return 1;
}

// Whoever a message, or a change to one, came from in a group: every id
// WhatsApp gave for them (their number, their private id).
function idsOf(key) {
  return [...new Set([key?.participant, key?.participantAlt].filter(Boolean).map(bareJid))];
}

// The same person or chat under any of its ids, a private id looked up as the
// number it stands for.
async function sameId(a, b) {
  const lids = _sock?.signalRepository?.lidMapping;
  const all = async (ids) => {
    const out = new Set(ids.filter(Boolean).map((id) => selfNorm(bareJid(id))));
    for (const id of [...out]) {
      if (!id.endsWith("@lid") || !lids?.getPNForLID) continue;
      const number = await lids.getPNForLID(id).catch(() => null);
      if (number) out.add(selfNorm(bareJid(number)));
    }
    return out;
  };
  const [x, y] = [await all(a), await all(b)];
  return [...x].some((id) => y.has(id));
}

// Whether a change may alter a stored message. It names the message only by
// its id, which everyone in the chat can see, and WhatsApp's library does not
// check who sent it: so the chat and the writer must match, or anyone could
// put words in someone else's mouth. A group's admin may delete for everyone.
async function mayChange(was, key, revoked) {
  if (!(await sameId([was.chat], [key.remoteJid, key.remoteJidAlt]))) return false;
  const group = String(was.chat || "").endsWith("@g.us");
  const mine = was.sender === "me";
  if (mine || key.fromMe) { if (mine && key.fromMe) return true; }
  else if (!group) return true;
  else if (was.writer?.length && (await sameId(was.writer, idsOf(key)))) return true;
  if (!group || !revoked) return false;
  const people = (await _sock?.groupMetadata?.(bareJid(key.remoteJid)))?.participants || [];
  const by = key.fromMe ? [_selfJid, _selfLid] : idsOf(key);
  for (const p of people) if (p.admin && (await sameId([p.id, p.lid, p.phoneNumber], by))) return true;
  return false;
}

// A message edited, or deleted for everyone, after it was stored: the stored
// copy follows it. WhatsApp says so in messages.update, naming the message,
// not as a message of its own, so both went unread: an edit kept the words
// first sent ("COA" in what had been changed to "COE"), and a message its
// sender deleted for everyone could still be found and quoted.
async function changeStored(userId, key, update) {
  if (!userId || !key?.id || !update) return false;
  const edited = update.message?.editedMessage?.message || null;
  const revoked = update.message === null && Number(update.messageStubType) === require("@whiskeysockets/baileys").WAMessageStubType.REVOKE;
  if (!edited && !revoked) {
    // A change of a shape this does not know: its outline, never its words.
    if (update.message !== undefined) throw new Error(`unknown change (${Object.keys(update).join(",")}; ${Object.keys(update.message || {}).join(",")})`);
    return false;
  }
  const { data: row, error } = await supabase.from("data_cache").select("data")
    .eq("user_id", userId).eq("source", "whatsapp").eq("external_id", `wa-${key.id}`).maybeSingle();
  if (error) throw new Error(error.message);
  // Never stored (it came before linking): an edit is kept as it reads now.
  if (!row?.data) {
    if (revoked) throw new Error("deleted message was never stored");
    if (!(await ingestMessages(userId, [{ key, message: edited, messageTimestamp: update.messageTimestamp }]))) throw new Error("edit has no text");
    return true;
  }
  const was = row.data;
  if (!(await mayChange(was, key, revoked))) throw new Error("not from whoever wrote it");
  let next;
  if (revoked) {
    const { file, file_texts, ...rest } = was;
    next = { ...rest, text: "[deleted for everyone]", deleted: true };
  } else {
    const now = extractText({ message: edited });
    if (!now) throw new Error(`edit has no text (${Object.keys(edited).join(",")})`);
    const reply = String(was.text || "").match(/^\[replying to [\s\S]*?"\]\n/)?.[0] || "";
    next = { ...was, text: reply + (was.file ? `[file: ${was.file.name}] ` : "") + now, edited: true };
  }
  const { upsertCacheItems } = require("../services/data-sync");
  await upsertCacheItems(userId, "whatsapp", "message", [next]);
  return true;
}

// Read on the person's phone: WhatsApp tells their other devices which
// messages they have read, as receipts (messages.update with a read status
// in a chat with one person, message-receipt.update in a group). Kept on the
// stored message (read_at), so whatever is told about it says they have
// seen it: a photo in a family group, opened on the phone, was told to them
// as news forty minutes later (2026-12-20). Only others' messages: a read
// status on one of theirs means the other person read it.
const READ_STATUS = 4; // proto.WebMessageInfo.Status.READ
async function keepRead(userId, ids, at = new Date()) {
  const want = [...new Set((ids || []).filter((id) => typeof id === "string" && id))].map((id) => `wa-${id}`);
  if (!userId || !want.length) return 0;
  const { data: rows, error } = await supabase.from("data_cache").select("data")
    .eq("user_id", userId).eq("source", "whatsapp").in("external_id", want);
  if (error) throw new Error(error.message);
  const fresh = (rows || []).map((r) => r.data).filter((d) => d && d.sender !== "me" && !d.read_at);
  if (!fresh.length) return 0;
  await require("../services/data-sync").upsertCacheItems(userId, "whatsapp", "message", fresh.map((d) => ({ ...d, read_at: new Date(at).toISOString() })));
  return fresh.length;
}

// The secret each new message carries, kept in memory only and only while
// WhatsApp lets the message be edited (15 minutes; a little longer here):
// an edit made in WhatsApp's own app is sealed with it (followSecretEdit).
const _secrets = new Map();
const SECRET_KEEP_MS = 20 * 60 * 1000;
function keepSecret(id, secret, sentAt) {
  if (!id || !secret?.length || !(Date.now() - sentAt <= SECRET_KEEP_MS)) return;
  for (const [k, v] of _secrets) { if (Date.now() - v.at <= SECRET_KEEP_MS) break; _secrets.delete(k); }
  _secrets.set(id, { secret: Buffer.from(secret), at: Date.now() });
}

// A message sent from the person's phone reaches Closedhand wrapped for their
// other devices, its secret on the wrapper, and the library keeps only what is
// inside: the secret is copied inside as each message is opened, so an edit
// made to it later can be opened too.
function secretInside(decrypt) {
  return async (...args) => {
    const plain = await decrypt(...args);
    try {
      const { proto, unpadRandomMax16 } = require("@whiskeysockets/baileys");
      const outer = proto.Message.decode(unpadRandomMax16(plain));
      const secret = outer.messageContextInfo?.messageSecret;
      const inner = outer.deviceSentMessage?.message;
      if (!secret?.length || !inner || inner.messageContextInfo?.messageSecret?.length) return plain;
      inner.messageContextInfo = { ...inner.messageContextInfo, messageSecret: secret };
      return Buffer.concat([proto.Message.encode(outer).finish(), Buffer.from([1])]); // padded, as the library expects
    } catch (_) { return plain; }
  };
}

// Opens such an edit and has the stored copy follow it, as changeStored does
// for the edits the library reads itself. Edits to events and polls are not
// messages kept, and Closedhand's own messages are left alone.
async function followSecretEdit(msg, sealed) {
  const target = sealed.targetMessageKey;
  const { proto } = require("@whiskeysockets/baileys");
  if (!target?.id || _sentIds.has(target.id) || sealed.secretEncType !== proto.Message.SecretEncryptedMessage.SecretEncType.MESSAGE_EDIT) return;
  try {
    const kept = _secrets.get(target.id);
    if (!kept) throw new Error("edit of a message whose secret was not kept (sent over 20 minutes ago, or before Closedhand last started)");
    const k = msg.key;
    const names = (k.fromMe ? [_sock?.user?.id, _sock?.user?.lid] : [k.participant, k.participantAlt, k.remoteJid, k.remoteJidAlt, target.participant, target.remoteJid])
      .filter(Boolean).map(bareJid);
    const opened = require("../whatsapp-secret-edit").openEditByAnyName({ secret: kept.secret, id: target.id, names, payload: sealed.encPayload, iv: sealed.encIv });
    if (!opened) throw new Error("edit could not be opened with its message's secret");
    const inner = unwrap(proto.Message.decode(opened));
    const update = { message: { editedMessage: { message: inner.protocolMessage?.editedMessage || inner } }, messageTimestamp: msg.messageTimestamp };
    if (await changeStored(_ownerUserId, { ...k, id: target.id }, update)) console.log("[wa-linked] stored message edited");
  } catch (e) { console.log(`[wa-linked] change not stored: ${e.message}`); }
}

// Chats stored under a private id, paired with their numbers as WhatsApp
// knows them, so a person's messages from before and after their move are one
// person's (lib/people.js).
async function pairStoredIds(sock) {
  const lids = sock?.signalRepository?.lidMapping;
  if (!lids || !_ownerUserId) return;
  const { data } = await supabase.from("data_cache").select("chat:data->>chat").eq("user_id", _ownerUserId).eq("source", "whatsapp").ilike("data->>chat", "%@lid").limit(20000);
  const stored = [...new Set((data || []).map((r) => r.chat).filter(Boolean))];
  for (let i = 0; i < stored.length; i += 100) {
    for (const m of (await lids.getPNsForLIDs(stored.slice(i, i + 100))) || []) if (m && m.lid && m.pn) notePeople({ id: m.lid, phoneNumber: m.pn });
  }
}

// --- The conversation, in the self-chat --------------------------------------
// A read receipt, a thinking mark on the message while Closedhand works, one
// message that follows the turn and becomes the reply (atWork), a tick on the
// message it answered, and the commands every chat has.

function chatJid(key) {
  return bareJid(key?.remoteJid) || _selfJid;
}

function react(key, emoji) {
  if (!_sock || !key) return Promise.resolve();
  return _sock.sendMessage(chatJid(key), { react: { text: emoji, key } })
    .then((out) => { if (out?.key?.id) _sentIds.add(out.key.id); })
    .catch(() => {});
}

function markRead(key) {
  if (!_sock || !key) return Promise.resolve();
  return _sock.readMessages([key]).catch(() => {});
}

function presence(state) {
  if (!_sock || !_selfJid) return Promise.resolve();
  return _sock.sendPresenceUpdate(state, _selfJid).catch(() => {});
}

// A file WhatsApp no longer keeps is asked of the person's phone once
// (lib/whatsapp-files.js fetchFile). What the phone sends back arrives as a
// change to its message (messages.update), which is not one to store: its id
// is set aside a while, as the change can come after the wait is over.
const _resending = new Set();
async function downloadMedia(msg) {
  const { downloadMediaMessage } = require("@whiskeysockets/baileys");
  const sock = _sock;
  const resend = sock?.updateMediaMessage ? (m) => {
    const id = m.key?.id;
    _resending.add(id);
    const t = setTimeout(() => _resending.delete(id), 10 * 60 * 1000);
    if (t.unref) t.unref();
    return sock.updateMediaMessage(m);
  } : null;
  return require("../whatsapp-files").fetchFile(msg, { download: (m) => downloadMediaMessage(m, "buffer", {}), resend });
}

const { extFromMime } = require("../whatsapp-files");

// Runs a turn inside a fresh context bubble on the user's queue; every path
// below that talks to the model goes through here.
function inSelfChatTurn(fn, options = {}) {
  const userId = _ownerUserId;
  return queueUserMessage(userId, async () => {
    let loaded = false;
    try {
      const userStore = await UserStore.load(userId);
      swapToCloudStore(userStore, userId, _selfJid);
      ctx.activePlatform = "whatsapp_linked";
      try { require("../workspace-cache").maybeRefreshOnSessionStart(userStore, userId); } catch (_) {}
      loaded = true;
      await fn(userId);
    } finally {
      if (loaded) cleanupUserContext();
    }
  }, options);
}

function sayInSelfChat(text) {
  return sendLinkedMessage(_selfJid, text).catch(() => {});
}

// A tick on a draft's card once the draft is sent, whichever way it went
// (lib/draft-review.js settleCards). After a 👍 it takes the 👍's place, since
// both are this account's and a message holds one reaction from each.
function tickCard(messageId) {
  return react({ remoteJid: _selfJid, fromMe: true, id: messageId }, "\u2705");
}
// 👍 on a draft's card (lib/draft-review.js): the draft goes as the card
// showed it, once, and the chat hears it went. Anything else is said in the chat.
async function sendFromCard(key) {
  try {
    const review = require("../draft-review");
    const id = await review.byMessage(_ownerUserId, key?.id);
    if (!id) return false;
    const out = await review.sendAsShown(_ownerUserId, id);
    if (!out.fresh) await sayInSelfChat(review.notSent(out.state));
    return true;
  } catch (e) {
    console.error("[wa-linked] draft send:", e.message);
    await sayInSelfChat(require("../draft-review").notSent("failed"));
    return true;
  }
}
// A card waiting for a yes (lib/confirm-card.js), as it goes in this chat:
// its ask says a 👍 answers it, and the message carrying it is kept on what
// waits, so a 👍 on that message, and on no older card, says yes. Not for a
// payment or for trusting a site from now on: those take the word itself.
// Every card's message, kept across restarts, so a 👍 on one that no longer
// waits (answered, or dropped when Closedhand restarted) hears so. Waiting
// cards live in memory, and a 👍 on one from before an update was met with
// nothing at all (2026-12-11).
const ASKED_FILE = path.join(process.env.STORAGE_DIR || path.resolve(__dirname, "../../storage"), "wa-linked-cards.json");
const _askedOn = new Set((() => { try { return JSON.parse(fs.readFileSync(ASKED_FILE, "utf8")); } catch { return []; } })());
function keepAsked(id) {
  _askedOn.add(id);
  while (_askedOn.size > 200) _askedOn.delete(_askedOn.values().next().value);
  try { fs.writeFileSync(ASKED_FILE, JSON.stringify([..._askedOn]), { mode: 0o600 }); }
  catch (e) { console.error("[wa-linked] a card's message was not kept:", e.message); }
}
function askShown(message) {
  const { waitingIn, ASK_YES } = require("../open-questions");
  const waiting = waitingIn(ctx, _ownerUserId, message);
  return { message: waiting ? String(message).replace(ASK_YES, 'React 👍 or reply "yes" to $1, or "no" to $2.') : message, waiting };
}
function noteAsked(waiting, sentId) {
  if (!waiting || !sentId) return;
  waiting.cardRef = sentId;
  keepAsked(sentId);
}
// 👍 on a card waiting for a yes answers yes, as a reply to that card saying
// it would: with several questions waiting, it is that card's yes
// (lib/confirmation.js routeAnswer). The thinking mark and then
// the tick take the 👍's place. True when the 👍 was on a card.
async function yesFromCard(key) {
  if (!key?.id) return false;
  const card = require("../open-questions").of(ctx, _ownerUserId).find((q) => q.cardRef === key.id);
  if (card) {
    // A reply to that card, as a swipe-reply would be (lib/whatsapp-quote.js).
    await answerAs(key, taps.asReply(card.card || card.asked?.text));
    return true;
  }
  if (_askedOn.has(key.id)) { await sayInSelfChat(taps.TOO_LATE); return true; }
  return false;
}
// A message that ended on one clear offer (lib/taps.js), kept as it goes, so a
// 👍 on it says yes to that offer, once.
function noteOffer(message, sentId) {
  const offer = sentId && taps.offerIn(message);
  if (offer) taps.keep(sentId, { offer });
}
async function yesFromOffer(key) {
  const tap = key?.id && taps.get(key.id);
  if (!tap?.offer) return false;
  taps.drop(key.id);
  if (!taps.live(tap)) await sayInSelfChat(taps.TOO_LATE);
  else await answerAs(key, taps.asReply(tap.offer));
  return true;
}

// Options a reply marked to pick from (lib/choices.js), as a poll in their own
// chat, headed by the question the reply ended on: a tap answers as typing the
// option would. WhatsApp sends each vote sealed with the poll's secret, which
// Closedhand makes, so it is kept to read them (lib/taps.js, across restarts);
// the first vote on a poll is its answer.
const { inTheirLanguage } = require("../in-their-language");
const taps = require("../taps");
async function sendPoll(question, options) {
  const asked = question || await inTheirLanguage("Tap one");
  const secret = require("crypto").randomBytes(32);
  const id = remember(await _sock.sendMessage(_selfJid, { poll: { name: `\u270A ${asked}`, values: options, selectableCount: 1, messageSecret: secret } }));
  if (id) taps.keep(id, { options, secret: secret.toString("base64") });
  return id;
}
async function voteFrom(update) {
  const pollKey = update?.pollCreationMessageKey;
  const poll = pollKey?.id && taps.get(pollKey.id);
  if (!poll?.secret || !update.vote) return;
  const b = require("@whiskeysockets/baileys");
  // Poll and vote are both this account's, named by its number or its LID.
  const us = [...new Set([_selfJid, _selfLid].filter(Boolean).map((j) => b.jidNormalizedUser(j)))];
  let vote = null;
  for (const pollCreatorJid of us) {
    for (const voterJid of us) {
      try { vote = b.decryptPollVote(update.vote, { pollEncKey: Buffer.from(poll.secret, "base64"), pollCreatorJid, pollMsgId: pollKey.id, voterJid }); break; } catch (_) { /* the other name */ }
    }
    if (vote) break;
  }
  if (!vote) { console.warn("[wa-linked] a vote could not be read"); return; }
  const option = require("../choices").chosen(poll.options, vote.selectedOptions);
  if (!option) return; // a vote taken back
  taps.drop(pollKey.id);
  await answerAs({ remoteJid: _selfJid, fromMe: true, id: pollKey.id }, option);
}

// A tap that answers as typing its words would (a 👍 on a card, a vote on a
// poll): a turn of the chat's own, as a typed message's is (inSelfChatTurn).
// Run outside it, a vote once read no settings and answered "Choose a chat
// model in Settings.", and was taken for a web chat turn, so its words came
// back into the chat as if typed.
function answerAs(key, text) {
  return inSelfChatTurn(async (userId) => {
    if (ctx.foldedIn || (ctx.quickSaid && !ctx.quickAlsoWork)) { await queuedAsk(userId, text, null, _selfJid, {}); return; }
    const work = atWork(key);
    try {
      await work.reply(await queuedAsk(userId, text, null, _selfJid, work.opts));
    } catch (err) {
      console.error("[wa-linked] answer by tap:", err.message);
      await work.failed("Something went wrong processing that. Try again?");
    }
  }, { text, platform: "whatsapp_linked", chatId: _selfJid, ref: key });
}

// A draft's card, as it goes: its message is noted, so a 👍 on it finds the draft.
function noteCard(text, sentId) {
  if (!sentId || !/\/draft\/[0-9a-f-]{36}/i.test(String(text || ""))) return;
  require("../draft-review").noteMessage(_ownerUserId, text, sentId).catch(() => {});
}

// The turn running now, so a message sent meanwhile can move its live message
// below itself (live-message moveDown): the reply it becomes then comes after
// what it answers.
let _working = null;

// Every message still saying what Closedhand is doing, a turn's and a
// background task's (lib/task-line.js): whatever else lands in the chat goes
// above them, so what is still coming is always last. Two map pins once sat
// under a turn's message with nothing below them, read as the whole answer.
const _lines = new Set();
function liveLine({ onSent = null } = {}) {
  const line = require("../live-message").create({
    send: (text) => sendLinkedMessage(_selfJid, text),
    edit: (sentId, text) => editLinkedMessage(sentId, text),
    remove: (sentId) => removeLinkedMessage(sentId),
    onSent,
  });
  const finish = line.finish;
  line.finish = (text) => { _lines.delete(line); return finish(text); };
  _lines.add(line);
  return line;
}
async function linesBelow() {
  for (const line of [..._lines]) await line.moveDown().catch(() => {});
}

// A turn shown as it happens, so the wait never looks stuck: a thinking mark
// on the person's message, and one message that follows the turn
// (lib/live-message.js): what Closedhand is doing, then the reply's words as
// they are written, and at the end the reply itself in that same bubble, with
// a tick on what it answers. keys: the message, or messages, being answered.
function atWork(keys, sentAt) {
  keys = [].concat(keys).filter(Boolean);
  const startedAt = Date.now();
  const mark = (emoji) => { for (const k of keys) react(k, emoji); };
  const live = liveLine();
  let front = ""; // the app on their computer the last step was in
  // The thinking mark once the wait is long enough to notice, as the live
  // message's "Thinking…" (lib/live-message.js): a quick reply just arrives.
  let ended = false;
  const thinking = setTimeout(() => { if (!ended) mark("🤔"); }, require("../live-message").THINK_AFTER_MS);
  const end = () => { ended = true; clearTimeout(thinking); };
  presence("composing");
  const work = {
    live,
    opts: {
      ...(sentAt ? { sentAt } : {}),
      // The messages this turn answers, follow-ups it takes in included:
      // a task it hands over to marks them answered when it is done.
      refs: keys,
      onStatusEvent(event) {
        // A follow-up taken in: marked as being worked on now, and answered
        // with this turn's reply.
        if (event.toolName === "taken_in" && Array.isArray(event.refs)) {
          for (const ref of event.refs) { if (!keys.includes(ref)) keys.push(ref); react(ref, "👀"); }
        }
        if (event.type === "tool_start") {
          live.step(event.description || getActivityDescription(event.toolName, event.input, front) || "Working on it");
          front = appInFront(event.toolName, event.input, front);
        }
        // Answered already (a no's line): no thinking mark or "Thinking…".
        if (event.type === "quiet") { end(); live.quiet(); }
      },
      onStreamToken(text) { live.words(text); },
      onStreamReset() { live.reset(); },
      // Options to pick from, which follow the reply as a poll (sendPoll).
      onChoices(options) { work.choices = options; },
      // The answer with its picture (lib/answer-pictures.js), and what goes
      // after it as a message of WhatsApp's own kind (lib/native-cards.js).
      onPicture(messages) { work.pictured = messages; },
      onCards(cards) { work.cards = cards; },
      // Handed to a background task, the turn gives it this message to carry
      // on in (lib/task-line.js), so one message works from their question to
      // the answer; the turn's end leaves it be.
      handOnLine() { if (work.handedOn) return null; work.handedOn = true; return live; },
    },
    // The reply: its first part takes the live message's place, the rest
    // follow as messages of their own. spoken: the person sent a voice note,
    // and is answered with one where they asked for that.
    // A background task's line still going moves below the reply once it is out.
    async reply(response, how) { try { return await replied(response, how); } finally { if (response) await linesBelow(); } },
    // The turn failed: the mark comes off, and the message says so.
    async failed(words) {
      if (_working === work) _working = null;
      end();
      await presence("paused");
      mark("");
      if (!(await finishLive(words))) await sayInSelfChat(words);
      await linesBelow();
    },
  };
  // The live message is the turn's to finish unless it went to a task.
  const finishLive = (text) => (work.handedOn ? Promise.resolve(false) : live.finish(text));
  async function replied(response, { spoken = false } = {}) {
    if (_working === work) _working = null;
    end();
    await presence("paused");
    // Answered, or handed to a background task that is still on it: the
    // tick comes when that task's answer does (markAnswered).
    mark(require("../engine").handedOverSince(_ownerUserId, startedAt) ? "👀" : "✅");
    if (!response) { await finishLive(null); return; }
    if (spoken && voiceReplies(response) === "on") { await finishLive(null); await replyWithVoiceOrText(response); await sendCards(work.cards); return polled(null); }
    const messages = work.pictured || require("../follow-on").parts(response).map((text) => ({ text }));
    // Options to pick from: the question the reply ends on heads the poll
    // in its place, said in words again if the poll cannot go.
    const last = messages[messages.length - 1];
    const asked = work.choices && last.text ? require("../choices").lastQuestion(last.text) : null;
    if (asked) last.text = asked.text;
    // Words already showing become the answer, its picture following right
    // under them: taken away to go as the picture's caption, they would leave
    // "You deleted this message" above every picture.
    if (await finishLive(messages[0].text || null)) {
      if (messages[0].png) messages[0] = { png: messages[0].png, text: "", said: messages[0].text };
      else messages.shift();
      if (messages.length && !messages[0].png) await new Promise((resolve) => setTimeout(resolve, require("../follow-on").GAP_MS));
    }
    if (messages.length) await sendLinkedReply(_selfJid, response, messages).catch((e) => console.error("[wa-linked] send failed:", e.message));
    await sendCards(work.cards);
    await polled(asked && asked.question);
    if (spoken) await offerVoiceReplies(response);
  }
  // The poll for options the reply marked, after it (sendPoll).
  async function polled(question) {
    if (!work.choices) return;
    await new Promise((resolve) => setTimeout(resolve, require("../follow-on").GAP_MS));
    try { await sendPoll(question, work.choices); }
    catch (err) {
      console.error("[wa-linked] poll not sent:", err.message);
      if (question) await sayInSelfChat(question);
    }
  }
  _working = work;
  return work;
}

// A quick answer sent while a turn is still working (lib/quick-answer.js):
// below everything, its message marked (answered, or still being worked on
// when it also asks for something), and the live message moved under it so
// the reply still comes last.
async function sayAside(text, ref = null, alsoWork = false) {
  await sayInSelfChat(text);
  if (ref && ref.id) react(ref, alsoWork ? "👀" : "✅");
  await linesBelow();
}

// The messages a background task answered: marked answered once its answer
// has been sent (lib/task-delivery.js).
function markAnswered(refs) {
  for (const ref of [].concat(refs || [])) if (ref && ref.id) react(ref, "✅");
}

// Whether a reply to a voice note goes as one: "on" when the person asked for
// that and it can be spoken, "ask" when they have never been offered it.
function voiceReplies(response) {
  const pref = ctx.store.facts["_voice_reply_pref"];
  const ready = require("../services/tts").isTtsAvailable() && response.length < 4000;
  return pref === "on" && ready ? "on" : !pref && ready ? "ask" : "off";
}
async function offerVoiceReplies(response) {
  if (voiceReplies(response) !== "ask") return;
  ctx.store.facts["_voice_reply_pref"] = "asked";
  saveStore();
  await sayInSelfChat("I can reply to voice messages with voice messages too. Say \"voice replies on\" to try it, or \"voice replies off\" to keep text only.");
}

async function replyWithVoiceOrText(response) {
  if (voiceReplies(response) === "on") {
    try {
      // The connected voice when one is on, else the built-in one.
      const voice = await require("../voice-connections").speak(response);
      if (!voice) throw new Error("no voice available");
      await sendLinkedVoice(_selfJid, voice.buffer, voice.mimeType);
      return;
    } catch (e) {
      console.error("[wa-linked] voice reply failed, sending text:", e.message);
    }
  }
  await sayInSelfChat(response);
  await offerVoiceReplies(response);
}

function bufferImage(buffer, mimeType, caption, key) {
  if (!_imageBatch) _imageBatch = { images: [], keys: [], caption: null, timer: null };
  _imageBatch.images.push({ buffer, mimeType });
  _imageBatch.keys.push(key);
  if (caption) _imageBatch.caption = caption;
  if (_imageBatch.timer) clearTimeout(_imageBatch.timer);
  _imageBatch.timer = setTimeout(() => {
    const batch = _imageBatch;
    _imageBatch = null;
    if (!batch || !batch.images.length) return;
    // Set out as they are gathered, so a reply running can take them in as
    // it does words (lib/fold-in.js); their own turn uses the same.
    const pictures = (async () => {
      if (batch.images.length === 1) {
        const img = batch.images[0];
        return buildFileData(img.buffer, `image.${extFromMime(img.mimeType)}`, img.mimeType);
      }
      const ext = extFromMime(batch.images[0].mimeType);
      return {
        isMultiImage: true,
        images: batch.images.map((img) => ({ base64: img.buffer.toString("base64"), mediaType: img.mimeType || "image/jpeg" })),
        ext, isImage: true, fileName: `images_${batch.images.length}.${ext}`,
      };
    })();
    pictures.catch(() => {});
    inSelfChatTurn(async (userId) => {
      let work = null;
      try {
        const fileData = await pictures;
        // Taken into the reply running when they came, which answered them.
        if (ctx.foldedIn) { console.log("[wa-linked] pictures taken into the reply already running"); return; }
        work = atWork(batch.keys);
        await work.reply(await queuedAsk(userId, batch.caption, fileData, _selfJid, work.opts));
      } catch (e) {
        console.error("[wa-linked] image batch failed:", e.message);
        if (work) await work.failed("Couldn't process those images. Try again?");
        else { for (const k of batch.keys) react(k, ""); await sayInSelfChat("Couldn't process those images. Try again?"); }
      }
    }, { platform: "whatsapp_linked", chatId: _selfJid, ref: batch.keys, file: pictures, caption: batch.caption }).catch(() => {});
  }, IMAGE_DEBOUNCE_MS);
}

async function openConversationIfNew() {
  if (_welcoming) return;
  _welcoming = true;
  try {
    await inSelfChatTurn(async (userId) => {
      const { data: row, error } = await supabase.from("connections").select("metadata")
        .eq("user_id", userId).eq("service", "whatsapp_linked").single();
      if (error) throw new Error(error.message);
      if (!row?.metadata?.linked || row.metadata.welcome?.sentAt) return;
      // Linked before setup is finished: say so once, and keep the welcome
      // (and the pinned dashboard link) for when there is a whole Closedhand
      // to welcome them to, personal URL included.
      if (String(await require("../config").getConf("SETUP_FINISHED")) !== "1") {
        if (row.metadata.holdNote?.sentAt) return;
        const hold = row.metadata.holdNote || { id: require("crypto").randomBytes(16).toString("hex").toUpperCase(),
          text: "WhatsApp is linked. Finish setting up Closedhand, then I’ll say hello properly here." };
        await updateConnMeta({ holdNote: hold });
        await sendLinkedMessage(_selfJid, hold.text, hold.id);
        await updateConnMeta({ holdNote: { ...hold, sentAt: new Date().toISOString() } });
        return;
      }
      // Someone new: Closedhand opens with names, the way meeting someone
      // starts, and the rest of introductions runs as they reply.
      const settings = ctx.activeUserStore?.profile?.settings || {};
      // Linked while setting up, WhatsApp leaves the first question to setup's
      // hello, and what is said there shows here as it goes (lib/one-chat.js):
      // the question went here while setup's box said "Say hello back", and the
      // hello typed there was taken for a name (2026-12-09). Said here first,
      // the introductions start here (handleOnboardingMessage, like any message).
      // Linked after setup's required steps but before its hello is the same:
      // the hello still asks the first question, and WhatsApp opened its own
      // as well (2026-12-09). Kept on the connection, so it is known once the
      // introductions are done.
      let fromSetup = !!(row.metadata.holdNote || row.metadata.inSetup);
      if (!fromSetup && !ctx.store.facts["_onboarded"] && !settings.onboarding_step
        && String(await require("../config").getConf("SETUP_GREETED")) !== "1") {
        await updateConnMeta({ inSetup: true });
        fromSetup = true;
      }
      if (fromSetup && !settings.onboarding_step && !ctx.store.facts["_onboarded"]) return;
      if (!ctx.store.facts["_onboarded"] && settings.onboarding_step !== "done") {
        if (!settings.onboarding_step) await handleOnboardingMessage(userId, _selfJid, null, { platformName: ownName(), here: "WhatsApp", apps: await require("../one-chat").linkedApps(userId) });
        // Setup shows the very words sent, so it stores the opening question.
        const opened = getConversation(userId).filter((m) => m.role === "assistant").at(-1)?.content || null;
        await updateConnMeta({ welcome: { text: opened, sentAt: new Date().toISOString() } });
        console.log("[wa-linked] introductions opened");
        return;
      }
      // Introduced while it was linked, it has seen them already.
      if (fromSetup) {
        await updateConnMeta({ welcome: { text: null, sentAt: new Date().toISOString() } });
        console.log("[wa-linked] introductions were shown here as they went");
        return;
      }
      let welcome = row.metadata.welcome;
      if (!welcome) {
        // Introduced already, on another chat app: same assistant, here too.
        // The pinned message that follows carries the dashboard link.
        welcome = { id: require("crypto").randomBytes(16).toString("hex").toUpperCase(),
          text: require("../onboarding").hereTooLine("WhatsApp") };
        const { error: saveError } = await supabase.from("connections")
          .update({ metadata: { ...row.metadata, welcome } })
          .eq("user_id", userId).eq("service", "whatsapp_linked");
        if (saveError) throw new Error(saveError.message);
      }
      // A stable WhatsApp message id makes retries refer to the same send.
      await sendLinkedMessage(_selfJid, welcome.text, welcome.id);
      const { error: sentError } = await supabase.from("connections")
        .update({ metadata: { ...row.metadata, welcome: { ...welcome, sentAt: new Date().toISOString() } } })
        .eq("user_id", userId).eq("service", "whatsapp_linked");
      if (sentError) throw new Error(sentError.message);
      getConversation(userId).push({ role: "assistant", content: welcome.text });
      saveStore();
      console.log("[wa-linked] setup welcome sent");
    }, { housekeeping: true });
  } catch (e) {
    console.warn("[wa-linked] Welcome could not be sent; will retry:", e.message);
  } finally { _welcoming = false; }
}

// One short message pinned at the top of the chat: the dashboard link and
// the shortcuts (lib/shortcuts.js, the same on Telegram). Sent once per
// link, again only if its words change, and pinned for the longest WhatsApp
// allows, then pinned again when that lapses.
const { shortcutsText } = require("../shortcuts");
async function pinInSelfChat(messageId, pin) {
  await _sock.sendMessage(_selfJid, { pin: { remoteJid: _selfJid, fromMe: true, id: messageId }, type: pin ? 1 : 2, time: 30 * 86400 });
}
async function pinShortcuts() {
  await inSelfChatTurn(async (userId) => {
    const { data: row } = await supabase.from("connections").select("metadata")
      .eq("user_id", userId).eq("service", "whatsapp_linked").single();
    // The pin follows the welcome and introductions, never comes before them.
    if (!row?.metadata?.linked || !row.metadata.welcome?.sentAt) return;
    if (!ctx.store.facts["_onboarded"] && (ctx.activeUserStore?.profile?.settings || {}).onboarding_step !== "done") return;
    const base = await require("../config").dashboardBase();
    const prior = row.metadata.shortcuts;
    // No address right now is a moment's failure, not a change of address:
    // a message already pinned stays, and a first message waits for it when
    // phone access is on. Sending the linkless version here pinned a message
    // with no link at all, then a second one minutes later.
    if (!base) {
      if (prior?.messageId) return;
      if (String(await require("../config").getConf("PHONE_ACCESS")) === "1") return;
    }
    const text = shortcutsText(base ? base + "/dashboard" : null);
    // Merged at write time, so a handled-id write landing meanwhile is kept.
    const save = (shortcuts) => updateConnMeta({ shortcuts });
    if (prior?.messageId && prior.text === text) {
      if (Date.now() - new Date(prior.pinnedAt || 0).getTime() < 29 * 86400000) return;
      await pinInSelfChat(prior.messageId, true);
      await save({ ...prior, pinnedAt: new Date().toISOString() });
      return;
    }
    const messageId = await sendLinkedMessage(_selfJid, text);
    if (!messageId) return;
    if (prior?.messageId) { try { await pinInSelfChat(prior.messageId, false); } catch (_) {} }
    await pinInSelfChat(messageId, true);
    await save({ messageId, text, sentAt: new Date().toISOString(), pinnedAt: new Date().toISOString() });
    console.log("[wa-linked] shortcuts pinned");
  }, { housekeeping: true });
}

async function handleSelfChat(msg, text, media) {
  // When it was sent, so an answer can say it waited while Closedhand was offline (lib/away.js).
  const sentAt = Number(msg.messageTimestamp || 0) * 1000 || undefined;
  const key = msg.key;
  markRead(key);
  // Closedhand is still working on something: its live messages move below
  // this one, so whatever they become comes after it.
  linesBelow().catch(() => {});
  // A reply gets its quoted referent prefixed, so "cancel this" is read
  // against the message it was attached to, not whatever was said last.
  // One with no words of its own, a picture, by what was sent with it.
  const bare = media ? null : quoteOf(unwrap(msg.message), _sentIds);
  const quoted = !bare?.noWords ? bare : await sentWith(_ownerUserId, bare, { supabase, zone: async () => require("../time-context").personZone(await UserStore.load(_ownerUserId)) })
    .catch((e) => { console.warn(`[wa-linked] the pictures replied to not found: ${e.message}`); return bare; });
  const finding = findWriter(msg);
  if (finding) await finding;
  const engineText = media ? null : withForwardTag(quoted
    ? `[replying to ${quoted.who ? quoted.who + "'s message" : quoted.own ? "your own message" : "an earlier message"}: "${quoted.text}"]\n${text}`
    : text, msg);
  // The picture or file replied to comes with the words, as if sent again
  // with them. One WhatsApp and the phone can't give in time leaves the reply
  // as it was.
  const about = quotedFile(unwrap(msg.message), key, bare);
  const shown = about ? Promise.race([
    downloadMedia(about.msg).then((buffer) => buildFileData(buffer, about.name, about.mime)).then((f) => (require("../upload-types").acceptChatFile(f) ? f : null)),
    new Promise((resolve, reject) => { const t = setTimeout(() => reject(new Error("no answer in time")), 12000); if (t.unref) t.unref(); }),
  ]).catch((e) => { console.warn(`[wa-linked] what was replied to could not be fetched: ${e.message}`); return null; }) : null;
  // A voice note is heard as it arrives, so a reply running can take it in as
  // it does typed words, and a second straight after it follows on from it
  // (lib/fold-in.js). Its own turn reads the same words.
  const heard = media === "audio" ? (async () => {
    react(key, "🤔");
    const m = msg.message.audioMessage;
    const words = await transcribeAudio(await downloadMedia(msg), { userId: _ownerUserId });
    console.log(`[wa-linked] voice note transcribed: ${peek(words)} (${extFromMime(m.mimetype)})`);
    return words;
  })() : null;
  heard?.catch(() => {});
  // Pictures are gathered as they arrive, and those sent together go as one
  // (bufferImage), joining a reply running as words do. Gathered in a turn of
  // their own, they waited for that reply to finish before they could.
  if (media === "image") {
    react(key, "🤔");
    try {
      const m = msg.message.imageMessage || msg.message.stickerMessage;
      bufferImage(await downloadMedia(msg), m.mimetype || "image/jpeg", withForwardTag(m.caption || "", msg) || (msg.message.stickerMessage ? "(sent a sticker)" : null), key);
    } catch (e) {
      react(key, "");
      console.error("[wa-linked] image download failed:", e.message);
      await sayInSelfChat("Couldn't download that image. Try again?");
    }
    return;
  }
  // A document is fetched, and a pin looked up, as it arrives, for the same
  // reason: what is sent in a burst is one thing said, whatever it is. A
  // document that is a picture goes with the pictures sent beside it.
  const doc = media === "document" ? (async () => {
    react(key, "🤔");
    const m = fileOf(msg.message);
    const buffer = await downloadMedia(msg);
    const fileData = await buildFileData(buffer, m.fileName || `document.${extFromMime(m.mimetype)}`, m.mimetype);
    if (fileData.isImage) { bufferImage(buffer, fileData.mediaType, withForwardTag(m.caption || "", msg) || null, key); return null; }
    return fileData;
  })() : null;
  doc?.catch(() => {});
  const pinned = media === "location" ? msg.message.locationMessage || msg.message.liveLocationMessage : null;
  const pin = pinned ? require("../location").placeOf(pinned.degreesLatitude, pinned.degreesLongitude) : null;
  pin?.catch(() => {});
  await inSelfChatTurn(async (userId) => {
    if (text && /^voice\s+replies?\s+(on|off)$/i.test(text)) {
      const pref = /on$/i.test(text) ? "on" : "off";
      ctx.store.facts["_voice_reply_pref"] = pref;
      saveStore();
      await sayInSelfChat(pref === "on" ? "Voice replies turned on. I'll respond to your voice messages with voice notes." : "Voice replies turned off. I'll respond with text.");
      return;
    }

    // Kept as where they are now, then answered, as Telegram's pin is
    // (lib/location.js), so a question that waited on it (what is near them)
    // is answered from there; or taken into the reply running when it came.
    if (media === "location") {
      let work = null;
      try {
        const { keepPosition, positionShared } = require("../location");
        const place = keepPosition(await pin);
        // Taken into the reply running when it came, which answered from it.
        if (ctx.foldedIn) return;
        work = atWork(key, sentAt);
        await work.reply(await queuedAsk(userId, positionShared(place), null, _selfJid, work.opts));
      } catch (err) {
        console.error("[wa-linked] shared location:", err.message);
        if (work) await work.failed("Couldn't read that location. Try again?");
        else await sayInSelfChat("Couldn't read that location. Try again?");
      }
      return;
    }

    if (media === "audio") {
      let work = null;
      try {
        const transcript = await heard;
        // Taken into the reply running when it came, which answered it.
        if (ctx.foldedIn || (ctx.quickSaid && !ctx.quickAlsoWork)) { await queuedAsk(userId, transcript, null, _selfJid, {}); return; }
        work = atWork(key, sentAt);
        await work.reply(await queuedAsk(userId, transcript, null, _selfJid, work.opts), { spoken: true });
      } catch (e) {
        console.error("[wa-linked] voice note failed:", e.message);
        if (work) await work.failed(`Couldn't transcribe that voice message: ${e.message}`);
        else { react(key, ""); await sayInSelfChat(`Couldn't transcribe that voice message: ${e.message}`); }
      }
      return;
    }

    if (media === "document") {
      let work = null;
      try {
        const m = fileOf(msg.message);
        const fileData = await doc;
        // A picture: gone with the pictures beside it.
        if (!fileData) return;
        // Taken into the reply running when it came, which answered it.
        if (ctx.foldedIn) { console.log("[wa-linked] document taken into the reply already running"); return; }
        work = atWork(key, sentAt);
        await work.reply(await queuedAsk(userId, withForwardTag(m.caption || "", msg) || null, fileData, _selfJid, work.opts));
      } catch (e) {
        console.error("[wa-linked] document failed:", e.message);
        const what = msg.message.documentMessage ? "document" : "video";
        if (work) await work.failed(`Couldn't process that ${what}. Try again?`);
        else { react(key, ""); await sayInSelfChat(`Couldn't process that ${what}. Try again?`); }
      }
      return;
    }

    if (!ctx.store.facts["_onboarded"]) {
      const ps = ctx.activeUserStore?.profile?.settings || {};
      if (ps.onboarding_step === "done") {
        ctx.store.facts["_onboarded"] = new Date().toISOString();
      } else {
        await handleOnboardingMessage(userId, _selfJid, text, { platformName: ownName(), here: "WhatsApp", apps: await require("../one-chat").linkedApps(userId) });
        // Introductions done: now the pinned dashboard link and shortcuts.
        if ((ctx.activeUserStore?.profile?.settings || {}).onboarding_step === "done") {
          setTimeout(() => pinShortcuts().catch((e) => console.warn("[wa-linked] shortcuts:", e.message)), 1500);
        }
        return;
      }
    }

    // Taken into the reply that was running when it came: that reply marked
    // it, and answers it. Its own turn changes nothing.
    if (ctx.foldedIn || (ctx.quickSaid && !ctx.quickAlsoWork)) { await queuedAsk(userId, engineText, null, _selfJid, {}); return; }
    const work = atWork(key, sentAt);
    try {
      await work.reply(await queuedAsk(userId, engineText, await shown, _selfJid, work.opts));
    } catch (err) {
      console.error("[wa-linked] handler error:", err.message);
      await work.failed("Something went wrong processing that. Try again?");
    }
  }, heard ? { platform: "whatsapp_linked", chatId: _selfJid, ref: key, heard }
    : doc ? { platform: "whatsapp_linked", chatId: _selfJid, ref: key, file: doc, caption: withForwardTag(fileOf(msg.message).caption || "", msg) || null }
    : pin ? { platform: "whatsapp_linked", chatId: _selfJid, ref: key, pin }
    : media ? { platform: "whatsapp_linked", chatId: _selfJid, ref: key, own: true }
    : shown ? { platform: "whatsapp_linked", chatId: _selfJid, ref: key, file: shown, text: engineText, caption: engineText, shown: { platform: "whatsapp_linked", text: engineText } } : { text: engineText, platform: "whatsapp_linked", chatId: _selfJid, ref: key });
}

async function startSocket(ownerUserId) {
  if (_sock || _starting) return;
  _starting = true;
  _ownerUserId = ownerUserId;
  try {
    const baileys = require("@whiskeysockets/baileys");
    const makeWASocket = baileys.default || baileys.makeWASocket;
    const { DisconnectReason, fetchLatestBaileysVersion, fetchLatestWaWebVersion } = baileys;

    // The session's keys are kept sealed, and every read of them is audited
    // (lib/sealed-auth-state.js); plain files from before are sealed here.
    fs.mkdirSync(SESSION_DIR, { recursive: true, mode: 0o700 });
    const { state, saveCreds } = await require("../sealed-auth-state").useSealedAuthState(SESSION_DIR, baileys);

    // WhatsApp refuses a web client that announces a version it has retired
    // (405, "Connection Failure"), and the phone reports that as a connection
    // problem. Ask for the current version each time the socket starts:
    // WhatsApp Web's own first, as the library's list lags it (on 2026-12-01
    // it gave a version WhatsApp already refused), then that list, then the
    // library's default. A lookup that fails says so (isLatest false) rather
    // than throwing. Neither has a time limit of its own, and one left
    // hanging (the computer waking from sleep) keeps WhatsApp from
    // reconnecting at all.
    let version;
    for (const lookup of [fetchLatestWaWebVersion, fetchLatestBaileysVersion]) {
      if (typeof lookup !== "function") continue;
      try {
        const found = await Promise.race([lookup({}),
          new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), 10000))]);
        if (found?.isLatest && Array.isArray(found.version)) { version = found.version; break; }
      } catch (_) {}
    }

    const sock = makeWASocket({
      auth: state,
      version,
      printQRInTerminal: false,
      markOnlineOnConnect: false,
      // The phone's whole history when linked: chats are looked back through
      // for years and can't be searched live (lib/services/sync-depth.js).
      syncFullHistory: true,
      browser: ["Closedhand", "Desktop", "1.0"],
      getMessage: async (key) => _outbox.get(key?.id),
    });
    sock.sendMessage = sayingUnsent(sock.sendMessage);
    sock.ws.on("message", () => { if (_sock === sock) sure(); });
    _sock = sock;
    _catchingUp = true;
    // Whose chat it is, before it is open: the backlog can come first.
    if (state.creds?.me?.id) { _selfJid = bareJid(state.creds.me.id); _selfLid = bareJid(state.creds.me.lid) || null; }
    // Whatever comes in, timed (reopenIfDeaf).
    for (const tag of ["CB:message", "CB:receipt", "CB:notification"]) sock.ws.on(tag, heard);
    const repo = sock.signalRepository;
    if (repo?.decryptMessage) repo.decryptMessage = secretInside(repo.decryptMessage.bind(repo));

    sock.ev.on("creds.update", saveCreds);

    sock.ev.on("connection.update", async (u) => {
      if (u.qr) {
        console.log("[wa-linked] pairing QR refreshed");
        await updateConnMeta({ qr: u.qr, qr_at: new Date().toISOString(), linked: false });
      }
      if (u.connection === "open") {
        _open = true;
        sure();
        heard();
        _selfJid = bareJid(sock.user?.id);
        _selfLid = bareJid(sock.user?.lid) || null;
        console.log(`[wa-linked] linked as ${_selfJid}${_selfLid ? ` (${_selfLid})` : ""}`);
        try {
          const { data: row } = await supabase.from("connections").select("metadata").eq("user_id", _ownerUserId).eq("service", "whatsapp_linked").single();
          for (const id of row?.metadata?.handled || []) _handled.add(id);
        } catch (_) { /* an empty set only risks one repeated answer */ }
        if (_sock === sock) { _canAnswer = true; pickUpAway(); }
        // What the stored messages already call each chat, so a restart forgets
        // no name; anything WhatsApp's own contact book says still wins.
        try {
          const { data: kept } = await supabase.rpc("name_whatsapp_chats", { match_user_id: _ownerUserId });
          for (const r of kept || []) rememberName(_chatNames, r.chat, r.name, { weak: true });
          people.note(_ownerUserId, { names: (kept || []).filter((r) => !String(r.chat).endsWith("@g.us") && !isSelfJid(r.chat)).map((r) => [people.wa(r.chat), r.name, "chat"]) });
        } catch (_) { /* named again as WhatsApp says */ }
        pairStoredIds(sock).catch((e) => console.warn(`[wa-linked] ids not paired: ${e.message}`));
        await updateConnMeta({ linked: true, jid: _selfJid, qr: null });
        // The self-chat is where schedules and agent digests deliver.
        try {
          await supabase.from("chat_links").upsert(
            { user_id: _ownerUserId, platform: "whatsapp_linked", platform_user_id: _selfJid },
            { onConflict: "platform,platform_user_id" }
          );
        } catch (_) {}
        // A fresh install: Closedhand speaks first, so the chat is not an
        // empty screen waiting for the user to guess what to type.
        openConversationIfNew().then(() => pinShortcuts()).catch((e) => console.warn("[wa-linked] shortcuts:", e.message));
      }
      if (u.receivedPendingNotifications && _sock === sock) {
        _catchingUp = false;
        pickUpAway();
      }
      if (u.connection === "close") {
        _catchingUp = _canAnswer = false;
        const code = u.lastDisconnect?.error?.output?.statusCode;
        // Turned off here, stopSocket let go of this socket before logging out.
        const byUs = _sock !== sock;
        _sock = null;
        _open = false;
        if (code === DisconnectReason.loggedOut) {
          console.log(`[wa-linked] logged out ${byUs ? "by Closedhand" : "from the phone"}; clearing session`);
          try { fs.rmSync(SESSION_DIR, { recursive: true, force: true }); } catch (_) {}
          await updateConnMeta({ linked: false, qr: null, jid: null });
        } else {
          console.log(`[wa-linked] connection closed (${code || "unknown"}); will retry`);
        }
      }
    });

    // Names as WhatsApp gives them: the contact book, chat and group names,
    // and the names people and businesses give themselves. Each new one is
    // kept with the chat's stored messages, so the digest names its later
    // rows and day summaries too (lib/services/wa-digest.js).
    const learnContacts = (contacts) => {
      const named = [];
      for (const c of contacts || []) { named.push(...learnContact(_chatNames, c, bareJid)); notePeople(c); }
      keepNames(named);
    };
    const learnChats = (chats) => {
      const named = [];
      for (const c of chats || []) if (rememberName(_chatNames, bareJid(c.id), c.name || c.subject || c.displayName)) named.push(bareJid(c.id));
      keepNames(named);
      for (const c of chats || []) if (c.name && !bareJid(c.id).endsWith("@g.us") && _ownerUserId) people.note(_ownerUserId, { names: [[people.wa(bareJid(c.id)), c.name, "chat"]] });
    };

    // Pairing-time history, all the phone sends, into recall. Its names come
    // first, so the history is stored under them.
    sock.ev.on("messaging-history.set", async ({ chats, contacts, messages }) => {
      try {
        learnChats(chats);
        learnContacts(contacts);
        const n = await ingestMessages(_ownerUserId, messages || []);
        _historyIngested += n;
        if (n) console.log(`[wa-linked] history: ingested ${n} messages (${_historyIngested} total)`);
      } catch (e) {
        console.log(`[wa-linked] history ingest failed: ${e.message}`);
      }
    });

    sock.ev.on("lid-mapping.update", (m) => { if (m && m.lid && m.pn) notePeople({ id: m.lid, phoneNumber: m.pn }); });
    sock.ev.on("contacts.upsert", learnContacts);
    sock.ev.on("contacts.update", learnContacts);
    sock.ev.on("chats.upsert", learnChats);
    sock.ev.on("chats.update", learnChats);
    sock.ev.on("groups.upsert", learnChats);
    sock.ev.on("groups.update", learnChats);

    // An edit or delete as WhatsApp sends it, before the library reads it
    // (it passes some kinds by unread): its kind and sealing, never its words.
    sock.ws?.on?.("CB:message", (node) => {
      if (!node?.attrs?.edit) return;
      const enc = (Array.isArray(node.content) ? node.content : []).filter((c) => c?.tag === "enc").map((c) => c.attrs?.type).join(",");
      console.log(`[wa-linked] change sent: edit ${node.attrs.edit}, sealed ${enc || "none"}`);
    });

    sock.ev.on("messages.update", async (updates) => {
      const read = [];
      for (const { key, update } of updates || []) {
        if (_sentIds.has(key?.id)) continue; // Closedhand's own messages
        if (_resending.has(key?.id)) continue; // a file the phone sent again (downloadMedia)
        if (update?.status === READ_STATUS) read.push(key?.id);
        try { if (await changeStored(_ownerUserId, key, update)) console.log(`[wa-linked] stored message ${update?.message ? "edited" : "deleted"}`); }
        catch (e) { console.log(`[wa-linked] change not stored: ${e.message}`); }
      }
      if (read.length) keepRead(_ownerUserId, read).then((n) => { if (n) console.log(`[wa-linked] ${n} message(s) read on the phone`); }).catch((e) => console.log(`[wa-linked] read not kept: ${e.message}`));
    });
    // In a group, the person's own read receipts: theirs, by their number.
    sock.ev.on("message-receipt.update", (receipts) => {
      const mine = (jid) => { const j = bareJid(jid); return !!j && (j === _selfJid || j === _selfLid); };
      const read = (receipts || []).filter((r) => r?.receipt?.readTimestamp && mine(r.receipt.userJid)).map((r) => r.key?.id);
      if (read.length) keepRead(_ownerUserId, read).then((n) => { if (n) console.log(`[wa-linked] ${n} group message(s) read on the phone`); }).catch((e) => console.log(`[wa-linked] read not kept: ${e.message}`));
    });

    sock.ev.on("messages.upsert", async ({ messages, type }) => {
      for (let msg of messages || []) {
        try {
          const jid = bareJid(msg.key?.remoteJid);
          if (!jid || !msg.key?.id) continue;
          if (_sentIds.has(msg.key.id)) continue; // our own sends echoing back
          if (_sentIds.has(changedId(msg.message))) continue; // and a change to one of them
          const m = unwrap(msg.message);
          keepSecret(msg.key.id, msg.message?.messageContextInfo?.messageSecret || m.messageContextInfo?.messageSecret, Number(msg.messageTimestamp || 0) * 1000);
          msg = { ...msg, message: m };
          // An edit or delete names the message it changes; the stored copy
          // follows it in messages.update (changeStored), so a change seen
          // here and not there shows in the log.
          if (m.protocolMessage?.key?.id) {
            const kind = require("@whiskeysockets/baileys").proto.Message.ProtocolMessage.Type[m.protocolMessage.type] ?? m.protocolMessage.type;
            console.log(`[wa-linked] change arrived: ${kind}`);
          }
          // An edit made in WhatsApp's own app, sealed with the message's secret.
          if (m.secretEncryptedMessage) { await followSecretEdit(msg, m.secretEncryptedMessage); continue; }
          // A vote on one of Closedhand's polls, sealed with the poll's secret (sendPoll).
          if (m.pollUpdateMessage) { if (isSelfJid(jid)) await voteFrom(m.pollUpdateMessage); continue; }

          // A reaction is deliberate, so it never earns a capability list.
          // Thumbs down on a reply is the shortest bug report there is.
          if (m.reactionMessage) {
            const emoji = m.reactionMessage.text || "";
            if (isSelfJid(jid) && emoji.startsWith("\u{1F44E}")) {
              const reply = await fileBugReport({
                userId: _ownerUserId, text: "/bug thumbs down on a reply", fileData: null,
                platform: "whatsapp_linked", chatId: _selfJid,
              });
              await sayInSelfChat(reply);
            }
            // Thumbs up on a card waiting for a yes says yes; on a draft's card, sends it; on an offer, takes it up.
            if (isSelfJid(jid) && emoji.startsWith("\u{1F44D}") && !(await yesFromCard(m.reactionMessage.key)) && !(await sendFromCard(m.reactionMessage.key))) await yesFromOffer(m.reactionMessage.key);
            // Anywhere else it is something someone said, read like a message.
            if (!isSelfJid(jid)) await keepReaction(_ownerUserId, msg, m.reactionMessage).catch((e) => console.warn(`[wa-linked] reaction not kept: ${e.message}`));
            continue;
          }

          const text = extractText(msg) || (isSelfJid(jid) ? sharedContacts(m) : "");
          const media = m.imageMessage ? "image" : m.audioMessage ? "audio" : m.documentMessage ? "document"
            : !isSelfJid(jid) ? null : m.stickerMessage ? "image" : m.videoMessage || m.ptvMessage ? "document" : null;

          // Read everything for recall; speak only in the self-chat. A group
          // nobody has named yet is asked for its subject once.
          if (text && jid.endsWith("@g.us") && !_chatNames[jid] && !_groupTried.has(jid)) {
            _groupTried.add(jid);
            try { if (rememberName(_chatNames, jid, (await sock.groupMetadata(jid))?.subject)) keepNames([jid]); } catch (_) { /* named later, or by the digest */ }
          }
          if (text || media || m.videoMessage) await ingestMessages(_ownerUserId, [msg]).catch(() => {});
          // One that arrived with nothing readable: its kind in the log, never
          // its words, once a kind. An Instagram code sent to WhatsApp was
          // never put in, and nothing showed what shape it came in (2026-12-10).
          if (!isSelfJid(jid) && type === "notify" && !text && !media && !msg.key.fromMe) unreadKind(m);
          if (!isSelfJid(jid)) continue;
          // A live message is a turn once; a replay waits for the end of the
          // catch-up (pickUpAway), however long ago it was sent.
          const sentAt = Number(msg.messageTimestamp || 0) * 1000;
          const away = type !== "notify";
          if (away && !sentAt) continue;
          if (_handled.has(msg.key.id)) continue;
          // A position they sent from the phone (attach, then Location).
          const pin = !text && !media && (m.locationMessage || m.liveLocationMessage);
          const kind = media || (pin && Number.isFinite(pin.degreesLatitude) && Number.isFinite(pin.degreesLongitude) ? "location" : null);

          if (!text && !kind) {
            if (away || !USER_CONTENT.some((k) => m[k])) continue; // housekeeping, not a message
            // Held briefly: an album brings one of these along, and the
            // photos have already been answered on their own terms.
            const seenAt = Date.now();
            setTimeout(() => {
              if (Math.abs(_lastRealMsgAt - seenAt) <= UNSUPPORTED_GRACE_MS) return;
              sayInSelfChat("I can handle text, pictures, videos, voice messages, files, contacts and locations.");
            }, UNSUPPORTED_GRACE_MS);
            continue;
          }
          if (away) { _awaySaid.set(msg.key.id, { msg, text, kind, sentAt }); pickUpAway(); continue; }
          await takeTurn(msg, text, kind, false);
        } catch (e) {
          console.log(`[wa-linked] upsert handling failed: ${e.message}`);
        }
      }
    });
  } catch (e) {
    console.error(`[wa-linked] start failed: ${e.message}`);
    _sock = null;
  } finally {
    _starting = false;
  }
}

async function takeTurn(msg, text, kind, away) {
  _lastRealMsgAt = Date.now();
  await rememberHandled(msg.key.id);
  console.log(`[wa-linked] self-chat ${kind || "message"}${away ? " (received while away)" : ""}: ${peek(text)}`);
  // Not awaited: a long turn must not hold up reading other chats.
  handleSelfChat(msg, (text || "").trim(), kind).catch((e) => console.log(`[wa-linked] turn failed: ${e.message}`));
}

// What was said while away and never answered: one message is a turn like
// any other, which says it waited (engine.js awayNote); more are listed.
async function answerAway() {
  const said = [..._awaySaid.values()].filter((s) => !_handled.has(s.msg.key.id)).sort((a, b) => a.sentAt - b.sentAt);
  _awaySaid.clear();
  if (said.length === 1) return takeTurn(said[0].msg, said[0].text, said[0].kind, true);
  if (said.length) await listAway(said);
}

// One message, numbered, each with when it was sent, and nothing done about
// any until the person says which. It joins the conversation, so their reply
// ("1 and 3") is read against it.
async function listAway(said) {
  _lastRealMsgAt = Date.now();
  for (const s of said) await rememberHandled(s.msg.key.id);
  const told = [];
  for (const s of said) told.push({ sentAt: s.sentAt, words: await awayWords(s) });
  await inSelfChatTurn(async (userId) => {
    const { getUserTimezone, eventWhen } = require("../timezone");
    const tz = getUserTimezone(ctx.activeUserStore);
    const list = awayList(told, (at) => eventWhen(new Date(at).toISOString(), tz));
    try { await sendLinkedMessage(_selfJid, list); } catch (e) { console.error("[wa-linked] what came while away not listed:", e.message); return; }
    console.log(`[wa-linked] ${said.length} said while away, listed`);
    getConversation(userId).push({ role: "assistant", content: list, via: "whatsapp_linked" });
    saveStore();
    await require("../one-chat").after({ userId, via: "whatsapp_linked", said: null, reply: list }).catch((e) => console.warn(`[one-chat] ${e.message}`));
  }, { housekeeping: true });
}
function awayList(told, when) {
  return "I was offline when these came in:\n\n"
    + told.map((t, i) => `${i + 1}. ${when(t.sentAt)}: ${t.words.replace(/\s+/g, " ").trim()}`).join("\n")
    + "\n\nReply with the numbers you want me to pick back up.";
}

// One message said while away, in words: a voice note heard, so it can be
// picked up from the list; a picture, a document or a place named by its
// caption, file name or address. One that can't be heard says so.
async function awayWords({ msg, text, kind }) {
  await findWriter(msg);
  const m = unwrap(msg.message) || {};
  const captioned = (what, caption) => `(${what})${caption ? " " + withForwardTag(caption, msg) : ""}`;
  try {
    if (kind === "audio") return `(voice message) ${await transcribeAudio(await downloadMedia(msg), { userId: _ownerUserId })}`;
    if (kind === "image") return captioned(m.stickerMessage ? "sticker" : "picture", m.imageMessage?.caption);
    if (kind === "document") return captioned(m.documentMessage ? `document: ${m.documentMessage.fileName || "untitled"}` : "video", fileOf(m).caption);
    if (kind === "location") {
      const pin = m.locationMessage || m.liveLocationMessage;
      return `(location: ${(await require("../location").placeOf(pin.degreesLatitude, pin.degreesLongitude)).name})`;
    }
  } catch (e) {
    console.log(`[wa-linked] a ${kind} sent while away couldn't be read: ${e.message}`);
    return kind === "audio" ? "(a voice message I couldn't hear)" : `(a ${kind})`;
  }
  return withForwardTag((text || "").trim(), msg);
}

async function stopSocket() {
  const s = _sock;
  _sock = null;
  if (s) { try { await s.logout(); } catch (_) { try { s.end(); } catch (_) {} } }
}

// The speak gate, enforced at the only place a send can happen. Callers all
// pass the self-chat today, but a gate that lives in callers is a convention,
// and one future tool call handing this a contact's id would have the socket
// messaging that contact AS the user. Anything that is not the self-chat is
// refused loudly, never redirected silently.
function _gateSelfChat(chatId) {
  const jid = bareJid(chatId) || _selfJid;
  if (!isSelfJid(jid)) {
    throw new Error(`linked WhatsApp speaks only in the self-chat (asked for ${jid || "unknown"})`);
  }
  return _selfJid;
}

// In a chat with yourself, both sides are you. Every message Closedhand
// sends opens with the fist and its name, so its bubbles read as its own.
let _botName = null;
let _botNameAt = 0;
async function botName() {
  if (_botName && Date.now() - _botNameAt < 5000) return _botName;
  try {
    const { data } = await supabase.from("profiles").select("settings").eq("id", _ownerUserId).single();
    _botName = data?.settings?.bot_name || "Closedhand";
  } catch (_) {
    _botName = _botName || "Closedhand";
  }
  _botNameAt = Date.now();
  return _botName;
}

// The name on the person's own WhatsApp profile, one piece of evidence for
// what to call them.
function ownName() {
  return _sock?.user?.name || _sock?.user?.verifiedName || null;
}

// The fist and Closedhand's name in front of its words; a message that opens
// with a quote or a list starts it on the line below, where WhatsApp draws it.
function stamp(name, text) {
  return `\u270A *${name}:*${/^(?:> |[-*\u2022] |\d+[.)] )/.test(text) ? "\n" : " "}${text}`;
}

function remember(out) {
  if (out?.key?.id) {
    _sentIds.add(out.key.id);
    if (_sentIds.size > 300) { for (const id of Array.from(_sentIds).slice(0, 100)) _sentIds.delete(id); }
    if (out.message) {
      _outbox.set(out.key.id, out.message);
      if (_outbox.size > 300) _outbox = new Map(Array.from(_outbox.entries()).slice(100));
    }
  }
  return out?.key?.id || null;
}

// Close the connection without unlinking, so the keys on disk are complete
// before the process ends. Logging out is only for the person turning it off.
async function closeForShutdown() {
  const s = _sock;
  if (!s) return;
  _sock = null;
  try { s.end(undefined); } catch (_) {}
  await new Promise((resolve) => setTimeout(resolve, 500));
}

// Text goes without a link preview card. Baileys would fetch each linked page
// from here to build one (with a package it leaves out), and a page link behind
// the personal URL would preview as its sign-in. Closedhand's own links get one
// Closedhand writes (previewed).
const NO_PREVIEW = { linkPreview: null };
async function previewed(text, base) {
  const preview = await require("../link-preview").previewFor(text, base, {
    page: async (id) => {
      const { data } = await supabase.from("reports").select("title, content").eq("id", id).eq("user_id", _ownerUserId).limit(1);
      if (!data?.[0]) return null;
      const { downloadFile } = require("../../user-store"), { partKey } = require("../page-media");
      return { title: data[0].title, picture: () => require("../link-preview").pagePicture(data[0].content, (name) => downloadFile(partKey(_ownerUserId, id, name))) };
    },
  }).catch((e) => { console.warn("[wa-linked] no preview:", e.message); return null; });
  return (chunk) => preview && chunk.includes(preview["matched-text"]) ? { linkPreview: preview } : NO_PREVIEW;
}

// Refused before anything left, so it can be sent again once WhatsApp is back.
function notConnected() {
  return Object.assign(new Error("WhatsApp (linked) is not connected"), { notSent: true });
}

// The user's own chat with Closedhand, by either of its ids.
function isOwnChat(jid) {
  return isSelfJid(bareJid(jid));
}

// whatsapp_send, after the user's yes: their own message in another chat, so
// no fist and no name in front of it.
async function sendAsPerson(jid, text) {
  if (!_sock || !_open) throw notConnected();
  if (isOwnChat(jid)) throw new Error("not for the user's own chat");
  const out = await _sock.sendMessage(jid, { text: require("../chat-format").formatWhatsApp(text), ...NO_PREVIEW });
  // Its echo is skipped as one of our own sends, so it goes into recall here.
  if (out) await ingestMessages(_ownerUserId, [out]).catch(() => {});
  return remember(out);
}

// The person's chat with themselves, where Closedhand talks with them, when
// WhatsApp is linked to their account and connected; null otherwise.
function selfChat(userId) {
  return _sock && _open && _selfJid && (!userId || userId === _ownerUserId) ? _selfJid : null;
}

// What the person said in another app, in their chat with themselves, as
// their own message (lib/one-chat.js). Remembered as one of Closedhand's own
// sends, so it is never taken for a new message to answer.
async function mirrorPersonToSelf(text) {
  if (!selfChat()) return null;
  // Its id is known before it goes, so even an echo that arrives before the
  // send returns is recognised.
  const id = require("@whiskeysockets/baileys").generateMessageIDV2(_sock.user?.id);
  _sentIds.add(id);
  const sent = remember(await _sock.sendMessage(_selfJid, { text: require("../chat-format").formatWhatsApp(String(text)), ...NO_PREVIEW }, { messageId: id }));
  // A reply still being written here comes after it.
  await linesBelow();
  return sent;
}

// A file from any chat, fetched again from WhatsApp; the phone uploads it
// once more when WhatsApp no longer has it.
function downloadChatFile(msg) {
  return downloadMedia(msg);
}

async function sendLinkedMessage(chatId, message, messageId) {
  if (!_sock || !_open) throw notConnected();
  if (require("../follow-on").parts(message).length > 1) {
    return require("../follow-on").sendParts(message, (part) => sendLinkedMessage(chatId, part, messageId));
  }
  const jid = _gateSelfChat(chatId);
  const base = await require("../config").dashboardBase().catch(() => null);
  const asked = askShown(message);
  const text = stamp(await botName(), require("../chat-format").formatWhatsApp(require("../page-links").absolutePageLinks(await require("../tidy-links").tidyLinks(await inTheirLanguage(asked.message)), base)));
  const chunks = text.length > 4000 ? text.match(/.{1,4000}/gs) : [text];
  await require("../albums").flush("whatsapp_linked", jid);
  const preview = await previewed(text, base);
  let last = null;
  for (const chunk of chunks) {
    if (!_sock) throw Object.assign(notConnected(), { notSent: !last });
    try { last = remember(await _sock.sendMessage(jid, { text: chunk, ...preview(chunk) }, messageId ? { messageId } : undefined)); }
    catch (e) { if (last) e.notSent = false; throw e; } // the start of it went out
  }
  noteAsked(asked.waiting, last);
  noteCard(message, last);
  if (!asked.waiting) noteOffer(message, last);
  afterWriting();
  return last;
}

// A reply with what was drawn of it (lib/answer-pictures.js), in order, a beat
// apart. A picture that can't go leaves the words, which say it all.
async function sendLinkedReply(chatId, reply, messages) {
  if (!messages) return sendLinkedMessage(chatId, reply);
  let last = null;
  for (let i = 0; i < messages.length; i++) {
    if (i) await new Promise((resolve) => setTimeout(resolve, require("../follow-on").GAP_MS));
    if (!messages[i].png) {
      try { last = await sendLinkedMessage(chatId, messages[i].text); }
      catch (e) { if (i) e.notSent = false; throw e; } // those before it went out
      continue;
    }
    try { last = await sendLinkedPicture(chatId, messages[i].png, messages[i].text); }
    catch (e) {
      if (e.notSent) { if (i) e.notSent = false; throw e; }
      console.warn(`[wa-linked] picture not sent, its words instead: ${e.message}`);
      for (const words of require("../answer-pictures").wordsLeft(reply, messages, i)) last = await sendLinkedMessage(chatId, words);
      return last;
    }
  }
  return last;
}
async function sendLinkedPicture(chatId, png, caption) {
  if (!_sock || !_open) throw notConnected();
  const jid = _gateSelfChat(chatId);
  const base = await require("../config").dashboardBase().catch(() => null);
  const text = caption ? stamp(await botName(), require("../chat-format").formatWhatsApp(require("../page-links").absolutePageLinks(await require("../tidy-links").tidyLinks(await inTheirLanguage(caption)), base))) : "";
  await require("../albums").flush("whatsapp_linked", jid);
  const id = remember(await _sock.sendMessage(jid, { image: png, mimetype: "image/png", ...(text ? { caption: text } : {}) }));
  if (caption) noteOffer(caption, id);
  return id;
}

// An event Closedhand made and a contact it gave, as WhatsApp's own
// (lib/native-cards.js). An extra: the answer said it, so one that can't go is
// only logged.
async function sendCards(cards) {
  for (const c of cards || []) {
    try {
      if (c.type === "event") remember(await _sock.sendMessage(_selfJid, { event: { name: c.title, startDate: c.start, ...(c.end ? { endDate: c.end } : {}), ...(c.place ? { location: { name: c.place } } : {}) } }));
      if (c.type === "contact") remember(await _sock.sendMessage(_selfJid, { contacts: { displayName: c.name, contacts: [{ displayName: c.name, vcard: require("../native-cards").vcard(c) }] } }));
    } catch (e) { console.warn(`[wa-linked] ${c.type} card not sent: ${e.message}`); }
  }
}

// A message of Closedhand's own, changed to say something else (the live
// message of a turn, lib/live-message.js). The change is a message too, known
// as Closedhand's before it goes, so its echo is never read as the person's.
// sentId: what sendLinkedMessage gave back for the message.
async function editLinkedMessage(sentId, message) {
  if (!_sock || !_open) throw notConnected();
  if (!sentId) throw new Error("no message to change");
  const jid = _gateSelfChat(_selfJid);
  const base = await require("../config").dashboardBase().catch(() => null);
  const asked = askShown(message);
  const text = stamp(await botName(), require("../chat-format").formatWhatsApp(require("../page-links").absolutePageLinks(await require("../tidy-links").tidyLinks(await inTheirLanguage(asked.message)), base)));
  if (text.length > 4000) throw new Error("too long for one message");
  const id = require("@whiskeysockets/baileys").generateMessageIDV2(_sock.user?.id);
  _sentIds.add(id);
  const out = remember(await _sock.sendMessage(jid, { text, edit: ownKey(jid, sentId), ...(await previewed(text, base))(text) }, { messageId: id }));
  noteAsked(asked.waiting, sentId);
  noteCard(message, sentId);
  if (!asked.waiting) noteOffer(message, sentId);
  return out;
}
async function removeLinkedMessage(sentId) {
  if (!sentId) return null;
  if (!_sock || !_open) throw notConnected();
  const jid = _gateSelfChat(_selfJid);
  const id = require("@whiskeysockets/baileys").generateMessageIDV2(_sock.user?.id);
  _sentIds.add(id);
  return remember(await _sock.sendMessage(jid, { delete: ownKey(jid, sentId) }, { messageId: id }));
}
// How WhatsApp names one of Closedhand's own messages in the self-chat.
const ownKey = (jid, id) => ({ remoteJid: jid, fromMe: true, id });
// The id of the message an incoming one changes or takes away, if that is what it does.
function changedId(message) {
  const p = message?.protocolMessage || message?.editedMessage?.message?.protocolMessage;
  return p?.key?.id || null;
}

// Ogg Opus goes as a voice note; other sound (an MP3 from a connected
// voice) as an audio message.
async function sendLinkedVoice(chatId, audioBuffer, mimeType = "audio/ogg") {
  if (!_sock || !_open) throw notConnected();
  const jid = _gateSelfChat(chatId);
  const ogg = /ogg|opus/i.test(mimeType);
  return movedUnder(remember(await _sock.sendMessage(jid, ogg ? { audio: audioBuffer, ptt: true, mimetype: "audio/ogg; codecs=opus" } : { audio: audioBuffer, mimetype: mimeType })));
}

async function sendLinkedLocation(chatId, lat, lng, name, address) {
  if (!_sock || !_open) throw notConnected();
  const jid = _gateSelfChat(chatId);
  return movedUnder(remember(await _sock.sendMessage(jid, { location: { degreesLatitude: lat, degreesLongitude: lng, name: name || undefined, address: address || undefined } })));
}

// A picture or a video as it shows in the chat, or null for what goes as a
// file. No caption: its file name under it meant nothing to anyone.
async function shownMedia(buffer, mimeType) {
  const video = require("../playable-video");
  if (video.isPlayable(buffer)) {
    const jpegThumbnail = await video.still(buffer);
    return { video: buffer, mimetype: "video/mp4", ...video.shapeOf(buffer), ...(jpegThumbnail ? { jpegThumbnail } : {}) };
  }
  return /^(image\/png|image\/jpeg)$/.test(mimeType) && buffer.length <= 5 * 1024 * 1024 ? { image: buffer, mimetype: mimeType } : null;
}

// Several pictures and videos as one album (lib/albums.js): the album first,
// then each one naming it. Once the album is there, one that fails doesn't
// send the rest again.
async function sendLinkedAlbum(chatId, items) {
  if (!_sock || !_open) throw notConnected();
  const jid = _gateSelfChat(chatId);
  const media = [];
  for (const i of items) media.push(await shownMedia(i.buffer, i.mimeType));
  if (media.some((m) => !m)) throw new Error("one of them goes as a file");
  const parent = await _sock.sendMessage(jid, { album: { expectedImageCount: media.filter((m) => m.image).length, expectedVideoCount: media.filter((m) => m.video).length } });
  remember(parent);
  let failed = 0;
  for (const m of media) {
    try { remember(await _sock.sendMessage(jid, { ...m, albumParentKey: parent.key })); }
    catch (e) { failed++; console.error("[wa-linked] a picture of an album not sent:", e.message); }
  }
  if (failed === media.length) throw new Error("none of the album went");
  if (failed) await sayInSelfChat(`${failed} of those ${media.length} didn’t send. Ask me to send ${failed === 1 ? "that one" : "them"} again.`);
  await linesBelow();
}

// A picture shows and a video plays in the chat; anything else is a file.
async function sendLinkedDocument(chatId, buffer, filename, mimeType, inlineImage = false) {
  if (!_sock || !_open) throw notConnected();
  const jid = _gateSelfChat(chatId);
  const shown = inlineImage || require("../playable-video").isPlayable(buffer) ? await shownMedia(buffer, mimeType) : null;
  return movedUnder(remember(await _sock.sendMessage(jid, shown
    || { document: buffer, fileName: filename, mimetype: mimeType || "application/octet-stream" })));
}

// A pin, picture, file or voice note sent while a turn works goes above its
// live message, which moves below it, so what is still being written comes
// last: two map pins once sat under the turn's message with nothing below
// them, read as the whole answer.
async function movedUnder(sentId) {
  await linesBelow();
  return sentId;
}

// A message from elsewhere (a task's answer, a reminder, Pulse, a reply
// copied from the web chat) goes above every live message too.
const sentFromElsewhere = (chatId, message, messageId) => settled().then(() => sendLinkedMessage(chatId, message, messageId)).then(movedUnder);
const replyFromElsewhere = (chatId, reply, messages) => settled().then(() => sendLinkedReply(chatId, reply, messages)).then(movedUnder);

// Watch for the connection row the webapp writes; start or stop to match.
function setup() {
  if (_watchTimer) return;
  const ensure = async () => {
    try {
      const { data, error } = await supabase.from("connections")
        .select("user_id, config, metadata").eq("service", "whatsapp_linked").limit(1);
      // An unavailable database says nothing about whether the user disabled WhatsApp.
      // Logging out here revokes the linked session and forces a fresh phone pairing.
      if (error || !Array.isArray(data)) {
        console.warn("[wa-linked] Could not check connection settings; keeping current session");
        return;
      }
      const row = data?.[0];
      if (row && row.config?.enabled && !_sock && !_starting) {
        await startSocket(row.user_id);
      } else if ((!row || !row.config?.enabled) && _sock) {
        console.log("[wa-linked] disabled; stopping");
        await stopSocket();
      } else if (row?.config?.enabled && row.metadata?.linked && _sock && !row.metadata.welcome?.sentAt) {
        await openConversationIfNew();
        pinShortcuts().catch((e) => console.warn("[wa-linked] shortcuts:", e.message));
      } else if (row?.config?.enabled && row.metadata?.linked && _sock && Date.now() - _pinCheckedAt > PIN_CHECK_MS) {
        // A personal URL claimed later changes the pinned words: pin the new ones.
        _pinCheckedAt = Date.now();
        pinShortcuts().catch((e) => console.warn("[wa-linked] shortcuts:", e.message));
      }
    } catch (_) { /* next tick retries */ }
  };
  _watchTimer = setInterval(ensure, WATCH_INTERVAL_MS);
  require("../sleep-watch").onWake(() => { _unsure = _open; });
  setInterval(() => reopenIfDeaf(Date.now() - QUIET_MS, "for an hour"), 5 * 60 * 1000).unref();
  setInterval(() => { if (_catchingUp) reopenIfDeaf(Date.now() - CATCH_UP_QUIET_MS, "for two minutes before the end of the catch-up"); }, 30 * 1000).unref();
  ensure();
}

module.exports = { setup, sendLinkedMessage: sentFromElsewhere, sendLinkedReply: replyFromElsewhere, sendLinkedAlbum, removeLinkedMessage, liveLine, sendLinkedDocument, sendLinkedVoice, sendLinkedLocation, closeForShutdown, logOut: stopSocket, isOwnChat, sendAsPerson, downloadChatFile, selfChat, mirrorPersonToSelf, markAnswered, sayAside, pinShortcuts, tickCard, editLinkedMessage };
