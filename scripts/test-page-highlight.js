// What the person highlights on a page beside the web chat goes with their
// message: named and quoted in front of it, with the page itself for that
// turn (lib/page-highlight.js). Invented pages only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { taken, noteFor } = require("../lib/page-highlight");
const { splitReply } = require("../lib/project-rules");

const ID = "40000000-0000-4000-8000-000000000001";
const page = { id: ID, user_id: "u1", title: 'Garden "spring" [plan]', content: "## Beds\n\nDig the north bed first, as it drains slowest.\n\n## Costs\n\n| Item | Price |\n|---|---|\n| Compost | £40 |\n\n![Rain by month](rain.png)\n\n![Costs by month](costs.html)" };
const store = (rows, files = {}) => ({
  from: () => { const f = []; const q = { select: () => q, eq: (k, v) => { f.push((r) => r[k] === v); return q; }, limit: async () => ({ data: rows.filter((r) => f.every((x) => x(r))) }) }; return q; },
  storage: { from: () => ({ download: async (key) => (files[key] ? { data: { arrayBuffer: async () => Buffer.from(files[key]) } } : { error: { message: "none" } }) }) },
});
const db = store([page], { [`u1/pages/${ID}/rain.png`]: "PNG", [`u1/pages/${ID}/costs.html`]: "<script>const months=[40,12]</script>" });

test("words highlighted are quoted in front of the message, read as any reply's quote is", async () => {
  const h = await taken("u1", { id: ID, text: "it drains\n slowest", heading: "Beds", near: "Dig the north bed first, as it drains slowest.", parts: [] }, { supabase: db });
  assert.equal(h.front, `[replying to what was highlighted on the page Garden spring plan (page ${ID}): "it drains slowest"]`);
  assert.deepEqual(splitReply(`${h.front}\nwhy?`), { quoted: "it drains slowest", rest: "why?" });
  const note = await noteFor("u1", `${h.front}\nwhy?`, { where: h.where, supabase: db });
  assert.match(note, /under the heading "Beds"/);
  assert.match(note, /stands in: "Dig the north bed first/);
  assert.match(note, new RegExp(`agent_report_update, report_id ${ID}`));
  assert.match(note, /\| Compost \| £40 \|/, "the whole page comes with it");
});

const ROWS = "| Item | Price |\n|---|---|\n| Compost | £40 |\n| Seeds | |";
test("rows highlighted stay rows under their columns' names, in the message and after it", async () => {
  const h = await taken("u1", { id: ID, text: ROWS, heading: "Costs" }, { supabase: db });
  assert.ok(h.front.endsWith(`: "${ROWS}"]`), h.front);
  assert.deepEqual(splitReply(`${h.front}\nwhich is dearer?`), { quoted: ROWS, rest: "which is dearer?" });
  const note = await noteFor("u1", `${h.front}\nwhich is dearer?`, { where: h.where, supabase: db });
  assert.match(note, /quoted as the rows they highlighted, under their columns' names; a blank cell was not highlighted/);
  const many = await taken("u1", { id: ID, text: ROWS + "\n| Pots and trays | £12 |".repeat(400) }, { supabase: db });
  assert.match(many.front, /\| Pots and trays \| £12 \|"\]$/, "never a row cut in half");
  const cell = await taken("u1", { id: ID, text: "£40", heading: "Costs", near: "Item: Compost; Price: £40", column: "Price" }, { supabase: db });
  assert.match(await noteFor("u1", `${cell.front}\nwhy?`, { where: cell.where, supabase: db }), /in the column "Price"\. It stands in: "Item: Compost; Price: £40"/);
});

test("on a long page, rows are found by the first of them, not by the columns' names", async () => {
  const rows = Array.from({ length: 900 }, (_, i) => `| Item ${i} for the garden | £${i} |`).join("\n");
  const long = { ...page, content: `| Item | Price |\n|---|---|\n${rows}` };
  const text = `[replying to what was highlighted on the page Garden (page ${ID}): "| Item | Price |\n|---|---|\n| Item 700 for the garden | £700 |\n| Item 701 for the garden | £701 |"]\nwhy?`;
  const note = await noteFor("u1", text, { supabase: store([long]) });
  assert.match(note.slice(note.indexOf("reads it all")), /Item 700 for the garden/);
});

test("a picture goes as a file, a chart drawn as code as its source, and only what is on the page", async () => {
  const h = await taken("u1", { id: ID, text: "Rain by month", parts: ["rain.png", "costs.html", "../secret.png"] }, { supabase: db });
  assert.deepEqual(h.files, [{ name: "rain.png", type: "image/png", data: Buffer.from("PNG").toString("base64") }]);
  assert.match(await noteFor("u1", `${h.front}\nwhat is it?`, { where: h.where, supabase: db }), /source of costs\.html[\s\S]*months=\[40,12\]/);
});

test("nobody else's page, no page, and an ordinary message or reply: nothing", async () => {
  assert.equal(await taken("u2", { id: ID, text: "it drains" }, { supabase: db }), null);
  assert.equal(await taken("u1", { id: "x", text: "it drains" }, { supabase: db }), null);
  assert.equal(await taken("u1", { id: ID, text: " " }, { supabase: db }), null);
  assert.equal(await noteFor("u1", "why?", { supabase: db }), null);
  assert.equal(await noteFor("u1", '[replying to Closedhand\'s message: "Dig the north bed first"]\nwhy?', { supabase: db }), null);
  assert.match(await noteFor("u2", `[replying to what was highlighted on the page Garden (page ${ID}): "it drains"]\nwhy?`, { supabase: db }), /since been deleted/);
});

test("a long page comes as the part round what was highlighted", async () => {
  const long = { ...page, content: `${"Early words here. \n\n".repeat(1200)}The **pump** fails in March, so replace it.\n\n${"Later words here.\n\n".repeat(1200)}` };
  const note = await noteFor("u1", `[replying to what was highlighted on the page Garden (page ${ID}): "The pump fails in March"]\nwhy?`, { supabase: store([long]) });
  assert.match(note, /The \*\*pump\*\* fails in March/);
  assert.match(note, new RegExp(`agent_report_read with report_id ${ID} reads it all`));
  assert.ok(note.length < 16000);
});

test("the web chat sends it, the engine hears it, and the page panel offers it", () => {
  const ws = read("lib/web-chat-ws.js"), chat = read("webapp/views/index.html");
  assert.match(ws, /require\("\.\/page-highlight"\)\.taken\(userId, msg\.page\)/);
  assert.match(ws, /const about = highlight \|\| part;/);
  assert.match(ws, /if \(about\) text = `\$\{about\.front\}\\n\$\{text\}`;/);
  assert.match(chat, /payload\.page = \{ id: on\.id, text: _replyTo\.text, heading: on\.heading, near: on\.near, column: on\.column, parts: on\.parts \}; clearReply\(\);/);
  assert.match(chat, /if \(id\) askAboutPage\(frame, id\);/);
  assert.match(chat, /doc\.addEventListener\('selectionchange'/);
  assert.match(chat, /'what was highlighted on the page ' \+ _replyTo\.page\.title/, "in the same words the bot puts in front");
});

test("a quote with rows is drawn as a table, any other as its words", () => {
  const chat = read("webapp/views/index.html"), start = chat.indexOf("  var TABLE_RULE = ");
  const el = (tag) => ({ tag, kids: [], tabled: false, _t: "", classList: { toggle(_, on) { this.on = on; } },
    set textContent(t) { this._t = t; this.kids = []; }, get textContent() { return this._t; }, appendChild(k) { this.kids.push(k); }, insertRow() { const r = el("tr"); this.kids.push(r); return r; } });
  const box = { document: { createElement: el } };
  require("node:vm").runInNewContext(chat.slice(start, chat.indexOf("  function showReply(", start)) + "\nthis.f = drawQuote;", box);
  const plain = el("div"); box.f(plain, "it drains | slowest");
  assert.equal(plain.textContent, "it drains | slowest"); assert.equal(plain.classList.on, false);
  const q = el("div"); box.f(q, "Costs\n" + ROWS.replace("Seeds", "Seeds \\| bulbs") + "\nPhotos fall in spring.");
  assert.equal(q.classList.on, true);
  assert.deepEqual(q.kids.map((k) => k.tag), ["div", "table", "div"]);
  assert.deepEqual(q.kids[1].kids.map((r) => r.kids.map((c) => `${c.tag}:${c.textContent}`)), [["th:Item", "th:Price"], ["td:Compost", "td:£40"], ["td:Seeds | bulbs", "td:"]]);
});
