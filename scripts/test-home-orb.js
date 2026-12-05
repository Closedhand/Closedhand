// closedhand.com on phones: the smoke ring behind the question box, or on its
// own holding the fist, as the ring inside Closedhand does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const home = read('closedhand-com/views/home.html');

test('the film is the smoke alone, and nothing still points at the fist film', () => {
  for (const f of ['smoke.webm', 'smoke.mov', 'smoke-poster.png']) {
    assert.ok(fs.existsSync(path.join(root, 'closedhand-com/public/orb', f)), f);
    assert.ok(home.includes('/orb/' + f), 'the page plays ' + f);
  }
  assert.doesNotMatch(home, /ring-glass/);
  assert.doesNotMatch(read('scripts/brand.py'), /ring-glass|ring-video\/fist\.svg/, 'the film is not part of a mark any more');
  assert.doesNotMatch(read('closedhand-com/tools/ring-video/film.html'), /fist/i);
});

// 2026-12-01: on a phone the ring held questions turning out of noise
// and icons flying in, with the question box under it: too much at once, and
// the icons looked cheap. And the only sign-in was at the foot of the steps.
test('on a phone the ring sits behind the question box, empty, and only brightens while a question is on its way', () => {
  assert.match(home, /<a class="orb-ring handheld-only" id="orbRing" aria-hidden="true">\s*<span class="orb-stage">\s*<span class="orb-glow"><\/span>/);
  for (const gone of ['QUESTIONS', 'orb-icon', 'orbDrift', 'orbLine', 'orb-core', 'orbOpen']) assert.ok(!home.includes(gone), gone);
  // The ring answers the box, never on a loop: lit while the box is in use,
  // steady while typing (a flicker per letter read as the page flashing),
  // brighter while a question is on its way.
  assert.match(home, /html\[data-ask-focus\] \.orb-ring \.orb-glow, html\[data-ask\] \.orb-ring \.orb-glow \{ opacity: 1; scale: 1; \}/);
  assert.match(home, /input\.addEventListener\('focus', function \(\) \{ root\.setAttribute\('data-ask-focus', ''\); \}\);/);
  assert.ok(!home.includes('ask-typed'), 'no flicker per letter typed');
  assert.match(home, /html\[data-ask-focus\] #blobCanvas \{ filter: brightness\(1\.12\); \}/, "a computer's smoke too");
  assert.doesNotMatch(home, /\.orb-glow \{[^}]*animation: [a-z-]+ [\d.]+s[^}]*infinite/, 'no glow on a loop');
  // It never makes words harder to read: faded above and below the box, and a
  // halo of the page's colour round the heading and the line under it.
  assert.match(home, /mask-image: linear-gradient\(to bottom, transparent 16%, #000 42%, #000 62%, transparent 90%\); \}/);
  assert.match(home, /html\.handheld \.hero-heading, html\.handheld \.hero-heading-sub \{ position: relative; z-index: 1; text-shadow: 0 0 \.75rem rgba\(var\(--bg-rgb\),0\.95\)/);
  assert.match(home, /function place\(\) \{\n\s+var behind = !!\(form && form\.offsetParent\);\n\s+ring\.classList\.toggle\('behind', behind\);/, 'centred on the box while there is one');
  assert.match(home, /new ResizeObserver\(place\)\.observe\(document\.getElementById\('ask'\) \|\| form\);/, 'and again as the box moves');
  assert.match(home, /\.orb-ring\.behind \{ position: absolute; left: 50%; top: var\(--ring-top, 0\); translate: -50% -50%;/);
  assert.match(home, /html\[data-ask="sending"\] \.orb-ring\.behind \.orb-stage \{ opacity: \.62; \}/);
  assert.match(home, /html\[data-ask="sending"\] #blobCanvas \{ filter: brightness\(1\.3\); \}/, "a computer's smoke too");
  const ask = read('closedhand-com/public/ask.js');
  assert.match(ask, /state\.busy = true;\n[\s\S]{0,200}document\.documentElement\.dataset\.ask = 'sending';/);
  assert.match(ask, /if \(!out\) \{\n\s+document\.documentElement\.dataset\.ask = 'answering';/);
  assert.match(ask, /state\.busy = false; delete document\.documentElement\.dataset\.ask;/);
});

test('only phones and tablets get the ring, and the header is the way in on every device', () => {
  assert.match(home, /if \(!smoke \|\| !ring \|\| !document\.documentElement\.classList\.contains\('handheld'\)\) return;/);
  assert.match(home, /try \{ opens\(localStorage\.getItem\('closedhand-personal-url'\)\); \}/, 'a typed address counts too');
  assert.match(home, /<p class="orb-said handheld-only">Closedhand will do what other assistants refuse to, and answer what they won’t\. Nobody but you can read what you ask or what comes back\.<\/p>/);
  assert.match(home, /html\.handheld \.computer-only \{ display: none !important; \}/);
  assert.doesNotMatch(home, /html\.handheld \.header-right a\.nav-cta \{ display: none/, 'a phone shows Sign in or Open dashboard in the header');
  assert.match(home, /function paused\(\) \{ return !onScreen \|\| document\.hidden; \}|function sync\(\) \{\n\s+if \(still \|\| !onScreen \|\| document\.hidden\) smoke\.pause\(\);/);
});

test('a phone sees the two steps in order and nothing that looks like a download', () => {
  assert.match(home, /<p class="first-steps-lead"><strong>Download Closedhand on a computer<\/strong>Your assistant runs on a computer, so it can't be downloaded on a phone\.<\/p>/, "a phone is told plainly it can't download it");
  assert.match(home, /<li><span class="first-step-n" aria-hidden="true">1<\/span><span><strong>On your computer<\/strong>Go to <span class="first-step-site">closedhand\.com<\/span> to download and set it up<\/span><\/li>/);
  assert.match(home, /<li><span class="first-step-n" aria-hidden="true">2<\/span><span><strong>On this phone<\/strong>Once setup is complete, talk to Closedhand in the chat apps you already use\.<\/span><\/li>/);
  assert.match(home, /\.first-steps-lead \{ margin: 0 0 \.25rem; text-align: center;/, "the lead sits in the middle of the screen");
  assert.doesNotMatch(home, /first-steps-have/, 'the header signs in, not the foot of the steps');
  assert.doesNotMatch(home, /data-get=|get-sheet|Send link/, 'no Mac app or Docker buttons on a phone, no send sheet');
  assert.doesNotMatch(home.replace(/<!--[\s\S]*?-->/g, ''), /\bInstall Closedhand\b/, 'set up, never install');
});

test('once this device knows its Closedhand the question box goes everywhere, and a computer keeps the downloads', async () => {
  const script = home.match(/<script>\n(\/\/ A device that has opened its Closedhand before[\s\S]*?)<\/script>/)[1];
  async function page({ handheld, kept = null, account = null }) {
    const el = {};
    for (const id of ['ask', 'firstSteps', 'ways', 'orbRing', 'orbAddress']) {
      el[id] = { id, hidden: id === 'orbAddress', style: { setProperty(k, v) { this[k] = v; } }, setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { this['removed-' + k] = true; } };
    }
    let placed = 0;
    vm.runInNewContext(script, {
      window: { orbPlace: () => placed++ },
      document: { documentElement: { classList: { contains: (c) => c === 'handheld' && handheld } }, getElementById: (id) => el[id] || null },
      localStorage: { getItem: () => kept },
      fetch: async () => ({ ok: true, json: async () => account || { signedIn: false } }),
    });
    await new Promise((r) => setTimeout(r, 0));
    return el;
  }
  const url = 'https://amber-fox-42.closedhand.ai';
  const newcomer = await page({ handheld: false });
  assert.equal(newcomer.ask.style.display, undefined, 'a newcomer on a computer can try the LLM');
  for (const how of [{ kept: url }, { account: { signedIn: true, url } }]) {
    const computer = await page({ handheld: false, ...how });
    assert.equal(computer.ask.style.display, 'none', 'a computer that knows its Closedhand: no question box');
    assert.equal(computer.ways.style.display, undefined, 'the downloads stay');
    assert.equal(computer.orbRing.href, undefined, 'nothing of the phone ring on a computer');
    const phone = await page({ handheld: true, ...how });
    assert.equal(phone.ask.style.display, 'none');
    assert.equal(phone.firstSteps.style.display, 'none');
    assert.equal(phone.orbRing.href, url + '/', 'the ring opens its web chat (the header opens the dashboard)');
    assert.equal(phone.orbRing['removed-aria-hidden'], true, 'and is read out as a link');
    assert.equal(phone.orbAddress.textContent, 'amber-fox-42.closedhand.ai');
    assert.equal(phone.orbAddress.hidden, false);
  }
  const signedInNoUrl = await page({ handheld: false, account: { signedIn: true, url: null } });
  assert.equal(signedInNoUrl.ask.style.display, undefined, 'signed in but never set up: still a newcomer');
});

test("every page's header says Sign in, or Open dashboard and Sign out, and Sign out forgets the address", async () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const views = fs.readdirSync(path.join(__dirname, '..', 'closedhand-com/views')).filter((v) => v.endsWith('.html') && v !== 'insights.html');
  for (const v of views) {
    const html = read('closedhand-com/views/' + v);
    assert.doesNotMatch(html, />My Closedhand</, v + ': one name for signing in');
    if (/class="nav-cta"/.test(html)) {
      assert.match(html, /href="\/open" class="nav-cta" data-account>Sign in<\/a>/, v);
      assert.match(html, /<script src="\/account-nav\.js" defer><\/script>/, v);
    }
  }
  const script = read('closedhand-com/public/account-nav.js');
  async function header({ kept = null, account = null }) {
    const store = new Map(kept ? [['closedhand-personal-url', kept]] : []);
    const made = [], appended = [];
    const link = { href: '/open', textContent: 'Sign in', hidden: false, attrs: { 'aria-current': 'page' }, removeAttribute(k) { delete this.attrs[k]; },
      after(n) { made.push(n); }, parentNode: { append(n) { appended.push(n); } } };
    const node = (tag) => ({ tag, children: [], listeners: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, addEventListener(t, fn) { this.listeners[t] = fn; } });
    const all = () => [...made, ...appended];
    vm.runInNewContext(script, {
      document: { querySelector: () => link, getElementById: (id) => all().find((n) => n.id === id) || null, createElement: node, addEventListener() {} },
      location: { pathname: '/insights' },
      localStorage: { getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k) },
      fetch: async () => ({ ok: true, json: async () => account || { signedIn: false } }),
    });
    await new Promise((r) => setTimeout(r, 0));
    const menu = appended[0];
    const list = menu && menu.children[1];
    const find = (tag) => list && list.children.find((c) => c.tag === tag);
    return { link, signIn: made[0], menu, who: find('p'), mine: find('a'), out: find('form'), store };
  }
  const out = await header({});
  assert.equal(out.link.textContent, 'Sign in');
  assert.equal(out.menu, undefined, 'signed out: no account menu');
  assert.equal(out.signIn, undefined);
  const signedIn = await header({ account: { signedIn: true, email: 'mira@example.com', url: 'https://amber-fox-42.closedhand.ai' } });
  assert.equal(signedIn.link.textContent, 'Open dashboard');
  assert.equal(signedIn.link.href, 'https://amber-fox-42.closedhand.ai/dashboard');
  assert.equal(signedIn.menu.tag, 'details', 'the account menu, last in the header');
  assert.equal(signedIn.who.textContent, 'mira@example.com', 'it says who is signed in');
  assert.equal(signedIn.mine.href, '/account');
  assert.equal(signedIn.mine.textContent, 'My Account');
  assert.equal(signedIn.out.action, '/logout');
  assert.equal(signedIn.out.children[0].textContent, 'Sign out');
  assert.equal(signedIn.signIn, undefined);
  const number = await header({ account: { signedIn: true, email: null, url: 'https://amber-fox-42.closedhand.ai' } });
  assert.equal(number.who, undefined, 'an account number has no email to show');
  const kept = await header({ kept: 'https://amber-fox-42.closedhand.ai' });
  assert.equal(kept.link.textContent, 'Open dashboard', 'an address this browser keeps opens too');
  assert.equal(kept.menu, undefined, 'nobody signed in: no Sign out');
  assert.equal(kept.signIn.textContent, 'Sign in');
  assert.equal(kept.signIn.href, '/account?then=%2Finsights', 'and signing in comes back to this page');
  const account = read('closedhand-com/public/account.js');
  assert.match(account, /a\.href = a\.getAttribute\('href'\)\.replace\('return_to=%2Faccount', 'return_to=' \+ encodeURIComponent\(path\)\)/, 'the account page passes it on to the sign-in');
  const keptSignedIn = await header({ kept: 'https://amber-fox-42.closedhand.ai', account: { signedIn: true, email: 'mira@example.com', url: 'https://amber-fox-42.closedhand.ai' } });
  keptSignedIn.out.listeners.submit();
  assert.equal(keptSignedIn.store.has('closedhand-personal-url'), false, 'Sign out forgets it');
  const unset = await header({ account: { signedIn: true, email: 'mira@example.com', url: null } });
  assert.equal(unset.link.hidden, true, 'signed in with no address: only the account menu');
  assert.equal(unset.out.children[0].textContent, 'Sign out');
  assert.match(read('closedhand-com/public/account.js'), /querySelector\('form\[action\^="\/logout"\]'\)\.addEventListener\('submit'/, "the Account page's Sign out forgets it too");
});

test("signing in to find a Closedhand never makes an account: the other provider's sign-in says so", async () => {
  const read = (f) => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const { findOwner, ownerFor } = require('../closedhand-com/lib/owners');
  const rows = [{ id: 'o1', provider: 'google', subject: 'g-123' }];
  const db = { async query(sql, params) {
    if (/^UPDATE owners SET email = \$3/.test(sql)) { const r = rows.find((x) => x.provider === params[0] && x.subject === params[1]); return { rows: r ? [{ id: r.id }] : [] }; }
    if (/^UPDATE owners SET subject/.test(sql)) return { rows: [] };
    if (/^UPDATE owner_sign_ins/.test(sql)) return { rows: [] };
    if (/^INSERT INTO owners/.test(sql)) { const r = { id: 'o' + (rows.length + 1), provider: params[0], subject: params[1] }; rows.push(r); return { rows: [{ id: r.id }] }; }
    throw new Error('unexpected ' + sql);
  } };
  assert.equal(await findOwner(db, { provider: 'google', subject: 'g-123', email: 'mira@example.com' }), 'o1');
  assert.equal(await findOwner(db, { provider: 'microsoft', subject: 't:o', email: 'mira@example.com' }), null, 'the same email under Microsoft is not this account');
  assert.equal(rows.length, 1, 'and nothing was made for it');
  assert.equal(await ownerFor(db, { provider: 'microsoft', subject: 't:o', email: 'mira@example.com' }), 'o2', 'claiming still makes one');
  const signin = read('closedhand-com/lib/signin.js');
  assert.match(signin, /const claiming = \/\^\\\/phone-access\\\/pair\(\?=\[\?#\]\|\$\)\/\.test\(back\);\n\s*const owner = claiming \? await ownerFor\(db, identity\) : await findOwner\(db, identity\);/, 'only claiming a personal URL makes an account');
  assert.match(signin, /if \(!owner\) return res\.redirect\(navigation\.noAccount\(says \? back : '\/account', key\)\);/);
  const nav = require('../closedhand-com/public/entry-navigation');
  assert.equal(nav.noAccount('/open?next=%2Fdashboard', 'microsoft'), '/open?next=%2Fdashboard&none=microsoft');
  assert.equal(nav.noAccount('/account', 'google'), '/account?none=google');
  for (const f of ['closedhand-com/public/open.js', 'closedhand-com/public/account.js']) {
    assert.match(read(f), /'No Closedhand account uses this ' \+ providerName\(none\) \+ ' sign-in\. If you set up with ' \+ other \+ ', sign in with ' \+ other \+ ' instead\.'/, f);
  }
  const open = read('closedhand-com/views/open.html');
  assert.match(open, /<p>Sign in with the account you set Closedhand up with\.<\/p>/);
  assert.match(open, /<button class="have-it" id="type-it" type="button" hidden>Type your personal URL instead<\/button>/, 'typing is offered only when signing in cannot help');
  assert.match(read('closedhand-com/public/open.js'), /if \(failedSignIn \|\| !data\.available\) offerTyping\(\);/);
  assert.match(read('closedhand-com/public/open.js'), /\$\('title'\)\.textContent = screen === 'find' \? 'Sign in' : 'Open your Closedhand';/);
  assert.match(read('closedhand-com/public/site.css'), /\.have-it \{ display: block; margin: \.25rem auto 0;/, 'centred');
});

test("the light theme's ring is toned once, in its own film, never darkened again on the page", () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'closedhand-com/views/home.html'), 'utf8');
  assert.doesNotMatch(home, /\.orb-film \{ filter:/, "a filter here made the light ring heavy and dark");
  assert.match(home, /var of = function \(kind\) \{ return smoke\.dataset\[kind \+ \(light \? 'Light' : ''\)\]; \};/, "the light film is its own");
  assert.match(home, /data-poster-light="\/orb\/smoke-light-poster\.png"/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'closedhand-com/tools/ring-video/film.html'), 'utf8'), /The light tone: CSS brightness\(0\.45\) contrast\(1\.8\) saturate\(1\.3\)/, "toned when it was made");
});

// closedhand.com/account, run as a browser runs it: the account's home is My
// Account in the person's dashboard, so it opens there whenever their
// Closedhand answers, and shows what closedhand.com holds only when it can't.
async function accountPage({ account, answers, search = '' }) {
  const elements = {}, asked = [];
  const el = (id) => elements[id] ||= { id, hidden: false, textContent: '', style: {}, classList: { toggle() {} }, addEventListener() {}, setAttribute() {}, append() {}, querySelectorAll: () => [] };
  let opened = null;
  const box = {
    URLSearchParams, AbortSignal, Date, Math, JSON,
    document: { getElementById: el, querySelectorAll: () => [], querySelector: () => ({ addEventListener() {} }), createElement: () => ({}) },
    location: { search, replace: (u) => { opened = u; } },
    localStorage: { removeItem() {} },
    fetch: async (u, opts = {}) => {
      if (u === '/api/account') return { ok: true, json: async () => account };
      asked.push([u, opts.credentials]);
      return answers ? { ok: true, json: async () => ({ pick: 'light', at: 1 }) } : { ok: false, json: async () => ({}) };
    },
  };
  vm.runInNewContext(read('closedhand-com/public/account.js'), box);
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
  return { opened, asked, el };
}

test("closedhand.com/account opens My Account in the person's dashboard when their Closedhand answers", async () => {
  const account = { signedIn: true, provider: 'google', email: 'a@example.com', url: 'https://amber-fox-42.closedhand.ai', address: 'amber-fox-42.closedhand.ai', signIns: [] };
  const there = await accountPage({ account, answers: true });
  assert.deepEqual(there.asked, [['https://amber-fox-42.closedhand.ai/api/theme-pick', 'omit']], 'asked without a cookie');
  assert.equal(there.opened, 'https://amber-fox-42.closedhand.ai/dashboard#account');
  assert.equal((await accountPage({ account, answers: true, search: '?plus=welcome' })).opened, 'https://amber-fox-42.closedhand.ai/dashboard#account/welcome', 'back from Polar, said there');
  const off = await accountPage({ account, answers: false });
  assert.equal(off.opened, null, 'its computer off: what closedhand.com holds, here');
  assert.equal(off.el('details').hidden, false);
  const stranger = await accountPage({ account: { ...account, url: 'https://evil.example.com' }, answers: true });
  assert.deepEqual([stranger.opened, stranger.asked], [null, []], 'only a personal URL is ever opened');
});

// On a weak connection the HEVC film's download failed and Safari fell through
// to the WebM, which it plays without transparency: a black square round the
// ring. Or the ring never came, waiting behind the 3D library.
test('a slow connection shows the still ring, then the film, never the film on black', () => {
  const home = fs.readFileSync(path.join(__dirname, '..', 'closedhand-com/views/home.html'), 'utf8');
  const chat = fs.readFileSync(path.join(__dirname, '..', 'webapp/views/index.html'), 'utf8');
  for (const page of [home, chat]) {
    assert.match(page, /var hevc = smoke\.canPlayType\('video\/quicktime; codecs="hvc1"'\) !== ''/);
    assert.match(page, /var src = wanted = of\(hevc \? 'mov' : 'webm'\), poster = new Image\(\);/, 'one film, the one the browser shows clear');
    assert.doesNotMatch(page, /createElement\('source'\)/, 'no second film to fall through to');
    assert.match(page, /poster\.onload = poster\.onerror = function \(\) \{\n\s+if \(wanted !== src\) return;\n\s+smoke\.preload = 'auto';/, 'the still ring first, then the film');
    // The still ring is drawn from the first frame, not once the film has its
    // picture: a phone showed nothing for seconds. The film takes its place
    // once it moves, never on top of it.
    assert.doesNotMatch(page, /smoke\.poster = /);
    assert.match(page, /smoke\.addEventListener\('playing', function \(\) \{ tries = 0; smoke\.parentNode\.classList\.add\('moving'\); \}\);/);
    assert.match(page, /smoke\.parentNode\.classList\.remove\('moving'\);/, 'a change of theme shows the still ring until the new film moves');
    assert.match(page, /if \(tries < 6\) again = setTimeout\(reload, 2000 \* Math\.pow\(2, tries\+\+\)\);/, 'a film that fails is asked for again');
    assert.match(page, /window\.addEventListener\('online', function \(\) \{ if \(smoke\.error\) \{ tries = 0; reload\(\); \} \}\);/);
  }
  assert.ok(home.indexOf("getElementById('orbSmoke')") < home.indexOf('three.min.js'), 'the ring does not wait for the 3D library');
  assert.match(home, /\.orb-film \{ position: absolute; inset: 0; background: center \/ contain no-repeat url\(\/orb\/smoke-poster\.png\); \}/);
  // One or the other in both themes: the light theme's poster rule is the more specific,
  // so the film's rule names it too (the still ring once stayed behind the film, three times the size).
  assert.match(home, /\.orb-film \.orb-smoke \{ opacity: 0; \}\n[\s\S]{0,260}?\.orb-film\.moving, html\[data-theme="light"\] \.orb-film\.moving \{ background: none; \}\n\s+\.orb-film\.moving \.orb-smoke \{ opacity: 1; \}/);
  assert.ok(home.indexOf("ringStill.rel = 'preload'") < home.indexOf('<title>'), 'on a phone its picture is asked for in the head');
  assert.match(chat, /\.talk-btn:not\(\.moving\) \{ background: center \/ contain no-repeat url\(\/orb\/smoke-poster\.png\); \}/);
  // Each film keeps its own stamp, so a phone keeps it rather than asking again.
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'closedhand-com/server.js'), 'utf8'), /\(\?:href\|src\|data-\[a-z-\]\+\)="/);
});


test("on a phone that knows its Closedhand the ring says Open Closedhand, lights under a finger, and steps inside as it goes", () => {
  assert.match(home, /<span class="orb-label">Open Closedhand<svg/);
  assert.match(home, /\.orb-ring:not\(\[href\]\) \.orb-label, \.orb-ring:not\(\[href\]\) \.orb-address \{ display: none; \}/);
  assert.match(home, /\.orb-ring\[href\]:hover \.orb-glow, \.orb-ring\[href\]:focus-visible \.orb-glow, \.orb-ring\[href\]:active \.orb-glow \{ opacity: 1; scale: 1\.04; \}/);
  // Everything round the ring fades (each thing beside the ring and its
  // holders, all the way up), never the ground or its light, and back here
  // the page is whole again.
  assert.match(home, /for \(var node = ring\.querySelector\('\.orb-stage'\); node\.parentElement && node !== document\.body; node = node\.parentElement\) \{/);
  assert.match(home, /other\.hasAttribute\('data-theme-ground'\) \|\| other\.classList\.contains\('no-webgl-bg'\)\) return;\n\s+gone\.push\(other\.animate\(\[\{ opacity: getComputedStyle\(other\)\.opacity \}, \{ opacity: 0 \}\], \{ duration: 320, easing: 'ease', fill: 'forwards' \}\)\);/);
  assert.match(home, /ring\.classList\.add\('going'\);\n\s+var href = ring\.href;\n\s+setTimeout\(function \(\) \{ location\.href = href; \}, 420\);/);
  assert.match(home, /window\.addEventListener\('pageshow', function \(e\) \{\n\s+if \(!e\.persisted\) return;\n\s+gone\.forEach\(function \(a\) \{ a\.cancel\(\); \}\);/);
  assert.ok(!home.includes('pulsing'), 'the old flash is gone');
  // Closedhand has its ring there first when opened from here (phones only).
  const chat = read('webapp/views/index.html');
  assert.match(chat, /if \(document\.referrer\.indexOf\('https:\/\/closedhand\.com\/'\) === 0 && matchMedia\('\(max-width: 600px\)'\)\.matches\) document\.documentElement\.classList\.add\('from-home'\);/);
  assert.ok(chat.indexOf("classList.add('from-home')") < chat.indexOf('</head>'), 'decided before the first frame');
  assert.match(chat, /html\.from-home body:not\(\.no-talk\) \.talk \{ animation: none; opacity: 1; \}/);
  // The ring opens a Closedhand from here only, so its referrer reaches it.
  assert.match(read('closedhand-com/server.js'), /'Referrer-Policy': 'strict-origin-when-cross-origin'/);
});

// 2026-12-04: on its own the ring looked empty beside the one inside
// Closedhand. It closes on the fist as it comes, once.
test('on its own the ring gathers in and the fist is brushed into it once, the same fist as inside Closedhand', () => {
  assert.match(home, /<span class="orb-film"><video[^>]*><\/video><\/span>\n\s+<span class="orb-fist" aria-hidden="true"><span class="orb-ink"><\/span><\/span>/);
  assert.match(home, /\.orb-fist \{ display: none; position: relative; z-index: 2; width: 26%; aspect-ratio: 242 \/ 267;[^}]*mask: url\(\/fist\.png\) center \/ contain no-repeat; \}/);
  const chat = read('webapp/views/index.html');
  assert.match(chat, /\.talk-fist \{ position: relative; width: 26%; aspect-ratio: 242 \/ 267;[^}]*background: var\(--fg\);/, 'the same size and ink as the fist inside Closedhand');
  assert.match(home, /\.orb-ink \{ position: absolute; inset: 0; background: linear-gradient\(100deg, var\(--fg\) 40%, transparent 60%\)/);
  // Only where the ring stands on its own: behind the box, the box is the middle.
  for (const part of ['orb-fist', 'orb-ink', 'orb-film', 'orb-glow']) assert.match(home, new RegExp('\\.orb-ring:not\\(\\.behind\\) \\.' + part + ' \\{[^}]*animation: orb-'), part);
  // Once as it comes: none of it on a loop, and still for reduced motion.
  assert.doesNotMatch(home, /animation: orb-(gather|ink|grip|warm|press)[^;]*infinite/);
  assert.match(home, /@media \(prefers-reduced-motion: reduce\) \{ \.orb-ring \.orb-film, \.orb-ring \.orb-fist, \.orb-ring \.orb-ink, \.orb-ring \.orb-glow \{ animation: none !important; \} \}/);
  assert.match(home, /@keyframes orb-ink \{ from \{ background-position-x: 100%; \} \}/, 'inked when it does not move');
});

// Pressed, "Sign in anonymously" gave way to a bare "Account number" box, with
// nothing to say what number it meant. Every sign-in page says it, the same.
test('the account number box says what the number is, on every page that has it', () => {
  const views = fs.readdirSync(path.join(root, 'closedhand-com/views')).filter((v) => v.endsWith('.html'));
  const withBox = views.filter((v) => read('closedhand-com/views/' + v).includes('data-number-signin'));
  assert.deepEqual(withBox.sort(), ['account.html', 'assistant-email-confirm.html', 'open.html', 'pair.html']);
  for (const v of withBox) {
    assert.match(read('closedhand-com/views/' + v), /<label for="number">Account number<\/label>\n\s+<p class="number-note">The number you were shown at setup if you chose to use Closedhand anonymously, with no email\.<\/p>/, v);
  }
  assert.match(read('closedhand-com/public/site.css'), /\.number-note \{ margin: -\.25rem 0 \.625rem; font-size: \.8125rem;/);
});
