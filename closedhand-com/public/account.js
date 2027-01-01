// The Closedhand account page. The account's home is My Account in the
// person's dashboard, so signed in, with their Closedhand answering, this
// opens it there. Otherwise it shows what closedhand.com holds: which
// sign-in it is, the personal URL, the subscription and deleting the account.
// Deleting here can't reach the computer running Closedhand, so it says
// plainly what stays there.
(() => {
  const $ = id => document.getElementById(id);
  const say = (text, warn) => { $('status').textContent = text || ''; $('status').classList.toggle('warn', !!warn); };
  const providerName = p => p === 'microsoft' ? 'Microsoft' : 'Google';
  const show = screen => {
    for (const id of ['signed-out', 'details', 'deleted']) $(id).hidden = id !== screen;
    $('plus').hidden = screen !== 'details' || !((data?.plus?.available && (!data.held || data.plus.active)) || ['first-month', 'plus', 'ended', 'maintainer', 'ahead'].includes(data?.plan?.name));
  };
  let data = null;
  async function load() {
    try {
      const response = await fetch('/api/account', { cache: 'no-store' });
      if (!response.ok) throw new Error('unavailable');
      data = await response.json();
    } catch (_) { show(null); say('Could not look up your account. Please try again.', true); return; }
    say(welcome);
    if (!data.signedIn) {
      // From the one-tap link in Closedhand's chat to subscribe (then=subscribe),
      // or a page's Sign in (account-nav.js, then=/insights): signing in goes
      // on there. The sign-in itself takes only closedhand.com's own pages
      // (entry-navigation.js signInReturn).
      // A move to Railway (closedhand.com/railway/start) signs in here too,
      // to send Railway's answer only to a personal URL of this account.
      const then = new URLSearchParams(location.search).get('then');
      const path = then ? (then.startsWith('/') ? then : '/' + then) : '';
      const railway = /^\/railway\/start\?[A-Za-z0-9_.~%=&-]{1,1500}$/.test(path);
      if ((/^\/[a-z0-9/-]{0,60}$/.test(path) || railway) && path !== '/account') {
        for (const a of document.querySelectorAll('#signed-out a[href^="/auth/"]')) a.href = a.getAttribute('href').replace('return_to=%2Faccount', 'return_to=' + encodeURIComponent(path));
      }
      if (railway) $('signed-out').querySelector('h2').textContent = 'Sign in to move Closedhand to Railway';
      if (path === '/subscribe') $('signed-out').querySelector('h2').textContent = 'Sign in to subscribe';
      // Signed in with a provider that has no Closedhand account (none=…).
      const none = new URLSearchParams(location.search).get('none');
      // From Subscribe on the Pricing page, before Closedhand is set up, the
      // subscription belongs to the account setup makes, so it says so.
      if (none === 'google' || none === 'microsoft') {
        if (window.closedhandNoAccount($('none-note'), none)) return;
      }
      return show('signed-out');
    }
    const away = /^https:\/\/[a-z][a-z0-9-]{1,30}[a-z0-9]\.closedhand\.ai$/.test(data.url || '');
    // Its dashboard opens only once setup is finished: until then setup sends
    // the person back here (setup=1), or nobody could reach their account.
    const unfinished = away && new URLSearchParams(location.search).get('setup') === '1';
    if (away && !unfinished && await window.closedhandAnswers(data.url)) return location.replace(data.url + '/dashboard#account' + (['welcome', 'extended', 'ahead', 'carrying'].includes(back) ? '/' + back : ''));
    show('details');
    $('why-here').hidden = !away;
    if (unfinished) $('why-here').textContent = "Setup isn't finished on your computer yet, so this shows what closedhand.com holds.";
    $('acct-address').textContent = data.address || data.held || 'No personal URL yet';
    $('acct-address-note').textContent = data.address ? 'Your personal URL' : data.held ? 'Held for you until you set Closedhand up on your computer.' : 'Setup on your computer gives Closedhand one.';
    // Every account connected at setup signs in here, the first one first.
    const signIns = data.signIns && data.signIns.length ? data.signIns : [{ provider: data.provider, email: data.email }];
    $('acct-who').textContent = data.anonymous ? 'Signed in with your account number' : signIns.map(s => providerName(s.provider) + (s.email ? ': ' + s.email : '')).join(' · ');
    plus();
  }

  // Closedhand Managed Models: where the plan stands and how much of this
  // month's fair use is used, as a bar and never an amount, with when it
  // renews once most is used; then the ways to pay, or when the subscription
  // renews and the way to manage it. Prices are in the person's currency, as
  // Polar will charge, and crypto's in US dollars. The first month's end is
  // said in its last week only.
  const day = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' });
  const longDay = iso => new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  // "renews in 12 days (6 December)", the same for every plan.
  const renewsIn = iso => {
    const days = Math.max(1, Math.ceil((Date.parse(iso) - Date.now()) / 86400000));
    return "This month's fair use renews in " + days + (days === 1 ? ' day' : ' days') + ' (' + day(iso) + ').';
  };
  function bar(plan) {
    const shown = typeof data.used === 'number';
    $('fair-use').hidden = !shown;
    if (!shown) return;
    const share = Math.round(data.used * 100);
    // Never drawn empty: a little use still shows as a sliver, so the bar
    // doesn't look broken.
    $('fair-use-fill').style.width = Math.max(1, share) + '%';
    $('fair-use-track').setAttribute('aria-valuenow', String(share));
    const most = data.used >= 0.8 && !!plan.fair_use_renews_at;
    $('fair-use-renews').textContent = most ? renewsIn(plan.fair_use_renews_at) : '';
    $('fair-use-renews').hidden = !most;
  }
  function plus() {
    const p = data.plus || {}, prices = p.prices || {}, plan = data.plan || {};
    // The uncensored LLM Closedhand provides, by the name closedhand.com gives it.
    const model = data.model || 'Closedhand Abliterated';
    const state = [];
    $('ahead').hidden = true; $('agree').hidden = true;
    const email = data.plan?.email;
    // The LLM's name links to what the subscription is (closedhand.com/pricing).
    const about = document.createElement('a');
    about.href = '/pricing'; about.textContent = model;
    // An account made with an account number pays in crypto only.
    const offer = () => data.anonymous ? $('plus-about').replaceChildren('Pay ahead for ', about, ' in crypto, so you need no LLM provider of your own. With an account number, you pay in crypto only, never by card, so nothing ties your account to your name.')
      : $('plus-about').replaceChildren('Subscribe for ', about, (email ? ", Closedhand's own email address and private image generation." : ' and private image generation.')
      // Never had the free days: the subscription starts with a free trial (Polar's).
      + (p.free_month ? ' No charge if you cancel within 7 days. Then ' + (prices.plus ? prices.plus + ' a month' : 'a monthly price') + ', cancel any time.' : '')
      // In the free days that needed no card: subscribing now adds more, once, and charges nothing
      // until they end (the day said only in their last three days).
      + (p.free_until ? (p.more_days ? ' Subscribe before your free trial ends' : ' Subscribe now and nothing is charged until your free trial ends') + (Date.parse(p.free_until) - Date.now() <= 3 * 86400000 ? ' on ' + day(p.free_until) : '')
        + (p.more_days ? ' and you get ' + p.more_days + ' more days free, with nothing charged until those end too.' : '.') : ''));
    const subscribeLabel = p.free_month ? 'Start 7 day free trial' : 'Subscribe' + (prices.plus ? ' · ' + prices.plus + ' a month' : '');
    // Every button works again each time it is shown; the maintainer's are
    // greyed below.
    for (const b of $('plus').querySelectorAll('button')) b.disabled = false;
    // The maintainer's own account: the subscription with no charge and this
    // month's fair use. It shows what real accounts see, greyed out: the offer
    // to someone without the subscription and a subscriber's Manage
    // subscription, with a line saying why.
    if (plan.name === 'maintainer') {
      // Its state says when the fair use renews, always.
      if (typeof data.used === 'number') bar({}); else $('fair-use').hidden = true;
      $('plus-state').textContent = model + " is free for you as Closedhand's creator." + (plan.renews_at ? " This month's fair use renews on " + day(plan.renews_at) + '.' : '');
      $('plus-state').hidden = false;
      const offered = !!p.available;
      for (const id of ['plus-about', 'plus-get', 'plus-manage', 'plus-fine', 'agree']) $(id).hidden = !offered;
      // Carrying on is only ever offered to someone who used up a month's
      // fair use early, never beside Subscribe, so it isn't shown here.
      $('plus-extend').hidden = true;
      if (!offered) return;
      offer();
      $('plus-get').textContent = subscribeLabel;
      $('plus-fine').textContent = 'What people without the subscription and subscribers see, greyed out because ' + model + ' is free for you.';
      ways(p, false);
      // Showing the crypto prices still works; paying doesn't.
      for (const b of $('plus').querySelectorAll('button')) if (b.id !== 'ahead-crypto-show') b.disabled = true;
      return;
    }
    const crypto = !!p.ahead_until;
    if (plan.name === 'ahead') state.push(model + ' is paid until ' + longDay(plan.ends_at) + '.');
    else if (plan.name === 'first-month') {
      const left = Date.parse(plan.ends_at) - Date.now();
      state.push(left > 0 && left <= 3 * 86400000 ? 'Your free trial of Closedhand runs until ' + day(plan.ends_at) + '.' : 'Your free trial of Closedhand is running.');
    } else if (plan.name === 'ended') state.push('You no longer have ' + model + '.');
    if (['first-month', 'plus', 'ahead'].includes(plan.name)) bar(plan); else $('fair-use').hidden = true;
    const showState = () => { $('plus-state').textContent = state.join(' '); $('plus-state').hidden = !state.length; };
    if (!p.available) { $('plus-about').hidden = true; $('plus-fine').hidden = true; return showState(); }
    $('plus-about').hidden = p.active || crypto;
    offer();
    $('plus-get').hidden = p.active || crypto || !!data.anonymous;
    $('plus-get').textContent = subscribeLabel;
    $('plus-manage').hidden = !p.active;
    // A date months away says its year.
    const when = iso => (p.every ? longDay : day)(iso);
    if (p.active && p.waiting) state.push(p.ends_at ? 'Your subscription is cancelled and nothing is charged.' : 'You’re subscribed. Your free trial starts once Closedhand is set up on your computer, and nothing is charged until it ends.');
    else if (p.active && p.trial && p.ends_at) state.push('Your free trial runs until ' + day(p.ends_at) + ', then your subscription ends and nothing is charged.');
    else if (p.active && p.trial && p.renews_at) state.push('Your free trial runs until ' + day(p.renews_at) + ', then your subscription renews ' + (p.every ? 'every ' + p.every + ' months.' : 'at ' + (prices.plus || 'its monthly price') + ' a month.'));
    else if (p.active && p.ends_at) state.push('Ends on ' + when(p.ends_at) + '.');
    else if (p.active) state.push('Your subscription gives you ' + model + (p.renews_at ? (p.every ? ' and renews every ' + p.every + ' months, next on ' : ' and renews on ') + when(p.renews_at) : '') + '.');
    if ((p.active || crypto) && p.nearly) state.push(p.extended ? "You've used most of this month's fair use, carried on to the end of the month." : "You've used most of this month's fair use.");
    showState();
    // Carrying on, the way the plan is paid: by card, or in crypto.
    const extendPrice = crypto ? p.crypto_extend : prices.extend;
    // Never in a subscription's free 7 days, where it would add nothing.
    $('plus-extend').hidden = !((p.active || (crypto && extendPrice)) && p.nearly && !p.extended && !p.trial);
    $('plus-extend').textContent = 'Carry on to the end of the month' + (extendPrice ? ' · ' + extendPrice : '');
    $('plus-fine').textContent = p.active ? "Change your card, see your invoices or cancel on Polar's page." : crypto || data.anonymous ? '' : 'Cancel any time.';
    $('plus-fine').hidden = !$('plus-fine').textContent;
    ways(p, crypto);
    // The box shows above any button that charges at once.
    $('agree').hidden = $('plus-extend').hidden && !(!$('plus-get').hidden && !free(p)) && $('ahead').hidden;
  }
  // The other ways to pay: the subscription every 6 or 12 months, each a
  // button with its price and what that comes to a month, and paying ahead in
  // crypto behind a quiet link, or straight there while a plan paid in crypto
  // runs.
  function ways(p, crypto) {
    const longer = p.longer || [], coins = p.crypto || [];
    $('ahead').hidden = !longer.length && !coins.length;
    if ($('ahead').hidden) return;
    const button = (option, label, go) => {
      const b = document.createElement('button');
      b.type = 'button'; b.className = 'btn';
      b.textContent = label + ' · ' + option.price + (option.monthly ? ' (' + option.monthly + ' a month)' : '');
      b.addEventListener('click', () => go(b));
      return b;
    };
    $('ahead-about').textContent = crypto ? 'Pay ahead again in crypto to move the end on, priced in US dollars.' : longer.length ? 'Or subscribe every 6 or 12 months, for less a month.' : '';
    $('ahead-about').hidden = !$('ahead-about').textContent;
    $('plus-longer').replaceChildren(...longer.map(o => button(o, 'Every ' + o.months + ' months', b => p.free_until ? goTo('/api/plus/checkout', b, { months: o.months }) : pay('/api/plus/checkout', { months: o.months }, b))));
    $('plus-longer').hidden = !longer.length;
    $('ahead-crypto').replaceChildren(...coins.map(o => button(o, o.months + ' months', b => pay('/api/ahead/checkout', { months: o.months }, b))));
    $('ahead-crypto-label').textContent = 'In crypto, paid once and never renewed, priced in US dollars:';
    // Crypto is the only way for an account made with an account number, so
    // it is shown straight away.
    const open = crypto || !!data.anonymous;
    $('ahead-crypto').hidden = !open;
    $('ahead-crypto-show').hidden = open || !coins.length;
    $('ahead-crypto-label').hidden = !data.anonymous || crypto;
  }
  // A payment that charges at once, the line above it agreed to by pressing: Polar's page, or
  // closedhand.com's own crypto payment page.
  async function pay(path, body, button) {
    button.disabled = true; say('Opening…');
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, agreed: true }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.url) throw new Error(result.error || 'Could not reach the payment service just now. Please try again.');
      location.assign(result.url);
    } catch (e) { say(e.message, true); button.disabled = false; }
  }
  $('ahead-crypto-show').addEventListener('click', () => { $('ahead-crypto').hidden = false; $('ahead-crypto-label').hidden = false; $('ahead-crypto-show').hidden = true; });
  // Each button asks closedhand.com for Polar's page and goes there.
  async function goTo(path, button, body = {}) {
    button.disabled = true; say('Opening…');
    try {
      const response = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.url) throw new Error(result.error || 'Could not reach the payment service just now. Please try again.');
      location.assign(result.url);
    } catch (e) { say(e.message, true); button.disabled = false; }
  }
  // Subscribing with free days first charges nothing now; else the box comes
  // first. Free days first: the monthly subscription for someone who never
  // had them, or any length during them.
  const free = p => !!p?.free_month || !!p?.free_until;
  $('plus-get').addEventListener('click', () => free(data.plus) ? goTo('/api/plus/checkout', $('plus-get')) : pay('/api/plus/checkout', { months: 1 }, $('plus-get')));
  $('plus-extend').addEventListener('click', () => data.plus?.ahead_until ? pay('/api/ahead/checkout', { extend: true }, $('plus-extend')) : pay('/api/plus/extend', {}, $('plus-extend')));
  $('plus-manage').addEventListener('click', () => goTo('/api/plus/manage', $('plus-manage')));
  // Back from Polar's checkout.
  const back = new URLSearchParams(location.search).get('plus');
  const welcome = back === 'welcome' ? 'Your Closedhand subscription has started. ' + (data?.model || 'Closedhand Abliterated') + ' takes over within the hour.'
    : back === 'extended' ? 'Done: you can carry on to the end of the month.'
    : back === 'ahead' ? 'Thank you. Your account is paid ahead once the payment is confirmed, usually within the hour.'
    : back === 'carrying' ? 'Thank you. You can carry on to the end of the month once the payment is confirmed, usually within the hour.' : '';
  $('delete').addEventListener('click', () => {
    const text = $('confirm-text');
    text.textContent = '';
    if (data.address) {
      const name = document.createElement('strong');
      name.className = 'nowrap'; name.textContent = data.address;
      text.append('This deletes your Closedhand account. ', name, ' stops working and closedhand.com forgets your ' + (data.anonymous ? 'account number' : 'sign-in') + '. Nobody can take the name for six months, and nothing links it to you. Everything Closedhand keeps is on your computer, and stays there.');
    } else text.textContent = 'This deletes your Closedhand account, and closedhand.com forgets your ' + (data.anonymous ? 'account number' : 'sign-in') + '.';
    $('delete-word').value = ''; $('delete-go').disabled = true;
    $('delete').hidden = true; $('confirm').hidden = false; $('delete-word').focus();
  });
  $('delete-word').addEventListener('input', () => { $('delete-go').disabled = $('delete-word').value.trim().toUpperCase() !== 'DELETE'; });
  $('delete-word').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !$('delete-go').disabled) $('delete-go').click(); });
  $('delete-cancel').addEventListener('click', () => { $('confirm').hidden = true; $('delete').hidden = false; $('delete').focus(); });
  $('delete-go').addEventListener('click', async () => {
    $('delete-go').disabled = true; say('Deleting…');
    try {
      const response = await fetch('/api/account/delete', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: $('delete-why').value }) });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || 'Could not delete your account. Please try again.');
      show('deleted'); say('');
    } catch (e) { say(e.message, true); $('delete-go').disabled = false; }
  });
  // Signing out also forgets the address this browser keeps, so the homepage
  // shows what everyone sees. The account keeps its personal URL.
  document.querySelector('form[action^="/logout"]').addEventListener('submit', () => {
    try { localStorage.removeItem('closedhand-personal-url'); localStorage.removeItem('ch-chat'); indexedDB.deleteDatabase('ch-chat'); } catch (e) { /* nothing kept */ }
  });
  load();
})();
