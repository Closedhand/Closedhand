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
  }, { PHONE_PERMANENT_URL: 'https://amber-lake-12.closedhand.ai' });
  assert.equal(res.code, 200);
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), {
    name: 'Mira', read: { mail: 2, events: 1, whatsapp: 2 }, url: 'https://amber-lake-12.closedhand.ai',
    ask: { hello: true, question: 'Before we start, **what would you like to call me?**', line: 'Hi Mira. Before we start, **what would you like to call me?**' },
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
  const css = read('webapp/public/welcome.css');
  assert.match(css, /@keyframes hello-breathe \{ 0%, 100% \{ transform: scale\(1\); \} 50% \{ transform: scale\(1\.06\); \} \}/, 'it breathes by size, never fading grey');
});

// 2026-12-09: begun in a chat app, introductions greeted them by one name,
// and setup's hello said "Hi" and a name above the question waiting there,
// which then asked about that name. The hello says the name the introductions
// greeted them by, and the question asks only for Closedhand's.
test('begun in a chat app, the hello greets them by the name the introductions did, above the question waiting there', async () => {
  const res = await helloRoute({ profiles: [{ id: 'owner', display_name: 'Mira Okafor', settings: { onboarding_step: 'names', onboarding_greeted: 'Mimi', onboarding_asked: '**What would you like to call me?**' } }] });
  assert.equal(res.body.name, 'Mimi');
  assert.deepEqual(JSON.parse(JSON.stringify(res.body.ask)), { hello: false, question: '**What would you like to call me?**' });
});

test('before anything is read or linked, the hello still answers', async () => {
  const res = await helloRoute({});
  assert.deepEqual(JSON.parse(JSON.stringify(res.body)), { name: null, read: { mail: 0, events: 0, whatsapp: 0 }, url: null,
    ask: { hello: true, question: '**What should I call you, and what would you like to call me?**', line: 'Hello. **What should I call you, and what would you like to call me?**' } });
});

function motion(still) {
  const ctx = { setTimeout, clearTimeout, Promise, Intl, Math, Number, String, performance: { now: () => Date.now() },
    matchMedia: () => ({ matches: still }),
    requestAnimationFrame: (fn) => setTimeout(() => fn(Date.now()), 1), cancelAnimationFrame: clearTimeout };
  ctx.window = ctx;
  vm.runInNewContext(read('webapp/public/text-motion.js'), ctx);
  return ctx.TextMotion;
}
const format = (n) => new Intl.NumberFormat().format(n);

test('with reduced motion, each effect shows its final text at once', async () => {
  const M = motion(true), el = { textContent: '', setAttribute() {} };
  await M.type(el, 'Hello, Mira.');
  assert.equal(el.textContent, 'Hello, Mira.');
  M.roll(el, 1284);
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
  // Everyone answers here, a chat app linked or not (2026-12-06: a welcome
  // pointing to WhatsApp left the computer nothing to do): the answer goes
  // to the web chat, carried in this tab and never in the address, and the
  // conversation says where else it can be had (lib/onboarding.js closingLine).
  assert.match(setup, /<form class="hello-say" id="hello-say">/);
  assert.doesNotMatch(setup, /hello-go|hello-web|wa\.me|carry on there/);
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

test('setup runs on rails: what Closedhand is finishing never holds the way, the step to do always comes into view, and skip is the whole step\'s', () => {
  const setup = read('webapp/views/setup.html');
  // The included models getting ready stay unfolded, and the next thing the
  // person can do opens: chat apps after the personal URL, while they finish.
  assert.match(setup, /var waiting = s\.key === "model" && !s\.done && included\(\) && \(state\.modelIncluded === "pending" \|\| includedRetrying\);/);
  assert.match(setup, /if \(!next && !s\.done && !skips\[s\.key\] && !waiting\) next = s;/);
  assert.match(setup, /\.step\.is-next \.card-body, \.step\.is-open \.card-body, \.step\.is-waiting \.card-body \{ display: block; \}/);
  // Whenever the step to do changes it comes into view, above as well as
  // below (Models needing the person after a claim that brought no key).
  assert.match(setup, /if \(nextKey && nextKey !== lastNextKey && !\(firstLoad && location\.hash\)\) bringIntoView\(\$\("#step-" \+ nextKey\), nextKey === neededAgain\);/);
  // Only once the person is looking: the way moved on behind closedhand.com's
  // claim window and left Models needed again off screen (2026-12-06).
  // A finished step needed again is led back to: the page travels first,
  // and the step opens and lights up on arrival.
  assert.match(setup, /if \(!s\.done && lastDone\[s\.key\] === true\) neededAgain = s\.key;/);
  assert.match(setup, /if \(held\) return;\n\s+whenLooking\(function \(\) \{/);
  assert.match(setup, /if \(goBack\) \{\n\s+\$\("#step-" \+ next\.key\)\.classList\.add\("is-coming"\);/);
  assert.match(setup, /document\.body\.style\.minHeight = tallBefore \+ "px";/, "the page holds its height, so nothing drags the person up first");
  assert.match(setup, /\.step\.is-coming:not\(\.folding\) \.card-body \{ display: none; \}/);
  assert.match(setup, /t\.li\.classList\.remove\("is-coming"\);\n\s+if \(bodyShown\(t\.li\)\) fold\(t\.li, true\);/);
  assert.doesNotMatch(setup, /STEP_ORDER\.indexOf\(nextKey\) > STEP_ORDER\.indexOf\(lastNextKey\)/, 'never only downwards');
  // Its dot breathes, and only its: the eye finds the one thing to do.
  assert.match(setup, /\.step\.is-next \.node \{ border-color: var\(--accent\); animation: nextnode 2\.2s ease-in-out infinite; \}/);
  assert.equal((setup.match(/animation: nextnode/g) || []).length, 1);
  // Setup's last stop is in view from the start: Closedhand itself. Ready
  // once the required steps are, it is the way on past a chat app too.
  assert.match(setup, /<h2>Say hello to Closedhand<\/h2>/);
  assert.match(setup, /"Finish these steps and Closedhand introduces itself\."/);
  assert.match(setup, /\$\("#end-go"\)\.hidden = !requiredDone;/);
  assert.match(setup, /end\.hidden = complete;/, 'then the card at the top is the way in');
  assert.doesNotMatch(setup, /Skip step|step-foot/);
  assert.doesNotMatch(setup, /Changed my mind/);
  assert.match(setup, /skips\.chat = true;\n\s+saveSkips\(\);\n\s+\$\(\"#step-chat\"\)\.classList\.remove\(\"is-open\"\);/);
  assert.match(setup, /if \(li\.classList\.contains\("is-skipped"\)\) return unskip\(li\);/);
});

test('a claim that brought no model key: Models says so, offers the subscription first, and setup asks closedhand.com again', () => {
  const setup = read('webapp/views/setup.html');
  const state = read('webapp/setup-state.js');
  // "none" only when closedhand.com says the account has no plan; a plan
  // running with no key here is the key still to come (test-included-ai.js).
  assert.match(state, /modelIncluded = !plan \? "pending" : require\("\.\/included-ai"\)\.LIVE_PLANS\.includes\(plan\) \? "failed" : "none";/);
  // The key a claim brings is kept before the claim answers, so setup never
  // sees a claim without the key it brought.
  const registration = read('webapp/phone-registration.js');
  assert.match(registration, /if \(included\) await require\('\.\/included-ai-setup'\)\.receive\(included\)/);
  assert.equal((registration.match(/const data = await withIncludedAi\(await call\(/g) || []).length, 3);
  // It says why Closedhand Abliterated, shown as chosen until the claim, now needs a choice.
  assert.match(setup, /<a class="cta" id="model-none-get" href="https:\/\/closedhand\.com\/subscribe" target="_blank" rel="noopener">Start 7 day free trial<\/a>[\s\S]{0,420}<p class="quiet-links"><a href="#" id="model-none-own">Use your own LLM provider instead<\/a>/);
  assert.match(setup, /trial = state\.freeTrialToCome[\s\S]{0,120}#model-none-had"\)\.hidden = trial;[\s\S]{0,80}trial \? "Start 7 day free trial" : "Subscribe"/);
  assert.match(setup, /function included\(\) \{ return !!\(lastState && lastState\.modelIncluded && lastState\.modelIncluded !== "none"\) && !ownAccount; \}/);
  assert.match(server, /if \(state\.includedKeyMissing && Date\.now\(\) - noKeyAskedAt > 20 \* 1000\) \{\n\s+noKeyAskedAt = Date\.now\(\);\n\s+require\("\.\/included-ai-setup"\)\.refresh\(\)/);
});

test('This Mac is no step of its own: the hello opens Closedhand\'s menu on this Mac and says what for', () => {
  const setup = read('webapp/views/setup.html');
  assert.doesNotMatch(setup, /data-step="mac"|MAC_ALLOWS|renderMac|bridge\/status/);
  assert.match(setup, /<p class="hello-part hello-line" id="hello-mac" hidden>In the menu now open at the top of your screen, switch on what Closedhand can use on this Mac\.<\/p>/);
  assert.match(setup, /if \(onThisMac && lastState && \(lastState\.desktop \|\| lastState\.pc\)\) \{\n\s+if \(lastState\.pc\) \$\("#hello-mac"\)\.textContent = "In the menu now open by the clock, switch on what Closedhand can use on this PC\.";\n\s+var menu = await openMacMenu\(\);\n\s+if \(menu && menu\.opened && !gone\(\)\) \{ show\(\$\("#hello-mac"\)\); pointToMenu\(\$\("#hello-mac"\)\); letMenuLineGo\(\$\("#hello-mac"\)\); await pause\(1200\); \}\n\s+\}\n\s+if \(gone\(\)\) return;\n\s+stage = 2; showAsk\(\);\n\s+show\(\$\("#hello-next"\)\);/);
  // An arrow points the general way to the menu: short, from the line's end
  // into the empty margin, never across the words; its angle from where the
  // line sits on the screen, up to the right of the menu bar, never further
  // left than straight up; kept away where the margin is too narrow; motion
  // stilled for reduced motion.
  assert.match(setup, /var r = words\.getBoundingClientRect\(\), x0 = r\.right \+ 20, y0 = r\.top \+ r\.height \/ 2;/);
  assert.match(setup, /var ty = top \+ \(scr\.availHeight \|\| scr\.height \|\| window\.innerHeight\) \* \(down \? 0\.75 : 0\.3\) - /, "aimed at the menu's middle, not the bar; on a PC, down to it by the clock");
  assert.match(setup, /var a = down \? Math\.min\(0\.7, Math\.max\(0\.3, Math\.atan2\(ty, tx\)\)\) : Math\.max\(-0\.7, Math\.min\(-0\.3, Math\.atan2\(ty, tx\)\)\);\n\s+var len = Math\.min\(150, [^\n]+\n\s+svg\.style\.display = len < 90 \? "none" : "";/);
  // Its head is one solid point, never two strokes meeting (2026-12-06: "no point on the end").
  assert.match(setup, /var head = "M" \+ f\(tip\) \+ " L" \+ f\(barbs\[0\]\)/);
  assert.match(setup, /ink\.setAttribute\("d", shaft \+ head\);/);
  const welcome = read('webapp/public/welcome.css');
  assert.match(welcome, /\.hello-arrow\.is-drawn \.paint \{ stroke-dashoffset: 0; transition: stroke-dashoffset 1\.2s/);
  assert.match(welcome, /@media \(prefers-reduced-motion: reduce\) \{ \.hello-arrow \.paint, \.hello-arrow \.paint\.head \{ transition: none !important; \} \}/);
  // Read, the line and arrow go by themselves, slowly (2026-12-06): the
  // arrow lifts off from its tail into the menu, the line fades, and the
  // rest glides back to the middle. Never quickly: half a minute first.
  assert.match(setup, /var MENU_LINE_MS = 30000;/);
  assert.match(setup, /arrow\.classList\.add\("is-going"\)/);
  assert.match(setup, /setTimeout\(function \(\) \{ line\.classList\.remove\("is-in"\); \}, still \? 0 : 600\);\n\s+setTimeout\(function \(\) \{ if \(!gone\(\)\) settle\(line, true\); \}, still \? 0 : 1600\);\n\s+\}, MENU_LINE_MS\);/);
  assert.match(welcome, /\.hello-arrow\.is-going \.paint \{ stroke-dashoffset: -1; transition: stroke-dashoffset 1\.4s/);
  assert.doesNotMatch(welcome, /\.hello-arrow[^{]*\{[^}]*infinite/, 'drawn once, never on a loop');
  // The server sends it only for a page on this Mac, and the Mac only opens
  // it, for a server that proved itself.
  assert.match(server, /app\.post\("\/api\/setup\/mac-menu", async \(req, res\) => \{\n\s+if \(!\(await requireSetupAccess\(req, res\)\)\) return;\n\s+if \(!\(process\.env\.CLOSEDHAND_DESKTOP \|\| process\.env\.CLOSEDHAND_WINDOWS_APP\) \|\| !addressedLocally\(req\)\) return res\.json\(\{ opened: false \}\);/);
  const swift = read('bridge-app/Sources/BridgeManager.swift');
  assert.match(swift, /case "show_menu":\n(\s+\/\/.*\n)+\s+guard serverProven, isConnected else \{ return \}\n\s+Task \{ @MainActor in MenuPanel\.open\(\) \}/);
  // Already open, it stays open: a second call never closes it.
  assert.match(read('bridge-app/Sources/Bridges/MenuPanel.swift'), /if windows\.contains\(where: \{ \$0\.isVisible && String\(describing: type\(of: \$0\)\)\.contains\("MenuBarExtraWindow"\) \}\) \{ return \}/);
});

test('macOS asks about this Mac\'s calendar once mail connects in setup, on the tab being looked at, as step 4 said beside the sign-in, and never from a read', () => {
  const setup = read('webapp/views/setup.html');
  // Said before signing in, beside each sign-in, only where macOS would ask (2026-12-06: the popup came with no warning in view).
  // Google's and Microsoft's alike: numbered steps, what to press in bold.
  const next = `<li class="mac-calendar-next" hidden>Your Mac will then ask if Closedhand can see this Mac's calendar. Click <strong>Allow</strong>.</li>`;
  assert.ok(setup.includes(`<li>On Google's last screen, tick <strong>Select all</strong>.</li>\n              ${next}`), 'Google: two numbered steps');
  assert.ok(setup.includes(`<li>Enter this code on Microsoft's page, then choose the account you want Closedhand to use for mail, calendar and OneDrive.</li>\n                ${next}`), 'Microsoft: the same');
  assert.equal((setup.match(/<ol class="note steps-after">/g) || []).length, 2);
  assert.ok(setup.includes('>Or set up your own Google connection (takes longer)</a>') && setup.includes('>Or set up your own Microsoft connection (takes longer)</a>'), 'the own way said alike for both');
  assert.doesNotMatch(setup, /id="mac-calendar-ask"/, 'no second line in step 5');
  assert.match(setup, /if \(accountDone\) askMacCalendar\(\); else sayMacCalendarNext\(\);/);
  assert.match(setup, /macCalendar\(\{ check: true \}\)\.then\(function \(a\) \{\n\s+if \(a && a\.wouldAsk\) \$all\("\.mac-calendar-next"\)\.forEach/);
  assert.match(setup, /if \(macCalendarAsked \|\| !onThisMac \|\| !\(lastState && lastState\.desktop\)\) return;/);
  // Google's sign-in comes back as a new setup tab: the hidden one waits.
  assert.match(setup, /var looking = function \(\) \{ return !document\.hidden && document\.hasFocus\(\); \};/);
  // Only when macOS would ask, a moment after the person is back.
  assert.match(setup, /macCalendar\(\{ check: true \}\)\.then\(function \(a\) \{\n\s+if \(!a \|\| !a\.wouldAsk\) return;\n\s+setTimeout\(function \(\) \{ macCalendar\(\{\}\); \}, 2000\);/);
  assert.match(server, /app\.post\("\/api\/setup\/mac-calendar", async \(req, res\) => \{\n\s+if \(!\(await requireSetupAccess\(req, res\)\)\) return;\n\s+if \(!process\.env\.CLOSEDHAND_DESKTOP \|\| !addressedLocally\(req\)\) return res\.json\(\{ asked: false \}\);/);
  assert.match(server, /params: check \? \{ check: true \} : \{\}/);
  const swift = read('bridge-app/Sources/BridgeManager.swift');
  assert.match(swift, /case "permission\.calendar":\n(\s+\/\/.*\n)+\s+let wouldAsk = MacPermission\.calendar\.state == \.notAsked\n\s+if params\["check"\] as\? Bool == true \{ return \["wouldAsk": wouldAsk\] \}\n\s+guard wouldAsk else \{ return \["asked": false\] \}\n\s+let yes = \(try\? await EKEventStore\(\)\.requestFullAccessToEvents\(\)\) \?\? false\n\s+await MainActor\.run \{ shareCalendar = yes \}/, "the answer sets the menu's Calendar switch");
  // A Mac app's switch nobody has set starts as macOS has it, so turning it
  // on is the yes (2026-12-06: all started on, each with what to do under it).
  for (const [key, permission] of [["shareCalendar", "calendar"], ["shareReminders", "reminders"], ["shareContacts", "contacts"], ["shareScreen", "screen"]]) {
    assert.match(swift, new RegExp(`${key} = kept\\("${key}", MacPermission\\.${permission}\\.state == \\.allowed\\)`));
  }
  assert.match(swift, /shareNotes = kept\("shareNotes", false\)/);
  assert.doesNotMatch(swift, /== nil \? true : defaults\.bool/);
  // Bridge's own onboarding asks macOS for everything at once; the switches then follow its answers.
  assert.match(read('bridge-app/Sources/OnboardingView.swift'), /private func completeOnboarding\(\) \{\n\s+BridgeManager\.shared\.takeOnboardingAnswers\(\)/);
  // A read never asks: never asked reads as not allowed, with what to do.
  assert.match(swift, /if let permission = needs\(action\), permission\.state != \.allowed \{ return \["error": permission\.missing\] \}/);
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

test("the setup page has one way into Closedhand: the last stop until the hello, the banner once a chat app is left for later, the All set card in its place once all are done, and no footer", () => {
  const setup = fs.readFileSync(path.join(__dirname, "..", "webapp", "views", "setup.html"), "utf8");
  assert.doesNotMatch(setup, /welcome-replay|See the welcome again|footer-open|self-host edition|<footer>/);
  assert.ok(setup.indexOf('id="finish"') < setup.indexOf('class="summary"'), "the All set card sits where the banner does");
  assert.match(setup, /\$\("#ready-banner"\)\.classList\.toggle\("is-on", requiredDone && doneCount !== steps\.length && !!skips\.chat\);/);
  assert.match(setup, /home\.textContent = document\.documentElement\.dataset\.host === "railway"\n\s*\? "Closedhand runs day and night on your Railway server\."/);
});

test('saying hello back sits right under the hello, the one thing to do, and still arrives last', () => {
  const setup = read('webapp/views/setup.html');
  const at = (id) => setup.indexOf(`id="${id}"`);
  assert.ok(at('hello-read') < at('hello-next') && at('hello-next') < at('hello-where') && at('hello-where') < at('hello-mac'), 'under what Closedhand learned, above the address and the Mac line');
  // Arrives after the Mac's menu has opened (that takes the keyboard), and
  // what is already there glides to make room rather than jumping.
  assert.match(setup, /letMenuLineGo\(\$\("#hello-mac"\)\); await pause\(1200\); \}\n\s+\}\n\s+if \(gone\(\)\) return;\n\s+stage = 2; showAsk\(\);\n\s+show\(\$\("#hello-next"\)\);/);
  assert.match(setup, /k\.animate\(\[\{ translate: "0 " \+ moved \+ "px" \}, \{ translate: "0 0" \}\]/);
  // Its place opens only as it arrives: no empty gap under the hello before.
  assert.match(read('webapp/public/welcome.css'), /\.hello-next\[hidden\] \{ display: none; \}/);
});

// 2026-12-09: the box said "Say hello back" while Closedhand's first question
// had gone to WhatsApp, and a keyboard slip typed in it became Closedhand's
// name. The hello asks that question above the box, in the words the
// conversation keeps; begun in a chat app, the question waiting there; done,
// the box says hello.
test("the hello asks Closedhand's first question above the box, in the words the conversation keeps", async () => {
  const { helloLine } = require('../lib/onboarding');
  for (const [records, name] of [[{ profiles: [{ id: 'owner', display_name: 'Mira Okafor', settings: {} }] }, 'Mira'], [{}, null]]) {
    const res = await helloRoute(records);
    assert.equal(res.body.ask.hello, true);
    assert.equal(res.body.ask.line, helloLine(name).line, 'the conversation keeps what the hello showed');
    assert.ok(res.body.ask.line.endsWith(res.body.ask.question));
  }
  const setup = read('webapp/views/setup.html');
  assert.ok(setup.indexOf('id="hello-ask"') < setup.indexOf('id="hello-say"'), 'above the box');
  assert.match(setup, /"Your answer…" : "Say hello back…"/);
  assert.match(setup, /sessionStorage\.setItem\("ch-first-hello", JSON\.stringify\(\{ name: latest\.name \|\| null, line: ask\.line \}\)\)/);
  // The web chat shows it above the answer and sends only the name with it;
  // Closedhand writes its own words of the question (lib/web-chat-ws.js).
  const index = read('webapp/views/index.html');
  assert.match(index, /if \(hello\) addMessage\(hello\.line, 'bot', null, new Date\(\)\.toISOString\(\)\);/);
  assert.match(index, /if \(hello\) payload\.hello = \{ name: hello\.name \|\| null \};/);
  // Closedhand restarted under the hello (turning on Full Disk Access does):
  // a new conversation in the web chat asks the question waiting, and the
  // answer carries it as setup's box does.
  assert.match(index, /askSetupQuestion\(!!data && !\(data\.chat && Number\(data\.chat\.message_count\) > 0\)\);/);
  assert.match(index, /if \(!ask \|\| !ask\.hello \|\| typeof ask\.line !== 'string' \|\| hasMessages \|\| _firstHello\) return;\n\s+_firstHello = \{ name: d\.name \|\| null, line: ask\.line \};/);
  // WhatsApp linked during setup leaves the question to the hello, and so
  // does WhatsApp linked after the required steps while the hello is to come.
  const wa = read('lib/platforms/whatsapp-linked.js');
  assert.match(wa, /let fromSetup = !!\(row\.metadata\.holdNote \|\| row\.metadata\.inSetup\);/);
  assert.match(wa, /if \(!fromSetup && !ctx\.store\.facts\["_onboarded"\] && !settings\.onboarding_step\n\s+&& String\(await require\("\.\.\/config"\)\.getConf\("SETUP_GREETED"\)\) !== "1"\) \{\n\s+await updateConnMeta\(\{ inSetup: true \}\);\n\s+fromSetup = true;\n\s+\}\n\s+if \(fromSetup && !settings\.onboarding_step && !ctx\.store\.facts\["_onboarded"\]\) return;/);
});
