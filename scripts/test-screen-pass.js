// The screen of Closedhand's sandbox computer (webapp/public/novnc/vnc_lite.html
// and the /vnc socket in webapp/server.js) is the sandbox computer itself:
// whoever holds it can use it. The viewer took the address to connect to from
// its link and fetched a pass with the person's sign-in, so one link handed
// the screen to any address; and the socket wanted nothing but that pass. Now
// the viewer connects only to its own address, and the socket also wants the
// signed-in session, a page of the same address, and a pass not used before.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

function viewerUrl(href) {
  const page = read("webapp/public/novnc/vnc_lite.html");
  const reader = page.match(/function readQueryVariable\(name, defaultValue\) \{[\s\S]*?\n        \}/)[0];
  const build = page.slice(page.indexOf("const password = readQueryVariable('password');"), page.indexOf("\n", page.indexOf("let url = urlBase")) + 1);
  const where = new URL(href);
  const box = { window: { location: where }, document: { location: { href } } };
  vm.runInNewContext(reader + "\n" + build + "\nthis.url = url; this.urlBase = urlBase;", box);
  return box;
}

test("the viewer connects to its own address, whatever its link names", () => {
  const evil = viewerUrl("https://me.example.com/novnc/vnc_lite.html?autoconnect=true&host=attacker.example&port=443&path=vnc%3Ftoken%3Dab12&encrypt=1");
  assert.equal(evil.url, "wss://me.example.com/vnc?token=ab12", "host and port in the link are ignored");
  assert.equal(viewerUrl("https://me.example.com/novnc/vnc_lite.html?path=..%2F..%2Fother").url, "wss://me.example.com/vnc?token=", "only a pass comes from the link");
  assert.equal(viewerUrl("https://me.example.com/novnc/vnc_lite.html?token=c0ffee").url, "wss://me.example.com/vnc?token=c0ffee");
  assert.equal(viewerUrl("https://me.example.com/novnc/vnc_lite.html?token=x%26host%3Devil").url, "wss://me.example.com/vnc?token=", "a pass is hex and nothing else");
  assert.equal(viewerUrl("http://localhost:3000/novnc/vnc_lite.html?token=ab").url, "ws://localhost:3000/vnc?token=ab");
  const page = read("webapp/public/novnc/vnc_lite.html");
  assert.doesNotMatch(page, /readQueryVariable\('(host|port)'/);
  assert.match(page, /url = urlBase \+ '\/vnc\?token=' \+ data\.token;/, "a new pass, for the same address");
  const chat = read("webapp/views/index.html");
  assert.match(chat, /return page \+ '\?autoconnect=true&scale=true&token=' \+ encodeURIComponent\(token\);/, "the web chat hands the viewer only the pass");
});

function upgradeHandler(deps) {
  const server = read("webapp/server.js");
  const src = server.slice(server.indexOf('server.on("upgrade", (req, socket, head) => {'), server.indexOf("\nfunction proxyScreen("));
  let handler;
  const box = { server: { on: (ev, fn) => { handler = fn; } }, URL, Date, Object, String, global: deps.global, ...deps };
  vm.runInNewContext(src, box);
  return handler;
}

test("the screen's socket takes the session, a page of the same address and a pass used once, within a minute", async () => {
  const global = { _vncTokens: {} };
  const proxied = [];
  let session = true, configured = true, local = false;
  const handler = upgradeHandler({
    global,
    // The real one, which leaves the screen's socket alone.
    codePhones: require("../webapp/code-phone").createCodePhones({ file: () => "/nowhere", now: () => null }),
    passwordConfigured: async () => configured,
    hasAdminSession: async () => session,
    setupAllowed: () => local,
    proxyScreen: (req, socket, head, pass) => proxied.push(pass.hostname),
  });
  const knock = async (token, { origin = "https://me.example.com", host = "me.example.com" } = {}) => {
    const socket = { said: "", gone: false, on() {}, write(s) { this.said += s; }, destroy() { this.gone = true; } };
    const before = proxied.length;
    handler({ url: "/vnc?token=" + token, headers: { origin, host } }, socket, Buffer.alloc(0));
    await new Promise((r) => setTimeout(r, 5));
    return proxied.length > before ? "open" : socket.said.startsWith("HTTP/1.1 401") && socket.gone ? "refused" : "?";
  };
  const pass = (t, ms = 60000) => { global._vncTokens[t] = { hostname: "sandbox", expires: Date.now() + ms }; };

  pass("a1");
  assert.equal(await knock("a1"), "open");
  assert.equal(await knock("a1"), "refused", "a pass works once");
  pass("b2");
  assert.equal(await knock("b2", { origin: "https://attacker.example" }), "refused", "a page of another address");
  assert.equal(await knock("b2"), "refused", "and the pass it tried is spent");
  pass("c3");
  assert.equal(await knock("c3", { origin: null }), "refused", "no page at all");
  pass("d4");
  session = false;
  assert.equal(await knock("d4"), "refused", "signed out");
  session = true;
  pass("e5", -1);
  assert.equal(await knock("e5"), "refused", "run out");
  assert.equal(await knock("constructor"), "refused", "no pass by any other name");
  assert.equal(await knock(""), "refused");
  // Before a password exists, only someone at this computer.
  configured = false;
  pass("f6");
  assert.equal(await knock("f6", { origin: "http://localhost:3000", host: "localhost:3000" }), "refused");
  local = true;
  pass("g7");
  assert.equal(await knock("g7", { origin: "http://localhost:3000", host: "localhost:3000" }), "open");
  assert.deepEqual(proxied, ["sandbox", "sandbox"]);
});

test("a pass lasts a minute, and spent ones are cleared", () => {
  const server = read("webapp/server.js");
  const route = server.slice(server.indexOf('app.get("/api/sandbox/vnc-token",'), server.indexOf('\n});', server.indexOf('app.get("/api/sandbox/vnc-token",')));
  assert.match(route, /expires: Date\.now\(\) \+ 60000 \};/);
  assert.match(route, /for \(const \[t, pass\] of Object\.entries\(global\._vncTokens\)\) if \(pass\.expires < Date\.now\(\)\) delete global\._vncTokens\[t\];/);
});

// "//" can't be read as an address, and the error stopped the dashboard.
test("a request to open a socket that can't be read is closed, and nothing stops", () => {
  const handler = upgradeHandler({ global: {}, codePhones: { upgrade: (req) => { if (req.url === "/phone") throw new Error("unreadable"); return false; } } });
  for (const url of ["//", "http://[", "/phone", "/elsewhere"]) {
    const socket = { gone: false, heard: [], on(ev) { this.heard.push(ev); }, write() {}, destroy() { this.gone = true; } };
    handler({ url, headers: {} }, socket, Buffer.alloc(0));
    assert.ok(socket.gone, url);
    assert.ok(socket.heard.includes("error"), "a connection dropped meanwhile is no error of the dashboard's");
  }
});
