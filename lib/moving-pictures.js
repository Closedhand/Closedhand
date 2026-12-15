// lib/moving-pictures.js: a moving picture (an animated GIF, or a WebP or PNG
// that moves) as its frames. Sent a GIF of a racket turning, Closedhand could
// use only its first frame, where other frames showed the racket from other
// angles: the image model is given several of its frames, any one frame can
// be named (id#frame, counting from 1), and the picture describer reads a
// grid of numbered frames, so what each shows can be told apart.

const sharp = (...a) => require("sharp")(...a);
const OPEN = { failOn: "none", limitInputPixels: false };

// How many frames it has: 1 for a still picture, or one that can't be read.
async function frameCount(bytes) {
  try { return (await sharp(bytes, { ...OPEN, animated: true }).metadata()).pages || 1; } catch (_) { return 1; }
}

// Frame n (from 1) as a PNG.
function frame(bytes, n) {
  return sharp(bytes, { ...OPEN, page: Math.max(0, n - 1) }).png().toBuffer();
}

// n frames spread from the first to the last.
function spread(total, n) {
  if (total <= n) return Array.from({ length: total }, (_, i) => i + 1);
  return Array.from({ length: n }, (_, i) => 1 + Math.round((i * (total - 1)) / (n - 1)));
}

// A frame small and grey, to tell frames apart by.
async function look(bytes, n) {
  return sharp(bytes, { ...OPEN, page: n - 1 }).resize(16, 16, { fit: "fill" }).greyscale().raw().toBuffer();
}
const apart = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;

// Up to max frames as unlike one another as the picture has, first frame
// first: what it shows from its most different angles. Each next frame is the
// one least like those already taken (taking the first ones that differed at
// all gave three turns of a racket a few degrees apart); none closer than
// `alike` (0 to 255, on average) to one taken, so a picture that hardly moves
// gives one. In the order they come in the picture.
async function distinctFrames(bytes, max, { alike = 12, looked = 24 } = {}) {
  const total = await frameCount(bytes);
  if (total <= 1 || max <= 1) return [1];
  const all = [];
  for (const n of spread(total, Math.min(total, looked))) all.push({ n, seen: await look(bytes, n) });
  const taken = [all[0]];
  while (taken.length < max) {
    let best = null;
    for (const c of all) {
      if (taken.includes(c)) continue;
      const nearest = Math.min(...taken.map((t) => apart(t.seen, c.seen)));
      if (!best || nearest > best.nearest) best = { c, nearest };
    }
    if (!best || best.nearest < alike) break;
    taken.push(best.c);
  }
  return taken.map((t) => t.n).sort((a, b) => a - b);
}

// Up to nine frames in a grid, each numbered in its corner, for the picture
// describer: { png, frames: [their numbers], total }.
async function sheet(bytes, { max = 9, cell = 320 } = {}) {
  const total = await frameCount(bytes);
  const frames = spread(total, max);
  const cols = Math.min(3, frames.length), rows = Math.ceil(frames.length / cols);
  const tiles = await Promise.all(frames.map(async (n, i) => {
    const tile = await sharp(bytes, { ...OPEN, page: n - 1 }).resize(cell, cell, { fit: "contain", background: "#ffffff" }).flatten({ background: "#ffffff" })
      .composite([{ input: Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="64" height="40"><rect width="64" height="40" fill="#000" opacity="0.75"/><text x="32" y="29" font-family="Helvetica, Arial, sans-serif" font-size="26" font-weight="700" fill="#fff" text-anchor="middle">${n}</text></svg>`), left: 0, top: 0 }])
      .png().toBuffer();
    return { input: tile, left: (i % cols) * cell, top: Math.floor(i / cols) * cell };
  }));
  const png = await sharp({ create: { width: cols * cell, height: rows * cell, channels: 3, background: "#ffffff" } }).composite(tiles).png().toBuffer();
  return { png, frames, total };
}

module.exports = { frameCount, frame, distinctFrames, sheet, spread };
