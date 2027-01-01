// lib/pc-reads.js -- whether a PowerShell command only reads (mac-gate.js
// shellReadsOnly, on a PC).
//
// PowerShell does its sums, columns and filters in the command itself, so
// "how much space is left?" is a line with blocks and calculations in it, and
// a list of names is not enough to tell it from one that changes something.
// This reads the whole line as PowerShell does: every command in it, however
// deep, is one that reads, and every other part is a value, a sum or a
// comparison. Anything it doesn't know is a change. What it refuses above all:
//   a command not on the list, one run by address (&, .), a file written (>)
//   a method that isn't on the list ($_.Delete()), or a property set
//   a place on another computer (\\name, -ComputerName), which Windows signs
//     in to just by looking: so a path is only ever one written out in the
//     command, never one the command puts together

// Those that take a path, and then those that don't.
const PATHS = new Set(["get-childitem", "gci", "ls", "dir", "get-content", "gc", "cat", "type", "get-item", "gi", "get-itemproperty", "gp", "get-itempropertyvalue", "select-string", "sls", "findstr",
  "set-location", "cd", "sl", "test-path", "resolve-path", "rvpa", "split-path", "join-path", "get-filehash", "get-acl", "get-counter", "where.exe", "tree"]);
const READS = new Set([...PATHS, "measure-object", "measure", "select-object", "select", "sort-object", "sort", "group-object", "group", "get-unique", "where-object", "where", "?", "foreach-object", "foreach", "%",
  "format-table", "ft", "format-list", "fl", "format-wide", "fw", "out-string", "out-null", "out-host", "out-default", "get-date", "get-location", "pwd", "gl", "get-process", "gps", "ps", "get-service", "gsv",
  "get-command", "gcm", "get-psdrive", "gdr", "get-volume", "get-disk", "get-physicaldisk", "get-partition", "get-computerinfo", "systeminfo", "get-hotfix", "get-uptime", "get-timezone", "get-culture",
  "get-startapps", "get-appxpackage", "get-printer", "get-netipaddress", "get-netadapter", "get-nettcpconnection", "get-eventlog", "get-winevent", "get-scheduledtask", "get-ciminstance", "gcim", "get-wmiobject", "gwmi",
  "hostname", "whoami", "ver", "write-output", "echo", "write-host", "convertto-json", "convertto-csv", "convertto-html", "get-clipboard", "gcb", "new-timespan"]);
// What may come before one that takes its path from the line ("list | sort |
// read"): files as listed, and what only picks among them.
const FILES = new Set(["get-childitem", "gci", "ls", "dir", "get-item", "gi"]);
const PICKS = new Set(["where-object", "where", "?", "sort-object", "sort", "select-object", "select", "get-unique"]);
const TYPES = /^(?:math|int|int32|int64|long|uint64|double|decimal|float|single|string|bool|datetime|timespan|pscustomobject|ordered|array|environment)$/i;
const STATICS = /^(?:now|utcnow|today|parse|parseexact|getfolderpath|machinename|username|osversion|processorcount|tickcount|is64bitoperatingsystem|join|format|isnullorempty|isnullorwhitespace|empty|fromdays|fromhours|fromminutes|fromseconds|frommilliseconds|minvalue|maxvalue|zero)$/i;
const METHODS = /^(?:tostring|substring|split|trim|trimstart|trimend|replace|tolower|toupper|startswith|endswith|contains|indexof|lastindexof|padleft|padright|add(?:days|hours|minutes|seconds|months|years)|subtract|tolocaltime|touniversaltime|toshortdatestring|toshorttimestring|equals|compareto|where)$/i;
const OPERATOR = /-(?:[ci]?(?:eq|ne|gt|lt|ge|le|like|notlike|match|notmatch|contains|notcontains|in|notin|replace|split)|and|or|xor|f|is|isnot|as|join|band|bor)(?![\w-])|\.\.|[+\-*/%](?![+\-=])/iy;
const KNOWN_PLACE = /^\$(?:env:\w+|home|pwd|null|true|false)$/i;
const ELSEWHERE = /(?:^|[:,=;])[\\/]{2}/;

class No extends Error {}

function readsOnly(command) {
  const src = String(command || "");
  if (!src.trim() || /[`\u2018-\u201F\0]/.test(src)) return false;
  try { return new Line(src).whole(); }
  catch (e) { if (e instanceof No || e instanceof RangeError) return false; throw e; }
}

class Line {
  constructor(src) { this.src = src; this.i = 0; this.commands = 0; }
  no() { throw new No(); }
  at(re) { re.lastIndex = this.i; return re.exec(this.src); }
  eat(re) { const m = this.at(re); if (m) this.i += m[0].length; return m; }
  need(re) { return this.eat(re) || this.no(); }
  space() { this.eat(/[ \t]+/y); }
  gap() { this.eat(/(?:\s|#[^\n]*)+/y); }
  whole() { this.list(null); return this.commands > 0; }

  // Lines one after another, to the end or to what closes them.
  list(close) {
    for (;;) {
      this.eat(/(?:\s|;|#[^\n]*)+/y);
      if (this.i >= this.src.length) return close ? this.no() : undefined;
      if (close && this.src[this.i] === close) { this.i++; return; }
      this.line();
      this.space();
      if (this.i < this.src.length && !/[;\n\r#]/.test(this.src[this.i]) && this.src[this.i] !== close) this.no();
    }
  }
  block() { this.gap(); this.need(/\{/y); this.list("}"); }

  line() {
    if (this.eat(/if(?=\s*\()/iy)) {
      for (;;) {
        this.gap(); this.need(/\(/y); this.list(")"); this.block();
        if (this.eat(/\s*elseif(?=\s*\()/iy)) continue;
        if (this.eat(/\s*else(?=\s*\{)/iy)) this.block();
        return;
      }
    }
    if (this.eat(/foreach\s*\(\s*\$\w+\s+in\s+/iy)) { this.line(); this.gap(); this.need(/\)/y); this.block(); return; }
    // A value given a name lasts as long as the command does.
    if (this.eat(/\$(?!env:|(?:_|home|pwd|null|true|false)\b)\w+\s*=(?!=)\s*/iy)) return this.line();
    let listed = true;
    for (let stage = 0; ; stage++) {
      this.gap();
      const word = this.at(/[A-Za-z?%][\w.?%-]*(?=[\s|;(){}]|$)/y);
      if (word) { this.i += word[0].length; listed = this.command(word[0].toLowerCase(), stage, listed); }
      else if (stage) this.no();
      else { this.sum(); listed = false; }
      this.space();
      if (this.at(/\|\|/y) || !this.eat(/\|/y)) return;
    }
  }

  // One command and what it is given. Answers whether what comes out of it is
  // still files as they were listed.
  command(name, stage, listed) {
    if (!READS.has(name)) this.no();
    this.commands++;
    const path = PATHS.has(name), each = /^(?:foreach-object|foreach|%)$/.test(name);
    if (path && stage && !listed) this.no();
    let made = false;
    for (;;) {
      this.space();
      if (this.i >= this.src.length || /[|;\n\r)}#]/.test(this.src[this.i])) break;
      if (this.eat(/(?:[12*]?>\s*\$null|2>&1)(?=[\s|;)}]|$)/iy) || this.eat(/,\s*/y)) continue;
      if (name === "systeminfo" || name === "whoami") { if (!this.eat(/\/(?:fo|nh|all|user|groups|priv|table|list|csv)\b/iy) && !this.eat(/(?:table|list|csv)\b/iy)) this.no(); continue; }
      const option = this.eat(/-[A-Za-z]\w*:?/y);
      if (option) {
        if (/^-(?:c|co|com|comp|compu\w*|cn|ci|cim\w*|se|ses|sess\w*|as\w*job|credential)?:?$/i.test(option[0])) this.no();
        if (each && !/^-(?:begin|process|end):?$/i.test(option[0])) this.no();
        continue;
      }
      if (this.eat(/\{/y)) { if (path) this.no(); this.list("}"); continue; }
      if (each) this.no();
      if (this.at(/\(|\$\(|@[({]/y)) { if (path) this.no(); made = true; this.value(); continue; }
      this.given(path);
    }
    return stage ? listed && PICKS.has(name) && !made : FILES.has(name);
  }

  // A word, a quoted text or a named value given to a command, joined to
  // whatever touches it, as PowerShell joins them.
  given(path) {
    let text = "";
    for (;;) {
      const quoted = this.at(/['"]/y);
      if (quoted) { text += this.quoted(path); continue; }
      const named = this.eat(/\$(?:env:\w+|\w+)/iy);
      if (named) {
        if (path && !KNOWN_PLACE.test(named[0])) this.no();
        text += "place"; if (!path) this.after(); continue;
      }
      const word = this.eat(/[^\s'"|;(){},&<>$@]+/y);
      if (word) { text += word[0]; continue; }
      break;
    }
    if (!text && !/['"]/.test(this.src[this.i - 1] || "")) this.no();
    if (ELSEWHERE.test(text) || /win32_product\b/i.test(text)) this.no();
  }
  quoted(path) {
    const plain = this.eat(/'((?:[^']|'')*)'/y);
    if (plain) return plain[1];
    this.need(/"/y);
    let text = "";
    for (;;) {
      if (this.eat(/"(?!")/y)) return text;
      if (this.eat(/\$\(/y)) { if (path) this.no(); this.list(")"); text += "value"; continue; }
      const named = this.eat(/\$(?:env:\w+|\w+)/iy);
      if (named) { if (path && !KNOWN_PLACE.test(named[0])) this.no(); text += "place"; continue; }
      const more = this.eat(/""|\$(?![{(\w])|[^"$]+/y) || this.no();
      text += more[0];
    }
  }

  // Values, sums and comparisons.
  sum() {
    this.value();
    for (;;) {
      this.space();
      if (this.eat(/,\s*/y) || this.eat(OPERATOR)) { this.gap(); this.value(); continue; }
      return;
    }
  }
  value() {
    this.space();
    while (this.eat(/(?:-not\b|!|-join\b|-split\b|[+-](?=[\d.$(]))\s*/iy)) this.space();
    const type = this.eat(/\[([\w.]+)(?:\[\])?\]\s*/y);
    if (type) {
      if (!TYPES.test(type[1].replace(/^system\./i, ""))) this.no();
      const part = this.eat(/::(\w+)/y);
      if (!part) return this.value();
      if (!/^(?:system\.)?math$/i.test(type[1]) && !STATICS.test(part[1])) this.no();
      if (this.eat(/\(/y)) this.inside(")");
      return this.after();
    }
    if (this.at(/['"]/y)) { if (ELSEWHERE.test(this.quoted(false))) this.no(); }
    else if (this.eat(/\$\(|@\(|\(/y)) this.list(")");
    else if (this.eat(/@\{/y)) this.table();
    else if (this.eat(/\{/y)) this.list("}");
    else if (!this.eat(/\$(?:env:\w+|\w+)/iy) && !this.eat(/(?:\d+(?:\.\d+)?|\.\d+)(?:[kmgtp]b|[ld])?(?![\w])/iy)) this.no();
    this.after();
  }
  // What hangs off a value: a property read, a method on the list, one of many.
  after() {
    for (;;) {
      const member = this.eat(/\.([A-Za-z_]\w*)/y);
      if (member) { if (this.eat(/\(/y)) { if (!METHODS.test(member[1])) this.no(); this.inside(")"); } continue; }
      if (this.eat(/\[(?=[-\d$'"])/y)) { this.inside("]"); continue; }
      return;
    }
  }
  inside(close) {
    this.gap();
    if (this.src[this.i] === close) { this.i++; return; }
    this.sum(); this.gap();
    if (this.src[this.i] !== close) this.no();
    this.i++;
  }
  table() {
    for (;;) {
      this.eat(/(?:\s|;)+/y);
      if (this.eat(/\}/y)) return;
      this.need(/(?:[\w-]+|'[^']*'|"[^"$]*")\s*=\s*/y);
      this.line();
      this.space();
      if (this.i >= this.src.length || !/[;\n\r}]/.test(this.src[this.i])) this.no();
    }
  }
}

module.exports = { readsOnly };
