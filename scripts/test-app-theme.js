// Light or dark for every page the app serves: colours by name, the person's
// pick (Settings, Appearance) put on each page as it is served, and theme.js
// setting the theme before anything is drawn. Invented values only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// The app's pages. Telegram's and LINE's mini apps follow their own app's
// theme (Telegram's and LINE's colours), so they are not among them.
const PAGES = ["dashboard", "index", "setup", "login", "setup-code", "keep"].map((p) => `webapp/views/${p}.html`);

test("the app names its colours: no page, style or script holds a palette value", () => {
  const css = fs.readdirSync(path.join(root, "webapp/public")).filter((f) => f.endsWith(".css")).map((f) => `webapp/public/${f}`);
  // theme.js keeps the browser bar's two colours, which take values.
  const js = fs.readdirSync(path.join(root, "webapp/public")).filter((f) => f.endsWith(".js") && f !== "theme.js").map((f) => `webapp/public/${f}`);
  const iface = read("webapp/public/interface.css");
  const darkHex = [...iface.slice(0, iface.indexOf(':root[data-theme="light"]')).matchAll(/--[\w-]+:\s*#([0-9A-Fa-f]{6});/g)].map((m) => m[1]);
  assert.ok(darkHex.length >= 30, "the names are defined");
  const triples = darkHex.map((h) => [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16)).join("\\s*,\\s*"));
  const palette = new RegExp(`(?<![&\\w%])#(?:${darkHex.join("|")})\\b|rgba?\\(\\s*(?:${triples.join("|")})\\s*[,)]`, "i");
  for (const file of [...PAGES, ...css, ...js]) {
    let text = read(file).replace(/<meta name="theme-color"[^>]*>/g, "");
    // Only the names' own definitions hold values.
    if (file === "webapp/public/interface.css") text = text.replace(/:root(?:\[data-theme="light"\])? \{[^}]*--fg:[^}]*\}/g, "");
    const hit = text.match(palette);
    assert.equal(hit, null, `${file} uses a colour's value (${hit && hit[0]}), not its name`);
  }
  assert.match(iface, /:root\[data-theme="light"\] \{\n  color-scheme: light;\n  --fg: #1A1817; --fg-rgb: 26,24,23;/, "with a light value for each");
});

test("every page sets its theme before anything is drawn", () => {
  for (const page of PAGES) {
    assert.match(read(page), /<meta name="viewport"[^>]*>\s*<script src="\/theme\.js"><\/script>/, `${page} loads theme.js first`);
  }
  const theme = read("webapp/public/theme.js");
  assert.match(theme, /return p === 'device' \? \(device\.matches \? 'light' : 'dark'\) : p;/, "Match this device follows the device");
  assert.match(theme, /device\.addEventListener\('change', function \(\) \{ if \(pick\(\) === 'device'\) apply\(current\(\)\); else label\(\); \}\);/, "and its changes");
  assert.match(theme, /document\.startViewTransition/, "switching plays the transition");
  assert.match(read("webapp/public/interface.css"), /\.theme-ring \{[^}]*view-transition-name: theme-ring;/, "with closedhand.com's ember ring");
});

test("the pick is put on every page as it is served, and only a real pick", () => {
  const assets = require("../webapp/assets");
  const html = '<!DOCTYPE html>\n<html lang="en"><head></head></html>';
  assets.setAppearance("light");
  assert.match(assets.withAppearance(html), /<html data-theme-pick="light" lang="en">/);
  assets.setAppearance("dark");
  assert.match(assets.withAppearance(html), /<html data-theme-pick="dark" lang="en">/);
  for (const other of ["device", undefined, "sepia", '"><script>']) {
    assets.setAppearance(other);
    assert.equal(assets.withAppearance(html), html, `${other} leaves it to the device`);
  }
  const server = read("webapp/server.js");
  assert.match(server, /app\.post\("\/api\/settings\/appearance"[\s\S]{0,400}\["device", "light", "dark"\]\.includes\(pick\)[\s\S]{0,700}patchSettings\(supabase, userId, \{ set: \{ appearance: pick, appearance_at: at \} \}\);\n    assets\.setAppearance\(pick, at\);/, "saved in the person's settings");
  assert.match(server, /assets\.setAppearance\(data\?\.settings\?\.appearance, data\?\.settings\?\.appearance_at\);/, "and read back when the app starts");
  assert.match(server, /res\.send\(assets\.withAppearance\(require\("\.\/report-page"\)\.pageHtml\(report\)\)\);/, "Pages carry it");
  assert.match(read("webapp/report-page.js"), /:root\[data-theme-pick="dark"\] \{/, "and follow it");
});

test("light or dark is the sun, moon and the two in one at the top, as on closedhand.com, not a card in Settings", () => {
  const chat = read("webapp/views/index.html");
  const site = read("closedhand-com/views/home.html");
  const button = site.slice(site.indexOf('<button type="button" class="theme-toggle"'), site.indexOf("</button>", site.indexOf('class="theme-toggle"')) + 9);
  assert.equal(chat.split(button).length - 1, 1, "the site's own button, in the web chat's top bar: the dashboard's panel and My Account follow it");
  const page = read("webapp/views/dashboard.html");
  const pageBar = page.slice(page.indexOf('<div class="dash-slide-header page-bar">'), page.indexOf('<div class="container dashboard-container"'));
  assert.equal(pageBar.split(button).length - 1, 1, "and in the top bar of the dashboard's own page, where no web chat is behind it");
  assert.equal(page.split(button).length - 1, 1, "nowhere else in the dashboard");
  assert.doesNotMatch(chat.slice(chat.indexOf('<div class="dash-slide-header">'), chat.indexOf('<iframe id="dashIframe"')), /theme-toggle/, "none in the dashboard's own header");
  assert.match(chat, /<div class="header-right">\s*<button type="button" class="theme-toggle"/, "first at the top, as on the site");
  assert.match(chat, /<div class="dash-slide-actions">\s*<button class="dash-slide-close"/, "the dashboard's header holds only its close button");
  const dash = read("webapp/views/dashboard.html");
  assert.doesNotMatch(dash, /<h2>Appearance<\/h2>|id="appearance"|Match this device/);
  const theme = read("webapp/public/theme.js");
  assert.match(theme, /var was = pick\(\), next = nextPick\(\), before = current\(\);/, "it moves to the next pick (scripts/test-theme-travels.js taps through them)");
  assert.match(theme, /frame\.contentWindow\.closedhandTheme\.follow\(to\)/, "the dashboard follows at once");
  assert.match(theme, /fetch\('\/api\/settings\/appearance', \{ method: 'POST'/, "kept in settings, for every device");
  const css = read("webapp/public/interface.css");
  for (const rule of [":root:not([data-theme-pick=\"light\"]) .theme-toggle .sun { translate: 80% 0; opacity: 0; }", ":root:not([data-theme-pick=\"dark\"]) .theme-toggle .moon { translate: -80% 0; opacity: 0; }", ":root:is([data-theme-pick=\"light\"], [data-theme-pick=\"dark\"]) .theme-toggle .device svg { translate: 0 170%; rotate: -150deg; }", ".theme-toggle:active > span { scale: .85; }"])
    assert.ok(css.includes(rule) && read("closedhand-com/public/interface.css").includes(rule), "the same look as the site: " + rule);
});

test("Settings is the last tab", () => {
  const tabs = [...read("webapp/views/dashboard.html").matchAll(/<button class="tab[^"]*" data-tab="([a-z-]+)"/g)].map((m) => m[1]);
  assert.equal(tabs[tabs.length - 1], "settings");
  assert.deepEqual(tabs.slice(-3), ["pages", "memory", "settings"], "Usage is part of My Account, from the foot of Settings");
});

// Density, as closedhand.com's: every size in rem (px / 16), so one root size
// sets it. 1rem is 16px on phones and tablets; computers show everything at
// 90%, the density a laptop suits, never through CSS zoom or transforms.
test("every page the app serves sizes in rem, so computers get their density from one root size", () => {
  const files = [
    ...fs.readdirSync(path.join(root, "webapp/views")).filter((f) => f.endsWith(".html")).map((f) => "webapp/views/" + f),
    ...fs.readdirSync(path.join(root, "webapp/public")).filter((f) => f.endsWith(".css")).map((f) => "webapp/public/" + f),
    "webapp/projects.js", "webapp/report-page.js",
  ];
  const NUM = String.raw`-?(?:\d+\.?\d*|\.\d+)`;
  for (const file of files) {
    // Pixels stay for hairlines (2px or less), media and container query
    // conditions, url(), comments, and positions measured at runtime.
    const text = read(file)
      .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, "")
      .replace(/(^|[\s;{}(])\/\/[^\n]*/gm, "$1")
      .replace(/@(?:media|container|supports)[^{]*\{|url\([^)]*\)|matchMedia\(\s*(['"`])[\s\S]*?\1/g, "")
      .replace(new RegExp(String.raw`\(\s*(?:min|max)-(?:width|height|device-width)\s*:\s*` + NUM + String.raw`px\s*\)`, "g"), "");
    const sizes = (text.match(new RegExp(String.raw`(?<![\w.#$-])` + NUM + String.raw`px\b`, "g")) || []).filter((v) => Math.abs(parseFloat(v)) > 2);
    assert.deepEqual(sizes, [], `${file} sizes in rem (px / 16)`);
    // An icon's size follows the root size too; its strokes stay in its own units.
    assert.doesNotMatch(read(file), /<svg\b[^>]*\swidth=\\?["']\d+(?:\.\d+)?\\?["']/, `${file} sizes its icons in rem`);
  }
  const rootSize = /html \{ font-size: 100%; \}\n@media screen and \(hover: hover\) and \(pointer: fine\) \{ html \{ font-size: 90%; \} \}/;
  assert.match(read("webapp/public/interface.css"), rootSize, "the one root size, which every view loads");
  for (const view of fs.readdirSync(path.join(root, "webapp/views")).filter((f) => f.endsWith(".html"))) {
    assert.match(read("webapp/views/" + view), /href="\/interface\.css"/, `${view} loads the root size`);
  }
  assert.match(read("webapp/projects.js"), rootSize, "a project's page");
  assert.match(read("webapp/report-page.js"), rootSize, "a page Closedhand made, at full size when printed");
  assert.doesNotMatch(files.map(read).join("\n"), /(?:^|[\s}])(?:html|body|:root)\s*\{[^}]*\b(?:zoom|transform)\s*:/, "never zoom or a transform on the page for density");
});

test("errors and destructive actions are red, a colour of their own, never the accent or yellow", () => {
  for (const f of ["webapp/public/interface.css", "closedhand-com/public/interface.css"]) {
    const css = read(f);
    assert.equal((css.match(/--danger: #[0-9A-F]{6}; --danger-rgb: \d+,\d+,\d+;/g) || []).length, 2, f + ": the red in both themes");
  }
  const RULE = /[.#][a-zA-Z0-9_-]*(error|err|danger|destructive|delete|failed|fail|invalid|remove|goal-alert)[a-zA-Z0-9_ .:#>-]*\{[^}]*\}/g;
  for (const f of ["webapp/public/interface.css", "webapp/public/goals.css", "webapp/public/keep.css", "webapp/public/model-settings.css", "webapp/views/login.html", "webapp/views/setup-code.html", "webapp/views/index.html", "webapp/views/dashboard.html", "webapp/views/setup.html", "closedhand-com/public/site.css"]) {
    for (const [rule] of read(f).matchAll(RULE)) {
      assert.doesNotMatch(rule, /color:[^;}]*(var\(--(accent|accent-strong|accent-soft|warn)\)|--(accent|accent-strong|accent-soft)-rgb)/, f + ": " + rule.slice(0, 80));
    }
  }
});

// Every page closedhand.com and the app serve is set in Closedhand's own copy
// of its typefaces (scripts/fetch-fonts.js), so opening one tells no font
// company who is looking and never waits on one.
test("the typefaces come from Closedhand itself, never from Google", () => {
  const served = ["closedhand-com/views", "webapp/views"].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".html")).map((f) => `${d}/${f}`))
    .concat(["lib/report-page.js", "webapp/report-page.js", "lib/paying-for-piece.js", "webapp/projects.js", "webapp/server.js"]);
  for (const f of served) assert.doesNotMatch(read(f), /fonts\.(googleapis|gstatic)\.com/, f);
  const css = read("webapp/public/fonts.css");
  assert.equal(read("closedhand-com/public/fonts.css"), css);
  const faces = [...css.matchAll(/url\(\/fonts\/([a-z0-9-]+\.woff2)\?v=([0-9a-f]{12})\)/g)];
  assert.ok(faces.length >= 6);
  for (const [, file, v] of faces) for (const dir of ["closedhand-com/public/fonts", "webapp/public/fonts"]) {
    const bytes = fs.readFileSync(path.join(root, dir, file));
    assert.equal(require("node:crypto").createHash("sha256").update(bytes).digest("hex").slice(0, 12), v, `${dir}/${file} carries its own stamp`);
  }
  for (const family of ["DM Sans", "Fraunces", "IBM Plex Mono"]) {
    assert.ok(css.includes(`font-family: '${family}'`), family);
    assert.ok(fs.existsSync(path.join(root, "closedhand-com/public/fonts", `LICENSE-${family.toLowerCase().replace(/ /g, "-")}.txt`)), family + "'s licence");
  }
  // A page's interactive piece runs with an origin of its own; the fonts say it may use them.
  assert.match(read("webapp/assets.js"), /if \(urlPath\.startsWith\("\/fonts\/"\)\) res\.set\("Access-Control-Allow-Origin", "\*"\);/);
  assert.match(read("webapp/server.js"), /style-src 'self' 'unsafe-inline'; font-src 'self';/);
});


// The dashboard, the web chat and closedhand.com's home page loaded d3,
// three.js, its model loader and canvas-confetti from three other companies'
// servers, unchecked: each visit told them who was looking, and a changed file
// there would have run inside the signed-in dashboard. They are Closedhand's
// own copies now, as the typefaces are.
test("no page loads a script from another company's server", () => {
  const crypto = require("node:crypto");
  // Two hosted-era pages that open inside LINE and Telegram load those apps' own kits.
  const insideChatApps = new Set(["webapp/views/line-app.html", "webapp/views/telegram-app.html"]);
  const pages = ["closedhand-com/views", "webapp/views"].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".html")).map((f) => `${d}/${f}`)).filter((f) => !insideChatApps.has(f));
  const scripts = ["closedhand-com/public", "webapp/public"].flatMap((d) => fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".js")).map((f) => `${d}/${f}`));
  for (const f of pages.concat(scripts)) {
    const src = read(f);
    assert.doesNotMatch(src, /<script[^>]+src=["'](?:https?:)?\/\//, f + ": a script tag from another server");
    assert.doesNotMatch(src, /\.src\s*=\s*["'](?:https?:)?\/\/[^"']+\.js/, f + ": a script loaded from another server");
    assert.doesNotMatch(src, /\b(cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|d3js\.org)\b/, f);
  }
  const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(path.join(root, f))).digest("hex");
  // The pinned copies, by what they hold: three.js r128 and its GLTFLoader,
  // canvas-confetti 1.9.3. d3 went with the Memory graph.
  const pinned = {
    "webapp/public/vendor/three.min.js": "9274bbcec8d96168",
    "webapp/public/vendor/GLTFLoader.js": null,
    "webapp/public/vendor/confetti.browser.js": null,
  };
  for (const [f, start] of Object.entries(pinned)) { assert.ok(fs.statSync(path.join(root, f)).size > 10000, f); if (start) assert.ok(sha(f).startsWith(start), f); }
  for (const f of ["three.min.js", "GLTFLoader.js", "LICENSE-three.txt"]) assert.equal(sha(`closedhand-com/public/vendor/${f}`), sha(`webapp/public/vendor/${f}`), `${f} is the same on the site and in the app`);
  for (const f of ["LICENSE-three.txt", "LICENSE-canvas-confetti.txt"]) assert.ok(fs.existsSync(path.join(root, "webapp/public/vendor", f)), f);
  assert.match(read("webapp/views/index.html"), /<script src="\/vendor\/three\.min\.js">/);
  assert.doesNotMatch(read("webapp/views/dashboard.html"), /d3\.min\.js|d3\./, "no graph, so no d3");
  assert.ok(!fs.existsSync(path.join(root, "webapp/public/vendor/d3.min.js")));
  assert.match(read("closedhand-com/views/home.html"), /<script src="\/vendor\/three\.min\.js">/);
});

// A see-through text colour, the same rgba(var(--fg-rgb), a) in both themes,
// read a third fainter on cream than on near-black: the light chat box's
// buttons looked washed out beside the dark ones. Each now keeps more of
// itself in light mode, a + a(1-a) * --ink-lift, so it has the contrast it has
// in dark mode, and dark mode is just a.
test("a see-through text colour has the same contrast in light mode as in dark", () => {
  const fs = require("node:fs"), path = require("node:path");
  const root = path.join(__dirname, "..");
  const css = fs.readFileSync(path.join(root, "webapp/public/interface.css"), "utf8");
  const dark = css.slice(css.indexOf(":root {"), css.indexOf(':root[data-theme="light"]'));
  const light = css.slice(css.indexOf(':root[data-theme="light"]'));
  const lift = Number(light.match(/--ink-lift: ([\d.]+);/)[1]);
  assert.match(dark, /--ink-lift: 0;/, "dark mode is unchanged");
  const rgb = (block, name) => block.match(new RegExp(name + ": #[0-9A-F]{6}; " + name + "-rgb: (\\d+),(\\d+),(\\d+);"))
    .slice(1).map(Number);
  const lum = (c) => c.map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); })
    .reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0);
  const ratio = (x, y) => { const a = lum(x), b = lum(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
  const over = (fg, bg, a) => fg.map((v, i) => v * a + bg[i] * (1 - a));
  const D = { fg: rgb(dark, "--fg"), bg: rgb(dark, "--bg") }, L = { fg: rgb(light, "--fg"), bg: rgb(light, "--bg") };

  const files = [];
  for (const dir of ["webapp/views", "webapp/public"])
    for (const f of fs.readdirSync(path.join(root, dir))) if (/\.(html|css|js)$/.test(f)) files.push(path.join(dir, f));
  const seen = new Set();
  for (const f of files) {
    const src = fs.readFileSync(path.join(root, f), "utf8");
    assert.doesNotMatch(src, /(^|[^-a-z])color:\s*rgba\(var\(--[a-z-]+-rgb\),\s*0?\.\d+\)/m, f + ": a see-through text colour that fades in light mode");
    for (const [, a, k] of src.matchAll(/color:\s*rgba\(var\(--[a-z-]+-rgb\), calc\((0?\.\d+) \+ ([\d.]+) \* var\(--ink-lift, 0\)\)\)/g)) {
      assert.equal(Number(k), Number((a * (1 - a)).toFixed(4)), f + ": " + a + " lifts by a(1-a)");
      seen.add(Number(a));
    }
  }
  assert.ok(seen.size > 10, "the lifted colours were found");
  for (const a of seen) {
    if (a < 0.3) continue; // a hint of a colour, not something to read
    const d = ratio(over(D.fg, D.bg, a), D.bg), l = ratio(over(L.fg, L.bg, a + a * (1 - a) * lift), L.bg);
    assert.ok(l / d > 0.95 && l / d < 1.05, a + ": light " + l.toFixed(2) + " against dark " + d.toFixed(2));
  }
  // The linked chat apps' logos, at 60% on dark, in their own colours on cream.
  assert.match(fs.readFileSync(path.join(root, "webapp/views/index.html"), "utf8"), /html\[data-theme="light"\] \.send-via img, html\[data-theme="light"\] \.send-via a:hover img \{ opacity: 1; \}/);
});
