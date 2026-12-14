const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

// Load just confirmationAnswer from lib/confirmation.js (its requires pull in the whole bot).
const src = fs.readFileSync(path.join(__dirname, "..", "lib", "confirmation.js"), "utf8");
const start = src.indexOf("const YES_CORE");
const end = src.indexOf("async function handleConfirmation");
const sandbox = { require: (m) => require(path.join(__dirname, "..", "lib", m)) };
vm.runInNewContext(src.slice(start, end) + "\nthis.confirmationAnswer = confirmationAnswer;", sandbox);
const answer = sandbox.confirmationAnswer;

test("a natural yes to a send confirmation counts as yes", () => {
  for (const reply of ["yes", "Yes.", "Yes, send it.", "yes please", "OK, go ahead!", "send it", "Do it", "yep", "y", "Sure", "Yes send this", "send that"]) {
    assert.equal(answer(reply), "yes", reply);
  }
});

test("a natural no counts as no", () => {
  for (const reply of ["no", "No.", "No thanks", "don't send it", "Do not send it", "cancel", "never mind", "not now", "n", "don't send this", "not that"]) {
    assert.equal(answer(reply), "no", reply);
  }
});

test("anything more than a plain answer is not an answer", () => {
  for (const reply of ["yes but change the subject", "send it to Sam instead", "send this to Sam instead", "yes no", "what does it say?", "", "ok but first check the date please"]) {
    assert.equal(answer(reply), null, reply);
  }
});

test("a WhatsApp reply to the question is read by what was written under the quote", () => {
  const card = '[replying to Closedhand\'s message: "Just to confirm, I\'m about to delete something in Google:\n\nPermanently delete ONE draft email (not a message, and nothing else in the mailbox).\n"Re: Sample Stock List" on robin@sample.example\n\nReply "yes" to confirm or "no" to can"]\n';
  assert.equal(answer(card + "Yes"), "yes");
  assert.equal(answer(card + "No thanks"), "no");
  assert.equal(answer(card + "yes but change the subject"), null);
});

test("a yes to a question asked in a project is answered in that project's conversation", () => {
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8");
  assert.match(engine, /projectId: askedIn && askedIn\.how !== "offer" \? askedIn\.id : null,/, "the gate records the project that asked");
  const gate = engine.slice(engine.indexOf("    const where = { platform, chatId: chatId || userId };"), engine.indexOf("// A message that waited while Closedhand was offline"));
  // The question this message answers, when it is one (or the one its number
  // picks after "Which one is that for?"), says the project.
  assert.match(gate, /const meant = openQuestions\.has\(ctx, userId\) \? require\("\.\/confirmation"\)\.meantBy\(userId, where\.chatId, String\(userMessage\), platform\) : \[\];/);
  assert.match(gate, /const askedIn = meant\.length === 1 \? meant\[0\]\.projectId : null;/);
  assert.match(gate, /const inProject = askedIn \? await projects\.openTurn\(userId, String\(userMessage\), \{ projectId: askedIn \}\)/);
  assert.ok(gate.indexOf("openTurn") < gate.indexOf("handleConfirmation(userId"), "opened before the answer is handled");
  assert.match(gate, /finally \{\n\s+if \(inProject\) await inProject\.close\(\)/, "and closed after, whatever the answer");
});

test("only a bare always approves a place for good", () => {
  assert.equal(answer("always"), "always");
  assert.equal(answer("Always."), "always");
  assert.equal(answer("yes always"), "yes");
});

// A yes is written and answered for what it was to: a yes to letting a
// command reach a site was written "Yes, send it." and answered "Sending it
// now." when nothing was being sent.
test("a yes says what it was to", () => {
  const box = {};
  vm.runInNewContext(src.slice(start, end) + "\nthis.yesTo = yesTo;", box);
  assert.equal(box.yesTo({ toolName: "gmail_send" }, "yes"), "send it");
  assert.equal(box.yesTo({ toolName: "sandbox_exec", outbound: { host: "cdn.example.com" } }, "yes"), "let it reach cdn.example.com");
  assert.equal(box.yesTo({ toolName: "sandbox_exec", outbound: { host: "cdn.example.com" } }, "always"), "always trust cdn.example.com");
  assert.equal(box.yesTo({ toolName: "gcal_update_event" }, "yes"), "go ahead");
  assert.equal(box.yesTo({ toolName: "api_request", spend: { ledgerId: "l1" } }, "yes"), "pay for it");
  const agents = fs.readFileSync(path.join(__dirname, "..", "lib", "agents.js"), "utf8");
  // It has run by the time this is said, so it says what happened: a post
  // went the moment they said yes and they were told "Doing it now.".
  assert.match(agents, /if \(what === "send it"\) return approved \? \(failed \? "It didn't send\. I'm looking at why\." : "Sent\."\) : "OK, I won't send it\.";/);
  assert.match(agents, /return approved \? \(failed \? "That didn't go through\. I'm looking at why\." : "Done\."\) : "OK, I won't do it\.";/);
  // A server's failure mark is kept when its wrapper comes off, so a failed call is never "Done.".
  assert.match(agents, /result = result\?\.isError \? \{ error: "Connected tool returned an error", content: result\.content \} : result\?\.content \|\| result;/);
  assert.match(agents, /outcome = outcome\?\.isError \? \{ error: "Connected tool returned an error", content: outcome\.content \} : outcome\?\.content \|\| outcome;/);
  assert.doesNotMatch(agents, /^\s*(result|outcome) = \1\?\.content \|\| \1;/m);
  const at = agents.indexOf("const what = require(\"./confirmation\").yesTo");
  assert.ok(agents.lastIndexOf("await continueAgent(pending, saved, [", at) > agents.lastIndexOf("result = { error: `Send failed:", at), "said after it ran");
  assert.doesNotMatch(agents, /return [^;\n]*"(Sending it|Doing it|Doing those) now\."/);
});

// The card offers "always"; a person who said yes and then "always" means
// trust the site from now on. It came as a new message, and the chat asked
// what "always" meant.
test("'always' just after a yes to a site trusts it from now on", async () => {
  const approved = [], said = [];
  const box = { ctx: { recentOutboundYes: {}, activeUserStore: { userId: "u1" } }, Date,
    getConversation: () => ({ push: (...m) => said.push(...m) }), saveStore: () => {},
    require: (m) => (m === "./outbound-guard" ? { approveHost: async (store, host, shows) => approved.push([host, shows]) } : m === "./project-rules" ? require("../lib/project-rules") : {}) };
  vm.runInNewContext(src.slice(start, end) + "\nthis.alwaysAfterYes = alwaysAfterYes;", box);
  assert.equal(await box.alwaysAfterYes("u1", "always"), null, "nothing said yes to");
  box.ctx.recentOutboundYes.u1 = { host: "cdn.example.com", shows: ["your postcode, SA1 2BC"], at: Date.now() };
  assert.equal(await box.alwaysAfterYes("u1", "always do that thing"), null, "only a plain always");
  const reply = await box.alwaysAfterYes("u1", "Always");
  assert.match(reply, /^OK, cdn\.example\.com can have those from now on without asking\. Anything else of yours still asks first\./);
  assert.deepEqual(approved, [["cdn.example.com", ["your postcode, SA1 2BC"]]], "what the card named, never the whole site");
  assert.equal(await box.alwaysAfterYes("u1", "always"), null, "once");
  box.ctx.recentOutboundYes.u1 = { host: "old.example.com", at: Date.now() - 11 * 60 * 1000 };
  assert.equal(await box.alwaysAfterYes("u1", "always"), null, "not long after");
  const confirmation = src;
  assert.match(confirmation, /\} else if \(isYes && pending\.outbound && pending\.outbound\.host\) \{\n\s*require\("\.\/outbound-guard"\)\.allowForNow\(userId, pending\.outbound\.host, pending\.outbound\.shows\);\n\s*ctx\.recentOutboundYes = ctx\.recentOutboundYes \|\| \{\};/, "a yes lets the same things go there for the rest of the task");
  // Whenever no question waiting takes it: a sign-in waiting for long never takes "always".
  assert.match(fs.readFileSync(path.join(__dirname, "..", "lib", "engine.js"), "utf8"), /if \(!meant\.length\) \{\n\s*const trusted = await require\("\.\/confirmation"\)\.alwaysAfterYes\(userId, String\(userMessage\)\)/);
});
