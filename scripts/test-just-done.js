// What a reply has already made on the person's yes (lib/just-done.js): made
// again, it goes back instead of asking twice; a last touch to it asks nothing.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const { again, finishes, sentBack, secondOne, kinds, newOrThere, withLikeBefore, LIKE_BEFORE } = require("../lib/just-done");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const ID = "5b0f1d1e-2c55-4b21-9a7c-0d6a52b1c9e4", LOOK = "c1a7f0c2-7b0e-4a53-8b43-62e0d3b0a111", WHO = "0a1b2c3d-1111-4222-8333-444455556666";
const API = "https://api.ledgerly.example/v2/Invoices";
const how = {
  asksFirst: (b) => b.name === "api_request" ? (b.input.method || "GET") !== "GET" : !/list|get/.test(b.name),
  app: (b) => b.name === "api_request" ? new URL(b.input.url).hostname : /ledgerly/.test(b.name) ? "api.ledgerly.example" : "other.example",
};
const made = { contactId: WHO, type: "ACCREC", date: "2026-03-04", dueDate: "2026-03-11", reference: "Harbour Lane - Wales", lineItems: [{ description: "Oak side table", quantity: 1, unitAmount: 95, taxType: "NONE" }] };
const turn = (result, extra = {}) => [
  { role: "user", content: "Invoice Harbour Lane in the same layout as the last one" },
  { role: "assistant", content: [{ type: "tool_use", id: "t1", name: "umcp_ledgerly_create_invoice", input: made }] },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: result, ...extra }] },
];
const DONE = turn(JSON.stringify(`Invoice created\nID: x\n${ID}\nTotal: 95\nStatus: DRAFT`));
const whole = { Type: "ACCREC", Contact: { ContactID: WHO }, Date: "2026-03-04", DueDate: "2026-03-11", Reference: "Harbour Lane - Wales", LineItems: [{ Description: "Oak side table", Quantity: 1, UnitAmount: 95, TaxType: "NONE" }], BrandingThemeID: LOOK };
const api = (method, url, body) => ({ name: "api_request", input: { service: "ledgerly", method, url, body } });

test("the same thing made again through the app's API goes back, with what the first came back as", () => {
  const twice = api("PUT", API, { Invoices: [whole] });
  const hit = again(twice, DONE, how);
  assert.ok(hit);
  assert.match(sentBack(hit), new RegExp(ID));
  assert.ok(again(api("POST", API, JSON.stringify(whole)), DONE, how), "a body sent as text");
  assert.ok(again({ name: "umcp_ledgerly_create_invoice", input: made }, DONE, how), "or by the same tool");
  assert.equal(finishes(twice, DONE, how), false, "and it is never let through unasked");
});

test("something else is not taken for the same thing", () => {
  const other = { ...whole, Contact: { ContactID: "9f8e7d6c-1111-4222-8333-444455556666" } };
  assert.equal(again(api("POST", API, other), DONE, how), null, "another customer");
  assert.equal(again(api("POST", API, { ...whole, Date: "2026-04-04", DueDate: "2026-04-11", Reference: "April" }), DONE, how), null, "another month's");
  assert.equal(again(api("POST", "https://api.elsewhere.example/v2/Invoices", whole), DONE, how), null, "another app");
  assert.equal(again(api("POST", API, { InvoiceID: ID, ...whole }), DONE, how), null, "the one made, by its id");
  assert.equal(again(api("POST", `${API}/${ID}`, whole), DONE, how), null, "the one made, at its address");
});

test("one that failed, was declined or never ran was not made", () => {
  for (const m of [turn('{"error":"timed out"}'), turn('{"declined":true,"note":"no"}'), turn("Nope", { is_error: true }), turn("[Tool execution paused — waiting for user confirmation on another action]"), []]) {
    assert.equal(again(api("PUT", API, whole), m, how), null);
    assert.equal(finishes(api("POST", `${API}/${ID}`, { BrandingThemeID: LOOK }), m, how), false);
  }
});

test("a last touch to the thing just made is not asked about", () => {
  assert.equal(finishes(api("POST", `${API}/${ID}`, { Invoices: [{ InvoiceID: ID, BrandingThemeID: LOOK }] }), DONE, how), true);
  assert.equal(finishes(api("POST", `${API}/${ID}`, { InvoiceID: ID, Status: "DRAFT", ...whole }), DONE, how), true, "the whole of it, unchanged");
  assert.equal(finishes({ name: "umcp_ledgerly_update_invoice", input: { invoiceId: ID, brandingThemeId: LOOK } }, DONE, how), true);
});

test("anything that changes what they said yes to, or reaches further, still asks", () => {
  const at = `${API}/${ID}`;
  const no = {
    "approving it": api("POST", at, { InvoiceID: ID, Status: "AUTHORISED" }),
    "marking it sent": api("POST", at, { InvoiceID: ID, SentToContact: true }),
    "a switch": api("POST", at, { InvoiceID: ID, Published: true }),
    "another amount": api("POST", at, { ...whole, LineItems: [{ ...whole.LineItems[0], UnitAmount: 950 }] }),
    "a second line": api("POST", at, { ...whole, LineItems: [whole.LineItems[0], { ...whole.LineItems[0], Quantity: 95 }] }),
    "another customer": api("POST", at, { Contact: { ContactID: LOOK } }),
    "someone let in": api("PATCH", at, { ownerId: LOOK }),
    "a new note": api("PATCH", at, { Note: "Pay by Friday" }),
    "emailing it": api("POST", `${at}/Email`, {}),
    "deleting it": api("DELETE", at, null),
    "an address with more to it": api("POST", `${at}?notify=all`, { BrandingThemeID: LOOK }),
    "nothing to see": api("POST", at, {}),
    "another invoice": api("POST", `${API}/${LOOK}`, { BrandingThemeID: LOOK }),
    "the customer, not the invoice": api("POST", `https://api.ledgerly.example/v2/Contacts/${WHO}`, { BrandingThemeID: LOOK }),
    "voiding it": { name: "umcp_ledgerly_void_invoice", input: { invoiceId: ID } },
    "paying it": { name: "umcp_ledgerly_create_payment", input: { invoiceId: ID, accountId: LOOK } },
  };
  for (const [what, block] of Object.entries(no)) assert.equal(finishes(block, DONE, how), false, what);
});

test("asked for twice all the same, the card says it is a second one", () => {
  const card = require("../lib/confirm-card").shape({ title: "Create invoice in Ledgerly", lead: "For Harbour Lane: £95.", reply: 'Reply "yes" to go ahead, or "no" to skip it.' });
  assert.match(secondOne(card), /£95\.\n\nThis makes a second one: the first you said yes to is already made\.\n\nReply "yes" to go ahead/);
});

test("a connected app's tools and its own API count as one app", () => {
  const k = kinds({ asks: (n) => n === "umcp_books_create_invoice", server: (n) => /books/.test(n) ? { url: "https://api.xero.com/mcp/v1", id: "r1" } : /local/.test(n) ? { url: null, id: "r2" } : null });
  const call = (m) => ({ name: "api_request", input: { service: "xero", method: m, url: "https://api.xero.com/api.xro/2.0/Invoices" } });
  assert.equal(k.app(call("POST")), k.app({ name: "umcp_books_create_invoice" }));
  assert.equal(k.app({ name: "umcp_local_add_row" }), "r2");
  assert.equal(k.app({ name: "gcal_list" }), null);
  assert.deepEqual([call("GET"), call("POST"), { name: "umcp_books_create_invoice" }, { name: "umcp_books_list" }].map(k.asksFirst), [false, true, true, false]);
  assert.match(read("lib/user-mcp.js"), /asks: \(name\) => isUserMcpTool\(name\) && needsMcpConfirmation\(userId, name\)/);
});

test("the thing made can be named in what is sent, to the list's own address", () => {
  assert.equal(finishes(api("POST", API, { Invoices: [{ InvoiceID: ID, BrandingThemeID: LOOK }] }), DONE, how), true);
  assert.equal(finishes(api("POST", API, { Invoices: [{ InvoiceID: ID, Status: "AUTHORISED" }] }), DONE, how), false);
});

test("a card says whether it changes what is there or makes something new", () => {
  const card = require("../lib/confirm-card");
  const at = (method, url, body) => ({ service: "xero", method, url, body });
  const is = (input, kind, title, action) => { assert.equal(newOrThere(input), kind); assert.equal(card.apiTitle(input), title); assert.match(card.apiAction(input), action); };
  is(at("POST", `${API}/${ID}`, { BrandingThemeID: LOOK }), "existing", "Change something already in your Xero account", /making nothing new/);
  is(at("POST", API, { Invoices: [{ InvoiceID: ID, BrandingThemeID: LOOK }] }), "existing", "Change something already in your Xero account", /making nothing new/);
  is(at("PUT", API, whole), "new", "Add something new to your Xero account", /make a new one/);
  is(at("POST", `${API}/${ID}/Email`, {}), null, "Make a change in your Xero account", /^make this change$/);
  is(at("POST", `${API}/${ID}/Notes`, {}), null, "Make a change in your Xero account", /^make this change$/);
  is(at("POST", "https://slack.example/api/chat.postMessage", {}), null, "Make a change in your Xero account", /^make this change$/);
  assert.equal(card.apiTitle(at("DELETE", `${API}/${ID}`)), "Delete something in your Xero account");
  const engine = read("lib/engine.js");
  assert.match(engine, /action: require\("\.\/confirm-card"\)\.apiAction\(block\.input\)/);
  assert.match(engine, /title: require\("\.\/confirm-card"\)\.apiTitle\(block\.input\)/);
});

test("what an app has just made comes back with how to match an earlier one, only if they asked", () => {
  const out = withLikeBefore({ name: "umcp_boardly_create_page", input: {} }, `{"id":"${ID}"}`);
  assert.ok(out.endsWith(LIKE_BEFORE));
  assert.match(LIKE_BEFORE, /^Did they ask, in their own words[^?]*\? If not, it is finished as it is/);
  assert.equal(withLikeBefore({ name: "umcp_boardly_list_pages", input: {} }, "[]"), "[]");
  assert.equal(withLikeBefore({ name: "umcp_boardly_create_page", input: {} }, '{"error":"no"}'), '{"error":"no"}');
  // Its words are not the app's: one of them sent as a value still asks.
  const m = turn(JSON.stringify(withLikeBefore({ name: "umcp_ledgerly_create_invoice", input: made }, `Invoice created\nID: ${ID}`)));
  assert.equal(finishes(api("POST", `${API}/${ID}`, { Kind: "template" }), m, how), false);
  assert.equal(finishes(api("POST", `${API}/${ID}`, { BrandingThemeID: LOOK }), m, how), true);
  assert.match(read("lib/user-mcp.js"), /withLikeBefore\(\{ name: toolName, input: args \}, rendered\.text\)/);
});

test("the chat and tasks both look before asking", () => {
  const engine = read("lib/engine.js"), agents = read("lib/agents.js");
  assert.match(engine, /justDone\.again\(block, messages, changeKinds\(userId\)\) : null;\n\s*if \(madeAlready && !secondReturned\.has/);
  assert.ok(engine.indexOf("justDone.again(") < engine.indexOf("cardBatch.push("));
  assert.match(agents, /justDone\.again\(block, messages, kinds\);\n\s*if \(madeAlready && !secondReturned\.has/);
  assert.match(agents, /const card = lastTouch \|\| await/);
  assert.match(agents, /const asked = !lastTouch && userMcp\.isUserMcpTool/);
});
