import SwiftUI

struct MenuBarView: View {
    @StateObject private var bridge = BridgeManager.shared

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            // Header
            HStack(spacing: 8) {
                if let logoUrl = Logo.url,
                   let logoData = try? Data(contentsOf: logoUrl),
                   let nsImage = NSImage(data: logoData) {
                    Image(nsImage: nsImage)
                        .resizable()
                        .frame(width: 20, height: 20)
                        .opacity(0.9)
                }
                Text("Closedhand Bridge")
                    .font(.headline)
                Spacer()
                if bridge.isActive {
                    Image(systemName: "eye.fill")
                        .foregroundColor(.orange)
                        .font(.caption)
                        .symbolEffect(.pulse)
                } else {
                    Circle()
                        .fill(bridge.isConnected ? .green : .red)
                        .frame(width: 8, height: 8)
                }
            }

            // Activity banner
            if bridge.isActive {
                HStack(spacing: 4) {
                    Circle()
                        .fill(.orange)
                        .frame(width: 6, height: 6)
                    Text("Closedhand is using: \(bridge.lastAction)")
                        .font(.caption2)
                        .foregroundColor(.orange)
                }
            }

            Divider()

            // Pairing (when not paired)
            if !bridge.isPaired {
                if !bridge.pairingCode.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Enter this code on your dashboard:")
                            .font(.caption)
                            .foregroundColor(.secondary)
                        Text(bridge.pairingCode)
                            .font(.system(.title2, design: .monospaced))
                            .fontWeight(.bold)
                            .textSelection(.enabled)
                    }
                } else {
                    Button("Pair with Closedhand...") {
                        bridge.startPairing()
                    }
                }
            }

            // Main content (when paired)
            if bridge.isPaired {
                AccessList(bridge: bridge)

                Divider()

                // Utilities
                AppToggleRow(title: "Keep Mac awake", icon: "bolt.fill", isOn: $bridge.keepAwake)
                AppToggleRow(title: "Launch at login", icon: "sunrise.fill", isOn: $bridge.launchAtLogin)

                // Fix permissions link
                Button(action: {
                    if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Automation") {
                        NSWorkspace.shared.open(url)
                    }
                }) {
                    HStack(spacing: 6) {
                        Image(systemName: "gearshape.fill")
                            .font(.system(size: 10))
                        Text("Fix app permissions")
                            .font(.caption)
                    }
                    .foregroundColor(.secondary)
                }
                .buttonStyle(MenuRowStyle())
            }

            Divider()

            // Footer
            HStack {
                if bridge.isPaired {
                    Button("Disconnect") {
                        bridge.unpair()
                    }
                    .foregroundColor(.red)
                    .font(.caption)
                }
                Spacer()
                Button("Quit") {
                    NSApplication.shared.terminate(nil)
                }
                .font(.caption)
                .foregroundColor(.secondary)
            }
        }
        .padding(12)
        .frame(width: 260)
    }
}

// MARK: - Supporting types

/// Words in the language this Mac is in, from the app's own list
/// (desktop/Languages), or in English where it has none. A Text written with
/// its words finds them by itself; this is for words handed over in a String.
func inMacLanguage(_ english: String) -> String {
    Bundle.main.localizedString(forKey: english, value: english, table: nil)
}

/// What Closedhand may use on this Mac, one switch each, the same in
/// Closedhand for Mac's menu and Closedhand Bridge's. The title says this Mac
/// and the first group says Mac apps, so Calendar here reads as the Mac's
/// Calendar app, not a Google or Microsoft calendar; a line naming the
/// dashboard read as a dashboard on this Mac. Two groups: Mac apps it reads
/// and adds to, and Control, where it acts.
/// Turning a switch on asks macOS for its own permission there and then
/// (MacPermission): Calendar and the like with macOS's popup, the screen,
/// app control and Messages (Full Disk Access) by opening their page of
/// System Settings, Notes and a browser with "wants access to control" for
/// whichever is open, Files with the Desktop, Documents and Downloads
/// folders. A switch that is on while macOS hasn't allowed it says so under
/// itself, with a button that does the next step, until macOS allows it. The Control switches (Use apps, Browser,
/// Files, Terminal) go on the same way: turning one on is the yes, and macOS
/// asks its own question right after. A Cancel and Allow of the menu's own
/// before macOS's was one more press that told the person nothing new. As one
/// goes on, a line under it says for a moment what Closedhand can now do; a
/// tooltip for it read as an old web page. Terminal includes Files
/// (BridgeManager): turning Terminal on turns Files on, saying so under Files
/// when it was off, and asks about the folders too. Files stays on, greyed,
/// while Terminal is on, and is the person's own again once Terminal is off.
/// A press on it greyed says why, under it, rather than nothing.
struct AccessList: View {
    @ObservedObject var bridge: BridgeManager
    @State private var states: [MacPermission: MacPermission.State] = [:]
    // A line under a Control switch for a moment, as it changes.
    @State private var said: [Control: String] = [:]
    // Messages not set up on this Mac, said under the switch (messagesNote).
    @State private var messagesSaid: String?
    // Texts that aren't iMessages not reaching this Mac: a tip, not a fault,
    // so it sits behind an i beside the name rather than a line under it.
    @State private var textsTip: String?
    // What macOS allows is read again each second while the menu is open, so a
    // line goes the moment the person turns the app on in System Settings.
    private let tick = Timer.publish(every: 1, on: .main, in: .common).autoconnect()

    enum Control {
        case appControl, files, browser, terminal
        var now: String {
            switch self {
            case .appControl: return "Closedhand can now click and type."
            case .files: return "Closedhand can now use your files."
            case .browser: return "Closedhand can now use your browser."
            case .terminal: return "Closedhand can now run commands."
            }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            SectionLabel(text: "What Closedhand can use on this Mac")
            GroupLabel(text: "Mac apps")
            macApp("Calendar", icon: "calendar", $bridge.shareCalendar, .calendar)
            macApp("Reminders", icon: "checklist", $bridge.shareReminders, .reminders)
            macApp("Contacts", icon: "person.2.fill", $bridge.shareContacts, .contacts)
            AppToggleRow(title: "Notes", icon: "note.text", isOn: Binding(get: { bridge.shareNotes }, set: { on in
                bridge.shareNotes = on
                if on { MacPermission.askToControl(["com.apple.Notes"], opening: true) }
            }))
            macApp("Messages", icon: "message.fill", $bridge.shareMessages, .messages, info: textsTip)
            messagesNote
            GroupLabel(text: "Control")
            macApp("See the screen", icon: "eye.fill", $bridge.shareScreen, .screen)
            control("Use apps", icon: "hand.tap.fill", .appControl)
            control("Browser", icon: "safari.fill", .browser)
            control("Files", icon: "folder.fill", .files)
            control("Terminal", icon: "terminal.fill", .terminal)
        }
        .animation(.easeOut(duration: 0.2), value: states)
        .animation(.easeOut(duration: 0.3), value: said)
        .onAppear { refresh(); readMessages() }
        .onReceive(tick) { _ in refresh() }
        .onChange(of: bridge.shareMessages) { _, _ in readMessages() }
        .onChange(of: states[.messages]) { _, _ in readMessages() }
    }

    private func refresh() {
        var now: [MacPermission: MacPermission.State] = [:]
        for p in MacPermission.allCases { now[p] = p.state }
        if now != states { states = now }
    }

    /// A switch whose macOS permission is asked for as it goes on, with the
    /// line under it while macOS hasn't allowed it.
    @ViewBuilder
    private func macApp(_ title: String, icon: String, _ isOn: Binding<Bool>, _ permission: MacPermission, info: String? = nil) -> some View {
        AppToggleRow(title: title, icon: icon, isOn: Binding(get: { isOn.wrappedValue }, set: { on in
            isOn.wrappedValue = on
            if on { permission.ask() }
        }), info: info)
        hint(permission, on: isOn.wrappedValue)
    }

    /// Under Messages, once macOS allows it: Messages not set up on this Mac,
    /// with the button that opens it. Read when the menu opens and when the
    /// switch goes on, never each second.
    @ViewBuilder
    private var messagesNote: some View {
        if bridge.shareMessages, states[.messages] == .allowed, let note = messagesSaid {
            VStack(alignment: .leading, spacing: 5) {
                Text(inMacLanguage(note))
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button("Open Messages") { NSWorkspace.shared.open(URL(fileURLWithPath: "/System/Applications/Messages.app")) }
                    .controlSize(.small)
            }
            .padding(.leading, 22)
            .padding(.bottom, 6)
            .transition(.opacity)
        }
    }

    private func readMessages() {
        guard bridge.shareMessages, MacPermission.messages.state == .allowed else { messagesSaid = nil; textsTip = nil; return }
        let setUp = MessagesBridge.setUp
        messagesSaid = setUp ? nil : "Messages isn't set up on this Mac yet. Sign in to Messages to bring your iMessages here."
        textsTip = setUp && !MessagesBridge.getsTexts ? "For non-iMessage text sync, turn on Text Message Forwarding on your iPhone settings." : nil
    }

    /// Under a switch that is on while macOS hasn't allowed it: what to do,
    /// and a button that does the next step (macOS's popup, or the page of
    /// System Settings).
    @ViewBuilder
    private func hint(_ permission: MacPermission, on: Bool) -> some View {
        if on, let state = states[permission], state != .allowed {
            let said = permission.hint
            VStack(alignment: .leading, spacing: 5) {
                Text(said.text)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(said.button) { permission.ask() }
                    .controlSize(.small)
            }
            .padding(.leading, 22)
            .padding(.bottom, 6)
            .transition(.opacity)
        }
    }

    /// A Control switch: on asks macOS at once for what it needs, off is at
    /// once. Use apps shows its line about Accessibility instead while macOS
    /// hasn't allowed it, as that one says what to do next.
    @ViewBuilder
    private func control(_ title: String, icon: String, _ kind: Control) -> some View {
        let greyed = kind == .files && bridge.shareShell
        AppToggleRow(title: title, icon: icon, isOn: Binding(get: { value(kind) }, set: { on in
            let files = bridge.shareFiles
            set(kind, on)
            if on {
                askMacOS(kind)
                if kind != .appControl || states[.accessibility] == .allowed { say(kind.now, under: kind) }
                if kind == .terminal && !files { say("Turned on with Terminal.", under: .files) }
            }
        }))
        .disabled(greyed)
        .overlay {
            if greyed { Color.clear.contentShape(Rectangle()).onTapGesture { say("Terminal needs Files on.", under: .files) } }
        }
        if let line = said[kind] {
            Text(inMacLanguage(line))
                .font(.caption)
                .foregroundColor(.secondary)
                .padding(.leading, 22)
                .padding(.bottom, 6)
                .transition(.opacity)
        }
        if kind == .appControl { hint(.accessibility, on: value(kind)) }
    }

    /// The line goes after a few seconds, unless another took its place.
    private func say(_ line: String, under kind: Control) {
        said[kind] = line
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            if said[kind] == line { said[kind] = nil }
        }
    }

    private func askMacOS(_ kind: Control) {
        switch kind {
        case .appControl: MacPermission.accessibility.ask()
        case .files: MacPermission.askForFolders()
        case .browser: MacPermission.askToControl(["com.google.Chrome", "com.apple.Safari"])
        case .terminal:
            MacPermission.askToControl(["com.apple.Terminal"], opening: true)
            MacPermission.askForFolders()
        }
    }

    private func value(_ kind: Control) -> Bool {
        switch kind {
        case .appControl: return bridge.unrestrictedMode
        case .files: return bridge.shareFiles
        case .browser: return bridge.shareBrowser
        case .terminal: return bridge.shareShell
        }
    }
    private func set(_ kind: Control, _ on: Bool) {
        switch kind {
        case .appControl: bridge.unrestrictedMode = on
        case .files: bridge.shareFiles = on
        case .browser: bridge.shareBrowser = on
        case .terminal: bridge.shareShell = on
        }
    }
}

/// A group within a section ("Apps", "Control"): quieter than the section's
/// own name.
struct GroupLabel: View {
    let text: String
    var body: some View {
        Text(inMacLanguage(text))
            .font(.caption2)
            .foregroundColor(.secondary)
            .padding(.top, 6)
    }
}

struct SectionLabel: View {
    let text: String
    var body: some View {
        Text(inMacLanguage(text))
            .font(.system(size: 11, weight: .semibold))
            .foregroundColor(.secondary)
            .padding(.top, 2)
    }
}

struct AppToggleRow: View {
    let title: String
    let icon: String
    @Binding var isOn: Bool
    var tint: Color = .green
    // A tip about this switch, behind an i beside its name while it is on.
    var info: String? = nil

    var body: some View {
        HStack(spacing: 6) {
            // Plain colours, not the menu's see-through ones: over its
            // material in dark mode every name read as greyed out, as if the
            // switches that were off could not be turned on (2026-12-10).
            Image(systemName: icon)
                .font(.system(size: 12))
                .frame(width: 16)
                .foregroundColor(isOn ? tint : Color(nsColor: .secondaryLabelColor))
            Text(inMacLanguage(title))
                .font(.subheadline)
                .foregroundColor(Color(nsColor: .textColor))
            if isOn, let info { InfoTip(text: info) }
            Spacer()
            Toggle("", isOn: $isOn)
                .toggleStyle(.switch)
                .controlSize(.small)
                .tint(tint)
                .labelsHidden()
        }
        .frame(height: 24)
    }
}

/// An i that says a tip in a small popover when clicked, as System
/// Settings' do, and stays until the next click elsewhere. It brightens under
/// the pointer, as every press in the menu does; no hover tag, which read as
/// an old web page.
struct InfoTip: View {
    let text: String
    @State private var shown = false
    @State private var hovering = false

    var body: some View {
        Button { shown.toggle() } label: {
            Image(systemName: "info.circle")
                .font(.system(size: 11))
                .foregroundColor(Color(nsColor: hovering || shown ? .labelColor : .secondaryLabelColor))
        }
        .buttonStyle(.borderless)
        .onHover { hovering = $0 }
        .popover(isPresented: $shown, arrowEdge: .bottom) {
            Text(inMacLanguage(text))
                .font(.caption)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: 220, alignment: .leading)
                .padding(10)
        }
    }
}

/// A row of the menu that does something when clicked lights up under the
/// pointer, as a Mac menu's items do. Plain, "Open Closedhand" and "Check for
/// updates" looked like labels: nothing changed with the pointer on them.
/// Its text stays in line with the rows around it.
struct MenuRowStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { Row(configuration: configuration) }

    private struct Row: View {
        let configuration: ButtonStyle.Configuration
        @State private var hovering = false
        @Environment(\.isEnabled) private var enabled

        var body: some View {
            let shade = !enabled ? 0 : configuration.isPressed ? 0.16 : hovering ? 0.09 : 0
            configuration.label
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 3).padding(.horizontal, 6)
                .background(RoundedRectangle(cornerRadius: 5).fill(Color.primary.opacity(shade)))
                .padding(.vertical, -3).padding(.horizontal, -6)
                .contentShape(Rectangle())
                .onHover { hovering = $0 }
        }
    }
}
