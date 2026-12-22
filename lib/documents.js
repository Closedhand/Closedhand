// lib/documents.js: the everyday jobs on a file the person has, in one call.
//
// Filling in a form, signing a PDF, joining two, changing a line in a Word
// file: each used to be worked out from nothing on the sandbox computer
// (which library, how to put words at a place, how to look at what came out),
// a dozen scripts and many minutes a time, and the method then saved as a
// skill. They are one script that ships with Closedhand
// (lib/documents-sandbox.py), run there on the files themselves. What is made
// is kept under an attachment id, ready for a draft, and shown to the LLM so
// what it says about the file is what the file looks like.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const SCRIPT = fs.readFileSync(path.join(__dirname, "documents-sandbox.py"), "utf8");
const ROOT = ".closedhand-documents";
const MAX_IN = 20 * 1024 * 1024;
const TYPES = {
  pdf: "application/pdf", png: "image/png", jpg: "image/jpeg",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xlsm: "application/vnd.ms-excel.sheet.macroEnabled.12",
};

const list = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const extOf = (name) => (String(name || "").match(/\.([a-z0-9]{1,8})$/i) || [, "bin"])[1].toLowerCase();

// What the made file is called: the name asked for, else the first file's own.
function nameFor(asked, first, made, count, index) {
  const ext = extOf(made);
  const bare = (s) => String(s || "").replace(/[\/\\\0]/g, "").replace(/\.(pdf|docx|xlsx|xlsm|pptx|png|jpe?g|webp|gif|html?|txt|md|csv)$/i, "").trim().slice(0, 100);
  return `${bare(asked) || bare(first) || "Document"}${count > 1 ? ` page ${index + 1}` : ""}.${ext}`;
}

function script(args) {
  const packed = Buffer.from(JSON.stringify(args)).toString("base64");
  return `import base64 as _b, json as _j\nARGS = _j.loads(_b.b64decode("${packed}"))\n${SCRIPT}`;
}

// Runs one job. `load(id)` gives a kept file ({ buffer, fileName }) or null.
// Returns { error } or { files: [{ buffer, name, type }], shown, ...what was found }.
async function run(userId, input, { load, sandbox = require("./sandbox") }) {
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
    for (const [i, name] of made.entries()) result.files.push({ buffer: await collect(name), name: nameFor(input.name, input.make_qr ? "QR code" : files.length > 1 ? "Combined" : files[0].name, name, made.length, i), type: TYPES[extOf(name)] || "application/octet-stream" });
    if (out.shown) result.shown = { buffer: await collect(out.shown), type: TYPES[extOf(out.shown)] };
    return result;
  } finally {
    await sandbox.sandboxFileDelete(userId, dir).catch((e) => console.log(`[documents] clearing job ${job} failed: ${e.message}`));
  }
}

module.exports = { run, nameFor, script };
