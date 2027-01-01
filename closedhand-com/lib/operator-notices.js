// Notices for the maintainer, never for the people using Closedhand: how many
// free days of Closedhand Managed Models have started, a burst of them
// (lib/capacity.js), and closedhand.com's sign-in at NEAR AI needing to be
// given again (lib/near-session.js). They go to the maintainer's
// own Closedhand: an account signed in with an email in OPERATOR_EMAILS (the
// maintainers, as for the insights page) collects them with
// its next check for the models (lib/addresses.js), and Closedhand says them
// in its chat. One its computer has not collected within an hour (asleep,
// offline, not running) is emailed to ASSISTANT_EMAIL_OPERATOR too, when
// sending email is set up (MAIL_*, as for the download link): the email is a
// copy, and the notice still reaches the maintainer's Closedhand when it next
// checks.
const { sendEmail } = require('./ses');

const WAIT = 3600 * 1000;

// Characters that change how text shows rather than what it says: control
// characters (a terminal's colour codes among them), the marks that reverse
// or isolate a run of text, and invisible ones. Named by their numbers, so
// none of them is ever in this file itself.
const HIDDEN = new RegExp('[' + [[0x00, 0x08], [0x0b, 0x1f], [0x7f, 0x9f], [0x61c, 0x61c], [0x200b, 0x200f], [0x2028, 0x202e], [0x2060, 0x206f], [0xfeff, 0xfeff]]
  .map(([from, to]) => String.fromCharCode(from) + '-' + String.fromCharCode(to)).join('') + ']', 'g');
const hasHidden = text => String(text).replace(HIDDEN, '') !== String(text);
// Someone else's words in a notice: on one line, with nothing hidden, no
// double quote that could end the quote early and make what follows read as
// closedhand.com's own words, cut at max, and between curly quotes.
function quote(text, max = 600) {
  const words = String(text || '').replace(HIDDEN, ' ').replace(/["“”„‟″〝〞＂«»]/g, "'").replace(/\s+/g, ' ').trim();
  const cut = words.length > max ? words.slice(0, max).replace(/\s+\S*$/, '') + '…' : words;
  return '“' + cut + '”';
}
// A short field someone else filled in (a platform, a version, an email):
// only the characters such a thing has, so it can never say anything else.
function field(text, max = 40, allowed = /[^A-Za-z0-9 ._+()@-]/g) {
  return String(text || '').replace(allowed, '').replace(/\s+/g, ' ').trim().slice(0, max);
}

function create({ db, env = process.env, request = fetch }) {
  const operators = new Set(String(env.OPERATOR_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean));

  // The notice's id, for what is deleted with it (lib/messages.js).
  async function queue(text) {
    return (await db.query('INSERT INTO operator_notices (text) VALUES ($1) RETURNING id', [text])).rows[0].id;
  }

  // Notices of what anyone can send (bug reports, messages from the website)
  // are told one by one up to a few an hour for each kind, so nobody can
  // flood the maintainer's chat; past that, one notice says more came in and
  // how to read them, and the rest wait in the list. The id, or null when
  // not told on its own.
  const perHour = Number.parseInt(env.OPERATOR_NOTICES_PER_HOUR || '10', 10);
  const told = new Map(); // kind -> { at, count }
  async function queueSome(kind, text, more) {
    const now = Date.now(), t = told.get(kind);
    const hour = t && now - t.at < 3600000 ? t : { at: now, count: 0 };
    told.set(kind, hour);
    hour.count++;
    if (hour.count <= perHour) return queue(text);
    if (hour.count === perHour + 1) await queue(more);
    return null;
  }

  // The notices waiting for this account, when it is the maintainer's; each
  // is handed over once, and only one request at a time can take it.
  async function collect(ownerId) {
    if (!operators.size || !ownerId) return [];
    // Only a sign-in whose provider vouches for the address: Microsoft can
    // carry an address nobody checked, and these are the maintainer's figures.
    const who = (await db.query('SELECT email, email_verified FROM owners WHERE id = $1', [ownerId])).rows[0];
    if (!who?.email || who.email_verified !== true || !operators.has(who.email.trim().toLowerCase())) return [];
    const taken = await db.query(
      `UPDATE operator_notices SET delivered_at = now() WHERE id IN (
         SELECT id FROM operator_notices WHERE delivered_at IS NULL ORDER BY seq LIMIT 20 FOR UPDATE SKIP LOCKED)
       RETURNING id, text, seq`);
    return taken.rows.sort((a, b) => Number(a.seq) - Number(b.seq)).map(({ id, text }) => ({ id, text }));
  }

  // Run hourly: a notice waiting an hour goes by email too, once.
  async function emailStale(now = Date.now()) {
    const to = String(env.ASSISTANT_EMAIL_OPERATOR || '').trim();
    const mail = { region: env.MAIL_SES_REGION, from: env.MAIL_FROM, key: env.MAIL_AWS_ACCESS_KEY_ID, secret: env.MAIL_AWS_SECRET_ACCESS_KEY };
    if (!to || !mail.region || !mail.from || !mail.key || !mail.secret) return 0;
    const stale = (await db.query(
      'SELECT id, text FROM operator_notices WHERE delivered_at IS NULL AND emailed_at IS NULL AND created_at < $1 ORDER BY seq LIMIT 20',
      [new Date(now - WAIT)])).rows;
    let sent = 0;
    for (const notice of stale) {
      try {
        await sendEmail(mail, { to, subject: notice.text.slice(0, 120), text: notice.text }, request);
        await db.query('UPDATE operator_notices SET emailed_at = now() WHERE id = $1', [notice.id]);
        sent++;
      } catch (e) { console.error('[operator] notice not emailed:', e.message); }
    }
    return sent;
  }

  // An account as the maintainer's notices name it: its sign-in's email and
  // provider, or that it was made with an account number, and its personal URL.
  // handle is what tools/accounts.js finds it by.
  async function who(ownerId) {
    const row = (await db.query('SELECT o.email, o.provider, a.hostname FROM owners o LEFT JOIN addresses a ON a.owner_id = o.id WHERE o.id = $1', [ownerId])).rows[0] || {};
    const by = { google: 'Google', microsoft: 'Microsoft' }[row.provider] || row.provider || 'a sign-in';
    // A Microsoft account's email is whatever its directory says: only an email's characters.
    const email = row.email && field(row.email, 254, /[^A-Za-z0-9.!#$%&'*+/=?^_`{|}~@-]/g);
    const name = row.provider === 'anonymous' ? 'an account made with an account number' : `${email || 'an account with no email'} (${by})`;
    return { name: name + (row.hostname ? ', ' + row.hostname : ''), handle: row.hostname || row.email || null };
  }

  // "No card yet. " for someone who has never subscribed or paid ahead, said
  // in the news of their sign-up: silence read as either.
  async function cardNote(ownerId) {
    const paid = (await db.query('SELECT 1 FROM plus_subscriptions WHERE owner_id = $1 UNION ALL SELECT 1 FROM ahead_plans WHERE owner_id = $1 LIMIT 1', [ownerId])).rowCount;
    return paid ? '' : 'No card yet. ';
  }

  return { queue, queueSome, collect, emailStale, who, cardNote };
}

module.exports = { create, quote, field, HIDDEN, hasHidden };
