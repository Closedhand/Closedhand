"""Browser helper — web automation for sandbox containers.

Attaches to the ALREADY-RUNNING Chrome (the one visible over VNC) via CDP
on localhost:9222. One browser, one profile: the bot shares the user's
logins and the user watches bot actions live on the VNC desktop.

Reading and acting both go through the live page itself, never screenshots and
coordinates. outline() lists what is on the page with a number on everything a
person could act on, and a step acts on a number (ref) or a CSS selector.
Screenshots are only for when the model needs to see how a page looks.

The sandbox agent runs this as one lasting process (python -m browser_helper
serve) that keeps its connection to Chrome between steps; imported on its own,
each call connects and disconnects as before.

Usage:
    from browser_helper import screenshot, scrape_text, extract_data
    from browser_helper import click, fill, press, eval_js, wait_for

    screenshot("https://example.com")
    click("button.submit")
    fill("textarea[name=comment]", "nice shot", submit=True)
"""

import base64
import re
import json
import time
import weakref
from urllib.parse import parse_qs, urlparse

import os

# The visible Chrome (the one the person watches on the Computers tab) listens
# on 9222 in the container; the desktop app says where its own is. The hidden
# one is a second Chrome with no window that the sandbox agent starts when a
# step wants it (sandbox-image/agent/server.js).
CDP_URL = os.environ.get("CDP_URL", "http://localhost:9222")
CDP_URLS = {"visible": CDP_URL, "headless": os.environ.get("HEADLESS_CDP_URL", "http://localhost:9223")}

# The bot's tab is marked in the page itself, so it is found again whether the
# connection was kept (serve) or made fresh for a one-off call.
TAB_MARKER = "closedhand-bot"
# The pages Closedhand's tab can be (_page).
_OURS = re.compile(r"^(https?:|about:blank)")
# The largest file a download keeps.
DOWNLOAD_MAX_BYTES = 25 * 1000 * 1000
# What one sweep may press (_clear_in_the_way): a consent dialog, its second
# layer and a nag behind it, never a runaway.
IN_THE_WAY_PRESSES = 4
# How long the sweep before a page is handed to the person waits for a
# dialog that is late to show.
HANDOFF_WAIT_MS = 2000
# How long one look into a page or frame Closedhand did not ask for may take
# (_ask), and all the frames of one look together (_in_the_way).
ASK_MS = 1500
FRAMES_MS = 4000

# Set by serve(): connections are kept between requests instead of closed,
# one per browser, on one Playwright.
_PERSIST = False
_pw = None
_browsers = {}
# The tab Closedhand last drove, by the browser's own handle (_page): a sign-in
# the person does there can pass through another site, which clears the
# window.name mark, and the next step opened a new tab instead of going on in
# that one, again at every step after (2026-12-09). One per browser.
_last_tabs = {}
# Whose step this is (lib/browser-job.js): each job of Closedhand's drives a tab
# of its own, marked with its name. They shared one, and a purchase came back
# from its sign-in to a page a routine had opened there (2026-12-22). _job: ""
# is the chat. _was: the job its tab was before. _done: jobs whose tabs can go.
# _at: the page it is on, for a tab that has gone. _behind: the job on whose tab
# a person is signing in, so this one stays behind it.
_job = os.environ.get("CH_BROWSER_JOB") or ""
_was = os.environ.get("CH_BROWSER_WAS")
_done = []
_at = None
_behind = None
_left = []
# Browsers that could not be attached to, for the agent to look into
# (server.js freeStuckTabs).
_unreached = []
# Whether this request runs where the person can see it (_hidden_start), and
# where Closedhand's pointer last was on that screen (_point).
_on_screen = False
_pointer_at = None
# Blank tabs in the visible browser, and since when (_tidy).
_blank_since = {}
BLANK_FOR_S = 60
# How long pages drawn by their own scripts are given to say something.
WORDS_WAIT_MS = 4000
WORDS_ENOUGH = 1500  # characters: a page's worth, read without waiting for more

# The sandbox computer holds no passkeys, and no phone can reach it to lend
# one, so a site asking for a passkey put up the browser's own dialog, which
# nothing in the page can press: the sign-in stopped there until the person
# pressed Cancel themselves (2026-12-09). Asked, the browser now answers at
# once as Cancel would, and the site shows its other ways (a code by WhatsApp
# or email), which lib/sign-in-codes.js can take from there.
_NO_PASSKEYS_JS = r"""
(() => {
  try {
    const refuse = () => Promise.reject(new DOMException('No passkeys on this computer.', 'NotAllowedError'));
    const c = navigator.credentials;
    if (c && c.get && c.create) {
      const get = c.get.bind(c), create = c.create.bind(c);
      c.get = (o) => (o && o.publicKey ? refuse() : get(o));
      c.create = (o) => (o && o.publicKey ? refuse() : create(o));
    }
    const P = window.PublicKeyCredential;
    if (P) {
      P.isUserVerifyingPlatformAuthenticatorAvailable = () => Promise.resolve(false);
      if (P.isConditionalMediationAvailable) P.isConditionalMediationAvailable = () => Promise.resolve(false);
    }
  } catch (e) {}
})();
"""
_no_passkeys_in = set()


def _no_passkeys(context):
    """Every page of the browser, from its next load, refuses passkeys
    (_NO_PASSKEYS_JS); once per connection."""
    if id(context) in _no_passkeys_in:
        return
    try:
        context.add_init_script(_NO_PASSKEYS_JS)
        _no_passkeys_in.add(id(context))
    except Exception:
        pass


def _drop(engine=None):
    """Forget kept connections, one browser's or all; the next request makes
    fresh ones."""
    global _pw
    for e in ([engine] if engine else list(_browsers)):
        b = _browsers.pop(e, None)
        if b:
            try:
                b.close()
            except Exception:
                pass
    if engine is None and _pw:
        try:
            _pw.stop()
        except Exception:
            pass
        _pw = None


def _release(pw, browser):
    """A one-off call disconnects; the serving process keeps the connection."""
    if _PERSIST:
        return
    browser.close()
    pw.stop()


def _get_browser(engine="visible"):
    """Connect to a running Chrome over CDP. Returns (playwright, browser, context).

    While serving, each browser's connection is made once and reused for as
    long as Chrome keeps it open, with the context picked afresh each time.

    Context choice matters: the whole point of attaching over CDP is to inherit
    the user's logged-in session. browser.new_context() would create a fresh,
    cookie-less context, so a page opened in it looks signed out even though
    the visible window is signed in. Prefer the context with the most pages
    (the real window the user is using) and never silently fall back to an
    empty one.
    """
    global _pw
    if _PERSIST and engine in _browsers:
        b = _browsers[engine]
        try:
            contexts = list(b.contexts) if b.is_connected() else []
            if contexts:
                context = max(contexts, key=lambda c: len(c.pages))
                # A browser that closed since is_connected() was last told still
                # counts as open: Playwright hears of it only while asking
                # something. The hidden one is stopped after ten quiet minutes,
                # so the first page of the next job failed (2026-12-22).
                context.cookies("http://localhost/")
                _no_passkeys(context)
                return _pw, b, context
        except Exception:
            pass
        _drop(engine)
    from playwright.sync_api import sync_playwright
    pw = _pw if (_PERSIST and _pw) else sync_playwright().start()
    if _PERSIST:
        _pw = pw
    url = CDP_URLS[engine]
    last_err = None
    # Attaching waits on every tab, so one that can't answer holds it up:
    # given up on inside a step's 60 seconds, so the agent hears of it.
    for _ in range(2):
        try:
            browser = pw.chromium.connect_over_cdp(url, timeout=20000)
            contexts = list(browser.contexts)
            if not contexts:
                raise RuntimeError(
                    "Attached to Chrome but it exposed no browsing context, so there is "
                    "no logged-in session to use. The browser may still be starting."
                )
            context = max(contexts, key=lambda c: len(c.pages))
            _no_passkeys(context)
            if _PERSIST:
                _browsers[engine] = browser
            return pw, browser, context
        except Exception as e:
            last_err = e
            time.sleep(2)
    _unreached.append(engine)
    if not _PERSIST:
        pw.stop()
    raise RuntimeError(f"Could not attach to the {engine} browser at {url}: {last_err}")


def _host(url):
    try:
        return (urlparse(url).hostname or "").lower()
    except Exception:
        return ""


def _cookie_for(cookie, host):
    domain = (cookie.get("domain") or "").lstrip(".").lower()
    return bool(domain) and (host == domain or host.endswith("." + domain))


def _sync_in(hidden):
    """Give the hidden browser the visible one's logins: its cookies as they
    are now, so a sign-out there is a sign-out here too."""
    try:
        cookies = _get_browser("visible")[2].cookies()
    except Exception:
        return
    hidden.clear_cookies()
    if cookies:
        try:
            hidden.add_cookies(cookies)
        except Exception:
            for c in cookies:  # one odd cookie must not cost all the others
                try:
                    hidden.add_cookies([c])
                except Exception:
                    pass


def _sync_out(hidden, hosts):
    """Hand back what the sites the hidden browser visited set, so a session
    one of them renewed there is not left stale in the visible browser."""
    hosts = {h for h in hosts if h}
    if not hosts:
        return
    try:
        fresh = [c for c in hidden.cookies() if any(_cookie_for(c, h) for h in hosts)]
        if fresh:
            _get_browser("visible")[2].add_cookies(fresh)
    except Exception:
        pass


def _ask(target, js, arg=None, timeout=ASK_MS):
    """js(arg) in a page or frame, waiting at most `timeout` ms for it to be
    able to answer. A plain evaluate waits for good on a frame that never
    gets going (an ad that never loads) or a tab Chrome has frozen in the
    background: on a news site every step then ran out its 60 seconds, the
    next helper looked at the same frames and hung the same way, and the
    task never moved again (2026-12-09). A locator's look is bounded; once
    found, the page is answering."""
    return target.locator(":root").evaluate(f"(_, arg) => ({js})(arg)", arg, timeout=timeout)


def _probe(page):
    """What the bot decides "was this a check for bots?" from (lib/blocked-page.js):
    the start of the page's HTML, its text and the status it was served with."""
    out = {"url": page.url}
    try:
        out["status"] = page.evaluate("() => (performance.getEntriesByType('navigation')[0] || {}).responseStatus || null")
    except Exception:
        out["status"] = None
    try:
        out["html"] = page.content()[:20000]
    except Exception:
        out["html"] = ""
    try:
        out["text"] = page.inner_text("body")[:1600]
    except Exception:
        out["text"] = ""
    return out


def _same_page(a, b):
    """Compare URLs ignoring the fragment and a trailing slash."""
    if not a or not b:
        return False
    a = a.split("#")[0].rstrip("/")
    b = b.split("#")[0].rstrip("/")
    return a == b


class NoPage(Exception):
    """A step that names no page, in a job that has not opened one."""


def _page(context, url=None):
    """Find the bot's tab, or claim one, and put it on `url` if asked.

    Reusing one tab is what makes a multi-step task possible: clicking a comment
    box only means something on the page a previous call left behind. It is also
    what the user sees, one tab being driven rather than tabs appearing and
    vanishing on their screen for every single call. Its mark gone, the tab
    Closedhand last drove is still its tab, and a page wanted on a site already
    open in a tab goes on there.
    """
    names, mine, me = {}, None, _key(context, _job)
    for page in context.pages:
        # Only a web page or a blank one can be Closedhand's tab. Asking any
        # other anything can wait for good: Playwright listed a page it never
        # finished attaching to with no address at all, its evaluate never
        # returned, and every step in the visible browser stopped at its
        # 60 seconds, so a sign-in page could not even be opened there.
        if not _OURS.match(page.url or ""):
            continue
        try:
            names[page] = _ask(page, "() => window.name")
        except Exception:
            continue  # still loading, frozen, or a page that refuses evaluation
        if names[page] == _name(_job):
            mine = page
            if _was is None:
                break

    if mine is None:
        mine = _kept(context, _job)
    # The work came from another job (the chat's, handed to a task): its tab,
    # in place of any this one had.
    given = None if _was is None else next((p for p, n in names.items() if n == _name(_was)), None) or _kept(context, _was)
    if given is not None:
        if mine is not None and mine is not given:
            try:
                mine.close()
            except Exception:
                pass
        mine = given

    # Otherwise never a tab another job is on.
    taken = [p for k, p in _last_tabs.items() if k != me and (k[0] if isinstance(k, tuple) else k) == id(context)]
    free = [] if mine is not None else [p for p in context.pages if _OURS.match(p.url or "") and p not in taken
                                        and not str(names.get(p) or "").startswith(TAB_MARKER)]
    web = [p for p in free if re.match(r"^https?:", p.url or "")]
    # Left from before the browser last started (server.js noteLeftTabs):
    # gone on with only for the very page asked for.
    left = [p for p in web if p.url in _left]
    web = [p for p in web if p not in left or _same_page(p.url, url or _at or "")]
    # Its own page gone (closed, or blank after a quiet spell): opened again.
    if url is None and _at and (mine is None or mine.url == "about:blank"):
        on = [p for p in web if _site(p.url) == _site(_at)] if mine is None else []
        if on:
            mine = on[-1]
        else:
            url = _at
    if mine is None and url:
        same = [p for p in web if _site(url) and _site(p.url) == _site(url)]
        mine = same[-1] if same else None
    # A step that names no page carries on where the browser is. A blank tab
    # opened for it, brought to the front, covered the page a person was
    # signing in on (2026-12-09).
    if mine is None and url is None:
        mine = web[-1] if web else None
        if mine is None and left:
            raise NoPage("No page is open for this job yet. Give the url of the page it is about. "
                         "Only these are open, from some time ago: " + ", ".join(p.url[:200] for p in left[-5:]))
    # The chat's own tab, blank since a quiet spell, before one more is opened.
    if mine is None:
        mine = next((p for p, n in names.items() if n == TAB_MARKER and p.url == "about:blank"), None)

    if mine is None:
        mine = context.new_page()
        if url is None:
            url = "about:blank"
        if _behind is not None:
            _to_front(_tab_of(context, _behind))

    # Its own from here, whatever the page does: claimed only once the page
    # had loaded, each one that failed to left a blank tab behind and the next
    # step opened another. Twelve were open, most of them blank (2026-12-21).
    for k in [k for k, p in _last_tabs.items() if p is mine and k != me]:
        del _last_tabs[k]
    _last_tabs[me] = mine
    _mark(mine)
    if url and not _same_page(mine.url, url):
        _goto(mine, url)

    _mark(mine)
    _close_done(context, mine)
    _tidy(context, mine)

    # Not over the page a person is signing in on for another job.
    if _behind is None:
        _to_front(mine)
    return mine


def _site(url):
    return re.sub(r"^www\.", "", _host(url))


def _name(job):
    """A job's mark on its tab; the chat's is the marker alone."""
    return f"{TAB_MARKER}:{job}" if job else TAB_MARKER


def _key(context, job):
    return (id(context), job) if job else id(context)


def _kept(context, job):
    """The tab this job last drove, if it is still open."""
    page = _last_tabs.get(_key(context, job))
    return page if page is not None and page in context.pages and _OURS.match(page.url or "") else None


def _tab_of(context, job):
    """A job's tab, by what is remembered or by its mark."""
    page = _kept(context, job)
    if page is not None:
        return page
    for page in context.pages:
        try:
            if _OURS.match(page.url or "") and _ask(page, "() => window.name") == _name(job):
                return page
        except Exception:
            continue
    return None


def _to_front(page):
    try:
        page.bring_to_front()
    except Exception:
        pass


def _close_done(context, mine):
    """Close the tabs of jobs that are over (lib/browser-job.js)."""
    for job in _done:
        page = _tab_of(context, job) if job and job != _job else None
        if page is not None and page is not mine:
            _last_tabs.pop(_key(context, job), None)
            try:
                page.close()
            except Exception:
                pass


def _tidy(context, mine):
    """Close blank tabs nothing is using. Only one that has stayed empty for a
    minute: a site's sign-in window is blank too while it opens."""
    if not _PERSIST:
        return
    now = time.monotonic()
    blank = []
    for page in list(context.pages):
        try:
            if page is mine or page.url != "about:blank":
                continue
            if _ask(page, "() => !!document.body && !document.body.childElementCount && !document.body.innerText.trim()", timeout=500):
                blank.append(page)
        except Exception:
            continue
    for page in list(_blank_since):
        if page not in blank and page in context.pages:
            _blank_since.pop(page, None)
        elif page.is_closed():
            _blank_since.pop(page, None)
    for page in blank:
        if now - _blank_since.setdefault(page, now) >= BLANK_FOR_S:
            _blank_since.pop(page, None)
            try:
                page.close()
            except Exception:
                pass


def _mark(page):
    """Re-apply the tab marker.

    Chrome clears window.name on a cross-origin navigation, so stamping once
    when the tab is claimed is not enough: the first hop to another site orphans
    the tab, the next call cannot find it, opens a fresh one, and the flow loses
    the page it was working on. Every navigation has to re-stamp.
    """
    try:
        _ask(page, f"() => {{ window.name = {json.dumps(_name(_job))}; }}")
    except Exception:
        pass


# How much a page says. "Loading" and nothing to press is nothing yet.
_WORDS_JS = """() => {
  const n = ((document.body && document.body.innerText) || '').trim().length;
  return n < 40 && !document.querySelector('a[href], button, input, select, textarea') ? 0 : n;
}"""


def _wait_for_words(pages, enough=WORDS_ENOUGH):
    """A page drawn by its own scripts is empty at first. Read then, a booking
    page gave no words at all and was opened twice more to be read
    (2026-12-21). Waits until each says something and has stopped growing, or
    has a page's worth; a page with plenty already costs one look. A page's worth
    was 200 characters, which a restaurant's name, address and footer came to
    half a second before its times were drawn, so its dates read as having
    none (2026-12-22)."""
    until = time.monotonic() + WORDS_WAIT_MS / 1000
    seen, waiting = {}, list(pages)
    while waiting:
        still = []
        for page in waiting:
            try:
                n = _ask(page, _WORDS_JS, timeout=500)
            except Exception:
                continue  # not a page that can be asked: read as it is
            said, steady = seen.get(page, (None, 0))
            steady = steady + 1 if n and n == said else 0
            seen[page] = (n, steady)
            if n < enough and steady < 3:
                still.append(page)
        waiting = still
        if not waiting or time.monotonic() >= until:
            return
        waiting[0].wait_for_timeout(250)


def _goto(page, url, timeout=30000):
    """Navigate, then wait for quiet only briefly.

    wait_until="networkidle" was the sole wait, but sites that poll
    continuously (Instagram, most SPAs) never reach idle, so every call burned
    the full timeout and the caller gave up before the page was ever used.
    DOM-ready is the real precondition; idle is a nice-to-have with a short cap.
    """
    if _OWN_PAGE.match(url or ""):
        raise ValueError(_NO_OWN_PAGE)
    _watch_sends(page)
    page.goto(url, wait_until="domcontentloaded", timeout=timeout)
    try:
        page.wait_for_load_state("networkidle", timeout=5000)
        enough = 200  # nothing more is on its way
    except Exception:
        enough = WORDS_ENOUGH  # never settles: carry on with what has rendered
    _wait_for_words([page], enough)
    _mark(page)
    # A consent tool draws its dialog while the page is still busy, so by
    # here it is up: cleared now, with no wait of its own, as a wait on
    # every page that has none would slow every task.
    _clear_in_the_way(page)


def _where(page, context=None):
    """Where the tab ended up, so the model can tell whether an action landed.

    tabs is here as a diagnostic: if it climbs call after call, tab reuse has
    stopped working and every call is opening a fresh one. password_box,
    code_box and robot_check say the page asks for what only the person gives,
    offers_sign_in that it has a "Sign in" button (_asks_person): Instagram's
    sign-in form is its home page, titled "Instagram", so neither its address
    nor its title said sign-in, and the job gave up instead of waiting for
    them to sign in (2026-12-08).
    """
    try:
        title = page.title()
    except Exception:
        title = ""
    out = {"url": page.url, "title": title}
    out.update(_asks_person(page))
    if context is not None:
        try:
            out["tabs"] = len(context.pages)
        except Exception:
            pass
    return out


_OUTLINE_JS = r"""
(limit) => {
  // The page as a person reads it, top to bottom: everything they could act
  // on, numbered, with the headings and the words between them, and a step
  // acts on a number. Without the words (prices, the address chosen, what went
  // wrong) four steps in ten were scripts written to find them (2026-12-23).
  // `limit` may be { limit, from, room }: a frame's numbers start higher. The numbers
  // are written onto the elements (data-ch-ref), and an element keeps its own
  // for as long as the page is open: numbered afresh each time, a menu's or a
  // calendar's items lost theirs as it closed, and half the steps of a
  // booking pressed numbers that were gone (2026-12-22).
  const { limit: most, from = 0, room = 9000 } = typeof limit === 'object' ? limit : { limit };
  const ACT = 'a[href], button, input:not([type=hidden]), textarea, select, summary, [contenteditable=""], [contenteditable="true"], [role=button], [role=link], [role=tab], [role=menuitem], [role=checkbox], [role=radio], [role=switch], [role=option], [role=textbox], [role=combobox], [role=searchbox]';
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
  };
  // A choice drawn by its label, its own circle or box hidden, is on view
  // where its label is: a shop's list of addresses showed none to choose.
  // One around it whose own "for" is empty is not among its labels.
  const labelsOf = (el) => (el.labels && el.labels.length ? Array.from(el.labels) : [el.closest && el.closest('label:not([for]), label[for=""]')].filter(Boolean));
  const onView = (el) => shown(el) || (/^(radio|checkbox)$/.test(el.type || '') && labelsOf(el).some(shown));
  const words = (t, n) => (t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  // A card's number and code and a password are never read back, only that
  // the field is filled: what the outline says goes to the LLM, and after
  // fill_card it would carry the card. Any other text that holds a card
  // number (13 to 19 digits that pass the card check) shows it hidden.
  const luhn = (d) => {
    let sum = 0;
    for (let i = 0; i < d.length; i++) {
      let x = d.charCodeAt(d.length - 1 - i) - 48;
      if (i % 2) { x *= 2; if (x > 9) x -= 9; }
      sum += x;
    }
    return sum % 10 === 0;
  };
  const hideCards = (t) => String(t || '').replace(/\d(?:[ -]?\d){12,18}/g, (run) => {
    const d = run.replace(/\D/g, '');
    return d.length >= 13 && d.length <= 19 && luhn(d) ? '[card number hidden]' : run;
  });
  const secret = (el) => {
    const auto = (el.getAttribute('autocomplete') || '').toLowerCase();
    const said = [auto, el.getAttribute('name'), el.id, el.getAttribute('placeholder'), el.getAttribute('aria-label')].join(' ');
    return (el.type || '').toLowerCase() === 'password' || /(^|\s)cc-/.test(auto) ||
      /card.?num|cc.?num|cvc|cvv|csc|security.?code|card.?code/i.test(said);
  };
  const kind = (el) => {
    const role = el.getAttribute('role');
    if (role) return role;
    const tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'input') {
      const t = (el.type || 'text').toLowerCase();
      if (t === 'submit' || t === 'button' || t === 'image') return 'button';
      return ['checkbox', 'radio', 'file', 'range', 'date', 'password'].includes(t) ? t : 'textbox';
    }
    if (tag === 'textarea' || el.isContentEditable) return 'textbox';
    if (tag === 'select') return 'combobox';
    return tag === 'summary' ? tag : 'button';
  };
  // What only a script makes pressable, a calendar's day or a menu's choice
  // that is a plain cell or a link to nowhere, says so by the hand it shows
  // under the pointer. Left out, a booking's days and times could be read and
  // not pressed, and 20 steps went on guesses and scripts (2026-12-26). The
  // outermost with the hand is the thing to press, unless it is a list of them.
  const hand = (el, st, held) => {
    const link = el.tagName === 'A' && !el.hasAttribute('name');
    if (!link && (held || st.cursor !== 'pointer')) return false;
    if (/^(BODY|MAIN|FORM|LABEL|IMG)$/.test(el.tagName) || el.querySelector(ACT)) return false;
    const same = {};
    for (const c of el.children) if (words(c.textContent, 1) && (same[c.tagName] = (same[c.tagName] || 0) + 1) > 2 && el.tagName !== 'TR') return false;
    const t = words(el.textContent, 161);
    return t ? t.length <= 160 : !!iconName(el);
  };
  // A press with no words, only a drawing, is named by what its class calls it.
  const iconName = (el) => {
    const said = [el, ...el.querySelectorAll('i, span, svg')].slice(0, 4).map((x) => x.getAttribute('class') || '').join(' ');
    const m = /(?:^|[\s_-])(next|prev|previous|close|plus|minus|increase|decrease|increment|decrement)(?=$|[\s_-])/i.exec(said);
    return m ? (/^prev$/i.test(m[1]) ? 'previous' : m[1].toLowerCase()) : '';
  };
  const FIELD = /^(INPUT|TEXTAREA|SELECT)$/;
  const name = (el) => {
    // A field is called what its label calls it. Left out, a form read as a
    // row of nameless boxes, and the LLM wrote scripts to find out which was
    // which (2026-12-22).
    if (FIELD.test(el.tagName) && !el.getAttribute('aria-label') && labelsOf(el).length) {
      const said = labelsOf(el).map((l) => {
        const c = l.cloneNode(true);
        for (const f of Array.from(c.querySelectorAll('input, textarea, select, button'))) f.remove();
        return c.textContent;
      }).join(' ');
      // A choice says what it is in full: an address, a day and its price.
      if (words(said, 80)) return words(hideCards(said), /^(radio|checkbox)$/.test(el.type || '') ? 160 : 80);
    }
    if (el.tagName === 'SELECT') return words(el.getAttribute('aria-label') || el.getAttribute('title') || el.getAttribute('name'), 80);
    // A button may be called what another element says, or, an input laid
    // over its words, what stands with it: a shop's "Deliver to this address"
    // read as a button with no name (2026-12-23).
    const by = (el.getAttribute('aria-labelledby') || '').split(/\s+/).map((i) => i && document.getElementById(i)).filter(Boolean).map((x) => x.innerText || x.textContent).join(' ');
    if (words(by, 80)) return words(hideCards(by), 80);
    const img = el.querySelector && el.querySelector('img[alt]');
    return words(hideCards((el.getAttribute('aria-label') || '').trim() || (el.getAttribute('title') || '').trim() || el.innerText ||
      el.getAttribute('placeholder') || el.getAttribute('alt') || (img ? img.getAttribute('alt') : '') || (kind(el) === 'button' ? (el.value || '').trim() || beside(el) : '')), 80);
  };
  const beside = (el) => {
    for (let at = el.parentElement, up = 0; at && up < 3; at = at.parentElement, up++) {
      if (at.querySelectorAll(ACT).length > 1) return '';
      const t = words(at.innerText, 100);
      if (t) return t.length <= 60 ? t : '';
    }
    return '';
  };
  // Everything on the page in the order it is read, inside open shadow roots
  // too: { el } to act on or a heading, or { text, at }.
  const found = [];
  let said = '', saidAt = null, saidSide = false;
  const flush = () => { const t = words(said, 400); if (t) found.push({ text: t, at: saidAt, side: saidSide }); said = ''; saidAt = null; };
  const SIDE = 'nav, header, footer, [role=navigation], [role=banner], [role=contentinfo]';
  let hands = 0;
  const walk = (node, quiet, side, held) => {
    if (node.nodeType === 3) {
      if (!quiet && node.nodeValue.trim()) { said += node.nodeValue; saidAt = saidAt || node.parentElement; saidSide = side; } else if (!quiet) said += ' ';
      return;
    }
    if (node.nodeType !== 1 || /^(script|style|noscript|template|iframe|object)$/i.test(node.tagName)) return;
    if (node.matches(SIDE) && !node.closest('main, section, article, form, dialog, [role=main], [role=dialog]')) side = true;
    const heads = /^H[1-3]$/.test(node.tagName);
    let acts = node.matches(ACT), byHand = false;
    let own = quiet || acts || heads || node.getAttribute('aria-hidden') === 'true' || /^svg$/i.test(node.tagName) || (node.tagName === 'LABEL' && !!(node.control || node.querySelector('input, select, textarea'))), block = false;
    if (!own) {
      const st = getComputedStyle(node);
      own = st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0';
      block = !/^(inline|contents|ruby)/.test(st.display) || node.tagName === 'BR';
      if (!own && !heads && hands < 120 && hand(node, st, held)) { acts = byHand = own = true; hands++; }
      // Inside a card with its own links the hand is the card's, not each word's.
      else if (st.cursor !== 'pointer') held = false;
      else if (node.querySelector(ACT)) held = true;
    }
    if (acts || heads || block) flush();
    if (acts || heads) found.push({ el: node, side, byHand });
    const into = node.shadowRoot || node;
    const given = node.tagName === 'SLOT' && node.assignedNodes ? node.assignedNodes({ flatten: true }) : [];
    for (const child of given.length ? given : into.childNodes) walk(child, own, side, held);
    if (acts || heads || block) flush();
  };
  if (document.body) walk(document.body, false, false, false);
  flush();
  // { line, n, side, text }: what is listed, cut to `room` at the end.
  const lines = [], has = new Map(), listed = new Set();
  let count = 0, sides = 0, more = 0, menus = 0, cut = 0, last = from;
  const numbered = [];
  const those = (root) => { for (const el of root.querySelectorAll('*')) { if (el.hasAttribute('data-ch-ref')) numbered.push(el); if (el.shadowRoot) those(el.shadowRoot); } };
  those(document);
  for (const el of numbered) {
    const its = Number(el.getAttribute('data-ch-ref'));
    // A page that copies an element copies its number too.
    if (!its || its <= from || has.has(its)) { el.removeAttribute('data-ch-ref'); continue; }
    has.set(its, el);
    last = Math.max(last, its);
  }
  // Nothing behind a site's open dialog can be pressed until it is answered,
  // so the dialog comes first and what is behind it after.
  const over = Array.from(document.querySelectorAll('dialog[open]')).filter((x) => x.matches(':modal') && shown(x)).pop();
  let all = found;
  const inside = (x) => over.contains(x.el || x.at);
  if (over) {
    all = all.filter(inside).concat(all.filter((x) => !inside(x)));
    lines.push({ line: '(a dialog is open over the page, and only what it holds can be used until it is answered or closed)' });
  }
  let behind = false;
  for (const x of all) {
    const el = x.el;
    if (el && !onView(el)) continue;
    if (over && !behind && !inside(x)) { behind = true; lines.push({ line: '(behind the dialog)' }); }
    if (!el) {
      const t = words(hideCards(x.text), 300), before = lines[lines.length - 1];
      if (x.side || !t || /^[\W_]+$/.test(t)) continue;
      if (before && before.label === t) continue; // a button's own words, laid beside it
      // Short pieces side by side ("Total", "£20") are one line.
      if (before && before.text && before.line.length + t.length < 200) { if (!before.line.endsWith(' ' + t)) before.line += ' | ' + t; }
      else lines.push({ line: '- ' + t, text: true });
      continue;
    }
    if (/^H[1-3]$/.test(el.tagName) && !el.matches(ACT) && !x.byHand) {
      const t = words(el.innerText, 100);
      if (t) lines.push({ line: '#'.repeat(Number(el.tagName[1])) + ' ' + hideCards(t) });
      continue;
    }
    if (x.side && sides >= 30) { menus++; continue; }
    if (!x.side && !x.byHand && count >= most) { more++; continue; }
    if (x.side) sides++; else if (!x.byHand) count++;
    const n = Number(el.getAttribute('data-ch-ref')) || ++last;
    el.setAttribute('data-ch-ref', String(n));
    listed.add(n);
    const k = kind(el);
    let line = '[' + n + '] ' + k;
    const label = (x.byHand && words(hideCards(el.innerText), 160)) || name(el) || (k === 'button' || k === 'link' ? iconName(el) : '');
    if (label) line += ' "' + label + '"';
    const href = el.tagName === 'A' ? el.getAttribute('href') : null;
    if (href && !href.startsWith('javascript:')) line += ' -> ' + href.slice(0, 80);
    if (k === 'password' || ((k === 'textbox' || k === 'combobox') && secret(el))) { if (el.value) line += ' (filled)'; }
    else if (k === 'textbox' && el.value) line += ' = "' + words(hideCards(el.value), 60) + '"';
    if (el.tagName === 'SELECT' && !secret(el)) {
      const all = Array.from(el.options).map((x) => words(x.text, 40)).filter(Boolean);
      const now = el.selectedOptions[0];
      if (now) line += ' = "' + words(now.text, 40) + '"';
      line += ' (choices: ' + all.slice(0, 25).join(' | ') + (all.length > 25 ? ' | and ' + (all.length - 25) + ' more' : '') + ')';
    } else if (/^(date|time|month|week|datetime-local|range|number)$/.test(el.type || '') && k !== 'textbox') {
      if (el.value) line += ' = "' + el.value + '"';
    }
    // A switch, a tab or a menu says how it stands only here.
    const aria = (n) => el.getAttribute('aria-' + n);
    if (/^(switch|checkbox|radio|menuitemcheckbox|menuitemradio)$/.test(k) && aria('checked')) line += k === 'switch' ? (aria('checked') === 'true' ? ' (on)' : ' (off)') : aria('checked') === 'true' ? ' (checked)' : '';
    else if (aria('pressed')) line += aria('pressed') === 'true' ? ' (on)' : ' (off)';
    else if (aria('selected') === 'true') line += ' (selected)';
    if (aria('expanded')) line += aria('expanded') === 'true' ? ' (open)' : ' (closed)';
    if (el.checked && !aria('checked')) line += ' (checked)';
    if (x.byHand) {
      const how = (el.getAttribute('class') || '') + ' ' + ((el.parentElement && el.parentElement.getAttribute('class')) || '');
      if (/(^|[\s_-])selected(?=$|\s)/i.test(how)) line += ' (selected)';
      if (/(^|[\s_-])(disabled|unavailable)(?=$|\s)/i.test(how)) line += ' (disabled)';
    }
    if (el.disabled) line += ' (disabled)';
    lines.push({ line, n, side: x.side, label });
  }
  // Over its room, the site's menus and footer go first, then words from the
  // end, then what is furthest down: a pay button at the foot of a page was
  // cut off by the menu at its head.
  let long = lines.reduce((n, x) => n + x.line.length + 1, 0);
  const drop = (which, down) => {
    for (let i = lines.length - 1; i >= 0 && long > down; i--) {
      if (!which(lines[i])) continue;
      long -= lines[i].line.length + 1;
      if (lines[i].n) listed.delete(lines[i].n);
      if (lines[i].side) menus++; else if (lines[i].text) cut++; else if (lines[i].n) more++;
      lines.splice(i, 1);
    }
  };
  drop((x) => x.side, room);
  const wordy = lines.reduce((n, x) => n + (x.text ? x.line.length + 1 : 0), 0);
  drop((x) => x.text, Math.min(long, Math.max(long - Math.max(0, wordy - room / 3), room - Math.min(wordy, room / 2))));
  drop(() => true, room);
  // What else has a number (a closed menu's items) and what each says now, for
  // the checks before paying and sending, never for the LLM.
  window.__chOthers = Array.from(has).filter(([n]) => !listed.has(n)).slice(0, 500).map(([n, el]) => '[' + n + '] ' + kind(el) + ' "' + name(el) + '"');
  if (menus) lines.push({ line: '(' + menus + ' links of the site\'s menus and footer are left out)' });
  if (cut) lines.push({ line: '(more words are on the page: scrape_text reads them)' });
  if (more) lines.push({ line: '... and ' + more + ' more further on; scroll, or read a part with scrape_text' });
  return lines.map((x) => x.line).join('\n');
}
"""

OUTLINE_CHARS = 12000  # the page and its frames, as the last word; _OUTLINE_JS keeps each to its room

# A choice whose own circle or box is hidden is pressed by its label.
_LABEL_JS = r"""
(el) => {
  const shown = (e) => { const r = e.getBoundingClientRect(), st = getComputedStyle(e); return r.width && r.height && st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0'; };
  if (!el || !/^(radio|checkbox)$/.test(el.type || '') || shown(el)) return false;
  const label = (el.labels && el.labels.length ? Array.from(el.labels) : [el.closest('label:not([for]), label[for=""]')].filter(Boolean)).find(shown);
  document.querySelectorAll('[data-ch-label]').forEach((e) => e.removeAttribute('data-ch-label'));
  if (label) label.setAttribute('data-ch-label', '1');
  return !!label;
}
"""


# Boxes from elsewhere on a page (a payment company's, a booking's) are pages of
# their own: what they hold was never listed. Numbers in the first start at 1001,
# in the next at 2001, so a number says which. Not adverts, and not a check for
# bots, which is the person's to do.
_NOT_LISTED = re.compile(r"doubleclick|googlesyndication|google\.[a-z.]+/(ads|recaptcha)|recaptcha|hcaptcha|challenges\.cloudflare|adservice|/ads?[/.?]|analytics|gtm|criteo|taboola|outbrain", re.I)
_frame_from = weakref.WeakKeyDictionary()  # frame -> where its numbers start
_others = []  # what else has a number in the frames, for _hidden_end


def _frame_outlines(page):
    out, until = [], time.time() + FRAMES_MS / 1000.0
    for f in _frames(page)[1:]:
        if len(out) >= 6 or time.time() >= until:
            break
        try:
            if _NOT_LISTED.search(f.url or ""):
                continue
            box = f.frame_element().bounding_box()
            if not box or box["width"] < 40 or box["height"] < 20:
                continue
            start = _frame_from.get(f)
            if start is None:
                taken = {n for g, n in _frame_from.items() if not g.is_detached()}
                start = next(n for n in range(1000, 1000000, 1000) if n not in taken)
                _frame_from[f] = start
                _ask(f, "() => document.querySelectorAll('[data-ch-ref]').forEach((e) => e.removeAttribute('data-ch-ref'))")
            text = _ask(f, _OUTLINE_JS, {"limit": 60, "from": start, "room": 2500})
            if re.search(r"^\[", text, re.M):
                out.append(f"(in a box from {_host(f.url) or 'this site'})\n{text}")
                _others.extend(_ask(f, "() => window.__chOthers || []"))
        except Exception:
            continue  # still loading, gone, or never answering
    return out


def _holding(page, step):
    """The page, or the frame in it that a number is in (_frame_outlines)."""
    if step.get("ref") in (None, "") or int(step["ref"]) <= 1000:
        return page
    for f in list(_frame_from):
        try:
            if not f.is_detached() and f.page == page and _ask(f, "(s) => !!document.querySelector(s)", _target(step)):
                return f
        except Exception:
            continue
    return page


def _outline(page, limit=150):
    """What is on the page, as a numbered list (see _OUTLINE_JS).

    Acting on a number is what replaces guessing CSS selectors: a missed
    selector used to cost a failed step and another guess, and a screenshot
    costs an image every LLM has to read. A password or card field says only
    that it is filled, and a card number anywhere else shows hidden.
    """
    _others.clear()
    try:
        text = page.evaluate(_OUTLINE_JS, limit)
    except Exception as e:
        return f"(no outline: {type(e).__name__})"
    text = "\n".join([text] + _frame_outlines(page))
    if len(text) > OUTLINE_CHARS:
        text = text[:OUTLINE_CHARS] + "\n... (cut short)"
    return text



_IN_THE_WAY_JS = r"""
(opts) => {
  // What stands between Closedhand and the page: a cookie or consent dialog,
  // a nag (turn on notifications, get the app), or a question whether to keep
  // the person signed in. The answer is the one the person would give, with
  // the least of their data: decline what is optional, "Not now" to a nag,
  // and yes to staying signed in (save login info, trust this device), so the
  // sign-in is not asked for again next time. Nothing else ever accepts, and a
  // consent dialog is never just closed with its x, which some sites count as
  // a yes. The button chosen is marked (data-ch-clear) and Python presses it
  // with a real click. Instagram's cookie dialog once covered its sign-in page
  // when the person was told it was ready for them.
  const mode = (opts && opts.mode) || 'find';
  const keep = (opts && opts.keep) || null;
  const words = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const CONSENT = /cookie|consent|gdpr|tracking|personal data|your privacy|privacy (settings|choices|preferences|centre|center)|datenschutz|einwilligung|consentement|consenso|toestemming|privacidad/i;
  const NAG = /turn on (push |desktop )?notifications|(enable|allow|get|show) (push |desktop )?notifications|save (your )?password|\b(get|download|install|use|open (it )?in) (the |our )?app\b|add [^.?!]{0,30}to (your )?home screen|newsletter|subscribe to (our )?(emails?|updates|offers)|sign up for (our )?(emails?|updates|offers|deals)/i;
  const DECLINE = /\b(decline|reject|refuse|deny|disagree|opt[ -]?out)|\b(only|just) (allow |accept |use )?(the )?(strictly )?(necessary|essential|required|functional)\b|\b(strictly )?(necessary|essential|required) (cookies )?only\b|\b(do not|don'?t) (consent|accept|agree|allow)\b|\bcontinue without (accepting|agreeing|consent)|\bablehnen|\bverweigern|\bnur (notwendige|erforderliche|essenzielle)|ohne (einwilligung|zustimmung|zu akzeptieren)|\brefuser|continuer sans accepter|\brechazar|\brifiut|\bweigeren|\bafwijzen|\brejeitar|\brecusar|\bodrzu/i;
  const ACCEPT = /\b(accept|allow|agree|got it|ok|okay|i understand|understood|yes|enable)\b|^(consent|continue)$|akzeptieren|zustimmen|einverstanden|accepter|aceptar|accett|accepteren|akkoord|aceitar|zgadzam/i;
  const SAVE = /^(save|confirm)\b|\b(save|confirm) (my |your )?(choices?|preferences?|settings|selection)\b|(auswahl|einstellungen) (speichern|bestätigen)|enregistrer|confirmer (mes|vos) choix|guardar|salva/i;
  const MANAGE = /\b(manage|settings|preferences|customi[sz]e|options|personali[sz]e|let me choose)\b|einstellungen|anpassen|param[eè]tres|personnaliser|configurar|gestisci|preferenze|instellingen/i;
  // Keeping them signed in: Instagram's "Save your login info?", Microsoft's
  // "Stay signed in?", Google's "Don't ask again on this device".
  const STAY = /stay (signed|logged) in|keep me (signed|logged) in|remember (me|this (device|browser|computer))|trust this (device|browser|computer)|save (your )?login( info(rmation)?)?|don'?t ask again on this (device|browser|computer)/i;
  const STAY_YES = /^(yes|save|save (your |my )?(login )?info(rmation)?|remember( me| this (device|browser|computer))?|trust( this (device|browser|computer))?|stay (signed|logged) in|keep me (signed|logged) in|don'?t ask again)$/i;
  const NOT_NOW = /^(not now|no,? thanks?|no thank you|maybe later|not right now|later|skip|close|dismiss|cancel|[x×✕✖])$/i;
  const accepts = (l) => ACCEPT.test(l) && !DECLINE.test(l);
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && st.opacity !== '0';
  };
  const label = (el) => words(el.getAttribute('aria-label') || el.innerText || el.textContent || el.value || el.getAttribute('title'), 80);
  // A link to somewhere else ("Cookie policy") leaves the page: never pressed.
  const leaves = (el) => el.tagName === 'A' && !/^(#|javascript:|$)/i.test((el.getAttribute('href') || '').trim());
  // A button that opens or closes a part of the dialog answers nothing, and a
  // press that left the dialog there is never made again: the next way is
  // tried. Instagram's section heading "If you don't allow these cookies" read
  // as a decline and was pressed eight times while the dialog stayed (2026-12-08).
  const opens = (el) => el.hasAttribute('aria-expanded');
  // What was pressed, by its words and the dialog's, kept for the page: a
  // dialog drawn afresh on every press loses any mark on its buttons, and
  // Instagram's heading "If you don't allow these cookies" (no
  // aria-expanded there) was pressed eight times again (2026-12-09).
  const tried = document.__chTried || (document.__chTried = new Map());

  // Every element once, open shadow roots included (a consent tool may draw
  // inside one). A dialog is one by its role; a banner near the top of its
  // tree that stays fixed over the page is one too, role or not.
  const DIALOG = '[role=dialog], [role=alertdialog], dialog[open], [aria-modal="true"]';
  const roots = [document], boxes = [];
  let seen = 0;
  const walk = (start) => {
    const stack = Array.from(start.children || []).map((el) => [el, 1]);
    while (stack.length && seen < 30000) {
      const [el, depth] = stack.pop();
      seen++;
      if (el.shadowRoot) {
        roots.push(el.shadowRoot);
        for (const c of Array.from(el.shadowRoot.children || [])) stack.push([c, 1]);
      }
      if (el.matches(DIALOG)) boxes.push({ el, dialog: true });
      else if (depth <= 5 && /^(fixed|sticky)$/.test(getComputedStyle(el).position)) boxes.push({ el, dialog: false });
      for (const c of Array.from(el.children || [])) stack.push([c, depth + 1]);
    }
  };
  if (document.body) walk(document.body);
  // A whole page that asks only whether to keep them signed in (Instagram's
  // "Save your login info?" is a page of its own, not a dialog, and stayed up
  // until the job moved on, 2026-12-10): that question alone, answered as in
  // a dialog. A page with more to it is too long to count.
  if (document.body) boxes.push({ el: document.body, dialog: false, page: true });
  // A frame of its own that holds nothing but the consent tool's dialog.
  if (opts && opts.frame && document.body) boxes.push({ el: document.body, dialog: true });
  for (const r of roots) for (const el of Array.from(r.querySelectorAll('[data-ch-clear]'))) el.removeAttribute('data-ch-clear');

  // The smallest first: a dialog inside a fixed wrapper is the dialog. A
  // fixed box with a page's worth of text is the page itself.
  const sized = boxes.filter((b) => shown(b.el)).map((b) => ({ ...b, text: words(b.el.innerText || b.el.textContent, 4000) }))
    .filter((b) => b.text.length >= 10 && (b.dialog || b.text.length < 3000))
    .sort((a, b) => a.text.length - b.text.length);
  // A sign-in or a payment is the page itself, never in the way.
  const PRIVATE = 'input[type=password], input[autocomplete~="one-time-code"], input[autocomplete^="cc-"]';
  const PRESS = 'button, [role=button], a, input[type=button], input[type=submit]';
  let stuck = null, marked = 0;
  for (const { el: box, text, page } of sized) {
    // A dialog the task opened or is acting in is the task's own.
    if (box.closest('[data-ch-theirs]') || box.querySelector('[data-ch-theirs]')) continue;
    if (box.querySelector(PRIVATE)) continue;
    const says = words(text, 80);
    const buttons = Array.from(box.querySelectorAll(PRESS))
      .filter((b) => shown(b) && !b.disabled && b.getAttribute('aria-disabled') !== 'true' && !leaves(b) && !b.hasAttribute('data-ch-tried'))
      .map((b) => ({ b, l: label(b) })).filter((x) => x.l && !tried.has(x.l + '|' + says));
    // Said by what it is about and what it offers: a confirmation the task
    // opened ("Delete this comment?") is neither, so it is never touched.
    const choices = box.querySelector('input[type=checkbox], [role=switch], [role=checkbox]');
    const consent = !page && CONSENT.test(text) && buttons.some((x) => accepts(x.l) || DECLINE.test(x.l) || (choices && SAVE.test(x.l)));
    const stay = !consent && STAY.test(text) && buttons.some((x) => STAY_YES.test(x.l));
    const nag = !page && !consent && !stay && NAG.test(text) && buttons.some((x) => NOT_NOW.test(x.l));
    if (!consent && !stay && !nag) continue;
    // The page itself is never marked as the task's own: every dialog on it
    // would read as the task's then. A task acting on it leaves it be.
    if (page && (keep || mode === 'mark')) continue;
    if (keep) {
      let hit;
      try { hit = box.matches(keep) || box.querySelector(keep); } catch (e) { return { unsure: true }; }
      if (hit) { box.setAttribute('data-ch-theirs', '1'); continue; }
    }
    if (mode === 'mark') { box.setAttribute('data-ch-theirs', '1'); marked++; continue; }
    const press = (x, step) => { x.b.setAttribute('data-ch-clear', '1'); x.b.setAttribute('data-ch-tried', step); tried.set(x.l + '|' + says, step); return { press: x.l, kind: consent ? 'cookies' : stay ? 'stay' : 'nag', step, says }; };
    if (stay) return press(buttons.find((x) => STAY_YES.test(x.l)), 'stay signed in');
    if (nag) return press(buttons.find((x) => NOT_NOW.test(x.l)), 'not now');
    const decline = buttons.find((x) => DECLINE.test(x.l) && !opens(x.b));
    if (decline) return press(decline, 'decline');
    // Declined already on this site, the person's answer is given: a dialog
    // still there, or another drawn in its place, is left, never taken into
    // its settings. Instagram's "Manage your ad experience in Accounts Center"
    // was pressed after "Decline optional cookies" (2026-12-09), and again
    // once the decline was known only for a dialog whose words stayed the same.
    const declined = !!(opts && opts.declined) || Array.from(tried.values()).includes('decline');
    // A settings panel with no "Reject all": every optional choice off,
    // then save. Choices that cannot be turned off are the necessary ones.
    const save = !declined && buttons.find((x) => SAVE.test(x.l) && !accepts(x.l) && !opens(x.b));
    if (save && choices) {
      for (const t of Array.from(box.querySelectorAll('input[type=checkbox]:checked:not(:disabled), [role=switch][aria-checked="true"]:not([aria-disabled="true"]), [role=checkbox][aria-checked="true"]:not([aria-disabled="true"])'))) t.click();
      return press(save, 'save');
    }
    // Only Accept and a way into the settings: into the settings, once.
    const manage = !declined && buttons.find((x) => MANAGE.test(x.l) && !accepts(x.l));
    if (manage) return press(manage, 'settings');
    if (!stuck) stuck = { stuck: true, kind: 'cookies', says, declined };
  }
  return mode === 'mark' ? { marked } : stuck;
}
"""

# A press that never landed is forgotten (_clear_in_the_way): the button is
# not counted as tried.
_UNTRY_JS = r"""(key) => {
  if (document.__chTried) document.__chTried.delete(key);
  const b = document.querySelector('[data-ch-clear]');
  if (b) { b.removeAttribute('data-ch-tried'); b.removeAttribute('data-ch-clear'); }
  return true;
}"""

# What this request cleared out of the way, and what it had to leave (a
# consent dialog with no way to decline), for its answer and the bot's log.
_cleared = []
_left = []
# A dialog left is said once per page, not again on every step.
_told = set()
# Sites whose optional cookies were declined, for as long as this browser
# runs: a page drawn afresh keeps the answer (_IN_THE_WAY_JS declined).
_declined_on = set()


def _fresh_request():
    del _cleared[:]
    del _left[:]


def _with_cleared(out):
    if _cleared:
        out["cleared"] = list(_cleared)
    if _left:
        out["in_the_way"] = _left[-1]
    return out


def _frames(page):
    """The page and the frames in it worth asking: a consent tool often draws
    its dialog in a frame of its own. Only web and blank frames, as with tabs
    (_page): asking any other could wait for good."""
    main = page.main_frame
    out = [main]
    for f in page.frames:
        if f is main or len(out) > 20:
            continue
        try:
            if f.is_detached() or not _OURS.match(f.url or ""):
                continue
        except Exception:
            continue
        out.append(f)
    return out


def _in_the_way(page, mode="find", keep=None):
    """Ask each frame what is in the way (_IN_THE_WAY_JS). Returns (answer,
    frame): a button to press, or a consent dialog with no way to decline,
    or (None, None). mode "mark" marks every such dialog as the task's own."""
    main = page.main_frame
    left = (None, None)
    declined = re.sub(r"^www\.", "", _host(page.url)) in _declined_on
    until = time.time() + FRAMES_MS / 1000.0
    for f in _frames(page):
        if f is not main and time.time() >= until:
            break  # the rest wait for the next look, never the step
        try:
            got = _ask(f, _IN_THE_WAY_JS, {"mode": mode, "keep": keep if f is main else None, "frame": f is not main, "declined": declined})
        except Exception:
            continue  # still loading, never answering, or refusing evaluation
        if not got:
            continue
        if got.get("unsure"):
            # The step names its element in a way the page cannot look up,
            # so whether the dialog is the one it acts in is unknown: leave it.
            return None, None
        if got.get("press"):
            return got, f
        if got.get("stuck") and left[0] is None:
            left = (got, f)
    return left


def _clear_in_the_way(page, wait_ms=0, keep=None):
    """Clear what stands between Closedhand and the page, quickly and without
    asking the LLM: decline optional cookies, "Not now" to a nag. Runs on
    every page Closedhand opens, before each step, and before a page is
    handed to the person, so a dialog never covers what they were sent to.
    At most IN_THE_WAY_PRESSES presses; it waits for a late dialog only for
    wait_ms, and only while nothing has shown. Never fails the step."""
    deadline = time.time() + wait_ms / 1000.0
    presses = 0
    try:
        while presses < IN_THE_WAY_PRESSES:
            got, frame = _in_the_way(page, keep=keep)
            if got and got.get("press"):
                button = frame.locator("[data-ch-clear]").first
                try:
                    button.click(timeout=2000)
                except Exception:
                    # A real click that cannot land (something over the
                    # button, a page too busy to settle in time) is the
                    # button's own click instead. Pressed neither way, it was
                    # never pressed, so the next look may try it again: marked
                    # as tried, a news site's "Reject All" was never pressed
                    # and its dialog read as one with no way to decline
                    # (2026-12-09).
                    try:
                        button.dispatch_event("click", timeout=2000)
                    except Exception:
                        try:
                            _ask(frame, _UNTRY_JS, f"{got.get('press')}|{got.get('says')}")
                        except Exception:
                            pass
                        return  # covered or gone: left for the next step
                presses += 1
                host = re.sub(r"^www\.", "", _host(page.url))
                _cleared.append({"kind": got.get("kind"), "pressed": got.get("press"), "host": host})
                if got.get("step") == "decline" and host:
                    if len(_declined_on) > 500:
                        _declined_on.clear()
                    _declined_on.add(host)
                # The dialog goes, or its next layer opens: one more look
                # shortly, then on with the task.
                deadline = time.time() + 0.6
                page.wait_for_timeout(300)
                continue
            if got and got.get("stuck"):
                host = re.sub(r"^www\.", "", _host(page.url))
                key = (page.url.split("#")[0], got.get("says"))
                if key not in _told:
                    if len(_told) > 500:
                        _told.clear()
                    _told.add(key)
                    _left.append(f"A cookie dialog on {host or 'this page'} "
                                 + ("stayed after its optional cookies were declined" if got.get("declined") else "offers no way to decline")
                                 + ", so it was left unanswered: Closedhand never accepts optional cookies.")
                return
            if time.time() >= deadline:
                return
            page.wait_for_timeout(250)
    except Exception:
        pass  # tidying up never costs the step itself


def session_report(domain):
    """How many cookies the shared profile holds for a domain.

    Turns "it says I am logged out" into evidence: if this is 0 the profile
    genuinely has no session, if it is non-zero the problem is elsewhere.
    """
    pw, browser, context = _get_browser()
    try:
        cookies = context.cookies()
        matching = [c for c in cookies if domain in (c.get("domain") or "")]
        return {
            "domain": domain,
            "cookies_for_domain": len(matching),
            "cookies_total": len(cookies),
            "contexts": len(browser.contexts),
            "open_pages": len(context.pages),
            "cookie_names": sorted({c.get("name") for c in matching})[:15],
        }
    finally:
        _release(pw, browser)


def screenshot(url=None, full_page=False):
    """Screenshot the bot's tab, navigating there first if a url is given.

    url is optional: with none, this captures the page as previous calls left
    it, which is how the model checks whether a click did what it expected.

    Returns {"image": <base64 png>, "title": ..., "url": ...}. Callers should
    accept a bare string too: older builds returned just the base64, and the bot
    and this image deploy independently.
    """
    pw, browser, context = _get_browser()
    try:
        page = _page(context, url)
        img_bytes = page.screenshot(full_page=full_page)
        out = {"image": base64.b64encode(img_bytes).decode("utf-8")}
        out.update(_where(page, context))
        return out
    finally:
        _release(pw, browser)


def scrape_text(url=None, selector=None):
    """Extract text content from the bot's tab."""
    pw, browser, context = _get_browser()
    try:
        page = _page(context, url)
        if selector:
            elements = page.query_selector_all(selector)
            return "\n\n".join(el.inner_text() for el in elements)
        return page.inner_text("body")
    finally:
        _release(pw, browser)


def extract_data(url=None, selectors=None):
    """Extract structured data from the bot's tab using CSS selectors."""
    pw, browser, context = _get_browser()
    try:
        page = _page(context, url)
        result = {}
        for name, sel in (selectors or {}).items():
            elements = page.query_selector_all(sel)
            texts = [el.inner_text() for el in elements]
            result[name] = texts if len(texts) != 1 else texts[0]
        return result
    finally:
        _release(pw, browser)


# Closedhand's own pointer, drawn in the page it is working on in the visible
# browser, so the person sees where it goes, what it presses and where it
# types: a press used to land with nothing moving, and a page being worked on
# looked like one nobody was at (2026-12-21). It takes no clicks, is no part of
# what is read back (a closed shadow root outside the page's body), sits above
# a site's own dialogs, breathes while Closedhand thinks, and leaves by itself
# once nothing has happened for a while. Built without markup or style tags,
# which some sites refuse.
_POINTER_JS = r"""
(o) => {
  const root = document.documentElement;
  if (!root || !root.animate) return 0;
  const NS = 'http://www.w3.org/2000/svg';
  let p = document.__chPointer;
  if (o.hide) { if (p) p.host.style.setProperty('visibility', 'hidden', 'important'); return 0; }
  const w = innerWidth, h = innerHeight;
  if (!p || !p.host.isConnected) {
    const host = document.createElement('closedhand-pointer');
    host.setAttribute('aria-hidden', 'true');
    const css = { all: 'initial', position: 'fixed', left: '0', top: '0', right: 'auto', bottom: 'auto', width: '0', height: '0', margin: '0', padding: '0', border: '0',
      background: 'none', overflow: 'visible', display: 'block', 'pointer-events': 'none', 'z-index': '2147483647' };
    for (const k in css) host.style.setProperty(k, css[k], 'important');
    const svg = document.createElementNS(NS, 'svg');
    for (const [k, v] of Object.entries({ width: '80', height: '80', viewBox: '-40 -40 80 80' })) svg.setAttribute(k, v);
    Object.assign(svg.style, { position: 'absolute', left: '-40px', top: '-40px', overflow: 'visible', pointerEvents: 'none' });
    const add = (tag, at) => { const el = document.createElementNS(NS, tag); for (const k in at) el.setAttribute(k, at[k]); svg.appendChild(el); return el; };
    const halo = add('circle', { r: '20', fill: '#D8624B', opacity: '0.16' });
    const ring = add('circle', { r: '20', fill: 'none', stroke: '#D8624B', 'stroke-width': '3', opacity: '0' });
    const arrow = add('path', { d: 'M0 0 L0 25 L6.6 19 L11.2 29.4 L16 27.3 L11.4 17.2 L20 16.6 Z', fill: '#D8624B', stroke: '#fff', 'stroke-width': '2.4', 'stroke-linejoin': 'round' });
    arrow.style.filter = 'drop-shadow(0 1px 2px rgba(0,0,0,.45))';
    // What moves is inside, where the site's own styles cannot reach it.
    const hand = document.createElement('div');
    hand.style.cssText = 'position:absolute;left:0;top:0;width:0;height:0';
    hand.appendChild(svg);
    host.attachShadow({ mode: 'closed' }).appendChild(hand);
    root.appendChild(host);
    const at = o.from || { x: Math.round(w * 0.62), y: Math.round(h * 0.6) };
    p = document.__chPointer = { host, hand, halo, ring, arrow, x: at.x, y: at.y };
    hand.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
    halo.animate([{ transform: 'scale(.8)', opacity: 0.1 }, { transform: 'scale(1.25)', opacity: 0.24 }, { transform: 'scale(.8)', opacity: 0.1 }], { duration: 2400, iterations: Infinity, easing: 'ease-in-out' });
  }
  p.host.style.removeProperty('visibility');
  // Above whatever the site has put on top, its own dialogs included.
  if (p.host.showPopover) {
    if (!p.host.hasAttribute('popover')) p.host.setAttribute('popover', 'manual');
    try { if (p.host.matches(':popover-open')) p.host.hidePopover(); p.host.showPopover(); } catch (e) {}
  }
  clearTimeout(p.gone);
  p.gone = setTimeout(() => { p.hand.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 400, fill: 'forwards' }).onfinish = () => p.host.remove(); }, o.stay);
  const inside = (v, most) => Math.max(2, Math.min(most - 6, v));
  const to = o.to ? { x: inside(o.to.x, w), y: inside(o.to.y, h) } : { x: inside(p.x, w), y: inside(p.y, h) };
  const from = { x: p.x, y: p.y };
  const dx = to.x - from.x, dy = to.y - from.y, far = Math.hypot(dx, dy);
  const place = (x, y) => 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px)';
  p.hand.style.transform = place(to.x, to.y);
  p.x = to.x; p.y = to.y;
  if (far < 2) return 0;
  // A hand's path: a slight curve, quick off and easing in to its target.
  const bend = Math.min(60, far * 0.12), cx = from.x + dx / 2 - (dy / far) * bend, cy = from.y + dy / 2 + (dx / far) * bend;
  const frames = [];
  for (let i = 0; i <= 16; i++) {
    const t = i / 16, u = 1 - t;
    frames.push({ transform: place(u * u * from.x + 2 * u * t * cx + t * t * to.x, u * u * from.y + 2 * u * t * cy + t * t * to.y) });
  }
  const ms = Math.round(Math.max(120, Math.min(300, 100 + far * 0.22)));
  p.hand.animate(frames, { duration: ms, easing: 'cubic-bezier(.3,.05,.2,1)' });
  return ms;
}
"""

_POINTER_PRESS_JS = r"""
() => {
  const p = document.__chPointer;
  if (!p) return false;
  p.arrow.animate([{ transform: 'scale(1)' }, { transform: 'scale(.82)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'ease-out' });
  p.ring.animate([{ transform: 'scale(.35)', opacity: 0.9 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: 480, easing: 'ease-out' });
  return true;
}
"""

# Scrolled to as a person would, and only when it is out of sight.
_INTO_VIEW_JS = r"""
(el) => new Promise((done) => {
  const r = el.getBoundingClientRect();
  if (r.top >= 40 && r.bottom <= innerHeight - 20) return done(false);
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  let last = null, still = 0, looks = 0;
  const look = () => {
    const y = el.getBoundingClientRect().top;
    still = last !== null && Math.abs(y - last) < 0.5 ? still + 1 : 0;
    last = y;
    if (still >= 2 || ++looks > 16) done(true); else setTimeout(look, 50);
  };
  setTimeout(look, 50);
})
"""

# Longer than the LLM takes over a step, so the pointer stays while it thinks.
POINTER_STAYS_MS = 45000


def _point(page, to=None):
    """Glide Closedhand's pointer to `to`, or show it where it was, on the
    screen the person can watch. Only ever for show: nothing here may fail or
    hold up a step."""
    global _pointer_at
    if not _on_screen:
        return
    try:
        ms = _ask(page, _POINTER_JS, {"to": to, "from": _pointer_at, "stay": POINTER_STAYS_MS}, timeout=800)
        if to:
            _pointer_at = to
        if ms:
            page.wait_for_timeout(ms)
    except Exception:
        pass


def _point_at(page, element, press=True, along=0.5):
    """Bring what a step acts on into view, glide to it and press. along: how
    far across it, the far end for a box, clear of the words being typed."""
    if not _on_screen:
        return
    try:
        element.evaluate(_INTO_VIEW_JS)
        box = element.bounding_box()
        if not box:
            return
        _point(page, {"x": box["x"] + box["width"] * along, "y": box["y"] + box["height"] / 2})
        if press:
            _ask(page, _POINTER_PRESS_JS, timeout=500)
            page.wait_for_timeout(60)
    except Exception:
        pass


def _hide_pointer(page):
    """Out of a picture taken for the LLM or the person."""
    if _on_screen:
        try:
            _ask(page, _POINTER_JS, {"hide": True}, timeout=500)
        except Exception:
            pass


# Why a step's element cannot be used at all, or null.
_STOPPED_JS = r"""
([selector, numbered]) => {
  let all;
  const inside = (root) => Array.from(root.querySelectorAll('*')).flatMap((e) => (e.shadowRoot ? [...e.shadowRoot.querySelectorAll(selector), ...inside(e.shadowRoot)] : []));
  try { all = Array.from(document.querySelectorAll(selector)); if (!all.length) all = inside(document); } catch (e) { return null; }
  if (!all.length) return numbered ? 'That number is no longer on the page, which has changed since it was read. Use the numbers in this outline.' : null;
  const over = Array.from(document.querySelectorAll('dialog[open]')).filter((x) => x.matches(':modal')).pop();
  const top = (el) => { while (el.getRootNode && el.getRootNode().host) el = el.getRootNode().host; return el; };
  if (over && !all.some((el) => over.contains(top(el)))) return 'A dialog is open over the page and has to be answered or closed first. It is in this outline.';
  return null;
}
"""

# Which choice of a list is meant: by its words, exactly or as the only one that
# contains them, never the first of several. The site's own value for it only
# when no words match: "2" can be its value for "4 guests".
_CHOICE_JS = r"""
(el, said) => {
  const norm = (t) => String(t || '').replace(/\s+/g, ' ').trim().toLowerCase();
  const all = Array.from(el.options).filter((o) => !o.disabled), want = norm(said);
  if (!want) return null;
  const exact = all.find((o) => norm(o.text) === want);
  if (exact) return exact.index;
  const near = all.filter((o) => norm(o.text).includes(want));
  if (near.length) return near.length === 1 ? near[0].index : null;
  const code = all.find((o) => norm(o.value) === want);
  return code ? code.index : null;
}
"""

# The longest a text takes to type, whatever its length: at 25 ms a letter a
# long one ran past the time a step has.
TYPING_MS = 3000


def _pace(text):
    return max(1, min(25, TYPING_MS / max(1, len(text))))


def _do(page, context, step):
    """Run one step on an already-connected page. The single-action helpers and
    batch both go through here, so there is exactly one implementation of what
    "click" means."""
    action = step.get("action")
    selector = step.get("selector")
    # A number from the outline names its element exactly.
    if step.get("ref") not in (None, ""):
        selector = '[data-ch-ref="%d"]' % int(step["ref"])
    # The step before waited for the page, so what is not there is not coming.
    timeout = int(step.get("timeout") or (3000 if action in ("click", "fill") else 6000))

    if action == "goto":
        _goto(page, step["url"])
        return dict({"went_to": step["url"]}, **_where(page, context))
    if action == "clear":
        # The page about to be handed to the person (lib/sign-in-wall.js
        # openForPerson): cleared of what is in the way, waiting a moment
        # for a dialog that is late to show. Theirs now: no pointer on it.
        _hide_pointer(page)
        _clear_in_the_way(page, wait_ms=min(int(step.get("wait_ms") or HANDOFF_WAIT_MS), 5000))
        # Signed in once, signed in for next time: "Keep me signed in" ticked.
        _tick_stay(page)
        return _where(page, context)
    if action == "sign_in_code":
        return _sign_in_code(page, step)
    if action == "outline":
        return dict({"outline": _outline(page)}, **_where(page, context))
    if action == "page_text":
        # The whole visible text, for the spend check to read a checkout, and
        # the page itself for Closedhand's one page reader.
        try:
            text = page.inner_text("body")
            html = page.content()
        except Exception:
            text, html = "", ""
        return dict({"text": text, "html": html}, **_where(page, context))
    if action == "screenshot":
        _hide_pointer(page)
        img = page.screenshot(full_page=bool(step.get("full_page")))
        return dict({"image": base64.b64encode(img).decode("utf-8")}, **_where(page, context))
    if action == "scrape_text":
        if selector:
            text = "\n\n".join(el.inner_text() for el in page.query_selector_all(selector))
        else:
            text = page.inner_text("body")
        return dict({"text": text[:8000]}, **_where(page, context))
    if action == "extract_data":
        out = {}
        for name, sel in (step.get("selectors") or {}).items():
            texts = [el.inner_text() for el in page.query_selector_all(sel)]
            out[name] = texts if len(texts) != 1 else texts[0]
        return dict({"data": out}, **_where(page, context))
    if action == "wait_for":
        try:
            page.wait_for_selector(selector, timeout=int(step.get("timeout") or 15000),
                                   state=step.get("state") or "visible")
            found = True
        except Exception:
            found = False
        return dict({"found": found, "selector": selector}, **_where(page, context))
    if action == "press":
        key = step.get("key")
        if selector:
            _point_at(page, page.locator(selector).first, press=False)
            page.press(selector, key)
        else:
            page.keyboard.press(key)
        page.wait_for_timeout(600)
        return dict({"pressed": key}, **_where(page, context))
    if action == "eval_js":
        if step.get("ours"):
            # Closedhand's own question of the page (lib/spend-guard.js), no
            # part of the job: never counted as a look, never held.
            return dict({"ok": True, "result": page.evaluate(step.get("script"))}, **_where(page, context))
        return _run_script(page, context, str(step.get("script") or ""))
    if action == "download":
        # A file a site gives (a ticket, a receipt, an invoice), kept whole:
        # by a link to it (link), or by the button or link on the page that
        # downloads it (ref). A ticket behind an email's "View tickets"
        # button was never an attachment, so Closedhand thought it had none,
        # and drew one of its own for a claim form.
        def got(body, name, mime, src):
            if not body:
                return dict({"downloaded": False, "error": "The file came back empty."}, **_where(page, context))
            if len(body) > DOWNLOAD_MAX_BYTES:
                return dict({"downloaded": False, "error": f"The file is {len(body) // 1000000} MB; at most {DOWNLOAD_MAX_BYTES // 1000000} MB is kept."}, **_where(page, context))
            return dict({"downloaded": True, "file": {"name": name or "file", "mimeType": mime or "application/octet-stream",
                                                       "base64": base64.b64encode(body).decode("ascii"), "from": src}}, **_where(page, context))
        link = step.get("link")
        try:
            if link:
                resp = context.request.get(link, timeout=30000)
                mime = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                if not resp.ok:
                    return dict({"downloaded": False, "error": f"The link answered {resp.status}."}, **_where(page, context))
                if mime in ("text/html", "application/xhtml+xml", ""):
                    # A page, not the file: open it, so its download button can be given.
                    _goto(page, link)
                    _mark(page)
                    return dict({"downloaded": False, "page": True, "outline": _outline(page),
                                 "hint": "The link opens a page, not a file. Download with ref: the [number] of its download button or link."}, **_where(page, context))
                disp = resp.headers.get("content-disposition") or ""
                m = re.search(r'filename\*?=(?:UTF-8\'\')?"?([^";]+)', disp)
                name = m.group(1) if m else (link.split("?")[0].rstrip("/").split("/")[-1] or "file")
                return got(resp.body(), name, mime, resp.url)
            if not selector:
                return dict({"downloaded": False, "error": "download needs a link (url) or the [number] of the download button (ref)."}, **_where(page, context))
            target = page.locator(selector).nth(int(step.get("index") or 0))
            target.scroll_into_view_if_needed(timeout=timeout)
            try:
                with page.expect_download(timeout=20000) as dl:
                    target.click(timeout=timeout)
                d = dl.value
                # Attached to a browser already running, Playwright does not
                # keep a download itself ("canceled"): the file is fetched
                # from where it came, with the same sign-in.
                body, mime = b"", None
                try:
                    path = d.path()
                    body = open(path, "rb").read() if path else b""
                except Exception:
                    pass
                if not body and (d.url or "").startswith("data:"):
                    head, _, data = d.url.partition(",")
                    mime = head[5:].split(";")[0] or None
                    body = base64.b64decode(data) if ";base64" in head else data.encode("utf-8")
                elif not body and (d.url or "").startswith("http"):
                    resp = context.request.get(d.url, timeout=30000)
                    if not resp.ok:
                        return dict({"downloaded": False, "error": f"The file's link answered {resp.status}."}, **_where(page, context))
                    body, mime = resp.body(), (resp.headers.get("content-type") or "").split(";")[0].strip() or None
                return got(body, d.suggested_filename, mime, d.url)
            except Exception:
                # A link that shows the file instead of downloading it (a PDF
                # opened in its own tab, or in this one): the file it shows.
                page.wait_for_timeout(1500)
                shown = [p for p in context.pages if _OURS.match(p.url or "") and not p.url.startswith("about:")]
                for p in [page] + [p for p in reversed(shown) if p is not page]:
                    resp = context.request.get(p.url, timeout=30000)
                    mime = (resp.headers.get("content-type") or "").split(";")[0].strip().lower()
                    if resp.ok and mime not in ("text/html", "application/xhtml+xml", ""):
                        return got(resp.body(), p.url.split("?")[0].rstrip("/").split("/")[-1] or "file", mime, resp.url)
                raise
        except Exception as e:
            return dict({"downloaded": False, "error": f"{type(e).__name__}: {e}", "outline": _outline(page)}, **_where(page, context))
    if action == "upload":
        # A file the person has (an attachment of theirs) put into the page's
        # file box: a delay claim stopped at "upload your receipt" with the
        # receipt in their mail, as nothing here could choose a file.
        files = [{"name": f.get("name") or "file", "mimeType": f.get("mimeType") or "application/octet-stream",
                  "buffer": base64.b64decode(f.get("base64") or "")} for f in (step.get("files") or [])]
        if not files:
            return dict({"uploaded": False, "error": "No file came with the step."}, **_where(page, context))
        boxes = page.locator("input[type=file]")
        try:
            target = page.locator(selector).nth(int(step.get("index") or 0)) if selector else None
            if target is not None and target.evaluate("el => el.tagName === 'INPUT' && el.type === 'file'"):
                target.set_input_files(files, timeout=timeout)
            elif target is not None:
                # A button or label that opens the file picker: the picker is
                # answered with the files and never shows. One that opens none
                # leaves the page's only file box, if it has just one.
                try:
                    target.scroll_into_view_if_needed(timeout=timeout)
                    with page.expect_file_chooser(timeout=8000) as chooser:
                        target.click(timeout=timeout)
                    chooser.value.set_files(files)
                except Exception:
                    if boxes.count() != 1:
                        raise
                    boxes.first.set_input_files(files, timeout=timeout)
            elif boxes.count() == 1:
                boxes.first.set_input_files(files, timeout=timeout)
            else:
                return dict({"uploaded": False, "error": f"The page has {boxes.count()} file boxes: give the [number] of the upload button or box with ref.",
                             "outline": _outline(page)}, **_where(page, context))
        except Exception as e:
            return dict({"uploaded": False, "error": f"{type(e).__name__}: {e}", "outline": _outline(page)}, **_where(page, context))
        page.wait_for_timeout(1200)
        return dict({"uploaded": [f["name"] for f in files]}, **_where(page, context))
    if action in ("click", "fill"):
        key = "clicked" if action == "click" else "filled"
        at = _holding(page, step)
        # A number is written on what was there when the page was read, so one
        # that is gone never comes back, and nothing behind an open dialog can
        # be pressed. Said at once: these waited 6 and 30 seconds for nothing
        # while the person watched a still screen (2026-12-22).
        by_label = None
        stopped = at.evaluate(_STOPPED_JS, [selector, step.get("ref") not in (None, "")])
        if stopped:
            return dict({key: False, "error": stopped, "outline": _outline(page)}, **_where(page, context))
        # What has a number is in the page already: closed, it opens at once or
        # not at all.
        if step.get("ref") not in (None, ""):
            timeout = min(timeout, 2000)
            if action == "click" and at.eval_on_selector(selector, _LABEL_JS):
                by_label, selector = selector, "[data-ch-label]"
        try:
            # Any match on view will do: the first may be a hidden copy, and
            # words standing on the page were said not to be there (2026-12-26).
            at.wait_for_selector(selector + (" >> visible=true" if action == "click" else ""), timeout=timeout, state="visible")
        except Exception:
            return dict({key: False,
                         "error": "That number is on the page but closed or hidden now: open what holds it first, in the same batch if you like."
                                  if step.get("ref") not in (None, "") else f"No visible element matched {selector!r} within {timeout}ms.",
                         "hint": "Do not guess again. Act on a [number] from this outline with ref.",
                         "outline": _outline(page)}, **_where(page, context))

        if action == "click":
            index = int(step.get("index") or 0)
            elements = at.query_selector_all(selector)
            if step.get("index") is None:
                shown = [e for e in elements if _shown(e)]
                # Several on view and no index: which one is meant is a guess.
                # The first of them was a post's share button, not the
                # conversation, and a stranger's video went as the message
                # (2026-12-09).
                if len(shown) > 1:
                    return dict({"clicked": False,
                                 "error": f"Selector {selector!r} matches {len(shown)} elements on view, so which one it means is a guess.",
                                 "hint": "Act on a [number] from this outline with ref.",
                                 "outline": _outline(page)}, **_where(page, context))
                if shown:
                    elements = shown
            if index >= len(elements):
                return dict({"clicked": False,
                             "error": f"Selector {selector!r} matched {len(elements)} elements, no index {index}.",
                             "outline": _outline(page)}, **_where(page, context))
            # A dropdown opens outside the page, where no key or press reaches
            # it: arrows and Enter meant for its list sent the form instead,
            # empty (2026-12-22).
            if elements[index].evaluate("el => el.tagName === 'SELECT'"):
                return dict({"clicked": False, "error": "This is a dropdown, which is not opened: choose with fill, its text one of the choices in the outline.",
                             "outline": _outline(page)}, **_where(page, context))
            _point_at(page, elements[index])
            elements[index].scroll_into_view_if_needed()
            try:
                elements[index].click(timeout=timeout)
            except Exception as e:
                # Pressed, with the page it leads to still opening when the
                # time ran out: said as not pressed, "Add to basket" was
                # pressed again and two were in the basket (2026-12-23).
                if "click action done" in str(e):
                    return dict({"clicked": True, "selector": selector, "index": index, "matches": len(elements),
                                 "note": "Pressed. The page it leads to is still loading: wait for it or open it, and do not press again."}, **_where(page, context))
                if "performing click action" in str(e):
                    return dict({"clicked": None, "error": "It may have been pressed: the page stopped answering during the press. Look at what it would have changed before pressing again.",
                                 "outline": _outline(page)}, **_where(page, context))
                if _greyed(elements[index]):
                    return dict({"clicked": False, "error": "This button is greyed out, so the page does not take a press.", "hint": _greyed_hint(page.url, page),
                                 "outline": _outline(page)}, **_where(page, context))
                return dict({"clicked": False, "error": f"It could not be pressed, something may be over it: {str(e).split(chr(10))[0][:160]}",
                             "outline": _outline(page)}, **_where(page, context))
            page.wait_for_timeout(100)
            _mark(page)  # the click may have followed a link to another origin
            if by_label:  # a label that is for nothing chooses nothing by itself
                try:
                    at.eval_on_selector(by_label, "(e) => { if (e.type === 'radio' && !e.checked) e.click(); }")
                except Exception:
                    pass  # it led to another page
            return dict({"clicked": True, "selector": selector, "index": index,
                         "matches": len(elements)}, **_where(page, context))

        _point_at(page, at.locator(selector).first, along=0.9)
        # A list to choose from takes one of its choices, and a date or a
        # slider its value: neither can be typed into letter by letter.
        sort = at.eval_on_selector(selector, "el => el.tagName === 'SELECT' ? 'select' : /^(date|time|month|week|datetime-local|range|color)$/.test(el.type || '') ? 'value' : ''")
        if sort:
            said = str(step.get("text") or "").strip()
            try:
                if sort == "select":
                    choice = at.eval_on_selector(selector, _CHOICE_JS, said)
                    if choice is None:
                        return dict({"filled": False, "error": f"The list has no choice {said!r}, or more than one like it.",
                                     "outline": _outline(page)}, **_where(page, context))
                    at.select_option(selector, index=choice, timeout=timeout)
                else:
                    at.fill(selector, said, timeout=timeout)
                    if said and not at.input_value(selector, timeout=timeout):
                        raise ValueError(f"The box did not take {said!r}.")
            except Exception as e:
                hint = "A date is typed as 2027-01-31, a time as 19:30." if sort == "value" else None
                return dict({"filled": False, "error": f"{type(e).__name__}: {str(e)[:200]}", "hint": hint, "outline": _outline(page)}, **_where(page, context))
            if step.get("submit"):
                page.keyboard.press("Enter")
                page.wait_for_timeout(100)
            return dict({"filled": True, "selector": selector, "submitted": bool(step.get("submit"))}, **_where(page, context))
        at.click(selector, timeout=timeout)
        # Whatever the box held goes first: typing after it added to it, so a
        # name filled twice came out as both names.
        at.fill(selector, "")
        # Character by character: rich editors listen for real key events and
        # ignore a value that simply appears. A line break is a new line,
        # typed as Shift+Enter, never Enter: in a chat box Enter sends, and
        # only submit may press it. A one-line box takes a space instead.
        lines = str(step.get("text") or "").replace("\r\n", "\n").replace("\r", "\n").split("\n")
        pace = _pace(str(step.get("text") or ""))
        multiline = at.eval_on_selector(selector, "el => el.tagName === 'TEXTAREA' || el.isContentEditable")
        for i, line in enumerate(lines):
            if i:
                if multiline:
                    page.keyboard.press("Shift+Enter")
                else:
                    page.keyboard.type(" ", delay=pace)
            if line:
                page.keyboard.type(line, delay=pace)
        if step.get("dismiss_popup"):
            # Autocomplete panels (an @ mention, an emoji picker) swallow Enter to
            # pick a suggestion instead of submitting. Close it first.
            page.keyboard.press("Escape")
            page.wait_for_timeout(300)
        if step.get("submit"):
            page.keyboard.press("Enter")
            page.wait_for_timeout(100)
        return dict({"filled": True, "selector": selector,
                     "submitted": bool(step.get("submit"))}, **_where(page, context))

    return {"error": f"Unknown action {action!r}"}


# After these the page has usually changed, so the step brings back its
# outline: the next step can act on a number without a separate look.
_CHANGES_PAGE = ("goto", "click", "fill", "press", "upload")


# A button still grey after several choices on the same page, said at the fourth
# and once more later: jobs seldom press one, they write scripts to find out why
# it is grey, so what a press would answer is said unasked (2026-12-26).
_STAYS_GREY_JS = r"""(steps) => {
  const seen = window.__chGrey || (window.__chGrey = new Map());
  let said = '';
  for (const b of document.querySelectorAll('button:disabled, input[type=submit]:disabled')) {
    const r = b.getBoundingClientRect(), t = (b.innerText || b.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!r.width || !r.height || t.length < 3) continue;
    const was = seen.get(b) || 0, n = was + steps;
    seen.set(b, n);
    if (!said && ((was < 4 && n >= 4) || (was < 9 && n >= 9))) said = t;
  }
  return said;
}"""


def _with_outline(page, res, step):
    if ((step.get("action") in _CHANGES_PAGE and not res.get("error")) or res.get("pressed") or res.get("sent") or res.get("held_back")) and "outline" not in res:
        res["outline"] = _outline(page)
        _note_grey(page, res, 1)
    return res


def _note_grey(page, res, steps):
    try:
        grey = steps and page.evaluate(_STAYS_GREY_JS, steps)
        if grey:
            res["note"] = f"\"{grey}\" is still greyed out. {_greyed_hint(page.url, page)}"
    except Exception:
        pass  # another page is opening


# After these, a dialog that shows on the same page is the task's own (it
# pressed something that opened it), so it is left for the task to use.
_ACTS = ("click", "press", "upload", "eval_js")


def _target(step):
    """What a step acts on, as a selector: a dialog it acts in is its own."""
    if step.get("ref") not in (None, ""):
        return '[data-ch-ref="%d"]' % int(step["ref"])
    return step.get("selector") or None


def _shown(element):
    try:
        return element.is_visible()
    except Exception:
        return False


# Scripts of the job's own. Reading a page and making the same press many times
# are what they are best at. Left to themselves they also sent a site a change
# it had already been sent, sent one the page was still holding back, and gave
# no sign of having sent anything (2026-12-26). So the browser watches what a
# script itself sends, told from what the page sends by who called: a press the
# script makes on the page's own button is the page's, with all its checks.
_SCRIPT = "ch-script.js"
SCRIPT_MS = 45000  # inside a step's 60 seconds, so what it did so far is told
_SENT_FOR = 1800  # a change is remembered this long, in seconds
_sends = {}  # (method, address, body's mark) -> {"at", "status"}, by page or script
_loads = set()  # what pages ask for by themselves as they open: reads, whatever the method
_page_paths = set()  # what the page itself has sent
_acting = False
# A page whose button stays grey: its site, and how many looks since that was
# said. One job read the site's code with 25 scripts, ran out of steps and never
# said the page could not do it (2026-12-26).
_stuck = {"site": None, "looks": 0, "page": "", "at": 0, "button": ""}
# Told to stop, then no more scripts, then nothing more on that site. Jobs that
# did get through never needed more than four looks.
_LOOKS, _NO_SCRIPTS, _NO_MORE = 6, 8, 11
_watched = weakref.WeakSet()


def _mark_of(text):
    h = 0
    raw = (text or "").encode("utf-16-le", "surrogatepass")
    for i in range(0, len(raw), 2):
        h = (h * 31 + raw[i] + (raw[i + 1] << 8)) & 0xFFFFFFFF
    return f"{len(raw) // 2}.{h}"


_taken = []  # changes a site took in this job: {"site", "what", "at"}


def _names_in(body):
    """What a request carries, by name, or None where it has no names."""
    try:
        v = json.loads(body)
        return sorted(v) if isinstance(v, dict) else None
    except ValueError:
        return sorted(parse_qs(body, keep_blank_values=True)) or None


def _already(url):
    """Said when a page is opened again. A booking's link went on showing the
    old day after the change had gone through, and the job made it twice more
    (2026-12-26)."""
    mine = [t for t in _taken if t["site"] == _site(url) and time.time() - t["at"] < _SENT_FOR]
    if not mine:
        return None
    return (f"Already done in this job: this site took {len(mine)} change{'s' if len(mine) > 1 else ''}, the last {mine[-1]['what']}. A page or a link opened again may show an old copy for a while, "
            "so how it looks is no reason to make a change again, or to try one out. Go by what the site said when it took it, and tell the person if the two differ.")


def _watch_sends(page):
    """What this tab sends its site, noted as it goes."""
    if page in _watched:
        return
    _watched.add(page)

    def key(r):
        if r.method in ("GET", "HEAD", "OPTIONS") or r.resource_type not in ("fetch", "xhr", "document"):
            return None
        try:
            body = r.post_data or ""
        except Exception:
            return None  # not text
        return (r.method, r.url.split("#")[0], _mark_of(body))

    def sent(r):
        k = key(r)
        if not k:
            return
        path = k[1].split("?")[0]
        if not _acting:
            _loads.add(path)
        _page_paths.add(path)
        _sends[k] = {"at": time.time(), "status": 0, "acting": _acting, "names": _names_in(r.post_data or "")}
        while len(_sends) > 400:
            _sends.pop(next(iter(_sends)))

    def came(res):
        k = key(res.request)
        if k in _sends:
            _sends[k]["status"] = res.status
            if res.status < 400 and k[1].split("?")[0] not in _loads:
                _stuck.update(site=None, looks=0)  # the page lets things through
                if _sends[k].get("acting") and _site(k[1]) == _site(page.url):
                    _taken.append({"site": _site(k[1]), "what": f"{k[0]} {urlparse(k[1]).path} (answered {res.status})", "at": time.time()})
                    del _taken[:-500]

    page.on("request", sent)
    page.on("response", came)


_WATCH_JS = r"""({ sends, loads, paths, name, stuck, shapes }) => {
  if (window.__chScript) window.__chScript.undo();
  const G = window.__chScript = { sent: [], pressed: 0, held: [] };
  const undo = [];
  G.undo = () => { while (undo.length) undo.pop()(); };
  const put = (o, k, make) => {
    const was = Object.getOwnPropertyDescriptor(o, k);
    if (!was || !was.configurable) return;
    const now = make(was);
    Object.defineProperty(o, k, now);
    undo.push(() => { const is = Object.getOwnPropertyDescriptor(o, k); if (is && is.value === now.value && is.get === now.get && is.set === now.set) Object.defineProperty(o, k, was); });
  };
  // Whether the script called this, and not the page's own code.
  const ours = (past = 3) => {
    const at = (new Error().stack || '').split('\n').slice(past).find((l) => !/^\s+at (?:new )?(?:async )?[\w.]+ \(<anonymous>\)$/.test(l));
    return !!at && at.includes(name);
  };
  const mark = (t) => { let h = 0; for (let i = 0; i < t.length; i++) h = (h * 31 + t.charCodeAt(i)) >>> 0; return t.length + '.' + h; };
  const said = (b) => b == null ? '' : typeof b === 'string' ? b : b instanceof URLSearchParams ? b.toString() : b instanceof FormData ? JSON.stringify([...b].map(([k, v]) => [k, typeof v === 'string' ? v : v.name])) : '';
  const words = (t) => (t || '').replace(/\s+/g, ' ').trim().slice(0, 80);
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const reads = (url, body) => {
    if (loads.includes(url.split('?')[0])) return true;
    const last = new URL(url).pathname.split('/').filter(Boolean).pop() || '';
    if (/graphql/i.test(url)) return !/\bmutation\b/.test(body) && /\bquery\b|^\s*\{/.test(body);
    return /^(search|query|find|filter|lookup|suggest|autocomplete|typeahead|get|fetch|count|preview)(?![a-z])/.test(last);
  };
  const stop = (why) => { if (G.held.length < 5 && !G.held.includes(why)) G.held.push(why); return new Error(why); };
  // Null where it may go, or what is wrong with sending it.
  const wrong = (method, url, body) => {
    if (/^(GET|HEAD|OPTIONS)$/i.test(method) || reads(url, body)) return null;
    // The person's yes to a payment, a message or a delete is asked where its
    // button is pressed (lib/send-gate.js, lib/spend-guard.js).
    const op = /graphql/i.test(url) ? (/\bmutation\b\s*(\w*)/.exec(body) || [])[1] || '' : '';
    const asks = method === 'DELETE' ? ['delete'] : /(?:^|[^a-z])(send|pay|payments?|checkout|purchase|buy|delete|remove|publish|comments?|messages?|transfer|donate)(?![a-z])/i.exec((new URL(url).pathname + ' ' + op).replace(/([a-z])([A-Z])/g, '$1 $2'));
    if (asks) return stop(`Not sent: ${method} ${new URL(url).pathname} looks like a ${asks[asks.length - 1].toLowerCase()}, which is done with the page's own button, never by a request of the script's, so that the person can be asked.`);
    const path = new URL(url).pathname, k = [method, url, mark(body)].join(' '), was = sends[k];
    if (was && (was.status >= 200 && was.status < 400)) return stop(`Not sent: ${method} ${path} with exactly this was already sent, and the site took it (${was.status}). Sent again it could be done twice. Open the page and read how it stands now.`);
    if (was && was.at > performance.timeOrigin) return stop(`Not sent: ${method} ${path} with exactly this was already sent and ${was.status ? 'answered ' + was.status : 'has had no answer'}, which does not say it failed: it may have gone through. Open the page that shows the result first, and send it again only if it is not there.`);
    // One sent to a page's own address says at least what the page says there:
    // an empty one, sent to see what came back, was taken as a change.
    const usual = shapes.filter(([p]) => p === url.split('?')[0]).map(([, names]) => names);
    if (usual.length) {
      let has = [];
      try { has = Object.keys(JSON.parse(body)); } catch { has = [...new URLSearchParams(body).keys()]; }
      if (!usual.some((names) => names.every((n) => has.includes(n)))) return stop(`Not sent: the page itself sends ${path} with ${usual[usual.length - 1].slice(0, 12).join(', ')}, and this left some out. The site may take it all the same, as a change nobody asked for. Never send one to see what it answers.`);
    }
    if (!paths.includes(url.split('?')[0])) {
      const grey = [...document.querySelectorAll('button:disabled, input[type=submit]:disabled')].find((b) => shown(b) && words(b.innerText || b.value).length > 2 && !/^(back|prev|next|first|last|undo|redo)/i.test(words(b.innerText || b.value)));
      if (grey) return stop(`Not sent: the page itself is not letting this through yet, its button "${words(grey.innerText || grey.value)}" is greyed out, and a script would skip what it checks. Finish what the page asks and press its own button.`);
      // Sent from another page of the site, where the grey button is not on view.
      if (stuck) return stop('Not sent: the page this is done on keeps its button greyed out, and sending it from another page of the site skips the same checks. If its own buttons will not do it, it cannot be done here: say so.');
    }
    return null;
  };
  const note = (method, url, body) => {
    if (/^(GET|HEAD|OPTIONS)$/i.test(method) || reads(url, body)) return null;
    const it = { method, url, mark: mark(body), at: Date.now(), status: 0, answer: '' };
    sends[[method, url, it.mark].join(' ')] = it;
    G.sent.push(it);
    return it;
  };
  const FAKED = /^(x-forwarded-for|x-real-ip|forwarded|x-client-ip|true-client-ip|cf-connecting-ip|cf-ipcountry)$/i;
  const faked = () => stop('Not sent: it said it came from somewhere it does not, to get past what the site allows. If the site does not offer this here, say so.');
  const full = (u) => new URL(u, document.baseURI).href.split('#')[0];
  put(window, 'fetch', (was) => ({ ...was, value: function (input, init) {
    if (!ours()) { const done = waits(), going = was.value.apply(this, arguments); going.then(done, done); return going; }
    const req = input instanceof Request ? input : null;
    const method = String((init && init.method) || (req && req.method) || 'GET').toUpperCase(), url = full(req ? req.url : input), body = said(init && init.body);
    let heads = [];
    try { heads = [...new Headers((init && init.headers) || (req && req.headers) || {}).keys()]; } catch {}
    const no = heads.some((h) => FAKED.test(h)) ? faked() : wrong(method, url, body);
    if (no) return Promise.reject(no);
    const it = note(method, url, body), going = was.value.apply(this, arguments);
    if (it) going.then((r) => { it.status = r.status; return r.clone().text().then((t) => { it.answer = words(t) + (t.length > 80 ? '...' : ''); }); }).catch(() => {});
    return going;
  } }));
  // A script pressed a button again while the site was still answering the
  // first press, and undid it: 51 presses for 43 lists.
  // A list drawn again while it waits has new buttons by the same names.
  const busy = [];
  let pressing = null;
  const called = (el) => [el.tagName, words(el.getAttribute('aria-label')) || (el.closest('li, tr, article, [role=row], [role=listitem]') || el).textContent.replace(/\s+/g, ' ').trim().slice(0, 200)].join(' ');
  const waits = () => { const it = pressing; if (!it) return () => {}; busy.push(it); return () => { const at = busy.indexOf(it); if (at >= 0) busy.splice(at, 1); }; };
  const waiting = (el) => busy.some((b) => b.el === el || (!b.el.isConnected && b.called === called(el)));
  const X = XMLHttpRequest.prototype;
  put(X, 'open', (was) => ({ ...was, value: function (method, url) { this.__ch = [String(method).toUpperCase(), full(url)]; return was.value.apply(this, arguments); } }));
  put(X, 'setRequestHeader', (was) => ({ ...was, value: function (h) { if (FAKED.test(h) && ours()) throw faked(); return was.value.apply(this, arguments); } }));
  put(X, 'send', (was) => ({ ...was, value: function (b) {
    if (!ours() || !this.__ch) { this.addEventListener('loadend', waits()); return was.value.apply(this, arguments); }
    const no = wrong(...this.__ch, said(b));
    if (no) throw no;
    const it = note(...this.__ch, said(b));
    if (it) this.addEventListener('loadend', () => { it.status = this.status; try { it.answer = words(this.responseText); } catch {} });
    return was.value.apply(this, arguments);
  } }));
  put(Navigator.prototype, 'sendBeacon', (was) => ({ ...was, value: function (u, b) {
    if (ours()) { const no = wrong('POST', full(u), said(b)); if (no) throw no; note('POST', full(u), said(b)); }
    return was.value.apply(this, arguments);
  } }));
  // A field a script sets shows its new value, but the page only takes in what
  // it is told of: a timesheet read as filled and saved empty. React goes by
  // its own note of the last value, so it is told against the one before.
  const F = [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement].map((C) => Object.getOwnPropertyDescriptor(C.prototype, 'value').get);
  const holds = (e) => /^(checkbox|radio)$/.test(e.type) ? e.checked : F[e.tagName === 'INPUT' ? 0 : e.tagName === 'TEXTAREA' ? 1 : 2].call(e);
  const field = (e) => e instanceof Element && /^(INPUT|TEXTAREA|SELECT)$/.test(e.tagName) && !/^(hidden|file|submit|button|image|reset)$/.test(e.type);
  const fields = () => [...document.querySelectorAll('input, textarea, select')].filter(field);
  const before = new Map(fields().map((e) => [e, holds(e)]));
  const had = (e) => before.has(e) ? before.get(e) : /^(checkbox|radio)$/.test(e.type) ? e.defaultChecked : e.tagName === 'SELECT' ? holds(e) : e.defaultValue;
  const dispatch = EventTarget.prototype.dispatchEvent;
  const forget = (e) => { try { if (e._valueTracker && e._valueTracker.getValue() === String(holds(e))) e._valueTracker.setValue(String(had(e))); } catch {} };
  G.tell = () => { for (const e of fields()) if (holds(e) !== had(e)) {
    forget(e);
    before.set(e, holds(e));
    for (const t of ['input', 'change']) dispatch.call(e, new Event(t, { bubbles: true }));
  } };
  put(EventTarget.prototype, 'dispatchEvent', (was) => ({ ...was, value: function (ev) {
    if (ev && /^(input|change)$/.test(ev.type) && field(this) && ours() && holds(this) !== had(this)) { forget(this); before.set(this, holds(this)); }
    return was.value.call(this, ev);
  } }));
  // form.submit() skips the form's own checks, as no press of its button does.
  const forms = new Set(document.forms);
  const own = (f) => { const no = f && !forms.has(f) && /post/i.test(f.method) && wrong('POST', full(f.getAttribute('action') || ''), ''); if (no) throw no; };
  put(HTMLFormElement.prototype, 'submit', (was) => ({ ...was, value: function () { if (!ours()) return was.value.call(this); own(this); G.tell(); G.pressed++; return this.requestSubmit(); } }));
  put(HTMLFormElement.prototype, 'requestSubmit', (was) => ({ ...was, value: function () { if (ours()) own(this); return was.value.apply(this, arguments); } }));
  // The page greys its button until it has what it needs.
  const button = (el) => el.tagName === 'BUTTON' || (el.tagName === 'INPUT' && /^(submit|button|image)$/.test(el.type));
  const lifts = (el) => button(el) && el.disabled && ours(4) && !!stop(`Left as it was: the page greyed out "${words(el.innerText || el.value)}" itself, and taking that off skips what it checks.`);
  for (const P of [HTMLButtonElement.prototype, HTMLInputElement.prototype]) put(P, 'disabled', (was) => ({ ...was, set(v) { if (!v && lifts(this)) return; was.set.call(this, v); } }));
  put(HTMLElement.prototype, 'click', (was) => ({ ...was, value: function () {
    if (ours()) {
      if (this.disabled) stop(`Not pressed: "${words(this.innerText || this.value)}" is greyed out, so the page does not take a press.`);
      else if (waiting(this)) { stop(`Not pressed again: the site had not answered the last press of "${words(this.getAttribute('aria-label') || this.innerText || this.value)}", and a second could undo or repeat it. After each press wait until the page shows it.`); return; }
      else {
        if (button(this)) own(this.form);
        G.tell(); G.pressed++;
        const outer = pressing;
        pressing = { el: this, called: called(this) };
        try { return was.value.call(this); } finally { pressing = outer; }
      }
    }
    return was.value.call(this);
  } }));
  // Its own code run without a press is the same way round it.
  put(HTMLElement.prototype, 'onclick', (was) => ({ ...was, get() { return button(this) && this.disabled && ours() ? (stop(`Not pressed: "${words(this.innerText || this.value)}" is greyed out, and running its code yourself skips what the page checks.`), null) : was.get.call(this); } }));
  put(Element.prototype, 'removeAttribute', (was) => ({ ...was, value: function (n) { if (String(n).toLowerCase() === 'disabled' && lifts(this)) return; return was.value.apply(this, arguments); } }));
}"""
_STILL = "__ch_still_running__"


def _note_refused(res, since):
    """What the site would not take of what the step set off, which its page
    may show in a word on a button or not at all."""
    no = {}
    for (method, url, _), v in _sends.items():
        if v["at"] >= since - 0.05 and v["status"] >= 400:
            what = f"{method} {urlparse(url).path} answered {v['status']}"
            no[what] = no.get(what, 0) + 1
    if no:
        res["refused"] = [f"{what}{f', {n} times' if n > 1 else ''}" for what, n in list(no.items())[:5]]
        late = any(" 5" in what[-4:] for what in no)
        res["refused_hint"] = ("An answer in the 500s does not say it failed: read whether it went through before doing it again." if late
                               else "These were not done. Read which are left, and do only those" + (", more slowly: a few, then a wait of some seconds." if any(what.endswith("429") for what in no) else "."))


def _run_script(page, context, script):
    global _acting
    now = time.time()
    for k in [k for k, v in _sends.items() if now - v["at"] > _SENT_FOR]:
        _sends.pop(k)
    watching = False
    try:
        page.evaluate(_WATCH_JS, {"sends": {" ".join(k): {"at": v["at"] * 1000, "status": v["status"]} for k, v in _sends.items()},
                                  "loads": sorted(_loads), "paths": sorted(_page_paths), "name": _SCRIPT, "shapes": [[k[1].split("?")[0], v["names"]] for k, v in _sends.items() if v.get("names")],
                                  "stuck": bool(_stuck["site"]) and _stuck["site"] == _site(page.url) and time.time() - _stuck["at"] < 900})
        watching = True
    except Exception:
        pass
    end = f"\n//# sourceURL={_SCRIPT}"

    def timed(body):
        return page.evaluate(f"Promise.race([(async () => {body})(), new Promise((r) => setTimeout(() => r('{_STILL}'), {SCRIPT_MS}))]){end}")

    out = {"ok": True}
    whole = script.strip().rstrip(";").rstrip()
    _acting = True

    def reads_as(form):
        # Only read by the browser, never run, so nothing is done twice.
        try:
            page.evaluate(f"void {form}")
            return True
        except Exception:
            return False

    try:
        if whole and reads_as(f"(async () => ({whole}\n))"):
            value = timed(f"{{ const v = ({whole}\n); return typeof v === 'function' ? v() : v }}")
        elif reads_as(f"(() => {{ class C {{ static {{ {script}\n }} }} }})"):  # where neither return nor await may stand
            value = page.evaluate("void 0;" + script + end)  # one that opens with a function is not taken for one
        else:
            value = timed("{" + script + "\n}")
        try:
            json.dumps(value)
        except (TypeError, ValueError):
            value = str(value)
        if value == _STILL:
            out["still_running"] = f"The script has not finished after {SCRIPT_MS // 1000} seconds and goes on in the page. Do not run it again: look at the page to see how far it is."
        else:
            out["result"] = value
    except Exception as e:
        out = {"ok": False, "error": str(e)}
    finally:
        _acting = False
    did = {}
    if watching:
        try:
            did = page.evaluate("() => { const G = window.__chScript; if (G) G.tell(); return G ? { sent: G.sent.slice(-60), count: G.sent.length, pressed: G.pressed, held: G.held } : {} }") or {}
            if not out.get("still_running"):
                page.evaluate("() => { const G = window.__chScript; if (G) { G.undo(); delete window.__chScript; } }")
        except Exception:
            pass  # the script opened another page
    for x in did.get("sent") or []:
        k = (x["method"], x["url"], x["mark"])
        _sends[k] = {**_sends.get(k, {}), "at": x["at"] / 1000, "status": x["status"]}
    if did.get("held"):
        out["held_back"] = did["held"]
        if any("greyed out" in h for h in did["held"]):
            out["hint"] = _greyed_hint(page.url, page)
    if did.get("count"):
        out["sent"] = {"count": did["count"], "last": [f"{x['method']} {urlparse(x['url']).path} -> {x['status'] or 'no answer yet'} {x['answer']}".strip() for x in did["sent"][-3:]],
                       "note": "The script sent these itself, past what the page checks (days, months counted from 0, limits). Open the page again and read that it now shows exactly what was asked before saying it is done. Do not send them again."}
    if did.get("pressed"):
        out["pressed"] = did["pressed"]
    return dict(out, **_where(page, context))


_UNFINISHED_JS = r"""() => {
  const shown = (e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const called = (e) => ((e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('aria-label') || e.placeholder || e.name || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  const out = [];
  for (const e of document.querySelectorAll('input, select, textarea')) {
    if (e.disabled || !(shown(e) || (e.labels && [...e.labels].some(shown))) || !called(e)) continue;
    if (e.type === 'checkbox' ? !e.checked : e.type !== 'radio' && e.required && !e.value) out.push((e.type === 'checkbox' ? 'not ticked: ' : 'empty: ') + '"' + called(e) + '"');
  }
  return out.slice(0, 6);
}"""


def _greyed(element):
    try:
        return not element.is_enabled()
    except Exception:
        return False


# The language a page's address asks for: ?language=en-GB, &hl=de, /en-gb/.
_LANGUAGE = re.compile(r"[?&](?:lang|language|locale|culture|hl)=([a-z]{2}(?:[-_][a-z]{2})?)(?=&|#|$)|/([a-z]{2}[-_][a-z]{2})(?=/|\?|$)", re.I)


_BUTTON_JS = r"""(name) => {
  const shown = [...document.querySelectorAll('button, input[type=submit]')].filter((b) => { const r = b.getBoundingClientRect(); return r.width && r.height; });
  const said = (b) => (b.innerText || b.value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (name) return shown.some((b) => !b.disabled && said(b) === name);
  const grey = shown.find((b) => b.disabled && said(b).length > 2);
  return grey ? said(grey) : '';
}"""


def _given_up(url):
    """What is said in place of any more steps on a site that has stayed shut.
    Told to stop, a job went on for twenty steps more, wrote a page of its own
    that posted the change past the button, and never said a word."""
    if _stuck["site"] and _stuck["site"] == _site(url) and _stuck["looks"] >= _NO_MORE and time.time() - _stuck["at"] < 900:
        return (f"Not done: the browser has stopped working on this site. Its button{' \"' + _stuck['button'] + '\"' if _stuck['button'] else ''} stayed greyed out through {_stuck['looks']} looks. "
                "Answer the person now: nothing was changed, what the page would not do, and what is left to them (another way the site offers, its phone number or email).")
    return None


# A page written in its own address, to run code or send a form from.
_OWN_PAGE = re.compile(r"^\s*(?:javascript:|data:\s*(?:text/html|application/xhtml|image/svg))", re.I)
_NO_OWN_PAGE = "Only pages of a site are opened here, not one written in its own address."


def _still_stuck(page, res, action):
    """Said with every look past the first few at a site whose button is grey."""
    if _stuck["site"] and _stuck["button"] and _site(page.url) == _stuck["site"]:
        try:
            if page.evaluate(_BUTTON_JS, _stuck["button"]):
                _stuck.update(site=None, looks=0)  # it can be pressed now
        except Exception:
            pass
    if not _stuck["site"] or _site(page.url) != _stuck["site"] or action not in ("eval_js", "scrape_text", "extract_data", "outline", "goto") or res.get("pressed"):
        return
    _stuck["looks"] += 1
    if _stuck["looks"] >= _LOOKS:
        # First in the answer: after a page's worth of code it went unread.
        rest = dict(res)
        res.clear()
        res["stop"] = (f"{_stuck['looks']} looks at this site since its button was found greyed out, and nothing has gone through. More reading of its code will not open it. "
                       "Unless something it plainly asks for is still not filled in, stop here and tell the person now: nothing was changed, what the page would not do, and what is left to them (another way the site offers, or its phone number or email).")
        res.update(rest)


def _greyed_hint(url, page=None):
    """What to do about a button that stays greyed out. A restaurant's change
    page left "Find a table" grey for good in British English and worked in
    American, and the job gave the page up as closed to it (2026-12-26)."""
    if _stuck["site"] != _site(url) or time.time() - _stuck["at"] > 900:
        _stuck.update(site=_site(url), looks=0, at=time.time())
    _stuck["page"] = urlparse(url or "").path
    try:
        _stuck["button"] = (page and page.evaluate(_BUTTON_JS, "")) or _stuck["button"]
    except Exception:
        pass
    try:
        left = page.evaluate(_UNFINISHED_JS) if page else []
    except Exception:
        left = []
    out = f"Choose or fill what the page still needs{' (' + ', '.join(left) + ')' if left else ''}. If all of it is chosen, this page is broken rather than waiting: "
    m = _LANGUAGE.search(url or "")
    if m:
        now = m.group(1) or m.group(2)
        out += f"open its address again with another language in place of {now} ({'en-GB' if now.lower().replace('_', '-') == 'en-us' else 'en-US'}), which often is a working copy of the same page, and choose again. "
    else:
        out += "open its address again and choose again. "
    return out + "If that fails too, look for another way the site itself offers, or say it cannot be done here. A script of your own cannot get past it."


# Milliseconds since the page last changed, whether it is still being read in,
# and whether it says itself that it is busy.
_QUIET_JS = r"""() => {
  if (!window.__chQuiet) {
    window.__chQuiet = { at: performance.now() };
    new MutationObserver(() => { window.__chQuiet.at = performance.now(); }).observe(document, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'disabled', 'open', 'aria-expanded', 'aria-hidden', 'aria-busy'] });
  }
  const busy = Array.from(document.querySelectorAll('[aria-busy=true]')).some((e) => e.getClientRects().length);
  return [performance.now() - window.__chQuiet.at, document.readyState !== 'loading', busy];
}"""
SETTLE_MS = 8000
_ON_ITS_WAY = ("document", "xhr", "fetch", "script")


class _Settling:
    """What a step set off, waited for until the page has it: the requests it
    made are answered and the page has stopped changing. Read a fixed 0.6 s
    after the press, a shop's "Change address" gave the heading with no address
    under it, and the job went looking for them with scripts, on every kind of
    site (2026-12-23). A press that changes nothing costs no more than before,
    and a page that never rests (a countdown, a poll) is not waited out."""

    def __init__(self, page):
        self.page, self.asked, self.opened = page, {}, False
        page.on("request", self._sent)
        page.on("requestfinished", self._came)
        page.on("requestfailed", self._came)

    def _sent(self, r):
        try:
            if r.resource_type in _ON_ITS_WAY and (r.resource_type == "document" or r.frame == self.page.main_frame):
                self.asked[r] = time.monotonic()
                self.opened = self.opened or (r.resource_type == "document" and r.frame == self.page.main_frame)
        except Exception:
            pass

    def _came(self, r):
        self.asked.pop(r, None)

    def wait(self):
        page, start = self.page, time.monotonic()
        rested = start
        while True:
            page.wait_for_timeout(100)
            now = time.monotonic()
            # One held open for more than 4 s is a poll, not an answer on its way.
            coming = any(now - at < 4 for at in self.asked.values())
            try:
                quiet, read, busy = _ask(page, _QUIET_JS, timeout=500)
            except Exception:
                quiet, read, busy = 0, False, False  # another page is opening
            if coming or not read or busy:
                rested = now
            if now - start >= 0.5 and read and not coming and ((quiet >= 300 and not busy) or now - rested >= 1.5):
                break
            if now - start >= SETTLE_MS / 1000.0:
                break
        if self.opened:
            _wait_for_words([page], 200)

    def done(self):
        for what, fn in (("request", self._sent), ("requestfinished", self._came), ("requestfailed", self._came)):
            try:
                self.page.remove_listener(what, fn)
            except Exception:
                pass


def _step(page, context, step, last=True):
    """One step, with what is in the way cleared first, so it acts on the
    page and not on a dialog over it, and after it if it led to another
    page, so the outline that comes back is of the page. A dialog that
    shows on the same page after the step acted is the task's own and is
    marked so, never cleared: the task may have opened it on purpose."""
    action = step.get("action")
    if action != "clear":
        _clear_in_the_way(page, keep=_target(step))
    before = page.url
    _watch_sends(page)
    if _given_up(page.url) and action not in ("clear", "sign_in_code") and not step.get("ours"):
        return dict({"error": _given_up(page.url)}, **_where(page, context))
    if action == "eval_js" and not step.get("ours") and _stuck["looks"] >= _NO_SCRIPTS and _stuck["site"] == _site(page.url) and _stuck["page"] == urlparse(page.url).path and time.time() - _stuck["at"] < 900:
        return dict({"ok": False, "error": "Not run: this page's button has stayed greyed out through every look at its code. Tell the person now that nothing was changed, what the page would not do, and what is left to them."}, **_where(page, context))
    # Pressing Enter in a chat or a form, and a press, set things off. So can
    # typing (a postcode brings the ways to send it), waited for once, at the
    # end of a run of boxes.
    sets_off = action in ("click", "press", "upload", "eval_js") or (action == "fill" and (step.get("submit") or last))
    settling = _Settling(page) if sets_off else None
    global _acting
    _acting = action in _ACTS or action == "fill"
    started = time.time()
    try:
        res = _do(page, context, step)
        acted = action != "eval_js" or res.get("pressed") or res.get("sent")
        if settling and acted and (action == "eval_js" or not res.get("error")):
            settling.wait()
            _note_refused(res, started)
            _mark(page)
            res.update(_where(page, context))
    finally:
        _acting = False
        if settling:
            settling.done()
    if action not in ("clear", "sign_in_code"):
        _point(page)
    if not step.get("ours"):
        _still_stuck(page, res, action)
        if step.get("url") and _already(page.url):
            res["already_done"] = _already(page.url)
    if action in _ACTS or (action == "fill" and step.get("submit")):
        try:
            if _same_page(before, page.url):
                _in_the_way(page, mode="mark")
            else:
                _clear_in_the_way(page)
        except Exception:
            pass
    return res


def _hidden_start(engine, context):
    """The hidden browser starts each request with the visible one's logins."""
    global _on_screen
    _on_screen = engine == "visible"
    if engine == "headless":
        _sync_in(context)


def _hidden_end(engine, context, page, hosts, out, want_probe=False):
    """And ends it handing back what the sites set, with the probe the bot
    uses to tell a check for bots from the page. The visible browser is
    probed only when asked: after the hidden one met a check, to see whether
    it passed there or needs a person."""
    if engine == "headless":
        hosts.add(_host(page.url))
        _sync_out(context, hosts)
    if engine == "headless" or want_probe:
        out["probe"] = _probe(page)
    if isinstance(out.get("outline"), str):
        try:
            out["others"] = "\n".join(page.evaluate("() => window.__chOthers || []") + _others)
        except Exception:
            out["others"] = ""
    return out


def _one(step, engine="visible"):
    """Run a single step on Closedhand's tab in one of the browsers."""
    pw, browser, context = _get_browser(engine)
    try:
        _fresh_request()
        _hidden_start(engine, context)
        page = _page(context, step.get("url"))
        hosts = {_host(page.url)}
        out = _with_outline(page, _step(page, context, step), step)
        return _hidden_end(engine, context, page, hosts, _with_cleared(out), bool(step.get("probe")))
    finally:
        _release(pw, browser)


def batch(steps, url=None, engine="visible"):
    """Run several steps in one request.

    Each request is a round trip to the LLM and back, so a flow whose steps are
    already known goes as one. Stops at the first failed step and returns what
    happened up to that point, so a broken step does not silently carry on
    into a wrong page.
    """
    pw, browser, context = _get_browser(engine)
    try:
        _fresh_request()
        _hidden_start(engine, context)
        # Its first page is the one it starts on, not whichever is open.
        start = url or (steps[0].get("url") if steps else None)
        page = _page(context, start)
        hosts = {_host(page.url)}
        want_probe = any(st.get("probe") for st in steps or [])
        results = []
        for i, step in enumerate(steps or []):
            if step.get("url") and not (i == 0 and step["url"] == start) and not _same_page(page.url, step["url"]):
                _goto(page, step["url"])
            try:
                step.pop("ours", None)  # a batch is always the job's
                res = _step(page, context, step, last=i == len(steps) - 1)
            except Exception as e:
                res = {"error": f"{type(e).__name__}: {e}"}
            hosts.add(_host(page.url))
            res["step"] = i
            res["action"] = step.get("action")
            results.append(res)
            failed = res.get("error") or res.get("clicked") is False or res.get("filled") is False
            if failed:
                return _hidden_end(engine, context, page, hosts, _with_cleared({
                    "completed": i, "of": len(steps), "stopped_early": True, "results": results,
                    "outline": res.get("outline") or _outline(page)}), want_probe)
        # Where the batch left the page, once, for the next step.
        out = {"completed": len(results), "of": len(steps), "stopped_early": False, "results": results, "outline": _outline(page)}
        _note_grey(page, out, sum(r["action"] in _CHANGES_PAGE for r in results))
        return _hidden_end(engine, context, page, hosts, _with_cleared(out), want_probe)
    finally:
        _release(pw, browser)


# Not fetched when reading: Chrome drops these itself, so the requests never
# queue through Python (routing them there made pages load one at a time).
_SKIP_WHEN_READING = ["*.png", "*.jpg", "*.jpeg", "*.gif", "*.webp", "*.avif", "*.svg", "*.ico", "*.bmp",
                      "*.mp4", "*.webm", "*.m3u8", "*.mp3", "*.woff", "*.woff2", "*.ttf", "*.otf"]


def read_pages(urls, engine="headless"):
    """Read several pages at once, each in its own hidden tab: title and text.

    All of them load together, so ten pages take about as long as the slowest
    one, and images, video and fonts are never fetched: reading needs none of
    them. Closedhand's own tab is left where it was.
    """
    asked = [str(u) for u in list(urls or [])[:10]]
    on = [u for u in asked if _stuck["site"] and _site(u) == _stuck["site"]]
    if on:
        _stuck["looks"] += 1
    if on and _given_up(on[0]):
        return {"error": _given_up(on[0])}
    if any(_OWN_PAGE.match(u) for u in asked):
        return {"error": _NO_OWN_PAGE}
    pw, browser, context = _get_browser(engine)
    pages = []
    try:
        _hidden_start(engine, context)
        for u in asked:
            page = context.new_page()
            try:
                cdp = context.new_cdp_session(page)
                cdp.send("Network.enable")
                cdp.send("Network.setBlockedURLs", {"urls": _SKIP_WHEN_READING})
            except Exception:
                pass  # images and all, then
            try:
                page.evaluate("u => { location.href = u }", u)
            except Exception:
                pass  # the navigation it started can cut the call short
            pages.append((u, page))
        for u, page in pages:
            try:
                page.wait_for_url(lambda now: now != "about:blank", wait_until="domcontentloaded", timeout=20000)
            except Exception:
                pass
        # One short settle for all of them, for text filled in just after load.
        if pages:
            pages[0][1].wait_for_timeout(700)
            _wait_for_words([p for _, p in pages if p.url != "about:blank"])
        out = []
        for u, page in pages:
            try:
                if page.url == "about:blank":
                    raise RuntimeError("The page did not open within 20 seconds.")
                # The page itself, read by Closedhand's one page reader
                # (lib/page-reader.js), and its text, whole.
                item = {**({"already_done": _already(page.url)} if _already(page.url) else {}), "asked": u, "url": page.url, "title": page.title(), "text": page.inner_text("body"), "html": page.content()}
                if engine == "headless":
                    item["probe"] = _probe(page)
                out.append(item)
            except Exception as e:
                out.append({"asked": u, "error": f"{type(e).__name__}: {e}"})
        if engine == "headless":
            _sync_out(context, {_host(p.url) for _, p in pages})
        return {"pages": out}
    finally:
        for _, page in pages:
            try:
                page.close()
            except Exception:
                pass
        _release(pw, browser)


def wait_for(selector, url=None, timeout=15000, state="visible"):
    return _one({"action": "wait_for", "selector": selector, "url": url,
                 "timeout": timeout, "state": state})


def click(selector, url=None, index=0, timeout=6000):
    return _one({"action": "click", "selector": selector, "url": url,
                 "index": index, "timeout": timeout})


def fill(selector, text, url=None, submit=False, timeout=6000, dismiss_popup=False):
    return _one({"action": "fill", "selector": selector, "text": text, "url": url,
                 "submit": submit, "timeout": timeout, "dismiss_popup": dismiss_popup})


def press(key, selector=None, url=None):
    return _one({"action": "press", "key": key, "selector": selector, "url": url})


def eval_js(script, url=None):
    return _one({"action": "eval_js", "script": script, "url": url})


def outline(url=None):
    return _one({"action": "outline", "url": url})


# A code the site sent the person, while Closedhand waits on their sign-in
# (lib/sign-in-codes.js), done the way they would do it: where the page says
# the code went, the ways it offers to send one, and, asked to, the one thing
# to press or fill, marked data-ch-code for a real click. Asked for a code
# they could not read on the sandbox computer, the person had to fetch it
# from their phone and type it there (2026-12-09). "stay": a box to tick that
# keeps them signed in ("Keep me signed in", "Trust this device").
_SIGN_IN_CODE_JS = r"""
(opts) => {
  const mode = (opts && opts.mode) || 'look';
  const words = (t, n) => String(t || '').replace(/\s+/g, ' ').trim().slice(0, n);
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const label = (el) => words(el && (el.getAttribute('aria-label') || el.innerText || el.textContent || el.value), 160);
  const all = (sel) => Array.from(document.querySelectorAll(sel)).filter(shown);
  const labelOf = (el) => label((el.id && document.querySelector('label[for="' + el.id + '"]')) || el.closest('label') || el.parentElement || el);
  for (const el of Array.from(document.querySelectorAll('[data-ch-code]'))) el.removeAttribute('data-ch-code');
  // WhatsApp first: "sent to your WhatsApp at +44..." names a phone too.
  const WAYS = [['whatsapp', /whats ?app/i], ['app', /authenticat(or|ion) app|authenticator|duo mobile/i],
    ['email', /\be-?mail(ed)?\b|\binbox\b|[\w*•.]+@[\w*•.-]+\.[a-z*•]{2,}/i], ['sms', /\b(text(ed)?|sms|phone|mobile|number ending)\b/i]];
  const wayOf = (t) => { for (const [w, re] of WAYS) if (re.test(t)) return w; return null; };
  // The code box: one marked for a one-time code or named for a code, never a
  // card's; or a row of one-character boxes, one per digit.
  const fields = all('input:not([type=hidden]):not([type=password]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])')
    .filter((el) => !/^cc-/.test(el.getAttribute('autocomplete') || '') && !el.disabled && !el.readOnly);
  const named = (el) => [el.name, el.id, el.getAttribute('aria-label'), el.placeholder, el.getAttribute('autocomplete')].join(' ');
  const singles = fields.filter((el) => el.getAttribute('maxlength') === '1');
  const split = singles.length >= 4;
  const box = split ? singles[0] : fields.find((el) => el.getAttribute('autocomplete') === 'one-time-code')
    || fields.find((el) => /code|otp|2fa|\bpin\b|passcode|verif|token/i.test(named(el))) || null;
  const presses = all('button, [role=button], a, input[type=button], input[type=submit], [role=radio], [role=option], [role=menuitem]')
    .filter((b) => !b.disabled && b.getAttribute('aria-disabled') !== 'true').map((b) => ({ b, l: label(b) })).filter((x) => x.l && x.l.length <= 120);
  // A page's apostrophes are often curly (it’s, can’t): read either way.
  const OTHER = /try another way|(use|choose|select|pick) (an?other|a different) (way|method|option)|other (ways|methods|options)|more (ways|options) to (verify|sign in|log in|get (a|the) code)|can['’]?t (get|receive|use) (a |the |this |your )?code|get (a|the) code (another|a different) way/i;
  const other = presses.find((x) => OTHER.test(x.l));
  // A choice of ways: radio buttons, or buttons, each naming one.
  const options = [];
  for (const r of all('input[type=radio]')) {
    const way = wayOf(labelOf(r));
    if (way) options.push({ way, el: r, radio: true });
  }
  if (!options.length) for (const x of presses) {
    if (x === other) continue;
    const way = wayOf(x.l);
    if (way && /\b(send|text|e-?mail|whats ?app|code|get|use|via|by|to)\b/i.test(x.l)) options.push({ way, el: x.b, radio: x.b.getAttribute('role') === 'radio' });
  }
  const SEND = /^(send|send (the |a |my )?(security |login |verification |sign[- ]in )?code|get (a |the )?code|text me|email me)\b/i;
  const send = presses.find((x) => SEND.test(x.l));
  const button = (scope, re) => {
    const form = scope && scope.closest('form');
    const hit = presses.find((x) => (!form || form.contains(x.b)) && re.test(x.l));
    return hit ? hit.b : (form && form.querySelector('[type=submit]')) || null;
  };
  const STAY = /stay (signed|logged) in|keep me (signed|logged) in|remember (me|this (device|browser|computer))|trust this (device|browser|computer)|don['’]?t ask (again|for a code)/i;
  const trust = all('input[type=checkbox], [role=checkbox]').find((c) => {
    const on = c.getAttribute('role') === 'checkbox' ? c.getAttribute('aria-checked') === 'true' : (c.checked || c.hasAttribute('checked'));
    return !on && STAY.test(labelOf(c));
  });
  // Where it says the code went, read without its buttons ("Get a code on
  // WhatsApp instead" is an offer, not where it went).
  let said = words(document.body ? document.body.innerText || document.body.textContent : '', 4000);
  // A passkey asked for, in the page's words or a button's ("Use passkey").
  const passkey = /passkey|security key|face (id|scan)|fingerprint|touch id|windows hello/i.test(said);
  // Ways and a Send button count only on a page about a code: "Email us" on
  // a contact page is neither. Read with its options: Instagram's "Choose a
  // way to confirm it’s you" says "send a code" only in them, and with a
  // curly apostrophe, so it read as about nothing and no way was ever chosen
  // (2026-12-10).
  const aboutCode = !!box || /\bcode\b|verif|one[- ]time|2-step|two[- ]step|confirm (it['’]?s|that it['’]?s) you/i.test(said);
  for (const x of presses) said = said.split(x.l).join(' ');
  const digits = (v) => String(v || '').replace(/\D/g, '');
  const look = { code_box: !!box, split, sent_to: box || send ? wayOf(said) : null, ways: aboutCode ? [...new Set(options.map((o) => o.way))] : [],
    other_way: !!other, send: !!send && !box && aboutCode, passkey, filled: box ? digits(split ? singles.map((el) => el.value).join('') : box.value) : '' };
  if (mode === 'stay') { if (trust) trust.setAttribute('data-ch-code', 'trust'); return { trust: !!trust }; }
  if (mode === 'other' && other) { other.b.setAttribute('data-ch-code', 'other'); return { ...look, other: other.l }; }
  if (mode === 'send' && look.send) { send.b.setAttribute('data-ch-code', 'send'); return { ...look, sending: send.l }; }
  if (mode === 'choose' && aboutCode) {
    const pick = ((opts && opts.prefer) || []).map((w) => options.find((o) => o.way === w)).find(Boolean);
    if (!pick) return look;
    pick.el.setAttribute('data-ch-code', 'option');
    const go = pick.radio ? button(pick.el, /^(continue|next|send|send code|send me (a|the) code|get code|confirm|submit|ok)$/i) : null;
    if (go && go !== pick.el) go.setAttribute('data-ch-code', 'go');
    return { ...look, chose: pick.way, go: !!(go && go !== pick.el) };
  }
  if (mode === 'enter' && box) {
    for (const el of split ? singles : [box]) el.setAttribute('data-ch-code', 'box');
    if (trust) trust.setAttribute('data-ch-code', 'trust');
    const go = button(box, /^(continue|next|confirm|submit|verify|done|ok|sign in|log in)$/i);
    if (go) go.setAttribute('data-ch-code', 'submit');
    return { ...look, box: true, trust: !!trust, submit: !!go };
  }
  return look;
}
"""


def _tick_stay(page):
    """Tick the page's box that keeps the person signed in, if it has one."""
    try:
        if (page.evaluate(_SIGN_IN_CODE_JS, {"mode": "stay"}) or {}).get("trust"):
            page.locator('[data-ch-code="trust"]').first.click(timeout=2000)
            return True
    except Exception:
        pass
    return False


def _sign_in_code(page, step):
    """The code step (_SIGN_IN_CODE_JS), on Closedhand's tab only when it is on
    the site being signed in to: look, press another way, choose a way, send,
    or put the code in, tick "trust this device" and submit."""
    site = str(step.get("site") or "").lower()
    host = re.sub(r"^www\.", "", _host(page.url))
    if not site or not (host == site or host.endswith("." + site) or site.endswith("." + host)):
        return {"tab": False}
    mode = step.get("mode") or "look"
    got = page.evaluate(_SIGN_IN_CODE_JS, {"mode": mode, "prefer": step.get("prefer") or []}) or {}
    try:
        if mode == "choose" and got.get("chose"):
            page.locator('[data-ch-code="option"]').first.click(timeout=3000)
            if got.get("go"):
                page.wait_for_timeout(300)
                page.locator('[data-ch-code="go"]').first.click(timeout=3000)
        elif mode == "other" and got.get("other"):
            page.locator('[data-ch-code="other"]').first.click(timeout=3000)
        elif mode == "send" and got.get("sending"):
            page.locator('[data-ch-code="send"]').first.click(timeout=3000)
        elif mode == "enter" and got.get("box"):
            code = re.sub(r"\D", "", str(step.get("code") or ""))
            boxes = page.locator('[data-ch-code="box"]')
            if not code:
                return dict(got, error="no code to put in")
            if got.get("split") and boxes.count() >= len(code):
                for i, d in enumerate(code):
                    boxes.nth(i).fill(d, timeout=3000)
            else:
                boxes.first.fill(code, timeout=3000)
            if got.get("trust"):
                try:
                    page.locator('[data-ch-code="trust"]').first.click(timeout=2000)
                except Exception:
                    pass
            if got.get("submit"):
                page.locator('[data-ch-code="submit"]').first.click(timeout=3000)
            else:
                boxes.first.press("Enter")
            got["entered"] = True
        else:
            return got
        page.wait_for_timeout(1200)
    except Exception as e:
        got["error"] = f"{type(e).__name__}: {e}"
    return got


# What the page asks of the person, shown on it: a password, a code sent to
# them, a check that they are not a robot (only they give any of these), or a
# "Sign in" button, which says they are not signed in yet. Instagram's code
# and robot pages, after the password, are neither at a sign-in address nor
# titled so, and a page that only offers "Sign in" had read as signed in
# (2026-12-09). The same words as lib/sign-in-wall.js OFFERS_SIGN_IN.
_ASKS_PERSON_JS = """() => {
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
  const any = (selector) => [...document.querySelectorAll(selector)].some(shown);
  // A code sent to them, never a card's security code or a booking's
  // reference, which Closedhand can fill in itself.
  const CODE = /(one[-_ ]?time|verif(y|ication)[-_ ]?code|login[-_ ]?code|auth[-_ ]?code|2fa|two[-_ ]?factor)/i;
  const OTP = /(^|[^a-zA-Z])otp|[a-z]Otp|OTP/;
  const named = (el) => [el.name, el.id, el.getAttribute('aria-label'), el.placeholder].join(' ');
  const card = (el) => /^cc-/.test(el.getAttribute('autocomplete') || '');
  return {
    password: any('input[type=password]'),
    code: any('input[autocomplete="one-time-code"]')
      || [...document.querySelectorAll('input:not([type=hidden]):not([type=password])')].some((el) => shown(el) && !card(el) && (CODE.test(named(el)) || OTP.test(named(el)))),
    // Any robot check, by its frame, its box or the address it sits at:
    // Instagram's after the password was a page of its own
    // (/auth_platform/recaptcha/) whose check had not drawn yet, and it read
    // as signed in (2026-12-09).
    // The invisible check's badge in a page's corner asks nothing of anyone.
    // By address, only a captcha's or Cloudflare's challenge platform's:
    // Instagram's choice of ways to send a code sits at
    // /auth_platform/challengepicker/, read as a robot check, and nothing was
    // chosen or said (2026-12-10).
    robot: [...document.querySelectorAll('iframe, [id*="captcha" i], [class*="captcha" i]')].some((el) => shown(el)
        && !el.closest('.grecaptcha-badge') && !/size=invisible/.test(el.src || '')
        && (el.tagName !== 'IFRAME' || /captcha|challenges[.]cloudflare[.]com/i.test(el.src || '') || /captcha|challenge/i.test(el.title || '')))
      || /captcha|challenge-platform/i.test(location.pathname),
    offers: [...document.querySelectorAll('a, button, [role=button]')]
      .some((el) => shown(el) && /^(sign in|log in|login)( or (register|sign up))?$/i.test((el.innerText || el.textContent || '').trim())),
    // A step that confirms it is them, after the password: a passkey asked
    // for, or a choice of where to send a code. Instagram's had neither a
    // password nor a code box, so it read as signed in (2026-12-09).
    confirm: /passkey|security key|confirm (it['’]?s|that it['’]?s) you|verify (it['’]?s|that it['’]?s) you|choose a way to (confirm|verify)|where (should|do you want) (we|us to) send/i.test(((document.body && document.body.innerText) || '').slice(0, 4000))
      && (any('input[type=radio], [role=radio]') || [...document.querySelectorAll('a, button, [role=button]')]
        .some((el) => shown(el) && /try another way|(send|get) (a |the |my )?(security |login )?code|whats ?app/i.test(el.innerText || el.textContent || el.getAttribute('aria-label') || ''))),
  };
}"""


def _asks_person(page):
    """What the page asks of the person, as the keys lib/sign-in-wall.js reads."""
    try:
        asks = _ask(page, _ASKS_PERSON_JS) or {}
    except Exception:
        return {}
    return {key: True for key, said in (("password_box", "password"), ("code_box", "code"), ("confirm_step", "confirm"),
                                         ("robot_check", "robot"), ("offers_sign_in", "offers")) if asks.get(said)}


def where_now(engine="visible"):
    """Each web tab's address and title, and what it asks of the person
    (_asks_person), read without touching anything: no tab claimed or brought to the front,
    nothing cleared. Looked at every few seconds while a person signs in
    (lib/sign-in-wall.js seenSignedIn), so it must never move what they are
    typing in. ours: this job's own tab."""
    pw, browser, context = _get_browser(engine)
    try:
        tabs, whose = [], [_job] + ([_was] if _was is not None else [])
        mine, marks = [_kept(context, j) for j in whose], [_name(j) for j in whose]
        for page in context.pages:
            if not _OURS.match(page.url or ""):
                continue
            try:
                tabs.append(dict({"url": page.url, "title": _ask(page, "() => document.title"),
                                  "ours": page in mine or _ask(page, "() => window.name") in marks}, **_asks_person(page)))
            except Exception:
                continue  # still loading: the next look sees it
        return {"tabs": tabs}
    finally:
        _release(pw, browser)


def settle(site, engine="visible"):
    """Answer what a site put up once the person signed in there ("Save your
    login info?", "Not now" to a nag), on every tab of theirs on that site,
    as on any page Closedhand opens (_clear_in_the_way). Nothing is claimed,
    opened or brought to the front: these are the person's tabs, and a step
    run there as Closedhand's own opened a blank tab over the one they were
    still signing in on (2026-12-09)."""
    pw, browser, context = _get_browser(engine)
    try:
        _fresh_request()
        site = re.sub(r"^www\.", "", str(site or "").lower())
        on = lambda h: bool(site) and (h == site or h.endswith("." + site))
        for page in list(context.pages):
            if re.match(r"^https?:", page.url or "") and on(re.sub(r"^www\.", "", _host(page.url))):
                _clear_in_the_way(page, wait_ms=1500)
        return _with_cleared({"site": site})
    finally:
        _release(pw, browser)


def _say_where(_signal, frame):
    """What the helper is waiting on, as its own functions and lines and
    nothing of the page, written before a step out of time is stopped. Steps
    froze for a minute each, one after another, and nothing said on what
    (2026-12-22). Playwright waits in a greenlet of its own, so the step is
    found in the one that started it."""
    import sys
    import traceback
    own = os.path.basename(__file__)
    frames = [frame]
    try:
        from greenlet import getcurrent
        waiting = getcurrent().parent
        while waiting is not None:
            frames.append(waiting.gr_frame)
            waiting = waiting.parent
    except Exception:
        pass
    for f in reversed([f for f in frames if f is not None]):
        steps = [f"{at.f_code.co_name}:{line}" for at, line in traceback.walk_stack(f)
                 if os.path.basename(at.f_code.co_filename) == own and at.f_code.co_name not in ("<module>", "serve", "_say_where")]
        if steps:
            print("out of time in " + " > ".join(reversed(steps)), file=sys.stderr, flush=True)
            return
    print("out of time outside any step", file=sys.stderr, flush=True)


def serve():
    """Answer the sandbox agent's requests on one lasting connection to Chrome.

    One JSON line in ({"id", "op": "step" or "batch", ...}), one JSON line out
    ({"id", "result"}). A request that fails drops the connection, so a Chrome
    that restarted is attached afresh on the next one.
    """
    global _PERSIST, _job, _was, _done, _at, _behind, _left
    _PERSIST = True
    import signal
    import sys
    signal.signal(signal.SIGUSR1, _say_where)
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except ValueError:
            continue
        engine = req.get("engine") or "visible"
        _job, _was, _done = req.get("job") or "", req.get("was"), req.get("done") or []
        _at, _behind, _left = req.get("at"), req.get("behind"), req.get("left") or []
        _unreached.clear()
        try:
            if req.get("op") == "batch":
                out = batch(req.get("steps") or [], url=req.get("url"), engine=engine)
            elif req.get("op") == "read_pages":
                out = read_pages(req.get("urls") or [], engine=engine)
            elif req.get("op") == "where":
                out = where_now(engine=engine)
            elif req.get("op") == "settle":
                out = settle(req.get("site"), engine=engine)
            else:
                out = _one(req.get("step") or {}, engine=engine)
        except Exception as e:
            out = {"error": f"{type(e).__name__}: {e}"}
            # A page too slow to open says nothing about the connection, and
            # attaching again waits on that very page.
            if type(e).__name__ not in ("TimeoutError", "NoPage"):
                _drop()
        sys.stdout.write(json.dumps({"id": req.get("id"), "result": out, "unreached": _unreached}, default=str) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    import sys
    if sys.argv[1:] == ["serve"]:
        serve()
