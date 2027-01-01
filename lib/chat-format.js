const NO_SPACES = /[\u3040-\u30ff\u3400-\u9fff]/;

// Models sometimes emit Markdown despite platform-specific instructions.
// Convert only ordinary prose; preserve code, URLs and already-native markup.
// A table goes as lines first (lib/chat-tables.js).
function formatWhatsApp(text) {
  return String(require("./chat-tables").flatten(String(text), "whatsapp_linked")).split(/(```[^]*?```|`[^`\n]*`)/g).map((part, i) => {
    if (i % 2) return part;
    return part
      // WhatsApp sets words in bold only with a space or a mark either side,
      // and Japanese and Chinese write none.
      .replace(/([\p{L}\p{N}]?)\*\*([^*\n]+)\*\*(?=(.?))/gu, (_, before, bold, after) => `${before}${NO_SPACES.test(before) ? " " : ""}*${bold}*${NO_SPACES.test(after) ? " " : ""}`)
      .replace(/^ {0,3}#{1,6}\s+([^\n]+)$/gm, (_, heading) => {
        const label = heading.trim();
        return label.startsWith("*") && label.endsWith("*") ? label : `*${label}*`;
      })
      .replace(/(?<!!)\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g,
        (_, label, url) => namesItself(label, url) ? url : `${label}: ${url}`)
      // A quote as WhatsApp draws one: "> " and words on each line. A lone
      // ">" between paragraphs becomes the blank line it stands for.
      .replace(/^[ \t]*>[ \t]*$/gm, "")
      .replace(/^>(?=[^\s>])/gm, "> ");
  }).join("");
}

// A label that is the address itself, or the start of it, would show it twice.
// One naming another site stays, so the person sees both.
function namesItself(label, url) {
  const bare = (t) => t.trim().replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/(\.{3}|…|\/)$/, "").toLowerCase();
  return bare(label).split("/")[0] === bare(url).split("/")[0] && bare(url).startsWith(bare(label));
}

// Words quoted whole (an email or message about to go): each paragraph a
// "> " block, with a plain blank line between, so no line is a lone ">".
// WhatsApp shows the paragraphs as quotes one under another; the web chat
// and Telegram join them into one quote.
function quote(text) {
  return String(text || "").replace(/\r\n?/g, "\n").trim().split(/\n[ \t]*\n+/)
    .map((p) => p.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")).join("\n\n");
}

// For a chat app that shows words as they are typed (LINE): no Markdown marks
// left standing, a link as its words and its address, a list with dots, and a
// quote with a bar down its side.
function formatPlain(text) {
  return String(text == null ? "" : text).split(/(```[^]*?```|`[^`\n]*`)/g).map((part, i) => {
    if (i % 2) return part.startsWith("```") ? part.replace(/^```[\w-]*\n?/, "").replace(/\n?```$/, "") : part.slice(1, -1);
    return part
      .replace(/!?\[([^\]\n]+)\]\(((?:https?:\/\/|mailto:|tel:)[^\s()]+)\)/g, (_, label, url) => (namesItself(label, url) ? url : `${label}: ${url}`))
      .replace(/\*\*([^*\n]+)\*\*/g, "$1")
      .replace(/(^|[^*\w])\*(?!\s)([^*\n]+?)(?<!\s)\*(?!\w)/g, "$1$2")
      .replace(/(^|\s)_(?!\s)([^_\n]+?)(?<!\s)_(?=$|[\s.,!?])/gm, "$1$2")
      .replace(/^ {0,3}#{1,6}\s+/gm, "")
      .replace(/^([ \t]*)[-*] (?=\S)/gm, "$1• ")
      .replace(/^[ \t]*>[ \t]?(.*)$/gm, (_, said) => (said.trim() ? `▎${said}` : ""));
  }).join("");
}

module.exports = { formatWhatsApp, formatPlain, quote };
