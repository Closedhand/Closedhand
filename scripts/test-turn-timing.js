// Every reply logs where its time went, so a slow one explains itself.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { start } = require('../lib/turn-timing');

test('the line groups repeated steps and puts the biggest first', async () => {
  const t = start();
  t.add('model', 1600); t.add('recall', 4800); t.add('model', 900); t.add('tool search_cache', 120);
  assert.equal(await t.time('load skills', Promise.resolve(7)), 7);
  const line = t.line();
  assert.match(line, /^\[Turn\] \d+\.\ds: recall 4\.8s, model 2x 2\.5s \(1\.6 0\.9\), tool search_cache 0\.1s$/, "a step that took no time is left out");
  assert.match(start().line('(asking to confirm)'), /^\[Turn\] 0\.0s \(asking to confirm\): no timed steps$/);
});

test('the line counts from when the message came in and names what no step accounts for', () => {
  const t = start(Date.now() - 5000);
  t.add('arrival', 500); t.add('model', 1500);
  assert.match(t.line(), /^\[Turn\] 5\.0s: other 3\.0s, model 1\.5s, arrival 0\.5s$/);
  const engine = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
  // From when they sent it in a chat app, or it reached the queue; then the
  // queue, the steps before the turn, each load, the instructions, setting out.
  assert.match(engine, /const timing = require\("\.\/turn-timing"\)\.start\(sentAt \|\| opts\.queuedAt \|\| Date\.now\(\)\);/);
  for (const label of ['"arrival"', '"queue"', '"before"', '"instructions: standing"', '"instructions: this turn"', '"setting out"']) assert.ok(engine.includes('timing.add(' + label), label);
  for (const label of ['"instructions: chats since"', '"instructions: tasks"', '"instructions: people"', '"instructions: made"', '"instructions: elsewhere"']) assert.ok(engine.includes('timing.time(' + label), label);
  for (const label of ['"load mcp tools"', '"load connections"', '"load skills"', '"load offers"', '"load projects"']) assert.ok(engine.includes('timing.time(' + label), label);
  assert.match(engine, /console\.log\(timing\.line\("\(handed over\)"\)\);\n\s*return handover;/);
  assert.match(engine, /queuedAt, runAt: Date\.now\(\)/);
});

test('the reply loop times recall, model calls, tools and checks, and queues log their wait', () => {
  const engine = fs.readFileSync(path.join(__dirname, '..', 'lib', 'engine.js'), 'utf8');
  for (const label of ['"recall"', '"model"', '"tool " + block.name', '"check: asked for"', '"check: figures"', '"condense"']) assert.ok(engine.includes('timing.time(' + label), label);
  assert.match(engine, /saveStore\(\);\n\s*timing\.add\("setting out", Date\.now\(\) - settingOutAt - cardMs\);\n\s*console\.log\(timing\.line\(\)\);/, "the draft card is named apart, not counted twice");
  // Which project a message belongs to is named apart from the rest of what
  // comes before the reply, so a slow judge of it shows as itself.
  assert.match(engine, /timing\.add\("which project", routing\);\n\s*timing\.add\("before", Date\.now\(\) - opts\.runAt - routing\);/);
  assert.match(engine, /turnOpts\.routing = Date\.now\(\) - routedFrom;/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'context.js'), 'utf8'), /\[Queue\] waited/);
});
