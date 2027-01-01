// Pages Closedhand sends on Telegram open inside Telegram, signed in there by
// Telegram's own proof of who opened them (webapp: /tg/open and
// /api/telegram/session), so no password is asked inside Telegram.
//
// Wrapped once where the bot is made, so every send and edit gets it:
// - any in-app button pointing at this Closedhand goes through /tg/open;
// - a draft's card has Review and Send buttons in place of its link;
// - any link to a Closedhand page in the text (a page it made or the
//   dashboard; a bare path, the personal URL or a Markdown link) becomes a
//   button named after it, and the text keeps only its words;
// - a message that takes a tap for its answer has buttons for it (lib/taps.js);
// - Markdown becomes Telegram's own formatting, so **bold** and [a](link)
//   never show as symbols.
const { dashboardBase } = require("./config");
const { replacePages } = require("./page-links");
const { supabase } = require("../user-store");
const { inTheirLanguage } = require("./in-their-language");

const MARK = "\u0000";

function throughSignIn(base, url) {
  if (!base || typeof url !== "string" || !url.startsWith(base + "/")) return url;
  const path = url.slice(base.length);
  if (path.startsWith("/tg/open")) return url;
  return `${base}/tg/open?to=${encodeURIComponent(path)}`;
}

function rewriteButtons(base, options) {
  const rows = options?.reply_markup?.inline_keyboard;
  if (!Array.isArray(rows)) return options;
  const inline_keyboard = rows.map((row) => row.map((button) => button?.web_app?.url
    ? { ...button, web_app: { ...button.web_app, url: throughSignIn(base, button.web_app.url) } }
    : button));
  return { ...options, reply_markup: { ...options.reply_markup, inline_keyboard } };
}

// A page's button carries its title; the model's own words for the link
// come first, and a plain "Open page" when neither is to hand.
async function reportTitles(ids) {
  if (!ids.length) return {};
  try {
    const { data, error } = await supabase.from("reports").select("id, title").in("id", ids);
    if (error) throw new Error(error.message);
    return Object.fromEntries((data || []).map((r) => [r.id, r.title]));
  } catch (e) {
    console.error("[telegram] page titles:", e.message);
    return {};
  }
}

const pageId = (path) => (path.match(/^\/page\/([0-9a-f-]{36})$/) || [])[1] || null;

async function buttonText(page, titles) {
  const id = pageId(page.path);
  const text = page.label || (id && titles[id]) || await inTheirLanguage(id ? "Open page" : page.path.startsWith("/dashboard") ? "Open dashboard" : "Open");
  return text.length > 40 ? text.slice(0, 40).replace(/\s+\S*$/, "") + "…" : text;
}

// Takes the page links out of the text and returns them as buttons. A bare
// link leaves its sentence behind without the dangling colon; a line that was
// only a pointer ("Open the page: ...") goes, since the button replaces it.
async function pageButtons(base, text) {
  const pages = [];
  const body = replacePages(text, base, (path, label) => {
    if (!pages.some((p) => p.path === path)) pages.push({ path, label });
    return label || MARK;
  }).split("\n").map((line) => {
    if (!line.includes(MARK)) return line;
    const rest = line.split(MARK).join("").replace(/[ \t]*[:：\-–][ \t]*$/, "").trimEnd();
    return /^\s*(?:open the page|the page|page|full report|the report|report|your dashboard|dashboard|here|ページを開く|ダッシュボード)?\s*$/i.test(rest) ? null : rest;
  }).filter((line) => line !== null).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  if (!pages.length) return { text, buttons: [] };
  const titles = await reportTitles(pages.map((p) => pageId(p.path)).filter(Boolean));
  const buttons = base ? await Promise.all(pages.slice(0, 6).map(async (p) => [{ text: await buttonText(p, titles), web_app: { url: throughSignIn(base, base + p.path) } }])) : [];
  const note = base ? "" : "\n\n" + await inTheirLanguage("To open Closedhand's pages from your phone, claim your personal URL in My Account on the dashboard, on the computer running Closedhand.");
  return { text: (body || await inTheirLanguage("Here it is.")) + note, buttons };
}

// Telegram's HTML formatting from the Markdown models write.
const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// "> " lines (escaped by now) as Telegram's own quote: paragraphs with only a
// blank line between stay in one (lib/chat-format.js quote), and a long one
// shows its first lines until tapped open.
const QUOTE_OPEN = 6, QUOTE_CHARS = 400;
function quotes(text) {
  const lines = text.split("\n"), out = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*&gt;/.test(lines[i])) { out.push(lines[i]); continue; }
    const quoted = [];
    for (; i < lines.length; i++) {
      if (/^\s*&gt;/.test(lines[i])) quoted.push(lines[i].replace(/^\s*&gt;\s?/, ""));
      else if (!lines[i].trim() && /^\s*&gt;/.test(lines[i + 1] || "")) quoted.push("");
      else break;
    }
    i--;
    const inner = quoted.join("\n");
    const long = quoted.filter((l) => l.trim()).length > QUOTE_OPEN || inner.length > QUOTE_CHARS;
    out.push(`<blockquote${long ? " expandable" : ""}>${inner}</blockquote>`);
  }
  return out.join("\n");
}
function telegramHtml(text) {
  return String(text).split(/(```[\s\S]*?```|`[^`\n]+`)/).map((part, i) => {
    if (i % 2) return part.startsWith("```") ? `<pre>${esc(part.replace(/^```[\w-]*\n?/, "").replace(/```$/, ""))}</pre>` : `<code>${esc(part.slice(1, -1))}</code>`;
    return quotes(esc(part))
      .replace(/(?<!!)\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g, (_, label, url) => `<a href="${url.replace(/"/g, "&quot;")}">${label}</a>`)
      .replace(/^ {0,3}#{1,6}\s+(.+)$/gm, "<b>$1</b>")
      .replace(/\*\*([^*\n]+?)\*\*/g, "<b>$1</b>")
      .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\w)/g, "$1<i>$2</i>");
  }).join("");
}

function tapButtons(text, choices) {
  const ctx = require("./context");
  // Outside a turn there is no active user: a card of Closedhand Code's.
  const owner = ctx.activeUserId || require("./admin").getAdminUserId();
  const waiting = owner ? require("./open-questions").waitingIn(ctx, owner, text) : null;
  return require("./taps").buttons(text, { choices, waiting });
}

// The buttons Closedhand names itself, in their language; an option to pick
// from is the LLM's own words.
async function named(rows) {
  return Promise.all(rows.map((row) => Promise.all(row.map(async (b) => (b?.text ? { ...b, text: await inTheirLanguage(b.text) } : b)))));
}

// Everything a message needs before Telegram sees it. A caller that chose
// its own formatting keeps it.
async function shape(base, text, given) {
  const { choices, ...rest } = given || {};
  const options = given && rest;
  if (typeof text !== "string" || options?.parse_mode) return { text, options: rewriteButtons(base, options), plain: text };
  const markup = options?.reply_markup;
  const inline = !markup || Array.isArray(markup.inline_keyboard);
  // A draft's card: Review and Send in place of its link (lib/draft-review.js).
  const card = inline ? require("./draft-review").telegramCard(text) : null;
  if (card) text = card.text;
  const taps = inline && !card && !markup ? tapButtons(text, choices) : [];
  text = await inTheirLanguage(text);
  const pages = inline ? await pageButtons(base, text) : { text, buttons: [] };
  const rows = [...await named(markup?.inline_keyboard || []), ...(choices ? taps : await named(taps)), ...(card ? await named(card.buttons) : []), ...pages.buttons];
  const shaped = { ...(options || {}), parse_mode: "HTML" };
  if (markup?.keyboard) shaped.reply_markup = { ...markup, keyboard: await named(markup.keyboard) };
  if (rows.length) shaped.reply_markup = { ...(markup || {}), inline_keyboard: rows };
  return { text: telegramHtml(pages.text), options: rewriteButtons(base, shaped), plain: pages.text, draft: card ? card.id : null };
}

// Formatting Telegram cannot read is sent as plain text rather than lost.
async function withFallback(send, shaped, rest) {
  try { return await send(shaped.text, shaped.options, ...rest); }
  catch (e) {
    if (!/can't parse entities|unsupported start tag|can't find end tag/i.test(e.message || "")) throw e;
    const { parse_mode, ...plain } = shaped.options || {};
    return send(shaped.plain, plain, ...rest);
  }
}

// A draft's card, once it is in the chat: its message is noted, so its
// buttons go when the draft is sent another way (lib/draft-review.js settleCards).
function noteCard(shaped, chatId, messageId) {
  if (shaped.draft) require("./draft-review").noteTelegram(shaped.draft, chatId, messageId).catch((e) => console.error("[telegram] card not noted:", e.message));
}

function telegramInApp(bot) {
  if (!bot || bot._inApp) return bot;
  const sendMessage = bot.sendMessage.bind(bot);
  const editMessageText = bot.editMessageText ? bot.editMessageText.bind(bot) : null;
  const sendPhoto = bot.sendPhoto ? bot.sendPhoto.bind(bot) : null;
  const base = () => dashboardBase().catch(() => null);
  bot.sendMessage = async (chatId, text, options) => {
    const shaped = await shape(await base(), text, options);
    const sent = await withFallback((t, o) => sendMessage(chatId, t, o), shaped, []);
    noteCard(shaped, chatId, sent?.message_id);
    return sent;
  };
  if (editMessageText) bot.editMessageText = async (text, options) => {
    const shaped = await shape(await base(), text, options);
    const edited = await withFallback((t, o) => editMessageText(t, o), shaped, []);
    noteCard(shaped, options?.chat_id, options?.message_id);
    return edited;
  };
  // A reply as it is being written: Telegram's own draft, which changes in
  // place and goes when the reply is sent. No words: "Thinking…".
  if (bot._request) bot.showDraft = (chatId, id, text) => {
    const send = (t, o) => bot._request("sendMessageDraft", { form: { chat_id: chatId, draft_id: id, text: t, ...o } });
    return withFallback(send, { text: telegramHtml(text), options: { parse_mode: "HTML" }, plain: text }, []);
  };
  // A picture's caption is shaped as a message's words are.
  if (sendPhoto) bot.sendPhoto = async (chatId, photo, options, fileOptions) => {
    const { caption, ...rest } = options || {};
    if (!caption && !rest.choices) return sendPhoto(chatId, photo, rewriteButtons(await base(), options), fileOptions);
    const shaped = await shape(await base(), caption || "", rest);
    return withFallback((t, o) => sendPhoto(chatId, photo, { ...o, caption: t }, fileOptions), shaped, []);
  };
  bot._inApp = true;
  return bot;
}

module.exports = { telegramInApp, throughSignIn, rewriteButtons, pageButtons, telegramHtml };
