import AppKit

final class ModelManagerBackground: NSView {
    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill(); dirtyRect.fill()
    }
}
final class ModelManagerRows: NSStackView {
    override var isFlipped: Bool { true }
}
final class ModelManager: NSObject, NSWindowDelegate {
    let installer: GlintInstaller
    let window: NSWindow
    let rows = ModelManagerRows(), status = NSTextField(wrappingLabelWithString: "")
    let cancel = NSButton(title: "Cancel download", target: nil, action: nil)
    var working = false, control: RecallSetupControl?
    var workingChanged: ((Bool) -> Void)?
    init(installer: GlintInstaller) {
        self.installer = installer
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 740, height: 540),
            styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        super.init()
        window.contentView = ModelManagerBackground(frame: NSRect(x: 0, y: 0, width: 740, height: 540))
        window.title = "Manage local models"
        window.isReleasedWhenClosed = false; window.delegate = self
        window.minSize = NSSize(width: 650, height: 480)
        let title = NSTextField(labelWithString: "Models on this Mac")
        title.font = .systemFont(ofSize: 23, weight: .semibold)
        let detail = NSTextField(wrappingLabelWithString: "Download models to compare recall drafts. Only one model runs at a time and exits after generation. Installed files use disk space. Translation is not enabled by switching models.")
        detail.textColor = .secondaryLabelColor
        rows.orientation = .vertical; rows.alignment = .leading; rows.spacing = 18
        rows.translatesAutoresizingMaskIntoConstraints = false
        let scroll = NSScrollView()
        scroll.hasVerticalScroller = true; scroll.drawsBackground = false
        scroll.documentView = rows
        NSLayoutConstraint.activate([rows.widthAnchor.constraint(equalTo: scroll.contentView.widthAnchor)])
        let refresh = NSButton(title: "Refresh models", target: self, action: #selector(refreshClicked))
        refresh.bezelStyle = .rounded
        cancel.target = self; cancel.action = #selector(cancelClicked); cancel.bezelStyle = .rounded; cancel.isHidden = true
        let actions = NSStackView(views: [refresh, cancel]); actions.spacing = 12
        let stack = NSStackView(views: [title, detail, scroll, actions, status])
        stack.orientation = .vertical; stack.alignment = .leading; stack.spacing = 18
        stack.translatesAutoresizingMaskIntoConstraints = false
        window.contentView!.addSubview(stack)
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: window.contentView!.leadingAnchor, constant: 24),
            stack.trailingAnchor.constraint(equalTo: window.contentView!.trailingAnchor, constant: -24),
            stack.topAnchor.constraint(equalTo: window.contentView!.topAnchor, constant: 24),
            stack.bottomAnchor.constraint(equalTo: window.contentView!.bottomAnchor, constant: -24),
            scroll.heightAnchor.constraint(greaterThanOrEqualToConstant: 210),
            scroll.widthAnchor.constraint(equalTo: stack.widthAnchor),
            detail.widthAnchor.constraint(equalTo: stack.widthAnchor), status.widthAnchor.constraint(equalTo: stack.widthAnchor)
        ])
        status.setAccessibilityIdentifier("model-manager-status")
        refresh.setAccessibilityIdentifier("model-manager-refresh")
        window.center(); refreshRows()
    }
    func show() { refreshRows(); window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
    func refreshRows() {
        rows.arrangedSubviews.forEach { rows.removeArrangedSubview($0); $0.removeFromSuperview() }
        do {
            let store = try installer.recallStore(), selected = try store.selectedID()
            let modelRows = store.rows()
            var installedBytes: Int64 = 0
            for (index, model) in store.catalogue.models.enumerated() {
                let data = modelRows[index], installed = data["installed"] as? Bool == true, ready = data["ready"] as? Bool == true
                let name = NSTextField(labelWithString: model.name + (selected == model.id ? " · Mac default" : ""))
                name.font = .systemFont(ofSize: 16, weight: .semibold)
                let size = ByteCountFormatter.string(fromByteCount: model.bytes, countStyle: .decimal)
                let state = ready ? "Installed" : installed ? "Needs repair" : "Not downloaded"
                let detail = NSTextField(wrappingLabelWithString: "\(state) · Model: \(size) · English recall and experimental expression drafts\nMixed English/Bengali input is available in expression mode. Check every meaning/example; translation quality is not established.")
                detail.textColor = .secondaryLabelColor
                let download = action(installed ? "Repair" : "Download", model.id, #selector(downloadClicked))
                let use = action("Use as default", model.id, #selector(useClicked))
                use.isEnabled = ready && selected != model.id && !working
                let remove = action("Delete", model.id, #selector(deleteClicked))
                remove.contentTintColor = .systemRed; remove.isEnabled = installed && !working
                let buttons = NSStackView(views: [download, use, remove]); buttons.spacing = 10
                let card = NSStackView(views: [name, detail, buttons])
                card.orientation = .vertical; card.alignment = .leading; card.spacing = 8
                rows.addArrangedSubview(card)
                card.widthAnchor.constraint(equalTo: rows.widthAnchor).isActive = true
                detail.widthAnchor.constraint(equalTo: card.widthAnchor).isActive = true
                if installed { installedBytes += (try? installer.fm.attributesOfItem(atPath: store.modelFile(model).path)[.size] as? NSNumber)?.int64Value ?? 0 }
            }
            if !working { status.stringValue = "Installed model files: \(ByteCountFormatter.string(fromByteCount: installedBytes, countStyle: .decimal)). One shared runtime is kept separately. Delete frees model disk space; saved highlights and recall cards remain available." }
        } catch { status.stringValue = error.localizedDescription }
    }
    func action(_ title: String, _ id: String, _ selector: Selector) -> NSButton {
        let button = NSButton(title: title, target: self, action: selector)
        button.identifier = NSUserInterfaceItemIdentifier(id); button.bezelStyle = .rounded
        button.isEnabled = !working; button.setAccessibilityIdentifier("model-\(id)-\(title.lowercased().replacingOccurrences(of: " ", with: "-"))")
        return button
    }
    func perform(_ operation: @escaping () throws -> String, downloading: Bool = false) {
        guard !working else { return }
        working = true; workingChanged?(true); cancel.isHidden = !downloading; cancel.isEnabled = true
        refreshRows(); status.stringValue = downloading ? "Preparing model download…" : "Updating models…"
        DispatchQueue.global(qos: .utility).async { [self] in
            let result = Result { try operation() }
            DispatchQueue.main.async { [self] in
                working = false; control = nil; cancel.isHidden = true; workingChanged?(false)
                refreshRows()
                switch result { case .success(let message): status.stringValue = message
                    case .failure(let error): status.stringValue = error.localizedDescription }
                NSAccessibility.post(element: status, notification: .valueChanged)
            }
        }
    }
    @objc func refreshClicked() { if !working { refreshRows() } }
    @objc func cancelClicked() { control?.cancel(); cancel.isEnabled = false; status.stringValue = "Cancelling download…" }
    @objc func downloadClicked(_ sender: NSButton) {
        guard !working, let id = sender.identifier?.rawValue else { return }
        let current = RecallSetupControl(); control = current
        perform({ [self] in try installer.installRecall(modelID: id, control: current, progress: { [weak self] text in
            DispatchQueue.main.async { self?.status.stringValue = text }
        }) }, downloading: true)
    }
    @objc func useClicked(_ sender: NSButton) {
        guard let id = sender.identifier?.rawValue else { return }
        perform { [self] in try installer.selectRecallModel(id) }
    }
    @objc func deleteClicked(_ sender: NSButton) {
        guard !working, let id = sender.identifier?.rawValue, let store = try? installer.recallStore(), let model = try? store.model(id) else { return }
        let alert = NSAlert()
        alert.messageText = "Delete \(model.name)?"
        alert.informativeText = "This removes its model files. Your highlights and saved recall cards remain available. You can download the model again later."
        alert.alertStyle = .warning; alert.addButton(withTitle: "Delete model"); alert.addButton(withTitle: "Cancel")
        alert.buttons[0].keyEquivalent = ""; alert.buttons[1].keyEquivalent = "\r"
        alert.beginSheetModal(for: window) { [weak self] response in
            guard response == .alertFirstButtonReturn, let self = self else { return }
            self.perform { try self.installer.deleteRecallModel(id) }
        }
    }
    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if working { status.stringValue = "Finish or cancel the model operation before closing this window."; return false }
        return true
    }
}
