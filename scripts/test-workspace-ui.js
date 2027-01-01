const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const server = fs.readFileSync(path.join(__dirname, '../webapp/server.js'), 'utf8');
const index = fs.readFileSync(path.join(__dirname, '../webapp/views/index.html'), 'utf8');
function section(source, from, to) {
  const start = source.indexOf(from), end = source.indexOf(to, start + from.length);
  assert.ok(start >= 0 && end > start); return source.slice(start, end);
}
function response() {
  return { code: 200, status(code) { this.code = code; return this; }, sendStatus(code) { this.code = code; }, json(body) { this.body = body; } };
}

test('runtime preparation sits behind the login and accepts only status/start', async () => {
  let handler, calls = [], user = 'fixture';
  vm.runInNewContext(section(server, 'app.all("/api/sandbox/runtime",', 'app.post("/api/sandbox/browser",'), {
    app: { all(route, callback) { handler = callback; } }, process: { env: { WORKSPACE_VM: '1' } },
    getUserIdFromRequest: () => user, getSandboxInfo: async () => ({ port: 8181 }),
    sandboxFetch: async (info, method, route) => { calls.push({ method, route }); return { status: 'starting' }; },
  });
  // Who may ask is the login gate's to decide, for every route registered after it.
  assert.ok(server.indexOf('app.all("/api/sandbox/runtime",') > server.indexOf('const SIGNED_BY_BRIDGE'), 'registered after the login gate');
  let res = response(); await handler({ method: 'DELETE' }, res); assert.equal(res.code, 405); assert.equal(calls.length, 0);
  res = response(); await handler({ method: 'GET' }, res); assert.equal(calls[0].route, '/desktop/status');
  res = response(); await handler({ method: 'POST' }, res); assert.equal(calls[1].route, '/runtime/start'); assert.equal(res.body.status, 'starting');
});

test('VNC waits for readiness and retains the native controller port and auth', async () => {
  let handler, status = 'downloading';
  const globals = {};
  const from = server.indexOf('app.get("/api/sandbox/vnc-token",');
  const source = server.slice(from, server.indexOf('\n});', from) + 4);
  vm.runInNewContext(source, {
    app: { get(route, callback) { handler = callback; } }, process: { env: { WORKSPACE_VM: '1' } }, global: globals, Date,
    crypto: require('node:crypto'), getUserIdFromRequest: () => 'fixture', assets: { viewer: () => ({ version: '0123456789ab' }) },
    getSandboxInfo: async () => ({ hostname: '127.0.0.1', port: 8181, token: 'fixture-secret' }),
    sandboxFetch: async () => ({ status }),
  });
  let res = response(); await handler({}, res); assert.equal(res.code, 202); assert.equal(res.body.token, undefined);
  status = 'running'; res = response(); await handler({}, res); assert.equal(res.code, 200);
  const value = globals._vncTokens[res.body.token];
  assert.equal(res.body.viewer, '/novnc/v/0123456789ab/vnc_lite.html', 'the viewer at its version, kept by the browser');
  assert.equal(value.port, 8181); assert.equal(value.vm, true); assert.equal(value.sandboxToken, 'fixture-secret');
});

function prepare(states, visible = true, isVM = true) {
  let calls = [], messages = [];
  const context = { window: {}, document: { body: { classList: { contains: () => visible } } }, sandboxInView: () => visible,
    setTimeout(fn) { fn(); }, fetch: async (url, options) => {
      calls.push(url);
      return { ok: true, json: async () => url === '/api/sandbox' ? { workspace_vm: isVM } : states.shift() };
    },
  };
  vm.runInNewContext(section(index, '  window.monPrepareWorkspace =', '  // Data loading'), context);
  return { run: () => context.window.monPrepareWorkspace(message => messages.push(message)), calls, messages };
}
test('Computers shows preparation progress then continues, without a new setup step', async () => {
  const ui = prepare([{ status: 'downloading', message: 'Preparing the sandbox computer, 25%.' }, { status: 'starting', message: 'Starting the sandbox computer…' }, { status: 'running' }]);
  assert.equal(await ui.run(), true); assert.equal(ui.messages.length, 2); assert.equal(ui.calls.length, 4);
  const docker = prepare([], true, false); assert.equal(await docker.run(), true); assert.equal(docker.calls.length, 1);
});
test('preparation stops polling offscreen and reports actionable failures', async () => {
  const hidden = prepare([{ status: 'starting' }], false); assert.equal(await hidden.run(), false); assert.equal(hidden.calls.length, 2);
  const broken = prepare([{ status: 'error', error: 'Free disk space to continue.' }]);
  await assert.rejects(broken.run(), /Free disk space/);
});

// The browser view follows the sandbox computer from the moment it opens.
// A first start that timed out kept "Close and reopen this tab to try
// again" after the sandbox computer came up minutes later for a task
// (2026-12-08).
function watcher(answers, { shown = true } = {}) {
  const fetched = [], loaded = [];
  let timer = null;
  const el = () => ({ style: {}, children: [], attrs: {}, written: 0, replaceChildren(...c) { this.children = c; this.written++; }, append(...c) { this.children.push(...c); }, prepend(...c) { this.children.unshift(...c); }, setAttribute(k, v) { this.attrs[k] = v; }, classList: { add() {}, remove() {} } });
  const els = { monVncFrame: el(), monDesktopLoading: el(), monSyncTip: el(), monDesktop: el() };
  const context = {
    window: { _monDesktopActive: shown, _monDesktopMode: shown ? false : undefined },
    document: { getElementById: (id) => els[id], createElement: () => el() },
    localStorage: { getItem: () => '1', setItem() {} },
    sandboxInView: () => true,
    monLoadCloud: () => loaded.push('files'),
    monPictureComes() {},
    setTimeout: (fn, ms) => { timer = { fn, ms }; return 1; },
    clearTimeout: () => { timer = null; },
    fetch: async (url, options) => {
      fetched.push(((options && options.method) || 'GET') + ' ' + url);
      const a = (answers[url] || []).shift() || { body: {} };
      return { ok: (a.code || 200) < 400, status: a.code || 200, json: async () => a.body };
    },
  };
  vm.runInNewContext(section(index, '  function monVncSrc(', '  // Screenshot view of the Workspace browser') + '\nthis.watch = monWatchScreen; this.check = monCheckSandbox;', context);
  const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
  const loading = els.monDesktopLoading;
  return {
    context, els, fetched, loaded, settle,
    says: () => loading.children.filter((c) => c.className !== 'mon-hidden-fist').map((c) => (typeof c === 'string' ? c : c.textContent)).join(' | '),
    button: () => loading.children.find((c) => c.type === 'button'),
    breathes: () => loading.children.some((c) => c.className === 'mon-hidden-fist'),
    wait: () => timer && timer.ms,
    next: async () => { const t = timer; timer = null; assert.ok(t, 'a look is due'); t.fn(); await settle(); },
  };
}
const FAILED = 'The sandbox computer took too long to start. Your files have been kept.';

test('the browser view says a failed start with Try again, and connects by itself once the sandbox computer runs', async () => {
  const ui = watcher({
    '/api/sandbox/vnc-token': [{ code: 202, body: { preparing: true, status: 'starting', message: 'Starting the sandbox computer…' } }, { body: { token: 'pass-1', viewer: '/novnc/v/0123456789ab/vnc_lite.html' } }],
    '/api/sandbox/desktop-status': [{ body: { status: 'error', error: FAILED } }, { body: { status: 'error', error: FAILED } }, { body: { status: 'starting', message: 'Starting the sandbox computer…' } }, { body: { status: 'running', screen: 'ok' } }, { body: { status: 'running', screen: 'ok' } }],
  });
  ui.context.watch();
  await ui.settle();
  assert.equal(ui.says(), FAILED + ' | Try again');
  assert.equal(ui.breathes(), false, 'nothing under way');
  assert.doesNotMatch(ui.says(), /Close and reopen/);
  assert.equal(ui.els.monVncFrame.style.visibility, 'hidden');
  assert.equal(ui.wait(), 3000, 'looked at again soon while there is no picture');
  await ui.next();
  assert.equal(ui.says(), FAILED + ' | Try again', 'still failed');
  // The job starts it meanwhile.
  await ui.next();
  assert.equal(ui.says(), 'Starting the sandbox computer…');
  assert.equal(ui.breathes(), true, 'something alive while it is waited for');
  await ui.next();
  assert.equal(ui.els.monVncFrame.src, '/novnc/v/0123456789ab/vnc_lite.html?autoconnect=true&scale=true&token=pass-1');
  assert.equal(ui.els.monVncFrame.style.visibility, '');
  assert.equal(ui.els.monDesktopLoading.style.display, 'none');
  assert.equal(ui.wait(), 15000, 'then every 15 seconds');
  await ui.next();
  assert.equal(ui.fetched.filter((f) => f.endsWith('vnc-token')).length, 2, 'one connection once it runs');
  assert.ok(!ui.fetched.some((f) => f.startsWith('POST')), 'a failed start is never retried unasked');
  assert.doesNotMatch(index, /Close and reopen this tab/);
});

test('Try again asks the sandbox computer to start and looks again at once', async () => {
  const ui = watcher({
    '/api/sandbox/vnc-token': [{ code: 202, body: { status: 'error', error: FAILED } }],
    '/api/sandbox/desktop-status': [{ body: { status: 'error', error: FAILED } }, { body: { status: 'starting', message: 'Preparing the sandbox computer, 40%.' } }],
    '/api/sandbox/runtime': [{ body: { status: 'starting' } }],
  });
  ui.context.watch();
  await ui.settle();
  ui.button().onclick();
  await ui.settle();
  assert.deepEqual(ui.fetched.slice(-2), ['POST /api/sandbox/runtime', 'GET /api/sandbox/desktop-status']);
  assert.equal(ui.says(), 'Preparing the sandbox computer, 40%.');
});

test('asleep while the browser view is open, it is started; a part of its screen restarting is said, then connected again', async () => {
  const ui = watcher({
    '/api/sandbox/vnc-token': [{ body: { token: 'pass-1' } }, { body: { token: 'pass-2' } }],
    '/api/sandbox/desktop-status': [{ body: { status: 'running', screen: 'restarting' } }, { body: { status: 'running', screen: 'ok' } }, { body: { status: 'sleeping' } }],
  });
  ui.context.watch();
  await ui.settle();
  assert.equal(ui.says(), 'Restarting the browser…');
  assert.equal(ui.els.monVncFrame.style.visibility, 'hidden');
  await ui.next();
  assert.match(ui.els.monVncFrame.src, /token=pass-2$/);
  await ui.next();
  assert.equal(ui.fetched.at(-1), 'POST /api/sandbox/runtime', 'the browser view open is the ask');
  assert.equal(ui.says(), 'Starting the sandbox computer…');
});

test('files that could not load because the sandbox computer had not started load once it runs', async () => {
  const ui = watcher({ '/api/sandbox/desktop-status': [{ body: { status: 'starting' } }, { body: { status: 'running', screen: 'ok' } }] }, { shown: false });
  ui.context.window._monFilesWaiting = true;
  ui.context.check();
  await ui.settle();
  assert.deepEqual(ui.loaded, []);
  assert.equal(ui.wait(), 3000);
  await ui.next();
  assert.deepEqual(ui.loaded, ['files'], 'once');
  assert.equal(ui.context.window._monFilesWaiting, false);
  assert.equal(ui.wait(), null, 'nothing left to watch for');
  assert.ok(!ui.fetched.some((f) => f.endsWith('vnc-token') || f.startsWith('POST')), 'the files view starts nothing itself');
  // Only a start that failed leaves them waiting.
  assert.match(index, /window\._monFilesWaiting = !started;\n\s*if \(window\._monFilesWaiting\) monCheckSandbox\(\);/);
});

test('a task working on the sandbox computer looks again only while something waits for it', async () => {
  const ui = watcher({ '/api/sandbox/vnc-token': [{ body: { token: 'pass-1' } }], '/api/sandbox/desktop-status': [{ body: { status: 'running', screen: 'ok' } }] });
  ui.context.watch();
  await ui.settle();
  const asked = ui.fetched.length;
  ui.context.check(true);
  await ui.settle();
  assert.equal(ui.fetched.length, asked, 'the picture is on: nothing to do');
});

test('with no sandbox computer to ask, what shows stays and it is asked again in a while; the same words are written once', async () => {
  const ui = watcher({
    '/api/sandbox/vnc-token': [{ code: 503, body: { error: 'The sandbox computer isn\u2019t reachable right now.' } }],
    '/api/sandbox/desktop-status': [{ code: 503, body: { error: 'unreachable' } }, { body: { status: 'error', error: FAILED } }, { body: { status: 'error', error: FAILED } }],
  });
  ui.context.watch();
  await ui.settle();
  assert.equal(ui.says(), 'The sandbox computer isn\u2019t reachable right now.');
  assert.equal(ui.wait(), 15000);
  await ui.next();
  const written = ui.els.monDesktopLoading.written;
  await ui.next();
  assert.equal(ui.says(), FAILED + ' | Try again');
  assert.equal(ui.els.monDesktopLoading.written, written, 'read out once, not every few seconds');
});
