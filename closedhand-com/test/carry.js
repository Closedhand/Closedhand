// The home page's conversation, carried into Closedhand: kept in the
// visitor's browser (public/ask.js) and handed back by /carry (public/carry.js)
// to the computer the browser is on, once. No database needed.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
// The conversation is kept in the visitor's browser and carried into
// Closedhand once it is set up: /carry hands it back to the computer this
// browser is on, after "#", and forgets it here.
test('the home page conversation is kept in this browser, and /carry hands it only to this computer, once', () => {
  const vm = require('node:vm');
  const carry = fs.readFileSync(path.join(__dirname, '..', 'public', 'carry.js'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'ask.js'), 'utf8');
  const state = 'a'.repeat(32);
  const turns = [{ role: 'user', text: 'Is it safe to eat raw cookie dough?', at: 1765000000000 }, { role: 'assistant', text: 'Mostly, if the flour is heat-treated.', at: 1765000004000 }];
  const run = (hash, saved, theme = null, store = new Map()) => {
    if (saved) store.set('ch-ask', JSON.stringify(saved));
    const went = [], line = { textContent: '' };
    vm.runInNewContext(carry, {
      URL, URLSearchParams, JSON, Date,
      window: { closedhandTheme: { shared: () => theme } },
      location: { hash, replace: (to) => went.push(to) },
      localStorage: { getItem: (k) => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) },
      document: { getElementById: () => line },
    });
    return { went, left: store.has('ch-ask'), line: line.textContent, here: JSON.parse(store.get('closedhand-here') || 'null') };
  };
  const back = (b) => '#' + new URLSearchParams({ back: b, state });

  const home = run(back('http://localhost:3000/'), { at: Date.now(), turns });
  assert.equal(home.went.length, 1);
  const to = new URL(home.went[0]);
  assert.equal(to.origin + to.pathname, 'http://localhost:3000/');
  const p = new URLSearchParams(to.hash.slice(1));
  assert.equal(p.get('state'), state);
  assert.deepEqual(JSON.parse(p.get('carry')), turns);
  assert.equal(home.left, false, 'forgotten here once handed back');

  for (const elsewhere of ['https://evil.example/', 'http://evil.example/', 'http://localhost:3000/setup', 'http://user:pw@localhost:3000/', 'javascript:alert(1)']) {
    const r = run(back(elsewhere), { at: Date.now(), turns });
    assert.deepEqual(r.went, [], 'never to ' + elsewhere);
    assert.equal(r.left, true, 'and kept for this computer');
  }
  const valueless = run('#' + new URLSearchParams({ back: 'http://127.0.0.1:3000/', state: 'short' }), { at: Date.now(), turns });
  assert.deepEqual(valueless.went, ['http://127.0.0.1:3000/'], 'without a one-time value, back with nothing');
  assert.equal(valueless.left, true, 'the conversation only with a one-time value');
  const old = run(back('http://127.0.0.1:3000/'), { at: Date.now() - 8 * 24 * 3600 * 1000, turns });
  assert.equal(new URLSearchParams(new URL(old.went[0]).hash.slice(1)).get('carry'), null, 'past 7 days, nothing goes');
  const none = run(back('http://[::1]:3000/'), null);
  assert.equal(new URLSearchParams(new URL(none.went[0]).hash.slice(1)).get('state'), state, 'nothing kept: back with only the value');

  // Light or dark as picked here goes back too, as setup first opens (no
  // one-time value) and with the conversation; never anywhere else.
  const setup = run('#' + new URLSearchParams({ back: 'http://localhost:3000/' }), { at: Date.now(), turns }, 'dark.1765000000000');
  assert.deepEqual(setup.went, ['http://localhost:3000/#theme=dark.1765000000000']);
  assert.equal(setup.left, true, 'the conversation waits for the web chat');
  const both = new URLSearchParams(new URL(run(back('http://localhost:3000/'), { at: Date.now(), turns }, 'light.1765000000000').went[0]).hash.slice(1));
  assert.equal(both.get('theme'), 'light.1765000000000');
  assert.deepEqual(JSON.parse(both.get('carry')), turns);
  assert.deepEqual(run('#' + new URLSearchParams({ back: 'https://evil.example/' }), null, 'dark.1765000000000').went, []);
  // This browser is on the computer running Closedhand: its address there,
  // and its personal URL once it has one, kept for Sign in and My Closedhand
  // (Safari never lets a website look on localhost). Only those two addresses.
  const kept = new Map();
  assert.deepEqual(run('#' + new URLSearchParams({ back: 'http://localhost:3002/' }), null, null, kept).here, { local: 'http://localhost:3002' }, 'setup, before a personal URL');
  assert.deepEqual(run('#' + new URLSearchParams({ back: 'http://localhost:3002/', state, url: 'https://quiet-otter-11.closedhand.ai' }), null, null, kept).here,
    { local: 'http://localhost:3002', url: 'https://quiet-otter-11.closedhand.ai' }, 'the web chat, with it');
  assert.deepEqual(run('#' + new URLSearchParams({ back: 'http://localhost:3002/' }), null, null, kept).here.url, 'https://quiet-otter-11.closedhand.ai', 'a pass without it keeps it');
  assert.equal(run('#' + new URLSearchParams({ back: 'http://localhost:3000/' }), null, null, kept).here.url, undefined, 'never for another address here');
  for (const url of ['https://evil.example', 'http://quiet-otter-11.closedhand.ai', 'https://quiet-otter-11.closedhand.ai:8443', 'https://a.b.closedhand.ai']) {
    assert.equal(run('#' + new URLSearchParams({ back: 'http://localhost:3000/', url })).here.url, undefined, 'never ' + url);
  }
  assert.equal(run('#' + new URLSearchParams({ back: 'https://evil.example/', url: 'https://quiet-otter-11.closedhand.ai' })).here, null, 'nothing kept for anywhere else');
  const theme = fs.readFileSync(path.join(__dirname, '..', 'public', 'theme.js'), 'utf8');
  assert.match(theme, /function shared\(\) \{ return pickedAt\(\) \? \(picked\(\) \|\| 'device'\) \+ '\.' \+ pickedAt\(\) : null; \}/);
  assert.match(theme, /a\.href = url\.href \+ '#theme=' \+ shared\(\);/, "one place forms it");

  // The box keeps it for 7 days, shows it again, and says it will be waiting.
  assert.match(script, /var KEY = 'ch-ask', KEPT = 7 \* 24 \* 3600 \* 1000;/);
  assert.match(script, /state\.turns = turns\.concat\(\[turn\]\);\n        keep\(\);/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /app\.get\('\/carry', page\('carry\.html'\)\);/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'views', 'privacy.html'), 'utf8'), /Your browser keeps the conversation for 7 days/);
});

// The chat someone signed up has before Closedhand is on a computer
// (public/chat.js): the same way, and to their personal URL too, where their
// phone opens Closedhand, but only when the account signed in here holds it.
test('the chat is handed on as one conversation, to this computer or to the signed-in account\'s own personal URL alone', async () => {
  const vm = require('node:vm');
  const carry = fs.readFileSync(path.join(__dirname, '..', 'public', 'carry.js'), 'utf8');
  const state = 'b'.repeat(32), at = 1765000000000;
  const chat = { who: 'ab12', turns: [{ role: 'user', text: 'Draw a red kite', at }, { role: 'assistant', text: '[picture square] A red kite over a green hill', at: at + 5000 }] };
  const run = async (back, { url = null, turns = chat.turns } = {}) => {
    const store = new Map([['ch-chat', JSON.stringify({ ...chat, turns })], ['ch-ask', JSON.stringify({ at: Date.now(), turns: [{ role: 'user', text: 'old', at }, { role: 'assistant', text: 'older', at }] })]]);
    const went = [], dropped = [];
    const window = { indexedDB: {} };
    vm.runInNewContext(carry, {
      URL, URLSearchParams, JSON, Date, window, indexedDB: { deleteDatabase: n => dropped.push(n) },
      fetch: async () => ({ json: async () => ({ signedIn: !!url, url }) }),
      location: { hash: '#' + new URLSearchParams({ back, state }), replace: to => went.push(to) },
      localStorage: { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) },
      document: { getElementById: () => ({}) },
    });
    await new Promise(r => setTimeout(r, 5));
    const p = went[0] && new URLSearchParams(new URL(went[0]).hash.slice(1));
    return { to: went[0] && new URL(went[0]).origin, state: p?.get('state'), carried: p && JSON.parse(p.get('carry')), kept: store.has('ch-chat'), dropped };
  };
  const said = [{ role: 'user', text: 'Draw a red kite', at }, { role: 'assistant', text: 'A picture: A red kite over a green hill', at: at + 5000 }];
  assert.deepEqual(await run('http://localhost:3000/'), { to: 'http://localhost:3000', state, carried: said, kept: false, dropped: ['ch-chat'] }, 'the chat, which began with the box, and never both');
  const home = 'https://quiet-otter-11.closedhand.ai';
  assert.deepEqual(await run(home + '/', { url: home }), { to: home, state, carried: said, kept: false, dropped: ['ch-chat'] });
  for (const url of [null, 'https://other-otter-12.closedhand.ai']) assert.deepEqual(await run(home + '/', { url }), { to: home, state, carried: null, kept: true, dropped: [] }, 'nothing for anyone else\'s, and it stays here');
  assert.equal((await run('https://quiet-otter-11.closedhand.ai.evil.example/', { url: home })).to, undefined);
  // As much as an address holds, its latest first to go.
  const long = Array.from({ length: 300 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', text: i + ' ' + 'words '.repeat(600), at: at + i }));
  const { carried } = await run('http://localhost:3000/', { turns: long });
  assert.ok(carried.length > 50 && carried.length % 2 === 0 && encodeURIComponent(JSON.stringify(carried)).length <= 400000, String(carried.length));
  assert.equal(carried.at(-1).text, long.at(-1).text.trim() + ' ');
  assert.equal(carried[0].role, 'user');
});

test('three questions a visitor a day unless set otherwise', () => {
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'ask.js'), 'utf8'), /Number\(env\.ASK_PER_VISITOR_DAY \|\| 3\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'ask.js'), 'utf8'), /var state = \{ key: null, left: null, of: 3,/);
});
