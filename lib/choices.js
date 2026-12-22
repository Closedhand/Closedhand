// A reply that ends asking the person to pick from a few short options marks
// them on a last line, [[choices: first | second]] (lib/response-presentation.js,
// WhatsApp and Telegram). The mark never reaches anyone: the turn takes it out of the reply
// (take) and hands the options to a chat that can show them, which in linked
// WhatsApp is a poll they tap, answered as if they had typed the option
// (lib/platforms/whatsapp-linked.js), and in Telegram buttons (lib/taps.js).
// Anywhere else the reply's own question already says them.
const crypto = require("crypto");

const MARK = /^[ \t]*\[\[choices:([^\]\n]*)\]\][ \t]*$/gim;
const MOST = 4, LONGEST = 100;

// { text, options }: the reply without its mark, and the options it named
// (two to four, each at most 100 characters, none twice), or null.
function take(text) {
  if (typeof text !== "string") return { text, options: null }; // anything but words goes as it came
  let options = null;
  const rest = text.replace(MARK, (_, list) => {
    const named = [...new Set(list.split("|").map((o) => o.replace(/\s+/g, " ").trim()).filter(Boolean))];
    if (named.length >= 2 && named.length <= MOST && named.every((o) => o.length <= LONGEST)) options = named;
    return "";
  }).replace(/\n{3,}/g, "\n\n").trim();
  return { text: rest, options };
}

// The question a reply ends on, to head the poll in its place: { text, question }
// with the question taken out of the text, or the text as it was and no
// question when its last sentence asks nothing.
function lastQuestion(text) {
  const t = String(text || "").trimEnd();
  const m = t.match(/(^|\n|[.!?]["')]?[ \t]+)((?:[^\n.!?]|[.!?](?=\S))*\?)["')]?$/);
  if (!m || m[2].length > 255) return { text: t, question: null };
  const question = m[2].trim();
  // A sentence starts with a capital: "e.g. the red?" is no question of its own.
  if (!/^["'(]?[\p{Lu}\d]/u.test(question)) return { text: t, question: null };
  const before = t.slice(0, t.length - m[0].length + m[1].length).trimEnd();
  return before ? { text: before, question } : { text: t, question: null };
}

// The option a vote chose: WhatsApp names each by the SHA-256 of its words.
function chosen(options, selectedHashes) {
  const picked = (selectedHashes || []).map((h) => Buffer.from(h).toString("hex"));
  return (options || []).find((o) => picked.includes(crypto.createHash("sha256").update(o).digest("hex"))) || null;
}

module.exports = { take, lastQuestion, chosen };
