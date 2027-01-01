// The sandbox computer in Docker reaches the internet and Closedhand's own
// gateway, never the local network, the database or a cloud's metadata
// service (sandbox-image/egress.sh, as the Mac's VM does in its init.sh), and
// its screen and token stay with it. These run the real egress script against
// stand-in iptables, ip and getent, and read the rest.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");

const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

function tool(dir, name, body) {
  fs.writeFileSync(path.join(dir, name), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
}

// One start: returns each iptables call and what the script said.
function egress({ gateway = "http://bot:3000", allowed = true, failOn = "", route = "172.20.0.2 dev eth0 src 172.20.0.3 uid 0", resolved = "172.20.0.2" } = {}) {
  const t = fs.mkdtempSync(path.join(os.tmpdir(), "ch-egress-"));
  const bin = path.join(t, "bin");
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(t, "resolv.conf"), "search example.invalid\nnameserver 127.0.0.11\noptions ndots:0\n");
  tool(bin, "iptables", `echo "$*" >> "${t}/calls"
case "$*" in
  "-w -L OUTPUT -n") ${allowed ? "exit 0" : "exit 4"} ;;
  "-w -N CLOSEDHAND_EGRESS") exit 0 ;;
  ${failOn ? `*"${failOn}"*) exit 1 ;;` : ""}
  "-w -C OUTPUT -j CLOSEDHAND_EGRESS") exit 1 ;;
esac
exit 0`);
  tool(bin, "iptables-legacy", "exit 4");
  tool(bin, "ip6tables", "exit 4");
  tool(bin, "ip6tables-legacy", "exit 4");
  tool(bin, "getent", `case "$2" in bot) printf '%s STREAM bot\\n%s DGRAM\\n' ${resolved} ${resolved} ;; *) printf '%s STREAM\\n' "$2" ;; esac`);
  tool(bin, "ip", `case "$*" in
  "-o -4 route get "*) echo "${route}" ;;
  "-o -4 addr show dev eth0 scope global") echo "2: eth0    inet 172.20.0.3/16 brd 172.20.255.255 scope global eth0" ;;
  *) exit 1 ;;
esac`);
  const run = spawnSync("bash", [path.join(root, "sandbox-image/egress.sh")], {
    env: { PATH: `${bin}:/usr/bin:/bin`, GATEWAY_URL: gateway, RESOLV_CONF: path.join(t, "resolv.conf") }, encoding: "utf8",
  });
  assert.equal(run.status, 0, "never stops the sandbox computer starting");
  const calls = fs.existsSync(path.join(t, "calls")) ? fs.readFileSync(path.join(t, "calls"), "utf8").trim().split("\n") : [];
  fs.rmSync(t, { recursive: true, force: true });
  return { calls: calls.filter((c) => c !== "-w -L OUTPUT -n"), said: run.stderr };
}

test("the internet and the gateway's own network, and nothing else private", () => {
  const { calls } = egress();
  assert.deepEqual(calls, [
    "-w -N CLOSEDHAND_EGRESS",
    "-w -A CLOSEDHAND_EGRESS -o lo -j RETURN",
    "-w -A CLOSEDHAND_EGRESS -m conntrack --ctstate ESTABLISHED,RELATED -j RETURN",
    "-w -A CLOSEDHAND_EGRESS -d 127.0.0.11 -p udp --dport 53 -j RETURN",
    "-w -A CLOSEDHAND_EGRESS -d 127.0.0.11 -p tcp --dport 53 -j RETURN",
    "-w -A CLOSEDHAND_EGRESS -d 172.20.0.0/16 -p tcp --dport 3000 -j RETURN",
    ...["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.168.0.0/16", "198.18.0.0/15", "224.0.0.0/4", "240.0.0.0/4"]
      .map((r) => `-w -A CLOSEDHAND_EGRESS -d ${r} -j REJECT`),
    "-w -C OUTPUT -j CLOSEDHAND_EGRESS",
    "-w -I OUTPUT 1 -j CLOSEDHAND_EGRESS",
  ], "replies, the name server and the gateway pass; the local network, the database and 169.254.169.254 are refused; put in the way out last");
  for (const range of read("desktop/workspace/guest/init.sh").match(/for range in ([^;]+); do/)[1].trim().split(/\s+/)) {
    assert.ok(calls.includes(`-w -A CLOSEDHAND_EGRESS -d ${range} -j REJECT`), range + ", refused on the Mac too");
  }
});

test("a gateway further away is allowed by its own address, on its own port", () => {
  const { calls } = egress({ gateway: "10.0.0.5:3100", route: "10.0.0.5 via 172.20.0.1 dev eth0 src 172.20.0.3", resolved: "10.0.0.5" });
  assert.ok(calls.includes("-w -A CLOSEDHAND_EGRESS -d 10.0.0.5/32 -p tcp --dport 3100 -j RETURN"), calls.join("\n"));
});

test("without NET_ADMIN, or when a rule fails, it starts as before and says so, with nothing half set", () => {
  const none = egress({ allowed: false });
  assert.deepEqual(none.calls, []);
  assert.match(none.said, /no permission to set rules \(NET_ADMIN\)/);
  const broken = egress({ failOn: "-d 169.254.0.0/16" });
  assert.ok(!broken.calls.includes("-w -I OUTPUT 1 -j CLOSEDHAND_EGRESS"), "never put in the way out");
  assert.deepEqual(broken.calls.slice(-3), ["-w -D OUTPUT -j CLOSEDHAND_EGRESS", "-w -F CLOSEDHAND_EGRESS", "-w -X CLOSEDHAND_EGRESS"]);
  assert.match(broken.said, /could not set the rules/);
});

test("set as root before anything starts, then NET_ADMIN given up; the Mac's VM keeps its own", () => {
  const entry = read("sandbox-image/entrypoint.sh");
  const first = entry.indexOf("/usr/local/sbin/closedhand-egress");
  assert.ok(first > 0 && first < entry.indexOf("chown sandbox:sandbox /workspace"), "before anything else");
  assert.match(entry, /if \[ "\$\{SANDBOX_MODE:-\}" != "vm" \] && \[ -z "\$\{CLOSEDHAND_EGRESS_SET:-\}" \] && \[ "\$\(id -u\)" = 0 \]; then/);
  assert.match(entry, /exec setpriv --bounding-set -net_admin --inh-caps -net_admin -- "\$0" "\$@"/);
  const docker = read("sandbox-image/Dockerfile");
  assert.match(docker, /COPY egress\.sh \/usr\/local\/sbin\/closedhand-egress/);
  assert.match(docker, /curl ca-certificates gosu tini iptables iproute2/);
  const compose = read("docker-compose.yml");
  const service = (name) => compose.slice(compose.indexOf(`\n  ${name}:\n`), compose.indexOf("\n\n", compose.indexOf(`\n  ${name}:\n`)));
  assert.match(service("sandbox"), /networks: \[gateway, screen\]\n\s+cap_add: \[NET_ADMIN\]/);
  assert.match(service("db"), /networks: \[data\]/, "the database is on a network the sandbox computer isn't");
  assert.match(service("bot"), /networks: \[data, gateway\]/);
  assert.match(service("webapp"), /networks: \[data, screen\]/);
  assert.doesNotMatch(service("sandbox"), /\bdata\b/);
});

test("the screen is served on that machine only, and reached through the agent with the token", () => {
  const entry = read("sandbox-image/entrypoint.sh");
  assert.match(entry, /WS_LISTEN="127\.0\.0\.1:6080"/);
  assert.doesNotMatch(entry, /0\.0\.0\.0:6080|\[::\]:6080/);
  assert.match(entry, /-rfbport 5900 -localhost/);
  const agent = read("sandbox-image/agent/server.js");
  const source = agent.slice(agent.indexOf("async function desktopUpgrade"), agent.indexOf("// --- Start ---"));
  const connects = [];
  const net = { connect(port, host) { const s = new (require("node:events").EventEmitter)(); s.written = ""; s.write = (d) => { s.written += d; }; s.destroy = () => {}; s.pipe = (x) => x; connects.push({ port, host, s }); return s; } };
  const context = { screenRest: null, SANDBOX_TOKEN: "tok-123", sameSecret: (a, b) => a === b, process: { env: {} }, require: (n) => (n === "net" ? net : require(n)) };
  vm.runInNewContext(source + "; this.desktopUpgrade = desktopUpgrade;", context);
  const call = (url, headers) => {
    const socket = new (require("node:events").EventEmitter)();
    socket.pipe = (x) => x; socket.destroy = () => {}; socket.end = (text) => { socket.ended = text; };
    context.desktopUpgrade({ url, headers }, socket, Buffer.alloc(0));
    return socket;
  };
  assert.match(call("/desktop/vnc", {}).ended, /^HTTP\/1\.1 401/, "no token, no screen");
  assert.match(call("/desktop/vnc", { "x-sandbox-token": "wrong" }).ended, /^HTTP\/1\.1 401/);
  assert.match(call("/elsewhere", { "x-sandbox-token": "tok-123" }).ended, /^HTTP\/1\.1 401/);
  const ok = call("/desktop/vnc", { "x-sandbox-token": "tok-123", "sec-websocket-key": "abc==", "sec-websocket-version": "13", cookie: "session=1", authorization: "x" });
  assert.equal(ok.ended, undefined);
  assert.deepEqual([connects[0].port, connects[0].host], [6080, "127.0.0.1"]);
  connects[0].s.emit("connect");
  assert.equal(connects[0].s.written, "GET / HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nsec-websocket-key: abc==\r\nsec-websocket-version: 13\r\n\r\n", "only the handshake, never the token or a cookie");
  const web = read("webapp/server.js");
  assert.match(web, /new WS\(`ws:\/\/\$\{hostname\}:\$\{port \|\| 8080\}\/desktop\/vnc`, \{\n\s+perMessageDeflate: false, headers: \{ "X-Sandbox-Token": sandboxToken \},/, "the webapp asks with the token, in Docker as on the Mac");
});

test("the token is the agent's: the display, the window manager, Chrome and websockify start without it", () => {
  const entry = read("sandbox-image/entrypoint.sh");
  const unset = entry.indexOf("unset SANDBOX_TOKEN");
  assert.ok(unset > 0 && unset < entry.indexOf("display_supervisor &") && unset < entry.indexOf("browser_supervisor \"$START_URL\" &"), "before anything is started");
  assert.match(entry, /AGENT_TOKEN="\$\{SANDBOX_TOKEN:-\}"\nunset SANDBOX_TOKEN/);
  assert.match(entry, /SANDBOX_TOKEN="\$AGENT_TOKEN" exec tini -s -- gosu sandbox env DISPLAY=:99 "\$@"/, "in the agent's environment, never on a command line");
});
