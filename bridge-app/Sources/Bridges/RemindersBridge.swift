import Foundation
import EventKit
import AppKit

enum RemindersBridge {
    private static let store = EKEventStore()

    /// macOS's popup the first time; after a no, never a wait for System
    /// Settings, which ran past the request's time limit.
    private static func ensureRemindersAccess() async -> Bool {
        if let granted = try? await store.requestFullAccessToReminders(), granted { return true }
        return false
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
