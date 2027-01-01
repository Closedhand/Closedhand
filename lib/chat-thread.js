// lib/chat-thread.js: what a chat message is about, for whatever reads one
// on its own (Pulse's noticing, its writer and the check on what it sends).
//
// A dad's "I think it was the plastic bowl" answered a sister who had asked
// about her jar half an hour before. Shown alone, beside a photo the person
// had posted days earlier of other missing parts, it was told as the two of
// them hunting for different things: noticing tied it to what it resembled,
// the writer repeated that with the chat in front of it, and the check let
// half of them go. Told only in words how a reply finds its
// subject, noticing and the writer still got it wrong, so code says beside each
// message which one it follows, and all three read the rule.

const WHAT_IT_ANSWERS = "What a chat message is about comes from the message it replies to or, failing that, what was said just before it in that chat, whoever said it: never an earlier message it only resembles. People also talk on the phone and in person and pick it up in a chat, so a message that fits nothing shown most likely continues something said elsewhere: that is no mix-up, contradiction or gap to point out. In a group, \"you\" and \"you both\" are the ones being answered, and a message there waits on the person only when it names them or answers something they wrote: friends settling plans between themselves are not waiting on them, however long they have been silent there.";

// How long a gap still reads as one conversation: past it, what came before is
// shown as earlier, not as what the message follows.
const SAME_TALK = 12 * 3600000, CLIP = 160;
const at = (r) => Date.parse(r?.data?.date || r?.received_at || "") || 0;
const clip = (s) => { const t = String(s || "").replace(/\s+/g, " ").trim(); return t.length > CLIP ? t.slice(0, CLIP - 1).replace(/[\uD800-\uDBFF]$/, "") + "…" : t; };
const REPLY = /^\[(?:replying to|reacted|took back)/;

// In a group, who is talking: the ones who wrote in the run of messages a
// message belongs to. Two friends fixing a time read as asking the person too
// ("would an early one work for you both?") until it was said that they had
// taken no part. Nothing when they had, or when it answers them by name.
const PAUSE = 3 * 3600000;
function talkNote(r, said) {
  if (!String(r.data.chat).endsWith("@g.us") || /^\[replying to a message from me:/.test(r.data.text || "")) return "";
  // Both ways from it: the question that opened the talk was answered too.
  const who = new Set([r.data.sender]), others = said.filter((m) => m.external_id !== r.external_id && m.data?.sender).sort((a, b) => at(a) - at(b));
  for (const run of [others.filter((m) => at(m) <= at(r)).reverse(), others.filter((m) => at(m) > at(r))]) {
    let last = at(r);
    for (const m of run) {
      if (Math.abs(at(m) - last) > PAUSE) break;
      who.add(m.data.sender);
      last = at(m);
    }
  }
  if (who.has("me")) return "";
  // Who else is there, so "you both" can be someone other than the person.
  const there = [...new Set(others.map((m) => m.data.sender))].filter((n) => n !== "me" && !who.has(n)).slice(-6);
  const also = there.length ? `also in this group: ${there.join(", ")}` : "";
  if (who.size < 2) return also;
  return `a talk between ${[...who].join(" and ")} that they have taken no part in${there.length ? `; "you" in it is one of those talking or the others in the group (${there.join(", ")}), and is them only where their name is used` : ""}`;
}

// What each chat message follows, worked out in code and put beside it, by
// row: the message before it from someone else, close enough to be the same
// talk. One that quotes what it answers already says so. before(chat, until)
// reads the last messages up to then, newest first; a read that fails leaves
// the note off, never the message.
async function followNotes(rows, before) {
  const chats = new Map();
  for (const r of rows || []) if (r?.type === "message" && r.data?.chat) chats.set(r.data.chat, [...(chats.get(r.data.chat) || []), r]);
  const notes = new Map();
  await Promise.all([...chats].map(async ([chat, shown]) => {
    const said = await before(chat, Math.max(...shown.map(at))).catch(() => null);
    if (!said) return;
    for (const r of shown) {
      const talk = talkNote(r, said);
      if (talk) notes.set(r, talk);
      if (REPLY.test(r.data.text || "")) continue;
      const add = (note) => notes.set(r, [talk, note].filter(Boolean).join("; "));
      const prev = said.filter((m) => m.external_id !== r.external_id && m.data?.sender !== r.data.sender && at(m) < at(r) && !/^\[(?:reacted|took back)/.test(m.data?.text || "")).sort((a, b) => at(b) - at(a))[0];
      if (prev && at(r) - at(prev) <= SAME_TALK) add(`it follows, and most likely answers, ${prev.data.sender === "me" ? "their own message" : `${prev.data.sender || "someone"}'s message`} just before it in that chat: "${clip(prev.data.text)}"`);
      else add("nothing was said in that chat in the 12 hours before it");
    }
  }));
  return notes;
}

// A message with its sender named by who they are to the person as well
// ("Rowan, your dad"), where exactly one person fits (lib/people.js).
function withRelation(row, people) {
  const sender = row?.type === "message" ? String(row.data?.sender || "") : "";
  if (!people || !sender || sender === "me") return row;
  const found = people.find(sender);
  const rel = found.length === 1 && found[0].role && found[0].roleWord;
  return rel ? { ...row, data: { ...row.data, sender: sender.toLowerCase() === rel ? `your ${rel}` : `${sender}, your ${rel}` } } : row;
}

module.exports = { WHAT_IT_ANSWERS, followNotes, withRelation };
