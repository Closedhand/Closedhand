// Paying for the subscription (/pay#…): Polar's own card form in a frame, with
// nothing of Polar's code in this page, and above it what stopping costs, in
// view while the card goes in. lib/plus.js makes each payment and says here
// what it is, by its signed number after the #, which no server logs. Polar's
// form says when it has loaded, is closed, is paying and is done, in the
// messages its own embed reads, heard only from Polar's addresses and from
// this frame.
(function () {
  var POLAR = ['https://polar.sh', 'https://sandbox.polar.sh'];
  var $ = function (id) { return document.getElementById(id); };
  var say = function (text) { $('status').textContent = text; };
  function instead(words, href) { $('instead').textContent = words; $('instead').href = href; $('instead').hidden = false; }

  function about(d) {
    $('title').textContent = d.days ? 'Start your free trial' : 'Subscribe';
    $('lede').textContent = d.days ? 'No charge if you cancel within ' + d.days + ' days.'
      : (d.price ? d.price + (d.months > 1 ? ' every ' + d.months + ' months. ' : ' a month. ') : '') + 'Cancel any time.';
    $('title').hidden = $('lede').hidden = false;
  }

  function form(d) {
    var frame = document.createElement('iframe'), paying = false;
    var src = new URL(d.url), dark = document.documentElement.getAttribute('data-theme') !== 'light';
    src.searchParams.set('embed', 'true');
    src.searchParams.set('embed_origin', location.origin);
    src.searchParams.set('theme', dark ? 'dark' : 'light');
    if (document.documentElement.lang !== 'en') src.searchParams.set('locale', document.documentElement.lang);
    frame.className = 'pay-form';
    frame.title = 'Card details';
    frame.style.colorScheme = dark ? 'dark' : 'light';
    // Apple Pay and Google Pay need saying, to work inside a frame.
    frame.allow = "payment 'self' " + POLAR.join(' ') + "; publickey-credentials-get 'self' " + POLAR.join(' ');
    frame.src = src.href;
    // A browser that won't show it here still gets Polar's own page.
    var slow = setTimeout(function () { say('This is taking a while.'); instead('Open it on Polar’s page', d.url); }, 15000);
    window.addEventListener('message', function (e) {
      if (e.source !== frame.contentWindow || POLAR.indexOf(e.origin) === -1 || !e.data || e.data.type !== 'POLAR_CHECKOUT') return;
      if (e.data.event === 'loaded') { clearTimeout(slow); say(''); $('instead').hidden = true; }
      else if (e.data.event === 'confirmed') paying = true;
      else if (e.data.event === 'success') location.replace(d.then);
      else if (e.data.event === 'close' && !paying) location.assign(d.back);
    });
    document.querySelector('main').appendChild(frame);
  }

  fetch('/api/plus/pay', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pay: location.hash.slice(1) }) })
    .then(function (r) { return r.json().then(function (d) { return r.ok ? d : Promise.reject(d); }); })
    .then(function (d) {
      if (d.paid) return location.replace(d.then);
      about(d); form(d);
    }).catch(function (d) {
      if (d && d.gone) { say('This payment page has expired.'); return instead('Start again', d.back || '/start'); }
      say('Could not reach the payment service just now. Please try again.');
      instead('Try again', location.pathname); $('instead').onclick = function (e) { e.preventDefault(); location.reload(); };
    });
})();
