// The JSON in an LLM's reply, as text ready for JSON.parse: the reply itself
// when it is JSON, else the JSON inside a code fence, else the stretch from
// its first bracket to its last. A model that put a sentence before or after
// the JSON had a whole bookings pass thrown away as "did not parse" (setup
// run, 2026-12-07); every reader of a model's JSON comes through here.
function jsonText(reply) {
  const text = String(reply || "").trim();
  const candidates = [text];
  const fenced = text.match(/```(?:json)?\s*\n?([\s\S]*?)\n?\s*```/);
  if (fenced) candidates.push(fenced[1].trim());
  // The bracket that opens first holds the rest: an object's own lists are
  // inside it, and a list's objects inside the list.
  const spans = [["[", "]"], ["{", "}"]].map(([open, close]) => [text.indexOf(open), text.lastIndexOf(close)])
    .filter(([from, to]) => from >= 0 && to > from).sort((a, b) => a[0] - b[0]);
  for (const [from, to] of spans) candidates.push(text.slice(from, to + 1));
  for (const c of candidates) {
    try { JSON.parse(c); return c; } catch (_) { /* the next reading */ }
  }
  // None parses: the reply without a fence, so the caller's own parse fails
  // and says so as before.
  return text.replace(/^```(?:json)?\s*\n?/, "").replace(/\n?\s*```$/, "");
}

module.exports = { jsonText };
