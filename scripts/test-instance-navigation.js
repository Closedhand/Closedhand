const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const read = name => fs.readFileSync(require.resolve('../webapp/' + name), 'utf8');
test('the dashboard at its own address is a page of its own; in the web chat it is the panel', () => {
  const html = read('views/dashboard.html');
  assert.doesNotMatch(html, /location\.replace\("\/\?dash="/, 'no bounce to the web chat with the panel over it');
  const start = html.indexOf("  if (window.parent !== window) {\n    document.documentElement.classList.add('in-slideover');");
  const source = html.slice(start, html.indexOf('</script>', start));
  const run = framed => {
    const classes = new Set(), top = {};
    const window = { parent: framed ? { document: { getElementById: () => ({ classList: { contains: () => false } }) } } : null, location: { hash: '#agents', replace() { assert.fail('the dashboard never sends the browser elsewhere'); } } };
    if (!framed) window.parent = window;
    vm.runInNewContext(source, { window, location: window.location, document: { documentElement: { classList: { add: c => classes.add(c) } } } });
    return classes;
  };
  assert.deepEqual([...run(false)], ['as-page']);
  assert.deepEqual([...run(true)], ['in-slideover']);
  // The page's bar: the panel's bar, with the way to the web chat where the panel has its close.
  const bar = html.slice(html.indexOf('<div class="dash-slide-header page-bar">'), html.indexOf('<div class="container dashboard-container"'));
  assert.match(bar, /<span class="ch-page-name">Dashboard<\/span>/);
  assert.match(bar, /<a href="\/" class="deep">Web chat<\/a>/);
  assert.doesNotMatch(html, /id="chat-fab"/, 'no second way to the web chat');
});
test('incomplete setup retains the requested app destination; completion opens only a local app route', async () => {
  const server = read('server.js'); let handler, destination, ready = false, served, claimed = false, available = true;
  const start = server.indexOf('async function setupComplete');
  vm.runInNewContext(server.slice(start, server.indexOf('app.get("/dashboard"', start)), {
    app: { get: (_, fn) => { handler = fn; } }, URLSearchParams, readCookie: () => null, addressedLocally: () => false,
    require: name => name === './phone-registration' ? { status: () => ({}), serviceAvailable: async () => available } : { getSetupState: async () => ({ ready }) },
    getRuntimeConf: async key => key === 'PHONE_ADDRESS_NAME' && claimed ? 'amber-fox-42' : null,
    assets: { sendPage: (_, name) => { served = name; } },
  });
  await handler({ originalUrl: '/?dash=%23agents' }, { redirect: value => { destination = value; } });
  assert.equal(destination, '/setup?next=%2F%3Fdash%3D%2523agents');
  // Ready but no personal URL: still setup, unless closedhand.com can't give one out.
  ready = true; destination = null; served = null;
  await handler({ originalUrl: '/' }, { redirect: value => { destination = value; } });
  assert.equal(destination, '/setup?claim=1', 'setup is told why, so it can point at the claim'); assert.equal(served, null);
  available = false; await handler({}, {}); assert.equal(served, 'index.html', 'an outage never locks anyone out');
  available = true; claimed = true; served = null; await handler({}, {}); assert.equal(served, 'index.html');
  const setup = read('views/setup.html'); const begin = setup.indexOf('  function setupDestination()');
  const source = setup.slice(begin, setup.indexOf('  document.querySelectorAll', begin));
  for (const [next, expected] of [['/?dash=%23agents', '/?dash=%23agents'], ['//evil.example/', '/'], ['/setup', '/'], ['/\\evil.example/', '/'], ['/', '/']]) {
    const context = vm.createContext({ URL, URLSearchParams, location: { origin: 'https://instance.example', search: '?next=' + encodeURIComponent(next) } });
    vm.runInContext(source, context); assert.equal(context.setupDestination(), expected);
  }
});
