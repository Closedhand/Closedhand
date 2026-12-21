// What Closedhand writes for someone holds what is for them, not what the
// person said about it, and fits the kind of document it is
// (lib/for-the-reader.js). Invented people.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let answer = "", asked = [];
stub("../lib/llm", { getInternalClient: () => ({ client: {}, model: "test" }) });
stub("../lib/task-model", { modelCall: async (c, req) => { asked.push(req); if (answer instanceof Error) throw answer; return { content: [{ type: "text", text: answer }] }; } });
stub("../lib/model-wire", { responseText: (r) => r.content[0].text });
const { asides, takeOut, wordsOf } = require("../lib/for-the-reader");
const PAGE = "## Guests\n\n**Rosa Fixture (Ro)**, 41\n\nThe price is not mentioned here, as asked.";

test("only words really in it are sent back, whatever marks they stand in", async () => {
  answer = JSON.stringify({ found: [{ words: "The price is not mentioned here", why: "gives it away" }, { words: "Rosa Fixture (Ro)", why: "a nickname" }, { words: "words that are not there at all" }] });
  const found = await asides({ userId: "u1", name: "save_report", input: { content: PAGE }, recent: [{ role: "user", content: "Leave the price off" }, { role: "assistant", content: "ok" }] });
  assert.deepEqual(found.map((f) => f.words), ["The price is not mentioned here", "Rosa Fixture (Ro)"]);
  assert.match(asked.at(-1).messages[0].content, /Leave the price off/); assert.doesNotMatch(asked.at(-1).messages[0].content, /"ok"/);
  assert.match(takeOut(found), /left out without saying so there; if they should know, tell them in the chat/);
  // A note they asked to keep once went with the rest (2026-12-21).
  assert.match(takeOut(found), /Any of them the person asked to have there stays, word for word/);
});

test("nothing is held up: no answer, nothing found, or nothing written for a reader", async () => {
  for (const a of ["no idea", '{"found":[]}', new Error("timed out")]) { answer = a; assert.deepEqual(await asides({ userId: "u1", name: "gmail_create_draft", input: { body: PAGE } }), []); }
  const before = asked.length;
  assert.deepEqual(await asides({ userId: "u1", name: "search_cache", input: { query: PAGE } }), []);
  assert.deepEqual(await asides({ userId: "u1", name: "gmail_send", input: { body: "On my way!" } }), []);
  assert.equal(asked.length, before);
  assert.equal(wordsOf("agent_report_update", { edits: [{ old_text: "a", new_text: "b" }, { old_text: "c", new_text: "" }] }), "b\n\n", "an edit's new words");
});

test("pages, drafts and sends all pass it, in the chat and in a task, once each", () => {
  for (const f of ["engine", "agents"]) {
    const src = fs.readFileSync(path.join(__dirname, `../lib/${f}.js`), "utf8");
    assert.match(src, /asidesReturned \? \[\] : require\("\.\/for-the-reader"\)\.asides\(/, f);
    assert.match(src, /if \(asides\.length\) \{\n\s*asidesReturned = true;/, f);
  }
});
