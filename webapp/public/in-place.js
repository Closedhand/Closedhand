// A step opened in place (a form, a choice, a detail, a window over the list)
// is a step inside the page, never a page of its own. Opening one notes where
// the person was; its own way out (Back, Cancel, ×) puts them there again,
// scrolled where they were with focus where it was; and closing the dashboard
// leaves none open, so it opens again as itself, not halfway through a step.
//
// Each step says how it closes: inPlace.open(name, close, opener) as it opens
// (opener: what opened it, where focus goes back, or a function that finds it
// then, for a list drawn again meanwhile; else whatever had focus), then
// its close calls inPlace.back(name) once it is shut (or inPlace.forget(name)
// when it ends somewhere else on purpose). inPlace.leave() closes them all; a
// step whose close declines (a payment still on its way) stays open.
(function () {
  var steps = {}, leaving = false;
  function open(name, close, opener) {
    if (steps[name]) { steps[name].close = close; return; }
    steps[name] = { y: window.scrollY || 0, focus: opener || document.activeElement, close: close };
  }
  function back(name) {
    var s = steps[name];
    delete steps[name];
    if (!s) return;
    window.scrollTo({ top: s.y });
    // Leaving the dashboard, focus stays with the page it closed over.
    if (leaving) return;
    var to = typeof s.focus === 'function' ? s.focus() : s.focus;
    if (to && to !== document.body && to.isConnected && typeof to.focus === 'function') to.focus({ preventScroll: true });
  }
  function forget(name) { delete steps[name]; }
  function leave() {
    leaving = true;
    try { Object.keys(steps).reverse().forEach(function (name) { try { steps[name].close(); } catch (e) {} }); }
    finally { leaving = false; }
  }
  function isOpen(name) { return !!steps[name]; }
  window.inPlace = { open: open, back: back, forget: forget, leave: leave, isOpen: isOpen };
})();
