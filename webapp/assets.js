// Content-stamped scripts and stylesheets.
//
// Every "/name.js" or "/name.css" reference in a served page is rewritten to
// "/name.js?v=<hash of the file's bytes>". A changed file therefore gets a new
// address, so no stored copy, in a browser or anywhere between, can keep
// handing out the old one. A request that carries the current
// hash may be kept for a year; one without a hash must be checked every time.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const publicDir = path.join(__dirname, "public");
const viewsDir = path.join(__dirname, "views");
const hashes = new Map();
const pages = new Map();
function version(urlPath) {
  const file = path.resolve(publicDir, "." + urlPath);
  if (!file.startsWith(publicDir + path.sep)) return null;
  let stat;
  try { stat = fs.statSync(file); } catch { return null; }
  if (!stat.isFile()) return null;
  let entry = hashes.get(file);
  if (!entry || entry.mtime !== stat.mtimeMs || entry.size !== stat.size) {
    entry = { mtime: stat.mtimeMs, size: stat.size, hash: crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex").slice(0, 12) };
    hashes.set(file, entry);
  }
  return entry.hash;
}
function stamp(html) {
  return html.replace(/((?:src|href)=")(\/[^"?#]+\.(?:js|css))"/g, (match, prefix, urlPath) => {
    const v = version(urlPath);
    return v ? prefix + urlPath + "?v=" + v + '"' : match;
  });
}
// A page's module imports ("from './x.js'") carry the hash too, read against
// the page's own folder: the screen viewer (novnc/vnc_lite.html) loads its
// code that way, and a cache had browsers keep the old code four hours.
function stampImports(html, folder) {
  return html.replace(/(\bfrom\s+)(['"])(\.\/[^'"?#]+\.js)\2/g, (match, prefix, quote, rel) => {
    const v = version(folder + rel.slice(2));
    return v ? prefix + quote + rel + "?v=" + v + quote : match;
  });
}
// The screen viewer (novnc/vnc_lite.html) and every file it imports, found by
// following its imports, under one version made from all of their bytes: served
// at /novnc/v/<version>/ (server.js), each kept a year. Stamped one level deep
// (stampImports), the 40-odd files the viewer's own imports load were asked
// for again on every open of the sandbox computer, five waves of them, about
// five seconds through the relay before the screen could connect. modules:
// every file to name up front (modulepreload), so a first open asks at once.
const novncDir = path.join(publicDir, "novnc");
let viewerKept = null;
function viewer() {
  const seen = new Set(), order = [];
  const IMPORT = /(?:\bimport|\bexport)\s*(?:[^'";]*?\bfrom\s*)?(['"])(\.{1,2}\/[^'"?#]+\.js)\1/g;
  (function follow(rel, text) {
    for (const m of text.matchAll(IMPORT)) {
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(rel), m[2]));
      if (seen.has(next) || next.startsWith("..")) continue;
      seen.add(next);
      let body;
      try { body = fs.readFileSync(path.join(novncDir, next), "utf8"); } catch (_) { continue; }
      order.push(next);
      follow(next, body);
    }
  })("vnc_lite.html", fs.readFileSync(path.join(novncDir, "vnc_lite.html"), "utf8"));
  const files = ["vnc_lite.html", ...order];
  const sig = files.map((f) => { const s = fs.statSync(path.join(novncDir, f)); return f + ":" + s.size + ":" + s.mtimeMs; }).join("|");
  if (viewerKept && viewerKept.sig === sig) return viewerKept;
  const hash = crypto.createHash("sha256");
  for (const f of files) hash.update(f + "\0").update(fs.readFileSync(path.join(novncDir, f)));
  viewerKept = { sig, version: hash.digest("hex").slice(0, 12), modules: order };
  return viewerKept;
}
// Where Closedhand runs. Moved to Railway (Go always-on), it lives in the
// person's own Railway account, not on their computer: a sentence that says
// "your computer" carries its Railway wording in data-railway, put in place
// here, and the page is marked data-host="railway" for what its scripts write.
const onRailway = !!process.env.RAILWAY_ENVIRONMENT_ID;
function forHost(html, railway = onRailway) {
  if (!railway) return html;
  return html
    .replace(/(<([a-z][a-z0-9]*)\b[^>]*?)\s+data-railway="([^"]*)"([^>]*>)[^<]*(<\/\2>)/gi, (match, open, tag, wording, rest, close) => open + rest + wording + close)
    .replace(/<html(?=[\s>])/i, '<html data-host="railway"');
}
function page(name) {
  const file = path.join(viewsDir, name);
  const stat = fs.statSync(file);
  let entry = pages.get(file);
  if (!entry || entry.mtime !== stat.mtimeMs) { entry = { mtime: stat.mtimeMs, html: forHost(fs.readFileSync(file, "utf8")) }; pages.set(file, entry); }
  return stamp(entry.html);
}
// Light or dark, as the person picked with the sun and moon at the top
// (settings.appearance): put on every page as it is served, so theme.js sets
// the theme before anything is drawn. "device", or none yet, leaves it to the
// device. Kept here by the server (server.js) at start and on each change,
// with when it was picked (data-theme-at), which the links between here and
// closedhand.com carry so the newer pick wins on both (theme.js).
let appearance = "device", appearanceAt = 0;
function setAppearance(pick, at) {
  appearance = pick === "light" || pick === "dark" ? pick : "device";
  appearanceAt = Number.isFinite(Number(at)) && Number(at) > 0 ? Math.round(Number(at)) : 0;
}
function withAppearance(html) {
  const marks = (appearance === "device" ? "" : ` data-theme-pick="${appearance}"`) + (appearanceAt ? ` data-theme-at="${appearanceAt}"` : "");
  return marks ? html.replace(/<html(?=[\s>])/i, `<html${marks}`) : html;
}
// Which build of a page this is: changes with the page or any script or style
// it loads, whose addresses carry their own hashes. A page already open
// compares its own with the server's and loads the new one (index.html
// freshPage).
function pageVersion(name) { return crypto.createHash("sha256").update(page(name)).digest("hex").slice(0, 12); }
function sendPage(res, name, headers) {
  if (headers) res.set(headers);
  res.type("html").send(withAppearance(page(name)).replace(/<html(?=[\s>])/i, `<html data-page-version="${pageVersion(name)}"`));
}
// setHeaders for express.static: long-lived only when the address carries the current hash.
function cacheHeaders(res, file) {
  const urlPath = "/" + path.relative(publicDir, file).split(path.sep).join("/");
  const v = res.req?.query?.v;
  res.set("Cache-Control", v && v === version(urlPath) ? "public, max-age=31536000, immutable" : "no-cache");
  // A page's interactive piece runs sandboxed with an origin of its own, and a
  // browser fetches fonts for it only when they say any page may use them.
  if (urlPath.startsWith("/fonts/")) res.set("Access-Control-Allow-Origin", "*");
}
module.exports = { version, stamp, stampImports, viewer, forHost, pageVersion, sendPage, cacheHeaders, setAppearance, withAppearance };
