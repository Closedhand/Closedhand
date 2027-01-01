// code-phone.js: Closedhand Code on the person's phone. OpenCode's phone app
// scans a code shown in Settings on the Mac and from then on reaches
// Closedhand Code through the personal URL, encrypted from the phone to this
// Mac (phone-access.js).
//
// OpenCode itself stays on 127.0.0.1 with a new password at every start, so
// Closedhand does the pairing in its place, in the same words: a link that
// works once, then a token the phone gives as its password. A phone stays
// connected when OpenCode or Closedhand restarts, wakes OpenCode when it is
// asleep, and is let go of here. Only a token's hash is kept.
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const net = require("net");

const CODE_MS = 5 * 60 * 1000, SEEN_MS = 10 * 60 * 1000;
const TOKEN_S = 400 * 24 * 3600;
// As OpenCode makes them: when it runs out, then the secret.
const TOKEN = /^(\d{10})\.[\w-]{43}$/;
const HOPS = new Set(["connection", "keep-alive", "proxy-authenticate", "proxy-authorization", "proxy-connection", "te", "trailer", "transfer-encoding", "upgrade"]);
// Closedhand's own sign-in and who is asking are no business of OpenCode's.
const OURS = new Set(["authorization", "cookie", "host", "origin", "referer", "forwarded", "x-forwarded-for", "x-forwarded-host", "x-forwarded-proto"]);
const TERMINAL = /^\/api\/(experimental\/persistent-)?pty\/[\w-]+\/connect$/;
const DEVICE = /^\/api\/experimental\/push\/device\/([\w.:-]{1,200})$/;

const hashOf = (text) => crypto.createHash("sha256").update(text).digest("hex");
const pathOf = (req) => String(req.url || "/").split("?")[0];
const basic = (password) => "Basic " + Buffer.from("opencode:" + password).toString("base64");
// The token a request gives, if it is of a phone's kind at all. Nothing else
// is looked at here: the dashboard password goes on to the sign-in gate.
function tokenOf(req) {
  const [scheme, encoded] = String(req.headers.authorization || "").split(" ");
  if (!/^basic$/i.test(scheme) || !encoded) return null;
  const [, user, given] = Buffer.from(encoded, "base64").toString().match(/^([^:]*):([\s\S]*)$/) || [];
  return user === "opencode" && TOKEN.test(given) ? given : null;
}
function kindOf(agent) {
  const a = String(agent || "");
  return /iPad/i.test(a) ? "iPad" : /android|okhttp/i.test(a) ? "Android phone" : /iPhone|iOS|CFNetwork|Darwin/i.test(a) ? "iPhone" : "Phone";
}

// file(): where the phones are kept, in Closedhand Code's own folder, so they
// go when it is removed. reach(): OpenCode's port and password, started if it
// was asleep. now(): the same while it runs, or null.
function createCodePhones({ file, reach, now, page, clock = Date.now }) {
  let code = null;
  let askedLast = 0;
  const lines = new Map(); // a phone's open connections, cut when it is removed

  function kept() {
    try { const k = JSON.parse(fs.readFileSync(file(), "utf8")); return { phones: k.phones || [], gone: k.gone || [] }; }
    catch (_) { return { phones: [], gone: [] }; }
  }
  function keep(k) {
    const next = file() + ".new";
    fs.writeFileSync(next, JSON.stringify(k), { mode: 0o600 });
    fs.renameSync(next, file());
  }
  const live = (p) => p.until > clock();
  function phoneFor(token) {
    const hash = hashOf(token);
    return kept().phones.find((p) => p.hash === hash && live(p)) || null;
  }
  function change(id, how) {
    const k = kept(), p = k.phones.find((one) => one.id === id);
    if (p) { how(p); keep(k); }
  }
  function follow(id, line) {
    if (!lines.has(id)) lines.set(id, new Set());
    lines.get(id).add(line);
    line.once("close", () => lines.get(id)?.delete(line));
  }
  function cut(id) {
    for (const line of lines.get(id) || []) line.destroy();
    lines.delete(id);
  }

  // ---- Pairing ---------------------------------------------------------------
  // A new code ends the one before.
  function pair(origin) {
    code = { hash: null, until: clock() + CODE_MS };
    const secret = crypto.randomBytes(16).toString("base64url");
    code.hash = hashOf(secret);
    return { link: `${String(origin).replace(/\/+$/, "")}/auth/connect/${secret}`, until: code.until };
  }
  function connect(req, res) {
    res.set("Cache-Control", "no-store");
    // The phone's camera opens the link in a browser. The code is left unused
    // for the app, and the page says where to take it.
    if (/text\/html/.test(String(req.headers.accept || ""))) return page(res);
    if (!code || code.until <= clock() || hashOf(String(req.params.code)) !== code.hash) {
      return res.status(401).json({ _tag: "UnauthorizedError", message: "Pairing link expired or already used" });
    }
    code = null;
    const at = clock(), ends = Math.floor(at / 1000) + TOKEN_S, token = `${ends}.${crypto.randomBytes(32).toString("base64url")}`;
    const k = kept();
    k.phones = [{ id: crypto.randomBytes(8).toString("hex"), name: kindOf(req.headers["user-agent"]), hash: hashOf(token), at, seen: at, until: ends * 1000, devices: [] }, ...k.phones.filter(live)];
    keep(k);
    res.json({ token });
  }

  // OpenCode sends notifications to a phone it was given; one that was removed
  // is taken off there too, now or the next time OpenCode runs.
  async function letGo() {
    const s = now();
    if (!s) return;
    for (const device of kept().gone) {
      try {
        const res = await fetch(`http://127.0.0.1:${s.port}/api/experimental/push/device/${encodeURIComponent(device)}`, { method: "DELETE", headers: { authorization: basic(s.password) }, signal: AbortSignal.timeout(10000) });
        if (!res.ok && res.status !== 404) continue;
        const k = kept();
        k.gone = k.gone.filter((d) => d !== device);
        keep(k);
      } catch (e) { console.warn("[closedhand code] a removed phone's notifications are still on:", String(e.message).slice(0, 120)); }
    }
  }
  async function remove(id) {
    const k = kept(), p = k.phones.find((one) => one.id === id);
    if (!p) return;
    k.phones = k.phones.filter((one) => one !== p);
    const others = new Set(k.phones.flatMap((one) => one.devices));
    k.gone = [...new Set([...k.gone, ...p.devices.filter((d) => !others.has(d))])];
    keep(k);
    cut(id);
    await letGo();
  }

  // ---- What a connected phone asks -------------------------------------------
  function headersFor(req, s) {
    const out = {}, named = new Set(String(req.headers.connection || "").toLowerCase().split(",").map((h) => h.trim()));
    for (const [k, v] of Object.entries(req.headers)) if (!HOPS.has(k) && !OURS.has(k) && !named.has(k)) out[k] = v;
    return { ...out, host: `127.0.0.1:${s.port}` };
  }
  function noted(phone, req) {
    askedLast = clock();
    if (clock() - phone.seen > SEEN_MS) change(phone.id, (p) => { p.seen = clock(); });
    const device = req.method === "PUT" && pathOf(req).match(DEVICE)?.[1];
    if (device && !phone.devices.includes(device)) change(phone.id, (p) => { p.devices.push(device); });
  }
  // Another phone is connected from Settings on the Mac, never from a phone.
  function refused(req) {
    try { return !req.url.startsWith("/") || /^\/+api\/+pair\/*$/i.test(decodeURIComponent(new URL("http://x" + req.url).pathname)); }
    catch (_) { return true; }
  }

  // Before everything else on the web server: a phone's requests have the same
  // addresses as the dashboard's own, and only its token tells them apart.
  async function pass(req, res, next) {
    const token = tokenOf(req);
    if (!token) return next();
    const say = (status, message) => { if (!res.headersSent) res.status(status).set("Cache-Control", "no-store").json({ _tag: status === 401 ? "UnauthorizedError" : "ServiceUnavailableError", message }); else res.destroy(); };
    const phone = phoneFor(token);
    // Answered here: at the sign-in gate, a removed phone still trying would
    // count as someone guessing the dashboard password.
    if (!phone) return say(401, "This phone isn’t connected any more. Connect it again from Closedhand’s Settings on your Mac.");
    if (refused(req)) return say(403, "Connect another phone from Closedhand’s Settings on your Mac.");
    let s;
    try { noted(phone, req); s = await reach(); }
    catch (e) {
      if (!e.said) console.error("[closedhand code] for a phone:", String(e.message).slice(0, 300));
      return say(e.said ? e.status : 503, e.said ? e.message : "Closedhand Code didn’t open. Try again.");
    }
    if (res.destroyed || !phoneFor(token)) return res.destroy();
    follow(phone.id, res);
    const up = http.request({ host: "127.0.0.1", port: s.port, method: req.method, path: req.url, headers: { ...headersFor(req, s), authorization: basic(s.password) } }, (from) => {
      const headers = Object.fromEntries(Object.entries(from.headers).filter(([k]) => !HOPS.has(k)));
      res.writeHead(from.statusCode, headers);
      res.flushHeaders();
      from.on("error", () => res.destroy());
      from.pipe(res);
    });
    up.on("error", () => say(502, "Closedhand Code didn’t answer. Try again."));
    res.once("close", () => up.destroy());
    req.pipe(up);
  }

  // A live terminal. The app may open it with a ticket OpenCode gave it
  // instead of its token; OpenCode checks that itself and is given nothing
  // more. True when it was one for here.
  function upgrade(req, socket, head) {
    const token = tokenOf(req), phone = token && phoneFor(token);
    const ticket = !token && TERMINAL.test(pathOf(req)) && new URL(req.url, "http://x").searchParams.get("ticket");
    if (!token && !ticket) return false;
    const no = (line) => { socket.write(`HTTP/1.1 ${line}\r\nConnection: close\r\n\r\n`); socket.destroy(); };
    if (token && !phone) return no("401 Unauthorized"), true;
    socket.on("error", () => {});
    (async () => {
      const s = phone ? await reach() : now();
      if (!s) return no("401 Unauthorized");
      if (phone) follow(phone.id, socket);
      const up = net.connect(s.port, "127.0.0.1");
      const both = () => { up.destroy(); socket.destroy(); };
      up.on("error", both).on("close", both);
      socket.on("close", both);
      const headers = { ...headersFor(req, s), connection: "Upgrade", upgrade: "websocket", ...(phone && { authorization: basic(s.password) }) };
      up.write(`GET ${req.url} HTTP/1.1\r\n` + Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join("\r\n") + "\r\n\r\n");
      if (head?.length) up.write(head);
      up.pipe(socket).pipe(up);
    })().catch(() => no("503 Service Unavailable"));
    return true;
  }

  return {
    pair, connect, pass, upgrade, remove, letGo,
    // Closedhand Code is removed, phones and all.
    cutAll() { code = null; for (const id of [...lines.keys()]) cut(id); },
    lastAt: () => askedLast,
    // Whether OpenCode's app tells a phone of theirs about its jobs itself.
    async covered() {
      const s = now();
      if (!s || !kept().phones.some((p) => live(p) && p.devices.length)) return false;
      const res = await fetch(`http://127.0.0.1:${s.port}/api/experimental/push`, { headers: { authorization: basic(s.password) }, signal: AbortSignal.timeout(10000) });
      const told = res.ok ? await res.json() : {}, push = told.data || told;
      return !push.settings?.paused && (push.devices || []).some((d) => !d.paused && (d.settings?.default || "all") !== "none");
    },
    list: () => kept().phones.filter(live).map(({ id, name, at, seen }) => ({ id, name, at, seen })),
  };
}

module.exports = { createCodePhones, tokenOf, kindOf };
