// What the web chat draws with an answer, and a table in one, goes to WhatsApp
// and Telegram as a picture with the answer as its caption (lib/answer-pictures.js).
// The reply itself keeps every word, for the conversation and for a picture
// that can't be drawn or sent. Invented data throughout.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const P = require("../lib/answer-pictures");
const tables = require("../lib/chat-tables");
// CI's unit job installs no packages: what draws is checked where they are.
let drawing = true;
try { require("sharp"); require("pdfkit"); } catch (_) { drawing = false; }
const need = { skip: drawing ? false : "sharp and pdfkit are not installed here" };

const D = {
  weather: { kind: "weather", place: "Porto", label: "Light rain", sky: "rain", isDay: true, temp: 14, unit: "C", days: [{ date: "2027-03-01", sky: "rain", high: 14, low: 9 }, { date: "2027-03-02", sky: "clear", high: 18, low: 11 }] },
  air: { kind: "air", place: "Porto", aqi: 42, category: "Fair", top: 100 },
  places: { kind: "places", centre: [51.5, -0.1], you: true, rows: [{ name: "Kestrel Coffee", lat: 51.503, lng: -0.104, rating: 4.7, reviews: 1208, open: true, away: "6 min walk" }, { name: "Corran Bakehouse", lat: 51.4965, lng: -0.095, open: false }] },
  route: { kind: "route", to: "Wren Street", duration: "24 min", depart: "09:22", arrive: "09:46", steps: [{ mode: "walking", to: "Larkford", minutes: 6 }, { mode: "tube", line: "Victoria", from: "Larkford", to: "Green Park", minutes: 14, stops: 5 }] },
  departures: { kind: "departures", station: "Larkford", rows: [{ line: "Victoria", to: "Wren Park", platform: "Platform 4", minutes: 0 }, { line: "38", to: "Heron Hill", minutes: 7 }] },
  lines: { kind: "lines", rows: [{ name: "Central", status: "Severe delays", reason: "Central Line: Severe delays while we fix a signal." }] },
  events: { kind: "events", rows: [{ day: "Tue 2 Mar", start: "09:30", end: "10:15", title: "Design review", place: "Studio 2" }, { day: "Wed 3 Mar", title: "Robin’s birthday" }] },
  flights: { kind: "flights", rows: [{ number: "KE 418", from: "LHR", to: "Porto Airport", leaves: "07:15", lands: "09:35", gate: "B32" }] },
  bookings: { kind: "bookings", rows: [{ what: "hotel", title: "Casa do Corvo", day: "Fri 5 Mar", start: "15:00", provider: "Staywell", reference: "KX42P" }] },
};
const TABLE = "| Plan | Monthly | Data |\n|---|---|---|\n| **Lark Basic** | £8 | 5 GB |\n| Wren Plus | £14 | 30 GB |";

test("every kind the web chat draws is drawn, sharp enough for a phone", need, async () => {
  const web = vm.runInNewContext(`(${read("webapp/views/index.html").match(/var VISUALS = (\{[\s\S]*?\n  \});/)[1].replace(/\bfunction\s*\(/g, "function(")})`, { VZ_GLYPHS: {} });
  assert.deepEqual(Object.keys(D).sort(), Object.keys(web).sort(), "a new kind in the web chat needs its picture too");
  for (const [kind, v] of Object.entries(D)) {
    const p = await P.picture([v]);
    assert.ok(p, kind);
    assert.equal(p.png.toString("latin1", 1, 4), "PNG");
    assert.equal(p.width, 1080);
    assert.ok(p.height > 150 && p.height / p.width <= 2.2, `${kind} is ${p.height} tall`);
  }
});

test("its icons and line colours are the web chat's own", () => {
  const page = read("webapp/views/index.html");
  const objectAt = (name) => vm.runInNewContext(`(${page.match(new RegExp(`var ${name} = (\\{[\\s\\S]*?\\});`))[1]})`);
  assert.deepEqual({ ...P.GLYPHS }, { ...objectAt("VZ_GLYPHS") });
  const same = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, v === "var(--fg)" ? "#1A1817" : v]));
  assert.deepEqual({ ...P.LINES }, same(objectAt("VZ_LINES")));
});

test("Japanese, Cyrillic and emoji are drawn or left out cleanly; a script it can't set goes in words", need, async () => {
  const day = (title) => ({ kind: "events", rows: [{ day: "Tue 2 Mar", start: "09:30", title }] });
  assert.ok(await P.picture([day("さくら眼鏡 lunch 🍝")]));
  assert.ok(await P.picture([day("Встреча")]));
  assert.equal(await P.picture([day("اجتماع")]), null);
  assert.equal(await P.picture([day("นัดหมาย")]), null);
  const both = await P.picture([D.weather, day("اجتماع")]);
  assert.deepEqual(both.items, [D.weather], "one that can't be drawn leaves the others");
});

test("a table goes as a picture and its lines leave the caption, never the reply", need, async () => {
  const raw = `Wren Plus is the better buy.\n\n${TABLE}\n\nBoth can be cancelled any month.`;
  const { text, messages } = await P.forText(raw, "whatsapp_linked");
  assert.match(text, /\*\*Lark Basic\*\*: Monthly £8, Data 5 GB/, "the words still say all of it");
  assert.equal(messages.length, 1);
  assert.ok(messages[0].png);
  assert.equal(messages[0].text, "Wren Plus is the better buy.\n\nBoth can be cancelled any month.");
});

test("a table in the second message goes with that one, and a long part goes under its picture", need, async () => {
  const two = await P.forText(`Take Wren Plus.\n\n[[next]]\n\nSide by side:\n\n${TABLE}`, "telegram");
  assert.deepEqual(two.messages.map((m) => [m.text, !!m.png]), [["Take Wren Plus.", false], ["Side by side:", true]]);
  const long = "Porto is 14°C. " + "Take a coat with you. ".repeat(60);
  const [first, second] = await P.forReply(long, { visuals: [D.weather] });
  assert.ok(first.png && !first.text);
  assert.equal(second.text, long.trim());
});

test("when a picture can't go, only what has not been said follows, or all of it where the table was only drawn", () => {
  assert.deepEqual(P.wordsLeft("It is mild.", [{ png: 1, text: "", said: "It is mild." }], 0), []);
  assert.deepEqual(P.wordsLeft("One.\n\n[[next]]\n\nTwo.", [{ text: "One." }, { png: 1, text: "Two." }], 1), ["Two."]);
  assert.deepEqual(P.wordsLeft("Best:\n- Lark: £8", [{ png: 1, text: "Best:" }], 0), ["Best:\n- Lark: £8"]);
});

test("nothing to draw, or a table too big for a phone, goes in words", async () => {
  assert.equal(await P.forReply("See you at seven."), null);
  const wide = { kind: "table", header: Array(8).fill("Column"), rows: [Array(8).fill("value")], lines: [] };
  assert.equal(await P.forReply("Here.", { tables: [wide] }), null);
  const long = { kind: "table", header: ["Day", "Sales"], rows: Array(40).fill(["Monday", "£40"]), lines: [] };
  assert.equal(await P.forReply("Here.", { tables: [long] }), null);
  assert.deepEqual(tables.tablesOf("No table here", "telegram"), []);
});

test("a turn hands its picture to the app it came from and to WhatsApp, and the fonts are in the bot's image", () => {
  const engine = read("lib/engine.js"), one = read("lib/one-chat.js");
  assert.match(engine, /if \(pictured\) opts\.onPicture\(pictured\);/);
  assert.match(engine, /oneChat\.after\(\{ userId, via: platform, said: userMessage, reply, pictured,/);
  assert.equal((engine.match(/tables: opts\.tables \}\)/g) || []).length, 2, "the finished reply and the wrapped-up one");
  assert.match(one, /await wa\.sendLinkedReply\(self, drawn\.text, drawn\.messages\);/);
  for (const app of ["telegram", "whatsapp-linked"]) assert.match(read(`lib/platforms/${app}.js`), /onPicture\(messages\)/);
  for (const font of ["dm-sans-latin.woff2", "dm-sans-latin-ext.woff2"]) assert.ok(read(".dockerignore").includes(`!webapp/public/fonts/${font}`));
});
