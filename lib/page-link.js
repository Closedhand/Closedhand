// A page is an extra after the answer, never ahead of it. The page tool asks
// for its link at the end of the answer, and a reply still once sent the bare
// "Open the page" link first, as a message of its own, with the answer after.
// The order is set here, in code: every page link is lifted out and placed
// once, at the end.
const LINK = /\[Open the page\]\((\/page\/[^)\s]+|https?:\/\/[^)\s]+\/page\/[^)\s]+)\)|Open the page:\s*(\S+\/page\/\S+)/g;

function linkLast(text) {
  const s = String(text || "");
  const links = [];
  let m;
  while ((m = LINK.exec(s))) links.push(m[0]);
  LINK.lastIndex = 0;
  if (!links.length) return s;
  const body = s.replace(LINK, "")
    .replace(/^(\s*\[\[next\]\]\s*)+/, "")
    .replace(/(\s*\[\[next\]\]\s*)+$/, "")
    .replace(/(\S) {2,}(?=\S)/g, "$1 ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!body) return links[0];
  return body + "\n\n" + links[0];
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
      if (url) pages.push({ id: String(r.report_id), url: String(url) });
    }
  }
  return pages;
}

// The reply links the last page this turn made or changed, unless it does
// already; linkLast then puts it at the end.
function withPageLink(reply, messages, platform) {
  const page = touched(messages).pop();
  const text = String(reply || "");
  if (!page || !text.trim() || text.includes(`/page/${page.id}`)) return reply;
  return `${text.trim()}\n\n${platform === "web" ? `[Open the page](${page.url})` : `Open the page: ${page.url}`}`;
}

// Whether a text links a page already.
function hasLink(text) {
  const found = LINK.test(String(text || ""));
  LINK.lastIndex = 0;
  return found;
}

module.exports = { linkLast, hasLink, withPageLink, touched };
