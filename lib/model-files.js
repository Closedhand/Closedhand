// lib/model-files.js: a model's files, fetched once from a pinned revision and
// checked against the checksums recorded with the model (lib/local-models.js),
// into MODELS_DIR in the layout transformers.js keeps its own cache in, so its
// tokenizer and processor find them there and never go online themselves.
//
// A file counts as present when its size is right: hashing hundreds of MB on
// every start would cost more than it guards. Every download is hashed as it
// arrives and only renamed into place when the hash matches.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { threadId } = require("worker_threads");

function present(file, size) {
  try { return fs.statSync(file).size === size; } catch (_) { return false; }
}

// The files of `set` that are not on disk yet.
function missing(dir, model, set) {
  return set.filter((f) => !present(path.join(dir, model.repo, f.path), f.size));
}

// Downloads what is missing. onProgress({ file, loaded, total }) as it goes,
// for each file on its own, the way transformers.js reports its downloads.
//
// The bot and its model process can want the same file at once (the media
// parts fetched in the background while the first picture is embedded), and
// sharing one ".part" they wrote into it together and the second rename found
// it gone (2026-12-06: "picture not embedded: ENOENT ... rename"). So each
// downloads into a part of its own, named the same every time so one cut short
// is written over, and within each a file already on its way is waited for
// rather than fetched twice.
const OWN_PART = process.env.LOCAL_MODELS ? "models" : threadId;
const onTheWay = new Map();
async function ensureFiles(dir, model, set, onProgress = () => {}, fetchImpl = fetch) {
  const todo = missing(dir, model, set);
  for (const f of todo) {
    const dest = path.join(dir, model.repo, f.path);
    if (!onTheWay.has(dest)) onTheWay.set(dest, download(dest, model, f, onProgress, fetchImpl).finally(() => onTheWay.delete(dest)));
    await onTheWay.get(dest);
  }
  return { downloaded: todo.length };
}

async function download(dest, model, f, onProgress, fetchImpl) {
  let loaded = 0;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const part = `${dest}.${OWN_PART}.part`;
  // From the model's pinned revision, or a file's own address (a program
  // released on GitHub).
  const res = await fetchImpl(f.url || `https://huggingface.co/${model.repo}/resolve/${model.revision}/${f.path}`, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`Could not download ${f.path} (${res.status})`);
  const hash = crypto.createHash("sha256");
  const out = fs.createWriteStream(part);
  try {
    for await (const chunk of res.body) {
      hash.update(chunk);
      loaded += chunk.length;
      if (!out.write(chunk)) await new Promise((r) => out.once("drain", r));
      onProgress({ file: f.path, loaded, total: f.size });
    }
    await new Promise((resolve, reject) => out.end((e) => (e ? reject(e) : resolve())));
  } catch (e) {
    out.destroy();
    fs.rmSync(part, { force: true });
    throw e;
  }
  if (hash.digest("hex") !== f.sha256) {
    fs.rmSync(part, { force: true });
    throw new Error(`${f.path} did not match its checksum, so it was not kept`);
  }
  fs.renameSync(part, dest);
}

module.exports = { ensureFiles, missing };
