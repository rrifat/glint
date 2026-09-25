import Foundation

struct SetupError: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
struct BrowserRegistration: Decodable {
    let name: String
    let folder: String
    let engine: String
}
struct SetupRelease: Decodable {
    let version: String
    let channel: String
    let chromiumIds: [String]
    let firefoxIds: [String]
}

// This installer is invoked by a user, never by native messages or URL parameters.
// It prepares every supported standard browser location, including browsers installed later.
struct GlintInstaller {
    let resources: URL
    let support: URL
    let extraChromiumId: String?
    let fm = FileManager.default

    init(resources: URL, support: URL? = nil, extraChromiumId: String? = nil) {
        self.resources = resources
        self.support =
            support
            ?? FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Application Support")
        self.extraChromiumId = extraChromiumId
    }
    func read<T: Decodable>(_ name: String, as type: T.Type) throws -> T {
        try JSONDecoder().decode(
            type, from: Data(contentsOf: resources.appendingPathComponent(name)))
    }
    func rejectLink(_ url: URL) throws {
        if (try? fm.attributesOfItem(atPath: url.path)[.type]) as? FileAttributeType
            == .typeSymbolicLink
        {
            throw SetupError(message: "Setup cannot replace a symbolic link: \(url.path)")
        }
    }
    func object(at url: URL) throws -> [String: Any] {
        guard
            let value = try JSONSerialization.jsonObject(with: Data(contentsOf: url))
                as? [String: Any]
        else { throw SetupError(message: "Cannot read configuration at \(url.path).") }
        return value
    }
    func encoded(_ value: [String: Any]) throws -> Data {
        try JSONSerialization.data(withJSONObject: value, options: [.prettyPrinted, .sortedKeys])
    }
    func install(dryRun: Bool = false) throws -> String {
        let release = try read("release.json", as: SetupRelease.self)
        let browsers = try read("browsers.json", as: [BrowserRegistration].self)
        let validID: (String) -> Bool = {
            $0.range(of: "^[a-p]{32}$", options: .regularExpression) != nil
        }
        var ids = release.chromiumIds
        if let extra = extraChromiumId {
            guard release.channel == "preview" else {
                throw SetupError(
                    message: "Public builds authorize only the published Glint extensions.")
            }
            ids.append(extra)
        }
        guard !ids.isEmpty, ids.allSatisfy(validID), !release.firefoxIds.isEmpty,
            release.firefoxIds.allSatisfy({ !$0.isEmpty && $0.count < 256 })
        else {
            throw SetupError(
                message: "This build does not contain valid Glint extension identities.")
        }
        let directory = support.appendingPathComponent("Glint")
        let executable = directory.appendingPathComponent("glint-sync")
        let config = directory.appendingPathComponent("config.json")
        for path in [
            directory, executable, config, directory.appendingPathComponent("installation.json"),
        ] { try rejectLink(path) }
        let helper = try Data(contentsOf: resources.appendingPathComponent("glint-sync"))
        guard !helper.isEmpty else {
            throw SetupError(message: "The bundled Glint helper is missing.")
        }
        // Preserve a pre-existing database location, including customized installations.
        var newConfig: Data? = nil
        if fm.fileExists(atPath: config.path) {
            let existing = try object(at: config)
            guard let database = existing["database"] as? String, database.hasPrefix("/") else {
                throw SetupError(
                    message:
                        "The existing Glint database configuration needs review. Setup has not changed it."
                )
            }
        } else {
            newConfig = try encoded([
                "database": directory.appendingPathComponent("highlights.sqlite").path
            ])
        }
        var entries: [(URL, Data)] = []
        for browser in browsers {
            guard ["firefox", "chromium"].contains(browser.engine),
                !browser.folder.isEmpty,
                !browser.folder.hasPrefix("/"),
                !browser.folder.split(separator: "/").contains(where: { $0 == ".." || $0 == "." })
            else {
                throw SetupError(message: "Invalid supported-browser configuration.")
            }
            let hosts = support.appendingPathComponent(browser.folder).appendingPathComponent(
                "NativeMessagingHosts")
            let path = hosts.appendingPathComponent("com.glint.sync.json")
            var ancestor = support
            for component in browser.folder.split(separator: "/") {
                ancestor.appendPathComponent(String(component))
                try rejectLink(ancestor)
            }
            try rejectLink(hosts)
            try rejectLink(path)
            let permission = browser.engine == "firefox" ? "allowed_extensions" : "allowed_origins"
            var allowed =
                browser.engine == "firefox"
                ? release.firefoxIds : ids.map { "chrome-extension://\($0)/" }
            if fm.fileExists(atPath: path.path) {
                let old = try object(at: path)
                guard old["name"] as? String == "com.glint.sync",
                    old["path"] as? String == executable.path,
                    old["type"] as? String == "stdio", let previous = old[permission] as? [String]
                else {
                    throw SetupError(
                        message:
                            "Setup will not overwrite an unrelated or invalid registration at \(path.path)."
                    )
                }
                // Preserve IDs explicitly authorized by earlier Glint installations.
                guard
                    previous.allSatisfy({ origin in
                        browser.engine == "firefox"
                            ? !origin.isEmpty && origin.count < 256
                            : origin.range(
                                of: "^chrome-extension://[a-p]{32}/$", options: .regularExpression)
                                != nil
                    })
                else {
                    throw SetupError(
                        message: "An existing Glint registration needs review: \(path.path)")
                }
                allowed += previous
            }
            entries.append(
                (
                    path,
                    try encoded([
                        "name": "com.glint.sync", "description": "Glint on-demand local sharing",
                        "type": "stdio", "path": executable.path,
                        permission: Array(Set(allowed)).sorted(),
                    ])
                ))
        }
        // Validate every existing file before starting writes. Each replacement is atomic;
        // an interrupted or partially failed installation can safely be run again.
        if !dryRun {
            try fm.createDirectory(
                at: directory, withIntermediateDirectories: true,
                attributes: [.posixPermissions: 0o700])
            try helper.write(to: executable, options: .atomic)
            try fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: executable.path)
            if let configData = newConfig { try configData.write(to: config, options: .atomic) }
            for (path, data) in entries {
                try fm.createDirectory(
                    at: path.deletingLastPathComponent(), withIntermediateDirectories: true,
                    attributes: [.posixPermissions: 0o700])
                try data.write(to: path, options: .atomic)
                try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: path.path)
            }
            try encoded(["version": release.version, "channel": release.channel]).write(
                to: directory.appendingPathComponent("installation.json"), options: .atomic)
        }
        return
            "\(dryRun ? "Ready to set up" : "Set up") Glint \(release.version) for \(browsers.map(\.name).joined(separator: ", ")).\n\nReturn to Glint in each browser and choose Connect this browser. If already connected, choose Sync now.\n\nYour existing highlights and shared database are preserved."
    }
}
