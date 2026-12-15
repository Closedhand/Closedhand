// Every animation the app and closedhand.com name has its keyframes. The
// dashboard's Fix button turned its ring with "animation: spin", and no
// @keyframes spin existed anywhere, so the ring sat still for as long as the
// fix took and read as stuck. CSS says nothing when a name is missing.
// Run: node --test scripts/test-animations-defined.js
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const KEEP = /\.(css|html|js)$/;
function files(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...files(p));
    else if (KEEP.test(e.name) && !/\.min\.js$/.test(e.name)) out.push(p);
  }
  return out;
}

// The names an animation shorthand or animation-name gives, as written in CSS
// and in inline styles built in scripts.
const WORDS = new Set(["none", "inherit", "initial", "unset", "revert", "infinite", "linear", "ease", "ease-in", "ease-out", "ease-in-out",
  "step-start", "step-end", "forwards", "backwards", "both", "normal", "reverse", "alternate", "alternate-reverse", "running", "paused"]);
function namesIn(text) {
  const out = [];
  for (const m of text.matchAll(/animation(?:-name)?\s*:\s*([^;"'`}\n]+)/g)) {
    for (const part of m[1].split(",")) {
      const name = part.trim().split(/\s+/).find((w) => /^[A-Za-z_-][\w-]*$/.test(w) && !WORDS.has(w) && !/^(cubic-bezier|steps)/.test(w) && !/^var\(/.test(w));
      if (name) out.push(name);
    }
  }
  return out;
}

for (const area of ["webapp", "closedhand-com"]) {
  test(`${area}: every animation named has its @keyframes`, () => {
    const all = files(path.join(ROOT, area)).map((f) => [path.relative(ROOT, f), fs.readFileSync(f, "utf8")]);
    const defined = new Set(all.flatMap(([, t]) => [...t.matchAll(/@keyframes\s+([\w-]+)/g)].map((m) => m[1])));
    const missing = all.flatMap(([f, t]) => namesIn(t).filter((n) => !defined.has(n)).map((n) => `${f}: ${n}`));
    assert.deepEqual([...new Set(missing)], []);
  });
}

test("a name with no keyframes is caught", () => {
  assert.deepEqual(namesIn('<span style="display:inline-block;animation:spin 0.8s linear infinite"></span>'), ["spin"]);
  assert.deepEqual(namesIn(".a { animation: 0.7s busy-turn linear infinite; }"), ["busy-turn"]);
  assert.deepEqual(namesIn(".a { animation: none; }"), []);
});
