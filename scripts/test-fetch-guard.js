// web_fetch and api_request reach only public addresses, judged by what a
// name resolves to, not by the name. The guard read only the name, so
// x.127.0.0.1.nip.io, 169.254.169.254.nip.io, "metadata", the sandbox's own
// name and 100.100.100.200 all passed it and reached inside. Now the name
// is resolved as the request is made, every address is checked, and the
// request goes to the address checked (lib/ssrf.js publicOnlyLookup).
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
const { isBlockedUrl, publicOnlyLookupWith, fetchPublic } = require("../lib/ssrf");
const { httpGet, makeRawRequest } = require("../lib/http");

test("an address written as numbers is judged by what it is", () => {
  for (const url of ["http://100.100.100.200/latest/meta-data/", "http://[::ffff:a9fe:a9fe]/", "http://198.18.0.1/", "http://[fd00::1]/", "http://0x7f000001/", "http://2130706433/", "http://[::]/"])
    assert.equal(isBlockedUrl(url), true, url);
  for (const url of ["https://8.8.8.8/", "https://[2606:4700:4700::1111]/", "https://example.org/"]) assert.equal(isBlockedUrl(url), false, url);
});

test("the lookup a request makes refuses a name that resolves inside, and hands over the address it checked", async () => {
  const answers = { "x.127.0.0.1.nip.io": "127.0.0.1", "169.254.169.254.nip.io": "169.254.169.254", metadata: "169.254.169.254", sandbox: "172.18.0.5", "cgnat.fixture.test": "100.100.100.200", "public.fixture.test": "93.184.216.34" };
  let asked = 0;
  const lookup = publicOnlyLookupWith(async (host) => { asked++; return answers[host] ? [{ address: answers[host], family: 4 }] : []; });
  const look = (host, options = {}) => new Promise((resolve) => lookup(host, options, (err, address, family) => resolve({ err, address, family })));
  for (const host of ["x.127.0.0.1.nip.io", "169.254.169.254.nip.io", "metadata", "sandbox", "cgnat.fixture.test", "nowhere.fixture.test"]) {
    assert.match(String((await look(host)).err), /isn't a public one/, host);
  }
  assert.deepEqual(await look("public.fixture.test"), { err: null, address: "93.184.216.34", family: 4 });
  const all = await new Promise((resolve) => lookup("public.fixture.test", { all: true }, (err, list) => resolve(list)));
  assert.deepEqual(all, [{ address: "93.184.216.34", family: 4 }]);
  const mixed = publicOnlyLookupWith(async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.7", family: 4 }]);
  assert.match(String(await new Promise((resolve) => mixed("split.fixture.test", {}, resolve))), /isn't a public one/, "one private answer among public ones");
  assert.ok(asked >= 7);
});

test("a request whose name resolves inside never reaches it", async () => {
  let reached = 0;
  const server = http.createServer((req, res) => { reached++; res.end("inside"); });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const lookup = publicOnlyLookupWith(async () => [{ address: "127.0.0.1", family: 4 }]);
  try {
    await assert.rejects(httpGet(`http://x.127.0.0.1.nip.io:${port}/`, {}, 5, { lookup }), /isn't a public one/);
    await assert.rejects(makeRawRequest("POST", `http://metadata:${port}/token`, { a: 1 }, {}, 5000, { lookup }), /isn't a public one/);
    assert.equal(reached, 0);
    // Without the lookup the same name goes straight in: that is what it stops.
    const plain = await httpGet(`http://127.0.0.1:${port}/`);
    assert.equal(plain.body, "inside");
  } finally { server.close(); }
});

test("a link fetched for a file or a picture is checked the same way before it is fetched", async () => {
  let fetched = 0;
  const get = async () => { fetched++; return { status: 200, ok: true, headers: { get: () => null } }; };
  await assert.rejects(fetchPublic("https://x.127.0.0.1.nip.io/p.png", { fetch: get, resolve: async () => [{ address: "127.0.0.1", family: 4 }] }), /isn't a public one/);
  assert.equal(fetched, 0);
  assert.equal((await fetchPublic("https://cdn.fixture.test/p.png", { fetch: get, resolve: async () => [{ address: "93.184.216.34", family: 4 }] })).status, 200);
});

test("web_fetch and api_request make their requests through that lookup, redirects included", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /const \{ isBlockedUrl, publicOnlyLookup \} = require\("\.\.\/ssrf"\);/);
  const fetchCase = handlers.slice(handlers.indexOf('case "web_fetch": {'), handlers.indexOf('case "weather_lookup": {'));
  // Pages first, but never only pages: an API's JSON answers too, where a request for pages alone got HTTP 415.
  assert.match(fetchCase, /"Accept": "text\/html,application\/xhtml\+xml,text\/plain;q=0\.9,application\/json;q=0\.9,\*\/\*;q=0\.8",\n\s*\}, 5, \{ lookup: publicOnlyLookup \}\);/);
  const apiCase = handlers.slice(handlers.indexOf('case "api_request": {'), handlers.indexOf('case "api_endpoints": {'));
  const calls = apiCase.split("makeRawRequest(").slice(1).map((c) => c.slice(0, c.indexOf(");")));
  assert.ok(calls.length >= 2);
  for (const c of calls) assert.match(c, /\{ lookup: publicOnlyLookup[ ,}]/, "every raw request in api_request");
  assert.match(read("lib/http.js"), /return httpGet\(redirect, headers, maxRedirects - 1, \{ \.\.\.opts, _cookies: cookies \}\)/, "each hop of a redirect too");
});
