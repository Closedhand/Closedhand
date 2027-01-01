import SwiftUI
import AppKit

/// The menu: the name with how Closedhand is beside it (a dot and a word,
/// with a line under them only when a part is not running, saying which and
/// what happens next), the way in as its one plain action, what Closedhand
/// may use on this Mac (Mac access, the switches shared with Closedhand
/// Bridge), then the ways in and out. Five "Running" rows for its parts read
/// as data nobody acts on, and a whole line to say all is well was one more.
struct MenuView: View {
    @ObservedObject private var stack = Supervisor.shared
    @ObservedObject private var bridge = BridgeManager.shared

    var body: some View {
        let now = MenuStatus.of(database: stack.database, bot: stack.bot, web: stack.web, agent: stack.agent, macAccess: bridge.isConnected)
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                if let url = Logo.url, let img = NSImage(contentsOf: url) {
                    Image(nsImage: img).resizable().frame(width: 20, height: 20).opacity(0.9)
                }
                Text("Closedhand").font(.headline)
                Spacer()
                if bridge.isActive {
                    Image(systemName: "eye.fill").foregroundColor(.orange).font(.caption).symbolEffect(.pulse)
                }
                StatusDot(colour: now.colour)
                Text(inMacLanguage(now.word)).font(.caption).foregroundColor(.secondary)
            }
            .accessibilityElement(children: .combine)

            if bridge.isActive {
                HStack(spacing: 4) {
                    Circle().fill(.orange).frame(width: 6, height: 6)
                    Text("Closedhand is using: \(bridge.lastAction)").font(.caption2).foregroundColor(.orange)
                }
            }

            if let line = now.line {
                Text(inMacLanguage(line)).font(.caption).foregroundColor(now.colour == .red ? .red : .secondary).fixedSize(horizontal: false, vertical: true)
            }

            // The one thing to do from here, so it reads as one: bolder than
            // the rows under it, with the arrow of a page that opens.
            Button(action: { stack.openDashboard() }) {
                HStack(spacing: 6) {
                    Text("Open Closedhand").font(.system(size: 13, weight: .semibold))
                    Spacer()
                    Image(systemName: "arrow.up.right").font(.system(size: 11, weight: .semibold)).foregroundColor(.secondary)
                }
                .padding(.vertical, 2)
            }
            .buttonStyle(MenuRowStyle())
            .disabled(stack.web != .running)

            Divider()

            AccessList(bridge: bridge)

            Divider()

            AppToggleRow(title: "Keep Mac awake", icon: "bolt.fill", isOn: $bridge.keepAwake)
            AppToggleRow(title: "Launch at login", icon: "sunrise.fill", isOn: $bridge.launchAtLogin)

            // This menu is where Mac access is set up: turning a switch on asks
            // macOS for its permission there and then, and a switch macOS
            // hasn't allowed says what to do under itself (AccessList). Logs
            // are offered where they help, when Closedhand could not start
            // (StartingWindow).
            if Updater.follows { UpdateRow() }

            Divider()

            HStack {
                Spacer()
                Button("Quit Closedhand") { NSApp.terminate(nil) }
                    .font(.caption).foregroundColor(.secondary).keyboardShortcut("q")
            }
        }
        .padding(12)
        .frame(width: 270)
    }
}

/// How Closedhand is, beside its name at the top of the menu: green and
/// "Running" when every part runs, and nothing more to read; otherwise the
/// first part that does not, with a line in plain words saying what happens
/// next. A part that stops starts again by itself (Supervisor launch); a
/// database that could not start at all waits for Closedhand to be opened
/// again.
struct MenuStatus: Equatable {
    let word: String
    let line: String?
    let colour: Color

    static func of(database: ServiceState, bot: ServiceState, web: ServiceState, agent: ServiceState, macAccess: Bool) -> MenuStatus {
        if case .failed = database { return MenuStatus(word: "Stopped", line: "Closedhand could not start. Quit and open it again.", colour: .red) }
        if database != .running { return MenuStatus(word: "Starting", line: nil, colour: .orange) }
        let parts: [(String, ServiceState)] = [("Closedhand", bot), ("The dashboard", web), ("The sandbox computer", agent)]
        for (name, state) in parts {
            switch state {
            case .running: continue
            case .failed: return MenuStatus(word: "Restarting", line: "\(name) stopped and is starting again by itself.", colour: .orange)
            case .starting, .stopped: return MenuStatus(word: "Starting", line: name == "Closedhand" ? nil : "\(name) is starting.", colour: .orange)
            }
        }
        if !macAccess { return MenuStatus(word: "Running", line: "Mac access is connecting.", colour: .orange) }
        return MenuStatus(word: "Running", line: nil, colour: .green)
    }
}

/// The dot beside how Closedhand is: lit softly in its colour, and one ring
/// out from it as the menu opens and whenever it changes, never on a loop.
struct StatusDot: View {
    let colour: Color
    @State private var ring = false

    var body: some View {
        Circle().fill(colour).frame(width: 7, height: 7)
            .shadow(color: colour.opacity(0.75), radius: 3)
            .background(Circle().stroke(colour, lineWidth: 1.5).scaleEffect(ring ? 2.8 : 1).opacity(ring ? 0 : 0.6))
            .onAppear(perform: pulse)
            .onChange(of: colour) { pulse() }
    }

    private func pulse() {
        ring = false
        withAnimation(.easeOut(duration: 1.1).delay(0.15)) { ring = true }
    }
}

/// "Check for updates", which becomes the update as it happens: checking,
/// downloading with a line that fills as it arrives, waiting for Closedhand
/// to be between replies, installing (Updater.swift). The daily check shows
/// here the same way as a click.
struct UpdateRow: View {
    @ObservedObject private var updater = Updater.shared

    var body: some View {
        let (icon, words, done) = UpdateRow.says(updater.state)
        Button(action: { updater.checkNow() }) {
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 5) { Image(systemName: icon).font(.system(size: 10)); Text(inMacLanguage(words)).font(.caption) }
                    .foregroundColor(updater.state == .failed ? .red : .secondary)
                if let done {
                    GeometryReader { box in
                        ZStack(alignment: .leading) {
                            Capsule().fill(Color.primary.opacity(0.12))
                            Capsule().fill(Color.primary.opacity(0.45)).frame(width: box.size.width * done)
                        }
                    }
                    .frame(height: 2)
                    .padding(.leading, 15)
                    .animation(.easeOut(duration: 0.25), value: done)
                }
            }
        }
        .buttonStyle(MenuRowStyle())
    }

    /// The icon, the words and how far along, for each step.
    static func says(_ state: Updater.State) -> (String, String, Double?) {
        switch state {
        case .idle: return ("arrow.down.circle", "Check for updates", nil)
        case .checking: return ("arrow.down.circle", "Checking for updates…", nil)
        case .downloading(let v, let done): return ("arrow.down.circle", String(localized: "Downloading \(v)"), done ?? 0)
        case .preparing(let v, let done): return ("arrow.down.circle", String(localized: "Preparing \(v)"), done)
        case .waiting(let v): return ("arrow.down.circle", String(localized: "\(v) installs when Closedhand is free"), 1)
        case .installing(let v): return ("arrow.down.circle", String(localized: "Installing \(v)…"), 1)
        case .upToDate: return ("checkmark.circle", "Up to date", nil)
        case .failed: return ("exclamationmark.circle", "Couldn't update. Try again", nil)
        }
    }
}
