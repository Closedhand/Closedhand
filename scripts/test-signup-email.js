// The sign-up email and its reminder: the same things said in every language,
// each in the one the person's browser uses, and each standing alone.
const { test } = require('node:test');
const assert = require('node:assert');
const { WORDS, wordsFor } = require('../closedhand-com/lib/signup-words');
const { signupEmail, welcomeEmail } = require('../closedhand-com/lib/signup-email');
const to = { hostname: 'amber-hill-1.closedhand.ai', email: 'rowan@example.com', provider: 'google', baseUrl: 'https://closedhand.com' };

test('every language says the same things, with nothing left unfilled', () => {
  const holes = s => (s.match(/\{\w+\}/g) || []).sort().join();
  for (const [lang, w] of Object.entries(WORDS)) {
    assert.deepEqual(Object.keys(w), Object.keys(WORDS.en), lang);
    for (const k of Object.keys(w)) {
      assert.equal(holes(w[k]), holes(WORDS.en[k]), `${lang} ${k}`);
      assert.doesNotMatch(w[k], /[\u2013\u2014]/, `${lang} ${k}: no long dashes`);
    }
    for (const k of ['subject', 'subjectAgain', 'next', 'nextAgain', 'button']) assert.match(w[k], /Closedhand/, `${lang} ${k}`);
    for (const k of ['subjectAgain', 'next', 'nextAgain']) assert.match(w[k], /Windows[\s\S]*Mac|Mac[\s\S]*Windows/, `${lang} ${k}`);
    assert.match(w.subject, /^👋 /, lang); assert.match(w.subjectAgain, /^💻 /, lang);
    assert.match(w.days, /7/, lang); assert.match(w.more, /7/, lang); assert.doesNotMatch(w.early, /\d/, `${lang}: adds none`); assert.match(w.phone, /closedhand\.com/, lang);
    for (const until of [null, '2027-03-29T00:00:00Z']) {
      const subscribe = 'https://closedhand.com/subscribe?for=a.b';
      const mail = signupEmail({ ...to, lang, until, subscribe }), without = signupEmail({ ...to, lang, until });
      for (const part of [mail.text, mail.html]) {
        assert.doesNotMatch(part, /\{\w+\}|undefined|Invalid Date/, lang);
        assert.ok(part.includes(to.hostname) && part.includes(to.email) && part.includes('Google') && part.includes('/start?sent=1'), lang);
      }
      assert.doesNotMatch(mail.text, /\.\.(\s|$)/, `${lang}: one full stop`);
      assert.ok(mail.text.includes(w.days + '\n' + w.early + '\n\n' + w.subscribe + '\n' + subscribe) && mail.html.includes(`href="${subscribe}"`) && mail.text.includes(w.bye), lang);
      assert.ok(without.text.includes(w.days) && !without.text.includes(w.early) && !without.html.includes('/subscribe'), `${lang}: offered only to those who can`);
      assert.ok(!mail.text.includes(w.more) && signupEmail({ ...to, lang, until, subscribe, more: true }).text.includes(w.days + '\n' + w.more + '\n\n'), `${lang}: 7 more only for those told so`);
      assert.equal(mail.text.includes(w.hello), !until, `${lang}: welcomed once`);
      assert.equal(mail.text.includes(WORDS[lang].only), !!until, `${lang}: only the reminder says it is one`);
    }
  }
});

test('with a free trial that takes a card, each email has one button: the trial until it starts, then the download', () => {
  const link = 'https://closedhand.com/subscribe?for=a.b', off = 'https://closedhand.com/unsubscribe?for=a.b', day = '2027-03-29T00:00:00Z', presses = m => (m.html.match(/display:inline-block/g) || []).length;
  for (const [lang, w] of Object.entries(WORDS)) {
    assert.match(w.trial + w.start, /7/, lang); assert.match(w.own, /closedhand\.com/, lang); assert.match(w.begun, /closedhand\.com\/chat/, lang);
    for (const k of ['subject', 'readySubject', 'begunSubject']) assert.match(w[k], /^👋 /, lang);
    const card = { ...to, lang, card: true, price: '$20', off };
    for (const until of [null, day]) {
      const m = signupEmail({ ...card, until, subscribe: link });
      assert.equal(m.subject, until ? w.readySubject : w.subject, lang);
      assert.ok(m.text.startsWith((until ? w.unstarted : w.hello) + '\n\n' + w.trial), lang);
      assert.ok(m.text.includes(w.after.replace('{price}', '$20') + `\n\n${w.start}\n${link}\n\n${w.falls}\n\n${w.own}\n\n`), lang);
      assert.ok(!m.html.includes('/start?sent=1') && m.off === off, `${lang}: the trial alone, and it can be unsubscribed from`);
      assert.equal(m.text.includes(w.only), !!until, lang);
      const unpriced = signupEmail({ ...card, price: null, until, subscribe: link });
      assert.doesNotMatch(unpriced.text + unpriced.html, /\bnull\b|undefined|\{\w+\}/, lang);
    }
    const begun = signupEmail({ ...card, begun: true }), later = signupEmail({ ...card, begun: true, until: day }), asked = signupEmail(card);
    assert.equal(begun.subject, w.begunSubject, lang); assert.ok(begun.text.startsWith(w.begun + '\n\n' + w.beyond), lang);
    assert.ok(later.text.startsWith(w.nextAgain) && later.text.includes(w.only), lang);
    for (const m of [begun, later, asked]) {
      assert.ok(m.html.includes('/start?sent=1') && !(m.text + m.html).includes('/subscribe') && !m.off, `${lang}: the download alone`);
      assert.ok(!m.text.includes(w.days) && !m.text.includes(w.trial), `${lang}: no days without a card`);
    }
    for (const m of [signupEmail({ ...card, subscribe: link }), begun, later, asked]) {
      assert.equal(presses(m), 1, lang);
      assert.ok(m.text.includes(to.hostname) && m.text.includes(to.email) && m.text.includes('Google'), lang);
      assert.doesNotMatch(m.text + m.html, /undefined|\{\w+\}/, lang);
    }
  }
  assert.match(signupEmail({ ...to, card: true, subscribe: link, price: '$20' }).text, /^Welcome to Closedhand, and thank you for joining us\.\n\nStart your free trial and chat straight away\. No charge if you cancel within 7 days\. Then \$20 a month, cancel any time\.\n/);
  assert.match(signupEmail({ ...to, lang: 'ja', card: true, subscribe: link, price: '¥3,000' }).text, /7日以内の解約なら無料です。その後は月額¥3,000、いつでも解約できます。\n/);
});

test('the New Year gift comes first in the reminder of those who have it, and is nowhere else', () => {
  const until = '2027-03-29T00:00:00Z';
  const en = signupEmail({ ...to, until, gift: true }), ja = signupEmail({ ...to, until, lang: 'ja-JP', gift: true });
  assert.match(en.text, /^Happy New Year\. .*by the end of Sunday 3 January and your 7 free days become 14, with no card needed\.\n\nYou signed up on your phone.*now an app for Windows as well as Mac/);
  assert.match(ja.subject, /お年玉.*14日間/); assert.match(ja.text, /^あけましておめでとうございます。.*1月3日（日）まで.*14日間/);
  assert.match(en.html, /by <strong>the end of Sunday 3 January<\/strong> and/); assert.match(ja.html, /<strong>1月3日（日）まで<\/strong>に/);
  assert.match(en.subject, /^🎁 /); assert.match(ja.subject, /^🎍 /);
  assert.match(en.text, /\n\nWishing you a wonderful 2027\.\nClosedhand\n\nThis is the only reminder/);
  assert.match(ja.text, /\n\n素敵な一年になりますように。\n本年もどうぞよろしくお願いいたします。\nClosedhand\n\n/);
  assert.doesNotMatch(signupEmail({ ...to, until }).text, /\bnow\b|gift|New Year|\b14\b/);
  // Sent again on the phone, before the reminder: the gift still, whatever the browser's language.
  for (const lang of [...Object.keys(WORDS), null]) {
    const again = signupEmail({ ...to, lang, gift: true });
    assert.match(again.subject, /14/, lang);
    assert.match(again.text, /14/, lang);
    assert.doesNotMatch(again.text + again.html, /undefined|\{\w+\}|only reminder/, lang);
  }
});

test('the welcome after setup on a computer: the URL to open, the day the free days end where they are, and Subscribe', () => {
  const w = { hostname: to.hostname, baseUrl: to.baseUrl, ends: '2027-02-07T20:00:00Z', subscribe: 'https://closedhand.com/subscribe?for=a.b' };
  for (const lang of Object.keys(WORDS)) {
    const mail = welcomeEmail({ ...w, lang, zone: 'Asia/Tokyo' }), plain = welcomeEmail({ ...w, lang, ends: null, subscribe: null });
    const { lang: got, words } = wordsFor(lang === 'es' ? 'es-ES' : lang);
    assert.equal(got, lang);
    for (const part of [mail.text, mail.html, plain.text, plain.html]) {
      assert.doesNotMatch(part, /\{\w+\}|undefined|Invalid Date|\/start/, lang);
      assert.ok(part.includes(to.hostname) && part.includes('https://' + to.hostname), lang);
    }
    assert.ok(mail.text.includes(w.subscribe) && /8/.test(mail.text), `${lang}: the 8th in Tokyo`);
    assert.ok(!plain.text.includes('/subscribe') && !plain.text.includes(words.more), `${lang}: nothing offered without free days`);
  }
  assert.match(welcomeEmail({ ...w, zone: 'Asia/Tokyo' }).text, /Your free days run until 8 February, with no card needed\.\nSubscribe before they end/);
  assert.match(welcomeEmail({ ...w, zone: 'Nowhere/Real' }).text, /until 7 February/, 'a zone nobody has is read as UTC');
});

test('every email has the logo, from closedhand.com, with the name as text', () => {
  const { newYearThanks } = require('../closedhand-com/lib/signup-email');
  assert.ok(require('node:fs').existsSync(require('node:path').join(__dirname, '../closedhand-com/public/email-logo.png')));
  for (const m of [signupEmail(to), signupEmail({ ...to, until: '2027-03-29T00:00:00Z', gift: true }), welcomeEmail(to), newYearThanks({ ...to, ends: '2027-01-13T19:29:00Z' })])
    assert.match(m.html, /<img src="https:\/\/closedhand\.com\/email-logo\.png"[^>]*>Closedhand<\/p>/);
});

test('the New Year thank you says the day their free days end, where they are', () => {
  const { newYearThanks } = require('../closedhand-com/lib/signup-email');
  const m = newYearThanks({ hostname: 'amber-fox-42.closedhand.ai', baseUrl: to.baseUrl, ends: '2027-01-13T19:29:00Z' });
  assert.match(m.subject, /^🎍 .*お年玉/);
  assert.match(m.text, /合わせて14日間にしました。1月14日までお使いいただけます。/, 'the 14th in Japan');
  assert.match(m.text, /https:\/\/amber-fox-42\.closedhand\.ai\n/); assert.match(m.html, /<strong>1月14日<\/strong>/);
  assert.match(m.text, /本年もどうぞよろしくお願いいたします。\nClosedhand\n/);
  assert.doesNotMatch(m.text + m.html, /undefined|\{\w+\}/);
});

test('both welcomes tell someone LINE is for about it, in their language wherever they are, and nothing tells anyone else', () => {
  const ja = { ...to, lang: 'ja-JP', zone: 'Asia/Tokyo' }, until = '2027-03-29T00:00:00Z';
  for (const [lang, zone, say] of [['ja-JP', 'Asia/Tokyo', /LINEをつなぐと/], ['zh-TW', 'Asia/Taipei', /連結 LINE 後/], ['th', 'Asia/Bangkok', /เชื่อมต่อ LINE/], ['id', 'Asia/Jakarta', /Hubungkan LINE/], ['en-US', 'Asia/Bangkok', /Connect LINE/], ['ja-JP', 'Europe/London', /LINEをつなぐと/], ['zh-TW', null, /連結 LINE 後/]])
    for (const m of [signupEmail({ ...to, lang, zone }), welcomeEmail({ ...to, lang, zone })]) for (const part of [m.text, m.html]) assert.match(part, say);
  assert.match(signupEmail({ ...ja, gift: true }).text, /LINEをつなぐと/);
  for (const m of [signupEmail({ ...ja, until }), signupEmail({ ...ja, until, gift: true }),
    ...[{ lang: 'en', zone: 'Europe/London' }, { lang: null, zone: null }, { lang: 'en', zone: 'Asia/Seoul' }, { lang: 'zh-HK', zone: 'Asia/Hong_Kong' }, { lang: 'de', zone: 'Asia/Bangkok' }].flatMap(o => [signupEmail({ ...ja, ...o }), welcomeEmail({ ...ja, ...o })])])
    assert.doesNotMatch(m.text + m.html, /LINE/);
});

test('a browser gets its own language, and English where there are no words for it', () => {
  for (const [tag, want] of [['ja-JP', 'ja'], ['zh-CN', 'zh'], ['zh-TW', 'zh-Hant'], ['zh-HK', 'zh-Hant'], ['es-ES', 'es'], ['es-MX', 'es-419'], ['pt-BR', 'pt'], ['en-IN', 'en'], ['xx', 'en'], ['', 'en'], [null, 'en'], ['not a tag', 'en']])
    assert.equal(wordsFor(tag).lang, want, String(tag));
});

test('what a sign-in gives is never read as HTML', () => {
  const { html } = signupEmail({ ...to, email: '"><b>@example.com', lang: 'ja' });
  assert.doesNotMatch(html, /"><b>@/);
});

test('one that carries an offer ends with a way to unsubscribe, in its language, and one without carries none', () => {
  const { newYearThanks, newsEmail } = require('../closedhand-com/lib/signup-email');
  const off = 'https://closedhand.com/unsubscribe?for=a.b', subscribe = 'https://closedhand.com/subscribe?for=a.b', until = '2027-03-29T00:00:00Z';
  for (const lang of Object.keys(WORDS)) {
    const say = WORDS[lang].unsubscribe;
    for (const m of [signupEmail({ ...to, lang, subscribe, off }), signupEmail({ ...to, lang, until, subscribe, off }), welcomeEmail({ ...to, lang, ends: until, subscribe, off }), newsEmail({ subject: 'x', message: 'y', baseUrl: to.baseUrl, lang, off })]) {
      assert.equal(m.off, off, lang);
      assert.ok(m.text.endsWith(`\n\n${say}\n${off}\n`) && m.html.includes(`<a href="${off}"`) && m.html.includes(say.replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';')), lang);
    }
    for (const m of [signupEmail({ ...to, lang, off }), signupEmail({ ...to, lang, until, off }), welcomeEmail({ ...to, lang, off })]) assert.ok(!m.off && !(m.text + m.html).includes('unsubscribe'), lang);
  }
  for (const m of [signupEmail({ ...to, until, gift: true, off }), newYearThanks({ ...to, ends: until, off })]) assert.equal(m.off, off);
});

test('news is as written: paragraphs, lines and addresses to press, with nothing read as HTML', () => {
  const { newsEmail } = require('../closedhand-com/lib/signup-email');
  const m = newsEmail({ subject: 'News', message: 'One <b>\ntwo {url}\n\nSee https://example.com/a?b=1&c=2. Or「https://example.com/x」。', baseUrl: to.baseUrl, off: 'https://closedhand.com/unsubscribe?for=a.b' });
  assert.match(m.html, /One &#60;b&#62;<br>two \{url\}<\/p><p[^>]*>See <a href="https:\/\/example\.com\/a\?b=1&#38;c=2"[^>]*>https:\/\/example\.com\/a\?b=1&#38;c=2<\/a>\. Or「<a href="https:\/\/example\.com\/x"/);
  assert.match(m.text, /^One <b>\ntwo \{url\}\n\nSee https:\/\/example\.com\/a\?b=1&c=2\. /);
});
