// The header's sign-in, the same on every page: "Sign in" until this browser
// knows someone's Closedhand, then "My Closedhand" (straight to its
// web chat at their personal URL, while its computer answers; otherwise /open, which waits for
// it), or "Chat" while they have signed up and have no Closedhand on a
// computer yet (/chat). While someone is signed in, the account menu last in the
// header says who, by the email they signed in with (an account number has
// none), with My Account and Sign out, as the dashboard's account menu does.
// An address this browser keeps with nobody signed in offers "Sign in"
// beside it instead, so the header never shows a sign-in that isn't there.
// Sign out signs out of the Closedhand account here and forgets the address
// this browser keeps, so every page shows what everyone sees; the account
// keeps its personal URL, and signing in again brings it back. The address
// kept is checked with closedhand.com on each page: renamed, the browser
// keeps the new name; nobody's any more (the account deleted, or the address
// let go), the browser forgets it, as Sign out would. The page hears what the
// header opens once it knows (closedhand-opens: the personal URL, or null).
(function () {
  var KNOWN = 'closedhand-personal-url';
  var personal = /^https:\/\/[a-z][a-z0-9-]{1,30}[a-z0-9]\.closedhand\.ai$/;
  // Whether someone's Closedhand answers at its personal URL now, asked with
  // the one question it answers closedhand.com (its light or dark pick),
  // without a cookie. A computer that is off or asleep, or has Closedhand
  // closed, can't: the browser would only say it can't connect. The pages
  // that open a personal URL ask this too (account.js, open.js).
  function answers(url) {
    if (!personal.test(url || '')) return Promise.resolve(false);
    var signal = typeof AbortSignal !== 'undefined' && AbortSignal.timeout ? AbortSignal.timeout(4000) : undefined;
    return fetch(url + '/api/theme-pick', { credentials: 'omit', cache: 'no-store', signal: signal })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (t) { return !!t && typeof t.at === 'number'; })
      .catch(function () { return false; });
  }
  window.closedhandAnswers = answers;
  // The computer this browser is on, where it runs Closedhand (carry.js):
  // its local address, or only for that personal URL when one is given,
  // opened there in place of it.
  function here(url) {
    try {
      var h = JSON.parse(localStorage.getItem('closedhand-here') || 'null');
      return h && (url === undefined || h.url === url) && /^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d{2,5}$/.test(h.local) ? h.local : null;
    } catch (_) { return null; }
  }
  window.closedhandHere = here;
  // So a link to a personal URL opens it only while it answers; otherwise
  // /open waits for that computer and opens it as soon as it does. Asked
  // once a page knows the address, so the click goes straight on.
  var heard = {};
  function answering(url) {
    var h = heard[url];
    if (!h || Date.now() - h.at > 30000) h = heard[url] = { at: Date.now(), answer: answers(url) };
    return h.answer;
  }
  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a || (a.target && a.target !== '_self')) return;
    var to;
    try { to = new URL(a.href); } catch (_) { return; }
    if (!personal.test(to.origin)) return;
    e.preventDefault();
    answering(to.origin).then(function (yes) {
      var local = yes && here(to.origin);
      location.assign(local ? local + to.pathname + to.search + to.hash : yes ? to.href : '/open?next=' + encodeURIComponent(to.pathname + to.hash));
    });
  });
  var link = document.querySelector('a.nav-cta[data-account]');
  if (!link) return;
  var opens = false, opened = null;
  var current = link.getAttribute('aria-current');
  var PERSON = '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c1.2-3.6 4-5.5 7-5.5s5.8 1.9 7 5.5"/></svg>';
  function accountMenu(email) {
    if (document.getElementById('navAccount')) return;
    var menu = document.createElement('details');
    menu.className = 'nav-account'; menu.id = 'navAccount';
    var summary = document.createElement('summary');
    summary.setAttribute('aria-label', 'Your account'); summary.title = 'Your account';
    summary.innerHTML = PERSON;
    var list = document.createElement('div');
    list.className = 'nav-account-menu';
    if (email) {
      var who = document.createElement('p');
      who.className = 'nav-account-who'; who.textContent = email;
      list.append(who);
    }
    var mine = document.createElement('a');
    mine.href = '/account'; mine.textContent = 'My Account';
    var form = document.createElement('form');
    form.method = 'post'; form.action = '/logout';
    var button = document.createElement('button');
    button.type = 'submit'; button.textContent = 'Sign out';
    form.append(button);
    form.addEventListener('submit', function () {
      try { localStorage.removeItem(KNOWN); } catch (e) { /* nothing kept */ }
    });
    list.append(mine, form);
    menu.append(summary, list);
    link.parentNode.append(menu);
    document.addEventListener('click', function (e) { if (menu.open && !menu.contains(e.target)) menu.open = false; });
  }
  // Signing in comes back to this page (account.js then).
  function signIn() {
    if (document.getElementById('navSignIn')) return;
    var a = document.createElement('a');
    var here = location.pathname;
    a.href = '/account' + (here && here !== '/account' ? '?then=' + encodeURIComponent(here) : ''); a.id = 'navSignIn'; a.className = 'nav-in'; a.textContent = 'Sign in';
    link.after(a);
  }
  // Their Closedhand is known: the header opens it, at its web chat, where
  // the dashboard is a press away.
  function known(url) {
    if (!personal.test(url || '')) return;
    opens = true; opened = url;
    link.href = url + '/';
    link.textContent = 'My Closedhand';
    link.removeAttribute('aria-current');
    link.hidden = false;
    answering(url);
  }
  // The address kept here is nobody's any more: the header says Sign in.
  function forgotten() {
    try { localStorage.removeItem(KNOWN); } catch (e) { /* nothing kept */ }
    opens = false; opened = null;
    link.href = '/open'; link.textContent = 'Sign in';
    if (current) link.setAttribute('aria-current', current);
  }
  var kept = null;
  try { kept = localStorage.getItem(KNOWN); } catch (e) { /* not kept in this browser */ }
  if (!personal.test(kept || '')) kept = null;
  known(kept);
  fetch('/api/account?brief=1' + (kept ? '&kept=' + encodeURIComponent(kept.slice('https://'.length)) : ''), { cache: 'no-store' })
    .then(function (r) { return r.ok ? r.json() : null; })
    .then(function (a) {
      if (a && kept && 'kept' in a && a.kept !== kept) {
        if (personal.test(a.kept || '')) {
          try { localStorage.setItem(KNOWN, a.kept); } catch (e) { /* not kept in this browser */ }
          known(a.kept);
        } else forgotten();
      }
      if (a && a.signedIn) {
        known(a.url);
        // Signed in, with no personal URL to open yet: the chat here, which is
        // theirs until Closedhand is on a computer (chat.js), and the home
        // page hears of it; otherwise only the account menu.
        if (!opens && a.chat) {
          link.href = '/chat'; link.textContent = 'Chat';
          if (location.pathname === '/chat') link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
          link.hidden = false;
          document.documentElement.classList.add('has-chat');
        } else if (!opens) link.hidden = true;
        accountMenu(a.email);
      } else if (a && opens) signIn();
      if (a) window.dispatchEvent(new CustomEvent('closedhand-opens', { detail: opened }));
    })
    .catch(function () {});
})();
