// What the person highlighted on a page open beside the web chat (webapp
// index.html askAboutPage): words, a table, a picture or a chart. It goes in
// front of their message as a message replied to does, naming the page, so
// "what does this mean?" is read as being about that part. For that turn the
// LLM also has where on the page it stands and the page itself, as it is now.
const { namedParts, kindOf, typeOf, partKey, MAX_BYTES } = require("./page-media");
const MAX_WORDS = 4000, PAGE_CHARS = 14000, PART_CHARS = 6000, MAX_PARTS = 3;

const flat = (t, n) => String(t == null ? "" : t).replace(/\s+/g, " ").trim().slice(0, n);
const ID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
// The highlighted words, a table's rows kept as rows (webapp index.html
// tableLines), never one cut in half.
const RULE = /^\|(?:---\|)+$/m;
const lined = (t, rows = false) => {
  if (!rows && !RULE.test(String(t || ""))) return flat(t, MAX_WORDS);
  const s = String(t).split("\n").map((l) => flat(l, MAX_WORDS)).filter(Boolean).join("\n");
  return s.length <= MAX_WORDS ? s : s.slice(0, MAX_WORDS).replace(/\n[^\n]*$/, "");
};
// As it stands in front of the message (lib/project-rules.js splitReply reads
// the quote, as it does any reply's).
const FRONT = new RegExp(`^\\s*\\[replying to what was highlighted on the page [^"\\]]*\\(page (${ID})\\): "`, "i");
const front = (page, words) => `[replying to what was highlighted on the page ${flat(page.title, 120).replace(/["[\]]/g, "")} (page ${page.id}): "${lined(words).replace(/"\]/g, '" ]')}"]`;

async function pageOf(userId, id, supabase) {
  const db = supabase || require("../user-store").supabase;
  const { data } = await db.from("reports").select("id, title, content").eq("id", id).eq("user_id", userId).limit(1);
  return (data && data[0]) || null;
}
async function partOf(userId, page, name, supabase) {
  const db = supabase || require("../user-store").supabase;
  const { data, error } = await db.storage.from("attachments").download(partKey(userId, page.id, name));
  const buffer = error || !data ? null : Buffer.from(await data.arrayBuffer());
  return buffer && buffer.length <= MAX_BYTES ? buffer : null;
}
// A chart drawn as code (an interactive piece, an SVG) is read as its own
// source, which holds its numbers; a picture, film or sound goes as a file.
const isCode = (name) => kindOf(name) === "interactive" || /\.svg$/i.test(name);

// What the web chat sent as highlighted, checked against the person's own
// page: { front, files, where }, or null when there is no such page.
async function taken(userId, sent, { supabase } = {}) {
  if (!sent || typeof sent !== "object" || !new RegExp(`^${ID}$`, "i").test(String(sent.id || ""))) return null;
  const words = lined(sent.text);
  if (!words) return null;
  const page = await pageOf(userId, sent.id, supabase);
  if (!page) return null;
  const held = namedParts(page.content);
  const parts = (Array.isArray(sent.parts) ? sent.parts : []).map(String).filter((n) => held.includes(n)).slice(0, MAX_PARTS);
  const files = [];
  for (const name of parts.filter((n) => !isCode(n))) {
    const buffer = await partOf(userId, page, name, supabase).catch(() => null);
    if (buffer) files.push({ name, type: typeOf(name), data: buffer.toString("base64") });
  }
  return { front: front(page, words), files, where: { heading: flat(sent.heading, 200), near: flat(sent.near, 600), column: flat(sent.column, 120), parts: parts.filter(isCode) } };
}

// A long page as the part round what was highlighted, and how to read the rest.
function shown(page, words) {
  const text = String(page.content || "");
  if (text.length <= PAGE_CHARS) return text;
  const plain = (t) => t.replace(/[*_`#|]/g, " ").replace(/\s+/g, " ").toLowerCase();
  // Rows are found by the first of them, not by the names of their columns.
  const rule = RULE.exec(words);
  const key = plain(rule ? words.slice(rule.index + rule[0].length).trim().split("\n")[0] : words).trim().slice(0, 40);
  let at = 0;
  if (key) for (const m of text.matchAll(/^.*$/gm)) if (plain(m[0]).includes(key) || (m[0].trim().length > 20 && key.startsWith(plain(m[0]).trim().slice(0, 40)))) { at = m.index; break; }
  const from = Math.max(0, Math.min(at - PAGE_CHARS / 2, text.length - PAGE_CHARS));
  return `${from ? "…" : ""}${text.slice(from, from + PAGE_CHARS)}${from + PAGE_CHARS < text.length ? "…" : ""}`;
}

// For this turn's instructions, or null when nothing on a page was highlighted.
async function noteFor(userId, text, { where = null, supabase } = {}) {
  const id = (FRONT.exec(String(text || "")) || [])[1];
  if (!id) return null;
  const page = await pageOf(userId, id, supabase);
  if (!page) return "[The page they highlighted has since been deleted. What they highlighted is quoted in their message.]";
  const code = [];
  for (const name of (where && where.parts) || []) {
    const buffer = await partOf(userId, page, name, supabase).catch(() => null);
    if (buffer) code.push(`[The source of ${name}, which they highlighted:]\n${buffer.toString("utf8").slice(0, PART_CHARS)}`);
  }
  return pageNote(page, text, where, code);
}
function pageNote(page, text, where = null, code = []) {
  const words = require("./project-rules").splitReply(text).quoted || "";
  const whole = String(page.content || "").length <= PAGE_CHARS;
  return [
    `[The user has your page "${page.title}" open beside this chat and highlighted part of it, quoted at the start of their message. Their message is about that part: "this", "it" or a bare question means what they highlighted, read with the rest of the page and this conversation.`
      + (where && where.heading ? ` It is under the heading "${where.heading}".` : "")
      + (RULE.test(words) ? " It is quoted as the rows they highlighted, under their columns' names; a blank cell was not highlighted." : "")
      + (where && where.column ? ` It is in the column "${where.column}".` : "")
      + (where && where.near && where.near !== flat(words, 600) ? ` It stands in: "${where.near}".` : "")
      + ` Asked to change it, change it on the page (agent_report_update, report_id ${page.id}).`
      + (whole ? " The page as it is now:]" : ` The page is long, so here is the part around it; agent_report_read with report_id ${page.id} reads it all:]`),
    shown(page, words),
    "[End of the page.]",
    ...code,
  ].join("\n");
}

module.exports = { taken, noteFor, pageNote, front, lined, flat };
