// code-watch.js: tells the person, in their chat app, that a Closedhand Code
// job has finished, stopped or needs them, so they can start one and walk
// away. closedhand-code.js passes on what OpenCode says happened; what to say
// and where it goes is the bot's (lib/code-told.js).
//
// Only when it would be news: someone watching the job finish is told nothing.
// OpenCode counts a conversation as seen while a page has it open, even one
// left behind another window or on a Mac nobody is at, so that is asked of the
// page (code-tab.js) and of the Mac itself.
const T = { finish: 20 * 1000, ask: 60 * 1000, again: 15 * 1000, away: 2 * 60 * 1000, unanswered: 5 * 60 * 1000 };
const LASTS_MS = 24 * 60 * 60 * 1000; // an answer given in the chat counts for a day

// ask(method, where, body): OpenCode. tell(news): true once it reached a chat.
// over(ids): these wait for an answer no more. untouched(): how long since
// anyone used the Mac, or a phone connected to it. inFront(): whether the page
// it is open in is the one they are looking at, or null when none is open.
// inTerminal(): open in Terminal, which never says what was seen there.
// covered(): a phone of theirs is told by OpenCode itself.
function createCodeWatch({ ask, tell, over = () => {}, untouched, inFront = () => null, inTerminal = async () => false, covered = async () => false, clock = Date.now, times }) {
  const t = { ...T, ...times };
  const running = new Map(); // session -> when it began
  const waiting = new Map(); // question -> { id, kind, session, at, told }
  const answers = new Map(); // session -> what they last answered a question with
  const timers = new Set();
  const warn = (what) => (e) => console.warn(`[closedhand code] ${what}:`, String(e.message).slice(0, 120));
  function later(ms, job) {
    const timer = setTimeout(() => { timers.delete(timer); job().catch(warn("could not tell them")); }, ms);
    timer.unref?.();
    timers.add(timer);
  }
  const session = async (id) => (await ask("GET", `/api/session/${id}`)).data;
  const folderOf = (s) => String(s?.location?.directory || "").split("/").filter(Boolean).pop() || "your project";
  // The one the person started: a helper's question is its question too.
  async function started(s) {
    for (let n = 0; s?.parentID && n < 5; n++) s = await session(s.parentID);
    return s;
  }
  // What it said last, newest first, since the person's own last words or
  // their last answer: a plan they answered is not told again.
  async function lastWords(id) {
    let newest = true;
    for (const m of (await ask("GET", `/api/session/${id}/message`)).data || []) {
      if (m.type === "user" || (!newest && (m.content || []).some((c) => c.type === "tool" && c.name === "question"))) break;
      if (m.type === "assistant") newest = false;
      const words = m.type === "assistant" ? (m.content || []).filter((c) => c.type === "text").map((c) => c.text).join("\n\n").trim() : "";
      if (words) return words;
    }
    return "";
  }

  // ---- It finished, or stopped ------------------------------------------------
  async function finished(id, { at, error }) {
    const begun = running.get(id);
    if (begun) return; // at work again: there is a later end to tell of
    const s = await session(id);
    if (!s || s.parentID || (s.time?.busy || 0) > (s.time?.idle || 0)) return;
    for (const other of running.keys()) if ((await started(await session(other)))?.id === id) return; // a helper still works, and it goes on after
    const seen = ((s.time?.viewed || 0) >= (s.time?.idle || 0) && inFront() !== false) || await inTerminal();
    const still = seen ? await untouched() : Infinity;
    if (clock() - still > at) return; // they were there as it finished
    if (still < t.away) return later(t.again, () => finished(id, { at, error }));
    if (await covered()) return;
    await tell({ what: error ? "stopped" : "finished", session: id, project: folderOf(s), title: s.title || "", text: await lastWords(id), ...(error ? { error } : {}) });
  }

  // ---- It needs them ----------------------------------------------------------
  const pending = async (q) => ((await ask("GET", `/api/session/${q.session}/${q.kind}`)).data || []).find((one) => one.id === q.id);
  async function asked(q) {
    if (waiting.get(q.id) !== q) return;
    const now = await pending(q);
    if (!now) return settle(q.id);
    // Reading a plan takes a while, and a Mac in use is being read on.
    if (clock() - q.at < t.unanswered && await untouched() < t.ask && (inFront() !== false || await inTerminal())) return later(t.again, () => asked(q));
    if (await covered()) return;
    const own = await session(q.session), s = await started(own);
    const news = { what: "asks", kind: q.kind, id: q.id, session: q.session, project: folderOf(own), title: s?.title || "" };
    if (q.kind === "permission") Object.assign(news, { action: now.action, resources: now.resources || [] });
    else Object.assign(news, { plan: own?.agent === "Plan" && now.fields?.length === 1 && now.fields[0].title === "Plan" && now.fields[0].options?.length === 2, text: await lastWords(q.session),
      fields: (now.fields || []).map((f) => ({ key: f.key, ask: f.description || f.title || "", type: f.type, own: f.custom !== false, options: (f.options || []).map((o) => ({ value: o.value, label: o.label || o.value, description: o.description || "" })) })) });
    if (waiting.get(q.id) === q && await tell(news)) q.told = clock();
  }
  function wait(kind, { id, sessionID }) {
    if (!/^\w+$/.test(id) || !/^\w+$/.test(sessionID) || waiting.has(id)) return;
    const q = { id, kind, session: sessionID, at: clock(), told: 0 };
    waiting.set(id, q);
    later(t.ask, () => asked(q));
  }
  function settle(id) {
    const q = waiting.get(id);
    waiting.delete(id);
    if (q?.told) over([id]);
  }

  function on({ type, data = {} }) {
    const id = data.sessionID;
    if (type === "session.execution.started") running.set(id, clock());
    else if (/^session\.execution\.(succeeded|failed|interrupted)$/.test(type)) {
      running.delete(id);
      // Stopped by the person is no news to them.
      if (type.endsWith("interrupted") || !/^\w+$/.test(id)) return;
      const end = { at: clock(), error: type.endsWith("failed") ? String(data.error?.message || "It stopped without saying why.") : "" };
      later(t.finish, () => finished(id, end));
    } else if (type === "permission.asked") wait("permission", data);
    else if (type === "form.created") wait("form", data.form || {});
    else if (type === "permission.replied") settle(data.requestID);
    else if (type === "form.replied") { answers.set(id, { at: clock(), said: Object.values(data.answer || {}).flat().join(", ") }); settle(data.id); }
    else if (type === "form.cancelled") settle(data.id);
    else if (type === "session.deleted") { running.delete(id); answers.delete(id); for (const q of [...waiting.values()]) if (q.session === id) settle(q.id); }
  }
  return {
    on, answered: (id) => answers.get(id) || null,
    // A question put to them in the chat can still be answered there, so
    // OpenCode stays up for it.
    waits: () => [...waiting.values()].some((q) => q.told && clock() - q.told < LASTS_MS),
    // The line to OpenCode was lost for a moment: what was answered meanwhile.
    async lookAgain() { for (const q of [...waiting.values()]) if (!(await pending(q).catch(() => q))) settle(q.id); },
    stop() {
      for (const timer of timers) clearTimeout(timer);
      timers.clear(); running.clear(); answers.clear();
      for (const id of [...waiting.keys()]) settle(id);
    },
  };
}

module.exports = { createCodeWatch };
