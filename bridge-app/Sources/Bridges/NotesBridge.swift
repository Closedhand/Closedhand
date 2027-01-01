import Foundation
import AppKit

/// The person's notes, from the Notes app, which only answers through
/// AppleScript. Closedhand keeps them like any connection
/// (lib/services/mac-sources.js): `listNotes` says what notes there are and
/// when each last changed, and `readNotes` hands over the ones that are new
/// or changed, whole, as Notes keeps them (HTML, which Closedhand reads by
/// its one reader of HTML, keeping each link's address).
///
/// Asking Notes opens it. Closedhand asks with `only_if_open` while Notes is
/// closed, except every few hours, and quits Notes again a minute after its
/// last question if Closedhand was what opened it and the person isn't using
/// it, so Notes doesn't keep appearing in the Dock.
enum NotesBridge {
    private static let bundle = "com.apple.Notes"
    private static var notes: NSRunningApplication? { NSRunningApplication.runningApplications(withBundleIdentifier: bundle).first }
    private static var openedByClosedhand = false
    private static var quitting: Task<Void, Never>?

    /// Every note but those in Recently Deleted: its id, title, folder and
    /// when it last changed (the Mac's own time, to the second, as
    /// 2026-12-10T14:03:22). Each note comes as a list of those four, not a
    /// record: AppleScript hands a record's own names over in a shape the
    /// reader of its answers doesn't read.
    static func listNotes(params: [String: Any]) async -> Any {
        if params["only_if_open"] as? Bool == true && notes == nil { return ["closed": true] }
        let script = """
        tell application "Notes"
            set out to {}
            repeat with f in folders
                set folderName to name of f
                if folderName is not "Recently Deleted" then
                    set ids to id of every note of f
                    set names to name of every note of f
                    set changed to modification date of every note of f
                    repeat with i from 1 to count of ids
                        set end of out to {item i of ids, item i of names, folderName, ((item i of changed) as «class isot» as string)}
                    end repeat
                end if
            end repeat
            return out
        end tell
        """
        guard let found = await asking(script) as? [Any] else { return ["error": "Notes didn't answer."] }
        return found.compactMap { item -> [String: Any]? in
            guard let n = item as? [Any], n.count == 4, let id = n[0] as? String else { return nil }
            return ["id": id, "name": n[1] as? String ?? "", "folder": n[2] as? String ?? "", "modified": n[3] as? String ?? ""]
        }
    }

    /// The notes with these ids, whole: each one's id and its body as Notes
    /// keeps it (HTML). A locked note has no body to hand over and is left
    /// out.
    static func readNotes(params: [String: Any]) async -> Any {
        // Notes' own ids (x-coredata://…/ICNote/p123), nothing else, as they
        // go into the script.
        let ids = (params["ids"] as? [String] ?? []).filter { $0.range(of: #"^x-coredata://[A-Za-z0-9/._-]+$"#, options: .regularExpression) != nil }
        guard !ids.isEmpty else { return [] as [Any] }
        let list = ids.map { "\"\($0)\"" }.joined(separator: ", ")
        let script = """
        tell application "Notes"
            set out to {}
            repeat with noteId in {\(list)}
                try
                    set n to note id (contents of noteId)
                    if not (password protected of n) then set end of out to {contents of noteId, body of n}
                end try
            end repeat
            return out
        end tell
        """
        guard let found = await asking(script) as? [Any] else { return ["error": "Notes didn't answer."] }
        return found.compactMap { item -> [String: Any]? in
            guard let n = item as? [Any], n.count == 2, let id = n[0] as? String else { return nil }
            return ["id": id, "body": n[1] as? String ?? ""]
        }
    }

    /// Notes not answering is quit and opened again, once.
    private static func asking(_ script: String) async -> Any? {
        await MainActor.run {
            if notes == nil { openedByClosedhand = true }
            quitting?.cancel()
        }
        var result = await runAppleScriptAsync(script, timeout: 90)
        if result == nil {
            print("[NotesBridge] Notes not responding, restarting...")
            let _ = runAppleScript("try\ntell application \"Notes\" to quit\ndelay 2\nend try\ndelay 1\ntell application \"Notes\" to launch\ndelay 3")
            result = await runAppleScriptAsync(script, timeout: 90)
        }
        await MainActor.run { quitLater() }
        return result
    }

    /// A minute after Closedhand's last question, Notes is quit if Closedhand
    /// opened it and the person isn't using it now.
    @MainActor
    private static func quitLater() {
        guard openedByClosedhand else { return }
        quitting = Task { @MainActor in
            try? await Task.sleep(nanoseconds: 60_000_000_000)
            guard !Task.isCancelled, openedByClosedhand else { return }
            openedByClosedhand = false
            if let app = notes, !app.isActive { app.terminate() }
        }
    }
}
