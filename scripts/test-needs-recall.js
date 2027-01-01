// Whether a message needs anything of the person's own is asked beside recall,
// and a clear no starts the reply without waiting for it (lib/needs-recall.js).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { whatItNeeds, SYSTEM } = require("../lib/needs-recall");

const answering = (text, seen = []) => ({
  internal: () => ({ client: {}, model: "m" }),
  modelCall: async (client, params, options) => { seen.push({ params, options }); if (text instanceof Error) throw text; return { content: [{ type: "text", text }] }; },
});

test("a clear yes, no or chat is read; anything else, or a failure, is none of them", async () => {
  const seen = [];
  assert.equal(await whatItNeeds({ userId: "u1", message: "what did Dana say about the van?", deps: answering("Yes", seen) }), "yes");
  assert.equal(await whatItNeeds({ userId: "u1", message: "write a haiku about rain", deps: answering("no.") }), "no");
  assert.equal(await whatItNeeds({ userId: "u1", message: "open Notepad and type hello", deps: answering("Do") }), "do", "a job they gave it");
  assert.equal(await whatItNeeds({ userId: "u1", message: "Cool thanks", deps: answering("Chat") }), "chat");
  assert.equal(await whatItNeeds({ userId: "u1", message: "x", deps: answering("maybe") }), null);
  assert.equal(await whatItNeeds({ userId: "u1", message: "x", deps: answering(new Error("timed out")) }), null, "a failed check waits for recall");
  const { params, options } = seen[0];
  assert.equal(params.effort, "fast", "reasoning off: a median of 1.1 s, against 2 s and up to 9 s with it on");
  assert.equal(params.max_tokens, 5);
  assert.equal(options.purpose, "needs-recall");
  assert.deepEqual(JSON.parse(params.messages[0].content), { message: "what did Dana say about the van?", last_reply: "(none)" });
  assert.match(SYSTEM, /Answer yes when it might, and when unsure\./);
  assert.match(SYSTEM, /Someone or something named without saying who or what it is may be in their life: yes, unless plainly famous\./, "\"who is Marco Ferri\" was taken as famous without it");
  assert.match(SYSTEM, /or a change to the last reply \(shorter, brighter, in another language\)/);
  assert.match(SYSTEM, /A yes, ok, sure or go ahead to anything the last reply offered, proposed or asked is never chat, and nor is a message that asks for anything, after thanks or not/, "\"sure\" to an offer was taken for chat 3 times in 3 without it");
  assert.match(SYSTEM, /Unsure, not chat\./);
});

test("the engine asks it beside recall, waits for recall unless it says no, and says it is looking only once it is", () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib/engine.js"), "utf8");
  assert.match(engine, /const needs = begun \? begun\.needs : startNeeds\(userId, userMessage, conversation\.slice\(0, -1\)\);/);
  assert.match(engine, /const skip = needs\.then\(\(said\) => \(said === "no" \|\| said === "chat" \? SKIPPED : new Promise\(\(\) => \{\}\)\)\);/, "only a clear no or chat stops the wait");
  assert.match(engine, /Promise\.race\(\[Promise\.all\(\[withinRecallBudget\(recall\.found\), pickedSoon\]\), skip\]\)/, "recall starts at once either way");
  assert.match(engine, /needs\.then\(\(said\) => \{ if \(\(said === "yes" \|\| said === "do"\) && !saidLooking\) soon = setTimeout\(sayLooking, 100, said === "do"\); \}\);/, "a line only once it is known what the message is");
  assert.match(engine, /opts\.onStatusEvent\(\{ type: "recall", job \}\)/);
  assert.doesNotMatch(engine, /\/\/ Say what this wait is: recall runs before the model sees the\n\s*\/\/ message, and the page used to call it "Generating response"\.\n\s*if \(opts\.onStatusEvent\) \{ try \{ opts\.onStatusEvent\(\{ type: "recall" \}\); \} catch \(e\) \{\} \}/, "no longer said before every reply");
});

// "Cool thanks" went with the whole thread and every tool: 96K tokens and
// 14 s before a one-line answer, under a 🤔 and "Thinking…".
test("a message wanting only a line of conversation gets the short reply: last few messages, no tools, the fast model", () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib/engine.js"), "utf8");
  assert.match(engine, /const verdict = got === SKIPPED \? await needs : await timing\.time\("check: chat", withinChatGrace\(needs\)\);\n\s*if \(verdict === "chat" && \(got === SKIPPED \|\| !\(await pickedSoon\)\) && !assistantAskedQuestion && !userMessage\.includes\("\?"\) && !fileData && !opts\.resume\) \{\n\s*isQuick = true;\n\s*messages = recentChat\(conversation\);\n\s*useModel = resolveUserModel\(userId, "fast"\);/, "never after Closedhand asked or offered, nor with a question of theirs");
  assert.match(engine, /let isQuick = /);
  assert.match(engine, /let useModel = /);
  // Decided before the prompt is built, so the short one is used, without tools.
  const decided = engine.indexOf("isQuick = true;\n");
  assert.ok(decided > 0 && decided < engine.indexOf("const social = isLight || isQuick;"));
  assert.match(engine, /if \(!isLight && !isQuick && iterationTools\.length > 0\) apiParams\.tools = iterationTools;/);
  assert.match(engine, /function recentChat\(conversation\) \{\n\s*const recent = conversation\.slice\(-4\);\n\s*while \(recent\.length > 0 && recent\[0\]\.role === "assistant"\) recent\.shift\(\);\n\s*return recent;\n\}/);
});

// "Cool thanks" went the full route again, 94K tokens and 10 s, when recall
// answered a moment before the check: the check is given a little longer.
test("when recall answers first, the check is given a moment more, and how long it took is logged", async () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib/engine.js"), "utf8");
  assert.match(engine, /const CHAT_CHECK_GRACE_MS = 1500;/);
  assert.match(engine, /needs\.then\(\(said\) => console\.log\(`\[needs\] \$\{said \|\| "no answer"\} in \$\{\(\(Date\.now\(\) - from\) \/ 1000\)\.toFixed\(1\)\}s`\)\);/);
  const vm = require("vm");
  const src = engine.slice(engine.indexOf("const CHAT_CHECK_GRACE_MS"), engine.indexOf("const otpGuard = require"));
  const box = { setTimeout, clearTimeout, Promise };
  vm.runInNewContext(src + "\nthis.grace = withinChatGrace;", box);
  const after = (ms, v) => new Promise((r) => setTimeout(() => r(v), ms));
  assert.equal(await box.grace(after(20, "chat")), "chat", "an answer inside the moment is taken");
  const t0 = Date.now();
  assert.equal(await box.grace(new Promise(() => {})), null, "one that never comes is not waited for past it");
  assert.ok(Date.now() - t0 < 1700);
});
