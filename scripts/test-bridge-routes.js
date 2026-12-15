// The Bridge app signs its requests with its own token, never the dashboard
// session. The dashboard gate turned every one of them away once a password
// existed, so the Bridge's Remove button failed. Exactly that route passes the
// gate now, and it refuses a missing or wrong token itself. (The Mac file
// transfers and thumbnails it also let through went with the Local computer
// panel, 2026-12-01.)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const server = read('webapp/server.js');

function handler(route) {
  const at = server.indexOf(`app.post("${route}"`);
  assert.ok(at > 0, `${route} exists`);
  return server.slice(at, at + 1400);
}

test('only the Bridge-signed POST routes pass the dashboard gate', () => {
  const set = server.match(/const SIGNED_BY_BRIDGE = new Set\(\[([^\]]*)\]\);/);
  assert.ok(set, 'the list exists');
  const routes = set[1].split(',').map((s) => s.trim().replace(/"/g, ''));
  assert.deepEqual(routes.sort(), ['/api/bridge/disconnect']);
  assert.doesNotMatch(server, /\/api\/bridge\/(file-upload|thumb-upload|thumbnail|files|search)"|\/api\/sandbox\/copy-(from|to)-local"|\/api\/sync\//, 'the routes of the Local computer panel went with it');
  assert.doesNotMatch(server, /\/api\/bridge\/sync-cache/, "the Mac reads its calendar for the server when asked; nothing pushes it any more");
  assert.match(server, /if \(await hasAdminSession\(req, res\)\) return next\(\);\n\s*if \(req\.method === "POST" && SIGNED_BY_BRIDGE\.has\(req\.path\)\) return next\(\);/);
});

// 2 Dec 2026 the relay route moved behind the sign-in gate, so a stranger could
// not send it 50 MB, and every Mac call from the bot (which has no session) got
// "Login required" for a day. The real gate and route, run on requests.
test("the bot's Mac requests pass the sign-in gate with the relay secret in a header, and nothing else does", async () => {
  const vm = require('node:vm');
  const crypto = require('node:crypto');
  let gate = null, route = null;
  const ctx = {
    crypto, Buffer, encodeURIComponent, console: { log() {} },
    process: { env: { COOKIE_SECRET: 'c-secret-123' } },
    viaTunnel: (req) => !!req.tunnel, passwordConfigured: async () => true, setupAllowed: () => false, setupCode: { enabled: false },
    hasAdminSession: async () => false, fromElsewhere: () => false, clientIp: () => '127.0.0.1', lockedOut: () => false,
    checkDashboardPassword: async () => false, signInRecord() {}, noteWrongPassword() {}, _loginFails: new Map(),
    FIRST_RUN_ELSEWHERE: '', SETUP_CODE_FIRST: '', express: { json: () => 'read the body' },
    app: { use: (fn) => { gate = fn; }, post: (p, ...h) => { if (p === '/api/bridge/request') route = h; } },
  };
  vm.createContext(ctx);
  const from = server.indexOf('const SIGNED_BY_BRIDGE');
  vm.runInContext(server.slice(from, server.indexOf('\n});\n', server.indexOf('app.use(async (req, res, next) => {', from)) + 4), ctx);
  const at = server.indexOf('app.post("/api/bridge/request"');
  vm.runInContext(server.slice(at, server.indexOf('\n});\n', at) + 4), ctx);
  const run = async (fn, req) => {
    let out = 'next';
    const res = { status(c) { out = c; return this; }, json() { return this; }, send() { return this; }, redirect() { out = 'redirect'; } };
    await fn({ method: 'POST', path: '/api/bridge/request', headers: {}, ...req }, res, () => {});
    return out;
  };
  const bot = { headers: { 'x-bridge-relay': 'c-secret-123' } };
  assert.equal(await run(gate, bot), 'next', "the bot's call passes the gate");
  assert.equal(await run(gate, { headers: { 'x-bridge-relay': 'c-secret-12X' } }), 401);
  assert.equal(await run(gate, {}), 401);
  assert.equal(await run(gate, { ...bot, tunnel: true }), 401, 'never through the personal URL');
  assert.equal(await run(gate, { ...bot, path: '/api/settings' }), 401, 'the secret opens this one route only');
  assert.equal(await run(gate, { ...bot, method: 'GET' }), 401);
  assert.equal(route[1], 'read the body', 'the body is read after the check');
  assert.equal(await run(route[0], bot), 'next');
  assert.equal(await run(route[0], { headers: { 'x-bridge-relay': 'nope' } }), 403, 'a signed-in browser without the secret is refused too');
  ctx.process.env = {};
  assert.equal(await run(gate, { headers: { 'x-bridge-relay': '' } }), 401, 'no secret set matches nothing');
});

test('that route refuses a missing or wrong token before doing anything', () => {
  const remove = handler('/api/bridge/disconnect');
  assert.match(remove, /if \(!token\) return res\.status\(401\)/);
  assert.match(remove, /if \(!bridge\) return res\.status\(403\)/);
  assert.ok(remove.indexOf('status(403)') < remove.indexOf('.delete()'), 'nothing is deleted before the token is checked');
});

test('Remove deletes only what the Bridge synced, then the pairing', () => {
  const remove = handler('/api/bridge/disconnect');
  assert.match(remove, /from\("data_cache"\)\.delete\(\)\.eq\("user_id", userId\)\.in\("source", \["mac_calendar", "bridge"\]\)/);
  assert.match(remove, /from\("user_bridges"\)\.delete\(\)\.eq\("user_id", userId\)/);
});

test('the Bridge app and README describe this version: no Closedhand servers, and the relay as it is', () => {
  for (const file of ['bridge-app/Sources/OnboardingView.swift', 'bridge-app/Sources/SettingsView.swift']) {
    const text = read(file);
    assert.doesNotMatch(text, /Closedhand's servers|end to end|Closedhand account/, file);
  }
  assert.doesNotMatch(read('README.md'), /never transits anyone's infrastructure/);
  assert.match(read('README.md'), /relay encrypted from your browser to your computer, so nobody in between can read them, the relay included/);
});
