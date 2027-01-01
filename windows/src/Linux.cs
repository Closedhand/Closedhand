using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;

/// Something the person has to be told, in words that say what to do next.
class Problem : Exception
{
    public readonly string Head;
    public readonly bool Restart;
    public Problem(string head, string body, bool restart = false) : base(body) { Head = head; Restart = restart; }
}

/// The small Linux Windows keeps for Closedhand (WSL), and every call to it.
/// No call ever opens a window.
static class Linux
{
    public const string Name = "Closedhand";
    static readonly string Exe = Path.Combine(Environment.SystemDirectory, "wsl.exe");

    public class Result
    {
        public int Code;
        public List<string> Lines = new List<string>();
        public string Text { get { return string.Join("\n", Lines.ToArray()); } }
        public string Last { get { return Lines.LastOrDefault(l => l.Trim() != "" && !l.StartsWith("at ")) ?? ""; } }
    }

    static ProcessStartInfo Hidden(string file, string args)
    {
        var p = new ProcessStartInfo(file, args) { UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true, RedirectStandardInput = true, WorkingDirectory = Path.GetTempPath() };
        p.EnvironmentVariables["WSL_UTF8"] = "1";
        return p;
    }

    /// Runs a program and hears each line as it comes. An older wsl.exe writes
    /// UTF-16 whatever it is asked, which read as bytes is text with nulls in it.
    public static Result Run(string file, string args, Action<string> line = null, byte[] input = null, int seconds = 0)
    {
        var result = new Result();
        Action<string> heard = raw => {
            if (raw == null) return;
            var text = raw.Replace("\0", "").TrimEnd('\r', '\n');
            if (text.Trim() == "") return;
            lock (result.Lines) result.Lines.Add(text);
            if (line != null) line(text);
        };
        using (var p = new Process { StartInfo = Hidden(file, args) })
        {
            p.StartInfo.StandardOutputEncoding = p.StartInfo.StandardErrorEncoding = new UTF8Encoding(false);
            p.OutputDataReceived += (s, e) => heard(e.Data);
            p.ErrorDataReceived += (s, e) => heard(e.Data);
            p.Start();
            p.BeginOutputReadLine(); p.BeginErrorReadLine();
            try
            {
                if (input != null) p.StandardInput.BaseStream.Write(input, 0, input.Length);
                p.StandardInput.BaseStream.Close();
            }
            catch (IOException) { } // it ended without reading
            if (seconds > 0 && !p.WaitForExit(seconds * 1000)) { try { p.Kill(); } catch { } result.Code = -1; return result; }
            p.WaitForExit();
            result.Code = p.ExitCode;
        }
        return result;
    }

    public static Result Wsl(string args, int seconds = 0) { return Run(Exe, args, null, null, seconds); }

    /// One of the jobs in linux/, inside Closedhand's Linux.
    public static Result Job(string job, Action<string> line = null, int seconds = 0)
    {
        return Run(Exe, "-d " + Name + " -u root --cd / -- sh /closedhand/" + job, line, null, seconds);
    }

    /// Whether Windows can run Linux at all: the wsl.exe older Windows came
    /// with knows no --version.
    public static bool Supported() { return Wsl("--version", 60).Code == 0; }

    public static bool Made() { return Wsl("--list --quiet", 60).Lines.Any(l => l.Trim() == Name); }

    /// Puts this version's own files (linux/) where the jobs find them, each
    /// swapped in whole, as one may be running.
    public static void PutFiles()
    {
        var sh = new StringBuilder("set -e\nmkdir -p /closedhand\ncd /closedhand\n");
        var app = Assembly.GetExecutingAssembly();
        foreach (var name in app.GetManifestResourceNames().Where(n => n.StartsWith("linux/")))
            sh.Append("echo " + Convert.ToBase64String(Read(name)) + " | base64 -d > new.file && mv new.file " + name.Substring(6) + "\n");
        var r = Run(Exe, "-d " + Name + " -u root --cd / -- sh", null, Encoding.ASCII.GetBytes(sh.ToString()), 120);
        if (r.Code != 0) throw new Problem("Closedhand could not start", "Its Linux did not take its files. " + r.Last);
    }

    public static byte[] Read(string resource)
    {
        using (var from = Assembly.GetExecutingAssembly().GetManifestResourceStream(resource))
        using (var to = new MemoryStream()) { from.CopyTo(to); return to.ToArray(); }
    }

    /// While this wsl.exe runs, Windows keeps the Linux on. It goes on without
    /// the app, so replacing the app stops nothing, and the next one finds it.
    public static void StartEngine()
    {
        if (!EngineRuns())
        {
            var p = new ProcessStartInfo(Exe, "-d " + Name + " -u root --cd / -- sh /closedhand/engine.sh") { UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = Path.GetTempPath() };
            using (var engine = Process.Start(p)) Pc.Set("Engine", engine.Id);
        }
        var r = Job("closedhand.sh ready", null, 180);
        if (r.Code != 0) throw new Problem("Closedhand could not start", "Its engine did not start. " + r.Last);
    }

    public static bool EngineRuns()
    {
        try { using (var p = Process.GetProcessById(Pc.Get("Engine", 0))) return p.ProcessName == "wsl" && !p.HasExited; }
        catch { return false; }
    }

    /// After the PC slept, Linux still has the time it went to sleep at.
    public static void SetClock() { Wsl("-d " + Name + " -u root --cd / -- hwclock -s", 20); }

    public static void Stop() { Job("closedhand.sh stop", null, 60); Wsl("--terminate " + Name, 30); }
    public static void Remove() { if (Made()) Wsl("--unregister " + Name, 120); }
}
