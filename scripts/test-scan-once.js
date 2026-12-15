// The first look at a new person's inbox runs once, however many things ask
// for it while it runs. The watcher starts it when Google connects, and the
// welcome screen's hello asks again moments later; both used to run, each a
// model call, the second rewriting what the first had found.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.join(__dirname, "..");

const ctx = require(path.join(root, "lib/context.js"));
let reads = 0;
const seen = [];
const google = require.resolve(path.join(root, "lib/services/google.js"));
require.cache[google] = { id: google, filename: google, loaded: true, exports: {
  isGoogleConnected: () => true,
  // Each read takes a moment, as Gmail does; nothing past it matters here.
  googleApiRequest: async () => { reads++; seen.push(ctx.activeUserStore); await new Promise((r) => setTimeout(r, 50)); throw new Error("stop here"); },
} };
const settings = require.resolve(path.join(root, "lib/profile-settings.js"));
require.cache[settings] = { id: settings, filename: settings, loaded: true, exports: { updateSettings: async () => {} } };
const onboarding = require(path.join(root, "lib/onboarding.js"));
// There is an LLM to read with: without one the scan waits for it, reading nothing.
const llm = require(path.join(root, "lib/llm.js"));
llm.hasInternalLlm = () => true;

test("a second ask while the scan runs gets the same scan", async () => {
  // One scan alone, for how many reads one scan makes. Ending without its
  // finished mark, it can be asked for again.
  await onboarding.startBackgroundScan("u");
  const one = reads;
  reads = 0;
  const first = onboarding.startBackgroundScan("u");
  const second = onboarding.startBackgroundScan("u");
  assert.equal(first, second, "the second caller is handed the scan already running");
  await Promise.allSettled([first, second]);
  assert.ok(one > 0);
  assert.equal(reads, one, "two asks made one scan's reads");
});

// Linked WhatsApp's welcome starts the scan inside a chat turn and lets it
// run; the turn's cleanup then cleared the person's store, and every read
// after it found no Google sign-in (2026-12-06).
test("a scan started in a chat turn keeps its person after the turn ends", async () => {
  const store = { userId: "u", profile: { settings: {} } };
  seen.length = 0;
  let scan;
  await ctx.runWithInheritedContext(async () => {
    ctx.activeUserStore = store;
    scan = onboarding.startBackgroundScan("u");
    ctx.activeUserStore = null; // the turn's cleanupUserContext
  });
  await scan;
  assert.ok(seen.length >= 3, "inbox, sent mail and calendar each read");
  assert.ok(seen.every((s) => s === store), "every read still had the person's store");
});

// Started before the free days' LLM has come (it comes with the personal URL),
// the scan reads nothing and says nothing: the watch for Google runs it once
// there is one. It used to fetch the mail and stop on an error.
test("with no LLM yet, the scan reads nothing and waits for one", async () => {
  llm.hasInternalLlm = () => false;
  try {
    reads = 0;
    await onboarding.startBackgroundScan("u");
    assert.equal(reads, 0);
  } finally { llm.hasInternalLlm = () => true; }
});

