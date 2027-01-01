// Starting the free trial (/start), on a phone or a computer, which is how
// anyone signs up here: signing in, then straight on to the payment page for
// the card, and back to the chat (/chat). The sign-in makes the account, a personal URL is held for it, and once the card is in the download goes to its email, to open
// on a computer (lib/addresses.js /api/phone-signup). Setup there goes
// through every step as always: claiming with the same sign-in is what brings
// the personal URL, and setup's own ending is where they first talk to
// Closedhand. The chat's way to the computer comes back with ?computer=1, and
// this page says when
// the URL works, with a way to open it.
(function () {
  const $ = id => document.getElementById(id);
  const say = (text, warn) => { $('status').textContent = text || ''; $('status').classList.toggle('warn', !!warn); };
  const show = screen => { for (const id of ['outside', 'signup', 'held']) $(id).hidden = id !== screen; };
  const query = new URLSearchParams(location.search), choosing = query.get('choose') === '1';
  const handheld = document.documentElement.classList.contains('handheld');
  // Opened from the email the sign-up sends (lib/signup-email.js).
  const sent = query.get('sent') === '1';
  const computer = query.get('computer') === '1';
  const providerName = p => (p === 'microsoft' ? 'Microsoft' : 'Google');
  const HERE = location.origin + '/start';

  // Another app's own browser: an iPhone's says no Safari, an Android's says
  // wv. Google refuses to sign anyone in there, so the page opens in their
  // own browser first; a link that does nothing leaves copying it.
  const ua = navigator.userAgent;
  const inside = /iPhone|iPad|iPod/.test(ua) ? !/Safari\//.test(ua) : /Android/.test(ua) && /; wv\)/.test(ua);
  function outside() {
    const iphone = !/Android/.test(ua);
    if (iphone) {
      $('outside-title').textContent = 'Open in Safari';
      $('outside-open').textContent = 'Open in Safari';
      $('outside-open').href = 'x-safari-' + HERE;
    } else $('outside-open').href = 'intent://' + location.host + '/start#Intent;scheme=https;end';
    $('outside-copy').addEventListener('click', async function () {
      try { await navigator.clipboard.writeText(HERE); this.textContent = 'Link copied'; }
      catch (_) { say('Open closedhand.com/start in ' + (iphone ? 'Safari' : 'your browser') + '.'); }
    });
    show('outside'); say('');
  }

  // The Terms are agreed to before anything is made. Agreed on the way to
  // signing in, it is kept in this tab, so coming back goes straight on.
  const AGREED = 'closedhand-start-agreed';
  const agreed = { get: () => { try { return sessionStorage.getItem(AGREED) === '1'; } catch (_) { return false; } },
    set: on => { try { on ? sessionStorage.setItem(AGREED, '1') : sessionStorage.removeItem(AGREED); } catch (_) {} } };
  const ticked = () => { if ($('terms-box').checked) return true; window.needsField($('terms'), 'Tick to agree to the Terms first.', $('terms-box')); return false; };
  for (const id of ['login-google', 'login-microsoft']) $(id).addEventListener('click', e => { if (!ticked()) return e.preventDefault(); agreed.set(true); });

  // The time zone says when their morning is, for the reminder, and the language
  // is the one both emails come in.
  let zone; try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch (_) {}
  async function post(body) {
    const r = await fetch('/api/phone-signup', { method: 'POST', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...body, zone, lang: navigator.language }), signal: AbortSignal.timeout(20000) });
    const data = await r.json();
    if (!r.ok) throw Object.assign(new Error(data.error || 'Something went wrong. Please try again.'), { status: r.status });
    return data;
  }

  // On to the payment page; the chat has the same button where that can't be.
  function pay() {
    say('Opening the payment page…');
    return fetch('/api/plus/chat', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
      .then(r => r.json()).then(d => location.replace(d.url || '/chat'), () => location.replace('/chat'));
  }

  let who = null, timer = null;
  function held(address, emailed) {
    show('held');
    $('title').textContent = 'You’re signed up';
    $('lede').textContent = handheld ? 'The rest happens on your computer.' : 'Now set Closedhand up on this computer.';
    $('held-address').textContent = address;
    const account = 'the same ' + providerName(who.provider) + ' account', email = who.email;
    if (!handheld) {
      $('held-title').textContent = 'Download Closedhand';
      $('held-how').textContent = 'Remember to sign in with ' + account + ' during setup.';
    } else if (!emailed || !email) {
      $('held-title').textContent = 'Go to closedhand.com on your computer';
      $('held-how').textContent = 'Download Closedhand there. Remember to sign in with ' + account + ' during setup.';
      $('again').textContent = 'Email download link';
      $('again').hidden = !email;
    } else {
      $('held-title').textContent = 'Open our email on your computer';
      $('held-how').textContent = 'We sent the download to ' + email + '. Remember to sign in with ' + account + ' during setup.';
    }
    $('held-who').textContent = 'Signed in with ' + (email || providerName(who.provider));
    say('');
    clearTimeout(timer); timer = setTimeout(waiting, 10000);
  }
  // The email opened on the phone it was sent from: its download is for a
  // computer, so this gives the ways to get there, whoever is signed in here.
  function wrongDevice(data) {
    show('held');
    $('title').textContent = 'Open on your computer';
    $('lede').textContent = 'Closedhand runs on a Mac, Windows or Linux computer, and you talk to it from your phone.';
    $('held-address').textContent = data.held || '';
    $('held-address').hidden = $('held-address-note').hidden = !data.held;
    $('held-title').textContent = 'Open the same email there';
    $('held-how').textContent = 'Or send yourself the link and open that instead. Remember to sign in with the same address we sent the email to.';
    $('again').hidden = $('held-signed-in').hidden = $('send').hidden = true;
    $('send-first').hidden = false;
    $('chat-here').hidden = !data.held;
    say('');
    if (data.held) { clearTimeout(timer); timer = setTimeout(waiting, 10000); }
  }
  // Back from paying, through the sign-up email's Subscribe button, whoever is
  // signed in here: what is left is setting Closedhand up.
  function subscribed(data) {
    show('held');
    $('title').textContent = 'You’re subscribed';
    $('lede').textContent = 'Your free trial starts once Closedhand is set up, and nothing is charged until it ends.';
    $('held-address').textContent = data.held || '';
    $('held-address').hidden = $('held-address-note').hidden = !data.held;
    $('held-title').textContent = handheld ? 'Now set Closedhand up on your computer' : 'Now set Closedhand up on this computer';
    $('held-how').textContent = (handheld ? 'Open our email there for the download, or send yourself the link. ' : '') + 'Remember to sign in during setup with the same account you signed up with.';
    $('again').hidden = $('held-signed-in').hidden = $('send').hidden = true;
    $('send-first').hidden = !handheld;
    say('');
    if (data.held) { clearTimeout(timer); timer = setTimeout(waiting, 10000); }
  }
  // Back from starting the free trial through our email, in a browser that isn't
  // signed in: it has started, the chat is one sign-in away, and on a Mac or PC
  // the download starts by itself, as the email said.
  function started() {
    const windows = /Windows NT/.test(navigator.userAgent), app = !handheld && (windows || /Macintosh/.test(navigator.userAgent));
    show('held');
    $('title').textContent = 'Your free trial has started';
    $('lede').textContent = app ? 'Closedhand is downloading. You can chat here while it does.'
      : 'You can chat here now. Once downloaded, Closedhand remembers, works across your email, files and apps and gets things done.';
    $('held-title').textContent = handheld ? 'Set up Closedhand on your computer' : app ? 'Closedhand is downloading' : 'Set up Closedhand on this computer';
    $('held-how').textContent = (handheld ? 'Open our email there for the download, or send yourself the link. ' : '') + 'Remember to sign in during setup with the same account you signed up with.';
    $('held-address').hidden = $('held-address-note').hidden = $('again').hidden = $('held-signed-in').hidden = true;
    $('send').hidden = !handheld;
    $('open').hidden = false; $('open').href = '/chat'; $('open').textContent = 'Start chatting';
    $('get').className = 'btn computer-only';
    $('get').textContent = app ? 'Download again' : 'Get Closedhand';
    if (app) { $('get').href = windows ? '/download/windows' : '/download/mac'; setTimeout(() => $('get').click(), 1200); }
    say('');
  }
  // The same from the welcome email, with Closedhand set up already.
  function subscribedReady() {
    show('held');
    $('title').textContent = 'You’re subscribed';
    $('lede').textContent = 'Your subscription carries on from your free trial, and nothing is charged until it ends.';
    $('held-title').textContent = 'Closedhand is ready';
    $('held-how').textContent = 'There is nothing else to do.';
    $('held-address').hidden = $('held-address-note').hidden = $('get').hidden = $('again').hidden = $('send').hidden = $('send-first').hidden = $('held-signed-in').hidden = true;
    $('open').hidden = false;
    say('');
  }
  // The URL works as soon as setup claims it, with steps still to do on the
  // computer, so this offers Closedhand and never opens it by itself.
  function ready() {
    $('title').textContent = 'Your personal URL works';
    $('lede').textContent = 'Closedhand is connected on your computer.';
    $('held-title').textContent = 'Finish setup on your computer first';
    $('held-how').textContent = 'Closedhand says hello there once setup is done. After that, open Closedhand here too.';
    $('again').hidden = $('get').hidden = $('send').hidden = $('send-first').hidden = $('chat-here').hidden = true;
    $('open').hidden = false;
    say('');
  }
  async function waiting() {
    try {
      if (!document.hidden) {
        const data = await (await fetch('/api/account', { cache: 'no-store' })).json();
        if (data.url) return ready();
      }
    } catch (_) {}
    timer = setTimeout(waiting, 10000);
  }
  document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('held').hidden && $('open').hidden) { clearTimeout(timer); waiting(); } });

  async function claim(button) {
    if (button) button.disabled = true;
    say('Claiming your personal URL…');
    try {
      const data = await post({ acceptedTerms: true });
      agreed.set(false);
      if (data.setUp) return location.replace('/open');
      return pay();
    } catch (e) { if (e.status === 401) who = null; form(); say(e.message, true); }
    finally { if (button) button.disabled = false; }
  }
  $('claim').addEventListener('click', function () { if (ticked()) claim(this); });
  $('again').addEventListener('click', async function () {
    this.disabled = true; say('Sending…');
    try {
      const data = await post({ again: true });
      if (data.setUp) return location.replace('/open');
      if (data.emailed) { held(data.address, true); $('again').textContent = 'Resend email'; }
      say(data.emailed ? 'Sent to ' + data.email + '. If you can’t see it, check your spam folder.' : 'That email couldn’t be sent just now. If one arrived earlier, check your spam folder, or send yourself the link.', !data.emailed);
    } catch (e) { say(e.message, true); }
    this.disabled = false;
  });

  function form() {
    show('signup');
    const signedIn = !!who;
    $('signed-in').hidden = $('claim').hidden = !signedIn;
    $('providers').hidden = $('keeps').hidden = signedIn;
    if (signedIn) $('who').textContent = 'Signed in with ' + (who.email || providerName(who.provider));
    // Come from Sign in, which found no account: said here, and whoever has
    // Closedhand already goes back there to use the account it was set up with.
    const newcomer = signedIn && !!who.newcomer;
    $('lede').replaceChildren(...[signedIn ? 'Next, add a card.' : 'Sign in, then add a card.', ' ', 'No charge if you cancel within 7 days.'].map(t => t === ' ' ? t : Object.assign(document.createElement('span'), { textContent: t })));
    $('no-account').hidden = !newcomer;
    if (newcomer) $('no-account').textContent = 'No Closedhand account uses this ' + providerName(who.provider) + ' sign-in yet, so sign up here.';
    $('other-account').href = newcomer ? '/open?choose=1' : '/start?choose=1';
  }

  (async () => {
    if (sent && !handheld) return location.replace('/#ways');
    let data;
    try {
      const r = await fetch('/api/account', { cache: 'no-store' });
      if (!r.ok) throw new Error();
      data = await r.json();
    } catch (_) { return say('Couldn’t check just now. Please try again.', true); }
    if (query.get('subscribed') === 'ready') return subscribedReady();
    if (query.get('subscribed') === 'trial') return started();
    if (query.get('subscribed') === '1' && !data.address) return subscribed(data);
    // Signed in under Sign in a moment ago, with no account found: only the
    // Terms are left, and the account is made by claiming.
    const newcomer = !data.signedIn && !choosing ? data.newcomer : null;
    const signedIn = !!newcomer || (data.signedIn && data.provider !== 'anonymous' && !choosing);
    if (data.signedIn && data.address && !choosing) return location.replace('/open');
    if (sent && !choosing) return wrongDevice(data);
    if (signedIn) who = newcomer ? { ...newcomer, newcomer: true } : { provider: data.provider, email: data.email };
    if (signedIn && data.held) return computer ? held(data.held, data.heldEmailed) : pay();
    if (!signedIn && inside) return outside();
    if (!data.available) return say('Signing up isn’t working right now. Please try again later.', true);
    if (signedIn && agreed.get()) return claim();
    form();
    say(query.has('sign_in_error') ? 'Sign-in didn’t finish. Please try again.' : '', query.has('sign_in_error'));
  })();
})();
