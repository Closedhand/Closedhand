// Each visitor's steps on closedhand.com, for the insights page: the pages
// they saw and where they came from, what they clicked, how long they stayed
// and how far they read, the browser's time zone, language and screen, the
// city and region when Cloudflare gives them, Download, the question box,
// messages, sign-ins and the account a sign-in led to. A visitor is known by
// a keyed fingerprint of their internet address and browser, worked out on
// each request, so nothing is stored in the browser. A sign-up made from the
// Mac app has no browser, so it joins the latest visitor from the same
// internet address within 30 days. The address itself is never written down,
// and the browser only as "iPhone, Safari". The maintainer's own visits and
// known bots are left out; a visitor whose browser never ran the page is
// marked as most likely a program (ran). Kept for a year (sweep).
const crypto = require('node:crypto');

const KEEP_DAYS = 365;
// Steps only a browser running the page, or a person, makes.
// Starting a sign-in is not one: it is a link any program can follow.
const RAN = new Set(['arrive', 'click', 'leave', 'ask', 'message', 'signin', 'signup', 'phone-signup', 'setup']);
// A browser with no screen of its own reports headless Chrome's 800x600 and
// UTC: a program driving a real browser, which runs the page all the same.
const HEADLESS = /^UTC, .*\b800x600 screen$/;
const BOT = /bot|crawl|spider|slurp|preview|fetch|scan|monitor|curl|wget|python|httpx|axios|node|go-http|java\/|headless|lighthouse|facebookexternalhit|embedly|whatsapp|telegram|discord|slack/i;
// Clicks and page leaves a visitor's browser may send, per visitor per hour.
const PER_HOUR = 300;

// "iPhone, Safari": the device and browser, nothing finer.
function deviceOf(ua) {
  const s = String(ua || '');
  const device = /iPad/.test(s) ? 'iPad' : /iPhone/.test(s) ? 'iPhone' : /Android/.test(s) ? (/Mobile/.test(s) ? 'Android phone' : 'Android tablet')
    : /Macintosh|Mac OS X/.test(s) ? 'Mac' : /Windows/.test(s) ? 'Windows' : /CrOS/.test(s) ? 'Chromebook' : /Linux/.test(s) ? 'Linux' : 'Other';
  const browser = /Edg\//.test(s) ? 'Edge' : /OPR\/|Opera/.test(s) ? 'Opera' : /Firefox\/|FxiOS/.test(s) ? 'Firefox'
    : /Chrome\/|CriOS/.test(s) ? 'Chrome' : /Safari\//.test(s) ? 'Safari' : 'Other';
  return device + ', ' + browser;
}

// Where a visitor came from: another site's address, or the ?ref= / utm_source
// a link carried. closedhand.com's own pages are not a source.
function sourceOf(req, own) {
  const tag = req.query?.ref || req.query?.utm_source;
  if (typeof tag === 'string' && tag.trim()) return 'ref: ' + tag.trim().slice(0, 60);
  const from = String(req.get?.('referer') || '');
  try {
    const u = new URL(from);
    if (own.has(u.host)) return null;
    return (u.host + u.pathname).replace(/\/$/, '').slice(0, 200);
  } catch (_) { return null; }
}

// A header's UTF-8 bytes, which Node reads one byte per character
// ("YÃ¨bles"), put back as the words they are ("Yèbles").
function utf8Of(v) {
  if (!/[\x80-\xff]/.test(v) || /[^\x00-\xff]/.test(v)) return v;
  const back = Buffer.from(v, 'latin1').toString('utf8');
  return back.includes('\ufffd') ? v : back;
}

// "Leeds, England": the city and region Cloudflare's visitor location
// headers give, when they are turned on for the site.
function areaOf(req) {
  const h = k => { const v = utf8Of(String(req.get?.(k) || '').trim()); try { return decodeURIComponent(v); } catch (_) { return v; } };
  return [h('cf-ipcity'), h('cf-region')].filter(Boolean).join(', ').slice(0, 120) || null;
}

const clip = (v, max) => (typeof v === 'string' && v.trim() ? v.replace(/\s+/g, ' ').trim().slice(0, max) : null);

function create({ db, env = process.env, sessions = null, baseUrl = 'https://closedhand.com' }) {
  const key = crypto.createHash('sha256').update('visits:' + String(env.VISIT_KEY || env.TOKEN_ENCRYPTION_KEY || '')).digest();
  const own = new Set(['closedhand.com', 'www.closedhand.com']);
  try { own.add(new URL(baseUrl).host); } catch (_) {}
  const operators = [...new Set(String(env.OPERATOR_EMAILS || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean))];

  // The maintainer's own accounts, looked up at most every ten minutes.
  let mine = new Set(), mineAt = 0;
  async function maintainer(req, known = null) {
    const owner = known || sessions?.owner?.(req);
    if (!owner || !operators.length) return false;
    if (Date.now() - mineAt > 600000) {
      mineAt = Date.now();
      mine = new Set((await db.query('SELECT id FROM owners WHERE email_verified AND lower(email) = ANY($1::text[])', [operators])).rows.map(r => r.id));
    }
    return mine.has(owner);
  }

  const visitorOf = req => crypto.createHmac('sha256', key).update(String(req.ip || '') + '|' + String(req.get?.('user-agent') || '')).digest('hex').slice(0, 16);
  const placeOf = req => crypto.createHmac('sha256', key).update('place|' + String(req.ip || '')).digest('hex').slice(0, 16);
  const isBot = req => !req.get?.('user-agent') || BOT.test(req.get('user-agent'));

  // One step. Never throws and never holds the request up.
  // From the Mac app (app: true) the step joins the browser visitor from the
  // same internet address, and the maintainer is left out by their account.
  // Now to the microsecond, as Postgres keeps it: steps a millisecond apart
  // still sort in the order they came.
  const arrived = () => {
    const t = performance.timeOrigin + performance.now(), ms = Math.floor(t);
    return new Date(ms).toISOString().replace('Z', String(Math.floor((t - ms) * 1000)).padStart(3, '0') + 'Z');
  };
  // A step is timed when it arrives, before the lookups below: timed when
  // written, a click and the page's leave sent together could swap places.
  async function record(req, kind, { path = null, detail = null, owner = null, source = false, always = false, app = false, view = null, install = null } = {}) {
    const at = arrived();
    try {
      if (!always && !app && isBot(req)) return;
      if (await maintainer(req, owner)) return;
      const place = placeOf(req);
      // A computer's setup is one visitor whatever address it reports from:
      // the one its first step joined, else the browser that downloaded it.
      const before = install ? (await db.query(`SELECT visitor FROM visits WHERE install = $1 ORDER BY at LIMIT 1`, [install])).rows[0]?.visitor : null;
      const joined = before ? before : app ? (await db.query(`SELECT visitor FROM visits WHERE place = $1 AND at > now() - interval '30 days' AND device IS NOT NULL ORDER BY at DESC LIMIT 1`, [place])).rows[0]?.visitor
          || (install ? 'setup' + install.slice(0, 11) : null)
        // A step from a page already open is the visitor's who opened it, from
        // whatever address it comes now.
        : view ? (await db.query(`SELECT visitor FROM visits WHERE view = $1 AND at > now() - interval '2 days' ORDER BY at LIMIT 1`, [view])).rows[0]?.visitor : null;
      await db.query(`INSERT INTO visits (visitor, place, kind, path, detail, referrer, country, device, owner_id, area, at, view, install) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [joined || visitorOf(req), place, kind, clip(path, 200), clip(detail, 300), source ? sourceOf(req, own) : null,
          clip(String(req.get?.('cf-ipcountry') || ''), 2), app ? null : deviceOf(req.get?.('user-agent')), owner, app ? null : areaOf(req), at, view, install]);
    } catch (e) { console.error('[visits] not kept:', e.message); }
  }

  // Every page a person opens (GET, HTML), with where they came from.
  const pages = new Set(['/', '/ethos', '/architecture', '/pcl', '/benchmark', '/pricing', '/privacy', '/terms', '/open', '/start', '/account', '/carry', '/phone-access/pair', '/subscribe']);
  function middleware(req, res, next) {
    if (req.method === 'GET' && pages.has(req.path)) record(req, 'page', { path: req.path, source: true });
    next();
  }

  // What the page's own script (public/visit.js) sends: a click, with what it
  // said and where it led, and leaving a page, with the seconds on it and how
  // far down it was read. Counted per visitor, so a page left open can't
  // flood the table.
  const sent = new Map();
  function register(app) {
    app.post('/api/visit', (req, res) => {
      res.status(204).end();
      const b = req.body || {};
      if (!['arrive', 'click', 'leave'].includes(b.kind) || !pages.has(String(b.path || '').split('?')[0])) return;
      const who = visitorOf(req), now = Date.now(), hour = sent.get(who);
      const h = hour && now - hour.at < 3600000 ? hour : { at: now, count: 0 };
      if (++h.count > PER_HOUR) return;
      sent.set(who, h);
      if (sent.size > 50000) sent.clear();
      const detail = b.kind === 'arrive'
        ? [clip(b.zone, 60), clip(b.lang, 20), /^\d{2,5}x\d{2,5}$/.test(String(b.screen)) ? b.screen + ' screen' : null].filter(Boolean).join(', ')
        : b.kind === 'click'
        ? [clip(b.text, 80), clip(b.href, 200)].filter(Boolean).join(' → ')
        : `${Math.max(0, Math.min(86400, Math.round(Number(b.secs) || 0)))} s, read ${Math.max(0, Math.min(100, Math.round(Number(b.scroll) || 0)))}%`;
      record(req, b.kind, { path: String(b.path).split('?')[0], detail, view: /^[a-z0-9]{8,24}$/.test(String(b.view)) ? b.view : null });
    });

    // How far a computer's setup has got (webapp/setup-report.js): kept per
    // computer, and each change put on that person's timeline.
    app.post('/api/setup-progress', async (req, res) => {
      res.status(204).end();
      try {
        const b = req.body || {};
        const install = String(b.install || '');
        if (!/^[a-f0-9]{24}$/.test(install) || !['opened', 'step', 'finished', 'problem'].includes(b.event)) return;
        const h = sent.get('setup:' + install), now = Date.now();
        const hour = h && now - h.at < 3600000 ? h : { at: now, count: 0 };
        if (++hour.count > 120) return;
        sent.set('setup:' + install, hour);
        const was = (await db.query('SELECT done FROM setup_installs WHERE install = $1', [install])).rows[0];
        const list = v => (Array.isArray(v) ? v.map(x => clip(String(x), 40)).filter(Boolean).slice(0, 12) : []);
        const done = list(b.done), next = clip(b.next, 40);
        const said = b.event === 'opened' ? 'Opened setup' + (next ? ', at ' + next : '')
          : b.event === 'finished' ? 'Finished setup'
          : b.event === 'problem' ? `Hit a problem${next ? ' at ' + next : ''}: ${clip(b.said, 240) || 'no message'}`
          : (() => { const newly = done.filter(d => !(was?.done || []).includes(d)); return (newly.length ? 'Done ' + newly.join(', ') : 'Moved') + (next ? ', now at ' + next : ''); })();
        if (b.event !== 'problem') {
          const pc = b.computer && typeof b.computer === 'object' ? Object.fromEntries(Object.entries(b.computer).slice(0, 8).map(([k, v]) => [clip(k, 20), typeof v === 'number' ? v : clip(String(v ?? ''), 80)])) : null;
          await db.query(`INSERT INTO setup_installs (install, name, email, next, done, finished, llm, version, desktop, computer, zone)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
            ON CONFLICT (install) DO UPDATE SET last_at = now(), name = coalesce(EXCLUDED.name, setup_installs.name), email = coalesce(EXCLUDED.email, setup_installs.email),
              next = EXCLUDED.next, done = EXCLUDED.done, finished = EXCLUDED.finished, llm = coalesce(EXCLUDED.llm, setup_installs.llm),
              version = coalesce(EXCLUDED.version, setup_installs.version), desktop = EXCLUDED.desktop, computer = coalesce(EXCLUDED.computer, setup_installs.computer), zone = coalesce(EXCLUDED.zone, setup_installs.zone)`,
            [install, clip(b.name, 120), clip(b.email, 200), next, JSON.stringify(done), b.event === 'finished', clip(b.llm, 160), clip(b.version, 20), !!b.desktop, pc ? JSON.stringify(pc) : null, clip(b.zone, 60)]);
        } else {
          await db.query(`UPDATE setup_installs SET last_at = now(), name = coalesce($2, name), email = coalesce($3, email) WHERE install = $1`, [install, clip(b.name, 120), clip(b.email, 200)]);
        }
        await record(req, 'setup', { detail: said, app: true, install });
      } catch (e) { console.error('[visits] setup progress not kept:', e.message); }
    });
  }

  // The people seen in the last `days` days, newest first, each with their
  // steps in order and the account a sign-in tied them to, and how many more
  // only fetched pages: those are counted, not listed, so the programs that
  // outnumber people never push a person out of the list.
  async function recent(days = 14, limit = 500) {
    const ran = [...RAN].map(k => `'${k}'`).join(', ');
    const automated = (await db.query(`SELECT count(DISTINCT visitor)::int AS n FROM visits WHERE at > now() - ($1 || ' days')::interval
      AND visitor NOT IN (SELECT visitor FROM visits WHERE kind IN (${ran}) AND at > now() - ($1 || ' days')::interval)`, [String(days)])).rows[0].n;
    const rows = (await db.query(`
      WITH v AS (SELECT visitor, max(at) AS last FROM visits WHERE at > now() - ($1 || ' days')::interval GROUP BY visitor
        HAVING bool_or(kind IN (${ran})) ORDER BY last DESC LIMIT $2)
      SELECT s.visitor, s.at, s.kind, s.path, s.detail, s.referrer, s.country, s.area, s.device, o.email, a.hostname, s.install
      FROM visits s JOIN v USING (visitor)
      LEFT JOIN owners o ON o.id = s.owner_id
      LEFT JOIN LATERAL (SELECT hostname FROM addresses WHERE owner_id = s.owner_id ORDER BY created_at LIMIT 1) a ON true
      WHERE s.at > now() - ($1 || ' days')::interval
      ORDER BY v.last DESC, s.visitor, s.at, s.id`, [String(days), limit])).rows;
    const out = new Map();
    for (const r of rows) {
      const v = out.get(r.visitor) || { id: r.visitor, first: r.at, last: r.at, country: null, area: null, device: null, source: null, email: null, hostname: null, ran: false, steps: [] };
      v.last = r.at;
      v.country = v.country || r.country;
      v.area = v.area || r.area;
      v.device = v.device || r.device;
      v.source = v.source || r.referrer;
      v.email = v.email || r.email;
      v.hostname = v.hostname || r.hostname;
      v.install = v.install || r.install;
      v.steps.push({ at: r.at, kind: r.kind, path: r.path, detail: r.detail });
      // A person's browser runs the page; a program that only fetches it does not.
      if (RAN.has(r.kind)) v.ran = true;
      if (r.kind === 'arrive') {
        if (HEADLESS.test(r.detail || '')) v.headless = true;
        // Safari on an iPhone or iPad asking for the desktop site says Mac;
        // its screen, upright, says otherwise.
        const [w, h] = (/(\d+)x(\d+) screen/.exec(r.detail || '') || []).slice(1).map(Number);
        if (/^Mac,/.test(v.device || '') && w < h) v.device = v.device.replace(/^Mac/, w < 600 ? 'iPhone' : 'iPad');
      }
      out.set(r.visitor, v);
    }
    for (const v of out.values()) { if (v.headless) v.ran = false; delete v.headless; }
    // Who is setting Closedhand up on that computer, and on what.
    const installs = [...new Set([...out.values()].map(v => v.install).filter(Boolean))];
    const setups = installs.length ? (await db.query(`SELECT install, name, email, next, finished, llm, version, desktop, computer FROM setup_installs WHERE install = ANY($1)`, [installs])).rows : [];
    for (const v of out.values()) {
      const s = setups.find(x => x.install === v.install);
      if (s) { const { install, ...rest } = s; v.setup = rest; }
      delete v.install;
    }
    const people = [...out.values()];
    return { people: people.filter(v => v.ran), automated: automated + people.filter(v => !v.ran).length };
  }

  async function sweep() {
    await db.query(`DELETE FROM visits WHERE at < now() - ($1 || ' days')::interval`, [String(KEEP_DAYS)]);
  }

  return { record, middleware, register, recent, sweep, visitorOf, placeOf };
}

module.exports = { create, deviceOf, sourceOf, areaOf, utf8Of, KEEP_DAYS };
