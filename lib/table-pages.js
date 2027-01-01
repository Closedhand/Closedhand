// lib/table-pages.js: a table Closedhand keeps (the dataset tools) is a page,
// like everything else it makes. Its page holds the table as it is now: the
// page's row in reports is rewritten whenever the table changes, so the
// person has one page that is always current and downloads as Excel, never a
// new page per change. It never archives (lib/page-expiry.js), and it goes
// when the table is deleted.

const cell = (v) => String(v == null ? "" : typeof v === "object" ? JSON.stringify(v) : v)
  .replace(/\s*\n\s*/g, " ").replace(/\|/g, "/");

function tableMarkdown(ds, rows) {
  const cols = (ds.columns || []).map((c) => c.name);
  const lines = ds.description ? [ds.description, ""] : [];
  if (!cols.length) return lines.concat("No columns yet.").join("\n");
  lines.push(`| ${cols.map(cell).join(" | ")} |`, `| ${cols.map(() => "---").join(" | ")} |`);
  for (const r of rows) lines.push(`| ${cols.map((c) => cell((r.data || {})[c])).join(" | ")} |`);
  if (!rows.length) lines.push("", "No rows yet.");
  return lines.join("\n");
}

// The table's page, made or brought up to date. Returns the page's id.
async function syncTablePage(db, userId, datasetId) {
  const { data: ds } = await db.from("datasets").select("id, name, columns, description").eq("id", datasetId).eq("user_id", userId).single();
  if (!ds) return null;
  const { data: rows } = await db.from("dataset_rows").select("data, row_index, created_at").eq("dataset_id", datasetId)
    .order("created_at", { ascending: true }).order("row_index", { ascending: true }).limit(5000);
  const content = tableMarkdown(ds, rows || []);
  const { data: existing } = await db.from("reports").select("id").eq("user_id", userId).eq("dataset_id", datasetId).limit(1);
  if (existing && existing[0]) {
    const { error } = await db.from("reports").update({ title: ds.name, content, updated_at: new Date().toISOString() }).eq("id", existing[0].id).eq("user_id", userId);
    if (error) throw error;
    return existing[0].id;
  }
  const { data: made, error } = await db.from("reports")
    .insert({ user_id: userId, dataset_id: datasetId, title: ds.name, content, reason: "A table Closedhand keeps up to date" })
    .select("id").single();
  if (error) throw error;
  return made.id;
}

// What a dataset tool adds to its result: the page, to share when the table
// is new or the person asks where it is.
async function pageOf(db, userId, datasetId, platform) {
  try {
    const id = await syncTablePage(db, userId, datasetId);
    const url = id ? await require("./dashboard-links").reportUrl(platform, id).catch(() => null) : null;
    return url ? { page: url } : {};
  } catch (e) {
    console.error("[tables] page not updated:", e.message);
    return {};
  }
}

// The tables Closedhand keeps for the person, for its instructions: without
// them a new conversation did not know a table existed, and answered "I have
// no record of your plants" about plants it had saved minutes before. The
// rows stay out: they are read when asked for (dataset_query).
const LISTED = 30;
async function tablesKept(db, userId) {
  const { data, error } = await db.from("datasets").select("name, description, columns").eq("user_id", userId).order("updated_at", { ascending: false }).limit(LISTED + 1);
  if (error) throw new Error(error.message);
  return data || [];
}
const short = (v, n) => { const t = String(v || "").replace(/\s+/g, " ").trim(); return t.length > n ? t.slice(0, n - 1) + "…" : t; };
function tablesBlock(tables) {
  if (!tables || !tables.length) return "";
  // By name, so a change to a row never reorders the instructions.
  const lines = tables.slice(0, LISTED).sort((a, b) => (a.name < b.name ? -1 : 1)).map((t) => {
    const about = short(t.description, 200), cols = short((t.columns || []).map((c) => c.name).join(", "), 300);
    return `- "${short(t.name, 120)}"${about ? ": " + about : ""}${cols ? ` (columns: ${cols})` : ""}`;
  });
  return "TABLES YOU KEEP FOR THEM (what they asked you to keep track of; the rows are not here). When a message is about something one of these holds, read it with dataset_query before you answer or change it, never from memory, and never say you have no record of it:\n"
    + lines.join("\n") + (tables.length > LISTED ? "\n- and more: dataset_list" : "");
}

// What dataset_query answers from all of a table's rows: those that match, in
// order, with how many there are and the sums of the number columns worked
// out here, by group when asked. An LLM adding up a list got money wrong.
const num = (v) => { if (typeof v === "number") return Number.isFinite(v) ? v : null; const t = String(v ?? "").replace(/[£$€,\s]/g, ""); return /^-?\d+(\.\d+)?$/.test(t) ? Number(t) : null; };
// The column a name means: "client" is "Client".
function columnOf(columns, rows, name) {
  const names = (columns || []).map((c) => c.name);
  return names.find((n) => n === name) || names.find((n) => n.toLowerCase() === String(name).toLowerCase()) || (rows.some((r) => name in (r.data || {})) ? name : null);
}
// A name that is no column says so, where it used to match nothing and read
// as an empty table.
function unknownColumn(columns, rows, wanted) {
  const name = wanted.find((n) => n && !columnOf(columns, rows, n));
  return name ? `No column "${name}". The columns are: ${(columns || []).map((c) => c.name).join(", ")}` : null;
}
// The rows a filter picks, by any columns or by a row's id as dataset_query
// gives it.
function matchRows(columns, rows, filter) {
  const wanted = Object.entries(filter || {});
  const error = unknownColumn(columns, rows, wanted.map(([k]) => k).filter((k) => k !== "id"));
  if (error) return { error };
  return { rows: rows.filter((r) => wanted.every(([k, v]) => (k === "id" && String(r.id) === String(v)) || String((r.data || {})[columnOf(columns, rows, k)] ?? "") === String(v ?? ""))) };
}
function answerQuery(columns, rows, { filter, order_by, order_dir, limit, group_by } = {}) {
  const column = (name) => columnOf(columns, rows, name);
  const wrong = unknownColumn(columns, rows, [order_by, group_by]);
  if (wrong) return { error: wrong };
  const picked = matchRows(columns, rows, filter);
  if (picked.error) return picked;
  const found = picked.rows;
  if (order_by) {
    const by = column(order_by), way = order_dir === "desc" ? -1 : 1;
    found.sort((x, y) => {
      const a = (x.data || {})[by], b = (y.data || {})[by], none = (v) => v == null || v === "";
      if (none(a) || none(b)) return none(a) - none(b);
      const n = num(a), m = num(b);
      return way * (n !== null && m !== null ? n - m : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0);
    });
  }
  const sum = (list) => Object.fromEntries((columns || []).filter((c) => c.type === "number").map((c) => {
    const values = list.map((r) => num((r.data || {})[c.name])).filter((v) => v !== null);
    return [c.name, Math.round(values.reduce((a, b) => a + b, 0) * 1e6) / 1e6];
  }));
  const shown = found.slice(0, Math.max(1, Number(limit) || 50));
  const out = { rows: shown.map((r) => ({ id: r.id, ...r.data })), total: found.length };
  if (shown.length < found.length) out.note = `Only ${shown.length} of ${found.length} matching rows are here; total and sums cover them all.`;
  if ((columns || []).some((c) => c.type === "number")) out.sums = sum(found);
  if (group_by) {
    const by = column(group_by), groups = new Map();
    for (const r of found) { const k = String((r.data || {})[by] ?? ""); groups.set(k, [...(groups.get(k) || []), r]); }
    out.groups = [...groups].map(([value, list]) => ({ [by]: value, rows: list.length, sums: sum(list) }));
  }
  return out;
}

module.exports = { tableMarkdown, syncTablePage, pageOf, tablesKept, tablesBlock, answerQuery, matchRows };
