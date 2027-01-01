// Assistant email allowances, kept per verified owner across every copy they
// run: the counting itself happens in reserve_mail_relay_usage (migration
// 008) under one lock, so replicas and retries never double-count.
const crypto = require('node:crypto');
function mustWrite(result) { if (result.error) throw new Error('Email usage accounting is unavailable.'); return result.data; }
async function reserve(db, event, account, direction, deliveries, bytes) {
  const rows = mustWrite(await db.rpc('reserve_mail_relay_usage', { event_key: event, account, direction_text: direction, deliveries, message_bytes: bytes }));
  if (!rows?.length) throw new Error('Email usage accounting is unavailable.');
  return rows[0];
}
// No monthly allowance; a day's stays as a guard against runaway mail, in
// UTC days (reserve_mail_relay_usage, migration 061, counts against these,
// and holds the day's size too).
const DAILY = { sent: 1000, received: 2000 };
// By the owner's email, or by the account where it has none (migration 028).
function ownerKey(account) {
  return account.owner_email ? crypto.createHash('sha256').update(account.owner_email.toLowerCase()).digest('hex') : 'owner:' + account.owner_id;
}
// Today's counts against the day's allowance, handed to the person's
// Closedhand with each look at its inbox, so it can say so near the limit.
async function today(db, account) {
  const daily = mustWrite(await db.from('mail_relay_usage').select('sent,received').eq('owner_key', ownerKey(account) + ':daily').eq('period', new Date().toISOString().slice(0,10)).maybeSingle());
  return { sent: daily?.sent || 0, received: daily?.received || 0, sentLimit: DAILY.sent, receivedLimit: DAILY.received };
}
async function usage(db, account) {
  const month = new Date().toISOString().slice(0,7) + '-01';
  const row = mustWrite(await db.from('mail_relay_usage').select('sent,received,bytes').eq('owner_key', ownerKey(account)).eq('period', month).maybeSingle());
  const day = await today(db, account);
  return { dailySent: day.sent, dailyReceived: day.received, sent: row?.sent || 0, received: row?.received || 0, bytes: Number(row?.bytes || 0), dailySentLimit: day.sentLimit, dailyReceivedLimit: day.receivedLimit, entitled: await entitled(db, account.owner_id) };
}
// Closedhand's own email address comes with Closedhand Managed Models: it
// works while the account's free 7 days run, its subscription gives access,
// a plan paid ahead runs, or it is the maintainer's own (reserve_mail_relay_usage
// checks the same, migrations 023 and 026).
async function entitled(db, ownerId) {
  if (!ownerId) return false;
  if (mustWrite(await db.from('plus_subscriptions').select('status').eq('owner_id', ownerId).in('status', ['active', 'trialing', 'past_due']).maybeSingle())) return true;
  const key = mustWrite(await db.from('included_ai_keys').select('ends_at,maintainer').eq('owner_id', ownerId).is('stopped_at', null).maybeSingle());
  if (key && (key.maintainer === true || (!!key.ends_at && new Date(key.ends_at) > new Date()))) return true;
  // Paid ahead (lib/ahead.js), while the plan runs.
  const now = new Date().toISOString();
  return !!mustWrite(await db.from('ahead_plans').select('ends_at').eq('owner_id', ownerId).is('ended_at', null).lte('starts_at', now).gt('ends_at', now).maybeSingle());
}
async function monitor(db, notify, cutoff) {
  const month = new Date().toISOString().slice(0,7) + '-01';
  const control = mustWrite(await db.from('mail_relay_controls').select('monthly_usd,paused').eq('id', true).single());
  const global = mustWrite(await db.from('mail_relay_usage').select('estimated_usd').eq('owner_key', 'global').eq('period', month).maybeSingle());
  const used = Number(global?.estimated_usd || 0), budget = Number(control.monthly_usd);
  if (control.paused || used >= budget) await cutoff();
  const reached = [50,75,90,100].filter(threshold => used >= budget * threshold / 100);
  if (!reached.length) return;
  // Told once each: what was told this month is read, where an insert used
  // to be tried for every share reached, on every pass, and left to fail.
  const told = new Set(mustWrite(await db.from('mail_relay_alerts').select('threshold').eq('month', month)).map(row => Number(row.threshold)));
  for (const threshold of reached) {
    if (told.has(threshold)) continue;
    const claim = await db.from('mail_relay_alerts').insert({ month, threshold }).select('threshold');
    if (claim.error?.code === '23505') continue;
    mustWrite(claim);
    try {
      await notify({ threshold, used, budget, month });
      mustWrite(await db.from('mail_relay_alerts').update({ sent_at: new Date().toISOString() }).eq('month', month).eq('threshold', threshold));
    } catch (e) {
      mustWrite(await db.from('mail_relay_alerts').delete().eq('month', month).eq('threshold', threshold));
      throw e;
    }
  }
}
module.exports = { DAILY, reserve, today, usage, entitled, monitor };
