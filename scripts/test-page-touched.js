// A page the turn made or changed is linked from the reply. Asked to add a
// column to a page, the reply said it was rebuilt and gave no link, and the
// person scrolled back up to find it: the link came back with the tool and
// was left to the model to pass on.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { withPageLink, linkLast } = require("../lib/page-link");

const result = (obj, extra = {}) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: JSON.stringify(obj), ...extra }] });

test("a page revised this turn is linked when the reply does not link it", () => {
  const turn = [result({ success: true, report_id: "p-1", title: "Garden plan", report_url: "/page/p-1", message: "Page revised in place." })];
  assert.equal(withPageLink("The page is rebuilt field by field.", turn, "web"), "The page is rebuilt field by field.\n\nI've updated the page: [Garden plan](/page/p-1)");
  assert.equal(withPageLink("Rebuilt.", turn, "whatsapp"), "Rebuilt.\n\nI've updated the page: Garden plan\n/page/p-1");
});

test("a page made this turn, once, and the last one when there are two", () => {
  const turn = [result({ report_id: "p-1", url: "/page/p-1", link: "[Open the page](/page/p-1)" }), result({ success: true, report_id: "p-2", report_url: "/page/p-2" })];
  assert.match(withPageLink("Done.", turn, "web"), /\(\/page\/p-2\)$/);
  const linked = "Done. The whole plan is on a page: [Garden plan](/page/p-2)";
  assert.equal(withPageLink(linked, turn, "web"), linked, "already linked, in words of its own: left as it is");
  const said = linkLast(withPageLink("Done.", turn, "web"));
  assert.equal(said, "Done.\n\nI've updated the page: [Open it](/page/p-2)", "no name to give");
  assert.equal(linkLast(said), said);
});

// "Open the page" under an answer that never said there was one left the
// person asking which page.
test("a page is never linked bare: the line says it is on a page, and which", () => {
  const turn = [result({ report_id: "p-1", title: "Garden [spring] plan", url: "/page/p-1", link: "x" })];
  const line = "I've put this on a page: [Garden spring plan](/page/p-1)";
  assert.equal(withPageLink("Start with the beds.\n\n[Open the page](/page/p-1)", turn, "web"), "Start with the beds.\n\n" + line);
  assert.equal(withPageLink("Start with the beds.\n\n[Garden plan](/page/p-1)", turn, "web"), "Start with the beds.\n\n" + line);
  assert.equal(linkLast(line + "\n\n[[next]]\n\nStart with the beds."), "Start with the beds.\n\n" + line);
  const own = "The plan is on a page: [Garden plan](/page/p-1)";
  assert.equal(linkLast(own + "\n\nStart with the beds."), "Start with the beds.\n\n" + own, "its own words for it go last too");
  assert.equal(linkLast(`${line}\n\nTwo of them.\n\n${own}\n\nThe costs are on a page: [Costs](/page/p-2)`), `Two of them.\n\n${line}\n\nThe costs are on a page: [Costs](/page/p-2)`, "each page once, and none dropped");
  const list = "Your pages:\n\n- Garden page: [Garden plan](/page/p-1)\n- Costs page: [Costs](/page/p-2)";
  assert.equal(linkLast(list), list, "a list of pages stays a list");
  const chat = "Start with the beds.\n\nI've put this on a page: Garden spring plan\nhttps://x.example/page/p-1";
  assert.equal(withPageLink("Start with the beds.\n\nOpen the page: https://x.example/page/p-1", [result({ report_id: "p-1", title: "Garden spring plan", url: "https://x.example/page/p-1", link: "x" })], "whatsapp"), chat);
  assert.equal(withPageLink(chat, turn, "whatsapp"), chat);
  assert.equal(linkLast(chat), chat);
  for (const f of ["lib/tools/handlers.js", "lib/chat-tables.js", "lib/dashboard-links.js"]) {
    const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", f), "utf8");
    assert.doesNotMatch(src, /\[Open the page\]|Open the page: \$/, f);
    assert.match(src, /pageLine\(platform, \{/, f);
  }
});

test("a page only read, a failed change, or none at all: no link added", () => {
  assert.equal(withPageLink("Here it is.", [result({ report_id: "p-1", report_url: "/page/p-1", content: "..." })], "web"), "Here it is.", "read, not changed");
  assert.equal(withPageLink("Sorry.", [result({ error: "No page with that ID." })], "web"), "Sorry.");
  assert.equal(withPageLink("Sorry.", [result({ success: true, report_id: "p-1", report_url: "/page/p-1" }, { is_error: true })], "web"), "Sorry.");
  assert.equal(withPageLink("Hi.", [], "web"), "Hi.");
});

test("only this turn's steps: the last reply's page is not linked again", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib/engine.js"), "utf8");
  assert.match(src, /let turnFrom = messages\.length;/);
  assert.match(src, /linkLast\(require\("\.\/page-link"\)\.withPageLink\(finalText, messages\.slice\(turnFrom\), deliverPlatform\)\)/);
});
