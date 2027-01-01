// lib/line-said.js: what recent LINE messages said. A reply there names the
// message it answers only by number, so the start of each is kept, theirs and
// Closedhand's, for as long as people reply to things: the last few hundred.
const fs = require("fs");
const path = require("path");
const MOST = 300, LONGEST = 300;
const FILE = () => path.join(process.env.STORAGE_DIR || path.resolve(__dirname, "../storage"), "line-said.json");

let _said = null, _saving = null;
function all() {
  if (!_said) { try { _said = new Map(JSON.parse(fs.readFileSync(FILE(), "utf8"))); } catch (_) { _said = new Map(); } }
  return _said;
}
// what: { text } or, for something of theirs, { type, fileName }.
function keep(id, what) {
  if (!id) return;
  all().delete(String(id));
  all().set(String(id), what.text ? { text: String(what.text).slice(0, LONGEST) } : what);
  while (all().size > MOST) all().delete(all().keys().next().value);
  if (_saving) return;
  _saving = setTimeout(() => {
    _saving = null;
    try { fs.mkdirSync(path.dirname(FILE()), { recursive: true }); fs.writeFileSync(FILE(), JSON.stringify([...all()]), { mode: 0o600 }); }
    catch (e) { console.warn(`[line] recent messages not kept: ${e.message}`); }
  }, 1000);
  _saving.unref?.();
}
const of = (id) => all().get(String(id)) || null;
function forget() { _said = new Map(); try { fs.unlinkSync(FILE()); } catch (_) { /* none kept */ } }

module.exports = { keep, of, forget };
