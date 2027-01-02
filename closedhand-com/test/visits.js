// Each visitor's steps on the site (lib/visits.js), against a real Postgres,
// in a database of its own. Invented people and addresses only.
// Run: DATABASE_URL=postgres://... node --test closedhand-com/test/visits.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { Pool } = require('pg');
const { migrate } = require('../lib/db');
const visits = require('../lib/visits');

const NAME = 'closedhand_visits_test';
let admin, db;
before(async () => {
  admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/' + NAME;
  db = new Pool({ connectionString: url.toString() });
  await migrate(db);
  const query = db.query.bind(db);
  db.query = (...args) => { const asked = query(...args); waiting.add(asked); asked.catch(() => {}).then(() => waiting.delete(asked)); return asked; };
});
// The site answers first and writes after, so a test waits for the writing
// itself: a fixed wait fell short on a slow machine, and the late write landed
// in the next test.
const waiting = new Set();
const settled = async (ms = 60) => {
  await new Promise(r => setTimeout(r, ms));
  for (let quiet = 0; quiet < 3;) { quiet = waiting.size ? 0 : quiet + 1; await new Promise(r => setTimeout(r, 10)); }
};
after(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin?.end();
});

const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const request = (ip, ua, extra = {}) => {
  const headers = { 'user-agent': ua, 'cf-ipcountry': 'NZ', ...extra.headers };
  return { ip, method: 'GET', path: '/', query: extra.query || {}, get: h => headers[h.toLowerCase()] };
};
const owner = async email => (await db.query(`INSERT INTO owners (provider, subject, email, email_verified) VALUES ('google', $1, $1, true) RETURNING id`, [email])).rows[0].id;

test('pages, the download and a sign-up from the Mac app make one visitor, tied to the account, with nothing of the address kept', async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const browser = request('198.51.100.7', MAC_CHROME, { headers: { referer: 'https://news.example.org/item?id=4' } });
  await v.record(browser, 'page', { path: '/', source: true });
  await v.record(browser, 'download', { path: '/download/mac' });
  const id = await owner('ana.lindqvist@example.com');
  await db.query(`INSERT INTO addresses (id, owner_id, secret_hash, hostname) VALUES (gen_random_uuid(), $1, $2, 'ana.closedhand.example')`, [id, 'a'.repeat(64)]);
  // The Mac app asks from the same internet address with no browser of its own.
  await v.record(request('198.51.100.7', 'node'), 'signup', { detail: 'ana.closedhand.example', owner: id, app: true });
  const { people: [one, ...rest] } = await v.recent(14);
  assert.equal(rest.length, 0);
  assert.deepEqual(one.steps.map(s => s.kind), ['page', 'download', 'signup']);
  assert.equal(one.email, 'ana.lindqvist@example.com');
  assert.equal(one.hostname, 'ana.closedhand.example');
  assert.equal(one.source, 'news.example.org/item');
  assert.equal(one.device, 'Mac, Chrome');
  assert.equal(one.country, 'NZ');
  const kept = JSON.stringify((await db.query('SELECT * FROM visits')).rows);
  assert.ok(!kept.includes('198.51.100.7') && !kept.includes('Chrome/131'), 'neither the address nor the full browser string is kept');
});

test('the language and time zone of the browser an account came from, for its welcome', async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const browser = request('198.51.100.9', MAC_CHROME);
  for (const [detail, want] of [['Pacific/Auckland, en-NZ, 390x844 screen', { lang: 'en-NZ', zone: 'Pacific/Auckland' }], ['America/Argentina/Salta, es-AR', { lang: 'es-AR', zone: 'America/Argentina/Salta' }], ['UTC, 390x844 screen', { lang: null, zone: null }]]) {
    await db.query('TRUNCATE visits');
    const id = await owner(crypto.randomUUID() + '@example.com');
    assert.deepEqual(await v.browserOf(id), { lang: null, zone: null }, 'no visit known to be theirs');
    await v.record(browser, 'arrive', { path: '/', detail });
    await v.record(request('198.51.100.9', 'node'), 'signup', { detail: 'x', owner: id, app: true });
    assert.deepEqual(await v.browserOf(id), want);
  }
});

test('a downloader who never signs up stays one visitor with the download as their last step', async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const phone = request('203.0.113.20', SAFARI, { query: { ref: 'reddit' } });
  await v.record(phone, 'page', { path: '/pricing', source: true });
  await v.record(phone, 'arrive', { path: '/pricing', detail: 'Pacific/Auckland, en-NZ, 390x844 screen' });
  await v.record(phone, 'download', { path: '/download/mac' });
  const other = request('203.0.113.21', SAFARI);
  await v.record(other, 'page', { path: '/', source: true });
  const { people: list, automated } = await v.recent(14);
  assert.equal(list.length, 1, 'a visitor that only fetched a page is counted, not listed');
  assert.equal(automated, 1);
  const [them] = list;
  assert.equal(them.source, 'ref: reddit');
  assert.equal(them.device, 'iPhone, Safari');
  assert.equal(them.steps.at(-1).kind, 'download');
  assert.equal(them.email, null);
});

test('bots and the maintainer leave no steps', async () => {
  await db.query('TRUNCATE visits');
  const me = await owner('maintainer.visits@example.com');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64), OPERATOR_EMAILS: 'maintainer.visits@example.com' }, sessions: { owner: req => req.owner || null } });
  await v.record(request('192.0.2.1', 'Googlebot/2.1 (+http://www.google.com/bot.html)'), 'page', { path: '/' });
  await v.record(request('192.0.2.2', ''), 'page', { path: '/' });
  await v.record({ ...request('192.0.2.3', MAC_CHROME), owner: me }, 'page', { path: '/' });
  assert.equal((await db.query('SELECT count(*)::int AS n FROM visits')).rows[0].n, 0);
});

test("a page's clicks and leaving arrive through /api/visit, and anything else sent there is ignored", async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(v.middleware);
  v.register(app);
  app.get(['/', '/start'], (req, res) => res.send('home'));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const headers = { 'User-Agent': SAFARI, 'X-Forwarded-For': '203.0.113.40', 'Content-Type': 'application/json' };
  try {
    await fetch(base + '/', { headers });
    const post = body => fetch(base + '/api/visit', { method: 'POST', headers, body: JSON.stringify(body) });
    assert.equal((await post({ path: '/', kind: 'click', text: '  Download free\n for Mac ', href: '/download/mac' })).status, 204);
    await post({ path: '/', kind: 'leave', secs: 42.4, scroll: 61.2 });
    await post({ path: '/', kind: 'delete', text: 'x' });
    await post({ path: '/not-a-page', kind: 'click', text: 'x' });
    await fetch(base + '/start?sent=1', { headers });
    await settled(50);
    await fetch(base + '/start', { headers });
    await settled(200);
    const { people: [them] } = await v.recent(14);
    assert.deepEqual(them.steps.map(s => [s.kind, s.path, s.detail]), [
      ['page', '/', null],
      ['click', '/', 'Download free for Mac → /download/mac'],
      ['leave', '/', '42 s, read 61%'],
      ['page', '/start', 'from our email'],
      ['page', '/start', null],
    ]);
  } finally { server.close(); }
});

test("arriving brings the browser's place and screen, Cloudflare's city comes with each step, and only a visitor whose browser ran the page counts as a person", async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use(v.middleware);
  v.register(app);
  app.get('/', (req, res) => res.send('home'));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const person = { 'User-Agent': SAFARI, 'X-Forwarded-For': '203.0.113.50', 'Content-Type': 'application/json', 'cf-ipcity': 'Leeds', 'cf-region': 'England', 'cf-ipcountry': 'GB' };
  const program = { 'User-Agent': MAC_CHROME, 'X-Forwarded-For': '203.0.113.51' };
  try {
    await fetch(base + '/', { headers: person });
    await fetch(base + '/api/visit', { method: 'POST', headers: person, body: JSON.stringify({ path: '/', kind: 'arrive', zone: 'Europe/London', lang: 'en-GB', screen: '390x844' }) });
    await fetch(base + '/api/visit', { method: 'POST', headers: person, body: JSON.stringify({ path: '/', kind: 'arrive', zone: 'x', lang: 'y', screen: '<b>' }) });
    await fetch(base + '/', { headers: program });
    await settled(200);
    const { people, automated } = await v.recent(14);
    const [them] = people;
    assert.equal(people.length, 1);
    assert.equal(them.area, 'Leeds, England');
    assert.deepEqual(them.steps.filter(s => s.kind === 'arrive').map(s => s.detail).sort(), ['Europe/London, en-GB, 390x844 screen', 'x, y'], 'a screen that is not one is left out');
    assert.equal(automated, 1, 'a visitor that only fetched the page is counted as most likely a program');
  } finally { server.close(); }
});

test('a program is told apart when it only starts a sign-in or runs the page in a browser with no screen, and Safari asking for the desktop site on an iPhone is shown as one', async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const linkFollower = request('192.0.2.10', MAC_CHROME);
  await v.record(linkFollower, 'signin-start', { path: '/account', detail: 'google' });
  const headless = request('192.0.2.11', 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
  await v.record(headless, 'page', { path: '/open' });
  await v.record(headless, 'arrive', { path: '/open', detail: 'UTC, en-US, 800x600 screen' });
  await v.record(headless, 'leave', { path: '/open', detail: '37 s, read 100%' });
  const desktopSite = request('192.0.2.12', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15');
  await v.record(desktopSite, 'page', { path: '/' });
  await v.record(desktopSite, 'arrive', { path: '/', detail: 'Asia/Kolkata, en-US, 393x852 screen' });
  const mac = request('192.0.2.13', MAC_CHROME);
  await v.record(mac, 'arrive', { path: '/', detail: 'Asia/Tokyo, en-US, 2560x1440 screen' });
  const { people: list, automated } = await v.recent(14);
  const by = ip => list.find(x => x.id === v.visitorOf(request(ip, ip === '192.0.2.11' ? headless.get('user-agent') : ip === '192.0.2.12' ? desktopSite.get('user-agent') : MAC_CHROME)));
  assert.equal(by('192.0.2.10'), undefined, 'starting a sign-in alone is a link followed');
  assert.equal(by('192.0.2.11'), undefined, 'headless Chrome ran the page but is still a program');
  assert.equal(automated, 2);
  assert.ok(by('192.0.2.12'));
  assert.equal(by('192.0.2.12').device, 'iPhone, Safari');
  assert.equal(by('192.0.2.13').device, 'Mac, Chrome');
});

test('a page left open while the computer changed network still ends with the visitor who opened it', async () => {
  await db.query('TRUNCATE visits');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  v.register(app);
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const from = ip => ({ 'User-Agent': MAC_CHROME, 'X-Forwarded-For': ip, 'Content-Type': 'application/json' });
  const post = (ip, body) => fetch(base + '/api/visit', { method: 'POST', headers: from(ip), body: JSON.stringify(body) });
  try {
    await post('198.51.100.60', { path: '/', view: 'k3x9q2m7a1', kind: 'arrive', zone: 'America/Denver', lang: 'en-US', screen: '1512x982' });
    await settled(100);
    await post('198.51.100.61', { path: '/', view: 'k3x9q2m7a1', kind: 'leave', secs: 7800, scroll: 0 });
    await post('198.51.100.62', { path: '/', view: '<script>', kind: 'click', text: 'x' });
    await settled(200);
    const { people } = await v.recent(14);
    const opener = people.find(x => x.steps.some(s => s.kind === 'arrive'));
    assert.deepEqual(opener.steps.map(s => s.kind), ['arrive', 'leave'], 'one visitor, not two');
    assert.equal(people.length, 2, 'a view that is not one the page makes joins nobody');
  } finally { server.close(); }
});

test("a computer's setup joins the visitor who downloaded it, keeps who they are and where it stopped, whatever address it reports from", async () => {
  await db.query('TRUNCATE visits');
  await db.query('TRUNCATE setup_installs');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const browser = request('198.51.100.80', MAC_CHROME);
  await v.record(browser, 'page', { path: '/' });
  await v.record(browser, 'arrive', { path: '/', detail: 'America/Denver, en-US, 1512x982 screen' });
  await v.record(browser, 'download', { path: '/download/mac' });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  v.register(app);
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (ip, body) => fetch(base + '/api/setup-progress', { method: 'POST', headers: { 'User-Agent': 'node', 'X-Forwarded-For': ip, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const install = 'ab12'.repeat(6);
  const computer = { kind: 'Mac', model: 'Mac14,2', chip: 'Apple M2', memoryGb: 8, os: 'macOS 15.2', freeDiskGb: 41 };
  try {
    await post('198.51.100.80', { install, event: 'opened', done: ['Database'], next: 'Models', version: '1.0.9', desktop: true, computer });
    await settled(50);
    await post('198.51.100.81', { install, event: 'step', done: ['Database', 'Models', 'Password'], next: 'Email and calendar', llm: 'api.example-llm.com' });
    await settled(50);
    await post('198.51.100.82', { install, event: 'step', done: ['Database', 'Models', 'Password', 'Email and calendar'], next: 'Personal URL', name: 'Ines Okafor', email: 'ines.okafor@example.com' });
    await settled(50);
    await post('198.51.100.82', { install, event: 'problem', where: '/api/setup/claim', said: 'closedhand.com did not answer', next: 'Personal URL' });
    await post('198.51.100.82', { install: 'not-an-install', event: 'opened' });
    await settled(200);
    const { people } = await v.recent(14);
    assert.equal(people.length, 1, 'one person, from the download to the last step of setup');
    const [them] = people;
    assert.deepEqual(them.steps.filter(s => s.kind === 'setup').map(s => s.detail), [
      'Opened setup, at Models',
      'Done Models, Password, now at Email and calendar',
      'Done Email and calendar, now at Personal URL',
      'Hit a problem at Personal URL: closedhand.com did not answer',
    ]);
    assert.equal(them.setup.name, 'Ines Okafor');
    assert.equal(them.setup.email, 'ines.okafor@example.com');
    assert.equal(them.setup.next, 'Personal URL');
    assert.equal(them.setup.finished, false);
    assert.equal(them.setup.computer.model, 'Mac14,2');
    assert.equal(them.setup.llm, 'api.example-llm.com');
  } finally { server.close(); }
});

test('the Windows app says it was removed from that computer, until Closedhand is heard from there again', async () => {
  await db.query('TRUNCATE visits');
  await db.query('TRUNCATE setup_installs');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const app = express();
  app.use(express.json());
  v.register(app);
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const post = async body => { await fetch(`http://127.0.0.1:${server.address().port}/api/setup-progress`, { method: 'POST', headers: { 'User-Agent': 'Closedhand', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); await settled(60); };
  const install = 'cd34'.repeat(6), never = 'ef56'.repeat(6);
  const at = async id => (await db.query('SELECT removed_at, email, computer FROM setup_installs WHERE install = $1', [id])).rows[0];
  try {
    await post({ install, event: 'finished', done: ['Models'], email: 'rui.tanaka@example.com', desktop: true, computer: { kind: 'Windows', memoryGb: 16 } });
    await post({ install, event: 'removed' });
    const gone = await at(install);
    assert.ok(gone.removed_at);
    assert.deepEqual([gone.email, gone.computer.memoryGb], ['rui.tanaka@example.com', 16], 'and what was known of it stays');
    const [them] = (await v.recent(14)).people;
    assert.deepEqual(them.steps.map(s => s.kind), ['setup', 'removed']);
    assert.ok(them.setup.removed_at);
    await post({ install: never, event: 'removed' });
    assert.ok((await at(never)).removed_at, 'one removed before it was set up is known too');
    await post({ install, event: 'opened', done: [] });
    assert.equal((await at(install)).removed_at, null, 'put back: no longer removed');
  } finally { server.close(); }
});

// On Docker the browser and setup reached closedhand.com from different
// addresses, so one person showed as four visitors and their account said
// nothing of where they were (2026-12-29).
test("setup from another address joins the browser it sent through /carry, the sign-up joins setup, and a deleted account keeps who they were and what they did", async () => {
  await db.query('TRUNCATE visits');
  await db.query('TRUNCATE setup_installs');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const install = 'ef56'.repeat(6);
  const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
  const browser = request('198.51.100.90', WINDOWS, { headers: { 'cf-ipcity': 'Nelson' } });
  await v.record(browser, 'arrive', { path: '/', detail: 'Pacific/Auckland, en-NZ, 1920x1080 screen' });
  v.middleware({ ...browser, path: '/carry', query: { setup: install } }, {}, () => {});
  await settled();
  const app = request('203.0.113.91', 'node');
  await v.record(app, 'setup', { detail: 'Opened setup', app: true, install });
  await db.query("INSERT INTO setup_installs (install, name, email, finished) VALUES ($1, 'Tama Reweti', 'Tama.Reweti@example.com', true)", [install]);
  const id = await owner('tama.reweti@example.com');
  await db.query(`INSERT INTO addresses (id, owner_id, secret_hash, hostname) VALUES (gen_random_uuid(), $1, $2, 'tama.closedhand.example')`, [id, 'b'.repeat(64)]);
  await db.query("INSERT INTO operator_notices (text) VALUES ('new sign-up, tama.reweti@example.com (Google), took tama.closedhand.example.'), ('something else')");
  await v.record(request('203.0.113.92', 'node'), 'signup', { detail: 'tama.closedhand.example', owner: id, app: true });
  let { people } = await v.recent(14);
  assert.equal(people.length, 1, 'one person');
  assert.deepEqual(people[0].steps.map(s => s.kind), ['arrive', 'page', 'setup', 'signup']);
  assert.equal(people[0].area, 'Nelson');
  assert.equal(people[0].hostname, 'tama.closedhand.example');

  await v.remember(id, { usage: { used: 0.4, limit: 5 }, reason: '  Too slow on my computer ' });
  await v.record(request('203.0.113.93', 'node'), 'deleted', { owner: id, app: true });
  await db.query('DELETE FROM addresses WHERE owner_id = $1', [id]);
  await db.query('DELETE FROM owners WHERE id = $1', [id]);
  ({ people } = await v.recent(14));
  assert.equal(people.length, 1);
  assert.equal(people[0].steps.at(-1).kind, 'deleted', 'the last step says so');
  // Everything stays to be read, to see what went wrong.
  assert.equal(people[0].steps.find(s => s.kind === 'signup').detail, 'tama.closedhand.example');
  assert.equal((await db.query('SELECT name FROM setup_installs WHERE install = $1', [install])).rows[0].name, 'Tama Reweti');
  assert.equal((await db.query('SELECT count(*)::int AS n FROM operator_notices WHERE text LIKE $1', ['%tama.reweti%'])).rows[0].n, 1);
  const [left] = (await db.query('SELECT * FROM closed_accounts WHERE id = $1', [id])).rows;
  assert.equal(left.area, 'Nelson');
  assert.equal(left.setup.finished, true);
  assert.equal(left.reason, 'Too slow on my computer');
  assert.equal(Number(left.used_usd), 0.4);
  assert.deepEqual([left.name, left.email, left.hostname], ['Tama Reweti', 'tama.reweti@example.com', 'tama.closedhand.example']);
  assert.deepEqual((await v.stepsOf(left.visitors)).map(s => s.kind), ['arrive', 'page', 'setup', 'signup', 'deleted']);
  // An account deleted before who they were was kept is filled in from its setup and steps.
  await db.query('UPDATE closed_accounts SET name = NULL, email = NULL, hostname = NULL WHERE id = $1', [id]);
  await db.query(require('node:fs').readFileSync(require('node:path').join(__dirname, '../migrations/044_closed_accounts_who.sql'), 'utf8'));
  const [filled] = (await db.query('SELECT name, email, hostname FROM closed_accounts WHERE id = $1', [id])).rows;
  assert.deepEqual(filled, { name: 'Tama Reweti', email: 'Tama.Reweti@example.com', hostname: 'tama.closedhand.example' });
  // Setup naming something that is no setup id is ignored.
  v.middleware({ ...browser, path: '/carry', query: { setup: 'x' } }, {}, () => {});
  await settled();
  assert.equal((await db.query("SELECT count(*)::int AS n FROM visits WHERE install = 'x'")).rows[0].n, 0);
});

test("a setup that never came from the site is a person of its own", async () => {
  await db.query('TRUNCATE visits');
  await db.query('TRUNCATE setup_installs');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  await v.record(request('203.0.113.90', 'node'), 'setup', { detail: 'Opened setup', app: true, install: 'cd34'.repeat(6) });
  const { people, automated } = await v.recent(14);
  assert.equal(people.length, 1);
  assert.equal(automated, 0);
});

test("Cloudflare's place names keep their accents", () => {
  const req = { get: h => ({ 'cf-ipcity': Buffer.from('Yèbles').toString('latin1'), 'cf-region': Buffer.from('Île-de-France').toString('latin1') })[h] };
  assert.equal(visits.areaOf(req), 'Yèbles, Île-de-France');
  assert.equal(visits.utf8Of('Yèbles'), 'Yèbles', 'a name already read right is left as it is');
});

test('steps older than a year are swept', async () => {
  await db.query('TRUNCATE visits');
  await db.query(`INSERT INTO visits (visitor, kind, at) VALUES ('old', 'page', now() - interval '366 days'), ('new', 'page', now())`);
  await visits.create({ db, env: {} }).sweep();
  assert.deepEqual((await db.query('SELECT visitor FROM visits')).rows.map(r => r.visitor), ['new']);
});

test('device and source are read plainly', () => {
  assert.equal(visits.deviceOf(SAFARI), 'iPhone, Safari');
  assert.equal(visits.deviceOf('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0'), 'Windows, Edge');
  const own = new Set(['closedhand.com']);
  assert.equal(visits.sourceOf({ query: {}, get: () => 'https://closedhand.com/pricing' }, own), null);
  assert.equal(visits.sourceOf({ query: { utm_source: 'hn' }, get: () => '' }, own), 'ref: hn');
});

test('one internet connection can add only so many steps and computers in an hour, whatever it says it is', async () => {
  await db.query('TRUNCATE visits, setup_installs');
  const v = visits.create({ db, env: { TOKEN_ENCRYPTION_KEY: 'k'.repeat(64) } });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  v.register(app);
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const post = (ip, body) => fetch(`http://127.0.0.1:${server.address().port}/api/setup-progress`, { method: 'POST', headers: { 'User-Agent': 'node', 'X-Forwarded-For': ip, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const count = async () => (await db.query('SELECT count(*)::int AS n FROM setup_installs')).rows[0].n;
  const id = n => n.toString(16).padStart(24, '0');
  try {
    for (let n = 0; n < 60; n++) await post('2001:db8:1:2::' + n.toString(16), { install: id(n), event: 'opened' });
    await settled(300);
    assert.equal(await count(), 40, 'every address of a home is one connection');
    await post('198.51.100.99', { install: id(99), event: 'opened' });
    await settled(100);
    assert.equal(await count(), 41, 'and nobody else is held up');
  } finally { server.close(); }
  for (let n = 0; n < 2100; n++) v.middleware(request('198.51.100.98', SAFARI + ' v' + n), {}, () => {});
  const steps = async () => (await db.query("SELECT count(*)::int AS n FROM visits WHERE kind = 'page'")).rows[0].n;
  for (let i = 0; i < 100 && await steps() < 2000; i++) await new Promise(r => setTimeout(r, 50));
  await settled(200);
  assert.equal(await steps(), 2000);
});
