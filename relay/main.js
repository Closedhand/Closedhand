// Starts the relay (relay.js) from its settings, and tells closedhand.com
// each minute which personal URLs have their computer connected, for "last
// online" on the insights page and for releasing names left unused.
//
//   RELAY_DOMAIN          closedhand.ai
//   RELAY_CONTROL_HOST    relay.closedhand.ai, the relay's own name
//   RELAY_CONTROL_KEY     its private key (PEM); the certificate is pinned by computers
//   RELAY_CONTROL_CERT    its certificate (PEM)
//   RELAY_PASS_KEY        closedhand.com's public key for passes (PEM)
//   RELAY_REPORT_URL      https://closedhand.com/jobs/relay-seen
//   RELAY_REPORT_SECRET   shared with closedhand.com for that report
//   PORT_TLS, PORT_HTTP   443 and 80 unless set
//   RELAY_PROXY_PROTOCOL  1 when the host's front door adds a PROXY header on
//                         port 443 (Fly.io), so browsers' addresses are known
//   RELAY_MAX_PER_SOURCE, RELAY_MAX_WAITING_PER_SOURCE
//                         connections one internet address (IPv6 /64) may
//                         hold in all and waiting (512 and 64 unless set)
//
// On Fly.io the relay runs as a machine near each part of the world, and
// each finds the others on Fly's private network (<app>.internal) and
// listens for them there only, on RELAY_PEER_PORT (7700 unless set). They
// prove themselves to each other with a key made from the relay's own
// private key, which every machine holds; nothing else is needed.
const dns = require('dns').promises;
const crypto = require('crypto');
const { createRelay } = require('./relay');

const env = process.env;
const need = name => { const v = String(env[name] || '').trim(); if (!v) { console.error(`[relay] ${name} is not set`); process.exit(1); } return v; };
const pem = v => v.replace(/\\n/g, '\n');
const count = name => (Number.parseInt(env[name], 10) > 0 ? Number.parseInt(env[name], 10) : undefined);

// One form for an IPv6 address, so this machine knows itself in the list.
const canon = ip => new URL(`http://[${ip}]`).hostname.slice(1, -1);
const PEER_PORT = Number(env.RELAY_PEER_PORT || 7700);
let peering = null;
if (env.FLY_APP_NAME && env.FLY_PRIVATE_IP) {
  const self = { host: canon(env.FLY_PRIVATE_IP), port: PEER_PORT };
  let found = { at: 0, list: [self] };
  peering = {
    self,
    key: crypto.createHash('sha256').update('closedhand-relay-peers:' + pem(need('RELAY_CONTROL_KEY'))).digest(),
    // The machines running now, looked up again every quarter minute.
    peers: async () => {
      if (Date.now() - found.at < 15000) return found.list;
      try { found = { at: Date.now(), list: (await dns.resolve6(`${env.FLY_APP_NAME}.internal`)).map(ip => ({ host: canon(ip), port: PEER_PORT })) }; }
      catch (e) { console.error('[relay] the other machines could not be found:', e.message); }
      return found.list;
    },
  };
}

const relay = createRelay({
  domain: need('RELAY_DOMAIN'),
  controlHost: need('RELAY_CONTROL_HOST'),
  controlKey: pem(need('RELAY_CONTROL_KEY')),
  controlCert: pem(need('RELAY_CONTROL_CERT')),
  passKey: pem(need('RELAY_PASS_KEY')),
  proxied: env.RELAY_PROXY_PROTOCOL === '1',
  maxPerSource: count('RELAY_MAX_PER_SOURCE'),
  maxWaitingPerSource: count('RELAY_MAX_WAITING_PER_SOURCE'),
  log: (what, host) => console.log(`[relay] ${what} ${host}`),
  peering,
});
relay.front.listen(Number(env.PORT_TLS || 443), () => console.log('[relay] listening for https'));
relay.plain.listen(Number(env.PORT_HTTP || 80), () => console.log('[relay] listening for http'));
if (peering) relay.peer.listen(PEER_PORT, peering.self.host, () => console.log(`[relay] listening for the other machines in ${env.FLY_REGION || 'this region'}`));

if (env.RELAY_REPORT_URL && env.RELAY_REPORT_SECRET) {
  setInterval(() => {
    fetch(env.RELAY_REPORT_URL, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + env.RELAY_REPORT_SECRET, 'Content-Type': 'application/json' },
      body: JSON.stringify({ connected: relay.connected() }),
      signal: AbortSignal.timeout(15000),
    }).then(r => (r.ok ? r.json() : null)).then(answer => { if (Array.isArray(answer?.drop)) relay.drop(answer.drop); })
      .catch(e => console.error('[relay] report failed:', e.message));
  }, 60000).unref();
}

for (const sig of ['SIGTERM', 'SIGINT']) process.on(sig, () => { relay.close(); process.exit(0); });
