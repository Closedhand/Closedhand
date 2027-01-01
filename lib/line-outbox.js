// lib/line-outbox.js: getting messages to someone on LINE for nothing.
//
// LINE gives a bot two ways to send. An answer to something the person did
// costs nothing, but must go within a minute, once, as at most five messages.
// Anything else counts towards the account's free messages for the month (200
// in Japan), one for each sending, however many messages it holds.
//
// So what is sent while an answer is being worked on waits and goes with it,
// together. An answer that takes longer than the minute has its place held:
// just before the minute is up the person is told it is still coming, with a
// button that brings it, and pressing the button (or writing anything) starts
// a new free minute. A late answer is sent by itself while the month has
// plenty left; past half of it, it waits for the button, so what is left goes
// to reminders, which have no other way to arrive. With none left those wait
// too, come with the next answer saying why they are late, and show in the
// web chat meanwhile.
const fs = require("fs");
const path = require("path");

const MINUTE_MS = 50 * 1000;    // how long an answer's minute is relied on
const HOLD_AT_MS = 42 * 1000;   // when the person is told it is still coming
const LOADING_MS = 50 * 1000;   // LINE's own "typing" dots last a minute at most
const MOST = 5, LONGEST = 5000; // messages in one sending, characters in one message
const COUNT_FOR_MS = 10 * 60 * 1000;

const STILL = "Still working on it. I'll send the answer as soon as it's ready.";
const STILL_ASK = "Still working on it. Tap Show the answer in a moment, or send me any message, to see it.";
const SHOW = "Show the answer";
const WAITED = "This waited until you wrote, because this month's free LINE messages have run out.";
const lowLine = (n) => `LINE has about ${n} free ${n === 1 ? "message" : "messages"} left this month for what I send first, like reminders. Answers don't use them up, and the web chat has no limit.`;
const NONE_LEFT = "That was about the last of this month's free LINE messages for what I send first, like reminders. Answers still arrive here, and reminders show in the web chat.";

function create({ api = require("./line-api"), file = null, say = (t) => require("./in-their-language").inTheirLanguage(t), now = Date.now, timers = globalThis } = {}) {
  const FILE = () => file || path.join(process.env.STORAGE_DIR || path.resolve(__dirname, "../storage"), "line-chats.json");
  const chats = new Map(); // chatId -> { tokens, working, box, loading, sending }
  let _kept = null;        // { month, sent, told, held: { chatId: [{ messages, why, at }] } }
  let _count = null;       // { limit, used, at }

  const kept = () => {
    if (!_kept) { try { _kept = JSON.parse(fs.readFileSync(FILE(), "utf8")); } catch (_) { _kept = {}; } }
    const month = new Date(now() + 9 * 3600 * 1000).toISOString().slice(0, 7); // LINE's month is Japan's
    if (_kept.month !== month) { _kept = { ..._kept, month, sent: 0, told: null }; _count = null; }
    _kept.held = _kept.held || {};
    return _kept;
  };
  // Readable by its owner alone: messages still to go are in it.
  const save = () => {
    try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify(kept()), { mode: 0o600 }); }
    catch (e) { console.error("[line] waiting messages not kept:", e.message); }
  };
  const chat = (id) => {
    if (!chats.has(id)) chats.set(id, { tokens: [], working: 0, box: [], loading: null, sending: Promise.resolve() });
    return chats.get(id);
  };

  // What the month has left: { limit, used, left }, left Infinity with no limit.
  // LINE's own count runs a little behind, so what went from here counts too.
  async function month() {
    kept();
    if (!_count || now() - _count.at > COUNT_FOR_MS) {
      try { _count = { ...(await api.month()), at: now() }; }
      catch (e) { if (!_count) return { limit: null, used: 0, left: Infinity, unknown: true }; }
    }
    if (_count.limit === null) return { limit: null, used: _count.used, left: Infinity };
    const used = Math.max(_count.used, kept().sent || 0);
    return { limit: _count.limit, used, left: Math.max(0, _count.limit - used) };
  }
  const plenty = (m) => m.left === Infinity || m.left > m.limit / 2;

  const live = (c) => { c.tokens = c.tokens.filter((t) => t.until > now()); return c.tokens; };

  // The person did something: a minute to answer in for nothing.
  function heard(chatId, token) {
    if (!token) return;
    const c = chat(chatId), t = { token, until: now() + MINUTE_MS };
    c.tokens.push(t);
    const timer = timers.setTimeout(() => hold(chatId, t).catch((e) => console.error("[line] still working, not said:", e.message)), HOLD_AT_MS);
    timer?.unref?.();
  }

  // The minute is nearly up and work goes on: said, unless they have done
  // something since, which has a minute of its own.
  async function hold(chatId, t) {
    const c = chat(chatId);
    if (!c.working || c.tokens.at(-1) !== t) return;
    const free = plenty(await month());
    if (!c.working || c.tokens.at(-1) !== t) return;
    const box = c.box.splice(0);
    await deliver(chatId, [...box, { type: "text", text: await say(free ? STILL : STILL_ASK),
      quickReply: { items: [{ type: "action", action: { type: "postback", label: await say(SHOW), data: "line:show", displayText: await say(SHOW) } }] } }]);
    dots(chatId);
  }

  function dots(chatId) {
    const c = chat(chatId);
    if (!c.working) return;
    timers.clearTimeout(c.loading);
    Promise.resolve(api.loading(chatId)).catch(() => {});
    c.loading = timers.setTimeout(() => dots(chatId), LOADING_MS);
    c.loading?.unref?.();
  }

  // An answer is being worked on, until the function returned is called.
  function working(chatId) {
    const c = chat(chatId);
    c.working++;
    dots(chatId);
    let over = false;
    return async () => {
      if (over) return;
      over = true;
      c.working--;
      if (!c.working) timers.clearTimeout(c.loading);
      await flush(chatId);
    };
  }

  // What waited for the answer goes, with it.
  async function flush(chatId) {
    const box = chat(chatId).box.splice(0);
    if (box.length) await deliver(chatId, box, { late: true });
  }

  // Sends messages (LINE message objects). Waits for the answer being worked
  // on, unless `now` or there is a minute to spare besides the answer's own.
  async function send(chatId, messages, { now: atOnce = false } = {}) {
    const c = chat(chatId);
    if (c.working && !atOnce && live(c).length < 2) { c.box.push(...messages); return; }
    await deliver(chatId, atOnce ? messages : [...c.box.splice(0), ...messages]);
  }

  // As few sendings as they fit in: words one after another join only when
  // there are too many messages for one.
  function bundles(messages) {
    const list = messages.map((m) => ({ ...m }));
    for (let i = list.length - 1; list.length > MOST && i > 0; i--) {
      const [a, b] = [list[i - 1], list[i]];
      if (a.type !== "text" || b.type !== "text" || a.text.length + b.text.length + 2 > LONGEST) continue;
      list.splice(i - 1, 2, { ...a, ...b, text: `${a.text}\n\n${b.text}`, ...(a.quoteToken ? { quoteToken: a.quoteToken } : {}) });
    }
    const out = [];
    while (list.length) out.push(list.splice(0, MOST));
    // LINE shows buttons only on the last message of a sending.
    for (const b of out) {
      const items = b.flatMap((m) => m.quickReply?.items || []).slice(-13);
      for (const m of b) delete m.quickReply;
      if (items.length) b.at(-1).quickReply = { items };
    }
    return out;
  }

  // One at a time in a chat, in the order asked for.
  function deliver(chatId, messages, options = {}) {
    const c = chat(chatId);
    const going = c.sending.then(() => goes(chatId, messages, options));
    c.sending = going.catch(() => {});
    return going;
  }

  async function goes(chatId, messages, { late = false } = {}) {
    const c = chat(chatId), sent = [];
    let list = messages;
    // What had to wait comes first, on a free sending.
    if (live(c).length && kept().held[chatId]?.length) {
      const waiting = kept().held[chatId];
      delete kept().held[chatId];
      save();
      const out = waiting.some((w) => w.why === "month");
      list = [...(out ? [{ type: "text", text: await say(WAITED) }] : []), ...waiting.flatMap((w) => w.messages), ...messages];
    }
    const groups = bundles(list);
    for (const [i, group] of groups.entries()) {
      let went = null;
      while (!went && live(c).length) {
        const t = c.tokens.shift();
        try { went = await api.reply(t.token, group); }
        catch (e) {
          // A minute already up, or used: the next one, or the month's.
          if (e.status === 400 && /reply token/i.test(e.message)) continue;
          if (e.status === 400) throw e; // the message itself is wrong
          console.warn(`[line] not answered in the minute: ${e.message}`);
        }
      }
      if (!went) {
        const m = await month();
        if (m.left <= 0 || (late && !plenty(m))) {
          keepFor(chatId, groups.slice(i).flat(), m.left <= 0 && !late ? "month" : "slow");
          break;
        }
        const note = await lowNote(m, group);
        try {
          went = await api.push(chatId, note ? [...group, note] : group);
          kept().sent = Math.max(kept().sent || 0, _count?.used || 0) + 1;
          save();
        } catch (e) {
          if (e.status !== 429 || !/monthly limit/i.test(e.message)) throw e;
          if (_count) _count = { limit: _count.limit ?? 0, used: _count.limit ?? 0, at: now() };
          keepFor(chatId, groups.slice(i).flat(), late ? "slow" : "month");
          break;
        }
      }
      sent.push(...(went.sentMessages || []).map((s, n) => ({ ...s, text: group[n]?.type === "text" ? group[n].text : null })));
    }
    if (sent.length) api_.onSent?.(chatId, sent);
    return sent;
  }

  function keepFor(chatId, messages, why) {
    const held = kept().held;
    held[chatId] = [...(held[chatId] || []), { messages, why, at: now() }].slice(-40);
    console.log(`[line] ${messages.length} message${messages.length === 1 ? "" : "s"} waiting for them to write (${why === "month" ? "the month's free messages are used" : "a late answer"})`);
    save();
  }

  // Said once at a fifth left and once at the last, on a message going anyway.
  async function lowNote(m, group) {
    if (m.left === Infinity || group.length >= MOST || m.left > m.limit / 5) return null;
    const last = m.left <= 1, stage = last ? "none" : "low";
    if (kept().told === stage || kept().told === "none") return null;
    kept().told = stage;
    save();
    const quickReply = group.at(-1).quickReply;
    if (quickReply) delete group.at(-1).quickReply;
    return { type: "text", text: await say(last ? NONE_LEFT : lowLine(m.left - 1)), ...(quickReply ? { quickReply } : {}) };
  }

  // The button: what waits comes now. An answer still being written has this
  // new minute. Returns false when there was nothing to bring.
  async function show(chatId) {
    const c = chat(chatId);
    if (kept().held[chatId]?.length) { await deliver(chatId, c.box.splice(0)); return true; }
    if (c.working) { dots(chatId); return true; }
    return false;
  }

  const busy = (chatId) => chat(chatId).working > 0;
  const forget = () => { chats.clear(); _kept = {}; _count = null; try { fs.unlinkSync(FILE()); } catch (_) { /* none kept */ } };
  const api_ = { heard, working, send, show, month, busy, forget, bundles, onSent: null };
  return api_;
}

module.exports = { create, STILL, STILL_ASK, SHOW, WAITED, NONE_LEFT, lowLine, MOST, LONGEST };
