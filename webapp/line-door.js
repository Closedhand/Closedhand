// webapp/line-door.js: where LINE comes in.
//
// LINE hands over what the person writes, and fetches the pictures Closedhand
// sends, at the personal URL, so these two answer without a sign-in. A
// message is taken only with LINE's own signature, made with the channel
// secret; a picture only by a name nobody can guess. Both are the bot's
// (lib/platforms/line.js); this passes them on. Setting it up is here too.
const crypto = require("crypto");
const { Readable } = require("stream");
const { getConf, setConf, dashboardBase } = require("./config");
const { BOT_INTERNAL_URL, botToken } = require("./bot-call");
const { getAdminUserId } = require("./admin");
const { forLine } = require("./line-places");

const HOOK = "/line/webhook";
const NAME = /^[0-9a-f]{40}\.(jpg|png|mp4)$/;

function signed(body, given, secret) {
  if (!secret || !given) return false;
  const a = Buffer.from(String(given), "base64");
  const b = crypto.createHmac("sha256", secret).update(body).digest();
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const ask = (path, options = {}) => fetch(BOT_INTERNAL_URL + path, {
  ...options, headers: { ...(options.headers || {}), "x-closedhand-token": botToken(getAdminUserId()) },
});

// Offered to those LINE is for (line-places.js), by the time zone they live in
// and the languages they read. One already set up shows wherever they are.
const offered = async (zone, ...langs) => forLine(zone, ...langs) || !!(await getConf("LINE_CHANNEL_ID"));

// Before the dashboard reads bodies as JSON: the signature is of the exact
// bytes sent.
function mount(app, express) {
  let refusedAt = 0;
  app.post(HOOK, express.raw({ type: () => true, limit: "1mb" }), async (req, res) => {
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    try {
      if (!signed(body, req.get("x-line-signature"), await getConf("LINE_CHANNEL_SECRET"))) {
        if (Date.now() - refusedAt > 60000) { refusedAt = Date.now(); console.warn("[line] something was refused: not signed with this account's channel secret"); }
        return res.status(401).end();
      }
      const r = await ask("/internal/line/events", { method: "POST", headers: { "Content-Type": "application/json" }, body, signal: AbortSignal.timeout(10000) });
      // LINE sends it again when told it was not taken, where that is on.
      res.status(r.ok ? 200 : 503).end();
    } catch (e) {
      console.warn("[line] message not passed on:", e.message);
      res.status(503).end();
    }
  });
  app.get("/line/file/:name", async (req, res) => {
    if (!NAME.test(req.params.name)) return res.status(404).end();
    try {
      const r = await ask(`/internal/line/file/${req.params.name}`, { method: req.method, headers: req.headers.range ? { range: req.headers.range } : {}, signal: AbortSignal.timeout(120000) });
      res.status(r.status);
      for (const h of ["content-type", "content-length", "content-range", "accept-ranges"]) if (r.headers.get(h)) res.set(h, r.headers.get(h));
      res.set({ "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex", "Cache-Control": "private, max-age=86400" });
      if (!r.body || req.method === "HEAD") return res.end();
      Readable.fromWeb(r.body).on("error", () => res.destroy()).pipe(res);
    } catch (_) { if (!res.headersSent) res.status(503); res.end(); }
  });
}

// The chat with the person's account. Until their own is linked it carries
// the message that claims it, which works once (lib/access.js), as
// Telegram's Start does; after that, only the chat. The message reads as one
// they would write, in their language, with the secret at its end: ten of 31
// letters and digits, none easily taken for another.
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789", CLAIM = /^[a-z0-9]{5}-[a-z0-9]{5}$/;
const five = () => Array.from({ length: 5 }, () => LETTERS[crypto.randomInt(LETTERS.length)]).join("");
const newClaim = () => `${five()}-${five()}`;
const HELLO = { en: (code) => `Hi Closedhand, it's me (${code})`, ja: (code) => `Closedhand、私です（${code}）` };
async function link(supabase, lang) {
  const id = await getConf("LINE_BASIC_ID");
  if (!/^@[\w.-]+$/.test(id || "")) return null;
  const chat = `https://line.me/R/oaMessage/${encodeURIComponent(id)}/`;
  const { data, error } = await supabase.from("chat_links").select("platform_user_id").eq("user_id", getAdminUserId()).eq("platform", "line").limit(1);
  if (error) throw new Error(error.message);
  if (data?.[0]?.platform_user_id) return chat;
  let secret = await getConf("LINE_CLAIM_SECRET");
  if (!CLAIM.test(secret || "")) await setConf({ LINE_CLAIM_SECRET: (secret = newClaim()) });
  return `${chat}?${encodeURIComponent((HELLO[lang] || HELLO.en)(secret))}`;
}

// Returns { status, error } when it can't be connected.
async function connect(supabase, body = {}) {
  const id = String(body.id || "").trim(), secret = String(body.secret || "").trim();
  if (!/^\d{10}$/.test(id)) return { status: 400, error: "The channel ID is ten digits." };
  if (!/^[0-9a-f]{32}$/i.test(secret)) return { status: 400, error: "The channel secret is 32 letters and digits." };
  if (!(await dashboardBase())) return { status: 409, error: "Claim your personal URL first. LINE sends your messages there." };
  let r, about;
  try {
    r = await ask("/internal/line/connect", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, secret }), signal: AbortSignal.timeout(30000) });
    about = await r.json();
  } catch (_) { return { status: 503, error: "Closedhand is still starting. Try again in a minute." }; }
  if (!r.ok) return { status: r.status, error: about.error };
  // Another account knows the person by another number, so a chat linked to
  // the one before means nothing here.
  if ((await getConf("LINE_CHANNEL_ID")) !== id) {
    const { error } = await supabase.from("chat_links").delete().eq("user_id", getAdminUserId()).eq("platform", "line");
    if (error) { console.error("[line] the old chat was not unlinked:", error.message); return { status: 500, error: "Could not save that. Try again." }; }
  }
  // LINE can go on sending to the address before for a minute, and what is
  // written then is lost, so the chat is opened after it (setup-state.js).
  await setConf({ LINE_MOVED_AT: about.moved ? Date.now() : null, LINE_CHANNEL_ID: id, LINE_CHANNEL_SECRET: secret, LINE_BASIC_ID: about.basicId, LINE_NAME: about.name || null, LINE_WEBHOOK_ON: about.on ? "1" : "0", LINE_CLAIM_SECRET: newClaim() });
  return { success: true, name: about.name, on: about.on };
}

// Who wrote while the account is nobody's yet, { id, name, text } or null, and
// the person saying whether it was them.
const asking = () => ask("/internal/line/asking", { signal: AbortSignal.timeout(3000) }).then(async (r) => { const who = r.ok ? await r.json() : {}; return who.id ? who : null; }, () => null);
async function itsMe({ id, yes } = {}) {
  try {
    const r = await ask("/internal/line/asking", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: String(id || ""), yes: yes === true }), signal: AbortSignal.timeout(15000) });
    return { status: r.status, ...(await r.json()) };
  } catch (_) { return { status: 503, error: "Closedhand is still starting. Try again in a minute." }; }
}

// What the page says of the month's free messages: { limit, used }, or {}.
const month = () => ask("/internal/line/month", { signal: AbortSignal.timeout(8000) }).then((r) => (r.ok ? r.json() : {}), () => ({}));

const forget = () => setConf(process.env.LINE_CHANNEL_ID
  ? { LINE_CLAIM_SECRET: newClaim() }
  : { LINE_CHANNEL_ID: null, LINE_CHANNEL_SECRET: null, LINE_BASIC_ID: null, LINE_NAME: null, LINE_WEBHOOK_ON: null, LINE_CLAIM_SECRET: null, LINE_MOVED_AT: null });

module.exports = { mount, offered, link, connect, asking, itsMe, month, forget, signed };
