// After a yes or a no, the turn carries on in the chat's own loop, from where
// the question was asked, with the held call's result. A loop of its own used
// to refuse anything else that needed a yes, even a read, so the model asked
// the person in its own words first and they were asked twice for each step:
// a draft sent from an alias took three questions and two "say send" lines.
// Through the chat's loop every check applies after a yes too, and the next
// step that needs one is put with its own card straight away.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

function loadConfirmation(pending) {
  const ran = [], asked = [], conversation = [];
  let typing = () => {};
  const ctx = { openQuestions: { u1: [pending] }, activePlatform: "web" };
  const deps = {
    "./browser-job": require("../lib/browser-job"), "./project-rules": require("../lib/project-rules"), "./asked-for-change": require("../lib/asked-for-change"), "./open-questions": require("../lib/open-questions"), "./sign-in-wall": { signInAnswer: () => null },
    "./context": ctx, "./storage": { saveStore() {} }, "./conversation": { getConversation: () => conversation },
    "./tools/handlers": { saidYes: () => {}, handleInternalTool: async (name, input) => { ran.push([name, input]); return { success: true, draft_id: "r-draft-1" }; } },
    "./mcp": { callMCPTool: async () => { throw new Error("not an MCP tool"); } },
    "./spend-guard": { ledgerUpdate: async () => {}, orderLeft: () => "" }, "./messaging": { sendTyping() { typing(); } },
    "./confirmation-lifetime": require("../lib/confirmation-lifetime"),
    "./engine": { ask: async (...args) => { asked.push(args); return "Sent from ana@harbour.test."; } },
  };
  const context = { module: { exports: {} }, console: { log() {} }, Date, JSON, require: (name) => { if (name === "./japanese-answer") return require("../lib/japanese-answer"); if (!(name in deps)) throw Error(name); return deps[name]; } };
  vm.runInNewContext(read("lib/confirmation.js"), context);
  return { ...context.module.exports, ctx, ran, asked, conversation, typing: (fn) => { typing = fn; } };
}

const held = () => ({
  askedAt: Date.now(), toolName: "gmail_send_draft", toolUseId: "tu-2", isInternal: true,
  toolInput: { draft_id: "r-draft-1", _userId: "u1", _chatId: "self", _platform: "whatsapp_linked" },
  request: "Send it from ana@harbour.test please",
  messages: [
    { role: "user", content: "Send it from ana@harbour.test please" },
    { role: "assistant", content: [{ type: "tool_use", id: "tu-1", name: "gmail_draft_update", input: { draft_id: "r-draft-1", from: "ana@harbour.test" } }, { type: "tool_use", id: "tu-2", name: "gmail_send_draft", input: { draft_id: "r-draft-1" } }] },
  ],
  otherToolResults: [{ type: "tool_result", tool_use_id: "tu-1", content: "{\"success\":true}" }],
});

test("a yes runs the held call and the chat carries on from there", async () => {
  const c = loadConfirmation(held());
  const reply = await c.handleConfirmation("u1", "self", "Yes", { onStatusEvent() {} });
  assert.equal(reply, "Sent from ana@harbour.test.");
  assert.deepEqual(c.ran.map(([name, input]) => [name, input.draft_id]), [["gmail_send_draft", "r-draft-1"]]);
  assert.deepEqual(c.ctx.openQuestions.u1, []);
  const [[userId, request, file, chatId, deep, opts]] = c.asked;
  assert.deepEqual([userId, request, file, chatId, deep], ["u1", "Send it from ana@harbour.test please", null, "self", false], "the request it was working on");
  assert.equal(opts.platform, "whatsapp_linked", "back to the chat it was asked in");
  assert.equal(typeof opts.onStatusEvent, "function", "progress lines still show");
  assert.equal(opts.resume.said, "Yes, go ahead.");
  const last = opts.resume.messages.at(-1);
  assert.equal(opts.resume.messages.length, 3);
  assert.equal(last.content.map((b) => b.tool_use_id).join(" "), "tu-1 tu-2", "every call of that step has its result");
  assert.match(last.content[1].content, /"success":true/);
});

test("a no carries on too, with the held call marked declined and not run", async () => {
  const c = loadConfirmation(held());
  await c.handleConfirmation("u1", "self", "no thanks");
  assert.equal(c.ran.length, 0);
  const opts = c.asked[0][5];
  assert.equal(opts.resume.said, "No, cancel that.");
  assert.match(opts.resume.messages.at(-1).content[1].content, /"declined":true[\s\S]*The person said no/);
});

test("a plain no to paying ends the paying in what follows, one that says how else does not", async () => {
  for (const [said, spend, ends] of [["No", { ledgerId: null }, true], ["no thanks", { ledgerId: null }, true], ["No, use my other card", { ledgerId: null }, false], ["No", null, false]]) {
    const c = loadConfirmation({ ...held(), spend });
    await c.handleConfirmation("u1", "self", said);
    if (c.asked[0]) assert.equal(c.asked[0][5].resume.noSpend, ends, said);
    else assert.equal(ends, false, said);
  }
  const engine = require("node:fs").readFileSync(require.resolve("../lib/engine"), "utf8");
  assert.match(engine, /if \(intent && opts\.resume\?\.noSpend\) \{[\s\S]{0,200}spendGuard\.SAID_NO[\s\S]{0,60}continue;/);
});

// "No" once took 18 s, under "Thinking…", to say "Left them alone". Its line
// now goes at once, and the chat carries on quietly, saying more only if the
// message asked for more: deciding that elsewhere dropped half of "What time
// is the dentist on Tuesday, and move it to Thursday".
test("a no to a card has its line at once, and the chat carries on told so", async () => {
  const c = loadConfirmation(held());
  assert.equal(c.noLine("u1", "No"), "OK, not sent.", "a send");
  assert.equal(c.noLine("u1", "yes"), null);
  assert.equal(c.noLine("u1", "what time is it?"), null);
  c.ctx.openQuestions.u1 = [{ ...held(), toolName: "bridge_files_delete", toolInput: { paths: ["/a/1.png", "/a/2.png"] } }];
  assert.equal(c.noLine("u1", "no thanks"), "OK, I've left them.");
  c.ctx.openQuestions.u1 = [{ ...held(), toolName: "gcal_update_event", toolInput: { event_id: "e1" } }];
  assert.equal(c.noLine("u1", "No"), "OK, I've left it.");
  for (const other of [{ isAgent: true }, { kind: "sign_in" }, { askedAt: Date.now() - 2 * 86400000 }]) {
    c.ctx.openQuestions.u1 = [{ ...held(), ...other }];
    assert.equal(c.noLine("u1", "No"), null, "tasks, sign-ins and lapsed questions keep their own way");
  }
  c.ctx.openQuestions.u1 = [held()];
  let typed = 0;
  c.typing(() => typed++);
  await c.handleConfirmation("u1", "self", "No", { toldNo: "OK, not sent." });
  assert.equal(typed, 0, "carries on quietly");
  const opts = c.asked[0][5];
  assert.equal(opts.resume.told, "OK, not sent.");
  assert.match(opts.resume.messages.at(-1).content[1].content, /already been told so \(\\"OK, not sent\.\\"\)[\s\S]*otherwise reply with only \[\[nothing\]\]\./);
  assert.match(c.declinedNote(null), /otherwise say in a few words that you left it as it was\.$/, "a no not yet answered says so itself");

  const engine = read("lib/engine.js");
  assert.match(engine, /const told = noLine\(userId, String\(userMessage\), where\);\n\s*if \(told\) \{\n\s*try \{ opts\.onStatusEvent\?\.\(\{ type: "quiet" \}\); \} catch \(_\) \{\}\n\s*await require\("\.\/quick-answer"\)\.say\([^\n]*userId, told\)[^\n]*\n\s*turnOpts\.toldNo = told;/);
  assert.ok(engine.indexOf("turnOpts.toldNo = told;") < engine.indexOf("const confirmResult = await handleConfirmation("), "sent before the chat carries on");
  assert.match(engine, /if \(opts\.resume\?\.told\) finalText = finalText\.replace\(\/\\\[\\\[nothing\\\]\\\]\/g, ""\)\.trim\(\);\n\s*const toldOnly = !finalText && !!opts\.resume\?\.told;\n\s*if \(toldOnly\) finalText = opts\.resume\.told;\n\s*\/\/ The step after a held search[\s\S]{0,250}\/\/ Retry up to 2 times/, "nothing more is not retried");
  assert.match(engine, /conversation\.push\(\{ role: "assistant", content: opts\.resume\?\.told && !toldOnly \? `\$\{opts\.resume\.told\}\\n\\n\$\{finalText\}` : finalText \}\);/, "the conversation keeps the line");
  assert.match(engine, /return toldOnly \? "" : finalText;/, "and it is not sent twice");
});

test("the chat's loop takes the turn up where it stopped", () => {
  const conf = read("lib/confirmation.js");
  assert.doesNotMatch(conf, /The user confirmed one action, not this one/, "no loop of its own refusing the next step");
  assert.doesNotMatch(conf, /llm\.messages\.create/);
  const engine = read("lib/engine.js");
  assert.match(engine, /const turnOpts = \{ \.\.\.opts, platform, fromPerson: true, queuedAt, runAt: Date\.now\(\), \.\.\.\(quickNote \? \{ quickNote \} : \{\}\) \};/);
  assert.match(engine, /const confirmResult = await handleConfirmation\(userId, chatId \|\| userId, String\(userMessage\), turnOpts\);/);
  assert.match(engine, /conversation\.push\(\{ role: "user", content: opts\.resume \? opts\.resume\.said : userMessage \}\);/, "the conversation records the answer");
  assert.match(engine, /messages\.push\(\.\.\.\(opts\.resume \? opts\.resume\.messages : carried \|\| require\("\.\/looked-up"\)\.withNotes\(userId, conversation\)\)\);/, "the turn as it stood");
  assert.match(engine, /const isLight = !fileData && !opts\.resume && /);
  assert.match(engine, /const isQuick = !fileData && !isLight && !opts\.resume && /);
  assert.match(engine, /for \(const m of opts\.resume\?\.messages \|\| \[\]\) \{[\s\S]{0,300}loadedTools\.add\(b\.name\);/, "tools unlocked before the question stay unlocked");
  // Anything but a yes or no drops the question, and the reply hears so.
  assert.match(engine, /turnOpts\.heldNote = await dropPending\(userId, "moved_on", where\);/);
  assert.match(engine, /macHowTo\(userMessage, conversation\) \+ \(steadyNote \? "\\n\\n" \+ steadyNote : ""\) \+ \(opts\.heldNote \? "\\n\\n" \+ opts\.heldNote : ""\)/);
  assert.match(read("lib/assistant-email.js"), /heldNote = await confirmations\.dropPending\(account\.user_id, 'moved_on', \{ platform: 'email', chatId: thread\.id \}\);[\s\S]*_noHandover: true, heldNote \}\);/, "in email too");
  const gate = engine.indexOf('const asked = require("./open-questions").add(ctx, userId, {');
  assert.match(engine.slice(gate, gate + 1000), /request: userMessage,/, "a held call remembers the request");
});
