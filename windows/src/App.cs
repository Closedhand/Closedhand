using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

/// Closedhand for Windows: one small program that sets Closedhand up, keeps
/// it running by the clock, updates it and takes it away again.
static class App
{
    const string Key = @"Local\Closedhand.";

    [STAThread]
    static int Main(string[] args)
    {
        if (args.Length == 2 && args[0] == "--add-linux") return Setup.AddLinuxElevated(args[1]);
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        AppDomain.CurrentDomain.UnhandledException += (s, e) => Pc.Log("stopped by: " + e.ExceptionObject);
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        using (var only = new Mutex(false, Key + "only"))
        {
            // Held, not just there: the one handing over is still closing.
            bool first; try { first = only.WaitOne(0); } catch (AbandonedMutexException) { first = true; }
            if (args.Contains("--uninstall")) return Uninstall(only, first);
            if (!Pc.IsInstalled) return Arrive(only, first, args.Contains("--updated"));
            if (!first) { Signal("open"); return 0; }
            using (var tray = new Tray(args.Contains("--login") || args.Contains("--updated"), args.Contains("--updated"))) Application.Run(tray);
            only.ReleaseMutex();
        }
        return 0;
    }

    public static EventWaitHandle Heard(string what) { return new EventWaitHandle(false, EventResetMode.AutoReset, Key + what); }
    public static void Signal(string what) { using (var e = Heard(what)) e.Set(); }

    /// Opened from where it was downloaded: puts itself in place and goes on
    /// from there. Only the first time does it ask.
    static int Arrive(Mutex only, bool first, bool updated)
    {
        if (File.Exists(Pc.App))
        {
            if (!first && Pc.Hash(File.ReadAllBytes(Pc.App)) == Pc.Hash(File.ReadAllBytes(Pc.Me))) { Signal("open"); return 0; }
            try { HandOver(only, first, updated ? "--updated" : ""); } catch (Problem p) { if (!updated) MessageBox.Show(Spoken.It(p.Message), "Closedhand"); return 1; }
            return 0;
        }
        if (!first) { Signal("open"); return 0; } // the download, opened twice
        var window = new StatusWindow();
        window.Heed("open", window.Front);
        Action install = null;
        install = () => {
            try { HandOver(only, first, ""); window.Close(); }
            catch (Exception e) { Pc.Log("install: " + e); window.Ask("Closedhand could not be added", e.Message, "Try again", install); }
        };
        window.Ask("Set up Closedhand on this PC", "Runs locally on your PC, so your data stays yours.\n\nDownload is 1.2 GB and takes 5–10 minutes.", "Install", install, painted: 1);
        Application.Run(window);
        return 0;
    }

    static void HandOver(Mutex only, bool first, string how)
    {
        TakeOver(only, first);
        Pc.Install();
        only.ReleaseMutex();
        using (var shown = Heard("shown")) { Process.Start(new ProcessStartInfo(Pc.App, how) { UseShellExecute = false }).Dispose(); shown.WaitOne(10000); }
    }

    /// The one that runs closes and leaves Linux as it is.
    static void TakeOver(Mutex only, bool first)
    {
        if (first) return;
        Signal("leave");
        try { if (!only.WaitOne(30000)) throw new Problem("Closedhand is busy", "Quit Closedhand from its icon by the clock, then try again."); }
        catch (AbandonedMutexException) { }
    }

    static int Uninstall(Mutex only, bool first)
    {
        var window = new StatusWindow(); bool gone = false; var id = Pc.SetupId;
        Action remove = async () => {
            window.Tell(new Setup.Step { Head = "Removing Closedhand", Body = "This takes a moment.", From = 1, To = 0 });
            try { TakeOver(only, first); await Task.Run(() => { Pc.Remove(); Pc.SayRemoved(id); }); gone = true; window.Ask("Closedhand is removed", "Everything Closedhand kept on this PC is gone.", "Close", window.Close, painted: 0); }
            catch (Exception e) { Pc.Log("remove: " + e); window.Ask("Closedhand could not be removed", e.Message, "Close", window.Close); }
        };
        window.Ask("Remove Closedhand from this PC?", "This deletes everything Closedhand keeps here: your conversations, files and settings. It can't be undone.\n\nYour Closedhand account stays. You can delete that at closedhand.com/account.", "Remove", remove, "Cancel", window.Close, true, 1);
        Application.Run(window);
        if (gone) Pc.RemoveApp();
        return 0;
    }
}
