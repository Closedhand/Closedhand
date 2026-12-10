// Trusted host controller. All browser/code/package execution happens in Linux.
// This process only installs a pinned disk, manages the VM and forwards traffic.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { installRuntime } = require('./runtime');
const { importLegacy } = require('./migrate');

function redactLogs(stream, token, write) {
  let line = '', dropping = false;
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    for (const part of chunk.match(/[^\n]*\n|[^\n]+$/g) || []) {
      if (!dropping) line += part;
      if (line.length > 65536) { line = ''; dropping = true; }
      if (part.endsWith('\n')) {
        write(dropping ? '[Workspace log line omitted]\n' : line.replaceAll(token, '[Workspace token]'));
        line = ''; dropping = false;
      }
    }
  });
  stream.on('end', () => { if (line && !dropping) write(line.replaceAll(token, '[Workspace token]')); });
}

// Each guest line in agent.log carries the host's time, as supervisor.log's
// do: without it a slow start could not be told from one that went quiet.
function stamped(text, at = new Date()) {
  return `${at.toISOString().slice(0, 19)}Z ${text}`;
}

// A start is judged by whether the guest is still moving, not by a clock from
// its spawn: a first start formats the disk and may be slow on a busy Mac,
// while a guest that died says nothing more. The setup run of 2026-12-08 went
// quiet just after "Disk ready" and was noticed only when a fixed 90 s ran out.
const SILENCE_MS = 60000;
const START_CAP_MS = 5 * 60000;
// The guest's kernel saying it has crashed. A first start of 2026-12-09
// crashed loading a network module ("Internal error: Oops" in modprobe, a
// kernel fault that comes and goes), then went quiet; the next start was
// fine. Heard, the start fails at once and is made again, rather than
// waiting out SILENCE_MS and leaving the task an error.
const GUEST_CRASH = /Internal error: Oops|Kernel panic|BUG: unable to handle/;

function authorised(request, token) {
  const actual = Buffer.from(String(request.headers['x-sandbox-token'] || ''));
  const expected = Buffer.from(token);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}
function json(response, status, data) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(data));
}
function guestJSON(socketPath, token, route, method = 'GET', body, timeout = 5000) {
  return new Promise((resolve, reject) => {
    const request = http.request({ socketPath, path: route, method, timeout,
      headers: { 'X-Sandbox-Token': token, 'Content-Type': 'application/json' } }, response => {
      let text = '';
      response.on('error', reject);
      response.on('data', chunk => { text += chunk; if (text.length > 1024 * 1024) request.destroy(new Error('The sandbox computer’s answer was too large.')); });
      response.on('end', () => {
        try { const value = JSON.parse(text); if (response.statusCode >= 400) throw new Error(value.error || 'The sandbox computer could not do that.'); resolve(value); }
        catch (error) { reject(error); }
      });
    });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('The sandbox computer did not answer.')));
    request.end(body === undefined ? undefined : JSON.stringify(body));
  });
}

class Workspace {
  constructor(options) {
    this.options = options;
    this.state = 'sleeping';
    this.progress = 0;
    this.error = '';
    this.pending = null;
    this.child = null;
    this.active = 0;
    this.lastUse = Date.now();
    this.stopping = false;
    this.installing = null;
    this.runningFrom = null;
  }
  status() {
    return { status: this.state, isolation: 'virtual-machine', progress: this.progress,
      error: this.error || undefined, message: this.error || (this.state === 'downloading'
        ? `Preparing the sandbox computer, ${this.progress}%. You can keep using Closedhand.`
        : this.state === 'starting' ? 'Starting the sandbox computer…' : this.state === 'running' ? 'Ready' : 'The sandbox computer starts when you need it.') };
  }
  start() {
    this.lastUse = Date.now();
    if (this.state === 'running') return Promise.resolve();
    if (this.pending) return this.pending;
    if (this.stopping) return Promise.reject(new Error('The sandbox computer is closing. Try again in a moment.'));
    this.error = '';
    // Said at once, so whoever asked to start it hears that it is starting,
    // not the failure it is starting again after.
    this.state = 'starting';
    this.pending = this.boot().catch(error => {
      if (!error.crashed || this.stopping) throw error;
      process.stderr.write(stamped('[Workspace] The VM crashed while starting; starting it again\n'));
      return this.boot();
    }).catch(async error => {
      // Said only once its machine is stopped, so a start asked for on
      // hearing it begins afresh rather than joining the one that failed.
      try { await this.stopMachine(); } finally { this.error = error.message; this.state = 'error'; }
      throw error;
    }).finally(() => { this.pending = null; });
    return this.pending;
  }
  // The sandbox computer's files, fetched once for each version. A start and
  // the fetch ahead (prepare) share one download, never two.
  install() {
    if (!this.installing) {
      const install = this.options.installRuntime || installRuntime;
      this.installing = fsp.readFile(this.options.manifest, 'utf8')
        .then(text => install(JSON.parse(text), path.join(this.options.directory, 'runtime'), value => { this.progress = value; }))
        .finally(() => { this.installing = null; });
    }
    return this.installing;
  }
  // Fetched ahead from the moment Closedhand starts: during setup on a new
  // computer, and after an update that brings a new sandbox computer. The
  // first task that needs it then waits only for it to start, a few seconds,
  // not for its download (a first task waited on "still being prepared, 79%",
  // 2026-12-08). Nothing starts and nothing shows: a failure here is left for
  // a real start to report, and tried again later.
  async prepare() {
    try {
      const directory = await this.install();
      await this.dropOld(directory);
      return true;
    } catch (error) {
      process.stderr.write(stamped(`[Workspace] Could not fetch the sandbox computer ahead: ${error.message}\n`));
      return false;
    }
  }
  prepareAhead(retryMs = 30 * 60000) {
    return this.prepare().then(done => {
      if (!done && !this.stopping) setTimeout(() => this.prepareAhead(retryMs), retryMs).unref();
      return done;
    });
  }
  // Earlier versions' files, left behind by every update that brought a new
  // sandbox computer (about 3 GB each), go once the new one is in place:
  // never the one a running machine was started from, or anything that is
  // not a version's folder. An unfinished download goes too, unless one is
  // being written now: Closedhand closed mid-download leaves its folder, and
  // nothing ever finishes it (1.4 GB beside the finished one, 2026-12-10).
  // The person's own disk (workspace.ext4) is not in this folder.
  async dropOld(keep) {
    const root = path.dirname(keep);
    for (const entry of await fsp.readdir(root, { withFileTypes: true })) {
      const full = path.join(root, entry.name);
      const earlier = /^[a-f0-9]{16}$/.test(entry.name) && full !== keep && full !== this.runningFrom;
      const unfinished = entry.name.startsWith('.install-') && !this.installing;
      if (!entry.isDirectory() || !(earlier || unfinished)) continue;
      await fsp.rm(full, { recursive: true, force: true });
    }
  }
  async boot() {
    await this.stopMachine();
    this.state = 'downloading';
    const directory = await this.install();
    if (this.stopping) throw new Error('The sandbox computer is closing.');
    this.runningFrom = directory;
    await this.dropOld(directory).catch(() => {});
    this.state = 'starting';
    const disk = path.join(this.options.directory, 'workspace.ext4');
    try {
      const fd = await fsp.open(disk, 'wx', 0o600);
      try { await fd.truncate(16 * 1024 ** 3); } finally { await fd.close(); }
    } catch (error) { if (error.code !== 'EEXIST') throw error; }
    const stat = await fsp.lstat(disk);
    if (!stat.isFile() || stat.size < 1024 ** 3) throw new Error('The sandbox computer’s disk could not be opened. Your files have been kept.');
    this.sockets = await fsp.mkdtemp(path.join(os.tmpdir(), 'ch-vm-'));
    await fsp.chmod(this.sockets, 0o700);
    this.gateway = http.createServer((request, response) => this.forwardGateway(request, response));
    await new Promise((resolve, reject) => {
      this.gateway.once('error', reject);
      this.gateway.listen(path.join(this.sockets, 'gateway.sock'), resolve);
    });
    const config = path.join(this.sockets, 'config.json');
    await fsp.writeFile(config, JSON.stringify({ kernel: path.join(directory, 'kernel'), initrd: path.join(directory, 'initrd'),
      root: path.join(directory, 'root.ext4'), data: disk, sockets: this.sockets, memoryMiB: 2048 }), { mode: 0o600 });
    // An allowlist, not process.env: no provider, database or Bridge credentials.
    const child = spawn(this.options.helper, [config], {
      env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', SANDBOX_TOKEN: this.options.token },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.child = child;
    child.stdout.on('data', () => {});
    this.lastSign = Date.now();
    // Redact across chunk boundaries, including kernel argument logging. Every
    // line is a sign the guest is still moving.
    this.guestCrashed = false;
    redactLogs(child.stderr, this.options.token, data => this.heardGuest(data, child));
    let exited = false;
    child.once('error', () => { exited = true; });
    child.once('exit', () => {
      exited = true;
      if (this.child === child) { this.child = null; this.runningFrom = null; }
      if (!this.stopping && this.state === 'running') {
        this.state = 'error'; this.error = 'The sandbox computer stopped. Open it again to reconnect.';
      }
    });
    await this.waitForGuest(() => exited);
    await importLegacy({ ...this.options, socket: this.agentSocket });
    this.state = 'running';
    this.lastUse = Date.now();
  }
  // What the guest says on its console. A kernel crash while it starts fails
  // the start (waitForGuest). One while it runs left a guest that answered
  // nothing more, and every step sent to it waited out its time, 60 s each, on
  // a Mac short of memory (2026-12-10): the guest failing is what marks the
  // machine broken, so it is stopped and the next step starts it afresh.
  heardGuest(data, child) {
    this.lastSign = Date.now();
    process.stderr.write(stamped(data));
    if (!GUEST_CRASH.test(data)) return;
    this.guestCrashed = true;
    if (this.state !== 'running' || this.stopping || this.pending || this.child !== child) return;
    this.state = 'error'; this.error = 'The sandbox computer crashed and starts again with the next step. Your files have been kept.';
    process.stderr.write(stamped('[Workspace] The VM crashed; stopping it so the next step starts it afresh\n'));
    this.pending = this.stopMachine().catch(() => {}).finally(() => { this.pending = null; });
  }
  // Until the guest answers its health check. Gives up when the guest has
  // said nothing and answered nothing for SILENCE_MS, or the whole start has
  // passed START_CAP_MS.
  async waitForGuest(exited, {
    now = Date.now,
    pause = ms => new Promise(resolve => setTimeout(resolve, ms)),
    ask = () => guestJSON(this.agentSocket, this.options.token, '/health', 'GET', undefined, 1500),
  } = {}) {
    const began = now();
    this.lastSign = began;
    for (;;) {
      if (exited()) throw new Error('The sandbox computer could not start. Your files have been kept.');
      if (this.guestCrashed) throw Object.assign(new Error('The sandbox computer could not start. Your files have been kept.'), { crashed: true });
      let health;
      try { health = await ask(); this.lastSign = now(); } catch { /* Guest kernel and browser are still starting. */ }
      if (health?.isolation === 'virtual-machine' && health.status === 'ok') return;
      const quiet = now() - this.lastSign, taken = now() - began;
      if (quiet > SILENCE_MS || taken > START_CAP_MS) {
        process.stderr.write(stamped(quiet > SILENCE_MS
          ? `[Workspace] Nothing from the VM for ${Math.round(quiet / 1000)} s; stopping it\n`
          : `[Workspace] The VM was still starting after ${Math.round(taken / 1000)} s; stopping it\n`));
        throw new Error('The sandbox computer took too long to start. Your files have been kept.');
      }
      await pause(400);
    }
  }
  get agentSocket() { return path.join(this.sockets, 'agent.sock'); }
  forwardGateway(request, response) {
    // No arbitrary host URLs, paths or headers can cross this boundary.
    if (!authorised(request, this.options.token)) { request.resume(); return json(response, 403, { error: 'This host request is not available to the Workspace.' }); }
    if (request.method === 'GET' && /^\/gateway\/file\/[0-9a-f]{32}$/.test(request.url)) return this.forwardLentFile(request, response);
    if (request.method !== 'POST' || !['/gateway/api', '/gateway/fetch'].includes(request.url)) {
      request.resume(); return json(response, 403, { error: 'This host request is not available to the Workspace.' });
    }
    const upstream = http.request({ hostname: '127.0.0.1', port: this.options.gatewayPort,
      path: request.url, method: 'POST', timeout: 45000,
      headers: { 'X-Sandbox-Token': this.options.token, 'Content-Type': 'application/json' } }, result => {
      response.writeHead(result.statusCode, { 'Content-Type': 'application/json' }); result.pipe(response);
      result.on('error', () => response.destroy());
    });
    upstream.on('error', () => { if (!response.headersSent) json(response, 502, { error: 'Connected services are not answering.' }); else response.destroy(); });
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    request.on('aborted', () => upstream.destroy());
    let bytes = 0;
    request.on('data', chunk => { bytes += chunk.length; if (bytes > 8 * 1024 ** 2) { upstream.destroy(); request.destroy(); } });
    request.pipe(upstream);
  }
  // A recording or video the bot lends the sandbox to hear (lib/lent-files.js),
  // read a part at a time: only its Range crosses, and only the headers that
  // say which part came back.
  forwardLentFile(request, response) {
    const range = /^bytes=\d*-\d*$/.test(String(request.headers.range || '')) ? { Range: request.headers.range } : {};
    const upstream = http.request({ hostname: '127.0.0.1', port: this.options.gatewayPort,
      path: request.url, method: 'GET', timeout: 45000, headers: { 'X-Sandbox-Token': this.options.token, ...range } }, result => {
      const keep = {};
      for (const h of ['content-type', 'content-length', 'content-range', 'accept-ranges']) if (result.headers[h]) keep[h] = result.headers[h];
      response.writeHead(result.statusCode, keep); result.pipe(response);
      result.on('error', () => response.destroy());
    });
    upstream.on('error', () => { if (!response.headersSent) json(response, 502, { error: 'The file is not answering.' }); else response.destroy(); });
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    response.on('close', () => upstream.destroy());
    request.resume();
    upstream.end();
  }
  async request(request, response) {
    // Health polling never downloads, boots or keeps the VM alive.
    if (request.method === 'GET' && request.url === '/health') return json(response, 200, { ...this.status(), status: 'ok', workspace_status: this.state });
    if (!authorised(request, this.options.token)) { request.resume(); return json(response, 401, { error: 'Unauthorized' }); }
    if (request.url === '/runtime/start' && request.method === 'POST') {
      this.start().catch(() => {});
      return json(response, 200, this.status());
    }
    if (request.url === '/runtime/erase' && request.method === 'POST') {
      request.resume();
      await this.erase();
      return json(response, 200, { erased: true });
    }
    if (request.url === '/desktop/status' && request.method === 'GET' && this.state !== 'running') return json(response, 200, this.status());
    if (this.state !== 'running') {
      let timer;
      try {
        await Promise.race([this.start().catch(() => {}), new Promise(resolve => { timer = setTimeout(resolve, 12000); })]);
      } finally { clearTimeout(timer); }
      if (response.destroyed) return;
      if (this.state !== 'running') {
        request.resume();
        return json(response, 503, { ...this.status(), error: this.status().message });
      }
    }
    this.lastUse = Date.now(); this.active++;
    let finished = false;
    const finish = () => { if (!finished) { finished = true; this.active--; this.lastUse = Date.now(); } };
    response.once('close', finish);
    const upstream = http.request({ socketPath: this.agentSocket, path: request.url, method: request.method,
      headers: { ...request.headers, host: 'localhost', 'x-sandbox-token': this.options.token }, timeout: 130000 }, result => {
      response.writeHead(result.statusCode, result.headers); result.pipe(response);
      result.on('error', () => response.destroy());
    });
    // Only the guest failing marks the machine broken, which makes the next
    // request start it again. A caller that gave up on a slow step (the bot's
    // own time limit, a task handed over) leaves the machine as it is.
    let callerGone = false;
    const leave = () => { callerGone = true; upstream.destroy(); };
    upstream.on('error', () => {
      if (callerGone) return;
      this.state = 'error'; this.error = 'The sandbox computer disconnected. Try again.';
      if (!response.headersSent) json(response, 502, { error: this.error }); else response.destroy();
    });
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    request.once('aborted', leave);
    response.once('close', leave);
    request.pipe(upstream);
  }
  upgrade(request, socket, head) {
    if (!authorised(request, this.options.token) || request.url !== '/desktop/vnc' || this.state !== 'running') {
      socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n'); return;
    }
    this.active++; this.lastUse = Date.now();
    const upstream = net.connect(path.join(this.sockets, 'desktop.sock'));
    upstream.once('connect', () => {
      // Forward only the WebSocket handshake, never host cookies or auth.
      const headers = ['GET / HTTP/1.1', 'Host: localhost', 'Connection: Upgrade', 'Upgrade: websocket'];
      for (const name of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol']) {
        if (request.headers[name]) headers.push(`${name}: ${request.headers[name]}`);
      }
      upstream.write(headers.join('\r\n') + '\r\n\r\n');
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
    socket.once('close', () => { upstream.destroy(); this.active--; this.lastUse = Date.now(); });
    upstream.once('close', () => socket.destroy());
  }
  async idle() {
    if (this.stopping || this.pending || this.state !== 'running' || this.active || Date.now() - this.lastUse < 15 * 60 * 1000) return;
    try {
      const activity = await guestJSON(this.agentSocket, this.options.token, '/runtime/activity');
      if (activity.busy || this.active) return;
      this.state = 'stopping';
      this.pending = this.stopMachine().then(() => { this.state = 'sleeping'; }).finally(() => { this.pending = null; });
      await this.pending;
    } catch { /* Never stop work when its activity cannot be checked. */ }
  }
  async stopMachine() {
    const child = this.child;
    if (child && child.exitCode === null && child.signalCode === null) {
      await new Promise(resolve => {
        const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
        child.once('exit', () => { clearTimeout(timer); resolve(); });
        child.kill('SIGTERM');
      });
    }
    if (this.gateway) { this.gateway.closeAllConnections(); this.gateway.close(); this.gateway = null; }
    if (this.sockets) { await fsp.rm(this.sockets, { recursive: true, force: true }); this.sockets = null; }
  }
  async close() { this.stopping = true; await this.stopMachine(); }
  // The person's Closedhand account deleted (webapp/server.js DELETE
  // /api/account): the sandbox computer's own disk goes, with its browser's
  // sign-ins and its files, and so does what the folder from before the
  // sandbox computer kept (migrate.js copied it and left it). The next start
  // makes a new disk. The sandbox computer's downloaded files (runtime) hold
  // nothing of the person's and stay.
  async erase() {
    if (this.pending) await this.pending.catch(() => {});
    await this.stopMachine();
    this.state = 'sleeping'; this.error = '';
    const disk = path.join(this.options.directory, 'workspace.ext4');
    await fsp.rm(disk, { force: true });
    await fsp.rm(disk + '.lock', { force: true });
    if (this.options.legacy) {
      for (const entry of await fsp.readdir(this.options.legacy).catch(() => [])) {
        await fsp.rm(path.join(this.options.legacy, entry), { recursive: true, force: true });
      }
    }
    process.stderr.write(stamped('[Workspace] Erased the sandbox computer\'s disk: the account was deleted\n'));
  }
}

async function main() {
  const env = process.env;
  if (!/^[a-f0-9]{48}$/.test(env.SANDBOX_TOKEN || '')) throw new Error('Missing Workspace token.');
  const workspace = new Workspace({ token: env.SANDBOX_TOKEN, helper: env.WORKSPACE_VM_HELPER,
    directory: env.WORKSPACE_VM_DIRECTORY, legacy: env.WORKSPACE_LEGACY_DIRECTORY,
    manifest: path.join(__dirname, 'manifest.json'), gatewayPort: Number(env.WORKSPACE_GATEWAY_PORT) });
  await fsp.mkdir(workspace.options.directory, { recursive: true, mode: 0o700 });
  const server = http.createServer((request, response) => {
    workspace.request(request, response).catch(error => { request.resume(); if (!response.headersSent) json(response, 503, { error: error.message }); else response.destroy(); });
  });
  server.on('upgrade', (request, socket, head) => workspace.upgrade(request, socket, head));
  server.listen(Number(env.PORT), '127.0.0.1');
  const timer = setInterval(() => workspace.idle(), 60000);
  workspace.prepareAhead();
  const shutdown = async () => { clearInterval(timer); server.close(); await workspace.close(); process.exit(0); };
  process.on('SIGTERM', shutdown); process.on('SIGINT', shutdown);
}
if (require.main === module) main().catch(error => { console.error(error.message); process.exit(1); });
module.exports = { Workspace, authorised, guestJSON, redactLogs, stamped, SILENCE_MS, START_CAP_MS, GUEST_CRASH };
