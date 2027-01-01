// What a reply waits for before its first model call (recall, the check of
// what the message needs, the check for careful thought, connected servers'
// tools) begins as the turn does, beside finding which project the message
// belongs to. One after the other they were a median of 8 s before the model
// was asked anything. Runs the real queuedAsk() for an invented person, each
// step stood in for by one that takes its time, with no network and no
// database. EARLY_START_SCALE=1 takes the times measured on a real day.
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
const SCALE = Number(process.env.EARLY_START_SCALE) || 0.1;
const TOOK = { route: 4000, mcp: 1200, recall: 4400, needs: 1800, thought: 2400, handover: 2000 };
const root = path.join(__dirname, "..");
const file = (rel) => path.join(root, rel);
const seen = {};
const later = (name, value) => { seen.began[name] = seen.began[name] || []; seen.began[name].push(Date.now() - seen.from); return new Promise((r) => setTimeout(() => r(value), TOOK[name] * SCALE)); };
const resolve = Module._resolveFilename, load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  try { return resolve.call(this, request, parent, ...rest); }
  catch (e) { if (!request.startsWith(".") && !request.startsWith("/")) return "STUB:" + request; throw e; }
};
const text = (t) => ({ content: [{ type: "text", text: t }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } });
// A database with nothing in it, answering at once.
const nothing = new Proxy({}, { get: (_, key) => (key === "then" ? (ok) => Promise.resolve({ data: [], error: null }).then(ok) : () => nothing) });
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain);
  const real = () => load.apply(this, arguments);
  if (String(resolved).startsWith("STUB:")) return stub(request);
  switch (path.relative(root, String(resolved))) {
    case "lib/db.js": return { supabase: { from: () => nothing, rpc: () => nothing } };
    case "lib/local-models.js": return stub("local-models"); // no model runs here
    case "lib/storage.js": return { ...real(), saveStore: () => {} };
    case "lib/resume.js": return { ...real(), markInflight: async () => {}, clearInflight: async () => {} };
    case "lib/llm.js": {
      const create = async (params) => { seen.asked ??= Date.now() - seen.from; seen.params ??= params; return text("The van goes back on Friday."); };
      return { ...real(), warmRole: () => {}, resolveUserModel: () => "fast-model", getUserLLMClient: () => ({ client: { messages: { create } }, provider: "custom" }),
        getInternalClient: () => ({ model: "quick", client: {} }), getStrongerClient: () => ({ client: {}, model: "deep-model" }) };
    }
    case "lib/task-model.js": return { ...real(), modelCall: async (_c, _p, o) => { if (o?.purpose !== "handover") throw new Error("not in this test"); seen.handovers++; return later("handover", text("I'm working through the van question and will be back here shortly.")); } };
    case "lib/user-mcp.js": return { ...real(), getUserMcpTools: () => later("mcp", []) };
    case "lib/brain.js": return { ...real(), fetchRelevantContext: (_u, message, earlier, opts) => {
      seen.recalls.push({ message, earlier: earlier.map((m) => m.content), inChat: typeof opts.inChat });
      opts.shareEmbedding(message, Promise.resolve([1]));
      return later("recall", "### Email: Van hire\n<quoted>\nReturn by Friday 5pm.\n</quoted>\n");
    } };
    case "lib/needs-recall.js": return { whatItNeeds: ({ message, lastReply }) => { seen.needs.push({ message, lastReply }); return later("needs", seen.needsSaid); } };
    case "lib/hard-question.js": return { needsThought: () => { seen.thoughts++; return later("thought", seen.hard); } };
    case "lib/agents.js": return { ...stub("agents"), startAgent: async () => { seen.started = Date.now() - seen.from; return { taskId: "task-1" }; } };
    case "lib/projects.js": return { ...real(), warm: async () => [], pickTouched: async (_u, _m, o) => { seen.picked = !!o.messageVector; return null; },
      openTurn: async (userId) => { await later("route", null); seen.routed?.(userId); return null; } };
  }
  return real();
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
Object.assign(console, quiet);

const BEFORE = [
  { role: "user", content: "I hired a van for the weekend" }, { role: "assistant", content: "Noted, the van is hired." },
  { role: "user", content: "it's the blue one" }, { role: "assistant", content: "The blue one, got it." },
  { role: "user", content: "and I paid the deposit" }, { role: "assistant", content: "Deposit paid, noted." },
];
async function turn(said, { needs = "yes", hard = false, opts = {}, routed } = {}) {
  Object.assign(seen, { from: Date.now(), began: {}, recalls: [], needs: [], thoughts: 0, handovers: 0, asked: undefined, params: undefined, started: null, picked: null, needsSaid: needs, hard, routed });
  ctx.activeUserId = "u-test";
  ctx.activeUserStore = { userId: "u-test", profile: { display_name: "Dara", settings: { preferred_name: "Dara" }, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [], save: async () => {} };
  ctx.store = { conversations: { "u-test": BEFORE.map((m) => ({ ...m })) }, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "web";
  console.log = console.warn = console.error = process.env.SHOW ? console.info : () => {};
  try { return { reply: await engine.queuedAsk("u-test", said, null, "chat-1", opts), took: Date.now() - seen.from }; }
  finally { Object.assign(console, quiet); }
}
const ms = (name) => TOOK[name] * SCALE;
const QUESTION = "When does the van have to go back to the depot?";

test("recall, the checks and connected servers begin with the turn, so the model is asked after the slowest, not after all of them", async () => {
  const { reply } = await turn(QUESTION);
  assert.equal(reply, "The van goes back on Friday.");
  console.log(`  the model was asked after ${seen.asked} ms`);
  if (process.env.EARLY_START_MEASURE) return;
  for (const name of ["route", "recall", "needs", "thought", "mcp"]) assert.equal(seen.began[name]?.length, 1, `${name} begun once`);
  for (const name of ["recall", "needs", "thought", "mcp"]) assert.ok(seen.began[name][0] <= seen.began.route[0], `${name} did not wait to know the project`);
  assert.ok(seen.asked - seen.began.route[0] < ms("route") + ms("recall"), `${seen.asked} ms`);
});

test("each is given what it was given before: the message, the four before it, the last reply", async () => {
  await turn(QUESTION);
  assert.deepEqual(seen.recalls, [{ message: QUESTION, earlier: BEFORE.slice(-4).map((m) => m.content), inChat: "function" }]);
  assert.deepEqual(seen.needs, [{ message: QUESTION, lastReply: "Deposit paid, noted." }]);
  assert.equal(seen.picked, true, "the message's embedding is still shared");
  assert.match(JSON.stringify(seen.params), /Return by Friday 5pm/, "what recall found reaches the model");
});

test("a message sent from a project's own conversation is looked up in that one, once it is open", async () => {
  const theirs = [{ role: "user", content: "the marquee is booked" }, { role: "assistant", content: "Marquee booked." }];
  await turn(QUESTION, { opts: { project: "p-1" }, routed: (u) => { ctx.store.conversations[u] = theirs; } });
  assert.deepEqual(seen.recalls.map((r) => r.earlier), [["the marquee is booked", "Marquee booked."]]);
  assert.equal(seen.needs[0].lastReply, "Marquee booked.");
  assert.ok(seen.began.recall[0] - seen.began.route[0] >= ms("route") * 0.9);
});

test("a conversation that changed meanwhile is looked up as it now is", async () => {
  await turn(QUESTION, { routed: (u) => { ctx.store.conversations[u].push({ role: "assistant", content: "By the way, the depot shuts at 5." }); } });
  assert.match(seen.recalls.at(-1).earlier.at(-1), /the depot shuts at 5/);
});

test("a greeting, a thank you or an emoji alone looks nothing up early", async () => {
  await turn("thanks");
  assert.deepEqual([seen.recalls.length, seen.needs.length, seen.thoughts], [0, 0, 0]);
  await turn("📦", { routed: () => { seen.early = seen.recalls.length + seen.needs.length; } });
  assert.equal(seen.early, 0);
});

test("a question handed over for careful thought has its line written beside recall, once", async () => {
  const { reply, took } = await turn("Should I buy the van or keep hiring one each month?", { hard: true });
  console.log(`  handed over after ${took} ms`);
  assert.equal(reply, "I'm working through the van question and will be back here shortly.");
  if (process.env.EARLY_START_MEASURE) return;
  assert.ok(seen.started, "a task was started");
  assert.equal(seen.handovers, 1, "written once");
  assert.ok(seen.began.handover[0] - seen.began.thought[0] < ms("recall"), "begun at the check's yes, not once recall was in");
});
