using System;
using System.Collections.Generic;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

/// The mouse and the keyboard, as if a person used them.
static class Input
{
    static readonly Dictionary<string, ushort> Named = new Dictionary<string, ushort> {
        { "return", 13 }, { "enter", 13 }, { "tab", 9 }, { "escape", 27 }, { "esc", 27 }, { "space", 32 }, { "delete", 8 }, { "backspace", 8 }, { "forwarddelete", 46 }, { "del", 46 }, { "up", 38 }, { "down", 40 }, { "left", 37 }, { "right", 39 }, { "home", 36 }, { "end", 35 }, { "pageup", 33 }, { "pagedown", 34 }, { "insert", 45 }, { "printscreen", 44 } };
    // A Mac's Command is Ctrl here: cmd+c copies on both.
    static readonly Dictionary<string, ushort> Held = new Dictionary<string, ushort> { { "cmd", 17 }, { "command", 17 }, { "ctrl", 17 }, { "control", 17 }, { "shift", 16 }, { "alt", 18 }, { "option", 18 }, { "win", 91 }, { "windows", 91 } };

    static ushort Code(string key)
    {
        ushort c; var k = key.ToLowerInvariant(); int n;
        if (Named.TryGetValue(k, out c)) return c;
        if (k.Length == 1 && (k[0] >= 'a' && k[0] <= 'z' || k[0] >= '0' && k[0] <= '9')) return char.ToUpperInvariant(k[0]);
        if (k.Length > 1 && k[0] == 'f' && int.TryParse(k.Substring(1), out n) && n >= 1 && n <= 24) return (ushort)(111 + n);
        if (k.Length == 1) { var s = VkKeyScan(k[0]); if (s != -1 && (s & 0xff00) == 0) return (ushort)(s & 0xff); }
        throw new Said("Unknown key: " + key + ". Supported: return, tab, escape, space, delete, up, down, left, right, home, end, pageup, pagedown, f1-f12, a-z, 0-9");
    }

    public static void Keys(string key, string[] held)
    {
        var code = Code(key); var with = held.Select(m => { ushort c; if (Held.TryGetValue(m.ToLowerInvariant(), out c)) return c; throw new Said("Unknown modifier: " + m); }).Distinct().ToArray();
        foreach (var m in with) Key(m, false);
        try { Key(code, false); Thread.Sleep(40); Key(code, true); } finally { foreach (var m in with.Reverse()) Key(m, true); }
        Thread.Sleep(40);
    }

    /// Types, stopping if the window it was for is no longer in front.
    public static void Write(string text, IntPtr into = default(IntPtr))
    {
        foreach (var c in text.Replace("\r\n", "\n"))
        {
            if (into != IntPtr.Zero && Apps.GetForegroundWindow() != into) throw new Said("Another window came to the front, so typing stopped.");
            if (c == '\n') { Key(13, false); Key(13, true); }
            else if (c == '\t') { Key(9, false); Key(9, true); }
            else Post(Of(0, c, 4), Of(0, c, 6));
            Thread.Sleep(8);
        }
    }

    static void Key(ushort code, bool up)
    {
        uint far = code >= 33 && code <= 46 || code == 91 ? 1u : 0; // the arrows and their neighbours
        Post(Of(code, (ushort)MapVirtualKey(code, 0), far | (up ? 2u : 0)));
    }
    static InputOf Of(ushort key, ushort scan, uint flags) { return new InputOf { type = 1, u = new Union { key = new KeyOf { key = key, scan = scan, flags = flags } } }; }

    /// Input that does nothing, which lets this program choose the window in front.
    public static void Nudge() { Post(new InputOf { type = 0, u = new Union { mouse = new MouseOf { flags = 1 } } }); }

    static void Mouse(int x, int y, uint flags)
    {
        var all = SystemInformation.VirtualScreen;
        Post(new InputOf { type = 0, u = new Union { mouse = new MouseOf { x = (int)Math.Round((x - all.X) * 65535.0 / Math.Max(1, all.Width - 1)), y = (int)Math.Round((y - all.Y) * 65535.0 / Math.Max(1, all.Height - 1)), flags = flags | 0x8000 | 0x4000 | 1 } } });
    }
    static void Post(params InputOf[] what) { if (SendInput((uint)what.Length, what, Marshal.SizeOf(typeof(InputOf))) != what.Length) throw new Said("Windows did not take it. The PC may be locked, or the app in front may be running as administrator."); }

    public static void ClickAt(int x, int y, bool right, int times)
    {
        Mouse(x, y, 0); Thread.Sleep(50);
        for (var i = 0; i < times; i++) { Mouse(x, y, right ? 8u : 2u); Thread.Sleep(40); Mouse(x, y, right ? 16u : 4u); Thread.Sleep(40); }
    }

    public static object Move(Ask a) { int x = a.NeedInt("x"), y = a.NeedInt("y"); Mouse(x, y, 0); return new { status = "moved", x, y }; }
    public static object Click(Ask a) { int x = a.NeedInt("x"), y = a.NeedInt("y"), clicks = Math.Max(1, Math.Min(3, a.Int("clicks", 1))); ClickAt(x, y, a.Text("button") == "right", clicks); return new { status = "clicked", x, y, clicks }; }
    public static object Drag(Ask a)
    {
        int fx = a.NeedInt("from_x"), fy = a.NeedInt("from_y"), tx = a.NeedInt("to_x"), ty = a.NeedInt("to_y");
        Mouse(fx, fy, 0); Thread.Sleep(60); Mouse(fx, fy, 2); Thread.Sleep(100);
        try { for (var i = 1; i <= 15; i++) { Mouse(fx + (tx - fx) * i / 15, fy + (ty - fy) * i / 15, 0); Thread.Sleep(20); } } finally { Mouse(tx, ty, 4); }
        return new { status = "dragged", from = new[] { fx, fy }, to = new[] { tx, ty } };
    }
    public static object Type(Ask a) { var text = a.Need("text"); Write(text, Apps.GetForegroundWindow()); return new { status = "typed", length = text.Length }; }
    public static object Press(Ask a) { var key = a.Need("key"); var modifiers = a.List("modifiers"); Keys(key, modifiers); return new { status = "pressed", key, modifiers }; }
    public static object Combo(Ask a)
    {
        var parts = a.Need("combo").Split('+').Select(p => p.Trim()).Where(p => p != "").ToArray(); if (parts.Length == 0) throw new Said("Invalid combo format");
        var modifiers = parts.Take(parts.Length - 1).ToArray(); Keys(parts.Last(), modifiers); return new { status = "pressed", key = parts.Last(), modifiers };
    }
    public static object Scroll(Ask a)
    {
        int dx = a.Int("dx", 0), dy = a.Int("dy", a.Int("amount", -3));
        // Up to ten is notches of the wheel; more is pixels, about 40 to a notch.
        Func<int, int> turn = v => Math.Max(-6000, Math.Min(6000, Math.Abs((long)v) <= 10 ? v * 120 : v * 3));
        if (dy != 0) Post(new InputOf { type = 0, u = new Union { mouse = new MouseOf { data = turn(dy), flags = 0x800 } } });
        if (dx != 0) Post(new InputOf { type = 0, u = new Union { mouse = new MouseOf { data = turn(dx), flags = 0x1000 } } });
        return new { status = "scrolled", dx, dy };
    }

    /// How long since the person last touched the mouse or keyboard.
    public static double Quiet() { var l = new LastInput { size = 8 }; return GetLastInputInfo(ref l) ? unchecked((uint)Environment.TickCount - l.at) / 1000.0 : 0; }

    [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint size, at; }
    [StructLayout(LayoutKind.Sequential)] struct KeyOf { public ushort key, scan; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Sequential)] struct MouseOf { public int x, y, data; public uint flags, time; public IntPtr extra; }
    [StructLayout(LayoutKind.Explicit)] struct Union { [FieldOffset(0)] public MouseOf mouse; [FieldOffset(0)] public KeyOf key; }
    [StructLayout(LayoutKind.Sequential)] struct InputOf { public uint type; public Union u; }
    [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, InputOf[] what, int size);
    [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint how);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char c);
    [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput l);
}
