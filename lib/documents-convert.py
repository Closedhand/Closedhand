# Sent to Closedhand's sandbox computer in front of lib/documents-sandbox.py:
# one kind of file turned into another. LibreOffice, in the sandbox image,
# does office files, the browser prints web pages, Pillow does pictures and
# PyAV sound and video. Whatever is made is measured against what it was made
# from, so what moved or went missing is said rather than left to be noticed.
import base64, collections, glob, html, io, os, re, shutil, subprocess, sys, tempfile, time, zipfile

FAMILIES = {
    "writer": "docx doc docm dotx dot odt ott fodt sxw rtf wpd wps abw pages fb2 lwp hwp",
    "calc": "xlsx xls xlsm xlsb xltx ods ots fods sxc numbers",
    "impress": "pptx ppt pptm ppsx pps potx odp otp fodp sxi key",
    "draw": "odg otg fodg vsd vsdx pub cdr wmf emf",
    "csv": "csv tsv", "pdf": "pdf", "html": "html htm xhtml", "text": "txt text log", "markdown": "md markdown", "epub": "epub", "svg": "svg",
    "picture": "png jpg jpeg webp gif bmp tif tiff heic heif avif ico jp2",
    "sound": "mp3 m4a aac wav ogg oga opus flac wma amr aif aiff",
    "video": "mp4 mov m4v webm mkv avi wmv 3gp mpg mpeg flv",
}
FAMILY = {ext: f for f, exts in FAMILIES.items() for ext in exts.split()}
SPOKEN = {"word": "docx", "excel": "xlsx", "powerpoint": "pptx", "jpeg": "jpg", "tif": "tiff", "htm": "html", "text": "txt", "markdown": "md", "aif": "aiff"}
# What LibreOffice calls each kind it writes.
WRITES = {
    "docx": "MS Word 2007 XML", "doc": "MS Word 97", "odt": "writer8", "rtf": "Rich Text Format", "epub": "EPUB",
    "xlsx": "Calc MS Excel 2007 XML", "xls": "MS Excel 97", "ods": "calc8",
    "pptx": "Impress MS PowerPoint 2007 XML", "ppt": "MS PowerPoint 97", "odp": "impress8",
}
DOCUMENTS, SHEETS, SLIDES = ("docx", "doc", "odt", "rtf"), ("xlsx", "xls", "ods"), ("pptx", "ppt", "odp")
PICTURES = {"png": "PNG", "jpg": "JPEG", "webp": "WEBP", "gif": "GIF", "bmp": "BMP", "tiff": "TIFF", "ico": "ICO", "avif": "AVIF"}
SOUNDS = {"mp3": "libmp3lame", "m4a": "aac", "aac": "aac", "wav": "pcm_s16le", "aiff": "pcm_s16be", "opus": "libopus", "ogg": "libopus", "flac": "flac"}
FILMS = {"mp4": ("libx264", "aac"), "mov": ("libx264", "aac"), "m4v": ("libx264", "aac"), "mkv": ("libx264", "aac"), "webm": ("libvpx", "libopus")}
CAN_BE = ["pdf", "pictures", *DOCUMENTS, "epub", "html", "md", "txt", *SHEETS, "csv", *SLIDES, *PICTURES, *SOUNDS, *FILMS]
BEGAN, SECONDS = time.time(), 105  # inside the two minutes the bot waits for a job


def left():
    return max(1, SECONDS - (time.time() - BEGAN))


def ext_of(path):
    return os.path.splitext(path)[1].lower().lstrip(".")


def family(path):
    return FAMILY.get(ext_of(path), "unknown")


# ---- LibreOffice ----

# A file someone sent runs no macro here and fetches nothing: no picture from a
# website, no other file on this computer, and every request goes nowhere.
OFFICE_SETTINGS = """<?xml version="1.0" encoding="UTF-8"?>
<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">%s</oor:items>"""
OFFICE_SAFE = [
    ("Office.Common/Security/Scripting", "MacroSecurityLevel", "3"), ("Office.Common/Security/Scripting", "DisableMacrosExecution", "true"),
    ("Office.Common/Security/Scripting", "BlockUntrustedRefererLinks", "true"),
    ("Office.Calc/Content/Update", "Link", "2"), ("Office.Writer/Content/Update", "Link", "2"),
    ("Inet/Settings", "ooInetProxyType", "2"), ("Inet/Settings", "ooInetHTTPProxyName", "127.0.0.1"), ("Inet/Settings", "ooInetHTTPProxyPort", "9"),
    ("Inet/Settings", "ooInetHTTPSProxyName", "127.0.0.1"), ("Inet/Settings", "ooInetHTTPSProxyPort", "9"), ("Inet/Settings", "ooInetNoProxy", ""),
]


def office(path, to, reads=None, options=""):
    """The files LibreOffice makes of `path`, in a folder of their own."""
    program = shutil.which("soffice") or shutil.which("libreoffice")
    if not program:
        raise Said("The sandbox computer is an older one that can't convert this. It is updated with Closedhand: update Closedhand, then ask again.")
    made, home = tempfile.mkdtemp(prefix="made-", dir=os.path.dirname(path)), os.path.join(tempfile.gettempdir(), f"closedhand-office-{os.getpid()}")
    if not os.path.isdir(home):
        os.makedirs(os.path.join(home, "user"))
        with open(os.path.join(home, "user", "registrymodifications.xcu"), "w", encoding="utf-8") as f:
            f.write(OFFICE_SETTINGS % "".join(f'<item oor:path="/org.openoffice.{p}"><prop oor:name="{n}" oor:op="fuse"><value>{v}</value></prop></item>' for p, n, v in OFFICE_SAFE))
    name = WRITES.get(to, options and options.split(":")[0])
    asked = to + (f":{name}" if name else "") + (options[len(name or ""):] if options else "")
    env = {**os.environ, "http_proxy": "http://127.0.0.1:9", "https_proxy": "http://127.0.0.1:9", "no_proxy": ""}
    try:
        done = subprocess.run([program, f"-env:UserInstallation=file://{home}", "--headless", "--norestore", "--nolockcheck", *([f"--infilter={reads}"] if reads else []),
                               "--convert-to", asked, "--outdir", made, path], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=left(), env=env)
    except subprocess.TimeoutExpired:
        raise Said(f"{os.path.basename(path)} took too long to convert. Fewer pages at a time may do.")
    files = [os.path.join(made, f) for f in sorted(os.listdir(made))]
    if not files or not all(os.path.getsize(f) for f in files[:1]):
        print(done.stdout.decode("utf-8", "replace")[-300:], file=sys.stderr)
        raise Said(f"{os.path.basename(path)} could not be opened to convert it. It may be damaged, locked with a password, or not the kind of file its name says.")
    return files


def modern(path):
    """An office file as the .docx, .xlsx or .pptx the other jobs work on."""
    to = {"writer": "docx", "calc": "xlsx", "impress": "pptx"}.get(family(path))
    return path if not to or ext_of(path) in (to, "xlsm") else office(path, to)[0]


def fitted(path):
    """A workbook whose sheets print the way a person would set them: as wide
    as the page, sideways when wide. One with its own fit or scale keeps it."""
    out = os.path.join(tempfile.mkdtemp(prefix="fitted-", dir=os.path.dirname(path)), os.path.basename(path))
    with zipfile.ZipFile(path) as z, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as w:
        for item in z.infolist():
            data = z.read(item)
            if re.fullmatch(r"xl/worksheets/[^/]+\.xml", item.filename):
                data = fitted_sheet(data.decode("utf-8", "replace")).encode("utf-8")
            w.writestr(item, data)
    return out


def fitted_sheet(x):
    setup = re.search(r"<pageSetup\b[^>]*/>", x)
    said = dict(re.findall(r'([\w:]+)="([^"]*)"', setup.group())) if setup else {}
    if re.search(r'fitToPage="(1|true)"', x) or said.get("scale", "100") != "100" or "<colBreaks" in x:
        return x
    body = x.find("</sheetData>") if "</sheetData>" in x else 0
    if body < 0:
        return x
    last, columns = re.search(r'<dimension ref="[A-Z]+\d+:([A-Z]+)\d+"', x), 0
    for ch in (last.group(1) if last else ""):
        columns = columns * 26 + ord(ch) - 64
    width = columns * 9
    for c in re.findall(r"<col\b[^>]*/>", x):
        a = dict(re.findall(r'(\w+)="([^"]*)"', c))
        width += (min(int(a["max"]), columns) - int(a["min"]) + 1) * (float(a.get("width", 9)) - 9) if int(a["min"]) <= columns else 0
    said = {**said, "paperSize": said.get("paperSize", "9"), "fitToWidth": "1", "fitToHeight": "0", "orientation": "landscape" if width > 95 else said.get("orientation", "portrait")}
    said.pop("scale", None)
    page = "<pageSetup " + " ".join(f'{k}="{v}"' for k, v in said.items()) + "/>"
    if setup:
        x = x.replace(setup.group(), page, 1)
    else:
        margins = re.search(r"<pageMargins\b[^>]*/>", x)
        at = margins.end() if margins else body + re.search(r"<(headerFooter|rowBreaks|drawing|legacyDrawing|oleObjects|controls|tableParts|extLst)\b|</worksheet>", x[body:]).start()
        x = x[:at] + ("" if margins else '<pageMargins left="0.5" right="0.5" top="0.6" bottom="0.6" header="0.3" footer="0.3"/>') + page + x[at:]
    if "<pageSetUpPr" in x:
        return re.sub(r'<pageSetUpPr\b((?:\s+(?!fitToPage)\w+="[^"]*")*)(?:\s+fitToPage="[^"]*")?', r'<pageSetUpPr\1 fitToPage="1"', x, count=1)
    fit = '<pageSetUpPr fitToPage="1"/>'
    if re.search(r"<sheetPr\b[^>]*/>", x):
        return re.sub(r"<sheetPr\b([^>]*)/>", rf"<sheetPr\1>{fit}</sheetPr>", x, count=1)
    if "</sheetPr>" in x:
        return x.replace("</sheetPr>", fit + "</sheetPr>", 1)
    return re.sub(r"(<worksheet\b[^>]*>)", rf"\1<sheetPr>{fit}</sheetPr>", x, count=1)


def sheets_page(path):
    """A workbook or CSV as a page: each sheet a heading and its table."""
    from bs4 import BeautifulSoup
    files = office(path, "html", comma(path) if family(path) == "csv" else None, "HTML (StarCalc)")
    soup, parts, wide = BeautifulSoup(read_text(next(f for f in files if f.endswith(".html"))), "lxml"), [], 0
    for table in soup.find_all("table"):
        name = table.find_previous("em")
        for im in table.find_all("img"):  # a chart comes as a picture beside it
            src = os.path.join(os.path.dirname(files[0]), os.path.basename(im.get("src") or "-"))
            if os.path.isfile(src):
                with open(src, "rb") as f:
                    im["src"] = f"data:image/{ext_of(src).replace('jpg', 'jpeg')};base64," + base64.b64encode(f.read()).decode()
            else:
                im.decompose()
        rows = table.find_all("tr")
        filled = [bool(r.get_text(strip=True) or r.find("img")) for r in rows]
        for i, r in enumerate(rows):
            if not filled[i] and (not any(filled[i:]) or (i and not filled[i - 1])):
                r.decompose()
        for t in table.find_all("colgroup"):
            t.decompose()
        for c in table.find_all("td"):
            wide = max(wide, len(c.find_previous_siblings("td")) + 1)
            for a in ("width", "height"):
                c.attrs.pop(a, None)
        table["border"], table["width"], table["style"] = "1", "100%", "border-collapse:collapse"
        if any(filled):
            parts.append((f"<h2>{html.escape(name.get_text())}</h2>" if name else "") + str(table))
    return ("<style>@page{size:29.7cm 21cm;margin:1.5cm}</style>" if wide > 7 else "") + "".join(parts)


# Fonts with a free twin in the sandbox image, as wide as they are, so that
# lines break where they did; and LibreOffice has its own of the signs.
STAND_INS = {"calibri", "cambria", "arial", "helvetica", "times new roman", "times", "courier new", "courier", "palatino", "palatino linotype", "book antiqua", "bookman old style",
             "century schoolbook", "itc avant garde gothic", "symbol", "wingdings", "wingdings 2", "wingdings 3", "webdings"}


def lent_fonts(folder):
    """Fonts the person's own computer has and this one lacks, sent along with
    a file that asks for them (lib/documents.js), used for this job alone."""
    if not glob.glob(os.path.join(glob.escape(folder), "*.fonts", "*")):
        return
    conf = os.path.join(folder, "fonts.conf")
    with open(conf, "w", encoding="utf-8") as f:
        f.write('<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include ignore_missing="yes">/etc/fonts/fonts.conf</include>'
                + "".join(f"<dir>{html.escape(d)}</dir>" for d in glob.glob(os.path.join(glob.escape(folder), "*.fonts"))) + f"<cachedir>{html.escape(os.path.join(folder, 'fonts-seen'))}</cachedir></fontconfig>")
    os.environ["FONTCONFIG_FILE"] = conf


def fonts_asked(path):
    """The fonts an office file's words are set in, most used first."""
    asked, x = collections.Counter(), {}
    with zipfile.ZipFile(path) as z:
        for n in z.namelist():
            if re.fullmatch(r"(word/(document|styles|header\d*|footer\d*|theme/theme1)|ppt/(slides/slide\d+|theme/theme1))\.xml", n):
                x[n] = re.sub(r"<w:lang\b[^>]*>", "", z.read(n).decode("utf-8", "replace"))
    theme = next((v for n, v in x.items() if "/theme/" in n), "")
    own = {k: m[1] for k in ("major", "minor") if (m := re.search(rf'<a:{k}Font>\s*<a:latin typeface="([^"]+)"', theme))}
    pages = "".join(v for n, v in x.items() if "/theme/" not in n and not n.endswith("styles.xml"))
    # Of the styles a file lists, only the ones its words use.
    used = set(re.findall(r'<w:[prt](?:bl)?Style w:val="([^"]+)"', pages))
    for style in re.findall(r"<w:docDefaults>.*?</w:docDefaults>|<w:style\b.*?</w:style>", x.get("word/styles.xml", ""), re.S):
        if style.startswith("<w:docDefaults") or 'w:default="1"' in style or any(f'w:styleId="{u}"' in style for u in used):
            pages += style
    asked.update(html.unescape(f) for f in re.findall(r'(?:w:ascii|w:eastAsia|<a:(?:latin|ea)\b[^>]*?\btypeface)="([^"+][^"]*)"', pages))
    asked.update(own[k] for k in re.findall(r'w:asciiTheme="(major|minor)', pages) if k in own)
    if path.lower().endswith(("pptx", "pptm")):
        asked.update(own.values())
    return [f for f, _ in asked.most_common()]


def missing_fonts(path):
    """Fonts the pages ask for that aren't here and have no twin that is."""
    if ext_of(path) not in ("docx", "pptx", "docm", "pptm"):
        return []
    try:
        here = subprocess.run(["fc-list", ":", "family"], stdout=subprocess.PIPE, timeout=10).stdout.decode("utf-8", "replace").lower()
    except (OSError, subprocess.TimeoutExpired):
        return []
    here = {f.strip() for line in here.splitlines() for f in line.split(",")}
    return [f for f in fonts_asked(path) if f.lower() not in here and f.lower() not in STAND_INS][:4]


# ---- What a PDF says, and where on the page ----

def pdf_rows(path):
    """Each page as rows from top to bottom: {"cells", "table", "size", "top",
    "soft"}. A table's rows (documents-rebuild.py finds them) say which one they
    are in and hold a cell for each of its columns; a line outside one holds its
    runs of words, each under the ones it stands under."""
    import pypdfium2
    doc = pypdfium2.PdfDocument(path)
    try:
        scans = scanned_pages(doc, read_of(path))
        for n, page in enumerate(doc):
            letters, shapes = letters_on(page), {"across": [], "down": [], "grounds": []}
            if len(letters) < 20 and n in scans:
                letters, dark = scans[n]
                shapes["across"], shapes["down"] = rules_seen(dark, page.get_width())
                ruled, loose = grids(shapes)
                for t in ruled:
                    whole_grid(t, lines_from(letters))
            else:
                shapes = shapes_on(page)
                ruled, loose = grids(shapes)
            held = lambda t: (t["cols"][0], t["rows"][0], t["cols"][-1], t["rows"][-1])
            free = lines_from([c for c in letters if not any(within(c, held(t), 0) for t in ruled)])
            tables, out = ruled + plain_tables(free, loose, shapes["grounds"]), []
            for k, t in enumerate(tables):
                got = [[""] * (len(t["cols"]) - 1) for _ in t["rows"][1:]]
                size = 0
                for cell in tabled(t, [c for c in letters if within(c, held(t), 0)], shapes["grounds"])["cells"]:
                    got[cell["at"][0]][cell["at"][1]] = running(cell["lines"])
                    size = max([size] + [x["size"] for x in cell["lines"]])
                used = [c for c in range(len(t["cols"]) - 1) if any(r[c] for r in got)]
                out += [{"cells": [r[c] for c in used], "table": k, "size": size, "top": y, "soft": False} for y, r in zip(t["rows"], got) if any(r)]
            free = lines_from([c for c in letters if not any(within(c, held(t), 0) for t in tables)])
            columns = columns_of(free)
            for x in free:
                cells = [""] * max(1, len(columns))
                for run in x["spans"]:
                    under = [i for i, c in enumerate(columns) if c[0] - 1 <= run["l"] and (run["r"] <= c[1] + 1 or len(x["spans"]) > 1 and run["l"] <= c[1] + 1)]
                    at = under[-1] if under else 0
                    cells[at] = (cells[at] + " " + said_by(run["letters"])).strip()
                out.append({"cells": cells, "table": None, "size": x["size"], "top": x["base"], "soft": bool(x["spans"][-1]["letters"][-1].get("soft"))})
            yield sorted(out, key=lambda r: r["top"])
    finally:
        doc.close()


def running(lines):
    """Lines as one piece of writing, a word parted at a line's end whole again."""
    return "".join(line_words(x)[:-1] if x["spans"][-1]["letters"][-1].get("soft") else line_words(x) + " " for x in lines).strip()


NO_WORDS = "This is a picture, and no words could be read in it to take out. A sharper or straighter scan may do."


def columns_of(lines):
    """Runs that stand over one another down the page are a column."""
    columns = []
    for l, r in sorted((r["l"], r["r"]) for x in lines if len(x["spans"]) > 1 for r in x["spans"]):
        if columns and l < columns[-1][1] - 1:
            columns[-1][1] = max(columns[-1][1], r)
        else:
            columns.append([l, r])
    return columns


def pdf_words(path):
    """The PDF as running text with its headings and tables, for a kind with
    no pages."""
    pages = list(pdf_rows(path))
    if not any(pages):
        raise Said(NO_WORDS)
    sizes = collections.Counter()
    for rows in pages:
        for x in rows:
            sizes[round(x["size"])] += sum(map(len, x["cells"]))
    usual, out = sizes.most_common(1)[0][0], []
    for rows in pages:
        before = None
        for x in rows:
            if x["table"] is not None or sum(map(bool, x["cells"])) > 1:
                if not before or before[1] != ("table", x["table"]):
                    out.append(["table", ""])
                out[-1][1] += "<tr>" + "".join(f"<td>{html.escape(c)}</td>" for c in x["cells"]) + "</tr>"
                before = (x["top"], ("table", x["table"]), False)
                continue
            words, tag = html.escape("".join(x["cells"])), "h2" if x["size"] > usual * 1.25 else "p"
            marked = re.match(r"(?:[" + re.escape(BULLETS) + r"]|\(?\w{1,3}[.)])\s", "".join(x["cells"]))  # an item of a list
            if before and tag == before[1] and not marked and x["top"] - before[0] < x["size"] * 1.75:
                out[-1][1] = out[-1][1][:-1] + words if before[2] else out[-1][1] + " " + words
            else:
                out.append([tag, words])
            before = (x["top"], tag, x["soft"])
    return "".join(f"<{t}>{w}</{t}>" for t, w in out)


def as_value(words):
    """A number as a number, with how it was written; anything else as it is."""
    m = re.fullmatch(r"(\()?\s*([-−+]?)\s*([£$€¥]?)\s*([-−]?)(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\s*(%?)(\))?", words)
    if not m or (len(m[5]) > 1 and m[5][0] == "0" and "," not in m[5]) or len(m[5]) > 15 or bool(m[1]) != bool(m[8]):
        return words, None
    n = float(m[5].replace(",", "") + (m[6] or "")) * (-1 if m[1] or m[2] in ("-", "−") and m[2] or m[4] else 1)
    places = len(m[6]) - 1 if m[6] else 0
    n = n / 100 if m[7] else n if places else int(n)
    return n, (f'"{m[3]}"' if m[3] else "") + ("#,##0" if "," in m[5] or m[3] else "0") + ("." + "0" * places if places else "") + ("%" if m[7] else "")


def pdf_sheet(path, out):
    """The PDF's tables as cells, one sheet a page."""
    import openpyxl
    from openpyxl.styles import Alignment, Font
    from openpyxl.utils import get_column_letter
    book, any_words, tables = openpyxl.Workbook(), False, 0
    book.remove(book.active)
    for number, rows in enumerate(pdf_rows(path), 1):
        any_words = any_words or bool(rows)
        ws, widths, before = book.create_sheet(f"Page {number}"), collections.Counter(), None
        for at, x in enumerate(rows, 1):
            several, several_forms = sum(map(bool, x["cells"])) > 1, []
            tables += several
            for k, words in enumerate(x["cells"], 1):
                if not words:
                    continue
                cell = ws.cell(at, k)
                cell.value, form = as_value(words)
                several_forms.append(form)
                if form:
                    cell.number_format = form
                elif cell.value.startswith("="):
                    cell.data_type = "s"
                if several:
                    widths[k] = max(widths[k], min(60, len(words) + 2))
                    if len(words) > 58:
                        cell.alignment = Alignment(wrap_text=True, vertical="top")
            # A table's first row, when it is all words, is its headings.
            if x["table"] is not None and x["table"] != before and all(x["cells"]) and not any(several_forms):
                for c in ws[at]:
                    c.font = Font(bold=True)
            before = x["table"]
        for k, w in widths.items():
            ws.column_dimensions[get_column_letter(k)].width = max(9, w)
    if not any_words:
        raise Said(NO_WORDS)
    book.save(out)
    return "Its columns are worked out from where the words stand on the page: check that each figure is under its own heading." if tables else "No table was found in it, so each line is a row."


# ---- Web pages, ebooks and plain text, as one page of HTML ----

def page_of(path):
    """The file as HTML that needs nothing from anywhere else."""
    kind = family(path)
    if kind == "epub":
        return epub_html(path)
    with open(path, "rb") as f:
        raw = f.read()
    try:
        body = raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8-sig")
    except UnicodeDecodeError:
        import chardet
        body = raw.decode(chardet.detect(raw[:200000])["encoding"] or "latin-1", "replace")
    if kind == "text":
        return "".join(f"<p style='margin:0;white-space:pre-wrap'>{html.escape(line) or '<br>'}</p>" for line in body.splitlines())
    if kind == "markdown":
        import markdown
        return markdown.markdown(body, extensions=["extra", "sane_lists", "nl2br"])
    return body


def epub_html(path):
    from bs4 import BeautifulSoup
    from urllib.parse import unquote
    import posixpath
    with zipfile.ZipFile(path) as z:
        names = set(z.namelist())
        try:
            root = BeautifulSoup(z.read("META-INF/container.xml"), "xml").find("rootfile")["full-path"]
            book = BeautifulSoup(z.read(root), "xml")
        except (KeyError, TypeError):
            raise Said(f"{os.path.basename(path)} is not an ebook that can be opened.")
        if "META-INF/encryption.xml" in names and b"EncryptedKey" in z.read("META-INF/encryption.xml"):
            raise Said(f"{os.path.basename(path)} is locked by the shop it was bought from, so it can't be converted.")
        base, items, parts = posixpath.dirname(root), {i.get("id"): i for i in book.find_all("item")}, []
        for ref in book.find_all("itemref"):
            item = items.get(ref.get("idref"))
            at = posixpath.normpath(posixpath.join(base, unquote(item["href"]))) if item else None
            if at not in names:
                continue
            page = BeautifulSoup(z.read(at), "lxml")
            for t in page.find_all(["script", "iframe", "object"]):
                t.decompose()
            for im in page.find_all(["img", "image"]):
                key = next((k for k in ("src", "xlink:href", "href") if im.get(k)), None)
                src = posixpath.normpath(posixpath.join(posixpath.dirname(at), unquote(im[key]))) if key else None
                if src in names:
                    kind = {"jpg": "jpeg", "svg": "svg+xml"}.get(ext_of(src), ext_of(src))
                    im[key] = f"data:image/{kind};base64," + base64.b64encode(z.read(src)).decode()
            if page.body:
                parts.append(f'<div style="break-before:{"page" if parts else "auto"}">{page.body.decode_contents()}</div>')
    if not parts:
        raise Said(f"{os.path.basename(path)} has no pages in it.")
    return "".join(parts)


# ---- Pictures, sound and video ----

def open_picture(path):
    from PIL import Image, ImageOps
    if family(path) == "svg":
        path = svg_picture(path)
    elif ext_of(path) in ("heic", "heif"):
        import pi_heif
        pi_heif.register_heif_opener()
    try:
        return ImageOps.exif_transpose(Image.open(path))
    except Image.UnidentifiedImageError:
        raise Said(f"{os.path.basename(path)} is not a picture that can be opened. It may be damaged.")


def svg_picture(path):
    with open(path, "rb") as f:
        raw = f.read()
    head = re.search(rb"<svg\b[^>]*>", raw)
    if not head:
        raise Said(f"{os.path.basename(path)} is not a drawing that can be opened.")
    box = re.search(rb'viewBox="\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)', head.group())
    w, h = (float(box[1]), float(box[2])) if box else [float((re.search(rb'\b' + k + rb'="([\d.]+)', head.group()) or [0, 600])[1]) for k in (b"width", b"height")]
    grow = 1600 / max(w, h, 1)
    w, h = max(1, round(w * grow)), max(1, round(h * grow))
    out = path + ".png"
    print_html(f'<style>html,body{{margin:0;background:transparent}}img{{display:block;width:{w}px;height:{h}px}}</style><img src="data:image/svg+xml;base64,{base64.b64encode(raw).decode()}">', out,
               [f"--screenshot={out}", f"--window-size={w},{h}", "--default-background-color=00000000", "--hide-scrollbars"])
    from PIL import Image
    Image.open(out).crop((0, 0, w, h)).save(out)
    return out


def on_white(im):
    from PIL import Image
    im = im.convert("RGBA")
    paper = Image.new("RGB", im.size, "white")
    paper.paste(im, mask=im.split()[3])
    return paper


def save_picture(im, out):
    to = ext_of(out)
    keep = {k: im.info[k] for k in ("icc_profile",) if im.info.get(k)}
    if to in ("jpg", "bmp") and im.mode not in ("RGB", "L"):
        im = on_white(im)
    elif im.mode not in ("RGB", "RGBA", "L", "LA", "P"):
        im = im.convert("RGB")
    if to == "ico":
        im.thumbnail((256, 256))
    im.save(out, PICTURES[to], **({"quality": 92} if to in ("jpg", "webp") else {"quality": 80} if to == "avif" else {}), **(keep if to in ("jpg", "png", "webp", "tiff") else {}))


def sound_or_film(path, out):
    import av
    to, name = ext_of(out), os.path.basename(path)
    try:
        src = av.open(path)
    except av.FFmpegError:
        raise Said(f"{name} could not be opened. It may be damaged.")
    with src:
        sound = src.streams.audio[0] if src.streams.audio else None
        film = src.streams.video[0] if src.streams.video and family(out) != "sound" else None
        if to in SOUNDS and not sound:
            raise Said(f"{name} has no sound in it.")
        if to in FILMS and not film:
            raise Said(f"{name} has no picture, only sound, so it can't be a video. It can be mp3, m4a or wav.")
        if to == "gif":
            return film_gif(src, film, out, name)
        # The same picture and sound in another wrapper: nothing is lost and it takes a moment.
        whole = to in ("mp4", "mov", "m4v", "mkv") and film.codec_context.name in ("h264", "hevc") and (not sound or sound.codec_context.name in ("aac", "mp3"))
        with av.open(out, "w", **({"options": {"movflags": "+faststart"}} if to in ("mp4", "mov", "m4v") else {})) as dst:
            if whole:
                pairs = {s.index: dst.add_stream_from_template(s) for s in (film, sound) if s}
                for packet in src.demux(*[s for s in (film, sound) if s]):
                    if packet.dts is not None:
                        packet.stream = pairs[packet.stream.index]
                        dst.mux(packet)
                return None
            vs, as_ = None, None
            if sound:
                codec = SOUNDS.get(to) or FILMS[to][1]
                as_ = dst.add_stream(codec, rate=48000 if codec == "libopus" else min(48000, sound.rate or 44100))
                if codec in ("libmp3lame", "aac", "libopus"):
                    as_.bit_rate = 192000 if to in SOUNDS else 128000
            for frame in src.decode(*[s for s in (film, sound) if s]):
                if left() < 8:
                    raise Said(f"{name} is too long to convert here.")
                if isinstance(frame, av.AudioFrame):
                    frame.pts = None
                    for p in as_.encode(frame):
                        dst.mux(p)
                    continue
                turn = (getattr(frame, "rotation", 0) or 0) % 360
                if vs is None:
                    w, h = (frame.height, frame.width) if turn in (90, 270) else (frame.width, frame.height)
                    vs = dst.add_stream(FILMS[to][0], rate=film.average_rate or 30)
                    vs.width, vs.height, vs.pix_fmt, vs.time_base = w - w % 2, h - h % 2, "yuv420p", film.time_base
                    vs.options = {"crf": "20", "preset": "veryfast"} if FILMS[to][0] == "libx264" else {"crf": "12", "b": "3M", "deadline": "realtime", "cpu-used": "5"}
                pts, base = frame.pts, frame.time_base
                if turn:
                    from PIL import Image
                    frame = av.VideoFrame.from_image(frame.to_image().rotate(turn, expand=True))
                frame = frame.reformat(vs.width, vs.height, "yuv420p")
                frame.pts, frame.time_base = pts, base
                for p in vs.encode(frame):
                    dst.mux(p)
            for s in (vs, as_):
                for p in s.encode(None) if s else []:
                    dst.mux(p)
    return None


def film_gif(src, film, out, name):
    frames, last, cut = [], -1, False
    for frame in src.decode(film):
        at = frame.time or 0
        if at - last < 0.095:
            continue
        if at > 20:
            cut = True
            break
        last, im = at, frame.to_image()
        turn = (getattr(frame, "rotation", 0) or 0) % 360
        im = im.rotate(turn, expand=True) if turn else im
        im.thumbnail((480, 480))
        frames.append(im)
    if not frames:
        raise Said(f"{name} has no picture in it.")
    frames[0].save(out, "GIF", save_all=True, append_images=frames[1:], duration=100, loop=0)
    return "A GIF holds the first 20 seconds only, with no sound." if cut else "A GIF has no sound."


# ---- What came through ----

def words_in(path):
    import pypdfium2
    doc = pypdfium2.PdfDocument(path)
    try:
        # A word parted at the end of a line is one word.
        said = re.sub(r"[\ufffe\x02]\s*", "", " ".join(p.get_textpage().get_text_bounded() for p in doc))
        pages = len(doc)
    finally:
        doc.close()
    return pages, words_of(said)


def words_of(said):
    return collections.Counter(re.findall(r"[぀-ヿ㐀-鿿가-힯]|[^\W_぀-ヿ㐀-鿿가-힯]+", said.lower()))


def came_through(before, after, pages_matter=True):
    """What the pages say the change lost or moved, both files as PDFs."""
    (was, words), (now, kept) = words_in(before), words_in(after)
    # Letters close together can be read as one word in one file and as two in the other.
    run = "".join(kept.elements()) if words - kept else ""
    notes, lost = [], collections.Counter({w: n for w, n in (words - kept).items() if len(w) < 6 or w not in run})
    if sum(lost.values()) > max(2, sum(words.values()) * 0.02):
        some = ", ".join(f'"{w}"' for w, _ in lost.most_common(6))
        notes.append(f"{sum(lost.values())} of its {sum(words.values())} words did not come through as they were, among them {some}: look for them before it is used.")
    if pages_matter and was != now:
        notes.append(f"It was {was} page{'' if was == 1 else 's'} and is now {now}: see where the pages break.")
    elif pages_matter and not read_of(before):
        bare = [n for n, (a, b) in enumerate(zip(ink(before), ink(after)), 1) if a > 0.002 and b < a * 0.6]
        if bare:
            notes.append(f"Page {', '.join(map(str, bare))} looks emptier than it was, so something on it is missing or hidden. Don't send it before that is put right.")
    return notes


def ink(path):
    """How much of each of the first pages is anything but its background."""
    out = []
    for im in draw_pages(path, [1, 2, 3, 4, 5], wide=300):
        shades = im.convert("L").histogram()
        ground = shades.index(max(shades))
        out.append(sum(n for v, n in enumerate(shades) if abs(v - ground) > 40) / (im.width * im.height))
    return out


def pages_word_had(path, words):
    """How many pages Word itself last counted, when Word saved the file."""
    try:
        with zipfile.ZipFile(path) as z:
            x = z.read("docProps/app.xml").decode("utf-8", "replace")
    except (KeyError, zipfile.BadZipFile):
        return None
    n = re.search(r"<Pages>(\d+)</Pages>", x)
    said, now = re.search(r"<Words>(\d+)</Words>", x), sum(words.values())
    # Another program can leave Word's old count in the file: only a count whose words agree is Word's own.
    return int(n[1]) if n and said and "<Application>Microsoft" in x and now * 0.6 < int(said[1]) < now * 1.4 else None


# ---- From one to another ----

APPLE = "pages numbers key".split()


def drawn(path):
    """An Apple file as the Mac itself draws it, sent along with the file
    (lib/documents.js), as one PDF. None when it was not sent."""
    parts = sorted(glob.glob(glob.escape(path) + ".drawn/*.pdf"))
    if not parts:
        return None
    out = path + ".drawn.pdf"
    if not os.path.exists(out):
        import pypdf
        whole = pypdf.PdfWriter()
        for p in parts:
            whole.append(p)
        whole.write(out)
    return out


def moved(before, after):
    """The share of the words on the first two pages that sit somewhere else."""
    import pypdfium2
    def where(path):
        doc, at = pypdfium2.PdfDocument(path), {}
        for n in range(min(2, len(doc))):
            page = doc[n]
            w, h = page.get_size()
            text = page.get_textpage()
            said = text.get_text_range()
            for m in re.finditer(r"\w{2,}", said):
                try:
                    x, _, _, y = text.get_charbox(m.start())
                except Exception:
                    continue
                at.setdefault(m[0].lower(), []).append((n, x / w, y / h))
        return at
    was, now = where(before), where(after)
    once = [k for k, v in was.items() if len(v) == 1 and len(now.get(k, [])) == 1]
    if len(once) < 5:
        return 0
    return sum(was[k][0][0] != now[k][0][0] or abs(was[k][0][1] - now[k][0][1]) > 0.05 or abs(was[k][0][2] - now[k][0][2]) > 0.05 for k in once) / len(once)


def apple_as(path, to):
    """An Apple file as an editable one, or None when it comes out so unlike
    its own pages that those, placed as they are, are the better file."""
    before = drawn(path)
    if not before:
        return office(path, to)
    try:
        made = office(path, to)
        after = office(made[0], "pdf")[0]
    except Said:
        return None
    (was, words), (now, kept) = words_in(before), words_in(after)
    gone = sum((words - kept).values()) > max(2, sum(words.values()) * 0.02)
    return None if gone or was != now or moved(before, after) > 0.15 else made


def office_pdf(path):
    """An office file as a PDF, and what to say about it."""
    notes, kind = [], family(path)
    if ext_of(path) in APPLE:
        if drawn(path):
            return drawn(path), notes
        notes.append("Only a Mac draws Apple's own files exactly. This was read by another program: things may have moved, and a Numbers file's charts are missing. A PDF exported from it, or made by a Closedhand on a Mac, is exact.")
    src = fitted(modern(path)) if kind == "calc" else path
    out = office(src, "pdf")[0]
    fonts = missing_fonts(path)
    if fonts:
        notes.append(f"The font{'s' if len(fonts) > 1 else ''} {', '.join(fonts)} {'are' if len(fonts) > 1 else 'is'} not on this computer, so a close one stands in and lines may break in other places.")
    now, words = words_in(out)
    had = pages_word_had(path, words) if ext_of(path) in ("docx", "docm") else None
    if had and had != now:
        notes.append(f"Word last counted {had} page{'' if had == 1 else 's'} and this has {now}: see where the pages break.")
    return out, notes


# How plain notes, Markdown, ebooks and a PDF's words are set in a new document.
SET = "<style>body,h1,h2,h3,h4{font-family:Calibri,Carlito,sans-serif;}body{font-size:11pt}td,th{border:0.5pt solid #999;padding:2pt 5pt}table{border-collapse:collapse}</style>"


def html_file(markup, folder):
    if not re.search(r"(?i)<style|font-family", markup):
        markup = SET + markup.replace("<table>", '<table border="1" style="border-collapse:collapse">')
    out = os.path.join(tempfile.mkdtemp(prefix="page-", dir=folder), "page.html")
    with open(out, "w", encoding="utf-8") as f:
        f.write('<!doctype html><html><head><meta charset="utf-8"><title></title></head><body>' + re.sub(r"(?is)<script\b.*?</script>|<!doctype[^>]*>", "", markup) + "</body></html>")
    return out


def convert(path, to, folder):
    """The files `path` becomes, as `to`. Returns (files, notes, a PDF of how
    it looked before or None). A PDF itself, and pictures of pages, are made
    by the caller, which also joins, keeps and turns pages."""
    kind = family(path)
    if kind == "picture" and read_of(path) and to not in PICTURES and to not in SLIDES:
        page = os.path.join(tempfile.mkdtemp(prefix="page-", dir=folder), "page.pdf")
        to_pdf(path, page)
        shutil.copyfile(path + ".read.json", page + ".read.json")
        path, kind = page, "pdf"
    if to in PICTURES and kind in ("picture", "svg"):
        out = os.path.join(tempfile.mkdtemp(prefix="made-", dir=folder), f"picture.{to}")
        save_picture(open_picture(path), out)
        return [out], [], None
    if kind in ("sound", "video") or (ext_of(path) == "gif" and to in FILMS):
        if to not in SOUNDS and to not in FILMS and to != "gif":
            raise Said(f"{os.path.basename(path)} is {'sound' if kind == 'sound' else 'a video'}, so it can't become .{to}.")
        out = os.path.join(tempfile.mkdtemp(prefix="made-", dir=folder), f"made.{to}")
        note = sound_or_film(path, out)
        return [out], [note] if note else [], None
    if to in SOUNDS or to in FILMS:
        raise Said(f"{os.path.basename(path)} has no sound or video in it, so it can't become .{to}.")

    if to in SHEETS or to == "csv":
        notes = []
        if kind in ("calc", "csv"):
            src = path
            if ext_of(path) in APPLE:
                notes.append("Each table is a sheet of its own. Charts, pictures and words outside the tables are not in it: a PDF has them all.")
        elif kind == "pdf" or kind in ("impress", "draw"):
            src = os.path.join(tempfile.mkdtemp(prefix="cells-", dir=folder), "cells.xlsx")
            notes.append(pdf_sheet(path if kind == "pdf" else office_pdf(path)[0], src))
            if kind == "pdf" and read_of(path):
                notes.append("Its words and figures were read from a picture, which can get one wrong: check the amounts against it.")
        elif kind == "picture" or kind == "svg":
            raise Said("No words could be read in this picture, so there is nothing to put in cells. A sharper or straighter one may do.")
        else:
            page = page_of(path) if kind in ("html", "text", "markdown", "epub") else read_text(office(path, "html", options="HTML (StarWriter)")[0])
            src = html_file(page, folder)
        reads = "HTML (StarCalc)" if ext_of(src) == "html" else comma(src) if family(src) == "csv" else None
        if to == "csv":
            made = office(src, "csv", reads, "Text - txt - csv (StarCalc):44,34,76,1,,0,false,true,false,false,false,-1")
            return made, notes + ([f"A CSV holds one sheet, so there are {len(made)} files, one a sheet."] if len(made) > 1 else []), None
        return ([src] if src != path and src.endswith("." + to) else office(src, to, reads)), notes, path if kind == "pdf" else None

    before = None
    if to in ("txt", "md", "html", "epub"):
        if kind in ("text", "markdown") and to in ("txt", "md"):
            out = os.path.join(tempfile.mkdtemp(prefix="made-", dir=folder), f"words.{to}")
            shutil.copyfile(path, out)
            return [out], [], None
        if kind == "pdf" or kind in ("impress", "draw"):
            before = path if kind == "pdf" else office_pdf(path)[0]
            page = pdf_words(before)
        elif kind in ("picture", "svg"):
            raise Said("No words could be read in this picture. view_attachment shows what is in it.")
        elif kind in ("html", "text", "markdown", "epub"):
            page = page_of(path)
        elif kind == "csv" or kind == "calc":
            page = sheets_page(path)
        elif to == "epub":
            return office(path, "epub"), [], office_pdf(path)[0]
        else:
            page = read_text(office(path, "html", options="HTML (StarWriter):EmbedImages")[0])
        if to == "html":
            return [html_file(page, folder)], [], before
        if to == "epub":
            return office(office(html_file(page, folder), "odt", "HTML (StarWriter)")[0], "epub"), [], before
        out = os.path.join(tempfile.mkdtemp(prefix="made-", dir=folder), f"words.{to}")
        with open(out, "w", encoding="utf-8") as f:
            f.write(plain(page, to))
        return [out], [], None

    notes = []
    if to in DOCUMENTS:
        if kind == "writer":
            made = apple_as(path, to) if ext_of(path) in APPLE else office(path, to)
            if made:
                return made, notes, office_pdf(path)[0]
        if kind in ("picture", "svg"):
            import docx
            from docx.shared import Emu
            doc, part, im = docx.Document(), io.BytesIO(), open_picture(path)
            on_white(im).save(part, "JPEG", quality=92)
            s = doc.sections[0]
            wide, tall = s.page_width - s.left_margin - s.right_margin, s.page_height - s.top_margin - s.bottom_margin
            by = min(wide / im.width, tall / im.height, 9525 * 1.2)
            doc.add_picture(io.BytesIO(part.getvalue()), Emu(int(im.width * by)), Emu(int(im.height * by)))
            out = os.path.join(tempfile.mkdtemp(prefix="made-", dir=folder), "picture.docx")
            doc.save(out)
            return ([out] if to == "docx" else office(out, to)), ["No words could be read in it, so it holds the picture itself."], None
        if kind in ("html", "text", "markdown", "epub", "csv", "calc"):
            page = page_of(path) if kind not in ("csv", "calc") else sheets_page(path)
            made = office(html_file(page, folder), "odt", "HTML (StarWriter)")
            return (made if to == "odt" else office(made[0], to)), notes, None
        before = path if kind == "pdf" else office_pdf(path)[0]
        again = rewritten(before, folder) if kind in ("pdf", "writer") else None  # a slide is its places, so it keeps them
        if again:
            return ([again[0]] if to == "docx" else office(again[0], to)), notes + again[1], before
        if to == "rtf" and words_in(before)[1]:  # RTF has no way to hold boxes where they were
            return office(office(html_file(pdf_words(before), folder), "odt", "HTML (StarWriter)")[0], to), ["It holds the words and headings in order, not where they sat on the page. Word (docx) keeps that."], None
        made = [words_in_front(office(before, "odt", "writer_pdf_import")[0])]
        if words_in(before)[1]:
            notes.append(("A PDF keeps where things sit on the page, not how they were typed, so its" if kind == "pdf" else "Its") + " words are in boxes placed as they were. It looks like the original and can be typed in, but long passages won't flow from page to page.")
        else:
            notes.append("Its pages are pictures, and their words could not be set as a document, so they are pictures in this too.")
        # By way of .doc: straight to .docx, words on a coloured ground go behind it.
        return (made if to == "odt" else office(made[0], "doc") if to == "doc" else office(office(made[0], "doc")[0], to)), notes, before
    if to in SLIDES:
        if kind == "impress":
            made = apple_as(path, to) if ext_of(path) in APPLE else office(path, to)
            if made:
                return made, notes, office_pdf(path)[0]
        before = path if kind == "pdf" else os.path.join(folder, "before.pdf")
        if kind != "pdf":
            notes += to_pdf(path, before)
        made = office(one_size(before, folder), "odp", "impress_pdf_import")
        return (made if to == "odp" else office(made[0], to)), notes + ["Each page is a slide, placed as it was."], before
    raise Said(f"{os.path.basename(path)} can't become .{to} here.")


def words_in_front(path):
    """LibreOffice lays a PDF's words and its shapes on one layer, and a
    coloured slide or a shaded row then covers its own words."""
    out = path[:-4] + "-front.odt"
    with zipfile.ZipFile(path) as z, zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as w:
        for item in z.infolist():
            data = z.read(item)
            if item.filename == "content.xml":
                x = data.decode("utf-8")
                boxes = set(re.findall(r'<draw:frame\b[^>]*?draw:style-name="([^"]+)"[^>]*><draw:text-box', x))
                x = re.sub(r'(<style:style style:name="([^"]+)" style:family="graphic"[^>]*>)(.*?)(</style:style>)',
                           lambda m: m[1] + (m[3].replace('style:run-through="background"', 'style:run-through="foreground"') if m[2] in boxes else m[3]) + m[4], x, flags=re.S)
                data = x.encode("utf-8")
            w.writestr(item, data)
    return out


def one_size(path, folder):
    """A PDF whose pages are all the first one's size: slides have only one."""
    import pypdf
    pdf = open_pdf(path)
    sizes = {(round(p.mediabox.width), round(p.mediabox.height), p.rotation) for p in pdf.pages}
    if len(sizes) == 1:
        return path
    pdf = pypdf.PdfWriter(clone_from=pdf)
    for p in pdf.pages:
        if p.rotation:
            p.transfer_rotation_to_content()
    out, w, h = pypdf.PdfWriter(), float(pdf.pages[0].mediabox.width), float(pdf.pages[0].mediabox.height)
    for p in pdf.pages:
        pw, ph = float(p.mediabox.width), float(p.mediabox.height)
        by, page = min(w / pw, h / ph), out.add_blank_page(w, h)
        page.merge_transformed_page(p, pypdf.Transformation().translate(-float(p.mediabox.left), -float(p.mediabox.bottom)).scale(by).translate((w - pw * by) / 2, (h - ph * by) / 2))
    made = os.path.join(tempfile.mkdtemp(prefix="pages-", dir=folder), "pages.pdf")
    out.write(made)
    return made


def comma(path):
    """How LibreOffice should read this CSV: what parts it, and its writing."""
    import csv
    with open(path, "rb") as f:
        raw = f.read(200000)
    utf = True
    try:
        raw[:-4].decode("utf-8-sig")
    except UnicodeDecodeError as e:
        utf = e.start > len(raw) - 8
    try:
        by = "\t" if ext_of(path) == "tsv" else csv.Sniffer().sniff(raw[:20000].decode("utf-8" if utf else "cp1252", "replace"), ",;\t|").delimiter
    except csv.Error:
        by = ","
    return f"Text - txt - csv (StarCalc):{ord(by)},34,{76 if utf else 1},1"


def read_text(path):
    with open(path, encoding="utf-8", errors="replace") as f:
        return f.read()


def plain(markup, to):
    """A page's words, as plain text or Markdown."""
    from bs4 import BeautifulSoup, NavigableString
    soup, md = BeautifulSoup(markup, "lxml"), to == "md"
    for t in soup.find_all(["script", "style", "head", "title"]):
        t.decompose()

    def inline(node):
        out = ""
        for c in node.children:
            if isinstance(c, NavigableString):
                out += re.sub(r"\s+", " ", str(c)) if "pre-wrap" not in str(node.get("style")) else str(c)
            elif c.name == "br":
                out += "\n"
            elif c.name == "img":
                out += ""
            else:
                s = inline(c)
                mark = {"b": "**", "strong": "**", "i": "*", "em": "*"}.get(c.name) if md and s.strip() else None
                if mark:
                    s = re.sub(r"^(\s*)(.*?)(\s*)$", lambda m: m[1] + mark + m[2] + mark + m[3], s, flags=re.S)
                elif md and c.name == "a" and str(c.get("href") or "").startswith(("http", "mailto")) and s.strip():
                    s = f"[{s.strip()}]({c['href']})"
                out += s
        return out

    BLOCKS = ["p", "h1", "h2", "h3", "h4", "h5", "h6", "ul", "ol", "table", "div", "blockquote", "pre", "section", "article", "dl"]
    out = []

    def rows(table):
        got = [[re.sub(r"\s+", " ", inline(c)).strip() for c in r.find_all(["td", "th"], recursive=False)] for r in table.find_all("tr") if r.find_parent("table") is table]
        got = [r for r in got if any(r)]
        if not got:
            return
        if not md:
            return out.append("\n".join("\t".join(r) for r in got))
        wide = max(map(len, got))
        cells = [[c.replace("|", "\\|") for c in r] + [""] * (wide - len(r)) for r in got]
        out.append("\n".join("| " + " | ".join(r) + " |" for r in [cells[0], ["---"] * wide, *cells[1:]]))

    def items(node, deep=0):
        lines, n = [], 0
        for li in node.find_all("li", recursive=False):
            n += 1
            inner = li.find_all(["ul", "ol"], recursive=False)
            for sub in inner:
                sub.extract()
            lines.append("  " * deep + (f"{n}. " if node.name == "ol" else "- ") + re.sub(r"\s+", " ", inline(li)).strip())
            for sub in inner:
                lines += items(sub, deep + 1)
        return lines

    def walk(node):
        loose = ""
        for c in node.children:
            if isinstance(c, NavigableString):
                loose += re.sub(r"\s+", " ", str(c))
                continue
            if c.name not in BLOCKS and not c.find(BLOCKS):
                loose += inline(c) if c.name != "br" else "\n"
                continue
            if loose.strip():
                out.append(loose.strip())
            loose = ""
            if c.name == "table":
                rows(c)
            elif c.name in ("ul", "ol"):
                out.append("\n".join(items(c)))
            elif c.name and re.fullmatch(r"h[1-6]", c.name):
                s = re.sub(r"\s+", " ", inline(c)).strip().replace("**", "")
                if s:
                    out.append("#" * int(c.name[1]) + " " + s if md else s)
            elif c.find(BLOCKS):
                walk(c)
            else:
                s = inline(c)
                s = s if "pre-wrap" in str(c.get("style")) else s.strip()
                if s.strip():
                    out.append(s if c.name != "blockquote" or not md else "> " + s.replace("\n", "\n> "))
        if loose.strip():
            out.append(loose.strip())

    walk(soup.body or soup)
    return "\n\n".join(out).strip() + "\n"
