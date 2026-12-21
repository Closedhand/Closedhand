// A sign-in that found no Closedhand account (none=google|microsoft), said the
// same on every page that can say it (Sign in, Account). Most people who see
// it are new: they pressed Sign in thinking it was how to start. So it leads
// with how an account is made, setting Closedhand up on a computer, and the
// way there from this device: the download on a Mac, the home page's ways on
// another computer, and on a phone signing up there (/start).
// Someone this browser has seen open a personal URL has Closedhand already,
// so for them it says only to try the other sign-in. For a newcomer the
// card's own line under the note already says which account to sign in with.
(function () {
  var SVG = 'http://www.w3.org/2000/svg';
  function icon(paths, filled) {
    var svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('class', filled ? 'icon-filled' : 'icon-line');
    paths.forEach(function (d) { var p = document.createElementNS(SVG, 'path'); p.setAttribute('d', d); svg.appendChild(p); });
    return svg;
  }
  var APPLE = ['M18.71 19.5c-.83 1.24-1.71 2.45-3.05 2.47-1.34.03-1.77-.79-3.29-.79-1.53 0-2 .77-3.27.82-1.31.05-2.3-1.32-3.14-2.53C4.25 17 2.94 12.45 4.7 9.39c.87-1.52 2.43-2.48 4.12-2.51 1.28-.02 2.5.87 3.29.87.78 0 2.26-1.07 3.8-.91.65.03 2.47.26 3.64 1.98-.09.06-2.17 1.28-2.15 3.81.03 3.02 2.65 4.03 2.68 4.04-.03.07-.42 1.44-1.38 2.83M13 3.5c.73-.83 1.94-1.46 2.94-1.5.13 1.17-.34 2.35-1.04 3.19-.69.85-1.83 1.51-2.95 1.42-.15-1.15.41-2.35 1.05-3.11z'];
  var ARROW = ['M5 12h13M13 6l6 6-6 6'];
  function el(tag, cls, text) { var e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

  // The way to set Closedhand up from this device.
  function way() {
    var handheld = document.documentElement.classList.contains('handheld');
    if (handheld) {
      var b = el('a', 'btn none-way');
      b.href = '/start';
      b.append(icon(ARROW), document.createTextNode('Sign up on this phone'));
      return b;
    }
    var mac = /Macintosh|Mac OS X/.test(navigator.userAgent);
    var a = el('a', 'btn none-way');
    a.href = mac ? '/download/mac' : '/';
    a.append(mac ? icon(APPLE, true) : icon(ARROW), document.createTextNode(mac ? 'Download free for Mac' : 'Get Closedhand'));
    return a;
  }

  // note: the element to fill; provider: 'google' or 'microsoft'; then: an
  // extra sentence for newcomers (Subscribe's, say).
  window.closedhandNoAccount = function (note, provider, then) {
    var name = provider === 'microsoft' ? 'Microsoft' : 'Google', other = provider === 'microsoft' ? 'Google' : 'Microsoft';
    var known = false;
    try { known = !!localStorage.getItem('closedhand-personal-url'); } catch (_) {}
    note.replaceChildren();
    note.append(el('strong', 'none-title', 'No Closedhand account uses this ' + name + ' sign-in' + (known ? '' : ' yet')));
    if (known) note.append(el('p', 'none-other', 'Set Closedhand up with ' + other + '? Sign in with ' + other + ' below.'));
    else note.append(el('p', 'none-lead', (document.documentElement.classList.contains('handheld')
      ? 'New to Closedhand? Sign up here, then set Closedhand up on your computer from the email we send you.'
      : 'Your Closedhand assistant runs on a computer and needs to be set up there to create your account.') + (then ? ' ' + then : '')), way());
    note.hidden = false;
  };
})();
