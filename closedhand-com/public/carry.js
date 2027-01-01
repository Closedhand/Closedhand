// What this browser keeps on closedhand.com for the person's Closedhand,
// handed back to it in the address after "#", which browsers never send
// anywhere, so closedhand.com's server never sees it. Closedhand passes
// through here once in each browser: as setup first opens, and as its web chat
// first opens. It goes back only to the computer this browser is on
// (localhost), or to the personal URL of the account signed in here.
// - Light or dark as picked on closedhand.com (theme.js), so setup opens the
//   way the site looked (2026-12-08: the home page dark, setup light).
// - The conversation this browser keeps, only with the web chat's one-time
//   value, and forgotten here: a move, never a copy. It is the chat of someone
//   signed up without a computer yet (chat.js), or else the home page's
//   (ask.js, kept for 7 days). A link from anyone else can never carry it off.
(function () {
  var CHAT = 'ch-chat', BOX = 'ch-ask', KEPT = 7 * 24 * 3600 * 1000, MOST = 400000;
  var p;
  try { p = new URLSearchParams(location.hash.slice(1)); } catch (e) { p = new URLSearchParams(); }
  var state = /^[a-f0-9]{32}$/.test(p.get('state') || '') ? p.get('state') : null;
  var back = null, personal = null;
  try {
    var u = new URL(p.get('back') || '');
    if (!u.username && !u.password && u.pathname === '/') {
      if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].indexOf(u.hostname) >= 0) back = u.origin + '/';
      else if (state && u.protocol === 'https:' && !u.port && /^[a-z][a-z0-9-]{1,30}[a-z0-9]\.closedhand\.ai$/.test(u.hostname)) personal = u.origin;
    }
  } catch (e) {}
  if (!back && !personal) { document.getElementById('carry-line').textContent = 'Nothing to carry over here.'; return; }
  var out = {};
  var theme = window.closedhandTheme && window.closedhandTheme.shared();
  if (theme) out.theme = theme;
  if (personal) {
    // Theirs only when the account signed in here says so; anyone else's
    // goes back as it came, with nothing.
    out = { state: state };
    var go = function () { location.replace(personal + '/#' + new URLSearchParams(out)); };
    fetch('/api/account?brief=1', { cache: 'no-store' }).then(function (r) { return r.json(); })
      .then(function (a) { if (a.url === personal) take(); }).catch(function () {}).then(go);
    return;
  }
  // That this browser is on the computer running Closedhand: its address
  // there and, once it has one, its personal URL. Sign in (open.js) and Open
  // dashboard (account-nav.js) open it there, already signed in and nearer,
  // where the browser can't look for it itself: Safari never lets a website
  // reach localhost (2026-12-08). Only ever these two addresses.
  try {
    var here = { local: back.slice(0, -1) }, url = null;
    try { url = new URL(p.get('url')); } catch (e) {}
    if (url && url.protocol === 'https:' && /^[a-z][a-z0-9-]{1,30}[a-z0-9]\.closedhand\.ai$/.test(url.hostname) && !url.port && !url.username) here.url = url.origin;
    var was = JSON.parse(localStorage.getItem('closedhand-here') || 'null');
    if (!here.url && was && was.local === here.local && was.url) here.url = was.url;
    localStorage.setItem('closedhand-here', JSON.stringify(here));
  } catch (e) {}
  if (!state) return location.replace(back + (theme ? '#' + new URLSearchParams(out) : ''));
  out.state = state;
  take();
  location.replace(back + '#' + new URLSearchParams(out));

  // The conversation, from its latest back to as much as an address holds.
  function take() {
    try {
      var chat = JSON.parse(localStorage.getItem(CHAT) || 'null'), box = JSON.parse(localStorage.getItem(BOX) || 'null');
      var kept = chat && Array.isArray(chat.turns) && chat.turns.length ? chat : box && Array.isArray(box.turns) && Date.now() - box.at < KEPT ? box : { turns: [] };
      var turns = kept.turns.filter(function (t) {
        return t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && t.text;
      }).map(function (t) { return { role: t.role, text: t.text.replace(/^\s*\[picture \w+\]\s*/i, 'A picture: ').replace(/\s*\[on computer[^\]]*\]/gi, ''), at: Number(t.at) || Number(kept.at) || Date.now() }; });
      while (turns.length && encodeURIComponent(JSON.stringify(turns)).length > MOST) turns = turns.slice(2);
      if (turns.length) out.carry = JSON.stringify(turns);
      localStorage.removeItem(CHAT); localStorage.removeItem(BOX);
      if (window.indexedDB) indexedDB.deleteDatabase(CHAT);
    } catch (e) {}
  }
})();
