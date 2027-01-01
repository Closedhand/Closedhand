// The web chat's box: a file dragged anywhere over the chat shows, calmly,
// that the box takes it: a frosted panel with a fine accent edge, a still
// glow, a page drifting gently down and "Drop to attach". A dashed rectangle
// round the box and the thread came first, then the running lights of
// "Connect anything", which read as busy and cheap. Dropped, one soft ring
// goes out and settles. And the thread meets the box through a short eased fade that softens
// under a growing blur, where a long straight fade laid a milky band over
// pictures. Under the header it fades the same way over a shorter stretch,
// where a hard line cut messages off.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const page = fs.readFileSync(path.join(__dirname, '..', 'webapp/views/index.html'), 'utf8');

test('a file dragged over the chat shows the box takes it, calmly, and dropping sends one ring out', () => {
  assert.doesNotMatch(page, /edge-run|edge-glow/, 'no running lights on the box');
  assert.match(page, /body\.file-over \.input-box::after \{\n\s*content: 'Drop to attach';/);
  assert.match(page, /body\.file-over \.docked-input \.input-box-wrap \{\n\s*border-color: rgba\(var\(--accent-rgb\),0\.7\);/, 'a fine accent edge: the box\'s own border, lit, never a second line inside it');
  assert.match(page, /animation: drop-say 0\.3s ease both, drop-drift 2\.4s ease-in-out 0\.3s infinite;/, 'one motion: the page drifting');
  assert.match(page, /\.input-box-wrap\.landed \{ animation: box-landed/);
  assert.match(page, /prefers-reduced-motion: reduce\) \{ \.input-box-wrap\.landed, body\.file-over \.input-box::after, body\.file-over \.input-box::before \{ animation: none; \} \}/);
  assert.doesNotMatch(page, /\.chat-messages\.drag-over|\.docked-input\.drag-over|border: 2px dashed/, 'no rectangles');
  // Only files light it, and moving between the places that take one keeps it lit.
  assert.match(page, /if \(!hasFiles\(e\)\) return;\n\s+if \(counter\+\+ === 0\) fileOver\(true\);/);
  assert.match(page, /document\.body\.classList\.toggle\('file-over', filesOver > 0\);/);
  assert.match(page, /if \(e\.dataTransfer\.files\.length > 0\) \{ landed\(\); handleFiles\(e\.dataTransfer\.files\); \}/);
});

test('the thread meets the box through a short eased fade under a growing blur, with no cream band', () => {
  assert.match(page, /mask-image: linear-gradient\(to bottom, transparent 0, [^;]*#000 2\.25rem, #000 calc\(100% - 3rem\), rgba\(0,0,0,\.93\)/);
  assert.match(page, /body\.chat-active \.docked-input::before \{\n\s+content: ''; position: absolute;[^}]*backdrop-filter: blur\(0\.625rem\);/);
  assert.doesNotMatch(page, /background: linear-gradient\(transparent, rgba\(var\(--raised-rgb\),0\.95\)\);/, 'the cream band on phones is gone too');
});
