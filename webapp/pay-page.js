// webapp/pay-page.js: a shop's crypto payment request as a page, at /pay/<id>
// (lib/crypto-checkout.js makes it). Chat apps open only web links, so this is
// the step between a message on a phone and the wallet on it. It holds what
// the chat said and nothing that can pay: the person approves in their wallet.

const fs = require("fs");
const path = require("path");

const esc = (t) => String(t == null ? "" : t).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
// Only a wallet's own link is ever put on the button.
const WALLET = /^(bitcoin|lightning|ethereum|litecoin|dogecoin|tron|solana|monero):[^\s"'<>]+$/i;
const LATE_MS = 60 * 1000;

function payHtml(row, { now = Date.now() } = {}) {
  const view = fs.readFileSync(path.join(__dirname, "views", "pay.html"), "utf8");
  const c = row && row.crypto;
  const fill = (title, lede, request = "") => view.replace(/__TITLE__/g, () => esc(title)).replace("__LEDE__", () => esc(lede)).replace("__REQUEST__", () => request);
  if (!c) return fill("This request isn\u2019t here", "It may be for a different Closedhand.");
  const shop = c.shop || "the shop";
  if (row.status === "completed") return fill(`Paid ${c.amount} ${c.coin} to ${shop}`, "The shop has seen your payment.");
  if (row.status !== "asked" || (c.expires_at && now > Date.parse(c.expires_at) + LATE_MS)) {
    return fill("This request has run out", `Don\u2019t pay it now. Ask Closedhand for a new one from ${shop}.`);
  }
  const fiat = row.amount_text && row.amount_text.includes(" (") ? row.amount_text.split(" (")[0] : null;
  const facts = [["Total", fiat], ["Network", c.network], ["Taken by", c.through], ["Address", c.address]].filter(([, v]) => v)
    .map(([k, v]) => `<div><dt>${k}</dt><dd${k === "Address" ? ' class="address" id="address"' : ""}>${esc(v)}</dd></div>`).join("");
  const open = WALLET.test(c.uri || "") ? `<a class="cta" href="${esc(c.uri)}">Open in your wallet</a>` : "";
  return fill(`Pay ${c.amount} ${c.coin} to ${shop}`, "Check the shop and the amount before you approve: crypto payments can\u2019t be undone.",
    `<dl>${facts}</dl><div class="do">${open}<button type="button" class="btn-quiet" id="copy">Copy address</button></div>
    <p class="after">Closedhand tells you in chat once the payment shows.</p>`);
}

module.exports = { payHtml };
