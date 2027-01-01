// A calendar event moved as part of what the person asked is not asked about;
// one with other people in it is, as their calendars tell them.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const fake = (rel, exports) => { const p = path.join(root, "lib", rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let guests = 0, askedFor = true;
fake("tools/handlers.js", { eventNow: async () => { if (guests === "down") throw new Error("down"); return { title: "Dinner", guests }; } });
fake("asked-for-change.js", { askedForChange: async () => askedFor });
const gate = require("../lib/send-gate");

test("only a change to an event nobody else is in goes without a question", async () => {
  for (const tool of ["gcal_update_event", "outlook_cal_update_event", "caldav_update_event"]) {
    guests = 0; assert.equal(await gate.quietChange(tool, { event_id: "e1", start: "x" }), true, tool);
    guests = 2; assert.equal(await gate.quietChange(tool, { event_id: "e1", start: "x" }), false, "others are in it");
    guests = "down"; assert.equal(await gate.quietChange(tool, { event_id: "e1", start: "x" }), false, "guests unknown");
  }
  guests = 0;
  assert.equal(await gate.quietChange("outlook_cal_update_event", { event_id: "e1", attendees: "sam@example.com" }), false, "adding someone");
  for (const tool of ["gcal_delete_event", "gmail_send", "api_request"]) assert.equal(await gate.quietChange(tool, {}), false, tool);
});

test("a task or routine does it quietly only when it is what was asked", async () => {
  const go = (said) => gate.askedQuietly({ userId: "u1", store: {}, toolName: "gcal_update_event", input: { event_id: "e1" }, said });
  assert.equal(await go("Move the table to Thursday"), true);
  assert.equal(await go(""), false);
  for (askedFor of [false, null]) assert.equal(await go("What's on Friday?"), false, String(askedFor));
});

test("the event is read as its calendar has it, others in it counted, and the chat checks it was asked for", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /attendees\(self\)`/); assert.match(handlers, /filter\(\(a\) => !a\.self\)\.length/);
  assert.match(read("lib/services/caldav.js"), /guests: \(data\.match\(\/\^ATTENDEE\[;:\]\/gm\) \|\| \[\]\)\.length/);
  assert.match(read("lib/engine.js"), /const quietChange = needsConfirmation && !block\.later && \(justDone\.finishes\(block, messages, changeKinds\(userId\)\) \|\| await require\("\.\/send-gate"\)\.quietChange\(block\.name, block\.input\)\);\n\s*if \(quietChange\) needsConfirmation = false;/);
});
