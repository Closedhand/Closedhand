// lib/carry-over.js: a conversation from closedhand.com, carried on.
//
// Someone can talk to the uncensored LLM Closedhand provides on closedhand.com
// before Closedhand is on a computer: a few questions on the home page, or the
// chat someone who signed up on a phone has until then. Their browser keeps
// that conversation; the first time this Closedhand's web chat opens in that
// browser, it fetches it once through closedhand.com/carry, which hands it
// straight back and forgets it (closedhand-com/public/carry.js), and sends
// it here over the web chat's socket. It becomes the start of the person's
// conversation, marked as from closedhand.com, so Closedhand carries on from
// it in every app. Anything here already was said after it, on the computer
// they set up, so it goes in front, timed before it.
const MAX_TURNS = 300;
const MAX_CHARS = { user: 4000, assistant: 24000 };

// The turns as they came, or null unless they are a plain conversation:
// questions and answers in turn, starting with a question and ending with
// an answer, each of a sensible length.
function turnsFrom(raw) {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > MAX_TURNS || raw.length % 2) return null;
  const turns = [];
  for (const [i, t] of raw.entries()) {
    const role = i % 2 ? "assistant" : "user";
    if (!t || t.role !== role || typeof t.text !== "string") return null;
    const text = t.text.trim();
    if (!text || text.length > MAX_CHARS[role]) return null;
    turns.push({ role, text, ...(Number.isFinite(t.at) && t.at > 0 ? { at: t.at } : {}) });
  }
  return turns;
}

// Puts the turns at the start of the conversation and saves it. Resolves to
// how many went in.
function carryIn(userId, turns, deps = {}) {
  const ctx = deps.ctx || require("./context");
  return new Promise((resolve, reject) => {
    ctx.queueUserMessage(userId, async () => {
      try {
        const { UserStore } = deps.UserStore ? deps : require("../user-store");
        const userStore = await UserStore.load(userId);
        const conversation = userStore.conversations;
        if (!Array.isArray(conversation)) return resolve(0);
        // When each was said, in order, all before now and before anything here.
        const first = conversation.map((m) => Date.parse(m && m.ts)).find(Number.isFinite);
        let before = Math.min(Date.now(), first || Infinity);
        const times = turns.map(() => 0);
        for (let i = turns.length - 1; i >= 0; i--) before = times[i] = Math.min(before - 1000, turns[i].at || Infinity);
        // The note of what came earlier, where older messages were folded away, stays first.
        const at = conversation[0]?.earlier === true ? 2 : 0;
        conversation.splice(at, 0, ...turns.map((t, i) => ({ role: t.role, content: t.text, ts: new Date(times[i]).toISOString(), via: "site" })));
        userStore.markDirty("conversations");
        await userStore.save();
        console.log(`[carry-over] ${turns.length} turns from closedhand.com for ${String(userId).slice(0, 8)}`);
        resolve(turns.length);
      } catch (e) { reject(e); }
    }, { housekeeping: true });
  });
}

module.exports = { turnsFrom, carryIn, MAX_TURNS };
