// One card for a step: the changes in it that each wait for the person's yes
// go on the same card, numbered, and one yes does them all. Asked one by one,
// "clear my Friday" took six yeses, each with a round of the LLM between.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { together, body } = require("../lib/confirm-card");

const { shape } = require("../lib/confirm-card");
const DELETE = shape({ title: "Delete Google Calendar event: Pottery class", fields: [["When", "Fri 6 Mar, 18:00"]], reply: 'Reply "yes" to confirm, or "no" to cancel.' });
const RUN = shape({ title: "Run calendar_delete_event on office", fields: [["event_id", "ev_81"]], reply: 'Reply "yes" to go ahead, or "no" to skip it.' });
const SEND = require("../lib/send-gate").whatsappSendQuestion({ body: "Running ten minutes late" }, "Dana");

test("a single change keeps its card word for word", () => {
  assert.equal(together([DELETE]), DELETE);
  assert.equal(together([]), "");
});

test("several changes go on one card, numbered, each without its own question", () => {
  const card = together([DELETE, RUN, SEND]);
  assert.equal(card, '**3 things to do**\n\n1. **Delete Google Calendar event: Pottery class**\n\n**When:** Fri 6 Mar, 18:00\n\n2. **Run calendar_delete_event on office**\n\n**event_id:** ev_81\n\n3. **Send this WhatsApp message**\n\n**To:** Dana\n\n> Running ten minutes late\n\nReply "yes" to do all 3, or "no" to cancel them.');
  assert.equal((card.match(/Reply "yes"/g) || []).length, 1, "one question for the card");
  assert.equal(body(SEND).includes('Reply "yes"'), false);
});

function loadConfirmation(pending, fail = null) {
  const ran = [], asked = [];
  const ctx = { openQuestions: { u1: [pending] }, activePlatform: "web" };
  const deps = {
    "./browser-job": require("../lib/browser-job"), "./project-rules": require("../lib/project-rules"), "./open-questions": require("../lib/open-questions"), "./sign-in-wall": { signInAnswer: () => null },
    "./context": ctx, "./storage": { saveStore() {} }, "./conversation": { getConversation: () => [] },
    "./tools/handlers": { saidYes: () => {}, handleInternalTool: async (name, input) => { ran.push(["own", name, input.event_id]); return { success: true }; } },
    "./mcp": { callMCPTool: async (name, input) => { ran.push(["mcp", name, input.event_id]); if (fail === input.event_id) throw new Error("the server said no"); return { content: [{ type: "text", text: "deleted " + input.event_id }] }; } },
    "./spend-guard": { ledgerUpdate: async () => {} }, "./messaging": { sendTyping() {} },
    "./confirmation-lifetime": require("../lib/confirmation-lifetime"),
    "./engine": { ask: async (...args) => { asked.push(args); return "Done."; } },
  };
  const context = { module: { exports: {} }, console: { log() {} }, Date, JSON, Array, require: (name) => { if (!(name in deps)) throw Error(name); return deps[name]; } };
  vm.runInNewContext(read("lib/confirmation.js"), context);
  return { ...context.module.exports, ctx, ran, asked };
}

const change = (id, toolName, isInternal) => ({ toolName, toolUseId: "tu-" + id, isInternal, toolInput: { event_id: id, _userId: "u1", _chatId: "c", _platform: "web" } });
const card = () => {
  const batch = [change("a", "umcp_office_calendar_delete_event", false), change("b", "umcp_office_calendar_delete_event", false), change("c", "gcal_delete_event", true)];
  return { askedAt: Date.now(), ...batch[0], batch, request: "Clear my Friday", turnContext: "CTX",
    messages: [{ role: "user", content: "Clear my Friday" }, { role: "assistant", content: [] }],
    otherToolResults: [{ type: "tool_result", tool_use_id: "tu-read", content: "{}" }] };
};

test("one yes does every change on the card, in order, and the turn carries on with all their results", async () => {
  const c = loadConfirmation(card());
  assert.equal(await c.handleConfirmation("u1", "c", "yes"), "Done.");
  assert.deepEqual(c.ran, [["mcp", "umcp_office_calendar_delete_event", "a"], ["mcp", "umcp_office_calendar_delete_event", "b"], ["own", "gcal_delete_event", "c"]]);
  const opts = c.asked[0][5];
  assert.equal(opts.resume.messages.at(-1).content.map((b) => b.tool_use_id).join(" "), "tu-read tu-a tu-b tu-c");
  assert.equal(opts.resume.turnContext, "CTX");
  assert.deepEqual(c.ctx.openQuestions.u1, []);
});

test("the check on whom the request names carries on with it, so a yes does not ask the LLM again", async () => {
  const check = Promise.resolve({ who: "Bea", kind: "name", question: "Who's Bea to you?" });
  const c = loadConfirmation({ ...card(), askWho: check });
  await c.handleConfirmation("u1", "c", "yes");
  assert.equal(c.asked[0][5].resume.askWho, check, "the same check, not a new one");
  const engine = read("lib/engine.js");
  assert.match(engine, /let askWhoCheck = typeof opts\.resume\?\.askWho\?\.then === "function" \? opts\.resume\.askWho : null;/, "the carried-on turn starts with it");
  assert.match(engine, /turnContext,\n(?:\s*\/\/[^\n]*\n)*\s*askWho: askWhoCheck,/, "and the card's question holds it while it waits");
  assert.equal((engine.match(/if \(!askWhoCheck\) askWhoCheck = require\("\.\/ask-who"\)\.whoToAsk/g) || []).length, 2, "asked only where none is held");
});

test("one no declines them all and runs none", async () => {
  const c = loadConfirmation(card());
  await c.handleConfirmation("u1", "c", "no");
  assert.equal(c.ran.length, 0);
  const results = c.asked[0][5].resume.messages.at(-1).content.slice(1);
  assert.equal(results.length, 3);
  for (const r of results) assert.match(r.content, /"declined":true/);
});

test("one of several failing does not lose the others", async () => {
  const c = loadConfirmation(card(), "b");
  await c.handleConfirmation("u1", "c", "yes");
  assert.equal(c.ran.length, 3, "the one after the failure still runs");
  const results = c.asked[0][5].resume.messages.at(-1).content;
  assert.match(results[2].content, /the server said no/);
  assert.match(results[3].content, /"success":true/);
});

test("the chat collects a step's changes before it asks, and pauses whatever follows them", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /const cardBatch = \[\];\n\s+for \(const asked of response\.content\) \{/);
  assert.match(engine, /cardBatch\.push\(\{ block, card: [^\n]*spendPlan, outboundPlan, projectNews, sends \}\);[\s\S]{0,260}if \(alone\) break;\n\s+continue;/);
  assert.match(engine, /if \(needsConfirmation && alone && cardBatch\.length\) continue;/, "a payment or data leaving keeps a card of its own");
  assert.match(engine, /const alone = !!\(spendPlan \|\| outboundPlan \|\| browserSendAt \|\| browserPress \|\| block\.name === "delegate_email_thread"/);
  assert.ok(engine.indexOf("if (cardBatch.length) continue;\n\n") > 0 && engine.indexOf("if (cardBatch.length) continue;\n\n") < engine.indexOf("            if (isInternalTool(block.name)) {\n              // Something near them"), "nothing runs past a change that is waiting");
  assert.match(engine, /batch: cardBatch\.length > 1 \? cardBatch\.map\(held\) : null,/);
  assert.match(engine, /require\("\.\/confirm-card"\)\.together\(cardBatch\.map\(\(c\) => c\.card\)\)/);
});

test("a background job puts a step's connected-server actions on one card too, and one answer covers them", () => {
  const ask = (what) => shape({ title: `Run ${what} on office`, fields: [["event_id", "e1"]], reply: `Reply "yes" to go ahead, or "no" to skip it.` });
  const card = together([ask("calendar_delete_event"), ask("calendar_delete_event"), ask("contacts_delete_contact")]);
  assert.match(card, /^\*\*3 things to do\*\*\n\n1\. \*\*Run calendar_delete_event on office\*\*\n\n\*\*event_id:\*\* e1\n\n2\. \*\*Run calendar_delete_event/);
  assert.equal((card.match(/Reply "yes"/g) || []).length, 1);
  const agents = read("lib/agents.js");
  assert.match(agents, /if \(pendingSend\._plain && !sendAt\) \{ \(pendingSend\._with = pendingSend\._with \|\| \[\]\)\.push\(\{ block, question \}\); continue; \}/);
  assert.match(agents, /require\("\.\/confirm-card"\)\.together\(together\.map\(\(t\) => t\.question\)\)/);
  assert.match(agents, /batch: together \? together\.map\(\(t\) => \(\{ toolName: t\.block\.name, toolInput: t\.block\.input, toolUseId: t\.block\.id, isInternal: isInternalTool\(t\.block\.name\) \}\)\) : null,/);
  assert.match(agents, /if \(Array\.isArray\(pending\.batch\) && pending\.batch\.length\) \{[\s\S]{0,1400}if \(!approved\) return "OK, I won't do those\.";\s*return results\.some\(\(r\) => require\("\.\/task-evidence"\)\.resultFailed\(r\)\) \? "Not all of those went through\. I'm looking at why\." : "Done\.";/);
});

// What asks first in the chat asks first in a background task: a task once
// deleted a person's Gmail draft through the sandbox gateway without asking,
// as tasks paused only for sends, payments and new sites.
test("a task asks before a change the chat asks about", () => {
  const { taskChangeCard, together } = require("../lib/confirm-card");
  assert.equal(taskChangeCard("sandbox_gateway", { method: "DELETE", service: "google", url: "https://gmail.googleapis.com/gmail/v1/users/me/drafts/r-123" }),
    '**Delete something in your Google account**\nA task wants to do this.\n\n```\nDELETE gmail.googleapis.com/gmail/v1/users/me/drafts/r-123\n```\n\nReply "yes" to let it, or "no" to stop it.');
  assert.equal(taskChangeCard("sandbox_gateway", { method: "GET", url: "https://gmail.googleapis.com/x" }), null, "a read goes ahead");
  assert.equal(taskChangeCard("api_request", { method: "POST", url: "https://shop.myshopify.com/admin/api/graphql.json", body: { query: "{ products { id } }" } }), null, "a GraphQL read goes ahead");
  assert.match(taskChangeCard("api_request", { method: "POST", url: "https://shop.myshopify.com/admin/api/graphql.json", body: { query: "mutation { productDelete }" } }), /^\*\*Create or change something\*\*/);
  assert.match(taskChangeCard("gcal_delete_event", { summary: "Dentist" }), /^\*\*Delete the calendar event "Dentist"\*\*/);
  assert.match(taskChangeCard("disconnect_service", { service: "slack" }), /^\*\*Disconnect Slack\*\*/);
  assert.equal(taskChangeCard("gmail_draft_update", {}), null, "its own tools for drafts need no card");
  assert.match(together([taskChangeCard("gcal_delete_event", { summary: "A" }), taskChangeCard("gcal_delete_event", { summary: "B" })]), /^\*\*2 things to do\*\*/);
  const agents = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "agents.js"), "utf8");
  assert.match(agents, /const card = await require\("\.\/confirm-card"\)\.plainTaskCard\(block\.name, block\.input, \{ userId, store: userStore, conversation: messages \}\);\n\s*if \(card\) \{\n\s*if \(!pendingSend\) \{ pendingSend = block; pendingSend\._spendCard = card; pendingSend\._plain = true; continue; \}/);
});
