// What a visitor does on a page, for the insights page (lib/visits.js): each
// link or button they press, with its words and where it leads, and leaving
// the page, with the seconds spent on it and how far down they read, and
// arriving, with the browser's time zone, language and screen size. Nothing
// is stored in the browser; closedhand.com knows the visitor by their request,
// and each step names the page view it came from, a number made when the page
// opens and kept only while it is open: a page left open while the computer
// changed network still ends with the visitor who opened it.
(() => {
  const path = location.pathname;
  const view = Math.random().toString(36).slice(2, 12) + Date.now().toString(36);
  const send = body => {
    const data = new Blob([JSON.stringify({ path, view, ...body })], { type: 'application/json' });
    if (!(navigator.sendBeacon && navigator.sendBeacon('/api/visit', data))) {
      fetch('/api/visit', { method: 'POST', body: data, keepalive: true, headers: { 'Content-Type': 'application/json' } }).catch(() => {});
    }
  };
  // Arriving, with what the browser says about where and how it is: its time
  // zone, language and screen. A visitor that never sends this never ran the
  // page, which is almost always a program rather than a person.
  let zone = '';
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (_) {}
  send({ kind: 'arrive', zone, lang: navigator.language || '', screen: screen.width + 'x' + screen.height });
  document.addEventListener('click', e => {
    const t = e.target.closest && e.target.closest('a, button, summary, [role="button"]');
    if (!t) return;
    const text = (t.getAttribute('aria-label') || t.textContent || '').replace(/\s+/g, ' ').trim();
    send({ kind: 'click', text, href: t.getAttribute('href') || '' });
  }, true);
  const start = Date.now();
  let deepest = 0, left = false;
  const read = () => {
    const h = document.documentElement.scrollHeight - innerHeight;
    deepest = Math.max(deepest, h > 0 ? Math.min(100, scrollY / h * 100) : 100);
  };
  addEventListener('scroll', read, { passive: true });
  read();
  // Once per page: pagehide also comes when the page goes into the back-forward cache.
  addEventListener('pagehide', () => {
    if (left) return;
    left = true;
    send({ kind: 'leave', secs: (Date.now() - start) / 1000, scroll: deepest });
  });
  addEventListener('pageshow', e => { if (e.persisted) left = false; });
})();
