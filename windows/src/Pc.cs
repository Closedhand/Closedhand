using System;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using Microsoft.Win32;

/// What Closedhand keeps and changes on the PC itself: its folder, its place
/// in the Start menu and in Windows' list of apps, and opening at login.
static class Pc
{
    static readonly string Local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    /// The app, and everything Closedhand keeps.
    public static readonly string AppFolder = Path.Combine(Local, "Programs", "Closedhand");
    public static readonly string App = Path.Combine(AppFolder, "Closedhand.exe");
    public static readonly string Folder = Path.Combine(Local, "Closedhand");
    public static readonly string LogFile = Path.Combine(Folder, "closedhand.log");
    static readonly string Shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Closedhand.lnk");
    const string Own = @"Software\Closedhand", RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run", Listed = @"Software\Microsoft\Windows\CurrentVersion\Uninstall\Closedhand";
    /// Where Task Manager and Settings write that someone turned a startup app off.
    const string Approved = @"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";

    public static string Me { get { return System.Windows.Forms.Application.ExecutablePath; } }
    public static bool IsInstalled { get { return string.Equals(Path.GetFullPath(Me), App, StringComparison.OrdinalIgnoreCase); } }
    public static string Version { get { return System.Windows.Forms.Application.ProductVersion; } }

    // --- What the app remembers ----------------------------------------------
    public static T Get<T>(string name, T otherwise)
    {
        using (var k = Registry.CurrentUser.OpenSubKey(Own)) { var v = k == null ? null : k.GetValue(name); return v is T ? (T)v : otherwise; }
    }
    public static void Set(string name, object value) { using (var k = Registry.CurrentUser.CreateSubKey(Own)) k.SetValue(name, value); }
    public static bool IsSetUp { get { return Get("SetUp", 0) == 1; } }
    public static int Port { get { return Get("Port", 3000); } }
    public static string Url { get { return "http://localhost:" + Port; } }

    static readonly object logging = new object();
    public static void Log(string text)
    {
        try
        {
            lock (logging)
            {
                Directory.CreateDirectory(Folder);
                if (File.Exists(LogFile) && new FileInfo(LogFile).Length > 1 << 20) File.Delete(LogFile);
                File.AppendAllText(LogFile, DateTime.UtcNow.ToString("yyyy-MM-dd HH:mm:ss ") + text.Trim() + "\r\n");
            }
        }
        catch { }
    }

    // --- Putting the app in place and taking it away ---------------------------
    public static void Install()
    {
        Directory.CreateDirectory(AppFolder);
        // Written, not copied: a copy would keep the browser's mark on the
        // download, and Windows would ask about it at every opening.
        var bytes = File.ReadAllBytes(Me);
        for (var tries = 0; ; tries++)
        {
            try { File.WriteAllBytes(App, bytes); break; }
            catch (IOException) { if (tries == 20) throw new Problem("Closedhand could not be added", "The Closedhand already on this PC is still closing. Try again in a moment."); System.Threading.Thread.Sleep(500); }
        }
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(Shortcut);
        link.TargetPath = App; link.WorkingDirectory = AppFolder; link.Description = "Closedhand"; link.Save();
        using (var k = Registry.CurrentUser.CreateSubKey(Listed))
        {
            k.SetValue("DisplayName", "Closedhand"); k.SetValue("Publisher", "Closedhand"); k.SetValue("DisplayVersion", Version);
            k.SetValue("DisplayIcon", App); k.SetValue("InstallLocation", AppFolder); k.SetValue("URLInfoAbout", "https://closedhand.com");
            k.SetValue("UninstallString", "\"" + App + "\" --uninstall");
            k.SetValue("NoModify", 1); k.SetValue("NoRepair", 1);
        }
        if (Get("LoginChosen", 0) == 0) { OpensAtLogin = true; }
    }

    public static void Remove()
    {
        Linux.Remove();
        OpensAtLogin = false;
        try { File.Delete(Shortcut); } catch { }
        Registry.CurrentUser.DeleteSubKeyTree(Listed, false);
        Registry.CurrentUser.DeleteSubKeyTree(Own, false);
        try { Directory.Delete(Folder, true); } catch { }
    }

    /// The id this PC's setup told closedhand.com how far it had got by
    /// (webapp/setup-report.js), given by Closedhand over Link. One never
    /// given stands for a Closedhand removed before it was set up.
    public static string SetupId
    {
        get { var id = Get("SetupId", ""); return id.Length == 24 ? id : Guid.NewGuid().ToString("N").Substring(0, 24); }
        set { if (value != null && value.Length == 24 && value != Get("SetupId", "")) Set("SetupId", value); }
    }

    /// Tells closedhand.com that Closedhand was removed from this PC: the id
    /// above and nothing else. Never in the way: a few seconds, once.
    public static bool SayRemoved(string id)
    {
        var said = System.Threading.Tasks.Task.Run(() => {
            try
            {
                var ask = (HttpWebRequest)WebRequest.Create((Environment.GetEnvironmentVariable("CLOSEDHAND_COM_URL") ?? "https://closedhand.com") + "/api/setup-progress");
                ask.Method = "POST"; ask.ContentType = "application/json"; ask.UserAgent = "Closedhand"; ask.Timeout = 4000;
                var body = System.Text.Encoding.UTF8.GetBytes("{\"install\":\"" + id + "\",\"event\":\"removed\"}");
                using (var to = ask.GetRequestStream()) to.Write(body, 0, body.Length);
                using (ask.GetResponse()) return true;
            }
            catch { return false; } // offline: removed all the same
        });
        return said.Wait(5000) && said.Result;
    }

    /// Said as the app closes: it cannot delete itself while it runs, so its
    /// folder goes a moment after.
    public static void RemoveApp()
    {
        if (IsInstalled) Process.Start(new ProcessStartInfo("cmd.exe", "/c for /l %i in (1,1,30) do (ping -n 2 127.0.0.1 & rmdir /s /q \"" + AppFolder + "\" & if not exist \"" + AppFolder + "\" exit)") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() }).Dispose();
    }

    public static bool OpensAtLogin
    {
        get
        {
            using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) if (k == null || k.GetValue("Closedhand") == null) return false;
            using (var k = Registry.CurrentUser.OpenSubKey(Approved)) { var off = k == null ? null : k.GetValue("Closedhand") as byte[]; return off == null || off.Length == 0 || (off[0] & 1) == 0; }
        }
        set
        {
            using (var k = Registry.CurrentUser.CreateSubKey(RunKey)) { if (value) k.SetValue("Closedhand", "\"" + App + "\" --login"); else k.DeleteValue("Closedhand", false); }
            using (var k = Registry.CurrentUser.OpenSubKey(Approved, true)) if (k != null) k.DeleteValue("Closedhand", false);
        }
    }

    // --- The PC ------------------------------------------------------------------
    /// The PC's own processor, which a program made for another is not told.
    public static bool IsArm { get { return "ARM64".Equals(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Session Manager\Environment", "PROCESSOR_ARCHITECTURE", "") as string, StringComparison.OrdinalIgnoreCase); } }
    public static int Build { get { int b; return int.TryParse(Registry.GetValue(@"HKEY_LOCAL_MACHINE\SOFTWARE\Microsoft\Windows NT\CurrentVersion", "CurrentBuildNumber", "0") as string, out b) ? b : 0; } }
    public static bool HasService(string name) { using (var k = Registry.LocalMachine.OpenSubKey(@"SYSTEM\CurrentControlSet\Services\" + name)) return k != null; }
    public static double FreeGb { get { return new DriveInfo(Path.GetPathRoot(Local)).AvailableFreeSpace / 1e9; } }
    public static string Drive { get { return Path.GetPathRoot(Local).TrimEnd('\\'); } }
    public static long Up { get { return GetTickCount64(); } }

    /// The dashboard's port: 3000, or the first free one after it.
    public static int FreePort()
    {
        var taken = IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners().Select(e => e.Port).ToArray();
        return Enumerable.Range(3000, 100).First(p => !taken.Contains(p));
    }

    /// Whether the site answered that there is no such file. Anything else (a
    /// connection dropped, as GitHub now and then does) is worth another try.
    public static bool IsMissing(WebException e) { var answer = e.Response as HttpWebResponse; return answer != null && answer.StatusCode == HttpStatusCode.NotFound; }

    public static void Download(string url, string to, string sha256 = null)
    {
        for (var tries = 1; ; tries++)
        {
            try { using (var web = new WebClient()) web.DownloadFile(url, to); break; }
            catch (WebException e) { if (tries == 4 || IsMissing(e)) throw; System.Threading.Thread.Sleep(3000); }
        }
        if (sha256 != null && Hash(File.ReadAllBytes(to)) != sha256) { File.Delete(to); throw new Problem("The download was damaged", "Try again."); }
    }
    public static string Hash(byte[] bytes) { using (var h = SHA256.Create()) return BitConverter.ToString(h.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant(); }

    public static bool Answers()
    {
        try
        {
            var ask = (HttpWebRequest)WebRequest.Create("http://127.0.0.1:" + Port + "/health");
            ask.Timeout = 4000; ask.Proxy = null;
            using (ask.GetResponse()) return true;
        }
        catch { return false; }
    }

    public static void Open(string what) { try { Process.Start(new ProcessStartInfo(what) { UseShellExecute = true }).Dispose(); } catch (Exception e) { Log("open: " + e.Message); } }
    public static void Restart() { Process.Start(new ProcessStartInfo("shutdown.exe", "/r /t 0") { UseShellExecute = false, CreateNoWindow = true }).Dispose(); }

    /// While true, the PC does not go to sleep by itself. Its screen still can.
    public static void KeepAwake(bool on) { SetThreadExecutionState(on ? 0x80000001 : 0x80000000); }

    [DllImport("kernel32.dll")] static extern uint SetThreadExecutionState(uint flags);
    [DllImport("kernel32.dll")] static extern long GetTickCount64();
}
