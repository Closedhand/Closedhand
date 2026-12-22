// lib/context.js — Shared state for the bot with per-task user context.
//
// User-scoped fields (activeUserStore/activeUserId/activeChatId/activeThreadId/
// activePlatform/store) are backed by AsyncLocalStorage: every
// mutex-held task runs inside its own context bubble, so concurrent work for
// DIFFERENT users cannot clobber each other's "active user" no matter which of
// the ~320 call sites reads ctx. Bubbles inherit the currently visible values
// at entry (so legacy flows that set globals before acquiring the mutex keep
// working), and all writes inside a bubble stay inside it.
//
// Infra fields (bot clients, queues, openQuestions, MCP, crons) remain
// genuinely global on purpose: they must be shared across tasks.

const { AsyncLocalStorage } = require("async_hooks");
const _als = new AsyncLocalStorage();

// Tripwire: user-scoped ctx touched OUTSIDE any bubble means a code path is
// missing mutex/bubble wrapping and could interleave with other background
// work. Logged (throttled) so stragglers surface in production logs; once
// logs stay quiet, the global fallback can be removed entirely so missed
// paths fail loudly. CTX_STRICT=off disables.
const _strictWarned = new Map();
function _warnUnbubbled(field) {
  if ((process.env.CTX_STRICT || "warn") === "off") return;
  const now = Date.now();
  if (now - (_strictWarned.get(field) || 0) < 600000) return; // 10 min per field
  _strictWarned.set(field, now);
  const stack = new Error().stack.split("\n").slice(2, 5).join("\n");
  console.warn(`[ctx-strict] user-scoped ctx.${field} accessed outside a context bubble:\n${stack}`);
}

let _store = {
  conversations: {},
  schedules: [],
  notes: {},
  summaries: {},
  attachments: {},
  location: null,
  pulse: {
    enabled: false,
    intervalMinutes: 20,
    proactiveLevel: "medium",
    quietStart: 22,
    quietEnd: 7,
    deliveryPlatforms: [],
    lastRun: null,
    lastNotified: null,
  },
};

let _activeUserStore = null;
let _activeUserId = null;
let _activeChatId = null;
let _activeThreadId = null;
const _platformByUser = new Map(); // Per-user platform context (prevents cross-user race conditions)

let _bot = null;
let _expressApp = null;

// MCP state
let _mcpClients = {};
let _allMcpTools = [];
let _mcpConfig = null;

// Scheduling & pulse
let _cronJobs = {};

// Queues
let _userQueues = {};

// Confirmation & location
// The questions waiting for each person's answer (lib/open-questions.js).
let _openQuestions = {};
let _pendingLocationRequests = {};

// Telegram polling errors
let _pollingErrors = 0;


// Per-user message queue — ensures messages are processed sequentially
// Uses the shared per-user mutex so agents and chat handlers don't corrupt ctx state.
// options.text, platform and chatId say what a new message is before it
// waits: a reply already running in that chat can take it in, and a /bug
// does not wait at all (lib/fold-in.js). options.shown says it for the other
// places alone (the web chat's, which has more to say of it).
function queueUserMessage(userId, handler, options = {}) {
  const { acquireUserMutex } = require("./user-mutex");
  const fold = require("./fold-in");
  if (fold.goesStraight(userId, options.text)) return runWithInheritedContext(() => handler());
  const entry = fold.arrive(userId, options);
  // The other places they talk to Closedhand show it now, not once it is
  // answered (lib/one-chat.js arrived).
  const arrival = options.housekeeping ? null : require("./one-chat").arrived(userId, options.shown || options);
  // A quick question sent while a reply runs is answered at once, as a person
  // answers while they carry on (lib/quick-answer.js).
  // A voice note is considered once it is heard (lib/fold-in.js); a file or
  // a pin is never a quick question.
  const consider = () => { if (entry.kind === "text" && !entry.file && !entry.place && fold.waits(userId, entry)) try { require("./quick-answer").consider(userId, entry); } catch (_) { /* waits its turn as before */ } };
  if (entry && !options.housekeeping) { if (entry.hearing) entry.hearing.then(consider); else consider(); }
  // Signal BEFORE acquiring the mutex: an in-flight request for this user
  // checks this counter between tool iterations and yields (parks its work,
  // answers arrive later as a follow-up) so the new message runs sooner.
  // Housekeeping (a welcome check, a pinned message on reconnect) takes the
  // queue but is not a message: it must not make a running answer yield, or
  // a dropped connection reads as "the user said something new".
  const counts = !options.housekeeping;
  if (!module.exports.pendingIncoming) module.exports.pendingIncoming = {};
  if (counts) module.exports.pendingIncoming[userId] = (module.exports.pendingIncoming[userId] || 0) + 1;
  const queuedAt = Date.now();
  const wrapped = async () => {
    if (counts) module.exports.pendingIncoming[userId] = Math.max(0, (module.exports.pendingIncoming[userId] || 1) - 1);
    // Taken into the reply that was running, which answered it: its own
    // turn says nothing (lib/engine.js queuedAsk). Answered at once while
    // that reply ran (lib/quick-answer.js): its turn knows what was said.
    if (entry?.hearing) await entry.hearing.catch(() => {});
    if (entry?.quickDone) await entry.quickDone.catch(() => {});
    fold.leave(userId, entry);
    const bubble = _als.getStore();
    if (bubble) bubble.arrival = arrival;
    if (arrival && (entry?.folded || (typeof entry?.quick === "string" && !entry.alsoWork))) arrival.answered = true;
    if (entry?.folded) { if (bubble) bubble.foldedIn = true; }
    else if (entry && typeof entry.quick === "string" && bubble) { bubble.quickSaid = entry.quick; bubble.quickAlsoWork = !!entry.alsoWork; }
    // Time spent waiting behind this person's earlier work counts as part of
    // a slow reply too, and nothing else would show it.
    const waited = Date.now() - queuedAt;
    // Taken into the reply that was running, it was answered there: its own
    // turn's wait says nothing about how long the person waited.
    if (counts && waited > 1000 && !entry?.folded) {
      const behind = require("./user-mutex").ranSince(userId, queuedAt).map((r) => `${r.by} ${(r.ms / 1000).toFixed(1)}s`).join(", ");
      console.log(`[Queue] waited ${(waited / 1000).toFixed(1)}s behind earlier work for ${String(userId).slice(0, 8)}${behind ? ` (${behind})` : ""}`);
    }
    return handler();
  };
  return acquireUserMutex(userId, wrapped).finally(() => require("./one-chat").over(userId, arrival)).catch((err) => {
    if (err.message === "Mutex timeout") {
      console.error(`[Queue] Mutex timeout for user ${userId}. Previous request took too long.`);
      // Try to send an apology via the active platform
      try {
        const { sendToPlatform } = require("./messaging");
        // Where this message came from, as its caller said: read from the
        // shared context outside any turn, it was no chat, and a web chat
        // message that stalled got no word at all.
        const chatId = options.chatId || module.exports.activeChatId;
        const platform = options.platform || module.exports.activePlatform;
        if (chatId && platform) {
          sendToPlatform(platform, chatId, "Sorry, that request stalled and I had to stop it. Ask me again and I'll take another run at it.").catch(() => {});
        }
      } catch (e) { /* best effort */ }
    }
    throw err;
  });
}

// Enter a fresh per-task context bubble that inherits the currently visible
// user context. All ctx writes inside fn stay inside the bubble; concurrent
// tasks for other users are unaffected. Used by acquireUserMutex so every
// serialized task is automatically isolated.
function runWithInheritedContext(fn) {
  const bubble = {
    userStore: module.exports.activeUserStore,
    userId: module.exports.activeUserId,
    chatId: module.exports.activeChatId,
    threadId: module.exports.activeThreadId,
    platform: module.exports.activePlatform,
    store: module.exports.store,
  };
  return _als.run(bubble, fn);
}

module.exports = {
  queueUserMessage,
  runWithInheritedContext,
  // Store — getter/setter because swapToCloudStore reassigns it
  get store() { const b = _als.getStore(); return b ? b.store : _store; },
  set store(v) { const b = _als.getStore(); if (b) b.store = v; else _store = v; },

  get activeUserStore() { const b = _als.getStore(); if (b) return b.userStore; if (_activeUserStore) _warnUnbubbled("activeUserStore"); return _activeUserStore; },
  set activeUserStore(v) { const b = _als.getStore(); if (b) { b.userStore = v; } else { if (v) _warnUnbubbled("activeUserStore(write)"); _activeUserStore = v; } },

  get activeUserId() { const b = _als.getStore(); if (b) return b.userId; if (_activeUserId) _warnUnbubbled("activeUserId"); return _activeUserId; },
  set activeUserId(v) { const b = _als.getStore(); if (b) { b.userId = v; } else { if (v) _warnUnbubbled("activeUserId(write)"); _activeUserId = v; } },

  get activeChatId() { const b = _als.getStore(); return b ? b.chatId : _activeChatId; },
  set activeChatId(v) { const b = _als.getStore(); if (b) b.chatId = v; else _activeChatId = v; },

  get activeThreadId() { const b = _als.getStore(); return b ? b.threadId : _activeThreadId; },
  set activeThreadId(v) { const b = _als.getStore(); if (b) b.threadId = v; else _activeThreadId = v; },

  // This message was taken into a reply already running (lib/fold-in.js).
  // The message this turn answers, as the other places were shown it (lib/one-chat.js).
  get arrival() { return _als.getStore()?.arrival || null; },
  get foldedIn() { return !!_als.getStore()?.foldedIn; },
  // What was answered at once while the reply before it ran, and whether the
  // message also asks for work (lib/quick-answer.js).
  get quickSaid() { return _als.getStore()?.quickSaid || null; },
  get quickAlsoWork() { return !!_als.getStore()?.quickAlsoWork; },

  get activePlatform() {
    const b = _als.getStore();
    if (b) return b.platform || null;
    return _platformByUser.get(_activeUserId) || null;
  },
  set activePlatform(v) {
    const b = _als.getStore();
    if (b) { b.platform = v || null; return; }
    if (_activeUserId) {
      if (v) _platformByUser.set(_activeUserId, v);
      else _platformByUser.delete(_activeUserId);
    }
  },
  // Direct cleanup for use by cleanupUserContext (needs userId param since _activeUserId gets cleared first)
  clearPlatformForUser(userId) {
    const b = _als.getStore();
    if (b) b.platform = null;
    _platformByUser.delete(userId);
  },

  get bot() { return _bot; },
  set bot(v) { _bot = v; },


  get expressApp() { return _expressApp; },
  set expressApp(v) { _expressApp = v; },

  get mcpClients() { return _mcpClients; },
  set mcpClients(v) { _mcpClients = v; },

  get allMcpTools() { return _allMcpTools; },
  set allMcpTools(v) { _allMcpTools = v; },

  get mcpConfig() { return _mcpConfig; },
  set mcpConfig(v) { _mcpConfig = v; },

  get cronJobs() { return _cronJobs; },
  set cronJobs(v) { _cronJobs = v; },

  get userQueues() { return _userQueues; },
  set userQueues(v) { _userQueues = v; },

  get openQuestions() { return _openQuestions; },
  set openQuestions(v) { _openQuestions = v; },

  get pendingLocationRequests() { return _pendingLocationRequests; },
  set pendingLocationRequests(v) { _pendingLocationRequests = v; },

  get pollingErrors() { return _pollingErrors; },
  set pollingErrors(v) { _pollingErrors = v; },
};
