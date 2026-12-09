// Closedhand explains itself from lib/how-it-works.js when asked (the
// how_closedhand_works tool), and the pinned message invites the question.
// The guide keeps step with what it describes: every dashboard tab, the Mac
// menu's switches and the agreed names.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { GUIDE } = require("../lib/how-it-works");

test("asked how Closedhand works, the chat's LLM has a guide to answer from, sent only when asked", () => {
  const def = require("../lib/tools/definitions").INTERNAL_TOOLS.find((t) => t.name === "how_closedhand_works");
  assert.ok(def && def.core, "always within reach");
  assert.ok(def.description.length < 120, "the guide is the tool's answer, never its description");
  assert.match(read("lib/tools/handlers.js"), /case "how_closedhand_works": return \{ guide: require\("\.\.\/how-it-works"\)\.GUIDE \};/);
  assert.ok(require("../lib/read-only-tools").READ_ONLY_TOOLS.has("how_closedhand_works"));
  assert.match(read("lib/engine.js"), /Anything else about how Closedhand works \(projects, the dashboard, Memory, agents, the Mac menu, the subscription\): answer from how_closedhand_works\. Beyond both, say you are not certain/);
  assert.match(require("../lib/shortcuts").shortcutsText("https://amber-lake-12.closedhand.ai/dashboard"), /\n\*\*Ask me how anything works\.\*\* Send \*\*\/bug\*\* to report a problem, or \*\*\/clear\*\* to delete our conversation history \(I’ll check first\)\.$/);
});

test("the guide names every dashboard tab and every switch in the Mac menu", () => {
  const tabs = [...read("webapp/views/dashboard.html").matchAll(/<button class="tab[^"]*" data-tab="[a-z-]+"[^>]*>([^<]+)</g)].map((m) => m[1].trim());
  assert.ok(tabs.length >= 7);
  for (const tab of tabs) assert.match(GUIDE, new RegExp(`- ${tab}[: ]`), tab);
  const menu = read("bridge-app/Sources/MenuBarView.swift");
  for (const app of [...menu.matchAll(/macApp\("([^"]+)"/g)].map((m) => m[1]).concat("Notes")) {
    assert.match(GUIDE, new RegExp(app === "See the screen" ? "seeing the screen" : app), app);
  }
});

test("the guide speaks as the rest of Closedhand does", () => {
  for (const name of ["web chat", "chat apps", "Pinned Facts", "Context Notes", "personal URL", "Closedhand account", "the uncensored LLM Closedhand provides", "7 free days of Closedhand", "recalled by meaning, not just keywords"]) {
    assert.ok(GUIDE.includes(name), name);
  }
  assert.doesNotMatch(GUIDE, /—|\binstall|\binstance\b|saved memor|Closedhand\+|Managed Models|\bcredit\b/i);
  assert.match(GUIDE, /stores the sign-in's email and nothing else/, "what the account keeps, in those words");
  assert.match(GUIDE, /nobody in between can read it, the relay included; the relay sees only which personal URL is asked for/, "never that nothing passes through");
});
