// lib/visuals.js -- what a reply looked up, drawn with it in the web chat.
//
// Some answers read better seen than said: the weather, the air, places
// nearby, a route, the next trains, how the lines are running, the day's
// events, a flight, a booking. Every lookup a chat turn makes is offered here
// at one point in the engine (fromTool); one of these kinds becomes a visual,
// plain data in one shape per kind, built from the very result the LLM read,
// so it never shows anything the answer was not written from. Once the answer
// is known it keeps only what the answer speaks of (shown): the places it
// names, in the order it names them, and nothing for a lookup made along the
// way that the answer does not use. Kept on the answer with its files
// (lib/one-chat.js keepFiles), so looking back shows it, and drawn by the web
// chat, each kind its own way (webapp/views/index.html VISUALS). A chat app
// gets the same drawing as a picture (lib/answer-pictures.js), and a task's
// lookups are not drawn.

const ctx = require("./context");

const MOST = 3; // visuals on one answer, the last ones looked up
const num = (s) => { const m = String(s ?? "").match(/-?\d+(?:\.\d+)?/); return m ? Math.round(Number(m[0])) : null; };
const text = (s, n = 120) => (s == null ? null : String(s).replace(/\s+/g, " ").trim().slice(0, n) || null);
const coords = (s) => /^-?[\d.]+\s*,\s*-?[\d.]+$/.test(String(s || "").trim());

// A time in the person's own zone (or the one given): "14:05" and the day,
// "Thu 12 Dec". A date alone is all day. Anything else stays as written.
function when(raw, tz) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const d = new Date(s + "T12:00:00Z");
    return { day: d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }), time: null, at: d.getTime() };
  }
  const d = new Date(s);
  if (!/\d{2}:\d{2}/.test(s) || isNaN(d.getTime())) return { day: text(s, 40), time: null, at: 0 };
  const zone = tz || require("./timezone").getUserTimezone(ctx.store) || "UTC";
  try {
    return { day: d.toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: zone }),
      time: d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: zone }), at: d.getTime() };
  } catch (_) { return { day: text(s, 40), time: null, at: d.getTime() }; }
}

// One shape for every route, whether it came from the maps service or TfL.
const step = (s) => ({ mode: text(s.mode, 20), line: text(s.line, 40), from: text(s.from, 60), to: text(s.to, 60), minutes: s.minutes ?? null, stops: s.stops ?? null, text: text(s.text, 120) });

// Where a places search was made from: the point given, or where they are.
function centreOf(input) {
  const given = String(input.location || "").match(/^\s*(-?\d+\.?\d*)\s*,\s*(-?\d+\.?\d*)\s*$/);
  if (given) return { centre: [Number(given[1]), Number(given[2])], you: false };
  const here = ctx.store && ctx.store.location;
  return here && typeof here.latitude === "number" && typeof here.longitude === "number" ? { centre: [here.latitude, here.longitude], you: true } : {};
}

const BUILD = {
  weather_lookup: (r) => r.current && {
    kind: "weather", place: coords(r.location) ? null : text(r.location, 60), label: text(r.current.conditions, 40),
    sky: r.current.sky || "cloud", isDay: r.current.is_day !== false, temp: num(r.current.temperature),
    unit: /F/.test(String(r.current.temperature)) ? "F" : "C",
    days: (r.forecast || []).slice(0, 5).map((d) => ({ date: d.date, sky: d.sky || "cloud", high: num(d.high), low: num(d.low) })),
  },
  air_quality: (r) => r.aqi != null && {
    kind: "air", place: coords(r.location) ? null : text(r.location, 60), aqi: Math.round(r.aqi), category: text(r.category, 30),
    // The scale it is read on: Europe's runs 0 to 100 and past it, the US's to 500.
    top: /european/i.test(r.scale || "") ? 100 : 500,
  },
  maps_search_places: (r, input) => Array.isArray(r.places) && r.places.length && {
    kind: "places", query: text(input.query, 60), ...centreOf(input),
    rows: r.places.slice(0, 10).map((p) => {
      // "4.6/5 (1,208 reviews)", as the places search gives it.
      const rated = String(p.rating || "").match(/^([\d.]+)\/5(?:\s*\((\d[\d,]*)\s+reviews?\))?/);
      return {
      name: text(p.name, 160), address: text(p.address, 240), lat: p.latitude ?? null, lng: p.longitude ?? null,
      rating: rated ? Number(rated[1]) : null, reviews: rated && rated[2] ? Number(rated[2].replace(/,/g, "")) : null,
      open: typeof p.open_now === "boolean" ? p.open_now : null,
      away: text(p.walk ? `${p.walk.split(",")[0]} walk` : p.drive ? `${p.drive.split(",")[0]} drive` : null, 30),
      link: p.google_maps || p.apple_maps || null,
      };
    }),
  },
  maps_directions: (r, input) => r.duration && {
    kind: "route", mode: text(r.mode || input.mode || "transit", 20), from: text(r.from || input.origin, 80), to: text(r.to || input.destination, 80),
    duration: text(r.duration, 30), distance: text(r.distance, 30), depart: text(r.departure_time, 20), arrive: text(r.arrival_time, 20),
    steps: (r.steps || []).filter((s) => s.transit || (r.steps.length <= 8)).slice(0, 8).map((s) => step(s.transit
      ? { mode: s.transit.vehicle ? s.transit.vehicle.toLowerCase() : s.mode, line: s.transit.line, from: s.transit.departure_stop, to: s.transit.arrival_stop, stops: s.transit.num_stops, text: s.instruction }
      : { mode: s.mode, text: s.instruction, minutes: num(s.duration) })),
    link: r.google_maps || r.apple_maps || null,
  },
  tfl_journey: (r, input) => {
    const j = (r.journeys || [])[0];
    if (!j) return null;
    const t = (iso) => (iso ? String(iso).slice(11, 16) : null);
    return {
      kind: "route", mode: "transit", from: text(input.from, 80), to: text(input.to, 80), duration: j.duration != null ? `${j.duration} min` : null,
      depart: t(j.departure), arrive: t(j.arrival),
      steps: (j.legs || []).slice(0, 8).map((l) => step({ mode: l.mode, line: l.mode === "walking" ? null : l.line, from: l.from, to: l.to, minutes: l.duration, stops: l.stops, text: l.instruction })),
    };
  },
  tfl_departures: (r) => Array.isArray(r.departures) && r.departures.length && {
    kind: "departures", station: text(r.station, 60),
    rows: r.departures.slice(0, 6).map((d) => ({ line: text(d.line, 30), to: text(d.destination, 60), platform: text(d.platform, 30), minutes: d.minutes ?? null })),
  },
  tfl_line_status: (r) => Array.isArray(r.lines) && r.lines.length && {
    kind: "lines",
    rows: r.lines.slice(0, 16).map((l) => ({ id: text(l.id, 30), name: text(l.name, 40), status: text((l.statuses || [])[0]?.status, 40), reason: text((l.statuses || [])[0]?.reason, 1000) })),
  },
  search_calendar: (r) => Array.isArray(r.events) && r.events.length && {
    kind: "events",
    rows: r.events.slice(0, 12).map((e) => {
      const s = when(e.start), en = when(e.end);
      return { title: text(e.summary || e.title, 200), day: s?.day || null, start: s?.time || null, end: en && en.day === s?.day ? en.time : null, place: text(e.location, 200), at: s?.at || 0 };
    }),
  },
  list_flights: (r) => Array.isArray(r.flights) && r.flights.length && {
    kind: "flights",
    rows: r.flights.slice(0, 4).map((f) => ({
      number: text(f.flightNumber, 12), from: text(f.departure?.airport || f.liveStatus?.origin, 40), to: text(f.arrival?.airport || f.liveStatus?.destination, 40),
      leaves: f.departure?.local_time || null, lands: f.arrival?.local_time || null, day: when(f.departure?.local_date)?.day || null,
      gate: text(f.liveStatus?.gate, 10), terminal: text(f.liveStatus?.terminal || f.departure?.terminal, 10),
      status: text(f.landed ? "Landed" : f.liveStatus && f.liveStatus.status !== "unknown" ? f.liveStatus.status : null, 30),
    })),
  },
  list_bookings: (r) => Array.isArray(r.bookings) && r.bookings.length && {
    kind: "bookings",
    rows: r.bookings.slice(0, 8).map((b) => {
      const s = when(b.starts_at, b.timezone);
      return { what: text(b.kind, 20), title: text(b.title, 200), provider: text(b.provider, 40), reference: text(b.reference, 30), day: s?.day || null, start: s?.time || null, place: text(b.location, 200), status: text(b.status, 20) };
    }),
  },
};

// An event the turn put in the calendar, for a chat app that has events of its
// own (lib/native-cards.js).
function noteEvent(userId, name, input, result) {
  const cards = require("./native-cards");
  if (!cards.MAKES_EVENT.has(name)) return;
  const said = userId && ctx.currentAsk && ctx.currentAsk[userId];
  const oneChat = require("./one-chat");
  if (!said || !oneChat.turnsOwn(userId)) return;
  try {
    const event = cards.eventFrom(name, input, result, { zone: require("./timezone").getUserTimezone(ctx.store) });
    if (event) oneChat.noteEvent(userId, said, event);
  } catch (e) { console.warn(`[cards] event not kept: ${e.message}`); }
}

// A lookup the chat turn made: drawn when its kind is one of these. Only the
// person's own turn, never a task's.
function fromTool(userId, name, input, result) {
  const build = BUILD[name];
  noteEvent(userId, name, input, result);
  if (!build || !result || typeof result !== "object" || result.error) return;
  const said = userId && ctx.currentAsk && ctx.currentAsk[userId];
  const oneChat = require("./one-chat");
  if (!said || !oneChat.turnsOwn(userId)) return;
  let visual = null;
  try { visual = build(result, input || {}); } catch (e) { console.warn(`[visuals] ${name} not drawn: ${e.message}`); }
  if (visual) oneChat.noteVisual(userId, said, visual);
}

// Words as the answer would have them, for finding a name in it.
const plain = (s) => String(s || "").normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9°]+/g, " ").trim();
// Where in the answer a name first comes: the whole name, or its own part
// before a dash, bracket or comma ("Dishoom" for "Dishoom Covent Garden" is
// not enough, but "Dishoom, Covent Garden" gives "dishoom"). -1 when absent.
function placeIn(answer, name) {
  const full = plain(name);
  if (!full) return -1;
  const at = (n) => (n.length >= 3 ? (` ${answer} `).indexOf(` ${n} `) : -1);
  const hit = at(full);
  if (hit >= 0) return hit;
  const head = plain(String(name).split(/\s[-–]\s|[(,|]/)[0]);
  return head && head !== full && head.length >= 4 ? at(head) : -1;
}
const order = (rows, answer, key) => rows.map((r) => ({ r, i: placeIn(answer, key(r)) })).filter((x) => x.i >= 0).sort((a, b) => a.i - b.i).map((x) => x.r);

// What the answer speaks of, kind by kind. Null when it speaks of none of it.
const SHOWN = {
  weather: (v, a) => (/°|\bdegrees?\b/.test(a) || (v.place && placeIn(a, v.place) >= 0) ? v : null),
  air: (v, a) => (/\bair\b|\baqi\b|pollut/.test(a) || ` ${a} `.includes(` ${v.aqi} `) ? v : null),
  places: (v, a) => { const rows = order(v.rows, a, (r) => r.name); return rows.length ? { ...v, rows: rows.slice(0, 6) } : null; },
  route: (v, a) => ((v.duration && ` ${a} `.includes(` ${plain(v.duration).split(" ")[0]} `)) || v.steps.some((s) => s.line && placeIn(a, s.line) >= 0) || (v.to && placeIn(a, v.to) >= 0) ? v : null),
  departures: (v, a) => (placeIn(a, v.station) >= 0 || v.rows.some((r) => placeIn(a, r.to) >= 0) || /\btrains?\b|\bnext\b/.test(a) ? v : null),
  lines: (v, a) => {
    const named = order(v.rows, a, (r) => r.name.replace(/\s+line$/i, ""));
    if (named.length) return { ...v, rows: named };
    const trouble = v.rows.filter((r) => r.status && !/good service/i.test(r.status));
    if (trouble.length) return { ...v, rows: trouble };
    return /good service|running|no (?:delays|disruption)/.test(a) ? { ...v, rows: [], allGood: true } : null;
  },
  events: (v, a) => { const rows = order(v.rows, a, (r) => r.title).sort((x, y) => (x.at || 0) - (y.at || 0)); return rows.length ? { ...v, rows: rows.map(({ at, ...r }) => r) } : null; },
  // "BA117" or "BA 117", as the answer writes it.
  flights: (v, a) => { const rows = v.rows.filter((r) => { const n = String(r.number || "").replace(/\s+/g, ""); return [n, n.replace(/^([a-z0-9]{2})(\d)/i, "$1 $2")].some((k) => placeIn(a, k) >= 0); }); return rows.length ? { ...v, rows } : null; },
  bookings: (v, a) => { const rows = v.rows.filter((r) => [r.title, r.provider, r.reference].some((k) => k && placeIn(a, k) >= 0)); return rows.length ? { ...v, rows } : null; },
};

// The visuals an answer keeps: what it speaks of, the last few looked up.
function shown(visuals, answer) {
  const a = plain(answer);
  if (!a || !Array.isArray(visuals)) return [];
  return visuals.map((v) => (v && SHOWN[v.kind] ? SHOWN[v.kind](v, a) : null)).filter(Boolean).slice(-MOST);
}

module.exports = { fromTool, shown, BUILD, MOST };
