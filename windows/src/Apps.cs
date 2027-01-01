using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

/// Any app's windows and controls, through UI Automation, which screen
/// readers use too: read, pressed and filled in without moving the mouse.
static class Apps
{
    // --- Windows on the desktop ------------------------------------------------
    public class Window { public IntPtr Handle; public string App, Program, Title; public int Pid; public Rectangle Place; public bool Small; }

    /// The ones a person can switch to, front to back.
    public static List<Window> Windows()
    {
        var all = new List<Window>();
        EnumWindows((h, l) => {
            if (!IsWindowVisible(h) || GetWindow(h, 4) != IntPtr.Zero && (GetWindowLong(h, -20) & 0x40000) == 0 || (GetWindowLong(h, -20) & 0x80) != 0) return true;
            int hidden; if (DwmGetWindowAttribute(h, 14, out hidden, 4) == 0 && hidden != 0) return true; // on another desktop, or a sleeping app
            var title = new StringBuilder(512); GetWindowText(h, title, 512); if (title.Length == 0) return true;
            int pid; GetWindowThreadProcessId(h, out pid); Rect r; GetWindowRect(h, out r);
            string program = "", app = "";
            try { using (var p = Process.GetProcessById(pid)) { program = p.ProcessName; try { app = p.MainModule.FileVersionInfo.FileDescription; } catch (Exception) { } } } catch (ArgumentException) { return true; }
            if (program == "ApplicationFrameHost") app = title.ToString(); // Windows' own frame around a Store app
            if (pid == Process.GetCurrentProcess().Id) return true;
            all.Add(new Window { Handle = h, App = string.IsNullOrWhiteSpace(app) ? program : app.Trim(), Program = program, Title = title.ToString(), Pid = pid, Place = Rectangle.FromLTRB(r.Left, r.Top, r.Right, r.Bottom), Small = IsIconic(h) });
            return true;
        }, IntPtr.Zero);
        return all;
    }

    static bool Has(string text, string part) { return text.IndexOf(part, StringComparison.OrdinalIgnoreCase) >= 0; }
    static bool Is(string a, string b) { return a.Equals(b, StringComparison.OrdinalIgnoreCase); }

    static List<Window> Of(string app)
    {
        var name = app.Trim(); if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
        var all = Windows();
        foreach (var match in new Func<Window, bool>[] { w => Is(w.App, name) || Is(w.Program, name), w => Has(w.App, name), w => Has(w.Title, name) }) { var its = all.Where(match).ToList(); if (its.Count > 0) return its; }
        throw new Said("App not running: " + app);
    }

    public static object List(Ask a)
    {
        var filter = a.Text("app"); var all = Windows().Where(w => string.IsNullOrEmpty(filter) || Has(w.App, filter) || Has(w.Program, filter)).ToList();
        var windows = all.Select(w => new { app = w.App, title = w.Title, index = all.Where(o => o.App == w.App).ToList().IndexOf(w), pid = w.Pid, x = w.Place.X, y = w.Place.Y, width = w.Place.Width, height = w.Place.Height, minimized = w.Small }).ToArray();
        return new { windows, count = windows.Length };
    }

    public static object Focus(Ask a)
    {
        var its = Of(a.Need("app")); var i = a.Int("index", 0);
        if (i < 0 || i >= its.Count) throw new Said(its[0].App + " has " + its.Count + (its.Count == 1 ? " window." : " windows."));
        Front(its[i].Handle); return new { status = "focused", app = its[i].App };
    }

    /// Brings a window to the front, or says that Windows did not. Windows
    /// lets only the program in use do so, which this one becomes for a moment
    /// by joining its input.
    public static void Front(IntPtr window)
    {
        if (IsIconic(window)) ShowWindow(window, 9);
        for (var tries = 0; tries < 10; tries++)
        {
            if (GetForegroundWindow() == window) return;
            int pid; var me = GetCurrentThreadId(); var theirs = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
            var joined = theirs != 0 && theirs != me && AttachThreadInput(me, theirs, true);
            try { if (tries > 2) Input.Nudge(); SetForegroundWindow(window); BringWindowToTop(window); } finally { if (joined) AttachThreadInput(me, theirs, false); }
            Thread.Sleep(120);
        }
        if (GetForegroundWindow() != window) throw new Said("Windows did not bring that window to the front. The PC may be locked, or the app may be running as administrator.");
    }

    // --- Controls ---------------------------------------------------------------
    // Named as on the Mac, so Closedhand has one set of words for both.
    static readonly Dictionary<string, ControlType[]> Roles = new Dictionary<string, ControlType[]>(StringComparer.OrdinalIgnoreCase) {
        { "AXButton", new[] { ControlType.Button, ControlType.SplitButton } }, { "AXTextField", new[] { ControlType.Edit, ControlType.ComboBox, ControlType.Document } }, { "AXTextArea", new[] { ControlType.Edit, ControlType.Document } },
        { "AXCheckBox", new[] { ControlType.CheckBox } }, { "AXRadioButton", new[] { ControlType.RadioButton } }, { "AXPopUpButton", new[] { ControlType.ComboBox } }, { "AXMenuItem", new[] { ControlType.MenuItem } }, { "AXLink", new[] { ControlType.Hyperlink } },
        { "AXStaticText", new[] { ControlType.Text } }, { "AXImage", new[] { ControlType.Image } }, { "AXTab", new[] { ControlType.TabItem } }, { "AXRow", new[] { ControlType.ListItem, ControlType.DataItem, ControlType.TreeItem } }, { "AXSlider", new[] { ControlType.Slider } } };
    static string Role(ControlType t) { foreach (var r in Roles) if (r.Value[0] == t || r.Key == "AXRow" && r.Value.Contains(t)) return r.Key; return "AX" + t.ProgrammaticName.Replace("ControlType.", ""); }
    static readonly HashSet<ControlType> Frames = new HashSet<ControlType> { ControlType.Pane, ControlType.Group, ControlType.Custom, ControlType.Window, ControlType.Separator, ControlType.TitleBar, ControlType.ScrollBar, ControlType.Thumb };

    static CacheRequest Wanted()
    {
        var c = new CacheRequest { TreeScope = TreeScope.Element, AutomationElementMode = AutomationElementMode.Full };
        foreach (var p in new[] { AutomationElement.NameProperty, AutomationElement.ControlTypeProperty, AutomationElement.HelpTextProperty, AutomationElement.IsPasswordProperty, AutomationElement.AutomationIdProperty, AutomationElement.IsOffscreenProperty, AutomationElement.IsEnabledProperty, ValuePattern.ValueProperty }) c.Add(p);
        c.Add(ValuePattern.Pattern); return c;
    }

    /// A window's controls in the order they are in, each with how deep it is:
    /// frames nothing is written on are passed through and don't count.
    public static IEnumerable<KeyValuePair<int, AutomationElement>> Under(AutomationElement root, int deep, double seconds)
    {
        var clock = Stopwatch.StartNew(); var wanted = Wanted();
        var next = new Stack<KeyValuePair<int, AutomationElement>>(); next.Push(new KeyValuePair<int, AutomationElement>(0, root));
        var first = true;
        while (next.Count > 0 && clock.Elapsed.TotalSeconds < seconds)
        {
            var here = next.Pop(); var depth = here.Key;
            if (!first)
            {
                if (depth >= deep) continue;
                string name = here.Value.Cached.Name ?? "";
                if (!Frames.Contains(here.Value.Cached.ControlType) || name != "") { yield return here; depth++; }
            }
            first = false;
            AutomationElementCollection inside;
            try { using (wanted.Activate()) inside = here.Value.FindAll(TreeScope.Children, System.Windows.Automation.Condition.TrueCondition); } catch (Exception) { continue; } // gone since
            for (var i = inside.Count - 1; i >= 0; i--) next.Push(new KeyValuePair<int, AutomationElement>(depth, inside[i]));
        }
    }

    public static string ValueOf(AutomationElement e)
    {
        if (e.Cached.IsPassword) return "";
        object v; try { v = e.GetCachedPropertyValue(ValuePattern.ValueProperty, true); } catch (InvalidOperationException) { return ""; }
        return v as string ?? "";
    }

    /// What is written in a document, which says so another way than a box does.
    static string Written(AutomationElement e, int most)
    {
        try { object t; return e.TryGetCurrentPattern(TextPattern.Pattern, out t) ? ((TextPattern)t).DocumentRange.GetText(most).Trim() : ""; }
        catch (ElementNotAvailableException) { return ""; } catch (InvalidOperationException) { return ""; }
    }

    static AutomationElement Root(Window w) { try { return AutomationElement.FromHandle(w.Handle); } catch (Exception) { throw new Said(w.App + " closed, or Windows does not let Closedhand see into it."); } }

    public static object Read(Ask a)
    {
        var w = Of(a.Need("app"))[0]; var elements = new List<object>();
        foreach (var e in Under(Root(w), Math.Max(1, Math.Min(40, a.Int("depth", 3))), 15))
        {
            var c = e.Value.Cached; var info = new Dictionary<string, object> { { "role", Role(c.ControlType) }, { "depth", e.Key } }; var value = ValueOf(e.Value); var most = c.ControlType == ControlType.Document ? 4000 : 200;
            if (value == "" && !c.IsPassword && (c.ControlType == ControlType.Document || c.ControlType == ControlType.Edit)) value = Written(e.Value, most);
            if (!string.IsNullOrEmpty(c.Name)) info["title"] = c.Name.Length > 200 ? c.Name.Substring(0, 200) : c.Name;
            if (value != "" && value != c.Name) info["value"] = value.Length > most ? value.Substring(0, most) : value;
            if (!string.IsNullOrEmpty(c.HelpText) && c.HelpText != c.Name) info["description"] = c.HelpText;
            if (!c.IsEnabled) info["disabled"] = true;
            elements.Add(info); if (elements.Count >= 200) break;
        }
        return new { elements, count = elements.Count, app = w.App, window = w.Title };
    }

    /// The control with these words on it: the words exactly, then somewhere in
    /// it; of the kind asked for, then of any kind that can be used that way.
    public static AutomationElement Find(AutomationElement root, string words, string help, ControlType[] kinds, Func<AutomationElement, bool> usable, double seconds)
    {
        AutomationElement part = null, other = null;
        foreach (var e in Under(root, 60, seconds))
        {
            var c = e.Value.Cached; string name = c.Name ?? "", about = c.HelpText ?? "";
            var kind = kinds.Contains(c.ControlType);
            if (string.IsNullOrEmpty(words) && string.IsNullOrEmpty(help)) { if (kind) return e.Value; continue; }
            bool exact = !string.IsNullOrEmpty(words) && Is(name.Trim(), words.Trim()), some = !string.IsNullOrEmpty(words) && Has(name, words.Trim()) || !string.IsNullOrEmpty(help) && (Has(about, help) || Has(name, help));
            if (kind && exact) return e.Value;
            if (kind && some) part = part ?? e.Value;
            else if (exact && other == null && usable(e.Value)) other = e.Value;
        }
        return part ?? other;
    }

    static ControlType[] Kinds(string role)
    {
        ControlType[] k; if (Roles.TryGetValue(role, out k)) return k;
        var name = role.StartsWith("AX") ? role.Substring(2) : role; var f = typeof(ControlType).GetField(name);
        if (f == null) throw new Said("There is no role " + role + ". They are " + string.Join(", ", Roles.Keys) + ".");
        return new[] { (ControlType)f.GetValue(null) };
    }

    static T Pattern<T>(AutomationElement e, AutomationPattern p) where T : BasePattern { object o; return e.TryGetCurrentPattern(p, out o) ? (T)o : null; }
    public static bool CanPress(AutomationElement e) { object o; return e.TryGetCurrentPattern(InvokePattern.Pattern, out o) || e.TryGetCurrentPattern(SelectionItemPattern.Pattern, out o) || e.TryGetCurrentPattern(TogglePattern.Pattern, out o) || e.TryGetCurrentPattern(ExpandCollapsePattern.Pattern, out o); }
    public static bool CanFill(AutomationElement e) { var v = Pattern<ValuePattern>(e, ValuePattern.Pattern); return v != null && !v.Current.IsReadOnly; }

    public static void Press(AutomationElement e, IntPtr window)
    {
        if (!e.Current.IsEnabled) throw new Said("\"" + e.Current.Name + "\" can't be pressed at the moment.");
        // Some buttons answer only once what they open is closed again.
        Exception wrong = null; var pressed = false; var done = new ManualResetEvent(false);
        ThreadPool.QueueUserWorkItem(s => {
            try
            {
                var i = Pattern<InvokePattern>(e, InvokePattern.Pattern); var sel = Pattern<SelectionItemPattern>(e, SelectionItemPattern.Pattern); var t = Pattern<TogglePattern>(e, TogglePattern.Pattern); var x = Pattern<ExpandCollapsePattern>(e, ExpandCollapsePattern.Pattern);
                pressed = true;
                if (i != null) i.Invoke(); else if (t != null) t.Toggle(); else if (sel != null) sel.Select(); else if (x != null) { if (x.Current.ExpandCollapseState == ExpandCollapseState.Expanded) x.Collapse(); else x.Expand(); } else pressed = false;
            }
            catch (Exception ex) { wrong = ex; }
            done.Set();
        });
        if (!done.WaitOne(5000)) return;
        if (wrong is ElementNotAvailableException) return; // it went as it was pressed
        if (wrong != null) throw new Said("Could not press it: " + wrong.Message);
        if (pressed) return;
        System.Windows.Point at;
        if (!e.TryGetClickablePoint(out at)) throw new Said("Could not press it: it is not on the screen.");
        Front(window); Input.ClickAt((int)at.X, (int)at.Y, false, 1);
    }

    public static void Fill(AutomationElement e, string value, IntPtr window)
    {
        if (!e.Current.IsEnabled) throw new Said("\"" + e.Current.Name + "\" can't be filled in at the moment.");
        var v = Pattern<ValuePattern>(e, ValuePattern.Pattern);
        if (v != null && !v.Current.IsReadOnly) { v.SetValue(value); return; }
        // An editor that takes only what is typed.
        Front(window); e.SetFocus(); Thread.Sleep(100);
        if (GetForegroundWindow() != window) throw new Said("Another window came to the front, so nothing was typed.");
        Input.Keys("a", new[] { "ctrl" }); Input.Write(value);
    }

    public static object Click(Ask a)
    {
        var w = Of(a.Need("app"))[0]; string title = a.Text("title"), help = a.Text("description"), role = a.Text("role") ?? "AXButton";
        if (string.IsNullOrEmpty(title) && string.IsNullOrEmpty(help)) throw new Said("title or description required");
        var e = Find(Root(w), title, help, Kinds(role), CanPress, 14);
        if (e == null) throw new Said("Element not found with role=" + role + ", title=" + (title ?? "none") + ", description=" + (help ?? "none"));
        Press(e, w.Handle); return new { status = "clicked" };
    }

    public static object SetValue(Ask a)
    {
        var w = Of(a.Need("app"))[0]; var value = a.Need("value"); var role = a.Text("role") ?? "AXTextField";
        var e = Find(Root(w), a.Text("title"), null, Kinds(role), CanFill, 14);
        if (e == null) throw new Said("Element not found with role=" + role + ", title=" + (a.Text("title") ?? "none"));
        Fill(e, value, w.Handle); return new { status = "value_set" };
    }

    // --- Opening and typing into apps ---------------------------------------------
    /// By the name it has in the Start menu, never by a path, which could be anything.
    public static object Launch(Ask a)
    {
        var name = a.Need("app").Trim(); if (name.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) name = name.Substring(0, name.Length - 4);
        if (name == "" || name.IndexOfAny("\\/:\"<>|".ToCharArray()) >= 0) throw new Said("Give the app's name as the Start menu has it, not a path.");
        var opened = Sight.Apart(() => {
            dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("Shell.Application")); var all = new List<KeyValuePair<string, string>>();
            foreach (dynamic i in shell.NameSpace("shell:AppsFolder").Items()) all.Add(new KeyValuePair<string, string>((string)i.Name, (string)i.Path));
            foreach (var match in new Func<string, bool>[] { n => Is(n, name), n => n.StartsWith(name, StringComparison.OrdinalIgnoreCase), n => Has(n, name) })
                foreach (var i in all.Where(i => match(i.Key)).OrderBy(i => i.Key.Length).Take(1))
                {
                    Process.Start(new ProcessStartInfo("explorer.exe", "\"shell:AppsFolder\\" + i.Value + "\"") { UseShellExecute = false }).Dispose(); return i.Key;
                }
            return null;
        });
        if (opened == null) throw new Said("There is no app called " + name + " in the Start menu.");
        return new { status = "launched", app = opened };
    }

    public static object TypeTo(Ask a)
    {
        var text = a.Need("text"); var w = Of(a.Need("app"))[0]; var enter = a.Yes("press_enter", true);
        Front(w.Handle); Thread.Sleep(200); Input.Write(text, w.Handle); if (enter) Input.Keys("return", new string[0]);
        return new { status = "typed", app = w.App, text, enter };
    }

    [StructLayout(LayoutKind.Sequential)] struct Rect { public int Left, Top, Right, Bottom; }
    delegate bool Each(IntPtr window, IntPtr with);
    [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr with);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr window);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
    [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
    [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr window, int which);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int most);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect place);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out int pid);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr window);
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint mine, uint theirs, bool join);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr window, int which, out int value, int size);
}
