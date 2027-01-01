import Foundation
import Combine
import ServiceManagement
import EventKit
import Contacts
import Security
import CoreGraphics
import ApplicationServices
import SystemConfiguration
import CryptoKit

@MainActor
class BridgeManager: ObservableObject {
    static let shared = BridgeManager()

    @Published var isConnected = false
    @Published var isPaired = false
    @Published var pairingCode = ""
    // Closedhand runs on the computer that owns it; by default that is this Mac.
    @Published var serverUrl = "ws://localhost:3000/bridge"
    /// The address in Settings is one Bridge won't use (allowedServerURL).
    @Published var serverRefused = false

    /// The addresses Bridge connects to: wss:// anywhere, plain ws:// only on
    /// this Mac. Over ws:// to another computer, anyone on the network in
    /// between could read the token and use this Mac.
    nonisolated static func allowedServerURL(_ text: String) -> URL? {
        guard let url = URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let scheme = url.scheme?.lowercased(), let host = url.host?.lowercased() else { return nil }
        if scheme == "wss" { return url }
        if scheme == "ws" && ["localhost", "127.0.0.1", "::1", "[::1]"].contains(host) { return url }
        return nil
    }

    // The handshake (webapp/bridge-handshake.js): a paired Mac does nothing
    // Closedhand asks, and sends no token, until the server has proved it
    // holds this Mac's pairing.
    static let protocolVersion = 2
    private var serverProven = false
    private var clientNonce = ""

    /// What the server keeps of the token (webapp/bridge-token.js), and so
    /// the key of its proof.
    nonisolated static func pairingKey(_ token: String) -> String {
        "sha256:" + SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Whether proof is the server's HMAC of both nonces under pairingKey(token).
    nonisolated static func serverProofValid(token: String, clientNonce: String, serverNonce: String, proof: String) -> Bool {
        guard clientNonce.count >= 32,
              serverNonce.range(of: "^[0-9a-f]{32,128}$", options: .regularExpression) != nil,
              proof.range(of: "^[0-9a-f]{64}$", options: .regularExpression) != nil else { return false }
        var code = Data()
        var index = proof.startIndex
        while index < proof.endIndex {
            let next = proof.index(index, offsetBy: 2)
            guard let byte = UInt8(proof[index..<next], radix: 16) else { return false }
            code.append(byte)
            index = next
        }
        let key = SymmetricKey(data: Data(pairingKey(token).utf8))
        let message = Data("closedhand-bridge-server\n\(clientNonce)\n\(serverNonce)".utf8)
        return HMAC<SHA256>.isValidAuthenticationCode(code, authenticating: message, using: key)
    }

    private static func randomHex(_ count: Int) -> String {
        var bytes = [UInt8](repeating: 0, count: count)
        guard SecRandomCopyBytes(kSecRandomDefault, count, &bytes) == errSecSuccess else {
            return (0..<count).map { _ in String(format: "%02x", UInt8.random(in: 0...255)) }.joined()
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }

    // Activity indicator — shows when the bot is actively using the computer
    @Published var isActive = false
    @Published var lastAction = ""
    private var activityTimer: Timer?

    // What Closedhand may use (AccessList in MenuBarView.swift), each kept as
    // it is changed. Reading what was kept changes them too, so nothing is
    // saved until all of it is read (loading): one saved halfway wrote the
    // defaults over choices not yet read. Reading for the person, on from the
    // start: their apps and the screen.
    private var loading = false
    private func keep() { if !loading { saveSettings() } }
    @Published var shareCalendar = true { didSet { keep() } }
    @Published var shareReminders = true { didSet { keep() } }
    @Published var shareContacts = true { didSet { keep() } }
    @Published var shareNotes = true { didSet { keep() } }
    // Messages: codes texted to the person, read while a site Closedhand
    // signs in to waits for one (MessagesBridge).
    @Published var shareMessages = false { didSet { keep() } }
    @Published var shareScreen = true { didSet { keep() } }
    // Acting for the person, off until they say yes to each: Use apps
    // (clicking, typing, the mouse and keyboard in any app; the old
    // "Computer Control", whose key it keeps), files, the browser, the terminal.
    @Published var unrestrictedMode = false { didSet { keep() } }
    // Terminal includes Files, as a command reaches the same files anyway:
    // Terminal going on turns Files on, and the menu keeps Files on while
    // Terminal is, so Files is never shown off while commands can read them.
    // After Terminal, Files stays on until the person turns it off.
    @Published var shareFiles = false { didSet { keep() } }
    @Published var shareShell = false { didSet { if shareShell && !shareFiles { shareFiles = true }; keep() } }
    @Published var shareBrowser = false { didSet { keep() } }
    @Published var keepAwake = false {
        didSet {
            Task { let _ = await SystemBridge.keepAwake(params: ["enable": keepAwake]) }
            saveSettings()
        }
    }

    @Published var launchAtLogin = false {
        didSet {
            if launchAtLogin {
                try? SMAppService.mainApp.register()
            } else {
                try? SMAppService.mainApp.unregister()
            }
            saveSettings()
        }
    }

    private var webSocket: URLSessionWebSocketTask?
    private var userId: String?
    private var bridgeToken: String?
    private var connectionId: UUID = UUID() // Track which connection the ping loop belongs to

    private let defaults = UserDefaults.standard

    init() {
        loadSettings()
        if isPaired {
            connect()
        }
        // A choice in the menu or a macOS permission can change at any time,
        // so what this Mac allows is looked at every few seconds and sent
        // when it differs (reportAccess).
        accessTimer = Timer.scheduledTimer(withTimeInterval: 5, repeats: true) { [weak self] _ in
            Task { @MainActor in self?.reportAccess() }
        }
    }

    // What this Mac lets Closedhand use, and its name, sent when it connects
    // and whenever any of it changes: the web chat shows it under its
    // computer icon (webapp/bridge-access.js has the same ten names).
    private var accessTimer: Timer?
    private var lastAccess = ""
    func reportAccess(force: Bool = false) {
        guard isConnected else { return }
        // Allowed by its switch and, where macOS has a say Closedhand can read
        // without a popup, by macOS too: a switch that is on while macOS says no
        // can't be used, so the web chat shows it as not allowed.
        let macOS = { (p: MacPermission) in p.state != .off }
        let allowed: [String: Bool] = [
            "calendar": shareCalendar && macOS(.calendar), "reminders": shareReminders && macOS(.reminders),
            "contacts": shareContacts && macOS(.contacts), "notes": shareNotes, "messages": shareMessages && macOS(.messages),
            "screen": shareScreen && macOS(.screen), "appControl": unrestrictedMode && macOS(.accessibility),
            "files": shareFiles, "browser": shareBrowser, "terminal": shareShell,
        ]
        let name = SCDynamicStoreCopyComputerName(nil, nil) as String? ?? ""
        let message: [String: Any] = ["type": "access", "device": name, "allowed": allowed]
        guard let data = try? JSONSerialization.data(withJSONObject: message, options: [.sortedKeys]),
              let text = String(data: data, encoding: .utf8) else { return }
        if !force && text == lastAccess { return }
        lastAccess = text
        sendJSON(message)
    }

    func loadSettings() {
        // Nothing saved yet means the first launch ever. Read before anything
        // below, since setting a value here saves them all.
        let firstLaunch = defaults.object(forKey: "serverUrl") == nil
        isPaired = defaults.bool(forKey: "isPaired")
        userId = defaults.string(forKey: "userId")
        // The token lives in the login Keychain, which macOS keeps encrypted.
        // A token from an earlier version, kept in the app's preferences,
        // moves there once and leaves the preferences.
        bridgeToken = BridgeManager.keychainToken()
        if bridgeToken == nil, let old = defaults.string(forKey: "bridgeToken"), BridgeManager.keepTokenInKeychain(old) {
            bridgeToken = old
        }
        if bridgeToken != nil { defaults.removeObject(forKey: "bridgeToken") }
        serverUrl = defaults.string(forKey: "serverUrl") ?? "ws://localhost:3000/bridge"
        loading = true
        defer { loading = false }
        // A Mac app's switch nobody has set starts as macOS has it, so turning
        // one on is the yes and brings macOS's own question. All started on,
        // each with what to do under it before anything was asked (2026-12-06).
        func kept(_ key: String, _ start: Bool) -> Bool { defaults.object(forKey: key) == nil ? start : defaults.bool(forKey: key) }
        shareCalendar = kept("shareCalendar", MacPermission.calendar.state == .allowed)
        shareReminders = kept("shareReminders", MacPermission.reminders.state == .allowed)
        shareContacts = kept("shareContacts", MacPermission.contacts.state == .allowed)
        shareScreen = kept("shareScreen", MacPermission.screen.state == .allowed)
        // Notes, which macOS answers about only by asking, starts off. So does
        // Messages: Full Disk Access, which it needs, covers far more, so
        // having it is no yes to Messages.
        shareNotes = kept("shareNotes", false)
        shareMessages = kept("shareMessages", false)
        unrestrictedMode = defaults.bool(forKey: "unrestrictedMode")
        shareFiles = defaults.bool(forKey: "shareFiles")
        shareShell = defaults.bool(forKey: "shareShell")
        shareBrowser = defaults.bool(forKey: "shareBrowser")
        // Before each had its own switch, files, browser and terminal sat on
        // by default under Computer Control, which was off: with it off, they
        // were never allowed, and now start off.
        let version = defaults.integer(forKey: "accessVersion")
        let switchesKept = version >= 2
        if !switchesKept && !unrestrictedMode { shareFiles = false; shareShell = false; shareBrowser = false }
        // Before a switch nobody had set started as macOS has it, Calendar,
        // Reminders, Contacts and the screen were saved on by default, and Use
        // apps kept the old Computer Control's on: on for people who never
        // turned them on (2026-12-10). Once, any of them on while macOS has not
        // allowed it is turned off. It never worked, so nothing in use is lost,
        // and turning it on again is the yes that brings macOS's question.
        if version < 3 && !firstLaunch {
            if shareCalendar && MacPermission.calendar.state != .allowed { shareCalendar = false }
            if shareReminders && MacPermission.reminders.state != .allowed { shareReminders = false }
            if shareContacts && MacPermission.contacts.state != .allowed { shareContacts = false }
            if shareScreen && MacPermission.screen.state != .allowed { shareScreen = false }
            if unrestrictedMode && MacPermission.accessibility.state != .allowed { unrestrictedMode = false }
        }
        keepAwake = defaults.bool(forKey: "keepAwake")
        // The app starts with the Mac by default from its first launch, so a
        // restart doesn't leave it off until someone opens it. Anyone already
        // using it keeps what they have, and switching it off is kept.
        if firstLaunch && SMAppService.mainApp.status != .enabled {
            try? SMAppService.mainApp.register()
        }
        launchAtLogin = SMAppService.mainApp.status == .enabled
        if version < 3 { loading = false; saveSettings() }
    }

    /// Bridge's own onboarding asks macOS for everything at once: each Mac
    /// app it asked about is then switched on as macOS answered (Notes, whose
    /// answer macOS gives only by asking again, as asked).
    func takeOnboardingAnswers() {
        shareCalendar = MacPermission.calendar.state == .allowed
        shareReminders = MacPermission.reminders.state == .allowed
        shareContacts = MacPermission.contacts.state == .allowed
        shareScreen = MacPermission.screen.state == .allowed
        shareNotes = true
    }

    func saveSettings() {
        defaults.set(isPaired, forKey: "isPaired")
        defaults.set(userId, forKey: "userId")
        if let token = bridgeToken {
            if BridgeManager.keepTokenInKeychain(token) { defaults.removeObject(forKey: "bridgeToken") }
            else { defaults.set(token, forKey: "bridgeToken") } // the Keychain refused it: kept where it was, tried again next save
        } else {
            BridgeManager.forgetKeychainToken()
            defaults.removeObject(forKey: "bridgeToken")
        }
        defaults.set(serverUrl, forKey: "serverUrl")
        defaults.set(shareCalendar, forKey: "shareCalendar")
        defaults.set(shareReminders, forKey: "shareReminders")
        defaults.set(shareContacts, forKey: "shareContacts")
        defaults.set(shareNotes, forKey: "shareNotes")
        defaults.set(shareMessages, forKey: "shareMessages")
        defaults.set(shareFiles, forKey: "shareFiles")
        defaults.set(shareShell, forKey: "shareShell")
        defaults.set(shareBrowser, forKey: "shareBrowser")
        defaults.set(unrestrictedMode, forKey: "unrestrictedMode")
        defaults.set(shareScreen, forKey: "shareScreen")
        defaults.set(3, forKey: "accessVersion")
        defaults.set(keepAwake, forKey: "keepAwake")
    }

    private static let tokenItem: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
                                                   kSecAttrService as String: "com.closedhand.bridge",
                                                   kSecAttrAccount as String: "bridgeToken"]

    private static func keychainToken() -> String? {
        var q = tokenItem
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: AnyObject?
        guard SecItemCopyMatching(q as CFDictionary, &out) == errSecSuccess, let data = out as? Data else { return nil }
        return String(data: data, encoding: .utf8)
    }

    @discardableResult
    private static func keepTokenInKeychain(_ token: String) -> Bool {
        let data = Data(token.utf8)
        var status = SecItemUpdate(tokenItem as CFDictionary, [kSecValueData as String: data] as CFDictionary)
        if status == errSecItemNotFound {
            var add = tokenItem
            add[kSecValueData as String] = data
            add[kSecAttrLabel as String] = "Closedhand Bridge token"
            status = SecItemAdd(add as CFDictionary, nil)
        }
        return status == errSecSuccess && keychainToken() == token
    }

    private static func forgetKeychainToken() {
        SecItemDelete(tokenItem as CFDictionary)
    }

    func startPairing() {
        // Generate a 6-char pairing code
        let chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"
        pairingCode = String((0..<6).map { _ in chars.randomElement()! })
        connect()
    }

    /// The desktop app's route in: it runs the server itself, on this Mac,
    /// and holds a token the server already trusts, so there is no code to
    /// type. Replaces whatever a previous Bridge pairing left in defaults.
    func adopt(serverUrl url: String, token: String, userId id: String) {
        disconnect()
        serverUrl = url
        bridgeToken = token
        userId = id
        isPaired = true
        pairingCode = ""
        saveSettings()
        connect()
    }

    func unpair() {
        // Tell server we're disconnecting so dashboard updates
        sendJSON(["type": "disconnect"])
        disconnect()
        isPaired = false
        userId = nil
        bridgeToken = nil
        pairingCode = ""
        saveSettings()
    }

    /// What an action uses, by the name its switch has in the menu.
    private static func kind(of action: String) -> String {
        switch action.split(separator: ".").first.map(String.init) ?? "" {
        case "calendar": return "Calendar"
        case "reminders": return "Reminders"
        case "contacts": return "Contacts"
        case "notes": return "Notes"
        case "messages": return "Messages"
        case "files": return "Files"
        case "shell": return "Terminal"
        case "browser": return "Browser"
        case "ax", "input": return "Apps"
        default: return action == "system.screenshot" ? "The screen" : "This Mac"
        }
    }

    private func setActive(action: String) {
        isActive = true
        lastAction = inMacLanguage(BridgeManager.kind(of: action))
        activityTimer?.invalidate()
    }

    private func clearActivityAfterDelay() {
        activityTimer?.invalidate()
        activityTimer = Timer.scheduledTimer(withTimeInterval: 2.0, repeats: false) { [weak self] _ in
            Task { @MainActor in
                self?.isActive = false
                self?.lastAction = ""
            }
        }
    }

    func connect() {
        guard let url = BridgeManager.allowedServerURL(serverUrl) else {
            serverRefused = true
            disconnect()
            return
        }
        serverRefused = false
        // One connection at a time. A connection closed or replaced here never
        // starts another (listenForMessages): reconnecting from each one ran
        // two side by side after the desktop app adopted the server again,
        // each taking the server's place from the other every two seconds,
        // and a request to the Mac in between failed.
        webSocket?.cancel(with: .goingAway, reason: nil)
        let session = URLSession(configuration: .default)
        let socket = session.webSocketTask(with: url)
        webSocket = socket
        socket.resume()
        // Don't set isConnected yet. Wait for server to confirm auth.

        // New connection ID so stale ping loops and listeners stop
        let thisConnectionId = UUID()
        connectionId = thisConnectionId

        // Paired: a hello, which the server must answer with its proof
        // ("challenge") before the token goes. Pairing: the code to type on
        // the dashboard.
        serverProven = false
        if isPaired {
            clientNonce = BridgeManager.randomHex(16)
            sendJSON(["type": "hello", "v": BridgeManager.protocolVersion, "userId": userId ?? "", "nonce": clientNonce])
        } else {
            sendJSON(["type": "pair", "v": BridgeManager.protocolVersion, "code": pairingCode])
        }

        // Start listening
        listenForMessages(on: socket, id: thisConnectionId)

        // Start keepalive pings every 15s
        startPing(forConnection: thisConnectionId)
    }

    private func startPing(forConnection id: UUID) {
        Task {
            while webSocket != nil && connectionId == id {
                try? await Task.sleep(for: .seconds(15))
                guard connectionId == id else { break }
                webSocket?.sendPing { error in
                    if let error {
                        print("Ping failed: \(error)")
                    }
                }
            }
        }
    }

    func disconnect() {
        connectionId = UUID() // closed on purpose: not reconnected
        webSocket?.cancel(with: .goingAway, reason: nil)
        webSocket = nil
        isConnected = false
        serverProven = false
    }

    /// A server that could not prove it holds this Mac's pairing: closed, the
    /// token kept, and tried again in a minute unless something else connects
    /// first.
    private func refuseServer() {
        disconnect()
        let id = connectionId
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(60))
            guard self.connectionId == id, self.isPaired else { return }
            self.connect()
        }
    }

    private func sendJSON(_ dict: [String: Any]) {
        guard let data = try? JSONSerialization.data(withJSONObject: dict),
              let str = String(data: data, encoding: .utf8) else { return }
        webSocket?.send(.string(str)) { error in
            if let error { print("WS send error: \(error)") }
        }
    }

    private func listenForMessages(on socket: URLSessionWebSocketTask, id: UUID) {
        socket.receive { [weak self] result in
            Task { @MainActor in
                // Only the connection in use is listened to and reconnected.
                guard let self, self.connectionId == id else { return }
                switch result {
                case .success(let message):
                    switch message {
                    case .string(let text):
                        self.handleMessage(text)
                    default:
                        break
                    }
                    self.listenForMessages(on: socket, id: id) // Continue listening
                case .failure(let error):
                    print("WS receive error: \(error)")
                    self.isConnected = false
                    // Reconnect quickly so pending requests can retry, unless
                    // a newer connection started meanwhile.
                    try? await Task.sleep(for: .seconds(2))
                    guard self.connectionId == id else { return }
                    self.connect()
                }
            }
        }
    }

    private func handleMessage(_ text: String) {
        guard let data = text.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let type = json["type"] as? String else { return }

        switch type {
        case "paired":
            // Server confirmed pairing: the server whose dashboard took the
            // code this Mac showed, and which made the token it sends.
            guard !isPaired else { return }
            serverProven = true
            isConnected = true
            isPaired = true
            userId = json["userId"] as? String
            bridgeToken = json["token"] as? String
            pairingCode = ""
            saveSettings()
            reportAccess(force: true)

        case "challenge":
            // The server's answer to the hello: proof that it holds this
            // Mac's pairing. Only then does the token go. A server that can't
            // prove it gets nothing, and is tried again in a minute.
            guard isPaired, !serverProven, let token = bridgeToken,
                  let nonce = json["nonce"] as? String, let proof = json["proof"] as? String,
                  BridgeManager.serverProofValid(token: token, clientNonce: clientNonce, serverNonce: nonce, proof: proof) else {
                print("[Bridge] The server could not prove it holds this Mac's pairing; not connecting")
                refuseServer()
                return
            }
            serverProven = true
            sendJSON(["type": "auth", "v": BridgeManager.protocolVersion, "token": token])

        case "request":
            // Server wants data: only a server that proved itself, once it
            // has accepted this Mac. Anything asked before is not done.
            guard serverProven, isConnected else {
                print("[Bridge] Ignored a request from a server that has not proved itself")
                return
            }
            let requestId = json["id"] as? String ?? ""
            let action = json["action"] as? String ?? ""
            // A person choosing a folder takes as long as they take, and
            // Closedhand is using nothing on this Mac meanwhile.
            if action == "folder.choose" {
                let from = (json["params"] as? [String: Any])?["from"] as? String
                Task { @MainActor in
                    let path = await FolderChooser.choose(from: from)
                    sendJSON(["type": "response", "id": requestId, "data": path.map { ["path": $0] } ?? [:]])
                }
                return
            }
            Task {
                setActive(action: action)
                // 30s timeout: if a permission prompt blocks, return error instead of hanging
                let response: Any = await withTaskGroup(of: Any.self) { group in
                    group.addTask {
                        await self.handleRequest(action: action, params: json["params"] as? [String: Any] ?? [:])
                    }
                    group.addTask {
                        try? await Task.sleep(nanoseconds: 90_000_000_000)
                        return ["error": "Bridge timed out (90s)."] as Any
                    }
                    let result = await group.next()!
                    group.cancelAll()
                    return result
                }
                sendJSON([
                    "type": "response",
                    "id": requestId,
                    "data": response,
                ])
                clearActivityAfterDelay()
            }

        case "authenticated":
            // Server confirmed reconnection, after proving itself.
            guard serverProven else { return }
            isConnected = true
            isPaired = true
            reportAccess(force: true)

        case "show_menu":
            // Setup's hello, in a browser on this Mac: the
            // menu opens where its switches are. Opening is all it does,
            // and only for a server that proved itself.
            guard serverProven, isConnected else { return }
            Task { @MainActor in MenuPanel.open() }

        case "error":
            // Server rejected our token (pairing was deleted)
            isConnected = false
            isPaired = false
            bridgeToken = nil
            userId = nil
            pairingCode = ""
            saveSettings()
            disconnect()

        case "waiting":
            // Server acknowledged pairing code, waiting for dashboard confirmation
            break

        default:
            break
        }
    }

    /// Try primary method, fall back to Accessibility API if it returns an error.
    /// Works for any action on any app, not just specific ones.
    private func withFallback(_ primary: () async -> Any, axApp: String? = nil, axAction: String = "", params: [String: Any] = [:]) async -> Any {
        let result = await primary()
        if let dict = result as? [String: Any], dict["error"] != nil, AccessibilityBridge.hasPermission() {
            if let app = axApp {
                print("[Bridge] Primary failed, trying Accessibility fallback for \(axAction) in \(app)")
                return await AccessibilityBridge.readUI(params: ["app": app, "depth": 5])
            }
        }
        return result
    }

    /// macOS's own permission an action needs, while its switch is on.
    /// Making an event drives the Calendar app (AppleScript), so only reading
    /// the calendar needs Calendars.
    private func needs(_ action: String) -> MacPermission? {
        if action == "system.screenshot" { return shareScreen ? .screen : nil }
        if action.hasPrefix("ax.") || action.hasPrefix("input.") || action == "shell.session_type_to" { return unrestrictedMode ? .accessibility : nil }
        switch action {
        case "calendar.list": return shareCalendar ? .calendar : nil
        case "reminders.list": return shareReminders ? .reminders : nil
        case "contacts.search", "contacts.list": return shareContacts ? .contacts : nil
        case "messages.codes", "messages.list", "messages.file": return shareMessages ? .messages : nil
        default: return nil
        }
    }

    private func handleRequest(action: String, params: [String: Any]) async -> Any {
        // A switch that is on while macOS says no: the task hears at once what
        // is off and what the person does (MacPermission.missing). Waiting for
        // System Settings ran past the request's time limit, so Closedhand only
        // ever heard "timed out". Never asked yet, a read answers the same way:
        // macOS asks only when the person acts (a switch, or setup below).
        if let permission = needs(action), permission.state != .allowed { return ["error": permission.missing] }
        switch action {
        case "permission.calendar":
            // Setup, once mail and calendar are connected and the person is
            // looking at it: setup first checks that macOS would ask, says so,
            // then asks, so the first sync includes this Mac's calendar. Only
            // if never asked. Their answer sets the menu's Calendar switch.
            let wouldAsk = MacPermission.calendar.state == .notAsked
            if params["check"] as? Bool == true { return ["wouldAsk": wouldAsk] }
            guard wouldAsk else { return ["asked": false] }
            let yes = (try? await EKEventStore().requestFullAccessToEvents()) ?? false
            await MainActor.run { shareCalendar = yes }
            return ["asked": true]
        case "calendar.list":
            guard shareCalendar else { return ["error": "Calendar is switched off in the Closedhand menu in the menu bar."] }
            return await CalendarBridge.listEvents(params: params)
        case "calendar.create":
            guard shareCalendar else { return ["error": "Calendar is switched off in the Closedhand menu in the menu bar."] }
            return await CalendarBridge.createEvent(params: params)
        case "reminders.list":
            guard shareReminders else { return ["error": "Reminders is switched off in the Closedhand menu in the menu bar."] }
            return await RemindersBridge.listReminders(params: params)
        case "contacts.search":
            guard shareContacts else { return ["error": "Contacts is switched off in the Closedhand menu in the menu bar."] }
            return await ContactsBridge.search(params: params)
        case "contacts.list":
            guard shareContacts else { return ["error": "Contacts is switched off in the Closedhand menu in the menu bar."] }
            return await ContactsBridge.list(params: params)
        case "notes.list":
            guard shareNotes else { return ["error": "Notes is switched off in the Closedhand menu in the menu bar."] }
            return await NotesBridge.listNotes(params: params)
        case "notes.read":
            guard shareNotes else { return ["error": "Notes is switched off in the Closedhand menu in the menu bar."] }
            return await NotesBridge.readNotes(params: params)
        case "messages.codes":
            guard shareMessages else { return ["error": "Messages is switched off in the Closedhand menu in the menu bar."] }
            return MessagesBridge.codes(params: params)
        case "messages.list":
            guard shareMessages else { return ["error": "Messages is switched off in the Closedhand menu in the menu bar."] }
            return MessagesBridge.list(params: params)
        case "messages.file":
            guard shareMessages else { return ["error": "Messages is switched off in the Closedhand menu in the menu bar."] }
            return MessagesBridge.file(params: params)

        // File system
        case "files.list":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.listFiles(params: params)
        case "files.read":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.readFile(params: params)
        case "files.write":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.writeFile(params: params)
        case "files.move":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.moveFile(params: params)
        case "files.delete":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.deleteFile(params: params)
        case "files.info":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.fileInfo(params: params)
        case "files.search":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.searchFiles(params: params)
        case "files.edit":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.editFile(params: params)
        case "files.grep":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.grepFiles(params: params)
        case "files.glob":
            guard shareFiles else { return ["error": "Files is switched off in the Closedhand menu in the menu bar."] }
            return await FileBridge.globFiles(params: params)

        // Shell
        case "shell.run":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.run(params: params)

        // Browser
        case "browser.active_tab":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await withFallback({ await BrowserBridge.activeTab(params: params) }, axApp: "Safari", axAction: "active_tab", params: params)
        case "browser.open_url":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.openURL(params: params)
        case "browser.page_content":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.pageContent(params: params)
        case "browser.read_pages":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await PageReader.read(params: params, useApps: unrestrictedMode)
        case "browser.list_tabs":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.listTabs(params: params)
        case "browser.execute_js":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.executeJS(params: params)
        case "browser.click":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.clickElement(params: params)
        case "browser.type":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.typeText(params: params)
        case "browser.switch_tab":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.switchTab(params: params)
        case "browser.close_tab":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.closeTab(params: params)
        case "browser.navigate":
            guard shareBrowser else { return ["error": "Browser is switched off in the Closedhand menu in the menu bar."] }
            return await BrowserBridge.navigate(params: params)

        // System
        case "system.info":
            return await SystemBridge.info(params: params)
        case "system.screenshot":
            guard shareScreen else { return ["error": "See the screen is switched off in the Closedhand menu in the menu bar."] }
            return await SystemBridge.screenshot(params: params)
        case "system.launch_app":
            // Opening an app is using it: the same switch as clicking and typing.
            guard unrestrictedMode else { return ["error": "Opening apps needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await SystemBridge.launchApp(params: params)
        case "system.clipboard_read":
            return await SystemBridge.clipboardRead(params: params)
        case "system.clipboard_write":
            guard unrestrictedMode else { return ["error": "Clipboard writing needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await SystemBridge.clipboardWrite(params: params)
        case "system.keep_awake":
            return await SystemBridge.keepAwake(params: params)

        // Accessibility (any app)
        case "ax.list_windows":
            guard unrestrictedMode else { return ["error": "Use apps is switched off in the Closedhand menu in the menu bar."] }
            return await AccessibilityBridge.listWindows(params: params)
        case "ax.focus_window":
            guard unrestrictedMode else { return ["error": "Use apps is switched off in the Closedhand menu in the menu bar."] }
            return await AccessibilityBridge.focusWindow(params: params)
        case "ax.read_ui":
            guard unrestrictedMode else { return ["error": "Use apps is switched off in the Closedhand menu in the menu bar."] }
            return await AccessibilityBridge.readUI(params: params)
        case "ax.click":
            guard unrestrictedMode else { return ["error": "Clicking UI elements needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await AccessibilityBridge.clickUI(params: params)
        case "ax.set_value":
            guard unrestrictedMode else { return ["error": "Setting UI values needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await AccessibilityBridge.setUIValue(params: params)

        // Persistent shell sessions (interactive CLI tools like python, node)
        case "shell.session_start":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionStart(params: params)
        case "shell.session_send":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionSend(params: params)
        case "shell.session_read":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionRead(params: params)
        case "shell.session_end":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionEnd(params: params)
        case "shell.session_list":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionList(params: params)
        case "shell.session_type_to":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            guard unrestrictedMode else { return ["error": "Typing into apps needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionTypeTo(params: params)
        case "shell.session_focus_terminal":
            guard shareShell else { return ["error": "Terminal is switched off in the Closedhand menu in the menu bar."] }
            return await ShellBridge.sessionFocusTerminal(params: params)

        // Raw input (mouse + keyboard) — visible to user, last resort
        case "input.mouse_move":
            guard unrestrictedMode else { return ["error": "Mouse control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.mouseMove(params: params)
        case "input.mouse_click":
            guard unrestrictedMode else { return ["error": "Mouse control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.mouseClick(params: params)
        case "input.mouse_drag":
            guard unrestrictedMode else { return ["error": "Mouse control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.mouseDrag(params: params)
        case "input.key_type":
            guard unrestrictedMode else { return ["error": "Keyboard control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.keyType(params: params)
        case "input.key_press":
            guard unrestrictedMode else { return ["error": "Keyboard control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.keyPress(params: params)
        case "input.key_combo":
            guard unrestrictedMode else { return ["error": "Keyboard control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.keyCombo(params: params)
        case "input.scroll":
            guard unrestrictedMode else { return ["error": "Scroll control needs Use apps, which is switched off in the Closedhand menu in the menu bar."] }
            return await InputBridge.scroll(params: params)

        default:
            return ["error": "Unknown action: \(action)"]
        }
    }
}
