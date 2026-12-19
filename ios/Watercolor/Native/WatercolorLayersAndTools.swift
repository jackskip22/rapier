// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit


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
    @State private var customColor: Color
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    init(store: ControlStore) {
        self.store = store
        let initialHex = store.state?.stringValue(for: "drawInk") ?? "#1c1c1e"
        _customColor = State(initialValue: NativeSwatchColor.color(fromHex: initialHex))
    }

    var body: some View {
        let currentHex = (store.state?.stringValue(for: "drawInk") ?? "#1c1c1e").lowercased()
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ColorPicker("Custom color", selection: $customColor, supportsOpacity: false)
                    .labelsHidden()
                    .frame(width: 44, height: 44)
                    .onChange(of: customColor) { _, next in
                        if let hex = WatercolorStateDecoders.hexString(from: next),
                           !WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: hex, activeInk: currentHex) {
                            Task { await store.invoke("draw.ink", .string(hex)) }
                        }
                    }
                    .accessibilityLabel("Custom color")
                    .accessibilityHint("Chooses a custom drawing color")
                    .accessibilityIdentifier("wc-draw-color-picker")

                ForEach(WatercolorSelectionStyleSheet.vectorPalette, id: \.hex) { swatch in
                    let selected = WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: swatch.hex, activeInk: currentHex)
                    Button {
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
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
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
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss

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

    @ViewBuilder
    private var penControls: some View {
        let mode = store.state?.stringValue(for: "penMode") ?? "brush"
        let nib = store.state?.doubleValue(for: "drawNib") ?? 9
        let smooth = store.state?.doubleValue(for: "drawSmooth") ?? 25

        Picker("Pen mode", selection: Binding(
            get: { mode },
            set: { next in Task { await store.invoke("pen.mode", .string(next)) } }
        )) {
            Text("Ink").tag("brush")
            Text("Line").tag("pen")
        }
        .watercolorAdaptiveSegmentedPicker()
        .accessibilityHint("Switches between pressure-sensitive ink and smooth line")
        .accessibilityIdentifier("wc-pen-mode-picker")

        sliderRow(title: "Width", value: nib, range: 2...24, step: 1, readout: "\(Int(nib.rounded())) pt", id: "wc-pen-nib") { next in
            Task { await store.invoke("draw.nib", .number(next)) }
        }

        if mode == "pen" {
            sliderRow(title: "Smooth", value: smooth, range: 0...100, step: 1, readout: "\(Int(smooth.rounded()))%", id: "wc-pen-smooth") { next in
                Task { await store.invoke("draw.smooth", .number(next)) }
            }
        }
    }

    @ViewBuilder
    private var rasterPaintControls: some View {
        let size = store.state?.doubleValue(for: "paintSize") ?? 50
        let load = store.state?.doubleValue(for: "paintDipLoad") ?? 1.0
        let water = store.state?.doubleValue(for: "paintDipWater") ?? 0.0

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
    }

    @ViewBuilder
    private var shapeControls: some View {
        let nib = store.state?.doubleValue(for: "drawNib") ?? 9
        sliderRow(title: "Width", value: nib, range: 2...24, step: 1, readout: "\(Int(nib.rounded())) pt", id: "wc-shape-nib") { next in
            Task { await store.invoke("draw.nib", .number(next)) }
        }

        Divider()

        optionToggle("Snap to shapes", stateKey: "optSnap", optionKey: "snap")
        optionToggle("Repeat shape", stateKey: "optRepeat", optionKey: "repeatShape")
        optionToggle("Keep proportions", stateKey: "optProportions", optionKey: "proportions")
        optionToggle("Resize from center", stateKey: "optCenter", optionKey: "resizeFromCenter")
    }

    @ViewBuilder
    private var textControls: some View {
        let size = store.state?.doubleValue(for: "textSize") ?? 24
        let font = store.state?.stringValue(for: "textFont") ?? "sans"
        let bold = store.state?.boolValue(for: "textBold") == true
        let italic = store.state?.boolValue(for: "textItalic") == true
        let underline = store.state?.boolValue(for: "textUnderline") == true
        let align = store.state?.stringValue(for: "textAlign") ?? "start"
        let textCase = store.state?.stringValue(for: "textCase") ?? ""

        sliderRow(title: "Size", value: size, range: 10...144, step: 1, readout: "\(Int(size.rounded())) pt", id: "wc-text-size") { next in
            setText("textSize", value: .number(next))
        }

        ViewThatFits(in: .horizontal) {
            HStack {
                Text("Font").font(.subheadline.weight(.medium))
                Spacer()
                fontPicker(font: font).frame(maxWidth: 200)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Font").font(.subheadline.weight(.medium))
                fontPicker(font: font)
            }
        }

        ViewThatFits(in: .horizontal) {
            HStack(spacing: 10) { textStyleChips(bold: bold, italic: italic, underline: underline) }
            VStack(alignment: .leading, spacing: 8) { textStyleChips(bold: bold, italic: italic, underline: underline) }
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
                casePicker(textCase: textCase).frame(maxWidth: 180)
            }
            VStack(alignment: .leading, spacing: 6) {
                Text("Case").font(.subheadline.weight(.medium))
                casePicker(textCase: textCase)
            }
        }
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

    @ViewBuilder
    private var effectsControls: some View {
        let type = store.state?.stringValue(for: "effectType") ?? "copier"
        let active = store.state?.boolValue(for: "effectActive") == true
        let strength = store.state?.doubleValue(for: "effectStrength") ?? 0.6

        Picker("Effect", selection: Binding(
            get: { type },
            set: { next in Task { await store.invoke("effect.type", .string(next)) } }
        )) {
            Text("Copy machine").tag("copier")
            Text("Refracted").tag("refraction")
            Text("Liquid").tag("liquid")
        }
        .watercolorAdaptiveSegmentedPicker(threshold: .xxLarge)
        .accessibilityHint("Chooses the canvas effect")
        .accessibilityIdentifier("wc-effect-type")

        sliderRow(title: "Strength", value: strength, range: 0...1, step: 0.01, readout: "\(Int((strength * 100).rounded()))%", id: "wc-effect-strength") { next in
            Task { await store.invoke("effect.strength", .number(next)) }
        }

        HStack(spacing: 10) {
            Button("Apply") {
                Task { await store.invoke("effect.type", .string(type)) }
            }
            .buttonStyle(.borderedProminent)
            .accessibilityHint("Applies the chosen effect to the painting")
            .accessibilityIdentifier("wc-effect-apply")

            if active {
                Button("Remove", role: .destructive) {
                    Task { await store.invoke("effect.clear") }
                }
                .buttonStyle(.bordered)
                .accessibilityHint("Removes the active effect from the painting")
                .accessibilityIdentifier("wc-effect-clear")
            }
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
