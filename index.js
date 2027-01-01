// index.js — Startup wiring for Closedhand bot
// All logic lives in lib/ modules. This file creates clients, assigns them
// to the shared context, calls platform setup(), and starts the server.

require("dotenv").config();

// Secrets leave the process environment before anything else loads: reads
// still work through process.env, each one is logged, and programs started
// from here inherit none of them (crypto-tokens.js, guardEnvironment).
require("./crypto-tokens").guardEnvironment();
// A copy of the log in the storage folder, which updates do not wipe (lib/log-file.js).
require("./lib/log-file").keepLog("bot");

// Stop at boot without a valid encryption key or with a missing or placeholder
// shared secret, rather than store sign-ins unencrypted or accept forged
// web chat tickets.
require("./crypto-tokens").assertReady();
require("./lib/required-secrets").requireSecret("WS_AUTH_SECRET");

// A Closedhand moving to another computer, or moved, starts nothing here, so
// two never answer the same chat (lib/move-marker.js, webapp/move.js).
if (require("./lib/move-marker").read()) return require("./lib/move-idle").start();

// Prevent unhandled rejections from crashing the process
process.on("unhandledRejection", (reason, promise) => {
  console.error("[FATAL] Unhandled rejection:", reason?.message || reason);
});
const TelegramBot = require("node-telegram-bot-api");

// Shared context singleton — every module reads/writes state through this
const ctx = require("./lib/context");

// --- Environment ---
const WA_PORT = process.env.PORT || 3000;

// Boot with nothing: the process starts even with no keys configured. Anything
// unconfigured is skipped here and activated later from first-run setup, rather
// than exiting. The models come from Settings (lib/llm.js).

// --- Telegram ---
// The bot runs while a token is saved (the setup page's save, or .env), and
// follows it within seconds, no restart: a new token starts that bot, and
// Disconnect on the dashboard, which forgets the token, stops it. Left
// polling, the next person to message it could have claimed it.
let telegramToken = null;
async function followTelegramToken() {
  let token;
  try { token = (await require("./lib/config").getConfStrict("TELEGRAM_BOT_TOKEN")) || null; }
  catch (_) { return; } // settings unreadable for a moment: keep what runs
  if (token === telegramToken) return;
  if (ctx.bot) {
    const old = ctx.bot;
    ctx.bot = null;
    await old.stopPolling({ cancel: true }).catch(() => {});
    console.log("[telegram] The bot's token was removed or changed: stopped.");
  }
  telegramToken = token;
  if (!token) return;
  const bot = require("./lib/follow-on").splitTelegram(require("./lib/telegram-in-app").telegramInApp(new TelegramBot(token, { polling: { autoStart: false } })));
  // Until the person's chat is linked, nothing sent before now is read:
  // only setup's link claims the bot (lib/access.js).
  let claimed = true;
  try { claimed = !!(await require("./lib/access").boundSender("telegram")); } catch (_) {}
  if (!claimed) await bot.deleteWebHook({ drop_pending_updates: true }).catch((e) => console.error("[telegram] could not drop old messages:", e.message));
  ctx.bot = bot;
  telegramHandler.setup();
  await bot.startPolling();
  console.log("[telegram] Polling started.");
}

// Express: the web chat's socket and the routes the dashboard calls.
ctx.expressApp = require("express")();
// JSON up to the usual 100 KB. Routes that
// take more parse their own body with their own limit (File Search's pictures
// to embed, passages to rank, speech): this parser refused them before theirs
// ever ran, so photos were never embedded by what they show.
const OWN_BODY = new Set(["/internal/line/events", "/internal/embed", "/internal/rerank", "/internal/hear", "/internal/dictation"]);
const jsonBody = require("express").json();
ctx.expressApp.use((req, res, next) => (OWN_BODY.has(req.path) ? next() : jsonBody(req, res, next)));

// Gateway proxy — sandbox containers call back through this
ctx.expressApp.use("/gateway", require("./lib/gateway"));

// --- Infrastructure modules ---
const { connectAllMCPServers } = require("./lib/mcp");
const { loadAllSkills } = require("./lib/skills");
const { registerAllSchedules } = require("./lib/scheduling");
const { startFlightTracking } = require("./lib/flights-scheduler");
const { registerAutomationCrons } = require("./lib/automations");
const { startPulse } = require("./lib/pulse");
// Loaded early: when this process started is when Closedhand came back (lib/away.js).
const away = require("./lib/away");
const { startDataSync } = require("./lib/services/data-sync");

// --- Platform handlers ---
const telegramHandler = require("./lib/platforms/telegram");
const webHandler = require("./lib/platforms/web");

// The chat apps: Telegram, LINE, WhatsApp as a linked device, and the web chat.
// telegram.setup() registers on ctx.bot, so it waits for the bot to exist
// (followTelegramToken), one look at a time.
let _followingTelegram = null;
const followTelegram = () => {
  if (!_followingTelegram) _followingTelegram = followTelegramToken().catch((e) => console.error("[telegram]", e.message)).finally(() => { _followingTelegram = null; });
};
followTelegram();
const tgWatcher = setInterval(followTelegram, 5000);
if (tgWatcher.unref) tgWatcher.unref();
// WhatsApp starts once the setup page has written its connection row.
require("./lib/platforms/whatsapp-linked").setup();
// A restart used to kill the process outright. WhatsApp's keys on disk could
// then lag what was in memory, and the phone could not read the next message.
let _stopping = false;
async function closeCleanly(signal, code = 0) {
  if (_stopping) return;
  _stopping = true;
  console.log(`[shutdown] ${signal}: closing WhatsApp and flushing usage`);
  // Within the Mac app's 22 seconds before it ends the bot outright
  // (desktop Supervisor.swift terminate).
  const finish = setTimeout(() => process.exit(code), 12000);
  // The models on this computer are ended, whatever they are on
  // (lib/local-models.js stop).
  const models = require.cache[require.resolve("./lib/local-models")];
  await Promise.allSettled([
    (async () => require("./lib/platforms/whatsapp-linked").closeForShutdown())(),
    models ? models.exports.stop() : null,
  ]);
  try { await require("./lib/usage").flushUsage(); } catch (_) {}
  clearTimeout(finish);
}
async function stopCleanly(signal) {
  await closeCleanly(signal);
  process.exit(0);
}
process.on("SIGTERM", () => stopCleanly("SIGTERM"));
process.on("SIGINT", () => stopCleanly("SIGINT"));
require("./lib/phone-link-delivery").setup();
// Self-host: read the inbox as soon as Google is connected, so the first
// chat message already has something to show.
require("./lib/onboarding").watchForFirstGoogle();
webHandler.setup();
// LINE hands messages to the dashboard, which passes them on (webapp/line-door.js).
require("./lib/platforms/line").setup(ctx.expressApp);
require("./lib/assistant-email").setup();

// Health check
ctx._lastMessageTime = Date.now();
// busy: a reply is being written or a message waits for one. The Mac app
// installs an update only when this is false; a background task carries on
// after the restart by itself.
ctx.expressApp.get("/health", (req, res) => {
  const busy = Object.values(ctx.currentAsk || {}).some(Boolean) || Object.values(ctx.pendingIncoming || {}).some((n) => n > 0);
  res.json({ status: "ok", platform: "closedhand-bot", uptime: process.uptime(), busy });
});
// The files on emails Closedhand keeps, asked for by the dashboard (lib/mail-file.js).
require("./lib/mail-file").register(ctx.expressApp);
require("./lib/draft-review").register(ctx.expressApp);
require("./lib/sign-in-code").register(ctx.expressApp);
// The dashboard starts the bot again when a move begins or ends (webapp/move.js),
// and while the account is deleted, when linked WhatsApp is logged out first.
require("./lib/move-idle").registerRestart(ctx.expressApp, () => closeCleanly("restart", 1), () => require("./lib/platforms/whatsapp-linked").logOut());
// The web chat's mic, written out by the built-in speech to text (lib/dictation.js).
require("./lib/dictation").register(ctx.expressApp);
// Recordings and videos File Search finds, written out the same way (lib/hear-route.js).
require("./lib/hear-route").register(ctx.expressApp);
// Every LLM request counts as Closedhand being busy (lib/idle.js).
require("./lib/model-wire").onRequest(require("./lib/idle").touch);
// File Search embeds with the local model through the bot (lib/embed-route.js).
require("./lib/embed-route").register(ctx.expressApp);
// And ranks its results with the local model the same way (lib/rerank-route.js).
require("./lib/rerank-route").register(ctx.expressApp);
// Closedhand Code searches the web as the chat does (lib/code-search-route.js).
require("./lib/code-search-route").register(ctx.expressApp);
// And uses their GitHub connection where the Mac has no sign-in (lib/code-github-route.js).
require("./lib/code-github-route").register(ctx.expressApp);
// And tells them in their chat app when a job ends or needs them (lib/code-told.js).
require("./lib/code-told").register(ctx.expressApp);
// Image generation on this computer, turned on from Settings (lib/image-generation.js).
require("./lib/image-generation").register(ctx.expressApp);

// Keepalive: prevent Railway container sleep, warm DB connection
setInterval(async () => {
  try {
    // 1. Self-ping to prevent container sleep
    fetch(`http://localhost:${WA_PORT}/health`).catch(() => {});

    // 2. Warm Supabase connection if idle > 5 minutes
    if (Date.now() - (ctx._lastMessageTime || 0) > 300000) {
      const { supabase } = require("./user-store");
      supabase.from("profiles").select("id").limit(1).then(() => {}).catch(() => {});
    }
  } catch (_) {}
}, 240000); // Every 4 minutes

// --- Agent infrastructure ---
const { resumeAgents } = require("./lib/agents");

// --- Start ---
async function main() {
  // Schema first: an install created before a change shipped has no other way
  // to receive it (the baseline schema is applied once, on an empty volume).
  // No-ops on the hosted driver and never throws, so a bad migration cannot
  // stop the bot booting.
  await require("./lib/migrations").runPendingMigrations();
  // Image generation's state is kept in settings, written by a function the
  // database has only once brought up to date (lib/image-generation.js).
  require("./lib/image-generation").boot().catch((e) => console.error("[images] start:", e.message));
  // Single-tenant: ensure the one admin exists before pulse/data-sync enumerate users.
  await require("./lib/admin").ensureAdmin();
  await connectAllMCPServers();
  loadAllSkills();
  // Learned skills nobody has needed for two months go (lib/skill-learning.js).
  require("./lib/skill-learning").startUpkeep();
  // Once a day, requests the person keeps making at a steady rhythm become routine offers (lib/routine-offers.js).
  require("./lib/routine-offers").startRoutineOffers();
  registerAllSchedules();
  startFlightTracking();
  require("./lib/bookings").startBookingsDiscovery();
  require("./lib/goal-check-ins").startGoalCheckIns();
  resumeAgents();
  await registerAutomationCrons();
  // Routines that wait for something to happen look at what the sync
  // brought in, once a minute (lib/watches.js).
  require("./lib/watches").start();
  // Closedhand Managed Models: a first month ending, fair use nearly used, and
  // closedhand.com's notices, each said once (lib/included-credit.js).
  require("./lib/included-credit").start();
  away.start();
  // A report the person sent, said once when it is fixed (lib/bug-reports.js).
  require("./lib/bug-reports").start();
  // A line whenever memory reaches a new high, with what was running then.
  require("./lib/memory-watch").start();
  // Copies of chat answers archived three months ago are deleted (lib/page-expiry.js).
  require("./lib/page-expiry").start();
  // Files sent to Closedhand go 90 days on, fetched working copies a day on.
  require("./lib/file-expiry").start();
  // A sign-in to do again that could not be told yet (lib/connection-alert.js).
  require("./lib/connection-alert").start();
  // A connected service's long job (a video, say), checked in the background
  // and carried on in its chat when it ends (lib/tool-waits.js).
  require("./lib/tool-waits").start();
  // Crypto payment requests still open are watched again (lib/crypto-checkout.js).
  require("./lib/crypto-checkout").start();
  // Messages held in quiet hours go when they end (lib/proactive.js).
  require("./lib/proactive").start();
  // Reply drafts Closedhand made on its own go after 24 hours if untouched (lib/prepared-drafts.js).
  require("./lib/prepared-drafts").start();
  await startPulse();
  // Warm the runtime-config cache before anything reads it synchronously:
  // getConfCached returns undefined on a cold cache, and the embedder's
  // choice (LOCAL_EMBED_MODEL_ID) is read that way as indexing starts.
  try { await require("./lib/config").getConf("LOCAL_EMBED_MODEL_ID"); } catch (_) {}
  startDataSync();
  require("./lib/services/wa-digest").startWhatsAppDigest();
  // Projects follow what comes in from the people in them (lib/projects.js).
  require("./lib/projects").startFollowing();
  require("./lib/sandbox").startSandboxJanitor();
  require("./lib/local-models").preload();
  // Gives any row of the index without a vector its vector.
  require("./lib/embed-backfill").start();

  // Start the Express server
  // The bot answers this computer alone (127.0.0.1) unless LISTEN_HOST
  // names where else, as the dashboard does. In Closedhand's container images
  // (CLOSEDHAND_CONTAINER) it listens on every interface of the container,
  // since the other containers and a host's own network call it.
  const server = ctx.expressApp.listen(WA_PORT, process.env.LISTEN_HOST || (process.env.CLOSEDHAND_CONTAINER ? undefined : "127.0.0.1"), () => {
    console.log(`🌐 Webhook server listening on port ${WA_PORT}`);
  });

  // Attach Bridge WebSocket server
  const { setupBridgeServer } = require("./lib/bridge-server");
  setupBridgeServer(server);

  // Attach Web Chat WebSocket server (direct browser-to-bot)
  const { setupWebChatServer } = require("./lib/web-chat-ws");
  setupWebChatServer(server);

  console.log("☁️  Closedhand cloud bot is running!");
  console.log("User data: Supabase");
  console.log("Waiting for Telegram + WhatsApp messages...");

  // Notice the lid closing: a frozen process wakes with a jumped clock.
  require("./lib/sleep-watch").start();

  // Resume user messages that a redeploy interrupted mid-processing.
  // Delayed so platform connections (Telegram bot, WhatsApp) are up first.
  setTimeout(() => {
    require("./lib/resume").resumeInterruptedMessages()
      .catch(e => console.error("[Resume] startup pass failed:", e.message));
  }, 12000);

}

main();

