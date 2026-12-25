// Settings' Closedhand Code (webapp/closedhand-code.js): set it up once, then
// choose a project's folder and it opens there, or open one from before.
// Shown at the top of its section, above the address and key for other apps.
(function () {
  var state = null, box = null, poll = null, said = null;
  function make(tag, text, cls) {
    var node = document.createElement(tag);
    if (text) node.textContent = text;
    if (cls) node.className = cls;
    return node;
  }
  function button(text, cls, onclick) {
    var b = make('button', text, cls);
    b.type = 'button';
    b.onclick = function () { onclick(b); };
    return b;
  }
  async function call(where, method, body) {
    var res = await fetch('/api/closedhand-code' + where, { method: method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) }).catch(function () { return null; });
    var got = res ? await res.json().catch(function () { return null; }) : null;
    if (res && res.ok && got) { state = Object.assign({}, state, got); return got; }
    said = { text: (got && got.error) || 'Closedhand isn\u2019t answering just now. Try again.', wrong: true };
    return null;
  }
  async function follow() {
    clearTimeout(poll);
    var res = await fetch('/api/closedhand-code').catch(function () { return null; });
    var got = res && res.ok ? await res.json().catch(function () { return null; }) : null;
    if (got) { state = got; render(); }
    if (!got || got.getting !== null) poll = setTimeout(follow, 700);
  }
  async function open(b, more) {
    box.querySelectorAll('button').forEach(function (other) { other.disabled = true; });
    b.textContent = 'Opening\u2026';
    say(more.folder ? '' : 'Choose your project\u2019s folder in the window that opens.');
    said = null;
    var got = await call('/open', 'POST', more);
    if (got && got.opened) said = { text: more.terminal ? 'Opened in Terminal.' : 'Opened in your browser.' };
    render();
  }
  function say(text, wrong) {
    var line = box.querySelector('.code-said');
    line.textContent = text;
    line.classList.toggle('is-wrong', !!wrong);
  }
  function render() {
    if (!box || !state || !state.mac) return;
    box.replaceChildren(make('p', 'Choose a project\u2019s folder and say what you want built or fixed. Closedhand Code works in that folder by itself and asks before deleting, sending or publishing anything. Your code and the replies are encrypted, so nobody but you can read them. Coding counts towards your plan\u2019s fair use.'));
    if (!state.here) {
      box.append(make('p', 'Closedhand Code opens on the Mac running Closedhand: choose Open Closedhand in its menu bar, then Settings.'));
      return;
    }
    if (state.getting !== null) {
      var bar = make('div', '', 'code-bar');
      bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', 'Downloading OpenCode');
      bar.setAttribute('aria-valuenow', state.getting);
      bar.style.setProperty('--got', state.getting + '%');
      box.append(make('p', 'Downloading OpenCode, ' + state.getting + '%', 'code-got'), bar);
    } else if (!state.ready) {
      var row = make('div', '', 'coding-ways');
      row.append(button('Set up', 'account-action-btn', async function (b) {
        b.disabled = true; said = null;
        if (await call('/download', 'POST', {})) follow(); else render();
      }), make('span', 'Downloads OpenCode, which Closedhand Code is built on (' + state.size + ' MB).', 'code-note'));
      box.append(row);
    } else {
      box.append(button('Choose a folder', 'account-action-btn', function (b) { open(b, {}); }));
      if (state.folders.length) {
        var list = make('ul', '', 'code-folders');
        state.folders.forEach(function (f) {
          var li = make('li'), named = make('div', '', 'code-folder'), ways = make('div', '', 'coding-ways');
          named.append(make('strong', f.name), make('span', f.where));
          ways.append(button('Open', 'account-action-btn', function (b) { open(b, { folder: f.path }); }), button('Open in Terminal', 'quiet-link', function (b) { open(b, { folder: f.path, terminal: true }); }));
          ways.querySelectorAll('button').forEach(function (b) { b.setAttribute('aria-label', b.textContent + ': ' + f.name); });
          li.append(named, ways);
          list.append(li);
        });
        box.append(list);
      }
    }
    var line = make('p', '', 'code-said');
    line.setAttribute('role', 'status');
    box.append(line);
    if (said) say(said.text, said.wrong);
    else if (state.failed) say(state.failed, true);
    if (state.ready && state.getting === null) {
      var foot = make('div', '', 'coding-ways code-foot');
      foot.append(make('span', 'Built on OpenCode', 'code-note'), button('Remove', 'quiet-link', async function (b) {
        if (!(await askFirst(b, { text: 'Remove Closedhand Code and its conversations? Your projects stay as they are.', yes: 'Remove' }))) return;
        said = null;
        if (await call('', 'DELETE')) said = { text: 'Removed.' };
        render();
      }));
      box.append(foot);
    }
  }
  // Whether this Closedhand has it (the Mac app does), for the section's name.
  async function load() {
    await follow();
    return !!(state && state.mac);
  }
  function into(where) {
    box = make('div', '', 'code-here');
    where.append(box);
    render();
  }
  window.closedhandCode = { load: load, into: into };
})();
