const SAFE_READS = new Set(["read_cached_record", "web_search", "web_fetch", "watch_video", "currency_convert", "weather_lookup", "search_cache", "search_calendar", "waiting_on_you", "list_flights", "list_bookings", "drive_search", "onedrive_search", "maps_search_places", "maps_directions", "maps_geocode", "air_quality"]);
// search_cache comes with the two that read what it finds: without them a job
// called read_cached_record and fetch_attachment knowing only their names,
// left out what they need, and spent steps on the errors.
const INITIAL = new Set(["get_tool_details", "list_connections", "get_facts", "search_cache", "read_cached_record", "fetch_attachment", "web_search", "web_fetch", "sandbox_exec", "sandbox_file_read", "sandbox_file_download", "use_skill", "agent_map", "save_report"]);
// A background job starts with a few tools in full and sees every other one
// (connected apps included) by name, unlocking a tool with get_tool_details:
// the same idea as the chat's core and on-demand tools. `initial` replaces
// the agent starting set for jobs that need different tools (Pulse).
function createToolScope(all, goal = "", { initial: startWith } = {}) {
  const byName = new Map(all.map(t => [t.name, t]));
  const words = String(goal).toLowerCase().match(/[a-z]{4,}/g) || [];
  const ranked = all.map(t => ({ tool: t, score: words.filter(w => (t.name + " " + t.description).toLowerCase().includes(w)).length }))
    .filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5).map(x => x.tool.name);
  const initial = new Set([...(startWith || INITIAL), ...ranked]);
  return {
    has: name => byName.has(name),
    describe: name => byName.has(name) ? { ...byName.get(name), note: "This tool is available on your next step." } : { error: "That tool is not available to this task." },
    catalog: "\nAvailable tools (request a schema with get_tool_details before using an additional tool): " + all.map(t => t.name).sort().join(", "),
    // What a step sends: the starting tools in a fixed order (with `extra`
    // after them), the same every step, and any other tool the job reaches
    // for announced in its messages (lib/announced-tools.js announceReached).
    request(messages = [], extra = []) {
      if (process.env.AGENT_TOOL_DISCOVERY === "0") return { tools: [...all, ...extra], messages };
      const tools = [...[...initial].sort().filter(n => byName.has(n)).map(n => byName.get(n)), ...extra];
      return { tools, messages: require("./announced-tools").announceReached(messages, tools, definition) };
    },
    definition,
    // A call missing what its tool requires, said back with what each missing
    // input is, instead of run with nothing there: a job that knew a tool only
    // by name sent sandbox_upload {} and was told "Attachment not found: undefined".
    missing(name, input) {
      const def = byName.get(name);
      const need = (def?.input_schema?.required || []).filter(k => input?.[k] == null || input[k] === "");
      if (!need.length) return null;
      const props = def.input_schema.properties || {};
      return `${name} was not run: it needs ${need.map(k => `${k} (${props[k]?.description || "required"})`).join("; ")}. Call it again with every required input.`;
    },
  };
  function definition(name) {
    const t = byName.get(name);
    return t ? { name: t.name, description: t.description, input_schema: t.input_schema } : null;
  }
}
async function runRead(userId, platform, chatId, name, input) {
  if (!SAFE_READS.has(name)) throw new Error("Concurrent execution is limited to isolated reads");
  const ctx = require("./context");
  return ctx.runWithInheritedContext(async () => {
    const store = await require("../user-store").UserStore.load(userId);
    require("./storage").swapToCloudStore(store, userId, chatId); ctx.activePlatform = platform;
    // No adapter save: this fresh read snapshot must not overwrite live chat state.
    return require("./tools/handlers").handleInternalTool(name, { ...input, _userId: userId, _chatId: chatId, _platform: platform });
  });
}
function prefetchReads(blocks, execute, concurrency = 3) {
  const calls = blocks.filter(b => b.type === "tool_use"); const pending = new Map();
  if (process.env.AGENT_PARALLEL_READS === "0" || calls.length < 2 || !calls.every(b => SAFE_READS.has(b.name))) return pending;
  let next = 0; const settlers = new Map();
  for (const call of calls) pending.set(call.id, new Promise(resolve => settlers.set(call.id, resolve)));
  const worker = async () => {
    while (next < calls.length) {
      const call = calls[next++];
      let result; try { result = await execute(call); } catch (error) { result = { error: error.message }; }
      settlers.get(call.id)(result);
    }
  };
  for (let i = 0; i < Math.min(concurrency, calls.length); i++) worker();
  return pending;
}
module.exports = { createToolScope, SAFE_READS, runRead, prefetchReads };
