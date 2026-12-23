// Each job has its own browser tab and its own memory of the page
// (lib/browser-job.js): a routine opening a page never moves a purchase off
// its checkout, nor does one job's payment check read another's page.
const { test, beforeEach } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const ROOT = path.join(__dirname, "..");
const jobs = require("../lib/browser-job"), engines = require("../lib/browse-engine"), guard = require("../lib/spend-guard"), wallet = require("../lib/wallet");
const { withTaskRun, outsideTask, currentTask } = require("../lib/task-model");
const ctx = require("../lib/context"), questions = require("../lib/open-questions");

const TASK = "11111111-aaaa-4aaa-8aaa-000000000001", ROUTINE = "22222222-bbbb-4bbb-8bbb-000000000002";
const task = (fn, id = TASK) => withTaskRun({ userId: "u", taskId: id, kind: "agent" }, fn);
const routine = (fn, id = ROUTINE) => withTaskRun({ userId: "u", taskId: id, kind: "automation" }, fn);
const SHOP = "https://shop.example/checkout", TABLES = "https://tables.example/book";
const step = (url) => ({ op: "step", engine: "visible", step: { action: "outline", url } });
// A step as lib/sandbox.js sends it and the browse tool notes it.
function browse(url, label) {
  const body = step(url), sent = jobs.withStep("u", body);
  jobs.noteUse("u", body); jobs.stepSent("u", body, sent);
  engines.ran("u", "visible", url); guard.notePage("u", url, "A page"); guard.noteOutline("u", `[1] button "${label}"`);
  return sent;
}
beforeEach(() => { jobs._reset(); engines._reset(); for (const q of [...questions.of(ctx, "u")]) questions.remove(ctx, "u", q); });

test("a routine's page is never the task's, in the tab, the payment check or the numbers", () => {
  const mine = task(() => browse(SHOP, "Pay now")), theirs = routine(() => browse(TABLES, "Search"));
  assert.notEqual(mine.job, theirs.job);
  assert.equal(jobs.withStep("u", step()).job, "", "the chat's own");
  task(() => {
    assert.equal(guard.lastPage("u").url, SHOP);
    assert.equal(guard.refLabel("u", 1), 'button "Pay now"');
    assert.equal(jobs.withStep("u", step()).at, SHOP, "a step that names no page says which it is on");
    assert.equal(jobs.withStep("u", step(TABLES)).at, undefined);
  });
  routine(() => assert.equal(guard.refLabel("u", 1), 'button "Search"'));
  assert.equal(guard.lastPage("u"), null, "and the chat has none");
});

test("a card typed in one job pays in no other", () => {
  task(() => wallet.noteCardFill("u", { id: "c", last4: "4242", brand: "visa", label: "Card" }));
  assert.equal(task(() => wallet.lastCardFill("u")).last4, "4242");
  assert.equal(routine(() => wallet.lastCardFill("u")), null);
  wallet.clearFills("u");
  assert.equal(task(() => wallet.lastCardFill("u")), null, "spent, whichever job it was");
});

test("the tab goes on with the work: chat to task, and back when it is done", () => {
  browse(SHOP, "Pay now");
  assert.equal(jobs.handOver("u", jobs.CHAT, TASK), true);
  assert.equal(guard.lastPage("u"), null);
  const first = task(() => jobs.withStep("u", step()));
  assert.deepEqual([first.was, first.at], ["", SHOP], "the chat's tab is the task's now");
  task(() => { jobs.stepSent("u", step(), first); assert.equal(jobs.withStep("u", step()).was, undefined, "said once"); });
  jobs.ended("u", TASK, { asked: true });
  assert.equal(jobs.withStep("u", step()).was, first.job, "\"pay for it\" is about the page the task ended on");
  assert.equal(guard.lastPage("u").url, SHOP);
});

test("a finished task never replaces a page the chat has opened since; a routine's tab closes", async () => {
  task(() => browse(SHOP, "Pay now")); await new Promise((r) => setTimeout(r, 3)); browse("https://news.example/", "Next");
  jobs.ended("u", TASK, { asked: true });
  assert.equal(guard.lastPage("u").url, "https://news.example/");
  // One the chat opened before the task did its work is the older of the two.
  await new Promise((r) => setTimeout(r, 3));
  task(() => browse(SHOP, "Pay now"));
  jobs.ended("u", TASK, { asked: true });
  assert.equal(guard.lastPage("u").url, SHOP);
  const { job } = routine(() => browse(TABLES, "Search"));
  jobs.ended("u", ROUTINE);
  assert.deepEqual(jobs.withStep("u", step()).done, [job]);
  jobs.stepSent("u", step(), { done: [job] });
  assert.equal(jobs.withStep("u", step()).done, undefined, "said once");
});

test("a routine's tab waits for the answer to its question, and is the chat's from then", () => {
  const { job } = routine(() => browse(SHOP, "Pay now"));
  const q = routine(() => questions.add(ctx, "u", { kind: "spend" }));
  assert.equal(q.browserJob, ROUTINE);
  jobs.ended("u", ROUTINE);
  assert.equal(jobs.withStep("u", step()).done, undefined);
  jobs.handOver("u", q.browserJob, jobs.now());
  assert.equal(jobs.withStep("u", step()).was, job);
  assert.equal(guard.lastPage("u").url, SHOP);
  assert.match(fs.readFileSync(path.join(ROOT, "lib/confirmation.js"), "utf8"), /if \(!isNo && pending\.browserJob && !pending\.isAgent\) jobs\.handOver\(/);
});

test("other jobs stay behind the tab a person is signing in on, until its job goes on", () => {
  const { job } = task(() => browse(SHOP, "Sign in"));
  task(() => jobs.leftForPerson("u"));
  assert.equal(routine(() => jobs.withStep("u", step(TABLES))).behind, job);
  assert.equal(task(() => jobs.withStep("u", step())).behind, undefined);
  task(() => jobs.noteUse("u", { op: "step", step: { action: "sign_in_code" } }));
  assert.equal(routine(() => jobs.withStep("u", step(TABLES))).behind, job, "putting a code in for them is not going on");
  task(() => browse(SHOP, "Pay now"));
  assert.equal(routine(() => jobs.withStep("u", step(TABLES))).behind, undefined);
});

test("what is done for a job outside its run is on its tab, and a run begun inside is its own", async () => {
  await outsideTask(() => jobs.as(TASK, async () => {
    await null;
    assert.equal(jobs.now(), TASK);
    routine(() => assert.equal(jobs.now(), ROUTINE));
  }));
  assert.equal(jobs.now(), jobs.CHAT);
  const wall = fs.readFileSync(path.join(ROOT, "lib/sign-in-wall.js"), "utf8");
  for (const f of ["look(pending.site)", "settle(pending)", "help(pending)"]) assert.ok(wall.includes(`onItsTab(() => ${f})`), f);
  assert.equal((fs.readFileSync(path.join(ROOT, "lib/agents.js"), "utf8").match(/browser-job"\)\.as\(taskId, \(\) => handleInternalTool\(/g) || []).length, 2, "a step held for a yes");
});

test("a routine waits while the person's own work is in the browser, never for ever, and loses no time by it", async () => {
  const log = console.log; console.log = () => {};
  try {
    assert.equal(await routine(() => jobs.stepAside("u", 0, { every: 1 })), 0, "nothing to wait for");
    routine(() => browse(TABLES, "Search"), "another-routine");
    assert.equal(await routine(() => jobs.stepAside("u", 0, { every: 1 })), 0, "nor for another routine");
    task(() => browse(SHOP, "Pay now"));
    let looks = 0;
    const waited = await routine(async () => {
      const before = currentTask().budget.startedAt;
      const ms = await jobs.stepAside("u", 0, { every: 1, sleep: async () => { await new Promise((r) => setTimeout(r, 5)); if (++looks === 3) jobs.ended("u", TASK, { asked: true }); } });
      assert.equal(currentTask().budget.startedAt, before + ms, "given back to its time allowance");
      return ms;
    });
    assert.ok(waited > 0); assert.equal(looks, 3, "on as soon as the task is over");
    task(() => browse(SHOP, "Pay now"));
    assert.equal(await routine(() => jobs.stepAside("u", 10 * 60 * 1000, { every: 1 })), 0, "ten minutes at most in a run");
  } finally { console.log = log; }
  const runner = fs.readFileSync(path.join(ROOT, "lib/automations.js"), "utf8");
  assert.match(runner, /block\.name === "sandbox_browse" && !byHand\) aside \+= await/);
  assert.equal((runner.match(/teamMs [+-] aside/g) || []).length, 2);
});

test("the helper keeps each job to its own tab", () => {
  const script = String.raw`
import sys; sys.path.insert(0, 'sandbox-image/agent')
import browser_helper as h
class Page:
    def __init__(s, url='about:blank', name=''): s.url, s.name, s.closed = url, name, False
    def bring_to_front(s): ctx.front = s
    def close(s): s.closed = True; ctx.pages.remove(s)
    def is_closed(s): return s.closed
class Context:
    pages, front = [], None
    def new_page(s): p = Page(); s.pages.append(p); s.front = p; return p
ctx = Context()
def ask(page, js, arg=None, timeout=0):
    if 'window.name =' in js: page.name = js.split('"')[1]; return None
    return page.name
h._ask = ask
h._goto = lambda page, url, timeout=0: setattr(page, 'url', url)
def on(job, url=None, was=None, at=None, behind=None, done=(), left=()):
    h._job, h._was, h._at, h._behind, h._done, h._left = job, was, at, behind, list(done), list(left)
    return h._page(ctx, url)
theirs = Page('https://person.example/'); ctx.pages.append(theirs)
shop = on('task', 'https://shop.example/basket')
table = on('routine', 'https://tables.example/book')
assert shop is not table and theirs not in (shop, table)
assert on('task') is shop and shop.url == 'https://shop.example/basket', 'still where it was'
assert on('routine', 'https://shop.example/offers') is table and shop.url.endswith('/basket'), 'not the other job\'s tab, even on its site'
shop.name = ''; assert on('routine', 'https://shop.example/x') is table; assert on('task') is shop, 'its mark lost to another site'
assert on('', None, was='task') is shop and shop.name == 'closedhand-bot', 'handed to the chat'
assert on('next', 'https://a.example/', was='') is shop, 'and on to a task'
old, given = on('', 'https://old.example/'), on('done', 'https://given.example/')
assert on('', None, was='done') is given and old.closed and given.name == 'closedhand-bot', 'handed back in place of the chat\'s older one'
assert on('', None, was='done') is given, 'said twice, still that one'
given.close()
ctx.front = shop
new = on('other', 'https://b.example/', behind='next'); assert ctx.front is shop and new is not shop, 'behind the page being signed in on'
on('other', behind='next'); assert ctx.front is shop
on('next', done=['routine', 'next']); assert table.closed and not shop.closed, 'a finished job\'s tab closes, never this one'
new.close(); again = on('other', at='https://b.example/2'); assert again.url == 'https://b.example/2' and again is not shop, 'its page opened again'
shop.url = 'about:blank'; assert on('next', at='https://a.example/1').url == 'https://a.example/1' and theirs.url == 'https://person.example/'
shop.url, shop.name = 'about:blank', 'closedhand-bot'; h._last_tabs.clear(); n = len(ctx.pages)
assert on('late', 'https://c.example/') is shop and len(ctx.pages) == n, 'a blank tab of Closedhand\'s is used before one more'
ctx.pages[:] = [Page('https://travel.example/login')]; h._last_tabs.clear(); left = ['https://travel.example/login']
try: on('order', left=left); assert False, 'took a tab left from before for its own page'
except h.NoPage as e: assert 'Give the url' in str(e) and 'travel.example' in str(e)
assert ctx.pages[0].name == '', 'and never marked it'
basket = on('order', at='https://shop.example/basket', left=left); assert basket is not ctx.pages[0] and basket.url.endswith('/basket')
assert on('trip', 'https://travel.example/search', left=left) is not ctx.pages[0], 'nor for its site'
assert on('asked', 'https://travel.example/login', left=left) is ctx.pages[0], 'only for that very page'
print('ok')
`;
  const out = spawnSync("python3", ["-B", "-c", script], { cwd: ROOT, encoding: "utf8" });
  assert.equal(out.stdout.trim(), "ok", out.stderr);
});
