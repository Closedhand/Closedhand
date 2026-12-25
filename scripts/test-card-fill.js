// A Wallet card is typed only after the person says yes, naming the site, and
// only into the page's own frames or a payment company's: fill_card typed the
// whole card into the main page and then every frame, an advert's included,
// and the page outline then read the number and code back to the LLM.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

// The fill script runs against a stand-in browser: frames are pages of
// fields, and every value typed is written to stderr as "TYPED host selector".
const FAKE_HELPER = `
import sys, json
from urllib.parse import urlsplit
LAYOUT = json.loads(sys.argv[1]) if len(sys.argv) > 1 else []
class El:
    def __init__(s, host, sel): s.host, s.sel = host, sel
    def is_visible(s): return True
    def evaluate(s, js): return "INPUT"
    def click(s): pass
    def fill(s, v): pass
    def type(s, v, delay=0): sys.stderr.write("TYPED %s %s\\n" % (s.host, s.sel))
class Frame:
    def __init__(s, url, fields, parent=None): s.url, s.fields, s.parent_frame = url, fields, parent
    def query_selector(s, sel): return El(urlsplit(s.url).hostname or s.url, sel) if sel in s.fields else None
class Page:
    def __init__(s, frames): s.frames = frames; s.main_frame = frames[0]; s.url = frames[0].url
    def title(s): return "Checkout"
    def wait_for_timeout(s, ms): pass
def _build():
    frames = []
    for f in LAYOUT:
        frames.append(Frame(f["url"], f["fields"], frames[f["parent"]] if f.get("parent") is not None else None))
    return Page(frames)
class _Closer:
    def close(s): pass
    def stop(s): pass
def _get_browser(engine="visible"): return _Closer(), _Closer(), None
def _page(context, url=None): return _build()
`;

function runFill(layout) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "card-fill-"));
  try {
    fs.writeFileSync(path.join(dir, "browser_helper.py"), FAKE_HELPER);
    const script = require("../lib/wallet").fillScript({ number: "4242 4242 4242 4242", exp_month: 4, exp_year: 2030, cvc: "123", holder: "Ada Fixture" }, "visible", null);
    const out = spawnSync("python3", ["-c", script, JSON.stringify(layout)], { cwd: dir, encoding: "utf8", env: { ...process.env, PYTHONPATH: dir } });
    if (out.error) return null;
    assert.equal(out.status, 0, out.stderr);
    return { result: JSON.parse(out.stdout), typed: out.stderr.split("\n").filter((l) => l.startsWith("TYPED ")).map((l) => l.split(" ")[1]) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

const NUMBER = 'input[autocomplete="cc-number"]', CVC = 'input[autocomplete="cc-csc"]', EXP = 'input[autocomplete="cc-exp"]', NAME = 'input[autocomplete="cc-name"]';

test("a card or an address comes back with the page as it reads now", () => {
  const handlers = fs.readFileSync(path.join(__dirname, "../lib/tools/handlers.js"), "utf8");
  assert.match(handlers, /const seen = await sandboxBrowse\(userId, \{ op: "step", engine: require\("\.\.\/browse-engine"\)\.choose\(userId, \{ action \}\), step: \{ action: "outline" \} \}, 30000\)/);
  assert.match(handlers, /parsed\.outline = seen\.result\.outline; parsed\.others = seen\.result\.others;/, "with what the guard before paying reads");
});

test("the card is typed into the page's own frames and a payment company's, never another site's", (t) => {
  const run = runFill([
    { url: "https://shop.kestrel.example/checkout", fields: [NAME] },
    { url: "https://ads.drop.example/frame", fields: [NUMBER, CVC, EXP], parent: 0 },
    { url: "https://js.stripe.com/v3/elements-inner-card", fields: [NUMBER, CVC, EXP], parent: 0 },
    { url: "about:blank", fields: [], parent: 0 },
  ]);
  if (!run) return t.skip("no python3 here");
  assert.deepEqual(run.typed.sort(), ["js.stripe.com", "js.stripe.com", "js.stripe.com", "shop.kestrel.example"]);
  assert.deepEqual(run.result.not_typed_into, ["ads.drop.example"]);
  assert.deepEqual(Object.keys(run.result.filled).sort(), ["cvc", "exp", "name", "number"]);

  const only = runFill([
    { url: "https://shop.kestrel.example/checkout", fields: [] },
    { url: "https://ads.drop.example/frame", fields: [NUMBER, CVC], parent: 0 },
    { url: "about:blank", fields: [NUMBER], parent: 1 },
  ]);
  assert.deepEqual(only.typed, [], "a blank frame belongs to whoever made it");
  assert.deepEqual(only.result.not_typed_into, ["ads.drop.example"]);

  const same = runFill([{ url: "https://shop.kestrel.example/checkout", fields: [] }, { url: "https://shop.kestrel.example/pay-frame", fields: [NUMBER], parent: 0 }, { url: "http://js.stripe.com/x", fields: [CVC], parent: 0 }]);
  assert.deepEqual(same.typed, ["shop.kestrel.example"], "the page's own origin, and a payment company's only over https");
});

test("the result says where the card was not typed, and the question comes first", () => {
  const handlers = read("lib/tools/handlers.js");
  assert.match(handlers, /if \(action === "fill_card" && Array\.isArray\(parsed\.not_typed_into\) && parsed\.not_typed_into\.length\) \{/);
  assert.match(handlers, /they can type the card there themselves on the sandbox computer if they trust it/);
  const engine = read("lib/engine.js");
  assert.match(engine, /const cardFillCard = !needsConfirmation && require\("\.\/send-gate"\)\.cardFill\(block\.name, block\.input\)\n\s*\? await require\("\.\/send-gate"\)\.cardFillCard\(userId, block\.input\) : null;\n\s*if \(cardFillCard\) needsConfirmation = true;/);
  assert.match(engine, /\} else if \(cardFillCard\) \{\n\s*confirmSummary = cardFillCard;/);
  const agents = read("lib/agents.js");
  assert.match(agents, /if \(!card && sendGate\.cardFill\(block\.name, block\.input\)\) card = await sendGate\.cardFillCard\(userId, block\.input\);/, "a task asks too");
  assert.match(agents, /\|\| sendGate\.cardFill\(block\.name, block\.input\)\) return \{ error: HAND_BACK \};/, "a team part hands it back");
  for (const host of ["stripe.com", "adyen.com", "braintreegateway.com", "checkout.com", "paypal.com", "squareup.com", "worldpay.com", "shopifyinc.com"])
    assert.ok(require("../lib/wallet").PAYMENT_FRAME_HOSTS.includes(host), host);
});

// The outline the LLM reads after a fill: a card field says only that it is
// filled, and a card number anywhere else shows hidden.
test("the page outline never reads a card or a password back", () => {
  const helper = read("sandbox-image/agent/browser_helper.py");
  const js = helper.slice(helper.indexOf('_OUTLINE_JS = r"""') + 18, helper.indexOf('"""', helper.indexOf('_OUTLINE_JS = r"""') + 18));
  const field = (attrs, value, type = "text") => ({
    nodeType: 1, childNodes: [], closest: () => null, tagName: "INPUT", type, value, isContentEditable: false, innerText: "", checked: false, disabled: false,
    getAttribute: (k) => attrs[k] ?? null, get id() { return attrs.id || ""; }, setAttribute() {}, removeAttribute() {},
    matches: (s) => !/^nav/.test(s), querySelector: () => null, getBoundingClientRect: () => ({ width: 10, height: 10 }),
  });
  const els = [
    field({ autocomplete: "cc-number", "aria-label": "Card number" }, "4111 1111 1111 1111"),
    field({ name: "cvc", "aria-label": "Security code" }, "123"),
    field({ name: "card_number", "aria-label": "Number" }, "4242424242424242"),
    field({ name: "notes", "aria-label": "Notes" }, "use 4242-4242-4242-4242 please"),
    field({ name: "order", "aria-label": "Order" }, "Order 1234567890124"),
    field({ "aria-label": "Password" }, "hunter2", "password"),
    field({ name: "city", "aria-label": "City" }, "Lisbon"),
  ];
  const document = { querySelectorAll: () => [], body: { ...field({}, ""), tagName: "BODY", matches: () => false, childNodes: els } };
  const outline = vm.runInNewContext(`(${js})(50)`, { document, window: {}, getComputedStyle: () => ({ visibility: "visible", display: "block", opacity: "1" }) });
  assert.doesNotMatch(outline, /4111|4242|123"|hunter2/, outline);
  assert.match(outline, /\[1\] textbox "Card number" \(filled\)/);
  assert.match(outline, /\[2\] textbox "Security code" \(filled\)/);
  assert.match(outline, /\[3\] textbox "Number" \(filled\)/);
  assert.match(outline, /\[4\] textbox "Notes" = "use \[card number hidden\] please"/);
  assert.match(outline, /\[5\] textbox "Order" = "Order 1234567890124"/, "a number that is not a card shows");
  assert.match(outline, /\[6\] password "Password" \(filled\)/);
  assert.match(outline, /\[7\] textbox "City" = "Lisbon"/);
});
