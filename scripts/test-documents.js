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
const { execFile, execFileSync } = require("node:child_process");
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
  sandboxExec: (u, lang, code) => new Promise((done) => { const p = execFile(PY, ["-"], { cwd: root, encoding: "utf8", timeout: 110000, maxBuffer: 1e8 }, (e, stdout, stderr) => done({ stdout, stderr: e ? String(stderr || e.message) : "" })); p.stdin.end(code); }),
  sandboxFileDownload: async (u, p) => ({ content: fs.readFileSync(path.join(root, p)).toString("base64") }),
  sandboxFileDelete: async (u, p) => fs.rmSync(path.join(root, p), { recursive: true, force: true }),
};
const python = (code, ...args) => execFileSync(PY, ["-c", code, ...args], { encoding: "utf8", cwd: root }).trim();

const kept = new Map();
function keep(id, fileName, file) { kept.set(id, { fileName, buffer: fs.readFileSync(file) }); }
let going = 0, made = 0;
async function run(input) {
  going++;
  const r = await documents.run("u-test", input, { load: async (id) => kept.get(id) || null, sandbox }).finally(() => { going--; });
  for (const [i, f] of (r.files || []).entries()) { f.path = path.join(root, `out-${++made}-${i}-${f.name}`); fs.writeFileSync(f.path, f.buffer); }
  if (!going) assert.deepEqual(fs.existsSync(path.join(root, ".closedhand-documents")) ? fs.readdirSync(path.join(root, ".closedhand-documents")) : [], [], "the job's folder is cleared");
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
w = docx.Document(); w.add_heading("Tenancy", 1); p = w.add_paragraph(); p.add_run("The rent is "); p.add_run("nine hun").bold = True; p.add_run("dred a month, says Mei Tan."); p.runs[0].font.name = "Invented Sans"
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
  assert.ok(joined.notes.some((n) => /^lease\.docx: The font Invented Sans is not on this computer/.test(n)), "a font it hasn't is said, by the file's own name");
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

// The converter (lib/documents-convert.py), with the real LibreOffice.
const office = (() => { try { execFileSync("soffice", ["--version"], { stdio: "ignore" }); return true; } catch { return false; } })();
if (process.env.DOCUMENTS_MUST_RUN) assert.ok(office, "this job has the LibreOffice the sandbox image has");
const converts = { skip: have && office ? false : "needs LibreOffice and the sandbox image's Python packages" };
// How much of a page is anything but its background: words hidden behind a shape are still words, but not ink.
const INK = "import sys,pypdfium2 as p\nh=p.PdfDocument(sys.argv[1])[0].render(scale=1).to_pil().convert('L').histogram();g=h.index(max(h))\nprint(sum(n for v,n in enumerate(h) if abs(v-g)>40)/sum(h))";

test("office files become PDFs as they look, charts and headers included, and turn into one another", converts, async () => {
  python(`
import docx, openpyxl, pptx
from openpyxl.chart import BarChart, Reference
w = docx.Document(); w.sections[0].header.paragraphs[0].text = "Hollis Lettings"; w.add_heading("Lodger agreement", 0); w.add_paragraph("Signed by Mara Hollis. 連絡先"); t = w.add_table(rows=1, cols=2); t.style = "Light Grid Accent 1"; t.cell(0, 0).text = "Rent"; t.cell(0, 1).text = "550"; w.save("agreement.docx")
b = openpyxl.Workbook(); a = b.active; a.title = "Budget"; a.append(["Month", "Rent"] + ["Column"] * 14)
for i, m in enumerate(("Jan", "Feb"), 2): a.append([m, 550 + i] + [i] * 13 + [f"=B{i}*2"])
c = BarChart(); c.add_data(Reference(a, min_col=2, min_row=1, max_row=3), titles_from_data=True); a.add_chart(c, "B8"); b.create_sheet("Notes")["A1"] = "Ask Sam"; b.save("budget.xlsx")
from pptx.dml.color import RGBColor
q = pptx.Presentation(); l = q.slides.add_slide(q.slide_layouts[0]); l.background.fill.solid(); l.background.fill.fore_color.rgb = RGBColor(20, 40, 90); r = l.shapes.title.text_frame.paragraphs[0].add_run(); r.text = "White on blue"; r.font.color.rgb = RGBColor(255, 255, 255); q.save("dark.pptx")
`);
  for (const f of ["agreement.docx", "budget.xlsx", "dark.pptx"]) keep(f, f, path.join(root, f));
  const [pdf, sheet, word] = await Promise.all([run2("agreement.docx", "pdf"), run2("budget.xlsx", "pdf"), run2("dark.pptx", "docx")]);
  assert.match(words(pdf.files[0].path), /Hollis Lettings[\s\S]*Lodger agreement[\s\S]*連絡先/, "the header too");
  assert.equal(sheet.pages, 2, "a wide sheet is fitted to its page, not cut over several");
  assert.match(words(sheet.files[0].path), /1104/, "a sum nobody has worked out yet is worked out");
  assert.ok(Number(python(INK, sheet.files[0].path)) > 0.03, "the chart is there");
  assert.equal(word.files[0].name, "dark.docx");
  assert.ok(word.notes.some((n) => /boxes placed as they were/.test(n)));
  assert.ok(!word.notes.some((n) => /looks emptier|did not come through/.test(n)), String(word.notes));
  keep("dark.docx", "dark.docx", word.files[0].path);
  assert.ok(Number(python(INK, (await run2("dark.docx", "pdf")).files[0].path)) > 0.005, "white words on a blue slide are in front of the blue");

  const [doc, csv, back] = await Promise.all([run2("agreement.docx", "doc"), run2("budget.xlsx", "csv"), run2("agreement.docx", "md")]);
  keep("old.doc", "Old agreement.doc", doc.files[0].path);
  const changed = await run({ files: ["old.doc"], replace: [{ find: "Mara Hollis", with: "Asha Rao" }] });
  assert.equal(changed.files[0].name, "Old agreement.doc", "an old file is changed and stays the kind it was");
  keep("new.doc", "new.doc", changed.files[0].path);
  assert.match(words((await run2("new.doc", "pdf")).files[0].path), /Signed by Asha Rao/);
  assert.deepEqual(csv.files.map((f) => f.name), ["budget Budget.csv", "budget Notes.csv"], "one a sheet");
  assert.match(back.files[0].buffer.toString(), /Lodger agreement[\s\S]*連絡先[\s\S]*\| \*\*Rent\*\* \| \*\*550\*\* \|/);
});
const run2 = (id, to) => run({ files: [id], to }).then((r) => { assert.equal(r.error, undefined, `${id} to ${to}`); return r; });

test("an Apple file is drawn by the Mac: the PDF is that drawing, and an editable one is held against it", converts, async () => {
  python(`
from reportlab.pdfgen import canvas
for name, said in (("one", "Budget for the harbour club, kept by Mara Hollis and Asha Rao"), ("two", "Guest list with every name and address on it")):
    c = canvas.Canvas(name + ".pdf"); c.drawString(50, 780, said); c.showPage(); c.save()
`);
  // Not a file LibreOffice can open: what comes back can only be from the drawing.
  fs.writeFileSync(path.join(root, "club.pages"), "PK not really"); keep("club", "Club plan.pages", path.join(root, "club.pages"));
  const pages = ["one", "two"].map((n) => fs.readFileSync(path.join(root, `${n}.pdf`))), asked = [];
  const go = (to, draws) => documents.run("u-test", { files: ["club"], to }, { load: async (id) => kept.get(id), sandbox, draws });
  const draws = async (buffer, ext) => { asked.push(ext); return pages; };
  const pdf = await go("pdf", draws);
  assert.deepEqual(asked, ["pages"]);
  assert.equal(pdf.pages, 2);
  assert.equal(pdf.files[0].name, "Club plan.pdf");
  const file = path.join(root, "club-drawn.pdf"); fs.writeFileSync(file, pdf.files[0].buffer);
  assert.match(words(file), /harbour club[\s\S]*Guest list/, "in the order the Mac shows them");
  const word = await go("docx", draws);
  assert.equal(word.error, undefined);
  assert.equal(word.files[0].name, "Club plan.docx");
  assert.ok(word.notes.some((n) => /real ones, worked out from how its pages look/.test(n)), String(word.notes));
  assert.match(String((await go("pdf", async () => [])).notes), /Only a Mac draws Apple's own files exactly/, "with no drawing, that is said");
});

// A club's rules, as a PDF: headings, a list, a table, a head and foot on each page, two pages of it.
const rules = async () => {
  if (kept.has("rules.pdf")) return;
  python(`
import docx
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
w = docx.Document(); s = w.sections[0]; s.header.paragraphs[0].text = "Harrow Quay Boat Club"
p = s.footer.paragraphs[0]; p.add_run("Page ")
for t, x in (("begin", 0), (None, "PAGE"), ("end", 0)):
    e = OxmlElement("w:fldChar" if t else "w:instrText"); p.add_run()._r.append(e)
    if t: e.set(qn("w:fldCharType"), t)
    else: e.text = x
w.add_heading("Mooring rules", 1)
long = "Every member who keeps a boat on the pontoon pays the yearly fee before the first of March, and tells the secretary when the boat is sold, moved or taken out of the water for repair. "
w.add_paragraph(long * 2)
for x in ("Lines are doubled in winter", "Nobody sleeps aboard without telling the harbour office first, so that they can be found if the wind gets up in the night"): w.add_paragraph(x, style="List Number")
t = w.add_table(rows=1, cols=3); t.style = "Table Grid"
for row in (("Berth", "Length", "Fee"), ("Pontoon one", "6 m", "1200.00"), ("Pontoon two", "7 m", "1350.00"), ("Pontoon three", "11 m", "980.50")):
    c = t.rows[0].cells if row[0] == "Berth" else t.add_row().cells
    for a, b in zip(c, row): a.text = b
w.add_page_break(); w.add_heading("Disputes", 1); w.add_paragraph(long * 3); w.save("rules.docx")
`);
  keep("rules.docx", "rules.docx", path.join(root, "rules.docx"));
  keep("rules.pdf", "Rules.pdf", (await run2("rules.docx", "pdf")).files[0].path);
};
const inWord = (file) => JSON.parse(python(`
import sys, json, zipfile, docx
d = docx.Document(sys.argv[1]); x = zipfile.ZipFile(sys.argv[1]).read("word/document.xml").decode()
print(json.dumps({"paragraphs": [[p.style.name, p.text, "w:numPr" in p._p.xml] for p in d.paragraphs if p.text.strip()], "tables": [[[c.text for c in r.cells] for r in t.rows] for t in d.tables],
  "boxes": "txbxContent" in x or "framePr" in x, "head": d.sections[0].header.paragraphs[0].text, "foot": d.sections[0].footer._element.xml.count("PAGE")}))`, file));
const isTheRules = (word) => {
  const long = word.paragraphs.filter(([, text]) => /^Every member/.test(text));
  assert.ok(!word.boxes, "no words in boxes");
  assert.deepEqual(word.paragraphs.filter(([style]) => /^Heading/.test(style)).map(([, text]) => text), ["Mooring rules", "Disputes"]);
  assert.equal(long.length, 2, "a paragraph of many lines is one paragraph");
  assert.match(long[0][1], /pays the yearly fee before the first of March, and tells the secretary when the boat is sold, moved or taken out/);
  assert.deepEqual(word.paragraphs.filter(([, , listed]) => listed).map(([, text]) => text.slice(0, 27)), ["Lines are doubled in winter", "Nobody sleeps aboard withou"], "a real list, its numbers Word's own");
  assert.deepEqual(word.tables, [[["Berth", "Length", "Fee"], ["Pontoon one", "6 m", "1200.00"], ["Pontoon two", "7 m", "1350.00"], ["Pontoon three", "11 m", "980.50"]]]);
  assert.equal(word.head, "Harrow Quay Boat Club");
  assert.equal(word.foot, 1, "the page number counts");
};

test("a PDF becomes a Word document to work on: its own paragraphs, headings, list, table, head and foot", converts, async () => {
  await rules();
  const word = await run2("rules.pdf", "docx");
  isTheRules(inWord(word.files[0].path));
  assert.ok(!word.notes.some((n) => /did not come through|pages? (was|were)|emptier|boxes/.test(n)), String(word.notes));
});

test("a scan becomes the same, and a workbook, from what was read on it and where", converts, async () => {
  await rules();
  // The pages drawn and scanned crooked, and what a reader says of them: each line, its place and lean.
  fs.writeFileSync(path.join(root, "rules.pdf"), kept.get("rules.pdf").buffer);
  const read = JSON.parse(python(`
import json, math, pypdfium2
from PIL import Image
d = pypdfium2.PdfDocument("rules.pdf"); lean, read, pics = 0.7, [], []
for n, page in enumerate(d):
    w, h = page.get_size(); text = page.get_textpage(); rows = {}
    for i in range(text.count_chars()):
        ch = text.get_text_range(i, 1)
        if ch.strip():
            l, b, r, t = text.get_charbox(i, loose=True); rows.setdefault(round(b), []).append((l, h - t, r, h - b, ch))
    lines = []
    for own in rows.values():
        cells = [[own[0]]]
        for c in own[1:]: (cells.append([c]) if c[0] - cells[-1][-1][2] > 14 else cells[-1].append(c))
        for cell in cells:
            said = cell[0][4]
            for a, b in zip(cell, cell[1:]): said += (" " if b[0] - a[2] > 1.2 else "") + b[4]
            x, y, wide, tall = (cell[0][0] + cell[-1][2]) / 2 - w / 2, (cell[0][1] + cell[0][3]) / 2 - h / 2, cell[-1][2] - cell[0][0], cell[0][3] - cell[0][1]
            a = math.radians(lean); x, y = x * math.cos(a) - y * math.sin(a), y * math.cos(a) + x * math.sin(a)
            lines.append({"t": said, "at": [x / w + 0.5, y / h + 0.5, wide / w, tall / h, lean]})
    read.append({"page": n, "lines": lines})
    pics.append(page.render(scale=2.2).to_pil().convert("RGB").rotate(-lean, fillcolor=(250, 250, 250), resample=Image.BICUBIC))
pics[0].save("scan.pdf", save_all=True, append_images=pics[1:], resolution=72 * 2.2); print(json.dumps(read))`));
  keep("scan", "Rules scan.pdf", path.join(root, "scan.pdf"));
  const asked = [], reads = async (buffer, name) => { asked.push(name); return read; };
  const go = (to, more = {}) => documents.run("u-test", { files: ["scan"], to, ...more }, { load: async (id) => kept.get(id), sandbox, reads });
  const [word, sheet, second] = [await go("docx"), await go("xlsx"), await go("txt", { pages: "2" })];
  for (const r of [word, sheet, second]) assert.equal(r.error, undefined);
  fs.writeFileSync(path.join(root, "scan.docx"), word.files[0].buffer);
  isTheRules(inWord(path.join(root, "scan.docx")));
  assert.ok(word.notes.some((n) => /read from them[\s\S]*check names, dates and amounts/.test(n)), String(word.notes));
  fs.writeFileSync(path.join(root, "scan.xlsx"), sheet.files[0].buffer);
  const cells = JSON.parse(python("import openpyxl,json,sys\nprint(json.dumps([[c.value for c in r] for r in openpyxl.load_workbook(sys.argv[1]).worksheets[0].iter_rows()]))", path.join(root, "scan.xlsx")));
  assert.ok(cells.some((r) => r.includes("Pontoon three") && r.includes(980.5)), "a figure is a number, beside its berth");
  assert.match(second.files[0].buffer.toString(), /^Disputes|\nDisputes/);
  assert.doesNotMatch(second.files[0].buffer.toString(), /Mooring rules/, "only the page asked for");
  asked.length = 0;
  await go("pdf");
  assert.deepEqual(asked, [], "nothing is read for a kind that holds no words of its own");
});

test("the fonts a file asks for go along from a Mac that has them", converts, async () => {
  // Liberation Sans under a made-up name: a font only the person's computer has.
  const face = ["/usr/share/fonts/truetype/liberation/LiberationSans-Regular.ttf", "/usr/share/fonts/truetype/liberation2/LiberationSans-Regular.ttf", "/System/Library/Fonts/Supplemental/Arial.ttf"].find((f) => fs.existsSync(f));
  const [was, now] = /Arial/.test(face) ? ["Arial", "Quayl"] : ["Liberation", "Harbourine"], wide = (s) => Buffer.from(s, "utf16le").swap16();
  let font = fs.readFileSync(face);
  for (const as of [wide, (s) => Buffer.from(s)]) for (let i = font.indexOf(as(was)); i >= 0; i = font.indexOf(as(was), i + 1)) as(now).copy(font, i);
  const family = /Arial/.test(face) ? now : `${now} Sans`;
  python(`import docx,sys\nw=docx.Document(); r=w.add_paragraph().add_run("Set in the club's own letters"); r.font.name=sys.argv[1]; w.save("own.docx")`, family);
  keep("own", "own.docx", path.join(root, "own.docx"));
  const go = (fonts) => documents.run("u-test", { files: ["own"], to: "pdf" }, { load: async (id) => kept.get(id), sandbox, lends: async () => fonts });
  assert.ok((await go([])).notes.some((n) => n.includes(family)), "without it, that is said");
  const lent = await go([{ ext: "ttf", buffer: font }]);
  assert.ok(!(lent.notes || []).some((n) => /stands in/.test(n)), String(lent.notes));
  // On a Mac LibreOffice takes its fonts from macOS, not from beside the file.
  if (process.platform === "linux") assert.match(lent.files[0].buffer.toString("latin1") + python("import sys,pypdf\nprint([f.get_object()['/BaseFont'] for p in pypdf.PdfReader(sys.argv[1]).pages for f in p['/Resources']['/Font'].values()])", (() => { const f = path.join(root, "own.pdf"); fs.writeFileSync(f, lent.files[0].buffer); return f; })()), /Harbourine/);
});

test("a workbook's sheets are taken in the order of its tabs", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "drawn-")), put = (n, t) => fs.writeFileSync(path.join(dir, n), t);
  try {
    put("Preview.html", '<link href="Attachment3.css"><iframe src="Attachment9.html"></iframe><a onclick="show(\'Attachment9.html\')">Budget</a><a onclick="show(\'Attachment1.html\')">Guests</a><a onclick="show(\'Attachment7.html\')">Gone</a>');
    put("Attachment9.html", '<img src="Attachment10.pdf">'); put("Attachment1.html", '<img src="Attachment2.pdf">');
    put("Attachment10.pdf", "first"); put("Attachment2.pdf", "second");
    assert.deepEqual(documents.drawnIn(dir).map(String), ["first", "second"]);
    assert.deepEqual(documents.drawnIn(path.join(dir, "none")), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a PDF's table becomes cells: each figure under its heading, numbers as numbers, words as they are", converts, async () => {
  python(`
from reportlab.pdfgen import canvas
c = canvas.Canvas("bank.pdf"); c.drawString(50, 780, "Statement for November, for Mara Hollis of 12 Sea Road, Hove")
for y, row in zip((700, 684, 668, 652), (("Date", "What", "Out", "In", "Balance"), ("1 Nov", "Brought forward", "", "", "1,204.50"), ("4 Nov", "=Salary", "", "2,150.00", "3,354.50"), ("9 Nov", "Rent 0042", "£550.00", "", "(12.50)"))):
    c.drawString(50, y, row[0]); c.drawString(120, y, row[1])
    for x, v in zip((370, 445, 530), row[2:]): c.drawRightString(x, y, v)
c.showPage(); c.save()
c = canvas.Canvas("bill.pdf"); c.setFont("Helvetica-Bold", 20); c.drawString(50, 780, "Invoice"); c.setFont("Helvetica", 10)
for y, words in zip((790, 776, 762), ("Hollis & Reed Joinery", "14 Mill Lane, Harrow Quay", "accounts@example.com")): c.drawRightString(545, y, words)
for y, row in zip((700, 670, 640, 610), (("Item", "Qty", "Price", "Amount"), ("Oak window seat, made to measure and fitted in the front", "1", "£860.00", "£860.00"), ("Shelf brackets", "12", "£6.50", "£78.00"), ("", "", "Total", "£938.00"))):
    c.drawString(50, y, row[0])
    for x, v in zip((430, 485, 545), row[1:]): c.drawRightString(x, y, v)
c.drawString(50, 658, "room, with two drawers underneath"); c.showPage(); c.save()
from PIL import Image
Image.new("RGB", (300, 400), "white").save("scan.pdf", "PDF")
`);
  // An address above a table, over all of its columns, doesn't run them together.
  keep("bill", "bill.pdf", path.join(root, "bill.pdf"));
  const bill = JSON.parse(python("import sys,json,openpyxl\nprint(json.dumps([[c.value for c in r] for r in openpyxl.load_workbook(sys.argv[1]).worksheets[0].iter_rows()]))", (await run2("bill", "xlsx")).files[0].path));
  assert.deepEqual(bill.slice(-4), [["Item", "Qty", "Price", "Amount"], ["Oak window seat, made to measure and fitted in the front room, with two drawers underneath", 1, 860, 860], ["Shelf brackets", 12, 6.5, 78], [null, null, "Total", 938]]);
  keep("bank", "bank.pdf", path.join(root, "bank.pdf")); keep("scan", "scan.pdf", path.join(root, "scan.pdf"));
  const [x, md, none] = await Promise.all([run2("bank", "excel"), run2("bank", "md"), run({ files: ["scan"], to: "xlsx" })]);
  assert.equal(x.files[0].name, "bank.xlsx");
  assert.deepEqual(JSON.parse(python("import sys,json,openpyxl\nprint(json.dumps([[c.value for c in r] for r in openpyxl.load_workbook(sys.argv[1]).worksheets[0].iter_rows(min_row=2)]))", x.files[0].path)),
    [["Date", "What", "Out", "In", "Balance"], ["1 Nov", "Brought forward", null, null, 1204.5], ["4 Nov", "=Salary", null, 2150, 3354.5], ["9 Nov", "Rent 0042", 550, null, -12.5]]);
  assert.match(md.files[0].buffer.toString(), /\| 9 Nov \| Rent 0042 \| £550\.00 \|  \| \(12\.50\) \|/);
  assert.match(none.error, /no words could be read/);
});

test("pictures, notes, ebooks, sound and video change kind, each file on its own", converts, async () => {
  python(`
from PIL import Image
import zipfile, av
Image.new("RGBA", (300, 200), (200, 30, 30, 120)).save("clear.png"); Image.new("RGB", (300, 200), (30, 30, 200)).save("blue.webp")
open("trip.md", "w", encoding="utf-8").write("# Trip\\n\\nBring **warm** clothes.\\n")
with zipfile.ZipFile("book.epub", "w") as z:
    z.writestr("META-INF/container.xml", '<container xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="O/c.opf"/></rootfiles></container>')
    z.writestr("O/c.opf", '<package xmlns="http://www.idpf.org/2007/opf"><manifest><item id="b" href="two.xhtml"/><item id="a" href="one.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>')
    z.writestr("O/one.xhtml", "<html><body><p>First it rained.</p></body></html>"); z.writestr("O/two.xhtml", "<html><body><p>Then it stopped.</p></body></html>")
o = av.open("clip.mp4", "w"); v = o.add_stream("libx264", rate=10); v.width, v.height, v.pix_fmt = 64, 48, "yuv420p"
for i in range(12):
    for p in v.encode(av.VideoFrame.from_image(Image.new("RGB", (64, 48), (i * 20, 0, 0)))): o.mux(p)
for p in v.encode(None): o.mux(p)
o.close()
`);
  for (const f of ["clear.png", "blue.webp", "trip.md", "book.epub", "clip.mp4"]) keep(f, f, path.join(root, f));
  const two = await run({ files: ["clear.png", "blue.webp"], to: "jpeg" });
  assert.deepEqual(two.files.map((f) => [f.name, f.type]), [["clear.jpg", "image/jpeg"], ["blue.jpg", "image/jpeg"]]);
  assert.deepEqual((await run({ files: ["clear.png", "blue.webp"], to: "png", name: "Photo" })).files.map((f) => f.name), ["Photo 1.png", "Photo 2.png"]);
  const [trip, book, gif, mp3, not] = await Promise.all([run2("trip.md", "docx"), run2("book.epub", "pdf"), run2("clip.mp4", "gif"), run({ files: ["clip.mp4"], to: "mp3" }), run({ files: ["trip.md"], to: "heic" })]);
  assert.match(python("import sys,docx\nd=docx.Document(sys.argv[1])\nprint(d.paragraphs[0].style.name,[r.text for p in d.paragraphs for r in p.runs if r.bold or (r.style and r.style.name.startswith('Strong'))])", trip.files[0].path), /Heading 1.*'warm'/);
  assert.match(words(book.files[0].path), /First it rained[\s\S]*Then it stopped/, "in the book's own order");
  assert.equal(gif.files[0].type, "image/gif");
  assert.match(mp3.error, /has no sound in it/);
  assert.match(not.error, /can't be made here\. These can: pdf/);
});

test("a file someone sent fetches nothing and reads nothing on the computer while it is converted", converts, async () => {
  const asked = [];
  const server = require("node:http").createServer((q, r) => { asked.push(q.url); r.end("x"); });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const at = `http://127.0.0.1:${server.address().port}`, secret = path.join(root, "secret.txt");
  fs.writeFileSync(secret, "Not for them");
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:draw="urn:oasis:names:tc:opendocument:xmlns:drawing:1.0" xmlns:svg="urn:oasis:names:tc:opendocument:xmlns:svg-compatible:1.0"';
  const letter = path.join(root, "letter.fodt"), page = path.join(root, "linked.html");
  fs.writeFileSync(letter, `<?xml version="1.0"?><office:document ${ns} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text"><office:body><office:text><text:p>Kept as sent <draw:frame text:anchor-type="as-char" svg:width="3cm" svg:height="3cm"><draw:image xlink:href="${at}/picture.png" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></text:p><text:section text:name="S"><text:section-source xlink:href="file://${secret}"/><text:p>old</text:p></text:section></office:text></office:body></office:document>`);
  fs.writeFileSync(page, `<p>Kept as sent</p><img src="${at}/page.png"><img src="file://${secret}">`);
  keep("letter.fodt", "letter.fodt", letter); keep("linked.html", "linked.html", page);
  try {
    const go = (args) => new Promise((ok) => execFile(args[0], args.slice(1), { timeout: 60000 }, () => ok()));
    await go(["soffice", `-env:UserInstallation=file://${root}/bare`, "--headless", "--convert-to", "pdf", "--outdir", path.join(root, "bare-out"), letter]);
    console.log(`  LibreOffice on its own asked for: ${asked.join(", ") || "nothing"}`);
    asked.length = 0;
    for (const [f, to] of [["letter.fodt", "pdf"], ["letter.fodt", "docx"], ["linked.html", "docx"]]) {
      const dir = path.join(root, `trap-${to}-${f}`);
      fs.mkdirSync(dir); fs.copyFileSync(path.join(root, f), path.join(dir, `in0.${f.split(".")[1]}`));
      fs.writeFileSync(path.join(dir, "job.py"), documents.script({ folder: dir, files: [`in0.${f.split(".")[1]}`], to }));
      await go([PY, path.join(dir, "job.py")]);
      const said = JSON.parse(fs.readFileSync(path.join(dir, "result.json"), "utf8"));
      assert.equal(said.ok, true, said.error);
      const out = path.join(dir, said.made[0].file);
      const text = to === "pdf" ? words(out) : python("import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1]);print(b''.join(z.read(n) for n in z.namelist()).decode('utf-8','replace'))", out);
      assert.match(text, /Kept as sent/);
      assert.doesNotMatch(text, /Not for them/);
    }
    assert.deepEqual(asked, [], "nothing was asked of any website");
  } finally { server.close(); }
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
  assert.equal(documents.nameFor("", "Lease 2027.docx", "made.pdf"), "Lease 2027.pdf");
  assert.equal(documents.nameFor("Report 2.0", "x.pdf", "made.docx"), "Report 2.0.docx");
  assert.equal(documents.nameFor("../a/b", "x.pdf", "made.pdf"), "..ab.pdf");
});

test("the tools say what they do in one call, reach chat and tasks, and send only when asked", () => {
  const { INTERNAL_TOOLS } = require("../lib/tools/definitions");
  const tool = (n) => INTERNAL_TOOLS.find((t) => t.name === n);
  assert.match(tool("document_edit").description, /^Fill in, sign, join, convert or change a file:/);
  assert.match(tool("document_edit").description, /never write code for them/);
  assert.match(tool("qr_code").description, /tell them where a link goes before anyone opens it/);
  assert.match(read("lib/tools/handlers.js"), /To turn the file itself into a spreadsheet, Word or anything else, use document_edit with to/, "said beside a PDF's words");
  const h = read("lib/tools/handlers.js");
  const c = h.slice(h.indexOf('case "document_edit":'), h.indexOf('case "list_attachments": {'));
  assert.match(c, /const send = toolName === "qr_code" \|\| toolInput\.send_to_user === true;/);
  assert.match(c, /direction: "working"/, "a file only for a draft is kept a day");
  assert.match(read("lib/agents.js"), /case "document_edit": return input\.send_to_user === true \? "doc:"/, "a task sends one file once");
  for (const name of ["pypdf", "pypdfium2", "python-docx", "python-pptx", "openpyxl", "qrcode", "zxing-cpp", "pi-heif", "markdown", "av", "beautifulsoup4", "lxml", "chardet"]) assert.match(read("sandbox-image/requirements.in"), new RegExp(`^${name}$`, "m"), name);
  for (const p of ["libreoffice-writer-nogui", "libreoffice-calc-nogui", "libreoffice-impress-nogui", "libreoffice-draw-nogui", "fonts-crosextra-carlito"]) assert.ok(read("sandbox-image/Dockerfile").includes(p) && read(".github/workflows/checks.yml").includes(p), p);
});
