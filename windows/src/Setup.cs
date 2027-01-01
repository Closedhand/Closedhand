using System;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Linq;
using System.Management;
using System.Text;
using System.Threading;
using Microsoft.Win32;

/// Everything between Install and Closedhand answering. Each step looks at
/// what is already there, so one that was interrupted (a restart, a lost
/// connection, a closed lid) carries on from where it stopped.
class Setup
{
    /// How far along the whole is (0 to 1), and what is said about it.
    public class Step { public string Head, Body; public double From, To; public double? Done; }
    readonly Action<Step> tell;
    public Setup(Action<Step> tell) { this.tell = tell; }

    const string Alpine = "https://dl-cdn.alpinelinux.org/alpine/v3.25/releases/{0}/alpine-minirootfs-3.25.1-{0}.tar.gz";
    const string AlpineX64 = "b1382140c8e6c1b83d2aa7a1e2f1ea96d049110e9e75f79ea64af63ec0fa5a53", AlpineArm = "ec3045bc27d4fdb0a6f4405f7f8a71058477832225c03f853f062e949d442964";
    /// What Closedhand downloads before it opens, in MB (closedhand.sh first).
    static int Megabytes { get { return Pc.IsArm ? 960 : 1200; } }
    const string Meanwhile = "You can keep using this PC. Closedhand opens in your browser when it is ready.";

    public void Run()
    {
        Pc.Log("setting up, app " + Pc.Version + ", Windows build " + Pc.Build);
        tell(new Step { Head = "Preparing your computer", Body = Meanwhile, From = 0, To = 0.06 });
        Check();
        AddLinuxSupport();
        MakeLinux();
        tell(new Step { Head = "Preparing your computer", Body = Meanwhile, From = 0.16, To = 0.24 });
        Linux.StartEngine();
        Fetch();
        Start(0.86, 1);
        Pc.Set("SetUp", 1);
        Pc.Log("set up");
    }

    static void Check()
    {
        if (Pc.Build < 19041) throw new Problem("This Windows is too old for Closedhand", "Closedhand needs Windows 11, or Windows 10 with its updates. Run Windows Update, then try again.");
        if (!Linux.Made() && Pc.FreeGb < 12) throw new Problem("Not enough room", string.Format("Closedhand needs about 12 GB free on {0} and it has {1:0}. Make some room, then try again.", Pc.Drive, Math.Floor(Pc.FreeGb)));
        // Said before anything is downloaded. Windows only knows while nothing
        // is using virtualization; once something is, it is on.
        try
        {
            bool cpu = First("Win32_Processor", "VirtualizationFirmwareEnabled"), used = First("Win32_ComputerSystem", "HypervisorPresent");
            if (!cpu && !used) throw NoVirtualization();
        }
        catch (ManagementException) { }
    }
    static bool First(string what, string property)
    {
        using (var ask = new ManagementObjectSearcher("select " + property + " from " + what))
            foreach (ManagementObject o in ask.Get()) return o[property] is bool && (bool)o[property];
        return true;
    }
    static Problem NoVirtualization()
    {
        return new Problem("Virtualization is turned off", "Closedhand runs in a small Linux on this PC, which needs virtualization. It is turned on in the PC's BIOS settings, which open as the PC starts.") { HelpLink = "https://support.microsoft.com/windows/enable-virtualization-on-windows-c5578302-6e43-4b4b-a449-8ced115f58e1" };
    }

    // --- Windows' own Linux support --------------------------------------------
    void AddLinuxSupport()
    {
        // Windows' welcome to its Linux opens over whatever is on the screen the
        // first time any is made. This one is Closedhand's, not theirs to use.
        using (var k = Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Lxss")) if (k.GetValue("OOBEComplete") == null) k.SetValue("OOBEComplete", 1);
        if (!Linux.Supported())
        {
            tell(new Step { Head = "Windows is asking for permission", Body = "Choose Yes. Closedhand runs in a small Linux, and Windows needs your permission to add it.", From = 0.02, To = 0.05 });
            var pipe = "closedhand-" + Guid.NewGuid().ToString("N");
            using (var heard = new NamedPipeServerStream(pipe, PipeDirection.In, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous))
            {
                Process helper;
                try { helper = Process.Start(new ProcessStartInfo(Pc.Me, "--add-linux " + pipe) { UseShellExecute = true, Verb = "runas" }); }
                catch (System.ComponentModel.Win32Exception) { throw new Problem("Windows was not given permission", "Closedhand runs in a small Linux, and Windows needs your permission to add it. Try again and choose Yes."); }
                using (helper)
                {
                    var joined = heard.BeginWaitForConnection(null, null);
                    while (!joined.AsyncWaitHandle.WaitOne(500) && !helper.HasExited) { }
                    if (joined.IsCompleted)
                    {
                        heard.EndWaitForConnection(joined);
                        tell(new Step { Head = "Adding Linux to Windows", Body = Meanwhile, From = 0.05, To = 0.14 });
                        using (var lines = new StreamReader(heard, Encoding.UTF8)) for (string line; (line = lines.ReadLine()) != null;) Pc.Log("adding Linux: " + line);
                    }
                    helper.WaitForExit();
                    Pc.Log("adding Linux: ended with " + helper.ExitCode);
                }
            }
        }
        // The service that runs it appears once Windows has restarted.
        if (!Pc.HasService("vmcompute")) throw NeedsRestart();
        if (!Linux.Supported()) throw new Problem("Windows could not add Linux", "Closedhand runs in a small Linux, and Windows could not add it. Run Windows Update, then try again.");
    }

    /// Asked for once. If the PC has restarted since and nothing changed,
    /// virtualization is what is missing.
    static Problem NeedsRestart()
    {
        var asked = Pc.Get("RestartAsked", "");
        var started = DateTime.UtcNow.AddMilliseconds(-Pc.Up);
        DateTime then;
        if (DateTime.TryParse(asked, null, System.Globalization.DateTimeStyles.RoundtripKind, out then) && then < started) return NoVirtualization();
        Pc.Set("RestartAsked", DateTime.UtcNow.ToString("o"));
        return new Problem("Restart to carry on", "Windows finishes adding Linux as it restarts. Closedhand carries on by itself once you sign in again.", true);
    }

    /// The part that needs permission: this same app, run as administrator with
    /// no window, saying what happens back to the one with a window.
    public static int AddLinuxElevated(string pipe)
    {
        using (var back = new NamedPipeClientStream(".", pipe, PipeDirection.Out))
        {
            back.Connect(10000);
            using (var say = new StreamWriter(back, new UTF8Encoding(false)) { AutoFlush = true })
            {
                Action<string> line = l => { lock (say) say.WriteLine(l); };
                var wsl = Path.Combine(Environment.SystemDirectory, "wsl.exe");
                var dism = Path.Combine(Environment.SystemDirectory, "dism.exe");
                if (Linux.Run(wsl, "--install --no-distribution", line).Code == 0) return 0;
                // The wsl.exe older Windows came with has no --no-distribution:
                // there the two parts are turned on by name, and it updates itself.
                foreach (var part in new[] { "Microsoft-Windows-Subsystem-Linux", "VirtualMachinePlatform" })
                    Linux.Run(dism, "/online /english /enable-feature /all /norestart /featurename:" + part, l => { if (!l.Contains("%")) line(l); });
                if (Linux.Run(wsl, "--update --web-download", line).Code == 0) return 0;
                return Linux.Run(wsl, "--update", line).Code;
            }
        }
    }

    // --- A small Linux of Closedhand's own ---------------------------------------
    void MakeLinux()
    {
        tell(new Step { Head = "Preparing your computer", Body = Meanwhile, From = 0.14, To = 0.2 });
        if (!Linux.Made())
        {
            Directory.CreateDirectory(Pc.Folder);
            var tar = Path.Combine(Pc.Folder, "linux.tar.gz");
            try { Pc.Download(string.Format(Alpine, Pc.IsArm ? "aarch64" : "x86_64"), tar, Pc.IsArm ? AlpineArm : AlpineX64); }
            catch (System.Net.WebException e) { throw NoConnection(e.Message); }
            var made = Linux.Wsl("--import " + Linux.Name + " \"" + Path.Combine(Pc.Folder, "linux") + "\" \"" + tar + "\" --version 2", 600);
            File.Delete(tar);
            if (made.Code != 0)
            {
                Pc.Log("import: " + made.Text);
                // Windows' own words for no virtual machines yet.
                if (made.Text.Contains("0x80370102") || made.Text.Contains("HYPERV_NOT_INSTALLED")) throw NeedsRestart();
                throw new Problem("Closedhand's Linux could not be made", made.Last);
            }
        }
        Linux.PutFiles();
        if (Pc.Get("Port", 0) == 0) Pc.Set("Port", Pc.FreePort());
        var r = Linux.Job("setup.sh " + Pc.Port, null, 900);
        if (r.Code != 0) { Pc.Log("setup.sh: " + r.Text); throw NoConnection(r.Last); }
        // So its settings apply: it sees nothing of the PC from here on.
        if (!Linux.EngineRuns()) Linux.Wsl("--terminate " + Linux.Name, 60);
    }
    static Problem NoConnection(string why) { return new Problem("The download stopped", "Check this PC's connection, then try again. Closedhand carries on from where it stopped." + (why == "" ? "" : "\n\n" + why)); }

    // --- Closedhand --------------------------------------------------------------
    void Fetch()
    {
        var step = new Step { Head = "Downloading Closedhand", Body = Meanwhile, From = 0.24, To = 0.86, Done = 0 };
        tell(step);
        int got = 0, quiet = 0;
        var r = Linux.Job("closedhand.sh first", line => {
            var at = line.Split(' ');
            int mb;
            if (at.Length < 3 || at[0] != "at" || !int.TryParse(at[1], out mb)) return;
            // A connection doing nothing while the disk works is unpacking.
            quiet = mb > got ? 0 : quiet + 1; got = mb;
            step.Head = quiet > 3 && mb > Megabytes / 2 ? "Unpacking Closedhand" : "Downloading Closedhand";
            step.Body = (mb < 1 ? "" : mb < Megabytes ? string.Format("{0} MB of {1:0.0} GB\n\n", mb, Megabytes / 1000.0) : string.Format("{0:0.0} GB downloaded\n\n", mb / 1000.0)) + Meanwhile;
            step.Done = Math.Min(0.94, 0.94 * mb / Megabytes);
            tell(step);
        });
        if (r.Code != 0) { Pc.Log("download: " + r.Text); throw NoConnection(r.Last); }
    }

    /// Starts what is there and waits until it answers. Also how every opening
    /// after the first begins.
    public void Start(double from = 0, double to = 1)
    {
        tell(new Step { Head = "Starting Closedhand", Body = "Closedhand opens in your browser in a moment.", From = from, To = to });
        var r = Linux.Job("closedhand.sh up", null, 600);
        if (r.Code != 0) { Pc.Log("up: " + r.Text); throw new Problem("Closedhand could not start", r.Last); }
        var until = Pc.Up + 8 * 60000;
        while (!Pc.Answers())
        {
            if (Pc.Up > until) { Pc.Log(Linux.Job("closedhand.sh logs", null, 60).Text); throw new Problem("Closedhand is not answering", "The dashboard did not open. Another program may be using port " + Pc.Port + ". Restart the PC, then try again."); }
            Thread.Sleep(1000);
        }
    }
}
