// Every field the dashboard password is typed in can show it, the same way:
// node --test scripts/test-show-password.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm'), fs = require('node:fs'), path = require('node:path');
const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('setup, the sign-in page and the Wallet share one eye', () => {
  for (const [view, fields] of [['setup', ['pw-input']], ['login', ['pw', 'new-pw']], ['dashboard', ['wallet-confirm-pw']]]) {
    const html = read(`webapp/views/${view}.html`);
    assert.match(html, /<script src="\/show-password\.js"><\/script>/, view);
    for (const id of fields) assert.match(html, new RegExp(`<input[^>]*id="${id}"[^>]*data-show-password>`), `${view} ${id}`);
  }
});

test('the password shows until pressed again, and is always sent as a password', () => {
  const made = [], node = () => { const on = {}; const n = { on, attrs: {}, classes: new Set(), appendChild() {}, setAttribute(k, v) { n.attrs[k] = v; }, addEventListener(k, f) { on[k] = f; },
    classList: { toggle: (c, y) => (y ? n.classes.add(c) : n.classes.delete(c)) } }; return n; };
  const input = Object.assign(node(), { type: 'password', form: node(), selectionStart: 3, selectionEnd: 3, setSelectionRange(a, b) { input.at = [a, b]; }, parentNode: { insertBefore() {} } });
  vm.runInNewContext(read('webapp/public/show-password.js'), { document: { activeElement: input, querySelectorAll: () => [input], createElement: () => { const n = node(); made.push(n); return n; } } });
  const eye = made[1];
  assert.deepEqual([input.type, eye.type, eye.attrs['aria-label']], ['password', 'button', 'Show password']);
  eye.on.click();
  assert.deepEqual([input.type, eye.attrs['aria-label'], input.at], ['text', 'Hide password', [3, 3]], 'the cursor stays where it was');
  eye.on.click(); assert.equal(input.type, 'password');
  eye.on.click(); input.form.on.submit(); assert.equal(input.type, 'password');
});
