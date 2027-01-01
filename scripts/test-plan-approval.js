// One yes for a whole job (lib/plan-approval.js), and a connected app's
// change put in plain words (lib/plain-change.js).
// Run: node scripts/test-plan-approval.js
const assert = require("assert");
const plan = require("../lib/plan-approval");
const plain = require("../lib/plain-change");

let failed = 0;
const t = (name, fn) => { try { fn(); console.log("ok -", name); } catch (e) { failed++; console.log("FAIL -", name, "\n ", e.message); } };

const job = { steps: [
  { does: "Create a draft invoice in Ledgerly for Harbour Sports: £84.50, due 3 March.", tool: "umcp_ledgerly_create_invoice" },
  { does: "Add accounts@harbour-sports.example to Harbour Sports.", tool: "umcp_ledgerly_update_contact" },
  { does: "Approve the invoice so it can take a payment.", tool: "umcp_ledgerly_authorise_invoice" },
  { does: "Email the invoice to Harbour Sports.", tool: "umcp_ledgerly_send_invoice" },
] };

t("the card lists the plan in plain words with one question", () => {
  const card = plan.card(job);
  assert.match(card, /^\*\*The plan, 4 steps\*\*/);
  assert.match(card, /1\. Create a draft invoice in Ledgerly for Harbour Sports/);
  assert.match(card, /3\. Approve the invoice so it can take a payment\./);
  assert.match(card, /4\. Email the invoice to Harbour Sports\. \(I'll check with you before this one\)/, "a send says it will still ask");
  assert.match(card, /Reply "yes" to go ahead with all of it, or "no" to stop\.$/);
  assert.doesNotMatch(card, /umcp_/, "no tool names on the card");
});

t("a yes approves each listed change once, and nothing else", () => {
  plan.clear("u1");
  assert.strictEqual(plan.grant("u1", job), 3, "the send is not approved by the plan");
  assert.ok(plan.take("u1", "umcp_ledgerly_create_invoice"));
  assert.ok(!plan.take("u1", "umcp_ledgerly_create_invoice"), "listed once, approved once");
  assert.ok(!plan.take("u1", "umcp_ledgerly_send_invoice"), "a send still asks");
  assert.ok(!plan.take("u1", "umcp_ledgerly_delete_contact"), "not on the plan");
  assert.ok(!plan.take("u2", "umcp_ledgerly_update_contact"), "another person's plan is theirs");
  assert.ok(plan.take("u1", "umcp_ledgerly_update_contact"));
  assert.ok(plan.take("u1", "umcp_ledgerly_authorise_invoice"));
});

t("the approval lapses after two hours", () => {
  plan.clear("u3");
  const now = 1_000_000;
  plan.grant("u3", job, now);
  assert.ok(!plan.take("u3", "umcp_ledgerly_create_invoice", now + plan.HOLD_MS + 1));
});

t("deletes, sends and payments-out never ride on a plan", () => {
  for (const name of ["umcp_ledgerly_delete_invoice", "umcp_ledgerly_void_invoice", "gmail_send", "umcp_shop_refund_order", "umcp_bank_transfer_funds", "plan_changes"]) {
    assert.ok(!plan.approvable(name), name);
  }
  assert.ok(plan.approvable("umcp_ledgerly_create_invoice"));
});

t("a change's card names what it does, without ids or JSON", () => {
  const input = {
    tenantId: "a1b2c3d4-0000-4000-8000-000000000abc",
    contactId: "f0e1d2c3-1111-4111-8111-000000000def",
    type: "ACCREC", status: "DRAFT", dueDate: "2027-03-03", reference: "Order 1182",
    lineItems: JSON.stringify([{ description: "Training cones, set of 20", quantity: 2, unitAmount: 21.25, itemId: "9f8e7d6c-2222-4222-8222-000000000123" }]),
    sendToContact: false,
  };
  const card = plain.card({ action: "create_invoice", server: "Ledgerly", input, lead: "Create a draft invoice in Ledgerly for Harbour Sports: £42.50, due 3 March." });
  assert.match(card, /^\*\*Create invoice in Ledgerly\*\*\nCreate a draft invoice in Ledgerly for Harbour Sports: £42\.50, due 3 March\./);
  assert.match(card, /\*\*Due date:\*\* 2027-03-03/);
  assert.match(card, /\*\*Line items:\*\*\n- Training cones, set of 20, quantity 2, unit amount 21\.25/);
  assert.match(card, /\*\*Send to contact:\*\* no/);
  assert.doesNotMatch(card, /tenant|contact id|a1b2c3d4|f0e1d2c3|9f8e7d6c|[{}\[\]"]unitAmount/i);
  assert.doesNotMatch(card, /\{|\}/, "no JSON");
});

t("written plain words replace the facts, and words with ids or JSON are refused", () => {
  const words = plain.readWords("Create a draft invoice in Ledgerly for Harbour Sports: £42.50, due 3 March.\n- Training cones, set of 20: 2 at £21.25\n- No VAT");
  assert.deepStrictEqual(words, { lead: "Create a draft invoice in Ledgerly for Harbour Sports: £42.50, due 3 March.", details: ["Training cones, set of 20: 2 at £21.25", "No VAT"] });
  const card = plain.card({ action: "create_invoice", server: "Ledgerly", input: { type: "ACCREC", taxType: "NONE" }, ...words });
  assert.match(card, /\n\n- Training cones, set of 20: 2 at £21\.25\n- No VAT\n\n/);
  assert.doesNotMatch(card, /ACCREC|NONE|Type:/);
  const alone = plain.card({ action: "create_refund", server: "Payline", input: { amount: 1450, currency: "gbp", reason: "requested_by_customer" }, ...plain.readWords("Refund Dana Whitfield's order for the cracked mug: £14.50.") });
  assert.doesNotMatch(alone, /1450|gbp|requested_by_customer/, "a sentence that says it all stands alone");
  assert.match(plain.card({ action: "create_refund", server: "Payline", input: { amount: 1450 } }), /\*\*Amount:\*\* 1450/, "with no words written, the facts stand in");
  assert.equal(plain.readWords("Update contact a1b2c3d4-0000-4000-8000-000000000abc."), null);
  assert.equal(plain.readWords("Create it.\n- lines {\"a\":1}"), null);
  assert.equal(plain.readWords(""), null);
});

t("every card for a connected app's change is written the same way: chat, tasks, unattended runs", () => {
  const read = (f) => require("fs").readFileSync(require("path").join(__dirname, "..", f), "utf8");
  assert.match(read("lib/engine.js"), /await timing\.time\("card: plain words", require\("\.\/user-mcp"\)\.mcpQuestion\(userId, block\.name, block\.input, \{ conversation, store: ctx\.activeUserStore \}\)\)/);
  assert.match(read("lib/agents.js"), /await userMcp\.mcpQuestion\(userId, block\.name, block\.input, \{ conversation: messages, store: userStore \}\)/);
  assert.match(read("lib/send-gate.js"), /card: await userMcp\.mcpQuestion\(userId, toolName, input, \{ conversation: instruction \? \[\{ role: "user", content: instruction \}\] : \[\], store \}\)/);
  assert.match(read("lib/user-mcp.js"), /async function mcpQuestion\([^)]*\) \{\n[^\n]*\n[^\n]*\n\s*const words = await plain\.plainWords\(/);
});

t("a change with nothing to fill in says so", () => {
  assert.match(plain.card({ action: "refresh_cache", server: "Ledgerly", input: { tenantId: "a1b2c3d4-0000-4000-8000-000000000abc" } }), /With nothing to fill in\./);
});

t("Closedhand's own changes can be on a plan; giving someone access never", () => {
  const plan = require("../lib/plan-approval");
  for (const name of ["gcal_update_event", "outlook_cal_update_event", "caldav_update_event", "sandbox_gateway"]) assert.ok(plan.approvable(name), name);
  for (const name of ["delegate_email_thread", "gcal_delete_event", "gmail_send", "umcp_harbour_share_folder", "umcp_harbour_invite_member", "umcp_harbour_publish_page"]) assert.ok(!plan.approvable(name), name);
});

t("the chat and tasks take a plan's yes for any change that asks first, not only a connected app's", () => {
  const read = (f) => require("fs").readFileSync(require("path").join(__dirname, "..", f), "utf8");
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(needsConfirmation && require\("\.\/plan-approval"\)\.take\(userId, block\.name\)\)/);
  assert.match(engine, /function bringsPlan\(name\) \{\n  if \(isUserMcpTool\(name\)\) return true;\n  if \(!ACTIONS_NEEDING_CONFIRMATION\.includes\(name\)/);
  assert.match(engine, /likelyOnDemandTools\(userMessage, conversation, getOnDemandInternalTools\(\)\)\) loadedTools\.add\(name\);\n\s*if \(\[\.\.\.loadedTools\]\.some\(bringsPlan\)\) loadedTools\.add\("plan_changes"\);/);
  const agents = read("lib/agents.js");
  assert.match(agents, /\|\| require\("\.\/confirm-card"\)\.taskChangeCard\(block\.name, block\.input \|\| \{\}\);\n\s*const onPlan = asksFirst && require\("\.\/plan-approval"\)\.take\(userId, block\.name\);\n\s*if \(asksFirst && !onPlan\) return \{ error: HAND_BACK \};/);
});

if (failed) { console.log(failed + " failed"); process.exit(1); }
console.log("all passed");
