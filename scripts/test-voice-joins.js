// A voice note sent while Closedhand is still answering the message before it
// is the person talking, and joins that reply as typed words do once it is
// heard (lib/fold-in.js): one reply answers both, the voice note read as
// following on from what came before. It used to wait its turn, the reply
// running said "I'll answer your latest message first, then come back to the
// one before it", and the two were answered apart. Runs the real ask() for an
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
const llmFile = path.join(root, "lib/llm.js"), storageFile = path.join(root, "lib/storage.js");
const sent = [];
let onCall = () => {};
const answers = ["It's dry in Larkford on Saturday, 14°C.", "Dry on Saturday, 14°C, and the 10:00 start changes nothing: it stays dry all morning."];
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
  if (resolved === llmFile) {
    const create = async (params) => {
      // What it reads: the system prompt and the messages, where the turn's own notes go.
      const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text || "").join("\n") : "");
      const read = [text(params.system), ...(params.messages || []).map((m) => text(m.content))].join("\n");
      // The reply itself, apart from the checks around it (what the message needs).
      sent.push({ read, reply: /^You are Closedhand/.test(read) });
      onCall();
      const replies = sent.filter((c) => c.reply).length;
      return { content: [{ type: "text", text: answers[Math.min(replies - 1, 1)] }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } };
    };
    return { ...load.apply(this, arguments), resolveUserModel: () => "test-model", getUserLLMClient: () => ({ client: { messages: { create } }, provider: "custom" }) };
  }
  return load.apply(this, arguments);
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
const fold = require("../lib/fold-in");
Object.assign(console, quiet);

async function turn(said, opts = {}) {
  sent.length = 0;
  ctx.activeUserId = "u-voice";
  ctx.activeUserStore = { profile: { display_name: "Sam", settings: { preferred_name: "Sam" }, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [], markDirty() {}, save: async () => {} };
  if (!ctx.store?.conversations?.["u-voice"]) ctx.store = { conversations: { "u-voice": [] }, attachments: {}, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "web";
  console.log = console.warn = console.error = () => {};
  try { return await engine.ask("u-voice", said, null, "u-voice", false, { platform: "web", fromPerson: true, ...opts }); }
  finally { Object.assign(console, quiet); }
}

test("a voice note sent while the reply is written joins it once heard, and one reply answers both", async () => {
  let entry = null, hear;
  // Sent as the first reply is being written, and heard only once it is
  // written: the reply waits to hear it rather than go out without it.
  onCall = () => {
    if (entry || !sent[sent.length - 1].reply) return;
    entry = fold.arrive("u-voice", { platform: "web", chatId: "u-voice", ref: "v2", heard: new Promise((r) => { hear = r; }) });
    setTimeout(() => hear("the start moved to 10:00, does that change anything"), 50);
  };
  const said = "Will it rain on the Larkford fun run on Saturday?";
  const reply = await turn(said);
  assert.equal(reply, answers[1], "one reply, for both");
  const replies = sent.filter((c) => c.reply);
  assert.equal(replies.length, 2, "written again once it was heard");
  assert.doesNotMatch(replies[0].read, /the start moved/);
  assert.match(replies[1].read, /\[Sent by the person while you were working on this\. Take it into account, and answer it in the same reply\.\]\nthe start moved to 10:00, does that change anything/);
  assert.equal(entry.folded, true, "its own turn says nothing");
  fold.leave("u-voice", entry);
  const kept = ctx.store.conversations["u-voice"];
  assert.deepEqual(kept.map((m) => m.role), ["user", "assistant"], "one exchange");
  assert.match(String(kept[0].content), /Larkford fun run on Saturday\?\n\nthe start moved to 10:00/, "the voice note kept with the message it followed");
});
