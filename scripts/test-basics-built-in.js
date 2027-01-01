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

test("a document shared from a drive is fetched as the file, with the cookies set on the way and no sign-in", async () => {
  const { sharedFile, fetchFile } = require("../lib/file-from-link");
  const id = "1kQz7RmXvB4tLpW9nYc2HsJ6dEaUfG8oViN3bTqKxZ5M";
  for (const [link, file] of [
    ["https://1drv.ms/w/c/b71f0c22aa94de10/IQC8Rk?e=Tz8KpM", "https://1drv.ms/w/c/b71f0c22aa94de10/IQC8Rk?e=Tz8KpM&download=1"],
    ["https://hollis.sharepoint.com/:x:/s/Team/Eabc?e=1", "https://hollis.sharepoint.com/:x:/s/Team/Eabc?e=1&download=1"],
    ["https://www.dropbox.com/scl/fi/q8w2/plans.pdf?rlkey=m4x9&dl=0", "https://www.dropbox.com/scl/fi/q8w2/plans.pdf?rlkey=m4x9&dl=1"],
    [`https://docs.google.com/document/d/${id}/edit?usp=sharing`, `https://docs.google.com/document/d/${id}/export?format=docx`],
    [`https://docs.google.com/spreadsheets/u/0/d/${id}/edit#gid=0`, `https://docs.google.com/spreadsheets/d/${id}/export?format=xlsx`],
    [`https://drive.google.com/file/d/${id}/view`, `https://drive.google.com/uc?export=download&id=${id}`],
    ["https://hollis.sharepoint.com/sites/Team", null], ["https://docs.google.com/forms/d/e/1FAIpQLSd/viewform", null],
    ["https://1drv.ms.example.net/w/c/1", null], ["https://example.org/a.pdf", null], ["not a link", null]]) assert.equal(sharedFile(link), file, link);

  const asked = [], reply = (status, headers, body, cookies = []) => ({ status, ok: status < 300, headers: { get: (k) => headers[k] ?? null, getSetCookie: () => cookies }, arrayBuffer: async () => Buffer.from(body || "") });
  const got = await fetchFile("https://1drv.ms/w/c/1/IQ?e=2", { fetch: async (url, opts) => {
    asked.push([new URL(url).hostname, opts.headers.Cookie || "", !!opts.headers["User-Agent"]]);
    if (url.startsWith("https://1drv.ms/")) return reply(302, { location: "https://drive.example.net/in" }, "", ["short=1"]);
    if (url.endsWith("/in")) return reply(302, { location: "https://files.example.net/lease.docx" }, "", ["pass=abc; Domain=.example.net; Secure", "own=1", "bad=1; Domain=net", "other=1; Domain=example.org"]);
    return reply(200, { "content-type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }, "PK");
  } });
  assert.equal(got.name, "file.docx");
  assert.deepEqual(asked, [["1drv.ms", "", true], ["drive.example.net", "", true], ["files.example.net", "pass=abc", true]], "each cookie only to the site that set it");
  const jar = require("../lib/redirect-cookies").jar();
  jar.take(["a=1", "b=2; Secure"], "https://example.net/");
  assert.equal(jar.for("https://example.net/x"), "a=1; b=2");
  assert.equal(jar.for("http://example.net/x"), "a=1");
  assert.equal(jar.for("https://www.example.net/"), "", "a cookie with no domain is that one address's");

  // Its page asking for a sign-in: the file from the link all the same, or null for the person to be asked.
  const { sharedInstead } = require("../lib/file-from-link"), tried = [];
  const open = async (url) => { tried.push(url); return reply(200, { "content-type": "application/pdf" }, "%PDF"); };
  const had = await sharedInstead([null, "https://onedrive.live.com/:w:/g/personal/1/IQ?e=2", "https://login.example.net/"], { fetch: open });
  assert.equal(had.mimeType, "application/pdf");
  assert.deepEqual(tried, ["https://onedrive.live.com/:w:/g/personal/1/IQ?e=2&download=1"]);
  assert.equal(await sharedInstead(["https://1drv.ms/w/1"], { fetch: async () => reply(200, { "content-type": "text/html" }, "Sign in") }), null, "one not shared with everyone");
  let busy = 0;
  const later = await fetchFile("https://1drv.ms/w/1", { waits: [1, 1], fetch: async () => (busy++ < 2 ? reply(503, {}, "") : reply(200, { "content-type": "application/pdf" }, "%PDF")) });
  assert.equal(later.mimeType, "application/pdf", "busy for a moment is asked again");
  await assert.rejects(fetchFile("https://1drv.ms/w/1", { waits: [1, 1], fetch: async () => reply(503, {}, "") }), /HTTP 503/);
  assert.equal(await sharedInstead(["https://example.org/a", null], { fetch: async () => assert.fail("asked") }), null);
  const b = read("lib/tools/handlers.js"), browse = b.slice(b.indexOf('case "sandbox_browse": {'), b.indexOf('case "agent_start": {'));
  assert.ok(browse.indexOf("sharedInstead([browseUrl, cameFrom, page.url])") < browse.indexOf("wall.openForPerson(userId, page.url)"), "before anyone is asked to sign in");
  assert.ok(browse.indexOf("cameFrom = engines.pageOf") < browse.indexOf("let answer = await sandboxBrowse"), "the page it was on, not the sign-in it landed on");

  const h = read("lib/tools/handlers.js"), c = h.slice(h.indexOf('case "web_fetch": {'), h.indexOf('case "currency_convert": {'));
  assert.ok(c.indexOf("if (sharedFile(toolInput.url))") < c.indexOf("await httpGet(toolInput.url"), "the file before the drive's page around it");
  assert.match(c, /attachment_id: id/, "kept, for the next step to work on");
  assert.match(read("lib/file-from-link.js"), /checkNames: get === globalThis\.fetch/, "every name on the way is still checked");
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

test("a script that goes to a shared file's link is told which tool opens it; other scripts are not", () => {
  const { scriptOnShared } = require("../lib/file-from-link");
  assert.match(scriptOnShared('curl -sIL "https://1drv.ms/w/c/abc/IQx?e=1&download=1"'), /web_fetch that link as it was sent.*Never fill in a sign-in page/);
  assert.match(scriptOnShared("import requests\nrequests.get('https://www.dropbox.com/scl/fi/abc/a.docx?dl=0')"), /web_fetch/);
  for (const code of ['curl https://example.org/data.csv', 'print("https://1drv.ms/w/1")', "", null]) assert.equal(scriptOnShared(code), null, String(code));
  assert.match(require("fs").readFileSync(require("path").join(__dirname, "../lib/tools/handlers.js"), "utf8"), /const shared = require\("\.\.\/file-from-link"\)\.scriptOnShared\(toolInput\.code\);\n\s*return shared \? \{ \.\.\.result, note: shared \} : result;/);
});
