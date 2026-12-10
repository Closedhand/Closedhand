import AppKit
import ApplicationServices
import Contacts
import CoreGraphics
import EventKit

/// macOS's own permission behind a switch in the menu. Each is checked
/// without a popup (state), and asked for the moment its switch is turned on
/// (ask), so whatever macOS shows comes when the person expects it, with a
/// line in the menu saying what to do. A task that needs one macOS hasn't
/// given answers at once with what to do (missing), never by opening System
/// Settings unexplained and waiting, which ran past the request's time limit
/// and read as "timed out".
enum MacPermission: String, CaseIterable {
    case calendar, reminders, contacts, messages, screen, accessibility

    enum State { case allowed, notAsked, off }

    /// Where it stands, without a popup. macOS can't say whether it was ever
    /// asked about the screen, app control or Full Disk Access, so those are
    /// just allowed or off.
    var state: State {
        switch self {
        case .calendar: return MacPermission.events(EKEventStore.authorizationStatus(for: .event))
        case .reminders: return MacPermission.events(EKEventStore.authorizationStatus(for: .reminder))
        case .contacts:
            switch CNContactStore.authorizationStatus(for: .contacts) {
            case .authorized: return .allowed
            case .notDetermined: return .notAsked
            default: return .off
            }
        case .messages: return MessagesBridge.readable ? .allowed : .off
        case .screen: return CGPreflightScreenCaptureAccess() ? .allowed : .off
        case .accessibility: return AXIsProcessTrusted() ? .allowed : .off
        }
    }

    private static func events(_ status: EKAuthorizationStatus) -> State {
        switch status {
        case .fullAccess: return .allowed
        case .notDetermined: return .notAsked
        default: return .off
        }
    }

    /// The page of System Settings, under Privacy & Security, where it is
    /// turned on, by the name macOS shows.
    var page: String {
        switch self {
        case .calendar: return "Calendars"
        case .reminders: return "Reminders"
        case .contacts: return "Contacts"
        case .messages: return "Full Disk Access"
        case .screen: return "Screen & System Audio Recording"
        case .accessibility: return "Accessibility"
        }
    }

    private var settingsURL: URL {
        let anchor: String
        switch self {
        case .calendar: anchor = "Privacy_Calendars"
        case .reminders: anchor = "Privacy_Reminders"
        case .contacts: anchor = "Privacy_Contacts"
        case .messages: anchor = "Privacy_AllFiles"
        case .screen: anchor = "Privacy_ScreenCapture"
        case .accessibility: anchor = "Privacy_Accessibility"
        }
        return URL(string: "x-apple.systempreferences:com.apple.preference.security?\(anchor)")!
    }

    /// The app's own name as macOS lists it: Closedhand, or Closedhand Bridge.
    static var appName: String {
        (Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String)
            ?? (Bundle.main.object(forInfoDictionaryKey: "CFBundleName") as? String) ?? "Closedhand"
    }

    /// What the menu says under a switch that is on while macOS hasn't
    /// allowed it, and the button that does something about it.
    var hint: (text: String, button: String) {
        let app = MacPermission.appName
        switch (self, state) {
        case (.screen, _):
            return ("Turn on \(app) under \(page) in System Settings. If macOS offers Quit & Reopen, choose it.", "Open System Settings")
        case (.accessibility, _):
            return ("Turn on \(app) under \(page) in System Settings.", "Open System Settings")
        // Full Disk Access lists only apps added to it, and reads as more than
        // it is used for, so the line says what it is for and how to add one.
        case (.messages, _):
            return ("To read codes texted to you, turn on \(app) under \(page) in System Settings. Not listed there? Add \(app) with +. If macOS offers Quit & Reopen, choose it.", "Open System Settings")
        case (_, .notAsked):
            return ("macOS asks once before \(app) can use this.", "Ask now")
        default:
            return ("Turn on \(app) under \(page) in System Settings.", "Open System Settings")
        }
    }

    /// Asks for it now. Calendar, Reminders and Contacts never asked show
    /// macOS's own popup, with the words in Info.plist, and the menu stays
    /// open while it waits. Otherwise macOS won't ask again, so the right
    /// page of System Settings opens. For the screen and app control
    /// the request first puts the app in macOS's list there, so the person
    /// finds it to turn on, never has to add it. Full Disk Access has no
    /// request: its page opens, and the line under the switch says to add the
    /// app with + when it isn't there.
    func ask() {
        switch self {
        case .calendar, .reminders, .contacts:
            guard state == .notAsked else { openSettings(); return }
            MenuPanel.hold()
            Task {
                switch self {
                case .calendar: _ = try? await EKEventStore().requestFullAccessToEvents()
                case .reminders: _ = try? await EKEventStore().requestFullAccessToReminders()
                default: _ = try? await CNContactStore().requestAccess(for: .contacts)
                }
                MenuPanel.release()
            }
        case .screen:
            guard state != .allowed else { return }
            _ = CGRequestScreenCaptureAccess()
            openSettings()
        case .messages:
            guard state != .allowed else { return }
            openSettings()
        case .accessibility:
            guard state != .allowed else { return }
            _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
            openSettings()
        }
    }

    func openSettings() {
        NSWorkspace.shared.open(settingsURL)
    }

    /// A task's answer when macOS hasn't allowed it: what is off and what the
    /// person does, for Closedhand to say in the chat. Nothing was tried.
    var missing: String {
        let app = MacPermission.appName
        let what: String
        switch self {
        case .calendar: what = "read the Mac's calendar"
        case .reminders: what = "read the Mac's reminders"
        case .contacts: what = "read the Mac's contacts"
        case .messages: what = "read texts in Messages"
        case .screen: what = "see the screen"
        case .accessibility: what = "use apps on this Mac"
        }
        // Never asked: macOS asks when the person says so in the menu (its
        // switch, or Ask now under it, as hint says), never mid-task.
        if state == .notAsked {
            return "\(app) can't \(what) yet: macOS hasn't asked the person. Nothing was tried. The person presses Ask now under it in \(app)'s menu in the menu bar, and macOS asks once."
        }
        return "macOS hasn't allowed \(app) to \(what): \(page) is off for \(app) in System Settings, Privacy & Security. Nothing was tried. The person can turn it on from \(app)'s menu in the menu bar, where a button opens that page."
    }

    /// Asks made together (Terminal, then its folders) go one after another,
    /// so macOS shows one popup at a time.
    private static let inTurn = DispatchQueue(label: "macOS asks", qos: .userInitiated)

    /// Asks macOS to let this app control another (Notes, a browser): macOS's
    /// "wants access to control" popup, now rather than in the middle of a
    /// task. macOS can only ask about an app that is running. opening: the
    /// switch is for that very app (Notes, Terminal), so one not open is opened
    /// hidden to be asked about and closed again after; without it (browsers),
    /// one not open may be one they never use, and is asked about the first
    /// time it's used. One popup at a time, off the main thread, as macOS waits
    /// there for each answer, with the menu open throughout.
    static func askToControl(_ bundleIDs: [String], opening: Bool = false) {
        let running = Set(NSWorkspace.shared.runningApplications.compactMap { $0.bundleIdentifier })
        let asking = opening ? bundleIDs : bundleIDs.filter(running.contains)
        guard !asking.isEmpty else { return }
        MenuPanel.hold()
        inTurn.async {
            for id in asking {
                let opened = running.contains(id) ? nil : openHidden(id)
                if !running.contains(id) && opened == nil { continue }
                let target = NSAppleEventDescriptor(bundleIdentifier: id)
                _ = AEDeterminePermissionToAutomateTarget(target.aeDesc, AEEventClass(typeWildCard), AEEventID(typeWildCard), true)
                opened?.terminate()
            }
            MenuPanel.release()
        }
    }

    /// An app opened hidden, without coming forward, once it can be asked
    /// about (up to 5 s). nil when it isn't on this Mac or didn't start.
    private static func openHidden(_ id: String) -> NSRunningApplication? {
        guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: id) else { return nil }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        config.hides = true
        NSWorkspace.shared.openApplication(at: url, configuration: config, completionHandler: nil)
        for _ in 0..<50 {
            if let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first, app.isFinishedLaunching { return app }
            Thread.sleep(forTimeInterval: 0.1)
        }
        return nil
    }

    /// Files: macOS asks about the Desktop, Documents and Downloads folders the
    /// first time each is opened, so each is opened now, once, with the menu
    /// open throughout.
    static func askForFolders() {
        MenuPanel.hold()
        inTurn.async {
            let home = FileManager.default.homeDirectoryForCurrentUser
            for folder in ["Desktop", "Documents", "Downloads"] {
                _ = try? FileManager.default.contentsOfDirectory(atPath: home.appendingPathComponent(folder).path)
            }
            MenuPanel.release()
        }
    }
}
