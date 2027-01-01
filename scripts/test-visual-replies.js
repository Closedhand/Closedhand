// An answer that reads better seen is drawn at its top in the web chat: the
// weather, the air, places, a route, departures, the lines, events, flights,
// bookings (lib/visuals.js). Each is built from the very result the LLM read,
// at one point in the engine for every lookup, and keeps only what the answer
// speaks of, so a lookup made along the way draws nothing. Kept on the answer
// so the conversation shows it when looked back on.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const V = require("../lib/visuals");

test("both services read a weather code the same way, and the weather tool says its sky", () => {
  const { weatherKind } = require("../lib/weather-kind");
  assert.deepEqual(weatherKind(2), { label: "partly cloudy", kind: "cloud" });
  assert.deepEqual(weatherKind(63), { label: "raining", kind: "rain" });
  assert.equal(weatherKind(-1).kind, "cloud", "a code nobody knows still draws something");
  assert.equal(read("lib/weather-kind.js"), read("webapp/weather-kind.js"), "one piece, vendored");
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /weather_code,wind_speed_10m,is_day&daily=/, "day or night, for the sun or the moon");
  assert.match(handlers, /sky: weatherKind\(current\.weather_code\)\.kind,\n\s+is_day: current\.is_day !== 0,/);
  assert.match(handlers, /sky: weatherKind\(daily\.weather_code\[i\]\)\.kind,/);
  assert.doesNotMatch(handlers, /showWeather/, "drawn from the result, at the one point every lookup passes");
});

test("each kind is built from the result the LLM read", () => {
  const wx = V.BUILD.weather_lookup({ location: "Porto", current: { temperature: "57°F", conditions: "Light rain", sky: "rain", is_day: false },
    forecast: [{ date: "2027-03-04", sky: "rain", high: "59°F", low: "48°F" }] });
  assert.deepEqual(wx, { kind: "weather", place: "Porto", label: "Light rain", sky: "rain", isDay: false, temp: 57, unit: "F", days: [{ date: "2027-03-04", sky: "rain", high: 59, low: 48 }] });
  assert.equal(V.BUILD.weather_lookup({ location: "41.1,-8.6", current: { temperature: "14°C" }, forecast: [] }).place, null, "a bare position names no place");
  const places = V.BUILD.maps_search_places({ places: [{ name: "Kestrel Coffee", latitude: 51.5, longitude: -0.1, rating: "4.7/5 (1,208 reviews)", open_now: true, walk: "6 min, 450 m" }] }, { query: "coffee" });
  assert.deepEqual(places.rows[0], { name: "Kestrel Coffee", address: null, lat: 51.5, lng: -0.1, rating: 4.7, reviews: 1208, open: true, away: "6 min walk", link: null });
  const journey = V.BUILD.tfl_journey({ journeys: [{ duration: 34, departure: "2027-03-04T09:12:00", arrival: "2027-03-04T09:46:00",
    legs: [{ mode: "walking", line: "Walk", from: "Wren Street", to: "Larkford", duration: 6 }, { mode: "tube", line: "Victoria", from: "Larkford", to: "Green Park", duration: 14, stops: 5 }] }] }, { from: "Wren Street", to: "Green Park" });
  assert.equal(journey.kind, "route", "a TfL journey and a maps route are one kind");
  assert.deepEqual([journey.duration, journey.depart, journey.arrive], ["34 min", "09:12", "09:46"]);
  assert.deepEqual(journey.steps.map((s) => [s.mode, s.line]), [["walking", null], ["tube", "Victoria"]]);
  assert.equal(V.BUILD.air_quality({ aqi: 31, category: "Fair", scale: "European air quality index: 0 to 20 good" }).top, 100);
  assert.equal(V.BUILD.air_quality({ aqi: 31 }).top, 500, "the US index runs to 500");
  assert.ok(!V.BUILD.tfl_departures({ station: "Larkford", departures: [] }), "nothing to draw, nothing drawn");
  for (const name of ["weather_lookup", "air_quality", "maps_search_places", "maps_directions", "tfl_journey", "tfl_departures", "tfl_line_status", "search_calendar", "list_flights", "list_bookings"]) {
    assert.equal(typeof V.BUILD[name], "function", name);
  }
});

test("only what the answer speaks of is kept, in the order it says it", () => {
  const places = { kind: "places", rows: ["Kestrel Coffee", "The Heron Room", "Corran Bakehouse", "Wren Cafe"].map((name) => ({ name })) };
  const [kept] = V.shown([places], "Corran Bakehouse is the best, then Kestrel Coffee. The Heron Room is shut.");
  assert.deepEqual(kept.rows.map((r) => r.name), ["Corran Bakehouse", "Kestrel Coffee", "The Heron Room"]);
  assert.deepEqual(V.shown([places], "I've emailed Sam the address."), [], "a lookup made along the way draws nothing");
  const lines = { kind: "lines", rows: [{ name: "Central", status: "Minor Delays" }, { name: "Victoria", status: "Good Service" }] };
  assert.deepEqual(V.shown([lines], "The Victoria line is fine.")[0].rows.map((r) => r.name), ["Victoria"]);
  assert.deepEqual(V.shown([lines], "There are some delays this morning.")[0].rows.map((r) => r.name), ["Central"], "none named: what is wrong");
  assert.deepEqual(V.shown([{ kind: "flights", rows: [{ number: "KX204" }, { number: "KX207" }] }], "KX 204 leaves at ten.")[0].rows, [{ number: "KX204" }]);
  assert.equal(V.shown([{ kind: "weather", place: "Porto" }], "Bring a coat.").length, 0);
  assert.equal(V.shown([{ kind: "weather", place: "Porto" }], "14°C and cloudy.").length, 1);
  const many = Array.from({ length: 5 }, (_, i) => ({ kind: "weather", place: "Town" + i }));
  assert.equal(V.shown(many, "Town0 to Town4 are all 12°C.").length, V.MOST, "the last few looked up");
});

test("a turn's visuals are kept on its answer, and only that turn's", () => {
  const oneChat = require("../lib/one-chat");
  const visual = { kind: "weather", place: "Larkford", label: "Rain", sky: "rain", isDay: true, temp: 9, unit: "C", days: [] };
  oneChat.noteVisual("u-vz", "Weather in Larkford?", visual);
  oneChat.noteVisual("u-vz", "Weather in Larkford?", { kind: "places", rows: [{ name: "Unsaid Place" }] });
  const answer = { role: "assistant", content: "Raining in Larkford, 9°C." };
  assert.equal(oneChat.keepFiles("u-vz", "Weather in Larkford?", [{ role: "user", content: "Weather in Larkford?" }, answer], new Set()), true);
  assert.deepEqual(answer.visuals, [visual], "the places it never spoke of are left off");
  oneChat.noteVisual("u-vz2", "Weather?", visual);
  const other = { role: "assistant", content: "12°C." };
  assert.equal(oneChat.keepFiles("u-vz2", "Something else", [other], new Set()), false, "another turn's stay off it");
  assert.equal(other.visuals, undefined);
});

test("every lookup passes one point, for the person's own turn only, and the reply carries what it keeps", () => {
  assert.match(read("lib/engine.js"), /require\("\.\/visuals"\)\.fromTool\(userId, block\.name, input, result\);/);
  assert.match(read("lib/visuals.js"), /if \(!said \|\| !oneChat\.turnsOwn\(userId\)\) return;/, "a task's lookups are not drawn");
  const ws = read("lib/web-chat-ws.js");
  assert.match(ws, /const drawn = answer && answer\.content === response && Array\.isArray\(answer\.visuals\) \? \{ visuals: answer\.visuals \} : \{\};/);
  assert.match(ws, /toTurn\(userId, \{ type: "stream_end", content: response, \.\.\.drawn \}\);/);
  assert.match(ws, /toTurn\(userId, \{ type: "message", content: response, \.\.\.drawn \}\);/);
  assert.match(read("lib/one-chat.js"), /answer && \{ role: "assistant", content: answer, via, \.\.\.\(visuals\.length \? \{ visuals \} : \{\}\) \}/, "a turn in another app shows them in the web chat");
});

test("the web chat draws each kind at the top of the reply, live and looked back on", () => {
  const page = read("webapp/views/index.html");
  for (const kind of ["weather", "air", "places", "route", "departures", "lines", "events", "flights", "bookings"]) {
    assert.match(page, new RegExp(`\\n    ${kind}: function \\(`), kind);
  }
  assert.match(page, /else if \(msg\.type === 'message'\) \{ if \(msg\.handedTo\) handOver\(msg\.handedTo\); hideTyping\(\); dropWriting\(\); addMessage\(msg\.content, 'bot', null, undefined, undefined, msg\.visuals\); \}/);
  assert.match(page, /if \(msg\.content\) addMessage\(msg\.content, 'bot', null, undefined, undefined, msg\.visuals\);/, "a reply written as it comes gets them too");
  assert.match(page, /addMessage\(m\.content, 'bot', null, m\.ts \|\| null, m\.via \|\| null, m\.visuals\), m\.mark\);/);
  assert.match(page, /addMessage\(m\.content, role, null, undefined, m\.via, m\.visuals\);/, "a turn in another app shows them too");
  assert.match(page, /var el = drawVisual\(v, ts === undefined\);/, "only one arriving live moves into place");
  assert.match(page, /@media \(prefers-reduced-motion: reduce\) \{ \.vz-in, \.vz-in \.vz-row, \.vz-in \.vz-pin, \.vz-in \.vz-scale-mark, \.vz-in \.vz-plane, \.vz-in \.vz-legs::before \{ animation: none; \} \}/);
  assert.match(page, /var w = d\.weather, g = weatherGlyph\(w\.kind, w\.isDay\);/, "the weather line and the answers draw the same scenes");
  assert.doesNotMatch(page, /_scenes|takeScenes|msg\.type === 'weather'/);
});
