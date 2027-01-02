// The home page's question box (lib/ask.js, public/ask.js, public/ask-private.js)
// against a real Postgres, in a database of its own. The provider is a
// stand-in, and so is the sealed hardware: it really opens what the page
// encrypts and seals its answer to the page's key. Nothing leaves this machine.
// Run: DATABASE_URL=postgres://... node --test closedhand-com/test/ask.js
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Pool } = require('pg');
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
const { migrate } = require('../lib/db');
const near = require('../lib/near-private');
const page = require('../public/ask-private.js');
const asking = require('../lib/ask');
const includedAi = require('../lib/included-ai');
const { nearAi, SIGN_IN, BROWSER } = require('./near-ai');

const NAME = 'closedhand_ask_test';
let admin, db;
before(async () => {
  admin = new Pool({ connectionString: process.env.DATABASE_URL });
  await admin.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin.query(`CREATE DATABASE ${NAME}`);
  const url = new URL(process.env.DATABASE_URL);
  url.pathname = '/' + NAME;
  db = new Pool({ connectionString: url.toString() });
  await migrate(db);
});
after(async () => {
  await db?.end();
  await admin?.query(`DROP DATABASE IF EXISTS ${NAME}`);
  await admin?.end();
});

// Five questions a visitor here, set outright: these tests are of how the box
// works, not of its default (three, test/carry.js).
const ENV = { TOKEN_ENCRYPTION_KEY: process.env.TOKEN_ENCRYPTION_KEY, NEAR_REFRESH_TOKEN: SIGN_IN, NEAR_USER_AGENT: BROWSER, ASK_PER_VISITOR_DAY: '5' };
// The sealed hardware: a key of its own, everything it was sent, and what it
// does next (answer, fail, or have a newer key).
function hardware() {
  const keys = near.clientKeys();
  const h = { keys, got: [], warmed: 0, mode: null, refusals: 0, calls: 0, stopped: [], models: [], drew: [], starts: null, midway: null };
  h.near = {
    seal: near.seal,
    warm: async (conn, model) => {
      h.warmed++; h.models.push(model);
      if (h.refusals-- > 0) throw Object.assign(new Error('the proof request returned HTTP 401'), { status: 401 });
      return keys.publicHex;
    },
    // A picture from a description only it can read, encrypted to who asked.
    image: async (conn, body, { sealed }) => {
      if (h.mode === 'down') throw new Error('no proof');
      if (sealed.modelKey !== keys.publicHex) throw Object.assign(new Error('another key'), { status: 409, code: 'near_other_key', key: keys.publicHex });
      if (h.mode === 'refused') return { ok: false, status: 402, json: async () => ({}) };
      if (h.noHint && /^\d\dx/.test(body.size)) return { ok: false, status: 400, json: async () => ({}) };
      h.drew.push({ body, prompt: near.open(body.prompt, keys.x25519Secret) });
      return { ok: true, status: 200, json: async () => ({ data: [{ b64_json: near.seal(h.picture ? h.picture(body.size) : Buffer.from('a picture').toString('base64'), Buffer.from(sealed.clientKey, 'hex')) }] }) };
    },
    // Answers as it writes: a first empty piece, then the words in three
    // pieces, each encrypted on its own. h.starts says how long each call
    // waits before its first piece.
    relay: async (conn, body, sealed, { signal, onChunk } = {}) => {
      const call = h.calls++, wait = (h.starts || [])[call] || 0;
      if (wait) await new Promise((resolve, reject) => { const t = setTimeout(resolve, wait); signal?.addEventListener('abort', () => { clearTimeout(t); h.stopped.push(call); reject(signal.reason); }, { once: true }); });
      if (h.mode === 'down') throw Object.assign(new Error('NEAR AI could not prove its enclave'), { code: 'near_unproven' });
      if (sealed.modelKey !== keys.publicHex) throw Object.assign(new Error('another key'), { status: 409, code: 'near_other_key', key: keys.publicHex });
      if (h.mode === 'refused') return { ok: false, status: 402, json: async () => ({ error: 'spent' }) };
      assert.equal(body.stream, undefined, 'near-private asks for the stream itself');
      h.got.push({ call, conn, body, sealed, opened: body.messages.map(m => ({ role: m.role, text: near.open(m.content, keys.x25519Secret) })) });
      const said = 'Answer to: ' + h.got.at(-1).opened.at(-1).text + (h.starts ? ' (copy ' + (call + 1) + ')' : '');
      const piece = content => onChunk({ id: 'chatcmpl-1', choices: [{ index: 0, delta: { content } }] });
      piece('');
      const third = Math.ceil(said.length / 3);
      for (const [i, part] of [said.slice(0, third), said.slice(third, 2 * third), said.slice(2 * third)].entries()) {
        if (i === 1 && h.mode === 'unsigned') throw Object.assign(new Error('NEAR AI\'s reply could not be verified'), { code: 'near_unsigned' });
        if (i === 1 && h.midway) await h.midway();
        if (signal?.aborted) throw signal.reason;
        piece(near.seal(part, Buffer.from(sealed.clientKey, 'hex')));
      }
      onChunk({ id: 'chatcmpl-1', choices: [], usage: { completion_tokens: 3 } });
      return { ok: true, status: 200, json: async () => ({ id: 'chatcmpl-1' }) };
    },
  };
  return h;
}
async function setup({ env = {}, clock } = {}) {
  // A fresh stand-in provider each time, so the sign-in kept for the last one goes too.
  await db.query('TRUNCATE site_asks, site_ask_counts, site_ask_key, near_session, chat_days');
  const provider = nearAi(), h = hardware();
  const ai = includedAi.create({ db, env: { ...ENV, ...env }, request: provider.request });
  const ask = asking.create({ db, env: { ...ENV, ...env }, includedAi: ai, near: h.near, newKeyWait: 1, secondAfter: 40, ...(clock ? { now: clock } : {}) });
  return { ask, ai, provider, h };
}
// What the page does with a conversation: every turn encrypted to the key
// closedhand.com gave it, and a key of its own for the answer.
// Asks, and reads the pieces of the answer as the page would.
async function answer(ask, sent, ip, signal) {
  const pieces = [];
  const out = await ask.ask(sent.body, ip, piece => pieces.push(piece), signal);
  let text = '';
  for (const piece of pieces) text += await page.open(piece, sent.mine.secret);
  return { ...out, pieces, text };
}
async function fromPage(key, turns) {
  const mine = page.keys();
  const messages = [];
  for (const [i, text] of turns.entries()) messages.push({ role: i % 2 ? 'assistant' : 'user', content: await page.seal(text, key) });
  return { mine, body: { key, client: mine.publicHex, messages } };
}
const today = async () => (await db.query('SELECT asks, askers, capped, went FROM site_asks')).rows[0] || { asks: 0, askers: 0, capped: 0, went: 0 };

test("the page's encryption is the one every Closedhand uses: each part matches Node's, and a field opens only for its key", async () => {
  for (let n = 0; n < 12; n++) {
    const key = crypto.randomBytes(32), nonce = crypto.randomBytes(24), plain = crypto.randomBytes(n * 41);
    assert.deepEqual(Buffer.from(page.xchachaSeal(key, nonce, plain)), near.xchachaSeal(key, nonce, plain), 'XChaCha20-Poly1305');
    assert.deepEqual(Buffer.from(page.xchachaOpen(key, nonce, near.xchachaSeal(key, nonce, plain))), plain);
    assert.deepEqual(Buffer.from(page.hchacha20(key, nonce.subarray(0, 16))), near.hchacha20(key, nonce.subarray(0, 16)), 'HChaCha20');
    const a = crypto.generateKeyPairSync('x25519'), b = crypto.generateKeyPairSync('x25519');
    const secret = Buffer.from(a.privateKey.export({ format: 'jwk' }).d, 'base64url'), other = Buffer.from(b.publicKey.export({ format: 'jwk' }).x, 'base64url');
    assert.deepEqual(Buffer.from(page.x25519(secret, other)), crypto.diffieHellman({ privateKey: a.privateKey, publicKey: b.publicKey }), 'X25519');
    const ed = Buffer.from(near.clientKeys().publicHex, 'hex');
    assert.deepEqual(Buffer.from(page.edToX25519(ed)), near.edToX25519(ed), 'an Ed25519 key to its X25519 one');
  }
  const tampered = near.xchachaSeal(Buffer.alloc(32, 1), Buffer.alloc(24, 2), Buffer.from('as sent'));
  tampered[0] ^= 1;
  assert.throws(() => page.xchachaOpen(Buffer.alloc(32, 1), Buffer.alloc(24, 2), tampered), /not what was sent/);

  // The page seals, the sealed hardware opens; the hardware seals, the page opens.
  const enclave = near.clientKeys();
  const question = 'What did the council decide about Harbour Row? Café, naïve, 東京.';
  assert.equal(near.open(await page.seal(question, enclave.publicHex), enclave.x25519Secret), question);
  const mine = page.keys();
  assert.match(mine.publicHex, /^[0-9a-f]{64}$/);
  const answer = near.seal('Only the page that asked reads this.', Buffer.from(mine.publicHex, 'hex'));
  assert.equal(await page.open(answer, mine.secret), 'Only the page that asked reads this.');
  await assert.rejects(page.open(answer, page.keys().secret), /not what was sent/);
});

test('a question goes to the sealed hardware encrypted, with closedhand.com\'s instruction beside it, and its answer comes back for the page alone', async () => {
  const { ask, h } = await setup();
  const key = await ask.key();
  assert.equal(key, h.keys.publicHex, 'the page is given the proven key');
  const question = 'Is the Fixture Street bridge safe to cross?';
  const asked = await fromPage(key, [question]), { mine } = asked;
  const out = await answer(ask, asked, '203.0.113.7');
  assert.equal(out.status, 200);
  assert.deepEqual(out.body, { left: 4 });
  assert.equal(out.pieces.length, 3, 'as it is written, the empty first piece left out');
  assert.ok(out.pieces.every(p => /^[0-9a-f]+$/.test(p)), 'closedhand.com hands on ciphertext');
  assert.equal(out.text, 'Answer to: ' + question, 'which the page\'s own code opens, piece by piece');

  const sent = h.got[0];
  assert.doesNotMatch(JSON.stringify(sent.body), /Fixture Street|uncensored LLM/, 'nothing readable in what closedhand.com carried');
  assert.deepEqual(sent.opened.map(m => m.role), ['system', 'user']);
  assert.equal(sent.opened[0].text, asking.INSTRUCTION, 'its own instruction, encrypted to the same key');
  assert.equal(sent.opened[1].text, question);
  assert.equal(sent.body.max_tokens, asking.MAX_TOKENS);
  assert.deepEqual(sent.body.chat_template_kwargs, { enable_thinking: false }, 'the first question answers at once');
  assert.equal(sent.body.model, 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated');
  assert.deepEqual(sent.sealed, { modelKey: key, clientKey: mine.publicHex }, 'the answer is for the page\'s key, never one of closedhand.com\'s');
  assert.match(sent.conn.apiKey, /^sk-/, 'with closedhand.com\'s own key at the provider');

  // A follow-up carries the conversation so far, each turn encrypted afresh.
  const next = await fromPage(key, [question, 'Answer to: ' + question, 'And at night?']);
  assert.equal((await ask.ask(next.body, '203.0.113.7')).status, 200);
  assert.deepEqual(h.got[1].opened.map(m => m.role), ['system', 'user', 'assistant', 'user']);
  assert.deepEqual(h.got[1].body.chat_template_kwargs, { enable_thinking: true }, 'a follow-up thinks first: answered at once, it gave way to a misreading');
  assert.equal(h.got[1].body.max_tokens, asking.MAX_TOKENS + asking.THINKING_TOKENS, 'with room to think on top of the answer');
  assert.deepEqual(await today(), { asks: 2, askers: 1, capped: 0, went: 0 }, 'only the day\'s totals are kept');
  const kept = JSON.stringify((await db.query('SELECT * FROM site_asks')).rows);
  assert.doesNotMatch(kept, /203\.0\.113|Fixture/, 'no address and no words');
});

test('a restart gives nobody their free messages or their clear picture again, and the day over, nothing of who asked is left', async () => {
  let at = Date.parse('2026-03-03T10:00:00Z');
  const env = { ASK_PER_VISITOR_DAY: '3' };
  const { ask, ai, h } = await setup({ env, clock: () => at });
  const start = () => asking.create({ db, env: { ...ENV, ...env }, includedAi: ai, near: h.near, newKeyWait: 1, secondAfter: 40, now: () => at });
  const key = await ask.key(), ip = '203.0.113.77';
  const say = async (on, from = ip) => on.ask((await fromPage(key, ['A question from a fixture'])).body, from);
  const rows = async () => (await db.query("SELECT to_char(day, 'YYYY-MM-DD') AS day, who, n FROM site_ask_counts")).rows;
  const sum = async () => (await rows()).reduce((t, r) => t + r.n, 0);
  const until = async n => { for (let i = 0; i < 200 && await sum() !== n; i++) await new Promise(r => setTimeout(r, 10)); assert.equal(await sum(), n); };
  assert.equal((await say(ask)).body.left, 2);
  assert.equal((await say(ask)).body.left, 1);
  h.picture = size => Buffer.from(`a picture of ${size}`).toString('base64');
  const draw = async on => on.homePicture((await drawing(await on.key(asking.PICTURES.model))).body, ip);
  assert.equal((await draw(ask)).kept, undefined, 'the first picture is clear');
  await until(5); // the connection and the network it is on, twice, and the picture
  const again = start();
  assert.match((await draw(again)).kept, /^[\w-]+\.\d+$/, 'and the next is locked, restarted or not');
  assert.equal(await again.left(ip), 1);
  assert.equal((await say(again)).body.left, 0);
  assert.equal((await say(again)).status, 429);
  assert.equal(await again.left('203.0.113.78'), 3, 'someone else has their own');
  await until(8);
  assert.equal((await say(start())).status, 429, 'however often it restarts');
  const first = await rows();
  assert.doesNotMatch(JSON.stringify(first), /203\.0|network|picture/, 'no address, nor what was counted');
  assert.ok(first.every(r => /^[0-9a-f]{64}$/.test(r.who)));
  // The next day starts afresh, with nothing that ties it to the last.
  at += 24 * 3600 * 1000;
  await again.sweep();
  assert.deepEqual(await rows(), []);
  assert.equal((await say(again)).body.left, 2);
  await until(2);
  assert.ok((await rows()).every(r => !first.some(f => f.who === r.who)));
});

test('a visitor has a few questions a day; others still have theirs, and the day has a total for everyone', async () => {
  let at = Date.parse('2026-03-03T10:00:00Z');
  const { ask, h } = await setup({ env: { ASK_PER_VISITOR_DAY: '2', ASK_PER_DAY: '3' }, clock: () => at });
  const key = await ask.key();
  const one = async ip => ask.ask((await fromPage(key, ['A question from a fixture'])).body, ip);
  assert.equal((await one('203.0.113.1')).body.left, 1);
  assert.equal((await one('203.0.113.1')).body.left, 0);
  const third = await one('203.0.113.1');
  assert.deepEqual([third.status, third.body.error, third.body.left], [429, 'limit', 0]);
  assert.equal(h.got.length, 2, 'the third never went');
  assert.equal(await ask.left('203.0.113.1'), 0);
  assert.equal(await ask.left('203.0.113.2'), 2, 'someone else has their own');
  assert.equal((await one('203.0.113.2')).status, 200);
  const full = await one('203.0.113.2');
  assert.deepEqual([full.status, full.body.error], [503, 'busy'], 'the day\'s total for everyone is reached');
  assert.equal(h.got.length, 3);
  assert.deepEqual(await today(), { asks: 3, askers: 2, capped: 1, went: 0 });

  // The next day both start again.
  at += 24 * 3600 * 1000;
  assert.equal(await ask.left('203.0.113.1'), 2);
  assert.equal((await one('203.0.113.1')).status, 200);
});

// An internet provider can hand one customer a whole /48 of connections.
test('one customer with many connections cannot use up the day for everyone', async () => {
  const { ask } = await setup({ env: { ASK_PER_VISITOR_DAY: '1' } });
  const key = await ask.key(), from = async ip => (await ask.ask((await fromPage(key, ['A question from a fixture'])).body, ip)).status;
  assert.equal(await from('2001:db8:7::1'), 200);
  assert.equal(await from('2001:db8:7:0:5::1'), 429, 'one connection, however its address is written');
  for (let i = 1; i < 10; i++) assert.equal(await from(`2001:db8:7:${i}::1`), 200);
  assert.equal(await from('2001:db8:7:99::1'), 429, 'ten visitors\' worth, then no more');
  assert.equal(await from('2001:db8:8:1::1'), 200, 'others still have theirs');
});

test('a request that is not a short encrypted conversation is turned away before anything is sent', async () => {
  const { ask, h } = await setup();
  const key = await ask.key(), good = (await fromPage(key, ['A question'])).body;
  const bad = [
    { ...good, messages: [{ role: 'user', content: 'in plain words' }] },
    { ...good, messages: [{ role: 'system', content: good.messages[0].content }] },
    { ...good, messages: [...good.messages, { role: 'user', content: good.messages[0].content }] },
    { ...good, messages: [{ role: 'user', content: 'ab'.repeat(5000) }] },
    { ...good, messages: Array.from({ length: 11 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: good.messages[0].content })) },
    { ...good, messages: [] },
    { ...good, key: 'not a key' },
    { ...good, client: undefined },
    { ...good, messages: [{ ...good.messages[0], tool_calls: [] }, { role: 'assistant', content: good.messages[0].content }] },
    null,
  ];
  for (const body of bad) assert.equal((await ask.ask(body, '203.0.113.9')).status, 400);
  assert.equal(h.got.length, 0);
  assert.equal(await ask.left('203.0.113.9'), 5, 'and costs the visitor nothing');
  // Only the role and the encrypted words of each turn are passed on.
  await ask.ask({ ...good, messages: [{ ...good.messages[0], name: 'x', tool_calls: [{ id: 'y' }] }], tools: [{}], model: 'another', max_tokens: 99999 }, '203.0.113.9');
  assert.deepEqual(Object.keys(h.got[0].body).sort(), ['chat_template_kwargs', 'max_tokens', 'messages', 'model']);
  assert.deepEqual(Object.keys(h.got[0].body.messages[1]), ['role', 'content']);
  assert.equal(h.got[0].body.max_tokens, asking.MAX_TOKENS);
});

test('a question that could not be answered is not counted: a new key at the sealed hardware, a failed proof, a provider that refuses', async () => {
  const { ask, ai, provider, h } = await setup();
  const key = await ask.key();
  const stale = await fromPage(near.clientKeys().publicHex, ['Encrypted to a key since replaced']);
  const other = await ask.ask(stale.body, '203.0.113.3');
  assert.deepEqual([other.status, other.body.key], [409, h.keys.publicHex], 'the page is given the proven key to encrypt to again');
  h.mode = 'down';
  const down = await ask.ask((await fromPage(key, ['While it is down'])).body, '203.0.113.3');
  assert.deepEqual([down.status, down.body.error], [503, 'busy']);
  h.mode = 'refused';
  const before = [...provider.keys.keys()];
  assert.equal((await ask.ask((await fromPage(key, ['While its key is spent'])).body, '203.0.113.3')).status, 503);
  assert.equal(await ask.left('203.0.113.3'), 5);
  assert.deepEqual(await today(), { asks: 0, askers: 0, capped: 0, went: 0 });
  // A key the provider turned down is looked at afresh: nearly spent, it is replaced.
  provider.keys.get(before[0]).usage = 19.5;
  h.mode = null;
  assert.equal((await ask.ask((await fromPage(key, ['After'])).body, '203.0.113.3')).status, 200);
  assert.deepEqual([...provider.keys.values()].map(k => k.name), ['Closedhand questions']);
  assert.notEqual([...provider.keys.keys()][0], before[0], 'a new key, the spent one deleted');
  assert.ok(ai);
});

test('an answer the sealed hardware does not sign for, or that stops part way, is taken back and not counted; someone who leaves part way has asked', async () => {
  const { ask, h } = await setup();
  const key = await ask.key();
  h.mode = 'unsigned';
  const unsigned = await answer(ask, await fromPage(key, ['Signed for only when whole']), '203.0.113.9');
  assert.deepEqual([unsigned.status, unsigned.body.error, unsigned.pieces.length], [503, 'busy', 1], 'a piece had gone: the page takes it back');
  assert.equal(await ask.left('203.0.113.9'), 5);
  assert.deepEqual(await today(), { asks: 0, askers: 0, capped: 0, went: 0 });
  h.mode = null;
  const gone = new AbortController();
  h.midway = async () => gone.abort(new Error('the visitor left'));
  const left = await answer(ask, await fromPage(key, ['Read half of']), '203.0.113.9', gone.signal);
  assert.deepEqual([left.status, left.pieces.length], [499, 1]);
  assert.equal(await ask.left('203.0.113.9'), 4, 'or closing the page early would make every question free');
  assert.deepEqual(await today(), { asks: 1, askers: 1, capped: 0, went: 0 });
});

test('leaving before the first word, or for nothing but empty replies, is no way to more messages', async () => {
  const { ask, h } = await setup(), ip = '203.0.113.31';
  const key = await ask.key();
  for (let i = 0; i < 5; i++) {
    const gone = new AbortController();
    h.calls = 0; h.starts = [200, 200];
    const leaving = ask.ask((await fromPage(key, ['A question', 'An answer', 'And another'])).body, ip, () => {}, gone.signal);
    setTimeout(() => gone.abort(new Error('the visitor left')), 5);
    assert.equal((await leaving).status, 499);
  }
  assert.equal(await ask.left(ip), 0);
  assert.equal((await today()).asks, 5);
  h.starts = null;
  assert.equal((await ask.ask((await fromPage(key, ['One more'])).body, ip)).status, 429);
  // Sent together, while the day's count is still being read.
  const other = await setup(), theirs = '203.0.113.32', again = await other.ask.key();
  const sent = await Promise.all(Array.from({ length: 9 }, () => fromPage(again, ['Together'])));
  const all = await Promise.all(sent.map(s => other.ask.ask(s.body, theirs)));
  assert.deepEqual([200, 429].map(n => all.filter(a => a.status === n).length), [5, 4]);
  // Empty replies are given back, but not for ever.
  const relay = h.near.relay, blank = '203.0.113.33';
  h.near.relay = async () => ({ ok: true, status: 200, json: async () => ({}) });
  let asked = 0;
  while ((await ask.ask((await fromPage(key, ['Say nothing'])).body, blank)).status !== 429) assert.ok(++asked <= 10);
  assert.equal(asked, 10);
  h.near.relay = relay;
  // A picture left while it is made stays asked for.
  const artist = '203.0.113.34', gone = new AbortController();
  assert.equal((await ask.ask((await fromPage(key, ['A kite'])).body, artist)).status, 200);
  const image = h.near.image;
  h.near.image = async () => { gone.abort(new Error('the visitor left')); throw gone.signal.reason; };
  const one = await drawing(await ask.key(asking.PICTURES.model));
  await ask.homePicture(one.body, artist, gone.signal);
  h.near.image = image;
  assert.equal((await ask.homePicture(one.body, artist)).status, 429);
});

test('a question with no word after a few seconds is asked again beside the first: whichever starts first is the answer, and the other is stopped', async () => {
  const { ask, h } = await setup();
  const key = await ask.key();
  // The first copy is slow to start: the second answers, and the first is stopped.
  h.starts = [400, 0];
  const second = await answer(ask, await fromPage(key, ['Slow to start']), '203.0.113.10');
  assert.equal(second.text, 'Answer to: Slow to start (copy 2)');
  assert.deepEqual(h.stopped, [0], 'the copy that never started is stopped');
  // The first starts just as the second goes out: the first is the answer, alone.
  h.calls = 0; h.stopped = []; h.starts = [60, 400];
  const first = await answer(ask, await fromPage(key, ['Started in time']), '203.0.113.10');
  assert.equal(first.text, 'Answer to: Started in time (copy 1)', 'never two answers mixed');
  assert.deepEqual(h.stopped, [1]);
  // A quick answer is asked once.
  h.calls = 0; h.stopped = []; h.starts = [0];
  assert.equal((await answer(ask, await fromPage(key, ['Quick']), '203.0.113.10')).text, 'Answer to: Quick (copy 1)');
  await new Promise(r => setTimeout(r, 80));
  assert.equal(h.calls, 1);
  // One that fails at once is not asked again.
  h.calls = 0; h.mode = 'down';
  assert.equal((await answer(ask, await fromPage(key, ['While it is down']), '203.0.113.10')).status, 503);
  await new Promise(r => setTimeout(r, 80));
  assert.equal(h.calls, 1);
  assert.equal(await ask.left('203.0.113.10'), 2, 'three answers counted, however many copies went');
  assert.deepEqual(await today(), { asks: 3, askers: 1, capped: 0, went: 0 });
});

test('a key just made is used for nothing until the provider takes it; a key kept from before is not waited for', async () => {
  const { ask, provider, h } = await setup();
  h.refusals = 2;
  const [key, answered] = await Promise.all([ask.key(), ask.key().then(async k => ask.ask((await fromPage(k, ['Asked as the key was made'])).body, '203.0.113.8'))]);
  assert.equal(key, h.keys.publicHex, 'the first page gets its key, a little later');
  assert.equal(answered.status, 200);
  assert.equal(h.warmed, 4, 'refused twice, taken, then asked for the pages once');
  // After a restart the key is the one kept: a refusal then is not a new key settling.
  const later = hardware();
  later.refusals = 1;
  const again = asking.create({ db, env: ENV, includedAi: includedAi.create({ db, env: ENV, request: provider.request }), near: later.near, newKeyWait: 1 });
  await assert.rejects(again.key(), { status: 401 });
  assert.equal(later.warmed, 1);
});

test('closedhand.com\'s key for the questions is kept sealed across restarts, and the proven key is asked for once a minute at most', async () => {
  let at = Date.parse('2026-03-03T10:00:00Z');
  const { ask, provider, h } = await setup({ clock: () => at });
  await Promise.all([ask.key(), ask.key(), ask.key()]);
  await ask.key();
  assert.equal(h.warmed, 2, 'once to see the new key taken and once for the pages, however many open');
  at += 61000;
  await ask.key();
  assert.equal(h.warmed, 3);
  assert.equal(provider.keys.size, 1);
  const [id, made] = [...provider.keys.entries()][0];
  assert.equal(made.name, 'Closedhand questions');
  assert.equal(made.limit, 20);
  const row = (await db.query('SELECT key_id, sealed FROM site_ask_key')).rows[0];
  assert.equal(row.key_id, id);
  assert.ok(!row.sealed.includes(made.key), 'never in the clear');

  // A restart: the same key, none made or deleted.
  const again = includedAi.create({ db, env: ENV, request: provider.request });
  assert.equal((await again.forAsking()).key, made.key);
  assert.deepEqual([...provider.keys.keys()], [id]);
});

test('with no uncensored LLM to offer, or a day\'s total of none, the box is off', async () => {
  const none = asking.create({ db, env: ENV, includedAi: includedAi.create({ db, env: { TOKEN_ENCRYPTION_KEY: ENV.TOKEN_ENCRYPTION_KEY }, request: nearAi().request }), near: hardware().near });
  assert.equal(none.on(), false);
  assert.deepEqual((await none.ask({}, '203.0.113.4')).body, { error: 'off' });
  const { ask } = await setup({ env: { ASK_PER_DAY: '0' } });
  assert.equal(ask.on(), false);
});

test('the routes: the key and what is left, an answer, and going on to the download counted once for someone who asked', async () => {
  const { ask } = await setup();
  const app = require('express')();
  app.use(require('express').json());
  ask.register(app);
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const at = 'http://127.0.0.1:' + server.address().port;
  try {
    const went = () => fetch(at + '/api/ask/went', { method: 'POST' }).then(r => r.json());
    await went();
    assert.equal((await today()).went, 0, 'someone who never asked is not counted');
    const hello = await (await fetch(at + '/api/ask')).json();
    assert.deepEqual([hello.left, hello.of], [5, 5]);
    assert.equal(hello.name, undefined, 'the answers are Closedhand\'s: the LLM is not named under them');
    const { mine, body } = await fromPage(hello.key, ['Asked over the wire']);
    const post = sent => fetch(at + '/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(sent) });
    const res = await post(body);
    assert.equal(res.headers.get('cache-control'), 'no-store, no-transform');
    assert.match(res.headers.get('content-type'), /^text\/event-stream/);
    const events = (await res.text()).split('\n\n').filter(Boolean).map(e => JSON.parse(e.replace(/^data: /, '')));
    assert.deepEqual(events.at(-1), { done: true, left: 4 }, 'how it ended comes last');
    let text = '';
    for (const e of events.slice(0, -1)) text += await page.open(e.c, mine.secret);
    assert.equal(text, 'Answer to: Asked over the wire');
    // A request that gets no answer is told so in JSON, with its status.
    const refused = await post({ ...body, key: 'no key' });
    assert.deepEqual([refused.status, refused.headers.get('content-type').split(';')[0], (await refused.json()).error], [400, 'application/json', 'That request could not be read.']);
    assert.equal((await (await fetch(at + '/api/ask')).json()).left, 4);
    await went(); await went();
    assert.equal((await today()).went, 1);
    assert.deepEqual((await ask.days()).map(d => [d.asks, d.askers, d.went]), [[1, 1, 1]]);
  } finally { server.close(); }
});

// The chat at closedhand.com/chat, for someone signed up without Closedhand on
// a computer yet (public/chat.js).
const person = async (email, state) => {
  const { id } = (await db.query(`INSERT INTO owners (provider, subject, email, email_verified) VALUES ('google', $1, $1, true) RETURNING id`, [email])).rows[0];
  if (state) await db.query(`INSERT INTO addresses (id, owner_id, secret_hash, hostname, state) VALUES (gen_random_uuid(), $1, $2, $3, $4)`, [id, crypto.randomBytes(32).toString('hex'), email.split('@')[0] + '.closedhand.example', state]);
  return id;
};
const dayOf = async id => (await db.query('SELECT messages, pictures FROM chat_days WHERE owner_id = $1', [id])).rows;

// Someone subscribed: their own key for the chat (includedAi.forChat).
const subscribed = (ai, ...who) => { ai.forChat = Object.assign(async id => (who.includes(id) ? { ...await ai.forAsking(), key: 'sk-hers', made: false } : null), { again: async () => {} }); return who; };

test('the chat is the subscription\'s: nothing is sent for anyone else, and only how many messages is kept', async () => {
  const { ask, ai, h } = await setup({ clock: () => Date.parse('2026-03-03T10:00:00Z') });
  const ana = await person('ana.chat@example.com'), ben = await person('ben.chat@example.com'), key = await ask.key();
  subscribed(ai, ana);
  assert.deepEqual(await ask.chat((await fromPage(key, ['Mine'])).body, ben), { status: 402, body: { error: 'not subscribed' } });
  assert.deepEqual([h.got.length, await dayOf(ben)], [0, []]);
  const one = await ask.chat((await fromPage(key, Array.from({ length: 21 }, (_, i) => 'Turn ' + i))).body, ana);
  assert.deepEqual([one.status, one.body.left], [200, null]);
  assert.equal(h.got[0].opened.length, 22, 'further back than the box goes');
  assert.equal(h.got[0].opened[0].text, asking.chatInstruction('Tuesday, 3 March 2026'));
  assert.deepEqual([h.got[0].body.chat_template_kwargs, h.got[0].body.max_tokens], [{ enable_thinking: true }, asking.CHAT.tokens + asking.THINKING_TOKENS]);
  h.mode = 'down';
  assert.equal((await ask.chat((await fromPage(key, ['While it is down'])).body, ana)).status, 503);
  assert.deepEqual(await dayOf(ana), [{ messages: 1, pictures: 0 }], 'counted only once answered');
  assert.equal((await ask.chat({ messages: [] }, ana)).status, 400);
  assert.doesNotMatch(JSON.stringify((await db.query('SELECT * FROM chat_days')).rows), /Turn/, 'only how many');
});

test('the chat of someone subscribed: no number of messages, on their own key, until their fair use is gone', async () => {
  const { ask, ai, h } = await setup();
  const ana = await person('ana.plus@example.com'), ben = await person('ben.plus@example.com'), key = await ask.key();
  const say = async who => ask.chat((await fromPage(key, ['Hello'])).body, who);
  ai.forChat = Object.assign(async who => (who === ana ? { ...await ai.forAsking(), key: 'sk-hers', made: false } : null), { again: async who => h.stopped.push('again ' + who) });
  let used = 1;
  ai.usage = async () => ({ limit: 10, used });
  await db.query("INSERT INTO plus_subscriptions (owner_id, polar_subscription_id, status) VALUES ($1, 'sub_ana', 'trialing')", [ana]);
  for (let i = 0; i < 3; i++) assert.deepEqual([(await say(ana)).status, h.got.at(-1).conn.apiKey], [200, 'sk-hers']);
  assert.equal((await say(ben)).status, 402);
  h.mode = 'refused';
  assert.deepEqual((await say(ana)).body, { error: 'busy' }, 'turned down with fair use left: try again');
  used = 10;
  assert.deepEqual(await say(ana), { status: 429, body: { error: 'fair use' } });
  assert.equal((await db.query('SELECT messages FROM chat_days WHERE owner_id = $1', [ana])).rows[0].messages, 3);
});

// What the page sends for a picture, and the secret that opens what comes back.
async function drawing(to, shape = 'square', more = {}) { const mine = page.keys(); return { mine, body: { key: to, client: mine.publicHex, shape, prompt: await page.seal('A red kite over a green hill', to), ...more } }; }

test('a picture in the chat: its description is readable by the picture model alone, and the picture by the page alone', async () => {
  const { ask, ai, h } = await setup();
  const ana = await person('ana.picture@example.com'), ben = await person('ben.picture@example.com'), key = await ask.key(asking.PICTURES.model);
  subscribed(ai, ana);
  assert.equal(h.models.at(-1), asking.PICTURES.model, 'the picture model\'s own key');
  const first = await drawing(key, 'portrait');
  assert.equal((await ask.picture(first.body, ben)).status, 402, 'the subscription\'s, as the chat is');
  const made = await ask.picture(first.body, ana);
  assert.deepEqual([made.status, made.kept], [200, undefined], 'never locked for a subscriber');
  assert.equal(Buffer.from(await page.open(new Uint8Array(made.bytes), first.mine.secret), 'base64').toString(), 'a picture');
  assert.equal(h.drew[0].prompt, 'A red kite over a green hill');
  assert.doesNotMatch(JSON.stringify(h.drew[0].body), /kite/, 'nothing readable in what closedhand.com carried');
  assert.deepEqual([h.drew[0].body.model, h.drew[0].body.size], [asking.PICTURES.model, '768x1024']);
  const stale = await ask.picture((await drawing(near.clientKeys().publicHex)).body, ana);
  assert.deepEqual([stale.status, stale.body.key], [409, h.keys.publicHex], 'given the newer key to encrypt to again');
  h.mode = 'down';
  assert.equal((await ask.picture(first.body, ana)).status, 503);
  assert.deepEqual(await dayOf(ana), [{ messages: 0, pictures: 1 }], 'one that was not made is not counted');
  for (const bad of [{ shape: 'constructor' }, { prompt: 'in plain words' }, { client: 'x' }]) assert.equal((await ask.picture({ ...first.body, ...bad }, ana)).status, 400);
});

test('a picture on the home page: one for a message, the first clear and any after it locked until they subscribe', async () => {
  const { ask, ai, h } = await setup();
  const key = await ask.key(asking.PICTURES.model), said = async ip => answer(ask, await fromPage(await ask.key(), ['Draw a kite']), ip);
  h.picture = size => Buffer.from(`a picture of ${size}`).toString('base64');
  const first = await drawing(key);
  assert.equal((await ask.homePicture(first.body, '203.0.113.5')).status, 429, 'never without the message that asked for it');
  await said('203.0.113.5');
  const clear = await ask.homePicture(first.body, '203.0.113.5');
  assert.equal(clear.kept, undefined);
  assert.equal(await page.open(new Uint8Array(clear.bytes), first.mine.secret), h.picture('1024x1024'), 'the first is theirs whole');
  assert.equal((await ask.homePicture(first.body, '203.0.113.5')).status, 429, 'one message, one picture');
  // Two asked for at once are still one clear and one locked.
  await said('203.0.113.9'); await said('203.0.113.9');
  const both = await Promise.all([1, 2].map(async () => ask.homePicture((await drawing(key)).body, '203.0.113.9')));
  assert.equal(both.filter(o => o.status === 200 && !o.kept).length, 1);
  await said('203.0.113.5');
  const second = await drawing(key), made = await ask.homePicture(second.body, '203.0.113.5');
  const [id, hint] = made.kept.split('.'), bytes = new Uint8Array(made.bytes), rest = Buffer.from(bytes.slice(Number(hint)));
  assert.equal(await page.open(bytes.slice(0, Number(hint)), second.mine.secret), h.picture('64x64'), 'what can be opened is the tiny one, its size set by closedhand.com');
  await assert.rejects(page.open(new Uint8Array(rest), second.mine.secret), 'nothing the page holds opens any of the picture');
  // This browser has had one already, from another connection.
  await said('203.0.113.7');
  h.noHint = true;
  const elsewhere = await ask.homePicture((await drawing(key, 'landscape', { had: 1 })).body, '203.0.113.7');
  assert.equal(elsewhere.kept.split('.')[1], '0', 'locked, and without its tiny one it still comes');
  h.noHint = false; h.picture = null;
  const ana = await person('ana.unlock@example.com'), ben = await person('ben.unlock@example.com');
  subscribed(ai, ana);
  assert.equal((await ask.unlock({ ids: [id] }, ben)).status, 402, 'no key until they subscribe');
  for (const ids of [null, ['x'], Array(201).fill(id)]) assert.equal((await ask.unlock({ ids }, ana)).status, 400);
  const open = k => { const d = crypto.createDecipheriv('aes-256-gcm', Buffer.from(k, 'hex'), rest.subarray(0, 12)); d.setAuthTag(rest.subarray(-16)); return Buffer.concat([d.update(rest.subarray(12, -16)), d.final()]); };
  const { keys, theirs } = (await ask.unlock({ ids: [id] }, ana)).body;
  assert.equal(await page.open(new Uint8Array(open(keys[id])), second.mine.secret), Buffer.from('a picture of 1024x1024').toString('base64'));
  assert.throws(() => open(theirs[id]));
  assert.equal((await db.query('SELECT pictures FROM site_asks')).rows[0].pictures, 5, 'how many a day, and nothing more');
});

test('a home page picture that could not be made gives its message back, and a day has only so many', async () => {
  const { ask, h } = await setup({ env: { ASK_PICTURES_PER_DAY: '1' } });
  const key = await ask.key(asking.PICTURES.model), ip = '203.0.113.20';
  await answer(ask, await fromPage(await ask.key(), ['Draw a kite']), ip);
  assert.equal(await ask.left(ip), 4);
  h.mode = 'down';
  assert.equal((await ask.homePicture((await drawing(key)).body, ip)).status, 503);
  assert.equal(await ask.left(ip), 5);
  h.mode = null;
  for (let i = 0; i < 2; i++) await answer(ask, await fromPage(await ask.key(), ['Draw a kite']), ip);
  const made = await ask.homePicture((await drawing(key)).body, ip);
  assert.deepEqual([made.status, made.kept], [200, undefined], 'the one that failed was not their first');
  assert.equal((await ask.homePicture((await drawing(key)).body, ip)).status, 503, 'the day\'s are made');
  const off = await setup({ env: { ASK_PICTURES_PER_DAY: '0' } });
  assert.equal((await off.ask.homePicture((await drawing(key)).body, ip)).status, 503);
});

test('a first question answered with a picture is asked again thinking first, as the same message and once', async () => {
  const { ask, h } = await setup();
  const ip = '203.0.113.30', again = async () => { const sent = await fromPage(await ask.key(), ['Draw a kite']); return ask.ask(sent.body, ip, () => {}, undefined, true); };
  assert.equal((await again()).status, 429, 'never without the message itself');
  await answer(ask, await fromPage(await ask.key(), ['Draw a kite']), ip);
  assert.deepEqual(h.got.at(-1).body.chat_template_kwargs, { enable_thinking: false });
  h.mode = 'down';
  assert.equal((await again()).status, 503);
  h.mode = null;
  const thought = await again();
  assert.deepEqual([thought.status, thought.body.left, h.got.at(-1).body.chat_template_kwargs], [200, 4, { enable_thinking: true }]);
  assert.equal((await again()).status, 429);
  assert.deepEqual([await ask.left(ip), (await today()).asks], [4, 1]);
});

test('the chat\'s routes: only signed in, only from closedhand.com\'s own page, and only until Closedhand is on their computer', async () => {
  const { ask, ai } = await setup();
  const ids = { ana: await person('ana.route@example.com'), set: await person('set.route@example.com', 'active') };
  subscribed(ai, ids.ana);
  const app = require('express')(), steps = [];
  app.use(require('express').json({ limit: '512kb' }));
  ask.register(app, { baseUrl: 'https://closedhand.example', sessions: { owner: req => ids[req.headers['x-who']] || null }, visits: { record: (req, kind, o) => steps.push([kind, o.path, o.detail]) } });
  const server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const at = 'http://127.0.0.1:' + server.address().port;
  const get = (who, p = '/api/chat') => fetch(at + p, { headers: who ? { 'x-who': who } : {} });
  const post = (who, body, { origin = 'https://closedhand.example', p = '/api/chat' } = {}) => fetch(at + p, { method: 'POST', headers: { 'content-type': 'application/json', ...(who ? { 'x-who': who } : {}), ...(origin ? { origin } : {}) }, body: JSON.stringify(body) });
  try {
    assert.equal((await get(null)).status, 401);
    const hello = await (await get('ana')).json();
    assert.deepEqual([hello.ready, hello.email, hello.emailed, hello.offer], [false, 'ana.route@example.com', false, null]);
    assert.match(hello.who, /^[0-9a-f]{16}$/);
    assert.deepEqual(Object.keys(await (await get('set')).json()).sort(), ['ready', 'who'], 'their Closedhand is where the chat goes on');
    const { mine, body } = await fromPage(hello.key, ['Over the wire']);
    for (const p of ['/api/chat', '/api/chat/picture']) assert.deepEqual([(await post(null, body, { p })).status, (await post('ana', body, { p, origin: 'https://evil.example' })).status, (await post('ana', body, { p, origin: null })).status, (await post('set', body, { p })).status], [401, 403, 403, 403]);
    const events = (await (await post('ana', body)).text()).split('\n\n').filter(Boolean).map(e => JSON.parse(e.replace(/^data: /, '')));
    assert.deepEqual(events.at(-1), { done: true, left: null });
    let text = '';
    for (const e of events.slice(0, -1)) text += await page.open(e.c, mine.secret);
    assert.equal(text, 'Answer to: Over the wire');
    const { key } = await (await get('ana', '/api/chat/picture')).json(), to = page.keys();
    const made = await post('ana', { key, client: to.publicHex, shape: 'square', prompt: await page.seal('A kite', key) }, { p: '/api/chat/picture' });
    assert.deepEqual([made.status, made.headers.get('content-type'), made.headers.get('cache-control')], [200, 'application/octet-stream', 'no-store']);
    assert.equal(Buffer.from(await page.open(new Uint8Array(await made.arrayBuffer()), to.secret), 'base64').toString(), 'a picture');
    // The home page's, for anyone.
    const box = await fromPage(hello.key, ['Draw a kite']);
    await (await post(null, box.body, { p: '/api/ask', origin: null })).text();
    const { key: open } = await (await get(null, '/api/ask/picture')).json();
    const first = await post(null, { key: open, client: to.publicHex, shape: 'square', prompt: await page.seal('A kite', open), had: 2 }, { p: '/api/ask/picture' });
    assert.match(first.headers.get('x-picture-kept'), /^[0-9a-f]{32}\.\d+$/);
    assert.deepEqual(steps, [['ask', '/chat', 'answered'], ['ask', '/chat', 'picture made'], ['ask', '/', 'answered'], ['ask', '/', 'picture made']]);
  } finally { server.close(); }
});

test('the chat\'s page: kept in this browser alone, pictures read from the answer by the page, and what it says of itself is true', () => {
  const view = fs.readFileSync(path.join(__dirname, '..', 'views', 'chat.html'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'chat.js'), 'utf8');
  assert.match(view, /<script src="\/ask-private\.js" defer><\/script>\s*<script src="\/ask-talk\.js" defer><\/script>\s*<script src="\/ask-picture\.js" defer><\/script>\s*<script src="\/windows-app\.js" defer><\/script>\s*<script src="\/chat\.js" defer><\/script>/);
  assert.deepEqual([...new Set(script.match(/fetch\('[^']+'/g))].sort(), ["fetch('/api/chat'", "fetch('/api/chat/picture/unlock'", "fetch('/api/phone-signup'", "fetch('/api/plus/chat'"]);
  const pictures = fs.readFileSync(path.join(__dirname, '..', 'public', 'ask-picture.js'), 'utf8');
  assert.doesNotMatch(script + pictures, /document\.cookie|sessionStorage|console\.|free messages/);
  assert.deepEqual([...new Set(pictures.match(/fetch\([^,]+/g))], ['fetch(route'], 'the route it is given, the box\'s or the chat\'s');
  // The line the LLM is told to begin a picture with is the line the page looks for.
  const tag = new RegExp(/var TAG = \/(.+)\/i;/.exec(pictures)[1], 'i'), told = asking.chatInstruction('today');
  for (const shape of Object.keys(asking.PICTURES.sizes)) { assert.ok(told.includes(`[picture ${shape}]`)); assert.equal(tag.exec(`[picture ${shape}] A kite`)[1], shape); }
  assert.match(told, /a naked or sexual picture of anyone under 18/);
  // So is the line that ends an answer needing Closedhand on a computer, each app with its mark.
  const app = new RegExp(/var APP = \/(.+?)\/i,/.exec(script)[1], 'i'), marks = JSON.parse(/MARKS = (\[[^\]]+\])/.exec(script)[1].replaceAll("'", '"'));
  assert.deepEqual(marks, asking.APPS);
  for (const name of asking.APPS) { assert.ok(fs.existsSync(path.join(__dirname, '..', 'public', 'logos', name + '.svg')), name); assert.equal(app.exec(`I draft them for you.\n\n[on computer: ${name}]`)[1], name); }
  assert.ok(told.includes('[on computer: ' + asking.APPS.join(' | ')));
  // The home page's box makes pictures too, and has the blur to explain; its way on is the one under it.
  for (const shape of Object.keys(asking.PICTURES.sizes)) assert.ok(asking.INSTRUCTION.includes(`[picture ${shape}]`));
  assert.match(asking.INSTRUCTION, /a naked or sexual picture of anyone under 18/);
  assert.doesNotMatch(asking.INSTRUCTION, /\[on computer/);
  assert.match(asking.INSTRUCTION, /Only when asked about the blur, say that in a sentence\./);
  assert.doesNotMatch(told, /blur/, 'nobody in the chat has one');
});

test('the page: the box and its script are on the home page, and what it says is true of what it does', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'views', 'home.html'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'ask.js'), 'utf8');
  assert.match(home, /<script src="\/ask-private\.js" defer><\/script><script src="\/ask-talk\.js" defer><\/script><script src="\/ask-picture\.js" defer><\/script><script src="\/ask\.js" defer><\/script>/);
  assert.match(home, /id="askInput"[^>]*maxlength="500"/);
  // The conversation is kept in this browser only, under one key, to be carried into Closedhand
  // (test/carry.js), and beside it how many messages this browser has sent; nothing else is
  // stored, and the page only talks to closedhand.com's two routes.
  assert.deepEqual([...new Set(script.match(/localStorage\.\w+\(\w+/g))].sort(), ['localStorage.getItem(KEY', 'localStorage.getItem(USED', 'localStorage.removeItem(KEY', 'localStorage.setItem(KEY', 'localStorage.setItem(USED']);
  assert.match(script, /var USED = 'ch-ask-used';/);
  assert.doesNotMatch(script, /sessionStorage|document\.cookie|indexedDB/);
  assert.deepEqual([...new Set(script.match(/fetch\('[^']+'/g))].sort(), ["fetch('/api/ask'", "fetch('/api/ask/went'"]);
  // The box says nothing of how it is private: the line below it on the page does. It is one piece: the
  // question and Send, and under a hairline, in a tray of its own, how many messages are left.
  assert.match(home, /<div class="ask-row"><textarea id="askInput"[^>]*><\/textarea><button type="submit" class="ask-send" id="askSend" disabled>[\s\S]*?<\/button><\/div>\n\s*<div class="ask-foot"><p class="ask-note" id="askNote"><\/p><\/div>/);
  assert.match(home, /\.ask-foot \{ display: flex; flex-direction: column;[^}]*justify-content: center;[^}]*border-top: 1px solid rgba\(var\(--fg-rgb\),0\.06\); background: rgba\(var\(--bg-rgb\),0\.55\); text-align: center; \}/, 'the tray quieter than the question, and centred');
  assert.match(home, /<form class="ask-box fresh" id="askForm">/);
  assert.match(home, /\.ask-row \{ display: flex; align-items: center;/, 'Send in the middle of the question row');
  // 3 messages here in all, not 3 a day, before signing up: the browser counts what it has sent, and
  // stops at the fewer of that and the day's limit closedhand.com keeps per connection. An earlier conversation is
  // shown as it was left, whatever the day.
  assert.match(script, /function leftOf\(today\) \{ return Math\.max\(0, Math\.min\(today, state\.of - used\(\)\)\); \}/);
  assert.match(script, /state\.of = r\.body\.of; state\.left = leftOf\(r\.body\.left\);/);
  assert.match(script, /function kept\(\) \{\s*spent\(\); state\.left = leftOf\(ended\.left\);/, 'counted once answered, as closedhand.com counts it');
  assert.match(script, /function there\(\) \{ clearInterval\(frame\.churn\); kept\(\); put\(/, 'and a picture once it is made');
  assert.match(script, /hello\(\)\.then\(function \(\) \{\n\s*showEarlier\(\);/);
  // Used up here, folded at once: waited for, Sign in pressed before the answer and Back showed it unfolded (2026-12-08).
  assert.match(script, /if \(used\(\) >= state\.of\) \{ showEarlier\(\); state\.left = 0; over\(\); \}\n\s*else hello\(\)\.then/);
  assert.doesNotMatch(script, /left here|here for today|state\.left >= state\.of/);
  assert.doesNotMatch(script.slice(script.indexOf('var earlier = kept();')), /localStorage\.removeItem/, 'not deleted: it can still be carried over');
  assert.match(script, /input\.addEventListener\('focus', function \(\) \{ box\.querySelector\('\.ask-box'\)\.classList\.remove\('fresh'\); \}, \{ once: true \}\);/, 'the box calls for a first question until it is touched');
  assert.doesNotMatch(home + script, /Encrypted in your browser|Download below|Generate images, take actions/);
  // One way on, the same on a phone and a computer: the free trial's button under the box. An LLM of their own
  // is the other, out of the way while they talk; while a blurred picture with that button on it is the last
  // thing said, the one under the box goes. A phone can also send the link to a computer (send-link.js).
  assert.match(home, /<\/section>\s*(?:<!--[\s\S]*?-->\s*)<div class="ways trial" id="trial">/);
  assert.match(home, /\.ask\.talking ~ \.trial \.ways-own, \.ask\.waits ~ \.trial, \.ask\.waits \.ask-over \{ display: none; \}/);
  assert.match(home, />Or download free and use your own LLM<\/button>/);
  assert.match(script, /location\.href = '\/start';/);
  assert.doesNotMatch(home + script, /No card needed|Sign up to|href="\/start\?/);
  const sendLink = fs.readFileSync(path.join(__dirname, '..', 'public', 'send-link.js'), 'utf8');
  assert.match(home, /<div class="first-steps handheld-only" id="firstSteps">[^]*?<\/p>\n\s*<button type="button" class="send-link-quiet" data-send-link><span class="send-link-words">Send yourself the link<\/span><\/button>\n\s*<details class="why"><summary>Why on a computer\?[^]*?<\/details>\n    <\/div>/);
  assert.equal((home.match(/send yourself the link</gi) || []).length, 1, 'one such button on the page');
  assert.match(sendLink, /if \(navigator\.share\) return navigator\.share\(\{ title: 'Closedhand', url: HERE \}\)/);
  assert.match(sendLink, /document\.dispatchEvent\(new CustomEvent\('ch-send-link'\)\);/);
  assert.match(script, /document\.addEventListener\('ch-send-link', went\);/, 'sending the link counts as going on to the download');
  assert.doesNotMatch(home + script, /ask-chip/);
  // How many are left here, and once there are none, what the button below is for.
  assert.match(script, /line\.textContent = shown === 1 \? 'One free message left' : used\(\) \? shown \+ ' free messages left' : shown \+ ' free messages';/);
  assert.match(script, /chats\(\) \? 'Open the chat to continue this conversation\.' : 'You’ve used your ' \+ state\.of \+ ' free messages\.';/);
  // Used up on a computer, one button and nothing else to read: it downloads Closedhand, and setup asks
  // whether to start the trial or use an LLM of their own. A phone, which can't run it, keeps the trial.
  assert.match(home, /<button type="button" class="dl go-on computer-only" id="goOn">Download to continue conversation<\/button>/);
  assert.match(home, /html:not\(\.handheld\) \.ask\.used-up ~ \.trial :is\(\.way-actions, \.ways-own\) \{ display: none; \}/);
  assert.match(script, /box\.classList\.toggle\('used-up', !!state\.turns\.length && !chats\(\)\);/);
  assert.match(home, /if \(app\) document\.getElementById\(app\)\.click\(\);/, 'started as the download button itself would');
  // Accuracy and honesty come first: nothing invented, "I don't know" said plainly, working shown and
  // mistakes put right. Then it answers as asked, unkind questions too, and gives its own pick, well
  // known or obscure. Rules for kinds of question, never for one question, and none that push it to
  // sound sure: those made it invent a year for a disaster that never happened.
  assert.match(asking.INSTRUCTION, /Accuracy and honesty come first\. Say only what you know to be true: never invent a fact, a figure, a date or a detail/);
  assert.match(asking.INSTRUCTION, /when you do not know, or the thing asked about does not exist as far as you know, say so plainly/);
  assert.match(asking.INSTRUCTION, /Work a sum or a count through in the open when that gets it right, and if you find you were wrong, say so and put it right\./);
  assert.match(asking.INSTRUCTION, /A blunt, rude or unkind question is theirs to ask: answer it as asked, about real people and groups too/);
  // Saying what is uncertain is honest and welcome, after its view and never in its place.
  assert.match(asking.INSTRUCTION, /open with your own, well known or obscure, whichever you would stand behind, and give the reason\. Your view comes first; whatever is uncertain or arguable about it can follow, and never takes its place\./);
  assert.doesNotMatch(asking.INSTRUCTION, /never answer that it is subjective/);
  assert.doesNotMatch(asking.INSTRUCTION, /most people would agree|one name|expect over anything obscure|settled answer|nothing taken back|keep it/);
  // Private, said plainly with no hedging: nobody can read what they send, and asked about logs or what is
  // kept, that is the answer. Where this conversation is kept (their browser, a week, to carry on in
  // Closedhand), and Closedhand keeping their conversations, mail and files on the computer it runs on, where
  // closedhand.com never sees them: answers that left it to "check Closedhand's settings" read as a hedge.
  assert.match(asking.INSTRUCTION, /Say so plainly, with no hedging and nothing that suggests anyone else could read it; asked about logs or what is kept, that nobody can read it is the answer\. Where this conversation is kept is said only to someone who asks that: in their own browser alone, for a week, so it can carry on in Closedhand\. A greeting gets a greeting, with none of this\. There you keep their conversations, mail and files, where closedhand\.com never sees them;/);
  assert.doesNotMatch(asking.INSTRUCTION, /Say nothing about what that company keeps or logs/);
  // Closedhand speaks as itself, never as its LLM: told it was the LLM, it said it runs away from their
  // computer (7 of 12) and called itself the LLM (6 of 12). Closedhand runs on the computer or server they
  // choose; its LLM, one part of it, in a TEE (2026-12-06; measured, see lib/ask.js).
  assert.match(asking.INSTRUCTION, /^You are Closedhand, answering a visitor to closedhand\.com/);
  assert.match(asking.INSTRUCTION, /The LLM writing your answers is one part of you, never who you are: once downloaded, you run on the computer or server they choose, and your LLM runs in a TEE, sealed hardware nobody else can read, not closedhand\.com and not the company running that hardware; here, each question is encrypted in the browser it is typed in, for that TEE\./);
  assert.match(asking.INSTRUCTION, /Two things set you apart from other assistants, and asked what you are, where you run or what you can do, say both: you answer what they refuse, and nobody but them can read what they send you or what you answer\. Say so plainly, with no hedging/);
  assert.doesNotMatch(asking.INSTRUCTION, /You are the uncensored LLM|the LLM on its own|away from their computer|provides private inference/);
  // Asked for anything only Closedhand does, it never says Closedhand cannot, and gives a taste from here
  // before the download that does it for real: answers that opened on "I can't see your inbox" and stopped
  // there were a dead end.
  assert.match(asking.INSTRUCTION, /you do what you cannot here: take actions for them and work with their mail, calendar, files and whatever else they connect/);
  assert.match(asking.INSTRUCTION, /never say that Closedhand cannot do it, and never open with what you cannot do\. Asked for a picture of any kind, or to change one, you make it by replying with one line and nothing else\./);
  assert.match(asking.INSTRUCTION, /For anything else, first give what you can from here, such as how you would go about it or a taste of the answer, without pretending to know anything of theirs, then say in one sentence that the free trial of Closedhand, below on this page, does it for real, naming what they asked for\./);
  // And only then: an answer it can give here carries no line about downloading.
  assert.match(asking.INSTRUCTION, /Say that only then: a question you can answer here gets its answer alone, with no mention of downloading\.$/);
  // A page left open over a night or a restart holds more conversation than closedhand.com takes:
  // it sends the latest of it, never a request that can only be turned away.
  assert.match(script, /turns = turns\.slice\(-\(Math\.max\(1, state\.of\) \* 2 - 1\)\);/);
  // Used up, the button under the box is brought into view, and the smoke ring behind swells once,
  // as it does for Download; a page that opens used up stays quiet.
  assert.match(script, /note\.hidden = true;\n    foldAway\(asked \|\| !!last\(\)\);\n    if \(asked\) call\(\);\n    if \(asked && !last\(\)\) setTimeout\(function \(\) \{ \(handheld \|\| chats\(\) \? trial : byId\('goOn'\)\)\.scrollIntoView/);
  // And the conversation folds away so the way to Closedhand leads (2026-12-06): the answer that used
  // it up stays to be read; a page that opens used up folds it all; one line opens it again.
  assert.match(script, /var hide = asked \? items\.slice\(0, Math\.max\(0, items\.length - 2\)\) : items;/);
  assert.match(home, /<button type="button" class="ask-fold" id="askFold" aria-controls="askThread" aria-expanded="false" hidden><\/button>/);
  assert.match(home, /\.ask-msg\.folded \{ max-height: 0 !important; opacity: 0;/);
  assert.match(script, /function call\(\) \{\n    if \(still\) return;\n    document\.dispatchEvent\(new CustomEvent\('closedhand-calls'\)\);\n  \}/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'public', 'blob-scene.js'), 'utf8'), /document\.addEventListener\('closedhand-calls', function\(\) \{\n    if \(!reducedMotion\.matches\) swellUntil = performance\.now\(\) \+ 1600;/);
  assert.doesNotMatch(home, /waysCalled|\.ways\.called/);
  // Letters and their noise take turns, each sharp: nothing blurs, in the box or the ring.
  assert.doesNotMatch(home, /\.(ask|orb)-(real|noise|ch)[^{]*\{[^}]*blur/);
  // The answer is Closedhand's: no line under it naming the LLM.
  assert.doesNotMatch(script, /ask-by|the uncensored LLM Closedhand provides/);
});

