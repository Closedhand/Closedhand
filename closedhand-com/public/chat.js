// The chat on closedhand.com (/chat), for someone subscribed with no Closedhand
// on a computer yet, in whatever browser they signed in with. It is where the
// free trial leads at once. Each message goes to the uncensored LLM Closedhand
// provides the way the home page's box sends one (ask-talk.js): encrypted in
// this browser, which alone keeps the conversation, so closedhand.com can read
// none of it. Pictures are made the same private way (ask-picture.js). What was
// said on the home page carries on here, and a picture blurred there clears.
// Someone signed in without the subscription sees what it is and how to start
// it (unlock), with what they brought behind it.
// Email, files, reminders and the rest need Closedhand on a computer: an
// answer that does says so with a line this page puts the download in place
// of. Once it is there the conversation moves into it (carry.js) and this
// leads to it.
(function () {
  var $ = function (id) { return document.getElementById(id); };
  var T = window.AskTalk, page = $('chat'), scroll = $('scroll'), thread = $('thread'), form = $('form'), input = $('input'), send = $('send');
  var status = function (text) { $('status').textContent = text; $('status').hidden = !text; };
  var COMPUTER = '/start?computer=1';
  // KEY is read by carry.js and forgotten by account.js too. Whose it is goes
  // with it, so an account never opens another's.
  var KEY = 'ch-chat', BOX = 'ch-ask', LONGEST = 300;
  // offer: what subscribing is, or that they have (lib/plus.js chatOffer).
  var state = { who: null, key: null, offer: null, email: null, turns: [], busy: false, unanswered: [], starting: false };
  function paid() { return !!state.offer && !!state.offer.subscribed; }
  var handheld = document.documentElement.classList.contains('handheld');

  // Questions and answers in turn, whatever was kept.
  function plain(turns) {
    var out = [];
    (Array.isArray(turns) ? turns : []).forEach(function (t) {
      if (t && typeof t.text === 'string' && t.text && t.role === (out.length % 2 ? 'assistant' : 'user')) out.push({ role: t.role, text: t.text, at: Number(t.at) || Date.now() });
    });
    return out.length % 2 ? out.slice(0, -1) : out;
  }
  function read(key) { try { return JSON.parse(localStorage.getItem(key) || 'null'); } catch (e) { return null; } }
  function keep() {
    if (state.turns.length > LONGEST) {
      state.turns = state.turns.slice(-LONGEST);
      pictures('readwrite', function (s) { s.delete(IDBKeyRange.upperBound(state.turns[0].at, true)); }).catch(function () {});
    }
    // What was being written is kept while the page is away paying.
    var draft = input.value.trim();
    try { state.turns.length || draft ? localStorage.setItem(KEY, JSON.stringify({ who: state.who, turns: state.turns, draft: draft })) : localStorage.removeItem(KEY); } catch (e) {}
  }
  // What was said on the home page carries on here, after anything said here
  // before.
  function earlier() {
    var mine = read(KEY), before = [];
    if (mine && mine.who === state.who) { input.value = String(mine.draft || ''); before = plain(mine.turns); }
    var box = read(BOX), turns = box && Date.now() - box.at < 7 * 24 * 3600 * 1000 && Array.isArray(box.turns) ? plain(box.turns.map(function (t) { return t && { role: t.role, text: t.text, at: Number(t.at) || Number(box.at) }; })) : [];
    try { localStorage.removeItem(BOX); } catch (e) {}
    return before.concat(turns);
  }

  // A picture is asked for in an answer, drawn and kept as the home page's are
  // (ask-picture.js). Those of a subscriber are shown; one that came locked
  // from the home page clears once they subscribe (lift).
  var A = window.AskPicture, TAG = A && A.TAG, pictures = A && A.store;
  var veils = [], lifting = null;
  // What each of them says: the trial, or that it is on its way.
  function asks() {
    var o = state.offer || {}, coming = state.starting || !!o.subscribed;
    veils.forEach(function (v) {
      v.go.hidden = coming;
      v.box.classList.toggle('starting', coming);
      A.asks(v, o.waiting || !state.offer ? 7 : o.days, o.price);
      if (coming) v.fine.textContent = ''; else if (o.waiting) v.fine.textContent = terms().fine;
    });
  }
  // All of them opened, once subscribed, and kept as any other picture is.
  function lift() {
    if (lifting || !veils.length || !state.offer || !state.offer.subscribed) return;
    lifting = setTimeout(function () {
      var some = veils;
      asks();
      fetch('/api/chat/picture/unlock', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ids: some.map(function (v) { return v.kept.id; }).slice(-200) }) })
        .then(function (r) { if (!r.ok) throw new Error('not yet'); return r.json(); })
        .then(function (d) { return Promise.all(some.map(function (v) { return d.keys[v.kept.id] ? A.whole(v.kept, d.keys[v.kept.id]).catch(function () { return A.whole(v.kept, d.theirs[v.kept.id]); }).then(function (bytes) { v.bytes = bytes; }, function () {}) : null; })); })
        .then(function () {
          var open = some.filter(function (v) { return v.bytes; });
          veils = [];
          if (open.length) open[open.length - 1].box.scrollIntoView({ block: 'center' });
          setTimeout(function () { open.forEach(function (v) { v.lift(v.bytes); }); }, 500);
          open.forEach(function (v) { pictures('readwrite', function (s) { s.put(v.bytes, v.at); }).catch(function () {}); });
          lifting = null;
        }).catch(function () { lifting = setTimeout(function () { lifting = null; lift(); }, 3000); });
    }, 250);
  }
  // Put where it belongs: there, or waiting.
  function put(box, t, made) {
    if (!made.id) return A.hang(box, t.text, made);
    veils.push(A.veil(box, t, made, false, subscribe));
    count(); lift();
  }
  // An answer that needs Closedhand on a computer ends with a line naming the
  // app it is about (lib/ask.js OFFER). Never shown: the app's own mark and the
  // way to the download stand there instead.
  var APP = /\s*\[on computer:?\s*([a-z]*)[^\]]*\]/i, MARKS = ['gmail', 'outlook', 'google', 'whatsapp', 'telegram', 'slack', 'notion', 'dropbox', 'github', 'shopify', 'xero'];
  function spoken(text) {
    text = text.replace(new RegExp(APP.source, 'gi'), '');
    // Still arriving: held back from where it may begin.
    var at = text.lastIndexOf('['), tail = at < 0 ? '' : text.slice(at).toLowerCase();
    return tail && tail.indexOf(']') < 0 && ('[on computer:'.indexOf(tail) === 0 || tail.indexOf('[on computer') === 0) ? text.slice(0, at).replace(/\s+$/, '') : text;
  }
  function offered(li, text) {
    var app = APP.exec(text);
    if (!app) return;
    var box = document.createElement('div'), name = app[1].toLowerCase(), known = MARKS.indexOf(name) >= 0, mark = document.createElement(known ? 'img' : 'span'), b = document.createElement('button');
    box.className = 'chat-offer';
    if (known) { mark.src = '/logos/' + name + '.svg'; mark.alt = ''; } else mark.className = 'fist';
    b.type = 'button'; b.textContent = handheld && state.email ? 'Email me the download' : 'Download Closedhand';
    b.addEventListener('click', function () { download(b, function (text) { b.textContent = text; }); });
    box.appendChild(mark); box.appendChild(b); li.appendChild(box);
  }
  // On a phone the download goes to their email, to open on a computer; on a
  // computer, or with no email to send to, it is a page away.
  function download(b, say) {
    if (!handheld && state.offer && (state.offer.subscribed || state.offer.waiting)) { if (APPS) getApp(); return choose(true, true); }
    if (!handheld || !state.email) { location.href = handheld ? COMPUTER : '/#ways'; return; }
    b.disabled = true; say('Sending…');
    fetch('/api/phone-signup', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ again: true, lang: navigator.language }) })
      .then(function (r) { return r.json(); }).then(function (d) {
        if (d.setUp) { location.href = '/open'; return; }
        if (!d.emailed) throw new Error('not sent');
        say('Sent to ' + state.email + '. Open it on your computer.');
      }).catch(function () { b.disabled = false; say('That email couldn’t be sent just now. Try again in a minute.'); });
  }
  // Subscribed: the screen that says so and what is left to do. On a Mac or PC
  // the download starts by itself, and the chat is there while it comes; on a
  // phone it is in their email, to open on a computer; on Linux, where there is
  // no app, the way is Docker's line. Opened later from the line above the box.
  var PC = /Windows NT/.test(navigator.userAgent), APPS = !handheld && (PC || /Macintosh/.test(navigator.userAgent));
  function getApp() {
    var a = document.createElement('a');
    a.href = PC ? '/download/windows' : '/download/mac';
    state.loading = true; count(); a.click();
  }
  function theirs() {
    var o = state.offer || {}, coming = state.starting, trial = coming ? o.days > 0 || !!o.waiting : !!o.trial, go = $('got-go'), other = $('got-other');
    var sent = handheld && state.emailed && state.begun, steps = coming ? [] : state.loading ? ['Open ' + (PC ? 'Closedhand-Setup.exe' : 'Closedhand') + ' from your Downloads'].concat(state.email ? ['Sign in with ' + state.email] : []) : sent ? ['On your computer, open our email to ' + state.email, 'Download Closedhand and sign in'] : [];
    $('got').classList.toggle('coming', coming);
    $('got-title').textContent = coming ? (trial ? 'Starting your free trial…' : 'Starting your subscription…') : state.begun ? (trial ? 'Your free trial has started' : 'Your subscription has started') : state.loading ? 'Closedhand is downloading' : 'Set up Closedhand on ' + (handheld ? 'your' : 'this') + ' computer';
    $('got-lede').hidden = coming;
    $('got-lede').textContent = state.loading ? (state.begun ? 'Closedhand is downloading. You can chat here while it does.' : 'You can chat here while it does.') : sent ? 'You can chat here now. For your email, files and apps, set Closedhand up on your computer.' : state.begun && !handheld ? 'You can chat here now. For your email, files and apps, set Closedhand up on this computer.' : 'It works across your email, calendar, files and anything else you connect.';
    $('got-steps').textContent = '';
    steps.forEach(function (words) { var li = document.createElement('li'); li.textContent = words; $('got-steps').appendChild(li); });
    $('got-fine').textContent = state.loading && PC ? window.closedhandWindows.note[1] : '';
    go.hidden = other.hidden = coming; go.disabled = other.disabled = false;
    go.textContent = state.loading ? 'Chat while you wait' : sent ? 'Start chatting' : handheld ? (state.email ? 'Email me the download' : 'Show me how') : APPS ? 'Download Closedhand' : 'Show me how';
    other.textContent = state.loading ? 'Download again' : sent ? 'Email it again' : 'Back to the chat';
  }
  function fetchIt(b) {
    if (APPS) { getApp(); choose(true, true); } else if (!handheld) location.href = '/#docker';
    else download(b, function (text) { $('got-fine').textContent = text; });
  }
  $('got-go').addEventListener('click', function () { state.loading || (handheld && state.emailed && state.begun) ? choose(false) : fetchIt(this); });
  $('got-other').addEventListener('click', function () { state.loading || (handheld && state.emailed && state.begun) ? fetchIt(this) : choose(false); });
  // The words of an answer stay as they came; what the page adds to it is put
  // into the reader's language (translate.js).
  function words(li) {
    var el = document.createElement('div');
    li.removeAttribute('data-own'); el.setAttribute('data-own', ''); el.style.whiteSpace = 'pre-wrap';
    li.appendChild(el);
    return el;
  }
  // opening: its pictures, on their way out of this browser's store.
  var opening = [];
  // A turn from before: its picture, or the words where there is none.
  function past(li, t) {
    if (t.role === 'user') li.textContent = t.text;
    else if (!TAG.test(t.text)) { shape(words(li), spoken(t.text)); offered(li, t.text); }
    else {
      var box = A.frame(li, t.text), plain = function () { li.classList.remove('picture'); li.setAttribute('data-own', ''); li.textContent = t.text.replace(TAG, ''); };
      try { opening.push(pictures('readonly', function (s) { return s.get(t.at); }).then(function (bytes) { bytes ? put(box, t, bytes) : plain(); }, plain)); } catch (e) { plain(); }
    }
  }

  // An answer once it is whole: code blocks, code and bold, everything else as
  // it was written. Built from text, so nothing in an answer runs.
  function shape(el, text) {
    el.textContent = '';
    var parts = text.split(/^```[^\n]*\n([\s\S]*?)^```[ \t]*\n?/m);
    parts.forEach(function (part, i) {
      if (i % 2) {
        var pre = document.createElement('pre'), block = document.createElement('code');
        block.textContent = part.replace(/\n$/, ''); pre.appendChild(block); el.appendChild(pre);
        return;
      }
      // A block of code has its own space round it.
      if (i) part = part.replace(/^\n+/, '');
      if (i < parts.length - 1) part = part.replace(/\n+$/, '');
      part.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).forEach(function (bit, j) {
        if (!bit) return;
        if (!(j % 2)) return el.appendChild(document.createTextNode(bit));
        var bold = bit[0] === '*', e = document.createElement(bold ? 'strong' : 'code');
        e.textContent = bold ? bit.slice(2, -2) : bit.slice(1, -1);
        el.appendChild(e);
      });
    });
  }
  function add(kind) {
    var li = document.createElement('li');
    li.className = kind;
    // What someone said and what was answered is never put into another language (translate.js).
    li.setAttribute('data-own', '');
    thread.appendChild(li);
    return li;
  }
  function show() {
    $('hello').hidden = !!thread.children.length && !page.classList.contains('choosing');
    $('clear').hidden = !state.turns.length;
  }

  // Above the box, what there is beyond the chat; under it, that nobody else can
  // read this, or that a month's fair use is gone.
  var day = function (iso) { return new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }); };
  function count() {
    var o = state.offer || {}, over = paid() && !!o.spent;
    if (!page.classList.contains('ready')) $('more-words').textContent = state.loading ? 'Closedhand is downloading' : paid() ? 'Set up Closedhand on ' + (handheld ? 'your' : 'this') + ' computer' : 'Unlock all of Closedhand';
    $('note').textContent = over ? (o.trial ? 'That’s the fair use in your free trial.' : 'That’s this month’s fair use.') + (o.renews ? ' More from ' + day(o.renews) + '.' : '')
      : state.starting ? 'Your free trial is starting…' : state.begun ? 'Your ' + (o.trial ? 'free trial' : 'subscription') + ' has started. Ask for anything.' : 'Nobody else can read this chat. It’s kept only in this browser.';
    $('carry-on').hidden = !over || o.trial || o.extended;
    input.disabled = over;
    asks();
    ready();
  }
  function ready() { send.disabled = state.busy || state.starting || input.disabled || !input.value.trim(); }
  function fit() { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; }

  // Who this is and what they have. Their Closedhand on a computer is
  // where the chat goes on, so the page leads there.
  function look() {
    return fetch('/api/chat', { cache: 'no-store' }).then(function (res) {
      return res.json().then(function (d) { return { status: res.status, d: d }; });
    }).then(function (r) {
      if (r.status === 401) { location.replace('/open'); throw new Error('away'); }
      if (r.d.error === 'off') { location.replace(COMPUTER); throw new Error('away'); }
      if (!r.d.who) throw new Error('busy');
      return r.d;
    });
  }
  function moved() {
    choose(false);
    page.classList.add('ready');
    $('more').href = '/open';
    $('more-words').textContent = 'Finish setup on your computer, then open Closedhand';
  }
  function take(d) {
    if (!('offer' in d)) return false;
    state.key = d.key; state.offer = d.offer; state.email = d.email; state.emailed = !!d.emailed;
    if (state.starting && d.offer && d.offer.subscribed) {
      state.starting = false; state.begun = true;
      // Pictures waiting clear first; then the download comes to nobody's surprise.
      if (APPS) setTimeout(getApp, veils.length > 0 ? 4500 : 1200);
      if (!veils.length) { state.loading = APPS; choose(true, true); }
    }
    count(); ways();
    lift();
    return true;
  }

  // What subscribing is, in the words of its button and the line under it.
  function terms() {
    var o = state.offer || {}, free = o.days > 0;
    return o.waiting ? { press: 'Start your free trial here', fine: 'You’re subscribed already. Nothing is charged until your trial ends.' }
      : free ? { press: 'Start ' + o.days + ' day free trial', fine: 'Cancel at any time with no charge.' + (o.price ? ' After the trial, ' + o.price + ' a month.' : '') }
        : { press: o.price ? 'Subscribe for ' + o.price + ' a month' : 'Subscribe', fine: 'Cancel any time.' };
  }
  // The Unlock screen: one main way, the subscription, which is the chat here
  // at once and everything else on their computer; and one free way beside it,
  // the download with an LLM of their own.
  function ways() {
    var o = state.offer, can = !!o && !o.subscribed, free = can && o.days > 0;
    $('subscribing').hidden = !can;
    if (can) {
      $('subscribe').textContent = terms().press;
      $('subscribe-fine').textContent = terms().fine + (handheld && !o.waiting ? (free ? '\n' : ' ') + 'Chat here now, and set up the rest on your computer.' : '');
      $('subscribe-agree').hidden = free || !!o.waiting;
    }
    var get = $('download');
    get.className = can ? 'unlock-later' + (o.waiting ? '' : ' own') : 'btn btn-primary';
    if (!can) { $('unlock').insertBefore(get, $('later')); $('unlock').insertBefore($('download-fine'), $('later')); }
    if (!get.disabled) {
      get.textContent = can && !o.waiting ? 'Or download free and use your own LLM' : handheld && state.email ? 'Email me the download' : 'Download Closedhand';
      $('download-fine').textContent = o && (o.subscribed || o.waiting) ? 'It’s included in your subscription.' : '';
    }
    $('later').hidden = !state.turns.length;
  }
  function choose(on, got) {
    got = on && (got || !!(state.offer && state.offer.subscribed));
    page.classList.toggle('choosing', on);
    $('hello').classList.toggle('unlocking', on);
    $('unlock').hidden = !on || got; $('got').hidden = !got; $('greeting').hidden = on;
    show();
    if (on) { got ? theirs() : ways(); input.blur(); scroll.scrollTop = 0; } else { scroll.scrollTop = scroll.scrollHeight; }
  }
  $('more').addEventListener('click', function (e) { if (!page.classList.contains('ready')) { e.preventDefault(); if (!state.busy) choose(true); } });
  $('later').addEventListener('click', function () { choose(false); });
  $('download').addEventListener('click', function () { download(this, function (text) { $('download-fine').textContent = text; }); });
  // To the payment page and back, from either button.
  function subscribe(b, say) {
    b.disabled = true; say('Opening…');
    keep();
    fetch('/api/plus/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ agreed: !(state.offer.days > 0) }) })
      .then(function (r) { return r.json(); }).then(function (d) {
        if (d.url) { location.assign(d.url); return; }
        if (!d.begun) throw new Error(d.error);
        b.disabled = false; started();
      }).catch(function () { b.disabled = false; say('Could not reach the payment service just now. Please try again.'); });
  }
  $('subscribe').addEventListener('click', function () { subscribe(this, function (said) { $('subscribe-fine').textContent = said; }); });
  window.addEventListener('pageshow', function (e) { if (e.persisted) { $('subscribe').disabled = false; ways(); asks(); again(); } });
  // Back from paying: the subscription is known here a moment later.
  function started() {
    var tries = 0;
    state.starting = true;
    choose(!veils.length, true); count();
    (function wait() {
      look().then(take, function () {}).then(function () {
        if (!state.starting) return;
        if (++tries < 60) return setTimeout(wait, tries < 15 ? 600 : 1500);
        state.starting = false; choose(!paid()); count();
      });
    })();
  }

  // The fist's smoke: the theme's own film, the HEVC one where it shows clear
  // (Safari) and the WebM elsewhere, as on the home page (views/home.html).
  (function () {
    var smoke = $('smoke'), still = matchMedia('(prefers-reduced-motion: reduce)').matches, seen = false;
    if (still) return;
    var hevc = smoke.canPlayType('video/quicktime; codecs="hvc1"') !== '';
    function play() { if (seen && !document.hidden) { var p = smoke.play(); if (p) p.catch(function () {}); } else smoke.pause(); }
    function film() {
      $('film').classList.remove('moving');
      smoke.src = '/orb/smoke' + (document.documentElement.getAttribute('data-theme') === 'light' ? '-light' : '') + (hevc ? '.mov' : '.webm');
      play();
    }
    smoke.muted = true;
    smoke.addEventListener('playing', function () { $('film').classList.add('moving'); });
    new IntersectionObserver(function (all) { var now = all[all.length - 1].isIntersecting; if (now && !smoke.src) { seen = now; film(); } else { seen = now; play(); } }).observe(smoke);
    document.documentElement.addEventListener('themechange', function () { if (smoke.src) film(); });
    document.addEventListener('visibilitychange', play);
  })();
  function again() { if (!document.hidden && !state.busy) look().then(function (d) { if (!take(d)) moved(); }).catch(function () {}); }
  document.addEventListener('visibilitychange', again);
  setInterval(again, 60000);

  // The latest of the conversation, as much as closedhand.com takes (lib/ask.js CHAT).
  function latest(turns) {
    var bytes = function (t) { return new TextEncoder().encode(t.text).length; };
    var size = bytes(turns[turns.length - 1]), from = turns.length - 1;
    while (from >= 2 && turns.length - from < 39) {
      size += bytes(turns[from - 1]) + bytes(turns[from - 2]);
      if (size > 120000) break;
      from -= 2;
    }
    return turns.slice(from);
  }

  // While an answer comes the page follows it, until the question is at the
  // top or someone scrolls for themselves.
  var following = null;
  function follow() { if (following) scroll.scrollTop = Math.min(scroll.scrollHeight, following.offsetTop - scroll.offsetTop - 12); }
  ['wheel', 'touchmove'].forEach(function (kind) { scroll.addEventListener(kind, function () { following = null; }, { passive: true }); });

  function ask(question) {
    question = String(question || '').trim();
    if (state.busy || state.starting || !question || input.disabled) return;
    // Not subscribed: what was written waits in the box.
    if (!paid()) return choose(true);
    state.busy = true;
    input.value = ''; fit(); ready();
    state.unanswered.forEach(function (el) { el.remove(); });
    state.unanswered = [];
    thread.classList.remove('instant');
    var mine = add('user'), theirs = add('bot'), at = Date.now(), raw = '', fed = 0, out = null;
    mine.textContent = question;
    T.wait(theirs);
    show();
    following = mine; follow();
    var turns = state.turns.concat([{ role: 'user', text: question, at: at }]);
    function hear(piece) {
      raw += piece;
      // Nothing is shown of a picture's description: it stays noise until the
      // picture is there.
      if (!out && A.maybe(raw)) return;
      piece = spoken(raw).slice(fed);
      if (!piece) return;
      fed += piece.length;
      if (!out) {
        clearInterval(theirs.churn);
        theirs.textContent = '';
        out = T.writing(words(theirs), function (el) { shape(el, spoken(raw)); });
      }
      out.add(piece.replace(/\*\*/g, ''));
      follow();
    }
    (state.key ? Promise.resolve() : look().then(function (d) { if (!take(d)) throw Object.assign(new Error('ready'), { status: 403 }); if (!state.key) throw new Error('busy'); })).then(function () {
      return T.sent('/api/chat', state, latest(turns), hear);
    }).then(function () {
      raw = raw.replace(/\s*\u2014\s*/g, ' - ').trim();
      var when = Date.now(), turn = { role: 'assistant', text: raw, at: when };
      if (out) { out.end(); offered(theirs, raw); follow(); state.turns = turns.concat([turn]); return keep(); }
      if (!TAG.test(raw)) throw new Error('busy');
      clearInterval(theirs.churn);
      var box = A.frame(theirs, raw);
      T.wait(box); follow();
      return A.draw('/api/chat/picture', raw).then(function (made) {
        function there() { clearInterval(box.churn); state.turns = turns.concat([turn]); keep(); put(box, turn, made); }
        return pictures('readwrite', function (s) { s.put(made, when); }).then(there, there);
      }, function () { clearInterval(box.churn); throw Object.assign(new Error('busy'), { picture: true }); });
    }).catch(function (e) {
      clearInterval(theirs.churn);
      if (out) out.stop();
      if (!input.value) { input.value = question; fit(); }
      if (e.status === 401) return location.replace('/open');
      if (e.limit || e.status === 402 || e.message === 'ready') {
        mine.remove(); theirs.remove();
        if (e.message === 'ready') return moved();
        // This month's fair use, until when, or no subscription any more, as
        // closedhand.com has it.
        return look().then(take, function () {}).then(function () { if (!paid()) choose(true); });
      }
      state.unanswered = [mine, theirs];
      theirs.classList.add('failed');
      theirs.removeAttribute('data-own');
      theirs.classList.remove('picture');
      theirs.textContent = e.picture ? 'The picture couldn’t be made just now. Try again in a minute.' : 'No answer came back just now. Try again in a minute.';
    }).then(function () { state.busy = false; show(); count(); follow(); });
  }

  // Cleared with a second press: it is kept nowhere else.
  var sure = null;
  $('clear').addEventListener('click', function () {
    var b = this;
    if (state.busy) return;
    if (!sure) {
      b.textContent = 'Clear it for good?';
      sure = setTimeout(function () { sure = null; b.textContent = 'Clear chat'; }, 4000);
      return;
    }
    clearTimeout(sure); sure = null; b.textContent = 'Clear chat';
    state.turns = []; state.unanswered = []; veils = []; clearTimeout(lifting); lifting = null; thread.textContent = '';
    keep(); show();
    pictures('readwrite', function (s) { s.clear(); }).catch(function () {});
  });
  form.addEventListener('submit', function (e) { e.preventDefault(); ask(input.value); });
  input.addEventListener('input', function () { fit(); ready(); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(input.value); }
  });
  // A phone's keyboard covers the page rather than shrinking it.
  if (window.visualViewport) {
    var seen = function () { document.documentElement.style.setProperty('--seen', visualViewport.height + 'px'); window.scrollTo(0, 0); };
    visualViewport.addEventListener('resize', seen); seen();
  }

  if (!T || !A) return location.replace(COMPUTER);
  look().then(function (d) {
    state.who = d.who;
    if (!('offer' in d)) return location.replace('/open');
    state.turns = earlier();
    keep();
    thread.classList.add('instant');
    state.turns.forEach(function (t) { var li = add(t.role === 'user' ? 'user' : 'bot'); past(li, t); });
    status('');
    page.hidden = false;
    take(d); show(); fit();
    scroll.scrollTop = scroll.scrollHeight;
    if (new URLSearchParams(location.search).get('subscribed') === '1') { history.replaceState(null, '', '/chat'); return Promise.all(opening).then(started, started); }
    if (!paid()) choose(true);
  }).catch(function (e) { if (e.message !== 'away') status('Couldn’t open the chat just now. Please try again.'); });
})();
