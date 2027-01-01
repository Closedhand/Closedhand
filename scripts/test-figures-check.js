// Sums and comparisons in a chat answer are checked by code, not by the model,
// and only the wrong sentences change.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
let replies = [];
stub('../lib/llm', { getInternalClient: () => ({ client: {}, model: 'fixture' }) });
stub('../lib/task-model', { modelCall: async () => ({ content: [{ type: 'text', text: replies.shift() || '{}' }] }) });
const fc = require('../lib/figures-check');
const wrong = "Food, at £41.20, is ahead of Transport (£24.00), Books (£16.50) and Leisure (£12.10) combined on its own.";
const right = "Food, at £41.20, is more than Transport (£24.00) and well ahead of Books (£16.50) and Leisure (£12.10).";

test('the arithmetic is done in code', () => {
  assert.match(fc.judge({ left: [41.20], relation: '>', right: [24, 16.5, 12.1] }, wrong, ''), /less than 24 \+ 16\.5 \+ 12\.1 = 52\.6/);
  assert.equal(fc.judge({ left: [41.20], relation: '>', right: [24, 16.5, 12.1] }, right, ''), null, 'not combined unless the sentence says so');
  assert.equal(fc.judge({ left: [41.20], relation: '>', right: [99] }, 'Food beats rent (£24.00).', 'Food 41.20'), null, 'a number nobody stated is ignored');
  assert.match(fc.judge({ part: 41.20, whole: 98.15, percent: 50 }, '41.20 is 50% of 98.15', ''), /41\.98%/);
  assert.equal(fc.judge({ part: 41.20, whole: 98.15, percent: 42 }, '41.20 is 42% of 98.15', ''), null);
  // A change by a percentage, and one amount in two currencies, were once
  // "corrected" and a right answer's ranges mangled.
  assert.equal(fc.judge({ part: 1890, whole: 2100, percent: 10, change: 'off' }, '£1,890 with 10% off £2,100', ''), null, '10% off');
  assert.match(fc.judge({ part: 1890, whole: 2100, percent: 20, change: 'off' }, '£1,890 with 20% off £2,100', ''), /10(\.00)?% off 2100, not 20%/);
  assert.equal(fc.judge({ part: 120, whole: 100, percent: 20, change: 'more' }, '120 is 20% more than 100', ''), null, '20% more');
  assert.equal(fc.judge({ left: [412000], relation: '=', right: [2100] }, 'JPY 412,000 = £2,100', ''), null, 'a conversion is not a sum');
  assert.equal(fc.judge({ left: [196], relation: '=', right: [1] }, 'about 196 JPY to the pound', ''), null, 'nor is a rate');
  assert.match(fc.judge({ left: [24, 16.5, 12.1], relation: '=', right: [60] }, '24 + 16.5 + 12.1 = 60', ''), /52\.6, which is less than 60/, 'a sum gone wrong still is');
  assert.match(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'lib', 'figures-check.js'), 'utf8'), /a conversion, an exchange rate or a price per unit \(JPY 412,000 = £2,100; 196 JPY to the pound\) is not a claim, so leave it out/);
});

test('only the sentence proved wrong is replaced', async () => {
  replies = [JSON.stringify({ claims: [{ sentence: wrong, left: [41.20], relation: '>', right: [24, 16.5, 12.1] }] }),
    JSON.stringify({ fixes: [{ wrong, right: 'Food, at £41.20, is the biggest single category, though less than the other three combined.' }] })];
  const out = await fc.correct({ userId: 'u', answer: wrong + '\n\nChart is on the canvas.', evidence: '' });
  assert.equal(out, 'Food, at £41.20, is the biggest single category, though less than the other three combined.\n\nChart is on the canvas.');
  replies = [JSON.stringify({ claims: [{ sentence: right, left: [41.20], relation: '>', right: [24, 16.5, 12.1] }] })];
  assert.equal(await fc.correct({ userId: 'u', answer: right, evidence: '' }), right, 'a right answer is left alone');
  replies = ['not json'];
  assert.equal(await fc.correct({ userId: 'u', answer: wrong, evidence: '' }), wrong, 'no verdict means as written');
});

test('it runs only on answers that compare figures, before the answer is sent', () => {
  assert.equal(fc.worthChecking(wrong), true);
  assert.equal(fc.worthChecking('Your flight leaves at 11:55.'), false);
  assert.equal(fc.worthChecking('Added: Mon 9 Nov, 11:00 (to 16:00); Tue 10 Nov, 13:00; Wed 11 Nov, 10:30. Your calendar shows UTC+8, so it reads behind Tokyo.'), false, 'times, dates and zones say when, not how much');
  assert.equal(fc.worthChecking('On 3 Nov you spent £40 and £25, more than the £60 in October.'), true, 'a sum on a date is still checked');
  const engine = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
  const at = engine.indexOf('figures.worthChecking(finalText)');
  assert.ok(at > 0 && at < engine.indexOf('finalText = require("./follow-on").withBreaks(finalText);'));
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'tools', 'definitions.js'), 'utf8'), /This is the one source for weather/);
});

// "$6,420, about £4,870.15" is one amount converted: read as a sum it was
// "corrected" into £6,420, about $4,870.15. Two currencies said to be equal
// are a conversion however close they are; a sum in one currency is checked.
test('figures in two currencies said to be equal are a conversion, never a sum to correct', async () => {
  const totals = 'Running totals now: **$6,420**, about **£4,870.15**.';
  assert.equal(fc.judge({ sentence: totals, left: [6420], relation: '=', right: [4870.15] }), null);
  assert.equal(fc.judge({ sentence: 'That is 1,150 USD, or 877.61 GBP.', left: [1150], relation: '=', right: [877.61] }), null, 'written as codes too');
  assert.match(fc.judge({ sentence: 'Together $990 and $160 come to $1,250.', left: [990, 160], relation: '=', right: [1250] }), /990 \+ 160 = 1150/, 'a sum in one currency is still checked');
  const answer = `10 × $110 = **$1,100 = £827.90**. ${totals}`;
  replies = [JSON.stringify({ claims: [{ sentence: totals, left: [6420], relation: '=', right: [4870.15] }] })];
  assert.equal(await fc.correct({ userId: 'u1', store: {}, answer }), answer, 'the answer goes as written');
});

// "You had 36 green and 14 cream; the order took 24 green and all 14 cream,
// so you are left with 24 green and 2 cream" went out unchecked: what is
// left after some is taken away is a sum too.
test('what is left after some is taken away is checked, each thing apart, mended in one go', async () => {
  assert.match(fc.judge({ from: 36, less: [24], leaves: 24 }, 'the order took 24 green, so 24 are left', 'you had 36'), /^what is left is 12, not 24 \(36 - 24 = 12\); what was taken stays as it is$/);
  assert.equal(fc.judge({ from: 50, less: [18, 20], leaves: 12 }, 'You had 50, sold 18 and 20, so 12 are left.', ''), null);
  assert.match(fc.judge({ from: 14, less: [14], leaves: 2 }, 'all 14 cream went, so 2 are left', ''), /what is left is 0, not 2 \(14 - 14 = 0\)/);
  assert.equal(fc.worthChecking('You had 36 green, the order took 24, so you are left with 24.'), true);
  const said = 'The order took 24 green and all 14 cream, so you are left with 24 green and 2 cream.';
  const answer = `You had 36 green and 14 cream ready to ship. ${said}`;
  let asked = null;
  replies = [JSON.stringify({ claims: [{ sentence: said, from: 36, less: [24], leaves: 24 }, { sentence: said, from: 14, less: [14], leaves: 2 }] })];
  const tm = require('../lib/task-model');
  const was = tm.modelCall;
  tm.modelCall = async (client, req) => { if (/Rewrite each sentence/.test(req.system)) asked = JSON.parse(req.messages[0].content); return was(client, req); };
  replies.push(JSON.stringify({ fixes: [{ wrong: said, right: 'The order took 24 green and all 14 cream, so you are left with 12 green and no cream.' }] }));
  const out = await fc.correct({ userId: 'u', answer, evidence: 'Did the order use up the bags?' });
  tm.modelCall = was;
  assert.equal(asked.length, 1, 'one sentence, one fix');
  assert.match(asked[0].why, /what is left is 12, not 24 \(36 - 24 = 12\); what was taken stays as it is; and what is left is 0, not 2 \(14 - 14 = 0\)/);
  assert.equal(out, 'You had 36 green and 14 cream ready to ship. The order took 24 green and all 14 cream, so you are left with 12 green and no cream.');
});
