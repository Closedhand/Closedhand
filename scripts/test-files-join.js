// Whatever the person sends in a burst is one thing said, in the order sent
// (lib/fold-in.js). "Can you check this contract?" and the PDF a second
// later were answered apart: the first reply asked for the file, and the
// second then read it. A file, pictures or a pin sent while the reply to
// their words runs now joins that reply as words do, read in full as the
// first message's file is (lib/engine.js readFile). A command still waits
// its own turn. Runs the real ask() for an invented person, with no network
// and no database; files are kept in a folder of the test's own.
const { test, after } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

process.env.CTX_STRICT = "off";
const kept = fs.mkdtempSync(path.join(os.tmpdir(), "files-join-"));
process.env.STORAGE_DIR = kept;
after(() => fs.rmSync(kept, { recursive: true, force: true }));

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
const llmFile = path.join(root, "lib/llm.js"), storageFile = path.join(root, "lib/storage.js"), usiFile = path.join(root, "lib/services/usi.js");
const sent = [];
let onCall = () => {};
let answers = [];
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
  // Pictures are described beside the reply; nothing to describe them here.
  if (resolved === usiFile) return { ...load.apply(this, arguments), describeImages: async () => null };
  if (resolved === llmFile) {
    const create = async (params) => {
      const text = (c) => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b) => b.text || "").join("\n") : "");
      const read = [text(params.system), ...(params.messages || []).map((m) => text(m.content))].join("\n");
      sent.push({ read, reply: /^You are Closedhand/.test(read), messages: params.messages || [] });
      onCall();
      const replies = sent.filter((c) => c.reply).length;
      return { content: [{ type: "text", text: answers[Math.min(replies, answers.length) - 1] }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } };
    };
    // A chat model that sees pictures: they go to it as they are.
    return { ...load.apply(this, arguments), resolveUserModel: () => "test-model", chatModelSupportsVision: () => true, getUserLLMClient: () => ({ client: { messages: { create } }, provider: "custom" }) };
  }
  return load.apply(this, arguments);
};
const quiet = { log: console.log, warn: console.warn, error: console.error };
console.log = console.warn = console.error = () => {};
const ctx = require("../lib/context");
const engine = require("../lib/engine");
const fold = require("../lib/fold-in");
const { buildFileData } = require("../lib/files");
Object.assign(console, quiet);

const ME = "u-files";
async function turn(said) {
  sent.length = 0;
  ctx.activeUserId = ME;
  ctx.activeUserStore = { profile: { display_name: "Sam", settings: { preferred_name: "Sam" }, timezone: "Europe/London" }, connections: {}, facts: {}, userRules: [], goals: [], markDirty() {}, save: async () => {} };
  ctx.store = { conversations: { [ME]: [] }, attachments: {}, facts: {}, userRules: [], goals: [] };
  ctx.activePlatform = "web";
  console.log = console.warn = console.error = () => {};
  try { return await engine.ask(ME, said, null, ME, false, { platform: "web", fromPerson: true }); }
  finally { Object.assign(console, quiet); }
}
// Sent as the first reply is written, and ready only after it is: the
// reply waits for it rather than go out without it.
function sendWhileWriting(make) {
  let entry = null;
  onCall = () => {
    if (entry || !sent[sent.length - 1].reply) return;
    let ready;
    entry = make(new Promise((r) => { ready = r; }));
    entry.ready = ready;
    setTimeout(() => entry.ready(), 50);
  };
  return () => entry;
}

test("a PDF sent just after the words asking about it joins their reply, read in full, and one reply answers both", async () => {
  answers = ["Send it over and I'll check it.", "The contract renews automatically on 1 March unless you give 60 days' notice."];
  const contract = await buildFileData(Buffer.from("Larkford Lettings tenancy\nThis agreement renews automatically on 1 March unless either party gives 60 days' notice."), "tenancy.txt", "text/plain");
  const entryOf = sendWhileWriting((when) => fold.arrive(ME, { platform: "web", chatId: ME, ref: "f2", file: when.then(() => contract) }));
  const reply = await turn("Can you check this contract for me?");
  const entry = entryOf();
  assert.equal(reply, answers[1], "one reply, for both");
  const replies = sent.filter((c) => c.reply);
  assert.equal(replies.length, 2, "written again once the file was in");
  assert.doesNotMatch(replies[0].read, /renews automatically/);
  assert.match(replies[1].read, /\[Sent by the person while you were working on this\. Take it into account, and answer it in the same reply\.\]\n\[File: tenancy\.txt\]\n\nLarkford Lettings tenancy\nThis agreement renews automatically/, "the whole file, after the note");
  assert.equal(entry.folded, true, "its own turn says nothing");
  fold.leave(ME, entry);
  const conv = ctx.store.conversations[ME];
  assert.deepEqual(conv.map((m) => m.role), ["user", "assistant"], "one exchange");
  assert.match(String(conv[0].content), /^Can you check this contract for me\?\n\n\[User uploaded file: [^\]]+tenancy\.txt/, "the file kept with the words it followed");
  assert.deepEqual((conv[0].files || []).map((f) => f.name), ["tenancy.txt"], "and shown with them");
  assert.ok(fs.readdirSync(path.join(kept, "attachment-copies")).length >= 1, "kept like any file sent");
});

test("a picture sent after the question about it goes to the chat model as a picture, in the same reply", async () => {
  answers = ["Which plant do you mean?", "That's a monstera; water it when the top few centimetres of soil are dry."];
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const picture = { isImage: true, base64: png.toString("base64"), buffer: png, mediaType: "image/jpeg", ext: "jpg", fileName: "plant.jpg" };
  const entryOf = sendWhileWriting((when) => fold.arrive(ME, { platform: "web", chatId: ME, ref: "p2", file: when.then(() => picture) }));
  const reply = await turn("What plant is this?");
  assert.equal(reply, answers[1]);
  const last = sent.filter((c) => c.reply)[1].messages.at(-1);
  const blocks = Array.isArray(last.content) ? last.content : [];
  const note = blocks.findIndex((b) => b.type === "text" && /^\[Sent by the person while you were working on this/.test(b.text));
  assert.ok(note >= 0, "the note");
  assert.equal(blocks[note + 1]?.type, "image", "the picture straight after it");
  assert.equal(blocks[note + 1].source.data, picture.base64);
  fold.leave(ME, entryOf());
});

test("a pin sent after asking what is nearby joins the reply, and is kept as where they are", async () => {
  answers = ["Where are you?", "Kestrel Coffee is a 6 minute walk from you."];
  const place = { name: "Wren Street, Larkford", latitude: 51.5098, longitude: -0.129, updated: "2026-12-10T09:00:00.000Z", source: "shared" };
  const entryOf = sendWhileWriting((when) => fold.arrive(ME, { platform: "web", chatId: ME, ref: "l2", pin: when.then(() => place) }));
  const reply = await turn("Any good coffee near me?");
  assert.equal(reply, answers[1]);
  assert.match(sent.filter((c) => c.reply)[1].read, /\[User just shared their GPS location: Wren Street, Larkford \(51\.5098, -0\.129\)/);
  assert.equal(ctx.store.location, place, "kept as where they are now");
  fold.leave(ME, entryOf());
});

test("each message taken in at a later step is kept too, not only the first", async () => {
  answers = ["Looking.", "Still looking.", "Both done: Friday at 7 for four, and I've noted no peanuts."];
  const entries = [];
  onCall = () => {
    const n = sent.filter((c) => c.reply).length;
    if (!sent[sent.length - 1].reply || n > 2 || entries.length >= n) return;
    entries.push(fold.arrive(ME, { text: n === 1 ? "make it four people" : "and no peanuts please", platform: "web", chatId: ME, ref: `t${n}` }));
  };
  const reply = await turn("Book a table for Friday at 7");
  assert.equal(reply, answers[2]);
  const conv = ctx.store.conversations[ME];
  assert.match(String(conv[0].content), /Book a table for Friday at 7\n\nmake it four people\n\nand no peanuts please/, "both kept, in order");
  for (const e of entries) fold.leave(ME, e);
});

test("a command sent with a file waits its own turn, and a file Closedhand does not open says so in its own", async () => {
  const command = fold.arrive(ME, { platform: "web", chatId: ME, file: Promise.resolve({ isImage: true, base64: "", mediaType: "image/jpeg", ext: "jpg", fileName: "x.jpg" }), caption: "/bug the button is grey" });
  assert.equal(command.kind, "own");
  const program = fold.arrive(ME, { platform: "web", chatId: ME, file: Promise.resolve({ fileName: "setup.exe", ext: "exe", mediaType: "application/x-msdownload", buffer: Buffer.from("MZ\x90\x00") }) });
  await program.hearing;
  assert.equal(program.kind, "own", "refused in its own turn, never read into another's");
  assert.equal(fold.ownTurnsWaiting(ME, "web", ME), 2, "neither makes the reply running step aside");
  fold.leave(ME, command); fold.leave(ME, program);
});

test("each app fetches a file, pictures or a pin as it arrives and hands it over to join", () => {
  const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
  const wa = read("lib/platforms/whatsapp-linked.js"), tg = read("lib/platforms/telegram.js"), web = read("lib/web-chat-ws.js");
  assert.match(web, /fileData \? \{ platform: "web", chatId: userId, file: fileData, caption: text, more \}/);
  assert.match(wa, /\}, \{ platform: "whatsapp_linked", chatId: _selfJid, ref: batch\.keys, file: pictures, caption: batch\.caption \}\)/, "pictures sent together, as one");
  assert.match(wa, /: doc \? \{ platform: "whatsapp_linked", chatId: _selfJid, ref: key, file: doc,/);
  assert.match(wa, /: pin \? \{ platform: "whatsapp_linked", chatId: _selfJid, ref: key, pin \}/);
  // Pictures gathered on arrival, not in a turn that waits behind the reply.
  assert.match(wa, /if \(media === "image"\) \{\n\s+react\(key, "🤔"\);[\s\S]{0,400}bufferImage\(await downloadMedia\(msg\)[\s\S]{0,300}return;\n\s+\}\n[\s\S]{0,400}const doc = /);
  assert.match(tg, /if \(msg\.photo && msg\.media_group_id\) \{ gatherAlbum\(userId, chatId, msg\); return; \}/);
  assert.match(tg, /: fetched \? \{ platform: "telegram", chatId, file: fetched, caption: msg\.caption \|\| null \}\n\s+: pin \? \{ platform: "telegram", chatId, pin \}/);
  assert.match(tg, /\}, \{ platform: "telegram", chatId, file: pictures, caption: batch\.caption \}\)/);
  // Each own turn, taken in, says nothing.
  for (const [src, n] of [[wa, 3], [tg, 4]]) assert.ok((src.match(/if \(ctx\.foldedIn\)/g) || []).length >= n);
});
