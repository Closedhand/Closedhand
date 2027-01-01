// Settings' Closedhand Code (closedhand-code.js) and, under it, any other
// coding app: the address, key and LLM name a coding app asks for,
// and OpenCode's settings written out ready to paste. The key is shown once,
// when it is made (webapp/coding-apps.js keeps only its hash).
(function () {
  var state = null, fresh = null, onMac = false;
  var el = function (id) { return document.getElementById(id); };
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
  function copy(text) {
    return button('Copy', 'quiet-link', function () {
      navigator.clipboard.writeText(text).then(function () { showToast('Copied.'); }).catch(function () { showToast('Select and copy it instead.', true); });
    });
  }
  // The address this page is open at is one the coding app can reach from the
  // same computer; the personal URL is reachable from any.
  function address() { return location.origin + '/v1'; }
  function openCode(key) {
    var models = {};
    models[state.model] = { name: 'Closedhand Abliterated', limit: { context: state.limits.context, output: state.limits.output } };
    // small_model too: OpenCode otherwise gives small jobs, like naming a
    // conversation, to an LLM of its own choosing, which would then read it.
    return JSON.stringify({
      $schema: 'https://opencode.ai/config.json',
      model: 'closedhand/' + state.model, small_model: 'closedhand/' + state.model, share: 'disabled',
      provider: { closedhand: { npm: '@ai-sdk/openai-compatible', name: 'Closedhand', options: { baseURL: address(), apiKey: key }, models: models } },
    }, null, 2);
  }
  function fact(list, name, value, copied) {
    var dd = make('dd');
    dd.appendChild(typeof value === 'string' ? make('code', value) : value);
    if (copied) dd.appendChild(copy(copied));
    list.append(make('dt', name), dd);
  }
  function day(at) { return new Date(at).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }); }

  function render() {
    var body = el('coding-body'), apps = onMac ? make('div', '', 'code-others') : body;
    body.replaceChildren();
    if (onMac) {
      closedhandCode.into(body);
      body.append(apps);
      closedhandCode.last(body);
      apps.append(make('h3', 'Other coding apps'), make('p', 'Use Closedhand Abliterated in any app that takes an OpenAI compatible address.'));
    } else body.append(make('p', 'Your code and the replies are encrypted, so nobody but you can read them. Coding counts towards your plan\u2019s fair use.'));
    if (!state.key) {
      apps.append(button('Make a key', 'account-action-btn', newKey));
      return;
    }
    var facts = make('dl', '', 'account-facts');
    fact(facts, 'Address', address(), address());
    if (fresh) fact(facts, 'Key', fresh, fresh);
    else fact(facts, 'Key', make('span', 'Ends in ' + state.key.end + ', made ' + day(state.key.at)));
    fact(facts, 'Model', state.model, state.model);
    apps.append(facts);
    if (fresh) apps.append(make('p', 'Copy the key now. Closedhand shows it only this once.'));
    if (/^http:/.test(location.origin) && state.personal) {
      var elsewhere = make('p', 'This address works on this computer only. On any other, use ');
      elsewhere.append(make('code', state.personal), '.');
      apps.append(elsewhere);
    }
    apps.append(make('h3', 'Your own OpenCode'));
    var steps = make('ol'), file = make('li', 'Save this as '), config = openCode(fresh || 'YOUR_KEY');
    file.append(make('code', '~/.config/opencode/opencode.json'), (fresh ? '' : ', with your key in place of YOUR_KEY') + '. If you already have that file, add these lines to yours.');
    var pre = make('pre');
    pre.tabIndex = 0;
    pre.append(make('code', config));
    file.append(pre, copy(config));
    steps.append(file, make('li', 'Open OpenCode in your project\u2019s folder and say what you want built or fixed.'));
    apps.append(steps, make('h3', 'Anything else'), make('p', 'Choose \u201cOpenAI compatible\u201d as the provider, then give the address, key and model above.'));
    var ways = make('div', '', 'coding-ways');
    ways.append(button('Make a new key', 'account-action-btn', async function (b) {
      if (await askFirst(b, { text: 'Make a new key? The one your coding apps use now stops working.', yes: 'Make a new key' })) newKey(b);
    }), button('Remove key', 'quiet-link danger-link', async function (b) {
      if (!(await askFirst(b, { text: 'Remove the key? Coding apps using it stop working.', yes: 'Remove' }))) return;
      var res = await fetch('/api/coding-apps/key', { method: 'DELETE' }).catch(function () { return null; });
      if (!res || !res.ok) return showToast('Could not remove the key just now. Try again.', true);
      state.key = null; fresh = null; render(); showToast('Removed');
    }));
    apps.append(ways);
  }
  async function newKey(b) {
    b.disabled = true;
    var res = await fetch('/api/coding-apps/key', { method: 'POST' }).catch(function () { return null; });
    var made = res && res.ok ? await res.json().catch(function () { return null; }) : null;
    b.disabled = false;
    if (!made) return showToast('Could not make a key just now. Try again.', true);
    fresh = made.key; state.key = { end: made.end, at: made.at };
    render();
  }
  // Shown only while the plan has Closedhand Abliterated.
  async function load(theirs) {
    var block = el('coding-block');
    if (!theirs) { block.hidden = true; return; }
    var res = await fetch('/api/coding-apps').catch(function () { return null; });
    var got = res && res.ok ? await res.json().catch(function () { return null; }) : null;
    if (!got || !got.available) { block.hidden = true; return; }
    state = got;
    if (fresh && (!got.key || fresh.slice(-4) !== got.key.end)) fresh = null;
    onMac = await closedhandCode.load();
    el('coding-name').textContent = onMac ? 'Closedhand Code' : 'Coding apps';
    el('coding-line').hidden = !onMac;
    el('coding-line-apps').hidden = onMac;
    render();
    block.hidden = false;
    if (wanted) show();
  }
  // Brought here from the Code tab (#code): opened out and in view, once the
  // section is there.
  var wanted = false;
  function show() {
    var block = el('coding-block');
    wanted = block.hidden;
    if (wanted) return;
    toggleFurl('coding', true, true);
    setTimeout(function () { block.scrollIntoView({ block: 'start' }); }, 60);
  }
  window.codingApps = { load: load, show: show };
})();
