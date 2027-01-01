const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const assets = require('../webapp/assets');
const publicDir = path.join(__dirname, '..', 'webapp', 'public');
function hashOf(name) { return require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(publicDir, name))).digest('hex').slice(0, 12); }
function response(query) {
  const headers = {};
  return { req: { query }, set(k, v) { headers[k] = v; }, headers };
}
test('page references carry the hash of the file they point at', () => {
  const html = assets.stamp('<link href="/model-settings.css"><script src="/model-settings.js"></script>');
  assert.equal(html, '<link href="/model-settings.css?v=' + hashOf('model-settings.css') + '"><script src="/model-settings.js?v=' + hashOf('model-settings.js') + '"></script>');
});
test('outside files, missing files and other assets stay untouched', () => {
  const html = '<script src="https://cdn.example/lib.js"></script><script src="/missing.js"></script><img src="/logo.png"><a href="/dashboard.js/../x.css">';
  assert.equal(assets.stamp(html), html);
  assert.equal(assets.version('/../server.js'), null);
});
test('a changed file gets a new address', () => {
  const tmp = path.join(publicDir, 'tmp-stamp-test.js');
  try {
    fs.writeFileSync(tmp, 'one');
    const first = assets.version('/tmp-stamp-test.js');
    fs.writeFileSync(tmp, 'two!');
    const second = assets.version('/tmp-stamp-test.js');
    assert.notEqual(first, second);
    assert.equal(second, hashOf('tmp-stamp-test.js'));
  } finally { fs.rmSync(tmp, { force: true }); }
});
test('only the current hash earns a long-lived cache header', () => {
  const file = path.join(publicDir, 'model-settings.js');
  const current = response({ v: hashOf('model-settings.js') }); assets.cacheHeaders(current, file);
  assert.equal(current.headers['Cache-Control'], 'public, max-age=31536000, immutable');
  const stale = response({ v: 'abc' }); assets.cacheHeaders(stale, file);
  assert.equal(stale.headers['Cache-Control'], 'no-cache');
  const bare = response({}); assets.cacheHeaders(bare, file);
  assert.equal(bare.headers['Cache-Control'], 'no-cache');
});

test("the screen viewer names its code with each file's hash, and a changed file gets a new address", () => {
  const page = fs.readFileSync(path.join(publicDir, 'novnc', 'vnc_lite.html'), 'utf8');
  const stamped = assets.stampImports(page, '/novnc/');
  for (const name of ['closedhand-screen.js', 'core/rfb.js']) assert.ok(stamped.includes(`from './${name}?v=${hashOf('novnc/' + name)}'`), name);
  assert.doesNotMatch(stamped, /from '\.\/[^'?]+\.js'/, 'every import carries its hash');
  assert.equal(assets.stampImports("import x from './nowhere.js';", '/novnc/'), "import x from './nowhere.js';", 'a missing file is left as it was');
  const viewer = response({ v: hashOf('novnc/closedhand-screen.js') }); assets.cacheHeaders(viewer, path.join(publicDir, 'novnc', 'closedhand-screen.js'));
  assert.equal(viewer.headers['Cache-Control'], 'public, max-age=31536000, immutable');
  const server = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'server.js'), 'utf8');
  assert.match(server, /app\.use\("\/novnc", \(req, res, next\) => \{\n\s*if \(req\.method !== "GET" \|\| req\.path !== "\/vnc_lite\.html"\) return next\(\);\n\s*res\.set\("Cache-Control", "no-cache"\);\n\s*res\.type\("html"\)\.send\(assets\.stampImports\([\s\S]*?\}, express\.static\(path\.join\(__dirname, "public", "novnc"\), \{ setHeaders: assets\.cacheHeaders \}\)\);/, 'the page first, then the folder');
});
test('every served page is stamped', () => {
  for (const name of fs.readdirSync(path.join(__dirname, '..', 'webapp', 'views')).filter(f => f.endsWith('.html'))) {
    const html = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'views', name), 'utf8');
    for (const lang of ['en-GB', 'ja']) {
      const sent = [];
      assets.sendPage({ req: { headers: { 'accept-language': lang }, query: {} }, vary() { return this; }, type() { return this; }, send(body) { sent.push(body); } }, name);
      assert.equal(sent.length, 1);
      assert.doesNotMatch(sent[0], /(?:src|href)="\/[^"?#]+\.(?:js|css)"/, name + ' still has an unstamped local script or stylesheet');
      if (/(?:src|href)="\/[^"?#]+\.(?:js|css)"/.test(html)) assert.match(sent[0], /\?v=[0-9a-f]{12}"/);
      assert.equal(/words-ja\.js/.test(sent[0]), lang === 'ja', name + ' in ' + lang);
      assert.equal(/words-app-ja\.js/.test(sent[0]), lang === 'ja' && !/^(setup|login|setup-code|claimed|sign-in-here)\.html$/.test(name), name + ' in ' + lang + ': the dashboard and chat list only where it is needed');
    }
  }
});

// Opening the sandbox computer asked for the viewer's 45 files again every
// time: about five seconds through the relay, in waves, before the screen
// could connect (measured 2026-12-01). The viewer now sits at an address of
// its own version, every file kept a year, the first open asking for all of
// them at once; and the page asks for its pass first, waiting only while
// the sandbox computer starts.
test('the screen viewer is kept by the browser, version by version, and named whole up front', () => {
  const read = (f) => require('node:fs').readFileSync(require('node:path').join(__dirname, '..', f), 'utf8');
  const assets = require('../webapp/assets');
  const view = assets.viewer();
  assert.match(view.version, /^[0-9a-f]{12}$/);
  for (const m of ['core/rfb.js', 'closedhand-screen.js', 'core/decoders/tight.js']) assert.ok(view.modules.includes(m), m);
  assert.ok(!view.modules.some((m) => m.startsWith('app/')), "noVNC's own app is not the viewer");
  assert.equal(assets.viewer(), view, 'worked out once while nothing changes');
  const server = read('webapp/server.js');
  assert.match(server, /res\.locals\.viewerCache = current \? "public, max-age=31536000, immutable" : "no-cache";/);
  assert.match(server, /`    <link rel="modulepreload" href="\.\/\$\{m\}">`/);
  assert.match(server, /res\.json\(\{ token, viewer: "\/novnc\/v\/" \+ assets\.viewer\(\)\.version \+ "\/vnc_lite\.html" \}\);/);
  const page = read('webapp/views/index.html');
  assert.match(page, /var page = \/\^\\\/novnc\\\/v\\\/\[0-9a-f\]\{12\}\\\/vnc_lite\\\.html\$\/\.test\(viewer \|\| ''\) \? viewer : '\/novnc\/vnc_lite\.html';/);
  assert.match(page, /function monWatchScreen\(\) \{\n[^\n]*\n[^\n]*\n\s+monConnectScreen\(\)\.catch\(function \(\) \{\}\)\.then\(function \(\) \{ monCheckSandbox\(\); \}\);/, 'the pass first');
  assert.match(page, /async function monFetchPass\(\) \{\n\s+var resp = await fetch\('\/api\/sandbox\/vnc-token'\);/);
});
