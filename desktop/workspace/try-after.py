
with open(os.path.join(TRY, "result.json")) as f:
    told = json.load(f)
assert told["ok"], told
made, notes, before = convert(os.path.join(TRY, "after0.pdf"), "docx", TRY)
again = os.path.join(TRY, "again.pdf")
to_pdf(made[0], again)
lost = came_through(before, again)
assert not lost and words_in(again)[1]["mara"], lost

# A document whose picture is on a website: it opens, and nothing is asked for.
import http.server, threading
asked = []
class Site(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        asked.append(self.path)
        self.send_response(404)
        self.end_headers()
    do_HEAD = do_OPTIONS = do_PROPFIND = do_GET
    def log_message(self, *a):
        pass
site = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Site)
threading.Thread(target=site.serve_forever, daemon=True).start()
letter = os.path.join(TRY, "letter.fodt")
names = " ".join(f'xmlns:{k}="{v}"' for k, v in {**{n: f"urn:oasis:names:tc:opendocument:xmlns:{w}:1.0" for n, w in (("office", "office"), ("text", "text"), ("draw", "drawing"), ("svg", "svg-compatible"))}, "xlink": "http://www.w3.org/1999/xlink"}.items())
with open(letter, "w") as f:
    f.write(f'<?xml version="1.0"?><office:document {names} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text"><office:body><office:text><text:p>Kept <draw:frame text:anchor-type="as-char" svg:width="3cm" svg:height="3cm">'
            f'<draw:image xlink:href="http://127.0.0.1:{site.server_port}/picture.png" xlink:type="simple" xlink:show="embed" xlink:actuate="onLoad"/></draw:frame></text:p></office:text></office:body></office:document>')
subprocess.run(["soffice", f"-env:UserInstallation=file://{TRY}/bare", "--headless", "--convert-to", "pdf", "--outdir", os.path.join(TRY, "bare-out"), letter], timeout=60, stdout=subprocess.DEVNULL)
print("LibreOffice without the safe settings asked for:", asked or "nothing")
asked.clear()
assert words_in(office(letter, "pdf")[0])[1]["kept"]
assert not asked, asked
print(f"Converted in the sandbox computer in {time.time() - BEGAN:.0f} seconds.")
