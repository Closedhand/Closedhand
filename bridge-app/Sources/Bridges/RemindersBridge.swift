import Foundation
import EventKit
import AppKit

enum RemindersBridge {
    private static let store = EKEventStore()

    /// Allowed or not, without a popup: macOS asks only when the person turns
    /// Reminders on in the menu (MacPermission.ask), never mid-task.
    private static func ensureRemindersAccess() async -> Bool {
        MacPermission.reminders.state == .allowed
    }

    /// Every reminder in every list, done or not, for Closedhand to keep like
    /// any connection (lib/services/mac-sources.js): its title, notes, list,
    /// when it is due (a day, or a day and time), whether it is done and
    /// when, its priority and web address, and when it was made and last
    /// changed.
    static func listReminders(params: [String: Any]) async -> Any {
        guard await ensureRemindersAccess() else {
            return ["error": MacPermission.reminders.missing]
        }

        let predicate = store.predicateForReminders(in: nil)

        return await withCheckedContinuation { continuation in
            store.fetchReminders(matching: predicate) { reminders in
                let iso = ISO8601DateFormatter()
                let stamp = { (d: Date?) in d.map { iso.string(from: $0) } ?? "" }
                let result = (reminders ?? []).map { reminder -> [String: Any] in
                    var due = ""
                    if let c = reminder.dueDateComponents, let y = c.year, let m = c.month, let d = c.day {
                        // A reminder due on a day has no time; one due at a time has both.
                        due = c.hour == nil ? String(format: "%04d-%02d-%02d", y, m, d) : stamp(Calendar.current.date(from: c))
                    }
                    return [
                        "id": reminder.calendarItemIdentifier,
                        "title": reminder.title ?? "",
                        "notes": reminder.notes ?? "",
                        "list": reminder.calendar.title,
                        "due": due,
                        "done": reminder.isCompleted,
                        "done_at": stamp(reminder.completionDate),
                        "priority": reminder.priority,
                        "url": reminder.url?.absoluteString ?? "",
                        "created": stamp(reminder.creationDate),
                        "modified": stamp(reminder.lastModifiedDate),
                    ]
                }
                continuation.resume(returning: result)
            }
        }
    }
}
