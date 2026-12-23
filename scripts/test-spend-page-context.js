const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
function guard() {
  const context = { module: { exports: {} }, URL, console, require: (name) => (['./browse-engine', './browser-job'].includes(name) ? require('../lib/' + name.slice(2)) : {}) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/spend-guard'), 'utf8'), context);
  return context.module.exports;
}
test('payment lookup submissions are not purchases, but explicit pay actions still are', () => {
  const g = guard();
  for (const url of ['https://example.com/payment-lookup/', 'https://example.com/payments/search']) {
    g.notePage('u', url, 'Payment Lookup Page');
    assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'batch', steps: [{ action: 'fill', selector: '#reference', text: 'example' }, { action: 'click', selector: 'button[type=submit]' }] }), null);
    assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'press', key: 'Enter' }), null);
    assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: 'text=Pay now' }));
  }
});
test('checkout still gates generic submits, including saved-card and misleading-title pages', () => {
  const g = guard();
  for (const url of ['https://example.com/checkout', 'https://example.com/payment', 'https://example.com/checkout/payment-lookup']) {
    g.notePage('u', url, 'Payment Lookup');
    assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: 'button[type=submit]' }));
  }
});
test('batch navigation replaces stale checkout context without exempting later payment steps', () => {
  const g = guard();
  g.notePage('u', 'https://example.com/checkout', 'Checkout');
  const steps = [{ action: 'navigate', url: 'https://example.com/payment-lookup' }, { action: 'click', selector: 'button[type=submit]' }];
  assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'batch', steps }), null);
  assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'batch', steps: [...steps, { action: 'navigate', url: 'https://example.com/checkout' }, { action: 'click', selector: 'button[type=submit]' }] }));
});
test('a payment word in a host or return URL does not turn a lookup into checkout', () => {
  const g = guard();
  g.notePage('u', 'https://payments.example.com/search?return=/checkout', 'Search transactions');
  assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: 'button[type=submit]' }), null);
});

// An agent asked to fill an Amazon basket clicked "add-to-cart-button" by
// script on a product page, after looking at the basket, and was stopped with
// "I'm about to pay": the basket page left from before counted as a checkout.
test('adding to a basket is never paying, and a step is judged by the page it names', () => {
  const g = guard();
  g.notePage('u', 'https://shop.example/gp/cart/view.html', 'Shopping Basket');
  const add = (script, url = 'https://shop.example/dp/X1') => g.spendIntent('sandbox_browse', { _userId: 'u', action: 'eval_js', url, browser: 'visible', script });
  assert.equal(add("(()=>{const b=document.getElementById('add-to-cart-button');if(!b)return 'NO BUTTON | '+document.title;b.click();return 'clicked | '+document.title;})()"), null);
  assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: '#add-to-cart-button' }), null, 'a click that adds, even on the basket page');
  assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: 'input[name="submit.add-to-cart"]' }), null);
  assert.ok(add("document.getElementById('add-to-cart-button').click(); document.getElementById('buy-now-button').click()"), 'adding and buying in one script is still stopped');
  assert.ok(add("document.querySelector('#place-your-order').click()", 'https://shop.example/checkout/spc'), 'and so is any click on a checkout it names');
  assert.ok(add("document.querySelector('button.primary').click()", null), 'a script with no page of its own is judged by the basket it is on');
});

// Two of a £7.99 adapter were in a basket. The button taking one out was put
// to the person as "Pay, Total £199.99", a suggested item's price (2026-12-23).
test('changing a basket, going to the checkout and choosing how are not paying; the button that pays is', () => {
  const g = guard();
  const click = (what) => g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', ...what });
  g.notePage('u', 'https://shop.example/gp/cart/view.html', 'Shop.example Shopping Basket');
  g.noteOutline('u', '[1] button "Decrease quantity by one, Quantity is 2, 8V lamp adapter"\n[2] button "Proceed to Checkout"\n[3] button "Buy now"\n[4] button "Checkout and pay"\n[5] button "Continue"');
  for (const what of [{ selector: 'button[data-action="a-stepper-decrement"]' }, { ref: 1 }, { ref: 2 }, { selector: 'text=Proceed to checkout' }, { selector: 'input[name="proceedToRetailCheckout"]' }, { selector: 'button.save-for-later' }]) assert.equal(click(what), null, JSON.stringify(what));
  for (const what of [{ ref: 3 }, { ref: 4 }, { ref: 5 }, { selector: 'button.primary' }, { selector: 'text=Place your order' }]) assert.ok(click(what), JSON.stringify(what));
  const batch = (...steps) => g.spendIntent('sandbox_browse', { _userId: 'u', action: 'batch', steps });
  assert.equal(batch({ action: 'click', ref: 1 }, { action: 'click', ref: 2 }), null);
  assert.ok(batch({ action: 'click', ref: 2 }, { action: 'click', selector: 'button[type=submit]' }), 'a button on the checkout it opened');
  assert.ok(batch({ action: 'click', ref: 1 }, { action: 'click', selector: 'text=Place your order' }));
  g.notePage('u', 'https://shop.example/checkout/p', 'Checkout');
  g.noteOutline('u', '[1] button "Deliver to this address"\n[2] button "Use this payment method"\n[3] button "Place your order"\n[4] button "Use this card and pay now"\n[5] button "Proceed to checkout"\n[6] button "Decrease quantity by one"\n[7] button "Use this card and confirm"');
  for (const ref of [1, 2]) assert.equal(click({ ref }), null, 'ref ' + ref);
  for (const ref of [3, 4, 5, 7]) assert.ok(click({ ref }), 'ref ' + ref);
  g.notePage('u', 'https://shop.example/cart', 'Cart and checkout');
  assert.ok(click({ selector: 'text=Checkout' }), 'a basket that is the checkout too');
});

test('once a Wallet card is typed in, a basket page is a checkout', () => {
  const context = { module: { exports: {} }, URL, console, require: (name) => (name === './wallet' ? { lastCardFill: () => ({ cardId: 'c1' }) } : ['./browse-engine', './browser-job'].includes(name) ? require('../lib/' + name.slice(2)) : {}) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/spend-guard'), 'utf8'), context);
  const g = context.module.exports;
  g.notePage('u', 'https://shop.example/cart', 'Your basket');
  assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: 'text=Checkout' }));
  g.notePage('u', 'https://shop.example/checkout', 'Checkout');
  g.noteOutline('u', '[1] button "Use this card"');
  assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', ref: 1 }), 'the button that may charge the card just typed');
});

test('the total is one the page calls that, never the largest amount on it', () => {
  const total = (text) => { const t = guard().extractTotal(text).total; return t && (t.sub ? 'subtotal ' : '') + t.text; };
  assert.equal(total('8V lamp adapter\n£7.99\nSubtotal (2 items): £15.98\nYou might also like\nHeadphones\n£199.99\n£99.00'), 'subtotal £15.98');
  assert.equal(total('Subtotal (1 item):\n£7.99\nHeadphones\n£199.99'), 'subtotal £7.99', 'the amount on the line below');
  assert.equal(total('Items: £7.99\nDelivery: £2.00\nOrder total:\n£9.99\nHeadphones £199.99'), '£9.99');
  assert.equal(total('Subtotal: £7.99\nOrder total: £9.99'), '£9.99');
  assert.equal(total('Lamp £7.99\nHeadphones £199.99'), null, 'not known, so not said');
  assert.equal(total('Donate £20\nPay £20'), '£20', 'the only amount there is');
  assert.equal(total('Total savings\nHeadphones £199.99\nLamp £7.99'), null, 'a line that is more than an amount is not the label\'s');
});

// A button that only says "Buy" spends as surely as "Buy now": it is the
// money check's, with the price and the person's limits, as Pay is.
test('a bare Buy is paying, a buyer is not', () => {
  const g = guard();
  g.notePage('u', 'https://shop.example/dp/X1', 'Racquet');
  assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', text: 'Buy' }));
  assert.ok(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: 'button[aria-label="Buy"]' }));
  assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', text: 'Buyer details' }), null);
  assert.equal(g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', selector: '#buyBox-help' }), null);
});
