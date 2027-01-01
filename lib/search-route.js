// lib/search-route.js -- which search a cache lookup wants.
//
// search_cache has two paths: the mail pipeline and the universal one for
// everything else. The handler chose by type alone, so a call that named a
// source without a type ("source: whatsapp") went to mail and came back with
// Gmail. Only a mail source, or no source at all, is a mail search.
const MAIL_SOURCE = /^(gmail|outlook|imap|mail)/i;
function wantsMail({ type, source } = {}) {
  if (type) return type === "email";
  return !source || MAIL_SOURCE.test(String(source));
}

// A search that names no source is a search of everything synced, as
// search_cache promises: mail through its own pipeline, and WhatsApp, Slack,
// Notion, past conversations and the rest alongside, under other_sources.
// Without this, "dentist appointment" searched mail alone and missed the
// booking made in a WhatsApp chat. Both run at once (`mail` can be a promise).
// A mail-only filter (unread, attachments) or "*" keeps it mail.
async function withOtherSources(input, mail, searchOthers) {
  const query = String(input.query || "").trim();
  if (input.source || input.type || input.unread_only || input.has_attachment || !query || query === "*") return mail;
  const [found, others] = await Promise.all([mail, searchOthers(query, input.max_results || 20).catch(() => [])]);
  return others.length ? { ...found, other_sources: others } : found;
}

// One source's search: what its meaning found first, then what holds the
// words, each once.
function withMeaning(byWords, byMeaning) {
  if (!byMeaning.length) return byWords;
  const seen = new Set(byMeaning.map((r) => String(r.id)));
  return { source: "data_cache", ...(byWords || {}), results: [...byMeaning, ...(byWords?.results || []).filter((r) => !seen.has(String(r._external_id || r.id)))] };
}

// How many days back a search reaches. From `since`, a date, when one is
// given: asked for a flight on 3 December last year, the LLM counted it as
// within 365 days when it was 376, and every search it ran stopped short of
// the email. Otherwise `days`; null when neither was asked.
function searchDays(input = {}, now = Date.now()) {
  const t = input.since ? Date.parse(String(input.since).slice(0, 10) + "T00:00:00Z") : NaN;
  if (Number.isFinite(t) && t < now) return Math.ceil((now - t) / 86400000) + 1;
  const d = Number(input.days);
  return d > 0 ? d : null;
}

// Mail as the LLM reads it. A file goes by its name: the provider's id for one
// is hundreds of letters, and an email with fifty screenshots in it filled a
// whole answer with them, so of thirty emails found two were ever seen.
// fetch_attachment finds the file by its message and name (data-access.js).
const LONG_ID = 40;
const PICTURES_NAMED = 3;
function fileNames(files) {
  const seen = new Map();
  const named = (files || []).map((f) => {
    const name = f.filename || f.name || "file", n = (seen.get(name) || 0) + 1;
    seen.set(name, n);
    const id = String(f.attachmentId || f.attachment_id || f.fileId || f.id || "");
    return { name: n > 1 ? `${name} (${n})` : name, ...(id && id.length <= LONG_ID ? { attachment_id: id } : {}), inline: !!f.inline && /^image\//.test(f.mimeType || "") };
  });
  const pictures = named.filter((f) => f.inline);
  const shown = named.filter((f) => !f.inline).concat(pictures.slice(0, PICTURES_NAMED)).map(({ inline, ...f }) => (f.attachment_id ? f : f.name));
  return pictures.length > PICTURES_NAMED ? [...shown, `and ${pictures.length - PICTURES_NAMED} more pictures in its text`] : shown;
}
// The one of a message's files a name from fileNames means.
function fileNamed(files, filename) {
  const [, name, n] = /^([\s\S]*?)(?: \((\d+)\))?$/.exec(String(filename || ""));
  const called = (want) => (files || []).filter((f) => (f.filename || f.name) === want);
  return called(filename)[0] || called(name)[(Number(n) || 1) - 1] || null;
}
// Each email of a conversation quotes the ones before it, so one conversation
// matched ten times over and pushed the rest out. The best match stands for
// it, with the others listed under it.
function asRead(found, query) {
  if (!found || !Array.isArray(found.results)) return found;
  const one = new Map(), out = [];
  for (const e of found.results) {
    const { attachments, ...rest } = e;
    const files = fileNames(attachments);
    const mail = { ...rest, ...(files.length ? { attachments: files } : {}) };
    const first = e.thread_id && query && query !== "*" && !e.is_draft ? one.get(e.thread_id) : null;
    if (!first) { out.push(mail); if (e.thread_id && !e.is_draft) one.set(e.thread_id, mail); continue; }
    (first.same_conversation = first.same_conversation || []).push({ id: e.id, from: e.from, date: e.date, ...(files.length ? { attachments: files } : {}), ...(e.matched ? { matched: e.matched.slice(0, 300) } : {}) });
  }
  return { ...found, results: out };
}

module.exports = { wantsMail, withOtherSources, withMeaning, asRead, fileNames, fileNamed, searchDays, MAIL_SOURCE };
