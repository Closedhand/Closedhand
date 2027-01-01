// A routine someone asked for is set up and said, never put to them as a
// question; one a run came up with is, in words they can read. "Tell me
// whenever a table comes up" once came back as a card with a cron line and
// Closedhand's own working instructions on it. Invented data.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", p), "utf8");
const stub = (rel, exports) => { const key = require.resolve(rel); require.cache[key] = { id: key, filename: key, loaded: true, exports }; };

let answer = true, words = null;
const checks = [], written = [];
stub("../lib/asked-for-change", { askedForChange: async (q) => { checks.push(q); return answer; } });
stub("../lib/plain-change", { ...require("../lib/plain-change"), plainWords: async (q) => { written.push(q); return words; } });
const { cronWords } = require("../lib/cron-words");
const gate = require("../lib/send-gate");
const cards = require("../lib/confirm-card");

test("a timetable reads as a person would say it", () => {
  for (const [line, said] of Object.entries({
    "*/30 8-22 * * *": "every 30 minutes, from 08:00 to 22:30",
    "0 8 * * *": "every day at 08:00",
    "30 7 * * 1-5": "Monday to Friday at 07:30",
    "0 9 * * 1": "every Monday at 09:00",
    "0 10 * * 0,6": "Saturday and Sunday at 10:00",
    "0 9 * * mon,wed": "Monday and Wednesday at 09:00",
    "0 9,18 * * *": "every day at 09:00 and 18:00",
    "0 * * * *": "every hour",
    "0 9-17 * * 1-5": "every hour, from 09:00 to 17:00, Monday to Friday",
    "0 9 1 * *": "on the 1st of every month at 09:00",
    "0 9 25 12 *": "every year on 25 December at 09:00",
    "0 9 1-15 1 *": "on the 1st to 15th of January at 09:00",
  })) assert.equal(cronWords(line), said, line);
  for (const bad of ["", "soon", "99 8 * * *", null]) assert.equal(cronWords(bad), "", "never the line itself");
});

const TABLE = { name: "Marrow & Vine table check", cron_expression: "*/30 8-22 * * *", prompt: "Load https://book.example/?date=YYYY-MM-DD in the headless browser for each date and say when a table is free." };

test("asked for in their own words, it is not asked about", async () => {
  answer = true; checks.length = 0;
  const said = "tell me whenever a table for 2 comes up at Marrow & Vine";
  assert.equal(await gate.lastingAsk({ userId: "u1", store: {}, toolName: "add_schedule", input: TABLE, said, earlier: ["hi"] }), null);
  assert.equal(checks[0].userMessage, said);
  assert.equal(checks[0].whole, true, "its instructions are read to their end");
  assert.deepEqual(checks[0].earlier, ["hi"]);
  assert.equal(await gate.lastingAsk({ userId: "u1", store: {}, toolName: "add_schedule", input: { name: "Dentist", in_minutes: 30 }, said: "" }), null, "a single reminder lasts no longer than itself");
});

test("not asked for, or not known to be, it asks in plain words", async () => {
  words = { lead: "Checks Marrow & Vine for a free table and tells you when there is one.", details: [] };
  for (const a of [false, null]) {
    answer = a;
    const card = await gate.lastingAsk({ userId: "u1", store: {}, toolName: "add_schedule", input: TABLE, said: "what's on at Marrow & Vine?" });
    assert.equal(card, '**Set up the routine "Marrow & Vine table check"**\nChecks Marrow & Vine for a free table and tells you when there is one.\n\n**Runs:** every 30 minutes, from 08:00 to 22:30\n\nReply "yes" to set it up, or "no" to leave it.');
  }
  assert.ok(!("cron_expression" in written.at(-1).input), "the words are written from what it does, not its cron line");
  checks.length = 0; answer = true;
  assert.ok(await gate.lastingAsk({ userId: "u1", store: {}, toolName: "add_schedule", input: TABLE, said: "" }), "with no words of theirs, it asks");
  assert.equal(checks.length, 0);
  words = null;
  assert.match(await gate.lastingAsk({ userId: "u1", store: {}, toolName: "add_schedule", input: TABLE }), /> Load https:\/\/book\.example/, "without the words, what it would do stands whole");
});

// "Change my table watch to open this page" went to the background, which worked
// the change out for ten minutes and was then refused the tool (2026-12-22).
test("a change to a routine they asked for is made from a job too; one something suggested is asked about", async () => {
  const change = { name: "marrow-vine-table-check", prompt: "Open https://book.example/marrow-vine for each date in turn." };
  words = { lead: "Checks each date by itself.", details: [] };
  answer = true;
  assert.equal(await gate.lastingAsk({ userId: "u1", store: {}, toolName: "automation_update", input: change, said: "change the Marrow & Vine routine to open each date in turn" }), null);
  answer = false;
  assert.match(await gate.lastingAsk({ userId: "u1", store: {}, toolName: "automation_update", input: change, said: "what does that page say?" }), /^\*\*Change the routine "[^"]+"\*\*[\s\S]*Reply "yes" to change it/);
});

// A job set to switch a routine on at 7am was refused the tool and the routine
// never ran (2026-12-17).
test("a job switches a routine on or off when they asked, and asks when they did not", async () => {
  for (const [toolName, way] of [["automation_resume", "on"], ["automation_pause", "off"]]) {
    const ask = (said) => gate.lastingAsk({ userId: "u1", store: {}, toolName, input: { name: "marrow-vine-table-check" }, said });
    answer = true;
    assert.equal(await ask(`switch ${way} the Marrow & Vine check`), null, toolName);
    const card = `**Switch ${way} the routine "Marrow vine table check"**\n\nReply "yes" to switch it ${way}, or "no" to leave it.`;
    assert.equal(await ask(""), card);
    answer = false;
    assert.equal(await ask("what does that page say?"), card);
  }
});

// A table was booked, and the watch that had found it was then asked about
// twice before it stopped (2026-12-23).
test("a job stops a routine unasked only when what they asked for settles it, judged without anything it read", async () => {
  const done = require("../lib/routine-done"), asked = [];
  let settled = true, routine = { name: "marrow-vine-table-check", description: "Watches for a free table", trigger_human_schedule: "Every 30 minutes", task_prompt: "Say when a table is free." };
  require("../lib/asked-for-change").yesOrNo = async (user, store, system, content) => { asked.push({ system, content }); return settled; };
  stub("../lib/automations-store", { getAutomationByName: async (user, name) => (routine && name === routine.name ? routine : null) });
  const stop = (over = {}) => gate.lastingAsk({ userId: "u1", store: {}, toolName: "automation_pause", input: { name: "marrow-vine-table-check" }, said: "Book the Friday table at Marrow & Vine", settles: true, ...over });
  answer = false;
  assert.equal(await stop(), null);
  assert.equal(asked[0].system, done.SYSTEM);
  assert.match(asked[0].content, /^What the person asked for: Book the Friday table[\s\S]*marrow-vine-table-check\nWatches for a free table\nRuns: Every 30 minutes\nIts instructions: Say when a table is free\.$/);
  const card = /^\*\*Switch off the routine "Marrow vine table check"\*\*/;
  for (const no of [false, null]) { settled = no; assert.match(await stop(), card, "not settled, or not known to be: asked about"); }
  settled = true; asked.length = 0;
  assert.match(await stop({ settles: false }), card, "a routine's own run can't");
  assert.match(await stop({ toolName: "automation_resume" }), /Switch on/, "nor is one switched on this way");
  assert.match(await stop({ said: "" }), card, "nor with no words of theirs");
  assert.equal(asked.length, 0);
  routine = null;
  assert.match(await stop(), card);
  assert.match(read("lib/agents.js"), /said: handed \? goal : "", settles: !!handed,/);
  assert.doesNotMatch(read("lib/send-gate.js").match(/const lasting = await lastingAsk\([^\n]*/)[0], /settles/);
});

test("a job takes only the chat's own request as their words, and may make or change a routine", () => {
  const agents = read("lib/agents.js");
  assert.match(agents, /sendGate\.lastingAsk\(\{[^\n]*said: handed \? goal : ""/);
  assert.match(agents, /const handed = currentTask\?\.runtime\?\.request;/);
  const excluded = agents.match(/const EXCLUDED_TOOLS = new Set\(\[([\s\S]*?)\]\)/)[1];
  for (const name of ["automation_create", "automation_update", "automation_pause", "automation_resume"]) assert.ok(!excluded.includes(`"${name}"`), name);
  for (const name of ["automation_delete", "skill_manage"]) assert.ok(excluded.includes(`"${name}"`), name);
});

test("a change through a service's API is said in words; a delete keeps its address", async () => {
  words = { lead: "Adds Supper club to your calendar.", details: ["Friday 12 March, 19:00"] };
  const post = { method: "POST", service: "google", url: "https://www.googleapis.com/calendar/v3/calendars/primary/events", body: {} };
  assert.equal(await cards.plainTaskCard("api_request", post, {}), '**Add something new to your Google account**\nAdds Supper club to your calendar.\n\n- Friday 12 March, 19:00\n\nReply "yes" to let it, or "no" to stop it.');
  assert.match(await cards.plainTaskCard("api_request", { ...post, method: "DELETE" }, {}), /DELETE www\.googleapis\.com/);
  assert.equal(await cards.plainTaskCard("api_request", { ...post, method: "GET" }, {}), null);
  words = null;
  assert.match(await cards.plainTaskCard("api_request", post, {}), /POST www\.googleapis\.com/);
});

test("cards name what they are about", () => {
  assert.match(cards.taskChangeCard("gcal_delete_event", { event_name: "Dentist" }), /^\*\*Delete the calendar event "Dentist"\*\*/);
  assert.match(cards.taskChangeCard("delegate_email_thread", { participants: ["ana@kestrel.example"], purpose: "Agree a day" }), /^\*\*Answer ana@kestrel\.example by email for seven days\*\*[\s\S]*Agree a day/);
  assert.match(cards.taskChangeCard("automation_delete", { name: "oil-monitor" }), /^\*\*Delete the routine "Oil monitor"\*\*/);
  assert.match(cards.taskChangeCard("skill_manage", { action: "install", url: "https://skills.example/a" }), /^\*\*Install a skill\*\*/);
  assert.equal(cards.taskChangeCard("skill_manage", { action: "list" }), null);
  assert.match(cards.taskChangeCard("file_search_folders", { action: "remove", path: "Taxes" }), /^\*\*Remove "Taxes"/);
  assert.equal(cards.taskChangeCard("file_search_folders", { action: "list" }), null);
});
