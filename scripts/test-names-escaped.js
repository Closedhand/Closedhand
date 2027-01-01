// File, folder and document names come from files anyone can make (a page
// the sandbox downloaded, an email attachment, a file on the Mac), so the
// dashboard never puts one into its HTML as is. In a click handler a name
// goes through jsq(), as text through escapeHtml(). Before, names were
// escaped only for ', so a name holding " or \ or a tag ran script in the
// dashboard with the person's session.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const HOSTILE = [
  'a"onmouseover="alert(1)',
  "x'); alert(1); ('",
  "back\\slash'",
  "trailing\\",
  "<img src=x onerror=alert(1)>",
  "line\nbreak",
  "&quot;literal&#39;",
  "para\u2028sep",
];
const decode = (attr) => attr.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");

function helpers(file, start) {
  const src = read(file);
  const box = {};
  const jsq = src.slice(src.indexOf(start)).match(/function jsq\(s\) \{[\s\S]*?\n\s*\}/)[0];
  vm.runInNewContext(jsq + "\nthis.jsq = jsq;", box);
  return { src, jsq: box.jsq };
}

for (const file of ["webapp/views/index.html", "webapp/views/dashboard.html"]) {
  test(`${file}: a name in a click handler arrives as itself and can't end the handler`, () => {
    const { jsq } = helpers(file, "");
    for (const name of HOSTILE) {
      const attr = "open('" + jsq(name) + "')";
      assert.doesNotMatch(attr, /["<>]/, "nothing that ends the attribute or starts a tag: " + JSON.stringify(name));
      let got;
      vm.runInNewContext(decode(attr), { open: (v) => { got = v; } });
      assert.equal(got, name, "the handler gets exactly the name");
    }
  });
}

test("text names are escaped, and no page escapes a name for ' alone", () => {
  const page = read("webapp/views/index.html");
  const box = {};
  vm.runInNewContext(page.slice(page.indexOf("function escapeHtml(s) {\n  if (typeof s"), page.indexOf("\n}", page.indexOf("function escapeHtml(s) {\n  if (typeof s")) + 2) + "\nthis.escapeHtml = escapeHtml;", box);
  for (const name of HOSTILE) assert.doesNotMatch(box.escapeHtml(name), /[<>"']/);
  for (const file of ["webapp/views/index.html", "webapp/views/dashboard.html"]) {
    const src = read(file);
    const loose = (src.match(/\.replace\(\/'\/g,\s*"\\\\'"\)/g) || []).length;
    assert.equal(loose, 1, `${file}: only jsq() itself escapes ' for a script`);
  }
  assert.match(page, /'<span class="mon-row-name" data-own>'\+escapeHtml\(f\.name\)/);
  assert.match(page, /else html\+='<span>'\+escapeHtml\(parts\[i\]\)\+'<\/span>';\}/, "the breadcrumb's last folder too");
  assert.match(page, /title="'\+escapeHtml\(f\.name\)\+'">'\+escapeHtml\(f\.name\)/);
  assert.match(page, /var name = document\.createElement\('span'\); name\.className = 'att-name'; if \(f\.name\) name\.setAttribute\('data-own', ''\); name\.textContent = f\.name \|\| 'Document';/, "a file's name is text, never markup");
  assert.doesNotMatch(page.slice(page.indexOf("function attCard(f) {"), page.indexOf("function attPic(")), /innerHTML/, "nothing in a file's card is markup");
  assert.match(page, /ragRetrieveDoc\(\\'' \+ jsq\(r\.document_id\) \+ '\\',\\'' \+ jsq\(r\.document_name \|\| 'file'\) \+ '\\'\)/);
});

test("a name in a sandbox shell command is only ever that name", () => {
  const { execFileSync } = require("node:child_process");
  const os = require("node:os");
  const server = read("webapp/server.js");
  const box = { Buffer };
  vm.runInNewContext(server.slice(server.indexOf("const shq = "), server.indexOf("\n", server.indexOf("const shq = ")) + 1) + "\nthis.shq = shq;", box);
  const marker = path.join(os.tmpdir(), `ch-name-test-${process.pid}`);
  const names = [`a'; touch ${marker}; echo '`, `$(touch ${marker})`, "`touch " + marker + "`", 'say "hi" & $HOME', "ends with \\", "ünïcode 名前"];
  for (const name of names) {
    assert.equal(execFileSync("/bin/sh", ["-c", `printf %s ${box.shq(name)}`]).toString(), name);
  }
  assert.equal(fs.existsSync(marker), false, "no name ran a command");
  assert.doesNotMatch(server, /language: "bash", code: `[^`]*"\$\{(destPath|parentDir)\}"/, "sandbox commands quote names with shq()");
});

// The dashboard's escapers went through a node's textContent, which never
// escapes quotes, so an email attachment's name in a title="..." could end
// the attribute and add a handler of its own. They escape all five now, and
// a name inside a script in an attribute goes through jsq() alone: &#39; is
// turned back into ' before the script reads it.
test("the dashboard escapes every quote, and a script in an attribute takes jsq() alone", () => {
  const src = read("webapp/views/dashboard.html");
  const box = {};
  const grab = (name) => src.match(new RegExp(`\\n    function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n    \\}`))[0];
  vm.runInNewContext(["escHtml", "escAttribute", "esc", "webUrl"].map(grab).join("\n") + "\nthis.escHtml = escHtml; this.esc = esc; this.escAttribute = escAttribute; this.webUrl = webUrl;", box);
  for (const name of HOSTILE) {
    for (const f of [box.escHtml, box.esc, box.escAttribute]) {
      const out = f(name);
      assert.doesNotMatch(out, /[<>"']/, JSON.stringify(name));
      assert.equal(decode(out), name, "the name still reads as itself");
    }
  }
  assert.equal(box.esc(""), "");
  assert.equal(box.escHtml(undefined), "");
  assert.match(src, /function escapeHtml\(s\) \{ return escHtml\(String\(s\)\); \}/);
  // Nothing HTML-escaped stands inside a quoted script string in a handler.
  for (const file of ["webapp/views/dashboard.html", "webapp/views/index.html"]) {
    const page = read(file);
    assert.doesNotMatch(page, /\\'' \+ (?:esc|escHtml|escAttribute|escapeHtml)\(/, `${file}: a handler's string is jsq()'d, not HTML-escaped`);
    assert.doesNotMatch(page, /'" \+ escAttribute\(/, file);
    assert.doesNotMatch(page, /\('\$\{(?!jsq\()/, `${file}: a template literal handler's string is jsq()'d`);
  }
  const unwrapped = [...src.matchAll(/\\'' \+ ([^']+?) \+ '\\'/g)].map((m) => m[1]).filter((x) => !/^jsq\(|^escapeAttr\(/.test(x));
  assert.deepEqual(unwrapped, [], "every value inside a dashboard handler's quotes goes through jsq()");
  assert.match(src, /onclick: "openGoal\('" \+ jsq\(g\.id\) \+ "'\)"/);
  assert.match(src, /"cancelPlan\('bookings', '" \+ jsq\(b\.id\) \+ "'\)"/);
  assert.match(src, /disconnectFromSettings\('\$\{jsq\(c\.service\)\}','\$\{jsq\(c\.name\)\}', false, this\)/);
});

test("a link built from data is a web page or a page of the dashboard, never a script", () => {
  const src = read("webapp/views/dashboard.html");
  const box = {};
  vm.runInNewContext(src.match(/\n    function webUrl\(u\) \{[\s\S]*?\n    \}/)[0] + "\nthis.webUrl = webUrl;", box);
  for (const bad of ["javascript:alert(1)", " JavaScript:alert(1)", "java\tscript:alert(1)", "\u0001javascript:alert(1)", "data:text/html,<script>alert(1)</script>", "vbscript:x", "//evil.example/x", "/\\evil.example", "ftp://x", "", null]) {
    assert.equal(box.webUrl(bad), "", JSON.stringify(bad));
  }
  for (const good of ["https://airline.example/checkin?ref=AB12", "http://hotel.example/", "HTTPS://x.example", "/api/files/123/download", "/mail/abc"]) {
    assert.equal(box.webUrl(good), good, good);
  }
  // Every link and every navigation from data goes through it.
  assert.match(src, /if \(webUrl\(det\.check_in_url\)\) facts\.push\('<span><a href="' \+ escHtml\(webUrl\(det\.check_in_url\)\) \+ '"/);
  assert.match(src, /href="' \+ escHtml\(webUrl\(mail\)\) \+ '"/);
  assert.match(src, /' href="' \+ escHtml\(webUrl\(d\.url\)\) \+ '" target="_blank" rel="noopener" title="' \+ escHtml\(d\.name\) \+ '"/, "an attachment's name is escaped in its title");
  assert.equal((src.match(/if \(webUrl\(data\.redirect_url\)\) \(window\.top \|\| window\)\.location\.href = webUrl\(data\.redirect_url\);/g) || []).length, 2);
  for (const sink of [/source\.href = webUrl\(data\.source\);/, /pair\.href = webUrl\(p\.pairingUrl\);/, /railwayOpen\.href = webUrl\(railwayHome\.project\);/, /a\.href = webUrl\(url\);/, /window\.top\.location\.href = webUrl\(j\.url\);/]) assert.match(src, sink);
  assert.doesNotMatch(src, /href="' \+ escHtml\((?!webUrl\()/, "no other href from data");
});

test("the web chat shows a file's name as text, in a sent file and while dragging one", () => {
  const page = read("webapp/views/index.html");
  assert.match(page, /else if \(f\.name\) el = attCard\(\{ name: f\.name,/);
  assert.doesNotMatch(page, /<\/svg>' \+ \(f\.name/);
  assert.match(page, /ghost\.textContent = fileName;/);
  assert.match(page, /ghost\.append\(' ' \+ fileName \+ ' \+ ' \+ \(paths\.length - 1\) \+ ' more'\);/);
  assert.doesNotMatch(page, /ghost\.innerHTML = fileName/);
  assert.match(page, /ragBrowse\('gdrive','root',undefined,'" \+ jsq\(a\.account\) \+ "'\)/);
});
