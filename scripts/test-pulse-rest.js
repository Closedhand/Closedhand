// What a held-back Pulse message was about rests for half a day, so it is
// not drafted and checked again every hour: overnight the same waiting
// message was noticed, written and held back by the check once an hour, ten
// times, nothing sent (2026-12-01). Something new on it is a new item.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

// Just the rest, from the source: lib/pulse.js needs packages Checks does
// not install for these tests.
function loadRest() {
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "pulse.js"), "utf8");
  const part = src.slice(src.indexOf("const REST_MS = "), src.indexOf("\n}\n", src.indexOf("function resting(")) + 3);
  return new Function(part + "\nreturn { _rest: rest, _resting: resting, REST_MS };")();
}

test("a held-back message's items rest for 12 hours; new items do not", () => {
  const pulse = loadRest();
  const t0 = Date.parse("2026-12-01T03:00:00Z");
  const waiting = { source: "whatsapp", external_id: "wa-fixture-1" }, later = { source: "whatsapp", external_id: "wa-fixture-2" };
  pulse._rest("u-rest", [waiting, null, { source: "gmail" }], t0);
  assert.equal(pulse._resting("u-rest", waiting, t0 + 3600000), true, "the next hour's check leaves it out");
  assert.equal(pulse._resting("u-rest", later, t0 + 3600000), false, "a new message in that chat comes up at once");
  assert.equal(pulse._resting("u-rest", waiting, t0 + pulse.REST_MS + 1), false, "back after half a day");
  assert.equal(pulse._resting("u-other", waiting, t0 + 60000), false, "one person's rest is theirs alone");
  const src = fs.readFileSync(path.join(__dirname, "..", "lib", "pulse.js"), "utf8");
  assert.match(src, /const waitingRows = waitingAll\.filter\(\(r\) => !facts\.groupNote\(r, quiet\) && !resting\(userId, r\)\)\.slice\(0, 20\);/);
  assert.match(src, /&& !resting\(userId, r\)\);\n/, "what is coming up rests too");
  assert.equal((src.match(/if \(!sent && heldRows\.length\) rest\(userId, heldRows\);/g) || []).length, 2, "after either way of writing, only when nothing was sent");
  assert.match(src, /heldRows\.push\(\.\.\.verdict\.flagged\.flatMap\(citedNumbers\)/, "what the held-back message was about");
});
