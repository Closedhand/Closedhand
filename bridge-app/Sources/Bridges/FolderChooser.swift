import AppKit

/// Closedhand Code opens on a folder the person chooses here, in macOS's own
/// panel: choosing it is also what lets Closedhand open it. It floats over the
/// browser the button was pressed in.
@MainActor enum FolderChooser {
    private static var open: NSOpenPanel?

    /// The folder's path, or nil if they chose none within ten minutes. It
    /// starts in `from`, the project they have open, when there is one.
    static func choose(from: String? = nil) async -> String? {
        open?.cancel(nil)
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.message = "Choose your project\u{2019}s folder"
        panel.prompt = "Open"
        if let from { panel.directoryURL = URL(fileURLWithPath: from, isDirectory: true) }
        panel.level = .floating
        open = panel
        NSApp.activate(ignoringOtherApps: true)
        let answer = await withCheckedContinuation { (done: CheckedContinuation<NSApplication.ModalResponse, Never>) in
            panel.begin { done.resume(returning: $0) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 600) { [weak panel] in if panel?.isVisible == true { panel?.cancel(nil) } }
        }
        if open === panel { open = nil }
        return answer == .OK ? panel.url?.path : nil
    }
}
