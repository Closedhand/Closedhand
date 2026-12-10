// The dashboard as anyone who can reach it sees it: through the personal URL,
// by a link on another site, or by a page the model wrote. Each test is a way
// in that was open and is now closed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cp = require('node:child_process');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const server = read('webapp/server.js');

test('every response says not to guess file types, not to send the address on, and not to be framed by other sites', () => {
  const top = server.slice(server.indexOf('const app = express();'), server.indexOf('app.use("/novnc"'));
  assert.match(top, /app\.disable\("x-powered-by"\);/);
  assert.match(top, /"X-Content-Type-Options": "nosniff"/);
  assert.match(top, /"Referrer-Policy": "same-origin"/);
  assert.match(top, /"Content-Security-Policy": "frame-ancestors 'self' https:\/\/web\.telegram\.org"/);
  assert.match(top, /publicHttps\(req\)\) res\.set\("Strict-Transport-Security"/);
});

test('a request that fails before its route gets a plain answer, never a stack trace or the text it sent', () => {
  const handler = server.slice(server.indexOf('app.use((err, req, res, next) => {'), server.indexOf('const server = app.listen('));
  assert.ok(handler.length > 0 && handler.length < 900, 'the error handler sits just before the listener');
  assert.doesNotMatch(handler, /err\.stack|err\.message|err\.body/);
  assert.match(handler, /console\.error\("\[http\]", req\.method, req\.path, err\.type \|\| err\.name \|\| "error"\);/);
  const after = server.slice(server.indexOf('const server = app.listen('));
  assert.doesNotMatch(after, /^app\.(get|post|put|patch|delete|use)\(/m, 'no route after it, so it catches them all');
});

test('words from the address bar reach a page as text', () => {
  const delight = read('webapp/public/delight.js');
  const toast = delight.slice(delight.indexOf('toast: function (msg, type)'), delight.indexOf('// Auto-remove'));
  assert.match(toast, /text\.textContent = String\(msg\);/);
  assert.doesNotMatch(toast, /\+ msg \+/, 'the message is never joined into markup');
});

test('a piece the model wrote runs sandboxed, with no reach into the dashboard or its sign-in', () => {
  const part = server.slice(server.indexOf('app.get("/page/:id/part/:name"'), server.indexOf('app.get("/page/:id/part/:name"') + 3000);
  assert.match(part, /\? "sandbox allow-scripts /);
  assert.doesNotMatch(part, /allow-same-origin/);
  assert.doesNotMatch(part, /Cache-Control", "public/);
  assert.match(read('webapp/report-page.js'), /sandbox="allow-scripts allow-forms allow-modals allow-popups allow-downloads"/);
  assert.doesNotMatch(read('webapp/report-page.js'), /allow-same-origin/);
  // The web chat opens the page itself, which runs no script; its pieces sit in their own sandboxes.
  const chat = read('webapp/views/index.html');
  const open = chat.slice(chat.indexOf('function openPage('), chat.indexOf('function openPage(') + 1200);
  assert.match(open, /frame\.src = path;/);
  assert.doesNotMatch(open, /srcdoc|createObjectURL|innerHTML = '<iframe/);
});

test('logos from connected services cannot run as the dashboard when opened on their own', () => {
  const logos = server.slice(server.indexOf('app.get("/storage/logos/*"'), server.indexOf('app.get("/storage/logos/*"') + 900);
  assert.match(logos, /res\.set\("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'"\);/);
});

// The web server sends no file name to the Mac's shell any more: the Local
// computer panel's copies, thumbnails, listing and sync went (2026-12-01).
// File Search's folder listing is the one place a name reaches it, encoded.
test('no file name reaches the Mac shell from the web server, and File Search encodes its own', () => {
  assert.doesNotMatch(server, /macHomePath|"shell\.run"|shDecoded/, 'nothing left that builds a Mac command');
  const rag = read('webapp/rag-processor.js');
  const line = rag.match(/const lsPath = rel \? [^\n]+;/)[0];
  const lsPathFor = new Function('rel', 'Buffer', line + '\nreturn lsPath;');
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ch-home-'));
  try {
    const names = ["Mum's folder", 'a $(touch PWNED1)', 'b `touch PWNED2`', 'c"d', 'back\\slash'];
    for (const n of names) fs.mkdirSync(path.join(home, n));
    const env = { HOME: home, PATH: process.env.PATH };
    for (const n of names) {
      fs.writeFileSync(path.join(home, n, 'inside.txt'), 'x');
      const listed = cp.execSync(`ls -1p ${lsPathFor(n, Buffer)}`, { env, cwd: home, shell: '/bin/bash' }).toString().trim();
      assert.equal(listed, 'inside.txt', n);
    }
    assert.deepEqual(fs.readdirSync(home).filter((f) => f.startsWith('PWNED')), [], 'nothing in a name ran');
    assert.equal(lsPathFor('', Buffer), '"$HOME"');
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('before a password exists, only requests addressed to this computer by name reach setup', () => {
  const src = server.slice(server.indexOf('const LOCAL_NAMES = new Set('), server.indexOf('const FIRST_RUN_ELSEWHERE'));
  const make = (env) => new Function('process', src + '; return addressedLocally;')({ env });
  const addressedLocally = make({});
  const at = (host, socket = { remoteAddress: '127.0.0.1' }) => addressedLocally({ headers: { host }, socket });
  for (const h of ['localhost:3000', '127.0.0.1:3000', '[::1]:3000', 'closedhand.localhost', 'LOCALHOST:3100']) assert.equal(at(h), true, h);
  for (const h of ['evil.example', 'evil.example:3000', 'localhost.evil.example', '192.168.1.20:3000', 'name.closedhand.ai', '', 'webapp:3000']) assert.equal(at(h), false, h);
  // A name is only a claim: what counts is where the request came from.
  // Through the relay anyone can send "Host: localhost", and so can another
  // computer on the network when the dashboard listens on it.
  assert.equal(at('localhost:3000', { remoteAddress: '127.0.0.1', relayFrom: '203.0.113.9' }), false, 'through the personal URL');
  assert.equal(at('localhost:3000', { remoteAddress: '127.0.0.1', relayFrom: '' }), false, 'through the relay with no address given');
  assert.equal(at('localhost:3000', { remoteAddress: '::ffff:127.0.0.1' }), true);
  assert.equal(at('localhost:3000', { remoteAddress: '::1' }), true);
  assert.equal(at('localhost:3000', { remoteAddress: '192.168.1.20' }), false, 'another computer on the network');
  assert.equal(at('localhost:3000', { remoteAddress: '172.18.0.1' }), false, 'a private address outside a container');
  // In Closedhand's container the browser on the computer arrives through
  // Docker's port binding, from the container's own network.
  const docker = make({ CLOSEDHAND_CONTAINER: '1' });
  assert.equal(docker({ headers: { host: 'localhost:3000' }, socket: { remoteAddress: '::ffff:172.18.0.1' } }), true);
  assert.equal(docker({ headers: { host: 'localhost:3000' }, socket: { remoteAddress: '192.168.65.1' } }), true, 'Docker Desktop');
  assert.equal(docker({ headers: { host: 'localhost:3000' }, socket: { remoteAddress: '203.0.113.9' } }), false, 'never a public address');
  assert.equal(docker({ headers: { host: 'localhost:3000' }, socket: { remoteAddress: '172.18.0.1', relayFrom: 'an unknown address' } }), false, 'never the relay');
  assert.match(read('webapp/Dockerfile'), /\nENV CLOSEDHAND_CONTAINER=1\n/);
  assert.match(read('Dockerfile'), /\nENV CLOSEDHAND_CONTAINER=1\n/);
  // The only other way in before a password: the setup code (setup-code.js).
  assert.match(server, /function setupAllowed\(req\) \{\n\s*if \(setupCode\.enabled\) return setupCode\.passed\(readCookie\(req, setupCode\.COOKIE\)\);\n\s*return addressedLocally\(req\);\n\}/);
  const access = server.slice(server.indexOf('async function requireSetupAccess('), server.indexOf('app.get("/login"'));
  assert.match(access, /if \(setupAllowed\(req\)\) return true;\n\s*res\.status\(403\)/);
  const gate = server.slice(server.indexOf('const SIGNED_BY_BRIDGE = new Set('), server.indexOf('// BYOK spend: daily token rollups'));
  assert.match(gate, /if \(!\(await passwordConfigured\(\)\)\) \{\n\s*if \(setupAllowed\(req\)\) return next\(\);/);
  const codeRoutes = server.slice(server.indexOf('app.get("/setup-code"'), server.indexOf('const SIGNED_BY_BRIDGE = new Set('));
  assert.equal((codeRoutes.match(/if \(!setupCode\.enabled \|\| \(await passwordConfigured\(\)\)\)/g) || []).length, 2, 'both setup code routes close once a password exists');
});

// Every request's JSON was read, up to 50 MB, before anyone was known to be
// signed in, and a move's parts, up to 64 MB, before its token was looked at.
test('a body is small until its route knows who is sending it', () => {
  const gate = server.indexOf('// --- The gate: everything registered below needs the session');
  assert.match(server, /const OWN_BODY = new Set\(\["\/api\/bridge\/request"\]\);\nconst smallJson = express\.json\(\{ limit: "1mb" \}\);\napp\.use\(\(req, res, next\) => \(OWN_BODY\.has\(req\.path\) \? next\(\) : smallJson\(req, res, next\)\)\);/);
  assert.doesNotMatch(server, /rawBody/, 'nothing kept a second copy of every body');
  assert.doesNotMatch(server.slice(0, gate), /express\.json\(\{ limit: "(?!1mb)/, 'no larger JSON before the sign-in gate');
  const bridge = server.indexOf('app.post("/api/bridge/request", (req, res, next) => {\n  if (fromTheBot(req)) return next();');
  assert.ok(bridge > gate, "the Mac's files are read past the sign-in gate");
  assert.ok(server.indexOf('express.json({ limit: "50mb" })', bridge) > server.indexOf('fromTheBot(req)', bridge), 'and only once the relay secret is known');
  // A move's part: the token first, then the part.
  const at = server.indexOf('app.post("/api/move/part",');
  const route = server.slice(at, server.indexOf('\n});', at) + 4);
  const parsed = [];
  let handlers;
  require('node:vm').runInNewContext(route, {
    app: { post: (p, ...h) => { handlers = h; } },
    express: { raw: (o) => (req, res, next) => { parsed.push(o.limit); next(); } },
    moveToken: (req, res) => req.token === 'right' || (res.status(401), false),
    move: { receivePart: async () => {} }, moveFailed() {}, Number,
  });
  const run = async (token) => {
    const res = { code: 200, status(c) { this.code = c; return this; }, json() { return this; } };
    let i = 0;
    const next = async () => { const h = handlers[i++]; if (h) await h({ token, query: { n: '0' } }, res, next); };
    await next();
    return res.code;
  };
  return (async () => {
    assert.equal(await run('wrong'), 401);
    assert.deepEqual(parsed, [], 'nothing read for a wrong token');
    assert.equal(await run('right'), 200);
    assert.deepEqual(parsed, ['64mb']);
  })();
});

// A browser's connection through the relay that came with no address was
// taken for this computer's own: no relayFrom, so the password alone signed
// in, and a request naming localhost reached setup.
test('every connection through the relay is marked as from the internet, with or without its address', async () => {
  const Module = require('node:module');
  const { EventEmitter } = require('node:events');
  const load = Module._load;
  Module._load = function (request, parent, ...rest) {
    if (request === 'tls' && parent && /relay-client\.js$/.test(parent.filename)) {
      return { TLSSocket: class extends EventEmitter { constructor() { super(); setImmediate(() => this.emit('secure')); } } };
    }
    return load.call(this, request, parent, ...rest);
  };
  let relayClient;
  try { delete require.cache[require.resolve('../webapp/relay-client')]; relayClient = require('../webapp/relay-client'); }
  finally { Module._load = load; delete require.cache[require.resolve('../webapp/relay-client')]; }
  const handed = [];
  const take = relayClient.terminate({ server: { emit: (ev, s) => handed.push(s) }, secureContext: () => ({}) });
  for (const from of ['203.0.113.9', '', undefined]) take(new EventEmitter(), from);
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(handed.map((s) => s.relayFrom), ['203.0.113.9', 'an unknown address', 'an unknown address']);
});

test('the setup code: only the exact code, a pass that cannot be forged or outlive it, and a wait after each wrong try', async () => {
  const { createSetupCode } = require('../webapp/setup-code');
  let clock = Date.parse('2026-10-16T12:00:00Z'), waited = 0;
  const make = (code) => createSetupCode({ code, secret: 's'.repeat(64), now: () => clock, wait: async (ms) => { waited += ms; } });
  assert.equal(make(undefined).enabled, false, 'no SETUP_CODE, setup stays on localhost');
  assert.equal(make('SHORT').enabled, false, 'a guessable code is refused');
  assert.equal(createSetupCode({ code: 'K7M2Q9X4P8R3T6W5', secret: '' }).enabled, false, 'no cookie secret, no setup code');
  const sc = make('K7M2Q9X4P8R3T6W5');
  assert.equal(sc.enabled, true);
  assert.equal(await sc.check('K7M2Q9X4P8R3T6W4', true), null);
  assert.equal(waited, 1000, 'a wrong code waits a second');
  assert.equal(await sc.check(undefined, true), null);
  const cookie = await sc.check(' K7M2Q9X4P8R3T6W5 ', true);
  assert.match(cookie, /^ch_setup_pass=\d+\.[\w-]+; Path=\/; HttpOnly; SameSite=Strict; Max-Age=7200; Secure$/);
  const pass = cookie.split(';')[0].split('=')[1];
  assert.equal(sc.passed(pass), true);
  const [exp, sig] = pass.split('.');
  assert.equal(sc.passed(`${Number(exp) + 3600}.${sig}`), false, 'a longer pass cannot be made from a real one');
  assert.equal(sc.passed(`${exp}.${sig.slice(0, -2)}AA`), false);
  assert.equal(make('Z7M2Q9X4P8R3T6W5').passed(pass), false, 'a new code ends old passes');
  clock += 7201 * 1000;
  assert.equal(sc.passed(pass), false, 'a pass lasts two hours');
});

test('replacing the dashboard password takes the current one, under the same lockout', () => {
  const route = server.slice(server.indexOf('app.post("/api/setup/password"'), server.indexOf('app.get("/api/setup/qr"'));
  assert.ok(route.indexOf('checkDashboardPassword(String((req.body || {}).current') < route.indexOf('DASHBOARD_PASSWORD_HASH: hashPassword(pw)'));
  assert.match(route, /if \(lockedOut\(ip, req\)\) return res\.status\(429\)/);
  assert.match(route, /noteWrongPassword\(ip, req\);/);
});

test('the Bridge relay needs a real secret, compared in constant time', () => {
  const check = server.slice(server.indexOf('function fromTheBot(req) {'), server.indexOf('app.use(async (req, res, next) => {', server.indexOf('function fromTheBot(req) {')));
  assert.match(check, /if \(!given\.length \|\| viaTunnel\(req\)\) return false;/, 'an empty header never matches an unset secret, and never through the personal URL');
  assert.match(check, /crypto\.timingSafeEqual/);
  assert.doesNotMatch(server, /secret: process\.env\.BRIDGE_RELAY_SECRET|const \{ userId, action, params, secret \}/, 'the secret is never in the body');
});

test('a link opened through Telegram cannot end the page script and run its own', () => {
  const src = server.slice(server.indexOf('function telegramTarget(to) {'), server.indexOf('app.get("/tg/open"'));
  const { telegramTarget, scriptJson } = new Function(src + '; return { telegramTarget, scriptJson };')();
  assert.equal(telegramTarget('/dashboard?</script><script>alert(1)</script>'), '/');
  assert.equal(telegramTarget('/dashboard#"onload=x'), '/');
  assert.equal(telegramTarget('/dashboard#agents'), '/dashboard#agents');
  assert.equal(telegramTarget('/dashboard?tab=pages#recent'), '/dashboard?tab=pages#recent');
  assert.equal(telegramTarget('/page/0b8f2c1e-6d1a-4c55-9a3e-2f1d4b7c9e10'), '/page/0b8f2c1e-6d1a-4c55-9a3e-2f1d4b7c9e10');
  const written = scriptJson('</script><script>alert(1)</script>\u2028&');
  assert.doesNotMatch(written, /<|>|&|\u2028/);
  assert.equal(JSON.parse(written), '</script><script>alert(1)</script>\u2028&');
  const route = server.slice(server.indexOf('app.get("/tg/open"'), server.indexOf('app.post("/api/telegram/session"'));
  assert.match(route, /var to = \$\{scriptJson\(to\)\};/);
  assert.doesNotMatch(server, /= \$\{JSON\.stringify\(/, 'a value in a page script goes through scriptJson');
});

test('a search reaches the Google command-line tool as data, never through a shell', async () => {
  const gws = read('lib/services/gws.js');
  assert.doesNotMatch(gws, /\bexecSync\b|\bexec\(/);
  assert.match(gws, /execFileSync\(gwsBin, args, \{/);
  for (const f of ['lib/services/data-access.js', 'lib/tools/handlers.js']) {
    const calls = read(f).match(/gwsCommand\(\s*[^\s]/g) || [];
    assert.ok(calls.length > 0, f);
    for (const c of calls) assert.match(c, /gwsCommand\(\s*\[$/, `${f}: ${c} passes a list`);
  }
  const { gwsCommand } = require('../lib/services/gws');
  await assert.rejects(gwsCommand("gmail users messages list --params '{}'"), /list of strings/);
  assert.match(gws, /throw new Error\(`gws \$\{args\.slice\(0, 3\)\.join\(" "\)\} failed/, 'a failure names the command, never the search');
});

test('a failure inside this computer reaches the browser as a plain sentence, never a 502 or the system text', () => {
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'webapp')).filter((n) => n.endsWith('.js'))) {
    assert.doesNotMatch(read('webapp/' + f), /status\((502|504)\)/, `webapp/${f}: Cloudflare swaps a 502 or 504 for its own page and drops the headers`);
  }
  assert.doesNotMatch(server, /res\.status\(500\)\.json\(\{ error: found\.error \}\)/, 'File Search failures are logged, not sent');
  const src = server.slice(server.indexOf('const SYSTEM_ERROR ='), server.indexOf('app.use("/novnc"'));
  const app = { mw: [], use(p, f) { this.mw.push(f); } };
  new Function('app', src)(app);
  const run = (path, query, status, body) => {
    let sent = null, code = status;
    const res = { get statusCode() { return code; }, status(c) { code = c; return this; }, json(b) { sent = b; return this; } };
    const saved = console.error; console.error = () => {};
    try { app.mw[0]({ method: 'GET', path, query }, res, () => {}); res.json(body); } finally { console.error = saved; }
    return { code, sent };
  };
  const sandbox = run('/sandbox/search', {}, 500, { error: 'getaddrinfo ENOTFOUND sandbox.railway.internal' });
  assert.equal(sandbox.code, 503);
  assert.equal(sandbox.sent.error, "Closedhand's sandbox computer isn't running.");
  const other = run('/llm/models', {}, 500, { error: 'connect ECONNREFUSED 10.0.0.5:443' });
  assert.equal(other.code, 503);
  assert.doesNotMatch(other.sent.error, /ECONNREFUSED|10\.0\.0\.5/);
  const own = run('/phone', {}, 500, { error: 'Your personal URL could not be verified.' });
  assert.deepEqual(own, { code: 500, sent: { error: 'Your personal URL could not be verified.' } });
  const fine = run('/status', {}, 200, { ok: true });
  assert.deepEqual(fine, { code: 200, sent: { ok: true } });
});

test("secrets are compared in constant time, and records are read by owner as well as id", () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const gateway = r("lib/gateway.js");
  assert.match(gateway, /if \(!token \|\| !sameSecret\(token, STATIC_SANDBOX_TOKEN\)\)/);
  assert.match(r("sandbox-image/agent/server.js"), /if \(!token \|\| !sameSecret\(token, SANDBOX_TOKEN\)\)/);
  const web = r("webapp/server.js");
  assert.match(web, /process\.env\.BRIDGE_TOKEN && crypto\.timingSafeEqual\(/);
  assert.doesNotMatch(web, /msg\.token === process\.env\.BRIDGE_TOKEN/);
  assert.match(gateway, /if \(!data \|\| !sameSecret\(data\.sandbox_token, token\)\)/);
  assert.match(r("lib/bridge-server.js"), /if \(\/\^\[ABCDEFGHJKLMNPQRSTUVWXYZ23456789\]\{6\}\$\/\.test\(code\) && !pendingPairs\.has\(code\) && pendingPairs\.size < 50\)/, "the bot's pairing listener keeps the same rules");
  assert.match(r("lib/services/usi.js"), /\(\(\{ _content_hash, \.\.\.rest \}\) => rest\)\(r\.source_metadata\)/, "the content hash is not sent to the model");
  assert.match(web, /\.eq\("id", req\.params\.id\)\.eq\("user_id", userId\)\n\s*\.limit\(1\);/, "a page, and every piece of it, by its owner");
  // A conversation is read by its owner: Chat by the person, a project's by
  // the person and the project (webapp/projects.js).
  assert.match(r("webapp/projects.js"), /from\("conversation_threads"\)\.select\("messages"\)\.eq\("user_id", userId\)\.eq\("project_id", p\.id\)/);
  assert.match(web, /const \{ id: _id, user_id: _owner, created_at: _made, updated_at: _changed,\n\s+watched_until: _looked, watch_seen: _judged, fired_at: _fired, expires_at: _ends, \.\.\.changes \} = req\.body \|\| \{\};/, "an automation's id and owner never come from the body");
  assert.match(web, /const BRIDGE_PAIR_CODE = \/\^\[ABCDEFGHJKLMNPQRSTUVWXYZ23456789\]\{6\}\$\/i;/);
  assert.match(web, /if \(!BRIDGE_PAIR_CODE\.test\(String\(code\)\)\) return res\.status\(400\)/);
  assert.match(web, /if \(!BRIDGE_PAIR_CODE\.test\(offered\) \|\| bridgeConnections\.has\(offered\) \|\| waiting >= 50\)/);
});

test('a file name never runs as a command in the sandbox', () => {
  const page = read('webapp/views/index.html');
  const grab = (name) => { const a = page.indexOf('function ' + name + '('); return page.slice(a, page.indexOf('\n}\n', a) + 2); };
  const { shq } = new Function(grab('shq') + 'return { shq };')();
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'names-'));
  const marker = path.join(home, 'ran');
  for (const name of ["it's here.txt", 'a $(touch ' + marker + ').txt', 'b `touch ' + marker + '`.txt', 'c "quoted" $HOME.txt']) {
    const out = cp.execFileSync('/bin/sh', ['-c', 'printf %s ' + shq(name)], { encoding: 'utf8' });
    assert.equal(out, name, 'shq keeps the name as one word: ' + name);
  }
  assert.equal(fs.existsSync(marker), false, 'nothing in a name ran');
  fs.rmSync(home, { recursive: true, force: true });

  // Every place the web chat, the server and File Search build a command from a name.
  assert.doesNotMatch(page, /'mv "' \+|'open "'\+|"\$HOME\/' \+ clean|mkdir -p "' \+/, 'web chat commands quote names');
  assert.match(page, /command: 'mv ' \+ shq\(paths\[i\]\) \+ ' ' \+ shq\(dest\)/);
  assert.doesNotMatch(page, /macPath|shell\.run/, 'the web chat sends no command to the Mac');
  assert.match(page, /command: 'mkdir -p ' \+ shq\(folderPath\)/);
  assert.match(server, /code: `mv \$\{shq\(oldPath\)\} \$\{shq\(newPath\)\}`/);
  assert.doesNotMatch(server, /JSON\.stringify\((old|new)Path\)/);
  assert.match(read('webapp/rag-processor.js'), /const lsPath = rel \? `"\$HOME\/\$\(printf %s \$\{Buffer\.from\(rel, "utf8"\)\.toString\("base64"\)\} \| base64 --decode\)"` : `"\$HOME"`;/);
});

test("a chat app answers only in the person's own chat, never in a group", () => {
  const r = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(r("lib/platforms/telegram.js"), /if \(msg\.chat\.type && msg\.chat\.type !== "private"\) return;/);
  assert.match(r("lib/platforms/whatsapp-linked.js"), /if \(!isSelfJid\(jid\)\) continue;/);
});
