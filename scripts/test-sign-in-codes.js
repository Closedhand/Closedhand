// A code a site sends the person while they sign in on the sandbox computer
// is put in for them, the way they would do it (lib/sign-in-codes.js,
// browser_helper.py _SIGN_IN_CODE_JS): asked for a code sent to their phone,
// the person had to fetch it there and type it in, though Closedhand reads
// their mail (2026-12-09). Never WhatsApp: a linked device gets a site's code
// as an empty stand-in, shown only on the phone (2026-12-10).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { spawnSync } = require("node:child_process");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const helper = read("sandbox-image/agent/browser_helper.py");
const JS = helper.match(/_SIGN_IN_CODE_JS = r"""([\s\S]*?)"""/)[1];
const codes = require("../lib/sign-in-codes");

test("the code in a message about one, and only from the site signing in", () => {
  const { codeIn, brandOf, fromSite } = codes;
  assert.equal(codeIn("123456 is your Instagram code. Don't share it."), "123456");
  assert.equal(codeIn("*482913* is your verification code. For your security, do not share this code."), "482913");
  assert.equal(codeIn("Your security code: 482 913"), "482913");
  assert.equal(codeIn("Your Instagram code is 482913. Don't share it."), "482913", "a full stop may end it");
  assert.equal(codeIn("Your code: 4829.50 is owed"), null, "never part of a decimal");
  assert.equal(codeIn("Use 5821 to log in. Valid until 31 December 2026."), "5821", "never the year");
  assert.equal(codeIn("Dinner at 19:30, table for 4, booking 778812"), null, "a message about no code has none");
  assert.equal(brandOf("instagram.com"), "instagram");
  assert.equal(brandOf("accounts.google.com"), "google");
  assert.equal(brandOf("delays.example.co.uk"), "example");
  assert.ok(fromSite("instagram.com", "Instagram", "123456 is your code"));
  assert.ok(fromSite("login.microsoftonline.com", "Microsoft account team", "Security code: 1234"));
  assert.ok(fromSite("instagram.com", "", "Use 123456 to confirm your Instagram account"));
  assert.ok(!fromSite("instagram.com", "Priya Shah", "my door code is 4417"), "a friend's message is never a site's code");
});

test("a code heard by text: the newest from the site since the wait began, never one put in already", async () => {
  const { heard, freshCode } = codes;
  const now = Date.now();
  heard("u-code", { via: "sms", from: "Priya Shah", text: "my door code is 4417", at: now - 1000 });
  heard("u-code", { via: "sms", from: "Instagram", text: "Lunch on Friday?", at: now - 900 });
  heard("u-code", { via: "sms", from: "Instagram", text: "111111 is your Instagram code. Don't share it.", at: now - 60000 });
  heard("u-code", { via: "sms", from: "Instagram", text: "222222 is your Instagram code. Don't share it.", at: now - 500 });
  const found = await freshCode("u-code", { site: "instagram.com", since: now - 30000, via: ["sms"] });
  assert.deepEqual({ code: found.code, via: found.via }, { code: "222222", via: "sms" });
  assert.equal(await freshCode("u-code", { site: "instagram.com", since: now, via: ["sms"] }), null, "nothing came after the wait began");
  assert.equal(await freshCode("u-code", { site: "instagram.com", since: now - 30000, via: ["sms"], used: new Set(["222222"]) }), null);
  assert.equal(await freshCode("u-code", { site: "shop.example.com", since: now - 30000, via: ["sms"] }), null, "another site's sign-in");
  assert.equal(await freshCode("u-other", { site: "instagram.com", since: 0, via: ["sms"] }), null, "another person's messages");
  // A text from a short number names no site: it counts once the page says
  // its code went by text, after any code that does name the site (2026-12-10).
  heard("u-tpl", { via: "sms", from: "", text: "*482913* is your verification code. For your security, do not share this code.", at: now - 400 });
  assert.equal(await freshCode("u-tpl", { site: "instagram.com", since: now - 30000, via: ["sms"] }), null, "unnamed: not taken on its own");
  assert.equal((await freshCode("u-tpl", { site: "instagram.com", since: now - 30000, via: ["sms"], unnamed: true })).code, "482913");
  heard("u-tpl", { via: "sms", from: "Instagram", text: "333333 is your Instagram code.", at: now - 2000 });
  assert.equal((await freshCode("u-tpl", { site: "instagram.com", since: now - 30000, via: ["sms"], unnamed: true })).code, "333333", "one naming the site first");
  assert.match(read("lib/sign-in-codes.js"), /unnamed: UNNAMED_WAYS\.includes\(look\.sent_to\) \|\| \(!look\.sent_to && UNNAMED_WAYS\.some\(\(w\) => st\.chose\.has\(w\)\)\)/);
  assert.match(read("lib/sign-in-codes.js"), /const UNNAMED_WAYS = \["sms"\];/);
  // WhatsApp hands a linked device a site's code as an empty stand-in
  // (placeholderMessage), so it is never a way codes are read from: Instagram's
  // never arrived, and the person typed it in themselves (2026-12-10).
  const wa = read("lib/platforms/whatsapp-linked.js");
  assert.doesNotMatch(wa, /sign-in-codes/);
  assert.doesNotMatch(read("lib/sign-in-codes.js"), /ways\.push\("whatsapp"\)|via = \[[^\]]*"whatsapp"/);
  // A business's message comes as a template or with a copy-code button.
  assert.match(wa, /\|\| m\.templateMessage\?\.hydratedTemplate\?\.hydratedContentText\n\s+\|\| m\.templateMessage\?\.hydratedFourRowTemplate\?\.hydratedContentText\n\s+\|\| m\.templateMessage\?\.interactiveMessageTemplate\?\.body\?\.text\n\s+\|\| m\.interactiveMessage\?\.body\?\.text/);
  // One with nothing readable says its kind in the log, never its words.
  assert.match(wa, /if \(!isSelfJid\(jid\) && type === "notify" && !text && !media && !msg\.key\.fromMe\) unreadKind\(m\);/);
});

// The sandbox computer as one look sees it: the tab, and what each step finds.
function sandbox(tab, steps) {
  const sent = [];
  const browse = async (body) => {
    if (body.op === "where") return { result: { tabs: tab ? [tab] : [] } };
    sent.push(body.step.mode + (body.step.code ? `:${body.step.code}` : body.step.prefer ? `:${body.step.prefer.join()}` : ""));
    return { result: steps[body.step.mode] || {} };
  };
  return { browse, sent };
}
const TAB = { url: "https://www.instagram.com/accounts/login/two_factor?next=%2F", title: "Instagram", ours: true, code_box: true };

test("on the code page: the code goes in once it arrives, and nothing of theirs is typed over", async () => {
  const { helpWithCode } = codes;
  const pending = { site: "instagram.com", pausedAt: 1000 };
  const asked = [];
  let arrived = null;
  const find = async (o) => { asked.push(o); return arrived && !o.used.has(arrived.code) ? arrived : null; };
  const look = { code_box: true, sent_to: "email", ways: [], other_way: true, filled: "" };
  const s = sandbox(TAB, { look, enter: { entered: true, trust: true } });
  const opts = { browse: s.browse, ways: async () => ["email", "sms"], find };
  assert.equal(await helpWithCode("u1", pending, opts), null, "not here yet: wait for it");
  assert.deepEqual(asked[0].via, ["email"], "only where the page says it went");
  assert.equal(asked[0].since, 1000, "and only since the wait began");
  arrived = { code: "123456", via: "email" };
  assert.equal(await helpWithCode("u1", pending, opts), "entered");
  assert.deepEqual(s.sent, ["look", "look", "enter:123456"]);
  look.filled = "123456";
  assert.equal(await helpWithCode("u1", pending, opts), null, "the same code is never put in twice");
  look.filled = "98";
  arrived = { code: "654321", via: "email" };
  assert.equal(await helpWithCode("u1", pending, opts), null, "they are typing one themselves");
  look.filled = "123456";
  assert.equal(await helpWithCode("u1", pending, opts), "entered", "a new code, after the first was refused");
});

test("sent where Closedhand can't read it: a way it can, or the page's other ways, once", async () => {
  const { helpWithCode } = codes;
  const ways = async () => ["email"];
  const find = async () => null;
  // "Enter the code we sent to your WhatsApp", with "Get a code by email instead".
  const offer = sandbox(TAB, { look: { code_box: true, sent_to: "whatsapp", ways: ["email"], other_way: false }, choose: { chose: "email" } });
  const p1 = { site: "instagram.com", pausedAt: 0 };
  assert.equal(await helpWithCode("u1", p1, { browse: offer.browse, ways, find }), "chose");
  assert.equal(await helpWithCode("u1", p1, { browse: offer.browse, ways, find }), null, "asked once");
  assert.deepEqual(offer.sent, ["look", "choose:email", "look"]);
  // An authenticator app's code, with "Try another way".
  const other = sandbox(TAB, { look: { code_box: true, sent_to: "app", ways: [], other_way: true }, other: { other: "Try another way" } });
  const p2 = { site: "instagram.com", pausedAt: 0 };
  assert.equal(await helpWithCode("u1", p2, { browse: other.browse, ways, find }), "other way");
  assert.equal(await helpWithCode("u1", p2, { browse: other.browse, ways, find }), null, "once");
  // Then the choice of ways, email among them, and "We'll email it to you. Send".
  const choice = sandbox({ ...TAB, code_box: false }, { look: { code_box: false, ways: ["sms", "whatsapp", "email", "app"] }, choose: { chose: "email" } });
  assert.equal(await helpWithCode("u1", p2, { browse: choice.browse, ways, find }), "chose");
  assert.deepEqual(choice.sent, ["look", "choose:email"]);
  const send = sandbox({ ...TAB, code_box: false }, { look: { code_box: false, ways: [], send: true, sent_to: "email" }, send: { sending: "Send code" } });
  assert.equal(await helpWithCode("u1", p2, { browse: send.browse, ways, find }), "sent");
});

test("a code that never reaches Closedhand, or a way it can't press, is said to the person, once", async () => {
  const { helpWithCode } = codes;
  const wall = require("../lib/sign-in-wall");
  let t = 0;
  const now = () => t;
  const ways = async () => ["email"];
  const find = async () => null;
  const s = sandbox(TAB, { look: { code_box: true, sent_to: "email", ways: [], other_way: true } });
  const p1 = { site: "instagram.com", pausedAt: 0 };
  assert.equal(await helpWithCode("u1", p1, { browse: s.browse, ways, find, now }), null, "on its way");
  t = 119000;
  assert.equal(await helpWithCode("u1", p1, { browse: s.browse, ways, find, now }), null, "still on its way");
  t = 120000;
  assert.equal(await helpWithCode("u1", p1, { browse: s.browse, ways, find, now }), "late");
  assert.equal(codes.codeVia(p1), "email");
  t = 400000;
  assert.equal(await helpWithCode("u1", p1, { browse: s.browse, ways, find, now }), null, "said once");
  assert.equal(wall.codeStep("late", "instagram.com", "email"), "No code from your email has reached me yet. If you got one, type it in yourself");
  // Its email option would not press: theirs to pick, said once.
  const stuck = sandbox({ ...TAB, code_box: false }, { look: { code_box: false, ways: ["email", "whatsapp"] }, choose: {} });
  const p2 = { site: "instagram.com", pausedAt: 0 };
  assert.equal(await helpWithCode("u1", p2, { browse: stuck.browse, ways, find }), "pick");
  assert.equal(await helpWithCode("u1", p2, { browse: stuck.browse, ways, find }), null, "once");
  assert.deepEqual(stuck.sent, ["look", "choose:email", "look"]);
  // Only ways Closedhand doesn't read: WhatsApp's code stays on the phone.
  const none = sandbox({ ...TAB, code_box: false }, { look: { code_box: false, ways: ["app", "whatsapp"] } });
  assert.equal(await helpWithCode("u1", { site: "instagram.com", pausedAt: 0 }, { browse: none.browse, ways, find }), "pick");
  assert.equal(wall.codeStep("pick", "instagram.com"), "Pick how instagram.com sends your code, on the sandbox computer");
});

test("never while the password is to be typed, a robot check is up, the tab is not Closedhand's, or nothing reaches it", async () => {
  const { helpWithCode } = codes;
  const look = { code_box: true, sent_to: "email", ways: [] };
  const find = async () => ({ code: "123456", via: "email" });
  for (const [tab, why] of [[{ ...TAB, password_box: true }, "password"], [{ ...TAB, robot_check: true }, "robot check"], [{ ...TAB, ours: false }, "their own tab"],
    [{ ...TAB, url: "https://www.instagram.com/explore/", code_box: false }, "not a sign-in page"], [null, "no tab on the site"]]) {
    const s = sandbox(tab, { look, enter: { entered: true } });
    assert.equal(await helpWithCode("u1", { site: "instagram.com", pausedAt: 0 }, { browse: s.browse, ways: async () => ["email"], find }), null, why);
    assert.deepEqual(s.sent, [], why);
  }
  // The sign-in question says a code is put in for them and that they can
  // type it themselves, so they neither fetch it needlessly nor hold back.
  const wall = require("../lib/sign-in-wall");
  assert.equal(wall.codeLine(["email", "sms"]), " If it sends a code by email or text, I'll put it in for you, or you can type it yourself.");
  assert.equal(wall.codeLine([]), "", "no way to read one: nothing said");
  assert.equal(wall.codeStep("chose", "instagram.com", "email"), "Getting the code from your email to put in for you, or type it yourself");
  assert.equal(wall.codeStep("entered", "instagram.com", "email"), "Put in the code from your email, checking it worked");
  assert.match(read("lib/agents.js"), /helped: \(what, pending\) => \{\n\s*const line = require\("\.\/sign-in-wall"\)\.codeStep\(what, pending\.site, require\("\.\/sign-in-codes"\)\.codeVia\(pending\)\);\n\s*if \(line\) showLive\(line, \{ waiting: true \}\);/);
  const none = sandbox(TAB, { look, enter: { entered: true } });
  assert.equal(await helpWithCode("u1", { site: "instagram.com", pausedAt: 0 }, { browse: none.browse, ways: async () => [], find }), null, "no mail and no texts");
  assert.deepEqual(none.sent, ["look"]);
});

test("a passkey asked for: the page's other ways, once, whatever Closedhand reads", async () => {
  const { helpWithCode } = codes;
  const tab = { url: "https://www.instagram.com/auth_platform/?apc=1", title: "Instagram", ours: true, confirm_step: true };
  const s = sandbox(tab, { look: { code_box: false, passkey: true, other_way: true, ways: [] }, other: { other: "Try another way" } });
  const pending = { site: "instagram.com", pausedAt: 0 };
  const opts = { browse: s.browse, ways: async () => [], find: async () => null };
  assert.equal(await helpWithCode("u1", pending, opts), "other way", "the sandbox computer has no passkeys, so even with nothing it reads");
  assert.equal(await helpWithCode("u1", pending, opts), null, "once");
  assert.deepEqual(s.sent, ["look", "other", "look"]);
});

// The page script, on pages laid out the simple way (see test-in-the-way.js).
function onPage(html, opts = {}) {
  let parseHTML;
  try { ({ parseHTML } = require("linkedom")); } catch { return null; } // the Page reader step has it
  const { document, window } = parseHTML(`<!doctype html><html><body>${html}</body></html>`);
  window.HTMLElement.prototype.getBoundingClientRect = function () {
    return this.closest('[hidden], [style*="display:none"]') ? { width: 0, height: 0 } : { width: 120, height: 30 };
  };
  const getComputedStyle = () => ({ display: "block", visibility: "visible" });
  const answer = vm.runInNewContext(`(${JS})(opts)`, { document, getComputedStyle, opts });
  const marked = {};
  for (const el of Array.from(document.querySelectorAll("[data-ch-code]"))) (marked[el.getAttribute("data-ch-code")] ||= []).push(el.getAttribute("name") || el.getAttribute("value") || el.textContent.trim());
  return { answer: JSON.parse(JSON.stringify(answer)), marked };
}

test("the page script finds where the code went, the ways offered, the box, and the tick that keeps them signed in", (t) => {
  const code = `<h2>Enter security code</h2><p>Enter the 6-digit code we sent to your WhatsApp.</p>
    <form><input name="verificationCode" aria-label="Security Code" maxlength="8">
    <label><input type="checkbox" name="trust"> Trust this device</label><button type="submit">Confirm</button></form>
    <button>Get a new code</button><a href="#">Try another way</a>`;
  const look = onPage(code);
  if (!look) return t.skip("linkedom is installed in the Page reader step");
  assert.deepEqual(look.answer, { code_box: true, split: false, sent_to: "whatsapp", ways: [], other_way: true, send: false, passkey: false, filled: "" });
  const enter = onPage(code, { mode: "enter" });
  assert.deepEqual(enter.marked, { box: ["verificationCode"], trust: ["trust"], submit: ["Confirm"] });

  // Texted, with WhatsApp offered as a button: the offer is not where it went.
  const texted = onPage(`<p>Enter the code we sent to the number ending in 12.</p><input autocomplete="one-time-code" name="otc"><button>Next</button><button>Get a code on WhatsApp instead</button>`);
  assert.equal(texted.answer.sent_to, "sms");
  assert.deepEqual(texted.answer.ways, ["whatsapp"]);
  assert.deepEqual(onPage(`<p>Enter the code we sent to the number ending in 12.</p><input autocomplete="one-time-code" name="otc"><button>Next</button><button>Get a code on WhatsApp instead</button>`, { mode: "choose", prefer: ["whatsapp"] }).marked,
    { option: ["Get a code on WhatsApp instead"] });

  // A choice of ways by radio button, then Continue.
  const choice = `<form><h2>Choose how to get your security code</h2>
    <label><input type="radio" name="m" value="sms"> Text message to +44 ••• ••• ••12</label>
    <label><input type="radio" name="m" value="wa"> WhatsApp to +44 ••• ••• ••12</label>
    <label><input type="radio" name="m" value="app"> Authentication app</label><button>Continue</button></form>`;
  assert.deepEqual(onPage(choice).answer.ways, ["sms", "whatsapp", "app"]);
  const chose = onPage(choice, { mode: "choose", prefer: ["whatsapp"] });
  assert.equal(chose.answer.chose, "whatsapp");
  assert.deepEqual(chose.marked, { option: ["m"], go: ["Continue"] });

  // Instagram's choice of ways (2026-12-10): a curly apostrophe, and "send a
  // code" said only in its options; email is chosen, then Continue.
  const insta = `<form><h2>Choose a way to confirm it\u2019s you</h2>
    <div role="radio" aria-checked="true" name="passkey">Passkey<span>Passkey works in the same way you unlock your device.</span></div>
    <div role="radio" aria-checked="false" name="email">Email<span>We\u2019ll send a code to j\u2022\u2022\u2022\u2022y@example.com</span></div>
    <div role="radio" aria-checked="false" name="device">Notification on another device<span>Approve the login from another device.</span></div>
    <div role="radio" aria-checked="false" name="wa">WhatsApp<span>We\u2019ll send a code to +44 \u2022\u2022\u2022\u2022 \u2022\u2022\u2022\u202207</span></div>
    <button>Continue</button></form><a href="#">See more options</a>`;
  assert.deepEqual(onPage(insta).answer.ways, ["email", "whatsapp"]);
  const instaChose = onPage(insta, { mode: "choose", prefer: ["email"] });
  assert.deepEqual([instaChose.answer.chose, instaChose.marked], ["email", { option: ["email"], go: ["Continue"] }]);
  assert.equal(onPage(`<h2>Can\u2019t get a code?</h2><a href="#">Can\u2019t get the code</a>`).answer.other_way, true, "a curly apostrophe in another way too");

  // A box per digit, all of them filled in.
  const split = onPage(`<p>We emailed a code to p•••@example.org</p>${'<input maxlength="1" name="d">'.repeat(6)}<button>Verify</button>`, { mode: "enter" });
  assert.equal(split.answer.split, true);
  assert.equal(split.answer.sent_to, "email");
  assert.equal(split.marked.box.length, 6);

  // Never a card's security code, and no ways or Send on a page about none.
  assert.equal(onPage(`<p>Pay now</p><input autocomplete="cc-csc" name="cvc"><button>Pay</button>`).answer.code_box, false);
  const contact = onPage(`<h2>Contact us</h2><button>Email us</button><button>WhatsApp us</button><button>Send</button>`).answer;
  assert.deepEqual([contact.ways, contact.send], [[], false]);

  // A passkey asked for, with "Try another way".
  const passkey = onPage(`<h2>Use your passkey to confirm it's you</h2><p>Your device will ask for your fingerprint, face or screen lock.</p><button>Try again</button><button>Try another way</button>`);
  assert.deepEqual([passkey.answer.passkey, passkey.answer.other_way, passkey.answer.code_box], [true, true, false]);
  assert.deepEqual(onPage(`<h2>Use your passkey to confirm it's you</h2><button>Try another way</button>`, { mode: "other" }).marked, { other: ["Try another way"] });

  // A sign-in form handed to the person: "Keep me signed in" ticked, once.
  const form = `<form><input name="username"><input type="password" name="pw"><label><input type="checkbox" name="remember"> Keep me signed in</label><button>Sign in</button></form>`;
  assert.deepEqual(onPage(form, { mode: "stay" }), { answer: { trust: true }, marked: { trust: ["remember"] } });
  assert.deepEqual(onPage(form.replace('name="remember"', 'name="remember" checked'), { mode: "stay" }).answer, { trust: false });
});

// The sandbox computer has no passkeys: asked for one, the browser answers at
// once as Cancel would, so the site shows its other ways; nothing else that
// pages ask of navigator.credentials changes.
test("the sandbox browser refuses passkeys at once, and only passkeys", async () => {
  const NO = helper.match(/_NO_PASSKEYS_JS = r"""([\s\S]*?)"""/)[1];
  const asked = [];
  class DOMException extends Error { constructor(m, name) { super(m); this.name = name; } }
  const navigator = { credentials: { get: async (o) => (asked.push(["get", Object.keys(o)]), "saved password"), create: async (o) => (asked.push(["create", Object.keys(o)]), "made") } };
  const PublicKeyCredential = { isUserVerifyingPlatformAuthenticatorAvailable: async () => true, isConditionalMediationAvailable: async () => true };
  const window = { PublicKeyCredential };
  vm.runInNewContext(NO, { navigator, window, DOMException, Promise });
  await assert.rejects(navigator.credentials.get({ publicKey: { challenge: 1 } }), { name: "NotAllowedError" });
  await assert.rejects(navigator.credentials.create({ publicKey: { challenge: 1 } }), { name: "NotAllowedError" });
  assert.equal(await navigator.credentials.get({ password: true }), "saved password");
  assert.deepEqual(asked, [["get", ["password"]]], "passkeys never reach the browser's own dialog");
  assert.equal(await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable(), false);
  assert.equal(await PublicKeyCredential.isConditionalMediationAvailable(), false);
});

// The tab Closedhand drove stays its tab when a sign-in there clears its
// mark, and a page wanted on a site already open goes on in that tab: the job
// opened a new Instagram tab at every step after the person signed in.
test("the tab Closedhand drove is still its tab after its mark is lost, and refusing passkeys is set once per browser", () => {
  const py = String.raw`
import sys, json, types
sys.path.insert(0, sys.argv[1])
sys.modules["playwright"] = types.ModuleType("playwright")
sync_api = types.ModuleType("playwright.sync_api")
sync_api.sync_playwright = None
sys.modules["playwright.sync_api"] = sync_api
import browser_helper as bh
bh._goto = lambda page, url, timeout=30000: setattr(page, "url", url)
class Page:
    def __init__(self, name, url): self.name, self.url, self.window_name = name, url, ""
    def evaluate(self, js, arg=None):
        if js == "window.name": return self.window_name
        if js.startswith("window.name ="): self.window_name = bh.TAB_MARKER
        return None
    def bring_to_front(self): pass
class Context:
    def __init__(self, pages): self.pages, self.scripts = pages, 0
    def new_page(self):
        p = Page("new", "about:blank"); self.pages.append(p); return p
    def add_init_script(self, js): self.scripts += 1
out = {}
insta, other = Page("insta", "https://www.instagram.com/accounts/onetap/"), Page("other", "https://news.example.org/")
ctx = Context([other, insta])
bh._last_tabs[id(ctx)] = insta
out["kept"] = bh._page(ctx).name
insta.window_name = ""
out["on the site"] = bh._page(Context([other, insta]), "https://instagram.com/direct/inbox/").name
fresh = Context([other])
out["none"] = bh._page(fresh, "https://shop.example.com/").name
c2 = Context([])
bh._no_passkeys(c2); bh._no_passkeys(c2)
out["scripts"] = c2.scripts
print(json.dumps(out))
`;
  const r = spawnSync("python3", ["-c", py, path.join(ROOT, "sandbox-image/agent")], { encoding: "utf8" });
  if (r.error || /No module named/.test(r.stderr || "")) return;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.deepEqual(out, { kept: "insta", "on the site": "insta", none: "new", scripts: 1 });
  assert.equal((helper.match(/^\s+_no_passkeys\(context\)$/gm) || []).length, 2, "on a kept connection and a new one");
});

// The step in Python, with a page that answers as told: only on the site
// being signed in to, the code filled and submitted with a real click.
test("the step acts only on the site's tab, and fills, ticks and submits", () => {
  const py = String.raw`
import sys, json, types
sys.path.insert(0, sys.argv[1])
sys.modules["playwright"] = types.ModuleType("playwright")
sync_api = types.ModuleType("playwright.sync_api")
sync_api.sync_playwright = None
sys.modules["playwright.sync_api"] = sync_api
import browser_helper as bh
log = []
class Loc:
    def __init__(self, sel, n=1): self.sel, self.n = sel, n
    @property
    def first(self): return self
    def nth(self, i): return Loc(self.sel + "#" + str(i))
    def count(self): return self.n
    def click(self, timeout=None): log.append(["click", self.sel])
    def fill(self, v, timeout=None): log.append(["fill", self.sel, v])
    def press(self, k): log.append(["press", self.sel, k])
class Page:
    def __init__(self, url, got): self.url, self.got = url, got
    def evaluate(self, js, arg): log.append(["mode", arg["mode"]]); return dict(self.got)
    def locator(self, sel): return Loc(sel)
    def wait_for_timeout(self, ms): pass
out = {}
out["elsewhere"] = bh._sign_in_code(Page("https://www.example.org/", {}), {"site": "instagram.com", "mode": "look"})
out["enter"] = bh._sign_in_code(Page("https://www.instagram.com/accounts/login/two_factor", {"box": True, "trust": True, "submit": True}), {"site": "instagram.com", "mode": "enter", "code": "123 456"})
out["log"] = log
print(json.dumps(out))
`;
  const r = spawnSync("python3", ["-c", py, path.join(ROOT, "sandbox-image/agent")], { encoding: "utf8" });
  if (r.error || /No module named/.test(r.stderr || "")) return;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.deepEqual(out.elsewhere, { tab: false }, "another site's tab is never touched");
  assert.equal(out.enter.entered, true);
  assert.deepEqual(out.log, [["mode", "enter"], ["fill", '[data-ch-code="box"]', "123456"], ["click", '[data-ch-code="trust"]'], ["click", '[data-ch-code="submit"]']]);
  // Handing a sign-in page to the person ticks "Keep me signed in" too.
  assert.match(helper, /_clear_in_the_way\(page, wait_ms=min\(int\(step\.get\("wait_ms"\) or HANDOFF_WAIT_MS\), 5000\)\)\n\s+# Signed in once, signed in for next time: "Keep me signed in" ticked\.\n\s+_tick_stay\(page\)/);
});

// A click by a selector that several things on view match was a guess: the
// first of them was a post's share button, not the conversation, and a
// stranger's video went as the message (2026-12-09). It is refused with the
// page's outline, so the job acts on a [number]; one on view is clicked, and
// an index still picks among all of them.
test("a click that several things on view match is refused, with the outline to act by number", () => {
  const py = String.raw`
import sys, json, types
sys.path.insert(0, sys.argv[1])
sys.modules["playwright"] = types.ModuleType("playwright")
sync_api = types.ModuleType("playwright.sync_api")
sync_api.sync_playwright = None
sys.modules["playwright.sync_api"] = sync_api
import browser_helper as bh
bh._outline = lambda page: "[1] button \"Share\"\n[2] link \"Priya Shah\""
bh._where = lambda page, context=None: {"url": page.url}
clicked = []
class El:
    def __init__(self, name, shown): self.name, self.shown = name, shown
    def is_visible(self): return self.shown
    def scroll_into_view_if_needed(self): pass
    def evaluate(self, js): return False
    def click(self, timeout=None): clicked.append(self.name)
class Page:
    url = "https://chat.example.com/inbox"
    def __init__(self, els): self.els = els
    def wait_for_selector(self, sel, timeout=None, state=None): pass
    def query_selector_all(self, sel): return self.els
    def wait_for_timeout(self, ms): pass
    def evaluate(self, *a): return None
out = {}
out["several"] = bh._do(Page([El("share", True), El("chat", True)]), None, {"action": "click", "selector": "div[role=button]"})
out["one on view"] = bh._do(Page([El("hidden", False), El("chat", True)]), None, {"action": "click", "selector": "div[role=button]"})
out["index"] = bh._do(Page([El("share", True), El("chat", True)]), None, {"action": "click", "selector": "div[role=button]", "index": 1})
out["clicked"] = clicked
print(json.dumps(out))
`;
  const r = spawnSync("python3", ["-c", py, path.join(ROOT, "sandbox-image/agent")], { encoding: "utf8" });
  if (r.error || /No module named/.test(r.stderr || "")) return;
  assert.equal(r.status, 0, r.stderr);
  const out = JSON.parse(r.stdout.trim().split("\n").pop());
  assert.equal(out.several.clicked, false);
  assert.match(out.several.error, /matches 2 elements on view/);
  assert.match(out.several.outline, /\[2\] link "Priya Shah"/);
  assert.deepEqual(out.clicked, ["chat", "chat"], "the one on view, and the one the index names");
});
