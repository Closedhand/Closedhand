// lib/user-mcp.js - The user's MCP connections, live in the bot.
//
// Every shape of server (remote Streamable HTTP, legacy SSE, a command run on
// this machine, with or without a key or OAuth) is opened through
// lib/mcp-client.js. This module owns the cache: one open client per
// connection, revalidated against the database on every turn with a single
// small query, so a connection added or removed in the dashboard takes
// effect on the next message rather than after a timer. Command-style
// servers stay running between turns and are stopped after half an hour idle.

const { supabase } = require("./db");
const mcp = require("./mcp-client");

// userId -> Map<rowId, entry>
// entry: { row, sig, client, transport, transportKind, tools, prompts, resources, slug, stale, lastUsed, stderr }
const _cache = new Map();
const IDLE_MS = 30 * 60 * 1000;
const CALL_TIMEOUT_MS = 60 * 1000;

// Credentials in a patch (an OAuth refresh, say) are written sealed.
async function dbUpdate(id, patch) {
  const { error } = await supabase.from("user_mcps").update(mcp.sealRow(patch)).eq("id", id);
  if (error) console.error("[user-mcp] update failed:", error.message);
}

// What a turn found in caps, merged into the row's caps as they are now, not
// as the turn read them: a background read may have saved its recall state
// there meanwhile (usi-connector.js). Written only if caps did not change
// again in between, else read and merged again.
async function saveCaps(id, patch, found) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data, error } = await supabase.from("user_mcps").select("caps").eq("id", id).maybeSingle();
    if (error || !data) { console.error("[user-mcp] update failed:", error ? error.message : "the connection is gone"); return; }
    const query = supabase.from("user_mcps").update(mcp.sealRow({ ...patch, caps: { ...(data.caps || {}), ...found } })).eq("id", id);
    const { data: written, error: writeError } = await (data.caps == null ? query.is("caps", null) : query.eq("caps", JSON.stringify(data.caps))).select("id");
    if (writeError) { console.error("[user-mcp] update failed:", writeError.message); return; }
    if (written?.length) return;
  }
  console.error("[user-mcp] update failed: the connection kept changing");
}

function describeImages(images, opts) {
  try { return require("./services/usi").describeImages(images, opts); } catch { return null; }
}

// ---------------------------------------------------------------------------
// Opening and closing
// ---------------------------------------------------------------------------

async function openEntry(row, slug) {
  const io = {
    save: (patch) => dbUpdate(row.id, patch),
    connectTimeoutMs: row.transport === "stdio" ? 180000 : 20000,
  };
  const { client, transport, transportKind, stderr } = await mcp.openClient(row, io);
  const found = await mcp.discover(client);
  const names = mcp.modelToolNames(slug, found.tools);
  const tools = found.tools.map((t, i) => ({
    ...t,
    originalName: t.name,
    name: names[i],
    _rowId: row.id,
    _server: row.name,
  }));
  const entry = {
    row, slug, client, transport, transportKind, stderr,
    tools,
    prompts: found.prompts,
    resources: found.resources,
    resourceTemplates: found.resourceTemplates,
    serverInfo: found.serverInfo,
    capabilities: found.capabilities,
    stale: false,
    lastUsed: Date.now(),
  };
  mcp.watchChanges(client, (what) => { entry.stale = true; console.log(`[user-mcp] ${row.name}: ${what} changed`); });
  transport.onclose = () => { entry.client = null; };
  transport.onerror = (e) => { console.error(`[user-mcp] ${row.name} transport error:`, e && e.message); };

  const patch = {
    tools_discovered: found.tools.map((t) => t.name),
    prompts_discovered: found.prompts.map((p) => ({ name: p.name, description: p.description || "" })),
  };
  if (transportKind !== (row.transport || "http") && transportKind !== "stdio") patch.transport = transportKind;
  if (row.status !== "connected") patch.status = "connected";
  await saveCaps(row.id, patch, {
    tools: found.tools.length,
    resources: found.resources.length + found.resourceTemplates.length,
    prompts: found.prompts.length,
    server: found.serverInfo ? { name: found.serverInfo.name, version: found.serverInfo.version } : null,
  });
  return entry;
}

async function closeEntry(entry) {
  if (!entry) return;
  await mcp.closeQuietly(entry.client, entry.transport);
  entry.client = null;
}

async function refreshLists(entry) {
  if (!entry.client) return;
  try {
    const found = await mcp.discover(entry.client);
    const names = mcp.modelToolNames(entry.slug, found.tools);
    entry.tools = found.tools.map((t, i) => ({ ...t, originalName: t.name, name: names[i], _rowId: entry.row.id, _server: entry.row.name }));
    entry.prompts = found.prompts;
    entry.resources = found.resources;
    entry.resourceTemplates = found.resourceTemplates;
    entry.stale = false;
    await dbUpdate(entry.row.id, {
      tools_discovered: found.tools.map((t) => t.name),
      prompts_discovered: found.prompts.map((p) => ({ name: p.name, description: p.description || "" })),
    });
  } catch (e) {
    console.error(`[user-mcp] ${entry.row.name}: refresh failed:`, e.message);
  }
}

// ---------------------------------------------------------------------------
// The cache, revalidated per turn
// ---------------------------------------------------------------------------

// Loads and caches a user's MCP tools. One small query says which
// connections exist and when each last changed; only the ones that are new
// or changed are (re)opened, and ones that vanished are closed.
async function getUserMcpTools(userId) {
  if (!userId) return [];
  let { data: rows, error } = await supabase
    .from("user_mcps")
    .select("id, name, updated_at, status, transport")
    .eq("user_id", userId)
    .eq("status", "connected");
  if (error) { console.error("[user-mcp] list failed:", error.message); return cachedTools(userId); }

  const userCache = _cache.get(userId) || new Map();
  _cache.set(userId, userCache);

  // A service connected with a key has no MCP server to open; api_request
  // uses it (lib/api-connections.js).
  rows = (rows || []).filter((r) => r.transport !== "api");
  const live = new Set(rows.map((r) => r.id));
  for (const [id, entry] of userCache) {
    if (!live.has(id)) { await closeEntry(entry); userCache.delete(id); }
  }

  const slugs = mcp.assignSlugs(rows || []);
  const toOpen = [];
  for (const r of rows || []) {
    const sig = `${r.updated_at || ""}|${r.name}`;
    const entry = userCache.get(r.id);
    if (entry && entry.sig === sig && entry.client) {
      if (entry.stale) await refreshLists(entry);
      continue;
    }
    toOpen.push({ r, sig });
  }

  if (toOpen.length) {
    const { data: full, error: e2 } = await supabase
      .from("user_mcps")
      .select("*")
      .in("id", toOpen.map((x) => x.r.id));
    if (e2) console.error("[user-mcp] load failed:", e2.message);
    await Promise.all((full || []).map(async (row) => {
      const sig = toOpen.find((x) => x.r.id === row.id).sig;
      const old = userCache.get(row.id);
      if (old) await closeEntry(old);
      try {
        const entry = await openEntry(mcp.openRow(row), slugs.get(row.id));
        entry.sig = sig;
        userCache.set(row.id, entry);
        console.log(`[user-mcp] ${row.name}: ${entry.tools.length} tools, ${entry.prompts.length} prompts, ${entry.resources.length} resources (${entry.transportKind})`);
      } catch (e) {
        userCache.delete(row.id);
        console.error(`[user-mcp] ${row.name}: ${e.message}`);
        // Auth that lapsed needs the person; anything else may clear on the
        // next attempt, which the dashboard's Test and Fix buttons trigger.
        await dbUpdate(row.id, { status: e.needsAuth ? "needs_auth" : "error" });
      }
    }));
  }

  sortTools(userId);
  return cachedTools(userId);
}

// Works out, behind the turn, which tools only look something up, for the
// apps that do not say (lib/looks-only.js).
const _sorting = new Set();
const SORT_TRIES = 3;
function sortTools(userId) {
  if (_sorting.has(userId)) return;
  const tools = cachedTools(userId).filter((t) => t.looksOnly === undefined && (t.sortTries || 0) < SORT_TRIES && mcp.saysNothing(t));
  if (!tools.length) return;
  for (const t of tools) t.sortTries = (t.sortTries || 0) + 1;
  _sorting.add(userId);
  require("./looks-only").mark(tools, { userId }).finally(() => _sorting.delete(userId));
}

function cachedTools(userId) {
  const userCache = _cache.get(userId);
  if (!userCache) return [];
  const out = [];
  for (const entry of userCache.values()) out.push(...entry.tools);
  return out;
}

function findTool(userId, toolName) {
  const userCache = _cache.get(userId);
  if (!userCache) return null;
  for (const entry of userCache.values()) {
    const tool = entry.tools.find((t) => t.name === toolName);
    if (tool) return { tool, entry };
  }
  return null;
}

// The connection behind a model-facing tool name, and the tool's own name
// there, for Closedhand to call it itself (callConnectionTool): null when no
// connected service has it.
function connectionOf(userId, toolName) {
  const hit = findTool(userId, toolName);
  return hit ? { rowId: hit.entry.row.id, tool: hit.tool.originalName, server: hit.entry.row.name } : null;
}

// The connected service a tool comes from, by its name, for progress lines.
// Display only: any user's cache will do, a name never grants anything.
function serverNameForTool(toolName) {
  for (const userCache of _cache.values()) {
    for (const entry of userCache.values()) {
      if (entry.tools.some((t) => t.name === toolName)) return entry.row.name || null;
    }
  }
  return null;
}

function findEntryByServer(userId, serverName) {
  const userCache = _cache.get(userId);
  if (!userCache) return null;
  const want = String(serverName || "").toLowerCase().trim();
  for (const entry of userCache.values()) {
    if (entry.row.name.toLowerCase() === want || entry.slug === want || entry.row.id === want) return entry;
  }
  for (const entry of userCache.values()) {
    if (entry.row.name.toLowerCase().includes(want) || entry.slug.includes(mcp.slugOf(want))) return entry;
  }
  return null;
}

async function ensureOpen(entry) {
  if (entry.client) return entry;
  const fresh = await openEntry(entry.row, entry.slug);
  Object.assign(entry, fresh);
  return entry;
}

// ---------------------------------------------------------------------------
// Calling
// ---------------------------------------------------------------------------

// Sound and files a connected service sends back go to the chat the request
// came from, like any file Closedhand makes. With no chat in hand (a task
// running in the background) the model is told what came back instead.
function deliverToChat() {
  const ctx = require("./context");
  if (!ctx.activePlatform || !ctx.activeChatId) return null;
  return ({ buffer, mimeType, name }) => require("./messaging").sendDocument(ctx.activeChatId, buffer, name, mimeType);
}

async function callUserMcpTool(userId, toolName, toolInput) {
  const hit = findTool(userId, toolName);
  if (!hit) throw new Error(`MCP tool '${toolName}' not found`);
  const { tool, entry } = hit;
  await ensureOpen(entry);
  entry.lastUsed = Date.now();
  const madeElsewhere = require("./made-elsewhere");
  madeElsewhere.used(userId, entry.row.name);

  const args = {};
  for (const [k, v] of Object.entries(toolInput || {})) if (!k.startsWith("_")) args[k] = v;

  let result;
  try {
    result = await entry.client.callTool({ name: tool.originalName, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
  } catch (e) {
    if (mcp.isAuthError(e)) {
      await dbUpdate(entry.row.id, { status: "needs_auth" });
      await closeEntry(entry);
      throw new Error(`${entry.row.name} needs authorising again. Open the dashboard, find it under connections, and reconnect.`);
    }
    // A dropped session (server restarted, stdio process died) is worth one
    // reopen before giving up.
    if (/closed|not connected|ECONNRESET|EPIPE|session/i.test(String(e.message || ""))) {
      await closeEntry(entry);
      await ensureOpen(entry);
      result = await entry.client.callTool({ name: tool.originalName, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
    } else {
      throw e;
    }
  }
  // A picture or video it sends is noted as made by it (lib/made-elsewhere.js).
  const deliver = deliverToChat();
  const deliverFile = deliver && ((file) => { madeElsewhere.made(userId, entry.row.name, madeElsewhere.kindOf(file.mimeType)); return deliver(file); });
  const rendered = await mcp.renderToolResult(result, { describeImages, deliverFile });
  if (rendered.isError) throw new Error(errorNote(entry.row.server_url, rendered.text));
  return typeof rendered.text === "string" ? require("./just-done").withLikeBefore({ name: toolName, input: args }, rendered.text) : rendered.text;
}

// What a known server's error means, said beside its own words where those
// mislead. Xero's "your app needs to be on a paid plan" was read as the
// organisation's Xero subscription, and its owner told to upgrade that.
const ERROR_NOTES = [
  { host: /(^|\.)xero\.com$/, says: /app needs to be on a paid plan|demo organisation/i,
    note: "That is the plan of the Xero app they made at developer.xero.com to sign Closedhand in, not their organisation's Xero subscription: on Xero's free Starter developer plan an app reaches only Xero's demo company, and their own organisation needs the app on Xero's Core developer plan or above, chosen for the app in My Apps at developer.xero.com (prices at developer.xero.com/pricing)." },
];
function errorNote(serverUrl, text) {
  let host = "";
  try { host = new URL(serverUrl).hostname; } catch { /* a command-style server has no address */ }
  const hit = ERROR_NOTES.find((n) => n.host.test(host) && n.says.test(String(text || "")));
  return hit ? `${text}\n\n${hit.note}` : text;
}

// One tool of one connection, called by Closedhand itself rather than the
// model (lib/voice-connections.js): the whole answer comes back, sound and
// all, for the caller to use.
async function callConnectionTool(userId, rowId, toolName, args) {
  if (!_cache.get(userId)?.get(rowId)) await getUserMcpTools(userId);
  const entry = _cache.get(userId)?.get(rowId);
  if (!entry) throw new Error("that connection isn't working right now");
  await ensureOpen(entry);
  entry.lastUsed = Date.now();
  require("./made-elsewhere").used(userId, entry.row.name);
  try {
    return await entry.client.callTool({ name: toolName, arguments: args }, undefined, { timeout: CALL_TIMEOUT_MS });
  } catch (e) {
    if (mcp.isAuthError(e)) {
      await dbUpdate(entry.row.id, { status: "needs_auth" });
      await closeEntry(entry);
      throw new Error(`${entry.row.name} needs signing in again`);
    }
    throw e;
  }
}

async function listUserMcpResources(userId, serverName) {
  const entry = findEntryByServer(userId, serverName);
  if (!entry) throw new Error(`No connected server called '${serverName}'`);
  await ensureOpen(entry);
  if (entry.stale) await refreshLists(entry);
  return {
    server: entry.row.name,
    resources: entry.resources.map((r) => ({ uri: r.uri, name: r.name, description: r.description || "", mimeType: r.mimeType || null })),
    templates: entry.resourceTemplates.map((r) => ({ uriTemplate: r.uriTemplate, name: r.name, description: r.description || "" })),
  };
}

async function readUserMcpResource(userId, serverName, uri) {
  const entry = findEntryByServer(userId, serverName);
  if (!entry) throw new Error(`No connected server called '${serverName}'`);
  await ensureOpen(entry);
  entry.lastUsed = Date.now();
  const result = await entry.client.readResource({ uri }, { timeout: CALL_TIMEOUT_MS });
  return mcp.renderReadResource(result);
}

async function getUserMcpPrompt(userId, serverName, promptName, args) {
  const entry = findEntryByServer(userId, serverName);
  if (!entry) throw new Error(`No connected server called '${serverName}'`);
  await ensureOpen(entry);
  entry.lastUsed = Date.now();
  const strArgs = {};
  for (const [k, v] of Object.entries(args || {})) strArgs[k] = typeof v === "string" ? v : JSON.stringify(v);
  const result = await entry.client.getPrompt({ name: promptName, arguments: strArgs }, { timeout: CALL_TIMEOUT_MS });
  return mcp.renderPrompt(result);
}

// The sign-in of a connected MCP server whose company's own API takes the
// same sign-in (lib/sign-in-hosts.js MCP_SIGN_INS), fresh: refreshed first
// when it has run out or is about to. Null when there is none or it needs
// signing in again (the connection is then marked so, as a failed tool call
// would mark it). A company may take each refresh token once (GitHub does), so
// two asked for together share one renewal, and the open connection to the same
// server is given what came of it.
const _signingIn = new Map();
function apiSignIn(userId, service) {
  const key = `${userId} ${service}`;
  if (!_signingIn.has(key)) _signingIn.set(key, readApiSignIn(userId, service).finally(() => _signingIn.delete(key)));
  return _signingIn.get(key);
}
async function readApiSignIn(userId, service) {
  const host = require("./sign-in-hosts").MCP_SIGN_INS[String(service || "").toLowerCase()];
  if (!host || !userId) return null;
  const { data } = await supabase.from("user_mcps").select("*").eq("user_id", userId);
  const found = (data || []).find((r) => { try { return new URL(r.server_url).hostname.toLowerCase() === host; } catch { return false; } });
  if (!found || found.auth_type !== "oauth") return null;
  const row = mcp.openRow(found);
  const token = await mcp.freshSignIn(row, async (patch) => {
    await dbUpdate(row.id, patch);
    const open = _cache.get(userId)?.get(row.id);
    if (open) Object.assign(open.row, patch);
  });
  if (!token && row.oauth_refresh_token) await dbUpdate(row.id, { status: "needs_auth" });
  return token;
}

// ---------------------------------------------------------------------------
// What the model sees
// ---------------------------------------------------------------------------

function isUserMcpTool(toolName) {
  return typeof toolName === "string" && toolName.startsWith(mcp.TOOL_PREFIX);
}

// The servers a person has connected, by name and host, as of this turn's
// check against the database (getUserMcpTools).
function connectedServers(userId) {
  const servers = [];
  for (const entry of _cache.get(userId)?.values() || []) {
    let host = null;
    try { host = new URL(entry.row.server_url).hostname.toLowerCase(); } catch { /* a command, not an address */ }
    servers.push({ name: entry.row.name, host });
  }
  return servers;
}

function getUserMcpToolDefs(userId) {
  const userCache = _cache.get(userId);
  if (!userCache) return [];
  const defs = [];
  for (const entry of userCache.values()) {
    for (const tool of entry.tools) {
      defs.push({
        name: tool.name,
        description: (tool.description || tool.title || "") + (entry.row.name ? ` (${entry.row.name})` : ""),
        input_schema: tool.inputSchema || { type: "object", properties: {} },
      });
    }
  }
  return defs;
}

// The server and action behind a model-facing name, for wording a question.
function describeUserMcpTool(userId, toolName) {
  const hit = findTool(userId, toolName);
  if (!hit) return { server: null, action: toolName };
  return { server: hit.entry.row.name, action: hit.tool.title || hit.tool.originalName };
}

// The question for a connected app's change: what it does in plain words,
// written from the conversation (or what a run was set to do), or, when that
// cannot be written, what will be sent without ids (lib/plain-change.js).
async function mcpQuestion(userId, toolName, input, { conversation, store } = {}) {
  const who = describeUserMcpTool(userId, toolName);
  const plain = require("./plain-change");
  const words = await plain.plainWords({ userId, store, conversation, server: who.server, action: who.action, input });
  return plain.card({ action: who.action, server: who.server, input, lead: words && words.lead, details: words && words.details });
}

// Whether a call to this tool should be put to the user before it runs.
function needsMcpConfirmation(userId, toolName) {
  const hit = findTool(userId, toolName);
  return !!(hit && mcp.isDestructive(hit.tool));
}

// Which app a change goes to and whether it asks first (lib/just-done.js).
function changeKinds(userId) {
  return require("./just-done").kinds({
    asks: (name) => isUserMcpTool(name) && needsMcpConfirmation(userId, name),
    server: (name) => { const hit = findTool(userId, name); return hit ? { url: hit.entry.row.server_url, id: hit.entry.row.id } : null; },
  });
}

// Whether a connected app's tool says it only reads (MCP's readOnlyHint).
function isReadOnlyUserMcpTool(userId, toolName) {
  const hit = findTool(userId, toolName);
  return !!(hit && hit.tool.annotations && hit.tool.annotations.readOnlyHint === true);
}

// Servers that publish prompts and resources are listed for the model so it
// knows to reach for mcp_prompt and mcp_resources.
function getUserMcpExtras(userId) {
  const userCache = _cache.get(userId);
  if (!userCache) return [];
  const out = [];
  for (const entry of userCache.values()) {
    if (!entry.prompts.length && !entry.resources.length && !entry.resourceTemplates.length) continue;
    out.push({
      server: entry.row.name,
      prompts: entry.prompts.map((p) => ({ name: p.name, description: p.description || "", args: (p.arguments || []).map((a) => a.name) })),
      resourceCount: entry.resources.length + entry.resourceTemplates.length,
    });
  }
  return out;
}

function disconnectUserMcp(userId, rowId) {
  const userCache = _cache.get(userId);
  if (!userCache) return;
  if (rowId) {
    const entry = userCache.get(rowId);
    if (entry) { closeEntry(entry); userCache.delete(rowId); }
  } else {
    for (const entry of userCache.values()) closeEntry(entry);
    _cache.delete(userId);
  }
}

// Stop servers nobody has used for a while. Remote sessions are cheap to
// reopen; a stdio process is a whole runtime sitting in memory.
setInterval(() => {
  const now = Date.now();
  for (const userCache of _cache.values()) {
    for (const entry of userCache.values()) {
      if (entry.client && now - entry.lastUsed > IDLE_MS) closeEntry(entry);
    }
  }
}, 5 * 60 * 1000).unref();

module.exports = { errorNote,
  serverNameForTool,
  getUserMcpTools,
  callUserMcpTool,
  callConnectionTool,
  connectionOf,
  isUserMcpTool,
  disconnectUserMcp,
  getUserMcpToolDefs,
  connectedServers,
  getUserMcpExtras,
  needsMcpConfirmation, mcpQuestion, changeKinds,
  isReadOnlyUserMcpTool,
  describeUserMcpTool,
  apiSignIn,
  listUserMcpResources,
  readUserMcpResource,
  getUserMcpPrompt,
};
