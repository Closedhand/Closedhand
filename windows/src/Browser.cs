using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Automation;
using Microsoft.Win32;

/// The person's own browser, where they are signed in: Edge, Chrome or any
/// other that Windows can read. No setting of theirs is changed and no script
/// runs in a page: its words, links and boxes are read and used as a screen
/// reader does.
static class Browser
{
    static readonly Dictionary<string, string> Known = new Dictionary<string, string> { { "msedge", "Edge" }, { "chrome", "Chrome" }, { "firefox", "Firefox" }, { "brave", "Brave" }, { "vivaldi", "Vivaldi" }, { "opera", "Opera" }, { "arc", "Arc" } };
    const int Most = 50000;

    /// The program that opens a web address on this PC.
    static string Usual()
    {
        var id = Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice", "ProgId", null) as string ?? "";
        var command = Registry.GetValue(@"HKEY_CLASSES_ROOT\" + id + @"\shell\open\command", null, null) as string ?? "";
        var m = Regex.Match(command, @"([^\\/""]+)\.exe", RegexOptions.IgnoreCase); return m.Success && Known.ContainsKey(m.Groups[1].Value.ToLowerInvariant()) ? m.Groups[1].Value.ToLowerInvariant() : "msedge";
    }
    /// The one asked for by name, or the usual one. Safari isn't on a PC.
    static string Which(Ask a)
    {
        var asked = (a.Text("browser") ?? "").ToLowerInvariant();
        foreach (var k in Known) if (asked != "" && (asked == k.Key || asked.Contains(k.Value.ToLowerInvariant()))) return k.Key;
        return null;
    }

    /// Its front window: the usual browser's first, then any that is open.
    static Apps.Window Open(Ask a)
    {
        var asked = Which(a); var usual = asked ?? Usual(); var all = Apps.Windows().Where(w => Known.ContainsKey(w.Program.ToLowerInvariant())).ToList();
        var its = all.Where(w => w.Program.ToLowerInvariant() == usual).ToList(); if (its.Count == 0 && asked == null) its = all;
        if (its.Count == 0) throw new Said("No " + Known[usual] + " window open");
        return its.FirstOrDefault(w => !w.Small) ?? its[0];
    }
    static string Name(Apps.Window w) { return Known[w.Program.ToLowerInvariant()]; }

    static AutomationElement Root(Apps.Window w) { try { return AutomationElement.FromHandle(w.Handle); } catch (Exception) { throw new Said("Windows does not let Closedhand see into " + Name(w) + "."); } }

    /// The page showing: the document that has a web address. A browser begins
    /// to answer only once it is asked, so it gets a moment.
    static AutomationElement Page(Apps.Window w, double seconds)
    {
        var clock = Stopwatch.StartNew(); var root = Root(w);
        var one = new AndCondition(new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document), new PropertyCondition(AutomationElement.IsOffscreenProperty, false));
        while (true)
        {
            try
            {
                foreach (AutomationElement d in root.FindAll(TreeScope.Descendants, one)) if (Address(d) != "") return d;
            }
            catch (ElementNotAvailableException) { }
            if (clock.Elapsed.TotalSeconds > seconds) throw new Said("The page in " + Name(w) + " can't be read. " + (w.Small ? "The window is minimised." : "It may still be loading."));
            Thread.Sleep(300);
        }
    }
    static string Address(AutomationElement page) { object v; if (!page.TryGetCurrentPattern(ValuePattern.Pattern, out v)) return ""; var at = ((ValuePattern)v).Current.Value ?? ""; return Regex.IsMatch(at, @"^[a-z][a-z-]*:", RegexOptions.IgnoreCase) ? at : ""; }

    static string Web(string url)
    {
        Uri u; if (!Uri.TryCreate(url.Trim(), UriKind.Absolute, out u) || u.Scheme != "http" && u.Scheme != "https") throw new Said("Only http/https URLs allowed");
        return u.AbsoluteUri;
    }

    /// The words of a page, each piece on a line of its own.
    static string Words(AutomationElement page)
    {
        object t;
        if (page.TryGetCurrentPattern(TextPattern.Pattern, out t))
        {
            var all = ((TextPattern)t).DocumentRange.GetText(Most).Replace("\r\n", "\n").Replace('\r', '\n').Replace("\uFFFC", " ");
            all = Regex.Replace(Regex.Replace(all, @"[ \t]+\n", "\n"), @"\n{3,}", "\n\n").Trim(); if (all.Length > 40) return all;
        }
        var words = new StringBuilder(); var last = "";
        foreach (var e in Apps.Under(page, 80, 14))
        {
            var said = (e.Value.Cached.Name ?? "").Trim(); if (said == "") said = Apps.ValueOf(e.Value).Trim();
            // A link's words are said once, not again as the text in it.
            if (said == "" || last.Contains(said)) continue;
            words.Append(said).Append('\n'); last = said; if (words.Length > Most) break;
        }
        return words.ToString().Trim();
    }

    public static object Active(Ask a) { var w = Open(a); var p = Page(w, 5); return new { url = Address(p), title = p.Current.Name, browser = Name(w) }; }

    public static object Content(Ask a)
    {
        var w = Open(a); var p = Page(w, 8); var text = Words(p);
        for (var i = 0; i < 8 && text == ""; i++) { Thread.Sleep(500); p = Page(w, 3); text = Words(p); }
        var cut = text.Length > Most; if (cut) text = text.Substring(0, Most);
        return new { content = text, length = text.Length, truncated = cut, url = Address(p), title = p.Current.Name, browser = Name(w) };
    }

    // --- Tabs ---------------------------------------------------------------------
    static List<AutomationElement> Tabs(Apps.Window w)
    {
        // The browser's own row of tabs comes before the page, which may have some too.
        var row = Root(w).FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Tab)).Cast<AutomationElement>().FirstOrDefault(t => !InPage(t));
        return row == null ? new List<AutomationElement>() : row.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem)).Cast<AutomationElement>().ToList();
    }
    static bool InPage(AutomationElement e) { for (var up = TreeWalker.ControlViewWalker.GetParent(e); up != null; up = TreeWalker.ControlViewWalker.GetParent(up)) if (up.Current.ControlType == ControlType.Document) return true; return false; }
    static bool Showing(AutomationElement tab) { object s; return tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out s) && ((SelectionItemPattern)s).Current.IsSelected; }

    public static object List(Ask a)
    {
        var asked = Which(a); var tabs = new List<object>(); string browser = null; var n = 0;
        foreach (var w in Apps.Windows().Where(w => Known.ContainsKey(w.Program.ToLowerInvariant()) && (asked == null || w.Program.ToLowerInvariant() == asked)))
        {
            browser = browser ?? Name(w); n++; var i = 0;
            foreach (var t in Tabs(w))
            {
                i++; if (tabs.Count >= 50) break;
                var one = new Dictionary<string, object> { { "title", t.Current.Name }, { "index", i }, { "window", n }, { "browser", Name(w) } };
                // Only the tab showing has its address where it can be read.
                if (Showing(t)) { one["active"] = true; try { one["url"] = Address(Page(w, 1)); } catch (Said) { } }
                tabs.Add(one);
            }
        }
        if (browser == null) throw new Said("No " + (asked == null ? "browser" : Known[asked]) + " window open");
        return new { tabs, count = tabs.Count, browser };
    }

    public static object Switch(Ask a)
    {
        var i = a.NeedInt("index"); var w = Open(a); var tabs = Tabs(w);
        if (i < 1 || i > tabs.Count) throw new Said("There are " + tabs.Count + " tabs.");
        Apps.Press(tabs[i - 1], w.Handle); return new { status = "switched to tab " + i, title = tabs[i - 1].Current.Name };
    }

    /// Closed with the keys a person would use, and only in its own window.
    public static object Close(Ask a)
    {
        var w = Open(a); Apps.Front(w.Handle); Input.Keys("w", new[] { "ctrl" }); return new { status = "closed" };
    }

    // --- Going somewhere ------------------------------------------------------------
    static void Start(string program, string url)
    {
        // An address has no quotes or spaces in it once Web has been over it.
        if (program == null) { Process.Start(new ProcessStartInfo(url) { UseShellExecute = true }); return; }
        try { Process.Start(new ProcessStartInfo(program + ".exe", "\"" + url + "\"") { UseShellExecute = true }); } catch (System.ComponentModel.Win32Exception) { throw new Said(Known[program] + " is not on this PC."); }
    }
    public static object OpenUrl(Ask a) { var url = Web(a.Need("url")); Start(Which(a), url); return new { status = "opened", url, browser = Known[Which(a) ?? Usual()] }; }

    public static object Navigate(Ask a)
    {
        var url = Web(a.Need("url")); var w = Open(a); Apps.Front(w.Handle);
        Input.Keys("l", new[] { "ctrl" }); Thread.Sleep(150);
        Input.Write(url, w.Handle);
        Input.Keys("forwarddelete", new string[0]); // what the browser filled in after it
        Input.Keys("return", new string[0]); return new { status = "navigated", url };
    }

    // --- Using a page -----------------------------------------------------------------
    static readonly ControlType[] Pressed = { ControlType.Button, ControlType.Hyperlink, ControlType.CheckBox, ControlType.RadioButton, ControlType.MenuItem, ControlType.TabItem, ControlType.ListItem, ControlType.ComboBox, ControlType.SplitButton }, Filled = { ControlType.Edit, ControlType.ComboBox };

    /// By the words on it, or #id. Nothing here reads other CSS.
    static AutomationElement Seek(AutomationElement page, string by, ControlType[] kinds, Func<AutomationElement, bool> usable)
    {
        var id = Regex.Match(by, @"^\w*#([\w-]+)$");
        var e = id.Success ? page.FindFirst(TreeScope.Descendants, new PropertyCondition(AutomationElement.AutomationIdProperty, id.Groups[1].Value)) : Apps.Find(page, by, by, kinds, usable, 12);
        if (e == null) throw new Said("Nothing on the page says \"" + by + "\". Give the words on the link, button or box, as page_content shows them, not a CSS selector.");
        return e;
    }
    public static object Click(Ask a)
    {
        var by = a.Need("selector"); var w = Open(a); var e = Seek(Page(w, 5), by, Pressed, Apps.CanPress); var said = e.Current.Name;
        Apps.Press(e, w.Handle); return new { status = "clicked", element = said };
    }
    public static object Type(Ask a)
    {
        var text = a.Need("text"); var by = a.Text("selector"); var w = Open(a); var page = Page(w, 5);
        AutomationElement e;
        if (!string.IsNullOrEmpty(by)) e = Seek(page, by, Filled, Apps.CanFill);
        else { e = AutomationElement.FocusedElement; if (e == null || !InPage(e) || !Filled.Contains(e.Current.ControlType)) throw new Said("No box on the page is chosen. Say which with selector: the words beside it."); }
        var said = e.Current.Name; Apps.Fill(e, text, w.Handle); return new { status = "typed", element = said };
    }

    // --- Reading a page the sandbox computer is signed out of (lib/mac-read.js) ----------
    /// Up to three pages, opened in the person's browser, read and closed
    /// again. Their browser comes forward for a moment, so only while it is
    /// open, they are not in it and their hands are off the keyboard.
    public static object ReadPages(Ask a)
    {
        var urls = a.List("urls").Take(3).Select(Web).ToArray(); if (urls.Length == 0) throw new Said("Only http/https URLs allowed");
        var usual = Usual(); Func<Apps.Window> its = () => Apps.Windows().FirstOrDefault(x => x.Program.ToLowerInvariant() == usual && !x.Small);
        var w = its(); var before = Apps.GetForegroundWindow();
        if (w == null) return new { skipped = Known[usual] + " is not open" };
        if (Apps.Windows().Any(x => x.Handle == before && x.Program.ToLowerInvariant() == usual)) return new { skipped = "they are using " + Known[usual] };
        for (var i = 0; Input.Quiet() < 3; i++) { if (i == 10) return new { skipped = "they are busy typing" }; Thread.Sleep(500); }
        var pages = new List<object>(); var clock = Stopwatch.StartNew();
        try
        {
            foreach (var url in urls)
            {
                if (clock.Elapsed.TotalSeconds > 14) break;
                var tabs = Tabs(w).Count; if (tabs == 0) return new { skipped = "its tabs can't be told apart" };
                Start(usual, url);
                for (var i = 0; i < 20 && Tabs(w).Count <= tabs; i++) Thread.Sleep(200);
                if (Tabs(w).Count != tabs + 1) return new { skipped = "it opened in another window" };
                var words = ""; AutomationElement page = null;
                for (var i = 0; i < 12; i++)
                {
                    Thread.Sleep(600); try { page = Page(w, 0.5); } catch (Said) { continue; }
                    var now = Words(page); if (now != "" && now == words && i > 2) break; words = now;
                }
                if (page != null) pages.Add(new { url = Address(page), title = page.Current.Name, text = words, browser = Known[usual] });
                // Theirs from the moment they touch it.
                if (Apps.GetForegroundWindow() != w.Handle) break;
                Input.Keys("w", new[] { "ctrl" }); Thread.Sleep(200);
            }
        }
        finally { if (Apps.GetForegroundWindow() == w.Handle && before != IntPtr.Zero) try { Apps.Front(before); } catch (Said) { } }
        return new { pages };
    }
}
