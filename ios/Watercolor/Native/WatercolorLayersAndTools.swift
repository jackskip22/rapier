// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit
import UniformTypeIdentifiers


struct WatercolorLayersButton: View {
    var store: ControlStore
    let action: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let count = store.layers.count
        Button(action: action) {
            HStack(spacing: 4) {
                Image(systemName: "square.3.layers.3d")
                    .font(.subheadline.weight(.semibold))
                if count > 0 {
                    Text("\(count)")
                        .font(.caption.weight(.semibold).monospacedDigit())
                        .foregroundStyle(WatercolorStudioGlass.secondaryForeground(colorScheme: colorScheme, canvasDark: canvasDark))
                }
            }
            .foregroundStyle(.primary)
            .frame(minHeight: 34)
        }
        .buttonStyle(.glass(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark)))
        .accessibilityLabel(count > 0 ? "Layers, \(count)" : "Layers")
        .accessibilityHint("Opens the layers list")
        .accessibilityIdentifier("wc-layers")
        .accessibilityShowsLargeContentViewer {
            Label(count > 0 ? "Layers (\(count))" : "Layers", systemImage: "square.3.layers.3d")
        }
    }
}


struct WatercolorLayersSheet: View {
    var store: ControlStore
    var isPopover: Bool = false
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @State private var expandedLayerId: String?

    init(store: ControlStore, isPopover: Bool = false) {
        self.store = store
        self.isPopover = isPopover
        _expandedLayerId = State(initialValue: store.layers.first(where: { !$0.live })?.id)
    }

    private var layers: [WatercolorLayerItem] {
        store.layers
    }

    private var committedLayers: [WatercolorLayerItem] {
        store.committedLayers
    }

    private var popoverHeight: CGFloat {
        guard !layers.isEmpty else { return dynamicTypeSize.isAccessibilitySize ? 280 : 220 }
        let isAX = dynamicTypeSize.isAccessibilitySize
        let rowStride: CGFloat = isAX ? 84 : 58
        let expandedExtra: CGFloat = expandedLayerId != nil ? (isAX ? 140 : 96) : 0
        let rowsHeight = CGFloat(layers.count) * rowStride + expandedExtra + 68
        return min(isAX ? 540 : 480, max(230, rowsHeight))
    }

    var body: some View {
        NavigationStack {
            Group {
                if layers.isEmpty {
                    VStack(spacing: 12) {
                        Image(systemName: "square.3.layers.3d")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary)
                        HStack(spacing: 2) {
                            Text("No layers yet")
                                .font(.headline)
                            WatercolorInfoButton(about: "Layers", text: "Paint or draw on the canvas, or add a fresh layer.",
                                                 identifier: "wc-layers-info")
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .padding(24)
                } else {
                    List {
                        ForEach(layers) { layer in
                            layerRow(layer)
                                .listRowInsets(EdgeInsets(top: 6, leading: 16, bottom: 6, trailing: 16))
                                .listRowBackground(layer.selected ? Color.accentColor.opacity(0.08) : Color.clear)
                        }
                        .onMove { source, destination in
                            reorderLayers(from: source, to: destination)
                        }
                        .onDelete { offsets in
                            for index in offsets {
                                guard index < layers.count else { continue }
                                let item = layers[index]
                                if !item.live {
                                    Task { await store.invoke("layers.delete", .string(item.id)) }
                                }
                            }
                        }
                    }
                    .listStyle(.plain)
                    .scrollContentBackground(.hidden)
                }
            }
            .navigationTitle("Layers")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if !isPopover {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Done") { dismiss() }
                            .accessibilityHint("Closes layers")
                            .accessibilityIdentifier("wc-layers-close")
                    }
                }
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        Task { await store.invoke("layers.add") }
                    } label: {
                        Label("Add Layer", systemImage: "plus")
                    }
                    .accessibilityLabel("Add Layer")
                    .accessibilityHint("Adds a new layer above the painting")
                    .accessibilityIdentifier("wc-layers-add")
                }
            }
        }
        .frame(width: isPopover ? 340 : nil, height: isPopover ? popoverHeight : nil)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-layers-sheet")
        .modifier(WatercolorLayersPresentationModifier(isPopover: isPopover))
        .watercolorPresentationSurface()
        .onAppear {
            if expandedLayerId == nil {
                expandedLayerId = committedLayers.first?.id
            }
        }
    }

    @ViewBuilder
    private func layerRow(_ layer: WatercolorLayerItem) -> some View {
        let isExpanded: Bool = expandedLayerId == layer.id && !layer.live
        let committedIdx: Int? = store.committedLayerIndex(for: layer.id)

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                layerMainButton(layer, isExpanded: isExpanded, committedIdx: committedIdx)
                if !layer.live {
                    layerVisibilityButton(layer)
                }
            }

            if isExpanded {
                layerExpandedControls(layer, committedIdx: committedIdx)
            }
        }
    }

    @ViewBuilder
    private func layerMainButton(_ layer: WatercolorLayerItem, isExpanded: Bool, committedIdx: Int?) -> some View {
        let rowLabel: String = layer.live ? "\(layer.name), active wash" : layer.name
        let rowValue: String = layer.live ? "Active" : "\(Int((layer.opacity * 100).rounded())) percent" + (layer.hidden ? ", hidden" : "")
        let rowHint: String = layer.live ? "Active wet layer" : (isExpanded ? "Collapses layer controls" : "Selects layer and shows opacity and order controls")
        let rowTraits: AccessibilityTraits = layer.selected ? .isSelected : []
        let button = Button {
            if !layer.live {
                expandedLayerId = isExpanded ? nil : layer.id
                Task { await store.invoke("layers.select", .string(layer.id)) }
            }
        } label: {
            layerRowLabel(layer)
        }
        let described = button
            .buttonStyle(.plain)
            .accessibilityLabel(rowLabel)
            .accessibilityValue(rowValue)
            .accessibilityHint(rowHint)
            .accessibilityAddTraits(rowTraits)
        layerRowActions(described, layer: layer, committedIdx: committedIdx)
            .accessibilityIdentifier("wc-layer-row-\(layer.id)")
    }

    @ViewBuilder
    private func layerRowLabel(_ layer: WatercolorLayerItem) -> some View {
        let percent: Int = Int((layer.opacity * 100).rounded())
        let statusText: String = layer.live ? "Active" : "\(percent)%" + (layer.hidden ? " · Hidden" : "")
        let rowStyle: HierarchicalShapeStyle = layer.hidden ? .secondary : .primary
        let nameWeight: Font.Weight = layer.selected ? .semibold : .regular
        HStack(spacing: 10) {
            Image(systemName: symbolForKind(layer.kind))
                .font(.subheadline.weight(.medium))
                .foregroundStyle(rowStyle)
                .frame(width: 24)

            VStack(alignment: .leading, spacing: 2) {
                Text(layer.name)
                    .font(.subheadline.weight(nameWeight))
                    .foregroundStyle(rowStyle)
                    .lineLimit(1)
                Text(statusText)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Spacer(minLength: 0)
        }
        .frame(minHeight: 44)
        .contentShape(Rectangle())
    }

    private func layerRowActions<Row: View>(_ row: Row, layer: WatercolorLayerItem, committedIdx: Int?) -> some View {
        let visibilityActionName: String = layer.hidden ? "Show layer" : "Hide layer"
        let withVisibility = row.accessibilityAction(named: visibilityActionName) {
            if !layer.live {
                Task { await store.invoke("layers.toggleHidden", .string(layer.id)) }
            }
        }
        let withUp = withVisibility.accessibilityAction(named: "Move layer up") {
            if !layer.live, let idx = committedIdx, idx > 0 {
                moveCommittedLayer(layer.id, toIndex: idx - 1)
            }
        }
        let withDown = withUp.accessibilityAction(named: "Move layer down") {
            if !layer.live, let idx = committedIdx, idx < committedLayers.count - 1 {
                moveCommittedLayer(layer.id, toIndex: idx + 1)
            }
        }
        return withDown.accessibilityAction(named: "Delete layer") {
            if !layer.live {
                Task { await store.invoke("layers.delete", .string(layer.id)) }
            }
        }
    }

    @ViewBuilder
    private func layerVisibilityButton(_ layer: WatercolorLayerItem) -> some View {
        let symbol: String = layer.hidden ? "eye.slash" : "eye"
        let label: String = layer.hidden ? "Show \(layer.name)" : "Hide \(layer.name)"
        let hint: String = layer.hidden ? "Makes this layer visible on the painting" : "Hides this layer on the painting"
        let style: HierarchicalShapeStyle = layer.hidden ? .secondary : .primary
        Button {
            Task { await store.invoke("layers.toggleHidden", .string(layer.id)) }
        } label: {
            Image(systemName: symbol)
                .font(.subheadline)
                .foregroundStyle(style)
                .frame(width: 44, height: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityHint(hint)
        .accessibilityIdentifier("wc-layer-hide-\(layer.id)")
    }

    @ViewBuilder
    private func layerExpandedControls(_ layer: WatercolorLayerItem, committedIdx: Int?) -> some View {
        let percent: Int = Int((layer.opacity * 100).rounded())
        let opacity: Binding<Double> = Binding(
            get: { layer.opacity },
            set: { next in setLayerOpacity(layer.id, opacity: next) }
        )
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("Opacity")
                    .font(.caption.weight(.medium))
                    .foregroundStyle(.secondary)
                Slider(
                    value: opacity,
                    in: 0.05...1.0,
                    step: 0.01
                )
                .accessibilityLabel("Opacity for \(layer.name)")
                .accessibilityValue("\(percent) percent")
                .accessibilityHint("Adjusts opacity for \(layer.name)")
                .accessibilityIdentifier("wc-layer-opacity-\(layer.id)")
                Text("\(percent)%")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .frame(minWidth: 38, alignment: .trailing)
                    .fixedSize(horizontal: true, vertical: false)
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    layerOrderButtons(layer: layer, committedIdx: committedIdx)
                    Spacer(minLength: 0)
                    layerDeleteButton(layer: layer)
                }
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        layerOrderButtons(layer: layer, committedIdx: committedIdx)
                    }
                    layerDeleteButton(layer: layer)
                }
            }
        }
        .padding(.top, 2)
    }

    @ViewBuilder
    private func layerOrderButtons(layer: WatercolorLayerItem, committedIdx: Int?) -> some View {
        if let idx = committedIdx {
            Button {
                moveCommittedLayer(layer.id, toIndex: max(0, idx - 1))
            } label: {
                Label("Up", systemImage: "arrow.up")
                    .font(.caption.weight(.medium))
            }
            .buttonStyle(.bordered)
            .disabled(idx <= 0)
            .accessibilityLabel("Move \(layer.name) up")
            .accessibilityHint("Moves this layer one step higher")
            .accessibilityIdentifier("wc-layer-up-\(layer.id)")

            Button {
                moveCommittedLayer(layer.id, toIndex: min(committedLayers.count - 1, idx + 1))
            } label: {
                Label("Down", systemImage: "arrow.down")
                    .font(.caption.weight(.medium))
            }
            .buttonStyle(.bordered)
            .disabled(idx >= committedLayers.count - 1)
            .accessibilityLabel("Move \(layer.name) down")
            .accessibilityHint("Moves this layer one step lower")
            .accessibilityIdentifier("wc-layer-down-\(layer.id)")
        }
    }

    private func layerDeleteButton(layer: WatercolorLayerItem) -> some View {
        Button(role: .destructive) {
            Task { await store.invoke("layers.delete", .string(layer.id)) }
        } label: {
            Label("Delete", systemImage: "trash")
                .font(.caption.weight(.medium))
                .foregroundStyle(.red)
        }
        .buttonStyle(.bordered)
        .tint(.red)
        .accessibilityLabel("Delete \(layer.name)")
        .accessibilityHint("Deletes this layer from the painting")
        .accessibilityIdentifier("wc-layer-delete-\(layer.id)")
    }

    private func symbolForKind(_ kind: String) -> String {
        switch kind {
        case "water": return "drop.halffull"
        case "paint": return "paintbrush.pointed"
        case "ink": return "scribble.variable"
        case "text": return "textformat"
        case "image": return "photo"
        default: return "square.on.circle"
        }
    }

    private struct LayerOpacityPayload: Encodable, Sendable {
        let id: String
        let opacity: Double
    }

    private struct LayerMovePayload: Encodable, Sendable {
        let id: String
        let toIndex: Int
    }

    private func setLayerOpacity(_ id: String, opacity: Double) {
        let payload = LayerOpacityPayload(id: id, opacity: opacity)
        Task { await store.invokeEncoded("layers.opacity", payload: payload) }
    }

    private func moveCommittedLayer(_ id: String, toIndex: Int) {
        let payload = LayerMovePayload(id: id, toIndex: toIndex)
        Task { await store.invokeEncoded("layers.move", payload: payload) }
    }

    private func reorderLayers(from source: IndexSet, to destination: Int) {
        guard let fromListIndex = source.first, fromListIndex < layers.count else { return }
        let moved = layers[fromListIndex]
        guard !moved.live else { return }
        let liveOffset = layers.prefix(while: { $0.live }).count
        let targetRaw = destination > fromListIndex ? destination - 1 : destination
        let committedTarget = max(0, min(committedLayers.count - 1, targetRaw - liveOffset))
        moveCommittedLayer(moved.id, toIndex: committedTarget)
    }
}

private struct WatercolorLayersPresentationModifier: ViewModifier {
    let isPopover: Bool

    func body(content: Content) -> some View {
        if isPopover {
            content.presentationCompactAdaptation(.popover)
        } else {
            content.watercolorSheetPresentation([.medium, .large])
        }
    }
}


struct WatercolorDrawColorTray: View {
    var store: ControlStore
    var onStartDropper: () -> Void = {}
    @State private var customColor: Color
    @State private var editingHex = false
    @State private var hexDraft: String
    @State private var copiedHex = false
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    init(store: ControlStore, onStartDropper: @escaping () -> Void = {}) {
        self.store = store
        self.onStartDropper = onStartDropper
        let initialHex = store.state?.stringValue(for: "drawInk") ?? "#1c1c1e"
        _customColor = State(initialValue: NativeSwatchColor.color(fromHex: initialHex))
        _hexDraft = State(initialValue: initialHex.uppercased())
    }

    var body: some View {
        let currentHex = (store.state?.stringValue(for: "drawInk") ?? "#1c1c1e").lowercased()
        let recentInks = WatercolorStateDecoders.recentInks(from: store.state?.stringValue(for: "recentInksJson"))
        VStack(alignment: .leading, spacing: 8) {
            if editingHex {
                HStack(spacing: 8) {
                    TextField("Hex color", text: $hexDraft)
                        .textInputAutocapitalization(.characters)
                        .autocorrectionDisabled()
                        .font(.subheadline.monospaced())
                        .submitLabel(.done)
                        .onSubmit { commitHexDraft() }
                        .frame(minHeight: 44)
                        .accessibilityLabel("Hex color")
                        .accessibilityIdentifier("wc-draw-hex-field")

                    Button("Done") {
                        commitHexDraft()
                    }
                    .buttonStyle(.borderedProminent)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("wc-draw-hex-apply")
                }
                .padding(.horizontal, 16)
                .padding(.top, 10)
            }

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 10) {
                    ColorPicker("Custom color", selection: $customColor, supportsOpacity: false)
                        .labelsHidden()
                        .frame(width: 44, height: 44)
                        .onChange(of: customColor) { _, next in
                            if let hex = WatercolorStateDecoders.hexString(from: next),
                               !WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: hex, activeInk: currentHex) {
                                hexDraft = hex.uppercased()
                                Task { await store.invoke("draw.ink", .string(hex)) }
                            }
                        }
                        .accessibilityLabel("Custom color")
                        .accessibilityHint("Chooses a custom drawing color")
                        .accessibilityIdentifier("wc-draw-color-picker")

                    Button {
                        onStartDropper()
                        Task { await store.invoke("colorDropper.start", .string("next")) }
                    } label: {
                        Image(systemName: "eyedropper")
                            .font(.subheadline.weight(.semibold))
                            .frame(width: 44, height: 44)
                            .background(.primary.opacity(0.08), in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Pick a color off the drawing")
                    .accessibilityIdentifier("wc-draw-dropper")

                    Button {
                        hexDraft = currentHex.uppercased()
                        editingHex.toggle()
                    } label: {
                        Text(currentHex.uppercased())
                            .font(.caption.monospaced().weight(.medium))
                            .padding(.horizontal, 10)
                            .frame(minWidth: 44, minHeight: 44)
                            .background(.primary.opacity(0.08), in: .capsule)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Hex color")
                    .accessibilityValue(currentHex.uppercased())
                    .accessibilityIdentifier("wc-draw-hex-toggle")

                    Button {
                        UIPasteboard.general.string = currentHex.uppercased()
                        copiedHex = true
                    } label: {
                        Image(systemName: copiedHex ? "checkmark" : "doc.on.doc")
                            .font(.caption.weight(.semibold))
                            .frame(width: 44, height: 44)
                            .background(.primary.opacity(0.08), in: .circle)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Copy hex color")
                    .accessibilityIdentifier("wc-draw-copy-hex")

                    ForEach(WatercolorSelectionStyleSheet.vectorPalette, id: \.hex) { swatch in
                        let selected = WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: swatch.hex, activeInk: currentHex)
                        Button {
                            hexDraft = swatch.hex.uppercased()
                            Task { await store.invoke("draw.ink", .string(swatch.hex)) }
                        } label: {
                            WatercolorSwatch(hex: swatch.hex, selected: selected, unavailable: false)
                        }
                        .buttonStyle(.plain)
                        .frame(width: 44, height: 44)
                        .accessibilityLabel(swatch.name)
                        .accessibilityHint("Sets drawing color to \(swatch.name)")
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("wc-draw-swatch-\(swatch.name.lowercased().replacingOccurrences(of: " ", with: "-"))")
                    }

                    ForEach(recentInks, id: \.self) { recentHex in
                        let selected = WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: recentHex, activeInk: currentHex)
                        Button {
                            hexDraft = recentHex.uppercased()
                            Task { await store.invoke("draw.ink", .string(recentHex)) }
                        } label: {
                            WatercolorSwatch(hex: recentHex, selected: selected, unavailable: false)
                        }
                        .buttonStyle(.plain)
                        .frame(width: 44, height: 44)
                        .accessibilityLabel("Recent color \(recentHex.uppercased())")
                        .accessibilityAddTraits(selected ? .isSelected : [])
                        .accessibilityIdentifier("wc-draw-recent-\(recentHex.dropFirst())")
                    }

                    if store.activeDrawTool == "paint" {
                        let clearOn = store.state?.boolValue(for: "paintClear") == true
                        Button {
                            Task { await store.invoke("paint.clear", .bool(!clearOn)) }
                        } label: {
                            ZStack {
                                Circle()
                                    .fill(.primary.opacity(clearOn ? 0.16 : 0.06))
                                    .frame(width: 32, height: 32)
                                Image(systemName: "eraser.line.dashed")
                                    .font(.caption.weight(.semibold))
                            }
                            .frame(width: 44, height: 44)
                            .overlay(
                                Circle()
                                    .strokeBorder(clearOn ? Color.accentColor : Color.primary.opacity(0.2), lineWidth: clearOn ? 2 : 1)
                                    .padding(4)
                            )
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Clear: the brush erases")
                        .accessibilityAddTraits(clearOn ? .isSelected : [])
                        .accessibilityIdentifier("wc-paint-clear-chip")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 12)
            }
        }
        .frame(maxWidth: 560)
        .glassEffect(
            WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark),
            in: .rect(cornerRadius: 28)
        )
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-draw-color-tray")
    }

    private func commitHexDraft() {
        if let valid = WatercolorStateDecoders.normalizedHex(hexDraft) {
            hexDraft = valid.uppercased()
            editingHex = false
            Task { await store.invoke("draw.ink", .string(valid)) }
        }
    }
}

struct WatercolorShapeKindTray: View {
    var store: ControlStore
    let onChoose: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    static let shapeKinds: [(id: String, label: String, symbol: String)] = [
        ("rect", "Box", "rectangle"),
        ("ellipse", "Oval", "oval"),
        ("circle", "Circle", "circle"),
        ("triangle", "Triangle", "triangle"),
        ("diamond", "Diamond", "diamond"),
        ("star", "Star", "star"),
        ("hexagon", "Hexagon", "hexagon"),
        ("pentagon", "Pentagon", "pentagon"),
        ("octagon", "Octagon", "octagon"),
        ("line", "Line", "line.diagonal"),
        ("arrow", "Arrow", "arrow.up.right"),
    ]

    var body: some View {
        let current = store.state?.stringValue(for: "shapeKind") ?? "rect"
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                ForEach(Self.shapeKinds, id: \.id) { kind in
                    let selected = current == kind.id
                    Button {
                        Task { await store.invoke("shape.kind", .string(kind.id)) }
                        onChoose()
                    } label: {
                        VStack(spacing: 4) {
                            Image(systemName: kind.symbol)
                                .font(.system(size: 20, weight: .medium))
                                .frame(width: 40, height: 28)
                            Text(kind.label)
                                .font(.caption2.weight(selected ? .semibold : .regular))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 6)
                        .frame(minWidth: 62, minHeight: 58)
                        .background(selected ? Color.primary.opacity(0.10) : .clear, in: .rect(cornerRadius: 14))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(kind.label)
                    .accessibilityHint("Selects \(kind.label) shape")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("wc-shape-kind-\(kind.id)")
                }
            }
            .padding(10)
        }
        .foregroundStyle(.primary)
        .frame(maxWidth: 560)
        .glassEffect(
            WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark),
            in: .rect(cornerRadius: 28)
        )
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-shape-tray")
    }
}

struct WatercolorPaintBrushTray: View {
    var store: ControlStore
    let onOpenAngleDial: () -> Void
    let onChoose: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let brushes = store.paintBrushes
        let current = store.state?.stringValue(for: "paintBrushId") ?? ""
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                WatercolorAngleChip(store: store, action: onOpenAngleDial)
                ForEach(brushes) { item in
                    let selected = item.id == current
                    Button {
                        Task { await store.invoke("paint.brush", .string(item.id)) }
                        onChoose()
                    } label: {
                        VStack(spacing: 4) {
                            Image(systemName: item.isTool ? "wand.and.rays" : "paintbrush.pointed")
                                .font(.system(size: 18, weight: .medium))
                                .frame(width: 44, height: 30)
                            Text(item.name)
                                .font(.caption2.weight(selected ? .semibold : .regular))
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                        .padding(.horizontal, 8)
                        .frame(minWidth: 72, minHeight: 62)
                        .background(selected ? Color.primary.opacity(0.10) : .clear, in: .rect(cornerRadius: 16))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(item.name)
                    .accessibilityHint("Selects \(item.name) brush")
                    .accessibilityAddTraits(selected ? .isSelected : [])
                    .accessibilityIdentifier("wc-paint-brush-\(item.id)")
                }
            }
            .padding(10)
        }
        .foregroundStyle(.primary)
        .frame(maxWidth: 560)
        .glassEffect(
            WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark),
            in: .rect(cornerRadius: 28)
        )
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-paint-brush-tray")
    }
}


struct WatercolorDrawToolSheet: View {
    private struct UploadedFilePayload: Encodable, Sendable {
        let name: String
        let mime: String
        let base64: String
    }

    private struct PaintMixPayload: Encodable, Sendable {
        var a: String?
        var b: String?
        var amount: Double?
        var use: Bool?
    }

    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var importingMyPaintBrush = false

    var body: some View {
        let tool = store.activeDrawTool
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    switch tool {
                    case "brush":
                        penControls
                    case "paint":
                        rasterPaintControls
                    case "shape":
                        shapeControls
                    case "text":
                        textControls
                    case "erase":
                        eraserControls
                    case "effects":
                        effectsControls
                    case "select":
                        selectOptionControls
                    default:
                        penControls
                    }
                }
                .padding(22)
            }
            .navigationTitle(sheetTitle(for: tool))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes tool settings")
                        .accessibilityIdentifier("wc-tool-sheet-done")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-tool-sheet")
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
        .fileImporter(
            isPresented: $importingMyPaintBrush,
            allowedContentTypes: Self.myPaintContentTypes,
            allowsMultipleSelection: false
        ) { result in
            handleMyPaintBrushImport(result)
        }
    }

    private static var myPaintContentTypes: [UTType] {
        var list: [UTType] = [.json, .data]
        if let myb = UTType(filenameExtension: "myb"), !list.contains(myb) {
            list.insert(myb, at: 0)
        }
        return list
    }

    private func handleMyPaintBrushImport(_ result: Result<[URL], Error>) {
        let url: URL
        switch result {
        case .failure(let error):
            if (error as NSError).code == NSUserCancelledError { return }
            store.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
            return
        case .success(let urls):
            guard let first = urls.first else { return }
            url = first
        }
        let storeRef = store
        Task { @MainActor in
            let bgGuard = BackgroundTaskGuard(name: "app.watercolor.mypaint-import")
            let worker = Task.detached(priority: .userInitiated) {
                try WatercolorImageAdmission.prepareStudioImport(from: url, mode: .mypaintBrush)
            }
            bgGuard.beginIfNeeded { worker.cancel() }
            defer { bgGuard.endIfNeeded() }
            do {
                let prepared = try await worker.value
                let payload = UploadedFilePayload(
                    name: prepared.name,
                    mime: prepared.mime,
                    base64: prepared.data.base64EncodedString()
                )
                let res = await storeRef.invokeEncoded("paint.addBrush", payload: payload)
                if !res.ok {
                    storeRef.postLocalNotice("Not a MyPaint brush (.myb)")
                }
            } catch {
                storeRef.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
            }
        }
    }

    private func sheetTitle(for tool: String) -> String {
        switch tool {
        case "brush": return "Pen"
        case "paint": return "Brushes"
        case "shape": return "Shape"
        case "text": return "Text Style"
        case "erase": return "Eraser"
        case "effects": return "Effects"
        case "select": return "Select Options"
        default: return "Tool"
        }
    }

    nonisolated static let penModes: [(id: String, label: String)] = [
        ("brush", "Ink pen"),
        ("writing", "Writing pen"),
        ("fine", "Fine pen"),
        ("pen", "Line"),
    ]

    nonisolated static func penModeLabel(for id: String) -> String {
        penModes.first(where: { $0.id == id })?.label ?? "Ink pen"
    }

    @ViewBuilder
    private var penControls: some View {
        let mode = store.state?.stringValue(for: "penMode") ?? "brush"
        let nib = store.state?.doubleValue(for: "drawNib") ?? 9
        let smooth = store.state?.doubleValue(for: "drawSmooth") ?? 25

        ViewThatFits(in: .horizontal) {
            HStack {
                Text("Pen mode").font(.subheadline.weight(.medium))
                Spacer()
                penModePicker(mode: mode)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Pen mode").font(.subheadline.weight(.medium))
                penModePicker(mode: mode)
            }
        }

        sliderRow(title: "Width", value: nib, range: 2...24, step: 1, readout: "\(Int(nib.rounded())) pt", id: "wc-pen-nib") { next in
            Task { await store.invoke("draw.nib", .number(next)) }
        }

        if mode == "pen" {
            sliderRow(title: "Smooth", value: smooth, range: 0...100, step: 1, readout: "\(Int(smooth.rounded()))%", id: "wc-pen-smooth") { next in
                Task { await store.invoke("draw.smooth", .number(next)) }
            }
        }
    }

    private func penModePicker(mode: String) -> some View {
        Picker("Pen mode", selection: Binding(
            get: { mode },
            set: { next in Task { await store.invoke("pen.mode", .string(next)) } }
        )) {
            ForEach(Self.penModes, id: \.id) { item in
                Text(item.label).tag(item.id)
            }
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
        .accessibilityHint("Chooses Ink pen, Writing pen, Fine pen, or Line")
        .accessibilityIdentifier("wc-pen-mode-picker")
    }

    @ViewBuilder
    private var rasterPaintControls: some View {
        let size = store.state?.doubleValue(for: "paintSize") ?? 50
        let load = store.state?.doubleValue(for: "paintDipLoad") ?? 1.0
        let water = store.state?.doubleValue(for: "paintDipWater") ?? 0.0
        let strength = store.state?.stringValue(for: "paintStrength") ?? "firm"
        let clearOn = store.state?.boolValue(for: "paintClear") == true
        let ownBrush = store.state?.boolValue(for: "paintOwn") == true
        let fitsFinger = store.state?.boolValue(for: "paintFitsFinger") == true
        let mixA = store.state?.stringValue(for: "paintMixA") ?? "#1c1c1e"
        let mixB = store.state?.stringValue(for: "paintMixB") ?? "#ffffff"
        let mixAmount = store.state?.doubleValue(for: "paintMixAmount") ?? 50
        let mixResultHex = store.state?.stringValue(for: "paintMixResultHex") ?? mixA
        let sampleSize = Int((store.state?.doubleValue(for: "paintSampleSize") ?? 1).rounded())

        VStack(alignment: .leading, spacing: 6) {
            Text("Brush firmness").font(.subheadline.weight(.medium))
            Picker("Brush firmness", selection: Binding(
                get: { strength },
                set: { next in Task { await store.invoke("paint.strength", .string(next)) } }
            )) {
                Text("Firm").tag("firm")
                Text("Light").tag("light")
            }
            .watercolorAdaptiveSegmentedPicker()
            .accessibilityIdentifier("wc-paint-strength")
        }

        Toggle("Clear", isOn: Binding(
            get: { clearOn },
            set: { next in Task { await store.invoke("paint.clear", .bool(next)) } }
        ))
        .accessibilityHint("Erases with the current brush head")
        .accessibilityIdentifier("wc-paint-clear")

        sliderRow(title: "Size", value: size, range: 0...100, step: 1, readout: "\(Int(size.rounded()))", id: "wc-paint-size") { next in
            Task { await store.invoke("paint.size", .number(next)) }
        }

        VStack(alignment: .leading, spacing: 8) {
            Text("Brush angle").font(.subheadline.weight(.medium))
            WatercolorAngleDial(store: store)
        }

        Divider()

        sliderRow(title: "Paint load", value: load, range: 0...1, step: 0.01, readout: "\(Int((load * 100).rounded()))%", id: "wc-paint-dip-load") { next in
            setDip(load: next, water: water)
        }

        sliderRow(title: "Water", value: water, range: 0...1, step: 0.01, readout: "\(Int((water * 100).rounded()))%", id: "wc-paint-dip-water") { next in
            setDip(load: load, water: next)
        }

        Button("Re-dip") {
            Task { await store.invoke("paint.redip") }
        }
        .buttonStyle(.bordered)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-paint-redip")

        Divider()

        DisclosureGroup("Mix colors") {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 12) {
                    ColorPicker(
                        "First paint color",
                        selection: Binding(
                            get: { NativeSwatchColor.color(fromHex: mixA) },
                            set: { next in
                                if let hex = WatercolorStateDecoders.hexString(from: next) {
                                    Task { await store.invokeEncoded("paint.mix", payload: PaintMixPayload(a: hex)) }
                                }
                            }
                        ),
                        supportsOpacity: false
                    )
                    .labelsHidden()
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("First paint color")
                    .accessibilityIdentifier("wc-paint-mix-a")

                    ColorPicker(
                        "Second paint color",
                        selection: Binding(
                            get: { NativeSwatchColor.color(fromHex: mixB) },
                            set: { next in
                                if let hex = WatercolorStateDecoders.hexString(from: next) {
                                    Task { await store.invokeEncoded("paint.mix", payload: PaintMixPayload(b: hex)) }
                                }
                            }
                        ),
                        supportsOpacity: false
                    )
                    .labelsHidden()
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Second paint color")
                    .accessibilityIdentifier("wc-paint-mix-b")

                    Button {
                        Task { await store.invokeEncoded("paint.mix", payload: PaintMixPayload(use: true)) }
                    } label: {
                        HStack(spacing: 6) {
                            Circle()
                                .fill(NativeSwatchColor.color(fromHex: mixResultHex))
                                .frame(width: 18, height: 18)
                                .overlay(Circle().strokeBorder(.primary.opacity(0.2), lineWidth: 1))
                            Text("Use mix")
                        }
                    }
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("wc-paint-mix-use")
                }

                sliderRow(title: "Mix", value: mixAmount, range: 0...100, step: 1, readout: "\(Int(mixAmount.rounded()))%", id: "wc-paint-mix-amount") { next in
                    Task { await store.invokeEncoded("paint.mix", payload: PaintMixPayload(amount: next)) }
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("Sample").font(.subheadline.weight(.medium))
                    Picker("Sample", selection: Binding(
                        get: { sampleSize },
                        set: { next in Task { await store.invoke("paint.sampleSize", .number(Double(next))) } }
                    )) {
                        Text("1 px").tag(1)
                        Text("5 px").tag(5)
                        Text("11 px").tag(11)
                    }
                    .watercolorAdaptiveSegmentedPicker()
                    .accessibilityIdentifier("wc-paint-sample-size")
                }
            }
            .padding(.top, 8)
        }
        .accessibilityIdentifier("wc-paint-mix-group")

        Divider()

        if ownBrush {
            Toggle("Fit", isOn: Binding(
                get: { fitsFinger },
                set: { next in Task { await store.invoke("paint.fitFinger", .bool(next)) } }
            ))
            .accessibilityHint("Fits custom brush response for finger painting")
            .accessibilityIdentifier("wc-paint-fit-finger")
        }

        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { myPaintBrushButtons(ownBrush: ownBrush) }
            VStack(alignment: .leading, spacing: 8) { myPaintBrushButtons(ownBrush: ownBrush) }
        }
    }

    @ViewBuilder
    private func myPaintBrushButtons(ownBrush: Bool) -> some View {
        Button {
            importingMyPaintBrush = true
        } label: {
            Label("Add", systemImage: "square.and.arrow.down")
        }
        .buttonStyle(.bordered)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-paint-brush-add")

        Button {
            Task { await store.invoke("paint.saveBrush") }
        } label: {
            Label("Save", systemImage: "square.and.arrow.up")
        }
        .buttonStyle(.bordered)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-paint-brush-save")

        if ownBrush {
            Button(role: .destructive) {
                Task { await store.invoke("paint.removeBrush") }
            } label: {
                Label("Remove", systemImage: "trash")
            }
            .buttonStyle(.bordered)
            .frame(minHeight: 44)
            .accessibilityIdentifier("wc-paint-brush-remove")
        }
    }

    @ViewBuilder
    private var shapeControls: some View {
        let nib = store.state?.doubleValue(for: "drawNib") ?? 9
        sliderRow(title: "Width", value: nib, range: 2...24, step: 1, readout: "\(Int(nib.rounded())) pt", id: "wc-shape-nib") { next in
            Task { await store.invoke("draw.nib", .number(next)) }
        }

        Divider()

        optionToggle("Snap to shapes", stateKey: "optSnap", optionKey: "snap")
        optionToggle("Repeat shape", stateKey: "optRepeat", optionKey: "repeat")
        optionToggle("Keep proportions", stateKey: "optProportions", optionKey: "proportions")
        optionToggle("Resize from center", stateKey: "optCenter", optionKey: "resizeFromCenter")
    }

    @ViewBuilder
    private var textControls: some View {
        WatercolorTypographyControlsSection(store: store, target: "default")
    }

    @ViewBuilder
    private var eraserControls: some View {
        let nib = store.state?.doubleValue(for: "drawNib") ?? 9
        let edge = store.state?.doubleValue(for: "eraseEdge") ?? 0
        let edgeWord = edge < 18 ? "Hard" : (edge > 78 ? "Soft" : (edge < 50 ? "Firm" : "Feather"))

        sliderRow(title: "Size", value: nib, range: 2...24, step: 1, readout: "\(Int(nib.rounded())) pt", id: "wc-erase-nib") { next in
            Task { await store.invoke("draw.nib", .number(next)) }
        }

        sliderRow(title: "Edge (paint)", value: edge, range: 0...100, step: 1, readout: edgeWord, id: "wc-erase-edge") { next in
            Task { await store.invoke("erase.edge", .number(next)) }
        }
    }

    private struct EffectParamPayload: Encodable, Sendable {
        let key: String
        let value: ControlValue
    }

    @ViewBuilder
    private var effectsControls: some View {
        let fallbackType = store.state?.stringValue(for: "effectType") ?? "copier"
        let fallbackActive = store.state?.boolValue(for: "effectActive") == true
        let fallbackStrength = store.state?.doubleValue(for: "effectStrength") ?? 0.6
        let detail = WatercolorStateDecoders.effectDetail(
            from: store.state?.stringValue(for: "effectDetailJson"),
            fallbackType: fallbackType,
            fallbackActive: fallbackActive,
            fallbackStrength: fallbackStrength
        )

        Picker("Effect", selection: Binding(
            get: { detail.type },
            set: { next in Task { await store.invoke("effect.type", .string(next)) } }
        )) {
            Text("Copy machine").tag("copier")
            Text("Refracted light").tag("refraction")
            Text("Liquid light").tag("liquid")
        }
        .watercolorAdaptiveSegmentedPicker(threshold: .xxLarge)
        .accessibilityHint("Chooses a canvas effect")
        .accessibilityIdentifier("wc-effect-type")

        if store.selectionInfo != nil {
            VStack(alignment: .leading, spacing: 6) {
                Text("Apply to").font(.subheadline.weight(.medium))
                Picker("Apply to", selection: Binding(
                    get: { detail.scope },
                    set: { next in Task { await store.invoke("effect.scope", .string(next)) } }
                )) {
                    Text("Canvas").tag("canvas")
                    Text("Selection").tag("selection")
                }
                .watercolorAdaptiveSegmentedPicker()
                .accessibilityIdentifier("wc-effect-scope")
            }
        }

        if !detail.presets.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(detail.presets) { preset in
                        Button(preset.label) {
                            Task { await store.invoke("effect.preset", .string(preset.id)) }
                        }
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("wc-effect-preset-\(preset.id)")
                    }
                }
            }
        }

        if !detail.palettes.isEmpty {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Palette").font(.subheadline.weight(.medium))
                    Spacer()
                    Picker("Palette", selection: Binding(
                        get: { detail.palette },
                        set: { next in
                            let payload = EffectParamPayload(key: "palette", value: .string(next))
                            Task { await store.invokeEncoded("effect.param", payload: payload) }
                        }
                    )) {
                        ForEach(detail.palettes) { pal in
                            Text(pal.label).tag(pal.id)
                        }
                    }
                    .pickerStyle(.menu)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("wc-effect-palette")
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Palette").font(.subheadline.weight(.medium))
                    Picker("Palette", selection: Binding(
                        get: { detail.palette },
                        set: { next in
                            let payload = EffectParamPayload(key: "palette", value: .string(next))
                            Task { await store.invokeEncoded("effect.param", payload: payload) }
                        }
                    )) {
                        ForEach(detail.palettes) { pal in
                            Text(pal.label).tag(pal.id)
                        }
                    }
                    .pickerStyle(.menu)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("wc-effect-palette")
                }
            }
        }

        if detail.active {
            Toggle("Original", isOn: Binding(
                get: { detail.original },
                set: { next in Task { await store.invoke("effect.original", .bool(next)) } }
            ))
            .accessibilityIdentifier("wc-effect-original")

            ForEach(detail.sliders) { slider in
                let sliderId = slider.key == "strength" ? "wc-effect-strength" : "wc-effect-param-\(slider.key)"
                let readout = slider.step >= 1
                    ? "\(Int(slider.value.rounded()))"
                    : "\(Int((slider.value * 100).rounded()))%"
                sliderRow(
                    title: slider.label,
                    value: slider.value,
                    range: slider.min...max(slider.max, slider.min + 0.0001),
                    step: slider.step,
                    readout: readout,
                    id: sliderId
                ) { next in
                    if slider.key == "strength" {
                        Task { await store.invoke("effect.strength", .number(next)) }
                    } else {
                        let payload = EffectParamPayload(key: slider.key, value: .number(next))
                        Task { await store.invokeEncoded("effect.param", payload: payload) }
                    }
                }
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    if detail.canReseed {
                        Button(detail.reseedLabel) {
                            Task { await store.invoke("effect.reseed") }
                        }
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("wc-effect-reseed")
                    }

                    Button("Remove", role: .destructive) {
                        Task { await store.invoke("effect.remove") }
                    }
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("wc-effect-remove")
                }
                VStack(alignment: .leading, spacing: 8) {
                    if detail.canReseed {
                        Button(detail.reseedLabel) {
                            Task { await store.invoke("effect.reseed") }
                        }
                        .buttonStyle(.bordered)
                        .frame(minHeight: 44)
                        .accessibilityIdentifier("wc-effect-reseed")
                    }

                    Button("Remove", role: .destructive) {
                        Task { await store.invoke("effect.remove") }
                    }
                    .buttonStyle(.bordered)
                    .frame(minHeight: 44)
                    .accessibilityIdentifier("wc-effect-remove")
                }
            }
        } else {
            Button("Apply") {
                Task { await store.invoke("effect.apply") }
            }
            .buttonStyle(.borderedProminent)
            .frame(minHeight: 44)
            .accessibilityIdentifier("wc-effect-apply")
        }
    }

    @ViewBuilder
    private var selectOptionControls: some View {
        optionToggle("Snap to shapes", stateKey: "optSnap", optionKey: "snap")
        optionToggle("Keep proportions", stateKey: "optProportions", optionKey: "proportions")
        optionToggle("Resize from center", stateKey: "optCenter", optionKey: "resizeFromCenter")

        Divider()

        HStack(spacing: 10) {
            Button("Select All") {
                Task { await store.invoke("selection.selectAll") }
                dismiss()
            }
            .buttonStyle(.bordered)
            .accessibilityHint("Selects every item on the painting")
            .accessibilityIdentifier("wc-select-all")

            Button("Unlock All") {
                Task { await store.invoke("selection.arrange", .string("unlockAll")) }
                dismiss()
            }
            .buttonStyle(.bordered)
            .accessibilityHint("Unlocks every locked item on the painting")
            .accessibilityIdentifier("wc-unlock-all")

            if store.state?.boolValue(for: "hasHiddenShapes") == true {
                Button("Show hidden") {
                    Task { await store.invoke("selection.arrange", .string("showAll")) }
                    dismiss()
                }
                .buttonStyle(.bordered)
                .frame(minHeight: 44)
                .accessibilityIdentifier("wc-show-hidden")
            }

            if store.state?.boolValue(for: "canPasteSelection") == true {
                Button("Paste") {
                    Task { await store.invoke("selection.clipboard", .string("paste")) }
                    dismiss()
                }
                .buttonStyle(.bordered)
                .frame(minHeight: 44)
                .accessibilityIdentifier("wc-paste-selection")
            }
        }
    }

    private func sliderRow(
        title: String,
        value: Double,
        range: ClosedRange<Double>,
        step: Double,
        readout: String,
        id: String,
        onChange: @escaping @MainActor @Sendable (Double) -> Void
    ) -> some View {
        WatercolorSliderRow(
            title: title,
            value: Binding(get: { value }, set: onChange),
            in: range,
            step: step,
            readout: readout,
            accessibilityIdentifier: id
        )
    }

    private struct DrawOptionPayload: Encodable, Sendable {
        let key: String
        let value: Bool
    }

    private struct TextSettingPayload: Encodable, Sendable {
        let key: String
        let value: ControlValue
    }

    private struct DipPayload: Encodable, Sendable {
        let load: Double
        let water: Double
    }

    private func optionToggle(_ label: String, stateKey: String, optionKey: String) -> some View {
        Toggle(label, isOn: Binding(
            get: { store.state?.boolValue(for: stateKey) ?? (stateKey == "optSnap") },
            set: { next in
                let payload = DrawOptionPayload(key: optionKey, value: next)
                Task { await store.invokeEncoded("draw.option", payload: payload) }
            }
        ))
        .accessibilityHint("Turns \(label.lowercased()) on or off")
    }

    private func fontPicker(font: String) -> some View {
        Picker("Font", selection: Binding(
            get: { font },
            set: { setText("textFont", value: .string($0)) }
        )) {
            Text("Sans").tag("sans")
            Text("Serif").tag("serif")
            Text("Mono").tag("mono")
        }
        .watercolorAdaptiveSegmentedPicker()
        .accessibilityHint("Chooses Sans, Serif, or Mono font")
        .accessibilityIdentifier("wc-text-font")
    }

    @ViewBuilder
    private func textStyleChips(bold: Bool, italic: Bool, underline: Bool) -> some View {
        styleChip("Bold", symbol: "bold", active: bold) { setText("textBold", value: .bool(!bold)) }
        styleChip("Italic", symbol: "italic", active: italic) { setText("textItalic", value: .bool(!italic)) }
        styleChip("Underline", symbol: "underline", active: underline) { setText("textUnderline", value: .bool(!underline)) }
    }

    private func alignPicker(align: String) -> some View {
        Picker("Align", selection: Binding(
            get: { align },
            set: { setText("labelAlign", value: .string($0)) }
        )) {
            Image(systemName: "text.alignleft").accessibilityLabel("Align left").tag("start")
            Image(systemName: "text.aligncenter").accessibilityLabel("Align center").tag("middle")
            Image(systemName: "text.alignright").accessibilityLabel("Align right").tag("end")
        }
        .watercolorAdaptiveSegmentedPicker()
        .accessibilityHint("Sets text alignment")
        .accessibilityIdentifier("wc-text-align")
    }

    private func casePicker(textCase: String) -> some View {
        Picker("Case", selection: Binding(
            get: { textCase },
            set: { setText("textCase", value: .string($0)) }
        )) {
            Text("Normal").tag("")
            Text("AA").accessibilityLabel("Uppercase").tag("upper")
            Text("aa").accessibilityLabel("Lowercase").tag("lower")
        }
        .watercolorAdaptiveSegmentedPicker()
        .accessibilityHint("Sets letter case")
        .accessibilityIdentifier("wc-text-case")
    }

    private func styleChip(_ label: String, symbol: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(label, systemImage: symbol)
                .font(.caption.weight(active ? .semibold : .regular))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: 44)
                .background(active ? Color.accentColor.opacity(0.18) : Color.primary.opacity(0.06), in: .capsule)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityHint("Toggles \(label.lowercased()) text")
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func setText(_ key: String, value: ControlValue) {
        let payload = TextSettingPayload(key: key, value: value)
        Task { await store.invokeEncoded("text.setting", payload: payload) }
    }

    private func setDip(load: Double, water: Double) {
        let payload = DipPayload(load: load, water: water)
        Task { await store.invokeEncoded("paint.dip", payload: payload) }
    }
}

struct WatercolorTypographyControlsSection: View {
    private struct TextSettingPayload: Encodable, Sendable {
        let key: String
        let value: ControlValue
        let target: String
    }

    private struct FontUploadPayload: Encodable, Sendable {
        let name: String
        let mime: String
        let base64: String
        let target: String
    }

    var store: ControlStore
    var target: String = "default"
    @State private var importingFont = false

    private var isSelection: Bool { target == "selection" }

    private static var fontContentTypes: [UTType] {
        var list: [UTType] = [.font, .data]
        for ext in ["ttf", "otf", "woff", "woff2"] {
            if let ut = UTType(filenameExtension: ext), !list.contains(ut) {
                list.insert(ut, at: 0)
            }
        }
        return list
    }

    private static func spacingReadout(_ v: Double) -> String {
        let pct = Int((v * 100).rounded())
        if pct == 0 { return "Normal" }
        return pct > 0 ? "+\(pct)%" : "\(pct)%"
    }

    var body: some View {
        let sel = isSelection ? store.selectionInfo : nil
        let rawSize = sel?.textSize ?? store.state?.doubleValue(for: "textSize") ?? 24
        let size = max(8, min(240, rawSize))
        let font = sel?.textFont ?? store.state?.stringValue(for: "textFont") ?? "sans"
        let bold = sel?.textBold ?? (store.state?.boolValue(for: "textBold") == true)
        let italic = sel?.textItalic ?? (store.state?.boolValue(for: "textItalic") == true)
        let underline = sel?.textUnderline ?? (store.state?.boolValue(for: "textUnderline") == true)
        let align = sel?.textAlign ?? store.state?.stringValue(for: "textAlign") ?? "start"
        let textCase = sel?.textCase ?? store.state?.stringValue(for: "textCase") ?? ""
        let kern = sel?.textKern ?? (store.state?.boolValue(for: "textKern") ?? true)
        let leading = sel?.textLeading ?? store.state?.doubleValue(for: "textLeading") ?? 1.25
        let tracking = sel?.textTracking ?? store.state?.doubleValue(for: "textTracking") ?? 0
        let wordSpacing = sel?.textWordSpacing ?? store.state?.doubleValue(for: "textWordSpacing") ?? 0
        let figures = sel?.textFigures ?? store.state?.stringValue(for: "textFigures") ?? ""
        let figureChoices = sel?.textFigureChoices
            ?? WatercolorStateDecoders.choiceOptions(from: store.state?.stringValue(for: "textFigureChoicesJson"))
        let textEffect = sel?.textEffect ?? store.state?.stringValue(for: "textEffect") ?? ""
        let flowerHex = sel?.textEffectFlower ?? store.state?.stringValue(for: "textEffectFlower") ?? "#b3202a"
        let stemHex = sel?.textEffectStem ?? store.state?.stringValue(for: "textEffectStem") ?? "#2f5b3d"
        let fonts = WatercolorStateDecoders.textFonts(from: store.state?.stringValue(for: "textFontsJson"))
        let builtins = fonts.filter { $0.group == "builtin" }
        let myFonts = fonts.filter { $0.group == "myFonts" }
        let letterSets = fonts.filter { $0.group == "letterSets" }

        VStack(alignment: .leading, spacing: 16) {
            WatercolorSliderRow(
                title: "Size",
                value: Binding(
                    get: { size },
                    set: { setSetting("textSize", value: .number($0)) }
                ),
                in: 8...240,
                step: 1,
                readout: "\(Int(size.rounded())) pt",
                accessibilityIdentifier: "wc-text-size"
            )

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    Text("Font").font(.subheadline.weight(.medium))
                    Spacer()
                    fontMenuPicker(font: font, builtins: builtins, myFonts: myFonts, letterSets: letterSets)
                    addFontButton
                }
                VStack(alignment: .leading, spacing: 8) {
                    Text("Font").font(.subheadline.weight(.medium))
                    HStack(spacing: 8) {
                        fontMenuPicker(font: font, builtins: builtins, myFonts: myFonts, letterSets: letterSets)
                        addFontButton
                    }
                }
            }

            if !figureChoices.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Text("Figures").font(.subheadline.weight(.medium))
                        Spacer()
                        figuresPicker(figures: figures, choices: figureChoices)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Figures").font(.subheadline.weight(.medium))
                        figuresPicker(figures: figures, choices: figureChoices)
                    }
                }
            }

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 10) { styleChips(bold: bold, italic: italic, underline: underline) }
                VStack(alignment: .leading, spacing: 8) { styleChips(bold: bold, italic: italic, underline: underline) }
            }

            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Align").font(.subheadline.weight(.medium))
                    Spacer()
                    alignPicker(align: align).frame(maxWidth: 180)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Align").font(.subheadline.weight(.medium))
                    alignPicker(align: align)
                }
            }

            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Case").font(.subheadline.weight(.medium))
                    Spacer()
                    casePicker(textCase: textCase)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Case").font(.subheadline.weight(.medium))
                    casePicker(textCase: textCase)
                }
            }

            Toggle("Kerning", isOn: Binding(
                get: { kern },
                set: { setSetting("textKern", value: .bool($0)) }
            ))
            .accessibilityIdentifier("wc-text-kern")

            if isSelection, sel?.isText == true {
                let wrapping = sel?.textWrapping == true
                Toggle("Wrapping", isOn: Binding(
                    get: { wrapping },
                    set: { setSetting("textWrap", value: .bool($0)) }
                ))
                .accessibilityIdentifier("wc-selection-text-wrap")
            }

            WatercolorSliderRow(
                title: "Leading",
                value: Binding(
                    get: { leading },
                    set: { setSetting("lineHeight", value: .number($0)) }
                ),
                in: 1.0...2.5,
                step: 0.05,
                readout: "\(Int((leading * 100).rounded()))%",
                accessibilityIdentifier: "wc-text-leading"
            )

            WatercolorSliderRow(
                title: "Tracking",
                value: Binding(
                    get: { tracking },
                    set: { setSetting("letterSpacing", value: .number($0)) }
                ),
                in: -0.2...0.6,
                step: 0.01,
                readout: Self.spacingReadout(tracking),
                accessibilityIdentifier: "wc-text-tracking"
            )

            WatercolorSliderRow(
                title: "Word spacing",
                value: Binding(
                    get: { wordSpacing },
                    set: { setSetting("wordSpacing", value: .number($0)) }
                ),
                in: -0.2...1.0,
                step: 0.01,
                readout: Self.spacingReadout(wordSpacing),
                accessibilityIdentifier: "wc-text-word-spacing"
            )

            VStack(alignment: .leading, spacing: 8) {
                Text("Effects").font(.subheadline.weight(.medium))
                Picker("Effects", selection: Binding(
                    get: { textEffect },
                    set: { setSetting("textEffect", value: .string($0)) }
                )) {
                    Text("None").tag("")
                    Text("Pressed").tag("pressed")
                    Text("Garden").tag("garden")
                }
                .watercolorAdaptiveSegmentedPicker(threshold: .xxLarge)
                .accessibilityIdentifier("wc-text-effect")

                if textEffect == "garden" {
                    HStack(spacing: 16) {
                        HStack(spacing: 8) {
                            Text("Flower").font(.subheadline)
                            ColorPicker(
                                "Flower color",
                                selection: Binding(
                                    get: { NativeSwatchColor.color(fromHex: flowerHex) },
                                    set: { next in
                                        if let hex = WatercolorStateDecoders.hexString(from: next) {
                                            setSetting("effectFlower", value: .string(hex))
                                        }
                                    }
                                ),
                                supportsOpacity: false
                            )
                            .labelsHidden()
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Flower color")
                            .accessibilityIdentifier("wc-text-garden-flower")
                        }

                        HStack(spacing: 8) {
                            Text("Stem").font(.subheadline)
                            ColorPicker(
                                "Stem color",
                                selection: Binding(
                                    get: { NativeSwatchColor.color(fromHex: stemHex) },
                                    set: { next in
                                        if let hex = WatercolorStateDecoders.hexString(from: next) {
                                            setSetting("effectStem", value: .string(hex))
                                        }
                                    }
                                ),
                                supportsOpacity: false
                            )
                            .labelsHidden()
                            .frame(minWidth: 44, minHeight: 44)
                            .accessibilityLabel("Stem color")
                            .accessibilityIdentifier("wc-text-garden-stem")
                        }
                    }
                }
            }
        }
        .fileImporter(
            isPresented: $importingFont,
            allowedContentTypes: Self.fontContentTypes,
            allowsMultipleSelection: false
        ) { result in
            handleFontImport(result)
        }
    }

    private func fontMenuPicker(
        font: String,
        builtins: [WatercolorTextFontChoice],
        myFonts: [WatercolorTextFontChoice],
        letterSets: [WatercolorTextFontChoice]
    ) -> some View {
        Picker("Font", selection: Binding(
            get: { font },
            set: { setSetting("textFont", value: .string($0)) }
        )) {
            Section {
                ForEach(builtins) { item in
                    Text(item.label).tag(item.id)
                }
            }
            if !myFonts.isEmpty {
                Section("My Fonts") {
                    ForEach(myFonts) { item in
                        Text(item.label).tag(item.id)
                    }
                }
            }
            if !letterSets.isEmpty {
                Section("Letter sets") {
                    ForEach(letterSets) { item in
                        Text(item.label).tag(item.id)
                    }
                }
            }
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-text-font")
    }

    private var addFontButton: some View {
        Button {
            importingFont = true
        } label: {
            Label("Add", systemImage: "square.and.arrow.down")
                .font(.caption.weight(.medium))
        }
        .buttonStyle(.bordered)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-text-font-add")
    }

    private func figuresPicker(figures: String, choices: [WatercolorChoiceOption]) -> some View {
        Picker("Figures", selection: Binding(
            get: { figures },
            set: { setSetting("textFigures", value: .string($0)) }
        )) {
            ForEach(choices) { choice in
                Text(choice.label).tag(choice.id)
            }
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-text-figures")
    }

    @ViewBuilder
    private func styleChips(bold: Bool, italic: Bool, underline: Bool) -> some View {
        chip("Bold", symbol: "bold", active: bold) { setSetting("textBold", value: .bool(!bold)) }
        chip("Italic", symbol: "italic", active: italic) { setSetting("textItalic", value: .bool(!italic)) }
        chip("Underline", symbol: "underline", active: underline) { setSetting("textUnderline", value: .bool(!underline)) }
    }

    private func chip(_ label: String, symbol: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(label, systemImage: symbol)
                .font(.caption.weight(active ? .semibold : .regular))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .frame(minHeight: 44)
                .background(active ? Color.accentColor.opacity(0.18) : Color.primary.opacity(0.06), in: .capsule)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func alignPicker(align: String) -> some View {
        Picker("Align", selection: Binding(
            get: { align },
            set: { setSetting("labelAlign", value: .string($0)) }
        )) {
            Image(systemName: "text.alignleft").accessibilityLabel("Align left").tag("start")
            Image(systemName: "text.aligncenter").accessibilityLabel("Align center").tag("middle")
            Image(systemName: "text.alignright").accessibilityLabel("Align right").tag("end")
        }
        .watercolorAdaptiveSegmentedPicker()
        .accessibilityIdentifier("wc-text-align")
    }

    private func casePicker(textCase: String) -> some View {
        Picker("Case", selection: Binding(
            get: { textCase },
            set: { setSetting("textCase", value: .string($0)) }
        )) {
            Text("As typed").tag("")
            Text("Capitals").tag("upper")
            Text("Small capitals").tag("small")
            Text("Lowercase").tag("lower")
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-text-case")
    }

    private func setSetting(_ key: String, value: ControlValue) {
        let payload = TextSettingPayload(key: key, value: value, target: target)
        Task { await store.invokeEncoded("text.setting", payload: payload) }
    }

    private func handleFontImport(_ result: Result<[URL], Error>) {
        let url: URL
        switch result {
        case .failure(let error):
            if (error as NSError).code == NSUserCancelledError { return }
            store.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
            return
        case .success(let urls):
            guard let first = urls.first else { return }
            url = first
        }
        let storeRef = store
        let destTarget = target
        Task { @MainActor in
            let bgGuard = BackgroundTaskGuard(name: "app.watercolor.font-import")
            let worker = Task.detached(priority: .userInitiated) {
                try WatercolorImageAdmission.prepareStudioImport(from: url, mode: .customFont)
            }
            bgGuard.beginIfNeeded { worker.cancel() }
            defer { bgGuard.endIfNeeded() }
            do {
                let prepared = try await worker.value
                let payload = FontUploadPayload(
                    name: prepared.name,
                    mime: prepared.mime,
                    base64: prepared.data.base64EncodedString(),
                    target: destTarget
                )
                let res = await storeRef.invokeEncoded("text.uploadFont", payload: payload)
                if !res.ok {
                    storeRef.postLocalNotice("Watercolor could not load that font.")
                }
            } catch {
                storeRef.postLocalNotice(WatercolorDocuments.plainOpenErrorMessage(for: error))
            }
        }
    }
}
