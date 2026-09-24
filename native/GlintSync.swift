import CryptoKit
import Darwin
import Foundation
import SQLite3

// A single native-messaging request per process. No network, watchers or daemon.
// alarm also bounds a stalled stdin/read or database operation after browser loss.
alarm(15)
umask(0o077)
let maxRow = 96 * 1024
let maxFrame = 512 * 1024
struct Failure: Error { let message: String }
func fail(_ message: String) throws -> Never { throw Failure(message: message) }
func json(_ value: Any) throws -> String {
    String(
        data: try JSONSerialization.data(
            withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed]), encoding: .utf8)!
}
func object(_ text: String) throws -> [String: Any] {
    guard let value = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any]
    else { try fail("Invalid object") }
    return value
}
func string(_ row: [String: Any], _ key: String) throws -> String {
    guard let value = row[key] as? String, !value.isEmpty, value.utf8.count <= 8192 else {
        try fail("Invalid \(key)")
    }
    return value
}
func validate(_ row: [String: Any]) throws {
    for field in ["id", "conversation", "provider", "scope", "url"] { _ = try string(row, field) }
    guard row["note"] is String, row["title"] is String,
        ["page", "message"].contains(row["scope"] as? String ?? ""),
        row["messageId"] is String || row["messageId"] is NSNull,
        let url = URL(string: row["url"] as? String ?? ""),
        ["http", "https"].contains(url.scheme ?? ""),
        let created = row["createdAt"] as? Double, created >= 0, created.isFinite,
        let anchor = row["anchor"] as? [String: Any], let exact = anchor["exact"] as? String,
        !exact.isEmpty,
        anchor["prefix"] is String, anchor["suffix"] is String,
        let start = anchor["start"] as? Int, let end = anchor["end"] as? Int,
        start >= 0, end >= start, end - start == exact.utf16.count,
        let color = row["color"] as? String,
        color.range(
            of: "^(yellow|orange|pink|purple|blue|teal|green|peach|#[0-9a-fA-F]{6})$",
            options: .regularExpression) != nil,
        try json(row).utf8.count <= maxRow
    else { try fail("Invalid or oversized highlight (maximum 96 KiB)") }
}
final class Database {
    var db: OpaquePointer?
    init(_ path: String) throws {
        try FileManager.default.createDirectory(
            at: URL(fileURLWithPath: path).deletingLastPathComponent(),
            withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        guard
            sqlite3_open_v2(
                path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil)
                == SQLITE_OK
        else { try fail("Cannot open shared database") }
        sqlite3_busy_timeout(db, 2000)
        try run("PRAGMA cache_size=-1024")
        try run("PRAGMA synchronous=FULL")
        try run("BEGIN IMMEDIATE")
        do {
            try run("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)")
            try run(
                "INSERT OR IGNORE INTO meta VALUES ('schema','1'),('seq','0'),('database',?)",
                [UUID().uuidString])
            guard try scalar("SELECT value FROM meta WHERE key='schema'") == "1" else {
                try fail("Unsupported database version")
            }
            try run(
                "CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, row TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL, note_rev INTEGER NOT NULL, color_rev INTEGER NOT NULL, note_writer TEXT NOT NULL, color_writer TEXT NOT NULL)"
            )
            try run("CREATE INDEX IF NOT EXISTS records_revision ON records(rev)")
            try run(
                "CREATE TABLE IF NOT EXISTS applied (id TEXT PRIMARY KEY, digest TEXT NOT NULL)")
            try run(
                "CREATE TABLE IF NOT EXISTS conflicts (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, row TEXT NOT NULL, reason TEXT NOT NULL)"
            )
            try run("COMMIT")
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }
    deinit { sqlite3_close(db) }
    func query(_ sql: String, _ args: [String] = []) throws -> [[String: String]] {
        var stmt: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &stmt, nil) == SQLITE_OK else {
            try fail("Cannot prepare database request")
        }
        defer { sqlite3_finalize(stmt) }
        for (i, value) in args.enumerated() {
            let result = value.withCString {
                sqlite3_bind_text(
                    stmt, Int32(i + 1), $0, -1, unsafeBitCast(-1, to: sqlite3_destructor_type.self))
            }
            guard result == SQLITE_OK else { try fail("Cannot bind database request") }
        }
        var rows = [[String: String]]()
        while true {
            let result = sqlite3_step(stmt)
            if result == SQLITE_DONE { break }
            guard result == SQLITE_ROW else {
                try fail("Shared database is busy or unavailable; changes remain pending")
            }
            var row = [String: String]()
            for i in 0..<sqlite3_column_count(stmt) {
                if let text = sqlite3_column_text(stmt, i) {
                    row[String(cString: sqlite3_column_name(stmt, i))] = String(cString: text)
                }
            }
            rows.append(row)
        }
        return rows
    }
    func run(_ sql: String, _ args: [String] = []) throws { _ = try query(sql, args) }
    func scalar(_ sql: String, _ args: [String] = []) throws -> String {
        try query(sql, args).first?.values.first ?? ""
    }
    func next() throws -> Int {
        try run("UPDATE meta SET value=CAST(value AS INTEGER)+1 WHERE key='seq'")
        return Int(try scalar("SELECT value FROM meta WHERE key='seq'"))!
    }
    func preserve(_ op: String, _ row: [String: Any], _ reason: String) throws {
        try run(
            "INSERT OR IGNORE INTO conflicts(id,row,reason) VALUES(?,?,?)",
            [op, try json(row), reason])
    }
    func apply(_ op: [String: Any], client: String) throws {
        let id = try string(op, "op")
        let kind = try string(op, "kind")
        guard ["seed", "edit", "delete"].contains(kind), let incoming = op["row"] as? [String: Any],
            let base = op["base"] as? Int, base >= 0
        else { try fail("Invalid operation") }
        try validate(incoming)
        let digest = SHA256.hash(data: Data((client + (try json(op))).utf8)).map {
            String(format: "%02x", $0)
        }.joined()
        if let previous = try query("SELECT digest FROM applied WHERE id=?", [id]).first {
            guard previous["digest"] == digest else {
                try fail("Operation ID reused with different data")
            }
            return
        }
        let key = try json([incoming["conversation"]!, incoming["id"]!])
        let existing = try query("SELECT * FROM records WHERE key=?", [key]).first
        var row = try existing.map { try object($0["row"]!) } ?? incoming
        var deleted = existing?["deleted"] == "1"
        var noteRev = Int(existing?["note_rev"] ?? "0")!
        var colorRev = Int(existing?["color_rev"] ?? "0")!
        var noteWriter = existing?["note_writer"] ?? client
        var colorWriter = existing?["color_writer"] ?? client
        let rev = try next()
        if kind == "delete" {
            if let existing, !deleted, Int(existing["rev"]!)! > base {
                try preserve(id, row, "Deleted while another browser had a newer version")
            }
            deleted = true
        } else if deleted {
            try preserve(id, incoming, "An older browser edited or imported a deleted highlight")
        } else if existing == nil {
            noteRev = rev
            colorRev = rev
        } else if kind == "seed" {
            let fields = ["note", "color", "anchor", "scope", "messageId", "recovery"]
            if try fields.contains(where: {
                try json(row[$0] ?? NSNull()) != json(incoming[$0] ?? NSNull())
            }) {
                try preserve(id, incoming, "Different existing copies had the same highlight ID")
            }
        } else {
            guard let fields = op["fields"] as? [String], !fields.isEmpty,
                fields.allSatisfy({ ["note", "color"].contains($0) })
            else { try fail("Invalid edit fields") }
            var conflict = false
            for field in fields {
                let fieldRev = field == "note" ? noteRev : colorRev
                let writer = field == "note" ? noteWriter : colorWriter
                if fieldRev > base && writer != client
                    && (row[field] as? String) != (incoming[field] as? String)
                {
                    conflict = true
                } else {
                    row[field] = incoming[field]
                    if field == "note" {
                        noteRev = rev
                        noteWriter = client
                    } else {
                        colorRev = rev
                        colorWriter = client
                    }
                }
            }
            if conflict {
                try preserve(
                    id, incoming, "Concurrent edits: the incoming version was preserved for review")
            }
        }
        try run(
            "INSERT OR REPLACE INTO records VALUES(?,?,?,?,?,?,?,?)",
            [
                key, try json(row), String(rev), deleted ? "1" : "0", String(noteRev),
                String(colorRev), noteWriter, colorWriter,
            ])
        try run("INSERT INTO applied VALUES(?,?)", [id, digest])
    }
    func exchange(_ request: [String: Any]) throws -> [String: Any] {
        let identity = try scalar("SELECT value FROM meta WHERE key='database'")
        if let expected = request["database"] as? String, expected != identity {
            try fail(
                "The shared database was replaced. Reconnect only after reviewing a backup; automatic merging is paused."
            )
        }
        let command = request["command"] as? String ?? "exchange"
        if command == "conflicts" {
            let after = request["after"] as? Int ?? 0
            let rows = try query(
                "SELECT * FROM conflicts WHERE seq>? ORDER BY seq LIMIT 5", [String(after)])
            return [
                "ok": true, "protocol": 1, "database": identity,
                "conflicts": try rows.map { r in
                    [
                        "seq": Int(r["seq"]!)!, "id": r["id"]!, "reason": r["reason"]!,
                        "row": try object(r["row"]!),
                    ] as [String: Any]
                },
            ]
        }
        guard command == "exchange", let ops = request["operations"] as? [[String: Any]],
            ops.count <= 25,
            let cursor = request["cursor"] as? Int, cursor >= 0
        else { try fail("Invalid exchange") }
        let client = try string(request, "client")
        try run("BEGIN IMMEDIATE")
        do {
            guard cursor <= Int(try scalar("SELECT value FROM meta WHERE key='seq'"))! else {
                try fail("Shared database revision moved backwards; restore requires review")
            }
            for op in ops { try apply(op, client: client) }
            let changes = try query(
                "SELECT row,rev,deleted FROM records WHERE rev>? ORDER BY rev LIMIT 5",
                [String(cursor)])
            let last = changes.last.flatMap { Int($0["rev"]!) } ?? cursor
            let more =
                try scalar(
                    "SELECT COUNT(*) FROM (SELECT 1 FROM records WHERE rev>? LIMIT 1)",
                    [String(last)]) != "0"
            let count = Int(try scalar("SELECT COUNT(*) FROM conflicts"))!
            let result: [String: Any] = [
                "ok": true, "protocol": 1, "database": identity,
                "ack": ops.map { $0["op"]! }, "cursor": last, "more": more, "conflictCount": count,
                "changes": try changes.map {
                    [
                        "row": try object($0["row"]!), "rev": Int($0["rev"]!)!,
                        "deleted": $0["deleted"] == "1",
                    ] as [String: Any]
                },
            ]
            // Check serialization before committing so oversized responses are never acknowledged.
            guard try json(result).utf8.count < 768 * 1024 else { try fail("Response too large") }
            try run("COMMIT")
            return result
        } catch {
            try? run("ROLLBACK")
            throw error
        }
    }
}
func readExactly(_ count: Int) throws -> Data {
    var data = Data()
    while data.count < count {
        guard let chunk = try FileHandle.standardInput.read(upToCount: count - data.count),
            !chunk.isEmpty
        else { try fail("Incomplete native message") }
        data.append(chunk)
    }
    return data
}
// Explicit installation; never invoked by a browser message. No Node/Python runtime.
if CommandLine.arguments.dropFirst().first == "--install" {
    do {
        guard CommandLine.arguments.count >= 3,
            CommandLine.arguments[2].range(of: "^[a-p]{32}$", options: .regularExpression) != nil
        else {
            try fail("Usage: glint-sync --install HELIUM_EXTENSION_ID [--dry-run]")
        }
        let fm = FileManager.default
        let support = fm.homeDirectoryForCurrentUser.appendingPathComponent(
            "Library/Application Support")
        let directory = support.appendingPathComponent("Glint")
        let destination = directory.appendingPathComponent("glint-sync")
        let database = directory.appendingPathComponent("highlights.sqlite").path
        let identity = "chrome-extension://\(CommandLine.arguments[2])/"
        var entries = [(URL, [String: Any])]()
        for (folder, permission) in [
            ("Mozilla", "allowed_extensions"), ("net.imput.helium", "allowed_origins"),
        ] {
            let path = support.appendingPathComponent(
                "\(folder)/NativeMessagingHosts/com.glint.sync.json")
            var allowed =
                permission == "allowed_extensions" ? ["persistent-highlighter@local"] : [identity]
            if fm.fileExists(atPath: path.path) {
                let previous = try object(String(contentsOf: path, encoding: .utf8))
                guard previous["name"] as? String == "com.glint.sync",
                    previous["path"] as? String == destination.path
                else {
                    try fail("Refusing to overwrite another helper registration")
                }
                if permission == "allowed_origins" {
                    allowed = Array(Set(allowed + (previous[permission] as? [String] ?? [])))
                        .sorted()
                }
            }
            entries.append(
                (
                    path,
                    [
                        "name": "com.glint.sync", "description": "Glint on-demand local sharing",
                        "path": destination.path, "type": "stdio", permission: allowed,
                    ]
                ))
        }
        print("Helper: \(destination.path)\nDatabase (preserved): \(database)")
        for (path, _) in entries { print("Registration: \(path.path)") }
        if !CommandLine.arguments.contains("--dry-run") {
            try fm.createDirectory(
                at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            let source = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL
            if source.path != destination.path {
                try Data(contentsOf: source).write(to: destination, options: .atomic)
                try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: destination.path)
            }
            try Data(json(["database": database]).utf8).write(
                to: directory.appendingPathComponent("config.json"), options: .atomic)
            for (path, registration) in entries {
                try fm.createDirectory(
                    at: path.deletingLastPathComponent(), withIntermediateDirectories: true,
                    attributes: [.posixPermissions: 0o700])
                try Data(json(registration).utf8).write(to: path, options: .atomic)
            }
            print(
                "Installed. Open Glint → Sync on this Mac → Connect this browser in Zen and Helium."
            )
        }
        exit(0)
    } catch {
        fputs(
            ((error as? Failure)?.message ?? "Installation failed; check directory permissions")
                + "\n", stderr)
        exit(1)
    }
}
do {
    let header = try readExactly(4)
    let length = header.withUnsafeBytes { Int($0.loadUnaligned(as: UInt32.self).littleEndian) }
    guard length > 0, length <= maxFrame else { try fail("Request too large") }
    let request = try object(String(decoding: readExactly(length), as: UTF8.self))
    guard request["protocol"] as? Int == 1 else {
        try fail("Update Glint and its helper together (protocol mismatch)")
    }
    let directory = URL(fileURLWithPath: CommandLine.arguments[0]).deletingLastPathComponent()
    let config = try object(
        String(contentsOf: directory.appendingPathComponent("config.json"), encoding: .utf8))
    let path = try string(config, "database")
    guard path.hasPrefix("/") else { try fail("Invalid database location") }
    let db = try Database(path)
    let result = try db.exchange(request)
    let data = Data(try json(result).utf8)
    var count = UInt32(data.count).littleEndian
    FileHandle.standardOutput.write(Data(bytes: &count, count: 4))
    FileHandle.standardOutput.write(data)
} catch {
    let message =
        (error as? Failure)?.message ?? "Cannot access the local helper configuration or database"
    let data = try! JSONSerialization.data(withJSONObject: [
        "ok": false, "error": message, "protocol": 1,
    ])
    var count = UInt32(data.count).littleEndian
    FileHandle.standardOutput.write(Data(bytes: &count, count: 4))
    FileHandle.standardOutput.write(data)
}
