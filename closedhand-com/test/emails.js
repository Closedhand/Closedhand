// The emails closedhand.com sends people, against a real Postgres: each one
// recorded, whether it arrived, unsubscribing, and news to a group from the
// insights page. Google and Amazon are stand-ins; nothing leaves this machine.
// Run: DATABASE_URL=postgres://... node --test closedhand-com/test/emails.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
const { connect, migrate } = require('../lib/db');
const { createApp } = require('../server');
const worker = require('../lib/assistant-mail-worker');
const { nearAi, serves, SIGN_IN, BROWSER } = require('./near-ai');

const site = 'https://closedhand.com';
const env = {
  BASE_URL: site, SESSION_SECRET: crypto.randomBytes(32).toString('hex'), TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY,
  GOOGLE_CLIENT_ID: 'google-client', GOOGLE_CLIENT_SECRET: 'g-secret', PHONE_ENROLLMENT_ENABLED: '1', OPERATOR_EMAILS: 'operator@example.com',
  MAIL_SES_REGION: 'eu-west-2', MAIL_FROM: 'Closedhand <hi@example.com>', MAIL_AWS_ACCESS_KEY_ID: 'AKIATEST', MAIL_AWS_SECRET_ACCESS_KEY: 'secret',
};
let db, mailDb, server, base, made, nextClaims = null;
const mailed = [], refuse = new Set();
const request = async (url, opts) => {
  if (url.includes('oauth2.googleapis.com/token')) {
    const claims = { ...nextClaims, nonce: new URLSearchParams(opts.body).get('code') };
    return new Response(JSON.stringify({ id_token: 'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y' }));
  }
  if (url.startsWith('https://email.eu-west-2.amazonaws.com/')) {
    const mail = JSON.parse(opts.body), to = mail.Destination.ToAddresses[0];
    if (refuse.has(to)) return new Response('{}', { status: 400 });
    mailed.push({ to, subject: mail.Content.Simple.Subject.Data, text: mail.Content.Simple.Body.Text.Data, html: mail.Content.Simple.Body.Html.Data,
      headers: Object.fromEntries((mail.Content.Simple.Headers || []).map(h => [h.Name, h.Value])) });
    return new Response(JSON.stringify({ MessageId: 'ses-' + mailed.length }));
  }
  throw new Error('unexpected request ' + url);
};

before(async () => {
  db = connect();
  // It empties the database it is given, so never one anywhere but this machine.
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname), 'DATABASE_URL must be a throwaway database on this machine: this test empties it.');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  mailDb = require('../lib/db-driver-pg').createPgClient({ pool: db });
  made = createApp({ db, env, request, startMailWorker: () => null });
  await new Promise(r => { server = made.app.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { server?.close(); await db?.end(); });

const cookieFrom = res => (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ');
async function signIn(email) {
  const start = await fetch(base + '/auth/google?return_to=' + encodeURIComponent('/start'), { redirect: 'manual' });
  const to = new URL(start.headers.get('location'));
  nextClaims = { iss: 'https://accounts.google.com', aud: 'google-client', sub: 'g-' + email, email, email_verified: true, exp: Date.now() / 1000 + 600 };
  const back = await fetch(base + `/auth/google/callback?code=${to.searchParams.get('nonce')}&state=${to.searchParams.get('state')}`, { redirect: 'manual', headers: { cookie: cookieFrom(start) } });
  return cookieFrom(back);
}
const post = (path, cookie, body, origin = site) => fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json', origin, ...(cookie ? { cookie } : {}) }, body: JSON.stringify(body) });
const idOf = async email => (await db.query('SELECT id FROM owners WHERE email = $1', [email])).rows[0]?.id;
const sentTo = async email => (await db.query('SELECT kind, state, message_id FROM emails WHERE to_email = $1 ORDER BY sent_at', [email])).rows;
const offFrom = mail => new URL(/https:\/\/closedhand\.com(\/unsubscribe\?for=[\w.-]+)/.exec(mail.text)[0]);
async function signUp(email, body = {}) { const cookie = await signIn(email); await post('/api/phone-signup', cookie, { acceptedTerms: true, ...body }); return cookie; }

test('each email is recorded with what became of it, and only one with an offer can be unsubscribed from', async () => {
  const cookie = await signUp('nia@example.com');
  assert.deepEqual(await sentTo('nia@example.com'), [{ kind: 'sign-up', state: 'sent', message_id: 'ses-1' }]);
  assert.deepEqual(mailed[0].headers, {}); assert.doesNotMatch(mailed[0].text + mailed[0].html, /unsubscribe/i);

  // What Amazon says of it, heard by the assistant email worker, and nothing left behind there.
  const hear = (notificationType, messageId, more = {}) => worker.feedback(mailDb, { notificationType, mail: { messageId }, ...more });
  await hear('Delivery', 'ses-1');
  assert.equal((await sentTo('nia@example.com'))[0].state, 'delivered');
  assert.equal((await db.query('SELECT 1 FROM mail_relay_feedback')).rowCount, 0);
  await hear('Delivery', 'nobodys');
  assert.equal((await db.query('SELECT 1 FROM mail_relay_feedback')).rowCount, 1, 'one that is nobody\'s is kept as before');

  // Heard before the sending was even recorded.
  await hear('Delivery', 'ses-2');
  refuse.add('tom@example.com');
  await signUp('tom@example.com');
  assert.deepEqual((await sentTo('tom@example.com')).map(e => e.state), ['failed']);
  await signUp('ann@example.com');
  assert.deepEqual((await sentTo('ann@example.com')).map(e => e.state), ['delivered']);

  // The gift is an offer: its reminder can be unsubscribed from.
  await db.query("UPDATE owners SET gift_days = 14, gift_until = now() + interval '5 days' WHERE email IN ('nia@example.com', 'ann@example.com')");
  await db.query('UPDATE held_names SET remind_at = now() WHERE owner_id = $1', [await idOf('nia@example.com')]);
  await made.addresses.sweep();
  const reminder = mailed.at(-1), link = offFrom(reminder);
  assert.equal(reminder.to, 'nia@example.com');
  assert.deepEqual(reminder.headers, { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' });
  assert.ok(!link.href.includes('nia'), 'the address is not in the link');

  // Opening it only asks, as mail scanners open every link; the button does it.
  const path = link.pathname + link.search, shown = async (res, what) => { const html = await res.text(); assert.equal(res.status, 200); assert.equal(html.includes('<div id="done">'), what === 'done'); assert.equal(html.includes('<div id="ask">'), what === 'ask'); return html; };
  await shown(await fetch(base + path), 'ask');
  assert.equal((await db.query('SELECT 1 FROM email_offs')).rowCount, 0);
  assert.match(await shown(await fetch(base + path, { headers: { 'accept-language': 'ja' } }), 'ask'), /配信を停止する/);
  await shown(await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click' }), 'done');
  await shown(await fetch(base + path), 'done');
  assert.deepEqual((await db.query('SELECT email FROM email_offs')).rows, [{ email: 'nia@example.com' }]);
  // Nobody can unsubscribe anyone else.
  const [, signature] = link.searchParams.get('for').split('.');
  for (const bad of ['', 'x', (await idOf('ann@example.com')) + '.' + signature]) assert.equal((await fetch(base + '/unsubscribe?for=' + bad, { method: 'POST' })).status, 404);

  // From then on: no reminder, and the download still comes when asked for.
  const before = mailed.length;
  await db.query('UPDATE held_names SET remind_at = now() WHERE owner_id = $1', [await idOf('nia@example.com')]);
  await made.addresses.sweep();
  assert.equal(mailed.length, before);
  await db.query("UPDATE held_names SET emailed_at = now() - interval '5 minutes'");
  await post('/api/phone-signup', cookie, { again: true });
  assert.equal(mailed.length, before + 1); assert.equal(mailed.at(-1).to, 'nia@example.com');
});

test('news goes only to those who can be sent it, once, from the insights page alone', async () => {
  const boss = await signIn('operator@example.com');
  await post('/api/phone-signup', boss, { acceptedTerms: true });
  for (const [who, lang] of [['lee', 'ja-JP'], ['mia', 'en-GB'], ['bob', 'en-GB'], ['sam', 'en-GB'], ['zoe', 'en-GB']]) await signUp(who + '@example.com', { lang });
  await db.query("UPDATE emails SET state = 'bounced' WHERE to_email = 'bob@example.com'");
  const news = { subject: 'Closedhand on LINE', message: 'You can now use LINE & more.\n\nOpen https://closedhand.com/open.' };
  const ids = []; for (const who of ['lee', 'mia', 'bob', 'nia', 'zoe']) ids.push(await idOf(who + '@example.com'));

  const send = { ...news, id: crypto.randomUUID(), ids, who: 'Everyone' };
  assert.equal((await fetch(base + '/api/insights/emails')).status, 404);
  for (const what of ['preview', 'test', 'send']) {
    assert.equal((await post('/api/insights/emails/' + what, null, send)).status, 404);
    assert.equal((await post('/api/insights/emails/' + what, await signIn('mia@example.com'), send)).status, 404);
    assert.equal((await post('/api/insights/emails/' + what, boss, send, 'https://evil.example')).status, 403);
    assert.equal((await post('/api/insights/emails/' + what, boss, { ...send, message: ' ' })).status, 400);
  }
  for (const bad of [[], ['x'], null]) assert.equal((await post('/api/insights/emails/send', boss, { ...send, ids: bad })).status, 400);

  let before = mailed.length;
  const { html } = await (await post('/api/insights/emails/preview', boss, news)).json();
  assert.ok(html.includes('LINE &#38; more.') && html.includes('<a href="https://closedhand.com/open"') && !html.includes('open."'));
  assert.equal(mailed.length, before);
  assert.deepEqual(await (await post('/api/insights/emails/test', boss, news)).json(), { to: 'operator@example.com' });
  assert.deepEqual([mailed.length, mailed.at(-1).to], [before + 1, 'operator@example.com']);

  before = mailed.length;
  assert.deepEqual(await (await post('/api/insights/emails/send', boss, send)).json(), { people: 3 }, 'not the one who unsubscribed, nor the address that bounces');
  assert.deepEqual(await (await post('/api/insights/emails/send', boss, send)).json(), { people: null }, 'the same press twice');
  // One leaves before theirs is sent.
  await db.query("DELETE FROM owners WHERE email = 'zoe@example.com'");
  await made.hourly(); await new Promise(r => setTimeout(r, 500));
  const went = mailed.slice(before).filter(m => m.subject === news.subject);
  const zoe = (await sentTo('zoe@example.com')).find(e => e.kind === 'news').state;
  assert.deepEqual(went.map(m => m.to).filter(t => t !== 'zoe@example.com').sort(), ['lee@example.com', 'mia@example.com'], 'once each');
  assert.equal(zoe === 'left-out', !went.some(m => m.to === 'zoe@example.com'));
  for (const m of went) assert.ok(m.headers['List-Unsubscribe'].includes(offFrom(m).href));
  assert.match(went.find(m => m.to === 'lee@example.com').text, /配信を停止する/); assert.match(went.find(m => m.to === 'mia@example.com').text, /Unsubscribe from news and offers/);

  const list = await (await fetch(base + '/api/insights/emails', { headers: { cookie: boss } })).json(), one = async who => list.people.find(p => p.id === ids[['lee', 'mia', 'bob', 'nia', 'zoe'].indexOf(who)]);
  assert.deepEqual([(await one('lee')).lang, (await one('lee')).ok, (await one('bob')).ok, (await one('nia')).ok, (await one('nia')).off], ['ja-JP', true, false, false, true]);
  assert.ok(list.sent.some(e => e.to_email === 'zoe@example.com'), 'a deleted account keeps what it was sent');
  assert.deepEqual([list.news.length, list.news[0].subject, list.news[0].people, list.news[0].sent_to, list.news[0].waiting], [1, news.subject, 3, 'Everyone', 0]);
});

test('signing up waits an hour for the card: then one email with the trial, or the download as soon as it starts', async () => {
  const PLUS = '44444444-4444-4444-8444-444444444444', SECRET = 'whsec_' + crypto.randomBytes(32).toString('base64'), polar = [], near = nearAi();
  const fake = async (url, opts = {}) => {
    if (serves(url)) return near.request(url, opts);
    if (!url.startsWith('https://sandbox-api.polar.sh/')) return request(url, opts);
    if (url.endsWith('/v1/checkouts/')) { polar.push(JSON.parse(opts.body)); return new Response(JSON.stringify({ id: 'chk_1', url: 'https://sandbox.polar.sh/checkout/fixture' }), { status: 201 }); }
    return new Response(JSON.stringify({ prices: [{ amount_type: 'fixed', is_archived: false, price_amount: 2000, price_currency: 'usd' }, { amount_type: 'fixed', is_archived: false, price_amount: 3000, price_currency: 'jpy' }] }));
  };
  const was = { made, server, base };
  made = createApp({ db, env: { ...env, NEAR_REFRESH_TOKEN: SIGN_IN, NEAR_USER_AGENT: BROWSER, INCLUDED_AI_CARD_FROM: '2020-01-01T00:00:00Z', POLAR_SERVER: 'sandbox', POLAR_ACCESS_TOKEN: 'polar-token', POLAR_WEBHOOK_SECRET: SECRET, POLAR_PLUS_PRODUCT_ID: PLUS }, request: fake, startMailWorker: () => null });
  await new Promise(r => { server = made.app.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
  const begins = async id => {
    const raw = JSON.stringify({ type: 'subscription.created', timestamp: new Date().toISOString(), data: { id: 'sub_' + id, status: 'trialing', product_id: PLUS, customer_id: 'cus_' + id, customer: { external_id: id }, metadata: { chat: '1' },
      current_period_start: new Date().toISOString(), current_period_end: new Date(Date.now() + 7 * 86400000).toISOString() } });
    const stamp = String(Math.floor(Date.now() / 1000)), key = Buffer.from(SECRET.slice(6), 'base64');
    const sign = 'v1,' + crypto.createHmac('sha256', key).update(`m.${stamp}.${raw}`).digest('base64');
    assert.ok((await fetch(base + '/api/plus/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'webhook-id': 'm', 'webhook-timestamp': stamp, 'webhook-signature': sign }, body: raw })).ok);
  };
  const kinds = async email => (await sentTo(email)).map(e => e.kind), held = async id => (await db.query('SELECT mail_at, remind_at, emailed_at FROM held_names WHERE owner_id = $1', [id])).rows[0];
  const passes = (id, column) => db.query(`UPDATE held_names SET ${column} = now() WHERE owner_id = $1`, [id]);
  const both = () => Promise.all([made.addresses.sendWaiting(), made.addresses.sendWaiting()]);
  await db.query("UPDATE signup_emails SET sent_at = now() - interval '2 days'");
  try {
    // No card: nothing for an hour, then the trial alone, once, at the price where they signed up.
    const kai = await signIn('kai@example.com');
    const res = await fetch(base + '/api/phone-signup', { method: 'POST', headers: { 'Content-Type': 'application/json', origin: site, cookie: kai, 'cf-ipcountry': 'JP' }, body: JSON.stringify({ acceptedTerms: true, lang: 'ja-JP', zone: 'Asia/Tokyo' }) });
    assert.equal((await res.json()).emailed, undefined, 'the page is told of no email');
    const kaiId = await idOf('kai@example.com'), wait = (await held(kaiId)).mail_at - Date.now();
    assert.ok(wait > 59 * 60000 && wait <= 3600000);
    await both(); assert.deepEqual(await kinds('kai@example.com'), []);
    await passes(kaiId, 'mail_at'); await both();
    assert.deepEqual(await kinds('kai@example.com'), ['trial'], 'once');
    assert.match(mailed.at(-1).text, /月額¥3,000、いつでも解約できます。/); assert.ok(mailed.at(-1).headers['List-Unsubscribe']);
    assert.deepEqual([(await held(kaiId)).emailed_at, !!(await held(kaiId)).remind_at], [null, true], 'the download has not been sent, and the reminder is set');
    // Its button: the trial begins with the card, and goes back to the chat only where they are signed in.
    const press = new URL(/https:\/\/closedhand\.com\/subscribe\?for=\S+/.exec(mailed.at(-1).text)[0]);
    for (const [cookie, back] of [[null, '/start?subscribed=trial'], [kai, '/chat?subscribed=1']]) {
      const to = await fetch(base + press.pathname + press.search, { redirect: 'manual', headers: cookie ? { cookie } : {} });
      assert.equal(to.headers.get('location'), 'https://closedhand.com/pay#chk_1.' + crypto.createHmac('sha256', process.env.TOKEN_ENCRYPTION_KEY).update('pay:chk_1').digest('base64url'));
      assert.deepEqual([polar.at(-1).success_url, polar.at(-1).trial_interval_count, polar.at(-1).metadata], [site + back, 7, { owner_id: kaiId, chat: '1', email: '1' }]);
    }
    // Still none: the one reminder is of the trial.
    await passes(kaiId, 'remind_at'); await made.addresses.sweep();
    assert.deepEqual(await kinds('kai@example.com'), ['trial', 'reminder']);
    assert.ok(mailed.at(-1).text.includes('/subscribe?for=') && !mailed.at(-1).text.includes('/start?sent=1'));
    // Started after it: the download at once, and no second reminder.
    await begins(kaiId); await both();
    assert.deepEqual(await kinds('kai@example.com'), ['trial', 'reminder', 'sign-up']);
    assert.match(mailed.at(-1).subject, /無料トライアルが始まりました/); assert.ok(mailed.at(-1).text.includes('/start?sent=1') && !mailed.at(-1).text.includes('/subscribe'));
    assert.equal((await held(kaiId)).remind_at, null);

    // The card straight away: the download alone, and the reminder is of it.
    const fay = await signUp('fay@example.com'), fayId = await idOf('fay@example.com');
    await begins(fayId); await both();
    assert.deepEqual(await kinds('fay@example.com'), ['sign-up']);
    assert.match(mailed.at(-1).text, /^Welcome to Closedhand\. Your free trial has started/);
    await passes(fayId, 'remind_at'); await made.addresses.sweep();
    assert.deepEqual(await kinds('fay@example.com'), ['sign-up', 'reminder']);
    assert.match(mailed.at(-1).text, /^You've signed up, and Closedhand isn't on your computer yet\./);

    // Asked for the download with no trial started: that is what comes, and the trial's email doesn't follow.
    const gus = await signUp('gus@example.com'), gusId = await idOf('gus@example.com');
    assert.equal((await (await post('/api/phone-signup', gus, { again: true })).json()).emailed, true);
    assert.ok(mailed.at(-1).text.includes('/start?sent=1') && !mailed.at(-1).text.includes('/subscribe'));
    assert.equal((await held(gusId)).mail_at, null);

    // Set up on a computer within the hour, or unsubscribed: no trial offered.
    await signUp('ned@example.com'); const nedId = await idOf('ned@example.com');
    await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname) VALUES (gen_random_uuid(), $1, $2, 'ned-here.closedhand.ai')", [nedId, 'e'.repeat(64)]);
    await passes(nedId, 'mail_at'); await both();
    assert.deepEqual(await kinds('ned@example.com'), []);
    await db.query("INSERT INTO email_offs (email) VALUES ('ola@example.com')");
    await signUp('ola@example.com');
    assert.deepEqual(await kinds('ola@example.com'), ['sign-up']); assert.doesNotMatch(mailed.at(-1).text, /\/subscribe/);
  } finally { server.close(); ({ made, server, base } = was); }
});

test('the list starts with the emails sent before there was one', async () => {
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  const fs = require('node:fs'), path = require('node:path'), all = path.join(__dirname, '../migrations'), dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'migrations-'));
  try {
    for (const f of fs.readdirSync(all)) if (f < '052') fs.copyFileSync(path.join(all, f), path.join(dir, f));
    await migrate(db, dir);
    await db.query("UPDATE schema_migrations SET applied_at = now() - interval '9 days'");
    const ids = (await db.query(`INSERT INTO owners (provider, subject, email, created_at, welcomed_at) VALUES ('google', '1', 'a@example.com', now() - interval '3 days', now()), ('google', '2', 'b@example.com', now() - interval '3 days', now()),
      ('google', '3', 'c@example.com', now() - interval '3 days', now() - interval '2 days'), ('google', '4', 'd@example.com', now() - interval '20 days', now() - interval '9 days') RETURNING id`)).rows.map(r => r.id);
    for (const i of [0, 1]) await db.query("INSERT INTO visits (visitor, place, kind, owner_id, at) VALUES ($1, 'p', 'phone-signup', $2, now() - interval '3 days')", ['v' + i, ids[i]]);
    await db.query("INSERT INTO held_names (hostname, owner_id, release_at, emailed_at) VALUES ('a-1.closedhand.ai', $1, now() + interval '9 days', now() - interval '1 day')", [ids[0]]);
    await migrate(db);
    assert.deepEqual((await db.query('SELECT to_email, kind FROM emails ORDER BY 1, sent_at')).rows.map(r => r.to_email[0] + ' ' + r.kind), ['a sign-up', 'a reminder', 'b sign-up', 'c welcome']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
