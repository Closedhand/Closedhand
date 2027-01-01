using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Dict = System.Collections.Generic.Dictionary<string, object>;

/// Asks this PC for everything Closedhand can ask of it, as Closedhand asks,
/// and looks at what happened: Uses.exe <folder>. It opens apps, types and
/// moves the mouse, so never on a PC somebody is using.
static class Uses
{
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
    static StreamWriter to; static int wrong;
    static void Say(string t) { to.WriteLine(t); to.Flush(); }
    static void Need(bool ok, string what, object said = null) { if (!ok) wrong++; Say((ok ? "ok: " : "WRONG: ") + what + (ok || said == null ? "" : "\r\n      " + Short(said, 1500))); }
    static string Short(object o, int most = 400) { var t = json.Serialize(o); return t.Length > most ? t.Substring(0, most) + "…" : t; }

    static Dict Do(string action, object with = null)
    {
        var clock = Stopwatch.StartNew();
        var said = json.Deserialize<Dict>(json.Serialize(Link.Do(action, new Ask(json.DeserializeObject(json.Serialize(with ?? new { })))))); Say(string.Format("   {0} ({1:0.0} s) {2}", action, clock.Elapsed.TotalSeconds, Short(said)));
        return said;
    }
    static string S(Dict d, string k) { object v; return d.TryGetValue(k, out v) && v != null ? v.ToString() : ""; }
    static bool Off(Dict d) { return S(d, "error").Contains("switched off in the Closedhand menu"); }
    static IEnumerable<Dict> Of(Dict d, string k) { object v; return d.TryGetValue(k, out v) ? ((System.Collections.IEnumerable)v).Cast<Dict>() : new Dict[0]; }
    static void Try(string what, Action act) { Say("\r\n" + what); try { act(); } catch (Exception e) { wrong++; Say("WRONG: " + e); } }
    static void Turn(params string[] on) { foreach (var s in Switches.All) Pc.Set("Allow." + s, on.Contains(s) ? 1 : 0); }

    [STAThread]
    static int Main(string[] args)
    {
        to = new StreamWriter(Path.Combine(args[0], "uses.txt"), false, new UTF8Encoding(false));
        var home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile); var here = Path.Combine(home, "Documents", "Closedhand test"); Directory.CreateDirectory(here);
        var at = here.Replace('\\', '/');

        Try("The proof is the one Closedhand gives", () => Need(Link.Proof("0123456789abcdef0123456789abcdef", "ab", "cd") == args[1], "same proof", Link.Proof("0123456789abcdef0123456789abcdef", "ab", "cd")));

        Try("All off", () => {
            Turn();
            foreach (var a in new[] { "files.list", "files.read", "files.write", "files.edit", "files.move", "files.delete", "files.info", "files.search", "files.grep", "files.glob", "shell.run", "shell.session_start", "shell.session_send", "shell.session_type_to", "system.screenshot", "system.launch_app", "system.clipboard_read", "system.clipboard_write", "ax.list_windows", "ax.read_ui", "ax.click", "ax.set_value", "ax.focus_window", "input.mouse_move", "input.mouse_click", "input.key_type", "input.key_press", "input.key_combo", "input.scroll", "browser.active_tab", "browser.open_url", "browser.navigate", "browser.page_content", "browser.read_pages", "browser.click", "browser.type", "browser.list_tabs", "browser.close_tab" })
                Need(Off(Do(a, new { path = at, command = "echo hi", url = "https://example.com", app = "Notepad", text = "x" })), a + " says it is off");
            Need(!Do("system.info").ContainsKey("error"), "how the PC is needs no switch");
            Switches.Set(Switches.Terminal, true); Need(Switches.On(Switches.Files), "Terminal turns Files on"); Switches.Set(Switches.Terminal, false);
        });

        Try("Files", () => {
            Turn(Switches.Files);
            Need(S(Do("files.write", new { path = at + "/one.txt", content = "first\nsecond\nthird é\n" }), "success") == "True", "written");
            Need(File.ReadAllText(here + "\\one.txt") == "first\nsecond\nthird é\n", "as given");
            var r = Do("files.read", new { path = "~/Documents/Closedhand test/one.txt" }); Need(S(r, "content").StartsWith("1\tfirst\n2\tsecond\n3\tthird é"), "read with its lines numbered", r);
            r = Do("files.read", new { path = at + "/one.txt", offset = 1, limit = 1 }); Need(S(r, "content") == "2\tsecond", "part of it", r);
            Need(S(Do("files.edit", new { path = at + "/one.txt", old_string = "second", new_string = "2nd" }), "replacements") == "1", "changed");
            Need(S(Do("files.edit", new { path = at + "/one.txt", old_string = "nowhere", new_string = "x" }), "error").Contains("not found"), "says when there is nothing to change");
            Thread.Sleep(100); File.WriteAllText(here + "\\two.txt", "a\r\nb\r\nc\r\n"); Do("files.edit", new { path = at + "/two.txt", old_string = "a\nb", new_string = "x\ny" }); Need(File.ReadAllText(here + "\\two.txt") == "x\r\ny\r\nc\r\n", "Windows line ends stay");
            r = Do("files.list", new { path = at }); Need(S(r, "total") == "2" && S(Of(r, "items").First(), "name") == "two.txt", "listed, newest first", r);
            r = Do("files.grep", new { pattern = "2n.", path = at }); Need(S(r, "results").EndsWith("one.txt:2:2nd"), "found inside", r);
            r = Do("files.glob", new { pattern = "*.txt", path = "~/Documents" }); Need(S(r, "count") == "2", "found by pattern", r);
            r = Do("files.search", new { query = "one.tx" }); Need(Of(r, "results").Any(f => S(f, "name") == "one.txt"), "found by name", r);
            r = Do("files.read", new { path = at + "/one.txt", encoding = "base64" }); Need(Encoding.UTF8.GetString(Convert.FromBase64String(S(r, "base64"))).StartsWith("first\n2nd"), "copied whole", r);
            Need(S(Do("files.move", new { from = at + "/one.txt", to = at + "/moved.txt" }), "success") == "True" && File.Exists(here + "\\moved.txt"), "moved");
            Need(S(Do("files.move", new { from = at + "/moved.txt", to = at + "/two.txt" }), "error") != "", "never over another");
            Need(S(Do("files.info", new { path = at + "/moved.txt" }), "type") == "file", "described");
            Need(S(Do("files.delete", new { path = at + "/moved.txt" }), "trashedTo") == "Recycle Bin" && !File.Exists(here + "\\moved.txt"), "to the Recycle Bin");
            Need(InBin("moved.txt"), "and it is in the Recycle Bin");
            foreach (var p in new[] { "C:/Windows/win.ini", "~/../../Windows/win.ini", "C:\\Users\\Public", "//localhost/c$/Windows/win.ini", "~/Documents/../../../Windows/win.ini", at + "/one.txt:hidden" }) Need(S(Do("files.read", new { path = p }), "error").Contains("Access denied"), "not " + p);
            Process.Start(new ProcessStartInfo("cmd.exe", "/c mklink /J \"" + here + "\\out\" C:\\Windows") { UseShellExecute = false, CreateNoWindow = true }).WaitForExit();
            Need(S(Do("files.read", new { path = at + "/out/win.ini" }), "error").Contains("Access denied"), "not through a link"); Directory.Delete(here + "\\out");
            foreach (var p in new[] { "~", "~/Desktop", "~/Documents" }) Need(S(Do("files.delete", new { path = p }), "error") != "" && Directory.Exists(home), "never " + p);
        });

        Try("Terminal", () => {
            Turn(Switches.Terminal, Switches.Files); var shells = Process.GetProcessesByName("powershell").Length;
            var r = Do("shell.run", new { command = "Write-Output \"héllo $env:USERNAME\"; (Get-Location).Path" }); Need(S(r, "exitCode") == "0" && S(r, "stdout").Contains("héllo " + Environment.UserName) && S(r, "stdout").Contains(home), "runs, in their folder", r);
            r = Do("shell.run", new { command = "$a = 1..3\nforeach ($i in $a) {\n  \"line $i\"\n}" }); Need(S(r, "stdout").Contains("line 3"), "several lines", r);
            r = Do("shell.run", new { command = "cmd /c exit 7" }); Need(S(r, "exitCode") == "7", "its exit code", r);
            r = Do("shell.run", new { command = "Get-Item C:\\nothing-here" }); Need(S(r, "exitCode") != "0" && S(r, "stderr").Contains("nothing-here"), "its errors", r);
            foreach (var command in new[] { "Get-ChildItem $HOME | Sort-Object LastWriteTime -Descending | Select-Object Name, LastWriteTime -First 5 | Format-Table", "'quick'" })
            {
                var took = new List<long>(); var waited = new List<long>();
                for (var i = 0; i < 5; i++)
                {
                    Shell.EndAll(); var t = Stopwatch.StartNew(); Need(S(Do("shell.run", new { command }), "exitCode") == "0", "ran"); took.Add(t.ElapsedMilliseconds);
                    Thread.Sleep(4000); t.Restart(); Need(S(Do("shell.run", new { command }), "exitCode") == "0", "ran with one waiting"); waited.Add(t.ElapsedMilliseconds); Thread.Sleep(1500);
                }
                Say("  " + command.Substring(0, 7) + "... started for it: " + string.Join(" ", took) + " ms; one waiting: " + string.Join(" ", waited) + " ms");
            }
            Do("shell.run", new { command = "$kept = 'yes'; cd C:\\" }); Thread.Sleep(3000);
            r = Do("shell.run", new { command = "\"[$kept]\"; (Get-Location).Path" }); Need(S(r, "stdout").Contains("[]") && !S(r, "stdout").Contains("C:\\\r"), "nothing carries over", r); Thread.Sleep(3000);
            r = Do("shell.run", new { command = "Get-Item C:\\nothing-here" }); Need(S(r, "exitCode") != "0", "its errors, with one waiting", r); Thread.Sleep(3000);
            Switches.Set(Switches.Terminal, false); Thread.Sleep(1500); Need(Process.GetProcessesByName("powershell").Length <= shells, "none waits once Terminal is off"); Switches.Set(Switches.Terminal, true);
            r = Do("shell.run", new { command = "Start-Sleep 30; 'late'", timeout = 3 }); Need(S(r, "timedOut") == "True", "stopped when it takes too long", r);
            foreach (var c in new[] { "format c:", "Remove-Item -Recurse C:\\", "rd /s /q c:\\windows", "Clear-Disk -Number 0", "del /s /q C:\\*" }) Need(S(Do("shell.run", new { command = c }), "error").Contains("blocked"), "never " + c);
            r = Do("shell.session_start", new { name = "ps" }); Need(S(r, "status") == "started", "one kept running", r);
            r = Do("shell.session_send", new { name = "ps", input = "$x = 41 + 1; \"it is $x\"" }); Need(S(r, "stdout").Contains("it is 42"), "answers", r);
            r = Do("shell.session_send", new { name = "ps", input = "\"still $x\"" }); Need(S(r, "stdout").Contains("still 42"), "and remembers", r);
            r = Do("shell.session_start", new { name = "node", command = "node", args = new[] { "-i" } }); r = Do("shell.session_send", new { name = "node", input = "6*7" }); Need(S(r, "stdout").Contains("42"), "another program", r);
            Need(S(Do("shell.session_list"), "count") == "2", "both listed"); Do("shell.session_end", new { name = "node" }); Need(S(Do("shell.session_list"), "count") == "1", "ended");
            Switches.Set(Switches.Terminal, false); Pc.Set("Allow.terminal", 1); Need(S(Do("shell.session_list"), "count") == "0", "all end as Terminal goes off");
        });

        Try("The screen and the clipboard", () => {
            Turn(Switches.Screen, Switches.Apps);
            var r = Do("system.screenshot"); File.WriteAllBytes(Path.Combine(args[0], "screen.jpg"), Convert.FromBase64String(S(r, "base64"))); Need(S(r, "format") == "jpeg", "seen");
            Do("system.clipboard_write", new { text = "kept é" }); Need(S(Do("system.clipboard_read"), "content") == "kept é", "clipboard");
        });

        Try("Apps", () => {
            Turn(Switches.Apps, Switches.Screen);
            var r = Do("system.launch_app", new { app = "Notepad" }); Need(S(r, "status") == "launched", "opened by name", r); Thread.Sleep(4000);
            Need(S(Do("system.launch_app", new { app = "C:\\Windows\\notepad.exe" }), "error") != "", "never by path"); Need(S(Do("system.launch_app", new { app = "No Such App" }), "error").Contains("no app called"), "says when there is none");
            r = Do("ax.list_windows"); Need(Of(r, "windows").Any(w => S(w, "app") == "Notepad"), "its window is listed", r);
            r = Do("shell.session_type_to", new { app = "Notepad", text = "typed by hand é", press_enter = true }); Need(S(r, "error").Contains("Terminal is switched off"), "typing by way of Terminal needs Terminal", r);
            r = Do("ax.focus_window", new { app = "Notepad" }); Need(S(r, "status") == "focused", "brought to the front", r);
            r = Do("input.key_type", new { text = "typed by hand é\n" }); r = Do("ax.read_ui", new { app = "Notepad", depth = 4 }); Need(Of(r, "elements").Any(e => S(e, "value").Contains("typed by hand é")), "typed and read back", r);
            r = Do("ax.set_value", new { app = "Notepad", value = "set at once" }); r = Do("ax.read_ui", new { app = "Notepad", depth = 4 }); Need(Of(r, "elements").Any(e => S(e, "value").Contains("set at once")), "set and read back", r);
            Do("input.key_combo", new { combo = "cmd+a" }); Do("input.key_combo", new { combo = "cmd+c" }); Thread.Sleep(300); Need(S(Do("system.clipboard_read"), "content").Contains("set at once"), "copied with the keys");
            r = Do("ax.click", new { app = "Notepad", title = "File", role = "AXMenuItem" }); Thread.Sleep(800); Need(S(r, "status") == "clicked", "a menu opened", r); r = Do("ax.read_ui", new { app = "Notepad", depth = 6 }); Shot(args[0], "notepad.png"); Do("input.key_press", new { key = "escape" }); Do("input.key_press", new { key = "escape" });
            r = Do("input.mouse_move", new { x = 200, y = 150 }); Need(System.Windows.Forms.Cursor.Position == new Point(200, 150), "the mouse goes where it is sent", System.Windows.Forms.Cursor.Position.ToString()); Do("input.scroll", new { dy = -3 }); Do("input.mouse_drag", new { from_x = 200, from_y = 150, to_x = 260, to_y = 150 });
            foreach (var p in Process.GetProcessesByName("notepad")) p.Kill();
        });

        Try("The browser", () => {
            Turn(Switches.Browser);
            var site = Path.Combine(here, "site"); Directory.CreateDirectory(site); var server = new System.Net.HttpListener(); server.Prefixes.Add("http://127.0.0.1:8099/"); server.Start(); var asked = new List<string>();
            new Thread(() => { try { while (true) { var c = server.GetContext(); lock (asked) asked.Add(c.Request.RawUrl); var b = Encoding.UTF8.GetBytes(c.Request.Url.AbsolutePath == "/two" ? "<title>Second page</title><h1>The second page</h1><p>Opening times: nine to five</p>" : "<title>First page</title><h1>A shop for kites</h1><p>Red kites cost twelve pounds.</p><form action=/sent><label>Your town <input name=town id=town></label> <button>Send it</button></form><a href=/two>Opening times</a><input type=password aria-label=Secret value=hunter2>"); c.Response.ContentType = "text/html; charset=utf-8"; c.Response.OutputStream.Write(b, 0, b.Length); c.Response.Close(); } } catch (Exception) { } }) { IsBackground = true }.Start();
            foreach (var b in new[] { "edge", "chrome" })
            {
                Say("-- " + b);
                Need(S(Do("browser.open_url", new { url = "file:///C:/Windows/win.ini", browser = b }), "error").Contains("Only http"), "only the web");
                // Chrome starts itself again without an administrator's rights, which these machines can't do.
                if (b == "chrome") { Process.Start("chrome.exe", "--no-first-run --no-default-browser-check --do-not-de-elevate about:blank"); Thread.Sleep(6000); }
                Do("browser.open_url", new { url = "http://127.0.0.1:8099/one?" + b, browser = b }); Thread.Sleep(6000);
                var r = Do("browser.page_content", new { browser = b }); Need(S(r, "content").Contains("Red kites cost twelve pounds") && !S(r, "content").Contains("hunter2"), "read, and no password with it", r); Shot(args[0], b + ".png");
                r = Do("browser.active_tab", new { browser = b }); Need(S(r, "url").StartsWith("http://127.0.0.1:8099/one") && S(r, "title") == "First page", "where it is", r);
                r = Do("browser.type", new { browser = b, selector = "Your town", text = "Leith" }); Need(S(r, "status") == "typed", "a box filled in", r);
                r = Do("browser.click", new { browser = b, selector = "Send it" }); Thread.Sleep(1500); lock (asked) Need(asked.Contains("/sent?town=Leith"), "a button pressed, and it was sent", asked);
                r = Do("browser.click", new { browser = b, selector = "Opening times" }); Thread.Sleep(1500); r = Do("browser.page_content", new { browser = b }); Need(S(r, "content").Contains("nine to five"), "a link followed", r);
                r = Do("browser.navigate", new { browser = b, url = "http://127.0.0.1:8099/one?again" }); Thread.Sleep(2000); r = Do("browser.active_tab", new { browser = b }); Need(S(r, "url").EndsWith("/one?again"), "gone somewhere else in the same tab", r);
                Do("browser.open_url", new { url = "http://127.0.0.1:8099/two", browser = b }); Thread.Sleep(2500); r = Do("browser.list_tabs", new { browser = b }); Need(Of(r, "tabs").Count() >= 2 && Of(r, "tabs").Any(t => S(t, "title").StartsWith("Second page")), "tabs listed", r);
                var first = Of(r, "tabs").First(t => S(t, "title").StartsWith("First page")); r = Do("browser.switch_tab", new { browser = b, index = int.Parse(S(first, "index")) }); Thread.Sleep(800); r = Do("browser.active_tab", new { browser = b }); Need(S(r, "title") == "First page", "another tab shown", r);
                r = Do("browser.close_tab", new { browser = b }); Thread.Sleep(1000); r = Do("browser.list_tabs", new { browser = b }); Need(!Of(r, "tabs").Any(t => S(t, "title").StartsWith("First page")), "closed", r);
                r = Do("browser.click", new { browser = b, selector = ".btn-primary" }); Need(S(r, "error").Contains("words on"), "says how to point at things", r);
            }
            // As when the sandbox computer is signed out of a page: their browser is behind what they are doing.
            Process.Start("notepad.exe"); Thread.Sleep(5000); var before = Of(Do("browser.list_tabs"), "tabs").Count(); var p = Do("browser.read_pages", new { urls = new[] { "http://127.0.0.1:8099/one", "http://127.0.0.1:8099/two" } });
            Need(Of(p, "pages").Count() == 2 && S(Of(p, "pages").Last(), "text").Contains("nine to five"), "two pages read in their browser", p); Need(Of(Do("browser.list_tabs"), "tabs").Count() == before, "and closed again"); Need(Apps.Windows()[0].Program.ToLowerInvariant() == "notepad", "what they were in is back in front", Apps.Windows()[0].Program);
            foreach (var n in new[] { "notepad", "msedge", "chrome" }) foreach (var x in Process.GetProcessesByName(n)) try { x.Kill(); } catch (Exception) { }
        });
        Turn(); Directory.Delete(here, true);
        Say(wrong == 0 ? "\r\nALL GOOD" : "\r\n" + wrong + " WRONG"); return wrong;
    }

    static bool InBin(string name) { dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application")); foreach (dynamic i in shell.NameSpace(10).Items()) if (((string)i.Name).StartsWith(Path.GetFileNameWithoutExtension(name))) return true; return false; }
    static void Shot(string folder, string name) { var b = System.Windows.Forms.Screen.PrimaryScreen.Bounds; using (var p = new Bitmap(b.Width, b.Height)) { using (var g = Graphics.FromImage(p)) g.CopyFromScreen(b.Location, Point.Empty, b.Size); p.Save(Path.Combine(folder, name)); } }
}
