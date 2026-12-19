// A reply that ran out of room, and the turn around it. A long answer was cut
// off at the output limit; asking again with more room waited three minutes
// for a connection, the lock's watchdog called the turn stalled while it was
// still working, the web chat got no word of it, and the cut-off reply landed
// minutes later ending mid-sentence inside an unclosed diagram.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const cut = require("../lib/cut-off");

test("a reply still cut off goes out marked, its open code block closed", () => {
  const out = cut.marked("What happens when you land\n\n```\nSpouse visa\n   |\nSalary for days worked in");
  assert.match(out, /Salary for days worked in\n```\n\nThat reply got cut off before the end\. Say "go on" and I'll finish it\.$/);
  assert.equal((out.match(/```/g) || []).length % 2, 0, "every code block closed");
  const closed = cut.marked("Here:\n```\na\n```\nand then the next thing");
  assert.equal((closed.match(/```/g) || []).length, 2, "a closed block is left as it is");
  assert.match(closed, /and then the next thing\n\nThat reply got cut off/);
  assert.equal(cut.marked(""), "", "nothing written, nothing added");
});

test("the engine marks a reply still cut off, and its second ask is progress", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(response\.stop_reason === "max_tokens" && finalText\) finalText = require\("\.\/cut-off"\)\.marked\(finalText\);/);
  assert.match(engine, /moreRoom\(response, apiParams, \(roomier\) => \{\n\s*try \{ require\("\.\/user-mutex"\)\.touchMutexProgress\(userId\); \} catch \(_\) \{\}\n\s*return llmClient\.messages\.create\(roomier/);
});

test("a stalled message is told in the chat it came from", () => {
  const context = read("lib/context.js");
  assert.match(context, /const chatId = options\.chatId \|\| module\.exports\.activeChatId;\n\s*const platform = options\.platform \|\| module\.exports\.activePlatform;/);
  assert.match(read("lib/web-chat-ws.js"), /\{ text, platform: "web", chatId: userId \}/, "the web chat says where its messages come from");
});
