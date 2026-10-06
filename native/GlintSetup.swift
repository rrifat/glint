import AppKit
import Darwin

final class SetupDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var status: NSTextField!
    var button: NSButton!
    var recallButton: NSButton!
    var working = false
    let installer = GlintInstaller(resources: Bundle.main.resourceURL!)

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 640, height: 760),
            styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Glint for Mac"
        window.center()
        let heading = NSTextField(labelWithString: "Keep your highlights together.")
        heading.font = .systemFont(ofSize: 25, weight: .semibold)
        let intro = label(
            "Set up local sharing once for this Mac account. Then connect Glint in each browser. Your highlights stay on this Mac."
        )
        let browsers = (try? installer.read("browsers.json", as: [BrowserRegistration].self)) ?? []
        let supported = label(
            "Browsers: \(browsers.map(\.name).joined(separator: ", ")). Standard installations are configured now, including browsers you add later."
        )
        let detail = label(
            "Run setup again to repair a connection or update the helper. Safari and custom browser data folders are not supported by this installer."
        )
        detail.textColor = .secondaryLabelColor
        button = NSButton(title: "Set up browsers", target: self, action: #selector(setup))
        button.bezelStyle = .rounded
        button.keyEquivalent = "\r"
        status = label("After setup, return to Glint → Sync on this Mac in your browser.")
        status.setAccessibilityIdentifier("setup-status")
        button.setAccessibilityIdentifier("setup-button")
        recallButton = NSButton(
            title: "Set up English recall (about 651 MB)", target: self,
            action: #selector(setupRecall))
        recallButton.bezelStyle = .rounded
        recallButton.setAccessibilityIdentifier("recall-setup-button")
        let recallHeading = NSTextField(labelWithString: "Optional local recall")
        recallHeading.font = .systemFont(ofSize: 18, weight: .semibold)
        let recallDetail = label(
            "Download a local model and runtime for English fill-in-the-blank drafts. Requires macOS 13.3 or later. Generation runs only when requested inside Glint, then exits. Setup does not enable it or change saved highlights."
        )
        let stack = NSStackView(views: [
            heading, intro, supported, detail, button, recallHeading, recallDetail, recallButton,
            status,
        ])
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = 20
        stack.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(
                equalTo: window.contentView!.leadingAnchor, constant: 32),
            stack.trailingAnchor.constraint(
                equalTo: window.contentView!.trailingAnchor, constant: -32),
            stack.topAnchor.constraint(equalTo: window.contentView!.topAnchor, constant: 32),
            stack.bottomAnchor.constraint(
                lessThanOrEqualTo: window.contentView!.bottomAnchor, constant: -24),
        ])
        for field in [intro, supported, detail, recallDetail, status!] {
            field.widthAnchor.constraint(equalTo: stack.widthAnchor).isActive = true
        }
        if let release = try? installer.read("release.json", as: SetupRelease.self),
            release.channel == "preview"
        {
            window.title += " — Preview"
        }
        show()
    }
    func label(_ text: String) -> NSTextField {
        let field = NSTextField(wrappingLabelWithString: text)
        field.font = .systemFont(ofSize: 14)
        field.isSelectable = true
        return field
    }
    func show() {
        window?.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows flag: Bool)
        -> Bool
    {
        show()
        return true
    }
    func application(_ application: NSApplication, open urls: [URL]) {
        // Links can only show the setup window. They cannot supply paths, IDs, or perform writes.
        if urls.contains(where: { $0.absoluteString == "glint-local://setup" }) { show() }
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    @objc func setup() {
        guard !working else { return }
        working = true
        button.isEnabled = false
        recallButton.isEnabled = false
        status.stringValue = "Setting up browsers…"
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let result = Result { try installer.install() }
            DispatchQueue.main.async { [self] in
                working = false
                button.isEnabled = true
                recallButton.isEnabled = true
                button.title = "Repair browser connections"
                switch result {
                case .success(let message): status.stringValue = message
                case .failure(let error):
                    status.stringValue =
                        "Setup could not finish: \(error.localizedDescription)\nYou can run setup again after fixing this issue."
                }
                NSAccessibility.post(element: status!, notification: .valueChanged)
            }
        }
    }
    @objc func setupRecall() {
        guard !working else { return }
        working = true
        button.isEnabled = false
        recallButton.isEnabled = false
        status.stringValue = "Preparing local recall…"
        DispatchQueue.global(qos: .utility).async { [self] in
            let result = Result {
                try installer.installRecall(progress: { text in
                    DispatchQueue.main.async { [self] in status.stringValue = text }
                })
            }
            DispatchQueue.main.async { [self] in
                working = false
                button.isEnabled = true
                recallButton.isEnabled = true
                switch result {
                case .success(let message): status.stringValue = message
                case .failure(let error):
                    status.stringValue =
                        "Recall setup could not finish: \(error.localizedDescription)\nYour highlights and sync configuration are unchanged."
                }
                NSAccessibility.post(element: status!, notification: .valueChanged)
            }
        }
    }
}

@main
struct GlintSetupMain {
    static func main() {
        umask(0o077)
        let args = Array(CommandLine.arguments.dropFirst())
        if args.contains("--install") || args.contains("--install-recall") {
            // Developer/test CLI shares the same installer as the app; never reached through a URL.
            do {
                let value: (String) -> String? = { key in
                    args.first(where: { $0.hasPrefix(key + "=") }).map {
                        String($0.dropFirst(key.count + 1))
                    }
                }
                guard
                    args.allSatisfy({
                        $0 == "--install" || $0 == "--install-recall" || $0 == "--dry-run"
                            || $0.hasPrefix("--support-root=")
                            || $0.hasPrefix("--chromium-id=") || $0.hasPrefix("--assets-root=")
                    })
                else {
                    throw SetupError(message: "Unknown setup option.")
                }
                let support = value("--support-root").map {
                    URL(fileURLWithPath: $0, isDirectory: true)
                }
                let installer = GlintInstaller(
                    resources: Bundle.main.resourceURL!, support: support,
                    extraChromiumId: value("--chromium-id"))
                guard !(args.contains("--install") && args.contains("--install-recall")),
                    args.contains("--install-recall") || value("--assets-root") == nil
                else { throw SetupError(message: "Choose one setup operation.") }
                if args.contains("--install-recall") {
                    print(
                        try installer.installRecall(
                            assetsRoot: value("--assets-root").map {
                                URL(fileURLWithPath: $0, isDirectory: true)
                            }, dryRun: args.contains("--dry-run")))
                } else {
                    print(try installer.install(dryRun: args.contains("--dry-run")))
                }
            } catch {
                fputs("\(error.localizedDescription)\n", stderr)
                exit(1)
            }
            return
        }
        let app = NSApplication.shared
        let delegate = SetupDelegate()
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        let menu = NSMenu()
        let item = NSMenuItem()
        menu.addItem(item)
        let appMenu = NSMenu()
        appMenu.addItem(
            withTitle: "Quit Glint for Mac", action: #selector(NSApplication.terminate(_:)),
            keyEquivalent: "q")
        item.submenu = appMenu
        app.mainMenu = menu
        withExtendedLifetime(delegate) { app.run() }
    }
}
