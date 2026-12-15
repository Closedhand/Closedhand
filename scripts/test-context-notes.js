// Context Notes (lib/conversation.js writeContextNote): one writer for a fold
// and for a chat left for a new one, a title of the note's own and the dates
// its messages span, older notes written again once from their own words, and
// a dashboard that lists them by title and date and says what they are.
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

// A database holding what the test gives it, recording every write.
function fakeDb(tables) {
  const writes = [];
  const from = (table) => {
    const filters = [];
    const rows = () => (tables[table] || []).filter((r) => filters.every(([k, op, v]) => {
      const val = k.includes('->>') ? (r[k.split('->>')[0]] || {})[k.split('->>')[1]] : r[k];
      return op === 'eq' ? String(val) === String(v) : op === 'in' ? v.includes(val) : op === 'gte' ? val >= v : op === 'lte' ? val <= v : true;
    }));
    const q = {
      select() { return q; }, order() { return q; }, limit() { return q; },
      eq(k, v) { filters.push([k, 'eq', v]); return q; }, in(k, v) { filters.push([k, 'in', v]); return q; },
      gte(k, v) { filters.push([k, 'gte', v]); return q; }, lte(k, v) { filters.push([k, 'lte', v]); return q; },
      maybeSingle: async () => ({ data: rows()[0] || null, error: null }),
      upsert: async (row) => { writes.push({ table, row }); return { error: null }; },
      then: (ok, bad) => Promise.resolve({ data: rows(), error: null }).then(ok, bad),
    };
    return q;
  };
  return { db: { from }, writes };
}

function stubs(db, replies, asked = []) {
  return {
    'lib/llm': { getInternalClient: () => ({ model: 'm', client: { messages: { create: async (req) => { asked.push(req); return { content: [{ type: 'text', text: replies.shift() }] }; } } } }) },
    'lib/services/usi': { embedDocument: async () => [0.1, 0.2] },
    'user-store': { supabase: db },
  };
}

test('dates are the span of the messages, in the one form a range takes; the title line is read off', () => {
  const { conv, restore } = load({});
  try {
    assert.equal(conv.noteDates('2026-11-23T09:00:00Z', '2026-11-23T20:00:00Z'), '23 Nov 2026');
    assert.equal(conv.noteDates('2026-11-01T09:00:00Z', '2026-11-23T20:00:00Z'), '1–23 Nov 2026');
    assert.equal(conv.noteDates('2026-09-28T09:00:00Z', '2026-11-23T20:00:00Z'), '28 Sept – 23 Nov 2026');
    assert.equal(conv.noteDates('2025-12-28T09:00:00Z', '2026-01-03T20:00:00Z'), '28 Dec 2025 – 3 Jan 2026');
    assert.deepEqual(conv.readNote('Title: Kitchen refit quotes\n\nYou chose Copperbeech.'), { title: 'Kitchen refit quotes', summary: 'You chose Copperbeech.' });
    assert.deepEqual(conv.readNote('**Title:** "Lisbon trip."\nYou booked Casa do Limoeiro.'), { title: 'Lisbon trip', summary: 'You booked Casa do Limoeiro.' });
    assert.deepEqual(conv.readNote('You chose Copperbeech.'), { title: null, summary: 'You chose Copperbeech.' });
  } finally { restore(); }
});

test('a Context Note leads with outcomes, has its own title and the dates its messages span, and is filed under them', async () => {
  const { db, writes } = fakeDb({ conversation_threads: [{ id: 't-1', user_id: 'u-1', title: 'Draft reply' }] });
  const asked = [];
  const { conv, restore } = load(stubs(db, ['Title: Kitchen refit quotes\n\nYou chose Copperbeech Joinery at £10,650.'], asked));
  try {
    const turns = [
      { role: 'user', content: '[earlier note]', earlier: true }, { role: 'assistant', content: 'Noted.', earlier: true },
      { role: 'user', content: 'Copperbeech came back at £10,650', ts: '2026-11-01T09:00:00Z' },
      { role: 'assistant', content: [{ type: 'text', text: 'Noted, with the extractor.' }], ts: '2026-11-01T09:00:05Z' },
      { role: 'user', content: 'go with them', ts: '2026-11-23T18:00:00Z' },
    ];
    assert.deepEqual(await conv.writeContextNote('u-1', 't-1', turns, 'conv_summary_1'), { title: 'Kitchen refit quotes', dates: '1–23 Nov 2026' });
    const prompt = asked[0].messages[0].content;
    assert.ok(prompt.startsWith(conv.NOTE_PROMPT), 'the one prompt');
    assert.match(conv.NOTE_PROMPT, /most important first: what was decided, chosen, booked, paid or found out, and how each matter ended\. Leave out small talk/);
    assert.match(conv.NOTE_PROMPT, /no "this conversation covered" and no dates for the conversation itself/);
    assert.match(conv.NOTE_PROMPT, /they are "you" \("you asked", "you decided"\)/, 'still written to the person');
    assert.match(prompt, /\nuser: Copperbeech came back at £10,650\nassistant: Noted, with the extractor\.\nuser: go with them$/);
    assert.doesNotMatch(prompt, /earlier note/, 'the hidden note is not summarised again');
    const [w] = writes;
    assert.equal(w.table, 'data_vectors');
    assert.deepEqual({ ...w.row, embedding: undefined }, {
      user_id: 'u-1', service: 'memory', item_type: 'conversation_summary', external_id: 'conv_summary_1',
      content: '[Kitchen refit quotes, 1–23 Nov 2026]\nYou chose Copperbeech Joinery at £10,650.', embedding: undefined, enrichment_level: 'full',
      source_metadata: { thread_id: 't-1', title: 'Kitchen refit quotes', date: '1–23 Nov 2026', from: '2026-11-01T09:00:00.000Z', to: '2026-11-23T18:00:00.000Z' },
      updated_at: '2026-11-23T18:00:00.000Z',
    });
  } finally { restore(); }
});

test('a note is read by the person, so its title and words carry no em dashes', async () => {
  const { db, writes } = fakeDb({});
  const { conv, restore } = load(stubs(db, ['Title: Tax filings \u2014 self assessment and VAT\nYou paid \u00a34,713 \u2014 the summer quarter\u2019s VAT \u2014 on 7 November.']));
  try {
    const turns = [{ role: 'user', content: 'pay it' }, { role: 'assistant', content: 'Paid.' }, { role: 'user', content: 'thanks' }];
    assert.equal((await conv.writeContextNote('u-1', null, turns, 'conv_summary_3', { at: '2026-11-07T10:00:00Z' })).title, 'Tax filings - self assessment and VAT');
    assert.doesNotMatch(writes[0].row.content, /\u2014/);
    assert.match(writes[0].row.content, /^\[Tax filings - self assessment and VAT, 7 Nov 2026\]\nYou paid £4,713/);
  } finally { restore(); }
});

test('without a title line the chat\'s title stands in; a fold and a chat left for a new one both use the writer', async () => {
  const { db, writes } = fakeDb({ conversation_threads: [{ id: 't-1', user_id: 'u-1', title: 'Lisbon trip' }] });
  const { conv, restore } = load(stubs(db, ['You booked Casa do Limoeiro.', 'Title: Wedding speech\nYou drafted it.']));
  try {
    const turns = [{ role: 'user', content: 'book it' }, { role: 'assistant', content: 'Booked.' }, { role: 'user', content: 'thanks' }];
    assert.equal((await conv.writeContextNote('u-1', 't-1', turns, 'conv_summary_2', { at: '2026-10-05T10:00:00Z' })).title, 'Lisbon trip');
    assert.equal(writes[0].row.source_metadata.date, '5 Oct 2026', 'no message times: when it was written');
    await conv._vectoriseThread('u-1', 't-2', turns);
    assert.equal(writes[1].row.external_id, 'thread_t-2');
    assert.equal(writes[1].row.item_type, 'conversation_summary');
  } finally { restore(); }
  const src = read('lib/conversation.js');
  // A fold has its Context Note written beside the note of what came earlier,
  // and files it once the fold lands, by the same writer.
  assert.match(src, /const draft = draftContextNote\(userId, plan\.toSummarise\)/);
  assert.match(src, /fold\.ready = Promise\.all\(\[earlier, draft\]\)/);
  assert.match(src, /writeContextNote\(userId, threadId, fold\.toSummarise, `conv_summary_\$\{Date\.now\(\)\}`, \{ draft: fold\.draft \}\)/);
  assert.match(src, /date: m\.ts \|\| now,/, 'the archive keeps each turn\'s own time');
});

test('recall names a note as a Context Note with its title and dates; the dashboard lists notes by title and date and says what they are', () => {
  assert.match(read('lib/brain.js'), /label = `Context Note\$\{meta\.title \? `: \$\{meta\.title\}` : ""\}\$\{meta\.date \? ` \(\$\{meta\.date\}\)` : ""\}`;/);
  assert.match(read('webapp/server.js'), /dates: v\.source_metadata\?\.date \|\| null,/);
  const dash = read('webapp/views/dashboard.html');
  assert.match(dash, /<p class="section-desc memory-notes-desc">Summaries of older chats, which Closedhand also keeps in full\.<\/p>/);
  assert.match(dash, /var updated2 = node\.dates \|\| '';/);
  assert.match(dash, /var when = note\.dates \|\| '';/);
  // Every note has its dates now: the catch-up that gave older ones theirs has run and is gone,
  // as is the kind of note before Context Notes.
  assert.doesNotMatch(dash + read('lib/brain.js') + read('lib/conversation.js') + read('index.js'), /noteWhen|renewOldNotes|context_notes_renewed|thread_summary|_isPulseNode|Pulse summaries/);
  const list = dash.slice(dash.indexOf('function _renderNodeList('), dash.indexOf('function setMemoryFilter('));
  assert.doesNotMatch(list, /preview-lines/, 'no opening words in the list');
  assert.doesNotMatch(dash, /Memory is what Closedhand remembers/, 'never said to be all it knows');
});
