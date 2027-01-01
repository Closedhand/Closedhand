// A request plainly about mail, calendar, files, reminders or places gets those tools with its
// first model call, instead of spending a round trip looking them up.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const src = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
const start = src.indexOf("const TOOL_FAMILIES");
const end = src.indexOf("\n}\n", src.indexOf("function likelyOnDemandTools")) + 3;
// The kept set lives in lib/kept-tools.js, kept with the thread (scripts/test-kept-tools.js).
const box = { aboutTheirComputer: () => false, require: (name) => { if (name !== "./kept-tools") throw new Error(name); return require("../lib/kept-tools"); } };
vm.runInNewContext(src.slice(start, end) + "\nthis.likely = likelyOnDemandTools; this.kept = keptTools;", box);
const available = ["gmail_send", "gmail_reply", "gmail_create_draft", "gcal_create_event", "gcal_update_event", "drive_search", "drive_read", "outlook_send", "list_bookings", "booking_scan", "add_schedule", "list_schedules", "remove_schedule", "maps_search_places", "maps_directions", "maps_geocode"].map((name) => ({ name }));
const pick = (msg, convo = []) => [...box.likely(msg, convo, available)].sort();

test("mail, calendar and Drive requests load their tools up front", () => {
  assert.deepEqual(pick("Email sam@example.com about dinner"), ["gmail_create_draft", "gmail_reply", "gmail_send", "outlook_send"]);
  assert.deepEqual(pick("Add dinner to my calendar on Friday"), ["gcal_create_event", "gcal_update_event"]);
  assert.deepEqual(pick("Find my Google Doc about the menu"), ["drive_read", "drive_search"]);
});

test("reminders and places load their tools up front too", () => {
  assert.deepEqual(pick("also move the icloud reminder to 7am not 8"), ["add_schedule", "list_schedules", "remove_schedule"]);
  assert.deepEqual(pick("which hotel there is nearest the old market in Porto?"), ["maps_directions", "maps_geocode", "maps_search_places"]);
});

test("a follow-up keeps the tools the last turns used", () => {
  const convo = [{ role: "assistant", content: [{ type: "tool_use", name: "gcal_create_event", input: {} }] }];
  assert.deepEqual(pick("Move it to 7:30pm", convo), ["gcal_create_event", "gcal_update_event"]);
});

test("a question about what a background run found loads its saved result", () => {
  const tools = [{ name: "agent_report_read" }, { name: "agent_report_update" }, { name: "agent_status" }];
  assert.deepEqual([...box.likely("what did it find?", [], tools)].sort(), ["agent_report_read", "agent_report_update"]);
  assert.deepEqual([...box.likely("can you find the receipt", [], tools)], [], "finding something new is not about a run");
  assert.deepEqual([...box.likely("so what has the agent found", [], tools)].sort(), ["agent_report_read", "agent_report_update"]);
  assert.deepEqual([...box.likely("reword the report's second section", [], tools)].sort(), ["agent_report_read", "agent_report_update"]);
});

test("a short reply carries the subject of Closedhand's last message", () => {
  const convo = [{ role: "user", content: "write to Sam about dinner" }, { role: "assistant", content: "Here's a draft email to Sam: ... Want me to send it?" }];
  assert.deepEqual(pick("make it a bit warmer", convo), ["gmail_create_draft", "gmail_reply", "gmail_send", "outlook_send"]);
  assert.deepEqual(pick("Separately, what is the weather going to do on Saturday afternoon around Hampstead Heath for the picnic?", convo), [], "a long new message brings its own subject");
});

test("changing a setting loads the settings tools", () => {
  const tools = [{ name: "update_settings" }, { name: "pulse_toggle" }, { name: "pulse_check" }, { name: "gmail_send" }];
  assert.deepEqual([...box.likely("turn pulse off for the weekend", [], tools)].sort(), ["pulse_check", "pulse_toggle", "update_settings"]);
  assert.deepEqual([...box.likely("set quiet hours from 11pm", [], tools)].sort(), ["pulse_check", "pulse_toggle", "update_settings"]);
  assert.deepEqual([...box.likely("call me Sammy from now on", [], tools)].sort(), ["pulse_check", "pulse_toggle", "update_settings"]);
});

test("a file just sent brings the tools for files, whatever the words with it", () => {
  const tools = ["view_attachment", "list_attachments", "send_file", "document_edit", "qr_code"].map((name) => ({ name }));
  const FILES = ["document_edit", "list_attachments", "send_file", "view_attachment"];
  const sent = [{ role: "user", content: "[User uploaded file: att_1801000000001_1. club-form.pdf: a PDF] can you do this for me" }];
  assert.deepEqual([...box.likely("can you do this for me", sent, tools)].sort(), FILES);
  assert.deepEqual([...box.likely("and the second page", [...sent, { role: "assistant", content: "Here it is." }], tools)].sort(), FILES, "still about it a message later");
  assert.deepEqual([...box.likely("put those two PDFs together", [], tools)].sort(), FILES);
  assert.deepEqual([...box.likely("what's this QR code for?", [], tools)], ["qr_code"]);
  assert.match(src, /const asked = attachmentId \? `\[Kept as attachment_id \$\{attachmentId\}/, "the LLM is told the id of the file it is shown");
});

test("a sum of money in another currency, and work that repeats, load theirs", () => {
  const tools = ["currency_convert", "automation_create", "automation_list", "automation_update"].map((name) => ({ name }));
  const of = (words) => [...box.likely(words, [], tools)].sort();
  assert.deepEqual(of("How much is 240 dollars in pounds right now?"), ["currency_convert"]);
  assert.deepEqual(of("what's the euro at today"), ["currency_convert"]);
  assert.deepEqual(of("check the mixer's price every morning at 8"), ["automation_create"]);
  assert.deepEqual(of("tell me when the bakery replies"), ["automation_create"]);
  assert.deepEqual(of("move my news routine to 9"), ["automation_create", "automation_list", "automation_update"]);
  assert.deepEqual(of("I spent 240 dollars on it"), []);
  assert.deepEqual(of("lose four pounds"), []);
});

test("anything else leaves every tool on demand", () => {
  assert.deepEqual(pick("What's the weather like?"), []);
  assert.deepEqual(pick("Thanks!"), []);
});

test("only tools this person can use are ever loaded", () => {
  assert.deepEqual([...box.likely("send an email", [], [{ name: "outlook_send" }])], ["outlook_send"]);
});

test("tools a conversation loaded stay loaded, in the order loaded, so the provider's cached prompt still matches next turn", () => {
  const first = box.kept("u1", "t1");
  first.add("gcal_create_event"); first.add("gcal_update_event");
  const next = box.kept("u1", "t1");
  assert.equal(next, first, "the next turn starts from what this conversation loaded");
  next.add("gmail_send"); next.add("gcal_create_event");
  assert.deepEqual([...box.kept("u1", "t1")], ["gcal_create_event", "gcal_update_event", "gmail_send"], "a new one goes at the end, nothing moves");
  assert.equal(box.kept("u1", "t2").size, 0, "each conversation its own");
  assert.equal(box.kept("u2", "t1").size, 0, "each person their own");
  assert.match(src, /const loadedTools = keptTools\(userId, ctx\.activeThreadId\);\n\s*for \(const name of likelyOnDemandTools\(userMessage, conversation, getOnDemandInternalTools\(\)\)\) loadedTools\.add\(name\);/);
  assert.match(src, /const iterationTools = \[\.\.\.allTools\];[\s\S]{0,900}announced\.unannounced\(messages, loadedTools, iterationTools, defOf\)/, "each request announces them after the base tools, in that order (lib/announced-tools.js)");
  assert.match(src, /if \(block\.name === "get_tool_details" && !result\.error && result\.name\) \{\n\s*loadedTools\.add\(result\.name\);/, "one looked up mid-reply is kept too");
});
