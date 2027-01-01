// A page is an extra after the answer, never ahead of it, and its link says
// what it opens: that Closedhand put this on a page, and the page's name. A
// bare "Open the page" under an answer that never said a page was made left
// the person asking which page. The page tool asks for its line at the end of
// the answer, and a reply still once sent the link first, as a message of its
// own, with the answer after. The order is set here, in code: every page line
// is lifted out and placed once, at the end.
const LEADS = {
  made: "I've put this on a page",
  changed: "I've updated the page",
  full: "The full version is on a page",
  table: "The whole table is on a page",
};
const named = (title) => String(title || "").replace(/[[\]\n]+/g, " ").replace(/\s+/g, " ").trim();

// The line that gives a page in a chat: words that link in the web chat, and
// the name over its address in a chat app.
function pageLine(platform, { url, title, lead = "made" }) {
  const name = named(title), says = LEADS[lead] || LEADS.made;
  if (platform === "web") return `${says}: [${name || "Open it"}](${url})`;
  return `${says}: ${name ? `${name}\n` : ""}${url}`;
}

const ADDRESS = "(?:https?:\\/\\/[^)\\s]+)?\\/page\\/[^)\\s]+";
const SAYS = Object.values(LEADS).map((l) => l.replace("'", "['\u2019]")).join("|");
// Its own words for it count too, on a line of their own ("The plan is on a
// page: ..."), never an entry in a list of pages.
const OWN = `^(?![-*\\d])[^\\n:]{0,50}\\bpage\\b[^\\n:]{0,20}: \\[[^\\]\\n]+\\]\\(${ADDRESS}\\)[ \\t]*$`;
const LINK = new RegExp(`${OWN}|(?:${SAYS}): (?:\\[[^\\]\\n]+\\]\\(${ADDRESS}\\)|(?:[^\\n]*\\n)?${ADDRESS})|\\[Open the page\\]\\(${ADDRESS}\\)|Open the page:\\s*${ADDRESS}`, "gm");

function linkLast(text) {
  const s = String(text || "");
  const links = [];
  let m;
  // Each page once, whichever words it came with first.
  const seen = new Set();
  while ((m = LINK.exec(s))) {
    const page = (/\/page\/[^)\s]+/.exec(m[0]) || [])[0];
    if (!seen.has(page)) { seen.add(page); links.push(m[0].trim()); }
  }
  LINK.lastIndex = 0;
  if (!links.length) return s;
  const body = s.replace(LINK, "")
    .replace(/^(\s*\[\[next\]\]\s*)+/, "")
    .replace(/(\s*\[\[next\]\]\s*)+$/, "")
    .replace(/(\S) {2,}(?=\S)/g, "$1 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return (body ? body + "\n\n" : "") + links.join("\n\n");
}

// The pages this turn made or changed, from its own tool results, last
// last: a page made (save_report) or revised (agent_report_update). Asked to
// add a column, the reply said the page was rebuilt and gave no link, and the
// person scrolled back up to find it; the link came back with the tool and
// was left to the model to pass on.
function touched(messages) {
  const pages = [];
  for (const m of Array.isArray(messages) ? messages : []) {
    for (const b of Array.isArray(m && m.content) ? m.content : []) {
      if (!b || b.type !== "tool_result" || b.is_error || typeof b.content !== "string" || !b.content.includes('"report_id"')) continue;
      let r = null;
      try { r = JSON.parse(b.content); } catch { continue; }
      if (!r || r.error || !r.report_id) continue;
      const url = r.success === true ? r.report_url : r.link ? r.url : null;
      if (url) pages.push({ id: String(r.report_id), url: String(url), title: r.title || null, lead: r.success === true ? "changed" : "made" });
    }
  }
  return pages;
}

// The reply links the last page this turn made or changed, unless it does
// already; linkLast then puts it at the end. A link given bare, on a line of
// its own, gets the words that say what it is.
function withPageLink(reply, messages, platform) {
  const page = touched(messages).pop();
  const text = String(reply || "");
  if (!page || !text.trim()) return reply;
  const line = pageLine(platform, page);
  if (!text.includes(`/page/${page.id}`)) return `${text.trim()}\n\n${line}`;
  const at = `(?:https?:\\/\\/[^)\\s]+)?\\/page\\/${page.id.replace(/[^\w-]/g, "")}`;
  return text.replace(new RegExp(`\\[Open the page\\]\\(${at}\\)|Open the page:\\s*${at}|^[ \\t]*(?:\\[[^\\]\\n]+\\]\\(${at}\\)|${at})[ \\t]*$`, "gm"), (bare, i) =>
    // Under its name already, as a chat app gets it.
    /: [^\n]*\n$/.test(text.slice(0, i)) && !bare.startsWith("Open") && !bare.startsWith("[") ? bare : line);
}

// Whether a text links a page already.
function hasLink(text) {
  const found = LINK.test(String(text || ""));
  LINK.lastIndex = 0;
  return found;
}

module.exports = { pageLine, linkLast, hasLink, withPageLink, touched };
