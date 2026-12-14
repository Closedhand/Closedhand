// What the person sends while Closedhand is still working is handled as a
// person would handle it (2026-12-01): a quick question answered at once, the
// reply always below what it answers, and a tick only once a message is
// answered, 👀 while it is being worked on.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("the live message moves below a newer message, and the reply lands there", async () => {
  const log = []; let n = 0;
  const live = require("../lib/live-message").create({
    send: async (text) => { const id = `m${++n}`; log.push(["send", id, text]); return id; },
    edit: async (id, text) => { log.push(["edit", id, text]); },
    remove: async (id) => { log.push(["remove", id]); },
    thinkAfter: 10_000, gap: 0,
  });
  live.step("Searching your email");
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(log, [["send", "m1", "_Searching your email…_"]]);
  assert.equal(await live.moveDown(), true);
  await new Promise((r) => setTimeout(r, 20));
  assert.deepEqual(log.slice(1), [["remove", "m1"], ["send", "m2", "_Searching your email…_"]], "taken away and sent again below, showing the same");
  assert.equal(await live.finish("The answer."), true);
  assert.deepEqual(log.at(-1), ["edit", "m2", "The answer."], "the reply becomes the message below");
  assert.equal(await live.moveDown(), false, "nothing moves once it is the reply");
  const quiet = require("../lib/live-message").create({ send: async () => "x", edit: async () => {}, remove: null, thinkAfter: 10_000 });
  assert.equal(await quiet.moveDown(), false, "nothing sent yet, nothing to move");
  await quiet.finish(null);
});

test("a follow-up keeps its message's ref, waits while it is judged, and comes with its quick answer", () => {
  const fold = require("../lib/fold-in");
  const a = fold.arrive("u-fu", { text: "did you fill in hers?", platform: "whatsapp_linked", chatId: "self", ref: { id: "K1" } });
  const b = fold.arrive("u-fu", { text: "also add the tracking numbers", platform: "whatsapp_linked", chatId: "self", ref: { id: "K2" } });
  a.quick = "pending";
  assert.deepEqual(fold.takeAll("u-fu", "whatsapp_linked", "self"), [{ text: "also add the tracking numbers", ref: { id: "K2" }, answered: null, alsoWork: false, file: null, more: null, place: null }], "the one still judged waits");
  a.quick = "No, I made a new sheet."; a.alsoWork = true;
  assert.deepEqual(fold.takeAll("u-fu", "whatsapp_linked", "self"), [{ text: "did you fill in hers?", ref: { id: "K1" }, answered: "No, I made a new sheet.", alsoWork: true, file: null, more: null, place: null }]);
  fold.leave("u-fu", a); fold.leave("u-fu", b);
  assert.ok(read("lib/fold-in.js").includes('if (entry.quick === "pending") continue;'));
});

test("a quick question while a reply runs is answered at once; anything else waits for the work", async () => {
  const { consider } = require("../lib/quick-answer");
  const said = [];
  const stores = [];
  const deps = (found) => ({ running: "Update the invoice and the email", recentTurns: async () => [{ who: "Closedhand", said: "The total is $14,737.59." }],
    settingsOf: async (userId) => ({ profile: { settings: { of: userId } } }), judge: async (userId, input, store) => { stores.push(store); return found; }, say: async (entry, userId, text) => said.push([entry.ref, text]) });
  const entry = { text: "What's the total again?", platform: "whatsapp_linked", chatId: "self", ref: { id: "K3" }, folded: false };
  const done = consider("u-q", entry, deps({ answer: "$14,737.59.", alsoWork: false }));
  assert.equal(entry.quick, "pending", "the reply running leaves it while it is judged");
  await done;
  assert.deepEqual([entry.quick, entry.alsoWork, said], ["$14,737.59.", false, [[{ id: "K3" }, "$14,737.59."]]]);
  // Judged before its turn, where no store is loaded: with the person's own
  // settings, read for it. Without them every judgement failed (2026-12-07).
  assert.deepEqual(stores[0], { profile: { settings: { of: "u-q" } } });
  const work = { text: "Add the tracking numbers", platform: "web", chatId: "u-q", folded: false };
  await consider("u-q", work, deps(null));
  assert.equal(work.quick, null, "work goes to the work");
  assert.equal(consider("u-q", { text: "hi", folded: false }, { running: "" }), null, "nothing running, nothing to do");
  const failing = { text: "Is it sent?", platform: "web", chatId: "u-q", folded: false };
  await consider("u-q", failing, { ...deps(null), judge: async () => { throw new Error("timed out"); } });
  assert.equal(failing.quick, null, "no answer in time: it waits for the work as before");
  const quick = read("lib/quick-answer.js");
  assert.match(quick, /Answer only from what the conversation says, never from the work still in progress/);
  assert.match(quick, /Pass on anything that only adds to or changes the work, needs the work's result, or you are not certain of\./);
  assert.match(read("lib/context.js"), /const consider = \(\) => \{ if \(entry\.kind === "text" && !entry\.file && !entry\.place && fold\.waits\(userId, entry\)\) try \{ require\("\.\/quick-answer"\)\.consider\(userId, entry\); \}[^\n]*\n\s+if \(entry && !options\.housekeeping\) \{ if \(entry\.hearing\) entry\.hearing\.then\(consider\); else consider\(\); \}/, "a voice note once heard");
  assert.match(read("lib/context.js"), /if \(entry\?\.quickDone\) await entry\.quickDone\.catch\(\(\) => \{\}\);/, "its own turn waits for the judgement");
});

test("the reply running and the message's own turn know what was answered at once", () => {
  const engine = read("lib/engine.js");
  assert.match(engine, /\[You answered this at once while working: "\$\{e\.answered\}"\. \$\{e\.alsoWork \? "Do what it asks in this work, without answering that part again\." : "Do not answer it again; say otherwise only if your work shows that answer was wrong\."\}\]/);
  assert.match(engine, /\[Closedhand answered at once: "\$\{e\.answered\}"\]/, "kept in the conversation");
  assert.match(engine, /if \(ctx\.quickSaid && !ctx\.quickAlsoWork\) \{\n[\s\S]{0,200}conversation\.push\(\{ role: "user", content: String\(userMessage\) \}, \{ role: "assistant", content: ctx\.quickSaid \}\);/);
  assert.match(engine, /\(opts\.quickNote \? "\\n\\n" \+ opts\.quickNote : ""\)/);
  assert.match(engine, /if \(Array\.isArray\(opts\.refs\) && opts\.refs\.length\) snapshot\.refs = \[\.\.\.opts\.refs\];\n\s+_handedOver\.set\(userId, Date\.now\(\)\);/);
});

test("on WhatsApp the reply comes below, and the tick means answered", () => {
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.match(wa, /markRead\(key\);\n[^\n]*\n[^\n]*\n\s+linesBelow\(\)\.catch\(\(\) => \{\}\);/, "a message sent meanwhile moves the live messages under it");
  assert.match(wa, /if \(event\.toolName === "taken_in" && Array\.isArray\(event\.refs\)\) \{\n\s+for \(const ref of event\.refs\) \{ if \(!keys\.includes\(ref\)\) keys\.push\(ref\); react\(ref, "👀"\); \}/, "taken in: being worked on, and answered with this reply");
  assert.match(wa, /mark\(require\("\.\.\/engine"\)\.handedOverSince\(_ownerUserId, startedAt\) \? "👀" : "✅"\);/, "handed to a task: not answered yet");
  assert.match(wa, /if \(ctx\.foldedIn \|\| \(ctx\.quickSaid && !ctx\.quickAlsoWork\)\) \{ await queuedAsk\(userId, engineText, null, _selfJid, \{\}\); return; \}/, "its own turn leaves its tick alone");
  assert.match(wa, /async function sayAside\(text, ref = null, alsoWork = false\) \{\n\s+await sayInSelfChat\(text\);\n\s+if \(ref && ref\.id\) react\(ref, alsoWork \? "👀" : "✅"\);\n\s+await linesBelow\(\);/);
  assert.match(read("lib/task-delivery.js"), /if \(sent && dest\.platform === "whatsapp_linked" && row\.runtime\?\.request\?\.refs\) \{\n\s+try \{ require\("\.\/platforms\/whatsapp-linked"\)\.markAnswered\(row\.runtime\.request\.refs\); \}/, "a task's answer ticks what it answers");
});
