// Pulse's writer starts with a few tools and unlocks the rest on demand, as
// the chat does, instead of resending every tool on every step.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { INTERNAL_TOOLS } = require('../lib/tools/definitions');
const { PULSE_INITIAL, pulseToolScope, pulseMayUse } = require('../lib/pulse-tools');
const connectedApp = [
  { name: 'shopify_list_orders', description: 'List recent orders in the connected Shopify store.', input_schema: { type: 'object', properties: { status: { type: 'string' } } } },
  { name: 'linear_search_issues', description: 'Search issues in Linear.', input_schema: { type: 'object', properties: { query: { type: 'string' } } } },
  { name: 'shopify_create_refund', description: 'Refund an order in the connected Shopify store.', input_schema: { type: 'object', properties: { order_id: { type: 'string' } } } },
];
// What the connected app says about its own tools (MCP's readOnlyHint).
const appReadOnly = (name) => name === 'shopify_list_orders' || name === 'linear_search_issues';
const all = [...INTERNAL_TOOLS.map(t => ({ name: t.name, description: t.description || '', input_schema: t.input_schema || { type: 'object', properties: {} } })), ...connectedApp];
const names = defs => defs.map(t => t.name);

test('every starting tool exists, so a rename cannot silently drop one', () => {
  const known = new Set(INTERNAL_TOOLS.map(t => t.name));
  for (const name of PULSE_INITIAL) assert.ok(known.has(name), name);
});
test('the writer starts with its own tools in full and sees every other one, connected apps included, by name', () => {
  const scope = pulseToolScope(all, appReadOnly);
  const first = names(scope.request([]).tools);
  for (const name of PULSE_INITIAL) assert.ok(first.includes(name), name);
  assert.ok(!first.includes('shopify_list_orders'), 'a connected app waits to be unlocked');
  assert.deepEqual([...first].sort(), [...PULSE_INITIAL].sort(), 'exactly the starting set, the same every check');
  for (const t of all.filter(t => pulseMayUse(t.name, appReadOnly))) assert.ok(scope.catalog.includes(t.name), 'listed: ' + t.name);
  assert.match(scope.catalog, /get_tool_details/);
});
test('asking for a tool unlocks it on the next step, connected apps included; unknown names are refused', () => {
  const scope = pulseToolScope(all, appReadOnly);
  const described = scope.describe('shopify_list_orders');
  assert.equal(described.name, 'shopify_list_orders'); assert.ok(described.input_schema);
  assert.match(scope.describe('no_such_tool').error, /not available/);
  const messages = [{ role: 'assistant', content: [{ type: 'tool_use', name: 'get_tool_details', input: { tool_name: 'shopify_list_orders' } }] }];
  const next = scope.request([...messages, { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'x', content: '{}' }] }]);
  assert.ok(require('../lib/announced-tools').announcedNames(next.messages).has('shopify_list_orders'), 'announced after that step');
  assert.deepEqual(names(next.tools), names(scope.request([]).tools), 'the list itself stays the same');
  assert.equal(scope.has('shopify_list_orders'), true); assert.equal(scope.has('no_such_tool'), false);
});
test('each writer step carries a fraction of what it used to', () => {
  const scope = pulseToolScope(all, appReadOnly);
  const now = JSON.stringify(scope.request([]).tools).length + scope.catalog.length;
  const before = JSON.stringify(all).length;
  assert.ok(now < before * 0.25, `${now} vs ${before} characters`);
});
test('the writer uses the scope for its tools, its catalogue and get_tool_details', () => {
  const src = fs.readFileSync(require.resolve('../lib/pulse.js'), 'utf8');
  assert.match(src, /\.\.\.toolScope\.request\(messages, \[SEND_TOOL\]\),/);
  assert.match(src, /toolScope\.catalog/);
  assert.match(src, /toolScope\.describe\(block\.input\?\.tool_name\)/);
  assert.doesNotMatch(src, /tools: \[\.\.\.tools, SEND_TOOL\]/);
});
test('the time comes last, so each check starts with the same prompt and providers can reuse it', () => {
  const src = fs.readFileSync(require.resolve('../lib/pulse.js'), 'utf8');
  const prompt = src.slice(src.indexOf('const fullPrompt'), src.indexOf(';', src.indexOf('const fullPrompt')));
  assert.ok(prompt.indexOf('toolScope.catalog') < prompt.indexOf('timeContext.timeBlock'), prompt);
  const system = src.slice(src.indexOf('const systemPrompt = `'), src.indexOf('`;', src.indexOf('const systemPrompt = `')));
  assert.doesNotMatch(system, /nowStamp|timeBlock/);
});

// An email anyone can send is part of what Pulse reads, so one could be
// written to steer it. Pulse looks things up and messages the person; every
// change goes back to them, to ask for in chat.
test('Pulse can only look things up: nothing that sends, changes, deletes or fetches an address', () => {
  const scope = pulseToolScope(all, appReadOnly);
  const changes = ['gmail_send', 'gmail_reply', 'send_mail', 'gmail_create_draft', 'gmail_draft_update', 'gmail_send_draft', 'outlook_create_draft', 'outlook_draft_update', 'outlook_send_draft', 'update_mail_draft', 'send_mail_draft', 'gcal_create_event', 'gcal_update_event',
    'gcal_delete_event', 'calendar_delete_event', 'outlook_send', 'drive_send_file', 'update_settings', 'delete_fact', 'api_request',
    'sandbox_exec', 'sandbox_browse', 'bridge_shell_run', 'bridge_files_write', 'automation_create', 'booking_update', 'web_fetch', 'shopify_create_refund'];
  for (const name of changes) {
    assert.equal(scope.has(name), false, name + ' must not be usable');
    assert.ok(!scope.catalog.includes(name + ','), name + ' must not be listed');
    assert.ok(scope.describe(name).error, name + ' must not unlock');
  }
  for (const name of PULSE_INITIAL) assert.equal(pulseMayUse(name), true, name);
  assert.equal(scope.has('shopify_list_orders'), true, "a connected app's read stays");
  assert.equal(pulseMayUse('shopify_list_orders'), false, 'a connected app tool that says nothing counts as a change');
});
// Pulse reads mail from anyone, and a Pinned Fact is treated as settled in
// every later chat: one email could have pinned "their bank details changed".
// Facts from what comes in are pinned only by lib/facts-follow.js, from an
// item's own words; the person's own answers are pinned in chat.
test('Pulse never pins a fact', () => {
  const scope = pulseToolScope(all, appReadOnly);
  assert.equal(PULSE_INITIAL.includes('pin_fact'), false);
  assert.equal(pulseMayUse('pin_fact'), false);
  assert.equal(scope.has('pin_fact'), false);
  assert.ok(scope.describe('pin_fact').error, 'and cannot unlock it');
  assert.equal(scope.has('get_facts'), true, 'it still reads them');
});
test('a tool Pulse asks for and cannot use is turned down with what to do instead', () => {
  const src = fs.readFileSync(require.resolve('../lib/pulse.js'), 'utf8');
  assert.match(src, /pulseToolScope\(getPulseTools\(store\), \(name\) => mcpToolReadOnly\(userId, name\)\)/);
  assert.match(src, /say so in your message and they can ask for it in chat/);
});

// A tool renamed or removed dropped out of these lists without a sound: the
// read-only list named list_datasets (the tool is dataset_list) and three
// Google Calendar tools long gone, and "ask first" held two names no tool had,
// so deleting a calendar event went unasked.
test('every tool named in a safety or read-only list is a real tool', () => {
  const fs = require('node:fs'), path = require('node:path');
  const real = new Set(INTERNAL_TOOLS.map((t) => t.name));
  const lists = {
    'lib/confirmation.js': /ACTIONS_NEEDING_CONFIRMATION = \[([\s\S]*?)\];/g,
    'lib/read-only-tools.js': /new Set\(\[([\s\S]*?)\]\)/g,
    'lib/task-tools.js': /new Set\(\[([\s\S]*?)\]\)/g,
    'lib/send-gate.js': /new Set\(\[([\s\S]*?)\]\)/g,
    'lib/recipient-guard.js': /new Set\(\[([\s\S]*?)\]\)/g,
    'lib/self-send.js': /new Set\(\[([\s\S]*?)\]\)/g,
    'lib/pulse-tools.js': /new Set\(\[([\s\S]*?)\]\)/g,
  };
  let seen = 0;
  for (const [file, list] of Object.entries(lists)) {
    const src = fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
    for (const block of src.matchAll(list)) for (const m of block[1].matchAll(/["']([a-z][a-z0-9]*(?:_[a-z0-9]+)+)["']/g)) {
      seen++;
      assert.ok(real.has(m[1]), `${file} names ${m[1]}, which is not a tool`);
    }
  }
  assert.ok(seen > 80, 'the lists were found');
  const asks = fs.readFileSync(path.join(__dirname, '..', 'lib/confirmation.js'), 'utf8').match(/ACTIONS_NEEDING_CONFIRMATION = \[([\s\S]*?)\];/)[1];
  for (const name of [...real].filter((n) => /_delete_event$/.test(n))) assert.ok(asks.includes(`"${name}"`), `${name} asks first`);
});
