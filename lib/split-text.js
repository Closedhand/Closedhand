// lib/split-text.js: a message longer than a chat app takes, in pieces it
// does, each ending where a person would stop: at a paragraph, else a line,
// else a sentence, else a word. Cut at the limit, a long answer once broke
// off in the middle of a word and carried on in the next message.
const ENDS = [/\n[ \t]*\n/g, /\n/g, /[.!?…]["')\]]*\s|[。！？]/g, /\s/g];

function splitText(text, max) {
  const out = [];
  let rest = String(text == null ? "" : text);
  while (rest.length > max) {
    const room = rest.slice(0, max);
    let cut = 0;
    for (const end of ENDS) {
      let at = 0;
      for (const m of room.matchAll(end)) at = m.index + m[0].length;
      // Not so early that most of the room goes unused.
      if (at > max / 3) { cut = at; break; }
    }
    // Nowhere to stop: at the limit, never inside a character.
    if (!cut) cut = /[\uD800-\uDBFF]$/.test(room) ? max - 1 : max;
    out.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).replace(/^\s*\n|^ +/, "");
  }
  if (rest.trim() || !out.length) out.push(rest);
  return out.filter((p) => p.trim() || out.length === 1);
}

module.exports = { splitText };
