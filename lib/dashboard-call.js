// lib/dashboard-call.js: chat asking the dashboard to do what only the
// dashboard's own code does (indexing a File Search folder, a skill's safety
// scan, the theme it serves pages in). The bot and the dashboard can't share
// that code, so the bot calls the dashboard's own route, as the person's
// browser would, with the relay secret its requests to the Mac already carry
// (webapp/server.js FROM_CHAT lists the routes it may call).

// In Docker the dashboard is another container (WEBAPP_INTERNAL_URL); on a Mac
// and on Railway it answers where its own address says.
function dashboardBase() {
  return (process.env.WEBAPP_INTERNAL_URL || process.env.WEBAPP_URL || process.env.BASE_URL || "http://localhost:3000").replace(/\/$/, "");
}

async function dashboardCall(method, path, body, { timeoutMs = 60000 } = {}) {
  try {
    const r = await fetch(dashboardBase() + path, {
      method,
      headers: { "Content-Type": "application/json", "x-bridge-relay": process.env.BRIDGE_RELAY_SECRET || process.env.COOKIE_SECRET || "" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await r.json().catch(() => ({}));
    if (!r.ok) return { error: data.error || `The dashboard could not do that (${r.status}).`, status: r.status };
    return data;
  } catch (e) {
    return { error: "Could not reach the dashboard just now." };
  }
}

module.exports = { dashboardBase, dashboardCall };
