// lib/sign-in-hosts.js: where each sign-in may go.
//
// api_request and sandbox_gateway send a connected service's sign-in with a
// request to the address the model gives. The model reads mail and web pages
// all day, and any of them can tell it to send a request somewhere else, so a
// sign-in goes only to its own service's API addresses, listed here. A
// service with none listed has nothing sent for it. The rule holds for every
// service, including one whose code builds the address itself (Shopify), so
// it can't open up if that code changes. Services connected
// with a key are locked to their own address separately
// (lib/api-connections.js).

// "*.example.com" is any address under example.com, not example.com itself.
const HOSTS = {
  google: ["*.googleapis.com"],
  microsoft: ["graph.microsoft.com"],
  shopify: ["*.myshopify.com"],
  // Connected apps whose MCP sign-in also reaches their company's own API,
  // which has what their MCP tools lack: Xero's (files on an invoice, its PDF,
  // branding themes) and Slack's Web API (posting a file, for one), whose
  // uploads go to files.slack.com.
  xero: ["api.xero.com"],
  slack: ["slack.com", "files.slack.com"],
  // GitHub's, for what its tools leave out: starting a build, a release.
  github: ["api.github.com"],
};
// A service whose sign-in is its MCP connection's, by that server's address.
// Listed only once its company's API was seen to take that sign-in.
const MCP_SIGN_INS = { xero: "api.xero.com", slack: "mcp.slack.com", github: "api.githubcopilot.com" };

// The prompt's line naming each connected app whose sign-in also reaches its
// company's own API, so the model reaches past what its tools offer (a file
// on an invoice, a file posted in a channel). Empty when none is connected.
// servers: [{ name, host }] as lib/user-mcp.js connectedServers gives them.
function apiReachLine(servers) {
  const reach = (servers || []).map((s) => {
    const key = Object.keys(MCP_SIGN_INS).find((k) => MCP_SIGN_INS[k] === s.host);
    return key && `${s.name} (api_request service ${key}, ${HOSTS[key][0]})`;
  }).filter(Boolean);
  if (!reach.length) return "";
  return `Own API: ${reach.join("; ")}. The connection's sign-in reaches it, for what its tools lack: a file to put on a record or post, a PDF, a setting.\n`;
}

function hostOf(url) {
  try {
    const u = new URL(String(url || ""));
    return u.protocol === "https:" && !u.username && !u.password ? u.hostname.toLowerCase() : null;
  } catch { return null; }
}

// Whether a request to url may carry service's sign-in.
function signInMayGo(service, url) {
  const name = String(service || "").toLowerCase();
  const host = hostOf(url);
  const hosts = HOSTS[name];
  if (!host || !hosts) return false;
  return hosts.some((h) => (h.startsWith("*.") ? host.endsWith(h.slice(1)) : h === host));
}

// What the model is told instead, so it can correct the call.
function refusal(service) {
  const name = String(service || "");
  const hosts = HOSTS[name.toLowerCase()];
  if (!hosts) return `There is no sign-in for "${name}" to send. For a request without one, use service "none".`;
  return `The ${name} sign-in is only ever sent to ${hosts.join(" or ")}, over https. For any other address, use service "none".`;
}

module.exports = { signInMayGo, refusal, apiReachLine, hostOf, HOSTS, MCP_SIGN_INS };
