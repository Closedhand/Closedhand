// A connection signed in through OAuth keeps working once its access token
// runs out: the bot, which has no sign-in page to send anyone to, refreshes
// with the saved refresh token, and a refresh the server turns down reads as
// "sign in again", never as a working connection.
// Run: node scripts/test-mcp-refresh.js
const assert = require("assert");
const { auth } = require("@modelcontextprotocol/sdk/client/auth.js");
const mcp = require("../lib/mcp-client");

const SERVER = "https://mcp.example-books.test/mcp";
const ISSUER = "https://login.example-books.test";

function fakeFetch(state) {
  return async (url, init = {}) => {
    const u = String(url);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (u.includes("oauth-protected-resource")) return json({ resource: SERVER, authorization_servers: [ISSUER], scopes_supported: ["offline_access", "books"] });
    if (u.startsWith(ISSUER) && u.includes("/.well-known/")) {
      return json({ issuer: ISSUER, authorization_endpoint: ISSUER + "/authorize", token_endpoint: ISSUER + "/token", response_types_supported: ["code"], code_challenge_methods_supported: ["S256"] });
    }
    if (u === ISSUER + "/token") {
      const body = new URLSearchParams(String(init.body || ""));
      state.grants.push(body.get("grant_type"));
      if (body.get("grant_type") === "refresh_token" && body.get("refresh_token") === "refresh-good") {
        return json({ access_token: "access-new", token_type: "Bearer", expires_in: 1800, refresh_token: "refresh-next" });
      }
      return json({ error: "invalid_grant", error_description: "refresh token expired" }, 400);
    }
    return new Response("not found", { status: 404 });
  };
}

function row(refresh) {
  return { auth_type: "oauth", oauth_client_id: "client-123", auth_token: "access-old", oauth_refresh_token: refresh, oauth_token_expiry: Date.now() - 60000 };
}

(async () => {
  let failed = 0;
  const t = async (name, fn) => { try { await fn(); console.log("ok -", name); } catch (e) { failed++; console.log("FAIL -", name, "\n ", e.message); } };

  await t("the bot refreshes an expired token with no sign-in page of its own", async () => {
    const r = row("refresh-good"), saved = [], state = { grants: [] };
    const provider = mcp.makeOAuthProvider(r, { save: async (p) => saved.push(p) });
    const result = await auth(provider, { serverUrl: SERVER, fetchFn: fakeFetch(state) });
    assert.strictEqual(result, "AUTHORIZED");
    assert.deepStrictEqual(state.grants, ["refresh_token"]);
    assert.strictEqual(r.auth_token, "access-new");
    assert.strictEqual(r.oauth_refresh_token, "refresh-next");
    assert.ok(saved.some((p) => p.auth_token === "access-new"), "the new token is saved");
  });

  await t("a refresh the server turns down means signing in again", async () => {
    const r = row("refresh-bad"), state = { grants: [] };
    const provider = mcp.makeOAuthProvider(r, { save: async () => {} });
    // The library drops the refused tokens and starts a new sign-in; with no
    // one to send to it, the transport then throws UnauthorizedError.
    let err = null, result = null;
    try { result = await auth(provider, { serverUrl: SERVER, fetchFn: fakeFetch(state) }); } catch (e) { err = e; }
    assert.ok(result === "REDIRECT" || mcp.isAuthError(err), "read as needing a sign-in: " + (err ? err.message : result));
    assert.strictEqual(r.auth_token, null, "the refused token is dropped");
  });

  await t("the dashboard's own return address is kept when it gives one", async () => {
    const provider = mcp.makeOAuthProvider(row(null), { redirectUrl: "https://quiet-owl-12.example.test/auth/mcp-oauth/callback", save: async () => {} });
    assert.strictEqual(provider.redirectUrl, "https://quiet-owl-12.example.test/auth/mcp-oauth/callback");
    assert.deepStrictEqual(provider.clientMetadata.redirect_uris, ["https://quiet-owl-12.example.test/auth/mcp-oauth/callback"]);
  });

  await t("a sign-in also asks for what the company's own API needs, once", async () => {
    let sent = null;
    const provider = mcp.makeOAuthProvider(row(null), { signIn: { alsoAsk: ["files.write", "books"] }, onRedirect: (u) => { sent = new URL(u); }, save: async () => {} });
    provider.redirectToAuthorization(new URL("https://login.example-books.test/authorize?client_id=c&scope=offline_access%20books"));
    assert.strictEqual(sent.searchParams.get("scope"), "offline_access books files.write");
  });

  await t("a sign-in can ask only for what the person's app has, and say what else the page wants", async () => {
    let sent = null;
    const provider = mcp.makeOAuthProvider(row(null), { signIn: { ask: ["ads_read"], params: { token_access_type: "offline" } }, onRedirect: (u) => { sent = new URL(u); }, save: async () => {} });
    provider.redirectToAuthorization(new URL("https://login.example-books.test/authorize?client_id=c&scope=ads_read%20pages"));
    assert.strictEqual(sent.searchParams.get("scope"), "ads_read");
    assert.strictEqual(sent.searchParams.get("token_access_type"), "offline");
  });

  await t("two asking for an app's own sign-in at once share one renewal, and its open connection is given it", async () => {
    const at = require.resolve("../lib/db"), was = require.cache[at], saved = [];
    const kept = { id: "r1", name: "GitHub", server_url: "https://api.githubcopilot.com/mcp/", auth_type: "oauth", oauth_client_id: "public-app", auth_token: "old", oauth_refresh_token: "ghr-1", oauth_token_expiry: Date.now() - 1000 };
    const query = { select: () => query, update: (p) => (saved.push(p), query), eq: () => query, then: (ok) => ok({ data: [kept], error: null }) };
    require.cache[at] = { id: at, filename: at, loaded: true, exports: { supabase: { from: () => query } } };
    const fresh = mcp.freshSignIn; let renewals = 0;
    const seal = mcp.sealRow; mcp.sealRow = (row) => row;
    mcp.freshSignIn = async (row, save) => { renewals++; await new Promise((r) => setTimeout(r, 20)); await save({ auth_token: "new", oauth_refresh_token: "ghr-2" }); return "new"; };
    delete require.cache[require.resolve("../lib/user-mcp")];
    try {
      const { apiSignIn } = require("../lib/user-mcp");
      assert.deepStrictEqual(await Promise.all([apiSignIn("u1", "github"), apiSignIn("u1", "github")]), ["new", "new"]);
      assert.strictEqual(renewals, 1);
      assert.strictEqual(await apiSignIn("u1", "github"), "new"); assert.strictEqual(renewals, 2, "and is asked again after");
      assert.strictEqual(await apiSignIn("u1", "notebook"), null);
    } finally {
      mcp.sealRow = seal;
      mcp.freshSignIn = fresh; if (was) require.cache[at] = was; else delete require.cache[at];
      delete require.cache[require.resolve("../lib/user-mcp")];
    }
  });
  await t("a sign-in by code renews with no secret, and one refused with a 200 ends as needing signing in", async () => {
    const http = require("http");
    let answer, asked = [];
    const server = http.createServer((q, r) => { let b = ""; q.on("data", (d) => (b += d)).on("end", () => {
      const base = "http://127.0.0.1:" + server.address().port, say = (s, o, h) => { r.writeHead(s, { "content-type": "application/json", ...h }); r.end(JSON.stringify(o)); };
      if (q.url.startsWith("/.well-known/oauth-protected-resource")) return say(200, { resource: base + "/mcp/", authorization_servers: [base + "/login/oauth"] });
      if (q.url.startsWith("/.well-known/oauth-authorization-server")) return say(200, { issuer: base + "/login/oauth", authorization_endpoint: base + "/authorize", token_endpoint: base + "/token", response_types_supported: ["code"], grant_types_supported: ["authorization_code", "refresh_token"], code_challenge_methods_supported: ["S256"] });
      if (q.url === "/token") { asked.push({ form: Object.fromEntries(new URLSearchParams(b)), auth: q.headers.authorization }); return say(200, answer); }
      say(401, {}, { "www-authenticate": `Bearer resource_metadata="${base}/.well-known/oauth-protected-resource/mcp/"` });
    }); });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const old = () => ({ id: "r1", name: "GitHub", server_url: `http://127.0.0.1:${server.address().port}/mcp/`, transport: "http", auth_type: "oauth", auth_token: "old", oauth_refresh_token: "ghr-1", oauth_client_id: "public-app", oauth_client_secret: null, oauth_token_expiry: Date.now() - 1000 });
    try {
      answer = { access_token: "new", refresh_token: "ghr-2", expires_in: 28800, token_type: "bearer", scope: "repo" };
      let saved = {};
      assert.strictEqual(await mcp.freshSignIn(old(), async (p) => Object.assign(saved, p)), "new");
      assert.strictEqual(saved.oauth_refresh_token, "ghr-2", "the next one is kept: each works once");
      assert.deepStrictEqual([asked[0].form.grant_type, asked[0].form.client_id, asked[0].form.client_secret, asked[0].auth], ["refresh_token", "public-app", undefined, undefined]);
      answer = { error: "bad_refresh_token", error_description: "The refresh token passed is incorrect or expired." };
      assert.strictEqual(await mcp.freshSignIn(old(), async () => {}), null);
      await assert.rejects(mcp.openClient(old(), { save: async () => {}, connectTimeoutMs: 5000 }), (e) => e.needsAuth === true, "a tool call is told the same");
    } finally { server.closeAllConnections(); server.close(); }
  });

  await t("files go both ways over a request", async () => {
    const http = require("http");
    const { makeRawRequest } = require("../lib/http");
    const server = http.createServer((req, res) => {
      const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", () => {
        if (req.method === "PUT") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify({ got: Buffer.concat(chunks).length, type: req.headers["content-type"] })); }
        res.setHeader("content-type", "application/pdf"); res.setHeader("content-disposition", 'attachment; filename="INV-0102.pdf"'); res.end(Buffer.from("%PDF-1.7 fake"));
      });
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const pdf = await makeRawRequest("GET", base + "/invoice", null, {}, 5000, { binary: true });
      assert.strictEqual(pdf.contentType, "application/pdf");
      assert.strictEqual(pdf.fileName, "INV-0102.pdf");
      assert.strictEqual(pdf.buffer.toString(), "%PDF-1.7 fake");
      const up = await makeRawRequest("PUT", base + "/attach", Buffer.from("receipt bytes"), { "Content-Type": "application/pdf" }, 5000);
      assert.deepStrictEqual(up, { got: 13, type: "application/pdf" });
    } finally { server.close(); }
  });

  if (failed) { console.log(failed + " failed"); process.exit(1); }
  console.log("all passed");
})();
