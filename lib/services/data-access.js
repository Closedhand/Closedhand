// lib/services/data-access.js -- Unified data access: cache search, calendar, attachments
// Zero-AI scouring: all fetching is programmatic HTTP, only one cheap Haiku call to format results.

const ctx = require("../context");
const { isGoogleConnected, googleApiRequest } = require("./google");
const { isMicrosoftConnected, microsoftApiRequest } = require("./microsoft");
const { isGwsAvailable, gwsCommand } = require("./gws");
const { uploadToDrive } = require("./drive");
const { sendDocument } = require("../messaging");
const { MIME_TYPES } = require("../files");
const { queryCacheEmails, queryCacheCalendar } = require("./data-sync");
const { supabase } = require("../../user-store");
const { peek } = require("../log-text");

// Check connections via Supabase (reliable, not dependent on in-memory context)
async function hasConnection(userId, service) {
  try {
    const { data } = await supabase.from("connections").select("id").eq("user_id", userId).eq("service", service).single();
    return !!data;
  } catch (_) { return false; }
}

// --- Concurrency limiter (inline, avoids ESM-only p-limit) ---
function pLimit(concurrency) {
  let active = 0;
  const queue = [];
  function next() {
    while (active < concurrency && queue.length > 0) {
      active++;
      const { fn, resolve, reject } = queue.shift();
      fn().then(resolve, reject).finally(() => { active--; next(); });
    }
  }
  return (fn) => new Promise((resolve, reject) => {
    queue.push({ fn, resolve, reject });
    next();
  });
}

// --- Timeout wrapper ---
function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
  ]);
}

// --- HTML stripping ---
// HTML mail as text, whole, as it is synced (lib/services/data-sync.js).
function stripHtml(html) {
  if (!html) return "";
  return require("../file-reader").htmlText(html);
}

// --- Gmail body extraction (from MIME payload) ---
function extractGmailBody(payload) {
  if (payload.mimeType === "text/plain" && payload.body?.data) {
    return Buffer.from(payload.body.data, "base64url").toString("utf-8");
  }
  if (payload.parts) {
    for (const part of payload.parts) {
      const result = extractGmailBody(part);
      if (result) return result;
    }
  }
  if (payload.mimeType === "text/html" && payload.body?.data) {
    const html = Buffer.from(payload.body.data, "base64url").toString("utf-8");
    return stripHtml(html);
  }
  return "";
}

// --- Gmail attachment extraction ---
function extractGmailAttachments(payload, results = []) {
  if (payload.filename && payload.body?.attachmentId) {
    results.push({
      attachment_id: payload.body.attachmentId,
      name: payload.filename,
      type: payload.mimeType,
      size: payload.body.size,
    });
  }
  if (payload.parts) {
    for (const part of payload.parts) extractGmailAttachments(part, results);
  }
  return results;
}

// --- Get header from Gmail message ---
function getGmailHeader(headers, name) {
  return headers.find(h => h.name.toLowerCase() === name.toLowerCase())?.value || "";
}

// ============================================================================
// GMAIL FETCHER
// ============================================================================

// Shared: parse a full Gmail message detail into our standard schema
function parseGmailMessage(detail, sourceTag = "gmail") {
  const headers = detail.payload?.headers || [];
  let body = extractGmailBody(detail.payload);
  if (body.length > 500) body = body.substring(0, 500);

  return {
    id: detail.id,
    threadId: detail.threadId,
    source: sourceTag,
    from: getGmailHeader(headers, "From"),
    to: getGmailHeader(headers, "To"),
    cc: getGmailHeader(headers, "Cc") || "",
    subject: getGmailHeader(headers, "Subject"),
    date: getGmailHeader(headers, "Date"),
    messageId_header: getGmailHeader(headers, "Message-ID"),
    snippet: detail.snippet,
    body,
    labels: detail.labelIds,
    attachments: extractGmailAttachments(detail.payload),
  };
}

async function searchGmail(query, days, options = {}) {
  if (!isGoogleConnected()) return { results: [], skipped: true, reason: "Google not connected" };
  console.log(`[search] searchGmail: query ${peek(query)}, days=${days}, options=${JSON.stringify(options)}`);

  // Try gws CLI first (handles pagination + rate limiting internally)
  if (isGwsAvailable()) {
    try {
      const result = await searchGmailGWS(query, days, options);
      console.log(`[search] searchGmail (gws): returned ${result.results.length} results`);
      return result;
    } catch (e) {
      console.error("[search] gws Gmail failed, falling back to HTTP:", e.message);
    }
  }

  const result = await searchGmailHTTP(query, days, options);
  console.log(`[search] searchGmail (HTTP): returned ${result.results.length} results`);
  return result;
}

// A live Gmail search reads the newest matches, never the whole result. A
// broad one ("*", unread, the last few days) matched hundreds of messages and
// fetched every body in full, 50 at a time: one "anything important today?"
// sat for minutes. The newest LIVE_LIMIT are read; Google's estimate of the
// rest comes back with them, so a count can still be given.
const LIVE_LIMIT = 40;
const LIVE_FETCHES_AT_ONCE = 10;

// A live search asks the provider which messages match (one list call), then
// reads each one from the synced copy when it is there. Only mail newer than
// the last sync is fetched in full, so an unread check or an older search
// costs a list call, not dozens of downloads.
async function syncedCopies(ids) {
  const userId = ctx.activeUserId;
  if (!userId || !ids.length) return new Map();
  const { data, error } = await supabase.from("data_cache").select("external_id, source, data")
    .eq("user_id", userId).eq("type", "email").in("external_id", ids);
  if (error) { console.log(`[search] Synced copies unavailable: ${error.message}`); return new Map(); }
  return new Map((data || []).map(r => [r.external_id, { ...r.data, id: r.external_id, source: r.source }]));
}

// --- gws CLI path ---
async function searchGmailGWS(query, days, options = {}) {
  const dateBuffer = Math.max(3, Math.ceil(days * 0.3));
  const effectiveDays = days + dateBuffer;
  let fullQuery = `${query} newer_than:${effectiveDays}d`;
  if (options.unread_only) fullQuery = `is:unread ${fullQuery}`;
  if (options.has_attachment) fullQuery = `has:attachment ${fullQuery}`;

  // gws handles pagination internally
  const listResult = await gwsCommand(
    ["gmail", "users", "messages", "list", "--params", JSON.stringify({ userId: "me", q: fullQuery, maxResults: LIVE_LIMIT }), "--format", "json"]
  );

  const messageIds = (listResult.messages || []).map(m => m.id);
  if (messageIds.length === 0) return { results: [], skipped: false, reason: null };

  const limit = pLimit(LIVE_FETCHES_AT_ONCE);
  const synced = await syncedCopies(messageIds.slice(0, LIVE_LIMIT));
  const messages = await Promise.allSettled(
    messageIds.slice(0, LIVE_LIMIT).map(id => synced.has(id) ? Promise.resolve(synced.get(id)) : limit(() =>
      gwsCommand(
        ["gmail", "users", "messages", "get", "--params", JSON.stringify({ userId: "me", id, format: "full" }), "--format", "json"]
      ).then(detail => parseGmailMessage(detail))
    ))
  );

  const results = [];
  for (const result of messages) {
    if (result.status !== "fulfilled") continue;
    results.push(result.value);
  }

  return { results, skipped: false, reason: null, ...moreThanShown(listResult.resultSizeEstimate, results.length) };
}

// Told plainly when only the newest were read, so "how many" stays answerable.
function moreThanShown(estimate, shown) {
  return Number(estimate) > shown ? { showing: `the newest ${shown} of about ${Number(estimate)} matches` } : {};
}

// --- Raw HTTP fallback ---
async function searchGmailHTTP(query, days, options = {}, serviceKey = "google", sourceTag = "gmail") {
  console.log(`[search] searchGmailHTTP: query ${peek(query)}, days=${days}`);
  const dateBuffer = Math.max(3, Math.ceil(days * 0.3));
  const effectiveDays = days + dateBuffer;

  const baseTimeFilter = `newer_than:${effectiveDays}d`;
  const queries = [`${query} ${baseTimeFilter}`];

  const words = query.split(/\s+/).filter(w => w.length > 2 && !w.match(/^(the|and|or|from|for|about|with|that|this|has|was|are)$/i));
  if (words.length > 1) {
    queries.push(`${words[0]} ${baseTimeFilter}`);
  }

  if (options.unread_only) {
    queries[0] = `is:unread ${queries[0]}`;
  }
  if (options.has_attachment) {
    queries[0] = `has:attachment ${queries[0]}`;
  }

  const limit = pLimit(LIVE_FETCHES_AT_ONCE);
  const allMessageIds = new Set();
  let estimate = 0;

  for (const q of queries) {
    try {
      let pageToken = null;
      let fetched = 0;
      const maxTotal = LIVE_LIMIT;

      do {
        const encoded = encodeURIComponent(q);
        let url = `https://gmail.googleapis.com/gmail/v1/users/me/messages?q=${encoded}&maxResults=${LIVE_LIMIT}`;
        if (pageToken) url += `&pageToken=${pageToken}`;

        const listData = await withTimeout(
          googleApiRequest("GET", url, null, null, serviceKey), 10000, "Gmail search"
        );

        if (!pageToken) estimate = Math.max(estimate, Number(listData.resultSizeEstimate) || 0);
        if (listData.messages) {
          for (const msg of listData.messages) {
            allMessageIds.add(msg.id);
          }
          fetched += listData.messages.length;
        }
        pageToken = listData.nextPageToken;
      } while (pageToken && fetched < maxTotal);
    } catch (e) {
      console.error(`[search] Gmail query ${peek(q)} failed:`, e.message);
    }
  }

  console.log(`[search] searchGmailHTTP: found ${allMessageIds.size} message IDs`);
  if (allMessageIds.size === 0) {
    return { results: [], skipped: false, reason: null };
  }

  const messageIds = [...allMessageIds].slice(0, LIVE_LIMIT);
  const synced = await syncedCopies(messageIds);
  const messages = await Promise.allSettled(
    messageIds.map(id => synced.has(id) ? Promise.resolve(synced.get(id)) : limit(() =>
      withTimeout(
        googleApiRequest("GET", `https://gmail.googleapis.com/gmail/v1/users/me/messages/${id}?format=full`, null, null, serviceKey),
        10000, "Gmail fetch"
      ).then(detail => parseGmailMessage(detail, sourceTag))
    ))
  );

  const results = [];
  for (const result of messages) {
    if (result.status !== "fulfilled") continue;
    results.push(result.value);
  }

  return { results, skipped: false, reason: null, ...moreThanShown(Math.max(estimate, allMessageIds.size), results.length) };
}

// All Google accounts: primary via searchGmail (gws-accelerated), extras via
// the HTTP path with their own tokens and source tags.
async function searchGmailAllAccounts(query, days, options = {}) {
  const primary = await searchGmail(query, days, options);
  let extras = [];
  try {
    const { listGoogleAccounts } = require("./google");
    extras = listGoogleAccounts(ctx.activeUserStore).filter(a => !a.primary);
  } catch (_) {}
  if (extras.length === 0) return primary;
  const settled = await Promise.allSettled(
    extras.map(a => searchGmailHTTP(query, days, options, a.serviceKey, "gmail_" + a.slug))
  );
  const results = [...(primary.results || [])];
  for (const s of settled) {
    if (s.status === "fulfilled") results.push(...s.value.results);
  }
  return { results, skipped: primary.skipped && results.length === 0, reason: primary.reason, ...(primary.showing ? { showing: primary.showing } : {}) };
}

// All Microsoft accounts: primary plus extras with their own tokens and tags.
async function searchOutlookAllAccounts(query, days, options = {}) {
  const primary = await searchOutlook(query, days, options);
  let extras = [];
  try {
    const { listMicrosoftAccounts } = require("./microsoft");
    extras = listMicrosoftAccounts(ctx.activeUserStore).filter(a => !a.primary);
  } catch (_) {}
  if (extras.length === 0) return primary;
  const settled = await Promise.allSettled(
    extras.map(a => searchOutlook(query, days, options, a.serviceKey, "outlook_" + a.slug))
  );
  const results = [...(primary.results || [])];
  for (const s of settled) {
    if (s.status === "fulfilled") results.push(...s.value.results);
  }
  return { results, skipped: primary.skipped && results.length === 0, reason: primary.reason };
}

// ============================================================================
// OUTLOOK FETCHER (Microsoft Graph)
// ============================================================================

async function searchOutlook(query, days, options = {}, serviceKey = "microsoft", sourceTag = "outlook") {
  if (!isMicrosoftConnected(ctx.activeUserStore, serviceKey)) return { results: [], skipped: true, reason: "Microsoft not connected" };

  const dateBuffer = Math.max(3, Math.ceil(days * 0.3));
  const effectiveDays = days + dateBuffer;
  const sinceDate = new Date(Date.now() - effectiveDays * 86400000).toISOString();

  // Build search URL
  const escaped = query.replace(/"/g, '\\"');
  let url = `https://graph.microsoft.com/v1.0/me/messages?$search="${escaped}"&$top=100&$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments,body,internetMessageId&$orderby=receivedDateTime desc&$filter=receivedDateTime ge ${sinceDate}`;

  if (options.unread_only) {
    url += ` and isRead eq false`;
  }
  if (options.has_attachment) {
    url += ` and hasAttachments eq true`;
  }

  const allMessages = [];

  try {
    let nextLink = url;
    let pages = 0;
    const maxPages = 5; // Cap at 500 messages

    while (nextLink && pages < maxPages) {
      const data = await withTimeout(
        microsoftApiRequest("GET", nextLink, null, null, serviceKey), 10000, "Outlook search"
      );

      if (data.value) {
        allMessages.push(...data.value);
      }

      nextLink = data["@odata.nextLink"] || null;
      pages++;
    }
  } catch (e) {
    // Graph API may not support $search + $filter together. Fall back to $search only.
    if (e.message.includes("400") || e.message.includes("SearchAndFilterNotSupported")) {
      console.error("[search] Outlook $search+$filter failed, retrying with $search only:", e.message);
      try {
        const fallbackUrl = `https://graph.microsoft.com/v1.0/me/messages?$search="${escaped}"&$top=100&$select=id,subject,from,toRecipients,receivedDateTime,bodyPreview,hasAttachments,body,internetMessageId&$orderby=receivedDateTime desc`;
        const data = await withTimeout(
          microsoftApiRequest("GET", fallbackUrl, null, null, serviceKey), 10000, "Outlook search fallback"
        );
        if (data.value) allMessages.push(...data.value);
      } catch (e2) {
        console.error("[search] Outlook search fallback also failed:", e2.message);
        return { results: [], skipped: true, reason: e2.message };
      }
    } else {
      console.error("[search] Outlook search failed:", e.message);
      return { results: [], skipped: true, reason: e.message };
    }
  }

  if (allMessages.length === 0) {
    return { results: [], skipped: false, reason: null };
  }

  // Normalize to common schema
  const results = allMessages.map(msg => {
    let body = msg.body?.content || msg.bodyPreview || "";
    if (msg.body?.contentType === "html") {
      body = stripHtml(body);
    }
    if (body.length > 500) body = body.substring(0, 500);

    // Extract attachments metadata (Graph returns hasAttachments bool, not inline list)
    // Attachment details require a separate call, but we include the flag for now
    const attachments = msg.hasAttachments ? [{ name: "(attachments available)", attachment_id: "pending", type: "unknown", size: 0 }] : [];

    return {
      id: msg.id,
      source: sourceTag,
      from: msg.from?.emailAddress ? `${msg.from.emailAddress.name || ""} <${msg.from.emailAddress.address}>` : "",
      to: (msg.toRecipients || []).map(r => r.emailAddress?.address || "").join(", "),
      subject: msg.subject || "",
      date: msg.receivedDateTime || "",
      messageId_header: msg.internetMessageId || "",
      body,
      snippet: (msg.bodyPreview || "").substring(0, 200),
      attachments,
    };
  });

  // If messages have attachments, batch-fetch attachment metadata
  const limit = pLimit(20);
  const msgsWithAttachments = results.filter(r => r.attachments.length > 0 && r.attachments[0].attachment_id === "pending");
  if (msgsWithAttachments.length > 0) {
    const attResults = await Promise.allSettled(
      msgsWithAttachments.map(msg => limit(async () => {
        try {
          const attData = await withTimeout(
            microsoftApiRequest("GET", `https://graph.microsoft.com/v1.0/me/messages/${msg.id}/attachments?$select=id,name,contentType,size`, null, null, serviceKey),
            10000, "Outlook attachments"
          );
          return { msgId: msg.id, attachments: attData.value || [] };
        } catch {
          return { msgId: msg.id, attachments: [] };
        }
      }))
    );

    const attMap = new Map();
    for (const r of attResults) {
      if (r.status === "fulfilled") attMap.set(r.value.msgId, r.value.attachments);
    }

    for (const msg of results) {
      const atts = attMap.get(msg.id);
      if (atts) {
        msg.attachments = atts.map(a => ({
          attachment_id: a.id,
          name: a.name || "",
          type: a.contentType || "",
          size: a.size || 0,
        }));
      } else if (msg.attachments[0]?.attachment_id === "pending") {
        msg.attachments = [];
      }
    }
  }

  return { results, skipped: false, reason: null };
}

// ============================================================================
// GOOGLE CALENDAR FETCHER
// ============================================================================

// Shared: parse a Google Calendar event into our standard schema
function parseGcalEvent(e) {
  return {
    id: e.id,
    source: "gcal",
    summary: e.summary,
    // All-day events by their last day, not Google's day after (calendar-dates.js).
    ...require("../calendar-dates").googleEventTimes(e),
    location: e.location || null,
    description: e.description ? e.description.substring(0, 500) : null,
    attendees: (e.attendees || []).map(a => ({ email: a.email, name: a.displayName || "", status: a.responseStatus || "" })),
    status: e.status,
    calendar: "primary",
    uid: e.iCalUID || e.id,
    attachments: (e.attachments || []).map(a => ({
      name: a.title, url: a.fileUrl, attachment_id: a.fileId || "",
      source: "gcal",
    })),
  };
}

async function fetchGoogleCalendar(start, end, query) {
  if (!isGoogleConnected()) return { events: [], skipped: true, reason: "Google not connected" };

  // Try gws CLI first
  if (isGwsAvailable()) {
    try {
      return await fetchGoogleCalendarGWS(start, end, query);
    } catch (e) {
      console.error("[search] gws Calendar failed, falling back to HTTP:", e.message);
    }
  }

  return fetchGoogleCalendarHTTP(start, end, query);
}

async function fetchGoogleCalendarGWS(start, end, query) {
  const params = {
    calendarId: "primary",
    timeMin: new Date(start).toISOString(),
    timeMax: new Date(end).toISOString(),
    maxResults: 250,
    singleEvents: true,
    orderBy: "startTime",
  };
  if (query) params.q = query;

  const data = await gwsCommand(["calendar", "events", "list", "--params", JSON.stringify(params), "--format", "json"]);

  const events = (data.items || []).map(parseGcalEvent);
  return { events, skipped: false, reason: null };
}

async function fetchGoogleCalendarHTTP(start, end, query) {
  try {
    const timeMin = encodeURIComponent(new Date(start).toISOString());
    const timeMax = encodeURIComponent(new Date(end).toISOString());
    let url = `https://www.googleapis.com/calendar/v3/calendars/primary/events?timeMin=${timeMin}&timeMax=${timeMax}&maxResults=250&singleEvents=true&orderBy=startTime`;
    if (query) url += `&q=${encodeURIComponent(query)}`;

    const data = await withTimeout(googleApiRequest("GET", url), 10000, "Google Calendar");
    const events = (data.items || []).map(parseGcalEvent);
    return { events, skipped: false, reason: null };
  } catch (e) {
    console.error("[search] Google Calendar failed:", e.message);
    return { events: [], skipped: true, reason: e.message };
  }
}

// ============================================================================
// OUTLOOK CALENDAR FETCHER (Microsoft Graph)
// ============================================================================

async function fetchOutlookCalendar(start, end, query) {
  if (!isMicrosoftConnected()) return { events: [], skipped: true, reason: "Microsoft not connected" };

  try {
    const startISO = new Date(start).toISOString();
    const endISO = new Date(end).toISOString();
    let url = `https://graph.microsoft.com/v1.0/me/calendarView?startDateTime=${startISO}&endDateTime=${endISO}&$top=250&$select=id,subject,start,end,isAllDay,location,attendees,bodyPreview,hasAttachments,iCalUId`;

    const allEvents = [];
    let nextLink = url;
    let pages = 0;

    while (nextLink && pages < 3) {
      const data = await withTimeout(
        microsoftApiRequest("GET", nextLink), 10000, "Outlook Calendar"
      );
      if (data.value) allEvents.push(...data.value);
      nextLink = data["@odata.nextLink"] || null;
      pages++;
    }

    const events = allEvents
      .filter(e => !query || (e.subject || "").toLowerCase().includes(query.toLowerCase()) || (e.bodyPreview || "").toLowerCase().includes(query.toLowerCase()))
      .map(e => ({
        id: e.id,
        source: "outlook_cal",
        summary: e.subject || "",
        ...require("../calendar-dates").outlookEventTimes(e),
        location: e.location?.displayName || null,
        description: e.bodyPreview ? e.bodyPreview.substring(0, 500) : null,
        attendees: (e.attendees || []).map(a => ({ email: a.emailAddress?.address || "", name: a.emailAddress?.name || "", status: a.status?.response || "" })),
        status: e.responseStatus?.response || "",
        calendar: "Outlook",
        uid: e.iCalUId || e.id,
        attachments: [],
      }));

    return { events, skipped: false, reason: null };
  } catch (e) {
    console.error("[search] Outlook Calendar failed:", e.message);
    return { events: [], skipped: true, reason: e.message };
  }
}

// ============================================================================
// BRIDGE CALENDAR FETCHER
// ============================================================================

async function fetchBridgeCalendar(userId, start, end) {
  if (!require("../pc-words").macConnected(ctx)) {
    return { events: [], skipped: true, reason: "The Mac is offline" };
  }

  try {
    // Day offsets from now for the requested range (negative for the past).
    const nowMs = Date.now();
    const daysBack = Math.max(0, -Math.floor((new Date(start).getTime() - nowMs) / 86400000));
    const daysAhead = Math.max(7, Math.ceil((new Date(end).getTime() - nowMs) / 86400000));
    const found = await require("./mac-calendar").readMacCalendar(userId, { daysBack, daysAhead, timeoutMs: 55000 });
    const events = found.map((e) => {
      // Mark canceled events by title so the bot can see them but deprioritises
      const title = e.summary.toLowerCase();
      const canceled = title.startsWith("canceled:") || title.startsWith("cancelled:") || title.includes("canceled -") || title.includes("cancelled -");
      return {
        source: "mac_calendar",
        summary: e.summary,
        start: e.start,
        end: e.end,
        all_day: e.all_day,
        location: e.location,
        calendar: e.calendar,
        attendees: e.attendees,
        uid: e.id,
        attachments: [],
        ...(canceled ? { canceled: true } : {}),
      };
    });
    console.log(`[search] Bridge calendar: ${events.length} events`);
    return { events, skipped: false, reason: null };
  } catch (e) {
    console.error("[search] Bridge calendar failed:", e.message);
    return { events: [], skipped: true, reason: e.message };
  }
}

// ============================================================================
// DEDUPLICATION
// ============================================================================

function deduplicateEmails(results) {
  const seen = new Map();
  let dupeCount = 0;
  for (const email of results) {
    // Use messageId_header for cross-source dedup, but only if non-empty
    const key = (email.messageId_header && email.messageId_header.trim()) ? email.messageId_header : `${email.subject}-${email.from}-${email.date}`;
    if (!seen.has(key)) {
      seen.set(key, email);
    } else {
      dupeCount++;
      // Found by its words anywhere means it holds them, whichever copy is kept.
      if (seen.get(key)._arms === "vector" && email._arms !== "vector") seen.set(key, { ...seen.get(key), _arms: email._arms || "mailbox" });
      // Prefer Gmail over Bridge (richer metadata)
      if (email.source === "gmail" && seen.get(key).source !== "gmail") {
        seen.set(key, email);
      }
    }
  }
  console.log(`[search] deduplicateEmails: ${results.length} in, ${seen.size} out, ${dupeCount} duplicates removed`);
  return [...seen.values()];
}

function deduplicateEvents(events) {
  const seen = new Map();
  for (const event of events) {
    const key = event.uid || `${event.summary}-${event.start}`;
    if (!seen.has(key)) {
      seen.set(key, event);
    } else {
      // Prefer Google Calendar (richer data)
      if (event.source === "gcal" && seen.get(key).source !== "gcal") {
        seen.set(key, event);
      }
    }
  }
  return [...seen.values()];
}

// ============================================================================
// MAIN EXPORTS
// ============================================================================

// As many as were asked for (max_results), the newest first, as the synced
// copy gives them. Each mailbox answers newest-first, but the lists of
// several accounts one after another are in no order of their own, and all
// of them went: 117 emails for three days of three accounts, which the chat
// then had a second model cut to the 7 it judged closest to the person's
// message, not to the search. The rest of the weekend's mail was never read
// and the chat searched five more times.
//
// What holds the words searched for comes before what the synced copy found by
// meaning alone (_arms "vector"), which may not hold them at all. The copy
// always gives its 30 closest, so when the mailbox was searched too for mail
// older than the copy keeps, those 30 by date pushed the mailbox's own matches
// out: a year-old flight email the search had found never reached the chat.
//
// Among those holding words, the ones holding more of them come first. The
// copy's word search takes any one word, the mailbox's every word, so for
// "Osaka Jinan flight" dental-claim emails naming Osaka, newest, went before
// the mailbox's 3 December Osaka to Jinan flight, and it was cut.
const SEARCH_FILLER = new Set(["the", "and", "or", "of", "to", "in", "on", "at", "for", "from", "with", "a", "an", "my", "me", "is", "was", "any", "about", "email", "emails", "mail"]);
function searchWords(query) {
  return [...new Set(String(query || "").toLowerCase().split(/\s+/).filter((w) => w && !/[:"()]/.test(w) && !/^-/.test(w))
    .flatMap((w) => w.match(/[\p{L}\p{N}]+/gu) || []))].filter((w) => w.length > 1 && !SEARCH_FILLER.has(w));
}
function wordsHeld(e, words) {
  // A mailbox match holds every word, if not always in the part kept here.
  if (!e._arms || e._arms === "mailbox") return words.length;
  const text = [e.subject, e.from, e.to, e.body, e.snippet].map((v) => String(v || "")).join(" ").toLowerCase();
  return words.filter((w) => text.includes(w)).length;
}
function asAsked(found, maxResults, query = "") {
  const asked = Math.min(100, Math.max(1, maxResults));
  if (found.length <= asked) return found;
  const newest = (a, b) => (Date.parse(b.date) || 0) - (Date.parse(a.date) || 0);
  const words = searchWords(query);
  const held = new Map(found.map((e) => [e, wordsHeld(e, words)]));
  const fuller = (a, b) => held.get(b) - held.get(a) || newest(a, b);
  const byWords = found.filter((e) => e._arms !== "vector").sort(fuller);
  const meaning = found.filter((e) => e._arms === "vector").sort(newest);
  return [...byWords, ...meaning].slice(0, asked);
}

// With no period named the best matches come first, whenever they were sent:
// the synced copy's, ranked by meaning and words, with a third of the places
// kept for what only the mailbox itself holds.
function bestOfBoth(found, maxResults) {
  const asked = Math.min(100, Math.max(1, maxResults));
  const copy = found.filter((e) => e._arms), mailbox = found.filter((e) => !e._arms).slice(0, Math.ceil(asked / 3));
  return [...copy.slice(0, asked - mailbox.length), ...mailbox];
}

// The passage a search matched, when the body shown does not hold it: most
// often words inside an attached file, headed by the file's name.
function matchedIn(e) {
  const passage = String(e._passage || "").trim();
  const bare = (s) => String(s || "").toLowerCase().replace(/\s+/g, " ");
  const probe = bare(passage).slice(0, 80);
  return probe && !bare(`${e.subject}\n${(e.body || "").slice(0, 800)}`).includes(probe) ? { matched: passage.slice(0, 1200) } : {};
}

async function searchCacheFn(userId, params) {
  const { query, anyTime = false, max_results = 20, unread_only = false, has_attachment = false, window = false, queryEmbedding } = params;
  // A mailbox named (gmail_work) is the only one looked in; gmail is every Gmail one.
  const source = /^(gmail|outlook|imap)/.test(params.source || "") ? params.source : null;
  // No period named: all of the synced copy, and all of the mailbox if that has nothing.
  const days = anyTime ? 3650 : params.days || 7;
  console.log(`[search] Search: query ${peek(query)}, days=${days}, userId=${userId}`);
  // Said with every result: a search that found nothing because it stopped
  // short of the date looked for reads, to the LLM, like the words being wrong,
  // and it searched again and again with the words changed.
  const searched = anyTime ? "all mail, from any time" : `mail from ${new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)} to today`;

  const options = { unread_only, has_attachment };
  // Matches from the synced copy when it doesn't hold the whole period asked:
  // they go in front of what the mailbox itself finds for the rest.
  let fromCopy = [];

  // ALWAYS check data cache first (works even without live connections)
  if (!unread_only) {
    try {
      const cached = await queryCacheEmails(userId, query, days, { window, queryEmbedding, source });
      // The synced copy is the mailbox. A fresh copy answers, including "no
      // match", whenever it holds every email of the period asked; otherwise
      // the provider is asked too, and its matches join the copy's.
      if (cached && cached.fresh && !cached.covers && cached.results.length > 0 && !(anyTime && cached.source === "data_cache")) fromCopy = cached.results;
      else if (cached && cached.fresh && (cached.results.length > 0 || cached.covers)) {
        // account/thread_id/draft_id/is_draft ride along because writes need
        // them: the tool descriptions promise "emails carry the account they
        // belong to", and without it a reply or draft edit can only guess the
        // primary mailbox.
        const shown = cached.results.slice(0, Math.min(100, Math.max(1, max_results)));
        // A draft whose thread has moved on since the email it answers says so.
        const behind = await require("../draft-behind").forDrafts(supabase, userId, shown).catch(() => new Map());
        let limited = shown.map(e => require("../otp-guard").redactEmail({
          id: e.id,
          source: e.source || "cached",
          account: e.account,
          thread_id: e.threadId,
          ...(e.is_draft ? { is_draft: true, draft_id: e.draft_id, ...require("../draft-behind").field(behind.get(String(e.draft_id || e.id))) } : {}),
          from: e.from,
          to: e.to,
          subject: e.subject,
          date: e.date,
          body: require("./lexical").matchWindow(e.body || "", require("./lexical").lexicalTokens(query), 800),
          body_truncated: (e.body || "").length > 800,
          read_tool: "read_cached_record",
          mailbox: e.mailbox || "",
          attachments: e.attachments || [],
          ...matchedIn(e),
        }, userId));
        // Filter by has_attachment if requested
        if (has_attachment) {
          limited = limited.filter(e => e.attachments && e.attachments.length > 0);
        }
        if (limited.length > 0 || cached.covers) {
        console.log(`[search] Cache ${limited.length ? "hit" : "answer, no match"}: ${limited.length} emails${has_attachment ? " (with attachments)" : ""}, age=${cached.cacheAgeMin}min`);

        const sourceCounts = {};
        for (const r of limited) {
          const s = r.source || "unknown";
          sourceCounts[s] = (sourceCounts[s] || 0) + 1;
        }
        return {
          results: limited,
          metadata: {
            searched: anyTime ? "all the mail synced so far, best matches first" : searched,
            ...(anyTime ? { note: "If none of these is it, since (a date) searches the mailbox itself from then." } : {}),
            sources_checked: ["data_cache"],
            sources_skipped: [],
            errors: [],
            total_found: limited.length,
            source_counts: sourceCounts,
            cache_age_min: cached.cacheAgeMin,
            warnings: [],
          },
          summary: limited.length
            ? `Found ${limited.length} emails from cache (${cached.cacheAgeMin}min old): ${Object.entries(sourceCounts).map(([k,v]) => `${v} from ${k}`).join(", ")}.`
            : `No email matches. The synced mail covers this period and was updated ${cached.cacheAgeMin} min ago, so this is the answer, not a gap.`,
        };
        } // end if (limited.length > 0)
      }
    } catch (e) {
      console.log(`[search] Cache check failed, falling through to live: ${e.message}`);
    }
  }

  // Check live connections via Supabase (reliable, not dependent on ctx singleton)
  const hasGoogle = await hasConnection(userId, "google");
  const hasMicrosoft = await hasConnection(userId, "microsoft");
  console.log(`[search] Live sources: google=${hasGoogle}, microsoft=${hasMicrosoft}`);

  const hasImapSrc = await hasConnection(userId, "imap");
  if (!hasGoogle && !hasMicrosoft && !hasImapSrc) {
    return {
      error: "No email sources connected and nothing in cache. Connect Gmail, Outlook or an IMAP mailbox from your dashboard.",
      results: [],
      metadata: { sources_checked: ["data_cache"], sources_skipped: ["all_live"] },
    };
  }

  // Query all live sources in parallel
  const [gmailResult, outlookResult] = await Promise.allSettled([
    hasGoogle ? searchGmailAllAccounts(query, days, options) : Promise.resolve({ results: [], skipped: true, reason: "Google not connected" }),
    hasMicrosoft ? searchOutlookAllAccounts(query, days, options) : Promise.resolve({ results: [], skipped: true, reason: "Microsoft not connected" }),
  ]);

  // Collect results and metadata
  const metadata = { searched, sources_checked: [], sources_skipped: [], errors: [] };
  const allResults = [];

  for (const [name, result] of [["Gmail", gmailResult], ["Outlook", outlookResult]]) {
    if (result.status === "fulfilled") {
      const val = result.value;
      if (val.skipped) {
        metadata.sources_skipped.push(`${name}: ${val.reason}`);
      } else {
        metadata.sources_checked.push(name);
        allResults.push(...val.results);
        // Only the newest were read: say so, with the size of the rest.
        if (val.showing) (metadata.only_newest = metadata.only_newest || []).push(`${name}: ${val.showing}`);
      }
    } else {
      metadata.errors.push(`${name}: ${result.reason?.message || "unknown error"}`);
    }
  }

  if (fromCopy.length) {
    allResults.unshift(...fromCopy);
    metadata.sources_checked.unshift("synced copy");
    metadata.note = "The synced copy doesn't hold all of this period yet, so the mailbox was searched too. The mailbox matches exact words only: try the sender's or company's name, in the language they write in.";
  }

  if (allResults.length === 0) {
    // Try broader search before giving up
    const broader = query.split(/\s+/).slice(0, 1).join(" ");
    if (broader !== query && broader.length > 0) {
      console.log(`[search] No results for ${peek(query)}, trying broader: ${peek(broader)}`);
      const retryParams = { ...params, query: broader, days: days * 2 };
      // Prevent infinite recursion
      retryParams._retried = true;
      if (!params._retried) {
        return searchCacheFn(userId, retryParams);
      }
    }

    return {
      results: [],
      metadata,
      message: `No results found in ${searched}. Searched: ${metadata.sources_checked.join(", ") || "none"}. ${metadata.sources_skipped.length > 0 ? "Skipped: " + metadata.sources_skipped.join(", ") + "." : ""} Try different keywords or check if the relevant account is connected.`,
    };
  }

  // Deduplicate
  const deduped = deduplicateEmails(source ? allResults.filter((e) => String(e.source || "").startsWith(source)) : allResults);
  metadata.total_found = deduped.length;

  // Count per source for metadata
  const perSourceCount = {};
  for (const e of deduped) perSourceCount[e.source || "unknown"] = (perSourceCount[e.source || "unknown"] || 0) + 1;
  console.log(`[search] Deduped: ${deduped.length} emails from ${allResults.length} raw. Sources: ${metadata.sources_checked.join(",")}. Per-source: ${Object.entries(perSourceCount).map(([k,v]) => `${k}=${v}`).join(", ")}. Errors: ${metadata.errors.join(",") || "none"}`);

  const kept = anyTime ? bestOfBoth(deduped, max_results) : asAsked(deduped, max_results, query);
  if (kept.length < deduped.length) metadata.showing = `${kept.length} of ${deduped.length} found: ${anyTime ? "the best matches first" : "those holding the words searched for first, the newest first"}; for the rest narrow the query or ask for more`;
  const behind = await require("../draft-behind").forDrafts(supabase, userId, kept).catch(() => new Map());
  const limited = kept.map(e => require("../otp-guard").redactEmail({
    id: e.id,
    source: e.source,
    account: e.account,
    thread_id: e.threadId,
    ...(e.is_draft ? { is_draft: true, draft_id: e.draft_id, ...require("../draft-behind").field(behind.get(String(e.draft_id || e.id))) } : {}),
    from: e.from,
    to: e.to,
    subject: e.subject,
    date: e.date,
    body: (e.body || e.snippet || "").substring(0, 1000),
    mailbox: e.mailbox || "",
    attachments: e.attachments || [],
    ...matchedIn(e),
  }, userId));
  console.log(`[search] Returning ${limited.length} of ${deduped.length} results`);

  // Per-source counts of everything found, so the LLM clearly sees what came
  // from where, the ones beyond what was asked for included.
  const sourceCounts = {};
  for (const r of deduped) {
    const s = r.source || "unknown";
    sourceCounts[s] = (sourceCounts[s] || 0) + 1;
  }
  metadata.source_counts = sourceCounts;

  // --- Sanity-check warnings (Issue 2) ---
  const warnings = [];

  // Very few results for a broad query
  const isNarrow = query && query.split(/\s+/).length >= 3;
  if (limited.length <= 1 && !isNarrow) {
    warnings.push("Very few results returned, search may be incomplete. Try different keywords or check Gmail/Outlook connectivity.");
  }

  // All results from one source, other connected sources returned nothing
  const activeSources = Object.keys(sourceCounts);
  if (activeSources.length === 1 && metadata.sources_checked.length > 1) {
    const missingSources = metadata.sources_checked.filter(s => {
      const prefix = s === "Gmail" ? "gmail" : "outlook";
      return !activeSources.some(as => as.startsWith(prefix));
    });
    if (missingSources.length > 0) {
      warnings.push(`All results came from one source. No results from: ${missingSources.join(", ")}. Those sources may not have matching emails or may have had errors.`);
    }
  }

  // No words in any result (each carries them as body; this once looked
  // for a snippet field no result has, so every search said so)
  const allEmptyContent = limited.length > 0 && limited.every(r => !r.body || r.body.trim().length === 0);
  if (allEmptyContent) {
    warnings.push("Email content not available, only subject lines visible. Body text could not be retrieved from any source.");
  }

  metadata.warnings = warnings;

  return {
    results: limited,
    metadata,
    warnings,
    summary: `Found ${deduped.length} emails: ${Object.entries(sourceCounts).map(([k,v]) => `${v} from ${k}`).join(", ")}${limited.length < deduped.length ? `; showing ${metadata.showing}` : ""}. Sources checked: ${metadata.sources_checked.join(", ")}.${warnings.length > 0 ? " WARNINGS: " + warnings.join(" | ") : ""}`,
  };
}

async function searchCalendarFn(userId, params) {
  const { start, end, query } = params;

  // Parse natural language dates
  const now = new Date();
  let startDate, endDate;
  const dateWarnings = [];

  // Returns a Date, or null if unparseable. NEVER silently defaults: callers must
  // decide the fallback and tell the model what range was actually used
  // (silent default-to-today made "next 2 weeks" collapse to one day, 2026-07-19).
  function parseDate(str) {
    if (!str) return null;
    const lower = str.toLowerCase().trim();
    if (lower === "now" || lower === "today") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (lower === "tomorrow") { const d = new Date(now); d.setDate(d.getDate() + 1); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
    if (lower === "yesterday") { const d = new Date(now); d.setDate(d.getDate() - 1); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
    if (lower === "next week") { const d = new Date(now); d.setDate(d.getDate() + 7); return d; }
    if (lower === "this week" || lower === "this weekend") return new Date(now.getFullYear(), now.getMonth(), now.getDate());
    if (lower === "next fortnight" || lower === "fortnight") { const d = new Date(now); d.setDate(d.getDate() + 14); return d; }
    if (lower === "next month") { const d = new Date(now); d.setMonth(d.getMonth() + 1); return d; }
    // Day names: "monday", "friday", "next friday" etc
    const days = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };
    const dayMatch = lower.replace("next ", "").trim();
    if (days[dayMatch] !== undefined) {
      const target = days[dayMatch];
      const d = new Date(now);
      const current = d.getDay();
      let diff = target - current;
      if (diff <= 0) diff += 7;
      if (lower.startsWith("next ")) diff += 7;
      d.setDate(d.getDate() + diff);
      return new Date(d.getFullYear(), d.getMonth(), d.getDate(), 23, 59, 59);
    }
    // Relative ranges: "next 2 weeks", "in 3 days", "2 months" (day names handled above)
    const rel = lower.match(/^(?:next |in |coming )?(\d+)\s*(day|week|month)s?$/);
    if (rel) {
      const n = parseInt(rel[1], 10);
      const d = new Date(now);
      if (rel[2] === "day") d.setDate(d.getDate() + n);
      else if (rel[2] === "week") d.setDate(d.getDate() + n * 7);
      else d.setMonth(d.getMonth() + n);
      return d;
    }
    const parsed = new Date(str);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  startDate = parseDate(start);
  if (!startDate) {
    startDate = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    dateWarnings.push(`Could not parse start date "${start}"; used today (${startDate.toISOString().slice(0, 10)}). Prefer ISO dates (YYYY-MM-DD).`);
  }
  endDate = parseDate(end);
  if (!endDate) {
    endDate = new Date(startDate);
    endDate.setDate(endDate.getDate() + 14);
    dateWarnings.push(`Could not parse end date "${end}"; used start + 14 days (${endDate.toISOString().slice(0, 10)}). Prefer ISO dates (YYYY-MM-DD).`);
  }
  if (dateWarnings.length > 0) console.log(`[search] ${dateWarnings.join(" | ")}`);

  // If end is the same day, extend to end of day
  if (endDate.toDateString() === startDate.toDateString()) {
    endDate = new Date(endDate);
    endDate.setHours(23, 59, 59);
  }

  const hasGoogle = await hasConnection(userId, "google");
  const hasMicrosoft = await hasConnection(userId, "microsoft");
  const hasBridge = require("../pc-words").macConnected(ctx);

  const hasIcsSrc = await hasConnection(userId, "ics_calendar");
  if (!hasGoogle && !hasMicrosoft && !hasBridge && !hasIcsSrc) {
    return {
      error: "No calendar sources connected. Connect Google Calendar, Outlook, a calendar feed (ICS), or connect a Mac from your dashboard.",
      events: [],
      metadata: { sources_checked: [], sources_skipped: ["all"] },
    };
  }

  const startISO = startDate.toISOString();
  const endISO = endDate.toISOString();

  // Check data cache first (fast path) - but only use if all connected sources are represented
  try {
    const cached = await queryCacheCalendar(userId, startISO, endISO);
    console.log(`[search] Calendar cache result: ${cached ? cached.events?.length + ' events, fresh=' + cached.fresh + ', age=' + cached.cacheAgeMin + 'min' : 'null'}`);
    if (cached && cached.fresh && cached.events.length > 0) {
      {
        // Filter out canceled events
        const beforeFilter = cached.events.length;
        cached.events = cached.events.filter(e => !e.canceled);
        console.log(`[search] Calendar cache: ${beforeFilter} total, ${cached.events.length} after filtering canceled`);
        for (const ev of cached.events) {
          console.log(`[search]   Cached event: ${require("../log-text").peek(ev.summary)} | ${ev.start} | canceled=${ev.canceled || false}`);
        }
        function parseEventDate(s) {
          let d = new Date(s);
          if (isNaN(d.getTime()) && s) {
            d = new Date(String(s).replace(/^\w+,\s*/, "").replace(" at ", " "));
          }
          return d.getTime() || 0;
        }
        const sorted = cached.events.sort((a, b) => parseEventDate(a.start) - parseEventDate(b.start));
        return {
          events: sorted,
          count: sorted.length,
          range_used: `${startDate.toISOString().slice(0, 10)} to ${endDate.toISOString().slice(0, 10)}`,
          warnings: dateWarnings.length > 0 ? dateWarnings : undefined,
          canceled_filtered: beforeFilter - sorted.length,
          note: beforeFilter > sorted.length ? `${beforeFilter - sorted.length} cancelled event(s) were removed. Only active events are shown. Do not flag cancelled events as conflicts.` : undefined,
          metadata: {
            sources_checked: ["data_cache"],
            sources_skipped: [],
            errors: [],
            cache_age_min: cached.cacheAgeMin,
          },
        };
      }
      console.log(`[search] Calendar cache has ${cached.events.length} events but Bridge is connected with no Bridge events cached, falling through to live`);
    }
  } catch (e) {
    console.log(`[search] Calendar cache check failed, falling through to live: ${e.message}`);
  }

  // Prefer cloud APIs for live fallback. Bridge only as last resort (slow but sometimes the only source for Exchange calendars).
  const [gcalResult, outlookCalResult, bridgeResult] = await Promise.allSettled([
    hasGoogle ? fetchGoogleCalendar(startISO, endISO, query) : Promise.resolve({ events: [], skipped: true, reason: "Google not connected" }),
    hasMicrosoft ? fetchOutlookCalendar(startISO, endISO, query) : Promise.resolve({ events: [], skipped: true, reason: "Microsoft not connected" }),
    // Only use Bridge if no cloud calendar APIs are available (Exchange calendars that only sync to Apple Calendar)
    (!hasGoogle && !hasMicrosoft && hasBridge) ? fetchBridgeCalendar(userId, startISO, endISO) : Promise.resolve({ events: [], skipped: true, reason: "Using cloud APIs" }),
  ]);

  const metadata = { sources_checked: [], sources_skipped: [], errors: [] };
  const allEvents = [];

  for (const [name, result] of [["Google Calendar", gcalResult], ["Outlook Calendar", outlookCalResult], ["The Mac's own calendar", bridgeResult]]) {
    if (result.status === "fulfilled") {
      const val = result.value;
      if (val.skipped) {
        metadata.sources_skipped.push(`${name}: ${val.reason}`);
      } else {
        metadata.sources_checked.push(name);
        allEvents.push(...val.events);
      }
    } else {
      metadata.errors.push(`${name}: ${result.reason?.message || "unknown error"}`);
    }
  }

  // Deduplicate and flag potential rescheduled events (same title, different times)
  const deduped = deduplicateEvents(allEvents);
  // Detect same-title events at different times (likely rescheduled, one may be stale)
  const titleCounts = {};
  for (const e of deduped) { titleCounts[e.summary] = (titleCounts[e.summary] || 0) + 1; }
  for (const e of deduped) {
    if (titleCounts[e.summary] > 1) {
      e.possible_duplicate = true;
      e.note = "Multiple events with this title exist at different times. One may be a rescheduled/stale duplicate. Check with the user.";
    }
  }
  function parseCalDate(s) {
    let d = new Date(s);
    if (isNaN(d.getTime()) && s) {
      d = new Date(String(s).replace(/^\w+,\s*/, "").replace(" at ", " "));
    }
    return d.getTime() || 0;
  }
  deduped.sort((a, b) => parseCalDate(a.start) - parseCalDate(b.start));

  return {
    events: deduped,
    count: deduped.length,
    range_used: `${startDate.toISOString().slice(0, 10)} to ${endDate.toISOString().slice(0, 10)}`,
    warnings: dateWarnings.length > 0 ? dateWarnings : undefined,
    metadata,
  };
}

// The bytes of one file from whichever source holds it: a mail attachment, a
// calendar event's Drive file, a WhatsApp chat's file. { buffer, filename,
// kind, googleKey } or { error }. Runs in the person's context (their
// connections). Used by the attachment tool below and by the step that reads
// every item's files for the index (lib/item-files.js); a new source's files
// are fetched by a case here.
// The most of a file handed back as bytes in memory. A larger one, written to
// disk as it arrived (lib/download-file.js), comes back as { path, size } for
// the caller to read a piece at a time and then remove.
const IN_MEMORY = 25 * 1024 * 1024;

// A Gmail message's attachment by its name, or its only one.
async function gmailFileNamed(api, messageId, name, key) {
  const base = `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}`;
  const message = await api("GET", `${base}?format=full`, null, null, key);
  const files = [];
  (function walk(part) { if (!part) return; if (part.filename && part.body?.attachmentId) files.push(part); for (const p of part.parts || []) walk(p); })(message?.payload);
  const same = files.filter((f) => f.filename.trim().toLowerCase() === String(name).trim().toLowerCase());
  const hit = same.length ? same[0] : files.length === 1 ? files[0] : null;
  return hit ? api("GET", `${base}/attachments/${hit.body.attachmentId}`, null, null, key) : null;
}

async function attachmentBytes(userId, params) {
  const { message_id } = params;
  let { source, filename, attachment_id } = params;
  // Left out, the source is the one the message was synced from.
  if (!source && message_id) {
    const { data: rows } = await supabase.from("data_cache").select("source").eq("user_id", userId).eq("external_id", String(message_id)).limit(1);
    source = rows?.[0]?.source || (/^wa-/.test(message_id) ? "whatsapp" : null);
    if (!source) return { error: "Give source as well: gmail, outlook, gcal, outlook_cal, imap or whatsapp, as the search result has it." };
  }

  // By its name in the message, as search gives it (lib/search-route.js).
  if (!attachment_id && message_id) {
    const { data: rows } = await supabase.from("data_cache").select("attachments:data->attachments").eq("user_id", userId).eq("external_id", String(message_id)).limit(1);
    const its = require("../search-route").fileNamed(rows?.[0]?.attachments, filename);
    if (its) { attachment_id = its.attachmentId || its.attachment_id || its.fileId || its.id; filename = its.filename || its.name || filename; }
  }

  let buffer, kind = null, file = null, size = 0;
  const dl = require("../download-file");
  // An Outlook attachment too large to come inside an answer comes as its
  // own bytes ($value), to disk.
  const outlookRaw = async (url, key) => {
    const dest = dl.tempPath(filename);
    try { size = (await require("./microsoft").microsoftDownload(url, dest, null, key)).size; file = dest; }
    catch (e) { dl.removeTemp(dest); throw e; }
  };

  // Sources like gmail_<slug>/outlook_<slug> belong to an extra account
  const { serviceKeyForSourceTag } = require("./google");
  const { msServiceKeyForSourceTag } = require("./microsoft");
  const googleKey = serviceKeyForSourceTag(source);
  const microsoftKey = msServiceKeyForSourceTag(source);
  // The calendar first: "outlook_cal" starts with "outlook" too, and its
  // event attachments were asked of the mail endpoint, which has none.
  const baseSource = /^gmail(_|$)/.test(source || "") ? "gmail"
    : /^gcal(_|$)/.test(source || "") ? "gcal"
    : /^(outlook_cal|mscal)(_|$)/.test(source || "") ? "outlook_cal"
    : /^outlook(_|$)/.test(source || "") ? "outlook" : source;

  switch (baseSource) {
    case "imap": {
      // IMAP has no persistent per-part id: refetch the message and take the
      // attachment by its cached position index.
      try {
        const { fetchImapAttachment } = require("./imap-mail");
        const got = await fetchImapAttachment(ctx.activeUserStore, message_id, attachment_id);
        buffer = got.buffer;
        break;
      } catch (e) {
        return { error: `Attachment download failed: ${e.message}` };
      }
    }
    case "gmail": {
      if (!isGoogleConnected()) return { error: "Google not connected" };
      let attData;
      if (attachment_id && googleKey === "google" && isGwsAvailable()) {
        try {
          attData = await gwsCommand(
            ["gmail", "users", "messages", "attachments", "get", "--params", JSON.stringify({ userId: "me", messageId: message_id, id: attachment_id }), "--format", "json"]
          );
        } catch (e) {
          console.error("[search] gws attachment failed, falling back to HTTP:", e.message);
        }
      }
      if (!attData) {
        // A message id only exists on the account that holds the mail, and the
        // caller frequently says "gmail" for mail that lives on an extra
        // account, which turns into a 403 with the primary's credentials. The
        // wrong account fails fast, so rather than bounce that error to the
        // user ("the attachment will not download cleanly"), try each of
        // their Google accounts until one owns the message.
        const { listGoogleAccounts } = require("./google");
        const others = listGoogleAccounts(ctx.activeUserStore)
          .map((a) => a.serviceKey).filter((k) => k !== googleKey);
        let lastErr = null;
        for (const key of attachment_id ? [googleKey, ...others] : []) {
          try {
            attData = await googleApiRequest("GET",
              `https://gmail.googleapis.com/gmail/v1/users/me/messages/${message_id}/attachments/${attachment_id}`,
              null, null, key
            );
            if (attData?.data) {
              if (key !== googleKey) console.log(`[search] attachment found on ${key} after ${googleKey} failed`);
              break;
            }
          } catch (e) { lastErr = e; attData = null; }
        }
        // The id was not the file's (Gmail's are hundreds of letters long and
        // came back cut or mistyped): the message is asked for its files, and
        // the one of that name is taken.
        if (!attData?.data && filename) {
          for (const key of [googleKey, ...others]) {
            const found = await gmailFileNamed(googleApiRequest, message_id, filename, key).catch(() => null);
            if (found) { attData = found; break; }
          }
        }
        if (!attData?.data && lastErr) return { error: `Attachment download failed on every Google account: ${String(lastErr.message).substring(0, 120)}` };
      }
      if (!attData || !attData.data) return { error: "No attachment data returned" };
      buffer = Buffer.from(attData.data, "base64url");
      break;
    }

    case "gcal": {
      if (!isGoogleConnected()) return { error: "Google not connected" };
      // Calendar attachments are Google Drive files, fetch via Drive. Same
      // account walk as gmail above: the file only exists on the account that
      // owns the event, the caller's source tag is frequently wrong, and a
      // wrong-account fetch fails fast.
      const { listGoogleAccounts, googleDownload } = require("./google");
      const gcalOthers = listGoogleAccounts(ctx.activeUserStore)
        .map((a) => a.serviceKey).filter((k) => k !== googleKey);
      // Written to disk as it arrives, whatever its size. A Google Doc, Sheet
      // or Slides file has no bytes of its own to download: Drive exports it,
      // as a PDF the one reader reads.
      const dest = dl.tempPath(filename);
      for (const key of [googleKey, ...gcalOthers]) {
        for (const how of ["?alt=media", "/export?mimeType=application/pdf"]) {
          try {
            size = (await googleDownload(`https://www.googleapis.com/drive/v3/files/${attachment_id}${how}`, dest, null, key)).size;
            file = dest;
            if (how !== "?alt=media" && !/\.pdf$/i.test(filename || "")) filename = `${filename || "document"}.pdf`;
            break;
          } catch (e) { /* not this way, or the wrong account: try the next */ }
        }
        if (file) break;
      }
      if (!file) {
        dl.removeTemp(dest);
        return { error: "Could not download calendar attachment from any Google account" };
      }
      break;
    }

    case "outlook": {
      if (!isMicrosoftConnected()) return { error: "Microsoft not connected" };
      // Same account walk as gmail: the message only exists on the account
      // that holds it, and a wrong-account fetch fails fast.
      const { listMicrosoftAccounts } = require("./microsoft");
      const msOthers = listMicrosoftAccounts(ctx.activeUserStore)
        .map((a) => a.serviceKey).filter((k) => k !== microsoftKey);
      let attData = null; let msErr = null;
      for (const key of [microsoftKey, ...msOthers]) {
        let url;
        try {
          if (!attachment_id) {
            const { value } = await microsoftApiRequest("GET", `https://graph.microsoft.com/v1.0/me/messages/${message_id}/attachments?$select=id,name`, null, null, key);
            attachment_id = require("../search-route").fileNamed(value, filename)?.id;
            if (!attachment_id) continue;
          }
          url = `https://graph.microsoft.com/v1.0/me/messages/${message_id}/attachments/${attachment_id}`;
          const r = await microsoftApiRequest("GET", url, null, null, key);
          if (r?.contentBytes) { attData = r; break; }
        } catch (e) {
          msErr = e;
          if (/too large to read/.test(e.message)) {
            try { await outlookRaw(url + "/$value", key); break; } catch (e2) { msErr = e2; }
          }
        }
      }
      if (file) break;
      if (!attData?.contentBytes) return { error: msErr ? `Attachment download failed on every Microsoft account: ${String(msErr.message).substring(0, 120)}` : "No attachment data returned" };
      buffer = Buffer.from(attData.contentBytes, "base64");
      break;
    }

    case "outlook_cal": {
      if (!isMicrosoftConnected()) return { error: "Microsoft not connected" };
      const { listMicrosoftAccounts: listMs2 } = require("./microsoft");
      const msCalOthers = listMs2(ctx.activeUserStore)
        .map((a) => a.serviceKey).filter((k) => k !== microsoftKey);
      let calAttData = null;
      for (const key of [microsoftKey, ...msCalOthers]) {
        const url = `https://graph.microsoft.com/v1.0/me/events/${message_id}/attachments/${attachment_id}`;
        try {
          const r = await microsoftApiRequest("GET", url, null, null, key);
          if (r?.contentBytes) { calAttData = r; break; }
        } catch (e) {
          if (/too large to read/.test(e.message)) { try { await outlookRaw(url + "/$value", key); break; } catch (_) { /* try next account */ } }
        }
      }
      if (file) break;
      if (!calAttData?.contentBytes) return { error: "No attachment data returned" };
      buffer = Buffer.from(calAttData.contentBytes, "base64");
      break;
    }

    case "whatsapp": {
      // A file from any WhatsApp chat (lib/whatsapp-files.js).
      try {
        const wa = require("../platforms/whatsapp-linked");
        const got = await require("../whatsapp-files").open(userId, message_id, (msg) => wa.downloadChatFile(msg));
        buffer = got.buffer;
        filename = got.name || filename;
        kind = got.kind || null;
      } catch (e) {
        // lasting: the phone no longer has it, so it is never asked for again.
        return { error: `Could not open it: ${e.message}`, ...(e.lasting ? { lasting: true } : {}) };
      }
      break;
    }

    // An attachment to mail sent to Closedhand's own address, from where it
    // was kept when the mail came in (lib/assistant-email.js).
    case "assistant_email": {
      buffer = await require("../../user-store").downloadFile(`${userId}/${attachment_id}`);
      if (!buffer) return { error: "That attachment is no longer kept" };
      break;
    }

    // The Mac's calendar (lib/services/mac-calendar.js) gives no files with
    // its events, so none is ever listed to fetch.
    case "mac_calendar":
      return { error: "Events from the Mac's calendar come with no files. Open the event in Calendar on the Mac to see any." };

    // A file that came with a message in the Mac's Messages app, from the Mac
    // (lib/services/mac-sources.js): whole, or a larger one in pieces to disk.
    case "imessage": {
      try {
        const got = await require("./mac-sources").messageFile(userId, attachment_id, (name) => dl.tempPath(name || filename));
        if (got.path) { file = got.path; size = got.size; } else buffer = got.buffer;
        filename = got.name || filename;
      } catch (e) {
        // lasting: Messages no longer has it, so it is never asked for again.
        return { error: `Could not open it: ${e.message}`, ...(e.lasting ? { lasting: true } : {}) };
      }
      break;
    }

    // The Mac's contacts, reminders and notes (lib/services/mac-sources.js)
    // are kept with no files, so none is ever listed to fetch.
    case "mac_contacts":
    case "mac_reminders":
    case "mac_notes":
      return { error: "Contacts, reminders and notes from the Mac come with no files. Open it on the Mac to see any." };

    // A calendar feed's attachment, by the address the feed gives for it.
    case "ics":
    case "caldav": {
      if (!/^https?:\/\//i.test(String(attachment_id))) return { error: "Unknown source: a calendar file with no address" };
      const dest = dl.tempPath(filename);
      try { size = (await dl.downloadTo(String(attachment_id), {}, dest, "Calendar file")).size; file = dest; }
      catch (e) { dl.removeTemp(dest); return { error: `Calendar file not fetched: ${String(e.message).slice(0, 120)}` }; }
      break;
    }

    default: {
      // A file a connected app (an MCP server) handed over, asked for again.
      if (/^mcp:/.test(source)) {
        const { data: row } = await supabase.from("user_mcps").select("*").eq("user_id", userId).eq("id", source.slice(4)).maybeSingle();
        if (!row) return { error: "Unknown source: that connected app is gone" };
        const mcp = require("../mcp-client");
        let opened;
        try {
          opened = await mcp.openClient(mcp.openRow(row), { connectTimeoutMs: 20000, save: async (patch) => {
            const { error } = await supabase.from("user_mcps").update(mcp.sealRow(patch)).eq("user_id", userId).eq("id", row.id);
            if (error) console.error(`[data-access] a connected app's renewed sign-in was not kept: ${error.message}`);
          } });
          const result = await opened.client.readResource({ uri: attachment_id }, { timeout: 120000 });
          const blob = (result.contents || []).find((c) => typeof c.blob === "string");
          if (!blob) return { error: "The app no longer hands over that file" };
          buffer = Buffer.from(blob.blob, "base64");
        } catch (e) {
          return { error: `Connected app file not fetched: ${String(e.message).slice(0, 120)}` };
        } finally {
          if (opened) await mcp.closeQuietly(opened.client, opened.transport);
        }
        break;
      }
      return { error: `Unknown source: ${source}` };
    }
  }
  if (file) {
    if (size > IN_MEMORY) return { path: file, size, filename, kind, googleKey };
    buffer = require("fs").readFileSync(file);
    dl.removeTemp(file);
  }
  return { buffer, filename, kind, googleKey };
}

// Files that are worked on as themselves (filled in, changed), not only read.
const EDITABLE = /\.(pdf|xlsx|xlsm|docx|pptx)$/i;
// An email the synced copy does not hold (bulk mail older than a year, or
// one a live search found), read from the mailbox it is in and given in the
// shape the copy keeps. Ids a live search gave were refused as "nothing is
// saved", and the chat searched again for what it had already found. Tried
// on the account its source names, then the person's other accounts of that
// kind, as attachments are: the source the LLM gives is often the primary's.
async function readFromMailbox(userId, source, id) {
  const tag = String(source || "");
  const { gmailItem, outlookItem, OUTLOOK_FIELDS } = require("./data-sync");
  if (/^gmail(_|$)/.test(tag)) {
    const { serviceKeyForSourceTag, listGoogleAccounts, googleApiRequest } = require("./google");
    const first = serviceKeyForSourceTag(tag);
    const accounts = listGoogleAccounts(ctx.activeUserStore);
    for (const a of [...accounts.filter((x) => x.serviceKey === first), ...accounts.filter((x) => x.serviceKey !== first)]) {
      try {
        const d = await googleApiRequest("GET", `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(id)}?format=full`, null, null, a.serviceKey);
        if (d && d.id) return { ...gmailItem(d, a.email), source: a.slug ? `gmail_${a.slug}` : "gmail" };
      } catch (e) { /* not on this account: try the next */ }
    }
  } else if (/^outlook(_|$)/.test(tag)) {
    const { msServiceKeyForSourceTag, listMicrosoftAccounts } = require("./microsoft");
    const first = msServiceKeyForSourceTag(tag);
    const accounts = listMicrosoftAccounts(ctx.activeUserStore);
    for (const a of [...accounts.filter((x) => x.serviceKey === first), ...accounts.filter((x) => x.serviceKey !== first)]) {
      try {
        const m = await microsoftApiRequest("GET", `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(id)}?${OUTLOOK_FIELDS}`, null, null, a.serviceKey);
        if (m && m.id) return { ...outlookItem(m, "INBOX", a.email), source: a.slug ? `outlook_${a.slug}` : "outlook" };
      } catch (e) { /* not on this account: try the next */ }
    }
  }
  return null;
}

async function fetchAttachmentFn(userId, params) {
  const { source, message_id, save_to_drive, send_to_user, _chatId } = params;
  const got = await attachmentBytes(userId, params);
  if (got.error) return got;
  // Saved, sent or put in Drive whole, so a large file is held for this.
  if (got.path) { got.buffer = require("fs").readFileSync(got.path); require("../download-file").removeTemp(got.path); }
  const { buffer, filename, googleKey } = got;
  // A voice note is written out here, on the computer, and kept as a file
  // too: sent or saved like any other, with its id for the sandbox computer.
  // Returned as words alone, it left no file to work with, and one was
  // looked for with shell commands on the person's Mac.
  const heard = got.kind === "audio"
    ? await require("../voice").transcribeAudio(buffer, { userId }).then((t) => ({ text: String(t || "").trim() }), (e) => ({ failed: e.message }))
    : null;
  if (heard && !heard.text) console.warn(`[voice] A voice note was not written out: ${heard.failed || "no words heard"}`);

  const ext = (filename || "").split(".").pop().toLowerCase();
  const mimeType = MIME_TYPES[ext] || "application/octet-stream";

  // Save as local attachment
  const { saveAttachment } = require("../attachments");
  // A working copy, deleted a day on (lib/file-expiry.js): the original stays
  // where it came from, and it is not one of the files the person sent.
  const attId = saveAttachment(ctx.activeUserId, {
    buffer, ext, fileName: filename, direction: "working",
    mediaType: mimeType,
    isImage: ["jpg", "jpeg", "png", "gif", "webp"].includes(ext),
    isText: false,
    isPdf: ext === "pdf",
  }, `From ${source} message ${message_id}: ${filename}`);

  if (save_to_drive) {
    if (!isGoogleConnected()) return { error: "Google not connected for Drive upload" };
    // The account that holds the message is the one whose Drive this belongs in.
    // googleKey is already resolved from the same source tag above.
    const driveFile = await uploadToDrive(buffer, filename, mimeType, null, googleKey);
    return {
      success: true,
      action: "saved_to_drive",
      filename,
      attachment_id: attId,
      drive_file_id: driveFile.id,
      drive_url: driveFile.webViewLink,
    };
  }

  // Only send to the user when they asked to be shown it. This used to send
  // every attachment straight to chat and hand the model nothing but a
  // filename, so it stayed blind to the thing it had just fetched and could
  // only describe attachments it had never seen.
  if (send_to_user && _chatId) {
    await sendDocument(_chatId, buffer, filename, mimeType);
  }

  if (heard) {
    return {
      success: true,
      action: send_to_user ? "sent_to_chat" : "fetched",
      filename,
      attachment_id: attId,
      ...(heard.text ? { text_content: require("../voice").heardContent(heard.text) }
        : { note: `Its words could not be written out on this computer (${heard.failed || "no words were heard"}). Say so; the file is kept as ${attId}.` }),
    };
  }

  const isImage = ["jpg", "jpeg", "png", "gif", "webp"].includes(ext);

  // Images come back TO THE MODEL so it can actually read them. Guarded on size
  // because an image costs real tokens every turn it stays in context: past a
  // few megabytes the caller gets the metadata and can decide whether it is
  // worth opening at all.
  const MAX_INLINE_BYTES = 4 * 1024 * 1024;
  if (isImage && buffer.length <= MAX_INLINE_BYTES) {
    return {
      _contentType: "image",
      mediaType: mimeType,
      base64: buffer.toString("base64"),
      attachment_id: attId,
      filename,
      // Kept short and factual: the image lasts only for this reply, and
      // the history keeps the reply's words, not the image.
      description: `Attachment "${filename}" (${Math.round(buffer.length / 1024)}KB) from ${source} message ${message_id}${send_to_user ? ", also sent to the user" : ""}. Note anything that matters from it in your reply, since the image itself drops out of context later.`,
    };
  }

  // Documents (PDF, Word, Excel, text) get their text extracted right here, so
  // the caller can read the contents directly. Without this, an agent that
  // cannot see inside a PDF resorts to uploading it to the sandbox computer and
  // running pdftotext there, which is slow and confuses users ("why is it
  // reading a file on the sandbox computer?").
  const extractedText = isImage
    ? null
    : await require("./usi").extractAttachmentText(buffer, filename, { maxChars: Infinity }).catch(() => null);
  // Whole when it fits; a long one is saved, so the rest reads by part.
  const { textPart, RESULT_PART } = require("../file-reader");
  const first = extractedText ? textPart(extractedText, 1, require("../token-tracker").chatWindow(), RESULT_PART) : null;
  if (extractedText) {
    return {
      success: true,
      action: send_to_user ? "sent_to_chat" : "fetched",
      filename,
      size_kb: Math.round(buffer.length / 1024),
      attachment_id: attId,
      text_content: first.text + (first.parts > 1 ? `\n\n[Part 1 of ${first.parts}. The whole file is saved as attachment ${attId}: read on with view_attachment, part 2 onwards.]` : ""),
      // A form or template to fill in is worked on as the file itself. Given
      // only its text, a job asked to fill in a supplier's spreadsheet rebuilt
      // it from its headings and lost her layout.
      ...(EDITABLE.test(filename) ? { file_note: `This is the file's text. To fill in, sign or change the file itself, keeping its layout, use document_edit with files ["${attId}"].` } : {}),
    };
  }

  return {
    success: true,
    action: send_to_user ? "sent_to_chat" : "fetched",
    filename,
    size_kb: Math.round(buffer.length / 1024),
    attachment_id: attId,
    note: isImage
      ? "Too large to view inline. Use view_attachment with the attachment_id if you need to see it."
      : "This file's text could not be extracted. If you need its contents, try view_attachment with the attachment_id.",
  };
}

module.exports = { searchCache: searchCacheFn, searchCalendar: searchCalendarFn, fetchAttachment: fetchAttachmentFn, attachmentBytes, readFromMailbox };
