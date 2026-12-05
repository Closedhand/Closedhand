// Setup's hello: the counts it shows climbing, the three text effects it is
// made of, and where it hands the person on to.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const server = read('webapp/server.js');

function helloRoute(records, conf = {}) {
  let handler;
  const db = { from(table) {
    const filters = []; let counting = false;
    const rows = () => (records[table] || []).filter((r) => filters.every(([k, v]) => r[k] === v));
    const q = {
      select(cols, opts) { counting = !!(opts && opts.count); return q; },
      eq(k, v) { filters.push([k, v]); return q; },
      maybeSingle() { return Promise.resolve({ data: rows()[0] || null, error: null }); },
      then(resolve, reject) { return Promise.resolve(counting ? { count: rows().length, error: null } : { data: rows(), error: null }).then(resolve, reject); },
    };
    return q;
  } };
  const start = server.indexOf('app.get("/api/setup/hello",');
  const end = server.indexOf('\napp.', start + 1);
  vm.runInNewContext(server.slice(start, end), { app: { get(name, fn) { handler = fn; } }, supabase: db,
    requireSetupAccess: async () => true, getAdminUserId: () => 'owner', getRuntimeConf: async (k) => conf[k] });
  const res = { code: 200, set() { return this; }, status(c) { this.code = c; return this; }, json(v) { this.body = v; } };
  return handler({}, res).then(() => res);
}

test('the hello counts what has been read so far, for its owner only', async () => {
  const row = (user_id, source, type) => ({ user_id, source, type });
  const res = await helloRoute({
    facts: [{ user_id: 'owner', key: 'profile-name', value: 'Mira Okafor' }],
    data_cache: [row('owner', 'gmail', 'email'), row('owner', 'outlook', 'email'), row('owner', 'gcal', 'event'),
      row('owner', 'whatsapp', 'message'), row('owner', 'whatsapp', 'message'), row('owner', 'slack', 'message'),
      row('other', 'gmail', 'email'), row('other', 'whatsapp', 'message')],
    connections: [{ user_id: 'owner', service: 'whatsapp_linked', metadata: { linked: true, welcome: { sentAt: '2026-10-24T12:00:00Z' } } }],
  }, { PHONE_PERMANENT_URL: 'https://amber-lake-12.closedhand.ai' });
  assert.equal(res.code, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), {
    name: 'Mira', read: { mail: 2, events: 1, whatsapp: 2 }, url: 'https://amber-lake-12.closedhand.ai',
    whatsapp: { linked: true, sent: true },
  });
});

test('the hello greets them by the name they chose, as Settings does, then a Pinned Fact, then their sign-in', async () => {
  const chosen = await helloRoute({ profiles: [{ id: 'owner', display_name: 'Mira Okafor', settings: { preferred_name: 'Mimi' } }], facts: [{ user_id: 'owner', key: 'profile-name', value: 'Mira Okafor' }] });
  assert.equal(chosen.body.name, 'Mimi');
  const signedIn = await helloRoute({ profiles: [{ id: 'owner', display_name: 'Mira Okafor', settings: {} }] });
  assert.equal(signedIn.body.name, 'Mira', 'no Pinned Fact yet: the first name of the sign-in');
  const setup = read('webapp/views/setup.html');
  assert.match(setup, /var name = latest && latest\.name, greeting = name \? "Hi " \+ name : "Hello";/);
  assert.match(setup, /line\.append\("I've learned from "\);/);
  assert.match(setup, /\$\("#hello-url-link"\)\.href = latest\.url\.replace\(\/\\\/\$\/, ""\) \+ "\/dashboard";/, 'the address opens the dashboard');
  assert.match(setup, /appLink\(go, "WhatsApp", "\/logos\/whatsapp\.svg"\)/);
  assert.match(setup, /appLink\(go, "Telegram", "\/logos\/telegram\.svg"\)/);
  const css = read('webapp/public/welcome.css');
  assert.match(css, /@keyframes hello-breathe \{ 0%, 100% \{ transform: scale\(1\); \} 50% \{ transform: scale\(1\.06\); \} \}/, 'it breathes by size, never fading grey');
});

test('before anything is read or linked, the hello still answers', async () => {
  const res = await helloRoute({});
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), { name: null, read: { mail: 0, events: 0, whatsapp: 0 }, url: null, whatsapp: { linked: false, sent: false } });
});

function motion(still) {
  const ctx = { setTimeout, clearTimeout, Promise, Intl, Math, performance: { now: () => Date.now() },
    matchMedia: () => ({ matches: still }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 1), cancelAnimationFrame: clearTimeout };
  ctx.window = ctx;
  vm.runInNewContext(read('webapp/public/text-motion.js'), ctx);
  return ctx.TextMotion;
}
const format = (n) => new Intl.NumberFormat().format(n);

test('with reduced motion, each effect shows its final text at once', async () => {
  const M = motion(true), el = { textContent: '' };
  await M.type(el, 'Hello, Mira.');
  assert.equal(el.textContent, 'Hello, Mira.');
  M.tick(el, 1284);
  assert.equal(el.textContent, format(1284));
  await M.unscramble(el, 'amber-lake-12.closedhand.ai');
  assert.equal(el.textContent, 'amber-lake-12.closedhand.ai');
});

test('typing lands on the exact words, and skipping finishes it at once', async () => {
  const M = motion(false), el = { textContent: '' };
  await M.type(el, 'Hello', { speed: 1 });
  assert.equal(el.textContent, 'Hello');
  let skip = false;
  const typing = M.type(el, ', Mira.', { speed: 50, skip: () => skip });
  skip = true;
  await typing;
  assert.equal(el.textContent, ', Mira.');
});

test('a count climbs to its number and carries on from where it got to', async () => {
  const M = motion(false), el = { textContent: '' };
  M.tick(el, 900, { duration: 20 });
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(el.textContent, format(900));
  M.tick(el, 1284, { duration: 20 });
  assert.ok(el._motionValue >= 900, 'starts from what it shows');
  await new Promise((r) => setTimeout(r, 80));
  assert.equal(el.textContent, format(1284));
});

test('an address settles out of scrambled characters with its dots and dashes in place', async () => {
  const M = motion(false), el = { textContent: '' }, host = 'amber-lake-12.closedhand.ai';
  const settling = M.unscramble(el, host, { duration: 30 });
  assert.equal(el.textContent.length, host.length);
  for (const i of [5, 10, 13, 24]) assert.equal(el.textContent[i], host[i]);
  await settling;
  assert.equal(el.textContent, host);
});

test('the hello plays once every step is done or skipped, and hands on to where the person will talk', () => {
  const setup = read('webapp/views/setup.html');
  assert.match(setup, /var complete = requiredDone && steps\.every\(function \(s\) \{ return s\.done \|\| !!skips\[s\.key\]; \}\);/);
  assert.match(setup, /if \(firstLoad\) finishedBefore = complete;\n\s+if \(lastComplete === false && complete && !finishedBefore && !state\.greeted && !celebrated\(\)\) celebrate\(\);/, "as the last step lands, after a reload partway too; never on opening a finished setup, and never again once said, on any address");
  assert.match(setup, /fetch\("\/api\/setup\/greeted", \{ method: "POST" \}\)/, "the hello is recorded as it plays");
  assert.match(server, /app\.post\("\/api\/setup\/greeted", async \(req, res\) => \{\n\s+if \(!\(await requireSetupAccess\(req, res\)\)\) return;\n\s+try \{\n\s+await setRuntimeConf\(\{ SETUP_GREETED: "1" \}\);/);
  // A linked chat app is where the conversation already is; with none, the
  // answer goes to the web chat, carried in this tab and never in the address.
  assert.match(setup, /go\.href = "https:\/\/wa\.me\/" \+ num;/);
  assert.match(setup, /go\.href = st\.botLink;/);
  assert.match(setup, /sessionStorage\.setItem\("ch-first-words", words\)/);
  assert.match(read('webapp/views/index.html'), /firstWords = sessionStorage\.getItem\('ch-first-words'\); sessionStorage\.removeItem\('ch-first-words'\);/);
  assert.match(setup, /<script src="\/text-motion\.js"><\/script>/);
  // The phone is one scan away: a code of the personal URL, on computers only.
  assert.match(setup, /\$\("#hello-qr"\)\.src = "\/api\/setup\/qr\?target=phone";\n\s+show\(\$\("#hello-phone"\)\);/);
  assert.match(read('webapp/public/welcome.css'), /@media \(hover: hover\) and \(pointer: fine\) \{ \.hello-phone:not\(\[hidden\]\) \{ display: flex; \} \}/);
  assert.match(server, /if \(target === "phone"\) \{\n\s+const personal = String\(\(await getRuntimeConf\("PHONE_PERMANENT_URL"\)\) \|\| ""\)/);
  assert.match(server, /url = personal \+ "\/dashboard";/, 'the code opens the dashboard, as the line above it says');
  assert.match(setup, />Reach your dashboard from any device at </);
});

test('setup runs on rails: what Closedhand is finishing never holds the way, the way only moves down the page, and skip is the whole step\'s', () => {
  const setup = read('webapp/views/setup.html');
  // The included models getting ready stay unfolded, and the next thing the
  // person can do opens: chat apps after the personal URL, while they finish.
  assert.match(setup, /var waiting = s\.key === "model" && !s\.done && included\(\) && \(state\.modelIncluded === "pending" \|\| includedRetrying\);/);
  assert.match(setup, /if \(!next && !s\.done && !skips\[s\.key\] && !waiting\) next = s;/);
  assert.match(setup, /\.step\.is-next \.card-body, \.step\.is-open \.card-body, \.step\.is-waiting \.card-body \{ display: block; \}/);
  // Each step done or skipped brings the next into view; one above that
  // needs the person again opens where it is, never pulling the page back.
  assert.match(setup, /var arrived = nextKey && nextKey !== lastNextKey && \(firstLoad \? !location\.hash : lastNextKey === null \|\| STEP_ORDER\.indexOf\(nextKey\) > STEP_ORDER\.indexOf\(lastNextKey\)\);\n\s+if \(arrived\) bringIntoView\(\$\("#step-" \+ nextKey\)\);/);
  // Skip sits below the whole step on its own line, says it is the step's,
  // and only skips; the folded step comes back when pressed.
  assert.equal(setup.match(/<div class="step-foot"><button class="skip" type="button">Skip this step for now<\/button><\/div>/g).length, 2, 'chat apps and This Mac');
  assert.doesNotMatch(setup, /Changed my mind/);
  assert.match(setup, /skips\[key\] = true;\n\s+saveSkips\(\);\n\s+li\.classList\.remove\("is-open"\);/);
  assert.match(setup, /if \(li\.classList\.contains\("is-skipped"\)\) return unskip\(li\);/);
});

test('This Mac: on the Mac app only, setup says where the menu bar choices are and ticks each one as the Mac reports it', () => {
  const setup = read('webapp/views/setup.html');
  const step = setup.match(/<li class="step" data-step="mac" id="step-mac" hidden>[\s\S]*?<\/li>/)[0];
  // The choice is made on the Mac itself: the page has nothing to switch.
  assert.doesNotMatch(step, /<input|<label/);
  assert.match(step, />In Closedhand's menu, under the fist at the top of your screen, switch on what you want Closedhand to use\. macOS asks once for each\.<\/p>/);
  // On this Mac the menu opens by itself as the way arrives, once, and from
  // its button; the server sends it only for a page on this Mac, and the Mac
  // only opens it, for a server that proved itself.
  assert.match(setup, /if \(arrived && nextKey === "mac" && onThisMac && !macMenuOpened && document\.visibilityState === "visible"\) \{\n\s+macMenuOpened = true;/);
  assert.match(server, /app\.post\("\/api\/setup\/mac-menu", async \(req, res\) => \{\n\s+if \(!\(await requireSetupAccess\(req, res\)\)\) return;\n\s+if \(!process\.env\.CLOSEDHAND_DESKTOP \|\| !addressedLocally\(req\)\) return res\.json\(\{ opened: false \}\);/);
  const swift = read('bridge-app/Sources/BridgeManager.swift');
  assert.match(swift, /case "show_menu":\n(\s+\/\/.*\n)+\s+guard serverProven, isConnected else \{ return \}\n\s+Task \{ @MainActor in MenuPanel\.open\(\) \}/);
  // Already open, it stays open: a second call never closes it.
  assert.match(read('bridge-app/Sources/Bridges/MenuPanel.swift'), /if windows\.contains\(where: \{ \$0\.isVisible && String\(describing: type\(of: \$0\)\)\.contains\("MenuBarExtraWindow"\) \}\) \{ return \}/);
  assert.match(setup, /if \(macLi && !state\.desktop\) macLi\.remove\(\);/, 'never offered off the Mac app');
  assert.match(setup, /if \(s\.key === "chat" && state\.desktop\) steps\.push\(\{ key: "mac", label: "This Mac", required: false, done: macAllowed\(state\.mac\)\.some\(function \(a\) \{ return a\.on; \}\) \}\);/);
  // Read before the page is drawn, so the step never looks newly done.
  assert.match(setup, /if \(!state\.desktop\) return state;\n\s+return fetch\("\/api\/bridge\/status", \{ cache: "no-store" \}\)/);
  // The same names, in the same order, as the menu bar and the web chat's computer.
  const names = (src, v) => JSON.parse(src.match(new RegExp(`var ${v} = (\\[\\[.*?\\]\\]);`))[1].replace(/'/g, '"'));
  assert.deepEqual(names(setup, 'MAC_ALLOWS'), names(read('webapp/views/index.html'), 'DEVICE_ALLOWS'));
  assert.deepEqual(names(setup, 'MAC_ALLOWS').map((a) => a[0]).sort(), require('../webapp/bridge-access').KEYS.slice().sort(), 'every choice the Mac reports');
});

test('the dashboard tour runs once for each person, the first time the dashboard is opened plainly', () => {
  const dashboard = read('webapp/views/dashboard.html');
  assert.match(dashboard, /const asked = window\.location\.hash\.replace\(\/\^#\/, ''\);\n\s+const tabOnly = !asked \|\| welcomeSteps\.some\(step => step\.tab === asked\);\n\s+if \(tabOnly && !inAccountPopup\(\) && !data\.toured\) \{\n\s+fetch\('\/api\/settings\/toured', \{ method: 'POST' \}\)/, "the first time, opened on any tab");
  const steps = [...dashboard.slice(dashboard.indexOf("const welcomeSteps = ["), dashboard.indexOf("];", dashboard.indexOf("const welcomeSteps = ["))).matchAll(/tab: '([a-z]+)'/g)].map((m) => m[1]);
  const tabs = [...dashboard.matchAll(/<button class="tab[^"]*" data-tab="([a-z-]+)"/g)].map((m) => m[1]);
  assert.deepEqual(steps, tabs, "every tab, left to right");
  assert.match(dashboard, /tab: 'connections', text: 'Your chat apps, connected apps and skills live here\./);
  assert.match(dashboard, /tab: 'agents', text: 'Agents is where Closedhand works for you in the background: tasks you hand it in chat or that you start here, done by one agent or a team that splits the work,/, "agents start here too, and in teams");
  assert.match(fs.readFileSync(require.resolve("../webapp/public/welcome.css"), "utf8"), /:root\[data-theme="light"\] \.tour-top > img \{ filter: brightness\(0\.11\); \}/, "the fist shows on a light page");
  assert.doesNotMatch(dashboard, /ch-dashboard-toured/, 'kept for the person, not in one browser, so a new browser or an update never runs it again');
  assert.doesNotMatch(dashboard, /searchParams\.get\('welcome'\)/);
  const server = read('webapp/server.js');
  assert.match(server, /toured: !!profile\?\.settings\?\.dashboard_toured,/);
  assert.match(server, /app\.post\("\/api\/settings\/toured"[\s\S]{0,200}patchSettings\(supabase, userId, \{ set: \{ dashboard_toured: true \} \}\)/);
});

test('the tour box is solid, so the page under it never shows through its words', () => {
  const css = read('webapp/public/welcome.css');
  const rule = (sel) => (css.match(new RegExp('^' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}', 'm')) || [])[1] || '';
  for (const sel of ['.tour-panel', '.dashboard-help-menu']) {
    assert.match(rule(sel), /background: var\(--raised\);/, sel);
    assert.match(rule(sel), /box-shadow: 0 0.5rem 1.75rem var\(--lift\);/, sel + ': a shadow that shows in both themes');
  }
  assert.match(css, /\.tour-panel p:focus \{ outline: none; \}/, 'no focus ring round the words');
});

test("the setup page has one way into Closedhand: the banner while optional steps remain, the All set card in its place once all are done, and no footer", () => {
  const setup = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "setup.html"), "utf8");
  assert.doesNotMatch(setup, /welcome-replay|See the welcome again|footer-open|self-host edition|<footer>/);
  assert.ok(setup.indexOf('id="finish"') < setup.indexOf('class="summary"'), "the All set card sits where the banner does");
  assert.match(setup, /\$\("#ready-banner"\)\.classList\.toggle\("is-on", requiredDone && doneCount !== steps\.length\);/);
  assert.match(setup, /home\.textContent = document\.documentElement\.dataset\.host === "railway"\n\s*\? "Closedhand runs day and night on your Railway server\."/);
});
