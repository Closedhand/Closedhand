// code-github.js: GitHub in Closedhand Code on a Mac with no GitHub sign-in
// of its own. Its commands run as the person's Terminal would, so a Mac where
// git signs in to GitHub already is left exactly as it is. On any other, git
// and the small github-api command below use the GitHub connection the person
// made in Closedhand, asked for at each use (lib/code-github-route.js), so one
// made in the middle of a job counts at once.
//
// The sign-in is never shown to the LLM or written down. What the commands
// carry is a key that gets it from this computer alone, for as long as this
// run of OpenCode lasts.
const fs = require("fs");
const path = require("path");
const WHERE = "/code/github";
const KEY = "CLOSEDHAND_CODE_GITHUB";
const quoted = (text) => "'" + String(text).replace(/'/g, `'\\''`) + "'";
// Nobody is there to answer a question from git or a helper of theirs.
const QUIET = { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", GCM_INTERACTIVE: "never" };
const NOT_CONNECTED = "GitHub is not connected to Closedhand. The person connects it on the Connections tab of their Closedhand dashboard, with a short code. Then this works.";

// Whether git signs in to GitHub here already, without reading the sign-in.
// Only a clear no counts. /usr/bin/git on a Mac with no developer tools puts
// up an installer, so it is not run there.
const ASKING = `g=$(command -v git) || exit 3
if [ "$g" = /usr/bin/git ] && [ -x /usr/bin/xcode-select ] && ! /usr/bin/xcode-select -p >/dev/null 2>&1; then exit 3; fi
printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill 2>/dev/null | grep -q '^password=.'`;
async function signedInHere(run, env, cwd) {
  try { await run("/bin/sh", ["-c", ASKING], { env: { ...env, ...QUIET }, cwd, timeout: 8000 }); return true; }
  catch (e) { return !(e.code === 1 || e.code === 3); }
}

const TOKEN = (url) => `printf 'header = "Authorization: Bearer %s"\\n' "$${KEY}" | /usr/bin/curl -q -sf -m 70 -K - ${quoted(url)}`;
// git asks this for a sign-in to github.com. Given nothing by Closedhand, it
// asks whatever the person has set up since.
const signInScript = (url) => `#!/bin/sh
[ "$1" = get ] || exit 0
host= protocol=
while IFS='=' read -r name value && [ -n "$name" ]; do
  case "$name" in host) host=$value ;; protocol) protocol=$value ;; esac
done
[ "$protocol://$host" = https://github.com ] || exit 0
token=$(${TOKEN(url)})
if [ -n "$token" ]; then printf 'username=x-access-token\\npassword=%s\\n' "$token"; exit 0; fi
unset GIT_CONFIG_COUNT
export GIT_ASKPASS= SSH_ASKPASS= GCM_INTERACTIVE=never
printf 'protocol=https\\nhost=github.com\\n\\n' | git credential fill 2>/dev/null && exit 0
echo ${quoted(NOT_CONNECTED)} >&2
`;
// What git can't do there: a new repository, a pull request, a release.
const apiScript = (url) => `#!/bin/sh
case "$1" in GET|POST|PUT|PATCH|DELETE) ;; *) echo "Usage: github-api GET|POST|PUT|PATCH|DELETE /path ['JSON']" >&2; exit 2 ;; esac
case "$2" in /*) ;; *) echo "The path starts with /, as in /user/repos" >&2; exit 2 ;; esac
token=$(${TOKEN(url)})
[ -n "$token" ] || { echo ${quoted(NOT_CONNECTED)} >&2; exit 1; }
method=$1 where="https://api.github.com$2" body=$3
set -- -q -sS -g -m 60 --fail-with-body -X "$method" -A Closedhand -H 'Accept: application/vnd.github+json'
if [ "$method" != GET ] && [ -n "$body" ]; then set -- "$@" -H 'Content-Type: application/json' --data-raw "$body"; fi
printf 'header = "Authorization: Bearer %s"\\n' "$token" | /usr/bin/curl "$@" -K - "$where"
`;
// Put in `dir`, and what the commands' settings gain for them. Theirs for
// github.com are emptied first: they had no sign-in to give, and git hands
// each helper in the list the one that worked, to keep.
function lend({ dir, url, key, env }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const put = (name, text) => { const file = path.join(dir, name); fs.writeFileSync(file, text, { mode: 0o700 }); fs.chmodSync(file, 0o700); return file; };
  put("github-api", apiScript(url));
  const helper = "!" + quoted(put("github-sign-in", signInScript(url))), n = Number(env.GIT_CONFIG_COUNT) || 0, name = "credential.https://github.com.helper";
  return { GIT_TERMINAL_PROMPT: "0", [KEY]: key, PATH: [env.PATH, dir].filter(Boolean).join(path.delimiter), GIT_CONFIG_COUNT: String(n + 2),
    ["GIT_CONFIG_KEY_" + n]: name, ["GIT_CONFIG_VALUE_" + n]: "", ["GIT_CONFIG_KEY_" + (n + 1)]: name, ["GIT_CONFIG_VALUE_" + (n + 1)]: helper };
}
const NOTE = `
GitHub: git here signs in with the GitHub connection the person made in Closedhand, for https://github.com addresses. For what git can't do there, such as a new repository, a pull request or a release, run github-api: \`github-api POST /user/repos '{"name":"garden","private":true}'\`. A new repository is private unless they ask for a public one. Told that GitHub is not connected, tell them how to connect it and wait: never ask them for a token or key.
`;

// opens(key): closedhand-code.js's. signIn(): the connection's, or null.
function mount(app, { opens, signIn }) {
  app.all(WHERE, async (req, res) => {
    res.set("Cache-Control", "no-store");
    const key = /^Bearer\s+(\S+)$/i.exec(String(req.headers.authorization || ""));
    if (!key || !opens(key[1])) return res.status(401).end();
    if (req.method !== "GET") return res.status(405).set("Allow", "GET").end();
    try {
      const token = await signIn();
      if (!/^[\w.-]+$/.test(token || "")) return res.status(404).end();
      res.type("text/plain").send(token);
    } catch (e) {
      console.warn("[closedhand code] GitHub's sign-in was not read:", String(e.message).slice(0, 120));
      res.status(503).end();
    }
  });
}

module.exports = { WHERE, KEY, NOTE, NOT_CONNECTED, signedInHere, lend, mount };
