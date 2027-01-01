// A page leaves the Pages list for Archived after a week and stays there until
// the person deletes it. Only one that copies a chat answer goes by itself,
// three months later. Archived pages say so where they are shown.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const expiry = require("../lib/page-expiry");

test("only copies of a chat answer, archived three months ago, are deleted", async () => {
  const DAY = 86400000, now = Date.UTC(2026, 9, 24);
  const seen = [];
  const db = { from: (table) => {
    const q = { delete() { seen.push(["table", table]); return q; }, lt(col, val) { seen.push([col, val]); return q; }, eq(col, val) { seen.push([col, val]); return q; }, select: async () => ({ data: [{ id: "p1" }, { id: "p2" }], error: null }) };
    return q;
  } };
  assert.equal(await expiry.deleteOldPages(db, now), 2);
  assert.deepEqual(seen, [["table", "reports"], ["copy_of_answer", true], ["last_opened_at", new Date(now - 97 * DAY).toISOString()]], "a week on the list after its last use, then three months in Archived; every other page is the person's to delete");
  assert.match(read("index.js"), /require\("\.\/lib\/page-expiry"\)\.start\(\);/);
  assert.match(read("webapp/views/dashboard.html"), /about: 'Pages move here after a week unopened and stay until you delete them\. Copies of a chat answer are deleted after three months\.'/);
  assert.match(read("migrations/111_page_copies.sql"), /ADD COLUMN IF NOT EXISTS copy_of_answer boolean NOT NULL DEFAULT false;\nUPDATE reports SET copy_of_answer = true WHERE reason = 'A chat answer with a table, laid out as one';/);
  assert.match(read("lib/chat-tables.js"), /const REASON = "A chat answer with a table, laid out as one";/, "the words the migration finds them by");
  assert.match(read("lib/tools/handlers.js"), /content: toolInput\.new_content, updated_at: [^\n]*, copy_of_answer: false \}/, "one changed since is no longer only a copy");
});
