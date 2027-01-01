// webapp/code-sign-in.js -- signing in to a company's MCP server by code, through Closedhand's own app there.
//
// For a company whose MCP server turns away an app that registers itself, but
// whose own sign-in gives a short code to type on its page (OAuth's device
// flow). Without this everyone had to make an app of their own there first.
// Closedhand's app is public: its ID ships with Closedhand, there is no
// secret, and the company hands each sign-in straight to the computer that
// asked for it, so the same sign-in works on localhost, a personal URL or a
// phone.

// By the server's address. `appId`: the environment wins, so a fork can ship
// its own app; with none the person makes one (connection-catalogue.js
// ownApp). `device` and `token` are the company's published addresses.
const APPS = {
  "https://api.githubcopilot.com": {
    name: "GitHub",
    appId: () => process.env.CLOSEDHAND_GITHUB_APP_ID || "Ov23liGcolNoBU8JNPee",
    device: "https://github.com/login/device/code",
    token: "https://github.com/login/oauth/access_token",
    page: "https://github.com/login/device",
    // Beyond what the MCP server lists: without it GitHub turns away a push
    // that touches a repository's own workflows (code-github.js).
    also: ["workflow"],
    // GitHub leaves an organisation's private repositories out until they are
    // asked for on the same page.
    note: "For an organisation’s repositories, press “Grant” or “Request” beside its name there.",
  },
};

const originOf = (url) => { try { return new URL(url).origin; } catch (_) { return null; } };
function appFor(serverUrl) {
  const app = APPS[originOf(serverUrl)];
  return app && app.appId() ? app : null;
}
// What the dashboard opens its code step with, or null for any other server.
function offer(serverUrl) {
  const app = appFor(serverUrl);
  return app ? { name: app.name, serverUrl, note: app.note || null } : null;
}

// deps: userId(req), permissions(serverUrl) -> the scopes the server names,
// finish(userId, row) -> { saved } or { blocked }, fetch for a test.
function register(app, { userId, permissions, finish, fetchFn = fetch }) {
  // One owner, so one sign-in in progress for each server.
  const waiting = new Map();
  const post = async (url, body) => (await fetchFn(url, { method: "POST", redirect: "error", signal: AbortSignal.timeout(15000),
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" }, body: new URLSearchParams(body).toString() })).json();

  app.post("/api/mcps/code/start", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const owner = userId(req), serverUrl = String(req.body?.server_url || ""), company = appFor(serverUrl);
    if (!owner) return res.status(401).json({ error: "Sign in to set up a connection." });
    if (!company) return res.status(400).json({ error: "This service doesn’t sign in by code." });
    try {
      // Asked again while a code is still good, the same one: a reload never
      // strands a code already typed in.
      const key = owner + " " + originOf(serverUrl), now = waiting.get(key);
      if (now && !now.approved && now.expiresAt > Date.now() + 60000) return res.json({ code: now.code, url: now.url });
      const scope = [...new Set([...(await permissions(serverUrl)), ...(company.also || [])])].join(" ");
      const data = await post(company.device, { client_id: company.appId(), ...(scope ? { scope } : {}) });
      if (!data.device_code || !data.user_code) throw new Error(data.error || "no code returned");
      const url = originOf(data.verification_uri) === originOf(company.page) ? data.verification_uri : company.page;
      waiting.set(key, { serverUrl, device: data.device_code, code: data.user_code, url, scope,
        interval: (Number(data.interval) || 5) * 1000, expiresAt: Date.now() + (Number(data.expires_in) || 900) * 1000, nextAt: 0 });
      res.json({ code: data.user_code, url });
    } catch (e) {
      console.error(`[code sign-in] ${company.name} gave no code:`, e.message);
      res.status(503).json({ error: company.name + " did not answer. Try again in a moment." });
    }
  });

  app.post("/api/mcps/code/check", async (req, res) => {
    res.set("Cache-Control", "no-store");
    const owner = userId(req), serverUrl = String(req.body?.server_url || ""), company = appFor(serverUrl);
    if (!owner) return res.status(401).json({ error: "Sign in to set up a connection." });
    if (!company) return res.status(400).json({ error: "This service doesn’t sign in by code." });
    const key = owner + " " + originOf(serverUrl), now = waiting.get(key);
    const over = (status, error) => { if (waiting.get(key) === now) waiting.delete(key); return res.status(status).json({ error }); };
    if (!now) return res.json({ idle: true });
    // The company sets the pace: a check before it is due, or while another
    // is under way, only says how far the sign-in has got.
    if (now.done) {
      if (now.done.failed) return over(503, "Could not connect. Try again.");
      if (now.done.blocked) return over(400, "Blocked: " + now.done.blocked);
      waiting.delete(key);
      return res.json({ connected: true, name: now.done.saved.name });
    }
    if (now.busy || now.approved) return res.json({ pending: true, approved: !!now.approved });
    if (now.expiresAt < Date.now()) return over(410, "That code ran out. Get a new one.");
    if (Date.now() < now.nextAt) return res.json({ pending: true });
    now.busy = true;
    try {
      let data;
      try {
        data = await post(company.token, { client_id: company.appId(), device_code: now.device, grant_type: "urn:ietf:params:oauth:grant-type:device_code" });
      } catch (e) {
        // Out of reach for a moment: the code is still good.
        console.error(`[code sign-in] ${company.name} check failed, will retry:`, e.message);
        now.nextAt = Date.now() + now.interval;
        return res.json({ pending: true });
      }
      if (data.error === "slow_down") now.interval = Math.max(now.interval + 5000, (Number(data.interval) || 0) * 1000);
      now.nextAt = Date.now() + now.interval;
      if (data.error === "authorization_pending" || data.error === "slow_down") return res.json({ pending: true });
      if (data.error === "access_denied") return over(400, "The sign-in was cancelled. Start again when you are ready.");
      if (data.error === "expired_token") return over(410, "That code ran out. Get a new one.");
      if (data.error || !data.access_token) {
        console.error(`[code sign-in] ${company.name} turned it down:`, data.error || "no token");
        return over(400, company.name + " turned the sign-in down. Try again.");
      }
      // Approved. Opening the server and reading what it offers takes a
      // while, so it goes on by itself and the next checks tell of it.
      now.approved = true;
      finish(owner, { name: company.name, server_url: now.serverUrl, user_id: owner, transport: "http", auth_type: "oauth",
        auth_token: data.access_token, oauth_client_id: company.appId(), oauth_client_secret: null, oauth_refresh_token: data.refresh_token || null,
        oauth_token_expiry: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : null, oauth_scope: data.scope || now.scope || null })
        .then((done) => { now.done = done; }, (e) => { console.error(`[code sign-in] ${company.name} could not be connected:`, e.message); now.done = { failed: true }; });
      res.json({ pending: true, approved: true });
    } finally {
      now.busy = false;
    }
  });
}

module.exports = { register, offer, appFor };
