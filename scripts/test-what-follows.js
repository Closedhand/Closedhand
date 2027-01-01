// What is known and bears on something about to go out goes into it, unasked
// (lib/what-follows.js): an order sent abroad left without the delivery charge
// every order abroad carries. Invented people, orders and figures only.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
const llm = { found: [], prompts: [], fail: false };
stub('../lib/llm', { getInternalClient: () => ({ model: 'test-model', client: { messages: { create: async (req) => { llm.prompts.push(req.messages[0].content); if (llm.fail) throw new Error('down'); return { content: [{ type: 'text', text: JSON.stringify({ found: llm.found, ask: llm.ask, ask_said: llm.askSaid }) }] }; } } } }) });
stub('../lib/projects', { live: async () => [] });
stub('../lib/confirmation', { confirmationAnswer: (t) => (/^yes$/i.test(t) ? 'yes' : null) }); // the real one needs packages this check runs without
const { forWork, weighs } = require('../lib/what-follows');
const kinds = require('../lib/just-done').kinds({ asks: (n) => /^books__/.test(n), server: () => ({ url: 'https://mcp.books.test', id: 'b' }) });

const store = { userId: 'u', facts: { tom: { value: 'Tom is coeliac.', category: 'person' } }, profile: { settings: {} } };
const talk = [{ role: 'user', content: 'what do we charge for orders abroad' }, { role: 'assistant', content: 'A flat £8.50 a parcel.' }, { role: 'user', content: 'tell Greta 2207 can go to Lisbon' }];
const draft = (body = 'Yes, Lisbon is fine.', to = 'greta@harbour.test') => ({ name: 'gmail_create_draft', input: { to, subject: 'Order 2207', body } });
const charge = { known: 'Orders abroad carry £8.50 a parcel.', here: 'This one is going to Lisbon.', so: 'Add £8.50.', in_it: false, said: '', impossible: false, changes: true };
const go = (look, block, conversation = talk, messages = talk) => look({ userId: 'u', block, kinds, store, conversation, messages });

test('what is known and missing goes back once, then the call goes through', async () => {
  llm.found = [charge];
  const look = forWork(), back = await go(look, draft());
  assert.match(back, /£8\.50/);
  assert.equal(await go(look, draft('Yes, and it carries £8.50.')), null, 'made again, it goes');
  assert.match(await go(look, draft('Yes.', 'omar@quill.test')), /£8\.50/, 'someone else is looked at in turn');
});

test('it reads the conversation, the facts and the day, however many lookups came after', async () => {
  llm.found = []; llm.prompts = [];
  const steps = Array.from({ length: 20 }, (_, i) => [{ role: 'assistant', content: [{ type: 'tool_use', id: 't' + i, name: 'search_cache', input: { q: i } }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't' + i, content: `result ${i}` }] }]).flat();
  assert.equal(await go(forWork(), draft(), [...talk, ...steps], [...talk, ...steps]), null);
  for (const w of ['A flat £8.50 a parcel', 'Tom is coeliac', 'result 19', String(new Date().getFullYear())]) assert.ok(llm.prompts[0].includes(w), w);
});

test('what it turns on and nobody looked up is found out first, then looked at once more', async () => {
  llm.found = []; llm.ask = 'What does Sam charge Harbour Lane on orders going abroad?';
  const look = forWork();
  assert.match(await go(look, draft()), /Find this out first.*\n?.*orders going abroad\?/);
  llm.found = [charge];
  const again = await go(look, draft());
  assert.match(again, /£8\.50/);
  assert.doesNotMatch(again, /Find this out|find this out/, 'asked once');
  assert.equal(await go(look, draft()), null);
  llm.ask = '';
});

test('what is in it, settled by them, of no consequence or made up is left alone', async () => {
  for (const change of [{ in_it: true }, { said: 'Greta 2207 can go' }, { changes: false }, { known: 'Orders abroad carry £9.75.' }]) {
    llm.found = [{ ...charge, ...change }];
    assert.equal(await go(forWork(), draft()), null, JSON.stringify(change));
  }
});

test('their own words on it are the last word, unless it cannot be done as they put it', async () => {
  llm.found = [{ ...charge, said: '2207 can go to Lisbon', impossible: true }];
  assert.match(await go(forWork(), draft()), /Never change a day/);
  llm.found = [{ ...charge, said: 'words they never said' }];
  assert.match(await go(forWork(), draft()), /£8\.50/, 'a quote that is not theirs settles nothing');
  llm.found = []; llm.ask = 'What is the charge?'; llm.askSaid = 'can go to Lisbon';
  assert.equal(await go(forWork(), draft()), null);
  llm.ask = llm.askSaid = '';
});

test('wording they just said yes to goes as they saw it', async () => {
  llm.found = [charge];
  const said = 'Hi Greta,\n\nYes, Lisbon is fine for order 2207, send it there.\n\nSam';
  const block = { name: 'gmail_send', input: { to: 'greta@harbour.test', subject: 'Order 2207', body: said } };
  assert.equal(await go(forWork(), block, [...talk, { role: 'assistant', content: said }, { role: 'user', content: 'yes' }]), null);
});

test('it covers what is made in their apps, and not what is read, changed or sent as their own draft', () => {
  const is = (name, input = {}) => weighs({ name, input }, kinds);
  assert.ok(is('books__create-invoice', { contact: 'Nordlys' }) && is('gcal_create_event', { summary: 'Lunch' }) && is('whatsapp_send', { to: 'Greta', message: 'Hi' }));
  assert.ok(is('api_request', { method: 'POST', url: 'https://api.books.test/v2/invoices', body: { contact: 'Nordlys' } }));
  assert.ok(!is('books__update-invoice', { id: '1' }) && !is('search_cache', { query: 'x' }) && !is('gmail_send_draft', { draft_id: 'd', body: 'theirs' }) && !is('api_request', { method: 'GET', url: 'https://api.books.test/v2/invoices' }));
});

test('no answer never holds anything up', async () => {
  llm.fail = true;
  const error = console.error; console.error = () => {};
  try { assert.equal(await go(forWork(), draft()), null); } finally { console.error = error; llm.fail = false; }
});

test('the chat and a background task both look before it goes', () => {
  for (const f of ['engine', 'agents']) assert.match(fs.readFileSync(path.join(__dirname, `../lib/${f}.js`), 'utf8'), /require\("\.\/what-follows"\)\.forWork\(\)[\s\S]*whatFollows\(\{ userId, block/);
});
