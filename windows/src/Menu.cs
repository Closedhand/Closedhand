using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Text;
using System.Linq;
using System.Runtime.InteropServices;
using System.Windows.Forms;

/// The menu by the clock, as Closedhand for Mac has it (MenuView.swift): how
/// Closedhand is, the way in, what Closedhand can use on this PC, and the few
/// choices about the app itself.
class Menu : Form
{
    /// What the menu shows, read from the tray each time it draws itself.
    public class Now { public string Word = "", Line, Open = "Open Closedhand", Update = ""; public bool Good, Bad, CanOpen = true, CanUpdate, CanQuit = true; public string Using; }

    public Func<Now> Read = () => new Now();
    public Action OnOpen = () => { }, OnUpdate = () => { }, OnQuit = () => { };
    public Action<bool> OnAwake = on => { }, OnLogin = on => { };
    public Func<bool> Login = () => false;

    readonly float k;
    readonly Head head; readonly Note line, title;
    readonly Row open, update, quit;
    readonly Dictionary<string, Switch> uses = new Dictionary<string, Switch>();
    readonly Dictionary<string, Note> under = new Dictionary<string, Note>();
    readonly Dictionary<string, long> until = new Dictionary<string, long>();
    readonly Switch awake, login;
    readonly Rule[] rules = { new Rule(), new Rule(), new Rule() };
    readonly System.Windows.Forms.Timer beat = new System.Windows.Forms.Timer { Interval = 250 };
    bool filling; long hidden = -1000; Point corner;
    /// Pictures of it are taken without it closing.
    public bool Stay { get; set; }

    static readonly Dictionary<string, string> Can = new Dictionary<string, string> { { Switches.Apps, "Closedhand can now click and type." }, { Switches.Browser, "Closedhand can now use your browser." }, { Switches.Files, "Closedhand can now use your files." }, { Switches.Terminal, "Closedhand can now run commands." } };

    public Menu()
    {
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) k = g.DpiX / 96f;
        Text = "Closedhand menu"; FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; StartPosition = FormStartPosition.Manual; AutoScaleMode = AutoScaleMode.None; DoubleBuffered = true; KeyPreview = true;
        head = new Head(k); line = new Note(k); title = new Note(k) { Text = Spoken.It("What Closedhand can use on this PC") };
        open = new Row(k) { Icon = null, Strong = true }; update = new Row(k) { Small = true }; quit = new Row(k) { Text = Spoken.It("Quit Closedhand"), Small = true, AtRight = true };
        awake = new Switch(k, Spoken.It("Keep PC awake"), Icons.Bolt); login = new Switch(k, Spoken.It("Launch at login"), Icons.Sunrise);
        Controls.AddRange(new Control[] { head, line, open, rules[0], title });
        var pictures = new Dictionary<string, Action<Graphics, Pen>> { { Switches.Screen, Icons.Eye }, { Switches.Apps, Icons.Tap }, { Switches.Browser, Icons.Globe }, { Switches.Files, Icons.Folder }, { Switches.Terminal, Icons.Terminal } };
        foreach (var which in new[] { Switches.Screen, Switches.Apps, Switches.Browser, Switches.Files, Switches.Terminal })
        {
            var its = which; var s = new Switch(k, Spoken.It(Switches.Name(which)), pictures[which]); var n = new Note(k) { In = true };
            s.CheckedChanged += (o, e) => { if (!filling) Turn(its, s.Checked); };
            uses[which] = s; under[which] = n; Controls.Add(s); Controls.Add(n);
        }
        // A switch that can't be used still says why.
        MouseDown += (s, e) => { if (uses[Switches.Files].Bounds.Contains(e.Location) && !uses[Switches.Files].Enabled) Tell(Switches.Files, "Terminal needs Files on."); };
        awake.CheckedChanged += (s, e) => { if (!filling) OnAwake(awake.Checked); }; login.CheckedChanged += (s, e) => { if (!filling) { OnLogin(login.Checked); Fill(); } };
        open.Click += (s, e) => { Away(); OnOpen(); }; update.Click += (s, e) => { OnUpdate(); Fill(); }; quit.Click += (s, e) => { Away(); OnQuit(); };
        Controls.AddRange(new Control[] { rules[1], awake, login, update, rules[2], quit });
        // Pressing anywhere else closes it, even where Windows never made it the window in use.
        beat.Tick += (s, e) => { if (!Stay && MouseButtons != MouseButtons.None && !Bounds.Contains(Cursor.Position)) Away(); else Fill(); };
        Deactivate += (s, e) => { if (!Stay) Away(); };
        KeyDown += (s, e) => { if (e.KeyCode == Keys.Escape) Away(); else if (e.KeyCode == Keys.Down || e.KeyCode == Keys.Up) { SelectNextControl(ActiveControl, e.KeyCode == Keys.Down, true, true, true); e.Handled = true; } };
    }

    int Px(double v) { return (int)Math.Round(v * k); }
    protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ClassStyle |= 0x20000; p.ExStyle |= 0x80; return p; } } // a shadow, and not among the windows to switch to

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int round = 2; try { DwmSetWindowAttribute(Handle, 33, ref round, 4); } catch (DllNotFoundException) { } // Windows 11's corners
    }

    void Turn(string which, bool on)
    {
        var files = Switches.On(Switches.Files); Switches.Set(which, on);
        until.Remove(which); if (on && Can.ContainsKey(which)) Tell(which, Can[which]);
        if (which == Switches.Terminal && on && !files) Tell(Switches.Files, "Turned on with Terminal.");
        Fill();
    }
    void Tell(string which, string words) { under[which].Text = Spoken.It(words); until[which] = Pc.Up + 4000; Fill(); }

    /// Opened by the clock, or closed where it was open.
    public void Toggle() { if (Visible) Away(); else if (Pc.Up - hidden > 300) Open(); }
    public void Open()
    {
        var at = Cursor.Position; var area = Screen.FromPoint(at).WorkingArea;
        // By the clock, wherever the taskbar is.
        corner = new Point(Math.Max(area.Left + Px(12), Math.Min(at.X + Px(150), area.Right - Px(12))), at.Y < area.Top + area.Height / 2 ? -1 : area.Bottom - Px(12));
        if (corner.Y < 0) corner.Y = -(area.Top + Px(12));
        Show(corner);
    }
    /// Asked for by setup rather than pressed: by the clock, wherever the pointer is.
    public void Unasked()
    {
        if (Visible) return;
        var area = Screen.PrimaryScreen.WorkingArea; var above = Screen.PrimaryScreen.Bounds.Top < area.Top;
        Show(new Point(area.Right - Px(12), above ? -(area.Top + Px(12)) : area.Bottom - Px(12)));
    }
    /// Its bottom right corner there, or its top right where the height is below 0.
    public void Show(Point at)
    {
        corner = at; until.Clear(); head.Ring(); Fill(); Show(); beat.Start();
        if (!Stay) try { Apps.Front(Handle); } catch (Said) { }
        Activate(); ActiveControl = null;
    }
    public void Away() { beat.Stop(); if (Visible) { Hide(); hidden = Pc.Up; } }

    public void Fill()
    {
        var now = Read(); var look = Look.Now; filling = true;
        SuspendLayout();
        BackColor = Shade(look, 0.035);
        foreach (Control c in Controls) { c.BackColor = BackColor; c.ForeColor = look.Muted; var r = c as IDressed; if (r != null) r.Look = look; }
        head.Word = Spoken.It(now.Word); head.Good = now.Good; head.Bad = now.Bad;
        line.Text = Spoken.It(now.Using != null ? "Closedhand is using: " + now.Using : now.Line ?? ""); line.ForeColor = now.Using != null ? look.Accent : now.Bad ? look.Danger : look.Muted;
        open.Text = Spoken.It(now.Open); open.Enabled = now.CanOpen; open.Icon = Icons.Away;
        foreach (var u in uses)
        {
            u.Value.Checked = Switches.On(u.Key); u.Value.Enabled = !(u.Key == Switches.Files && Switches.On(Switches.Terminal));
            long t; if (!until.TryGetValue(u.Key, out t) || Pc.Up > t) under[u.Key].Text = "";
        }
        awake.Checked = Pc.Get("KeepAwake", 0) == 1; login.Checked = Login();
        update.Text = Spoken.It(now.Update); update.Enabled = now.CanUpdate; update.Icon = now.Update == "Up to date" ? Icons.Done : now.Update.StartsWith("Couldn't") ? Icons.Wrong : (Action<Graphics, Pen>)Icons.Down; update.Bad = now.Update.StartsWith("Couldn't");
        quit.Enabled = now.CanQuit;
        filling = false;
        Place(); ResumeLayout(); Invalidate(true);
    }

    static Color Shade(Look look, double by) { Func<int, int, int> m = (a, b) => (int)Math.Round(a + (b - a) * by); return Color.FromArgb(m(look.Ground.R, look.Text.R), m(look.Ground.G, look.Text.G), m(look.Ground.B, look.Text.B)); }

    void Place()
    {
        int wide = Px(288), side = Px(6), y = Px(8), inner = wide - 2 * side;
        Action<Control, double> put = (c, tall) => { c.Visible = true; c.SetBounds(side, y, inner, Px(tall)); y += Px(tall); };
        Action<Note, double> say = (n, after) => { if (n.Text == "") { n.Visible = false; return; } n.Visible = true; var h = n.Tall(inner); n.SetBounds(side, y, inner, h); y += h + Px(after); };
        put(head, 30); say(line, 4); put(open, 32);
        put(rules[0], 13); say(title, 5);
        foreach (var u in uses) { put(u.Value, 30); say(under[u.Key], 6); }
        put(rules[1], 13); put(awake, 30); put(login, 30); put(update, 28);
        put(rules[2], 13); put(quit, 28); y += Px(6);
        var top = corner.Y < 0 ? -corner.Y : corner.Y - y; var place = new Rectangle(corner.X - wide, top, wide, y);
        if (Bounds != place) Bounds = place;
    }

    protected override void OnPaint(PaintEventArgs e) { using (var pen = new Pen(Shade(Look.Now, 0.16))) e.Graphics.DrawRectangle(pen, 0, 0, Width - 1, Height - 1); }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int what, ref int value, int size);

    // --- Its parts ----------------------------------------------------------------
    interface IDressed { Look Look { set; } }

    static void Fine(Graphics g) { g.SmoothingMode = SmoothingMode.AntiAlias; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.InterpolationMode = InterpolationMode.HighQualityBicubic; }
    static Color Mix(Color a, Color b, double t) { return Color.FromArgb((int)(a.R + (b.R - a.R) * t), (int)(a.G + (b.G - a.G) * t), (int)(a.B + (b.B - a.B) * t)); }
    /// A control's own rounded ground, a little lit under the pointer.
    static void Lit(Graphics g, Control c, Color ink, bool over, float k)
    {
        g.Clear(c.BackColor); Fine(g); if (!over) return;
        using (var b = new SolidBrush(Mix(c.BackColor, ink, 0.09))) using (var p = Round(new RectangleF(0, 0, c.Width, c.Height), 6 * k)) g.FillPath(b, p);
    }
    static GraphicsPath Round(RectangleF r, float by)
    {
        var p = new GraphicsPath(); float d = Math.Min(by * 2, Math.Min(r.Width, r.Height));
        p.AddArc(r.X, r.Y, d, d, 180, 90); p.AddArc(r.Right - d, r.Y, d, d, 270, 90); p.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90); p.AddArc(r.X, r.Bottom - d, d, d, 90, 90); p.CloseFigure(); return p;
    }
    static void Picture(Graphics g, Action<Graphics, Pen> icon, Color ink, float x, float y, float size)
    {
        var was = g.Save(); g.TranslateTransform(x, y); g.ScaleTransform(size / 16, size / 16);
        using (var pen = new Pen(ink, 1.35f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round }) icon(g, pen);
        g.Restore(was);
    }

    /// The fist, the name, and how Closedhand is.
    class Head : Control, IDressed
    {
        public Look Look { get; set; } public string Word = ""; public bool Good, Bad;
        readonly float k; readonly Font name, word; Bitmap fist; Color drawn; readonly Stopwatch ring = Stopwatch.StartNew(); readonly System.Windows.Forms.Timer beat = new System.Windows.Forms.Timer { Interval = 30 };
        public Head(float k)
        {
            this.k = k; name = Letters.Face("DM Sans SemiBold", 14 * k); word = Letters.Face("DM Sans", 12 * k); Look = Look.Now; TabStop = false;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true); SetStyle(ControlStyles.Selectable, false);
            beat.Tick += (s, e) => { Invalidate(); if (ring.ElapsedMilliseconds > 1400) beat.Stop(); };
        }
        /// One ring out from the dot as the menu opens, never on a loop.
        public void Ring() { ring.Restart(); beat.Start(); }
        protected override void Dispose(bool all) { beat.Dispose(); if (fist != null) fist.Dispose(); base.Dispose(all); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; g.Clear(BackColor); Fine(g); AccessibleName = "Closedhand, " + Word; AccessibleRole = AccessibleRole.StaticText;
            if (fist == null || drawn != Look.Text) { if (fist != null) fist.Dispose(); fist = Fist.Whole(Look.Text); drawn = Look.Text; }
            float wide = 21 * k, tall = wide * fist.Height / fist.Width; g.DrawImage(fist, new RectangleF(8 * k, (Height - tall) / 2, wide, tall));
            Letters.Left(g, "Closedhand", name, Look.Text, 37 * k, Height);
            var w = Letters.Measure(Word, word, 0).Width; var x = Width - 9 * k - w; Letters.Left(g, Word, word, Look.Muted, x, Height);
            var c = Good ? Look.Ok : Bad ? Look.Danger : Look.Muted; float d = 7 * k, dx = x - 14 * k, dy = (Height - d) / 2;
            var t = Math.Min(1, Math.Max(0, (ring.ElapsedMilliseconds - 150) / 1100.0));
            if (t > 0 && t < 1) { var s = (float)(d * (1 + 1.8 * (1 - (1 - t) * (1 - t)))); using (var pen = new Pen(Color.FromArgb((int)(150 * (1 - t)), c), 1.5f * k)) g.DrawEllipse(pen, dx + (d - s) / 2, dy + (d - s) / 2, s, s); }
            for (var i = 3; i > 0; i--) using (var b = new SolidBrush(Color.FromArgb(26, c))) g.FillEllipse(b, dx - i * k, dy - i * k, d + 2 * i * k, d + 2 * i * k);
            using (var b = new SolidBrush(c)) g.FillEllipse(b, dx, dy, d, d);
        }
    }

    /// A line of quiet words, under a switch or on its own.
    class Note : Label
    {
        readonly float k; public bool In;
        public Note(float k) { this.k = k; Font = Letters.Face("DM Sans", 12 * k); TabStop = false; SetStyle(ControlStyles.OptimizedDoubleBuffer, true); }
        float X { get { return (In ? 35 : 9) * k; } }
        public int Tall(int width) { return Letters.Measure(Text, Font, (int)(width - X - 8 * k)).Height + (int)(2 * k); }
        protected override void OnPaint(PaintEventArgs e) { e.Graphics.Clear(BackColor); Letters.Left(e.Graphics, Text, Font, ForeColor, new RectangleF(X, 0, Width - X - 6 * k, Height + 4)); }
    }

    class Rule : Control
    {
        public Rule() { TabStop = false; SetStyle(ControlStyles.UserPaint | ControlStyles.OptimizedDoubleBuffer | ControlStyles.AllPaintingInWmPaint, true); SetStyle(ControlStyles.Selectable, false); AccessibleRole = AccessibleRole.Separator; }
        protected override void OnPaint(PaintEventArgs e) { e.Graphics.Clear(BackColor); using (var pen = new Pen(Mix(BackColor, ForeColor, 0.28))) e.Graphics.DrawLine(pen, Height * 0.7f, Height / 2, Width - Height * 0.7f, Height / 2); }
    }

    /// Something to press, lit under the pointer.
    class Row : Button, IDressed
    {
        public Look Look { get; set; } public Action<Graphics, Pen> Icon; public bool Strong, Small, AtRight, Bad; readonly float k; bool over; readonly Font strong, small;
        public Row(float k)
        {
            this.k = k; Look = Look.Now; strong = Letters.Face("DM Sans SemiBold", 14 * k); small = Letters.Face("DM Sans", 12.5f * k);
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true); Cursor = Cursors.Hand;
            MouseEnter += (s, e) => { over = true; Invalidate(); }; MouseLeave += (s, e) => { over = false; Invalidate(); };
        }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; var f = Strong ? strong : small; var ink = Bad ? Look.Danger : Strong || over && Enabled ? Look.Text : Look.Muted; if (!Enabled && Strong) ink = Mix(BackColor, Look.Text, 0.45);
            Lit(g, this, Look.Text, (over || Focused && ShowFocusCues) && Enabled, k);
            if (Strong) { Letters.Left(g, Text, f, ink, 9 * k, Height); Picture(g, Icon, Look.Muted, Width - 22 * k, (Height - 13 * k) / 2, 13 * k); }
            else if (AtRight) Letters.Left(g, Text, f, ink, Width - 9 * k - Letters.Measure(Text, f, 0).Width, Height);
            else { Picture(g, Icon, ink, 10 * k, (Height - 14 * k) / 2, 14 * k); Letters.Left(g, Text, f, ink, 35 * k, Height); }
        }
    }

    /// A choice with its switch, green while on.
    class Switch : CheckBox, IDressed
    {
        public Look Look { get; set; } readonly float k; readonly Action<Graphics, Pen> icon; bool over; double at; readonly System.Windows.Forms.Timer slide = new System.Windows.Forms.Timer { Interval = 15 };
        public Switch(float k, string text, Action<Graphics, Pen> icon)
        {
            this.k = k; this.icon = icon; Text = text; Look = Look.Now; Font = Letters.Face("DM Sans", 13.5f * k); AutoSize = false;
            SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true); Cursor = Cursors.Hand;
            MouseEnter += (s, e) => { over = true; Invalidate(); }; MouseLeave += (s, e) => { over = false; Invalidate(); };
            slide.Tick += (s, e) => { var to = Checked ? 1.0 : 0; at += (to - at) * 0.35; if (Math.Abs(to - at) < 0.02) { at = to; slide.Stop(); } Invalidate(); };
            CheckedChanged += (s, e) => { if (Visible) slide.Start(); else at = Checked ? 1 : 0; };
            VisibleChanged += (s, e) => { if (!slide.Enabled) at = Checked ? 1 : 0; };
        }
        protected override void Dispose(bool all) { slide.Dispose(); base.Dispose(all); }
        protected override void OnPaint(PaintEventArgs e)
        {
            var g = e.Graphics; var able = Enabled ? 1 : 0.5; Lit(g, this, Look.Text, (over || Focused && ShowFocusCues) && Enabled, k);
            Picture(g, icon, Mix(BackColor, Checked ? Look.Ok : Look.Muted, able), 9 * k, (Height - 16 * k) / 2, 16 * k);
            Letters.Left(g, Text, Font, Mix(BackColor, Look.Text, able), 35 * k, Height);
            float w = 28 * k, h = 16 * k, x = Width - w - 9 * k, y = (Height - h) / 2, d = h - 4 * k;
            using (var p = Round(new RectangleF(x, y, w, h), h / 2)) using (var b = new SolidBrush(Mix(BackColor, Mix(Mix(BackColor, Look.Text, 0.24), Look.Ok, at), able))) g.FillPath(b, p);
            using (var b = new SolidBrush(Mix(BackColor, Look.Text.GetBrightness() > 0.5 ? Look.Text : Color.White, Enabled ? 1 : 0.7))) g.FillEllipse(b, x + 2 * k + (float)((w - d - 4 * k) * at), y + 2 * k, d, d);
        }
    }
}

/// The menu's pictures, in the app's one line style, drawn in a box of 16.
static class Icons
{
    static PointF P(double x, double y) { return new PointF((float)x, (float)y); }
    static void Line(Graphics g, Pen p, params double[] at) { var pts = new PointF[at.Length / 2]; for (var i = 0; i < pts.Length; i++) pts[i] = P(at[2 * i], at[2 * i + 1]); g.DrawLines(p, pts); }
    static void Ring(Graphics g, Pen p, double x, double y, double r) { g.DrawEllipse(p, (float)(x - r), (float)(y - r), (float)(2 * r), (float)(2 * r)); }

    public static void Eye(Graphics g, Pen p) { using (var a = new GraphicsPath()) { a.AddBezier(P(1, 8), P(4.2, 2.4), P(11.8, 2.4), P(15, 8)); a.AddBezier(P(15, 8), P(11.8, 13.6), P(4.2, 13.6), P(1, 8)); a.CloseFigure(); g.DrawPath(p, a); } Ring(g, p, 8, 8, 2.2); }
    /// A pointer, pressing.
    public static void Tap(Graphics g, Pen p) { using (var a = new GraphicsPath()) { a.AddLines(new[] { P(6.2, 6.2), P(14.4, 9.2), P(10.8, 10.8), P(9.2, 14.4) }); a.CloseFigure(); g.DrawPath(p, a); } Line(g, p, 5.2, 1.4, 5.7, 3.2); Line(g, p, 1.4, 5.2, 3.2, 5.7); Line(g, p, 2.4, 2.4, 3.7, 3.7); }
    public static void Globe(Graphics g, Pen p) { Ring(g, p, 8, 8, 6.4); g.DrawEllipse(p, 5.2f, 1.6f, 5.6f, 12.8f); Line(g, p, 1.6, 8, 14.4, 8); }
    public static void Folder(Graphics g, Pen p) { using (var a = new GraphicsPath()) { a.AddLines(new[] { P(1.6, 12.8), P(1.6, 3.4), P(6, 3.4), P(7.6, 5.2), P(14.4, 5.2), P(14.4, 12.8) }); a.CloseFigure(); g.DrawPath(p, a); } }
    public static void Terminal(Graphics g, Pen p) { g.DrawRectangle(p, 1.4f, 2.6f, 13.2f, 10.8f); Line(g, p, 4.2, 5.8, 6.6, 8, 4.2, 10.2); Line(g, p, 8.4, 10.4, 11.6, 10.4); }
    public static void Bolt(Graphics g, Pen p) { using (var a = new GraphicsPath()) { a.AddLines(new[] { P(9, 1.4), P(3.2, 9.2), P(7.4, 9.2), P(6.8, 14.6), P(12.8, 6.6), P(8.6, 6.6) }); a.CloseFigure(); g.DrawPath(p, a); } }
    public static void Sunrise(Graphics g, Pen p) { g.DrawArc(p, 4.6f, 6.6f, 6.8f, 6.8f, 180, 180); Line(g, p, 1.4, 12.8, 14.6, 12.8); Line(g, p, 8, 1.8, 8, 4.2); Line(g, p, 2.8, 4.8, 4.2, 6.2); Line(g, p, 13.2, 4.8, 11.8, 6.2); Line(g, p, 1.4, 10, 2.4, 10); Line(g, p, 13.6, 10, 14.6, 10); }
    public static void Away(Graphics g, Pen p) { Line(g, p, 3.6, 12.4, 12.4, 3.6); Line(g, p, 5.4, 3.6, 12.4, 3.6, 12.4, 10.6); }
    public static void Down(Graphics g, Pen p) { Ring(g, p, 8, 8, 6.6); Line(g, p, 8, 4.6, 8, 11.2); Line(g, p, 5.4, 8.6, 8, 11.2, 10.6, 8.6); }
    public static void Done(Graphics g, Pen p) { Ring(g, p, 8, 8, 6.6); Line(g, p, 5, 8.2, 7.2, 10.4, 11.2, 5.8); }
    public static void Wrong(Graphics g, Pen p) { Ring(g, p, 8, 8, 6.6); Line(g, p, 8, 4.4, 8, 8.8); Line(g, p, 8, 11.4, 8, 11.5); }
}
