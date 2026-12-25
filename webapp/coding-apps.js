// coding-apps.js: Closedhand Abliterated in the coding apps a person already
// uses (OpenCode and any other that takes an "OpenAI compatible" address).
// They give the app this Closedhand's address (/v1) and a key made in
// Settings, and each request goes on over the same proven, encrypted
// connection as Closedhand's own (near-private.js). On another computer the
// address is the personal URL.
//
// The key opens this and nothing else: not the dashboard, the chat or
// anything Closedhand keeps. Only its hash is stored. It counts towards the
// plan's fair use like anything else the LLM does.
const crypto = require("crypto");
const included = require("./included-ai");

const MODEL = "closedhand-abliterated";
// What the fast model is told it may hold: coding apps shorten a long
// conversation themselves when it nears this.
const LIMITS = { context: 260000, output: 32000 };
const TAKEN = ["messages", "tools", "tool_choice", "parallel_tool_calls", "temperature", "top_p", "stop", "seed", "response_format"];
const BODY_LIMIT = "40mb";

// Two of 74 calls went silent when this was tried (2026-12-22), one with
// nothing in five minutes and one a few words in, and the coding app sat
// waiting for its own five-minute limit. Asked again, both answered. The
// longest first sign in that trial was 11 s.
const FIRST_SIGN_MS = 60 * 1000, SILENCE_MS = 45 * 1000, ASKS = 4;
// While the LLM thinks, or writes a file that is held until it is signed for,
// the app hears a comment it ignores, so it doesn't take the line for dead.
const STILL_HERE_MS = 10 * 1000;

const hashOf = (key) => crypto.createHash("sha256").update(String(key)).digest("hex");
function newKey() {
  const key = "ch-" + crypto.randomBytes(32).toString("base64url");
  return { key, kept: { hash: hashOf(key), end: key.slice(-4), at: new Date().toISOString() } };
}
function givenKey(req) {
  const bearer = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
  return bearer ? bearer[1] : String(req.headers["x-api-key"] || "");
}
function opens(settings, key) {
  const hash = settings?.coding_apps?.hash;
  if (!key || !/^[0-9a-f]{64}$/.test(String(hash || ""))) return false;
  return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(hashOf(key), "hex"));
}

const problem = (status, message, code) => Object.assign(new Error(message), { status, code, said: true });

// The person's plan, as the connection for a call.
function connectionFor(settings) {
  const policy = require("./model-policy"), models = settings.included_ai?.models;
  const conn = policy.connection({ provider: models?.provider, apiKey: policy.openKey(settings.included_api_key) });
  // Private is what this is for: never through a connection that can't be proven.
  if (!conn.apiKey || !models?.chat || !require("./near-private").isNear(conn)) throw problem(503, "Closedhand Abliterated isn't ready on this Closedhand yet. Try again in a minute.");
  return { conn, model: models.chat };
}

// Why a call was refused, in words for the person: the coding app shows them.
function refused(status, detail, settings) {
  const text = String(detail?.error?.message || ""), plan = settings.included_ai?.plan;
  if (status === 402 || (status === 403 && /limit|credit|balance/i.test(text))) {
    return problem(402, "Your plan's fair use of Closedhand Abliterated is used up." + (plan?.fair_use_renews_at ? ` It renews on ${included.day(plan.fair_use_renews_at)}.` : ""), "fair_use");
  }
  if (status === 401 || status === 403) return problem(502, "Closedhand Abliterated didn't accept this Closedhand's plan just now. Try again in a minute.");
  if ([400, 413, 422].includes(status) && /context|too long|maximum.*tokens|length/i.test(text)) return problem(400, "This conversation is longer than the maximum context length of Closedhand Abliterated.", "context_length_exceeded");
  if (status === 429) return problem(429, "Closedhand Abliterated is busy. Try again in a minute.");
  if (status >= 500) return problem(503, "Closedhand Abliterated isn't answering just now. Try again in a minute.");
  return problem(400, "Closedhand Abliterated could not take this request.");
}

// A piece of the reply as the app gets it: only what the app uses, under
// Closedhand Abliterated's own name.
const count = (u) => ({ prompt_tokens: u.prompt_tokens || 0, completion_tokens: u.completion_tokens || 0, total_tokens: (u.prompt_tokens || 0) + (u.completion_tokens || 0),
  prompt_tokens_details: { cached_tokens: u.prompt_tokens_details?.cached_tokens || 0 } });
const PARTS = ["role", "content", "reasoning_content", "reasoning", "refusal", "tool_calls"];
function choicesOf(piece) {
  return (piece.choices || []).map((c) => ({ index: c.index || 0, delta: Object.fromEntries(PARTS.filter((k) => c.delta?.[k] != null).map((k) => [k, c.delta[k]])), finish_reason: c.finish_reason || null }));
}
// The pieces put together, for an app that asked for the whole reply at once.
function whole(pieces) {
  const message = { role: "assistant", content: "" }, tools = [];
  let finish = "stop";
  for (const choices of pieces) for (const c of choices) {
    if (c.delta.content) message.content += c.delta.content;
    for (const k of ["reasoning_content", "reasoning"]) if (c.delta[k]) message[k] = (message[k] || "") + c.delta[k];
    for (const t of c.delta.tool_calls || []) {
      const at = tools[t.index || 0] = tools[t.index || 0] || { id: t.id, type: "function", function: { name: "", arguments: "" } };
      if (t.id) at.id = t.id;
      if (t.function?.name) at.function.name += t.function.name;
      if (t.function?.arguments) at.function.arguments += t.function.arguments;
    }
    if (c.finish_reason) finish = c.finish_reason;
  }
  if (tools.length) { message.tool_calls = tools.filter(Boolean); message.content = message.content || null; }
  return { index: 0, message, finish_reason: finish };
}

// settings(): the person's settings as they are now. complete: near-private's.
// record(usage): counted in Usage. also(key): Closedhand Code's own key, while
// it runs (closedhand-code.js). The times can be shortened by a test.
function createCodingApps({ settings, complete, record = () => {}, also = () => false, times = {} }) {
  const T = { first: FIRST_SIGN_MS, silence: SILENCE_MS, here: STILL_HERE_MS, again: 2000, ...times };
  const say = (res, status, message, code) => res.status(status).json({ error: { message, type: status < 500 ? "invalid_request_error" : "server_error", code: code || null } });

  // Checked before the body is read, so nobody without the key can fill memory.
  async function guard(req, res, next) {
    res.set("Cache-Control", "no-store");
    let now;
    try { now = await settings(); }
    catch (_) { return say(res, 503, "Closedhand is still starting. Try again in a minute."); }
    if (!opens(now, givenKey(req)) && !also(givenKey(req))) return say(res, 401, "That key doesn't open this Closedhand. Make a new one in Closedhand's Settings.", "invalid_api_key");
    if (!included.live(now)) return say(res, 402, "Coding apps use Closedhand Abliterated, which comes with the Closedhand subscription. Subscribe at closedhand.com/subscribe.", "no_plan");
    req.closedhand = now;
    next();
  }

  function models(req, res) {
    res.json({ object: "list", data: [{ id: MODEL, object: "model", created: 0, owned_by: "closedhand", context_length: LIMITS.context, max_output_tokens: LIMITS.output }] });
  }

  async function chat(req, res) {
    const asked = req.body || {}, streamed = asked.stream === true;
    if (!Array.isArray(asked.messages) || !asked.messages.length) return say(res, 400, "The request has no messages.");
    const id = "chatcmpl-" + crypto.randomBytes(12).toString("hex"), created = Math.floor(Date.now() / 1000);
    const gone = new AbortController();
    res.on("close", () => { if (!res.writableEnded) gone.abort(new Error("the app hung up")); });

    const write = (text) => {
      if (gone.signal.aborted) return;
      if (!res.headersSent) { res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", "X-Accel-Buffering": "no" }); }
      res.write(text);
    };
    const piece = (choices, more) => write("data: " + JSON.stringify({ id, object: "chat.completion.chunk", created, model: MODEL, choices, ...more }) + "\n\n");
    const here = streamed ? setInterval(() => write(": working\n\n"), T.here) : null;

    let shown = false, usage = null, held = [];
    // One asking. Words and thinking go to the app as they are written. What
    // the app would act on, a tool call and the end of the reply, waits until
    // the sealed hardware has signed for the whole reply, as Closedhand's own
    // tool calls do.
    async function ask(conn, body) {
      const stop = new AbortController();
      let silent = false, timer, apart = shown;
      const listen = (ms) => { clearTimeout(timer); timer = setTimeout(() => { silent = true; stop.abort(new Error("no answer")); }, ms); };
      held = [];
      listen(T.first);
      try {
        const answer = await complete(conn, body, { signal: AbortSignal.any([gone.signal, stop.signal]), onChunk(p) {
          if (silent) return;
          listen(T.silence);
          if (p.usage) usage = p.usage;
          const choices = choicesOf(p);
          if (!choices.length) return;
          if (!streamed || held.length || choices.some((c) => c.delta.tool_calls || c.finish_reason)) return void held.push(choices);
          const words = choices.some((c) => c.delta.content);
          // Asked again part way through an answer: the new one starts apart.
          if (words && apart) { piece([{ index: 0, delta: { content: "\n\n" }, finish_reason: null }]); apart = false; }
          shown = shown || words;
          piece(choices);
        } });
        return answer.ok ? { ok: true } : { status: answer.status, detail: await answer.json().catch(() => ({})) };
      } catch (e) {
        if (gone.signal.aborted) throw e;
        return { silent, status: e.status || 503, reason: silent ? "silent" : e.reason || e.message, unsigned: e.code === "near_unsigned" };
      } finally { clearTimeout(timer); }
    }

    try {
      const { conn, model } = connectionFor(req.closedhand);
      const body = { model, max_tokens: Math.min(Number(asked.max_tokens || asked.max_completion_tokens) || LIMITS.output, LIMITS.output), stream_options: { include_usage: true } };
      for (const k of TAKEN) if (asked[k] !== undefined) body[k] = asked[k];
      body.messages = body.messages.map((m) => (m?.role === "developer" ? { ...m, role: "system" } : m));
      for (let n = 1; ; n++) {
        const got = await ask(conn, body);
        if (got.ok) break;
        // Words that were shown and then not signed for are never carried on from.
        const again = got.unsigned ? !shown : got.silent || got.status === 401 || got.status === 429 || got.status >= 500;
        console.warn(`[coding apps] ${got.reason || "HTTP " + got.status}${again && n < ASKS ? ", asking again" : ""}`.slice(0, 200));
        if (!again || n >= ASKS) throw got.unsigned ? problem(502, "The reply could not be checked, so it was stopped. Ask again.") : refused(got.status, got.detail, req.closedhand);
        if (!got.silent) await new Promise((r) => { const t = setTimeout(r, T.again * 2 ** (n - 1)); gone.signal.addEventListener("abort", () => { clearTimeout(t); r(); }, { once: true }); });
        if (gone.signal.aborted) return;
      }
      if (streamed) {
        for (const choices of held) piece(choices);
        if (usage && asked.stream_options?.include_usage) piece([], { usage: count(usage) });
        write("data: [DONE]\n\n");
        res.end();
      } else res.json({ id, object: "chat.completion", created, model: MODEL, choices: [whole(held)], ...(usage ? { usage: count(usage) } : {}) });
    } catch (e) {
      if (gone.signal.aborted) return;
      if (!e.said) console.error("[coding apps]", String(e.message).slice(0, 200));
      const status = e.said ? e.status : 503, message = e.said ? e.message : "Closedhand could not answer just now. Try again in a minute.";
      if (!res.headersSent) return say(res, status, message, e.code);
      write("data: " + JSON.stringify({ error: { message, type: "server_error", code: e.code || null } }) + "\n\n");
      res.end();
    } finally {
      clearInterval(here);
      if (usage) Promise.resolve(record(usage)).catch((e) => console.error("[coding apps] use not counted:", e.message));
    }
  }

  function mount(app, json) {
    app.get("/v1/models", guard, models);
    app.post("/v1/chat/completions", guard, json({ limit: BODY_LIMIT }), chat);
    app.use("/v1", guard, (req, res) => say(res, 404, "Closedhand answers /v1/models and /v1/chat/completions here."));
    app.use("/v1", (err, req, res, next) => (res.headersSent ? next(err) : say(res, err.status || 400, err.status === 413 ? "The request is too large." : "The request could not be read.")));
  }
  return { mount };
}

module.exports = { MODEL, LIMITS, newKey, opens, createCodingApps };
