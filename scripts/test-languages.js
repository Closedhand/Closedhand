// Pages in other languages (closedhand-com/public/translate.js, lib/languages.js):
// every piece of text on a page that is translated has its words in each
// language, in the page itself and in the scripts that write on it, and an
// English reader gets the page as it was written.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SITE = path.join(__dirname, '..', 'closedhand-com');
const APP = path.join(__dirname, '..', 'webapp');
const engine = require(path.join(SITE, 'public/translate'));
const languages = require(path.join(SITE, 'lib/languages'));
const read = file => fs.readFileSync(file, 'utf8');

// Every text a script holds that reads as words for a person.
function saidBy(source) {
  const code = source.replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  return [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'|"((?:[^"\\\n]|\\.)*)"/g)]
    .map(m => (m[1] ?? m[2]).replace(/\\u([0-9a-f]{4})/gi, (w, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\(.)/g, '$1'))
    .flatMap(s => (/<[a-z]/i.test(s) ? s.replace(/<[^>]*>/g, '\n').split('\n') : [s]))
    // Only what begins or ends mid-sentence may be part of a longer piece.
    .map(s => Object.assign(new String(engine.tidy(s)), { part: /^[^A-Z]|[\s(]$/.test(s) }))
    .filter(s => /^[A-Z][a-z]+[….]?$/.test(s) || /[A-Za-z]{2,}[,.]? [A-Za-z’'“]{2,}/.test(s) && !/[<>={}#\[\]]|^input, select|^[.a-z-]+ [.a-z-]+$|^M\d|px|rgba?\(|--/.test(s));
}
// Names, keys and page parts, the same in every language.
const NAME = /^(Escape|Enter|Accept|Mode|Anthropic|Groq|Mistral|Moonshot|Railway|Telegram|Google|Microsoft|Safari|Closedhand|Closedhand Abliterated|Link|Label|Note)$/;
// Whether a list has these words, whole or as part of a longer piece that a
// script puts together.
function covers(words) {
  const say = engine.speaker(words), pieces = Object.keys(words).map(k => k.replace(/<\/?\d+\/?>/g, '').replace(/\{[a-z]+\}/gi, '\u0001')).join('\u0002');
  const part = s => say(s) !== null || pieces.includes(s) || pieces.includes(s.replace(/^[.,:;?!)”"’]+ ?|[.,:;(“"]+$/g, ''));
  // A run of several sentences is looked up one by one, its ends mid-sentence.
  return s => say(String(s)) !== null || s.part !== false && (part(String(s)) || s.split(/(?<=[.!?…]) (?=[A-Z])/).every(part));
}

const SETS = [
  { name: 'closedhand.com', views: path.join(SITE, 'views'), pages: ['home', 'start', 'open', 'account', 'pair', 'carry', 'pricing', 'not-found', 'ethos', 'benchmark', 'chat'], scripts: path.join(SITE, 'public'), page: path.join(SITE, 'lib'),
    // The start of a sentence that is in the list whole, shown to its
    // maintainer alone, or never to a person (Japan is a time zone's name).
    fine: /^(Japan$|is free for you|One message$|Thanks\.$|No card needed\.$|Download Closedhand below to carry on$|Closedhand Abliterated$|WebGL context failed|This month's fair use renews on|What people without the|What should I get|a monthly price|its monthly price|use strict|not hex|ciphertext too|not what was sent|an encrypted field|the sealed|HKDF)/ },
  { name: "the app's setup and sign-in", views: path.join(APP, 'views'), pages: ['setup', 'login', 'setup-code', 'claimed', 'sign-in-here'], scripts: path.join(APP, 'public'), page: APP, railway: true,
    fine: /^(status \d|clipboard|btn-|Touch ID$|Windows Hello$|The email you just connected$|The image and video model didn't pass the check$)/ },
  { name: 'the dashboard and chat', views: path.join(APP, 'views'), pages: ['dashboard', 'index', 'moved', 'account-deleted', 'pay', 'keep', 'code-phone'], scripts: path.join(APP, 'public'), page: APP, more: 'words-app',
    // The start of a sentence that is in the list whole, a name, what is never
    // on the page (logs, thrown and caught, the maintainer's own), a file's headings.
    fine: new RegExp([/^(Asks before every purchase|Paid|Paid without asking|You approved|You took it off|Refunded|Warning|Blocked|Free|User|Subscription|By email|In the web chat|In Telegram|In WhatsApp|During a task in the background|Closedhand asked you|Closedhand currently answers from your server on Railway|Railway rents you a server|Daily activity|Daily token usage|The listed price|OpenRouter’s public list|Pay ahead again|Ready whenever you switch to it\.|Your subscription is resumed|Delete the Context Note “|Delete this message|Add this whole folder|No matches for "|Click for °|Celsius|Fahrenheit|Folder|UK and EU banks connect through Lunch Flow, US banks through SimpleFIN\.|Closedhand Bridge’s|This month's use is in|This month's fair use renews on|The image and video model didn't pass the check|what was highlighted on the page|Tokens Closedhand used with your LLM provider)$/,
      /^(American Express|Mastercard|Visa|Discover|Diners Club|Gmail|Outlook|Shopify|Dropbox|iCloud Drive|App Store|Google Play|Closedhand Code|Setup Token|Polar|Authorization|Backspace)$/,
      /error:$|^Failed to |^(Could not load personal URL|Could not load preferences|Files not deleted|Pages not deleted|Pages unavailable|Skills unavailable|Invalid skill catalogue|OK, cancelled\.)$|^(clipboard|payment 'self'|; publickey)/,
      /creator|You pay nothing|as you pay nothing|^is free for you\.$|^What people without the subscription see/, /^(Day|Kind of work|Tokens in|Tokens out|Cost in USD \(about\))$/,
      /^[.a-z0-9-]+(,? [.a-z0-9-]+)*$/].map(r => r.source).join('|')) },
];
for (const set of SETS) for (const lang of Object.keys(languages.NAMES).filter(l => l !== 'en')) {
  const script = require(path.join(set.scripts, `words-${lang}`)), page = require(path.join(set.page, `words-${lang}`)), words = { ...(set.more ? require(path.join(set.scripts, `${set.more}-${lang}`)) : {}), ...script, ...page };
  // A page is translated on the server from every list; its scripts have only
  // the ones sent to the browser.
  const has = covers(words), sent = covers(set.page === APP ? { ...(set.more ? require(path.join(set.scripts, `${set.more}-${lang}`)) : {}), ...script } : words);
  test(`${set.name} in ${languages.NAMES[lang]}: every page's own text`, () => {
    for (const name of set.pages) {
      const missed = [];
      const html = read(path.join(set.views, name + '.html'));
      for (const one of set.railway ? [html, require(path.join(APP, 'assets')).forHost(html, true)] : [html]) languages.translate(one, words, engine, t => missed.push(t));
      for (const [, said] of html.matchAll(/\sdata-info(?:-label)?="([^"]*)"/g)) if (!has(engine.tidy(said.replace(/&#10;/g, ' ').replace(/&#39;/g, "'")))) missed.push(said);
      assert.deepEqual(missed.filter(t => /[A-Za-z]{2,} [A-Za-z]{2,}/.test(t) && !/^(irm|curl) |XXXX/.test(t)), [], name);
    }
  });
  test(`${set.name} in ${languages.NAMES[lang]}: what its scripts say`, () => {
    const missed = new Set();
    for (const name of set.pages) {
      const html = read(path.join(set.views, name + '.html'));
      const files = [...html.matchAll(/<script[^>]*\ssrc="\/([a-z0-9-]+\.js)"/g)].map(m => m[1]).filter(f => !/^(blob-scene|ask-private|recall-demo)/.test(f));
      const sources = [...files.map(f => [f, read(path.join(set.scripts, f))]), ...[...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m, i) => [`${name}.html script ${i + 1}`, m[1]])];
      for (const [file, source] of sources) for (const s of saidBy(source)) if (!sent(s) && !set.fine.test(s) && !NAME.test(s)) missed.add(file + ': ' + s);
    }
    assert.deepEqual([...missed], []);
  });
  test(`${set.name} in ${languages.NAMES[lang]}: each piece keeps its links, names and nothing more`, () => {
    for (const [english, said] of Object.entries(words).filter(([k]) => !k.startsWith('#'))) {
      const names = s => [...s.matchAll(/\{([a-z]+)\}/gi)].map(m => m[1]);
      for (const n of names(said)) assert.ok(names(english).includes(n), `{${n}} in: ${english}`);
      const opens = (said.match(/<\d+>/g) || []).length, closes = (said.match(/<\/\d+>/g) || []).length;
      assert.equal(opens, closes, english);
      for (const [, n] of said.matchAll(/<\/?(\d+)\/?>/g)) assert.ok(english.includes(`<${n}>`) || english.includes(`<${n}/>`), `<${n}> in: ${english}`);
      if (/<a |<1>/.test(english) && !/benchmark/.test(english)) assert.ok(/<1\/?>/.test(said), `its first link in: ${english}`);
    }
  });
}

// The apps' own menus, in the language the computer is in.
test("the Mac app's menu and its windows: every word has its Japanese", () => {
  const D = path.join(__dirname, '..', 'desktop'), B = path.join(__dirname, '..', 'bridge-app/Sources');
  const list = read(path.join(D, 'Languages/ja.lproj/Localizable.strings'));
  const has = new Set([...list.matchAll(/^"((?:[^"\\]|\\.)*)" = "(?:[^"\\]|\\.)+";$/gm)].map(m => m[1]));
  const shared = read(path.join(B, 'MenuBarView.swift'));
  const says = [read(path.join(D, 'Sources/ClosedHand/MenuView.swift')), read(path.join(D, 'Sources/ClosedHand/StartingWindow.swift')), shared.slice(shared.indexOf('struct AccessList')),
    read(path.join(B, 'Bridges/MacPermissions.swift')).match(/var page: [\s\S]*?\n    }\n|var hint: [\s\S]*?\n    }\n/g).join('\n'), read(path.join(B, 'BridgeManager.swift')).match(/static func kind\(of[\s\S]*?\n    }\n/)[0]]
    .map(f => f.replace(/^\s*\/\/.*$/gm, '')).join('\n');
  const parts = ['Closedhand', 'The dashboard', 'The sandbox computer'];
  const wanted = [...says.matchAll(/"((?:[^"\\\n]|\\\([^)]*\)|\\.)*)"/g)].map(m => m[1]).filter(s => /^[A-Z][a-z]+$|^(?:[A-Z]|macOS |\\\().* /.test(s) && !/^(Privacy_|Closedhand$|CFBundle)/.test(s))
    .flatMap(s => (s.startsWith('\\(name)') ? parts.map(p => s.replace('\\(name)', p)) : [s])).map(s => s.replace(/\\\([^)]*\)/g, '%@')).filter(s => !/^(Closedhand is starting\.|The dashboard|The sandbox computer)$/.test(s));
  assert.ok(wanted.length > 50, String(wanted.length));
  assert.deepEqual(wanted.filter(s => !has.has(s)), []);
  const plist = read(path.join(D, 'Info.plist')), asks = read(path.join(D, 'Languages/ja.lproj/InfoPlist.strings'));
  for (const [, key] of plist.matchAll(/<key>(NS\w+UsageDescription)</g)) assert.ok(asks.includes(`"${key}" = "`), key);
  assert.match(read(path.join(D, 'build.sh')), /cp -R "\$HERE\/Languages\/"\*\.lproj "\$APP\/Contents\/Resources\/"/);
  assert.ok(fs.existsSync(path.join(D, 'Languages/en.lproj')), 'or a Mac in French would get the Japanese');
});
test("the Windows app's menu and its window: every word has its Japanese", () => {
  const W = path.join(__dirname, '..', 'windows/src'), list = read(path.join(W, 'Spoken.cs'));
  const has = new Set([...list.matchAll(/\{ "((?:[^"\\]|\\.)*)", "(?:[^"\\]|\\.)+" \}/g)].map(m => m[1]));
  const known = s => has.has(s) || has.has(s.replace(/\.$/, '')) || [...has].some(h => h.includes('{0}') && (h.startsWith(s) || new RegExp('^' + h.split(/\{\d\}/).map(t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.+') + '$').test(s)));
  // Names of windows, fonts and settings, and the start of a line in the list whole.
  const NOT_SAID = /^(Closedhand menu|Couldn't( update\.)?|Yu Gothic UI.*|Progress|Port|Sandbox|Programs|Publisher|Engine)$/;
  const missed = new Set();
  for (const f of ['Menu', 'Tray', 'StatusWindow', 'Setup', 'App', 'Pc', 'Linux']) {
    const code = read(path.join(W, f + '.cs')).replace(/^\s*\/\/.*$/gm, '').replace(/Pc\.Log\((?:"[^"]*"|[^;])*;/g, '');
    for (const [, s] of code.matchAll(/(?<!@)"((?:[^"\\\n]|\\.)*)"/g))
      for (const one of s.replace(/\\"/g, '"').split(/(?:\\n)+|(?<=[.!?…]) (?=[A-Z])/).map(t => t.trim()))
        if (/^(?:[A-Z][a-z’']+|[A-Z][a-z’']+,? .*[a-z].*|\{0\} .*)[.!?…]?$/.test(one) && !known(one) && !NOT_SAID.test(one)) missed.add(f + ': ' + one);
  }
  assert.deepEqual([...missed], []);
});

test('a page comes through whole: markup kept, words changed, a person\'s own words left', () => {
  const words = { 'Read our <1>Terms</1> first.': '先に<1>利用規約</1>を読む', 'Your name': '名前', 'Hello': 'こんにちは', 'Hi {name}': '{name}さん' };
  const html = '<!DOCTYPE html>\n<p class="a">Read our <a href="/terms">Terms</a>\n first.</p><!-- Hello --><input placeholder="Your name"><b translate="no">Hello</b><i>Hello<svg><title>Hello</title></svg></i><script>"<p>Hello"</script><p>Hi Hana &amp; Ken</p>';
  assert.equal(languages.translate(html, words, engine),
    '<!DOCTYPE html>\n<p class="a">先に<a href="/terms">利用規約</a>を読む</p><!-- Hello --><input placeholder="名前"><b translate="no">Hello</b><i>こんにちは<svg><title>Hello</title></svg></i><script>"<p>Hello"</script><p>Hana &amp; Kenさん</p>');
  assert.equal(languages.translate(html, {}, engine), html, 'with no words it is as it was');
});

test('sentences a script puts together are looked up one by one, and only all of them', () => {
  const say = engine.speaker({ 'It runs until {date}.': '{date}までです。', 'Cancel any time.': 'いつでも¦解約できます。' });
  assert.equal(say('It runs until 3 May. Cancel any time.'), '3 Mayまでです。いつでも\u200b解約できます。');
  assert.equal(say('It runs until 3 May. Something new.'), null);
});

test('the language: chosen first, then the browser\'s, English otherwise', () => {
  const of = (accept, cookie, lang) => { const set = []; return [languages.of({ headers: { 'accept-language': accept, cookie }, query: lang ? { lang } : {} }, { vary() { return this; }, append: (k, v) => set.push(v) }), set.length]; };
  assert.deepEqual(of('ja-JP,ja;q=0.9,en-US;q=0.8'), ['ja', 0]);
  assert.deepEqual(of('en-GB,ja;q=0.8'), ['en', 0]);
  assert.deepEqual(of('fr-FR,ja;q=0.5'), ['ja', 0]);
  assert.deepEqual(of('zh-CN'), ['en', 0]);
  assert.deepEqual(of(undefined), ['en', 0]);
  assert.deepEqual(of('ja', 'a=b; closedhand-lang=en'), ['en', 0]);
  assert.deepEqual(of('en', '', 'ja'), ['ja', 1]);
  assert.deepEqual(of('en', '', '<x>'), ['en', 0]);
  // The page's own link is kept for a year; a link someone shared, half an hour.
  const kept = site => { let cookie; languages.of({ headers: { 'accept-language': 'en', 'sec-fetch-site': site }, query: { lang: 'ja' } }, { vary() { return this; }, append: (k, v) => { cookie = v; } }); return Number(/Max-Age=(\d+)/.exec(cookie)[1]); };
  assert.deepEqual(['same-origin', 'cross-site', 'none', undefined].map(kept), [31536000, 1800, 1800, 1800]);
});

// ---- What Closedhand says itself on WhatsApp and Telegram (lib/in-their-language.js) ----
const theirs = require('../lib/in-their-language');
const ja = text => theirs.turned(text, 'Japanese');
// What is still English in a message, names and addresses aside.
const OWN_NAMES = /https?:\/\/[\w./-]+|[\w.-]+\.(?:com|example)[\w/-]*|[\w.]+@[\w.]+|Closedhand Abliterated|Closedhand|WhatsApp|Telegram|LINE|LLM|QR|TEE|MB|PC|Mac|Xyz|API|SimpleFIN|Lunch Flow|Apps|Setup Token|Destinations|Connections|REST|FLUX\.2 Klein|voice replies (?:on|off)|\/bug|\/clear|SMS/g;
const english = text => (ja(text).replace(OWN_NAMES, '').match(/[A-Za-z]{3,}/g) || []);

test('chat apps: every fixed message sent straight to a chat has its Japanese', () => {
  const missed = [], SENDS = /\b(?:sendText|sendMessage|sendToPlatform|sayInSelfChat|sendLinkedMessage|work\.failed)\(/;
  for (const f of fs.readdirSync(path.join(__dirname, '..', 'lib'), { recursive: true }).filter(f => f.endsWith('.js'))) {
    fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8').split('\n').forEach((line, i) => {
      if (/^\s*\/\//.test(line) || !SENDS.test(line)) return;
      const after = line.slice(line.search(SENDS)).split('console.')[0];
      for (const m of after.matchAll(/"((?:[^"\\]|\\.){12,})"|`((?:[^`\\]|\\.){12,})`/g)) {
        const said = (m[1] || m[2]).replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, x => (/length|failed|count/i.test(x) ? '3' : 'Xyz'));
        if (!/^[A-Z📍]/.test(said) || !/ [a-z]/.test(said) || /^Maintainer notice/.test(said)) continue;
        if (english(said).length) missed.push(`${f}:${i + 1} ${said}`);
      }
    });
  }
  assert.deepEqual(missed, []);
});

test('chat apps: what is put together from parts has its Japanese', async () => {
  const ai = require('../lib/included-ai'), link = 'https://x.example/dashboard', at = '2027-02-03T09:00:00Z', all = [];
  const plans = [{ name: 'maintainer', fair_use_renews_at: at }, { name: 'plus', fair_use_renews_at: at }, { name: 'plus' }, { name: 'plus', extended: true, fair_use_renews_at: at },
    { name: 'plus', trial: true, renews_at: at }, { name: 'plus', trial: true, free_days: 14 }, { name: 'ahead', ends_at: at }, { name: 'ended', was: 'ahead' }, { name: 'ended', was: 'plus' }, { name: 'ended' },
    { name: 'free', ends_at: at, price: '$20' }, { name: 'free', ends_at: at, email: true, price: '$20', free_days: 14 }, { name: 'free', ends_at: at, email: true, more_days: 7 }];
  for (const plan of plans) for (const l of [link, null]) all.push(ai.endingText({ ends_at: at, ...plan }, l, false, 'UTC'), ai.nearlyUsedText(plan, l, false), ai.usedUpText(plan, l, false, 'UTC'));
  for (const status of [402, 401]) all.push(ai.accountProblemText(status, link, false));
  const { failedNote } = require('../lib/task-delivery');
  for (const why of ['fetch failed', 'LLM said its allowance is used up', 'LLM kept asking to slow down', 'timed out', 'budget', 'cancelled', 'odd']) all.push(failedNote({ error: why }));
  const wall = require('../lib/sign-in-wall');
  for (const opts of [{}, { opened: false }, { signInPage: false }, { again: true }, { codesBy: ['email', 'sms'] }]) all.push(await wall.signInQuestion('x.example', opts));
  for (const state of ['sent', 'changed', 'missing', 'unreachable', 'gone', 'failed']) all.push(require('../lib/draft-review').notSent(state));
  const codes = require('../lib/sign-in-code');
  for (const make of [codes.codeText, codes.resetText, codes.changedText]) for (const from of ['203.0.113.9', '']) all.push(make('123456', from));
  const { offerText } = require('../lib/image-generation');
  for (const settings of [{}, { included_ai: { plan: { name: 'ended', was: 'ahead' } } }]) all.push(offerText(settings, false), offerText(settings, false, { name: 'Xyz', model: 'xyz-1' }), offerText(settings, false, { name: 'Xyz', model: 'xyz-1' }, true));
  all.push(require('../lib/refusal-offer').offerText({}, link, false));
  for (const says of all.filter(Boolean)) assert.deepEqual(english(says).filter(w => !/^(xyz|and)$/.test(w)), [], `${says}\n  → ${ja(says)}`);
});

test('chat apps: every status line has its Japanese', () => {
  const { getActivityDescription } = require('../lib/status-feed');
  for (const tool of ['web_search', 'web_fetch', 'gmail_search', 'gmail_send', 'calendar_list_events', 'recall_search', 'browse']) {
    const line = getActivityDescription(tool, { query: 'boats', url: 'https://x.example/a' });
    if (line) assert.match(ja(`_${String(line).replace(/…$/, '')}…_`), /^_.*[\u3040-\u30ff].*…_$/s, tool);
  }
  assert.equal(ja('_Thinking…_'), '_考えています…_');
});

test('chat apps: what is theirs, and what the LLM wrote, is never put into words', () => {
  const card = ja('**Send this email?**\n\n**To:** Home <home@x.example>\n**Subject:** Settings\n\n> Done.\n> Paying now.\n\nReply "yes" to send it, or "no" to cancel.');
  assert.match(card, /\*\*宛先：\*\* Home <home@x\.example>\n\*\*件名：\*\* Settings\n\n> Done\.\n> Paying now\.\n\n.*「はい」.*「いいえ」/);
  assert.equal(ja('BA117 - London to Osaka\nTerminal 5, Gate B32'), 'BA117：ロンドン→大阪\nターミナル5、ゲートB32');
  assert.equal(ja('Sent "Done" to Ann Lee.'), '「Done」をAnn Leeに送信しました。');
  for (const written of ['The hotel is booked for Friday.\nDone.\n- Home\n- Settings', 'Here is the plan.\n\n```\nSent.\n```', 'ホテルを予約しました。\nSettings',
    'Added milk to your list.', 'Breakfast - 7 to 10', 'Terminal is off, so I used Files.', 'Connected services are at the top, as you asked.\nAnything else?', 'The hotel says breakfast is included, from 7:00 to 10:00 at the desk.', 'Needs a new battery soon.\nAdded it to your list.']) assert.equal(ja(written), written);
  for (const text of ['Reply "yes" to send it, or "no" to cancel.', 'Done.']) for (const other of ['English', 'French', 'constructor']) assert.equal(theirs.turned(text, other), text);
});

test('chat apps: a 👍 line says how to answer, and a swipe reply to a Japanese card finds its question', () => {
  assert.equal(ja('React 👍 or reply "yes" to send it, or "no" to cancel.'), ja('Reply "yes" to send it, or "no" to cancel.') + '👍のリアクションでも「はい」になります。');
  const { quotes } = require('../lib/open-questions');
  const card = '**Send this email?**\n\n**To:** Ann Lee <ann@x.example>\n**Subject:** Friday\n\nReply "yes" to send it, or "no" to cancel.';
  assert.equal(quotes({ card }, ja(card).replace(/\*/g, '')), true);
  assert.equal(quotes({ card }, '今日はとてもいい天気ですね、散歩に行きましょう'), false);
  assert.equal(quotes({ card }, card), true);
});

test('chat apps: the language is what they write in; one pasted text never changes it', async () => {
  const config = require('../lib/config'), { getConf, setConf } = config, kept = {};
  config.getConf = async k => kept[k]; config.setConf = async p => Object.assign(kept, p);
  try {
    const said = async (...texts) => { for (const t of texts) await theirs.heard(t); return theirs.language(); };
    assert.equal(await said('Can you book the table for me?'), 'English');
    assert.equal(await said('明日の予定を教えてください'), 'English');
    assert.equal(await said('What does that mean, can you tell me?', '来週の会議をキャンセルしてください'), 'English');
    assert.equal(await said('それから天気も教えてください'), 'Japanese');
    assert.equal(await said('はい', 'ok', '/clear', '[Forwarded message]\nCan you do this for me please?', '[Voice] hello there you'), 'Japanese');
    kept[theirs.KEY] = 'Japanese?';
    assert.equal(await theirs.language(), 'Japanese');
    assert.equal(await said('Can you book the table for me?'), 'English');
    config.getConf = async () => { throw new Error('no settings'); };
    assert.equal(await theirs.inTheirLanguage('Done.'), 'Done.');
  } finally { Object.assign(config, { getConf, setConf }); }
});

test('chat apps: Telegram and WhatsApp send it so, buttons and bold too, and an option stays as the LLM wrote it', async () => {
  const config = require('../lib/config'), { getConf } = config;
  config.getConf = async k => (k === theirs.KEY ? 'Japanese' : null);
  try {
    const { telegramInApp } = require('../lib/telegram-in-app'), out = [];
    const bot = { sendMessage: async (...args) => { out.push(args); return { message_id: 1 }; }, editMessageText: async () => true, sendPhoto: async () => {} };
    await (telegramInApp(bot) || bot).sendMessage('1', '📍 I need your location for this. Tap the button below:', { reply_markup: { keyboard: [[{ text: '📍 Share location', request_location: true }]] } });
    const told = JSON.stringify(out);
    assert.match(told, /下のボタンをタップ/); assert.match(told, /📍 現在地を送る/); assert.match(told, /"request_location":true/);
  } finally { config.getConf = getConf; }
  const { formatWhatsApp } = require('../lib/chat-format');
  assert.equal(formatWhatsApp('こんにちは。**名前**は何ですか'), 'こんにちは。*名前* は何ですか');
  assert.equal(formatWhatsApp('**To:** Ann and **bold** words'), '*To:* Ann and *bold* words');
});
