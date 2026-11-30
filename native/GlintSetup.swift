import AppKit
import Darwin

final class SetupDelegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    var status: NSTextField!
    var button: NSButton!
    var working = false
    let installer: GlintInstaller
    init(support: URL? = nil) {
        installer = GlintInstaller(resources: Bundle.main.resourceURL!, support: support)
        super.init()
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 640, height: 400),
            styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "Glint for Mac"
        window.isReleasedWhenClosed = false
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
        let stack = NSStackView(views: [heading, intro, supported, detail, button, status])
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
        for field in [intro, supported, detail, status!] {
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
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        if working { status.stringValue = "Wait for setup to finish before quitting."; return .terminateCancel }
        return .terminateNow
    }
    @objc func setup() {
        guard !working else { return }
        working = true
        button.isEnabled = false
        status.stringValue = "Setting up browsers…"
        DispatchQueue.global(qos: .userInitiated).async { [self] in
            let result = Result { try installer.install() }
            DispatchQueue.main.async { [self] in
                working = false
                button.isEnabled = true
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
}

#if !GLINT_SETUP_UI_TEST
@main
struct GlintSetupMain {
    static func main() {
        umask(0o077)
        let args = Array(CommandLine.arguments.dropFirst())
        if args.contains("--install") {
            // Developer/test CLI shares the same installer as the app; never reached through a URL.
            do {
                let value: (String) -> String? = { key in
                    args.first(where: { $0.hasPrefix(key + "=") }).map {
                        String($0.dropFirst(key.count + 1))
                    }
                }
                guard
                    args.allSatisfy({
                        $0 == "--install" || $0 == "--dry-run"
                            || $0.hasPrefix("--support-root=")
                            || $0.hasPrefix("--chromium-id=")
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
                print(try installer.install(dryRun: args.contains("--dry-run")))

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
#endif
