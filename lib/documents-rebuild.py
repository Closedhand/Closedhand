# Sent to Closedhand's sandbox computer with lib/documents-convert.py: a PDF
# written again as a Word document someone can go on working in, with its own
# paragraphs, headings, lists, tables, columns, headers and page numbers. A PDF
# holds only letters at places, so what they were is worked out from where they
# stand and how they look. What is made is then held against the PDF
# (rewritten, below): where it comes out unlike it, the caller places the words
# in boxes instead. A scan's words come from the computer Closedhand runs on
# (lib/documents.js), each line with its place.
import statistics

BULLETS = "•◦▪▫■□●○‣⁃∙·–—-*✓✔➢➤►❖\uf0b7\uf0a7\uf0d8\uf0fc\uf076o§"
NUMBERED = re.compile(r"\(?(\d{1,3}|[a-zA-Z]|[ivxIVX]{1,5})[.)]")
TWINS = {"liberationsans": "Arial", "arialmt": "Arial", "arial": "Arial", "helvetica": "Arial", "liberationserif": "Times New Roman", "timesnewromanps": "Times New Roman", "timesnewromanpsmt": "Times New Roman",
         "times": "Times New Roman", "timesnewroman": "Times New Roman", "carlito": "Calibri", "caladea": "Cambria", "liberationmono": "Courier New", "couriernewpsmt": "Courier New", "couriernewps": "Courier New", "courier": "Courier New"}


def middle(values, other=0):
    values = list(values)
    return statistics.median(values) if values else other


# Fonts Word or the computer it is on usually has. Any other is written as the common one of its kind.
COMMON = {f.lower() for f in ("Arial|Arial Black|Arial Narrow|Avenir|Avenir Next|Baskerville|Book Antiqua|Bookman Old Style|Calibri|Calibri Light|Cambria|Candara|Century|Century Gothic|Comic Sans MS|Consolas|Constantia|Corbel|"
          "Courier New|Didot|Franklin Gothic|Futura|Garamond|Georgia|Gill Sans|Gill Sans MT|Helvetica Neue|Impact|Lucida Sans|Menlo|Optima|Palatino|Palatino Linotype|Rockwell|Segoe UI|Tahoma|Times New Roman|Trebuchet MS|Verdana|"
          "Aptos|Meiryo|MS Gothic|MS Mincho|Yu Gothic|Yu Mincho|SimSun|SimHei|Microsoft YaHei|Malgun Gothic|Batang").split("|")}


def font_name(raw, flags=0):
    """The family a PDF's font name stands for: ABCDEF+Georgia-BoldItalic is Georgia."""
    name = re.sub(r"^[A-Z]{6}\+|@\d+$", "", raw or "")
    if re.match(r"(CM|SF|EC|LM)[A-Z]*\d", name):  # TeX's own
        return "Courier New" if "TT" in name else "Times New Roman"
    name = re.split(r"[-,]", name)[0]
    twin = TWINS.get(name.lower().replace(" ", ""))
    if twin:
        return twin
    name = re.sub(r"(?<=[a-z])(MT|PS|PSMT)$", "", name)
    name = re.sub(r"(?<=[a-z])(Regular|Bold|Italic|Medium|Light|Semibold)+$", "", name)
    name = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", name).strip()
    if name.lower() in COMMON or re.search(r"(?i)noto|mincho|gothic|hiragino|song|kai|hei\b", name):
        return name
    return "" if not name else "Courier New" if flags & 1 else "Times New Roman" if flags & 2 or re.search(r"(?i)serif|roman|times", name) and "sans" not in name.lower() else "Arial"


def is_bold(raw, weight, flags):
    name = re.sub(r"^[A-Z]{6}\+", "", raw)
    if re.search(r"(?i)bold|black|heavy|cmbx|demi", name):
        return True
    # A weight guessed from a font that isn't in the file says nothing.
    return bool(flags & 0x40000) or (weight >= 700 and not re.search(r"(?i)-|@|regular|roman|book|light|medium|times|courier|helvetica|arial", name))


# ---- What stands on a page ----

def letters_on(page):
    """Every letter with its place (from the top left, in points) and look."""
    import ctypes
    import unicodedata
    import pypdfium2.raw as raw
    text, tall, out, looks = page.get_textpage(), page.get_height(), [], {}
    x, y, name, flags = ctypes.c_double(), ctypes.c_double(), ctypes.create_string_buffer(256), ctypes.c_int()
    red, green, blue, clear, m = ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), raw.FS_MATRIX()
    for i in range(text.count_chars()):
        code = raw.FPDFText_GetUnicode(text, i)
        ch = chr(code) if code else ""
        if ch in ("\ufffe", "\u0002") and out:  # a word parted at the end of its line
            out.append({**out[-1], "l": out[-1]["r"], "r": out[-1]["r"] + out[-1]["size"] * 0.3, "ch": "-", "soft": True, "space": False})
            continue
        if not ch or ch in "\r\n" or ch.isspace():
            if ch and ch.isspace() and out:
                out[-1]["space"] = True
            continue
        l, b, r, t = text.get_charbox(i, loose=True)
        if r <= l or t <= b:
            continue
        raw.FPDFText_GetCharOrigin(text, i, x, y)
        raw.FPDFText_GetFontInfo(text, i, name, 256, flags)
        raw.FPDFText_GetFillColor(text, i, red, green, blue, clear)
        raw.FPDFText_GetMatrix(text, i, m)
        said, weight = name.value.decode("utf-8", "replace"), raw.FPDFText_GetFontWeight(text, i)
        look = (said, weight, flags.value)
        if look not in looks:
            looks[look] = (font_name(said, flags.value), is_bold(said, weight, flags.value), bool(re.search(r"(?i)italic|oblique|cmti|cmsl", said) or flags.value & 64))
        font, bold, italic = looks[look]
        obj = raw.FPDFText_GetTextObject(text, i)
        out.append({"l": l, "r": r, "t": tall - t, "b": tall - b, "base": tall - y.value, "ch": unicodedata.normalize("NFKC", ch) if "\ufb00" <= ch <= "\ufb06" else ch,
                    "size": round(raw.FPDFText_GetFontSize(text, i) * ((m.c ** 2 + m.d ** 2) ** 0.5 or 1) * 2) / 2 or 1, "font": font, "bold": bold, "italic": italic,
                    "colour": (red.value, green.value, blue.value), "turned": abs(m.b) > abs(m.a) * 0.05, "hidden": bool(obj) and raw.FPDFTextObj_GetTextRenderMode(obj) == 3})
    return out


def read_of(path):
    """What the computer read on pages that are pictures: {page: {lines}}, each
    line {t, at: its middle, width and height as shares of the page's, its lean}."""
    if not os.path.exists(path + ".read.json"):
        return {}
    with open(path + ".read.json", encoding="utf-8") as f:
        return {int(p["page"]): p for p in json.load(f)}


def lean_seen(im):
    """How far a scanned page leans, in degrees, clockwise: the turn at which
    its lines of writing and the gaps between them stand out the most."""
    import numpy
    small = im.convert("L")
    small.thumbnail((700, 700))

    def level(turn):
        rows = (numpy.asarray(small.rotate(turn, fillcolor=255)) < 140).sum(axis=1).astype(float)
        return float(((rows[1:] - rows[:-1]) ** 2).sum())
    best = max((t / 2 for t in range(-8, 9)), key=level)
    best = max((best + t / 10 for t in range(-4, 5)), key=level)
    return best if level(best) > level(0) * 1.1 else 0


FACES = {"Arial": ("arial", "liberation sans", "helvetica"), "Times New Roman": ("times new roman", "liberation serif"), "Calibri": ("calibri", "carlito"), "Cambria": ("cambria", "caladea"), "Courier New": ("courier new", "liberation mono")}


def face_of(lines):
    """The common font a scan's lines fit best, and how wide it sets words.
    Each line's width over the width a font would give it is its size: in the
    right font every line of a paragraph says the same one."""
    from PIL import ImageFont
    best = None
    for face, same in FACES.items():
        try:
            family, file = subprocess.run(["fc-match", "-f", "%{family}|%{file}", face], stdout=subprocess.PIPE, timeout=10).stdout.decode().split("|")
            if family.split(",")[0].lower() not in same:
                continue
            font = ImageFont.truetype(file, 100)
        except (OSError, ValueError, subprocess.TimeoutExpired):
            continue
        sizes = [w / font.getlength(words) for w, words in lines if len(words) > 24]
        usual = middle(sizes)
        off = middle(abs(x - usual) for x in sizes) / usual if len(sizes) > 5 else 0
        if not best or off < best[0] * 0.8:
            best = (off, face, font)
        if len(sizes) <= 5:
            break
    if best:
        return best[1], lambda words: best[2].getlength(words) / 100
    return "Arial", lambda words: sum(0.25 if c in "iljtfI.,:;'|!() " else 0.85 if c in "mwMW" else 1.0 if ord(c) > 0x2e80 else 0.54 for c in words)


def parts_of(line, dark, by, width):
    """A line as it stands on the page: where its ink begins and ends, and the
    wide gaps in it, so a list's mark and its words, or two columns read as
    one line, are apart."""
    import itertools
    top, foot = int((line["y"] - line["h"] * 0.35) * by), int((line["y"] + line["h"] * 0.35) * by)
    first, last = max(0, int((line["x"] - line["w"] / 2) * by) - 3), int((line["x"] + line["w"] / 2) * by) + 3
    strip = dark[max(0, top):max(1, foot), first:last]
    if not strip.size:
        return [line]
    if strip.mean() > 0.5:  # light words on a dark ground
        strip = ~strip
    inked = strip.sum(axis=0)
    inked = [i for i, n in enumerate(inked) if 1 < n < strip.shape[0] * 0.98]
    if not inked:
        return [line]
    parts, wide = [[inked[0], inked[0]]], line["h"] * by
    for i in inked:
        if i - parts[-1][1] > wide * (0.45 if len(parts) == 1 and parts[0][1] - parts[0][0] < wide * 1.6 else 0.95):
            parts.append([i, i])
        parts[-1][1] = i
    words = line["t"].split()
    if len(parts) > 1 and len(words) > 1 and not re.fullmatch(NUMBERED.pattern + "|[" + re.escape(BULLETS) + "]", words[0]):  # a narrow first word is only apart when the gap is wide
        joined = [parts[0]]
        for p in parts[1:]:
            if p[0] - joined[-1][1] > wide * 0.95:
                joined.append(p)
            else:
                joined[-1] = [joined[-1][0], p[1]]
        parts = joined
    if len(words) < len(parts) or len(parts) > 6 or (len(parts) > 2 and len(words) > 24):
        parts = [[parts[0][0], parts[-1][1]]]
    best = None
    sizes = [p[1] - p[0] + 1 for p in parts]
    for cuts in itertools.combinations(range(1, len(words)), len(parts) - 1):
        said = [" ".join(words[a:b]) for a, b in zip((0, *cuts), (*cuts, len(words)))]
        scale = sum(sizes) / sum(width(w) for w in said)
        off = sum(abs(width(w) * scale - n) for w, n in zip(said, sizes))
        if not best or off < best[0]:
            best = (off, said)
    return [{**line, "t": w, "w": (b - a + 1) / by, "x": (first + (a + b + 1) / 2) / by} for w, (a, b) in zip(best[1], parts)]


def read_lines(said, page, lean):
    """What was read on a scanned page, each line straightened, in points."""
    import math
    wide, tall = page.get_size()
    turn, lines = math.radians(lean), []
    for x in said["lines"]:
        words, (cx, cy, w, h, _) = " ".join(x["t"].split()), x["at"]
        cx, cy, w, h = (cx - 0.5) * wide, (cy - 0.5) * tall, w * wide, h * tall
        if words:
            lines.append({"t": words, "w": w, "h": h, "x": cx * math.cos(turn) + cy * math.sin(turn) + wide / 2, "y": cy * math.cos(turn) - cx * math.sin(turn) + tall / 2})
    return lines


def letters_read(lines, face, width, wide, dark):
    """A scan's lines as letters. What is read says where a line is but its
    height wavers, so its size comes from how wide its ink is, and lines of
    nearly one size, or starting at nearly one place, are given the same."""
    by = dark.shape[1] / wide
    lines = [p for x in lines for p in parts_of(x, dark, by, width)]
    for x in lines:
        x["own"] = x["w"] / (width(x["t"]) or 1)
    usual = middle([x["own"] for x in lines for _ in range(len(x["t"]) // 8) if len(x["t"]) > 12], middle(x["own"] for x in lines)) or 11
    height = middle((x["h"] for x in lines if abs(x["own"] / usual - 1) < 0.2), usual)
    others = []
    for x in lines:
        if len(x["t"]) < 4:
            x["own"] = usual * (x["h"] / height if x["h"] > height * 1.7 else 1)
        if 0.8 < x["own"] / usual < 1.2 or (len(x["t"]) < 13 and 0.7 < x["own"] / usual < 1.4 and x["h"] < height * 1.25):
            x["own"] = usual
        else:
            near = next((o for o in others if abs(x["own"] / o - 1) < 0.12), None)
            others += [] if near else [x["own"]]
            x["own"] = near or x["own"]
        x["size"] = max(4, round(x["own"] * 2) / 2)
        x["l"], x["r"] = x["x"] - x["w"] / 2, x["x"] + x["w"] / 2
    for side in ("l", "r"):
        for x in lines:
            x["to"] = middle(y[side] for y in lines if abs(y[side] - x[side]) < min(4, usual * 0.35))
        for x in lines:
            x[side] = x.pop("to")
    # Bold is told by its strokes: how wide the dark runs across the letters are.
    for x in lines:
        part = dark[max(0, int((x["y"] - x["size"] * 0.4) * by)):int((x["y"] + x["size"] * 0.4) * by), max(0, int(x["l"] * by)):int(x["r"] * by)]
        if part.size and part.mean() > 0.5:
            part = ~part
        starts = int((part[:, 1:] & ~part[:, :-1]).sum()) if part.size else 0
        x["stroke"] = max(0, part.sum() / starts - by * 0.6) / x["size"] if starts else 0  # less what a scan smears
    stroke = middle(x["stroke"] for x in lines if x["size"] == max(4, round(usual * 2) / 2) and len(x["t"]) > 3)
    out = []
    for x in lines:
        words, l, base, size = x["t"], x["l"], x["y"] + x["size"] * 0.33, x["size"]
        scale, at = (x["r"] - l) / (width(words) or 1), l
        for c in words:
            step = width(c) * scale
            if c == " ":
                out[-1]["space"] = True
            else:
                out.append({"l": at, "r": at + step, "t": base - size * 0.95, "b": base + size * 0.25, "base": base, "ch": c, "size": size, "font": face, "bold": len(words) > 2 and x["stroke"] > stroke * 1.3, "italic": False,
                            "colour": (0, 0, 0), "turned": False, "hidden": False})
            at += step
        if out:
            out[-1]["space"] = True
    return out


def lines_from(letters):
    """Letters as lines, top to bottom, each its runs of words left to right."""
    rows = []
    for c in sorted(letters, key=lambda c: (c["base"], c["l"])):
        best = None
        for row in reversed(rows[-40:]):
            small = min(c["size"], row["size"])
            if abs(c["base"] - row["base"]) < small * 0.3 or (c["size"] < row["size"] * 0.8 and row["t"] < (c["t"] + c["b"]) / 2 < row["b"] and any(-c["size"] < c["l"] - d["r"] < c["size"] * 0.6 for d in row["letters"])):
                best = row
                break
        if not best:
            best = {"base": c["base"], "size": c["size"], "t": c["t"], "b": c["b"], "letters": []}
            rows.append(best)
        best["letters"].append(c)
        if c["size"] > best["size"]:
            best.update(base=c["base"], size=c["size"])
        best["t"], best["b"] = min(best["t"], c["t"]), max(best["b"], c["b"])
    out = []
    for row in rows:
        spans, own = [], sorted(row["letters"], key=lambda c: c["l"])
        for c in own:
            c = dict(c)
            gap = c["l"] - spans[-1]["r"] if spans else 0
            if spans and gap < max(row["size"], c["size"]) * 1.1:
                last = spans[-1]["letters"][-1]
                last["space"] = bool(last.get("space") and gap > -c["size"] * 0.3) or gap > c["size"] * 0.23
                spans[-1]["letters"].append(c)
                spans[-1]["r"] = max(spans[-1]["r"], c["r"])
            else:
                spans.append({"l": c["l"], "r": c["r"], "letters": [c]})
            if c["size"] < row["size"] * 0.8 and abs(c["base"] - row["base"]) > row["size"] * 0.12:
                c["raised"] = "up" if c["base"] < row["base"] else "down"
        size = collections.Counter(c["size"] for c in own).most_common(1)[0][0]
        out.append({"l": spans[0]["l"], "r": max(s["r"] for s in spans), "t": row["t"], "b": row["b"], "base": row["base"], "size": size, "spans": spans})
    return sorted(out, key=lambda x: x["base"])


def said_by(letters):
    return "".join(c["ch"] + (" " if c.get("space") else "") for c in letters).strip()


def line_words(line):
    return " ".join(said_by(s["letters"]) for s in line["spans"])


def shapes_on(page):
    """The page's rules, boxes, coloured grounds, pictures and drawings."""
    import ctypes
    import pypdfium2.raw as raw
    tall, wide = page.get_height(), page.get_width()
    across, down, grounds, pictures, drawings = [], [], [], [], []
    red, green, blue, clear, fill, stroke, thick = ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_uint(), ctypes.c_int(), ctypes.c_int(), ctypes.c_float()

    def colour(ask, obj):
        return (red.value, green.value, blue.value) if ask(obj, red, green, blue, clear) and clear.value > 20 else None
    for obj in page.get_objects(max_depth=4):
        try:
            l, b, r, t = obj.get_bounds()
        except Exception:
            continue
        l, r, t, b = max(l, 0), min(r, wide), max(tall - t, 0), min(tall - b, tall)
        if r < l or b < t:
            continue
        if obj.type == raw.FPDF_PAGEOBJ_IMAGE:
            if r - l > 4 and b - t > 4:
                pictures.append({"l": l, "r": r, "t": t, "b": b, "obj": obj})
        elif obj.type == raw.FPDF_PAGEOBJ_SHADING:
            grounds.append((l, t, r, b, (220, 220, 220)))
        elif obj.type == raw.FPDF_PAGEOBJ_PATH:
            raw.FPDFPath_GetDrawMode(obj, fill, stroke)
            raw.FPDFPageObj_GetStrokeWidth(obj, thick)
            filled, drawn_in = colour(raw.FPDFPageObj_GetFillColor, obj) if fill.value else None, colour(raw.FPDFPageObj_GetStrokeColor, obj) if stroke.value else None
            if not filled and not drawn_in:
                continue
            w, h, ink = r - l, b - t, drawn_in or filled
            if h <= 3.2 and w >= 6:
                if ink != (255, 255, 255):
                    across.append(((t + b) / 2, l, r, ink, min(3, thick.value if drawn_in else h)))
                continue
            if w <= 3.2 and h >= 5:
                if ink != (255, 255, 255):
                    down.append(((l + r) / 2, t, b, ink, min(3, thick.value if drawn_in else w)))
                continue
            kinds = [raw.FPDFPathSegment_GetType(raw.FPDFPath_GetPathSegment(obj, i)) for i in range(min(400, raw.FPDFPath_CountSegments(obj)))]
            if raw.FPDF_SEGMENT_BEZIERTO in kinds or len(kinds) > 6 or len(kinds) < 4:
                if w > 1.5 and h > 1.5:
                    drawings.append((l, t, r, b))
                continue
            if filled:
                grounds.append((l, t, r, b, filled))
            if drawn_in and drawn_in != (255, 255, 255):
                p = thick.value / 2
                across += [((t + p), l, r, drawn_in, min(3, thick.value)), ((b - p), l, r, drawn_in, min(3, thick.value))]
                down += [((l + p), t, b, drawn_in, min(3, thick.value)), ((r - p), t, b, drawn_in, min(3, thick.value))]
    return {"across": across, "down": down, "grounds": [g for g in grounds if g[4] != (255, 255, 255)], "pictures": pictures, "drawings": drawings}


def scanned_pages(doc, read):
    """The letters of each page that was read, and its dots: {page: (letters, dots)}."""
    scans = {}
    for n in read:
        if n < len(doc):
            im = doc[n].render(scale=1400 / doc[n].get_width()).to_pil()
            lean = lean_seen(im)
            scans[n] = (read_lines(read[n], doc[n], lean), dots(im, lean))
    face, width = face_of([(x["w"], x["t"]) for lines, _ in scans.values() for x in lines]) if scans else ("", None)
    return {n: (letters_read(lines, face, width, doc[n].get_width(), dark), dark) for n, (lines, dark) in scans.items()}


def dots(im, lean):
    """Which dots of a scanned page are ink, straightened."""
    import numpy
    im = im.convert("L")
    return numpy.asarray(im.rotate(lean, fillcolor=255) if lean else im) < min(170, middle(numpy.asarray(im.resize((60, 80))).ravel().tolist(), 255) - 50)


def rules_seen(dark, wide):
    """The ruled lines of a scanned table, from the dots themselves."""
    import numpy
    by = dark.shape[1] / wide

    def runs(rows, least):
        """Long dark stretches along each row: (row, from, to), those on touching rows as one."""
        found = []
        for y in range(rows.shape[0]):
            row = rows[y]
            if row.sum() < least:
                continue
            edges = numpy.flatnonzero(numpy.diff(numpy.concatenate(([0], row.view(numpy.int8), [0]))))
            for a, b in zip(edges[::2], edges[1::2]):
                if b - a >= least * 0.35:
                    if found and any(y - f[1] <= 4 and a < f[3] + 12 and b > f[2] - 12 for f in found[-30:]):
                        f = next(f for f in reversed(found[-30:]) if y - f[1] <= 4 and a < f[3] + 12 and b > f[2] - 12)
                        f[1], f[2], f[3] = y, min(f[2], a), max(f[3], b)
                    else:
                        found.append([y, y, a, b])
        return [((f[0] + f[1]) / 2, f[2], f[3]) for f in found if f[3] - f[2] >= least and f[1] - f[0] <= 14]
    across = [(y / by, a / by, b / by, (0, 0, 0), 0.5) for y, a, b in runs(dark, 110)]
    down = [(x / by, a / by, b / by, (0, 0, 0), 0.5) for x, a, b in runs(dark.T.copy(), 45)]
    return across, [d for d in down if any(abs(a[0] - d[1]) < 8 or abs(a[0] - d[2]) < 8 for a in across)]


# ---- Tables ----

def together(values, near=3):
    """Places that are nearly one, as one."""
    out = []
    for v in sorted(values):
        if out and v - out[-1][-1] <= near:
            out[-1].append(v)
        else:
            out.append([v])
    return [sum(g) / len(g) for g in out]


def grids(shapes):
    """Tables with ruled lines: where their rows and columns part, and which
    cells run over several."""
    rules = [("a", y, a, b, c, w) for y, a, b, c, w in shapes["across"]] + [("d", x, a, b, c, w) for x, a, b, c, w in shapes["down"]]
    groups = list(range(len(rules)))

    def of(i):
        while groups[i] != i:
            groups[i] = groups[groups[i]]
            i = groups[i]
        return i
    for i, one in enumerate(rules):
        for j in range(i):
            two = rules[j]
            if one[0] == two[0]:
                meet = abs(one[1] - two[1]) < 2 and one[2] < two[3] + 3 and one[3] > two[2] - 3
            else:
                meet = two[2] - 3 < one[1] < two[3] + 3 and one[2] - 3 < two[1] < one[3] + 3
            if meet:
                groups[of(i)] = of(j)
    clusters = collections.defaultdict(list)
    for i, rule in enumerate(rules):
        clusters[of(i)].append(rule)
    tables, loose = [], []
    for own in clusters.values():
        rows, cols = together(r[1] for r in own if r[0] == "a"), together(r[1] for r in own if r[0] == "d")
        if len(rows) > 1 and len(cols) > 1 and rows[-1] - rows[0] > 8 and cols[-1] - cols[0] > 20:
            tables.append({"rows": rows, "cols": cols, "rules": own})
        else:
            loose += [r for r in own if r[0] == "a"]
    kept = []
    for r in sorted(loose, key=lambda r: r[1]):
        if not any(abs(r[1] - k[1]) < 2.5 and r[2] < k[3] and k[2] < r[3] for k in kept):
            kept.append(r)
    return tables, kept


def whole_grid(table, lines):
    """A scan breaks thin lines. Where most of a grid was seen the rest is
    taken as there too, unless words run across it."""
    rows, cols, rules = table["rows"], table["cols"], table["rules"]
    def solid_line(kind, at, a, b):
        return sum(max(0, min(r[3], b) - max(r[2], a)) for r in rules if r[0] == kind and abs(r[1] - at) < 3) > (b - a) * 0.5
    rows, cols = [y for y in rows if solid_line("a", y, cols[0], cols[-1])], [x for x in cols if solid_line("d", x, rows[0], rows[-1])]
    if len(rows) < 2 or len(cols) < 2:
        return
    table["rows"], table["cols"] = rows, cols
    want = [("a", y, a, b) for y in rows for a, b in zip(cols, cols[1:])] + [("d", x, a, b) for x in cols for a, b in zip(rows, rows[1:])]
    seen = [w for w in want if any(r[0] == w[0] and abs(r[1] - w[1]) < 3 and r[2] - 4 < (w[2] + w[3]) / 2 < r[3] + 4 for r in rules)]
    if len(seen) > len(want) * 0.6:
        spans = [(s["l"], s["r"], x["base"] - x["size"] * 0.3) for x in lines for s in x["spans"]]
        table["rules"] = [(*w, (0, 0, 0), 0.5) for w in want if w in seen or w[0] == "a" or not any(l < w[1] - 3 and r > w[1] + 3 and w[2] < y < w[3] for l, r, y in spans)]


def standing(lines):
    """Runs that stand over one another down the page are a column."""
    columns = []
    for l, r in sorted((s["l"], s["r"]) for x in lines for s in x["spans"]):
        if columns and l < columns[-1][1] - 1:
            columns[-1][1] = max(columns[-1][1], r)
        else:
            columns.append([l, r])
    return columns


def cells_of(table):
    """[(row, column, rows it takes, columns it takes)], from which lines are drawn."""
    rows, cols, rules = table["rows"], table["cols"], table["rules"]
    if table.get("open"):
        return [(i, j, 1, 1) for i in range(len(rows) - 1) for j in range(len(cols) - 1)]

    def parted(kind, at, a, b):
        mid = (a + b) / 2
        return any(r[0] == kind and abs(r[1] - at) < 3 and r[2] - 2 < mid < r[3] + 2 for r in rules)
    taken, out = set(), []
    for i in range(len(rows) - 1):
        for j in range(len(cols) - 1):
            if (i, j) in taken:
                continue
            w = h = 1
            while j + w < len(cols) - 1 and (i, j + w) not in taken and not parted("d", cols[j + w], rows[i], rows[i + 1]):
                w += 1
            while i + h < len(rows) - 1 and not any(parted("a", rows[i + h], cols[k], cols[k + 1]) for k in range(j, j + w)):
                h += 1
            taken |= {(a, b) for a in range(i, i + h) for b in range(j, j + w)}
            out.append((i, j, h, w))
    return out


def bands(lines):
    """Lines as a table's rows: a cell of two lines beside a cell of one puts
    the one between the two, so lines nearer than a line's height are one row."""
    out = []
    for x in lines:
        near = [y for y in out[-1]["lines"] if x["base"] - y["base"] < min(x["size"], y["size"]) * 0.85] if out else []
        if near and not any(a["l"] < b["r"] and b["l"] < a["r"] for y in near for a in y["spans"] for b in x["spans"]):
            out[-1]["lines"].append(x)
        else:
            out.append({"lines": [x]})
    for b in out:
        own = b["lines"]
        b["spans"], b["base"], b["last"], b["size"] = [s for x in own for s in x["spans"]], own[0]["base"], own[-1]["base"], own[0]["size"]
        b["t"], b["b"], b["l"], b["r"] = min(x["t"] for x in own), max(x["b"] for x in own), min(x["l"] for x in own), max(x["r"] for x in own)
        b["wide"], b["listed"] = len(standing([b])), listed(own[0]) if len(own) == 1 else None
    return out


def plain_tables(lines, loose, grounds):
    """Tables with no lines down: rows one under another whose runs of words
    stand in the same columns, with the lines and coloured rows they have."""
    found, i, rows = [], 0, bands(lines)

    def edge(a, b):
        """A line or a coloured row's edge between two rows."""
        lo, hi = a["last"], b["base"] - b["size"] * 0.6
        at = [r[1] for r in loose if lo < r[1] < hi + 2 and r[2] < b["r"] and r[3] > b["l"]]
        return at[0] if at else next((y for g in grounds if g[0] < b["r"] and g[2] > b["l"] for y in (g[3], g[1]) if lo < y < hi + 2), None)
    while i < len(rows):
        if rows[i]["wide"] < 2 or rows[i]["listed"]:
            i += 1
            continue
        j, quiet = i + 1, 0
        while j < len(rows) and rows[j]["base"] - rows[j - 1]["last"] < max(34, rows[j]["size"] * 3.2):
            trial = [x for x in rows[i:j + 1] if x["wide"] > 1]
            if rows[j]["wide"] > 1:
                if len(standing(trial)) < max(2, len(standing(trial[:-1])) - (len(trial) < 3)):
                    break
                quiet = 0
            else:  # a cell that runs on to a second line, under its own column
                own = standing(trial)
                if quiet > 1 or not any(c[0] - 3 <= rows[j]["l"] and rows[j]["r"] <= c[1] + 3 for c in own):
                    break
                quiet += 1
            j += 1
        block = rows[i:j - quiet] if quiet and not (quiet == 1 and rows[j - 1]["base"] - rows[j - 2]["last"] < rows[j - 1]["size"] * 1.4 and j - i > 2) else rows[i:j]
        several, columns = [x for x in block if x["wide"] > 1], []
        columns = standing(several)
        l, r = columns[0][0], columns[-1][1]
        own = [q for q in loose if block[0]["t"] - 8 < q[1] < block[-1]["b"] + 8 and q[2] < l + 4 and q[3] > r - 4]
        lit = [g for g in grounds if g[0] < l + 4 and g[2] > r - 4 and any(g[1] < (b["t"] + b["b"]) / 2 < g[3] for b in block) and g[3] - g[1] < 80]
        if len(columns) >= 2 and len(several) >= (2 if own or lit else 3):
            cols = [l - 4] + [max(a[1] + 1, min((a[1] + b[0]) / 2, b[0] - 4)) for a, b in zip(columns, columns[1:])] + [max(r, max(x["r"] for x in block)) + 4]
            for q in own:
                cols[0], cols[-1] = min(cols[0], q[2]), max(cols[-1], q[3])
            for g in lit:
                cols[0], cols[-1] = min(cols[0], g[0]), max(cols[-1], g[2])
            first, last = block[0], block[-1]
            tops = [min([q[1] for q in own if q[1] < first["base"] - first["size"] * 0.6] + [g[1] for g in lit if g[1] < first["base"]] + [first["t"] - 0.5])]
            for a, b in zip(block, block[1:]):
                at = edge(a, b)
                if at or b["wide"] > 1:
                    tops.append(at or (a["b"] + b["t"]) / 2)
            foot = max([q[1] for q in own if q[1] > last["last"]] + [g[3] for g in lit if g[3] > last["last"]] + [last["b"] + 0.5])
            inside = [q for q in loose if tops[0] - 3 < q[1] < foot + 3 and q[2] > cols[0] - 4 and q[3] < cols[-1] + 4]
            found.append({"rows": tops + [foot], "cols": cols, "rules": inside, "open": True})
            i = j
        else:
            i += 1
    return found


def parting(lines, left, right, grounds):
    """Two parts of a page that go their own way side by side, a panel and the
    page proper: (from line, to line, where they part), or None."""
    best = None
    for x in {round(s["l"]) - 5 for y in lines for s in y["spans"] if left + (right - left) * 0.15 < s["l"] < right - (right - left) * 0.15}:
        a = 0
        while a < len(lines):
            b = a
            while b < len(lines) and not any(s["l"] < x + 4 and s["r"] > x - 4 for s in lines[b]["spans"]):
                b += 1
            own = lines[a:b]
            one, two = [y for y in own if y["l"] < x], [y for y in own if y["r"] > x]
            both = sum(y in two for y in one)
            panel = any((abs(g[2] - x) < 60 and g[0] <= left or abs(g[0] - x) < 60 and g[2] >= right) for g in grounds)
            if min(len(one), len(two)) >= (3 if panel else 6) and (panel or both < min(len(one), len(two)) * 0.5) and (not best or min(len(one), len(two)) > best[0]):
                best = (min(len(one), len(two)), a, b - 1, x)
            a = b + 1
    return best and best[1:]


# ---- Paragraphs ----

def listed(line):
    """What a line of a list begins with: (mark, where its words begin, how
    many letters are the mark)."""
    letters = [c for s in line["spans"] for c in s["letters"]]
    if len(letters) < 3:
        return None
    first = letters[0]
    gap = letters[1]["l"] - first["r"]
    if first["ch"] in BULLETS and gap > first["size"] * 0.3 and (first["ch"] not in "-–—*o·" or gap > first["size"] * 0.4):
        return ("•", letters[1]["l"], 1)
    n, mark = 0, ""
    for n, c in enumerate(letters[:6], 1):
        mark += c["ch"]
        if c.get("space") or (n < len(letters) and letters[n]["l"] - c["r"] > c["size"] * 0.3):
            break
    if n < len(letters) and NUMBERED.fullmatch(mark) and letters[n]["l"] - letters[n - 1]["r"] > first["size"] * 0.35:
        return (mark, letters[n]["l"], n)
    return None


def look_of(line):
    c = collections.Counter((c["bold"], c["font"], c["colour"]) for s in line["spans"] for c in s["letters"])
    return (line["size"], *c.most_common(1)[0][0])


def paragraphs(lines, left, right):
    """Lines as paragraphs. A line goes on into the next when the next one's
    first word would not have fitted on it."""
    out = []
    for x in lines:
        mark, now = listed(x), out[-1] if out else None
        if now and not mark and len(now["lines"]) == 1 and len(now["lines"][0]["spans"]) == 2 and len(x["spans"]) == 1 and abs(x["l"] - now["lines"][0]["spans"][1]["l"]) < 2 and x["base"] - now["lines"][0]["base"] < x["size"] * 1.95:
            now["hang"] = now["lines"][0]["spans"][1]["l"]  # a word, and what it means beside it
        if now and not mark and len(x["spans"]) == 1 and (now.get("mark") or now.get("hang") or len(now["lines"][-1]["spans"]) == 1):
            last = now["lines"][-1]
            pitch, size = x["base"] - last["base"], x["size"]
            first_word = 0
            for c in x["spans"][0]["letters"]:
                first_word = c["r"] - x["l"]
                if c.get("space"):
                    break
            hang = now["mark"][1] if now.get("mark") else now.get("hang")
            edge = max([right] if hang is None and not now.get("narrow") else [max(r["r"] for r in now["lines"])] + [right])
            centred = abs((x["l"] + x["r"]) / 2 - (last["l"] + last["r"]) / 2) < 2 and abs(x["l"] - last["l"]) > 3
            same = abs(size - last["size"]) < 0.6 and (hang is not None or look_of(x)[1:2] == look_of(last)[1:2])
            close = pitch < max(size, last["size"]) * 1.95 and (len(now["lines"]) < 2 or abs(pitch - (last["base"] - now["lines"][-2]["base"])) < size * 0.3)
            under = abs(x["l"] - hang) < size * 0.6 if hang is not None else centred or abs(x["l"] - last["l"]) < 2 or (len(now["lines"]) == 1 and last["l"] > x["l"] and last["l"] - x["l"] < size * 4)
            full = last["r"] + size * 0.25 + first_word > edge - size * 0.4
            if same and close and under and full:
                now["lines"].append(x)
                continue
        out.append({"lines": [x], "mark": mark})
    for p in out:
        settle(p, left, right)
    return out


def settle(p, left, right):
    """Which side a paragraph is set to, and how far in it stands."""
    own, mid = p["lines"], (left + right) / 2
    p["size"], p["base"] = middle(x["size"] for x in own), own[0]["base"]
    p["pitch"] = middle((b["base"] - a["base"] for a, b in zip(own, own[1:])), p["size"] * 1.2)
    p["t"], p["b"], p["l"], p["r"] = own[0]["t"], own[-1]["b"], min(x["l"] for x in own), max(x["r"] for x in own)
    p["align"], p["first"] = "left", 0
    centres = [(x["l"] + x["r"]) / 2 for x in own]
    if p.get("hang"):
        p["l"], p["first"] = p["hang"], own[0]["l"] - p["hang"]
        return
    if p["mark"] or len(own[0]["spans"]) > 1:
        return
    if len(own) == 1:
        if abs(centres[0] - mid) < 3 and p["l"] > left + 12:
            p["align"] = "center"
        elif abs(p["r"] - right) < 3 and p["l"] > mid - (right - left) * 0.1:
            p["align"] = "right"
    elif max(centres) - min(centres) < 3 and max(x["l"] for x in own) - p["l"] > 3:
        p["align"] = "center"
    elif p["r"] - min(x["r"] for x in own) < 2 and (max(x["l"] for x in own[1:]) - min(x["l"] for x in own[1:]) > 6 or own[1]["l"] - own[0]["l"] > 6):
        p["align"] = "right"
    else:
        rest = own[1:]
        p["first"] = own[0]["l"] - min(x["l"] for x in rest)
        p["l"] = min(x["l"] for x in rest)
        if max(x["r"] for x in own[:-1]) - min(x["r"] for x in own[:-1]) < 1.5 and (len(own) > 2 or abs(own[0]["r"] - right) < 1.2):
            p["align"] = "justify"


# ---- A page as its parts, in reading order ----

def within(c, box, slack=1):
    x, y = (c["l"] + c["r"]) / 2, (c["t"] + c["b"]) / 2
    return box[0] - slack <= x <= box[2] + slack and box[1] - slack <= y <= box[3] + slack


def small_marks(shapes, letters):
    """A dot drawn before a line is a bullet, and a line drawn along the foot
    of some words is their underline."""
    left = []
    for d in shapes["drawings"]:
        w, h = d[2] - d[0], d[3] - d[1]
        own = [c for c in letters if d[2] + 1 < c["l"] < d[2] + 34 and c["t"] - 1 < (d[1] + d[3]) / 2 < c["base"] + 1] if 1.5 < w < 8 and abs(w - h) < 1.5 and len(shapes["drawings"]) < 300 else []
        first = min(own, key=lambda c: c["l"], default=None)
        if first and not any(c["r"] > d[0] - 60 and c["l"] < d[0] and abs(c["base"] - first["base"]) < 1 for c in letters):
            letters.append({**first, "l": d[0], "r": d[2], "ch": "•", "space": True, "bold": False, "italic": False})
        else:
            left.append(d)
    shapes["drawings"], rules = left, []
    for y, a, b, colour, thick in shapes["across"]:
        own = [c for c in letters if a - 1.5 <= (c["l"] + c["r"]) / 2 <= b + 1.5 and -0.5 < y - c["base"] < c["size"] * 0.35]
        if own and b - a <= max(c["r"] for c in own) - min(c["l"] for c in own) + 4 and sum(c["r"] - c["l"] for c in own) > (b - a) * 0.6:
            for c in own:
                c["under"] = True
        else:
            rules.append((y, a, b, colour, thick))
    shapes["across"] = rules


def drawn_parts(shapes, wide, tall):
    """Charts and logos drawn with lines: the shapes that lie together, to be
    kept as one picture. A few strokes alone are left out."""
    boxes = [list(b) + [1] for b in shapes["drawings"] if (b[2] - b[0]) * (b[3] - b[1]) < wide * tall * 0.8]
    joined = True
    while joined:
        joined = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                a, b = boxes[i], boxes[j]
                if a[0] < b[2] + 10 and b[0] < a[2] + 10 and a[1] < b[3] + 10 and b[1] < a[3] + 10:
                    boxes[i] = [min(a[0], b[0]), min(a[1], b[1]), max(a[2], b[2]), max(a[3], b[3]), a[4] + b[4]]
                    del boxes[j]
                    joined = True
                    break
            if joined:
                break
    return [b[:4] for b in boxes if b[2] - b[0] > 14 and b[3] - b[1] > 14]


def halves(lines, left, right):
    """Two columns of running words side by side: (from line, to line, where
    the first ends, where the second begins), or None."""
    pairs = [x for x in lines if len(x["spans"]) == 2]
    if len(pairs) < 5:
        return None
    gap = (middle(x["spans"][0]["r"] for x in pairs), middle(x["spans"][1]["l"] for x in pairs))
    start = collections.Counter(round(x["spans"][1]["l"]) for x in pairs).most_common(1)[0][0]
    good = [x for x in pairs if abs(x["spans"][1]["l"] - start) < 14 and x["spans"][0]["r"] < start - 6]
    if len(good) < len(pairs) * 0.8 or not left + (right - left) * 0.25 < start < left + (right - left) * 0.75:
        return None
    ends = max(x["spans"][0]["r"] for x in good)
    # Running words fill their column; a table's short entries don't.
    if gap[0] - left < (ends - left) * 0.72 or middle(x["spans"][1]["r"] for x in good) - start < (right - start) * 0.72:
        return None
    a, b = lines.index(good[0]), lines.index(good[-1])
    while a > 0 and lines[a - 1]["spans"][-1]["r"] < start - 6 and lines[a - 1]["l"] < start and lines[a]["base"] - lines[a - 1]["base"] < 24 and lines[a - 1]["size"] < lines[a]["size"] * 1.4:
        a -= 1
    while b < len(lines) - 1 and (lines[b + 1]["r"] < start - 6 or lines[b + 1]["l"] > start - 3):
        b += 1
    if any(s["l"] < start - 6 and s["r"] > start for x in lines[a:b + 1] for s in x["spans"]):
        return None
    return a, b, ends, start


def tabled(table, letters, grounds):
    """A table with its cells' own paragraphs."""
    rows, cols, cells = table["rows"], table["cols"], []
    for i, j, h, w in cells_of(table):
        box = (cols[j], rows[i], cols[j + w], rows[i + h])
        inside = lines_from([c for c in letters if within(c, box, 0)])
        lit = [g for g in grounds if g[0] < (box[0] + box[2]) / 2 < g[2] and g[1] < (box[1] + box[3]) / 2 < g[3]]
        cells.append({"at": (i, j, h, w), "box": box, "ground": lit[-1][4] if lit else None, "lines": inside})
    # A column's words share an edge: figures often the right one.
    for j in range(len(cols) - 1):
        own = [c for c in cells if c["at"][1] == j and c["at"][3] == 1 and c["lines"]]
        lefts, rights = [min(x["l"] for x in c["lines"]) for c in own], [max(x["r"] for x in c["lines"]) for c in own]
        side = "right" if len(own) > 1 and max(rights) - min(rights) < 2.5 < max(lefts) - min(lefts) else None
        for c, a, b in zip(own, lefts, rights):
            c["side"] = side or ("right" if len(own) > 2 and abs(b - middle(rights)) < 1.5 and abs(a - middle(lefts)) > 3 else None)
    for c in cells:
        l, r = c["box"][0], c["box"][2]
        inset = min([x["l"] - l for x in c["lines"]] + [6])
        c["paragraphs"] = paragraphs(c["lines"], l + max(0, inset), r - max(0, inset))
        for p in c["paragraphs"]:
            if c.get("side") and len(p["lines"]) == 1:
                p["align"] = c["side"]
            elif p["align"] == "right" and not c.get("side"):
                p["align"] = "left"
    return {"kind": "table", "t": rows[0], "b": rows[-1], "l": cols[0], "r": cols[-1], "rows": rows, "cols": cols, "cells": cells, "rules": table["rules"]}


def solid(g):
    from PIL import Image
    held = io.BytesIO()
    Image.new("RGB", (4, 4), tuple(g[4])).save(held, "PNG")
    return {"kind": "pinned", "l": g[0], "t": g[1], "r": g[2], "b": g[3], "data": held.getvalue(), "deep": True}


def side_by_side(own, x, loose, grounds, left, right):
    """A panel and the page beside it, as one row of two cells with no lines:
    each side then flows on its own. Returns it and the colours behind it."""
    cells, pins, t, b = [], [], own[0]["t"], own[-1]["b"]
    for k, (l, r) in enumerate(((left, x), (x, right))):
        lines = lines_from([c for y in own for s in y["spans"] for c in s["letters"] if (c["l"] < x) == (k == 0)])
        ruled = [q for q in loose if t < q[1] < b + 6 and q[2] > l - 30 and q[3] < r + 30]
        inner = (min(y["l"] for y in lines), max([y["r"] for y in lines] + [q[3] for q in ruled]) if k == 0 else right)
        parts = ordered(lines, [], [], ruled, grounds, *inner)
        pins += [p for p in parts if p["kind"] == "pinned"]
        cells.append({"at": (0, k, 1, 1), "box": (l, t, r, b), "ground": None, "edge": min(r, inner[1]), "paragraphs": [p for p in parts if p["kind"] == "words"]})
    return {"kind": "table", "layout": True, "t": t, "b": b, "l": left, "r": right, "rows": [t, b], "cols": [left, x, right], "cells": cells, "rules": []}, pins


def ordered(lines, tables, pictures, loose, grounds, left, right):
    blocks = [{"kind": "words", **p, "rule": None} for p in paragraphs(lines, left, right)] + tables + pictures
    for p in blocks:
        if p["kind"] == "words":
            lit = [g for g in grounds if g[1] - 1 <= (p["t"] + p["b"]) / 2 <= g[3] + 1 and g[0] <= p["l"] + 2 and g[2] >= p["r"] - 2]
            p["ground"] = lit[-1] if lit else None
    # Colour behind one paragraph is that paragraph's; behind several, it is a panel of its own.
    for g in {p["ground"] for p in blocks if p.get("ground")}:
        own = [p for p in blocks if p.get("ground") == g]
        panel = len(own) > 1 or g[3] - g[1] > (own[0]["b"] - own[0]["t"]) * 1.6 or g[2] - g[0] < (right - left) * 0.9
        for p in own:
            p["ground"] = None if panel else g[4]
        if panel:
            blocks.append(solid(g))
    blocks.sort(key=lambda x: x["t"])
    # A line across the page belongs to the words above it, or to those below.
    for _, y, a, b, colour, thick in sorted(loose, key=lambda r: r[1]):
        if b - a < (right - left) * 0.3:
            continue
        above = [p for p in blocks if p["kind"] == "words" and p["b"] <= y + 3 and not p.get("under")]
        below = [p for p in blocks if p["kind"] == "words" and p["t"] >= y - 3]
        if above and y - above[-1]["b"] < 14 or (above and not below):
            p = above[-1]
            p["under"] = (colour, thick, min(20, max(0, y - p["lines"][-1]["base"] - p["pitch"] * 0.2)))
        elif below:
            p = below[0]
            p["over"] = (colour, thick, min(20, max(0, p["base"] - p["pitch"] * 0.8 - y)))
    return blocks


def room(part, side):
    """What a line above or below a paragraph takes of the page."""
    return round(part[side][2]) + part[side][1] if part.get(side) else 0


# ---- The Word document ----

def rgb(c):
    return "%02X%02X%02X" % tuple(c)


class Writer:
    def __init__(self, usual):
        import docx
        from docx.shared import Pt, RGBColor
        self.doc, self.usual, self.lists, self.pinned = docx.Document(), usual, {}, 0
        style = self.doc.styles["Normal"]
        style.font.name, style.font.size = usual[1] or "Calibri", Pt(usual[0])
        style.paragraph_format.space_after = style.paragraph_format.space_before = Pt(0)
        self.hyphened, self.sizes = set(), []
        for level in (1, 2, 3):
            style = self.doc.styles[f"Heading {level}"]
            fonts = style.element.get_or_add_rPr().get_or_add_rFonts()
            fonts.attrib.clear()
            style.font.name, style.font.bold, style.font.size = usual[1] or "Calibri", False, Pt(usual[0])
            style.font.color.rgb = RGBColor(0, 0, 0)

    def level(self, part):
        """Which heading a paragraph is, by its size and weight, or None."""
        size, usual, first = part["size"], self.usual[0], part["lines"][0]
        if part.get("mark") or part.get("hang"):
            return None
        if size in self.sizes and len(part["lines"]) < 4:
            return self.sizes.index(size) + 1
        words = line_words(first)
        if len(part["lines"]) == 1 and len(first["spans"]) == 1 and size >= usual - 0.6 and all(c["bold"] for c in first["spans"][0]["letters"]) and len(words) < 90 and not re.search(r"[.,;]$", words):
            return min(3, len(self.sizes) + 1)

    def el(self, tag, **attrs):
        from docx.oxml import OxmlElement
        from docx.oxml.ns import qn
        e = OxmlElement(tag)
        for k, v in attrs.items():
            e.set(qn("w:" + k), str(v))
        return e

    def numbering(self, mark, look, left, hang):
        """A real list in Word, so that a line added to it is numbered."""
        kind = "bullet" if mark == "•" else "decimal" if re.search(r"\d", mark) else "lowerRoman" if re.fullmatch(r"\(?[ivx]+[.)]", mark) and mark.strip("().") in ("i", "ii", "iii", "iv") else "upperRoman" if re.fullmatch(r"\(?(I|II|III|IV)[.)]", mark) else "upperLetter" if mark.strip("().").isupper() else "lowerLetter"
        inner = mark.strip("().")
        count = 1 if kind == "bullet" else int(inner) if kind == "decimal" else {"i": 1, "ii": 2, "iii": 3, "iv": 4}.get(inner.lower(), 1) if "Roman" in kind else ord(inner.lower()[0]) - 96
        key = (kind, mark.replace(inner, "%") if kind != "bullet" else "•", round(left / 8), look["bold"], look["size"], look["colour"])
        held = self.lists.get(key)
        if held and (kind == "bullet" or held["next"] == count):
            held["next"] += 1
            return held["id"]
        part = self.doc.part.numbering_part.element
        n = 100 + len(part.findall(self.el("w:abstractNum").tag))
        abstract = self.el("w:abstractNum", abstractNumId=n)
        abstract.append(self.el("w:multiLevelType", val="singleLevel"))
        lvl = self.el("w:lvl", ilvl=0)
        lvl.append(self.el("w:start", val=count))
        lvl.append(self.el("w:numFmt", val=kind))
        lvl.append(self.el("w:lvlText", val="•" if kind == "bullet" else mark.replace(inner, "%1", 1)))
        lvl.append(self.el("w:lvlJc", val="left"))
        pr = self.el("w:pPr")
        pr.append(self.el("w:ind", left=round(left * 20), hanging=round(hang * 20)))
        lvl.append(pr)
        face = self.el("w:rPr")
        if look["font"] and kind != "bullet":
            face.append(self.el("w:rFonts", ascii=look["font"], hAnsi=look["font"], cs=look["font"]))
        if look["bold"]:
            face.append(self.el("w:b"))
        face.append(self.el("w:color", val=rgb(look["colour"])))
        face.append(self.el("w:sz", val=round(look["size"] * 2)))
        lvl.append(face)
        abstract.append(lvl)
        first = part.find(self.el("w:num").tag)
        first.addprevious(abstract) if first is not None else part.append(abstract)
        num = self.el("w:num", numId=n)
        num.append(self.el("w:abstractNumId", val=n))
        part.append(num)
        self.lists[key] = {"id": n, "next": count + 1}
        return n

    def letters(self, p, letters, skip=0, own=None):
        """Letters as runs, a run for each look."""
        from docx.shared import Pt, RGBColor
        from docx.oxml.ns import qn
        run, before, words = None, None, []

        def close():
            if not words:
                return
            size, font, bold, italic, colour, raised, link, under = before
            r = p.add_run("".join(words))
            if size != self.usual[0] and not raised:
                r.font.size = Pt(size)
            if font and font != self.usual[1]:
                r.font.name = font
                r._r.get_or_add_rPr().get_or_add_rFonts().set(qn("w:eastAsia"), font)
            if bold is not None:
                r.bold = bold
            if italic:
                r.italic = True
            if colour != (0, 0, 0) or own:
                r.font.color.rgb = RGBColor(*colour)
            if raised == "up":
                r.font.superscript = True
            elif raised == "down":
                r.font.subscript = True
            if under:
                r.underline = True
            if link:
                h = self.el("w:hyperlink")
                h.set(qn("r:id"), p.part.relate_to(link, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", is_external=True))
                r._r.addprevious(h)
                h.append(r._r)
            words.clear()
        for c in letters[skip:]:
            look = (c["size"], c["font"], True if c["bold"] else False if own else None, c["italic"], c["colour"], c.get("raised"), c.get("link"), bool(c.get("under")))
            if look != before:
                close()
                before = look
            words.append(c.get("instead") or c["ch"])
            if c.get("space"):
                words.append(" ")
        close()

    def words(self, p, part, left, right, before=0, heading=None):
        """Fills paragraph `p`. `left` and `right` are the edges it is measured from."""
        from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT
        from docx.shared import Pt
        f, own = p.paragraph_format, part["lines"]
        f.line_spacing_rule, f.line_spacing = WD_LINE_SPACING.EXACTLY, Pt(round(part["pitch"], 1))
        f.space_before, f.widow_control = Pt(round(max(0, before), 1)), False
        if heading:
            p.style = self.doc.styles[f"Heading {heading}"]
            f.space_after = Pt(0)
        f.alignment = {"left": WD_ALIGN_PARAGRAPH.LEFT, "center": WD_ALIGN_PARAGRAPH.CENTER, "right": WD_ALIGN_PARAGRAPH.RIGHT, "justify": WD_ALIGN_PARAGRAPH.JUSTIFY}[part["align"]]
        skip, mark = 0, part.get("mark")
        if mark:
            skip, begin = mark[2], own[0]["spans"][0]["l"]
            n = self.numbering(mark[0], own[0]["spans"][0]["letters"][0], mark[1] - left, mark[1] - begin)
            pr = p._p.get_or_add_pPr()
            num = self.el("w:numPr")
            num.append(self.el("w:ilvl", val=0))
            num.append(self.el("w:numId", val=n))
            pr._insert_numPr(num)
            f.left_indent, f.first_line_indent = Pt(round(mark[1] - left, 1)), Pt(round(begin - mark[1], 1))
        elif part["align"] in ("left", "justify"):
            if abs(part["l"] - left) > 1.5:
                f.left_indent = Pt(round(part["l"] - left, 1))
            if abs(part["first"]) > 1.5:
                f.first_line_indent = Pt(round(part["first"], 1))
        elif part["align"] == "center" and abs((part["l"] + part["r"]) / 2 - (left + right) / 2) > 3:
            shift = (part["l"] + part["r"]) - (left + right)
            f.left_indent, f.right_indent = Pt(max(0, shift)), Pt(max(0, -shift))
        if len(own) > 1 and part["align"] != "center" and right - part["r"] > part["size"] * 3:
            f.right_indent = Pt(round(right - part["r"] - part["size"] * 0.6, 1))
        letters, tabs = [], []
        for n, x in enumerate(own):
            for k, s in enumerate(x["spans"]):
                more = [dict(c) for c in s["letters"]]
                if k and not (mark and n == 0 and k == 1 and len(x["spans"][0]["letters"]) <= mark[2]):
                    at_end = k == len(x["spans"]) - 1 and abs(s["r"] - right) < 4 and s["r"] - s["l"] < (right - left) * 0.5 and not part.get("hang")
                    tabs.append((s["r"] - left if at_end else s["l"] - left, at_end))
                    letters[-1].pop("space", None)
                    letters.append({**more[0], "instead": "\t", "space": False, "link": None})
                letters += more
            if n < len(own) - 1 and letters:
                nxt = own[n + 1]["spans"][0]["letters"][0]["ch"]
                last = letters[-1]
                if last.get("soft") and len(letters) > 1 and letters[-2]["ch"].isalpha() and nxt.islower():
                    # Parted to fit the line, unless the document writes it with a hyphen elsewhere.
                    parts = re.search(r"\w+$", said_by(letters[-30:-1])), re.match(r"\w+", said_by(own[n + 1]["spans"][0]["letters"][:30]))
                    if not (parts[0] and parts[1] and f"{parts[0][0]}-{parts[1][0]}".lower() in self.hyphened):
                        letters.pop()
                elif not (ord(last["ch"][-1]) > 0x2e80 and ord(nxt[0]) > 0x2e80 or last["ch"] in "-–—/"):
                    last["space"] = True
        for at, end in tabs:
            f.tab_stops.add_tab_stop(Pt(round(at, 1)), WD_TAB_ALIGNMENT.RIGHT if end else WD_TAB_ALIGNMENT.LEFT)
        if letters:
            letters[-1]["space"] = False
        self.letters(p, letters, skip, own=heading)
        self.edges(p, part)
        return p

    def edges(self, p, part):
        pr = p._p.get_or_add_pPr()
        if part.get("under") or part.get("over"):
            box = self.el("w:pBdr")
            for side, at in (("top", "over"), ("bottom", "under")):
                if part.get(at):
                    colour, thick, gap = part[at]
                    box.append(self.el(f"w:{side}", val="single", sz=max(4, round(thick * 8)), space=round(gap), color=rgb(colour)))
            pr.insert_element_before(box, "w:shd", "w:tabs", "w:suppressAutoHyphens", "w:spacing", "w:ind", "w:jc", "w:rPr", "w:sectPr")
        if part.get("ground"):
            pr.insert_element_before(self.el("w:shd", val="clear", color="auto", fill=rgb(part["ground"])), "w:tabs", "w:suppressAutoHyphens", "w:spacing", "w:ind", "w:jc", "w:rPr", "w:sectPr")

    def table(self, part, left):
        from docx.enum.table import WD_ROW_HEIGHT_RULE
        from docx.shared import Pt
        rows, cols = part["rows"], part["cols"]
        t = self.doc.add_table(rows=len(rows) - 1, cols=len(cols) - 1)
        t.autofit = False
        pr = t._tbl.tblPr
        pr.append(self.el("w:tblInd", w=round((cols[0] - left) * 20), type="dxa"))
        edges = self.el("w:tblCellMar")
        for side in ("top", "left", "bottom", "right"):
            edges.append(self.el(f"w:{side}", w=0, type="dxa"))
        pr.append(edges)
        for j in range(len(cols) - 1):
            t.columns[j].width = Pt(cols[j + 1] - cols[j])
        for i in range(len(rows) - 1):
            t.rows[i].height, t.rows[i].height_rule = Pt(round(rows[i + 1] - rows[i], 1)), WD_ROW_HEIGHT_RULE.AT_LEAST
        for c in part["cells"]:
            i, j, h, w = c["at"]
            cell = t.cell(i, j)
            if h > 1 or w > 1:
                cell = cell.merge(t.cell(i + h - 1, j + w - 1))
            cell.width = Pt(cols[j + w] - cols[j])
            tc, box = cell._tc.get_or_add_tcPr(), self.el("w:tcBorders")
            for side, kind, at, a, b in (("top", "a", rows[i], cols[j], cols[j + 1]), ("left", "d", cols[j], rows[i], rows[i + 1]), ("bottom", "a", rows[i + h], cols[j], cols[j + 1]), ("right", "d", cols[j + w], rows[i], rows[i + 1])):
                r = next((r for r in part["rules"] if r[0] == kind and abs(r[1] - at) < 3 and r[2] - 2 < (a + b) / 2 < r[3] + 2), None)
                box.append(self.el(f"w:{side}", val="single", sz=max(2, min(24, round(r[5] * 8))), space=0, color=rgb(r[4])) if r else self.el(f"w:{side}", val="nil"))
            tc.append(box)
            if c["ground"]:
                tc.append(self.el("w:shd", val="clear", color="auto", fill=rgb(c["ground"])))
            l, r, cursor = c["box"][0], c["box"][2], c["box"][1]
            inset = max(0, min([p["l"] for p in c["paragraphs"]] + [l + 6]) - l)
            out = max(0, min([r - p["r"] for p in c["paragraphs"]] + [inset])) if "edge" not in c else r - c["edge"]
            for n, p in enumerate(c["paragraphs"] or [None]):
                spot = cell.paragraphs[0] if not n else cell.add_paragraph()
                if not p:
                    from docx.enum.text import WD_LINE_SPACING
                    spot.paragraph_format.line_spacing_rule, spot.paragraph_format.line_spacing = WD_LINE_SPACING.EXACTLY, Pt(min(10, max(2, rows[i + 1] - rows[i] - 2)))
                    continue
                pitch = min(p["pitch"], max(p["size"] * 1.05, rows[i + h] - rows[i] - 1.5)) if len(p["lines"]) == 1 else p["pitch"]
                p = {**p, "pitch": pitch}
                top = p["base"] - pitch * 0.8 - room(p, "over")
                self.words(spot, p, l, r - out, top - cursor, self.level(p) if part.get("layout") else None)
                if p["align"] == "right" and out > 0.5:
                    spot.paragraph_format.right_indent = Pt(round(out, 1))
                cursor = max(cursor, top) + pitch * len(p["lines"]) + room(p, "over") + room(p, "under")
        return t

    def spacer(self, tall):
        from docx.enum.text import WD_LINE_SPACING
        from docx.shared import Pt
        p = self.doc.add_paragraph()
        p.paragraph_format.line_spacing_rule, p.paragraph_format.line_spacing = WD_LINE_SPACING.EXACTLY, Pt(max(1, round(tall, 1)))
        return p

    def picture(self, part, left):
        """A picture between words is a paragraph of its own."""
        from docx.shared import Pt
        p = self.doc.add_paragraph()
        p.paragraph_format.left_indent = Pt(round(part["l"] - left, 1))
        p.add_run().add_picture(io.BytesIO(part["data"]), Pt(part["r"] - part["l"]), Pt(part["b"] - part["t"]))
        return p

    def pin(self, p, part):
        """A picture beside or behind words stays where it was on the page."""
        from docx.oxml import parse_xml
        from docx.shared import Pt
        run = p.add_run()
        run.add_picture(io.BytesIO(part["data"]), Pt(part["r"] - part["l"]), Pt(part["b"] - part["t"]))
        inline = run._r.find(".//{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}inline")
        ns = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"'
        self.pinned += 1
        anchor = parse_xml(f'<wp:anchor {ns} distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="{self.pinned}" behindDoc="1" locked="0" layoutInCell="1" allowOverlap="1"><wp:simplePos x="0" y="0"/>'
                           f'<wp:positionH relativeFrom="page"><wp:posOffset>{int(part["l"] * 12700)}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>{int(part["t"] * 12700)}</wp:posOffset></wp:positionV></wp:anchor>')
        for child in list(inline):
            anchor.append(child)
            if child.tag.endswith("}extent"):
                anchor.append(parse_xml(f"<wp:wrapNone {ns}/>"))
        inline.getparent().replace(inline, anchor)

    def field(self, p, what, like):
        """The page's number, counted by Word."""
        from docx.shared import Pt
        for kind, said in (("begin", None), (None, what), ("end", None)):
            r = p.add_run()
            r.font.size = Pt(like["size"])
            if kind:
                r._r.append(self.el("w:fldChar", fldCharType=kind))
            else:
                e = self.el("w:instrText")
                e.text = said
                r._r.append(e)


# ---- Tops and bottoms that repeat ----

def repeating(pages):
    """Lines at the head or foot of most pages, the same but for the page's
    number: {'top': [...], 'bottom': [...]}, taken out of the pages."""
    if len(pages) < 2:
        return {"top": [], "bottom": [], "first": True}
    seen = collections.defaultdict(list)
    for n, page in enumerate(pages):
        for x in page["lines"]:
            if x["b"] < page["tall"] * 0.13 or x["t"] > page["tall"] * 0.87:
                words = re.sub(r"\d+", lambda m: "#" if int(m[0][-6:]) in (n + 1, len(pages)) else m[0], line_words(x))
                seen[(words, round(x["base"] / 3))].append((n, x))
    out = {"top": [], "bottom": [], "first": True}
    for (words, _), own in seen.items():
        on = {n for n, _ in own}
        if len(on) < 2 or len(on) < (len(pages) - 1) * 0.6:
            continue
        out["first"] = out["first"] and 0 in on
        x = own[-1][1]
        numbered(x, own[-1][0] + 1, len(pages), own)
        out["top" if x["t"] < pages[0]["tall"] / 2 else "bottom"].append(x)
        for n, line in own:
            pages[n]["lines"] = [y for y in pages[n]["lines"] if y is not line]
    for side in ("top", "bottom"):
        out[side].sort(key=lambda x: x["base"])
    return out


def numbered(line, page, pages, own):
    """Marks the figures in it that count pages."""
    words = {n: re.findall(r"\d+", line_words(x)) for n, x in own}
    counts = [i for i, w in enumerate(words[page - 1]) if all(i < len(ws) and ws[i] == str(n + 1) for n, ws in words.items())]
    alls = [i for i, w in enumerate(words[page - 1]) if w == str(pages) and i not in counts]
    letters, i, k = [c for s in line["spans"] for c in s["letters"]], 0, -1
    while i < len(letters):
        if letters[i]["ch"].isdigit():
            j, k = i, k + 1
            while j < len(letters) and letters[j]["ch"].isdigit() and (j == i or not letters[j - 1].get("space")):
                j += 1
            if k in counts or k in alls:
                letters[i]["count"] = "PAGE" if k in counts else "NUMPAGES"
                for c in letters[i + 1:j]:
                    c["gone"] = True
                if letters[j - 1].get("space"):
                    letters[i]["space"] = True
            i = j
        else:
            i += 1


def head_and_foot(w, section, repeats, left, right, tall):
    from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_LINE_SPACING, WD_TAB_ALIGNMENT
    from docx.shared import Pt
    for side, spot in (("top", section.header), ("bottom", section.footer)):
        own = repeats[side]
        if not own:
            continue
        spot.is_linked_to_previous = False
        for n, x in enumerate(own):
            p = spot.paragraphs[0] if not n else spot.add_paragraph()
            p.style = w.doc.styles["Normal"]
            f = p.paragraph_format
            pitch = x["size"] * 1.2
            f.line_spacing_rule, f.line_spacing = WD_LINE_SPACING.EXACTLY, Pt(pitch)
            if n:
                f.space_before = Pt(max(0, x["base"] - own[n - 1]["base"] - pitch))
            mid = (x["l"] + x["r"]) / 2
            if len(x["spans"]) == 1 and abs(mid - (left + right) / 2) < 4:
                f.alignment = WD_ALIGN_PARAGRAPH.CENTER
            elif len(x["spans"]) == 1 and abs(x["r"] - right) < 6 and x["l"] > (left + right) / 2:
                f.alignment = WD_ALIGN_PARAGRAPH.RIGHT
            elif abs(x["l"] - left) > 1.5:
                f.left_indent = Pt(x["l"] - left)
            if x["r"] > right:
                f.right_indent = Pt(right - x["r"] - 6)
            for k, s in enumerate(x["spans"]):
                s["letters"][-1]["space"] = False
                if k:
                    end = k == len(x["spans"]) - 1 and s["r"] > right - 8
                    f.tab_stops.add_tab_stop(Pt((s["r"] if end else s["l"]) - left), WD_TAB_ALIGNMENT.RIGHT if end else WD_TAB_ALIGNMENT.LEFT)
                    p.add_run("\t")
                held = []
                for c in s["letters"]:
                    if c.get("gone"):
                        continue
                    if c.get("count"):
                        w.letters(p, held)
                        held = []
                        w.field(p, c["count"], c)
                        if c.get("space"):
                            p.add_run(" ")
                    else:
                        held.append(c)
                w.letters(p, held)
        if side == "top":
            section.header_distance = Pt(max(0, own[0]["base"] - own[0]["size"] * 0.96))
        else:
            section.footer_distance = Pt(max(0, tall - own[-1]["base"] - own[-1]["size"] * 0.24))


# ---- The whole of it ----

def links_in(path):
    """Where each page's links are, and where they go."""
    out = {}
    for n, page in enumerate(open_pdf(path).pages):
        tall, own = float(page.mediabox.height), []
        for a in page.get("/Annots") or []:
            try:
                a = a.get_object()
                to = a["/A"]["/URI"] if a.get("/Subtype") == "/Link" else None
                if to and re.match(r"(?i)(https?|mailto|tel):", str(to)):
                    l, b, r, t = (float(v) for v in a["/Rect"])
                    own.append((min(l, r), tall - max(t, b), max(l, r), tall - min(t, b), str(to)))
            except (KeyError, TypeError, ValueError, AttributeError):
                continue
        out[n] = own
    return out


def rebuilt(path, folder):
    """The PDF as a Word document of its own, or None when its pages aren't
    ones to be written again (words set on their side, or running from the right)."""
    import pypdfium2
    doc, pages, read = pypdfium2.PdfDocument(path), [], read_of(path)
    try:
        links = links_in(path)
    except Exception:
        links = {}
    try:
        scans = scanned_pages(doc, read)
        for n in range(len(doc)):
            page = doc[n]
            wide, tall = page.get_size()
            letters, scanned = letters_on(page), False
            if sum(c["turned"] for c in letters) > len(letters) * 0.02:
                return None
            letters = [c for c in letters if not c["turned"]]
            if any("\u0590" <= c["ch"][0] <= "\u08ff" for c in letters):
                return None
            shapes = shapes_on(page)
            whole = [p for p in shapes["pictures"] if (p["r"] - p["l"]) * (p["b"] - p["t"]) > wide * tall * 0.6]
            if len(letters) < 20 and n in scans:
                (letters, dark), scanned = scans[n], True
                shapes = {"across": [], "down": [], "grounds": [], "pictures": [], "drawings": []}
                shapes["across"], shapes["down"] = rules_seen(dark, wide)
            elif whole and letters and sum(c["hidden"] for c in letters) > len(letters) * 0.5:
                scanned = True  # a scanner that wrote its own words behind the picture
                shapes["pictures"] = [p for p in shapes["pictures"] if p not in whole]
                shapes["across"], shapes["down"] = rules_seen(dots(page.render(scale=1400 / wide).to_pil(), 0), wide)
            if not scanned:
                small_marks(shapes, letters)
            parts = [] if scanned else drawn_parts(shapes, wide, tall)
            pictures = [{"kind": "picture", "l": p["l"], "r": p["r"], "t": p["t"], "b": p["b"], "obj": p["obj"]} for p in shapes["pictures"]]
            for box in parts:
                # The words on a chart (its scale, its key) are part of its picture.
                wider = [box[0], box[1], box[2], box[3]]
                for c in letters:
                    if within(c, box, 14) and (box[2] - box[0]) * (box[3] - box[1]) > 6000:
                        c["drawn"] = True
                        wider = [min(wider[0], c["l"]), min(wider[1], c["t"]), max(wider[2], c["r"]), max(wider[3], c["b"])]
                if not any(p["l"] - 2 <= box[0] and p["r"] + 2 >= box[2] and p["t"] - 2 <= box[1] and p["b"] + 2 >= box[3] for p in pictures):
                    pictures.append({"kind": "picture", "l": max(0, wider[0] - 1), "r": min(wide, wider[2] + 1), "t": max(0, wider[1] - 1), "b": min(tall, wider[3] + 1), "obj": None})
            charts = [p for p in pictures if p["obj"] is None]
            shapes["across"] = [r for r in shapes["across"] if not any(p["l"] - 6 < r[1] and r[2] < p["r"] + 6 and p["t"] - 12 < r[0] < p["b"] + 12 for p in charts)]
            shapes["down"] = [r for r in shapes["down"] if not any(p["l"] - 6 < r[0] < p["r"] + 6 and p["t"] - 12 < r[1] and r[2] < p["b"] + 12 for p in charts)]
            for c in letters:
                hit = next((k for k in links.get(n, []) if within(c, k)), None)
                if hit:
                    c["link"] = hit[4]
            for p in pictures:
                if p["obj"] is not None:
                    try:
                        im = p["obj"].get_bitmap(render=True, scale_to_original=True).to_pil()
                    except Exception:
                        im = None
                    if im is None or im.width < 2 or im.height < 2:
                        p["data"] = None
                        continue
                else:
                    by = 200 / 72
                    im = page.render(scale=by).to_pil().crop([int(p["l"] * by), int(p["t"] * by), int(p["r"] * by), int(p["b"] * by)])
                im.thumbnail((2400, 2400))
                held = io.BytesIO()
                if im.mode in ("RGBA", "LA", "P") or im.width * im.height < 400000:
                    im.save(held, "PNG")
                else:
                    im.convert("RGB").save(held, "JPEG", quality=90)
                p["data"] = held.getvalue()
                p.pop("obj")
            kept = [c for c in letters if not c.get("drawn")]
            pages.append({"wide": wide, "tall": tall, "letters": kept, "lines": lines_from(kept), "said": [], "shapes": shapes, "pictures": [p for p in pictures if p.get("data")], "scanned": scanned,
                          "drawn": any(c.get("drawn") for c in letters)})
    finally:
        doc.close()
    if not any(p["lines"] for p in pages):
        return None
    for p in pages:
        p["said"] = "".join(line_words(x)[:-1] if x["spans"][-1]["letters"][-1].get("soft") else line_words(x) + " " for x in p["lines"])
    repeats = repeating(pages)
    looks = collections.Counter((c["size"], c["font"]) for p in pages for x in p["lines"] for s in x["spans"] for c in s["letters"])
    usual = looks.most_common(1)[0][0] if looks else (11, "")
    if not usual[1]:
        usual = (usual[0], "Calibri")
    # A figure tucked away at the very edge doesn't set the margins.
    left = min((x["l"] for p in pages for x in p["lines"]), default=72)
    right = max((x["r"] for p in pages for x in p["lines"]), default=pages[0]["wide"] - 72)
    for p in pages:
        for a in p["shapes"]["across"]:
            if len(p["shapes"]["down"]) and a[2] - a[1] > 100:
                right = max(right, min(a[2], p["wide"] - 10))

    from docx.enum.section import WD_ORIENT, WD_SECTION
    from docx.enum.text import WD_BREAK
    from docx.shared import Pt
    w = Writer(usual)
    w.hyphened = {m for p in pages for x in p["lines"] for m in re.findall(r"\w+-\w+", line_words(x).lower())}
    w.sizes = sorted({x["size"] for p in pages for x in p["lines"] if x["size"] > usual[0] * 1.12 and len(line_words(x)) < 160}, reverse=True)[:3]
    tops = [min([x["base"] - x["size"] * 0.96 for x in p["lines"]] + [q["t"] for q in p["pictures"]] + [p["tall"] / 2]) for p in pages]
    if repeats["top"]:
        tops.append(max(x["b"] for x in repeats["top"]) + 1 if min(tops) > max(x["b"] for x in repeats["top"]) else min(tops))
    top = max(0, min(tops[:len(pages)]))
    feet = [max([x["b"] for x in p["lines"]] + [q["b"] for q in p["pictures"]] + [0]) for p in pages]
    limit = min([x["t"] for x in repeats["bottom"]] + [p["tall"] - 10 for p in pages])
    foot = min(limit, max(feet) + max(16, usual[0] * 2.4))

    def page_of_size(section, page, columns=None):
        section.page_width, section.page_height = Pt(page["wide"]), Pt(page["tall"])
        section.orientation = WD_ORIENT.LANDSCAPE if page["wide"] > page["tall"] else WD_ORIENT.PORTRAIT
        section.left_margin, section.right_margin = Pt(left), Pt(max(0, page["wide"] - right - usual[0] * 0.25))
        section.top_margin, section.bottom_margin = Pt(top), Pt(max(0, page["tall"] - foot))
        cols = section._sectPr.find(w.el("w:cols").tag)
        if cols is not None:
            section._sectPr.remove(cols)
        cols = w.el("w:cols", space=0)
        if columns:
            a, b, c, d = columns
            cols = w.el("w:cols", num=2, space=round((c - b) * 20), equalWidth=0)
            cols.append(w.el("w:col", w=round((b - a) * 20), space=round((c - b) * 20)))
            cols.append(w.el("w:col", w=round((d - c + usual[0] * 0.25) * 20)))
        section._sectPr.insert_element_before(cols, "w:formProt", "w:vAlign", "w:noEndnote", "w:titlePg", "w:textDirection", "w:bidi", "w:rtlGutter", "w:docGrid")
    page_of_size(w.doc.sections[0], pages[0])
    head_and_foot(w, w.doc.sections[0], repeats, left, right, pages[0]["tall"])
    if not repeats["first"]:
        w.doc.sections[0].different_first_page_header_footer = True

    def begin_at(p, broken):
        """What `p` begins: a page or a column."""
        if broken == "column":
            r = w.doc.add_paragraph().add_run()
            r.add_break(WD_BREAK.COLUMN)
            spare = r._r.getparent()
            p._p.insert(1 if p._p.pPr is not None else 0, r._r)
            spare.getparent().remove(spare)
        else:
            p.paragraph_format.page_break_before = True

    def lay(blocks, a, b, cursor, broken):
        """Puts blocks one under another, each as far down as it was."""
        last, wait = None, []
        for part in blocks:
            if part["kind"] == "pinned":
                wait.append(part)
                continue
            if part["kind"] == "words":
                p = w.doc.add_paragraph()
                begin = part["base"] - part["pitch"] * 0.8 - room(part, "over")
                level = w.level(part)
                w.words(p, part, a, b, begin - cursor, level)
                if level:
                    p.paragraph_format.keep_with_next = True
                cursor = max(cursor, begin) + part["pitch"] * len(part["lines"]) + room(part, "over") + room(part, "under")
            else:
                gap = part["t"] - cursor
                if gap > 0.5 and last is not None and last != "table" and not broken:
                    last.paragraph_format.space_after = Pt(round(gap, 1))
                elif gap > 0.5 or last == "table" or broken or last is None:
                    p = w.spacer(max(1, gap))
                    if broken:
                        begin_at(p, broken)
                        broken = False
                if part["kind"] == "table":
                    w.table(part, a)
                    p = "table"
                else:
                    p = w.picture(part, a)
                cursor = max(cursor, part["t"]) + part["b"] - part["t"]
            if p != "table":
                if broken:
                    begin_at(p, broken)
                    broken = False
                for q in wait:
                    w.pin(p, q)
                wait = []
            last = p
        if wait or last == "table" or last is None:
            p = w.spacer(1)
            for q in wait:
                w.pin(p, q)
            if broken:
                begin_at(p, broken)
        return cursor

    for n, page in enumerate(pages):
        fresh = bool(n)
        if n and (abs(page["wide"] - pages[n - 1]["wide"]) > 2 or abs(page["tall"] - pages[n - 1]["tall"]) > 2):
            page_of_size(w.doc.add_section(WD_SECTION.NEW_PAGE), page)
            fresh = False
        lines, shapes = page["lines"], page["shapes"]
        ruled, loose = grids(shapes)
        for t in ruled if page["scanned"] else []:
            whole_grid(t, lines)
        boxes = [(t["cols"][0], t["rows"][0], t["cols"][-1], t["rows"][-1]) for t in ruled]
        repeated = {id(x) for s in ("top", "bottom") for x in repeats[s]}
        body = [c for x in lines if id(x) not in repeated for s in x["spans"] for c in s["letters"]]
        tables = [tabled(t, [c for c in body if within(c, b, 0)], shapes["grounds"]) for t, b in zip(ruled, boxes)]
        tables = [t for t in tables if any(c["lines"] for c in t["cells"])]
        boxes = [(t["l"], t["t"], t["r"], t["b"]) for t in tables]
        free = lines_from([c for c in body if not any(within(c, b, 0) for b in boxes)])
        pictures = []
        for p in page["pictures"]:
            beside = any(x["t"] < p["b"] - 3 and x["b"] > p["t"] + 3 for x in lines) or p["b"] - p["t"] > (foot - top) * 0.97 or p["l"] < left - 3 or p["r"] > right + 3 or any(q is not p and q["t"] < p["b"] and q["b"] > p["t"] for q in page["pictures"])
            pictures.append({**p, "kind": "pinned" if beside else "picture", "t": p["t"]})
        two = halves(free, left, right)
        if two and not any(t["t"] < free[two[1]]["base"] and t["b"] > free[two[0]]["base"] and t["l"] < two[3] < t["r"] for t in tables):
            a, b, ends, start = two
            from_y, to_y = free[a]["t"] - 1, free[b]["b"] + 1
            sides = [lines_from([c for x in free[a:b + 1] for s in x["spans"] for c in s["letters"] if (c["l"] < start - 6) == first]) for first in (True, False)]
            pick = lambda own, lo, hi, l=0, r=9e9: [q for q in own if lo <= (q["t"] + q["b"]) / 2 < hi and l <= (q["l"] + q["r"]) / 2 <= r]
            above = ordered(free[:a], pick(tables, -9e9, from_y), pick(pictures, -9e9, from_y), [r for r in loose if r[1] < from_y], shapes["grounds"], left, right)
            cursor = lay(above, left, right, top, fresh) if above else top
            if above or not fresh:
                section = w.doc.add_section(WD_SECTION.CONTINUOUS if above or not n else WD_SECTION.NEW_PAGE)
            else:
                section = w.doc.add_section(WD_SECTION.NEW_PAGE)
            page_of_size(section, page, (left, ends, start, right))
            for k, (own, l, r) in enumerate(((sides[0], left, ends), (sides[1], start, right))):
                blocks = ordered(own, pick(tables, from_y, to_y, l - 5, r + 5), pick(pictures, from_y, to_y, l - 5, r + 5), [], shapes["grounds"], l, r)
                lay(blocks, l, r, cursor, "column" if k else False)
            below = ordered(free[b + 1:], pick(tables, to_y, 9e9), pick(pictures, to_y, 9e9), [r for r in loose if r[1] > to_y], shapes["grounds"], left, right)
            following = n < len(pages) - 1
            if below or following:
                page_of_size(w.doc.add_section(WD_SECTION.CONTINUOUS), page)
            if below:
                lay(below, left, right, to_y, False)
            continue
        def take_tables(free, loose):
            bare = plain_tables(free, loose, shapes["grounds"])
            if not bare:
                return free, loose, []
            held = [(t["cols"][0], t["rows"][0], t["cols"][-1], t["rows"][-1]) for t in bare]
            own = [c for x in free for s in x["spans"] for c in s["letters"]]
            return (lines_from([c for c in own if not any(within(c, b, 0) for b in held)]), [r for r in loose if not any(r in t["rules"] for t in bare)],
                    [tabled(t, [c for c in own if within(c, b, 0)], shapes["grounds"]) for t, b in zip(bare, held)])
        panel = [g for g in shapes["grounds"] if g[3] - g[1] > 200 and g[2] - g[0] < page["wide"] * 0.6]
        if not panel:
            free, loose, more = take_tables(free, loose)
            tables += more
        part, parted = parting(free, left, right, panel), []
        if part and not any(t["t"] < free[part[1]]["b"] and t["b"] > free[part[0]]["t"] for t in tables):
            a, b, x = part
            made, pins = side_by_side(free[a:b + 1], x, loose, shapes["grounds"], left, right)
            loose = [r for r in loose if not made["t"] < r[1] < made["b"] + 6]
            parted, free = [made, *pins], free[:a] + free[b + 1:]
        if panel:
            free, loose, more = take_tables(free, loose)
            tables += more
        blocks = ordered(free, tables, pictures, loose, shapes["grounds"], left, right) + parted
        blocks.sort(key=lambda b: (b["t"], b["kind"] != "pinned"))
        lay(blocks, left, right, top, fresh)
    out = os.path.join(tempfile.mkdtemp(prefix="made-", dir=folder), "written.docx")
    w.doc.save(out)
    words = words_of(" ".join(p["said"] for p in pages))
    return {"file": out, "words": words, "charts": sum(p["drawn"] for p in pages), "scanned": [n + 1 for n, p in enumerate(pages) if p["scanned"]]}


def turned_level(path, folder):
    """A PDF whose pages are kept on their side and shown upright, upright."""
    import pypdf
    pdf = open_pdf(path)
    if not any(p.rotation for p in pdf.pages):
        return path
    pdf = pypdf.PdfWriter(clone_from=pdf)
    for p in pdf.pages:
        if p.rotation:
            p.transfer_rotation_to_content()
    out = os.path.join(tempfile.mkdtemp(prefix="level-", dir=folder), os.path.basename(path))
    pdf.write(out)
    if os.path.exists(path + ".read.json"):
        shutil.copyfile(path + ".read.json", out + ".read.json")
    return out


def rewritten(path, folder):
    """The PDF as a Word document that flows, with what to say about it, or
    None when what comes out isn't like the PDF: the caller then places its
    words in boxes. Alike is the same pages, every word, and each about as far
    down its page as it was. A scan can run a page over, and a long document one
    in twenty-five: each is still far more use than pictures or boxes."""
    if left() < 40:
        return None
    try:
        made = rebuilt(turned_level(path, folder), folder)
        if not made:
            return None
        after = office(made["file"], "pdf")[0]
    except Exception:
        print("rebuilding: " + traceback.format_exc()[-500:], file=sys.stderr)
        return None
    pages, kept = words_in(after)
    lost = made["words"] - kept
    was = words_in(path)[0]
    if not (was <= pages <= was + (max(1, was // 5) if made["scanned"] else was // 25)) or sum(lost.values()) > max(3, sum(made["words"].values()) * 0.03) or (not made["scanned"] and shifted(path, after) > 0.1):
        print(f"rebuilding: {pages} pages, {sum(lost.values())} words lost, {shifted(path, after):.2f} moved", file=sys.stderr)
        return None
    notes = ["Its paragraphs, headings, lists and tables are real ones, worked out from how its pages look, so it can be worked on like any other Word document."]
    if made["scanned"]:
        notes = [f"{'Its pages are pictures' if len(made['scanned']) == was else 'Page ' + ', '.join(map(str, made['scanned'])) + ' is a picture' if len(made['scanned']) == 1 else 'Pages ' + ', '.join(map(str, made['scanned'])) + ' are pictures'}, so the words were read from them and set as a Word document that can be worked on. Reading a picture can get a letter or a figure wrong: check names, dates and amounts against it."]
    if made["charts"]:
        notes.append("Charts and drawings in it are pictures.")
    return made["file"], notes


def shifted(before, after):
    """The share of the words that are on another page, or further up or down
    their own. Along a line they move whenever a font does."""
    import pypdfium2

    def where(path):
        doc, at = pypdfium2.PdfDocument(path), {}
        try:
            for n in range(min(12, len(doc))):
                tall, text = doc[n].get_height(), doc[n].get_textpage()
                for m in re.finditer(r"\w{3,}", text.get_text_range()):
                    try:
                        at.setdefault(m[0].lower(), []).append((n, text.get_charbox(m.start())[3] / tall))
                    except Exception:
                        continue
        finally:
            doc.close()
        return at
    was, now = where(before), where(after)
    once = [k for k, v in was.items() if len(v) == 1 and len(now.get(k, [])) == 1]
    return sum(was[k][0][0] != now[k][0][0] or abs(was[k][0][1] - now[k][0][1]) > 0.06 for k in once) / len(once) if len(once) > 4 else 0
