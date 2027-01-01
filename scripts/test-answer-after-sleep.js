// An answer that finishes as the computer sleeps or the chat app is out of
// reach still arrives, says why it is late, and takes its progress message
// with it. One once stayed "Thinking it through to write your answer…" for
// hours after its task was done (2026-12-29).
// Run: node --test scripts/test-answer-after-sleep.js
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const wa = read("lib/platforms/whatsapp-linked.js");
const from = (start, end) => { const i = wa.indexOf(start); return wa.slice(i, wa.indexOf(end, i) + end.length); };

test("a send refused on a closed connection says nothing left; any other failure does not", async () => {
  const box = { Error };
  vm.runInNewContext(from("function sayingUnsent(", "\n}\n") + "this.sayingUnsent = sayingUnsent;", box);
  const says = async (thrown) => { try { await box.sayingUnsent(async () => { throw thrown; })(); } catch (e) { return !!e.notSent; } };
  assert.equal(await says(new Error("Connection Closed")), true);
  assert.equal(await says(new Error("Connection was lost")), true);
  assert.equal(await says(1006), true, "a bare close code");
  assert.equal(await says(new Error("Timed Out")), false, "it may have gone");
  assert.equal(await box.sayingUnsent(async (a, b) => a + b)(1, 2), 3);
  assert.match(wa, /sock\.sendMessage = sayingUnsent\(sock\.sendMessage\);/);
  assert.match(wa, /catch \(e\) \{ if \(last\) e\.notSent = false; throw e; \}/, "half a long message out is not sent again");
});

test("after a sleep, what goes out by itself waits until WhatsApp is heard from", async () => {
  const box = { Date, setTimeout: (fn) => setTimeout(fn, 1), Promise, Error, Object };
  vm.runInNewContext("let _open = true;" + from("const AFTER_WAKE_MS", "\n}\n").replace("45 * 1000", "40") + from("function notConnected()", "\n}\n")
    + "this.settled = settled; this.sure = sure; this.wake = () => { _unsure = _open; };", box);
  await box.settled();
  box.wake();
  await assert.rejects(box.settled(), (e) => e.notSent === true, "not heard from: it can go later");
  box.wake();
  const going = box.settled();
  setTimeout(box.sure, 5);
  await going;
  assert.match(wa, /onWake\(\(\) => \{ _unsure = _open; \}\)/);
  assert.match(wa, /const sentFromElsewhere = [^\n]*settled\(\)\.then/);
});

function table(rows) {
  const saved = [];
  const q = { filters: [] };
  const db = { saved, from: (name) => {
    let change = null; const f = [];
    const o = { select: () => o, not: (k) => (f.push((r) => r[k] != null), o), in: (k, v) => (f.push((r) => v.includes(r[k])), o), eq: (k, v) => (f.push((r) => r[k] === v), o), limit: () => o,
      update: (v) => ((change = v), o), insert: (v) => ((change = null), (o.insert_ = v), o),
      then: (ok) => {
        if (o.insert_) { const had = rows.find((r) => r.task_id === o.insert_.task_id); if (!had) rows.push({ status: "pending", ...o.insert_ }); return Promise.resolve(ok({ error: had ? { code: "23505" } : null })); }
        const hit = rows.filter((r) => f.every((x) => x(r)));
        if (change) for (const r of hit) Object.assign(r, change);
        return Promise.resolve(ok({ data: hit.map((r) => ({ ...r })), error: null }));
      } };
    return o;
  } };
  return db;
}

test("an answer that could not go is sent when its app is back, saying when it was finished and why it is late", async () => {
  const { deliverOnce, lateNote } = require("../lib/task-delivery");
  const store = { location: { timezone: "Europe/London" } };
  const row = { completed_at: "2026-03-10T17:19:00Z" };
  const at = (t) => Date.parse(`2026-03-10T${t}:00Z`);
  assert.equal(lateNote(row, "whatsapp_linked", store, at("17:24")), "", "a few minutes is not late");
  const late = lateNote(row, "whatsapp_linked", store, at("19:40"));
  assert.match(late, /^_Finished Tuesday 10 March at 17:19, while Closedhand couldn't reach WhatsApp\._$/);
  const db = table([]), out = [];
  const info = { table: "agent_tasks", id: "t1", userId: "u", platform: "whatsapp_linked", chatId: "c", message: "The invoice is ready." };
  await deliverOnce(db, info, async () => { throw Object.assign(new Error("Connection Closed"), { notSent: true }); });
  const sent = await deliverOnce(db, { ...info, message: "", late }, async (p, c, m) => { out.push(m); return "id"; });
  assert.deepEqual(out, [`${late}\n\nThe invoice is ready.`]);
  assert.equal(sent, out[0], "what the conversation keeps is what was sent");
  await deliverOnce(db, { ...info, message: "", late }, async () => out.push("again"));
  assert.equal(out.length, 1, "once");
  const first = [];
  await deliverOnce(table([]), { ...info, late }, async (p, c, m) => { first.push(m); return "id"; });
  assert.deepEqual(first, ["The invoice is ready."], "one that was never held says nothing");
});

test("a progress message that could not be taken away stays on record, and goes once the app is back", async () => {
  const kept = [];
  let offline = true; const chat = new Set(["m1"]);
  const stub = (rel, exports) => { const p = require.resolve(rel); require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
  stub("../lib/agents-store", { updateTask: async (id, u) => { kept.push([id, u.chat_line, require("../lib/task-model").currentTask()?.taskId]); } });
  const remove = async (id) => { if (offline) throw Object.assign(new Error("x"), { notSent: true }); chat.delete(id); };
  stub("../lib/platforms/whatsapp-linked", { removeLinkedMessage: remove });
  const taskLine = require("../lib/task-line");
  const line = require("../lib/live-message").create({ send: async () => "m1", edit: async () => {}, remove, gap: 0 });
  line.step("Reading");
  await new Promise((r) => setTimeout(r, 20));
  taskLine.carryOn("t1", line);
  await taskLine.start("t1", "whatsapp_linked", "self", null);
  // The answer lands from inside the task, which has ended: still recorded.
  await require("../lib/task-model").withTaskRun({ taskId: "t1", leaseOwner: "o" }, () => taskLine.gone({ id: "t1", platform: "whatsapp_linked", chat_id: "self" }));
  assert.deepEqual(kept.at(-1), ["t1", { ids: ["m1"] }, undefined]);
  const now = new Date().toISOString();
  const row = (id, over) => ({ id, platform: "whatsapp_linked", chat_id: "self", chat_line: { ids: ["m1"] }, status: "partial", delivery_status: "sent", completed_at: now, ...over });
  const saves = kept.length;
  await taskLine.sweep(table([row("t1")]));
  assert.equal(kept.length, saves, "still out of reach: nothing to write");
  offline = false;
  await taskLine.sweep(table([row("busy", { status: "running" }), row("due", { delivery_status: "waiting" }), row("old", { completed_at: "2026-01-01T00:00:00Z" })]));
  assert.ok(chat.has("m1"), "a task still going, an answer still to come and an old one are left");
  await taskLine.sweep(table([row("t1")]));
  assert.equal(chat.size, 0);
  assert.deepEqual(kept.at(-1).slice(0, 2), ["t1", null]);
  assert.match(read("lib/task-delivery.js"), /require\("\.\/task-line"\)\.sweep\(db\)/);
});

test("time asleep does not count against a task", async () => {
  const watch = require("../lib/sleep-watch"), model = require("../lib/task-model");
  const budget = model.makeBudget({ startedAt: 1000 });
  const t0 = Date.now();
  watch.tick(t0);
  await model.withTaskRun({ budget }, async () => {
    watch.tick(t0 + 900000);
    assert.equal(budget.startedAt, 901000);
    assert.equal(model.sleptMs(), 900000);
    // A run inside it shares the budget: given back once.
    await model.withTaskRun({ kind: "worker" }, async () => { watch.tick(t0 + 1000000); });
    assert.equal(budget.startedAt, 1001000);
  });
  watch.tick(t0 + 2000000);
  assert.equal(budget.startedAt, 1001000, "one that has ended is left");
  watch.tick(Date.now());
  // A step's own limit moves on with it.
  const src = read("lib/agents.js"), at = src.indexOf("function withinAllowance(");
  const _withinAllowance = new Function(`${src.slice(at, src.indexOf("\n}\n", at) + 2)}; return withinAllowance;`)();
  let slept = 0;
  const began = Date.now();
  setTimeout(() => { slept = 60; }, 5);
  const out = await _withinAllowance(() => new Promise(() => {}), () => began + 20 + slept);
  assert.match(out.error, /time allowance/);
  assert.ok(Date.now() - began >= 75);
});
