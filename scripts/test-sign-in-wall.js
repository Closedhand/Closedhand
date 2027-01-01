// A sign-in page in the sandbox browser: the tool's own result tells the
// model to ask the person to sign in there, with the link, before anything else.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const cfgPath = require.resolve('../lib/config');
require.cache[cfgPath] = { id: cfgPath, filename: cfgPath, loaded: true, exports: { dashboardBase: async () => 'https://bright-river-12.closedhand.ai' } };
const vm = require('node:vm');
const { isSignInPage, signInNote, signInQuestion, signInAnswer, openForPerson, reopenedReply, seenSignedIn, watchSignIn } = require('../lib/sign-in-wall');

test('sign-in pages are recognised, ordinary pages are not', () => {
  assert.equal(isSignInPage({ url: 'https://accounts.google.com/v3/signin/identifier?continue=https://www.google.com/maps/reserve/bookings', title: 'Sign in - Google Accounts' }), true);
  assert.equal(isSignInPage({ url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize' }), true);
  assert.equal(isSignInPage({ url: 'https://shop.example.com/account/login?next=/orders' }), true);
  assert.equal(isSignInPage({ url: 'https://example.com/', title: 'Log in to Example' }), true);
  assert.equal(isSignInPage({ url: 'https://www.google.com/maps/reserve/dine?m=x', title: 'Reserve with Google' }), false);
  assert.equal(isSignInPage({ url: 'https://shop.example.com/', title: 'Example', confirm_step: true }), true, 'a step confirming it is them, a passkey or where to send a code, on any address');
  assert.equal(isSignInPage({ url: 'https://blog.example.com/how-to-login-safely', title: 'Ten tips' }), false);
  assert.equal(isSignInPage({}), false);
  // A step on the way in is still signing in: a robot check after the
  // password sat at an address of its own and read as signed in.
  assert.equal(isSignInPage({ url: 'https://www.social.example.com/auth_platform/recaptcha/?apc=x', title: 'Social' }), true);
  assert.equal(isSignInPage({ url: 'https://shop.example.com/account/verify?t=1' }), true);
  assert.equal(isSignInPage({ url: 'https://shop.example.com/auth/' }), true);
  assert.equal(isSignInPage({ url: 'https://blog.example.com/authors/sam', title: 'Sam' }), false, 'a word that starts like one is not one');
  assert.equal(isSignInPage({ url: 'https://www.social.example.com/direct/inbox/', title: 'Inbox' }), false);
  // What made it one, for the log: a page seen signed in seconds later had
  // read as a sign-in again and again, and nothing said why (2026-12-09).
  const { signInReason } = require('../lib/sign-in-wall');
  assert.equal(signInReason({ url: 'https://www.instagram.com/', password_box: true }), 'a password box');
  assert.equal(signInReason({ url: 'https://shop.example.com/', confirm_step: true }), 'a step confirming it is them');
  assert.equal(signInReason({ url: 'https://shop.example.com/account/login?next=/orders' }), 'a sign-in address (/account/login)');
  assert.equal(signInReason({ url: 'https://example.com/', title: 'Log in to Example' }), 'a sign-in title (Log in to Example)');
  assert.equal(signInReason({ url: 'https://www.instagram.com/', title: 'Instagram' }), null);
});

test('a page asking for a password is a sign-in page whatever its address says, and every browser step reports one', () => {
  // Instagram signed out: its home page is the sign-in form.
  assert.equal(isSignInPage({ url: 'https://www.instagram.com/', title: 'Instagram', password_box: true }), true);
  assert.equal(isSignInPage({ url: 'https://www.instagram.com/', title: 'Instagram' }), false);
  const helper = fs.readFileSync(path.join(__dirname, '../sandbox-image/agent/browser_helper.py'), 'utf8');
  const where = helper.slice(helper.indexOf('def _where('), helper.indexOf('\n\n\n', helper.indexOf('def _where(')));
  assert.match(where, /out\.update\(_asks_person\(page\)\)/);
  // A code sent to them, or a robot check, after the password: Instagram's
  // were at neither a sign-in address nor title (2026-12-09).
  assert.equal(isSignInPage({ url: 'https://www.instagram.com/accounts/onetap/', title: 'Instagram', code_box: true }), true);
  assert.equal(isSignInPage({ url: 'https://news.example.org/story', title: 'Story', robot_check: true }), false, 'a robot check alone is a check for bots, not a sign-in');
  assert.equal(isSignInPage({ url: 'https://www.instagram.com/challenge/action/AXG/', title: 'Instagram' }), true);
  assert.equal(isSignInPage({ url: 'https://www.facebook.com/checkpoint/?next', title: 'Facebook' }), true);
  assert.equal(isSignInPage({ url: 'https://www.instagram.com/', title: 'Instagram', offers_sign_in: true }), false, 'offering "Sign in" is not asking for it');
});

// What the page asks of the person, as browser_helper.py reads it on the page.
test('the page is read for a password, a code, a robot check and a "Sign in" button, only where shown', () => {
  let parseHTML;
  try { ({ parseHTML } = require('linkedom')); } catch { return; } // the Page reader step has it
  const helper = fs.readFileSync(path.join(__dirname, '../sandbox-image/agent/browser_helper.py'), 'utf8');
  const js = helper.match(/_ASKS_PERSON_JS = """([\s\S]*?)"""/)[1];
  const read = (html, hidden = [], pathname = '/') => {
    const { document, window } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
    window.Element.prototype.getBoundingClientRect = function () { const off = hidden.some((s) => this.matches(s)); return { width: off ? 0 : 10, height: off ? 0 : 10 }; };
    return { ...vm.runInNewContext(`(${js})()`, { document, location: { pathname } }) };
  };
  assert.deepEqual(read('<input type="password">'), { password: true, code: false, robot: false, offers: false, confirm: false });
  assert.equal(read('<input autocomplete="one-time-code">').code, true);
  assert.equal(read('<input name="verificationCode" inputmode="numeric">').code, true);
  assert.equal(read('<input name="otp">').code, true);
  assert.equal(read('<input id="verifyOtp">').code, true);
  assert.equal(read('<input name="promo_code">').code, false, 'a promo code is not one sent to them');
  assert.equal(read('<input name="security_code">').code, false, "a card's security code is Closedhand's to fill");
  assert.equal(read('<input name="mfa_verification_code" autocomplete="cc-csc">').code, false, 'nor anything a card form asks');
  assert.equal(read('<input name="confirmation_code">').code, false, "a booking's reference");
  assert.equal(read('<input name="footprint">').code, false);
  assert.equal(read('<input name="postcode">').code, false);
  assert.equal(read('<iframe src="https://www.google.com/recaptcha/api2/anchor?k=x"></iframe>').robot, true);
  assert.equal(read('<iframe src="https://challenges.cloudflare.com/x"></iframe>').robot, true);
  // Any robot check, by its frame, its box or its address; never the
  // invisible check's badge that sits in the corner of ordinary pages.
  assert.equal(read('<iframe src="https://www.fbsbx.com/captcha/recaptcha/iframe/?x=1"></iframe>').robot, true);
  assert.equal(read('<div class="g-recaptcha"></div>').robot, true);
  assert.equal(read('<p>Checking</p>', [], '/auth_platform/recaptcha/').robot, true);
  assert.equal(read('<div class="grecaptcha-badge"><iframe src="https://www.google.com/recaptcha/api2/anchor?k=x&size=invisible"></iframe></div>').robot, false);
  assert.equal(read('<p>Inbox</p>', [], '/direct/inbox/').robot, false);
  assert.equal(read('<p>Just a moment</p>', [], '/cdn-cgi/challenge-platform/h/b/').robot, true);
  // Instagram's choice of ways to send a code, at /auth_platform/challengepicker/,
  // read as a robot check by its address, so nothing was chosen or said (2026-12-10).
  const picker = read("<h2>Choose a way to confirm it’s you</h2><div role=\"radio\">Email</div><div role=\"radio\">WhatsApp</div><button>Continue</button>", [], '/auth_platform/challengepicker/');
  assert.deepEqual([picker.robot, picker.confirm], [false, true], 'a choice of ways, with a curly apostrophe, is a step confirming it is them');
  assert.equal(read('<header><a href="/login">Log in</a></header>').offers, true);
  assert.equal(read('<button>Sign in or sign up</button>').offers, true);
  assert.equal(read('<a href="/help/signing-in">Trouble signing in?</a>').offers, false);
  assert.equal(read('<input type="password" class="x">', ['.x']).password, false, 'only what is shown');
  // A step confirming it is them, on any site: a passkey asked for, or where to send a code.
  assert.equal(read("<h2>Use your passkey to confirm it's you</h2><button>Try again</button><button>Try another way</button>").confirm, true);
  assert.equal(read("<h2>Choose a way to confirm it's you</h2><label><input type=\"radio\" name=\"m\"> WhatsApp</label><label><input type=\"radio\" name=\"m\"> Email</label><button>Continue</button>").confirm, true);
  assert.equal(read('<h2>Passkeys</h2><p>Sign in with a passkey on your devices.</p><button>Add a passkey</button>').confirm, false, 'a settings page about passkeys is not a sign-in');
});

test('the note asks the person to sign in, links where, and rules out the workarounds', async () => {
  const note = await signInNote({ url: 'https://accounts.google.com/v3/signin/identifier' });
  assert.match(note, /accounts\.google\.com/);
  assert.match(note, /https:\/\/bright-river-12\.closedhand\.ai\/#sandbox/);
  assert.match(note, /Offer this before any other way round it/);
  assert.match(note, /Never type their details, and never look for another way past the sign-in/);
});

test('the browser tool attaches the note on each of its return paths, and says so up front', () => {
  const handlers = fs.readFileSync(path.join(__dirname, '..', 'lib', 'tools', 'handlers.js'), 'utf8');
  assert.equal((handlers.match(/await signInFound\(/g) || []).length, 3);
  assert.equal((handlers.match(/await signInFound\([^;]*wall\.signInReason\(/g) || []).length, 3, "each says why the page reads as a sign-in");
  assert.match(handlers, /console\.log\(`\[sign-in\] \$\{require\("\.\.\/sign-in-wall"\)\.siteOf\(page\.url\) \|\| "a page"\} reads as a sign-in page: \$\{why \|\| "unsaid"\}`\);/);
  // Whichever browser found it, the page is handed over the one way, cleared
  // of what is in the way (an Instagram cookie dialog once covered it).
  assert.match(handlers, /const opened = await wall\.openForPerson\(userId, page\.url\);\n\s+return \{ sign_in_needed: await wall\.signInNote\(page, \{ opened \}\), sign_in_site: wall\.siteOf\(page\.url\), sign_in_url: page\.url, sign_in_opened: opened \};/, "the page waits in the visible browser, where the person signs in, and is said to be there only when it is");
  assert.doesNotMatch(handlers, /engine === "headless" \? await wall\.openForPerson/, "never assumed open without asking the browser");
  const defs = fs.readFileSync(path.join(__dirname, '..', 'lib', 'tools', 'definitions.js'), 'utf8');
  assert.match(defs, /A page that asks to sign in means the person signs in there themselves, once, on the sandbox computer/);
  // The site the person signs in to is worked where they signed in from then on.
  assert.match(handlers, /const wall = require\("\.\.\/sign-in-wall"\), engines = require\("\.\.\/browse-engine"\);\n\s+engines\.moveToVisible\(userId, engines\.hostOf\(page\.url\)\);\n\s+const opened = /);
  const engines = require('../lib/browse-engine');
  engines._reset();
  assert.equal(engines.choose('u-sign', { url: 'https://claims.example.com/login' }), 'headless');
  engines.moveToVisible('u-sign', engines.hostOf('https://claims.example.com/login'));
  assert.equal(engines.choose('u-sign', { url: 'https://claims.example.com/claim' }), 'visible', 'after the sign-in, the same site stays visible');
  assert.equal(engines.choose('u-sign', { url: 'https://news.example.org/' }), 'headless', 'other sites are read hidden as before');
  engines._reset();
  const agents = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agents.js'), 'utf8');
  assert.match(agents, /the job stops and asks them to, as the first way forward, and you carry on once they have/);
});

test('a job stopped on a sign-in page asks with the link, and understands done, no and not yet', async () => {
  const q = await signInQuestion('shop.example.com');
  assert.equal(q, "shop.example.com needs you signed in before I can carry on. Sign in on [Closedhand's sandbox computer](https://bright-river-12.closedhand.ai/#sandbox), where its sign-in page is open. It stays signed in for next time. I'll carry on as soon as I see you're in, or tell me when you are.");
  for (const t of ['done', 'Done!', 'signed in', "I've logged in now", 'ok']) assert.equal(signInAnswer(t), 'done', t);
  for (const t of ['no', 'skip it', "I can't", 'not now']) assert.equal(signInAnswer(t), 'no', t);
  for (const t of ['not yet', 'one sec', 'hold on, still signing in']) assert.equal(signInAnswer(t), 'wait', t);
  for (const t of ['what time is it in Testford?', 'thanks']) assert.equal(signInAnswer(t), null, t);
  // A longer reply that says it plainly carries the job on, and one that says otherwise does not.
  for (const t of ["I've signed in there now. Should I keep the screen open while you finish?", "logged in now, carry on and let me know when it has gone through", "ok signed in now, the code arrived by text"]) assert.equal(signInAnswer(t), 'done', t);
  for (const t of ["I haven't signed in yet, I'll do it later tonight when I'm home", "I can't sign in, it keeps asking for a code I don't have", "what does it want me to sign in to exactly, the Google account or the other one?"]) assert.equal(signInAnswer(t), null, t);
});

function loadConfirmation(pendings, wall = require('../lib/sign-in-wall')) {
  const conversation = [], resumed = [], ctx = { openQuestions: Object.fromEntries(Object.entries(pendings).map(([u, q]) => [u, [q]])) };
  const stub = new Proxy({}, { get: () => () => {} });
  const deps = {
    "./project-rules": require("../lib/project-rules"), "./open-questions": require("../lib/open-questions"),
    './context': ctx, './storage': { saveStore() {} }, './conversation': { getConversation: () => conversation },
    './tools/handlers': stub, './mcp': stub, './spend-guard': { ledgerUpdate: async () => {} }, './messaging': { sendTyping() {} },
    './confirmation-lifetime': require('../lib/confirmation-lifetime'), './sign-in-wall': wall,
    './agents': { resumeAgentAfterConfirmation: async (p, approved) => { resumed.push(approved); return approved ? 'Thanks, carrying on.' : "OK, I'll carry on without it."; } },
  };
  const context = { module: { exports: {} }, console, Date, require: (name) => { if (name === "./japanese-answer") return require("../lib/japanese-answer"); if (!(name in deps)) throw Error(name); return deps[name]; } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'lib', 'confirmation.js'), 'utf8'), context);
  return { ...context.module.exports, ctx, conversation, resumed };
}

test('a reply to the sign-in question carries the job on, keeps it waiting, or is a new message', async () => {
  const waiting = () => ({ u1: { isAgent: true, kind: 'sign_in', site: 'shop.example.com', taskId: 't1', pausedAt: Date.now() } });
  let c = loadConfirmation(waiting());
  assert.equal(await c.handleConfirmation('u1', 'chat', 'not yet'), "OK, I'll wait, and carry on as soon as you're in.");
  assert.equal(c.ctx.openQuestions.u1.length, 1, 'still waiting');
  assert.equal(await c.handleConfirmation('u1', 'chat', 'signed in'), 'Thanks, carrying on.');
  assert.deepEqual(c.resumed, [true]);
  assert.deepEqual(c.ctx.openQuestions.u1, []);
  assert.equal(c.conversation.at(-2).content, 'signed in', "the person's own words are kept");
  c = loadConfirmation(waiting());
  assert.equal(await c.handleConfirmation('u1', 'chat', 'skip it'), "OK, I'll carry on without it.");
  assert.deepEqual(c.resumed, [false]);
  c = loadConfirmation(waiting());
  assert.equal(await c.handleConfirmation('u1', 'chat', 'what time is it in Testford?'), false, 'anything else is a new message');
  // Carried on past it hours ago: only words about the page are its own.
  const passed = waiting(); passed.u1.passed = true;
  c = loadConfirmation(passed);
  for (const t of ["Here is the email where they changed the order. Not sure why you couldn't see it", "it isn't there", "I can't see it"]) assert.equal(c.routeAnswer('u1', 'chat', t, 'web')?.kind, null, t);
  assert.equal(c.routeAnswer('u1', 'chat', "the sign-in page isn't open", 'web').kind, 'sign_in');
});

// The agent once read "today" off the server's clock (UTC) while the person's
// day had already turned, and called the booking page's correct "Today" a trap.
test('every prompt that tells a model the date uses the person\'s own clock', () => {
  const lib = path.join(__dirname, '..', 'lib');
  const files = fs.readdirSync(lib).filter((f) => f.endsWith('.js')).map((f) => [f, fs.readFileSync(path.join(lib, f), 'utf8')]);
  for (const [f, src] of files) {
    assert.doesNotMatch(src, /Today is \$\{new Date\(/, f);
    assert.doesNotMatch(src, /Today is \$\{today\}/, f);
  }
  for (const f of ['agents.js', 'projects.js', 'onboarding.js']) {
    assert.match(fs.readFileSync(path.join(lib, f), 'utf8'), /currentTimeContext\(/, f);
  }
});

// A job told the person "it's open on the page" when the visible browser had
// not opened it; they looked, saw nothing, said so, and the job was dropped
// as if they had moved on.
test('the page is said to be open only when the visible browser says it is', async () => {
  const asked = [];
  const browse = (answer) => async (body) => { asked.push(body); if (answer instanceof Error) throw answer; return answer; };
  assert.equal(await openForPerson('u1', 'https://delays.example.co.uk/login', browse({ result: { url: 'https://delays.example.co.uk/login', title: 'Sign in' } })), true);
  // Opened, and cleared of a cookie dialog or pop-up over it, waiting a
  // moment for one that is late (browser_helper.py clear).
  assert.deepEqual(asked[0], { op: 'step', engine: 'visible', step: { action: 'clear', url: 'https://delays.example.co.uk/login', wait_ms: 2000 } });
  assert.equal(await openForPerson('u1', 'https://delays.example.co.uk/login', browse({ error: 'timed out' })), false);
  assert.equal(await openForPerson('u1', 'https://delays.example.co.uk/login', browse({ result: { error: 'net::ERR_NAME_NOT_RESOLVED' } })), false);
  assert.equal(await openForPerson('u1', 'https://delays.example.co.uk/login', browse(new Error('sandbox asleep'))), false);
  assert.equal(await openForPerson('u1', null, browse({ result: {} })), false, 'no address, nothing opened');
  // Each failed answer was checked against what the browser shows, hands off.
  assert.equal(asked.length, 7);
  assert.deepEqual(asked[2], { op: 'where', engine: 'visible' });
  // 2026-12-08: the answer came too late, and the page was up all the same.
  const late = async (body) => body.op === 'where' ? { result: { tabs: [{ url: 'https://www.delays.example.co.uk/login', title: 'Sign in', password_box: true, ours: true }] } } : { error: 'timed out after 20000ms' };
  assert.equal(await openForPerson('u1', 'https://delays.example.co.uk/login', late), true);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'sign-in-wall.js'), 'utf8'), /sandboxBrowse\(userId, body, 60000\)\) \{/, 'as long as a step in the visible browser may take');

  const shut = await signInNote({ url: 'https://delays.example.co.uk/login' }, { opened: false });
  assert.match(shut, /The page could not be opened there, so tell them to go to delays\.example\.co\.uk in that browser first\./);
  assert.match(await signInNote({ url: 'https://delays.example.co.uk/login' }), /The page is open there now\./);
  const q = await signInQuestion('delays.example.co.uk', { url: 'https://delays.example.co.uk/login', opened: false });
  assert.equal(q, "delays.example.co.uk needs you signed in before I can carry on. Sign in on [Closedhand's sandbox computer](https://bright-river-12.closedhand.ai/#sandbox): go to delays.example.co.uk in its browser. It stays signed in for next time. I'll carry on as soon as I see you're in, or tell me when you are.");
  assert.doesNotMatch(q, /https:\/\/delays/, 'no address to read, only names');
});

test('"it isn\'t open" is understood: the page is opened again and the job goes on waiting', async () => {
  for (const t of ["it doesn't have it open", "you don't have the delays page open", "there's no delays page", "It's not open", "I can't see it", "I can't see the sign-in page", "can't find the page", "the sandbox browser is blank", "it's on a different page", "there is no page open on it, it is on the help page"]) assert.equal(signInAnswer(t), 'missing', t);
  for (const t of ["I don't have an account", "I don't have time for this now, do the other one instead please", "Here is the email where they changed the order. Not sure why you couldn't see it", "why couldn't it find this email?", "I can't find the invoice Dana sent"]) assert.notEqual(signInAnswer(t), 'missing', t);
  assert.equal(await reopenedReply(true, 'https://delays.example.co.uk/login'), "Sorry, it wasn't there. It's open now on [the sandbox computer](https://bright-river-12.closedhand.ai/#sandbox), and I'll carry on as soon as you're in.");
  assert.equal(await reopenedReply(false, 'https://delays.example.co.uk/login'), "I couldn't open it there myself. Go to delays.example.co.uk in the browser on [the sandbox computer](https://bright-river-12.closedhand.ai/#sandbox) and sign in, and I'll carry on as soon as you're in.");

  const opened = [];
  const wall = { ...require('../lib/sign-in-wall'), openForPerson: async (userId, url) => { opened.push(url); return true; } };
  const c = loadConfirmation({ u1: { isAgent: true, kind: 'sign_in', site: 'delays.example.co.uk', url: 'https://delays.example.co.uk/login', taskId: 't1', pausedAt: Date.now() } }, wall);
  assert.match(await c.handleConfirmation('u1', 'chat', "it doesn't have it open"), /^Sorry, it wasn't there\. It's open now/);
  assert.deepEqual(opened, ['https://delays.example.co.uk/login'], 'the page it stopped on');
  assert.equal(c.ctx.openQuestions.u1.length, 1, 'still waiting for the sign-in, never dropped');
  assert.deepEqual(c.resumed, []);
  assert.equal(await c.handleConfirmation('u1', 'chat', 'done'), 'Thanks, carrying on.');
  const older = loadConfirmation({ u1: { isAgent: true, kind: 'sign_in', site: 'delays.example.co.uk', taskId: 't1', pausedAt: Date.now() } }, wall);
  await older.handleConfirmation('u1', 'chat', "I can't see it");
  assert.equal(opened.at(-1), 'https://delays.example.co.uk', 'a question asked before the address was kept opens the site');
  const agents = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agents.js'), 'utf8');
  assert.match(agents, /signInWait = \{ site: result\.sign_in_site \|\| "", url: result\.sign_in_url \|\| null, opened: result\.sign_in_opened !== false \};/);
  assert.match(agents, /signInQuestion\(wait\.site, \{ \.\.\.wait, again, codesBy \}\)/);
  assert.match(agents, /kind: "sign_in", site: wait\.site, url: wait\.url,/);
});

// Asked to try again, the job asked the very same question, word for word,
// as if it had not heard them: a second ask for the same site in the same
// chat says where things stand, and the first wait ends with its line.
test('the same sign-in asked again says where things stand, and ends the older wait and its line', async () => {
  const first = await signInQuestion('instagram.com', { url: 'https://www.instagram.com/accounts/login/' });
  const again = await signInQuestion('instagram.com', { url: 'https://www.instagram.com/accounts/login/', again: true });
  assert.notEqual(again, first);
  assert.equal(again, "I still see instagram.com asking you to sign in, so you're not in yet. Sign in on [Closedhand's sandbox computer](https://bright-river-12.closedhand.ai/#sandbox), where its sign-in page is open. I'll carry on as soon as I see you're in.");
  assert.match(again, /\[Closedhand's sandbox computer\]\(/, 'still links the sandbox computer, so the web chat opens it');
  const agents = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agents.js'), 'utf8');
  const pause = agents.slice(agents.indexOf('const pauseForSignIn'), agents.indexOf('const waiting = openQuestions.add(ctx, userId, {', agents.indexOf('const pauseForSignIn')));
  assert.match(pause, /const older = openQuestions\.of\(ctx, userId\)\.find\(\(q\) => q\.isAgent && q\.taskId && q\.taskId !== taskId && q\.kind === "sign_in" && q\.site === wait\.site && String\(q\.chatId\) === String\(chatId\)\);/);
  assert.match(pause, /openQuestions\.remove\(ctx, userId, older\);/);
  assert.ok(pause.indexOf('const again') < pause.indexOf('signInQuestion('), 'decided before the question is written');
  assert.match(pause, /await dropConfirmation\(older, "replaced"\)/);
  assert.match(pause, /require\("\.\/task-line"\)\.end\(older\.taskId\)/);
  assert.match(pause, /\{ type: "agent_progress", taskId: older\.taskId, done: true, quiet: true \}/);
  assert.equal(require('../lib/confirmation-lifetime').droppedNote('replaced'), 'You asked for this again, so the newer request carries it on.');
  const chat = fs.readFileSync(path.join(__dirname, '..', 'webapp', 'views', 'index.html'), 'utf8');
  assert.match(chat, /if \(msg\.done\) \{ if \(line\) \{ if \(msg\.quiet\) line\.remove\(\); else finishLive\(line\); \} return; \}/, 'a replaced wait goes quietly, never "Done"');
});

// "Sign in once on the sandbox computer in the web chat" went with no link, and the
// person had to find the tab (report 76615f03): a reply that sends them there
// carries its link, whatever words the LLM chose.
test("a reply that sends the person to the sandbox computer carries its link, once", async () => {
  const { withSandboxLink } = require("../lib/signed-out");
  const link = "https://amber-fox-42.closedhand.ai/#sandbox";
  assert.equal(await withSandboxLink("Sign in once on the sandbox computer in the web chat, then say go.", link),
    `Sign in once on the sandbox computer (${link}) in the web chat, then say go.`);
  assert.equal(await withSandboxLink("Open the sandbox computer, then the sandbox computer again.", link), `Open the sandbox computer (${link}), then the sandbox computer again.`, "the first time only");
  const linked = `Sign in on the sandbox computer (${link}).`;
  assert.equal(await withSandboxLink(linked, link), linked, "already linked");
  assert.equal(await withSandboxLink("Done, it's posted.", link), "Done, it's posted.");
  assert.equal(await withSandboxLink("Sign in on the sandbox computer.", null), "Sign in on the sandbox computer.", "no public address: the words alone");
  // The dashboard has no sandbox tab (report ea276567).
  assert.equal(await withSandboxLink("Sign in on the [sandbox computer](/dashboard#sandbox) and say the word.", link), `Sign in on the [sandbox computer](${link}) and say the word.`);
  assert.equal(await withSandboxLink("Sign in at https://amber-fox-42.closedhand.ai/dashboard#sandbox, then say go.", link), `Sign in at ${link}, then say go.`);
  assert.equal(await withSandboxLink("Sign in on the [sandbox computer](/dashboard#sandbox).", null), "Sign in on the [sandbox computer](/#sandbox).", "no public address: the web chat's own");
  const fs = require("node:fs"), path = require("node:path");
  const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  assert.match(read("lib/engine.js"), /finalText = await require\("\.\/signed-out"\)\.withSandboxLink\(finalText\);/, "chat replies");
  assert.match(read("lib/task-delivery.js"), /await require\("\.\/signed-out"\)\.withSandboxLink\(signedIn\)/, "and a task's answer");
});

// Asked to sign in from a chat turn, nothing waited for the answer: "Ok signed
// in" was read as a new message, and the reply told them where to look
// instead of carrying on (report 7725348f). A chat turn that meets a sign-in
// hands the work to a background task at once, which asks with the link and
// waits for their "done", as every task does.
test("a chat turn that meets a sign-in hands the work to a background task, which waits for their done", () => {
  const fs = require("node:fs"), path = require("node:path");
  const engine = fs.readFileSync(path.join(__dirname, "..", "lib/engine.js"), "utf8");
  assert.match(engine, /if \(toolResults\.some\(\(tr\) => typeof tr\.content === "string" && tr\.content\.includes\('"sign_in_needed"'\)\)\) waitMet = "a site needs them signed in";/);
  assert.match(engine, /&& \(waitMet \|\| \(toolsUsed\.size > 0 && toolRounds >= HANDOVER_ROUNDS/, "at once, whatever the rounds or the time");
  const agents = fs.readFileSync(path.join(__dirname, "..", "lib/agents.js"), "utf8");
  assert.match(agents, /if \(result && result\.sign_in_needed && !signInWait\) signInWait = /, "the task stops on the sign-in");
  assert.match(agents, /kind: "sign_in", site: wait\.site/, "and waits for the answer");
  assert.match(agents, /if \(signInWait && mayAskSignIn\(currentTask, signInWait\.site\)\) \{\n\s+await pauseForSignIn\(signInWait, currentTask, toolResults\);/);
});

// 2026-12-08: signed in on the sandbox computer, the person still had to come
// back and say done. The browser is looked at, hands off, and twice running
// signed in carries the job on.
test('signed in is read from the browser: on the site, off the sign-in page, no password box', async () => {
  const shows = (tabs) => async () => ({ result: { tabs } });
  const ig = (url, title, password_box = false, ours = true) => ({ url, title, password_box, ours });
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([ig('https://www.instagram.com/accounts/login/', 'Login • Instagram', true)])), false);
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([ig('https://www.instagram.com/', 'Instagram', true)])), false, "a home page that is its sign-in form");
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([ig('https://www.instagram.com/accounts/login/two_factor', 'Instagram')])), false, 'a code still to give');
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([ig('https://www.instagram.com/', 'Instagram')])), true);
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([ig('https://news.example.org/', 'News')])), false, 'somewhere else');
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([ig('https://www.instagram.com/', 'Instagram', false, false), ig('https://www.instagram.com/accounts/login/', 'Login', true, true)])), false, "Closedhand's own tab is the one read");
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([{ ...ig('https://www.instagram.com/', 'Instagram'), offers_sign_in: true }])), false, 'a page still offering "Sign in"');
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([{ ...ig('https://www.instagram.com/accounts/onetap/', 'Instagram'), code_box: true }])), false, 'a code still to type');
  assert.equal(await seenSignedIn('u1', 'instagram.com', shows([{ ...ig('https://www.instagram.com/', 'Instagram'), robot_check: true }])), false, 'a robot check still to pass');
});

// 2026-12-09: Instagram read as signed out, not as a sign-in page, so the job
// ended on its own "tell me when you're in" and never saw them sign in.
test('a job whose answer asks them to sign in to a site it found signed out waits and watches, the site open for them', async () => {
  const { asksToSignIn } = require('../lib/signed-out');
  assert.equal(asksToSignIn("Instagram's signed out on the sandbox computer. Sign in on the sandbox computer, then tell me you're in."), true);
  assert.equal(asksToSignIn('Log back in there and I can read it.'), true);
  assert.equal(asksToSignIn("You're signed in to Instagram, and the DM is sent."), false, 'saying someone is signed in asks nothing');
  assert.equal(await signInQuestion('instagram.com', { url: 'https://www.instagram.com/', opened: true, signInPage: false }),
    "instagram.com needs you signed in before I can carry on. Sign in on [Closedhand's sandbox computer](https://bright-river-12.closedhand.ai/#sandbox), where instagram.com is open. It stays signed in for next time. I'll carry on as soon as I see you're in, or tell me when you are.");
  const agents = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agents.js'), 'utf8');
  const end = agents.slice(agents.indexOf('const out = signedOut.foundIn(messages);'), agents.indexOf('let reportText = finalText;'));
  assert.match(end, /if \(out && out\.site && signedOut\.asksToSignIn\(finalText\) && mayAskSignIn\(currentTask, out\.site\)\)/);
  assert.match(end, /engines\.moveToVisible\(userId, engines\.hostOf\(out\.url\)\)/, 'the site is worked in the visible browser, where they sign in');
  assert.match(end, /await require\("\.\/sign-in-wall"\)\.openForPerson\(userId, out\.url\)/);
  assert.match(end, /await pauseForSignIn\(\{ site: out\.site, url: out\.url \|\| null, opened, signInPage: false \}, currentTask\);\n\s+return;/);
  assert.ok(agents.indexOf('const out = signedOut.foundIn(messages);') < agents.indexOf('const verdict = await verifyCompletion('), 'before its answer is checked as finished');
  const { signedOut } = require('../lib/sign-in-wall');
  assert.equal((await signedOut({ url: 'https://www.instagram.com/' })).url, 'https://www.instagram.com/', 'the page found signed out is the one opened');
});

test('the job carries on by itself once seen signed in twice running, and the watch ends when it stops waiting', async () => {
  const ctx = require('../lib/context');
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  try {
    const pending = { kind: 'sign_in', site: 'instagram.com', taskId: 't1' };
    ctx.openQuestions.u9 = [pending];
    const looks = [false, true, false, true, true, true], carried = [], helped = [], settled = [];
    watchSignIn('u9', 't1', async (p) => carried.push(p), { every: 5, look: async () => looks.shift(), help: async (p) => helped.push(p), settle: async (p) => settled.push(p) });
    await wait(80);
    assert.deepEqual(carried, [pending], 'once, after two signed-in looks in a row');
    assert.deepEqual(helped, [pending, pending], 'not signed in yet, a code is looked for (lib/sign-in-codes.js)');
    assert.deepEqual(settled, [pending, pending, pending], 'each look that sees them signed in answers what the site puts up next ("Save info", "Not now"), the last just before carrying on');
    assert.equal(looks.length, 1, 'and it stopped looking');
    // "done" said first: the job no longer waits, and the watch goes quietly.
    ctx.openQuestions.u9 = [{ kind: 'sign_in', site: 'instagram.com', taskId: 't2' }];
    let looked = 0;
    watchSignIn('u9', 't2', async () => carried.push('t2'), { every: 5, look: async () => { looked++; delete ctx.openQuestions.u9; return true; }, help: async () => carried.push('helped'), settle: async () => {} });
    await wait(60);
    assert.equal(looked, 1);
    assert.equal(carried.length, 1);
    // Started by a run that then stops to wait, the watch is not that run: as
    // it, carrying on was refused for a lease the run no longer held, and the
    // job never went on (2026-12-09).
    const { withTaskRun, currentTask } = require('../lib/task-model');
    ctx.openQuestions.u9 = [{ kind: 'sign_in', site: 'instagram.com', taskId: 't3' }];
    let ranAs = 'unset';
    await withTaskRun({ taskId: 't3', leaseOwner: 'run-1' }, async () => {
      watchSignIn('u9', 't3', async () => { ranAs = currentTask() || null; }, { every: 5, look: async () => true, help: async () => {}, settle: async () => {} });
    });
    await wait(60);
    assert.equal(ranAs, null, 'carried on as no run, so the job starts afresh');
  } finally { delete ctx.openQuestions.u9; }
  const agents = fs.readFileSync(path.join(__dirname, '..', 'lib', 'agents.js'), 'utf8');
  assert.match(agents, /require\("\.\/sign-in-wall"\)\.watchSignIn\(userId, taskId, async \(pending\) => \{\n\s+openQuestions\.remove\(ctx, userId, pending\);/);
  assert.match(agents, /await resumeAgentAfterConfirmation\(pending, true, \{ seen: true \}\);/);
  const helper = fs.readFileSync(path.join(__dirname, '..', 'sandbox-image', 'agent', 'browser_helper.py'), 'utf8');
  const whereNow = helper.slice(helper.indexOf('def where_now'), helper.indexOf('def settle'));
  assert.doesNotMatch(whereNow, /_page\(|bring_to_front|_clear_in_the_way|goto/, 'never moves what they are typing in');
  // Seen signed in, the site's own questions are answered on their tabs
  // there, and nothing is opened or brought forward: a step run as
  // Closedhand's own opened a blank tab over the page they were on.
  const settle = helper.slice(helper.indexOf('def settle'), helper.indexOf('def serve'));
  assert.match(settle, /_clear_in_the_way\(page, wait_ms=1500\)/);
  assert.doesNotMatch(settle, /_page\(|bring_to_front|new_page|goto|_mark\(/);
  assert.match(helper, /elif req\.get\("op"\) == "settle":\n\s+out = settle\(req\.get\("site"\), engine=engine\)/);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'sandbox-image', 'agent', 'server.js'), 'utf8'), /op === "settle" \? \{ op, site: String\(site \|\| ""\), engine \}/);
  const wallSrc = fs.readFileSync(path.join(__dirname, '..', 'lib', 'sign-in-wall.js'), 'utf8');
  assert.match(wallSrc, /settle = \(pending\) => require\("\.\/sandbox"\)\.sandboxBrowse\(userId, \{ op: "settle", engine: "visible", site: pending\.site \}, 30000\)/);
  // A step that names no page never opens a blank one.
  assert.match(helper, /if mine is None and url is None:\n\s+mine = web\[-1\] if web else None/);
});
