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
const scene = read('closedhand-com/public/blob-scene.js'); // the smoke behind a computer's page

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
  // brighter while a question is on its way. The Mac download swells it once
  // and it eases straight back (2026-12-06: held lit for the whole download,
  // up to three minutes, it read as stuck bright).
  assert.match(home, /html\[data-ask-focus\] \.orb-ring \.orb-glow, html\[data-ask\] \.orb-ring \.orb-glow \{ opacity: 1; scale: 1; \}/);
  assert.ok(!home.includes('data-downloading'), 'no lift held while the download runs');
  assert.match(home, /input\.addEventListener\('focus', function \(\) \{ root\.setAttribute\('data-ask-focus', ''\); \}\);/);
  assert.ok(!home.includes('ask-typed'), 'no flicker per letter typed');
  // A computer's smoke answers too, in its own lines (uLift), never with a
  // filter on the canvas: it paints the page's ground, and a filter turned
  // the whole cream white.
  assert.doesNotMatch(home, /#blobCanvas \{[^}]*filter/, 'no filter on the ground');
  assert.match(scene, /var held = asking === 'sending' \? 1 : asking === 'answering' \? 0\.75 : root\.hasAttribute\('data-ask-focus'\) \? 0\.55 : 0;/);
  // Getting Closedhand swells the ring, easing up and back, never a sudden
  // flash (2026-12-06: the flash was abrupt).
  assert.match(scene, /if \(e\.target && e\.target\.closest\('\[data-copy-install\], #macAppLink, #windowsAppLink'\) && !reducedMotion\.matches\) swellUntil = performance\.now\(\) \+ 1600;/);
  // Eased by time, not frames, so dropped frames never leave a press dimmer.
  assert.match(scene, /var swelling = now < swellUntil;\n\s+if \(swelling\) pulseValue \+= \(0\.4 - pulseValue\) \* ease\(0\.18\);\n\s+else pulseValue \*= 1 - ease\(0\.4\);/);
  assert.match(scene, /var ease = function \(t\) \{ return 1 - Math\.exp\(-dt \/ t\); \};/);
  assert.doesNotMatch(scene, /#windowsAppLink'\)[^\n]*pulseValue = 1/, 'no flash on getting Closedhand');
  assert.match(scene, /material\.uniforms\.uLift\.value = liftValue;/);
  assert.match(scene, /if \(e\.target && e\.target\.id === 'askInput' && !reducedMotion\.matches\) pulseValue = Math\.max\(pulseValue, 0\.5\);/, 'one pulse as the box is pressed into');
  assert.doesNotMatch(home, /\.orb-glow \{[^}]*animation: [a-z-]+ [\d.]+s[^}]*infinite/, 'no glow on a loop');
  // It never makes words harder to read: faded above and below the box, and a
  // halo of the page's colour round the heading and the line under it.
  assert.match(home, /mask-image: linear-gradient\(to bottom, transparent 16%, #000 42%, #000 62%, transparent 90%\); \}/);
  assert.match(home, /html\.handheld \.hero-heading, html\.handheld \.hero-heading-sub \{ position: relative; z-index: 1; text-shadow: 0 0 \.75rem rgba\(var\(--bg-rgb\),0\.95\)/);
  assert.match(home, /function place\(\) \{\n\s+var behind = !!\(form && form\.offsetParent\);\n\s+ring\.classList\.toggle\('behind', behind\);/, 'centred on the box while there is one');
  assert.match(home, /new ResizeObserver\(place\)\.observe\(document\.getElementById\('ask'\) \|\| form\);/, 'and again as the box moves');
  assert.match(home, /\.orb-ring\.behind \{ position: absolute; left: 50%; top: var\(--ring-top, 0\); translate: -50% -50%;/);
  assert.match(home, /html\[data-ask="sending"\] \.orb-ring\.behind \.orb-stage \{ opacity: \.62; \}/);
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
  assert.doesNotMatch(home, /html\.handheld \.header-right a\.nav-cta \{ display: none/, 'a phone shows Sign in or My Closedhand in the header');
  assert.match(home, /function paused\(\) \{ return !onScreen \|\| document\.hidden; \}|function sync\(\) \{\n\s+if \(still \|\| !onScreen \|\| document\.hidden\) smoke\.pause\(\);/);
});

test('a phone is told what a computer adds and sees nothing that looks like a download', () => {
  assert.match(home, /<p class="first-steps-lead"><strong>Start here or download on a computer<\/strong>Here you can chat and make pictures\. Once downloaded, Closedhand remembers, works across your email, files and apps, builds software and gets things done, even when you message from this phone\.<\/p>/);
  assert.match(home, /<div class="ways trial" id="trial">\n\s*<p class="way-actions">\n\s*<a class="dl" id="trialLink" href="\/start">Start 7 day free trial<\/a>/, 'one way in, the same on a phone and a computer');
  assert.equal((home.match(/href="\/start/g) || []).length, 1, 'and only one');
  assert.match(home, /\.first-steps-lead \{ margin: 0 0 \.25rem; text-align: center;/, "the lead sits in the middle of the screen");
  assert.doesNotMatch(home, /first-steps-have/, 'the header signs in, not the foot of the steps');
  assert.doesNotMatch(home, /data-get=|get-sheet|Send link/, 'no Mac app or Docker buttons on a phone, no send sheet');
  assert.doesNotMatch(home.replace(/<!--[\s\S]*?-->/g, ''), /\bInstall Closedhand\b/, 'set up, never install');
});

test('once this device knows its Closedhand the question box goes everywhere, and a computer keeps the downloads', async () => {
  const script = home.match(/<script>\n(\/\/ A device that has opened its Closedhand before[\s\S]*?)<\/script>/)[1];
  // header: what the header says it opens once closedhand.com answers
  // (account-nav.js), or undefined while it hasn't.
  async function page({ handheld, kept = null, header }) {
    const el = {};
    for (const id of ['ask', 'firstSteps', 'trial', 'ways', 'orbRing', 'orbAddress']) {
      el[id] = { id, hidden: id === 'orbAddress', style: { setProperty(k, v) { this[k] = v; }, removeProperty(k) { delete this[k]; } }, setAttribute(k, v) { this[k] = v; }, removeAttribute(k) { delete this[k]; this['removed-' + k] = true; } };
    }
    let placed = 0;
    const heard = {};
    vm.runInNewContext(script, {
      window: { orbPlace: () => placed++, closedhandWays: own => { el.ways.hidden = !own; el.trial.hidden = own; }, addEventListener: (t, fn) => { heard[t] = fn; } },
      document: { documentElement: { classList: { contains: (c) => c === 'handheld' && handheld } }, getElementById: (id) => el[id] || null },
      localStorage: { getItem: () => kept },
    });
    if (header !== undefined) heard['closedhand-opens']({ detail: header });
    return el;
  }
  const url = 'https://amber-fox-42.closedhand.ai';
  const newcomer = await page({ handheld: false });
  assert.equal(newcomer.ask.style.display, undefined, 'a newcomer on a computer can try the LLM');
  for (const how of [{ kept: url }, { kept: url, header: url }, { header: url }]) {
    const computer = await page({ handheld: false, ...how });
    assert.equal(computer.ask.style.display, 'none', 'a computer that knows its Closedhand: no question box');
    assert.equal(computer.ways.style.display, undefined, 'the downloads stay');
    assert.equal(computer.orbRing.href, undefined, 'nothing of the phone ring on a computer');
    const phone = await page({ handheld: true, ...how });
    assert.equal(phone.ask.style.display, 'none');
    assert.equal(phone.firstSteps.style.display, 'none');
    assert.equal(phone.trial.hidden, true, 'nor the free trial');
    assert.equal(phone.orbRing.href, url + '/', 'the ring opens its web chat (the header opens the dashboard)');
    assert.equal(phone.orbRing['removed-aria-hidden'], true, 'and is read out as a link');
    assert.equal(phone.orbAddress.textContent, 'amber-fox-42.closedhand.ai');
    assert.equal(phone.orbAddress.hidden, false);
  }
  const signedInNoUrl = await page({ handheld: false, header: null });
  assert.equal(signedInNoUrl.ask.style.display, undefined, 'signed in but never set up: still a newcomer');
  // An address this browser kept that is nobody's any more (its account
  // deleted): everything a newcomer sees comes back.
  const gone = await page({ handheld: false, kept: url, header: null });
  assert.equal(gone.ask.style.display, undefined, 'the question box is back');
  const goneOnPhone = await page({ handheld: true, kept: url, header: null });
  assert.deepEqual([goneOnPhone.ask.style.display, goneOnPhone.trial.hidden], [undefined, false]);
  assert.equal(goneOnPhone.firstSteps.style.display, undefined, 'the steps for newcomers are back');
  assert.equal(goneOnPhone.orbRing.href, undefined, 'the ring opens nothing');
  assert.equal(goneOnPhone.orbRing['aria-hidden'], 'true');
  assert.equal(goneOnPhone.orbAddress.hidden, true);
});

test("every page's header says Sign in, or My Closedhand and Sign out, and Sign out forgets the address", async () => {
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
    const made = [], appended = [], asked = [], said = [];
    const link = { href: '/open', textContent: 'Sign in', hidden: false, attrs: { 'aria-current': 'page' }, removeAttribute(k) { delete this.attrs[k]; },
      getAttribute(k) { return this.attrs[k] ?? null; }, setAttribute(k, v) { this.attrs[k] = v; },
      after(n) { made.push(n); }, parentNode: { append(n) { appended.push(n); } } };
    const node = (tag) => ({ tag, children: [], listeners: {}, attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, append(...c) { this.children.push(...c); }, addEventListener(t, fn) { this.listeners[t] = fn; } });
    const all = () => [...made, ...appended];
    vm.runInNewContext(script, {
      document: { querySelector: () => link, getElementById: (id) => all().find((n) => n.id === id) || null, createElement: node, addEventListener() {} },
      location: { pathname: '/insights' },
      localStorage: { getItem: (k) => store.get(k) ?? null, removeItem: (k) => store.delete(k), setItem: (k, v) => store.set(k, v) },
      fetch: async (u) => { asked.push(u); return { ok: true, json: async () => account || { signedIn: false } }; },
      window: { dispatchEvent: (e) => said.push(e) },
      CustomEvent: class { constructor(type, init) { this.type = type; this.detail = init.detail; } },
    });
    await new Promise((r) => setTimeout(r, 0));
    const menu = appended[0];
    const list = menu && menu.children[1];
    const find = (tag) => list && list.children.find((c) => c.tag === tag);
    return { link, signIn: made[0], menu, who: find('p'), mine: find('a'), out: find('form'), store, asked: asked.find((u) => u.startsWith('/api/')), probed: asked.filter((u) => u.endsWith('/api/theme-pick')), said: said.map((e) => [e.type, e.detail]) };
  }
  const out = await header({});
  assert.equal(out.link.textContent, 'Sign in');
  assert.equal(out.menu, undefined, 'signed out: no account menu');
  assert.equal(out.signIn, undefined);
  const signedIn = await header({ account: { signedIn: true, email: 'mira@example.com', url: 'https://amber-fox-42.closedhand.ai' } });
  assert.equal(signedIn.link.textContent, 'My Closedhand');
  assert.equal(signedIn.link.href, 'https://amber-fox-42.closedhand.ai/', 'at its web chat, where the dashboard is a press away');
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
  assert.equal(kept.link.textContent, 'My Closedhand', 'an address this browser keeps opens too');
  assert.deepEqual(kept.probed, ['https://amber-fox-42.closedhand.ai/api/theme-pick'], 'and is asked whether it answers, once');
  assert.deepEqual(out.probed, [], 'nothing known, nothing asked');
  assert.equal(kept.menu, undefined, 'nobody signed in: no Sign out');
  assert.equal(kept.signIn.textContent, 'Sign in');
  assert.equal(kept.signIn.href, '/account?then=%2Finsights', 'and signing in comes back to this page');
  assert.equal(kept.asked, '/api/account?brief=1&kept=amber-fox-42.closedhand.ai', 'closedhand.com is asked whether it is still someone\'s');
  assert.equal(out.asked, '/api/account?brief=1', 'nothing to ask about when nothing is kept');
  assert.deepEqual(kept.said, [['closedhand-opens', 'https://amber-fox-42.closedhand.ai']], 'and the page hears what the header opens');
  // Its account deleted, the address opens nothing: this browser forgets it.
  const gone = await header({ kept: 'https://amber-fox-42.closedhand.ai', account: { signedIn: false, email: null, url: null, kept: null } });
  assert.equal(gone.store.has('closedhand-personal-url'), false);
  assert.equal(gone.link.textContent, 'Sign in');
  assert.equal(gone.link.href, '/open');
  assert.equal(gone.link.attrs['aria-current'], 'page');
  assert.equal(gone.signIn, undefined, 'one Sign in, not two');
  assert.deepEqual(gone.said, [['closedhand-opens', null]]);
  // Renamed: it keeps the new name.
  const moved = await header({ kept: 'https://amber-fox-42.closedhand.ai', account: { signedIn: false, email: null, url: null, kept: 'https://lucy-smith.closedhand.ai' } });
  assert.equal(moved.store.get('closedhand-personal-url'), 'https://lucy-smith.closedhand.ai');
  assert.equal(moved.link.href, 'https://lucy-smith.closedhand.ai/');
  assert.deepEqual(moved.said, [['closedhand-opens', 'https://lucy-smith.closedhand.ai']]);
  const still = await header({ kept: 'https://amber-fox-42.closedhand.ai', account: { signedIn: false, email: null, url: null, kept: 'https://amber-fox-42.closedhand.ai' } });
  assert.equal(still.store.get('closedhand-personal-url'), 'https://amber-fox-42.closedhand.ai');
  assert.equal(still.link.textContent, 'My Closedhand');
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
  assert.match(signin, /const claiming = \/\^\\\/\(phone-access\\\/pair\|start\)\(\?=\[\?#\]\|\$\)\/\.test\(back\);/, 'only claiming a personal URL makes an account, in setup or on a phone');
  assert.match(signin, /if \(!owner\) \{ sessions\.keepNewcomer\(res, identity\); return res\.redirect\(navigation\.noAccount\(says \? back : '\/account', key\)\); \}/);
  const nav = require('../closedhand-com/public/entry-navigation');
  assert.equal(nav.noAccount('/open?next=%2Fdashboard', 'microsoft'), '/open?next=%2Fdashboard&none=microsoft');
  assert.equal(nav.noAccount('/account', 'google'), '/account?none=google');
  // Handled by one shared piece on both pages. Most who meet it are new (they took Sign in for
  // how to start), so it goes on to signing up; someone this browser has seen open a personal URL is told the other sign-in.
  for (const [f, page] of [['closedhand-com/public/open.js', 'closedhand-com/views/open.html'], ['closedhand-com/public/account.js', 'closedhand-com/views/account.html']]) {
    assert.match(read(f), /window\.closedhandNoAccount\(\$\('none-note'\), none/, f);
    assert.match(read(page), /<div class="none-note" id="none-note" role="status" hidden><\/div>/, page);
    assert.match(read(page), /<script src="\/no-account\.js" defer><\/script>/, page);
  }
  assert.match(read('closedhand-com/public/open.js'), /if \(none && window\.closedhandNoAccount\(\$\('none-note'\), none\)\) return;\n\s*show\('find'\);/, 'nothing of Sign in shows on the way to signing up');
  assert.match(read('closedhand-com/public/open.js'), /if \(none\) \$\('newcomer'\)\.hidden = true;/, 'one way for newcomers, not two');
  {
    const vm = require('node:vm');
    const say = (kept) => {
      const node = () => ({ className: '', textContent: '', children: [], hidden: true, replaceChildren(...x) { this.children = x; } }), note = node(), went = [];
      const sandbox = { window: {}, location: { replace: (to) => went.push(to) }, localStorage: { getItem: () => kept }, document: { createElement: node } };
      vm.runInNewContext(read('closedhand-com/public/no-account.js'), sandbox);
      const leaving = sandbox.window.closedhandNoAccount(note, 'google');
      return { text: note.children.map((c) => c.textContent).join(''), hidden: note.hidden, leaving, went };
    };
    const fresh = say(null), back = say('https://amber-fox-42.closedhand.ai');
    assert.deepEqual([fresh.leaving, fresh.went, fresh.text], [true, ['/start'], ''], 'new: straight on to signing up');
    assert.deepEqual([back.leaving, back.went, back.hidden], [false, [], false], 'someone with Closedhand is not sent to sign up again');
    assert.equal(back.text, 'No Closedhand account uses this Google sign-inSet Closedhand up with Microsoft? Sign in with Microsoft below.');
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
  const fetch = async (u, opts = {}) => {
    if (u === '/api/account') return { ok: true, json: async () => account };
    asked.push([u, opts.credentials]);
    return answers ? { ok: true, json: async () => ({ pick: 'light', at: 1 }) } : { ok: false, json: async () => ({}) };
  };
  // Whether it answers is the header's question (account-nav.js), asked here too.
  const window = {};
  vm.runInNewContext(read('closedhand-com/public/account-nav.js'), { window, fetch, AbortSignal, Date, Promise, URL, document: { querySelector: () => null, addEventListener() {} } });
  const box = {
    URLSearchParams, AbortSignal, Date, Math, JSON, window, fetch,
    document: { documentElement: { lang: 'en' }, getElementById: el, querySelectorAll: () => [], querySelector: () => ({ addEventListener() {} }), createElement: () => ({}) },
    location: { search, replace: (u) => { opened = u; } },
    localStorage: { removeItem() {} },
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
  assert.equal(off.el('why-here').hidden, false, 'and says why this shows instead of the dashboard');
  // Setup not finished: the dashboard would only send them back to setup.
  const midway = await accountPage({ account, answers: true, search: '?setup=1' });
  assert.deepEqual([midway.opened, midway.el('details').hidden, midway.el('why-here').hidden], [null, false, false], 'the account shows here, so it can be deleted');
  assert.match(midway.el('why-here').textContent, /^Setup isn't finished on your computer yet/);
  const toAccount = /function toAccount\(\) \{[\s\S]*?\n  \}/.exec(read('webapp/views/setup.html'))[0];
  const from = (hash) => { let to = null; vm.runInNewContext(toAccount + ';toAccount()', { window: { location: { hash, replace: (u) => { to = u; } } } }); return to; };
  assert.deepEqual([from('#account'), from('#account/welcome'), from('#step-chat')],
    ['https://closedhand.com/account?setup=1', 'https://closedhand.com/account?setup=1&plus=welcome', null]);
  const none = await accountPage({ account: { ...account, url: null }, answers: false });
  assert.deepEqual([none.el('why-here').hidden, none.asked], [true, []], 'no personal URL yet: nothing to answer, nothing to explain');
  // Deleting takes the same step as on the dashboard: DELETE typed first.
  const html = read('closedhand-com/views/account.html'), js = read('closedhand-com/public/account.js');
  assert.match(html, /<input id="delete-word"[^>]*placeholder="Type DELETE"/);
  assert.match(html, /<button class="btn btn-danger" id="delete-go" type="button" disabled>Delete my account<\/button>/);
  assert.match(js, /\$\('delete-go'\)\.disabled = \$\('delete-word'\)\.value\.trim\(\)\.toUpperCase\(\) !== 'DELETE';/);
  assert.doesNotMatch(js, /in My Account on its dashboard/, 'My Account never sends anyone to My Account');
  const stranger = await accountPage({ account: { ...account, url: 'https://evil.example.com' }, answers: true });
  assert.deepEqual([stranger.opened, stranger.asked], [null, []], 'only a personal URL is ever opened');
});

// A personal URL whose computer is off or asleep, or has Closedhand closed,
// can't open: the browser would only say it can't connect (2026-12-06, the
// header's link to the dashboard after the computer was wiped). Every link to one
// goes on only while it answers, else to /open, which waits for it.
test('a link to a personal URL opens it only while its computer answers, else /open waits for it', async () => {
  async function click({ href, answers, keys = {}, target = '' }) {
    const asked = [];
    let listener = null, went = null, prevented = false;
    vm.runInNewContext(read('closedhand-com/public/account-nav.js'), {
      window: {}, AbortSignal, Date, Promise, URL, location: { assign: (u) => { went = u; } },
      fetch: async (u, opts) => { asked.push([u, opts.credentials]); return answers ? { ok: true, json: async () => ({ pick: 'dark', at: 2 }) } : Promise.reject(new TypeError('Load failed')); },
      document: { querySelector: () => null, addEventListener: (t, fn) => { if (t === 'click') listener = fn; } },
    });
    const a = { href, target };
    listener({ button: 0, ...keys, target: { closest: () => a }, preventDefault() { prevented = true; } });
    for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
    return { went, prevented, asked };
  }
  const there = await click({ href: 'https://amber-fox-42.closedhand.ai/dashboard', answers: true });
  assert.deepEqual(there, { went: 'https://amber-fox-42.closedhand.ai/dashboard', prevented: true, asked: [['https://amber-fox-42.closedhand.ai/api/theme-pick', 'omit']] }, 'answering: straight there, asked without a cookie');
  const off = await click({ href: 'https://amber-fox-42.closedhand.ai/dashboard#account', answers: false });
  assert.equal(off.went, '/open?next=%2Fdashboard%23account', 'not answering: /open waits for it, then opens the same place');
  for (const [why, how] of [['another site', { href: 'https://example.com/' }], ['a new tab', { href: 'https://amber-fox-42.closedhand.ai/', keys: { metaKey: true } }], ['a named window', { href: 'https://amber-fox-42.closedhand.ai/', target: '_blank' }]]) {
    const left = await click({ answers: false, ...how });
    assert.deepEqual([left.prevented, left.asked], [false, []], why + ': left to the browser');
  }
  const nav = read('closedhand-com/public/account-nav.js');
  assert.match(nav, /link\.hidden = false;\n    answering\(url\);/, 'asked as soon as the header knows the address, so the click goes straight on');
  // /open: a personal URL that doesn't answer gets the waiting card, checked again, never opened.
  const open = read('closedhand-com/public/open.js');
  assert.match(open, /\} else if \(screen === 'found' && !\(await window\.closedhandAnswers\(data\.url\)\)\) \{\n[^}]*waiting\(new URL\(data\.url\)\.hostname, who\);/);
  assert.match(open, /function waiting\(address, who\) \{\n    show\('connecting'\);[\s\S]*?again = setTimeout\(check, 5000\);/);
  assert.match(open, /window\.closedhandAnswers\(new URL\(url\)\.origin\)\.then\(yes => \{\n      if \(yes\) return location\.assign/, 'a typed address too');
  assert.doesNotMatch(read('closedhand-com/public/account.js'), /async function answers/, 'one check, in account-nav.js');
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

test('signing up is the free trial, asks for the Terms first, and never opens Closedhand partway through setup', () => {
  const start = read('closedhand-com/views/start.html'), js = read('closedhand-com/public/start.js');
  // One way in: signing in, then the card; only the chat's way to a computer stops here.
  assert.match(start, /<h1 class="title" id="title">Start your free trial<\/h1>\n\s*<p class="lede ch-lede" id="lede"><span>Sign in, then add a card\.<\/span> <span>No charge if you cancel within 7 days\.<\/span><\/p>/);
  assert.doesNotMatch(start + js, /No card needed|trial=1/);
  assert.match(js, /if \(signedIn && data\.held\) return computer \? held\(data\.held, data\.heldEmailed\) : pay\(\);/);
  assert.match(js, /if \(data\.setUp\) return location\.replace\('\/open'\);\n\s+return pay\(\);/);
  assert.match(start, /<input type="checkbox" id="terms-box">/);
  assert.match(js, /addEventListener\('click', e => \{ if \(!ticked\(\)\) return e\.preventDefault\(\); agreed\.set\(true\); \}\)/, 'both sign-ins wait for the box');
  // Come from Sign in with no account: said here, with Sign in again for whoever has one.
  assert.match(start, /<p id="no-account" hidden><\/p>/);
  assert.match(js, /\$\('no-account'\)\.hidden = !newcomer;/);
  assert.match(js, /\$\('other-account'\)\.href = newcomer \? '\/open\?choose=1' : '\/start\?choose=1';/);
  // The URL works once setup claims it, with steps still to do on the computer.
  assert.match(js, /if \(data\.url\) return ready\(\);/);
  assert.doesNotMatch(js.slice(js.indexOf('function ready()'), js.indexOf('async function claim(')), /location\.(replace|href|assign)/);
  // The email opened on a phone says to open it on a computer; on a computer it goes on to the download.
  assert.match(js, /if \(sent && !handheld\) return location\.replace\('\/#ways'\);/);
  assert.match(js, /if \(sent && !choosing\) return wrongDevice\(data\);/);
  assert.match(read('closedhand-com/lib/signup-email.js'), /baseUrl \+ '\/start\?sent=1'/);
  assert.match(read('closedhand-com/views/privacy.html'), /with one reminder two days later if Closedhand isn't on your computer yet/);
  // Google refuses to sign anyone in inside another app's own browser.
  const inside = new Function('ua', js.match(/const inside = (.*);/)[1].replace(/^/, 'return ') + ';');
  const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) ';
  assert.equal(inside(iphone + 'Mobile/15E148 Twitter for iPhone/11.40'), true);
  assert.equal(inside(iphone + 'Version/26.1 Mobile/15E148 Safari/604.1'), false);
  assert.equal(inside(iphone + 'CriOS/143.0 Mobile/15E148 Safari/604.1'), false);
  assert.equal(inside('Mozilla/5.0 (Linux; Android 16; Pixel 9; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/143.0 Mobile Safari/537.36'), true);
  assert.equal(inside('Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'), false);
});
