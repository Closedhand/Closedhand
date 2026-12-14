// Sends the code for the second step of signing in through the personal URL
// (webapp/sign-in-code.js makes and checks it). Every chat app linked to the
// person gets it, whatever their update settings: a sign-in can't wait for a
// digest or a chosen channel. With no chat that takes it, it goes to their
// own inbox from Closedhand's email address, when that is turned on. The
// code itself is never logged.

// Every chat app the bot can message (lib/messaging.js sendToPlatform). A
// WhatsApp linked as a device on the person's own number is "whatsapp_linked";
// leaving it out once sent the code only to Telegram.
const NAMES = { telegram: "Telegram", whatsapp_linked: "WhatsApp" };

// A code to reset the dashboard password (the sign-in page's Forgot
// password?): ten characters (webapp/sign-in-code.js), sent in two groups of
// five to read and type. Anyone with the address can ask for one, so it says
// plainly that someone asked, and that nothing changes unless the code is used.
const RESET_CODE = /^[A-HJ-NP-Z2-9]{10}$/;
function resetText(code, from) {
  return `Someone asked to reset your Closedhand dashboard password${from ? ` (the request came from ${from})` : ""}. `
    + `The reset code is ${code.slice(0, 5)} ${code.slice(5)}. It works once, for 10 minutes.\n\n`
    + "If it wasn't you, nothing changes unless this code is used, so don't share it.";
}
// Said once the password was changed with a reset code.
function changedText(from) {
  return `Your Closedhand dashboard password was just changed with a reset code${from ? ` (from ${from})` : ""}, and every browser that was signed in was signed out.\n\n`
    + "If this wasn't you, reset it again from the dashboard's sign-in page.";
}

function codeText(code, from) {
  return `Your Closedhand sign-in code is ${code}. It works once, for 10 minutes.\n\n`
    + `If you didn't just sign in, someone has your dashboard password${from ? ` (the attempt came from ${from})` : ""}. `
    + "Change it on the computer running Closedhand.";
}

// Where the code went, as the sign-in page names it: "your Telegram", "your
// email". Empty when nothing could take it.
// In Telegram a code comes with a Copy code button: iOS offers codes above
// the keyboard only from Messages and Mail, so one tap is the next best.
async function deliver(userId, code, from, deps = {}) {
  return deliverText(userId, codeText(code, from), "Your Closedhand sign-in code", deps, code);
}
// Any message about signing in, to the same places a sign-in code goes.
async function deliverText(userId, text, subject, deps = {}, copy = "") {
  const db = deps.db || require("./db").supabase;
  const sendToPlatform = deps.sendToPlatform || require("./messaging").sendToPlatform;
  const { data: links, error } = await db.from("chat_links").select("platform, platform_user_id").eq("user_id", userId);
  if (error) throw new Error(`chat links unavailable (${error.message})`);
  const sent = new Set();
  for (const link of links || []) {
    const name = NAMES[link.platform];
    if (!name || sent.has(name)) continue;
    try {
      await sendToPlatform(link.platform, link.platform_user_id, text, copy ? { copy } : {});
      sent.add(name);
    } catch (e) {
      console.log(`[sign-in] code not delivered by ${name}: ${e.message}`);
    }
  }
  if (sent.size) return [...sent].map((name) => `your ${name}`);
  const sendToOwner = deps.sendToOwner || require("./assistant-email").sendToOwner;
  try {
    await sendToOwner(userId, subject, text, { sealed: true });
    return ["your email"];
  } catch (e) {
    console.log(`[sign-in] code not delivered by email: ${e.message}`);
    return [];
  }
}

// POST /internal/sign-in-code on the bot, for the webapp: { code, from },
// and purpose "reset" for a password reset code. POST
// /internal/password-changed: { from }, said once a reset code changed it.
function register(app, deps = {}) {
  const verifyToken = deps.verifyToken || require("./web-chat-ws").verifyToken;
  app.post("/internal/sign-in-code", async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    const code = String((req.body || {}).code || "");
    const reset = (req.body || {}).purpose === "reset";
    if (!(reset ? RESET_CODE : /^\d{6}$/).test(code)) return res.status(400).json({ error: "No code to send." });
    const from = String((req.body || {}).from || "").slice(0, 60);
    try {
      const sentTo = reset
        ? await deliverText(userId, resetText(code, from), "Your Closedhand password reset code", deps, code)
        : await deliver(userId, code, from, deps);
      if (!sentTo.length) {
        return res.status(409).json({ error: reset
          ? "Closedhand has no chat app or email to send a reset code to, so the password can't be reset this way."
          : "Closedhand has no chat app or email to send a sign-in code to. Sign in on the computer running Closedhand, at http://localhost:3000, and link Telegram or WhatsApp." });
      }
      console.log(`[sign-in] code sent to ${sentTo.join(" and ")}`);
      res.json({ sentTo });
    } catch (e) {
      console.error(`[sign-in] code not sent: ${e.message}`);
      res.status(503).json({ error: "Closedhand couldn't send your sign-in code just now. Try again in a minute." });
    }
  });
  app.post("/internal/password-changed", async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    try {
      const sentTo = await deliverText(userId, changedText(String((req.body || {}).from || "").slice(0, 60)), "Your Closedhand password was changed", deps);
      res.json({ sentTo });
    } catch (e) {
      console.error(`[sign-in] password change not told: ${e.message}`);
      res.status(503).json({ error: "not told" });
    }
  });
}

module.exports = { register, deliver, deliverText, codeText, resetText, changedText };
