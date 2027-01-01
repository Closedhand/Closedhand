using System;
using System.Collections.Generic;
using System.Data.OleDb;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

/// The person's files, only within their own folder and the ones Windows
/// keeps for them (Desktop, Documents and so on, wherever they have been moved
/// to, as OneDrive does), after following every link. Paths go out with
/// forward slashes, which Closedhand's side reads as it does a Mac's.
static class Files
{
    const int MostListed = 50, MostFound = 20;
    static readonly string Home = Environment.GetFolderPath(Environment.SpecialFolder.UserProfile);
    static readonly Dictionary<string, string> Known = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) {
        { "Desktop", "{B4BFCC3A-DB2C-424C-B029-7FE99A87C641}" }, { "Documents", "{FDD39AD0-238F-46AF-ADB4-6C85480369C7}" }, { "Downloads", "{374DE290-123F-4565-9164-39C4925E467B}" },
        { "Pictures", "{33E28130-4E1E-4676-835A-98395C3BC3BB}" }, { "Music", "{4BD8D571-6D19-48D3-BE97-422220080E43}" }, { "Videos", "{18989B1D-99B5-455B-841C-AB7C74E4DDFC}" } };

    static string KnownFolder(string id)
    {
        IntPtr at; if (SHGetKnownFolderPath(new Guid(id), 0, IntPtr.Zero, out at) != 0) return null;
        try { return Marshal.PtrToStringUni(at); } finally { Marshal.FreeCoTaskMem(at); }
    }

    public static string Out(string path) { return path.Replace('\\', '/'); }

    /// The real place a path means, or an error if that is not the person's.
    static string At(string path)
    {
        var p = path.Trim().Trim('"').Replace('/', '\\');
        if (p == "" || p == ".") p = "~";
        if (p == "~" || p.StartsWith("~\\")) p = Home + p.Substring(1);
        if (p.StartsWith("\\\\") || p.IndexOf(':', Math.Min(2, p.Length)) >= 0) throw new Said("Access denied: the path must be within the person's own folder.");
        string full;
        try { full = Path.GetFullPath(Path.IsPathRooted(p) ? p : Path.Combine(Home, p)); } catch (ArgumentException) { throw new Said("That is not a path: " + path); }
        // ~/Desktop where OneDrive, say, has moved Desktop elsewhere.
        foreach (var k in Known)
        {
            var usual = Path.Combine(Home, k.Key);
            if (!Under(full, usual) || Directory.Exists(usual)) continue;
            var now = KnownFolder(k.Value); if (now != null) full = now + full.Substring(usual.Length);
        }
        var real = Real(full);
        if (!Under(real, Real(Home)) && !Known.Values.Select(KnownFolder).Any(f => f != null && Under(real, Real(f)))) throw new Said("Access denied: the path must be within the person's own folder.");
        return real;
    }
    static bool Under(string path, string folder) { return path.Equals(folder, StringComparison.OrdinalIgnoreCase) || path.StartsWith(folder.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase); }

    /// The path with every link followed, as far as it exists.
    static string Real(string full)
    {
        var rest = "";
        for (var at = full; at != null; at = Path.GetDirectoryName(at))
        {
            var h = CreateFile(at, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero);
            if (h == new IntPtr(-1)) { rest = "\\" + Path.GetFileName(at) + rest; continue; }
            try
            {
                var name = new StringBuilder(33000);
                if (GetFinalPathNameByHandle(h, name, name.Capacity, 0) == 0) return full;
                var final = name.ToString();
                final = final.StartsWith(@"\\?\UNC\") ? @"\\" + final.Substring(8) : final.StartsWith(@"\\?\") ? final.Substring(4) : final;
                return rest == "" ? final : final.TrimEnd('\\') + rest;
            }
            finally { CloseHandle(h); }
        }
        return full;
    }

    static string Exists(Ask a)
    {
        var at = At(a.Need("path"));
        if (!File.Exists(at) && !Directory.Exists(at)) throw new Said("File not found: " + a.Text("path"));
        return at;
    }
    static string When(DateTime utc) { return utc.ToString("yyyy-MM-ddTHH:mm:ssZ"); }

    public static object List(Ask a)
    {
        var at = At(a.Text("path") ?? "~/Desktop");
        if (!Directory.Exists(at)) throw new Said("Not a directory: " + a.Text("path"));
        // Newest first by when each arrived, saying how many more there are.
        var all = new DirectoryInfo(at).GetFileSystemInfos().Where(f => (f.Attributes & (FileAttributes.Hidden | FileAttributes.System)) == 0 && !f.Name.StartsWith(".")).OrderByDescending(f => f.CreationTimeUtc).ToArray();
        var items = all.Take(MostListed).Select(f => {
            var item = new Dictionary<string, object> { { "name", f.Name }, { "type", f is DirectoryInfo ? "directory" : "file" }, { "added", When(f.CreationTimeUtc) }, { "modified", When(f.LastWriteTimeUtc) } };
            if (f is FileInfo) item["size"] = ((FileInfo)f).Length;
            return item;
        }).ToArray();
        var said = new Dictionary<string, object> { { "path", Out(at) }, { "count", items.Length }, { "total", all.Length }, { "order", "newest first by date added" }, { "items", items } };
        if (all.Length > items.Length) said["note"] = "The " + items.Length + " newest of " + all.Length + ". Older ones are not listed here: search for them by name.";
        return said;
    }

    public static object Read(Ask a)
    {
        var at = Exists(a);
        if (Directory.Exists(at)) throw new Said(a.Text("path") + " is a folder, not a file.");
        var size = new FileInfo(at).Length;
        if (a.Text("encoding") == "base64")
        {
            if (size > 25 * 1024 * 1024) throw new Said("File too large (" + size + " bytes) to copy; the most is 25 MB.");
            return new { path = Out(at), name = Path.GetFileName(at), size, base64 = Convert.ToBase64String(Bytes(at)) };
        }
        int offset = Math.Max(0, a.Int("offset", 0)), limit = Math.Max(0, a.Int("limit", 0));
        if (size > 200 * 1024 && offset == 0 && limit == 0) throw new Said("File too large (" + size + " bytes). Use offset and limit to read a portion.");
        if (size > 50 * 1024 * 1024) throw new Said("File too large (" + size + " bytes) to read as text.");
        Encoding how; var lines = Words(at, out how).Replace("\r\n", "\n").Split('\n');
        int from = Math.Min(offset, lines.Length), to = limit > 0 ? (int)Math.Min((long)from + limit, lines.Length) : lines.Length;
        return new { path = Out(at), size, total_lines = lines.Length, from_line = from + 1, to_line = to, content = string.Join("\n", lines.Skip(from).Take(to - from).Select((l, i) => (from + i + 1) + "\t" + l)) };
    }

    /// Shared, as Word and Excel keep the file they have open.
    static byte[] Bytes(string at)
    {
        using (var f = new FileStream(at, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)) using (var m = new MemoryStream()) { f.CopyTo(m); return m.ToArray(); }
    }
    static string Words(string at, out Encoding how)
    {
        var b = Bytes(at);
        how = b.Length > 2 && b[0] == 0xEF && b[1] == 0xBB && b[2] == 0xBF ? new UTF8Encoding(true, true) : b.Length > 1 && b[0] == 0xFF && b[1] == 0xFE ? new UnicodeEncoding(false, true, true) : b.Length > 1 && b[0] == 0xFE && b[1] == 0xFF ? new UnicodeEncoding(true, true, true) : (Encoding)new UTF8Encoding(false, true);
        var mark = how.GetPreamble().Length;
        try { var t = how.GetString(b, mark, b.Length - mark); if (t.IndexOf('\0') < 0) return t; } catch (DecoderFallbackException) { }
        throw new Said("File is not a text file or uses unsupported encoding");
    }

    public static object Write(Ask a)
    {
        var at = At(a.Need("path")); var bytes = new UTF8Encoding(false).GetBytes(a.Need("content"));
        File.WriteAllBytes(at, bytes);
        return new { success = true, path = Out(at), size = bytes.Length };
    }

    public static object Edit(Ask a)
    {
        string old = a.Need("old_string"), now = a.Need("new_string"), at = Exists(a);
        if (old == "") throw new Said("old_string is empty");
        Encoding how; var text = Words(at, out how);
        // Windows' own line ends, which Closedhand is not shown.
        if (text.Contains("\r\n") && !text.Contains(old)) { old = old.Replace("\r\n", "\n").Replace("\n", "\r\n"); now = now.Replace("\r\n", "\n").Replace("\n", "\r\n"); }
        var times = 0; for (var i = text.IndexOf(old, StringComparison.Ordinal); i >= 0; i = text.IndexOf(old, i + old.Length, StringComparison.Ordinal)) times++;
        if (times == 0) throw new Said("old_string not found in file");
        if (times > 1 && !a.Yes("replace_all", false)) throw new Said("old_string is not unique in the file. Provide more context or use replace_all.");
        File.WriteAllText(at, text.Replace(old, now), how);
        return new { success = true, path = Out(at), replacements = times };
    }

    public static object Move(Ask a)
    {
        string from = At(a.Need("from")), to = At(a.Need("to"));
        if (File.Exists(to) || Directory.Exists(to) && !from.Equals(to, StringComparison.OrdinalIgnoreCase)) throw new Said("There is already something at " + a.Text("to"));
        if (Directory.Exists(from)) Directory.Move(from, to); else if (File.Exists(from)) File.Move(from, to); else throw new Said("Source not found: " + a.Text("from"));
        return new { success = true, from = Out(from), to = Out(to) };
    }

    /// To the Recycle Bin, never past it: Windows deletes for good what it has
    /// no bin for, so nothing on such a drive is touched.
    public static object Delete(Ask a)
    {
        var at = Exists(a);
        if (Under(Real(Home), at) || Known.Values.Any(k => { var f = KnownFolder(k); return f != null && Under(Real(f), at); })) throw new Said("Closedhand doesn't delete " + a.Text("path") + " itself.");
        if (new DriveInfo(Path.GetPathRoot(at)).DriveType != DriveType.Fixed) throw new Said("That drive has no Recycle Bin, so " + a.Text("path") + " was left where it is.");
        var op = new Shfileop { func = 3, from = at + "\0\0", flags = 0x40 | 0x10 | 0x4 | 0x400 | 0x4000 };
        var code = SHFileOperation(ref op);
        if (code != 0 || op.aborted || File.Exists(at) || Directory.Exists(at)) throw new Said("Windows did not move " + a.Text("path") + " to the Recycle Bin. A program may have it open.");
        return new { success = true, path = Out(at), trashedTo = "Recycle Bin" };
    }

    public static object Info(Ask a)
    {
        var at = Exists(a); var folder = Directory.Exists(at); var f = folder ? (FileSystemInfo)new DirectoryInfo(at) : new FileInfo(at);
        return new { path = Out(at), type = folder ? "directory" : "file", size = folder ? 0 : ((FileInfo)f).Length, created = When(f.CreationTimeUtc), modified = When(f.LastWriteTimeUtc), added = When(f.CreationTimeUtc) };
    }

    // --- Finding ---------------------------------------------------------------
    static readonly string[] Passed = { "AppData", "node_modules", ".git" };

    /// Every file and folder under one, nearest first, for as long as there is
    /// time. A link to elsewhere is not followed.
    static IEnumerable<FileSystemInfo> Walk(string root, int deep, Stopwatch clock, int seconds)
    {
        var next = new Queue<KeyValuePair<DirectoryInfo, int>>(); next.Enqueue(new KeyValuePair<DirectoryInfo, int>(new DirectoryInfo(root), 0));
        while (next.Count > 0)
        {
            var here = next.Dequeue(); FileSystemInfo[] inside;
            try { inside = here.Key.GetFileSystemInfos(); } catch (Exception) { continue; } // not ours to look in
            foreach (var f in inside)
            {
                if (clock.Elapsed.TotalSeconds > seconds) yield break;
                if ((f.Attributes & FileAttributes.System) != 0 && (f.Attributes & FileAttributes.Hidden) != 0) continue;
                yield return f;
                var d = f as DirectoryInfo;
                if (d != null && here.Value + 1 < deep && !Passed.Contains(d.Name, StringComparer.OrdinalIgnoreCase) && ((d.Attributes & FileAttributes.ReparsePoint) == 0 || Real(d.FullName).Equals(d.FullName, StringComparison.OrdinalIgnoreCase))) next.Enqueue(new KeyValuePair<DirectoryInfo, int>(d, here.Value + 1));
            }
        }
    }

    public static object Search(Ask a)
    {
        var query = a.Need("query").Trim(); var root = At(a.Text("path") ?? "~");
        if (query == "") throw new Said("query required");
        var clock = Stopwatch.StartNew(); var found = Indexed(query, root);
        // Windows' own index first; what it doesn't cover is looked through.
        if (found.Count == 0) found = Walk(root, 12, clock, 14).Where(f => f.Name.IndexOf(query, StringComparison.OrdinalIgnoreCase) >= 0).Take(MostFound).Select(f => f.FullName).ToList();
        var results = found.Select(p => new { path = Out(p), name = Path.GetFileName(p), type = Directory.Exists(p) ? "directory" : "file", size = File.Exists(p) ? new FileInfo(p).Length : 0 }).ToArray();
        if (clock.Elapsed.TotalSeconds > 14) return new { query, count = results.Length, results, note = "There was not time to look everywhere. Give a folder to look in." };
        return new { query, count = results.Length, results };
    }
    static List<string> Indexed(string query, string root)
    {
        var found = new List<string>();
        try
        {
            using (var index = new OleDbConnection("Provider=Search.CollatorDSO;Extended Properties='Application=Windows';"))
            {
                index.Open();
                var like = Regex.Replace(query, @"[%_\[\]]", "[$0]").Replace("'", "''");
                using (var ask = new OleDbCommand("SELECT TOP 60 System.ItemPathDisplay FROM SystemIndex WHERE SCOPE='file:" + root.Replace('\\', '/').Replace("'", "''") + "' AND System.FileName LIKE '%" + like + "%' ORDER BY System.DateModified DESC", index) { CommandTimeout = 5 })
                using (var row = ask.ExecuteReader())
                    while (found.Count < MostFound && row.Read())
                    {
                        var p = row[0] as string;
                        if (p != null && Under(p, root) && p.IndexOf("\\AppData\\", StringComparison.OrdinalIgnoreCase) < 0 && (File.Exists(p) || Directory.Exists(p))) found.Add(p);
                    }
            }
        }
        catch (Exception) { } // no index on this PC
        return found;
    }

    static Regex Named(string glob) { return new Regex("^" + Regex.Escape(glob).Replace(@"\*", ".*").Replace(@"\?", ".") + "$", RegexOptions.IgnoreCase); }

    public static object Glob(Ask a)
    {
        var pattern = a.Need("pattern"); var name = Named(pattern.Replace('\\', '/').Split('/').Last());
        var files = Walk(At(a.Text("path") ?? "~"), 10, Stopwatch.StartNew(), 18).Where(f => name.IsMatch(f.Name)).Take(100).Select(f => Out(f.FullName)).ToArray();
        return new { pattern, count = files.Length, files };
    }

    public static object Grep(Ask a)
    {
        var pattern = a.Need("pattern"); var most = Math.Max(1, a.Int("max_results", 50)); var around = Math.Min(20, Math.Max(0, a.Int("context", 0)));
        Regex seek; try { seek = new Regex(pattern, RegexOptions.None, TimeSpan.FromSeconds(1)); } catch (ArgumentException e) { throw new Said("That pattern isn't a regular expression: " + e.Message); }
        var name = a.Text("glob") == null ? null : Named(a.Text("glob").Replace('\\', '/').Split('/').Last());
        var clock = Stopwatch.StartNew(); var root = At(a.Text("path") ?? "~"); var said = new List<string>();
        var files = File.Exists(root) ? new FileSystemInfo[] { new FileInfo(root) } : Walk(root, 12, clock, 18);
        foreach (var f in files.OfType<FileInfo>().Where(f => f.Length < 5 * 1024 * 1024 && (name == null || name.IsMatch(f.Name))))
        {
            if (said.Count >= most) break;
            string[] lines; Encoding how;
            try { lines = Words(f.FullName, out how).Replace("\r\n", "\n").Split('\n'); } catch (Exception) { continue; }
            var last = -1;
            for (var i = 0; i < lines.Length && said.Count < most; i++)
            {
                try { if (!seek.IsMatch(lines[i])) continue; } catch (RegexMatchTimeoutException) { continue; }
                for (var j = Math.Max(last + 1, i - around); j <= Math.Min(lines.Length - 1, i + around); j++) { said.Add(Out(f.FullName) + (j == i ? ":" : "-") + (j + 1) + (j == i ? ":" : "-") + (lines[j].Length > 500 ? lines[j].Substring(0, 500) + "…" : lines[j])); last = j; }
            }
        }
        return new { pattern, matches = said.Count, results = string.Join("\n", said) };
    }

    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Shfileop { public IntPtr window; public uint func; [MarshalAs(UnmanagedType.LPWStr)] public string from; [MarshalAs(UnmanagedType.LPWStr)] public string to; public ushort flags; [MarshalAs(UnmanagedType.Bool)] public bool aborted; public IntPtr names; [MarshalAs(UnmanagedType.LPWStr)] public string title; }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)] static extern int SHFileOperation(ref Shfileop op);
    [DllImport("shell32.dll")] static extern int SHGetKnownFolderPath([MarshalAs(UnmanagedType.LPStruct)] Guid id, uint flags, IntPtr token, out IntPtr path);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateFile(string name, uint access, uint share, IntPtr security, uint how, uint flags, IntPtr like);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern uint GetFinalPathNameByHandle(IntPtr file, StringBuilder name, int size, uint flags);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
}
