// lib/signed-out.js: a reply that could not read something on a site the
// person is signed out of says so, with where to sign in.
//
// A site had signed the person out on the sandbox computer. A reply opened its
// help pages, saw only a "Sign in" link, searched their mail instead and said
// their helpdesk thread there could not be read, when signing in was all it
// needed. Told the site was signed out, the LLM went on searching
// elsewhere every time (measured: 0 of 5, with or without the note), so code
// adds the line: from the browse results this reply saw (sandbox_browse's
// signed_out, lib/sign-in-wall.js), when the reply says it could not read,
// see or open something and does not already ask them to sign in.

const CANT = /\b(?:can(?:'|’|no)?t|could(?:n'|n’|\s+no)t|unable to|not able to)\b[^.\n]{0,60}?\b(?:read|see|open|access|get (?:at|to|into)|reach|check|view)\b/i;
const ASKS = /\bsign(?:ed)? (?:back )?in\b|\blog(?:ged)? (?:back )?in\b/i;

// Words that ask the person to sign in ("Sign in on the sandbox computer",
// "log back in"), not ones that say someone is signed in.
const ASKS_TO_SIGN_IN = /\b(?:sign|log) (?:back )?in\b/i;
const asksToSignIn = (text) => ASKS_TO_SIGN_IN.test(String(text || ""));

// The last signed-out site among a turn's tool results, or null.
function foundIn(messages) {
  let found = null;
  for (const m of Array.isArray(messages) ? messages : []) {
    for (const b of Array.isArray(m && m.content) ? m.content : []) {
      if (!b || b.type !== "tool_result" || typeof b.content !== "string" || !b.content.includes('"signed_out"')) continue;
      try { const r = JSON.parse(b.content); if (r && r.signed_out && r.signed_out.site) found = r.signed_out; } catch { /* not a browse result */ }
    }
  }
  return found;
}

function withSignInLine(reply, found) {
  const text = String(reply || "");
  if (!found || !found.site || !CANT.test(text) || ASKS.test(text)) return reply;
  const where = found.sign_in_at ? `at ${found.sign_in_at}` : "(the cube at the top of the web chat)";
  return `${text.trim()}\n\n[[next]]\n\nYou're signed out of ${found.site} on Closedhand's sandbox computer. Sign in there ${where} and I can read it.`;
}

// A reply that sends the person to the sandbox computer carries its link, the
// first time it names it, whatever words the LLM chose. "Sign in once on the
// Sandbox tab in the web chat" went with no link to it, and the person had to
// find it themselves (report 76615f03, 2026-12-07). Only words that send them
// there: one that says what was done on it needs no link. link: its address,
// or undefined to look it up (none without a public address).
// It is the web chat's, never the dashboard's: a link the LLM made to
// "/dashboard#sandbox" opened the dashboard at its first tab (report
// ea276567), so it goes to its own address. The web chat reads the same words
// to open it beside the conversation (SENDS_TO_SANDBOX in index.html).
const DASHBOARD_SANDBOX = /(?:https?:\/\/[^\s()<>\]]+)?\/dashboard#(?:sandbox|computers)\b/gi;
const SENDS_TO_SANDBOX = /\b(?:sign|log) (?:back )?in\b[^.\n]*\bsandbox (?:computer|tab)\b|\bsandbox (?:computer|tab)\b[^.\n]*\b(?:sign|log) (?:back )?in\b|\b(?:open|go to) (?:(?:the|my|closedhand['\u2019]s) )?sandbox (?:computer|tab)\b/i;
async function withSandboxLink(reply, link) {
  const text = String(reply || "");
  const wrong = DASHBOARD_SANDBOX.test(text);
  DASHBOARD_SANDBOX.lastIndex = 0;
  const sends = SENDS_TO_SANDBOX.exec(text);
  if (!wrong && (!sends || /#sandbox\b/i.test(text))) return reply;
  const at = link !== undefined ? link : await require("./sign-in-wall").computersLink();
  if (wrong) return text.replace(DASHBOARD_SANDBOX, at || "/#sandbox");
  if (!at) return reply;
  return text.slice(0, sends.index) + text.slice(sends.index).replace(/\bsandbox (?:computer|tab)\b(?:['\u2019]s browser)?/i, (m) => `${m} (${at})`);
}

module.exports = { foundIn, asksToSignIn, withSignInLine, withSandboxLink };
