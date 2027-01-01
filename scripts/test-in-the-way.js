// What stands between Closedhand and a page (a cookie dialog, a nag to turn
// on notifications) is cleared by the browser itself, quickly and without
// the LLM: optional cookies declined, "Not now" to the rest, never a yes.
// It runs on every page Closedhand opens, before each step, and before a
// page is handed to the person. A job once told the person Instagram's
// sign-in page was ready for them while its cookie dialog still covered it.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const { parseHTML } = require("linkedom");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const helper = read("sandbox-image/agent/browser_helper.py");
const START = '_IN_THE_WAY_JS = r"""';
const JS = helper.slice(helper.indexOf(START) + START.length, helper.indexOf('"""', helper.indexOf(START) + START.length));

// The page script run on a page laid out the simple way: everything shows
// unless it or a parent is display:none or hidden, and a box is fixed when
// its style says so. Clicks are recorded, and a ticked box clicked unticks.
function onPage(html, opts = {}, build) {
  const { document, window } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  if (build) build(document);
  const clicked = [];
  const proto = window.HTMLElement.prototype;
  proto.getBoundingClientRect = function () {
    const gone = this.closest('[hidden], [style*="display:none"]');
    return gone ? { width: 0, height: 0 } : { width: 120, height: 30 };
  };
  proto.click = function () {
    clicked.push(this);
    if (this.hasAttribute("checked")) this.removeAttribute("checked");
    if (this.getAttribute("aria-checked") === "true") this.setAttribute("aria-checked", "false");
  };
  const getComputedStyle = (el) => {
    const s = {};
    for (const part of String((el.getAttribute && el.getAttribute("style")) || "").split(";")) {
      const [k, v] = part.split(":").map((x) => x && x.trim());
      if (k) s[k] = v;
    }
    return { position: s.position || "static", display: s.display || "block", visibility: s.visibility || "visible", opacity: s.opacity || "1" };
  };
  const answer = vm.runInNewContext(`(${JS})(opts)`, { document, getComputedStyle, opts });
  const all = (root) => [root, ...Array.from(root.querySelectorAll("*")).flatMap((el) => (el.shadowRoot ? all(el.shadowRoot) : []))];
  const marked = all(document).flatMap((r) => Array.from(r.querySelectorAll("[data-ch-clear]")));
  return { answer: answer ? JSON.parse(JSON.stringify(answer)) : answer, marked: marked.map((el) => el.textContent.trim() || el.getAttribute("aria-label")), document, clicked };
}

// Everything any fixture below led to pressing, to check none of it accepts.
const pressedAnywhere = [];
function pressed(html, opts, build) {
  const r = onPage(html, opts, build);
  // Staying signed in is the one yes, kept apart.
  if (r.answer && r.answer.press && r.answer.kind !== "stay") pressedAnywhere.push(r.answer.press);
  return r;
}

const INSTAGRAM = `
  <div role="dialog"><h2>Allow the use of cookies from Instagram on this browser?</h2>
    <p>We use cookies and similar technologies to help provide and improve content on Meta Products.</p>
    <button>Allow all cookies</button><button>Decline optional cookies</button></div>
  <main><form><input name="username"><input type="password" name="password"><button type="submit">Log in</button></form></main>`;

test("Instagram's cookie dialog over its sign-in page: optional cookies are declined, the sign-in is left", () => {
  const r = pressed(INSTAGRAM);
  assert.equal(r.answer.press, "Decline optional cookies");
  assert.equal(r.answer.kind, "cookies");
  assert.equal(r.answer.step, "decline");
  assert.deepEqual(r.marked, ["Decline optional cookies"], "only the decline button is marked");
});

// Instagram's dialog has sections that open under headings, one of them
// "If you don't allow these cookies": pressed as a decline eight times, the
// dialog stayed (2026-12-08).
test("a section heading that opens part of the dialog is never taken for its answer", () => {
  const r = pressed(`<div role="dialog"><h2>Allow the use of cookies from Instagram on this browser?</h2>
    <p>We use cookies and similar technologies to help provide and improve content on Meta Products.</p>
    <div role="button" aria-expanded="false">If you allow these cookies</div>
    <div role="button" aria-expanded="false">If you don't allow these cookies</div>
    <button>Allow all cookies</button><button>Decline optional cookies</button></div>`);
  assert.equal(r.answer.press, "Decline optional cookies");
  assert.deepEqual(r.marked, ["Decline optional cookies"]);
});

// The real heading has no aria-expanded, and the dialog is drawn afresh on
// every press, so a mark on the element was lost and the heading was pressed
// eight times again (2026-12-09): what was pressed is kept for the page, by
// its words and the dialog's.
test("a dialog drawn afresh on every press: what was pressed is not pressed again, and its real decline is", () => {
  const dialog = `<h2>Allow the use of cookies from Instagram on this browser?</h2>
    <p>We use cookies and similar technologies to help provide and improve content on Meta Products.</p>
    <div role="button">If you allow these cookies</div>
    <div role="button">If you don't allow these cookies</div>
    <button>Allow all cookies</button><button>Decline optional cookies</button>`;
  const first = onPage(`<div role="dialog" id="d">${dialog}</div>`);
  assert.equal(first.answer.press, "If you don't allow these cookies", "the heading reads as a decline once");
  first.document.getElementById("d").innerHTML = dialog; // drawn afresh: no marks left on it
  const look = () => vm.runInNewContext(`(${JS})(opts)`, { document: first.document, getComputedStyle: () => ({ position: "static", display: "block", visibility: "visible", opacity: "1" }), opts: {} });
  assert.equal(look().press, "Decline optional cookies", "then the real decline, not the heading again");
  first.document.getElementById("d").innerHTML = dialog;
  assert.deepEqual({ ...look(), says: undefined }, { stuck: true, kind: "cookies", says: undefined, declined: true }, "still there after both: left, never accepted");
});

// After "Decline optional cookies" Instagram's dialog was still there a moment,
// and "Manage your ad experience in Accounts Center" was pressed (2026-12-09).
test("a dialog still there after its decline is left, never taken into its settings", () => {
  const dialog = `<h2>Allow the use of cookies from Instagram on this browser?</h2>
    <p>We use cookies and similar technologies to help provide and improve content on Meta Products.</p>
    <button>Allow all cookies</button><button>Decline optional cookies</button>
    <div role="button">Manage your ad experience in Accounts Center</div>`;
  const first = onPage(`<div role="dialog" id="d">${dialog}</div>`);
  assert.equal(first.answer.press, "Decline optional cookies");
  const look = () => vm.runInNewContext(`(${JS})(opts)`, { document: first.document, getComputedStyle: () => ({ position: "static", display: "block", visibility: "visible", opacity: "1" }), opts: {} });
  assert.deepEqual({ ...look(), says: undefined }, { stuck: true, kind: "cookies", says: undefined, declined: true });
  // Drawn again in other words after the decline, offering only its settings:
  // the answer is still given, so it is left.
  first.document.getElementById("d").innerHTML = `<p>Choose how Meta uses your information for ads across Meta Products.</p>
    <button>Allow all cookies</button><div role="button">Manage your ad experience in Accounts Center</div>`;
  assert.deepEqual({ ...look(), says: undefined }, { stuck: true, kind: "cookies", says: undefined, declined: true }, "redrawn in other words");
  // A page drawn afresh on a site already declined: the same.
  const fresh = onPage(`<div role="dialog">${dialog.replace("<button>Decline optional cookies</button>", "")}</div>`, { declined: true });
  assert.deepEqual({ ...fresh.answer, says: undefined }, { stuck: true, kind: "cookies", says: undefined, declined: true }, "a fresh page on a declined site");
  // Never declined, the way into the settings is still taken.
  const manage = pressed(`<div role="dialog"><p>We use cookies to improve your experience.</p>
    <button>Accept all</button><button>Manage preferences</button></div>`);
  assert.equal(manage.answer.step, "settings");
});

test("a press that left the dialog there is never made again: the next way is tried, then it is left", () => {
  const page = `<div role="dialog"><p>We use cookies to improve your experience.</p>
    <button>Accept all</button><button>Don't allow</button><button>Reject all</button></div>`;
  const first = onPage(page);
  assert.equal(first.answer.press, "Don't allow");
  // Pressed, and the dialog is still there: the next look, on the same page.
  const again = vm.runInNewContext(`(${JS})(opts)`, { document: first.document, getComputedStyle: () => ({ position: "static", display: "block", visibility: "visible", opacity: "1" }), opts: {} });
  assert.equal(again.press, "Reject all", "the next way to decline");
  const last = vm.runInNewContext(`(${JS})(opts)`, { document: first.document, getComputedStyle: () => ({ position: "static", display: "block", visibility: "visible", opacity: "1" }), opts: {} });
  assert.deepEqual({ ...last, says: undefined }, { stuck: true, kind: "cookies", says: undefined, declined: true }, "every way tried: left, and Accept never pressed");
  assert.match(helper, /"stayed after its optional cookies were declined" if got\.get\("declined"\) else "offers no way to decline"/, "and said so, not that it offers no way to decline");
});

test("the common consent tools and plain banners are declined, in other languages too", () => {
  const onetrust = pressed(`<div id="onetrust-consent-sdk"><div id="onetrust-banner-sdk" style="position:fixed">
    <p>We use cookies to improve your experience and for marketing.</p>
    <button id="onetrust-pc-btn-handler">Cookies Settings</button><button id="onetrust-reject-all-handler">Reject All</button>
    <button id="onetrust-accept-btn-handler">Accept All Cookies</button></div></div><main><p>The shop</p></main>`);
  assert.equal(onetrust.answer.press, "Reject All", "a fixed banner with no dialog role is one too");
  const french = pressed(`<div role="dialog"><p>Nous utilisons des cookies pour mesurer l'audience.</p><button>Tout accepter</button><a href="#">Continuer sans accepter</a></div>`);
  assert.equal(french.answer.press, "Continuer sans accepter");
  const german = pressed(`<div role="dialog"><p>Wir verwenden Cookies und ähnliche Technologien.</p><button>Alle akzeptieren</button><button>Ablehnen</button></div>`);
  assert.equal(german.answer.press, "Ablehnen");
  const essential = pressed(`<div aria-modal="true"><p>This site uses cookies.</p><button>Accept all</button><button>Only allow essential cookies</button></div>`);
  assert.equal(essential.answer.press, "Only allow essential cookies", "\"allow\" with \"only essential\" is the decline");
  const consent = pressed(`<div role="dialog"><p>This site asks for consent to use your data.</p><button>Consent</button><button>Do not consent</button><button>Manage options</button></div>`);
  assert.equal(consent.answer.press, "Do not consent");
});

test("a consent tool drawn inside an open shadow root is found there", () => {
  const r = pressed(`<div id="usercentrics-root"></div><main><p>Shop</p></main>`, {}, (document) => {
    document.getElementById("usercentrics-root").attachShadow({ mode: "open" }).innerHTML =
      `<div role="dialog"><p>We use cookies and similar technologies on our website.</p><button data-testid="uc-accept-all-button">Accept All</button><button data-testid="uc-deny-all-button">Deny</button></div>`;
  });
  assert.equal(r.answer.press, "Deny");
  assert.deepEqual(r.marked, ["Deny"]);
});

test("a frame that holds nothing but the consent dialog is one, but only in a frame", () => {
  const html = `<p>We and our partners use cookies to personalise ads.</p><button title="Reject all">Reject all</button><button>Accept all</button>`;
  assert.equal(pressed(html, { frame: true }).answer.press, "Reject all");
  assert.equal(onPage(html).answer, null, "the same words on a page of its own are the page");
});

test("only Accept and a way into the settings: the settings, then every optional choice off and saved", () => {
  const first = pressed(`<div role="dialog"><p>We value your privacy. We use cookies to personalise content.</p><button>Accept all</button><button>Manage settings</button></div>`);
  assert.equal(first.answer.press, "Manage settings");
  assert.equal(first.answer.step, "settings");
  assert.ok(first.document.querySelector("button[data-ch-tried]"), "tried once, so never twice");
  const again = onPage(first.document.body.innerHTML);
  assert.equal(again.answer.stuck, true, "the settings did not open: nothing else is pressed, least of all Accept");
  assert.deepEqual(again.marked, []);

  const panel = pressed(`<div role="dialog"><h2>Privacy preference centre</h2><p>Choose which cookies we may use.</p>
    <label><input type="checkbox" checked disabled> Strictly necessary</label>
    <label><input type="checkbox" checked> Performance</label>
    <span role="switch" aria-checked="true">Advertising</span>
    <button>Confirm my choices</button></div>`);
  assert.equal(panel.answer.press, "Confirm my choices");
  assert.equal(panel.answer.step, "save");
  assert.equal(panel.document.querySelectorAll("input[checked]").length, 1, "the necessary one, which cannot be turned off, stays");
  assert.ok(panel.document.querySelector("input[disabled][checked]"));
  assert.equal(panel.document.querySelector("[role=switch]").getAttribute("aria-checked"), "false");
});

test("a consent dialog that offers no way to decline is left, never accepted and never closed with its x", () => {
  const ok = onPage(`<div style="position:fixed"><p>This site uses cookies.</p><button>Got it</button></div>`);
  assert.equal(ok.answer.stuck, true);
  assert.deepEqual(ok.marked, []);
  const x = onPage(`<div role="dialog"><p>We use cookies for analytics.</p><button>Accept all</button><button aria-label="Close">×</button></div>`);
  assert.equal(x.answer.stuck, true, "closing it counts as a yes on some sites");
  assert.deepEqual(x.marked, []);
  const leaves = onPage(`<div role="dialog"><p>We use cookies.</p><button>Accept</button><a href="/cookie-policy">Manage settings</a></div>`);
  assert.equal(leaves.answer.stuck, true, "a link to another page is never followed");
});

test("nags are answered Not now, and staying signed in is a yes", () => {
  const notify = pressed(`<div role="dialog"><h2>Turn on Notifications</h2><p>Know right away when people follow you.</p><button>Turn On</button><button>Not Now</button></div>`);
  assert.equal(notify.answer.press, "Not Now");
  assert.equal(notify.answer.kind, "nag");
  // Staying signed in is what the person would choose: the sign-in is not
  // asked for again on the next task (2026-12-09).
  const login = pressed(`<div role="dialog"><h2>Save your login info?</h2><p>We can save your login info on this browser.</p><button>Save info</button><button>Not now</button></div>`);
  assert.equal(login.answer.press, "Save info");
  assert.equal(login.answer.kind, "stay");
  const ms = pressed(`<div role="dialog"><h2>Stay signed in?</h2><p>Do this to reduce the number of times you are asked to sign in.</p><label><input type="checkbox"> Don't show this again</label><button>No</button><button>Yes</button></div>`);
  assert.equal(ms.answer.press, "Yes");
  const trust = pressed(`<div role="dialog"><p>Trust this browser? You won't be asked for a code here again.</p><button>Trust</button><button>Don't trust</button></div>`);
  assert.equal(trust.answer.press, "Trust");
  const notify2 = pressed(`<div role="dialog"><p>Remember this device and turn on notifications?</p><button>Not now</button><button>Turn on</button></div>`);
  assert.equal(notify2.answer.press, "Not now", "no yes on offer for staying in: a nag as before");
  const app = pressed(`<div style="position:fixed"><p>Get the app for the full experience.</p><button>Open</button><button aria-label="Close">×</button></div>`);
  assert.equal(app.answer.press, "Close");
  // Instagram's question is a page of its own, not a dialog over one, and
  // stayed up until the job moved on (2026-12-10).
  const PAGE = `<main><h2>Save your login info?</h2><p>We can save your login info on this browser so you don't need to enter it again.</p><button>Save info</button><button>Not now</button></main><footer><a href="/about">About</a></footer>`;
  const whole = pressed(PAGE);
  assert.deepEqual([whole.answer.press, whole.answer.kind], ["Save info", "stay"]);
  const acting = onPage(PAGE, { keep: "button" });
  assert.equal(acting.answer, null, "a step acting on the page leaves it be");
  assert.equal(acting.document.querySelector("[data-ch-theirs]"), null, "and the page is never marked the task's: every dialog on it would be");
  assert.equal(onPage(PAGE, { mode: "mark" }).document.querySelector("[data-ch-theirs]"), null);
  assert.equal(onPage(`<main><h2>Turn on notifications</h2><p>Know when people follow you.</p><button>Turn on</button><button>Not now</button></main>`).answer, null, "on a page, only the question of staying signed in is answered");
});

test("sign-in forms, the task's own dialogs and ordinary pages are left alone", () => {
  const signIn = onPage(`<div role="dialog"><p>Log in. By continuing you accept our cookie policy.</p><input name="email"><input type="password"><button>Log in</button><button>Accept</button><button aria-label="Close">×</button></div>`);
  assert.equal(signIn.answer, null, "the sign-in is the page itself");
  const card = onPage(`<div role="dialog"><p>Pay securely. We use cookies.</p><input autocomplete="cc-number"><button>Decline</button><button>Pay</button></div>`);
  assert.equal(card.answer, null, "and so is a payment");
  const confirm = onPage(`<div role="dialog"><p>Delete comment?</p><button>Delete</button><button>Cancel</button></div>`);
  assert.equal(confirm.answer, null, "a confirmation the task opened is never cancelled");
  const article = onPage(`<main><h1>Our cookies</h1><p>Reject the cheap butter. Accept no substitutes.</p><button>Reject</button><button>Accept</button></main>`);
  assert.equal(article.answer, null, "words on the page are not a dialog over it");
  const shell = onPage(`<div style="position:fixed"><p>${"An app with a whole page of text in a fixed shell. ".repeat(80)} We use cookies.</p><button>Reject</button><button>Accept</button></div>`);
  assert.equal(shell.answer, null, "a fixed box with a page's worth of text is the page");
  const hidden = onPage(`<div role="dialog" style="display:none"><p>We use cookies.</p><button>Reject all</button><button>Accept all</button></div>`);
  assert.equal(hidden.answer, null, "a dialog that is not showing is not in the way");
});

test("a dialog the step acts in, or that the task opened, is the task's own", () => {
  const html = INSTAGRAM.replace("<button>Allow all cookies</button>", '<button data-ch-ref="7">Allow all cookies</button>');
  const kept = onPage(html, { keep: '[data-ch-ref="7"]' });
  assert.equal(kept.answer, null, "the step acts in it: it is left to the step");
  assert.ok(kept.document.querySelector('[role=dialog][data-ch-theirs]'));
  assert.equal(onPage(kept.document.body.innerHTML).answer, null, "and stays the task's after");
  assert.deepEqual(onPage(html, { keep: 'button:has-text("Allow")' }).answer, { unsure: true }, "named in a way the page cannot look up: left, to be safe");
  const marked = onPage(INSTAGRAM, { mode: "mark" });
  assert.deepEqual(marked.answer, { marked: 1 });
  assert.deepEqual(marked.marked, [], "marking presses nothing");
  assert.equal(onPage(marked.document.body.innerHTML).answer, null);
});

test("nothing pressed anywhere above accepts, but staying signed in", () => {
  assert.ok(pressedAnywhere.length >= 12, pressedAnywhere.join(", "));
  for (const p of pressedAnywhere) {
    assert.doesNotMatch(p, /^(accept|allow|agree|got it|ok|okay|yes|consent|continue|save info|turn on)\b/i, p);
    assert.doesNotMatch(p, /\b(accept|allow) all\b|akzeptieren|tout accepter/i, p);
  }
});

// The sweep itself, on pages and frames that answer as told: it asks every
// web frame, presses with a real click, stops at four presses, waits for a
// late dialog only as long as it is given, and says what it cleared.
const PY = String.raw`
import sys, json
sys.path.insert(0, 'sandbox-image/agent')
import browser_helper as h
clock = [1000.0]
h.time.time = lambda: clock[0]

class Loc:
    def __init__(s, frame): s.frame = frame
    @property
    def first(s): return s
    def click(s, timeout=None):
        if s.frame.fail or s.frame.busy: raise RuntimeError('covered')
        s.frame.clicks += 1
    def dispatch_event(s, kind, timeout=None):
        if s.frame.fail: raise RuntimeError('gone')
        s.frame.clicks += 1

class Root:
    def __init__(s, frame): s.frame = frame
    def evaluate(s, js, arg=None, timeout=None):
        f = s.frame
        f.timeouts.append(timeout)
        if 'chTried.delete' in js:
            f.untried.append(arg)
            return True
        if f.hangs:
            clock[0] += timeout / 1000.0
            raise TimeoutError('never answered')
        f.asked.append(arg)
        a = f.answers.pop(0) if f.answers else None
        return a() if callable(a) else a

class Frame:
    def __init__(s, url, answers=(), fail=False, detached=False, busy=False, hangs=False):
        s.url, s.answers, s.fail, s.detached, s.clicks, s.asked = url, list(answers), fail, detached, 0, []
        s.busy, s.hangs, s.untried, s.timeouts = busy, hangs, [], []
    def is_detached(s): return s.detached
    def locator(s, sel):
        if sel == ':root': return Root(s)
        assert sel == '[data-ch-clear]', sel
        return Loc(s)

class Page:
    def __init__(s, url, main, others=()):
        s.url, s.main_frame, s.frames, s.waited = url, main, [main] + list(others), 0
    def on(s, what, fn): pass
    def remove_listener(s, what, fn): pass
    def wait_for_timeout(s, ms):
        s.waited += ms
        clock[0] += ms / 1000.0

PRESS = {'press': 'Reject all', 'kind': 'cookies', 'step': 'decline'}
out = {}

h._fresh_request()
main = Frame('https://www.shop.example.com/')
cmp = Frame('https://cmp.example.net/message', [PRESS])
ext = Frame('chrome-extension://abc/page.html', [PRESS])
gone = Frame('https://cmp.example.net/old', [PRESS], detached=True)
h._clear_in_the_way(Page('https://www.shop.example.com/', main, [ext, gone, cmp]))
out['frame'] = {'cleared': list(h._cleared), 'main_clicks': main.clicks, 'cmp_clicks': cmp.clicks,
                'main_arg': main.asked[0], 'cmp_arg': cmp.asked[0], 'ext_asked': len(ext.asked), 'gone_asked': len(gone.asked)}

h._fresh_request()
again = Frame('https://shop.example.com/other')
h._clear_in_the_way(Page('https://shop.example.com/other', again))
out['remembered'] = {'declined_on': sorted(h._declined_on), 'arg': again.asked[0]}

h._fresh_request()
always = Frame('https://www.shop.example.com/', [lambda: dict(PRESS)] * 50)
h._clear_in_the_way(Page('https://www.shop.example.com/', always), wait_ms=5000)
out['cap'] = always.clicks

h._fresh_request()
quiet = Frame('https://news.example.org/')
p = Page('https://news.example.org/', quiet)
h._clear_in_the_way(p, wait_ms=2000)
out['bounded'] = {'waited': p.waited, 'asked': len(quiet.asked)}
quiet0 = Frame('https://news.example.org/')
p0 = Page('https://news.example.org/', quiet0)
h._clear_in_the_way(p0)
out['no_wait'] = {'waited': p0.waited, 'asked': len(quiet0.asked)}

h._fresh_request()
late = Frame('https://www.shop.example.com/', [None, None, None, PRESS])
pl = Page('https://www.shop.example.com/', late)
h._clear_in_the_way(pl, wait_ms=2000)
out['late'] = {'clicks': late.clicks, 'waited': pl.waited}

h._fresh_request()
STUCK = {'stuck': True, 'kind': 'cookies', 'says': 'This site uses cookies. Got it'}
stuck = Frame('https://www.bakery.example.com/', [STUCK] * 10)
ps = Page('https://www.bakery.example.com/', stuck)
h._clear_in_the_way(ps)
h._clear_in_the_way(ps)
out['stuck'] = {'left': list(h._left), 'clicks': stuck.clicks, 'answer': h._with_cleared({})}

h._fresh_request()
unsure = Frame('https://www.shop.example.com/', [{'unsure': True}])
behind = Frame('https://cmp.example.net/message', [PRESS])
h._clear_in_the_way(Page('https://www.shop.example.com/', unsure, [behind]), keep='button:has-text("x")')
out['unsure'] = {'clicks': behind.clicks, 'asked': len(behind.asked), 'keep': unsure.asked[0]['keep']}

h._fresh_request()
SAYS = dict(PRESS, says='We use cookies')
covered = Frame('https://www.shop.example.com/', [SAYS, SAYS], fail=True)
h._clear_in_the_way(Page('https://www.shop.example.com/', covered))
out['covered'] = {'cleared': list(h._cleared), 'asked': len(covered.asked), 'untried': covered.untried}

h._fresh_request()
busy = Frame('https://www.news.example.org/', [SAYS], busy=True)
h._clear_in_the_way(Page('https://www.news.example.org/', busy))
out['busy'] = {'cleared': list(h._cleared), 'clicks': busy.clicks, 'untried': busy.untried}

# Frames that never answer (ads that never load): each look is bounded, and
# so are all of them together; the page itself is always asked.
h._fresh_request()
start = clock[0]
quiet_main = Frame('https://www.news.example.org/')
hung = [Frame('https://ads.example.net/slot%d' % i, hangs=True) for i in range(8)]
late_cmp = Frame('https://cmp.example.net/message', [PRESS])
h._clear_in_the_way(Page('https://www.news.example.org/', quiet_main, hung + [late_cmp]))
out['hung'] = {'main_asked': len(quiet_main.asked), 'hung_asked': sum(len(f.timeouts) for f in hung),
               'cmp_asked': len(late_cmp.asked), 'took': clock[0] - start, 'timeouts': sorted(set(t for f in hung for t in f.timeouts))}

# Around each step: cleared first (keeping the dialog the step acts in), and
# after a step that acted, cleared on a new page or marked as the task's own.
calls = []
h._clear_in_the_way = lambda page, wait_ms=0, keep=None: calls.append(['clear', keep])
h._in_the_way = lambda page, mode='find', keep=None: calls.append([mode])
def fake_do(page, context, step):
    calls.append(['do', step['action']])
    if step.get('goes'): page.url = 'https://www.shop.example.com/next'
    return {}
h._do = fake_do
steps = {}
for name, st in [('click_same', {'action': 'click', 'ref': 7}), ('click_away', {'action': 'click', 'ref': 3, 'goes': True}),
                 ('outline', {'action': 'outline'}), ('clear', {'action': 'clear'}),
                 ('fill_submit', {'action': 'fill', 'selector': '#q', 'text': 'x', 'submit': True}),
                 ('fill', {'action': 'fill', 'selector': '#q', 'text': 'x'})]:
    del calls[:]
    h._step(Page('https://www.shop.example.com/', Frame('https://www.shop.example.com/')), None, st)
    steps[name] = list(calls)
out['steps'] = steps
print(json.dumps(out))
`;

test("the sweep asks every web frame, presses with a real click, stops at four, and waits only as long as it is given", () => {
  const run = spawnSync("python3", ["-c", PY], { cwd: ROOT, encoding: "utf8", env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const out = JSON.parse(run.stdout.trim().split("\n").pop());

  assert.deepEqual(out.frame.cleared, [{ kind: "cookies", pressed: "Reject all", host: "shop.example.com" }], "cleared in the consent tool's own frame, named by the page's site");
  assert.equal(out.frame.cmp_clicks, 1);
  assert.equal(out.frame.main_clicks, 0);
  assert.deepEqual(out.frame.main_arg, { mode: "find", keep: null, frame: false, declined: false });
  assert.deepEqual(out.frame.cmp_arg, { mode: "find", keep: null, frame: true, declined: false });
  assert.deepEqual(out.remembered, { declined_on: ["shop.example.com"], arg: { mode: "find", keep: null, frame: false, declined: true } }, "a site declined stays declined for the browser's life, on every page of it");
  assert.equal(out.frame.ext_asked, 0, "a frame that is not a web page is never asked");
  assert.equal(out.frame.gone_asked, 0, "nor one already gone");

  assert.equal(out.cap, 4, "at most four presses");
  assert.ok(out.bounded.waited >= 2000 && out.bounded.waited <= 2250, `waited ${out.bounded.waited}ms for a late dialog, as given`);
  assert.deepEqual(out.no_wait, { waited: 0, asked: 1 }, "with no time given, one look and on");
  assert.equal(out.late.clicks, 1, "a dialog that shows late, within the time, is cleared");
  assert.ok(out.late.waited < 2000, "and the rest of the time is not waited out");

  assert.equal(out.stuck.clicks, 0);
  assert.equal(out.stuck.left.length, 1, "said once per page, not on every step");
  assert.match(out.stuck.left[0], /^A cookie dialog on bakery\.example\.com offers no way to decline, so it was left unanswered: Closedhand never accepts optional cookies\.$/);
  assert.equal(out.stuck.answer.in_the_way, out.stuck.left[0]);
  assert.deepEqual(out.unsure, { clicks: 0, asked: 0, keep: 'button:has-text("x")' }, "unsure what the step acts in: nothing pressed anywhere");
  assert.deepEqual(out.covered, { cleared: [], asked: 1, untried: ["Reject all|We use cookies"] }, "a press that cannot land is left for the next step, and not counted as tried");
  assert.deepEqual(out.busy, { cleared: [{ kind: "cookies", pressed: "Reject all", host: "news.example.org" }], clicks: 1, untried: [] }, "a real click that cannot land is the button's own click instead");
  assert.equal(out.hung.main_asked, 1, "the page itself is always asked");
  assert.deepEqual(out.hung.timeouts, [1500], "each look into a frame waits at most a moment and a half");
  assert.ok(out.hung.hung_asked >= 2 && out.hung.hung_asked <= 3, `frames that never answer are asked only within the look's time (${out.hung.hung_asked})`);
  assert.ok(out.hung.took <= 6, `one look costs seconds, never the step's minute (${out.hung.took}s)`);

  assert.deepEqual(out.steps.click_same, [["clear", '[data-ch-ref="7"]'], ["do", "click"], ["mark"]], "a dialog the click opened on the same page is the task's own");
  assert.deepEqual(out.steps.click_away, [["clear", '[data-ch-ref="3"]'], ["do", "click"], ["clear", null]], "a new page is cleared before its outline");
  assert.deepEqual(out.steps.outline, [["clear", null], ["do", "outline"]]);
  assert.deepEqual(out.steps.clear, [["do", "clear"]], "the clear step does its own clearing, with its wait");
  assert.deepEqual(out.steps.fill_submit, [["clear", "#q"], ["do", "fill"], ["mark"]]);
  assert.deepEqual(out.steps.fill, [["clear", "#q"], ["do", "fill"]]);
});

test("it runs on every page opened, around every step, and before every handoff, and is logged", () => {
  assert.match(helper, /def _goto\(page, url, timeout=30000\):[\s\S]*?_mark\(page\)\n[\s\S]{0,300}?    _clear_in_the_way\(page\)\n/, "every page Closedhand opens");
  assert.match(helper, /out = _with_outline\(page, _step\(page, context, step\), step\)\n\s+return _hidden_end\(engine, context, page, hosts, _with_cleared\(out\)/, "a single step");
  assert.match(helper, /res = _step\(page, context, step, last=i == len\(steps\) - 1\)/, "each step of a batch");
  assert.equal((helper.match(/_hidden_end\(engine, context, page, hosts, _with_cleared\((?:\{|out\))/g) || []).length, 3, "a step's answer and both of a batch's say what was cleared");
  assert.equal((helper.match(/_fresh_request\(\)\n/g) || []).length, 3, "a step, a batch and settling a site's tabs each start afresh");
  assert.match(helper, /if action == "clear":\n[\s\S]{0,300}_clear_in_the_way\(page, wait_ms=min\(int\(step\.get\("wait_ms"\) or HANDOFF_WAIT_MS\), 5000\)\)/);
  assert.match(helper, /^IN_THE_WAY_PRESSES = 4$/m);

  const wall = read("lib/sign-in-wall.js");
  assert.match(wall, /step: \{ action: "clear", url: String\(url\), wait_ms: 2000 \}/, "the page handed to the person is cleared first");
  assert.match(wall, /console\.log\(`\[sign-in\] before handing \$\{site \|\| "the page"\} over: \$\{cleared\}`\)/);
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /parsed\.needs_person = engines\.needsPerson\(host\);\n\s+await require\("\.\.\/sign-in-wall"\)\.openForPerson\(userId, /, "a check that wants a person is handed over the same way");
  assert.match(read("lib/browse-engine.js"), /page\.needs_person = needsPerson\(hostOf\(r\.url \|\| u\)\);\n\s+await require\("\.\/sign-in-wall"\)\.openForPerson\(userId, r\.url \|\| u, browse\);/);
  assert.equal((handlers.match(/if \(cleared\) console\.log\(`\[browse\] cleared \$\{cleared\}`\);/g) || []).length, 2);

  const { clearedLine } = require("../lib/browse-engine");
  assert.equal(clearedLine({ cleared: [{ kind: "cookies", pressed: "Decline optional cookies", host: "instagram.com" }, { kind: "nag", pressed: "Not Now", host: "instagram.com" }] }),
    'cookies on instagram.com: "Decline optional cookies"; a pop-up on instagram.com: "Not Now"');
  assert.equal(clearedLine({ cleared: [{ kind: "stay", pressed: "Save info", host: "instagram.com" }] }), 'staying signed in on instagram.com: "Save info"');
  assert.equal(clearedLine({ in_the_way: "A cookie dialog ..." }), "left a cookie dialog with no way to decline");
  assert.equal(clearedLine({ url: "https://news.example.org/" }), null, "nothing cleared, nothing said");
});
