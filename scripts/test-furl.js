// A section that opens and closes keeps its heading where it was pressed
// (webapp/public/furl.js), even near the bottom of the page.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path"), vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// A page 700 tall on screen: what is above the heading, the heading, its part and what is below.
function page({ above, part, below, calm = true }) {
  const at = { scroll: 0, room: 0 }, heard = {};
  const doc = { clientHeight: 700, get scrollHeight() { return Math.max(700, above + 100 + (body.hidden ? 0 : part) + below + at.room); }, get scrollTop() { return at.scroll; },
    scrollTo({ top }) { at.scroll = Math.max(0, Math.min(top, doc.scrollHeight - 700)); } };
  const clamp = () => doc.scrollTo({ top: at.scroll });
  const room = { get offsetHeight() { return at.room; }, set className(_) {}, setAttribute() {}, style: { set height(v) { at.room = parseFloat(v); clamp(); } }, parentElement: null };
  let made = false;
  const tab = { querySelector: () => (made ? room : null), append: () => { made = true; } }, attrs = {}, names = new Set();
  const handle = { isConnected: true, parentElement: null, closest: () => tab, getClientRects: () => [1], getBoundingClientRect: () => ({ top: above - at.scroll }), setAttribute: (k, v) => { attrs[k] = v; },
    classList: { add: (c) => names.add(c), toggle: (c, on) => (on ? names.add(c) : names.delete(c)) } };
  let shut = true;
  const body = { get hidden() { return shut; }, set hidden(v) { shut = v; clamp(); } };
  const document = { scrollingElement: doc, body: tab, documentElement: { style: { setProperty() {} } }, querySelector: () => null, querySelectorAll: () => (made ? [room] : []), createElement: () => room, addEventListener() {} };
  const window = {};
  vm.runInNewContext(read("webapp/public/furl.js"), { window, document, matchMedia: () => ({ matches: calm }), getComputedStyle: () => ({ marginBottom: "0px" }), addEventListener: (k, f) => { heard[k] = f; }, removeEventListener() {}, performance, requestAnimationFrame() {}, WeakMap });
  return { furl: window.furl, handle, body, doc, at, attrs, names, scroll: (y) => { doc.scrollTo({ top: y }); heard.scroll(); }, top: () => above - at.scroll };
}

test("closing a long section near the bottom leaves its heading where it was, and the room goes as they scroll up", () => {
  const p = page({ above: 1300, part: 1100, below: 200 });
  p.furl(p.handle, p.body, true);
  assert.deepEqual([p.body.hidden, p.attrs["aria-expanded"], p.names.has("furl-open")], [false, "true", true]);
  p.scroll(1180);
  assert.equal(p.top(), 120);
  p.furl(p.handle, p.body, false);
  assert.deepEqual([p.body.hidden, p.top(), p.names.has("furl-open")], [true, 120, false], "not dropped down the screen");
  assert.ok(p.at.room > 0);
  p.scroll(1100);
  assert.equal(p.doc.scrollTop, 1100, "scrolling up is theirs");
  p.scroll(300);
  assert.equal(p.at.room, 0, "no gap is left behind");
});

test("where the page is long enough nothing is added, and opening moves nothing", () => {
  const p = page({ above: 300, part: 400, below: 2000 });
  p.scroll(200);
  p.furl(p.handle, p.body, true); assert.equal(p.top(), 100);
  p.furl(p.handle, p.body, false); assert.deepEqual([p.top(), p.at.room], [100, 0]);
});

test("everything on the dashboard that opens in place goes through it", () => {
  const html = read("webapp/views/dashboard.html");
  assert.ok(html.includes('<script src="/furl.js"></script>'));
  for (const name of ["toggleFurl", "toggleSpendRules", "toggleFold", "toggleUsagePrices"]) {
    const from = html.indexOf("function " + name + "(");
    assert.match(html.slice(from, html.indexOf("\n    }", from)), /\n\s+furl\(/, name);
  }
  assert.match(html, /function toggleMcpUnfurl[\s\S]{0,500}furl\.still\(el/);
  assert.match(html, /function toggleArchivedPages[\s\S]{0,200}furl\.hold\(/);
});
