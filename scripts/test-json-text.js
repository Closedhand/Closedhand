// The JSON in an LLM's reply is read whatever the model wrapped it in: a
// sentence before or after it once had a whole bookings pass thrown away as
// "did not parse" (lib/json-text.js). Every reader of a model's JSON uses it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { jsonText } = require("../lib/json-text");

test("the JSON is found in the reply, however it was wrapped", () => {
  const bookings = [{ emailIndex: 0, kind: "hotel", title: "Harbour Inn, 2 nights" }];
  const plain = JSON.stringify(bookings);
  assert.deepEqual(JSON.parse(jsonText(plain)), bookings, "as it is");
  assert.deepEqual(JSON.parse(jsonText("```json\n" + plain + "\n```")), bookings, "in a fence");
  assert.deepEqual(JSON.parse(jsonText("Here are the confirmed bookings:\n" + plain + "\nThe other emails were marketing.")), bookings, "with a sentence either side");
  assert.deepEqual(JSON.parse(jsonText("Found one {as asked}:\n```json\n" + plain + "\n```\nDone.")), bookings, "fenced, with braces in the words around it");
  assert.deepEqual(JSON.parse(jsonText('Result: {"keep": true, "why": "a standing choice"} (checked)')), { keep: true, why: "a standing choice" }, "an object too");
  assert.deepEqual(JSON.parse(jsonText("  []  ")), [], "nothing found is still an answer");
  assert.deepEqual(JSON.parse(jsonText('Checked it.\n{"send": true, "problems": []}')), { send: true, problems: [] }, "an object holding a list is the object, not its list");
  assert.deepEqual(JSON.parse(jsonText('Two found: [{"a": 1}, {"b": 2}]')), [{ a: 1 }, { b: 2 }], "a list of objects is the list");
});

test("a reply with no JSON in it still fails to parse, as before", () => {
  assert.throws(() => JSON.parse(jsonText("I could not find any bookings in these emails.")));
  assert.equal(jsonText("```\nnot json\n```"), "not json", "the fence is taken off, so the caller's error says what came back");
});

test("every reader of a model's JSON goes through it", () => {
  const lib = path.join(__dirname, "..", "lib");
  const files = fs.readdirSync(lib).filter((f) => f.endsWith(".js") && f !== "json-text.js");
  for (const f of files) assert.doesNotMatch(fs.readFileSync(path.join(lib, f), "utf8"), /```\(\?:json\)\?/, `${f} strips a fence by itself`);
  for (const f of ["bookings.js", "claims-check.js", "facts-follow.js", "flights.js", "itinerary-check.js", "plans-off.js", "projects.js", "skill-learning.js", "verification.js"]) {
    assert.match(fs.readFileSync(path.join(lib, f), "utf8"), /require\("\.\/json-text"\)\.jsonText\(/, f);
  }
});
