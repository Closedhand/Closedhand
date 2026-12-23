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
        from urllib.parse import urlparse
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
    return tag;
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
  const walk = (node, quiet, side) => {
    if (node.nodeType === 3) {
      if (!quiet && node.nodeValue.trim()) { said += node.nodeValue; saidAt = saidAt || node.parentElement; saidSide = side; } else if (!quiet) said += ' ';
      return;
    }
    if (node.nodeType !== 1 || /^(script|style|noscript|template|iframe|object)$/i.test(node.tagName)) return;
    if (node.matches(SIDE) && !node.closest('main, section, article, form, dialog, [role=main], [role=dialog]')) side = true;
    const acts = node.matches(ACT), heads = /^H[1-3]$/.test(node.tagName);
    let own = quiet || acts || heads || node.getAttribute('aria-hidden') === 'true' || /^svg$/i.test(node.tagName) || (node.tagName === 'LABEL' && !!(node.control || node.querySelector('input, select, textarea'))), block = false;
    if (!own) {
      const st = getComputedStyle(node);
      own = st.display === 'none' || st.visibility === 'hidden' || st.opacity === '0';
      block = !/^(inline|contents|ruby)/.test(st.display) || node.tagName === 'BR';
    }
    if (acts || heads || block) flush();
    if (acts || heads) found.push({ el: node, side });
    const into = node.shadowRoot || node;
    const given = node.tagName === 'SLOT' && node.assignedNodes ? node.assignedNodes({ flatten: true }) : [];
    for (const child of given.length ? given : into.childNodes) walk(child, own, side);
    if (acts || heads || block) flush();
  };
  if (document.body) walk(document.body, false, false);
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
    if (/^H[1-3]$/.test(el.tagName) && !el.matches(ACT)) {
      const t = words(el.innerText, 100);
      if (t) lines.push({ line: '#'.repeat(Number(el.tagName[1])) + ' ' + hideCards(t) });
      continue;
    }
    if (x.side && sides >= 30) { menus++; continue; }
    if (!x.side && count >= most) { more++; continue; }
    if (x.side) sides++; else count++;
    const n = Number(el.getAttribute('data-ch-ref')) || ++last;
    el.setAttribute('data-ch-ref', String(n));
    listed.add(n);
    const k = kind(el);
    let line = '[' + n + '] ' + k;
    const label = name(el);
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
        script = step.get("script")
        try:
            try:
                value = page.evaluate(script)
            except Exception as e:
                # Written as the body of a function: nothing of it ran.
                if "Illegal return statement" not in str(e):
                    raise
                value = page.evaluate("async () => {" + script + "\n}")
        except Exception as e:
            return dict({"ok": False, "error": str(e)}, **_where(page, context))
        try:
            json.dumps(value)
        except (TypeError, ValueError):
            value = str(value)
        return dict({"ok": True, "result": value}, **_where(page, context))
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
            at.wait_for_selector(selector, timeout=timeout, state="visible")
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


def _with_outline(page, res, step):
    if step.get("action") in _CHANGES_PAGE and not res.get("error") and "outline" not in res:
        res["outline"] = _outline(page)
    return res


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
    # Pressing Enter in a chat or a form, and a press, set things off. So can
    # typing (a postcode brings the ways to send it), waited for once, at the
    # end of a run of boxes.
    sets_off = action in ("click", "press", "upload") or (action == "fill" and (step.get("submit") or last))
    settling = _Settling(page) if sets_off else None
    try:
        res = _do(page, context, step)
        if settling and not res.get("error"):
            settling.wait()
            _mark(page)
            res.update(_where(page, context))
    finally:
        if settling:
            settling.done()
    if action not in ("clear", "sign_in_code"):
        _point(page)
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
        return _hidden_end(engine, context, page, hosts, _with_cleared({
            "completed": len(results), "of": len(steps), "stopped_early": False, "results": results,
            "outline": _outline(page)}), want_probe)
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
    pw, browser, context = _get_browser(engine)
    pages = []
    try:
        _hidden_start(engine, context)
        for u in list(urls or [])[:10]:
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
                item = {"asked": u, "url": page.url, "title": page.title(), "text": page.inner_text("body"), "html": page.content()}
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
