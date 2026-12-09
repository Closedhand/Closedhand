// The Mac's calendar is saved in place on each sync, as Google's and
// Outlook's are, so an event is new to Closedhand once. Cleared and inserted
// afresh each pass, every event was new every few minutes: facts-follow and
// Pulse, which read what came in since their last look, read some 400
// calendar entries as news each time (2026-12-01).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const sync = fs.readFileSync(path.join(__dirname, "..", "lib", "services", "data-sync.js"), "utf8");
const body = sync.slice(sync.indexOf("async function syncBridgeWindow("), sync.indexOf("\n}\n", sync.indexOf("async function syncBridgeWindow(")));

test("a Mac calendar sync updates events in place and takes out only those gone", () => {
  assert.match(body, /await upsertCacheItems\(userId, "mac_calendar", "event", dedupedItems\);\n\s+await reconcileDeletedEvents\(userId, "mac_calendar", dedupedItems, new Date\(from\), new Date\(to\), null\);/);
  assert.doesNotMatch(body, /\.delete\(\)/, "never the whole stretch cleared");
  assert.doesNotMatch(body, /\.insert\(/, "never every event inserted afresh");
  // A repeating event that comes back twice under one id is one row: a
  // batch that held both would be refused whole.
  const seen = new Set();
  const items = [{ external_id: "e1" }, { external_id: "e2" }, { external_id: "e1" }, { external_id: "" }];
  const kept = items.filter((item) => item.external_id && !seen.has(item.external_id) && seen.add(item.external_id));
  assert.deepEqual(kept.map((i) => i.external_id), ["e1", "e2"]);
  assert.ok(body.includes("const dedupedItems = items.filter((item) => item.external_id && !seen.has(item.external_id) && seen.add(item.external_id));"));
  // The upsert keeps a row's first arrival: it names the row's own columns only.
  const upsert = sync.slice(sync.indexOf("async function upsertCacheItems("), sync.indexOf("async function staleShape("));
  assert.doesNotMatch(upsert, /created_at/);
  assert.match(upsert, /\.upsert\(batch, \{ onConflict: "user_id,source,external_id" \}\)/);
});
