// Compile with the setup sources and -DGLINT_SETUP_UI_TEST into a disposable
// app bundle. Exercises AppKit actions; never performs personal setup.
import AppKit
import Darwin

@main
struct SetupUISmoke {
    static var delegate: SetupDelegate!
    static var stage = 0
    static var deadline = Date()
    static func require(_ condition: @autoclosure () -> Bool, _ message: String) {
        if !condition() {
            fputs("FAIL: \(message)\n", stderr)
            exit(1)
        }
    }
    static func main() {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(
            "glint-setup-ui-\(UUID().uuidString)")
        do {
            // A regular file as support root must fail preflight before writes.
            try Data("Reject setup writes".utf8).write(to: root)
        } catch {
            fputs("\(error)\n", stderr)
            exit(1)
        }
        let app = NSApplication.shared
        delegate = SetupDelegate(support: root)
        app.delegate = delegate
        app.setActivationPolicy(.regular)
        deadline = Date().addingTimeInterval(15)
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { step(root) }
        app.run()
    }
    static func step(_ root: URL) {
        require(Date() < deadline, "Setup UI stalled at stage \(stage)")
        if delegate.working {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { step(root) }
            return
        }
        switch stage {
        case 0:
            require(delegate.window.isVisible, "Main setup window did not open")
            require(delegate.button.isEnabled, "Browser setup unavailable")
            // Capture the main window for visual inspection.
            if let view = delegate.window.contentView,
                let bitmap = view.bitmapImageRepForCachingDisplay(in: view.bounds)
            {
                view.layoutSubtreeIfNeeded()
                view.cacheDisplay(in: view.bounds, to: bitmap)
                let image = NSImage(size: view.bounds.size)
                image.lockFocus()
                NSColor.windowBackgroundColor.setFill()
                view.bounds.fill()
                bitmap.draw(in: view.bounds)
                image.unlockFocus()
                if let tiff = image.tiffRepresentation, let opaque = NSBitmapImageRep(data: tiff),
                    let bytes = opaque.representation(using: .png, properties: [:])
                {
                    try? bytes.write(
                        to: URL(fileURLWithPath: "/private/tmp/glint-setup-ui-fixed.png"))
                }
            }
            delegate.button.performClick(nil)
            require(
                delegate.working && !delegate.button.isEnabled,
                "Browser setup failed to enter busy state")
        default:
            require(
                delegate.status.stringValue.hasPrefix("Setup could not finish:"),
                "Browser setup failure not shown")
            require(delegate.button.isEnabled, "Browser setup failed to restore controls")
            require(
                (try? String(contentsOf: root, encoding: .utf8)) == "Reject setup writes",
                "Preflight touched support root")
            try? FileManager.default.removeItem(at: root)
            print("PASS: main window and browser setup failure recovery")
            NSApp.terminate(nil)
            return
        }
        stage += 1
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { step(root) }
    }
}
