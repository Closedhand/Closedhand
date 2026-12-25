// Settings' Closedhand Code (webapp/closedhand-code.js): set it up once, then
// choose a project's folder and it opens there, or open one from before.
// Shown at the top of its section, above the address and key for other apps.
(function () {
  var state = null, box = null, poll = null, said = null, pairing = null, joined = null;
  var APPS = { ios: 'https://apps.apple.com/us/app/opencode/id6788226734', android: 'https://play.google.com/store/apps/details?id=ai.opencode.mobilecode' };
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
  // ---- Their phone -----------------------------------------------------------
  function link(text, href) {
    var a = make('a', text);
    a.href = href; a.target = '_blank'; a.rel = 'noopener';
    return a;
  }
  function day(at) { return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }); }
  function stopPairing() { if (pairing) clearTimeout(pairing.timer); pairing = null; }
  async function connectPhone(b) {
    if (b) { b.disabled = true; b.textContent = 'Making a code\u2026'; }
    said = null; joined = null;
    var renewed = pairing ? pairing.renewed + 1 : 0, before = state.phones.map(function (p) { return p.id; });
    stopPairing();
    var got = await call('/phone', 'POST', {});
    if (got && got.pairing) {
      pairing = Object.assign({ renewed: renewed, before: before }, got.pairing);
      waitForPhone();
    }
    render();
    if (b && pairing) box.querySelector('.code-pair').scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }
  // The panel turns into the phone's name the moment it connects. A code that
  // runs out while they look for the app is replaced, for a quarter of an hour.
  function waitForPhone() {
    var mine = pairing;
    mine.timer = setTimeout(async function () {
      if (!box || !box.isConnected) return stopPairing();
      var res = await fetch('/api/closedhand-code').catch(function () { return null; });
      var got = res && res.ok ? await res.json().catch(function () { return null; }) : null;
      if (pairing !== mine) return;
      if (got) {
        state = Object.assign({}, state, got);
        joined = state.phones.find(function (p) { return mine.before.indexOf(p.id) < 0; }) || null;
        if (joined) { stopPairing(); return render(); }
      }
      if (Date.now() < mine.until - 5000) return waitForPhone();
      if (mine.renewed < 2) return connectPhone();
      stopPairing();
      said = { text: 'The code ran out. Choose Connect a phone for a new one.' };
      render();
    }, 1500);
  }
  function pairPanel() {
    var panel = make('div', '', 'code-pair'), qr = make('img', '', 'code-qr'), side = make('div'), steps = make('ol'), get = make('li', 'Get OpenCode on your phone from the ');
    qr.src = 'data:image/svg+xml;utf8,' + encodeURIComponent(pairing.qr);
    qr.alt = 'Code to scan with OpenCode on your phone';
    get.append(link('App Store', APPS.ios), ' or ', link('Google Play', APPS.android), '.');
    steps.append(get, make('li', 'Open OpenCode there and scan this code.'));
    var wait = make('p', 'Waiting for your phone', 'code-wait'), ways = make('div', '', 'coding-ways');
    wait.setAttribute('role', 'status');
    ways.append(button('Copy link', 'quiet-link', function () {
      navigator.clipboard.writeText(pairing.link).then(function () { showToast('Copied. The link works once.'); }).catch(function () { showToast('Could not copy the link. Scan the code instead.', true); });
    }), button('Cancel', 'quiet-link', function () { stopPairing(); render(); }));
    side.append(steps, make('p', 'Only scan it with your own phone: a connected phone can work in your projects on this Mac.', 'code-note'), wait, ways);
    panel.append(qr, side);
    return panel;
  }
  function phonePart() {
    var part = make('div', '', 'code-phone');
    part.append(make('h3', 'On your phone'));
    if (pairing) { part.append(pairPanel()); return part; }
    if (joined) {
      var done = make('p', joined.name + ' connected. Your projects are in OpenCode there, wherever you are.', 'code-joined');
      done.setAttribute('role', 'status');
      part.append(done);
    } else if (!state.phones.length) part.append(make('p', 'Start work, follow it and answer questions from your phone, wherever you are.'));
    if (state.phones.length) {
      var list = make('ul', '', 'code-folders');
      state.phones.forEach(function (p) {
        var li = make('li'), named = make('div', '', 'code-folder');
        named.append(make('strong', p.name), make('span', 'Connected ' + day(p.at) + (day(p.seen) === day(p.at) ? '' : ', last used ' + day(p.seen))));
        var off = button('Remove', 'quiet-link', async function (b) {
          if (!(await askFirst(b, { text: 'Remove this phone? Closedhand Code stops working there until you connect the phone again.', yes: 'Remove' }))) return;
          said = null; joined = null;
          if (await call('/phones/' + p.id, 'DELETE')) said = { text: 'Phone removed.' };
          render();
        });
        off.setAttribute('aria-label', 'Remove ' + p.name + ', connected ' + day(p.at));
        li.append(named, off);
        list.append(li);
      });
      part.append(list);
    }
    if (!state.here) return part;
    if (state.needsUrl) {
      part.append(make('p', 'Your phone reaches this Mac through your personal URL. Claim yours first, then connect the phone.'), button('Claim your personal URL', 'account-action-btn', function () { state.needsUrl = false; render(); getPersonalUrlFromPrompt(); }));
    } else part.append(button(state.phones.length ? 'Connect another phone' : 'Connect a phone', 'account-action-btn', connectPhone));
    return part;
  }
  function render() {
    if (!box || !state || !state.mac) return;
    box.replaceChildren(make('p', 'Choose a project\u2019s folder and say what you want built or fixed. Closedhand Code works in that folder by itself and asks before deleting, sending or publishing anything. Your code and the replies are encrypted, so nobody but you can read them. Coding counts towards your plan\u2019s fair use.'));
    if (!state.here) {
      box.append(make('p', 'Closedhand Code opens on the Mac running Closedhand: choose Open Closedhand in its menu bar, then Settings.'));
      if (state.phones.length) box.append(phonePart());
      if (said) showToast(said.text, said.wrong);
      said = null;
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
      box.append(phonePart());
    }
    var line = make('p', '', 'code-said');
    line.setAttribute('role', 'status');
    box.append(line);
    if (said) say(said.text, said.wrong);
    else if (state.failed) say(state.failed, true);
    if (state.ready && state.getting === null) {
      var foot = make('div', '', 'coding-ways code-foot');
      foot.append(make('span', 'Built on OpenCode', 'code-note'), button('Remove', 'quiet-link', async function (b) {
        if (!(await askFirst(b, { text: 'Remove Closedhand Code, its conversations and any connected phone? Your projects stay as they are.', yes: 'Remove' }))) return;
        said = null; joined = null; stopPairing();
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
    if (box && !box.isConnected) joined = null;
    box = make('div', '', 'code-here');
    where.append(box);
    render();
  }
  window.closedhandCode = { load: load, into: into };
})();
