// playable-video.js: a video sent so it plays where it lands.
//
// A chat app plays an MP4 with H.264 pictures in the conversation; anything
// else (a MOV, HEVC, WebM) may show as a video that won't open, so it goes as
// a file, which the phone's own player opens. Told by what the file holds: a
// video from an email often comes with no type at all.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

// More than this goes as a file, which the chat apps take larger.
const MAX_PLAYED = 64 * 1024 * 1024;

// The part of an MP4 that describes it, or null when it is not one.
function moovOf(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 16 || buffer.toString("latin1", 4, 8) !== "ftyp") return null;
  if (buffer.toString("latin1", 8, 12) === "qt  ") return null;
  for (let at = 0; at + 8 <= buffer.length;) {
    let size = buffer.readUInt32BE(at);
    if (size === 1 && at + 16 <= buffer.length) size = Number(buffer.readBigUInt64BE(at + 8));
    if (size === 0) size = buffer.length - at;
    if (size < 8) return null;
    if (buffer.toString("latin1", at + 4, at + 8) === "moov") return buffer.subarray(at, at + size);
    at += size;
  }
  return null;
}

function isPlayable(buffer) {
  if (!buffer || buffer.length > MAX_PLAYED) return false;
  const moov = moovOf(buffer);
  if (!moov) return false;
  for (let at = moov.indexOf("stsd"); at !== -1; at = moov.indexOf("stsd", at + 4)) {
    if (/^avc[13]$/.test(moov.toString("latin1", at + 16, at + 20))) return true;
  }
  return false;
}

// How long it is and its shape as shown, turned the way it was filmed.
function shapeOf(buffer) {
  const out = {}, moov = moovOf(buffer);
  if (!moov) return out;
  try {
    const mvhd = moov.indexOf("mvhd") + 4;
    if (mvhd > 3) {
      const long = moov[mvhd] === 1;
      const scale = moov.readUInt32BE(mvhd + (long ? 20 : 12));
      const length = long ? Number(moov.readBigUInt64BE(mvhd + 24)) : moov.readUInt32BE(mvhd + 16);
      if (scale && length && length !== 0xffffffff) out.seconds = Math.max(1, Math.round(length / scale));
    }
    for (let at = moov.indexOf("tkhd"); at !== -1; at = moov.indexOf("tkhd", at + 4)) {
      const matrix = at + 4 + (moov[at + 4] === 1 ? 52 : 40);
      const width = moov.readUInt32BE(matrix + 36) >>> 16, height = moov.readUInt32BE(matrix + 40) >>> 16;
      if (!width || !height) continue;
      const turned = moov.readInt32BE(matrix) === 0;
      Object.assign(out, turned ? { width: height, height: width } : { width, height });
      break;
    }
  } catch (_) { /* cut short: what was read stands */ }
  return out;
}

// A small still of it, base64 JPEG, shown until the phone has the video. The
// Mac makes it with its own Quick Look; elsewhere null, and the video goes
// without one.
async function still(buffer) {
  if (process.platform !== "darwin" || !fs.existsSync("/usr/bin/qlmanage")) return null;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closedhand-still-"));
  try {
    const file = path.join(dir, "video.mp4");
    fs.writeFileSync(file, buffer);
    await new Promise((resolve, reject) => execFile("/usr/bin/qlmanage", ["-t", "-s", "480", "-o", dir, file], { timeout: 15000 }, (e) => (e ? reject(e) : resolve())));
    return (await require("sharp")(`${file}.png`).flatten({ background: "#000" }).resize({ width: 240, height: 240, fit: "inside" }).jpeg({ quality: 60 }).toBuffer()).toString("base64");
  } catch (_) { return null; } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { isPlayable, shapeOf, still, MAX_PLAYED };
