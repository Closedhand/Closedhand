import Foundation
import SQLite3

/// Codes texted to the person, for Closedhand to put in while a site it signs
/// in to waits for one (lib/sign-in-codes.js). What their phone gets by text
/// reaches this Mac's Messages app (iMessage, or texts their iPhone passes
/// on), which keeps it in chat.db. Only the last few minutes are read, only
/// messages others sent, only ones holding a number that could be a code, and
/// read-only: nothing is kept here or changed there. macOS lets an app read
/// chat.db only with Full Disk Access (MacPermission.messages).
enum MessagesBridge {
    private static var folder: URL { FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Messages") }
    private static var database: URL { folder.appendingPathComponent("chat.db") }
    /// Never further back than this, whatever is asked.
    private static let window: TimeInterval = 15 * 60
    private static let most = 20
    /// Messages counts time from 2001, in nanoseconds.
    private static let since2001: TimeInterval = 978_307_200

    /// Whether macOS lets this app read Messages, without a popup: chat.db
    /// opens. On a Mac whose Messages never ran there is no chat.db, and its
    /// folder opening says the same.
    static var readable: Bool {
        let fd = open(database.path, O_RDONLY)
        if fd >= 0 { close(fd); return true }
        if errno == ENOENT { return (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) != nil }
        return false
    }

    /// Texts others sent since `since` (ms since 1970) that hold a code-like
    /// number, newest first: who from (a number, an address or a short code),
    /// the words, and when (ms). Which of them is a site's code is for
    /// lib/sign-in-codes.js, which never says or logs one.
    static func codes(params: [String: Any]) -> Any {
        guard readable else { return ["error": MacPermission.messages.missing] }
        let asked = ((params["since"] as? NSNumber)?.doubleValue ?? 0) / 1000
        let since = max(asked, Date().timeIntervalSince1970 - window)
        let path = database.path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? database.path
        var db: OpaquePointer?
        guard sqlite3_open_v2("file:\(path)?mode=ro", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK else {
            let why = db.map { String(cString: sqlite3_errmsg($0)) } ?? "it didn't open"
            sqlite3_close(db)
            return ["error": "Messages couldn't be read: \(why)"]
        }
        defer { sqlite3_close(db) }
        sqlite3_busy_timeout(db, 2000)
        let sql = """
            SELECT m.text, m.attributedBody, m.date, COALESCE(h.id, '')
            FROM message m LEFT JOIN handle h ON h.ROWID = m.handle_id
            WHERE m.is_from_me = 0 AND m.date >= ?
            ORDER BY m.date DESC LIMIT 50
            """
        var row: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &row, nil) == SQLITE_OK else {
            return ["error": "Messages couldn't be read: \(String(cString: sqlite3_errmsg(db)))"]
        }
        defer { sqlite3_finalize(row) }
        sqlite3_bind_int64(row, 1, Int64((since - since2001) * 1_000_000_000))
        var found: [[String: Any]] = []
        while found.count < most, sqlite3_step(row) == SQLITE_ROW {
            guard let text = words(row, 0) ?? bytes(row, 1).flatMap(plainText),
                  text.range(of: #"\d{4}|\d{3}[ -]\d{3}"#, options: .regularExpression) != nil else { continue }
            let at = (Double(sqlite3_column_int64(row, 2)) / 1_000_000_000 + since2001) * 1000
            found.append(["from": words(row, 3) ?? "", "text": String(text.prefix(500)), "at": Int64(at)])
        }
        return found
    }

    private static func words(_ row: OpaquePointer?, _ column: Int32) -> String? {
        guard let p = sqlite3_column_text(row, column) else { return nil }
        let text = String(cString: p)
        return text.isEmpty ? nil : text
    }

    private static func bytes(_ row: OpaquePointer?, _ column: Int32) -> [UInt8]? {
        guard let p = sqlite3_column_blob(row, column) else { return nil }
        let count = Int(sqlite3_column_bytes(row, column))
        return [UInt8](UnsafeBufferPointer(start: p.assumingMemoryBound(to: UInt8.self), count: count))
    }

    /// The words of a message Messages kept only as attributedBody, an
    /// archived NSAttributedString (typedstream), as newer macOS does: they
    /// follow "NSString", after a "+" and their length (one byte, or 0x81 and
    /// two bytes, or 0x82 and four, least significant first). Read by hand, as
    /// unarchiving a damaged one raises an Objective-C exception Swift can't
    /// catch, which would end the app.
    static func plainText(_ body: [UInt8]) -> String? {
        let mark = Array("NSString".utf8)
        guard body.count > mark.count,
              let start = (0...(body.count - mark.count)).first(where: { body[$0..<$0 + mark.count].elementsEqual(mark) }) else { return nil }
        var i = start + mark.count
        let end = min(body.count, i + 16)
        while i < end && body[i] != 0x2B { i += 1 }
        i += 1
        guard i <= end, i < body.count else { return nil }
        var length = Int(body[i])
        i += 1
        if length == 0x81 || length == 0x82 {
            let size = length == 0x81 ? 2 : 4
            guard i + size <= body.count else { return nil }
            length = (0..<size).reduce(0) { $0 | Int(body[i + $1]) << (8 * $1) }
            i += size
        }
        guard length > 0, i + length <= body.count else { return nil }
        let text = String(decoding: body[i..<i + length], as: UTF8.self)
        return text.isEmpty ? nil : text
    }
}
