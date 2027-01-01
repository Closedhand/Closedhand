// lib/access.js — Inbound sender access control (single-tenant hardening).
//
// Every inbound message resolves to the one admin, so a platform bot token
// effectively grants admin access to anyone who can message the bot. An
// unclaimed platform binds to the one sender who claims it (recorded as the
// chat_links delivery target by getUserByPlatform), and every other sender is
// politely refused. ALLOWED_<PLATFORM>_IDS (comma-separated sender ids)
// extends the bound sender, and on a still-unclaimed platform it says who may
// claim.
//
// e.g. ALLOWED_TELEGRAM_IDS=12345,67890. On Telegram and LINE Closedhand is an
// account anyone could message, so the first to message it does not claim it:
// only the secret does, in the message the link setup and the dashboard show
// fills in (telegramLink in webapp/server.js, webapp/line-door.js), and it
// works once. In LINE that message can be written over, so whoever writes
// anything else is shown on the setup page, for the person to say it is them. WhatsApp is the person's own account, linked.

const crypto = require("crypto");

const REFUSAL_MESSAGE =
  "Sorry, this is a private Closedhand assistant, already linked to its owner, so I can't chat here.";
// To anyone messaging a bot nobody has claimed yet, its owner included when
// they found it by name rather than by setup's link.
const UNCLAIMED_MESSAGE =
  "This Closedhand isn't linked to anyone on Telegram yet. To link yours, scan the QR code or open the link on the setup page or the dashboard, then tap Start.";
const UNCLAIMED_LINE =
  "This Closedhand isn't linked to anyone on LINE yet. If it's yours, press Yes, that's me on its setup page.";
// Where Closedhand is an account anyone could message: the secret that claims
// it, and what a stranger is told until someone has.
const CLAIMED_BY_LINK = {
  telegram: { secret: "TELEGRAM_CLAIM_SECRET", unclaimed: UNCLAIMED_MESSAGE, given: /^\/start\s+([\w-]{16,64})\s*$/ },
  line: { secret: "LINE_CLAIM_SECRET", unclaimed: UNCLAIMED_LINE, given: /(?:^|[^a-z0-9-])([a-z0-9]{5}-[a-z0-9]{5})(?![a-z0-9-])/ },
};

function envList(platform) {
  const raw = process.env[`ALLOWED_${String(platform).toUpperCase()}_IDS`];
  if (!raw) return [];
  return raw.split(",").map((s) => s.trim()).filter(Boolean);
}

// The sender bound to a platform, null when it is unclaimed. Throws when the
// database could not say.
async function boundSender(platform) {
  const { supabase } = require("./db");
  const { getAdminUserId } = require("./admin");
  const { data, error } = await supabase
    .from("chat_links")
    .select("platform_user_id")
    .eq("user_id", getAdminUserId())
    .eq("platform", platform)
    .limit(1);
  if (error) throw new Error(error.message || error.code || String(error));
  return (data && data[0] && data[0].platform_user_id) || null;
}

// Whether a message is the claim setup's link sends.
async function isClaim(platform, text) {
  if (!CLAIMED_BY_LINK[platform]) return false;
  const given = (String(text || "").match(CLAIMED_BY_LINK[platform].given) || [])[1];
  if (!given) return false;
  const secret = await require("./config").getConf(CLAIMED_BY_LINK[platform].secret);
  if (!secret) return false;
  const digest = (v) => crypto.createHash("sha256").update(String(v)).digest();
  return crypto.timingSafeEqual(digest(given), digest(secret));
}

// Returns { allowed, refuse, claim }. refuse=true means a polite refusal is
// appropriate (the sender is a stranger); refuse=false on a DB error means
// drop silently so a transient outage never tells the real owner the
// instance belongs to someone else. claim=true: this message claims the
// platform, and spendClaim() is called once it is bound.
async function checkSenderAccess(platform, senderId, text) {
  const sender = String(senderId);
  const list = envList(platform);
  if (list.includes(sender)) return { allowed: true };

  let bound;
  try {
    bound = await boundSender(platform);
  } catch (e) {
    console.error(`[access] chat_links lookup failed on ${platform}, dropping message from ${sender}:`, e.message);
    return { allowed: false, refuse: false };
  }
  if (!bound) {
    // Unclaimed. With an allowlist only those on it may claim; Telegram and
    // LINE otherwise take setup's link, and other platforms the first sender.
    if (list.length) {
      console.log(`[access] refusing ${sender} on unclaimed ${platform} (not on ALLOWED_${String(platform).toUpperCase()}_IDS)`);
      return { allowed: false, refuse: true };
    }
    if (!CLAIMED_BY_LINK[platform]) return { allowed: true };
    try {
      if (await isClaim(platform, text)) return { allowed: true, claim: true };
    } catch (e) {
      console.error(`[access] could not check the claim on ${platform}:`, e.message);
      return { allowed: false, refuse: false };
    }
    console.log(`[access] refusing ${sender} on unclaimed ${platform} (not setup's link)`);
    return { allowed: false, refuse: true, unclaimed: true, message: CLAIMED_BY_LINK[platform].unclaimed };
  }
  if (bound === sender) return { allowed: true };
  console.log(`[access] refusing ${sender} on ${platform} (bound to another sender)`);
  return { allowed: false, refuse: true };
}

// The secret claimed the platform: it never claims again.
async function spendClaim(platform) {
  if (!CLAIMED_BY_LINK[platform]) return;
  await require("./config").setConf({ [CLAIMED_BY_LINK[platform].secret]: null });
}

// One polite refusal per sender per boot, fire-and-forget. `send` is a thunk
// receiving the message text and using the platform's own send primitive.
const _refused = new Set();
function sendRefusal(platform, senderId, verdict, send) {
  if (!verdict || !verdict.refuse) return;
  const key = `${platform}:${senderId}`;
  if (_refused.has(key)) return;
  _refused.add(key);
  Promise.resolve().then(() => send(verdict.message || REFUSAL_MESSAGE)).catch(() => {});
}

module.exports = { checkSenderAccess, spendClaim, boundSender, sendRefusal, REFUSAL_MESSAGE, UNCLAIMED_MESSAGE, UNCLAIMED_LINE };
