// The Managed Models subscription: Closedhand Managed Models carried on after the free month, paid
// every month, every 6 months or every 12 (one product for each, for less a
// month the longer it is), renewing until cancelled. Polar sells it (it is
// the merchant of record: it takes the card, charges tax and handles refunds),
// so nothing about a payment is kept here, only what the subscription allows.
// The person subscribes from their account on closedhand.com; Polar tells
// closedhand.com what happened through signed webhooks; the account's NEAR AI
// key (included-ai.js) is then set to the fair-use ceiling, or stopped when the
// subscription ends. However long the paid period, the fair use is a month's
// and renews each month of it (lib/months.js fairUseMonth). Cancelling stops
// the next renewal and the period paid runs to its end. Managing or cancelling
// happens in Polar's customer portal. Past fair use, a one-time purchase
// carries the person on to the end of the month. Paying ahead in crypto
// instead is lib/ahead.js.
const crypto = require('crypto');
const { equal } = require('./session');
const { fairUseMonth } = require('./months');
const { planFor } = require('./plan');
const { isAnonymous, PERSONAL_ACCOUNTS_TENANT } = require('./owners');

const LIVE = ['active', 'trialing', 'past_due'];
// Most of a month's fair use: the account page offers carrying on from here.
const NEARLY_USED = 0.8;
// The currency each country pays in: pounds in the UK and its islands, euros
// in the euro area, yen in Japan, dollars everywhere else.
const EURO = new Set(['AT', 'BE', 'HR', 'CY', 'EE', 'FI', 'FR', 'DE', 'GR', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PT', 'SK', 'SI', 'ES', 'AD', 'MC', 'SM', 'VA', 'ME', 'XK']);
function currencyFor(country) {
  const code = String(country || '').toUpperCase();
  if (['GB', 'GG', 'JE', 'IM'].includes(code)) return 'gbp';
  if (EURO.has(code)) return 'eur';
  if (code === 'JP') return 'jpy';
  return 'usd';
}
// Polar's clock and ours may differ a little; anything older is a replay.
const TOLERANCE_S = 5 * 60;

// The keys a webhook may be signed with. A secret made since 8 September 2026
// is a Standard Webhooks secret: "whsec_" then the key in base64. An older one
// signs with the UTF-8 bytes of the whole string. Both are tried, as Polar's
// own libraries do.
function signingKeys(secret) {
  const keys = [Buffer.from(secret, 'utf8')];
  const encoded = secret.startsWith('whsec_') ? secret.slice(6) : secret;
  if (/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) {
    const key = Buffer.from(encoded, 'base64');
    if (key.length >= 16) keys.unshift(key);
  }
  return keys;
}

// Standard Webhooks: webhook-signature carries one or more "v1,<base64>",
// each an HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<body>".
function verify(headers, raw, secret, now = Date.now()) {
  const id = headers['webhook-id'], at = headers['webhook-timestamp'], signature = headers['webhook-signature'];
  if (!secret || !id || !at || !signature || !Buffer.isBuffer(raw)) return false;
  const seconds = Number(at);
  if (!Number.isFinite(seconds) || Math.abs(now / 1000 - seconds) > TOLERANCE_S) return false;
  const signed = Buffer.concat([Buffer.from(`${id}.${at}.`, 'utf8'), raw]);
  const given = String(signature).split(' ').map(part => part.split(',')).filter(([v, sig]) => v === 'v1' && sig).map(([, sig]) => sig);
  return signingKeys(secret).some(key => {
    const expected = crypto.createHmac('sha256', key).update(signed).digest('base64');
    return given.some(sig => equal(sig, expected));
  });
}

// What the person agrees to before a payment that charges at once.
const AGREE = 'This payment starts straight away, so it needs your agreement first.';
// An account made with an account number never pays by card (account-number.js).
const CARDLESS = 'Your Closedhand account uses an account number, so you pay ahead in crypto, never by card.';

function create({ db, env = process.env, request = fetch, includedAi, ahead = null, notices = null, baseUrl = 'https://closedhand.com' }) {
  const API = env.POLAR_SERVER === 'sandbox' ? 'https://sandbox-api.polar.sh' : 'https://api.polar.sh';
  // Where Polar's own forms are served, to frame in My Account.
  const WEB = env.POLAR_SERVER === 'sandbox' ? 'https://sandbox.polar.sh' : 'https://polar.sh';
  const token = String(env.POLAR_ACCESS_TOKEN || '');
  const webhookSecret = String(env.POLAR_WEBHOOK_SECRET || '');
  const plusProduct = String(env.POLAR_PLUS_PRODUCT_ID || '');
  const extendProduct = String(env.POLAR_EXTEND_PRODUCT_ID || '');
  // The subscription renewing every 6 or 12 months: a product for each.
  const longProducts = { 6: String(env.POLAR_6_MONTHS_PRODUCT_ID || ''), 12: String(env.POLAR_12_MONTHS_PRODUCT_ID || '') };
  // How many months a subscription product renews every, or 0 for any other product.
  const everyOf = product => !product ? 0 : product === plusProduct ? 1 : Number(Object.keys(longProducts).find(m => longProducts[m] === product)) || 0;
  const enabled = () => !!(token && webhookSecret && plusProduct && includedAi?.enabled());
  const longerOn = () => enabled() && !!longProducts[6] && !!longProducts[12];
  const ours = product => !!product && (everyOf(product) > 0 || product === extendProduct);

  async function api(path, method = 'GET', body) {
    const response = await request(API + path, {
      method,
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    let json = null;
    try { json = text ? JSON.parse(text) : null; } catch (_) { /* not JSON */ }
    if (!response.ok) throw Object.assign(new Error(`Polar answered ${response.status} to ${method} ${path}`), { status: response.status, reason: String(json?.error || '') });
    return json;
  }

  async function row(ownerId) {
    return (await db.query('SELECT * FROM plus_subscriptions WHERE owner_id = $1', [ownerId])).rows[0] || null;
  }

  async function tellStarted(ownerId, status, every, waiting, { chat, email } = {}) {
    if (!notices) return;
    try {
      const { name } = await notices.who(ownerId);
      const renews = every > 1 ? `every ${every} months` : 'every month';
      await notices.queue(chat === '1'
        ? `Closedhand: ${name} subscribed ${email === '1' ? 'from our email' : 'in the chat on closedhand.com'}, ${status === 'trialing' ? 'with the free trial first' : 'paying at once'}. Closedhand is not on their computer yet.`
        : waiting
        ? `Closedhand: ${name} subscribed from the sign-up email, before setting Closedhand up. Nothing is charged until their free trial has run.`
        : status === 'trialing'
        ? `Closedhand: ${name} started the subscription, renewing ${renews}, with the free trial first.`
        : `Closedhand: ${name} subscribed, renewing ${renews}.`);
    } catch (e) { console.error('[operator] notice:', e.message); }
  }

  // Stops a subscription at Polar now. Gone already, or already cancelled, is
  // done; any other refusal (a token without the right to cancel answers 403
  // too) throws, so whatever asked tries again.
  async function revoke(subscriptionId) {
    try { await api('/v1/subscriptions/' + encodeURIComponent(subscriptionId), 'DELETE'); }
    catch (e) { if (e.status !== 404 && !(e.status === 403 && /AlreadyCanceled/i.test(e.reason))) throw e; }
  }
  // Gives a payment back in full, for a purchase that bought nothing. One
  // already given back is done; any other refusal (a token without the right
  // to refund) throws, so Polar sends the event again.
  async function refund(order, reason) {
    const amount = Number(order.refundable_amount ?? order.net_amount ?? 0);
    if (typeof order.id !== 'string' || !(amount > 0)) return;
    try { await api('/v1/refunds/', 'POST', { order_id: order.id, reason, amount }); }
    catch (e) { if (!(e.status === 403 && /refund/i.test(e.reason))) throw e; }
  }
  // A subscription as Polar has it now, or null when Polar has none.
  async function atPolar(subscriptionId) {
    try { return await api('/v1/subscriptions/' + encodeURIComponent(subscriptionId)); }
    catch (e) { if (e.status === 404) return null; throw e; }
  }
  // Whether the account already holds another subscription that Polar still
  // runs: then this one is a second one and buys nothing. One Polar has ended
  // whose last event is still on its way is not.
  async function holdsAnother(ownerId, subscriptionId) {
    const held = await row(ownerId);
    if (!held || held.polar_subscription_id === subscriptionId || !LIVE.includes(held.status)) return false;
    return LIVE.includes(String((await atPolar(held.polar_subscription_id))?.status || ''));
  }

  // What the account page and the person's computer are told: whether it is
  // on, when it renews or ends, and whether most of this month's fair use is
  // used. Never anything about the payment or an amount.
  async function state(ownerId) {
    const sub = ownerId ? await row(ownerId) : null;
    const active = !!sub && LIVE.includes(sub.status);
    const until = sub?.current_period_end ? new Date(sub.current_period_end).toISOString() : null;
    const plan = ahead && ownerId ? await ahead.running(ownerId) : null;
    const used = active || plan ? await includedAi.usage(ownerId).catch(() => null) : null;
    const month = active ? fairUseMonth(sub) : null;
    // In the free days set up at claiming: a subscription taken now first
    // charges when they end (trialDays).
    const freeUntil = !sub && ownerId && enabled() ? await includedAi.freeUntil(ownerId) : null;
    const more = freeUntil ? await includedAi.moreDays(ownerId) : 0;
    return {
      available: enabled(),
      active,
      // Renewing every 6 or 12 months rather than every month.
      ...(active && Number(sub.every_months) > 1 ? { every: Number(sub.every_months) } : {}),
      // Paid ahead in crypto, until when.
      ...(plan ? { ahead_until: new Date(plan.ends_at).toISOString() } : {}),
      // In its free first month, or able to start with one.
      ...(active && sub.status === 'trialing' ? { trial: true } : {}),
      // Its free days begin once Closedhand is set up (early, below).
      ...(active && sub.waiting_setup ? { waiting: true } : {}),
      ...(ownerId && await freeMonth(ownerId) ? { free_month: true } : {}),
      ...(freeUntil ? { free_until: freeUntil.toISOString() } : {}),
      ...(more ? { more_days: more } : {}),
      ...(active && until ? (sub.cancel_at_period_end ? { ends_at: until } : { renews_at: until }) : {}),
      // This month of fair use carried on already, by card or in crypto.
      extended: active ? !!month && !!sub.extended_for && new Date(sub.extended_for).getTime() === month.from.getTime() : !!plan && ahead.extended(plan),
      nearly: !!used && used.used >= used.limit * NEARLY_USED,
    };
  }

  // The prices people see, in their own currency, which the checkout is told to
  // charge in too (checkoutFor). Read from the products (each has a price per
  // currency, in its smallest unit) once an hour.
  let priced = { at: 0, list: null };
  async function priceList() {
    if (priced.list && Date.now() - priced.at < 3600000) return priced.list;
    const list = {};
    for (const [name, id] of [['plus', plusProduct], ['extend', extendProduct], ['6', longProducts[6]], ['12', longProducts[12]]]) {
      if (!id) continue;
      const product = await api('/v1/products/' + encodeURIComponent(id));
      list[name] = {};
      for (const price of product?.prices || []) {
        if (price.amount_type === 'fixed' && !price.is_archived && Number.isInteger(price.price_amount)) list[name][String(price.price_currency).toLowerCase()] = price.price_amount;
      }
    }
    priced = { at: Date.now(), list };
    return list;
  }
  // The currency a product is sold in where the person is: theirs if it has a
  // price in it, else dollars.
  const payIn = (amounts, country) => [currencyFor(country), 'usd', ...Object.keys(amounts || {})].find(c => amounts?.[c] !== undefined);
  // A card payment in dollars, by what the subscription costs in each currency,
  // for the maintainer's total. null for a currency it has no price in.
  async function inDollars(amount, currency) {
    const { plus: each = {} } = await priceList(), code = String(currency || 'usd').toLowerCase();
    return code === 'usd' ? amount / 100 : each.usd && each[code] ? amount * each.usd / each[code] / 100 : null;
  }
  // "£6", "€7" or "$8" for where the person is (Cloudflare's country), or
  // null when Polar's prices can't be read just now.
  async function prices(country) {
    if (!enabled()) return null;
    try {
      const list = await priceList();
      const label = (amounts) => {
        const currency = payIn(amounts, country);
        return currency ? money(amounts[currency], currency) : null;
      };
      return { plus: label(list.plus), extend: label(list.extend) };
    } catch (e) {
      console.error('[plus] prices:', e.message);
      return null;
    }
  }

  // The subscription every 6 or 12 months where the person is: each with its
  // price and what that comes to a month. Empty when off or unreadable.
  async function longerPrices(country) {
    if (!longerOn()) return [];
    try {
      const list = await priceList();
      const out = [];
      for (const months of [6, 12]) {
        const amounts = list[String(months)];
        if (!amounts) continue;
        const currency = payIn(amounts, country);
        if (currency) out.push({ months, price: money(amounts[currency], currency), monthly: money(Math.round(amounts[currency] / months), currency) });
      }
      return out;
    } catch (e) {
      console.error('[plus] prices:', e.message);
      return [];
    }
  }

  // "£6", "€7", "$8" or "¥900": an amount in the currency's smallest unit, as
  // Polar has it (cents, but whole yen), written as people in that currency do.
  function money(cents, currency) {
    if (!Number.isInteger(cents) || typeof currency !== 'string') return null;
    const locale = { gbp: 'en-GB', eur: 'en-IE' }[currency.toLowerCase()] || 'en-US';
    const style = { style: 'currency', currency: currency.toUpperCase() }, digits = new Intl.NumberFormat(locale, style).resolvedOptions().maximumFractionDigits, unit = 10 ** digits;
    return new Intl.NumberFormat(locale, { ...style, minimumFractionDigits: cents % unit ? digits : 0, maximumFractionDigits: digits }).format(cents / unit);
  }

  // Polar's checkout for one product, tied to this account by its own ID, so
  // the webhooks that follow can name it. origin: the personal URL that frames
  // it in My Account, which Polar then lets show it.
  // Each person has 7 free days of Managed Models, once, set up when they
  // claim their personal URL. Subscribing during them adds 7 more, once, and
  // charges nothing until those end too, whatever the length: the
  // subscription carries on from there.
  // Someone who did not get them then (another sign-up from the same
  // connection, or none to give at the time) has them as the monthly
  // subscription's first 7 days instead (INCLUDED_AI_TRIAL_DAYS, so both are
  // the same length). Either way Polar takes the card, charges nothing until
  // they end and emails three days before they do (Polar's trials). Any trial
  // set on the product in Polar is turned off for everyone else.
  async function freeMonth(ownerId) {
    return enabled() && !!ownerId && !(await row(ownerId)) && !(await includedAi.hadFreeMonth(ownerId));
  }
  // The days free before a subscription taken now first charges, or 0 when
  // it charges at once. Polar's trials run in whole days, so a day begun
  // counts whole.
  async function trialDays(ownerId, every = 1) {
    if (!enabled() || !ownerId || await row(ownerId)) return 0;
    const until = await includedAi.freeUntil(ownerId);
    if (until) return Math.max(1, Math.ceil((until.getTime() - Date.now()) / 86400000)) + await includedAi.moreDays(ownerId);
    return every === 1 && await freeMonth(ownerId) ? includedAi.trialDays : 0;
  }
  // Polar joins a checkout to whichever customer already has the email typed
  // there, so two accounts can sit on one customer, whose forms would show each
  // the other's card.
  const sharedCustomer = async (ownerId, customer) => (await db.query('SELECT 1 FROM plus_subscriptions WHERE polar_customer_id = $1 AND owner_id <> $2', [customer, ownerId])).rowCount > 0;
  // A short session for the account's customer at Polar.
  async function sessionFor(ownerId, extra = {}) {
    const customer = (await row(ownerId))?.polar_customer_id;
    if (customer && await sharedCustomer(ownerId, customer)) throw new Error('this customer at Polar is on two accounts');
    return api('/v1/customer-sessions/', 'POST', { ...(customer ? { customer_id: customer } : { external_customer_id: ownerId }), ...extra });
  }
  async function checkoutFor(owner, country, product, back, origin, trial = 0, extra = {}) {
    // Left unsaid, Polar asks for dollars: it sees this server, not the person.
    const list = await priceList().catch(e => { console.error('[plus] prices:', e.message); return {}; });
    const currency = payIn(list[{ [plusProduct]: 'plus', [extendProduct]: 'extend', [longProducts[6]]: '6', [longProducts[12]]: '12' }[product]], country);
    // Subscribing is on a page of ours, or in My Account on their personal URL
    // (origin). Carrying on has nothing to cancel: Polar's own page says it all.
    const here = origin || product !== extendProduct;
    const asked = {
      products: [product],
      allow_discount_codes: false,
      ...(currency ? { currency } : {}),
      ...(trial > 0 ? { trial_interval: 'day', trial_interval_count: trial } : { allow_trial: false }),
      external_customer_id: owner.id,
      ...(owner.email ? { customer_email: owner.email } : {}),
      success_url: baseUrl + (back.startsWith('/') ? back : '/account?plus=' + back),
      ...(here ? { embed_origin: origin || baseUrl } : {}),
      metadata: { owner_id: owner.id, ...extra },
    };
    // The form starts with their country chosen. One Polar won't take (it sells
    // nothing there, or Cloudflare has a code of its own) is left for them to pick.
    const made = await (/^[A-Z]{2}$/.test(country || '') ? api('/v1/checkouts/', 'POST', { ...asked, customer_billing_address: { country } })
      .catch(e => { if (e.status === 422) return null; throw e; }) : null) || await api('/v1/checkouts/', 'POST', asked);
    if (typeof made?.url !== 'string' || !made.url.startsWith('https://') || !made.id) throw new Error('Polar did not return a checkout');
    return origin || !here ? made.url : `${baseUrl}/pay#${made.id}.${payMark(made.id)}`;
  }
  // The page here that Polar's form is shown on (public/pay.js) asks what it
  // is for, by the number it was made with. Signed, so only what this server
  // made is ever looked up or shown: nobody can put a payment of their own on it.
  const payMark = id => crypto.createHmac('sha256', String(env.TOKEN_ENCRYPTION_KEY || '')).update('pay:' + id).digest('base64url');
  async function payment(value) {
    const [, id, signature] = /^([\w-]{1,64})\.([\w-]{43})$/.exec(String(value || '')) || [];
    const made = id && equal(signature, payMark(id)) ? await api('/v1/checkouts/' + id).catch(e => { if (e.status === 404) return null; throw e; }) : null;
    if (!made) return null;
    const back = made.metadata?.email ? '/start' : made.metadata?.chat ? '/chat' : '/account';
    if (made.status === 'expired') return { gone: true, back };
    return { url: made.url, then: made.success_url, back, paid: ['confirmed', 'succeeded'].includes(made.status),
      days: made.trial_interval === 'day' ? made.trial_interval_count || 0 : 0, months: everyOf(made.product_id), price: money(made.amount, made.currency) };
  }
  // Subscribing every month, or every 6 or 12 months, free until the free
  // days end (trialDays).
  const checkout = async (owner, country, origin, every = 1) =>
    checkoutFor(owner, country, every === 1 ? plusProduct : longProducts[every], 'welcome', origin, await trialDays(owner.id, every));
  // Starting the free trial from an email (lib/signup-email.js): its button
  // carries who it is for, signed, so it goes to Polar's page with no signing
  // in. All it opens is a payment for that account: once it has a
  // subscription, the link only leads to signing in.
  const mark = ownerId => crypto.createHmac('sha256', String(env.TOKEN_ENCRYPTION_KEY || '')).update('subscribe-link:' + ownerId).digest('base64url');
  // An email the sign-in never proved is theirs (a work directory says what it
  // likes; Microsoft checks a personal account's) gets the page to sign up on
  // instead: the link could have someone else pay for the account.
  const proved = async ownerId => (await db.query("SELECT 1 FROM owners WHERE id = $1 AND (email_verified OR provider = 'microsoft' AND subject LIKE $2)", [ownerId, PERSONAL_ACCOUNTS_TENANT + ':%'])).rowCount > 0;
  const linkFor = async ownerId => (await proved(ownerId) ? `${baseUrl}/subscribe?for=${ownerId}.${mark(ownerId)}` : baseUrl + '/start');
  const emailLink = async ownerId => (await freeMonth(ownerId) ? linkFor(ownerId) : null);
  // Its free trial running now, and not waiting for setup to begin.
  const onTrial = async ownerId => { const sub = await row(ownerId); return sub?.status === 'trialing' && !sub.waiting_setup; };
  // For the welcome after setup: the day the free days end and the same link,
  // while subscribing would still add more.
  async function freeDaysLeft(ownerId) {
    const ends = enabled() && !(await row(ownerId)) && await includedAi.moreDays(ownerId) ? await includedAi.freeUntil(ownerId) : null;
    return ends ? { ends, subscribe: await linkFor(ownerId) } : {};
  }
  function linkedOwner(value) {
    const [, id, signature] = /^([0-9a-f-]{36})\.([\w-]{43})$/.exec(String(value || '')) || [];
    return id && equal(signature, mark(id)) ? id : null;
  }
  // Paid for before Closedhand is set up: the free days there will be, as in
  // the chat here. They begin at setup, so until then the subscription's first
  // charge is kept that far off, and setting up puts it at their end.
  const earlyDays = async ownerId => await includedAi.startDays(ownerId) + (await promised(ownerId) ? includedAi.extraDays : 0);
  // For a day the sign-up email said subscribing adds 7 more, and whoever was
  // sent that one has them. Nobody is left to wait by April 2027: remove then.
  const promised = async ownerId => (await db.query(
    "SELECT 1 FROM emails WHERE owner_id = $1 AND kind = 'sign-up' AND sent_at BETWEEN '2026-12-31T16:18Z' AND '2027-01-01T11:42Z' LIMIT 1", [ownerId])).rowCount > 0;
  const DAY = 86400000, WAITS_DAYS = 90;
  // Moves the day a subscription in its free days first charges.
  async function chargeOn(ownerId, id, at) {
    const now = await api('/v1/subscriptions/' + encodeURIComponent(id), 'PATCH', { trial_end: new Date(at).toISOString() });
    await db.query('UPDATE plus_subscriptions SET current_period_end = $3, updated_at = now() WHERE owner_id = $1 AND polar_subscription_id = $2', [ownerId, id, now?.current_period_end || new Date(at)]);
  }
  const begun = (ownerId, id) => db.query('UPDATE plus_subscriptions SET waiting_setup = false, key_synced = false, updated_at = now() WHERE owner_id = $1 AND polar_subscription_id = $2', [ownerId, id]);
  // Someone who subscribed from the email and would rather begin in the chat
  // here (lib/ask.js chat): all their free days begin now, not at setup.
  async function beginNow(ownerId) {
    const sub = await row(ownerId);
    if (!sub?.waiting_setup || sub.status !== 'trialing' || sub.cancel_at_period_end) return false;
    await chargeOn(ownerId, sub.polar_subscription_id, Date.now() + await earlyDays(ownerId) * DAY);
    await begun(ownerId, sub.polar_subscription_id);
    await sync(ownerId).catch(e => console.error('[plus] key not set yet:', e.message));
    return true;
  }
  async function early(ownerId) {
    const sub = await row(ownerId);
    if (!sub?.waiting_setup || sub.status !== 'trialing') return;
    const id = sub.polar_subscription_id, end = new Date(sub.current_period_end || 0).getTime();
    const charge = at => chargeOn(ownerId, id, at);
    if ((await db.query('SELECT 1 FROM addresses WHERE owner_id = $1 AND activated_at IS NOT NULL', [ownerId])).rowCount) {
      // Cancelled already: it ends as it is, and nothing is charged.
      if (!sub.cancel_at_period_end) {
        const until = await includedAi.freeUntil(ownerId), more = await promised(ownerId) ? includedAi.extraDays * DAY : 0;
        if (!more) await includedAi.noMore(ownerId);
        await charge(until ? Math.max(until.getTime(), Date.now()) + more : Date.now() + await earlyDays(ownerId) * DAY);
      }
      await begun(ownerId, id);
      return sync(ownerId);
    }
    // Never set up, or cancelled before it was: stopped, with nothing charged.
    if (sub.cancel_at_period_end || Date.now() - new Date(sub.started_at).getTime() > WAITS_DAYS * DAY) return revoke(id);
    // Four days off, before Polar's own email, at three, says a charge is coming.
    if (end - Date.now() > 4 * DAY) return;
    try { await charge(Date.now() + await earlyDays(ownerId) * DAY); }
    // It can't be moved and is nearly here: stopped rather than charged.
    catch (e) { if (end - Date.now() < DAY) await revoke(id); throw e; }
  }
  const setUp = ownerId => { early(ownerId).catch(e => console.error('[plus] free days not begun yet:', e.message)); };
  const extend = (owner, country, origin) => checkoutFor(owner, country, extendProduct, 'extended', origin);
  // Why subscribing this way can't start now, as words for the person, or
  // null when it can: the lengths there are, and agreeing first to a payment
  // that charges at once (any with no free days first).
  async function cannotSubscribe(owner, every, agreed) {
    if (await isAnonymous(db, owner.id)) return CARDLESS;
    if (![1, 6, 12].includes(every) || (every > 1 && !longerOn())) return 'Choose every month, every 6 months or every 12 months.';
    if (agreed !== true && !(await trialDays(owner.id, every))) return AGREE;
    return null;
  }

  // My Account's subscription, asked for by the person's computer. Each answers
  // null when there is nothing to do it to.
  // Polar's form for the card, framed on the personal URL: a short session
  // for this account's customer at Polar, which can do nothing else here.
  async function cardSession(ownerId) {
    const sub = await row(ownerId);
    if (!sub || !LIVE.includes(sub.status)) return null;
    const made = await sessionFor(ownerId);
    if (typeof made?.token !== 'string') throw new Error('Polar did not return a session');
    return { token: made.token, web: WEB };
  }
  // The card the subscription is paid with, as Polar shows it to its own
  // customer: brand, last four digits and expiry, never kept here. Read
  // through a short customer session, the only way Polar gives it.
  async function cardOnFile(ownerId) {
    const sub = await row(ownerId);
    if (!sub || !LIVE.includes(sub.status)) return null;
    const made = await sessionFor(ownerId);
    if (typeof made?.token !== 'string') return null;
    const portal = async (path) => {
      const response = await request(API + path, { headers: { Authorization: 'Bearer ' + made.token, Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
      return response.ok ? response.json() : null;
    };
    const [me, list] = await Promise.all([portal('/v1/customer-portal/customers/me'), portal('/v1/customer-portal/customers/me/payment-methods?limit=10')]);
    const cards = (list?.items || []).filter(m => /^\d{4}$/.test(String(m?.method_metadata?.last4 || '')));
    const card = cards.find(m => m.id === me?.default_payment_method_id) || cards[0];
    if (!card) return null;
    const { brand, last4, exp_month: month, exp_year: year } = card.method_metadata;
    return {
      brand: typeof brand === 'string' ? brand.slice(0, 20) : null,
      last4,
      expires: Number.isInteger(month) && Number.isInteger(year) ? String(month).padStart(2, '0') + '/' + String(year).slice(-2) : null,
    };
  }
  // Cancelling keeps the subscription to the end of the paid month, and until then
  // it can be kept after all.
  async function setCancel(ownerId, cancel) {
    const sub = await row(ownerId);
    if (!sub || !LIVE.includes(sub.status)) return null;
    const now = await api('/v1/subscriptions/' + encodeURIComponent(sub.polar_subscription_id), 'PATCH', { cancel_at_period_end: cancel === true });
    await db.query('UPDATE plus_subscriptions SET cancel_at_period_end = $3, updated_at = now() WHERE owner_id = $1 AND polar_subscription_id = $2',
      [ownerId, sub.polar_subscription_id, now?.cancel_at_period_end === true]);
    return state(ownerId);
  }
  // The customer Polar knows this account as, from its subscription, or null.
  const customerOf = async ownerId => (await row(ownerId))?.polar_customer_id || null;
  // An order of this account's, and not another's on the same customer.
  const isTheirs = (order, ownerId) => !order.metadata?.owner_id || order.metadata.owner_id === ownerId;
  // What this account paid for, newest first: when, which and how much, by
  // card and in crypto.
  async function payments(ownerId) {
    const customer = await customerOf(ownerId);
    const list = customer ? await api('/v1/orders/?customer_id=' + encodeURIComponent(customer) + '&sorting=-created_at&limit=24') : null;
    const card = (list?.items || [])
      .filter(o => typeof o.id === 'string' && isTheirs(o, ownerId) && ours(o.product_id) && ['paid', 'refunded', 'partially_refunded'].includes(o.status))
      .map(o => ({ id: o.id, at: o.created_at, what: o.product_id === extendProduct ? 'extend' : 'plus',
        ...(everyOf(o.product_id) > 1 ? { months: everyOf(o.product_id) } : {}), amount: money(o.total_amount, o.currency), refunded: o.status === 'refunded' }));
    const coins = ahead ? await ahead.cryptoPayments(ownerId) : [];
    return [...card, ...coins].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 24);
  }
  // One payment's invoice to download, made the first time it is asked for;
  // its receipt when Polar can't make an invoice for it.
  async function invoice(ownerId, orderId, wait = ms => new Promise(r => setTimeout(r, ms))) {
    if (!/^[0-9a-f-]{36}$/.test(String(orderId))) return null;
    const customer = await customerOf(ownerId);
    if (!customer) return null;
    const path = '/v1/orders/' + encodeURIComponent(orderId);
    let order;
    try { order = await api(path); } catch (e) { if (e.status === 404) return null; throw e; }
    if (order?.customer_id !== customer || !isTheirs(order, ownerId)) return null;
    let made = order.is_invoice_generated === true;
    if (!made) {
      try { await api(path + '/invoice', 'POST'); made = true; }
      catch (e) { if (e.status !== 409 && e.status !== 422) throw e; made = e.status === 409; }
    }
    for (let i = 0; made && i < 6; i++) {
      try { const got = await api(path + '/invoice'); if (typeof got?.url === 'string' && got.url.startsWith('https://')) return got.url; }
      catch (e) { if (e.status !== 404) throw e; }
      await wait(1000);
    }
    const receipt = await api(path + '/receipt').catch(() => null);
    return typeof receipt?.url === 'string' && receipt.url.startsWith('https://') ? receipt.url : null;
  }

  // Polar's customer portal, where the person changes their card, sees their
  // invoices or cancels.
  async function portal(owner) {
    const made = await sessionFor(owner.id, { return_url: baseUrl + '/account' });
    if (typeof made?.customer_portal_url !== 'string') throw new Error('Polar did not return a portal');
    return made.customer_portal_url;
  }

  // The key made to match the subscription, now or by the hourly sweep. A
  // subscription that never went through leaves the free use alone; only one
  // that was active and has ended stops the key.
  async function sync(ownerId) {
    // With Managed Models switched off nothing can be set: left for the sweep.
    if (!includedAi.enabled()) return;
    const sub = (await db.query('SELECT status, started_at, waiting_setup, updated_at::text AS stamp FROM plus_subscriptions WHERE owner_id = $1', [ownerId])).rows[0];
    if (!sub) return;
    // Waiting for setup, it has nothing to set yet (early, above).
    if (LIVE.includes(sub.status)) {
      const set = sub.waiting_setup || await includedAi.subscribe(ownerId);
      // A new month waiting for its payment: again as that arrives, or hourly.
      if (set === 'later') return;
      if (!set
        // No computer to collect a key yet: the chat here has one.
        && !(await db.query('SELECT 1 FROM addresses WHERE owner_id = $1', [ownerId])).rowCount) await includedAi.forChat(ownerId);
    }
    else if (sub.started_at) await includedAi.end(ownerId);
    // Only if nothing changed meanwhile; a newer event syncs again.
    await db.query('UPDATE plus_subscriptions SET key_synced = true WHERE owner_id = $1 AND updated_at::text = $2', [ownerId, sub.stamp]);
  }
  const syncLater = ownerId => { sync(ownerId).catch(e => console.error('[plus] key not set yet:', e.message)); };

  // Which account an event is about: the one closedhand.com made the checkout
  // for, then the one that holds its subscription, and only then Polar's
  // customer, which can be another account's with the same email. Only
  // accounts that still exist.
  async function ownerOf(data) {
    const known = async id => (typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id) ? (await db.query('SELECT id FROM owners WHERE id = $1', [id])).rows[0]?.id || null : null);
    if (data?.metadata?.owner_id) return known(data.metadata.owner_id);
    const held = data?.subscription_id && (await db.query('SELECT owner_id FROM plus_subscriptions WHERE polar_subscription_id = $1', [String(data.subscription_id)])).rows[0];
    return held ? held.owner_id : known(data?.customer?.external_id);
  }

  // One webhook event. Returns what was done, for the log.
  async function handle(event) {
    const type = String(event?.type || ''), data = event?.data || {};
    if (type.startsWith('subscription.')) {
      const every = everyOf(data.product_id);
      if (!every) return 'another product';
      const ownerId = await ownerOf(data);
      const status = String(data.status || '');
      if (typeof data.id !== 'string') return 'no account';
      // Bought for an account that no longer exists (deleted during checkout):
      // it gives nothing, so it is stopped and nobody is charged again.
      if (!ownerId) {
        if (!LIVE.includes(status)) return 'no account';
        await revoke(data.id);
        return 'no account, stopped';
      }
      // Two checkouts at once: the second subscription is stopped, and its
      // payment is given back as it arrives (order.paid).
      if (LIVE.includes(status) && await holdsAnother(ownerId, data.id)) {
        await revoke(data.id);
        return 'a second subscription, stopped';
      }
      const at = data.modified_at || data.created_at || event.timestamp || null;
      const before = await row(ownerId);
      // A newer event wins; an older one for the same subscription, or an
      // ended old subscription after a new one began, changes nothing.
      const saved = await db.query(
        `INSERT INTO plus_subscriptions (owner_id, polar_customer_id, polar_subscription_id, status, current_period_end, cancel_at_period_end, started_at, key_synced, event_at, updated_at, current_period_start, every_months, waiting_setup, paid_at)
         VALUES ($1, $2, $3, $4, $5, $6, CASE WHEN $4 = ANY($8::text[]) THEN now() END, false, $7, now(), $9, $10,
           $4 = 'trialing' AND NOT $12 AND ($11 OR NOT EXISTS (SELECT 1 FROM addresses WHERE owner_id = $1)),
           CASE WHEN $4 = 'active' THEN now() END)
         ON CONFLICT (owner_id) DO UPDATE SET polar_customer_id = EXCLUDED.polar_customer_id, polar_subscription_id = EXCLUDED.polar_subscription_id,
           status = EXCLUDED.status, current_period_start = EXCLUDED.current_period_start, current_period_end = EXCLUDED.current_period_end, cancel_at_period_end = EXCLUDED.cancel_at_period_end,
           every_months = EXCLUDED.every_months,
           waiting_setup = CASE WHEN plus_subscriptions.polar_subscription_id = EXCLUDED.polar_subscription_id AND plus_subscriptions.status = ANY($8::text[])
             THEN plus_subscriptions.waiting_setup ELSE EXCLUDED.waiting_setup END,
           -- One that begins active was paid at its checkout; after that, order.paid says.
           paid_at = CASE WHEN plus_subscriptions.polar_subscription_id = EXCLUDED.polar_subscription_id THEN plus_subscriptions.paid_at ELSE EXCLUDED.paid_at END,
           started_at = COALESCE(plus_subscriptions.started_at, EXCLUDED.started_at), key_synced = false, event_at = EXCLUDED.event_at, updated_at = now()
         WHERE (plus_subscriptions.polar_subscription_id = EXCLUDED.polar_subscription_id
                AND (plus_subscriptions.event_at IS NULL OR EXCLUDED.event_at IS NULL OR EXCLUDED.event_at >= plus_subscriptions.event_at))
            OR (plus_subscriptions.polar_subscription_id <> EXCLUDED.polar_subscription_id
                AND (EXCLUDED.status = ANY($8::text[]) OR NOT plus_subscriptions.status = ANY($8::text[])))
         RETURNING waiting_setup`,
        [ownerId, data.customer_id || data.customer?.id || null, data.id, status, data.current_period_end || null, data.cancel_at_period_end === true, at, LIVE, data.current_period_start || null, every, data.metadata?.early === '1', data.metadata?.chat === '1']);
      if (!saved.rowCount) return 'older than what is known';
      syncLater(ownerId);
      if (saved.rows[0].waiting_setup) setUp(ownerId);
      // The maintainer hears of a subscription starting, free days first or paid.
      if (LIVE.includes(status) && !(before && before.polar_subscription_id === data.id && LIVE.includes(before.status))) {
        // Closedhand still to set up: the download goes to their email now (lib/addresses.js sendWaiting).
        if (!saved.rows[0].waiting_setup) await db.query(`UPDATE held_names SET mail_at = now() WHERE hostname = (SELECT hostname FROM held_names WHERE owner_id = $1 AND release_at > now() ORDER BY release_at DESC LIMIT 1)
          AND NOT EXISTS (SELECT 1 FROM addresses WHERE owner_id = $1)`, [ownerId]);
        await tellStarted(ownerId, status, every, saved.rows[0].waiting_setup, data.metadata);
      }
      return 'subscription ' + status;
    }
    // A payment that bought nothing is given back in full: one for an account
    // that no longer exists, for a second subscription, or a carry-on that
    // can't carry anything on. Sent again, the same order changes nothing.
    if (type === 'order.paid') {
      const product = data.product_id || data.product?.id;
      if (!ours(product)) return 'another product';
      const ownerId = await ownerOf(data);
      if (everyOf(product)) {
        if (!ownerId || (data.subscription_id && await holdsAnother(ownerId, data.subscription_id))) {
          if (data.subscription_id) await revoke(data.subscription_id);
          await refund(data, ownerId ? 'duplicate' : 'other');
          return ownerId ? 'a second subscription, given back' : 'no account, given back';
        }
        // The month this pays for can begin (included-ai.js unpaid).
        if (data.subscription_id && (await db.query('UPDATE plus_subscriptions SET paid_at = now(), key_synced = false, updated_at = now() WHERE owner_id = $1 AND polar_subscription_id = $2 RETURNING 1', [ownerId, data.subscription_id])).rowCount) syncLater(ownerId);
        return 'paid';
      }
      // Carrying on is for the month of fair use running now.
      const held = ownerId && await row(ownerId);
      const month = held && LIVE.includes(held.status) ? fairUseMonth(held) : null;
      const updated = month && await db.query(
        `UPDATE plus_subscriptions SET extended_for = $4, extended_order = $3, key_synced = false, updated_at = now()
          WHERE owner_id = $1 AND status = ANY($2::text[]) AND (extended_for IS DISTINCT FROM $4 OR extended_order = $3) RETURNING owner_id`,
        [ownerId, LIVE, String(data.id || ''), month.from]);
      if (!updated?.rowCount) {
        await refund(data, ownerId ? 'duplicate' : 'other');
        return 'nothing to carry on, given back';
      }
      syncLater(ownerId);
      return 'carried on to the end of the month';
    }
    // A payment given back in full stops what it paid for: the subscription,
    // when it paid for the period running now (Polar's revoked event then
    // stops the key), or this month's carry-on. Part given back changes nothing.
    if (type === 'order.refunded') {
      const product = data.product_id || data.product?.id;
      if (data.status !== 'refunded' || !ours(product)) return 'nothing to stop';
      const ownerId = await ownerOf(data);
      const held = ownerId && await row(ownerId);
      if (!held) return 'no account';
      if (everyOf(product)) {
        if (!data.subscription_id || held.polar_subscription_id !== data.subscription_id || !LIVE.includes(held.status)) return 'nothing to stop';
        const sub = await atPolar(data.subscription_id);
        const from = Date.parse(sub?.current_period_start || '');
        if (Number.isFinite(from) && Date.parse(data.created_at || '') < from - 86400000) return 'an earlier month, nothing to stop';
        await revoke(data.subscription_id);
        return 'given back, stopped';
      }
      const ended = await db.query(
        'UPDATE plus_subscriptions SET extended_for = NULL, extended_order = NULL, key_synced = false, updated_at = now() WHERE owner_id = $1 AND extended_order = $2 RETURNING owner_id',
        [ownerId, String(data.id || '')]);
      if (!ended.rowCount) return 'nothing to stop';
      syncLater(ownerId);
      return 'given back, carry-on ended';
    }
    return 'not used';
  }

  // Run hourly: a subscription whose paid month should have rolled over an
  // hour ago is read from Polar again, in case its renewal (or its end) never
  // reached closedhand.com; then any key not yet set to match its
  // subscription (NEAR AI was unreachable) is tried again.
  async function sweep() {
    if (!enabled()) return 0;
    const overdue = (await db.query(
      `SELECT owner_id, polar_subscription_id FROM plus_subscriptions
        WHERE status = ANY($1::text[]) AND current_period_end < now() - interval '1 hour' ORDER BY current_period_end LIMIT 50`, [LIVE])).rows;
    for (const { owner_id: ownerId, polar_subscription_id: id } of overdue) {
      try {
        const now = await atPolar(id);
        if (!now) continue;
        await db.query(
          `UPDATE plus_subscriptions SET status = $3, current_period_start = $4, current_period_end = $5, cancel_at_period_end = $6, key_synced = false, updated_at = now()
            WHERE owner_id = $1 AND polar_subscription_id = $2`,
          [ownerId, id, String(now.status || ''), now.current_period_start || null, now.current_period_end || null, now.cancel_at_period_end === true]);
      } catch (e) { console.error('[plus] could not read a subscription from Polar:', e.message); }
    }
    const unsynced = (await db.query('SELECT owner_id FROM plus_subscriptions WHERE NOT key_synced ORDER BY updated_at LIMIT 50')).rows;
    for (const { owner_id: ownerId } of unsynced) await sync(ownerId).catch(e => console.error('[plus] sweep:', e.message));
    // Those waiting for Closedhand to be set up.
    const waiting = (await db.query("SELECT owner_id FROM plus_subscriptions WHERE waiting_setup AND status = 'trialing' ORDER BY current_period_end LIMIT 200")).rows;
    for (const { owner_id: ownerId } of waiting) await early(ownerId).catch(e => console.error('[plus] waiting for setup:', e.message));
    // A subscription paid for 6 or 12 months begins each month's fair use as
    // that month begins.
    const long = (await db.query(
      `SELECT s.owner_id, s.current_period_start, s.current_period_end, s.every_months, k.base_for FROM plus_subscriptions s
         JOIN included_ai_keys k ON k.owner_id = s.owner_id WHERE s.status = ANY($1::text[]) AND s.every_months > 1 LIMIT 500`, [LIVE])).rows;
    for (const held of long) {
      const month = fairUseMonth(held);
      if (!month || (held.base_for && new Date(held.base_for).getTime() === month.from.getTime())) continue;
      await includedAi.subscribe(held.owner_id).catch(e => console.error('[plus] month not begun:', e.message));
    }
    return unsynced.length;
  }

  // Deleting an account first stops its subscription at Polar, so nobody is
  // charged for an account that no longer exists. Throws when Polar could not
  // be reached, so the deletion waits for a retry.
  async function forget(ownerId) {
    const sub = await row(ownerId);
    if (!sub || !LIVE.includes(sub.status)) return false;
    // A refusal keeps the account, so nobody is billed for one that no longer exists.
    await revoke(sub.polar_subscription_id);
    return true;
  }

  // What the chat here offers someone without the subscription: its monthly
  // price where they are, and the days free first (0 when it charges at once).
  // waiting: subscribed from the email, its days still to begin. For someone
  // subscribed, whether this month's fair use is gone and when more begins.
  async function chatOffer(ownerId, country) {
    if (!enabled()) return null;
    const plan = await planFor(db, env, ownerId, new Date(), includedAi), sub = await row(ownerId);
    if (plan.name === 'ahead' || (plan.name === 'plus' && !sub.waiting_setup)) {
      const use = await includedAi.usage(ownerId).catch(() => null);
      return { subscribed: true, spent: !!use && use.used >= use.limit * 0.98, renews: plan.fair_use_renews_at || null, trial: !!plan.trial, extended: !!plan.extended };
    }
    const waiting = !!sub?.waiting_setup && sub.status === 'trialing' && !sub.cancel_at_period_end;
    return { price: (await prices(country))?.plus || null, days: waiting ? await earlyDays(ownerId) : await trialDays(ownerId), ...(waiting ? { waiting } : {}) };
  }

  // The account page's buttons, for the signed-in person on closedhand.com.
  function register(app, { sessions }) {
    const signedIn = async (req, res) => {
      res.set('Cache-Control', 'no-store');
      const ownerId = sessions.owner(req);
      if (!ownerId) { res.status(401).json({ error: 'Sign in to your Closedhand account first.' }); return null; }
      if (req.headers.origin !== baseUrl) { res.status(403).json({ error: 'Open this on closedhand.com.' }); return null; }
      if (!enabled()) { res.status(503).json({ error: 'Subscribing is not available yet.' }); return null; }
      const owner = (await db.query('SELECT id, email FROM owners WHERE id = $1', [ownerId])).rows[0];
      if (!owner) { res.status(401).json({ error: 'Sign in to your Closedhand account first.' }); return null; }
      return owner;
    };
    const route = (path, fn) => app.post(path, async (req, res) => {
      try {
        const owner = await signedIn(req, res);
        if (owner) await fn(owner, req, res);
      } catch (e) {
        console.error('[plus]', path, e.message);
        res.status(503).json({ error: 'Could not reach the payment service just now. Please try again.' });
      }
    });
    route('/api/plus/checkout', async (owner, req, res) => {
      const now = await state(owner.id);
      if (now.active) return res.status(409).json({ error: 'You already have the Closedhand subscription.' });
      if (now.ahead_until) return res.status(409).json({ error: 'Your account is paid ahead in crypto, so there is no subscription by card to start.' });
      const address = (await db.query('SELECT 1 FROM addresses WHERE owner_id = $1', [owner.id])).rowCount;
      if (!address) return res.status(409).json({ error: 'Claim your personal URL from Closedhand on your computer first.' });
      const every = Number(req.body?.months || 1);
      const why = await cannotSubscribe(owner, every, req.body?.agreed);
      if (why) return res.status(400).json({ error: why });
      res.json({ url: await checkout(owner, req.get('cf-ipcountry'), undefined, every) });
    });
    // What /pay shows. No signing in: the button in an email leads there too.
    app.post('/api/plus/pay', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const found = enabled() && await payment(req.body?.pay);
        if (!found || found.gone) return res.status(410).json({ gone: true, back: found?.back });
        res.json(found);
      } catch (e) {
        console.error('[plus] pay:', e.message);
        res.status(503).json({ error: 'Could not reach the payment service just now. Please try again.' });
      }
    });
    // From the chat here, before Closedhand is on a computer (public/chat.js):
    // the free days begin that day, in the chat, and go on with the computer.
    route('/api/plus/chat', async (owner, req, res) => {
      const now = await state(owner.id);
      if (now.waiting) return await beginNow(owner.id) ? res.json({ begun: true }) : res.status(409).json({ error: 'Your subscription is cancelled.' });
      if (now.active || now.ahead_until) return res.json({ begun: true });
      const why = await cannotSubscribe(owner, 1, req.body?.agreed);
      if (why) return res.status(400).json({ error: why });
      res.json({ url: await checkoutFor(owner, req.get('cf-ipcountry'), plusProduct, '/chat?subscribed=1', undefined, await trialDays(owner.id), { chat: '1' }) });
    });
    route('/api/plus/extend', async (owner, req, res) => {
      const now = await state(owner.id);
      if (!now.active) return res.status(409).json({ error: 'Carrying on by card is for a subscription by card.' });
      // In the free 7 days the fair use is theirs, whatever is paid: the paid
      // months' begins with the first payment (included-ai.js allowanceFor).
      // Bought then, carrying on charged and added nothing.
      if (now.trial) return res.status(409).json({ error: "Carrying on starts with your subscription's first month, when your free trial ends." });
      if (now.extended || !extendProduct) return res.status(409).json({ error: 'You can already carry on to the end of this month.' });
      if (req.body?.agreed !== true) return res.status(400).json({ error: AGREE });
      res.json({ url: await extend(owner, req.get('cf-ipcountry')) });
    });
    // Carrying on, from the link in Closedhand's chat: the account page,
    // which opens My Account where the person's Closedhand answers. Paying to
    // carry on starts straight away, so the box is ticked there first.
    app.get('/carry-on', (req, res) => {
      res.set('Cache-Control', 'no-store');
      res.redirect(302, '/account');
    });
    // Subscribing, from the link in Closedhand's chat: signed in, one tap
    // goes to Polar's page, to manage the subscription while it runs or else
    // to take it out with the free trial first; signed out, it is sign in
    // first, then on. Anything else goes to the account page, which says why,
    // and where subscribing that charges at once has its box to tick first.
    app.get('/subscribe', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        // From the sign-up email, whoever is signed in here.
        const named = linkedOwner(req.query.for), linked = named && await proved(named) ? named : null, ownerId = linked || sessions.owner(req);
        // Signed in with no Closedhand account behind it (none=…): signing up
        // for the free trial, one tick away.
        if (!ownerId) return res.redirect(302, req.query.none ? '/start' : '/account?then=subscribe');
        const owner = enabled() && (await db.query('SELECT id, email FROM owners WHERE id = $1', [ownerId])).rows[0];
        if (!owner) return res.redirect(302, '/account');
        // The maintainer's own account has Managed Models for good: nothing to buy.
        if (await require('./maintainer').isMaintainer(db, env, owner.id)) return res.redirect(302, '/account');
        const now = await state(owner.id);
        if (now.active) return res.redirect(302, linked ? '/account' : await portal(owner));
        if (now.ahead_until || !(now.free_month || (linked && now.free_until)) || await isAnonymous(db, owner.id)) return res.redirect(302, '/account');
        const address = (await db.query('SELECT 1 FROM addresses WHERE owner_id = $1', [owner.id])).rowCount;
        if (!address && !linked) return res.redirect(302, '/account');
        // From an email, back to a page that needs no signing in, or to the
        // chat where they are signed in here already. The free trial begins
        // with the card, as from the chat; only someone promised free days
        // with no card has them wait for setup (early).
        if (!address && !await includedAi.needsNoCard(owner.id)) return res.redirect(302, await checkoutFor(owner, req.get('cf-ipcountry'), plusProduct,
          sessions.owner(req) === owner.id ? '/chat?subscribed=1' : '/start?subscribed=trial', undefined, await trialDays(owner.id), { chat: '1', email: '1' }));
        res.redirect(302, address && linked ? await checkoutFor(owner, req.get('cf-ipcountry'), plusProduct, '/start?subscribed=ready', undefined, await trialDays(owner.id))
          : address ? await checkout(owner, req.get('cf-ipcountry')) : await checkoutFor(owner, req.get('cf-ipcountry'), plusProduct, '/start?subscribed=1', undefined, await earlyDays(owner.id), { early: '1' }));
      } catch (e) {
        console.error('[plus] subscribe:', e.message);
        res.redirect(302, '/account');
      }
    });
    // What the Pricing page shows (views/pricing.html): the
    // prices where the person is (monthly, every 6 or 12 months, and in
    // crypto), the LLM Closedhand picks for them, and, when they are signed in
    // with a Closedhand of their own, whether to offer subscribing (nothing
    // when they already have it).
    app.get('/api/managed-models', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      try {
        const ownerId = sessions.owner(req);
        const owner = ownerId && (await db.query('SELECT id FROM owners WHERE id = $1', [ownerId])).rows[0];
        const closedhand = !!owner && (await db.query('SELECT 1 FROM addresses WHERE owner_id = $1', [owner.id])).rowCount > 0;
        const mine = closedhand && await require('./maintainer').isMaintainer(db, env, owner.id);
        const cardless = closedhand && await isAnonymous(db, owner.id);
        const now = closedhand && !mine ? await state(owner.id) : null;
        res.json({
          price: (await prices(req.get('cf-ipcountry')))?.plus || null,
          longer: await longerPrices(req.get('cf-ipcountry')),
          crypto: ahead ? ahead.options().crypto || [] : [],
          model: includedAi?.current()?.name || null,
          days: includedAi?.trialDays || 7,
          subscribe: !!now && now.available && !now.active && !now.ahead_until && !cardless,
          subscribed: !!now?.active || !!mine,
          ...(now?.free_month && !cardless ? { freeDays: true } : {}),
        });
      } catch (e) {
        console.error('[plus] managed models page:', e.message);
        res.json({ price: null, model: null, days: includedAi?.trialDays || 7, subscribe: false, subscribed: false });
      }
    });
    route('/api/plus/manage', async (owner, req, res) => {
      if (!(await row(owner.id))) return res.status(409).json({ error: 'You don’t have the Closedhand subscription.' });
      res.json({ url: await portal(owner) });
    });
    // Polar's webhooks: the raw body is kept (server.js) for the signature.
    // Answered at once; the key follows in the background, as Polar asks.
    app.post('/api/plus/webhook', async (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (!verify(req.headers, req.body, webhookSecret)) return res.status(403).json({ error: 'Invalid signature' });
      let event;
      try { event = JSON.parse(req.body.toString('utf8')); } catch (_) { return res.status(400).json({ error: 'Invalid body' }); }
      try {
        const done = await handle(event);
        console.log(`[plus] ${String(event?.type).slice(0, 40)}: ${done}`);
        res.status(202).json({ ok: true });
      } catch (e) {
        // Polar tries again later.
        console.error('[plus] webhook:', e.message);
        res.status(500).json({ error: 'Could not record the event' });
      }
    });
  }

  return { enabled, payment, state, chatOffer, prices, longerPrices, inDollars, checkout, emailLink, onTrial, promised, freeDaysLeft, setUp, cannotSubscribe, extend, portal, cardSession, cardOnFile, setCancel, payments, invoice, row, handle, sweep, sync, forget, register, AGREE };
}

module.exports = { create, verify, signingKeys, currencyFor };
