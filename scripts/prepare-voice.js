// Build-time download only. Production speech never fetches code or model files.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { Readable } = require("stream");
const { pipeline } = require("stream/promises");
const manifest = require("../lib/speech/assets.json");
// The listening model (speech to text) is prepared the same way, from its own
// pinned manifest: `node scripts/prepare-voice.js --listening [directory]`.
const listening = require("../lib/speech/listen-assets.json");
const DEFAULT_DIRECTORY = { voice: path.join(__dirname, "../assets/voice/kokoro-v1"), listening: path.join(__dirname, "../assets/listen/whisper-base") };

async function verified(file, entry) {
  try {
    if ((await fs.promises.stat(file)).size !== entry.bytes) return false;
    const hash = crypto.createHash("sha256");
    for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === entry.sha256;
  } catch { return false; }
}

// Remove every file the manifest does not list. The Mac build keeps this
// folder between builds, so a model the manifest dropped (the 92 MB q8 model,
// replaced by the full-size one) stayed in it and shipped in every app after.
async function prune(directory, list = manifest) {
  const keep = new Set(list.files.map(entry => path.normalize(entry.path)));
  async function walk(dir) {
    let entries;
    try { entries = await fs.promises.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) { await walk(full); continue; }
      if (!keep.has(path.relative(directory, full))) await fs.promises.rm(full, { force: true });
    }
  }
  await walk(directory);
}

// Seconds between tries: the site the files come from can be slow or down for
// a few minutes, and a release waits on it. A download that goes quiet is
// given up and tried again; one that is only slow is left to finish.
const WAITS = [5, 15, 30, 60, 120];
const QUIET_MS = 90000;

async function download(url, temp) {
  const quiet = new AbortController();
  const timer = setTimeout(() => quiet.abort(new Error("Voice download went quiet")), QUIET_MS);
  try {
    const res = await fetch(url, { signal: quiet.signal });
    if (!res.ok) throw new Error(`Voice download returned HTTP ${res.status}`);
    await pipeline(Readable.fromWeb(res.body), async function* (chunks) {
      for await (const chunk of chunks) { timer.refresh(); yield chunk; }
    }, fs.createWriteStream(temp), { signal: quiet.signal });
  } finally { clearTimeout(timer); }
}

async function prepare(directory = DEFAULT_DIRECTORY.voice, list = manifest, waits = WAITS) {
  if (!list.files.length) throw new Error("The bundled voice manifest is empty");
  for (const entry of list.files) {
    const dest = path.join(directory, entry.path);
    if (await verified(dest, entry)) continue;
    await fs.promises.mkdir(path.dirname(dest), { recursive: true });
    const temp = dest + ".partial";
    for (let attempt = 0; ; attempt++) {
      try {
        const url = `https://huggingface.co/${list.repository}/resolve/${list.revision}/${entry.path}`;
        await download(url, temp);
        if (!await verified(temp, entry)) throw new Error(`Voice checksum mismatch: ${entry.path}`);
        await fs.promises.rename(temp, dest);
        break;
      } catch (err) {
        await fs.promises.rm(temp, { force: true });
        if (attempt === waits.length) throw err;
        console.log(`${err.message} (${entry.path}), trying again in ${waits[attempt]} s`);
        await new Promise(resolve => setTimeout(resolve, 1000 * waits[attempt]));
      }
    }
  }
  await prune(directory, list);
  console.log(list === manifest ? "Bundled voice files verified." : "Bundled listening files verified.");
}

if (require.main === module) {
  const listen = process.argv[2] === "--listening";
  const directory = process.argv[listen ? 3 : 2] || DEFAULT_DIRECTORY[listen ? "listening" : "voice"];
  prepare(directory, listen ? listening : manifest).catch(err => { console.error(err.message); process.exitCode = 1; });
}
module.exports = { prepare, prune, verified, listening, DEFAULT_DIRECTORY };
