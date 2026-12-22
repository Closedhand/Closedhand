import AppKit
import ApplicationServices

/// Reads one page in the browser the person uses, where they may be signed in
/// when the sandbox computer is not: opens it, takes its words and closes it
/// again, leaving their own tabs and the app they are in as they were. It
/// never clicks, types or reads another tab.
///
/// Safari only. Chrome comes forward as a tab is made, and gives a page's
/// words only by saving it, which lists it under Downloads with a popup, or
/// from the front; copying from a tab behind gives nothing.
enum PageReader {
    private static let safariID = "com.apple.Safari"
    private static let maxLength = 50000
    private static let queue = DispatchQueue(label: "page reader", qos: .userInitiated)

    static func read(params: [String: Any]) async -> Any {
        await withCheckedContinuation { done in
            queue.async { done.resume(returning: readNow(params)) }
        }
    }

    private static func skipped(_ why: String) -> [String: Any] { ["skipped": why] }

    private static func readNow(_ params: [String: Any]) -> [String: Any] {
        guard let address = params["url"] as? String, let url = URL(string: address),
              ["http", "https"].contains(url.scheme?.lowercased() ?? ""), url.host != nil else { return ["error": "Only http/https URLs allowed"] }
        guard let home = NSWorkspace.shared.urlForApplication(toOpen: URL(string: "https://example.com")!),
              Bundle(url: home)?.bundleIdentifier == safariID else { return skipped("their browser is not Safari") }
        return inSafari(url.absoluteString)
    }

    static func inSafari(_ url: String) -> [String: Any] {
        // Only when it is open: one started for this would be one more thing
        // running that they did not open.
        guard !NSRunningApplication.runningApplications(withBundleIdentifier: safariID).isEmpty else { return skipped("Safari is not open") }
        // macOS's question about controlling the browser comes with the
        // Browser switch, never in the middle of a task.
        let target = NSAppleEventDescriptor(bundleIdentifier: safariID)
        guard AEDeterminePermissionToAutomateTarget(target.aeDesc, AEEventClass(typeWildCard), AEEventID(typeWildCard), false) == noErr else {
            return skipped("macOS has not allowed Closedhand to control Safari")
        }
        let made = run("""
        tell application "Safari"
            -- Safari counts windows of its own with no tabs among its windows.
            repeat with w in windows
                try
                    if (count of tabs of w) > 0 then
                        make new tab at end of tabs of w with properties {URL:\(quoted(url))}
                        return "" & (id of w) & "|" & (count of tabs of w)
                    end if
                end try
            end repeat
            make new document with properties {URL:\(quoted(url))}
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
        var words = "", title = "", at = ""
        for turn in 0..<14 {
            Thread.sleep(forTimeInterval: 0.6)
            let page = run("tell application \"Safari\"\nif not (\(still)) then return \"\"\nreturn (URL of \(tab)) & linefeed & (name of \(tab)) & linefeed & (text of \(tab))\nend tell")
            if let value = page.value, value.isEmpty { return skipped("they were using that window") }
            let lines = (page.value ?? "").components(separatedBy: "\n")
            guard lines.count >= 3 else { continue }
            let now = lines.dropFirst(2).joined(separator: "\n")
            let settled = turn >= 3 && now == words && !now.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            at = lines[0]; title = lines[1]; words = now
            if settled { break }
        }
        return ["text": String(words.prefix(maxLength)), "truncated": words.count > maxLength, "url": at, "title": title, "browser": "Safari"]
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
