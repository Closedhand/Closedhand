// lib/line-files.js: the pictures and videos Closedhand sends on LINE.
//
// LINE takes no picture from a bot, only the address of one, so each is kept
// here for a month under a name nobody can guess and served from the personal
// URL (webapp/line-door.js), with a smaller one LINE shows in the chat.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const KEEP_MS = 30 * 24 * 60 * 60 * 1000;
const NAME = /^[0-9a-f]{40}\.(jpg|png|mp4)$/;
const TYPES = { jpg: "image/jpeg", png: "image/png", mp4: "video/mp4" };
const MOST_PICTURE = 10 * 1000 * 1000, MOST_PREVIEW = 1000 * 1000; // LINE's limits
const DIR = () => path.join(process.env.STORAGE_DIR || path.resolve(__dirname, "../storage"), "line-files");

async function keep(buffer, ext) {
  const home = await require("./config").dashboardBase();
  if (!home) throw new Error("no personal URL to show it from");
  const name = `${crypto.randomBytes(20).toString("hex")}.${ext}`;
  fs.mkdirSync(DIR(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(path.join(DIR(), name), buffer, { mode: 0o600 });
  return `${home}/line/file/${name}`;
}

async function small(buffer) {
  const sharp = require("sharp");
  for (const [width, quality] of [[1024, 80], [720, 70], [480, 60]]) {
    const jpeg = await sharp(buffer).rotate().flatten({ background: "#fff" }).resize({ width, height: width * 2, fit: "inside", withoutEnlargement: true }).jpeg({ quality }).toBuffer();
    if (jpeg.length <= MOST_PREVIEW) return jpeg;
  }
  throw new Error("too big to preview");
}

async function picture(buffer) {
  const sharp = require("sharp");
  const { format } = await sharp(buffer).metadata();
  let full = buffer, ext = { jpeg: "jpg", png: "png" }[format];
  if (!ext || full.length > MOST_PICTURE) {
    full = await sharp(buffer).rotate().flatten({ background: "#fff" }).resize({ width: 4096, height: 4096, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 88 }).toBuffer();
    ext = "jpg";
  }
  const [originalContentUrl, previewImageUrl] = [await keep(full, ext), await keep(await small(buffer), "jpg")];
  return { type: "image", originalContentUrl, previewImageUrl };
}

// A video shows a still until it plays: one of its own where this computer can
// take one, else a plain dark one of its shape.
async function video(buffer) {
  const { still, shapeOf } = require("./playable-video");
  const taken = await still(buffer), { width = 16, height = 9 } = shapeOf(buffer);
  const by = 640 / Math.max(width, height);
  const image = taken ? Buffer.from(taken, "base64")
    : await require("sharp")({ create: { width: Math.max(1, Math.round(width * by)), height: Math.max(1, Math.round(height * by)), channels: 3, background: "#1b1b1b" } }).jpeg().toBuffer();
  return { type: "video", originalContentUrl: await keep(buffer, "mp4"), previewImageUrl: await keep(image, "jpg") };
}

function serve(req, res) {
  const name = String(req.params.name || "");
  let size;
  try { if (!NAME.test(name)) throw new Error("no such file"); size = fs.statSync(path.join(DIR(), name)).size; }
  catch (_) { return res.status(404).end(); }
  require("./lent-files").send({ input: path.join(DIR(), name), size }, req, res, TYPES[name.split(".")[1]]);
}

function tidy() {
  const sweep = () => {
    let names = [];
    try { names = fs.readdirSync(DIR()); } catch (_) { return; }
    for (const name of names.filter((n) => NAME.test(n))) {
      const at = path.join(DIR(), name);
      try { if (Date.now() - fs.statSync(at).mtimeMs > KEEP_MS) fs.unlinkSync(at); } catch (_) { /* gone already */ }
    }
  };
  sweep();
  setInterval(sweep, 24 * 60 * 60 * 1000).unref?.();
}

module.exports = { picture, video, serve, tidy, NAME };
