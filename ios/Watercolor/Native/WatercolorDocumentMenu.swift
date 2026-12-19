// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit

struct WatercolorDocumentMenu: View {
    var store: ControlStore
    var timelapseSheet: Binding<Bool>? = nil
    var compact: Bool = false
    var glassNamespace: Namespace.ID? = nil
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let file = store.controls(inGroup: "file")
        if !file.isEmpty {
            let busy = store.state?.busy == true
            pillSurface
                .overlay {
                    WatercolorDocumentMenuTrigger(
                        store: store,
                        file: file,
                        busy: busy,
                        title: paintingName,
                        timelapseSheet: timelapseSheet
                    )
                }
        }
    }

    @ViewBuilder
    private var pillSurface: some View {
        let pill = Button {} label: {
            HStack(spacing: 4) {
                if compact {
                    Image(systemName: "doc")
                        .font(.subheadline.weight(.semibold))
                } else {
                    Text(paintingName)
                        .lineLimit(1)
                }
                Image(systemName: "chevron.down")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
            }
            .font(.subheadline.weight(.semibold))
            .foregroundStyle(.primary)
            .frame(minHeight: 34)
        }
        .buttonStyle(.glass(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark)))
        .allowsHitTesting(false)
        .accessibilityHidden(true)

        if let glassNamespace {
            pill.glassEffectID("document", in: glassNamespace)
        } else {
            pill
        }
    }

    private var paintingName: String {
        let raw = (store.state?.document.name ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        let lower = raw.lowercased()
        guard !raw.isEmpty, !lower.hasSuffix(".md"), !raw.hasPrefix(".") else { return "Painting" }
        return WatercolorDocuments.paintingDisplayTitle(raw)
    }
}

private struct WatercolorDocumentMenuTrigger: UIViewRepresentable {
    var store: ControlStore
    let file: [ControlDescriptor]
    let busy: Bool
    let title: String
    var timelapseSheet: Binding<Bool>?

    func makeUIView(context: Context) -> WatercolorDocumentMenuUIButton {
        let button = WatercolorDocumentMenuUIButton(frame: .zero)
        configure(button)
        return button
    }

    func updateUIView(_ uiView: WatercolorDocumentMenuUIButton, context: Context) {
        configure(uiView)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: WatercolorDocumentMenuUIButton, context: Context) -> CGSize? {
        guard let width = proposal.width, let height = proposal.height,
              width.isFinite, height.isFinite else {
            return nil
        }
        return CGSize(width: width, height: height)
    }

    @MainActor
    private func configure(_ button: WatercolorDocumentMenuUIButton) {
        let openTimelapse: (@MainActor () -> Void)?
        if let timelapseSheet {
            openTimelapse = { timelapseSheet.wrappedValue = true }
        } else {
            openTimelapse = nil
        }
        button.configure(
            store: store,
            file: file,
            busy: busy,
            title: title,
            onOpenTimelapse: openTimelapse
        )
    }
}

@MainActor
final class WatercolorDocumentMenuUIButton: UIButton {
    weak var store: ControlStore?
    var onOpenTimelapse: (@MainActor () -> Void)?
    private var menuSignature: String = ""
    private var actionHandlers: [String: @MainActor () -> Void] = [:]

    override init(frame: CGRect) {
        super.init(frame: frame)
        backgroundColor = UIColor.white.withAlphaComponent(0.01)
        isOpaque = false
        showsMenuAsPrimaryAction = true
        preferredMenuElementOrder = .fixed
        isPointerInteractionEnabled = true
        isAccessibilityElement = true
        accessibilityTraits = .button
        accessibilityIdentifier = "wc-document"
        accessibilityHint = "Opens Save, Open, Share, Time-lapse, and Print"
        showsLargeContentViewer = true
        largeContentImage = UIImage(systemName: "doc")
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("WatercolorDocumentMenuUIButton is created programmatically")
    }

    override func menuAttachmentPoint(for configuration: UIContextMenuConfiguration) -> CGPoint {
        CGPoint(x: bounds.midX, y: bounds.maxY + 6)
    }

    @discardableResult
    func invokeMenuAction(_ identifier: String) -> Bool {
        guard let handler = actionHandlers[identifier] else { return false }
        handler()
        return true
    }

    func configure(
        store: ControlStore,
        file: [ControlDescriptor],
        busy: Bool,
        title: String,
        onOpenTimelapse: (@MainActor () -> Void)?
    ) {
        self.store = store
        self.onOpenTimelapse = onOpenTimelapse
        if accessibilityLabel != title {
            accessibilityLabel = title
            largeContentTitle = title
        }
        let currentJxlQuality = store.state?.stringValue(for: "jxlQuality") ?? "lossless"
        var sig = "\(busy ? "busy:1" : "busy:0")|jxl:\(currentJxlQuality)|"
        for control in file {
            let interactive = store.isActionInteractive(control)
            sig.append("\(control.id):\(control.label):\(control.symbol ?? ""):\(interactive ? 1 : 0)|")
        }
        guard sig != menuSignature || self.menu == nil else { return }
        menuSignature = sig
        self.menu = buildMenu(file: file, busy: busy, store: store)
    }

    private func buildMenu(
        file: [ControlDescriptor],
        busy: Bool,
        store: ControlStore
    ) -> UIMenu {
        var handlers: [String: @MainActor () -> Void] = [:]

        func makeAction(
            id: String,
            title: String,
            symbol: String? = nil,
            enabled: Bool,
            state: UIMenuElement.State = .off,
            perform: @escaping @MainActor () -> Void
        ) -> UIAction {
            if enabled {
                handlers[id] = perform
            }
            let image: UIImage? = symbol.flatMap { UIImage(systemName: $0) ?? UIImage(systemName: "circle") }
            let action = UIAction(
                title: title,
                image: image,
                attributes: enabled ? [] : [.disabled],
                state: state
            ) { [weak self] _ in
                self?.invokeMenuAction(id)
            }
            action.accessibilityIdentifier = id
            return action
        }

        let primaryActions: [UIMenuElement] = file.filter { $0.id != "new" && $0.id != "open" }.map { control -> UIMenuElement in
            let controlId = control.id
            if controlId == "save" {
                let saveEnabled = store.isActionInteractive(control)
                return UIMenu(
                    title: control.label,
                    image: UIImage(systemName: control.symbol ?? "square.and.arrow.down"),
                    children: [
                        makeAction(
                            id: "wc-doc-option-save",
                            title: "JPEG XL",
                            symbol: "sparkles.rectangle.stack",
                            enabled: saveEnabled
                        ) { [weak self] in
                            if let liveStore = self?.store {
                                Task { await liveStore.invoke("save") }
                            }
                        },
                        makeAction(
                            id: "wc-doc-export-png",
                            title: "PNG",
                            symbol: "photo",
                            enabled: !busy
                        ) { [weak self] in
                            if let liveStore = self?.store {
                                Task { await liveStore.invoke("export", .string("png")) }
                            }
                        },
                        makeAction(
                            id: "wc-doc-export-jpeg",
                            title: "JPEG",
                            symbol: "photo.fill",
                            enabled: !busy
                        ) { [weak self] in
                            if let liveStore = self?.store {
                                Task { await liveStore.invoke("export", .string("jpeg")) }
                            }
                        },
                        makeAction(
                            id: "wc-doc-export-ora",
                            title: "Layers (.ora)",
                            symbol: "square.3.layers.3d",
                            enabled: !busy
                        ) { [weak self] in
                            if let liveStore = self?.store {
                                Task { await liveStore.invoke("export", .string("ora")) }
                            }
                        },
                    ]
                )
            }
            let optionId = "wc-doc-option-\(controlId)"
            return makeAction(
                id: optionId,
                title: control.label,
                symbol: control.symbol ?? "circle",
                enabled: store.isActionInteractive(control)
            ) { [weak self] in
                if controlId == "timelapse", let openTimelapse = self?.onOpenTimelapse {
                    openTimelapse()
                } else if let liveStore = self?.store {
                    Task { await liveStore.invoke(controlId) }
                }
            }
        }

        let documentActions = file.filter { $0.id == "new" || $0.id == "open" }.map { control in
            let controlId = control.id
            let optionId = "wc-doc-option-\(controlId)"
            return makeAction(
                id: optionId,
                title: control.label,
                symbol: control.symbol ?? "circle",
                enabled: store.isActionInteractive(control)
            ) { [weak self] in
                if let liveStore = self?.store {
                    Task { await liveStore.invoke(controlId) }
                }
            }
        }

        let saveAsAction = makeAction(
            id: "wc-doc-option-saveAs",
            title: "Save As…",
            symbol: "square.and.arrow.down.on.square",
            enabled: !busy
        ) { [weak self] in
            if let liveStore = self?.store {
                Task { await liveStore.invoke("saveAs") }
            }
        }

        let currentJxlQuality = store.state?.stringValue(for: "jxlQuality") ?? "lossless"
        let jxlMenu = UIMenu(
            title: "JPEG XL",
            image: UIImage(systemName: "sparkles.rectangle.stack"),
            children: [
                makeAction(
                    id: "wc-doc-jxl-lossless",
                    title: "Lossless",
                    enabled: !busy,
                    state: currentJxlQuality == "lossless" ? .on : .off
                ) { [weak self] in
                    if let liveStore = self?.store {
                        Task { await liveStore.invoke("export", .string("jxl:lossless")) }
                    }
                },
                makeAction(
                    id: "wc-doc-jxl-veryhigh",
                    title: "Very high",
                    enabled: !busy,
                    state: currentJxlQuality == "veryhigh" ? .on : .off
                ) { [weak self] in
                    if let liveStore = self?.store {
                        Task { await liveStore.invoke("export", .string("jxl:veryhigh")) }
                    }
                },
                makeAction(
                    id: "wc-doc-jxl-high",
                    title: "High",
                    enabled: !busy,
                    state: currentJxlQuality == "high" ? .on : .off
                ) { [weak self] in
                    if let liveStore = self?.store {
                        Task { await liveStore.invoke("export", .string("jxl:high")) }
                    }
                },
            ]
        )
        let shareFormatMenu = UIMenu(
            title: "Share format",
            image: UIImage(systemName: "square.and.arrow.up"),
            children: [
                makeAction(id: "wc-doc-share-png", title: "PNG", symbol: "photo", enabled: !busy) { [weak self] in
                    if let liveStore = self?.store {
                        Task { await liveStore.invoke("share", .string("png")) }
                    }
                },
                makeAction(id: "wc-doc-share-jxl", title: "JPEG XL", symbol: "sparkles.rectangle.stack", enabled: !busy) { [weak self] in
                    if let liveStore = self?.store {
                        Task { await liveStore.invoke("share", .string("jxl")) }
                    }
                },
                makeAction(id: "wc-doc-share-svg", title: "SVG", symbol: "point.3.connected.trianglepath.dotted", enabled: !busy) { [weak self] in
                    if let liveStore = self?.store {
                        Task { await liveStore.invoke("share", .string("svg")) }
                    }
                },
            ]
        )

        let printAction = makeAction(
            id: "wc-doc-option-print",
            title: "Print…",
            symbol: "printer",
            enabled: !busy
        ) { [weak self] in
            if let liveStore = self?.store {
                Task { await liveStore.invoke("print") }
            }
        }

        let advancedMenu = UIMenu(
            title: "Advanced",
            image: UIImage(systemName: "ellipsis.circle"),
            children: [saveAsAction, jxlMenu, shareFormatMenu, printAction]
        )

        self.actionHandlers = handlers

        var sections: [UIMenuElement] = []
        if !primaryActions.isEmpty {
            sections.append(UIMenu(title: "", options: .displayInline, children: primaryActions))
        }
        if !documentActions.isEmpty {
            sections.append(UIMenu(title: "", options: .displayInline, children: documentActions))
        }
        sections.append(UIMenu(title: "", options: .displayInline, children: [advancedMenu]))
        return UIMenu(title: "", children: sections)
    }
}
