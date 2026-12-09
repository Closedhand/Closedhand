// The home page's question box: one short conversation with the uncensored
// LLM Closedhand provides, before downloading anything. Each question is
// encrypted here (ask-private.js) to the sealed hardware the LLM runs in, and
// the answer comes back encrypted to a key made here for that question, a
// few words at a time as it is written, so closedhand.com carries both and
// can read neither (lib/ask.js). The
// conversation is kept in this browser for 7 days (KEY below), shown again
// when the page is opened, so that Closedhand, once set up on this computer,
// can carry it on: its web chat fetches it once through /carry (carry.js),
// which forgets it here.
(function () {
  var box = document.getElementById('ask');
  if (!box) return;
  var P = window.AskPrivate;
  if (!P || !P.ready || !window.fetch) { box.hidden = true; return; }
  var byId = function (id) { return document.getElementById(id); };
  var thread = byId('askThread'), form = byId('askForm'), input = byId('askInput'), send = byId('askSend');
  var slot = byId('askNextSlot'), next = null, note = byId('askNote'), unlockSlot = byId('askUnlockSlot'), unlock = null;
  var handheld = document.documentElement.classList.contains('handheld');
  var still = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var NOISE = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghjkmnpqrstuvwxyz23456789';
  var noise = function () { return NOISE[Math.floor(Math.random() * NOISE.length)]; };
  // A phone's box is too narrow for the whole invitation.
  if (handheld) input.placeholder = 'Ask what others refuse to answer';
  var state = { key: null, left: null, of: 3, turns: [], busy: false, unanswered: [] };
  // The conversation, kept in this browser only, for 7 days.
  var KEY = 'ch-ask', KEPT = 7 * 24 * 3600 * 1000;
  function keep() {
    try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), turns: state.turns.map(function (t) { return { role: t.role, text: t.text }; }) })); } catch (e) {}
  }
  function kept() {
    try {
      var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved && Array.isArray(saved.turns) && saved.turns.length && Date.now() - saved.at < KEPT) return saved.turns.filter(function (t) {
        return t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && t.text;
      });
      localStorage.removeItem(KEY);
    } catch (e) {}
    return [];
  }

  // The demo is a few messages in all, not a few a day: this browser counts
  // the ones it has sent, kept here only, like the conversation. closedhand.com
  // still allows each connection a few a day (lib/ask.js), which guards the
  // cost and is the most this can show.
  var USED = 'ch-ask-used';
  function used() { try { return Math.max(0, Number(localStorage.getItem(USED)) || 0); } catch (e) { return 0; } }
  function spent() { try { localStorage.setItem(USED, String(used() + 1)); } catch (e) {} }
  function leftOf(today) { return Math.max(0, Math.min(today, state.of - used())); }

  // The sealed hardware's key, and how many messages are left.
  // Asked for as the page settles, so the connection is ready for the question.
  var greeting = null;
  function hello() {
    if (!greeting) {
      greeting = fetch('/api/ask').then(function (res) { return res.json().then(function (body) { return { status: res.status, body: body }; }); }).then(function (r) {
        if (r.body.error === 'off') { box.hidden = true; throw new Error('off'); }
        if (!r.body.key) throw new Error('busy');
        state.key = r.body.key; state.of = r.body.of; state.left = leftOf(r.body.left);
        if (state.left === 0 && !state.turns.length) over();
        else if (!state.turns.length) count();
      });
      greeting.catch(function () { greeting = null; });
    }
    return greeting;
  }
  setTimeout(function () { hello().catch(function () {}); }, 600);

  function add(kind) {
    var li = document.createElement('li');
    li.className = 'ask-msg ' + kind;
    thread.appendChild(li);
    return li;
  }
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
  // come.
  function writing(el) {
    el.style.whiteSpace = 'pre-wrap';
    var text = '', queue = [], word = null, running = false, whole = false;
    function step() {
      // More at once when more is waiting, so the letters keep up with the answer.
      for (var n = Math.max(1, Math.ceil(queue.length / 12)); n > 0 && queue.length; n--) queue.shift().classList.add('on');
      if (queue.length) return requestAnimationFrame(step);
      running = false;
      if (whole) setTimeout(function () { if (whole) el.textContent = text; }, 650);
    }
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
        if (still) el.textContent = text; else if (!running) step();
        return text;
      },
      // Taken back: no answer came after all.
      stop: function () { whole = false; queue = []; }
    };
  }

  function went() { if (state.turns.length) fetch('/api/ask/went', { method: 'POST' }).catch(function () {}); }
  // Where a conversation leads: Closedhand itself. A computer has the
  // download just below, so the whole piece is the way there; a phone can
  // send its owner the link.
  var DOWN = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 5v14M6 13l6 6 6-6"/></svg>';
  // The phone's own sign for sharing, on the button that sends yourself the
  // link after the last question.
  var SHARE = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11v8a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-8"/></svg>';
  function down() {
    // On a phone, the card that says to download on a computer.
    var ways = byId(handheld ? 'firstSteps' : 'ways'), dl = byId('macAppLink');
    if (ways) ways.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' });
    if (dl) dl.focus({ preventScroll: true });
    call();
  }
  function sendLink(e) {
    went();
    var here = 'https://closedhand.com/', b = e.currentTarget, words = b.querySelector('.ask-share-words') || b;
    if (navigator.share) return navigator.share({ title: 'Closedhand', url: here }).catch(function () {});
    if (navigator.clipboard) navigator.clipboard.writeText(here).then(function () { words.textContent = 'Link copied'; }, function () {});
  }
  // After an answer, what Closedhand itself adds, as one quiet line in the
  // box's foot beside the questions left: the way to the download just below.
  // Downloading is how to carry on past the questions here, and what it adds.
  // On a computer the conversation moves into Closedhand (carry.js), so it
  // continues; a phone's line says keep chatting (its browser is not where
  // Closedhand is), short enough for one line on narrow phones too.
  var UNLOCKS = 'Download to continue this conversation, plus image generation, agentic assistance and more';
  var PHONE_UNLOCKS = 'Download to keep chatting, with images and actions';
  function unlockLine() {
    if (unlock) { unlock.hidden = false; return; }
    unlock = document.createElement('button');
    unlock.type = 'button'; unlock.className = 'ask-unlock';
    // One short line, the same on a phone and a computer, to the download
    // just below (on a phone, the card that says to download on a computer).
    unlock.textContent = handheld ? PHONE_UNLOCKS : UNLOCKS;
    unlock.insertAdjacentHTML('beforeend', DOWN);
    unlock.addEventListener('click', down);
    unlockSlot.appendChild(unlock);
  }
  function say(lead, words) {
    if (next) next.remove();
    next = document.createElement(handheld ? 'div' : 'button');
    next.className = 'ask-next';
    next.id = 'askNext';
    var line = document.createElement('span');
    line.className = 'ask-next-words';
    if (lead) { var strong = document.createElement('strong'); strong.textContent = lead; line.appendChild(strong); }
    line.appendChild(document.createTextNode(words));
    next.appendChild(line);
    if (handheld) {
      var go = document.createElement('button');
      go.type = 'button'; go.className = 'ask-next-go';
      go.insertAdjacentHTML('beforeend', SHARE + '<span class="ask-share-words">Send yourself the link</span>');
      go.addEventListener('click', sendLink);
      next.appendChild(go);
    } else {
      next.type = 'button';
      next.insertAdjacentHTML('beforeend', '<span class="ask-next-go">' + DOWN + '</span>');
      next.addEventListener('click', down);
    }
    slot.appendChild(next);
  }
  function hush(yes) { if (next) next.hidden = yes; if (unlock) unlock.hidden = yes; }
  var FREE = 'The first 7 days are free and need no card.';
  function after() {
    if (state.left === 0) return over(true);
    unlockLine();
    count();
  }
  // How many of the demo's messages are left: a mark for each, and the same
  // in words. One just asked goes out with a flare and the number rolls down.
  // None left is the download's to say, never a zero.
  var shown = null;
  function count() {
    if (!(state.left > 0)) { note.hidden = true; return; }
    var spent = shown !== null && state.left < shown && !still;
    shown = state.left;
    note.hidden = false;
    if (!note.querySelector('.ask-pips')) {
      note.textContent = '';
      var pips = document.createElement('span'), words = document.createElement('span');
      pips.className = 'ask-pips'; pips.setAttribute('aria-hidden', 'true');
      for (var i = 0; i < Math.max(state.of, state.left); i++) pips.appendChild(document.createElement('i'));
      words.className = 'ask-left';
      note.appendChild(pips); note.appendChild(words);
    }
    var marks = note.querySelectorAll('.ask-pips i');
    for (var j = 0; j < marks.length; j++) marks[j].className = j < state.left ? 'on' : '';
    var line = note.querySelector('.ask-left');
    line.textContent = (state.left === 1 ? 'One message' : state.left + ' messages') + ' left in this demo';
    if (spent) {
      if (marks[state.left]) marks[state.left].className = 'going';
      line.classList.remove('roll'); void line.offsetWidth; line.classList.add('roll');
    }
  }
  // asked: the questions ran out just now, as an answer came, so the piece
  // is brought into view with the download under it; a page that opens with
  // none left stays where it is.
  function over(asked) {
    box.classList.add('done');
    var lead = state.of === 1 ? 'You’ve used the message in this demo.' : 'You’ve used the ' + state.of + ' messages in this demo.';
    say(lead, handheld ? 'Closedhand runs on a computer. Carry on there: ' + FREE.charAt(0).toLowerCase() + FREE.slice(1)
      : 'Download Closedhand below to carry on' + (state.turns.length ? ': this conversation will be waiting in the web chat. ' : '. ') + FREE);
    note.hidden = true;
    foldAway(asked);
    if (asked) call();
    if (asked) setTimeout(function () { next.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' }); }, still ? 0 : 900);
  }
  // Used up, the conversation folds away so the way to Closedhand leads.
  // As the last answer comes, that question and answer stay to be read; a
  // page that opens used up folds it all, at once. The line in its place
  // opens it again, and folds it again.
  var foldButton = byId('askFold');
  function foldAway(asked) {
    var items = [].slice.call(thread.children);
    var hide = asked ? items.slice(0, Math.max(0, items.length - 2)) : items;
    if (!hide.length) return;
    var noun = asked ? 'earlier messages' : 'conversation';
    if (!asked) thread.classList.add('instant');
    hide.forEach(function (li) { li.classList.add('foldable'); li.dataset.height = li.scrollHeight; li.style.maxHeight = li.scrollHeight + 'px'; });
    void thread.offsetHeight;
    hide.forEach(function (li) { li.classList.add('folded'); li.setAttribute('aria-hidden', 'true'); });
    if (!asked) { void thread.offsetHeight; thread.classList.remove('instant'); }
    function label(open) {
      foldButton.textContent = (open ? 'Hide the ' : 'Show the ') + noun;
      foldButton.setAttribute('aria-expanded', String(open));
    }
    label(false);
    foldButton.hidden = false;
    foldButton.onclick = function () {
      var open = foldButton.getAttribute('aria-expanded') !== 'true';
      hide.forEach(function (li) {
        if (open) {
          li.style.maxHeight = li.dataset.height + 'px';
          li.classList.remove('folded'); li.removeAttribute('aria-hidden');
          // Open, it takes whatever room it needs (a narrower window).
          setTimeout(function () { if (!li.classList.contains('folded')) li.style.maxHeight = ''; }, 950);
        } else {
          li.dataset.height = li.scrollHeight; li.style.maxHeight = li.scrollHeight + 'px';
          void li.offsetHeight;
          li.classList.add('folded'); li.setAttribute('aria-hidden', 'true');
        }
      });
      label(open);
    };
  }
  // The way to Closedhand shows itself: the smoke ring behind swells once
  // (home.html), when the questions run out as an answer comes and whenever
  // the way to it is taken. A page that opens with none left stays quiet.
  function call() {
    if (still) return;
    document.dispatchEvent(new CustomEvent('closedhand-calls'));
  }

  // The answer's events as they arrive (lib/ask.js): each piece is opened
  // here, in order, and given to hear; the last event says how it ended.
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
        spent();
        state.left = leftOf(ended.left);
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
  function sent(turns, hear, again) {
    return hello().then(function () {
      // closedhand.com takes a conversation only so long (a day's questions and
      // their answers), and a page left open keeps its own for longer than
      // that: over a night, or while the site restarts. The latest of it goes,
      // starting at a question; without this every question after that was
      // turned away and the page could only say no answer came back.
      turns = turns.slice(-(Math.max(1, state.of) * 2 - 1));
      var mine = P.keys();
      return Promise.all(turns.map(function (t) { return P.seal(t.text, state.key); })).then(function (sealed) {
        return fetch('/api/ask', { method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ key: state.key, client: mine.publicHex, messages: turns.map(function (t, i) { return { role: t.role, content: sealed[i] }; }) }) });
      }).then(function (res) {
        if (String(res.headers.get('Content-Type')).indexOf('text/event-stream') === 0) return read(res, mine.secret, hear);
        // No answer at all: said in JSON, with why.
        return res.json().then(function (body) {
          // The sealed hardware has a new key: encrypted again, once.
          if (res.status === 409 && body.key && !again) { state.key = body.key; return sent(turns, hear, true); }
          if (res.status === 429) throw Object.assign(new Error('limit'), { limit: true });
          throw new Error('busy');
        });
      });
    });
  }

  // On a phone the first screen ends with the box and its examples. What
  // comes next starts below the screen when only a sliver of it would show,
  // so nothing sits half cut off at the foot; once a question is asked the
  // page is the conversation's, and the room goes.
  function fold() {
    if (!handheld) return;
    box.style.marginBottom = '';
    if (state.turns.length || state.busy || box.hidden || !box.offsetHeight) return;
    var rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16, after = box.nextElementSibling;
    while (after && !after.offsetHeight) after = after.nextElementSibling;
    if (!after) return;
    var showing = window.innerHeight - (after.getBoundingClientRect().top + window.scrollY);
    if (showing > 0 && showing < 5 * rem) box.style.marginBottom = ((parseFloat(getComputedStyle(box).marginBottom) + showing) / rem) + 'rem';
  }
  fold();
  window.addEventListener('resize', fold);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(fold, function () {});

  function ready() { send.disabled = state.busy || !input.value.trim(); }
  function fit() { input.style.height = 'auto'; input.style.height = input.scrollHeight + 'px'; }
  function ask(question) {
    question = String(question || '').trim();
    if (state.busy || !question) return;
    state.busy = true;
    // The smoke round the box brightens while the question is on its way and
    // settles as the answer comes (home.html, html[data-ask]).
    document.documentElement.dataset.ask = 'sending';
    fold();
    input.value = ''; fit(); ready();
    hush(true);
    // A question that got no answer makes way for the next try.
    state.unanswered.forEach(function (el) { if (el.parentNode) thread.removeChild(el); });
    var mine = add('user'), theirs = add('bot');
    mine.textContent = question;
    wait(theirs);
    theirs.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
    var turns = state.turns.concat([{ role: 'user', text: question }]);
    // The answer takes the place of the waiting line at its first words.
    var out = null;
    function hear(piece) {
      if (!out) {
        document.documentElement.dataset.ask = 'answering';
        clearInterval(theirs.churn);
        theirs.textContent = '';
        var words = document.createElement('span');
        theirs.appendChild(words);
        out = writing(words);
      }
      out.add(piece);
    }
    sent(turns, hear).then(function () {
      if (!out) throw new Error('busy');
      state.turns = turns.concat([{ role: 'assistant', text: out.end() }]);
      keep();
      after();
      // A long answer starts under its question, at the top of the screen.
      if (!box.classList.contains('done') && form.getBoundingClientRect().bottom > window.innerHeight) mine.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    }).catch(function (e) {
      clearInterval(theirs.churn);
      if (out) out.stop();
      if (e.limit) { thread.removeChild(mine); thread.removeChild(theirs); state.left = 0; return over(true); }
      state.unanswered = [mine, theirs];
      theirs.classList.add('failed');
      theirs.textContent = 'No answer came back just now. Try again in a minute.';
      if (!input.value) { input.value = question; fit(); }
      if (state.turns.length) hush(false);
    }).then(function () { state.busy = false; delete document.documentElement.dataset.ask; ready(); });
  }

  // A conversation from an earlier visit is shown as it was left, with what
  // comes next under it, once the page knows how many messages are left. It
  // stays kept for 7 days, to be carried into Closedhand (public/carry.js).
  var earlier = kept();
  function showEarlier() {
    earlier.forEach(function (t) {
      var li = add(t.role === 'user' ? 'user' : 'bot');
      li.style.whiteSpace = 'pre-wrap';
      li.textContent = t.text;
    });
  }
  //
  // Used up in this browser, it opens folded at once, without waiting on
  // closedhand.com: waited for, a page left before the answer came (Sign in
  // pressed at once) showed it all unfolded on coming back (2026-12-08).
  if (earlier.length) {
    state.turns = earlier;
    if (used() >= state.of) { showEarlier(); state.left = 0; over(); }
    else hello().then(function () {
      showEarlier();
      if (state.left === 0) over(); else after();
    }, showEarlier);
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); ask(input.value); });
  input.addEventListener('input', function () { fit(); ready(); });
  // First touched, the box stops calling for it.
  input.addEventListener('focus', function () { box.querySelector('.ask-box').classList.remove('fresh'); }, { once: true });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(input.value); }
  });
  // Going on to the download after asking is counted, and nothing else is.
  ['macAppLink', 'copyInstall'].forEach(function (id) { var el = byId(id); if (el) el.addEventListener('click', went); });
})();
