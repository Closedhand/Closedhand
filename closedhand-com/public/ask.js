// The home page's question box: one short conversation with the uncensored
// LLM Closedhand provides, before starting a free trial. Each question is
// encrypted in the browser (ask-talk.js, ask-private.js) to the sealed hardware the LLM runs in, and
// the answer comes back encrypted to a key made here for that question, a
// few words at a time as it is written, so closedhand.com carries both and
// can read neither (lib/ask.js). Asked for a picture, it makes one the same
// way (ask-picture.js): the first is shown, and the next waits behind smoke
// for the free trial. The conversation is kept in this browser for 7 days
// (KEY below), shown again when the page is opened. It carries on in the chat
// once the trial starts (chat.js), or in Closedhand once that is set up on this
// computer: its web chat fetches it once through /carry (carry.js). Either
// forgets it here.
(function () {
  var box = document.getElementById('ask');
  if (!box) return;
  var T = window.AskTalk, A = window.AskPicture;
  if (!T || !A) { box.hidden = true; return; }
  var byId = function (id) { return document.getElementById(id); };
  var thread = byId('askThread'), form = byId('askForm'), input = byId('askInput'), send = byId('askSend');
  var note = byId('askNote'), ended = byId('askOver'), trial = byId('trialLink');
  var handheld = document.documentElement.classList.contains('handheld');
  var still = T.still, wait = T.wait, writing = T.writing;
  var state = { key: null, left: null, of: 3, turns: [], busy: false, unanswered: [] };
  // The conversation, kept in this browser only, for 7 days.
  var KEY = 'ch-ask', KEPT = 7 * 24 * 3600 * 1000;
  function keep() {
    try { localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), turns: state.turns.map(function (t) { return { role: t.role, text: t.text, at: t.at }; }) })); } catch (e) {}
  }
  function kept() {
    try {
      var saved = JSON.parse(localStorage.getItem(KEY) || 'null');
      if (saved && Array.isArray(saved.turns) && saved.turns.length && Date.now() - saved.at < KEPT) return saved.turns.filter(function (t) {
        return t && (t.role === 'user' || t.role === 'assistant') && typeof t.text === 'string' && t.text;
      });
      if (saved && Array.isArray(saved.turns)) saved.turns.forEach(function (t) { if (t && A.TAG.test(t.text)) A.store('readwrite', function (s) { s.delete(Number(t.at)); }).catch(function () {}); });
      localStorage.removeItem(KEY);
    } catch (e) {}
    return [];
  }

  // A few messages are free here, once: this browser counts them, and
  // closedhand.com allows each connection as many a day (lib/ask.js), which
  // guards the cost.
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
  function went() { if (state.turns.length) fetch('/api/ask/went', { method: 'POST', keepalive: true }).catch(function () {}); }
  // Signed in already, with the chat (account-nav.js): the button under the box
  // opens it (home.html signedUp), and the conversation goes on there.
  function chats() { return document.documentElement.classList.contains('has-chat'); }
  window.addEventListener('closedhand-opens', function () { if (box.classList.contains('done')) lead(); });
  // A phone's owner sends their computer the link (send-link.js).
  document.addEventListener('ch-send-link', went);
  function after() {
    if (state.left === 0) return over(true);
    count();
  }
  // How many free messages are left. As one is spent the number rolls down.
  var shown = null;
  function count() {
    if (!(state.left > 0)) { note.hidden = true; return; }
    var spent = shown !== null && state.left < shown && !still;
    shown = state.left;
    note.hidden = false;
    note.textContent = '';
    var line = document.createElement('span');
    line.className = 'ask-left' + (spent ? ' roll' : '');
    line.textContent = shown === 1 ? 'One free message left' : used() ? shown + ' free messages left' : shown + ' free messages';
    note.appendChild(line);
  }
  // The one way on is the free trial's button under the box; a blurred picture
  // has its own, so while that is the last thing said the one below it goes.
  function last() { var li = thread.lastElementChild; return li && li.querySelector('.chat-picture') ? li : null; }
  function waits() { box.classList.toggle('waits', !!thread.querySelector('li:last-child .veiled')); }
  function lead() {
    ended.textContent = !state.turns.length ? '' : chats() ? 'Open the chat to continue this conversation.' : 'You’ve used your ' + state.of + ' free messages.';
    // A computer goes on by downloading (home.html goOn).
    box.classList.toggle('used-up', !!state.turns.length && !chats());
  }
  // asked: the questions ran out just now, as an answer came, so the way on
  // is brought into view; a page that opens with none left stays where it is.
  function over(asked) {
    box.classList.add('done');
    lead();
    note.hidden = true;
    foldAway(asked || !!last());
    if (asked) call();
    if (asked && !last()) setTimeout(function () { (handheld || chats() ? trial : byId('goOn')).scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'center' }); }, still ? 0 : 900);
  }
  // A picture, where its answer was. One that waits goes on to the trial.
  function put(frame, t, made, fresh) {
    if (!made.id) A.hang(frame, t.text, made);
    else {
      var price = document.querySelector('#trial [data-price]');
      A.asks(A.veil(frame, t, made, fresh, function (b) { b.disabled = true; went(); location.href = '/start'; }), 7, price && price.textContent);
    }
    waits();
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
      foldButton.textContent = (open ? 'Hide ' : 'Show ') + noun;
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

  // Encrypted, sent and read (ask-talk.js). closedhand.com takes a
  // conversation only so long (a day's questions and their answers), and a
  // page left open keeps its own for longer than that: over a night, or while
  // the site restarts. The latest of it goes, starting at a question; without
  // this every question after that was turned away and the page could only say
  // no answer came back.
  // think: the first question again, thinking first (lib/ask.js ask).
  function sent(turns, hear, think) {
    return hello().then(function () {
      turns = turns.slice(-(Math.max(1, state.of) * 2 - 1));
      return T.sent('/api/ask' + (think ? '?think=1' : ''), state, turns, hear);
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
    box.classList.add('talking'); box.classList.remove('waits');
    // A question that got no answer makes way for the next try.
    state.unanswered.forEach(function (el) { if (el.parentNode) thread.removeChild(el); });
    var mine = add('user'), theirs = add('bot');
    mine.textContent = question;
    wait(theirs);
    theirs.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
    var turns = state.turns.concat([{ role: 'user', text: question, at: Date.now() }]), raw = '', fed = 0;
    // The answer takes the place of the waiting line at its first words.
    // Nothing is shown of a picture's description: it stays noise until the
    // picture is there.
    var out = null;
    function hear(piece) {
      raw += piece;
      if (!out && A.maybe(raw)) return;
      if (!out) {
        document.documentElement.dataset.ask = 'answering';
        clearInterval(theirs.churn);
        theirs.textContent = '';
        var words = document.createElement('span');
        theirs.appendChild(words);
        out = writing(words);
      }
      out.add(raw.slice(fed)); fed = raw.length;
    }
    sent(turns, hear).then(function (ended) {
      // Nothing is drawn from an answer given without thinking first, which
      // only the first one is: it is asked again, thinking, as the same message.
      if (out || !A.TAG.test(raw) || turns.length > 1) return ended;
      raw = '';
      return sent(turns, hear, true).then(function () { return ended; }, function () { throw new Error('busy'); });
    }).then(function (ended) {
      var turn = { role: 'assistant', text: out ? out.end() : raw.replace(/\s*\u2014\s*/g, ' - ').trim(), at: Date.now() };
      function kept() {
        spent(); state.left = leftOf(ended.left);
        state.turns = turns.concat([turn]);
        keep();
      }
      if (out) { kept(); return after(); }
      if (!A.TAG.test(turn.text)) throw new Error('busy');
      clearInterval(theirs.churn);
      var frame = A.frame(theirs, turn.text), had = state.turns.filter(function (t) { return A.TAG.test(t.text); }).length;
      wait(frame);
      theirs.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'nearest' });
      return A.draw('/api/ask/picture', turn.text, had).then(function (made) {
        function there() { clearInterval(frame.churn); kept(); put(frame, turn, made, true); after(); }
        return A.store('readwrite', function (s) { s.put(made, turn.at); }).then(there, there);
      }, function () { clearInterval(frame.churn); throw Object.assign(new Error('busy'), { picture: true }); });
    }).then(function () {
      // A long answer starts under its question, at the top of the screen.
      if (!box.classList.contains('done') && form.getBoundingClientRect().bottom > window.innerHeight) mine.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    }).catch(function (e) {
      clearInterval(theirs.churn);
      if (out) out.stop();
      if (e.limit) { thread.removeChild(mine); thread.removeChild(theirs); state.left = 0; return over(true); }
      state.unanswered = [mine, theirs];
      theirs.classList.remove('picture');
      theirs.classList.add('failed');
      theirs.textContent = e.picture ? 'The picture couldn’t be made just now. Try again in a minute.' : 'No answer came back just now. Try again in a minute.';
      if (!input.value) { input.value = question; fit(); }
    }).then(function () { state.busy = false; delete document.documentElement.dataset.ask; ready(); });
  }

  // A conversation from an earlier visit is shown as it was left, with what
  // comes next under it, once the page knows how many messages are left. It
  // stays kept for 7 days, to be carried on (chat.js, carry.js).
  var earlier = kept();
  function showEarlier() {
    earlier.forEach(function (t) {
      var li = add(t.role === 'user' ? 'user' : 'bot');
      if (A.TAG.test(t.text)) {
        var frame = A.frame(li, t.text), words = function () { li.classList.remove('picture'); li.textContent = t.text.replace(A.TAG, ''); };
        A.store('readonly', function (s) { return s.get(t.at); }).then(function (made) { made ? put(frame, t, made) : words(); }, words);
        return;
      }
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
      if (state.left === 0) over(); else count();
    }, showEarlier);
  }

  form.addEventListener('submit', function (e) { e.preventDefault(); ask(input.value); });
  input.addEventListener('input', function () { fit(); ready(); });
  // First touched, the box stops calling for it.
  input.addEventListener('focus', function () { box.querySelector('.ask-box').classList.remove('fresh'); }, { once: true });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); ask(input.value); }
  });
  // Going on to the trial or the download after asking is counted, and nothing else is.
  document.querySelectorAll('#macAppLink, #windowsAppLink, #trialLink, [data-copy-install]').forEach(function (el) { el.addEventListener('click', went); });
})();
