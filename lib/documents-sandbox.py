# Runs on Closedhand's sandbox computer, sent by lib/documents.js with ARGS set
# above it. The everyday jobs on a file someone already has: see what a form
# asks, fill it in, put words or a signature where they belong, join and split
# PDFs, change words in a Word, PowerPoint or Excel file, turn one kind into
# another, and read or make a QR code. The files are in the job's folder of the
# workspace; what is made goes beside them for the bot to collect (the bot
# deletes the folder straight after), with result.json saying what was done.
# lib/documents-convert.py and lib/documents-rebuild.py go in front of it, with
# the changing of kinds.
import html, io, json, os, re, shutil, subprocess, sys, tempfile, traceback, zipfile

ARGS = globals().get("ARGS") or {}  # set by lib/documents.js; tests import without it
MAX_PAGES_DRAWN = 2
MAX_PICTURES = 20


class Said(Exception):
    """Something the person or the LLM can act on, said as it is."""


def need_libraries():
    try:
        import pypdf, pypdfium2, docx, pptx, openpyxl, qrcode, zxingcpp, pi_heif, markdown  # noqa: F401
        return
    except ImportError:
        pass
    # An older sandbox without them gets them once, outside the workspace.
    lib = os.path.join(tempfile.gettempdir(), "closedhand-doclib")
    sys.path.insert(0, lib)
    if not os.path.isdir(lib):
        subprocess.run([sys.executable, "-m", "pip", "install", "--quiet", "--disable-pip-version-check", "--only-binary", ":all:", "--target", lib,
                        "pypdf[crypto]", "pypdfium2", "python-docx", "python-pptx", "openpyxl", "qrcode", "zxing-cpp", "pillow", "pi-heif", "markdown"],
                       check=True, timeout=90, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def kind_of(name):
    ext = ext_of(name)
    return {"docx": "word", "pptx": "slides", "xlsx": "sheet", "xlsm": "sheet"}.get(ext, family(name))


# ---- The browser as the printer: every script and font the screen shows ----

def browser():
    for name in ("google-chrome-stable", "google-chrome", "chromium", "chromium-browser"):
        path = shutil.which(name)
        if path:
            return path
    raise Said("The sandbox computer has no browser to make a PDF with.")


# A file someone sent runs no script of its own here, opens no other file and
# asks nothing of any website. (Turning scripts off for the whole browser also
# stops it printing.)
SEALED = """<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'">"""


def print_html(markup, out, how=None):
    work = tempfile.mkdtemp(prefix="closedhand-print-")
    try:
        page = os.path.join(work, "page.html")
        with open(page, "w", encoding="utf-8") as f:
            f.write(SEALED + markup)
        # A profile of its own: the one on the screen is in use.
        done = subprocess.run([browser(), "--headless=new", "--no-sandbox", "--disable-gpu", "--disable-dev-shm-usage", "--no-first-run",
                               "--host-resolver-rules=MAP * ~NOTFOUND",
                               *(how or ["--no-pdf-header-footer", "--print-to-pdf=" + out]), "--user-data-dir=" + os.path.join(work, "profile"), "file://" + page],
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=min(80, left()))
        if not os.path.exists(out) or not os.path.getsize(out):
            raise Said("The PDF could not be made: " + done.stdout.decode("utf-8", "replace")[-200:])
    finally:
        shutil.rmtree(work, ignore_errors=True)


SHEET = """<meta charset="utf-8"><style>
@page { size: %s; margin: 18mm }
body { font: 11pt/1.45 "Liberation Sans", Arial, "Noto Sans", "Noto Sans CJK JP", sans-serif; color: #111; margin: 0 }
table { border-collapse: collapse; margin: 8pt 0; max-width: 100%% } td, th { border: 0.6pt solid #999; padding: 3pt 6pt; vertical-align: top; text-align: left }
img { max-width: 100%%; height: auto } tr { break-inside: avoid } h1, h2, h3 { break-after: avoid; line-height: 1.25 } pre { white-space: pre-wrap; font: inherit }
</style>"""


def to_pdf(path, out):
    """One file as a PDF, whatever it was. Returns what to know about it."""
    kind, notes = family(path), []
    if kind == "pdf":
        shutil.copyfile(path, out)
    elif kind in ("picture", "svg"):
        paper = on_white(open_picture(path))
        # On A4, turned to suit the picture, never blown up past 150 dots an inch.
        w, h = paper.size
        a4 = (842, 595) if w > h else (595, 842)
        paper.save(out, "PDF", resolution=max(w / a4[0], h / a4[1], 150 / 72) * 72)
    elif kind in ("writer", "calc", "impress", "draw"):
        made, notes = office_pdf(path)
        shutil.copyfile(made, out)
    elif kind == "csv":
        import csv
        text = open(path, "rb").read()
        try:
            text = text.decode("utf-8-sig")
        except UnicodeDecodeError:
            text = text.decode("cp1252", "replace")
        by = chr(int(comma(path).split(":")[1].split(",")[0]))
        print_html(SHEET % "A4 landscape" + "<table>" + "".join("<tr>" + "".join(f"<td>{html.escape(v)}</td>" for v in r) + "</tr>" for r in csv.reader(io.StringIO(text), delimiter=by)) + "</table>", out)
    elif kind in ("html", "text", "markdown", "epub"):
        print_html(("" if kind == "html" else SHEET % "A4") + page_of(path), out)
    else:
        raise Said(refused(path))
    return notes


def refused(path):
    kind, name = family(path), os.path.basename(path)
    if kind in ("sound", "video"):
        return f"{name} is {'sound' if kind == 'sound' else 'a video'}: it can become another kind of {'sound' if kind == 'sound' else 'video, sound or a GIF'}, with to, and nothing else is done with it here."
    return f"{name} is not a kind of file this works on."


# ---- PDFs ----

def open_pdf(path):
    import pypdf
    try:
        reader = pypdf.PdfReader(path)
        if reader.is_encrypted and not reader.decrypt(""):
            raise Said(f"{os.path.basename(path)} is locked with a password, so it can't be opened.")
        len(reader.pages)
        return reader
    except Said:
        raise
    except Exception as e:
        raise Said(f"{os.path.basename(path)} could not be opened as a PDF ({type(e).__name__}).")


def full_name(widget):
    names, at = [], widget
    while at is not None:
        if at.get("/T") is not None:
            names.append(str(at["/T"]))
        at = at["/Parent"].get_object() if "/Parent" in at else None
    return ".".join(reversed(names))


def inherited(widget, key):
    at = widget
    while at is not None:
        if key in at:
            v = at[key]
            return v.get_object() if hasattr(v, "get_object") else v
        at = at["/Parent"].get_object() if "/Parent" in at else None
    return None


def on_states(widget):
    normal = (widget.get("/AP") or {}).get("/N")
    normal = normal.get_object() if hasattr(normal, "get_object") else normal
    return [str(k)[1:] for k in (normal or {}).keys() if str(k) != "/Off"] if hasattr(normal, "keys") else []


def widgets(pdf):
    """Every box of the form: (page number, page, its name, the box itself)."""
    for n, page in enumerate(pdf.pages, 1):
        for ref in page.get("/Annots") or []:
            a = ref.get_object()
            if a.get("/Subtype") == "/Widget":
                name = full_name(a)
                if name:
                    yield n, page, name, a


FT = {"/Tx": "text", "/Ch": "choice", "/Btn": "tick", "/Sig": "signature"}


def form_of(path):
    """What the form asks, in page order, each with the words printed beside
    it: a field's own name is often 'Text14'."""
    import pypdfium2
    reader, doc, fields = open_pdf(path), pypdfium2.PdfDocument(path), {}
    for n, page, name, a in widgets(reader):
        kind = FT.get(str(inherited(a, "/FT")), "other")
        flags = int(inherited(a, "/Ff") or 0)
        if kind == "tick" and flags & (1 << 16):
            continue  # a button to press, nothing to fill in
        x0, y0, x1, y1 = [float(v) for v in a["/Rect"]]
        x0, x1, y0, y1 = min(x0, x1), max(x0, x1), min(y0, y1), max(y0, y1)
        f = fields.setdefault(name, {"name": name, "kind": "one of" if kind == "tick" and flags & (1 << 15) else kind, "page": n})
        text = doc[n - 1].get_textpage()
        near = lambda *box: re.sub(r"[\s_.]+", " ", text.get_text_bounded(*box)).strip()
        # Beside a tick box its words are on the right; a line's are on the left or above.
        beside = near(x1, y0 - 2, x1 + 220, y1 + 2) if kind == "tick" else near(max(0, x0 - 220), y0 - 1, x0, y1 + 1) or near(x0 - 2, y1, x1, y1 + 16)
        if kind == "tick":
            for state in on_states(a):
                f.setdefault("options", {})[state] = beside[:80]
        elif beside:
            f["beside"] = beside[-120:]
        if a.get("/TU") or inherited(a, "/TU"):
            f["says"] = str(inherited(a, "/TU"))[:160]
        if kind == "choice":
            f["options"] = [str(o[1] if isinstance(o, list) else o) for o in (inherited(a, "/Opt") or [])][:60]
        v = inherited(a, "/V")
        if v not in (None, "", "/Off"):
            f["now"] = str(v).lstrip("/")[:200]
    doc.close()
    return list(fields.values())


def latin(s):
    try:
        s.encode("cp1252")
        return True
    except UnicodeEncodeError:
        return False


def fill_form(writer, values):
    """Each value into its box. Returns words to draw instead, for writing the
    form's own font cannot show (Japanese in a form made for English)."""
    from pypdf.generic import NameObject, TextStringObject, ArrayObject
    boxes = {}
    for n, page, name, a in widgets(writer):
        boxes.setdefault(name, []).append((n, page, a))
    if not boxes:
        raise Said("This PDF has no boxes to fill in: it is a printed form. Put each answer on it with place, near the words beside its space.")
    known = {k.lower(): k for k in boxes}
    wrong = [k for k in values if k not in boxes and k.lower() not in known]
    if wrong:
        raise Said("The form has no field called " + ", ".join(wrong[:8]) + ". Its fields: " + ", ".join(list(boxes)[:80]))
    draw, texts = [], {}
    for given, value in values.items():
        name = given if given in boxes else known[given.lower()]
        kind = FT.get(str(inherited(boxes[name][0][2], "/FT")))
        if kind == "signature":
            raise Said(f"{name} is a box for a certified digital signature, which takes a certificate. A written signature goes on with place.")
        if kind == "tick":
            states = [s for _, _, a in boxes[name] for s in on_states(a)]
            want = None
            if value not in (False, None, "", "false", "no", "No", "off", "Off"):
                want = next((s for s in states if s.lower() == str(value).lower()), None)
                if want is None and len(set(states)) == 1:
                    want = states[0]
                if want is None:
                    raise Said(f"{name} takes one of: " + ", ".join(dict.fromkeys(states)))
            for _, _, a in boxes[name]:
                a[NameObject("/AS")] = NameObject("/" + want if want in on_states(a) else "/Off")
            top = boxes[name][0][2]
            while "/Parent" in top and "/FT" not in top:
                top = top["/Parent"].get_object()
            if "/Parent" in top and len(boxes[name]) > 1:
                top = top["/Parent"].get_object()
            top[NameObject("/V")] = NameObject("/" + (want or "Off"))
            continue
        value = "" if value is None else str(value)
        if kind == "choice":
            options = [[str(x) for x in o] if isinstance(o, list) else [str(o)] * 2 for o in (inherited(boxes[name][0][2], "/Opt") or [])]
            hit = next((o for o in options if value.lower() in (o[0].lower(), o[1].lower())), None)
            free = int(inherited(boxes[name][0][2], "/Ff") or 0) & (1 << 18)
            if options and not hit and not free:
                raise Said(f"{name} takes one of: " + ", ".join(o[1] for o in options[:60]))
        if latin(value):
            texts[name] = value
            continue
        for n, page, a in boxes[name]:
            x0, y0, x1, y1 = [float(v) for v in a["/Rect"]]
            top = float(page.mediabox.top)
            draw.append({"text": value, "page": n, "x": min(x0, x1) - float(page.mediabox.left) + 2, "top": top - max(y0, y1), "height": abs(y1 - y0),
                         "size": max(6, min(12, abs(y1 - y0) * 0.62))})
            page[NameObject("/Annots")] = ArrayObject([r for r in page["/Annots"] if r.get_object() is not a])
    if texts:
        for page in writer.pages:
            if page.get("/Annots"):
                writer.update_page_form_field_values(page, texts, auto_regenerate=False)
    return draw


def letter(text, i, box):
    """The line a letter stands on and how large it is set, as the file says."""
    import ctypes, pypdfium2.raw as raw
    x, y, m = ctypes.c_double(), ctypes.c_double(), raw.FS_MATRIX()
    size = raw.FPDFText_GetFontSize(text.raw, i)
    if raw.FPDFText_GetMatrix(text.raw, i, m):
        size *= (m.c ** 2 + m.d ** 2) ** 0.5
    line = y.value if raw.FPDFText_GetCharOrigin(text.raw, i, x, y) else box[1]
    return line, size if 4 <= size <= 72 else (box[3] - box[1]) / 0.72


def find_words(path, page_no, words):
    """Where words are printed: (page number, left, top, right, bottom, the
    line they stand on, their size) in points from the page's top left."""
    import pypdfium2
    doc = pypdfium2.PdfDocument(path)
    try:
        for n in ([page_no] if page_no else range(1, len(doc) + 1)):
            page = doc[n - 1]
            text = page.get_textpage()
            hit = text.search(words, match_case=False).get_next()
            if not hit:
                continue
            boxes = [text.get_charbox(i) for i in range(hit[0], hit[0] + hit[1])]
            boxes = [b for b in boxes if b[2] > b[0] and b[3] > b[1]]
            if not boxes:
                continue
            left, _, _, top = page.get_mediabox()
            first = boxes[0]
            line = [b for b in boxes if abs(b[1] - first[1]) < (first[3] - first[1])] or boxes
            stands, size = letter(text, hit[0], first)
            return n, min(b[0] for b in line) - left, top - max(b[3] for b in line), max(b[2] for b in line) - left, top - min(b[1] for b in line), top - stands, size
    finally:
        doc.close()
    return None


def signature_png(path):
    """A signature photographed on paper, as ink on nothing."""
    from PIL import Image, ImageOps
    im = ImageOps.exif_transpose(Image.open(path))
    if im.mode in ("RGBA", "LA") and im.convert("RGBA").split()[3].getextrema()[0] < 250:
        ink = im.convert("RGBA")
    else:
        grey = ImageOps.autocontrast(im.convert("L"), cutoff=1)
        alpha = grey.point(lambda v: 0 if v > 170 else min(255, int((170 - v) * 2.4)))
        ink = im.convert("RGB")
        ink.putalpha(alpha)
    box = ink.split()[3].getbbox()
    out = io.BytesIO()
    (ink.crop(box) if box else ink).save(out, "PNG")
    return out.getvalue(), (ink.crop(box) if box else ink).size


def place(path, writer, items, folder):
    """Words, dates and signatures onto the pages, each where it was asked for."""
    import pypdf
    sizes, by_page = [(float(p.mediabox.width), float(p.mediabox.height)) for p in writer.pages], {}
    for it in items:
        size = float(it.get("size") or 11)
        n = int(it.get("page") or 0)
        if n and not 1 <= n <= len(sizes):
            raise Said(f"There is no page {n}: the file has {len(sizes)}.")
        picture = None
        if it.get("file"):
            if it.get("signature"):
                data, (pw, ph) = signature_png(os.path.join(folder, it["file"]))
            else:
                from PIL import Image
                with open(os.path.join(folder, it["file"]), "rb") as f:
                    data = f.read()
                pw, ph = Image.open(io.BytesIO(data)).size
            width = float(it.get("width") or (130 if it.get("signature") else 160))
            height = width * ph / pw
            picture = f'<img src="data:image/png;base64,{base64.b64encode(data).decode()}" style="width:{width}pt;height:{height}pt;display:block">'
        else:
            if it.get("signature"):
                size = float(it.get("size") or 18)
            height = size * 1.2
        x, top = it.get("x"), it.get("top", it.get("y"))
        cover = None
        if it.get("near"):
            hit = find_words(path, n, str(it["near"]))
            if not hit:
                raise Said(f'"{it["near"]}" is not printed ' + (f"on page {n}" if n else "in this file") + ". Give page, x and y instead (points from the top left).")
            n, left, up, right, down, stands, theirs = hit
            # Set as the words beside it are, and standing on the same line.
            if not picture and not it.get("size") and not it.get("signature"):
                size = max(6, min(theirs, 72 if it.get("where") == "over" else 14))
                height = size * 1.2
            on_line = stands - size * 0.947  # Liberation Sans in a line 1.2 high
            where = it.get("where") or "right"
            if where == "over":
                x, top, cover = left - 0.5, on_line, (left - 1, up - 1, right - left + 2, down - up + 2)
            elif where == "above":
                x, top = left, up - height - 2
            elif where == "below":
                x, top = left, down + 2
            else:
                x, top = right + 6, on_line if not picture else (up + down) / 2 - height / 2
        elif x is None or top is None:
            raise Said("Say where each thing goes: near (words printed on the page), or page with x and y.")
        n = n or 1
        x, top = float(x) + float(it.get("right") or 0), float(top) + float(it.get("down") or 0)
        box = f'height:{it["height"]}pt;display:flex;align-items:center;' if it.get("height") else ""
        style = "font-family:'Liberation Serif',serif;font-style:italic;" if it.get("signature") else ""
        inner = picture or f'<span style="white-space:pre;{style}font-size:{size}pt;line-height:1.2">{html.escape(str(it.get("text") or ""))}</span>'
        by_page.setdefault(n, []).append(
            (f'<div style="position:absolute;left:{cover[0]}pt;top:{cover[1]}pt;width:{cover[2]}pt;height:{cover[3]}pt;background:#fff"></div>' if cover else "")
            + f'<div style="position:absolute;left:{x}pt;top:{top}pt;{box}">{inner}</div>')
    if not by_page:
        return []
    pages = sorted(by_page)
    css = "".join(f"@page p{n}{{size:{sizes[n - 1][0]}pt {sizes[n - 1][1]}pt;margin:0}}.p{n}{{page:p{n};width:{sizes[n - 1][0]}pt;height:{sizes[n - 1][1] - 2}pt}}" for n in pages)
    markup = ('<meta charset="utf-8"><style>html,body{margin:0;-webkit-print-color-adjust:exact;font-family:"Liberation Sans",Arial,"Noto Sans","Noto Sans CJK JP",sans-serif;color:#111}'
              '.s{position:relative;overflow:hidden;break-after:page}.s:last-child{break-after:auto}' + css + "</style>"
              + "".join(f'<div class="s p{n}">{"".join(by_page[n])}</div>' for n in pages))
    over = os.path.join(folder, "over.pdf")
    print_html(markup, over)
    drawn = pypdf.PdfReader(over).pages
    if len(drawn) != len(pages):
        raise Said("The words did not fit on the page.")
    for n, layer in zip(pages, drawn):
        target = writer.pages[n - 1]
        target.merge_transformed_page(layer, pypdf.Transformation().translate(float(target.mediabox.left), float(target.mediabox.bottom)
            + sizes[n - 1][1] - float(layer.mediabox.height)))
    return pages


def page_list(said, count):
    out = []
    for part in str(said).replace(" ", "").split(","):
        m = re.fullmatch(r"(\d+|last)(?:-(\d+|last)?)?", part)
        if not m:
            raise Said(f'"{said}" is not a list of pages. Write it as 1-3,5.')
        num = lambda v: count if v == "last" else int(v)
        a = num(m[1])
        b = a if "-" not in part else num(m[2] or "last")
        if not (1 <= a <= count and 1 <= b <= count):
            raise Said(f"There are {count} pages, so {part} is not among them.")
        out += list(range(a, b + 1)) if a <= b else list(range(a, b - 1, -1))
    return out


def draw_pages(path, numbers, wide=1000):
    import pypdfium2
    doc = pypdfium2.PdfDocument(path)
    doc.init_forms()  # without it what is filled in is not drawn
    try:
        return [doc[n - 1].render(scale=wide / doc[n - 1].get_width()).to_pil().convert("RGB") for n in numbers if 1 <= n <= len(doc)]
    finally:
        doc.close()


def shown(path, numbers, folder):
    """The pages worth looking at, side by side, for the LLM to check: one
    under another they were shrunk until no word could be read."""
    from PIL import Image
    pics = draw_pages(path, numbers[:MAX_PAGES_DRAWN])
    if not pics:
        return None
    sheet = Image.new("RGB", (sum(p.width for p in pics) + 12 * (len(pics) - 1), max(p.height for p in pics)), "#888")
    left = 0
    for p in pics:
        sheet.paste(p, (left, 0))
        left += p.width + 12
    sheet.save(os.path.join(folder, "shown.jpg"), quality=80)
    return "shown.jpg"


# ---- Word, PowerPoint and Excel ----

def swap_in_runs(runs, find, put):
    """Words changed where they stand, in the look they had, however the file
    had split them up."""
    count, start = 0, 0
    while True:
        whole = "".join(r.text for r in runs)
        at = whole.find(find, start)
        if at < 0:
            return count
        end, pos, first = at + len(find), 0, True
        for r in runs:
            a, b = pos, pos + len(r.text)
            pos = b
            if b <= at or a >= end:
                continue
            t = r.text
            r.text = t[:max(0, at - a)] + (put if first else "") + t[min(len(t), end - a):]
            first = False
        count, start = count + 1, at + len(put)


def word_paragraphs(doc):
    def inside(part):
        yield from part.paragraphs
        for t in part.tables:
            seen = set()
            for row in t.rows:
                for cell in row.cells:
                    if id(cell._tc) not in seen:
                        seen.add(id(cell._tc))
                        yield from inside(cell)
    yield from inside(doc)
    for s in doc.sections:
        for part in (s.header, s.footer, s.first_page_header, s.first_page_footer):
            if not part.is_linked_to_previous:
                yield from inside(part)


def slide_paragraphs(shapes):
    for s in shapes:
        if getattr(s, "shapes", None) is not None and s.shape_type == 6:
            yield from slide_paragraphs(s.shapes)
        elif getattr(s, "has_table", False) and s.has_table:
            for row in s.table.rows:
                for cell in row.cells:
                    yield from cell.text_frame.paragraphs
        elif s.has_text_frame:
            yield from s.text_frame.paragraphs


def change_office(path, out, swaps, cells):
    kind, counts = kind_of(path), [0] * len(swaps)
    notes = []
    if kind in ("word", "slides"):
        if cells:
            raise Said("Cells are changed in an Excel file.")
        if kind == "word":
            import docx
            doc = docx.Document(path)
            paragraphs = list(word_paragraphs(doc))
        else:
            import pptx
            doc = pptx.Presentation(path)
            paragraphs = [p for s in doc.slides for p in slide_paragraphs(s.shapes)]
        for i, s in enumerate(swaps):
            for p in paragraphs:
                counts[i] += swap_in_runs(p.runs, s["find"], s["with"])
        doc.save(out)
    elif kind == "sheet":
        import openpyxl
        wb = openpyxl.load_workbook(path, keep_vba=path.lower().endswith(".xlsm"))
        lost = [w for w, at in (("charts", "xl/charts/"), ("pivot tables", "xl/pivotTables/")) if any(n.startswith(at) for n in zipfile.ZipFile(path).namelist())]
        if lost:
            notes.append("The workbook's " + " and ".join(lost) + " may not come through this change: check the file.")
        for i, s in enumerate(swaps):
            for ws in wb.worksheets:
                for row in ws.iter_rows():
                    for c in row:
                        if isinstance(c.value, str) and s["find"] in c.value:
                            counts[i] += c.value.count(s["find"])
                            c.value = c.value.replace(s["find"], s["with"])
        for c in cells:
            if c.get("sheet") and c["sheet"] not in wb.sheetnames:
                raise Said(f'There is no sheet called {c["sheet"]}. Its sheets: ' + ", ".join(wb.sheetnames))
            try:
                (wb[c["sheet"]] if c.get("sheet") else wb.active)[c["cell"]].value = c.get("value")
            except (ValueError, AttributeError):
                raise Said(f'{c.get("cell")} is not a cell that can be changed (a merged cell is changed at its top left).')
        wb.save(out)
    else:
        raise Said(refused(path))
    missed = [s["find"] for s, n in zip(swaps, counts) if not n]
    if missed:
        raise Said("Not found in the file, so nothing was changed: " + "; ".join(f'"{m[:80]}"' for m in missed) + ". Copy the words exactly as the file has them.")
    return sum(counts) + len(cells), notes


# ---- QR codes ----

def read_codes(path, folder):
    import zxingcpp
    from PIL import Image, ImageOps
    if kind_of(path) == "pdf":
        pics = draw_pages(path, list(range(1, min(len(open_pdf(path).pages), 10) + 1)), wide=1600)
    else:
        pics = [ImageOps.exif_transpose(Image.open(path)).convert("RGB")]
    found = []
    for n, im in enumerate(pics, 1):
        for code in zxingcpp.read_barcodes(im):
            found.append({"kind": str(code.format).split(".")[-1], "says": code.text, **({"page": n} if len(pics) > 1 else {})})
    return found


def make_code(text, out):
    import qrcode
    q = qrcode.QRCode(error_correction=qrcode.constants.ERROR_CORRECT_M, box_size=14, border=4)
    q.add_data(text)
    q.make(fit=True)
    q.make_image(fill_color="black", back_color="white").save(out)


# ---- One job ----

def look(path, folder):
    kind = kind_of(path)
    if kind in ("writer", "calc", "impress"):
        said, pic = look(modern(path), folder)
        return {**said, "kind": f"{said['kind']} (.{ext_of(path)})"}, pic
    if kind in ("sound", "video"):
        import av
        with av.open(path) as f:
            return {"kind": kind, "seconds": round((f.duration or 0) / 1000000)}, None
    if kind == "pdf":
        reader = open_pdf(path)
        first = reader.pages[0].mediabox
        said = {"kind": "PDF", "pages": len(reader.pages), "page_size_points": [round(float(first.width)), round(float(first.height))], "fields": form_of(path)}
        # A tax form has hundreds: past what an answer holds, each is said shorter.
        if len(json.dumps(said["fields"])) > 24000:
            said["fields"] = [{k: (v if k != "beside" else v[-50:]) for k, v in f.items() if k in ("name", "kind", "page", "beside")} for f in said["fields"]]
        if len(json.dumps(said["fields"])) > 30000:
            said["field_count"], said["fields"] = len(said["fields"]), said["fields"][:200]
            said["note"] = "Only the first 200 fields are listed. Keep some pages with pages, then look at that file for the rest."
        if not said["fields"]:
            said["note"] = "No boxes to fill in. Words and signatures go on it with place."
        ask = sorted({f["page"] for f in said["fields"]}) or [1]
        return said, shown(path, ask, folder)
    if kind == "sheet":
        import openpyxl
        wb = openpyxl.load_workbook(path)
        return {"kind": "Excel", "sheets": [{"name": w.title, "size": w.dimensions} for w in wb.worksheets]}, None
    if kind == "word":
        import docx
        return {"kind": "Word", "paragraphs": sum(1 for p in word_paragraphs(docx.Document(path)) if p.text.strip())}, None
    if kind == "slides":
        import pptx
        return {"kind": "PowerPoint", "slides": len(pptx.Presentation(path).slides)}, None
    if kind == "picture":
        return {"kind": "picture", "size": list(open_picture(path).size)}, None
    if kind == "unknown":
        raise Said(refused(path))
    return {"kind": ext_of(path), "note": "view_attachment reads it; to turns it into another kind."}, None


def changed_kind(files, to, folder, notes, turn=0):
    """Each file as the kind asked for, checked against what it was: the words
    that came through, the pages, and the two first pages side by side."""
    made, pics, said = [], None, {}
    for i, f in enumerate(files[:MAX_PICTURES]):
        own = os.path.basename(f) + ": " if len(files) > 1 else ""
        got, more, before = convert(f, to, folder)
        for n, g in enumerate(got):
            name = f"made{i}-{n}.{to}"
            if to in PICTURES and turn:
                from PIL import Image
                save_picture(Image.open(g).convert("RGBA").rotate(-turn, expand=True), g)
            shutil.copyfile(g, os.path.join(folder, name))
            sheet = os.path.splitext(os.path.basename(g))[0].partition("-")[2] if to == "csv" else ""
            made.append({"file": name, "of": i, **({"part": sheet or str(n + 1)} if len(got) > 1 else {})})
        first = os.path.join(folder, made[-len(got)]["file"])
        if to in ("txt", "md", "csv"):
            said = said or {"note": "It starts: " + read_text(first)[:700]}
        elif to in PICTURES and family(f) != "video":
            if not pics:
                im = on_white(open_picture(first))
                im.thumbnail((1200, 1200))
                im.save(os.path.join(folder, "shown.jpg"), quality=80)
                pics = "shown.jpg"
        elif to not in SOUNDS and to not in FILMS and to not in PICTURES and (i < 3 and left() > 25):
            after = os.path.join(folder, f"after{i}.pdf")
            to_pdf(first, after)
            if before:
                more = more + came_through(before, after, to in DOCUMENTS + SLIDES)
            if not pics:
                pics = beside(before, after, folder)
                if before:
                    more = more + ["Shown: the first page as it was on the left, and as it is now on the right."]
        notes += [own + n for n in more]
    if len(files) > MAX_PICTURES:
        notes.append(f"The first {MAX_PICTURES} of {len(files)} files. Ask for the rest after.")
    return {"made": made, "notes": notes, **said, **({"shown": pics} if pics else {})}


def beside(before, after, folder):
    from PIL import Image
    pages = [p for f in (before, after) if f for p in draw_pages(f, [1])]
    sheet = Image.new("RGB", (sum(p.width for p in pages) + 12 * (len(pages) - 1), max(p.height for p in pages)), "#888")
    at = 0
    for p in pages:
        sheet.paste(p, (at, 0))
        at += p.width + 12
    sheet.save(os.path.join(folder, "shown.jpg"), quality=80)
    return "shown.jpg"


def work(args, folder):
    files = [os.path.join(folder, f) for f in args.get("files") or []]
    lent_fonts(folder)
    if args.get("make_qr"):
        make_code(args["make_qr"], os.path.join(folder, "made.png"))
        return {"made": [{"file": "made.png"}], "shown": "made.png"}
    if args.get("read_codes"):
        found = [{**c, **({"file": os.path.basename(f)} if len(files) > 1 else {})} for f in files for c in read_codes(f, folder)]
        return {"codes": found, **({} if found else {"note": "No QR code or barcode could be read in it. A sharper or closer picture may do."})}
    fill, items, pages, turn = args.get("fill") or {}, args.get("place") or [], args.get("pages"), int(args.get("rotate") or 0)
    swaps, cells, to = args.get("replace") or [], args.get("cells") or [], str(args.get("to") or "").lower().strip(" .")
    to = SPOKEN.get(to, to)
    if to and to not in CAN_BE:
        raise Said(f"A {to} file can't be made here. These can: {', '.join(CAN_BE)}.")
    notes, path, changed = [], files[0], []
    if len(files) == 1 and not (fill or items or pages or turn or swaps or cells or to):
        said, pic = look(path, folder)
        return {"about": said, **({"shown": pic} if pic else {})}

    if swaps or cells:
        if len(files) > 1:
            raise Said("Words are changed in one file at a time.")
        if kind_of(path) == "pdf":
            raise Said("A PDF's own words can't be swapped. Put the new words over the old with place, near the old words and where \"over\", or change the document it was made from.")
        same, path = ext_of(path), modern(path)
        out = os.path.join(folder, "changed." + ext_of(path))
        n, more = change_office(path, out, swaps, cells)
        if same != ext_of(out):
            out = shutil.copyfile(office(out, same)[0], os.path.join(folder, f"changed.{same}"))
        notes += more + [f"{n} change{'' if n == 1 else 's'} made; everything else in the file is as it was."]
        path, files = out, [out]
        if not (to or fill or items or pages or turn):
            return {"made": [{"file": os.path.basename(out)}], "notes": notes}

    alone = to in PICTURES and all(family(f) in ("picture", "svg", "sound", "video") for f in files)
    if to and to not in ("pdf", "pictures") and (alone or to not in PICTURES) and not (fill or items or pages or (turn and not alone)):
        return changed_kind(files, to, folder, notes, turn)

    parts, read, before = [], [], 0
    for i, f in enumerate(files):
        out = os.path.join(folder, f"part{i}.pdf")
        notes += [(os.path.basename(f) + ": " if len(files) > 1 else "") + n for n in to_pdf(f, out)]
        parts.append(out)
        read += [{**p, "page": n + before} for n, p in read_of(f).items()]
        before += len(open_pdf(out).pages)
    import pypdf
    writer = pypdf.PdfWriter(clone_from=open_pdf(parts[0]))
    for p in parts[1:]:
        writer.append(open_pdf(p))
    for page in writer.pages:
        if page.rotation and items:
            page.transfer_rotation_to_content()
    base = os.path.join(folder, "base.pdf")
    if fill:
        items = items + fill_form(writer, fill)
        changed += [n for n, _, name, _ in widgets(writer) if name.lower() in {k.lower() for k in fill}]
    if items:
        writer.write(base)
        changed += place(base, writer, items, folder)
    if pages:
        order = page_list(pages, len(writer.pages))
        kept = pypdf.PdfWriter()
        for n in order:
            kept.add_page(writer.pages[n - 1])
        read = [{**p, "page": at} for at, n in enumerate(order) for p in read if p["page"] == n - 1]
        writer, changed = kept, [order.index(n) + 1 for n in changed if n in order]
    if turn:
        if turn % 90:
            raise Said("Pages turn by 90, 180 or 270 degrees.")
        for page in writer.pages:
            page.rotate(turn)
    out = os.path.join(folder, "made.pdf")
    writer.write(out)
    count = len(writer.pages)
    if to not in ("", "pdf", "pictures", *PICTURES):  # its pages first, then the kind asked for
        if read and not turn:
            with open(out + ".read.json", "w", encoding="utf-8") as f:
                json.dump(read, f)
        return changed_kind([out], to, folder, notes)
    if to in ("pictures", *PICTURES):
        made, kind = [], "png" if to == "pictures" else to
        for n, im in enumerate(draw_pages(out, list(range(1, min(count, MAX_PICTURES) + 1)), wide=1600), 1):
            made.append({"file": f"page{n}.{kind}", **({"part": f"page {n}"} if count > 1 else {})})
            save_picture(im, os.path.join(folder, made[-1]["file"]))
        if count > MAX_PICTURES:
            notes.append(f"The first {MAX_PICTURES} of {count} pages. Ask for the rest with pages.")
        return {"made": made, "notes": notes, "shown": shown(out, [1], folder)}
    return {"made": [{"file": "made.pdf"}], "pages": count, "notes": notes, "shown": shown(out, sorted(set(changed)) or [1], folder)}


def main(args):
    try:
        need_libraries()
        return {"ok": True, **work(args, os.path.abspath(args["folder"]))}
    except Said as e:
        return {"ok": False, "error": str(e)}
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {str(e)[:200]}", "trace": traceback.format_exc()[-600:]}


if ARGS.get("folder"):
    # Kept beside the files, not printed: what a command prints is cut short.
    folder = os.path.abspath(ARGS["folder"])
    with open(os.path.join(folder, "result.json"), "w", encoding="utf-8") as f:
        json.dump(main(ARGS), f, ensure_ascii=False, default=str)
