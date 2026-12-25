// The web chat's Code tab: Closedhand Code (webapp/closedhand-code.js) beside
// Chat, Sandbox and File Search. Their projects first; choosing one opens
// OpenCode's own screens on it, in the page. Only on the Mac running
// Closedhand, where those screens are, and only with the subscription.
(function () {
  var AWAY_MS = 30 * 60 * 1000, LOOK_MS = 20 * 1000;
  var state = null, frame = null, inView = false, busy = '', wrong = '', poll = null, look = null, away = null;
  var KEPT = 'code-project'; // a refresh comes back to the project that was open
  function view() { return document.getElementById('viewCode'); }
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

  // ---- A project, open --------------------------------------------------------
  async function open(folder, terminal) {
    if (busy) return;
    busy = terminal ? 'Opening Terminal\u2026' : folder ? 'Opening ' + folder.split('/').pop() + '\u2026' : 'Choose your project\u2019s folder in the window that opens.';
    wrong = '';
    render();
    var got = await ask('/open', { folder: folder || '', terminal: !!terminal });
    busy = '';
    if (got && got.page) {
      drop();
      frame = make('iframe', '', 'code-frame');
      frame.title = 'Closedhand Code';
      frame.allow = 'clipboard-read; clipboard-write; fullscreen';
      frame.src = got.page;
      frame.up = got.up;
      kept(got.folder);
    } else if (!got) { drop(); kept(''); }
    render();
    if (frame && inView) frame.focus();
  }
  function drop() { if (frame) frame.remove(); frame = null; }
  function projects() { drop(); kept(''); wrong = ''; render(); ask('').then(render); }
  // OpenCode starts again after an update or a restart, and the page it had
  // open is no use to the new one: opened again, on the same conversation.
  async function lookAgain() {
    if (!inView || !frame || busy || document.hidden) return;
    var mine = frame, got = await ask('');
    if (got && frame === mine && !busy && inView && got.up !== mine.up) open(kept());
  }

  // ---- What the tab shows -----------------------------------------------------
  function home() {
    var page = make('div', '', 'code-home');
    page.append(make('h2', 'Closedhand Code'));
    if (state.getting !== null) {
      var bar = make('div', '', 'code-bar');
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Downloading OpenCode');
      bar.setAttribute('aria-valuenow', state.getting);
      bar.style.setProperty('--got', state.getting + '%');
      page.append(make('p', 'Setting up, ' + state.getting + '%', 'code-got'), bar);
      return page;
    }
    if (!state.ready || !state.folders.length) page.append(make('p', 'Choose a project\u2019s folder and say what you want built or fixed. Closedhand Code works in that folder by itself and asks before deleting, sending or publishing anything.'));
    if (state.ready && state.folders.length) {
      var list = make('ul', '', 'code-projects');
      state.folders.forEach(function (f) {
        var li = make('li'), go = button('', 'code-project', function () { open(f.path); }), term = button('Open in Terminal', 'quiet-link', function () { open(f.path, true); });
        go.append(make('strong', f.name), make('span', f.where));
        term.setAttribute('aria-label', 'Open ' + f.name + ' in Terminal');
        li.append(go, term);
        list.append(li);
      });
      page.append(list);
    }
    var said = make('p', busy || wrong || state.failed, 'code-said' + (busy || !(wrong || state.failed) ? '' : ' is-wrong'));
    said.setAttribute('role', 'status');
    if (!state.ready) {
      page.append(button('Set up', 'cta', async function () {
        busy = 'Starting the download\u2026'; wrong = ''; render();
        await ask('/download', {});
        busy = ''; render(); follow();
      }), said, make('p', 'Downloads OpenCode, which Closedhand Code is built on (' + state.size + ' MB).', 'code-small'));
    } else {
      page.append(button('Choose a folder', 'cta', function () { open(''); }), said);
      var foot = make('p', '', 'code-small');
      foot.append(button(state.phones.length ? 'Your phone' : 'Connect your phone', 'quiet-link', function () { openDashSlide('#code'); }), make('span', 'Built on OpenCode'));
      page.append(foot);
    }
    return page;
  }
  function render() {
    var v = view();
    if (!state || !state.tab) return;
    if (!frame) { v.classList.remove('has-project'); v.replaceChildren(home()); place(); return; }
    // The frame is never moved once it is in the page: moving it reloads it.
    if (frame.parentNode === v) return;
    v.classList.add('has-project');
    var back = button('Projects', 'code-back', projects);
    v.replaceChildren(back, frame);
    place();
  }
  // From under the tabs to the foot of the window, whatever is above them.
  function place() {
    var tabs = document.getElementById('pageTabs').getBoundingClientRect();
    if (!tabs.height) return;
    view().style.setProperty('--code-top', Math.round(tabs.bottom) + 'px');
    view().style.setProperty('--tabs-h', Math.round(tabs.height) + 'px');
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
    clearTimeout(away); clearInterval(look);
    if (!now) { away = setTimeout(drop, AWAY_MS); return; }
    look = setInterval(lookAgain, LOOK_MS);
    requestAnimationFrame(place);
    if (frame) { lookAgain(); return; }
    if (state && state.ready && kept()) open(kept()); else { render(); follow(); }
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) lookAgain(); });
  window.addEventListener('resize', function () { if (inView) place(); });
  window.codeTab = { load: load, show: show, seen: seen };
})();
