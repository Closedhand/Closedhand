// code-search.js: Closedhand's own web search for Closedhand Code. OpenCode's
// asks the person to pick a search company and sends their words there, so it
// is turned off (closedhand-code.js policiesFor) and the LLM has this instead,
// on a small MCP server. The search itself runs in the bot, as the chat's does
// (lib/code-search-route.js). The server's other tool starts the work once the
// person has agreed to a plan (closedhand-code.js leavePlan).
//
// Only the running Closedhand Code's key opens it, not the key for other
// coding apps.
const WHERE = "/code/tools";
const TOOL = {
  name: "web_search",
  description: "Search the web for documentation, error messages, releases or anything newer than you know. Returns titles, snippets and links; read a page in full with webfetch. The words go to a search engine, so never put the project's private code, names or keys in them.",
  inputSchema: { type: "object", properties: { query: { type: "string", description: "What to search for" }, count: { type: "number", description: "Results to return (default 5, max 10)" } }, required: ["query"] },
  annotations: { readOnlyHint: true, openWorldHint: true },
};
const START = {
  name: "start_work",
  description: "Only in Plan: call it as soon as the person says to go ahead with the plan you showed them. You can change files and run commands from then on. Never call it before they have said so.",
  inputSchema: { type: "object", properties: {} },
};

function asText({ results = [], summary, cite }) {
  if (!results.length && !summary) return "Nothing was found. Try other words.";
  return [summary, ...results.map((r, i) => [`[${i + 1}] ${r.title || r.url}`, r.url, r.snippet].filter(Boolean).join("\n")),
    cite ? "Name the sources you use from these results, with their links." : ""].filter(Boolean).join("\n\n");
}

// opens(key): closedhand-code.js's. search(query, count): the results.
// start(session): the words to answer start_work with.
function mount(app, json, { opens, search, start }) {
  app.all(WHERE, async (req, res, next) => {
    res.set("Cache-Control", "no-store");
    const key = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
    if (!key || !opens(key[1])) return res.status(401).json({ error: "Not allowed" });
    if (req.method !== "POST") return res.status(405).set("Allow", "POST").end();
    next();
  }, json({ limit: "100kb" }), async (req, res) => {
    const { id, method, params } = req.body || {};
    if (id === undefined || id === null) return res.status(202).end(); // told, not asked
    const say = (result) => res.json({ jsonrpc: "2.0", id, result });
    if (method === "initialize") return say({ protocolVersion: String(params?.protocolVersion || "2025-06-18"), capabilities: { tools: {} }, serverInfo: { name: "closedhand", version: "1" } });
    if (method === "ping") return say({});
    if (method === "tools/list") return say({ tools: [TOOL, START] });
    if (method === "tools/call" && params?.name === START.name) {
      // OpenCode says which session is calling.
      try { return say({ content: [{ type: "text", text: await start(String(params._meta?.["ai.opencode/sessionID"] || "")) }] }); }
      catch (e) { return say({ isError: true, content: [{ type: "text", text: String(e.message || "That did not work. Try once more.").slice(0, 300) }] }); }
    }
    if (method !== "tools/call" || params?.name !== TOOL.name) return res.json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Not something this does." } });
    const query = String(params.arguments?.query || "").trim();
    try {
      if (!query) throw new Error("Say what to search for.");
      say({ content: [{ type: "text", text: asText(await search(query, params.arguments?.count)) }] });
    } catch (e) { say({ isError: true, content: [{ type: "text", text: String(e.message || "Search failed.").slice(0, 300) }] }); }
  });
}

module.exports = { WHERE, TOOL, START, asText, mount };
