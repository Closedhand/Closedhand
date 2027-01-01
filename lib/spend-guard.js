// lib/spend-guard.js — money is put to the person first, in code, not in prose.
//
// Closedhand drives a real browser with the person's own logged-in sessions,
// so on a site with a saved card it can reach Pay and click it. Until now the
// only thing between it and a purchase was a sentence in the system prompt.
// This module is the gate: it recognises a click, submit or script that would
// pay, reads the checkout page for the merchant and the total, checks the
// person's limits and the ledger, and hands the engine what it needs to ask
// properly ("I'm about to pay £42.50 at example.com"). Every purchase, asked
// or automatic, lands in spend_ledger.

const { supabase } = require("./db");

// Words on a button or in a script that mean "this spends money".
// Spaces, hyphens and underscores alike, and none at all, so ids such as
// "buy-now-button" and "placeYourOrder" read as what they say.
const PAY_WORDS = /\b(pay(?:[\s_-]*now)?|pay[\s_-]*&[\s_-]*book|place[\s_-]+(?:your[\s_-]+|my[\s_-]+)?order|buy(?:[\s_-]*now|[\s_-]+ticket)?|complete[\s_-]+(?:purchase|order|booking|payment|checkout)|confirm[\s_-]+(?:and[\s_-]+pay|purchase|order|booking|payment|subscription)|book[\s_-]*(?:now|and[\s_-]+pay)|check[\s_-]*out|checkout|purchase|subscribe|start[\s_-]+(?:free[\s_-]+)?trial|order[\s_-]*now|submit[\s_-]+(?:order|payment)|proceed[\s_-]+to[\s_-]+pay(?:ment)?|make[\s_-]+payment|reserve[\s_-]*(?:now|and[\s_-]+pay)|confirm[\s_-]+reservation|add[\s_-]+funds|top[\s_-]*up)\b/i;

// A URL that is a checkout, where any submit is probably a purchase.
const CHECKOUT_URL = /checkout|payment|\/pa(?:y(?:ing|ment|ments)?|id)\b|basket|cart|order(?:s)?\/(?:review|confirm|summary|new|place)|book(?:ing)?\/(?:review|confirm|pay)|purchase|billing|subscribe|review-and-pay|secure/i;

// Adding to a basket, cart, bag or trolley spends nothing. An agent asked to
// put things in an Amazon basket clicked "add-to-cart-button" by script, on a
// product page, after looking at the basket, and was stopped as if paying,
// with a message saying it was about to pay. Only an action that names adding
// and nothing about buying, ordering or paying is let through this way.
const ADD_TO_BASKET = /add[\s_-]*to[\s_-]*(?:cart|basket|bag|trolley)|addtocart|カートに入れる|in\s+den\s+warenkorb|ajouter\s+au\s+panier/i;
const PAYISH = /buy|order|check[\s_-]*out|pay|purchase|subscri|book|reserve|confirm|place/i;
function onlyAdds(text) {
  const t = String(text || "");
  return ADD_TO_BASKET.test(t) && !PAYISH.test(t.replace(new RegExp(ADD_TO_BASKET.source, "gi"), " "));
}

// Nor does changing what is in one, or going from one to the checkout, whose
// own pay button is asked about. With two of a £7.99 adapter in a basket, the
// button taking one out was put to the person as "Pay £199.99", the price of
// something else the page was showing them (2026-12-23). On a basket page only,
// and never once a Wallet card has been typed in: some shops pay from there.
const CHANGES_BASKET = /(?:^|[^a-z])(?:quantity|qty|decrease|increase|decrement|increment|stepper|minus|plus|delete|remove|save[\s_-]*for[\s_-]*later)(?![a-z])/i;
const TO_CHECKOUT = /(?:(?:proceed|go|continue|on)?[\s_-]*to)?[\s_-]*(?:the|retail|secure|your)?[\s_-]*check[\s_-]*out(?:[\s_-]*(?:securely|button|btn))?/gi;
function isBasketPage(url, title = "") {
  let path;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { return false; }
  if (/check[\s_-]*out|payment|billing|purchase/i.test(title)) return false;
  const other = /check[\s_-]*out|pay|billing|purchase|order|buy|book/i;
  return /basket|cart|trolley|(?:^|[/_-])bag(?:[/_.-]|$)/i.test(`${path} ${title}`) && !other.test(path);
}
// Choosing where it goes and what pays for it, on the way to the button that
// does: "Use this payment method" pays nothing. Not once a Wallet card has been
// typed in, when that button may be the one that charges it.
const CHOOSES_HOW = /\b(?:use|deliver[\s_-]+to|ship[\s_-]+to|send[\s_-]+to|choose|select|change|edit|add)\b[\s\w-]*\b(?:address|delivery|shipping|payment[\s_-]+method|card|day|date|slot)(?:es|s)?\b/i;
const choosesHow = (text, userId) => CHOOSES_HOW.test(text) && !PAY_WORDS.test(text) && !/confirm|complete|finish|place|order|subscri|submit/i.test(text) && !require("./wallet").lastCardFill?.(userId);
function basketOnly(text, url, title, userId) {
  if (!isBasketPage(url, title) || require("./wallet").lastCardFill?.(userId)) return false;
  const t = String(text || "");
  const rest = t.replace(TO_CHECKOUT, " ");
  if (PAY_WORDS.test(rest)) return false;
  return CHANGES_BASKET.test(t) || (rest !== t && !PAYISH.test(rest));
}

// Page context is weaker evidence than an explicit Pay action. Inspect the
// path, not the hostname/query, and distinguish payment lookups from checkout.
function isCheckoutPage(url, title = "") {
  let path;
  try { path = decodeURIComponent(new URL(url).pathname); } catch { path = ""; }
  const lookup = /\b(?:payments?|transactions?)[\s_/-]*(?:lookup|search|history|status|receipt)\b|\b(?:lookup|search|history|status|receipt)[\s_/-]*(?:payments?|transactions?)\b/i;
  const pathCheckout = CHECKOUT_URL.test(path) && !lookup.test(path);
  const titleCheckout = CHECKOUT_URL.test(title) && !lookup.test(title);
  return /(?:^|\/)(?:checkout|purchase)(?:\/|$)/i.test(path) || pathCheckout || titleCheckout;
}

// Never: a password reset or change form, which is how one agent finished a
// purchase it had no business finishing.
const PASSWORD_FORM = /reset[-_\s]?password|forgot[-_\s]?password|change[-_\s]?password|password[-_\s]?reset|new[-_\s]?password|update[-_\s]?password|recover[-_\s]?(?:account|password)/i;

// Each job's own (lib/browser-job.js), so a purchase is judged by the page it
// is on and never by one another job has open.
const keyOf = (userId) => require("./browser-job").keyOf(userId);
function moveJob(from, to) {
  for (const map of [_lastPage, _outlineRefs, _focus, _named]) {
    const v = map.get(from);
    map.delete(from);
    if (to) { if (v !== undefined) map.set(to, v); else map.delete(to); }
  }
}

// job -> { url, title, at } from the last browser action, so a click on a
// checkout page can be recognised without another round trip.
const _lastPage = new Map();

function notePage(userId, url, title) {
  if (!userId || !url) return;
  _named.delete(keyOf(userId));
  // Another page has nothing focused yet.
  const was = _lastPage.get(keyOf(userId));
  if (was?.url !== String(url)) _focus.delete(keyOf(userId));
  // The order a checkout became when its button was pressed.
  const order = orderIn(url);
  if (order && was && isCheckoutPage(was.url, was.title) && !orderIn(was.url) && hostOf(url) === hostOf(was.url)) _placed.set(`${userId} ${bareHost(url)}`, { order, at: Date.now() });
  _lastPage.set(keyOf(userId), { url: String(url), title: String(title || ""), at: Date.now() });
}

// An order a shop has taken, by the number in its page's address, and the one
// each shop took last. Taken is not paid: many shops place the order first and
// take the money on a page after it, or at a payment company.
const _placed = new Map(); // person and shop -> { order, at }
const _asked = new Map(); // person and shop -> what the last question there said
const orderIn = (url) => (String(url || "").match(/\/order-(?:received|pay)\/(\d{3,})|[?&]order(?:_?id)?=(\d{3,})/i) || []).slice(1).find(Boolean) || null;
const bareHost = (url) => String(hostOf(url) || "").replace(/^www\./, "");

function lastPage(userId) {
  const p = _lastPage.get(keyOf(userId));
  if (!p || Date.now() - p.at > 30 * 60 * 1000) return null;
  return p;
}

// job -> Map(number -> what it is) from the last outline the browser sent
// back ([12] button "Pay now"). A click by number names no selector, so the
// pay button is recognised by what the outline said it was. `others` is what
// has a number but was not listed, such as a closed menu's items: a batch can
// open the menu and press one.
const _outlineRefs = new Map();

function noteOutline(userId, outline, others = "") {
  if (!userId || typeof outline !== "string") return;
  const refs = new Map();
  for (const m of `${typeof others === "string" ? others : ""}\n${outline}`.matchAll(/^\[(\d+)\] (.*)$/gm)) refs.set(Number(m[1]), m[2]);
  _outlineRefs.set(keyOf(userId), refs);
}

// job -> what the sandbox browser last typed into or clicked
// (lib/send-gate.js focusAfter), where a bare Enter lands.
const _focus = new Map();
const NOTHING_FOCUSED = { name: "", known: true };
const focusOf = (userId) => _focus.get(keyOf(userId)) || NOTHING_FOCUSED;
function noteFocus(userId, focus) {
  if (userId && focus) _focus.set(keyOf(userId), focus);
}

function refLabel(userId, ref) {
  if (ref === undefined || ref === null || ref === "") return "";
  return _outlineRefs.get(keyOf(userId))?.get(Math.trunc(Number(ref))) || "";
}

// job -> Map(selector -> what it picks, a line each as an outline words them)
// for the page open now. A selector is the page's own code, not its words: the
// link that changes the card on a shop's checkout, picked by its address, was
// put to the person as paying (2026-12-23), and a pay button can be picked by
// one that says nothing. Read before a click on a checkout is judged.
const _named = new Map();
const NAMES_JS = (selector) => `[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.offsetParent || e.getClientRects().length).slice(0, 10).map(e => {
  const by = (e.getAttribute('aria-labelledby') || '').split(/\\s+/).map(i => i && document.getElementById(i)).filter(Boolean).map(n => n.innerText || n.textContent).join(' ');
  const name = by || e.getAttribute('aria-label') || (e.labels && e.labels[0] && e.labels[0].innerText) || (/^(radio|checkbox)$/.test(e.type || '') && e.closest('label') && e.closest('label').innerText) || e.innerText || e.value || e.title || (e.parentElement && e.parentElement.querySelectorAll('a, button, input').length === 1 && e.parentElement.innerText.length <= 60 ? e.parentElement.innerText : '') || '';
  const href = e.tagName === 'A' ? e.getAttribute('href') || '' : '';
  const role = href ? 'link' : /^(radio|checkbox)$/.test(e.type || '') ? e.type : 'button';
  return role + ' "' + name.replace(/\\s+/g, ' ').trim().slice(0, 120) + '"' + (href ? ' -> ' + href.slice(0, 200) : '');
}).join('\\n')`;
// Only the first click of a sequence: what the ones after it pick is on a page
// that click may have changed.
// A basket opened again at its own address is the page already read.
const sameBasket = (url, page) => !!(page && url && isBasketPage(page.url, page.title) && String(url).split(/[?#]/)[0] === page.url.split(/[?#]/)[0]);
const firstClick = (input) => (input.action === "batch" ? (Array.isArray(input.steps) ? input.steps : []).find((s) => s && (s.url || s.action === "click")) : input);
async function nameTargets(userId, toolName, input) {
  if (toolName !== "sandbox_browse" || !input) return;
  const page = lastPage(userId);
  if (input.url && !sameBasket(input.url, page)) return;
  const step = firstClick(input), engines = require("./browse-engine");
  if (!step || step.action !== "click" || step.url || typeof step.selector !== "string" || !step.selector || refLabel(userId, step.ref)) return;
  if (!page || !isCheckoutPage(page.url, page.title)) return;
  const engine = engines.choose(userId, input);
  if (engine !== engines.engineNow(userId)) return;
  const answer = await require("./sandbox").sandboxBrowse(userId, { op: "step", engine, step: { action: "eval_js", ours: true, script: NAMES_JS(step.selector) } }, 15000).catch(() => null);
  const lines = answer && answer.result && typeof answer.result.result === "string" ? answer.result.result.split("\n").filter(Boolean) : [];
  if (lines.length) _named.set(keyOf(userId), new Map([[step.selector, lines]]));
}
// What a step picks, a line each: by its number, or read from the page.
const picks = (userId, step, label) => (label ? [label] : (_named.get(keyOf(userId)) || new Map()).get(step.selector) || []);
// A link that opens another page, or a choice being picked, pays nothing. Nor
// does a button that only shows, edits or goes back: "Show more addresses" was
// put to the person as the payment (2026-12-23). A button whose words are not
// known to be one of these, in any language, is still asked about.
const FINISHES = /confirm|complete|finish|place|submit/i;
const GOES_ON = /continue|proceed|next|order|subscri|book|reserv|agree|accept|approve|authori[sz]e|donat|purchas|upgrade|renew|\bplan\b|\bnow\b|[£$€¥]/i;
const LOOKS = /^(?:increase|decrease|minimum|maximum)\b.*\bquantity\b|^(?:show|see|view|hide|expand|collapse|learn|read|close|back|go back|return to|search|find|filter|sort|scroll|help|dismiss|previous|more|less|details|edit|remove|copy|print)\b|^(?:add|change|enter|apply)\b.*\b(?:instructions?|notes?|gift|voucher|coupon|promo|code|details|name|phone|email)\b/i;
const wordsOf = (line) => (String(line).match(/^\S+ "(.*)"/) || [])[1] || "";
function onlyLooks(line) {
  const m = String(line).match(/^(?:link|button) "(.*)"(.*)$/);
  if (m && /^(?:learn|read) more about [\w\s'-]+$/i.test(m[1]) && !/\b(?:and|then)\b/i.test(m[1])) return true;
  const rest = m ? m[1].replace(/\border (?:details|summary|history|totals?)\b/gi, " ") : "";
  if (!m || PAY_WORDS.test(rest) || FINISHES.test(rest) || GOES_ON.test(rest)) return false;
  return LOOKS.test(m[1].trim()) || (/^ \((?:open|closed)\)/.test(m[2]) && !!m[1].trim());
}
function onlyOpens(line, userId) {
  if (onlyLooks(line)) return true;
  const m = String(line).match(/^(link|radio|checkbox) "(.*)"(?: -> (\S+))?/);
  if (!m || PAY_WORDS.test(m[2]) || FINISHES.test(m[2]) || require("./wallet").lastCardFill?.(userId)) return false;
  return m[1] !== "link" || (!!m[3] && !/^(#|javascript:)/i.test(m[3]) && !/place|submit|confirm|complete|buy/i.test(m[3].split("?")[0]));
}

function hostOf(text) {
  try { return new URL((String(text || "").match(/https?:\/\/[^\s"'\\)]+/i) || [])[0]).host; } catch { return null; }
}

function textOf(v) {
  if (v == null) return "";
  return typeof v === "string" ? v : JSON.stringify(v);
}

// Does this tool call touch a password form? Returns a reason or null.
function touchesPasswordForm(toolName, input) {
  if (!/^(sandbox_browse|bridge_browser_|bridge_input_|bridge_ax_)/.test(toolName)) return null;
  const blob = [input.url, input.selector, input.text, input.script, textOf(input.steps), input.value].map(textOf).join(" ");
  if (PASSWORD_FORM.test(blob)) return "That is a password reset or change form. Closedhand never resets or changes a password; ask the user to do it themselves.";
  const page = lastPage(input._userId);
  if (page && PASSWORD_FORM.test(page.url + " " + page.title) && /^(sandbox_browse|bridge_browser_)/.test(toolName) && /click|fill|press|batch|eval_js|type|execute/.test(input.action || toolName)) {
    return "This page is a password reset or change form. Closedhand never resets or changes a password; ask the user to do it themselves.";
  }
  return null;
}

// Choosing crypto at a checkout pays nothing: it makes the shop's payment
// request, which the person approves in their own wallet
// (lib/crypto-checkout.js). Not where the site itself may hold their coins and
// would send them at a press, nor for buying or selling coins.
const COINS = "crypto(?:currency|currencies)?|bitcoin|btc|lightning|ethereum|eth|usdt|usdc|tether|stablecoins?|litecoin|ltc|monero|xmr|solana|dogecoin|btcpay";
const PAYS_IN_CRYPTO = new RegExp(`\\b(?:pay|check\\s*out|donate)\\s+(?:with|in|by|using|via)\\s+(?:\\w+\\s+)?(?:${COINS})\\b`, "i");
const NAMES_CRYPTO = new RegExp(`\\b(?:${COINS})\\b`, "i");
const OTHER_WAYS = /\b(card|visa|mastercard|amex|paypal|klarna|apple pay|google pay|bank transfer|balance|sell|convert|swap|withdraw)\b/i;
const HOLDS_COINS = /(^|\.)(paypal|coinbase|binance|crypto|kraken|revolut|cash|venmo|robinhood|etoro|gemini|okx|bybit|kucoin|blockchain|bitstamp|bitfinex|nexo|wirex|skrill|neteller)\.(com|app|us|co\.uk)$/i;
function cryptoAllowedAt(userId, host) {
  if (!host || (HOLDS_COINS.test(host) && host !== "commerce.coinbase.com")) return false;
  return !require("./wallet").lastCardFill(userId);
}
const paysInCrypto = (userId, text, url) => PAYS_IN_CRYPTO.test(text) && !OTHER_WAYS.test(text) && cryptoAllowedAt(userId, hostOf(url));

// Would this tool call spend money? Returns { kind, why } or null.
function spendIntent(toolName, input) {
  if (!input || typeof input !== "object") return null;
  const page = lastPage(input._userId);
  const onCheckout = !!(page && isCheckoutPage(page.url, page.title));

  if (toolName === "sandbox_browse") {
    const a = input.action;
    const { targetLabel, numberedIn } = require("./browse-engine");
    const labelOf = (ref) => refLabel(input._userId, ref);
    const lines = a === "click" ? picks(input._userId, input, targetLabel(input, labelOf)) : [];
    const sel = `${textOf(input.selector)} ${lines.join(" ") || targetLabel(input, labelOf)}`.trim();
    const at = input.url ? String(input.url) : null;
    // A step that names its page is judged by that page, not by the last one
    // the browser was on.
    const here = at ? isCheckoutPage(at) : onCheckout;
    if (a === "click" && targetLabel(input, labelOf) && paysInCrypto(input._userId, targetLabel(input, labelOf), at || (page && page.url))) return null;
    const pageAt = at || (page && page.url), titleAt = at ? "" : page && page.title;
    const free = (line, where, title) => onlyOpens(line, input._userId) || choosesHow(line, input._userId) || basketOnly(line, where, title, input._userId);
    const same = sameBasket(at, page);
    if (lines.length && (!at || same) && lines.every((l) => free(l, pageAt, titleAt))) return null;
    if (a === "click" && basketOnly(`${sel} ${textOf(input.text)}`, pageAt, titleAt, input._userId)) return null;
    if (a === "click" && choosesHow(`${sel} ${textOf(input.text)}`, input._userId)) return null;
    if (a === "click" || a === "press" || (a === "fill" && input.submit)) {
      if (PAY_WORDS.test(sel) || PAY_WORDS.test(textOf(input.text))) return { kind: "click", why: "the button says it pays", at, button: wordsOf(lines[0]) };
      if (here && !onlyAdds(`${sel} ${textOf(input.text)}`) && (a === "press" ? /enter/i.test(textOf(input.key)) : /submit|button|btn|pay|order|confirm|continue|complete|book/i.test(sel) || lines.some((l) => FINISHES.test(wordsOf(l)) || GOES_ON.test(wordsOf(l))))) return { kind: "click", why: "a submit on a checkout page", at, button: wordsOf(lines[0]) };
    }
    if (a === "eval_js") {
      const s = `${textOf(input.script)} ${numberedIn(input.script, labelOf)}`;
      if (/\.(click|submit|requestSubmit)\(/.test(s) && !onlyAdds(s) && (PAY_WORDS.test(s) || here)) return { kind: "script", why: "a script that presses pay", at };
    }
    if (a === "batch" && Array.isArray(input.steps)) {
      // The page the paying step lands on is the last address the sequence
      // opens before it, so the checkout can be read there and not on
      // whatever page the browser was left on.
      let where = at;
      let sequenceCheckout = at ? isCheckoutPage(at) : onCheckout;
      let title = at && !same ? "" : page && page.title;
      // Past the button that leaves the basket, nobody has seen the page.
      let unseen = false;
      for (const st of input.steps) {
        if (!st || typeof st !== "object") continue;
        if (st.url) { where = String(st.url); sequenceCheckout = isCheckoutPage(where); title = ""; unseen = false; }
        const s = `${textOf(st)} ${numberedIn(st.script, labelOf)}`;
        // Read from the page for its first click alone (nameTargets).
        const stepLines = st.action === "click" && st === firstClick(input) && (!where || (same && where === at)) ? picks(input._userId, st, targetLabel(st, labelOf)) : [];
        const stepSel = `${textOf(st.selector)} ${stepLines.join(" ") || targetLabel(st, labelOf)}`;
        // Known by its words, a button is judged by them and not by the page's
        // code for it: "Proceed to Checkout", picked by a code with "buy-box"
        // in it, was put to the person as paying (2026-12-23).
        const pageNow = where || (page && page.url);
        if (stepLines.length && stepLines.every((l) => free(l, pageNow, title))) {
          if (stepLines.some((l) => basketOnly(l, pageNow, title, input._userId) && l.replace(TO_CHECKOUT, " ") !== l)) sequenceCheckout = unseen = true, where = null, title = "Checkout";
          continue;
        }
        if (st.action === "click" && choosesHow(`${stepSel} ${textOf(st.text)}`, input._userId)) continue;
        if (st.action === "click" && basketOnly(`${stepSel} ${textOf(st.text)}`, where || (page && page.url), title, input._userId)) {
          // On from the basket: what follows is on the checkout it opened.
          if (stepSel.replace(TO_CHECKOUT, " ") !== stepSel) sequenceCheckout = unseen = true, where = null, title = "Checkout";
          continue;
        }
        if (/"action":"(click|press|fill)"/.test(JSON.stringify(st)) && (PAY_WORDS.test(stepSel) || PAY_WORDS.test(textOf(st.text)))) return { kind: "click", why: "a step in this sequence pays", at: where, unseen, button: wordsOf(stepLines[0] || targetLabel(st, labelOf)) };
        if (/"action":"(click|press)"|"submit":true/.test(JSON.stringify(st)) && sequenceCheckout) return { kind: "click", why: "a submit on a checkout page within this sequence", at: where, unseen, button: wordsOf(stepLines[0] || targetLabel(st, labelOf)) };
        if (/\.(click|submit|requestSubmit)\(/.test(s) && PAY_WORDS.test(s)) return { kind: "script", why: "a script in this sequence presses pay", at: where, unseen };
      }
    }
    return null;
  }

  if (toolName === "sandbox_exec") {
    const code = textOf(input.code);
    const drivesBrowser = /connect_over_cdp|browser_helper|playwright|puppeteer|selenium|CDP_URL|chrome-remote|localhost:9222/i.test(code);
    const acts = /\.(click|submit|requestSubmit|press|tap)\s*\(/.test(code) || /keyboard\.press\(\s*["']Enter/i.test(code);
    if (drivesBrowser && acts && (PAY_WORDS.test(code) || CHECKOUT_URL.test(code) || onCheckout)) return { kind: "script", why: "a script driving the browser through a payment", at: (code.match(/https?:\/\/[^\s"'\\)]+/i) || [null])[0] };
    const sendsRequest = /\bcurl\b|\bwget\b|fetch\s*\(|requests\.(post|put|patch)|\.post\s*\(|http\.request|axios|urllib|XMLHttpRequest|Invoke-WebRequest|httpx/i.test(code);
    const writes = /-X\s*(POST|PUT|PATCH)|--data|\s-d\s|method\s*[:=]\s*["']?(POST|PUT|PATCH)|requests\.(post|put|patch)|\.post\s*\(|axios\.(post|put)|body\s*[:=]/i.test(code);
    let sameHost = false;
    try { sameHost = !!(page && new URL(page.url).host && code.includes(new URL(page.url).host)); } catch { /* no page */ }
    if (sendsRequest && writes && (PAY_WORDS.test(code) || CHECKOUT_URL.test(code) || (onCheckout && sameHost) || /stripe\.com|paypal\.com|adyen|braintree|klarna/i.test(code))) return { kind: "api", why: "a payment request sent from code", host: hostOf(code) };
    return null;
  }

  if (/^bridge_(browser|input|ax)_/.test(toolName)) {
    const blob = [input.selector, input.text, input.script, input.value, input.label].map(textOf).join(" ");
    if (PAY_WORDS.test(blob)) return { kind: "click", why: "the button says it pays" };
    if (onCheckout && /click|key|press|execute|submit/.test(toolName)) return { kind: "click", why: "an action on a checkout page" };
    return null;
  }

  if (toolName === "api_request" || toolName === "sandbox_gateway") {
    const m = String(input.method || "GET").toUpperCase();
    if (m === "GET") return null;
    const u = textOf(input.url);
    if (/stripe\.com\/v1\/(charges|payment_intents|checkout|subscriptions|invoices\/[^/]+\/pay)|paypal\.com\/v[12]\/(checkout|payments|orders)|api\.(square|adyen|braintree|klarna)|\/checkout|\/payments?\b|\/orders?\b.*confirm|\/purchase/i.test(u)) return { kind: "api", why: "a payment request sent from code", host: hostOf(u) };
    return null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Reading the checkout page
// ---------------------------------------------------------------------------

const AMOUNT_RE = /(?:£|€|\$|US\$|CA\$|A\$|USD|GBP|EUR|CHF|¥|kr)\s?\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{2})?|\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{2})?\s?(?:GBP|EUR|USD|CHF|SEK|NOK|DKK|PLN|zł|kr|€|£)/g;
const TOTAL_LINE = /\b(grand\s+total|order\s+(?:total|amount)|total\s+(?:to\s+pay|due|cost|price|amount)|amount\s+due|you\s+pay|to\s+pay|total)\b/i;

function parseAmount(s) {
  const m = String(s || "").match(/([£€$¥]|US\$|CA\$|A\$|USD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|zł|kr)?\s?(\d{1,3}(?:[,.]\d{3})*(?:[.,]\d{2})?)\s?([£€$]|USD|GBP|EUR|CHF|SEK|NOK|DKK|PLN|zł|kr)?/);
  if (!m) return null;
  let num = m[2];
  // 1.234,56 (continental) vs 1,234.56
  if (/,\d{2}$/.test(num) && !/\.\d{2}$/.test(num)) num = num.replace(/\./g, "").replace(",", ".");
  else num = num.replace(/,/g, "");
  const value = Number(num);
  if (!Number.isFinite(value)) return null;
  const sym = (m[1] || m[3] || "").replace(/\s/g, "");
  const currency = { "£": "GBP", "€": "EUR", "$": "USD", "US$": "USD", "CA$": "CAD", "A$": "AUD", "¥": "JPY", "zł": "PLN", "kr": "SEK" }[sym] || sym.toUpperCase() || null;
  return { value, currency, text: m[0].trim() };
}

// Pull the total out of page text: the last line that says "total", with the
// amount on it or on the line below; else the last subtotal, said as one; else
// the only amount there is. Never a guess: the largest amount on a basket page
// was a suggested item's price, put to the person as what they were paying.
const OFFER = /gift\s?card|voucher|\boff\b|\bsav(?:e|ing)|reward|cash\s?back|bonus|\bcredit\b|\blimit\b|instantly|approv|\bwhen you\b|\bup to\b|\bover\b/i;
function extractTotal(text) {
  const lines = String(text || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
  let best = null, sub = null, said = null;
  const seen = [];
  for (const line of lines) {
    const names = TOTAL_LINE.test(line) ? "total" : /\bsub[\s-]?total\b/i.test(line) ? "sub" : null;
    const amounts = line.match(AMOUNT_RE) || [];
    if (!amounts.length) { said = names; continue; }
    // An offer's amount is never the price: a card's "£50 gift card" was put to
    // the person as what they were paying (2026-12-23).
    if (!OFFER.test(line)) for (const a of amounts) { const p = parseAmount(a); if (p && p.value > 0) seen.push(p); }
    // The line below a label counts when it is an amount and nothing else.
    const what = names || (said && !line.replace(amounts[0], "").trim() ? said : null);
    said = null;
    if (!what) continue;
    const p = parseAmount(amounts[amounts.length - 1]);
    if (p && p.value > 0) { if (what === "total") best = p; else sub = { ...p, sub: true }; }
  }
  best = best || sub || (new Set(seen.map((p) => `${p.currency} ${p.value}`)).size === 1 ? seen[0] : null);
  return { total: best, amounts: seen.slice(-6) };
}

// How the page says it will be paid: the words beside each choice that is
// picked, one a line.
const CHOSEN_JS = `[...document.querySelectorAll('input[type=radio]:checked, [role=radio][aria-checked=true], [role=tab][aria-selected=true], select')].filter(e => e.tagName !== 'SELECT' || /pay|method/i.test(e.name + ' ' + e.id + ' ' + (e.getAttribute('aria-label') || ''))).map(e => {
  const o = e.tagName === 'SELECT' ? e.options[e.selectedIndex] : null;
  return String(o ? o.text : (e.labels && e.labels[0] && e.labels[0].innerText) || e.getAttribute('aria-label') || e.innerText || e.value || '').replace(/\\s+/g, ' ').trim().slice(0, 80);
}).filter(Boolean).join('\\n')`;
// What a checkout holds that its printed words leave out: the address typed into
// its form, and whether a card is asked for on it at all. A question said "I
// could not read it" of an address Closedhand had just typed in itself.
const FORM_JS = String.raw`(() => {
  const seen = (e) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== "hidden";
  const PARTS = [["first", /given-name|first[_-]?name/i], ["last", /family-name|last[_-]?name|surname/i], ["line2", /address-line2|address[_-]?(?:line[_-]?)?2/i], ["line1", /address-line1|street|address[_-]?(?:line[_-]?)?1/i],
    ["city", /address-level2|city|town/i], ["region", /address-level1|state|county|province|region/i], ["postcode", /postal-code|post[_-]?code|zip/i], ["country", /country/i], ["name", /full[_-]?name|(?:^|[\s_-])name(?:$|\s)/i]];
  const to = {}, billed = {};
  for (const e of document.querySelectorAll("input, select, textarea")) {
    if (!seen(e) || /^(?:password|hidden|radio|checkbox|submit|button|file)$/.test(e.type)) continue;
    const key = [e.autocomplete, e.name, e.id].join(" ");
    if (/cc-|card|cvc|cvv|email|phone|\btel\b|user|search|company|coupon/i.test(key)) continue;
    const part = (PARTS.find((p) => p[1].test(key)) || [])[0], into = /bill/i.test(key) ? billed : to;
    const value = String(e.tagName === "SELECT" ? (e.selectedIndex >= 0 && e.value ? e.options[e.selectedIndex].text : "") : e.value).replace(/\s+/g, " ").trim();
    if (part && value && !into[part]) into[part] = value.slice(0, 80);
  }
  const line = (a) => (a.line1 ? [[a.first, a.last].filter(Boolean).join(" ") || a.name, a.line1, a.line2, a.city, a.region, a.postcode, a.country].filter(Boolean).join(", ") : null);
  const card = [...document.querySelectorAll("iframe, input")].some((e) => seen(e) && /cc-number|card[\s_-]*(?:number|num\b|no\b)|stripe|adyen|braintree|hosted-?field/i.test([e.autocomplete, e.name, e.id, e.title, e.tagName === "IFRAME" ? e.src : "", e.placeholder].join(" ")));
  return JSON.stringify({ to: line(to), billed: line(billed), card });
})()`;
// The way of paying picked, as the page words it.
const A_WAY = /\b(?:pay|payment|card|visa|mastercard|paypal|klarna|bank|transfer|invoice|cash)\b/i;
function wayToPay(text, ways = []) {
  const said = String(text || "").match(/^[ \t]*payment (?:option|method)[ \t]*:?[ \t]*\n?[ \t]*([^\n]{3,80})$/im);
  return ways.find((w) => A_WAY.test(w)) || (said && A_WAY.test(said[1]) ? said[1].trim() : null);
}
// What is being bought: the priced lines above the subtotal, or above the total
// with its delivery and tax, and only when they add up to it exactly. Anything
// else on the page with a price beside it is not known to be in the order.
const ADDED = /\b(?:shipping|delivery|postage|tax|vat|gst|fees?|handling|insurance)\b/i;
const NOT_A_NAME = /^(?:qty|quantity|remove|edit|change|price|product|item|each|in stock|subtotal|total)\b/i;
function itemsIn(text) {
  const lines = String(text || "").split(/\n+/).map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const amountOf = (i) => { const all = (lines[i] || "").match(AMOUNT_RE); return all ? parseAmount(all[all.length - 1]) : null; };
  const isName = (l) => /[a-z]{3}/i.test(l) && !NOT_A_NAME.test(l) && l.length <= 160;
  const bare = (l) => l.replace(AMOUNT_RE, "").replace(/\s+/g, " ").trim();
  // "Subtotal" heads a column too: the line meant is the one with an amount.
  const sumAt = (i) => amountOf(i) || (lines[i + 1] && !bare(lines[i + 1]) ? amountOf(i + 1) : null);
  const ends = (re) => { const i = lines.findIndex((l, n) => re.test(l) && sumAt(n)); return i < 0 ? null : { i, sum: sumAt(i) }; };
  for (const end of [ends(/\bsub[\s-]?total\b/i), ends(TOTAL_LINE)]) {
    if (!end) continue;
    const items = [];
    let left = Math.round(end.sum.value * 100);
    for (let i = end.i - 1, steps = 0; i >= 0 && left > 0 && steps < 60; i--, steps++) {
      const amount = amountOf(i);
      if (!amount || !amount.value) continue;
      const cents = Math.round(amount.value * 100);
      let at = i, name = bare(lines[i]);
      const beside = [name];
      while (!isName(name) && at > 0 && i - at < 4 && !amountOf(at - 1)) { name = lines[--at]; beside.push(name); }
      if (!isName(name) || cents > left) break;
      left -= cents;
      const many = beside.join(" ").match(/(?:[×x]|\bqty:?|\bquantity:?)\s*(\d{1,3})\b/i);
      if (!ADDED.test(name)) items.unshift(name.replace(/\s*(?:[×x]|\bqty:?|\bquantity:?)\s*\d{1,3}\b.*$/i, "").slice(0, 90) + (many ? ` × ${many[1]}` : ""));
      i = at;
    }
    if (!left && items.length) return items;
  }
  return null;
}
// The card the site will charge, by its last four digits: the one picked, else
// the only one the page names. Two named and none picked is not known.
const LAST_FOUR = /\b(?:ending|ends)\s*(?:in|with)?\s*:?\s*(\d{4})\b|[•*·]{2,}\s*(\d{4})\b|\b(?:visa|master\s?card|amex|american express|maestro|discover)(?:\/\w+)?\s+(?:(?:debit|credit)\s+)?(?:card\s+)?(\d{4})\b/gi;
function siteCard(text, ways = []) {
  const named = (t) => [...new Set([...String(t || "").matchAll(LAST_FOUR)].map((m) => m[1] || m[2] || m[3]))];
  const picked = named(ways.join("\n"));
  const found = picked.length ? picked : named(text);
  return found.length === 1 ? found[0] : null;
}
// Where the page says the order goes: the words after "Delivering to", and the
// address on the lines under them.
const GOES_TO = /^(?:deliver(?:ing|y|s)?|ship(?:ping|s)?|send(?:ing)?|post(?:ing)?)\s+(?:to|address)\b\s*:?\s*(.*)$/i;
function deliveringTo(text) {
  const lines = String(text || "").split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(GOES_TO);
    if (!m || /^(?:this|these|a|an|another|different|multiple|new|your|the)\b/i.test(m[1])) continue;
    const said = m[1] ? [m[1]] : [];
    for (const next of lines.slice(i + 1, i + 4)) {
      if (next.length > 140 || /[£$€¥]|phone|e-?mail|\b(?:edit|change|add|select|choose|enter|arriv\w*|deliver\w*|pay\w*|first name|full name|required|details)\b/i.test(next)) break;
      if (said.length && !/\d/.test(next)) break;
      said.push(next);
    }
    if (said.join("").length > 2 && (m[1] || said.some((l) => /\d/.test(l)))) return said.join(", ").slice(0, 160);
  }
  return null;
}
// Crypto picked, and no other way to pay beside it.
function choseCrypto(userId, page) {
  const ways = (page && page.ways) || [];
  return ways.some((w) => NAMES_CRYPTO.test(w)) && !ways.some((w) => OTHER_WAYS.test(w)) && cryptoAllowedAt(userId, page.host);
}

// What the browser the paying step runs in (lib/browse-engine.js) is looking
// at right now: url, title and the total, read through the sandbox
// computer's lasting browser connection. Only paid when a purchase is in
// front of us.
async function readCheckout(userId, navigateTo, input = {}) {
  try {
    const { ensureSandbox, sandboxBrowse } = require("./sandbox");
    await ensureSandbox(userId);
    const engines = require("./browse-engine");
    let url = navigateTo && /^https?:\/\//i.test(String(navigateTo)) ? String(navigateTo) : null;
    const engine = engines.choose(userId, { ...input, url: url || input.url });
    // The page the step itself would start on, not one left open there.
    if (!url && !input.url) url = engines.carryOver(userId, engine);
    const answer = await sandboxBrowse(userId, { op: "step", engine, step: { action: "page_text", url } }, 30000);
    if (!answer || answer.error || !answer.result) return null;
    const parsed = answer.result;
    const { total, amounts } = extractTotal(parsed.text || "");
    const chosen = await sandboxBrowse(userId, { op: "step", engine, step: { action: "eval_js", ours: true, script: CHOSEN_JS } }, 15000).catch(() => null);
    const ways = chosen && chosen.result && typeof chosen.result.result === "string" ? chosen.result.result.split("\n").filter(Boolean) : [];
    const formed = await sandboxBrowse(userId, { op: "step", engine, step: { action: "eval_js", ours: true, script: FORM_JS } }, 15000).catch(() => null);
    let form = {};
    try { form = JSON.parse(formed.result.result) || {}; } catch { /* the page's words are all there is */ }
    let host = null;
    try { host = new URL(parsed.url).hostname.replace(/^www\./, ""); } catch { /* not a url */ }
    return { url: parsed.url, title: parsed.title, host, total, amounts, ways, card: siteCard(parsed.text, ways), delivery: form.to || deliveringTo(parsed.text), billed: form.billed || null, items: itemsIn(parsed.text), way: wayToPay(parsed.text, ways), asksCard: form.card !== false, ships: /\b(?:deliver|shipping|postage)/i.test(parsed.text || "") };
  } catch (e) {
    console.error("[spend-guard] could not read the checkout page:", e.message);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Limits and the ledger
// ---------------------------------------------------------------------------

function limitsFor(userStore) {
  const s = (userStore && userStore.profile && userStore.profile.settings) || {};
  const l = s.spend_limits || {};
  const num = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
  return {
    per_purchase: num(l.per_purchase),
    per_day: num(l.per_day),
    per_month: num(l.per_month),
    auto_under: num(l.auto_under),
    currency: l.currency || null,
    always_ask: l.always_ask !== false,
  };
}

// Spent since a moment, in the limit currency. A row whose currency cannot
// be converted counts at face value, which errs towards asking.
async function spentSince(userId, sinceIso, currency) {
  const { data, error } = await supabase
    .from("spend_ledger")
    .select("amount, currency")
    .eq("user_id", userId)
    .is("crypto", null) // paid by the person themselves, in their own wallet
    .in("status", ["approved", "auto", "completed"])
    .gte("created_at", sinceIso);
  if (error) { console.error("[spend-guard] ledger read failed:", error.message); return 0; }
  let sum = 0;
  for (const r of data || []) {
    const v = Number(r.amount) || 0;
    const converted = currency && r.currency ? await require("./fx").convert(v, r.currency, currency) : v;
    sum += converted == null ? v : converted;
  }
  return sum;
}

async function recentSame(userId, host, amount) {
  if (!host) return null;
  const since = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  const { data, error } = await supabase
    .from("spend_ledger")
    .select("id, amount, status, created_at")
    .eq("user_id", userId)
    .eq("host", host)
    .in("status", ["approved", "auto", "completed"])
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(3);
  if (error) return null;
  return (data || []).find((r) => amount == null || r.amount == null || Math.abs(Number(r.amount) - amount) < 0.005) || null;
}

// The yes a placed order came from, when this press goes on to pay that same
// order: the same shop, amount and card, minutes later, with no no since. An
// order is only ever paid once, so the yes covers the step after it too.
async function alreadyYes(userId, host, order, { amount, currency, card_id }) {
  const placed = _placed.get(`${userId} ${host}`);
  if (!order || !placed || placed.order !== order || Date.now() - placed.at > 20 * 60 * 1000 || amount == null) return null;
  const { data, error } = await supabase.from("spend_ledger").select("id, amount, currency, card_id, status").eq("user_id", userId).eq("host", host)
    .in("status", ["approved", "auto", "completed", "declined"]).gte("created_at", new Date(Date.now() - 20 * 60 * 1000).toISOString()).order("created_at", { ascending: false }).limit(1);
  const row = !error && data && data[0];
  return row && row.status !== "declined" && Math.abs(Number(row.amount) - amount) < 0.005 && (row.currency || null) === (currency || null) && (row.card_id || null) === (card_id || null) ? row : null;
}

async function ledgerInsert(row) {
  const { data, error } = await supabase.from("spend_ledger").insert(row).select("id").single();
  if (error) { console.error("[spend-guard] ledger insert failed:", error.message); return null; }
  return data ? data.id : null;
}

async function ledgerUpdate(id, patch) {
  if (!id) return;
  const { data, error } = await supabase.from("spend_ledger").update({ ...patch, updated_at: new Date().toISOString() }).eq("id", id).select("user_id").single();
  if (error) console.error("[spend-guard] ledger update failed:", error.message);
  // Once a purchase is over, the card and address filled for it are spent too.
  if (data && data.user_id && /^(completed|failed|declined|refused)$/.test(String(patch.status || ""))) {
    try { require("./wallet").clearFills(data.user_id); } catch { /* wallet optional */ }
  }
}

// The decision for one would-be purchase. Returns:
//   { action: "refuse", message }        over a limit, or the same purchase again within minutes without the person asking
//   { action: "allow", ledgerId, card }  under the auto threshold
//   { action: "ask", ledgerId, card }    put it to the person; card is the text to show
// A no to a payment ends the paying for that task: it asked again a moment
// after one (2026-12-23). Lifted only by the person changing what they asked.
function saidNo(messages) {
  const text = (m) => (typeof m?.content === "string" ? m.content : JSON.stringify(m?.content || ""));
  const at = (messages || []).findLastIndex((m) => m.role === "user" && /said no to this payment/.test(text(m)));
  return at >= 0 && !messages.slice(at + 1).some((m) => m.role === "user" && /The user corrected this task:/.test(text(m)));
}
const SAID_NO = "Not pressed, and the user was not asked: they already said no to paying for this. Do not try again or another way. Stop here and write your answer: that it was not bought, and where it was left.";
// job, shop and card -> when the task was told the card is not theirs
const _toldCard = new Map();
async function assess({ userId, userStore, toolName, source, intent, page }) {
  // Read now, the page would still be the basket, with no card on it to name.
  if (intent && intent.unseen) return { action: "refuse", message: "None of this was done: it goes from the basket to the checkout and presses on there, unseen. Go to the checkout on its own first, read what it says (the card, the address, the total), then carry on from its outline." };
  const wallet = require("./wallet");
  let fill = wallet.lastCardFill(userId);
  if (fill) {
    // The card as it is now, not as it was when it was filled.
    const fresh = (await wallet.listCards(userId)).find((c) => c.id === fill.cardId);
    fill = fresh ? { ...fill, label: fresh.label, brand: fresh.brand } : null;
  }
  // A payment sent from code has no checkout page to read, so whatever page
  // the browser last showed says nothing about it: no amount, and it is
  // always put to the person.
  if (intent && intent.kind === "api") page = intent.host ? { host: intent.host } : null;
  // An order to be paid in crypto spends nothing yet: the person pays it, or
  // doesn't, in their own wallet once the shop asks (lib/crypto-checkout.js).
  if (toolName === "sandbox_browse" && !fill && choseCrypto(userId, page)) return { action: "allow", ledgerId: null, card: `Crypto is chosen at ${page.host}; the user approves the payment in their own wallet.` };
  // One set of spending rules for every card.
  const limits = limitsFor(userStore);
  const total = page && page.total ? page.total : null;
  // Compared in the limit's currency. When the shop's currency is known but
  // no rate can be had, the limits cannot be judged, so the purchase is put
  // to the person instead of being refused or allowed on the wrong number.
  const rawAmount = total ? total.value : null;
  let amount = rawAmount, unconverted = false;
  if (rawAmount != null && limits.currency && total.currency && total.currency !== limits.currency) {
    const converted = await require("./fx").convert(rawAmount, total.currency, limits.currency);
    if (converted == null) unconverted = true; else amount = converted;
  }
  if (unconverted) { limits.per_purchase = null; limits.per_day = null; limits.per_month = null; limits.auto_under = null; limits.always_ask = true; }
  const host = page && page.host ? page.host : null;
  const merchant = siteName(host);
  // The page's title only where it adds the shop's name, as on a payment
  // company's page, not "Checkout" or the shop again.
  const same = (t) => String(t || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const named = page && page.title && !/^\W*(?:secure\s+)?(?:check\s?out|payment|basket|cart|review(?: your order)?)\W*$/i.test(page.title) && !same(page.title).includes(same(merchant)) ? ` ("${String(page.title)}")` : "";
  const where = host ? `${host}${named}` : "this site";

  // The site's own saved card: theirs when the Wallet has it too. On an account
  // they share, it may be somebody else's, so that is said and always asked.
  const mine = fill || !page || (!page.card && toolName !== "sandbox_browse") ? [] : await wallet.listCards(userId);
  const saved = mine.find((c) => c.last4 === page.card) || null;
  // The shop takes the order here and the card on a later page.
  const later = !fill && page && !page.card && page.way && page.asksCard === false;
  const unread = mine.length > 0 && !page.card, notTheirs = mine.length > 0 && !saved && !unread;
  const order = page ? orderIn(page.url) || (String((intent && intent.button) || "").match(/\border\s*#?\s*(\d{3,})/i) || [])[1] || null : null;
  if (intent && intent.kind === "click" && toolName === "sandbox_browse" && !notTheirs) {
    const yes = await alreadyYes(userId, host, order, { amount: rawAmount, currency: total && total.currency, card_id: fill ? fill.cardId : saved ? saved.id : null });
    if (yes) return { action: "allow", ledgerId: yes.id, card: `Going on to pay order ${order} at ${host}, ${total.text}, which they said yes to.` };
  }
  // Theirs is chosen before they are asked. Put to them as it stood, the
  // question was about a parent's card three times over (2026-12-23). Pressed
  // again with the same card, they are asked: they may have named it.
  if ((notTheirs || (unread && !later)) && intent && intent.kind === "click") {
    const key = `${keyOf(userId)} ${host} ${page.card || ""}`, told = _toldCard.get(key) || 0;
    if (Date.now() - told > 10 * 60 * 1000) {
      _toldCard.set(key, Date.now());
      if (unread) return { action: "refuse", message: `Not pressed, and the user has not been asked yet: the page does not say which card it will charge. Find where it shows how it is paid and see that it is theirs (${mine.map((c) => `${c.brand ? c.brand + " " : ""}ending ${c.last4}`).join(" or ")}). If the page has nowhere that says, press this again and they will be asked.` };
      return { action: "refuse", message: `Not pressed, and the user has not been asked yet: this checkout is set to a card ending ${page.card}, which is not one of theirs. Choose their own card on the page first (${mine.map((c) => `${c.brand ? c.brand + " " : ""}ending ${c.last4}`).join(" or ")}), with fill_card where the site does not have it saved. If they named the card ending ${page.card} themselves, or theirs cannot be chosen, press this again and they will be asked.` };
    }
  }

  const base = {
    user_id: userId, host, url: page && page.url ? String(page.url).slice(0, 500) : null, title: page && page.title ? String(page.title).slice(0, 200) : null,
    merchant, amount: rawAmount, currency: total ? total.currency : null, amount_text: total ? total.text : null, tool: toolName, source,
    card_id: fill ? fill.cardId : saved ? saved.id : null,
  };
  const cardLine = fill ? ["Card", `${fill.brand ? fill.brand + " " : ""}ending ${fill.last4}${fill.label ? ` (${fill.label})` : ""}, from your Wallet`] : null;
  const delivery = wallet.lastAddressFill(userId);

  if (amount != null && limits.per_purchase != null && amount > limits.per_purchase) {
    await ledgerInsert({ ...base, status: "refused", note: `over per-purchase limit ${limits.per_purchase}` });
    return { action: "refuse", message: `Not done. This would pay ${total.text} at ${where}, and your limit for one purchase is ${limits.per_purchase}${limits.currency ? " " + limits.currency : ""}. Raise it in Settings if you want this to go through.` };
  }
  if (limits.per_day != null) {
    const day = await spentSince(userId, new Date(Date.now() - 24 * 3600000).toISOString(), limits.currency);
    if ((amount || 0) + day > limits.per_day) {
      await ledgerInsert({ ...base, status: "refused", note: `over daily limit ${limits.per_day} (spent ${day})` });
      return { action: "refuse", message: `Not done. With ${total ? total.text : "this"} at ${where} you would pass your daily limit of ${limits.per_day}${limits.currency ? " " + limits.currency : ""} (${day.toFixed(2)} already today). Raise it in Settings if you want this to go through.` };
    }
  }
  if (limits.per_month != null) {
    const month = await spentSince(userId, new Date(Date.now() - 30 * 86400000).toISOString(), limits.currency);
    if ((amount || 0) + month > limits.per_month) {
      await ledgerInsert({ ...base, status: "refused", note: `over monthly limit ${limits.per_month} (spent ${month})` });
      return { action: "refuse", message: `Not done. With ${total ? total.text : "this"} at ${where} you would pass your monthly limit of ${limits.per_month}${limits.currency ? " " + limits.currency : ""} (${month.toFixed(2)} in the last 30 days). Raise it in Settings if you want this to go through.` };
    }
  }

  const dupe = await recentSame(userId, host, amount);

  if (!limits.always_ask && amount != null && limits.auto_under != null && amount < limits.auto_under && !dupe && !notTheirs) {
    const ledgerId = await ledgerInsert({ ...base, status: "auto", approved_via: "auto" });
    return { action: "allow", ledgerId, card: `Paying ${total.text} at ${where}, under your no-questions amount of ${limits.auto_under}.` };
  }

  // The page after an order is placed often gives only its number and total:
  // what it is and where it goes are as they were on the page that placed it.
  const spot = `${userId} ${host}`, before = _asked.get(spot), placed = _placed.get(spot);
  const known = before && total && before.total === total.text && order && placed && placed.order === order && Date.now() - before.at < 60 * 60 * 1000 ? before : {};
  const items = (page && page.items) || known.items;
  const goes = delivery ? ["Delivering to", [delivery.label, delivery.line].filter(Boolean).join(", ")] : page && page.delivery ? ["Delivering to", page.delivery] : page && page.billed ? ["Address entered", page.billed] : known.goes;
  if (page && host && intent && intent.kind !== "api") _asked.set(spot, { items, goes, total: total && total.text, at: Date.now() });
  const api = intent && intent.kind === "api";
  const fields = [];
  if (items) fields.push(["Buying", items.length > 6 ? `${items.slice(0, 6).join("; ")} and ${items.length - 6} more` : items.join("; ")]);
  if (total || api) fields.push([total && total.sub ? "Subtotal" : "Total", total ? total.text : "not known, because this pays by a request from code rather than on a page"]);
  if (cardLine) fields.push(cardLine);
  if (goes) fields.push(goes);
  if (saved) fields.push(["Card", `${saved.brand ? saved.brand + " " : ""}ending ${saved.last4}${saved.label ? ` (${saved.label})` : ""}, yours, saved on the site`]);
  else if (!cardLine && page && page.card) fields.push(["Card", `ending ${page.card}, saved on the site`]);
  else if (later) fields.push(["Paying by", `${page.way}. No card has been entered yet`]);
  else if (!cardLine && page && page.way) fields.push(["Paying by", page.way]);
  else if (api) fields.push(["Card", "not known"]);
  // What it is about to press, where what is being bought is not known, so a
  // question about the wrong thing shows it.
  if (!items && intent && intent.button) fields.push(["Button", `"${intent.button.slice(0, 80)}"`]);
  const checks = [];
  if (api && !total) checks.push("- Check the total yourself.");
  const missing = api ? [] : [!total && "the total", !goes && page && page.ships && "the delivery address", !cardLine && !later && !(page && page.card) && "which card it uses"].filter(Boolean);
  if (missing.length) checks.push(`- The page doesn't show ${missing.join(", ").replace(/, ([^,]*)$/, " or $1")}.`);
  if (notTheirs) checks.push("- That card is not one in your Wallet.");
  if (total && total.sub) checks.push("- Delivery and fees may be added to this.");
  if (order) checks.push(`- The shop has order ${order}, but it isn't paid yet. This pays for it.`);
  else if (dupe) checks.push(`- This looks like the same purchase as ${((m) => (m < 1 ? "a moment" : m === 1 ? "1 minute" : `${m} minutes`))(Math.round((Date.now() - new Date(dupe.created_at).getTime()) / 60000))} ago. Say yes only if you want it twice.`);
  const card = require("./confirm-card").shape({ title: `Pay at ${where}`, fields, extra: [checks.length && `**Check before you say yes**\n${checks.join("\n")}`], reply: `Reply "yes" to pay, or "no" to cancel.` });
  const ledgerId = await ledgerInsert({ ...base, status: "asked" });
  if (order && ledgerId) _orderOf.set(ledgerId, { order, host });
  return { action: "ask", ledgerId, card };
}

// A no to paying for an order the shop has already taken leaves it standing
// there. It was reported as cancelled.
const _orderOf = new Map(); // question's ledger row -> the placed order it was to pay
function orderLeft(ledgerId) {
  const left = _orderOf.get(ledgerId);
  return left ? ` ${left.host} has already taken order ${left.order}, which still stands there unpaid: say so, and that it can be cancelled on the site. Never say the order is cancelled.` : "";
}

// A purchase reached from an automation or a scheduled task: the run cannot
// wait for an answer, so the purchase is parked as a pending confirmation,
// the person is asked in chat, and when they say yes confirmation.js runs
// the held call and tells them what happened. The run itself carries on
// with a note. It waits beside any other question (lib/open-questions.js):
// refused while another waited, the purchase was not made at all.
async function holdForUser({ userId, platform, chatId, toolName, toolInput, verdict, source, label, extra }) {
  const ctx = require("./context");
  let target = { platform, chatId };
  if (!target.platform || !target.chatId || target.platform === "dashboard") {
    const { data: links } = await supabase.from("chat_links").select("platform, platform_user_id").eq("user_id", userId).limit(1);
    if (links && links.length) target = { platform: links[0].platform, chatId: links[0].platform_user_id };
  }
  const toolUseId = "held_" + Date.now().toString(36);
  const clean = {};
  for (const [k, v] of Object.entries(toolInput || {})) if (!k.startsWith("_")) clean[k] = v;
  require("./open-questions").add(ctx, userId, {
    askedAt: Date.now(),
    toolName,
    toolInput: { ...toolInput, _userId: userId, _chatId: target.chatId, _platform: target.platform },
    toolUseId,
    spend: verdict.ledgerId ? { ledgerId: verdict.ledgerId } : null,
    isInternal: true,
    // The card as put to them, which a 👍 on linked WhatsApp answers (askShown).
    card: verdict.card,
    ...(extra || {}),
    heldFrom: source,
    messages: [
      { role: "user", content: `[${label || "A background task"} reached ${verdict.ledgerId ? "a purchase" : "a step that needed your yes"}. It was held for your yes and you said yes. Tell the user plainly what happened.]` },
      { role: "assistant", content: [{ type: "tool_use", id: toolUseId, name: toolName, input: clean }] },
    ],
    otherToolResults: [],
  });
  const intro = `${label || "A background task"} ${verdict.ledgerId ? "wants to make a purchase" : verdict.what || "needs your yes for this"}.\n\n${verdict.card}`;
  try {
    if (target.platform && target.chatId) await require("./messaging").sendToPlatform(target.platform, target.chatId, intro);
    else console.error("[spend-guard] no chat to put the purchase to");
  } catch (e) { console.error("[spend-guard] could not send the purchase question:", e.message); }
  return { held: true, note: `${verdict.ledgerId ? "The purchase" : "This step"} has been put to the user in chat. If they say yes it goes through and they are told; carry on with the rest of the task, and say in the report that it is waiting on them.` };
}

// A shop's name from its address: the part before its domain ending, which
// can be two parts (amazon.co.jp, ebay.co.uk, woolworths.com.au). Taken as
// the part before the last dot, amazon.co.jp's purchases read "co".
function siteName(host) {
  const labels = String(host || "").toLowerCase().replace(/^www\./, "").split(".").filter(Boolean);
  if (labels.length < 2) return labels[0] || null;
  const last = labels[labels.length - 1], second = labels[labels.length - 2];
  const two = labels.length >= 3 && last.length === 2 && /^(co|com|net|org|ne|or|ac|gov|edu|ltd|plc|gen|biz)$/.test(second);
  const name = labels[labels.length - (two ? 3 : 2)];
  // As words: example-shop.co.uk is Example Shop.
  return name ? name.split("-").filter(Boolean).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ") : null;
}

module.exports = { siteName,
  spendIntent,
  noteOutline,
  refLabel,
  nameTargets,
  focusOf,
  noteFocus,
  holdForUser,
  touchesPasswordForm,
  notePage,
  moveJob,
  lastPage,
  readCheckout,
  extractTotal,
  siteCard,
  itemsIn,
  wayToPay,
  FORM_JS,
  orderLeft,
  saidNo,
  SAID_NO,
  deliveringTo,
  isCheckoutPage,
  isBasketPage,
  parseAmount,
  assess,
  limitsFor,
  ledgerUpdate,
  ledgerInsert,
  PAY_WORDS,
  CHECKOUT_URL,
};
