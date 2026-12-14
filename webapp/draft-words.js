// lib/draft-words.js (vendored as webapp/draft-words.js, kept byte-identical
// by scripts/check-vendored-identical.js): a draft's own wording apart from
// the earlier email a reply carries under it. The review page folds that
// earlier email away (webapp/draft-page.js); a draft's card in the chat
// shows only the own words (lib/draft-review.js).
function split(body) {
  const lines = String(body || "").replace(/\r\n/g, "\n").split("\n");
  let at = lines.findIndex((l, i) => /^On .{3,300} wrote:\s*$/.test(l.trim()) || /^-{2,}\s*Original Message\s*-{2,}\s*$/i.test(l.trim())
    || (/^>/.test(l) && lines.slice(i).every((x) => /^>/.test(x) || !x.trim())));
  if (at < 0) at = lines.length;
  return { own: lines.slice(0, at).join("\n").trim(), earlier: lines.slice(at).map((l) => l.replace(/^(>\s?)+/, "")).join("\n").trim() };
}

module.exports = { split };
