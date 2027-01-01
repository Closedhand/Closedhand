// Lists that pile up (archived pages, archived projects, files sent in chat)
// are cleared the same way: Select ticks the ones to delete, Delete all takes
// the lot, and both ask once (webapp/public/pick-list.js). What the server is
// told to delete is named, and only ever the person's own. Invented names.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const server = read("webapp/server.js"), dash = read("webapp/views/dashboard.html");

// One route from server.js, run with stand-ins for what it uses.
function route(start, names, values) {
  const at = server.indexOf(start);
  assert.ok(at > 0, start);
  const picked = server.slice(server.indexOf("function pickedIds("), server.indexOf("\n}", server.indexOf("function pickedIds(")) + 2);
  let handler;
  const app = { post: (p, fn) => { handler = fn; }, delete: (p, fn) => { handler = fn; } };
  new Function("app", "getUserIdFromRequest", "console", ...names, `${picked}\n${server.slice(at, server.indexOf("\n});", at) + 4)}`)(app, () => "u1", { error() {} }, ...values);
  return async (body) => {
    const res = { code: 200, status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
    await handler({ body }, res);
    return [res.code, res.body];
  };
}

test("several pages go at once: the ones ticked, or everything archived", async () => {
  const gone = [], asked = [];
  const q = new Proxy({}, { get: (t, k) => k === "then" ? (ok) => ok({ data: [{ id: "p7" }, { id: "p8" }], error: null }) : (...a) => { asked.push([k, ...a]); return q; } });
  const send = route('app.post("/api/pages/delete"', ["supabase", "deletePage", "ARCHIVE_AFTER_MS"], [{ from: () => q }, async (u, id) => { gone.push([u, id]); return id !== "p9"; }, 7 * 86400000]);
  assert.deepEqual(await send({ ids: ["p1", "p2", "p2", "p9"] }), [200, { success: true, deleted: 2 }]);
  assert.deepEqual(gone, [["u1", "p1"], ["u1", "p2"], ["u1", "p9"]], "each once, as the person's own");
  gone.length = 0;
  assert.deepEqual(await send({ archived: true }), [200, { success: true, deleted: 2 }]);
  assert.deepEqual(gone, [["u1", "p7"], ["u1", "p8"]]);
  assert.deepEqual(asked.filter((a) => a[0] !== "select").map((a) => a.slice(0, 2)), [["eq", "user_id"], ["is", "dataset_id"], ["lt", "last_opened_at"]], "never a table's page, nor one still on the list");
  gone.length = 0;
  for (const body of [{}, { ids: [] }, { ids: "p1" }, { ids: [{}] }]) assert.equal((await send(body))[0], 400);
  assert.deepEqual(gone, []);
});

test("files sent in chat: the ones ticked, or all when told so, never all for want of a list", async () => {
  const calls = [];
  const from = () => { const c = []; calls.push(c); const q = new Proxy({}, { get: (t, k) => k === "then" ? (ok) => ok({ data: [{ attachment_id: "a1", storage_path: "u1/a1" }], error: null }) : (...a) => { c.push([k, ...a]); return q; } }); return q; };
  const removed = [];
  const send = route('app.delete("/api/uploads"', ["supabase", "mustWrite"], [{ from, storage: { from: () => ({ remove: async (p) => { removed.push(...p); } }) } }, async (say, w) => w]);
  assert.equal((await send({}))[0], 400);
  assert.equal((await send(undefined))[0], 400);
  assert.equal(calls.length, 0);
  assert.equal((await send({ ids: ["a1"] }))[0], 200);
  assert.deepEqual(calls[1], [["delete"], ["eq", "user_id", "u1"], ["eq", "direction", "in"], ["in", "attachment_id", ["a1"]]]);
  assert.deepEqual(removed, ["u1/a1"]);
  calls.length = 0;
  await send({ all: true });
  assert.deepEqual(calls[1], [["delete"], ["eq", "user_id", "u1"], ["eq", "direction", "in"]]);
});

test("every such list uses the one piece, and asks first", () => {
  const piece = read("webapp/public/pick-list.js"), projects = read("webapp/public/projects.js");
  assert.match(dash, /<script src="\/in-place\.js"><\/script>\n\s*<script src="\/pick-list\.js"><\/script>/);
  assert.equal((dash.match(/\bpickList\(document\.getElementById/g) || []).length, 2, "archived pages and files you've sent");
  assert.match(projects, /window\.pickList\(old, \{/, "archived projects");
  assert.match(projects, /mc-section-label archive-row/, "folded as every archived list is");
  assert.match(piece, /if \(!\(await window\.askFirst\(btn, \{ text: o\.ask\(n\), yes: 'Delete' \}\)\)\)/);
  assert.match(piece, /window\.inPlace\.open\(step/, "a step in the page, ended by Cancel or by closing the dashboard");
  assert.doesNotMatch(dash, /clearAllUploads|uploads-clear-all/);
});

// A long list shows ten rows and says how many there are; the next lot is a
// press away, and a list drawn again stays as far open as it was.
function folding() {
  const feet = [];
  const node = (name) => { const n = { name, dataset: {}, cls: new Set(), kids: [], className: "", append(...k) { n.kids.push(...k); }, remove() { feet.splice(feet.indexOf(n), 1); }, after(f) { feet.push(f); }, focus() { document.focused = n; }, matches: () => false, querySelector: () => null, scrollIntoView() {},
    classList: { toggle: (c, on) => (on ? n.cls.add(c) : n.cls.delete(c)) } }; return n; };
  const document = { createElement: node, querySelectorAll: () => [...feet] };
  const window = {};
  new Function("window", "document", read("webapp/public/fold-list.js"))(window, document);
  const rows = (n) => Array.from({ length: n }, (_, i) => node("row" + i));
  return { feet, rows, fold: window.foldList, shown: (list) => list.filter((r) => !r.cls.has("folded")).length, says: () => feet.map((f) => f.kids.map((k) => k.textContent).join(" | ")).join() };
}
test("a long list folds after ten, opens a lot at a time and can be folded again", () => {
  const { rows, fold, shown, says, feet } = folding();
  const short = rows(13);
  fold(short, { name: "a" });
  assert.deepEqual([shown(short), says()], [13, ""], "three over is not worth a fold");
  const list = rows(64);
  fold(list, { name: "a" });
  assert.deepEqual([shown(list), says()], [10, "10 of 64 | Show 25 more"]);
  feet[0].kids[1].onclick();
  assert.deepEqual([shown(list), says()], [35, "35 of 64 | Show 25 more"], "29 left: 25 now, then 4");
  const again = rows(64);
  fold(again, { name: "a" });
  assert.deepEqual([shown(again), says()], [35, "35 of 64 | Show 25 more"], "drawn again, as far open as it was");
  feet[0].kids[1].onclick();
  assert.equal(says(), "60 of 64 | Show 4 more");
  feet[0].kids[1].onclick();
  assert.deepEqual([shown(again), says()], [64, "All 64 | Show fewer"]);
  feet[0].kids[1].onclick();
  assert.deepEqual([shown(again), says()], [10, "10 of 64 | Show 25 more"]);
  const other = rows(30);
  fold(other, { name: "b" });
  assert.equal(feet.length, 2, "each list its own");
});

test("the lists that grow use the shared fold", () => {
  for (const name of ["pages", "pages-archived", "uploads", "cancelled", "past-bookings", "past-flights", "payments", "preferences", "skills-learned"]) assert.ok(dash.includes(`{ name: '${name}' })`), name);
  assert.match(dash, /'\.pinned-note-list, \.context-note-list'/);
  assert.match(read("webapp/public/projects.js"), /window\.foldList\(old\.querySelectorAll\("\.project-card"\)/);
  assert.match(read("closedhand-com/views/insights.html"), /<script src="\/fold-list\.js" defer><\/script>/);
  assert.doesNotMatch(dash, /led\.slice\(0, 15\)/, "payments past the fifteenth were never shown nor said");
});

// The tabs stay in view only while the box around them runs the page's length:
// it closed under Connections, so on every other tab they scrolled away.
test("the tabs' box holds every tab", () => {
  const at = dash.indexOf('<div class="card">'), html = dash.slice(at, dash.indexOf("<script>", at)).replace(/<!--[\s\S]*?-->/g, "");
  let depth = 0, end = 0;
  for (const m of html.matchAll(/<(\/?)div\b/g)) { depth += m[1] ? -1 : 1; if (!depth) { end = m.index; break; } }
  for (const tab of ["connections", "upcoming", "agents", "projects", "pages", "memory", "settings"]) {
    const i = html.indexOf(`id="tab-${tab}"`);
    assert.ok(i > 0 && i < end, tab);
  }
});
