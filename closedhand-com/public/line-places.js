// Who LINE is offered to. From May 2027 LINE keeps only the Official Accounts
// meant for Japan, Taiwan, Thailand and Indonesia, wherever their owner lives:
// so to people living in one of them, by their time zone, and to people
// anywhere who read its language. Setup, the home page and the welcome emails
// all ask this file; the app's copy and the website's are the same.
(function () {
  const ZONES = ['Asia/Tokyo', 'Japan', 'Asia/Taipei', 'ROC', 'Asia/Bangkok', 'Asia/Jakarta', 'Asia/Pontianak', 'Asia/Makassar', 'Asia/Ujung_Pandang', 'Asia/Jayapura'];
  const READ = /^(ja|th|id)(-|$)|^zh-(hant|tw|hant-tw)$/i;
  const forLine = (zone, ...langs) => ZONES.includes(zone) || langs.some(l => READ.test(l || ''));
  if (typeof module === 'object') { module.exports = { forLine }; return; }
  // On the home page.
  const { navigator, document } = globalThis;
  let zone;
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) {}
  if (forLine(zone, navigator.language)) document.documentElement.classList.add('line-here');
})();
