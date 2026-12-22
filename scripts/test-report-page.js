// A page is its own record, made only when Closedhand judged one helps beyond
// the chat answer (save_report; the code still says report). It opens on its
// own, with the same content as a PDF, a Word document and its tables as a
// spreadsheet, it is listed under Pages on the dashboard whoever made it, and
// it can be deleted from the page or the list. Needs adm-zip, xlsx, mammoth and pdfkit on NODE_PATH (the
// checks workflow installs them for this test).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const page = require("../webapp/report-page");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const report = {
  id: "a1b2c3",
  title: "Lisbon hotels, 7 to 14 October",
  created_at: "2026-10-04T05:00:00Z",
  updated_at: "2026-10-04T05:00:00Z",
  content: [
    "**Three good ones** for 7 to 14 October.",
    "[[next]]",
    "## Private rooms",
    "| Hotel | Per night |",
    "|---|---:|",
    "| Harbour House | £14.00 |",
    "| <script>alert(1)</script> | £15.71 |",
    "",
    "- Free cancellation on all three",
    "- See [the listing](https://example.com/cubicity)",
  ].join("\n"),
};

test("the report reads as headings, paragraphs, lists and tables", () => {
  assert.deepEqual(page.blocks(report.content).map((b) => b.type), ["para", "heading", "table", "list"], "the follow-on break is just a paragraph break");
  assert.equal(page.hasTables(report.content), true);
  assert.equal(page.hasTables("Just text."), false);
});

test("the page shows the report safely, with downloads that say so and a delete that asks", () => {
  const html = page.pageHtml(report);
  assert.match(html, /<title>Lisbon hotels, 7 to 14 October<\/title>/);
  assert.match(html, /<h3>Private rooms<\/h3>/);
  assert.match(html, /<a href="https:\/\/example\.com\/cubicity" target="_blank" rel="noopener">the listing<\/a>/);
  assert.doesNotMatch(html, /<script>alert/, "nothing in a report becomes markup");
  assert.doesNotMatch(html, /\[\[next\]\]/);
  for (const [kind, label] of [["pdf", "PDF"], ["docx", "Word"], ["xlsx", "Excel"]]) {
    assert.match(html, new RegExp(`href="/api/pages/a1b2c3/${kind}" download aria-label="Download as ${label}" title="Download as ${label}"><svg[^>]*aria-hidden="true"`));
  }
  assert.doesNotMatch(page.pageHtml({ ...report, content: "No tables here." }), /xlsx/, "a spreadsheet only when there are tables");
  assert.match(html, /<div class="bar"><a class="back" href="\/dashboard#pages"><span aria-hidden="true">&larr;<\/span> All pages<\/a><div class="files">[\s\S]*?<a class="manage delete" href="#delete">Delete<\/a><\/div><\/div>/, "back to Pages, and Delete in the bar as on a project's page");
  assert.match(html, /<div class="confirm" id="delete"><span>[^<]*<\/span><form method="post" action="\/api\/pages\/a1b2c3\/delete"><button type="submit">Delete<\/button><\/form><a class="keep" href="#">Keep it<\/a><\/div>/, "asked first, just under the bar");
  assert.match(html, /\.confirm:not\(:target\) \{ display: none; \}/, "with no script");
  assert.match(html, /Delete this page for good\? Only the page goes, and anything said about it in your chats stays\./);
  assert.match(page.deletedHtml(report), /is gone, with its PDF, Word and Excel versions\. Anything said about it in your chats is still there\./);
});

test("the Word document opens and says what the page says", async () => {
  const mammoth = require("mammoth");
  const { value } = await mammoth.extractRawText({ buffer: page.docxBuffer(report) });
  assert.match(value, /Lisbon hotels, 7 to 14 October/);
  assert.match(value, /Three good ones for 7 to 14 October/);
  assert.match(value, /Harbour House/);
  assert.match(value, /the listing \(https:\/\/example\.com\/cubicity\)/);
  assert.doesNotMatch(value, /\[\[next\]\]|\*\*/);
});

test("a picture on the page is in the Word document, and a piece only the page can show says where it is", async () => {
  const mammoth = require("mammoth");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
  const withPicture = { title: "Flat hunt", content: "Ranked.\n\n![Rent by area](chart.png)\n\n![A walk round](tour.mp4)", created_at: new Date() };
  const { value } = await mammoth.convertToHtml({ buffer: page.docxBuffer(withPicture, { "chart.png": png }, "https://amber-fox-42.closedhand.com/page/p1") });
  assert.match(value, /<img src="data:image\/png;base64,/);
  assert.match(value, /Rent by area/);
  assert.match(value, /A walk round \(on the page: https:\/\/amber-fox-42\.closedhand\.com\/page\/p1\)/);
});

test("the spreadsheet holds each table on a sheet named after its heading", () => {
  const XLSX = require("xlsx");
  const book = XLSX.read(page.xlsxBuffer(report), { type: "buffer" });
  assert.deepEqual(book.SheetNames, ["Private rooms"]);
  const rows = XLSX.utils.sheet_to_json(book.Sheets["Private rooms"], { header: 1 });
  assert.deepEqual(rows[0], ["Hotel", "Per night"]);
  assert.equal(rows[1][0], "Harbour House");
});

test("a report is made by judgement, only when it helps beyond the chat answer", () => {
  const defs = read("lib/tools/definitions.js");
  const tool = defs.slice(defs.indexOf('name: "save_report"'), defs.indexOf('name: "agent_report_read"'));
  assert.match(tool, /core: true,/, "available in chat without a lookup");
  assert.match(tool, /Make one ONLY when it serves them better than a chat reply can: they asked for a document, report, PDF or spreadsheet; or the result is something to keep, share or come back to/);
  assert.match(tool, /An ordinary answer, however useful, is never a page/);
  assert.match(tool, /When you mention it, call it a page, never a report or a document\./);
  assert.match(tool, /The chat answer must still be complete on its own/);
  assert.match(read("lib/task-tools.js"), /"save_report"\]\);/, "background runs start with it");
  const { responsePresentation } = require("../lib/response-presentation");
  assert.match(responsePresentation("web"), /if it helps, write it with save_report, not as a copy of the chat reply, and end the chat answer with the link it returns\. When they want the file itself \(to forward or print\), send it with page_send_file; never make a PDF, Word or Excel file yourself\./);
  const delivery = read("lib/task-delivery.js");
  assert.doesNotMatch(delivery, /isReportWorthy|report\|write-\?up\|document/, "no length or keyword test decides it");
  assert.match(delivery, /from\("reports"\)\.select\("id"\)\.eq\(table === "automation_runs" \? "automation_run_id" : "task_id", row\.id\)/, "delivery links the page the run made, if it made one");
  assert.match(delivery, /new RegExp\(`\/page\/\$\{reportId\}`\)\.test\(String\(text\)\)/, "never linked twice");
});

test("save_report records the reason and the run, and answers with the link", () => {
  const handlers = read("lib/tools/handlers.js");
  const body = handlers.slice(handlers.indexOf('case "save_report": {'), handlers.indexOf('case "agent_report_read":'));
  assert.match(body, /if \(!title \|\| !String\(toolInput\.content \|\| \"\"\)\.trim\(\) \|\| !reason\) return \{ error:/);
  assert.match(body, /task_id: run\?\.kind === "agent" \? run\.taskId : null/);
  assert.match(body, /The link is added to your answer when it is delivered, so do not add it yourself/, "a background run leaves the link to delivery");
  assert.match(read("migrations/051_reports.sql"), /task_id uuid REFERENCES agent_tasks\(id\) ON DELETE CASCADE,\n\s*title text NOT NULL,\n\s*content text NOT NULL,\n\s*reason text NOT NULL,/);
});

test("the page and its files sit behind the login gate and are the report's own", () => {
  const server = read("webapp/server.js");
  const gate = server.indexOf("// --- The gate: everything registered below needs the session");
  for (const route of ['app.get("/page/:id"', 'app.post("/api/pages/:id/delete"', "app.get(`/api/pages/:id/${kind}`", 'app.get("/api/pages"']) {
    assert.ok(server.indexOf(route) > gate, `${route} registered after the gate`);
  }
  assert.match(server, /\.from\("reports"\)\n\s*\.select\("id, user_id, task_id, dataset_id, title, content, reason, created_at, updated_at"\)/);
  assert.doesNotMatch(server, /\/api\/agents\/:id\/\$\{kind\}/, "runs have no report files of their own");
  assert.doesNotMatch(server, /\/report\//, "a page is at /page/ and nowhere else");
  assert.match(read("lib/dashboard-links.js"), /const path = `\/page\/\$\{encodeURIComponent\(id\)\}`;/);
  assert.match(read("webapp/views/index.html"), /\\\/\(\?:dashboard\|page\)\\b/, "the web chat links it");
});

test("the dashboard offers a report only for a run that made one, and deleting says what goes", () => {
  const server = read("webapp/server.js");
  assert.match(server, /report_id: reportOf\.get\(task\.id\) \|\| null,/);
  const dashboard = read("webapp/views/dashboard.html");
  assert.match(dashboard, /var pdfHtml = \(!running && a\.report_id\)/);
  assert.match(dashboard, /window\.open\(\\'\/page\/' \+ a\.report_id/);
  assert.match(dashboard, /hasReport \? 'Delete this run for good\? Its page stays under Pages\.' : 'Delete this run for good\?'/);
  assert.doesNotMatch(dashboard, /title="Remove from list"/);
  assert.equal((server.match(/app\.delete\("\/api\/agents\/:id"/g) || []).length, 1, "one delete route");
});

test("older titles cut mid-word read as untitled and are cut at a word", () => {
  const src = read("webapp/run-pdf.js");
  const start = src.indexOf("function runTitle");
  const box = {};
  vm.runInNewContext(src.slice(start, src.indexOf("\n}\n", start) + 2) + "\nthis.f = runTitle;", box);
  assert.equal(box.f({ title: "Please could you find a few good language classes in Quarter 12 with t", goal: "Please could you find a few good language classes in Quarter 12 with trial days, for next week?" }),
    "Please could you find a few good language classes in Quarter 12 with trial days, for next…");
  assert.equal(box.f({ title: "Lisbon hotels, 7 to 14 October", goal: "whatever" }), "Lisbon hotels, 7 to 14 October", "a real name is kept");
});

// A tick beside Japanese came out as a crossed box in the PDF, read as its
// opposite, and English beside it sat higher (2026-12-21).
test("in a PDF every character is drawn by a face that has it, on one baseline", () => {
  const src = read("webapp/run-pdf.js");
  const has = { body: /[\x20-\x7e£☑✔✘★]/, bold: /[\x20-\x7e£☑✔✘★]/, mono: /[\x20-\x7e]/, cjk: /[\x20-\x7e★㎡぀-ヿ一-鿿]/ };
  const face = { body: [928, 1.16], bold: [928, 1.16], mono: [928, 1.16], cjk: [1160, 1.45] };
  const drawn = [];
  const doc = {
    font(f) { this._font = { ascender: face[f][0], font: { hasGlyphForCodePoint: (cp) => has[f].test(String.fromCodePoint(cp)) } }; this.f = f; return this; },
    fontSize(n) { this.n = n; return this; }, fillColor() { return this; }, lineWidth() { return this; }, strokeColor() { return this; },
    currentLineHeight() { return face[this.f][1] * this.n; },
    text(t, ...rest) { drawn.push({ t, f: this.f, high: face[this.f][1] * this.n, ...rest.at(-1) }); return this; },
  };
  const box = { F: { body: "body", bold: "bold", mono: "mono", cjk: "cjk" }, INK: "ink", doc };
  vm.runInNewContext(src.slice(src.indexOf("const CJK_RE"), src.indexOf("const MARGIN")) + "\nthis.cut = (t, o) => stretches(doc, t, { size: 10, ...o }); this.flow = flow;", box);
  const cut = (t, o) => Array.from(box.cut(t, o), (p) => [p.font, p.t]);
  assert.deepEqual(cut("☑ 無 (none)"), [["body", "☑"], ["cjk", " 無 (none)"]]);
  assert.deepEqual(cut("Plain words"), [["body", "Plain words"]]);
  assert.deepEqual(cut("Leeds \\* and \\[Inga\\]").map((p) => p[1]), ["Leeds * and [Inga]"], "an escaped mark is the mark alone");
  assert.match(src, /A divider, a line across as the web view draws it\./);
  assert.deepEqual(cut("25 ㎡"), [["body", "25 "], ["cjk", "㎡"]]);
  assert.deepEqual(cut("✅ yes, ❌ no"), [["body", "✔ yes, ✘ no"]], "a coloured tick is still a tick");
  assert.deepEqual(cut("📦 Move, by 🚐️ van"), [["body", "Move, by van"]], "an emoji neither has goes, with no gap");
  assert.equal(cut("🟢").map((p) => p[1]).join(""), "🟢", "never a cell left empty");
  box.flow(doc, box.cut("☑ 無", { bold: true }), 0, 0, { width: 100, lineGap: 3 });
  assert.equal(new Set(drawn.map((d) => d.baseline)).size, 1, "one baseline");
  assert.equal(new Set(drawn.map((d) => (d.high + d.lineGap).toFixed(3))).size, 1, "lines one distance apart");
  assert.deepEqual(drawn.map((d) => d.stroke), [false, true], "the Japanese face, which has no bold, is thickened");
});

test("a PDF table's columns never cut a word in half, and fill the page", () => {
  const src = read("webapp/run-pdf.js"), box = {};
  const at = src.indexOf("function columnWidths");
  vm.runInNewContext(src.slice(at, src.indexOf("\n}\n", at) + 2) + "\nthis.widths = columnWidths;", box);
  const total = (w) => Math.round(w.reduce((a, b) => a + b, 0));
  const w = Array.from(box.widths([52, 150, 280], [75, 60, 60], 482));
  assert.ok(w[0] >= 75, "the narrow one gets its longest word"); assert.equal(total(w), 482);
  assert.deepEqual(Array.from(box.widths([100, 300], [40, 40], 400)), [100, 300], "with room for all, as before");
  assert.equal(total(box.widths([1, 1], [300, 300], 400)), 400, "words wider than the page: shared out");
  assert.match(src, /const widths = columnWidths\(/);
});

test("dividers render, the title is not repeated, empty headers and unedited reports stay quiet", () => {
  const doc = { ...report, title: "Lisbon move, Friday 9 October", content: "# Lisbon move — Friday 9 October 2026\nEverything in one place.\n\n---\n\n| | |\n|---|---|\n| Flight | QZ417 |", created_at: new Date("2026-10-04T05:00:00.000Z"), updated_at: new Date("2026-10-04T05:00:00.004Z") };
  const html = page.pageHtml(doc);
  assert.equal((html.match(/Lisbon move/g) || []).length, 2, "the title tag and the page heading only, not the document's own repeat");
  assert.match(html, /<hr>/);
  assert.doesNotMatch(html, /<p>---<\/p>/);
  assert.doesNotMatch(html, /<thead>/, "a blank header row is left out");
  assert.doesNotMatch(html, /edited/, "created and saved a moment apart is not an edit");
  assert.match(page.pageHtml({ ...doc, updated_at: new Date("2026-10-05T09:00:00Z") }), /, edited 5 October 2026/);
});

test("every page is under Pages, a week on the list then Archived, whichever chat or agent made it", () => {
  const server = read("webapp/server.js");
  const list = server.slice(server.indexOf('app.get("/api/pages"'), server.indexOf("\napp.", server.indexOf('app.get("/api/pages"') + 1));
  assert.doesNotMatch(server, /app\.delete\("\/api\/pages\/:id"/, "a page deleted by its own Delete, or several at once from the list");
  const dash = read("webapp/views/dashboard.html");
  assert.match(dash, /'<div class="auto-card card-stretch-host" data-pick="' \+ escAttribute\(p\.id\) \+ '" data-pick-name="' \+ escAttribute\(p\.title \|\| 'Untitled page'\) \+ '">' \+\n\s*'<a class="auto-card-header card-open card-stretch" href="\/page\/' \+ encodeURIComponent\(p\.id\) \+ '">'/, "the whole card opens it, as a project's does");
  assert.doesNotMatch(dash, /confirmPageDelete|>Open page<\/button>' \+\n\s*'<button class="agent-del" title="Delete this page"/);
  assert.match(list, /\.is\("dataset_id", null\)\.lt\("last_opened_at", cutoff\)\.order\("last_opened_at", \{ ascending: false \}\)/, "Archived: not used for a week");
  assert.match(list, /\.is\("dataset_id", null\)\.gte\("last_opened_at", cutoff\)\.order\("last_opened_at", \{ ascending: false \}\)/, "the list: used this week, most recent first");
  assert.match(server, /pageOpened\(report\);\n\s*res\.send\(assets\.withAppearance\(require\("\.\/report-page"\)\.pageHtml\(report\)\)\);/, "opening a page is using it");
  assert.match(server, /pageOpened\(report\);\n\s*const name = page\.fileName\(report, kind\);\n\s*res\.setHeader\("Content-Disposition"/, "so is downloading it");
  const handlers = read("lib/tools/handlers.js");
  assert.equal((handlers.match(/update\(\{ last_opened_at: new Date\(\)\.toISOString\(\) \}\)\.eq\("id", report\.id\)\.eq\("user_id", (reportUserId|userId)\)/g) || []).length, 2, "and Closedhand reading, revising or sending it");
  assert.match(read("migrations/076_page_last_used.sql"), /UPDATE reports SET last_opened_at = created_at WHERE last_opened_at IS NULL;/);
  assert.doesNotMatch(list, /task_id/, "no filter on what made it");
  const dashboard = read("webapp/views/dashboard.html");
  assert.match(dashboard, /<button class="tab" data-tab="pages" onclick="switchTab\('pages'\)">Pages<\/button>/);
  assert.match(dashboard, /fetch\('\/api\/pages\?archived=1'\)/);
  assert.match(dashboard, />When an answer needs more room or visuals than a chat message allows, Closedhand lays it out as a page that only you can open or download\.<br>Each project has its own page too, kept up to date as it goes, opened from its card under Projects\.</, "says what a page is, plainly");
});

test("a saved agent's page is linked in its message, and removing a run keeps its page", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /automation_run_id: run\?\.kind === "automation" \? run\.taskId : null/);
  assert.match(handlers, /note: run\?\.kind === "agent" \|\| run\?\.kind === "automation"/);
  const delivery = read("lib/task-delivery.js");
  assert.match(delivery, /\.eq\(table === "automation_runs" \? "automation_run_id" : "task_id", row\.id\)/);
  assert.match(delivery, /const reportId = await reportFor\(db, row, table\) \|\| await tablePage\(row, table, report, destinations, store\) \|\| await answerPage\(db, row, table, report, destinations, store\);/);
  const sql = read("migrations/052_pages.sql");
  assert.match(sql, /FOREIGN KEY \(task_id\) REFERENCES agent_tasks\(id\) ON DELETE SET NULL;/);
  assert.match(sql, /ADD COLUMN IF NOT EXISTS automation_run_id uuid REFERENCES automation_runs\(id\) ON DELETE SET NULL;/);
});

// A page is the person's to hand on: nothing on it says Closedhand made it.
test("a page as a file is the person's own: no word of Closedhand in it", async () => {
  const page = require("../lib/report-page");
  const r = { title: "Lisbon packing list", content: "## Bags\n\n- One each\n\n| Item | Who |\n|---|---|\n| Tent | Sam |\n", created_at: "2026-10-06T08:00:00Z", updated_at: "2026-10-09T08:00:00Z" };
  const AdmZip = require("adm-zip");
  for (const kind of ["docx", "xlsx"]) for (const e of new AdmZip(page[`${kind}Buffer`](r)).getEntries()) assert.doesNotMatch(e.getData().toString("utf8"), /closedhand/i, `${kind} ${e.entryName}`);
  const said = [];
  const PDF = require("pdfkit"), was = PDF.prototype.text;
  PDF.prototype.text = function (t, ...rest) { said.push(String(t)); return was.call(this, t, ...rest); };
  try {
    const make = async (x) => { said.length = 0; const chunks = []; const doc = require("../lib/run-pdf").runPdf(page.asRun(x)); for await (const c of doc) chunks.push(c); return { all: said.join("\n"), info: doc.info }; };
    const one = await make(r);
    assert.match(one.all, /Lisbon packing list/); assert.match(one.all, /9 October 2026/); assert.doesNotMatch(one.all, /edited|1 of 1/);
    const long = await make({ ...r, content: "A line of words.\n\n".repeat(120) });
    assert.match(long.all, /1 of \d/, "numbered when there is more than one page");
    for (const x of [one, long]) { assert.doesNotMatch(x.all, /closedhand/i); assert.doesNotMatch(JSON.stringify(x.info), /closedhand/i); }
  } finally { PDF.prototype.text = was; }
});
