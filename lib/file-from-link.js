// lib/file-from-link.js: the file behind a link, for send_file.
//
// A connected service that makes something (a video, a recording, a PDF)
// often gives back a link to it rather than the file. send_file fetches it
// here so the person gets the file itself in their chat, kept with the
// conversation like any file Closedhand sends. Only a public address is
// fetched, every redirect checked (lib/ssrf.js); a web page is not a file;
// and nothing larger than a chat app takes is read past that size.

const MAX_FILE = 50 * 1024 * 1024;

const EXT = { "video/mp4": "mp4", "video/webm": "webm", "video/quicktime": "mov", "audio/mpeg": "mp3", "audio/wav": "wav", "audio/x-wav": "wav", "audio/mp4": "m4a", "audio/ogg": "ogg", "audio/flac": "flac", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif", "application/pdf": "pdf", "application/zip": "zip", "text/csv": "csv", "application/json": "json" };
for (const [ext, type] of [["docx", "wordprocessingml.document"], ["xlsx", "spreadsheetml.sheet"], ["pptx", "presentationml.presentation"]]) EXT[`application/vnd.openxmlformats-officedocument.${type}`] = ext;
const BY_EXT = Object.fromEntries(Object.entries(EXT).map(([type, ext]) => [ext, type]));

// The name the server gives the file, else the last part of its address
// when that looks like a file name, else one from its kind.
function nameOf(res, url, mimeType) {
  const said = String(res.headers?.get?.("content-disposition") || "");
  const star = /filename\*=(?:UTF-8'')?([^;]+)/i.exec(said), plain = /filename="?([^";]+)"?/i.exec(said);
  let name = star ? decodeURIComponent(star[1].trim()) : plain ? plain[1].trim() : "";
  if (!name) { try { name = decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch { name = ""; } }
  name = name.replace(/[\/\\\0]/g, "").slice(0, 120);
  if (!/\.[a-z0-9]{2,5}$/i.test(name)) name = `file.${EXT[mimeType] || "bin"}`;
  return name;
}

// The address that gives the file itself, where a link someone shared opens
// the drive's own page for it. Null for any other link. A file not shared with
// everyone still answers with a page, and is then read as a page is.
function sharedFile(url) {
  let u;
  try { u = new URL(String(url)); } catch { return null; }
  if (u.protocol !== "https:") return null;
  const host = u.hostname.replace(/^www\./, ""), with_ = (k, v) => { u.searchParams.set(k, v); return u.href; };
  if (host === "1drv.ms" || (/(^|\.)sharepoint\.com$|^onedrive\.live\.com$/.test(host) && /^\/:[a-z]:\//.test(u.pathname))) return with_("download", "1");
  if (host === "dropbox.com" && /^\/(s|scl\/fi)\//.test(u.pathname)) return with_("dl", "1");
  const doc = host === "docs.google.com" && /^\/(document|spreadsheets|presentation)\/(?:u\/\d+\/)?d\/([\w-]{20,})/.exec(u.pathname);
  if (doc) return `https://docs.google.com/${doc[1]}/d/${doc[2]}/export?format=${{ document: "docx", spreadsheets: "xlsx", presentation: "pptx" }[doc[1]]}`;
  const held = require("./drive-file").fromLink(u.href);
  return held ? `https://drive.google.com/uc?export=download&id=${held.id}` : null;
}

// Where a drive's own page asks for a sign-in, or its download does, though the
// file is shared with anyone who has the link: the file, had from whichever of
// these addresses is that link. Null when none is, or it does want a sign-in.
async function sharedInstead(urls, opts) {
  const url = urls.find((u) => u && sharedFile(u));
  if (!url) return null;
  try { return await fetchFile(url, opts); } catch (e) { console.log(`[shared file] not had without a sign-in: ${e.message}`); return null; }
}

// Said beside a page that is only a drive's page round one shared file.
const SHARED_PAGE = "This page is one shared file. To read, convert or send it, web_fetch this link: that gives the file itself with an attachment_id, usually with no sign-in. Stay on the page only to change the file there.";

// Said with a script's result when it went to a shared file's link itself. A
// job once spent its steps on scripts round a drive's sign-in page, while
// web_fetch had the file in seconds.
const SHARED_IN_CODE = "This script went to a link to one shared file. web_fetch that link as it was sent: it gives the file itself with an attachment_id, usually with no sign-in. If web_fetch can't, the file is neither in an account they have connected nor shared with everyone who has the link: say so and ask for the file itself. Never fill in a sign-in page for it.";
const scriptOnShared = (code) => /\bcurl\b|\bwget\b|fetch\s*\(|requests\.|urlopen|urlretrieve|axios|httpx/i.test(String(code || "")) && (String(code || "").match(/https:\/\/[^\s"'`\\)<>]+/gi) || []).some((u) => sharedFile(u)) ? SHARED_IN_CODE : null;

async function fetchFile(url, { fetch: get = fetch, maxBytes = MAX_FILE, waits = [2000, 6000] } = {}) {
  // A Google file in an account of theirs that is connected (lib/drive-file.js):
  // had through it, shared with anyone else or not.
  const own = await require("./drive-file").theirs(url, "edit", maxBytes);
  if (own) return own;
  const { jar } = require("./redirect-cookies"), cookies = jar();
  // The cookies set on the way go with it (lib/redirect-cookies.js), and it
  // says what it is: OneDrive turns away a request that doesn't.
  const carrying = async (at, opts) => {
    const cookie = cookies.for(at);
    const res = await get(at, { ...opts, headers: { "User-Agent": "ClosedHand-Bot/1.0", ...opts.headers, ...(cookie ? { Cookie: cookie } : {}) } });
    cookies.take(res.headers?.getSetCookie?.(), at);
    return res;
  };
  const ask = () => require("./ssrf").fetchPublic(sharedFile(url) || url, { fetch: carrying, timeoutMs: 120000, checkNames: get === globalThis.fetch });
  let res = await ask();
  // Busy for a moment, as OneDrive now and then is, is not refused.
  for (const wait of waits) {
    if (![429, 502, 503, 504].includes(res.status)) break;
    await res.body?.cancel?.().catch(() => {});
    await new Promise((go) => setTimeout(go, wait));
    res = await ask();
  }
  if (!res.ok) throw new Error(`the link answered HTTP ${res.status}`);
  let mimeType = String(res.headers?.get?.("content-type") || "").split(";")[0].trim().toLowerCase();
  if (mimeType === "text/html" || mimeType === "application/xhtml+xml") throw new Error("that link is a web page, not a file");
  const length = Number(res.headers?.get?.("content-length") || 0);
  if (length > maxBytes) throw new Error(`the file is ${Math.round(length / 1048576)} MB, more than a chat can take`);
  const parts = [];
  let size = 0;
  if (res.body?.getReader) {
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > maxBytes) { await reader.cancel().catch(() => {}); throw new Error("the file is more than a chat can take"); }
      parts.push(Buffer.from(value));
    }
  } else {
    const whole = Buffer.from(await res.arrayBuffer());
    if (whole.length > maxBytes) throw new Error("the file is more than a chat can take");
    parts.push(whole);
  }
  const buffer = Buffer.concat(parts);
  if (!buffer.length) throw new Error("the link gave back nothing");
  // By the address it ended at: a share link's own says nothing of the file.
  const name = nameOf(res, res.url || url, mimeType);
  if (!mimeType || mimeType === "application/octet-stream" || mimeType === "binary/octet-stream") mimeType = BY_EXT[name.split(".").pop().toLowerCase()] || "application/octet-stream";
  return { buffer, mimeType, name };
}

// What a link's bytes say when they are a file rather than a page, for
// web_fetch: a document's text, or a picture to look at. Null for a page, a
// feed or data, which are read as they are.
const DOCUMENTS = new Set(["pdf", "docx", "doc", "xlsx", "xls", "ods", "pptx", "ppt", "odt", "odp", "epub", "rtf", "pages", "numbers", "key", "msg", "zip"]);
const PICTURE_BYTES = 4 * 1024 * 1024;
async function readLinked(buffer, url) {
  if (!Buffer.isBuffer(buffer) || !buffer.length) return null;
  const reader = require("./file-reader");
  let name = "";
  try { name = decodeURIComponent(new URL(url).pathname.split("/").pop() || ""); } catch { /* an address with no name in it */ }
  const kind = reader.kindOf(buffer, name);
  if (kind === "image") {
    const is = [["image/png", "\x89PNG"], ["image/jpeg", "\xff\xd8\xff"], ["image/gif", "GIF8"], ["image/webp", "RIFF"]].find(([, head]) => buffer.toString("latin1", 0, head.length) === head);
    if (is && buffer.length <= PICTURE_BYTES) return { name, picture: { mediaType: is[0], base64: buffer.toString("base64") } };
  }
  if (kind !== "image" && !DOCUMENTS.has(kind)) return null;
  const read = await reader.readFile(buffer, name);
  return { name: name || "file", text: read.text || "", note: read.note || null };
}

module.exports = { fetchFile, readLinked, sharedFile, MAX_FILE, sharedInstead, SHARED_PAGE, scriptOnShared };
