const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { Readable, Writable } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const crypto = require('node:crypto');
const { Workspace, guestJSON, redactLogs, stamped, SILENCE_MS, START_CAP_MS } = require('../desktop/workspace/host');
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
  assert.match(host, /redactLogs\(child\.stderr, [^\n]*stamped\(data\)/, 'guest lines carry the time');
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
