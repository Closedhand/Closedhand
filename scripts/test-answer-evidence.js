// The check of a task's answer sees the parts of what was read that the
// answer rests on. It once saw only each result's start and end, called two
// messages quoted word for word made up, and had a right answer written three
// times over. All names invented.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { evidenceFrom, quotesChecked } = require("../lib/task-evidence");

const filler = (n, w) => Array.from({ length: n }, (_, i) => `{"id":"${w}${i}","text":"something else entirely ${w} ${i}"}`).join(",");
const read = (id, content) => [
  { role: "assistant", content: [{ type: "tool_use", id, name: "search_cache", input: { chat: "Rina" } }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: id, content }] }];
const chat = `{"results":[${filler(500, "a")},{"sender":"Rina","text":"I\u2019m gonna go tomorrow"},${filler(500, "b")},{"sender":"Rina","text":"The deposit is 4,150 euros"},${filler(500, "c")}]}`;
const messages = [...read("t1", chat), ...read("t2", `[${filler(900, "d")}]`)];
const ANSWER = `She said "I'm gonna go tomorrow", and the deposit is 4,150 euros.`;

test("what the answer quotes and states is in the evidence, from the middle of a long result", () => {
  const before = evidenceFrom(messages, 12000).map((e) => e.result).join("");
  assert.doesNotMatch(before, /gonna go tomorrow/, "its start and end alone leave it out");
  const now = evidenceFrom(messages, 12000, ANSWER);
  assert.match(now[0].result, /"sender":"Rina","text":"I\u2019m gonna go tomorrow"/, "with who said it, curly or straight");
  assert.match(now[0].result, /4,150 euros/);
  assert.match(now[0].result, /omitted material is not evidence of absence/);
  assert.ok(now[1].result.startsWith('[{"id":"d0"'), "every result keeps its start");
});

test("it stays within its room, and what fits is whole", () => {
  const size = evidenceFrom(messages, 12000, ANSWER).reduce((n, e) => n + e.result.length, 0);
  assert.ok(size < 14000, `${size}`);
  const many = Array.from({ length: 60 }, (_, i) => read(`m${i}`, `[${filler(80, `m${i}_`)}]`)).flat();
  assert.ok(evidenceFrom(many, 12000, ANSWER).reduce((n, e) => n + e.result.length, 0) < 18000);
  assert.equal(evidenceFrom(read("s", "short"), 12000, ANSWER)[0].result, "short");
});

test("whether a quote is real is looked up in everything read", () => {
  assert.deepEqual(quotesChecked(messages, `"I'm gonna go tomorrow." and "I handed it in on Tuesday"`), { found: ["i'm gonna go tomorrow"], not_found: ["i handed it in on tuesday"] });
  assert.deepEqual(quotesChecked([{ role: "user", content: "is it filled in or not" }], 'You asked "is it filled in or not"').found, ["is it filled in or not"], "the person's own words too");
  assert.deepEqual(quotesChecked(messages, "No quotes here"), { found: [], not_found: [] });
});

test("the check is given both, and doesn't fail a blank for being seen in part", () => {
  const v = fs.readFileSync(path.join(__dirname, "../lib/verification.js"), "utf8");
  assert.match(v, /evidenceFrom\(messages, undefined, output\)/);
  assert.match(v, /quotesChecked\(messages, output\)/);
  assert.match(v, /fails only when the evidence shows that it is there/);
});
