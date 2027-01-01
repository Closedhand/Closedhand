// A sign-in that found no Closedhand account (none=google|microsoft), handled
// the same on every page that can meet it (Sign in, Account). Most people who
// meet it are new: they pressed Sign in thinking it was how to start, so that
// sign-in goes straight on to signing up (/start), which has it already and
// leads back here for another account. Someone this browser has seen open a
// personal URL has Closedhand already, so for them it says only to try the
// other sign-in.
(function () {
  function el(tag, cls, text) { var e = document.createElement(tag); e.className = cls; e.textContent = text; return e; }

  // note: the element to fill; provider: 'google' or 'microsoft'. True when the
  // browser is on its way to signing up instead, and the page has nothing to show.
  window.closedhandNoAccount = function (note, provider) {
    var name = provider === 'microsoft' ? 'Microsoft' : 'Google', other = provider === 'microsoft' ? 'Google' : 'Microsoft';
    var known = false;
    try { known = !!localStorage.getItem('closedhand-personal-url'); } catch (_) {}
    if (!known) { location.replace('/start'); return true; }
    note.replaceChildren(el('strong', 'none-title', 'No Closedhand account uses this ' + name + ' sign-in'), el('p', 'none-other', 'Set Closedhand up with ' + other + '? Sign in with ' + other + ' below.'));
    note.hidden = false;
    return false;
  };
})();
