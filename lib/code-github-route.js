// lib/code-github-route.js: POST /internal/code-github, the sign-in of the
// person's GitHub connection for Closedhand Code (webapp/code-github.js),
// renewed first if it has run out. { token }, null with none connected.
function register(app, deps = {}) {
  const verifyToken = deps.verifyToken || require("./web-chat-ws").verifyToken;
  const signIn = deps.signIn || require("./user-mcp").apiSignIn;
  app.post("/internal/code-github", async (req, res) => {
    const userId = verifyToken(req.get("x-closedhand-token"));
    if (!userId) return res.status(401).json({ error: "Not allowed" });
    res.set("Cache-Control", "no-store");
    try { res.json({ token: (await signIn(userId, "github")) || null }); }
    catch (e) {
      console.warn("[code-github]", String(e.message).slice(0, 200));
      res.status(503).json({ error: "GitHub's sign-in could not be read." });
    }
  });
}

module.exports = { register };
