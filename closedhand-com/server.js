// closedhand.com: the public website, personal URLs, bug report intake for
// copies of Closedhand and messages sent from the website. It holds no one's
// mail, files or conversations.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const net = require('node:net');
const express = require('express');
const { createSessions, equal, seal, open, readCookie } = require('./lib/session');
const languages = require('./lib/languages');

const PUBLIC = path.join(__dirname, 'public');
// Where Railway's sign-in may be sent back to: a personal URL, or the
// computer running Closedhand, at its root.
function railwayReturn(value) {
  let u;
  try { u = new URL(String(value || '')); } catch (_) { return false; }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash) return false;
  if (u.protocol === 'https:') return require('./public/entry-navigation').registeredAddress(u.origin);
  return u.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(u.hostname);
}
// The Closedhand a Railway sign-in is for, as its state names it
// (webapp/railway-move.js begin), or null.
function railwayBack(state) {
  if (typeof state !== 'string' || state.length > 1000) return null;
  try { return JSON.parse(Buffer.from(state, 'base64url').toString('utf8')).b; } catch (_) { return null; }
}
// Railway's sign-in for Closedhand's own app there, a native app with PKCE
// (webapp/railway-move.js holds the same ID).
const RAILWAY_AUTHORIZE = 'https://backboard.railway.com/oauth/auth';
const RAILWAY_CLIENT_ID = 'rlwy_oaci_az4hdCpq4U0seDvW20wyzStx';
const RAILWAY_COOKIE = 'ch_railway';
// As long as the computer waits for the sign-in: long enough to make a
// Railway account and add a card on the way.
const RAILWAY_SIGN_IN_MS = 60 * 60 * 1000;

// Pages name their stylesheets, scripts and images with a fingerprint of the
// file (?v=...). A changed file gets a new address, so no copy of the old one,
// in a browser or at Cloudflare, can ever be paired with a new page. That
// happened: Cloudflare keeps these files four hours, and a deploy showed new
// pages with old styling. An unchanged file can then be kept for a year.
const fingerprints = new Map();
function fingerprint(rel) {
  if (!fingerprints.has(rel)) {
    let v = null;
    try { v = crypto.createHash('sha256').update(fs.readFileSync(path.join(PUBLIC, rel))).digest('hex').slice(0, 12); } catch (_) {}
    fingerprints.set(rel, v);
  }
  return fingerprints.get(rel);
}
const pages = new Map();
// The uncensored LLM Closedhand provides, by the name closedhand.com gives it
// (INCLUDED_AI_MODEL_NAME): every page names it from that one setting, in an
// element marked data-model, so changing the model needs no page edits and
// the name is right before any script runs.
let modelShown = null;
function showModel(name) {
  const shown = String(name || '').replace(/[<>&"]/g, '').trim().slice(0, 80) || null;
  if (shown !== modelShown) { modelShown = shown; pages.clear(); }
}
// The languages pages are written in besides English, each with its words for
// the pages themselves and for what scripts put on them, and the pages that
// have been put into them. The rest are sent in English to everyone.
// A title is what a search result shows largest, so the home page's says what
// Closedhand is in words people there look for.
const SPOKEN = { ja: { page: require('./lib/words-ja'), script: require('./public/words-ja'), title: { 'home.html': 'Closedhand：無検閲のパーソナルAIアシスタント' } } };
const TRANSLATED = new Set(['home.html', 'start.html', 'pay.html', 'chat.html', 'open.html', 'account.html', 'pair.html', 'carry.html', 'pricing.html', 'not-found.html', 'ethos.html', 'benchmark.html', 'unsubscribe.html']);
// Pages with an address for each language, for search engines: English at the
// page's own, the one its canonical link gives, and the others at ?lang=.
const LISTED = { 'home.html': '/', 'pricing.html': '/pricing', 'ethos.html': '/ethos', 'benchmark.html': '/benchmark' };
const addressIn = (at, lang) => 'https://closedhand.com' + at + (lang === 'en' ? '' : '?lang=' + lang);
const addresses = at => [['x-default', addressIn(at, 'en')], ...Object.keys(languages.NAMES).map(l => [l, addressIn(at, l)])];
// Where search engines are told what there is to list (robots.txt names it).
const siteMap = () => {
  const one = (loc, others = []) => `<url><loc>${loc}</loc>${others.map(([l, href]) => `<xhtml:link rel="alternate" hreflang="${l}" href="${href}"/>`).join('')}</url>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">
${[...Object.values(LISTED).flatMap(at => Object.keys(languages.NAMES).map(l => one(addressIn(at, l), addresses(at)))),
    ...['/architecture', '/pcl', '/privacy', '/terms'].map(at => one(addressIn(at, 'en')))].join('\n')}
</urlset>
`;
};
const read = name => fs.readFileSync(path.join(__dirname, 'views', name), 'utf8');
// The page in a language, with its words, its letters (lang.css) and the way
// to the other language in its footer.
function speak(html, name, lang) {
  if (!TRANSLATED.has(name)) return html;
  const words = SPOKEN[lang];
  if (words) {
    html = languages.translate(html, { ...words.script, ...words.page }, require('./public/translate'))
      .replace('<html lang="en"', `<html lang="${lang}"`)
      .replace(/<title>[^<]*/, whole => (words.title[name] ? '<title>' + words.title[name] : whole))
      .replace(/<head>/, `<head>\n<link rel="stylesheet" href="/lang.css">\n<script src="/words-${lang}.js"></script><script src="/translate.js"></script>`);
  }
  const at = LISTED[name];
  if (at) {
    html = html.replace(/\s*<link rel="canonical"[^>]*>/, '').replace('</head>', `  <link rel="canonical" href="${addressIn(at, words ? lang : 'en')}">
${addresses(at).map(([l, href]) => `  <link rel="alternate" hreflang="${l}" href="${href}">`).join('\n')}
</head>`);
  }
  const others = Object.entries(languages.NAMES).filter(([l]) => l !== lang)
    .map(([l, shown]) => `<a class="lang-link" href="?lang=${l}" hreflang="${l}" lang="${l}" translate="no">${shown}</a>`).join('');
  return html.replace(/(<footer\b[^>]*>|<div class="site-foot">)([\s\S]*?)(<\/footer>|<\/div>)/, (whole, open, links, close) => open + links + others + close);
}
function dress(source, name, lang) {
  // Every page people browse reports their steps (public/visit.js, lib/visits.js).
  const spoken = speak(source, name, lang);
  return (name === 'insights.html' ? spoken : spoken.replace('</body>', '  <script src="/visit.js" defer></script>\n</body>')).replace(
    /((?:href|src|data-[a-z-]+)=")(\/[^"#?]+\.(?:css|js|png|svg|jpg|webp|ico|mov|webm))"/g,
    (whole, attr, url) => { const v = fingerprint(url.slice(1)); return v ? attr + url + '?v=' + v + '"' : whole; })
    // A link preview's image, by its full address, versioned the same way:
    // apps keep a preview by its address, so a changed image gets a new one.
    .replace(/(content="https:\/\/closedhand\.com)(\/[^"#?]+\.(?:png|jpg|webp))"/g,
      (whole, attr, url) => { const v = fingerprint(url.slice(1)); return v ? attr + url + '?v=' + v + '"' : whole; })
    .replace(/(<([a-z][a-z0-9]*)\b[^>]*\sdata-model\b[^>]*>)[^<]*(<\/\2>)/g, (whole, open, tag, close) => (modelShown ? open + modelShown + close : whole));
}
function render(name, lang = 'en') {
  const key = lang + ' ' + name;
  if (!pages.has(key)) pages.set(key, dress(read(name), name, lang));
  return pages.get(key);
}
function page(name) {
  return (req, res) => { const lang = languages.of(req, res); res.set('Cache-Control', 'no-cache').type('html').send(render(name, lang)); };
}

// request is the fetch used to reach Google, Microsoft and copies of
// Closedhand; tests pass a stand-in. startMailWorker starts the assistant
// email worker (it does nothing unless email is switched on); tests pass a
// stand-in too.
function createApp({ db, env = process.env, request = fetch, startMailWorker = require('./lib/assistant-mail-worker').start }) {
  const baseUrl = (env.BASE_URL || 'https://closedhand.com').replace(/\/$/, '');
  const secret = env.SESSION_SECRET;
  if (!env.TOKEN_ENCRYPTION_KEY) throw new Error('TOKEN_ENCRYPTION_KEY is not set');
  const sessions = createSessions({ secret, secure: baseUrl.startsWith('https://') });

  const app = express();
  app.disable('x-powered-by');
  // Visitors arrive through Cloudflare, then Railway's edge, each adding one
  // X-Forwarded-For entry. Trusting exactly those two hops gives the address
  // Cloudflare saw, which a visitor cannot forge from their side. With
  // EDGE_SECRET set, Cloudflare's own word for the address is used instead
  // (below), as the number of hops is not always the same.
  app.set('trust proxy', Number(env.TRUSTED_PROXY_HOPS || 2));
  app.use((req, res, next) => {
    res.set({ 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY' });
    // Browsers that have seen the site once use HTTPS for it from then on.
    if (baseUrl.startsWith('https://')) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });
  // Visitors arrive through Cloudflare, which adds a header carrying
  // EDGE_SECRET. A request that goes around Cloudflare could pretend to come
  // from any address and slip past the rate limits, so it is turned away.
  // Railway's health check and the relay's report, which carries its own
  // secret, are let through.
  if (env.EDGE_SECRET) {
    app.use((req, res, next) => {
      if (req.path === '/health' || req.path === '/jobs/relay-seen') return next();
      if (!equal(req.headers['x-closedhand-edge'], env.EDGE_SECRET)) return res.status(403).type('text/plain').send('Please open https://closedhand.com');
      // Cloudflare says whose request it is (CF-Connecting-IP), writing over
      // anything a visitor sends under that name, so once the request is
      // known to come through Cloudflare that is the visitor's address.
      // Counting X-Forwarded-For hops gave Cloudflare's own addresses as the
      // visitor's whenever Railway added one more on the way: one visitor then
      // looked like many, and strangers like one.
      const seen = String(req.headers['cf-connecting-ip'] || '').trim();
      if (net.isIP(seen)) Object.defineProperty(req, 'ip', { value: seen });
      next();
    });
  }
  // Only bug reports, assistant email replies (which may carry attachments)
  // and the relay's list of the personal URLs connected to it are large;
  // every other request is small. Polar's webhooks
  // and BTCPay's are kept as they came, to check their signature (lib/plus.js,
  // lib/ahead.js).
  app.use('/api/plus/webhook', express.raw({ type: '*/*', limit: '256kb' }));
  app.use('/api/ahead/btcpay', express.raw({ type: '*/*', limit: '256kb' }));
  app.use('/api/bug-intake', express.json({ limit: '8mb' }));
  app.use('/api/assistant-mail-relay/outbox', express.json({ limit: '8mb' }));
  app.use('/jobs/relay-seen', express.json({ limit: '1mb' }));
  // A question from the home page carries its conversation so far, encrypted.
  app.use('/api/ask', express.json({ limit: '128kb' }));
  // The chat's messages, more of them and longer (lib/ask.js chat).
  app.use('/api/chat', express.json({ limit: '512kb' }));
  // News, and everyone it goes to (lib/emails.js).
  app.use('/api/insights/emails', express.json({ limit: '256kb' }));
  app.use(express.json({ limit: '32kb' }));
  app.use(express.static(PUBLIC, {
    index: false,
    setHeaders(res, file) {
      const v = res.req.query.v, rel = path.relative(PUBLIC, file).split(path.sep).join('/');
      res.set('Cache-Control', v && v === fingerprint(rel) ? 'public, max-age=31536000, immutable' : 'no-cache');
    },
  }));

  app.get('/health', (req, res) => res.json({ ok: true }));
  // Browsers and crawlers ask for /favicon.ico whatever a page names.
  app.get('/favicon.ico', (req, res) => res.type('png').sendFile(path.join(PUBLIC, 'favicon.png')));
  // Lets Microsoft confirm closedhand.com publishes these sign-in apps, so
  // its permission screen names closedhand.com.
  app.get('/.well-known/microsoft-identity-association.json', (req, res) => {
    const ids = String(env.MICROSOFT_ASSOCIATED_APP_IDS || env.MICROSOFT_CLIENT_ID || '').split(',').map(s => s.trim())
      .filter(id => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(id));
    res.json({ associatedApplications: ids.map(applicationId => ({ applicationId })) });
  });
  // Each visitor's steps, for the insights page (lib/visits.js).
  const visits = require('./lib/visits').create({ db, env, sessions, baseUrl });
  app.use(visits.middleware);
  visits.register(app);
  app.get('/', page('home.html'));
  app.get('/robots.txt', (req, res) => res.type('text').send('User-agent: *\nAllow: /\n\nSitemap: https://closedhand.com/sitemap.xml\n'));
  app.get('/sitemap.xml', (req, res) => res.type('application/xml').send(siteMap()));
  app.get('/ethos', page('ethos.html'));
  app.get('/architecture', page('architecture.html'));
  app.get('/pcl', page('pcl.html'));
  app.get('/benchmark', page('benchmark.html'));
  app.get('/pricing', page('pricing.html'));
  app.get('/privacy', page('privacy.html'));
  app.get('/terms', page('terms.html'));
  app.get('/open', page('open.html'));
  app.get('/start', page('start.html'));
  app.get('/pay', page('pay.html'));
  app.get('/chat', page('chat.html'));
  app.get('/account', page('account.html'));
  app.get('/phone-access/pair', page('pair.html'));
  app.get('/carry', page('carry.html'));
  // Older links to a dashboard on closedhand.com lead to the finder instead.
  app.get(['/dashboard', '/keep'], (req, res) => {
    const query = req.url.includes('?') ? req.url.slice(req.url.indexOf('?')) : '';
    res.redirect('/open?next=' + encodeURIComponent(req.path + query));
  });

  require('./lib/signin').register(app, {
    db, sessions, baseUrl, request, visits, pepper: String(env.TOKEN_ENCRYPTION_KEY || ''),
    clients: {
      google: { id: env.GOOGLE_CLIENT_ID, secret: env.GOOGLE_CLIENT_SECRET },
      microsoft: { id: env.MICROSOFT_CLIENT_ID, secret: env.MICROSOFT_CLIENT_SECRET },
    },
  });
  // Closedhand Managed Models' keys (lib/included-ai.js) and the subscription,
  // which continues them (lib/plus.js), shared by the account routes; the
  // maintainer's notices about them (lib/capacity.js, lib/operator-notices.js)
  // reach the maintainer's own Closedhand through those routes too.
  const notices = require('./lib/operator-notices').create({ db, env, request });
  const includedAi = require('./lib/included-ai').create({ db, env, request, notices });
  showModel(includedAi.current()?.name);
  const ahead = require('./lib/ahead').create({ db, env, request, includedAi, notices, baseUrl });
  const plus = require('./lib/plus').create({ db, env, request, includedAi, ahead, notices, baseUrl });
  const capacity = require('./lib/capacity').create({ db, env, notices, includedAi, baseUrl });
  const privateLlm = require('./lib/private-llm-check').create({ db, notices, includedAi });
  const backup = require('./lib/backup').create({ db, env, notices });
  // The emails people are sent, and the way to unsubscribe from them.
  const emails = require('./lib/emails').create({ db, env, request, baseUrl });
  const addresses = require('./lib/addresses').register(app, { db, sessions, secret, baseUrl, env, request, includedAi, plus, ahead, notices, visits, emails });
  plus.register(app, { sessions });
  ahead.register(app, { sessions });
  const bugs = require('./lib/bugs').register(app, { db, secret: env.BUG_RECEIPT_SECRET || secret, notices, env });
  const messages = require('./lib/messages').create({ db, notices });
  messages.register(app, { visits });
  const ask = require('./lib/ask').create({ db, env, includedAi });
  ask.register(app, { visits, sessions, plus, baseUrl });
  require('./lib/insights').register(app, { db, sessions, render, env, request, includedAi, backup, ask, visits, emails, plus, baseUrl });

  // The assistant email relay and the worker that moves its mail through
  // Amazon SES (lib/assistant-mail-*.js). A worker that cannot start leaves
  // the website up and the relay reporting itself unavailable.
  const mailDb = require('./lib/db-driver-pg').createPgClient({ pool: db });
  let mailWorker = null;
  try { mailWorker = startMailWorker(mailDb, env) || null; }
  catch (e) { console.error('[assistant email] The mail worker did not start:', e.message); }
  require('./lib/assistant-mail-relay').createRelay({ db: mailDb, owner: req => sessions.owner(req), secret, env, baseUrl, ready: () => !!mailWorker }).register(app);
  app.get('/assistant-email/confirm', (req, res) => { res.set('Cache-Control', 'no-store').type('html').send(render('assistant-email-confirm.html')); });

  // Railway's sign-in for Go always-on starts here and comes back here, the
  // one address Railway knows, then goes straight on to the Closedhand that
  // asked (webapp/railway-move.js): at its personal URL, or on its own
  // computer. Only the browser that started it, here, can finish it: a
  // short-lived cookie holds the sign-in's state from start to return, so a
  // link to Railway made elsewhere, with Closedhand's app on it, sends
  // nobody's access anywhere. And a personal URL is sent on to only for the
  // account it belongs to, signed in here (once, through the usual sign-in),
  // so nobody can start a sign-in that ends at their own personal URL in
  // someone else's browser. The computer itself (localhost) needs no
  // sign-in: nobody else can be reached there. Nothing else is kept, and the
  // code is no use without the verifier that stays on that computer.
  const said = (status, title, lede) => (req, res) => res.status(status).set('Cache-Control', 'no-store').type('html').send(dress(read('not-found.html')
    .replace('<title>Not found | Closedhand</title>', `<title>${title} | Closedhand</title>`)
    .replace(/<h1 class="title">[^<]*<\/h1>\s*<p class="lede ch-lede">[\s\S]*?<\/p>/, `<h1 class="title">${title}</h1>\n    <p class="lede ch-lede">${lede}</p>`), 'not-found.html', languages.of(req, res)));
  // Opened any other way, they are pages like any missing one.
  const missing = (req, res) => res.status(404).set('Cache-Control', 'no-cache').type('html').send(render('not-found.html', languages.of(req, res)));
  emails.register(app, { render, languages, missing });
  const notYours = said(403, 'Not your personal URL', 'That personal URL belongs to another Closedhand account, so nothing went to Railway. <a href="/account">Sign in with your own</a> and press Move to Railway again.');
  const startAgain = said(400, 'Start again from Closedhand', 'That Railway sign-in didn’t start in this browser, or took over an hour, so nothing was sent on. Press Move to Railway in My Account to try again.');
  const stateHash = state => crypto.createHash('sha256').update('railway-state:' + state).digest('base64url');
  const railwayClient = String(env.RAILWAY_CLIENT_ID || RAILWAY_CLIENT_ID);
  app.get('/railway/start', async (req, res) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    const { state, code_challenge: challenge, client_id: clientId } = req.query;
    const back = railwayBack(state);
    if (!railwayReturn(back) || typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || clientId !== railwayClient) return missing(req, res);
    try {
      if (back.startsWith('https://')) {
        const owner = sessions.owner(req);
        // Signing in comes back here (entry-navigation.js signInReturn).
        if (!owner) return res.redirect('/account?then=' + encodeURIComponent(req.originalUrl));
        const theirs = await db.query('SELECT 1 FROM addresses WHERE owner_id = $1 AND hostname = $2', [owner, new URL(back).hostname]);
        if (!theirs.rowCount) return notYours(req, res);
      }
    } catch (e) {
      console.error('[railway] start:', e.message);
      return res.status(503).type('text/plain').send('Could not start the move just now. Please try again.');
    }
    res.append('Set-Cookie', `${RAILWAY_COOKIE}=${seal(secret, 'railway', { s: stateHash(state), exp: Date.now() + RAILWAY_SIGN_IN_MS })}; Path=/railway; HttpOnly; SameSite=Lax; Max-Age=${RAILWAY_SIGN_IN_MS / 1000}${baseUrl.startsWith('https://') ? '; Secure' : ''}`);
    const params = new URLSearchParams({
      response_type: 'code', client_id: railwayClient, redirect_uri: baseUrl + '/railway/return', scope: 'openid email profile workspace:member',
      state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'consent',
    });
    res.redirect(RAILWAY_AUTHORIZE + '?' + params);
  });
  app.get('/railway/return', (req, res) => {
    const back = railwayBack(req.query.state);
    if (!railwayReturn(back)) return missing(req, res);
    const started = open(secret, 'railway', readCookie(req, RAILWAY_COOKIE));
    res.append('Set-Cookie', `${RAILWAY_COOKIE}=; Path=/railway; HttpOnly; SameSite=Lax; Max-Age=0${baseUrl.startsWith('https://') ? '; Secure' : ''}`);
    if (!started || !equal(started.s, stateHash(req.query.state))) return startAgain(req, res);
    const next = new URL('/api/move/railway/return', back);
    for (const key of ['code', 'state', 'error']) if (typeof req.query[key] === 'string') next.searchParams.set(key, req.query[key]);
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer').redirect(next.href);
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(missing);
  // Malformed or oversized requests get a plain answer, never a stack trace.
  app.use((err, req, res, next) => {
    const status = Number.isInteger(err.status) && err.status >= 400 && err.status < 500 ? err.status : 500;
    if (status === 500) console.error('[closedhand.com]', req.method, req.path, err.message);
    if (res.headersSent) return next(err);
    res.status(status).json({ error: status === 413 ? 'That request is too large.' : status < 500 ? 'That request could not be read.' : 'Something went wrong. Please try again.' });
  });
  // Run hourly: news still waiting to be sent goes (lib/emails.js), free days that have run out and months carried on past
  // fair use end, keys are brought in line with their subscriptions and plans
  // paid ahead (a new month's fair use, or one that has ended), the
  // maintainer is told what needs raising, a notice their computer has not
  // collected for an hour goes by email too, messages from the website older than
  // 90 days are deleted, bug reports' screenshots go once resolved or after
  // 30 days, personal URLs and names that have had their time are let go,
  // and once a day the database is backed up.
  async function hourly() {
    await includedAi.sweep().catch(e => console.error('[included ai] sweep:', e.message));
    await plus.sweep().catch(e => console.error('[plus] sweep:', e.message));
    await ahead.sweep().catch(e => console.error('[ahead] sweep:', e.message));
    await capacity.check().catch(e => console.error('[capacity] check:', e.message));
    await notices.emailStale().catch(e => console.error('[operator] notices:', e.message));
    await messages.sweep().catch(e => console.error('[messages] sweep:', e.message));
    await bugs.sweep().catch(e => console.error('[bugs] sweep:', e.message));
    await emails.goOn().catch(e => console.error('[emails] news:', e.message));
    await addresses.sweep().catch(e => console.error('[addresses] sweep:', e.message));
    await backup.daily().catch(e => console.error('[backup] daily:', e.message));
    await visits.sweep().catch(e => console.error('[visits] sweep:', e.message));
    await ask.sweep().catch(e => console.error('[ask] sweep:', e.message));
  }
  return { app, sessions, plus, messages, addresses, bugs, hourly, privateLlm, settle: () => includedAi.settle(), stopMail: () => typeof mailWorker === 'function' && mailWorker() };
}

if (require.main === module) {
  const { connect, migrate } = require('./lib/db');
  (async () => {
    const db = connect();
    await migrate(db);
    const { app, hourly, settle, privateLlm, addresses } = createApp({ db });
    settle();
    // Every 15 minutes, the uncensored LLM checked as people's Closedhands use it.
    privateLlm.start();
    // Once a minute after starting too, so frequent deploys never skip it.
    setTimeout(hourly, 60000).unref();
    setInterval(hourly, 3600000).unref();
    setInterval(() => addresses.sendWaiting().catch(e => console.error('[sign-up] waiting emails:', e.message)), 30000).unref();
    const port = Number(process.env.PORT || 8080);
    app.listen(port, () => console.log(`[closedhand.com] listening on ${port}`));
  })().catch(e => { console.error('[closedhand.com] failed to start:', e.message); process.exit(1); });
}

module.exports = { createApp };
