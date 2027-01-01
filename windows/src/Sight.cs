using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using Microsoft.Win32;

/// The screen, the clipboard and how the PC is.
static class Sight
{
    public static object Info()
    {
        var power = SystemInformation.PowerStatus; var drive = new DriveInfo(Pc.Drive);
        var windows = Registry.LocalMachine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion");
        var said = new Dictionary<string, object> {
            { "hostname", Environment.MachineName }, { "username", Environment.UserName },
            { "os_version", (Pc.Build >= 22000 ? "Windows 11" : "Windows 10") + " " + (windows == null ? "" : windows.GetValue("DisplayVersion") as string) + " (build " + Pc.Build + ")" },
            { "uptime_hours", Math.Round(Pc.Up / 3600000.0, 1) }, { "disk_free_gb", Math.Round(drive.AvailableFreeSpace / 1e9, 1) }, { "disk_total_gb", Math.Round(drive.TotalSize / 1e9, 1) } };
        if (windows != null) windows.Dispose();
        if ((power.BatteryChargeStatus & BatteryChargeStatus.NoSystemBattery) == 0 && power.BatteryLifePercent <= 1) { said["battery_percent"] = (int)Math.Round(power.BatteryLifePercent * 100); said["battery_charging"] = power.PowerLineStatus == PowerLineStatus.Online; }
        return said;
    }

    /// The main screen, no larger than an LLM looks at.
    public static object Shot()
    {
        var screen = Screen.PrimaryScreen.Bounds;
        using (var whole = new Bitmap(screen.Width, screen.Height, PixelFormat.Format24bppRgb))
        {
            try { using (var g = Graphics.FromImage(whole)) g.CopyFromScreen(screen.Location, Point.Empty, screen.Size); }
            catch (Win32Exception) { throw new Said("The PC is locked, so there is no screen to see."); }
            var by = Math.Min(1.0, 1920.0 / Math.Max(screen.Width, screen.Height));
            int wide = (int)Math.Round(screen.Width * by), tall = (int)Math.Round(screen.Height * by);
            using (var small = new Bitmap(wide, tall, PixelFormat.Format24bppRgb))
            {
                using (var g = Graphics.FromImage(small)) { g.InterpolationMode = InterpolationMode.HighQualityBicubic; g.PixelOffsetMode = PixelOffsetMode.HighQuality; g.DrawImage(whole, new Rectangle(0, 0, wide, tall)); }
                var bytes = Jpeg(small, 70); if (bytes.Length > 2 * 1024 * 1024) bytes = Jpeg(small, 40);
                return new { base64 = Convert.ToBase64String(bytes), size = bytes.Length, format = "jpeg", screen_width = screen.Width, screen_height = screen.Height, image_width = wide, image_height = tall,
                    note = by == 1 ? "Mouse coordinates are this picture's own." : "Mouse coordinates are the screen's: multiply a place in this picture by " + (1 / by).ToString("0.###", System.Globalization.CultureInfo.InvariantCulture) + "." };
            }
        }
    }
    static byte[] Jpeg(Bitmap b, long quality)
    {
        using (var how = new EncoderParameters(1)) using (var to = new MemoryStream())
        {
            how.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
            b.Save(to, ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg"), how); return to.ToArray();
        }
    }

    /// The clipboard and the Start menu's list answer only on a thread of this kind.
    public static T Apart<T>(Func<T> what)
    {
        var said = default(T); Exception wrong = null;
        var t = new Thread(() => { try { said = what(); } catch (Exception e) { wrong = e; } }) { IsBackground = true };
        t.SetApartmentState(ApartmentState.STA); t.Start();
        if (!t.Join(15000)) throw new Said("Windows did not answer.");
        if (wrong != null) throw wrong is Said ? wrong : new Said(wrong.Message);
        return said;
    }

    /// Read, or written where there is something to write.
    public static object Clipboard(string text)
    {
        if (text == null) return new { content = Apart(() => System.Windows.Forms.Clipboard.GetText()) };
        Apart(() => { if (text == "") System.Windows.Forms.Clipboard.Clear(); else System.Windows.Forms.Clipboard.SetDataObject(text, true, 10, 100); return true; });
        return new { status = "written" };
    }
}
