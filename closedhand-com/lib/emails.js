// Every email closedhand.com sends people goes through here: recorded, so the
// insights page can show who was sent what and whether it arrived, and with a
// way to unsubscribe on any that carries news or an offer. Also the news the
// maintainer writes there, sent to the people chosen, one at a time. Nobody
// who unsubscribed, whose address doesn't work, who reported an email as
// spam, or who deleted their account is ever sent news.
const crypto = require('node:crypto');
const { sendEmail } = require('./ses');
const { newsEmail } = require('./signup-email');
const { equal } = require('./session');
const { saidBy } = require('./visits');
const { createPgClient } = require('./db-driver-pg');
const { mustWrite } = require('./assistant-mail-relay');

const SUPPORT = 'support@closedhand.com';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Of an owner o: an address news can go to.
const CAN_GET_NEWS = `o.email <> '' AND o.email_verified AND o.provider <> 'anonymous'
  AND NOT EXISTS (SELECT 1 FROM email_offs f WHERE f.email = lower(o.email))
  AND NOT EXISTS (SELECT 1 FROM emails b WHERE lower(b.to_email) = lower(o.email) AND b.state IN ('bounced', 'complained'))`;

function create({ db, env = process.env, request = fetch, baseUrl, pace = 100 }) {
  const mail = { region: env.MAIL_SES_REGION, from: env.MAIL_FROM, key: env.MAIL_AWS_ACCESS_KEY_ID, secret: env.MAIL_AWS_SECRET_ACCESS_KEY };
  const store = createPgClient({ pool: db });
  const ready = () => Object.values(mail).every(Boolean);

  // The link in an email that unsubscribes its account's address, signed, so
  // it works with nobody signed in and only for that account.
  const mark = ownerId => crypto.createHmac('sha256', String(env.TOKEN_ENCRYPTION_KEY || '')).update('unsubscribe-link:' + ownerId).digest('base64url');
  const offLink = ownerId => `${baseUrl}/unsubscribe?for=${ownerId}.${mark(ownerId)}`;
  const linkedOwner = value => {
    const [, id, signature] = /^([0-9a-f-]{36})\.([\w-]{43})$/.exec(String(value || '')) || [];
    return id && equal(signature, mark(id)) ? id : null;
  };
  const isOff = async email => (await db.query('SELECT 1 FROM email_offs WHERE email = lower($1)', [email])).rowCount > 0;
  // The account's address, or the one it was last emailed at once deleted.
  async function addressOf(ownerId) {
    return (await db.query(`SELECT email FROM (SELECT email, 0 AS n, now() AS at FROM owners WHERE id = $1 AND email <> ''
      UNION ALL SELECT to_email, 1, sent_at FROM emails WHERE owner_id = $1) x ORDER BY n, at DESC LIMIT 1`, [ownerId])).rows[0]?.email || null;
  }

  // One email, as signup-email.js writes it: off is its unsubscribe link, when
  // it has one, which mail apps show as their own button too.
  const deliver = (to, { off = null, ...email }) => sendEmail(mail, { to, replyTo: SUPPORT, ...email,
    headers: off ? { 'List-Unsubscribe': `<${off}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } : null }, request);
  // Sent, and what Amazon may have said of it already.
  async function done(id, messageId) {
    await db.query("UPDATE emails SET state = 'sent', message_id = $2 WHERE id = $1", [id, messageId]);
    if (!messageId) return;
    const said = (await db.query('SELECT event_id, event FROM mail_relay_feedback WHERE provider_id = $1', [messageId])).rows;
    for (const s of said) if (await cameBack(store, messageId, stateOf(s.event))) await db.query('DELETE FROM mail_relay_feedback WHERE event_id = $1', [s.event_id]);
  }
  async function send({ ownerId, to, kind, email }) {
    const { id } = (await db.query('INSERT INTO emails (owner_id, to_email, kind, subject) VALUES ($1, $2, $3, $4) RETURNING id', [ownerId, to, kind, email.subject])).rows[0];
    let messageId;
    try { messageId = await deliver(to, email); }
    catch (e) { await db.query("UPDATE emails SET state = 'failed' WHERE id = $1", [id]); throw e; }
    await done(id, messageId).catch(e => console.error('[emails] not recorded:', e.message));
  }

  // The language each person's browser asked for and the country it was in.
  const browsers = ids => db.query(`SELECT o.id, h.lang AS held, v.detail, v.country FROM owners o
      LEFT JOIN LATERAL (SELECT lang FROM held_names WHERE owner_id = o.id ORDER BY created_at DESC LIMIT 1) h ON true
      LEFT JOIN LATERAL (SELECT detail, country FROM visits WHERE kind = 'arrive' AND detail IS NOT NULL AND visitor IN (
          SELECT s.visitor FROM visits s LEFT JOIN setup_installs i USING (install) WHERE s.owner_id = o.id OR (o.email <> '' AND lower(i.email) = lower(o.email)))
        ORDER BY at DESC LIMIT 1) v ON true
      WHERE $1::uuid[] IS NULL OR o.id = ANY($1::uuid[])`, [ids]).then(r => new Map(r.rows.map(b => [b.id, { lang: b.held || saidBy(b.detail).lang, country: b.country || null }])));

  // For the insights page: each account's language, country and whether its
  // address takes news, every email sent, newest first, and the news.
  async function list() {
    const [seen, people, sent, news] = await Promise.all([
      browsers(null),
      db.query(`SELECT o.id, (${CAN_GET_NEWS}) AS ok FROM owners o`),
      db.query(`SELECT owner_id, to_email, kind, subject, news_id, state, sent_at, EXISTS (SELECT 1 FROM email_offs f WHERE f.email = lower(to_email)) AS off FROM emails ORDER BY sent_at DESC LIMIT 5000`),
      db.query(`SELECT n.*, count(e.id)::int AS people, count(e.id) FILTER (WHERE e.state = 'delivered')::int AS arrived,
          count(e.id) FILTER (WHERE e.state IN ('bounced', 'failed', 'complained'))::int AS failed, count(e.id) FILTER (WHERE e.state IN ('waiting', 'sending'))::int AS waiting
        FROM email_news n LEFT JOIN emails e ON e.news_id = n.id GROUP BY n.id ORDER BY n.created_at DESC LIMIT 200`),
    ]);
    const offs = new Set((await db.query('SELECT o.id FROM owners o JOIN email_offs f ON f.email = lower(o.email)')).rows.map(r => r.id));
    return { ready: ready(), people: people.rows.map(p => ({ id: p.id, ok: p.ok, off: offs.has(p.id), ...seen.get(p.id) })), sent: sent.rows, news: news.rows };
  }

  // News as one person gets it.
  const written = (ownerId, { subject, message }, lang) => newsEmail({ subject, message, baseUrl, lang, off: offLink(ownerId) });
  const clean = b => {
    const subject = String(b?.subject || '').replace(/\s+/g, ' ').trim(), message = String(b?.message || '').replace(/\r\n?/g, '\n').trim();
    return subject && message && subject.length <= 200 && message.length <= 20000 ? { subject, message } : null;
  };
  async function test(ownerId, news) {
    const to = await addressOf(ownerId);
    await deliver(to, written(ownerId, news, (await browsers([ownerId])).get(ownerId)?.lang));
    return to;
  }
  // To those of the people chosen who can be sent it. id is made by the page,
  // so the same press arriving twice sends once.
  async function queue({ id, ids, who, ...news }) {
    const client = await db.connect();
    let count;
    try {
      await client.query('BEGIN');
      const made = await client.query('INSERT INTO email_news (id, subject, message, sent_to) VALUES ($1, $2, $3, $4) ON CONFLICT (id) DO NOTHING', [id, news.subject, news.message, who || null]);
      count = made.rowCount ? (await client.query(`INSERT INTO emails (owner_id, to_email, kind, subject, news_id, state)
        SELECT DISTINCT ON (lower(o.email)) o.id, o.email, 'news', $2, $3, 'waiting' FROM owners o WHERE o.id = ANY($1::uuid[]) AND ${CAN_GET_NEWS}`, [ids, news.subject, id])).rowCount : null;
      await client.query('COMMIT');
    } catch (e) { await client.query('ROLLBACK').catch(() => {}); throw e; }
    finally { client.release(); }
    return count;
  }
  // Sends what is waiting, one at a time. Each is marked before it goes, so it
  // can never go twice, and asked again whether it still may: someone can
  // unsubscribe or delete their account while the others are sent.
  // Asked again while it runs, it looks once more before it stops.
  let going = null, asked = false;
  const goOn = () => { asked = true; return (going ||= sendWaiting().finally(() => { going = null; })); };
  async function sendWaiting() {
    while (ready()) {
      asked = false;
      const e = (await db.query(`UPDATE emails SET state = 'sending', sent_at = now() WHERE id = (SELECT id FROM emails WHERE state = 'waiting' ORDER BY sent_at, id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`)).rows[0];
      if (!e && asked) continue;
      if (!e) break;
      const still = (await db.query(`SELECT 1 FROM owners o WHERE o.id = $1 AND lower(o.email) = lower($2) AND ${CAN_GET_NEWS}`, [e.owner_id, e.to_email])).rowCount;
      if (!still) { await db.query("UPDATE emails SET state = 'left-out' WHERE id = $1", [e.id]); continue; }
      const news = (await db.query('SELECT subject, message FROM email_news WHERE id = $1', [e.news_id])).rows[0];
      let messageId;
      try { messageId = await deliver(e.to_email, written(e.owner_id, news, (await browsers([e.owner_id])).get(e.owner_id)?.lang)); }
      catch (err) {
        console.error('[emails] news not sent:', err.message);
        await db.query("UPDATE emails SET state = 'failed' WHERE id = $1", [e.id]);
        continue;
      }
      await done(e.id, messageId);
      await new Promise(r => setTimeout(r, pace));
    }
  }

  // The page the link in an email opens: a button, as mail scanners open
  // every link. A mail app's own Unsubscribe button posts here itself.
  function register(app, { render, languages, missing }) {
    app.use('/unsubscribe', (req, res, next) => { res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex' }); next(); });
    const shown = (req, res, off) => {
      const html = render('unsubscribe.html', languages.of(req, res));
      res.type('html').send(off ? html.replace('<div id="ask">', '<div id="ask" hidden>').replace('<div id="done" hidden>', '<div id="done">') : html);
    };
    const answer = change => async (req, res) => {
      const ownerId = linkedOwner(req.query.for);
      if (!ownerId) return missing(req, res);
      try {
        const email = await addressOf(ownerId);
        if (change && email) await db.query('INSERT INTO email_offs (email) VALUES (lower($1)) ON CONFLICT DO NOTHING', [email]);
        shown(req, res, change || (!!email && await isOff(email)));
      } catch (e) {
        console.error('[emails] unsubscribe:', e.message);
        res.status(503).type('text/plain').send('Could not do that just now. Please try again.');
      }
    };
    app.get('/unsubscribe', answer(false));
    app.post('/unsubscribe', answer(true));
  }

  return { ready, send, isOff, offLink, list, clean, written, test, queue, goOn, register };
}

// What Amazon says became of an email: whether it was one of these, so the
// assistant email worker, which hears it, knows it is dealt with.
const stateOf = event => ({ Delivery: 'delivered', Complaint: 'complained', Bounce: event.bounce?.bounceType === 'Permanent' ? 'bounced' : 'failed' })[event.notificationType || event.eventType] || null;
async function cameBack(store, messageId, state) {
  const [email] = (state && mustWrite(await store.from('emails').select('id,state').eq('message_id', messageId))) || [];
  if (!email) return false;
  if (['sending', 'sent'].includes(email.state) || ['bounced', 'complained'].includes(state)) mustWrite(await store.from('emails').update({ state }).eq('id', email.id));
  return true;
}

module.exports = { create, cameBack, UUID };
