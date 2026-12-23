// A checkout paid in crypto from the person's own wallet: the request is read
// off the page by code and passed on whole, or not at all, and the shop's page
// is watched until the payment shows. Addresses here are published examples.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const Module = require("node:module");
const { spawnSync } = require("node:child_process");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// An in-memory purchases table in place of the database.
let rows = [];
const supabase = { from: () => {
  const f = []; let op = "select", body = null;
  const q = {
    select: () => q, order: () => q, limit: () => q, in: () => q, gte: () => q, is: () => q,
    insert: (b) => { op = "insert"; body = b; return q; },
    update: (b) => { op = "update"; body = b; return q; },
    eq: (k, v) => { f.push((r) => r[k] === v); return q; },
    not: (k) => { f.push((r) => r[k] != null); return q; },
    single: async () => { const r = await q; return { ...r, data: r.data[0] || null }; },
    then: (ok, no) => Promise.resolve().then(() => {
      if (op === "insert") { const r = { id: `row-${rows.length + 1}`, created_at: new Date().toISOString(), ...body }; rows.push(r); return { data: [r], error: null }; }
      const hit = rows.filter((r) => f.every((x) => x(r)));
      if (op === "update") hit.forEach((r) => Object.assign(r, body));
      return { data: hit, error: null };
    }).then(ok, no),
  };
  return q;
} };
const kept = [];
const load = Module._load;
Module._load = function (name, parent, ...rest) {
  if (/(^|\/)db$/.test(name)) return { supabase };
  if (/(^|\/)proactive$/.test(name)) return { keepSaid: (u, t) => { kept.push(t); return Promise.resolve(); } };
  if (/(^|\/)crypto-tokens$/.test(name)) return { decryptString: (s) => s };
  if (/(^|\/)one-chat$/.test(name)) return { apart: (fn) => fn() };
  if (/(^|\/)context$/.test(name)) return { runWithInheritedContext: (fn) => fn() };
  return load.call(this, name, parent, ...rest);
};
const request = require("../lib/crypto-request");
const checkout = require("../lib/crypto-checkout");
const guard = require("../lib/spend-guard");

const BTC = "bc1qar0srrr7xfkvy5l643lydnw9re59gtzzwf5mdq", BTC2 = "1BvBMSEYstWetqTFn5Au4m4GFg7xJaNVN2";
const ETH = "0x00000000219ab540356cBB839Cbe05303d7705Fa", USDT = "0xdAC17F958D2ee523a2206206994597C13D831ec7";
const page = (over) => ({ url: "https://pay.fernlamp.example/i/abc", from: "https://fernlamp.example/checkout", title: "Invoice", given: [], qr: [], left_out: [], text: "Total £31.40\nSend 0.00042 BTC\nExpires in 14:59", ...over });

test("a wallet link, its QR code and the page's words make one request, address and amount untouched", () => {
  const now = Date.now();
  const r = request.requestFrom(page({ given: [`bitcoin:${BTC}?amount=0.00042`, BTC], qr: [`BITCOIN:${BTC.toUpperCase()}?amount=0.00042`] }), { now });
  assert.equal(r.address, BTC);
  assert.equal(r.amount, "0.00042");
  assert.equal(r.uri, `bitcoin:${BTC}?amount=0.00042`);
  assert.deepEqual([r.network, r.coin, r.shop, r.through], ["Bitcoin", "BTC", "fernlamp.example", "pay.fernlamp.example"]);
  assert.equal(r.total.text, "£31.40");
  assert.equal(Date.parse(r.expires_at), now + 899000);
});

test("an address cut short or with a letter changed is no address", () => {
  for (const bad of [BTC.slice(0, -1), BTC.replace("ar0s", "ar0t"), BTC2.slice(0, -1) + "3"]) {
    assert.equal(request.fromUri(`bitcoin:${bad}?amount=1`), null, bad);
    assert.match(request.requestFrom(page({ given: [bad] })).error, /No crypto payment request/);
  }
});

test("two addresses, or two amounts, are never chosen between", () => {
  assert.match(request.requestFrom(page({ given: [`bitcoin:${BTC}?amount=0.00042`], qr: [`bitcoin:${BTC2}?amount=0.00042`] })).error, /more than one BTC address/);
  assert.match(request.requestFrom(page({ given: [`bitcoin:${BTC}?amount=0.00042`, `bitcoin:${BTC}?amount=0.42`] })).error, /two different amounts/);
  assert.match(request.requestFrom(page({ given: [`bitcoin:${BTC}?amount=0.42`] })).error, /says 0.00042 BTC but its payment link asks for 0.42/);
  assert.match(request.requestFrom(page({ given: [BTC], text: "Send Bitcoin here" })).error, /no amount/);
});

test("a stablecoin's link gives its payee and exact amount; one without a named network is not passed on", () => {
  const uri = `ethereum:${USDT}@1/transfer?address=${ETH}&uint256=25500000`;
  const r = request.requestFrom(page({ given: [uri], text: "Send exactly 25.50 USDT" }));
  assert.deepEqual([r.coin, r.network, r.address, r.amount, r.uri], ["USDT", "Ethereum", ETH, "25.5", uri]);
  assert.equal(request.fromUri(`ethereum:0x1111111111111111111111111111111111111111@1/transfer?address=${ETH}&uint256=1`), null, "a token nobody knows");
  assert.match(request.requestFrom(page({ given: [ETH], text: "Send 25 USDT" })).error, /which network/);
  const named = request.requestFrom(page({ given: [ETH], text: "Send 25 USDT\nNetwork: Polygon" }));
  assert.deepEqual([named.coin, named.network, named.amount, named.uri], ["USDT", "Polygon", "25", null]);
  assert.equal(request.fromUri(`ethereum:${ETH}?value=12000000000000000`).amount, "0.012");
});

test("a page that takes several coins asks which, and the coin picked is the one passed on", () => {
  const both = page({ given: [`bitcoin:${BTC}?amount=0.00042`, `ethereum:${ETH}@1?value=12000000000000000`], text: "Total £31.40" });
  assert.deepEqual(request.requestFrom(both).choose, ["BTC", "ETH"]);
  assert.equal(request.requestFrom(both, { coin: "ETH" }).address, ETH);
  assert.equal(request.requestFrom(both, { coin: "btc" }).address, BTC);
});

test("a rate is no total and a fee is no amount; a time of day is no countdown", () => {
  const r = request.requestFrom(page({ given: [BTC], text: "1 BTC = £74,761.90\nNetwork fee 0.00001 BTC\nAmount due\n0.00042 BTC" }));
  assert.equal(r.amount, "0.00042");
  assert.equal(r.total, null);
  assert.equal(request.timeLeft("Order placed 14:59\nThank you"), null);
  assert.equal(request.timeLeft("This invoice will expire in\n09:30"), 570);
});

// The page is read by a script in the sandbox computer: run here on a stand-in browser.
const HELPER = `
import sys, json
LAYOUT = json.loads(sys.argv[1])
class El:
    def __init__(s, code): s.code = code
    def bounding_box(s): return {"width": 200, "height": 200}
    def is_visible(s): return True
    def screenshot(s, timeout=0): return s.code.encode()
class Frame:
    def __init__(s, f, parent): s.f, s.url, s.parent_frame = f, f["url"], parent
    def evaluate(s, js): return s.f.get("given", [])
    def query_selector_all(s, sel): return [El(c) for c in s.f.get("qr", [])]
    def inner_text(s, sel): return s.f.get("text", "")
class Page:
    def __init__(s):
        s.frames = []
        for f in LAYOUT: s.frames.append(Frame(f, s.frames[f["parent"]] if f.get("parent") is not None else None))
        s.main_frame = s.frames[0]; s.url = s.main_frame.url
    def title(s): return "Invoice"
    def evaluate(s, js): return "https://fernlamp.example/checkout"
class C:
    pages = property(lambda s: [Page()])
    def close(s): pass
    def stop(s): pass
def _get_browser(engine="visible"): return C(), C(), C()
def _page(context, url=None): return Page()
`;
function runPython(code, layout) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "crypto-read-"));
  try {
    fs.writeFileSync(path.join(dir, "browser_helper.py"), HELPER);
    fs.writeFileSync(path.join(dir, "zxingcpp.py"), "class R:\n    def __init__(s, t): s.text = t\ndef read_barcodes(im): return [R(im)]\n");
    fs.mkdirSync(path.join(dir, "PIL"));
    fs.writeFileSync(path.join(dir, "PIL", "__init__.py"), "");
    fs.writeFileSync(path.join(dir, "PIL", "Image.py"), "class I:\n    def __init__(s, b): s.t = b.read().decode()\n    def convert(s, m): return s.t\n    def __enter__(s): return s\n    def __exit__(s, *a): pass\ndef open(b): return I(b)\n");
    const out = spawnSync("python3", ["-c", code, JSON.stringify(layout)], { cwd: dir, encoding: "utf8", env: { ...process.env, PYTHONPATH: dir } });
    if (out.error) return null;
    assert.equal(out.status, 0, out.stderr);
    return JSON.parse(out.stdout);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

test("only the shop's own frames and known payment companies' are read, never an advert's", (t) => {
  const got = runPython(request.readScript("visible"), [
    { url: "https://fernlamp.example/pay", text: "Send 0.00042 BTC" },
    { url: "https://mainnet.btcpayserver.org/i/x", parent: 0, given: [`bitcoin:${BTC}?amount=0.00042`], qr: [`bitcoin:${BTC}?amount=0.00042`] },
    { url: "https://ads.example/banner", parent: 0, given: [`bitcoin:${BTC2}?amount=0.00042`], qr: [`bitcoin:${BTC2}`] },
    { url: "about:blank", parent: 2, given: [`bitcoin:${BTC2}`] },
  ]);
  if (!got) return t.skip("no python3");
  assert.deepEqual(got.left_out, ["ads.example"]);
  assert.equal(request.requestFrom(got).address, BTC);
  assert.ok(!JSON.stringify(got.given.concat(got.qr)).includes(BTC2));
});

test("the tab a request was made in is read without being touched, and one gone says so", (t) => {
  const layout = [{ url: "https://fernlamp.example/pay", text: "Payment received" }];
  const here = runPython(checkout.tabScript("https://fernlamp.example/pay#x", "visible"), layout);
  if (!here) return t.skip("no python3");
  assert.equal(here.text, "Payment received");
  assert.equal(runPython(checkout.tabScript("https://fernlamp.example/other", "visible"), layout).text, null);
  assert.match(checkout.tabScript("https://fernlamp.example/pay", "visible"), /CDP/, "counted as use of the browser, so its tab stays (sandbox-image/agent/server.js DRIVES_SCREEN)");
});

function sends() {
  const sent = [];
  return { sent, deps: {
    exec: async () => ({ stdout: JSON.stringify(page({ given: [`bitcoin:${BTC}?amount=0.00042`] })) }),
    documents: { run: async (u, job) => ({ files: [{ buffer: Buffer.from(job.make_qr), name: "qr.png", type: "image/png" }] }) },
    link: "https://mine.example/pay/row-1",
    messaging: { sendToPlatform: async (p, c, text, o) => { sent.push({ p, text, o }); }, sendDocumentToPlatform: async (p, c, buffer) => { sent.push({ p, code: buffer.toString() }); } },
  } };
}

test("the request goes to the chat it was asked in, the address alone to copy, and the LLM never sees it", async () => {
  rows = []; kept.length = 0;
  const { sent, deps } = sends();
  const told = await checkout.send({ userId: "u1", platform: "whatsapp_linked", chatId: "me", zone: "Europe/London" }, deps);
  assert.equal(told.sent_to_user, true);
  assert.ok(!JSON.stringify(told).includes(BTC), "the LLM is never given the address to copy");
  assert.equal(sent[0].code, `bitcoin:${BTC}?amount=0.00042`);
  assert.match(sent[1].text, /^\*\*Pay 0\.00042 BTC to fernlamp\.example\*\*/);
  assert.match(sent[1].text, /can't be undone/);
  const mirrored = require("../lib/page-links").absolutePageLinks("[Open in your wallet](/pay/40000000-0000-4000-8000-000000000000)", "https://mine.example");
  assert.equal(mirrored, "[Open in your wallet](https://mine.example/pay/40000000-0000-4000-8000-000000000000)", "asked in the web chat, the copy in WhatsApp opens too");
  assert.match(sent[1].text, /https:\/\/mine\.example\/pay\/row-1/);
  assert.equal(sent[2].text, BTC);
  assert.deepEqual(sent[2].o, { copy: BTC, copyLabel: "Copy address" });
  assert.equal(rows[0].status, "asked");
  assert.equal(rows[0].amount_text, "£31.40 (0.00042 BTC)");
  assert.equal(kept.length, 1);
  const again = await checkout.send({ userId: "u1", platform: "whatsapp_linked", chatId: "me" }, deps);
  assert.equal(again.already_sent, true);
  assert.equal(sent.length, 3, "the same request is sent once");
});

test("the payment is said once the page shows it, and a page that only ticks down asks nobody", async () => {
  const row = { id: "row-9", user_id: "u1", url: "https://fernlamp.example/pay", created_at: new Date().toISOString(), status: "asked",
    crypto: { amount: "0.00042", coin: "BTC", network: "Bitcoin", shop: "fernlamp.example", platform: "telegram", chatId: "me", page: checkout.plain("Send 0.00042 BTC Expires in 14:59"), expires_at: new Date(Date.now() + 600000).toISOString() } };
  rows = [row];
  let asked = 0;
  const judge = (kind) => async () => { asked++; return kind; };
  assert.equal(await checkout.look(row, { pageNow: async () => "Send 0.00042 BTC Expires in 09:12", judge: judge("paid") }), null);
  assert.equal(asked, 0, "only the clock moved");
  assert.equal(await checkout.look(row, { pageNow: async () => "Something new", judge: judge("waiting") }), null);
  assert.equal(await checkout.look(row, { pageNow: async () => "Something new", judge: judge("paid") }), null);
  assert.equal(asked, 1, "the same words are judged once");
  assert.equal(await checkout.look(row, { pageNow: async () => { throw new Error("asleep"); }, judge }), null, "a page that can't be read is no answer");
  assert.equal(await checkout.look(row, { pageNow: async () => "Payment received", judge: judge("paid") }), "paid");
  const sent = [];
  const deps = { messaging: { sendToPlatform: async (p, c, text) => { sent.push(text); } } };
  await checkout.finish(row, "paid", deps);
  await checkout.finish(row, "paid", deps);
  assert.equal(sent.length, 1);
  assert.match(sent[0], /^Your 0\.00042 BTC has reached fernlamp\.example\./);
  assert.equal(rows[0].status, "completed");
});

test("a request that ran out is over a little after its time, so a late payment can still show", async () => {
  const end = Date.now() + 1000;
  const row = { id: "r", user_id: "u1", url: "https://fernlamp.example/pay", created_at: new Date().toISOString(), crypto: { page: "x", expires_at: new Date(end).toISOString() } };
  const deps = { pageNow: async () => "Invoice expired", judge: async () => "expired" };
  assert.equal(await checkout.look(row, { ...deps, now: end + 1000 }), null);
  assert.equal(await checkout.look(row, { ...deps, now: end + 200000 }), "expired");
});

test("choosing crypto at a shop is not a payment; where a site holds coins, or a card is in, it still is", () => {
  const click = (label, url) => { guard.notePage("u9", url, "Checkout"); guard.noteOutline("u9", `[4] button "${label}"`); return guard.spendIntent("sandbox_browse", { action: "click", ref: 4, _userId: "u9" }); };
  assert.equal(click("Pay with Bitcoin", "https://fernlamp.example/checkout"), null);
  assert.equal(click("Pay with crypto", "https://fernlamp.example/checkout"), null);
  assert.ok(click("Pay with crypto", "https://www.paypal.com/checkout"));
  assert.ok(click("Pay with crypto balance", "https://fernlamp.example/checkout"));
  assert.ok(click("Buy Bitcoin now", "https://fernlamp.example/checkout"));
  assert.ok(click("Pay now", "https://fernlamp.example/checkout"));
  require("../lib/wallet").noteCardFill("u9", { id: "c1", last4: "4242" });
  assert.ok(click("Pay with Bitcoin", "https://fernlamp.example/checkout"), "a card typed in for this purchase");
  require("../lib/wallet").clearFills("u9");
});

test("an order with crypto picked goes ahead, one with a card beside it is asked about", async () => {
  rows = [];
  const assess = (ways, host = "fernlamp.example") => guard.assess({ userId: "u9", userStore: {}, toolName: "sandbox_browse", source: "chat", intent: { kind: "click" }, page: { host, title: "Checkout", total: { value: 31.4, currency: "GBP", text: "£31.40" }, amounts: [], ways } });
  assert.equal((await assess(["Bitcoin (BTC)"])).action, "allow");
  assert.equal(rows.length, 0, "nothing is spent, so nothing is written down yet");
  // With a card in the Wallet and none named on the page, the task looks for it once first.
  const asks = async (ways, host) => { const v = await assess(ways, host); return v.action === "refuse" && /does not say which card/.test(v.message) ? (await assess(ways, host)).action : v.action; };
  assert.equal(await asks(["Bitcoin", "Card ending 4242"]), "ask");
  assert.equal(await asks(["Card"]), "ask");
  assert.equal(await asks([]), "ask");
  assert.equal(await asks(["Bitcoin"], "coinbase.com"), "ask");
});

test("the wallet page opens a wallet and nothing else, and an old request can't be paid from it", () => {
  const { payHtml } = require("../webapp/pay-page");
  const row = { status: "asked", amount_text: "£31.40 (0.00042 BTC)", crypto: { amount: "0.00042", coin: "BTC", network: "Bitcoin", address: BTC, uri: `bitcoin:${BTC}?amount=0.00042`, shop: "fernlamp.example<b>" } };
  const html = payHtml(row);
  assert.match(html, new RegExp(`<a class="cta" href="bitcoin:${BTC}\\?amount=0\\.00042">Open in your wallet</a>`));
  assert.ok(!html.includes("example<b>"));
  assert.ok(!payHtml({ ...row, crypto: { ...row.crypto, uri: "javascript:alert(1)" } }).includes('class="cta"'));
  for (const old of [{ ...row, status: "failed" }, { ...row, status: "completed" }, { ...row, crypto: { ...row.crypto, expires_at: new Date(Date.now() - 120000).toISOString() } }]) assert.ok(!payHtml(old).includes(BTC));
  assert.match(read("webapp/server.js"), /app\.get\("\/pay\/:id"[\s\S]{0,400}\.eq\("user_id", getUserIdFromRequest\(req\)\)/);
});
