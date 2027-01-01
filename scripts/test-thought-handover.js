// A question that needs careful thought, where a stronger model exists, goes
// to a task at once: the fast model writes nothing here, the task carries the
// request as it would have been sent, with a note saying why, and the person
// is told it is being thought through. With no stronger model, or a no from
// the check, the fast model answers as before. Runs the real ask() for an
// invented person, with no network and no database.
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
const root = path.join(__dirname, "..");
const file = (rel) => path.join(root, rel);
const seen = { fast: 0, started: null, stronger: true, verdict: true, checked: 0 };
const resolve = Module._resolveFilename;
const load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  try { return resolve.call(this, request, parent, ...rest); }
  catch (e) { if (!request.startsWith(".") && !request.startsWith("/")) return "STUB:" + request; throw e; }
};
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain);
  if (String(resolved).startsWith("STUB:")) return stub(request);
  if (resolved === file("lib/storage.js")) return { ...load.apply(this, arguments), saveStore: () => {} };
  if (resolved === file("lib/llm.js")) {
    const create = async () => { seen.fast++; return { content: [{ type: "text", text: "Stay a sole trader for now." }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } }; };
    const fast = { client: { messages: { create } }, provider: "custom" };
    return { ...load.apply(this, arguments), resolveUserModel: () => "fast-model", getUserLLMClient: () => fast,
      getInternalClient: () => { throw new Error("no support model here"); },
      getStrongerClient: () => (seen.stronger ? { client: { messages: { create: async () => { throw new Error("not asked in the chat"); } } }, model: "deep-model" } : null) };
  }
  if (resolved === file("lib/hard-question.js")) return { needsThought: async () => { seen.checked++; return seen.verdict; } };
  if (resolved === file("lib/agents.js")) return { ...stub("agents"), startAgent: async (...args) => { seen.started = args; return { taskId: "task-1" }; } };
  return load.apply(this, arguments);
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
Object.assign(console, quiet);

async function turn(said, { stronger = true, verdict = true } = {}) {
  Object.assign(seen, { fast: 0, started: null, stronger, verdict, checked: 0 });
  ctx.activeUserId = "u-test";
  ctx.activeUserStore = { profile: { display_name: "Dara", settings: { preferred_name: "Dara" }, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [] };
  ctx.store = { conversations: { "u-test": [] }, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "web";
  console.log = console.warn = console.error = () => {};
  try { return await engine.ask("u-test", said, null, "chat-1", false, { fromPerson: true }); }
  finally { Object.assign(console, quiet); }
}

const QUESTION = "I made £38k profit this year as a sole trader. Should I go limited next year?";

test("a question that needs careful thought is handed to a task before the fast model writes anything", async () => {
  const reply = await turn(QUESTION);
  assert.equal(seen.checked, 1, "checked once");
  assert.equal(seen.fast, 0, "the fast model wrote nothing");
  assert.ok(seen.started, "a task was started");
  const [userId, platform, chatId, goal, criteria, snapshot, options] = seen.started;
  assert.deepEqual(options, { thought: true }, "its steps quick, the stronger model writing its answer");
  assert.deepEqual([userId, platform, chatId, goal, criteria], ["u-test", "web", "chat-1", QUESTION, null]);
  assert.ok(Array.isArray(snapshot.chat.messages) && snapshot.chat.messages.length, "the request carried as it would have been sent");
  assert.ok(snapshot.chat.system, "with its system prompt");
  assert.match(snapshot.chat.note, /this needs careful thought, so it is being answered in the background as a task/);
  assert.match(snapshot.chat.note, /Do only what their last message asks/, 'the rest of the conversation is the chat\'s: a task once did both');
  assert.match(require('../lib/task-evidence').CARRIED_ON, /Do only what their last message asks/);
  assert.equal(reply, "I'm working through this properly and will be back here in a few minutes. Feel free to keep chatting in the meantime.");
  assert.equal(ctx.store.conversations["u-test"].at(-1).content, reply, "the line is kept in the conversation");
});

test("with no stronger model, or a no from the check, the fast model answers as before", async () => {
  assert.equal(await turn(QUESTION, { stronger: false }), "Stay a sole trader for now.");
  assert.equal(seen.checked, 0, "not even asked");
  assert.equal(seen.started, null);
  assert.equal(await turn(QUESTION, { verdict: false }), "Stay a sole trader for now.");
  assert.equal(seen.checked, 1);
  assert.equal(seen.started, null);
  assert.equal(await turn(QUESTION, { verdict: null }), "Stay a sole trader for now.", "no answer from the check");
  assert.equal(seen.started, null);
});

test("a line of chat is never checked", async () => {
  await turn("thanks");
  assert.equal(seen.checked, 0);
  assert.equal(seen.started, null);
});
