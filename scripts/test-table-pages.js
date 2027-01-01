// A table Closedhand keeps is a page like everything else it makes: one page
// per table, always showing the table as it is now and downloading as Excel,
// never a new page per change. It never archives, and deleting it deletes the
// table. Tables are no longer a section of their own. Data invented.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const pages = require("../lib/table-pages");

test("the table as a page: its rows as they are now, one page however often it changes", async () => {
  const ds = { id: "d1", name: "Tennis kit orders", description: "Orders for the Kestrel club, newest last.", columns: [{ name: "Item" }, { name: "Qty" }, { name: "Note" }] };
  const rows = [{ data: { Item: "Racquet", Qty: 2, Note: "Grip | size 2" } }, { data: { Item: "Balls", Qty: 12, Note: "one\nline" } }];
  assert.equal(pages.tableMarkdown(ds, rows), [
    "Orders for the Kestrel club, newest last.", "",
    "| Item | Qty | Note |", "| --- | --- | --- |",
    "| Racquet | 2 | Grip / size 2 |", "| Balls | 12 | one line |",
  ].join("\n"), "a bar or a line break in a cell never breaks the table");
  assert.match(pages.tableMarkdown({ ...ds, description: "" }, []), /\| Item \| Qty \| Note \|\n\| --- \| --- \| --- \|\n\nNo rows yet\./);

  const reports = [];
  const db = { from: (table) => {
    const f = {}; let op = "select", set = null;
    const q = {
      select() { return q; }, eq(k, v) { f[k] = v; return q; }, order() { return q; }, limit() { return q; },
      update(v) { op = "update"; set = v; return q; }, insert(v) { op = "insert"; set = v; return q; },
      single() { return q.then((r) => ({ ...r, data: Array.isArray(r.data) ? r.data[0] : r.data })); },
      then(ok, bad) {
        let out;
        if (table === "datasets") out = { data: [ds] };
        else if (table === "dataset_rows") out = { data: rows };
        else if (op === "insert") { const made = { id: "p" + (reports.length + 1), ...set }; reports.push(made); out = { data: made }; }
        else if (op === "update") { Object.assign(reports.find((r) => r.id === f.id), set); out = { error: null }; }
        else out = { data: reports.filter((r) => r.dataset_id === f.dataset_id) };
        return Promise.resolve(out).then(ok, bad);
      },
    };
    return q;
  } };
  assert.equal(await pages.syncTablePage(db, "u1", "d1"), "p1");
  rows.push({ data: { Item: "Bag", Qty: 1 } });
  assert.equal(await pages.syncTablePage(db, "u1", "d1"), "p1", "the same page, brought up to date");
  assert.equal(reports.length, 1);
  assert.match(reports[0].content, /\| Bag \| 1 \|  \|$/);
  assert.equal(reports[0].title, "Tennis kit orders");
});

test("a new conversation is told which tables are kept, never their rows", async () => {
  const { tablesBlock, tablesKept } = pages;
  assert.equal(tablesBlock([]), "");
  assert.equal(tablesBlock(undefined), "");
  const block = tablesBlock([{ name: "Plants", description: "When each was watered", columns: [{ name: "Plant" }, { name: "Every" }] }, { name: "Books", columns: [] }]);
  assert.match(block, /- "Books"\n- "Plants": When each was watered \(columns: Plant, Every\)$/, "by name, so a changed row never reorders them");
  assert.match(tablesBlock(Array.from({ length: 31 }, (_, i) => ({ name: "T" + i }))), /and more: dataset_list$/);
  await assert.rejects(tablesKept({ from: () => { const q = { select: () => q, eq: () => q, order: () => q, limit: async () => ({ error: { message: "down" } }) }; return q; } }, "u"), /down/);
  assert.match(read("user-store.js"), /store\.tables = await require\("\.\/lib\/table-pages"\)\.tablesKept\(supabase, userId\)/);
  assert.match(read("lib/engine.js"), /tablesBlock\(ctx\.activeUserStore\?\.tables\)/);
  assert.match(read("lib/agents.js"), /tablesBlock\(userStore\?\.tables\)/, "background tasks too");
});

test("a table's totals are worked out here, over every matching row", () => {
  const { answerQuery } = pages;
  const columns = [{ name: "Client", type: "text" }, { name: "Hours", type: "number" }, { name: "Amount", type: "number" }];
  const rows = Array.from({ length: 60 }, (_, i) => ({ id: "r" + i, data: { Client: i % 2 ? "Kestrel" : "Sample Loaf", Hours: 0.1, Amount: i % 2 ? "£1,000.50" : 10 } }));
  const all = answerQuery(columns, rows, { group_by: "client" });
  assert.equal(all.rows.length, 50);
  assert.equal(all.total, 60, "every row counted, not only those shown");
  assert.match(all.note, /Only 50 of 60/);
  assert.deepEqual(all.sums, { Hours: 6, Amount: 30315 });
  assert.deepEqual(all.groups, [{ Client: "Sample Loaf", rows: 30, sums: { Hours: 3, Amount: 300 } }, { Client: "Kestrel", rows: 30, sums: { Hours: 3, Amount: 30015 } }]);
  assert.equal(answerQuery(columns, rows, { filter: { client: "Kestrel" } }).total, 30, "a column by its name in any case");
  assert.equal(answerQuery(columns, rows, { filter: { id: "r3" } }).total, 1);
  assert.match(answerQuery(columns, rows, { filter: { customer: "Kestrel" } }).error, /No column "customer"\. The columns are: Client, Hours, Amount/);
  const { matchRows } = pages;
  assert.deepEqual(matchRows(columns, rows, { id: "r3" }).rows.map((r) => r.id), ["r3"], "a row to change or delete, by the id dataset_query gave");
  assert.equal(matchRows(columns, rows, { client: "Kestrel" }).rows.length, 30);
  assert.match(matchRows(columns, rows, { customer: "x" }).error, /No column "customer"/, "never every row, never silence");
  assert.equal(matchRows([{ name: "id" }], [{ id: "row", data: { id: "A7" } }], { id: "A7" }).rows.length, 1, "a table with an id column of its own");
  assert.equal((read("lib/tools/handlers.js").match(/matchRows\(ds\.columns, all \|\| \[\], toolInput\.filter\)/g) || []).length, 2, "changing and deleting pick rows as reading does");
  const mixed = [{ id: "a", data: { Hours: 10 } }, { id: "b", data: { Hours: 9 } }, { id: "c", data: {} }];
  assert.deepEqual(answerQuery(columns, mixed, { order_by: "Hours" }).rows.map((r) => r.id), ["b", "a", "c"], "numbers in number order, blanks last");
  assert.deepEqual(answerQuery(columns, mixed, { order_by: "Hours", order_dir: "desc" }).rows.map((r) => r.id), ["a", "b", "c"]);
});

test("every change to a table updates its page, and the page lives with the table", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.equal((handlers.match(/await require\("\.\.\/table-pages"\)\.pageOf\(supabase, userId, (data|ds)\.id, toolInput\._platform \|\| ctx\.activePlatform\)/g) || []).length, 4, "made, added to, changed, rows deleted");
  assert.match(read("lib/tools/definitions.js"), /Each table is one page under Pages that always shows it as it is now and downloads as Excel; the result gives its link to share\. Add to the same table rather than making a new one\./);
  assert.match(read("migrations/074_table_pages.sql"), /ALTER TABLE reports ADD COLUMN IF NOT EXISTS dataset_id uuid REFERENCES datasets\(id\) ON DELETE CASCADE;/);
  assert.match(read("lib/page-expiry.js"), /\.eq\("copy_of_answer", true\)\.lt\("last_opened_at", before\)/, "only a copy of a chat answer is, never a table");
  const server = read("webapp/server.js");
  assert.match(server, /supabase\.from\("reports"\)\.select\(cols\)\.eq\("user_id", userId\)\.not\("dataset_id", "is", null\)\.order\("updated_at", \{ ascending: false \}\)/, "on the list, most recently changed first");
  assert.match(server, /page\.dataset_id\n\s*\? await supabase\.from\("datasets"\)\.delete\(\)/, "deleting the page deletes the table");
  assert.doesNotMatch(server, /app\.get\("\/api\/datasets/);
  const dash = read("webapp/views/dashboard.html");
  assert.match(dash, /var changed = !!p\.updated_at && p\.updated_at !== p\.created_at;/, "any page that changed says Updated, a table or a revised page");
  assert.match(dash, /escapeHtml\(\(changed \? 'Updated ' : 'Made '\) \+ made\)/);
  const pageHtml = require("../webapp/report-page").pageHtml;
  assert.match(pageHtml({ id: "t1", title: "Packing list", content: "| a |\n|---|\n| b |", dataset_id: "d1", created_at: "2026-11-01T09:00:00Z" }), /<span>Delete this table for good\?<\/span>/, "a table's page says the table goes");
  assert.match(pageHtml({ id: "p1", title: "Notes", content: "Hi", created_at: "2026-11-01T09:00:00Z" }), /<span>Delete this page for good\? Only the page goes, and anything said about it in your chats stays\.<\/span>/);
  const page = require("../webapp/report-page");
  assert.match(page.deletedHtml({ title: "Tennis kit orders", dataset_id: "d1" }), /The table "Tennis kit orders" is gone\./);
  assert.ok(page.hasTables(pages.tableMarkdown({ columns: [{ name: "Item" }] }, [{ data: { Item: "Bag" } }])), "so it downloads as Excel");
});
