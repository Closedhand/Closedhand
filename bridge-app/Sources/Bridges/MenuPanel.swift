import AppKit
import ObjectiveC

/// Keeps the menu's panel open while the person answers macOS's own
/// permission popup. The panel closes on a click in another app, and
/// answering the popup (Allow, Don't Allow) is one, so the person never saw
/// the switch take the answer. SwiftUI hears those clicks through NSEvent's
/// global monitor; while a popup waits, a click on it isn't passed on, and
/// the panel stays as it is. A click anywhere else closes it as always, so a
/// popup that slips out of sight never leaves the panel stuck open. If
/// SwiftUI ever closes it some other way, it just closes as it always did.
enum MenuPanel {
    /// Popups asked for and not yet answered. Read and changed on the main thread.
    fileprivate static var waiting = 0
    /// The windows on screen as the asking began: macOS's popup is one that isn't.
    private static var before: Set<Int> = []

    /// At launch, before the panel first opens and starts listening.
    static func install() { _ = installed }

    private static let installed: Void = {
        let meta: AnyClass = object_getClass(NSEvent.self)!
        guard let global = class_getClassMethod(meta, #selector(NSEvent.addGlobalMonitorForEvents(matching:handler:))),
              let held = class_getClassMethod(meta, #selector(NSEvent.heldGlobalMonitor(matching:handler:))) else { return }
        method_exchangeImplementations(global, held)
    }()

    /// Just before asking macOS, on the main thread.
    static func hold() {
        if waiting == 0 { before = Set(windows().compactMap { $0[kCGWindowNumber as String] as? Int }) }
        waiting += 1
    }

    /// Once macOS has the answer, from any thread.
    static func release() { DispatchQueue.main.async { waiting -= 1 } }

    /// Opens the panel as a click on the menu bar icon does. SwiftUI's
    /// MenuBarExtra can't be opened from code, so this clicks the icon's
    /// status item, found through the window AppKit keeps it in. Already
    /// open, or not found (a later macOS), it does nothing.
    @MainActor static func open() {
        let windows = NSApp.windows
        if windows.contains(where: { $0.isVisible && String(describing: type(of: $0)).contains("MenuBarExtraWindow") }) { return }
        let key = "statusItem"
        guard let window = windows.first(where: { String(describing: type(of: $0)) == "NSStatusBarWindow" && $0.responds(to: NSSelectorFromString(key)) }),
              let item = window.value(forKey: key) as? NSStatusItem else { return }
        item.button?.performClick(nil)
    }

    /// Whether a click in another app landed on macOS's popup: a window of
    /// another app's, under the pointer, that came after the asking began.
    fileprivate static func onPopup() -> Bool {
        guard waiting > 0, let primary = NSScreen.screens.first else { return false }
        // Window bounds count down from the top of the main screen.
        let at = NSEvent.mouseLocation
        let point = CGPoint(x: at.x, y: primary.frame.maxY - at.y)
        let mine = ProcessInfo.processInfo.processIdentifier
        return windows().contains { info in
            guard let number = info[kCGWindowNumber as String] as? Int, !before.contains(number),
                  info[kCGWindowOwnerPID as String] as? pid_t != mine,
                  let bounds = (info[kCGWindowBounds as String] as? NSDictionary).flatMap({ CGRect(dictionaryRepresentation: $0) }) else { return false }
            return bounds.contains(point)
        }
    }

    private static func windows() -> [[String: Any]] {
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    }
}

extension NSEvent {
    /// addGlobalMonitorForEvents once MenuPanel is installed: the same
    /// monitor, deaf to a click on macOS's popup. The call inside is the original.
    @objc fileprivate class func heldGlobalMonitor(matching mask: NSEvent.EventTypeMask, handler: @escaping (NSEvent) -> Void) -> Any? {
        heldGlobalMonitor(matching: mask) { event in
            if !MenuPanel.onPopup() { handler(event) }
        }
    }
}
