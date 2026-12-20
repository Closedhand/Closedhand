// A page the turn made or changed is linked from the reply. Asked to add a
// column to a page, the reply said it was rebuilt and gave no link, and the
// person scrolled back up to find it: the link came back with the tool and
// was left to the model to pass on.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { withPageLink, linkLast } = require("../lib/page-link");

const result = (obj, extra = {}) => ({ role: "user", content: [{ type: "tool_result", tool_use_id: "t", content: JSON.stringify(obj), ...extra }] });

test("a page revised this turn is linked when the reply does not link it", () => {
  const turn = [result({ success: true, report_id: "p-1", report_url: "/page/p-1", message: "Page revised in place." })];
  assert.equal(withPageLink("The page is rebuilt field by field.", turn, "web"), "The page is rebuilt field by field.\n\n[Open the page](/page/p-1)");
  assert.equal(withPageLink("Rebuilt.", turn, "whatsapp"), "Rebuilt.\n\nOpen the page: /page/p-1");
});

test("a page made this turn, once, and the last one when there are two", () => {
  const turn = [result({ report_id: "p-1", url: "/page/p-1", link: "[Open the page](/page/p-1)" }), result({ success: true, report_id: "p-2", report_url: "/page/p-2" })];
  assert.match(withPageLink("Done.", turn, "web"), /\(\/page\/p-2\)$/);
  const linked = "Done. [Open the page](/page/p-2)";
  assert.equal(withPageLink(linked, turn, "web"), linked, "already linked: left as it is");
  assert.equal(linkLast(withPageLink("Done.", turn, "web")), "Done.\n\n[Open the page](/page/p-2)");
});

test("a page only read, a failed change, or none at all: no link added", () => {
  assert.equal(withPageLink("Here it is.", [result({ report_id: "p-1", report_url: "/page/p-1", content: "..." })], "web"), "Here it is.", "read, not changed");
  assert.equal(withPageLink("Sorry.", [result({ error: "No page with that ID." })], "web"), "Sorry.");
  assert.equal(withPageLink("Sorry.", [result({ success: true, report_id: "p-1", report_url: "/page/p-1" }, { is_error: true })], "web"), "Sorry.");
  assert.equal(withPageLink("Hi.", [], "web"), "Hi.");
});

test("only this turn's steps: the last reply's page is not linked again", () => {
  const src = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "lib/engine.js"), "utf8");
  assert.match(src, /const turnFrom = messages\.length;/);
  assert.match(src, /linkLast\(require\("\.\/page-link"\)\.withPageLink\(finalText, messages\.slice\(turnFrom\), deliverPlatform\)\)/);
});
