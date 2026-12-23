// A purchase is put to the person first however it is made, unless their
// card is set to not need asking. A payment sent from
// code is no longer refused outright: it is asked about like any other, and
// with no checkout page to read, its amount is unknown so it is always
// asked. A pay button clicked by its outline number, with no selector, is
// still recognised by what the outline said it was.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

function guard(cards = []) {
  const rows = [];
  const query = () => {
    const q = { select: () => q, eq: () => q, in: () => q, gte: () => q, order: () => q, limit: () => q,
      insert: (row) => { rows.push(row); return { select: () => ({ single: async () => ({ data: { id: "l" + rows.length }, error: null }) }) }; },
      then: (resolve) => resolve({ data: [], error: null }) };
    return q;
  };
  const stubs = {
    "./db": { supabase: { from: query } },
    "./wallet": { lastCardFill: () => null, lastAddressFill: () => null, listCards: async () => cards },
    "./fx": { convert: async (v) => v },
    "./confirm-card": require("../lib/confirm-card"),
    "./browse-engine": require("../lib/browse-engine"),
    "./browser-job": require("../lib/browser-job"),
  };
  const context = { module: { exports: {} }, URL, console, Date, Map, Promise, Number, String, Math, require: (name) => stubs[name] || {} };
  vm.runInNewContext(fs.readFileSync(require.resolve("../lib/spend-guard"), "utf8"), context);
  return { g: context.module.exports, rows };
}

test("a pay button clicked by its outline number is still a purchase", () => {
  const { g } = guard();
  g.notePage("u", "https://shop.example.com/basket", "Your basket");
  g.noteOutline("u", '# Basket\n[3] link "Keep shopping" -> /\n[7] button "Pay now"');
  assert.ok(g.spendIntent("sandbox_browse", { _userId: "u", action: "click", ref: 7 }), "the number names the pay button");
  assert.equal(g.spendIntent("sandbox_browse", { _userId: "u", action: "click", ref: 3 }), null, "another number is not paying");
  assert.ok(g.spendIntent("sandbox_browse", { _userId: "u", action: "batch", steps: [{ action: "click", ref: 3 }, { action: "click", ref: 7 }] }), "within a sequence too");
});

test("a payment sent from code is asked about, with its amount unknown, never refused outright", async () => {
  const { g, rows } = guard();
  const intent = g.spendIntent("api_request", { _userId: "u", method: "POST", url: "https://api.stripe.com/v1/payment_intents" });
  assert.equal(intent.kind, "api");
  assert.equal(intent.hard, undefined);
  assert.equal(intent.host, "api.stripe.com");
  // The browser last showed a page with a total; it has nothing to do with this request.
  const verdict = await g.assess({ userId: "u", userStore: { profile: { settings: { spend_limits: { always_ask: false, auto_under: 1000 } } } }, toolName: "api_request", source: "chat", intent,
    page: { host: "shop.example.com", url: "https://shop.example.com/checkout", title: "Checkout", total: { value: 5, currency: "GBP", text: "£5.00" } } });
  assert.equal(verdict.action, "ask", "an unknown amount is never under the no-questions amount");
  assert.match(verdict.card, /^\*\*Pay at api\.stripe\.com\*\*/);
  assert.match(verdict.card, /\*\*Total:\*\* not known, because this pays by a request from code rather than on a page\n[\s\S]*\*\*Check before you say yes\*\*\n- Check the total yourself\./);
  assert.doesNotMatch(verdict.card, /£5\.00/);
  assert.equal(rows[0].status, "asked");
  const exec = g.spendIntent("sandbox_exec", { _userId: "u", code: "import requests\nrequests.post('https://api.example-pay.com/v1/charges', data={'amount': 500})" });
  assert.equal(exec && exec.kind, "api");
});

// On an account shared with a parent, with both their cards saved, the site's
// chosen card was used as it stood, and the question said "whatever card the
// site already has" (2026-12-23).
test("the question names the card the site will charge, and says when it is not theirs", async () => {
  const wallet = [{ id: "c1", label: "Travel", brand: "Mastercard", last4: "4242", is_default: true }];
  const { g, rows } = guard(wallet);
  assert.equal(g.siteCard("Paying with Mastercard 4242\nDelivering to Ada\nOrder total: £7.99"), "4242");
  assert.equal(g.siteCard("Paying with Mastercard/EuroCard 4242\nBuy now"), "4242");
  assert.equal(g.siteCard("Visa ending in 1881\nMastercard ending in 4242"), null, "two named, none picked");
  assert.equal(g.siteCard("Visa ending in 1881\nMastercard ending in 4242", ["Mastercard ending in 4242 Ada Fixture"]), "4242", "the one picked");
  assert.equal(g.siteCard("Arrives 24 December 2026\nCard fees may apply. Order 1881"), null);
  // Not theirs: the task is told to choose theirs first, and asked about only when it comes back with the same one.
  const asked = [], once = async (args, from) => { const v = await from.assess(args); if (v.action === "refuse") { asked.push(v.message); return from.assess(args); } return v; };
  const ask = (card, limits, from = g) => once({ userId: "u", userStore: { profile: { settings: { spend_limits: limits || {} } } }, toolName: "sandbox_browse", source: "chat", intent: { kind: "click" },
    page: { host: "shop.example", url: "https://shop.example/checkout", title: "Checkout", total: { value: 7.99, currency: "GBP", text: "£7.99" }, amounts: [], ways: [], card, delivery: "Ada Fixture, 1 High Street" } }, from);
  const own = await ask("4242");
  assert.match(own.card, /\*\*Total:\*\* £7\.99\n\*\*Delivering to:\*\* Ada Fixture, 1 High Street\n\*\*Card:\*\* Mastercard ending 4242 \(Travel\), yours, saved on the site/);
  assert.doesNotMatch(own.card, /not one in your Wallet/);
  assert.equal(rows[0].card_id, "c1");
  const pressing = async (button) => (await g.assess({ userId: "u", userStore: { profile: { settings: { spend_limits: {} } } }, toolName: "sandbox_browse", source: "chat", intent: { kind: "click", button }, page: { host: "shop.example", title: "Checkout", card: "4242" } })).card;
  assert.match(await pressing("Buy now"), /\n\*\*Button:\*\* "Buy now"\n/, "what is about to be pressed is shown");
  assert.doesNotMatch(await pressing(""), /Button:/);
  assert.match((await ask("1881")).card, /\*\*Card:\*\* ending 1881, saved on the site[\s\S]*- That card is not one in your Wallet\./);
  assert.equal(asked.length, 1, "their own card needs no telling");
  assert.match(asked[0], /set to a card ending 1881, which is not one of theirs\. Choose their own card on the page first \(Mastercard ending 4242\)/);
  assert.match((await g.assess({ userId: "u", userStore: {}, toolName: "sandbox_browse", source: "chat", intent: { kind: "click", unseen: true }, page: { host: "shop.example" } })).message, /Go to the checkout on its own first/);
  assert.match((await ask(null)).card, /\*\*Card:\*\* the one the site has chosen, which I could not read/);
  assert.equal(asked.length, 2);
  assert.match(asked[1], /does not say which card it will charge\. .*theirs \(Mastercard ending 4242\)/, "looked for before they are asked");
  const under = { always_ask: false, auto_under: 20 };
  assert.equal((await ask("4242", under)).action, "allow");
  assert.equal((await ask("1881", under)).action, "ask", "somebody else's card is always asked about");
  assert.doesNotMatch((await ask("1881", {}, guard().g)).card, /not one in your Wallet/, "with no Wallet card there is nothing to compare");
});

test("at a checkout, which card is theirs is said, not on a basket or any other page", () => {
  const handlers = fs.readFileSync(require.resolve("../lib/tools/handlers"), "utf8");
  assert.match(handlers, /if \(guard\.isCheckoutPage\(last\.url, last\.title\) && !guard\.isBasketPage\(last\.url, last\.title\)\) \{\n\s*const card = await require\("\.\.\/wallet"\)\.cardAtCheckout\(userId\);\n\s*if \(card\) parsed\.card_to_use = card;/);
  const { g } = guard();
  assert.ok(g.isCheckoutPage("https://shop.example/checkout/p/pay", "Checkout") && !g.isBasketPage("https://shop.example/checkout/p/pay", "Checkout"));
  assert.ok(g.isBasketPage("https://shop.example/gp/cart/view.html", "Shopping Basket"));
});

test("the prompts state the person's rule, not a ban on paying from code", () => {
  const agents = fs.readFileSync(require.resolve("../lib/agents"), "utf8");
  const defs = fs.readFileSync(require.resolve("../lib/tools/definitions"), "utf8");
  for (const text of [agents, defs, fs.readFileSync(require.resolve("../lib/spend-guard"), "utf8")]) {
    assert.doesNotMatch(text, /never by calling (the|a) site or a payment provider directly/);
  }
  assert.match(agents, /paying for anything are put to the user first, however the payment is made, unless their card is set to not need asking/);
  assert.match(defs, /Any purchase, however it is made, is put to the user before it runs unless their card is set to not need asking\./);
});

test("the question says where the order goes, as the page says it", () => {
  const { g } = guard();
  assert.equal(g.deliveringTo("Secure checkout\nDelivering to Ada Fixture\n1 HIGH STREET, SMALLTOWN, AB1 2CD, United Kingdom\nAdd delivery instructions\nChange\nPaying with Visa 4242"), "Ada Fixture, 1 HIGH STREET, SMALLTOWN, AB1 2CD, United Kingdom");
  assert.equal(g.deliveringTo("Shipping address\nBo Fixture\n2 Low Road\nSmalltown AB1 2CD\nEdit"), "Bo Fixture, 2 Low Road, Smalltown AB1 2CD");
  assert.equal(g.deliveringTo("Deliver to this address\nItems:\n£7.99\nSelect a delivery address\nAda Fixture\n1 High Street"), null, "a list to choose from is not a choice");
  assert.equal(g.deliveringTo("Delivery address\nFull name\nPhone number"), null, "nor is an empty form");
});

test("a no to a payment ends the paying for that task, until the person changes what they asked", () => {
  const { g } = guard();
  const no = { role: "user", content: [{ type: "tool_result", tool_use_id: "a", content: JSON.stringify({ declined: true, note: "The user said no to this payment, and nothing was paid." }) }] };
  const step = { role: "user", content: [{ type: "tool_result", tool_use_id: "b", content: "{}" }] };
  assert.equal(g.saidNo([step]), false);
  assert.equal(g.saidNo([no, step]), true);
  assert.equal(g.saidNo([no, { role: "user", content: [{ type: "text", text: "The user corrected this task: use the other card. Apply this." }] }]), false);
  const agents = fs.readFileSync(require.resolve("../lib/agents"), "utf8");
  assert.match(agents, /note: "The user said no to this payment,/);
  assert.match(agents, /`The user corrected this task: \$\{/);
  assert.match(agents, /if \(intent && spendGuard\.saidNo\(messages\)\) \{[\s\S]{0,200}spendGuard\.SAID_NO[\s\S]{0,60}continue;/);
});
