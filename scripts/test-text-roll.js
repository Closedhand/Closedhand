// Setup's counts roll to their value (webapp/public/text-motion.js roll), read
// in a real DOM (linkedom, installed for this test in CI's Page reader step).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

function motion(document) {
  const ctx = { setTimeout, clearTimeout, Promise, Intl, Math, Number, String, performance: { now: () => Date.now() },
    matchMedia: () => ({ matches: false }), document,
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 1), cancelAnimationFrame: clearTimeout };
  ctx.window = ctx;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'webapp/public/text-motion.js'), 'utf8'), ctx);
  return ctx.TextMotion;
}
const format = (n) => new Intl.NumberFormat().format(n);

// Counted through every value in between, the number changed width each
// frame and the whole line around it shook (2026-12-08). Each digit now rolls
// on a wheel of its own one character wide, so only the digits move.
test('a number rolls each digit up to its value, its width set by its digits alone', () => {
  const { parseHTML } = require('linkedom');
  const { document } = parseHTML('<p>I have learned from <b id="n">0</b> emails.</p>');
  const M = motion(document), el = document.getElementById('n');
  const shown = () => el._wheels.map((w) => w.digit ? Math.round(-parseFloat(w.node.firstChild.style.transform.match(/-?[\d.]+/)[0]) * 11 / 100) - 1 : w.node.textContent).join('');
  M.roll(el, 840);
  assert.equal(el.getAttribute('aria-label'), format(840));
  assert.equal(shown(), format(840));
  for (const w of el._wheels) if (w.digit) { assert.equal(w.node.style.width, '1ch'); assert.equal(w.node.style.height, '1lh'); assert.equal(w.node.style.overflow, 'hidden'); }
  const wheels = el._wheels.map((w) => w.node);
  M.roll(el, 912);
  assert.deepEqual(el._wheels.map((w) => w.node), wheels, 'the same wheels turn: nothing around them is rebuilt');
  assert.equal(shown(), '912');
  M.roll(el, 1284);
  assert.equal(shown(), format(1284));
  assert.equal(el._wheels.at(-1).node, wheels.at(-1), 'a new digit joins on the left');
  assert.equal(el.textContent.replace(/\s/g, '').length > 0, true);
  assert.equal(el.parentNode.textContent.startsWith('I have learned from '), true);
});
