// lib/image-generation.js: image generation on the computer running
// Closedhand, with nothing sent anywhere (Settings, "Image generation").
//
// A computer that can run the model turns it on there: a Mac with Apple
// silicon and enough memory, whose graphics are in the chip, or a computer
// whose NVIDIA graphics card Docker hands to Closedhand (docker-compose.gpu.yml,
// added by install.sh). The models (Z-Image Turbo 6B for a new picture and
// FLUX.2 Klein 4B for changing one or showing someone again, both Apache 2.0,
// sharing one Qwen3 4B text model, each with its decoder), and on a Mac the program
// (stable-diffusion.cpp, MIT; Docker's GPU image has it built in, for CUDA),
// are then fetched in the background, each pinned to a release and checked
// against its checksum (lib/model-files.js), and kept beside the other local
// models. When they are ready Closedhand says so once in chat, and from then
// on makes a picture from a description (the generate_image tool) and sends
// it.
//
// A computer that can make pictures but hasn't the models yet downloads them
// when the first picture is asked for, and that picture waits for them: it is
// made here and sent to the chat once they are ready, not made elsewhere
// meanwhile. Where this computer can't make one (it can't run the model, has
// image generation turned off, or has no room for it), a person
// whose plan for the uncensored LLM closedhand.com provides holds gets one
// from the same model in NEAR AI's TEE, through the same private path as
// their chat (lib/near-private.js image): the description is encrypted to
// the enclave, and the picture comes back encrypted to Closedhand and signed.
// It counts toward the plan's fair use like a reply. A person whose own LLM
// provider is NEAR AI gets the same through their own key.
//
// Otherwise, where the person's own LLM provider has a picture model
// (image-providers.js) and they have said it may make their pictures, it
// does; that provider sees what each picture shows, as it sees their chats.
//
// What the dashboard shows (on, downloading and how far, ready, or what the
// computer would need) is kept with the other local models' status, under
// "images", which the web app reads.

const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

// Generating holds the model beside everything else running. On a Mac, 8 GB
// works at a smaller size (on an 8 GB M2, a 512 picture in 1 to 2 minutes) and 16 GB
// takes 1024. A graphics card holds it in its own memory.
const MIN_MAC_GB = 8;
const FULL_SIZE_GB = 16;
const MIN_GPU_GB = 8;
const FULL_SIZE_GPU_GB = 12;
// Built into Docker's GPU image (Dockerfile.gpu), for CUDA.
const BUILT_IN = "/opt/stable-diffusion/sd-cli";
const onMac = () => process.platform === "darwin";

const DIR = () => path.join(require("./local-models").MODELS_DIR, "image-generation");
const PROGRAM = {
  repo: "stable-diffusion.cpp/master-1043-3be2378",
  files: [{
    path: "sd.zip", size: 37650853, sha256: "ec40c7b84d86333ea89a9a52745fce25c3081122f6207a4370f35b504df99252",
    url: "https://github.com/leejet/stable-diffusion.cpp/releases/download/master-1043-3be2378/sd-master-3be2378-bin-Darwin-macOS-26.6.2-arm64.zip",
  }],
};
const MODEL = {
  repo: "leejet/FLUX.2-klein-4B-GGUF", revision: "3b1f5a9dc3abb32238b053aeb3d823c30afdacbd",
  files: [{ path: "flux-2-klein-4b-Q4_0.gguf", size: 2460378560, sha256: "d1023499ef3f2f82ff7c50e6778495195c1b6cc34835741778868428111f9ff4" }],
};
// A new picture: Z-Image Turbo, side by side with Klein on an 8 GB M2 at 512
// (30 Nov 2026, five prompts): a shop sign's words spelt right where Klein's
// were garbled, three balls when three were asked for where Klein drew four,
// and what a description asks for drawn as asked; 6 steps looked as 8 did, in
// about 1.7 minutes to Klein's one. It can't change a picture or keep a
// person the same from one to the next, so Klein stays for those.
const NEW_MODEL = {
  repo: "leejet/Z-Image-Turbo-GGUF", revision: "c61c0e422dc8b541b7548cf33a4ef8302b0f8085",
  files: [{ path: "z_image_turbo-Q3_K.gguf", size: 3143559104, sha256: "4b44bdaa7814f20d7cf144e3939bd93aa32f50660204dd0c2aea5c5376232980" }],
};
const NEW_DECODER = {
  repo: "Comfy-Org/Z-Image-Turbo", revision: "6fc90a3b1b653e935a0d175e260736de25b84df5",
  files: [{ path: "split_files/vae/ae.safetensors", size: 335304388, sha256: "afc8e28272cd15db3919bacdb6918ce9c1ed22e96cb12c4d5ed0fba823529e38" }],
};
const TEXT_MODEL = {
  repo: "unsloth/Qwen3-4B-GGUF", revision: "22c9fc8a8c7700b76a1789366280a6a5a1ad1120",
  files: [{ path: "Qwen3-4B-Q4_K_M.gguf", size: 2497281312, sha256: "f6f851777709861056efcdad3af01da38b31223a3ba26e61a4f8bf3a2195813a" }],
};
const DECODER = {
  repo: "black-forest-labs/FLUX.2-klein-4B", revision: "e7b7dc27f91deacad38e78976d1f2b499d76a294",
  files: [{ path: "vae/diffusion_pytorch_model.safetensors", size: 168120878, sha256: "ca70d2202afe6415bdbcb8793ba8cd99fd159cfe6192381504d6c4d3036e0f04" }],
};
const PARTS = [PROGRAM, NEW_MODEL, NEW_DECODER, MODEL, TEXT_MODEL, DECODER];
// What is fetched here: the program only on a Mac.
const parts = () => (onMac() ? PARTS : PARTS.slice(1));
const bytesOf = (list) => list.reduce((n, p) => n + p.files.reduce((m, f) => m + f.size, 0), 0);
const TOTAL_BYTES = bytesOf(PARTS);
const where = (part, file = part.files[0]) => path.join(DIR(), part.repo, file.path);
const program = () => (onMac() ? path.join(path.dirname(where(PROGRAM)), "bin", "sd-cli") : BUILT_IN);

// The NVIDIA card Docker handed in, if any: its name and memory.
let _gpu = null;
function detectGpu() {
  return new Promise((resolve) => execFile("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"], { timeout: 10000 }, (e, out) => {
    if (e) return resolve(null);
    const [name, mib] = String(out).split("\n")[0].split(",").map((x) => x.trim());
    resolve(name && Number(mib) ? { name, vramGb: Number(mib) / 1024 } : null);
  }));
}

// Whether this computer can generate images, and if not, what it would need,
// in words the dashboard shows beside the greyed-out switch.
function eligibility({ platform = process.platform, arch = process.arch, memoryGb = os.totalmem() / 2 ** 30, gpu = _gpu, builtIn = fs.existsSync(BUILT_IN) } = {}) {
  const needs = `Image generation needs a Mac with Apple silicon and ${MIN_MAC_GB} GB of memory or more, or an NVIDIA graphics card with ${MIN_GPU_GB} GB or more.`;
  if (platform === "darwin") {
    if (arch !== "arm64") return { eligible: false, needs };
    if (memoryGb + 0.5 < MIN_MAC_GB) return { eligible: false, needs: `${needs} This Mac has ${Math.round(memoryGb)} GB.` };
    return { eligible: true, needs: null };
  }
  if (!gpu || !builtIn) return { eligible: false, needs };
  if (gpu.vramGb + 0.5 < MIN_GPU_GB) return { eligible: false, needs: `${needs} This computer's ${gpu.name} has ${Math.round(gpu.vramGb)} GB.` };
  return { eligible: true, needs: null };
}

let _status = null;
async function readStatus() {
  const all = (await require("./config").getConf("LOCAL_MODELS_STATUS")) || {};
  return (all && all.images) || {};
}
async function writeStatus(patch) {
  const { getConf, setConf } = require("./config");
  const all = (await getConf("LOCAL_MODELS_STATUS")) || {};
  _status = { ...((all && all.images) || {}), ...patch, updated_at: new Date().toISOString() };
  await setConf({ LOCAL_MODELS_STATUS: { ...all, images: _status } });
  return _status;
}
function ready() { return !!_status && _status.state === "ready"; }

// Why a picture can't be made here right now, in words for the person, or
// null when it can. Asked for one without this, Closedhand once made it
// through a free website instead, sending the description to a company
// nobody chose and sending back its watermark.
function unavailable(status = _status || {}) {
  if (status.state === "ready") return null;
  if (status.eligible === false) return status.needs || "Image generation can't run on the computer running Closedhand.";
  if (status.state === "downloading") return `Image generation is still downloading on the computer running Closedhand${Number.isFinite(status.pct) ? ` (${status.pct}%)` : ""}.`;
  return "Image generation isn't ready on the computer running Closedhand yet. Ask again in a minute.";
}

// Everything on disk, the program unpacked.
function present() {
  const { missing } = require("./model-files");
  return parts().every((p) => !missing(DIR(), p, p.files).length) && fs.existsSync(program());
}

// At start: what this computer can do, whether it is ready, and a download
// that was under way when it stopped carries on.
async function boot() {
  if (!onMac()) _gpu = await detectGpu();
  const can = eligibility();
  const was = await readStatus();
  const state = !can.eligible ? "off" : present() ? "ready" : was.wanted ? "downloading" : "off";
  await writeStatus({ ...can, total_gb: Math.round(bytesOf(parts()) / 1e9 * 10) / 10, state, wanted: can.eligible && !!was.wanted });
  if (state === "downloading") turnOn().catch(() => {});
}

let _fetching = null;
// Turned on: everything fetched in the background, with how far it has got.
function turnOn() {
  if (_fetching) return _fetching;
  _fetching = (async () => {
    if (!eligibility().eligible) throw new Error(eligibility().needs);
    const { ensureFiles, missing } = require("./model-files");
    await writeStatus({ state: "downloading", wanted: true, declined: false, pct: 0, error: null });
    // How far, across every file: those already here count as done.
    const total = bytesOf(parts());
    let done = total - parts().reduce((n, p) => n + missing(DIR(), p, p.files).reduce((m, f) => m + f.size, 0), 0);
    let shown = -1;
    try {
      // Each part is one file.
      for (const part of parts()) {
        const todo = missing(DIR(), part, part.files);
        await ensureFiles(DIR(), part, part.files, ({ loaded }) => {
          const pct = Math.min(99, Math.floor(((done + loaded) / total) * 100));
          if (pct !== shown) { shown = pct; writeStatus({ pct }).catch(() => {}); }
        });
        done += todo.reduce((m, f) => m + f.size, 0);
      }
      await unpackProgram();
      await writeStatus({ state: "ready", pct: 100, error: null });
      // Pictures asked for while it downloaded go first, to where they were
      // asked; with none waiting, it is said once that it is ready.
      const sent = await sendWaiting().catch((e) => { console.error("[images] waiting pictures:", e.message); return 0; });
      if (!sent) await tellReady().catch((e) => console.error("[images] could not say it is ready:", e.message));
    } catch (e) {
      await writeStatus({ state: "error", error: String(e.message || e).slice(0, 200) });
      throw e;
    } finally { _fetching = null; }
  })();
  return _fetching;
}

// On a Mac the program comes as a zip: unpacked once beside it.
function unpackProgram() {
  if (!onMac()) return Promise.resolve();
  const zip = where(PROGRAM);
  const bin = path.join(path.dirname(zip), "bin");
  if (fs.existsSync(path.join(bin, "sd-cli"))) return Promise.resolve();
  return new Promise((resolve, reject) => execFile("/usr/bin/ditto", ["-x", "-k", zip, bin], (e) => (e ? reject(e) : resolve())));
}

// Turned off: what was fetched is removed, freeing its space.
async function turnOff() {
  fs.rmSync(DIR(), { recursive: true, force: true });
  return writeStatus({ state: "off", wanted: false, declined: true, pct: 0, error: null });
}

// Asked for a picture on a computer that can make them but hasn't the models
// yet: the download starts, so a picture works the first time it is asked
// for. Image generation is always on, so this holds even where it was once
// turned off; not when the disk hasn't room for it with some to spare. Says
// what happened: "started", "downloading" or "room" (with the sizes), or null
// when this computer can't make pictures or already can.
const HEADROOM = 5e9;
const toGb = (n) => Math.round(n / 1e9 * 10) / 10;
function freeBytes() {
  try {
    let dir = DIR();
    while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
    const disk = fs.statfsSync(dir);
    return disk.bavail * disk.bsize;
  } catch (_) { return null; }
}
function prepare() {
  const status = _status || {};
  if (status.eligible !== true || ready()) return null;
  if (status.state === "downloading" || _fetching) return { state: "downloading", pct: status.pct };
  const { missing } = require("./model-files");
  const need = parts().reduce((n, p) => n + missing(DIR(), p, p.files).reduce((m, f) => m + f.size, 0), 0);
  const free = freeBytes();
  if (free !== null && free < need + HEADROOM) return { state: "room", needGb: toGb(need + HEADROOM), freeGb: toGb(free) };
  turnOn().catch((e) => console.error("[images] download failed:", e.message));
  return { state: "started", gb: toGb(need) };
}
// Why a picture waits, or can't be made here, once prepare has looked.
function preparingError(here) {
  if (here.state === "room") return Object.assign(new Error(`Making pictures on the computer running Closedhand needs about ${here.needGb} GB free for a one-time download, and it has ${here.freeGb} GB. Once there is room, ask again.`), { unavailable: true });
  const what = here.state === "started" ? `Closedhand is getting image generation ready on the computer running it: a one-time download of about ${here.gb} GB, which takes a few minutes.`
    : `Image generation is still downloading on the computer running Closedhand${Number.isFinite(here.pct) ? ` (${here.pct}%)` : ""}.`;
  return Object.assign(new Error(`${what} The picture follows here as soon as it is ready.`), { unavailable: true, preparing: true });
}

// Pictures asked for while the models downloaded, made and sent to the chat
// each was asked in once they are ready, as the turn that asked would have.
const _waiting = [];
function wait(request) { if (_waiting.length < 5) _waiting.push(request); }
async function sendWaiting() {
  const list = _waiting.splice(0);
  for (const w of list) {
    await require("./user-mutex").acquireUserMutex(w.userId, async () => {
      const { UserStore } = require("../user-store");
      const { swapToCloudStore, syncAdapterBack, cleanupUserContext } = require("./storage");
      const ctx = require("./context");
      swapToCloudStore(await UserStore.load(w.userId), w.userId, w.chatId);
      ctx.activePlatform = w.platform;
      const { sendToPlatform, sendDocumentToPlatform } = require("./messaging");
      try {
        // Sent the moment it is made, said first that it is the one asked for;
        // a miss is said after it, plainly (madeChecked).
        let id = null;
        const send = async (pic) => {
          id = require("./attachments").saveAttachment(w.userId, { buffer: pic.bytes, fileName: pic.name, mediaType: pic.mime, ext: pic.name.split(".").pop(), isImage: true, direction: "chat" }, `A picture Closedhand made: ${String(w.prompt).slice(0, 300)}`);
          const said = "Image generation is ready. Here is the picture you asked for.";
          await sendToPlatform(w.platform, w.chatId, said);
          require("./proactive").keepSaid(w.userId, said, w.platform);
          await sendDocumentToPlatform(w.platform, w.chatId, pic.bytes, pic.name, pic.mime, { attachmentId: id, madeFrom: w.prompt });
        };
        const made = await madeChecked((description) => picture(description, { shape: w.shape, settings: w.settings, edit: w.edit, sameAs: w.sameAs }), w.prompt, { asked: w.asked, settings: w.settings, userId: w.userId, onMade: send });
        if ((made.misses || made.broken) && made.seen) {
          const note = `It isn't quite what you asked for: it shows ${String(made.seen).replace(/[.\s]+$/, "").replace(/^./, (c) => c.toLowerCase())}. Ask again and Closedhand will have another go.`;
          await sendToPlatform(w.platform, w.chatId, note);
          require("./proactive").keepSaid(w.userId, note, w.platform);
        }
      } catch (e) {
        console.error("[images] a waiting picture was not made:", e.message);
        const said = "Image generation is ready, but the picture you asked for couldn't be made just now. Ask again and Closedhand will make it.";
        await sendToPlatform(w.platform, w.chatId, said).then(() => require("./proactive").keepSaid(w.userId, said, w.platform)).catch(() => {});
      } finally { syncAdapterBack(); cleanupUserContext(); }
    });
  }
  return list.length;
}

// Said once, in chat, when the model is ready.
async function tellReady() {
  const userId = await require("./admin").ensureAdmin();
  const { UserStore } = require("../user-store");
  const store = await UserStore.load(userId);
  const { supabase } = require("./db");
  const { data: links } = await supabase.from("chat_links").select("platform, platform_user_id").eq("user_id", userId);
  await require("./proactive").deliverUnprompted(userId, store, links || [], async () =>
    "Image generation is ready. I generate images right here on this computer, with nothing sent anywhere: describe one and I'll make it.");
}

// A picture's size by its shape, at full size where the computer has the
// memory for it and half that where it has less: a Mac's memory, or a
// graphics card's own.
const SHAPES = { square: [1024, 1024], portrait: [768, 1024], landscape: [1024, 768] };
function sizeFor(shape, memoryGb = _gpu ? _gpu.vramGb : os.totalmem() / 2 ** 30, fullAt = _gpu ? FULL_SIZE_GPU_GB : FULL_SIZE_GB) {
  const [w, h] = SHAPES[shape] || SHAPES.square;
  return memoryGb + 0.5 < fullAt ? [w / 2, h / 2] : [w, h];
}

// A picture's width and height from its PNG or JPEG header, or null.
function pictureSize(b) {
  if (!b || b.length < 24) return null;
  if (b.subarray(0, 4).toString("hex") === "89504e47") return [b.readUInt32BE(16), b.readUInt32BE(20)];
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  for (let i = 2; i + 9 < b.length;) {
    if (b[i] !== 0xff) return null;
    const marker = b[i + 1], length = b.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return [b.readUInt16BE(i + 7), b.readUInt16BE(i + 5)];
    i += 2 + length;
  }
  return null;
}

// FLUX.2 Klein takes the picture it changes and up to three more to take
// things from, four in all, as Black Forest Labs documents it. A computer with
// more memory gets them sharper (referencePixels), not more of them.
const EDIT_PICTURES = 4;

// The pixels each picture given to Klein keeps: a megapixel shared among them
// for each 8 GB of memory (a Mac's, or a graphics card's own), and at most a
// megapixel each, the size Klein reads a reference at. Given as they came,
// every pixel was read: on an 8 GB M2, two 4500-pixel photos took four minutes
// and 3 GB of swap, two at a megapixel each still 3 GB, four ran out of
// memory, and six froze the Mac until macOS logged its user out.
const MEGAPIXEL = 1024 * 1024;
function referencePixels(count, memoryGb = _gpu ? _gpu.vramGb : os.totalmem() / 2 ** 30) {
  return Math.floor(Math.min(MEGAPIXEL, (memoryGb / 8) * MEGAPIXEL / Math.max(1, count)));
}

// A picture for Klein: turned upright and shrunk to at most that many pixels,
// its shape kept, as a PNG. One already small enough, or that can't be read,
// goes as it came, for the program to read or say it can't.
async function asReference(bytes, pixels) {
  try {
    const sharp = require("sharp");
    const meta = await sharp(bytes, { limitInputPixels: false }).metadata();
    const [w, h] = meta.orientation >= 5 ? [meta.height, meta.width] : [meta.width, meta.height];
    const scale = Math.sqrt(pixels / (w * h));
    if (!(scale < 1)) return bytes;
    return await sharp(bytes, { limitInputPixels: false, failOn: "none" }).rotate()
      .resize(Math.max(16, Math.round(w * scale)), Math.max(16, Math.round(h * scale)), { fit: "fill" }).png().toBuffer();
  } catch (_) { return bytes; }
}

// One picture at a time: each takes the computer's graphics and most of its
// spare memory. Resolves to the PNG's bytes. references: pictures to change
// or take things from ({ bytes }), the first the one changed, given to the
// model as its reference images (-r), each shrunk first (asReference); a
// picture changed keeps the first one's shape, a new one showing someone
// again (fit: false) its own.
let _queue = Promise.resolve();
// How far the program has got, from what it prints (stable-diffusion.cpp):
// a bar of "#" while it loads the model ("| 3/10 - 1.20GB/s"), "sampling
// using" once it starts, a bar of "=" for each step ("| 3/6 -  2.15s/it")
// and "decoding" at the end. onProgress gets { stage, step, of, share },
// share of the whole from 0 to 1, for the web chat's picture frame.
function progressReader(onProgress) {
  let stage = null, last = -1;
  const tell = (p) => {
    if (p.share < last) return;
    last = p.share;
    try { onProgress(p); } catch (_) { /* the picture goes on regardless */ }
  };
  return (chunk) => {
    for (const part of String(chunk).split(/[\r\n]+/)) {
      const bar = part.match(/\|\s*(\d+)\/(\d+)\s*-\s*[\d.]+\s*(s\/it|it\/s|[GM]B\/s)/);
      if (bar) {
        const step = Number(bar[1]), of = Number(bar[2]);
        if (!(of > 0) || step > of) continue;
        if (/B\/s/.test(bar[3])) { if (stage === null || stage === "loading") { stage = "loading"; tell({ stage, step, of, share: 0.25 * step / of }); } }
        else { stage = "painting"; tell({ stage, step, of, share: 0.3 + 0.65 * step / of }); }
        continue;
      }
      if (/get_learned_condition|loading .*model from/.test(part) && (stage === null || stage === "loading")) { stage = stage || "loading"; tell({ stage, share: Math.max(last, 0.02) }); }
      if (/sampling using/.test(part) && stage !== "painting") { stage = "painting"; tell({ stage, step: 0, share: 0.3 }); }
      if (/decoding \d+/.test(part)) { stage = "finishing"; tell({ stage, share: 0.96 }); }
    }
  };
}

function generate(prompt, { shape = "square", width, height, seed = Math.floor(Math.random() * 2 ** 31), references = [], fit = true, onProgress = null } = {}) {
  if (!width || !height) [width, height] = sizeFor(shape);
  const job = async () => {
    if (!ready()) throw new Error("Image generation isn't turned on, or is still downloading.");
    const pixels = referencePixels(references.length);
    const given = await Promise.all(references.map((r) => asReference(r.bytes, pixels)));
    const first = given.length && fit ? pictureSize(given[0]) : null;
    if (first) {
      const [maxW, maxH] = sizeFor("square");
      const scale = Math.min(1, Math.sqrt((maxW * maxH) / (first[0] * first[1])));
      [width, height] = [first[0] * scale, first[1] * scale];
    }
    return paint(given);
  };
  const paint = (given) => new Promise((resolve, reject) => {
    const out = path.join(os.tmpdir(), `closedhand-image-${process.pid}-${Date.now()}.png`);
    const refs = given.map((bytes, i) => {
      const file = path.join(os.tmpdir(), `closedhand-ref-${process.pid}-${Date.now()}-${i}`);
      fs.writeFileSync(file, bytes);
      return file;
    });
    const size = (n) => Math.max(256, Math.min(1536, Math.round(Number(n) / 16) * 16 || 1024));
    // A new picture by Z-Image; one changed, or someone shown again, by Klein.
    const fresh = !refs.length;
    const args = [
      "--diffusion-model", where(fresh ? NEW_MODEL : MODEL), "--llm", where(TEXT_MODEL), "--vae", where(fresh ? NEW_DECODER : DECODER),
      "-p", String(prompt).slice(0, 2000), "-W", String(size(width)), "-H", String(size(height)),
      "--steps", fresh ? "6" : "4", "--cfg-scale", "1.0", "-s", String(seed), "-o", out,
      // The model files mapped, not copied into memory: macOS drops their
      // pages and reads them again rather than writing them to swap (on an
      // 8 GB M2, a 512 picture took 78 s where a copied model swapped hard).
      "--mmap",
      ...refs.flatMap((file) => ["-r", file]),
    ];
    // Its output read as it comes, for how far it has got (progressReader).
    const child = require("child_process").spawn(program(), args, { stdio: ["ignore", "pipe", "pipe"] });
    const read = onProgress ? progressReader(onProgress) : null;
    let tail = "";
    const take = (chunk) => { tail = (tail + chunk).slice(-4000); if (read) read(chunk); };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    const timer = setTimeout(() => child.kill("SIGKILL"), 15 * 60000);
    let settled = false;
    const done = (e) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        if (e) return reject(new Error("The picture couldn't be made: " + String(e).split("\n").map((l) => l.trim()).filter(Boolean).pop().slice(0, 160)));
        resolve(fs.readFileSync(out));
      } catch (err) { reject(err); } finally { fs.rmSync(out, { force: true }); for (const file of refs) fs.rmSync(file, { force: true }); }
    };
    child.on("error", (e) => done(e.message));
    child.on("close", (code) => done(code === 0 ? null : tail || "the program stopped (" + code + ")"));
  });
  const run = _queue.then(() => require("./idle").during(job));
  _queue = run.catch(() => {});
  return run;
}

const TEE_MODEL = "black-forest-labs/FLUX.2-klein-4B";
async function inTee(prompt, { shape = "square", apiKey }) {
  const [w, h] = SHAPES[shape] || SHAPES.square;
  const res = await require("./near-private").image({ baseUrl: "https://cloud-api.near.ai/v1", apiKey }, { model: TEE_MODEL, prompt: String(prompt).slice(0, 2000), size: `${w}x${h}` });
  const body = await res.json().catch(() => ({}));
  const b64 = res.ok && body.data?.[0]?.b64_json;
  if (!b64) {
    console.warn(`[images] the TEE made no picture: HTTP ${res.status} ${String(body?.error?.message || "").slice(0, 160)}`);
    throw new Error("The picture couldn't be made just now. Try again in a minute.");
  }
  return Buffer.from(b64, "base64");
}

// A picture from the person's own LLM provider's picture model, with their
// key, as { bytes, name, mime }. Whatever form it comes back in (base64, a
// data address or a link), it is read the way a connected image service's
// is (connection-jobs.js pictureIn).
const OPENAI_SIZES = { square: "1024x1024", portrait: "1024x1536", landscape: "1536x1024" };
const ASPECTS = { square: "1:1", portrait: "3:4", landscape: "4:3" };
async function fromProvider(prompt, { shape = "square", settings, edit = [], deps = {} }) {
  const spec = require("./image-providers").forSettings(settings);
  const conn = require("./model-policy").getRole(settings, "chat");
  const base = require("./model-policy").connection(conn).baseUrl;
  const text = String(prompt).slice(0, 4000);
  const dataUrl = (r) => `data:${r.mime};base64,${r.bytes.toString("base64")}`;
  let url, headers = { Authorization: `Bearer ${conn.apiKey}`, "Content-Type": "application/json" }, body;
  if (edit.length && spec.way === "images") {
    // A picture to change goes as a file of its own, as OpenAI's edits take it.
    url = `${base}/images/edits`;
    headers = { Authorization: `Bearer ${conn.apiKey}` };
    body = new FormData();
    body.append("model", spec.model);
    body.append("prompt", text);
    edit.forEach((r, i) => body.append("image[]", new Blob([r.bytes], { type: r.mime }), `image-${i}.${r.mime.split("/")[1]}`));
  } else if (spec.way === "images") {
    url = `${base}/images/generations`;
    body = { model: spec.model, prompt: text, n: 1 };
    if (spec.provider === "openai") body.size = OPENAI_SIZES[shape] || OPENAI_SIZES.square;
    else body.response_format = "b64_json";
  } else if (spec.way === "gemini") {
    url = `${base}/models/${spec.model}:generateContent`;
    headers = { "x-goog-api-key": conn.apiKey, "Content-Type": "application/json" };
    const pictures = edit.map((r) => ({ inlineData: { mimeType: r.mime, data: r.bytes.toString("base64") } }));
    body = { contents: [{ parts: [...pictures, { text }] }], generationConfig: { responseModalities: ["IMAGE"], ...(edit.length ? {} : { imageConfig: { aspectRatio: ASPECTS[shape] || "1:1" } }) } };
  } else {
    url = `${base}/chat/completions`;
    const content = edit.length ? [...edit.map((r) => ({ type: "image_url", image_url: { url: dataUrl(r) } })), { type: "text", text }] : text;
    body = { model: spec.model, messages: [{ role: "user", content }], modalities: ["image", "text"], ...(edit.length ? {} : { image_config: { aspect_ratio: ASPECTS[shape] || "1:1" } }) };
  }
  const res = await (deps.fetch || fetch)(url, { method: "POST", headers, body: body instanceof FormData ? body : JSON.stringify(body), signal: AbortSignal.timeout(180000) });
  const answer = await res.json().catch(() => ({}));
  if (!res.ok) {
    console.warn(`[images] ${spec.name} made no picture: HTTP ${res.status} ${String(answer?.error?.message || "").slice(0, 160)}`);
    throw new Error(`${spec.name} couldn't make the picture just now${answer?.error?.message ? `: ${String(answer.error.message).slice(0, 160)}` : "."}`);
  }
  const pic = await require("./connection-jobs").pictureIn(null, JSON.stringify(answer), deps);
  if (!pic) throw new Error(`${spec.name} sent back no picture.`);
  return { bytes: pic.buffer, name: `image.${pic.mimeType.split("/")[1].replace("jpeg", "jpg")}`, mime: pic.mimeType };
}

// A picture for the person, { bytes, name, mime }. Their own LLM provider's
// picture model first, once they have said it may (useProvider: they just
// did): their choice, usually the best. Otherwise, or when it fails, the
// private ways: on this computer when its model is ready, else in the TEE with
// their plan. When none can, the error says why (unavailable: true). sameAs:
// earlier pictures whose people or things this one shows again ({ bytes,
// mime }), worked from where pictures can be; in the TEE, which can't take
// them, the description carries them.
async function picture(prompt, { shape, settings, useProvider = false, edit = [], sameAs = [], deps, onProgress = null } = {}) {
  if (edit.length) return changed(prompt, { shape, settings, useProvider, edit, deps, onProgress });
  const spec = require("./image-providers").forSettings(settings);
  const live = require("./included-ai").live(settings);
  if (spec && (settings?.images_from_provider === true || useProvider)) {
    try { return { ...await fromProvider(prompt, { shape, settings, deps, ...(sameAs.length && spec.edits ? { edit: sameAs } : {}) }), via: spec }; }
    catch (e) { if (!ready() && !live) throw e; console.warn(`[images] ${spec.name} failed, so made privately: ${e.message}`); }
  }
  if (ready()) return { bytes: await generate(prompt, { shape, references: sameAs, fit: false, onProgress }), name: "image.png", mime: "image/png" };
  // A computer that could make it but hasn't the models: they start
  // downloading now, a one-time download, and this picture waits for them
  // (wait), made here and sent once they are ready, even with a plan: the
  // TEE is for where this computer can't make it.
  const here = prepare();
  if (here && (here.state === "started" || here.state === "downloading")) throw preparingError(here);
  if (live) {
    if (onProgress) { try { onProgress({ stage: "tee" }); } catch (_) { /* the picture goes on regardless */ } }
    return { bytes: await inTee(prompt, { shape, apiKey: require("./model-policy").openKey(settings.included_api_key) }), name: "image.jpg", mime: "image/jpeg" };
  }
  if (here) throw preparingError(here);
  // A computer that can't run the model at all: the person hears how to get
  // pictures (offerText), with their own provider's where it has a picture
  // model. One that could, but has it off or still downloading, needs only
  // the reason.
  const never = (_status || {}).eligible === false;
  throw Object.assign(new Error(unavailable()), { unavailable: true, offer: never, provider: never ? spec : null });
}

// A picture changed, or made from others (edit: [{ bytes, mime }], the first
// the one changed): by the person's own LLM provider first once they have said
// it may and it changes pictures, as for a new picture, else on this computer
// when its model is ready. Never in the TEE: NEAR AI's gateway reads a picture sent to be
// changed unencrypted, unlike a description sent to be drawn, so nothing
// there proves nobody sees it. The subscription is not offered for it, as it
// would not make it possible.
async function changed(prompt, { shape, settings, useProvider = false, edit, deps, onProgress = null }) {
  const spec = require("./image-providers").forSettings(settings);
  const can = spec && spec.edits ? spec : null;
  if (can && (settings?.images_from_provider === true || useProvider)) {
    try { return { ...await fromProvider(prompt, { shape, settings, edit, deps }), via: can }; }
    catch (e) { if (!ready()) throw e; console.warn(`[images] ${can.name} failed, so changed privately: ${e.message}`); }
  }
  if (ready()) return { bytes: await generate(prompt, { shape, references: edit, onProgress }), name: "image.png", mime: "image/png" };
  const here = prepare();
  if (here) throw preparingError(here);
  const status = _status || {};
  const why = status.eligible === false
    ? `Changing a picture can't be done on the computer running Closedhand yet. On a Mac with Apple silicon and ${MIN_MAC_GB} GB of memory or more, or a computer with an NVIDIA graphics card with ${MIN_GPU_GB} GB or more, Closedhand changes pictures privately with its own image model.`
    : unavailable();
  throw Object.assign(new Error(why), { unavailable: true, editing: true, offer: !!can && status.eligible === false, provider: status.eligible === false ? can : null });
}

// The pictures a change was made without, by id: any given past
// EDIT_PICTURES and, once those it took fill them (full), the pictures the
// person sent in their last two messages that aren't among them.
function leftOutOf(given, { full = false, conversation = [] } = {}) {
  const id = (n) => String(n).split("#")[0];
  const used = new Set(given.slice(0, EDIT_PICTURES).map(id));
  const out = new Set(given.slice(EDIT_PICTURES).map(id));
  if (full) {
    const theirs = conversation.filter((m) => m && m.role === "user").slice(-2).reverse()
      .map((m) => (Array.isArray(m.files) ? m.files : []).filter((f) => /^image\//.test(f.mime || ""))).find((pics) => pics.length) || [];
    for (const f of theirs) out.add(f.id);
  }
  return [...out].filter((n) => !used.has(n));
}

// What follows the reply when a picture was made from fewer of the pictures
// than were there for it: never left out unsaid (lib/engine.js).
function leftOutLine(count) {
  return `Image generation takes ${EDIT_PICTURES} pictures at once, so I left ${count} out. Tell me which ${EDIT_PICTURES} to use and I'll make it again.`;
}

// What follows the reply when the person asked for a picture this computer
// can't make and has no plan that would: the subscription, or paying ahead
// again after a plan paid ahead, and the one link to it. Where their own LLM
// provider has a picture model, it comes first, as theirs to allow.
function offerText(settings, web, provider = null, editing = false) {
  const plan = settings?.included_ai?.plan;
  const ahead = plan?.name === "ended" && plan.was === "ahead";
  const link = web ? "[closedhand.com/subscribe](https://closedhand.com/subscribe)" : "closedhand.com/subscribe";
  if (provider && editing) return `${provider.name} can change it with ${provider.model}, and would see the pictures. Say so and Closedhand will use ${provider.name} for pictures from now on.`;
  if (provider) {
    return `${provider.name} can make it with ${provider.model}, and would see what the picture shows. Say so and Closedhand will use ${provider.name} for pictures from now on. Or ${ahead ? "pay ahead again in My Account" : `subscribe at ${link}`}, and FLUX.2 Klein makes them in a TEE, so nobody but you can see them.`;
  }
  if (ahead) return "Paying ahead again in My Account lets Closedhand make pictures here too, with FLUX.2 Klein in a TEE, so nobody but you can see them.";
  return `With the Closedhand subscription, Closedhand makes pictures here too, with FLUX.2 Klein in a TEE, so nobody but you can see them: ${link}`;
}

// What a picture just made shows, as the person's picture-reading model or
// the VLM on this computer sees it (lib/model-images.js), or null. A reader
// that takes questions is also asked whether it reads as one natural scene:
// a portrait came back with a coffee cup and a tennis racket that looked cut
// out and laid on top, and a description of what it showed passed it.
const LOOK_FOR = "Say also whether it looks like one natural picture or like things cut out and pasted together: hands really holding what they hold, and light, shadows and sizes that match.";
async function looked(bytes, mime, settings, userId, madeFrom = "") {
  let vision = null;
  try { vision = require("./model-policy").getRole(settings, "vision") || null; } catch { vision = null; }
  const ask = `${madeFrom ? `It was made from this description: ${String(madeFrom).slice(0, 600)}\n` : ""}${LOOK_FOR}`;
  const [m] = await require("./model-images").substituteImages([{ role: "user", content: [{ type: "image", source: { type: "base64", media_type: mime, data: bytes.toString("base64") } }, { type: "text", text: ask }] }], vision, userId);
  const text = String(m?.content?.[0]?.text || "");
  return /could not be read/.test(text) ? null : text.replace(/^\[Description from [^\]]*\]\n/, "").trim() || null;
}

// What the person said lately, for reading what they most likely mean: the
// last few messages of the conversation, latest last.
function askedFrom(conversation, now) {
  const lines = require("./one-chat").filesForModel((conversation || []).slice(-6))
    .filter((m) => m && typeof m.content === "string" && (m.role === "user" || m.role === "assistant"))
    .map((m) => `${m.role === "user" ? "They said" : "Closedhand said"}: ${m.content.slice(0, 400)}`);
  if (now && !lines.some((l) => l.includes(String(now).slice(0, 60)))) lines.push(`They said: ${String(now).slice(0, 400)}`);
  return lines.join("\n");
}

// Whether a picture shows what the person most likely wanted, read as people
// usually mean such words and with the conversation for their taste, and a
// better description when it doesn't: the person's support model, reporting
// { matches, better }. Null when it can't say, and the picture goes as made.
const JUDGE_SYSTEM = "You check a picture Closedhand made against what the person most likely wanted, before they see it. Read their words the way people usually mean them, not in their most literal or extreme sense, and use the conversation for their taste: words about a body ('curvy', 'big chest', 'muscular') mean an attractive figure with that feature, not an exaggerated or heavy one, unless the conversation says otherwise. Someone or something from an earlier picture must look the same: the same face, hair, build and colouring as that picture was made from. It matches when they would be happy with it; small differences don't matter. A picture that looks pieced together does not match, even with everything asked for in it: things that look cut out and laid on top, a hand not really holding what it holds, light, shadows or sizes that don't agree. Then the better description asks for fewer separate things and says how each sits in the scene (held in the right hand, resting on the table, in the same light). Say also whether it is broken, malformed whatever was asked: people merged or doubled, extra or missing limbs or fingers, a distorted face. A broken picture never matches. Report with report_picture.";
const JUDGE_TOOL = {
  name: "report_picture",
  description: "Report whether the picture shows what the person most likely wanted.",
  input_schema: {
    type: "object",
    properties: {
      matches: { type: "boolean" },
      broken: { type: "boolean", description: "Malformed whatever was asked: people merged or doubled, extra or missing limbs or fingers, a distorted face." },
      better_description: { type: "string", description: "When it doesn't match: a description for the picture model that will show what they most likely want, concrete and visual, in one paragraph. Empty when it matches." },
    },
    required: ["matches"],
  },
};
async function judged({ asked, description, seen, userId }, deps = {}) {
  const { client, model } = (deps.internal || require("./llm").getInternalClient)(userId);
  const response = await client.messages.create({
    model, max_tokens: 800, system: JUDGE_SYSTEM, tools: [JUDGE_TOOL], tool_choice: { type: "tool", name: JUDGE_TOOL.name },
    messages: [{ role: "user", content: `What the person said, latest last:\n${asked || "(nothing)"}\n\nThe description the picture was made from:\n${description}\n\nWhat the picture shows, as looked at:\n${seen}` }],
  });
  const got = response?.content?.find((b) => b.type === "tool_use" && b.name === JUDGE_TOOL.name)?.input;
  if (!got || typeof got.matches !== "boolean") return null;
  return { matches: got.matches && got.broken !== true, broken: got.broken === true, better: String(got.better_description || "").trim() || null };
}

// A picture is made once and handed over the moment it is (onMade sends it),
// then looked at and checked against what they most likely meant. It used to
// be made again from a better description when it missed, up to three times,
// and a miss held back and described: on an 8 GB Mac that was five minutes
// for a picture never seen. A miss is now said plainly beside the picture,
// with the better description kept for another go (madeResult), so it is
// never sent as if right (a lookalike on a small-wheeled bicycle went to
// someone who asked for a real person on a penny-farthing, and they asked why
// Closedhand sent what it knew was wrong). make(description) -> { bytes, mime }.
async function madeChecked(make, prompt, { asked, settings, userId, look = looked, judge = judged, onMade = null } = {}) {
  const pic = await make(prompt);
  if (onMade) await onMade(pic);
  const seen = await look(pic.bytes, pic.mime, settings, userId, prompt).catch(() => null);
  if (!seen) return { pic, seen: null, tries: 1, misses: false, description: prompt };
  const verdict = await judge({ asked, description: prompt, seen, userId, settings }).catch(() => null);
  return { pic, seen, tries: 1, misses: !!verdict && !verdict.matches, broken: !!verdict && verdict.broken === true, better: (verdict && verdict.better) || null, description: prompt };
}

// What the LLM is given once a picture is in the chat: what the picture was
// seen to show when it was checked, with nothing to be claimed beyond it.
// Told only that it was sent, it described what it had asked for
// ("retriever face and build, feline ears" for a picture of a plain cat).
// seen, tries and misses come from madeChecked; given none, it looks itself.
async function madeResult(pic, { settings, userId, source, look = looked, ...checked } = {}) {
  const seen = "seen" in checked ? checked.seen : await look(pic.bytes, pic.mime, settings, userId).catch(() => null);
  // Sent as made, a miss is said plainly beside it, and another go uses the
  // better description (madeChecked).
  const again = checked.better ? ` If they want another go, make it from this description: ${String(checked.better).slice(0, 600)}` : "";
  if (checked.broken && seen) return {
    sent: "The picture is in the chat, where the person can see it.",
    checked: `Looked at, it came out malformed. It shows: ${seen}`,
    say: `Reply in one short line: say plainly what came out wrong, and offer another go.${again}`,
  };
  if (checked.misses && seen) return {
    sent: "The picture is in the chat, where the person can see it.",
    checked: `Looked at, it isn't quite what they asked for. It shows: ${seen}`,
    say: `Reply in one short line: say plainly how it differs from what they asked for, and offer another go.${again}`,
  };
  return {
    sent: "The picture is in the chat, where the person can see it.",
    ...(source ? { source } : {}),
    ...(seen
      ? { checked: `Looked at, the picture shows: ${seen}`, say: "Reply in one short line. Claim nothing about the picture beyond what 'checked' says." }
      : { say: "It couldn't be looked at just now. Reply in one short line and don't describe it." }),
  };
}

// POST /internal/images { on }: the dashboard's switch. Turning on returns at
// once; the download goes on in the background, its progress in the status.
function register(app, deps = {}) {
  const verifyToken = deps.verifyToken || require("./web-chat-ws").verifyToken;
  app.post("/internal/images", async (req, res) => {
    if (!verifyToken(req.get("x-closedhand-token"))) return res.status(401).json({ error: "Not allowed" });
    try {
      if (req.body && req.body.on) {
        const can = eligibility();
        if (!can.eligible) return res.status(409).json({ error: can.needs });
        turnOn().catch((e) => console.error("[images] download failed:", e.message));
        return res.json({ ok: true, state: "downloading" });
      }
      await turnOff();
      res.json({ ok: true, state: "off" });
    } catch (e) { res.status(500).json({ error: e.message }); }
  });
  boot().catch((e) => console.error("[images] start:", e.message));
}

module.exports = { EDIT_PICTURES, referencePixels, asReference, leftOutOf, leftOutLine, progressReader, eligibility, boot, turnOn, turnOff, prepare, wait, sendWaiting, generate, picture, madeResult, madeChecked, askedFrom, judged, offerText, sizeFor, pictureSize, ready, unavailable, readStatus, register, present, detectGpu, MIN_MAC_GB, MIN_GPU_GB, TOTAL_BYTES, PARTS, BUILT_IN };
