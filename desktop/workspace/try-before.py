# With try-after.py, round the document scripts: build-runtime.sh converts a
# file in the sandbox computer it has just built.
import os, tempfile
TRY = tempfile.mkdtemp(prefix="try-")
with open(os.path.join(TRY, "in0.html"), "w") as f:
    f.write("<h1>Lease</h1><p>Between Mara and Sam</p><table><tr><td bgcolor='#203060'><font color='#ffffff'>Rent, white on dark blue, as a shaded row is</font></td><td>550</td></tr></table>")
ARGS = {"folder": TRY, "files": ["in0.html"], "to": "docx"}
