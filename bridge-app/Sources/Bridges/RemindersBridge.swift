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

    static func listReminders(params: [String: Any]) async -> Any {
        guard await ensureRemindersAccess() else {
            return ["error": MacPermission.reminders.missing]
        }

        let predicate = store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: nil)

        return await withCheckedContinuation { continuation in
            store.fetchReminders(matching: predicate) { reminders in
                let result = (reminders ?? []).prefix(50).map { reminder in
                    [
                        "title": reminder.title ?? "",
                        "dueDate": reminder.dueDateComponents?.date.map { ISO8601DateFormatter().string(from: $0) } ?? "",
                        "priority": reminder.priority,
                        "list": reminder.calendar.title,
                        "notes": reminder.notes ?? "",
                    ] as [String: Any]
                }
                continuation.resume(returning: result)
            }
        }
    }
}
