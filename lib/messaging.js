// lib/messaging.js — sending to the chat apps (Telegram, LINE, WhatsApp as a
// linked device, the web chat) and by email: text, files, places, status lines.

const ctx = require("./context");

// --- Cross-platform file sending ---

async function sendTelegramDocument(chatId, buffer, filename) {
  await ctx.bot.sendDocument(chatId, buffer, {}, { filename });
}

// Deliver a file into web chat over the WebSocket. Web had no case at all in
// sendDocument, so it fell through to the telegram default and tried to send a
// web user's UUID to the Telegram API. That failure is what the user saw as
// "Drive send hit a chat glitch" while asking for a file on the site the
// product actually lives on.
// A file too big to push through the chat's connection goes as a link the
// browser downloads, to a working copy kept a day (lib/file-expiry.js).
async function sendWebDocument(chatId, buffer, filename, mimeType, keptAs = null) {
  try {
    const { sendToUser } = require("./web-chat-ws");
    const MAX_WS_BYTES = 8 * 1024 * 1024;
    if (buffer.length > MAX_WS_BYTES) {
      const { uploadFile, UserStore } = require("../user-store");
      const userId = ctx.activeUserId;
      const id = `att_link_${Date.now()}`;
      const storagePath = await uploadFile(userId, id, buffer, mimeType || "application/octet-stream");
      await (await UserStore.load(userId)).saveAttachment({ id, fileName: filename, description: "Sent in the web chat",
        mediaType: mimeType || "application/octet-stream", storagePath, sizeBytes: buffer.length, direction: "working" });
      sendToUser(chatId, { type: "file", filename, mediaType: mimeType || "application/octet-stream", size: buffer.length, url: `/api/files/${encodeURIComponent(id)}/download`, id: keptAs || id });
      return;
    }
    sendToUser(chatId, {
      type: "file",
      filename,
      mediaType: mimeType || "application/octet-stream",
      size: buffer.length,
      base64: buffer.toString("base64"),
      ...(keptAs ? { id: keptAs } : {}),
    });
  } catch (e) {
    const { sendWebMessage } = require("./platforms/web");
    return sendWebMessage(chatId, `Couldn't attach ${filename} here: ${e.message}`);
  }
}

async function sendDocument(chatId, buffer, filename, mimeType, opts) {
  return sendDocumentToPlatform(ctx.activePlatform || "telegram", chatId, buffer, filename, mimeType, opts);
}

function sendTyping(chatId) {
  // Only Telegram is told each time: the web chat and LINE keep their own, and email and WhatsApp have none to send.
  if (ctx.activePlatform !== "telegram" && ctx.activePlatform) return Promise.resolve();
  return ctx.bot.sendChatAction(chatId, "typing").catch(() => {});
}

// --- Status feedback functions ---

function reactToMessage(chatId, messageId, emoji) {
  try {
    if (ctx.activePlatform === "telegram") {
      ctx.bot.setMessageReaction(chatId, messageId, {
        reaction: [{ type: "emoji", emoji }],
      }).catch(() => {});
    }
  } catch (e) {}
}

function removeReaction(chatId, messageId) {
  try {
    if (ctx.activePlatform === "telegram") {
      return ctx.bot.setMessageReaction(chatId, messageId, { reaction: [] }).catch(() => {});
    }
  } catch (e) {}
  return Promise.resolve();
}

async function sendStatusMessage(chatId, text) {
  try {
    if (ctx.activePlatform === "web") {
      // A status is for someone watching. With no tab open there is no one,
      // and saving it made a passing "Searching…" a permanent message.
      const { hasWebChatConnection, sendToUser } = require("./web-chat-ws");
      if (!hasWebChatConnection(chatId)) return null;
      sendToUser(chatId, { type: "status", content: text });
      return { platform: "web", chatId };
    }

    if (ctx.activePlatform === "telegram") {
      const sent = await ctx.bot.sendMessage(chatId, text);
      return { platform: "telegram", chatId, messageId: sent.message_id };
    }
  } catch (e) {}
  return null;
}

function deleteStatusMessage(statusInfo) {
  if (!statusInfo) return Promise.resolve();
  try {
    if (statusInfo.platform === "telegram") {
      return ctx.bot.deleteMessage(statusInfo.chatId, statusInfo.messageId).catch(() => {});
    }
  } catch (e) {}
  return Promise.resolve();
}

// The step a spoken reply in the web chat says aloud first, in the tool's own
// words, the same the progress line shows (lib/status-feed.js): a table of its
// own here said "Searching your email" for a search of WhatsApp.
function toolStatusText(toolNames, inputs = []) {
  const { getActivityDescription, isHidden } = require("./status-feed");
  for (let i = 0; i < (toolNames || []).length; i++) {
    if (isHidden(toolNames[i])) continue;
    const text = getActivityDescription(toolNames[i], inputs[i] || {});
    if (text) return text;
  }
  return null;
}

// How many pins and files each person has been sent: the chat's turn checks
// whether a step sent them one (lib/engine.js, no handover right after).
const _sent = new Map();
function noteSent(userId) { if (userId) _sent.set(userId, (_sent.get(userId) || 0) + 1); }
const sentCount = (userId) => _sent.get(userId) || 0;

// --- Cross-platform location pin sending ---

async function sendLocation(chatId, lat, lng, name, address) {
  await require("./albums").flush(ctx.activePlatform, chatId);
  switch (ctx.activePlatform) {
    case "telegram": {
      await ctx.bot.sendLocation(chatId, lat, lng);
      break;
    }
    case "whatsapp_linked": {
      const { sendLinkedLocation } = require("./platforms/whatsapp-linked");
      await sendLinkedLocation(chatId, lat, lng, name, address);
      break;
    }
    case "line":
      await require("./platforms/line").sendPlace(chatId, lat, lng, name, address);
      break;
    default: {
      // Anywhere else the caller sends the place as a link.
      throw new Error(`Unsupported platform for location: ${ctx.activePlatform}`);
    }
  }
  noteSent(ctx.activeUserId);
}

function sendText(chatId, text) {
  if (ctx.activePlatform === "email") return require("./assistant-email").send(chatId, text);
  if (ctx.activePlatform === "whatsapp_linked") {
    const { sendLinkedMessage } = require("./platforms/whatsapp-linked");
    return sendLinkedMessage(chatId, text);
  }
  if (ctx.activePlatform === "web") {
    const { sendWebMessage } = require("./platforms/web");
    return sendWebMessage(chatId, text);
  }
  if (ctx.activePlatform === "line") return require("./platforms/line").sendMessage(chatId, text);
  return ctx.bot.sendMessage(chatId, text);
}

// A picture shows as a picture wherever it is sent (a chart for an answer,
// a photo from the person's mail) and a video plays (lib/playable-video.js);
// anything else arrives as a file.
const PICTURE = /^image\/(png|jpeg|gif|webp)$/;

// A file sent is kept, so it can be found, attached or sent again, and goes to
// the other apps (lib/one-chat.js): with the turn when a chat turn sent it, so
// the conversation shows it when looked back on, and at once when anything
// else did, as a message sent on its own does (sendToPlatform). A task started
// in the web chat sent its sales order there alone and told WhatsApp it was
// "above"; never kept, the PDF could not be added to the draft it was made
// for either. attachmentId: it is kept already. Returns the id it is kept
// under, or null.
async function sendDocumentToPlatform(platform, chatId, buffer, filename, mimeType, { attachmentId = null, madeFrom = null, shows = null } = {}) {
  if (require("./playable-video").isPlayable(buffer)) mimeType = "video/mp4";
  const userId = ctx.activeUserId, said = ctx.currentAsk && userId && ctx.currentAsk[userId];
  let id = attachmentId;
  const keep = () => {
    if (id || !userId || !Buffer.isBuffer(buffer)) return;
    try {
      const ext = (String(filename).match(/\.([a-z0-9]{1,8})$/i) || [, String(mimeType || "").split("/")[1] || "bin"])[1].toLowerCase();
      id = require("./attachments").saveAttachment(userId, { buffer, fileName: filename, mediaType: mimeType, ext, isImage: PICTURE.test(mimeType || ""), direction: "chat" }, `Sent in the chat: ${filename}`);
    } catch (e) { console.warn(`[messaging] ${filename} not kept for the conversation: ${e.message}`); }
  };
  // The web chat is told its id, so it can be asked about as soon as it shows;
  // LINE links to it where it can't show it.
  if (platform === "web" || platform === "line") keep();
  await sendShown(platform, chatId, buffer, filename, mimeType, id);
  noteSent(ctx.activeUserId);
  if (userId && Buffer.isBuffer(buffer)) {
    keep();
    const oneChat = require("./one-chat");
    if (!oneChat.turnsOwn(userId)) oneChat.fileElsewhere(userId, platform, { buffer, filename, mimeType, id });
    else if (said) oneChat.noteFile(userId, said, { buffer, filename, mimeType, id, ...(madeFrom ? { madeFrom: String(madeFrom).slice(0, 1200) } : {}), ...(shows ? { shows: String(shows).slice(0, 800) } : {}) });
  }
  return id || null;
}

// Pictures and videos for a chat app gather for a moment, so several go as one
// album (lib/albums.js); anything else goes at once, after what was gathering.
// Not waited for, or a tool sending one could never be followed by the next:
// an app that can't be reached says so before, and one lost after is said.
const ALBUM = /^(image\/(png|jpeg)|video\/mp4)$/;
async function sendShown(platform, chatId, buffer, filename, mimeType, id = null) {
  const albums = require("./albums");
  const small = buffer && buffer.length <= 5 * 1024 * 1024;
  if (!["telegram", "whatsapp_linked"].includes(platform) || !ALBUM.test(mimeType || "") || !small) {
    await albums.flush(platform, chatId);
    return sendDocumentOnly(platform, chatId, buffer, filename, mimeType, id);
  }
  if (platform === "whatsapp_linked" && !require("./platforms/whatsapp-linked").selfChat()) throw Object.assign(new Error("WhatsApp (linked) is not connected"), { notSent: true });
  const album = platform === "telegram"
    ? (items) => ctx.bot.sendMediaGroup(chatId, items.map((i) => ({ type: i.mimeType === "video/mp4" ? "video" : "photo", media: i.buffer, fileOptions: { filename: i.filename, contentType: i.mimeType } })))
    : (items) => require("./platforms/whatsapp-linked").sendLinkedAlbum(chatId, items);
  albums.add(platform, chatId, { buffer, filename, mimeType, alone: () => sendDocumentOnly(platform, chatId, buffer, filename, mimeType) }, album)
    .catch((e) => {
      console.error(`[messaging] ${filename} not sent: ${e.message}`);
      sendToPlatformOnly(platform, chatId, `${filename} didn’t send. Ask me to send that again.`).catch(() => {});
    });
}

async function sendDocumentOnly(platform, chatId, buffer, filename, mimeType, id = null) {
  const picture = PICTURE.test(mimeType || "");
  if (platform === "email") return require("./assistant-email").send(chatId, "", { filename, contentType: mimeType, content: buffer.toString("base64") });
  if (platform === "dashboard") return null; // Dashboard polls for results
  switch (platform) {
    case "telegram":
      if (picture) return ctx.bot.sendPhoto(chatId, buffer, {}, { filename, contentType: mimeType });
      if (require("./playable-video").isPlayable(buffer)) {
        const { seconds, ...shape } = require("./playable-video").shapeOf(buffer);
        return ctx.bot.sendVideo(chatId, buffer, { supports_streaming: true, ...shape, ...(seconds ? { duration: seconds } : {}) }, { filename, contentType: "video/mp4" });
      }
      return sendTelegramDocument(chatId, buffer, filename);
    case "whatsapp_linked": {
      const { sendLinkedDocument } = require("./platforms/whatsapp-linked");
      return sendLinkedDocument(chatId, buffer, filename, mimeType, picture);
    }
    case "line":
      return require("./platforms/line").sendFile(chatId, buffer, filename, mimeType, id);
    case "web":
      return sendWebDocument(chatId, buffer, filename, mimeType, id);
    default:
      console.warn(`sendDocumentToPlatform: unknown platform "${platform}"`);
  }
}

// A message Closedhand sends on its own (Pulse, a finished task, a
// reminder) shows in the web chat and their own WhatsApp chat both
// (lib/one-chat.js). A chat turn's own sends are passed on when it ends.
// options.copy: text a tap copies, where the chat app can offer it (a
// button on Telegram and LINE, named by copyLabel); elsewhere the message alone goes.
async function sendToPlatform(platform, chatId, message, options = {}) {
  const sent = await sendToPlatformOnly(platform, chatId, message, options);
  const userId = ctx.activeUserId;
  if (userId && !require("./one-chat").turnsOwn(userId)) {
    try { require("./one-chat").sentElsewhere(userId, platform, require("./stock-phrases").noStockPhrases(require("./plain-dashes").noEmDashes(message))); } catch (_) { /* the send itself went */ }
  }
  return sent;
}

async function sendToPlatformOnly(platform, chatId, message, options = {}) {
  // As a reply is finished (engine.js): no emdashes or stock phrases, and in
  // a chat app a table goes as lines (lib/chat-tables.js).
  // A choices mark (lib/choices.js) never reaches anyone from here: a message sent on its own has no poll.
  // The table as a picture where one reads well (lib/answer-pictures.js).
  const whole = require("./stock-phrases").noStockPhrases(require("./plain-dashes").noEmDashes(require("./choices").take(message).text));
  message = require("./chat-tables").flatten(whole, platform);
  await require("./albums").flush(platform, chatId);
  const drawn = require("./chat-tables").CHAT_APPS.has(platform) && require("./chat-tables").hasTable(whole)
    ? (await require("./answer-pictures").forText(whole, platform).catch(() => null))?.messages || null : null;
  if (platform === "email") return require("./assistant-email").send(chatId, message);
  // A saved agent set to send its results by email: to the person's own inbox,
  // from their own account. The destination carries the agent's name as subject.
  if (platform === "own_email") return require("./own-email").sendToSelf(chatId, message);
  if (platform === "dashboard") return null; // Dashboard polls for results
  switch (platform) {
    case "telegram": {
      if (drawn) return (await require("./platforms/telegram").sendReply(chatId, message, { messages: drawn }))?.message_id || null;
      const chunks = require("./split-text").splitText(message, 4000);
      for (const chunk of chunks.slice(0, -1)) await ctx.bot.sendMessage(chatId, chunk);
      const copy = options.copy ? { reply_markup: { inline_keyboard: [[{ text: options.copyLabel || "Copy code", copy_text: { text: String(options.copy) } }]] } } : undefined;
      const tgResult = await ctx.bot.sendMessage(chatId, chunks.at(-1), copy);
      return tgResult?.message_id || null;
    }
    case "whatsapp_linked": {
      const { sendLinkedMessage, sendLinkedReply } = require("./platforms/whatsapp-linked");
      return drawn ? await sendLinkedReply(chatId, message, drawn) : await sendLinkedMessage(chatId, message);
    }
    case "line": {
      const line = require("./platforms/line");
      if (drawn) await line.sendReply(chatId, message, { messages: drawn });
      // A code is waited for: it goes at once, whatever else is being written.
      else await line.sendMessage(chatId, message, { copy: options.copy || null, copyLabel: options.copyLabel, now: !!options.copy });
      return null;
    }
    case "web": {
      const { sendWebMessage } = require("./platforms/web");
      await sendWebMessage(chatId, message);
      return null;
    }
    default:
      console.warn(`Pulse: unknown platform "${platform}"`);
      return null;
  }
}

async function pinMessage(platform, chatId, messageId) {
  try {
    if (platform !== "telegram") return { pinned: false };
    await ctx.bot.pinChatMessage(chatId, messageId, { disable_notification: true });
    return { pinned: true };
  } catch (e) {
    console.error(`pinMessage (${platform}):`, e.message);
    return { pinned: false, error: e.message };
  }
}

async function unpinMessage(platform, chatId, messageId) {
  try {
    if (platform !== "telegram") return { unpinned: false };
    await ctx.bot.unpinChatMessage(chatId, { message_id: messageId });
    return { unpinned: true };
  } catch (e) {
    console.error(`unpinMessage (${platform}):`, e.message);
    return { unpinned: false, error: e.message };
  }
}


module.exports = {
  sentCount,
  sendTyping, sendText, sendToPlatform,
  sendDocument, sendDocumentToPlatform, sendDocumentOnly, sendLocation,
  reactToMessage, removeReaction, sendStatusMessage, deleteStatusMessage, toolStatusText,
  pinMessage, unpinMessage,
};
