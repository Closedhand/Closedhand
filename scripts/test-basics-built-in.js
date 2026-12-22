// Everyday abilities Closedhand has from the start, which it used to work out
// with code each time: a link that is a file, exchange rates, a London fare, a
// routine that begins later or ends, a file opened without saying where it
// came from, and a skill writer that knows what is already built in.
// Invented people and links only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const dates = require("../lib/routine-dates");
const NOW = Date.parse("2027-02-20T12:00:00Z");

test("a routine's first and last day are the person's own days", () => {
  const d = dates.datesOf({ starts_on: "2027-03-04", ends_on: "2027-03-18" }, "Asia/Tokyo", NOW);
  assert.equal(d.starts_at, "2027-03-03T15:00:00.000Z");
  assert.equal(d.expires_at, "2027-03-18T14:59:59.000Z");
  assert.deepEqual(dates.datesOf({}, "Asia/Tokyo", NOW), { starts_at: null, expires_at: null });
  assert.deepEqual(dates.datesOf({ starts_on: "now", ends_on: "never" }, "Asia/Tokyo", NOW), { starts_at: null, expires_at: null });
  assert.equal(dates.datesOf({ starts_on: "2027-02-20" }, "Asia/Tokyo", NOW).starts_at, null, "today is now");
  assert.match(dates.datesOf({ ends_on: "2027-02-18" }, "Asia/Tokyo", NOW).error, /already passed/);
  assert.match(dates.datesOf({ starts_on: "2027-03-18", ends_on: "2027-03-04" }, "Asia/Tokyo", NOW).error, /before the first/);
  for (const bad of ["next week", "2027-02-31"]) assert.match(dates.datesOf({ starts_on: bad }, "Asia/Tokyo", NOW).error, /starts_on is a day/);
});

test("it runs between its days and at no other time", () => {
  const a = { trigger_type: "scheduled", ...dates.datesOf({ starts_on: "2027-03-04", ends_on: "2027-03-18" }, "Europe/London", NOW) };
  assert.equal(dates.notYet(a, NOW), true);
  assert.equal(dates.notYet(a, Date.parse("2027-03-04T00:00:01Z")), false);
  assert.equal(dates.over(a, Date.parse("2027-03-18T20:00:00Z")), false);
  assert.equal(dates.over(a, Date.parse("2027-03-19T00:00:00Z")), true);
  assert.equal(dates.over({ trigger_type: "event", expires_at: "2020-01-01" }), false, "a watch ends its own way");
  const runner = read("lib/automations.js");
  assert.match(runner, /cron\.schedule\(automation\.trigger_cron, async \(\) => \{\n[^\n]*\n\s*if \(routineDates\.notYet\(automation\) \|\| routineDates\.over\(automation\)\) return;/);
  assert.match(runner, /if \(routineDates\.over\(a\)\) \{\n[^\n]*update\(\{ status: "expired"[^\n]*\n[^\n]*\n\s*continue;/, "ended, it is taken off the clock and shows so");
  assert.match(read("migrations/110_routine_starts_at.sql"), /ADD COLUMN IF NOT EXISTS starts_at timestamptz;/);
});

test("changing a routine keeps its days unless they are what changed, in chat and on the dashboard", () => {
  const h = read("lib/tools/handlers.js");
  assert.match(h, /if \(!changes\.starts_on\) delete config\.starts_at;/);
  assert.match(h, /if \(changes\.ends_on\) Object\.assign\(config, \{ expires_at: built\.expiresAt,/);
  assert.match(h, /else if \(isWatch \|\| !kindChanged\) delete config\.expires_at;/);
  const put = read("webapp/server.js").split('app.put("/api/automations/:id"')[1].split("// Delete automation")[0];
  assert.match(put, /else delete changes\.expires_at;/);
  assert.match(put, /changes\.expires_at = null; if \(was\.status === "expired"\) changes\.status = "active";/);
  const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
  for (const n of ["automation_create", "automation_update"]) for (const k of ["starts_on", "ends_on"]) assert.ok(INTERNAL_TOOLS.find((t) => t.name === n).input_schema.properties[k], `${n} ${k}`);
});

test("a link that is a file is told from a page, and a picture is seen", async () => {
  const { readLinked } = require("../lib/file-from-link");
  assert.equal(await readLinked(Buffer.from("<!doctype html><p>Opening hours</p>"), "https://example.org/hours"), null);
  assert.equal(await readLinked(Buffer.from('{"open":true}'), "https://example.org/hours.json"), null);
  assert.equal(await readLinked(Buffer.alloc(0), "https://example.org/"), null);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  assert.equal((await readLinked(png, "https://example.org/map")).picture.mediaType, "image/png");
  const rtf = await readLinked(Buffer.from("{\\rtf1\\ansi Bin day is Tuesday\\par}"), "https://example.org/files/Bin%20days.rtf?v=2");
  assert.equal(rtf.name, "Bin days.rtf");
  assert.match(rtf.text, /Bin day is Tuesday/);
  const h = read("lib/tools/handlers.js");
  const c = h.slice(h.indexOf('case "web_fetch": {'), h.indexOf('case "currency_convert": {'));
  assert.ok(c.indexOf("readLinked(buffer, toolInput.url)") > 0 && c.indexOf("readLinked(buffer, toolInput.url)") < c.indexOf("readPage(body"), "before it is read as a page");
  assert.match(read("lib/http.js"), /resolve\(\{ statusCode: res\.statusCode, body, buffer: buf \}\);/);
});

test("a London journey says what it costs", () => {
  const h = read("lib/tools/handlers.js");
  const src = h.slice(h.indexOf("function fareOf(fare) {"), h.indexOf("// A file named by the wrong id"));
  const fareOf = new Function(src + "; return fareOf;")();
  assert.deepEqual(fareOf({ totalCost: 590, fares: [{ peak: 580, offPeak: 590 }] }), { adult_pay_as_you_go: "£5.90", peak: "£5.80", off_peak: "£5.90" });
  assert.deepEqual(fareOf({ totalCost: 175, fares: [{ peak: 175, offPeak: 175 }] }), { adult_pay_as_you_go: "£1.75" });
  assert.deepEqual(fareOf({ totalCost: 300, fares: [{ peak: 0, offPeak: 0 }] }), { adult_pay_as_you_go: "£3.00" });
  for (const none of [null, undefined, {}, { totalCost: 0 }]) assert.equal(fareOf(none), null);
});

test("rates are looked up, never remembered, and looking one up changes nothing", () => {
  const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
  assert.match(INTERNAL_TOOLS.find((t) => t.name === "currency_convert").description, /never work one out from a rate you remember/);
  assert.ok(require("../lib/read-only-tools").READ_ONLY_TOOLS.has("currency_convert"));
  assert.ok(require("../lib/task-tools").SAFE_READS.has("currency_convert"));
});

test("an attachment opens without its source, and by its name when the id was mistyped", () => {
  const d = read("lib/services/data-access.js");
  assert.match(d, /if \(!source && message_id\) \{\n[^\n]*\.eq\("user_id", userId\)\.eq\("external_id", String\(message_id\)\)/, "only from the person's own messages");
  assert.match(d, /if \(!attData\?\.data && filename\) \{/);
  const src = d.slice(d.indexOf("async function gmailFileNamed("), d.indexOf("async function attachmentBytes("));
  const named = new Function(src + "; return gmailFileNamed;")();
  const asked = [];
  const api = async (m, url) => { asked.push(url); return /attachments/.test(url) ? { data: "AAAA" } : { payload: { parts: [{ filename: "" }, { parts: [{ filename: "Quote.pdf", body: { attachmentId: "good" } }, { filename: "logo.png", body: { attachmentId: "logo" } }] }] } }; };
  return named(api, "m1", "quote.pdf", null).then(async (r) => {
    assert.equal(r.data, "AAAA");
    assert.match(asked[1], /attachments\/good$/);
    assert.equal(await named(api, "m1", "other.pdf", null), null, "never another file in its place");
  });
});

test("the skill writer is told what is built in, so a tool is never written down as a skill", () => {
  const prompt = require("../lib/skill-learning").reviewPrompt({ request: "x", recent: [], steps: [], reply: "y", asked: false, learned: [], others: [], loaded: [] });
  const list = prompt.slice(prompt.indexOf("WHAT CLOSEDHAND'S TOOLS ALREADY DO:"), prompt.indexOf("SKILLS CLOSEDHAND LEARNED"));
  for (const n of ["document_edit: Fill in, sign", "gmail_draft_update: ", "automation_create: ", "page_send_file: "]) assert.ok(list.includes("\n" + n), n);
  assert.match(prompt, /- anything a tool in the list below does itself/);
  assert.ok(list.length < 26000, `the list is ${list.length} characters`);
});
