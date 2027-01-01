using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Win32;

/// Closedhand by the clock: starts it, keeps it running, updates it once a
/// day, and holds its few choices.
class Tray : ApplicationContext
{
    enum How { Starting, Running, Stopped, Closing }
    readonly NotifyIcon icon = new NotifyIcon();
    readonly StatusWindow window = new StatusWindow();
    readonly Menu menu = new Menu();
    readonly System.Windows.Forms.Timer watch = new System.Windows.Forms.Timer { Interval = 20000 };
    How how = How.Starting;
    Problem problem;
    bool working, updating;          // a start, an update: one at a time
    string update = "Check for updates";
    int missed, restarts;
    long ranAt, updateAt = Pc.Up + 10 * 60000, sandboxAt;

    public Tray(bool quiet, bool updated)
    {
        menu.Read = Now; menu.Login = () => Pc.OpensAtLogin;
        menu.OnOpen = Open; menu.OnUpdate = Update; menu.OnQuit = Quit;
        menu.OnAwake = Awake; menu.OnLogin = on => { Pc.Set("LoginChosen", 1); Pc.OpensAtLogin = on; };
        icon.MouseUp += (s, e) => { if (e.Button == MouseButtons.Left || e.Button == MouseButtons.Right) menu.Toggle(); };
        icon.BalloonTipClicked += (s, e) => Open();
        Become(How.Starting); icon.Visible = true;
        window.FormClosing += (s, e) => {
            if (e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true; window.Hide();
            if (!Pc.IsSetUp && how == How.Starting) icon.ShowBalloonTip(8000, Spoken.It("Closedhand is still setting up"), Spoken.It("It opens in your browser when it is ready."), ToolTipIcon.None);
        };
        SystemEvents.UserPreferenceChanged += (s, e) => Become(how);
        SystemEvents.PowerModeChanged += (s, e) => { if (e.Mode == PowerModes.Resume) Task.Run(() => { Linux.SetClock(); Link.Again(); }); };
        SystemEvents.SessionEnding += (s, e) => { if (how == How.Running) Linux.Job("closedhand.sh stop 3", null, 4); };
        Pc.KeepAwake(Pc.Get("KeepAwake", 0) == 1);
        var made = menu.Handle; // so it can be told things before it is shown
        Action<Action> here = then => { if (made != IntPtr.Zero && !menu.IsDisposed) menu.BeginInvoke(then); };
        Actions.KeepAwake = on => here(() => Awake(on)); // kept by the thread that asks, and this one lasts
        Link.MenuAsked += () => here(menu.Unasked);
        window.Heed("open", Open); window.Heed("leave", ExitThread);
        watch.Tick += (s, e) => Look(); watch.Start();
        if (updated) updateAt = 0;
        Begin(!quiet || !Pc.IsSetUp);
        App.Signal("shown");
    }

    void Become(How now)
    {
        if (now == How.Running && how != now) ranAt = Pc.Up;
        how = now;
        var old = icon.Icon; icon.Icon = Fist.ForTaskbar(how == How.Running); if (old != null) old.Dispose();
        icon.Text = Spoken.It(how == How.Running ? "Closedhand" : how == How.Closing ? "Closedhand is closing" : how == How.Stopped ? "Closedhand is not running" : Pc.IsSetUp ? "Closedhand is starting" : "Closedhand is setting up");
    }

    /// What the menu says of it.
    Menu.Now Now()
    {
        return new Menu.Now {
            Word = how == How.Running ? "Running" : how == How.Closing ? "Closing" : how == How.Stopped ? "Stopped" : Pc.IsSetUp ? "Starting" : "Setting up",
            Good = how == How.Running && Link.Connected, Bad = how == How.Stopped,
            // Its line to Closedhand comes a moment after Closedhand does.
            Line = how == How.Stopped && problem != null ? problem.Head + "." : how == How.Running && !Link.Connected && Pc.Up - ranAt > 20000 ? "Access to this PC is connecting." : null,
            Open = how == How.Running || how == How.Closing ? "Open Closedhand" : how == How.Stopped ? "See what happened" : "See progress", CanOpen = how != How.Closing,
            Update = update, CanUpdate = how == How.Running && !updating, CanQuit = how != How.Closing, Using = Link.Using };
    }

    void Awake(bool on) { Pc.Set("KeepAwake", on ? 1 : 0); Pc.KeepAwake(on); }

    void Open()
    {
        if (how == How.Running) { Pc.Open(Pc.Url); return; }
        window.Front();
        if (how == How.Stopped && problem != null) Show(problem);
    }

    // --- Setting up and starting --------------------------------------------------
    async void Begin(bool show)
    {
        if (working) return;
        working = true; problem = null; Become(How.Starting);
        bool first = !Pc.IsSetUp;
        // The PC stays awake while it sets up; nobody is touching it.
        if (first) Pc.KeepAwake(true);
        var setup = new Setup(step => window.BeginInvoke(new Action(() => { if (how == How.Starting) window.Tell(step); })));
        window.Tell(new Setup.Step { Head = first ? "Preparing your computer" : "Starting Closedhand", Body = "", From = 0, To = 0.05 });
        if (show) window.Front();
        try
        {
            await Task.Run(() => { if (first) setup.Run(); else Up(setup); });
            if (how == How.Closing) return;
            missed = 0; Become(How.Running); Link.Start();
            // Opened by a person, whether at the start or while it was starting.
            if (window.Visible || first) Pc.Open(Pc.Url);
            window.Hide();
            if (first) icon.ShowBalloonTip(10000, Spoken.It("Closedhand is ready"), Spoken.It("Find it by the clock or in the Start menu."), ToolTipIcon.None);
        }
        catch (Exception e)
        {
            if (how == How.Closing) return;
            Pc.Log("start: " + (e is Problem ? ((Problem)e).Head + ". " + e.Message : e.ToString()));
            problem = e as Problem ?? new Problem(first ? "Closedhand could not be set up" : "Closedhand could not start", e.Message);
            Become(How.Stopped);
            if (window.Visible) Show(problem);
            else if (restarts == 0) icon.ShowBalloonTip(10000, Spoken.It(problem.Head), Spoken.It(problem.Message), ToolTipIcon.None);
        }
        finally { working = false; if (first) Pc.KeepAwake(Pc.Get("KeepAwake", 0) == 1); }
    }

    static void Up(Setup setup)
    {
        if (!Linux.Made()) { Pc.Set("SetUp", 0); setup.Run(); return; } // someone removed its Linux
        var me = Pc.Hash(File.ReadAllBytes(Pc.Me));
        if (Pc.Get("FilesOf", "") != me) { Linux.PutFiles(); Pc.Set("FilesOf", me); }
        Linux.StartEngine();
        setup.Start();
    }

    void Show(Problem p)
    {
        if (p.Restart) window.Ask(p.Head, p.Message, "Restart now", Pc.Restart, "Later", ExitThread);
        else if (p.HelpLink != null) window.Ask(p.Head, p.Message, "Try again", () => Begin(true), "How to turn it on", () => Pc.Open(p.HelpLink));
        else window.Ask(p.Head, p.Message, "Try again", () => Begin(true), "Show log", () => Process.Start("explorer.exe", "/select,\"" + Pc.LogFile + "\"").Dispose());
    }

    // --- Looking after it -----------------------------------------------------------
    async void Look()
    {
        if (working || updating || how == How.Closing || !Pc.IsSetUp) return;
        // What failed at a start is tried again by itself, ever less often.
        if (how == How.Stopped) { if (problem != null && !problem.Restart && !window.Visible && ++missed > 3 * (1 << Math.Min(restarts, 6))) { missed = 0; restarts++; Begin(false); } return; }
        var answers = await Task.Run(() => Pc.Answers());
        if (working || updating || how != How.Running) return;
        if (answers) { missed = 0; restarts = 0; }
        else if (!Linux.EngineRuns() || ++missed >= 3) { Pc.Log("stopped answering, starting again"); Begin(false); return; }
        if (Pc.Get("Sandbox", 0) == 0 && Pc.Up > sandboxAt) { sandboxAt = Pc.Up + 30 * 60000; Sandbox(); }
        else if (Pc.Up > updateAt) Update();
    }

    /// The sandbox computer comes after Closedhand itself, in the background.
    async void Sandbox()
    {
        updating = true; update = "Downloading the sandbox computer";
        var r = await Task.Run(() => Linux.Job("closedhand.sh sandbox"));
        if (r.Code == 0) Pc.Set("Sandbox", 1); else Pc.Log("sandbox: " + r.Text);
        updating = false; update = "Check for updates";
    }

    async void Update()
    {
        if (updating) return;
        updating = true; updateAt = Pc.Up + 24 * 3600000L; update = "Checking for updates…";
        try
        {
            // Closedhand's own update goes ahead whatever became of the app's.
            string newer = null;
            try { newer = await Task.Run(() => Newer()); } catch (WebException e) { Pc.Log("looking for a newer app: " + e.Message); }
            if (newer != null) { Pc.Log("a newer app"); Process.Start(new ProcessStartInfo(newer, "--updated") { UseShellExecute = false }).Dispose(); return; } // it asks this one to leave
            var last = "";
            var r = await Task.Run(() => Linux.Job("closedhand.sh update", line => {
                // Asking whether there is anything newer is not downloading it.
                if (line.StartsWith("at ")) return;
                last = line;
                update = line == "waiting" ? "The update installs when Closedhand is free" : line == "installing" ? "Installing the update…" : line == "downloading" ? "Downloading updates…" : update;
            }));
            if (r.Code != 0) { Pc.Log("update: " + r.Text); update = "Couldn't update. Try again"; }
            else { update = last == "waiting" ? "Check for updates" : "Up to date"; if (last == "updated") { Pc.Log("updated"); missed = -6; } }
        }
        catch (Exception e) { Pc.Log("update: " + e.Message); update = "Couldn't update. Try again"; }
        finally { updating = false; }
    }

    /// The app of the newest release, where it is newer than this one.
    static string Newer()
    {
        var to = Path.Combine(Pc.Folder, "Closedhand-Setup.exe");
        try { Pc.Download("https://github.com/Closedhand/Closedhand/releases/latest/download/Closedhand-Setup.exe", to); }
        catch (WebException e) { if (Pc.IsMissing(e)) return null; throw; }
        var about = FileVersionInfo.GetVersionInfo(to);
        Version its;
        return about.ProductName == "Closedhand" && Version.TryParse(about.ProductVersion, out its) && its > new Version(Pc.Version) ? to : null;
    }

    async void Quit()
    {
        Become(How.Closing); window.Hide(); Shell.EndAll();
        await Task.Run(() => Linux.Stop());
        ExitThread();
    }

    protected override void ExitThreadCore() { icon.Visible = false; icon.Dispose(); base.ExitThreadCore(); }
}
