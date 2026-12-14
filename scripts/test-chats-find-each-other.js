// Every exchange in every chat is filed in the index as it happens, so another
// chat finds it by meaning, and the chat being answered is not shown its own
// messages back (lib/conversation.js, lib/brain.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function load(stubs) {
  const undo = [];
  for (const [rel, exports] of Object.entries(stubs)) {
    const id = require.resolve(path.join('..', rel));
    const was = require.cache[id];
    require.cache[id] = { id, filename: id, loaded: true, exports };
    undo.push(() => { if (was) require.cache[id] = was; else delete require.cache[id]; });
  }
  const id = require.resolve('../lib/conversation');
  delete require.cache[id];
  const conv = require('../lib/conversation');
  return { conv, restore: () => { delete require.cache[id]; for (const f of undo) f(); } };
}

test('an exchange is a message and the reply that followed it, without the folded note, busy lines or tool turns', () => {
  const { conv, restore } = load({});
  try {
    const turns = [
      { role: 'user', content: '[Closedhand\'s note of what came earlier]', earlier: true }, { role: 'assistant', content: 'Noted.', earlier: true },
      { role: 'user', content: 'Book Smile Dental for Thursday at 3pm', ts: '2026-12-01T09:00:00Z' },
      { role: 'assistant', content: 'One moment.', busy: true },
      { role: 'assistant', content: 'Booked: Smile Dental, Thursday 3pm.' },
      { role: 'user', content: [{ type: 'text', text: 'And the receipt?' }, { type: 'image' }] },
      { role: 'assistant', content: [{ type: 'text', text: 'Sent to your email.' }] },
      { role: 'user', content: 'unanswered' },
    ];
    assert.deepEqual(conv.exchangesOf(turns), [
      { asked: 'Book Smile Dental for Thursday at 3pm', answered: 'Booked: Smile Dental, Thursday 3pm.', at: '2026-12-01T09:00:00Z' },
      { asked: 'And the receipt?', answered: 'Sent to your email.', at: null },
    ]);
  } finally { restore(); }
});

test('each exchange is filed in its own words with its chat and project, under an id from its words, so filing it again changes nothing', async () => {
  const filed = [];
  const db = { from: (table) => ({ select: () => ({ eq: () => ({ eq: () => ({ maybeSingle: async () => ({ data: table === 'conversation_threads' ? { project_id: 'p-1' } : { name: 'Kitchen refit' } }) }) }) }) }) };
  const { conv, restore } = load({
    'lib/services/usi': { indexItems: async (userId, service, type, items, opts) => { filed.push({ userId, service, type, items, opts }); return { indexed: items.length }; } },
    'user-store': { supabase: db },
  });
  try {
    const chat = [{ role: 'user', content: 'Quote from Fixture Kitchens is £4,200', ts: '2026-12-02T10:00:00Z' }, { role: 'assistant', content: 'Noted the £4,200 quote.' }];
    assert.equal(await conv.indexLatest('u-1', 't-9', chat), 1);
    assert.equal(await conv.indexLatest('u-1', 't-9', chat), 1);
    const [a, b] = filed;
    assert.deepEqual([a.service, a.type, a.opts.scoped], ['conversation', 'exchange', true]);
    assert.equal(a.items[0].external_id, b.items[0].external_id, 'the same words, the same id');
    assert.equal(a.items[0].text, '[Chat with Closedhand, project Kitchen refit, 2026-12-02]\nPerson: Quote from Fixture Kitchens is £4,200\nClosedhand: Noted the £4,200 quote.');
    assert.deepEqual(a.items[0].metadata, { thread_id: 't-9', project: 'Kitchen refit', date: '2026-12-02', asked: 'quote from fixture kitchens is £4,200' });
  } finally { restore(); }
});

test('recall skips an exchange still in the chat being answered, and keeps one from another chat or folded away', () => {
  const { conv, restore } = load({});
  try {
    const live = [{ role: 'user', content: 'Quote from Fixture Kitchens is £4,200' }, { role: 'assistant', content: 'Noted.' }];
    const hit = (thread, asked) => ({ service: 'conversation', metadata: { thread_id: thread, asked } });
    assert.equal(conv.inTheChat(hit('t-9', 'quote from fixture kitchens is £4,200'), 't-9', live), true);
    assert.equal(conv.inTheChat(hit('t-main', 'quote from fixture kitchens is £4,200'), 't-9', live), false, 'another chat');
    assert.equal(conv.inTheChat(hit('t-9', 'an older message, folded away'), 't-9', live), false, 'folded away');
    assert.equal(conv.inTheChat({ service: 'email', metadata: { thread_id: 't-9', asked: 'quote from fixture kitchens is £4,200' } }, 't-9', live), false);
  } finally { restore(); }
  const brain = read('lib/brain.js');
  assert.match(brain, /filter\(r => r\.type !== "fact" && !\(opts\.inChat && opts\.inChat\(r\)\)\)/);
  assert.match(brain, /label = qualify\(meta\.project \? `Chat with Closedhand, project \$\{meta\.project\}` : "Chat with Closedhand"\);/);
  assert.match(read('lib/engine.js'), /inChat: \(r\) => require\("\.\/conversation"\)\.inTheChat\(r, threadNow, conversation\),/);
});

test('an exchange is filed as the reply goes out, at a fold and when a chat is left for a fresh one', () => {
  const engine = read('lib/engine.js');
  assert.match(engine, /conversation\.push\(\{ role: "assistant", content: [^\n]*finalText \}\);\n\s+\/\/ Filed as it happens[^\n]*\n\s+if \(!isQuick\) require\("\.\/conversation"\)\.indexLatest\(userId, ctx\.activeThreadId, conversation\)\.catch\(/);
  assert.match(read('lib/conversation.js'), /await _archiveTurns\(userId, ctx\.activeThreadId, toSummarise\);\n[^\n]*\n\s+indexExchanges\(userId, ctx\.activeThreadId, exchangesOf\(toSummarise\)\)\.catch\(/);
  assert.match(read('user-store.js'), /indexExchanges\(userId, recentThread\.id, exchangesOf\(recentThread\.messages\)\)\.catch\(/, 'a chat left for a fresh one has every exchange filed');

  assert.doesNotMatch(read('lib/conversation.js') + read('index.js'), /indexArchive|conversation_archive_indexed/, 'a catch-up that has run is gone');
});

test('every way conversations are deleted deletes their filed exchanges too', () => {
  for (const f of ['lib/clear-conversations.js', 'webapp/clear-conversations.js']) assert.match(read(f), /data_vectors"\)\.delete\(\)\.eq\("user_id", userId\)\.eq\("service", "conversation"\)/, f);
  for (const f of ['lib/project-rules.js', 'webapp/project-rules.js']) assert.match(read(f), /data_vectors"\)\.delete\(\)\.eq\("user_id", userId\)\.eq\("service", "conversation"\)\.in\("source_metadata->>thread_id", chats\)/, f);
  assert.match(read('webapp/server.js'), /supabase\.from\("data_vectors"\)\.delete\(\)\.eq\("user_id", userId\)\.eq\("service", "conversation"\),/);
});
