// lib/drive-file.js: one Google Drive file, from whichever connected Google
// account holds it.
//
// A file's id says nothing of whose it is, and Google answers "not found" to
// every account that can't open it. Asked only of the main account, a deck
// found a moment before in the person's work Drive could not be sent, and the
// job went to a browser and asked them to sign in to an account already
// connected (2026-12-28). So a file is looked for in the account named, then
// in the others; a link to it opens the same way; and an id copied a letter
// out is read as the one that was listed.

const ctx = require("./context");
const google = require("./services/google");
const dl = require("./download-file");

const FILES = "https://www.googleapis.com/drive/v3/files/";
const FIELDS = "id,name,mimeType,size,webViewLink,iconLink";
// More than this is not held in memory to go into a chat: the link goes instead.
const MAX_SEND = 100 * 1024 * 1024;

// What was listed lately, for each person: id -> name.
const KEPT = 400, listed = new Map();
function noteListed(files, userId = ctx.activeUserId) {
  if (!userId) return;
  const mine = listed.get(userId) || new Map();
  for (const f of files || []) if (f?.id) { mine.delete(f.id); mine.set(f.id, f.name || ""); }
  while (mine.size > KEPT) mine.delete(mine.keys().next().value);
  listed.set(userId, mine);
}

// How many letters two ids differ by, given up on past `most`.
function lettersOut(a, b, most = 2) {
  if (Math.abs(a.length - b.length) > most) return most + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (Math.min(...next) > most) return most + 1;
    row = next;
  }
  return row[b.length];
}
// The listed id this one was meant to be. Ids are long and random, so one
// this close is the same file; two as close as each other settle nothing.
function meant(id, userId = ctx.activeUserId) {
  if (id.length < 20) return null;
  const near = [...(listed.get(userId)?.keys() || [])].filter((k) => k !== id && lettersOut(id, k) <= 2);
  return near.length === 1 ? near[0] : null;
}

// The file a Google link is to: { id }. Null for a folder or any other link.
function fromLink(link) {
  let u;
  try { u = new URL(String(link)); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const id = (s) => (/^[\w-]{20,}$/.test(s || "") ? s : null);
  if (u.hostname === "docs.google.com") {
    const d = /^\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(u.pathname);
    return d ? { id: d[2] } : null;
  }
  if (u.hostname === "drive.google.com") {
    const held = id((/^\/file\/(?:u\/\d+\/)?d\/([\w-]+)/.exec(u.pathname) || [])[1]) || (/^\/(uc|open)$/.test(u.pathname) && id(u.searchParams.get("id")));
    return held ? { id: held } : null;
  }
  if (u.hostname === "drive.usercontent.google.com") { const held = id(u.searchParams.get("id")); return held ? { id: held } : null; }
  return null;
}

// Not there, or not theirs: worth asking the next account.
const notHere = (e) => /Google API (404|403)\b/.test(e?.message || "");

// The file by its id or a link to it: { id, meta, key }, key being the account
// that opened it. `account` is asked first when it is named.
async function find(given, account = null) {
  let id = fromLink(given)?.id || String(given || "").trim();
  if (!/^[\w-]{5,}$/.test(id)) throw new Error("That is not a Drive file id. Use the id from drive_search or drive_list_recent");
  const all = google.listGoogleAccounts(ctx.activeUserStore);
  const first = google.resolveGoogleAccount(ctx.activeUserStore, account);
  const ready = all.filter((a) => !a.needsSignIn).map((a) => a.serviceKey);
  const keys = [...new Set([first, ...ready])];
  let other = null;
  const look = async (one) => {
    for (const key of keys) {
      try { return { id: one, key, meta: await google.googleApiRequest("GET", `${FILES}${encodeURIComponent(one)}?fields=${FIELDS}`, null, null, key) }; }
      catch (e) { if (!notHere(e)) other = other || e; }
    }
    return null;
  };
  let got = await look(id);
  if (!got && meant(id)) got = await look(meant(id));
  if (got) return got;
  if (other) throw other;
  const out = all.filter((a) => a.needsSignIn).map((a) => a.email).filter(Boolean);
  throw new Error("No connected Google account has a file with that id. Find it again with drive_search and copy its id exactly"
    + (out.length ? `. Not looked in, as they need signing in again: ${out.join(", ")}` : ""));
}

// What a Google Doc, Sheet or Slides file is taken out of Drive as.
const NATIVE = "application/vnd.google-apps.";
const OFFICE = "application/vnd.openxmlformats-officedocument.";
const AS = {
  text: { document: ["text/plain", "txt"], spreadsheet: ["text/csv", "csv"], presentation: ["text/plain", "txt"] },
  show: { document: ["application/pdf", "pdf"], spreadsheet: [OFFICE + "spreadsheetml.sheet", "xlsx"], presentation: ["application/pdf", "pdf"] },
  edit: { document: [OFFICE + "wordprocessingml.document", "docx"], spreadsheet: [OFFICE + "spreadsheetml.sheet", "xlsx"], presentation: [OFFICE + "presentationml.presentation", "pptx"] },
};

// Its bytes on disk, any size, passed to `use` and then removed:
// use({ path, name, mime, size }).
async function withFile(found, as, use) {
  const { id, meta, key } = found, mime = meta.mimeType || "";
  if (mime === NATIVE + "folder") throw new Error(`"${meta.name}" is a folder, not a file. Use drive_search with folder_id to list its contents`);
  const kind = mime.startsWith(NATIVE) ? mime.slice(NATIVE.length) : null, out = kind && AS[as][kind];
  if (kind && !out) throw new Error(`"${meta.name}" is a Google ${kind}, which can't be taken out of Drive. Its link: ${meta.webViewLink}`);
  const name = out ? `${meta.name.replace(/\.(docx?|xlsx?|pptx?|pdf)$/i, "")}.${out[1]}` : meta.name;
  const dest = dl.tempPath(name);
  try {
    const { size } = await google.googleDownload(FILES + encodeURIComponent(id) + (out ? `/export?mimeType=${encodeURIComponent(out[0])}` : "?alt=media"), dest, null, key);
    return await use({ path: dest, name, mime: out ? out[0] : mime, size });
  } finally { dl.removeTemp(dest); }
}

// Its bytes in memory, to send or attach: { buffer, name, mimeType }.
async function bytes(found, as = "show", most = MAX_SEND) {
  const tooBig = (n) => new Error(`"${found.meta.name}" is ${Math.round(n / 1048576)} MB, more than a chat can take. Give them its link: ${found.meta.webViewLink}`);
  if (Number(found.meta.size || 0) > most) throw tooBig(Number(found.meta.size));
  return withFile(found, as, async ({ path, name, mime, size }) => {
    if (size > most) throw tooBig(size);
    return { buffer: await require("fs").promises.readFile(path), name, mimeType: mime };
  });
}

// The file a link is to, through their own connected accounts, where one of
// them can open it. Null when it is no Google file, or not one of theirs.
async function theirs(link, as = "edit", most = MAX_SEND) {
  if (!fromLink(link) || !google.listGoogleAccounts(ctx.activeUserStore).some((a) => !a.needsSignIn)) return null;
  let found;
  try { found = await find(link); } catch { return null; }
  return { ...await bytes(found, as, most), theirs: true };
}

module.exports = { find, withFile, bytes, theirs, fromLink, noteListed, meant, lettersOut, MAX_SEND };
