// A turn whose LLM fails keeps the person's message, with what Closedhand
// said back, in the conversation. A message once went unanswered when the
// LLM provider timed out twice, and was then gone: "try again" had nothing to
// carry on from, and the /bug report sent next showed nothing of what was
// asked. The reply says the LLM did not answer, not that something went wrong
// in Closedhand. Runs the real ask() for an invented person, with no network
// and no database, and an LLM that fails as each test says.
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
const llmFile = path.join(root, "lib/llm.js"), storageFile = path.join(root, "lib/storage.js");
const seen = { calls: 0, saves: 0, error: null, fails: Infinity };
const resolve = Module._resolveFilename;
const load = Module._load;
Module._resolveFilename = function (request, parent, ...rest) {
  try { return resolve.call(this, request, parent, ...rest); }
  catch (e) { if (!request.startsWith(".") && !request.startsWith("/")) return "STUB:" + request; throw e; }
};
Module._load = function (request, parent, isMain) {
  const resolved = Module._resolveFilename(request, parent, isMain);
  if (String(resolved).startsWith("STUB:")) return stub(request);
  if (resolved === storageFile) return { ...load.apply(this, arguments), saveStore: () => { seen.saves++; } };
  if (resolved === llmFile) {
    const create = async () => { seen.calls++; if (seen.calls <= seen.fails) throw seen.error; return { content: [{ type: "text", text: "Thursday is clear." }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 4 } }; };
    return { ...load.apply(this, arguments), resolveUserModel: () => "test-model", getUserLLMClient: () => ({ client: { messages: { create } }, provider: "custom" }) };
  }
  return load.apply(this, arguments);
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
Object.assign(console, quiet);

async function turn(error, said, fails = Infinity) {
  seen.calls = 0; seen.saves = 0; seen.error = error; seen.fails = fails;
  ctx.activeUserId = "u-test";
  ctx.activeUserStore = { profile: { display_name: "Sam", settings: { preferred_name: "Sam" }, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [] };
  ctx.store = { conversations: { "u-test": [] }, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "web";
  console.log = console.warn = console.error = () => {};
  try { return await engine.ask("u-test", said); }
  finally { Object.assign(console, quiet); }
}

test("a message whose LLM did not answer stays in the conversation with the reply, and is saved", async () => {
  const said = "Put the draft to the florist here so I can check it, then send it to Robin";
  const reply = await turn(Object.assign(new Error("The model provider returned HTTP 504. Check the model, access and balance."), { status: 504 }), said);
  assert.ok(seen.calls >= 1, "the LLM was asked");
  assert.equal(reply, 'I couldn\'t get an answer in time just now. Say "try again" and I\'ll carry on.');
  assert.deepEqual(ctx.store.conversations["u-test"].map((m) => [m.role, m.content]), [["user", said], ["assistant", reply]]);
  assert.equal(seen.saves, 1);
});

test("only a fault in Closedhand itself is said to be on its end", async () => {
  const reply = await turn(new TypeError("Cannot read properties of undefined (reading 'content')"), "What's on Thursday?");
  assert.equal(reply, "Something went wrong on my end. Try again in a moment.");
  assert.equal(ctx.store.conversations["u-test"].at(-1).content, reply);
});

test("a message more than the LLM provider takes says so, rather than that something went wrong", async () => {
  const reply = await turn(Object.assign(new Error("The model provider returned HTTP 413. Check the model, access and balance."), { status: 413 }), "Put the green racket in this photo");
  assert.equal(reply, "That was more than the LLM takes in one message. Send the files in smaller batches and I'll carry on.");
});

// A provider asking to slow down: the turn waits it out and asks again
// itself, rather than telling the person to wait and send it again.
const slowDown = (retryAfterMs) => Object.assign(new Error("The model provider returned HTTP 429. The provider is limiting requests right now. Try again shortly."), { status: 429, waitable: true, retryAfterMs });
test("a provider asking to slow down is waited out and asked again, and the answer arrives", async () => {
  const reply = await turn(slowDown(10), "What's on Thursday?", 2);
  assert.equal(seen.calls, 3, "asked again after each wait");
  assert.equal(reply, "Thursday is clear.");
});

test("a provider still slowing down after the wait, or asking for longer, is said plainly, of the LLM", async () => {
  const started = Date.now();
  const reply = await turn(slowDown(10 * 60000), "What's on Thursday?");
  assert.ok(Date.now() - started < 5000, "ten minutes asked for is not waited on");
  assert.equal(reply, 'The LLM is still limiting requests, so I stopped there. Say "try again" in a few minutes and I\'ll carry on.');
  const other = await turn(new Error("Could not generate the image."), "Draw me a loaf");
  assert.notEqual(other, reply, "an error that only has \"rate\" inside a word is not a slow-down");
});
