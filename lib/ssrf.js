// lib/ssrf.js — Shared SSRF protection utility

const dns = require("node:dns").promises;
const net = require("node:net");

// Whether an address is on the public internet: not private, loopback,
// link-local (the cloud metadata address), shared (100.64/10), reserved,
// documentation, multicast, or an IPv6 form of any of them. Also the
// Workspace gateway's boundary (lib/workspace-network.js).
function publicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) {
    const [a, b, c] = address.split('.').map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) ||
      (a === 192 && b === 0 && [0, 2].includes(c)) ||
      (a === 198 && [18, 19].includes(b)) || (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113));
  }
  if (family === 6) {
    const [a, b] = address.toLowerCase().split(':').map(part => parseInt(part || '0', 16));
    return a >= 0x2000 && a <= 0x3fff && a !== 0x2002 && !(a === 0x2001 && [0, 2, 0x10, 0x20, 0xdb8].includes(b));
  }
  return false;
}
// Every address a name resolves to, refused unless all are public.
async function publicLookup(host, lookup = dns.lookup.bind(dns)) {
  const values = net.isIP(host) ? [{ address: host, family: net.isIP(host) }] : await lookup(host, { all: true, verbatim: true });
  if (!values.length || values.some(item => !publicAddress(item.address))) throw new Error('The Workspace gateway cannot reach private addresses.');
  return values;
}

/**
 * Returns true if the given URL points to a private, internal, or otherwise
 * blocked address.  Used by web_fetch, api_request, and the HTTP redirect
 * follower to prevent Server-Side Request Forgery.
 */
function isBlockedUrl(urlStr) {
  try {
    const parsed = new URL(urlStr);
    const hostname = parsed.hostname.toLowerCase();

    // Block private/internal IPs and metadata endpoints
    const blocked = [
      /^localhost$/i,
      /^127\./,
      /^10\./,
      /^172\.(1[6-9]|2\d|3[01])\./,
      /^192\.168\./,
      /^169\.254\./,
      /^0\./,
      /^\[::1?\]$/,
      /^\[fc/i,
      /^\[fd/i,
      /^\[fe80/i,
      /^\[::ffff:/i,
      /\.local$/i,
      /\.internal$/i,
      /\.localhost$/i,
      /metadata\.google/i,
      /\.compute\.internal$/i,
    ];

    if (blocked.some(r => r.test(hostname))) return true;
    // An address written as numbers is judged by what it is: any that is not
    // public (100.100.100.200, a mapped or reserved IPv6) is refused, as the
    // names above are. A name is judged by what it resolves to, when the
    // request is made (publicOnlyLookup).
    const literal = hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(literal) && !publicAddress(literal)) return true;
    if (parsed.port && !["80", "443", "8080", "8443"].includes(parsed.port)) return true;
    if (!["http:", "https:"].includes(parsed.protocol)) return true;

    return false;
  } catch {
    return true; // Block unparseable URLs
  }
}

// A name is only as public as what it resolves to: x.127.0.0.1.nip.io,
// 169.254.169.254.nip.io, "metadata" or the sandbox's own name pass every
// check on the name and reach inside. This is the lookup a request makes
// (http.request's lookup option): it resolves the name, refuses unless every
// address is public, and hands the request the address it checked, so the
// answer cannot change between the check and the connection. resolve is the
// resolver (dns.lookup unless given).
function publicOnlyLookupWith(resolve) {
  return function publicOnlyLookup(hostname, options, callback) {
    if (typeof options === "function") { callback = options; options = {}; }
    publicLookup(String(hostname).replace(/^\[|\]$/g, ""), resolve).then((addresses) => {
      const fit = addresses.filter((a) => !options.family || a.family === options.family);
      if (!fit.length) return callback(new Error("that address isn't a public one"));
      if (options.all) return callback(null, fit);
      callback(null, fit[0].address, fit[0].family);
    }, () => callback(new Error("that address isn't a public one")));
  };
}
const publicOnlyLookup = publicOnlyLookupWith();

// A request to a public address only, with every address it is sent on to
// checked as well: redirects are followed by hand, at most three. Returns the
// last response; throws when an address is private or the chain is too long.
// With the real fetch, which makes its own lookup and so cannot be pinned,
// each name is resolved and every address checked before the request.
async function fetchPublic(url, { fetch: get = fetch, timeoutMs = 60000, hops = 3, resolve, checkNames = get === globalThis.fetch } = {}) {
  let at = String(url || "");
  for (let hop = 0; ; hop++) {
    if (isBlockedUrl(at)) throw new Error("that address isn't a public one");
    if (resolve || checkNames) {
      try { await publicLookup(new URL(at).hostname.replace(/^\[|\]$/g, ""), resolve); }
      catch { throw new Error("that address isn't a public one"); }
    }
    const res = await get(at, { redirect: "manual", signal: AbortSignal.timeout(timeoutMs) });
    const next = res.status >= 300 && res.status < 400 && res.headers?.get?.("location");
    if (!next) return res;
    if (hop >= hops) throw new Error("it was sent on too many times");
    at = new URL(next, at).href;
  }
}

module.exports = { isBlockedUrl, fetchPublic, publicOnlyLookup, publicOnlyLookupWith, publicAddress, publicLookup };
