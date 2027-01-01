// A reply that says it did what nothing in it did goes back to the LLM once,
// told nothing changed (lib/claimed-change.js).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let reply = 'no', seen = null, fail = false;
stub('../lib/llm', { getInternalClient: () => ({ client: {}, model: 'fixture' }) });
stub('../lib/task-model', { modelCall: async (client, req) => { if (fail) throw Error('offline'); seen = req; return { content: [{ type: 'text', text: reply }] }; } });
const claimed = require('../lib/claimed-change');

test('only a reply that speaks of a change as done, with only look-ups run, is checked', () => {
  const yes = (r, tools = []) => assert.equal(claimed.worthChecking({ reply: r, toolsUsed: new Set(tools) }), true, r);
  const no = (r, tools = []) => assert.equal(claimed.worthChecking({ reply: r, toolsUsed: new Set(tools) }), false, r);
  yes('Changed to "Not until spring, I\'m afraid - probably April." Still unsent, ready when you are.');
  yes('Done. It now goes at 9am.');
  yes("I've added Tomas to the invite.");
  yes('Fair enough, dropped. I\'ve taken it out of the project.');
  yes('The reminder has been moved to Friday.', ['search_cache']);
  yes('Sent.', ['search_cache', 'web_search']);
  yes('It now reads: "Please confirm by Friday."');
  // A tool that changes something ran: the reply may be telling the truth.
  no('Changed to "probably April". Still unsent.', ['gmail_draft_update']);
  no('Sent.', ['search_cache', 'gmail_send_draft']);
  // Nothing said as done.
  no('Nell asked when the cake stand will be back. Want me to draft a reply?');
  no('Your train leaves at 9:14 from platform 3.');
  no('She sent you the invoice yesterday.');
  no('');
});

test('the model is asked about their latest message and the reply, and its answer read', async () => {
  reply = 'Yes';
  const r = await claimed.claimsUndone({ userId: 'u', userMessage: 'You can add probably April', lastAssistant: 'Prices taken out. Still unsent.', reply: 'Changed to "Not until spring - probably April."' });
  assert.equal(r, true);
  const msg = seen.messages[0].content;
  assert.match(msg, /Person's latest message: You can add probably April/);
  assert.match(msg, /Assistant's message before theirs: Prices taken out/);
  assert.match(msg, /The reply about to be sent: Changed to/);
  assert.equal(seen.max_tokens, 5);
  reply = 'no';
  assert.equal(await claimed.claimsUndone({ userId: 'u', userMessage: 'when is the cake stand back?', reply: 'Done looking: not until April.' }), false);
  reply = 'perhaps';
  assert.equal(await claimed.claimsUndone({ userId: 'u', userMessage: 'x', reply: 'Done.' }), null, 'unclear: the reply goes');
  fail = true;
  assert.equal(await claimed.claimsUndone({ userId: 'u', userMessage: 'x', reply: 'Done.' }), null, 'a failed check: the reply goes');
  fail = false;
});

test('the note tells the LLM what it said and that nothing changed', () => {
  const n = claimed.note('Changed to "probably April".\n\nStill unsent.');
  assert.match(n, /it said "Changed to "probably April"\. Still unsent\."/);
  assert.match(n, /nothing has been changed/);
  assert.match(n, /do it now with its tool/);
  assert.ok(claimed.note('x'.repeat(2000)).length < 700, 'a long reply is cut');
});

test('the engine checks the reply once, only for the person, never after a yes, and sends it back with the shown words taken back', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
  const at = src.indexOf('require("./claimed-change")');
  assert.ok(at > 0, 'wired in');
  const block = src.slice(src.lastIndexOf('if (opts.fromPerson', at), src.indexOf('continue;', at));
  assert.match(block, /opts\.fromPerson && !opts\.resume && !_claimChecked && !stoppedByThem && maxIterations > 0/);
  assert.match(block, /_claimChecked = true/);
  assert.match(block, /written\.reset\(\)/);
  assert.match(block, /claimed\.note\(finalText\)/);
  assert.ok(at > src.indexOf('if (!finalText) finalText = "Hey, what\'s up?";'), 'after the reply is settled');
  assert.ok(at < src.indexOf('require("./figures-check")'), 'before anything else is done to it');
});
