// webapp/held.js: what Closedhand holds from each connection and which of them
// it is reading now, for what the bead in the main window opens when it is
// pressed (views/index.html). Counts only: nothing of what any item says.

const fs = require("fs");
const path = require("path");

// Where items are kept (data_cache.source) against the name people know it by.
// A second account of a kind (gmail_work) counts with the first. reads: the
// name its reading goes by in index_progress, where that is not its own.
const KINDS = [
  { is: /^gmail(_|$)/, name: "Gmail", logo: "gmail", reads: "email" },
  { is: /^outlook_cal(_|$)/, name: "Outlook Calendar", logo: "outlook", reads: "calendar" },
  { is: /^outlook(_|$)/, name: "Outlook", logo: "outlook", reads: "email" },
  { is: /^imap(_|$)/, name: "Email", reads: "email" },
  { is: /^gcal(_|$)/, name: "Google Calendar", logo: "google", reads: "calendar" },
  { is: /^(mac_calendar|bridge)$/, name: "Calendar", logo: "apple", reads: "calendar" },
  { is: /^ics/, name: "Calendar", reads: "calendar" },
  { is: /^whatsapp/, name: "WhatsApp", logo: "whatsapp" },
  { is: /^telegram/, name: "Telegram", logo: "telegram" },
  { is: /^line(_|$)/, name: "LINE", logo: "line" },
  { is: /^imessage$/, name: "Messages", logo: "apple" },
  { is: /^mac_contacts$/, name: "Contacts", logo: "apple" },
  { is: /^mac_reminders$/, name: "Reminders", logo: "apple" },
  { is: /^mac_notes$/, name: "Notes", logo: "apple" },
  { is: /^files$/, name: "File Search" },
];
const NOUNS = { email: ["email", "emails"], message: ["message", "messages"], event: ["event", "events"], contact: ["contact", "contacts"],
  reminder: ["reminder", "reminders"], note: ["note", "notes"], file: ["file", "files"] };

let _logos = null;
function logoFor(name) {
  if (!_logos) { try { _logos = fs.readdirSync(path.join(__dirname, "public", "logos")).filter((f) => f.endsWith(".svg")).map((f) => f.slice(0, -4)); } catch (_) { _logos = []; } }
  const words = String(name || "").toLowerCase().split(/[^a-z0-9]+/);
  return _logos.find((l) => words.includes(l)) || null;
}

const busy = (r) => ["indexing", "reading"].includes(r.status) || (r.phase1_total > 0 && r.phase1_done < r.phase1_total);

// items: held_items' rows; servers: user_mcps; progress: index_progress.
// nameOf(service): what a service connected by sign-in is called.
function summarise({ items = [], servers = [], progress = [] }, nameOf = () => null) {
  const reading = new Set(progress.filter(busy).map((r) => String(r.service).replace(/^recall:/, "")));
  const by = new Map();
  const add = (kind, n, type, oldest, now) => {
    const row = by.get(kind.name) || { name: kind.name, logo: kind.logo ? `/logos/${kind.logo}.svg` : null, n: 0, types: new Set(), oldest: null, reading: false };
    row.n += n;
    if (type) row.types.add(type);
    // A date a clock got wrong (1970) is no date.
    if (oldest && Date.parse(oldest) > Date.UTC(1991, 0) && (!row.oldest || Date.parse(oldest) < Date.parse(row.oldest))) row.oldest = new Date(oldest).toISOString();
    row.reading = row.reading || !!now;
    by.set(kind.name, row);
  };
  const named = (source) => {
    const server = /^mcp:/.test(source) && servers.find((s) => s.id === source.slice(4));
    if (server) return { name: server.name, logo: logoFor(server.name) };
    const service = /^connected:/.test(source) && source.slice(10).replace(/_extra_.*$/, "");
    const name = service && nameOf(service);
    return name ? { name, logo: logoFor(service) || logoFor(name) } : null;
  };
  for (const r of items) {
    const source = String(r.source), kind = KINDS.find((k) => k.is.test(source)) || named(source);
    if (kind) add(kind, Number(r.n) || 0, r.type, r.oldest, reading.has(source) || (kind.reads && reading.has(kind.reads)));
  }
  // Just connected, with nothing kept from it yet.
  for (const source of reading) {
    const kind = named(source);
    if (kind && !by.has(kind.name)) add(kind, 0, null, null, true);
  }
  const sources = [...by.values()].sort((a, b) => b.reading - a.reading || b.n - a.n).map(({ types, ...row }) => {
    const noun = (types.size === 1 && NOUNS[[...types][0]]) || ["item", "items"];
    return { ...row, noun: noun[row.n === 1 ? 0 : 1] };
  });
  return { total: sources.reduce((sum, s) => sum + s.n, 0), oldest: sources.map((s) => s.oldest).filter(Boolean).sort()[0] || null, sources };
}

async function held(db, userId, nameOf) {
  const [items, servers, progress] = await Promise.all([
    db.rpc("held_items", { match_user_id: userId }),
    db.from("user_mcps").select("id, name").eq("user_id", userId),
    db.from("index_progress").select("service, status, phase1_done, phase1_total").eq("user_id", userId),
  ]);
  const error = items.error || servers.error || progress.error;
  if (error) throw new Error(error.message);
  return summarise({ items: items.data || [], servers: servers.data || [], progress: progress.data || [] }, nameOf);
}

module.exports = { held, summarise };
