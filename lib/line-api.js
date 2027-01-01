// lib/line-api.js: what Closedhand asks of LINE. The person's own LINE
// Official Account gives a channel ID and a channel secret; from those LINE
// gives a pass good for 15 minutes, as often as asked, so nothing longer
// lived is ever kept (developers.line.biz, "stateless channel access token").
const crypto = require("crypto");

const API = "https://api.line.me", DATA = "https://api-data.line.me";
const TIMEOUT_MS = 15000;

const conf = (key) => require("./config").getConf(key);
async function channel() {
  const [id, secret] = await Promise.all([conf("LINE_CHANNEL_ID"), conf("LINE_CHANNEL_SECRET")]);
  return id && secret ? { id: String(id), secret: String(secret) } : null;
}

// status: LINE's answer, 0 when it could not be reached.
function failed(status, message) { return Object.assign(new Error(`LINE: ${message || status}`), { status, line: true }); }

let _pass = null; // { of, token, until }
async function pass(who, { fresh = false, fetch = globalThis.fetch } = {}) {
  const of = crypto.createHash("sha256").update(`${who.id}:${who.secret}`).digest("hex");
  if (!fresh && _pass && _pass.of === of && _pass.until > Date.now()) return _pass.token;
  let res;
  try {
    res = await fetch(`${API}/oauth2/v3/token`, { method: "POST", signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "client_credentials", client_id: who.id, client_secret: who.secret }).toString() });
  } catch (e) { throw failed(0, e.message); }
  const said = await res.json().catch(() => ({}));
  if (!res.ok || !said.access_token) throw Object.assign(failed(res.status, said.error_description || said.error), { refused: res.status >= 400 && res.status < 500 && res.status !== 429 });
  _pass = { of, token: said.access_token, until: Date.now() + Math.max(60, (Number(said.expires_in) || 900) - 60) * 1000 };
  return _pass.token;
}

// One request. who: a channel being set up, before it is kept.
async function call(method, path, body = null, { who = null, headers = {}, data = false, raw = false, fetch = globalThis.fetch } = {}) {
  who = who || (await channel());
  if (!who) throw failed(0, "not set up");
  for (let again = false; ; again = true) {
    const token = await pass(who, { fresh: again, fetch });
    let res;
    try {
      res = await fetch((data ? DATA : API) + path, { method, signal: AbortSignal.timeout(raw ? 120000 : TIMEOUT_MS),
        headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}), ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
    } catch (e) { throw failed(0, e.message); }
    if (res.status === 401 && !again) continue; // the pass ran out early
    if (raw) return res;
    const said = await res.json().catch(() => ({}));
    if (!res.ok) throw failed(res.status, [said.message, ...(said.details || []).map((d) => `${d.property}: ${d.message}`)].filter(Boolean).join("; "));
    return said;
  }
}

const reply = (replyToken, messages, o) => call("POST", "/v2/bot/message/reply", { replyToken, messages }, o);
// Counts as one of the month's messages, however many it holds. Tried again
// when LINE could not be reached, under a key that keeps it from going twice.
async function push(to, messages, o = {}) {
  const key = crypto.randomUUID();
  for (let n = 1; ; n++) {
    try { return await call("POST", "/v2/bot/message/push", { to, messages }, { ...o, headers: { "X-Line-Retry-Key": key } }); }
    catch (e) {
      if (e.status === 409) return {}; // the first try did go
      if (n >= 3 || !(e.status === 0 || e.status >= 500)) throw e;
      await new Promise((r) => setTimeout(r, (o.wait ?? 1500) * n));
    }
  }
}
const loading = (chatId, loadingSeconds = 60) => call("POST", "/v2/bot/chat/loading/start", { chatId, loadingSeconds });
const info = (o) => call("GET", "/v2/bot/info", null, o);
// The month's free messages: { limit, used }, limit null where the plan has none.
async function month() {
  const [quota, spent] = await Promise.all([call("GET", "/v2/bot/message/quota"), call("GET", "/v2/bot/message/quota/consumption")]);
  return { limit: quota.type === "limited" ? Number(quota.value) : null, used: Number(spent.totalUsage) || 0 };
}
// Where LINE passes on what the person writes, and whether it does ("Use webhook").
const setWebhook = (endpoint, o) => call("PUT", "/v2/bot/channel/webhook/endpoint", { endpoint }, o);
async function webhook(o) {
  try { return await call("GET", "/v2/bot/channel/webhook/endpoint", null, o); }
  catch (e) { if (e.status === 404) return { endpoint: null, active: false }; throw e; }
}

// A picture, video, recording or file someone sent, as { buffer, type }. A
// long video is still being made ready when its message arrives.
const MOST_BYTES = 100 * 1024 * 1024;
async function content(id, { tries = 30, wait = 2000 } = {}) {
  for (let n = 1; ; n++) {
    const res = await call("GET", `/v2/bot/message/${encodeURIComponent(id)}/content`, null, { data: true, raw: true });
    if (res.status === 202 && n < tries) { await new Promise((r) => setTimeout(r, wait)); continue; }
    if (res.status !== 200) throw failed(res.status, "file not given");
    if (Number(res.headers.get("content-length") || 0) > MOST_BYTES) throw Object.assign(failed(413, "file too big"), { tooBig: true });
    return { buffer: Buffer.from(await res.arrayBuffer()), type: String(res.headers.get("content-type") || "").split(";")[0].trim() };
  }
}

// Whether LINE sent this: its signature over the exact bytes, by the secret.
function signed(body, signature, secret) {
  if (!secret || !signature) return false;
  const want = crypto.createHmac("sha256", secret).update(body).digest();
  const given = Buffer.from(String(signature), "base64");
  return want.length === given.length && crypto.timingSafeEqual(want, given);
}

module.exports = { channel, call, reply, push, loading, info, month, setWebhook, webhook, content, signed, _forget: () => { _pass = null; } };
