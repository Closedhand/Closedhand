using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;

/// The app's words in the language Windows is in: Japanese where it is, and
/// otherwise English, as they are written in the code. The rest of the app
/// deals in the English; It() is called where words go on the screen.
static class Spoken
{
    public static bool Japanese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "ja";

    static readonly Dictionary<string, string> words = new Dictionary<string, string> {
        // The menu
        { "Running", "動作中" }, { "Starting", "起動中" }, { "Setting up", "準備中" }, { "Stopped", "停止" }, { "Closing", "終了中" },
        { "Closedhand is using: {0}", "Closedhandが使用中：{0}" },
        { "Access to this PC is connecting.", "このPCへのアクセスを接続しています。" },
        { "Open Closedhand", "Closedhandを開く" }, { "See what happened", "何が起きたか見る" }, { "See progress", "進み具合を見る" },
        { "What Closedhand can use on this PC", "このPCでClosedhandが使えるもの" },
        { "See the screen", "画面を見る" }, { "Use apps", "アプリを使う" }, { "Browser", "ブラウザ" }, { "Files", "ファイル" }, { "Terminal", "ターミナル" },
        { "Apps", "アプリ" }, { "The screen", "画面" }, { "This PC", "このPC" },
        { "Closedhand can now click and type.", "クリックと入力ができるようになりました。" },
        { "Closedhand can now use your browser.", "ブラウザを使えるようになりました。" },
        { "Closedhand can now use your files.", "ファイルを使えるようになりました。" },
        { "Closedhand can now run commands.", "コマンドを実行できるようになりました。" },
        { "Turned on with Terminal.", "ターミナルと一緒にオンになりました。" },
        { "Terminal needs Files on.", "ターミナルを使うには、ファイルがオンになっている必要があります。" },
        { "Keep PC awake", "PCをスリープさせない" }, { "Launch at login", "ログイン時に起動" }, { "Quit Closedhand", "Closedhandを終了" },
        { "Check for updates", "アップデートを確認" }, { "Checking for updates…", "アップデートを確認中…" }, { "Downloading updates…", "アップデートをダウンロード中…" },
        { "Installing the update…", "アップデートをインストール中…" }, { "The update installs when Closedhand is free", "Closedhandの手が空いたらインストールします" },
        { "Downloading the sandbox computer", "サンドボックスをダウンロード中" }, { "Up to date", "最新です" }, { "Couldn't update. Try again", "アップデートできませんでした。もう一度試す" },
        // Beside the clock
        { "Closedhand is closing", "Closedhandを終了しています" }, { "Closedhand is not running", "Closedhandは動いていません" },
        { "Closedhand is starting", "Closedhandを起動しています" }, { "Closedhand is setting up", "Closedhandを準備しています" },
        { "Closedhand is still setting up", "Closedhandはまだ準備中です" }, { "It opens in your browser when it is ready.", "準備ができると、ブラウザで開きます。" },
        { "Closedhand is ready", "Closedhandの準備ができました" }, { "Find it by the clock or in the Start menu.", "時計の横のアイコンか、スタートメニューから開けます。" },
        // Setting up
        { "Set up Closedhand on this PC", "このPCにClosedhandをセットアップ" },
        { "Runs locally on your PC, so your data stays yours.", "お使いのPCの中で動くので、データは自分のもののままです。" },
        { "Download is 1.2 GB and takes 5–10 minutes.", "ダウンロードは1.2 GB、5〜10分ほどかかります。" },
        { "Install", "インストール" }, { "Try again", "もう一度試す" }, { "Show log", "ログを表示" }, { "Restart now", "今すぐ再起動" }, { "Later", "あとで" },
        { "How to turn it on", "オンにする方法" }, { "Close", "閉じる" }, { "Cancel", "キャンセル" }, { "Remove", "削除" },
        { "You can keep using this PC.", "このままPCをお使いいただけます。" }, { "Closedhand opens in your browser when it is ready.", "準備ができると、Closedhandがブラウザで開きます。" },
        { "Preparing your computer", "パソコンを準備しています" }, { "Adding Linux to Windows", "WindowsにLinuxを追加しています" },
        { "Downloading Closedhand", "Closedhandをダウンロードしています" }, { "Unpacking Closedhand", "Closedhandを展開しています" },
        { "{0} MB of {1} GB", "{1} GB中{0} MB" }, { "{0} GB downloaded", "{0} GBダウンロード済み" },
        { "Starting Closedhand", "Closedhandを起動しています" }, { "Closedhand opens in your browser in a moment.", "まもなくClosedhandがブラウザで開きます。" },
        { "Windows is asking for permission", "Windowsが許可を求めています" }, { "Choose Yes.", "「はい」を選んでください。" },
        { "Closedhand runs in a small Linux, and Windows needs your permission to add it.", "Closedhandは小さなLinuxの中で動きます。その追加に許可が必要です。" },
        { "Restart to carry on", "続けるには再起動してください" }, { "Windows finishes adding Linux as it restarts.", "Windowsは、再起動するときにLinuxの追加を終えます。" },
        { "Closedhand carries on by itself once you sign in again.", "サインインし直すと、Closedhandが続きを始めます。" },
        // What can go wrong
        { "Closedhand could not be added", "Closedhandを追加できませんでした" }, { "Closedhand could not be set up", "Closedhandをセットアップできませんでした" }, { "Closedhand could not start", "Closedhandを起動できませんでした" },
        { "Closedhand could not be removed", "Closedhandを削除できませんでした" },
        { "Closedhand is busy", "Closedhandは作業中です" }, { "Quit Closedhand from its icon by the clock, then try again.", "時計の横のアイコンからClosedhandを終了して、もう一度お試しください。" },
        { "This Windows is too old for Closedhand", "このWindowsではClosedhandを使えません" },
        { "Closedhand needs Windows 11, or Windows 10 with its updates.", "Closedhandには、Windows 11か、最新に更新したWindows 10が必要です。" }, { "Run Windows Update, then try again.", "Windows Updateを実行してから、もう一度お試しください。" },
        { "Not enough room", "空き容量が足りません" }, { "Closedhand needs about 12 GB free on {0} and it has {1}.", "Closedhandには{0}に約12 GBの空きが必要ですが、今は{1} GBです。" }, { "Make some room, then try again.", "空きを増やしてから、もう一度お試しください。" },
        { "Virtualization is turned off", "仮想化がオフになっています" },
        { "Closedhand runs in a small Linux on this PC, which needs virtualization.", "Closedhandは、このPCの中の小さなLinuxで動きます。それには仮想化が必要です。" },
        { "It is turned on in the PC's BIOS settings, which open as the PC starts.", "PCの起動時に開けるBIOS設定でオンにできます。" },
        { "Windows was not given permission", "Windowsに許可が与えられませんでした" }, { "Try again and choose Yes.", "もう一度試して、「はい」を選んでください。" },
        { "Windows could not add Linux", "WindowsにLinuxを追加できませんでした" }, { "Closedhand runs in a small Linux, and Windows could not add it.", "Closedhandは小さなLinuxの中で動きますが、Windowsがそれを追加できませんでした。" },
        { "Closedhand's Linux could not be made", "Closedhand用のLinuxを作成できませんでした" },
        { "The download stopped", "ダウンロードが止まりました" }, { "Check this PC's connection, then try again.", "ネットの接続を確認して、もう一度お試しください。" }, { "Closedhand carries on from where it stopped.", "止まったところから続きます。" },
        { "The download was damaged", "ダウンロードしたファイルが壊れていました" }, { "Try again.", "もう一度お試しください。" },
        { "Closedhand is not answering", "Closedhandが応答しません" }, { "The dashboard did not open.", "ダッシュボードが開きませんでした。" },
        { "Another program may be using port {0}.", "別のプログラムがポート{0}を使っているのかもしれません。" }, { "Restart the PC, then try again.", "PCを再起動してから、もう一度お試しください。" },
        { "The Closedhand already on this PC is still closing.", "このPCのClosedhandがまだ終了しきっていません。" }, { "Try again in a moment.", "少し待ってから、もう一度お試しください。" },
        { "Its Linux did not take its files.", "Closedhand用のLinuxにファイルを入れられませんでした。" }, { "Its engine did not start.", "Closedhandのエンジンが起動しませんでした。" },
        // Removing
        { "Remove Closedhand from this PC?", "このPCからClosedhandを削除しますか？" },
        { "This deletes everything Closedhand keeps here: your conversations, files and settings.", "ClosedhandがこのPCに保存しているもの（会話、ファイル、設定）がすべて削除されます。" }, { "It can't be undone.", "元には戻せません。" },
        { "Your Closedhand account stays.", "Closedhandのアカウントは残ります。" }, { "You can delete that at closedhand.com/account.", "アカウントはclosedhand.com/accountで削除できます。" },
        { "Removing Closedhand", "Closedhandを削除しています" }, { "This takes a moment.", "少し時間がかかります。" }, { "Closedhand is removed", "Closedhandを削除しました" }, { "Everything Closedhand kept on this PC is gone.", "このPCにClosedhandが保存していたものは、すべてなくなりました。" },
    };
    /// Those with a changing part, {0}, as something to look for.
    static readonly KeyValuePair<Regex, string>[] patterns = words.Where(w => w.Key.Contains("{0}"))
        .Select(w => new KeyValuePair<Regex, string>(new Regex("^" + Regex.Replace(Regex.Escape(w.Key), @"\\\{(\d)}", "(?<n$1>.+?)") + "$"), w.Value)).ToArray();

    public static string It(string said)
    {
        if (!Japanese || string.IsNullOrEmpty(said)) return said;
        return string.Join("\n\n", said.Split(new[] { "\n\n" }, System.StringSplitOptions.None).Select(Paragraph));
    }
    static string Paragraph(string said)
    {
        var whole = Find(said); if (whole != null) return whole;
        // Sentence by sentence; what Windows or Linux said stays as it came.
        var all = ""; var kept = false;
        foreach (var one in Regex.Split(said, @"(?<=[.!?…]) (?=\S)")) { var its = Find(one); all += (all != "" && (its == null || kept) ? " " : "") + (its ?? one); kept = its == null; }
        return all;
    }
    static string Find(string said)
    {
        string its;
        if (words.TryGetValue(said, out its)) return its;
        if (said.EndsWith(".") && words.TryGetValue(said.Substring(0, said.Length - 1), out its)) return its + "。";
        foreach (var p in patterns)
        {
            var m = p.Key.Match(said); if (!m.Success) continue;
            return Regex.Replace(p.Value, @"\{(\d)}", n => { var part = m.Groups["n" + n.Groups[1].Value].Value; return words.TryGetValue(part, out its) ? its : part; });
        }
        return null;
    }
}
