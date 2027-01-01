using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;

/// Commands in PowerShell, from the person's own folder and as themselves,
/// with no window; and programs kept running to talk with.
static class Shell
{
    const int Most = 50 * 1024;
    static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    static readonly string PowerShell = Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe");

    /// What wipes a disk or the PC's own copies, never run whatever was asked.
    static readonly Regex Never = new Regex(@"\bformat(\.com)?\s+[a-z]:|\bformat-volume\b|\bclear-disk\b|\binitialize-disk\b|\bremove-partition\b|\bdiskpart\b|\bvssadmin\b.*\bdelete\b|\bcipher\b.*/w|\b(rd|rmdir|del|erase|ri|rm|remove-item)\b[^|;]*\s[""']?[a-z]:[\\/]?\*?[""']?\s*($|[-/;|])|\b(rd|rmdir|del|erase|ri|rm|remove-item)\b[^|;]*[a-z]:[\\/]windows\b", RegexOptions.IgnoreCase);

    static Process Open(string file, string args)
    {
        var p = new Process { StartInfo = new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Home, RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true, StandardOutputEncoding = new UTF8Encoding(false), StandardErrorEncoding = new UTF8Encoding(false) } };
        p.Start(); return p;
    }
    static void Kill(Process p) { try { if (!p.HasExited) using (var k = Process.Start(new ProcessStartInfo("taskkill.exe", "/pid " + p.Id + " /t /f") { UseShellExecute = false, CreateNoWindow = true })) k.WaitForExit(5000); } catch (Exception) { } }
    static string Cut(string text) { return text.Length > Most ? text.Substring(0, Most) + "\n... [output truncated at 50KB]" : text; }

    /// What a program writes, as it writes it.
    class Heard
    {
        readonly StringBuilder text = new StringBuilder(); readonly Thread reading;
        public Heard(StreamReader from) { reading = new Thread(() => { var b = new char[4096]; try { for (int n; (n = from.Read(b, 0, b.Length)) > 0;) lock (text) if (text.Length < 4 * Most) text.Append(b, 0, n); } catch (Exception) { } }) { IsBackground = true }; reading.Start(); }
        public string Take() { lock (text) { var t = text.ToString(); text.Clear(); return Cut(t); } }
        public void Finish(int ms) { reading.Join(ms); }
    }

    // Given on its input, so its length and quotes are no matter.
    const string Takes = "$ProgressPreference='SilentlyContinue'; $OutputEncoding=[Console]::OutputEncoding=[Console]::InputEncoding=New-Object Text.UTF8Encoding $false; {0}Invoke-Expression ([Console]::In.ReadToEnd() + [char]10 + '$ok=$?'); if ($LASTEXITCODE) {{ exit $LASTEXITCODE }}; if (-not $ok) {{ exit 1 }}";
    // Loads what most commands use, while there is time.
    const string Limber = "$null = Get-ChildItem . | Sort-Object LastWriteTime | Select-Object Name -First 1 | Format-Table | Out-String; $Error.Clear(); ";
    static Process Fresh(bool ahead) { return Open(PowerShell, "-NoLogo -NoProfile -NonInteractive -OutputFormat Text -Command \"" + string.Format(Takes, ahead ? Limber : "") + "\""); }

    /// PowerShell takes seconds to start on a slow PC, and one question can be
    /// several commands. So after a command the next PowerShell is started and
    /// waits for one, five minutes at most. Each still does one command only.
    static Process next; static readonly object nexts = new object(); static readonly Timer letGo = new Timer(s => DropNext());
    static Process TakeNext() { lock (nexts) { var p = next; next = null; if (p == null || !p.HasExited) return p; p.Dispose(); return null; } }
    static void DropNext() { var p = TakeNext(); if (p != null) { Kill(p); p.Dispose(); } }
    static void StartNext()
    {
        try { lock (nexts) { if (next == null && Switches.On(Switches.Terminal)) next = Fresh(true); } letGo.Change(5 * 60000, Timeout.Infinite); } catch (Exception e) { Pc.Log("next command: " + e.Message); }
    }

    public static object Run(Ask a) { try { return RunOne(a); } finally { Task.Run(() => StartNext()); } }
    static object RunOne(Ask a)
    {
        var command = a.Need("command");
        if (Never.IsMatch(command)) throw new Said("Command blocked for safety. Dangerous operations are not allowed.");
        var seconds = Math.Max(1, Math.Min(30, a.Number("timeout") ?? 30)); // under the 42 the web server waits (webapp/bridge-ask.js)
        using (var p = TakeNext() ?? Fresh(false))
        {
            Heard o = new Heard(p.StandardOutput), e = new Heard(p.StandardError);
            var bytes = new UTF8Encoding(false).GetBytes(command);
            try { p.StandardInput.BaseStream.Write(bytes, 0, bytes.Length); p.StandardInput.BaseStream.Close(); } catch (IOException) { }
            var done = p.WaitForExit((int)(seconds * 1000));
            if (!done) { Kill(p); p.WaitForExit(3000); }
            o.Finish(1000); e.Finish(1000);
            var said = new Dictionary<string, object> { { "exitCode", p.HasExited ? p.ExitCode : -1 }, { "stdout", o.Take() }, { "stderr", e.Take() } };
            if (!done) { said["timedOut"] = true; said["error"] = "Command timed out after " + (int)seconds + " seconds"; }
            return said;
        }
    }

    // --- Programs kept running ---------------------------------------------------
    class Session { public Process P; public Heard Out, Err; public DateTime Since; public bool Runs { get { return !P.HasExited; } } }
    static readonly Dictionary<string, Session> sessions = new Dictionary<string, Session>();

    static Session Named(Ask a) { Session s; lock (sessions) if (sessions.TryGetValue(a.Need("name"), out s)) return s; throw new Said("No session named '" + a.Text("name") + "'. Start one first."); }
    static void Forget(string name) { Session s; lock (sessions) { if (!sessions.TryGetValue(name, out s)) return; sessions.Remove(name); } Kill(s.P); s.P.Dispose(); }
    public static void EndAll() { DropNext(); string[] names; lock (sessions) names = sessions.Keys.ToArray(); foreach (var n in names) Forget(n); }

    static string Quoted(string arg) { return Regex.IsMatch(arg, @"^[\w.:\\/=@+-]+$") ? arg : "\"" + arg.Replace("\"", "\\\"") + "\""; }

    public static object Start(Ask a)
    {
        var name = a.Need("name"); Forget(name);
        var command = a.Text("command"); var args = string.Join(" ", a.List("args").Select(Quoted));
        if (command != null && Never.IsMatch(command + " " + args)) throw new Said("Command blocked for safety. Dangerous operations are not allowed.");
        // By way of cmd, which finds a program by its name as a person would type it (npm is npm.cmd).
        var p = command == null || Regex.IsMatch(command, @"^(powershell(\.exe)?|/bin/\w+)$", RegexOptions.IgnoreCase) && args == ""
            ? Open(PowerShell, "-NoLogo -NoProfile -Command -")
            : Open(Path.Combine(Environment.SystemDirectory, "cmd.exe"), "/d /s /c \"chcp 65001 >nul & " + Quoted(command) + " " + args + "\"");
        var s = new Session { P = p, Out = new Heard(p.StandardOutput), Err = new Heard(p.StandardError), Since = DateTime.UtcNow };
        lock (sessions) sessions[name] = s;
        Thread.Sleep(1500);
        return new { status = "started", name, stdout = s.Out.Take(), stderr = s.Err.Take(), running = s.Runs };
    }
    public static object Send(Ask a)
    {
        var s = Named(a); var input = a.Need("input");
        if (!s.Runs) { Forget(a.Text("name")); throw new Said("Session '" + a.Text("name") + "' has ended. Start a new one."); }
        if (Never.IsMatch(input)) throw new Said("Command blocked for safety. Dangerous operations are not allowed.");
        s.Out.Take(); s.Err.Take();
        var bytes = new UTF8Encoding(false).GetBytes(input + "\r\n");
        s.P.StandardInput.BaseStream.Write(bytes, 0, bytes.Length); s.P.StandardInput.BaseStream.Flush();
        return Later(a, s, 3000);
    }
    public static object Read(Ask a) { return Later(a, Named(a), 1000); }
    static object Later(Ask a, Session s, int ms)
    {
        Thread.Sleep(Math.Max(0, Math.Min(22000, a.Int("wait_ms", ms))));
        return new { name = a.Text("name"), stdout = s.Out.Take(), stderr = s.Err.Take(), running = s.Runs };
    }
    public static object End(Ask a) { Named(a); Forget(a.Text("name")); return new { status = "ended", name = a.Text("name") }; }
    public static object List()
    {
        lock (sessions) return new { sessions = sessions.Select(s => new { name = s.Key, running = s.Value.Runs, uptime_seconds = (int)(DateTime.UtcNow - s.Value.Since).TotalSeconds }).ToArray(), count = sessions.Count };
    }
}
