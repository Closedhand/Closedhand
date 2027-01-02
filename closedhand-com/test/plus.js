// The Managed Models subscription (lib/plus.js) against a real Postgres, in a database of its own
// so it can run beside e2e.js (which empties its own as it starts), with a
// stand-in Polar and a stand-in NEAR AI: nothing leaves this machine.
// Invented people only.
// Run: DATABASE_URL=postgres://... node --test closedhand-com/test/plus.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Pool } = require('pg');
// Seals closedhand.com's sign-in at NEAR (lib/near-session.js).
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
const { migrate } = require('../lib/db');
const { create, verify } = require('../lib/plus');
const { planFor } = require('../lib/plan');
const { nearAi, serves, SIGN_IN, BROWSER } = require('./near-ai');
// One NEAR for every world here, as the database keeps its sign-in.
const near = nearAi();

const PLUS = '11111111-1111-4111-8111-111111111111', EXTEND = '22222222-2222-4222-8222-222222222222';
const SECRET = 'whsec_' + crypto.randomBytes(32).toString('base64');
const NAME = 'closedhand_plus_test';
let admin, db;

before(async () => {
  admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/' + NAME;
  db = new Pool({ connectionString: url.toString() });
  await migrate(db);
});
after(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin?.end();
});

// The page here that Polar's form for the payment it makes below is shown on.
const PAY_PAGE = 'https://closedhand.com/pay#chk_1.' + crypto.createHmac('sha256', 'k'.repeat(44)).update('pay:chk_1').digest('base64url');

// NEAR AI's keys, and Polar's checkouts, portal and subscriptions, as far as
// Closedhand uses them.
function world({ polarFails = null, managed = true, more = {} } = {}) {
  near.keys.clear();
  Object.assign(near.state, { down: false, deleteFails: false, refuse: false });
  const keys = near.keys, calls = [];
  const reply = (status, body) => new Response(body === undefined ? '' : JSON.stringify(body), { status });
  // Polar's view of each subscription (live unless a test ends it), and the
  // orders given back; NEAR's own state: down, or refusing to delete keys.
  const state = { near: near.state, polarSubs: new Map(), polarMonths: new Map(), refunds: [] };
  const request = async (url, opts = {}) => {
    const method = opts.method || 'GET', body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ method, url, body });
    if (serves(url)) return near.request(url, opts);
    if (url.startsWith('https://api.polar.sh/') || url.startsWith('https://sandbox-api.polar.sh/')) {
      assert.equal(opts.headers.Authorization, 'Bearer polar-token');
      const path = url.replace(/^https:\/\/(sandbox-)?api\.polar\.sh/, '');
      if (polarFails && path.startsWith(polarFails.path)) return reply(polarFails.status, { error: polarFails.error || 'Unavailable', detail: 'no' });
      if (path === '/v1/checkouts/' && body.customer_billing_address?.country === 'XK') return reply(422, { error: 'RequestValidationError' });
      if (path === '/v1/checkouts/') return reply(201, { id: 'chk_1', url: 'https://polar.sh/checkout/fixture-' + body.products[0].slice(0, 4) });
      if (state.made && path === '/v1/checkouts/' + state.made.id) return reply(200, state.made);
      if (path === '/v1/customer-sessions/') return reply(201, { token: 't', customer_portal_url: 'https://polar.sh/portal/fixture' });
      if (path.startsWith('/v1/subscriptions/') && method === 'DELETE') { state.polarSubs.set(decodeURIComponent(path.split('/')[3]), 'canceled'); return reply(200, { status: 'canceled' }); }
      // Free days moved: refused while a test says so.
      if (path.startsWith('/v1/subscriptions/') && method === 'PATCH' && body.trial_end) {
        if (state.trialRefused) return reply(422, { error: 'RequestValidationError' });
        return reply(200, { id: decodeURIComponent(path.split('/')[3]), status: 'trialing', current_period_end: body.trial_end });
      }
      if (path.startsWith('/v1/subscriptions/') && method === 'GET') {
        const id = decodeURIComponent(path.split('/')[3]);
        const month = state.polarMonths.get(id) || { start: new Date(Date.now() - 10 * 86400000).toISOString(), end: new Date(Date.now() + 20 * 86400000).toISOString() };
        return reply(200, { id, status: state.polarSubs.get(id) || 'active', current_period_start: month.start, current_period_end: month.end, cancel_at_period_end: false });
      }
      if (path === '/v1/refunds/' && method === 'POST') {
        if (state.refunds.some(r => r.order_id === body.order_id)) return reply(403, { error: 'RefundedAlready', detail: 'Order is already fully refunded' });
        state.refunds.push(body);
        return reply(201, { id: 'ref_' + state.refunds.length });
      }
      const product = path.match(/^\/v1\/products\/(.+)$/);
      if (product && method === 'GET') {
        const each = (usd, gbp, eur) => [['usd', usd], ['gbp', gbp], ['eur', eur]].map(([c, a]) => ({ amount_type: 'fixed', price_currency: c, price_amount: a, is_archived: false }));
        return reply(200, { id: product[1], prices: product[1] === PLUS ? [...each(800, 600, 700), { amount_type: 'fixed', price_currency: 'jpy', price_amount: 1300, is_archived: false }] : each(800, 600, 750) });
      }
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  const env = {
    NEAR_REFRESH_TOKEN: managed ? SIGN_IN : '', NEAR_USER_AGENT: managed ? BROWSER : '', TOKEN_ENCRYPTION_KEY: 'k'.repeat(44),
    // A paid month's fair use in round numbers; free days, and a free key
    // below, have a limit of 10.
    INCLUDED_AI_FAIR_USE_USD: '20', INCLUDED_AI_TRIAL_USD: '10', INCLUDED_AI_MAINTAINER_USD: '60',
    // Made while the free days needed no card, unless a test says otherwise.
    INCLUDED_AI_CARD_FROM: '9999-01-01T00:00:00Z', ...more,
    // The maintainer's own account (lib/maintainer.js), invented.
    OPERATOR_EMAILS: 'keeper@example.com',
    POLAR_ACCESS_TOKEN: 'polar-token', POLAR_WEBHOOK_SECRET: SECRET, POLAR_PLUS_PRODUCT_ID: PLUS, POLAR_EXTEND_PRODUCT_ID: EXTEND,
  };
  const includedAi = require('../lib/included-ai').create({ db, env, request });
  const plus = create({ db, env, request, includedAi, baseUrl: 'https://closedhand.com' });
  // The same, as a closedhand.com that has not read NEAR's list of keys yet
  // (it keeps it five minutes).
  const afresh = () => create({ db, env, request, includedAi: require('../lib/included-ai').create({ db, env, request }), baseUrl: 'https://closedhand.com' });
  return { keys, calls, state, plus, includedAi, afresh };
}

let people = 0;
const connect = id => db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, state, activated_at) VALUES (gen_random_uuid(), $1, $2, $3, 'active', now())", [id, crypto.randomBytes(32).toString('hex'), 'plus-' + id.slice(0, 8) + '.closedhand.ai']);
// Closedhand set up already, unless early.
async function person({ freeKey = null, early = false } = {}, w) {
  const id = (await db.query("INSERT INTO owners (provider, subject, email, email_verified) VALUES ('google', $1, $2, true) RETURNING id", ['g-plus-' + (++people), `person${people}@example.com`])).rows[0].id;
  if (!early) await connect(id);
  if (freeKey) {
    const key = crypto.randomUUID();
    w.keys.set(key, { name: 'Closedhand ' + id, key: 'sk-' + crypto.randomBytes(16).toString('hex'), limit: 10, usage: freeKey.usage || 0 });
    await db.query('INSERT INTO included_ai_keys (owner_id, key_id, granted_usd) VALUES ($1, $2, 10)', [id, key]);
    return { id, key };
  }
  return { id };
}
const heldKey = async (w, ownerId) => w.keys.get((await db.query('SELECT key_id FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0]?.key_id);
let events = 0;
// A subscription event, in a paid month from start to end (Polar's own dates,
// from the day the person subscribed).
const subscription = (type, ownerId, { id = 'sub_' + ownerId.slice(0, 8), status = 'active', cancel = false, at = new Date(Date.now() + (++events) * 1000).toISOString(), product = PLUS,
  start = '2026-11-01T00:00:00Z', end = '2026-12-01T00:00:00Z' } = {}) => ({
  type, timestamp: at,
  data: { id, status, product_id: product, customer_id: 'cus_' + ownerId.slice(0, 8), customer: { id: 'cus_' + ownerId.slice(0, 8), external_id: ownerId },
    current_period_start: start, current_period_end: end, cancel_at_period_end: cancel, modified_at: at, metadata: {} },
});
// The payment for the month running now.
const charged = ownerId => ({ type: 'order.paid', data: { id: 'ord_m' + (++events), product_id: PLUS, subscription_id: 'sub_' + ownerId.slice(0, 8), customer: { external_id: ownerId }, metadata: { owner_id: ownerId } } });
const paid = (ownerId, product = EXTEND) => ({ type: 'order.paid', data: { id: 'ord_1', product_id: product, customer: { external_id: ownerId }, metadata: { owner_id: ownerId } } });
async function settled(ownerId) {
  for (let i = 0; i < 100; i++) {
    const row = (await db.query('SELECT key_synced FROM plus_subscriptions WHERE owner_id = $1', [ownerId])).rows[0];
    if (!row || row.key_synced) return;
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('the key was never set to match');
}
const quiet = fn => async () => { const log = console.log, err = console.error; console.log = console.error = () => {}; try { await fn(); } finally { console.log = log; console.error = err; } };

test('a webhook is accepted only with a fresh, valid signature', () => {
  const body = Buffer.from(JSON.stringify({ type: 'subscription.active', data: {} }));
  const now = Date.now(), at = String(Math.floor(now / 1000)), id = 'msg_1';
  const sign = (key, content = body, stamp = at) => 'v1,' + crypto.createHmac('sha256', key).update(Buffer.concat([Buffer.from(`${id}.${stamp}.`), content])).digest('base64');
  const standard = Buffer.from(SECRET.slice(6), 'base64');
  const headers = (signature, stamp = at) => ({ 'webhook-id': id, 'webhook-timestamp': stamp, 'webhook-signature': signature });
  assert.equal(verify(headers(sign(standard)), body, SECRET, now), true, 'a Standard Webhooks secret');
  assert.equal(verify(headers(sign(Buffer.from(SECRET, 'utf8'))), body, SECRET, now), true, 'an older secret, signed with its own bytes');
  assert.equal(verify(headers('v1,bm90IGl0 ' + sign(standard)), body, SECRET, now), true, 'any one of several signatures');
  assert.equal(verify(headers(sign(crypto.randomBytes(32))), body, SECRET, now), false, 'another secret');
  assert.equal(verify(headers(sign(standard)), Buffer.from(body.toString().replace('active', 'revoked')), SECRET, now), false, 'a changed body');
  const old = String(Math.floor(now / 1000) - 400);
  assert.equal(verify(headers(sign(standard, body, old), old), body, SECRET, now), false, 'a replay from minutes ago');
  assert.equal(verify({ 'webhook-id': id, 'webhook-timestamp': at }, body, SECRET, now), false, 'no signature');
  assert.equal(verify(headers(sign(standard)), body, '', now), false, 'no secret set');
});

test('checkout, carrying on and the portal go to Polar for this account only', async () => {
  const w = world();
  const p = await person({}, w);
  assert.equal(await w.plus.checkout({ id: p.id, email: 'person@example.com' }), PAY_PAGE);
  const asked = w.calls.at(-1);
  assert.equal(asked.url, 'https://api.polar.sh/v1/checkouts/');
  assert.deepEqual(asked.body, { products: [PLUS], allow_discount_codes: false, currency: 'usd', trial_interval: 'day', trial_interval_count: 7, external_customer_id: p.id, customer_email: 'person@example.com', success_url: 'https://closedhand.com/account?plus=welcome', embed_origin: 'https://closedhand.com', metadata: { owner_id: p.id } }, 'never had the free month: the subscription starts with it');
  // In the currency of where they are, as the page says the price, and in dollars where there is none of theirs.
  const inCurrency = async country => { await w.plus.checkout({ id: p.id }, country); return w.calls.at(-1).body.currency; };
  assert.deepEqual([await inCurrency('GB'), await inCurrency('JP'), await inCurrency('DE'), await inCurrency('US'), await inCurrency(undefined)], ['gbp', 'jpy', 'eur', 'usd', 'usd']);
  // Their country is chosen on the form already, unless there is none to go by or Polar won't take it.
  const inCountry = async country => { assert.equal(await w.plus.checkout({ id: p.id }, country), PAY_PAGE); return w.calls.at(-1).body.customer_billing_address; };
  assert.deepEqual([await inCountry('JP'), await inCountry('XK'), await inCountry('T1'), await inCountry(undefined)], [{ country: 'JP' }, undefined, undefined, undefined]);
  await w.plus.extend({ id: p.id }, 'JP');
  assert.equal(w.calls.at(-1).body.currency, 'usd', 'no yen price for carrying on here');
  // Prices that can't be read never stop anyone paying.
  const dim = world({ polarFails: { path: '/v1/products/', status: 500 } });
  assert.match(await dim.plus.checkout({ id: p.id }, 'JP'), /^https:/);
  assert.equal(dim.calls.at(-1).body.currency, undefined);
  assert.equal(await w.plus.extend({ id: p.id }), 'https://polar.sh/checkout/fixture-2222', 'on Polar\'s own page');
  assert.deepEqual([w.calls.at(-1).body.products, w.calls.at(-1).body.embed_origin], [[EXTEND], undefined]);
  assert.equal(await w.plus.checkout({ id: p.id }, 'GB', 'https://rowan.closedhand.ai'), 'https://polar.sh/checkout/fixture-1111', 'My Account frames it itself');
  assert.equal(w.calls.at(-1).body.embed_origin, 'https://rowan.closedhand.ai');
  await w.plus.extend({ id: p.id });
  assert.equal(w.calls.at(-1).body.allow_trial, false, 'carrying on is never free');
  assert.equal(w.calls.at(-1).body.success_url, 'https://closedhand.com/account?plus=extended');
  assert.equal(await w.plus.portal({ id: p.id }), 'https://polar.sh/portal/fixture');
  assert.deepEqual(w.calls.at(-1).body, { external_customer_id: p.id, return_url: 'https://closedhand.com/account' });
  // Polar's sandbox, for trying it out.
  const sandbox = create({ db, env: { POLAR_SERVER: 'sandbox', POLAR_ACCESS_TOKEN: 'polar-token', POLAR_WEBHOOK_SECRET: SECRET, POLAR_PLUS_PRODUCT_ID: PLUS }, request: (u, o) => { w.calls.push({ url: u }); return new Response(JSON.stringify({ id: 'chk_1', url: 'https://sandbox.polar.sh/c' })); }, includedAi: w.includedAi });
  await sandbox.checkout({ id: p.id });
  assert.equal(w.calls.at(-1).url, 'https://sandbox-api.polar.sh/v1/checkouts/');
});

test('subscribing sets the key to a paid month of fair use; carrying on doubles it this month; ending stops it', async () => {
  const w = world();
  const p = await person({ freeKey: { usage: 3 } }, w);
  assert.equal(await w.plus.handle(subscription('subscription.created', p.id, { status: 'incomplete' })), 'subscription incomplete');
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 10, 'a payment not through yet changes nothing');
  assert.equal((await w.plus.state(p.id)).active, false);

  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'the whole fair use and the 7 the free days left, leaving out the 3 they used');
  assert.deepEqual(await w.plus.state(p.id), { available: true, active: true, renews_at: '2026-12-01T00:00:00.000Z', extended: false, nearly: false });

  assert.equal(await w.plus.handle(paid(p.id)), 'carried on to the end of the month');
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 50, 'another month of fair use');
  assert.equal((await w.plus.state(p.id)).extended, true);
  assert.equal(await w.plus.handle(paid(p.id, PLUS)), 'paid', 'a payment for the subscription itself carries nothing on');
  assert.deepEqual(w.state.refunds, []);

  // Cancelled: it runs to the end of the paid month.
  await w.plus.handle(subscription('subscription.canceled', p.id, { cancel: true }));
  await settled(p.id);
  assert.deepEqual(await w.plus.state(p.id), { available: true, active: true, ends_at: '2026-12-01T00:00:00.000Z', extended: true, nearly: false });
  assert.equal((await heldKey(w, p.id)).limit, 50, 'still on until it ends');
  // An older event arriving late changes nothing.
  assert.equal(await w.plus.handle(subscription('subscription.updated', p.id, { at: '2020-01-01T00:00:00Z' })), 'older than what is known');

  (await heldKey(w, p.id)).usage = 7.456;
  await w.plus.handle(subscription('subscription.revoked', p.id, { status: 'canceled', cancel: true }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 7.456, 'stopped where it stands');
  assert.equal((await w.plus.state(p.id)).active, false);
});

test('a checkout that never went through leaves the free use alone', async () => {
  const w = world();
  const p = await person({ freeKey: { usage: 2 } }, w);
  await w.plus.handle(subscription('subscription.created', p.id, { status: 'incomplete' }));
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'incomplete_expired' }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 10);
});

test('events for other products or unknown accounts are ignored', async () => {
  const w = world();
  const p = await person({}, w);
  assert.equal(await w.plus.handle(subscription('subscription.active', p.id, { product: '33333333-3333-4333-8333-333333333333' })), 'another product');
  assert.equal(await w.plus.handle(subscription('subscription.active', crypto.randomUUID())), 'no account, stopped', 'nobody is charged again for an account that no longer exists');
  assert.equal(await w.plus.handle({ type: 'checkout.updated', data: {} }), 'not used');
  assert.equal((await db.query('SELECT 1 FROM plus_subscriptions WHERE owner_id = $1', [p.id])).rowCount, 0);
});

test('a subscriber whose account has no key gets one from their computer, once; nobody else does', async () => {
  const w = world();
  const p = await person({}, w), free = await person({}, w);
  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  assert.equal(await w.includedAi.collect(free.id), null, 'not a subscriber');
  const got = await w.includedAi.collect(p.id);
  assert.match(got.key, /^sk-[a-f0-9]{32}$/);
  const held = await heldKey(w, p.id);
  assert.equal(held.key, got.key);
  assert.equal(held.limit, 20, 'a paid month of fair use');
  const row = (await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [p.id])).rows[0];
  assert.ok(!JSON.stringify(row).includes(got.key), 'only NEAR\'s id for it is kept');
  assert.equal(Number(row.granted_usd), 0, 'no free use was given');
  assert.equal(await w.includedAi.collect(p.id), null, 'handed over once');
  // Claiming again from another computer makes a fresh subscriber key.
  const again = await w.includedAi.forOwner(p.id, { ip: '198.51.100.9' });
  assert.ok(again.key && again.key !== got.key);
  assert.equal((await heldKey(w, p.id)).limit, 20);
});

test('each renewal on the day they subscribed starts a new paid month of fair use; carrying on is for the month paid in; a key NEAR missed is set by the sweep', quiet(async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  // Months around today, so the hourly sweep never reads the one paid for as lapsed.
  const day = (n) => new Date(Date.now() + n * 86400000).toISOString();
  const start = day(-29), renewed = day(1 / 48), next = day(30);
  await w.plus.handle(subscription('subscription.active', p.id, { start, end: renewed }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'no reset as a calendar month begins: the month is theirs, with the 10 the free days left');
  (await heldKey(w, p.id)).usage = 18;
  w.state.near.down = true;
  await w.plus.handle(paid(p.id));
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await db.query('SELECT key_synced FROM plus_subscriptions WHERE owner_id = $1', [p.id])).rows[0].key_synced, false, 'not set while NEAR is down');
  w.state.near.down = false;
  await w.plus.sweep();
  assert.equal((await heldKey(w, p.id)).limit, 50, 'carried on in this paid month');
  assert.equal((await w.plus.state(p.id)).extended, true);
  // Polar renews on the day they subscribed: a whole new fair use from what is used now; carrying on stays with the month it was bought in.
  (await heldKey(w, p.id)).usage = 31;
  await db.query('UPDATE plus_subscriptions SET paid_at = $2 WHERE owner_id = $1', [p.id, start]);
  await w.plus.handle(subscription('subscription.updated', p.id, { start: renewed, end: next }));
  await new Promise(r => setTimeout(r, 100));
  assert.equal((await heldKey(w, p.id)).limit, 50, 'not before it is paid');
  await w.plus.handle(charged(p.id));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 70, 'what was used before stays used; the 19 left over carries in');
  assert.equal((await w.plus.state(p.id)).extended, false);
  // The same month told again changes nothing.
  (await heldKey(w, p.id)).usage = 40;
  await w.plus.handle(subscription('subscription.updated', p.id, { start: renewed, end: next }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 70);
}));

test('a renewal Polar is still retrying a card for gives no new month until it is paid', async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  await w.plus.handle(subscription('subscription.active', p.id, { start: '2026-11-15T00:00:00Z', end: '2026-12-15T00:00:00Z' }));
  await settled(p.id);
  (await heldKey(w, p.id)).usage = 20;
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'past_due', start: '2026-12-15T00:00:00Z', end: '2027-01-15T00:00:00Z' }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'the last paid month stands');
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'active', start: '2026-12-15T00:00:00Z', end: '2027-01-15T00:00:00Z' }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 50, 'paid: the new month begins, with the 10 the last one left');
});

test('a month begun before its card was refused goes back to what came before it, and the first month after a trial waits for its payment', async () => {
  const day = n => new Date(Date.now() + n * 86400000).toISOString();
  const then = day(-31), start = day(-1), end = day(29);
  const w = world(), limit = async id => (await heldKey(w, id)).limit, p = await person({ freeKey: {} }, w);
  await w.plus.handle(subscription('subscription.active', p.id, { start: then, end: start }));
  await settled(p.id);
  (await heldKey(w, p.id)).usage = 20;
  // Polar moves the month on, then charges, then says the card was refused.
  await w.plus.handle(subscription('subscription.updated', p.id, { start, end }));
  await settled(p.id);
  assert.equal(await limit(p.id), 50);
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'past_due', start, end }));
  await settled(p.id);
  assert.equal(await limit(p.id), 30, 'only what the last paid month left');
  await w.plus.handle(subscription('subscription.updated', p.id, { start, end }));
  await settled(p.id);
  assert.equal(await limit(p.id), 50, 'paid: the month is theirs, its use counted from where it began');
  // Free days set up at claiming, then a first charge refused: no month at all.
  const first = world(), q = await person({ freeKey: {} }, first);
  const before = (await heldKey(first, q.id)).limit;
  await first.plus.handle(subscription('subscription.updated', q.id, { status: 'past_due', start, end }));
  await settled(q.id);
  assert.equal((await heldKey(first, q.id)).limit, before);
});

test('a renewal that never reached closedhand.com is read from Polar by the hourly sweep', quiet(async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  const past = new Date(Date.now() - 31 * 86400000).toISOString(), lapsed = new Date(Date.now() - 2 * 3600000).toISOString();
  await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_late', start: past, end: lapsed }));
  await settled(p.id);
  (await heldKey(w, p.id)).usage = 20;
  const start = new Date(Date.now() - 2 * 3600000).toISOString(), end = new Date(Date.now() + 29 * 86400000).toISOString();
  w.state.polarMonths.set('sub_late', { start, end });
  await w.plus.sweep();
  assert.equal((await heldKey(w, p.id)).limit, 50, 'the renewal Polar made is honoured');
  assert.equal(new Date((await db.query('SELECT current_period_end FROM plus_subscriptions WHERE owner_id = $1', [p.id])).rows[0].current_period_end).toISOString(), end);
}));

test('a new subscription is not undone by the old one ending late', async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_new' }));
  await w.plus.handle(subscription('subscription.revoked', p.id, { id: 'sub_old', status: 'canceled' }));
  await settled(p.id);
  assert.equal((await w.plus.state(p.id)).active, true);
  assert.equal((await heldKey(w, p.id)).limit, 30);
});

test('deleting an account stops its subscription at Polar first, and waits when Polar can not be reached', async () => {
  const w = world();
  const p = await person({}, w);
  await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_fixture_1' }));
  assert.equal(await w.plus.forget(p.id), true);
  assert.deepEqual([w.calls.at(-1).method, w.calls.at(-1).url], ['DELETE', 'https://api.polar.sh/v1/subscriptions/sub_fixture_1']);

  const gone = world({ polarFails: { path: '/v1/subscriptions/', status: 403, error: 'AlreadyCanceledSubscription' } });
  const q = await person({}, gone);
  await gone.plus.handle(subscription('subscription.active', q.id));
  assert.equal(await gone.plus.forget(q.id), true, 'already cancelled at Polar is fine');

  const barred = world({ polarFails: { path: '/v1/subscriptions/', status: 403, error: 'InsufficientScope' } });
  const s = await person({}, barred);
  await barred.plus.handle(subscription('subscription.active', s.id));
  await assert.rejects(barred.plus.forget(s.id), /Polar answered 403/, 'a token that may not cancel keeps the account');

  const down = world({ polarFails: { path: '/v1/subscriptions/', status: 503 } });
  const r = await person({}, down);
  await down.plus.handle(subscription('subscription.active', r.id));
  await assert.rejects(down.plus.forget(r.id), /Polar answered 503/);

  const none = await person({}, w);
  assert.equal(await w.plus.forget(none.id), false, 'nothing to stop');
});

test('prices are shown in the currency Polar will charge where the person is', async () => {
  const w = world();
  const { currencyFor } = require('../lib/plus');
  assert.deepEqual(['GB', 'JE', 'DE', 'ie', 'US', 'JP', '', undefined].map(currencyFor), ['gbp', 'gbp', 'eur', 'eur', 'usd', 'jpy', 'usd', 'usd']);
  assert.deepEqual(await w.plus.prices('GB'), { plus: '£6', extend: '£6' });
  assert.deepEqual(await w.plus.prices('FR'), { plus: '€7', extend: '€7.50' });
  assert.deepEqual(await w.plus.prices('JP'), { plus: '¥1,300', extend: '$8' }, 'yen have no cents; dollars where Polar has no yen price');
  assert.deepEqual([await w.plus.inDollars(600, 'gbp'), await w.plus.inDollars(1300, 'jpy'), await w.plus.inDollars(800, 'usd'), await w.plus.inDollars(100, 'chf')], [8, 8, 8, null]);
  assert.deepEqual(await w.plus.prices('US'), { plus: '$8', extend: '$8' }, 'each currency written as its own customers write it');
  const asked = w.calls.filter(c => c.url.includes('/v1/products/')).length;
  await w.plus.prices('GB');
  assert.equal(w.calls.filter(c => c.url.includes('/v1/products/')).length, asked, 'read once an hour, not per visit');
});

test('the account page is told when most of this month\'s fair use is used, never how much', async () => {
  const w = world();
  const p = await person({ freeKey: true }, w);
  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  assert.equal((await w.plus.state(p.id)).nearly, false);
  const [, key] = [...w.keys][0];
  key.usage = 25;
  const now = await w.afresh().state(p.id);
  assert.equal(now.nearly, true);
  assert.ok(!JSON.stringify(now).includes('25'), 'no amount reaches the page');
});

// Money: nothing here may hand out more Managed Models than was paid for or
// given, and no key may stay live once nothing points at it.
// Keys waiting to be deleted, from the test that asks only: each starts with none.
const retired = async () => (await db.query('SELECT key_id, tries FROM retired_ai_keys ORDER BY retired_at')).rows;
const noneWaiting = () => db.query('DELETE FROM retired_ai_keys');

test('claiming again never starts a subscriber\'s fair use again; the next paid month, it is whole', async () => {
  await noneWaiting();
  const w = world();
  const p = await person({}, w);
  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  const first = await w.includedAi.collect(p.id);
  const before = (await db.query('SELECT key_id FROM included_ai_keys WHERE owner_id = $1', [p.id])).rows[0].key_id;
  w.keys.get(before).usage = 15;
  const again = await w.includedAi.forOwner(p.id, { ip: '198.51.100.20' });
  assert.ok(again.key && again.key !== first.key);
  assert.equal((await heldKey(w, p.id)).limit, 5, 'what the old key used stays used');
  assert.equal(w.keys.get(before).limit, 15, 'the old key takes nothing more');
  assert.deepEqual((await retired()).map(r => r.key_id), [before], 'and is settled, then deleted, within the hour');
  w.keys.get(before).usage = 17;
  await w.includedAi.sweep();
  assert.deepEqual([(await heldKey(w, p.id)).limit, await w.includedAi.usage(p.id)], [3, { limit: 20, used: 17 }], 'a request billed late counts');
  assert.deepEqual(await w.includedAi.usage(p.id), { limit: 20, used: 17 }, 'the same paid month, counted the same');
  // Renewed: the new key's month is whole, with the 3 the last one left.
  await w.plus.handle(subscription('subscription.updated', p.id, { start: '2026-12-01T00:00:00Z', end: '2027-01-01T00:00:00Z' }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 23);
});

test('claims at once hand out one key, and no other key stays live', quiet(async () => {
  await noneWaiting();
  const w = world();
  const p = await person({}, w);
  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  await w.includedAi.collect(p.id);
  const got = (await Promise.all(Array.from({ length: 6 }, (_, i) => w.includedAi.forOwner(p.id, { ip: '198.51.100.' + (30 + i) })))).filter(Boolean);
  assert.ok(got.length >= 1);
  const held = (await db.query('SELECT key_id FROM included_ai_keys WHERE owner_id = $1', [p.id])).rows[0].key_id;
  assert.ok([...w.keys].every(([id, k]) => id === held || k.limit < 0.001), 'only the key held can be used');
  assert.ok(got.some(g => g.key === w.keys.get(held).key));
  assert.equal(w.keys.get(held).limit, 20, 'with no more to use than before');
  await db.query("UPDATE retired_ai_keys SET retired_at = now() - interval '2 hours'");
  await w.includedAi.sweep();
  assert.deepEqual([[...w.keys.keys()], await retired()], [[held], []], 'and the rest are deleted');
}));

test('a key whose account goes is deleted at NEAR, however it goes and even when that fails at first', quiet(async () => {
  await noneWaiting();
  const w = world();
  const p = await person({ freeKey: {} }, w);
  w.state.near.deleteFails = true;
  await db.query('DELETE FROM addresses WHERE owner_id = $1', [p.id]);
  await db.query('DELETE FROM owners WHERE id = $1', [p.id]);
  assert.deepEqual((await retired()).map(r => r.key_id), [p.key], 'listed as its row goes, cascades included');
  await w.includedAi.sweep();
  assert.equal((await retired())[0].tries, 1, 'still waiting while NEAR refuses');
  assert.equal(w.keys.has(p.key), true);
  w.state.near.deleteFails = false;
  await w.includedAi.sweep();
  assert.equal(w.keys.has(p.key), false);
  assert.deepEqual(await retired(), []);
}));

test('paying after used-up free days gives the whole fair use at once', async () => {
  const w = world();
  const p = await person({ freeKey: { usage: 10 } }, w);
  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'the 10 the free days used is left out, and they left nothing');
  const row = (await db.query('SELECT base_usd, base_for FROM included_ai_keys WHERE owner_id = $1', [p.id])).rows[0];
  assert.deepEqual([Number(row.base_usd), new Date(row.base_for).toISOString()], [10, '2026-11-01T00:00:00.000Z']);
  await w.plus.handle(subscription('subscription.updated', p.id));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'the same on every later event this paid month');
});

// What the period before left unused carries into a paid month as it begins,
// up to one month's fair use; the Terms say so, nothing else does.
test('a paid month begins with what the period before left, up to one month of fair use, even after the free days stopped', async () => {
  const w = world();
  const rich = await person({ freeKey: {} }, w);
  w.keys.get(rich.key).limit = 60;
  await w.plus.handle(subscription('subscription.active', rich.id));
  await settled(rich.id);
  assert.equal((await heldKey(w, rich.id)).limit, 40, 'never more than two months at once');
  assert.deepEqual(await w.includedAi.usage(rich.id), { limit: 40, used: 0 });
  const later = await person({ freeKey: { usage: 4 } }, w);
  await w.includedAi.end(later.id);
  assert.equal(w.keys.get(later.key).limit, 4, 'the free days stop where they stand');
  await w.plus.handle(subscription('subscription.active', later.id));
  await settled(later.id);
  assert.equal((await heldKey(w, later.id)).limit, 30, 'subscribing later still brings the 6 they left');
  const row = (await db.query('SELECT carry_usd, left_usd FROM included_ai_keys WHERE owner_id = $1', [later.id])).rows[0];
  assert.deepEqual([Number(row.carry_usd), row.left_usd], [6, null], 'carried in once');
});

// The maintainer's own account: a month of fair use with no charge, whatever
// its Polar subscription does.
test('the maintainer\'s key keeps its month whatever their Polar subscription does, and the sweep leaves it', async () => {
  const w = world();
  const id = (await db.query("INSERT INTO owners (provider, subject, email, email_verified) VALUES ('google', 'g-keeper-plus', 'keeper@example.com', true) RETURNING id")).rows[0].id;
  const key = crypto.randomUUID();
  w.keys.set(key, { name: 'Closedhand ' + id, key: 'sk-' + crypto.randomBytes(16).toString('hex'), limit: 10, usage: 0 });
  await db.query('INSERT INTO included_ai_keys (owner_id, key_id, granted_usd) VALUES ($1, $2, 10)', [id, key]);
  assert.equal(await w.includedAi.collect(id), null, 'its computer has the key');
  assert.equal(w.keys.get(key).limit, 70, "its first month: the maintainer's 60, no fair use, and the 10 left, carried in");
  await w.plus.handle(subscription('subscription.active', id, { id: 'sub_keeper' }));
  await settled(id);
  assert.equal(w.keys.get(key).limit, 70, 'a subscription changes nothing');
  w.keys.get(key).usage = 7;
  await w.plus.handle(subscription('subscription.revoked', id, { id: 'sub_keeper', status: 'canceled', cancel: true }));
  await settled(id);
  assert.equal(w.keys.get(key).limit, 70, 'nor does its ending');
  await db.query("UPDATE included_ai_keys SET ends_at = now() - interval '1 day' WHERE owner_id = $1", [id]);
  await w.includedAi.sweep();
  assert.equal(w.keys.get(key).limit, 70, 'and the sweep leaves it');
  const row = (await db.query('SELECT maintainer, stopped_at FROM included_ai_keys WHERE owner_id = $1', [id])).rows[0];
  assert.deepEqual([row.maintainer, row.stopped_at], [true, null]);
  assert.equal((await require('../lib/plan').planFor(db, { OPERATOR_EMAILS: 'keeper@example.com' }, id)).name, 'maintainer');
});

test('a month that ends caps the key at what it used, never at 0', async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  await w.includedAi.end(p.id);
  assert.equal(w.keys.get(p.key).limit, 1e-9, 'a billionth of a dollar, the least NEAR takes');
  const used = await person({ freeKey: { usage: 7.256 } }, w);
  await w.includedAi.end(used.id);
  assert.equal(w.keys.get(used.key).limit, 7.256, 'exactly what it used');
});

test('subscription changes wait while Managed Models are switched off, and are made once they are on', async () => {
  const off = world({ managed: false });
  const p = await person({ freeKey: {} }, off);
  await off.plus.handle(subscription('subscription.active', p.id));
  await new Promise(r => setTimeout(r, 50));
  assert.equal((await db.query('SELECT key_synced FROM plus_subscriptions WHERE owner_id = $1', [p.id])).rows[0].key_synced, false);
  const kept = off.keys.get(p.key);
  const on = world();
  on.keys.set(p.key, kept);
  await on.plus.sweep();
  assert.equal(on.keys.get(p.key).limit, 30);
});

// A Polar order, as its webhooks carry it.
const order = (type, ownerId, { id = 'ord_' + crypto.randomUUID().slice(0, 8), product = PLUS, sub = null, status = 'paid', at = new Date().toISOString(), amount = 800 } = {}) => ({
  type, data: { id, status, product_id: product, subscription_id: sub, created_at: at, net_amount: amount, refundable_amount: status === 'refunded' ? 0 : amount,
    customer: { external_id: ownerId }, metadata: { owner_id: ownerId } },
});

test('a payment for an account that no longer exists is given back, and its subscription stopped', async () => {
  const w = world();
  const gone = crypto.randomUUID();
  assert.equal(await w.plus.handle(order('order.paid', gone, { id: 'ord_gone', sub: 'sub_gone' })), 'no account, given back');
  assert.deepEqual(w.state.refunds, [{ order_id: 'ord_gone', reason: 'other', amount: 800 }]);
  assert.equal(w.state.polarSubs.get('sub_gone'), 'canceled');
  assert.equal(await w.plus.handle(order('order.paid', gone, { id: 'ord_gone', sub: 'sub_gone' })), 'no account, given back', 'sent again: done once');
  assert.equal(w.state.refunds.length, 1);
  assert.equal(await w.plus.handle(order('order.paid', gone, { product: EXTEND, id: 'ord_gone_2' })), 'nothing to carry on, given back');
});

test('a second subscription for one account is stopped and given back; one after the old has truly ended takes over', async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_a' }));
  await settled(p.id);
  assert.equal(await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_b' })), 'a second subscription, stopped');
  assert.equal(w.state.polarSubs.get('sub_b'), 'canceled');
  assert.equal((await db.query('SELECT polar_subscription_id FROM plus_subscriptions WHERE owner_id = $1', [p.id])).rows[0].polar_subscription_id, 'sub_a');
  assert.equal(await w.plus.handle(order('order.paid', p.id, { id: 'ord_b', sub: 'sub_b' })), 'a second subscription, given back');
  assert.deepEqual(w.state.refunds, [{ order_id: 'ord_b', reason: 'duplicate', amount: 800 }]);
  assert.equal(await w.plus.handle(order('order.paid', p.id, { id: 'ord_a', sub: 'sub_a' })), 'paid', 'the one held is kept');
  // sub_a ended at Polar, and its last event is late: a new one takes over.
  w.state.polarSubs.set('sub_a', 'canceled');
  assert.equal(await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_c' })), 'subscription active');
  assert.equal((await db.query('SELECT polar_subscription_id FROM plus_subscriptions WHERE owner_id = $1', [p.id])).rows[0].polar_subscription_id, 'sub_c');
  assert.equal(w.state.polarSubs.get('sub_c'), undefined, 'not stopped');
});

test('carrying on bought twice in a month, or without a subscription, is given back; the same order sent again is not', async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w), free = await person({ freeKey: {} }, w);
  await w.plus.handle(subscription('subscription.active', p.id));
  await settled(p.id);
  assert.equal(await w.plus.handle(order('order.paid', p.id, { product: EXTEND, id: 'ord_x1' })), 'carried on to the end of the month');
  assert.equal(await w.plus.handle(order('order.paid', p.id, { product: EXTEND, id: 'ord_x1' })), 'carried on to the end of the month', 'sent again');
  assert.deepEqual(w.state.refunds, []);
  assert.equal(await w.plus.handle(order('order.paid', p.id, { product: EXTEND, id: 'ord_x2' })), 'nothing to carry on, given back');
  assert.equal(await w.plus.handle(order('order.paid', free.id, { product: EXTEND, id: 'ord_x3' })), 'nothing to carry on, given back');
  assert.deepEqual(w.state.refunds.map(r => [r.order_id, r.reason]), [['ord_x2', 'duplicate'], ['ord_x3', 'duplicate']]);
});

test('a payment given back in full stops what it paid for; part given back, or an earlier month, changes nothing', async () => {
  const w = world();
  const p = await person({ freeKey: {} }, w);
  await w.plus.handle(subscription('subscription.active', p.id, { id: 'sub_r' }));
  await settled(p.id);
  await w.plus.handle(order('order.paid', p.id, { product: EXTEND, id: 'ord_more' }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 50);
  assert.equal(await w.plus.handle(order('order.refunded', p.id, { product: EXTEND, id: 'ord_more', status: 'partially_refunded' })), 'nothing to stop');
  assert.equal(await w.plus.handle(order('order.refunded', p.id, { product: EXTEND, id: 'ord_more', status: 'refunded' })), 'given back, carry-on ended');
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'back to the month\'s fair use');
  const old = new Date(Date.now() - 45 * 86400000).toISOString();
  assert.equal(await w.plus.handle(order('order.refunded', p.id, { sub: 'sub_r', status: 'refunded', at: old })), 'an earlier month, nothing to stop');
  assert.equal(w.state.polarSubs.get('sub_r'), undefined);
  assert.equal(await w.plus.handle(order('order.refunded', p.id, { sub: 'sub_r', status: 'refunded' })), 'given back, stopped');
  assert.equal(w.state.polarSubs.get('sub_r'), 'canceled', 'Polar\'s revoked event then stops the key');
});

test('the Polar check says which rights the token has and the prices, never the token or what Polar answered', async () => {
  const { check } = require('../tools/polar-check');
  const seen = [];
  const request = async (url, opts) => {
    seen.push(opts.headers.Authorization);
    const path = url.replace('https://api.polar.sh', '');
    const reply = (status, body = { detail: 'secret detail' }) => new Response(JSON.stringify(body), { status });
    if (path.startsWith('/v1/refunds/')) return reply(403, { error: 'insufficient_scope', detail: 'secret detail' });
    if (path === '/v1/products/' + PLUS) return reply(200, { recurring_interval: 'month', prices: [{ amount_type: 'fixed', is_archived: false, price_amount: 1000, price_currency: 'usd' }] });
    if (path === '/v1/products/' + EXTEND) return reply(200, { prices: [{ amount_type: 'fixed', is_archived: false, price_amount: 1000, price_currency: 'usd' }] });
    if (opts.method === 'POST') return reply(422);
    if (opts.method === 'DELETE') return reply(404);
    return reply(200, { items: [] });
  };
  const out = await check({ POLAR_ACCESS_TOKEN: 'polar-token', POLAR_PLUS_PRODUCT_ID: PLUS, POLAR_EXTEND_PRODUCT_ID: EXTEND }, request);
  assert.match(out, /refunds:write \(giving a payment back\): MISSING \(insufficient_scope\)/);
  assert.match(out, /subscriptions:write \(stopping one\): allowed/);
  assert.match(out, /checkouts:write \(subscribing\): allowed/);
  assert.match(out, /orders:read \(payments and invoices in My Account\): allowed/);
  assert.match(out, /Closedhand subscription: 10\.00 USD, every month/);
  assert.match(out, /Carrying on past fair use: 10\.00 USD, once/);
  assert.doesNotMatch(out, /polar-token|secret detail/);
  assert.ok(seen.every(h => h === 'Bearer polar-token'));
});

test('one free month per person: someone who had the first month subscribes with no second one, also on a new account', async () => {
  const w = world();
  const had = await person({ freeKey: {} }, w);
  assert.equal((await w.plus.state(had.id)).free_month, undefined, 'the first month was the free one');
  await w.plus.checkout({ id: had.id });
  assert.equal(w.calls.at(-1).body.allow_trial, false);
  assert.equal(w.calls.at(-1).body.trial_interval, undefined);
  // The same sign-in on an account made afresh: starter_grants remembers it.
  const again = await person({}, w);
  assert.ok(await w.includedAi.forOwner(again.id), 'its first month given');
  await db.query('DELETE FROM included_ai_keys WHERE owner_id = $1', [again.id]);
  assert.equal((await w.plus.state(again.id)).free_month, undefined, 'had on an account before');
  assert.equal((await planFor(db, {}, again.id, undefined, w.includedAi)).plus_trial, undefined);
});

test('an account deleted during its free days leaves the rest to a new account with the same sign-in, to the same end, once', async () => {
  const w = world();
  const account = async () => (await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', 'g-plus-again', 'again@example.com') RETURNING id")).rows[0].id;
  const gone = async id => { await w.includedAi.forget(id); await db.query('DELETE FROM addresses WHERE owner_id = $1', [id]); await db.query('DELETE FROM owners WHERE id = $1', [id]); };
  const first = await account();
  assert.ok(await w.includedAi.forOwner(first));
  const ends = (await db.query('SELECT ends_at FROM included_ai_keys WHERE owner_id = $1', [first])).rows[0].ends_at;
  (await heldKey(w, first)).usage = 3.5;
  await gone(first);
  const second = await account();
  assert.ok(await w.includedAi.forOwner(second), 'the same sign-in, as a new account');
  assert.equal((await heldKey(w, second)).limit, 6.5, 'with what was left');
  const row = (await db.query('SELECT ends_at, granted_usd FROM included_ai_keys WHERE owner_id = $1', [second])).rows[0];
  assert.equal(row.ends_at.getTime(), ends.getTime(), 'to the same end');
  assert.equal(Number(row.granted_usd), 6.5);
  (await heldKey(w, second)).usage = 6.5;
  await gone(second);
  assert.equal(await w.includedAi.forOwner(await account()), null, 'used up: nothing new');
});

test("someone who never had the free month gets it as the subscription's first month, shown as such, and never again", async () => {
  const w = world();
  const p = await person({}, w);
  assert.equal((await w.plus.state(p.id)).free_month, true, 'offered before it is had');
  assert.equal((await planFor(db, {}, p.id)).plus_trial, true, 'and the computer is told, for what Closedhand says');
  await w.plus.handle(subscription('subscription.created', p.id, { status: 'trialing' }));
  await settled(p.id);
  const trying = await w.plus.state(p.id);
  assert.deepEqual([trying.active, trying.trial, trying.renews_at, trying.free_month], [true, true, '2026-12-01T00:00:00.000Z', undefined], 'in its free month: live, renewing when it ends');
  const plan = await planFor(db, {}, p.id);
  assert.deepEqual([plan.name, plan.trial, plan.renews_at], ['plus', true, '2026-12-01T00:00:00.000Z']);
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'trialing', cancel: true }));
  assert.deepEqual([(await w.plus.state(p.id)).trial, (await w.plus.state(p.id)).ends_at], [true, '2026-12-01T00:00:00.000Z'], 'cancelled in its free month: it ends then');
  await w.plus.handle(subscription('subscription.canceled', p.id, { status: 'canceled', cancel: true }));
  assert.equal((await w.plus.state(p.id)).free_month, undefined, 'once had, never again');
  await w.plus.checkout({ id: p.id });
  assert.equal(w.calls.at(-1).body.allow_trial, false);
  assert.equal(w.calls.at(-1).body.trial_interval, undefined);
  assert.equal((await planFor(db, {}, p.id)).plus_trial, undefined);
});

// One 7 free days per person, from claiming: subscribing during them charges
// nothing until they end, and they run on as they were, on their own limit;
// the paid months begin with the first payment. Someone who never had them
// has them as the monthly subscription's first 7 days, on the same terms.
test('subscribing during the free days keeps them as they were until they end, then the paid months begin; free days at checkout are on the same terms', async () => {
  const w = world();
  const p = await person({ freeKey: { usage: 3 } }, w);
  const ends = new Date(Date.now() + (2 * 24 + 3) * 3600000);
  await db.query('UPDATE included_ai_keys SET ends_at = $2 WHERE owner_id = $1', [p.id, ends]);
  assert.equal((await w.plus.state(p.id)).free_until, ends.toISOString(), 'the account page says when they end');
  assert.equal(await w.plus.cannotSubscribe({ id: p.id }, 1, false), null, 'nothing is charged now, so no box to tick');
  await w.plus.checkout({ id: p.id });
  assert.deepEqual([w.calls.at(-1).body.trial_interval, w.calls.at(-1).body.trial_interval_count], ['day', 3], 'free until they end, a day begun counting whole');
  await w.plus.handle(subscription('subscription.created', p.id, { status: 'trialing', start: new Date().toISOString(), end: ends.toISOString() }));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 10, 'the free days run on as they were, never a paid month before the payment');
  const trying = await w.plus.state(p.id);
  assert.deepEqual([trying.active, trying.trial, trying.free_until], [true, true, undefined]);
  assert.deepEqual(await w.plus.freeDaysLeft(p.id), {}, 'subscribed: nothing more to offer');
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'active', start: new Date().toISOString(), end: new Date(Date.now() + 30 * 86400000).toISOString() }));
  await new Promise(r => setTimeout(r, 100));
  assert.equal((await heldKey(w, p.id)).limit, 10, 'not before the payment');
  await w.plus.handle(charged(p.id));
  await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 30, 'the first payment: the 3 used, a month of fair use, and the 7 the free days left');

  const never = await person({}, w);
  await w.plus.handle(subscription('subscription.created', never.id, { status: 'trialing' }));
  await settled(never.id);
  assert.ok(await w.includedAi.collect(never.id));
  assert.equal((await heldKey(w, never.id)).limit, 10, "never had them: the subscription's first 7 days are them, on the free days' limit");
});

// Subscribing during the free days adds 7 more, once per person, with the use
// that goes with them; and a gift makes them 14 for whoever has one.
test('subscribing during the free days adds 7 more, once per person, and a gift of 14 brings the use of 14', async () => {
  const w = world(), DAY = 86400000;
  const claim = async (gift) => {
    const p = await person({}, w);
    if (gift) await db.query('UPDATE owners SET gift_days = 14, gift_until = $2 WHERE id = $1', [p.id, new Date(Date.now() + gift * DAY)]);
    assert.ok(await w.includedAi.forOwner(p.id, { ip: '198.51.100.' + people }));
    const left = await w.plus.freeDaysLeft(p.id);
    assert.deepEqual([left.ends?.toISOString(), left.subscribe?.startsWith('https://closedhand.com/subscribe?for=' + p.id + '.')], [(await w.plus.state(p.id)).free_until, true], 'what the welcome says');
    return p;
  };
  const plan = (id) => planFor(db, {}, id, undefined, w.includedAi);
  const p = await claim();
  assert.deepEqual([(await w.plus.state(p.id)).more_days, (await plan(p.id)).more_days, (await plan(p.id)).free_days], [7, 7, undefined], 'offered, on both sides');
  await w.plus.checkout({ id: p.id });
  assert.equal(w.calls.at(-1).body.trial_interval_count, 14, 'the 7 there are and 7 more');
  const end = new Date(Date.now() + 14 * DAY).toISOString();
  const started = subscription('subscription.created', p.id, { status: 'trialing', start: new Date().toISOString(), end });
  await w.plus.handle(started); await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 20, 'and the use of both');
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'trialing', start: new Date().toISOString(), end })); await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 20, 'added once, however often Polar says so');
  const now = await plan(p.id);
  assert.deepEqual([now.trial, now.free_days, now.renews_at], [true, 14, end], 'said as 14, to the day the subscription renews');
  // Set up again on another computer: the same days, the same use.
  (await heldKey(w, p.id)).usage = 5;
  await w.includedAi.forOwner(p.id, { ip: '198.51.100.9' });
  assert.deepEqual([(await heldKey(w, p.id)).limit, (await w.includedAi.usage(p.id))], [15, { limit: 20, used: 5 }]);
  // Then the paid months begin as for anyone, with what was left.
  await w.plus.handle(subscription('subscription.updated', p.id, { status: 'active', start: new Date().toISOString(), end: new Date(Date.now() + 30 * DAY).toISOString() })); await w.plus.handle(charged(p.id)); await settled(p.id);
  assert.equal((await heldKey(w, p.id)).limit, 35, 'a month of 20 and the 15 left');
  assert.equal((await plan(p.id)).free_days, undefined, 'nothing about free days once they are over');

  // Deleted and signed up again: what was left, and no second 7.
  const again = await claim();
  await db.query('UPDATE starter_grants SET extra_at = now() WHERE granted_at = (SELECT max(granted_at) FROM starter_grants)');
  assert.equal((await w.plus.state(again.id)).more_days, undefined);
  await w.plus.checkout({ id: again.id });
  assert.equal(w.calls.at(-1).body.trial_interval_count, 7);

  const gifted = await claim(3), late = await claim(-1);
  assert.equal((await heldKey(w, gifted.id)).limit, 20);
  assert.equal((await plan(gifted.id)).free_days, 14);
  assert.equal(Math.round((new Date((await plan(gifted.id)).ends_at) - Date.now()) / DAY), 14);
  assert.deepEqual([(await heldKey(w, late.id)).limit, (await plan(late.id)).free_days], [10, undefined], 'past its day, the usual 7');
  await w.plus.checkout({ id: gifted.id });
  assert.equal(w.calls.at(-1).body.trial_interval_count, 21, 'and 7 more on top of a gift too');
});

// Subscribed from the sign-up email, before Closedhand is set up: no free day
// passes and nothing is charged until it is, then the 7 run from that day.
test('subscribing before setup waits for it: the first charge is kept off, and the free days begin at setup', quiet(async () => {
  const w = world(), DAY = 86400000, inDays = n => new Date(Date.now() + n * DAY).toISOString();
  const held = async id => (await db.query('SELECT * FROM plus_subscriptions WHERE owner_id = $1', [id])).rows[0];
  const moved = () => w.calls.filter(c => c.method === 'PATCH' && c.body.trial_end), stopped = () => w.calls.filter(c => c.method === 'DELETE' && c.url.includes('/v1/subscriptions/')).length;
  const daysOff = at => Math.round((new Date(at) - Date.now()) / DAY);
  const until = async (what, why) => { for (let i = 0; i < 200; i++) { if (await what()) return; await new Promise(r => setTimeout(r, 10)); } throw new Error(why); };
  const start = async ({ end = 7, told = false } = {}) => {
    const p = await person({ early: true }, w);
    if (told) await db.query("INSERT INTO emails (owner_id, to_email, kind, state, sent_at) VALUES ($1, 'kit@example.com', 'sign-up', 'sent', '2027-01-01T07:00:00Z')", [p.id]);
    await w.plus.handle(subscription('subscription.created', p.id, { status: 'trialing', start: new Date().toISOString(), end: inDays(end) }));
    await settled(p.id);
    return p;
  };
  const p = await start();
  assert.deepEqual([(await w.plus.state(p.id)).waiting, (await held(p.id)).waiting_setup, await heldKey(w, p.id)], [true, true, undefined], 'nothing given yet');
  await w.plus.sweep();
  assert.equal(moved().length, 0, 'a week off: left alone');
  // Still not set up with days left: put off again, before Polar says a charge is coming.
  await db.query('UPDATE plus_subscriptions SET current_period_end = $2 WHERE owner_id = $1', [p.id, inDays(3.5)]);
  await w.plus.sweep();
  assert.deepEqual([moved().length, daysOff(moved()[0].body.trial_end), daysOff((await held(p.id)).current_period_end)], [1, 7, 7]);
  // Set up days later: the usual 7 free days, all of them.
  await db.query('UPDATE plus_subscriptions SET current_period_end = $2 WHERE owner_id = $1', [p.id, inDays(5)]);
  assert.ok(await w.includedAi.forOwner(p.id, { ip: '198.51.100.200' }));
  assert.equal((await heldKey(w, p.id)).limit, 10, 'the free days, as anyone has them');
  await connect(p.id);
  w.plus.setUp(p.id);
  await until(async () => !(await held(p.id)).waiting_setup, 'still waiting');
  await settled(p.id);
  assert.deepEqual([moved().length, daysOff(moved()[1].body.trial_end)], [2, 7], 'charged once they have run');
  const plan = await planFor(db, {}, p.id, undefined, w.includedAi);
  assert.deepEqual([plan.name, plan.trial, plan.free_days, daysOff(plan.renews_at), (await w.plus.state(p.id)).waiting], ['plus', true, undefined, 7, undefined]);
  w.plus.setUp(p.id); await w.plus.sweep(); await settled(p.id);
  assert.deepEqual([moved().length, (await heldKey(w, p.id)).limit], [2, 10], 'once, with the use of 7');

  // Told in their sign-up email that subscribing adds 7 more: they have them.
  const t = await start({ end: 14, told: true });
  assert.deepEqual([await w.plus.promised(t.id), await w.plus.promised(p.id)], [true, false]);
  assert.ok(await w.includedAi.forOwner(t.id, { ip: '198.51.100.202' }));
  await connect(t.id); w.plus.setUp(t.id);
  await until(async () => (await heldKey(w, t.id)).limit === 20, 'no use for the 7 more');
  assert.equal(daysOff(moved().at(-1).body.trial_end), 14);

  // Polar can't be told and the charge is a day away: stopped rather than charged.
  const q = await start();
  w.state.trialRefused = true;
  await db.query('UPDATE plus_subscriptions SET current_period_end = $2 WHERE owner_id = $1', [q.id, inDays(3)]);
  await w.plus.sweep();
  assert.equal(stopped(), 0, 'days left to try again');
  await db.query('UPDATE plus_subscriptions SET current_period_end = $2 WHERE owner_id = $1', [q.id, inDays(0.5)]);
  await w.plus.sweep();
  assert.equal(stopped(), 1);
  w.state.trialRefused = false;
  await w.plus.handle(subscription('subscription.revoked', q.id, { status: 'canceled', cancel: true }));
  await settled(q.id);
  assert.ok(await w.includedAi.forOwner(q.id, { ip: '198.51.100.201' }), 'and their own free days are still there');

  // Cancelled before setup, or never set up in 90 days: stopped, nothing charged.
  const c = await start();
  await w.plus.handle(subscription('subscription.canceled', c.id, { status: 'trialing', cancel: true, end: inDays(14) }));
  await until(async () => stopped() === 2, 'not stopped');
  await w.plus.handle(subscription('subscription.revoked', c.id, { status: 'canceled', cancel: true }));
  const never = await start();
  await db.query("UPDATE plus_subscriptions SET started_at = now() - interval '91 days' WHERE owner_id = $1", [never.id]);
  await w.plus.sweep();
  assert.equal(stopped(), 3);
}));

// An account made since the free trial takes a card: setting Closedhand up gives
// nothing by itself, the free trial is there to start, and one started from the
// email begins at setup, cancelled by then or not.
test('a new account has the free trial with a card, and one started before setup begins there', quiet(async () => {
  const w = world({ more: { INCLUDED_AI_CARD_FROM: '2020-01-01T00:00:00Z' } }), inDays = n => new Date(Date.now() + n * 86400000).toISOString();
  const bare = await person({}, w);
  assert.equal(await w.includedAi.forOwner(bare.id, { ip: '198.51.100.210' }), null);
  assert.equal((await w.plus.state(bare.id)).free_month, true, 'theirs to start');
  await w.plus.checkout(bare);
  assert.equal(w.calls.at(-1).body.trial_interval_count, 7);
  for (const [cancelled, ip] of [[false, '198.51.100.211'], [true, '198.51.100.212']]) {
    const p = await person({ early: true }, w);
    await w.plus.handle(subscription('subscription.created', p.id, { status: 'trialing', start: new Date().toISOString(), end: inDays(7) }));
    await settled(p.id);
    if (cancelled) await w.plus.handle(subscription('subscription.canceled', p.id, { status: 'canceled', cancel: true, end: inDays(7) }));
    await settled(p.id);
    assert.ok(await w.includedAi.forOwner(p.id, { ip }), cancelled ? 'cancelled' : 'running');
    assert.equal((await heldKey(w, p.id)).limit, 10);
  }
}));

// Subscribed in the chat on closedhand.com with no Closedhand on a computer
// (public/chat.js): the free days begin that day, what the chat uses is the
// subscription's own, and the computer goes on from there.
test('subscribing in the chat here: the free days begin at once, on one key the computer then goes on with', quiet(async () => {
  const w = world(), DAY = 86400000, inDays = n => new Date(Date.now() + n * DAY).toISOString();
  const p = await person({ early: true }, w);
  assert.deepEqual([await w.plus.chatOffer(p.id, 'GB'), await w.includedAi.forChat(p.id)], [{ price: '£6', days: 7 }, null]);
  const event = subscription('subscription.created', p.id, { status: 'trialing', start: new Date().toISOString(), end: inDays(7) });
  event.data.metadata = { chat: '1' };
  await w.plus.handle(event);
  await settled(p.id);
  const now = await w.plus.chatOffer(p.id, 'GB');
  assert.deepEqual([now.subscribed, now.trial, now.spent, (await w.plus.state(p.id)).waiting], [true, true, false, undefined], 'begun, not waiting for setup');
  const [one, two] = await Promise.all([w.includedAi.forChat(p.id), w.includedAi.forChat(p.id)]);
  const key = await heldKey(w, p.id);
  assert.deepEqual([one.key, two.key, key.limit, w.keys.size], [key.key, key.key, 10, 1], 'one key, with what free days have');
  assert.ok(!JSON.stringify((await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [p.id])).rows).includes(key.key), 'kept sealed');
  // Most of it used in the chat, then Closedhand set up: the rest goes on, and no second set of free days.
  key.usage = 6;
  const given = await w.includedAi.forOwner(p.id, { ip: '198.51.100.210' });
  await connect(p.id);
  assert.deepEqual([(await heldKey(w, p.id)).limit, (await heldKey(w, p.id)).key], [4, given.key]);
  assert.equal((await db.query('SELECT sealed FROM included_ai_keys WHERE owner_id = $1', [p.id])).rows[0].sealed, null);
  assert.deepEqual([await w.includedAi.freeUntil(p.id), await w.includedAi.moreDays(p.id), await w.plus.emailLink(p.id)], [null, 0, null]);

  // Setup could not make its key: the computer is handed the chat's, once.
  const q = await person({ early: true }, w), again = subscription('subscription.created', q.id, { status: 'trialing', start: new Date().toISOString(), end: inDays(7) });
  again.data.metadata = { chat: '1' };
  await w.plus.handle(again); await settled(q.id);
  const chats = await w.includedAi.forChat(q.id);
  assert.deepEqual([(await w.includedAi.collect(q.id)).key, await w.includedAi.collect(q.id)], [chats.key, null]);

  // Ended: back to what anyone has, and free days not given twice.
  await w.plus.handle(subscription('subscription.revoked', q.id, { status: 'canceled', cancel: true })); await settled(q.id);
  assert.deepEqual([await w.includedAi.forChat(q.id), await w.plus.chatOffer(q.id, 'GB')], [null, { price: '£6', days: 0 }]);
}));

test('subscribed from the email, then begun in the chat: the 7 days run from then, and setup adds none', quiet(async () => {
  const w = world(), DAY = 86400000, p = await person({ early: true }, w), routes = {};
  await w.plus.handle(subscription('subscription.created', p.id, { status: 'trialing', start: new Date().toISOString(), end: new Date(Date.now() + 40 * DAY).toISOString() }));
  await settled(p.id);
  assert.deepEqual([await w.plus.chatOffer(p.id, 'GB'), await w.includedAi.forChat(p.id)], [{ price: '£6', days: 7, waiting: true }, null]);
  w.plus.register({ get() {}, post: (path, fn) => { routes[path] = fn; } }, { sessions: { owner: () => p.id } });
  const ask = async (who = p.id, body = {}) => {
    const res = { set() { return res; }, status(n) { res.code = n; return res; }, json(o) { res.body = o; return res; } };
    w.plus.register({ get() {}, post: (path, fn) => { routes[path] = fn; } }, { sessions: { owner: () => who } });
    await routes['/api/plus/chat']({ headers: { origin: 'https://closedhand.com' }, get: name => (name === 'cf-ipcountry' ? 'JP' : undefined), body }, res);
    return [res.code || 200, res.body];
  };
  assert.deepEqual(await ask(), [200, { begun: true }]);
  const moved = w.calls.filter(c => c.method === 'PATCH' && c.body.trial_end);
  assert.equal(Math.round((new Date(moved[0].body.trial_end) - Date.now()) / DAY), 7);
  assert.deepEqual([(await w.plus.state(p.id)).waiting, !!(await w.includedAi.forChat(p.id))], [undefined, true]);
  await connect(p.id); w.plus.setUp(p.id); await w.plus.sweep();
  assert.equal(w.calls.filter(c => c.method === 'PATCH' && c.body.trial_end).length, 1, 'not moved again');

  // Someone new goes to Polar's page with the free days first, and comes back to the chat.
  const n = await person({ early: true }, w);
  assert.deepEqual(await ask(n.id), [200, { url: PAY_PAGE }]);
  const made = w.calls.filter(c => c.url.endsWith('/v1/checkouts/')).at(-1).body;
  assert.deepEqual([made.currency, made.trial_interval_count, made.success_url, made.metadata], ['jpy', 7, 'https://closedhand.com/chat?subscribed=1', { owner_id: n.id, chat: '1' }]);
  // With no free days left, only once the payment that starts at once is agreed to.
  await db.query("INSERT INTO plus_subscriptions (owner_id, polar_subscription_id, status, started_at) VALUES ($1, 'sub_old', 'canceled', now())", [n.id]);
  assert.equal((await ask(n.id))[0], 400);
  assert.equal((await ask(n.id, { agreed: true }))[0], 200);
  assert.equal(w.calls.filter(c => c.url.endsWith('/v1/checkouts/')).at(-1).body.allow_trial, false);
}));

// The page the card form is on: only what this server made, by its signed number.
test('the payment page shows a payment made here and no other', quiet(async () => {
  const id = '11111111-2222-4333-8444-555555555555', w = world(), made = w.state.made = { id, url: 'https://polar.sh/checkout/polar_c_fixture', status: 'open', success_url: 'https://closedhand.com/chat?subscribed=1',
    product_id: PLUS, trial_interval: 'day', trial_interval_count: 7, amount: 3200, currency: 'jpy', metadata: { owner_id: 'x', chat: '1' } };
  const pay = id + '.' + crypto.createHmac('sha256', 'k'.repeat(44)).update('pay:' + id).digest('base64url');
  assert.deepEqual(await w.plus.payment(pay), { url: made.url, then: made.success_url, back: '/chat', paid: false, days: 7, months: 1, price: '¥3,200' });
  const asked = w.calls.length;
  for (const other of [undefined, '', id, pay.slice(0, -1) + (pay.endsWith('A') ? 'B' : 'A'), pay.replace('1111', '9999'), { id }]) assert.equal(await w.plus.payment(other), null);
  assert.equal(w.calls.length, asked, 'nothing else is even looked up');
  Object.assign(made, { trial_interval: null, trial_interval_count: null, amount: 2000, currency: 'usd', metadata: { owner_id: 'x' }, status: 'succeeded' });
  assert.deepEqual([(await w.plus.payment(pay)).days, (await w.plus.payment(pay)).price, (await w.plus.payment(pay)).back, (await w.plus.payment(pay)).paid], [0, '$20', '/account', true]);
  Object.assign(made, { metadata: { chat: '1', email: '1' }, status: 'expired' });
  assert.deepEqual(await w.plus.payment(pay), { gone: true, back: '/start' });
}));

// Polar joins a checkout to whichever customer has the email typed there.
test('a payment goes to the account its checkout was made for, and two accounts on one customer never see each other\'s card or invoices', quiet(async () => {
  const w = world(), other = await person({}, w), p = await person({}, w);
  await w.plus.handle(subscription('subscription.active', other.id)); await settled(other.id);
  const joined = subscription('subscription.active', p.id);
  Object.assign(joined.data, { customer_id: 'cus_' + other.id.slice(0, 8), customer: { id: 'cus_' + other.id.slice(0, 8), external_id: other.id }, metadata: { owner_id: p.id } });
  assert.equal(await w.plus.handle(joined), 'subscription active'); await settled(p.id);
  assert.deepEqual([(await w.plus.state(p.id)).active, (await w.plus.row(other.id)).polar_subscription_id], [true, 'sub_' + other.id.slice(0, 8)]);
  await assert.rejects(w.plus.cardSession(other.id), /two accounts/);
  await assert.rejects(w.plus.portal({ id: p.id }), /two accounts/);
  // For an account since deleted, it is never given to whoever the customer was.
  joined.data.metadata.owner_id = crypto.randomUUID(); joined.data.id = 'sub_gone';
  assert.equal(await w.plus.handle(joined), 'no account, stopped');
}));

// The link in the emails takes a payment with no signing in, so it goes only
// to an email its sign-in proved.
test('an email nobody proved is theirs never carries the link that pays for the account', quiet(async () => {
  const w = world({ more: { INCLUDED_AI_CARD_FROM: '2026-01-01T00:00:00Z' } });
  const made = async (provider, subject, proved) => (await db.query('INSERT INTO owners (provider, subject, email, email_verified) VALUES ($1, $2, $3, $4) RETURNING id', [provider, subject, 'link' + (++people) + '@example.com', proved])).rows[0].id;
  const work = await made('microsoft', crypto.randomUUID() + ':' + crypto.randomUUID(), false);
  const home = await made('microsoft', '9188040d-6c67-4c5b-b112-36a304b66dad:' + crypto.randomUUID(), false);
  const google = await made('google', 'g-link-' + people, true);
  assert.equal(await w.plus.emailLink(work), 'https://closedhand.com/start');
  for (const id of [home, google]) assert.match(await w.plus.emailLink(id), new RegExp('subscribe\\?for=' + id));
}));
