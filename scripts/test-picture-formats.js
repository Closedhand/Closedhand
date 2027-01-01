// A picture to change can be any picture: sent a GIF of a racket to put into
// a photo, Closedhand was refused it ("isn't a picture that can be changed")
// and drew the racket from a description instead. Pictures the image model
// does not take go to it as PNG, a moving GIF as its first frame.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
// sharp comes with Closedhand; CI runs these tests without installing packages.
let sharp = null;
try { sharp = require("sharp"); } catch (_) { /* the picture test below is skipped */ }

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("a moving GIF goes to the image model as a PNG of its first frame", { skip: !sharp && "sharp isn't installed here" }, async () => {
  // Two frames, red then blue, stacked as sharp writes a moving picture.
  const frames = Buffer.concat([Buffer.alloc(4 * 4 * 3, 0), Buffer.alloc(4 * 4 * 3, 0)]);
  for (let i = 0; i < 16; i++) { frames[i * 3] = 255; frames[48 + i * 3 + 2] = 255; }
  const gif = await sharp(frames, { raw: { width: 4, height: 8, channels: 3, pageHeight: 4 } }).gif().toBuffer();
  assert.equal((await sharp(gif, { animated: true }).metadata()).pages, 2, "a moving GIF");
  const src = read("lib/tools/handlers.js");
  const body = src.slice(src.indexOf("async function editablePicture(file) {"), src.indexOf("async function resolveOutgoingAttachments("));
  const editablePicture = new Function("require", body + "; return editablePicture;")(require);
  const out = await editablePicture({ buffer: gif, mimeType: "image/gif" });
  assert.equal(out.mime, "image/png");
  const meta = await sharp(out.bytes).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["png", 4, 4], "one frame, full size");
  const { data } = await sharp(out.bytes).raw().toBuffer({ resolveWithObject: true });
  assert.deepEqual([data[0], data[2]], [255, 0], "the first frame");
  const jpeg = { buffer: Buffer.from("jpeg bytes"), mimeType: "image/jpeg" };
  assert.deepEqual(await editablePicture(jpeg), { bytes: jpeg.buffer, mime: "image/jpeg" }, "what the model takes goes as it is");
});

test("only something that isn't a picture is refused, and one that can't be read says so", () => {
  const src = read("lib/tools/handlers.js");
  assert.match(src, /if \(!file \|\| !\/\^image\\\/\/\.test\(file\.mimeType\)\) return \{ error: `\$\{named\} isn't a picture that can be changed\./);
  assert.match(src, /const picture = await editablePicture\(file\)\.catch\(\(\) => null\);\n\s+if \(!picture\) return \{ error: `\$\{named\} is a picture that couldn't be read to change\./);
});

test("a step that went wrong and was tried again says so, beside the try that is working", () => {
  const page = read("webapp/views/index.html");
  assert.match(page, /steps\.push\(\{ desc: desc, tool: item\.end\.toolName, fail: isFail,/);
  assert.match(page, /if \(running\[h\]\.toolName === steps\[f\]\.tool\) steps\[f\]\.retried = true;/);
  assert.match(page, /\(step\.retried \? 'Tried again' : step\.missing \? 'Not found' : step\.why \|\| 'Didn\\u2019t work'\)/);
});

// Three frames: red, nearly the same red, then blue.
async function movingGif() {
  const px = 4 * 4 * 3, frames = Buffer.alloc(px * 3, 0);
  for (let i = 0; i < 16; i++) { frames[i * 3] = 255; frames[px + i * 3] = 240; frames[2 * px + i * 3 + 2] = 255; }
  return sharp(frames, { raw: { width: 4, height: 12, channels: 3, pageHeight: 4 } }).gif().toBuffer();
}

test("every frame of a moving picture can be had, and the most different ones are picked", { skip: !sharp && "sharp isn't installed here" }, async () => {
  const moving = require("../lib/moving-pictures");
  const gif = await movingGif();
  assert.equal(await moving.frameCount(gif), 3);
  const third = await sharp(await moving.frame(gif, 3)).raw().toBuffer();
  assert.deepEqual([third[0], third[2]], [0, 255], "frame 3, counting from 1");
  assert.deepEqual(await moving.distinctFrames(gif, 2), [1, 3], "the blue frame, not the near-copy of the first");
  assert.deepEqual(await moving.distinctFrames(gif, 3), [1, 3], "a frame much like one taken is left out");
  const still = await sharp({ create: { width: 4, height: 4, channels: 3, background: "#00ff00" } }).png().toBuffer();
  assert.equal(await moving.frameCount(still), 1);
  assert.deepEqual(await moving.distinctFrames(still, 3), [1]);
  const grid = await moving.sheet(gif);
  assert.deepEqual([grid.frames, grid.total], [[1, 2, 3], 3]);
  const meta = await sharp(grid.png).metadata();
  assert.deepEqual([meta.format, meta.width, meta.height], ["png", 960, 320], "three numbered frames in a row");
  assert.deepEqual(moving.spread(36, 9), [1, 5, 10, 14, 19, 23, 27, 32, 36], "from the first frame to the last");
});

test("a moving picture is changed from several of its frames, or the one named, and described from a grid of them", () => {
  const src = read("lib/tools/handlers.js");
  assert.match(src, /const \[id, frameText\] = named\.split\("#"\);/);
  assert.match(src, /return \{ error: `\$\{id\} has \$\{frames\} frame\$\{frames === 1 \? "" : "s"\}\. Name one from 1 to \$\{frames\}, as \$\{id\}#1\.` \};/);
  assert.match(src, /const free = Math\.max\(1, room - edit\.length - \(asked\.length - i - 1\)\);/, "as many as the other pictures leave room for");
  assert.match(read("lib/tools/definitions.js"), /A moving GIF gives several of its frames; id#frame \(from 1\) gives just that one/);
  const engine = read("lib/engine.js");
  assert.match(engine, /const grid = await moving\.sheet\(bytes\)\.catch\(\(\) => null\);/);
  assert.match(engine, /moves: \$\{grid\.total\} frames, described from frames \$\{grid\.frames\.join\(", "\)\}, each numbered in its corner\. One frame can be used on its own as its id#frame\./);
  assert.match(engine, /describing = describeImages\(shown\)\.then\(/);
  assert.match(engine, /let described = await describeImages\(shown, \{ detailed: true \}\) \|\| await describeImages\(shown\);/);
});
