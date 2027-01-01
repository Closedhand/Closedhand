using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.WebSockets;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

/// What Closedhand may use on this PC: one switch each in the menu by the
/// clock, all off until the person turns one on. That is the yes for what the
/// switch covers, and nothing asks again. Terminal can reach files by itself,
/// so it turns Files on, and Files stays on while Terminal is.
static class Switches
{
    public const string Screen = "screen", Apps = "appControl", Browser = "browser", Files = "files", Terminal = "terminal";
    public static readonly string[] All = { Screen, Apps, Browser, Files, Terminal };
    public static bool On(string which) { return Pc.Get("Allow." + which, 0) == 1; }
    public static void Set(string which, bool on)
    {
        Pc.Set("Allow." + which, on ? 1 : 0);
        if (which == Terminal && on) Pc.Set("Allow." + Files, 1);
        if (which == Terminal && !on) Shell.EndAll();
        Link.Report();
    }
    public static string Name(string which) { return which == Screen ? "See the screen" : which == Apps ? "Use apps" : which == Browser ? "Browser" : which == Files ? "Files" : "Terminal"; }

    /// Throws what Closedhand is told of a switch that is off. The words
    /// "switched off in the Closedhand menu" are the ones it knows (lib/mac-gate.js).
    public static void Need(string which) { if (!On(which)) throw new Said(Name(which) + " is switched off in the Closedhand menu by the clock."); }
}

/// An answer that is an error, in words for Closedhand to go by.
class Said : Exception { public Said(string words) : base(words) { } }

/// What a request asks with.
class Ask
{
    readonly Dictionary<string, object> with;
    public Ask(object with) { this.with = with as Dictionary<string, object> ?? new Dictionary<string, object>(); }
    object Get(string name) { object v; return with.TryGetValue(name, out v) ? v : null; }
    public bool Has(string name) { return Get(name) != null; }
    public string Text(string name) { return Get(name) as string; }
    public string Need(string name) { var t = Text(name); if (t == null) throw new Said(name + " required"); return t; }
    public double? Number(string name) { var v = Get(name); if (v is int || v is long || v is decimal || v is double) return Convert.ToDouble(v); double d; return v is string && double.TryParse((string)v, System.Globalization.NumberStyles.Float, System.Globalization.CultureInfo.InvariantCulture, out d) ? d : (double?)null; }
    public int Int(string name, int otherwise) { var n = Number(name); return n.HasValue && Math.Abs(n.Value) < int.MaxValue ? (int)n.Value : otherwise; }
    public int NeedInt(string name) { if (!Number(name).HasValue) throw new Said(name + " required"); return (int)Math.Round(Number(name).Value); }
    public bool Yes(string name, bool otherwise) { var v = Get(name); return v is bool ? (bool)v : otherwise; }
    public string[] List(string name) { var v = Get(name) as System.Collections.IEnumerable; return v == null || v is string ? new string[0] : v.OfType<string>().ToArray(); }
}

/// The app's line to the Closedhand in its Linux, which has no other way to
/// anything on the PC: Closedhand asks over it, and the switches decide. Each
/// side proves itself to the other first (webapp/bridge-handshake.js), as
/// anything on the PC could answer at that address.
static class Link
{
    static readonly JavaScriptSerializer json = new JavaScriptSerializer { MaxJsonLength = int.MaxValue, RecursionLimit = 100 };
    static readonly SemaphoreSlim sending = new SemaphoreSlim(1);
    static ClientWebSocket line; static string token, reported; static int started, working;

    public static volatile bool Connected;
    /// What Closedhand is using now, or null.
    public static volatile string Using;
    public static event Action Changed = () => { };
    public static event Action MenuAsked = () => { };

    public static void Start() { if (Interlocked.Exchange(ref started, 1) == 0) Task.Run(() => Stay()); }
    /// After the PC slept, the line may look open and not be.
    public static void Again() { var l = line; if (l != null) l.Abort(); }

    static async Task Stay()
    {
        while (true)
        {
            var wait = 2000;
            try { await Talk(); }
            catch (Unproven) { token = null; wait = 60000; Pc.Log("switches: what answers there did not prove it is Closedhand"); }
            catch (Exception) { } // off, starting or updating: tried again
            if (Connected) { Connected = false; Changed(); }
            await Task.Delay(wait);
        }
    }

    class Unproven : Exception { }

    static async Task Talk()
    {
        if (token == null)
        {
            var kept = Linux.Wsl("-d " + Linux.Name + " -u root --cd / -- cat /closedhand/secrets/bridge_token", 30);
            if (kept.Code != 0 || kept.Text.Trim().Length < 32) return;
            token = kept.Text.Trim();
        }
        using (var l = new ClientWebSocket())
        {
            l.Options.Proxy = null;
            using (var late = new CancellationTokenSource(10000)) await l.ConnectAsync(new Uri("ws://127.0.0.1:" + Pc.Port + "/bridge"), late.Token);
            var nonce = Nonce(); string proven = null;
            await Send(l, new { type = "hello", v = 2, own = true, nonce });
            using (var beat = new Timer(s => { var t = proven == null ? null : Send(l, new { type = "ping" }).ContinueWith(d => { if (d.IsFaulted) l.Abort(); }); }, null, 20000, 20000))
            while (true)
            {
                var text = await Hear(l); if (text == null) return;
                var said = json.Deserialize<Dictionary<string, object>>(text); var ask = new Ask(said);
                switch (ask.Text("type"))
                {
                    case "challenge":
                        if (!Same(ask.Text("proof") ?? "", Proof(token, nonce, ask.Text("nonce")))) throw new Unproven();
                        proven = "yes"; await Send(l, new { type = "auth", v = 2, token });
                        break;
                    case "authenticated":
                        if (proven == null) throw new Unproven();
                        line = l; reported = null; Connected = true; await SendAccess(l); Changed();
                        break;
                    case "setup_id": if (Connected && line == l) Pc.SetupId = ask.Text("id"); break;
                    case "error": token = null; return; // made again since: read again
                    case "show_menu": if (Connected) MenuAsked(); break;
                    case "request":
                        if (!Connected || line != l) break;
                        object with; said.TryGetValue("params", out with);
                        var id = ask.Text("id"); var action = ask.Text("action") ?? "";
                        var answering = Task.Run(async () => { var data = Do(action, new Ask(with)); try { await Send(l, new { type = "response", id, data }); } catch (Exception e) { Pc.Log("answer: " + e.Message); } });
                        break;
                }
            }
        }
    }

    static async Task<string> Hear(ClientWebSocket l)
    {
        var part = new ArraySegment<byte>(new byte[1 << 16]);
        using (var whole = new MemoryStream())
            while (true)
            {
                var got = await l.ReceiveAsync(part, CancellationToken.None);
                if (got.MessageType == WebSocketMessageType.Close) return null;
                whole.Write(part.Array, 0, got.Count);
                if (got.EndOfMessage) return Encoding.UTF8.GetString(whole.ToArray());
            }
    }

    static async Task Send(ClientWebSocket l, object what)
    {
        var bytes = Encoding.UTF8.GetBytes(json.Serialize(what));
        await sending.WaitAsync();
        try { using (var late = new CancellationTokenSource(30000)) await l.SendAsync(new ArraySegment<byte>(bytes), WebSocketMessageType.Text, true, late.Token); }
        finally { sending.Release(); }
    }

    /// The PC's name and its switches, for the computer at the top of the web chat.
    static Task SendAccess(ClientWebSocket l)
    {
        var access = new { type = "access", device = Environment.MachineName, allowed = Switches.All.ToDictionary(s => s, Switches.On) };
        var now = json.Serialize(access); if (now == reported) return Task.FromResult(0);
        reported = now; return Send(l, access);
    }
    public static void Report() { var l = line; if (Connected && l != null) SendAccess(l).ContinueWith(d => { if (d.IsFaulted) l.Abort(); }); }

    static string Nonce() { var b = new byte[16]; using (var r = RandomNumberGenerator.Create()) r.GetBytes(b); return Hex(b); }
    static string Hex(byte[] b) { return BitConverter.ToString(b).Replace("-", "").ToLowerInvariant(); }
    public static string Proof(string token, string mine, string theirs)
    {
        using (var sha = SHA256.Create()) using (var h = new HMACSHA256(Encoding.UTF8.GetBytes("sha256:" + Hex(sha.ComputeHash(Encoding.UTF8.GetBytes(token))))))
            return Hex(h.ComputeHash(Encoding.UTF8.GetBytes("closedhand-bridge-server\n" + mine + "\n" + theirs)));
    }
    static bool Same(string a, string b) { var differ = a.Length ^ b.Length; for (var i = 0; i < Math.Min(a.Length, b.Length); i++) differ |= a[i] ^ b[i]; return differ == 0; }

    /// One thing asked, and its answer. Every way in goes through here.
    public static object Do(string action, Ask ask)
    {
        try { Actions.Allow(action); } catch (Said e) { return new { error = e.Message }; } // off, so not in use
        Interlocked.Increment(ref working); Using = Kind(action); Changed();
        try { return Actions.Do(action, ask); }
        catch (Said e) { return new { error = e.Message }; }
        catch (Exception e) { Pc.Log(action + ": " + e.GetType().Name + " " + e.Message); return new { error = e.Message }; }
        finally { Task.Delay(1500).ContinueWith(d => { if (Interlocked.Decrement(ref working) == 0) { Using = null; Changed(); } }); }
    }
    static string Kind(string action)
    {
        var kind = action.Split('.')[0];
        return kind == "files" ? "Files" : kind == "shell" ? "Terminal" : kind == "browser" ? "Browser" : kind == "ax" || kind == "input" ? "Apps" : action == "system.screenshot" ? "The screen" : "This PC";
    }
}

/// Every action, with the switch it needs, as on the Mac (BridgeManager.swift).
static class Actions
{
    public static void Allow(string action)
    {
        if (action.StartsWith("files.")) Switches.Need(Switches.Files);
        if (action.StartsWith("shell.")) Switches.Need(Switches.Terminal);
        if (action.StartsWith("browser.")) Switches.Need(Switches.Browser);
        if (action.StartsWith("ax.") || action.StartsWith("input.") || action == "shell.session_type_to" || action == "system.launch_app" || action.StartsWith("system.clipboard")) Switches.Need(Switches.Apps);
        if (action == "system.screenshot") Switches.Need(Switches.Screen);
    }

    public static object Do(string action, Ask a)
    {
        switch (action)
        {
            case "files.list": return Files.List(a);
            case "files.read": return Files.Read(a);
            case "files.write": return Files.Write(a);
            case "files.edit": return Files.Edit(a);
            case "files.move": return Files.Move(a);
            case "files.delete": return Files.Delete(a);
            case "files.info": return Files.Info(a);
            case "files.search": return Files.Search(a);
            case "files.grep": return Files.Grep(a);
            case "files.glob": return Files.Glob(a);
            case "shell.run": return Shell.Run(a);
            case "shell.session_start": return Shell.Start(a);
            case "shell.session_send": return Shell.Send(a);
            case "shell.session_read": return Shell.Read(a);
            case "shell.session_end": return Shell.End(a);
            case "shell.session_list": return Shell.List();
            case "shell.session_type_to": return Apps.TypeTo(a);
            case "system.info": return Sight.Info();
            case "system.screenshot": return Sight.Shot();
            case "system.launch_app": return Apps.Launch(a);
            case "system.clipboard_read": return Sight.Clipboard(null);
            case "system.clipboard_write": return Sight.Clipboard(a.Need("text"));
            case "system.keep_awake":
                var on = a.Yes("enable", true); KeepAwake(on); return new { status = on ? "awake" : "normal" };
            case "ax.list_windows": return Apps.List(a);
            case "ax.focus_window": return Apps.Focus(a);
            case "ax.read_ui": return Apps.Read(a);
            case "ax.click": return Apps.Click(a);
            case "ax.set_value": return Apps.SetValue(a);
            case "input.mouse_move": return Input.Move(a);
            case "input.mouse_click": return Input.Click(a);
            case "input.mouse_drag": return Input.Drag(a);
            case "input.key_type": return Input.Type(a);
            case "input.key_press": return Input.Press(a);
            case "input.key_combo": return Input.Combo(a);
            case "input.scroll": return Input.Scroll(a);
            case "browser.active_tab": return Browser.Active(a);
            case "browser.list_tabs": return Browser.List(a);
            case "browser.open_url": return Browser.OpenUrl(a);
            case "browser.navigate": return Browser.Navigate(a);
            case "browser.page_content": return Browser.Content(a);
            case "browser.read_pages": return Browser.ReadPages(a);
            case "browser.click": return Browser.Click(a);
            case "browser.type": return Browser.Type(a);
            case "browser.switch_tab": return Browser.Switch(a);
            case "browser.close_tab": return Browser.Close(a);
        }
        throw new Said("Closedhand can't do that on this PC: " + action);
    }

    /// Set by the tray: keeping awake belongs to its thread, which lives as long as the app.
    public static Action<bool> KeepAwake = on => { };
}
