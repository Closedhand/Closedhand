// The emails signing up sends, each with one button, for the next thing that
// person hasn't done: to someone who hasn't started their free trial, the trial
// (straight to paying, lib/plus.js emailLink); to someone who has, the
// download. Both say which sign-in to use, which is what brings the personal
// URL held for them. One reminder goes in the morning two days later if no
// computer has claimed the URL, with the same button they still have to press
// (lib/addresses.js). All come in the language of the browser they signed up
// in (lib/signup-words.js), and each stands alone: none sends anyone to look
// for another email. The download's link is /start, which on a computer goes on to the
// download and on a phone says to open it on a computer. Someone who sets
// Closedhand up straight on a computer gets a welcome of their own instead
// (welcomeEmail). Every email has the logo at the top, the same picture for
// everyone, with the name beside it as text for mail that shows no pictures.
// Any that carries an offer ends with a way to unsubscribe (lib/emails.js),
// given back as off.
const { WORDS, wordsFor, NEW_YEAR, NEW_YEAR_THANKS, LINE } = require('./signup-words');
const { forLine } = require('../public/line-places');
const PROVIDER = { google: 'Google', microsoft: 'Microsoft' };
const safe = s => String(s).replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');

const withLine = (line, tag, zone, lang) => (LINE[tag] && forLine(zone, lang) ? [line, LINE[tag]] : line);

// until: when the held personal URL is let go, for the reminder. lang: the
// browser's language tag. gift: they have the New Year one, which comes first
// (in English where it isn't written in theirs). zone: where they are.
// subscribe: the link to paying, for those who can. more: it adds 7 free days,
// for those already told so (lib/plus.js promised). card: their free trial is
// the subscription's, with a card (lib/included-ai.js needsNoCard), at price a
// month after it, where that is known. begun: it has started. off: the link to
// unsubscribe, for when it carries an offer.
function signupEmail({ hostname, email, provider, baseUrl, until = null, lang = null, zone = null, gift = false, subscribe = null, more = false, card = false, price = null, begun = false, off = null }) {
  const { lang: tag, words, dates } = wordsFor(gift && !NEW_YEAR[wordsFor(lang).lang] ? 'en' : lang), w = gift ? { ...words, ...NEW_YEAR[tag] } : words, link = baseUrl + '/start?sent=1';
  const day = until && new Date(until).toLocaleDateString(dates, { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
  const said = { provider: PROVIDER[provider], email, url: hostname, day, deadline: w.deadline, price };
  const fill = (line, html) => (html ? safe(line) : line).replace(/\{(\w+)\}/g, (_, k) => (html && ['url', 'deadline'].includes(k) ? `<strong>${safe(said[k])}</strong>` : html ? safe(said[k]) : said[k]));
  const held = until ? [w.until] : [], bye = [w.bye, 'Closedhand'], small = [...(until ? [w.only] : []), w.ignore], stop = off && { say: w.unsubscribe, link: off };
  // Their free trial to start: that, and the free way in one quiet line.
  if (card && subscribe && !gift) {
    const offer = [w.trial, ...(price ? [w.after] : [])].join(/^(ja|zh)/.test(tag) ? '' : ' ');
    return { subject: until ? w.readySubject : w.subject, ...page({ baseUrl, tag, top: [until ? w.unstarted : w.hello, offer], button: w.start, link: subscribe, under: [w.falls], rest: [w.own, w.account, ...held, bye], small, fill, off: stop }) };
  }
  // Just started: that it has, and the download.
  if (begun && !until && !gift) return { subject: w.begunSubject, ...page({ baseUrl, tag, top: [w.begun, withLine(w.beyond, tag, zone, lang)], button: w.button, link, under: [w.phone], rest: [w.account, bye], small, fill }) };
  // Before the button, under it, and the small print.
  const next = until ? w.nextAgain : withLine(gift ? w.nextAgain : w.next, tag, zone, lang);
  const top = gift ? [w.days, next] : [...(until ? [next] : [w.hello, next]), ...(subscribe || card ? [] : [w.days])];
  const rest = [w.same, ...held, gift ? w.wish : bye];
  return {
    subject: until || gift ? w.subjectAgain : w.subject,
    ...page({ baseUrl, tag, top, button: w.button, link, under: [w.phone], more: subscribe && { say: [w.days, more ? w.more : w.early], button: w.subscribe, link: subscribe }, rest, small, fill, off: (gift || subscribe) && stop }),
  };
}

// The email's text and HTML: paragraphs, a button with a line under it, a
// second thing to do with its own button, more paragraphs (several lines of one
// as an array), the small print and the way to unsubscribe.
function page({ baseUrl, tag, top, button = null, link, under = [], more = null, rest, small, fill, off = null }) {
  const lines = x => [].concat(x);
  const p = (x, style = '') => `<p style="margin:0 0 16px;${style}">${lines(x).map(l => fill(l, true)).join('<br>')}</p>`;
  const press = (label, href, after) => `<p style="margin:24px 0 ${after}px"><a href="${safe(href)}" style="display:inline-block;padding:12px 22px;border-radius:10px;background:#1c1a17;color:#fffdf8;text-decoration:none;font-weight:600">${safe(label)}</a></p>`;
  const quiet = 'font-size:13px;color:#77716a';
  return {
    ...(off ? { off: off.link } : {}),
    text: [...top, ...(button ? [`${button}\n${link}`] : []), ...under, ...(more ? [more.say, `${more.button}\n${more.link}`] : []), ...rest, ...(small.length ? [small] : []), ...(off ? [`${off.say}\n${off.link}`] : [])].map(x => lines(x).map(l => fill(l)).join('\n')).join('\n\n') + '\n',
    html: `<!doctype html><html lang="${tag}"><head><meta charset="utf-8"></head><body style="margin:0;padding:32px 20px;font:16px/1.6 -apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#1c1a17;background:#fffdf8"><div style="max-width:480px;margin:0 auto">`
      + `<p style="margin:0 0 28px;font:500 22px/36px Georgia,serif;letter-spacing:-0.01em"><img src="${safe(baseUrl)}/email-logo.png" width="36" height="36" alt="" style="vertical-align:middle;margin-right:10px;border:0">Closedhand</p>`
      + top.map(x => p(x)).join('')
      + (button ? press(button, link, under.length ? 8 : 24) : '')
      + (under.length ? p(under, 'margin-bottom:24px;font-size:14px;color:#77716a') : '')
      + (more ? p(more.say) + press(more.button, more.link, 24) : '') + rest.map(x => p(x)).join('') + (small.length ? p(small, quiet) : '')
      + (off ? `<p style="margin:24px 0 0;${quiet}"><a href="${safe(off.link)}" style="color:#77716a">${safe(off.say)}</a></p>` : '') + '</div></body></html>',
  };
}

// The welcome once Closedhand is set up on a computer, to someone no email has
// welcomed yet: their personal URL to open, and, while their free days run,
// the day they end and what subscribing adds. zone: where they are.
function welcomeEmail({ hostname, baseUrl, lang = null, zone = null, ends = null, subscribe = null, off = null }) {
  const { lang: tag, words: w, dates } = wordsFor(lang), said = { url: hostname };
  if (ends) {
    const on = timeZone => new Date(ends).toLocaleDateString(dates, { day: 'numeric', month: 'long', timeZone });
    try { said.day = on(zone || 'UTC'); } catch (_) { said.day = on('UTC'); }
  }
  const fill = (line, html) => (html ? safe(line) : line).replace(/\{(\w+)\}/g, (_, k) => (html ? `<strong>${safe(said[k])}</strong>` : said[k]));
  const more = ends && subscribe ? { say: [w.running, w.more], button: w.subscribe, link: subscribe } : null;
  return { subject: w.subject, ...page({ baseUrl, tag, top: [w.hello, withLine(w.ready, tag, zone, lang)], button: w.open, link: 'https://' + hostname, more, rest: [[w.bye, 'Closedhand']], small: [w.ignore], fill, off: more && off && { say: w.unsubscribe, link: off } }) };
}

// The New Year thank you to someone in Japan already using Closedhand: their
// free days were made 14, and the day they now end.
function newYearThanks({ hostname, ends, baseUrl, off = null }) {
  const w = NEW_YEAR_THANKS, day = new Date(ends).toLocaleDateString('ja', { day: 'numeric', month: 'long', timeZone: 'Asia/Tokyo' });
  const fill = (line, html) => (html ? safe(line) : line).replace('{day}', html ? `<strong>${day}</strong>` : day);
  return { subject: w.subject, ...page({ baseUrl, tag: 'ja', top: [w.hello, w.gift], button: w.button, link: 'https://' + hostname, rest: [w.tell, NEW_YEAR.ja.wish], small: [w.why], fill, off: off && { say: WORDS.ja.unsubscribe, link: off } }) };
}

// News the maintainer wrote (lib/emails.js), as written: a blank line starts a
// new paragraph, and an address can be pressed. lang: the reader's, for the way
// to unsubscribe.
function newsEmail({ subject, message, baseUrl, lang = null, off }) {
  const { lang: tag, words: w } = wordsFor(lang), address = /(https?:\/\/[^\s<>"'。、）」』]*[^\s<>"'。、）」』.,;:!?)])/;
  const fill = (line, html) => (html ? line.split(address).map((x, i) => (i % 2 ? `<a href="${safe(x)}" style="color:#1c1a17">${safe(x)}</a>` : safe(x))).join('') : line);
  return { subject, ...page({ baseUrl, tag, top: message.split(/\n\s*\n/).map(x => x.split('\n')), rest: [], small: [], fill, off: { say: w.unsubscribe, link: off } }) };
}

// When the reminder goes: at nine in the morning, two days on, where they are,
// as people sign up on a phone at any hour of the night. zone is their
// browser's; without one that is known, exactly two days on.
function remindAt(zone, now = Date.now()) {
  const plain = new Date(now + 2 * 86400000);
  if (typeof zone !== 'string' || zone.length > 60) return plain;
  let clock;
  try { clock = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }); } catch (_) { return plain; }
  // The clock there at a moment, read as if it were UTC.
  const there = t => { const p = Object.fromEntries(clock.formatToParts(t).map(x => [x.type, Number(x.value)])); return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute); };
  const today = new Date(there(now)), nine = Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 2, 9);
  return new Date(nine - (there(nine) - nine));
}

module.exports = { signupEmail, welcomeEmail, newYearThanks, newsEmail, remindAt };
