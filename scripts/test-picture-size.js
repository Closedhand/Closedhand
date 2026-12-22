// Pictures go to a model at the size models look at. Sent nine camera photos
// and a 5 MB GIF to put a racket into a photo, Closedhand sent them whole,
// 19 MB written out as text, to a chat model that can see: with the
// conversation NEAR AI refused the request as over its 25 MB limit, half a
// minute after it started going, and the size estimate, counting the pictures
// as text, read four times the context window and set about condensing the
// whole conversation first. Invented pictures only.
const { test, afterEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || require("crypto").randomBytes(32).toString("base64");
// sharp comes with Closedhand; CI runs these tests without installing packages.
let sharp = null;
try { sharp = require("sharp"); } catch (_) { /* the picture tests below are skipped */ }
const noSharp = !sharp && "sharp isn't installed here";
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const image = (bytes, mime) => ({ type: "image", source: { type: "base64", media_type: mime, data: bytes.toString("base64") } });

// A big photo with detail in it, so it is not tiny however it is written.
async function bigPhoto() {
  const w = 4000, h = 3000, raw = Buffer.alloc(w * h * 3);
  for (let i = 0; i < raw.length; i++) raw[i] = (i * 7919) % 251;
  return sharp(raw, { raw: { width: w, height: h, channels: 3 } }).jpeg({ quality: 95 }).toBuffer();
}

test("a big picture goes shrunk to 1536 pixels a side, and a small one as it came", { skip: noSharp }, async () => {
  const { fitImages } = require("../lib/model-images");
  const photo = await bigPhoto();
  const small = await sharp({ create: { width: 64, height: 48, channels: 3, background: "#3366aa" } }).png().toBuffer();
  const tiny = image(small, "image/png");
  const messages = [
    { role: "user", content: "no pictures here" },
    { role: "user", content: [image(photo, "image/jpeg"), tiny, { type: "text", text: "put this in" }] },
    { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: [image(photo, "image/jpeg")] }] },
  ];
  const out = await fitImages(messages);
  assert.equal(out[0], messages[0], "a message with no picture is passed on as it is");
  const fitted = out[1].content[0];
  assert.equal(fitted.source.media_type, "image/jpeg");
  const meta = await sharp(Buffer.from(fitted.source.data, "base64")).metadata();
  assert.deepEqual([meta.width, meta.height], [1536, 1152]);
  assert.ok(fitted.source.data.length < photo.toString("base64").length / 3, "a fraction of what came");
  assert.equal(out[1].content[1], tiny, "a small picture goes as it came");
  assert.equal(out[1].content[2].text, "put this in");
  assert.equal(out[2].content[0].content[0].source.data, fitted.source.data, "one a tool opened is shrunk the same way");
  assert.equal(messages[1].content[0].source.data, photo.toString("base64"), "what was kept is not changed");
  const none = [{ role: "user", content: "hello" }];
  assert.equal(await fitImages(none), none);
});

test("a moving GIF goes to a model as a still JPEG, never as the GIF", { skip: noSharp }, async () => {
  const { fitImage } = require("../lib/model-images");
  const px = 8 * 8 * 3, frames = Buffer.alloc(px * 2, 0);
  for (let i = 0; i < 64; i++) { frames[i * 3] = 255; frames[px + i * 3 + 2] = 255; }
  const gif = await sharp(frames, { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } }).gif().toBuffer();
  const out = await fitImage(image(gif, "image/gif"));
  assert.equal(out.source.media_type, "image/jpeg");
  const meta = await sharp(Buffer.from(out.source.data, "base64")).metadata();
  assert.deepEqual([meta.format, meta.pages || 1, meta.width, meta.height], ["jpeg", 1, 8, 8]);
  const broken = image(Buffer.from("not a picture"), "image/png");
  assert.equal(await fitImage(broken), broken, "one that can't be read goes as it came, for the model to say so");
});

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

test("every model call sends pictures shrunk, the chat's and the image model's alike", { skip: noSharp }, async () => {
  const sent = [];
  global.fetch = async (url, opts = {}) => {
    sent.push(opts.body ? JSON.parse(opts.body) : null);
    return Response.json({ choices: [{ finish_reason: "stop", message: { role: "assistant", content: "a racket" } }], usage: { prompt_tokens: 10, completion_tokens: 5 } });
  };
  const llm = require("../lib/llm");
  const client = llm.createLLMClient({ backend: "custom", baseUrl: "https://seeing.example/v1", apiKey: "invented-key", model: "seeing-model", capabilities: { vision: true } });
  const photo = await bigPhoto();
  await client.messages.create({ model: "seeing-model", max_tokens: 100, messages: [{ role: "user", content: [image(photo, "image/jpeg"), { type: "text", text: "what is this?" }] }] });
  const parts = sent.at(-1).messages.flatMap((m) => (Array.isArray(m.content) ? m.content : []));
  const url = parts.find((p) => p.type === "image_url").image_url.url;
  assert.match(url, /^data:image\/jpeg;base64,/);
  const meta = await sharp(Buffer.from(url.split(",")[1], "base64")).metadata();
  assert.equal(Math.max(meta.width, meta.height), 1536);
});

test("a picture counts as the tokens a model reads it as, not the length of its file", () => {
  const { estimateContextTokens, shouldSummarise } = require("../lib/token-tracker");
  const huge = { type: "image", source: { type: "base64", media_type: "image/gif", data: "A".repeat(7_000_000) } };
  const nine = [{ role: "user", content: [...Array(9).fill(huge), { type: "text", text: "replace the racket" }] }];
  const estimate = estimateContextTokens(nine, "system", [], { contextWindow: 1048576 });
  assert.ok(estimate.breakdown.messages < 20000, `nine pictures are some 14,000 tokens, not ${estimate.breakdown.messages}`);
  assert.equal(shouldSummarise(estimate), false, "and the conversation is not condensed to make room for them");
});

test("a chat model that can see is shown the pictures as the describer was, a moving one as its numbered frames", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const pictures = shown \|\| \(fileData\.isMultiImage && fileData\.images\) \|\| \[\{ base64: fileData\.base64, mediaType: fileData\.mediaType \}\];/);
  assert.match(engine, /\{ type: "text", text: movingNotes\.length \? `\$\{movingNotes\.join\(" "\)\}\\n\\n\$\{asked\}` : asked \},/);
  assert.match(read("lib/llm.js"), /: await require\("\.\/model-images"\)\.fitImages\(params\.messages\);/);
});

test("a chat model that sees the pictures is not held back for a description: it is written beside the reply and kept as the turn ends", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(chatSeesImages\) \{\n(\s+\/\/.*\n)+\s+describing = describeImages\(shown\)\.then\(/, "started, not waited for");
  assert.match(engine, /const d = await Promise\.race\(\[described, new Promise\(\(r\) => setTimeout\(r, 10000, null\)\)\]\);\n\s+if \(!d \|\| !record\) return;\n\s+const said = \(t\) => String\(t\)\.replace\(uploadLabel, \(\) => labelled\(d\)\);/);
  // Into the request as the conversation keeps it then, with whatever joined it.
  assert.match(engine, /if \(read\.settle\) settles\.push\(\(\) => read\.settle\(boundaryRecord \|\| read\.turn\)\);/);
  assert.match(engine, /if \(typingInterval\) clearInterval\(typingInterval\);\n\s+for \(const settle of settles\) await settle\(\)\.catch\(\(\) => \{\}\);/, "as the turn ends, whichever way");
});

test("a description that follows its pictures reaches their entries, and their rows whether saved before or after it", async () => {
  const os = require("node:os");
  process.env.STORAGE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "picture-later-"));
  const dbPath = require.resolve("../lib/db"), storePath = require.resolve("../user-store");
  const before = { db: require.cache[dbPath], store: require.cache[storePath] };
  const updates = [], rows = [];
  let release;
  const held = new Promise((r) => { release = r; });
  const eq = (row) => ({ eq: () => ({ eq: (_, id) => { updates.push({ id, ...row }); return Promise.resolve({ error: null }); } }) });
  require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { supabase: { from: () => ({ update: eq }) } } };
  require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: {
    uploadFile: async () => { await held; return "kept"; },
    UserStore: { load: async () => ({ saveAttachment: async (att) => { rows.push(att); } }) } } };
  try {
    const att = require("../lib/attachments");
    const picture = { buffer: Buffer.from("invented"), ext: "jpg", fileName: "racket.jpg", mediaType: "image/jpeg", isImage: true };
    const early = att.saveAttachment("u-later", picture, "an uploaded jpg file");
    att.describedAs("u-later", [early], "A green padel racket with a perforated face");
    assert.equal(att.getUserAttachments("u-later").find((a) => a.id === early).description, "A green padel racket with a perforated face");
    release();
    for (let i = 0; i < 20 && !rows.length; i++) await new Promise((r) => setImmediate(r));
    assert.equal(rows[0].description, "A green padel racket with a perforated face", "a row still being saved takes it");
    const late = att.saveAttachment("u-later", picture, "an uploaded jpg file");
    for (let i = 0; i < 20 && rows.length < 2; i++) await new Promise((r) => setImmediate(r));
    assert.equal(rows[1].description, "an uploaded jpg file");
    att.describedAs("u-later", [late], "A tennis player on grass");
    assert.ok(updates.some((u) => u.id === late && u.description === "A tennis player on grass"), "a row saved already is updated");
  } finally {
    if (before.db) require.cache[dbPath] = before.db; else delete require.cache[dbPath];
    if (before.store) require.cache[storePath] = before.store; else delete require.cache[storePath];
    fs.rmSync(process.env.STORAGE_DIR, { recursive: true, force: true });
  }
});
