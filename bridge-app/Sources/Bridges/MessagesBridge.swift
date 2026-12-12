import Foundation
import SQLite3

/// The person's iMessages and texts, from this Mac's Messages app, which keeps
/// them in chat.db: what their iPhone gets reaches it through iMessage, and
/// plain texts too when the iPhone passes them on (Text Message Forwarding).
/// Read-only: nothing is kept here or changed there. macOS lets an app read
/// chat.db only with Full Disk Access (MacPermission.messages).
///
/// Two readers. `list` hands Closedhand every message in turn, to keep and
/// find like any chat it reads (lib/services/mac-sources.js), and `file` one
/// file that came with one. `codes` reads only the last few minutes, for a
/// code a site Closedhand signs in to has just texted (lib/sign-in-codes.js).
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
        if errno == ENOENT {
            // No Messages folder at all: Messages never ran, so there is
            // nothing yet for macOS to allow (setUp says so instead).
            guard FileManager.default.fileExists(atPath: folder.path) else { return true }
            return (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) != nil
        }
        return false
    }

    /// Whether Messages is set up on this Mac: it keeps chat.db once it is.
    static var setUp: Bool { FileManager.default.fileExists(atPath: database.path) }

    /// Whether texts that aren't iMessages reach this Mac: any came in the
    /// last 90 days. They do only while the iPhone passes them on (Text
    /// Message Forwarding). True when it can't be told.
    static var getsTexts: Bool {
        let since = Int64((Date().timeIntervalSince1970 - 90 * 86400 - since2001) * 1_000_000_000)
        return reading { db -> Any in
            !rows(db, "SELECT 1 FROM message WHERE service = 'SMS' AND date >= ? LIMIT 1", [since]) { _ in 1 }.isEmpty
        } as? Bool ?? true
    }

    /// Texts others sent since `since` (ms since 1970) that hold a code-like
    /// number, newest first: who from (a number, an address or a short code),
    /// the words, and when (ms). Which of them is a site's code is for
    /// lib/sign-in-codes.js, which never says or logs one.
    static func codes(params: [String: Any]) -> Any {
        let asked = ((params["since"] as? NSNumber)?.doubleValue ?? 0) / 1000
        let since = max(asked, Date().timeIntervalSince1970 - window)
        return reading { db in codes(db, since: since) }
    }

    private static func codes(_ db: OpaquePointer, since: TimeInterval) -> Any {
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

    /// Every message after `after` (chat.db's own number for it, ROWID),
    /// oldest first, at most `limit` (2,000 unless asked, never over 5,000):
    /// its words, whether the person sent it, who did otherwise (a number or
    /// an address), when (ms), which chat, and the files that came with it.
    /// Reactions and a chat's own notices (renamed, someone added) are marks
    /// on a chat, not messages, and are left out. With them come the chats
    /// they are in (a group's name and who is in it), `last`, the number to
    /// ask after next, and `top`, chat.db's newest: a number asked after
    /// that is past `top` means Messages was set up afresh, so Closedhand
    /// starts again from the beginning.
    static func list(params: [String: Any]) -> Any {
        let after = (params["after"] as? NSNumber)?.int64Value ?? 0
        let limit = min(max((params["limit"] as? NSNumber)?.intValue ?? 2000, 1), 5000)
        return reading { db in list(db, after: after, limit: limit) }
    }

    private static func list(_ db: OpaquePointer, after: Int64, limit: Int) -> Any {
        let top = rows(db, "SELECT COALESCE(MAX(ROWID), 0) FROM message", []) { sqlite3_column_int64($0, 0) }.first ?? 0
        let sql = """
            SELECT m.ROWID, COALESCE(m.guid, ''), m.text, m.attributedBody, m.date, m.is_from_me,
                   COALESCE(h.id, ''), COALESCE(m.service, ''), COALESCE(c.guid, '')
            FROM message m
            LEFT JOIN handle h ON h.ROWID = m.handle_id
            LEFT JOIN chat_message_join cmj ON cmj.message_id = m.ROWID
            LEFT JOIN chat c ON c.ROWID = cmj.chat_id
            WHERE m.ROWID > ? AND COALESCE(m.associated_message_type, 0) = 0 AND COALESCE(m.item_type, 0) = 0
            ORDER BY m.ROWID LIMIT ?
            """
        var read = 0
        var last = after
        var seen = Set<Int64>()
        var messages: [[String: Any]] = []
        var order: [Int64] = []
        guard query(db, sql, [after, Int64(limit)], { row -> Void in
            read += 1
            let id = sqlite3_column_int64(row, 0)
            last = max(last, id)
            guard seen.insert(id).inserted else { return }
            // Messages puts a mark (U+FFFC) where a file sits in the words.
            let text = (words(row, 2) ?? bytes(row, 3).flatMap(plainText) ?? "")
                .replacingOccurrences(of: "\u{FFFC}", with: "").trimmingCharacters(in: .whitespacesAndNewlines)
            let at = (Double(sqlite3_column_int64(row, 4)) / 1_000_000_000 + since2001) * 1000
            messages.append([
                "rowid": id, "guid": words(row, 1) ?? "", "text": text, "date": Int64(at),
                "from_me": sqlite3_column_int(row, 5) != 0, "handle": words(row, 6) ?? "",
                "service": words(row, 7) ?? "", "chat": words(row, 8) ?? "",
            ])
            order.append(id)
        }) != nil else { return ["error": "Messages couldn't be read: \(String(cString: sqlite3_errmsg(db)))"] }

        // The files of these messages. A link's preview is Messages' own
        // drawing of the page, not a file someone sent, so it is left out.
        var files: [Int64: [[String: Any]]] = [:]
        if let first = order.first {
            _ = query(db, """
                SELECT maj.message_id, a.ROWID, COALESCE(a.transfer_name, ''), COALESCE(a.filename, ''),
                       COALESCE(a.mime_type, ''), COALESCE(a.total_bytes, 0)
                FROM message_attachment_join maj JOIN attachment a ON a.ROWID = maj.attachment_id
                WHERE maj.message_id >= ? AND maj.message_id <= ?
                """, [first, last], { row -> Void in
                let path = words(row, 3) ?? ""
                let name = words(row, 2) ?? (path as NSString).lastPathComponent
                guard !name.isEmpty, !name.hasSuffix(".pluginPayloadAttachment"), !path.hasSuffix(".pluginPayloadAttachment") else { return }
                files[sqlite3_column_int64(row, 0), default: []].append([
                    "key": String(sqlite3_column_int64(row, 1)), "name": name,
                    "mime": words(row, 4) ?? "", "size": sqlite3_column_int64(row, 5),
                ])
            })
        }
        messages = messages.compactMap { m in
            var m = m
            let own = files[m["rowid"] as? Int64 ?? 0] ?? []
            if !own.isEmpty { m["files"] = own }
            return (m["text"] as? String ?? "").isEmpty && own.isEmpty ? nil : m
        }

        // The chats these messages are in: a group's name, if it has one,
        // its address in Messages, and who is in it.
        let wanted = Set(messages.compactMap { $0["chat"] as? String }.filter { !$0.isEmpty })
        var chats: [String: [String: Any]] = [:]
        var rowids: [Int64: String] = [:]
        _ = query(db, "SELECT ROWID, COALESCE(guid, ''), COALESCE(display_name, ''), COALESCE(chat_identifier, ''), COALESCE(style, 0) FROM chat", [], { row -> Void in
            guard let guid = words(row, 1), wanted.contains(guid) else { return }
            rowids[sqlite3_column_int64(row, 0)] = guid
            chats[guid] = ["name": words(row, 2) ?? "", "identifier": words(row, 3) ?? "",
                           "group": sqlite3_column_int(row, 4) == 43, "people": [String]()]
        })
        if !rowids.isEmpty {
            _ = query(db, "SELECT chj.chat_id, COALESCE(h.id, '') FROM chat_handle_join chj JOIN handle h ON h.ROWID = chj.handle_id", [], { row -> Void in
                guard let guid = rowids[sqlite3_column_int64(row, 0)], let who = words(row, 1) else { return }
                var people = chats[guid]?["people"] as? [String] ?? []
                people.append(who)
                chats[guid]?["people"] = people
            })
        }
        return ["messages": messages, "chats": chats, "last": last, "top": top, "more": read >= limit]
    }

    /// One file that came with a message, by its key from `list`, as bytes,
    /// and only from Messages' own folder of files. Up to 25 MB comes whole,
    /// as any file the Mac hands over (FileBridge); a larger one (a long
    /// video) comes in pieces, asked for by `offset` and `length`, so a file
    /// of any size is read. A file Messages keeps in iCloud until it is
    /// opened isn't on this Mac to hand over.
    static func file(params: [String: Any]) -> Any {
        guard let id = (params["id"] as? NSNumber)?.int64Value ?? (params["id"] as? String).flatMap({ Int64($0) }) else {
            return ["error": "Which file: its key from the message."]
        }
        return reading { db -> Any in
            let found = rows(db, "SELECT COALESCE(filename, ''), COALESCE(transfer_name, ''), COALESCE(mime_type, '') FROM attachment WHERE ROWID = ?", [id]) {
                [words($0, 0) ?? "", words($0, 1) ?? "", words($0, 2) ?? ""]
            }
            guard let got = found.first, !got[0].isEmpty else { return ["error": "That file is no longer in Messages."] }
            let path = URL(fileURLWithPath: (got[0] as NSString).expandingTildeInPath).standardizedFileURL.resolvingSymlinksInPath().path
            let own = folder.appendingPathComponent("Attachments").standardizedFileURL.resolvingSymlinksInPath().path + "/"
            guard path.hasPrefix(own) else { return ["error": "That file isn't in Messages' own folder."] }
            guard let attrs = try? FileManager.default.attributesOfItem(atPath: path) else {
                return ["error": "That file isn't on this Mac now: Messages keeps it in iCloud until it is opened in Messages.", "lasting": true]
            }
            let size = attrs[.size] as? Int ?? 0
            let name = got[1].isEmpty ? (path as NSString).lastPathComponent : got[1]
            let whole = 25 * 1024 * 1024
            let offset = (params["offset"] as? NSNumber)?.intValue
            if offset == nil && size > whole { return ["name": name, "mime": got[2], "size": size, "pieces": true] }
            guard let handle = FileHandle(forReadingAtPath: path) else { return ["error": "That file couldn't be read."] }
            defer { try? handle.close() }
            let from = max(offset ?? 0, 0)
            let length = min(max((params["length"] as? NSNumber)?.intValue ?? whole, 1), whole)
            guard (try? handle.seek(toOffset: UInt64(from))) != nil, let data = try? handle.read(upToCount: length) else {
                return ["error": "That file couldn't be read."]
            }
            return ["name": name, "mime": got[2], "size": size, "offset": from, "base64": data.base64EncodedString()]
        }
    }

    private static let notSetUp = "Messages isn't set up on this Mac, so no texts or iMessages reach it here."

    /// chat.db opened read-only for one reader, and closed after. A Mac where
    /// Messages was never signed in to has no chat.db: said as that, not as
    /// a database that wouldn't open.
    private static func reading(_ read: (OpaquePointer) -> Any) -> Any {
        guard readable else { return ["error": MacPermission.messages.missing] }
        guard FileManager.default.fileExists(atPath: database.path) else { return ["error": notSetUp] }
        let path = database.path.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? database.path
        var db: OpaquePointer?
        guard sqlite3_open_v2("file:\(path)?mode=ro", &db, SQLITE_OPEN_READONLY | SQLITE_OPEN_URI, nil) == SQLITE_OK, let open = db else {
            let why = db.map { String(cString: sqlite3_errmsg($0)) } ?? "it didn't open"
            sqlite3_close(db)
            return ["error": "Messages couldn't be read: \(why)"]
        }
        defer { sqlite3_close(open) }
        sqlite3_busy_timeout(open, 2000)
        return read(open)
    }

    /// Runs one statement with whole numbers bound in turn, calling `each`
    /// for every row. Nil when the statement wouldn't run.
    @discardableResult
    private static func query(_ db: OpaquePointer, _ sql: String, _ bind: [Int64], _ each: (OpaquePointer?) -> Void) -> Bool? {
        var row: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &row, nil) == SQLITE_OK else { return nil }
        defer { sqlite3_finalize(row) }
        for (i, value) in bind.enumerated() { sqlite3_bind_int64(row, Int32(i + 1), value) }
        while sqlite3_step(row) == SQLITE_ROW { each(row) }
        return true
    }

    private static func rows<T>(_ db: OpaquePointer, _ sql: String, _ bind: [Int64], _ make: (OpaquePointer?) -> T) -> [T] {
        var out: [T] = []
        query(db, sql, bind) { out.append(make($0)) }
        return out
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
