// A project is deleted from chat only on the person's yes: chat asks first,
// naming what goes and what stays, and the delete itself is turned back
// unless the call is the one their yes ran (lib/confirmation.js marks it),
// so a background task, or a call that claims a yes, deletes nothing. The
// web chat then leaves the deleted project's conversation. Invented names.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const Module = require("node:module");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
process.env.CTX_STRICT = "off";

test("the delete runs only on the call their yes ran, then the web chat leaves it", async () => {
  const removed = [], pushed = [];
  const projects = { find: async () => ({ id: "p1", emoji: "🏠", name: "House move", context: [{ kind: "file", id: "att_1" }] }), remove: async (u, id, opts) => { removed.push([id, opts]); return true; } };
  // Its routines, one still to run.
  const q = { select() { return q; }, eq() { return q; }, order: async () => ({ data: [{ id: "r1", name: "weekly-van-quote", status: "active" }], error: null }) };
  const store = { supabase: { from: () => q } };
  const orig = Module._load;
  // CI's checks install no packages: one the handlers load (node-cron and
  // the like) stands in as an empty stub, as nothing here uses it.
  const stub = new Proxy(function () {}, { get: (t, k) => (k === "__esModule" ? false : stub), apply: () => stub, construct: () => stub });
  Module._load = function (req, parent) {
    if (/(^|\/)projects$/.test(req) && parent && /tools[\\/]handlers\.js$/.test(parent.filename)) return projects;
    if (/web-chat-ws$/.test(req)) return { sendToUser: (u, m) => pushed.push(m) };
    if (/user-store$/.test(req) && parent && /tools[\\/]handlers\.js$/.test(parent.filename)) return store;
    try { return orig.apply(this, arguments); } catch (e) {
      if (e.code === "MODULE_NOT_FOUND" && !/^[./]/.test(req)) return stub;
      throw e;
    }
  };
  try {
    const h = require("../lib/tools/handlers");
    const claimed = await h.handleInternalTool("project_update", { project: "🏠", delete: true, _yes: true, _userId: "u1" });
    assert.match(claimed.error, /needs the person's yes in chat first/, "a call that only says it was agreed to");
    assert.deepEqual(removed, []);
    const asked = { project: "🏠", delete: true, _userId: "u1" };
    h.saidYes(asked);
    const done = await h.handleInternalTool("project_update", asked);
    assert.equal(done.message, "Deleted 🏠 House move, its conversation and its Context Notes. Its files and Pinned Facts stay, and its routine Weekly van quote keeps running.");
    assert.deepEqual(removed, [["p1", { withRoutines: false }]]);
    assert.deepEqual(pushed, [{ type: "project_gone", id: "p1" }]);
    const both = { project: "🏠", delete: true, with_routines: true, _userId: "u1" };
    h.saidYes(both);
    assert.equal((await h.handleInternalTool("project_update", both)).message, "Deleted 🏠 House move, its conversation, its Context Notes and its routine Weekly van quote. Its files and Pinned Facts stay.");
    assert.deepEqual(removed[1], ["p1", { withRoutines: true }], "its routines only when they asked");
    assert.equal(await h.projectDeleteQuestion("u1", { project: "🏠", with_routines: true }), '**Delete 🏠 House move, its conversation, its Context Notes and its routine Weekly van quote**\nIts files and Pinned Facts stay.\n\nReply "yes" to delete it, or "no" to keep it.');
    assert.equal(await h.projectDeleteQuestion("u1", { project: "🏠" }), '**Delete 🏠 House move, its conversation and its Context Notes**\nIts files and Pinned Facts stay, and its routine Weekly van quote keeps running.\n\nReply "yes" to delete it, or "no" to keep it.', "the question in the words the card and page use");
  } finally { Module._load = orig; }
});

test("chat always asks first, and a yes marks the call it runs", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /if \(block\.name === "project_update" && \(block\.input\?\.delete === true \|\| block\.input\?\.delete_conversation === true\)\) needsConfirmation = true;/, "whatever the send setting");
  assert.match(engine, /\} else if \(block\.name === "project_update"\) \{\n\s*confirmSummary = await require\("\.\/tools\/handlers"\)\.projectDeleteQuestion\(userId, block\.input\);/);
  assert.match(read("lib/confirmation.js"), /if \(change\.isInternal\) saidYes\(change\.toolInput\);\n\s*try \{\n\s*result = change\.isInternal \? await handleInternalTool\(change\.toolName, change\.toolInput\)/);
  assert.match(read("lib/tools/definitions.js"), /delete: \{ type: "boolean", description: "true only when they ask to delete it: it goes with its conversation and Context Notes, once they say yes" \}/);
  assert.match(read("webapp/views/index.html"), /if \(msg\.type === 'project_gone'\) \{ if \(window\.projectGone\) window\.projectGone\(msg\.id\); return; \}/);
});
