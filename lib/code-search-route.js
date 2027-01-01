// lib/code-search-route.js: POST /internal/code-search, how Closedhand Code
// (webapp/code-search.js) searches the web: as the chat does, with a search
// service the person connected, then their LLM provider's search, then free
// search (lib/web-search.js). { query, count } in, { results, source } out.
function register(app, deps = {}) {
  const verifyToken = deps.verifyToken || require("./web-chat-ws").verifyToken;
  const takeOver = deps.takeOver || require("./connection-jobs").takeOver;
  const webSearch = deps.webSearch || require("./web-search").webSearch;
  const settingsOf = deps.settingsOf || (async (userId) => {
    const { data, error } = await require("./db").supabase.from("profiles").select("settings").eq("id", userId).maybeSingle();
    if (error) throw new Error(error.message);
    return data?.settings || {};
  });
  app.post("/internal/code-search", async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    const query = String(req.body?.query || "").trim().slice(0, 1000), count = Number(req.body?.count) || 5;
    if (!query) return res.status(400).json({ error: "Nothing to search for." });
    require("./idle").touch();
    try {
      const theirs = await takeOver("web_search", { query, count, _userId: userId }).catch(() => null);
      const { results, source, summary, cite } = theirs || await webSearch(query, count, { settings: await settingsOf(userId) });
      res.json({ results, source, ...(summary ? { summary } : {}), ...(cite ? { cite } : {}) });
    } catch (e) {
      console.warn("[code-search]", String(e.message).slice(0, 200));
      res.status(503).json({ error: `Search failed: ${e.message}` });
    }
  });
}

module.exports = { register };
