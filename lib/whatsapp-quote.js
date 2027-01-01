// The message a WhatsApp reply answers. A reply carries the message it quotes
// along with its own text, and without it "yes of course" says nothing about
// what was agreed: in the self-chat, where "cancel this" on yesterday's
// message needs its referent, and in every other chat, read later. A picture,
// video or file with a caption carries it the same way a text does.

// Closedhand's own messages open with the fist and its name (stamp), then a
// space, or a line break before a quote or a list.
const STAMP = /^✊ \*[^*\n]{1,60}:\*[ \n]/;

// What a message with no words of its own is, said in brackets: a reply to one
// was read as no reply at all, so "can you try doing this again", said to a
// picture, reached Closedhand with nothing to say what "this" was (2026-12-23).
const NAMED = { imageMessage: "a picture", stickerMessage: "a sticker", videoMessage: "a video", ptvMessage: "a video", albumMessage: "pictures sent together",
  locationMessage: "a location", liveLocationMessage: "a location", contactsArrayMessage: "contacts" };
function wordless(q) {
  if (q.audioMessage) return q.audioMessage.ptt ? "a voice note" : "a recording";
  if (q.documentMessage) return `a file${q.documentMessage.fileName ? `, ${q.documentMessage.fileName}` : ""}`;
  if (q.contactMessage) return `a contact${q.contactMessage.displayName ? `, ${q.contactMessage.displayName}` : ""}`;
  const poll = q.pollCreationMessage || q.pollCreationMessageV2 || q.pollCreationMessageV3;
  if (poll) return `a poll${poll.name ? `, ${poll.name}` : ""}`;
  if (q.eventMessage) return `an event${q.eventMessage.name ? `, ${q.eventMessage.name}` : ""}`;
  return NAMED[Object.keys(NAMED).find((k) => q[k])] || null;
}

// WhatsApp wraps some messages (disappearing, view once, a document with a
// caption, an edit) in an outer message; the content is one level down.
function unwrap(m) {
  let x = m || {};
  for (let i = 0; i < 4; i++) {
    const inner = x.ephemeralMessage?.message || x.viewOnceMessage?.message || x.viewOnceMessageV2?.message
      || x.documentWithCaptionMessage?.message || x.editedMessage?.message;
    if (!inner) break;
    x = inner;
  }
  return x;
}

// { text, who, from } for a reply, or null; with noWords and the quoted
// message's id when it has none. content is the message's own
// content, unwrapped. The quote is Closedhand's words without the stamp, so
// the emoji a project message starts with still files the reply in that
// project; who is "Closedhand" by the stamp, which holds after a restart, or
// by the quoted id among sentIds. from is the id of whoever wrote the quoted
// message, when WhatsApp gives it.
function quoteOf(content, sentIds) {
  const ci = Object.values(content || {}).map((v) => (v && typeof v === "object" ? v.contextInfo : null)).find((c) => c && c.quotedMessage);
  if (!ci) return null;
  const q = unwrap(ci.quotedMessage);
  const text = q.conversation
    || q.extendedTextMessage?.text
    || q.imageMessage?.caption
    || q.videoMessage?.caption
    || q.documentMessage?.caption
    || "";
  const thing = text ? null : wordless(q);
  if (!text && !thing) return null;
  const stamped = STAMP.exec(text);
  const who = stamped || (ci.stanzaId && sentIds && sentIds.has(ci.stanzaId)) ? "Closedhand" : null;
  // At most 300, never ending in half an emoji.
  const words = (stamped ? text.slice(stamped[0].length) : text || `(${thing})`).substring(0, 300).replace(/[\uD800-\uDBFF]$/, "").replace(/"\]/g, "\" ]");
  return { text: words, who, from: ci.participant || null, ...(thing ? { noWords: true, id: ci.stanzaId || null } : {}) };
}

// The picture or file a reply answers, as a message it can be fetched by, or
// null: "what does this say?" on a photo was given "(a picture)" and nothing
// to look at. Not the picture of an answer of Closedhand's own (a table, a
// map: lib/answer-pictures.js), whose words are the quote. A video or a voice
// note stays its words: heard whole for every reply to it, each would wait.
const QUOTED_BYTES = 20 * 1024 * 1024;
function quotedFile(content, key, quote) {
  const ci = Object.values(content || {}).map((v) => (v && typeof v === "object" ? v.contextInfo : null)).find((c) => c && c.quotedMessage);
  if (!ci || !quote || (quote.who === "Closedhand" && !quote.noWords)) return null;
  const q = unwrap(ci.quotedMessage);
  const field = ["imageMessage", "documentMessage", "stickerMessage"].find((k) => q[k]);
  if (!field || Number(q[field].fileLength || 0) > QUOTED_BYTES) return null;
  const mime = String(q[field].mimetype || "").split(";")[0].trim() || (field === "stickerMessage" ? "image/webp" : "image/jpeg");
  return { msg: { key: { remoteJid: key && key.remoteJid, fromMe: true, id: ci.stanzaId || null }, message: { [field]: q[field] } },
    name: q[field].fileName || `picture.${require("./whatsapp-files").extFromMime(mime)}`, mime };
}

// The quote of a message with no words, said by what was sent with it. Each
// picture of several is a message of its own, and the words are on one: a
// reply to any of the others is a reply to what was said with them. With no
// words on any, how many there were and when. From the stored messages
// (whatsapp-linked.js ingestMessages); as it was when they don't have it.
const TOGETHER_MS = 10000;
async function sentWith(userId, quote, { supabase, zone } = {}) {
  if (!quote || !quote.noWords || quote.who || !quote.id) return quote;
  const rows = () => supabase.from("data_cache").select("data").eq("user_id", userId).eq("source", "whatsapp");
  let { data: hit } = await rows().eq("external_id", `wa-${quote.id}`).limit(1);
  if (!hit?.length) ({ data: hit } = await rows().eq("data->>album", quote.id).limit(1));
  const one = hit?.[0]?.data;
  const at = Date.parse(one?.date);
  if (!one || !Number.isFinite(at)) return quote;
  const { data: near } = await rows().eq("data->>chat", one.chat).eq("data->>sender", one.sender)
    .gte("data->>date", new Date(at - TOGETHER_MS).toISOString()).lte("data->>date", new Date(at + TOGETHER_MS).toISOString()).limit(40);
  const files = (near || []).map((r) => r.data).filter((d) => d?.file && (!one.album || !d.album || d.album === one.album));
  const said = files.map((d) => String(d.text || "").replace(/^\[replying to [\s\S]*?"\]\n/, "").replace(/^\[file: [^\]]*\]\s*/, "").trim()).find(Boolean);
  const own = one.sender === "me";
  if (said) return { ...quote, own, noWords: false, text: said.substring(0, 300).replace(/[\uD800-\uDBFF]$/, "").replace(/"\]/g, "\" ]") };
  const timezone = zone ? await zone().catch(() => null) : null;
  const when = new Date(at).toLocaleString("en-GB", { day: "numeric", month: "long", hour: "2-digit", minute: "2-digit", ...(timezone ? { timeZone: timezone } : {}) });
  const what = files.length > 1 && files.every((d) => d.file.kind === "image") ? `${files.length} pictures` : quote.text.slice(1, -1);
  return { ...quote, own, text: `(${what}, sent ${when})` };
}

// A stored message's reply, in front of its text in the shape every chat
// app's replies take (project-rules.js reads it). writer is the name the
// chat's messages carry for whoever wrote the quoted one ("me" for the
// person), or null when WhatsApp doesn't say.
function replyLine(quote, writer) {
  return `[replying to ${writer ? "a message from " + writer : "an earlier message"}: "${quote.text}"]`;
}

// A reaction kept like a message, in the same shape as a reply: a 👍 on
// "6?" is how a friend says yes, and with reactions read as nothing Pulse
// said nothing had come back. An empty emoji is a reaction taken back.
function reactionLine(emoji, writer, text) {
  const on = `${writer ? "a message from " + writer : "an earlier message"}${text ? `: "${String(text).substring(0, 300).replace(/[\uD800-\uDBFF]$/, "").replace(/"\]/g, "\" ]")}"` : ""}`;
  return emoji ? `[reacted ${emoji} to ${on}]` : `[took back their reaction to ${on}]`;
}

module.exports = { STAMP, unwrap, quoteOf, quotedFile, sentWith, replyLine, reactionLine };
