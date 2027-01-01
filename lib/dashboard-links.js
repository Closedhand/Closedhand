const { dashboardBase } = require("./config");

async function dashboardUrl(platform, section = "agents") {
  const path = `/dashboard#${encodeURIComponent(section)}`;
  if (platform === "web") return path;
  const base = await dashboardBase();
  return base ? base + path : null;
}

async function agentLinkNotice(platform, label) {
  const url = await dashboardUrl(platform);
  // The web chat shows links on words, so the label carries the link there.
  if (url && platform === "web") return `[${label}](${url})`;
  return url ? `${label}: ${url}`
    : "To open your dashboard from your phone, claim your personal URL in My Account on the dashboard, on the computer running Closedhand.";
}

// A page Closedhand made (webapp/report-page.js). Chat apps reach it through
// the personal URL; with none, the dashboard line stands in.
async function reportUrl(platform, id) {
  if (!id) return null;
  const path = `/page/${encodeURIComponent(id)}`;
  if (platform === "web") return path;
  const base = await dashboardBase();
  return base ? base + path : null;
}
// The line that gives a page (lib/page-link.js pageLine), with its name.
async function reportLinkNotice(platform, id, lead = "made") {
  const url = await reportUrl(platform, id);
  if (!url) return agentLinkNotice(platform, "Open the page");
  return require("./page-link").pageLine(platform, { url, title: await reportTitle(id), lead });
}
async function reportTitle(id) {
  try {
    const { data } = await require("../user-store").supabase.from("reports").select("title").eq("id", id).limit(1);
    return (data && data[0] && data[0].title) || null;
  } catch { return null; }
}

// A link to a page of this Closedhand for a chat: in the web chat it stays on
// the address already open; in a chat app on a phone it is the personal URL,
// since this computer's own address (localhost) doesn't open there.
async function closedhandLink(platform, path) {
  if (platform === "web") return path;
  const base = (await dashboardBase()) || process.env.WEBAPP_URL || process.env.BASE_URL || "http://localhost:3000";
  return base.replace(/\/+$/, "") + path;
}

module.exports = { dashboardUrl, agentLinkNotice, reportUrl, reportLinkNotice, closedhandLink };
