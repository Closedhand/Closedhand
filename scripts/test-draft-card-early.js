// A draft's card is read from the mailbox while the reply is still being
// written, never after it: read only once the reply was done, it held a
// finished reply back about 6 s, and up to 26 s when a waiting draft's card
// came again (its yes-or-no check and then the read, one after the other).
// The mailbox and the LLM are stood in for, each taking WAIT_MS.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const path = require("node:path");
const fs = require("node:fs");

const WAIT_MS = 400;
const root = path.join(__dirname, "..");
const at = (f) => path.join(root, f);
const seen = { reads: 0, rows: [] };
const later = (value) => new Promise((r) => setTimeout(() => r(value), WAIT_MS));
const draft = { draft_id: "d-1", subject: "Harbour Street lease", to: "Tess <tess@harbour-sports.example>", from: "sam@example.com", body: "Hi Tess, the signed lease is attached.", files: ["lease.pdf"] };
function table(name) {
  const q = new Proxy({}, {
    get(_, key) {
      if (key === "then") {
        const data = name === "draft_reviews" ? [{ id: "r-1", kind: "gmail", account: "sam@example.com", draft_id: "d-1", created_at: new Date().toISOString(), sent_at: null }] : null;
        return (ok, bad) => Promise.resolve({ data, error: null }).then(ok, bad);
      }
      if (key === "insert") return (row) => { seen.rows.push(row); return q; };
      return () => q;
    },
  });
  return q;
}
const stubs = new Map([
  [at("lib/db.js"), { supabase: { from: (name) => table(name) } }],
  [at("lib/tools/handlers.js"), { describeDraft: () => { seen.reads++; return later({ ...draft }); } }],
  [at("lib/config.js"), { dashboardBase: async () => "https://quiet-owl-12.example.test" }],
  [at("lib/llm.js"), { getInternalClient: () => ({ model: "fixture", client: {} }) }],
  [at("lib/task-model.js"), { modelCall: () => later({ content: [{ type: "text", text: "yes" }] }) }],
]);
const load = Module._load;
Module._load = function (request, parent) {
  return stubs.get(Module._resolveFilename(request, parent)) || load.apply(this, arguments);
};
const review = require("../lib/draft-review");

const where = { userId: "u-1", platform: "whatsapp_linked", chatId: "c-1" };
const made = { tool: "gmail_create_draft", draftId: "d-1", account: "sam@example.com" };

test("a draft made this turn is read as it is made, so the card takes no time of its own once the reply is written", async () => {
  seen.reads = 0;
  const early = review.readEarly(made);
  await new Promise((r) => setTimeout(r, WAIT_MS + 50)); // the reply's last model call, meanwhile
  const from = Date.now();
  const shown = await review.withReview("I've drafted it.", made, { ...where, early });
  const took = Date.now() - from;
  console.log(`  card after the reply: ${took} ms`);
  assert.ok(took < WAIT_MS / 2, `the card did not wait for a read (${took} ms)`);
  assert.equal(seen.reads, 1, "read once");
  assert.match(shown, /\[\[next\]\]/);
  assert.match(shown, /Harbour Street lease/);
});

test("a draft changed again after the early read is read again, so the card shows what it now holds", async () => {
  seen.reads = 0;
  const early = review.readEarly(made);
  const changed = { ...made, tool: "gmail_draft_update" };
  await review.withReview("Changed it.", changed, { ...where, early });
  assert.equal(seen.reads, 2);
});

test("a waiting draft's card is read beside the check of the reply, not after it", async () => {
  seen.reads = 0;
  const from = Date.now();
  const shown = await review.shownAgain("The email to Tess is still a draft. Say send and it goes.", { ...where, store: null, lastAssistant: "" });
  const took = Date.now() - from;
  console.log(`  waiting draft's card: ${took} ms (check and read each ${WAIT_MS} ms)`);
  assert.match(shown, /Harbour Street lease/);
  assert.equal(seen.reads, 1);
  assert.ok(took < WAIT_MS * 1.6, `check and read at once (${took} ms)`);
});

test("the turn starts the read when the draft is made, and its time is named apart in the [Turn] line", () => {
  const engine = fs.readFileSync(at("lib/engine.js"), "utf8");
  assert.match(engine, /if \(made\) \{ madeDraft = made; draftRead = require\("\.\/draft-review"\)\.readEarly\(made\);/);
  assert.match(engine, /withReview\(finalText, madeDraft, \{ userId, platform: deliverPlatform, chatId, conversation, userMessage, early: draftRead \}\)/);
  assert.match(engine, /timing\.add\("setting out: draft card", cardMs\);/);
});
