// Every kind of file Closedhand is given reads as text, whole, through the one
// reader: made here from invented content, the way each app writes it.
// Needs the reader's packages on NODE_PATH (see .github/workflows/checks.yml).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const AdmZip = require('adm-zip');
const XLSX = require('xlsx');
const reader = require('../lib/file-reader');
const { readFile, kindOf } = reader;
require('node:test').after(() => reader.closeOcr());
const root = path.join(__dirname, '..');
const fixture = (f) => fs.readFileSync(path.join(__dirname, 'fixtures', f));

const zip = (files) => { const z = new AdmZip(); for (const [n, c] of Object.entries(files)) z.addFile(n, Buffer.isBuffer(c) ? c : Buffer.from(c)); return z.toBuffer(); };
const cfb = (streams) => { const c = XLSX.CFB.utils.cfb_new(); for (const [n, d] of Object.entries(streams)) XLSX.CFB.utils.cfb_add(c, n, d); return Buffer.from(XLSX.CFB.write(c, { type: 'buffer' })); };
const u16 = (s) => Buffer.from(s, 'utf16le');

// PDFs made with pdfkit, as the web app makes its own: one with a line of
// text on each page, and a scan, the fixture picture as the page with no text.
function pdfOf(draw) {
  const PDFDocument = require('pdfkit');
  return new Promise((resolve) => {
    const doc = new PDFDocument({ autoFirstPage: false, compress: false, info: { Producer: 'test', Creator: 'test' } });
    const parts = [];
    doc.on('data', (c) => parts.push(c)).on('end', () => resolve(Buffer.concat(parts)));
    draw(doc);
    doc.end();
  });
}
const textPdf = (lines) => pdfOf((doc) => { for (const line of lines) doc.addPage().fontSize(18).text(line, 72, 72); });
const scannedPdf = () => pdfOf((doc) => { doc.addPage({ size: [900, 220], margin: 0 }).image(fixture('reader-scan.png'), 0, 0, { width: 900 }); });

test('plain text under any name, in any common encoding, reads whole', async () => {
  const long = 'Plover Street lease. '.repeat(2000) + 'The last line is still here.';
  for (const [name, buf] of [['notes.txt', Buffer.from(long)], ['server.log', Buffer.from(long)], ['main.py', Buffer.from('print("Fairhaven")\n')], ['no-name', Buffer.from('Kestrel Lettings\n')]]) {
    const r = await readFile(buf, name);
    assert.equal(r.kind, 'text', name);
    assert.ok(r.text.length > 10, name);
  }
  assert.match((await readFile(Buffer.from(long), 'notes.txt')).text, /The last line is still here\.$/, 'nothing is cut');
  assert.equal((await readFile(Buffer.concat([Buffer.from([0xff, 0xfe]), u16('Caf\u00e9 Plover')]), 'a.txt')).text, 'Caf\u00e9 Plover', 'UTF-16 with its mark');
  assert.equal((await readFile(Buffer.from('Caf\xe9 Plover', 'latin1'), 'old.txt')).text, 'Caf\u00e9 Plover', 'an old Windows file is not noise');
});

test('web pages, XML, JSON and RTF read as their words', async () => {
  const html = await readFile(Buffer.from('<html><head><style>p{color:red}</style><script>var x=1</script></head><body><h1>Lease</h1><p>Rent is 1,250.</p><table><tr><td>Deposit</td><td>2,500</td></tr></table></body></html>'), 'lease.html');
  assert.equal(html.kind, 'html');
  assert.match(html.text, /Lease\nRent is 1,250\.\nDeposit\t2,500/);
  assert.doesNotMatch(html.text, /color|var x/);
  assert.equal((await readFile(Buffer.from('<?xml version="1.0"?><trip><stop>Fairhaven</stop></trip>'), 'trip.xml')).text, 'Fairhaven');
  assert.match((await readFile(Buffer.from('{"town":"Fairhaven","rooms":2}'), 'b.json')).text, /"town": "Fairhaven"/);
  const rtf = await readFile(Buffer.from('{\\rtf1\\ansi{\\fonttbl{\\f0 Arial;}}{\\colortbl;\\red0;}{\\*\\generator Writer;}Caf\\\'e9 bill\\par Total \\u8364? 216\\par}', 'latin1'), 'bill.rtf');
  assert.equal(rtf.kind, 'rtf');
  assert.equal(rtf.text, 'Caf\u00e9 bill\nTotal \u20ac 216', 'escapes and Unicode, no font or colour tables');
});

test('PDFs read page by page, and scanned pages are read by their pictures', async () => {
  const pdf = await readFile(await textPdf(['Kestrel Lettings lease', 'Break clause after 12 months']), 'lease.pdf');
  assert.equal(pdf.kind, 'pdf');
  assert.equal(pdf.pages, 2);
  assert.match(pdf.text, /\[Page 1\]\nKestrel Lettings lease\n\n\[Page 2\]\nBreak clause after 12 months/);
  assert.equal(pdf.ocr, false);
  assert.equal(kindOf(await textPdf(['x']), 'photo.jpg'), 'pdf', 'what a file holds wins over its name');

  const scan = await readFile(await scannedPdf(), 'scan.pdf');
  if (scan.note && /can't read|no text/i.test(scan.note) && !scan.ocr) return console.log('# no OCR on this computer; scanned pages left unread:', scan.note);
  assert.equal(scan.ocr, true);
  assert.match(scan.text, /Kestrel Plumbing invoice 4471/);
  assert.match(scan.text, /216\.00/);
  assert.equal((await readFile(await scannedPdf(), 'scan.pdf', { ocr: false })).text, '', 'OCR can be left off');
});

test('a PDF with no words, a logo saved as PDF, gives its first page as a picture; an empty page gives none', async () => {
  const logo = await pdfOf((doc) => { doc.addPage({ size: [300, 300], margin: 0 }).circle(150, 150, 100).fill('#c8503c'); });
  const empty = await pdfOf((doc) => { doc.addPage({ size: [300, 300], margin: 0 }); });
  assert.equal((await readFile(logo, 'logomark.pdf')).text, '', 'no words in it');
  const page = await reader.pdfPicture(logo);
  if (!page) return console.log('# PDF pages cannot be drawn on this computer');
  assert.equal(page.subarray(1, 4).toString(), 'PNG');
  assert.equal(await reader.pdfPicture(empty), null);
});

test('pictures of documents, iPhone photos included, read as their words', async () => {
  for (const f of ['reader-scan.png', 'reader-scan.heic']) {
    const r = await readFile(fixture(f), f);
    assert.equal(r.kind, 'image', f);
    if (!r.ocr) { console.log(`# no OCR for ${f} here:`, r.note); continue; }
    assert.match(r.text, /Kestrel Plumbing invoice 4471/, f);
  }
});

test('Word, Excel and PowerPoint, old and new, and OpenDocument read whole and in order', async () => {
  const docx = zip({
    '[Content_Types].xml': '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': '<?xml version="1.0"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Plover Street lease</w:t></w:r></w:p><w:p><w:r><w:t>Deposit 2,500</w:t></w:r></w:p></w:body></w:document>',
  });
  const d = await readFile(docx, 'lease.docx');
  assert.equal(d.kind, 'docx');
  assert.match(d.text, /Plover Street lease\n\nDeposit 2,500/);

  // Word 97: two pieces, one stored as 8-bit text and one as UTF-16.
  const first = 'Plover Street lease\r', second = 'Caf\u00e9 deposit 2,500\r';
  const word = Buffer.alloc(0x400 + first.length + second.length * 2);
  word.writeUInt16LE(0xa5ec, 0);
  word.write(first, 0x400, 'latin1');
  u16(second).copy(word, 0x400 + first.length);
  const plc = Buffer.alloc(3 * 4 + 2 * 8);
  plc.writeUInt32LE(0, 0); plc.writeUInt32LE(first.length, 4); plc.writeUInt32LE(first.length + second.length, 8);
  plc.writeUInt32LE((0x400 * 2) | 0x40000000, 12 + 2);
  plc.writeUInt32LE(0x400 + first.length, 12 + 8 + 2);
  const clx = Buffer.concat([Buffer.from([0x02]), Buffer.alloc(4), plc]);
  clx.writeUInt32LE(plc.length, 1);
  word.writeUInt32LE(0, 0x01a2); word.writeUInt32LE(clx.length, 0x01a6);
  const doc = await readFile(cfb({ WordDocument: word, '0Table': clx }), 'old.doc');
  assert.equal(doc.kind, 'doc');
  assert.equal(doc.text, 'Plover Street lease\nCaf\u00e9 deposit 2,500');

  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Item', 'Amount'], ['Boiler service', 180], ['Total', 216]]), 'Costs');
  XLSX.utils.book_append_sheet(book, XLSX.utils.aoa_to_sheet([['Trip', 'Fairhaven']]), 'Trips');
  for (const type of ['xlsx', 'xls', 'ods']) {
    const r = await readFile(Buffer.from(XLSX.write(book, { type: 'buffer', bookType: type === 'xls' ? 'biff8' : type })), 'costs.' + type);
    assert.equal(r.kind, type);
    assert.match(r.text, /\[Sheet: Costs\]\nItem,Amount\nBoiler service,180\nTotal,216\n\n\[Sheet: Trips\]\nTrip,Fairhaven/, type);
  }

  const slide = (t) => `<p:sld xmlns:a="a" xmlns:p="p"><p:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></p:txBody></p:sld>`;
  const pptx = await readFile(zip({ 'ppt/presentation.xml': '<p:presentation/>', 'ppt/slides/slide10.xml': slide('Plan B: the ferry'), 'ppt/slides/slide2.xml': slide('Budget 516'), 'ppt/slides/slide1.xml': slide('Fairhaven trip'), 'ppt/notesSlides/notesSlide1.xml': slide('Bring the railcard') }), 'trip.pptx');
  assert.equal(pptx.kind, 'pptx');
  assert.equal(pptx.text, '[Slide 1]\nFairhaven trip\nNotes: Bring the railcard\n\n[Slide 2]\nBudget 516\n\n[Slide 10]\nPlan B: the ferry', 'slides in their order, with notes');

  // A table keeps its rows: a price list came out a cell to a line, and which
  // figure was whose was lost.
  const cell = (t) => `<a:tc><a:txBody><a:p><a:r><a:t>${t}</a:t></a:r></a:p></a:txBody><a:tcPr/></a:tc>`;
  const priced = await readFile(zip({ 'ppt/presentation.xml': '<p:presentation/>', 'ppt/slides/slide1.xml': `<p:sld><a:tbl><a:tblPr><a:tableStyleId>{7A}</a:tableStyleId></a:tblPr><a:tr h="1">${cell('')}${cell('USD')}${cell('GBP')}</a:tr><a:tr h="1">${cell('Bed &amp; board')}${cell('$75')}${cell('£65')}</a:tr></a:tbl><a:p><a:r><a:t>Fairhaven rooms</a:t></a:r></a:p></p:sld>` }), 'rooms.pptx');
  assert.equal(priced.text, '[Slide 1]\n\tUSD\tGBP\nBed & board\t$75\t£65\nFairhaven rooms');
  const odCell = (t) => `<table:table-cell office:value-type="string"><text:p>${t}</text:p></table:table-cell>`;
  const odTable = await readFile(zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': `<o><table:table table:name="T"><table:table-column/><table:table-row>${odCell('Room')}${odCell('USD')}${odCell('GBP')}</table:table-row><table:table-row>${odCell('Attic')}<table:table-cell/>${odCell('£65')}</table:table-row></table:table><text:p>End</text:p></o>` }), 'rooms.odt');
  assert.equal(odTable.text, 'Room\tUSD\tGBP\nAttic\t\t£65\nEnd');
  const wCell = (t) => `<w:tc><w:p><w:r><w:t>${t}</w:t></w:r></w:p></w:tc>`;
  const wTable = await readFile(zip({
    '[Content_Types].xml': '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    '_rels/.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    'word/document.xml': `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tr>${wCell('')}${wCell('USD')}</w:tr><w:tr>${wCell('Attic')}${wCell('$75')}</w:tr></w:tbl><w:p><w:r><w:t>End</w:t></w:r></w:p></w:body></w:document>`,
  }), 'rooms.docx');
  assert.equal(wTable.text, '\tUSD\nAttic\t$75\n\nEnd');

  // PowerPoint 97: a slide container holding a text atom, and a master whose sample text is left out.
  const rec = (ver, type, body) => { const h = Buffer.alloc(8); h.writeUInt16LE(ver, 0); h.writeUInt16LE(type, 2); h.writeUInt32LE(body.length, 4); return Buffer.concat([h, body]); };
  const stream = Buffer.concat([rec(0x0f, 0x03e8, Buffer.concat([
    rec(0x0f, 0x03f8, rec(0, 0x0fa0, u16('Click to edit Master title style'))),
    rec(0x0f, 0x03ee, rec(0x0f, 0xf003, rec(0, 0x0fa0, u16('Fairhaven trip')))),
    rec(0x0f, 0x03ee, rec(0, 0x0fa8, Buffer.from('Budget 516', 'latin1'))),
  ]))]);
  const ppt = await readFile(cfb({ 'PowerPoint Document': stream }), 'trip.ppt');
  assert.equal(ppt.kind, 'ppt');
  assert.equal(ppt.text, '[Slide 1]\nFairhaven trip\n\n[Slide 2]\nBudget 516');

  const odt = await readFile(zip({ mimetype: 'application/vnd.oasis.opendocument.text', 'content.xml': '<office:document-content><office:body><office:text><text:h>Plover lease</text:h><text:p>Rent 1,250</text:p></office:text></office:body></office:document-content>' }), 'lease.odt');
  assert.equal(odt.kind, 'odt');
  assert.equal(odt.text, 'Plover lease\nRent 1,250');
  assert.equal(kindOf(zip({ mimetype: 'application/vnd.oasis.opendocument.text-web', 'content.xml': '<x/>' }), 'a.odt'), 'odt', 'web and template variants too');
});

test('Pages, Numbers and Keynote read through their text storage', async () => {
  const vint = (n) => { const out = []; do { let b = n & 0x7f; n = Math.floor(n / 128); if (n) b |= 0x80; out.push(b); } while (n); return Buffer.from(out); };
  const field = (f, wire, v) => Buffer.concat([vint(f * 8 + wire), wire === 2 ? Buffer.concat([vint(v.length), v]) : vint(v)]);
  const storage = (t) => Buffer.concat([field(1, 0, 0), field(3, 2, Buffer.from(t))]);
  const body = storage('Plover Street lease\u2029Rent is 1,250 a month.');
  const other = Buffer.from('not text storage');
  const archive = (type, payload) => {
    const info = Buffer.concat([field(1, 0, 1), field(2, 2, Buffer.concat([field(1, 0, type), field(3, 0, payload.length)]))]);
    return Buffer.concat([vint(info.length), info, payload]);
  };
  const raw = Buffer.concat([archive(10000, other), archive(2001, body)]);
  // Snappy, written as literal runs.
  const lit = (b) => { const out = [vint(b.length)]; for (let i = 0; i < b.length; i += 60) { const c = b.subarray(i, i + 60); out.push(Buffer.from([(c.length - 1) << 2]), c); } return Buffer.concat(out); };
  const chunk = lit(raw);
  const iwa = Buffer.concat([Buffer.from([0, chunk.length & 0xff, (chunk.length >> 8) & 0xff, chunk.length >> 16]), chunk]);
  assert.deepEqual(reader.snappy(lit(Buffer.from('Fairhaven Fairhaven'))).toString(), 'Fairhaven Fairhaven');
  assert.equal(reader.snappy(Buffer.concat([Buffer.from([19, 0x24]), Buffer.from('Fairhaven '), Buffer.from([0x15, 0x0a])])).toString(), 'Fairhaven Fairhaven', 'back-references copy earlier bytes');
  for (const kind of ['pages', 'key']) {
    const r = await readFile(zip({ 'Index/Document.iwa': iwa, 'preview.jpg': Buffer.from([0xff, 0xd8, 0xff]) }), 'lease.' + kind);
    assert.equal(r.kind, kind);
    assert.equal(r.text, 'Plover Street lease\n\nRent is 1,250 a month.');
  }
});

test('emails read with their attachments, from Apple Mail, Gmail or Outlook', async () => {
  const eml = [
    'From: Kestrel Lettings <lettings@kestrel.example>', 'To: Rowan <rowan@example.com>', 'Subject: Your lease', 'Date: Tue, 20 Oct 2026 09:00:00 +0000', 'MIME-Version: 1.0',
    'Content-Type: multipart/mixed; boundary="b1"', '', '--b1', 'Content-Type: text/plain; charset=utf-8', 'Content-Transfer-Encoding: quoted-printable', '',
    'The deposit is =C2=A32,500 and the break clause is at 12 months.', '--b1', 'Content-Type: text/plain; name="terms.txt"', 'Content-Disposition: attachment; filename="terms.txt"', 'Content-Transfer-Encoding: base64', '',
    Buffer.from('Pets allowed with consent.').toString('base64'), '--b1--', '',
  ].join('\r\n');
  const e = await readFile(Buffer.from(eml), 'lease.eml');
  assert.equal(e.kind, 'eml');
  assert.match(e.text, /^From: Kestrel Lettings <lettings@kestrel\.example>\nTo: Rowan <rowan@example\.com>\nDate: Tue, 20 Oct 2026 09:00:00 GMT\nSubject: Your lease\n\nThe deposit is \u00a32,500/);
  assert.match(e.text, /Attachments:\n\[terms\.txt\]\nPets allowed with consent\./);
  assert.equal(kindOf(Buffer.from(eml), 'saved-message'), 'eml', 'known by its headers without the name');

  const msg = await readFile(cfb({
    '__substg1.0_0037001F': u16('Your lease'), '__substg1.0_0C1A001F': u16('Kestrel Lettings'), '__substg1.0_0E04001F': u16('Rowan'),
    '__substg1.0_1000001F': u16('The deposit is 2,500.'),
    '__attach_version1.0_#00000000/__substg1.0_3707001F': u16('terms.txt'), '__attach_version1.0_#00000000/__substg1.0_37010102': Buffer.from('Pets allowed with consent.'),
  }), 'lease.msg');
  assert.equal(msg.kind, 'msg');
  assert.equal(msg.text, 'From: Kestrel Lettings\nTo: Rowan\nSubject: Your lease\n\nThe deposit is 2,500.\n\nAttachments:\n[terms.txt]\nPets allowed with consent.');
});

test('ebooks and zips read inside, and a zip cannot unpack without end', async () => {
  const chapter = (t) => `<?xml version="1.0"?><html xmlns="http://www.w3.org/1999/xhtml"><body><p>${t}</p></body></html>`;
  const epub = await readFile(zip({
    mimetype: 'application/epub+zip',
    'META-INF/container.xml': '<container><rootfiles><rootfile full-path="OEBPS/book.opf"/></rootfiles></container>',
    'OEBPS/book.opf': '<package><metadata><dc:title>Fairhaven guide</dc:title></metadata><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="b"/><itemref idref="a"/></spine></package>',
    'OEBPS/a.xhtml': chapter('Second: the harbour.'), 'OEBPS/b.xhtml': chapter('First: the station.'),
  }), 'guide.epub');
  assert.equal(epub.kind, 'epub');
  assert.equal(epub.text, 'Fairhaven guide\n\nFirst: the station.\n\nSecond: the harbour.', 'chapters in reading order');

  const inner = zip({ 'costs.csv': 'Item,Amount\nTotal,216\n' });
  const z = await readFile(zip({ 'notes.txt': 'Plover Street', 'more/inner.zip': inner, '__MACOSX/._notes.txt': 'junk', 'tool.exe': Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x00\x00\x00\x00', 'latin1') }), 'bundle.zip');
  assert.equal(z.kind, 'zip');
  assert.match(z.text, /\[notes\.txt\]\nPlover Street/);
  assert.match(z.text, /\[more\/inner\.zip\]\n\[costs\.csv\]\nItem,Amount\nTotal,216/);
  assert.match(z.text, /\[tool\.exe: Closedhand can't read this kind of file \(\.exe\)\.\]/);
  assert.doesNotMatch(z.text, /junk/, 'Finder copies are left out');

  let nest = Buffer.from('bottom');
  for (let i = 0; i < 6; i++) nest = zip({ [`level${i}.zip`]: nest });
  assert.match((await readFile(nest, 'deep.zip')).text, /not opened, there is too much inside/, 'nesting stops');
});

test('what has no text says so in plain words, and a broken file does not throw', async () => {
  const exe = await readFile(Buffer.from('MZ\x90\x00\x03\x00\x00\x00\x00\x00\x00\x00', 'latin1'), 'setup.exe');
  assert.equal(exe.kind, 'unknown');
  assert.equal(exe.text, '');
  assert.equal(exe.note, "Closedhand can't read this kind of file (.exe).");
  assert.equal((await readFile(Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x00', 'latin1'), 'clip.mp4')).kind, 'video');
  const broken = await readFile(Buffer.from('PK\x03\x04broken', 'latin1'), 'lease.docx');
  assert.equal(broken.text, '');
  assert.ok(broken.note);
});

test('the reader is the same file in both services, and every reader in the code is this one', () => {
  assert.equal(fs.readFileSync(path.join(root, 'lib/file-reader.js'), 'utf8'), fs.readFileSync(path.join(root, 'webapp/file-reader.js'), 'utf8'));
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'scripts/vendored-manifest.json'), 'utf8'));
  assert.ok(manifest['file-reader'], 'vendored and recorded');
  const callers = ['lib/files.js', 'lib/attachments.js', 'lib/services/usi.js', 'lib/tools/handlers.js', 'lib/web-chat-ws.js', 'webapp/rag-processor.js'];
  for (const f of callers) {
    const src = fs.readFileSync(path.join(root, f), 'utf8');
    assert.doesNotMatch(src, /mammoth\.extractRawText|XLSX\.read\(|require\(["']pdf-parse["']\)|ppt\/slides\/slide/, f + ' reads files itself');
  }
});

test('File Search offers the same kinds of file it indexes', () => {
  const rag = fs.readFileSync(path.join(root, 'webapp/rag-processor.js'), 'utf8');
  const indexed = JSON.parse('[' + /const RAG_FILE_TYPES = Object\.fromEntries\(\[([\s\S]*?)\]\.map/.exec(rag)[1].replace(/,\s*$/, '') + ']');
  const page = fs.readFileSync(path.join(root, 'webapp/views/index.html'), 'utf8');
  const offered = /return \/\\\.\(([a-z0-9|]+)\)\$\/i\.test\(f\.name\);/.exec(page)[1].split('|');
  assert.deepEqual([...offered].sort(), [...indexed].sort());
  for (const kind of ['pdf', 'doc', 'pages', 'msg', 'epub', 'heic', 'zip', 'mp3', 'm4a', 'mp4', 'mov']) assert.ok(indexed.includes(kind), kind);
});

// A stand-in OCR engine whose page reads end only when the test says, and
// time that moves only when the test moves it.
function standInOcr(t, { firstNeverStarts = false } = {}) {
  const engines = [];
  let starts = 0;
  const id = require.resolve('tesseract.js');
  const had = require.cache[id];
  require.cache[id] = { id, filename: id, loaded: true, exports: {
    OEM: { LSTM_ONLY: 1 },
    createWorker: async () => {
      if (starts++ === 0 && firstNeverStarts) return new Promise(() => {});
      const e = { pages: [], stopped: false };
      e.recognize = () => new Promise((resolve) => e.pages.push(() => resolve({ data: { text: 'Rent is due on the first' } })));
      e.terminate = async () => { e.stopped = true; };
      engines.push(e);
      return e;
    },
  } };
  const readerId = require.resolve('../lib/file-reader');
  const shared = require.cache[readerId];
  delete require.cache[readerId];
  const fresh = require('../lib/file-reader');
  require.cache[readerId] = shared;
  const ocr = process.env.CLOSEDHAND_OCR;
  process.env.CLOSEDHAND_OCR = 'tesseract';
  t.after(() => { if (had) require.cache[id] = had; else delete require.cache[id]; if (ocr === undefined) delete process.env.CLOSEDHAND_OCR; else process.env.CLOSEDHAND_OCR = ocr; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reading = async () => { while (!engines.some((e) => e.pages.length)) await new Promise((r) => setImmediate(r)); };
  const starting = async () => { while (!starts) await new Promise((r) => setImmediate(r)); };
  return { engines, reader: fresh, reading, starting };
}

test('a page that takes minutes to read keeps its OCR engine, and the reads after it go on', async (t) => {
  const { engines, reader: fresh, reading } = standInOcr(t);
  const first = fresh.ocrImage(Buffer.from('a large photo'));
  await reading();
  t.mock.timers.tick(3 * 60000);
  assert.equal(engines[0].stopped, false, 'not let go mid-page');
  engines[0].pages.shift()();
  assert.equal(await first, 'Rent is due on the first');
  t.mock.timers.tick(61000);
  assert.equal(engines[0].stopped, true, 'let go after a quiet minute');
});

test('a page that never finishes is given up, and the next read still happens', async (t) => {
  const { engines, reader: fresh, reading } = standInOcr(t);
  const stuck = fresh.ocrImage(Buffer.from('a page that never ends'));
  await reading();
  const next = fresh.ocrImage(Buffer.from('the next picture'));
  t.mock.timers.tick(10 * 60000);
  assert.equal(await stuck, null);
  assert.equal(engines[0].stopped, true);
  while (engines.length < 2 || !engines[1].pages.length) await new Promise((r) => setImmediate(r));
  engines[1].pages.shift()();
  assert.equal(await next, 'Rent is due on the first', 'read by a new engine');
});

test('an engine that never starts is given up too, and the next read starts a new one', async (t) => {
  const { engines, reader: fresh, reading, starting } = standInOcr(t, { firstNeverStarts: true });
  const stuck = fresh.ocrImage(Buffer.from('a picture'));
  await starting();
  const next = fresh.ocrImage(Buffer.from('the next picture'));
  t.mock.timers.tick(10 * 60000);
  assert.equal(await stuck, null);
  await reading();
  engines[0].pages.shift()();
  assert.equal(await next, 'Rent is due on the first', 'read by a new engine');
});

// A form's page is laid out as printed: a label printed top to bottom down
// its side reads down its column beside the rows it names. Read in stored
// order, a visa questionnaire's 配偶者 (spouse) came out as loose characters
// between the rows, and the spouse's rows were filled in as the applicant's.
// The positions are that page's own; the words are the printed form's.
test('a form page is laid out as printed, and prose is read as before', () => {
  const { formLike, laidOut } = require('../lib/file-reader');
  const at = (str, x, y, h = 12) => ({ str, transform: [h, 0, 0, h, x, y], width: [...str].length * h, height: h });
  const form = [
    at('国籍・地域', 206, 431), at('氏', 286, 431), at('名', 311, 431), at('男', 508, 431),
    at('申', 104, 410), at('請', 129, 410), at('人', 154, 410), at('女', 508, 389),
    at('氏', 123, 347), at('名', 160, 347), at('フリガナ', 194, 347, 8), at('国籍・', 385, 347), at('地域', 391, 326),
    at('住', 141, 305), at('所', 166, 305), at('配', 86, 284), at('自', 111, 284),
    at('電', 141, 263), at('話', 166, 263), at('自宅', 194, 263), at('携帯', 354, 263),
    at('偶', 86, 221), at('宅', 111, 221), at('同居者の有無', 135, 221, 8), at('□無', 194, 221), at('□有', 231, 221),
    at('□自己所有', 132, 200), at('□借家', 219, 200), at('家賃', 280, 200),
    at('会社名', 141, 179), at('職務内容', 391, 179), at('者', 86, 158), at('職', 111, 158),
    at('所在地', 141, 137), at('場', 111, 116), at('電', 141, 116), at('話', 166, 116), at('就職年月日', 314, 116),
  ];
  assert.equal(formLike(form), true);
  const lines = laidOut(form).split('\n');
  const col = (ch) => lines.find((l) => l.trimStart().startsWith(ch)).indexOf(ch);
  assert.equal(col('配'), col('偶'), 'the side label reads down one column');
  assert.equal(col('偶'), col('者'));
  assert.ok(lines.findIndex((l) => l.includes('住')) < lines.findIndex((l) => l.includes('配')) + 1, 'the spouse block begins at its address');
  assert.match(lines.find((l) => l.includes('偶')), /^\s*偶\s+宅\s+同居者の有無 □無 □有$/, 'beside the rows it names');
  assert.match(lines.find((l) => l.includes('申')), /申\s+請\s+人/, "the applicant's block keeps its own label");
  assert.ok(lines.findIndex((l) => l.includes('申')) < lines.findIndex((l) => l.includes('配')), 'the applicant is above the spouse');
  // Printed twice over (a bold made by printing again): once.
  assert.equal(laidOut([at('円', 391, 200), at('円', 391.2, 200)]), '円');

  // Prose stored a character at a time: the characters touch, nothing is a label.
  const prose = [];
  ['この質問書は申請の審査のために答えていただくものであり重要な参考資料となります', '回答に当たっては各質問について該当するものにチェックしてください', 'その他記入部分についてはできるだけ具体的にかつ詳しく記載してください', '事実に反する記入をしたことが判明した場合には不利益な扱いを受けます']
    .forEach((line, row) => [...line].forEach((ch, k) => prose.push(at(ch, 77 + k * 12, 700 - row * 21))));
  assert.equal(formLike(prose), false, 'Japanese prose a character at a time is read as before');
  // Two columns of prose read in stored order, never across.
  const columns = [];
  for (let row = 0; row < 30; row++) { columns.push(at('The tenant pays rent monthly in advance', 72, 700 - row * 14, 10), at('Repairs are the landlord responsibility', 320, 700 - row * 14, 10)); }
  assert.equal(formLike(columns), false);
  assert.equal(formLike([at('□ Yes', 72, 700), at('□ No', 140, 700), at('□ Not sure', 200, 700)]), true, 'boxes to tick make a form');
});

test("the fonts an office file asks for are told, but not the ones the sandbox has twins of, and a Mac's own are found", async () => {
  const { fontNames, macFonts } = require("../lib/documents");
  const AdmZip = require("adm-zip"), zip = new AdmZip();
  zip.addFile("word/document.xml", Buffer.from('<w:document><w:lang w:eastAsia="en-US"/><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:rFonts w:ascii="Calibri" w:eastAsia="Hiragino Sans"/></w:document>'));
  zip.addFile("word/theme/theme1.xml", Buffer.from('<a:latin typeface="Cambria"/><a:font script="Thai" typeface="Angsana New"/><a:latin typeface="+mn-lt"/>'));
  const file = zip.toBuffer();
  assert.deepEqual(fontNames(file, "docx"), ["Georgia", "Hiragino Sans"]);
  assert.deepEqual(fontNames(Buffer.from("{\\rtf1{\\fonttbl{\\f0\\fswiss\\fcharset0 Avenir Next;}{\\f1 Arial;}}"), "rtf"), ["Avenir Next"]);
  if (process.platform === "darwin") assert.ok((await macFonts(file, "docx")).some((f) => f.ext === "ttf" && f.buffer.length > 1000));
  else assert.deepEqual(await macFonts(file, "docx"), []);
});
