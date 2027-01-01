using System;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

/// Closedhand's colours (webapp/public/interface.css), dark or light as the
/// person has Windows.
class Look
{
    public Color Ground, Text, Muted, Accent, Danger, Ok;
    static readonly Look Dark = new Look { Ground = Color.FromArgb(16, 14, 13), Text = Color.FromArgb(239, 230, 214), Muted = Color.FromArgb(182, 175, 164), Accent = Color.FromArgb(216, 98, 75), Danger = Color.FromArgb(242, 100, 126), Ok = Color.FromArgb(141, 189, 121) };
    static readonly Look Light = new Look { Ground = Color.FromArgb(239, 230, 214), Text = Color.FromArgb(26, 24, 23), Muted = Color.FromArgb(94, 87, 79), Accent = Color.FromArgb(196, 81, 59), Danger = Color.FromArgb(179, 19, 61), Ok = Color.FromArgb(67, 112, 50) };
    public static Look Now { get { return IsLight("AppsUseLightTheme") ? Light : Dark; } }
    public static bool IsLight(string which) { return (Registry.GetValue(@"HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize", which, 1) as int?) != 0; }
}

/// The one window: what is happening, painted as the fist by one brush, from
/// the wrist round to the thumb, as far along as it has got; or what the
/// person has to choose.
class StatusWindow : Form
{
    readonly Fist fist = new Fist();
    readonly Lines head = new Lines(), body = new Lines();
    readonly Words main = new Words(true), other = new Words(false);
    readonly float k;
    Action onMain, onOther;

    public StatusWindow()
    {
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) k = g.DpiX / 96f;
        Text = "Closedhand"; Icon = new Icon(new MemoryStream(Linux.Read("Closedhand.ico")));
        FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
        AutoScaleMode = AutoScaleMode.None; ClientSize = new Size(Px(420), Px(400)); DoubleBuffered = true;
        head.Font = Letters.Face("DM Sans SemiBold", 21 * k); body.Font = Letters.Face("DM Sans", 14.5f * k);
        foreach (var l in new[] { head, body }) Controls.Add(l);
        main.Font = other.Font = Letters.Face("DM Sans Medium", 15 * k);
        main.Click += (s, e) => { if (onMain != null) onMain(); }; other.Click += (s, e) => { if (onOther != null) onOther(); };
        Controls.AddRange(new Control[] { fist, main, other });
        Dress();
    }

    int Px(double v) { return (int)Math.Round(v * k); }

    void Dress()
    {
        var look = Look.Now;
        BackColor = look.Ground; head.ForeColor = look.Text; body.ForeColor = look.Muted;
        fist.Look = look; main.Look = other.Look = look;
        if (!IsHandleCreated) return;
        // The title bar goes with the window: dark (20), and on Windows 11 its colour (35).
        int dark = look.Ground.GetBrightness() < 0.5 ? 1 : 0, bar = ColorTranslator.ToWin32(look.Ground);
        try { DwmSetWindowAttribute(Handle, 20, ref dark, 4); DwmSetWindowAttribute(Handle, 35, ref bar, 4); } catch (DllNotFoundException) { }
    }
    protected override void OnHandleCreated(EventArgs e) { base.OnHandleCreated(e); Dress(); }

    public void Tell(Setup.Step s) { fist.Goto(s.From, s.To, s.Done); Say(s.Head, s.Body, null, null, null, null); }

    /// Something to choose. The fist stands as it is, or whole for a welcome.
    public void Ask(string title, string words, string yes, Action onYes, string no = null, Action onNo = null, bool danger = false, double? painted = null)
    {
        fist.Hold(painted); main.Danger = danger;
        Say(title, words, yes, onYes, no, onNo);
        main.Focus();
    }

    void Say(string title, string words, string yes, Action onYes, string no, Action onNo)
    {
        onMain = onYes; onOther = onNo;
        title = Spoken.It(title); words = Spoken.It(words); yes = Spoken.It(yes); no = Spoken.It(no);
        if (head.Text != title) head.Text = title;
        if (body.Text != words) body.Text = words;
        if (main.Text != (yes ?? "")) main.Text = yes ?? "";
        if (other.Text != (no ?? "")) other.Text = no ?? "";
        main.Visible = yes != null; other.Visible = no != null;
        Place();
    }

    void Place()
    {
        int wide = ClientSize.Width, side = Px(36), y = Px(40);
        fist.SetBounds((wide - Px(144)) / 2, y, Px(144), Px(125)); y += Px(125 + 28);
        foreach (var l in new[] { head, body })
        {
            var h = l.Tall(wide - 2 * side);
            l.SetBounds(side, y, wide - 2 * side, h); y += h + Px(l == head ? 8 : 22);
        }
        foreach (var w in new[] { main, other }) if (w.Text != "") { var size = w.Fit(); w.SetBounds((wide - size.Width) / 2, y, size.Width, size.Height); y += size.Height + Px(6); }
        var tall = Math.Max(Px(400), y + Px(20));
        if (ClientSize.Height != tall) ClientSize = new Size(wide, tall);
    }

    /// Does this whenever another Closedhand.exe signals it.
    public void Heed(string what, Action then)
    {
        var made = Handle; // so it can be told things before it is shown
        ThreadPool.RegisterWaitForSingleObject(App.Heard(what), (s, late) => { if (!IsDisposed && made != IntPtr.Zero) BeginInvoke(then); }, null, -1, false);
    }

    public void Front() { if (WindowState == FormWindowState.Minimized) WindowState = FormWindowState.Normal; Show(); Activate(); }

    [DllImport("dwmapi.dll")] static extern int DwmSetWindowAttribute(IntPtr window, int what, ref int value, int size);
}

/// Closedhand's own typeface, DM Sans, as setup and the app have it, carried
/// in the exe: nothing is added to the PC's fonts. Drawn by GDI+, which alone
/// sees it, and measured the same way.
static class Letters
{
    static readonly PrivateFontCollection faces = new PrivateFontCollection();
    static readonly StringFormat centred = new StringFormat(StringFormat.GenericTypographic) { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Near };
    static readonly StringFormat near = new StringFormat(StringFormat.GenericTypographic) { Alignment = StringAlignment.Near, LineAlignment = StringAlignment.Near };
    static Letters()
    {
        centred.FormatFlags &= ~StringFormatFlags.LineLimit; near.FormatFlags &= ~StringFormatFlags.LineLimit;
        foreach (var file in new[] { "DMSans.ttf", "DMSansMedium.ttf", "DMSansSemiBold.ttf" })
        {
            var bytes = Linux.Read(file); var at = Marshal.AllocCoTaskMem(bytes.Length); // kept while the app runs, as GDI+ needs
            Marshal.Copy(bytes, 0, at, bytes.Length); faces.AddMemoryFont(at, bytes.Length);
        }
    }
    /// DM Sans has no Japanese letters: those are in Windows' own, in its two weights.
    public static Font Face(string name, float px)
    {
        if (Spoken.Japanese) return new Font(name == "DM Sans" ? "Yu Gothic UI" : "Yu Gothic UI Semibold", px, FontStyle.Regular, GraphicsUnit.Pixel);
        var face = faces.Families.FirstOrDefault(f => f.Name == name);
        return face != null ? new Font(face, px, FontStyle.Regular, GraphicsUnit.Pixel) : new Font("Segoe UI", px, FontStyle.Regular, GraphicsUnit.Pixel);
    }
    public static Size Measure(string text, Font font, int width)
    {
        using (var g = Graphics.FromHwnd(IntPtr.Zero)) { g.TextRenderingHint = TextRenderingHint.AntiAlias; var s = g.MeasureString(text, font, width, centred); return new Size((int)Math.Ceiling(s.Width), (int)Math.Ceiling(s.Height)); }
    }
    public static void Draw(Graphics g, string text, Font font, Color ink, RectangleF where)
    {
        g.TextRenderingHint = TextRenderingHint.AntiAlias;
        using (var brush = new SolidBrush(ink)) g.DrawString(text, font, brush, where, centred);
    }
    /// From the left: lines in a space, or one line in the middle of a height.
    public static void Left(Graphics g, string text, Font font, Color ink, RectangleF where)
    {
        g.TextRenderingHint = TextRenderingHint.AntiAlias;
        using (var brush = new SolidBrush(ink)) g.DrawString(text, font, brush, where, near);
    }
    public static void Left(Graphics g, string text, Font font, Color ink, float x, float height)
    {
        var size = Measure(text, font, 0); Left(g, text, font, ink, new RectangleF(x, (height - size.Height) / 2, size.Width + 8, size.Height + 4));
    }
}

/// Centred words, measured as they are drawn: a plain Label breaks lines a
/// little differently from what it is measured at, and lost a full stop.
class Lines : Label
{
    public int Tall(int width) { return Text == "" ? 0 : Letters.Measure(Text, Font, width).Height + 2; }
    protected override void OnPaint(PaintEventArgs e) { Letters.Draw(e.Graphics, Text, Font, ForeColor, ClientRectangle); }
}

/// The fist, painted. fist-painted.png holds, for each pixel, when the brush
/// reaches it and how much ink it takes (scripts/brand.py build-windows).
class Fist : Control
{
    static readonly byte[] art; static readonly int w, h;
    static Fist()
    {
        using (var png = new Bitmap(new MemoryStream(Linux.Read("fist-painted.png"))))
        {
            w = png.Width; h = png.Height; art = new byte[w * h * 4];
            var d = png.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            Marshal.Copy(d.Scan0, art, 0, art.Length); png.UnlockBits(d);
        }
    }

    public Look Look = Look.Now;
    readonly System.Windows.Forms.Timer beat = new System.Windows.Forms.Timer { Interval = 60 };
    readonly Stopwatch since = Stopwatch.StartNew();
    double from, to, shown; double? done; bool held;

    public Fist()
    {
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        TabStop = false; AccessibleRole = AccessibleRole.ProgressBar; AccessibleName = "Progress";
        beat.Tick += (s, e) => { if (Visible) { shown += (Target() - shown) * 0.12; Invalidate(); } }; beat.Start();
    }

    public void Goto(double from, double to, double? done)
    {
        if (this.from != from || this.to != to || held) since.Restart();
        this.from = from; this.to = to; this.done = done; held = false;
    }
    public void Hold(double? at) { held = true; if (at.HasValue) shown = at.Value; Invalidate(); }

    /// Where there is no measure, on towards the end of the step, ever slower.
    double Target() { return held ? shown : from + (to - from) * (done ?? 1 - Math.Exp(-since.Elapsed.TotalSeconds / 60)); }

    protected override void Dispose(bool all) { beat.Dispose(); base.Dispose(all); }

    protected override void OnPaint(PaintEventArgs e)
    {
        AccessibleDescription = (int)(shown * 100) + "%";
        using (var picture = Draw(shown, held ? -1 : 0.5 + 0.5 * Math.Sin(since.Elapsed.TotalSeconds * 3.2), Look.Text, Look.Accent, 0.13))
        {
            e.Graphics.InterpolationMode = InterpolationMode.HighQualityBicubic; e.Graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
            e.Graphics.DrawImage(picture, ClientRectangle);
        }
    }

    /// The fist painted as far as at. Where the brush is, the ink is still wet
    /// (the accent): it dries to ink behind and thins out ahead, reaching
    /// further and back again with wet (0 to 1), so it never looks stopped and
    /// no edge shows. No wet ink below 0.
    static Bitmap Draw(double at, double wet, Color ink, Color tip, double faint)
    {
        var px = new byte[art.Length]; double reach = at * 255 * 1.01;
        for (var i = 0; i < px.Length; i += 4)
        {
            var alpha = art[i + 3]; if (alpha == 0) continue;
            var ahead = art[i] - reach; double much = ahead <= 0 ? 1 : faint, mix = 0;
            if (at < 0.999 && wet >= 0)
            {
                var thick = 1 - Ease((ahead + 10) / (20 + 20 * wet));
                much = faint + (1 - faint) * thick;
                mix = ahead <= 0 ? Ease(1 + ahead / 32) : thick / much;
            }
            px[i] = (byte)(ink.B + (tip.B - ink.B) * mix); px[i + 1] = (byte)(ink.G + (tip.G - ink.G) * mix); px[i + 2] = (byte)(ink.R + (tip.R - ink.R) * mix); px[i + 3] = (byte)(alpha * much);
        }
        var b = new Bitmap(w, h, PixelFormat.Format32bppArgb);
        var d = b.LockBits(new Rectangle(0, 0, w, h), ImageLockMode.WriteOnly, PixelFormat.Format32bppArgb);
        Marshal.Copy(px, 0, d.Scan0, px.Length); b.UnlockBits(d);
        return b;
    }

    /// The whole fist, for the menu.
    public static Bitmap Whole(Color ink) { return Draw(1, -1, ink, ink, 1); }

    static double Ease(double t) { t = Math.Max(0, Math.Min(1, t)); return t * t * (3 - 2 * t); }

    /// The fist by the clock: in the taskbar's own dark or light, and faint
    /// while Closedhand is not running.
    public static Icon ForTaskbar(bool running)
    {
        var size = SystemInformation.SmallIconSize; var ink = Look.IsLight("SystemUsesLightTheme") ? Color.Black : Color.White;
        using (var whole = Draw(1, -1, ink, ink, 1)) using (var small = new Bitmap(size.Width, size.Height, PixelFormat.Format32bppArgb))
        {
            using (var g = Graphics.FromImage(small)) using (var how = new ImageAttributes())
            {
                how.SetColorMatrix(new ColorMatrix { Matrix33 = running ? 1f : 0.45f });
                g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                var tall = (int)Math.Round((double)size.Width * h / w);
                g.DrawImage(whole, new Rectangle(0, (size.Height - tall) / 2, size.Width, tall), 0, 0, w, h, GraphicsUnit.Pixel, how);
            }
            var handle = small.GetHicon();
            try { using (var icon = Icon.FromHandle(handle)) return (Icon)icon.Clone(); } finally { DestroyIcon(handle); }
        }
    }
    [DllImport("user32.dll")] static extern bool DestroyIcon(IntPtr icon);
}

/// The main action, words over a stroke of the brush, as everywhere in
/// Closedhand; or a lesser one, words alone.
class Words : Button
{
    static readonly Bitmap brush = new Bitmap(new MemoryStream(Linux.Read("brush.png")));
    readonly bool isMain; bool over;
    public Look Look = Look.Now; public bool Danger;

    public Words(bool main)
    {
        isMain = main;
        SetStyle(ControlStyles.UserPaint | ControlStyles.AllPaintingInWmPaint | ControlStyles.OptimizedDoubleBuffer, true);
        Cursor = Cursors.Hand;
        MouseEnter += (s, e) => { over = true; Invalidate(); }; MouseLeave += (s, e) => { over = false; Invalidate(); };
    }

    public Size Fit() { var t = Letters.Measure(Text, Font, 0); return new Size(t.Width + t.Height, (int)(t.Height * 1.9)); }

    protected override void OnPaint(PaintEventArgs e)
    {
        var g = e.Graphics; g.Clear(Look.Ground);
        var ink = Danger ? Look.Danger : isMain || over ? Look.Text : Look.Muted;
        var t = Letters.Measure(Text, Font, 0);
        Letters.Draw(g, Text, Font, ink, new RectangleF(0, (Height - t.Height) / 2f, Width, t.Height + 2));
        if (isMain && !Danger)
            using (var how = new ImageAttributes())
            {
                var c = over ? ControlPaint.Light(Look.Accent, 0.25f) : Look.Accent;
                how.SetColorMatrix(new ColorMatrix(new[] { new float[] { 0, 0, 0, 0, 0 }, new float[] { 0, 0, 0, 0, 0 }, new float[] { 0, 0, 0, 0, 0 }, new float[] { 0, 0, 0, 1, 0 }, new float[] { c.R / 255f, c.G / 255f, c.B / 255f, 0, 1 } }));
                var tall = t.Height * 0.36f; g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                g.DrawImage(brush, new Rectangle((Width - t.Width) / 2, (int)(Height / 2f + t.Height * 0.42f), t.Width, (int)tall), 0, 0, brush.Width, brush.Height, GraphicsUnit.Pixel, how);
            }
        if (Focused && ShowFocusCues) using (var pen = new Pen(Look.Accent, 2)) g.DrawRectangle(pen, 1, 1, Width - 3, Height - 3);
    }
}
