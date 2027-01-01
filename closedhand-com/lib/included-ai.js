// The AI that comes with Closedhand. When an account claims its personal URL,
// closedhand.com makes it a key of its own at the LLM provider Closedhand
// Managed Models run on, and hands it, once, to the computer that claimed.
// That computer then talks to the provider directly, so no message ever
// passes through here; what stays here is the provider's id for the key and
// when its free 7 days end.
//
// The provider is NEAR AI's private inference (lib/included-ai-near.js), which
// makes, reads, limits and deletes the keys. Computers follow the provider
// and models closedhand.com names.
//
// A key's limit is a lifetime total, never reset by the provider. An account
// has one key: claiming again makes a new key with whatever was left and the
// same end date, and deletes the old one.
//
// The start is 7 free days (INCLUDED_AI_TRIAL_DAYS) with a ceiling of their
// own (INCLUDED_AI_TRIAL_USD); the hourly sweep stops the key when they are
// over, unless a subscription has taken over. They are given once per
// person, ever, but for a gift of more (owners.gift_days) and the 7 more that
// subscribing during them adds, once (starter_grants keeps a one-way fingerprint of the sign-in,
// also after the account is deleted, with what an account deleted during
// them left: a new account with that sign-in gets the rest, to the same end,
// and never more), to at most a few people per internet
// connection (an IPv6 /48) and per organisation (a Google Workspace domain or
// a Microsoft directory; personal accounts have none) a month, and to at most
// so many a day in all, so nobody can collect them by making account after
// account and draining the credit every key draws on. The maintainer is told
// when an organisation or the day reaches its limit, to raise it if those are
// real people; otherwise how many start is never a reason to refuse anyone:
// lib/capacity.js tells the maintainer in time to raise the limits instead.
//
// The key made when the personal URL is claimed has only enough to set
// Closedhand up (INCLUDED_AI_UNCONNECTED_USD), so setup goes on as it always
// has; the rest of the free days' ceiling is added once the computer answers
// at its personal URL through the relay (connected). A claim scripted without
// a computer behind it gets next to nothing.
//
// Closedhand picks the models (INCLUDED_AI_MODELS) and can change them
// without a release: each computer asks for the current pick every hour
// (current) and switches itself over.
// Once the person has had the free days, from a connection that has had them
// often, without the provider's settings, or with the provider unreachable,
// the claim goes on without a key and setup asks for an LLM provider instead.
//
// The subscription (lib/plus.js) continues it: a subscriber's key gets a
// month's fair use (INCLUDED_AI_FAIR_USE_USD) for each month, from the day of
// the month they subscribed (as Polar renews it; a subscription paid every 6
// or 12 months has a month's fair use for each month of its period), and
// another for a month they paid to carry on past it. What the month before left unused
// carries into a paid month as it begins, up to one month's fair use, so
// nobody holds more than two months; the Terms say so, nothing else does. A
// subscriber is never held to the free days' limits; one whose account has
// no key gets one the next time their computer asks (collect), and an ended
// subscription stops the key.
//
// Paying ahead in crypto (lib/ahead.js) is the same in every way but how it
// is paid: each month of a plan has the same fair use, from the day the plan
// began, carrying on past it the same, and a plan that ends stops the key. A
// plan running stands in for a subscription wherever one is asked about.
//
// The maintainer's own account (lib/maintainer.js) has Managed Models with no
// charge and no Polar: the same monthly fair use as a subscriber, renewing on
// the first of each month with the same carry-over, never free days, and never
// stopped by the sweep or a subscription ending, whatever Polar says.
const crypto = require('crypto');
const { isMaintainer } = require('./maintainer');
const { monthIn, fairUseMonth } = require('./months');
const { encryptString, decryptString } = require('./crypto-tokens');
const { orgOf } = require('./owners');

const cents = n => Math.round(n * 100) / 100;
const DAY = 24 * 3600 * 1000;

// The first groups of an IPv6 address, written one way, or null for IPv4.
function prefix(ip, groups) {
  const text = String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (!text) return null;
  if (!text.includes(':')) return text;
  const [head, tail = ''] = text.split('::');
  const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const full = text.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return full.slice(0, groups).map(part => parseInt(part || '0', 16).toString(16)).join(':');
}
// The part of an address that is one connection: all of an IPv4 address, the
// first half of an IPv6 one (a home gets a whole /64).
const connection = ip => prefix(ip, 4);
// The part of an address one customer of an internet provider can hold, for
// the limits on what can be collected again and again (free days, personal
// URLs waiting to connect): all of an IPv4 address, the first three groups of
// an IPv6 one, as a provider can hand one customer a whole /48 of /64s.
const network = ip => { const p = prefix(ip, 3); return p && p.includes(':') ? p + '::/48' : p; };

// A paid month's fair use, in one place: the misuse watch had its own, 15.
const fairUseUsd = (env) => Number(env.INCLUDED_AI_FAIR_USE_USD || 50);

function create({ db, env = process.env, request = fetch, notices = null }) {
  const keys = require('./included-ai-near').create({ db, env, request, notices });
  const fairUse = fairUseUsd(env);
  const trialUsd = Number(env.INCLUDED_AI_TRIAL_USD || 20);
  const trialDays = Number(env.INCLUDED_AI_TRIAL_DAYS || 7);
  // The free days that need no card are for accounts made before this, which
  // were told of them. Everyone since starts the subscription's free trial
  // instead (lib/plus.js trialDays); one started before setting Closedhand up
  // begins there, cancelled by then or not.
  const cardFrom = new Date(env.INCLUDED_AI_CARD_FROM || '2027-01-01T18:30:00Z');
  const needsNoCard = async ownerId => (await db.query(`SELECT 1 FROM owners WHERE id = $1 AND (created_at < $2
    OR EXISTS (SELECT 1 FROM plus_subscriptions WHERE owner_id = $1 AND waiting_setup))`, [ownerId, cardFrom])).rowCount > 0;
  // What subscribing during the free days adds to them, on the same terms.
  const extraDays = trialDays;
  // The maintainer's own month: no fair use, only a ceiling a runaway job
  // would meet, so their Closedhand is never held to what subscribers get.
  const maintainerUsd = Number(env.INCLUDED_AI_MAINTAINER_USD || 500);
  // Ten, so an office or a household sharing one connection all get theirs,
  // while one connection can't collect it again and again.
  const perConnection = Number(env.INCLUDED_AI_PER_CONNECTION || 10);
  // Twenty a month for one organisation's work or school sign-ins, so a team
  // gets theirs while nobody can make accounts in a directory of their own
  // and collect them; and a hundred a day in all, a ceiling on what account
  // farming could draw from the credit every key shares before anyone looks.
  const perOrg = Number(env.INCLUDED_AI_PER_ORG || 20);
  const perDay = Number(env.INCLUDED_AI_GRANTS_PER_DAY || 100);
  // What a key has before its personal URL first connects: enough to check
  // the models and set Closedhand up, and little to anyone without a computer.
  const unconnectedUsd = Math.max(0, Number(env.INCLUDED_AI_UNCONNECTED_USD || 0.5));
  const pepper = String(env.TOKEN_ENCRYPTION_KEY || '');
  const fingerprint = (kind, text) => crypto.createHmac('sha256', pepper).update('included-ai-' + kind + ':' + text).digest('hex');
  const list = value => String(value || '').split(',').map(s => s.trim()).filter(Boolean);
  const models = list(env.INCLUDED_AI_MODELS || keys.defaults.models);
  // The chat model's name as the person reads it in Settings and setup.
  const modelName = String(env.INCLUDED_AI_MODEL_NAME || keys.defaults.name).trim().slice(0, 80);
  const enabled = () => keys.configured() && pepper.length >= 16 && fairUse > 0 && trialUsd > 0 && trialDays > 0 && models.length > 0;

  // Deletes a key at the provider now; one that can't be deleted yet waits in
  // retired_ai_keys for the hourly sweep, so it never stays live unlisted.
  async function discard(id) {
    try {
      await keys.drop(id);
      await db.query('DELETE FROM retired_ai_keys WHERE key_id = $1', [id]);
    } catch (error) {
      console.error('[included ai] a key waits to be deleted:', error.message);
      await db.query('INSERT INTO retired_ai_keys (key_id) VALUES ($1) ON CONFLICT DO NOTHING', [id]).catch(() => {});
    }
  }
  // One change to an account's key at a time: two at once read the same key,
  // and a month begun beside a replacement took the old key's use for the new
  // one's.
  const queues = new Map();
  const alone = fn => (ownerId, ...rest) => {
    const turn = (queues.get(ownerId) || Promise.resolve()).then(() => fn(ownerId, ...rest));
    const done = turn.catch(() => {}).then(() => { if (queues.get(ownerId) === done) queues.delete(ownerId); });
    queues.set(ownerId, done);
    return turn;
  };

  // A key just replaced takes no new requests, and stays an hour: what was
  // still running on it is billed as it ends, and comes off the new key
  // (settleReplaced). Deleted at once, that use was never counted, and
  // replacing keys again and again made the fair use endless.
  const SETTLES_MS = 3600 * 1000;
  async function replaced(ownerId, id, old) {
    if (!old) return discard(id);
    try {
      await db.query('INSERT INTO retired_ai_keys (key_id, owner_id, used_usd) VALUES ($1, $2, $3) ON CONFLICT (key_id) DO UPDATE SET owner_id = $2, used_usd = $3', [id, ownerId, Number(old.usage) || 0]);
      await keys.setLimit(id, Number(old.usage) || 0);
    } catch (error) {
      console.error('[included ai] a replaced key could not be stopped:', error.message);
      await discard(id);
    }
  }
  // What the account's replaced keys have been billed since, off the key it holds now.
  async function settleReplaced(ownerId) {
    const rows = (await db.query('SELECT key_id, used_usd FROM retired_ai_keys WHERE owner_id = $1', [ownerId])).rows;
    if (!rows.length) return;
    const fresh = new Map((await keys.allKeys()).map(k => [k.id, k]));
    for (const row of rows) {
      const was = fresh.get(row.key_id), more = was ? Number(was.usage) - Number(row.used_usd) : 0;
      if (!(more > 0.0001)) continue;
      const held = (await db.query('SELECT key_id, base_for FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
      const key = held && fresh.get(held.key_id);
      if (!key) continue;
      const limit = Number(key.limit) - more;
      await keys.setLimit(held.key_id, Math.max(Number(key.usage) || 0, limit));
      key.limit = limit;
      if (held.base_for) await db.query('UPDATE included_ai_keys SET base_usd = COALESCE(base_usd, 0) - $2 WHERE owner_id = $1', [ownerId, more]);
      await db.query('UPDATE retired_ai_keys SET used_usd = $2 WHERE key_id = $1', [row.key_id, Number(was.usage)]);
    }
  }
  // A new key for an account that holds one, at most ten times a day, and twice
  // with nothing left on it: requests sent together can pass a key's limit
  // before the first is billed, and each new key would let them again.
  const swappable = async (ownerId, left) => {
    const most = left > 0.01 ? 10 : 2;
    const ok = (await db.query(`UPDATE included_ai_keys SET swaps = CASE WHEN swapped_on = current_date THEN swaps + 1 ELSE 1 END, swapped_on = current_date
      WHERE owner_id = $1 AND (swapped_on IS DISTINCT FROM current_date OR swaps < $2) RETURNING 1`, [ownerId, most])).rowCount > 0;
    if (!ok) console.log('[included ai] no new key: this account has had its ' + most + ' today');
    return ok;
  };

  // Each key its own name: NEAR refuses a second key with a name already in
  // use (409), and claiming again makes the new key before the held one goes.
  const makeKey = (ownerId, usd) => keys.makeKey('Closedhand ' + ownerId + ' ' + crypto.randomBytes(4).toString('hex'), usd);
  const maintainer = ownerId => isMaintainer(db, env, ownerId);

  // The maintainer's months run from the first of each calendar month (UTC).
  const calendarMonth = (now = new Date()) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  // The maintainer's key, made now: a month of fair use. Claiming again makes
  // a new one that carries on from the key held, as a subscriber's does.
  async function keyForMaintainer(ownerId) {
    await settleReplaced(ownerId);
    const held = (await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
    const oldId = held && held.key_id;
    const old = held && held.maintainer ? await keys.keyNow(oldId, { fresh: true }) : null;
    const month = old && held.base_for ? Number(old.limit) - (Number(held.base_usd) || 0) : maintainerUsd;
    const left = old ? Math.max(0, Number(old.limit) - Number(old.usage)) : maintainerUsd;
    const made = await makeKey(ownerId, left);
    const base = cents(left - month), since = old && held.base_for ? new Date(held.base_for) : calendarMonth(), carry = old ? Number(held.carry_usd) || 0 : 0;
    const saved = held
      ? await db.query('UPDATE included_ai_keys SET key_id = $2, base_usd = $3, base_for = $5, carry_usd = $6, maintainer = true, stopped_at = NULL, updated_at = now() WHERE owner_id = $1 AND key_id = $4 RETURNING owner_id',
        [ownerId, made.id, base, oldId, since, carry])
      : await db.query('INSERT INTO included_ai_keys (owner_id, key_id, granted_usd, base_usd, base_for, maintainer) VALUES ($1, $2, 0, 0, $3, true) ON CONFLICT (owner_id) DO NOTHING RETURNING owner_id',
        [ownerId, made.id, since]);
    if (!saved.rowCount) { await discard(made.id); return null; }
    if (oldId) await replaced(ownerId, oldId, old);
    return { key: made.key, models: roles() };
  }

  // The maintainer's key held to this month: as the month begins, their
  // month's ceiling from the use it has now, with the same carry-over. A key
  // from before closedhand.com knew whose it was starts its first month now.
  // Within the month the ceiling follows the setting, so a change to it
  // applies at once.
  async function maintainerMonth(ownerId, held) {
    const key = await keys.keyNow(held.key_id, { fresh: true });
    if (!key) {
      await db.query('DELETE FROM included_ai_keys WHERE owner_id = $1 AND key_id = $2', [ownerId, held.key_id]);
      return;
    }
    const month = calendarMonth();
    if (held.maintainer && !held.stopped_at && held.base_for && new Date(held.base_for).getTime() === month.getTime()) {
      const want = cents((Number(held.base_usd) || 0) + maintainerUsd + (Number(held.carry_usd) || 0));
      if (Math.abs(Number(key.limit) - want) >= 0.01) await keys.setLimit(held.key_id, want);
      return;
    }
    const { base, carry } = await beginMonth(ownerId, held, key, month);
    await keys.setLimit(held.key_id, base + maintainerUsd + carry);
    await db.query('UPDATE included_ai_keys SET maintainer = true, stopped_at = NULL, updated_at = now() WHERE owner_id = $1', [ownerId]);
  }

  // The one-way fingerprint of the account's sign-in, which starter_grants keeps.
  async function personOf(ownerId, who) {
    if (!who) who = (await db.query('SELECT provider, subject FROM owners WHERE id = $1', [ownerId])).rows[0];
    return fingerprint('person', who && who.subject ? who.provider + ':' + who.subject : 'owner:' + ownerId);
  }

  // Whether this person has had their free days of Managed Models: given to
  // this account, or to their sign-in on an account before.
  async function hadFreeMonth(ownerId) {
    if ((await db.query('SELECT 1 FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rowCount) return true;
    return (await db.query('SELECT 1 FROM starter_grants WHERE person_hash = $1', [await personOf(ownerId)])).rowCount > 0;
  }
  // When this person's free days end, while they still run, or null: a
  // subscription taken during them first charges then (lib/plus.js).
  async function freeUntil(ownerId) {
    const held = (await db.query('SELECT ends_at FROM included_ai_keys WHERE owner_id = $1 AND stopped_at IS NULL AND ends_at > now() AND NOT maintainer', [ownerId])).rows[0];
    return held ? new Date(held.ends_at) : null;
  }

  // How many free days subscribing now would add: while they run, once per person.
  async function moreDays(ownerId) {
    if (!(await freeUntil(ownerId))) return 0;
    return (await db.query('SELECT 1 FROM starter_grants WHERE person_hash = $1 AND extra_at IS NULL', [await personOf(ownerId)])).rowCount ? extraDays : 0;
  }
  // Added, as a subscription taken during them begins: the days are the
  // subscription's own trial (lib/plus.js trialDays), and here the key gets
  // the use that goes with them.
  async function addExtra(ownerId, held, key) {
    const person = await personOf(ownerId);
    if (!(await db.query('UPDATE starter_grants SET extra_at = now() WHERE person_hash = $1 AND extra_at IS NULL RETURNING id', [person])).rowCount) return;
    const usd = cents(trialUsd * extraDays / trialDays);
    try {
      // Still held back for connecting: with the rest of it.
      if (Number(held.connect_usd) > 0) await db.query('UPDATE included_ai_keys SET connect_usd = connect_usd + $2 WHERE owner_id = $1', [ownerId, usd]);
      else await keys.setLimit(held.key_id, cents(Number(key.limit) + usd));
    } catch (error) {
      await db.query('UPDATE starter_grants SET extra_at = NULL WHERE person_hash = $1', [person]);
      throw error;
    }
    await db.query('UPDATE included_ai_keys SET carry_usd = $2, free_days = COALESCE(free_days, $3) + $4, updated_at = now() WHERE owner_id = $1', [ownerId, usd, trialDays, extraDays]);
  }

  // Subscribed before setup, for the free days alone: none to add.
  const noMore = async ownerId => db.query('UPDATE starter_grants SET extra_at = now() WHERE person_hash = $1 AND extra_at IS NULL', [await personOf(ownerId)]);

  // The key for an account that has just claimed its personal URL, from the
  // address the claim came from, or null when none can be given now. Never
  // throws: the claim must go on. connected: whether the personal URL has
  // answered through the relay yet; until it has, new free days hold back
  // all but what setting up needs (connected, below).
  async function forOwner(ownerId, { ip, connected = true } = {}) {
    if (!enabled()) return null;
    try {
      if (await maintainer(ownerId)) return await keyForMaintainer(ownerId);
      await settleReplaced(ownerId);
      const held = (await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
      const sub = await subscription(ownerId);
      if (held) {
        // Claiming again (another computer, or setup run again) makes a new
        // key that carries on from the one held: what it used stays used.
        const oldId = held.key_id;
        if (!sub && (held.stopped_at || !held.ends_at || new Date(held.ends_at) <= new Date())) return null;
        const old = await keys.keyNow(oldId, { fresh: true });
        // What is left now goes to the new key. A subscriber keeps their key
        // for the months to come even with nothing left this month; their new
        // key's base is set so this month's fair use counts the same.
        const month = old && held.base_for ? Number(old.limit) - (Number(held.base_usd) || 0) : sub ? (onFreeDays(sub, held) ? Number(held.granted_usd) : allowanceFor(sub)) + (Number(held.carry_usd) || 0) : 0;
        const left = old ? Math.max(0, Number(old.limit) - Number(old.usage)) : (sub ? month : 0);
        if (!sub && !(left > 0.01)) return null;
        if (!await swappable(ownerId, left)) return null;
        const made = await makeKey(ownerId, left);
        const base = sub ? cents(left - month) : held.base_usd;
        // Only the claim that still finds the key it read replaces it: two
        // at once can't both hand out a key, and the other's is deleted.
        const swapped = await db.query(
          'UPDATE included_ai_keys SET key_id = $2, base_usd = $3, sealed = NULL, updated_at = now() WHERE owner_id = $1 AND key_id = $4 RETURNING owner_id',
          [ownerId, made.id, base, oldId]);
        if (!swapped.rowCount) { await discard(made.id); return null; }
        await replaced(ownerId, oldId, old);
        return { key: made.key, models: roles() };
      }
      if (sub && !sub.waiting) return await keyForSubscriber(ownerId, sub);
      // Subscribed from the sign-up email: the free days begin here as
      // anyone's do, and the subscription follows them (lib/plus.js early).
      const given = await startFreeDays(ownerId, ip, connected);
      return given || !sub ? given : await keyForSubscriber(ownerId, sub);
    } catch (error) {
      console.error('[included ai] no key made:', error.message);
      return null;
    }
  }

  // How many free days someone setting up now gets: 7, or a gift of more.
  async function startDays(ownerId) {
    const gift = (await db.query('SELECT gift_days FROM owners WHERE id = $1 AND gift_until > now()', [ownerId])).rows[0]?.gift_days;
    return Math.max(trialDays, Number(gift) || 0);
  }

  // The free days of an account that has just claimed, or null when none can be given.
  async function startFreeDays(ownerId, ip, connected) {
    // An account made with an account number has no free days: Managed
    // Models come to it only paid ahead in crypto.
    const who = (await db.query('SELECT provider, subject, org_hash FROM owners WHERE id = $1', [ownerId])).rows[0];
    if (who?.provider === 'anonymous') return null;
    const person = await personOf(ownerId, who);
    const place = placeOf(ip), org = orgOf(who);
    await db.query("UPDATE starter_grants SET network_hash = NULL, org_hash = NULL WHERE (network_hash IS NOT NULL OR org_hash IS NOT NULL) AND granted_at < now() - interval '30 days'");
    // This sign-in has had them: only the rest an account deleted during them left.
    const had = (await db.query('SELECT id FROM starter_grants WHERE person_hash = $1', [person])).rows[0];
    if (had) return await resume(ownerId, had.id, connected);
    if (!await needsNoCard(ownerId)) return null;
    const refused = await full(place, org);
    if (refused) {
      console.log('[included ai] no free days given: ' + refused);
      return null;
    }
    // A gift of more of them brings the use that goes with them.
    const days = await startDays(ownerId), usd = cents(trialUsd * days / trialDays);
    // Held first, so two claims at once can't both have it.
    const given = await db.query(
      'INSERT INTO starter_grants (person_hash, network_hash, org_hash, granted_usd) VALUES ($1, $2, $3, $4) ON CONFLICT (person_hash) DO NOTHING RETURNING id',
      [person, place, org, usd]);
    if (!given.rowCount) return null;
    try { return await freeDaysKey(ownerId, usd, new Date(Date.now() + days * DAY), connected, days > trialDays ? days : null); }
    catch (error) { await db.query('DELETE FROM starter_grants WHERE id = $1', [given.rows[0].id]); throw error; }
  }

  // A free-days key for the account, to their end. Before its personal URL
  // connects, only what setting up needs; the rest is held back (connected).
  // Null when another claim saved one first.
  async function freeDaysKey(ownerId, usd, ends, connected, days = null) {
    const now = connected ? usd : Math.min(usd, unconnectedUsd);
    const later = cents(usd - now);
    const made = await makeKey(ownerId, now);
    const saved = await db.query(
      'INSERT INTO included_ai_keys (owner_id, key_id, granted_usd, ends_at, connect_usd, free_days) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (owner_id) DO NOTHING RETURNING owner_id',
      [ownerId, made.id, usd, ends, later > 0 ? later : null, days]);
    if (!saved.rowCount) { await discard(made.id); return null; }
    return { key: made.key, models: roles() };
  }

  // The rest of the free days that an account with this sign-in left when it
  // was deleted (forget): to the same end, with what was left. Taken once, so
  // two claims at once can't both have it. Null when none are left.
  async function resume(ownerId, grantId, connected) {
    const rest = (await db.query(
      `WITH old AS (SELECT id, ends_at, left_usd FROM starter_grants WHERE id = $1 AND left_usd >= 0.01 AND ends_at > now() FOR UPDATE)
       UPDATE starter_grants g SET left_usd = NULL FROM old WHERE g.id = old.id RETURNING old.ends_at, old.left_usd`, [grantId])).rows[0];
    if (!rest) {
      console.log('[included ai] no free days given: this sign-in has had them');
      return null;
    }
    let given = null;
    try { given = await freeDaysKey(ownerId, Number(rest.left_usd), rest.ends_at, connected); }
    finally {
      // Not given: kept for the next claim.
      if (!given) await db.query('UPDATE starter_grants SET left_usd = $2 WHERE id = $1 AND left_usd IS NULL', [grantId, rest.left_usd]);
    }
    return given;
  }

  // The one-way fingerprint of the connection a claim came from, as the
  // limits count it (network: an IPv6 /48).
  const placeOf = ip => (network(ip) ? fingerprint('connection', network(ip)) : null);

  // Why no free days can go to this connection or organisation now, or null
  // when they can. An organisation or a day reaching its limit is told to the
  // maintainer, once, to raise it if those are real people.
  async function full(place, org = null) {
    const count = async (sql, values = []) => Number((await db.query(sql, values)).rows[0].n);
    if (place && await count("SELECT count(*) AS n FROM starter_grants WHERE network_hash = $1 AND granted_at >= now() - interval '30 days'", [place]) >= perConnection) {
      return 'this connection has had them ' + perConnection + ' times in 30 days';
    }
    if (org && perOrg > 0 && await count("SELECT count(*) AS n FROM starter_grants WHERE org_hash = $1 AND granted_at >= now() - interval '30 days'", [org]) >= perOrg) {
      await tell('org-free-days', org.slice(0, 16) + ':' + new Date().toISOString().slice(0, 7),
        `Closedhand: the work or school sign-ins of one organisation have had the free days ${perOrg} times in 30 days, so its next sign-ups start without them. If that is a school or company you expect, raise INCLUDED_AI_PER_ORG on Railway.`);
      return 'this organisation has had them ' + perOrg + ' times in 30 days';
    }
    if (perDay > 0 && await count("SELECT count(*) AS n FROM starter_grants WHERE granted_at >= now() - interval '1 day'") >= perDay) {
      await tell('free-days-ceiling', new Date().toISOString().slice(0, 10),
        `Closedhand: ${perDay} people have started their free days in the last 24 hours, the most a day gives, so new sign-ups start without them for now. If they are real people, raise INCLUDED_AI_GRANTS_PER_DAY on Railway.`);
      return 'the day has given ' + perDay;
    }
    return null;
  }
  // A notice to the maintainer, once for its kind and period.
  async function tell(kind, period, text) {
    if (!notices) return;
    try {
      const first = await db.query('INSERT INTO operator_alerts (kind, period, level) VALUES ($1, $2, 1) ON CONFLICT DO NOTHING RETURNING level', [kind, period]);
      if (first.rowCount) await notices.queue(text);
    } catch (e) { console.error('[included ai] notice:', e.message); }
  }

  // Whether a claim made now, from this address, would come with a key, so
  // setup can say the LLM is included before the personal URL is claimed.
  async function offered({ ip } = {}) {
    if (!enabled()) return false;
    try { return !(await full(placeOf(ip))); } catch (_) { return false; }
  }

  // The personal URL has answered through the relay: free days held back
  // until then are added to the key, once. Never throws.
  async function connected(ownerId) {
    if (!enabled()) return false;
    let held = null;
    try {
      // Taken once: a second request at the same time finds nothing held.
      held = (await db.query(
        `WITH old AS (SELECT owner_id, connect_usd FROM included_ai_keys WHERE owner_id = $1 AND connect_usd > 0 AND stopped_at IS NULL AND ends_at > now() FOR UPDATE)
         UPDATE included_ai_keys k SET connect_usd = NULL, updated_at = now() FROM old WHERE k.owner_id = old.owner_id RETURNING k.key_id, old.connect_usd`, [ownerId])).rows[0];
      if (!held) return false;
      const key = await keys.keyNow(held.key_id, { fresh: true });
      if (!key) throw new Error('the key is gone');
      await keys.setLimit(held.key_id, cents(Number(key.limit) + Number(held.connect_usd)));
      return true;
    } catch (error) {
      console.error('[included ai] free days not added on connecting:', error.message);
      // Held back again, for the hourly sweep to add.
      if (held) await db.query('UPDATE included_ai_keys SET connect_usd = $2 WHERE owner_id = $1 AND key_id = $3 AND connect_usd IS NULL', [ownerId, held.connect_usd, held.key_id]).catch(() => {});
      return false;
    }
  }

  // The account's subscription while it gives access (Polar keeps
  // access through a failed payment it is still retrying), else its plan paid
  // ahead while it runs, in the same shape. current_period_start is the day
  // this month of fair use began: a monthly subscription's paid month, the
  // month of a longer one's period, or of a plan by the day it began. Null
  // when neither.
  // unpaid: Polar moves to the new month before it charges for it, so that
  // month waits for the payment, a minute or so after. Six hours on with no
  // refusal (past_due), it was paid and word of it was lost.
  const PAID_WITHIN = 6 * 3600 * 1000;
  const unpaid = sub => {
    const from = sub.status === 'active' && sub.current_period_start ? new Date(sub.current_period_start).getTime() : NaN;
    return Date.now() - from < PAID_WITHIN && !(sub.paid_at && new Date(sub.paid_at).getTime() >= from - 3600 * 1000);
  };
  async function subscription(ownerId) {
    const sub = (await db.query(
      "SELECT status, current_period_start, current_period_end, every_months, extended_for, waiting_setup, paid_at FROM plus_subscriptions WHERE owner_id = $1 AND status IN ('active', 'trialing', 'past_due')", [ownerId])).rows[0];
    if (sub) return { status: sub.status, current_period_start: fairUseMonth(sub)?.from || null, extended_for: sub.extended_for, waiting: sub.waiting_setup, unpaid: unpaid(sub) };
    const plan = (await db.query('SELECT starts_at, extended_for FROM ahead_plans WHERE owner_id = $1 AND starts_at <= now() AND ends_at > now() AND ended_at IS NULL', [ownerId])).rows[0];
    return plan ? { status: 'active', current_period_start: monthIn(plan.starts_at).from, extended_for: plan.extended_for, ahead: true } : null;
  }
  // Everyone paying now, by subscription or paid ahead, but the maintainer, with
  // the day their month of fair use began (lib/capacity.js tells the maintainer
  // when one is nearly used).
  async function paying() {
    const rows = (await db.query(
      `SELECT owner_id FROM plus_subscriptions WHERE status IN ('active', 'trialing', 'past_due')
       UNION SELECT owner_id FROM ahead_plans WHERE starts_at <= now() AND ends_at > now() AND ended_at IS NULL`)).rows;
    const found = [];
    for (const { owner_id: ownerId } of rows) {
      if (await maintainer(ownerId)) continue;
      const sub = await subscription(ownerId);
      if (!sub?.current_period_start) continue;
      const monthFrom = new Date(sub.current_period_start);
      found.push({ ownerId, monthFrom, extended: !!sub.extended_for && new Date(sub.extended_for).getTime() === monthFrom.getTime() });
    }
    return found;
  }
  // What carrying on past fair use buys (lib/plus.js, lib/ahead.js), given at no
  // charge by the maintainer from the insights page: another month's fair use
  // for the month running now. The person sees it as carried on to the end of
  // the month, as when they pay, and can't then pay for it too.
  async function carryOn(ownerId) {
    const sub = await subscription(ownerId);
    if (!sub?.current_period_start) return 'not paying';
    const from = new Date(sub.current_period_start);
    if (sub.extended_for && new Date(sub.extended_for).getTime() === from.getTime()) return 'already';
    if (sub.ahead) await db.query('UPDATE ahead_plans SET extended_for = $2, updated_at = now() WHERE owner_id = $1', [ownerId, from]);
    else await db.query("UPDATE plus_subscriptions SET extended_for = $2, extended_order = NULL, key_synced = false, updated_at = now() WHERE owner_id = $1 AND status IN ('active', 'trialing', 'past_due')", [ownerId, from]);
    // The key now; failing that, the hourly sweep sets it.
    await subscribe(ownerId).catch(e => console.error('[included ai] carried on, key not set yet:', e.message));
    return 'given';
  }

  // The month of fair use a subscription is in, by the day it began.
  const monthOf = sub => (sub.current_period_start ? new Date(sub.current_period_start).getTime() : 0);
  // This month's fair use: another month's when the person paid to carry on in it.
  // A trial at Polar is the person's free days, on the free days' terms: the
  // paid months' fair use begins with the first payment.
  const allowanceFor = sub => sub.status === 'trialing' ? trialUsd
    : fairUse * (sub.extended_for && new Date(sub.extended_for).getTime() === monthOf(sub) ? 2 : 1);

  // Whether a subscription is still in the free days set up at claiming.
  const onFreeDays = (sub, held) => sub.status === 'trialing' && !held.base_for && Number(held.granted_usd) > 0;

  // A subscriber's key, made now: no free-days limits apply. Saved first, so two
  // requests at once can't both hand one out; the loser's key is deleted.
  // None while Polar is still retrying a card: there is no paid month to give.
  async function keyForSubscriber(ownerId, sub) {
    if (sub.status === 'past_due') return null;
    const made = await makeKey(ownerId, allowanceFor(sub));
    const saved = await db.query(
      'INSERT INTO included_ai_keys (owner_id, key_id, granted_usd, base_usd, base_for) VALUES ($1, $2, 0, 0, $3) ON CONFLICT (owner_id) DO NOTHING RETURNING owner_id',
      [ownerId, made.id, new Date(monthOf(sub))]);
    if (!saved.rowCount) {
      await discard(made.id);
      return null;
    }
    // A subscription that begins with its free days (Polar's trial) has given
    // this person theirs: an account made again with this sign-in has none.
    if (sub.status === 'trialing') {
      await db.query('INSERT INTO starter_grants (person_hash, granted_usd, extra_at) VALUES ($1, $2, now()) ON CONFLICT (person_hash) DO NOTHING', [await personOf(ownerId), trialUsd])
        .catch(e => console.error('[included ai] free days not noted:', e.message));
      // Never refused one, as each has a card: many in a day is told, to look at.
      const today = Number((await db.query("SELECT count(*) AS n FROM starter_grants WHERE granted_at >= now() - interval '1 day'")).rows[0].n);
      if (perDay > 0 && today >= perDay) await tell('trials-in-a-day', new Date().toISOString().slice(0, 10), `Closedhand: ${today} people have started the free trial in the last 24 hours. Each can use up to $${trialUsd} of the uncensored LLM before they pay, so look at Insights if that is more than you expect.`);
    }
    return { key: made.key, models: roles() };
  }

  // The key a subscriber's chat on closedhand.com uses while they have no
  // Closedhand on a computer (lib/ask.js chat): their own, so what they use
  // here is the one fair use their computer goes on with. Kept sealed here
  // until a computer has a key (forOwner, collect). Null for anyone not
  // subscribed, or whose free days wait for setup. Asked for twice at once,
  // one is made.
  const making = new Map();
  async function forChat(ownerId) {
    if (!enabled()) return null;
    const sub = await subscription(ownerId);
    if (!sub || sub.waiting) return null;
    const as = key => ({ key, model: roles().chat, base: keys.chat.base, headers: keys.chat.headers, label: keys.label });
    const sealed = (await db.query('SELECT sealed FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0]?.sealed;
    if (sealed) return as(decryptString(sealed, "the chat's key"));
    if (!making.has(ownerId)) making.set(ownerId, (async () => {
      const given = await changes.forOwner(ownerId);
      if (!given) throw new Error('no key for the chat just now');
      await db.query('UPDATE included_ai_keys SET sealed = $2 WHERE owner_id = $1', [ownerId, encryptString(given.key)]);
      return given.key;
    })().finally(() => making.delete(ownerId)));
    return { ...as(await making.get(ownerId)), made: true };
  }
  // The provider turned it down: made again, carrying on from what it used.
  forChat.again = ownerId => db.query('UPDATE included_ai_keys SET sealed = NULL WHERE owner_id = $1', [ownerId]).catch(e => console.error('[included ai] chat key kept:', e.message));

  // A key for a subscriber whose account holds none (the free days were never
  // given, or the subscription came first), handed once to their computer
  // when it next asks. Null for anyone else. Never throws.
  async function collect(ownerId) {
    if (!enabled()) return null;
    try {
      const held = (await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
      if (await maintainer(ownerId)) {
        // The maintainer's account: a key of its own, or the one it holds
        // kept to this month, which its computer already has.
        if (!held) return await keyForMaintainer(ownerId);
        await maintainerMonth(ownerId, held);
        return null;
      }
      const sub = await subscription(ownerId);
      // No longer the maintainer's: the usual rules again, from what it used.
      if (held && held.maintainer) {
        await db.query('UPDATE included_ai_keys SET maintainer = false WHERE owner_id = $1', [ownerId]);
        if (sub) await subscribe(ownerId); else await end(ownerId);
        return null;
      }
      // The one the chat here used meanwhile, when setup could not make its own.
      if (held?.sealed && sub) {
        const mine = (await db.query('UPDATE included_ai_keys SET sealed = NULL WHERE owner_id = $1 AND sealed = $2 RETURNING owner_id', [ownerId, held.sealed])).rowCount;
        return mine ? { key: decryptString(held.sealed, "the chat's key"), models: roles() } : null;
      }
      if (!sub || held) return null;
      return await keyForSubscriber(ownerId, sub);
    } catch (error) {
      console.error('[included ai] no key collected:', error.message);
      return null;
    }
  }

  // A month that has just begun (a subscriber's or the maintainer's): from the
  // use the key has now, with what the period before left unused carried in,
  // up to one month's fair use. A key stopped at the end of a period kept what
  // it left (end).
  async function beginMonth(ownerId, held, key, month) {
    const used = Number(key.usage || 0);
    const unused = held.stopped_at ? Number(held.left_usd) || 0 : Math.max(0, Number(key.limit) - used);
    const base = cents(used), carry = cents(Math.min(fairUse, unused));
    const begun = await db.query('UPDATE included_ai_keys SET base_usd = $2, base_for = $3, carry_usd = $4, left_usd = NULL WHERE owner_id = $1 AND key_id = $5', [ownerId, base, month, carry, held.key_id]);
    if (!begun.rowCount) throw new Error('the key was replaced meanwhile');
    return { base, carry };
  }

  // The held key set to what the subscription gives this paid month: the
  // use it had when the month began, plus the month's fair use (another
  // month's when the person paid to carry on), plus what the period before
  // left unused, up to one month's fair use. A month that has just begun
  // starts from the use the key has now, so whatever came before never counts
  // against it, and the whole fair use is there from the moment they pay. A
  // charge Polar is still retrying a card for, the first or a renewal, gives
  // no new month: the last one's limit stands until it is paid. False when the
  // account holds no key yet (its computer collects one), 'later' while a new
  // month waits for its payment.
  async function subscribe(ownerId) {
    if (!enabled()) return false;
    // The maintainer's months are their own, whatever Polar says.
    if (await maintainer(ownerId)) return true;
    const sub = await subscription(ownerId);
    const held = (await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
    if (!sub || !held) return false;
    const key = await keys.keyNow(held.key_id, { fresh: true });
    if (!key) {
      // Gone at the provider: the row goes too, and their computer collects a new key.
      await db.query('DELETE FROM included_ai_keys WHERE owner_id = $1 AND key_id = $2', [ownerId, held.key_id]);
      return false;
    }
    // Subscribed during the free days set up at claiming: they run on as they
    // were, with the days that adds, and the paid months begin when they end.
    if (onFreeDays(sub, held)) { await addExtra(ownerId, held, key); return true; }
    let base = Number(held.base_usd) || 0, carry = Number(held.carry_usd) || 0;
    if (!held.base_for || new Date(held.base_for).getTime() !== monthOf(sub)) {
      if (sub.status === 'past_due') return true;
      if (sub.unpaid) return 'later';
      ({ base, carry } = await beginMonth(ownerId, held, key, new Date(monthOf(sub))));
    }
    // Polar moves to the new month before it charges for it, so the month can
    // have begun here when the card is then refused: back to what the period
    // before left, and any carrying on paid for, until it is paid.
    const owing = sub.status === 'past_due';
    await keys.setLimit(held.key_id, owing ? Math.max(Number(key.usage || 0), cents(base + carry + allowanceFor(sub) - fairUse)) : base + allowanceFor(sub) + carry);
    if (owing) return true;
    // A paid month's limit is the whole of it: free days held back for
    // connecting are not added on top.
    await db.query('UPDATE included_ai_keys SET stopped_at = NULL, connect_usd = NULL, updated_at = now() WHERE owner_id = $1', [ownerId]);
    return true;
  }

  // Ended free days or an ended subscription stop the key where it stands:
  // its limit becomes what it has used, never reset, and what it left unused
  // is kept for a subscription that comes later. False when there is no key.
  async function end(ownerId) {
    if (!enabled()) return false;
    if (await maintainer(ownerId)) return true;
    // A plan paid ahead runs on whatever else ends.
    if ((await subscription(ownerId))?.ahead) return subscribe(ownerId);
    const held = (await db.query('SELECT key_id, stopped_at FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
    if (!held) return false;
    const key = await keys.keyNow(held.key_id, { fresh: true });
    const left = key && !held.stopped_at ? cents(Math.max(0, Number(key.limit) - Number(key.usage || 0))) : null;
    if (key) await keys.setLimit(held.key_id, Number(key.usage || 0));
    await db.query('UPDATE included_ai_keys SET stopped_at = now(), left_usd = COALESCE($2, left_usd), connect_usd = NULL, updated_at = now() WHERE owner_id = $1', [ownerId, left]);
    return true;
  }

  // Run hourly: the provider is settled (NEAR's sign-in renewed), free days
  // that have run out, with no
  // subscription to take over, stop their key, and keys replaced or left by a
  // deleted account are deleted at the provider. Subscription months follow
  // Polar's own renewals (lib/plus.js).
  async function sweep() {
    if (!enabled()) return 0;
    await settle();
    const ended = (await db.query(
      `SELECT k.owner_id FROM included_ai_keys k
        WHERE k.stopped_at IS NULL AND k.ends_at IS NOT NULL AND k.ends_at <= now()
          AND NOT EXISTS (SELECT 1 FROM plus_subscriptions s WHERE s.owner_id = k.owner_id AND s.status IN ('active', 'trialing', 'past_due'))
          AND NOT EXISTS (SELECT 1 FROM ahead_plans p WHERE p.owner_id = k.owner_id AND p.ended_at IS NULL AND p.ends_at > now())
        ORDER BY k.ends_at LIMIT 200`)).rows;
    for (const { owner_id: ownerId } of ended) await changes.end(ownerId).catch(e => console.error('[included ai] free days not stopped:', e.message));
    // Free days held back for a personal URL that has connected since, when
    // adding them then didn't go through.
    const due = (await db.query(
      `SELECT k.owner_id FROM included_ai_keys k JOIN addresses a ON a.owner_id = k.owner_id
        WHERE k.connect_usd > 0 AND k.stopped_at IS NULL AND k.ends_at > now() AND a.activated_at IS NOT NULL LIMIT 200`)).rows;
    for (const { owner_id: ownerId } of due) await changes.connected(ownerId);
    // Keys replaced or left by a deleted account, deleted at the provider.
    // One just replaced is settled first, and stays its hour.
    for (const { owner_id: ownerId } of (await db.query('SELECT DISTINCT owner_id FROM retired_ai_keys WHERE owner_id IS NOT NULL LIMIT 200')).rows) {
      await changes.settleReplaced(ownerId).catch(e => console.error('[included ai] a replaced key is not settled yet:', e.message));
    }
    const retired = (await db.query('SELECT key_id FROM retired_ai_keys WHERE owner_id IS NULL OR retired_at < $1 ORDER BY tries, retired_at LIMIT 200', [new Date(Date.now() - SETTLES_MS)])).rows;
    for (const { key_id: id } of retired) {
      try {
        await keys.drop(id);
        await db.query('DELETE FROM retired_ai_keys WHERE key_id = $1', [id]);
      } catch (error) {
        console.error('[included ai] a retired key is not deleted yet:', error.message);
        await db.query('UPDATE retired_ai_keys SET tries = tries + 1 WHERE key_id = $1', [id]);
      }
    }
    return ended.length;
  }

  // As closedhand.com starts and each hour, so a provider that stopped
  // working is told to the maintainer before anyone needs a key.
  async function settle() {
    if (enabled()) await keys.settle().catch(e => console.error(`[included ai] ${keys.label} not settled:`, e.message));
  }

  // Every key at the provider, with what each has used, for the maintainer
  // (lib/misuse.js), read afresh.
  const allKeys = () => keys.allKeys();
  // This calendar month's spend at the provider, across every key.
  const spentThisMonth = now => keys.spentThisMonth(now);
  // What is left of the credit every key draws on: when it runs out, every
  // free period and every subscriber stops at once.
  const credit = now => keys.credit(now);

  // This month's spend at the provider, apart, for the insights page: the
  // maintainer's own use with keys closedhand.com did not make (not Managed
  // Models at all), the maintainer's own Managed Models (their accounts' keys
  // and closedhand.com's own), and everyone else's.
  const MADE = /^Closedhand (?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?: [0-9a-z]+)?|insights|questions)$/;
  async function spendSplit(ownerIds = [], now = new Date()) {
    const [total, all, held] = await Promise.all([spentThisMonth(now), allKeys(),
      ownerIds.length ? db.query('SELECT key_id FROM included_ai_keys WHERE owner_id = ANY($1::uuid[])', [ownerIds]) : { rows: [] }]);
    const ownIds = all.filter(k => !MADE.test(k.name)).map(k => k.id);
    const youIds = [...held.rows.map(r => r.key_id), ...all.filter(k => k.name === OPERATOR_KEY).map(k => k.id)];
    const [own, you] = await Promise.all([keys.spentByKeys(ownIds, now), keys.spentByKeys(youIds, now)]);
    return { total, own, you, others: cents(Math.max(0, total - own - you)) };
  }

  // closedhand.com's own key, for the insights page's summary of possible
  // misuse (lib/misuse.js): made when first needed, a dollar at most. One
  // left by an earlier start is deleted.
  const OPERATOR_KEY = 'Closedhand insights';
  let operatorKey = null;
  async function forOperator() {
    if (!enabled()) return null;
    if (!operatorKey) operatorKey = (async () => {
      for (const k of await allKeys()) if (k.name === OPERATOR_KEY) await discard(k.id);
      return (await keys.makeKey(OPERATOR_KEY, 1, { monthly: true })).key;
    })().catch(error => { operatorKey = null; throw error; });
    return { key: await operatorKey, model: roles().chat, base: keys.chat.base, headers: keys.chat.headers, label: keys.label };
  }

  // closedhand.com's key for the home page's question box (lib/ask.js). What
  // it may spend is held by the day's count of questions there; its own limit
  // only stands behind that. Kept sealed across restarts (site_ask_key), and
  // made again once nearly spent or gone.
  const ASKING_KEY = 'Closedhand questions';
  let askingKey = null;
  async function forAsking() {
    if (!enabled()) return null;
    if (!askingKey) askingKey = (async () => {
      const kept = (await db.query('SELECT key_id, sealed FROM site_ask_key')).rows[0];
      const live = kept ? await keys.keyNow(kept.key_id, { fresh: true }) : null;
      if (live && live.usage < (live.limit || 0) * 0.9) return { key: decryptString(kept.sealed, "the question box's key") };
      for (const k of await allKeys()) if (k.name === ASKING_KEY) await discard(k.id);
      const made = await keys.makeKey(ASKING_KEY, Math.max(1, Number(env.ASK_KEY_USD || 20)));
      await db.query('INSERT INTO site_ask_key (one, key_id, sealed) VALUES (true, $1, $2) ON CONFLICT (one) DO UPDATE SET key_id = $1, sealed = $2', [made.id, encryptString(made.key)]);
      return { key: made.key, made: true };
    })().catch(error => { askingKey = null; throw error; });
    // made: the provider takes a few seconds to accept a key it has just made.
    return { ...await askingKey, model: roles().chat, base: keys.chat.base, headers: keys.chat.headers, label: keys.label };
  }
  // The provider turned the key down: the next question looks at it afresh.
  forAsking.again = () => { askingKey = null; };

  // Which provider and models do which job: the person's computer uses these
  // as given (INCLUDED_AI_MODELS: chat, background, tasks). Chat and quick
  // checks want a fast model; work handed to a background task, where nobody
  // waits on each step, gets the stronger one. Pictures are read by the chat
  // model where it can, else on that computer, and described to a tasks model
  // that can't.
  function roles() {
    return { provider: keys.provider, chat: models[0], background: models[1] || models[0], tasks: models[2] || models[0], name: modelName };
  }

  // Deleting an account deletes its key. Its row goes with the account. Free
  // days still running are kept with the sign-in's fingerprint: their end and
  // what was left, never more than they gave, so a new account with that
  // sign-in carries on from there (resume).
  async function forget(ownerId) {
    const held = (await db.query('SELECT * FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
    if (!held || !enabled()) return;
    await settleReplaced(ownerId).catch(e => console.error('[included ai] a replaced key is not settled:', e.message));
    for (const { key_id: id } of (await db.query('SELECT key_id, used_usd FROM retired_ai_keys WHERE owner_id = $1', [ownerId])).rows) await discard(id);
    if (!held.maintainer && !held.base_for && Number(held.granted_usd) > 0 && !held.stopped_at && held.ends_at && new Date(held.ends_at) > new Date()) {
      try {
        const key = await keys.keyNow(held.key_id, { fresh: true });
        if (!key) throw new Error('the key is gone');
        const left = cents(Math.min(Number(held.granted_usd), Math.max(0, Number(key.limit) - Number(key.usage || 0)) + (Number(held.connect_usd) || 0)));
        await db.query('UPDATE starter_grants SET ends_at = $2, left_usd = $3 WHERE person_hash = $1', [await personOf(ownerId), held.ends_at, left]);
      } catch (error) {
        console.error('[included ai] what the free days left is not kept:', error.message);
      }
    }
    await keys.drop(held.key_id).catch(e => console.error('[included ai] could not delete a key:', e.message));
  }

  // How much of the account's fair use is used, as the provider counts it (a
  // subscriber's this paid month), or null without a key. Never shown as an
  // amount: the account page only says when most of it is used, and the
  // computer is told it so Closedhand can say so in time.
  async function usage(ownerId, options) {
    if (!enabled()) return null;
    const held = (await db.query('SELECT key_id, base_usd, connect_usd FROM included_ai_keys WHERE owner_id = $1', [ownerId])).rows[0];
    if (!held) return null;
    const key = await keys.keyNow(held.key_id, options);
    const base = Number(held.base_usd) || 0;
    // Free days held back until the personal URL connects are theirs all the same.
    const limit = Number(key?.limit) - base + (Number(held.connect_usd) || 0), used = Number(key?.usage) - base;
    return key && Number.isFinite(limit) && limit > 0 && Number.isFinite(used) ? { limit: cents(limit), used: cents(Math.max(0, used)) } : null;
  }

  // The provider and models in use now, for computers checking whether
  // Closedhand has switched them.
  function current() {
    return enabled() ? roles() : null;
  }

  // Everything that changes an account's key, one at a time for each account.
  const changes = Object.fromEntries(Object.entries({ forOwner, connected, collect, subscribe, carryOn, end, forget, settleReplaced }).map(([name, fn]) => [name, alone(fn)]));
  return { ...changes, personOf, needsNoCard, startDays, extraDays, placeOf, hadFreeMonth, freeUntil, moreDays, noMore, maintainerUsd, offered, current, enabled, subscription, paying, sweep, settle, allKeys, spentThisMonth, spendSplit, credit, forOperator, forAsking, forChat, usage, fairUse, trialUsd, trialDays, unconnectedUsd, label: keys ? keys.label : null, topUp: keys ? keys.topUp : null };
}

module.exports = { create, connection, network, fairUseUsd };
