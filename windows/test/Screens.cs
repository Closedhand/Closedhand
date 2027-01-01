using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

/// Draws every screen of the app to pictures: Screens.exe <folder> [ja].
static class Screens
{
    static Menu.Now menus1() { return new Menu.Now { Word = "Running", Good = true, Update = "Downloading updates…" }; }
    static void Turn(params string[] on) { foreach (var s in Switches.All) Pc.Set("Allow." + s, Array.IndexOf(on, s) >= 0 ? 1 : 0); }

    [STAThread]
    static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Spoken.Japanese = args.Length > 1 && args[1] == "ja";
        Action none = () => { };
        if (!Spoken.Japanese) foreach (var face in new[] { "DM Sans", "DM Sans Medium", "DM Sans SemiBold" }) if (Letters.Face(face, 14).Name != face) throw new Exception(face + " is not in the exe");
        const string meanwhile = "You can keep using this PC. Closedhand opens in your browser when it is ready.";
        var all = new Dictionary<string, Action<StatusWindow>> {
            { "1-welcome", w => w.Ask("Set up Closedhand on this PC", "Runs locally on your PC, so your data stays yours.\n\nDownload is 1.2 GB and takes 5–10 minutes.", "Install", none, painted: 1) },
            { "2-preparing", w => { w.Ask("", "", null, null, painted: 0.2); w.Tell(new Setup.Step { Head = "Preparing your computer", Body = meanwhile, From = 0.2, To = 0.24 }); } },
            { "2-permission", w => w.Tell(new Setup.Step { Head = "Windows is asking for permission", Body = "Choose Yes. Closedhand runs in a small Linux, and Windows needs your permission to add it.", From = 0.02, To = 0.05 }) },
            { "3-downloading", w => { w.Ask("", "", null, null, painted: 0.6); w.Tell(new Setup.Step { Head = "Downloading Closedhand", Body = "742 MB of 1.2 GB\n\n" + meanwhile, From = 0.24, To = 0.86, Done = 0.58 }); } },
            { "4-restart", w => w.Ask("Restart to carry on", "Windows finishes adding Linux as it restarts. Closedhand carries on by itself once you sign in again.", "Restart now", none, "Later", none, painted: 0.16) },
            { "5-problem", w => w.Ask("The download stopped", "Check this PC's connection, then try again. Closedhand carries on from where it stopped.", "Try again", none, "Show log", none, painted: 0.5) },
            { "6-starting", w => w.Tell(new Setup.Step { Head = "Starting Closedhand", Body = "Closedhand opens in your browser in a moment.", From = 0, To = 1 }) },
            { "7-remove", w => w.Ask("Remove Closedhand from this PC?", "This deletes everything Closedhand keeps here: your conversations, files and settings. It can't be undone.\n\nYour Closedhand account stays. You can delete that at closedhand.com/account.", "Remove", none, "Cancel", none, true, 1) },
        };
        foreach (var one in all)
            using (var w = new StatusWindow())
            {
                w.TopMost = true; one.Value(w); w.Show();
                for (var i = 0; i < 50; i++) { Application.DoEvents(); Thread.Sleep(30); }
                using (var shot = new Bitmap(w.Width, w.Height))
                {
                    using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(w.Location, Point.Empty, w.Size);
                    shot.Save(Path.Combine(args[0], one.Key + ".png"));
                }
            }
        // The menu, as it is opened by the clock.
        var menus = new Dictionary<string, Action<Menu>> {
            { "m1-running", m => { m.Read = () => new Menu.Now { Word = "Running", Good = true, Update = "Check for updates", CanUpdate = true }; } },
            { "m2-using", m => { Turn(Switches.Screen, Switches.Browser, Switches.Files, Switches.Terminal); m.Read = () => new Menu.Now { Word = "Running", Good = true, Using = "Files", Update = "Up to date", CanUpdate = true }; } },
            { "m3-setting-up", m => { m.Read = () => new Menu.Now { Word = "Setting up", Open = "See progress", Update = "Check for updates" }; } },
            { "m4-stopped", m => { m.Read = () => new Menu.Now { Word = "Stopped", Bad = true, Line = "Closedhand could not start.", Open = "See what happened", Update = "Couldn't update. Try again", CanUpdate = true }; } },
            { "m5-turned-on", m => { m.Read = menus1; } },
        };
        foreach (var one in menus)
            using (var m = new Menu { Stay = true })
            {
                Turn(); one.Value(m); m.Login = () => true; m.Show(new Point(700, 640));
                if (one.Key.StartsWith("m5")) foreach (Control c in m.Controls) if (c.Text == Spoken.It("Terminal")) ((CheckBox)c).Checked = true;
                for (var i = 0; i < 40; i++) { Application.DoEvents(); Thread.Sleep(30); }
                using (var shot = new Bitmap(m.Width, m.Height)) { using (var g = Graphics.FromImage(shot)) g.CopyFromScreen(m.Location, Point.Empty, m.Size); shot.Save(Path.Combine(args[0], one.Key + ".png")); }
            }
        Turn();
        foreach (var on in new[] { true, false }) using (var i = Fist.ForTaskbar(on)) using (var b = i.ToBitmap()) b.Save(Path.Combine(args[0], "tray-" + (on ? "on" : "off") + ".png"));
    }
}
