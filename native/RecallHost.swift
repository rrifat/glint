import Darwin
import Foundation

// Separate from GlintSync: no library/database access, downloads or server.
// Browser port EOF, cancellation and timeout all terminate the inference child.
struct RecallFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
final class RecallHost {
    let root = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
        .deletingLastPathComponent()
    let state = NSLock(), output = NSLock()
    var active: String?, child: Process?, cancelled = false, closed = false
    func object(_ name: String) throws -> [String: Any] {
        guard
            let value = try JSONSerialization.jsonObject(
                with: Data(contentsOf: root.appendingPathComponent(name))) as? [String: Any]
        else { throw RecallFailure(message: "Run Set up English recall in Glint for Mac.") }
        return value
    }
    func send(_ value: [String: Any]) {
        output.lock()
        defer { output.unlock() }
        state.lock()
        let stopped = closed
        state.unlock()
        if stopped { return }
        guard let bytes = try? JSONSerialization.data(withJSONObject: value), bytes.count < 65536
        else { return }
        var count = UInt32(bytes.count).littleEndian
        do {
            try withUnsafeBytes(of: &count) {
                try FileHandle.standardOutput.write(contentsOf: Data($0))
            }
            try FileHandle.standardOutput.write(contentsOf: bytes)
        } catch { shutdown() }
    }
    func shutdown() {
        state.lock()
        closed = true
        let process = child
        if let process = process, process.isRunning { kill(process.processIdentifier, SIGKILL) }
        state.unlock()
        process?.waitUntilExit()
    }
    func handle(_ message: [String: Any]) {
        guard let id = message["id"] as? String, !id.isEmpty, id.utf8.count <= 64 else { return }
        let type = message["type"] as? String
        if type == "cancel" {
            state.lock()
            if active == id {
                cancelled = true
                if let p = child, p.isRunning { kill(p.processIdentifier, SIGKILL) }
            }
            state.unlock()
            return
        }
        if type == "status" || type == "models" {
            do {
                let store = try RecallModels(root: root)
                if type == "models" {
                    send(["id": id, "ok": true, "protocol": 1, "taskVersion": 1, "modelManager": 1,
                        "expressionRecall": 1,
                        "languageDiscovery": 1,
                        "models": store.rows(), "selectedModel": try store.selectedID() as Any? ?? NSNull()])
                } else {
                    if let value = message["modelId"], !(value is String) { throw RecallFailure(message: "Invalid local model.") }
                    let model = try store.resolve(message["modelId"] as? String)
                    send(["id": id, "ok": true, "protocol": 1, "taskVersion": 1, "modelManager": 1,
                        "expressionRecall": 1,
                        "languageDiscovery": 1,
                        "model": model.model, "modelId": model.id, "reviewModel": model.reviewModel,
                        "modelBytes": model.bytes])
                }
            } catch { send(["id": id, "ok": false, "error": error.localizedDescription]) }
            return
        }
        guard type == "generate" else {
            send(["id": id, "ok": false, "error": "Unknown local recall operation."])
            return
        }
        state.lock()
        guard active == nil && !closed else {
            state.unlock()
            send(["id": id, "ok": false, "error": "A local recall request is already running."])
            return
        }
        active = id
        cancelled = false
        state.unlock()
        DispatchQueue.global(qos: .utility).async { [self] in
            let result: [String: Any]
            do { result = try generate(message, id: id) } catch {
                result = ["id": id, "ok": false, "error": error.localizedDescription]
            }
            state.lock()
            active = nil
            child = nil
            state.unlock()
            send(result)
        }
    }
    func generate(_ message: [String: Any], id: String) throws -> [String: Any] {
        let taskVersion = message["taskVersion"] as? Int ?? 0
        let expression = taskVersion == 2
        let discovery = taskVersion == 3
        let structured = expression || discovery
        let passage = message["passage"] as? String ?? ""
        let candidates = message["candidates"] as? [[String: Any]] ?? []
        guard structured || taskVersion == 1 && passage.utf16.count <= 1200 && (1...12).contains(candidates.count)
        else { throw RecallFailure(message: "Invalid local recall source.") }
        let source = passage as NSString
        for c in structured ? [] : candidates {
            guard let start = c["start"] as? Int, let end = c["end"] as? Int,
                start >= 0, end > start, end <= source.length,
                let text = c["text"] as? String, !text.isEmpty, text.utf16.count <= 60,
                source.substring(with: NSRange(location: start, length: end - start)) == text
            else { throw RecallFailure(message: "Invalid local recall phrase.") }
        }
        // Cross-browser lock: never load two models simultaneously on this Mac.
        let lockFile = root.appendingPathComponent("inference.lock").path
        let fd = open(lockFile, O_RDWR | O_CREAT | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw RecallFailure(message: "Could not prepare local recall.") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            throw RecallFailure(
                message:
                    "Local recall is running in another window or browser. Try again when it finishes."
            )
        }
        defer { flock(fd, LOCK_UN) }
        if let value = message["modelId"], !(value is String) { throw RecallFailure(message: "Invalid local model.") }
        let store = try RecallModels(root: root)
        let model = try store.resolve(message["modelId"] as? String)
        let task = try object("recall-task.json")
        guard task["version"] as? Int == 1, let system = task["system"] as? String,
            let instruction = task["instruction"] as? String
        else {
            throw RecallFailure(message: "Update local recall using Glint for Mac.")
        }
        let escaped: (String) -> String = { $0.replacingOccurrences(of: "<|", with: "< | ") }
        let choices = candidates.enumerated().map {
            "\($0.offset): \(escaped($0.element["text"] as! String))"
        }.joined(separator: "\n")
        let request = expression ? try ExpressionRequest.prepare(message, task: task) : nil
        let discoveryRequest = discovery ? try DiscoveryRequest.prepare(message, task: task) : nil
        let content = discoveryRequest?.content ?? request?.content ?? "\(instruction)\nSOURCE:\n\(escaped(passage))\nCANDIDATES:\n\(choices)"
        let prompt =
            "<|im_start|>system\n\(discoveryRequest?.system ?? request?.system ?? system)<|im_end|>\n<|im_start|>user\n\(content)<|im_end|>\n<|im_start|>assistant\n" + (model.template == "qwen3" ? "<think>\n\n</think>\n\n" : "")
        let grammar =
            discoveryRequest?.grammar ?? (request == nil ? "root ::= "
            + (candidates.indices.map { "\"\($0)\"" } + ["\"NONE\""]).joined(separator: " | ") : request!.grammar)
        let process = Process()
        let input = Pipe()
        let stdout = Pipe()
        process.executableURL = store.runtime
        process.arguments = [
            "-m", store.modelFile(model).path,
            "--offline", "--device", "none", "-ngl", "0", "-t", "2", "-tb", "2",
            "--poll", "0", "--poll-batch", "0", "--prio", "-1", "-c", structured ? "2048" : "1024", "-b", "256", "-ub",
            "128",
            "--no-repack", "--no-conversation", "--no-display-prompt", "--no-escape", "--no-warmup",
            // This completion executable prints its answer through the logger;
            // --log-disable suppresses stdout too. Discard stderr separately.
            "--no-context-shift", "--simple-io", "-n", discovery ? "256" : request?.tokens ?? "8", "--temp", request?.temperature ?? "0", "--seed", expression ? String(arc4random_uniform(2147483647)) : "42",
            "--top-k", "20", "--top-p", "0.9", "--min-p", "0",
            "--grammar", grammar, "-f", "/dev/stdin",
        ]
        // Engine configuration cannot be supplied by source text or browser messages.
        process.environment = [
            "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8", "TMPDIR": NSTemporaryDirectory(),
        ]
        process.standardInput = input
        process.standardOutput = stdout
        process.standardError = FileHandle.nullDevice
        state.lock()
        if closed || cancelled {
            state.unlock()
            throw RecallFailure(message: "Local recall cancelled.")
        }
        do {
            try process.run()
            child = process
            state.unlock()
        } catch {
            state.unlock()
            throw RecallFailure(
                message: "Could not start the local model. Run Set up English recall again.")
        }
        var timedOut = false
        let timer = DispatchSource.makeTimerSource(queue: DispatchQueue.global(qos: .utility))
        timer.schedule(deadline: .now() + 30)
        timer.setEventHandler { [self] in
            state.lock()
            timedOut = true
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            state.unlock()
        }
        timer.resume()
        defer {
            timer.cancel()
            if process.isRunning { kill(process.processIdentifier, SIGKILL) }
            process.waitUntilExit()
        }
        do {
            try input.fileHandleForWriting.write(contentsOf: Data(prompt.utf8))
            try input.fileHandleForWriting.close()
        } catch { throw RecallFailure(message: "Could not pass the source to the local model.") }
        // Each task bounds generated tokens; also cap a damaged engine's output.
        var bytes = Data()
        while let chunk = try stdout.fileHandleForReading.read(upToCount: 1024), !chunk.isEmpty {
            bytes.append(chunk)
            if bytes.count > (structured ? 8192 : 4096) {
                throw RecallFailure(message: "The local model returned an invalid response.")
            }
        }
        process.waitUntilExit()
        state.lock()
        let stopped = cancelled
        let expired = timedOut
        state.unlock()
        if stopped { throw RecallFailure(message: "Local recall cancelled.") }
        if expired {
            throw RecallFailure(message: "Local recall took too long. Try a shorter passage.")
        }
        guard process.terminationStatus == 0 else {
            throw RecallFailure(
                message:
                    "The local model could not complete this draft. Try a shorter passage or run setup again."
            )
        }
        let text =
            String(data: bytes, encoding: .utf8)?.replacingOccurrences(
                of: "[end of text]", with: ""
            ).trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if discovery {
            let discoveries = try DiscoveryRequest.result(text, quote: message["quote"] as! String)
            return ["id": id, "ok": true, "discoveries": discoveries, "protocol": 1, "taskVersion": 3, "modelId": model.id,
                "reviewModel": model.reviewModel.replacingOccurrences(of: "source-gap-v2", with: "discovery-v1")]
        }
        if expression {
            let draft = try ExpressionRequest.result(text, quote: message["quote"] as! String,
                exampleRequired: (message["options"] as? [String: Any])?["detail"] as? String == "example",
                target: message["targetExpression"] as? String)
            return ["id": id, "ok": true, "draft": draft, "protocol": 1, "taskVersion": 2, "modelId": model.id,
                "reviewModel": model.reviewModel.replacingOccurrences(of: "source-gap-v2", with: "expression-v1")]
        }
        if text == "NONE" {
            return ["id": id, "ok": true, "choice": "NONE", "protocol": 1, "taskVersion": 1, "modelId": model.id, "reviewModel": model.reviewModel]
        }
        guard let choice = Int(text), candidates.indices.contains(choice), String(choice) == text
        else {
            throw RecallFailure(
                message: "The local model could not choose a valid source phrase. Try again.")
        }
        return ["id": id, "ok": true, "choice": choice, "protocol": 1, "taskVersion": 1, "modelId": model.id, "reviewModel": model.reviewModel]
    }
}
func readExact(_ count: Int) throws -> Data? {
    var bytes = Data()
    while bytes.count < count {
        guard let part = try FileHandle.standardInput.read(upToCount: count - bytes.count),
            !part.isEmpty
        else {
            if bytes.isEmpty { return nil }
            throw RecallFailure(message: "Incomplete native frame.")
        }
        bytes.append(part)
    }
    return bytes
}
@main struct RecallMain {
    static func main() {
        umask(0o077)
        signal(SIGPIPE, SIG_IGN)
        let host = RecallHost()
        do {
            while let header = try readExact(4) {
                let size = header.enumerated().reduce(UInt32(0)) {
                    $0 | UInt32($1.element) << UInt32($1.offset * 8)
                }
                guard size > 0, size <= 16384, let bytes = try readExact(Int(size)),
                    let message = try JSONSerialization.jsonObject(with: bytes) as? [String: Any]
                else { break }
                host.handle(message)
            }
        } catch { /* A closed/malformed browser channel terminates work. */  }
        host.shutdown()
    }
}
