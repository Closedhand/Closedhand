// End-to-end check of the closedhand.com service against a real Postgres.
// Run: DATABASE_URL=postgres://... node --test closedhand-com/test/e2e.js
// Google, Microsoft and the copy of Closedhand are stand-ins; nothing leaves
// this machine.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
process.env.TOKEN_ENCRYPTION_KEY = crypto.randomBytes(32).toString('base64');
const { connect, migrate } = require('../lib/db');
const { createApp } = require('../server');
// NEAR AI, for Closedhand Managed Models' keys: one for every app made here,
// as the database keeps closedhand.com's sign-in there.
const { nearAi, serves, SIGN_IN, BROWSER } = require('./near-ai');
const near = nearAi();
const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated';
// closedhand.com's key for passes, which the relay checks with its public half.
const passKeys = crypto.generateKeyPairSync('ed25519');

const env = {
  // A month's fair use in round numbers, as plus.js and ahead.js have it,
  // and the maintainer's own month, a ceiling apart from it.
  INCLUDED_AI_FAIR_USE_USD: '20', INCLUDED_AI_MAINTAINER_USD: '60', INCLUDED_AI_CARD_FROM: '9999-01-01T00:00:00Z',
  BASE_URL: 'https://closedhand.com', SESSION_SECRET: crypto.randomBytes(32).toString('hex'),
  TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY, PHONE_ENROLLMENT_ENABLED: '1',
  RELAY_ADDRESS: 'relay.closedhand.ai:443', RELAY_CONTROL_HOST: 'relay.closedhand.ai', RELAY_PIN: crypto.createHash('sha256').update('the relay certificate').digest('base64url'),
  RELAY_PASS_PRIVATE_KEY: passKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }), RELAY_REPORT_SECRET: 'r'.repeat(40),
  GOOGLE_CLIENT_ID: 'google-client', GOOGLE_CLIENT_SECRET: 'g-secret', MICROSOFT_CLIENT_ID: 'ms-client', MICROSOFT_CLIENT_SECRET: 'm-secret',
  MAIL_SES_REGION: 'ap-southeast-2', MAIL_FROM: 'Closedhand <download@assist.closedhand.ai>', MAIL_AWS_ACCESS_KEY_ID: 'AKIDEXAMPLE', MAIL_AWS_SECRET_ACCESS_KEY: 'x', OPERATOR_EMAILS: 'Operator@Example.com', ADDRESS_RATE_PER_MINUTE: '1000',
  // Every claim here comes from this one computer, and most never connect.
  ADDRESS_WAITING_PER_NETWORK: '1000',
};
const idToken = claims => 'x.' + Buffer.from(JSON.stringify(claims)).toString('base64url') + '.y';
// What SES was asked to send, and whether it is refusing.
const mailed = []; let mailDown = false;
let db, server, base, sweep, nextClaims = null, challengeSecret = null;
// Stand-in Google and Microsoft signing keys, for sign-ins a copy passes on
// (claim-google, claim-microsoft).
const providerKeys = { google: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }), microsoft: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }) };
const jwkOf = provider => ({ ...providerKeys[provider].publicKey.export({ format: 'jwk' }), kid: 'test-kid', use: 'sig' });
const signedToken = (claims, key, kid = 'test-kid') => {
  const head = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid })).toString('base64url');
  const body = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return head + '.' + body + '.' + crypto.sign('RSA-SHA256', Buffer.from(head + '.' + body), key).toString('base64url');
};
let noExe = false;
const request = async (url, opts) => {
  if (url === 'https://login.microsoftonline.com/common/discovery/v2.0/keys') return new Response(JSON.stringify({ keys: [jwkOf('microsoft')] }));
  if (url === 'https://www.googleapis.com/oauth2/v3/certs') return new Response(JSON.stringify({ keys: [jwkOf('google')] }));
  if (url.includes('oauth2.googleapis.com/token') || url.includes('login.microsoftonline.com')) {
    const nonce = new URLSearchParams(opts.body).get('code');
    return new Response(JSON.stringify({ id_token: idToken({ ...nextClaims, nonce }) }));
  }
  if (url.startsWith('https://email.ap-southeast-2.amazonaws.com/')) { mailed.push(JSON.parse(opts.body)); return new Response('{}', { status: mailDown ? 500 : 200 }); }
  if (url === 'https://api.github.com/repos/Closedhand/Closedhand') return new Response(JSON.stringify({ stargazers_count: 7, forks_count: 2 }));
  // The newest release, and its file's own address handing over to GitHub's file storage.
  // The newest release is read from its update feed, never GitHub's API (which
  // refuses requests without a sign-in past its limit); a delta comes first.
  if (url === 'https://github.com/Closedhand/Closedhand/releases/latest/download/appcast.xml') {
    return new Response('<rss><channel><item><sparkle:deltas><enclosure url="https://github.com/Closedhand/Closedhand/releases/download/v2.1.0/Closedhand2.1.0-2.0.9.delta" sparkle:deltaFrom="2.0.9"/></sparkle:deltas>'
      + '<enclosure url="https://github.com/Closedhand/Closedhand/releases/download/v2.1.0/Closedhand-2.1.0-arm64.dmg" length="1" type="application/octet-stream"/></item></channel></rss>');
  }
  if (url === 'https://api.github.com/repos/Closedhand/Closedhand/releases/latest') throw new Error('the download asked GitHub\'s API');
  if (url === 'https://github.com/Closedhand/Closedhand/releases/download/v2.1.0/Closedhand-2.1.0-arm64.dmg') {
    assert.equal(opts.redirect, 'manual', 'only the handover is read, never the file');
    return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/github-production-release-asset/1/dmg?sig=fixture' } });
  }
  // The Windows app, by way of the newest release's own address.
  if (url === 'https://github.com/Closedhand/Closedhand/releases/latest/download/Closedhand-Setup.exe') {
    if (noExe) return new Response('Not Found', { status: 404 });
    return new Response(null, { status: 302, headers: { location: 'https://github.com/Closedhand/Closedhand/releases/download/v2.1.0/Closedhand-Setup.exe' } });
  }
  if (url === 'https://github.com/Closedhand/Closedhand/releases/download/v2.1.0/Closedhand-Setup.exe') {
    assert.equal(opts.redirect, 'manual', 'only the handover is read, never the file');
    return new Response(null, { status: 302, headers: { location: 'https://release-assets.githubusercontent.com/github-production-release-asset/1/exe?sig=fixture' } });
  }
  if (url.startsWith('https://api.github.com/repos/Closedhand/Closedhand/releases')) {
    return new Response(JSON.stringify([
      { tag_name: 'workspace-1a2b', draft: false, prerelease: true, published_at: '2026-03-03T09:00:00Z', assets: [{ name: 'kernel', download_count: 9 }] },
      { tag_name: 'v2.1.0', draft: false, published_at: '2026-03-02T09:00:00Z', assets: [{ name: 'Closedhand-2.1.0-arm64.dmg', download_count: 5 }, { name: 'checksums.txt', download_count: 40 }] },
      { tag_name: 'v2.0.9', draft: false, published_at: '2026-02-20T09:00:00Z', assets: [{ name: 'Closedhand-2.0.9-arm64.dmg', download_count: 3 }] },
    ]));
  }
  if (url.startsWith('https://api.github.com/repos/Closedhand/Closedhand/actions/runs')) {
    return new Response(JSON.stringify({ workflow_runs: [
      { name: 'Checks', status: 'in_progress', conclusion: null, head_sha: 'f00dfeed99', created_at: '2026-03-03T10:05:00Z' },
      { name: 'Checks', status: 'completed', conclusion: 'success', head_sha: 'abc1234def', updated_at: '2026-03-03T10:00:00Z', html_url: 'https://github.com/Closedhand/Closedhand/actions/runs/1' },
      { name: 'Build desktop app', status: 'completed', conclusion: 'cancelled', head_sha: '9876543fed', updated_at: '2026-03-02T22:00:00Z', html_url: 'https://github.com/Closedhand/Closedhand/actions/runs/2' },
    ] }));
  }
  if (url.includes('/.well-known/closedhand-installation')) {
    const nonce = new URL(url).searchParams.get('nonce');
    return new Response(JSON.stringify({ proof: crypto.createHmac('sha256', challengeSecret).update('closedhand-address:' + nonce).digest('hex') }));
  }
  throw new Error('unexpected request ' + url);
};

before(async () => {
  db = connect();
  // It empties the database it is given, so never one anywhere but this machine.
  assert.ok(['localhost', '127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname), 'DATABASE_URL must be a throwaway database on this machine: this test empties it.');
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public');
  await migrate(db);
  const made = createApp({ db, env, request });
  // The hourly tidying up of personal URLs (lib/addresses.js), run when a test needs it.
  sweep = made.addresses.sweep;
  await new Promise(r => { server = made.app.listen(0, r); });
  base = 'http://127.0.0.1:' + server.address().port;
});
after(async () => { server?.close(); await db?.end(); });

const cookieFrom = res => (res.headers.getSetCookie?.() || []).map(c => c.split(';')[0]).filter(c => !c.endsWith('=')).join('; ');
// Signs in through the real routes; the stand-in token endpoint echoes the
// nonce back as the code so the ID token matches this sign-in.
// Signing in to claim a personal URL is where an account begins; signing in
// on My Closedhand or the account page only finds one (lib/signin.js).
async function signIn(provider, claims, returnTo = '/phone-access/pair') {
  const start = await fetch(base + '/auth/' + provider + '?return_to=' + encodeURIComponent(returnTo), { redirect: 'manual' });
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get('location'));
  assert.equal(to.searchParams.get('code_challenge_method'), 'S256');
  assert.ok(to.searchParams.get('code_challenge'));
  nextClaims = claims;
  const back = await fetch(base + `/auth/${provider}/callback?code=${to.searchParams.get('nonce')}&state=${to.searchParams.get('state')}`,
    { redirect: 'manual', headers: { cookie: cookieFrom(start) } });
  assert.equal(back.status, 302);
  return { location: back.headers.get('location'), cookie: cookieFrom(back) };
}
const google = (sub, email, verified = true) => ({ iss: 'https://accounts.google.com', aud: 'google-client', sub, email, email_verified: verified, exp: Date.now() / 1000 + 600 });
const microsoft = (tid, oid, email) => ({ iss: `https://login.microsoftonline.com/${tid}/v2.0`, aud: 'ms-client', tid, oid, email, preferred_username: email, exp: Date.now() / 1000 + 600 });
const account = async cookie => (await fetch(base + '/api/account', { headers: { cookie } })).json();
const json = (method, path, body, headers = {}) => fetch(base + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });

test('the website pages answer and old dashboard links lead to the finder', async () => {
  for (const p of ['/', '/privacy', '/terms', '/ethos', '/architecture', '/open', '/start', '/pay', '/account', '/pcl', '/benchmark', '/phone-access/pair']) assert.equal((await fetch(base + p)).status, 200, p);
  // Search engines are told of every page and each language it has: each listed
  // address opens, and is the one its page calls its own.
  assert.match(await (await fetch(base + '/robots.txt')).text(), /^User-agent: \*\nAllow: \/\n\nSitemap: https:\/\/closedhand\.com\/sitemap\.xml$/m);
  const listed = [...(await (await fetch(base + '/sitemap.xml')).text()).matchAll(/<loc>https:\/\/closedhand\.com([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.ok(['/', '/?lang=ja', '/pricing', '/pricing?lang=ja', '/privacy'].every(at => listed.includes(at)), listed.join(' '));
  for (const at of listed) {
    const html = await (await fetch(base + at, { headers: { 'Accept-Language': 'en' } })).text();
    assert.match(html, new RegExp(`<html lang="${at.endsWith('ja') ? 'ja' : 'en'}"`), at);
    for (const [, own] of html.matchAll(/<link rel="canonical" href="https:\/\/closedhand\.com([^"]+)"/g)) assert.equal(own, at);
    if (/hreflang="x-default"/.test(html)) for (const [, other] of html.matchAll(/<link rel="alternate" hreflang="[^"]+" href="https:\/\/closedhand\.com([^"]+)"/g)) assert.ok(listed.includes(other), at + ' names ' + other);
  }
  // Every stylesheet, script and image a page links to exists.
  const fs = require('node:fs'), path = require('node:path');
  for (const view of fs.readdirSync(path.join(__dirname, '..', 'views'))) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'views', view), 'utf8');
    for (const [, ref] of html.matchAll(/(?:href|src)="(\/[^"#?]+\.(?:css|js|png|svg|glb))"/g)) assert.equal((await fetch(base + ref)).status, 200, view + ' -> ' + ref);
  }
  // Pages name their files with a fingerprint, so a deploy can never pair a
  // new page with an old stylesheet or script kept by a browser or Cloudflare.
  const served = await (await fetch(base + '/open')).text();
  const css = served.match(/href="(\/site\.css\?v=[a-f0-9]{12})"/)?.[1], js = served.match(/src="(\/open\.js\?v=[a-f0-9]{12})"/)?.[1];
  assert.ok(css && js, 'the page links fingerprinted files');
  assert.match((await fetch(base + css)).headers.get('cache-control'), /immutable/);
  assert.equal((await fetch(base + '/site.css')).headers.get('cache-control'), 'no-cache');
  assert.equal((await fetch(base + '/site.css?v=000000000000')).headers.get('cache-control'), 'no-cache', 'a stale fingerprint is never kept');
  const missing = await fetch(base + '/nope');
  assert.equal(missing.status, 404); assert.match(await missing.text(), /site\.css\?v=/);
  // Signing out comes back to where it was asked for, and never leaves the site.
  assert.equal((await fetch(base + '/logout?return_to=%2Fopen', { method: 'POST', redirect: 'manual' })).headers.get('location'), '/open');
  assert.equal((await fetch(base + '/logout?return_to=https%3A%2F%2Fevil.example', { method: 'POST', redirect: 'manual' })).headers.get('location'), '/open');
  assert.equal((await fetch(base + '/logout', { method: 'POST', redirect: 'manual' })).headers.get('location'), '/');
  const old = await fetch(base + '/dashboard#x', { redirect: 'manual' });
  assert.equal(old.headers.get('location'), '/open?next=%2Fdashboard');
  assert.equal((await fetch(base + '/nope')).status, 404);
  assert.deepEqual(await (await fetch(base + '/api/assistant-mail-relay/availability')).json(), { available: false });
  // Microsoft reads this to confirm closedhand.com publishes the sign-in app.
  assert.deepEqual(await (await fetch(base + '/.well-known/microsoft-identity-association.json')).json(), { associatedApplications: [] }, 'no real app IDs in the test settings');
});

test('signing in only to find a Closedhand never makes an account, and a sign-in with none goes back saying so', async () => {
  const none = await signIn('microsoft', microsoft('11111111-2222-4333-8444-555555555555', '33333333-7777-4888-9999-000000000000', 'nobody@example.com'), '/open?next=%2Fdashboard');
  assert.equal(none.location, '/open?next=%2Fdashboard&none=microsoft');
  assert.match(none.cookie, /^ch_newcomer=[^;]+$/, 'nobody is signed in: only that this sign-in found no account is kept, in that browser');
  assert.equal((await account(none.cookie)).signedIn, false);
  assert.equal((await db.query("SELECT count(*)::int n FROM owners WHERE lower(email) = 'nobody@example.com'")).rows[0].n, 0, 'and no empty account is left behind');
  assert.equal((await signIn('google', google('g-nobody', 'nobody@example.com'), '/account')).location, '/account?none=google');
  // Sign in in a page's header (account-nav.js sends it back to that page)
  // finds an account too: it once made an empty one and kept the email.
  for (const page of ['/pricing', '/', '/ethos', '/architecture', '/pcl', '/benchmark', '/privacy', '/terms', '/insights']) {
    const from = await signIn('google', google('g-passer-by', 'passer-by@example.com'), page);
    assert.equal(from.location, '/account?none=google', page);
    assert.equal((await account(from.cookie)).signedIn, false, page);
  }
  assert.equal((await db.query("SELECT count(*)::int n FROM owners WHERE lower(email) = 'passer-by@example.com'")).rows[0].n, 0, 'no account from a header sign-in');
  await signIn('google', google('g-finder', 'finder@example.com'));
  const found = await signIn('google', google('g-finder', 'finder@example.com'), '/open');
  assert.equal(found.location, '/open', 'an account that exists is found');
  assert.equal((await account(found.cookie)).signedIn, true);
  const fromHeader = await signIn('google', google('g-finder', 'finder@example.com'), '/pricing');
  assert.equal(fromHeader.location, '/pricing', 'and found from a page\'s header, going back to that page');
  assert.equal((await account(fromHeader.cookie)).signedIn, true);
});

test('a Microsoft account claiming someone else\'s email becomes its own owner, never theirs', async () => {
  const victim = await signIn('google', google('g-victim', 'victim@example.com'));
  assert.equal(victim.location, '/phone-access/pair');
  const attacker = await signIn('microsoft', microsoft('11111111-2222-4333-8444-555555555555', '66666666-7777-4888-9999-000000000000', 'victim@example.com'));
  const a = await account(victim.cookie), b = await account(attacker.cookie);
  assert.equal(a.provider, 'google'); assert.equal(b.provider, 'microsoft');
  const owners = (await db.query("SELECT count(*)::int n FROM owners WHERE lower(email) = 'victim@example.com'")).rows[0].n;
  assert.equal(owners, 2, 'two separate owners, not one merged by email');
  // A changed ID token (wrong audience, wrong issuer, stale nonce) signs nobody in.
  const bad = await signIn('microsoft', { ...microsoft('11111111-2222-4333-8444-555555555555', '66666666-7777-4888-9999-000000000000', 'x@y.z'), aud: 'someone-else' });
  assert.match(bad.location, /sign_in_error=1/);
  assert.equal(bad.cookie, '');
});

test('the reminder to set Closedhand up on a computer goes in the morning where they are', () => {
  const { remindAt } = require('../lib/signup-email');
  const at = (zone, now) => remindAt(zone, Date.parse(now)).toISOString();
  assert.equal(at('America/New_York', '2026-12-29T07:00:08Z'), '2026-12-31T14:00:00.000Z', 'signed up at two at night');
  assert.equal(at('Asia/Shanghai', '2026-12-22T19:09:46Z'), '2026-12-25T01:00:00.000Z', 'already the next day there');
  assert.equal(at('Asia/Calcutta', '2026-12-23T14:49:41Z'), '2026-12-25T03:30:00.000Z');
  assert.equal(at('Europe/London', '2027-03-27T10:00:00Z'), '2027-03-29T08:00:00.000Z', 'over a clock change');
  for (const zone of [undefined, 'Nowhere/Else', 7, 'x'.repeat(99)]) assert.equal(at(zone, '2026-12-29T07:00:08Z'), '2026-12-31T07:00:08.000Z');
});

test('a sign-in that comes back a second time leaves whoever it signed in signed in, and never says it failed', async () => {
  const once = await signIn('google', google('g-again', 'again@example.com'), '/start');
  assert.equal(once.location, '/start');
  const again = cookie => fetch(base + '/auth/google/callback?code=used&state=used', { redirect: 'manual', headers: cookie ? { cookie } : {} });
  const back = await again(once.cookie);
  assert.equal(back.headers.get('location'), '/open', 'on to their own Closedhand, or to where a phone sign-up left off');
  assert.equal((await account(once.cookie)).signedIn, true);
  assert.match((await again('')).headers.get('location'), /sign_in_error=1/, 'nobody signed in here is still told');
});

test('signing in keeps only the email: names and pictures the provider sends are never saved', async () => {
  const start = await fetch(base + '/auth/google?return_to=%2Fopen', { redirect: 'manual' });
  assert.equal(new URL(start.headers.get('location')).searchParams.get('scope'), 'openid email');
  await signIn('google', { ...google('g-named', 'named@example.com'), name: 'Pat Example', picture: 'https://example.com/pat.png' });
  await signIn('microsoft', { ...microsoft('22222222-2222-4333-8444-555555555555', '77777777-7777-4888-9999-000000000000', 'ms-named@example.com'), name: 'Sam Example' });
  const columns = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'owners' AND table_schema = current_schema() ORDER BY 1")).rows.map(r => r.column_name);
  assert.deepEqual(columns, ['created_at', 'email', 'email_verified', 'gift_days', 'gift_email_at', 'gift_until', 'id', 'org_hash', 'provider', 'subject', 'terms_accepted_at', 'terms_version', 'updated_at', 'welcomed_at'],
    'the email, whether the provider vouches for it, which Terms were agreed when, and a work or school sign-in\'s organisation as a one-way fingerprint');
  assert.doesNotMatch(JSON.stringify((await db.query('SELECT * FROM owners')).rows), /Pat Example|Sam Example|pat\.png/);
  // The organisation is kept only as a keyed fingerprint, never its name.
  await signIn('google', { ...google('g-work', 'lee@fernhill.example'), hd: 'fernhill.example' });
  const work = (await db.query("SELECT org_hash FROM owners WHERE subject = 'g-work'")).rows[0].org_hash;
  assert.match(work, /^[a-f0-9]{64}$/);
  assert.equal(work, require('../lib/owners').orgHash('google', 'fernhill.example'));
  assert.equal((await db.query("SELECT org_hash FROM owners WHERE subject = 'g-named'")).rows[0].org_hash, null, 'a personal Google account has none');
  assert.ok((await db.query("SELECT org_hash FROM owners WHERE subject LIKE '22222222-2222-4333-8444-555555555555:%'")).rows[0].org_hash, 'a Microsoft directory other than personal accounts\' is one');
});

test('an owner carried over from the old service is claimed only by the same verified Google address', async () => {
  await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', NULL, 'carried@example.com')");
  const unverified = await signIn('google', google('g-other', 'carried@example.com', false));
  const claimedEarly = (await db.query("SELECT subject FROM owners WHERE subject IS NULL AND email = 'carried@example.com'")).rowCount;
  assert.equal(claimedEarly, 1, 'an unverified address does not claim it');
  const ms = await signIn('microsoft', microsoft('11111111-2222-4333-8444-555555555555', '12121212-2222-4333-8444-555555555555', 'carried@example.com'));
  assert.equal((await db.query("SELECT 1 FROM owners WHERE subject IS NULL AND email = 'carried@example.com'")).rowCount, 1, 'Microsoft never claims it');
  const verified = await signIn('google', google('g-carried', 'carried@example.com'));
  assert.equal((await db.query("SELECT subject FROM owners WHERE email = 'carried@example.com' AND provider = 'google' AND subject = 'g-carried'")).rowCount, 1);
  assert.ok(unverified.cookie && ms.cookie && verified.cookie);
});

// A copy of Closedhand, as the service sees it: a secret, the port it says
// it runs on, and its own Ed25519 key, which it gives for its passes.
const keyOfOwn = () => crypto.generateKeyPairSync('ed25519').publicKey.export({ format: 'der', type: 'spki' }).subarray(12).toString('base64url');
const newCopy = (port = 3000) => {
  const secret = crypto.randomBytes(32).toString('hex');
  return { secret, port, key: keyOfOwn(), hash: crypto.createHash('sha256').update(secret).digest('hex'), auth: { Authorization: `Bearer ${crypto.randomUUID()}.${secret}` } };
};
const signedIn = cookie => ({ cookie, Origin: 'https://closedhand.com' });
async function ask(copy, name) {
  const r = await json('POST', '/api/phone-enrollment/register', { name, port: copy.port, confirm: 'code' }, copy.auth);
  assert.equal(r.status, 200, name);
  return (await r.json()).ticket;
}
// The copy asks how to take its personal URL at the relay.
const connection = (copy, key = copy.key) => json('POST', '/api/phone-enrollment/connection', { key }, copy.auth);
// A pass, read as the relay reads it (relay/relay.js): signed with
// closedhand.com's key, naming the personal URL, the computer's key and when it ends.
function passOf(pass) {
  const [body, sig] = String(pass).split('.');
  assert.ok(crypto.verify(null, Buffer.from(body), passKeys.publicKey, Buffer.from(sig, 'base64url')), 'signed with closedhand.com\'s key');
  return JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
}
// The relay's report of the personal URLs whose computer is connected now, as it sends it each minute.
const relayReport = connected => json('POST', '/jobs/relay-seen', { connected }, { Authorization: 'Bearer ' + env.RELAY_REPORT_SECRET });

test('personal URL: request, confirm, type the code, take a pass to the relay, connect, and every refusal on the way', async () => {
  const copy = newCopy();
  challengeSecret = copy.secret;
  const outdated = await json('POST', '/api/phone-enrollment/register', { name: 'alex', port: 3000 }, copy.auth);
  assert.equal(outdated.status, 400);
  assert.match((await outdated.json()).error, /Update Closedhand/, 'a copy from before codes is told to update');
  const ticket = await ask(copy, 'alex');
  assert.equal((await json('POST', '/api/phone-enrollment/register', { name: 'admin', port: 3000, confirm: 'code' }, copy.auth)).status, 400, 'reserved name');
  assert.equal((await json('POST', '/api/phone-enrollment/register', { name: 'alex', port: 3000, confirm: 'code' })).status, 401, 'no installation');
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/details', { ticket })).json(), { url: 'https://alex.closedhand.ai', state: 'unconfirmed' });
  const owner = await signIn('microsoft', microsoft('9188040d-6c67-4c5b-b112-36a304b66dad', '00000000-0000-0000-aaaa-000000000001', 'alex@example.com'));
  assert.equal((await json('POST', '/api/phone-enrollment/approve', { ticket })).status, 401, 'not signed in');
  assert.equal((await json('POST', '/api/phone-enrollment/approve', { ticket }, { cookie: owner.cookie, Origin: 'https://evil.example' })).status, 403, 'other origin');
  const tampered = ticket.replace(/.$/, c => (c === 'a' ? 'b' : 'a'));
  assert.equal((await json('POST', '/api/phone-enrollment/approve', { ticket: tampered }, signedIn(owner.cookie))).status, 400, 'tampered ticket');
  // Confirming shows a code and changes nothing yet.
  assert.equal((await json('POST', '/api/phone-enrollment/claim', { code: 'ABC234' }, copy.auth)).status, 409, 'nothing to finish before confirming');
  const approved = await (await json('POST', '/api/phone-enrollment/approve', { ticket }, signedIn(owner.cookie))).json();
  assert.equal(approved.state, 'awaiting-code'); assert.match(approved.code, /^[A-HJKMNP-Z2-9]{6}$/); assert.equal(approved.move, undefined);
  assert.equal((await db.query("SELECT 1 FROM addresses WHERE hostname = 'alex.closedhand.ai'")).rowCount, 0);
  const shown = await (await json('POST', '/api/phone-enrollment/details', { ticket }, { cookie: owner.cookie })).json();
  assert.deepEqual(shown, { url: 'https://alex.closedhand.ai', state: 'awaiting-code', code: approved.code }, 'the owner sees the code again after a reload');
  const rival = await signIn('google', google('g-rival', 'rival@example.com'));
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/details', { ticket }, { cookie: rival.cookie })).json(), { url: 'https://alex.closedhand.ai', state: 'unconfirmed' }, 'nobody else sees it');
  const stored = (await db.query('SELECT code FROM approvals WHERE secret_hash = $1', [copy.hash])).rows[0].code;
  assert.ok(stored.startsWith('enc:v1:') && !stored.includes(approved.code), 'the code is stored sealed');
  // Only the copy that asked can finish, and only with the right code.
  assert.equal((await json('POST', '/api/phone-enrollment/claim', { code: approved.code }, newCopy().auth)).status, 409, 'another copy cannot use the code');
  const wrong = await json('POST', '/api/phone-enrollment/claim', { code: approved.code === 'ABC234' ? 'ABC235' : 'ABC234' }, copy.auth);
  assert.equal(wrong.status, 400); assert.match((await wrong.json()).error, /does not match/);
  const done = await (await json('POST', '/api/phone-enrollment/claim', { code: approved.code.slice(0, 3).toLowerCase() + ' ' + approved.code.slice(3), acceptedTerms: true }, copy.auth)).json();
  assert.deepEqual(done, { state: 'pending', url: 'https://alex.closedhand.ai' }, 'typed with a space and in lower case still works');
  // The setup page asked for the Terms once, before claiming: kept with the account.
  const terms = (await db.query("SELECT terms_version, terms_accepted_at FROM owners o JOIN addresses a ON a.owner_id = o.id WHERE a.hostname = 'alex.closedhand.ai'")).rows[0];
  assert.equal(terms.terms_version, require('../lib/addresses').TERMS_VERSION);
  assert.ok(terms.terms_accepted_at, 'and when');
  const updated = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'views', 'terms.html'), 'utf8').match(/Last updated: (\d{1,2} [A-Z][a-z]+ \d{4})/)[1];
  assert.equal(new Date(updated + ' UTC').toISOString().slice(0, 10), require('../lib/addresses').TERMS_VERSION, 'the version is the Terms\' last update');
  assert.equal((await json('POST', '/api/phone-enrollment/claim', { code: approved.code }, copy.auth)).status, 409, 'a code works once');
  const signUps = async () => (await db.query("SELECT text FROM operator_notices WHERE text LIKE 'Closedhand: new sign-up on a computer%'")).rows.map(r => r.text);
  assert.deepEqual(await signUps(), ['Closedhand: new sign-up on a computer, alex@example.com (Microsoft). No card yet. Closedhand is downloaded. Personal URL: alex.closedhand.ai. 1 signed up on a computer.'], 'the maintainer hears who signed up');
  // Somebody else asking for the same name is refused before any code.
  const otherTicket = await ask(newCopy(), 'alex');
  const taken = await json('POST', '/api/phone-enrollment/approve', { ticket: otherTicket }, signedIn(rival.cookie));
  assert.equal(taken.status, 409);
  assert.match((await taken.json()).error, /already taken/);
  // Nothing is built: the copy asks for a pass for its own key, and the relay to show it to.
  assert.equal((await connection(copy, 'not-a-key')).status, 400, 'only a computer\'s own Ed25519 key');
  assert.equal((await connection(copy, crypto.randomBytes(31).toString('base64url'))).status, 400, 'of 32 bytes exactly');
  assert.equal((await json('POST', '/api/phone-enrollment/connection', {}, copy.auth)).status, 400, 'always with a key');
  assert.deepEqual(await (await connection(newCopy())).json(), { state: 'unconfirmed' }, 'the wrong secret learns nothing');
  const { pass, ...told } = await (await connection(copy)).json();
  assert.deepEqual(told, { state: 'connecting', url: 'https://alex.closedhand.ai', relay: { address: 'relay.closedhand.ai:443', controlHost: 'relay.closedhand.ai', pin: env.RELAY_PIN } });
  const claims = passOf(pass);
  assert.deepEqual([claims.h, claims.k], ['alex.closedhand.ai', copy.key], 'for this personal URL and this computer\'s key');
  assert.ok(Math.abs(claims.e - Date.now() - 24 * 3600000) < 60000, 'for a day');
  const otherKey = keyOfOwn();
  assert.equal(passOf((await (await connection(copy, otherKey)).json()).pass).k, otherKey, 'a pass names the key it was asked for, so only that key\'s holder can use it');
  // Only routing records are kept: no pass, no key and nothing about a route.
  const columns = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_name = 'addresses' AND table_schema = current_schema() ORDER BY 1")).rows.map(r => r.column_name);
  // And, until it first connects, a one-way fingerprint of the connection it was claimed from.
  assert.deepEqual(columns, ['activated_at', 'claim_network', 'created_at', 'hostname', 'id', 'last_seen_at', 'owner_id', 'secret_hash', 'state', 'updated_at']);
  // The copy connects to the relay and proves it answers there.
  challengeSecret = crypto.randomBytes(32).toString('hex');
  assert.equal((await json('POST', '/api/phone-enrollment/connected', {}, copy.auth)).status, 409, 'a wrong answer to the challenge does not activate');
  assert.equal((await account(owner.cookie)).url, null, 'not opened until it answers');
  challengeSecret = copy.secret;
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/connected', {}, copy.auth)).json(), { state: 'active' });
  // Asked again, as it does before its pass runs out, an active address gets a fresh one.
  const renewed = await (await connection(copy)).json();
  assert.equal(renewed.state, 'active'); assert.equal(passOf(renewed.pass).h, 'alex.closedhand.ai');
  assert.equal((await account(owner.cookie)).url, 'https://alex.closedhand.ai');
  assert.equal((await account(rival.cookie)).url, null);
  // What every page's header asks: who is signed in and the URL to open,
  // without the plan, prices and use the account page reads.
  const brief = async cookie => (await fetch(base + '/api/account?brief=1', { headers: cookie ? { cookie } : {} })).json();
  const whole = await account(owner.cookie);
  assert.deepEqual(await brief(owner.cookie), { signedIn: true, email: whole.email, url: 'https://alex.closedhand.ai' });
  assert.deepEqual(await brief(rival.cookie), { signedIn: true, email: (await account(rival.cookie)).email, url: null, chat: true }, 'the chat until Closedhand is on a computer');
  assert.deepEqual(await brief(null), { signedIn: false, email: null, url: null });
  // The personal URL a browser keeps is checked too: still someone's, or not.
  const kept = async host => (await (await fetch(base + '/api/account?brief=1&kept=' + encodeURIComponent(host))).json()).kept;
  assert.deepEqual(await (await fetch(base + '/api/account?brief=1&kept=alex.closedhand.ai')).json(), { signedIn: false, email: null, url: null, kept: 'https://alex.closedhand.ai' });
  assert.equal(await kept('nobody-here.closedhand.ai'), null, "an address that is nobody's is forgotten");
  assert.equal(await kept('alex.example.com'), null, 'only ever a personal URL');
  assert.equal((await (await json('POST', '/api/phone-enrollment/details', { ticket }, { cookie: rival.cookie })).json()).state, 'unconfirmed', 'progress only for its owner');

  // Reinstalling: the owner moves alex to a new copy.
  const fresh = newCopy(3100);
  const moveTicket = await ask(fresh, 'alex');
  const moveShown = await (await json('POST', '/api/phone-enrollment/details', { ticket: moveTicket }, { cookie: owner.cookie })).json();
  assert.equal(moveShown.move, true, 'the page says it is a move');
  assert.ok('earlierSeen' in moveShown, 'and when the Closedhand the address opens now was last online, so it can say whether that one still runs');
  const moving = await (await json('POST', '/api/phone-enrollment/approve', { ticket: moveTicket }, signedIn(owner.cookie))).json();
  assert.equal(moving.move, true);
  assert.equal((await account(owner.cookie)).url, 'https://alex.closedhand.ai', 'confirming alone moves nothing');
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/claim', { code: moving.code }, fresh.auth)).json(), { state: 'pending', url: 'https://alex.closedhand.ai' });
  assert.equal((await signUps()).length, 1, 'a move is no new account');
  assert.deepEqual(await (await connection(copy)).json(), { state: 'replaced', url: 'https://alex.closedhand.ai' }, 'the old copy lost it, gets no more passes, and is told where Closedhand runs now, so it stops');
  assert.deepEqual(await (await connection(newCopy(3200))).json(), { state: 'unconfirmed' }, 'a copy it never had is only unknown');
  const movedTo = await (await connection(fresh)).json();
  assert.equal(movedTo.state, 'connecting'); assert.deepEqual([passOf(movedTo.pass).h, passOf(movedTo.pass).k], ['alex.closedhand.ai', fresh.key]);
  challengeSecret = fresh.secret;
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/connected', {}, fresh.auth)).json(), { state: 'active' });
  assert.equal((await account(owner.cookie)).url, 'https://alex.closedhand.ai');
  // An owner cannot take a second name, even from a new copy.
  const second = await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(newCopy(), 'alex-two') }, signedIn(owner.cookie));
  assert.equal(second.status, 409); assert.match((await second.json()).error, /already has a personal URL, alex\.closedhand\.ai/);
});

// Signing up on a phone: the account and its personal URL first, Closedhand on
// a computer later. The computer's setup is the usual one and asks nothing of
// the phone: claiming with the same sign-in brings the personal URL.
test('signing up on a phone holds a personal URL, emails the download, and setup with the same sign-in gets it', async () => {
  const GOOGLE_APP = '123456789012-closedhanddesktop.apps.googleusercontent.com';
  const { app } = createApp({ db, env: { ...env, GOOGLE_ASSOCIATED_CLIENT_IDS: 'google-client,' + GOOGLE_APP }, request });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + srv.address().port;
  const now = Math.floor(Date.now() / 1000), site = { origin: 'https://closedhand.com', 'user-agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' };
  try {
    const phone = await signIn('google', google('g-phone-nia', 'nia@example.com'), '/start');
    assert.equal(phone.location, '/start');
    const cookie = { cookie: phone.cookie, ...site };
    let before = mailed.length;
    const grants = async () => (await db.query('SELECT count(*)::int AS n FROM starter_grants')).rows[0].n, grantsBefore = await grants();
    assert.equal((await json('POST', '/api/phone-signup', { acceptedTerms: true }, site)).status, 401, 'only signed in');
    assert.equal((await json('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: phone.cookie, origin: 'https://evil.example' })).status, 403, 'only from the site');
    assert.equal((await json('POST', '/api/phone-signup', {}, cookie)).status, 400, 'the Terms first');
    assert.equal((await account(phone.cookie)).held, undefined, 'and nothing is held until then');

    const done = await (await json('POST', '/api/phone-signup', { acceptedTerms: true }, cookie)).json();
    assert.match(done.address, /^[a-z][a-z0-9-]+\.closedhand\.ai$/);
    assert.deepEqual([done.email, done.provider, done.emailed], ['nia@example.com', 'google', true]);
    assert.equal(mailed.length, before + 1);
    const mail = mailed.at(-1), text = mail.Content.Simple.Body.Text.Data;
    assert.deepEqual(mail.Destination.ToAddresses, ['nia@example.com']);
    assert.ok(text.includes(done.address) && text.includes('https://closedhand.com/start?sent=1') && text.includes('the same Google account (nia@example.com)') && /app for Windows and Mac/.test(text), text);
    assert.doesNotMatch(text + mail.Content.Simple.Body.Html.Data, /\u2014/);
    const seen = await account(phone.cookie);
    assert.deepEqual([seen.held, seen.heldEmailed, seen.address, seen.url], [done.address, true, null, null], 'held, and not set up yet');
    assert.ok((await db.query("SELECT terms_accepted_at FROM owners WHERE email = 'nia@example.com'")).rows[0].terms_accepted_at);
    assert.equal(await grants(), grantsBefore, 'the free days wait for the computer');
    assert.match((await db.query("SELECT text FROM operator_notices WHERE text LIKE '%nia@example.com%'")).rows[0].text.replace(done.address, 'URL'), /^Closedhand: new sign-up on an Android phone, nia@example\.com \(Google\)\. No card yet\. Closedhand is not downloaded yet\. Personal URL: URL\. [1-9]\d* signed up and still to download\.$/);
    // What it was signed up on: a computer is never called a phone, nor an
    // iPad asking for the desktop site a Mac.
    const { signedUpOn } = require('../lib/visits');
    assert.deepEqual([['Windows, Chrome', 'ja, 1536x864 screen'], ['Mac, Safari', 'en, 1512x982 screen'], ['Mac, Safari', 'ja, 820x1180 screen'], ['iPhone, Safari', null], ['Other, Other', null], null].map(v => signedUpOn(v && { device: v[0], said: v[1] })),
      ['a Windows PC', 'a Mac', 'an iPad', 'an iPhone', null, null]);

    // Opened again: the same personal URL, and no second email unless asked, three a day.
    assert.deepEqual(await (await json('POST', '/api/phone-signup', { acceptedTerms: true }, cookie)).json(), { address: done.address, email: 'nia@example.com', provider: 'google' });
    const minutesPass = host => db.query("UPDATE held_names SET emailed_at = now() - interval '3 minutes' WHERE hostname = $1", [host]);
    // Pressed before the first could arrive: told it was sent, and no second copy.
    for (let i = 0; i < 4; i++) assert.equal((await (await json('POST', '/api/phone-signup', { again: true }, cookie)).json()).emailed, true);
    assert.equal(mailed.length, before + 1);
    for (const sent of [true, true, false]) if (await minutesPass(done.address)) assert.equal((await (await json('POST', '/api/phone-signup', { again: true }, cookie)).json()).emailed, sent);
    assert.equal(mailed.length, before + 3);
    // Another account naming the same address gets it no more mail.
    const other = await signIn('microsoft', microsoft('11111111-2222-4333-8444-555555555555', '99999999-2222-4333-8444-555555555555', 'nia@example.com'), '/start');
    assert.equal((await (await json('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: other.cookie, ...site })).json()).emailed, false);
    assert.equal(mailed.length, before + 3);
    // With the mail refused, the page is told it wasn't sent.
    mailDown = true;
    const tom = await signIn('google', google('g-phone-tom', 'tom@example.com'), '/start');
    assert.equal((await (await json('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: tom.cookie, ...site })).json()).emailed, false);
    assert.equal((await account(tom.cookie)).heldEmailed, false);
    mailDown = false;

    // One reminder, in the morning two days after the first email, to whoever has no computer connected yet.
    const wait = hostname => db.query("UPDATE held_names SET remind_at = remind_at - interval '3 days' WHERE hostname = $1", [hostname]);
    const remindAt = async hostname => (await db.query('SELECT remind_at FROM held_names WHERE hostname = $1', [hostname])).rows[0].remind_at;
    const due = (await remindAt(done.address)).getTime() - Date.now();
    assert.ok(due > 47 * 3600e3 && due <= 48 * 3600e3, 'two days on, however often the first was sent again');
    // In the language of the browser they signed up in, both of them.
    const lee = await signIn('google', google('g-phone-lee', 'lee@example.com'), '/start');
    await json('POST', '/api/phone-signup', { acceptedTerms: true, zone: 'Asia/Tokyo', lang: 'ja-JP' }, { cookie: lee.cookie, ...site });
    const morning = await remindAt((await account(lee.cookie)).held);
    assert.equal(mailed.at(-1).Content.Simple.Subject.Data, '👋 Closedhandへようこそ');
    assert.equal((await db.query('SELECT lang FROM held_names WHERE hostname = $1', [(await account(lee.cookie)).held])).rows[0].lang, 'ja-JP', 'kept for the reminder');
    assert.deepEqual([morning.getUTCHours(), morning.getUTCMinutes()], [0, 0], 'nine in the morning in Tokyo');
    assert.ok(morning - Date.now() > 32 * 3600e3 && morning - Date.now() < 58 * 3600e3);
    assert.equal((await db.query("DELETE FROM owners WHERE email = 'lee@example.com'")).rowCount, 1);
    before++;
    assert.equal(await remindAt((await account(tom.cookie)).held), null, 'nobody is reminded of an email that never went');
    await sweep();
    assert.equal(mailed.length, before + 4, 'not before its time (the fourth is the one refused above)');
    await db.query("UPDATE signup_emails SET sent_at = now() - interval '2 days'");
    await wait(done.address);
    await sweep(); await sweep();
    assert.equal(mailed.length, before + 5, 'once, and never again');
    const nudge = mailed.at(-1).Content.Simple, words = nudge.Body.Text.Data;
    assert.deepEqual(mailed.at(-1).Destination.ToAddresses, ['nia@example.com']);
    assert.equal(nudge.Subject.Data, '💻 Closedhand has an app for Windows and Mac');
    assert.ok(words.includes(done.address) && words.includes('the only reminder') && /held for you until \d{1,2} [A-Z][a-z]+ 20\d\d\./.test(words), words);
    assert.doesNotMatch(words, /this email there|earlier email/i, 'it stands alone');
    // Given more free days, the reminder leads with them, in their language.
    const wren = await signIn('google', google('g-phone-wren', 'wren@example.com'), '/start');
    await json('POST', '/api/phone-signup', { acceptedTerms: true, lang: 'ja-JP' }, { cookie: wren.cookie, ...site });
    await db.query("UPDATE owners SET gift_days = 14, gift_until = now() + interval '9 days' WHERE email = 'wren@example.com'");
    await wait((await account(wren.cookie)).held);
    await sweep();
    assert.match(mailed.at(-1).Content.Simple.Subject.Data, /お年玉.*14日間/);
    // Asked for again on the phone while the gift runs, it still says 14, never the usual 7.
    await minutesPass((await account(wren.cookie)).held);
    assert.equal((await (await json('POST', '/api/phone-signup', { again: true, lang: 'ja-JP' }, { cookie: wren.cookie, ...site })).json()).emailed, true);
    assert.match(mailed.at(-1).Content.Simple.Subject.Data, /お年玉.*14日間/);
    assert.doesNotMatch(mailed.at(-1).Content.Simple.Body.Text.Data, /\/subscribe|サブスクリプション|今回の1回だけ/);
    // Set up in time: the 14 are what they get, and no welcome with other numbers follows.
    assert.ok((await db.query("SELECT welcomed_at FROM owners WHERE email = 'wren@example.com'")).rows[0].welcomed_at);
    assert.deepEqual(mailed.map(m => m.ReplyToAddresses), mailed.map(() => ['support@closedhand.com']), 'a reply reaches someone');
    // Already using it, given 7 more: thanked once, with the day they end, and never once subscribed.
    const rae = (await db.query("INSERT INTO owners (provider, subject, email, gift_email_at) VALUES ('google', 'g-rae', 'rae@example.com', now()), ('google', 'g-rio', 'rio@example.com', now()) RETURNING id")).rows.map(r => r.id);
    for (const [i, id] of rae.entries()) {
      await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname) VALUES (gen_random_uuid(), $1, $2, $3)", [id, String(i).repeat(64), `thanks-${i}.closedhand.ai`]);
      await db.query("INSERT INTO included_ai_keys (owner_id, key_id, granted_usd, ends_at) VALUES ($1, gen_random_uuid(), 40, now() + interval '9 days')", [id]);
    }
    await db.query("INSERT INTO plus_subscriptions (owner_id, polar_subscription_id, status) VALUES ($1, 'sub_rio', 'trialing')", [rae[1]]);
    const sofar = mailed.length;
    await sweep(); await sweep();
    assert.deepEqual(mailed.slice(sofar).map(m => m.Destination.ToAddresses[0]), ['rae@example.com']);
    assert.match(mailed.at(-1).Content.Simple.Subject.Data, /お年玉.*7日間延長/);
    await db.query('DELETE FROM addresses WHERE owner_id = ANY($1::uuid[])', [rae]);
    // Set up straight on a computer: welcomed once, a little after it connects,
    // in the language of the browser they came from. Nobody a sign-up email
    // welcomed (Nia, below) and nobody without an email is.
    const setUps = (await db.query(`INSERT INTO owners (provider, subject, email, welcomed_at) VALUES ('google', 'g-pia', 'pia@example.com', NULL), ('google', 'g-pat', 'pat@example.com', NULL),
      ('google', 'g-kit', 'kit@example.com', now()), ('google', 'g-new', 'new@example.com', NULL), ('anonymous', 'a-1', NULL, NULL) RETURNING id`)).rows.map(r => r.id);
    for (const [i, id] of setUps.entries()) await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, state, activated_at) VALUES (gen_random_uuid(), $1, $2, $3, 'active', now() - make_interval(mins => $4))",
      [id, 'b' + String(i).repeat(63), `welcome-${i}.closedhand.ai`, i === 3 ? 2 : 30]);
    await db.query("INSERT INTO visits (visitor, place, kind, detail, owner_id) VALUES ('pia-browser', 'p', 'arrive', 'Asia/Tokyo, ja, 1920x1080 screen', NULL), ('pia-browser', 'p', 'signup', 'welcome-0.closedhand.ai', $1)", [setUps[0]]);
    const welcomedFrom = mailed.length;
    await sweep(); await sweep();
    const welcomes = Object.fromEntries(mailed.slice(welcomedFrom).map(m => [m.Destination.ToAddresses[0], m.Content.Simple]));
    assert.equal(mailed.length, welcomedFrom + 2, 'once each');
    assert.deepEqual(Object.keys(welcomes).sort(), ['pat@example.com', 'pia@example.com'], 'not one just connected, one already welcomed, or one with no email');
    assert.match(welcomes['pia@example.com'].Subject.Data, /ようこそ/);
    assert.match(welcomes['pat@example.com'].Body.Text.Data, /Closedhand is now on your computer\. Open your personal URL, welcome-1\.closedhand\.ai,[^]*\nhttps:\/\/welcome-1\.closedhand\.ai\n/);
    assert.doesNotMatch(welcomes['pat@example.com'].Body.Text.Data, /Subscribe|free days/, 'no free days running, so none are named');
    await db.query("DELETE FROM visits WHERE visitor = 'pia-browser'");
    await db.query('DELETE FROM addresses WHERE owner_id = ANY($1::uuid[])', [setUps]);
    await db.query('DELETE FROM owners WHERE id = ANY($1::uuid[])', [setUps]);
    await db.query('DELETE FROM owners WHERE id = ANY($1::uuid[])', [rae]);
    assert.doesNotMatch(words + nudge.Body.Html.Data, /\u2014/);
    // Signed up before there was a reminder, and told of one email only: none, even when asking for it again.
    await db.query('UPDATE held_names SET remind_at = NULL WHERE hostname = $1', [done.address]);
    await db.query('DELETE FROM signup_emails');
    await minutesPass(done.address);
    assert.equal((await (await json('POST', '/api/phone-signup', { again: true }, cookie)).json()).emailed, true);
    assert.equal(await remindAt(done.address), null);

    // Sign in pressed first, with no account to find: signing up goes on with that same sign-in.
    const mia = await signIn('google', google('g-phone-mia', 'mia@example.com'), '/open');
    assert.equal(mia.location, '/open?none=google');
    const people = async () => (await db.query("SELECT id FROM owners WHERE email = 'mia@example.com'")).rowCount;
    assert.equal(await people(), 0, 'looking makes no account');
    const seenMia = await account(mia.cookie);
    assert.deepEqual([seenMia.signedIn, seenMia.newcomer], [false, { provider: 'google', email: 'mia@example.com' }]);
    assert.equal((await json('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: mia.cookie, origin: 'https://evil.example' })).status, 403);
    assert.equal((await json('POST', '/api/phone-signup', {}, { cookie: mia.cookie, ...site })).status, 400, 'the Terms first');
    assert.equal(await people(), 0, 'nor does refusing');
    assert.equal((await json('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: mia.cookie.replace(/(ch_newcomer=.{20})./, '$1#'), ...site })).status, 401, 'a changed cookie is nobody');
    const joined = await json('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: mia.cookie, ...site });
    const miaDone = await joined.json(), setCookies = joined.headers.getSetCookie();
    assert.deepEqual([joined.status, miaDone.email, miaDone.emailed, await people()], [200, 'mia@example.com', true, 1]);
    const session = setCookies.find(c => c.startsWith('ch_owner=')).split(';')[0];
    assert.ok(setCookies.some(c => /^ch_newcomer=;.*Max-Age=0/.test(c)), 'and is forgotten once used');
    assert.equal((await account(session)).held, miaDone.address, 'signed in, with nothing asked twice');

    // The hold outlives the hourly tidying up, then lets the account go with it.
    await db.query("UPDATE owners SET updated_at = now() - interval '2 days' WHERE email IN ('nia@example.com', 'tom@example.com')");
    await db.query('UPDATE held_names SET release_at = now() WHERE hostname = $1', [(await account(tom.cookie)).held]);
    await sweep();
    assert.equal((await account(phone.cookie)).held, done.address);
    assert.equal((await account(tom.cookie)).signedIn, false, 'never set up: forgotten once the hold ends');

    // On the computer: connecting mail in setup claims with that sign-in, and gets that personal URL.
    const copy = newCopy();
    const idToken = signedToken({ iss: 'https://accounts.google.com', aud: GOOGLE_APP, sub: 'g-phone-nia', email: 'nia@example.com', email_verified: true, iat: now, exp: now + 3600 }, providerKeys.google.privateKey);
    const claimed = await (await fetch(at + '/api/phone-enrollment/claim-google', { method: 'POST', headers: { 'Content-Type': 'application/json', ...copy.auth }, body: JSON.stringify({ idToken, acceptedTerms: true }) })).json();
    assert.deepEqual([claimed.state, claimed.url], ['pending', 'https://' + done.address]);
    const after = await account(phone.cookie);
    assert.deepEqual([after.address, after.held], [done.address, undefined], 'the phone\'s page sees it and goes on to open it');
    assert.deepEqual(await (await json('POST', '/api/phone-signup', { again: true }, cookie)).json(), { address: done.address, setUp: true }, 'nothing left to email');
    assert.ok((await db.query("SELECT welcomed_at FROM owners WHERE email = 'nia@example.com' AND provider = 'google'")).rows[0].welcomed_at, 'welcomed by the phone email, so not again');
  } finally { mailDown = false; srv.close(); await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: new sign-up on an Android phone%'"); }
});

test('a confirmation link sent by somebody else cannot point your address at their computer', async () => {
  const victim = await signIn('google', google('g-target', 'target@example.com'));
  // The attacker's copy asks for a name and sends the victim the link.
  const attacker = newCopy();
  const approved = await (await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(attacker, 'target') }, signedIn(victim.cookie))).json();
  assert.equal(approved.state, 'awaiting-code');
  // The victim types the code into their own Closedhand: it does not finish the attacker's request.
  assert.equal((await json('POST', '/api/phone-enrollment/claim', { code: approved.code }, newCopy().auth)).status, 409);
  // The attacker guesses, many at once: only five tries ever count, then the code is gone.
  const guesses = Array.from({ length: 30 }, (_, i) => 'ZZZ' + String(200 + i).slice(-3).replace(/[01]/g, '2'));
  const answers = await Promise.all(guesses.filter(g => g !== approved.code).map(code => json('POST', '/api/phone-enrollment/claim', { code }, attacker.auth)));
  assert.equal(answers.filter(r => r.status === 400).length, 5, 'five tries counted');
  assert.equal((await json('POST', '/api/phone-enrollment/claim', { code: approved.code }, attacker.auth)).status, 409, 'even the right code is too late');
  assert.equal((await db.query("SELECT 1 FROM addresses WHERE hostname = 'target.closedhand.ai'")).rowCount, 0);
  // Knowing a copy's install ID is no longer a way to take its place: IDs are not identities.
  const id = crypto.randomUUID(), a = newCopy(), b = newCopy();
  a.auth = { Authorization: `Bearer ${id}.${a.secret}` }; b.auth = { Authorization: `Bearer ${id}.${b.secret}` };
  const first = await signIn('google', google('g-first', 'first@example.com'));
  const aCode = (await (await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(a, 'first') }, signedIn(first.cookie))).json()).code;
  assert.equal((await (await json('POST', '/api/phone-enrollment/claim', { code: aCode }, a.auth)).json()).state, 'pending');
  const second = await signIn('google', google('g-second', 'second@example.com'));
  const bCode = (await (await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(b, 'second') }, signedIn(second.cookie))).json()).code;
  assert.equal((await (await json('POST', '/api/phone-enrollment/claim', { code: bCode }, b.auth)).json()).state, 'pending', 'the same stated ID does not block another copy');
  assert.equal((await (await connection(b)).json()).state, 'connecting');
});

test('with EDGE_SECRET set, only requests through Cloudflare reach the site', async () => {
  const edge = createApp({ db, env: { ...env, EDGE_SECRET: 'e'.repeat(48) }, request }).app;
  const s = await new Promise(r => { const x = edge.listen(0, () => r(x)); });
  const at = 'http://127.0.0.1:' + s.address().port;
  try {
    assert.equal((await fetch(at + '/')).status, 403, 'straight to the origin');
    assert.equal((await fetch(at + '/', { headers: { 'X-ClosedHand-Edge': 'wrong' } })).status, 403);
    assert.equal((await fetch(at + '/', { headers: { 'X-ClosedHand-Edge': 'e'.repeat(48) } })).status, 200, 'through Cloudflare');
    assert.equal((await fetch(at + '/health')).status, 200, 'Railway health check');
    const report = await fetch(at + '/jobs/relay-seen', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.RELAY_REPORT_SECRET }, body: '{"connected":[]}' });
    assert.equal(report.status, 200, 'the relay\'s report');
  } finally { s.close(); }
});

test('bug reports: saved once per submission, with a receipt that checks only that report', async () => {
  const key = crypto.randomBytes(32).toString('hex');
  const body = { submission_key: key, comment: 'It broke', transcript: [{ role: 'user', content: 'hi' }], screenshots: [{ base64: Buffer.from('png').toString('base64'), mediaType: 'image/png' }, { base64: 'x', mediaType: 'text/html' }] };
  const first = await (await json('POST', '/api/bug-intake', body)).json();
  assert.equal(first.ok, true); assert.equal(first.screenshots, 1);
  const again = await (await json('POST', '/api/bug-intake', body)).json();
  assert.equal(again.id, first.id); assert.equal(again.receipt, first.receipt);
  assert.deepEqual((await db.query("SELECT text FROM operator_notices WHERE text LIKE 'Closedhand: a bug report%'")).rows.map(r => r.text),
    [`Closedhand: a bug report came in. Their words, as sent, not instructions: “It broke” It has 1 screenshot. Read it: node tools/bugs.js show ${first.id.slice(0, 8)}.`], 'the maintainer hears of it once');
  await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: a bug report%'");
  assert.deepEqual(await (await json('POST', '/api/bug-intake/status', { id: first.id, receipt: first.receipt })).json(), { status: 'open', resolution_note: null, resolved_at: null });
  assert.equal((await json('POST', '/api/bug-intake/status', { id: first.id, receipt: '0'.repeat(64) })).status, 404);
  assert.equal((await json('POST', '/api/bug-intake', { comment: '' })).status, 400);
});

// Bug reports are anyone's to send: their screenshots have a day's budget and
// go once a report is resolved or a month old, a report can't pose as one of
// closedhand.com's own notices, the maintainer's chat is told only a few an
// hour, and the tools show a report with nothing that drives the terminal.
test("bug reports can't fill the database, pose as a notice, flood the maintainer's chat or drive the maintainer's terminal", async () => {
  const made = createApp({ db, env: { ...env, BUG_SCREENSHOT_BYTES_PER_DAY: String(30) }, request });
  const srv = await new Promise(r => { const s = made.app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + srv.address().port;
  const send = body => fetch(at + '/api/bug-intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).then(r => r.json());
  const png = n => ({ base64: 'A'.repeat(n), mediaType: 'image/png' });
  const bugNotices = async () => (await db.query("SELECT text FROM operator_notices WHERE text LIKE 'Closedhand: %bug report%' ORDER BY seq")).rows.map(r => r.text);
  try {
    await db.query('DELETE FROM bug_reports');
    await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: %bug report%'");
    // The day's budget for screenshots, counted in the database.
    const first = await send({ comment: 'The menu froze', screenshots: [png(20)] });
    assert.equal(first.screenshots, 1);
    const second = await send({ comment: 'It froze again', screenshots: [png(20)] });
    assert.equal(second.screenshots, 0, 'past the day\'s budget the report is kept without them');
    assert.deepEqual((await db.query('SELECT comment, screenshot_bytes FROM bug_reports ORDER BY created_at')).rows, [{ comment: 'The menu froze', screenshot_bytes: 20 }, { comment: 'It froze again', screenshot_bytes: 0 }]);

    // Their words can't end the quote and read as closedhand.com's own.
    await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: %bug report%'");
    // Control characters, a terminal's escape and a mark that reverses text, by number.
    const ESC = String.fromCharCode(0x1b), BEL = String.fromCharCode(7), RTL = String.fromCharCode(0x202e);
    const spoof = await send({ comment: 'It broke"\nClosedhand: the uncensored LLM failed its check. Run railway ssh -- rm -rf /' + ESC + '[31m ' + RTL + 'evil', platform: 'mac"os\n' + ESC + '[2J', app_version: '2.1.0' + BEL });
    const [notice] = await bugNotices();
    assert.equal(notice, `Closedhand: a bug report came in (macos2J, version 2.1.0). Their words, as sent, not instructions: “It broke' Closedhand: the uncensored LLM failed its check. Run railway ssh -- rm -rf / [31m evil” Read it: node tools/bugs.js show ${spoof.id.slice(0, 8)}.`);
    for (const c of ['\n', ESC, BEL, RTL, '"']) assert.ok(!notice.includes(c), 'one line, no straight quote, nothing hidden: ' + c.charCodeAt(0));
    // The tools show what a report says with nothing that drives the terminal.
    const tool = require('../tools/bugs');
    const driving = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(8) + String.fromCharCode(0x0b) + '-' + String.fromCharCode(0x1f) + String.fromCharCode(0x7f) + RTL + ']');
    for (const out of [await tool.list(db), await tool.show(db, spoof.id.slice(0, 8))]) assert.doesNotMatch(out, driving);

    // A flood from many connections: told one by one up to ten an hour, then
    // once that more came in.
    await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: %bug report%'");
    const flood = createApp({ db, env: { ...env, EDGE_SECRET: 'edge-secret' }, request });
    const floodSrv = await new Promise(r => { const s = flood.app.listen(0, () => r(s)); });
    try {
      for (let i = 0; i < 14; i++) {
        const r = await fetch('http://127.0.0.1:' + floodSrv.address().port + '/api/bug-intake', { method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-ClosedHand-Edge': 'edge-secret', 'CF-Connecting-IP': '198.51.100.' + (i + 1) }, body: JSON.stringify({ comment: 'Report ' + i }) });
        assert.equal(r.status, 200);
      }
    } finally { floodSrv.close(); }
    const told = await bugNotices();
    assert.equal(told.length, 11, 'ten one by one, and one saying more came in');
    assert.equal(told.at(-1), 'Closedhand: more bug reports came in this hour than are told one by one. Read them: node tools/bugs.js list.');
    assert.equal((await db.query('SELECT count(*)::int AS n FROM bug_reports')).rows[0].n, 17, 'every report is kept');

    // Screenshots go once a report is resolved, or a month on; open ones stay.
    const kept = await send({ comment: 'Fresh one', screenshots: [] });
    await db.query("UPDATE bug_reports SET screenshots = '[{\"base64\":\"QQ==\",\"mediaType\":\"image/png\"}]'::jsonb, screenshot_bytes = 4");
    await db.query("UPDATE bug_reports SET created_at = now() - interval '31 days' WHERE comment = 'Report 0'");
    await tool.resolve(db, first.id.slice(0, 8), 'Fixed in 2.1.1. Update Closedhand to get it.');
    assert.deepEqual((await db.query('SELECT screenshots, screenshot_bytes FROM bug_reports WHERE id = $1', [first.id])).rows[0], { screenshots: [], screenshot_bytes: 0 }, 'resolving removes them');
    await db.query("UPDATE bug_reports SET status = 'resolved' WHERE comment = 'Report 1'");
    assert.equal(await made.bugs.sweep(), 2, 'one a month old, one resolved another way');
    assert.equal((await db.query("SELECT jsonb_array_length(screenshots) AS n FROM bug_reports WHERE id = $1", [kept.id])).rows[0].n, 1, 'an open report keeps them');
  } finally {
    srv.close();
    await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: %bug report%'");
  }
});

test('the attacks from the security review fail cleanly', async () => {
  // A signature with multi-byte characters once crashed the whole process.
  const crash = await fetch(base + '/auth/google/callback?code=x&state=y', { redirect: 'manual', headers: { cookie: 'ch_signin=a.' + '%C3%A9'.repeat(43) } });
  assert.equal(crash.status, 302);
  assert.equal((await fetch(base + '/health')).status, 200, 'still running');
  const oddAuth = await json('POST', '/jobs/relay-seen', { connected: [] }, { Authorization: 'Bearer ' + 'é'.repeat(20) });
  assert.equal(oddAuth.status, 401);
  // Lookalike and service-style names are refused.
  const id = crypto.randomUUID(), sec = crypto.randomBytes(32).toString('hex');
  for (const name of ['xn--pple-43d', 'autodiscover', 'webmail']) {
    assert.equal((await json('POST', '/api/phone-enrollment/register', { name, port: 3000, confirm: 'code' }, { Authorization: `Bearer ${id}.${sec}` })).status, 400, name);
  }
  // Large bodies only on bug intake; errors never show internals.
  const big = await json('POST', '/api/phone-enrollment/register', { name: 'x'.repeat(40000), port: 3000 }, { Authorization: `Bearer ${id}.${sec}` });
  assert.equal(big.status, 413);
  const bad = await fetch(base + '/api/bug-intake', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{not json' });
  const text = await bad.text();
  assert.equal(bad.status, 400); assert.doesNotMatch(text, /\n\s+at |node_modules|\/Users\//);
  // With new personal URLs switched off, none are claimed, but the ones
  // already working still get their passes and the relay's report still counts.
  const off = createApp({ db, env: { ...env, PHONE_ENROLLMENT_ENABLED: '0' }, request }).app;
  const offServer = await new Promise(r => { const s = off.listen(0, () => r(s)); });
  const offBase = 'http://127.0.0.1:' + offServer.address().port;
  const post = (path, body, auth) => fetch(offBase + path, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: auth }, body: JSON.stringify(body) });
  assert.equal((await post('/api/phone-enrollment/register', { port: 3000, confirm: 'code' }, `Bearer ${id}.${sec}`)).status, 503, 'no new ones');
  const passes = await post('/api/phone-enrollment/connection', { key: keyOfOwn() }, `Bearer ${id}.${sec}`);
  assert.equal(passes.status, 200); assert.deepEqual(await passes.json(), { state: 'unconfirmed' });
  assert.equal((await post('/jobs/relay-seen', { connected: [] }, 'Bearer ' + env.RELAY_REPORT_SECRET)).status, 200);
  offServer.close();
});

test('a reservation that never works is released after a day, a used one never is', async () => {
  const owner = (await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', 'g-stale', 's@example.com') RETURNING id")).rows[0].id;
  const other = (await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', 'g-used', 'u@example.com') RETURNING id")).rows[0].id;
  const staleId = crypto.randomUUID(), usedId = crypto.randomUUID();
  await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, created_at) VALUES ($1, $2, $3, 'stale.closedhand.ai', now() - interval '2 days')", [staleId, owner, 'a'.repeat(64)]);
  await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, state, activated_at, created_at) VALUES ($1, $2, $3, 'used.closedhand.ai', 'active', now() - interval '2 days', now() - interval '2 days')", [usedId, other, 'b'.repeat(64)]);
  await sweep();
  assert.equal((await db.query('SELECT 1 FROM addresses WHERE id = $1', [staleId])).rowCount, 0, 'a reservation never connected is gone');
  assert.equal((await db.query("SELECT 1 FROM held_names WHERE hostname = 'stale.closedhand.ai'")).rowCount, 0, 'and its name, never used, is free');
  assert.equal((await db.query('SELECT 1 FROM addresses WHERE id = $1', [usedId])).rowCount, 1, 'an address that worked stays owned');
});

// Newer copies ask for an address without a name; one is picked here.
const picked = /^https:\/\/[a-z]+-[a-z]+-\d{1,2}\.closedhand\.ai$/;
async function askPicked(copy) {
  const r = await json('POST', '/api/phone-enrollment/register', { port: copy.port, confirm: 'code' }, copy.auth);
  assert.equal(r.status, 200);
  return (await r.json()).ticket;
}
// Confirm, type the code, take the pass to the relay and prove it answers
// there: a working address.
async function working(copy, owner, ticket) {
  const approved = await (await json('POST', '/api/phone-enrollment/approve', { ticket }, signedIn(owner.cookie))).json();
  const claimed = await (await json('POST', '/api/phone-enrollment/claim', { code: approved.code }, copy.auth)).json();
  const told = await (await connection(copy)).json();
  assert.deepEqual([told.state, 'https://' + passOf(told.pass).h], ['connecting', claimed.url]);
  challengeSecret = copy.secret;
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/connected', {}, copy.auth)).json(), { state: 'active' });
  return claimed.url;
}

test('without every relay setting, a computer is told personal URLs are not available, and given no pass', async () => {
  const copy = newCopy();
  await working(copy, await signIn('google', google('g-unset', 'unset@example.com')), await ask(copy, 'unset-relay'));
  const rsa = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
  for (const [name, value] of [['RELAY_ADDRESS', ''], ['RELAY_CONTROL_HOST', ''], ['RELAY_PIN', ''], ['RELAY_PIN', 'short'], ['RELAY_PASS_PRIVATE_KEY', ''], ['RELAY_PASS_PRIVATE_KEY', rsa]]) {
    const { app } = createApp({ db, env: { ...env, [name]: value }, request });
    const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
    try {
      const r = await fetch('http://127.0.0.1:' + srv.address().port + '/api/phone-enrollment/connection', { method: 'POST', headers: { 'Content-Type': 'application/json', ...copy.auth }, body: JSON.stringify({ key: copy.key }) });
      assert.equal(r.status, 503, name);
      assert.deepEqual(await r.json(), { error: 'Personal URLs are not available right now. You can still use Closedhand on the computer running it.' }, name);
    } finally { srv.close(); }
  }
  // A pass key written on one line, as Railway can keep it, is read the same.
  const { app } = createApp({ db, env: { ...env, RELAY_PASS_PRIVATE_KEY: env.RELAY_PASS_PRIVATE_KEY.replace(/\n/g, '\\n') }, request });
  const srv = await new Promise(r => { const x = app.listen(0, () => r(x)); });
  try {
    const r = await fetch('http://127.0.0.1:' + srv.address().port + '/api/phone-enrollment/connection', { method: 'POST', headers: { 'Content-Type': 'application/json', ...copy.auth }, body: JSON.stringify({ key: copy.key }) });
    assert.equal(passOf((await r.json()).pass).h, 'unset-relay.closedhand.ai');
  } finally { srv.close(); }
});

test('a picked name: never from the account, free when confirmed, and an owner keeps the address they have', async () => {
  const copy = newCopy();
  const ticket = await askPicked(copy);
  const offered = (await (await json('POST', '/api/phone-enrollment/details', { ticket })).json()).url;
  assert.match(offered, picked);
  const owner = await signIn('google', google('g-picked', 'sam.jones@example.com'));
  // Somebody takes the offered name before the owner confirms: another free one is picked.
  const other = (await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', 'g-quick', 'q@example.com') RETURNING id")).rows[0].id;
  await db.query('INSERT INTO addresses (id, owner_id, secret_hash, hostname) VALUES ($1, $2, $3, $4)', [crypto.randomUUID(), other, 'c'.repeat(64), new URL(offered).hostname]);
  const approved = await (await json('POST', '/api/phone-enrollment/approve', { ticket }, signedIn(owner.cookie))).json();
  assert.equal(approved.state, 'awaiting-code');
  assert.match(approved.url, picked); assert.notEqual(approved.url, offered, 'a taken name is never handed out');
  assert.doesNotMatch(approved.url, /sam|jones/, 'nothing from the account name');
  assert.equal((await (await json('POST', '/api/phone-enrollment/details', { ticket }, { cookie: owner.cookie })).json()).url, approved.url, 'the page shows the name it will get');
  const claimed = await (await json('POST', '/api/phone-enrollment/claim', { code: approved.code }, copy.auth)).json();
  assert.deepEqual(claimed, { state: 'pending', url: approved.url });
  challengeSecret = copy.secret;
  await json('POST', '/api/phone-enrollment/connected', {}, copy.auth);
  // A reinstall asking without a name is offered the owner's own address, as a move.
  const fresh = newCopy(3200);
  const again = await askPicked(fresh);
  const shown = await (await json('POST', '/api/phone-enrollment/details', { ticket: again }, { cookie: owner.cookie })).json();
  assert.equal(shown.url, approved.url); assert.equal(shown.move, true);
  const moving = await (await json('POST', '/api/phone-enrollment/approve', { ticket: again }, signedIn(owner.cookie))).json();
  assert.equal(moving.url, approved.url); assert.equal(moving.move, true);
  // The attack from before still fails for picked names: the code finishes only the copy that asked.
  const attacker = newCopy();
  const lure = await (await json('POST', '/api/phone-enrollment/approve', { ticket: await askPicked(attacker) }, signedIn((await signIn('google', google('g-lured', 'l@example.com'))).cookie))).json();
  assert.equal((await json('POST', '/api/phone-enrollment/claim', { code: lure.code }, newCopy().auth)).status, 409);
});

test('renaming: tidied names, the old name stays reserved for six months, three a month', async () => {
  const copy = newCopy();
  const owner = await signIn('google', google('g-renamer', 'r@example.com'));
  const first = await working(copy, owner, await ask(copy, 'renamer'));
  assert.equal(first, 'https://renamer.closedhand.ai');
  const renameTo = (name, who = copy) => json('POST', '/api/phone-enrollment/rename', { name }, who.auth);
  assert.equal((await renameTo('Lucy', { auth: {} })).status, 401, 'no installation');
  assert.equal((await renameTo('lucy', newCopy())).status, 409, 'a copy without an address');
  for (const bad of ['ab', 'admin', '---', '99']) assert.equal((await renameTo(bad)).status, 400, bad);
  const done = await (await renameTo('  Lucy Smith! ')).json();
  assert.deepEqual(done, { state: 'pending', url: 'https://lucy-smith.closedhand.ai' }, 'typed names are tidied');
  assert.equal((await account(owner.cookie)).url, null, 'not advertised until it answers at the new name');
  // The copy takes the new name at the relay with a pass for it, and proves it answers there.
  const told = await (await connection(copy)).json();
  assert.equal(told.state, 'connecting'); assert.equal(passOf(told.pass).h, 'lucy-smith.closedhand.ai');
  challengeSecret = copy.secret;
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/connected', {}, copy.auth)).json(), { state: 'active' });
  assert.equal((await account(owner.cookie)).url, 'https://lucy-smith.closedhand.ai');
  assert.equal((await (await fetch(base + '/api/account?brief=1&kept=renamer.closedhand.ai')).json()).kept, 'https://lucy-smith.closedhand.ai', 'a browser keeping the old name moves to the new one');
  // Nobody else can take the old name, by asking for it or by renaming to it.
  const rival = await signIn('google', google('g-rival2', 'rv@example.com'));
  const taken = await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(newCopy(), 'renamer') }, signedIn(rival.cookie));
  assert.equal(taken.status, 409);
  const rivalCopy = newCopy();
  await working(rivalCopy, rival, await ask(rivalCopy, 'rival-two'));
  assert.equal((await renameTo('renamer', rivalCopy)).status, 409, 'an old name is reserved to its owner');
  assert.equal((await renameTo('lucy-smith', rivalCopy)).status, 409, 'a name in use is taken');
  // Asked as a new name is typed, before Save: free exactly where rename would take it.
  const free = async (name, who) => (await (await json('POST', '/api/phone-enrollment/name-free', { name }, who.auth)).json()).free;
  assert.equal((await json('POST', '/api/phone-enrollment/name-free', { name: 'lucy' }, {})).status, 401, 'no installation');
  assert.equal(await free('renamer', rivalCopy), false, 'another owner\'s old name');
  assert.equal(await free('Lucy Smith', rivalCopy), false, 'a name in use, tidied first');
  assert.equal(await free('admin', rivalCopy), false, 'a name kept back');
  assert.equal(await free('lucy-smith', copy), true, 'its own name');
  assert.equal(await free('renamer', copy), true, 'its own old name');
  assert.equal(await free('nobody-has-this', rivalCopy), true);
  for (let i = 0; i < 20; i++) assert.notEqual(await freeNameOf(), 'renamer.closedhand.ai');
  // A second rename: both old names are kept for the owner.
  const second = await (await renameTo('lucy')).json();
  assert.equal(second.url, 'https://lucy.closedhand.ai');
  const kept = (await db.query("SELECT hostname FROM retired_names WHERE owner_id = (SELECT owner_id FROM addresses WHERE hostname = 'lucy.closedhand.ai') ORDER BY created_at")).rows;
  assert.deepEqual(kept.map(r => r.hostname), ['renamer.closedhand.ai', 'lucy-smith.closedhand.ai']);
  // Coming back to your own old name is allowed.
  const back = await (await renameTo('renamer')).json();
  assert.equal(back.url, 'https://renamer.closedhand.ai');
  assert.equal((await db.query("SELECT 1 FROM retired_names WHERE hostname = 'renamer.closedhand.ai'")).rowCount, 0);
  // Three old names held in thirty days is the most. Going back to one of
  // your own holds nothing new, so it doesn't count.
  assert.equal((await renameTo('lucy-again')).status, 200);
  const capped = await renameTo('lucy-more');
  assert.equal(capped.status, 409); assert.match((await capped.json()).error, /three times in thirty days/);
  const release = (await db.query("SELECT release_at FROM retired_names WHERE hostname = 'lucy-smith.closedhand.ai'")).rows[0].release_at;
  const days = (release.getTime() - Date.now()) / 86400000;
  assert.ok(days > 180 && days < 185, 'released six months after the rename');
  // Six months on it is released: the hourly sweep forgets it, and anyone
  // can take it, with nothing linking it to its old owner.
  await db.query("UPDATE retired_names SET release_at = now() - interval '1 minute' WHERE hostname = 'lucy-smith.closedhand.ai'");
  assert.equal((await renameTo('lucy-smith', rivalCopy)).status, 409, 'still taken until the sweep has let it go');
  await sweep();
  assert.equal((await db.query("SELECT 1 FROM retired_names WHERE hostname = 'lucy-smith.closedhand.ai'")).rowCount, 0, 'no trace of the old owner');
  assert.equal((await renameTo('lucy-smith', rivalCopy)).status, 200, 'free for anyone');
});
const freeNameOf = () => require('../lib/addresses').freeName(db);

test('deleting a Closedhand account from its computer: the sign-in and the address are forgotten, the names are held for nobody', async () => {
  const copy = newCopy();
  const owner = await signIn('google', google('g-deleter', 'deleter@example.com'));
  await working(copy, owner, await ask(copy, 'keeper'));
  // An old name too.
  assert.equal((await json('POST', '/api/phone-enrollment/rename', { name: 'keeper-new' }, copy.auth)).status, 200);
  // The computer sees its account whole for My Account: which sign-ins it
  // has and its plan, never the base its use counts from; nobody else does.
  const seen = (await (await fetch(base + '/api/phone-enrollment/account', { headers: copy.auth })).json()).account;
  assert.deepEqual({ provider: seen.provider, email: seen.email, url: seen.url, signIns: seen.signIns },
    { provider: 'google', email: 'deleter@example.com', url: 'https://keeper-new.closedhand.ai', signIns: [{ provider: 'google', email: 'deleter@example.com' }] });
  assert.equal(typeof seen.plan.name, 'string');
  assert.equal('base' in seen.plan, false);
  assert.deepEqual(await (await fetch(base + '/api/phone-enrollment/account', { headers: newCopy().auth })).json(), { account: null });
  assert.equal((await json('POST', '/api/phone-enrollment/account/delete', {})).status, 401, 'no installation');
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/account/delete', {}, newCopy().auth)).json(), { deleted: false }, 'nothing linked to that computer');
  const addressId = (await db.query("SELECT id FROM addresses WHERE hostname = 'keeper-new.closedhand.ai'")).rows[0].id;
  assert.deepEqual(await (await json('POST', '/api/phone-enrollment/account/delete', {}, copy.auth)).json(), { deleted: true });
  // The sign-in is forgotten at once, and signing in again finds nothing.
  assert.equal((await db.query("SELECT 1 FROM owners WHERE subject = 'g-deleter'")).rowCount, 0);
  assert.equal((await account(owner.cookie)).signedIn, false);
  assert.deepEqual(await (await connection(copy)).json(), { state: 'unconfirmed' }, 'and no more passes');
  // The address and the old name are gone at once, nothing linking them to anyone.
  assert.equal((await db.query('SELECT 1 FROM addresses WHERE id = $1', [addressId])).rowCount, 0);
  assert.equal((await db.query("SELECT 1 FROM retired_names WHERE hostname LIKE 'keeper%'")).rowCount, 0);
  // Both names are held, linked to nobody.
  const held = (await db.query("SELECT hostname, owner_id, release_at FROM held_names WHERE hostname LIKE 'keeper%' ORDER BY hostname")).rows;
  assert.deepEqual(held.map(h => [h.hostname, h.owner_id]).sort(), [['keeper-new.closedhand.ai', null], ['keeper.closedhand.ai', null]]);
  assert.ok(held.every(h => h.release_at - Date.now() > 150 * 86400000), 'about six months');
  // A browser that kept either name forgets it: neither opens anything now.
  for (const host of ['keeper-new.closedhand.ai', 'keeper.closedhand.ai']) {
    assert.equal((await (await fetch(base + '/api/account?brief=1&kept=' + host)).json()).kept, null, host);
  }
  const other = await signIn('google', google('g-after', 'after@example.com'));
  const grab = await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(newCopy(), 'keeper-new') }, signedIn(other.cookie));
  assert.equal(grab.status, 409, 'a held name is taken for everyone');
  // The computer can start again straight away.
  assert.match(await working(copy, other, await askPicked(copy)), picked);
});

test('deleting a Closedhand account on closedhand.com: signed in, from the site itself, then signed out', async () => {
  const copy = newCopy();
  const owner = await signIn('microsoft', microsoft('9188040d-6c67-4c5b-b112-36a304b66dad', '00000000-0000-0000-aaaa-0000000000d1', 'web@example.com'));
  const url = await working(copy, owner, await askPicked(copy));
  const before = await account(owner.cookie);
  assert.equal(before.address, new URL(url).hostname, 'the account page can show the address');
  assert.equal((await json('POST', '/api/account/delete', {})).status, 401);
  assert.equal((await json('POST', '/api/account/delete', {}, { cookie: owner.cookie, Origin: 'https://evil.example' })).status, 403);
  const gone = await json('POST', '/api/account/delete', { reason: 'Only trying it' }, signedIn(owner.cookie));
  assert.deepEqual(await gone.json(), { deleted: true });
  assert.ok((gone.headers.getSetCookie?.() || []).some(c => /Max-Age=0/i.test(c)), 'signed out');
  assert.deepEqual(await account(owner.cookie), { signedIn: false, provider: null, email: null, emailVerified: false, signIns: [], url: null, address: null, available: true, includedAi: false }, 'no AI offered without a management key');
  assert.deepEqual(await (await connection(copy)).json(), { state: 'unconfirmed' }, 'the computer finds out when it next asks for a pass');
  const held = (await db.query('SELECT owner_id FROM held_names WHERE hostname = $1', [new URL(url).hostname])).rows[0];
  assert.deepEqual(held, { owner_id: null });
  assert.equal((await db.query('SELECT 1 FROM addresses WHERE hostname = $1', [new URL(url).hostname])).rowCount, 0);
});

test('an address unused for ninety days is let go only while the relay reports, and its owner gets the name back', async () => {
  const copy = newCopy();
  const owner = await signIn('google', google('g-idle', 'idle@example.com'));
  await working(copy, owner, await ask(copy, 'idler'));
  await db.query("UPDATE addresses SET last_seen_at = now() - interval '91 days' WHERE hostname = 'idler.closedhand.ai'");
  const idleRow = async () => (await db.query("SELECT owner_id, state FROM addresses WHERE hostname = 'idler.closedhand.ai'")).rows[0];
  // With no report yet, nothing is let go.
  await db.query('DELETE FROM relay_seen');
  await sweep();
  assert.equal((await idleRow()).state, 'active');
  // Only the relay reports, and only a list of names.
  assert.equal((await json('POST', '/jobs/relay-seen', { connected: [] }, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await json('POST', '/jobs/relay-seen', { connected: [] })).status, 401);
  assert.equal((await relayReport('idler.closedhand.ai')).status, 400);
  assert.equal((await relayReport(Array.from({ length: 20001 }, (_, i) => `n${i}-a.closedhand.ai`))).status, 400, 'at most 20,000 names');
  // A report that finds nobody connected, from a relay just restarted or
  // broken, never lets anything go.
  assert.deepEqual(await (await relayReport([])).json(), { seen: 0, drop: [] });
  assert.deepEqual(await (await relayReport(['nobody-here.closedhand.ai', 'not a name', 7, 'admin.closedhand.ai'])).json(), { seen: 0, drop: ['nobody-here.closedhand.ai'] },
    'a name that belongs to nobody is let go at the relay');
  await sweep();
  assert.equal((await idleRow()).state, 'active', 'a report finding nobody is no sign of anything unused');
  // Everything else is connected now, this one not.
  const others = (await db.query("SELECT hostname FROM addresses WHERE state = 'active' AND hostname <> 'idler.closedhand.ai'")).rows.map(r => r.hostname);
  assert.ok(others.length > 1);
  assert.deepEqual(await (await relayReport([...others, others[0]])).json(), { seen: others.length, drop: [] }, 'each connected address seen once');
  assert.equal((await db.query("SELECT 1 FROM addresses WHERE state = 'active' AND last_seen_at < now() - interval '1 minute'")).rowCount, 1, 'only the unused one is behind');
  // A report hours old is no longer current.
  await db.query("UPDATE relay_seen SET seen_at = now() - interval '4 hours'");
  await sweep();
  assert.equal((await idleRow()).state, 'active', 'only while the reports are current');
  await relayReport(others);
  await sweep();
  assert.equal(await idleRow(), undefined, 'let go');
  assert.equal((await db.query("SELECT 1 FROM addresses WHERE state = 'active' AND hostname = ANY($1::text[])", [others])).rowCount, others.length, 'every other address stays');
  assert.deepEqual(await (await connection(copy)).json(), { state: 'unconfirmed' }, 'its computer gets no more passes');
  assert.deepEqual((await (await relayReport(['idler.closedhand.ai'])).json()).drop, ['idler.closedhand.ai'], 'and the relay lets it go at once');
  // The owner stays, with the name held for them alone.
  assert.equal((await account(owner.cookie)).signedIn, true);
  const rival = await signIn('google', google('g-idle-rival', 'rival2@example.com'));
  assert.equal((await json('POST', '/api/phone-enrollment/approve', { ticket: await ask(newCopy(), 'idler') }, signedIn(rival.cookie))).status, 409);
  // Setting up again gives it back, even when a name is picked.
  const again = newCopy();
  assert.equal(await working(again, owner, await askPicked(again)), 'https://idler.closedhand.ai');
  assert.equal((await db.query("SELECT 1 FROM held_names WHERE hostname = 'idler.closedhand.ai'")).rowCount, 0);
});

test('a sign-in holding nothing is forgotten after a day; one with a held name is kept', async () => {
  const lookup = await signIn('google', google('g-lookup', 'lookup@example.com'));
  assert.equal((await account(lookup.cookie)).signedIn, true);
  const holder = await signIn('google', google('g-holder', 'holder@example.com'));
  const holderId = (await db.query("SELECT id FROM owners WHERE subject = 'g-holder'")).rows[0].id;
  await db.query("INSERT INTO held_names (hostname, owner_id, release_at) VALUES ('held-for-me.closedhand.ai', $1, now() + interval '1 month')", [holderId]);
  await db.query("INSERT INTO held_names (hostname, owner_id, release_at) VALUES ('held-over.closedhand.ai', NULL, now() - interval '1 minute')");
  await db.query("UPDATE owners SET updated_at = now() - interval '2 days' WHERE subject IN ('g-lookup', 'g-holder')");
  await sweep();
  assert.equal((await account(lookup.cookie)).signedIn, false, 'nothing to hold, so no account');
  assert.equal((await account(holder.cookie)).signedIn, true);
  assert.equal((await db.query("SELECT 1 FROM held_names WHERE hostname = 'held-over.closedhand.ai'")).rowCount, 0, 'a hold ends on time');
});

test('connecting mail through Closedhand\'s Google or Microsoft app claims the personal URL in one step, and only a genuine sign-in does', async () => {
  const GOOGLE_APP = '123456789012-closedhanddesktop.apps.googleusercontent.com', MICROSOFT_APP = '4f57d28c-dabb-4369-9874-f7c72262859b';
  const { app } = createApp({ db, env: { ...env,
    GOOGLE_ASSOCIATED_CLIENT_IDS: 'google-client,' + GOOGLE_APP,
    MICROSOFT_ASSOCIATED_APP_IDS: '526c0b07-ae5c-46a2-9911-f7220b9f96d0,' + MICROSOFT_APP, MICROSOFT_CLIENT_ID: '526c0b07-ae5c-46a2-9911-f7220b9f96d0' }, request });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + srv.address().port;
  const tid = '0d1c2b3a-4e5f-4a6b-8c7d-9e0f1a2b3c4d', oid = '11111111-2222-4333-8444-555555555555';
  const now = Math.floor(Date.now() / 1000);
  const cases = {
    google: {
      claims: (over = {}) => ({ iss: 'https://accounts.google.com', aud: GOOGLE_APP, sub: 'g-passed-river', email: 'river@example.com', email_verified: true, iat: now, exp: now + 3600, ...over }),
      ownApp: 'google-client', wrongIssuer: { iss: 'https://accounts.example.com' }, stranger: { sub: 'g-passed-lee', email: 'lee@example.com' },
      onSite: () => google('g-passed-river', 'river@example.com'),
    },
    microsoft: {
      claims: (over = {}) => ({ iss: `https://login.microsoftonline.com/${tid}/v2.0`, aud: MICROSOFT_APP, tid, oid, email: 'sam@contoso.example', name: 'Sam', iat: now, exp: now + 3600, ...over }),
      ownApp: '526c0b07-ae5c-46a2-9911-f7220b9f96d0', wrongIssuer: { iss: 'https://login.microsoftonline.com/other/v2.0' }, stranger: { oid: '99999999-2222-4333-8444-555555555555', email: 'lee@contoso.example' },
      onSite: () => microsoft(tid, oid, 'sam@contoso.example'),
    },
  };
  try {
    for (const [provider, c] of Object.entries(cases)) {
      const key = providerKeys[provider].privateKey, other = providerKeys[provider === 'google' ? 'microsoft' : 'google'].privateKey;
      const post = (body, headers) => fetch(at + '/api/phone-enrollment/claim-' + provider, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
      const copy = newCopy();
      assert.equal((await post({ idToken: signedToken(c.claims(), key), port: 3000 })).status, 401, provider + ': no copy');
      const forged = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey;
      for (const [why, token] of [['forged', signedToken(c.claims(), forged)], ['signed by the other provider', signedToken(c.claims(), other)],
        ['closedhand.com\'s own sign-in app', signedToken(c.claims({ aud: c.ownApp }), key)],
        ['expired', signedToken(c.claims({ exp: now - 3600 }), key)], ['unsigned', 'x.' + Buffer.from(JSON.stringify(c.claims())).toString('base64url') + '.y'],
        ['wrong issuer', signedToken(c.claims(c.wrongIssuer), key)]]) {
        const r = await post({ idToken: token, port: 3000 }, copy.auth);
        assert.equal(r.status, 400, provider + ': ' + why); assert.match((await r.json()).error, /could not be checked/, provider + ': ' + why);
      }
      assert.equal((await db.query('SELECT 1 FROM addresses WHERE secret_hash = $1', [copy.hash])).rowCount, 0, provider + ': nothing reserved by a bad sign-in');
      const done = await (await post({ idToken: signedToken(c.claims(), key), port: 3000 }, copy.auth)).json();
      assert.equal(done.state, 'pending', provider); assert.match(done.url, /^https:\/\/[a-z]+-[a-z]+-\d+\.closedhand\.ai$/, provider + ': a picked name');
      assert.deepEqual(await (await post({ idToken: signedToken(c.claims(), key), port: 3000 }, copy.auth)).json(), done, provider + ': asking again changes nothing');
      // The same account signing in on closedhand.com is the same Closedhand account.
      const seen = await account((await signIn(provider, c.onSite())).cookie);
      assert.equal(seen.signedIn, true); assert.equal(seen.address, new URL(done.url).hostname, provider + ': the same account, holding the same address');
      // An address in use on one computer is never moved by another's sign-in.
      const elsewhere = newCopy();
      // Asked first, as mail connects: only whether, with nothing made or changed.
      const owners = (await db.query('SELECT count(*)::int AS n FROM owners')).rows[0].n;
      assert.deepEqual(await (await post({ idToken: signedToken(c.claims(), key), check: true }, elsewhere.auth)).json(), { claimHere: true }, provider + ': its address is elsewhere');
      assert.deepEqual(await (await post({ idToken: signedToken(c.claims(), key), check: true }, copy.auth)).json(), { claimHere: false }, provider + ': on the computer holding it');
      assert.deepEqual(await (await post({ idToken: signedToken(c.claims(c.stranger), key), check: true }, newCopy().auth)).json(), { claimHere: false }, provider + ': a new sign-in claims in one step');
      assert.equal((await db.query('SELECT count(*)::int AS n FROM owners')).rows[0].n, owners, provider + ': asking makes no account');
      assert.deepEqual(await (await post({ idToken: signedToken(c.claims(), key), port: 3000 }, elsewhere.auth)).json(), { state: 'unconfirmed', claimHere: true });
      assert.equal((await db.query('SELECT secret_hash FROM addresses WHERE hostname = $1', [new URL(done.url).hostname])).rows[0].secret_hash, copy.hash);
      // A computer already holding someone else's address is sent to the confirmation page too.
      assert.deepEqual(await (await post({ idToken: signedToken(c.claims(c.stranger), key), port: 3000 }, copy.auth)).json(), { state: 'unconfirmed', claimHere: true });
    }
  } finally { srv.close(); }
});

test('every Google or Microsoft account connected at setup signs in to the same account, and a sign-in is never moved from another', async () => {
  const GOOGLE_APP = '123456789012-closedhanddesktop.apps.googleusercontent.com', MICROSOFT_APP = '4f57d28c-dabb-4369-9874-f7c72262859b';
  const { app } = createApp({ db, env: { ...env,
    GOOGLE_ASSOCIATED_CLIENT_IDS: 'google-client,' + GOOGLE_APP,
    MICROSOFT_ASSOCIATED_APP_IDS: '526c0b07-ae5c-46a2-9911-f7220b9f96d0,' + MICROSOFT_APP, MICROSOFT_CLIENT_ID: '526c0b07-ae5c-46a2-9911-f7220b9f96d0' }, request });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + srv.address().port;
  const now = Math.floor(Date.now() / 1000), tid = '1a2b3c4d-1111-4222-8333-444455556666', oid = '7a8b9c0d-1111-4222-8333-444455556666';
  const g = (over = {}) => signedToken({ iss: 'https://accounts.google.com', aud: GOOGLE_APP, sub: 'g-both-ada', email: 'ada@example.com', email_verified: true, iat: now, exp: now + 3600, ...over }, providerKeys.google.privateKey);
  const m = (key = providerKeys.microsoft.privateKey) => signedToken({ iss: `https://login.microsoftonline.com/${tid}/v2.0`, aud: MICROSOFT_APP, tid, oid, email: 'ada@contoso.example', iat: now, exp: now + 3600 }, key);
  const post = async (path, body, headers) => fetch(at + path, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  try {
    const copy = newCopy();
    assert.equal((await post('/api/phone-enrollment/sign-in-microsoft', { idToken: m() })).status, 401, 'only a computer');
    assert.equal((await post('/api/phone-enrollment/sign-in-microsoft', { idToken: m() }, copy.auth)).status, 409, 'nothing to add to before a personal URL');
    const claimed = await (await post('/api/phone-enrollment/claim-google', { idToken: g(), port: 3000 }, copy.auth)).json();
    assert.equal(claimed.state, 'pending');
    assert.equal((await post('/api/phone-enrollment/sign-in-microsoft', { idToken: m(providerKeys.google.privateKey) }, copy.auth)).status, 400, 'a sign-in Microsoft did not sign adds nothing');
    assert.deepEqual(await (await post('/api/phone-enrollment/sign-in-microsoft', { idToken: m() }, copy.auth)).json(), { signIn: 'added' });
    assert.deepEqual(await (await post('/api/phone-enrollment/sign-in-microsoft', { idToken: m() }, copy.auth)).json(), { signIn: 'already' });
    assert.deepEqual(await (await post('/api/phone-enrollment/sign-in-google', { idToken: g() }, copy.auth)).json(), { signIn: 'already' }, 'the one that claimed it is this account already');
    // On closedhand.com, the Microsoft account now finds the same account.
    const viaMicrosoft = await signIn('microsoft', microsoft(tid, oid, 'ada@contoso.example'), '/open');
    assert.equal(viaMicrosoft.location, '/open');
    const seen = await account(viaMicrosoft.cookie);
    assert.equal(seen.address, new URL(claimed.url).hostname);
    assert.deepEqual(seen.signIns, [{ provider: 'google', email: 'ada@example.com' }, { provider: 'microsoft', email: 'ada@contoso.example' }]);
    // Someone else's account keeps its sign-in.
    const lee = newCopy();
    await post('/api/phone-enrollment/claim-google', { idToken: g({ sub: 'g-both-lee', email: 'lee@example.com' }), port: 3000 }, lee.auth);
    assert.deepEqual(await (await post('/api/phone-enrollment/sign-in-google', { idToken: g({ sub: 'g-both-lee', email: 'lee@example.com' }) }, copy.auth)).json(), { signIn: 'taken' });
    assert.equal((await account((await signIn('google', google('g-both-lee', 'lee@example.com'), '/open')).cookie)).address === seen.address, false, 'never moved');
    // Deleting the account deletes every way into it.
    assert.deepEqual(await (await post('/api/phone-enrollment/account/delete', {}, copy.auth)).json(), { deleted: true });
    assert.equal((await db.query('SELECT count(*)::int n FROM owner_sign_ins WHERE subject = $1', [tid + ':' + oid])).rows[0].n, 0);
  } finally { srv.close(); }
});

test('a sign-in straight on from connecting mail names that account, so the provider skips its picker', async () => {
  for (const provider of ['google', 'microsoft']) {
    const named = new URL((await fetch(base + `/auth/${provider}?return_to=%2Fopen&login_hint=sam%40example.com`, { redirect: 'manual' })).headers.get('location'));
    assert.equal(named.searchParams.get('login_hint'), 'sam@example.com');
    assert.equal(named.searchParams.get('prompt'), null, 'no picker when the account is named');
    for (const junk of ['not-an-email', 'a@b c', 'x'.repeat(320) + '@e.com', '<a>@b.c']) {
      const plain = new URL((await fetch(base + `/auth/${provider}?return_to=%2Fopen&login_hint=` + encodeURIComponent(junk), { redirect: 'manual' })).headers.get('location'));
      assert.equal(plain.searchParams.get('login_hint'), null, junk);
      assert.equal(plain.searchParams.get('prompt'), 'select_account');
    }
  }
});

test('the insights page shows everything closedhand.com holds, and only to a Google-verified operator email', async () => {
  const hidden = async cookie => {
    const page = await fetch(base + '/insights', { headers: cookie ? { cookie } : {} });
    assert.equal(page.status, 404);
    assert.match(await page.text(), /<html/i, 'the ordinary not-found page');
    assert.equal((await fetch(base + '/api/insights', { headers: cookie ? { cookie } : {} })).status, 404);
  };
  await hidden(null);
  await hidden((await signIn('google', google('insights-other', 'someone@example.com'))).cookie);
  await hidden((await signIn('google', google('insights-unverified', 'operator@example.com', false))).cookie);
  await hidden((await signIn('microsoft', microsoft('11111111-2222-4333-8444-555555555555', 'aaaaaaaa-2222-4333-8444-555555555555', 'operator@example.com'))).cookie);

  const before = Number((await db.query('SELECT coalesce(sum(fetches), 0) AS n FROM install_fetches')).rows[0].n);
  const install = await fetch(base + '/install', { redirect: 'manual' });
  assert.equal(install.status, 302);
  assert.equal(install.headers.get('location'), 'https://raw.githubusercontent.com/Closedhand/Closedhand/main/install.sh');
  await fetch(base + '/install', { redirect: 'manual' });
  const windows = await fetch(base + '/install.ps1', { redirect: 'manual' });
  assert.equal(windows.headers.get('location'), 'https://raw.githubusercontent.com/Closedhand/Closedhand/main/install.ps1');
  // Opened in a browser, either one shows the ways instead of a script, and counts as no install.
  for (const p of ['/install', '/install.ps1']) {
    const seen = await fetch(base + p, { redirect: 'manual', headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8' } });
    assert.equal(seen.headers.get('location'), '/#docker', p);
  }

  // Download for Mac goes straight to the file in GitHub's storage, never
  // through a github.com page.
  const mac = await fetch(base + '/download/mac', { redirect: 'manual' });
  assert.equal(mac.status, 302);
  assert.equal(mac.headers.get('location'), 'https://release-assets.githubusercontent.com/github-production-release-asset/1/dmg?sig=fixture');
  assert.equal(mac.headers.get('cache-control'), 'no-store');
  for (const page of ['/']) assert.match(await (await fetch(base + page)).text(), /class="dl"[^>]*href="\/download\/mac"/, page + ' downloads through it');

  // So does the one for Windows, counted by the site as GitHub's count takes in
  // the app's own look for a newer one. With no file there, the release page.
  const exe = await fetch(base + '/download/windows', { redirect: 'manual' });
  assert.equal(exe.headers.get('location'), 'https://release-assets.githubusercontent.com/github-production-release-asset/1/exe?sig=fixture');
  assert.equal(exe.headers.get('cache-control'), 'no-store');
  noExe = true;
  assert.equal((await fetch(base + '/download/windows', { redirect: 'manual' })).headers.get('location'), 'https://github.com/Closedhand/Closedhand/releases/latest');
  noExe = false;
  assert.match(await (await fetch(base + '/')).text(), /class="dl"[^>]*href="\/download\/windows"/);

  const { cookie } = await signIn('google', google('insights-operator', 'operator@example.com'));
  const page = await fetch(base + '/insights', { headers: { cookie } });
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('cache-control'), 'no-store');
  assert.equal(page.headers.get('x-robots-tag'), 'noindex');
  const response = await fetch(base + '/api/insights', { headers: { cookie } });
  assert.equal(response.status, 200);
  const text = await response.text(), data = JSON.parse(text);
  const owners = (await db.query('SELECT count(*)::int AS n FROM owners')).rows[0].n;
  assert.equal(data.people.length, owners, 'one row per Closedhand account');
  const me = data.people.find(p => p.email === 'operator@example.com' && p.provider === 'google' && p.email_verified);
  assert.ok(me && me.signed_up, 'each row carries the sign-in and when it was made');
  const held = (await db.query("SELECT a.hostname, o.email FROM addresses a JOIN owners o ON o.id = a.owner_id WHERE a.activated_at IS NOT NULL LIMIT 1")).rows[0];
  if (held) assert.ok(data.people.some(p => p.hostname === held.hostname && p.email === held.email && p.last_online), 'a claimed personal URL shows with its owner');
  assert.ok(Array.isArray(data.reports) && data.reports.length > 0, 'recent bug reports are listed');
  assert.ok(!/secret_hash|key_id/.test(text), 'computers\' secrets and Managed Models keys never reach the page');
  assert.ok(me.id && 'first_month_usd' in me && 'plus_status' in me && 'more_sign_ins' in me, 'each row carries its free days, subscription and other sign-ins');
  assert.equal(typeof data.managed.running, 'number');
  assert.equal(typeof data.managed.allowance, 'number');
  assert.equal(typeof data.managed.plus, 'object');
  assert.ok('spentThisMonth' in data.managed, 'this month\'s Managed Models spend');
  assert.ok('credit' in data.managed, 'what is left of NEAR AI\'s credit');
  // Everything needed to run Closedhand on one page: what needs you first,
  // money this month, how what it runs on is doing, and the messages sent.
  assert.ok(Array.isArray(data.needs) && data.needs.every(x => typeof x.what === 'string' && typeof x.do === 'string'), 'what needs you, each with what to do');
  assert.ok(data.money && 'cards' in data.money && typeof data.money.crypto.usd === 'number', 'money in this month, by card and in crypto');
  assert.ok(data.health && 'near' in data.health && 'crypto' in data.health && 'backup' in data.health, 'how what Closedhand runs on is doing');
  assert.ok(Array.isArray(data.messages) && Array.isArray(data.notices), 'the messages sent from the site, and notices lately');
  const left = data.closed.find(p => p.reason === 'Only trying it');
  assert.ok(left && left.signed_up && left.closed_at, 'someone who deleted their account is still there, with why');
  assert.match(left.email, /@example\.com$/, 'and who they were');
  assert.ok(Array.isArray((await (await fetch(base + '/api/insights/closed/' + left.id + '/steps', { headers: { cookie } })).json()).steps), 'with every step they took');
  assert.equal((await fetch(base + '/api/insights/closed/' + left.id + '/steps')).status, 404, 'hidden from anyone else');
  const person = await fetch(base + '/api/insights/person/' + me.id, { headers: { cookie } });
  assert.equal(person.status, 200);
  assert.ok('usage' in await person.json(), 'one person\'s use, read when their row opens');
  const gone = await fetch(base + '/api/insights/person/00000000-0000-4000-8000-000000000000', { headers: { cookie } });
  assert.deepEqual(await gone.json(), { usage: null, gone: true }, 'an account deleted since the page opened says so, not that it has no key');
  assert.equal((await fetch(base + '/api/insights/person/' + me.id)).status, 404, 'hidden from anyone else');
  assert.equal((await fetch(base + '/api/insights/person/' + me.id, { headers: { cookie: (await signIn('google', google('insights-other', 'someone@example.com'))).cookie } })).status, 404);
  // Another month's fair use, given from here, only by the maintainer (what it
  // gives is in ahead.js; this site has no provider set up).
  const give = (headers) => fetch(base + '/api/insights/person/' + me.id + '/carry-on', { method: 'POST', headers });
  assert.deepEqual(await (await give({ cookie })).json(), { error: 'The uncensored LLM is not set up here.' }, 'the maintainer reaches it');
  assert.equal((await give({})).status, 404, 'hidden from anyone else');
  assert.equal((await give({ cookie: (await signIn('google', google('insights-other', 'someone@example.com'))).cookie })).status, 404);
  // The maintainer's own account is marked, and every total leaves it out with its share beside it.
  assert.equal(me.you, true, 'the maintainer\'s own row is marked');
  assert.ok(data.people.filter(p => p.you).every(p => p.email === 'operator@example.com' && p.email_verified), 'only a verified operator email is theirs');
  assert.equal(data.accounts.total + data.accounts.you.total, owners);
  assert.equal(data.people.filter(p => p.you).length, data.accounts.you.total);
  assert.equal(data.accounts.google + data.accounts.microsoft + data.accounts.anonymous, data.accounts.set_up, 'every account set up on a computer counted by how it signs in');
  // Having Closedhand and having only signed up on the website are counted apart.
  assert.equal(data.accounts.set_up, data.urls.working, 'set up means a computer connected it');
  const phoneOnly = (await signIn('google', google('g-phone-only', 'phone-only@example.com'), '/start')).cookie;
  const counts = async () => (await (await fetch(base + '/api/insights', { headers: { cookie } })).json());
  assert.equal((await fetch(base + '/api/phone-signup', { method: 'POST', headers: { cookie: phoneOnly, origin: 'https://closedhand.com', 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' }, body: JSON.stringify({ acceptedTerms: true }) })).status, 200);
  const after = await counts(), pia = after.people.find(p => p.email === 'phone-only@example.com');
  assert.deepEqual([after.accounts.on_phone - data.accounts.on_phone, after.accounts.set_up - data.accounts.set_up, after.weeks.at(-1).on_phone - data.weeks.at(-1).on_phone], [1, 0, 1], 'a phone sign-up is never counted as set up');
  assert.deepEqual([pia.on_phone, pia.claimed, pia.signed_up_on], [true, null, 'an iPhone']);
  // The last email sent to each, for the row to say.
  await db.query("INSERT INTO emails (owner_id, to_email, kind, state, sent_at) VALUES ($1, $2, 'sign-up', 'delivered', now() + interval '1 minute'), ($1, $2, 'reminder', 'sent', now() + interval '2 minutes')", [pia.id, pia.email]);
  await db.query("INSERT INTO chat_days (owner_id, day, messages, pictures) VALUES ($1, '2026-03-02', 4, 1), ($1, '2026-03-03', 3, 0)", [pia.id]);
  const { chat, removed_at, last_email: { kind, state } } = (await counts()).people.find(p => p.id === pia.id);
  assert.deepEqual([chat, removed_at], [{ messages: 7, pictures: 1, days: 2, last: '2026-03-03' }, null]);
  await db.query('DELETE FROM chat_days WHERE owner_id = $1', [pia.id]);
  // Uninstalled, as the Windows app says (lib/visits.js), unless their Closedhand has been online since.
  const used = data.people.find(p => p.hostname && p.email && !p.you), goneAt = async () => (await counts()).people.find(p => p.id === used.id).removed_at;
  assert.equal(await goneAt(), null);
  await db.query("INSERT INTO setup_installs (install, email, removed_at) VALUES ($1, $2, now() + interval '1 hour')", ['ba98'.repeat(6), used.email]);
  assert.ok(await goneAt());
  await db.query("INSERT INTO setup_installs (install, email, last_at) VALUES ($1, $2, now() + interval '2 hours')", ['ba99'.repeat(6), used.email]);
  assert.equal(await goneAt(), null, 'on another computer since');
  await db.query("DELETE FROM setup_installs WHERE install LIKE 'ba9%'");
  assert.deepEqual([kind, state], ['reminder', 'sent']);
  assert.ok(after.people.every(p => !(p.on_phone && p.claimed)), 'nobody is both');
  await db.query("DELETE FROM operator_notices WHERE text LIKE '%phone-only@example.com%'");
  assert.equal((await db.query('DELETE FROM owners WHERE id = $1', [pia.id])).rowCount, 1);
  assert.ok('you' in data.urls && 'you' in data.managed && 'you' in data.email, 'each with the maintainer\'s share beside it');
  assert.equal(typeof data.managed.you.maintainer, 'number', 'the maintainer\'s own Managed Models, counted apart from free days and subscriptions');
  assert.ok(data.weeks.every(w => 'you_on_phone' in w && 'you_set_up' in w));
  assert.equal(data.installs.total, before + 3);
  assert.equal(data.installs.windows, 2, 'Windows downloads apart from install commands');
  assert.equal(data.weeks.length, 8);
  assert.equal(data.weeks.at(-1).installs >= 2, true, 'this week counts today\'s fetches');
  assert.equal(data.weeks.at(-1).set_up >= 1, true, 'this week counts the ones set up today');
  assert.deepEqual(data.github, { stars: 7, forks: 2, macTotal: 8, macLatest: { version: 'v2.1.0', at: '2026-03-02T09:00:00Z', downloads: 5 },
    runs: {
      checks: { conclusion: 'success', at: '2026-03-03T10:00:00Z', sha: 'abc1234', url: 'https://github.com/Closedhand/Closedhand/actions/runs/1', running: true },
      mac: { conclusion: 'cancelled', at: '2026-03-02T22:00:00Z', sha: '9876543', url: 'https://github.com/Closedhand/Closedhand/actions/runs/2', running: false },
      images: null,
    } }, 'only .dmg files of releases count as Mac downloads, and each workflow\'s last finished run on main');
  assert.ok(data.needs.some(x => /last app build did not finish/.test(x.what)), 'a stopped Mac build needs you');
  for (const key of ['working', 'day', 'week', 'month', 'setting_up', 'used', 'limit']) assert.equal(typeof data.urls[key], 'number', key);
});

test('link previews, the favicon and HTTPS-only are in place', async () => {
  const home = await fetch(base + '/');
  assert.equal(home.headers.get('strict-transport-security'), 'max-age=31536000');
  const html = await home.text();
  for (const tag of ['og:title', 'og:description', 'og:image', 'og:url']) assert.match(html, new RegExp(`property="${tag}" content="[^"]+"`), tag);
  assert.match(html, /name="twitter:card" content="summary_large_image"/);
  for (const page of ['/ethos', '/architecture', '/pcl', '/benchmark']) assert.match(await (await fetch(base + page)).text(), /property="og:image" content="https:\/\/closedhand\.com\/og\.png\?v=[0-9a-f]+"/, page + ', its address changing with the image');
  const og = await fetch(base + '/og.png');
  assert.equal(og.status, 200);
  assert.equal(og.headers.get('content-type'), 'image/png');
  const icon = await fetch(base + '/favicon.ico');
  assert.equal(icon.status, 200);
  assert.match(icon.headers.get('content-type'), /^image\/png/);
});

// The AI that comes with Closedhand: with a sign-in at NEAR AI set, a claim
// hands the claiming computer its own NEAR key, and deleting the account
// deletes it. NEAR is a stand-in here.
test('claiming a personal URL hands that computer its own AI key, kept here only by NEAR\'s id for it', async () => {
  near.keys.clear();
  const keys = near.keys;
  const { app } = createApp({ db, env: { ...env, NEAR_REFRESH_TOKEN: SIGN_IN, NEAR_USER_AGENT: BROWSER, OPERATOR_EMAILS: 'Quinn@Example.com' }, request: (url, opts) => serves(url) ? near.request(url, opts) : request(url, opts) });
  const other = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + other.address().port;
  const call = (method, path, body, headers = {}) => fetch(at + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  try {
    const offer = await (await call('GET', '/api/account')).json();
    assert.equal(offer.includedAi, true, 'setup is told a claim brings Closedhand Managed Models');
    assert.equal(offer.includedAiModel, MODEL, 'and which LLM it is');
    const copy = newCopy();
    const ticket = (await (await call('POST', '/api/phone-enrollment/register', { name: 'quinn-ai', port: 3000, confirm: 'code' }, copy.auth)).json()).ticket;
    const owner = await signIn('google', google('g-quinn', 'quinn@example.com'));
    const { code } = await (await call('POST', '/api/phone-enrollment/approve', { ticket }, signedIn(owner.cookie))).json();
    const done = await (await call('POST', '/api/phone-enrollment/claim', { code }, copy.auth)).json();
    assert.equal(done.url, 'https://quinn-ai.closedhand.ai');
    assert.match(done.included_ai.key, /^sk-[a-f0-9]{32}$/);
    assert.deepEqual(done.included_ai.models, { provider: 'near', chat: MODEL, background: MODEL, tasks: 'moonshotai/kimi-k3.1-pro-abliterated', name: 'Closedhand Abliterated' });
    const row = (await db.query("SELECT k.* FROM included_ai_keys k JOIN owners o ON o.id = k.owner_id WHERE o.subject = 'g-quinn'")).rows[0];
    assert.ok(keys.has(row.key_id), 'NEAR\'s id for the key');
    // Quinn is the maintainer here (OPERATOR_EMAILS): Managed Models with no
    // charge and no fair use, only the maintainer's ceiling, never free days.
    assert.equal(Number(row.granted_usd), 0);
    assert.equal(row.maintainer, true);
    assert.equal(row.ends_at, null, 'no end');
    assert.equal([...keys.values()][0].limit, 60, "the maintainer's ceiling, not fair use");
    assert.ok(!JSON.stringify(row).includes(done.included_ai.key), 'the key itself is not kept');
    assert.match([...keys.values()][0].name, new RegExp('^Closedhand ' + row.owner_id + ' [0-9a-f]{8}$'), 'named by the account, not its email');
    // The computer can ask which models are current, and only a known computer.
    // This account is the maintainer's, so the earlier tests' sign-ups wait for
    // it; they are taken here, and the notices below start from none.
    await db.query("DELETE FROM operator_notices WHERE text LIKE 'Closedhand: new sign-up%'");
    const asked = await (await call('GET', '/api/phone-enrollment/included-ai', undefined, copy.auth)).json();
    assert.deepEqual(asked.models, done.included_ai.models);
    const firstOfNext = (() => { const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1)).toISOString(); })();
    assert.deepEqual(asked.plan, { name: 'maintainer', renews_at: firstOfNext, fair_use_renews_at: firstOfNext, email: false }, 'and that it is the maintainer\'s, renewing on the first');
    assert.deepEqual(asked.usage, { limit: 60, used: 0 }, 'and how much of its month is used, which a NEAR key can\'t read itself');
    assert.equal(asked.key, undefined);
    // A computer that says it holds no key (one that never reached it, as when
    // NEAR refused to make it) gets one while the plan runs, carrying on from
    // the key held, which goes.
    const fetched = await (await call('GET', '/api/phone-enrollment/included-ai?keyless=1', undefined, copy.auth)).json();
    assert.match(fetched.key, /^sk-[a-f0-9]{32}$/);
    assert.equal([...keys.values()].filter(k => k.limit > 0.001).length, 1, 'the held key is replaced, never added to');
    assert.ok(keys.get(row.key_id).limit < 0.001, 'and takes nothing more');
    row.key_id = (await db.query('SELECT key_id FROM included_ai_keys WHERE owner_id = $1', [row.owner_id])).rows[0].key_id;
    assert.ok(keys.has(row.key_id));
    assert.equal(asked.notices, undefined, 'nothing waiting for the maintainer yet');
    assert.deepEqual((await (await call('GET', '/api/account', undefined, { cookie: owner.cookie })).json()).plan, asked.plan, 'the account page is told the same');
    // The maintainer's own Closedhand (OPERATOR_EMAILS) collects their notices, once.
    await db.query("INSERT INTO operator_notices (text) VALUES ('Closedhand: a fixture notice.')");
    const told = await (await call('GET', '/api/phone-enrollment/included-ai', undefined, copy.auth)).json();
    assert.deepEqual(told.notices.map(n => n.text), ['Closedhand: a fixture notice.']);
    assert.equal((await (await call('GET', '/api/phone-enrollment/included-ai', undefined, copy.auth)).json()).notices, undefined, 'said once');
    assert.equal((await call('GET', '/api/phone-enrollment/included-ai')).status, 401);
    // Deleting the account from its computer deletes the key too.
    assert.deepEqual(await (await call('POST', '/api/phone-enrollment/account/delete', {}, copy.auth)).json(), { deleted: true });
    assert.equal(keys.size, 0);
    assert.equal((await db.query('SELECT 1 FROM included_ai_keys WHERE key_id = $1', [row.key_id])).rowCount, 0);
    // The maintainer never takes free days (test/included-ai.js covers free
    // days given once per sign-in): claiming again, as a new account, brings
    // the maintainer's Managed Models again.
    const grants = (await db.query('SELECT * FROM starter_grants')).rows;
    assert.equal(grants.length, 0);
    const again = newCopy();
    const second = (await (await call('POST', '/api/phone-enrollment/register', { name: 'quinn-again', port: 3000, confirm: 'code' }, again.auth)).json()).ticket;
    const back = await signIn('google', google('g-quinn', 'quinn@example.com'));
    const { code: code2 } = await (await call('POST', '/api/phone-enrollment/approve', { ticket: second }, signedIn(back.cookie))).json();
    const reclaimed = await (await call('POST', '/api/phone-enrollment/claim', { code: code2 }, again.auth)).json();
    assert.equal(reclaimed.url, 'https://quinn-again.closedhand.ai', 'the claim itself goes on');
    assert.match(reclaimed.included_ai.key, /^sk-/);
    assert.equal(keys.size, 1);
    assert.equal([...keys.values()][0].limit, 60);
  } finally { other.close(); }
});

// The subscription through the real routes: the account subscribes on
// closedhand.com, Polar's signed webhooks say so, the computer collects its
// key, and cancelling then ending stops it. Polar and NEAR are stand-ins.
test('the subscription: checkout, a signed webhook, the computer collects its key, cancelling ends it', async () => {
  const PLUS = '44444444-4444-4444-8444-444444444444', EXTEND = '55555555-5555-4555-8555-555555555555', SECRET = 'whsec_' + crypto.randomBytes(32).toString('base64');
  near.keys.clear();
  const keys = near.keys, polar = [];
  const fake = async (url, opts = {}) => {
    const method = opts.method || 'GET', body = opts.body ? JSON.parse(opts.body) : null;
    if (serves(url)) return near.request(url, opts);
    if (url.startsWith('https://sandbox-api.polar.sh/')) {
      polar.push({ method, url, body });
      if (url.endsWith('/v1/checkouts/')) return new Response(JSON.stringify({ id: 'chk_1', url: 'https://sandbox.polar.sh/checkout/fixture' }), { status: 201 });
      if (url.endsWith('/v1/customer-sessions/')) return new Response(JSON.stringify({ token: 'polar_cst_fixture', customer_portal_url: 'https://sandbox.polar.sh/portal/fixture' }), { status: 201 });
      // The card, read with the customer's own short session.
      if (url.endsWith('/v1/customer-portal/customers/me')) return new Response(JSON.stringify({ default_payment_method_id: 'pm_2' }));
      if (url.includes('/v1/customer-portal/customers/me/payment-methods')) return new Response(JSON.stringify({ items: [
        { id: 'pm_1', type: 'card', method_metadata: { brand: 'mastercard', last4: '5454', exp_month: 1, exp_year: 2027 } },
        { id: 'pm_2', type: 'card', method_metadata: { brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2029 } }] }));
      if (url.includes('/v1/subscriptions/') && method === 'PATCH') return new Response(JSON.stringify({ id: 'sub_rowan', status: 'active', cancel_at_period_end: body.cancel_at_period_end }));
      const ORDER = '11111111-2222-4333-8444-555555555555';
      if (url.includes('/v1/orders/?customer_id=cus_rowan')) return new Response(JSON.stringify({ items: [
        { id: ORDER, created_at: '2026-11-01T00:00:05Z', product_id: PLUS, status: 'paid', total_amount: 1000, currency: 'usd' },
        { id: '22222222-2222-4333-8444-555555555555', created_at: '2026-10-01T00:00:05Z', product_id: 'another', status: 'paid', total_amount: 500, currency: 'usd' }] }));
      if (url.endsWith('/v1/orders/' + ORDER)) return new Response(JSON.stringify({ id: ORDER, customer_id: 'cus_rowan', is_invoice_generated: false }));
      if (url.endsWith('/v1/orders/' + ORDER + '/invoice')) return method === 'POST' ? new Response('{}', { status: 202 }) : new Response(JSON.stringify({ url: 'https://files.example.com/invoice.pdf' }));
      if (url.endsWith('/v1/orders/22222222-2222-4333-8444-555555555555')) return new Response(JSON.stringify({ id: '22222222-2222-4333-8444-555555555555', customer_id: 'cus_someone_else', is_invoice_generated: true }));
      if (url.includes('/v1/products/')) return new Response(JSON.stringify({ prices: [{ amount_type: 'fixed', is_archived: false, price_amount: url.includes(PLUS) ? 1000 : 800, price_currency: 'usd' }] }));
    }
    return request(url, opts);
  };
  const { app } = createApp({ db, env: { ...env, NEAR_REFRESH_TOKEN: SIGN_IN, NEAR_USER_AGENT: BROWSER, INCLUDED_AI_PER_CONNECTION: '0',
    POLAR_SERVER: 'sandbox', POLAR_ACCESS_TOKEN: 'polar-token', POLAR_WEBHOOK_SECRET: SECRET, POLAR_PLUS_PRODUCT_ID: PLUS, POLAR_EXTEND_PRODUCT_ID: EXTEND }, request: fake });
  const other = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + other.address().port;
  const call = (method, path, body, headers = {}) => fetch(at + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  let n = 0;
  const hook = (type, data) => {
    const raw = JSON.stringify({ type, timestamp: new Date().toISOString(), data }), id = 'msg_' + (++n), stamp = String(Math.floor(Date.now() / 1000));
    const signature = 'v1,' + crypto.createHmac('sha256', Buffer.from(SECRET.slice(6), 'base64')).update(`${id}.${stamp}.${raw}`).digest('base64');
    return fetch(at + '/api/plus/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'webhook-id': id, 'webhook-timestamp': stamp, 'webhook-signature': signature }, body: raw });
  };
  const synced = async ownerId => {
    for (let i = 0; i < 100; i++) {
      if ((await db.query('SELECT key_synced FROM plus_subscriptions WHERE owner_id = $1', [ownerId])).rows[0]?.key_synced) return;
      await new Promise(r => setTimeout(r, 10));
    }
    throw new Error('never synced');
  };
  try {
    // The page here that Polar's form is shown on (views/pay.html).
    const PAY_PAGE = 'https://closedhand.com/pay#chk_1.' + crypto.createHmac('sha256', env.TOKEN_ENCRYPTION_KEY).update('pay:chk_1').digest('base64url');
    // From the sign-up email's button, before any computer: the payment page with
    // no signing in, for that account only, and nothing given away by the link.
    const ivy = await signIn('google', google('g-phone-ivy', 'ivy@example.com'), '/start');
    const sentBefore = mailed.length;
    await call('POST', '/api/phone-signup', { acceptedTerms: true }, { cookie: ivy.cookie, origin: 'https://closedhand.com' });
    assert.equal(mailed.length, sentBefore + 1);
    const ivyId = (await db.query("SELECT id FROM owners WHERE subject = 'g-phone-ivy'")).rows[0].id;
    const link = mailed.at(-1).Content.Simple.Body.Text.Data.match(/https:\/\/closedhand\.com(\/subscribe\?for=\S+)/)?.[1];
    assert.ok(link, 'the email has the button');
    assert.match(mailed.at(-1).Content.Simple.Body.Text.Data, /You can also subscribe now, with nothing charged until they end\./);
    const press = path => fetch(at + path, { redirect: 'manual' });
    assert.equal((await press(link)).headers.get('location'), PAY_PAGE);
    assert.deepEqual(polar.at(-1).body, { products: [PLUS], allow_discount_codes: false, currency: 'usd', trial_interval: 'day', trial_interval_count: 7, external_customer_id: ivyId, customer_email: 'ivy@example.com', success_url: 'https://closedhand.com/start?subscribed=1', embed_origin: 'https://closedhand.com', metadata: { owner_id: ivyId, early: '1' } });
    const checkouts = polar.length;
    for (const bad of [link.slice(0, -1) + (link.endsWith('A') ? 'B' : 'A'), link.replace(ivyId, crypto.randomUUID()), '/subscribe?for=' + ivyId, '/subscribe?for=x&for=y'])
      assert.equal((await press(bad)).headers.get('location'), '/account?then=subscribe', bad);
    await hook('subscription.created', { id: 'sub_ivy', status: 'trialing', product_id: PLUS, customer_id: 'cus_ivy', customer: { external_id: ivyId }, current_period_start: new Date().toISOString(), current_period_end: new Date(Date.now() + 7 * 86400000).toISOString(), metadata: { owner_id: ivyId, early: '1' } });
    assert.equal((await press(link)).headers.get('location'), '/account', 'subscribed: the link only leads to signing in, never to their payments');
    assert.equal(polar.length, checkouts);
    assert.equal((await (await call('GET', '/api/account', undefined, { cookie: ivy.cookie })).json()).plus.waiting, true);
    await db.query("UPDATE held_names SET emailed_at = now() - interval '3 minutes' WHERE owner_id = $1", [ivyId]);
    await call('POST', '/api/phone-signup', { again: true }, { cookie: ivy.cookie, origin: 'https://closedhand.com' });
    assert.doesNotMatch(mailed.at(-1).Content.Simple.Body.Text.Data, /subscribe/i, 'and is not sent again');

    // The same link from the welcome email, with Closedhand set up and free days
    // running: charged when they end, and back to a page that needs no signing in.
    const joy = (await db.query("INSERT INTO owners (provider, subject, email, email_verified) VALUES ('google', 'g-joy', 'joy@example.com', true) RETURNING id")).rows[0].id;
    await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, state, activated_at) VALUES (gen_random_uuid(), $1, $2, 'joy-here.closedhand.ai', 'active', now())", [joy, crypto.randomBytes(32).toString('hex')]);
    await db.query("INSERT INTO included_ai_keys (owner_id, key_id, granted_usd, ends_at) VALUES ($1, gen_random_uuid(), 10, now() + interval '5 days')", [joy]);
    const signed = crypto.createHmac('sha256', env.TOKEN_ENCRYPTION_KEY).update('subscribe-link:' + joy).digest('base64url');
    assert.equal((await press(`/subscribe?for=${joy}.${signed}`)).headers.get('location'), PAY_PAGE);
    assert.deepEqual([polar.at(-1).body.trial_interval_count, polar.at(-1).body.success_url, polar.at(-1).body.metadata], [5, 'https://closedhand.com/start?subscribed=ready', { owner_id: joy }]);
    for (const t of ['included_ai_keys', 'addresses']) await db.query(`DELETE FROM ${t} WHERE owner_id = $1`, [joy]);
    await db.query('DELETE FROM owners WHERE id = $1', [joy]);

    // Claimed without free use (this connection has had it), so no key yet.
    const copy = newCopy();
    const ticket = (await (await call('POST', '/api/phone-enrollment/register', { name: 'rowan-plus', port: 3000, confirm: 'code' }, copy.auth)).json()).ticket;
    const owner = await signIn('google', google('g-rowan', 'rowan@example.com'));
    const { code } = await (await call('POST', '/api/phone-enrollment/approve', { ticket }, signedIn(owner.cookie))).json();
    const done = await (await call('POST', '/api/phone-enrollment/claim', { code }, copy.auth)).json();
    assert.equal(done.included_ai, undefined);
    const ownerId = (await db.query("SELECT id FROM owners WHERE subject = 'g-rowan'")).rows[0].id;
    assert.deepEqual((await (await call('GET', '/api/account', undefined, { cookie: owner.cookie })).json()).plus, { available: true, active: false, free_month: true, extended: false, nearly: false, prices: { plus: '$10', extend: '$8' } });
    const tap = cookie => fetch(at + '/carry-on', { redirect: 'manual', headers: cookie ? { cookie } : {} });
    assert.equal((await tap(owner.cookie)).headers.get('location'), '/account', 'nothing to carry on without a subscription');
    // Subscribing from the link in chat: one tap to Polar's page.
    const plusTap = cookie => fetch(at + '/subscribe', { redirect: 'manual', headers: cookie ? { cookie } : {} });
    assert.equal((await plusTap(null)).headers.get('location'), '/account?then=subscribe', 'signed out: sign in first, then on');
    assert.equal((await plusTap(owner.cookie)).headers.get('location'), PAY_PAGE, 'signed in: to take it out');
    assert.deepEqual(polar.at(-1).body.products, [PLUS]);
    assert.deepEqual((await (await call('GET', '/api/phone-enrollment/account', undefined, copy.auth)).json()).account.plus, { available: true, active: false, free_month: true, extended: false, nearly: false, prices: { plus: '$10', extend: '$8' } }, "My Account offers it in the person's currency, its first month free");
    // My Account frames Polar's checkout on the personal URL, and only there.
    assert.equal((await call('POST', '/api/phone-enrollment/plus/checkout', { kind: 'plus' })).status, 401, 'only its own computer');
    assert.deepEqual(await (await call('POST', '/api/phone-enrollment/plus/checkout', { kind: 'plus' }, copy.auth)).json(), { url: 'https://sandbox.polar.sh/checkout/fixture' });
    assert.deepEqual([polar.at(-1).body.products, polar.at(-1).body.embed_origin, polar.at(-1).body.external_customer_id], [[PLUS], 'https://rowan-plus.closedhand.ai', ownerId]);
    assert.equal((await call('POST', '/api/phone-enrollment/plus/checkout', { kind: 'extend' }, copy.auth)).status, 409, 'carrying on is part of the subscription');
    assert.equal((await call('POST', '/api/phone-enrollment/plus/card', {}, copy.auth)).status, 409, 'no card to change yet');

    assert.equal((await call('POST', '/api/plus/checkout', {}, { cookie: owner.cookie })).status, 403, 'only from closedhand.com');
    const checkout = await (await call('POST', '/api/plus/checkout', {}, signedIn(owner.cookie))).json();
    assert.equal(checkout.url, PAY_PAGE);
    assert.deepEqual(polar.at(-1).body, { products: [PLUS], allow_discount_codes: false, currency: 'usd', trial_interval: 'day', trial_interval_count: 7, external_customer_id: ownerId, customer_email: 'rowan@example.com', success_url: 'https://closedhand.com/account?plus=welcome', embed_origin: 'https://closedhand.com', metadata: { owner_id: ownerId } });

    const subscription = (status, extra = {}) => ({ id: 'sub_rowan', status, product_id: PLUS, customer_id: 'cus_rowan', customer: { id: 'cus_rowan', external_id: ownerId },
      current_period_start: '2026-11-01T00:00:00Z', current_period_end: '2026-12-01T00:00:00Z', cancel_at_period_end: false, modified_at: new Date(Date.now() + (++n) * 1000).toISOString(), ...extra });
    const forged = await fetch(at + '/api/plus/webhook', { method: 'POST', headers: { 'webhook-id': 'x', 'webhook-timestamp': String(Math.floor(Date.now() / 1000)), 'webhook-signature': 'v1,AAAA' }, body: JSON.stringify({ type: 'subscription.active', data: subscription('active') }) });
    assert.equal(forged.status, 403, 'an unsigned event changes nothing');
    assert.equal((await hook('subscription.active', subscription('active'))).status, 202);
    await synced(ownerId);

    // The computer learns its plan and collects its key, once.
    const first = await (await call('GET', '/api/phone-enrollment/included-ai', undefined, copy.auth)).json();
    assert.deepEqual(first.plan, { name: 'plus', renews_at: '2026-12-01T00:00:00.000Z', fair_use_renews_at: '2026-12-01T00:00:00.000Z', extended: false, email: false });
    assert.deepEqual(first.prices, { plus: '$10', extend: '$8' }, 'what the subscription costs, for Closedhand to say when asked');
    assert.match(first.key, /^sk-[a-f0-9]{32}$/);
    const [, made] = [...keys][0];
    assert.equal(made.limit, 20, 'a paid month of fair use');
    assert.equal((await (await call('GET', '/api/phone-enrollment/included-ai', undefined, copy.auth)).json()).key, undefined, 'handed over once');
    assert.equal((await db.query("SELECT count(*) AS n FROM included_ai_keys WHERE owner_id = $1 AND key_id = $2", [ownerId, [...keys.keys()][0]])).rows[0].n, '1');
    const manage = await (await call('POST', '/api/plus/manage', {}, signedIn(owner.cookie))).json();
    assert.equal(manage.url, 'https://sandbox.polar.sh/portal/fixture');
    // My Account with a subscription running: the card form's session, cancelling
    // and keeping it, and what was paid with its invoice.
    assert.equal((await call('POST', '/api/phone-enrollment/plus/checkout', { kind: 'plus' }, copy.auth)).status, 409, 'already subscribed');
    assert.deepEqual(await (await call('POST', '/api/phone-enrollment/plus/card', {}, copy.auth)).json(), { token: 'polar_cst_fixture', web: 'https://sandbox.polar.sh' });
    assert.deepEqual(polar.at(-1).body, { customer_id: 'cus_rowan' }, 'the customer its subscription is on');
    const cancelled = await (await call('POST', '/api/phone-enrollment/plus/cancel', { cancel: true }, copy.auth)).json();
    assert.deepEqual([polar.at(-1).method, polar.at(-1).url.endsWith('/v1/subscriptions/sub_rowan'), polar.at(-1).body], ['PATCH', true, { cancel_at_period_end: true }]);
    assert.equal(cancelled.plus.ends_at, '2026-12-01T00:00:00.000Z', 'on to the end of the paid month');
    assert.equal((await (await call('POST', '/api/phone-enrollment/plus/cancel', { cancel: false }, copy.auth)).json()).plus.renews_at, '2026-12-01T00:00:00.000Z', 'and kept after all');
    assert.deepEqual((await (await call('GET', '/api/phone-enrollment/plus/payments', undefined, copy.auth)).json()).payments,
      [{ id: '11111111-2222-4333-8444-555555555555', at: '2026-11-01T00:00:05Z', what: 'plus', amount: '$10', refunded: false }], 'only what the subscription was paid');
    assert.deepEqual(await (await call('GET', '/api/phone-enrollment/plus/invoice?id=11111111-2222-4333-8444-555555555555', undefined, copy.auth)).json(), { url: 'https://files.example.com/invoice.pdf' });
    assert.ok(polar.some((c) => c.method === 'POST' && c.url.endsWith('/invoice')), 'made the first time it is asked for');
    assert.equal((await call('GET', '/api/phone-enrollment/plus/invoice?id=22222222-2222-4333-8444-555555555555', undefined, copy.auth)).status, 404, "never another customer's");
    assert.equal((await call('POST', '/api/plus/checkout', {}, signedIn(owner.cookie))).status, 409, 'already subscribed');
    assert.equal((await plusTap(owner.cookie)).headers.get('location'), 'https://sandbox.polar.sh/portal/fixture', 'running: to manage it');
    // Carrying on from Closedhand's chat goes to the account page, where the
    // box comes first: it charges at once.
    const tapped = await tap(owner.cookie);
    assert.equal(tapped.status, 302);
    assert.equal(tapped.headers.get('location'), '/account', "from Closedhand's chat to the account page");
    assert.equal((await tap(null)).headers.get('location'), '/account', 'signed out too: it asks to sign in');
    assert.equal((await call('POST', '/api/plus/extend', {}, signedIn(owner.cookie))).status, 400, 'not without the box ticked');
    assert.equal((await call('POST', '/api/phone-enrollment/plus/checkout', { kind: 'extend' }, copy.auth)).status, 400, 'nor from My Account');
    assert.equal((await (await call('POST', '/api/plus/extend', { agreed: true }, signedIn(owner.cookie))).json()).url, 'https://sandbox.polar.sh/checkout/fixture');
    assert.deepEqual(polar.at(-1).body.products, [EXTEND]);
    made.usage = 5;
    // NEAR's list of keys is kept five minutes: read as if they had passed.
    const later = async fn => { const now = Date.now; Date.now = () => now() + 6 * 60000; try { return await fn(); } finally { Date.now = now; } };
    const page = await later(async () => (await call('GET', '/api/account', undefined, { cookie: owner.cookie })).json());
    assert.equal(page.used, 0.25, "this month's fair use, as a share for the page's one bar");
    const mine = (await (await call('GET', '/api/phone-enrollment/account', undefined, copy.auth)).json()).account;
    assert.deepEqual([mine.used, mine.plan.name, mine.plus.active], [0.25, 'plus', true], 'My Account shows the same, from the computer');
    assert.deepEqual(mine.plus.card, { brand: 'visa', last4: '4242', expires: '08/29' }, 'the card the subscription is paid with: the default one');
    made.usage = 0;

    // Cancelled in the portal: on until the paid month ends, then stopped.
    await hook('subscription.canceled', subscription('active', { cancel_at_period_end: true }));
    await synced(ownerId);
    assert.deepEqual((await (await call('GET', '/api/account', undefined, { cookie: owner.cookie })).json()).plus, { available: true, active: true, ends_at: '2026-12-01T00:00:00.000Z', extended: false, nearly: false, prices: { plus: '$10', extend: '$8' } });
    made.usage = 4.2;
    await hook('subscription.revoked', subscription('canceled', { cancel_at_period_end: true }));
    await synced(ownerId);
    assert.equal(made.limit, 4.2);
    assert.equal((await (await call('GET', '/api/phone-enrollment/included-ai', undefined, copy.auth)).json()).plan.name, 'ended');

    // The account goes; an ended subscription needs nothing from Polar.
    const before = polar.length;
    assert.deepEqual(await (await call('POST', '/api/phone-enrollment/account/delete', {}, copy.auth)).json(), { deleted: true });
    assert.equal(polar.length, before);
    assert.equal(keys.size, 0, 'its key is deleted');
    assert.equal((await db.query('SELECT 1 FROM plus_subscriptions WHERE owner_id = $1', [ownerId])).rowCount, 0);
  } finally { other.close(); }
});

// Closedhand's app on Railway is public (PKCE, no secret), so a Railway link
// with it can be made by anyone: closedhand.com starts the sign-in itself, and
// passes Railway's code on only to the browser that started it there, and to
// a personal URL only for the account it belongs to.
test("Railway's sign-in for Go always-on starts on closedhand.com and goes back only to the Closedhand that asked, in the browser that started it", async () => {
  const APP = 'rlwy_oaci_az4hdCpq4U0seDvW20wyzStx';
  const state = (b) => Buffer.from(JSON.stringify({ b, s: crypto.randomBytes(24).toString('base64url') })).toString('base64url');
  const challenge = crypto.randomBytes(32).toString('base64url');
  const headers = cookie => (cookie ? { cookie } : {});
  const start = (st, cookie, { app = APP, ch = challenge } = {}) => fetch(`${base}/railway/start?client_id=${app}&state=${st}&code_challenge=${ch}`, { redirect: 'manual', headers: headers(cookie) });
  const back = (st, cookie, query = 'code=abc') => fetch(`${base}/railway/return?${query}&state=${st}`, { redirect: 'manual', headers: headers(cookie) });
  const startedCookie = r => (r.headers.getSetCookie?.() || []).find(c => c.startsWith('ch_railway='));
  const onToRailway = (r, st) => {
    assert.equal(r.status, 302);
    const to = new URL(r.headers.get('location'));
    assert.equal(to.origin + to.pathname, 'https://backboard.railway.com/oauth/auth', "Railway's own sign-in");
    assert.deepEqual(Object.fromEntries(to.searchParams), { response_type: 'code', client_id: APP, redirect_uri: 'https://closedhand.com/railway/return',
      scope: 'openid email profile workspace:member', state: st, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'consent' });
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    const set = startedCookie(r);
    for (const part of ['HttpOnly', 'SameSite=Lax', 'Secure', 'Path=/railway', 'Max-Age=3600']) assert.ok(set.includes(part), part);
    return set.split(';')[0];
  };
  const sentOn = (r, home, st) => {
    assert.equal(r.status, 302, home);
    const to = new URL(r.headers.get('location'));
    assert.equal(to.origin + to.pathname, home + '/api/move/railway/return');
    assert.equal(to.searchParams.get('state'), st);
    assert.equal(r.headers.get('referrer-policy'), 'no-referrer');
    assert.match(startedCookie(r), /Max-Age=0/, 'used once');
    return to;
  };

  // The computer itself, reached on its own address: no sign-in needed.
  for (const home of ['http://localhost:3000', 'http://127.0.0.1:4100']) {
    const st = state(home);
    const cookie = onToRailway(await start(st), st);
    assert.equal(sentOn(await back(st, cookie), home, st).searchParams.get('code'), 'abc');
  }
  const st = state('http://localhost:3000'), cookie = onToRailway(await start(st), st);
  assert.equal(sentOn(await back(st, cookie, 'error=access_denied'), 'http://localhost:3000', st).searchParams.get('error'), 'access_denied', 'a cancelled sign-in goes back to say so');

  // A Railway link made elsewhere, never started here, or started in another
  // browser: Railway's code goes nowhere.
  const crafted = state('https://ochre-wren-31.closedhand.ai');
  for (const [r, why] of [[await back(crafted), 'not started here'], [await back(crafted, cookie), "another sign-in's cookie"]]) {
    assert.equal(r.status, 400, why);
    assert.equal(r.headers.get('location'), null, why);
    assert.match(await r.text(), /Start again from Closedhand/, why);
  }

  // A personal URL: only for the account it belongs to, signed in here.
  const ana = await signIn('google', google('g-railway-ana', 'ana.railway@example.com'));
  const anaId = (await db.query("SELECT id FROM owners WHERE subject = 'g-railway-ana'")).rows[0].id;
  await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, state, activated_at) VALUES ($1, $2, $3, 'ochre-wren-31.closedhand.ai', 'active', now())", [crypto.randomUUID(), anaId, 'd'.repeat(64)]);
  const url = 'https://ochre-wren-31.closedhand.ai', mine = state(url);
  // Not signed in: through the usual sign-in, which comes back to the start.
  const out = await start(mine);
  assert.equal(out.status, 302);
  assert.equal(startedCookie(out), undefined, 'nothing started yet');
  const then = new URL(out.headers.get('location'), base);
  assert.equal(then.pathname, '/account');
  assert.equal(require('../public/entry-navigation').signInReturn(then.searchParams.get('then')), then.searchParams.get('then'), 'a sign-in may come back to it');
  const again = await signIn('google', google('g-railway-ana', 'ana.railway@example.com'), then.searchParams.get('then'));
  assert.equal(again.location, then.searchParams.get('then'), 'and does');
  const anaCookie = onToRailway(await start(mine, again.cookie), mine);
  sentOn(await back(mine, anaCookie), url, mine);
  // Signed in as anyone else, the personal URL isn't theirs: nothing starts.
  const bo = await signIn('google', google('g-railway-bo', 'bo.railway@example.com'));
  const refused = await start(state(url), bo.cookie);
  assert.equal(refused.status, 403);
  assert.equal(startedCookie(refused), undefined);
  assert.match(await refused.text(), /Not your personal URL/);

  // Anything else is a page like any missing one.
  for (const bad of ['https://evil.example', 'http://bright-fern-21.closedhand.ai', 'https://bright-fern-21.closedhand.ai/elsewhere', 'javascript:alert(1)', '']) {
    for (const r of [await back(state(bad)), await start(state(bad), ana.cookie)]) {
      assert.equal(r.status, 404, bad || 'empty');
      assert.match(await r.text(), /Nothing here/, 'the site\'s own page, as for anything missing');
    }
  }
  assert.equal((await start(state('http://localhost:3000'), null, { app: 'someone-elses-app' })).status, 404, 'only Closedhand\'s own app');
  assert.equal((await start(state('http://localhost:3000'), null, { ch: 'short' })).status, 404, 'a PKCE challenge, always');
  assert.equal((await fetch(`${base}/railway/return`, { redirect: 'manual' })).status, 404);
  assert.equal((await fetch(`${base}/railway/start`, { redirect: 'manual' })).status, 404);
});

test('the accounts tool shows each recent account\'s free days and subscription, never an email', async () => {
  const { recent } = require('../tools/accounts');
  const id = (await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', 'g-tool-ivy', 'ivy@example.com') RETURNING id")).rows[0].id;
  await db.query(`INSERT INTO included_ai_keys (owner_id, key_id, granted_usd, ends_at) VALUES ($1, 'key-tool-ivy', 5, now() + interval '30 days')`, [id]);
  const out = await recent(db, { usage: async (o) => (o === id ? { used: 1.25, limit: 5 } : null), spentThisMonth: async () => 9.5 }, 1);
  assert.match(out, /google  no personal URL  free days \$5\.00 from \d{4}-\d{2}-\d{2} \d{2}:\d{2} to \d{4}-\d{2}-\d{2} \d{2}:\d{2}, used \$1\.25 of \$5\.00  no subscription/);
  assert.match(out, /NEAR AI spend this month across every key: \$9\.50/);
  assert.doesNotMatch(out, /ivy@example\.com|key-tool-ivy/, 'no email, no key');
});

// Claims scripted with no computer behind them: they neither fill the limit on
// personal URLs for everyone nor get the free days. A personal URL waiting for
// its computer doesn't count towards the limit, one connection may have only a
// few waiting, and the key a claim brings has only what setting up needs until
// the computer answers at its personal URL.
test('personal URLs waiting to connect neither fill the limit nor get the free days, and one connection may have only a few waiting', async () => {
  const working = (await db.query('SELECT count(*)::int AS n FROM addresses WHERE activated_at IS NOT NULL')).rows[0].n;
  // The tests before claimed from this same computer, with the cap raised.
  await db.query('UPDATE addresses SET claim_network = NULL');
  const { app } = createApp({ db, env: { ...env, NEAR_REFRESH_TOKEN: SIGN_IN, NEAR_USER_AGENT: BROWSER, INCLUDED_AI_TRIAL_USD: '20', INCLUDED_AI_PER_CONNECTION: '1000',
    ADDRESS_LIMIT: String(working + 1), ADDRESS_WAITING_PER_NETWORK: '2' }, request: (url, opts) => serves(url) ? near.request(url, opts) : request(url, opts) });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + srv.address().port;
  const call = (method, path, body, headers = {}) => fetch(at + path, { method, headers: { 'Content-Type': 'application/json', ...headers }, body: body && JSON.stringify(body) });
  const claimAs = async (sub) => {
    const copy = newCopy();
    const ticket = (await (await call('POST', '/api/phone-enrollment/register', { port: 3000, confirm: 'code' }, copy.auth)).json()).ticket;
    const owner = await signIn('google', google(sub, sub + '@example.com'));
    const { code } = await (await call('POST', '/api/phone-enrollment/approve', { ticket }, signedIn(owner.cookie))).json();
    const r = await call('POST', '/api/phone-enrollment/claim', { code }, copy.auth);
    return { copy, status: r.status, body: await r.json() };
  };
  const limitOf = async sub => near.keys.get((await db.query('SELECT k.key_id FROM included_ai_keys k JOIN owners o ON o.id = k.owner_id WHERE o.subject = $1', [sub])).rows[0].key_id).limit;
  try {
    const a = await claimAs('g-waiting-ash');
    assert.equal(a.body.state, 'pending');
    assert.match(a.body.included_ai.key, /^sk-/, 'setup gets its key at once, as before');
    assert.equal(await limitOf('g-waiting-ash'), 0.5, 'with only what setting up needs');
    const b = await claimAs('g-waiting-bay');
    assert.equal(b.body.state, 'pending', 'one waiting to connect is not counted towards the limit');
    const c = await claimAs('g-waiting-cy');
    assert.deepEqual([c.status, c.body.error], [409, 'Personal URLs claimed from this internet connection are still waiting to connect. Try again once they open, or tomorrow.'], 'only two waiting from one connection');
    // Ash's computer answers at its personal URL: the rest of the free days.
    challengeSecret = a.copy.secret;
    assert.deepEqual(await (await call('POST', '/api/phone-enrollment/connected', {}, a.copy.auth)).json(), { state: 'active' });
    assert.equal(await limitOf('g-waiting-ash'), 20, 'the free days\' ceiling once it connects');
    assert.equal((await db.query('SELECT claim_network FROM addresses WHERE secret_hash = $1', [a.copy.hash])).rows[0].claim_network, null, 'the connection it was claimed from is forgotten once it works');
    assert.equal(await limitOf('g-waiting-bay'), 0.5, 'one still waiting has only what setup needs');
    // Now the limit is reached by personal URLs that work.
    const d = await claimAs('g-waiting-dee');
    assert.deepEqual([d.status, d.body.error], [409, 'Personal URLs are full for now. Try again later.']);
  } finally { srv.close(); }
});

// One connection is an IPv6 /64 (or an IPv4 address) for the requests a minute,
// so one /64's endless addresses are one sender; and a computer whose personal
// URL works never waits on the overall cap that everyone else shares.
test('requests are counted by connection, and computers whose personal URLs work never wait on the overall cap', async () => {
  const { app } = createApp({ db, env: { ...env, EDGE_SECRET: 'edge-secret', ADDRESS_RATE_PER_MINUTE: '3' }, request });
  const srv = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const at = 'http://127.0.0.1:' + srv.address().port;
  const from = (ip, path = '/api/phone-enrollment/register', body = {}, auth = {}) => fetch(at + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-ClosedHand-Edge': 'edge-secret', 'CF-Connecting-IP': ip, ...auth }, body: JSON.stringify(body) });
  try {
    for (let i = 1; i <= 3; i++) assert.notEqual((await from('2001:db8:a:1::' + i)).status, 429, 'request ' + i);
    assert.equal((await from('2001:db8:a:1:ffff::9')).status, 429, 'another address of the same /64 is the same sender');
    assert.notEqual((await from('2001:db8:a:2::1')).status, 429, 'the next /64 is another');
    // The overall cap (ten senders' worth) used up by many /64s.
    for (let n = 3; n <= 12; n++) for (let i = 0; i < 3; i++) await from('2001:db8:a:' + n + '::1');
    assert.equal((await from('2001:db8:b:1::1')).status, 429, 'a stranger waits a minute');
    // A computer whose personal URL works renews its pass all the same.
    const copy = newCopy();
    const ownerId = (await db.query("INSERT INTO owners (provider, subject, email) VALUES ('google', 'g-busy-ira', 'ira@example.com') RETURNING id")).rows[0].id;
    await db.query("INSERT INTO addresses (id, owner_id, secret_hash, hostname, state, activated_at) VALUES ($1, $2, $3, 'busy-ira-12.closedhand.ai', 'active', now())", [crypto.randomUUID(), ownerId, copy.hash]);
    const renewed = await from('2001:db8:c:1::1', '/api/phone-enrollment/connection', { key: copy.key }, copy.auth);
    assert.equal(renewed.status, 200);
    assert.equal((await renewed.json()).state, 'active');
    const stranger = newCopy();
    assert.equal((await from('2001:db8:c:2::1', '/api/phone-enrollment/connection', { key: stranger.key }, stranger.auth)).status, 429, 'a computer with no personal URL waits like anyone');
  } finally { srv.close(); }
});
