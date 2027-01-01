// The AI that comes with Closedhand (lib/included-ai.js), against a stand-in
// NEAR AI and a stand-in database: nothing leaves this machine.
// Run: node --test closedhand-com/test/included-ai.js
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
process.env.TOKEN_ENCRYPTION_KEY = process.env.TOKEN_ENCRYPTION_KEY || crypto.randomBytes(32).toString('base64');
const { create } = require('../lib/included-ai');

const { nearAi, SIGN_IN, BROWSER } = require('./near-ai');
const MODEL = 'deepseek-ai/DeepSeek-V4.1-Flash-1017-abliterated';

// The few queries included-ai.js makes, over lists of rows: accounts (owners),
// their keys (included_ai_keys), the free days given (starter_grants) and
// the sign-in at NEAR (near_session).
function database() {
  const rows = [], grants = [], owners = new Map(), retired = new Map(), alerts = new Set();
  const sessions = [];
  const result = list => ({ rows: list, rowCount: list.length });
  return {
    rows, grants, owners, retired, sessions, alerts,
    async query(sql, args = []) {
      // Told to the maintainer once (operator_alerts).
      if (sql.startsWith('INSERT INTO operator_alerts')) { const k = args[0] + '|' + args[1]; if (alerts.has(k)) return result([]); alerts.add(k); return result([{ level: 1 }]); }
      if (sql.startsWith('DELETE FROM operator_alerts WHERE kind = $1')) { for (const k of [...alerts]) if (k.startsWith(args[0] + '|')) alerts.delete(k); return result([]); }
      // Made while the free days needed no card.
      if (sql.startsWith('SELECT 1 FROM owners WHERE id = $1 AND (created_at < $2')) return result(new Date(owners.get(args[0])?.created_at || Date.now()) < args[1] ? [{}] : []);
      // Free days held back until the personal URL connects, taken once.
      if (sql.startsWith('WITH old AS (SELECT owner_id, connect_usd FROM included_ai_keys')) {
        const r = rows.find(r => r.owner_id === args[0] && r.connect_usd > 0 && !r.stopped_at && r.ends_at > new Date());
        if (!r) return result([]);
        const was = r.connect_usd; r.connect_usd = null;
        return result([{ key_id: r.key_id, connect_usd: was }]);
      }
      if (sql.startsWith('UPDATE included_ai_keys SET connect_usd = $2')) { const r = rows.find(r => r.owner_id === args[0] && r.key_id === args[2] && r.connect_usd == null); if (r) r.connect_usd = args[1]; return result([]); }
      if (sql.includes('JOIN addresses a ON a.owner_id = k.owner_id')) return result([]);
      // Nobody here has a gift of more free days (test/plus.js has some).
      if (sql.startsWith('SELECT gift_days FROM owners')) return result([]);
      if (sql.startsWith('SELECT refresh_token, seed_hash FROM near_session')) return result(sessions.slice(0, 1));
      if (sql.startsWith('INSERT INTO near_session')) { sessions[0] = { ...sessions[0], refresh_token: args[0], seed_hash: args[1], expires_at: null, failed_at: null, warned_for: null }; return result([]); }
      // The NEAR organisation the keys are in, kept across sign-ins.
      if (sql.startsWith('SELECT org_id FROM near_session')) return result(sessions.slice(0, 1).map(s => ({ org_id: s.org_id ?? null })));
      if (sql.startsWith('UPDATE near_session SET org_id')) { if (sessions[0]) sessions[0].org_id = args[0]; return result([]); }
      if (sql.startsWith('UPDATE near_session SET refresh_token')) { Object.assign(sessions[0], { refresh_token: args[0], expires_at: args[1], failed_at: null }); return result([]); }
      if (sql.startsWith('UPDATE near_session SET failed_at')) {
        if (!sessions[0] || sessions[0].failed_at) return result([]);
        sessions[0].failed_at = new Date();
        return result([{ id: 1 }]);
      }
      if (sql.startsWith('UPDATE near_session SET warned_for = NULL')) { if (sessions[0]) sessions[0].warned_for = null; return result([]); }
      if (sql.startsWith('UPDATE near_session SET warned_for')) {
        if (!sessions[0] || sessions[0].warned_for) return result([]);
        sessions[0].warned_for = args[0];
        return result([{ id: 1 }]);
      }
      if (sql.startsWith('SELECT * FROM included_ai_keys') || /^SELECT key_id(, stopped_at|, base_for)? FROM included_ai_keys/.test(sql)) return result(rows.filter(r => (Array.isArray(args[0]) ? args[0].includes(r.owner_id) : r.owner_id === args[0])));
      if (sql.startsWith('INSERT INTO included_ai_keys')) {
        if (rows.some(r => r.owner_id === args[0])) return result([]);
        // The maintainer's key: no end, its months from the first.
        if (sql.includes('maintainer')) rows.push({ owner_id: args[0], key_id: args[1], granted_usd: 0, base_usd: 0, base_for: args[2], carry_usd: 0, granted_at: new Date(), ends_at: null, stopped_at: null, maintainer: true });
        else rows.push({ owner_id: args[0], key_id: args[1], granted_usd: args[2], granted_at: new Date(), ends_at: args[3], stopped_at: null, connect_usd: args[4] ?? null });
        return result([{ owner_id: args[0] }]);
      }
      if (sql.startsWith('UPDATE included_ai_keys SET maintainer = true')) { Object.assign(rows.find(r => r.owner_id === args[0]), { maintainer: true, stopped_at: null }); return result([]); }
      if (sql.startsWith('UPDATE included_ai_keys SET maintainer = false')) { rows.find(r => r.owner_id === args[0]).maintainer = false; return result([]); }
      // A month that has just begun (beginMonth).
      if (sql.startsWith('UPDATE included_ai_keys SET base_usd = $2, base_for = $3, carry_usd = $4')) { const r = rows.find(r => r.owner_id === args[0] && r.key_id === args[4]); if (r) Object.assign(r, { base_usd: args[1], base_for: args[2], carry_usd: args[3], left_usd: null }); return result(r ? [r] : []); }
      // Keys replaced a day, and what a replaced one is billed later (060).
      if (sql.startsWith('UPDATE included_ai_keys SET swaps')) { const r = rows.find(r => r.owner_id === args[0] && (r.swaps || 0) < args[1]); if (r) r.swaps = (r.swaps || 0) + 1; return result(r ? [r] : []); }
      if (sql.startsWith('UPDATE included_ai_keys SET base_usd = COALESCE(base_usd, 0) - $2')) { const r = rows.find(r => r.owner_id === args[0]); r.base_usd = (r.base_usd || 0) - args[1]; return result([]); }
      if (sql.startsWith('SELECT key_id, used_usd FROM retired_ai_keys')) return result([...retired].filter(([, v]) => v.owner_id === args[0]).map(([key_id, v]) => ({ key_id, ...v })));
      if (sql.startsWith('SELECT DISTINCT owner_id FROM retired_ai_keys')) return result([...new Set([...retired.values()].map(v => v.owner_id).filter(Boolean))].map(owner_id => ({ owner_id })));
      if (sql.startsWith('UPDATE retired_ai_keys SET used_usd')) { retired.get(args[0]).used_usd = args[1]; return result([]); }
      // Replaced only while it still holds the key that was read; the old
      // key waits to be deleted, as 018_key_upkeep.sql's trigger does.
      if (sql.startsWith('UPDATE included_ai_keys SET key_id')) {
        const row = rows.find(r => r.owner_id === args[0] && r.key_id === args[3]);
        if (!row) return result([]);
        retired.set(row.key_id, { at: Date.now() });
        Object.assign(row, { key_id: args[1], base_usd: args[2] }, sql.includes('maintainer = true') ? { base_for: args[4], carry_usd: args[5], maintainer: true, stopped_at: null } : {});
        return result([{ owner_id: args[0] }]);
      }
      if (sql.startsWith('SELECT key_id, base_usd, connect_usd FROM included_ai_keys')) return result(rows.filter(r => r.owner_id === args[0]));
      if (sql.startsWith('INSERT INTO retired_ai_keys')) { retired.set(args[0], { at: Date.now(), owner_id: args[1], used_usd: args[2] }); return result([]); }
      if (sql.startsWith('DELETE FROM retired_ai_keys')) { retired.delete(args[0]); return result([]); }
      if (sql.startsWith('SELECT key_id FROM retired_ai_keys')) return result([...retired].filter(([, v]) => !v.owner_id || v.at < args[0]).map(([key_id]) => ({ key_id })));
      if (sql.startsWith('UPDATE retired_ai_keys')) return result([]);
      if (sql.startsWith('UPDATE included_ai_keys SET stopped_at = now()')) { const r = rows.find(r => r.owner_id === args[0]); r.stopped_at = new Date(); r.connect_usd = null; if (args[1] != null) r.left_usd = args[1]; return result([]); }
      if (sql.includes('FROM included_ai_keys k')) return result(rows.filter(r => !r.stopped_at && r.ends_at && r.ends_at <= new Date()).map(r => ({ owner_id: r.owner_id })));
      if (sql.startsWith('SELECT provider, subject, org_hash') || sql.startsWith('SELECT provider, subject FROM owners') || sql.startsWith('SELECT email, email_verified FROM owners')) return result(owners.has(args[0]) ? [owners.get(args[0])] : []);
      // The subscription is test/plus.js's, paying ahead test/ahead.js's: nobody here does either.
      if (sql.includes('FROM plus_subscriptions')) return result([]);
      if (sql.includes('FROM ahead_plans')) return result([]);
      if (sql.startsWith('UPDATE starter_grants SET network_hash = NULL, org_hash = NULL')) { for (const g of grants) if (Date.now() - g.granted_at > 30 * DAY) g.network_hash = g.org_hash = null; return result([]); }
      if (/^SELECT (1|id) FROM starter_grants WHERE person_hash/.test(sql)) return result(grants.filter(g => g.person_hash === args[0]));
      // What an account deleted during its free days left (forget), and the rest taken once (resume).
      if (sql.startsWith('UPDATE starter_grants SET ends_at = $2, left_usd = $3')) { for (const g of grants) if (g.person_hash === args[0]) Object.assign(g, { ends_at: args[1], left_usd: args[2] }); return result([]); }
      if (sql.startsWith('WITH old AS (SELECT id, ends_at, left_usd FROM starter_grants')) {
        const g = grants.find(g => g.id === args[0] && g.left_usd >= 0.01 && g.ends_at > new Date());
        if (!g) return result([]);
        const was = { ends_at: g.ends_at, left_usd: g.left_usd }; g.left_usd = null;
        return result([was]);
      }
      if (sql.startsWith('UPDATE starter_grants SET left_usd = $2')) { const g = grants.find(g => g.id === args[0] && g.left_usd == null); if (g) g.left_usd = args[1]; return result([]); }
      if (sql.includes('FROM starter_grants WHERE network_hash')) return result([{ n: grants.filter(g => g.network_hash === args[0] && Date.now() - g.granted_at < 30 * DAY).length }]);
      if (sql.includes('FROM starter_grants WHERE org_hash')) return result([{ n: grants.filter(g => g.org_hash === args[0] && Date.now() - g.granted_at < 30 * DAY).length }]);
      if (sql.includes("FROM starter_grants WHERE granted_at >= now() - interval '1 day'")) return result([{ n: grants.filter(g => Date.now() - g.granted_at < DAY).length }]);
      if (sql.startsWith('INSERT INTO starter_grants')) {
        if (grants.some(g => g.person_hash === args[0])) return result([]);
        const g = { id: grants.length + 1, person_hash: args[0], network_hash: args[1], org_hash: args[2], granted_usd: args[3], granted_at: new Date() };
        grants.push(g);
        return result([{ id: g.id }]);
      }
      if (sql.startsWith('DELETE FROM starter_grants')) { grants.splice(grants.findIndex(g => g.id === args[0]), 1); return result([]); }
      throw new Error('unexpected query ' + sql);
    },
  };
}
const DAY = 24 * 3600 * 1000;
// An account signed in with an invented Google account.
const ACCOUNT_KEY = 'k'.repeat(44);
// A paid month's fair use set to 15 here, so the sums below read plainly; unset, it is 20.
const env = (more = {}) => ({ NEAR_REFRESH_TOKEN: SIGN_IN, NEAR_USER_AGENT: BROWSER, TOKEN_ENCRYPTION_KEY: ACCOUNT_KEY, INCLUDED_AI_FAIR_USE_USD: '15', INCLUDED_AI_TRIAL_USD: '10', INCLUDED_AI_MAINTAINER_USD: '15', INCLUDED_AI_CARD_FROM: '9999-01-01T00:00:00Z', ...more });
let people = 0;
const owner = (db, subject = 'g-' + (++people), email = null) => { const id = crypto.randomUUID(); db?.owners.set(id, { provider: 'google', subject, email, email_verified: !!email }); return id; };
// Each claim from its own connection unless a test says otherwise.
let addresses = 0;
const from = () => ({ ip: '198.51.100.' + (++addresses % 250) });
const quiet = fn => async () => { const log = console.log, err = console.error; console.log = console.error = () => {}; try { await fn(); } finally { console.log = log; console.error = err; } };
// The maintainer's notices, as lib/operator-notices.js queues them.
const noticeBox = () => { const told = []; return { told, queue: async text => { told.push(text); } }; };

test('a claim gets 7 free days of its own: a NEAR key with their own ceiling, never reset, for the chosen model', async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const id = owner(db);
  const given = await ai.forOwner(id, from());
  assert.match(given.key, /^sk-[a-f0-9]{32}$/);
  assert.deepEqual(given.models, { provider: 'near', chat: MODEL, background: MODEL, tasks: 'moonshotai/kimi-k3.1-pro-abliterated', name: 'Closedhand Abliterated' }, 'chat and quick checks on the fast model, background tasks on the stronger one; pictures read by the chat model or on the computer');
  const [keyId, made] = [...near.keys][0];
  assert.equal(made.limit, 10, 'the free days\' ceiling');
  assert.match(made.name, new RegExp('^Closedhand ' + id + ' [0-9a-f]{8}$'), 'named by the account, never its email, each key its own name');
  assert.deepEqual(db.rows.map(r => [r.key_id, r.granted_usd]), [[keyId, 10]], 'only NEAR\'s id for it is kept');
  const days = (db.rows[0].ends_at - Date.now()) / DAY;
  assert.ok(days > 6.9 && days <= 7, 'the free days end in 7 days');
  assert.ok(!JSON.stringify(db.rows).includes(given.key), 'the key itself is never stored');
});

test('the sign-in at NEAR: each replacement is kept sealed before it is used, and a new one handed over starts again', async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  await ai.forOwner(owner(db), from());
  assert.equal(near.state.renewals, 1, 'one access token for the whole claim');
  const kept = db.sessions[0].refresh_token;
  assert.match(kept, /^enc:v1:/, 'sealed');
  assert.ok(!kept.includes(near.state.refresh) && !kept.includes(SIGN_IN), 'never in plain text');
  assert.equal(require('../lib/crypto-tokens').decryptString(kept), near.state.refresh, 'NEAR\'s replacement, not the one handed over');
  assert.ok(!JSON.stringify(db.sessions).includes(SIGN_IN), 'only a hash of the one handed over');
  // Another process (a tool beside the service) carries on from the one kept.
  const tool = create({ db, env: env(), request: near.request });
  assert.ok(await tool.forOwner(owner(db), from()), 'not from the spent one handed over');
  assert.equal(near.state.renewals, 2);
  // A new one handed over (a new NEAR_REFRESH_TOKEN) is started from.
  near.state.refresh = 'rt_' + 'b2'.repeat(24);
  const handed = create({ db, env: env({ NEAR_REFRESH_TOKEN: near.state.refresh }), request: near.request });
  assert.ok(await handed.forOwner(owner(db), from()));
  assert.equal(near.state.renewals, 3);
});

test('when NEAR stops taking the sign-in the maintainer is told once, and keys wait; a working one clears it', quiet(async () => {
  const near = nearAi(), db = database(), notices = noticeBox();
  const ai = create({ db, env: env(), request: near.request, notices });
  near.state.refuse = true;
  assert.equal(await ai.forOwner(owner(db), from()), null, 'the claim goes on without a key');
  await ai.settle();
  await ai.sweep();
  assert.equal(notices.told.length, 1, 'once, not every hour');
  assert.match(notices.told[0], /^Closedhand: NEAR AI turned down closedhand\.com's sign-in\. Until you sign in at cloud\.near\.ai again and hand that sign-in to closedhand\.com, nobody new can start the uncensored LLM .*you included, carries on with this month's fair use\.$/);
  assert.ok(!/Managed Models|[A-Z]+_[A-Z_]+|Railway/.test(notices.told[0]), 'what it means and what to do, in the names people know: no retired product name, setting or host');
  assert.ok(!/rt_|sk-|\d{3}/.test(notices.told[0]), 'plain words: no token, no status code');
  near.state.refuse = false;
  near.state.refresh = 'rt_' + 'c3'.repeat(24);
  const again = create({ db, env: env({ NEAR_REFRESH_TOKEN: near.state.refresh }), request: near.request, notices });
  assert.ok(await again.forOwner(owner(db), from()));
  assert.equal(db.sessions[0].failed_at, null, 'working again');
  // A tool run beside the service can't tell the maintainer, so marks nothing.
  near.state.refuse = true;
  const tool = create({ db, env: env({ NEAR_REFRESH_TOKEN: near.state.refresh }), request: near.request });
  await tool.settle();
  assert.equal(db.sessions[0].failed_at, null);
  assert.equal(notices.told.length, 1);
}));

test('any no from NEAR to renewing is told as turning the sign-in down; a busy or failing moment is not', quiet(async () => {
  // 410: NEAR moved the route (8 December 2026) and nobody was told.
  for (const [status, told] of [[410, 1], [404, 1], [400, 1], [429, 0], [408, 0], [503, 0]]) {
    const near = nearAi(), db = database(), notices = noticeBox();
    near.state.refuse = status;
    await create({ db, env: env(), request: near.request, notices }).settle();
    assert.equal(notices.told.length, told, 'answered ' + status);
  }
}));

test('a sign-in for another NEAR account is told once and used for nothing, until one for the keys\' account is handed over', quiet(async () => {
  // 8 December 2026: a sign-in with the wrong Google account made a new,
  // empty NEAR account, and closedhand.com made keys there.
  const near = nearAi(), db = database(), notices = noticeBox();
  assert.ok(await create({ db, env: env(), request: near.request, notices }).forOwner(owner(db), from()), 'a key on record in the right account');
  const other = nearAi({ org: 'org-2' });
  other.state.refresh = 'rt_' + 'd4'.repeat(24);
  const wrong = create({ db, env: env({ NEAR_REFRESH_TOKEN: other.state.refresh }), request: other.request, notices });
  await wrong.settle();
  assert.equal(notices.told.length, 1, 'told as closedhand.com starts');
  assert.match(notices.told[0], /^Closedhand: closedhand\.com's sign-in at NEAR AI is for a different account from the one its keys are in\. Until you sign in at cloud\.near\.ai with that account and hand that sign-in to closedhand\.com, nobody new can start the uncensored LLM .*you included, carries on with this month's fair use\.$/);
  assert.ok(!/Managed Models|[A-Z]+_[A-Z_]+|Railway|rt_|sk-|\d{3}/.test(notices.told[0]), 'in the names people know, no setting, token or status');
  assert.equal(await wrong.forOwner(owner(db), from()), null, 'no key for a new claim');
  assert.equal(await wrong.forOperator().catch(() => null), null, 'nor for closedhand.com itself');
  await wrong.sweep();
  assert.equal(other.keys.size, 0, 'nothing made in the other account');
  assert.equal(notices.told.length, 1, 'once, not every hour');
  // The keys' account handed over again: it works, and a later wrong one is told again.
  near.state.refresh = 'rt_' + 'e5'.repeat(24);
  const right = create({ db, env: env({ NEAR_REFRESH_TOKEN: near.state.refresh }), request: near.request, notices });
  assert.ok(await right.forOwner(owner(db), from()));
  other.state.refresh = 'rt_' + 'f6'.repeat(24);
  await create({ db, env: env({ NEAR_REFRESH_TOKEN: other.state.refresh }), request: other.request, notices }).settle();
  assert.equal(notices.told.length, 2);
}));

test('the first organisation a sign-in reaches is kept; naming another moves on purpose', quiet(async () => {
  const near = nearAi(), db = database(), notices = noticeBox();
  assert.ok(await create({ db, env: env(), request: near.request, notices }).forOwner(owner(db), from()));
  assert.equal(db.sessions[0].org_id, 'org-1');
  const moved = nearAi({ org: 'org-2' });
  moved.state.refresh = 'rt_' + 'a7'.repeat(24);
  assert.ok(await create({ db, env: env({ NEAR_REFRESH_TOKEN: moved.state.refresh, NEAR_ORG_ID: 'org-2' }), request: moved.request, notices }).forOwner(owner(db), from()));
  assert.equal(db.sessions[0].org_id, 'org-2');
  assert.equal(notices.told.length, 0);
}));

test('keys are managed at NEAR AI\'s platform address, and closedhand.com\'s own requests go to its models at the API address', async () => {
  const near = nearAi(), db = database();
  const op = await create({ db, env: env(), request: near.request }).forOperator();
  assert.equal(op.base, 'https://cloud-api.near.ai/v1');
  assert.ok(near.calls.includes('POST /v1/users/me/access-tokens') && near.calls.some(c => c.startsWith('POST /v1/workspaces/ws-1/api-keys')), 'signed in and the key made at the platform address (the stand-in refuses them at the API address)');
});

test('a sign-in whose end renewing no longer moves on is told of once, in its last two days', quiet(async () => {
  const quiet7 = nearAi({ ends: 7 }), calm = database(), told = noticeBox();
  await create({ db: calm, env: env(), request: quiet7.request, notices: told }).settle();
  assert.equal(told.told.length, 0, 'a week ahead, as every renewal gives: nothing said');
  const near = nearAi({ ends: 1.5 }), db = database(), notices = noticeBox();
  const ai = create({ db, env: env(), request: near.request, notices });
  await ai.settle();
  assert.equal(notices.told.length, 1);
  assert.match(notices.told[0], /^Closedhand: closedhand\.com's sign-in at NEAR AI ends on \d{1,2} [A-Z][a-z]+\. /);
  assert.equal(db.sessions[0].warned_for.getTime(), db.sessions[0].expires_at.getTime(), 'remembered for that end');
  await create({ db, env: env(), request: near.request, notices }).settle();
  assert.equal(notices.told.length, 1, 'not again on the next renewal');
}));

test('claiming again gets a new key with what was left and the same end; the old one stops working', async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const id = owner(db);
  await ai.forOwner(id, from());
  const [firstId, first] = [...near.keys][0];
  first.usage = 6.25;
  const again = await ai.forOwner(id, from());
  assert.ok(again.key);
  assert.equal(near.keys.get(firstId).limit, 6.25, 'the old key takes nothing more');
  const [, second] = [...near.keys][1];
  assert.equal(second.limit, 3.75, 'it carries what was left, read afresh');
  assert.equal(db.rows.length, 1);
  const ends = db.rows[0].ends_at;
  assert.ok(ends > new Date(), 'the same free days');
  // Once they are over, claiming again brings nothing.
  db.rows[0].ends_at = new Date(Date.now() - 1000);
  assert.equal(await ai.forOwner(id, from()), null);
});

// Requests still running on a key as it is replaced are billed once they end:
// that comes off the new key, so replacing keys never makes the use endless.
test('what a replaced key is billed afterwards comes off the new one, and an account gets only so many new keys a day', quiet(async () => {
  const near = nearAi(), db = database(), ai = create({ db, env: env(), request: near.request }), id = owner(db);
  await ai.forOwner(id, from());
  const first = [...near.keys.values()][0], firstId = [...near.keys.keys()][0];
  first.usage = 2;
  await ai.forOwner(id, from());
  const held = () => near.keys.get(db.rows[0].key_id);
  assert.equal(held().limit, 8);
  first.usage = 5;
  await ai.sweep();
  assert.equal(held().limit, 5, 'the 3 billed late');
  await ai.sweep();
  assert.equal(held().limit, 5, 'once');
  assert.ok(near.keys.has(firstId), 'kept its hour');
  first.usage = 6;
  await ai.forOwner(id, from());
  assert.equal(held().limit, 4, 'settled before the next key is made');
  for (const r of db.retired.values()) r.at -= 2 * 3600 * 1000;
  db.retired.forEach(r => { r.at = new Date(r.at); });
  await ai.sweep();
  assert.deepEqual([...near.keys.keys()], [db.rows[0].key_id], 'then deleted');
  let made = 0;
  for (let i = 0; i < 15; i++) if (await ai.forOwner(id, from())) made++;
  assert.equal(made, 8, 'ten a day with the two above');
}));

test('how many people start is never a reason to refuse one', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env({ INCLUDED_AI_MONTHLY_PEOPLE: '2', INCLUDED_AI_DAILY_PEOPLE: '2' }), request: near.request });
  for (let i = 0; i < 6; i++) assert.ok(await ai.forOwner(owner(db), from()), 'person ' + (i + 1));
  assert.equal(await ai.offered(from()), true);
  assert.equal(near.keys.size, 6);
}));

test('the hourly sweep stops free days that have run out, once, keeping what they left', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const id = owner(db), still = owner(db);
  await ai.forOwner(id, from());
  await ai.forOwner(still, from());
  const made = near.keys.get(db.rows[0].key_id);
  made.usage = 7.326;
  db.rows[0].ends_at = new Date(Date.now() - 1000);
  assert.equal(await ai.sweep(), 1);
  assert.equal(made.limit, 7.326, 'stopped where it stands');
  assert.ok(db.rows[0].stopped_at);
  assert.equal(db.rows[0].left_usd, 2.67, 'what they left, for a subscription that comes later');
  assert.equal(near.keys.get(db.rows[1].key_id).limit, 10, 'free days still running are left alone');
  assert.equal(await ai.sweep(), 0, 'stopped once');
}));

test('as closedhand.com starts, the sign-in at NEAR is renewed, so one that stopped working is told before anyone needs a key', quiet(async () => {
  const near = nearAi(), db = database();
  await create({ db, env: env(), request: near.request }).settle();
  assert.equal(near.state.renewals, 1);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /const \{ app, hourly, settle, privateLlm, addresses \} = createApp\(\{ db \}\);\n\s+settle\(\);/, 'as it starts, before computers ask');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8'), /const notices = require\('\.\/lib\/operator-notices'\)\.create\(\{ db, env, request \}\);\n\s+const includedAi = require\('\.\/lib\/included-ai'\)\.create\(\{ db, env, request, notices \}\);/, 'with the maintainer\'s notices');
}));

test('NEAR lists keys a page at a time: they are read in pages and kept five minutes; a key not among them is looked for afresh', async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  for (let i = 0; i < 150; i++) near.keys.set('k-' + i, { name: 'Closedhand someone', limit: 20, usage: 0.5, key: 'sk-' + i });
  assert.equal((await ai.allKeys()).length, 150);
  const pages = () => near.calls.filter(c => c.startsWith('GET /v1/workspaces/ws-1/api-keys?'));
  assert.deepEqual(pages().map(c => c.match(/offset=(\d+)/)[1]), ['0', '100']);
  const id = owner(db);
  await ai.forOwner(id, from());
  const before = pages().length;
  assert.deepEqual(await ai.usage(id), { limit: 10, used: 0 });
  assert.deepEqual(await ai.usage(id), { limit: 10, used: 0 });
  assert.equal(pages().length, before, 'the new key was kept when it was made: no pages read');
  near.keys.get(db.rows[0].key_id).usage = 3;
  assert.deepEqual(await ai.usage(id), { limit: 10, used: 0 }, 'kept five minutes');
  assert.equal(await create({ db, env: env(), request: near.request }).usage(id).then(u => u.used), 3, 'read afresh by a process without the list');
});

test('this month\'s spend is added up from NEAR\'s use by model since the first of the month', async () => {
  const near = nearAi({ byModel: [{ model: MODEL, total_cost: 41.5e9 }, { model: 'other', total_cost: 0.25e9 }] });
  const ai = create({ db: database(), env: env(), request: near.request });
  assert.equal(await ai.spentThisMonth(new Date('2027-03-11T09:00:00Z')), 41.75);
  assert.ok(near.calls.includes('GET /v1/organizations/org-1/usage/by-model?period=custom&start=' + encodeURIComponent('2027-03-01T00:00:00.000Z')));
});

test('what is left of the credit every key draws on, and how long it lasts at the last 30 days\' pace', async () => {
  const day = (d, cost) => ({ date: `2027-03-${d}`, requests: 1, input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cost_usd: cost });
  const at = new Date('2027-03-11T09:00:00Z');
  const near = nearAi({ balance: { remaining: 60e9 }, series: [day('01', 0), day('05', 3), day('09', 1.5)] });
  assert.deepEqual(await create({ db: database(), env: env(), request: near.request }).credit(at), { left: 60, days: 80 },
    '$4.50 over the six days since the first use, $0.75 a day');
  const idle = nearAi({ balance: { remaining: null, credit_limits: [{ available: 6e9 }, { available: 4e9 }] } });
  assert.deepEqual(await create({ db: database(), env: env(), request: idle.request }).credit(at), { left: 10, days: null }, 'without a total, each credit\'s; nothing used, no pace');
  const unread = nearAi({ balance: { remaining: 7.5e9 }, series: null });
  assert.deepEqual(await create({ db: database(), env: env(), request: unread.request }).credit(at), { left: 7.5, days: null }, 'the credit shows without the use');
});

test('nothing is made without a sign-in at NEAR, or when NEAR is unreachable', quiet(async () => {
  const near = nearAi();
  assert.equal(await create({ db: database(), env: { TOKEN_ENCRYPTION_KEY: ACCOUNT_KEY }, request: near.request }).forOwner(owner(), from()), null);
  assert.equal(await create({ db: database(), env: env({ NEAR_REFRESH_TOKEN: 'sk-not-a-sign-in' }), request: near.request }).forOwner(owner(), from()), null);
  assert.equal(near.calls.length, 0);
  const down = nearAi(), db = database();
  down.state.down = true;
  assert.equal(await create({ db, env: env(), request: down.request }).forOwner(owner(db), from()), null);
  assert.equal(db.grants.length, 0, 'the free days it held are given back');
}));

test('deleting the account deletes its key', async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const id = owner(db);
  await ai.forOwner(id, from());
  await ai.forget(id);
  assert.equal(near.keys.size, 0);
});

test('the provider and models come from the settings: chat first, support second', async () => {
  const near = nearAi();
  const ai = create({ db: database(), env: env({ INCLUDED_AI_MODELS: MODEL + ', zai-org/GLM-5.3-Flash', INCLUDED_AI_TRIAL_USD: '5' }), request: near.request });
  const given = await ai.forOwner(owner(), from());
  assert.deepEqual(given.models, { provider: 'near', chat: MODEL, background: 'zai-org/GLM-5.3-Flash', tasks: MODEL, name: 'Closedhand Abliterated' }, 'never a vision model: the encryption carries words, and pictures are read on the person\'s computer');
  assert.deepEqual(ai.current(), given.models, 'computers asking get the same pick');
  assert.equal(create({ db: database(), env: {}, request: near.request }).current(), null, 'none without a sign-in at NEAR');
  assert.equal([...near.keys.values()][0].limit, 5);
});

test('an account made since the free trial takes a card gets no free days without one; whoever was told of them still does', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env({ INCLUDED_AI_CARD_FROM: '2027-01-01T17:30:00Z' }), request: near.request });
  const made = (at, subject) => { const id = owner(db, subject); db.owners.get(id).created_at = at; return id; };
  assert.equal(await ai.forOwner(made('2027-01-01T17:31:00Z', 'g-new'), from()), null);
  assert.deepEqual([db.rows.length, db.grants.length, near.keys.size], [0, 0, 0], 'nothing made, and their free trial is still to come');
  const told = made('2027-01-01T17:29:00Z', 'g-told');
  assert.ok(await ai.forOwner(told, from()));
  // Deleted during them and made again since: the rest of them, once.
  await ai.forget(told); db.rows.length = 0;
  assert.ok(await ai.forOwner(made('2027-01-02T09:00:00Z', 'g-told'), from()));
  assert.equal(await ai.forOwner(made('2027-01-02T10:00:00Z', 'g-told'), from()), null);
}));

test('the free days are given once per person: deleting the account and claiming again gets the rest, never more', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const gone = async id => { await ai.forget(id); db.rows.splice(db.rows.findIndex(r => r.owner_id === id), 1); }; // the account's row goes with it
  const first = owner(db, 'g-avery');
  assert.ok(await ai.forOwner(first, from()));
  const ends = db.rows[0].ends_at;
  near.keys.get(db.rows[0].key_id).usage = 4;
  await gone(first);
  assert.equal(near.keys.size, 0, 'its key is deleted');
  const second = owner(db, 'g-avery');
  assert.ok(await ai.forOwner(second, from()), 'the same sign-in, as a new account');
  assert.equal(near.keys.get(db.rows[0].key_id).limit, 6, 'with what was left');
  assert.equal(db.rows[0].ends_at.getTime(), ends.getTime(), 'to the same end');
  assert.equal(await ai.forOwner(owner(db, 'g-avery'), from()), null, 'the rest is taken once');
  // Deleted before its personal URL connected: what was held back counts as left.
  near.keys.get(db.rows[0].key_id).usage = 1.5;
  await gone(second);
  const third = owner(db, 'g-avery');
  await ai.forOwner(third, { ...from(), connected: false });
  assert.equal(near.keys.get(db.rows[0].key_id).limit, 0.5, 'before connecting, only what setting up needs');
  assert.equal(db.rows[0].connect_usd, 4, 'the rest held back');
  near.keys.get(db.rows[0].key_id).usage = 0.25;
  await gone(third);
  assert.ok(await ai.forOwner(owner(db, 'g-avery'), from()));
  assert.equal(near.keys.get(db.rows[0].key_id).limit, 4.25);
  // Free days that are over leave nothing to carry on.
  const fourth = db.rows[0].owner_id;
  db.rows[0].ends_at = new Date(Date.now() - 1000);
  await gone(fourth);
  assert.equal(await ai.forOwner(owner(db, 'g-avery'), from()), null, 'over: nothing new');
  // All used up leaves nothing either.
  const blake = owner(db, 'g-blake');
  assert.ok(await ai.forOwner(blake, from()), 'someone else still gets theirs');
  near.keys.get(db.rows[0].key_id).usage = 10;
  await gone(blake);
  assert.equal(await ai.forOwner(owner(db, 'g-blake'), from()), null, 'used up: nothing new');
  assert.equal(db.grants.length, 2, 'carrying on is no new grant, so the limits on new ones never count it');
  const kept = JSON.stringify(db.grants);
  for (const plain of ['g-avery', 'g-blake', '198.51.100.']) assert.ok(!kept.includes(plain), 'only fingerprints are kept, never ' + plain);
}));

test('one connection gets it a few times a month, then no more; others still do', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const home = { ip: '2001:db8:4:7:a::1' };
  // Ten by default, so an office or a household sharing one connection all get theirs.
  for (let i = 0; i < 10; i++) assert.ok(await ai.forOwner(owner(db), home), 'claim ' + (i + 1));
  assert.equal(await ai.forOwner(owner(db), { ip: '2001:db8:4:7:b::2' }), null, 'another address in the same home');
  assert.equal(await ai.offered(home), false, 'setup is told before claiming');
  assert.equal(await ai.offered({ ip: '203.0.113.9' }), true);
  assert.ok(await ai.forOwner(owner(db), { ip: '203.0.113.9' }));
  // After 30 days the connection's fingerprint is forgotten.
  for (const g of db.grants) g.granted_at = new Date(Date.now() - 31 * 24 * 3600 * 1000);
  assert.ok(await ai.forOwner(owner(db), home));
  assert.equal(db.grants.filter(g => g.network_hash === null).length, 11);
}));

test('NEAR makes the keys, and no key is ever in the code', async () => {
  assert.equal(create({ db: database(), env: env() }).current().provider, 'near');
  for (const f of ['included-ai.js', 'included-ai-near.js', 'near-session.js']) {
    assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '..', 'lib', f), 'utf8'), /sk-or-v1-[A-Za-z0-9]{20,}|rt_[A-Za-z0-9]{20,}|sk-[a-f0-9]{32}/, f);
  }
  assert.equal(fs.existsSync(path.join(__dirname, '..', 'lib', 'included-ai-openrouter.js')), false, 'one provider, the one whose hardware is sealed');
});

test('this month\'s spend, apart: the maintainer\'s own keys closedhand.com did not make, their own Managed Models, and everyone else\'s', async () => {
  const db = database();
  const mine = owner(db), someone = owner(db);
  const near = nearAi({ byModel: [{ model: MODEL, total_cost: 30e9 }], history: { 'k-own': [4, 1.5], 'k-mine': [2], 'k-insights': [0.25], 'k-someone': [22.25] } });
  near.keys.set('k-own', { name: 'My own key', limit: null, usage: 40, key: 'sk-own' });
  near.keys.set('k-mine', { name: 'Closedhand ' + mine, limit: 15, usage: 2, key: 'sk-mine' });
  near.keys.set('k-insights', { name: 'Closedhand insights', limit: 1, usage: 0.25, key: 'sk-ins' });
  near.keys.set('k-someone', { name: 'Closedhand ' + someone, limit: 15, usage: 22.25, key: 'sk-some' });
  db.rows.push({ owner_id: mine, key_id: 'k-mine' }, { owner_id: someone, key_id: 'k-someone' });
  const ai = create({ db, env: env(), request: near.request });
  assert.deepEqual(await ai.spendSplit([mine], new Date('2027-03-11T09:00:00Z')), { total: 30, own: 5.5, you: 2.25, others: 22.25 },
    'a key closedhand.com did not make is the maintainer\'s own use, not Managed Models');
  assert.ok(near.calls.some(c => c.startsWith('GET /v1/organizations/org-1/usage/history?api_key_id=k-own&start_time=' + encodeURIComponent('2027-03-01T00:00:00.000Z'))));
  assert.deepEqual(await ai.spendSplit([], new Date('2027-03-11T09:00:00Z')), { total: 30, own: 5.5, you: 0.25, others: 24.25 }, 'with nobody marked, only closedhand.com\'s own key is the maintainer\'s');
});

// The maintainer's own account (a verified sign-in email in OPERATOR_EMAILS)
// has Managed Models with no charge: a subscriber's monthly fair use, renewing
// on the first of each month with the same carry-over, never free days, and
// never stopped by the sweep or a subscription ending.
const thisMonth = () => { const now = new Date(); return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)); };
test('a month of fair use is 50 and the free days 20 unless set', () => {
  const unset = create({ db: database(), env: env({ INCLUDED_AI_FAIR_USE_USD: '', INCLUDED_AI_TRIAL_USD: '' }) });
  assert.deepEqual([unset.fairUse, unset.trialUsd, unset.trialDays], [50, 20, 7]);
});

test('the maintainer\'s account gets a month of fair use, never free days, never stopped, and claiming again carries on', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env({ OPERATOR_EMAILS: 'Keeper@Example.com' }), request: near.request });
  const keeper = owner(db, 'g-keeper', 'keeper@example.com');
  const given = await ai.forOwner(keeper, from());
  assert.match(given.key, /^sk-/);
  const [firstId, first] = [...near.keys][0];
  assert.equal(first.limit, 15, 'a month of fair use, as a subscriber has');
  assert.equal(db.grants.length, 0, 'never free days');
  assert.deepEqual([db.rows[0].maintainer, db.rows[0].ends_at, db.rows[0].base_for.getTime()], [true, null, thisMonth().getTime()], 'its month runs from the first');
  first.usage = 6;
  db.rows[0].ends_at = null;
  assert.equal(await ai.sweep(), 0);
  assert.equal(await ai.end(keeper), true);
  assert.equal(await ai.subscribe(keeper), true);
  assert.equal(near.keys.get(firstId).limit, 15, 'neither the sweep, nor a subscription ending or starting, changes it');
  const again = await ai.forOwner(keeper, from());
  assert.ok(again.key && again.key !== given.key);
  assert.equal(near.keys.get(firstId).limit, 6, 'the old key takes nothing more');
  assert.equal([...near.keys.values()][1].limit, 9, 'claiming again carries what was left');
  assert.deepEqual(await create({ db, env: env({ OPERATOR_EMAILS: 'keeper@example.com' }), request: near.request }).usage(keeper), { limit: 15, used: 6 }, 'the same month, counted the same');
  const now = create({ db, env: env({ OPERATOR_EMAILS: 'Keeper@Example.com' }), request: near.request });
  assert.equal(await now.collect(keeper), null, 'its computer already has it');
  const guest = await now.forOwner(owner(db, 'g-guest', 'guest@example.com'), from());
  assert.ok(guest && [...near.keys.values()].at(-1).limit === 10, 'anyone else gets the usual free days');
}));

// The maintainer's own Closedhand has no fair use: its month is a ceiling of
// its own (INCLUDED_AI_MAINTAINER_USD), only there for a runaway job, and a
// change to it applies within the month.
test('the maintainer\'s month is a ceiling of its own, not fair use, and a change to it applies at once', quiet(async () => {
  const near = nearAi(), db = database();
  assert.equal(create({ db, env: env({ INCLUDED_AI_MAINTAINER_USD: '' }) }).maintainerUsd, 500, 'unless set');
  const ai = create({ db, env: env({ OPERATOR_EMAILS: 'keeper@example.com', INCLUDED_AI_MAINTAINER_USD: '200' }), request: near.request });
  const keeper = owner(db, 'g-keeper3', 'keeper@example.com');
  await ai.forOwner(keeper, from());
  const [id, key] = [...near.keys][0];
  assert.equal(key.limit, 200, 'the ceiling, not the 15 of fair use');
  key.usage = 160;
  const raised = create({ db, env: env({ OPERATOR_EMAILS: 'keeper@example.com', INCLUDED_AI_MAINTAINER_USD: '500' }), request: near.request });
  await raised.collect(keeper);
  assert.equal(near.keys.get(id).limit, 500, 'raised mid-month, at once');
  await raised.collect(keeper);
  assert.equal(near.keys.get(id).limit, 500);
}));

test('the maintainer\'s month renews on the first with the same carry-over, and a key held from before starts its first month at the hourly check', quiet(async () => {
  const near = nearAi(), db = database();
  const before = create({ db, env: env(), request: near.request });
  const keeper = owner(db, 'g-keeper2', 'keeper@example.com');
  await before.forOwner(keeper, from());
  const [id, key] = [...near.keys][0];
  assert.equal(key.limit, 10, 'free days, before closedhand.com knew whose it was');
  key.usage = 4;
  const ai = create({ db, env: env({ OPERATOR_EMAILS: 'keeper@example.com' }), request: near.request });
  assert.equal(await ai.collect(keeper), null, 'nothing new to hand over');
  assert.equal(near.keys.get(id).limit, 25, 'from the 4 used: a month of fair use and the 6 left, carried in');
  assert.equal(db.rows[0].maintainer, true);
  assert.equal(await ai.collect(keeper), null);
  assert.equal(near.keys.get(id).limit, 25, 'the same month is not begun twice');
  // A new month: from what is used now, with what the last one left, up to a month.
  key.usage = 10;
  db.rows[0].base_for = new Date(Date.UTC(2020, 0, 1));
  await ai.collect(keeper);
  assert.equal(near.keys.get(id).limit, 40, '10 used, 15 for the month and the 15 the last one left, the most that carries');
  assert.deepEqual(await ai.usage(keeper), { limit: 30, used: 0 });
  // No longer the maintainer's: the usual rules again, from what it used.
  key.usage = 12.5;
  assert.equal(await create({ db, env: env(), request: near.request }).collect(keeper), null);
  assert.equal(db.rows[0].maintainer, false);
  assert.equal(near.keys.get(id).limit, 12.5, 'stopped where it stands, like any ended period');
}));

// Free days can't be farmed: a claim with no computer answering at its
// personal URL gets only what setting up needs, one organisation and one
// provider's customer (an IPv6 /48) get them a few times a month, and a day
// gives at most so many in all. The maintainer is told, to raise a limit if
// those are real people.
test('until its personal URL connects, a claim\'s key has only what setting up needs; the rest comes once, when it connects', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env(), request: near.request });
  const id = owner(db);
  const given = await ai.forOwner(id, { ...from(), connected: false });
  assert.match(given.key, /^sk-/, 'setup gets its key at once, as before');
  const made = near.keys.get(db.rows[0].key_id);
  assert.equal(made.limit, 0.5, 'enough to check the models and set up');
  assert.equal(db.rows[0].connect_usd, 9.5, 'the rest held back');
  assert.deepEqual(await ai.usage(id), { limit: 10, used: 0 }, 'the plan is the whole free days all the same');
  assert.equal(await ai.connected(id), true);
  assert.equal(made.limit, 10, 'the free days\' ceiling once it connects');
  assert.equal(db.rows[0].connect_usd, null);
  assert.equal(await ai.connected(id), false, 'once');
  assert.equal(made.limit, 10);
  // Free days that ended before it ever connected add nothing later.
  const late = owner(db);
  await ai.forOwner(late, { ...from(), connected: false });
  db.rows.find(r => r.owner_id === late).ends_at = new Date(Date.now() - 1000);
  assert.equal(await ai.connected(late), false);
  // A personal URL that already works (claimed again on another computer) gets it all at once.
  const ready = owner(db);
  await ai.forOwner(ready, from());
  assert.equal(near.keys.get(db.rows.find(r => r.owner_id === ready).key_id).limit, 10);
}));

test('one organisation\'s work or school sign-ins get the free days a few times a month; personal accounts are not counted together', quiet(async () => {
  const near = nearAi(), db = database(), notices = noticeBox();
  const ai = create({ db, env: env({ INCLUDED_AI_PER_ORG: '2' }), request: near.request, notices });
  const { orgHash, orgOf } = require('../lib/owners');
  const at = (org) => { const id = owner(db); db.owners.get(id).org_hash = orgHash('google', org); return id; };
  assert.ok(await ai.forOwner(at('fernhill.example'), from()));
  assert.ok(await ai.forOwner(at('fernhill.example'), from()));
  assert.equal(await ai.forOwner(at('fernhill.example'), from()), null, 'a third from the same Workspace domain');
  assert.equal(await ai.forOwner(at('fernhill.example'), from()), null);
  assert.equal(notices.told.length, 1, 'the maintainer is told once');
  assert.match(notices.told[0], /one organisation have had the free days 2 times in 30 days.*INCLUDED_AI_PER_ORG/);
  assert.doesNotMatch(notices.told[0], /fernhill/, 'never which one');
  assert.ok(await ai.forOwner(at('larkspur.example'), from()), 'another organisation still does');
  for (let i = 0; i < 4; i++) assert.ok(await ai.forOwner(owner(db), from()), 'personal Google accounts have no organisation');
  // A Microsoft directory counts the same, also for an account signed in before it was kept.
  const tid = '3c1d2e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f', ms = () => { const id = crypto.randomUUID(); db.owners.set(id, { provider: 'microsoft', subject: tid + ':' + crypto.randomUUID() }); return id; };
  assert.equal(orgOf(db.owners.get(ms())), orgHash('microsoft', tid));
  assert.equal(orgOf({ provider: 'microsoft', subject: '9188040d-6c67-4c5b-b112-36a304b66dad:' + crypto.randomUUID() }), null, 'personal Microsoft accounts have none');
  assert.ok(await ai.forOwner(ms(), from()));
  assert.ok(await ai.forOwner(ms(), from()));
  assert.equal(await ai.forOwner(ms(), from()), null);
  // After 30 days the organisation's fingerprint is forgotten.
  for (const g of db.grants) g.granted_at = new Date(Date.now() - 31 * DAY);
  assert.ok(await ai.forOwner(at('fernhill.example'), from()));
  assert.ok(db.grants.filter(g => g.org_hash === null).length >= 7);
}));

test('an internet provider\'s customer is one connection for the free days: a whole IPv6 /48', quiet(async () => {
  const near = nearAi(), db = database();
  const ai = create({ db, env: env({ INCLUDED_AI_PER_CONNECTION: '2' }), request: near.request });
  const { network } = require('../lib/included-ai');
  assert.equal(network('2001:db8:7:1::5'), network('2001:db8:7:ffff:1:2:3:4'), 'every /64 of a /48');
  assert.notEqual(network('2001:db8:7::1'), network('2001:db8:8::1'));
  assert.equal(network('::ffff:203.0.113.9'), '203.0.113.9');
  assert.ok(await ai.forOwner(owner(db), { ip: '2001:db8:7:1::5' }));
  assert.ok(await ai.forOwner(owner(db), { ip: '2001:db8:7:2::5' }));
  assert.equal(await ai.forOwner(owner(db), { ip: '2001:db8:7:3::5' }), null, 'a third /64 of the same /48');
  assert.equal(await ai.offered({ ip: '2001:db8:7:9::1' }), false);
  assert.ok(await ai.forOwner(owner(db), { ip: '2001:db8:8:1::5' }), 'another /48 still does');
}));

test('a day gives at most so many free days in all, and the maintainer is told once', quiet(async () => {
  const near = nearAi(), db = database(), notices = noticeBox();
  const ai = create({ db, env: env({ INCLUDED_AI_GRANTS_PER_DAY: '3' }), request: near.request, notices });
  for (let i = 0; i < 3; i++) assert.ok(await ai.forOwner(owner(db), from()), 'person ' + (i + 1));
  assert.equal(await ai.forOwner(owner(db), from()), null, 'past the day\'s ceiling');
  assert.equal(await ai.offered(from()), false, 'setup is told before claiming');
  assert.equal(await ai.forOwner(owner(db), from()), null);
  assert.equal(notices.told.length, 1);
  assert.match(notices.told[0], /3 people have started their free days in the last 24 hours.*INCLUDED_AI_GRANTS_PER_DAY/);
  for (const g of db.grants) g.granted_at = new Date(Date.now() - DAY - 1000);
  assert.ok(await ai.forOwner(owner(db), from()), 'the next day gives again');
  assert.equal(create({ db: database(), env: env() }).enabled(), true);
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'lib', 'included-ai.js'), 'utf8'), /INCLUDED_AI_GRANTS_PER_DAY \|\| 100\b/, 'a hundred a day unless set');
}));
