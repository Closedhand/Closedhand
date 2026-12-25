// Prompt caching: marked for Anthropic, which caches only what is marked;
// never sent to providers that cache a repeated prompt start by themselves.
const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const wire = require('../lib/model-wire');
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });
function capture(reply) {
  const sent = [];
  global.fetch = async (url, options) => { sent.push({ url, body: JSON.parse(options.body) }); return { ok: true, json: async () => reply }; };
  return sent;
}
const anthropic = { backend: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', apiKey: 'k', model: 'claude-x' };
const tools = [{ name: 'search_cache', description: 'Search', input_schema: { type: 'object', properties: {} } }];
const toolLoop = () => [
  { role: 'user', content: 'What is on today?' },
  { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_cache', input: { query: 'today' } }] },
  { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{"items":[]}' }] },
];
const marks = body => JSON.stringify(body).split('"cache_control"').length - 1;

test('a first message: the system prompt and the tools before it are marked, the conversation is not', async () => {
  const sent = capture({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} });
  await wire.request(anthropic, { system: 'You are Closedhand.', messages: [{ role: 'user', content: 'hi' }], tools });
  const { body } = sent[0];
  assert.deepEqual(body.system, [{ type: 'text', text: 'You are Closedhand.', cache_control: { type: 'ephemeral', ttl: '1h' } }]);
  assert.deepEqual(body.tools.at(-1).cache_control, { type: 'ephemeral', ttl: '1h' }, 'a changed system prompt alone still reads the tools from cache');
  assert.equal(marks(body), 2);
  assert.equal(JSON.stringify(tools).includes('cache_control'), false, 'the caller keeps its own tools unmarked');
});
test('mid-task, after tool results, the conversation so far is marked too, without touching the caller\'s messages', async () => {
  const sent = capture({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} });
  const messages = toolLoop();
  await wire.request(anthropic, { system: 'You are Closedhand.', messages, tools });
  const last = sent[0].body.messages.at(-1).content.at(-1);
  assert.deepEqual(last.cache_control, { type: 'ephemeral' });
  assert.equal(marks(sent[0].body), 3);
  assert.equal(JSON.stringify(messages).includes('cache_control'), false, 'the caller keeps its own copy unmarked');
});
test('a caller\'s own marks are kept, never doubled, and never more than four in all', async () => {
  const sent = capture({ content: [], stop_reason: 'end_turn', usage: {} });
  const system = [{ type: 'text', text: 'static', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'time and recall' }];
  await wire.request(anthropic, { system, messages: toolLoop(), tools });
  assert.equal(sent[0].body.system[1].cache_control, undefined, 'the changing tail stays unmarked');
  assert.equal(marks(sent[0].body), 3);
  // The tools and the system prompt hold between replies, often more than
  // five minutes apart: kept for an hour, the caller's own mark included;
  // the step so far keeps five minutes, after them as Anthropic requires.
  assert.deepEqual(sent[0].body.system[0].cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepEqual(sent[0].body.tools.at(-1).cache_control, { type: 'ephemeral', ttl: '1h' });
  assert.deepEqual(sent[0].body.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' });
  assert.deepEqual(system[0].cache_control, { type: 'ephemeral' }, 'the caller keeps its own copy as it was');
  const crowded = toolLoop();
  crowded.slice(0, 2).forEach(m => { if (Array.isArray(m.content)) m.content[0].cache_control = { type: 'ephemeral' }; });
  crowded[0] = { role: 'user', content: [{ type: 'text', text: 'a', cache_control: { type: 'ephemeral' } }, { type: 'text', text: 'b', cache_control: { type: 'ephemeral' } }] };
  await wire.request(anthropic, { system, messages: crowded, tools });
  assert.ok(marks(sent[1].body) <= 4);
});
test('OpenAI-style services and Gemini get the same prompt with no caching marks', async () => {
  for (const [conn, reply] of [
    [{ backend: 'custom', baseUrl: 'https://api.deepinfra.com/v1/openai', apiKey: 'k', model: 'm' }, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }],
    [{ backend: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-x' }, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }],
    [{ backend: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'k', model: 'gemini-x' }, { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }],
  ]) {
    const sent = capture(reply);
    await wire.request(conn, { system: [{ type: 'text', text: 'You are Closedhand.', cache_control: { type: 'ephemeral' } }], messages: toolLoop(), tools });
    assert.equal(marks(sent[0].body), 0, conn.backend);
    assert.ok(JSON.stringify(sent[0].body).includes('You are Closedhand.'), conn.backend);
  }
});

// A request read back from the database (a reply handed to the background, a
// task carried on after a question) has each tool call's input in jsonb's own
// key order, shorter keys first. Sent in another order than before, the calls
// no longer match what the provider cached, and all after the first is read
// again at full price.
const jsonbOrder = (v) => Array.isArray(v) ? v.map(jsonbOrder) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort((a, b) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0)).map((k) => [k, jsonbOrder(v[k])])) : v;
test('a tool call read back from the database is sent byte for byte as it was, on every provider', async () => {
  const asWritten = { conversation_id: 'c1', limit: 20, filter: { sender_name: 'Rosa', day: 'Friday' }, tags: [{ name: 'x', id: 1 }] };
  const history = (input) => [
    { role: 'user', content: 'What did Rosa say?' },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_cache', input }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '[]' }] },
  ];
  assert.notDeepEqual(Object.keys(jsonbOrder(asWritten)), Object.keys(asWritten), 'the database really reorders it');
  for (const [conn, reply] of [
    [anthropic, { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} }],
    [{ backend: 'custom', baseUrl: 'https://api.deepinfra.com/v1/openai', apiKey: 'k', model: 'm' }, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }],
    [{ backend: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'k', model: 'gemini-x' }, { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }],
  ]) {
    const sent = capture(reply);
    await wire.request(conn, { system: 'You are Closedhand.', messages: history(asWritten), tools });
    await wire.request(conn, { system: 'You are Closedhand.', messages: history(jsonbOrder(asWritten)), tools });
    assert.equal(JSON.stringify(sent[1].body), JSON.stringify(sent[0].body), conn.backend);
  }
});

// What changes per message rides in front of the newest request
// (lib/engine.js withTurnContext), so the system prompt and the earlier
// conversation are the same from one message to the next and can be reused
// from cache, on every provider. The person's own words stay last.
const vm = require('node:vm');
const engineSrc = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
const box = {};
vm.runInNewContext(engineSrc.slice(engineSrc.indexOf('const TURN_MARK = '), engineSrc.indexOf('\n}\n', engineSrc.indexOf('function withTurnContext(')) + 3) + '\nthis.place = withTurnContext;', box);
const SYSTEM = [{ type: 'text', text: 'You are Closedhand.', cache_control: { type: 'ephemeral' } }];
const contextFor = (minute) => `Current time: 09:0${minute}. LANGUAGE: reply in English.`;
const firstMessage = [{ role: 'user', content: 'Book the usual table' }, { role: 'assistant', content: 'Done, 7pm at Rosa\'s.' }, { role: 'user', content: 'Thanks, and remind me at 6' }];
const nextMessage = [...firstMessage, { role: 'assistant', content: 'Reminder set for 6pm.' }, { role: 'user', content: 'What about Friday?' }];

test('the per-message part goes in front of the newest request, the user\'s words last, and the stored conversation is untouched', () => {
  const before = JSON.stringify(nextMessage);
  const placed = box.place(nextMessage, contextFor(1));
  assert.equal(JSON.stringify(nextMessage), before);
  const last = placed.at(-1);
  assert.equal(last.role, 'user');
  assert.match(last.content[0].text, /^\[Closedhand context for this message, not written by the user\]\nCurrent time: 09:01/);
  assert.equal(JSON.stringify(last.content.at(-1)), JSON.stringify({ type: 'text', text: 'What about Friday?' }));
  assert.equal(JSON.stringify(placed.at(-2).content.at(-1).cache_control), JSON.stringify({ type: 'ephemeral', ttl: '1h' }), 'the end of the earlier conversation is marked, for an hour: replies often come more than five minutes later');
  assert.equal(placed.slice(0, -2).some(m => JSON.stringify(m).includes('cache_control')), false);
  assert.equal(box.place([{ role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: '{}' }] }], 'x'), null, 'no request, no placement');
});

test('mid-task the context stays on the request, after tool calls, and Anthropic gets at most four marks', async () => {
  const sent = capture({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} });
  const loop = [...firstMessage, { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_cache', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{}' }] }];
  await wire.request(anthropic, { system: SYSTEM, messages: box.place(loop, contextFor(1)), tools });
  const body = sent[0].body;
  assert.equal(marks(body), 4, 'system, the earlier conversation, the step so far, the tools');
  assert.match(body.messages[2].content[0].text, /Closedhand context/);
  assert.equal(body.system.length, 1, 'the system prompt alone');
});

test('two messages in a row share the system prompt and the earlier conversation, on every provider', async () => {
  for (const [conn, reply] of [
    [anthropic, { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} }],
    [{ backend: 'custom', baseUrl: 'https://api.deepinfra.com/v1/openai', apiKey: 'k', model: 'm' }, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }],
    [{ backend: 'openai', baseUrl: 'https://api.openai.com/v1', apiKey: 'k', model: 'gpt-x' }, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }],
    [{ backend: 'xai', baseUrl: 'https://api.x.ai/v1', apiKey: 'k', model: 'grok-x' }, { choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: {} }],
    [{ backend: 'gemini', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', apiKey: 'k', model: 'gemini-x' }, { candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }] }],
  ]) {
    const sent = capture(reply);
    await wire.request(conn, { system: SYSTEM, messages: box.place(firstMessage, contextFor(1)), tools });
    await wire.request(conn, { system: SYSTEM, messages: box.place(nextMessage, contextFor(7)), tools });
    const [a, b] = sent.map(s => s.body);
    const strip = (x) => x === undefined ? null : JSON.parse(JSON.stringify(x, (k, v) => k === 'cache_control' ? undefined : v));
    const turns = (body) => strip(body.messages || body.contents);
    // Everything before the first message's request is sent again unchanged.
    const shared = conn.backend === 'gemini' || conn.backend === 'anthropic' ? 2 : 3; // OpenAI-style puts the system prompt first in messages
    assert.deepEqual(turns(b).slice(0, shared), turns(a).slice(0, shared), conn.backend);
    assert.deepEqual(strip(b.system || b.systemInstruction), strip(a.system || a.systemInstruction), conn.backend);
    const lastTurn = JSON.stringify(turns(b).at(-1));
    assert.ok(lastTurn.indexOf('Closedhand context') < lastTurn.indexOf('What about Friday?'), conn.backend + ': the user\'s words come last');
    assert.ok(!JSON.stringify(turns(b).slice(0, -1)).includes('09:07'), conn.backend + ': the clock is only on the newest request');
    if (conn.backend !== 'anthropic') assert.equal(marks(b), 0, conn.backend);
  }
});

// A reply that follows the last closely carries on from what that reply sent
// (lib/last-turn.js), marks and all, and each placement adds one. The fourth
// quick follow-up in a row went with five and Anthropic refused it ("A
// maximum of 4 blocks with cache_control may be provided"). Never more than
// four, the newest kept.
test('a run of carried-on follow-ups never sends more than four marks, and keeps the newest', async () => {
  const sent = capture({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} });
  let conversation = [{ role: 'user', content: 'The order for Sam Fixture' }, { role: 'assistant', content: 'Noted.' }];
  let last = null;
  for (let t = 1; t <= 6; t++) {
    conversation.push({ role: 'user', content: `follow-up ${t}` });
    let messages = last ? [...last, ...conversation.slice(-2)] : [...conversation];
    await wire.request(anthropic, { system: SYSTEM, messages: box.place(messages, contextFor(t % 10)), tools });
    messages = [...messages, { role: 'assistant', content: [{ type: 'tool_use', id: `t${t}`, name: 'search_cache', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${t}`, content: '{}' }] }];
    await wire.request(anthropic, { system: SYSTEM, messages: box.place(messages, contextFor(t % 10)), tools });
    const body = sent.at(-1).body;
    assert.ok(marks(body) <= 4, `follow-up ${t}: ${marks(body)} marks`);
    assert.deepEqual(body.messages.at(-1).content.at(-1).cache_control, { type: 'ephemeral' }, 'the step so far stays marked');
    last = box.place(messages, contextFor(t % 10));
    conversation.push({ role: 'assistant', content: `answer ${t}` });
  }
  assert.ok(sent.every((s) => marks(s.body) <= 4), "every request");
});

// A task paused for a yes keeps Closedhand's notes on the paused call
// (_spendCard, _chatLabel); carried on, Anthropic refused them as extra
// inputs and the task stopped. No block field starting with "_" is sent.
test('Closedhand\'s own notes on a block never go to Anthropic', async () => {
  const sent = capture({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} });
  const messages = toolLoop();
  Object.assign(messages[1].content[0], { _spendCard: 'Run this?', _chatLabel: 'Sam', _outboundHost: 'example.com' });
  await wire.request(anthropic, { system: 'You are Closedhand.', messages, tools });
  const block = sent[0].body.messages[1].content[0];
  assert.deepEqual(Object.keys(block).sort(), ['id', 'input', 'name', 'type']);
  assert.equal(messages[1].content[0]._spendCard, 'Run this?', 'the caller keeps its notes');
});

// Claude Opus 5.5, Sonnet 5.5, Fable and Mythos 5.1/5.2 refuse a forced tool
// choice: asked forced, every judgment with a report tool failed on Opus 5.5.
// They are asked with the choice left to them; one that refuses is learnt.
test('a forced tool choice goes unforced to a model that refuses one', async () => {
  const tool = { name: 'report', description: 'Report', input_schema: { type: 'object', properties: {} } };
  let sent = capture({ content: [{ type: 'tool_use', id: 't', name: 'report', input: {} }], stop_reason: 'tool_use', usage: {} });
  await wire.request({ ...anthropic, model: 'claude-opus-5-5' }, { messages: [{ role: 'user', content: 'x' }], tools: [tool], tool_choice: { type: 'tool', name: 'report' } });
  assert.deepEqual(sent[0].body.tool_choice, { type: 'auto' });
  sent = capture({ content: [], stop_reason: 'end_turn', usage: {} });
  await wire.request({ ...anthropic, model: 'claude-haiku-5-5' }, { messages: [{ role: 'user', content: 'x' }], tools: [tool], tool_choice: { type: 'tool', name: 'report' } });
  assert.deepEqual(sent[0].body.tool_choice, { type: 'tool', name: 'report' }, 'others are still forced');
  // A model not known yet that refuses: asked again unforced, and from then on.
  const bodies = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body); bodies.push(body);
    if (body.tool_choice.type === 'tool') return { ok: false, status: 400, headers: new Map(), json: async () => ({ error: { message: 'tool_choice: type "tool" and "any" are not supported for this model.' } }) };
    return { ok: true, json: async () => ({ content: [], stop_reason: 'end_turn', usage: {} }) };
  };
  await wire.request({ ...anthropic, model: 'claude-new-9' }, { messages: [{ role: 'user', content: 'x' }], tools: [tool], tool_choice: { type: 'tool', name: 'report' } });
  await wire.request({ ...anthropic, model: 'claude-new-9' }, { messages: [{ role: 'user', content: 'x' }], tools: [tool], tool_choice: { type: 'tool', name: 'report' } });
  assert.deepEqual(bodies.map((b) => b.tool_choice.type), ['tool', 'auto', 'auto']);
});

// A step that must answer in words, its tools kept for the conversation's
// tool calls (lib/engine.js: a search held until they say where they are).
test('a choice of no tool reaches every provider in its own words', async () => {
  let sent = capture({ content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} });
  await wire.request(anthropic, { messages: [{ role: 'user', content: 'x' }], tools, tool_choice: { type: 'none' } });
  assert.deepEqual(sent[0].body.tool_choice, { type: 'none' });
  sent = capture({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: {} });
  await wire.request({ backend: 'openai', baseUrl: 'https://llm.example/v1', apiKey: 'k', model: 'm' }, { messages: [{ role: 'user', content: 'x' }], tools, tool_choice: { type: 'none' } });
  assert.equal(sent[0].body.tool_choice, 'none');
  sent = capture({ candidates: [{ content: { parts: [{ text: 'ok' }] }, finishReason: 'STOP' }], usageMetadata: {} });
  await wire.request({ backend: 'gemini', baseUrl: 'https://gemini.example/v1beta', apiKey: 'k', model: 'g' }, { messages: [{ role: 'user', content: 'x' }], tools, tool_choice: { type: 'none' } });
  assert.deepEqual(sent[0].body.toolConfig, { functionCallingConfig: { mode: 'NONE' } });
});

// Anthropic says an account out of credit with a 400, and mid-stream as an
// error event; the person heard "couldn't get an answer in time". Both are a
// 402 now, which the chat says as the provider needing credit.
test('out of credit on Anthropic is a 402, not a hiccup', async () => {
  global.fetch = async () => ({ ok: false, status: 400, headers: new Map(), json: async () => ({ error: { type: 'invalid_request_error', message: 'Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.' } }) });
  const e = await wire.request(anthropic, { messages: [{ role: 'user', content: 'x' }] }).catch((x) => x);
  assert.equal(e.status, 402);
  assert.match(e.message, /returned HTTP 402\. The provider says this account needs payment or more credit\./);
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'model-wire.js'), 'utf8');
  assert.match(src, /OUT_OF_CREDIT\.test\(String\(event\.error\?\.message \|\| ""\)\) \? 402 : 500/, 'and part way through a reply');
});

// A tool loaded midway joined the tool list, the very start of what the
// provider reads, and the whole conversation was read again at full price.
// Now it is announced in the conversation (lib/announced-tools.js): sent as
// it is to a model that takes that, as the tool list it was anywhere else.
const announced = require('../lib/announced-tools');
const forecast = { name: 'harbour_forecast', description: 'Wind forecast', input_schema: { type: 'object', properties: {} } };
function captureAll(reply) {
  const sent = [];
  global.fetch = async (url, options) => { sent.push({ url, headers: options.headers, body: JSON.parse(options.body) }); return { ok: true, json: async () => reply }; };
  return sent;
}
const done = { content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn', usage: {} };
test('a tool loaded midway is announced to a model that takes it, the tool list untouched and the results still marked', async () => {
  const sent = captureAll(done);
  await wire.request({ ...anthropic, model: 'claude-opus-5-5' }, { system: 'You are Closedhand.', messages: [...toolLoop(), announced.announcement([forecast])], tools });
  const { headers, body } = sent[0];
  assert.equal(headers['anthropic-beta'], 'inline-tools-2026-09-15');
  assert.deepEqual(body.tools.map((t) => t.name), ['search_cache'], 'the list stays as it was');
  assert.deepEqual(body.messages.at(-1), { role: 'system', content: [{ type: 'tool_addition', tool: { type: 'tool_definition', definition: forecast } }] });
  assert.deepEqual(body.messages.at(-2).content.at(-1).cache_control, { type: 'ephemeral' }, 'the results before it are marked');
});
test('anywhere else, and where an announcement cannot stand, the tools go in the list as before', async () => {
  let sent = captureAll(done);
  await wire.request({ ...anthropic, model: 'claude-sonnet-5' }, { messages: [...toolLoop(), announced.announcement([forecast])], tools });
  assert.equal(sent[0].headers['anthropic-beta'], undefined);
  assert.deepEqual(sent[0].body.tools.map((t) => t.name), ['search_cache', 'harbour_forecast']);
  assert.equal(sent[0].body.messages.some((m) => m.role === 'system'), false);
  sent = captureAll({ choices: [{ message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }], usage: {} });
  await wire.request({ backend: 'custom', baseUrl: 'https://llm.example/v1', apiKey: 'k', model: 'some-model' }, { messages: [...toolLoop(), announced.announcement([forecast])], tools });
  assert.deepEqual(sent[0].body.tools.map((t) => t.function.name), ['search_cache', 'harbour_forecast']);
  assert.equal(JSON.stringify(sent[0].body).includes('tool_addition'), false);
  // First, or after the model's own message: Anthropic refuses it there.
  sent = captureAll(done);
  await wire.request({ ...anthropic, model: 'claude-opus-5-5' }, { messages: [announced.announcement([forecast]), { role: 'user', content: 'x' }, { role: 'assistant', content: 'y' }, announced.announcement([{ ...forecast, name: 'tide_table' }]), { role: 'user', content: 'z' }], tools });
  assert.deepEqual(sent[0].body.tools.map((t) => t.name), ['search_cache', 'harbour_forecast', 'tide_table']);
  assert.equal(sent[0].headers['anthropic-beta'], undefined);
  // Asked to answer with no tools: none are announced either.
  sent = captureAll(done);
  await wire.request({ ...anthropic, model: 'claude-opus-5-5' }, { messages: [...toolLoop(), announced.announcement([forecast]), { role: 'user', content: 'Sum up.' }] });
  assert.equal(sent[0].body.tools, undefined);
  assert.equal(sent[0].body.messages.some((m) => m.role === 'system'), false);
});
test('a model that refuses announced tools is asked again with them listed, and from then on', async () => {
  const bodies = [];
  global.fetch = async (url, options) => {
    const body = JSON.parse(options.body); bodies.push({ body, beta: options.headers['anthropic-beta'] });
    if (body.messages.some((m) => m.role === 'system')) return { ok: false, status: 400, headers: new Map(), json: async () => ({ error: { message: 'messages.3.content.0: `tool_addition` blocks are not supported for this model.' } }) };
    return { ok: true, json: async () => done };
  };
  const ask = () => wire.request({ ...anthropic, model: 'claude-haiku-5-5' }, { messages: [...toolLoop(), announced.announcement([forecast])], tools });
  await ask(); await ask();
  assert.deepEqual(bodies.map((b) => b.beta || null), ['inline-tools-2026-09-15', null, null]);
  assert.deepEqual(bodies.at(-1).body.tools.map((t) => t.name), ['search_cache', 'harbour_forecast']);
});
test('a later reply built from the conversation announces each tool where it was announced, so it reads from cache', () => {
  const defOf = (name) => ({ harbour_forecast: forecast, tide_table: { ...forecast, name: 'tide_table' } })[name] || null;
  const conversation = [{ role: 'user', content: 'Wind at Elara?' }];
  // The reply: loaded at its start, then one more after a tool result.
  let messages = [...conversation];
  let fresh = announced.unannounced(messages, new Set(['search_cache', 'harbour_forecast']), tools, defOf);
  assert.deepEqual(fresh.map((d) => d.name), ['harbour_forecast'], 'base tools are never announced');
  messages.push(announced.announcement(fresh)); announced.record(conversation, ['harbour_forecast']);
  messages.push({ role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_cache', input: {} }] }, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{}' }] });
  fresh = announced.unannounced(messages, new Set(['harbour_forecast', 'tide_table']), tools, defOf);
  assert.deepEqual(fresh.map((d) => d.name), ['tide_table'], 'one already announced is not announced again');
  messages.push(announced.announcement(fresh)); announced.record(conversation, ['tide_table']);
  conversation.push({ role: 'assistant', content: 'Force 4.' }, { role: 'user', content: 'And tomorrow?' });
  assert.deepEqual(conversation[0].toolsAdded, ['harbour_forecast', 'tide_table']);
  // Two later replies from the conversation alone: the same messages before the newest.
  const next = announced.withAnnouncements(conversation, defOf);
  assert.deepEqual(next.map((m) => m.role), ['user', 'system', 'assistant', 'user']);
  assert.deepEqual(next[1].content.map((b) => b.tool.definition.name), ['harbour_forecast', 'tide_table']);
  conversation.push({ role: 'assistant', content: 'Force 5.' }, { role: 'user', content: 'Thanks' });
  assert.deepEqual(announced.withAnnouncements(conversation, defOf).slice(0, 4), next);
  // A reply carried on keeps the announcements it sent, never a second copy.
  assert.equal(announced.withAnnouncements(messages, defOf).length, messages.length);
  // A tool that is gone is left out.
  assert.equal(announced.withAnnouncements([{ role: 'user', content: 'x', toolsAdded: ['gone_tool'] }], defOf).length, 1);
});

test('a tool the conversation no longer keeps is not announced again, and announced tools are sized as tools', () => {
  const defOf = (name) => ({ harbour_forecast: forecast, tide_table: { ...forecast, name: 'tide_table' } })[name] || null;
  const conversation = [{ role: 'user', content: 'Wind at Elara?', toolsAdded: ['harbour_forecast', 'tide_table'] }, { role: 'assistant', content: 'Force 4.' }, { role: 'user', content: 'Thanks' }];
  // Kept (lib/kept-tools.js) is what goes: tide_table was let go as idle.
  const next = announced.withAnnouncements(conversation, defOf, new Set(['harbour_forecast']));
  assert.deepEqual(next[1].content.map((b) => b.tool.definition.name), ['harbour_forecast']);
  assert.equal(announced.withAnnouncements(conversation, defOf, new Set()).length, conversation.length, 'none kept, none announced');
  // Both requests built from the conversation, the reply's and the one kept ready, go by the kept list.
  const src = engineSrc;
  assert.equal((src.match(/announced\.withAnnouncements\((?:messages|require\("\.\/looked-up"\)\.withNotes\(userId, conversation\)), defOf, loadedTools\)/g) || []).length, 2);
  assert.doesNotMatch(src, /withAnnouncements\([^)]*defOf\)/);
  // Condensing goes by the conversation's own size, as lib/conversation.js measures it.
  assert.match(src, /const sized = \(list\) => estimateContextTokens\(list\.filter\(\(m\) => !announced\.isAnnouncement\(m\)\), sizedSystem,/);
  assert.equal((src.match(/tokenEstimate = sized\(messages\);/g) || []).length, 2);
});

test('an hour mark after a reply carried on: the five-minute marks of its steps go, so Anthropic takes the request', async () => {
  const sent = captureAll(done);
  const hour = { type: 'ephemeral', ttl: '1h' }, five = { type: 'ephemeral' };
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'What is on today?', cache_control: hour }] },
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'search_cache', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: '{}', cache_control: five }] },
    { role: 'assistant', content: [{ type: 'text', text: 'Nothing.', cache_control: hour }] },
    { role: 'user', content: 'And tomorrow?' },
  ];
  await wire.request({ ...anthropic, model: 'claude-opus-5-5' }, { system: 'You are Closedhand.', messages, tools });
  const ttls = [];
  for (const m of sent[0].body.messages) for (const b of Array.isArray(m.content) ? m.content : []) if (b.cache_control) ttls.push(b.cache_control.ttl || '5m');
  assert.deepEqual(ttls, ['1h', '1h']);
  assert.deepEqual(messages[2].content[0].cache_control, five, 'the caller keeps its own copy');
});
test('a turn far back behind many announced tools is marked too, so what was stored is still found', () => {
  const many = announced.announcement(Array.from({ length: 30 }, (_, i) => ({ ...forecast, name: 'tool_' + i })));
  const list = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }, many, { role: 'assistant', content: 'd' }, { role: 'user', content: 'e' }];
  const placed = box.place(list, 'Current time: 09:00.');
  const marked = placed.map((m) => (Array.isArray(m.content) && m.content.some((b) => b.cache_control) ? m.role : '-'));
  assert.deepEqual(marked, ['-', 'assistant', '-', '-', 'assistant', '-']);
  const few = box.place([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: 'c' }, announced.announcement([forecast]), { role: 'assistant', content: 'd' }, { role: 'user', content: 'e' }], 'x');
  assert.equal(few.filter((m) => Array.isArray(m.content) && m.content.some((b) => b.cache_control)).length, 1, 'near enough: one mark');
});

// The main chat on Claude is kept in the cache through the day
// (lib/keep-ready.js): a message after a break of over an hour read nothing
// and stored the whole conversation again, about 80 cents on Opus.
const keep = require('../lib/keep-ready');
const { mock } = require('node:test');
test('the main chat is kept ready every 55 minutes until midnight, and stops once a ping had to store much', async () => {
  // The clock too, so the run's own time of day (late at night, near
  // midnight) never decides it.
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.parse('2026-11-27T12:00:00Z') });
  try {
    const asked = [];
    let usage = { cache_read_input_tokens: 100000, cache_creation_input_tokens: 300 };
    const client = { messages: { create: async (request) => { asked.push(request); return { content: [{ type: 'text', text: 'OK' }], usage }; } } };
    const request = { model: 'claude-opus-5-5', system: [{ type: 'text', text: 'You are Closedhand.' }], tools, messages: [{ role: 'user', content: keep.ASK }] };
    assert.equal(keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.now() }), true);
    mock.timers.tick(keep.EVERY_MS - 1000); await new Promise(setImmediate);
    assert.equal(asked.length, 0, 'nothing before 55 minutes');
    mock.timers.tick(1000); await new Promise(setImmediate); await new Promise(setImmediate);
    assert.equal(asked.length, 1);
    assert.equal(asked[0], request, 'the request the next message would send');
    mock.timers.tick(keep.EVERY_MS); await new Promise(setImmediate); await new Promise(setImmediate);
    assert.equal(asked.length, 2, 'and again 55 minutes later');
    usage = { cache_read_input_tokens: 30000, cache_creation_input_tokens: 70000 };
    mock.timers.tick(keep.EVERY_MS); await new Promise(setImmediate); await new Promise(setImmediate);
    assert.equal(asked.length, 3);
    assert.equal(keep._has('u-keep'), false, 'it changed since: no more pings');
    // Not past midnight in their time, and only on Claude.
    assert.equal(keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.parse('2026-11-27T23:30:00Z') }), false);
    // Nor in the night after it: a reply at a quarter to one keeps nothing
    // ready; one at five to five would ping at ten to six, still night; one at
    // five past five pings first at six.
    assert.equal(keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.parse('2026-11-28T00:45:00Z') }), false);
    assert.equal(keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.parse('2026-11-28T04:55:00Z') }), false);
    assert.equal(keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.parse('2026-11-28T05:05:00Z') }), true);
    keep.stop('u-keep');
    assert.equal(keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'America/New_York', now: Date.parse('2026-11-28T06:00:00Z') }), false, 'their night, not the server\'s');
    assert.equal(keep.note('u-keep', { client, backend: 'custom', request: { ...request, model: 'deepseek-v4' }, zone: 'Europe/London' }), false);
    // A reply starts the count again.
    keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.now() });
    mock.timers.tick(keep.EVERY_MS - 60000);
    keep.note('u-keep', { client, backend: 'anthropic', request, zone: 'Europe/London', now: Date.now() });
    mock.timers.tick(60000); await new Promise(setImmediate);
    assert.equal(asked.length, 3, 'the earlier timer was dropped');
    keep.stop('u-keep');
  } finally { mock.timers.reset(); }
});
test('the ping is the next message\'s request: the same system prompt, tools and marked conversation, the ask after the mark', () => {
  const src = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
  assert.match(src, /require\("\.\/kept-tools"\)\.save\(userId, ctx\.activeThreadId\)[\s\S]{0,700}=== "offer"\) \{[\s\S]{0,300}keep\.note\(userId/, 'after each full reply in the main chat');
  assert.match(src, /system: \[\{ type: "text", text: require\("\.\/prompt-steady"\)\.current\(`\$\{userId\}:full`\) \|\| buildSystemPrompt\(\), cache_control: \{ type: "ephemeral" \} \}\], tools: getAllTools\(\),\n\s+messages: withTurnContext\(withFiles\(\[\.\.\.announced\.withAnnouncements\(require\("\.\/looked-up"\)\.withNotes\(userId, conversation\), defOf, loadedTools\), \{ role: "user", content: keep\.ASK \}\]\), ""\)/);
  assert.match(src, /const systemPrompt = \[\{ type: "text", text: systemText, cache_control: \{ type: "ephemeral" \} \}\];/, 'set out as a reply sets out its own');
  assert.match(src, /let maxTokens = deepThink \? 16000 : \(isLight \? 256 : \(isQuick \? 2048 : 8192\)\);/, 'the same length a reply asks for');
  // The conversation's mark falls on the last reply, before the ask.
  const placed = box.place([{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b' }, { role: 'user', content: keep.ASK }], '');
  assert.equal(JSON.stringify(placed[1].content.at(-1).cache_control), JSON.stringify({ type: 'ephemeral', ttl: '1h' }));
});
