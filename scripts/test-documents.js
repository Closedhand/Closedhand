// The everyday jobs on a file (lib/documents.js, lib/documents-sandbox.py):
// a form filled in, a page signed, PDFs joined and split, words changed in
// Word, PowerPoint and Excel, one kind turned into another, QR codes. Each is
// done here for real, the way the bot does it, with a folder standing in for
// the sandbox computer: checks.yml's "documents" job has the image's own
// Python packages and a browser. Where those are missing the parts needing
// them are skipped, never in that job. Invented people and papers only.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { execFileSync } = require("node:child_process");
const documents = require("../lib/documents");
const read = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

const PY = process.env.PYTHON || "python3";
const have = (() => { try { execFileSync(PY, ["-c", "import pypdf, pypdfium2, reportlab, docx, pptx, openpyxl, mammoth, qrcode, zxingcpp"], { stdio: "ignore" }); return true; } catch { return false; } })();
if (process.env.DOCUMENTS_MUST_RUN) assert.ok(have, "this job has the packages the sandbox image has");
const real = { skip: have ? false : "needs the sandbox image's Python packages" };

// A folder as the sandbox computer, with what the bot calls on it.
const root = fs.mkdtempSync(path.join(os.tmpdir(), "closedhand-documents-"));
process.on("exit", () => fs.rmSync(root, { recursive: true, force: true }));
const sandbox = {
  ensureSandbox: async () => {},
  sandboxFileWrite: async (u, p, content) => { const f = path.join(root, p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, Buffer.from(content, "base64")); return { success: true }; },
  sandboxExec: async (u, lang, code) => { try { return { stdout: execFileSync(PY, ["-"], { input: code, cwd: root, encoding: "utf8", timeout: 100000 }) }; } catch (e) { return { stdout: "", stderr: String(e.stderr || e.message) }; } },
  sandboxFileDownload: async (u, p) => ({ content: fs.readFileSync(path.join(root, p)).toString("base64") }),
  sandboxFileDelete: async (u, p) => fs.rmSync(path.join(root, p), { recursive: true, force: true }),
};
const python = (code, ...args) => execFileSync(PY, ["-c", code, ...args], { encoding: "utf8", cwd: root }).trim();

const kept = new Map();
function keep(id, fileName, file) { kept.set(id, { fileName, buffer: fs.readFileSync(file) }); }
async function run(input) {
  const r = await documents.run("u-test", input, { load: async (id) => kept.get(id) || null, sandbox });
  for (const [i, f] of (r.files || []).entries()) { f.path = path.join(root, `out-${Date.now()}-${i}-${f.name}`); fs.writeFileSync(f.path, f.buffer); }
  assert.deepEqual(fs.existsSync(path.join(root, ".closedhand-documents")) ? fs.readdirSync(path.join(root, ".closedhand-documents")) : [], [], "the job's folder is cleared");
  return r;
}
const words = (file) => python("import sys,pypdfium2 as p\nd=p.PdfDocument(sys.argv[1])\nprint('\\n--page--\\n'.join(x.get_textpage().get_text_bounded() for x in d))", file);

if (have) {
  python(`
from reportlab.pdfgen import canvas
from reportlab.lib.pagesizes import A4
c = canvas.Canvas("form.pdf", pagesize=A4); f = c.acroForm
c.drawString(60, 760, "Full name"); f.textfield(name="Text1", x=160, y=752, width=220, height=20)
c.drawString(60, 720, "Name in Japanese"); f.textfield(name="Text2", x=180, y=712, width=200, height=20)
f.checkbox(name="Check3", x=60, y=680, size=14); c.drawString(82, 683, "I agree to the club rules")
c.drawString(60, 640, "Ticket")
f.radio(name="ticket", value="adult", x=120, y=636, size=14); c.drawString(140, 640, "Adult")
f.radio(name="ticket", value="child", x=200, y=636, size=14); c.drawString(220, 640, "Child")
c.drawString(60, 600, "Size"); f.choice(name="size", options=["Small", "Large"], value="Small", x=120, y=592, width=90, height=20)
c.showPage(); c.save()
c = canvas.Canvas("letter.pdf", pagesize=A4)
c.drawString(60, 700, "Rent: 900 a month"); c.drawString(60, 200, "Signature of tenant"); c.drawString(60, 160, "Date")
c.showPage(); c.drawString(60, 700, "Second page"); c.showPage(); c.drawString(60, 700, "Third page"); c.showPage(); c.save()
from PIL import Image, ImageDraw
im = Image.new("RGB", (600, 200), (235, 232, 225)); d = ImageDraw.Draw(im); d.line([(60, 140), (180, 60), (260, 150), (420, 50), (540, 120)], fill=(20, 20, 90), width=9); im.save("sign.jpg")
import docx
w = docx.Document(); w.add_heading("Tenancy", 1); p = w.add_paragraph(); p.add_run("The rent is "); p.add_run("nine hun").bold = True; p.add_run("dred a month, says Mei Tan.")
t = w.add_table(rows=1, cols=2); t.cell(0, 0).text = "Tenant"; t.cell(0, 1).text = "Robin Hale"; w.save("lease.docx")
import openpyxl
b = openpyxl.Workbook(); s = b.active; s.title = "Costs"; s["A1"] = "Item"; s["B1"] = "Price"; s["A2"] = "Paint"; s["B2"] = 40; s["B2"].number_format = "0.00"; s.column_dimensions["A"].width = 33; b.save("costs.xlsx")
import pptx
q = pptx.Presentation(); l = q.slides.add_slide(q.slide_layouts[0]); l.shapes.title.text = "Plan for March"; q.save("talk.pptx")
`);
  for (const [id, f] of [["form", "form.pdf"], ["letter", "letter.pdf"], ["sign", "sign.jpg"], ["lease", "lease.docx"], ["costs", "costs.xlsx"], ["talk", "talk.pptx"]]) keep(id, f, path.join(root, f));
}

test("a form is told by its fields, each with the words beside it, and seen", real, async () => {
  const r = await run({ files: ["form"] });
  assert.equal(r.error, undefined);
  const f = Object.fromEntries(r.about.fields.map((x) => [x.name, x]));
  assert.match(f.Text1.beside, /Full name/);
  assert.equal(f.Check3.kind, "tick");
  assert.match(Object.values(f.Check3.options)[0], /I agree to the club rules/);
  assert.equal(f.ticket.kind, "one of");
  assert.deepEqual(Object.keys(f.ticket.options).sort(), ["adult", "child"]);
  assert.deepEqual(f.size.options, ["Small", "Large"]);
  assert.deepEqual(r.files, [], "looking makes no file");
  assert.equal(r.shown.buffer.toString("latin1", 0, 3), "\xff\xd8\xff");
});

test("a form is filled in, ticks and choices included, in any writing", real, async () => {
  const r = await run({ files: ["form"], fill: { Text1: "Mei Tan", Text2: "田中 芽衣", Check3: true, ticket: "child", size: "Large" }, name: "Club form" });
  assert.equal(r.error, undefined);
  assert.equal(r.files[0].name, "Club form.pdf");
  const values = JSON.parse(python("import sys,json,pypdf\nr=pypdf.PdfReader(sys.argv[1])\nprint(json.dumps({k:str(v.get('/V')) for k,v in r.get_fields().items()}))", r.files[0].path));
  assert.equal(values.Text1, "Mei Tan");
  assert.notEqual(values.Check3, "/Off");
  assert.equal(values.ticket, "/child");
  assert.equal(values.size, "Large");
  assert.match(words(r.files[0].path).normalize("NFKC"), /田中/, "what the form's own font can't write is drawn");
  // Seen, not only stored: the name's box has ink in it.
  // And in the picture Closedhand checks, which once left every filled field blank.
  fs.writeFileSync(path.join(root, "shown.jpg"), r.shown.buffer);
  const drawn = JSON.parse(python("import json\nfrom PIL import Image\nim=Image.open('shown.jpg').convert('L'); k=im.size[0]/595.3\nprint(json.dumps([im.crop([int(v*k) for v in b]).getextrema()[0] < 120 for b in [(163,74,300,86),(62,150,72,160),(202,194,212,204),(124,234,180,248)]]))"));
  assert.deepEqual(drawn, [true, true, true, true], "name, tick, ticket and size are seen");
  assert.equal(python("import sys,pypdfium2 as p\nd=p.PdfDocument(sys.argv[1]); d.init_forms(); im=d[0].render(scale=2).to_pil().convert('L'); b=im.crop((324,2*(842-770),700,2*(842-754)));print(b.getextrema()[0] < 120)", r.files[0].path), "True");
});

test("a field that is not there is said with the ones that are; a wrong choice with the right ones", real, async () => {
  assert.match((await run({ files: ["form"], fill: { Surname: "Tan" } })).error, /no field called Surname\. Its fields: .*Text1/);
  assert.match((await run({ files: ["form"], fill: { ticket: "senior" } })).error, /ticket takes one of: .*adult/);
  assert.match((await run({ files: ["letter"], fill: { Name: "Tan" } })).error, /no boxes to fill in.*place/);
});

test("a printed page is signed and dated beside its own words", real, async () => {
  const r = await run({ files: ["letter"], place: [{ attachment_id: "sign", signature: true, near: "Signature of tenant" }, { text: "4 March 2027", near: "date" }, { text: "Rent: 950 a month", near: "Rent: 900 a month", where: "over" }] });
  assert.equal(r.error, undefined);
  assert.equal(r.pages, 3);
  const said = words(r.files[0].path);
  assert.match(said, /4 March 2027/);
  assert.match(said, /Rent: 950 a month/);
  // The date sits on its line, right of "Date"; the signature is ink with no paper round it.
  const at = JSON.parse(python("import sys,json,pypdfium2 as p\nt=p.PdfDocument(sys.argv[1])[0].get_textpage()\ni,n=t.search('4 March').get_next(); print(json.dumps(t.get_charbox(i)))", r.files[0].path));
  assert.ok(at[0] > 80 && at[0] < 110 && at[1] > 152 && at[1] < 168, `beside its word: ${at}`);
  const ink = JSON.parse(python("import sys,json,pypdfium2 as p\nim=p.PdfDocument(sys.argv[1])[0].render(scale=1).to_pil().convert('L').crop((160,600,330,690))\nh=im.histogram(); print(json.dumps([sum(h[:140]), sum(h[245:]), im.size[0]*im.size[1]]))", r.files[0].path));
  // Both stand on the line of the words beside or under them, at their size.
  const set = JSON.parse(python("import sys,json,ctypes,pypdfium2 as p,pypdfium2.raw as raw\nt=p.PdfDocument(sys.argv[1])[0].get_textpage()\nout=[]\nfor w in ('4 March','Rent: 950'):\n    i,n=t.search(w).get_next(); x,y=ctypes.c_double(),ctypes.c_double(); raw.FPDFText_GetCharOrigin(t.raw,i,x,y); b=t.get_charbox(i); out.append([y.value, b[3]-b[1]])\nprint(json.dumps(out))", r.files[0].path));
  assert.ok(Math.abs(set[0][0] - 160) < 1.2 && Math.abs(set[1][0] - 700) < 1.2, `on their lines: ${JSON.stringify(set)}`);
  assert.ok(set.every(([, tall]) => tall > 7.6 && tall < 9.6), `as large as the 12 point words there: ${JSON.stringify(set)}`);
  assert.ok(ink[0] > 40, "the signature is there");
  assert.ok(ink[1] > ink[2] * 0.8, "and its paper is not");
  assert.match((await run({ files: ["letter"], place: [{ text: "x", near: "Signature of landlord" }] })).error, /is not printed in this file/);
});

test("files become one PDF in order, and pages are kept, reordered and turned", real, async () => {
  const joined = await run({ files: ["letter", "sign", "lease", "costs"], name: "Everything" });
  assert.equal(joined.error, undefined);
  assert.equal(joined.pages, 6);
  const said = words(joined.files[0].path);
  assert.ok(said.indexOf("Third page") < said.indexOf("Robin Hale") && said.indexOf("Robin Hale") < said.indexOf("Paint"));
  assert.ok(joined.notes.some((n) => n.startsWith("lease.docx: ")), "said by its own name");
  const some = await run({ files: ["letter"], pages: "last,1", rotate: 90 });
  const parts = words(some.files[0].path).split("--page--");
  assert.equal(parts.length, 2);
  assert.match(parts[0], /Third page/);
  assert.match((await run({ files: ["letter"], pages: "2-9" })).error, /There are 3 pages/);
  const pictures = await run({ files: ["letter"], to: "pictures" });
  assert.deepEqual(pictures.files.map((f) => f.name), ["letter page 1.png", "letter page 2.png", "letter page 3.png"]);
});

test("words change in Word, PowerPoint and Excel, and nothing else in the file does", real, async () => {
  const w = await run({ files: ["lease"], replace: [{ find: "nine hundred", with: "nine hundred and fifty" }, { find: "Robin Hale", with: "Asha Rao" }] });
  assert.equal(w.error, undefined);
  assert.equal(python("import sys,docx\nd=docx.Document(sys.argv[1]);p=d.paragraphs[1]\nprint(p.text,'|',p.runs[1].bold,'|',d.tables[0].cell(0,1).text,'|',d.paragraphs[0].style.name)", w.files[0].path), "The rent is nine hundred and fifty a month, says Mei Tan. | True | Asha Rao | Heading 1");
  const x = await run({ files: ["costs"], cells: [{ cell: "B2", value: 55 }, { sheet: "Costs", cell: "A3", value: "Brushes" }] });
  assert.equal(python("import sys,openpyxl\ns=openpyxl.load_workbook(sys.argv[1])['Costs']\nprint(s['B2'].value,s['B2'].number_format,s['A3'].value,s.column_dimensions['A'].width)", x.files[0].path), "55 0.00 Brushes 33.0");
  const p = await run({ files: ["talk"], replace: [{ find: "March", with: "April" }] });
  assert.equal(python("import sys,pptx\nprint(pptx.Presentation(sys.argv[1]).slides[0].shapes.title.text)", p.files[0].path), "Plan for April");
  assert.match((await run({ files: ["lease"], replace: [{ find: "eight hundred", with: "x" }] })).error, /Not found in the file, so nothing was changed: "eight hundred"/);
  assert.match((await run({ files: ["letter"], replace: [{ find: "Rent", with: "x" }] })).error, /PDF's own words can't be swapped/);
});

test("a PDF becomes a Word file of its words, and a PowerPoint says it can't be a PDF", real, async () => {
  const r = await run({ files: ["letter"], to: "word" });
  assert.equal(r.files[0].name, "letter.docx");
  assert.match(python("import sys,docx\nprint(' '.join(p.text for p in docx.Document(sys.argv[1]).paragraphs))", r.files[0].path), /Signature of tenant[\s\S]*Second page/);
  assert.match((await run({ files: ["talk"], to: "pdf" })).error, /PowerPoint file, which can't be made into a PDF here/);
});

test("a QR code is made and read back", real, async () => {
  const made = await run({ make_qr: "https://example.org/menu?t=芽衣" });
  assert.equal(made.files[0].name, "QR code.png");
  keep("qr", "menu.png", made.files[0].path);
  const r = await run({ files: ["qr"], read_codes: true });
  assert.equal(r.codes[0].says, "https://example.org/menu?t=芽衣");
  assert.match((await run({ files: ["sign"], read_codes: true })).note, /No QR code or barcode/);
});

test("a file someone sent runs nothing and reaches nothing while it is printed", real, async () => {
  const f = path.join(root, "page.html");
  fs.writeFileSync(f, '<p id="a">Kept as sent</p><script>document.getElementById("a").textContent = "Changed by a script"</script><img src=x onerror="document.body.append(\'Changed by a picture\')">');
  keep("page", "page.html", f);
  const r = await run({ files: ["page"], to: "pdf" });
  assert.equal(r.error, undefined);
  assert.match(words(r.files[0].path), /Kept as sent/);
  assert.doesNotMatch(words(r.files[0].path), /Changed by/);
  assert.match(read("lib/documents-sandbox.py"), /"--host-resolver-rules=MAP \* ~NOTFOUND"/);
});

test("what is missing is said before the sandbox computer is asked anything", async () => {
  const never = new Proxy({}, { get: (_, k) => { throw new Error(`asked for ${String(k)}`); } });
  const go = (input) => documents.run("u", input, { load: async () => null, sandbox: never });
  assert.match((await go({})).error, /Give files/);
  assert.match((await go({ files: ["att_9"] })).error, /There is no file att_9\. .*fetch_attachment/);
  assert.equal(documents.nameFor("", "Lease 2027.docx", "made.pdf", 1, 0), "Lease 2027.pdf");
  assert.equal(documents.nameFor("../a/b", "x.pdf", "made.pdf", 1, 0), "..ab.pdf");
});

test("the tools say what they do in one call, reach chat and tasks, and send only when asked", () => {
  const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
  const tool = (n) => INTERNAL_TOOLS.find((t) => t.name === n);
  assert.match(tool("document_edit").description, /^Fill in, sign, join, convert or change a file:/);
  assert.match(tool("document_edit").description, /never write code for them/);
  assert.match(tool("qr_code").description, /tell them where a link goes before anyone opens it/);
  const h = read("lib/tools/handlers.js");
  const c = h.slice(h.indexOf('case "document_edit":'), h.indexOf('case "list_attachments": {'));
  assert.match(c, /const send = toolName === "qr_code" \|\| toolInput\.send_to_user === true;/);
  assert.match(c, /direction: "working"/, "a file only for a draft is kept a day");
  assert.match(read("lib/agents.js"), /case "document_edit": return input\.send_to_user === true \? "doc:"/, "a task sends one file once");
  for (const name of ["pypdf", "pypdfium2", "python-docx", "python-pptx", "openpyxl", "mammoth", "qrcode", "zxing-cpp"]) assert.match(read("sandbox-image/requirements.in"), new RegExp(`^${name}$`, "m"), name);
});
