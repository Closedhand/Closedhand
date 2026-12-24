// lib/redirect-cookies.js: the cookies a site sets on the way to a file, for
// that one request and no longer.
//
// A shared drive's link answers with a cookie and the address to go to next,
// and turns away whoever arrives there without it. A document someone shared
// was answered HTTP 401, and the job went looking for a download button for
// twenty steps and then asked the person to sign in (2026-12-24). Each cookie
// goes back only to the site that set it, as a browser would.
function jar() {
  const kept = new Map(); // "domain name" -> { domain, exact, pair }
  const hostOf = (url) => new URL(url).hostname.toLowerCase();
  return {
    take(setCookie, url) {
      const host = hostOf(url);
      for (const line of [].concat(setCookie || [])) {
        const [pair, ...rest] = String(line).split(";").map((s) => s.trim());
        const name = pair.split("=")[0];
        if (!name || !pair.includes("=")) continue;
        const said = (rest.find((a) => /^domain=/i.test(a)) || "").slice(7).replace(/^\./, "").toLowerCase();
        // A site may name its own domain, never another's or a whole ending like "com".
        if (said && said !== host && !(host.endsWith("." + said) && said.includes("."))) continue;
        const domain = said || host;
        kept.set(`${domain} ${name}`, { domain, exact: !said, pair, secure: rest.some((a) => /^secure$/i.test(a)) });
      }
    },
    for(url) {
      const host = hostOf(url), safe = /^https:/i.test(url);
      return [...kept.values()].filter((c) => (host === c.domain || (!c.exact && host.endsWith("." + c.domain))) && (safe || !c.secure)).map((c) => c.pair).join("; ");
    },
  };
}
module.exports = { jar };
