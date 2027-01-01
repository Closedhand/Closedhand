// The web chat's Code tab: Closedhand Code (webapp/closedhand-code.js) beside
// Chat and File Search. Their projects first, each a folder; choosing one opens
// OpenCode's own screens on it, in the page. Only on the Mac running
// Closedhand, where those screens are, and only with the subscription.
(function () {
  var AWAY_MS = 30 * 60 * 1000, LOOK_MS = 20 * 1000;
  var state = null, frame = null, inView = false, busy = '', wrong = '', told = '', poll = null, look = null, away = null;
  var KEPT = 'code-project'; // a refresh comes back to the project that was open
  var FOLDER = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 18V6a2 2 0 012-2h4l2 2h8a2 2 0 012 2v10a2 2 0 01-2 2H5a2 2 0 01-2-2z"/></svg>';
  function view() { return document.getElementById('viewCode'); }
  function way() { return document.getElementById('codeBack'); }
  function mover() { return document.getElementById('codeFolder'); }
  function asks() { return document.getElementById('codeAsks'); }
  function asking() { return document.getElementById('codeAsking'); }
  function kept(folder) {
    try { if (folder === undefined) return sessionStorage.getItem(KEPT); if (folder) sessionStorage.setItem(KEPT, folder); else sessionStorage.removeItem(KEPT); } catch (e) { return null; }
  }
  function make(tag, text, cls) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, cls, onclick) {
    var b = make('button', text, cls);
    b.type = 'button';
    b.onclick = onclick;
    b.disabled = !!busy;
    return b;
  }
  async function ask(where, body) {
    var res = await fetch('/api/closedhand-code' + where, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}).catch(function () { return null; });
    var got = res ? await res.json().catch(function () { return null; }) : null;
    if (res && res.ok && got) { state = Object.assign({}, state, got); return got; }
    if (body) wrong = (got && got.error) || 'Closedhand isn\u2019t answering just now. Try again.';
    return null;
  }

  // Whether the project is what they are looking at, said as it changes: a job
  // that ends behind another tab or window is told of in their chat app.
  var page = Array.from(crypto.getRandomValues(new Uint8Array(8)), function (n) { return n.toString(16).padStart(2, '0'); }).join(''), front = null;
  function looking() {
    var now = frame ? inView && !document.hidden && document.hasFocus() : null;
    if (now !== front) { front = now; fetch('/api/closedhand-code/looking', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ page: page, front: now }) }).catch(function () {}); }
  }

  // ---- A project, open --------------------------------------------------------
  async function open(folder, terminal) {
    if (busy) return;
    busy = terminal ? 'Opening Terminal\u2026' : folder ? 'Opening ' + folder.split('/').pop() + '\u2026' : 'Choose your project\u2019s folder in the window that opens.';
    wrong = told = '';
    render();
    var got = await ask('/open', { folder: folder || '', terminal: !!terminal });
    busy = '';
    if (got && got.page) place(got);
    else if (!got) { drop(); kept(''); }
    render();
    if (frame && inView) frame.focus();
  }
  async function forget(f) {
    wrong = told = '';
    if (await ask('/forget', { folder: f.path })) told = f.name + ' is off this list. The folder and its sessions are still there.';
    render();
  }
  // The conversation they have open, carried on in another folder, such as one
  // inside this project. The window to choose it starts in this one.
  async function change() {
    if (busy || !frame) return;
    var mine = frame, b = mover(), was = b.textContent;
    busy = 'Choose your project\u2019s folder in the window that opens.';
    b.disabled = true; b.textContent = 'Choose a folder\u2026';
    wrong = told = '';
    problem();
    var got = await ask('/open', { from: kept() });
    busy = ''; b.disabled = false; b.textContent = was;
    if (frame !== mine) return render();
    if (got && got.page) { place(got); render(); if (inView) frame.focus(); } else if (!got) problem(wrong);
  }
  // Said above the project, which stays as it is.
  function problem(text) {
    var old = view().querySelector(':scope > .code-problem');
    if (old) old.remove();
    if (!text) return;
    var said = make('p', text, 'code-problem');
    said.setAttribute('role', 'alert');
    view().prepend(said);
  }
  function place(got) {
    drop();
    frame = make('iframe', '', 'code-frame');
    frame.title = 'Closedhand Code';
    frame.allow = 'clipboard-read; clipboard-write; fullscreen';
    frame.src = got.page;
    frame.up = got.up;
    kept(got.folder);
    looking();
  }
  function drop() { if (frame) frame.remove(); frame = null; looking(); }
  function projects() { drop(); kept(''); wrong = told = ''; render(); ask('').then(render); }
  // OpenCode starts again after an update or a restart, and the page it had
  // open is no use to the new one: opened again, on the same conversation.
  async function lookAgain() {
    if (!inView || !frame || busy || document.hidden) return;
    var mine = frame, got = await ask('');
    if (got && frame === mine && !busy && inView && got.up !== mine.up) open(kept());
  }

  // ---- Whether it asks first ----------------------------------------------------
  // Closedhand answers for them while it never asks (webapp/closedhand-code.js),
  // so a question on the screen goes the moment it is chosen.
  function showAsking() {
    asks().hidden = !(state && state.ready && (frame || state.folders.length));
    if (!state) return;
    asks().textContent = state.neverAsks ? 'Never asks' : 'Asks first';
    asks().classList.toggle('is-never', state.neverAsks);
    var ways = asking().children;
    ways[0].setAttribute('aria-pressed', String(!state.neverAsks));
    ways[1].setAttribute('aria-pressed', String(state.neverAsks));
  }
  async function choose(never) {
    asking().hidePopover();
    if (never === state.neverAsks) return;
    wrong = '';
    var got = await ask('/asking', { never: never });
    showAsking();
    problem(got ? '' : wrong);
    if (frame && inView) frame.focus();
  }

  // ---- What the tab shows -----------------------------------------------------
  function home() {
    var page = make('div', '', 'code-home');
    page.append(make('h2', 'Closedhand Code'));
    if (state.getting !== null) {
      var bar = make('div', '', 'code-bar');
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Setting up Closedhand Code');
      bar.setAttribute('aria-valuenow', state.getting);
      bar.style.setProperty('--got', state.getting + '%');
      page.append(make('p', 'Setting up, ' + state.getting + '%', 'code-got'), bar);
      return page;
    }
    if (!state.ready || !state.folders.length) page.append(make('p', 'Choose a project\u2019s folder and say what you want built or fixed. Closedhand Code works in that folder by itself and asks before deleting, sending or publishing anything.'));
    if (state.ready && state.folders.length) {
      page.append(make('p', 'Each project is a folder on your Mac, with its own sessions inside.'));
      var list = make('ul', '', 'code-projects');
      state.folders.forEach(function (f) {
        var li = make('li'), go = button('', 'code-project', function () { open(f.path); }), term = button('Open in Terminal', 'quiet-link', function () { open(f.path, true); }), off = button('Remove', 'quiet-link', function () { forget(f); });
        go.innerHTML = FOLDER;
        go.append(make('strong', f.name), make('span', f.where));
        term.setAttribute('aria-label', 'Open ' + f.name + ' in Terminal');
        off.setAttribute('aria-label', 'Remove ' + f.name + ' from this list');
        li.append(go, term, off);
        list.append(li);
      });
      page.append(list);
    }
    var said = make('p', busy || wrong || told || state.failed, 'code-said' + (busy || !(wrong || (!told && state.failed)) ? '' : ' is-wrong'));
    said.setAttribute('role', 'status');
    if (!state.ready) {
      page.append(button('Set up', 'cta', async function () {
        busy = 'Starting the download\u2026'; wrong = ''; render();
        await ask('/download', {});
        busy = ''; render(); follow();
      }), said, make('p', 'Downloads ' + state.size + ' MB to this Mac, once.', 'code-small'));
    } else {
      page.append(button(state.folders.length ? 'Open another folder' : 'Choose a folder', 'cta', function () { open(''); }), said);
      var foot = make('p', '', 'code-small');
      foot.append(button(state.phones.length ? 'Your phone' : 'Connect your phone', 'quiet-link', function () { openDashSlide('#code'); }));
      page.append(foot);
    }
    return page;
  }
  function render() {
    var v = view();
    if (!state || !state.tab) return;
    showAsking();
    if (!frame) { v.classList.remove('has-project'); v.replaceChildren(home()); way().hidden = mover().hidden = true; return; }
    // The frame is never moved once it is in the page: moving it reloads it.
    if (frame.parentNode === v) return;
    v.classList.add('has-project');
    v.replaceChildren(frame);
    way().hidden = mover().hidden = false;
  }
  async function follow() {
    clearTimeout(poll);
    await ask('');
    render();
    if (state && state.getting !== null) poll = setTimeout(follow, 700);
  }

  // ---- The tab ------------------------------------------------------------------
  // Whether this Closedhand has it here and now: asked once signed in, and
  // whenever the dashboard, where it is subscribed to and removed, closes.
  async function load() {
    if (!(await ask(''))) return;
    document.getElementById('tabCode').hidden = !state.tab;
    if (frame && (!state.tab || !state.ready)) { drop(); kept(''); }
    if (!state.tab && inView) switchPageTab('chat');
    else if (inView) render();
  }
  async function show() {
    await load();
    if (state && state.tab) switchPageTab('code');
  }
  // Left for half an hour, its screens are let go, so OpenCode can stop and
  // give its memory back. Coming back opens the same project again.
  function seen(now) {
    if (now === inView) return;
    inView = now;
    looking();
    clearTimeout(away); clearInterval(look);
    if (!now) { away = setTimeout(drop, AWAY_MS); return; }
    look = setInterval(lookAgain, LOOK_MS);
    if (frame) { lookAgain(); return; }
    if (state && state.ready && kept()) open(kept()); else { render(); follow(); }
  }
  document.addEventListener('visibilitychange', function () { looking(); if (!document.hidden) lookAgain(); });
  window.addEventListener('focus', looking);
  window.addEventListener('pagehide', function () {
    if (front !== null) navigator.sendBeacon('/api/closedhand-code/looking', new Blob([JSON.stringify({ page: page, front: null })], { type: 'application/json' }));
    front = null;
  });
  window.addEventListener('pageshow', looking);
  way().addEventListener('click', projects);
  mover().addEventListener('click', change);
  asking().addEventListener('beforetoggle', function (e) {
    var at = asks().getBoundingClientRect();
    if (e.newState === 'open') { asking().style.left = at.left + 'px'; asking().style.top = at.bottom + 8 + 'px'; }
  });
  asking().children[0].addEventListener('click', function () { choose(false); });
  asking().children[1].addEventListener('click', function () { choose(true); });
  // A click in the project is in OpenCode's page, which this one never hears.
  window.addEventListener('blur', function () { if (asking().matches(':popover-open')) asking().hidePopover(); setTimeout(looking); });
  window.codeTab = { load: load, show: show, seen: seen };
})();
