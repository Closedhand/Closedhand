// Linked WhatsApp can stay open, answering keep-alives and sending, while
// nothing comes in (lib/platforms/whatsapp-linked.js). An open connection
// that has heard nothing is opened again, so held messages arrive, at most
// once in half an hour.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
// The rule as the file has it, without loading the module (and the packages it needs).
const wa = read("lib/platforms/whatsapp-linked.js");
const box = {};
vm.runInNewContext(wa.match(/const REOPEN_GAP_MS = .*;/)[0] + "\n" + wa.slice(wa.indexOf("function deaf("), wa.indexOf("\n}\n", wa.indexOf("function deaf(")) + 2) + "\nthis.deaf = deaf;", box);
const { deaf } = box;

test("an open connection that has heard nothing since is opened again, at most once in half an hour", () => {
  const now = Date.parse("2026-12-04T14:00:00Z"), min = 60000;
  const quiet = { open: true, heardAt: now - 61 * min, since: now - 60 * min, reopenedAt: 0, now };
  assert.equal(deaf(quiet), true);
  assert.equal(deaf({ ...quiet, heardAt: now - 5 * min }), false, "heard within the hour");
  assert.equal(deaf({ ...quiet, open: false }), false, "a closed one is the watcher's to open");
  assert.equal(deaf({ ...quiet, reopenedAt: now - 20 * min }), false, "opened again 20 minutes ago");
  assert.equal(deaf({ ...quiet, reopenedAt: now - 31 * min }), true);
});

test("whatever comes in is timed, and Closedhand writing in the self-chat expects something back", () => {
  assert.match(wa, /for \(const tag of \["CB:message", "CB:receipt", "CB:notification"\]\) sock\.ws\.on\(tag, heard\);/);
  assert.match(wa, /if \(u\.connection === "open"\) \{\n\s*_open = true;\n\s*heard\(\);/, "opening counts as hearing");
  assert.match(wa, /noteCard\(message, last\);\n\s*afterWriting\(\);\n\s*return last;/);
  assert.match(wa, /setTimeout\(\(\) => reopenIfDeaf\(at - BEFORE_WRITING_MS, "since Closedhand wrote"\), ANSWER_MS\)/);
  assert.match(wa, /setInterval\(\(\) => reopenIfDeaf\(Date\.now\(\) - QUIET_MS, "for an hour"\), 5 \* 60 \* 1000\)\.unref\(\);/);
  assert.match(wa, /_reopenedAt = now;\n\s*console\.log\(`\[wa-linked\] nothing has come in \$\{why\}; opening the connection again`\);\n\s*try \{ _sock\.end\(new Error\("nothing coming in"\)\); \} catch \(_\) \{\}/);
  // Closed that way, the watcher opens it again: only a phone logout clears the session.
  assert.match(wa, /if \(code === DisconnectReason\.loggedOut\) \{/);
  // Turned off here, the log says so, not that the phone did it (2026-12-06).
  assert.match(wa, /const byUs = _sock !== sock;\n\s+_sock = null;/);
  assert.match(wa, /console\.log\(`\[wa-linked\] logged out \$\{byUs \? "by Closedhand" : "from the phone"\}; clearing session`\);/);
  assert.match(wa, /async function stopSocket\(\) \{\n\s+const s = _sock;\n\s+_sock = null;/, "stopping lets go of the socket before logging out");
});
