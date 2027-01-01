// A part of the page that opens and closes under its heading. The heading
// stays exactly where it was pressed while the part slides out or away, so
// nobody loses their place. Near the bottom of a page, closing a long part
// leaves the page too short to stay put: room is left under it, and goes as
// the person scrolls up.
(function () {
  var moving = new WeakMap();
  function calm() { return matchMedia('(prefers-reduced-motion: reduce)').matches; }
  function scrollerOf(el) {
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement)
      if (p.scrollHeight > p.clientHeight && /auto|scroll/.test(getComputedStyle(p).overflowY)) return p;
    return document.scrollingElement;
  }
  function roomIn(el, make) {
    var page = el.closest('.tab-content') || document.body, room = page.querySelector(':scope > .furl-room');
    if (!room && make) {
      room = document.createElement('div');
      room.className = 'furl-room';
      room.setAttribute('aria-hidden', 'true');
      page.append(room);
    }
    return room;
  }
  function scrollBy(s, by) { s.scrollTo({ top: s.scrollTop + by, behavior: 'instant' }); }
  // Takes back what room is no longer under the window's foot.
  function trim() {
    document.querySelectorAll('.furl-room').forEach(function (room) {
      var had = room.offsetHeight;
      if (!had) return;
      var s = scrollerOf(room), spare = Math.floor(s.scrollHeight - s.clientHeight - s.scrollTop);
      if (spare > 0) room.style.height = Math.max(0, had - spare) + 'px';
    });
  }
  // Notes where `el` is on the screen; calling what it gives back puts `el`
  // there again after the page has changed. `el` can be a function that finds
  // it, for a list drawn again meanwhile.
  function hold(el) {
    var find = typeof el === 'function' ? el : function () { return el; }, was = find();
    if (!was) return function () {};
    var top = was.getBoundingClientRect().top;
    return function () {
      var now = find();
      if (!now || !now.isConnected || !now.getClientRects().length) return;
      var s = scrollerOf(now), off = now.getBoundingClientRect().top - top;
      if (Math.abs(off) >= 0.5) {
        scrollBy(s, off);
        var left = now.getBoundingClientRect().top - top;
        if (left >= 1) {
          var room = roomIn(now, true);
          room.style.height = Math.ceil(room.offsetHeight + left) + 'px';
          scrollBy(s, left);
        }
      }
      trim();
    };
  }
  // Holds it for as long as `going` says something is moving. Scrolling
  // meanwhile is the person's, and ends it.
  function steady(settle, going) {
    var theirs = false;
    function let_go() { theirs = true; }
    ['wheel', 'touchmove'].forEach(function (k) { addEventListener(k, let_go, { passive: true, once: true }); });
    function done() { ['wheel', 'touchmove'].forEach(function (k) { removeEventListener(k, let_go); }); }
    (function step() {
      if (theirs) return done();
      settle();
      if (going()) requestAnimationFrame(step); else done();
    })();
    return function () { if (!theirs) settle(); };
  }
  // For something that moves by itself (a card's own transition).
  function still(el, ms) { var end = performance.now() + ms; steady(hold(el), function () { return performance.now() < end; }); }

  // Where an open section's heading stays in view: under the tabs, where the
  // page has them.
  function underTabs() {
    var tabs = document.querySelector('.dashboard-toolbar');
    document.documentElement.style.setProperty('--tabs-foot', (tabs && tabs.offsetHeight ? tabs.offsetHeight + (parseFloat(getComputedStyle(tabs).top) || 0) : 0) + 'px');
  }
  addEventListener('resize', underTabs);

  // Opens or closes `body` under `handle`. `now`: no sliding, for a page
  // brought straight to it.
  function furl(handle, body, open, now) {
    var settle = hold(handle), was = moving.get(body), from = body.hidden ? null : getComputedStyle(body), at = from && was ? { m: from.marginBottom, c: from.clipPath, o: from.opacity } : null;
    if (was) { was.onfinish = null; was.cancel(); moving.delete(body); }
    handle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (!was && body.hidden === !open) return;
    // In view under the tabs for as long as any of its part shows.
    if (open) { underTabs(); handle.classList.add('furl-open'); }
    function arrive() { body.hidden = !open; handle.classList.toggle('furl-open', open); }
    if (now || calm() || !body.animate) {
      arrive();
      settle();
      return;
    }
    body.hidden = false;
    var tall = body.offsetHeight, own = parseFloat(getComputedStyle(body).marginBottom) || 0;
    var shut = { marginBottom: own - tall + 'px', clipPath: 'inset(0 0 ' + tall + 'px 0)', opacity: 0 }, out = { marginBottom: own + 'px', clipPath: 'inset(0 0 0px 0)', opacity: 1 };
    var start = at ? { marginBottom: at.m, clipPath: at.c, opacity: at.o } : open ? shut : out;
    var move = body.animate([start, open ? out : shut], { duration: Math.min(420, 220 + tall * 0.15), easing: 'cubic-bezier(0.3, 0.7, 0.2, 1)', fill: 'both' });
    moving.set(body, move);
    var put = steady(settle, function () { return moving.get(body) === move; });
    move.onfinish = function () {
      moving.delete(body);
      arrive();
      move.cancel();
      put();
    };
  }
  addEventListener('scroll', trim, { passive: true, capture: true });
  // The browser's own folds close at once; their heading stays put too.
  document.addEventListener('click', function (e) {
    var s = e.target.closest && e.target.closest('summary');
    if (s) still(s, 120);
  });
  window.furl = furl;
  window.furl.hold = hold;
  window.furl.still = still;
})();
