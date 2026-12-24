// lib/documents.js: the everyday jobs on a file the person has, in one call.
//
// Filling in a form, signing a PDF, joining two, changing a line in a Word
// file: each used to be worked out from nothing on the sandbox computer
// (which library, how to put words at a place, how to look at what came out),
// a dozen scripts and many minutes a time, and the method then saved as a
// skill. They are one script that ships with Closedhand
// (lib/documents-sandbox.py, with lib/documents-convert.py for turning one
// kind of file into another), run there on the files themselves. What is made
// is kept under an attachment id, ready for a draft, and shown to the LLM so
// what it says about the file is what the file looks like.

const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { execFile } = require("child_process");

const SCRIPT = ["documents-convert.py", "documents-sandbox.py"].map((f) => fs.readFileSync(path.join(__dirname, f), "utf8")).join("\n\n");
const ROOT = ".closedhand-documents";
const MAX_IN = 20 * 1024 * 1024;
const TYPES = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", bmp: "image/bmp", tiff: "image/tiff", ico: "image/x-icon", avif: "image/avif",
  doc: "application/msword", xls: "application/vnd.ms-excel", ppt: "application/vnd.ms-powerpoint", rtf: "application/rtf", epub: "application/epub+zip",
  odt: "application/vnd.oasis.opendocument.text", ods: "application/vnd.oasis.opendocument.spreadsheet", odp: "application/vnd.oasis.opendocument.presentation",
  html: "text/html", txt: "text/plain", md: "text/markdown", csv: "text/csv",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", aiff: "audio/aiff", ogg: "audio/ogg", opus: "audio/ogg", flac: "audio/flac",
  mp4: "video/mp4", mov: "video/quicktime", m4v: "video/x-m4v", mkv: "video/x-matroska", webm: "video/webm",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
};

const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const extOf = (name) => (String(name || "").match(/\.([a-z0-9]{1,8})$/i) || [, "bin"])[1].toLowerCase();

// What the made file is called: the name asked for, else the file's own, with
// which page or sheet it is when one file became several.
function nameFor(asked, first, made, part = "") {
  const ext = extOf(made);
  const bare = (s) => String(s || "").replace(/[\/\\\0]/g, "").replace(/(?<=[^.])\.(?=[a-z0-9]*[a-z])[a-z0-9]{2,5}$/i, "").trim().slice(0, 100);
  return `${bare(asked) || bare(first) || "Document"}${part ? ` ${bare(part)}` : ""}.${ext}`;
}

function script(args) {
  const packed = Buffer.from(JSON.stringify(args)).toString("base64");
  return `import base64 as _b, json as _j\nARGS = _j.loads(_b.b64decode("${packed}"))\n${SCRIPT}`;
}

// Apple's own files (Pages, Numbers, Keynote). Only Apple draws them exactly,
// and every Mac can: its Quick Look gives a page of web page, with a PDF for
// each page, slide or sheet. LibreOffice, on the sandbox, moves things and
// leaves a Numbers file's charts out. So on a Mac the drawing goes along with
// the file (lib/documents-convert.py, drawn). No app opens for it.
const APPLE = ["pages", "numbers", "key"];

// The PDFs of a Quick Look folder, in the order they are shown: a workbook's
// sheets are tabs, each a page of its own that holds the PDF.
function drawnIn(dir) {
  const seen = new Set(), pdfs = [];
  const walk = (name) => {
    if (seen.has(name)) return;
    seen.add(name);
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) return;
    if (name.endsWith(".pdf")) return void pdfs.push(fs.readFileSync(file));
    if (!name.endsWith(".html")) return;
    // The tabs' own order: the first one shown is named before them.
    for (const [ref] of fs.readFileSync(file, "utf8").matchAll(/\bAttachment\d+\.(?:html|pdf)\b/g)) walk(ref);
  };
  walk("Preview.html");
  return pdfs;
}

async function appleDraws(buffer, ext) {
  if (process.platform !== "darwin") return [];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "closedhand-draw-"));
  try {
    const file = path.join(dir, `file.${ext}`);
    fs.writeFileSync(file, buffer);
    await new Promise((resolve, reject) => execFile("/usr/bin/qlmanage", ["-p", "-o", dir, file], { timeout: 40000 }, (e) => (e ? reject(e) : resolve())));
    return drawnIn(`${file}.qlpreview`);
  } catch (e) { console.log(`[documents] this Mac did not draw a .${ext} file: ${e.message}`); return []; }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

// Runs one job. `load(id)` gives a kept file ({ buffer, fileName }) or null.
// Returns { error } or { files: [{ buffer, name, type }], shown, ...what was found }.
async function run(userId, input, { load, sandbox = require("./sandbox"), draws = appleDraws }) {
  const ids = list(input.files);
  const place = list(input.place).map((p) => ({ ...p }));
  if (!ids.length && !input.make_qr) return { error: "Give files: the attachment_id of each file to work on." };
  const job = crypto.randomBytes(6).toString("hex"), dir = `${ROOT}/${job}`;
  const sent = new Map();
  let total = 0;
  const bring = async (id) => {
    if (sent.has(id)) return sent.get(id);
    const raw = await load(id);
    if (!raw || !raw.buffer) return null;
    total += raw.buffer.length;
    const f = { file: `in${sent.size}.${extOf(raw.fileName)}`, name: raw.fileName, buffer: raw.buffer };
    sent.set(id, f);
    return f;
  };
  const files = [];
  for (const id of ids) {
    const f = await bring(id);
    if (!f) return { error: `There is no file ${id}. Use an attachment_id: list_attachments shows the ones kept, and fetch_attachment gives one for a file in an email or message.` };
    files.push(f);
  }
  for (const p of place) {
    if (!p.attachment_id) continue;
    const f = await bring(p.attachment_id);
    if (!f) return { error: `There is no picture ${p.attachment_id}.` };
    p.file = f.file;
    delete p.attachment_id;
  }
  if (total > MAX_IN) return { error: "These files are too large to work on together (20 MB in all)." };

  await sandbox.ensureSandbox(userId);
  try {
    for (const f of sent.values()) {
      const put = await sandbox.sandboxFileWrite(userId, `${dir}/${f.file}`, f.buffer.toString("base64"), "base64");
      if (put && put.error) return { error: `The file did not reach the sandbox computer: ${put.error}` };
      const pages = APPLE.includes(extOf(f.file)) ? await draws(f.buffer, extOf(f.file)) : [];
      for (const [n, pdf] of pages.entries()) {
        const sent = await sandbox.sandboxFileWrite(userId, `${dir}/${f.file}.drawn/${String(n).padStart(4, "0")}.pdf`, pdf.toString("base64"), "base64");
        if (sent && sent.error) return { error: `The file did not reach the sandbox computer: ${sent.error}` };
      }
    }
    const args = { folder: dir, files: files.map((f) => f.file), place };
    for (const k of ["fill", "pages", "rotate", "replace", "cells", "to", "read_codes", "make_qr"]) if (input[k] !== undefined && input[k] !== null && input[k] !== "") args[k] = input[k];
    const ran = await sandbox.sandboxExec(userId, "python", `import os\nos.makedirs(${JSON.stringify(dir)}, exist_ok=True)\n${script(args)}`, 120000);
    const told = await sandbox.sandboxFileDownload(userId, `${dir}/result.json`).catch(() => null);
    if (!told || !told.content) return { error: `The sandbox computer did not finish this: ${String((ran && (ran.stderr || ran.error)) || "it ran out of time").slice(-300)}` };
    const out = JSON.parse(Buffer.from(told.content, "base64").toString("utf8"));
    if (!out.ok) {
      if (out.trace) console.error(`[documents] ${out.trace}`);
      return { error: out.error };
    }
    // Said by the file's own name, never the one it had on the sandbox.
    const own = (s) => files.reduce((t, f) => t.split(f.file).join(f.name), String(s));
    const made = out.made || [];
    const collect = async (name) => {
      const got = await sandbox.sandboxFileDownload(userId, `${dir}/${name}`);
      if (!got || !got.content) throw new Error((got && got.error) || `${name} did not come back`);
      return Buffer.from(got.content, "base64");
    };
    const result = { files: [], ...(out.about ? { about: out.about } : {}), ...(out.pages ? { pages: out.pages } : {}), ...(out.codes ? { codes: out.codes.map((c) => (c.file ? { ...c, file: own(c.file) } : c)) } : {}),
      ...(out.notes && out.notes.length ? { notes: out.notes.map(own) } : {}), ...(out.note ? { note: out.note } : {}) };
    // One file for each given, or one made of them all.
    const each = made.some((m) => m.of > 0);
    for (const m of made) {
      const first = input.make_qr ? "QR code" : files.length > 1 && !each ? "Combined" : files[m.of || 0].name;
      const part = [input.name && each ? String(m.of + 1) : "", m.part || ""].filter(Boolean).join(" ");
      result.files.push({ buffer: await collect(m.file), name: nameFor(input.name, first, m.file, part), type: TYPES[extOf(m.file)] || "application/octet-stream" });
    }
    if (out.shown) result.shown = { buffer: await collect(out.shown), type: TYPES[extOf(out.shown)] };
    return result;
  } finally {
    await sandbox.sandboxFileDelete(userId, dir).catch((e) => console.log(`[documents] clearing job ${job} failed: ${e.message}`));
  }
}

module.exports = { run, nameFor, script, drawnIn };
