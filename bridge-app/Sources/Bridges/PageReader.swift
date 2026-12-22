import AppKit
import ApplicationServices

/// Reads up to three pages in the browser the person uses, where they may be
/// signed in when the sandbox computer is not: opens them, takes their words
/// and closes them again, leaving their own tabs and the app they are in
/// as they were. It never clicks, types or reads another tab.
///
/// Safari gives a tab's words without coming forward. Chrome comes forward for
/// a moment as a tab is made, so the app they were in is put back, and gives
/// words only through Accessibility (Use apps), for the tab showing in its
/// window: theirs is shown again after. So never while they are in Chrome.
enum PageReader {
    private static let safariID = "com.apple.Safari", chromeID = "com.google.Chrome"
    private static let maxLength = 50000
    private static let queue = DispatchQueue(label: "page reader", qos: .userInitiated)

    static func read(params: [String: Any], useApps: Bool) async -> Any {
        await withCheckedContinuation { done in
            queue.async { done.resume(returning: readNow(params, useApps: useApps)) }
        }
    }

    private static func skipped(_ why: String) -> [String: Any] { ["skipped": why] }

    private static func readNow(_ params: [String: Any], useApps: Bool) -> [String: Any] {
        let urls = ((params["urls"] as? [String]) ?? []).prefix(3).compactMap { address -> String? in
            guard let url = URL(string: address), ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else { return nil }
            return url.absoluteString
        }
        guard !urls.isEmpty else { return ["error": "Only http/https URLs allowed"] }
        let home = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://example.com")!)
        switch home.flatMap({ Bundle(url: $0)?.bundleIdentifier }) {
        case safariID: return inSafari(urls)
        case chromeID: return useApps ? inChrome(urls) : skipped("their browser is Chrome, which needs Use apps on too")
        default: return skipped("their browser is neither Safari nor Chrome")
        }
    }

    /// Open already, and macOS lets it be controlled: one started for this
    /// would be one more thing running that they did not open, and macOS's
    /// question comes with the Browser switch, never in the middle of a task.
    private static func ready(_ id: String) -> NSRunningApplication? {
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first else { return nil }
        let target = NSAppleEventDescriptor(bundleIdentifier: id)
        return AEDeterminePermissionToAutomateTarget(target.aeDesc, AEEventClass(typeWildCard), AEEventID(typeWildCard), false) == noErr ? app : nil
    }

    // MARK: - Safari

    static func inSafari(_ urls: [String]) -> [String: Any] {
        guard ready(safariID) != nil else { return skipped("Safari is not open, or macOS has not allowed Closedhand to control it") }
        let made = run("""
        tell application "Safari"
            -- Safari counts windows of its own with no tabs among its windows.
            repeat with w in windows
                try
                    if (count of tabs of w) > 0 then
                        make new tab at end of tabs of w with properties {URL:\(quoted(urls[0]))}
                        return "" & (id of w) & "|" & (count of tabs of w)
                    end if
                end try
            end repeat
            make new document with properties {URL:\(quoted(urls[0]))}
            -- The new window is listed a moment later.
            repeat 30 times
                repeat with w in windows
                    try
                        if (count of tabs of w) > 0 then return "" & (id of w) & "|" & (count of tabs of w)
                    end try
                end repeat
                delay 0.1
            end repeat
        end tell
        """)
        let parts = (made.value ?? "").components(separatedBy: "|")
        guard parts.count == 2, let window = Int(parts[0]), let index = Int(parts[1]) else { return ["error": made.error ?? "Safari did not open the page"] }
        let tab = "tab \(index) of window id \(window)"
        // Safari gives its tabs no id. The one opened here is the last in the
        // window, and is theirs from then on if that changes or they go to it.
        let still = "(count of tabs of window id \(window)) is \(index)" + (index > 1 ? " and (index of current tab of window id \(window)) is not \(index)" : "")
        defer { _ = run("tell application \"Safari\" to if \(still) then close \(tab)") }
        var pages: [[String: Any]] = []
        for (n, url) in urls.enumerated() {
            // Emptied between two pages, so the last one's words are never
            // taken for the next one's.
            if n > 0 {
                for address in ["about:blank", url] {
                    _ = run("tell application \"Safari\" to if \(still) then set URL of \(tab) to \(quoted(address))")
                    Thread.sleep(forTimeInterval: 0.5)
                }
            }
            var words = "", title = "", at = ""
            for turn in 0..<14 {
                Thread.sleep(forTimeInterval: 0.6)
                let page = run("tell application \"Safari\"\nif not (\(still)) then return \"\"\nreturn (URL of \(tab)) & linefeed & (name of \(tab)) & linefeed & (text of \(tab))\nend tell")
                if let value = page.value, value.isEmpty { return pages.isEmpty ? skipped("they were using that window") : ["pages": pages] }
                let lines = (page.value ?? "").components(separatedBy: "\n")
                guard lines.count >= 3 else { continue }
                let now = lines.dropFirst(2).joined(separator: "\n")
                let settled = turn >= 3 && now == words && !now.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
                at = lines[0]; title = lines[1]; words = now
                if settled { break }
            }
            pages.append(page(words, at, title, "Safari"))
        }
        return ["pages": pages]
    }

    // MARK: - Chrome

    static func inChrome(_ urls: [String]) -> [String: Any] {
        guard let chrome = ready(chromeID) else { return skipped("Chrome is not open, or macOS has not allowed Closedhand to control it") }
        guard AXIsProcessTrusted() else { return skipped("Accessibility is off for Closedhand in System Settings") }
        guard waitForQuiet() else { return skipped("they are busy typing") }
        guard let before = NSWorkspace.shared.frontmostApplication, before.processIdentifier != chrome.processIdentifier, !onTop(chrome) else { return skipped("they are using Chrome") }
        // In another Space, or put away, Chrome coming forward would move
        // their whole screen.
        guard onScreen(chrome) else { return skipped("Chrome is not on the screen they are using") }
        // Every page is opened at once: Chrome comes forward each time a tab
        // is made or sent somewhere, never when one is shown or closed.
        let opening = urls.map { "set out to out & \"|\" & (id of (make new tab at end of tabs of w with properties {URL:\(quoted($0))}))" }.joined(separator: "\n")
        let made = run("""
        tell application "Google Chrome"
            repeat with w in windows
                if mode of w is "normal" and not (minimized of w) then
                    set out to "" & (id of w) & "|" & (id of active tab of w)
                    \(opening)
                    return out
                end if
            end repeat
            return ""
        end tell
        """)
        putBack(before, over: chrome)
        let ids = (made.value ?? "").components(separatedBy: "|")
        guard ids.count == urls.count + 2, ids.allSatisfy({ !$0.isEmpty && $0.allSatisfy(\.isNumber) }) else { return made.error.map { ["error": $0] } ?? skipped("Chrome has no window to read in") }
        let window = "window id \(ids[0])", theirs = ids[1], ours = Array(ids.dropFirst(2))
        let mine = "{" + ours.map { "\"\($0)\"" }.joined(separator: ", ") + "}"
        // Shows a tab, unless they have gone to another of their own since.
        let show = { (id: String) in """
            if \(mine) contains ((id of active tab of \(window)) as text) then
                set i to 0
                repeat with t in tabs of \(window)
                    set i to i + 1
                    if ((id of t) as text) is "\(id)" then
                        set active tab index of \(window) to i
                        exit repeat
                    end if
                end repeat
            end if
            """ }
        defer {
            let closing = ours.map { "try\nclose (first tab of \(window) whose id is \($0))\nend try" }.joined(separator: "\n")
            _ = run("tell application \"Google Chrome\"\n\(show(theirs))\n\(closing)\nend tell")
        }
        let app = AXUIElementCreateApplication(chrome.processIdentifier)
        AXUIElementSetMessagingTimeout(app, 2)
        var pages: [[String: Any]] = []
        for id in ours {
            _ = run("tell application \"Google Chrome\"\n\(show(id))\nend tell")
            var words = "", title = "", at = "", same = 0
            for _ in 0..<18 {
                Thread.sleep(forTimeInterval: 0.4)
                // They came to Chrome: it is theirs again at once.
                if onTop(chrome) { return pages.isEmpty ? skipped("they went to Chrome") : ["pages": pages] }
                let tab = "(first tab of \(window) whose id is \(id))"
                let state = run("tell application \"Google Chrome\" to return ((loading of \(tab)) as text) & linefeed & (URL of \(tab)) & linefeed & (title of \(tab))")
                guard let lines = state.value?.components(separatedBy: "\n"), lines.count >= 3 else { return pages.isEmpty ? skipped("the tab was closed") : ["pages": pages] }
                at = lines[1]; title = lines[2]
                let now = webPage(app, at).map(text) ?? ""
                same = !now.isEmpty && now == words ? same + 1 : 0
                words = now
                if lines[0] == "false" && same >= 3 { break }
            }
            pages.append(page(words, at, title, "Chrome"))
        }
        return ["pages": pages]
    }

    private static func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
        var value: CFTypeRef?
        AXUIElementCopyAttributeValue(element, name as CFString, &value)
        return value
    }
    private static func children(_ element: AXUIElement) -> [AXUIElement] { attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? [] }
    private static func role(_ element: AXUIElement) -> String { attribute(element, kAXRoleAttribute) as? String ?? "" }

    /// The page at this address, showing in one of Chrome's windows. A page
    /// at any other address is not looked into.
    private static func webPage(_ app: AXUIElement, _ address: String) -> AXUIElement? {
        func find(_ element: AXUIElement, _ depth: Int) -> AXUIElement? {
            if role(element) == "AXWebArea" { return (attribute(element, "AXURL") as? URL)?.absoluteString == URL(string: address)?.absoluteString ? element : nil }
            guard depth < 25 else { return nil }
            for child in children(element) { if let page = find(child, depth + 1) { return page } }
            return nil
        }
        for window in attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? [] { if let page = find(window, 0) { return page } }
        return nil
    }

    /// Its words, a line to each block. What is typed in a box is left out.
    private static func text(_ page: AXUIElement) -> String {
        var words = ""
        let end = Date().addingTimeInterval(4)
        func walk(_ element: AXUIElement, _ depth: Int) {
            guard depth < 100, words.count <= maxLength, Date() < end else { return }
            let kind = role(element)
            if kind == "AXStaticText" { words += (attribute(element, kAXValueAttribute) as? String ?? "") + " "; return }
            if ["AXTextField", "AXTextArea", "AXComboBox"].contains(kind) { return }
            for child in children(element) { walk(child, depth + 1) }
            if kind != "AXLink", !words.isEmpty, !words.hasSuffix("\n") { words += "\n" }
        }
        walk(page, 0)
        return words.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    /// Up to 8 seconds for a second and a half without a key or a held button:
    /// the next key would land in Chrome.
    private static func waitForQuiet() -> Bool {
        for _ in 0..<40 {
            if CGEventSource.secondsSinceLastEventType(.combinedSessionState, eventType: .keyDown) > 1.5,
               !CGEventSource.buttonState(.combinedSessionState, button: .left) { return true }
            Thread.sleep(forTimeInterval: 0.2)
        }
        return false
    }

    private static func putBack(_ app: NSRunningApplication, over chrome: NSRunningApplication) {
        app.activate()
        for _ in 0..<20 {
            Thread.sleep(forTimeInterval: 0.05)
            if !onTop(chrome) { return }
        }
        guard let url = app.bundleURL else { return }
        NSWorkspace.shared.openApplication(at: url, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
        Thread.sleep(forTimeInterval: 0.5)
    }

    /// The apps with a window on the screen they are using, front to back.
    private static func inOrder() -> [pid_t] {
        let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
        return windows.filter { ($0[kCGWindowLayer as String] as? Int) == 0 }.compactMap { $0[kCGWindowOwnerPID as String] as? pid_t }
    }
    private static func onScreen(_ app: NSRunningApplication) -> Bool { inOrder().contains(app.processIdentifier) }
    /// In front, by its window: NSWorkspace's own answer can lag behind when
    /// asked off the main thread.
    private static func onTop(_ app: NSRunningApplication) -> Bool { inOrder().first == app.processIdentifier }

    // MARK: - Shared

    private static func page(_ words: String, _ url: String, _ title: String, _ browser: String) -> [String: Any] {
        ["text": String(words.prefix(maxLength)), "truncated": words.count > maxLength, "url": url, "title": title, "browser": browser]
    }

    private static func quoted(_ s: String) -> String {
        "\"" + s.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"") + "\""
    }

    /// Run by osascript, ended after 10 seconds: NSAppleScript off the main
    /// thread can wait for ever, and on it would freeze the menu.
    private static func run(_ script: String) -> (value: String?, error: String?) {
        let process = Process(), out = Pipe(), problem = Pipe()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/osascript")
        process.arguments = ["-e", script]
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = out
        process.standardError = problem
        do { try process.run() } catch { return (nil, error.localizedDescription) }
        let end = DispatchWorkItem { process.terminate() }
        DispatchQueue.global().asyncAfter(deadline: .now() + 10, execute: end)
        let said = out.fileHandleForReading.readDataToEndOfFile()
        process.waitUntilExit()
        end.cancel()
        if process.terminationReason == .uncaughtSignal { return (nil, "The browser did not answer") }
        guard process.terminationStatus == 0 else {
            let why = String(data: problem.fileHandleForReading.readDataToEndOfFile(), encoding: .utf8) ?? ""
            return (nil, why.isEmpty ? "AppleScript failed" : String(why.prefix(300)))
        }
        var text = String(data: said, encoding: .utf8) ?? ""
        if text.hasSuffix("\n") { text.removeLast() }
        return (text, nil)
    }
}
