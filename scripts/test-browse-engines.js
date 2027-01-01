// The sandbox computer has two browsers, both signed in with the person's
// logins: the hidden one (no window: faster, several pages at once, out of
// the way) and the visible one on the Computers tab. Closedhand picks per
// job (lib/browse-engine.js); sites that watch for automation always run
// visible; a site that answers the hidden browser with a check for bots
// moves to the visible one, where a read is done again and an action is
// not; a check that wants a person is handed to the person. Measured on the
// sandbox image: five pages read at once in 3.6 s against 12.5 s one after
// another.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const engines = require("../lib/browse-engine");

const CHECK = { status: 200, url: "https://shop.example.com/", html: "<title>Just a moment...</title>", text: "Checking your browser before accessing the site." };
const FINE = { status: 200, url: "https://shop.example.com/", html: "<title>Shop</title>", text: "A long ordinary page ".repeat(100) };

test("the job decides, sites that watch for automation always run visible, and a follow-up stays put", () => {
  engines._reset();
  assert.equal(engines.choose("u", { action: "outline", url: "https://www.instagram.com/p/AbC/" }), "visible");
  assert.equal(engines.choose("u", { action: "click", url: "https://m.facebook.com/", browser: "headless" }), "visible", "even when asked for the hidden one");
  assert.equal(engines.choose("u", { action: "read_pages", urls: ["https://news.example.com/a"] }), "headless");
  assert.equal(engines.choose("u", { action: "outline", url: "https://tickets.example.com/", browser: "visible" }), "visible", "the person may need to step in");
  engines.ran("u", "visible", "https://tickets.example.com/basket");
  assert.equal(engines.choose("u", { action: "click", ref: 4 }), "visible", "a follow-up stays in the browser the job is in");
  assert.equal(engines.choose("u", { action: "fill_card" }), "visible", "the card goes where the checkout is");
  assert.equal(engines.choose("u", { action: "fill_address" }), "visible", "so does the address");
  assert.equal(engines.carryOver("u", "headless"), "https://tickets.example.com/basket", "a switch picks up on the page the job was on");
  assert.equal(engines.carryOver("u", "visible"), null);
});

test("a check for bots moves the site to the visible browser for the day", () => {
  engines._reset();
  assert.equal(engines.wasStopped(CHECK), true);
  assert.equal(engines.wasStopped({ ...FINE, status: 403 }), true);
  assert.equal(engines.wasStopped(FINE), false);
  engines.moveToVisible("u", "shop.example.com");
  assert.equal(engines.choose("u", { action: "outline", url: "https://shop.example.com/sale" }), "visible");
  assert.equal(engines.choose("other", { action: "outline", url: "https://shop.example.com/sale" }), "headless", "for that person only");
});

test("pages read together in the hidden browser; a stopped one is read again visibly, and one that wants a person says so", async () => {
  engines._reset();
  const calls = [];
  const browse = async (body) => {
    calls.push(body);
    if (body.op === "read_pages") return { result: { pages: body.urls.map((u) => (u.includes("shop") ? { asked: u, url: u, title: "Just a moment...", text: "", probe: CHECK } : { asked: u, url: u, title: "News", text: "story", probe: FINE })) } };
    if (body.step.url.includes("shop")) return { result: { url: body.step.url, title: "Shop", text: "prices", probe: FINE } };
    return { result: { url: body.step.url, title: "Instagram", text: "", probe: { ...CHECK, url: body.step.url } } };
  };
  const out = await engines.readPages("u", ["https://news.example.com/a", "https://shop.example.com/", "https://www.instagram.com/someone/"], browse);
  assert.deepEqual(calls.map((c) => `${c.op}:${c.engine}`), ["read_pages:headless", "step:visible", "step:visible", "step:visible"]);
  // The page that wants a person is handed over the one way every page is,
  // cleared of what is in the way (lib/sign-in-wall.js openForPerson).
  assert.deepEqual(calls.filter((c) => c.step && c.step.action === "clear").map((c) => c.step), [{ action: "clear", url: "https://www.instagram.com/someone/", wait_ms: 2000 }]);
  assert.deepEqual(calls[0].urls, ["https://news.example.com/a", "https://shop.example.com/"], "Instagram never goes to the hidden browser");
  assert.equal(out.pages[0].text, "story");
  assert.equal(out.pages[0].probe, undefined, "the probe stays between the bot and the browser");
  assert.equal(out.pages[1].read_in, "visible");
  assert.equal(out.pages[1].text, "prices");
  assert.match(out.pages[2].needs_person, /www\.instagram\.com wants a person to show they are human\. Ask the person to open the sandbox computer/);
  assert.equal(engines.choose("u", { action: "outline", url: "https://shop.example.com/x" }), "visible", "and the shop stays visible");
});

test("the tool flips a read by itself, never an action, and keeps the probe to itself", () => {
  const handlers = read("lib/tools/handlers.js");
  const browse = handlers.slice(handlers.indexOf('case "sandbox_browse": {'), handlers.indexOf("// --- Background Agents ---"));
  assert.match(browse, /let engine = engines\.choose\(userId, toolInput\);/);
  assert.match(browse, /if \(engine === "headless" && engines\.wasStopped\(parsed\.probe\)\) \{/);
  assert.match(browse, /if \(!onlyReads\) \{[\s\S]{0,200}so nothing was done there\. It runs in the visible browser from now on: do the step again\./);
  assert.match(browse, /answer = await sandboxBrowse\(userId, \{ \.\.\.again, engine: "visible" \}, 60000\);/);
  assert.match(browse, /delete parsed\.probe;/);
  assert.match(browse, /wallet\.fillScript\(secret, require\("\.\.\/browse-engine"\)\.choose\(userId, \{ action: "fill_card" \}\), billing\)/);
  assert.match(browse, /wallet\.addressScript\(address, require\("\.\.\/browse-engine"\)\.choose\(userId, \{ action: "fill_address" \}\)\)/);
  // web_fetch hands what plain fetching cannot read to the browsers.
  assert.match(handlers, /if \(require\("\.\.\/blocked-page"\)\.looksBlocked\(body\)\) \{\n\s*return \(await inBrowser\(\)\) \|\|/);
  assert.match(handlers, /if \(page\.text\.length < 300 && \/<script\/i\.test\(body\)\) \{/);
  // The checkout is read in the browser the paying step runs in.
  assert.match(read("lib/spend-guard.js"), /const engine = engines\.choose\(userId, \{ \.\.\.input, url: url \|\| input\.url \}\);/);
  for (const f of ["lib/engine.js", "lib/agents.js", "lib/automations.js", "lib/scheduling.js"]) assert.match(read(f), /spendGuard\.readCheckout\(userId, \w+\.at, block\.input\)/, f);
});

test("the sandbox starts the hidden browser on demand, looking like the visible one, and copies logins both ways", () => {
  const server = read("sandbox-image/agent/server.js");
  assert.match(server, /if \(engine === "headless"\) await ensureHeadless\(\);/);
  assert.match(server, /visible\["User-Agent"\]\.replace\(\/HeadlessChrome\/g, "Chrome"\)/, "sites are told the same browser, not HeadlessChrome");
  assert.match(server, /Date\.now\(\) - lastHeadlessAt > HEADLESS_IDLE_MS\) \{ stopHeadless\(\);/, "it goes after ten quiet minutes");
  const helper = read("sandbox-image/agent/browser_helper.py");
  assert.match(helper, /def _sync_in\(hidden\):[\s\S]*?hidden\.clear_cookies\(\)/, "a sign-out in the visible browser is a sign-out in the hidden one");
  assert.match(helper, /def _sync_out\(hidden, hosts\):[\s\S]*?_get_browser\("visible"\)\[2\]\.add_cookies\(fresh\)/, "a renewed session goes back");
  assert.match(helper, /cdp\.send\("Network\.setBlockedURLs", \{"urls": _SKIP_WHEN_READING\}\)/, "images are dropped inside Chrome, not queued through Python");
  assert.match(read("lib/wallet.js"), /pw, browser, context = _get_browser\(\$\{JSON\.stringify\(engine === "headless" \? "headless" : "visible"\)\}\)/);
});

// A reply to a refund claim was typed in the hidden browser; the person, told
// it was about to be sent, looked at the visible one and saw an empty box.
test("typing, clicking and pressing keys are done in the visible browser, where the person can watch", () => {
  engines._reset();
  assert.equal(engines.acts({ action: "fill", ref: 3, text: "Hello" }), true);
  assert.equal(engines.acts({ action: "click", ref: 3 }), true);
  assert.equal(engines.acts({ action: "press", key: "Enter" }), true);
  assert.equal(engines.acts({ action: "batch", steps: [{ action: "outline" }, { action: "fill", ref: 2, text: "x" }] }), true);
  for (const action of ["outline", "scrape_text", "screenshot", "extract_data", "read_pages", "wait_for"]) assert.equal(engines.acts({ action }), false, action);
  assert.equal(engines.acts({ action: "batch", steps: [{ action: "outline" }, { action: "scrape_text" }] }), false);

  engines.ran("u", "headless", "https://help.example.com/contact/message/42");
  assert.deepEqual(engines.actsHidden("u", { action: "fill", ref: 7, text: "Hello" }, "headless"), { host: "help.example.com", url: "https://help.example.com/contact/message/42" }, "the page the job was reading");
  assert.deepEqual(engines.actsHidden("u", { action: "click", ref: 1, url: "https://shop.example.com/basket" }, "headless"), { host: "shop.example.com", url: "https://shop.example.com/basket" });
  assert.equal(engines.actsHidden("u", { action: "fill", ref: 7, text: "x" }, "visible"), null, "already where they can watch");
  assert.equal(engines.actsHidden("u", { action: "outline" }, "headless"), null, "reading stays hidden");
  engines.moveToVisible("u", "help.example.com");
  assert.equal(engines.choose("u", { action: "outline", url: "https://help.example.com/contact" }), "visible", "and the site stays visible for the day");

  const handlers = read("lib/tools/handlers.js");
  const at = handlers.indexOf("const moving = engines.actsHidden(");
  assert.ok(at > handlers.indexOf("const engine = engines.choose(userId, toolInput);"), "decided once the browser is chosen");
  assert.ok(at < handlers.indexOf("let answer = await sandboxBrowse(userId, { ...body, engine }, 60000);"), "and before anything is done");
  const block = handlers.slice(at, handlers.indexOf("// A step in the other browser than the last one", at));
  assert.match(block, /engines\.moveToVisible\(userId, moving\.host\);/);
  assert.match(block, /sandboxBrowse\(userId, \{ op: "step", engine: "visible", step: \{ action: "outline", url: moving\.url \} \}, 60000\)/, "the page is opened there and read again: an outline's numbers belong to the browser that made it");
  assert.match(block, /moved_to_visible: `Nothing was done yet\./);
  assert.doesNotMatch(block, /\{ \.\.\.body, engine \}/, "the step itself is not run");
});

test("Watch is offered only for a step the person can see, in a reply, in a task and after a refresh", () => {
  engines._reset();
  const page = "https://tables.example/book";
  assert.equal(engines.shows("u9", { action: "eval_js", url: page, browser: "headless" }), false);
  assert.equal(engines.shows("u9", { action: "read_pages", urls: [page] }), false);
  engines.ran("u9", "headless", page);
  assert.equal(engines.shows("u9", { action: "outline" }), false, "a follow-up in the hidden browser");
  assert.equal(engines.shows("u9", { action: "click", ref: 5 }), true, "a press is done in the visible one");
  assert.equal(engines.shows("u9", { action: "outline", url: page, browser: "visible" }), true);
  assert.equal(engines.shows("u9", { action: "outline", url: "https://www.instagram.com/" }), true);
  assert.match(read("lib/web-chat-ws.js"), /n === "sandbox_browse" && require\("\.\/browse-engine"\)\.shows\(userId, \(inputs \|\| \[\]\)\[i\] \|\| \{\}\)/);
  assert.match(read("lib/agents.js"), /iteration, verification, watched \}, messages \}\);/, "kept with the task, for the page's refresh");
  assert.match(read("webapp/server.js"), /sandbox: \(asked && asked\.kind === "sign_in"\) \|\| !!\(t\.runtime && t\.runtime\.watched\)/);
});

// Asked in the web chat, with it open, the person can watch: the work is on
// the screen from its first step. A whole job ran hidden while the panel
// beside the chat showed a blank tab (2026-12-21).
test("work asked for in the web chat is on the screen from its first step", async () => {
  engines._reset();
  const ctx = require("../lib/context"), ws = require.resolve("../lib/web-chat-ws");
  const was = require.cache[ws];
  let open = true;
  require.cache[ws] = { id: ws, filename: ws, loaded: true, exports: { hasWebChatConnection: () => open } };
  const page = "https://tables.example/book";
  const pick = (input) => engines.choose("w", input);
  try {
    await ctx.runWithInheritedContext(async () => {
      ctx.activePlatform = "web";
      assert.equal(pick({ action: "eval_js", url: page, browser: "headless" }), "visible", "whichever the LLM asked for");
      assert.equal(pick({ action: "outline" }), "visible");
      assert.equal(pick({ action: "read_pages", urls: [page], browser: "headless" }), "headless", "several read at once stay hidden");
      engines.ran("w", "headless", page);
      assert.equal(pick({ action: "outline", browser: "headless" }), "headless", "a job begun hidden keeps its place on the page");
      assert.equal(pick({ action: "outline", url: page }), "visible", "until it opens a page");
      await require("../lib/task-model").withTaskRun({ kind: "automation" }, async () => assert.equal(pick({ action: "outline", url: page }), "headless", "nobody sits in front of a routine"));
      await require("../lib/task-model").withTaskRun({ kind: "agent" }, async () => assert.equal(pick({ action: "outline", url: page }), "visible", "a task they handed over is watched"));
      const questions = require("../lib/open-questions"), asked = questions.add(ctx, "w", { kind: "sign_in", site: "mail.example" });
      assert.equal(pick({ action: "outline", url: page }), "headless", "the page they are signing in on is never taken from under them");
      questions.remove(ctx, "w", asked);
      open = false;
      assert.equal(pick({ action: "outline", url: page }), "headless", "nobody there to watch");
      open = true; ctx.activePlatform = "telegram";
      assert.equal(pick({ action: "outline", url: page }), "headless", "a chat app shows no screen");
    });
  } finally { if (was) require.cache[ws] = was; else delete require.cache[ws]; }
});

// The first press on a page read hidden only opened it in the visible browser
// and had to be given again, a step of the LLM's for nothing.
test("the first press goes ahead when what it presses is there just as it was read", () => {
  const before = { 5: 'button "Find a table"', 6: 'textbox "Name"' }, moved = { 5: 'button "Sat Jan 9"', 6: 'textbox "Name"' };
  const on = (labels) => (ref) => labels[ref] || "";
  const same = (input, now) => engines.stillThere(engines.actsOn(input, on(before)), engines.actsOn(input, on(now)));
  assert.equal(same({ action: "click", ref: 5 }, before), true);
  assert.equal(same({ action: "click", ref: 5 }, moved), false, "another button has its number now");
  assert.equal(same({ action: "batch", steps: [{ action: "fill", ref: 6 }, { action: "outline" }, { action: "click", ref: 5 }] }, before), true);
  assert.equal(same({ action: "batch", steps: [{ action: "fill", ref: 6 }, { action: "click", ref: 5 }] }, moved), false, "every one of them, or none is done");
  assert.equal(same({ action: "press", key: "Enter" }, before), false, "a bare key says nothing of where it lands");
  assert.equal(same({ action: "click", selector: "button" }, before), false);
  const handlers = read("lib/tools/handlers.js");
  assert.ok(handlers.indexOf("const readAs = engines.actsOn(toolInput, labelOf);") < handlers.indexOf('step: { action: "outline", url: moving.url }'), "read before the page is opened again");
  assert.match(handlers, /if \(engines\.stillThere\(readAs, engines\.actsOn\(toolInput, labelOf\)\) && !require\("\.\.\/sign-in-wall"\)\.isSignInPage\(page\)\) \{\n\s+engine = "visible";/);
});

// What the person sees of it: a pointer that glides to what is pressed and
// typed into. Only for show, so nothing of it may stop a step.
test("Closedhand's pointer is drawn on the screen the person can watch, and nowhere else", () => {
  const helper = read("sandbox-image/agent/browser_helper.py");
  assert.match(helper, /_on_screen = engine == "visible"/);
  assert.match(helper, /_point_at\(page, elements\[index\]\)\n\s+elements\[index\]\.scroll_into_view_if_needed\(\)\n\s+try:\n\s+elements\[index\]\.click\(timeout=timeout\)/, "it goes there, then the press is a real one");
  assert.match(helper, /_point_at\(page, at\.locator\(selector\)\.first, along=0\.9\)\n[\s\S]{0,2200}\n\s+at\.click\(selector, timeout=timeout\)\n/);
  assert.match(helper, /_hide_pointer\(page\)\n\s+img = page\.screenshot\(/, "never in a picture for the LLM");
  assert.match(helper, /_hide_pointer\(page\)\n\s+_clear_in_the_way\(page, wait_ms=/, "nor on a page handed to the person");
  assert.match(helper, /'pointer-events': 'none'/);
  assert.match(helper, /attachShadow\(\{ mode: 'closed' \}\)/);
  assert.doesNotMatch(helper.slice(helper.indexOf('_POINTER_JS = r"""'), helper.indexOf("POINTER_STAYS_MS =")), /innerHTML|<style/, "sites that refuse inline markup show it too");
});

// The hidden browser is stopped after ten quiet minutes, and Playwright goes on
// saying it is connected until something is asked of it.
test("a browser that closed while nothing was asked of it is attached to again, not failed on", () => {
  const { spawnSync } = require("node:child_process");
  const script = String.raw`
import sys, types; sys.path.insert(0, 'sandbox-image/agent')
import browser_helper as h
class Context:
    def __init__(s, b): s.b, s.pages = b, []
    def _ask(s):
        if s.b.gone: s.b.told = True; raise RuntimeError('Target page, context or browser has been closed')
    def cookies(s, urls=None): s._ask(); return []
    def clear_cookies(s): s._ask()
    def add_init_script(s, js): pass
class Browser:
    def __init__(s): s.gone = s.told = False; s.contexts = [Context(s)]
    def is_connected(s): return not s.told
    def close(s): pass
made = []
def connect(url, timeout=0): made.append((url, Browser())); return made[-1][1]
pw = types.SimpleNamespace(chromium=types.SimpleNamespace(connect_over_cdp=connect), stop=lambda: None)
api = types.ModuleType('playwright.sync_api'); api.sync_playwright = lambda: types.SimpleNamespace(start=lambda: pw)
sys.modules['playwright'] = types.ModuleType('playwright'); sys.modules['playwright.sync_api'] = api
h._PERSIST = True
first = h._get_browser('headless')[2]
assert h._get_browser('headless')[2] is first and len(made) == 1, 'one connection while it stays open'
first.b.gone = True
again = h._get_browser('headless')[2]
assert again is not first and len(made) == 2, 'a fresh connection to the one running now'
h._sync_in(again)
assert h._get_browser('headless')[2] is again and h._get_browser('visible')[1] is not again.b
print('ok')
`;
  const out = spawnSync("python3", ["-B", "-c", script], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), "ok");
});

// Tabs piled up: a page that failed to open left its blank tab unclaimed and
// the next step opened another. A page drawn late was read empty.
//
// A press that went through, its page still opening when the time ran out, was
// said to have failed: pressed again, two went in the basket (2026-12-23).
test("a press that went through is said to have, though the page it opens is still loading", () => {
  const helper = read("sandbox-image/agent/browser_helper.py");
  const press = helper.slice(helper.indexOf("elements[index].click(timeout=timeout)"), helper.indexOf("page.wait_for_timeout(100)", helper.indexOf("elements[index].click(timeout=timeout)")));
  const went = press.indexOf('if "click action done" in str(e)'), may = press.indexOf('if "performing click action" in str(e)'), not = press.indexOf('"clicked": False');
  assert.ok(went > 0 && went < may && may < not);
  assert.match(press.slice(went, may), /"clicked": True[\s\S]*do not press again/);
  assert.match(press.slice(may, not), /"clicked": None, "error": "It may have been pressed/);
  assert.match(read("lib/tools/handlers.js"), /What was pressed may have gone through\. Open the page again and look/);
});
test("a page that fails to open keeps its tab, blank tabs are closed, and a page drawn late is waited for", () => {
  const { spawnSync } = require("node:child_process");
  const script = String.raw`
import sys, time; sys.path.insert(0, 'sandbox-image/agent')
import browser_helper as h
class Page:
    def __init__(s, url='about:blank', words=()): s.url, s.words, s.name, s.closed, s.waited = url, list(words), None, False, 0
    def bring_to_front(s): pass
    def close(s): s.closed = True; ctx.pages.remove(s)
    def is_closed(s): return s.closed
    def wait_for_timeout(s, ms): s.waited += ms
class Context:
    pages = []
    def new_page(s): p = Page(); s.pages.append(p); return p
ctx = Context()
def ask(page, js, arg=None, timeout=0):
    if js == h._WORDS_JS: return page.words.pop(0) if len(page.words) > 1 else page.words[0]
    if 'childElementCount' in js: return page.name != 'opening'
    if 'window.name =' in js: page.name = page.name or h.TAB_MARKER; return None
    return page.name
def fails(page, url, timeout=0): raise RuntimeError('refused')
h._ask, h._goto, h._PERSIST = ask, fails, True
for i in range(3):
    try: h._page(ctx, 'https://shop.example/')
    except RuntimeError: pass
assert len(ctx.pages) == 1, 'one tab, however often it fails: %d' % len(ctx.pages)
h._goto = lambda page, url, timeout=0: setattr(page, 'url', url)
left, popup, site = Page(), Page(), Page('https://person.example/')
popup.name = 'opening'
ctx.pages += [left, popup, site]
h._page(ctx, 'https://shop.example/'); assert not left.closed, 'not at once: a window may still be opening'
h._blank_since[left] -= 61
h._page(ctx, 'https://shop.example/')
assert left.closed and not popup.closed and not site.closed
late, full, short, never = Page(words=[0, 0, 400]), Page(words=[2000]), Page(words=[40]), Page(words=[0])
h._wait_for_words([late]); assert late.waited == 1250, late.waited
assert late.words == [400]
h._wait_for_words([full]); assert full.waited == 0
h._wait_for_words([short]); assert 0 < short.waited <= 1000, 'a short page is not waited out'
dates = Page(words=[193, 275, 275, 769]); h._wait_for_words([dates]); assert dates.words == [769], 'read before its times were drawn'
h._wait_for_words([Page(words=[275])], 200)
h.WORDS_WAIT_MS = 50; h._wait_for_words([never])
assert h._pace('a' * 40) == 25 and h._pace('a' * 3000) * 3000 <= 3000
print('ok')
`;
  const out = spawnSync("python3", ["-c", script], { cwd: path.join(__dirname, ".."), encoding: "utf8" });
  assert.equal(out.status, 0, out.stderr);
  assert.equal(out.stdout.trim(), "ok");
});

// An order read its basket, asked for "the page" and got another tab's sign-in (2026-12-23).
test("a job that has read one page and opened none is on that page", () => {
  engines._reset?.();
  engines.readOne("reader", "https://shop.example/basket");
  assert.equal(engines.carryOver("reader", "visible"), "https://shop.example/basket");
  engines.ran("reader", "visible", "https://shop.example/checkout");
  assert.equal(engines.carryOver("reader", "visible"), null, "once it has a page of its own, that one");
  const handlers = require("node:fs").readFileSync(require("node:path").join(__dirname, "../lib/tools/handlers.js"), "utf8");
  assert.match(handlers, /pages\.length === 1 && !walled\.length && !pages\[0\]\.error\) engines\.readOne/);
});

// An order's pay button, on the page in the visible browser, was pressed with
// the hidden one named. The question read the page still open there from the
// search before: "Pay at" another shop, with no total.
test("a press with no address of its own is on the page the job has open", () => {
  engines._reset();
  engines.ran("p", "headless", "https://auctions.example/search?q=drops");
  engines.moveToVisible("p", "pets.example");
  engines.ran("p", "visible", "https://pets.example/checkout/order-received/20417/");
  for (const step of [{ action: "click", ref: 31 }, { action: "click", selector: "text=Pay" }, { action: "press", key: "Enter" }, { action: "batch", steps: [{ action: "click", ref: 31 }] }, { action: "eval_js", script: "document.querySelector('[data-ch-ref=\"31\"]').click()" }])
    assert.equal(engines.choose("p", { ...step, browser: "headless" }), "visible", JSON.stringify(step));
  assert.equal(engines.choose("p", { action: "click", url: "https://auctions.example/item/1", browser: "headless" }), "headless", "one that names its page goes there");
  engines.ran("p", "headless", "https://lamps.example/a");
  assert.equal(engines.choose("p", { action: "click", ref: 2, browser: "visible" }), "headless", "a number is the browser's that gave it, and the press moves to the visible one from there");
  assert.ok(engines.actsHidden("p", { action: "click", ref: 2 }, "headless"));
  const guard = read("lib/spend-guard.js");
  assert.match(guard, /if \(!url && !input\.url\) url = engines\.carryOver\(userId, engine\);/, "the question is about the page the step starts on");
});
