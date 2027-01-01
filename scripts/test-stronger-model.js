// Where the settings name a stronger model for tasks than for chat (the
// subscription's), it does a task's thinking: the first turn and the answer,
// with the steps between on the chat model, and a question that needs careful
// thought goes to it at once as a task. Routines stay on the chat model.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const read = (rel) => fs.readFileSync(path.join(__dirname, '..', rel), 'utf8');

const settings = (roles) => ({ profile: { settings: { model_config: {
  connections: { primary: { backend: 'openai', baseUrl: 'https://llm.invalid/v1', apiKey: 'fixture' } },
  roles: Object.fromEntries(Object.entries(roles).map(([role, model]) => [role, { connection: 'primary', model }])),
} } } });

test('a stronger model only where tasks name another model than chat', () => {
  const { getStrongerClient } = require('../lib/llm');
  assert.equal(getStrongerClient('u1', settings({ chat: 'fast-1', tasks: 'deep-2' }))?.model, 'deep-2');
  assert.equal(getStrongerClient('u1', settings({ chat: 'fast-1', tasks: 'fast-1' })), null, 'the same model: none');
  assert.equal(getStrongerClient('u1', settings({ chat: 'fast-1' })), null, 'no tasks model: none');
  assert.equal(getStrongerClient('u1', { profile: { settings: {} } }), null, 'no model settings: none');
});

test('the careful-thought check answers yes, no, or nothing', async () => {
  const stub = (rel, exports) => { const p = require.resolve(rel); const was = require.cache[p]; require.cache[p] = { id: p, filename: p, loaded: true, exports }; return () => { if (was) require.cache[p] = was; else delete require.cache[p]; }; };
  let reply = 'yes', seen = null, fail = false;
  const undo = [
    stub('../lib/llm', { getInternalClient: () => ({ client: {}, model: 'fixture' }) }),
    stub('../lib/task-model', { modelCall: async (client, req, opts) => { if (fail) throw Error('offline'); seen = { req, opts }; return { content: [{ type: 'text', text: reply }] }; } }),
  ];
  delete require.cache[require.resolve('../lib/hard-question')];
  const hard = require('../lib/hard-question');
  try {
    const ask = (m) => hard.needsThought({ userId: 'u1', store: {}, userMessage: m, lastAssistant: 'Morning, Dara.' });
    assert.equal(await ask('Should I go limited this year or stay a sole trader?'), true);
    assert.equal(seen.req.max_tokens, 5); assert.equal(seen.req.effort, 'fast'); assert.equal(seen.opts.timeoutMs, 6000);
    assert.match(seen.req.messages[0].content, /Morning, Dara\.[\s\S]*limited this year/, 'the message, after what came before it');
    reply = 'No.'; assert.equal(await ask('thanks!'), false);
    reply = 'maybe'; assert.equal(await ask('hmm'), null, 'no clear answer: the fast model answers');
    fail = true; assert.equal(await ask('Which offer should I take?'), null, 'no answer: the fast model answers');
    assert.equal(await hard.needsThought({ userId: 'u1', store: {}, userMessage: '  ' }), false);
  } finally { undo.forEach((u) => u()); delete require.cache[require.resolve('../lib/hard-question')]; }
});

test('a task steps with the chat model and the stronger model writes its answer', () => {
  const agents = read('lib/agents.js');
  const thinker = new Function('getStrongerClient', `${agents.match(/function thinkerFor[\s\S]*?\n\}/)[0]} return thinkerFor;`)(() => 'stronger');
  assert.equal(thinker('u1', {}, { light: true }), null, 'never for a routine');
  assert.equal(thinker('u1', {}, { request: { chat: {} } }), null, 'nor for a booking handed over from chat: "it is booked" goes out at once');
  assert.equal(thinker('u1', {}, { request: { chat: {} }, thought: true }), 'stronger', 'a question that needs careful thought gets it');
  assert.equal(thinker('u1', {}, {}), 'stronger', 'as does a task started elsewhere, where nothing judged it');
  // The steps: the chat model, quick for a question handed over for careful thought.
  assert.match(agents, /const quickSteps = currentTask\?\.runtime\?\.thought && thinkerFor\(userId, userStore, currentTask\?\.runtime\);\n\s+const \{ client: agentClient \} = getUserLLMClient\(userId, userStore\);/);
  assert.match(agents, /effort: quickSteps \? "fast" : currentTask\?\.runtime\?\.modelTier \|\| "default",/);
  assert.doesNotMatch(agents, /FIRST_TURN|runtime\?\.planned/, 'no planning turn: it took minutes and made a team of a question');
  // The answer: the stronger model's, thinking in full, with no tools.
  assert.match(agents, /const writer = finalText\.trim\(\) && !pageWritten && typedAnswer === null \? thinkerFor\(userId, userStore, currentTask\?\.runtime\) : null;/);
  assert.match(agents, /lastStatus = "Thinking it through to write your answer";\n\s*showLive\(lastStatus\);/, 'said on the line: it can think for two minutes with no step to show');
  assert.match(agents, /createAgentResponse\(writer\.client, \{ model: writer\.model, effort: "strong", max_tokens: 8000, system: systemPrompt, \.\.\.\(change \? pages\.onlyCalls\(request\(asked\), \[change\]\) : \{ \.\.\.request\(asked\), tool_choice: \{ type: "none" \} \}\) \}, provider, change \? \{ timeoutMs: THINK_MS \} : \{ timeoutMs: writeMs, once: true \}\);/, 'an answer the steps already have a version of is waited for a few minutes at most, once');
  assert.match(agents, /if \(endsTask\(e\)\) throw e;\n[^\n]*\n\s+console\.log\(`Agent \$\{taskId\} answer not from the stronger model/, "a failure leaves the steps' own answer; a stop ends the task");
  assert.match(agents, /const endsTask = \(e\) => e\?\.code === "TASK_STOPPED" \|\| e\?\.code === "TASK_BUDGET_EXCEEDED";/);
  // Strong effort sends no thinking switch to the TEE's models: they think in full.
  const { effortOptions } = require('../lib/model-policy');
  assert.deepEqual(effortOptions({ reasoning: 'template' }, 'strong'), {});
  assert.deepEqual(effortOptions({ reasoning: 'template' }, 'fast'), { chat_template_kwargs: { enable_thinking: false } }, 'quick steps think not at all');
  // A routine's run is marked light, a question's thought.
  assert.match(read('lib/scheduling.js'), /startAgent\(targetUserId, deliverPlatform, targetChatId, schedule\.prompt, [^\n]*, from, \{ light: true \}\);/);
  assert.match(agents, /\.\.\.\(options\.light \? \{ light: true \} : \{\}\), \.\.\.\(options\.thought \? \{ thought: true \} : \{\}\) \}\);/);
});

test('a page call is sent with the page calls alone, whatever the chat had loaded', async () => {
  assert.match(read('lib/agents.js'), /ask: \(m\) => createAgentResponse\(by\.client, \{[^\n]*\.\.\.require\("\.\/page-writer"\)\.onlyCalls\(request\(m\), require\("\.\/page-writer"\)\.PAGE_CALLS\.map/);
  const { request } = require('../lib/model-wire');
  const { announcement } = require('../lib/announced-tools');
  const { onlyCalls } = require('../lib/page-writer');
  const tool = (name) => ({ name, description: `${name}.`, input_schema: { type: 'object', properties: {} } });
  const page = [tool('save_report'), tool('agent_report_update')];
  const messages = [
    { role: 'user', content: [{ type: 'text', text: 'Fill in the allotment form for Dara.' }] },
    announcement([tool('drive_search'), tool('calendar_list')]),
    { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'drive_search', input: {} }] },
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'Plot 14' }] },
  ];
  const wasFetch = global.fetch; let sent = null;
  global.fetch = async (url, o) => { sent = JSON.parse(o.body); return new Response(JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } }); };
  const conn = { backend: 'custom', provider: 'other', baseUrl: 'https://llm.invalid/v1', apiKey: 'fixture', capabilities: {} };
  try {
    await request(conn, { model: 'm', max_tokens: 9, messages, tools: page });
    const before = sent;
    assert.equal(before.tools.length, 4, 'as they are, the announced tools join the list');
    await request(conn, { model: 'm', max_tokens: 9, ...onlyCalls({ messages, tools: [tool('other')] }, page) });
    assert.deepEqual(sent.tools.map((t) => t.function.name), ['save_report', 'agent_report_update']);
    assert.deepEqual(sent.messages, before.messages, 'and nothing said or found is left out');
  } finally { global.fetch = wasFetch; }
});

test('a question that needs careful thought goes to a task before the fast model answers', () => {
  const engine = read('lib/engine.js');
  // Asked beside recall, only where there is a stronger model and a hand-over could happen.
  assert.match(engine, /if \(!opts\.fromPerson \|\| opts\.resume \|\| isLight \|\| isQuick \|\| !chatId \|\| opts\._noHandover \|\| opts\._noYield\n\s+\|\| !require\("\.\/llm"\)\.getStrongerClient\(userId, ctx\.activeUserStore\)\) return null;[\s\S]{0,80}require\("\.\/hard-question"\)\.needsThought/);
  // Read once the request is built and before it is sent; a yes hands it over at the next step.
  assert.match(engine, /lastSent = \{ system: apiParams\.system[^\n]*\n[\s\S]{0,700}if \(thoughtCheck\) \{[\s\S]{0,400}setTimeout\(\(\) => r\(null\), THOUGHT_WAIT_MS\)[\s\S]{0,120}if \(said === true\) \{ waitMet = THOUGHT; continue; \}/);
  assert.match(engine, /const THOUGHT_WAIT_MS = 2500;/);
  // The task carries the request whole, with a note saying why, and the person is told it is being thought through.
  assert.match(engine, /snapshot\.chat = \{ system: lastSent\.system, tools: lastSent\.tools, messages: lastSent\.place\(messages\), \.\.\.\(waitMet === THOUGHT \? \{ note: THOUGHT_NOTE \} : \{\}\) \};/);
  assert.match(engine, /composeHandover\(userId, asked, \[\.\.\.toolsUsed\], elapsed, deliverPlatform, waitMet === THOUGHT\)/);
  assert.match(engine, /thinking \? "telling the person you are working through this properly and will be back here in a few minutes, and that they can keep chatting meanwhile\."/);
  assert.doesNotMatch(engine.match(/const THOUGHT_NOTE = "([^"]*)"/)[1], /—/);
  // The task uses the note given in place of the usual one.
  assert.match(read('lib/task-evidence.js'), /const note = \{ type: "text", text: chat\.note \|\| CARRIED_ON \};/);
});

// Answers set out every exception to a rule nobody had asked about, and kept
// on doing so until they were given a length to be right at (2026-12-29).
test('the final answer has a length to be right at, what may go past it, and what is never left out', () => {
  const note = read('lib/agents.js').match(/const FINAL_TURN = "([^"]*)"/)[1];
  for (const said of ['never a plan', 'Most answers are right at 50 to 120 words', 'Go past that only for what they asked to have in full: detail', 'everything they need to sort out or think about', 'Never leave out something they must do, decide or be warned of', 'any deadline', 'what more you can go into', 'say what is unsure', 'take its facts, not its length']) assert.ok(note.includes(said), said);
  assert.doesNotMatch(note, /\bcomplete\b/, 'asked to be complete, it said everything it knew');
});
