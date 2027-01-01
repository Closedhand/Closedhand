// The chat's instructions stay as they were sent while their cache is warm,
// and what changed since is told with the message (lib/prompt-steady.js).
// A fact pinned or a file left on the sandbox computer between messages had
// the next message store the whole conversation again: 130,000 tokens at the
// hour's write price, at the start of most messages of a day.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const steady = require("../lib/prompt-steady");

const BEFORE = "You are Closedhand, Robin's personal AI.\nSEARCHING:\n- Start with the user's words.\nFILE AWARENESS: check the sandbox computer.\nYou have 3 items on your sandbox computer (3 data files).\n\nWHAT YOU KNOW ABOUT ROBIN:\nRobin's partner is Ana Fixture.\nRobin runs Sample Loaf.";
const AFTER = BEFORE.replace("You have 3 items on your sandbox computer (3 data files).", "You have 4 items on your sandbox computer (4 data files).").replace("Robin's partner is Ana Fixture.", "Robin's partner is Bea Fixture.");

test("the instructions as first sent are kept while warm, and what changed rides with the message", () => {
  const key = "u-steady-1:full", t0 = Date.parse("2026-12-01T09:00:00Z");
  const first = steady.steady(key, BEFORE, t0);
  assert.deepEqual([first.text, first.changed, first.kept], [BEFORE, "", false]);
  const same = steady.steady(key, BEFORE, t0 + 60000);
  assert.equal(same.text, BEFORE, "unchanged, unchanged");
  const later = steady.steady(key, AFTER, t0 + 20 * 60000);
  assert.equal(later.text, BEFORE, "the start of the request stays as cached");
  assert.equal(later.kept, true);
  assert.equal(later.changed, "UPDATED SINCE YOUR INSTRUCTIONS WERE SET (these hold now; where they differ from your instructions above, follow these):\nYou have 4 items on your sandbox computer (4 data files).\nRobin's partner is Bea Fixture.\nNo longer true:\n- You have 3 items on your sandbox computer (3 data files).\n- Robin's partner is Ana Fixture.");
  assert.deepEqual(later.parts.sort(), ["FILE AWARENESS", "WHAT YOU KNOW ABOUT ROBIN"], "the log names the parts that changed, never what they say");
  assert.equal(steady.current(key, t0 + 21 * 60000), BEFORE, "what keep-ready keeps warm");
});

test("a cache gone cold, or a change too large to tell, sends the instructions afresh", () => {
  const key = "u-steady-2:full", t0 = Date.parse("2026-12-01T09:00:00Z");
  steady.steady(key, BEFORE, t0);
  const cold = steady.steady(key, AFTER, t0 + steady.KEEP_MS + 1000);
  assert.deepEqual([cold.text, cold.changed, cold.why], [AFTER, "", "cold"]);
  steady.steady(key, AFTER, t0 + steady.KEEP_MS + 2000);
  const huge = AFTER + "\n" + Array.from({ length: 200 }, (_, i) => `- A new preference number ${i} that the person set on the dashboard.`).join("\n");
  const large = steady.steady(key, huge, t0 + steady.KEEP_MS + 3000);
  assert.deepEqual([large.text, large.why], [huge, "large"]);
  // A ping that read it keeps it warm.
  const k3 = "u-steady-3:full";
  steady.steady(k3, BEFORE, t0);
  steady.touch(k3, t0 + 55 * 60000);
  assert.equal(steady.steady(k3, AFTER, t0 + 100 * 60000).text, BEFORE, "read by keep-ready at 55 minutes, still warm at 100");
  assert.equal(steady.current(k3, t0 + 200 * 60000), null);
  assert.equal(steady.KEEP_MS, 58 * 60 * 1000, "under the hour the cache lasts, past keep-ready's 55 minutes");
});

test("the chat sends the kept instructions, the note with the message, and keep-ready keeps the same ones warm", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const st = require\("\.\/prompt-steady"\)\.steady\(`\$\{userId\}:\$\{social \? "quick" : "full"\}`, social \? buildQuickSystemPrompt\(\) : buildSystemPrompt\(\)\);\n\s+systemText = st\.text;\n\s+steadyNote = st\.changed;/);
  assert.ok(engine.includes('buildVolatileSystemTail(userMessage || "", contextInjection || "", macHowTo(userMessage, conversation) + (steadyNote ? "\\n\\n" + steadyNote : "")'), "told with the message, after the cached part");
  assert.ok(engine.includes('buildQuickTail(userMessage || "") + (steadyNote ? "\\n\\n" + steadyNote : "")'));
  assert.match(engine, /text: require\("\.\/prompt-steady"\)\.current\(`\$\{userId\}:full`\) \|\| buildSystemPrompt\(\), cache_control/, "keep-ready keeps warm what the next message sends");
  assert.match(read("lib/keep-ready.js"), /require\("\.\/prompt-steady"\)\.touch\(`\$\{userId\}:full`\);/);
  assert.match(engine, /console\.log\(`\[prompt\] instructions kept as sent; \$\{st\.lines\} line\(s\) changed since \(\$\{st\.parts\.join\(", "\)\}\), told with the message`\)/, "the log says which part keeps changing");
});
