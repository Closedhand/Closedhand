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
const languages = require("./languages");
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
// The languages the app is in besides English, each with its words for the
// pages themselves, for what scripts put on them (public/translate.js), and
// for the dashboard's and the chat's own scripts, which setup and sign-in,
// often opened over a slow connection, do without.
const SPOKEN = { ja: { page: require("./words-ja"), script: require("./public/words-ja"), app: require("./public/words-app-ja") } };
const BEFORE = new Set(["setup.html", "login.html", "setup-code.html", "claimed.html", "sign-in-here.html"]);
function speak(html, lang, name = "") {
  const words = SPOKEN[lang];
  if (!words) return html;
  const lists = BEFORE.has(name) ? ["words"] : ["words", "words-app"];
  try { html = languages.translate(html, { ...words.app, ...words.script, ...words.page }, require("./public/translate")); }
  // What someone wrote can break a page's tags; the page then stays in English.
  catch (err) { if (name) throw err; console.warn("[languages] a page stayed in English:", err.message); return html; }
  return html.replace(/<html(\s+lang="en")?(?=[\s>])/, `<html lang="${lang}"`)
    // Last, so its fonts win over the page's own.
    .replace("</head>", `<link rel="stylesheet" href="/lang.css">\n</head>`)
    .replace("<head>", `<head>\n${lists.map((l) => `<script src="/${l}-${lang}.js"></script>`).join("")}<script src="/translate.js"></script>`);
}
// The way to the other language, where the page has a place for it, keeping
// what else its address asks for.
function offerLanguages(html, req, lang) {
  return html.replace(/(<span class="languages">)(<\/span>)/, (whole, open, close) => open + Object.entries(languages.NAMES).filter(([l]) => l !== lang).map(([l, shown]) => {
    const query = new URLSearchParams(Object.entries(req?.query || {}).filter(([, v]) => typeof v === "string"));
    query.set("lang", l);
    return `<a href="?${query.toString().replace(/&/g, "&amp;")}" hreflang="${l}" lang="${l}" translate="no">${shown}</a>`;
  }).join("") + close);
}
function page(name, lang = "en") {
  const file = path.join(viewsDir, name);
  const stat = fs.statSync(file);
  let entry = pages.get(file);
  if (!entry || entry.mtime !== stat.mtimeMs) { entry = { mtime: stat.mtimeMs, html: { en: forHost(fs.readFileSync(file, "utf8")) } }; pages.set(file, entry); }
  entry.html[lang] ??= speak(entry.html.en, lang, name);
  return stamp(entry.html[lang]);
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
function pageVersion(name) { return crypto.createHash("sha256").update(Object.keys(languages.NAMES).map((lang) => page(name, lang)).join("")).digest("hex").slice(0, 12); }
// The page as the person asking for it reads it.
function pageFor(res, name) {
  const lang = languages.of(res.req, res);
  return offerLanguages(withAppearance(page(name, lang)), res.req, lang);
}
// The same for a page the server writes itself (a page, a project, a draft).
function written(res, html) { return withAppearance(stamp(speak(html, languages.of(res.req, res)))); }
function sendPage(res, name, headers) {
  if (headers) res.set(headers);
  res.type("html").send(pageFor(res, name).replace(/<html(?=[\s>])/i, `<html data-page-version="${pageVersion(name)}"`));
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
module.exports = { pageFor, written, version, stamp, stampImports, viewer, forHost, pageVersion, sendPage, cacheHeaders, setAppearance, withAppearance };
