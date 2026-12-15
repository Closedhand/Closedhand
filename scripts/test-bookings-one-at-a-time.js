// One person's bookings scans run one after another. Each starts from what is
// already stored, so two at once (setup's first look and new mail noticed
// moments later) each missed the other's row and the same appointment was
// kept twice (2026-12-06).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const root = path.join(__dirname, "..");
const stub = (rel, exports) => { const id = require.resolve(path.join(root, rel)); require.cache[id] = { id, filename: id, loaded: true, exports }; };

const log = [];
// Reading the stored bookings takes a moment, as the database does; any other
// query answers at once with nothing.
stub("lib/db.js", { supabase: { from: (table) => {
  const q = new Proxy({}, { get: (_, op) => op !== "then" ? () => q
    : (resolve) => {
      if (table !== "bookings") return resolve({ data: [], error: null });
      log.push("read");
      setTimeout(() => { log.push("read done"); resolve({ data: [], error: null }); }, 30);
    } });
  return q;
} } });
// No LLM yet, so each scan ends once it has read what is stored.
stub("lib/llm.js", { hasInternalLlm: () => false, getInternalClient: () => { throw new Error("none"); } });
const { scanBookings } = require(path.join(root, "lib/bookings.js"));

test("two scans asked for at once run one after the other", async () => {
  const results = await Promise.all([scanBookings("u"), scanBookings("u")]);
  assert.deepEqual(results, [{ scanned: 0, found: 0, new: 0 }, { scanned: 0, found: 0, new: 0 }]);
  assert.deepEqual(log, ["read", "read done", "read", "read done"], "the second read what the first left");
});

test("a scan that fails does not stop the next one", async () => {
  log.length = 0;
  const first = scanBookings("u", { emails: "not a list" });
  const second = scanBookings("u");
  await Promise.allSettled([first]);
  assert.deepEqual(await second, { scanned: 0, found: 0, new: 0 });
});

test("different people's scans don't wait for each other", async () => {
  log.length = 0;
  await Promise.all([scanBookings("u"), scanBookings("v")]);
  assert.deepEqual(log, ["read", "read", "read done", "read done"]);
});
