// Answers for the sandbox computer while it is still being downloaded, and
// says how far that has got (closedhand.sh pull writes it, in MB).
const http = require("http"), fs = require("fs");
const SIZE_MB = 1100;
const far = () => { try { return Math.min(99, Math.round(Number(fs.readFileSync("/at", "utf8").split(" ")[1]) / SIZE_MB * 100)) || 0; } catch { return 0; } };
http.createServer((req, res) => {
  req.resume();
  const now = { status: "downloading", progress: far(), message: "Downloading the sandbox computer. You can keep using Closedhand." };
  const health = req.url === "/health";
  const asked = health || req.url === "/desktop/status" || req.url === "/runtime/start";
  res.writeHead(asked ? 200 : 503, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(health ? { status: "ok", workspace_status: now.status } : asked ? now : { ...now, error: now.message }));
}).listen(8080);
