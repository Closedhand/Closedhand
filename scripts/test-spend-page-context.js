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
  assert.equal(total('Payment method\nGet a £50 gift card instantly when you are approved\nDeliver to this address'), null, 'an offer is not a price');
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

// On the checkout, the link that changes the card was picked by its address,
// which says "pay", and put to the person as the payment (2026-12-23).
test('a click picked by a selector is judged by what the page says it is', async () => {
  let page = '', asked = 0;
  const sandbox = { sandboxBrowse: async (u, body) => { asked++; assert.equal(body.step.action, 'eval_js'); assert.equal(body.step.ours, true, 'no part of the job'); return { result: { result: page } }; } };
  const engines = { ...require('../lib/browse-engine'), choose: () => 'visible', engineNow: () => 'visible' };
  const context = { module: { exports: {} }, URL, console, require: (name) => (name === './sandbox' ? sandbox : name === './browse-engine' ? engines : name === './browser-job' ? require('../lib/browser-job') : {}) };
  vm.runInNewContext(fs.readFileSync(require.resolve('../lib/spend-guard'), 'utf8'), context);
  const g = context.module.exports;
  const SPC = 'https://shop.example/checkout/p/p-1/spc';
  const judged = async (says, step) => {
    g.notePage('u', SPC, 'Place Your Order'); page = says;
    await g.nameTargets('u', 'sandbox_browse', step);
    return g.spendIntent('sandbox_browse', { ...step, _userId: 'u' });
  };
  const click = (selector) => ({ action: 'click', selector });
  const links = 'link "Paying with Mastercard/EuroCard 1881" -> /checkout/p/p-1/pay?x=1\nlink "Change payment method" -> /checkout/p/p-1/pay?x=2';
  assert.ok(g.notePage('u', SPC, '') || g.spendIntent('sandbox_browse', { ...click('a[href*="/pay?"]'), _userId: 'u' }), 'unread, it is asked about as before');
  assert.equal(await judged(links, click('a[href*="/pay?"]')), null);
  assert.equal(await judged(links, { action: 'batch', steps: [click('a[href*="/pay?"]'), { action: 'outline' }] }), null);
  assert.equal(await judged('radio "Mastercard ending in 1881 A Person"', click('input[name="pay-with"]')), null);
  assert.equal(await judged('button "Use this payment method"', click('input[name="ppw-Submit"]')), null);
  for (const says of ['button "Buy now"', 'button "Continue"', 'button ""', links + '\nbutton "Buy now"', 'link "Place your order" -> /checkout/p/p-1/go', 'link "Next" -> #', 'link "Next" -> /checkout/place-order']) {
    assert.ok(await judged(says, click('.pay-btn')), says);
  }
  assert.ok(await judged('button "Buy now"', click('#a-autoid-0')), 'a pay button whose code says nothing');
  assert.ok(await judged(links, { action: 'batch', steps: [click('a[href*="/pay?"]'), click('button.pay')] }), 'what comes after it is judged by itself');
  g.notePage('u', SPC, 'Place Your Order');
  assert.ok(g.spendIntent('sandbox_browse', { ...click('a[href*="/pay?"]'), _userId: 'u' }), 'and what was read is forgotten once the page may have changed');
  // The way from the basket to the checkout, picked by the page's own code for
  // it, was put to the person as the payment (2026-12-23).
  const CART = 'https://shop.example/gp/cart/view.html', out = click('#sc-buy-box-ptc-button input');
  const inBasket = async (step, says = 'button "Proceed to Checkout"') => {
    g.notePage('u', CART, 'Shopping Basket'); page = says;
    await g.nameTargets('u', 'sandbox_browse', step);
    return g.spendIntent('sandbox_browse', { ...step, _userId: 'u' });
  };
  assert.equal(await inBasket(out), null);
  assert.equal(await inBasket({ action: 'batch', steps: [out, { action: 'wait_for', selector: 'body' }, { action: 'scrape_text' }] }), null);
  assert.equal(await inBasket({ action: 'batch', url: CART + '?ref=x', steps: [out, { action: 'outline' }] }), null, 'nor with the basket opened again first');
  assert.equal((await inBasket({ action: 'batch', steps: [out, click('#go')] })).unseen, true, 'and pressing on from there is not put to them unseen');
  assert.ok(await inBasket({ action: 'batch', steps: [out] }, 'button "Buy now"'));
  assert.ok(await inBasket({ action: 'batch', url: 'https://shop.example/checkout', steps: [out] }), 'another page opened first was not read');
  asked = 0; g.notePage('u', 'https://shop.example/dp/1', 'A lamp');
  await g.nameTargets('u', 'sandbox_browse', click('#x'));
  assert.equal(asked, 0, 'only on a checkout');
});

// "Show more addresses", to find the person's own, was put to them as paying
// £7.99 (2026-12-23).
test('a button that only shows, edits or goes back on a checkout is not paying; one not known to be is asked about', () => {
  const g = guard();
  g.notePage('u', 'https://shop.example/checkout/address', 'Checkout');
  const intent = (line) => { g.noteOutline('u', '[7] ' + line); return g.spendIntent('sandbox_browse', { _userId: 'u', action: 'click', ref: 7 }); };
  for (const line of ['button "Show more addresses" (closed)', 'button "Show more cards"', 'button "See details"', 'link "Edit address" -> #', 'link "Add delivery instructions" -> #', 'link "Details" -> #', 'button "View order summary"', 'button "Back to top"', 'button "Enter a gift card, voucher or promo code"', 'button "Your items" (closed)', 'button "Learn more about secure checkout"', 'button "Increase item quantity"', 'button "Minimum quantity reached; delete item"']) {
    assert.equal(intent(line), null, line);
  }
  for (const line of ['button "Buy now"', 'button "Place your order"', 'button "Continue"', 'button "Next"', 'button "OK"', 'button', 'button "Jetzt bestellen"', 'button "Zahlungspflichtig bestellen"', 'button "Confirm"', 'button "Show and pay"', 'button "Edit and continue"', 'button "Back this project now"', 'button "Learn more about it and buy now"', 'button "Change plan"', 'button "Add 1 seat"', 'button "More for £4.99"', 'button "Buy now" (closed)', 'button "" (closed)', 'link "Finish" -> #']) {
    assert.ok(intent(line), line);
  }
  assert.equal(intent('button "Buy now"').button, 'Buy now');
  assert.equal(intent('button "Continue"').button, 'Continue');
});

test('every place that asks before paying reads it first', () => {
  const read = (f) => fs.readFileSync(require.resolve('../lib/' + f), 'utf8');
  assert.equal(read('agents.js').match(/await spendGuard\.nameTargets\(/g).length, 2);
  assert.match(read('engine.js'), /await spendGuard\.nameTargets\(/);
  assert.match(read('send-gate.js'), /async function unattended[\s\S]{0,200}nameTargets\(/, 'routines and scheduled tasks');
});
