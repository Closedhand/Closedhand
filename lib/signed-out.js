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
  const where = found.sign_in_at ? `at ${found.sign_in_at}` : "on the Sandbox tab of the web chat";
  return `${text.trim()}\n\n[[next]]\n\nYou're signed out of ${found.site} on Closedhand's sandbox computer. Sign in there ${where} and I can read it.`;
}

module.exports = { foundIn, withSignInLine };
