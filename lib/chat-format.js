// Models sometimes emit Markdown despite platform-specific instructions.
// Convert only ordinary prose; preserve code, URLs and already-native markup.
// A table goes as lines first (lib/chat-tables.js).
function formatWhatsApp(text) {
  return String(require("./chat-tables").flatten(String(text), "whatsapp_linked")).split(/(```[^]*?```|`[^`\n]*`)/g).map((part, i) => {
    if (i % 2) return part;
    return part
      .replace(/\*\*([^*\n]+)\*\*/g, "*$1*")
      .replace(/^ {0,3}#{1,6}\s+([^\n]+)$/gm, (_, heading) => {
        const label = heading.trim();
        return label.startsWith("*") && label.endsWith("*") ? label : `*${label}*`;
      })
      .replace(/(?<!!)\[([^\]\n]+)\]\((https?:\/\/[^\s()]+)\)/g,
        (_, label, url) => label === url ? url : `${label}: ${url}`)
      // A quote as WhatsApp draws one: "> " and words on each line. A lone
      // ">" between paragraphs becomes the blank line it stands for.
      .replace(/^[ \t]*>[ \t]*$/gm, "")
      .replace(/^>(?=[^\s>])/gm, "> ");
  }).join("");
}

// Words quoted whole (an email or message about to go): each paragraph a
// "> " block, with a plain blank line between, so no line is a lone ">".
// WhatsApp shows the paragraphs as quotes one under another; the web chat
// and Telegram join them into one quote.
function quote(text) {
  return String(text || "").replace(/\r\n?/g, "\n").trim().split(/\n[ \t]*\n+/)
    .map((p) => p.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")).join("\n\n");
}

module.exports = { formatWhatsApp, quote };
