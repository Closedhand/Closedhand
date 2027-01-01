import AppKit
import Sparkle

/// Keeps Closedhand for Mac up to date with Sparkle. Once a day, or when the
/// menu's "Check for updates" is clicked, it looks at the newest release's
/// update feed (SUFeedURL in Info.plist), downloads an update (usually just
/// the difference from this version) and installs it as soon as Closedhand is
/// between replies, restarting itself. Nobody is asked: the data lives
/// outside the app and carries straight on. Each step shows in the menu's
/// update row (MenuView UpdateRow), not in a window of Sparkle's own. An
/// update installs only if it is signed with the key whose public half is
/// SUPublicEDKey.
@MainActor
final class Updater: NSObject, ObservableObject {
    static let shared = Updater()

    /// What the update row says.
    enum State: Equatable {
        case idle
        case checking
        case downloading(version: String, done: Double?)
        case preparing(version: String, done: Double)
        case waiting(version: String)
        case installing(version: String)
        case upToDate
        case failed
    }
    @Published fileprivate(set) var state: State = .idle

    private var updater: SPUUpdater?
    private let driver = MenuDriver()

    /// Whether this app follows Closedhand's updates. One someone built
    /// themselves has no feed (build.sh), so their changes stay.
    static let follows = Bundle.main.object(forInfoDictionaryKey: "SUFeedURL") != nil

    func start() {
        guard Updater.follows else { return }
        let u = SPUUpdater(hostBundle: .main, applicationBundle: .main, userDriver: driver, delegate: nil)
        do { try u.start() } catch { NSLog("Updates are off: \(error.localizedDescription)"); return }
        u.automaticallyChecksForUpdates = true
        // Every update goes through MenuDriver, which says yes to it, so the
        // row can show it downloading; a silent download showed nothing.
        u.automaticallyDownloadsUpdates = false
        updater = u
    }

    /// The row, clicked: look now. Between a check and the restart it does
    /// nothing, as the row says what is happening.
    func checkNow() {
        switch state {
        case .idle, .upToDate, .failed: break
        default: return
        }
        guard let u = updater, u.canCheckForUpdates else { return }
        u.checkForUpdates()
    }

    /// Set just before an update installs itself and restarts the app, so the
    /// restart stays quiet in the menu bar instead of showing that it is
    /// starting. Read once, at launch.
    fileprivate static let relaunchKey = "relaunchingAfterUpdate"
    func relaunchedAfterUpdate() -> Bool {
        let was = UserDefaults.standard.bool(forKey: Updater.relaunchKey)
        UserDefaults.standard.removeObject(forKey: Updater.relaunchKey)
        return was
    }

    /// "Up to date" stays a moment, then the row offers to look again.
    fileprivate func show(_ next: State) {
        state = next
        guard next == .upToDate else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
            if self?.state == .upToDate { self?.state = .idle }
        }
    }
}

/// Sparkle's steps, shown in the update row in place of its window, and
/// answered as Closedhand answers them: yes to every update, installed once
/// Closedhand is between replies (Supervisor.isIdle, asked now and then once
/// a minute).
@MainActor
private final class MenuDriver: NSObject, SPUUserDriver {
    private var version = ""
    private var expected: UInt64 = 0
    private var received: UInt64 = 0
    private var idleTimer: Timer?

    private func show(_ state: Updater.State) { Updater.shared.show(state) }

    private func whenFree(_ go: @escaping () -> Void) {
        idleTimer?.invalidate()
        show(.waiting(version: version))
        let attempt: () -> Void = { [weak self] in
            Supervisor.shared.isIdle { idle in
                guard idle, let self, self.idleTimer != nil else { return }
                self.idleTimer?.invalidate()
                self.idleTimer = nil
                self.show(.installing(version: self.version))
                UserDefaults.standard.set(true, forKey: Updater.relaunchKey)
                go()
            }
        }
        idleTimer = Timer.scheduledTimer(withTimeInterval: 60, repeats: true) { _ in
            Task { @MainActor in attempt() }
        }
        attempt()
    }

    func show(_ request: SPUUpdatePermissionRequest, reply: @escaping (SUUpdatePermissionResponse) -> Void) {
        reply(SUUpdatePermissionResponse(automaticUpdateChecks: true, sendSystemProfile: false))
    }

    func showUserInitiatedUpdateCheck(cancellation: @escaping () -> Void) {
        show(.checking)
    }

    func showUpdateFound(with appcastItem: SUAppcastItem, state: SPUUserUpdateState, reply: @escaping (SPUUserUpdateChoice) -> Void) {
        version = appcastItem.displayVersionString
        // Already downloaded and unpacked: it only waits to go in.
        if state.stage == .installing { whenFree { reply(.install) } } else { reply(.install) }
    }

    func showUpdateReleaseNotes(with downloadData: SPUDownloadData) {}
    func showUpdateReleaseNotesFailedToDownloadWithError(_ error: Error) {}

    func showUpdateNotFoundWithError(_ error: Error, acknowledgement: @escaping () -> Void) {
        acknowledgement()
        show(.upToDate)
    }

    func showUpdaterError(_ error: Error, acknowledgement: @escaping () -> Void) {
        NSLog("Update failed: \(error.localizedDescription)")
        idleTimer?.invalidate()
        idleTimer = nil
        acknowledgement()
        show(.failed)
    }

    func showDownloadInitiated(cancellation: @escaping () -> Void) {
        expected = 0
        received = 0
        show(.downloading(version: version, done: nil))
    }

    func showDownloadDidReceiveExpectedContentLength(_ expectedContentLength: UInt64) {
        expected = expectedContentLength
        received = 0
        show(.downloading(version: version, done: expected > 0 ? 0 : nil))
    }

    func showDownloadDidReceiveData(ofLength length: UInt64) {
        received += length
        guard expected > 0 else { return }
        show(.downloading(version: version, done: min(1, Double(received) / Double(expected))))
    }

    func showDownloadDidStartExtractingUpdate() {
        show(.preparing(version: version, done: 0))
    }

    func showExtractionReceivedProgress(_ progress: Double) {
        show(.preparing(version: version, done: progress))
    }

    func showReady(toInstallAndRelaunch reply: @escaping (SPUUserUpdateChoice) -> Void) {
        whenFree { reply(.install) }
    }

    func showInstallingUpdate(withApplicationTerminated applicationTerminated: Bool, retryTerminatingApplication: @escaping () -> Void) {
        show(.installing(version: version))
    }

    func showUpdateInstalledAndRelaunched(_ relaunched: Bool, acknowledgement: @escaping () -> Void) {
        acknowledgement()
    }

    func showUpdateInFocus() {}

    // The end of every check, whatever it found: what the row says about the
    // outcome ("Up to date", a failure) stays; anything mid-way is over.
    func dismissUpdateInstallation() {
        switch Updater.shared.state {
        case .upToDate, .failed: break
        default:
            idleTimer?.invalidate()
            idleTimer = nil
            show(.idle)
        }
    }
}
