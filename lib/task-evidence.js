// Evidence crosses executor boundaries as data, with tool-call identities intact.
const { randomUUID } = require("crypto");

function textOf(content) {
  return typeof content === "string" ? content : Array.isArray(content)
    ? content.filter(b => b.type === "text").map(b => b.text || "").join("\n") : "";
}
function excerpt(text, limit = 2000) {
  const s = String(text || "");
  if (s.length <= limit) return s;
  const n = Math.floor((limit - 80) / 2);
  return s.slice(0, n) + "\n[Excerpt; omitted material is not evidence of absence.]\n" + s.slice(-n);
}
function resultFailed(result) {
  if (!result || result.is_error || result.isError) return true;
  let content = result.content;
  try { if (typeof content === "string") content = JSON.parse(content); } catch (_) {}
  return !!(content && (content.error || content.isError || content.success === false));
}
// The parts of what was read that an answer rests on, for the check of it.
// Every result had an equal share of the room, its start and its end, so what
// was in the middle of a long chat went unseen: the check called two messages
// quoted word for word made up, and a right answer was written three times
// over. Now each keeps its start, and the rest of the
// room goes to the places that hold the answer's quotes, then its rarer
// names, figures and words.
const CUT = "[Excerpt; omitted material is not evidence of absence.]";
const PIECE = 400, AROUND = 200;
const quotesIn = (said) => [...new Set([...said.matchAll(/"([^"\n]{3,300})"|「([^」\n]{2,300})」/g)].map((m) => (m[1] || m[2]).trim().replace(/[.,!?]$/, "")))];
const level = (s) => String(s).toLowerCase().replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d]/g, '"');
function partsFor(texts, answer, limit) {
  if (texts.reduce((n, t) => n + t.length, 0) <= limit) return texts;
  const said = level(answer), read = texts.map((t) => { const l = level(t); return l.length === t.length ? l : t; });
  const start = Math.min(1000, Math.max(120, Math.floor(limit * 0.3 / texts.length)));
  const keep = texts.map((t) => [[0, Math.min(start, t.length)]]);
  let room = limit - keep.reduce((n, [[, to]]) => n + to, 0);
  const take = (i, from, to) => {
    if (keep[i].some(([a, b]) => a <= from && b >= to)) return;
    if (to - from > room) return;
    keep[i].push([from, to]); room -= to - from;
  };
  // Newest first: the same words said twice are most likely about the last.
  for (const q of quotesIn(said)) {
    let found = 0;
    for (let i = read.length - 1; i >= 0 && found < 3; i--) {
      const at = read[i].lastIndexOf(q);
      if (at >= 0) { found++; take(i, Math.max(0, at - AROUND), Math.min(texts[i].length, at + q.length + AROUND)); }
    }
  }
  const words = [...new Set(said.match(/\d[\d.,:/-]*\d|[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]{2,}|[\p{L}\d_]{4,}/gu) || [])].slice(0, 400);
  const pieces = [];
  read.forEach((t, i) => { for (let at = 0; at < t.length; at += PIECE) pieces.push({ i, at, text: t.slice(at, at + PIECE + 40), score: 0 }); });
  for (const w of words) {
    const holding = pieces.filter((p) => p.text.includes(w));
    for (const p of holding) p.score += 1 / holding.length;
  }
  pieces.sort((a, b) => b.score - a.score || b.i - a.i);
  for (const p of pieces) { if (!p.score || room < PIECE) break; take(p.i, p.at, Math.min(texts[p.i].length, p.at + PIECE)); }
  return texts.map((t, i) => {
    const runs = [];
    for (const [a, b] of keep[i].sort((x, y) => x[0] - y[0])) {
      const last = runs[runs.length - 1];
      if (last && a <= last[1]) last[1] = Math.max(last[1], b); else runs.push([a, b]);
    }
    const kept = runs.map(([a, b]) => t.slice(a, b)).join("\n[...]\n");
    return runs.length === 1 && runs[0][1] >= t.length ? t : `${kept}\n${CUT}`;
  });
}

// Which of an answer's quotes are word for word in what was read, looked up in
// all of it: that a quote is real is found, never judged from excerpts.
function quotesChecked(messages, answer) {
  const said = level(answer), read = level((messages || []).map((m) => (Array.isArray(m.content) ? m.content : [{ text: String(m.content || "") }])
    .map((b) => b.text || (b.type === "tool_result" ? (typeof b.content === "string" ? b.content : (Array.isArray(b.content) ? b.content : []).map((c) => c.text || "").join("\n")) : "")).join("\n")).join("\n")).replace(/\\"/g, '"');
  const found = [], notFound = [];
  for (const q of quotesIn(said).slice(0, 40)) (read.includes(q) ? found : notFound).push(q);
  return { found, not_found: notFound };
}

// answer: what the evidence is wanted for, when it is a check of one.
function evidenceFrom(messages, limit = 36000, answer = null) {
  const calls = new Map(); const evidence = [];
  // A picture shown to the LLM is evidence by its description, not its bytes.
  for (const m of require("./tool-result-content").storable(messages || [])) {
    // Looked up for an answer before this one (lib/looked-up.js): as good as read now.
    if (m?.lookedUp) { evidence.push({ id: `earlier-${evidence.length}`, tool: "looked up earlier in this conversation", input: {}, failed: false, result: textOf(m.content) }); continue; }
    for (const b of Array.isArray(m.content) ? m.content : []) {
      if (b.type === "tool_use") calls.set(b.id, b);
      if (b.type === "tool_result" && calls.has(b.tool_use_id)) {
        const call = calls.get(b.tool_use_id);
        evidence.push({ id: call.id, tool: call.name, input: call.input, failed: resultFailed(b), result: b.content });
      }
    }
  }
  const whole = (e) => (typeof e.result === "string" ? e.result : JSON.stringify(e.result) || "");
  if (answer) {
    const parts = partsFor(evidence.map(whole), answer, limit);
    return evidence.map((e, i) => ({ ...e, input: excerpt(JSON.stringify(e.input), 800), result: parts[i] }));
  }
  const perItem = Math.max(300, Math.floor(limit / Math.max(1, evidence.length)));
  return evidence.map(e => ({ ...e, input: excerpt(JSON.stringify(e.input), 800),
    result: excerpt(whole(e), perItem) }));
}
function captureRequest(messages, goal, boundary, identity = {}) {
  // Object identity survives normal appends. If compression replaced history,
  // locate the last real user turn; never take an arbitrary tail of old tools.
  let start = messages.indexOf(boundary);
  if (start < 0) {
    start = messages.findLastIndex(m => m.role === "user" && textOf(m.content).includes(goal));
  }
  const selected = start >= 0 ? messages.slice(start) : [{ role: "user", content: goal }];
  return { requestId: randomUUID(), ...identity, goal,
    context: start > 0 ? messages.slice(Math.max(0, start - 4), start)
      .map(m => ({ role: m.role, content: excerpt(textOf(m.content), 1200) })).filter(m => m.content) : [],
    messages: JSON.parse(JSON.stringify(selected)), capturedAt: new Date().toISOString() };
}
function handoverMessages(snapshot) {
  return [
    { role: "user", content: `Continue this request: ${snapshot.goal}\nEarlier conversation is context only, not evidence gathered for this request:\n${JSON.stringify(snapshot.context || [])}` },
    ...(snapshot.messages || []),
    { role: "user", content: "Continue from the tool results above. Preserve the user's corrections, source references and successful action receipts. Do not repeat completed actions. Finish only the remaining work." },
  ];
}
// A reply handed to the background carries on as the request the chat was
// making: its system prompt, its tools and its messages exactly as last sent
// (snapshot.chat), with one note at the end. Started on a prompt of its own,
// the job had the whole request read again at full price, saw fewer tools
// than it had been using, and began by planning work that was half done.
// Its one request only: an email asked for beside it in a message that had
// failed was written twice, by the task and by the chat (2026-12-21).
const CARRIED_ON = "[From Closedhand, not the person: this request was taking a while, so it is now being carried on in the background as a task. They can see it is still being worked on and are not waiting on this reply; Do only what their last message asks: anything else in the conversation, before it or meanwhile, is seen to there. Carry on from the results above without repeating anything already done. When it is finished, write the answer as you would have written it here: it is posted to them then.]";
function carriedMessages(chat) {
  const messages = JSON.parse(JSON.stringify(chat.messages || []));
  // A task set for a moment says what it is for in place of the hand-over's note.
  const note = { type: "text", text: chat.note || CARRIED_ON };
  const last = messages[messages.length - 1];
  // Tool results stay first in their message; the note follows them.
  if (last && last.role === "user") last.content = [...(Array.isArray(last.content) ? last.content : [{ type: "text", text: String(last.content ?? "") }]), note];
  else messages.push({ role: "user", content: [note] });
  return messages;
}
// What it sends: the chat's tool list as it was, and any tool the job reaches
// for since announced after that step (lib/announced-tools.js), so all the
// chat sent is still read from cache. Tools the chat's own messages used
// were the chat's already.
function carriedRequest(chat, scope, messages) {
  const tools = chat.tools || [];
  const known = [];
  for (const m of chat.messages || []) for (const b of Array.isArray(m.content) ? m.content : []) if (b?.type === "tool_use") known.push(b.name);
  return { tools, messages: require("./announced-tools").announceReached(messages, tools, scope.definition, known) };
}
function successfulDeliveryKeys(messages, keyFor) {
  const calls = new Map(); const keys = new Set();
  for (const m of messages || []) for (const b of Array.isArray(m.content) ? m.content : []) {
    if (b.type === "tool_use") calls.set(b.id, b);
    if (b.type === "tool_result" && !resultFailed(b)) {
      const c = calls.get(b.tool_use_id); const key = c && keyFor(c.name, c.input);
      if (key) keys.add(key);
    }
  }
  return keys;
}
function uncertainDeliveryKeys(messages, keyFor) {
  const calls = new Map(); const results = new Set();
  for (const m of messages || []) for (const b of Array.isArray(m.content) ? m.content : []) {
    if (b.type === "tool_use") calls.set(b.id, b);
    if (b.type === "tool_result") results.add(b.tool_use_id);
  }
  return new Set([...calls.values()].filter(c => !results.has(c.id)).map(c => keyFor(c.name, c.input)).filter(Boolean));
}
module.exports = { uncertainDeliveryKeys, textOf, excerpt, resultFailed, evidenceFrom, quotesChecked, captureRequest, handoverMessages, successfulDeliveryKeys, carriedMessages, carriedRequest, CARRIED_ON };
