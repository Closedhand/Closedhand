// Setting up Closedhand Managed Models (included-ai.js) on this
// computer, when claiming the personal URL brings its key
// (phone-registration.js). The key is kept sealed, then checked and saved as
// the models the way a key the person pastes in is (model-config.js), so it
// works exactly like their own: through NEAR AI, the provider closedhand.com
// names today, that is private inference (near-private.js), and pictures go to
// the LLM when it reads them, else to the vision language model on this
// computer. A person who has set up an LLM
// provider of their own keeps it; the included key waits beside it.
const KEY = /^sk-[A-Za-z0-9_-]{20,200}$/;
const MODEL = /^[a-z0-9][a-z0-9._-]*\/[a-z0-9._:-]+$/i;
// A provider closedhand.com names, one whose address Closedhand knows.
const knownProvider = (name) => typeof name === "string" && Object.prototype.hasOwnProperty.call(require("./model-policy").BASES, name);

// The chat model's name as people read it ("DeepSeek V4.1 Flash,
// uncensored"), as closedhand.com gives it, else its ID's last part.
function modelName(models) {
  const given = typeof models?.name === "string" ? models.name.replace(/[<>]/g, "").trim().slice(0, 80) : "";
  return given || String(models?.chat || "").split("/").pop();
}

// Which provider and models do which job, as closedhand.com gave them:
// support and background tasks fall back to the chat model.
function pickOf(models) {
  const valid = (id) => MODEL.test(String(id || ""));
  return { provider: models.provider, chat: models.chat, background: valid(models.background) ? models.background : models.chat,
    tasks: valid(models.tasks) ? models.tasks : models.chat, name: modelName(models) };
}

// The account's settings. No account (before setup, or once it is deleted)
// is said as that (gone), apart from a database that could not be read,
// which keeps its own error as the cause, for the log.
async function settings() {
  const { supabase } = require("./db");
  const { getAdminUserId } = require("./admin");
  const { data, error } = await supabase.from("profiles").select("settings").eq("id", getAdminUserId()).maybeSingle();
  if (error) throw new Error("Could not load the settings.", { cause: error });
  if (!data) throw Object.assign(new Error("This Closedhand has no account."), { gone: true });
  return data.settings || {};
}

// Keep the key a claim brought (or closedhand.com later handed over), and set
// the models up with it in the background: the claim never waits for the
// model check. keep: what is already known about it (its plan).
async function receive(included, { keep = {} } = {}) {
  const chat = included?.models?.chat;
  if (!KEY.test(String(included?.key || "")) || !MODEL.test(String(chat || "")) || !knownProvider(included.models.provider)) return false;
  const models = pickOf(included.models);
  const { supabase } = require("./db");
  const { getAdminUserId } = require("./admin");
  await require("./settings-patch").patchSettings(supabase, getAdminUserId(), { set: {
    included_api_key: require("./model-policy").sealKey(included.key),
    included_ai: { ...keep, models, name: models.name, at: new Date().toISOString() },
  } });
  // A check that fails is recorded: setup says so, with Try again, and the
  // hourly check tries again (retry).
  use({ unlessOwn: true, fresh: true }).catch(async (e) => {
    console.error("[included ai] the models were not set up:", e.message);
    await require("./settings-patch").patchSettings(supabase, getAdminUserId(), { set: { included_ai: { ...keep, models, at: new Date().toISOString(), error: String(e.message || "check failed").slice(0, 200) } } }).catch(() => {});
  });
  return true;
}

// Use the included key for the models. unlessOwn: leave an LLM provider the
// person set up themselves in place. fresh: the key was only just made.
async function use({ unlessOwn = false, fresh = false } = {}) {
  const before = await settings();
  const key = require("./model-policy").openKey(before.included_api_key);
  const models = before.included_ai?.models;
  if (!key || !models?.chat || !knownProvider(models.provider)) throw new Error("This Closedhand has no plan from closedhand.com to switch to.");
  const own = () => unlessOwn && !!before.model_config && !before.model_config.included;
  if (own()) return false;
  // The last check of these same models with this same key is reused
  // (checkedFor, below). Where they are checked, the connection the check
  // needs is opened now, beside the model list: NEAR AI's is proven before
  // anything is sent (model-wire.js warm), which took most of a check's time.
  const kept = checkedFor(before);
  if (!kept || fresh) for (const m of new Set([models.chat, models.tasks].filter(Boolean))) require("./model-wire").warm(require("./model-policy").connection({ provider: models.provider, apiKey: key }), m);
  const modelConfig = require("./model-config");
  const input = {
    primary: { provider: models.provider, apiKey: key }, model: models.chat,
    backgroundMode: models.background === models.chat ? "same" : "separate", backgroundModel: models.background,
    tasksModel: models.tasks && models.tasks !== models.chat ? models.tasks : null,
  };
  // NEAR takes a few seconds to accept a key it has just made (seven to nine
  // when tried): refused then, it is checked again a few times before giving up.
  let waits = fresh ? 4 : 0;
  const prepare = async (vision) => {
    for (;;) {
      try { return await modelConfig.prepare({ ...input, ...vision }, before); }
      catch (error) {
        if (!waits || error.status !== 401) throw error;
        waits--;
        await new Promise((resolve) => setTimeout(resolve, NEW_KEY_WAIT));
      }
    }
  };
  // Pictures and videos by the chat LLM when it reads them, checked with a
  // real image and clip; else by the vision language model on this computer,
  // so an image check never stops the models being used. The last check of
  // these same models with this same key is reused (checkedFor): switching
  // back to them is at once, where the check took a minute or two each time.
  const config = kept && !fresh ? withKey(kept, key) : await prepare({ visionMode: "same" });
  config.included = true;
  // Saved against the settings as they are now, unless the person set up an
  // LLM provider of their own while this was being checked. Their own setup,
  // with its key, is kept beside it, so switching back (useOwn) is one step
  // and nothing they entered is lost.
  const now = await settings();
  if (unlessOwn && now.model_config && !now.model_config.included) return false;
  const { supabase } = require("./db");
  const { getAdminUserId } = require("./admin");
  const { diff, patchSettings } = require("./settings-patch");
  const next = modelConfig.withConfig(now, config);
  const ownKept = now.model_config && !now.model_config.included ? now.model_config : now.own_model_config;
  if (ownKept) next.own_model_config = ownKept;
  // What the check found, kept beside the plan without the key; a check that
  // failed before is over.
  const info = { ...(now.included_ai || {}) };
  delete info.error;
  if (!kept || fresh) info.checked = { sig: checkSig(models, key), at: new Date().toISOString(), config: withKey(config, undefined) };
  next.included_ai = info;
  await patchSettings(supabase, getAdminUserId(), diff(now, next));
  return true;
}

// A kept key whose check failed (NEAR AI not proving its enclave for a
// moment, say): setup shows that, with Try again, and the hourly check tries
// again, so the models come without anyone having to choose an LLM provider.
const setupFailed = (s) => !!s.included_api_key && !!s.included_ai?.error && !s.model_config;
async function retry() {
  // No key reached this computer: closedhand.com is asked for it, and taking
  // it sets the models up (receive).
  if (!(await settings()).included_api_key) {
    await refresh();
    if (!(await settings()).included_api_key) throw new Error("closedhand.com gave no key");
    return true;
  }
  try { return await use({ unlessOwn: true }); }
  catch (e) {
    console.error("[included ai] the models were not set up:", e.message);
    const now = await settings().catch(() => null);
    if (now?.included_api_key) {
      const { supabase } = require("./db");
      const { getAdminUserId } = require("./admin");
      await require("./settings-patch").patchSettings(supabase, getAdminUserId(), { set: { included_ai: { ...(now.included_ai || {}), error: String(e.message || "check failed").slice(0, 200) } } }).catch(() => {});
    }
    throw e;
  }
}

// Back to the person's own LLM provider, as it was before Closedhand Managed
// Models took over. False when none was kept (they set one up in Models).
async function useOwn() {
  const now = await settings();
  const own = now.own_model_config;
  if (!own?.connections || own.included) return false;
  const { openKey } = require("./model-policy");
  const open = { ...own, connections: Object.fromEntries(Object.entries(own.connections).map(([id, c]) => [id, c && c.apiKey ? { ...c, apiKey: openKey(c.apiKey) } : c])) };
  const { supabase } = require("./db");
  const { getAdminUserId } = require("./admin");
  const { diff, patchSettings } = require("./settings-patch");
  await patchSettings(supabase, getAdminUserId(), diff(now, require("./model-config").withConfig(now, open)));
  return true;
}

const NEW_KEY_WAIT = 5000;

// A check of the models closedhand.com picked, kept for reuse: what they can do
// changes only with the models, a new key or time, so it is checked again
// then. The key is never kept with it, only a fingerprint of it.
const CHECKED_FOR_MS = 30 * 24 * 60 * 60 * 1000;
function checkSig(models, key) {
  return require("crypto").createHash("sha256").update(JSON.stringify([models?.provider, models?.chat, models?.background, ...(models?.tasks && models.tasks !== models.chat ? [models.tasks] : []), String(key || "")])).digest("hex");
}
// The kept check, still good for these models and this key, or null.
function checkedFor(settings, now = Date.now()) {
  const checked = settings?.included_ai?.checked, models = settings?.included_ai?.models;
  const key = settings?.included_api_key ? require("./model-policy").openKey(settings.included_api_key) : null;
  if (!checked?.config?.connections || !key || !models) return null;
  if (checked.sig !== checkSig(models, key) || !(now - Date.parse(checked.at) < CHECKED_FOR_MS)) return null;
  return checked.config;
}
// A config with every connection's key set (they all use the included key),
// or taken out (undefined).
function withKey(config, key) {
  const connections = Object.fromEntries(Object.entries(config.connections || {}).map(([id, c]) => {
    if (!c) return [id, c];
    const { apiKey, ...rest } = c;
    return [id, key === undefined ? rest : { ...rest, apiKey: key }];
  }));
  return { ...config, connections };
}

// The plan closedhand.com gives this computer's account, as Closedhand keeps
// it: what it is, when it ends or renews, how many months a subscription
// renews every, when this month's fair use renews, whether this month was
// carried on, and whether Closedhand's own email comes with it. An ended plan remembers
// what it was, so the words for it fit. Anything unknown keeps what was known.
const PLANS = ["first-month", "plus", "ended", "none", "maintainer", "ahead"];
function cleanPlan(plan, previous) {
  if (!plan || !PLANS.includes(plan.name)) return previous || null;
  const date = (value) => typeof value === "string" && !Number.isNaN(Date.parse(value)) ? new Date(value).toISOString() : null;
  const out = { name: plan.name, email: plan.email === true };
  if (date(plan.ends_at)) out.ends_at = date(plan.ends_at);
  if (date(plan.renews_at)) out.renews_at = date(plan.renews_at);
  if (date(plan.fair_use_renews_at)) out.fair_use_renews_at = date(plan.fair_use_renews_at);
  if (plan.name === "plus" && [6, 12].includes(plan.every)) out.every = plan.every;
  if (plan.extended === true) out.extended = true;
  // How long the free trial is where that isn't 7 days, and what subscribing during it adds.
  for (const k of ["free_days", "more_days"]) if (Number.isInteger(plan[k]) && plan[k] > 0 && plan[k] < 100) out[k] = plan[k];
  // A subscription in its free first month; or, never had the free month, able to start with one.
  if (plan.name === "plus" && plan.trial === true) out.trial = true;
  if (plan.name !== "plus" && plan.plus_trial === true) out.plus_trial = true;
  if (plan.name === "ended") {
    const was = ["first-month", "plus", "ahead"].includes(plan.was) ? plan.was : previous?.name === "ended" ? previous.was : previous?.name;
    if (["first-month", "plus", "ahead"].includes(was)) out.was = was;
    if (date(plan.ended_at)) out.ended_at = date(plan.ended_at);
  }
  return out;
}

// A notice of a bug report this Closedhand sent itself tells the person who
// just wrote it nothing new: its id (closedhand-com/lib/bugs.js noticeText ends
// "node tools/bugs.js show <first 8>.") is one of the reports kept here
// (lib/bug-reports.js bug_receipts), and it is let go unsaid.
const REPORT_NOTICE = /^Closedhand: a bug report came in\b[\s\S]*\bnode tools\/bugs\.js show ([0-9a-f]{8})\.$/;
function ownReport(text, before) {
  const m = String(text || "").trim().match(REPORT_NOTICE);
  return !!m && (before.bug_receipts || []).some((r) => String(r?.id || "").startsWith(m[1]));
}

// Notices for this account not yet kept or sent: each { id, text }, said as
// written. The ones already sent (included-credit.js records them) are let go.
function keptNotices(given, before) {
  const sent = new Set(before.included_notices_sent || []);
  const kept = (before.included_notices || []).filter((n) => n?.id && !sent.has(n.id));
  const known = new Set(kept.map((n) => n.id));
  const fresh = (Array.isArray(given) ? given : [])
    .filter((n) => n && typeof n.id === "string" && /^[A-Za-z0-9_.:-]{1,80}$/.test(n.id) && typeof n.text === "string" && n.text.trim() && !sent.has(n.id) && !known.has(n.id) && !ownReport(n.text, before))
    .slice(0, 10).map((n) => ({ id: n.id, text: n.text.trim().slice(0, 1000) }));
  return { list: [...kept, ...fresh].slice(-20), changed: fresh.length > 0 || kept.length !== (before.included_notices || []).length };
}

// Every hour this computer asks closedhand.com about Closedhand Managed
// Models for it (phone-registration.js): the provider and models Closedhand
// picks, switched to when they change (if they are in use) and named; its
// account's plan, for what Closedhand says and the dashboard shows, and how
// much of its fair use is used, in dollars, never shown (included-ai.js
// credit); a key waiting for it, kept as a claim's is; and notices for its
// account, left for the bot to send (included-credit.js). True when anything
// changed.
async function refresh() {
  const before = await settings();
  // A computer that holds no key says so, and gets one while the plan runs.
  const answer = await require("./phone-registration").includedAiState({ keyless: !before.included_api_key });
  if (!answer) return false;
  const had = before.included_ai || {};
  const plan = cleanPlan(answer.plan, had.plan);
  const pick = MODEL.test(String(answer.models?.chat || "")) && knownProvider(answer.models?.provider) ? pickOf(answer.models) : null;
  const amount = (v) => Number.isFinite(Number(v)) && v !== null && v !== "" && Number(v) >= 0 ? Math.round(Number(v) * 100) / 100 : null;
  const usage = answer.usage && amount(answer.usage.limit) > 0 && amount(answer.usage.used) !== null ? { limit: amount(answer.usage.limit), used: amount(answer.usage.used) } : null;
  const { supabase } = require("./db");
  const { getAdminUserId } = require("./admin");
  const patch = (set) => require("./settings-patch").patchSettings(supabase, getAdminUserId(), { set });
  const notices = keptNotices(answer.notices, before);
  // What the subscription and carrying on cost, as closedhand.com shows them ("$10").
  const price = (v) => typeof v === "string" && /^[^\s<>]{1,12}$/.test(v) ? v : null;
  const prices = answer.prices && price(answer.prices.plus) ? { plus: price(answer.prices.plus), ...(price(answer.prices.extend) ? { extend: price(answer.prices.extend) } : {}) } : null;
  if (notices.changed) await patch({ included_notices: notices.list });
  // A key closedhand.com kept for this computer (a subscriber's account held
  // none): taken once, and set up exactly as a claim's.
  if (pick && KEY.test(String(answer.key || ""))) {
    await receive({ key: answer.key, models: pick }, { keep: { ...(plan ? { plan } : {}), ...(prices ? { prices } : {}), ...(usage ? { usage } : {}) } });
    return true;
  }
  const next = { ...had };
  if (plan && JSON.stringify(plan) !== JSON.stringify(had.plan)) next.plan = plan;
  if (prices && JSON.stringify(prices) !== JSON.stringify(had.prices)) next.prices = prices;
  if (usage && JSON.stringify(usage) !== JSON.stringify(had.usage)) next.usage = usage;
  let switchTo = false;
  if (before.included_api_key && pick && (had.models?.provider !== pick.provider || had.models?.chat !== pick.chat || had.models?.background !== pick.background || (had.models?.tasks || had.models?.chat) !== pick.tasks || had.name !== pick.name)) {
    next.models = pick;
    next.name = pick.name;
    switchTo = !!before.model_config?.included;
  }
  const changed = JSON.stringify(next) !== JSON.stringify(had);
  if (changed) await patch({ included_ai: next });
  if (switchTo) await use();
  return changed || notices.changed;
}

// Hourly, or every five minutes on the maintainer's own Closedhand, whose
// notices (the uncensored LLM failing closedhand.com's check, say) should not
// wait an hour. Only for an account: with none here (before setup, or once it
// is deleted) there is nothing to ask about, and nothing is said. Paused
// while the account is deleted, so nothing is written for it meanwhile.
const HOUR = 60 * 60 * 1000;
let paused = false;
const pause = () => { paused = true; };
const resume = () => { paused = false; };
// Returns the check it runs each time, for tests.
function start() {
  let last = 0;
  const run = async () => {
    if (paused) return;
    const now = await settings();
    const often = now.included_ai?.plan?.name === "maintainer";
    if (!often && Date.now() - last < HOUR - 60 * 1000) return;
    last = Date.now();
    if (setupFailed(now)) await retry().catch(() => {});
    await refresh();
  };
  const go = () => run().catch((e) => {
    if (!e.gone) console.error("[included ai] could not check with closedhand.com:", [e.message, e.cause?.message].filter(Boolean).join(" "));
  });
  setTimeout(go, 2 * 60 * 1000).unref?.();
  setInterval(go, 5 * 60 * 1000).unref?.();
  return go;
}

module.exports = { receive, use, retry, setupFailed, useOwn, refresh, start, pause, resume, modelName, checkedFor, checkSig, withKey, CHECKED_FOR_MS };
