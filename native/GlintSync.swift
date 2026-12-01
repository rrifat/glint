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
        ["page", "message", "document", "conversation"].contains(row["scope"] as? String ?? ""),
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
    if let archived = row["archived"] {
        guard archived is Bool else { try fail("Invalid archive state") }
    }
    if let context = row["context"] { try validateContext(context) }
    if let review = row["review"] { try validateReview(review) }
    if let sheet = row["learningSheet"] { try validateLearningSheet(sheet) }
    let scope = row["scope"] as? String ?? ""
    if scope == "document" {
        guard row["provider"] as? String == "chatgpt", row["messageId"] is NSNull,
            let source = row["source"] as? [String: Any],
            source["kind"] as? String == "chatgpt-file",
            let key = source["key"] as? String, key.utf16.count <= 4096,
            let name = source["name"] as? String
        else { try fail("Invalid document source") }
        let parts = key.split(separator: ":", maxSplits: 4, omittingEmptySubsequences: false).map(
            String.init)
        guard parts.count == 5, parts[0] == "chatgpt-file", !parts[1].isEmpty,
            !parts[2].isEmpty, parts[3].range(of: "^[0-9]+$", options: .regularExpression) != nil,
            !parts[4].isEmpty, !key.contains("\n"), !key.contains("\r"),
            row["conversation"] as? String == "chatgpt:conversation:\(parts[1])",
            name == parts[4]
        else { try fail("Invalid document source") }
    } else {
        guard row["source"] == nil else { try fail("Unexpected document source") }
        if scope == "conversation" {
            guard row["provider"] as? String == "chatgpt", row["messageId"] is NSNull,
                (row["conversation"] as? String ?? "").hasPrefix("chatgpt:conversation:")
            else { try fail("Invalid conversation source") }
        }
    }
}
func validateContext(_ value: Any) throws {
    guard let c = value as? [String: Any], let captured = c["capturedAt"] as? Double,
        captured.isFinite, captured >= 0, captured <= 8_640_000_000_000_000,
        captured.rounded() == captured,
        ["generic", "provider", "document"].contains(c["method"] as? String ?? ""),
        ["complete", "partial", "missing"].contains(c["status"] as? String ?? ""),
        let truncated = c["truncated"] as? [String],
        truncated.allSatisfy({
            ["heading", "before", "after", "question", "location"].contains($0)
        })
    else { try fail("Invalid context snapshot") }
    for (field, limit) in [
        ("heading", 1000), ("before", 1000), ("after", 1000), ("question", 2000),
        ("location", 1000),
    ] {
        if let value = c[field] {
            guard let text = value as? String, text.unicodeScalars.count <= limit else {
                try fail("Oversized context snapshot")
            }
        }
    }
}
func validateReview(_ value: Any) throws {
    guard let review = value as? [String: Any], review["enabled"] is Bool,
        let question = review["question"] as? String, question.unicodeScalars.count <= 2000,
        let answer = review["answer"] as? String, answer.unicodeScalars.count <= 2000
    else { try fail("Invalid review material") }
    for field in ["enabledAt", "updatedAt"] {
        guard let date = review[field] as? Double, date.isFinite, date >= 0,
            date <= 8_640_000_000_000_000, date.rounded() == date
        else { try fail("Invalid review date") }
    }
    if let value = review["generated"] {
        guard let generated = value as? [String: Any], let model = generated["model"] as? String,
            model.unicodeScalars.count <= 200,
            let revision = generated["sourceRevision"] as? String,
            revision.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
            let date = generated["generatedAt"] as? Double, date.isFinite, date >= 0,
            date <= 8_640_000_000_000_000, date.rounded() == date
        else { try fail("Invalid generated review provenance") }
    }
}
func validateLearningSheet(_ value: Any) throws {
    guard let sheet = value as? [String: Any], sheet["version"] as? Int == 1,
        let entries = sheet["entries"] as? [[String: Any]], entries.count <= 32,
        try json(sheet).utf8.count <= 64 * 1024 else { try fail("Invalid or oversized study sheet") }
    func hash(_ value: Any?) -> Bool {
        (value as? String)?.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil
    }
    func date(_ value: Any?) -> Bool {
        guard let n = value as? Double else { return false }
        return n.isFinite && n >= 0 && n <= 8_640_000_000_000_000 && n.rounded() == n
    }
    guard hash(sheet["sourceRevision"]), date(sheet["updatedAt"]) else { try fail("Invalid study sheet revision") }
    var ids = Set<String>(), cards = Set<String>()
    for entry in entries {
        let identity = try string(entry, "id")
        guard ids.insert(identity).inserted,
            let expression = entry["expression"] as? String,
            !expression.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
            let source = entry["source"] as? [String: Any], hash(source["revision"]),
            let start = source["start"] as? Int, let end = source["end"] as? Int,
            let quote = source["quote"] as? String, quote.unicodeScalars.count <= 32000,
            start >= 0, end - start == quote.utf16.count,
            let provenance = entry["provenance"] as? [String: [String: Any]],
            let card = entry["card"] as? [String: Any],
            ["english", "bangla"].contains(card["cueLanguage"] as? String ?? ""),
            card["answer"] as? String == expression
        else { try fail("Invalid study entry") }
        let cardID = try string(card, "id")
        guard cards.insert(cardID).inserted else { try fail("Duplicate study card") }
        try validateReview(card)
        if card["enabled"] as? Bool == true && (card["question"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { try fail("Unfinished study card") }
        for field in ["expression", "englishMeaning", "banglaMeaning", "example", "notes"] {
            guard let text = entry[field] as? String, text.unicodeScalars.count <= (field == "expression" ? 200 : 2000),
                let p = provenance[field], ["source", "manual", "model"].contains(p["kind"] as? String ?? ""),
                date(p["at"]), hash(p["sourceRevision"])
            else { try fail("Invalid study field") }
            if p["kind"] as? String == "model" {
                guard let model = p["model"] as? String, !model.isEmpty, model.unicodeScalars.count <= 200 else { try fail("Invalid study model provenance") }
            }
        }
    }
}
func validateMetadata(_ row: [String: Any], entity: String) throws {
    _ = try string(row, "id")
    if entity == "review-event" {
        _ = try string(row, "conversation")
        _ = try string(row, "highlightId")
        if row["cardId"] != nil { _ = try string(row, "cardId") }
        guard let at = row["at"] as? Double, at.isFinite, at >= 0, at <= 8_640_000_000_000_000,
            at.rounded() == at,
            ["remembered", "again", "reset"].contains(row["action"] as? String ?? ""),
            try json(row).utf8.count <= maxRow
        else { try fail("Invalid review event") }
        return
    }
    guard let updated = row["updatedAt"] as? Double, updated.isFinite,
        updated >= 0, updated <= 8_640_000_000_000_000, updated.rounded() == updated,
        try json(row).utf8.count <= maxRow
    else { try fail("Invalid organisation timestamp") }
    if entity == "collection" {
        guard let name = row["name"] as? String, !name.isEmpty,
            name == name.trimmingCharacters(in: .whitespacesAndNewlines),
            name.unicodeScalars.count <= 160,
            let description = row["description"] as? String,
            description.unicodeScalars.count <= 2000,
            row["deleted"] is Bool
        else { try fail("Invalid collection") }
    } else {
        let conversation = try string(row, "conversation")
        let highlight = try string(row, "highlightId")
        let collection = try string(row, "collectionId")
        // Compare decoded IDs: JSON escaping differs between Swift and JavaScript.
        guard let encoded = (row["id"] as? String)?.data(using: .utf8),
            let ids = try JSONSerialization.jsonObject(with: encoded) as? [String],
            ids == [conversation, highlight, collection], row["active"] is Bool
        else { try fail("Invalid collection membership") }
    }
}
final class Database {
    var db: OpaquePointer?
    let path: String
    init(_ path: String) throws {
        self.path = path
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
            guard
                ["1", "2", "3", "4", "5", "6", "7"].contains(
                    try scalar("SELECT value FROM meta WHERE key='schema'"))
            else {
                try fail("Unsupported database version")
            }
            try run(
                "CREATE TABLE IF NOT EXISTS records (key TEXT PRIMARY KEY, row TEXT NOT NULL, rev INTEGER NOT NULL, deleted INTEGER NOT NULL, note_rev INTEGER NOT NULL, color_rev INTEGER NOT NULL, note_writer TEXT NOT NULL, color_writer TEXT NOT NULL)"
            )
            try run("CREATE INDEX IF NOT EXISTS records_revision ON records(rev)")
            try run(
                "CREATE TABLE IF NOT EXISTS palette_colors (color TEXT PRIMARY KEY, rev INTEGER NOT NULL, deleted INTEGER NOT NULL)"
            )
            try run("CREATE INDEX IF NOT EXISTS palette_revision ON palette_colors(rev)")
            // Colour names: one last-writer-wins row per colour; an empty label clears it.
            try run(
                "CREATE TABLE IF NOT EXISTS colour_labels (color TEXT PRIMARY KEY, row TEXT NOT NULL, rev INTEGER NOT NULL)"
            )
            try run("CREATE INDEX IF NOT EXISTS colour_label_revision ON colour_labels(rev)")
            try run(
                "CREATE TABLE IF NOT EXISTS applied (id TEXT PRIMARY KEY, digest TEXT NOT NULL)")
            try run(
                "CREATE TABLE IF NOT EXISTS conflicts (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, row TEXT NOT NULL, reason TEXT NOT NULL)"
            )
            try run(
                "CREATE TABLE IF NOT EXISTS organisation (key TEXT PRIMARY KEY, entity TEXT NOT NULL, row TEXT NOT NULL, rev INTEGER NOT NULL, writer TEXT NOT NULL)"
            )
            try run("CREATE INDEX IF NOT EXISTS organisation_revision ON organisation(rev)")
            try run(
                "CREATE TABLE IF NOT EXISTS annotation_fields (key TEXT NOT NULL, field TEXT NOT NULL, rev INTEGER NOT NULL, writer TEXT NOT NULL, PRIMARY KEY(key,field))"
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
        if ["organisation-seed", "organisation-edit"].contains(kind) {
            guard let entity = op["entity"] as? String,
                ["collection", "membership", "review-event"].contains(entity),
                let incoming = op["row"] as? [String: Any], let base = op["base"] as? Int, base >= 0
            else { try fail("Invalid organisation operation") }
            try validateMetadata(incoming, entity: entity)
            let digest = SHA256.hash(data: Data((client + (try json(op))).utf8)).map {
                String(format: "%02x", $0)
            }.joined()
            if let previous = try query("SELECT digest FROM applied WHERE id=?", [id]).first {
                guard previous["digest"] == digest else {
                    try fail("Operation ID reused with different data")
                }
                return
            }
            let key = try json([entity, incoming["id"]!])
            let existing = try query("SELECT * FROM organisation WHERE key=?", [key]).first
            let differs = try existing.map { try $0["row"]! != json(incoming) } ?? true
            if entity == "review-event", existing != nil, differs {
                try fail("A review event ID cannot be reused")
            }
            if let existing, differs,
                kind == "organisation-seed"
                    || (Int(existing["rev"]!)! > base && existing["writer"] != client)
            {
                // Preserve a whole entity conflict; memberships are independent entities.
                try preserve(
                    id, incoming.merging(["organisationEntity": entity]) { _, new in new },
                    "Concurrent organisation changes: incoming data retained for review")
            } else if differs {
                try run(
                    "INSERT OR REPLACE INTO organisation VALUES(?,?,?,?,?)",
                    [key, entity, try json(incoming), String(try next()), client])
            }
            try run("INSERT INTO applied VALUES(?,?)", [id, digest])
            return
        }
        if ["palette-seed", "palette-add", "palette-delete"].contains(kind) {
            guard let color = op["color"] as? String,
                color.range(of: "^#[0-9a-f]{6}$", options: .regularExpression) != nil
            else { try fail("Invalid saved custom colour") }
            let digest = SHA256.hash(data: Data((client + (try json(op))).utf8)).map {
                String(format: "%02x", $0)
            }.joined()
            if let previous = try query("SELECT digest FROM applied WHERE id=?", [id]).first {
                guard previous["digest"] == digest else {
                    try fail("Operation ID reused with different data")
                }
                return
            }
            let existing = try query("SELECT rev FROM palette_colors WHERE color=?", [color]).first
            if kind != "palette-seed" || existing == nil {
                let rev = try next()
                try run(
                    "INSERT OR REPLACE INTO palette_colors VALUES(?,?,?)",
                    [
                        color, String(rev), kind == "palette-delete" ? "1" : "0",
                    ])
            }
            try run("INSERT INTO applied VALUES(?,?)", [id, digest])
            return
        }
        if ["label-seed", "label-set"].contains(kind) {
            guard let color = op["color"] as? String,
                color.range(of: "^#[0-9a-f]{6}$", options: .regularExpression) != nil,
                let label = op["label"] as? String, label.utf16.count <= 64,
                kind == "label-set" || !label.isEmpty
            else { try fail("Invalid colour name") }
            let digest = SHA256.hash(data: Data((client + (try json(op))).utf8)).map {
                String(format: "%02x", $0)
            }.joined()
            if let previous = try query("SELECT digest FROM applied WHERE id=?", [id]).first {
                guard previous["digest"] == digest else {
                    try fail("Operation ID reused with different data")
                }
                return
            }
            let incoming = try json(["color": color, "label": label])
            let existing = try query("SELECT row FROM colour_labels WHERE color=?", [color]).first?["row"]
            if existing != incoming {
                // A seed never overrides a shared name. It re-emits the shared
                // row instead, so a browser whose seed was queued adopts it.
                try run(
                    "INSERT OR REPLACE INTO colour_labels VALUES(?,?,?)",
                    [color, kind == "label-seed" ? existing ?? incoming : incoming, String(try next())])
            }
            try run("INSERT INTO applied VALUES(?,?)", [id, digest])
            return
        }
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
            for field in ["context", "archived", "review", "learningSheet"] {
                try run(
                    "INSERT OR REPLACE INTO annotation_fields VALUES(?,?,?,?)",
                    [key, field, String(rev), client])
            }
        } else if kind == "seed" {
            let fields = [
                "note", "color", "anchor", "scope", "messageId", "recovery", "source", "context",
                "archived", "review", "learningSheet",
            ]
            if try fields.contains(where: {
                try json(row[$0] ?? NSNull()) != json(incoming[$0] ?? NSNull())
            }) {
                try preserve(id, incoming, "Different existing copies had the same highlight ID")
            }
        } else {
            guard let fields = op["fields"] as? [String], !fields.isEmpty,
                fields.allSatisfy({
                    ["note", "color", "context", "archived", "review", "learningSheet"].contains($0)
                })
            else { try fail("Invalid edit fields") }
            var conflict = false
            for field in fields {
                let extra = try query(
                    "SELECT rev,writer FROM annotation_fields WHERE key=? AND field=?",
                    [key, field]
                ).first
                let fieldRev =
                    field == "note"
                    ? noteRev
                    : field == "color" ? colorRev : Int(extra?["rev"] ?? existing?["rev"] ?? "0")!
                let writer =
                    field == "note"
                    ? noteWriter : field == "color" ? colorWriter : extra?["writer"] ?? ""
                let differs = try json(row[field] ?? NSNull()) != json(incoming[field] ?? NSNull())
                if fieldRev > base && writer != client && differs {
                    conflict = true
                } else {
                    row[field] = incoming[field]
                    if field == "note" {
                        noteRev = rev
                        noteWriter = client
                    } else if field == "color" {
                        colorRev = rev
                        colorWriter = client
                    } else {
                        try run(
                            "INSERT OR REPLACE INTO annotation_fields VALUES(?,?,?,?)",
                            [key, field, String(rev), client])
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
    func backupOrganisation(_ suffix: String = "before-organisation") throws {
        let destination = path + "." + suffix + ".sqlite"
        if FileManager.default.fileExists(atPath: destination) { return }
        let temporary = destination + "." + UUID().uuidString
        var target: OpaquePointer?
        guard
            sqlite3_open_v2(temporary, &target, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE, nil)
                == SQLITE_OK
        else {
            if let target { sqlite3_close(target) }
            try fail("Cannot create pre-upgrade sync backup; pending changes remain local")
        }
        defer {
            sqlite3_close(target)
            try? FileManager.default.removeItem(atPath: temporary)
        }
        guard let backup = sqlite3_backup_init(target, "main", db, "main") else {
            try fail("Cannot initialise pre-upgrade sync backup")
        }
        let status = sqlite3_backup_step(backup, -1)
        let finished = sqlite3_backup_finish(backup)
        guard status == SQLITE_DONE, finished == SQLITE_OK else {
            try fail(
                "Cannot complete pre-upgrade sync backup; retry after other browsers finish sharing"
            )
        }
        do { try FileManager.default.moveItem(atPath: temporary, toPath: destination) } catch {
            if !FileManager.default.fileExists(atPath: destination) { throw error }
        }
    }
    func exchange(_ request: [String: Any]) throws -> [String: Any] {
        let identity = try scalar("SELECT value FROM meta WHERE key='database'")
        if let expected = request["database"] as? String, expected != identity {
            try fail(
                "The shared database was replaced. Reconnect only after reviewing a backup; automatic merging is paused."
            )
        }
        let command = request["command"] as? String ?? "exchange"
        let sourceCapable = (request["annotationSchema"] as? Int ?? 2) >= 3
        let learningCapable = (request["learningSchema"] as? Int ?? 0) >= 1
        let reviewCapable = (request["organisationSchema"] as? Int ?? 0) >= 2
        let organisationCapable = (request["organisationSchema"] as? Int ?? 0) >= 1
        let paletteCapable = (request["paletteSchema"] as? Int ?? 0) >= 1
        let labelCapable = (request["labelSchema"] as? Int ?? 0) >= 1
        if command == "conflicts" {
            try run("BEGIN")
            let schema = try scalar("SELECT value FROM meta WHERE key='schema'")
            if !sourceCapable && schema != "1" {
                try fail(
                    "Update Glint in this browser: shared highlights require annotation schema 3")
            }
            if !labelCapable && schema == "7" { try fail("Update Glint in this browser to sync colour names") }
            if !learningCapable && ["6", "7"].contains(schema) { try fail("Update Glint to sync study sheets and cards") }
            if !reviewCapable && ["5", "6", "7"].contains(schema) { try fail("Update Glint to sync review progress") }
            if !organisationCapable && ["4", "5", "6", "7"].contains(schema) {
                try fail("Update Glint in this browser to sync context and collections")
            }
            if !paletteCapable && ["3", "4", "5", "6", "7"].contains(schema) {
                try fail("Update Glint in this browser to sync saved custom colours")
            }
            let after = request["after"] as? Int ?? 0
            let rows = try query(
                "SELECT * FROM conflicts WHERE seq>? ORDER BY seq LIMIT 5", [String(after)])
            let result: [String: Any] = [
                "ok": true, "protocol": 1, "annotationSchema": 3,
                "paletteSchema": 1, "organisationSchema": 2, "learningSchema": 1, "labelSchema": 1,
                "database": identity,
                "conflicts": try rows.map { r in
                    [
                        "seq": Int(r["seq"]!)!, "id": r["id"]!, "reason": r["reason"]!,
                        "row": try object(r["row"]!),
                    ] as [String: Any]
                },
            ]
            try run("COMMIT")
            return result
        }
        guard command == "exchange", let ops = request["operations"] as? [[String: Any]],
            ops.count <= 25,
            let cursor = request["cursor"] as? Int, cursor >= 0
        else { try fail("Invalid exchange") }
        let client = try string(request, "client")
        let hasLearning = ops.contains { op in
            guard let row = op["row"] as? [String: Any] else { return false }
            return row["learningSheet"] != nil || (op["entity"] as? String == "review-event" && row["cardId"] != nil)
        }
        let hasReview = ops.contains { op in
            op["entity"] as? String == "review-event"
                || (op["row"] as? [String: Any])?["review"] != nil
        }
        let hasOrganisation = ops.contains { op in
            if (op["kind"] as? String ?? "").hasPrefix("organisation-") { return true }
            guard let row = op["row"] as? [String: Any] else { return false }
            return row["context"] != nil || row["archived"] != nil || row["review"] != nil || row["learningSheet"] != nil
        }
        let hasLabels = ops.contains { ($0["kind"] as? String ?? "").hasPrefix("label-") }
        let beforeSchema = try scalar("SELECT value FROM meta WHERE key='schema'")
        if labelCapable && hasLabels && beforeSchema != "7" { try backupOrganisation("before-labels") }
        if learningCapable && hasLearning && !["6", "7"].contains(beforeSchema) { try backupOrganisation("before-learning") }
        if reviewCapable && hasReview && !["5", "6", "7"].contains(beforeSchema) {
            try backupOrganisation("before-review")
        }
        if organisationCapable && hasOrganisation && !["4", "5", "6", "7"].contains(beforeSchema) {
            try backupOrganisation()
        }
        try run("BEGIN IMMEDIATE")
        do {
            let hasSources = ops.contains { op in
                guard let row = op["row"] as? [String: Any] else { return false }
                return ["document", "conversation"].contains(row["scope"] as? String ?? "")
            }
            let schema = try scalar("SELECT value FROM meta WHERE key='schema'")
            if !sourceCapable && (hasSources || schema != "1") {
                try fail(
                    "Update Glint in this browser: shared highlights require annotation schema 3")
            }
            let hasPalette = ops.contains {
                ["palette-seed", "palette-add", "palette-delete"].contains(
                    $0["kind"] as? String ?? "")
            }
            if !labelCapable && (hasLabels || schema == "7") {
                try fail("Update Glint in this browser to sync colour names")
            }
            if !learningCapable && (hasLearning || ["6", "7"].contains(schema)) { try fail("Update Glint to sync study sheets and cards") }
            if !reviewCapable && (hasReview || ["5", "6", "7"].contains(schema)) {
                try fail("Update Glint to sync review progress")
            }
            if !organisationCapable && (hasOrganisation || ["4", "5", "6", "7"].contains(schema)) {
                try fail("Update Glint in this browser to sync context and collections")
            }
            if !paletteCapable && (hasPalette || ["3", "4", "5", "6", "7"].contains(schema)) {
                try fail("Update Glint in this browser to sync saved custom colours")
            }
            guard cursor <= Int(try scalar("SELECT value FROM meta WHERE key='seq'"))! else {
                try fail("Shared database revision moved backwards; restore requires review")
            }
            for op in ops { try apply(op, client: client) }
            // The tables remain compatible, but an old helper must refuse this
            // database rather than serve source-bound records to an old client.
            let required = hasLabels ? 7 : hasLearning ? 6 : hasReview ? 5 : hasOrganisation ? 4 : hasPalette ? 3 : hasSources ? 2 : 1
            if required > (Int(schema) ?? 1) {
                try run("UPDATE meta SET value=? WHERE key='schema'", [String(required)])
            }
            let changes = try query(
                "SELECT kind,row,rev,deleted FROM (SELECT 'annotation' AS kind,row,rev,deleted FROM records WHERE rev>? UNION ALL SELECT 'palette' AS kind,color AS row,rev,deleted FROM palette_colors WHERE rev>? UNION ALL SELECT entity AS kind,row,rev,0 AS deleted FROM organisation WHERE rev>? UNION ALL SELECT 'label' AS kind,row,rev,0 AS deleted FROM colour_labels WHERE rev>?) ORDER BY rev LIMIT 5",
                [String(cursor), String(cursor), String(cursor), String(cursor)])
            let last = changes.last.flatMap { Int($0["rev"]!) } ?? cursor
            let more =
                try scalar(
                    "SELECT COUNT(*) FROM (SELECT rev FROM records WHERE rev>? UNION ALL SELECT rev FROM palette_colors WHERE rev>? UNION ALL SELECT rev FROM organisation WHERE rev>? UNION ALL SELECT rev FROM colour_labels WHERE rev>? LIMIT 1)",
                    [String(last), String(last), String(last), String(last)]) != "0"
            let count = Int(try scalar("SELECT COUNT(*) FROM conflicts"))!
            let result: [String: Any] = [
                "ok": true, "protocol": 1, "annotationSchema": 3,
                "paletteSchema": 1, "organisationSchema": 2, "learningSchema": 1, "labelSchema": 1,
                "database": identity,
                "ack": ops.map { $0["op"]! }, "cursor": last, "more": more, "conflictCount": count,
                "changes": try changes.filter { $0["kind"] == "annotation" }.map {
                    [
                        "row": try object($0["row"]!), "rev": Int($0["rev"]!)!,
                        "deleted": $0["deleted"] == "1",
                    ] as [String: Any]
                },
                "organisationChanges": try changes.filter {
                    ["collection", "membership", "review-event"].contains($0["kind"]!)
                }.map {
                    ["entity": $0["kind"]!, "row": try object($0["row"]!), "rev": Int($0["rev"]!)!]
                        as [String: Any]
                },
                "labelChanges": try changes.filter { $0["kind"] == "label" }.map {
                    try object($0["row"]!).merging(["rev": Int($0["rev"]!)!]) { _, new in new }
                },
                "paletteChanges": changes.filter { $0["kind"] == "palette" }.map {
                    [
                        "color": $0["row"]!, "rev": Int($0["rev"]!)!,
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
// Setup belongs to Glint for Mac. Keep native messaging restricted to data exchange.
if CommandLine.arguments.dropFirst().first == "--install" {
    fputs(
        "Open Glint for Mac and choose Set up browsers. The helper no longer performs installation.\n",
        stderr)
    exit(1)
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
        "ok": false, "error": message, "protocol": 1, "annotationSchema": 3,
    ])
    var count = UInt32(data.count).littleEndian
    FileHandle.standardOutput.write(Data(bytes: &count, count: 4))
    FileHandle.standardOutput.write(data)
}
