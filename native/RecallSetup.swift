import CryptoKit
import Darwin
import Foundation

struct RecallRuntime: Decodable {
    let url: String
    let bytes: Int64
    let sha256: String
}
struct RecallAssets: Decodable {
    let protocolVersion: Int
    let revision: String
    let modelBytes: Int64
    let modelSha256: String
    let modelURL: String
    let runtimes: [String: RecallRuntime]
    enum CodingKeys: String, CodingKey {
        case protocolVersion = "protocol"
        case revision, modelBytes, modelSha256, modelURL, runtimes
    }
}
final class RecallSetupControl {
    private let lock = NSLock()
    private var stopped = false
    private var task: URLSessionTask?
    func cancel() { lock.lock(); stopped = true; task?.cancel(); lock.unlock() }
    func register(_ value: URLSessionTask) { lock.lock(); task = value; if stopped { value.cancel() }; lock.unlock() }
    func check() throws {
        lock.lock(); let cancelled = stopped; lock.unlock()
        if cancelled { throw SetupError(message: "Model download cancelled. Existing models are unchanged.") }
    }
}
final class RecallDownload: NSObject, URLSessionDownloadDelegate {
    let destination: URL, expected: Int64, progress: (String) -> Void
    let complete = DispatchSemaphore(value: 0)
    var failure: Error?
    var lastPercent = -1
    let control: RecallSetupControl?
    init(destination: URL, expected: Int64, progress: @escaping (String) -> Void, control: RecallSetupControl? = nil) {
        self.destination = destination
        self.expected = expected
        self.progress = progress
        self.control = control
    }
    func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask,
        didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64
    ) {
        if totalBytesWritten > expected { downloadTask.cancel() }
        let percent = Int(min(100, totalBytesWritten * 100 / max(1, expected)))
        if percent != lastPercent {
            lastPercent = percent
            progress("Downloading local recall… \(percent)% of this file")
        }
    }
    func urlSession(
        _ session: URLSession, downloadTask: URLSessionDownloadTask,
        didFinishDownloadingTo location: URL
    ) {
        do {
            guard (downloadTask.response as? HTTPURLResponse)?.statusCode == 200 else {
                throw SetupError(message: "The model download failed. Try setup again.")
            }
            try FileManager.default.moveItem(at: location, to: destination)
        } catch { failure = error }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?)
    {
        if let error = error { failure = error }
        complete.signal()
    }
    func fetch(_ address: String) throws {
        guard let url = URL(string: address), url.scheme == "https", url.user == nil,
            url.password == nil
        else {
            throw SetupError(message: "Invalid local model download address.")
        }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.timeoutIntervalForResource = 600
        let session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        try control?.check()
        let task = session.downloadTask(with: url)
        control?.register(task); task.resume()
        guard complete.wait(timeout: .now() + 610) == .success else {
            throw SetupError(message: "The download timed out. Run Set up English recall again.")
        }
        try control?.check()
        if let error = failure { throw error }
    }
}
extension GlintInstaller {
    func recallRegistrations(executable: URL) throws -> [(URL, Data)] {
        let release = try read("release.json", as: SetupRelease.self)
        let browsers = try read("browsers.json", as: [BrowserRegistration].self)
        var ids = release.chromiumIds
        if let extra = extraChromiumId {
            guard release.channel == "preview" else {
                throw SetupError(message: "Public builds cannot add development identities.")
            }
            ids.append(extra)
        }
        guard !ids.isEmpty,
            ids.allSatisfy({ $0.range(of: "^[a-p]{32}$", options: .regularExpression) != nil }),
            !release.firefoxIds.isEmpty
        else { throw SetupError(message: "Invalid Glint identities.") }
        var entries: [(URL, Data)] = []
        for browser in browsers {
            guard ["firefox", "chromium"].contains(browser.engine), !browser.folder.isEmpty,
                !browser.folder.hasPrefix("/"),
                !browser.folder.split(separator: "/").contains(where: { $0 == "." || $0 == ".." })
            else { throw SetupError(message: "Invalid supported-browser configuration.") }
            var ancestor = support
            for part in browser.folder.split(separator: "/") {
                ancestor.appendPathComponent(String(part))
                try rejectLink(ancestor)
            }
            let hosts = ancestor.appendingPathComponent("NativeMessagingHosts")
            let file = hosts.appendingPathComponent("com.glint.recall.json")
            try rejectLink(hosts)
            try rejectLink(file)
            let permission = browser.engine == "firefox" ? "allowed_extensions" : "allowed_origins"
            var allowed =
                browser.engine == "firefox"
                ? release.firefoxIds : ids.map { "chrome-extension://\($0)/" }
            // Retain Glint identities explicitly authorised by a prior sync setup.
            let sync = hosts.appendingPathComponent("com.glint.sync.json")
            try rejectLink(sync)
            if fm.fileExists(atPath: sync.path) {
                let old = try object(at: sync)
                if old["name"] as? String == "com.glint.sync",
                    old["path"] as? String
                        == support.appendingPathComponent("Glint/glint-sync").path,
                    old["type"] as? String == "stdio", let previous = old[permission] as? [String]
                {
                    allowed += previous
                }
            }
            if fm.fileExists(atPath: file.path) {
                let old = try object(at: file)
                guard old["name"] as? String == "com.glint.recall",
                    old["path"] as? String == executable.path,
                    old["type"] as? String == "stdio", let previous = old[permission] as? [String]
                else {
                    throw SetupError(
                        message:
                            "Recall setup will not overwrite an unrelated registration: \(file.path)"
                    )
                }
                allowed += previous
            }
            guard
                allowed.allSatisfy({
                    browser.engine == "firefox"
                        ? !$0.isEmpty && $0.count < 256
                        : $0.range(
                            of: "^chrome-extension://[a-p]{32}/$", options: .regularExpression)
                            != nil
                })
            else { throw SetupError(message: "An existing Glint browser identity needs review.") }
            entries.append(
                (
                    file,
                    try encoded([
                        "name": "com.glint.recall", "description": "Glint on-demand English recall",
                        "type": "stdio", "path": executable.path,
                        permission: Array(Set(allowed)).sorted(),
                    ])
                ))
        }
        return entries
    }
    func verifyRecallFile(_ file: URL, bytes: Int64, digest: String) throws {
        let attributes = try fm.attributesOfItem(atPath: file.path)
        guard attributes[.type] as? FileAttributeType == .typeRegular,
            (attributes[.size] as? NSNumber)?.int64Value == bytes
        else {
            throw SetupError(message: "A local recall download is incomplete. Run setup again.")
        }
        let handle = try FileHandle(forReadingFrom: file)
        defer { try? handle.close() }
        var hash = SHA256()
        while let chunk = try handle.read(upToCount: 1024 * 1024), !chunk.isEmpty {
            hash.update(data: chunk)
        }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == digest else {
            throw SetupError(message: "A local recall file failed its checksum. Run setup again.")
        }
    }
    func recallStore() throws -> RecallModels {
        try RecallModels(root: support.appendingPathComponent("GlintRecall"), catalogueURL: resources.appendingPathComponent("recall-models.json"))
    }
    func recallModelList() throws -> [String: Any] {
        let store = try recallStore()
        return ["models": store.rows(), "selectedModel": try store.selectedID() as Any? ?? NSNull()]
    }
    func selectRecallModel(_ id: String) throws -> String {
        let store = try recallStore()
        return try store.withLock {
            try store.select(id)
            return "Default model: \(try store.model(id).name). Browser model overrides are unchanged."
        }
    }
    // All replacement targets are preflighted and rolled back if a later write
    // fails. No shared database, browser data or unrelated model file is touched.
    func commitRecall(_ changes: [(URL?, URL)], staging: URL, store: RecallModels) throws {
        var applied: [(URL, URL?)] = []
        for (source, destination) in changes {
            try store.rejectLinks(destination)
            if let attributes = try? fm.attributesOfItem(atPath: destination.path), let type = attributes[.type] as? FileAttributeType {
                let expected = source.flatMap { try? fm.attributesOfItem(atPath: $0.path)[.type] as? FileAttributeType } ?? .typeRegular
                guard type == expected else { throw SetupError(message: "An existing model setup path needs review: \(destination.lastPathComponent). No files changed.") }
            }
        }
        do {
            for (source, destination) in changes {
                try fm.createDirectory(at: destination.deletingLastPathComponent(), withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
                var backup: URL?
                if fm.fileExists(atPath: destination.path) {
                    backup = staging.appendingPathComponent("backup-\(UUID().uuidString)")
                    try fm.moveItem(at: destination, to: backup!)
                }
                applied.append((destination, backup))
                if let source = source { try fm.moveItem(at: source, to: destination) }
            }
        } catch {
            for (destination, backup) in applied.reversed() {
                try? fm.removeItem(at: destination)
                if let backup = backup { try? fm.moveItem(at: backup, to: destination) }
            }
            throw error
        }
    }
    func deleteRecallModel(_ id: String) throws -> String {
        let store = try recallStore(), model = try store.model(id)
        try store.rejectLinks(store.root)
        return try store.withLock {
            let selected = try store.selectedID()
            let next = selected == id ? store.catalogue.models.first(where: { $0.id != id && (try? store.ready($0)) != nil })?.id : selected
            let staging = store.root.appendingPathComponent(".staging-\(UUID().uuidString)")
            try fm.createDirectory(at: staging, withIntermediateDirectories: false)
            defer { try? fm.removeItem(at: staging) }
            let selection = staging.appendingPathComponent("selection.json")
            try encoded(["modelId": next as Any? ?? NSNull()]).write(to: selection)
            try commitRecall([(nil, store.modelFile(model)), (nil, store.receiptFile(model)), (selection, store.root.appendingPathComponent("selected-model.json"))], staging: staging, store: store)
            if id != RecallModels.originalID {
                let folder = store.modelFile(model).deletingLastPathComponent()
                if (try? fm.contentsOfDirectory(atPath: folder.path).isEmpty) == true { try? fm.removeItem(at: folder) }
            }
            let suffix = next == nil ? "No model is selected. Download a model to generate again." : "Other installed models remain available."
            return "Deleted \(model.name) and its model files. \(suffix) Saved highlights and recall cards are unchanged; the shared runtime remains installed."
        }
    }
    func installRecall(
        assetsRoot: URL? = nil, dryRun: Bool = false, modelID: String = RecallModels.originalID,
        control: RecallSetupControl? = nil, progress: @escaping (String) -> Void = { _ in }
    ) throws -> String {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        guard os.majorVersion > 13 || os.majorVersion == 13 && os.minorVersion >= 3 else {
            throw SetupError(message: "Local recall needs macOS 13.3 or later. Highlighting and manual review still work.")
        }
        let descriptor = try read("recall-model.json", as: RecallAssets.self)
        let store = try recallStore(), model = try store.model(modelID)
        #if arch(arm64)
        let architecture = "arm64"
        #else
        let architecture = "x86_64"
        #endif
        guard descriptor.protocolVersion == 1, let runtime = descriptor.runtimes[architecture]
        else { throw SetupError(message: "Update Glint for Mac to set up local recall.") }
        let directory = store.root, executable = directory.appendingPathComponent("glint-recall")
        for name in ["", "glint-recall", "recall-model.json", "recall-models.json", "recall-task.json", "selected-model.json", "inference.lock"] {
            try store.rejectLinks(name.isEmpty ? directory : directory.appendingPathComponent(name))
        }
        try store.rejectLinks(store.modelFile(model)); try store.rejectLinks(store.receiptFile(model)); try store.rejectLinks(store.runtime)
        let entries = try recallRegistrations(executable: executable)
        let helper = try Data(contentsOf: resources.appendingPathComponent("glint-recall"))
        guard !helper.isEmpty else { throw SetupError(message: "The bundled local recall helper is missing.") }
        if dryRun { return "Ready to download or repair \(model.name) (\(ByteCountFormatter.string(fromByteCount: model.bytes + runtime.bytes, countStyle: .decimal))). No files changed." }
        try fm.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        return try store.withLock {
            try control?.check()
            // Reserve room for staging, replacement and unpacking without claiming a RAM budget.
            if let attributes = try? fm.attributesOfFileSystem(forPath: directory.path),
                let free = attributes[.systemFreeSize] as? NSNumber,
                free.int64Value < model.bytes * 2 + runtime.bytes * 4 + 32_000_000 {
                throw SetupError(message: "Not enough free disk space to safely download or repair this model.")
            }
            let staging = directory.appendingPathComponent(".staging-\(UUID().uuidString)")
            try fm.createDirectory(at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
            defer { try? fm.removeItem(at: staging) }
            let stagedModel = staging.appendingPathComponent("model.gguf")
            let installedFile = store.modelFile(model), cachedArchive = directory.appendingPathComponent("assets/runtime.tar.gz")
            try store.rejectLinks(cachedArchive)
            progress("Preparing \(model.name)…")
            if let local = assetsRoot {
                try fm.copyItem(at: local.appendingPathComponent(model.file), to: stagedModel)
            } else if (try? verifyRecallFile(installedFile, bytes: model.bytes, digest: model.sha256)) != nil {
                try fm.copyItem(at: installedFile, to: stagedModel)
            } else {
                try RecallDownload(destination: stagedModel, expected: model.bytes, progress: progress, control: control).fetch(model.url)
            }
            try control?.check()
            progress("Checking \(model.name)…")
            try verifyRecallFile(stagedModel, bytes: model.bytes, digest: model.sha256)
            var changes: [(URL?, URL)] = [(stagedModel, installedFile)]
            if (try? verifyRecallFile(cachedArchive, bytes: runtime.bytes, digest: runtime.sha256)) == nil || !fm.isExecutableFile(atPath: store.runtime.path) {
                let stagedRuntime = staging.appendingPathComponent("runtime")
                try fm.createDirectory(at: stagedRuntime, withIntermediateDirectories: false)
                let archive = stagedRuntime.appendingPathComponent("runtime.tar.gz")
                if let local = assetsRoot {
                    try fm.copyItem(at: local.appendingPathComponent("llama-b11429-bin-macos-\(architecture).tar.gz"), to: archive)
                } else if (try? verifyRecallFile(cachedArchive, bytes: runtime.bytes, digest: runtime.sha256)) != nil {
                    try fm.copyItem(at: cachedArchive, to: archive)
                } else {
                    try RecallDownload(destination: archive, expected: runtime.bytes, progress: progress, control: control).fetch(runtime.url)
                }
                try control?.check()
                try verifyRecallFile(archive, bytes: runtime.bytes, digest: runtime.sha256)
                let unpack = Process()
                unpack.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
                unpack.arguments = ["-xzf", archive.path, "-C", stagedRuntime.path]
                unpack.standardOutput = FileHandle.nullDevice; unpack.standardError = FileHandle.nullDevice
                try unpack.run(); unpack.waitUntilExit()
                guard unpack.terminationStatus == 0, fm.isExecutableFile(atPath: stagedRuntime.appendingPathComponent("llama-b11429/llama-completion").path)
                else { throw SetupError(message: "Could not unpack the verified local runtime.") }
                if let files = fm.enumerator(at: stagedRuntime, includingPropertiesForKeys: nil) {
                    for case let path as URL in files {
                        guard path.resolvingSymlinksInPath().path.hasPrefix(stagedRuntime.path + "/")
                        else { throw SetupError(message: "Invalid local runtime archive path.") }
                    }
                }
                changes += [(stagedRuntime.appendingPathComponent("llama-b11429"), directory.appendingPathComponent("assets/llama-b11429")), (archive, cachedArchive)]
            }
            let receipt = staging.appendingPathComponent("receipt.json")
            let modified = try fm.attributesOfItem(atPath: stagedModel.path)[.modificationDate] as! Date
            try encoded(["protocol": 1, "revision": model.revision, "modelSha256": model.sha256, "modelModified": modified.timeIntervalSince1970]).write(to: receipt)
            changes.append((receipt, store.receiptFile(model)))
            let helperFile = staging.appendingPathComponent("helper")
            try helper.write(to: helperFile); try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: helperFile.path)
            changes.append((helperFile, executable))
            for file in ["recall-model.json", "recall-models.json", "recall-task.json"] {
                let source = staging.appendingPathComponent(file)
                try fm.copyItem(at: resources.appendingPathComponent(file), to: source)
                changes.append((source, directory.appendingPathComponent(file)))
            }
            let selection = staging.appendingPathComponent("selection.json")
            let previous = try store.selectedID()
            try encoded(["modelId": previous ?? model.id]).write(to: selection)
            changes.append((selection, directory.appendingPathComponent("selected-model.json")))
            for (index, entry) in entries.enumerated() {
                let source = staging.appendingPathComponent("registration-\(index).json")
                try entry.1.write(to: source)
                changes.append((source, entry.0))
            }
            try control?.check()
            let freshEntries = try recallRegistrations(executable: executable)
            guard freshEntries.count == entries.count, zip(freshEntries, entries).allSatisfy({ $0.0.0 == $0.1.0 && $0.0.1 == $0.1.1 })
            else { throw SetupError(message: "Browser registrations changed during setup. Try again; existing models are unchanged.") }
            // Registration paths are outside the model root; their ancestors were
            // separately preflighted by recallRegistrations before any download.
            try commitRecall(changes, staging: staging, store: store)
            return "\(model.name) is ready. Return to Glint → Edit highlight → Local recall, refresh models and choose it. Enablement and saved highlights are unchanged."
        }
    }
}
