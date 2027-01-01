const { responseText } = require("./model-wire");
// lib/onboarding.js — Conversational onboarding state machine + platform welcome + feedback

const ctx = require("./context");
const { saveStore } = require("./storage");
const { getConversation } = require("./conversation");
const { sendText } = require("./messaging");
const { isGoogleConnected, googleApiRequest } = require("./services/google");
const { isShopifyConnected } = require("./services/shopify");
const { supabase, UserStore } = require("../user-store");
const { swapToCloudStore, cleanupUserContext } = require("./storage");
const { scanEmailsForFlights } = require("./flights");
const { startFlightCheckForUser } = require("./flights-scheduler");
const { getInternalClient } = require("./llm");
const { japaneseAnswer } = require("./japanese-answer");

// Everything onboarding learns is written straight to the facts table rather
// than through pin_fact, so nothing used to mirror it into data_vectors. That
// left every new install with an assistant that knew things its own Memory
// could not show and passive recall could not reach. Built lazily
// because the embedder pulls in the provider config.
let _fv = null;
function _factVectors() {
  if (!_fv) {
    const { factVectors } = require("./services/fact-vectors");
    _fv = factVectors({
      supabase,
      embed: (text) => require("./services/usi").embedDocument(text),
    });
  }
  return _fv;
}

// For the interactive steps, where waiting on an embed would show up as a
// pause before the next thing Closedhand says.
function _mirrorInBackground(userId, key, value) {
  _factVectors().mirrorFact(userId, key, value)
    .catch(e => console.log(`[Onboarding] "${key}" saved but not mirrored to Memory: ${e.message}`));
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getSettings() {
  return ctx.activeUserStore?.profile?.settings || {};
}

async function saveProfileSetting(key, value) {
  await require("./profile-settings").updateSettings(ctx.activeUserStore.userId, (s) => { s[key] = value; }, { store: ctx.activeUserStore });
}

// A name the setup scan guessed that the one the person chose contradicts
// goes, with its copy in recall (lib/name-guess.js).
async function correctNameGuess(userId, chosen, store = ctx.activeUserStore) {
  try {
    const { supabase } = require("./db");
    await require("./name-guess").correct({ db: supabase, userId, chosen, store, removeVector: (u, k) => _factVectors().removeFactVector(u, k) });
  } catch (e) {
    console.error("[Onboarding] name guess correction:", e.message);
  }
}

async function updateOnboardingStep(step) {
  await saveProfileSetting("onboarding_step", step);
}

// A greeting, a question or a sentence is not an answer to "what should I
// call you". Without this, "Hi" became the bot's name and "Why did you say
// that?" became the user's, and the rest of onboarding ran on nonsense.
const GREETING = /^(hi|hello|hey|hiya|yo|sup|howdy|hi there|hey there|hello there|good (morning|afternoon|evening))[\s.!?,]*$/i;
const DECLINE = /^(not telling|not saying|i'?d rather not|rather not|won'?t say|don'?t want to say|none of your|skip|pass|doesn'?t matter|no idea)\b/i;
// A question is never a name, with or without its question mark: "why do you
// care", read plainly, was met with "Nice to meet you, why do" (2026-12-08).
const QUESTION = /^(why|what|who|whose|how|when|where|which)\b|^(is|are|do|does|did|can|could|would|will|should|shall)\s+\S+\s+\S/i;
function isNotAnAnswer(text) {
  const t = String(text || "").trim();
  return !t || GREETING.test(t) || /\?\s*$/.test(t) || QUESTION.test(t) || t.split(/\s+/).length > 4;
}

// "Sam. And btw, can you find that story about…" is an answer and a
// question in one message. The answer is the short fragment before the first
// full stop, comma or "and"; the rest is kept and answered once onboarding
// is done, so neither half is lost. A message that does not split like that
// comes back whole.
function splitLeadingAnswer(text) {
  const t = String(text || "").trim();
  const m = t.match(/^([^.,!?\n]{1,40}?)\s*(?:[.,!]|\n|\s+(?:and|btw|also)\b)\s*([\s\S]+)$/i);
  if (!m) return { answer: t, rest: null };
  const answer = m[1].trim(), rest = m[2].trim();
  if (!answer || answer.split(/\s+/).length > 3 || GREETING.test(answer)) return { answer: t, rest: null };
  if (rest.split(/\s+/).length < 4) return { answer: t, rest: null };
  return { answer, rest };
}

// Keep the request that started onboarding, plus any later questions. A
// greeting or platform /start command is not work to resume. Store a string
// so requests saved by older versions remain compatible.
// Something to answer: not a hello, and not the /start a chat app sends to
// open the conversation (with a word after it from setup's link).
function asksSomething(text) {
  const t = String(text || "").trim();
  return !!t && !GREETING.test(t) && !/^\/start(?:@\w+)?(?:\s|$)/i.test(t);
}

// Whatever the person asks while being introduced is answered there and
// then, with the introductions' next words after it in the same reply. It
// was held until names and place were done, and a question asked first read
// as ignored (2026-12-06: "hello what can you do for me" met with "Is it
// Sam?"). Anything else they say that answers nothing is replied to the same
// way: a refusal met with a set line read as unheard (2026-12-06: "not your
// business" met "Nice to meet you, Sam."). If that reply fails, `failed`
// stands in for it. The record keeps what they said, whole, and the one reply
// to it; the engine's own note of the request gives way to that.
//
// A question of Closedhand's own that the answer leaves waiting for a yes or
// no (a bug report's card, /clear's) is the last thing said: the
// introductions' next words wait, kept in onboarding_asked, until it is
// answered (aside). A bug report's card once had the place question after it,
// and the "yes" to send the report answered where they live (report e7c36863).
//
// The reply is one turn, as a person would say it: what their message
// answered acknowledged (`lead`, "Robin it is."), what they asked answered,
// and the introductions' next question (`question`) asked at its end, by the
// LLM in its own words (lib/engine.js introTurn). Scripted bridges after the
// answer ("Back to introductions.", "Now, let's get introduced") read as a
// form being filled in (2026-12-10). An answer that does not end asking, like
// a task handed on or a command's result, has the question after it as a
// message of its own: a set line glued to the end of an answer read as part
// of it (2026-12-09). `line` is what is said when there is nothing to answer;
// with no question it is the welcome, which always follows as its own
// message. `failed` stands in for an answer that could not be had.
const HANDED_ON_LINE = "On it, and I'll tell you when it's done.";
const NEXT = "\n\n[[next]]\n\n";
const COULD_NOT = "I couldn't answer that just now, so ask me again in a moment.";
async function reply(userId, chatId, said, request, line, { question = null, lead = "", failed = COULD_NOT } = {}) {
  let text = line || "";
  if (asksSomething(request)) {
    const ask = String(request).trim();
    const before = getConversation(userId).length;
    try {
      let answer = await require("./engine").queuedAsk(userId, ask, null, chatId, { elsewhere: false, introducing: question ? fresh(question).replace(/\*\*/g, "") : null });
      // Handed to a background task, the web chat's turn ends without a word,
      // its live line saying the work goes on; here the introductions' line
      // alone then read as the request ignored (2026-12-08).
      if (!answer && getConversation(userId).slice(before).some((m) => m.role === "assistant" && m.content === require("./engine").HANDED_ON)) answer = HANDED_ON_LINE;
      if (answer) text = question ? [lead, endOn(userId, answer, question)].filter(Boolean).join("\n\n") : line ? `${answer}${NEXT}${line}` : answer;
    } catch (e) {
      console.error(`[Onboarding] answering during introductions failed: ${e.message}`);
      text = question ? [lead, failed, question].filter(Boolean).join(" ") : line ? `${failed}${NEXT}${line}` : failed;
    }
    // What the answer recorded of this exchange itself (the engine's note of
    // the request, a sent report's) gives way to the one record below.
    const kept = getConversation(userId);
    let i = kept.length - 1;
    while (i >= 0 && !(kept[i].role === "user" && kept[i].content === ask)) i--;
    if (i >= 0) kept.splice(i); else if (kept.length > before) kept.splice(before);
  }
  // Like any turn: each message carries the app it came from, and the other
  // places they talk to Closedhand are shown it (lib/one-chat.js). On linked
  // WhatsApp, introductions stayed there: the web chat open beside it never
  // showed them (2026-12-06).
  const via = ctx.activePlatform || "web";
  const record = getConversation(userId);
  if (said) record.push({ role: "user", content: said, via });
  record.push({ role: "assistant", content: text, via });
  saveStore();
  await sendText(chatId, text);
  await require("./one-chat").after({ userId, via, said, reply: text }).catch((e) => console.warn(`[one-chat] ${e.message}`));
}

// An answer ending on the introductions' question: the question it ends on
// set in bold, as every introductions question is, or, ending on none, the
// question after it. A yes or no of Closedhand's own still waiting is the
// last thing said, and the question waits for it (aside).
function endOn(userId, answer, question) {
  if (questionWaiting(userId)) return answer;
  const [, rest = "", last] = String(answer).trim().match(/^([\s\S]*\n\s*\n)?([\s\S]*)$/);
  return /[?？]/.test(last) ? `${rest}${boldQuestion(last)}` : `${answer}${NEXT}${fresh(question)}`;
}

// A question of Closedhand's own waiting for a yes or no: a bug report to
// send, /clear's, or a step to confirm.
function questionWaiting(userId) {
  return require("./bug-reports").waitsForAnswer(userId) || require("./clear-command").waitsForAnswer(userId) || require("./open-questions").has(ctx, userId);
}

// A command (/bug, /clear), or anything said while a question of Closedhand's
// own waits for its yes or no, is not part of the introductions: it is
// answered as itself, and once nothing waits, the introductions' last
// question is asked again after it. /bug was read as the answer to the names
// question (report e7c36863).
function standsAside(userId, text) {
  return /^\s*\/(?!start(?:@\w+)?(?:\s|$))/i.test(String(text || "")) || questionWaiting(userId);
}
async function aside(userId, chatId, said) {
  const asked = getSettings().onboarding_asked || null;
  await reply(userId, chatId, said, said, asked, { question: asked });
}

// A question of the introductions is set in bold, the one thing in it to
// answer; asked again on its own, "And what should I call you?" loses its
// "And". Words that end on a question (a model's guess at where they are,
// an answer the question was asked at the end of) are bolded at their last
// question, so what came before it stays plain.
function bold(question) {
  return `**${question}**`;
}
function fresh(line) {
  return String(line || "").replace(/^(\*\*)?And (\w)/, (_, b, c) => `${b || ""}${c.toUpperCase()}`);
}
function boldQuestion(line) {
  const t = String(line || "").trim();
  if (!t || t.includes("**")) return t;
  return t.replace(/([^.!?。！？\n]*[?？])(?![\s\S]*[?？])/, (q) => `${q.match(/^\s*/)[0]}${bold(q.trim())}`);
}

function markOnboarded() {
  ctx.store.facts["_onboarded"] = new Date().toISOString();
  saveStore();
}

// ---------------------------------------------------------------------------
// Background scan — silent email/calendar fetch + LLM note extraction
// ---------------------------------------------------------------------------

// The readable text of a Gmail message: its plain part, wherever it sits.
function plainText(payload) {
  if (!payload) return "";
  if (payload.mimeType === "text/plain" && payload.body?.data) return Buffer.from(payload.body.data, "base64url").toString("utf8");
  for (const part of payload.parts || []) { const t = plainText(part); if (t) return t; }
  return "";
}

function firstName(v) {
  return v ? String(v).trim().split(/\s+/)[0] : null;
}

// Runs once per install. Returns the promise so a caller with nothing else
// to do (the watcher below) can hold the context open until it finishes; the
// conversational caller just lets it run. The finished mark is written at
// the end, so a second caller arriving mid-scan (the watcher, then the
// welcome screen's hello) is handed the scan already running rather than
// starting another: two ran, each a model call, the second rewriting what
// the first had found. It runs in a context of its own: a chat turn that
// starts it ends long before it does, and the turn's cleanup took the
// person's store from under it mid-read ("Google not connected", then no
// LLM), so the first look was lost until the watcher tried again.
let _scanning = null;
function startBackgroundScan(userId) {
  if (_scanning) return _scanning;
  _scanning = ctx.runWithInheritedContext(() => scanOnce(userId)).finally(() => { _scanning = null; });
  return _scanning;
}
function scanOnce(userId) {
  return (async () => {
    try {
      if (!isGoogleConnected()) return;
      if (getSettings().onboarding_scan) return;
      // No LLM yet (the free days' comes with the personal URL, moments
      // later): nothing is read now; the watch for Google (watchForFirstGoogle)
      // runs the scan once there is one. It used to fetch the mail, then stop
      // on "Choose a model for summaries in Settings." as an error.
      if (!require("./llm").hasInternalLlm(ctx.activeUserStore)) return;

      const t0 = Date.now();
      const since = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";
      // Fetch emails (last 30, headers + snippets)
      let emails = [];
      try {
        const listData = await googleApiRequest("GET",
          `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=30`
        );
        if (listData.messages) {
          for (const msg of listData.messages.slice(0, 30)) {
            try {
              const detail = await googleApiRequest("GET",
                `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From&metadataHeaders=Date&metadataHeaders=To`
              );
              const headers = detail.payload?.headers || [];
              const getHeader = (name) => headers.find((h) => h.name.toLowerCase() === name.toLowerCase())?.value || "";
              emails.push({
                subject: getHeader("Subject"),
                from: getHeader("From"),
                to: getHeader("To"),
                date: getHeader("Date"),
                snippet: detail.snippet,
              });
            } catch (e) { /* skip individual failures */ }
          }
        }
      } catch (e) {
        console.log(`Background scan email fetch failed: ${e.message}`);
      }
      console.log(`[Onboarding] scan: ${emails.length} emails fetched (${since()})`);

      // How they sign their own mail is the best evidence of what they are
      // called: an account name or an address can be a nickname or a formal
      // name nobody uses. Only the opening and closing lines are kept.
      const sent = [];
      try {
        const list = await googleApiRequest("GET", "https://gmail.googleapis.com/gmail/v1/users/me/messages?q=in:sent&maxResults=8");
        for (const msg of (list.messages || []).slice(0, 8)) {
          try {
            const detail = await googleApiRequest("GET", `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msg.id}?format=full`);
            const own = plainText(detail.payload).split(/\n(?:On .{0,200}wrote:|-{2,} ?Original Message|>)/)[0].trim();
            if (own) sent.push({ opening: own.slice(0, 120), closing: own.slice(-200) });
          } catch (_) { /* skip one */ }
        }
      } catch (e) {
        console.log(`Background scan sent-mail fetch failed: ${e.message}`);
      }

      // Fetch calendar events (next 14 days)
      let events = [];
      try {
        const now = new Date().toISOString();
        const twoWeeks = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000).toISOString();
        const calData = await googleApiRequest("GET",
          `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${encodeURIComponent(now)}&timeMax=${encodeURIComponent(twoWeeks)}&maxResults=30&singleEvents=true&orderBy=startTime`
        );
        // The calendar's own timezone comes with its events: where they set
        // their life's clock, a good first guess at where they are (asked,
        // never assumed). Reading the calendar itself would need a calendar
        // permission Closedhand does not ask for.
        if (typeof calData?.timeZone === "string" && calData.timeZone) await saveProfileSetting("calendar_timezone", calData.timeZone);
        events = (calData.items || []).map((e) => ({
          summary: e.summary,
          // All-day events by their last day: Google's end is the day after.
          ...require("./calendar-dates").googleEventTimes(e),
          location: e.location || null,
          attendees: (e.attendees || []).map((a) => a.email).slice(0, 5),
        }));
      } catch (e) {
        console.log(`Background scan calendar fetch failed: ${e.message}`);
      }
      console.log(`[Onboarding] scan: ${events.length} events fetched (${since()})`);

      if (emails.length === 0 && events.length === 0 && sent.length === 0) {
        console.log(`Background scan for ${userId}: no data found`);
        await saveProfileSetting("onboarding_scan", new Date().toISOString());
        return;
      }

      // LLM extraction — notes only, no welcome message
      const scanPrompt = `You are an AI assistant performing a background scan for a new user. Analyse the following email and calendar data and extract key facts about this person. Be concise and specific. ${require("./time-context").currentTimeContext(ctx.activeUserStore).text}

Only what can be read, never guessed. From signatures, From fields and the account itself, give:
- profile-name: the name they go by, as they sign their own sent mail and as people greet them
- profile-email: their main address
- profile-company: the company or business they clearly work for or run, if signatures or their own domain make it certain
- personal-plan: one personal plan the calendar or mail plainly shows, under way today or still to come: somewhere they will be (a trip, a stay, a personal event), as a short phrase starting "your" that says where or when, e.g. "your trip to Lisbon on 12 October" or "your stay in Porto until 7 October". Write places as they are usually written in English (Da Nang, not Đà Nẵng). An all-day event's end is its last day. Never something bought (a pass, card, ticket order or subscription), work, admin, bills, health, money or relationships. Leave it out if there is none.
- personal-plan-when: now if that plan is already under way today, soon if it is still to come.

SENT BY THEM (opening and closing lines, ${sent.length}):
${JSON.stringify(sent, null, 1)}

EMAILS (${emails.length}):
${JSON.stringify(emails, null, 1)}

CALENDAR (${events.length} events):
${JSON.stringify(events, null, 1)}

Respond ONLY with lines in KEY: VALUE format using exactly those keys. Leave out any key you are not certain of. No patterns, guesses about jobs, locations, timezones, contacts or events: recall already holds the mail itself.`;

      const { client: scanClient, model: scanModel } = getInternalClient(userId);
      if (!scanClient) throw new Error("no model available for the scan");
      // A model call with no ceiling can hang the whole scan; two minutes is
      // generous for a thousand tokens.
      const response = await Promise.race([
        scanClient.messages.create({
          model: scanModel,
          max_tokens: 1000,
          messages: [{ role: "user", content: scanPrompt }],
        }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("model call timed out after 120s")), 120000)),
      ]);
      console.log(`[Onboarding] scan: model replied (${since()})`);

      const scanResult = responseText(response) || "";

      // Parse notes — need to reload the user store since this runs async
      const userStore = await UserStore.load(userId);
      console.log(`[Onboarding] scan: store reloaded (${since()})`);
      const noteLines = scanResult.split("\n").filter((l) => l.match(/^[a-z][\w-]+:/i));
      const scanned = [];
      const ALLOWED = new Set(["profile-name", "profile-email", "profile-company"]);
      const scanNow = new Date().toISOString();
      for (const line of noteLines) {
        const colonIdx = line.indexOf(":");
        if (colonIdx > 0) {
          const key = line.substring(0, colonIdx).trim().toLowerCase().replace(/\s+/g, "-");
          const value = line.substring(colonIdx + 1).trim();
          // Two readings for first contact only, kept as settings, not facts.
          if (key === "personal-plan" && /^your\s/i.test(value) && value.length <= 80 && saysWhereOrWhen(value)) { await saveProfileSetting("welcome_highlight", value.replace(/[.\s]+$/, "")); continue; }
          if (key === "personal-plan-when" && /^(now|soon)$/i.test(value)) { await saveProfileSetting("welcome_highlight_when", value.toLowerCase()); continue; }
          // The scan reads; it does not guess. Anything beyond these three is
          // an inference about the person's life from their inbox, and it was
          // sitting in every prompt with the standing of a fact.
          if (!ALLOWED.has(key) || !value) continue;
          const name = key === "profile-name" ? value : (userStore.notes["profile-name"]?.value || userStore.notes["profile-name"] || null);
          userStore.notes[key] = { value, created: scanNow, lastAccessed: scanNow, accessCount: 0, category: "profile", subject: name || "the user", source: "setup scan" };
          scanned.push([key, value]);
        }
      }
      userStore.markDirty("facts"); // "notes" is only an alias for reading; the save writes "facts"
      await userStore.save();
      console.log(`[Onboarding] scan: ${scanned.length} notes saved (${since()})`);
      // The person may have said their name while the scan ran; a guess
      // that contradicts it goes (lib/name-guess.js).
      const chosen = (await require("./db").supabase.from("profiles").select("settings").eq("id", userId).maybeSingle()).data?.settings?.preferred_name;
      if (chosen) await correctNameGuess(userId, chosen, userStore);

      // These are the first things Closedhand knows about the user, and they
      // are written straight to the facts table rather than through pin_fact,
      // so nothing had mirrored them into data_vectors. The assistant knew
      // them from the prompt while Memory showed an empty half and
      // passive recall could not reach them, on every new install, in the
      // first hour. Failures are reported, never fatal: the facts are saved.
      const mirror = await _factVectors().mirrorFacts(userId, scanned);
      const gone = require("./account-gone").accountGone;
      if (mirror.failed.length > 0 && mirror.failed.every((f) => gone({ message: f.reason }))) {
        console.log("[Onboarding] the account was deleted; the first look stopped");
        return;
      }
      if (mirror.failed.length > 0) {
        console.log(`[Onboarding] ${mirror.failed.length} of ${scanned.length} scanned facts are not in Memory yet (${mirror.failed[0].reason}); they are saved and will mirror when next edited.`);
      }

      console.log(`Background scan complete for ${userId}: ${noteLines.length} notes saved, ${mirror.mirrored} mirrored to Memory`);
      // Recorded only once the notes are saved, so a scan that dies part way
      // (a timeout, a provider hiccup) is tried again on the next boot.
      await saveProfileSetting("onboarding_scan", new Date().toISOString());

      // Also scan for flight bookings
      try {
        const newFlights = await scanEmailsForFlights(userId);
        if (newFlights.length > 0) {
          console.log(`Background scan found ${newFlights.length} flights for ${userId}`);
          startFlightCheckForUser(userId);

          // Told the way every found flight is (lib/flights-scheduler.js): on
          // the chat apps chosen for updates, dated where the flight leaves.
          // This sent its own list to every linked app, dated in the server's
          // time zone.
          try {
            await require("./flights-scheduler").announceNewFlights(userId, ctx.activeUserStore || userStore, newFlights);
          } catch (notifyErr) {
            console.error(`Flight notification error for ${userId}: ${notifyErr.message}`);
          }
        }
      } catch (flightErr) {
        console.error(`Background flight scan error for ${userId}: ${flightErr.message}`);
      }
      // And bookings, so Upcoming is filled from the first sync's mail, which
      // during setup arrives before there is an LLM to read it (lib/llm.js
      // hasInternalLlm), rather than at the next mail or the six-hourly pass.
      try {
        const found = await require("./bookings").scanBookings(userId);
        if (found.new) console.log(`Background scan found ${found.new} booking(s) for ${userId}`);
      } catch (bookingErr) {
        console.error(`Background booking scan error for ${userId}: ${bookingErr.message}`);
      }
    } catch (e) {
      if (require("./account-gone").accountGone(e)) console.log("[Onboarding] the account was deleted; the first look stopped");
      else console.error(`Background scan error for ${userId}: ${e.message}`);
    }
  })();
}

// One sentence that proves the scan happened: something specific from the
// inbox or calendar, in Closedhand's own voice. Empty when there is nothing
// to say yet, so the opener stays clean rather than bluffing.
// Self-host: Google is connected on the setup page before any chat app, so
// nothing would trigger the scan until the first message. This watches for
// the connection and runs the scan then, so the opener already has something
// to say. Stops itself once the scan has run.
function watchForFirstGoogle() {
  let timer = null, tries = 0;
  const tick = async () => {
    if (_scanning) return;
    try {
      const { data } = await supabase.from("connections").select("user_id").eq("service", "google").limit(1);
      const row = data?.[0];
      if (!row) return;
      const { data: prof } = await supabase.from("profiles").select("settings").eq("id", row.user_id).single();
      if (prof?.settings?.onboarding_scan) { clearInterval(timer); return; }
      // Its own context bubble, not the per-user message queue: the queue
      // has a timeout sized for a chat turn, and a thirty-mail scan with a
      // model call at the end outlives it.
      await ctx.runWithInheritedContext(async () => {
        try {
          const userStore = await UserStore.load(row.user_id);
          // The scan reads the mail with the LLM. In setup Google often comes
          // before it (the free days' LLM arrives with the personal URL), and
          // a scan started then failed and never ran again: the next tick
          // looks again until there is one.
          try { getInternalClient(row.user_id, userStore); } catch (_) { return; }
          // Watched until the scan has saved (onboarding_scan, above): one
          // that failed on something passing (the LLM's proof running out
          // while setup's first sync filled the connection, 2026-12-08) is
          // tried again on a later tick, up to four times in all.
          if (++tries >= 4) clearInterval(timer);
          swapToCloudStore(userStore, row.user_id, null);
          console.log(`[Onboarding] Google connected; reading the inbox and calendar for ${row.user_id}`);
          await startBackgroundScan(row.user_id);
        } finally {
          cleanupUserContext();
        }
      });
    } catch (_) { /* next tick */ }
  };
  timer = setInterval(tick, 30000);
  tick();
}

// ---------------------------------------------------------------------------
// First contact: names first, the way meeting someone starts
// ---------------------------------------------------------------------------

function factValue(v) { return v && typeof v === "object" ? v.value : v; }
function sameName(a, b) { return !!a && !!b && a.toLowerCase() === b.toLowerCase(); }

// What the person is called: the name they chose in Settings, else a name two
// sources agree on (the inbox scan's reading of their own mail, the chat app's
// profile name, the Google or Microsoft account), else the likeliest one.
function knownName(settings, platformName) {
  if (settings.preferred_name) return firstName(settings.preferred_name) || settings.preferred_name;
  const scanned = firstName(factValue(ctx.store.facts["profile-name"]));
  const chat = firstName(platformName);
  const account = firstName(ctx.activeUserStore?.profile?.display_name || ctx.activeUserStore?.profile?.name);
  for (const [a, b] of [[scanned, chat], [scanned, account], [chat, account]]) {
    if (sameName(a, b)) return a;
  }
  return scanned || chat || account || null;
}

// The first words of the introductions, and their question alone, kept to be
// asked again. A name Closedhand has for them is how it greets them, and is
// theirs unless they say otherwise, as on setup's hello (helloLine), so the one
// question is Closedhand's own name. "Is it Sam? And what would you like to
// call me?" checked a name a hello had just used, and a lone name in reply
// could be either (2026-12-09). With no name for them, theirs is asked first.
function opener(name) {
  const asked = bold(name ? "What would you like to call me?" : "What should I call you, and what would you like to call me?");
  if (name) return { line: `Hey ${name}! Before we start, ${bold("what would you like to call me?")}`, asked };
  return { line: `Hey! Before anything else, ${bold("what should I call you, and what would you like to call me?")}`, asked };
}

// Setup's hello asks the first question itself, under "Hi Sam." in big
// letters, and the answer typed there comes to the web chat with the name it
// greeted them by (webapp/server.js /api/setup/hello `ask`, the same words).
// The conversation keeps the hello as Closedhand's first message, so the
// answer reads as the answer it is: setup said "Say hello back" while the
// names question had gone to WhatsApp, and a reply typed as a hello was taken
// for a name (2026-12-09). The name it greeted them by is theirs unless
// the answer says otherwise.
function helloLine(name) {
  const n = cleanName(name, 2);
  return n ? { line: `Hi ${n}. Before we start, ${bold("what would you like to call me?")}`, asked: bold("What would you like to call me?"), name: n }
    : { line: `Hello. ${bold("What should I call you, and what would you like to call me?")}`, asked: bold("What should I call you, and what would you like to call me?"), name: null };
}

function cleanName(v, words = 3) {
  const t = String(v || "").replace(/^(just|call me|it's|i'm|i am|my name is|my name's|you can call me)\s+/i, "")
    .replace(/[.!,]+$/, "").trim();
  return t ? t.split(/\s+/).slice(0, words).join(" ") : null;
}

// The reply, read by the model, so "Sam, and call yourself Max", "Max. I'm
// Sam" and "no, it's Sam" all land, and anything else in it is kept for after.
// greeted: the name they were greeted by, theirs unless they say otherwise.
// need.first: which name a reply that is only a name answers, the one the
// question asks for first ("user" or "bot"). need.opening: their first words,
// before Closedhand has said anything.
async function readNames(userId, text, greeted, need) {
  const t = String(text || "").trim();
  const before = (need.before || []).filter(Boolean);
  const got = await modelNames(userId, t, greeted, need, before) || plainNames(t, need);
  // A reply that is only a name answers the name asked for, whatever read it:
  // asked both in one message, a model took a bare "Richard" as the user's,
  // asked the assistant's name again, and then said "Nice to meet you,
  // Richard. Richard it is." The name they were greeted by, said back, is
  // theirs, never the assistant's.
  const bare = t.replace(/[.!,\s]+$/, "");
  if (nameLike(bare) && bare.split(/\s+/).length <= 3 && [got.user, got.bot].some((n) => sameName(n, bare))) {
    if (need.first === "bot" && !sameName(bare, greeted)) Object.assign(got, { user: null, bot: cleanName(bare), confirmed: null });
    else Object.assign(got, { user: cleanName(bare, 2), bot: null, confirmed: greeted && sameName(bare, greeted) ? true : got.confirmed });
  }
  // A name they greeted the assistant by is the assistant's, never theirs:
  // "hey wad bro", then "what could be better than wad? well ok you can
  // be wally", was met with "Nice to meet you, wad" (2026-12-08). In first
  // words, with nothing asked yet, it is no name they chose for it either.
  const greetedBy = calledMe(need.opening ? [...before, t] : before);
  if (got.user && greetedBy.some((n) => sameName(n, got.user))) Object.assign(got, { user: null, confirmed: null });
  if (need.opening && got.bot && greetedBy.some((n) => sameName(n, got.bot))) got.bot = null;
  if (!nameLike(got.user)) got.user = null;
  if (!nameLike(got.bot)) got.bot = null;
  got.declined = !!got.declined && !got.user && !got.bot;
  return got;
}

async function modelNames(userId, t, greeted, need, before) {
  try {
    const { client, model } = getInternalClient(userId);
    if (!client) return null;
    const prompt = `${before.length ? `A new user wrote to their personal assistant: ${before.map((b) => JSON.stringify(b)).join(", then ")}\nThe assistant ` : "A personal assistant meeting a new user "}${greeted ? `greeted them as ${greeted} and ` : ""}asked: ${JSON.stringify(need.asked)}
Their reply: ${JSON.stringify(t)}\nA reply that is only a name is ${need.first === "bot" ? "the assistant's" : "the user's own"}.
Return JSON only: {"user_name": string or null, "guess_confirmed": true, false or null, "bot_name": string or null, "declined": true or false, "place": string or null, "other": string or null}
- user_name: what the user says they themselves are called, without filler like "call me". Never a name they call the assistant, here or before. null if they don't say, or if it is nothing a person could be called (a keyboard slip like "sdkfjh", a sentence).
- guess_confirmed: ${greeted ? `false if they say they are not ${greeted}, true if they say they are, otherwise null` : "null"}.
- bot_name: the name they give the assistant, at most three words. null if they don't give one, or if it is nothing anyone could be called (a keyboard slip like "sdkfjh", a sentence).
- declined: true if they would rather not give names or skip the question ("not telling you", "doesn't matter"). A refusal is never a name.
- place: the town, city or country they say they are in now, as it is usually written in English, or null.
- other: any question or request in the reply that is not about names or where they are, word for word, or null.`;
    const res = await require("./task-model").modelCall(client, { model, max_tokens: 160, messages: [{ role: "user", content: prompt }] }, { timeoutMs: 20000 });
    const json = JSON.parse(((responseText(res) || "").match(/\{[\s\S]*\}/) || ["{}"])[0]);
    return { user: cleanName(json.user_name, 2), bot: cleanName(json.bot_name), confirmed: typeof json.guess_confirmed === "boolean" ? json.guess_confirmed : null,
      declined: json.declined === true, place: json.place ? String(json.place).trim().slice(0, 60) : null, other: json.other ? String(json.other).trim() : null };
  } catch (e) {
    console.log(`[Onboarding] names read without the model: ${e.message}`);
    return null;
  }
}

// Read plainly: a refusal is a refusal ("not telling you" once became the
// assistant's name), and a bare no refuses what was asked, as no question
// asks a yes or no. "I'm Sam" or "no, Sam" is their own name, "you're Max"
// the assistant's; a name on its own answers the name asked for first.
const MINE = /^(?:i'?m|i am|my name is|my name's|(?:you can )?call me|no|nope|nah)[,!.\s]+(?=\S)/i;
const YOURS = /^(?:you'?re|you are|you can be|be|call yourself|i'?ll call you)\s+(?=\S)/i;
function plainNames(t, need) {
  // First words answered no question: read plainly, "Find my train booking"
  // would be a name, so they are answered as themselves.
  if (need.opening) return { user: null, confirmed: null, bot: null, other: t || null };
  if (DECLINE.test(t) || /^(no|nope|nah)[\s.!,]*$/i.test(t) || japaneseAnswer(t) === "no") return { user: null, confirmed: null, bot: null, declined: true, other: null };
  const split = splitLeadingAnswer(t);
  if (isNotAnAnswer(split.answer)) return { user: null, confirmed: null, bot: null, other: t || null };
  if (/^(yes|yeah|yep|yea|ye|correct|that's right|that's me)\b/i.test(split.answer) || japaneseAnswer(split.answer) === "yes") return { user: null, confirmed: true, bot: null, other: split.rest };
  const mine = MINE.test(split.answer), yours = YOURS.test(split.answer);
  const word = cleanName(split.answer.replace(MINE, "").replace(YOURS, ""));
  if (!nameLike(word)) return { user: null, confirmed: null, bot: null, other: t };
  return mine || (!yours && need.first === "user") ? { user: cleanName(word, 2), confirmed: null, bot: null, other: split.rest }
    : { user: null, confirmed: null, bot: word, other: split.rest };
}

// A keyboard slip is no name: "hdjfhbfwfrsr", typed under setup's hello,
// became Closedhand's (2026-12-09). Six consonants running, or a long word in
// Latin letters with no vowel, is no name a person gives; a name in another
// script is left to the model.
function nameLike(v) {
  const t = String(v || "").trim();
  if (!t) return false;
  if (/[^\p{L}\p{N}' .-]/u.test(t)) return false;
  return t.split(/\s+/).every((w) => !/[bcdfghjklmnpqrstvwxz]{6,}/i.test(w) && (!/^[a-z'-]+$/i.test(w) || w.length < 5 || /[aeiouy]/i.test(w)));
}

// A plan is somewhere they will be, so its phrase says where or when: "your
// digital 26-30 Railcard (1 Year)", a card bought, became "I see you're in the
// middle of" in a setup run (2026-12-08).
function saysWhereOrWhen(phrase) {
  return /\b(to|in|at|on|until|till|from|this|next|tomorrow|tonight|today|weekend)\s+\S/i.test(phrase)
    || /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b/i.test(phrase);
}

// The names someone greeted the assistant by: "hey wad bro", "morning Robin".
const NOT_A_NAME = /^(there|you|bro|mate|man|dude|guys|all|everyone|again|buddy|pal|babe|boss|chief|friend|closedhand|it|yo|hi|hey|hello)$/i;
function calledMe(said) {
  return said.map((m) => (String(m || "").trim().match(/^(?:hey|hi|hiya|hello|yo|oi|morning|evening|good morning|good evening)[,!\s]+([a-z][\w'-]*)/i) || [])[1])
    .filter((n) => n && !NOT_A_NAME.test(n));
}

// The names a reply gave, said back in the reply to it, in one line and in
// the order given: "Sam it is" in one message and "Max it is" in a later one,
// with other talk between, left it unclear which name was whose (2026-12-09).
function metLine(text, user, bot) {
  const at = (name) => { const i = String(text || "").toLowerCase().indexOf(name.toLowerCase()); return i < 0 ? Infinity : i; };
  return [user && { at: at(user), says: `Nice to meet you, ${user}.` }, bot && { at: at(bot), says: `${bot} it is.` }]
    .filter(Boolean).sort((a, b) => a.at - b.at).map((p) => p.says).join(" ");
}

// Introductions end with one message of their own, set out to be taken in
// at a glance: that they are done, a plan of theirs the scan found (a trip, an
// event, never work or admin; one under way is not "coming up"), then what is
// worth knowing, each with its point in bold, and two things to try, in
// quotes. Its parts had been glued to whatever came before ("You can message
// me in the web chat or on WhatsApp" after a weather forecast) and sent with
// nothing to say what they were ("There's nothing to organise" read as a
// reply to the person, 2026-12-09). It is shown in every place they talk to
// Closedhand, so each place is named, never "here" (2026-12-06): `here`, where
// introductions end ("web" or a chat app's name), named first, then each chat
// app linked (`apps`); with none, where to link one. `ack` answers their last
// reply ("Got it, Lisbon."), above it.
const TRY = "Try \u201cremind me to call the dentist tomorrow at 9\u201d, or \u201cremember my car's MOT is due in May\u201d.";
function welcomeText(name, ack, highlight, when, { here = "web", apps = [] } = {}) {
  const mention = !highlight ? "" : when === "now"
    ? ` I see you're in the middle of ${highlight}, so I'll keep an eye on that.`
    : ` Looks like ${highlight} is coming up, so I'll keep an eye on that.`;
  const places = [here, ...(here === "web" ? [] : ["web"]), ...apps.filter((a) => a !== here)].map((p) => p === "web" ? "in the web chat" : "on " + p);
  const everywhere = places.length > 1
    ? `${bold("One conversation, everywhere.")} Message me ${places.slice(0, -1).join(", ")} or ${places.at(-1)}, and it's the same conversation whichever you use.`
    : `${bold("On your phone too.")} [Connect a chat app](/dashboard#connections) to message me from it.`;
  const done = `${bold(`You're all set${name ? `, ${name}` : ""}.`)}${mention}`;
  // The tips once per place: a chat app pins them (lib/shortcuts.js) right
  // after this message, so there they are left to the pin (both, back to
  // back, read as a repeat, 2026-12-10); the web chat pins nothing.
  const worth = [everywhere, ...(here === "web" ? require("./shortcuts").TIPS : [])].map((l) => `- ${l}`).join("\n");
  return [ack, done, worth, TRY].filter(Boolean).join("\n\n");
}

// Where the person probably is, and what gives it away: a stay booked over
// today, their calendar's own timezone, their phone number's country. Each is
// a guess to put to them, never something to assume.
const DIAL = { "44": "the UK", "1": "North America", "61": "Australia", "64": "New Zealand", "353": "Ireland", "33": "France",
  "49": "Germany", "34": "Spain", "39": "Italy", "31": "the Netherlands", "81": "Japan", "82": "South Korea", "84": "Vietnam",
  "65": "Singapore", "66": "Thailand", "91": "India", "971": "the UAE", "27": "South Africa", "55": "Brazil", "52": "Mexico" };
function cityOf(location) {
  const parts = String(location || "").split(",").map((x) => x.trim()).filter(Boolean);
  return parts.length >= 3 ? parts[parts.length - 2] : parts[0] || null;
}
async function placeClues(userId, chatId) {
  const clues = [];
  try {
    const now = Date.now();
    const stay = (await require("./bookings").listUpcoming(userId, { days: 1 }))
      .find((b) => b.kind === "hotel" && b.location && Date.parse(b.starts_at) <= now);
    const city = stay && cityOf(stay.location);
    if (city) clues.push({ place: city, why: "the stay you've got booked there", current: true });
  } catch (_) { /* no bookings to go on */ }
  const tz = getSettings().calendar_timezone;
  if (tz && tz.includes("/")) {
    const city = tz.split("/").pop().replace(/_/g, " ");
    if (!clues.some((c) => c.place === city)) clues.push({ place: city, why: `your calendar running on ${city} time` });
  }
  const digits = /@s\.whatsapp\.net$/.test(String(chatId || "")) ? String(chatId).split("@")[0].split(":")[0] : "";
  const code = ["971", "353", "44", "61", "64", "33", "49", "34", "39", "31", "81", "82", "84", "65", "66", "91", "27", "55", "52", "1"].find((c) => digits.startsWith(c));
  if (code) clues.push({ place: DIAL[code], why: `your number being from ${DIAL[code]}`, weak: true });
  return clues.slice(0, 3);
}

// The question, written by the model from the clues so it can be playful
// and notice when they disagree (a phone number from one country, a clock
// set to another); a plain
// template when there is no model.
async function placeQuestion(userId, clues) {
  if (!clues.length) return "And where are you these days? A city's plenty, so I get your timezone right.";
  try {
    const { client, model } = getInternalClient(userId);
    if (client) {
      const prompt = `You are a personal assistant getting to know someone. Ask where they are now, in one or two short sentences (under 30 words), warm and a little playful. Make your best guess from these clues and say what gave it away; if clues disagree, notice it lightly. Ask whether that is where they are, or if they have moved on. No emdashes. No mention of data, scanning or evidence.
Clues: ${clues.map((c) => `${c.place} (${c.why}${c.current ? ", covers today" : ""}${c.weak ? ", weak" : ""})`).join("; ")}`;
      const res = await Promise.race([client.messages.create({ model, max_tokens: 90, messages: [{ role: "user", content: prompt }] }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), 20000))]);
      const line = (responseText(res) || "").trim().replace(/\s+/g, " ");
      if (line && line.length < 220 && !line.includes("\u2014")) return line;
    }
  } catch (_) { /* the template below */ }
  const c = clues.find((x) => !x.weak) || clues[0];
  return c.current ? `Still in ${c.place}, or have you moved on?` : `Is ${c.place} where you are at the moment?`;
}

async function readPlace(userId, text, clues) {
  const t = String(text || "").trim();
  try {
    const { client, model } = getInternalClient(userId);
    if (client) {
      const prompt = `A personal assistant asked a user where they are${clues[0] ? `, guessing ${clues[0].place}` : ""}. Their reply: ${JSON.stringify(t)}
Return JSON only: {"place": string or null, "written": string or null, "agrees": true, false or null, "wants_guess": true or false, "skip": true or false, "other": string or null}
- place: the town, city or country they say they are in now, as it is usually written in English, any misspelling put right, or null.
- written: that place exactly as they typed it, or null.
- agrees: true if they confirm the guess, false if they say it is wrong, otherwise null.
- wants_guess: true if they ask the assistant to guess ("guess", "you tell me").
- skip: true if they would rather not say.
- other: any question or request in the reply not about where they are, word for word, or null.`;
      const res = await Promise.race([client.messages.create({ model, max_tokens: 100, messages: [{ role: "user", content: prompt }] }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("timed out")), 20000))]);
      const json = JSON.parse(((responseText(res) || "").match(/\{[\s\S]*\}/) || ["{}"])[0]);
      return { place: json.place ? String(json.place).trim().slice(0, 60) : null, written: json.written ? String(json.written).trim().slice(0, 60) : null,
        agrees: typeof json.agrees === "boolean" ? json.agrees : null,
        wantsGuess: json.wants_guess === true, skip: json.skip === true, other: json.other ? String(json.other).trim() : null };
    }
  } catch (_) { /* the plain reading below */ }
  if (/^(guess|you (tell me|guess)|go on,? guess|have a guess)\b/i.test(t)) return { place: null, agrees: null, wantsGuess: true, skip: false, other: null };
  const plainly = japaneseAnswer(t);
  if (plainly) return { place: null, agrees: plainly === "yes", wantsGuess: false, skip: false, other: null };
  if (/^(yes|yeah|yep|yea|ye|correct|that's right|still here|still there)\b/i.test(t)) return { place: null, agrees: true, wantsGuess: false, skip: false, other: null };
  if (/^(skip|pass|rather not|no thanks|nah|n\/a)\b/i.test(t) || t.length < 2) return { place: null, agrees: null, wantsGuess: false, skip: true, other: null };
  if (/\?\s*$/.test(t)) return { place: null, agrees: null, wantsGuess: false, skip: false, other: t };
  // "No" to the guess is no place ("Got it, no."): "no, Leeds" says where.
  const nay = t.match(/^(?:no|nope|not really|not quite|wrong)\b[\s,.!]*(?:(?:i'?m|im) (?:in|at) |in )?([\s\S]*)$/i);
  if (nay) return { place: nay[1].trim() ? nay[1].trim().slice(0, 60) : null, agrees: false, wantsGuess: false, skip: false, other: null };
  return { place: t.replace(/^(i'm in|im in|in|based in|living in)\s+/i, "").slice(0, 60), agrees: null, wantsGuess: false, skip: false, other: null };
}

// A place name to coordinates and its timezone, so reminders land at the
// right hour. Null when it can't be found.
async function locate(place) {
  try {
    // In English: OpenStreetMap otherwise names a place in its own language.
    const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(place)}&format=json&limit=1&accept-language=en`,
      { headers: { "User-Agent": "ClosedHand/1.0 (https://closedhand.com)" } });
    const hit = (await res.json())[0];
    if (!hit) return null;
    const latitude = parseFloat(hit.lat), longitude = parseFloat(hit.lon);
    const timezone = await require("./timezone").fetchTimezoneFor(latitude, longitude);
    return { name: hit.display_name.split(",")[0].trim(), latitude, longitude, ...(timezone ? { timezone } : {}), updated: new Date().toISOString() };
  } catch (_) { return null; }
}

// Where they say they are, kept, and said back by the name the map knows it
// by, with the time their reminders keep. meant: a place put to them as "Did
// you mean ...?", already looked up.
async function settle(place, meant = null) {
  const loc = (meant && samePlace(place, meant.name) && meant.loc) || await locate(place);
  if (!loc) return `Got it, ${place}.`;
  ctx.store.location = loc;
  await saveProfileSetting("location", loc);
  return loc.timezone ? `Got it, ${loc.name}. I'll keep your reminders on ${loc.name} time.` : `Got it, ${loc.name}.`;
}

// One place however it is written: "Da Nang" is "Đà Nẵng" and "da nang".
function placeKey(v) {
  return String(v || "").normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/đ/g, "d").replace(/[^\p{L}\p{N}]/gu, "");
}
function samePlace(a, b) { return !!placeKey(a) && placeKey(a) === placeKey(b); }

// A chat app linked after introductions (they happen once, wherever came
// first): a short "same me, here too", never the questions again.
function hereTooLine(app) {
  const s = getSettings();
  return `Hey${s.preferred_name ? " " + s.preferred_name : ""}, it's ${s.bot_name || "Closedhand"}, here on ${app} too. Same conversation as everywhere else, so carry on wherever suits.`;
}

async function finishIntroductions(userId, chatId, said, request, ack, places) {
  const settings = getSettings();
  const asked = asksSomething(request);
  const line = welcomeText(settings.preferred_name || null, ack, settings.welcome_highlight || null, settings.welcome_highlight_when || null, places);
  // Which messages were introductions, so "pick up where you left off" never
  // offers a chat that was only hello and names: this last exchange counts
  // unless it answered something they asked.
  const before = getConversation(userId).length;
  await saveProfileSetting("intro", { thread: ctx.activeThreadId || ctx.activeUserStore?.activeThreadId || null, messages: asked ? before : before + (said ? 2 : 1) });
  await saveProfileSetting("onboarding_step", "done");
  for (const key of ["onboarding_asked", "onboarding_name_asks", "onboarding_place_asks", "onboarding_place_meant", "onboarding_place_said", "onboarding_greeted"]) await saveProfileSetting(key, null);
  markOnboarded();
  await reply(userId, chatId, said, request, line);
}

// here and apps: where they are and the chat apps linked, for the welcome
// (welcomeText). hello: what setup's hello asked under the name it greeted
// them by ({ name }), when the words come from its box (helloLine).
async function handleOnboardingMessage(userId, chatId, text, { platformName = null, here = "web", apps = [], hello = null } = {}) {
  const places = { here, apps };
  const settings = getSettings();
  await require("./in-their-language").heard(text);
  // Earlier versions asked one thing at a time; a person part way through
  // those carries on here.
  const step = { name_bot: "names", greet_user: "names" }[settings.onboarding_step] || settings.onboarding_step || null;
  // The name they were greeted by (setup's hello, or the opener here): theirs
  // unless they say otherwise, never asked about. False once they have.
  const greeted = settings.onboarding_greeted || null;

  if (step && step !== "done" && text && standsAside(userId, text)) {
    await aside(userId, chatId, text);
    return;
  }

  if (!step) {
    // The LLM's connection is proved now, while they read the opener: every
    // new one proves its enclave first (12 to 17 s in a setup run), and their
    // first reply paid it, or timed out on it (2026-12-07). Reading their
    // reply uses the background role, the conversation the chat one.
    for (const role of ["background", "chat"]) require("./llm").warmRole(role);
    startBackgroundScan(userId);
    // Setup's hello asked the first question: it is Closedhand's first
    // message, and what they typed under it is the answer to it.
    if (hello) {
      const h = helloLine(hello.name);
      await saveProfileSetting("onboarding_greeted", h.name);
      await saveProfileSetting("onboarding_asked", h.asked);
      await saveProfileSetting("onboarding_name_asks", 1);
      await updateOnboardingStep("names");
      const via = ctx.activePlatform || "web";
      getConversation(userId).push({ role: "assistant", content: h.line, via });
      saveStore();
      await require("./one-chat").after({ userId, via, said: null, reply: h.line }).catch((e) => console.warn(`[one-chat] ${e.message}`));
      if (text) await handleOnboardingMessage(userId, chatId, text, { platformName, here, apps });
      return;
    }
    const name = knownName(settings, platformName);
    if (name && !settings.preferred_name) await saveProfileSetting("onboarding_greeted", name);
    const first = opener(name);
    // First words that say or ask something are read as the reply to the
    // names question, so a name in them is taken and what they ask is
    // answered with the question at its end, its first ask: "Hi, I'm Sam,
    // what can you do?" is never answered and then called by the account's name.
    const said = asksSomething(text);
    // The reply is read against the question asked, and it is what is asked
    // again after anything else they say.
    await saveProfileSetting("onboarding_asked", first.asked);
    // Asked once the reply to them asks it (a command's: after it, aside).
    await saveProfileSetting("onboarding_name_asks", said && !standsAside(userId, text) ? 0 : 1);
    // Set before any answer is written, so a message sent meanwhile is read
    // as the reply to this, not met with a second hello.
    await updateOnboardingStep("names");
    if (said) await handleOnboardingMessage(userId, chatId, text, { platformName, here, apps });
    // text is null when Closedhand opens the conversation itself.
    else await reply(userId, chatId, text, null, first.line);
    return;
  }

  if (step === "ask_location") {
    await finishIntroductions(userId, chatId, text, null, null, places);
    return;
  }

  if (step === "place") {
    const clues = Array.isArray(settings.onboarding_clues) ? settings.onboarding_clues : [];
    // A place put to them as "Did you mean ...?" (below): this replies to it.
    const meant = settings.onboarding_place_meant || null;
    const got = await readPlace(userId, text, meant ? [{ place: meant.name }] : clues);
    // "Guess", "you tell me": it does, and says what gave it away.
    if (got.wantsGuess && !meant) {
      const line = clues.length ? `My money's on ${clues[0].place}, going by ${clues[0].why}. ${bold("Close?")}` : `Nothing to go on yet, so you'll have to tell me. ${bold("Where are you?")}`;
      await saveProfileSetting("onboarding_asked", line);
      await reply(userId, chatId, text, got.other, line, { question: line });
      return;
    }
    let place = got.place || (got.agrees === true ? (meant ? meant.name : clues[0]?.place) : null) || null;
    // Not the place it was taken for: what they typed stands, unless they name another.
    if (meant && got.agrees === false && (!got.place || samePlace(got.place, meant.name))) place = got.written && !samePlace(got.written, meant.name) ? got.written : meant.written;
    // Not where they are but something else, or a no to the guess with no
    // place in its stead: answered, and asked once more. A weather question
    // in its place ended introductions with the question dropped (2026-12-09).
    const asks = Number(settings.onboarding_place_asks) || 1;
    if (!place && !got.skip && (got.other || got.agrees === false) && asks < 2) {
      const asked = got.agrees === false && !got.other ? `${bold("Where are you, then?")} A city's plenty, so I get your timezone right.` : settings.onboarding_asked || bold("Where are you these days?");
      await saveProfileSetting("onboarding_place_asks", asks + 1);
      if (asked !== settings.onboarding_asked) await saveProfileSetting("onboarding_asked", asked);
      await reply(userId, chatId, text, got.other, asked, { question: asked });
      return;
    }
    // Typed one way and read as a place written another (a slip of the keys),
    // it is put to them, never said back as typed: a misspelt town was echoed
    // in the welcome, while later answers knew the town (2026-12-09). Asked
    // only while a question is still to be had; after that the place is
    // taken as read, and the welcome names it.
    if (place && place === got.place && got.written && !samePlace(got.written, got.place) && got.agrees !== true && asks < 2) {
      const question = bold(`Did you mean ${place}?`);
      await saveProfileSetting("onboarding_place_meant", { name: place, written: got.written, loc: await locate(place) });
      await saveProfileSetting("onboarding_place_asks", asks + 1);
      await saveProfileSetting("onboarding_asked", question);
      await reply(userId, chatId, text, got.other, question, { question });
      return;
    }
    const ack = place ? await settle(place, meant) : got.other ? null : "No problem, tell me any time.";
    await finishIntroductions(userId, chatId, text, got.other, ack, places);
    return;
  }

  if (step === "names") {
    const have = { user: settings.preferred_name || null, bot: settings.bot_name || null };
    const asked = settings.onboarding_asked || opener(greeted).asked;
    // What they said before the question, as a name they greeted Closedhand by
    // is never theirs.
    const before = getConversation(userId).filter((m) => m.role === "user" && typeof m.content === "string").slice(-2).map((m) => m.content.slice(0, 300));
    // A name they would rather not give is never asked for again, and the
    // names are asked twice at most: after that, introductions go on without
    // them (2026-12-06: "not telling you" met "And is it Sam?" each time).
    // None yet: these are their first words, read before anything was asked.
    const asks = Number(settings.onboarding_name_asks ?? 1);
    const opening = asks === 0;
    // A name on its own answers the name the question asks for first; as
    // first words, it is theirs.
    const first = opening || (!have.user && !greeted) ? "user" : !have.bot ? "bot" : "user";
    const got = await readNames(userId, text, greeted, { asked, first, before, opening });
    const named = got.bot && !have.bot ? got.bot : null;
    if (named) {
      await saveProfileSetting("bot_name", got.bot);
      have.bot = got.bot;
      require("./telegram-name").showName(got.bot);
    }
    if (greeted && got.confirmed === false) await saveProfileSetting("onboarding_greeted", false);
    const user = got.user || (got.confirmed !== false && greeted) || null;
    const given = got.user && !have.user ? got.user : null;
    if (user && !have.user) {
      await saveProfileSetting("preferred_name", user);
      await correctNameGuess(userId, user);
      ctx.store.facts["profile-name"] = user;
      // Not awaited: an embed round trip would sit in front of the next line.
      _mirrorInBackground(userId, "profile-name", user);
      have.user = user;
    }
    // Where they are, said with their names, is not asked for later.
    const told = got.place || settings.onboarding_place_said || null;
    if (got.place && !settings.onboarding_place_said) await saveProfileSetting("onboarding_place_said", got.place);
    // A reply that tells nothing about names (a refusal, a remark, a keyboard
    // slip) is answered as itself; a reply with a name is met by the name it
    // gave. A name taken from the greeting answers nothing they said.
    const answered = !!(named || got.user || got.confirmed != null);
    const request = got.other || (answered ? null : text);
    const met = metLine(text, given, named);
    if ((have.user && have.bot) || got.declined || asks >= 2) {
      if (told) {
        await finishIntroductions(userId, chatId, text, request, [met, await settle(told)].filter(Boolean).join(" "), places);
        return;
      }
      const clues = await placeClues(userId, chatId);
      const question = boldQuestion(await placeQuestion(userId, clues));
      const line = met ? `${met} ${question}` : question;
      await saveProfileSetting("onboarding_asked", question);
      await saveProfileSetting("onboarding_clues", clues);
      await saveProfileSetting("onboarding_place_asks", 1);
      await updateOnboardingStep("place");
      await reply(userId, chatId, text, request, line, { lead: met, question, failed: answered ? COULD_NOT : "No problem." });
      return;
    }
    // Ask only for what is still missing, after the name they just gave. Said
    // back to a hello, with one. Before Closedhand has said a word, the name
    // it has for them is in the question, so they see it and can put it right.
    const again = bold(!have.user && !have.bot ? "What should I call you, and what would you like to call me?"
      : !have.user ? "And what should I call you?" : opening && !given ? `What would you like to call me, ${have.user}?` : "And what would you like to call me?");
    await saveProfileSetting("onboarding_asked", again);
    await saveProfileSetting("onboarding_name_asks", asks + 1);
    const line = met ? `${met} ${again}` : GREETING.test(String(text || "").trim()) ? `Hi! ${fresh(again)}` : again;
    await reply(userId, chatId, text, request, line, { lead: met, question: again });
    return;
  }

  if (step === "done") { if (!ctx.store.facts["_onboarded"]) markOnboarded(); return; }
  // Shouldn't happen, but recover gracefully: treat as complete.
  await saveProfileSetting("onboarding_step", "done");
  markOnboarded();
  saveStore();
}

// ---------------------------------------------------------------------------
// Platform welcome (existing users adding a new platform)
// ---------------------------------------------------------------------------

async function generatePlatformWelcome(userId, chatId, platform) {
  try {
    const userStore = await UserStore.load(userId);
    swapToCloudStore(userStore, userId, chatId);

    const notes = ctx.store.facts || {};
    const conversation = getConversation(userId);
    const isExistingUser = !!notes["_onboarded"];
    const settings = userStore.profile?.settings || {};
    const botName = settings.bot_name || "Closedhand";

    if (!isExistingUser) {
      return `${platform} linked! You're all set. Say hello and I'll get to know you.`;
    }

    const notesSummary = Object.entries(notes)
      .filter(([k]) => !k.startsWith("_"))
      .slice(0, 15)
      .map(([k, v]) => `${k}: ${v}`)
      .join("\n");

    const recentMessages = conversation.slice(-6)
      .map(m => `${m.role}: ${typeof m.content === "string" ? m.content.substring(0, 150) : "[media]"}`)
      .join("\n");

    const connectedServices = [];
    if (isGoogleConnected()) connectedServices.push("Gmail", "Calendar", "Drive");
    if (isShopifyConnected()) connectedServices.push("Shopify");

    const welcomePrompt = `You are ${botName}, a personal AI assistant. The user just connected you on ${platform}. They already use you on another chat app and are now adding ${platform} too. Their conversation history carries across all their chat apps and the web chat.

What you know about them:
${notesSummary || "No notes saved yet."}

Recent conversation:
${recentMessages || "No recent messages."}

Connected services: ${connectedServices.join(", ") || "None yet"}

Write a short welcome message (2-3 sentences) for this ${platform} connection. Be warm and familiar: you know this person. Reference something specific you know about them (a name, a recent topic, an upcoming event). Make it clear their conversation continues seamlessly here. Don't be cheesy or over-the-top. No bullet points, no emojis.`;

    const { client: internalClient, model: internalModel } = getInternalClient(userId);
    const response = await internalClient.messages.create({
      model: internalModel,
      max_tokens: 200,
      messages: [{ role: "user", content: welcomePrompt }],
    });

    const welcome = responseText(response)?.trim();
    if (welcome) return welcome;
  } catch (e) {
    console.error(`Platform welcome error: ${e.message}`);
  } finally {
    cleanupUserContext();
  }

  return `${platform} linked! Your conversation carries over from your other chat apps and the web chat, so pick up right where you left off.`;
}

// ---------------------------------------------------------------------------
// Feedback
// ---------------------------------------------------------------------------


module.exports = { handleOnboardingMessage, hereTooLine, generatePlatformWelcome, startBackgroundScan, watchForFirstGoogle, helloLine, nameLike };
