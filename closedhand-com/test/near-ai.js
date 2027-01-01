// A stand-in NEAR AI for closedhand.com's tests (lib/included-ai.js,
// lib/near-session.js): nothing leaves this machine.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');

const DAY = 24 * 3600 * 1000;
// The sign-in handed over (NEAR_REFRESH_TOKEN), invented.
const SIGN_IN = 'rt_' + 'a1'.repeat(24);
// The browser it was made in: NEAR renews a sign-in only for that browser.
const BROWSER = 'Mozilla/5.0 (Macintosh) TestBrowser/1.0';

// Where NEAR AI answers: its account, key, usage and sign-in routes at the
// platform address, its models at the API address, which has answered the
// routes that moved with 410 since 8 December 2026.
const PLATFORM = 'https://cloud-platform.near.ai', API = 'https://cloud-api.near.ai';
const serves = url => url.startsWith(PLATFORM + '/') || url.startsWith(API + '/');

// NEAR AI as far as Closedhand uses it: a sign-in whose refresh token is
// replaced each time it is used, keys in one workspace with a spending limit
// and what they have used, and the organisation's credit and spend.
function nearAi({ balance = { remaining: 0 }, series = [], byModel = [], ends = 30, history = {}, org = 'org-1' } = {}) {
  const keys = new Map(), calls = [];
  // down: unreachable; deleteFails: refuses to delete keys; refuse: no longer
  // takes the sign-in (true: 401; or the status it answers with).
  const state = { refresh: SIGN_IN, access: null, renewals: 0, refuse: false, down: false, deleteFails: false };
  const reply = (status, body) => new Response(status === 204 ? null : body === undefined ? '' : JSON.stringify(body), { status });
  const price = usd => (usd == null ? null : { amount: Math.round(usd * 1e9), scale: 9, currency: 'USD' });
  const shown = (id, k) => ({ id, name: k.name, key_prefix: k.key.slice(0, 6), workspace_id: 'ws-1', created_by_user_id: 'u-1', created_at: new Date().toISOString(), is_active: true, spend_limit: price(k.limit), usage: price(k.usage) });
  const request = async (url, opts = {}) => {
    const method = opts.method || 'GET';
    if (url.startsWith(API + '/')) return reply(410, { error: { message: 'This endpoint has been removed from this API. See the API documentation for its new location.', type: 'gone' } });
    assert.ok(url.startsWith(PLATFORM + '/'), 'only NEAR AI is asked: ' + url);
    const where = url.slice(PLATFORM.length);
    calls.push(method + ' ' + where);
    if (state.down) throw new Error('fetch failed');
    if (method === 'POST' && where === '/v1/users/me/access-tokens') {
      if (typeof state.refuse === 'number') return reply(state.refuse, { error: { message: 'refused', type: 'refused' } });
      if (state.refuse || opts.headers.Authorization !== 'Bearer ' + state.refresh || opts.headers['User-Agent'] !== BROWSER) return reply(401, { error: { message: 'Invalid refresh token', type: 'unauthorized' } });
      state.renewals++;
      state.refresh = 'rt_' + crypto.randomBytes(24).toString('hex');
      state.access = 'x.' + Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url') + '.' + state.renewals;
      return reply(200, { access_token: state.access, refresh_token: state.refresh, refresh_token_expiration: new Date(Date.now() + ends * DAY).toISOString() });
    }
    assert.equal(opts.headers.Authorization, 'Bearer ' + state.access, 'only the sign-in\'s access token is used');
    const body = opts.body ? JSON.parse(opts.body) : null;
    if (method === 'GET' && where === '/v1/organizations?limit=100') return reply(200, { organizations: [{ id: org, name: 'Closedhand' }], total: 1, limit: 100, offset: 0 });
    if (method === 'GET' && where === `/v1/organizations/${org}/workspaces?limit=100`) return reply(200, { workspaces: [{ id: 'ws-1', organization_id: 'org-1' }], total: 1, limit: 100, offset: 0 });
    if (method === 'POST' && where === '/v1/workspaces/ws-1/api-keys') {
      assert.equal(body.spendLimit.currency, 'USD');
      assert.ok(Number.isInteger(body.spendLimit.amount), 'in whole nano-dollars');
      // As NEAR does (closedhand.com's log, 2026-12-06): a name a live key has is refused.
      if ([...keys.values()].some(k => k.name === body.name)) return reply(409, { error: { message: 'An API key with this name already exists', type: 'conflict' } });
      const id = crypto.randomUUID(), k = { name: body.name, limit: body.spendLimit.amount / 1e9, usage: 0, key: 'sk-' + crypto.randomBytes(16).toString('hex') };
      keys.set(id, k);
      return reply(201, { ...shown(id, k), key: k.key });
    }
    let m = where.match(/^\/v1\/workspaces\/ws-1\/api-keys\?limit=100&offset=(\d+)&order_by=created_at&order_direction=asc$/);
    if (m && method === 'GET') {
      const all = [...keys], offset = Number(m[1]);
      return reply(200, { api_keys: all.slice(offset, offset + 100).map(([id, k]) => shown(id, k)), total: all.length, limit: 100, offset });
    }
    m = where.match(/^\/v1\/workspaces\/ws-1\/api-keys\/([^/?]+)\/spend-limit$/);
    if (m && method === 'PATCH') {
      const k = keys.get(m[1]);
      if (!k) return reply(404, { error: { message: 'not found', type: 'not_found' } });
      k.limit = body.spendLimit.amount / 1e9;
      return reply(200, shown(m[1], k));
    }
    m = where.match(/^\/v1\/workspaces\/ws-1\/api-keys\/([^/?]+)$/);
    if (m && method === 'DELETE') {
      if (state.deleteFails) return reply(500, { error: { message: 'unavailable', type: 'server_error' } });
      return keys.delete(m[1]) ? reply(204) : reply(404, { error: { message: 'not found', type: 'not_found' } });
    }
    if (method === 'GET' && where === `/v1/organizations/${org}/usage/balance`) return reply(200, balance);
    if (method === 'GET' && where.startsWith(`/v1/organizations/${org}/usage/timeseries?granularity=day&start=`)) return series ? reply(200, { data: series }) : reply(403, { error: { message: 'forbidden', type: 'forbidden' } });
    if (method === 'GET' && where.startsWith(`/v1/organizations/${org}/usage/by-model?period=custom&start=`)) return reply(200, { period: 'custom', data: byModel });
    // Each request's cost, for one key, a page at a time (history: key id -> costs in dollars).
    m = where.match(new RegExp(`^/v1/organizations/${org}/usage/history\\?api_key_id=([^&]+)&start_time=[^&]+&limit=1000&offset=(\\d+)$`));
    if (m && method === 'GET') {
      const all = (history[decodeURIComponent(m[1])] || []).map((usd, i) => ({ id: 'u' + i, api_key_id: m[1], total_cost: Math.round(usd * 1e9) }));
      return reply(200, { data: all.slice(Number(m[2]), Number(m[2]) + 1000), total: all.length, limit: 1000, offset: Number(m[2]) });
    }
    throw new Error('unexpected ' + method + ' ' + url);
  };
  return { request, keys, calls, state };
}

module.exports = { nearAi, serves, SIGN_IN, BROWSER };
