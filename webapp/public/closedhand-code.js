// Settings' Closedhand Code (webapp/closedhand-code.js). The work is in the web
// chat's Code tab (code-tab.js); here are the way to it, their phone, and, last
// in the section, resetting it. The address and key for other apps sit between.
(function () {
  var state = null, box = null, foot = null, pairing = null, joined = null;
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
    showToast((got && got.error) || 'Closedhand isn\u2019t answering just now. Try again.', true);
    return null;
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
    joined = null;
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
      showToast('The code ran out. Choose Connect a phone for a new one.', true);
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
          joined = null;
          if (await call('/phones/' + p.id, 'DELETE')) showToast('Phone removed.');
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
  // The web chat this dashboard is open over, at its Code tab.
  function openTab() {
    var chat = window.parent !== window && window.parent.codeTab ? window.parent : null;
    if (!chat) { location.href = '/#code'; return; }
    chat.closeDashSlide();
    chat.codeTab.show();
  }
  function render() {
    if (!box || !state || !state.mac) return;
    box.replaceChildren(make('p', state.here ? 'Closedhand Code is the Code tab, beside Chat.' : 'Closedhand Code opens on the Mac running Closedhand: choose Open Closedhand in its menu bar, then Code.'));
    if (state.here) box.append(button('Open Code', 'account-action-btn', openTab));
    box.append(make('p', 'Your code and the replies are encrypted, so nobody but you can read them. Coding counts towards your plan\u2019s fair use.', 'code-note code-terms'));
    if (state.here ? state.ready : state.phones.length) box.append(phonePart());
    if (!foot) return;
    foot.replaceChildren();
    foot.hidden = !(state.here && state.ready);
    if (foot.hidden) return;
    var off = button('Reset', 'account-action-btn', async function (b) {
      if (!(await askFirst(b, { text: 'Reset Closedhand Code? Its sessions are deleted and any connected phone is disconnected. Your projects stay as they are.', yes: 'Reset' }))) return;
      joined = null; stopPairing();
      if (await call('', 'DELETE')) showToast('Closedhand Code reset. Set it up again in the Code tab.');
      render();
    });
    off.setAttribute('aria-label', 'Reset Closedhand Code');
    foot.append(make('h3', 'Reset Closedhand Code'), make('p', 'Deletes its sessions and its download from this Mac and disconnects your phone. Your projects stay as they are. To use it again, set it up in the Code tab.'), off);
  }
  // Whether this Closedhand has it (the Mac app does), for the section's name.
  async function load() {
    var res = await fetch('/api/closedhand-code').catch(function () { return null; });
    var got = res && res.ok ? await res.json().catch(function () { return null; }) : null;
    if (got) { state = got; render(); }
    return !!(state && state.mac);
  }
  function into(where) {
    if (box && !box.isConnected) joined = null;
    box = make('div', '', 'code-here');
    foot = null;
    where.append(box);
    render();
  }
  function last(where) {
    foot = make('div', '', 'code-remove');
    where.append(foot);
    render();
  }
  window.closedhandCode = { load: load, into: into, last: last };
})();
