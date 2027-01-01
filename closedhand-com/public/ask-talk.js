// What talking to the LLM from a page of closedhand.com is made of, the same in
// the home page's question box (ask.js) and the chat (chat.js): the noise while
// an answer is on its way, the letters sharpening out of it as it is written,
// and the conversation encrypted here (ask-private.js) to the sealed hardware
// the LLM runs in, sent, and its answer opened piece by piece as it arrives.
// Nothing where this browser can't encrypt.
(function () {
  var P = window.AskPrivate;
  if (!P || !P.ready || !window.fetch) return;
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var NOISE = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  var noise = function () { return NOISE[Math.floor(Math.random() * NOISE.length)]; };
  // A line of shifting noise while the answer is on its way.
  function wait(el) {
    if (still) { el.textContent = '…'; return; }
    var cells = [];
    [7, 4, 8, 5].forEach(function (length, n) {
      if (n) el.appendChild(document.createTextNode(' '));
      var w = document.createElement('span');
      w.className = 'ask-w';
      for (var i = 0; i < length; i++) {
        var ch = document.createElement('span'), real = document.createElement('span'), fuzz = document.createElement('span');
        ch.className = 'ask-ch'; real.className = 'ask-real'; fuzz.className = 'ask-noise';
        real.textContent = 'n'; fuzz.textContent = noise();
        ch.appendChild(real); ch.appendChild(fuzz); w.appendChild(ch); cells.push(fuzz);
      }
      el.appendChild(w);
    });
    el.churn = setInterval(function () { for (var i = 0; i < 6; i++) cells[Math.floor(Math.random() * cells.length)].textContent = noise(); }, 70);
  }
  // The answer as it is written: the letters of each piece sharpen out of
  // noise as it arrives, and the whole is left as plain text once it has all
  // come, or as show(el, text) puts it.
  function writing(el, show) {
    el.style.whiteSpace = 'pre-wrap';
    var text = '', queue = [], word = null, running = false, whole = false;
    function step() {
      // More at once when more is waiting, so the letters keep up with the answer.
      for (var n = Math.max(1, Math.ceil(queue.length / 12)); n > 0 && queue.length; n--) queue.shift().classList.add('on');
      if (queue.length) return requestAnimationFrame(step);
      running = false;
      if (whole) setTimeout(function () { if (whole) settle(); }, 650);
    }
    function settle() { if (show) show(el, text); else el.textContent = text; }
    return {
      add: function (piece) {
        // No emdashes in anything people read: a spaced hyphen, as Closedhand writes.
        piece = piece.replace(/\s*\u2014\s*/g, ' - ');
        if (/ $/.test(text)) piece = piece.replace(/^ +/, '');
        if (!text) piece = piece.replace(/^\s+/, '');
        if (!piece) return;
        text += piece;
        if (still) { el.textContent = text; return; }
        piece.split(/(\s+)/).forEach(function (part) {
          if (!part) return;
          if (/^\s+$/.test(part)) { el.appendChild(document.createTextNode(part)); word = null; return; }
          // A word that comes in two pieces stays one word, so it never breaks across lines.
          if (!word) { word = document.createElement('span'); word.className = 'ask-w'; el.appendChild(word); }
          Array.from(part).forEach(function (letter) {
            var ch = document.createElement('span'), real = document.createElement('span'), fuzz = document.createElement('span');
            ch.className = 'ask-ch'; real.className = 'ask-real'; fuzz.className = 'ask-noise';
            real.textContent = letter; fuzz.textContent = noise();
            ch.appendChild(real); ch.appendChild(fuzz); word.appendChild(ch); queue.push(ch);
          });
        });
        if (!running) { running = true; requestAnimationFrame(step); }
      },
      // All of it has come: returns the answer.
      end: function () {
        text = text.replace(/\s+$/, ''); whole = true;
        if (still) settle(); else if (!running) step();
        return text;
      },
      // Taken back: no answer came after all.
      stop: function () { whole = false; queue = []; }
    };
  }

  // The answer's events as they arrive (lib/ask.js): each piece is opened
  // here, in order, and given to hear; the last event says how it ended, and
  // is what this resolves to.
  function read(res, secret, hear) {
    var opened = Promise.resolve(), ended = null, rest = '';
    function take(some) {
      rest += some;
      for (var at; (at = rest.indexOf('\n\n')) >= 0;) {
        var line = rest.slice(0, at), event = null;
        rest = rest.slice(at + 2);
        if (line.indexOf('data: ') !== 0) continue;
        try { event = JSON.parse(line.slice(6)); } catch (e) { continue; }
        if (event.c) opened = opened.then(P.open.bind(null, event.c, secret)).then(hear);
        else ended = event;
      }
    }
    function finish() {
      return opened.then(function () {
        // Signed for by the sealed hardware only when whole: anything less is no answer.
        if (!ended || !ended.done) throw new Error('busy');
        return ended;
      });
    }
    if (!res.body || !res.body.getReader || !window.TextDecoder) return res.text().then(take).then(finish);
    var reader = res.body.getReader(), decoder = new TextDecoder();
    return (function more() {
      return reader.read().then(function (got) {
        if (got.done) return finish();
        take(decoder.decode(got.value, { stream: true }));
        return more();
      });
    })().catch(function (e) { opened.catch(function () {}); throw e; });
  }
  // The turns to one of closedhand.com's two routes, each encrypted to
  // held.key, which is replaced when the sealed hardware has a new one.
  function sent(route, held, turns, hear, again) {
    var mine = P.keys();
    return Promise.all(turns.map(function (t) { return P.seal(t.text, held.key); })).then(function (sealed) {
      return fetch(route, { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: held.key, client: mine.publicHex, messages: turns.map(function (t, i) { return { role: t.role, content: sealed[i] }; }) }) });
    }).then(function (res) {
      if (String(res.headers.get('Content-Type')).indexOf('text/event-stream') === 0) return read(res, mine.secret, hear);
      // No answer at all: said in JSON, with why.
      return res.json().then(function (body) {
        // The sealed hardware has a new key: encrypted again, once.
        if (res.status === 409 && body.key && !again) { held.key = body.key; return sent(route, held, turns, hear, true); }
        throw Object.assign(new Error(body.error || 'busy'), { limit: res.status === 429, status: res.status, body: body });
      });
    });
  }
  window.AskTalk = { still: still, wait: wait, writing: writing, sent: sent };
})();
