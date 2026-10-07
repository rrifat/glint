import Foundation
import Darwin

struct RecallModelError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
struct RecallModel: Codable {
    let id: String, name: String, model: String, revision: String
    let file: String, bytes: Int64, sha256: String, url: String
    let template: String, reviewModel: String
}
struct RecallCatalogue: Codable {
    let version: Int, defaultModel: String
    let models: [RecallModel]
}
// Shared metadata reader. Only the Mac app installs/removes files; the host
// accepts a catalogue ID, never model URLs, paths or executable settings.
struct RecallModels {
    let root: URL, catalogue: RecallCatalogue
    let fm = FileManager.default
    static let originalID = "qwen3-0.6b-q8"
    init(root: URL, catalogueURL: URL? = nil) throws {
        self.root = root
        let url = catalogueURL ?? root.appendingPathComponent("recall-models.json")
        if !fm.fileExists(atPath: url.path), catalogueURL == nil {
            let old = try Self.object(root.appendingPathComponent("recall-model.json"))
            guard let revision = old["revision"] as? String, let bytes = old["modelBytes"] as? Int64,
                let digest = old["modelSha256"] as? String, let address = old["modelURL"] as? String
            else { throw RecallModelError(message: "Update local recall using Glint for Mac.") }
            catalogue = RecallCatalogue(version: 1, defaultModel: Self.originalID, models: [RecallModel(
                id: Self.originalID, name: "Qwen3-0.6B · Q8_0", model: old["model"] as? String ?? "Qwen3",
                revision: revision, file: "Qwen3-0.6B-Q8_0.gguf", bytes: bytes, sha256: digest,
                url: address, template: "qwen3", reviewModel: "Qwen3-0.6B Q8_0 / source-gap-v2")])
        } else {
            catalogue = try JSONDecoder().decode(RecallCatalogue.self, from: Data(contentsOf: url))
        }
        guard catalogue.version == 1, catalogue.models.count <= 10,
            Set(catalogue.models.map(\.id)).count == catalogue.models.count,
            catalogue.models.contains(where: { $0.id == catalogue.defaultModel })
        else { throw RecallModelError(message: "Update the local model catalogue using Glint for Mac.") }
        for model in catalogue.models {
            guard model.id.range(of: "^[a-z0-9][a-z0-9.-]{0,63}$", options: .regularExpression) != nil,
                !model.id.contains(".."), model.bytes > 0,
                ["qwen3", "chatml"].contains(model.template),
                model.file == URL(fileURLWithPath: model.file).lastPathComponent,
                model.sha256.range(of: "^[a-f0-9]{64}$", options: .regularExpression) != nil,
                let url = URL(string: model.url), url.scheme == "https", url.host == "huggingface.co",
                url.user == nil, url.password == nil
            else { throw RecallModelError(message: "Invalid local model catalogue.") }
        }
    }
    static func object(_ url: URL) throws -> [String: Any] {
        guard let object = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        else { throw RecallModelError(message: "Unreadable local model metadata.") }
        return object
    }
    func model(_ id: String) throws -> RecallModel {
        guard let model = catalogue.models.first(where: { $0.id == id })
        else { throw RecallModelError(message: "Unknown local model. Choose a model from Glint for Mac.") }
        return model
    }
    func modelFile(_ model: RecallModel) -> URL {
        root.appendingPathComponent(model.id == Self.originalID ? "assets/model.gguf" : "models/\(model.id)/model.gguf")
    }
    func receiptFile(_ model: RecallModel) -> URL {
        root.appendingPathComponent(model.id == Self.originalID ? "receipt.json" : "models/\(model.id)/receipt.json")
    }
    var runtime: URL { root.appendingPathComponent("assets/llama-b11429/llama-completion") }
    func rejectLinks(_ url: URL) throws {
        var path = url
        while path.path.hasPrefix(root.path), path.path != root.deletingLastPathComponent().path {
            if (try? fm.attributesOfItem(atPath: path.path)[.type]) as? FileAttributeType == .typeSymbolicLink {
                throw RecallModelError(message: "Local model files cannot be symbolic links.")
            }
            if path == root { break }; path.deleteLastPathComponent()
        }
    }
    func ready(_ model: RecallModel) throws {
        let os = ProcessInfo.processInfo.operatingSystemVersion
        guard os.majorVersion > 13 || os.majorVersion == 13 && os.minorVersion >= 3
        else { throw RecallModelError(message: "Local recall needs macOS 13.3 or later.") }
        let file = modelFile(model), receiptURL = receiptFile(model)
        try rejectLinks(file); try rejectLinks(receiptURL); try rejectLinks(runtime)
        let receipt = try Self.object(receiptURL)
        let attributes = try fm.attributesOfItem(atPath: file.path)
        guard receipt["protocol"] as? Int == 1, receipt["revision"] as? String == model.revision,
            receipt["modelSha256"] as? String == model.sha256,
            attributes[.type] as? FileAttributeType == .typeRegular,
            (attributes[.size] as? NSNumber)?.int64Value == model.bytes,
            (attributes[.modificationDate] as? Date)?.timeIntervalSince1970 == receipt["modelModified"] as? Double,
            fm.isExecutableFile(atPath: runtime.path)
        else { throw RecallModelError(message: "The selected model is missing or changed. Download or repair it in Glint for Mac.") }
    }
    func selectedID() throws -> String? {
        let file = root.appendingPathComponent("selected-model.json")
        try rejectLinks(file)
        if fm.fileExists(atPath: file.path) {
            let selected = try Self.object(file)["modelId"]
            if selected is NSNull { return nil }
            guard let id = selected as? String else { throw RecallModelError(message: "Choose a default model in Glint for Mac.") }
            _ = try model(id); return id
        }
        return catalogue.models.first(where: { (try? ready($0)) != nil })?.id
    }
    func resolve(_ id: String?) throws -> RecallModel {
        guard let id = try id ?? selectedID() else {
            throw RecallModelError(message: "No local model is installed. Open Glint for Mac → Manage models.")
        }
        let model = try model(id); try ready(model); return model
    }
    func rows() -> [[String: Any]] {
        catalogue.models.map { model in
            let installed = fm.fileExists(atPath: modelFile(model).path)
            return ["id": model.id, "name": model.name, "model": model.model, "bytes": model.bytes,
                "installed": installed, "ready": (try? ready(model)) != nil,
                "reviewModel": model.reviewModel, "task": "English recall and experimental expressions", "translation": false]
        }
    }
    func withLock<T>(_ action: () throws -> T) throws -> T {
        let file = root.appendingPathComponent("inference.lock")
        try rejectLinks(file)
        let fd = open(file.path, O_RDWR | O_CREAT | O_NOFOLLOW, 0o600)
        guard fd >= 0 else { throw RecallModelError(message: "Could not prepare local models.") }
        defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else {
            throw RecallModelError(message: "Local recall or model setup is running in another window or browser. Try again when it finishes.")
        }
        defer { flock(fd, LOCK_UN) }
        return try action()
    }
    func select(_ id: String?) throws {
        if let id = id { try ready(model(id)) }
        let file = root.appendingPathComponent("selected-model.json")
        try rejectLinks(file)
        try JSONSerialization.data(withJSONObject: ["modelId": id as Any? ?? NSNull()]).write(to: file, options: .atomic)
    }
}
