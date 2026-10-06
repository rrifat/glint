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
final class RecallDownload: NSObject, URLSessionDownloadDelegate {
    let destination: URL, expected: Int64, progress: (String) -> Void
    let complete = DispatchSemaphore(value: 0)
    var failure: Error?
    var lastPercent = -1
    init(destination: URL, expected: Int64, progress: @escaping (String) -> Void) {
        self.destination = destination
        self.expected = expected
        self.progress = progress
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
        session.downloadTask(with: url).resume()
        guard complete.wait(timeout: .now() + 610) == .success else {
            throw SetupError(message: "The download timed out. Run Set up English recall again.")
        }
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
    func installRecall(
        assetsRoot: URL? = nil, dryRun: Bool = false,
        progress: @escaping (String) -> Void = { _ in }
    ) throws -> String {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        guard os.majorVersion > 13 || os.majorVersion == 13 && os.minorVersion >= 3 else {
            throw SetupError(
                message:
                    "Local recall needs macOS 13.3 or later. Highlighting and manual review still work."
            )
        }
        let descriptor = try read("recall-model.json", as: RecallAssets.self)
        #if arch(arm64)
            let architecture = "arm64"
        #else
            let architecture = "x86_64"
        #endif
        guard descriptor.protocolVersion == 1, let runtime = descriptor.runtimes[architecture]
        else {
            throw SetupError(message: "Update Glint for Mac to set up local recall.")
        }
        let directory = support.appendingPathComponent("GlintRecall")
        let executable = directory.appendingPathComponent("glint-recall")
        for name in [
            "", "glint-recall", "recall-model.json", "recall-task.json", "receipt.json", "assets",
            "inference.lock",
        ] {
            try rejectLink(name.isEmpty ? directory : directory.appendingPathComponent(name))
        }
        let entries = try recallRegistrations(executable: executable)
        let helper = try Data(contentsOf: resources.appendingPathComponent("glint-recall"))
        guard !helper.isEmpty else {
            throw SetupError(message: "The bundled local recall helper is missing.")
        }
        if dryRun {
            return
                "Ready to set up optional English recall. Downloads approximately 651 MB. No files changed."
        }
        try fm.createDirectory(
            at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700]
        )
        let fd = open(
            directory.appendingPathComponent("inference.lock").path, O_RDWR | O_CREAT | O_NOFOLLOW,
            0o600)
        guard fd >= 0 else { throw SetupError(message: "Could not prepare recall setup.") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            throw SetupError(
                message:
                    "A recall request or setup is already running. Try setup again when it finishes."
            )
        }
        defer { flock(fd, LOCK_UN) }
        let staging = directory.appendingPathComponent(".staging-\(UUID().uuidString)")
        try fm.createDirectory(
            at: staging, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: staging) }
        let stagedAssets = staging.appendingPathComponent("assets")
        try fm.createDirectory(at: stagedAssets, withIntermediateDirectories: false)
        let model = stagedAssets.appendingPathComponent("model.gguf")
        let archive = stagedAssets.appendingPathComponent("runtime.tar.gz")
        progress("Preparing optional local recall…")
        if let local = assetsRoot {
            // Explicit developer/test CLI only; browser messages never supply paths.
            try fm.copyItem(at: local.appendingPathComponent("Qwen3-0.6B-Q8_0.gguf"), to: model)
            try fm.copyItem(
                at: local.appendingPathComponent("llama-b11429-bin-macos-\(architecture).tar.gz"),
                to: archive)
        } else {
            let cachedModel = directory.appendingPathComponent("assets/model.gguf")
            let cachedRuntime = directory.appendingPathComponent("assets/runtime.tar.gz")
            if (try? verifyRecallFile(
                cachedModel, bytes: descriptor.modelBytes, digest: descriptor.modelSha256)) != nil,
                (try? verifyRecallFile(cachedRuntime, bytes: runtime.bytes, digest: runtime.sha256))
                    != nil
            {
                try fm.copyItem(at: cachedModel, to: model)
                try fm.copyItem(at: cachedRuntime, to: archive)
            } else {
                try RecallDownload(
                    destination: model, expected: descriptor.modelBytes, progress: progress
                ).fetch(descriptor.modelURL)
                try RecallDownload(
                    destination: archive, expected: runtime.bytes, progress: progress
                ).fetch(runtime.url)
            }
        }
        progress("Checking downloaded files…")
        try verifyRecallFile(model, bytes: descriptor.modelBytes, digest: descriptor.modelSha256)
        try verifyRecallFile(archive, bytes: runtime.bytes, digest: runtime.sha256)
        let unpack = Process()
        unpack.executableURL = URL(fileURLWithPath: "/usr/bin/tar")
        unpack.arguments = ["-xzf", archive.path, "-C", stagedAssets.path]
        unpack.standardOutput = FileHandle.nullDevice
        unpack.standardError = FileHandle.nullDevice
        try unpack.run()
        unpack.waitUntilExit()
        guard unpack.terminationStatus == 0 else {
            throw SetupError(message: "Could not unpack the verified local runtime.")
        }
        guard
            fm.isExecutableFile(
                atPath: stagedAssets.appendingPathComponent("llama-b11429/llama-completion").path)
        else {
            throw SetupError(message: "The downloaded runtime is missing its executable.")
        }
        if let files = fm.enumerator(at: stagedAssets, includingPropertiesForKeys: nil) {
            for case let path as URL in files {
                guard path.resolvingSymlinksInPath().path.hasPrefix(stagedAssets.path + "/") else {
                    throw SetupError(message: "Invalid local runtime archive path.")
                }
            }
        }
        let assets = directory.appendingPathComponent("assets")
        let previous = staging.appendingPathComponent("previous")
        if fm.fileExists(atPath: assets.path) { try fm.moveItem(at: assets, to: previous) }
        do { try fm.moveItem(at: stagedAssets, to: assets) } catch {
            if fm.fileExists(atPath: previous.path) { try? fm.moveItem(at: previous, to: assets) }
            throw error
        }
        try helper.write(to: executable, options: .atomic)
        try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
        for file in ["recall-model.json", "recall-task.json"] {
            try Data(contentsOf: resources.appendingPathComponent(file)).write(
                to: directory.appendingPathComponent(file), options: .atomic)
        }
        let modified =
            try fm.attributesOfItem(atPath: assets.appendingPathComponent("model.gguf").path)[
                .modificationDate] as! Date
        try encoded([
            "protocol": 1, "revision": descriptor.revision, "modelSha256": descriptor.modelSha256,
            "modelModified": modified.timeIntervalSince1970,
        ]).write(to: directory.appendingPathComponent("receipt.json"), options: .atomic)
        for (file, data) in entries {
            try fm.createDirectory(
                at: file.deletingLastPathComponent(), withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            try data.write(to: file, options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: file.path)
        }
        return
            "English recall is ready. Return to Glint, open Edit highlight → Local recall, and enable it in each browser. Setup does not enable generation or change saved highlights."
    }
}
