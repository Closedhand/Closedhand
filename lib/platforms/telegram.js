// lib/platforms/telegram.js — Telegram bot message handler

const https = require("https");
const ctx = require("../context");
const { queueUserMessage } = ctx;
const { UserStore, getUserByPlatform } = require("../../user-store");
const { saveStore, swapToCloudStore, cleanupUserContext } = require("../storage");
const { getConversation } = require("../conversation");
const { queuedAsk, ask } = require("../engine");
const { reactToMessage, removeReaction } = require("../messaging");
const { StatusFeed, createEditInPlaceRenderer } = require("../status-feed");
const { downloadTelegramFile, together } = require("../files");
const { removeKeyboard } = require("../location");
const { transcribeAudio } = require("../voice");
const { handleOnboardingMessage } = require("../onboarding");
const { peek } = require("../log-text");
const { inTheirLanguage } = require("../in-their-language");

// Telegram sends an album as separate messages that share a media_group_id.
// Buffer them briefly so the set arrives as one question: without this each
// photo becomes its own turn and the model never sees them together.
const _tgAlbumBuffer = {}; // "chatId:groupId" -> { files (downloads, in the order sent), caption, timer, msgIds, sentAt }
const ALBUM_DEBOUNCE_MS = 2500;

// Helper: create StatusFeed opts for Telegram chat
// sentAt: when the message was sent, so an answer can say it waited while
// Closedhand was offline (lib/away.js).
function createTelegramStatusOpts(chatId, sentAt) {
  const feed = new StatusFeed(createEditInPlaceRenderer(chatId, "telegram", {
    sendFn: async (cid, text) => {
      const sent = await ctx.bot.sendMessage(cid, text);
      return { platform: "telegram", chatId: cid, messageId: sent.message_id };
    },
    editFn: async (info, text) => {
      await ctx.bot.editMessageText(text, { chat_id: info.chatId, message_id: info.messageId });
    },
    deleteFn: async (info) => {
      await ctx.bot.deleteMessage(info.chatId, info.messageId).catch(() => {});
    },
  }));

  // The reply shows as it is written, as Telegram's own draft: it changes in
  // place, and goes by itself when the reply is sent.
  const draftId = 1 + Math.floor(Math.random() * 2 ** 31 - 1);
  let streamBuffer = "", streamTimer = null, streamGoing = null, over = false;
  const STREAM_INITIAL_THRESHOLD = 50; // characters before it first shows
  const STREAM_INTERVAL = 500; // ms between changes
  async function flushStream() {
    if (streamGoing || over) return;
    // What is shown is not yet the reply: it ends in an ellipsis, and a
    // follow-on break shows as a paragraph.
    const text = streamBuffer && require("../reply-as-written").shownSoFar(streamBuffer).slice(0, 4000) + " …";
    streamGoing = ctx.bot.showDraft(chatId, draftId, text).catch(() => {}); // the reply itself still comes
    await streamGoing;
    streamGoing = null;
  }

  const extras = {}; // what goes with the reply (sendReply)
  return {
    extras,
    opts: {
      ...(sentAt ? { sentAt } : {}),
      onPicture(messages) { extras.messages = messages; },
      onCards(cards) { extras.cards = cards; },
      onChoices(options) { extras.choices = options; },
      onToolStart(toolNames) {},
      onStatusEvent(event) { feed.emit(event); },
      // What was written was not the reply (lib/reply-as-written.js): its
      // place says "Thinking…" again.
      onStreamReset() {
        const shown = streamBuffer.length >= STREAM_INITIAL_THRESHOLD;
        streamBuffer = "";
        if (streamTimer) { clearTimeout(streamTimer); streamTimer = null; }
        if (shown) flushStream();
      },
      onStreamToken(token) {
        streamBuffer += token;
        if (streamBuffer.length < STREAM_INITIAL_THRESHOLD || streamTimer) return;
        streamTimer = setTimeout(() => { streamTimer = null; flushStream(); }, STREAM_INTERVAL);
      },
    },
    // Waits for a draft on its way, which would show again after the reply.
    async cleanup() {
      feed.clear();
      over = true;
      if (streamTimer) clearTimeout(streamTimer);
      await Promise.race([streamGoing, new Promise((r) => setTimeout(r, 2000).unref?.())]);
    },
  };
}

const TELEGRAM_TOKEN = () => process.env.TELEGRAM_BOT_TOKEN || require("../config").getConfCached("TELEGRAM_BOT_TOKEN");

// Whatever Closedhand sends in a chat goes above a background task's line
// there, which moves below it (lib/task-line.js below), so what is still coming
// stays last, as in linked WhatsApp. The line's own messages go by .raw.
const SENDS = ["sendMessage", "sendPhoto", "sendDocument", "sendLocation", "sendVoice", "sendAudio", "sendVideo", "sendMediaGroup"];
function keepTaskLinesLast(bot) {
  for (const name of SENDS) {
    if (typeof bot[name] !== "function" || bot[name].raw) continue;
    const send = bot[name].bind(bot);
    // Telegram says how long to wait when too much is sent at once: waited
    // for, and sent, rather than lost.
    const raw = (...args) => send(...args).catch(async (e) => {
      const wait = Number(e?.response?.body?.parameters?.retry_after);
      if (!(wait > 0 && wait <= 60)) throw e;
      await new Promise((r) => setTimeout(r, wait * 1000));
      return send(...args);
    });
    const sent = async (chatId, ...rest) => {
      const out = await raw(chatId, ...rest);
      await require("../task-line").below("telegram", chatId).catch(() => {});
      return out;
    };
    sent.raw = raw;
    bot[name] = sent;
  }
}

// A turn's reply, the one way every kind of message is answered: the words,
// with their picture when there is one (lib/answer-pictures.js), options to
// pick from as buttons under it (lib/choices.js), and a contact it gives as
// one to call or save (lib/native-cards.js). replyTo: the message it answers,
// after a catch-up card. Returns the last message sent.
async function sendReply(chatId, reply, { messages = null, choices = null, cards = [], replyTo = null } = {}) {
  const follow = require("../follow-on");
  const list = messages || (follow.parts(reply).length > 1 ? follow.parts(reply).map((text) => ({ text })) : [{ text: reply }]);
  let first = true, last = null;
  for (const [i, m] of list.entries()) {
    if (i) await new Promise((r) => setTimeout(r, follow.GAP_MS));
    const options = { ...(first && replyTo ? { reply_to_message_id: replyTo, allow_sending_without_reply: true } : {}),
      ...(choices && i === list.length - 1 ? { choices } : {}) };
    if (m.png) {
      try {
        last = await ctx.bot.sendPhoto(chatId, m.png, { ...options, ...(m.text ? { caption: m.text } : {}) }, { filename: "answer.png", contentType: "image/png" });
      } catch (e) {
        // The words say it all without it.
        console.warn(`[telegram] picture not sent, its words instead: ${e.message}`);
        const words = require("../answer-pictures").wordsLeft(reply, list, i).map((text) => ({ text }));
        return sendReply(chatId, reply, { messages: words.length ? words : [{ text: reply }], choices, cards, replyTo: first ? replyTo : null });
      }
    } else {
      const chunks = require("../split-text").splitText(m.text, 4000);
      for (const [n, chunk] of chunks.entries()) {
        const with_ = n === chunks.length - 1 ? options : first ? { ...options, choices: undefined } : {};
        last = await ctx.bot.sendMessage(chatId, chunk, with_);
        first = false;
      }
    }
    first = false;
  }
  for (const c of cards || []) {
    if (c.type !== "contact") continue; // Telegram has no event of its own
    await ctx.bot.sendContact(chatId, c.tel, c.name, { vcard: require("../native-cards").vcard(c) }).catch((e) => console.warn(`[telegram] contact not sent: ${e.message}`));
  }
  return last;
}

// Pictures sent together (an album) come as a message each: gathered as they
// arrive, in the order sent, and sent on as one, in a turn of their own that
// joins a reply running as words do (lib/fold-in.js). Gathered in each
// picture's own turn, they waited for that reply to finish before they could.
function gatherAlbum(userId, chatId, msg) {
  reactToMessage(chatId, msg.message_id, "🤔");
  const key = `${chatId}:${msg.media_group_id}`;
  if (!_tgAlbumBuffer[key]) _tgAlbumBuffer[key] = { files: [], caption: null, timer: null, msgIds: [], sentAt: 0 };
  const batch = _tgAlbumBuffer[key];
  const got = downloadTelegramFile(msg.photo[msg.photo.length - 1].file_id);
  got.catch(() => {});
  batch.files.push(got);
  batch.msgIds.push(msg.message_id);
  batch.sentAt = msg.date * 1000;
  if (msg.caption) batch.caption = msg.caption; // Telegram puts it on one photo only
  if (batch.timer) clearTimeout(batch.timer);
  batch.timer = setTimeout(() => {
    delete _tgAlbumBuffer[key];
    const pictures = Promise.all(batch.files.map((f) => f.catch(() => null))).then(together);
    queueUserMessage(userId, async () => {
      const userStore = await UserStore.load(userId);
      swapToCloudStore(userStore, userId, chatId);
      ctx.activePlatform = "telegram";
      let cleanup = () => {};
      try {
        const combined = await pictures;
        if (!combined) throw new Error("none of the pictures downloaded");
        // Taken into the reply running when they came, which answered them.
        if (ctx.foldedIn) return;
        const status = createTelegramStatusOpts(chatId, batch.sentAt);
        cleanup = status.cleanup;
        const albumResponse = await queuedAsk(userId, batch.caption, combined, chatId, status.opts);
        if (!albumResponse) return;
        await status.cleanup();
        await sendReply(chatId, albumResponse, { ...status.extras, replyTo: status.opts.caughtUp ? batch.msgIds[0] : null });
      } catch (e) {
        console.error(`[Telegram] Album error for ${chatId}:`, e.message);
        await ctx.bot.sendMessage(chatId, "Couldn't read those images. Try sending them again?").catch(() => {});
      } finally {
        for (const mid of batch.msgIds) removeReaction(chatId, mid).catch(() => {});
        cleanup();
        cleanupUserContext();
      }
    }, { platform: "telegram", chatId, file: pictures, caption: batch.caption }).catch(() => {});
  }, ALBUM_DEBOUNCE_MS);
}

// A turn for something sent, and its reply. as: how it is asked.
async function answer(userId, text, fileData, chatId, msg, as = queuedAsk) {
  const status = createTelegramStatusOpts(chatId, msg.date * 1000);
  let response;
  try { response = as === ask ? await ask(userId, text, fileData, chatId, false, status.opts) : await queuedAsk(userId, text, fileData, chatId, status.opts); }
  finally { removeReaction(chatId, msg.message_id).catch(() => {}); await status.cleanup(); }
  // Nothing to say (waiting for their location, or handed to a task).
  if (!response) return null;
  await sendReply(chatId, response, { ...status.extras, replyTo: status.opts.caughtUp ? msg.message_id : null });
  return response;
}

// Telegram's own limit on what a bot may fetch.
const MOST = 20 * 1024 * 1024;
const TOO_BIG = "Telegram only lets me fetch files up to 20 MB, and that one is bigger. Send that in the web chat and I can open it.";

// The last thing they typed, so putting it right is noticed: an edit of it is
// read as a correction. Telegram also calls a link's preview arriving an
// edit, with the same words.
const _typed = new Map(); // chatId -> { id, text }

// Only what the person writes is a message. Telegram's own notes about the
// chat (a pin, a timer, someone joining) are not anyone writing, and nothing
// the bot did is its owner talking: its own pin came back as a message from a
// stranger, and was refused in the person's chat (2026-12-10).
const CHAT_NOTES = new Set(["pinned_message", "message_auto_delete_timer_changed", "new_chat_members", "left_chat_member",
  "new_chat_title", "new_chat_photo", "delete_chat_photo", "group_chat_created", "supergroup_chat_created", "channel_chat_created",
  "migrate_from_chat_id", "migrate_to_chat_id", "video_chat_started", "video_chat_ended", "video_chat_participants_invited",
  "video_chat_scheduled", "chat_invite_link", "chat_member_updated", "message_reaction"]);
function written(msg, meta) {
  return !!msg.from && !msg.from.is_bot && !CHAT_NOTES.has(meta?.type);
}

function setup() {
  keepTaskLinesLast(ctx.bot);
  const onMessage = async (msg, meta) => {
    if (!written(msg, meta)) return;
    ctx.pollingErrors = 0;
    const chatId = msg.chat.id;
    // Their message too: a task's line still going moves below it.
    require("../task-line").below("telegram", chatId).catch(() => {});
    const telegramUserId = msg.from.id.toString();

    // 1:1 only. Without this, a group
    // containing a linked user would load their full private context (recall,
    // facts, conversation) and answer into the room, with nothing but model
    // discretion between their 1:1 history and everyone present. If groups
    // ever become a real feature, they need structural context separation
    // first, not an open door here.
    if (msg.chat.type && msg.chat.type !== "private") return;

    // Only the person who opened the bot from setup's link claims it (/start
    // with its secret); strangers get one polite refusal.
    const access = require("../access");
    const verdict = await access.checkSenderAccess("telegram", telegramUserId, msg.text);
    if (!verdict.allowed) {
      access.sendRefusal("telegram", telegramUserId, verdict, (text) => ctx.bot.sendMessage(chatId, text));
      return;
    }

    // === USER IDENTIFICATION (Supabase lookup) ===
    const user = await getUserByPlatform("telegram", telegramUserId);
    const userId = user.id;
    if (verdict.claim) await access.spendClaim("telegram").catch((e) => console.error("[access] the claim was not cleared:", e.message));

    // Reply context: Telegram gives us the full replied-to message
    let replyContext = null;
    let replyFileData = null;
    if (msg.reply_to_message) {
      const replied = msg.reply_to_message;
      // One with no words is still what they are replying to.
      const thing = replied.photo ? "a picture" : replied.video ? "a video" : replied.voice ? "a voice note" : replied.document ? "a file" : null;
      replyContext = replied.text || replied.caption || (thing ? `(${thing})` : null);
      // The picture or file replied to comes with the words, as WhatsApp's
      // does (lib/whatsapp-quote.js quotedFile).
      const held = replied.photo && replied.photo.length ? replied.photo[replied.photo.length - 1] : replied.animation ? null : replied.document;
      if (held && Number(held.file_size || 0) <= MOST) {
        try {
          const fd = await downloadTelegramFile(held.file_id);
          // One of a kind Closedhand does not open leaves the reply as it was.
          if (fd && require("../upload-types").acceptChatFile(fd)) replyFileData = fd;
        } catch (e) {}
      }
    }

    // A voice note is heard as it arrives, so a reply running can take it in
    // as it does typed words, and a second straight after it follows on from
    // it (lib/fold-in.js). Its own turn reads the same words.
    const sound = msg.voice || msg.audio;
    if (!msg.text && sound?.file_size > MOST) return void ctx.bot.sendMessage(chatId, TOO_BIG).catch(() => {});
    if (msg.text) _typed.set(chatId, { id: msg.message_id, text: msg.text });
    const heard = !msg.text && sound ? (async () => {
      reactToMessage(chatId, msg.message_id, "🤔");
      const file = await ctx.bot.getFile(sound.file_id);
      const fileUrl = `https://api.telegram.org/file/bot${TELEGRAM_TOKEN()}/${file.file_path}`;
      const audioBuffer = await new Promise((resolve, reject) => {
        https.get(fileUrl, (res) => {
          const chunks = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => resolve(Buffer.concat(chunks)));
          res.on("error", reject);
        }).on("error", reject);
      });
      console.log(`Voice message received (${(audioBuffer.length / 1024).toFixed(1)}KB, ${file.file_path.split(".").pop().toLowerCase()})`);
      const transcript = await transcribeAudio(audioBuffer, { userId });
      console.log(`Transcribed: ${peek(transcript)}`);
      return transcript;
    })() : null;
    heard?.catch(() => {});

    // A picture or a file is fetched, and a pin looked up, as it arrives, as a
    // voice note is heard, so a reply running can take it in (lib/fold-in.js):
    // what is sent in a burst is one thing said, whatever it is. Its own turn
    // uses the same. Pictures sent together go as one (gatherAlbum). A pin
    // answering a question that waited on it replays that question in a turn
    // of its own.
    if (msg.photo && msg.media_group_id) { gatherAlbum(userId, chatId, msg); return; }
    // A contact is read like anything typed; a video, a round video message
    // and a moving picture are files, and a sticker is a picture (its still
    // one, when it moves).
    if (msg.contact) msg = { ...msg, text: require("../native-cards").contactWords([{ name: [msg.contact.first_name, msg.contact.last_name].filter(Boolean).join(" "),
      vcard: msg.contact.vcard || `TEL:${msg.contact.phone_number}` }]) };
    const moving = msg.video || msg.video_note || msg.animation;
    if (moving) msg = { ...msg, document: moving };
    if (msg.sticker) {
      const still = msg.sticker.is_animated || msg.sticker.is_video ? msg.sticker.thumbnail || msg.sticker.thumb : msg.sticker;
      if (still) msg = { ...msg, photo: [still], caption: `(sent a sticker${msg.sticker.emoji ? ` ${msg.sticker.emoji}` : ""})` };
    }
    const fetched = msg.photo || msg.document ? (async () => {
      reactToMessage(chatId, msg.message_id, "🤔");
      return downloadTelegramFile(msg.photo ? msg.photo[msg.photo.length - 1].file_id : msg.document.file_id);
    })() : null;
    fetched?.catch(() => {});
    const pin = msg.location && !ctx.pendingLocationRequests?.[userId] ? require("../location").placeOf(msg.location.latitude, msg.location.longitude) : null;
    pin?.catch(() => {});

    // Queue entire message processing per-user to prevent race conditions
    queueUserMessage(userId, async () => {
    const userStore = await UserStore.load(userId);
    swapToCloudStore(userStore, userId, chatId);
    ctx.activePlatform = "telegram";
    require("../workspace-cache").maybeRefreshOnSessionStart(userStore, userId);

    try {

    // Conversational onboarding for new users
    if (!ctx.store.facts["_onboarded"] && msg.text && !msg.text.startsWith("/")) {
      await handleOnboardingMessage(userId, chatId, msg.text, { platformName: msg.from?.first_name || null, here: "Telegram", apps: await require("../one-chat").linkedApps(userId) });
      // Introductions done: now the pinned dashboard link and shortcuts.
      if ((ctx.activeUserStore?.profile?.settings || {}).onboarding_step === "done") {
        setTimeout(() => require("../telegram-shortcuts").keepShortcuts(), 1500);
      }
      return;
    }

    // Handle photos
    if (msg.photo) {
      const fileData = await fetched.catch(() => null);

      if (!fileData) {
        removeReaction(chatId, msg.message_id).catch(() => {});
        ctx.bot.sendMessage(chatId, "Couldn't download that image. Try again?");
        return;
      }
      // Taken into the reply running when it came, which answered it.
      if (ctx.foldedIn) { removeReaction(chatId, msg.message_id).catch(() => {}); return; }
      ctx.bot.sendChatAction(chatId, "typing");

      await answer(userId, msg.caption || null, fileData, chatId, msg);
      return;
    }

    // Handle documents (PDFs, text files, spreadsheets, etc.)
    if (msg.document) {
      const fileData = await fetched.catch(() => null);

      if (!fileData && msg.document.file_size > MOST) {
        removeReaction(chatId, msg.message_id).catch(() => {});
        ctx.bot.sendMessage(chatId, TOO_BIG);
        return;
      }

      if (!fileData) {
        removeReaction(chatId, msg.message_id).catch(() => {});
        ctx.bot.sendMessage(chatId, "Couldn't download that file. Try again?");
        return;
      }
      // Taken into the reply running when it came, which answered it.
      if (ctx.foldedIn) { removeReaction(chatId, msg.message_id).catch(() => {}); return; }
      ctx.bot.sendChatAction(chatId, "typing");

      // A kind Closedhand does not read (a program, say) is refused in
      // queuedAsk, by what the file holds, before it is kept or read.
      await answer(userId, msg.caption || null, fileData, chatId, msg);
      return;
    }

    // Handle location sharing (Telegram location pin)
    if (msg.location) {
      const { placeOf, keepPosition, positionShared } = require("../location");
      const saved = keepPosition(await (pin || placeOf(msg.location.latitude, msg.location.longitude)));
      // Taken into the reply running when it came, which answered from it.
      if (ctx.foldedIn) return;
      ctx.bot.sendChatAction(chatId, "typing");
      const locationName = saved.name;
      console.log("Location saved from a shared position.");

      // Check if there's a pending request waiting for location
      const pending = ctx.pendingLocationRequests[userId];
      if (pending) {
        delete ctx.pendingLocationRequests[userId];
        // Remove the keyboard and replay the original message
        await removeKeyboard(chatId, `📍 Got it: ${locationName}`);
        ctx.bot.sendChatAction(chatId, "typing");
        // Pop the stale conversation entry from the failed attempt
        const conversation = getConversation(userId);
        if (conversation.length > 0 && conversation[conversation.length - 1].role === "user") {
          conversation.pop();
        }
        saveStore();
        await answer(userId, pending.originalMessage, null, chatId, msg, ask);
      } else {
        // Location share without pending request
        await removeKeyboard(chatId, `📍 Location saved: ${locationName}`);
        await answer(userId, positionShared(saved), null, chatId, msg, ask);
      }
      return;
    }

    // Handle voice reply preference toggle (intercept before the LLM)
    if (msg.text && /^voice\s+replies?\s+(on|off)$/i.test(msg.text.trim())) {
      const pref = /on$/i.test(msg.text.trim()) ? "on" : "off";
      ctx.store.facts["_voice_reply_pref"] = pref;
      const { saveStore } = require("../storage");
      saveStore();
      await ctx.bot.sendMessage(chatId, pref === "on" ? "Voice replies turned on. I'll respond to your voice messages with voice notes." : "Voice replies turned off. I'll respond with text.");
      return;
    }

    if (!msg.text) {
      // Handle voice messages and audio
      if (heard) {
        ctx.bot.sendChatAction(chatId, "typing");
        try {
          const transcript = await heard;
          // Taken into the reply running when it came, which answered it.
          if (ctx.foldedIn || (ctx.quickSaid && !ctx.quickAlsoWork)) {
            await queuedAsk(userId, transcript, null, chatId, {});
            removeReaction(chatId, msg.message_id).catch(() => {});
            return;
          }

          const { opts, cleanup, extras } = createTelegramStatusOpts(chatId, msg.date * 1000);

          // Process transcription as if user typed it
          const response = await queuedAsk(userId, transcript, null, chatId, opts);
          removeReaction(chatId, msg.message_id).catch(() => {});
          await cleanup();

          if (!response) return; // Waiting for location

          const voicePref = ctx.store.facts["_voice_reply_pref"];
          const { isTtsAvailable } = require("../services/tts");
          const ttsReady = isTtsAvailable() && response.length < 4000;

          const sendTextReply = (r) => sendReply(chatId, r, { ...extras, replyTo: opts.caughtUp ? msg.message_id : null });

          if (voicePref === "on" && ttsReady) {
            try {
              // The connected voice when one is on, else the built-in one.
              const { speak, replyFileName } = require("../voice-connections");
              const voice = await speak(response);
              if (!voice) throw new Error("no voice available");
              if (voice.voiceNote) await ctx.bot.sendVoice(chatId, voice.buffer);
              else await ctx.bot.sendAudio(chatId, voice.buffer, {}, { filename: replyFileName(voice.mimeType), contentType: voice.mimeType });
            } catch (ttsErr) {
              console.error("[Telegram] TTS failed, sending text:", ttsErr.message);
              await sendTextReply(response);
            }
          } else {
            await sendTextReply(response);
            if (!voicePref && ttsReady) {
              ctx.store.facts["_voice_reply_pref"] = "asked";
              const { saveStore } = require("../storage");
              saveStore();
              await ctx.bot.sendMessage(chatId, "I can reply to voice messages with voice messages too. Say \"voice replies on\" to try it, or \"voice replies off\" to keep text only.");
            }
          }
        } catch (e) {
          removeReaction(chatId, msg.message_id).catch(() => {});
          console.error("Voice transcription error:", e.message);
          ctx.bot.sendMessage(chatId, `Couldn't transcribe that voice message: ${e.message}`);
        }
        return;
      }

      ctx.bot.sendMessage(chatId, "I can handle text, pictures, videos, voice messages, files, contacts and locations.");
      return;
    }

    // "/start", or "/start hello" from the link at the end of setup.
    if (/^\/start(\s|$)/.test(msg.text || "")) {
      // Kick off onboarding if not done yet
      if (!ctx.store.facts["_onboarded"]) {
        await handleOnboardingMessage(userId, chatId, "/start", { platformName: msg.from?.first_name || null, here: "Telegram", apps: await require("../one-chat").linkedApps(userId) });
        return;
      }

      // Introduced already, here or on another chat app: same assistant,
      // here too, rather than a list of settings. The pinned dashboard link
      // and shortcuts follow.
      await ctx.bot.sendMessage(chatId, require("../onboarding").hereTooLine("Telegram"));
      setTimeout(() => require("../telegram-shortcuts").keepShortcuts(), 1500);
      return;
    }

    // Pending confirmations are intercepted inside queuedAsk (single chokepoint)

    // The thinking mark once the wait is long enough to notice, as WhatsApp's
    // (lib/live-message.js THINK_AFTER_MS): a quick reply just arrives.
    let replied = false;
    const thinking = setTimeout(() => { if (!replied) reactToMessage(chatId, msg.message_id, "🤔"); }, require("../live-message").THINK_AFTER_MS);
    ctx.bot.sendChatAction(chatId, "typing");

    // A forward is marked as one, with who wrote it, as WhatsApp's are.
    let userText = (msg.forward_origin || msg.forward_date || msg.forward_from || msg.forward_from_chat)
      ? require("../forwarded").tagForwarded(msg.text, require("../forwarded").telegramWriter(msg)) : msg.text;
    // Prepend reply context if user is replying to a specific message
    if (replyContext) {
      userText = `[Replying to: "${replyContext.substring(0, 300)}"]\n\n${userText}`;
    }

    const statusOpts = createTelegramStatusOpts(chatId, msg.date * 1000);
    // Answered already (a no's line, lib/confirmation.js noLine): no thinking mark.
    const shown = statusOpts.opts.onStatusEvent;
    statusOpts.opts.onStatusEvent = (event) => { if (event.type === "quiet") { replied = true; clearTimeout(thinking); } shown(event); };

    const response = await queuedAsk(userId, userText, replyFileData, chatId, statusOpts.opts).finally(() => { replied = true; clearTimeout(thinking); });

    removeReaction(chatId, msg.message_id).catch(() => {});
    await statusOpts.cleanup();

    // Nothing to send: waiting for their location, or handed to a task whose
    // line says it is still coming.
    if (!response) return;
    // After a catch-up card (lib/one-chat.js) the answer replies to their
    // message, so it plainly answers that.
    await sendReply(chatId, response, { ...statusOpts.extras, replyTo: statusOpts.opts.caughtUp ? msg.message_id : null });

    } finally {
      cleanupUserContext();
    }
    }, msg.text && replyFileData ? { platform: "telegram", chatId, file: Promise.resolve(replyFileData), text: msg.text, caption: msg.text, shown: { platform: "telegram", text: msg.text } }
      : msg.text ? { text: msg.text, platform: "telegram", chatId } : heard ? { platform: "telegram", chatId, heard }
      : fetched ? { platform: "telegram", chatId, file: fetched, caption: msg.caption || null }
      : pin ? { platform: "telegram", chatId, pin }
      : msg.location ? { platform: "telegram", chatId, own: true } : {}); // end queueUserMessage
  };
  ctx.bot.on("message", onMessage);
  ctx.bot.on("edited_message", (msg) => {
    const was = _typed.get(msg.chat?.id);
    if (!msg.text || was?.id !== msg.message_id || was.text === msg.text) return;
    onMessage({ ...msg, date: msg.edit_date || msg.date, text: `(My last message should say:) ${msg.text}` }, {}).then(() => _typed.set(msg.chat.id, { id: msg.message_id, text: msg.text }))
      .catch((e) => console.error("[telegram] edit:", e.message));
  });

  // A tap that answers as typing its words would (lib/taps.js), as a 👍 and a
  // poll do in WhatsApp: a turn of the chat's own. The button tapped stays,
  // ticked, so the chat shows what was answered; the others go.
  ctx.bot.on("callback_query", async (q) => {
    const m = String(q.data || "").match(/^tap:(?:done|([\w-]{12}):(\d))$/);
    const card = q.message;
    if (!m || !card || card.chat?.type !== "private") return;
    try {
      const verdict = await require("../access").checkSenderAccess("telegram", q.from.id.toString(), null);
      if (!verdict.allowed || !m[1]) return void ctx.bot.answerCallbackQuery(q.id).catch(() => {});
      const user = await getUserByPlatform("telegram", q.from.id.toString());
      const taps = require("../taps");
      const picked = taps.tapped(m[1], Number(m[2]), { isOpen: (id) => require("../open-questions").of(ctx, user.id).some((o) => o.id === id) });
      ctx.bot.answerCallbackQuery(q.id, picked ? {} : { text: await inTheirLanguage(taps.TOO_LATE), show_alert: true }).catch(() => {});
      const others = (card.reply_markup?.inline_keyboard || []).filter((row) => !row.some((b) => String(b.callback_data || "").startsWith("tap:")));
      const inline_keyboard = picked ? [[{ text: `✓ ${picked.mine ? await inTheirLanguage(picked.label) : picked.label}`, callback_data: "tap:done" }], ...others] : others;
      ctx.bot.editMessageReplyMarkup({ inline_keyboard }, { chat_id: card.chat.id, message_id: card.message_id }).catch(() => {});
      if (picked) await onMessage({ message_id: card.message_id, from: q.from, chat: card.chat, date: Math.floor(Date.now() / 1000), text: picked.says });
    } catch (e) {
      console.error("[telegram] tap:", e.message);
      ctx.bot.sendMessage(card.chat.id, "Something went wrong with that. Try typing it?").catch(() => {});
    }
  });

  // Send on a draft's card (lib/draft-review.js telegramCard): the draft as
  // the card showed it, once. Answered at once so the button stops spinning;
  // a sent card loses its buttons, a changed one keeps only Review.
  ctx.bot.on("callback_query", async (q) => {
    const id = (String(q.data || "").match(/^draft-send:([0-9a-f-]{36})$/) || [])[1];
    const card = q.message;
    if (!id || !card || card.chat?.type !== "private") return;
    const telegramUserId = q.from.id.toString();
    try {
      const verdict = await require("../access").checkSenderAccess("telegram", telegramUserId, null);
      if (!verdict.allowed) return void ctx.bot.answerCallbackQuery(q.id).catch(() => {});
      ctx.bot.answerCallbackQuery(q.id, { text: await inTheirLanguage("Sending…") }).catch(() => {});
      const user = await getUserByPlatform("telegram", telegramUserId);
      const review = require("../draft-review");
      const out = await review.sendAsShown(user.id, id);
      const buttons = card.reply_markup?.inline_keyboard?.[0] || [];
      const left = ["sent", "missing", "gone"].includes(out.state) ? [] : out.state === "changed" ? buttons.filter((b) => !b.callback_data) : buttons;
      if (left.length !== buttons.length) await review.takeButtons({ chat_id: card.chat.id, message_id: card.message_id }, left);
      if (!out.fresh) await ctx.bot.sendMessage(card.chat.id, review.notSent(out.state));
    } catch (e) {
      console.error("[telegram] draft send:", e.message);
      ctx.bot.sendMessage(card.chat.id, require("../draft-review").notSent("failed")).catch(() => {});
    }
  });

  // Polling error handler
  let _telegramBouncing = false;
  ctx.bot.on("polling_error", async (error) => {
    // 409 Conflict = another instance is polling (normal during Railway deploys).
    // Ignore it — the old instance will die shortly and polling will recover.
    if (error.message?.includes("409")) return;

    ctx.pollingErrors++;
    console.error(`Telegram polling error (${ctx.pollingErrors}): ${error.message}`);

    // Telegram's own API returns 502/500 during its outages, and the polling
    // library keeps retrying through them on its own. Exiting the process here
    // (it also runs WhatsApp and the web chat) turned a transient Telegram blip
    // into a crash loop that took every platform down: no message arrives during
    // the outage to reset the counter, so every restart hit the limit and exited
    // again. Never exit. After a run of errors, bounce ONLY the Telegram poller,
    // with backoff, and leave the rest of the bot serving.
    if (ctx.pollingErrors >= 5 && ctx.pollingErrors % 5 === 0 && !_telegramBouncing) {
      _telegramBouncing = true;
      console.log(`Telegram: ${ctx.pollingErrors} polling errors, bouncing the poller (process stays up)…`);
      try {
        await ctx.bot.stopPolling({ cancel: true });
        await new Promise((r) => setTimeout(r, 10000));
        await ctx.bot.startPolling();
        console.log("Telegram poller restarted.");
      } catch (e) {
        console.error(`Telegram poller restart failed (library will keep retrying): ${e.message}`);
      } finally {
        _telegramBouncing = false;
      }
    }
  });

  require("../telegram-name").showName();
  require("../telegram-shortcuts").startShortcuts();
}

module.exports = { setup, sendReply };
