// What this browser keeps on closedhand.com for the person's Closedhand,
// handed back to it in the address after "#", which browsers never send
// anywhere, so closedhand.com's server never sees it. Closedhand passes
// through here once on a computer: as setup first opens, and as its web chat
// first opens. It goes back only to the computer this browser is on
// (localhost).
// - Light or dark as picked on closedhand.com (theme.js), so setup opens the
//   way the site looked (2026-12-08: the home page dark, setup light).
// - The home page's conversation (public/ask.js keeps it in this browser for
//   7 days), only with the web chat's one-time value, and forgotten here: a
//   move, never a copy. A link from anyone else can never carry it off.
(function () {
  var KEY = 'ch-ask', KEPT = 7 * 24 * 3600 * 1000;
  var p;
  try { p = new URLSearchParams(location.hash.slice(1)); } catch (e) { p = new URLSearchParams(); }
  var state = /^[a-f0-9]{32}$/.test(p.get('state') || '') ? p.get('state') : null;
  var back = null;
  try {
    var u = new URL(p.get('back') || '');
    if (u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].indexOf(u.hostname) >= 0 && !u.username && !u.password && u.pathname === '/') back = u.origin + '/';
  } catch (e) {}
  if (!back) { document.getElementById('carry-line').textContent = 'Nothing to carry over here.'; return; }
  var out = {};
  var theme = window.closedhandTheme && window.closedhandTheme.shared();
  if (theme) out.theme = theme;
  if (!state) return location.replace(back + (theme ? '#' + new URLSearchParams(out) : ''));
  out.state = state;
  try {
    var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
    var turns = saved && Array.isArray(saved.turns) && Date.now() - saved.at < KEPT ? saved.turns.filter(function (t) {
      return t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && t.text;
    }).map(function (t) { return { role: t.role, text: t.text }; }) : [];
    if (turns.length) out.carry = JSON.stringify(turns);
    localStorage.removeItem(KEY);
  } catch (e) {}
  location.replace(back + '#' + new URLSearchParams(out));
})();
