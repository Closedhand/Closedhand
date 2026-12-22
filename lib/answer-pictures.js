// lib/answer-pictures.js: an answer's drawing, as a picture for a chat app.
//
// The web chat draws what an answer looked up (lib/visuals.js: the weather, a
// route, places, the day) and lays a table out as one. WhatsApp and Telegram
// can show neither, and got the words alone. Here the same drawings are made
// as one picture, sent with the answer as its caption.
//
// There is no browser here to draw them with, and no fonts on a server, so
// each is laid out as an SVG with its text already turned into outlines, in
// the app's own font, and sharp makes the picture: the same on every
// computer. The drawings, colours and sizes are the web chat's
// (webapp/views/index.html VISUALS, webapp/public/interface.css light);
// scripts/test-answer-pictures.js keeps the icons and line colours the same.
// Whatever can't be drawn well (a script these fonts don't have, a table too
// big to read on a phone) is null, and the answer goes in words as before.

const fs = require("fs");
const path = require("path");

const FG = "#1A1817", BG = "#EFE6D6", RAISED = "#F7F1E7", QUIET = "#57534C", FAINT = "#C2BAAC", OK = "#437032", DANGER = "#B3133D";
const PAD = 26, SHARPNESS = 1080;

const GLYPHS = {
  walking: '<circle cx="13" cy="4.5" r="1.6"/><path d="m9 21 2.5-6.5L14 16v5"/><path d="m8 11 3-3.5 3 1.5 2 3"/><path d="M11 7.5 10 14"/>',
  bus: '<rect x="5" y="3.5" width="14" height="14" rx="2.5"/><path d="M5 11h14M8 17.5V20M16 17.5V20"/><circle cx="8.5" cy="14.5" r=".6"/><circle cx="15.5" cy="14.5" r=".6"/>',
  tube: '<circle cx="12" cy="12" r="7"/><path d="M3.5 12h17"/>',
  train: '<rect x="6" y="3.5" width="12" height="14" rx="3"/><path d="M6 11h12M9 21l1.5-3.5M15 21l-1.5-3.5"/><circle cx="9.5" cy="14.5" r=".6"/><circle cx="14.5" cy="14.5" r=".6"/>',
  driving: '<path d="M4 15.5 5.8 10a2 2 0 0 1 1.9-1.4h8.6a2 2 0 0 1 1.9 1.4L20 15.5v3H4z"/><circle cx="7.5" cy="15.5" r="1"/><circle cx="16.5" cy="15.5" r="1"/>',
  bicycling: '<circle cx="6" cy="16" r="3.5"/><circle cx="18" cy="16" r="3.5"/><path d="M6 16 9.5 9h5L18 16M12 16 9.5 9M14.5 9 13 6h-2"/>',
  plane: '<path d="M10.5 20.5 12 15l-6 1.5L4.5 15 12 10.5V5a1.5 1.5 0 0 1 3 0v5.5l5.5 4.5-1.5 1.5-4-1.5-.5 5.5z"/>',
  pin: '<path d="M12 21s6.5-5.6 6.5-11a6.5 6.5 0 0 0-13 0C5.5 15.4 12 21 12 21z"/><circle cx="12" cy="10" r="2.2"/>',
  bed: '<path d="M3.5 18.5v-11M3.5 14.5h17v4M20.5 14.5V12a2.5 2.5 0 0 0-2.5-2.5h-7v5"/><circle cx="7.5" cy="11.5" r="1.6"/>',
  food: '<path d="M7 3.5v7.5M5 3.5v4a2 2 0 0 0 4 0v-4M7 11v9.5M16.5 20.5v-17c-2 1-3 3.5-3 6.5v4h3"/>',
  ticket: '<path d="M4 7.5h16v3a1.5 1.5 0 0 0 0 3v3H4v-3a1.5 1.5 0 0 0 0-3z"/><path d="M14 7.5v9" stroke-dasharray="1.5 1.8"/>',
  check: '<path d="m5.5 12.5 4 4 9-9"/>',
  star: '<path d="m12 4 2.4 5 5.4.6-4 3.7 1.1 5.4L12 16l-4.9 2.7 1.1-5.4-4-3.7 5.4-.6z"/>',
  air: '<path d="M3.5 9h11a2.5 2.5 0 1 0-2.5-2.5M3.5 13h15a2.5 2.5 0 1 1-2.5 2.5M3.5 17h7"/>'
};
// A London line's own colour, as everyone there knows it.
const LINES = { bakerloo: '#B36305', central: '#E32017', circle: '#FFD300', district: '#00782A', elizabeth: '#6950A1', hammersmithcity: '#F3A9BB',
  jubilee: '#A0A5A9', metropolitan: '#9B0056', northern: FG, piccadilly: '#003688', victoria: '#0098D4', waterloocity: '#95CDBA', dlr: '#00A4A7',
  londonoverground: '#EE7C0E', overground: '#EE7C0E', liberty: '#5D6061', lioness: '#FAA61A', mildmay: '#0077AD', suffragette: '#5BBD72', weaver: '#823A62',
  windrush: '#ED1B00', tram: '#84B817', londontrams: '#84B817' };
const CLOUD = "M7 18h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 10.5 3.8 3.8 0 0 0 7 18z";
const RAIN_CLOUD = "M7 14h10a4 4 0 0 0 .5-8A6 6 0 0 0 6 6.5 3.8 3.8 0 0 0 7 14z";
const SKY = {
  clear: (day) => day ? '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4 7 17M17 7l1.4-1.4"/>'
    : '<path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z"/><path d="M17.5 3v2.5M16.25 4.25h2.5"/><path d="M21.25 8.25v2M20.25 9.25h2"/>',
  cloud: () => `<path opacity="0.5" transform="translate(10.6 -1.6) scale(0.56)" d="${CLOUD}"/><path transform="translate(-1.4 2.2)" d="${CLOUD}"/>`,
  fog: () => '<path d="M4 9h16M6 13h12M4 17h16"/>',
  rain: () => `<path d="${RAIN_CLOUD}"/><path d="M9 16.5v2.5M13 17.5v2.5M17 16.5v2.5"/>`,
  snow: () => `<path d="${RAIN_CLOUD}"/><circle cx="9" cy="18" r=".8"/><circle cx="13" cy="19" r=".8"/><circle cx="17" cy="18" r=".8"/>`,
  storm: () => `<path d="${RAIN_CLOUD}"/><path d="M12.5 15 10.5 19h3l-2 3.5"/>`,
};
const mode = (m) => {
  m = String(m || "").toLowerCase();
  return /walk|foot/.test(m) ? "walking" : /bus|coach|tram/.test(m) ? "bus" : /tube|subway|metro|dlr|underground/.test(m) ? "tube"
    : /rail|train|overground|elizabeth|heavy/.test(m) ? "train" : /driv|car|taxi/.test(m) ? "driving" : /cycl|bike|bicycl/.test(m) ? "bicycling" : /flight|plane|air/.test(m) ? "plane" : "pin";
};
const lineColour = (name) => LINES[String(name || "").toLowerCase().replace(/&/g, "").replace(/\b(line|lines)\b/g, "").replace(/[^a-z]/g, "")] || null;
const lineName = (name) => (lineColour(name) && !/line|dlr|overground|tram/i.test(name) ? `${name} line` : name);

// --- Text, as outlines ------------------------------------------------------

class CantDraw extends Error {}
let _fonts = null;
// The app's font, then a wide one (Greek, Cyrillic, signs), then Japanese,
// Chinese and Korean, opened only when some text needs it (16 MB).
function fonts() {
  if (_fonts) return _fonts;
  // pdfkit's own font reader, the one that sets the text of a page's PDF.
  const fontkit = require(require.resolve("fontkit", { paths: [path.dirname(require.resolve("pdfkit"))] }));
  const app = path.join(__dirname, "..", "webapp");
  const lazy = (file) => { let font; return () => (font === undefined ? (font = fs.existsSync(file) ? fontkit.openSync(file) : null) : font); };
  _fonts = ["public/fonts/dm-sans-latin.woff2", "public/fonts/dm-sans-latin-ext.woff2", "fonts/DejaVuSans.ttf", "fonts/NotoSansCJKjp-Regular.otf"].map((f) => lazy(path.join(app, f)));
  return _fonts;
}
// Emoji and the marks that join them: a picture's words read without them.
const EMOJI = /[\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{1F3FB}-\u{1F3FF}\u{FE0E}\u{FE0F}\u{200B}-\u{200F}\u{20E3}\u{2060}]/gu;
// Written right to left, or with letters that join or stack as they are set.
const SHAPED = /[\u0590-\u08FF\u0900-\u0DFF\u0E00-\u0EFF\u0F00-\u109F\u1780-\u17FF\uFB1D-\uFDFF\uFE70-\uFEFC]/;
const tidy = (s) => String(s == null ? "" : s).replace(/[©®™]/g, "").replace(EMOJI, "").replace(/\s+/g, " ").trim();

// A piece of text as { width, svg(x, y) }, its baseline at y. Semibold is the
// regular outline drawn a little thicker.
const _set = new Map();
function set(str, size, bold) {
  const key = `${size}|${bold ? 1 : 0}|${str}`;
  if (_set.has(key)) return _set.get(key);
  if (SHAPED.test(str)) throw new CantDraw("a script these fonts can't set");
  const runs = [];
  for (const ch of str) {
    const at = fonts().findIndex((f) => { const font = f(); return font && font.hasGlyphForCodePoint(ch.codePointAt(0)); });
    if (at < 0) throw new CantDraw(`no letter for U+${ch.codePointAt(0).toString(16)}`);
    const last = runs[runs.length - 1];
    if (last && last.at === at) last.text += ch; else runs.push({ at, text: ch });
  }
  let width = 0;
  const parts = [];
  for (const run of runs) {
    const font = fonts()[run.at](), scale = size / font.unitsPerEm, laid = font.layout(run.text);
    let x = 0;
    laid.glyphs.forEach((g, i) => {
      const p = laid.positions[i], d = g.path.toSVG();
      if (d) parts.push(`<path transform="translate(${(width + (x + p.xOffset) * scale).toFixed(2)} 0) scale(${scale.toFixed(5)} ${(-scale).toFixed(5)})" d="${d}"${bold ? ` stroke="currentColor" stroke-width="${(font.unitsPerEm * 0.036).toFixed(0)}"` : ""}/>`);
      x += p.xAdvance + (bold ? font.unitsPerEm * 0.014 : 0);
    });
    width += x * scale;
  }
  const out = { width, svg: (px, py, colour) => `<g color="${colour}" fill="currentColor" transform="translate(${px.toFixed(2)} ${py.toFixed(2)})">${parts.join("")}</g>` };
  if (_set.size > 2000) _set.clear();
  _set.set(key, out);
  return out;
}

// Words broken into lines that fit; a word longer than the line is broken too.
function wrap(str, size, bold, max, most = 4) {
  const lines = [];
  let line = "";
  const fits = (t) => set(t, size, bold).width <= max;
  for (let word of tidy(str).split(" ").filter(Boolean)) {
    if (fits(line ? `${line} ${word}` : word)) { line = line ? `${line} ${word}` : word; continue; }
    if (line) lines.push(line);
    while (!fits(word)) {
      let n = Math.max(1, [...word].length - 1);
      while (n > 1 && !fits([...word].slice(0, n).join(""))) n--;
      lines.push([...word].slice(0, n).join("")); word = [...word].slice(n).join("");
    }
    line = word;
  }
  if (line) lines.push(line);
  if (lines.length > most) {
    let last = lines[most - 1];
    while (last && !fits(`${last}…`)) last = [...last].slice(0, -1).join("");
    return [...lines.slice(0, most - 1), `${last.trim()}…`];
  }
  return lines;
}

// Where a drawing is made: things put down one under another, `y` the way down.
function sheet(width) {
  const out = [];
  const s = {
    width, inner: width - PAD * 2, y: PAD, out,
    // Text from (x, its top at y), wrapped to max; gives the height it took.
    text(str, x, y, { size = 16, bold = false, colour = FG, align = "left", max = align === "right" ? x - PAD : align === "middle" ? 2 * Math.min(x - PAD, width - PAD - x) : width - PAD - x, most = 4 } = {}) {
      const lead = size * 1.34, lines = wrap(str, size, bold, max, most);
      lines.forEach((l, i) => { const t = set(l, size, bold); out.push(t.svg(align === "right" ? x - t.width : align === "middle" ? x - t.width / 2 : x, y + size * 1.02 + i * lead, colour)); });
      return lines.length * lead;
    },
    icon(paths, x, y, size, colour = FG, turn = 0) {
      out.push(`<g transform="translate(${x} ${y}) scale(${size / 24})${turn ? ` rotate(${turn} 12 12)` : ""}" fill="none" stroke="${colour}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${paths}</g>`);
    },
    put(svg) { out.push(svg); },
  };
  return s;
}

// --- Each kind --------------------------------------------------------------

// The large figure at the top, with its icon, a line beside and a line under.
function head(s, paths, big, beside, under) {
  const x = PAD + 62, top = s.y;
  s.icon(paths, PAD - 2, top + 2, 48);
  s.text(big, x, top, { size: 30, bold: true });
  const w = big ? set(tidy(big), 30, true).width + 10 : 0;
  let y = top + 38;
  if (beside) {
    // Beside the figure when it fits there, under it when it doesn't.
    if (x + w + set(tidy(beside), 15, false).width <= s.width - PAD) s.text(beside, x + w, top + 13, { size: 15, colour: QUIET });
    else y += s.text(beside, x, y, { size: 15, colour: QUIET });
  }
  if (under) y += s.text(under, x, y, { size: 15, colour: QUIET, most: 2 });
  s.y = Math.max(y, top + 54);
}
// A row: something at the left, then a title and quieter lines under it, and
// something at its right end.
function row(s, x, { title, lines = [], end, titleSize = 16 }) {
  const top = s.y, endW = end ? set(tidy(end), 14, false).width : 0;
  let y = top;
  if (title) y += s.text(title, x, y, { size: titleSize, bold: true, max: s.width - PAD - x - (endW ? endW + 12 : 0), most: 3 });
  if (end) s.text(end, s.width - PAD, top + 1.5, { size: 14, colour: QUIET, align: "right", max: 200 });
  for (const l of lines) if (l) y += typeof l === "function" ? l(y) : s.text(l, x, y + 1, { size: 14, colour: QUIET, most: 3 }) + 1;
  s.y = y;
}

const DRAW = {
  weather(s, w) {
    const sky = (k, day) => (SKY[k] || SKY.cloud)(day);
    const where = (w.label || "") + (w.place ? (w.label ? " in " : "") + w.place : "");
    head(s, sky(w.sky, w.isDay !== false), `${w.temp}°${w.unit || "C"}`, null, where);
    const days = (w.days || []).slice(0, 5);
    if (!days.length) return;
    s.y += 20;
    const each = s.inner / days.length;
    days.forEach((d, i) => {
      const mid = PAD + each * (i + 0.5);
      const name = i === 0 ? "Today" : new Date(`${d.date}T12:00:00Z`).toLocaleDateString("en-GB", { weekday: "short", timeZone: "UTC" });
      s.text(name, mid, s.y, { size: 13.5, colour: QUIET, align: "middle", max: each });
      s.icon(sky(d.sky, true), mid - 14, s.y + 24, 28);
      const high = set(`${d.high}°`, 15, true), low = set(`${d.low}°`, 15, false), all = high.width + 5 + low.width;
      s.put(high.svg(mid - all / 2, s.y + 74, FG)); s.put(low.svg(mid - all / 2 + high.width + 5, s.y + 74, QUIET));
    });
    s.y += 80;
  },
  air(s, v) {
    head(s, GLYPHS.air, String(v.aqi), "air quality index", [v.category, v.place].filter(Boolean).join(" in "));
    s.y += 22;
    const at = PAD + s.inner * Math.max(0, Math.min(1, v.aqi / (v.top || 100)));
    s.put(`<defs><linearGradient id="air"><stop offset="0" stop-color="${FG}" stop-opacity="0.1"/><stop offset="1" stop-color="${FG}" stop-opacity="0.4"/></linearGradient></defs><rect x="${PAD}" y="${s.y}" width="${s.inner}" height="5" rx="2.5" fill="url(#air)"/><circle cx="${at}" cy="${s.y + 2.5}" r="8.5" fill="${FG}" stroke="${BG}" stroke-width="4"/>`);
    s.text("Clean", PAD, s.y + 14, { size: 13.5, colour: QUIET });
    s.text("Polluted", s.width - PAD, s.y + 14, { size: 13.5, colour: QUIET, align: "right" });
    s.y += 32;
  },
  places(s, v) {
    const rows = (v.rows || []).slice(0, 6), pts = rows.filter((r) => typeof r.lat === "number" && typeof r.lng === "number"), c = Array.isArray(v.centre) ? v.centre : null;
    if (pts.length >= (c ? 1 : 2)) {
      const mid = c || [pts.reduce((t, r) => t + r.lat, 0) / pts.length, pts.reduce((t, r) => t + r.lng, 0) / pts.length];
      const k = Math.cos(mid[0] * Math.PI / 180), off = (r) => [(r.lng - mid[1]) * k, r.lat - mid[0]];
      const R = 72, sc = R / (Math.max(...pts.map((r) => Math.hypot(...off(r)))) || 1e-4), cx = s.width / 2, cy = s.y + R + 12;
      if (c) {
        for (const r of [R, R / 2]) s.put(`<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${FG}" stroke-opacity="0.24" stroke-width="1.2" stroke-dasharray="2.5 4"/>`);
        s.put(`<circle cx="${cx}" cy="${cy}" r="4.5" fill="${FG}"/>`);
        if (v.you) s.text("You", cx, cy + 7, { size: 12.5, colour: QUIET, align: "middle" });
      }
      rows.map((r, i) => ({ r, i })).filter(({ r }) => typeof r.lat === "number" && typeof r.lng === "number").reverse().forEach(({ r, i }) => {
        const [dx, dy] = off(r), x = cx + dx * sc, y = cy - dy * sc;
        s.put(`<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="12" fill="${RAISED}" stroke="${FG}" stroke-width="1.6"/>`);
        s.text(String(i + 1), x, y - 9, { size: 13, bold: true, align: "middle" });
      });
      s.y = cy + R + 28;
    }
    rows.forEach((r, i) => {
      if (i) s.y += 15;
      const x = PAD + 38, top = s.y;
      s.put(`<circle cx="${PAD + 12}" cy="${top + 11}" r="12" fill="none" stroke="${FG}" stroke-opacity="0.4" stroke-width="1.2"/>`);
      s.text(String(i + 1), PAD + 12, top + 2, { size: 13, align: "middle" });
      const bits = [r.rating && { star: true, t: r.rating.toFixed(1), after: r.reviews ? ` (${r.reviews.toLocaleString("en-GB")})` : "" },
        r.open === true ? { t: "Open now", colour: OK } : r.open === false ? { t: "Closed now", colour: QUIET } : null, r.away && { t: tidy(r.away) }].filter(Boolean);
      row(s, x, { title: r.name, lines: [bits.length ? (y) => {
        let at = x;
        bits.forEach((b, n) => {
          if (n) { s.put(`<circle cx="${at + 8}" cy="${y + 11}" r="1.7" fill="${FG}" opacity="0.5"/>`); at += 16; }
          if (b.star) { s.icon(GLYPHS.star, at, y + 2, 16); at += 20; }
          const t = set(b.t, 14, false); s.put(t.svg(at, y + 16, b.colour || FG)); at += t.width;
          if (b.after) { const a = set(b.after.trim(), 14, false); s.put(a.svg(at + 4, y + 16, QUIET)); at += a.width + 4; }
        });
        return 21;
      } : null, r.address] });
    });
  },
  route(s, v) {
    const steps = (v.steps || []).filter((p) => p.line || p.from || p.to || p.minutes);
    const main = (steps.find((p) => p.line) || {}).mode || v.mode;
    const by = [v.depart && `Leave ${v.depart}`, v.arrive && `arrive ${v.arrive}`].filter(Boolean).join(", ");
    head(s, GLYPHS[mode(main)], v.duration || "", by, [v.to && `To ${v.to}`, v.distance].filter(Boolean).join(", "));
    if (!steps.length) return;
    s.y += 20;
    const line = s.out.length, first = s.y + 17;
    s.put("");
    let last = first;
    steps.forEach((p, i) => {
      if (i) s.y += 14;
      const m = mode(p.mode), colour = lineColour(p.line), top = s.y; last = top + 17;
      s.put(`<circle cx="${PAD + 17}" cy="${top + 17}" r="16" fill="${RAISED}" stroke="${colour || FG}" stroke-opacity="${colour ? 1 : 0.3}" stroke-width="${colour ? 2.6 : 1.2}"/>`);
      s.icon(GLYPHS[m], PAD + 7, top + 7, 20);
      const title = p.line ? (m === "bus" ? p.line + (/bus/i.test(p.line) ? "" : " bus") : lineName(p.line)) : m === "walking" ? "Walk" : p.text || p.mode || "";
      const way = p.from && p.to ? `${p.from} to ${p.to}` : p.to ? `To ${p.to}` : p.line ? "" : p.text || "";
      row(s, PAD + 48, { title, lines: [[way === title ? "" : way, p.stops ? `${p.stops} ${p.stops === 1 ? "stop" : "stops"}` : ""].filter(Boolean).join(", ")], end: p.minutes ? `${p.minutes} min` : null });
      s.y = Math.max(s.y, top + 34);
    });
    s.out[line] = `<path d="M${PAD + 17} ${first}V${last}" stroke="${FG}" stroke-opacity="0.28" stroke-width="1.4"/>`;
  },
  departures(s, v) {
    s.icon(GLYPHS.train, PAD, s.y, 24);
    s.y += Math.max(26, s.text(v.station || "", PAD + 33, s.y + 1, { size: 17, bold: true, most: 2 })) + 16;
    (v.rows || []).forEach((r, i) => {
      if (i) s.y += 13;
      const x = PAD + 78, top = s.y, colour = lineColour(r.line);
      if (r.minutes === 0) s.text("Due", PAD, top - 1, { size: 20, bold: true });
      else if (r.minutes != null) { const n = set(String(r.minutes), 20, true); s.put(n.svg(PAD, top + 19.4, FG)); s.put(set("min", 13.5, false).svg(PAD + n.width + 5, top + 19.4, QUIET)); }
      s.put(`<rect x="${x - 12}" y="${top + 2}" width="4" height="17" rx="2" fill="${colour || FAINT}"/>`);
      row(s, x, { title: r.to || "", lines: [[r.line, r.platform].filter(Boolean).join(", ")] });
    });
  },
  lines(s, v) {
    if (v.allGood) { s.icon(GLYPHS.check, PAD, s.y, 24, OK); s.text("Good service on every line", PAD + 34, s.y + 1, { size: 17, bold: true }); s.y += 26; return; }
    (v.rows || []).forEach((r, i) => {
      if (i) s.y += 16;
      const good = /good service/i.test(r.status || ""), top = s.y, name = set(tidy(lineName(r.name)), 16, true), status = tidy(r.status);
      const beside = PAD + 18 + name.width + 10 + set(status, 15, false).width <= s.width - PAD;
      s.y += s.text(lineName(r.name), PAD + 18, s.y, { size: 16, bold: true });
      if (status && beside) s.text(status, PAD + 28 + name.width, top + 1, { size: 15, colour: good ? QUIET : DANGER });
      else if (status) s.y += s.text(status, PAD + 18, s.y, { size: 15, colour: good ? QUIET : DANGER });
      if (r.reason && !good) s.y += s.text(String(r.reason).replace(/^[^:]{0,60}:\s*/, ""), PAD + 18, s.y + 1, { size: 14, colour: QUIET, most: 5 });
      s.put(`<rect x="${PAD}" y="${top + 2}" width="4" height="${(s.y - top - 4).toFixed(1)}" rx="2" fill="${lineColour(r.name) || FAINT}"/>`);
    });
  },
  events(s, v) {
    let day = null;
    (v.rows || []).forEach((r, i) => {
      if (i) s.y += 14;
      if (r.day && r.day !== day) { day = r.day; if (i) s.y += 6; s.y += s.text(day, PAD, s.y, { size: 14.5, bold: true, colour: QUIET }) + 10; }
      const top = s.y, x = PAD + 92;
      if (r.start) { s.text(r.start, PAD, top, { size: 16, bold: true }); if (r.end) s.text(r.end, PAD, top + 21, { size: 13.5, colour: QUIET }); }
      else s.text("All day", PAD, top + 1.5, { size: 14, colour: QUIET });
      s.put(`<circle cx="${x - 20}" cy="${top + 11}" r="4" fill="none" stroke="${FG}" stroke-opacity="0.6" stroke-width="1.3"/>`);
      row(s, x, { title: r.title || "", lines: [r.place] });
      s.y = Math.max(s.y, top + (r.end ? 40 : 21));
    });
  },
  flights(s, v) {
    (v.rows || []).forEach((f, i) => {
      if (i) s.y += 26;
      if (f.number) s.y += s.text(f.number, PAD, s.y, { size: 14, colour: QUIET }) + 4;
      const top = s.y, half = s.inner * 0.36, size = (n) => (tidy(n).length > 4 ? 18 : 28);
      const port = (name, time, x, align) => {
        const h = s.text(name || "", x, top, { size: size(name), bold: true, max: half, align, most: 2 });
        return h + (time ? s.text(time, x, top + h + 2, { size: 15, colour: QUIET, align, max: half }) + 2 : 0);
      };
      const tall = Math.max(port(f.from, f.leaves, PAD, "left"), port(f.to, f.lands, s.width - PAD, "right"));
      const w = (n) => Math.min(half, Math.max(...wrap(n || " ", size(n), true, half, 2).map((l) => set(l, size(n), true).width), 0));
      const a = PAD + w(f.from) + 16, b = s.width - PAD - w(f.to) - 16, y = top + 17;
      if (b - a > 40) {
        s.put(`<path d="M${a.toFixed(1)} ${y}H${b.toFixed(1)}" stroke="${FG}" stroke-opacity="0.4" stroke-width="1.3" stroke-dasharray="3.5 4"/><rect x="${((a + b) / 2 - 16).toFixed(1)}" y="${y - 14}" width="32" height="28" fill="${BG}"/>`);
        s.icon(GLYPHS.plane, Number(((a + b) / 2 - 12).toFixed(1)), y - 12, 24, FG, 90);
      }
      s.y = top + tall;
      const bits = [f.day, f.terminal && `Terminal ${f.terminal}`, f.gate && `Gate ${f.gate}`, f.status].filter(Boolean).join(", ");
      if (bits) s.y += s.text(bits, PAD, s.y + 6, { size: 14, colour: QUIET }) + 6;
    });
  },
  bookings(s, v) {
    (v.rows || []).forEach((b, i) => {
      if (i) s.y += 16;
      const top = s.y, what = /hotel|stay|lodg|room/i.test(b.what) ? "bed" : /restaurant|table|dinner|lunch|food/i.test(b.what) ? "food" : /flight/i.test(b.what) ? "plane"
        : /train|rail/i.test(b.what) ? "train" : /car|taxi/i.test(b.what) ? "driving" : "ticket";
      s.put(`<circle cx="${PAD + 17}" cy="${top + 17}" r="16" fill="${RAISED}" stroke="${FG}" stroke-opacity="0.3" stroke-width="1.2"/>`);
      s.icon(GLYPHS[what], PAD + 7, top + 7, 20);
      const at = [[b.day, b.start].filter(Boolean).join(", "), b.place].filter(Boolean).join(", ");
      row(s, PAD + 48, { title: b.title || "", lines: [at && ((y) => s.text(at, PAD + 48, y + 1, { size: 14, most: 3 }) + 1), [b.provider, b.reference && `Ref ${b.reference}`].filter(Boolean).join(", ")] });
      s.y = Math.max(s.y, top + 34);
    });
  },
  // A table from the answer: its header quiet, its first column bold, a
  // hairline between rows.
  table(s, t) {
    const cols = t.header.length, gap = 16, size = 14.5;
    const cell = (r, j) => said(r[j]);
    const natural = Array.from({ length: cols }, (_, j) => Math.max(set(tidy(said(t.header[j])) || " ", 13, false).width, ...t.rows.map((r) => set(tidy(cell(r, j)) || " ", size, j === 0).width)) + 1);
    // Never narrower than its longest word, so no word is cut in half.
    const least = natural.map((_, j) => Math.max(...[t.header[j], ...t.rows.map((r) => r[j])].flatMap((c) => tidy(said(c)).split(" ")).map((w) => set(w || " ", size, j === 0).width)) + 1);
    const room = s.inner - gap * (cols - 1), sum = (a) => a.reduce((x, y) => x + y, 0);
    if (sum(least) > room) throw new CantDraw("a table too wide for a phone");
    // Wordy cells get a wider table before they are folded into many lines.
    if (sum(natural) > room && s.width < 540) throw new CantDraw("a table that reads better wider");
    let widths = natural;
    if (sum(natural) > room) {
      const over = natural.map((n, j) => n - least[j]), share = (room - sum(least)) / (sum(over) || 1);
      widths = least.map((l, j) => l + over[j] * share);
    } else widths = natural.map((n) => n + (room - sum(natural)) / cols);
    const figures = Array.from({ length: cols }, (_, j) => j > 0 && t.rows.every((r) => /^[^\p{L}]*\d[^\p{L}]*(?:%|[kmbn]{1,2}|min|hrs?|h)?$/iu.test(tidy(cell(r, j))) || EMPTY.test(tidy(cell(r, j)))));
    const line = (values, opts) => {
      let x = PAD, tall = 0;
      values.forEach((v, j) => {
        const right = figures[j];
        tall = Math.max(tall, s.text(v, right ? x + widths[j] : x, s.y, { ...opts(j), max: widths[j] + 0.5, align: right ? "right" : "left", most: 6 }));
        x += widths[j] + gap;
      });
      s.y += tall;
    };
    line(t.header.map(said), () => ({ size: 13, colour: QUIET }));
    t.rows.forEach((r) => {
      s.put(`<path d="M${PAD} ${s.y + 8}H${s.width - PAD}" stroke="${FG}" stroke-opacity="0.16" stroke-width="1"/>`);
      s.y += 17;
      line(t.header.map((_, j) => cell(r, j)), (j) => ({ size, bold: j === 0 }));
    });
  },
};
const EMPTY = /^(|-|–|—|n\/a)$/i;
// A cell without its Markdown: a link's words, bold's and code's letters.
const said = (c) => String(c == null ? "" : c).replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/\*\*|__|`/g, "").replace(/<br\s*\/?>/gi, " ").trim().replace(/^([*_])(.+)\1$/, "$2");

const fitsPhone = (t) => t && Array.isArray(t.header) && t.header.length >= 2 && t.header.length <= 6 && t.rows.length >= 1 && t.rows.length <= 14;

// The drawings as one SVG at a width, one under another.
function svg(items, width) {
  const s = sheet(width);
  items.forEach((v, i) => {
    if (i) { s.y += 22; s.put(`<path d="M${PAD} ${s.y}H${width - PAD}" stroke="${FG}" stroke-opacity="0.16" stroke-width="1"/>`); s.y += 24; }
    DRAW[v.kind](s, v);
  });
  const height = Math.ceil(s.y + PAD);
  return { width, height, text: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}"><rect width="${width}" height="${height}" fill="${BG}"/>${s.out.join("")}</svg>` };
}

// The picture for some drawings (lib/visuals.js shapes, and { kind: "table",
// header, rows }): { png, width, height, items }, or null when none can be
// drawn well. items: the ones in it, fewer where all would be too long.
const TALLEST = 2.2;
async function picture(items) {
  const list = (items || []).filter((v) => v && DRAW[v.kind] && (v.kind !== "table" || fitsPhone(v)));
  if (!list.length) return null;
  try {
    // A long one is laid out wider, so a phone shows it whole and not cropped;
    // a table takes the first width it fits.
    let drawn = null, why = null;
    for (const width of [400, 460, 540, 620]) {
      try { drawn = svg(list, width); } catch (e) { if (!(e instanceof CantDraw)) throw e; why = e; continue; }
      if (drawn.height / drawn.width <= 1.3) break;
    }
    if (!drawn) throw why;
    if (drawn.height / drawn.width > TALLEST) {
      if (list.length > 1) return picture(list.slice(0, -1));
      throw new CantDraw("too long to read as a picture");
    }
    const scale = SHARPNESS / drawn.width;
    const png = await require("sharp")(Buffer.from(drawn.text), { density: 72 * scale }).resize({ width: SHARPNESS }).png({ compressionLevel: 9, palette: false }).toBuffer();
    return { png, width: SHARPNESS, height: Math.round(drawn.height * scale), items: list };
  } catch (e) {
    // One of several that can't be drawn leaves the others.
    if (e instanceof CantDraw && list.length > 1) {
      for (const one of list) { const alone = await picture([one]); if (alone) return alone; }
      return null;
    }
    console.warn(`[pictures] ${list.map((v) => v.kind).join(", ")} not drawn: ${e.message}`);
    return null;
  }
}

// --- With the answer --------------------------------------------------------

// A caption longer than this is cut by Telegram (1,024) and folded by
// WhatsApp, so a longer part goes as a message under its picture.
const CAPTION = 1000;
const PATIENCE_MS = 6000;
const letters = (s) => String(s).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");

// How a finished reply goes with what is drawn of it: its messages in order,
// [{ text, png }], a picture's text its caption, or null to send the words
// alone. tables: lib/chat-tables.js tablesOf, whose lines the picture stands
// in for; the reply itself keeps them, for the conversation and for a picture
// that can't be sent.
async function forReply(reply, { visuals = [], tables = [] } = {}) {
  const text = String(reply || "");
  if (!text.trim() || (!visuals.length && !tables.length)) return null;
  const drawable = tables.filter(fitsPhone);
  let late;
  const drawn = await Promise.race([picture([...visuals, ...drawable]), new Promise((r) => { late = setTimeout(() => r(null), PATIENCE_MS); })]).finally(() => clearTimeout(late));
  if (!drawn) return null;
  const gone = new Set(drawn.items.filter((v) => v.kind === "table").flatMap((t) => t.lines).map(letters).filter(Boolean));
  const { parts } = require("./follow-on");
  let at = visuals.length ? 0 : -1;
  const kept = parts(text).map((part, i) => {
    const lines = part.split("\n"), left = lines.filter((l) => !gone.has(letters(l)));
    if (left.length < lines.length && at < 0) at = i;
    return left.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  });
  // A table whose lines were reworded on the way: with the first message.
  if (at < 0) at = 0;
  const messages = [];
  kept.forEach((part, i) => {
    if (i === at) messages.push(part.length <= CAPTION ? { text: part, png: drawn.png } : { text: "", png: drawn.png });
    if (part && !(i === at && part.length <= CAPTION)) messages.push({ text: part });
  });
  return messages;
}

// The same for a text whose tables are still written as tables (a web chat
// answer shown in WhatsApp, a routine's result): { text, messages }, the text
// with them as lines.
async function forText(raw, platform, visuals = []) {
  const chatTables = require("./chat-tables");
  const text = chatTables.flatten(raw, platform);
  return { text, messages: await forReply(text, { visuals, tables: chatTables.tablesOf(raw, platform) }) };
}

// The words still to send when the picture of messages[i] can't go. Where the
// messages say all of the reply without it, only what has not been said (said:
// words already showing in the chat); where a table was only in the picture,
// the whole reply, which has it in words.
function wordsLeft(reply, messages, i) {
  const bare = (t) => String(t || "").replace(/^[ \t]*\[\[next\]\][ \t]*$/gm, "").replace(/\s+/g, "");
  if (bare(messages.map((m) => m.said || m.text || "").join("\n")) !== bare(reply)) return [reply];
  return messages.slice(i).map((m) => m.text).filter(Boolean);
}

module.exports = { wordsLeft, forReply, forText, picture, svg, fitsPhone, GLYPHS, LINES, CantDraw };
