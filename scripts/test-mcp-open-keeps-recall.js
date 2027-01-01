// A chat turn opening a connected app writes what it found (its tools,
// resources and prompts) into the row's caps. It read the row when the turn
// began, and opening can take minutes, so a background read may save the
// row's recall state in between: that state must survive the turn's write.
const { test } = require("node:test");
const assert = require("node:assert/strict");

// A behavioural double of the rows, with every filter enforced.
function memoryDb(rows) {
  return { rows, from() {
    let action = "select", payload, one = false;
    const filters = [];
    const q = {
      select() { return q; },
      eq(k, v) { filters.push(r => r[k] && typeof r[k] === "object" ? JSON.stringify(r[k]) === (typeof v === "string" ? v : JSON.stringify(v)) : r[k] === v); return q; },
      is(k, v) { filters.push(r => v === null ? r[k] == null : r[k] === v); return q; },
      in(k, vs) { filters.push(r => vs.includes(r[k])); return q; },
      update(v) { action = "update"; payload = v; return q; },
      maybeSingle() { one = true; return q; },
      single() { one = true; return q; },
      then(resolve, reject) {
        const matched = rows.filter(r => filters.every(f => f(r)));
        if (action === "update") for (const r of matched) Object.assign(r, structuredClone(payload));
        const data = structuredClone(matched);
        return Promise.resolve({ data: one ? data[0] || null : data, error: null }).then(resolve, reject);
      },
    };
    return q;
  } };
}

function inject(rel, exports) {
  const key = require.resolve(rel);
  require.cache[key] = { id: key, filename: key, loaded: true, exports };
}

test("opening a connection in a chat turn keeps a recall state saved while it opened", async () => {
  const row = { id: "mcp-harbor", user_id: "user-a", name: "Harbor Notes", status: "connected", transport: "stdio", caps: {}, updated_at: "2026-12-01T10:00:00.000Z" };
  const db = memoryDb([row]);
  inject("../lib/db", { supabase: db });
  inject("../lib/mcp-client", {
    openRow: r => r, sealRow: r => r, assignSlugs: rows => new Map(rows.map(r => [r.id, "harbor"])),
    modelToolNames: (slug, tools) => tools.map(t => `${slug}_${t.name}`), watchChanges() {}, saysNothing: () => false, closeQuietly: async () => {},
    openClient: async () => {
      // The background read finishes while the server is starting.
      Object.assign(db.rows[0], { caps: { recall_state: { status: "synced" } }, updated_at: "2026-12-01T10:02:00.000Z" });
      return { client: {}, transport: {}, transportKind: "stdio" };
    },
    discover: async () => ({ tools: [{ name: "list_notes" }], prompts: [], resources: [{ uri: "notes://ferry" }], resourceTemplates: [], serverInfo: { name: "harbor-notes", version: "1.0.0" } }),
  });
  delete require.cache[require.resolve("../lib/user-mcp")];
  const { getUserMcpTools } = require("../lib/user-mcp");
  const tools = await getUserMcpTools("user-a");
  assert.equal(tools.length, 1);
  assert.deepEqual(db.rows[0].caps.recall_state, { status: "synced" }, "the read's state survives");
  assert.equal(db.rows[0].caps.tools, 1, "and what the turn found is written");
  assert.equal(db.rows[0].caps.resources, 1);
});
