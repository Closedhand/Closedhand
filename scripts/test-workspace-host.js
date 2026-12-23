const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const crypto = require('node:crypto');
const { Workspace, guestJSON, redactLogs, stamped, SILENCE_MS, START_CAP_MS, GUEST_CRASH } = require('../desktop/workspace/host');
const { validateManifest, verifier, downloadFile } = require('../desktop/workspace/runtime');
const token = 'a'.repeat(48);
const file = { file: 'kernel', bytes: 3, sha256: crypto.createHash('sha256').update('abc').digest('hex'), url: 'https://example.com/kernel' };
const manifest = () => ({ arch: process.arch, version: 'a'.repeat(16), files: ['kernel', 'initrd', 'root.ext4.gz'].map(name => ({ ...file, file: name })), root: { ...file, file: 'root.ext4' } });
const sink = () => new Writable({ write(chunk, enc, done) { done(); } });

test('guest logs cannot leak a token split across chunks', async () => {
  const stream = Readable.from(['token=' + token.slice(0, 13), token.slice(13) + '\n', 'last=' + token]);
  let output = '';
  redactLogs(stream, token, value => { output += value; });
  await new Promise(resolve => stream.on('end', resolve));
  assert.equal(output, 'token=[Workspace token]\nlast=[Workspace token]');
});

test('each guest line in the log carries the host time, as supervisor.log does', () => {
  assert.equal(stamped('[Workspace] Disk ready, starting the network\n', new Date('2026-01-02T03:04:05.678Z')),
    '2026-01-02T03:04:05Z [Workspace] Disk ready, starting the network\n');
});

test('an interrupted guest response rejects without crashing the controller', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-http-'));
  const socket = path.join(directory, 'api');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Length': '100' });
    res.write('{'); setTimeout(() => res.destroy(), 20);
  });
  await new Promise(resolve => server.listen(socket, resolve));
  t.after(async () => { await new Promise(resolve => server.close(resolve)); await fs.rm(directory, { recursive: true, force: true }); });
  await assert.rejects(guestJSON(socket, token, '/health'), /aborted|reset/i);
});

test('runtime installation requires a pinned, correctly sized HTTPS payload', async () => {
  assert.equal(validateManifest(manifest()).arch, process.arch);
  for (const alter of [m => m.files[0].url = 'http://example.com/kernel', m => m.files.push({ ...file, file: '../config.env' }), m => m.arch = 'wrong', m => m.root.sha256 = 'unknown']) {
    const value = manifest(); alter(value); assert.throws(() => validateManifest(value));
  }
  await pipeline(Readable.from(['a', 'bc']), verifier(file), sink());
  await assert.rejects(pipeline(Readable.from(['abd']), verifier(file), sink()), /integrity/);
  await assert.rejects(pipeline(Readable.from(['ab']), verifier(file), sink()), /integrity/);
  await assert.rejects(pipeline(Readable.from(['abcd']), verifier(file), sink()), /size/);
});

test('an interrupted runtime download retries from a clean file and verifies the entire result', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-download-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const original = crypto.randomBytes(8192), compressed = require('node:zlib').gzipSync(original);
  const root = { file: 'root.ext4', bytes: original.length, sha256: crypto.createHash('sha256').update(original).digest('hex') };
  const payload = { ...file, file: 'root.ext4.gz', bytes: compressed.length, sha256: crypto.createHash('sha256').update(compressed).digest('hex') };
  let attempts = 0;
  const progress = [], delays = [];
  await downloadFile(payload, root, directory, value => progress.push(value), {
    open: async () => {
      if (++attempts === 1) return Readable.from((async function* () {
        yield compressed.subarray(0, 4096);
        await new Promise(resolve => setTimeout(resolve, 10));
        throw Object.assign(new Error('aborted'), { code: 'ECONNRESET' });
      })());
      return Readable.from([compressed]);
    },
    wait: async ms => { delays.push(ms); },
  });
  assert.equal(attempts, 2);
  assert.deepEqual(delays, [1000]);
  assert.ok(progress.includes(0));
  assert.equal(progress.at(-1), compressed.length);
  assert.deepEqual(await fs.readFile(path.join(directory, 'root.ext4')), original);
});

test('runtime retries are bounded and integrity failures are never accepted', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-download-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  for (const failure of [{ code: 'ETIMEDOUT' }, { retryable: true }]) {
    let attempts = 0;
    await assert.rejects(downloadFile(file, file, directory, () => {}, {
      open: async () => { attempts++; throw Object.assign(new Error('connection failed'), failure); }, wait: async () => {},
    }), /Check your internet connection/);
    assert.equal(attempts, 3);
  }
  let attempts = 0;
  await assert.rejects(downloadFile(file, file, directory, () => {}, {
    open: async () => { attempts++; return Readable.from(['abd']); }, wait: async () => {},
  }), /integrity/);
  assert.equal(attempts, 1);
});

async function listen(server) {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  return server.address().port;
}
async function request(port, route, headers = {}, method = 'GET') {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers });
  return { status: response.status, data: await response.json() };
}

test('health polling stays asleep and unauthenticated requests cannot wake the VM', async t => {
  const workspace = new Workspace({ token });
  let starts = 0;
  workspace.start = () => { starts++; return Promise.resolve(); };
  const server = http.createServer((req, res) => workspace.request(req, res));
  const port = await listen(server); t.after(() => server.close());
  assert.equal((await request(port, '/health')).data.workspace_status, 'sleeping');
  assert.equal((await request(port, '/runtime/start', {}, 'POST')).status, 401);
  assert.equal((await request(port, '/exec', { 'x-sandbox-token': 'wrong' }, 'POST')).status, 401);
  assert.equal(starts, 0);
  await request(port, '/runtime/start', { 'x-sandbox-token': token }, 'POST');
  assert.equal(starts, 1);
});

test('a caller giving up on a slow step leaves the sandbox computer running; the guest dropping one marks it broken', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-fwd-'));
  const guest = http.createServer((req, res) => {
    if (req.url === '/slow') setTimeout(() => res.end('{}'), 2000);
    else req.socket.destroy();
  });
  await new Promise(resolve => guest.listen(path.join(directory, 'agent.sock'), resolve));
  const workspace = new Workspace({ token });
  workspace.sockets = directory; workspace.state = 'running';
  const server = http.createServer((req, res) => workspace.request(req, res));
  const port = await listen(server);
  t.after(async () => { server.close(); guest.close(); await fs.rm(directory, { recursive: true, force: true }); });
  await assert.rejects(fetch(`http://127.0.0.1:${port}/slow`, { headers: { 'x-sandbox-token': token }, signal: AbortSignal.timeout(200) }));
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(workspace.state, 'running');
  assert.equal(workspace.active, 0);
  await fetch(`http://127.0.0.1:${port}/drop`, { headers: { 'x-sandbox-token': token } }).then(r => r.text()).catch(() => {});
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(workspace.state, 'error');
});

test('concurrent requests share a single boot and a failed boot is recoverable', async () => {
  const workspace = new Workspace({ token });
  workspace.stopMachine = async () => {};
  let count = 0, finish;
  workspace.boot = () => { count++; return new Promise(resolve => { finish = resolve; }); };
  const first = workspace.start(), second = workspace.start();
  assert.equal(first, second); assert.equal(count, 1);
  finish(); await first;
  workspace.boot = async () => { throw new Error('disk unavailable'); };
  await assert.rejects(workspace.start(), /disk unavailable/);
  assert.equal(workspace.state, 'error'); assert.equal(workspace.pending, null);
  workspace.boot = async () => { workspace.state = 'running'; };
  await workspace.start(); assert.equal(workspace.state, 'running');
});

test('a failure is said once its machine is stopped, and a start after it answers that it is starting', async t => {
  const workspace = new Workspace({ token });
  let whileStopping;
  workspace.stopMachine = async () => { whileStopping = workspace.state; };
  workspace.boot = async () => { throw new Error('took too long'); };
  await assert.rejects(workspace.start(), /took too long/);
  // Said earlier, a start asked for on hearing it joined the failing one.
  assert.notEqual(whileStopping, 'error');
  assert.equal(workspace.state, 'error'); assert.equal(workspace.error, 'took too long');
  workspace.boot = () => new Promise(() => {});
  const server = http.createServer((req, res) => workspace.request(req, res));
  const port = await listen(server); t.after(() => server.close());
  const answer = (await request(port, '/runtime/start', { 'x-sandbox-token': token }, 'POST')).data;
  assert.equal(answer.status, 'starting');
  assert.equal(answer.error, undefined);
});

test('a start that keeps moving is waited for, and one gone quiet is stopped', async t => {
  const write = process.stderr.write;
  process.stderr.write = () => true; t.after(() => { process.stderr.write = write; });
  const ready = { isolation: 'virtual-machine', status: 'ok' };
  // A guest that prints a line every printEvery ms of a fake clock, and
  // answers its health check from answerAt on.
  const run = (workspace, { printEvery = 0, answerAt = Infinity, exited = () => false } = {}) => {
    let clock = 0;
    const done = workspace.waitForGuest(exited, {
      now: () => clock,
      ask: async () => { if (clock >= answerAt) return ready; throw new Error('not yet'); },
      pause: async ms => { clock += ms; if (printEvery && clock % printEvery < ms) workspace.lastSign = clock; },
    });
    return done.then(() => clock, error => { error.at = clock; throw error; });
  };
  // Past the 90 s it used to be stopped at, while it still says things.
  assert.ok(await run(new Workspace({ token }), { printEvery: 20000, answerAt: 150000 }) >= 150000);
  await assert.rejects(run(new Workspace({ token })), error =>
    /took too long/.test(error.message) && error.at > SILENCE_MS && error.at <= SILENCE_MS + 400);
  await assert.rejects(run(new Workspace({ token }), { printEvery: 20000 }), error =>
    /took too long/.test(error.message) && error.at > START_CAP_MS && error.at <= START_CAP_MS + 400);
  await assert.rejects(run(new Workspace({ token }), { exited: () => true }), /could not start/);
});

test('a guest that dies says so, and is stopped at once', () => {
  const fs = require('node:fs'), path = require('node:path');
  const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const swift = read('desktop/Sources/WorkspaceVM/main.swift');
  assert.match(swift, /VZDiskImageStorageDeviceAttachment\(url: URL\(fileURLWithPath: path\), readOnly: readOnly,\s+cachingMode: \.cached, synchronizationMode: \.full\)/,
    'macOS choosing by itself wipes the guest\'s memory when the Mac is short of it');
  const line = swift.match(/loader\.commandLine = "([^"]*)"/)[1];
  // At loglevel=0 even a kernel panic printed nothing.
  assert.match(line, /\bloglevel=[1-9]\b/);
  const stop = swift.slice(swift.indexOf('func stop()'), swift.indexOf('func guestDidStop'));
  assert.match(stop, /connect\(toPort: 9002\)[\s\S]*\} else \{[\s\S]*self\.vm\.stop \{ _ in exit\(0\) \}/,
    'no 15 s wait for a shutdown a guest that never listened cannot do');
  const init = read('desktop/workspace/guest/init.sh');
  const trap = init.match(/^trap '([^']*)' ERR$/m);
  assert.ok(trap, 'a failed step in init.sh is caught');
  assert.match(trap[1], /\$LINENO/, 'and named');
  assert.match(trap[1], /poweroff -f/, 'and the VM powered off, so the Mac hears it');
  assert.ok(init.indexOf(trap[0]) < init.indexOf('mount -t proc'), 'before the first step that can fail');
  const host = read('desktop/workspace/host.js');
  assert.match(host, /redactLogs\(child\.stderr, this\.options\.token, data => this\.heardGuest\(data, child\)\);/);
  assert.match(host, /heardGuest\(data, child\) \{\n\s*this\.lastSign = Date\.now\(\);\n\s*process\.stderr\.write\(stamped\(data\)\);/, 'guest lines carry the time');
  assert.match(host, /await this\.waitForGuest\(\(\) => exited\)/, 'a start judged by whether it is moving');
});

test('the guest gateway forwards only authenticated POSTs to its two explicit routes', async t => {
  const received = [];
  const bot = http.createServer((req, res) => {
    received.push({ path: req.url, headers: req.headers }); req.resume();
    res.setHeader('Content-Type', 'application/json'); res.end('{"ok":true}');
  });
  const gatewayPort = await listen(bot); t.after(() => bot.close());
  const workspace = new Workspace({ token, gatewayPort });
  const gateway = http.createServer((req, res) => workspace.forwardGateway(req, res));
  const port = await listen(gateway); t.after(() => gateway.close());
  for (const route of ['/health', '/bridge', '/gateway/api?x=1', '/gateway/api/../fetch', '/gateway/fetch']) {
    assert.equal((await request(port, route, { 'x-sandbox-token': token })).status, 403);
  }
  assert.equal((await request(port, '/gateway/api', {}, 'POST')).status, 403);
  assert.equal(received.length, 0);
  for (const route of ['/gateway/api', '/gateway/fetch']) {
    assert.equal((await request(port, route, { 'x-sandbox-token': token, 'cookie': 'must-not-cross', 'authorization': 'must-not-cross' }, 'POST')).status, 200);
  }
  assert.equal(received.length, 2);
  assert.equal(received[0].headers.cookie, undefined);
  assert.equal(received[0].headers.authorization, undefined);
});

// A recording or video the bot lends the sandbox to hear is read through the
// same gateway a part at a time: only GETs of a lent file's id, only the
// Range header across, and only the headers that say which part came back.
test('the guest gateway lets a lent file be read a part at a time, and nothing else by GET', async t => {
  const received = [];
  const bot = http.createServer((req, res) => {
    received.push({ path: req.url, headers: req.headers });
    res.writeHead(206, { 'Content-Type': 'application/octet-stream', 'Content-Length': '4', 'Content-Range': 'bytes 10-13/100', 'Accept-Ranges': 'bytes', 'Set-Cookie': 'must-not-cross=1' });
    res.end('abcd');
  });
  const gatewayPort = await listen(bot); t.after(() => bot.close());
  const workspace = new Workspace({ token, gatewayPort });
  const gateway = http.createServer((req, res) => workspace.forwardGateway(req, res));
  const port = await listen(gateway); t.after(() => gateway.close());
  const id = 'f'.repeat(32);
  for (const route of [`/gateway/file/${id}?x=1`, '/gateway/file/../api', `/gateway/file/${id}/more`, '/gateway/file/xyz', '/gateway/api']) {
    assert.equal((await fetch(`http://127.0.0.1:${port}${route}`, { headers: { 'x-sandbox-token': token } })).status, 403, route);
  }
  assert.equal((await fetch(`http://127.0.0.1:${port}/gateway/file/${id}`)).status, 403, 'not without the token');
  assert.equal(received.length, 0);
  const got = await fetch(`http://127.0.0.1:${port}/gateway/file/${id}`, { headers: { 'x-sandbox-token': token, range: 'bytes=10-13', cookie: 'must-not-cross' } });
  assert.equal(got.status, 206);
  assert.equal(await got.text(), 'abcd');
  assert.equal(got.headers.get('content-range'), 'bytes 10-13/100');
  assert.equal(got.headers.get('set-cookie'), null);
  assert.equal(received.length, 1);
  assert.equal(received[0].path, `/gateway/file/${id}`);
  assert.equal(received[0].headers.range, 'bytes=10-13');
  assert.equal(received[0].headers['x-sandbox-token'], token);
  assert.equal(received[0].headers.cookie, undefined);
});

// A first task waited on the sandbox computer's download ("still being
// prepared, 79%", 2026-12-08): it is fetched from the moment Closedhand
// starts, without starting it, and each update's earlier files go.
test('the sandbox computer is fetched ahead without starting, a start joins that fetch, and earlier versions go', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-ahead-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const runtime = path.join(dir, 'runtime'), NEW = 'b'.repeat(16), OLD = 'a'.repeat(16), RUNNING = 'c'.repeat(16);
  for (const name of [OLD, NEW, '.install-x1', 'notes']) await fs.mkdir(path.join(runtime, name), { recursive: true });
  await fs.writeFile(path.join(dir, 'manifest.json'), '{}');
  let calls = 0, finish, fail = false;
  const workspace = new Workspace({ token, directory: dir, manifest: path.join(dir, 'manifest.json'),
    installRuntime: (manifest, where, progress) => {
      calls++; progress(40);
      if (fail) return Promise.reject(new Error('Workspace download was interrupted.'));
      return new Promise(resolve => { finish = () => resolve(path.join(where, NEW)); });
    } });
  const ahead = workspace.prepare();
  while (!calls) await new Promise(resolve => setImmediate(resolve));
  assert.equal(workspace.install(), workspace.install(), 'a start meanwhile joins the same download');
  assert.equal(calls, 1);
  assert.equal(workspace.state, 'sleeping', 'nothing starts and nothing shows');
  assert.equal(workspace.progress, 40, 'a start that joins shows how far it has got');
  finish();
  assert.equal(await ahead, true);
  assert.deepEqual((await fs.readdir(runtime)).sort(), [NEW, 'notes'], 'the earlier version and a download Closedhand was closed in the middle of go; anything else stays');
  // A download being written now stays.
  await fs.mkdir(path.join(runtime, '.install-y2'));
  workspace.installing = new Promise(() => {});
  await workspace.dropOld(path.join(runtime, NEW));
  workspace.installing = null;
  assert.ok((await fs.readdir(runtime)).includes('.install-y2'), 'a download under way is never taken from under it');
  // Never the version a running machine was started from.
  await fs.mkdir(path.join(runtime, RUNNING));
  workspace.runningFrom = path.join(runtime, RUNNING);
  const again = workspace.prepare(); while (calls < 2) await new Promise(resolve => setImmediate(resolve)); finish();
  assert.equal(await again, true);
  assert.ok((await fs.readdir(runtime)).includes(RUNNING));
  // A failed fetch says so in the log, starts nothing, and is tried again later.
  fail = true;
  const said = []; const write = process.stderr.write;
  process.stderr.write = text => { said.push(String(text)); return true; };
  try {
    assert.equal(await workspace.prepareAhead(5), false);
    while (calls < 4) await new Promise(resolve => setTimeout(resolve, 5));
  } finally { process.stderr.write = write; workspace.stopping = true; }
  assert.match(said.join(''), /\[Workspace\] Could not fetch the sandbox computer ahead: Workspace download was interrupted\./);
  assert.equal(workspace.state, 'sleeping');
  const host = require('node:fs').readFileSync(path.join(__dirname, '..', 'desktop', 'workspace', 'host.js'), 'utf8');
  assert.match(host, /const timer = setInterval\(\(\) => workspace\.idle\(\), 60000\);\n\s*workspace\.prepareAhead\(\);/, 'from the moment Closedhand starts');
  assert.match(host, /this\.state = 'downloading';\n\s*const directory = await this\.install\(\);/, 'a start uses the same download');
});

// A first start of 2026-12-09 crashed in the guest's kernel loading a network
// module, went quiet, and was stopped only after 60 s; the next start was
// fine. A crash the kernel reports fails the start at once, and it is made
// again by itself, once.
test('a guest whose kernel crashes while starting is stopped at once and started again, once', async t => {
  const write = process.stderr.write;
  const said = []; process.stderr.write = text => { said.push(String(text)); return true; }; t.after(() => { process.stderr.write = write; });
  assert.ok(GUEST_CRASH.test('[    5.919374] Internal error: Oops: 0000000096000004 [#1] SMP'));
  assert.ok(GUEST_CRASH.test('[    6.1] Kernel panic - not syncing: Attempted to kill init!'));
  assert.ok(!GUEST_CRASH.test('[Workspace] Disk ready, starting the network'));
  const crashed = new Workspace({ token });
  crashed.guestCrashed = true;
  let clock = 0;
  await assert.rejects(crashed.waitForGuest(() => false, { now: () => clock, ask: async () => { throw new Error('not yet'); }, pause: async ms => { clock += ms; } }),
    error => error.crashed === true && clock === 0, 'at once, not after a minute of silence');
  const workspace = new Workspace({ token });
  workspace.stopMachine = async () => {};
  let boots = 0;
  workspace.boot = async () => { boots++; if (boots === 1) throw Object.assign(new Error('could not start'), { crashed: true }); workspace.state = 'running'; };
  await workspace.start();
  assert.equal(boots, 2); assert.equal(workspace.state, 'running');
  assert.match(said.join(''), /\[Workspace\] The VM crashed while starting; starting it again/);
  const twice = new Workspace({ token });
  twice.stopMachine = async () => {};
  let tries = 0;
  twice.boot = async () => { tries++; throw Object.assign(new Error('could not start'), { crashed: true }); };
  await assert.rejects(twice.start(), /could not start/);
  assert.equal(tries, 2, 'once more, not over and over'); assert.equal(twice.state, 'error');
});

// A guest whose kernel crashed while it ran answered nothing more, and each
// step sent to it waited 60 s; the crash is what marks it broken (2026-12-10).
test('a guest whose kernel crashes while it runs is stopped, and the next step starts it afresh', async t => {
  const write = process.stderr.write;
  const said = []; process.stderr.write = text => { said.push(String(text)); return true; }; t.after(() => { process.stderr.write = write; });
  const workspace = new Workspace({ token });
  const child = {};
  let stops = 0, boots = 0;
  workspace.stopMachine = async () => { stops++; };
  workspace.boot = async () => { boots++; workspace.state = 'running'; };
  workspace.state = 'running'; workspace.child = child;
  workspace.heardGuest('[ 1810.1] Out of memory: Killed process 412 (chromium)\n', child);
  assert.equal(workspace.state, 'running', 'any other line leaves it running');
  workspace.heardGuest('[ 1817.082650] Internal error: Oops: 0000000096000005 [#1] SMP\n', child);
  assert.equal(workspace.state, 'error');
  assert.match(workspace.status().message, /crashed and starts again with the next step/);
  workspace.heardGuest('[ 1818.026966] Internal error: Oops: 0000000096000004 [#2] SMP\n', child);
  await workspace.pending;
  assert.equal(stops, 1, 'stopped once, however many lines the crash takes');
  assert.match(said.join(''), /\[Workspace\] The VM crashed; stopping it so the next step starts it afresh/);
  await workspace.start();
  assert.equal(boots, 1); assert.equal(workspace.state, 'running');
  // While it starts, a crash fails the start instead (above), and a closing one is left to close.
  const starting = new Workspace({ token }); starting.stopMachine = async () => { stops++; }; starting.state = 'starting'; starting.child = child;
  starting.heardGuest('[ 5.9] Internal error: Oops: 0000000096000004 [#1] SMP\n', child);
  assert.equal(starting.state, 'starting'); assert.equal(starting.guestCrashed, true); assert.equal(stops, 1);
});

// Deleting the account left the sandbox computer's disk on the Mac, its
// browser still signed in to the sites the person had used, and the folder
// from before it, for whoever set Closedhand up next (2026-12-09).
test('the account deleted: the sandbox computer stops, its disk and the folder from before it go, its downloaded files stay', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-erase-'));
  const legacy = await fs.mkdtemp(path.join(os.tmpdir(), 'ws-legacy-'));
  t.after(() => Promise.all([dir, legacy].map(d => fs.rm(d, { recursive: true, force: true }))));
  for (const name of ['workspace.ext4', 'workspace.ext4.lock', 'legacy-imported.json']) await fs.writeFile(path.join(dir, name), 'x');
  await fs.mkdir(path.join(dir, 'runtime', 'b'.repeat(16)), { recursive: true });
  await fs.mkdir(path.join(legacy, '.chromium-profile'), { recursive: true });
  await fs.writeFile(path.join(legacy, 'invoice.pdf'), 'x');
  const write = process.stderr.write; process.stderr.write = () => true; t.after(() => { process.stderr.write = write; });
  const workspace = new Workspace({ token, directory: dir, legacy });
  let stopped = 0;
  workspace.stopMachine = async () => { stopped++; };
  workspace.state = 'running';
  const server = http.createServer((req, res) => workspace.request(req, res));
  const port = await listen(server); t.after(() => server.close());
  assert.equal((await request(port, '/runtime/erase', {}, 'POST')).status, 401, 'only with the token');
  assert.deepEqual(await fs.readdir(dir).then(n => n.sort()), ['legacy-imported.json', 'runtime', 'workspace.ext4', 'workspace.ext4.lock']);
  const answer = await request(port, '/runtime/erase', { 'x-sandbox-token': token }, 'POST');
  assert.equal(answer.status, 200); assert.equal(answer.data.erased, true);
  assert.equal(stopped, 1); assert.equal(workspace.state, 'sleeping');
  assert.deepEqual((await fs.readdir(dir)).sort(), ['legacy-imported.json', 'runtime'], 'its disk goes; nothing from before is brought in again');
  assert.deepEqual(await fs.readdir(path.join(dir, 'runtime')), ['b'.repeat(16)]);
  assert.deepEqual(await fs.readdir(legacy), [], 'the folder from before it is emptied');
  // A start under way is waited for, so its machine is the one stopped.
  let finish; workspace.pending = new Promise(resolve => { finish = resolve; });
  const erasing = workspace.erase();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(stopped, 1, 'not before the start under way has finished');
  finish(); await erasing;
  assert.equal(stopped, 2);
});

test('elsewhere the sandbox computer empties its own folder, its browser stopped first, and the account delete asks for it first', () => {
  const read = file => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', file), 'utf8');
  const agent = read('sandbox-image/agent/server.js');
  const route = agent.slice(agent.indexOf('app.post("/runtime/erase", auth'), agent.indexOf('// The Mac controller may stop an unused VM'));
  assert.ok(route.length > 0, 'the agent answers /runtime/erase, with its token');
  const order = ['killBrowsers("KILL")', 'fs.renameSync(BROWSER_PROFILE', 'fs.rmSync(path.join(WORKSPACE, name)', 'killBrowsers("TERM")'].map(s => route.indexOf(s));
  assert.ok(order.every(i => i > 0), 'each step is there');
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'stopped hard, profile moved aside, folder emptied, browser started again');
  const server = read('webapp/server.js');
  const del = server.slice(server.indexOf('app.delete("/api/account"'), server.indexOf('// SUPABASE HELPERS'));
  const erase = del.indexOf('"/runtime/erase"'), wipe = del.indexOf('wipe.wipeUser('), files = del.indexOf('.removeFolder(userId)');
  assert.ok(erase > 0 && wipe > erase, 'asked while the account still says which sandbox is its own');
  assert.ok(files > wipe, "and every file kept for the account goes, not only those a row names");
  assert.doesNotMatch(del, /storagePaths/);
});

test('the guest sets its clock by the Mac\'s, from the refusal its gateway gives an unsigned request', async t => {
  const fs = require('node:fs/promises'), path = require('node:path'), os = require('node:os');
  const { execFile } = require('node:child_process');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ch-clock-'));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  const host = Object.create(Workspace.prototype); host.options = { token };
  const server = http.createServer((request, response) => host.forwardGateway(request, response));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const headers = await new Promise((resolve, reject) => http.request({ port: server.address().port, method: 'HEAD', path: '/' },
    response => { response.resume(); resolve(response.rawHeaders.reduce((all, part, i) => all + part + (i % 2 ? '\r\n' : ': '), `HTTP/1.1 ${response.statusCode} \r\n`)); }).on('error', reject).end());
  assert.match(headers, /^HTTP\/1\.1 403/);
  const said = headers.match(/Date: (.*)\r/)[1], real = Date.parse(said) / 1000;
  const script = path.join(__dirname, '../desktop/workspace/guest/clock.sh');
  // One look, with the guest's own clock `late` seconds behind.
  const look = async (late, answer = headers) => {
    await fs.writeFile(path.join(directory, 'answer'), answer);
    await fs.rm(path.join(directory, 'set'), { force: true }); await fs.rm(path.join(directory, 'slept'), { force: true });
    const stand = { sleep: `[ ! -e "${directory}/slept" ] && touch "${directory}/slept"`, curl: `cat "${directory}/answer"`,
      date: `case "$1" in -d) [ "$2" = "${said}" ] && echo ${real};; -s) echo "$2" > "${directory}/set";; *) echo ${real - late};; esac` };
    for (const [name, body] of Object.entries(stand)) await fs.writeFile(path.join(directory, name), '#!/bin/sh\n' + body + '\n', { mode: 0o755 });
    const out = await new Promise(resolve => execFile('bash', [script], { env: { PATH: directory + ':/usr/bin:/bin' }, timeout: 10000 }, (error, stdout) => resolve(stdout)));
    return { out, set: (await fs.readFile(path.join(directory, 'set'), 'utf8').catch(() => '')).trim() };
  };
  const slow = await look(5760);
  assert.equal(slow.set, '@' + real);
  assert.match(slow.out, /The clock was 5760 s out/);
  assert.equal((await look(-90)).set, '@' + real, 'fast too');
  assert.deepEqual(await look(1), { out: '', set: '' }, 'left alone when right');
  assert.deepEqual(await look(5760, ''), { out: '', set: '' }, 'and when the Mac does not answer');
  assert.match(await fs.readFile(path.join(__dirname, '../desktop/workspace/guest/init.sh'), 'utf8'), /^\/usr\/local\/sbin\/closedhand-clock &$/m);
});
