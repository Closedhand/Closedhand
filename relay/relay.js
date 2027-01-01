// The relay between the internet and each person's computer, for personal
// URLs (<name>.closedhand.ai). A browser's connection to a personal URL is
// passed to that person's computer still encrypted: the relay reads only the
// name the browser asks for (sni.js) and holds no key for it, so nobody
// between the browser and the computer, the relay's operator included, can
// read what passes. The encryption ends inside Closedhand on the computer,
// with the computer's own certificate.
//
// Each computer keeps one connection to the relay open from its side (it is
// usually behind a home router), to the relay's own name, which the relay
// does end itself with its own certificate, pinned by the computer. On it the
// computer shows a pass from closedhand.com naming its personal URL and the
// public key the pass is for, and signs the relay's nonce with that key, so a
// pass is useless without the computer it was made for. For each browser
// connection the relay asks for a data connection, the computer opens one
// back with the id it was given, and the relay joins the two.
//
// Port 80 answers Let's Encrypt's checks for a computer's certificate with
// the answers its computer registered (they are public by design), and sends
// everything else to https.
//
// The relay can run as several machines, one near each part of the world
// (peering, below). Browsers and computers each reach the machine nearest
// them. A machine that is handed a browser for a computer connected to
// another passes the connection on to that one, still encrypted, over the
// host's private network, and does the same with a computer's data
// connection that reached the wrong one. A computer that reconnects
// somewhere else (a laptop taken abroad) is taken there, and the machine it
// left lets go of it. Every machine tells the others, over and over, which
// computers it has: asking only when a browser came cost it seconds after a
// quiet spell, as the way between two machines goes cold, and what calls a
// personal URL by itself (LINE, passing on a message) waits less than that.
const net = require('net');
const tls = require('tls');
const http = require('http');
const crypto = require('crypto');
const { Duplex } = require('stream');
const { EventEmitter } = require('events');
const { serverName, MAX_HELLO } = require('./sni');
const { proxyHeader } = require('./proxy');

const PERSONAL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
// A browser sends its ClientHello in its first packet: a connection that
// hasn't within this long is let go. A computer's connection to the relay's
// own name then has a little longer to show its pass, or what it is for.
const HELLO_WITHIN_MS = 3000;
const SAY_WITHIN_MS = 10000;
const DIAL_WITHIN_MS = 10000;
const PING_EVERY_MS = 25000;
const TELL_EVERY_MS = 15000;
const NAMES_AT_ONCE = 150; // under MAX_LINE, at a name's longest
const MAX_WAITING_PER_NAME = 64;
const MAX_LINE = 16 * 1024;
// From one internet address (one IPv6 /64), at most this many connections
// waiting (not yet past their name, or waiting for their computer to answer),
// and this many in all, so nobody can hold the relay's connections for
// everyone else. A computer's own connections count only until it has shown
// its pass or the browser it is for: then they are the computer's, not the
// address's.
const MAX_WAITING_PER_SOURCE = 64;
const MAX_PER_SOURCE = 512;

const b64u = buf => Buffer.from(buf).toString('base64url');

// A pass from closedhand.com: base64url(JSON { h: hostname, k: base64url of
// the computer's raw Ed25519 public key, e: expiry in ms }) "." base64url of
// closedhand.com's Ed25519 signature over the first part.
function readPass(pass, passKey, now = Date.now()) {
  const [body, sig] = String(pass || '').split('.');
  if (!body || !sig) return null;
  let ok = false;
  try { ok = crypto.verify(null, Buffer.from(body), passKey, Buffer.from(sig, 'base64url')); } catch (_) { return null; }
  if (!ok) return null;
  let claims;
  try { claims = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch (_) { return null; }
  if (!claims || typeof claims.h !== 'string' || typeof claims.k !== 'string' || !(claims.e > now)) return null;
  return claims;
}

function rawKey(k) {
  const raw = Buffer.from(k, 'base64url');
  if (raw.length !== 32) throw new Error('not an Ed25519 key');
  return crypto.createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}

// Lines of JSON on a socket, at most MAX_LINE each; stops at the first line
// whose handler returns 'raw', leaving the rest of the socket to the caller.
function lines(socket, onLine) {
  let buf = '';
  const onData = chunk => {
    buf += chunk.toString('utf8');
    if (buf.length > MAX_LINE) { socket.destroy(); return; }
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let msg;
      try { msg = JSON.parse(line); } catch (_) { socket.destroy(); return; }
      if (onLine(msg) === 'raw') {
        socket.removeListener('data', onData);
        if (buf) socket.unshift(Buffer.from(buf, 'utf8'));
        return;
      }
    }
  };
  socket.on('data', onData);
}
const send = (socket, msg) => { if (!socket.destroyed) socket.write(JSON.stringify(msg) + '\n'); };

// A connection whose first bytes were already read (to learn its name), as a
// stream that gives them again first. TLS reads a plain socket straight from
// the network, so bytes read before it would otherwise be lost.
function replaying(socket, first) {
  const d = new Duplex({
    read() { socket.resume(); },
    write(chunk, enc, cb) { socket.write(chunk, enc, cb); },
    final(cb) { socket.end(); cb(); },
    destroy(err, cb) { socket.destroy(); cb(err); },
  });
  d.push(first);
  socket.on('data', chunk => { if (!d.push(chunk)) socket.pause(); });
  socket.on('end', () => d.push(null));
  socket.on('close', () => d.destroy());
  socket.on('error', () => d.destroy());
  d.remoteAddress = socket.remoteAddress;
  return d;
}

// The address connections are counted under: all of an IPv4 address, the
// first half of an IPv6 one (a home gets a whole /64).
function sourceOf(ip) {
  const text = String(ip || '').trim().toLowerCase().replace(/^::ffff:(?=\d+\.)/, '');
  if (!text.includes(':')) return text || '?';
  const [head, tail = ''] = text.split('::');
  const a = head ? head.split(':') : [], b = tail ? tail.split(':') : [];
  const full = text.includes('::') ? [...a, ...Array(Math.max(0, 8 - a.length - b.length)).fill('0'), ...b] : a;
  return full.slice(0, 4).map(part => parseInt(part || '0', 16).toString(16)).join(':') + '::/64';
}

// Connections counted by the address they came from. hold() gives a handle
// for one connection, or null when that address has its share already:
// settle() once it no longer waits, release() once it no longer counts.
function sourceCounts({ maxWaiting, maxTotal }) {
  const by = new Map(); // source -> { waiting, total }
  function hold(from) {
    const key = sourceOf(from);
    const s = by.get(key) || { waiting: 0, total: 0 };
    if (s.waiting >= maxWaiting || s.total >= maxTotal) return null;
    s.waiting++; s.total++;
    by.set(key, s);
    let waiting = true, counted = true;
    const settle = () => { if (waiting) { waiting = false; s.waiting--; } };
    const release = () => {
      if (!counted) return;
      settle(); counted = false; s.total--;
      if (!s.total && by.get(key) === s) by.delete(key);
    };
    return { settle, release };
  }
  return { hold, size: () => by.size, of: from => ({ ...(by.get(sourceOf(from)) || { waiting: 0, total: 0 }) }) };
}

// proxied: the host's front door puts a PROXY header before each connection
// on port 443 (proxy.js), and the browser's address is read from it.
// peering: { self: { host, port }, key, peers: async () => [{ host, port }] }
// when the relay runs as several machines: this machine's private address,
// a key every machine shares (from the relay's own key, main.js), and the
// other machines now.
function createRelay({ domain, controlHost, controlKey, controlCert, passKey, proxied = false, maxWaitingPerSource = MAX_WAITING_PER_SOURCE,
  maxPerSource = MAX_PER_SOURCE, helloWithinMs = HELLO_WITHIN_MS, sayWithinMs = SAY_WITHIN_MS, log = () => {}, now = () => Date.now(), peering = null }) {
  const suffix = '.' + domain;
  const passPublic = typeof passKey === 'string' ? crypto.createPublicKey(passKey) : passKey;
  const sources = sourceCounts({ maxWaiting: maxWaitingPerSource, maxTotal: maxPerSource });
  const computers = new Map(); // hostname -> { socket, challenges: Map(token -> answer) }
  // The newest pass seen for each name: closedhand.com gives the computer
  // that has a personal URL now a newer pass than any before, so a computer
  // it moved away from can't take it back with the one it still holds.
  const newest = new Map(); // hostname -> expiry of the newest pass
  const waiting = new Map(); // stream id -> { host, socket, hello, from, timer }
  const peers = peering ? createPeers(peering) : null;
  // A stream id says which machine made it, so a data connection for it that
  // reached another machine can be passed there.
  const streamId = () => (peers ? peers.tag + '.' : '') + b64u(crypto.randomBytes(18));

  // A personal URL: one name under the domain, never the relay's own.
  const personal = name => name !== controlHost && name.endsWith(suffix) && PERSONAL.test(name.slice(0, -suffix.length));

  // The relay's own name: control and data connections from computers. Its
  // TLS is ended here, on the connection the front read its name from, so
  // what that connection counts against its address goes with it: once it
  // has shown a pass, or the browser it is for, it no longer counts.
  // Observers hear of each as 'secureConnection' on control, once encrypted.
  const control = new EventEmitter();
  const controlContext = tls.createSecureContext({ key: controlKey, cert: controlCert, minVersion: 'TLSv1.3' });
  function controlConnection(raw, held) {
    const socket = new tls.TLSSocket(raw, { isServer: true, secureContext: controlContext });
    socket.once('secure', () => control.emit('secureConnection', socket));
    onControl(socket, held);
  }
  function onControl(socket, held) {
    let state = 'start', nonce = null, claims = null, key = null;
    socket.setTimeout(PING_EVERY_MS * 3, () => socket.destroy());
    socket.on('error', () => socket.destroy());
    // Says what it is for in time, or is let go.
    const deadline = setTimeout(() => { if (state === 'start' || state === 'proving') socket.destroy(); }, sayWithinMs);
    socket.on('close', () => { clearTimeout(deadline); held?.release(); });
    const known = () => { clearTimeout(deadline); held?.release(); };
    lines(socket, msg => {
      if (state === 'start' && msg.hello) {
        claims = readPass(msg.hello.pass, passPublic, now());
        if (!claims || !personal(claims.h) || msg.hello.key !== claims.k) { send(socket, { error: 'pass refused' }); socket.end(); return; }
        if (claims.e < (newest.get(claims.h) || 0)) { send(socket, { error: 'a newer pass holds this name' }); socket.end(); return; }
        try { key = rawKey(claims.k); } catch (_) { socket.destroy(); return; }
        nonce = crypto.randomBytes(32).toString('hex');
        state = 'proving';
        send(socket, { nonce });
        return;
      }
      if (state === 'proving' && typeof msg.proof === 'string') {
        let ok = false;
        try { ok = crypto.verify(null, Buffer.from('closedhand-relay:' + nonce), key, Buffer.from(msg.proof, 'base64url')); } catch (_) { /* refused below */ }
        if (!ok) { send(socket, { error: 'proof refused' }); socket.end(); return; }
        state = 'open';
        known();
        const before = computers.get(claims.h);
        if (before) before.socket.destroy();
        const entry = { socket, challenges: new Map(), since: now(), timer: null, e: claims.e };
        // A pass ends when it says: the computer renews it on this connection
        // before then (renew, below), or the relay lets it go.
        const until = expires => { clearTimeout(entry.timer); entry.timer = setTimeout(() => socket.destroy(), Math.min(Math.max(0, expires - now()), 2 ** 31 - 1)); };
        entry.until = until;
        until(claims.e);
        newest.set(claims.h, Math.max(newest.get(claims.h) || 0, claims.e));
        computers.set(claims.h, entry);
        socket.on('close', () => { clearTimeout(entry.timer); if (computers.get(claims.h) === entry) computers.delete(claims.h); });
        log('connected', claims.h);
        peers?.took(claims.h, claims.e);
        send(socket, { ok: true, host: claims.h });
        return;
      }
      if (state === 'open') {
        const entry = computers.get(claims.h);
        if (!entry || entry.socket !== socket) return;
        if (typeof msg.renew === 'string') {
          const next = readPass(msg.renew, passPublic, now());
          if (next && next.h === claims.h && next.k === claims.k) { claims = next; entry.e = next.e; entry.until(next.e); newest.set(claims.h, Math.max(newest.get(claims.h) || 0, next.e)); send(socket, { renewed: next.e }); }
          else send(socket, { error: 'renewal refused' });
          return;
        }
        if (msg.challenge && typeof msg.challenge.token === 'string' && typeof msg.challenge.answer === 'string'
          && /^[A-Za-z0-9_-]{8,128}$/.test(msg.challenge.token) && msg.challenge.answer.length <= 512) {
          if (entry.challenges.size < 20) entry.challenges.set(msg.challenge.token, msg.challenge.answer);
        } else if (typeof msg.challengeGone === 'string') entry.challenges.delete(msg.challengeGone);
        return;
      }
      if (state === 'start' && typeof msg.stream === 'string') {
        // A data connection for a browser that is waiting.
        const w = waiting.get(msg.stream);
        if (!w) {
          const there = peers && peers.maker(msg.stream);
          if (!there) { socket.destroy(); return; }
          state = 'data';
          known();
          socket.setTimeout(0);
          socket.pause();
          peers.pass(there, { stream: msg.stream }, socket);
          return 'raw';
        }
        state = 'data';
        known();
        socket.setTimeout(0);
        join(w, msg.stream, socket);
        return 'raw';
      }
      socket.destroy();
    });
  }

  // A browser that is waiting and the data connection its computer opened for it.
  function join(w, id, socket) {
    waiting.delete(id);
    clearTimeout(w.timer);
    w.held?.settle();
    socket.write(w.hello);
    w.socket.pipe(socket).pipe(w.socket);
    w.socket.resume();
    const close = () => { w.socket.destroy(); socket.destroy(); };
    w.socket.on('close', close); socket.on('close', close);
  }

  // A browser for a computer connected here: it waits for the data
  // connection the computer is asked to open.
  function admit(name, socket, hello, from, held) {
    const entry = computers.get(name);
    if (!entry) { socket.destroy(); return; }
    const mine = [...waiting.values()].filter(w => w.host === name).length;
    if (mine >= MAX_WAITING_PER_NAME) { socket.destroy(); return; }
    const id = streamId();
    const w = { host: name, socket, hello, from, held, timer: setTimeout(() => { waiting.delete(id); socket.destroy(); }, DIAL_WITHIN_MS) };
    waiting.set(id, w);
    socket.on('close', () => { if (waiting.get(id) === w) { clearTimeout(w.timer); waiting.delete(id); } });
    send(entry.socket, { open: id, from });
  }

  // Port 443: every connection, read just far enough to learn its name, and
  // counted against the address it came from (behind the host's front door,
  // the PROXY header's) until it closes.
  const front = net.createServer(socket => {
    socket.on('error', () => {});
    let buf = Buffer.alloc(0), done = false, from = String(socket.remoteAddress || '').replace(/^::ffff:/, ''), header = !proxied, held = null;
    const timer = setTimeout(() => socket.destroy(), helloWithinMs);
    const refuse = () => { done = true; clearTimeout(timer); socket.destroy(); };
    const count = () => {
      held = sources.hold(from);
      if (!held) { refuse(); return false; }
      socket.on('close', held.release);
      return true;
    };
    if (header && !count()) return;
    const onData = chunk => {
      if (done) return;
      buf = Buffer.concat([buf, chunk]);
      if (!header) {
        const h = proxyHeader(buf);
        if (h.need) return;
        if (h.error) { refuse(); return; }
        header = true;
        if (h.from) from = h.from.replace(/^::ffff:/, '');
        buf = buf.subarray(h.length);
        if (!count() || !buf.length) return;
      }
      if (buf.length > MAX_HELLO) { refuse(); return; }
      const found = serverName(buf);
      if (found.need) return;
      done = true;
      clearTimeout(timer);
      socket.removeListener('data', onData);
      socket.pause();
      if (found.error) { socket.destroy(); return; }
      if (found.name === controlHost) {
        controlConnection(replaying(socket, buf), held);
        return;
      }
      if (!personal(found.name)) { socket.destroy(); return; }
      if (computers.has(found.name)) { admit(found.name, socket, buf, from, held); return; }
      // Its computer is connected to another machine: passed there as it came.
      if (!peers) { socket.destroy(); return; }
      peers.holder(found.name).then(there => {
        if (!there || socket.destroyed) { socket.destroy(); return; }
        held?.settle();
        peers.pass(there, { browser: { name: found.name, from, hello: buf.toString('base64') } }, socket);
      }, () => socket.destroy());
    };
    socket.on('data', onData);
  });

  // Port 80: Let's Encrypt's checks, and the way to https for everything else.
  const plain = http.createServer((req, res) => {
    const host = String(req.headers.host || '').toLowerCase().replace(/:\d+$/, '');
    const m = /^\/\.well-known\/acme-challenge\/([A-Za-z0-9_-]{8,128})$/.exec(req.url || '');
    if (m) {
      const here = personal(host) && computers.get(host);
      const reply = answer => { if (!answer) res.writeHead(404).end(); else res.writeHead(200, { 'Content-Type': 'text/plain' }).end(answer); };
      if (here || !peers || !personal(host)) { reply(here && here.challenges.get(m[1])); return; }
      peers.holder(host).then(there => (there ? peers.ask(there, { challenge: { host, token: m[1] } }) : null))
        .then(r => reply(r && typeof r.answer === 'string' ? r.answer : null), () => reply(null));
      return;
    }
    if (!personal(host) && host !== domain) { res.writeHead(404).end(); return; }
    res.writeHead(301, { Location: 'https://' + host + (String(req.url || '/').startsWith('/') ? req.url : '/') }).end();
  });

  // The other machines. Each listens on the host's private network (peer,
  // below); every request carries a token from the key all machines share.
  function createPeers({ self, key, peers: list, holderTtlMs = 60000, askWithinMs = 4000, tellEveryMs = TELL_EVERY_MS }) {
    const token = crypto.createHmac('sha256', key).update('closedhand-relay-peer').digest('base64url');
    const addr = p => `${p.host},${p.port}`;
    const tag = b64u(addr(self));
    const known = new Map(); // name -> { there, until }
    const others = async () => (await list()).filter(p => addr(p) !== addr(self));
    function ask(there, msg, within = askWithinMs) {
      return new Promise((resolve) => {
        const s = net.connect({ host: there.host, port: there.port });
        const t = setTimeout(() => { s.destroy(); resolve(null); }, within);
        s.on('error', () => { clearTimeout(t); resolve(null); });
        s.on('connect', () => send(s, { auth: token, ...msg }));
        lines(s, reply => { clearTimeout(t); s.end(); resolve(reply); return 'raw'; });
      });
    }
    async function holder(name) {
      const k = known.get(name);
      if (k && k.until > now()) return k.there;
      const all = await others();
      const there = await new Promise(resolve => {
        let left = all.length;
        if (!left) resolve(null);
        for (const p of all) ask(p, { who: name }).then(r => { if (r && r.has) resolve(p); else if (!--left) resolve(null); });
      });
      if (there) known.set(name, { there, until: now() + holderTtlMs }); else known.delete(name);
      return there;
    }
    // A connection handed on: the request, then its bytes both ways.
    function pass(there, msg, socket) {
      const s = net.connect({ host: there.host, port: there.port });
      s.on('error', () => { known.forEach((k, n) => { if (k.there === there) known.delete(n); }); socket.destroy(); });
      s.on('connect', () => { send(s, { auth: token, ...msg }); socket.pipe(s).pipe(socket); socket.resume(); });
      socket.on('close', () => s.destroy()); s.on('close', () => socket.destroy());
    }
    // The machine a stream id says it was made on, other than this one.
    function maker(id) {
      const text = String(id);
      const at = text.includes('.') ? text.slice(0, text.indexOf('.')) : '';
      if (!at || at === tag) return null;
      const said = Buffer.from(at, 'base64url').toString('utf8');
      const cut = said.lastIndexOf(',');
      return cut > 0 ? { host: said.slice(0, cut), port: Number(said.slice(cut + 1)) } : null;
    }
    return {
      tag, holder, ask, maker,
      // Handed on only to a machine that is one now: a stream id comes from
      // a computer, so it never chooses where the relay connects.
      async pass(there, msg, socket) {
        const real = (await others()).find(p => addr(p) === addr(there));
        if (!real) { socket.destroy(); return; }
        pass(real, msg, socket);
      },
      // This machine took a name: the others let go of an older connection for it.
      took(name, e) { others().then(all => { for (const p of all) ask(p, { took: name, e, at: self }); }).catch(() => {}); },
      // The computers connected here, told to every other machine.
      async tell() {
        const names = [...computers.keys()], all = await others();
        for (let i = 0; i === 0 || i < names.length; i += NAMES_AT_ONCE) {
          await Promise.all(all.map(p => ask(p, { holding: names.slice(i, i + NAMES_AT_ONCE), at: self }, TELL_EVERY_MS)));
        }
      },
      tellEveryMs,
      heard(name, there) { known.set(name, { there, until: now() + holderTtlMs }); },
      forget(name) { known.delete(name); },
      token,
    };
  }

  // The private side: what the other machines ask and hand on.
  const peer = net.createServer(socket => {
    socket.on('error', () => {});
    socket.setTimeout(SAY_WITHIN_MS, () => { if (!socket.passing) socket.destroy(); });
    lines(socket, msg => {
      const ok = peers && typeof msg.auth === 'string' && msg.auth.length === peers.token.length && crypto.timingSafeEqual(Buffer.from(msg.auth), Buffer.from(peers.token));
      if (!ok) { socket.destroy(); return; }
      if (typeof msg.who === 'string') { send(socket, { has: computers.has(msg.who) }); socket.end(); return; }
      if (msg.challenge && typeof msg.challenge.host === 'string' && typeof msg.challenge.token === 'string') {
        send(socket, { answer: computers.get(msg.challenge.host)?.challenges.get(msg.challenge.token) || null }); socket.end(); return;
      }
      if (typeof msg.took === 'string' && Number.isFinite(msg.e)) {
        newest.set(msg.took, Math.max(newest.get(msg.took) || 0, msg.e));
        const here = computers.get(msg.took);
        if (here && here.e <= msg.e) { here.socket.destroy(); log('moved', msg.took); }
        if (msg.at && typeof msg.at.host === 'string') peers.heard(msg.took, { host: msg.at.host, port: Number(msg.at.port) });
        send(socket, { ok: true }); socket.end(); return;
      }
      if (Array.isArray(msg.holding) && typeof msg.at?.host === 'string') {
        for (const name of msg.holding) if (typeof name === 'string' && personal(name) && !computers.has(name)) peers.heard(name, { host: msg.at.host, port: Number(msg.at.port) });
        send(socket, { ok: true }); socket.end(); return;
      }
      if (msg.browser && typeof msg.browser.name === 'string' && typeof msg.browser.hello === 'string') {
        socket.passing = true; socket.setTimeout(0); socket.pause();
        if (!personal(msg.browser.name) || !computers.has(msg.browser.name)) { peers.forget(msg.browser.name); socket.destroy(); return 'raw'; }
        admit(msg.browser.name, socket, Buffer.from(msg.browser.hello, 'base64'), String(msg.browser.from || ''), null);
        return 'raw';
      }
      if (typeof msg.stream === 'string') {
        socket.passing = true; socket.setTimeout(0);
        const w = waiting.get(msg.stream);
        if (!w) { socket.destroy(); return 'raw'; }
        join(w, msg.stream, socket);
        return 'raw';
      }
      socket.destroy();
    });
  });

  // Ping every computer now and then, so a connection that died quietly is noticed.
  const pinger = setInterval(() => { for (const c of computers.values()) send(c.socket, { ping: now() }); }, PING_EVERY_MS);
  pinger.unref?.();
  const teller = peers ? setInterval(() => { peers.tell().catch(() => {}); }, peers.tellEveryMs) : null;
  teller?.unref?.();

  return {
    front, plain, control, peer,
    // The personal URLs whose computers are connected now.
    connected: () => [...computers.keys()],
    // What an address has waiting and in all, and how many addresses have any.
    countsFor: sources.of, sources: sources.size,
    // Names closedhand.com says belong to nobody now: their computers are let go.
    drop(names) { for (const n of names || []) { const c = computers.get(n); if (c) { c.socket.destroy(); console.log(`[relay] dropped ${n}`); } } },
    close() { clearInterval(pinger); clearInterval(teller); front.close(); plain.close(); peer.close(); for (const c of computers.values()) c.socket.destroy(); for (const w of waiting.values()) w.socket.destroy(); },
  };
}

module.exports = { createRelay, readPass, rawKey, sourceOf };
