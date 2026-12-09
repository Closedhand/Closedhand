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

// A Pulse about an invoice landed while the person was signing in for a task,
// in the same chat (2026-12-09): while a task of theirs runs or waits on them,
// or a question waits for their answer, Pulse waits for its next look.
test("Pulse waits while a task of theirs is in hand or a question waits on them", async () => {
  // From the source, as above: lib/pulse.js needs packages Checks does not install.
  const src0 = fs.readFileSync(path.join(__dirname, "..", "lib", "pulse.js"), "utf8");
  const part = src0.slice(src0.indexOf("async function busyWithThem("), src0.indexOf("\n}\n", src0.indexOf("async function busyWithThem(")) + 3);
  const ctx = { pendingConfirmations: {} };
  const busy = new Function("require", part + "\nreturn busyWithThem;")((m) => (m === "./context" ? ctx : { supabase: null }));
  const db = (rows) => {
    const q = { asked: [], select: () => q, eq: (k, v) => (q.asked.push([k, v]), q), in: (k, v) => (q.asked.push([k, v]), q), gt: () => q, limit: () => Promise.resolve({ data: rows, error: null }) };
    return { from: (t) => (q.asked.push(["from", t]), q), q };
  };
  const none = db([]);
  assert.equal(await busy("u-pulse", none), false);
  assert.deepEqual(none.q.asked.find((a) => a[0] === "status"), ["status", ["running", "pending", "awaiting_confirmation"]]);
  assert.equal(await busy("u-pulse", db([{ id: "t1" }])), true, "a task running or waiting on them");
  ctx.pendingConfirmations["u-pulse"] = { kind: "sign_in" };
  try { assert.equal(await busy("u-pulse", db([])), true, "a question waiting for their answer"); }
  finally { delete ctx.pendingConfirmations["u-pulse"]; }
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib", "pulse.js"), "utf8");
  assert.ok(src.indexOf("if (await busyWithThem(userId))") > src.indexOf("quietNow(store)") && src.indexOf("if (await busyWithThem(userId))") < src.indexOf("getProactiveTargets(userId"), "checked before anything is looked at or sent");
});
