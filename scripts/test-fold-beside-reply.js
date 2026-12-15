// A long conversation folds into its note of what came earlier without the
// person waiting on it. The LLM writing that note took 25 s on average before
// a reply could start, and 33 s of one 105 s reply, with nothing on the
// progress line to say why. Now it is written beside the reply, which goes on
// with the whole history, and lands before the next reply's first call, never
// midway. Runs the real ask() for an invented person, with no network and no
// database, and a note-writing LLM that takes FOLD_MS.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");

process.env.CTX_STRICT = "off";
function stub(name) {
  const fn = function () { return stub(name + "()"); };
  return new Proxy(fn, {
    get(_, key) {
      if (key === Symbol.toPrimitive) return () => "";
      if (key === "then") return undefined;
      if (key === "__esModule") return false;
      if (key === Symbol.iterator) return function* () {};
      return stub(name + "." + String(key));
    },
    apply() { return stub(name + "()"); },
    construct() { return stub("new " + name); },
  });
}
// A database that takes every write and finds nothing.
const archived = [];
function table() {
  const q = new Proxy({}, {
    get(_, key) {
      if (key === "then") return (ok, bad) => Promise.resolve({ data: null, count: 0, error: null }).then(ok, bad);
      if (key === "upsert") return (rows) => { archived.push(...[].concat(rows)); return q; };
      return () => q;
    },
  });
  return q;
}
const supabase = { from: () => table(), rpc: () => table() };

const FOLD_MS = 1500;
const root = path.join(__dirname, "..");
const llmFile = path.join(root, "lib/llm.js"), storageFile = path.join(root, "lib/storage.js"), storeFile = path.join(root, "user-store.js"), brainFile = path.join(root, "lib/brain.js"), usiFile = path.join(root, "lib/services/usi.js");
const seen = { calls: [], noteAsked: 0 };
const resolve = Module._resolveFilename;
const load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  try { return resolve.call(this, request, parent, ...rest); }
  catch (e) { if (!request.startsWith(".") && !request.startsWith("/")) return "STUB:" + request; throw e; }
};
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain);
  if (String(resolved).startsWith("STUB:")) return stub(request);
  if (resolved === storageFile) return { ...load.apply(this, arguments), saveStore: () => {} };
  if (resolved === storeFile) return { ...load.apply(this, arguments), supabase };
  // Recall finds nothing, at once: what is timed is the fold.
  if (resolved === brainFile) return { ...load.apply(this, arguments), fetchRelevantContext: async () => "" };
  if (resolved === usiFile) return { ...load.apply(this, arguments), embedDocument: async () => [0.1, 0.2, 0.3], indexItems: async () => ({ indexed: 0 }) };
  if (resolved === llmFile) {
    // The chat LLM answers at once; the one writing notes takes FOLD_MS.
    const chat = async (p) => { seen.calls.push({ at: Date.now(), messages: p.messages }); return { content: [{ type: "text", text: "The lease runs to March." }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 4 } }; };
    // Other background jobs in a turn answer at once, with nothing.
    const notes = async (p) => {
      const asked = String(p.messages?.[0]?.content || "");
      const earlier = asked.startsWith("You keep the note"), contextNote = asked.startsWith("First line: \"Title: \"");
      if (!earlier && !contextNote) return { content: [{ type: "text", text: "" }] };
      seen.noteAsked++;
      await new Promise((r) => setTimeout(r, FOLD_MS));
      return { content: [{ type: "text", text: earlier ? "You went over the Harbour Street lease.\nSpecifics:\n- Lease ends 31 March, deposit £900." : "Title: Harbour Street lease\nYou went over the lease." }] };
    };
    return { ...load.apply(this, arguments), resolveUserModel: () => "test-model", getUserLLMClient: () => ({ client: { messages: { create: chat } }, provider: "custom" }), getInternalClient: () => ({ client: { messages: { create: notes } }, model: "test-notes" }) };
  }
  return load.apply(this, arguments);
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
const conversation = require("../lib/conversation");
Object.assign(console, quiet);

// Some 42,000 tokens of invented chat, past the ceiling (28,000) and well
// inside the window, so folding it is about cost and never about fitting.
const harbour = (n) => Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `Message ${i} about the Harbour Street lease. ` + "The deposit, the break clause and the March end date. ".repeat(14) }));

async function turn(said) {
  const callsBefore = seen.calls.length;
  const started = Date.now();
  if (!process.env.FOLD_DEBUG) console.log = console.warn = console.error = () => {};
  try { await engine.ask("u-fold", said); }
  finally { Object.assign(console, quiet); }
  const first = seen.calls[callsBefore];
  return { firstCallAfter: first.at - started, sent: first.messages };
}

test("a reply past the history's ceiling starts without waiting for the fold, which lands before the next reply", async () => {
  ctx.activeUserId = "u-fold";
  ctx.activeThreadId = "t-fold";
  // A chat LLM with a window of a million tokens, as many have now.
  const settings = { preferred_name: "Sam", model_config: { roles: { chat: { capabilities: { contextWindow: 1000000 } } } } };
  ctx.activeUserStore = { profile: { display_name: "Sam", settings, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "web";
  // A short chat first, so what is timed below is the turn, not loading code.
  ctx.store = { conversations: { "u-fold": [] }, facts: {}, userRules: [], goals: [] };
  const warm = await turn("Hello");
  console.log(`  a short chat: first call after ${warm.firstCallAfter} ms`);
  const held = harbour(200);
  ctx.store = { conversations: { "u-fold": held }, facts: {}, userRules: [], goals: [] };

  const one = await turn("When does the lease end?");
  console.log(`  first reply: first call after ${one.firstCallAfter} ms, ${one.sent.length} messages sent`);
  assert.ok(seen.noteAsked >= 1, "the note of what came earlier is being written");
  assert.ok(one.firstCallAfter < FOLD_MS / 2, `the reply's first call did not wait for the fold (${one.firstCallAfter} ms)`);
  assert.ok(one.sent.length > 200, "it went on with the whole history");
  assert.equal(conversation.foldReady("u-fold", "t-fold"), false, "the fold is still being written");
  assert.equal(held.at(-1).content, "The lease runs to March.", "the reply is kept");

  await new Promise((r) => setTimeout(r, FOLD_MS + 200));
  assert.equal(conversation.foldReady("u-fold", "t-fold"), true, "written, waiting for the next reply");

  const two = await turn("And the deposit?");
  console.log(`  next reply: first call after ${two.firstCallAfter} ms, ${two.sent.length} messages sent`);
  assert.ok(two.firstCallAfter < FOLD_MS / 2, `landing the fold is quick (${two.firstCallAfter} ms)`);
  assert.equal(held[0].earlier, true, "the note of what came earlier is first");
  assert.match(held[0].content, /Lease ends 31 March, deposit £900/);
  assert.ok(held.length < 120, `folded (${held.length} left)`);
  assert.ok(two.sent.length < 120, "the next reply's first call has the folded history");
  assert.ok(held.some((m) => m.content === "When does the lease end?") && held.some((m) => m.content === "And the deposit?"), "both of the person's messages are kept");
  assert.ok(archived.some((r) => r.source === "conversation" && /Message 0 about/.test(r.data.text)), "the folded turns were archived word for word first");
});

test("a fold planned for a conversation that has changed since is dropped, never applied to it", async () => {
  const list = harbour(200);
  const ready = conversation.prepareFold("u-edit", "t-edit", list, "Read sources carefully.", [], { contextWindow: 1000000 });
  assert.ok(ready, "a fold is planned past the ceiling");
  await ready;
  list.splice(3, 1); // a message deleted from the chat meanwhile
  const before = list.length;
  assert.equal(await conversation.applyFold("u-edit", "t-edit", list), false);
  assert.equal(list.length, before, "nothing trimmed");
  assert.equal(conversation.foldReady("u-edit", "t-edit"), false, "and the old plan is gone, so the next reply plans again");
});

test("the chat waits on a fold only when its history would not fit the window otherwise", () => {
  const fs = require("node:fs");
  const engineSrc = fs.readFileSync(path.join(root, "lib/engine.js"), "utf8");
  assert.match(engineSrc, /if \(mustFoldNow\(tokenEstimate\)\) await timing\.time\("condense", fold\(\)\);/);
  assert.match(engineSrc, /if \(shouldSummarise\(tokenEstimate\)\) fold\(\);/, "past the ceiling alone, started and not waited for");
  assert.doesNotMatch(engineSrc, /await timing\.time\("condense", vectoriseOldMessages\(/);
  const { mustFoldNow } = require("../lib/token-tracker");
  assert.equal(mustFoldNow({ fillRate: 0.05, breakdown: { messages: 40000 } }), false);
  assert.equal(mustFoldNow({ fillRate: 0.8, breakdown: { messages: 40000 } }), true);
});
