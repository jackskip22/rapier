// SPDX-License-Identifier: AGPL-3.0-only
// Compact native Layers list (add, hide, reorder, delete, opacity) and native draw-mode trays/sheets
// for Pen, Brushes, Shape, Text, Eraser, Select options, and Effects.
import SwiftUI
import UIKit

// MARK: - Top Bar Layers Button

@available(iOS 26.0, *)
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

// MARK: - Compact Native Layers Sheet (Add, Hide, Reorder, Delete, Opacity)

@available(iOS 26.0, *)
struct WatercolorLayersSheet: View {
    var store: ControlStore
    var isPopover: Bool = false
    @Environment(\.dismiss) private var dismiss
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
        guard !layers.isEmpty else { return 220 }
        let expandedExtra: CGFloat = expandedLayerId != nil ? 96 : 0
        let rowsHeight = CGFloat(layers.count) * 58 + expandedExtra + 68
        return min(480, max(230, rowsHeight))
    }

    var body: some View {
        NavigationStack {
            Group {
                if layers.isEmpty {
                    VStack(spacing: 12) {
                        Image(systemName: "square.3.layers.3d")
                            .font(.largeTitle)
                            .foregroundStyle(.secondary)
                        Text("No layers yet")
                            .font(.headline)
                        Text("Paint or draw on the canvas, or add a fresh layer.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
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
        let isExpanded = expandedLayerId == layer.id && !layer.live
        let committedIdx = store.committedLayerIndex(for: layer.id)

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 12) {
                Button {
                    if !layer.live {
                        expandedLayerId = isExpanded ? nil : layer.id
                        Task { await store.invoke("layers.select", .string(layer.id)) }
                    }
                } label: {
                    HStack(spacing: 10) {
                        Image(systemName: symbolForKind(layer.kind))
                            .font(.subheadline.weight(.medium))
                            .foregroundStyle(layer.hidden ? .secondary : .primary)
                            .frame(width: 24)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(layer.name)
                                .font(.subheadline.weight(layer.selected ? .semibold : .regular))
                                .foregroundStyle(layer.hidden ? .secondary : .primary)
                                .lineLimit(1)
                            Text(layer.live ? "Active" : "\(Int((layer.opacity * 100).rounded()))%\(layer.hidden ? " · Hidden" : "")")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Spacer(minLength: 0)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(layer.live ? "\(layer.name), active wash" : layer.name)
                .accessibilityValue(layer.live ? "Active" : "\(Int((layer.opacity * 100).rounded())) percent\(layer.hidden ? ", hidden" : "")")
                .accessibilityHint(layer.live ? "Active wet layer" : (isExpanded ? "Collapses layer controls" : "Selects layer and shows opacity and order controls"))
                .accessibilityIdentifier("wc-layer-row-\(layer.id)")

                if !layer.live {
                    Button {
                        Task { await store.invoke("layers.toggleHidden", .string(layer.id)) }
                    } label: {
                        Image(systemName: layer.hidden ? "eye.slash" : "eye")
                            .font(.subheadline)
                            .foregroundStyle(layer.hidden ? .secondary : .primary)
                            .frame(width: 34, height: 34)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(layer.hidden ? "Show \(layer.name)" : "Hide \(layer.name)")
                    .accessibilityHint(layer.hidden ? "Makes this layer visible on the painting" : "Hides this layer on the painting")
                    .accessibilityIdentifier("wc-layer-hide-\(layer.id)")
                }
            }

            if isExpanded {
                VStack(alignment: .leading, spacing: 8) {
                    HStack(spacing: 8) {
                        Text("Opacity")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(.secondary)
                        Slider(
                            value: Binding(
                                get: { layer.opacity },
                                set: { next in setLayerOpacity(layer.id, opacity: next) }
                            ),
                            in: 0.05...1.0,
                            step: 0.01
                        )
                        .accessibilityLabel("Opacity for \(layer.name)")
                        .accessibilityValue("\(Int((layer.opacity * 100).rounded())) percent")
                        .accessibilityHint("Adjusts opacity for \(layer.name)")
                        .accessibilityIdentifier("wc-layer-opacity-\(layer.id)")
                        Text("\(Int((layer.opacity * 100).rounded()))%")
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .frame(width: 38, alignment: .trailing)
                    }

                    HStack(spacing: 8) {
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

                        Spacer(minLength: 0)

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
                }
                .padding(.top, 2)
            }
        }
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

    private func setLayerOpacity(_ id: String, opacity: Double) {
        let payload: [String: Any] = ["id": id, "opacity": opacity]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        Task { await store.invoke("layers.opacity", .string(json)) }
    }

    private func moveCommittedLayer(_ id: String, toIndex: Int) {
        let payload: [String: Any] = ["id": id, "toIndex": toIndex]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        Task { await store.invoke("layers.move", .string(json)) }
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

@available(iOS 26.0, *)
private struct WatercolorLayersPresentationModifier: ViewModifier {
    let isPopover: Bool

    func body(content: Content) -> some View {
        if isPopover {
            content.presentationCompactAdaptation(.popover)
        } else {
            content.presentationDetents([.medium, .large])
        }
    }
}

// MARK: - Native Draw-Mode Trays (Color, Shapes, MyPaint Brushes)

@available(iOS 26.0, *)
struct WatercolorDrawColorTray: View {
    var store: ControlStore
    @State private var customColor: Color = .primary
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let currentHex = (store.state?.stringValue(for: "drawInk") ?? "#1c1c1e").lowercased()
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 10) {
                ColorPicker("Custom color", selection: $customColor, supportsOpacity: false)
                    .labelsHidden()
                    .frame(width: 34, height: 34)
                    .onChange(of: customColor) { _, next in
                        if let hex = WatercolorStateDecoders.hexString(from: next) {
                            Task { await store.invoke("draw.ink", .string(hex)) }
                        }
                    }
                    .accessibilityLabel("Custom color")
                    .accessibilityHint("Chooses a custom drawing color")
                    .accessibilityIdentifier("wc-draw-color-picker")

                ForEach(WatercolorSelectionStyleSheet.vectorPalette, id: \.hex) { swatch in
                    let selected = currentHex == swatch.hex.lowercased()
                    Button {
                        Task { await store.invoke("draw.ink", .string(swatch.hex)) }
                    } label: {
                        WatercolorSwatch(hex: swatch.hex, selected: selected, unavailable: false)
                    }
                    .buttonStyle(.plain)
                    .frame(width: 38, height: 38)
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
        .onAppear {
            customColor = NativeSwatchColor.color(fromHex: currentHex)
        }
    }
}

@available(iOS 26.0, *)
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

@available(iOS 26.0, *)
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

// MARK: - Adaptive Tool Settings Sheet (Pen, Paint, Shape, Text, Eraser, Select, Effects)

@available(iOS 26.0, *)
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
        .presentationDetents([.medium, .large])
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
        .pickerStyle(.segmented)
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
            setText("textSize", value: next)
        }

        HStack {
            Text("Font").font(.subheadline.weight(.medium))
            Spacer()
            Picker("Font", selection: Binding(
                get: { font },
                set: { setText("textFont", value: $0) }
            )) {
                Text("Sans").tag("sans")
                Text("Serif").tag("serif")
                Text("Mono").tag("mono")
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 200)
            .accessibilityHint("Chooses Sans, Serif, or Mono font")
            .accessibilityIdentifier("wc-text-font")
        }

        HStack(spacing: 10) {
            styleChip("Bold", symbol: "bold", active: bold) { setText("textBold", value: !bold) }
            styleChip("Italic", symbol: "italic", active: italic) { setText("textItalic", value: !italic) }
            styleChip("Underline", symbol: "underline", active: underline) { setText("textUnderline", value: !underline) }
        }

        HStack {
            Text("Align").font(.subheadline.weight(.medium))
            Spacer()
            Picker("Align", selection: Binding(
                get: { align },
                set: { setText("labelAlign", value: $0) }
            )) {
                Image(systemName: "text.alignleft").accessibilityLabel("Align left").tag("start")
                Image(systemName: "text.aligncenter").accessibilityLabel("Align center").tag("middle")
                Image(systemName: "text.alignright").accessibilityLabel("Align right").tag("end")
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 180)
            .accessibilityHint("Sets text alignment")
            .accessibilityIdentifier("wc-text-align")
        }

        HStack {
            Text("Case").font(.subheadline.weight(.medium))
            Spacer()
            Picker("Case", selection: Binding(
                get: { textCase },
                set: { setText("textCase", value: $0) }
            )) {
                Text("Normal").tag("")
                Text("AA").accessibilityLabel("Uppercase").tag("upper")
                Text("aa").accessibilityLabel("Lowercase").tag("lower")
            }
            .pickerStyle(.segmented)
            .frame(maxWidth: 180)
            .accessibilityHint("Sets letter case")
            .accessibilityIdentifier("wc-text-case")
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
        .pickerStyle(.segmented)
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
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text(title).font(.subheadline.weight(.medium))
                Spacer()
                Text(readout)
                    .font(.subheadline.monospacedDigit())
                    .foregroundStyle(.secondary)
            }
            Slider(value: Binding(get: { value }, set: onChange), in: range, step: step)
                .accessibilityLabel(title)
                .accessibilityValue(readout)
                .accessibilityHint("Adjusts \(title.lowercased())")
                .accessibilityIdentifier(id)
        }
    }

    private func optionToggle(_ label: String, stateKey: String, optionKey: String) -> some View {
        Toggle(label, isOn: Binding(
            get: { store.state?.boolValue(for: stateKey) ?? (stateKey == "optSnap") },
            set: { next in
                let payload: [String: Any] = ["key": optionKey, "value": next]
                guard let data = try? JSONSerialization.data(withJSONObject: payload),
                      let json = String(data: data, encoding: .utf8) else { return }
                Task { await store.invoke("draw.option", .string(json)) }
            }
        ))
        .accessibilityHint("Turns \(label.lowercased()) on or off")
    }

    private func styleChip(_ label: String, symbol: String, active: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(label, systemImage: symbol)
                .font(.caption.weight(active ? .semibold : .regular))
                .padding(.horizontal, 12)
                .padding(.vertical, 8)
                .background(active ? Color.accentColor.opacity(0.18) : Color.primary.opacity(0.06), in: .capsule)
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
        .accessibilityHint("Toggles \(label.lowercased()) text")
        .accessibilityAddTraits(active ? .isSelected : [])
    }

    private func setText(_ key: String, value: Any) {
        let payload: [String: Any] = ["key": key, "value": value]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        Task { await store.invoke("text.setting", .string(json)) }
    }

    private func setDip(load: Double, water: Double) {
        let payload: [String: Any] = ["load": load, "water": water]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        Task { await store.invoke("paint.dip", .string(json)) }
    }
}
