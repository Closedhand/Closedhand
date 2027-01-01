// The relay as several machines, one near each part of the world: a browser
// reaches the machine nearest it, which hands it on, still encrypted, to the
// machine its computer is connected to; a data connection that reached the
// wrong machine is handed on the same way; a computer that reconnects to
// another machine is taken there and the one it left lets go; and the
// machines answer only each other. Invented names and keys only.
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), https = require('node:https'), tls = require('node:tls'), net = require('node:net');
const { execFileSync } = require('node:child_process');
const { createRelay } = require('../relay/relay');
const relayClient = require('../webapp/relay-client');

const DOMAIN = 'closedhand.test', CONTROL = 'relay.closedhand.test', NAME = 'amber-fox-42.closedhand.test';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-peers-'));
const ssl = (...args) => execFileSync('openssl', args, { stdio: 'ignore' });
const at = f => path.join(dir, f);
ssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', at('control.key'), '-out', at('control.crt'), '-days', '1', '-subj', '/CN=' + CONTROL);
ssl('req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', at('ca.key'), '-out', at('ca.crt'), '-days', '1', '-subj', '/CN=Test CA');
ssl('req', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-keyout', at('site.key'), '-out', at('site.csr'), '-subj', '/CN=' + NAME);
fs.writeFileSync(at('san.ext'), `subjectAltName=DNS:${NAME}\n`);
ssl('x509', '-req', '-in', at('site.csr'), '-CA', at('ca.crt'), '-CAkey', at('ca.key'), '-CAcreateserial', '-out', at('site.crt'), '-days', '1', '-extfile', at('san.ext'));
const read = f => fs.readFileSync(at(f));

const issuer = crypto.generateKeyPairSync('ed25519');
const computer = crypto.generateKeyPairSync('ed25519');
const rawPub = k => k.export({ format: 'der', type: 'spki' }).subarray(-32).toString('base64url');
function pass({ e = Date.now() + 3600000 } = {}) {
  const body = Buffer.from(JSON.stringify({ h: NAME, k: rawPub(computer.publicKey), e })).toString('base64url');
  return body + '.' + crypto.sign(null, Buffer.from(body), issuer.privateKey).toString('base64url');
}

const freePort = () => new Promise(r => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const listen = (server, port = 0) => new Promise(r => server.listen(port, '127.0.0.1', () => r(server.address().port)));
const once = (em, ev) => new Promise(r => em.once(ev, (...a) => r(a)));

const key = crypto.randomBytes(32);
const machines = [], all = [], roads = [];
const logs = [];
async function machine(name, { among = machines, away = 0, ...timing } = {}) {
  const peerPort = await freePort();
  // away: this many ms from the other machines.
  const road = away && net.createServer(s => { s.on('error', () => {}); setTimeout(() => { const to = net.connect({ host: '127.0.0.1', port: peerPort }); to.on('error', () => s.destroy()); s.on('close', () => to.destroy()); s.pipe(to).pipe(s); }, away); });
  if (road) roads.push(road);
  const self = { host: '127.0.0.1', port: road ? await listen(road) : peerPort };
  const relay = createRelay({
    domain: DOMAIN, controlHost: CONTROL, controlKey: read('control.key'), controlCert: read('control.crt'), passKey: issuer.publicKey,
    log: (what, host) => logs.push(`${name} ${what} ${host}`),
    peering: { self, key, peers: async () => among.map(m => m.self), ...timing },
  });
  const m = { name, relay, self, front: await listen(relay.front), plain: await listen(relay.plain) };
  await listen(relay.peer, peerPort);
  among.push(m); all.push(m);
  return m;
}

// Stands in for the host's routing: a computer's first connection reaches one
// machine and every one after it another, so its data connections land on
// the wrong machine.
function splitter(first, rest) {
  let n = 0;
  return net.createServer(s => {
    const to = net.connect({ host: '127.0.0.1', port: n++ === 0 ? first : rest });
    s.pipe(to).pipe(s);
    s.on('error', () => to.destroy()); to.on('error', () => s.destroy());
  });
}

const site = http.createServer((req, res) => {
  let body = '';
  req.on('data', d => { body += d; });
  req.on('end', () => res.end(JSON.stringify({ from: req.socket.relayFrom, secure: !!req.socket.encrypted, body })));
});
const pin = relayClient.pinOf(new crypto.X509Certificate(read('control.crt')));
const clients = [];
function startComputer(port, getPass = async () => pass()) {
  const c = relayClient.create({ relay: { address: '127.0.0.1:' + port, controlHost: CONTROL, pin }, getPass, privateKey: computer.privateKey, publicKey: computer.publicKey });
  c.on('stream', relayClient.terminate({ server: site, secureContext: () => tls.createSecureContext({ key: read('site.key'), cert: read('site.crt') }) }));
  clients.push(c);
  return c;
}
function browse(port, body = '') {
  return new Promise((resolve, reject) => {
    const req = https.request({ host: '127.0.0.1', port, servername: NAME, ca: read('ca.crt'), path: '/', method: body ? 'POST' : 'GET', agent: false }, res => {
      let text = '';
      res.on('data', d => { text += d; });
      res.on('end', () => resolve(JSON.parse(text)));
    });
    req.on('error', reject);
    req.end(body);
  });
}
const splitters = [];
after(() => { for (const c of clients) c.stop(); for (const s of [...splitters, ...roads]) s.close(); for (const m of all) m.relay.close(); fs.rmSync(dir, { recursive: true, force: true }); });

let london, singapore;
const ready = (async () => { london = await machine('london'); singapore = await machine('singapore'); })();

test("a browser reaching another machine is handed on, still encrypted, to its computer's", async () => {
  await ready;
  const c = startComputer(london.front);
  await once(c.start(), 'up');
  assert.deepEqual(london.relay.connected(), [NAME]);
  assert.deepEqual(singapore.relay.connected(), [], 'the computer is on one machine only');
  const secret = 'Ines landed at Harrow Bay ' + crypto.randomBytes(6).toString('hex');
  const got = await browse(singapore.front, secret);
  assert.equal(got.body, secret);
  assert.equal(got.secure, true, 'encrypted to the computer the whole way');
  c.stop();
  await new Promise(r => setTimeout(r, 100));
});

test("a data connection that reached the wrong machine is handed to the one its browser waits on", async () => {
  await ready;
  const split = splitter(london.front, singapore.front);
  splitters.push(split);
  const c = startComputer(await listen(split));
  await once(c.start(), 'up');
  assert.deepEqual(london.relay.connected(), [NAME], 'its own connection on one machine');
  for (const port of [london.front, singapore.front]) {
    const got = await browse(port, 'hello from ' + port);
    assert.equal(got.body, 'hello from ' + port, 'whichever machine the browser and the data connection reach');
  }
  c.stop();
  await new Promise(r => setTimeout(r, 100));
});

test("a computer that reconnects to another machine is taken there, and the one it left lets go", async () => {
  await ready;
  const first = startComputer(london.front);
  await once(first.start(), 'up');
  const moved = startComputer(singapore.front, async () => pass({ e: Date.now() + 7200000 }));
  await once(moved.start(), 'up');
  await new Promise(r => setTimeout(r, 300));
  assert.deepEqual(singapore.relay.connected(), [NAME]);
  assert.deepEqual(london.relay.connected(), [], 'let go where it was');
  assert.ok(logs.includes(`london moved ${NAME}`));
  const got = await browse(london.front, 'after the move');
  assert.equal(got.body, 'after the move', 'and browsers still reach it from anywhere');
  first.stop(); moved.stop();
  await new Promise(r => setTimeout(r, 100));
});

test("Let's Encrypt's check reaching another machine is answered from the computer's", async () => {
  await ready;
  // Newer than the pass the computer moved with above, which still holds the name.
  const c = startComputer(london.front, async () => pass({ e: Date.now() + 3 * 3600000 }));
  await once(c.start(), 'up');
  c.challenge('tok3n-peers1', 'tok3n-peers1.thumbprint');
  await new Promise(r => setTimeout(r, 100));
  const body = await new Promise(resolve => http.get({ host: '127.0.0.1', port: singapore.plain, path: '/.well-known/acme-challenge/tok3n-peers1', headers: { Host: NAME } }, res => {
    let t = ''; res.on('data', d => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, t }));
  }));
  assert.deepEqual(body, { status: 200, t: 'tok3n-peers1.thumbprint' });
  c.stop();
  await new Promise(r => setTimeout(r, 100));
});

test("machines tell each other who is connected, so a browser is never lost to a slow question", async () => {
  // Asking takes too long here, every time, as it did after a quiet spell.
  const among = [], quick = { among, away: 80, askWithinMs: 40, tellEveryMs: 60, holderTtlMs: 300 };
  const here = await machine('here', quick), there = await machine('there', quick);
  const c = startComputer(here.front, async () => pass({ e: Date.now() + 4 * 3600000 }));
  await once(c.start(), 'up');
  await new Promise(r => setTimeout(r, 700)); // longer than it is remembered
  for (const n of [1, 2]) assert.equal((await browse(there.front, `message ${n}`)).body, `message ${n}`);
  // Gone from there: nothing keeps saying it is connected, and it is not answered for.
  c.stop();
  await new Promise(r => setTimeout(r, 500));
  await assert.rejects(browse(there.front));
});

test("the machines answer only each other, and a stream id never chooses where one connects", async () => {
  await ready;
  const said = await new Promise(resolve => {
    const s = net.connect({ host: '127.0.0.1', port: london.self.port }, () => s.write(JSON.stringify({ auth: 'not-the-token', who: NAME }) + '\n'));
    let t = ''; s.on('data', d => { t += d; }); s.on('close', () => resolve(t)); s.on('error', () => resolve(t));
  });
  assert.equal(said, '', 'refused without a word');
  // A stream id naming an address that is no machine: its connection is dropped, nothing dialled.
  let hit = false;
  const outsideServer = net.createServer(s => { hit = true; s.destroy(); });
  const outside = await listen(outsideServer);
  const fake = Buffer.from(`127.0.0.1,${outside}`).toString('base64url') + '.x';
  const closed = await new Promise(resolve => {
    const s = tls.connect({ host: '127.0.0.1', port: london.front, servername: CONTROL, rejectUnauthorized: false }, () => s.write(JSON.stringify({ stream: fake }) + '\n'));
    s.on('close', () => resolve(true)); s.on('error', () => {});
  });
  assert.equal(closed, true);
  await new Promise(r => setTimeout(r, 100));
  assert.equal(hit, false, 'never connected there');
  outsideServer.close();
});
