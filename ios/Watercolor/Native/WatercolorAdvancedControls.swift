// SPDX-License-Identifier: AGPL-3.0-only
// Native Liquid Glass sheets, active-mode banners, and collapsed Advanced controls for WatercolorStudio.
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// MARK: - Decoded State Payloads

struct WatercolorMixCandidate: Codable, Equatable, Identifiable, Sendable {
    let index: Int
    let label: String
    let detail: String
    let hex: String

    var id: Int { index }
}

struct WatercolorSavedPigmentEntry: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let hex: String
}

struct WatercolorSavedPalette: Codable, Equatable, Identifiable, Sendable {
    let id: String
    let name: String
    let entries: [WatercolorSavedPigmentEntry]
}

enum WatercolorStateDecoders {
    static func mixCandidates(from raw: String?) -> [WatercolorMixCandidate] {
        guard let raw, !raw.isEmpty, let data = raw.data(using: .utf8) else { return [] }
        return (try? JSONDecoder().decode([WatercolorMixCandidate].self, from: data)) ?? []
    }

    static func savedPalettes(from raw: String?) -> [WatercolorSavedPalette] {
        guard let raw, !raw.isEmpty, let data = raw.data(using: .utf8) else { return [] }
        return (try? JSONDecoder().decode([WatercolorSavedPalette].self, from: data)) ?? []
    }

    static func hexString(from color: Color) -> String? {
        let uiColor = UIColor(color)
        var r: CGFloat = 0
        var g: CGFloat = 0
        var b: CGFloat = 0
        var a: CGFloat = 0
        guard uiColor.getRed(&r, green: &g, blue: &b, alpha: &a) else { return nil }
        let ri = max(0, min(255, Int((r * 255).rounded())))
        let gi = max(0, min(255, Int((g * 255).rounded())))
        let bi = max(0, min(255, Int((b * 255).rounded())))
        return String(format: "#%02X%02X%02X", ri, gi, bi)
    }
}

// MARK: - Top-Leading Active Canvas Mode Pill (Clear of Document Menu & Studio Bar)

@available(iOS 26.0, *)
struct WatercolorActiveModeBanner: View {
    var store: ControlStore
    let onEditBrushText: () -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    private static let resizePresets: [(id: String, label: String)] = [
        ("free", "Free"),
        ("1:1", "1:1"),
        ("4:3", "4:3"),
        ("16:9", "16:9"),
        ("page", "Page"),
    ]

    private var bannerGlass: Glass {
        WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark, contrast: colorSchemeContrast)
    }

    var body: some View {
        let resizing = store.state?.boolValue(for: "resizing") == true
        let replay = store.state?.boolValue(for: "replayActive") == true
        let sampling = store.state?.boolValue(for: "sample") == true
        let tool = store.state?.stringValue(for: "tool") ?? "brush"
        let drawTool = store.state?.stringValue(for: "drawTool") ?? "water"

        if resizing {
            let activePreset = store.state?.stringValue(for: "resizePreset") ?? "free"
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Self.resizePresets, id: \.id) { preset in
                        Button(preset.label) {
                            Task { await store.invoke("canvas.resize", .string("preset:\(preset.id)")) }
                        }
                        .font(.caption.weight(activePreset == preset.id ? .semibold : .regular))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(activePreset == preset.id ? Color.primary.opacity(0.14) : .clear, in: .capsule)
                        .accessibilityLabel("\(preset.label) aspect ratio")
                        .accessibilityHint("Sets resize frame to \(preset.label)")
                        .accessibilityAddTraits(activePreset == preset.id ? .isSelected : [])
                        .accessibilityIdentifier("wc-resize-preset-\(preset.id)")
                    }
                    Button("Cancel") {
                        Task { await store.invoke("canvas.resize", .string("cancel")) }
                    }
                    .font(.caption.weight(.medium))
                    .padding(.horizontal, 8)
                    .accessibilityHint("Cancels canvas resize")
                    .accessibilityIdentifier("wc-resize-cancel")

                    Button("Done") {
                        Task { await store.invoke("canvas.resize", .string("done")) }
                    }
                    .font(.caption.weight(.semibold))
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.accentColor.opacity(0.2), in: .capsule)
                    .accessibilityHint("Applies the new canvas size")
                    .accessibilityIdentifier("wc-resize-done")
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-resize-bar")
        } else if replay {
            HStack(spacing: 8) {
                Button("Faster") {
                    Task { await store.invoke("replay.faster") }
                }
                .font(.caption.weight(.medium))
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .accessibilityHint("Speeds up stroke replay")
                .accessibilityIdentifier("wc-replay-faster")

                Button("Skip") {
                    Task { await store.invoke("replay.skip") }
                }
                .font(.caption.weight(.semibold))
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
                .accessibilityHint("Skips to the finished painting")
                .accessibilityIdentifier("wc-replay-skip")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.horizontal, 6)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-replay-bar")
        } else if sampling {
            HStack(spacing: 8) {
                Label("Pick color", systemImage: "eyedropper")
                    .font(.caption.weight(.medium))
                Button("Cancel") {
                    Task { await store.invoke("sample", .bool(false)) }
                }
                .font(.caption.weight(.semibold))
                .accessibilityHint("Exits color sampling")
                .accessibilityIdentifier("wc-sample-cancel")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-sample-banner")
        } else if store.state?.boolValue(for: "findingMix") == true {
            HStack(spacing: 8) {
                Label("Touch a color", systemImage: "eyedropper.halffull")
                    .font(.caption.weight(.medium))
                Button("Cancel") {
                    Task { await store.invoke("findMix.cancel") }
                }
                .font(.caption.weight(.semibold))
                .accessibilityHint("Exits color mix sampling")
                .accessibilityIdentifier("wc-find-mix-cancel-banner")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-find-mix-banner")
        } else if tool == "text" && drawTool == "water" {
            let words = store.state?.stringValue(for: "brushText") ?? ""
            let isAX = dynamicTypeSize.isAccessibilitySize
            let content = HStack(spacing: 8) {
                Button(action: onEditBrushText) {
                    Label(words.isEmpty ? "Brush text" : words, systemImage: "textformat")
                        .font(.caption.weight(.medium))
                        .lineLimit(isAX ? 3 : 1)
                }
                .accessibilityHint("Edits the words painted by the brush")
                .accessibilityIdentifier("wc-brush-text-edit")

                Button("Done") {
                    Task { await store.invoke("tool", .string("brush")) }
                }
                .font(.caption.weight(.semibold))
                .accessibilityHint("Returns to normal brush painting")
                .accessibilityIdentifier("wc-brush-text-done")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            if isAX {
                content
                    .glassEffect(bannerGlass, in: .rect(cornerRadius: 22))
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("wc-brush-text-banner")
            } else {
                content
                    .glassEffect(bannerGlass, in: .capsule)
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("wc-brush-text-banner")
            }
        }
    }
}

// MARK: - Collapsed Advanced Section inside WatercolorExactValues

@available(iOS 26.0, *)
struct WatercolorAdvancedSection: View {
    var store: ControlStore
    let washRanges: [ControlDescriptor]
    let formatRangeValue: (ControlDescriptor) -> String
    let onStartFindMix: () -> Void
    let onOpenPalettes: () -> Void
    let onStartResize: () -> Void
    let onImportBrush: () -> Void
    let onImportPicture: () -> Void
    var onExpandedChange: (Bool) -> Void = { _ in }

    @State private var isExpanded = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    nonisolated static func disclosureAnimation(reduceMotion: Bool) -> Animation {
        reduceMotion ? .easeOut(duration: 0.15) : .snappy(duration: 0.25)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Button {
                withAnimation(Self.disclosureAnimation(reduceMotion: reduceMotion)) {
                    isExpanded.toggle()
                }
            } label: {
                HStack {
                    Text("Advanced")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Color(uiColor: .label))
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(Color(uiColor: .label))
                        .rotationEffect(.degrees(isExpanded ? 90 : 0))
                }
                .frame(minHeight: 32)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Advanced")
            .accessibilityValue(isExpanded ? "Expanded" : "Collapsed")
            .accessibilityHint(isExpanded ? "Hides advanced water and canvas settings" : "Shows advanced water and canvas settings")
            .accessibilityIdentifier("wc-advanced-disclosure")

            if isExpanded {
                VStack(alignment: .leading, spacing: 18) {
                ForEach(washRanges) { control in
                    let low = control.min ?? 0
                    let high = max(control.max ?? 1, low + 0.0001)
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text(control.label).font(.subheadline.weight(.medium))
                            Spacer()
                            Text(formatRangeValue(control))
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Slider(value: Binding(
                            get: { store.rangeValue(for: control) },
                            set: { value in Task { await store.invoke(control.id, .number(value)) } }
                        ), in: low...high, step: control.step ?? 0.01)
                        .accessibilityLabel(control.label)
                        .accessibilityValue(formatRangeValue(control))
                        .accessibilityHint("Adjusts \(control.label.lowercased())")
                        .accessibilityIdentifier("wc-exact-\(control.id)")
                    }
                }

                Divider()

                // Wash & Values
                HStack {
                    Button {
                        Task { await store.invoke("dryWash") }
                    } label: {
                        Label("Dry", systemImage: "sun.max")
                    }
                    .buttonStyle(.bordered)
                    .accessibilityHint("Dries wet watercolor across the painting")
                    .accessibilityIdentifier("wc-adv-dry-wash")

                    Spacer()

                    Toggle("Values", isOn: Binding(
                        get: { store.state?.boolValue(for: "values") == true },
                        set: { next in Task { await store.invoke("values", .bool(next)) } }
                    ))
                    .fixedSize()
                    .accessibilityHint("Shows or hides tonal value preview")
                    .accessibilityIdentifier("wc-adv-values")
                }

                Divider()

                // Color mixing & Saved palettes
                VStack(alignment: .leading, spacing: 10) {
                    Toggle("Mix", isOn: Binding(
                        get: { store.state?.boolValue(for: "mix") == true },
                        set: { next in Task { await store.invoke("mix", .bool(next)) } }
                    ))
                    .accessibilityHint("Enables pigment mixing on the brush")
                    .accessibilityIdentifier("wc-adv-mix")

                    HStack(spacing: 10) {
                        Button(action: onStartFindMix) {
                            Label("Find mix", systemImage: "eyedropper.halffull")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Finds paint recipes matching a target color")
                        .accessibilityIdentifier("wc-adv-find-mix")

                        Button(action: onOpenPalettes) {
                            Label("Palettes", systemImage: "swatchpalette")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Opens saved pigment palettes")
                        .accessibilityIdentifier("wc-adv-palettes")
                    }
                }

                Divider()

                // Custom brushes (Add, Save, Remove)
                VStack(alignment: .leading, spacing: 8) {
                    Text("Brush tip")
                        .font(.subheadline.weight(.medium))
                    HStack(spacing: 10) {
                        Button(action: onImportBrush) {
                            Label("Add", systemImage: "square.and.arrow.down")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Imports a custom brush tip from Files")
                        .accessibilityIdentifier("wc-adv-brush-add")

                        Button {
                            Task { await store.invoke("brush.save") }
                        } label: {
                            Label("Save", systemImage: "square.and.arrow.up")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Exports the current custom brush tip")
                        .accessibilityIdentifier("wc-adv-brush-save")

                        if store.state?.boolValue(for: "customBrush") == true {
                            Button(role: .destructive) {
                                Task { await store.invoke("brush.remove") }
                            } label: {
                                Label("Remove", systemImage: "trash")
                            }
                            .buttonStyle(.bordered)
                            .accessibilityHint("Removes the current custom brush tip")
                            .accessibilityIdentifier("wc-adv-brush-remove")
                        }
                    }
                }

                Divider()

                // Canvas, Background, Adaptive, Resize, Image, Select & Zoom
                VStack(alignment: .leading, spacing: 12) {
                    HStack {
                        Text("Canvas")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        Picker("Canvas", selection: Binding(
                            get: { store.state?.boolValue(for: "canvasDark") == true ? "black" : "white" },
                            set: { next in Task { await store.invoke("canvas.paper", .string(next)) } }
                        )) {
                            Text("Light").tag("white")
                            Text("Dark").tag("black")
                        }
                        .pickerStyle(.segmented)
                        .frame(maxWidth: 160)
                        .accessibilityHint("Switches between light and dark paper")
                        .accessibilityIdentifier("wc-adv-canvas-paper")
                    }

                    let bgKind = store.state?.stringValue(for: "backgroundKind") ?? "paper"
                    let bgKinds: [(id: String, label: String)] = [
                        ("paper", "Paper"),
                        ("none", "None"),
                        ("solid", "Solid"),
                        ("linear", "Linear"),
                        ("radial", "Radial"),
                        ("grid", "Grid"),
                        ("topo", "Topo"),
                        ("aurora", "Aurora"),
                        ("texture", "Texture"),
                        ("flow", "Flow"),
                    ]
                    HStack {
                        Text("Background")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        Picker("Background", selection: Binding(
                            get: { bgKind },
                            set: { next in Task { await store.invoke("background.kind", .string(next)) } }
                        )) {
                            ForEach(bgKinds, id: \.id) { kind in
                                Text(kind.label).tag(kind.id)
                            }
                        }
                        .pickerStyle(.menu)
                        .accessibilityHint("Chooses the canvas background pattern")
                        .accessibilityIdentifier("wc-adv-background-kind")
                    }

                    if bgKind == "paper" {
                        let tex = store.state?.doubleValue(for: "backgroundStrength") ?? 1.0
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                Text("Texture").font(.subheadline.weight(.medium))
                                Spacer()
                                Text("\(Int((tex * 100).rounded()))")
                                    .font(.subheadline.monospacedDigit())
                                    .foregroundStyle(.secondary)
                            }
                            Slider(value: Binding(
                                get: { tex },
                                set: { next in Task { await store.invoke("background.strength", .number(next)) } }
                            ), in: 0...1, step: 0.01)
                            .accessibilityLabel("Texture")
                            .accessibilityValue("\(Int((tex * 100).rounded())) percent")
                            .accessibilityHint("Adjusts paper grain strength")
                            .accessibilityIdentifier("wc-adv-background-strength")
                        }
                    }

                    Toggle("Adaptive", isOn: Binding(
                        get: { store.state?.boolValue(for: "adaptive") ?? true },
                        set: { next in Task { await store.invoke("canvas.adaptive", .bool(next)) } }
                    ))
                    .accessibilityHint("Adjusts strokes automatically for paper contrast")
                    .accessibilityIdentifier("wc-adv-adaptive")

                    HStack(spacing: 10) {
                        Button(action: onStartResize) {
                            Label("Resize", systemImage: "crop")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Starts interactive canvas resize")
                        .accessibilityIdentifier("wc-adv-resize")

                        Button(action: onImportPicture) {
                            Label("Image", systemImage: "photo")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Imports a picture onto the canvas")
                        .accessibilityIdentifier("wc-adv-add-image")

                        let selecting = store.state?.stringValue(for: "drawTool") == "select"
                        Button {
                            Task { await store.invoke("canvas.selectTool", .string(selecting ? "water" : "select")) }
                        } label: {
                            Label("Select", systemImage: "cursorarrow")
                        }
                        .buttonStyle(.bordered)
                        .tint(selecting ? .accentColor : nil)
                        .accessibilityHint(selecting ? "Returns to watercolor painting" : "Switches to the selection tool")
                        .accessibilityIdentifier("wc-adv-select-tool")
                    }

                    let zoomPct = Int((store.state?.doubleValue(for: "zoomPercent") ?? 100).rounded())
                    HStack(spacing: 10) {
                        Text("Zoom")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        Button {
                            Task { await store.invoke("zoom", .string("out")) }
                        } label: {
                            Image(systemName: "minus.magnifyingglass")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Zoom out")
                        .accessibilityHint("Zooms out on the painting")
                        .accessibilityIdentifier("wc-adv-zoom-out")

                        Button("\(zoomPct)%") {
                            Task { await store.invoke("zoom", .string("fit")) }
                        }
                        .buttonStyle(.bordered)
                        .font(.subheadline.monospacedDigit())
                        .accessibilityLabel("Fit paper")
                        .accessibilityValue("\(zoomPct) percent")
                        .accessibilityHint("Resets zoom to fit the window")
                        .accessibilityIdentifier("wc-adv-zoom-fit")

                        Button {
                            Task { await store.invoke("zoom", .string("in")) }
                        } label: {
                            Image(systemName: "plus.magnifyingglass")
                        }
                        .buttonStyle(.bordered)
                        .accessibilityLabel("Zoom in")
                        .accessibilityHint("Zooms in on the painting")
                        .accessibilityIdentifier("wc-adv-zoom-in")
                    }
                }
                }
                .padding(.top, 12)
            }
        }
        .onChange(of: isExpanded) { _, open in onExpandedChange(open) }
        .onAppear {
            #if DEBUG
            isExpanded = ProcessInfo.processInfo.arguments.contains("-WatercolorExpandAdvanced")
            #else
            isExpanded = false
            #endif
        }
        .onDisappear {
            isExpanded = false
        }
    }
}

// MARK: - Native Brush Text Sheet (Words + Size + Place, No Auto-Raised Keyboard)

@available(iOS 26.0, *)
struct WatercolorBrushTextSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var words = ""
    @State private var size: Double = 48
    @State private var errorText = ""

    private var isValid: Bool {
        !words.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && size >= 4 && size <= 512
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Words")
                            .font(.subheadline.weight(.medium))
                        TextField("Words", text: $words)
                            .textFieldStyle(.roundedBorder)
                            .accessibilityLabel("Words")
                            .accessibilityHint("Enter words to paint with your brush")
                            .accessibilityIdentifier("wc-brush-text-words")
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Text("Size")
                                .font(.subheadline.weight(.medium))
                            Spacer()
                            Text("\(Int(size.rounded()))")
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Slider(value: $size, in: 4...512, step: 1)
                            .accessibilityLabel("Size")
                            .accessibilityValue("\(Int(size.rounded()))")
                            .accessibilityHint("Adjusts painted text size")
                            .accessibilityIdentifier("wc-brush-text-size")
                    }

                    Button("Place", action: place)
                        .buttonStyle(.borderedProminent)
                        .disabled(!isValid)
                        .accessibilityHint("Arms the brush to place these words on the painting")
                        .accessibilityIdentifier("wc-brush-text-place")

                    if !errorText.isEmpty {
                        Text(errorText)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    } else {
                        Text("Tap the painting to place these words with your brush.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Brush text")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes brush text")
                        .accessibilityIdentifier("wc-brush-text-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-brush-text-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
        .onAppear {
            let currentWords = store.state?.stringValue(for: "brushText") ?? ""
            let currentSize = store.state?.doubleValue(for: "brushTextSize") ?? 48
            words = currentWords
            size = min(512, max(4, currentSize))
        }
    }

    private func place() {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let payload: [String: Any] = [
            "text": trimmed,
            "size": Int(size.rounded()),
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: payload),
              let json = String(data: data, encoding: .utf8) else { return }
        Task {
            let res = await store.invoke("brushText", .string(json))
            if res.ok {
                dismiss()
            } else {
                errorText = res.reason ?? "Enter words and a size from 4 to 512."
            }
        }
    }
}

// MARK: - Native Find Mix Sheet

@available(iOS 26.0, *)
struct WatercolorFindMixSheet: View {
    var store: ControlStore
    let onSampleCanvas: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var targetColor = Color(red: 0.18, green: 0.44, blue: 0.31)
    @State private var selectedIndex = 0

    private var targetHex: String {
        let fromState = store.state?.stringValue(for: "findMixHex") ?? ""
        return fromState.isEmpty ? (WatercolorStateDecoders.hexString(from: targetColor) ?? "#2E6F4E") : fromState
    }

    private var candidates: [WatercolorMixCandidate] {
        WatercolorStateDecoders.mixCandidates(from: store.state?.stringValue(for: "findMixOptions"))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    HStack(spacing: 12) {
                        ColorPicker("Color", selection: $targetColor, supportsOpacity: false)
                            .labelsHidden()
                            .accessibilityLabel("Target color")
                            .accessibilityHint("Chooses a color to match with your paints")
                            .accessibilityIdentifier("wc-find-mix-color-picker")
                        Text("Mixes for \(targetHex)")
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                        Spacer()
                        Button {
                            dismiss()
                            onSampleCanvas()
                        } label: {
                            Label("Touch a color", systemImage: "eyedropper")
                                .font(.caption.weight(.medium))
                        }
                        .buttonStyle(.bordered)
                        .accessibilityHint("Samples a color directly from the painting")
                        .accessibilityIdentifier("wc-find-mix-dropper")
                    }

                    if candidates.isEmpty {
                        Text("Choose a color or touch the painting to see mixes from your paints.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(candidates) { item in
                            Button {
                                selectedIndex = item.index
                            } label: {
                                HStack(spacing: 12) {
                                    HStack(spacing: 0) {
                                        NativeSwatchColor.color(fromHex: targetHex)
                                        NativeSwatchColor.color(fromHex: item.hex)
                                    }
                                    .frame(width: 38, height: 24)
                                    .clipShape(Capsule())
                                    .overlay(Capsule().strokeBorder(.primary.opacity(0.2), lineWidth: 1))

                                    VStack(alignment: .leading, spacing: 2) {
                                        Text(item.label)
                                            .font(.subheadline.weight(.medium))
                                            .foregroundStyle(.primary)
                                        Text(item.detail)
                                            .font(.caption)
                                            .foregroundStyle(.secondary)
                                    }
                                    Spacer()
                                    if selectedIndex == item.index {
                                        Image(systemName: "checkmark.circle.fill")
                                            .foregroundStyle(Color.accentColor)
                                    }
                                }
                                .padding(12)
                                .background(
                                    selectedIndex == item.index ? Color.primary.opacity(0.08) : Color.primary.opacity(0.03),
                                    in: .rect(cornerRadius: 14)
                                )
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(item.label), \(item.detail)")
                            .accessibilityHint("Selects this paint mix")
                            .accessibilityAddTraits(selectedIndex == item.index ? .isSelected : [])
                            .accessibilityIdentifier("wc-find-mix-option-\(item.index)")
                        }

                        Button("Use mix") {
                            Task {
                                let res = await store.invoke("findMix.use", .number(Double(selectedIndex)))
                                if res.ok { dismiss() }
                            }
                        }
                        .buttonStyle(.borderedProminent)
                        .accessibilityHint("Loads the selected mix onto your brush")
                        .accessibilityIdentifier("wc-find-mix-use")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Find mix")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes find mix")
                        .accessibilityIdentifier("wc-find-mix-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-find-mix-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
        .onAppear {
            if let existing = store.state?.stringValue(for: "findMixHex"), !existing.isEmpty {
                targetColor = NativeSwatchColor.color(fromHex: existing)
            } else if let hex = WatercolorStateDecoders.hexString(from: targetColor) {
                Task { await store.invoke("findMix.hex", .string(hex)) }
            }
        }
        .onChange(of: targetColor) { _, next in
            if let hex = WatercolorStateDecoders.hexString(from: next) {
                selectedIndex = 0
                Task { await store.invoke("findMix.hex", .string(hex)) }
            }
        }
    }
}

// MARK: - Native Saved Palettes Sheet

@available(iOS 26.0, *)
struct WatercolorPalettesSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var newPaletteName = ""
    @State private var newPigmentName = ""

    private var palettes: [WatercolorSavedPalette] {
        WatercolorStateDecoders.savedPalettes(from: store.state?.stringValue(for: "palettesJson"))
    }

    private var activePalette: WatercolorSavedPalette? {
        let activeId = store.state?.stringValue(for: "activePaletteId") ?? ""
        return palettes.first { $0.id == activeId } ?? palettes.first
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    HStack(spacing: 8) {
                        TextField("Palette name", text: $newPaletteName)
                            .textFieldStyle(.roundedBorder)
                            .accessibilityLabel("Palette name")
                            .accessibilityHint("Enter a name for a new palette")
                            .accessibilityIdentifier("wc-palette-name-field")
                        Button("New palette") {
                            let name = newPaletteName.trimmingCharacters(in: .whitespacesAndNewlines)
                            newPaletteName = ""
                            Task { await store.invoke("palette.new", .string(name)) }
                        }
                        .buttonStyle(.borderedProminent)
                        .accessibilityHint("Creates a new saved palette")
                        .accessibilityIdentifier("wc-palette-new")
                    }

                    if let current = activePalette {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(palettes) { row in
                                    Button(row.name) {
                                        Task { await store.invoke("palette.select", .string(row.id)) }
                                    }
                                    .buttonStyle(.bordered)
                                    .tint(row.id == current.id ? .accentColor : nil)
                                    .accessibilityHint("Switches to \(row.name) palette")
                                    .accessibilityAddTraits(row.id == current.id ? .isSelected : [])
                                    .accessibilityIdentifier("wc-palette-tab-\(row.id)")
                                }
                            }
                        }

                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 56), spacing: 12)], spacing: 12) {
                            ForEach(current.entries) { entry in
                                Button {
                                    Task { await store.invoke("palette.use", .string("\(current.id):\(entry.id)")) }
                                } label: {
                                    VStack(spacing: 4) {
                                        Circle()
                                            .fill(NativeSwatchColor.color(fromHex: entry.hex))
                                            .frame(width: 34, height: 34)
                                            .overlay(Circle().strokeBorder(.white.opacity(0.75), lineWidth: 1))
                                        Text(entry.name)
                                            .font(.caption2)
                                            .lineLimit(1)
                                    }
                                }
                                .buttonStyle(.plain)
                                .contextMenu {
                                    Button("Delete", systemImage: "trash", role: .destructive) {
                                        Task { await store.invoke("palette.deleteEntry", .string("\(current.id):\(entry.id)")) }
                                    }
                                }
                                .accessibilityLabel(entry.name)
                                .accessibilityHint("Loads \(entry.name) onto your brush")
                                .accessibilityIdentifier("wc-palette-entry-\(entry.id)")
                            }
                        }

                        HStack(spacing: 8) {
                            TextField("Pigment name", text: $newPigmentName)
                                .textFieldStyle(.roundedBorder)
                                .accessibilityLabel("Pigment name")
                                .accessibilityHint("Enter a name for the current brush color")
                                .accessibilityIdentifier("wc-palette-keep-field")
                            Button("Keep pigment") {
                                let label = newPigmentName.trimmingCharacters(in: .whitespacesAndNewlines)
                                newPigmentName = ""
                                Task { await store.invoke("palette.keep", .string(label)) }
                            }
                            .buttonStyle(.bordered)
                            .accessibilityHint("Saves the current brush color to this palette")
                            .accessibilityIdentifier("wc-palette-keep")
                        }

                        Button("Delete palette", role: .destructive) {
                            Task { await store.invoke("palette.delete", .string(current.id)) }
                        }
                        .font(.footnote)
                        .accessibilityHint("Deletes the active saved palette")
                        .accessibilityIdentifier("wc-palette-delete")
                    } else {
                        Text("Keep your pigments and mixes together.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("wc-palette-empty")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Palettes")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes saved palettes")
                        .accessibilityIdentifier("wc-palettes-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-palettes-sheet")
        .presentationDetents([.medium, .large])
        .watercolorPresentationSurface()
        .task {
            _ = await store.invoke("palette.load")
        }
    }
}

// MARK: - Native Time-lapse Sheet (Square / Portrait, 5/15/30/45s, Play, Make Video)

@available(iOS 26.0, *)
struct WatercolorTimelapseSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var framing = "square"
    @State private var duration = 15
    @State private var exporting = false
    @State private var statusMessage = ""

    private static let durations = [5, 15, 30, 45]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 6) {
                        Text("Frame")
                            .font(.subheadline.weight(.medium))
                        Picker("Frame", selection: $framing) {
                            Text("Square (1:1)").tag("square")
                            Text("Portrait (9:16)").tag("portrait")
                        }
                        .pickerStyle(.segmented)
                        .accessibilityHint("Chooses square or portrait video framing")
                        .accessibilityIdentifier("wc-timelapse-frame")
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Length")
                            .font(.subheadline.weight(.medium))
                        Picker("Length", selection: $duration) {
                            ForEach(Self.durations, id: \.self) { seconds in
                                Text("\(seconds) seconds").tag(seconds)
                            }
                        }
                        .pickerStyle(.segmented)
                        .accessibilityHint("Chooses the exported video duration")
                        .accessibilityIdentifier("wc-timelapse-length")
                    }

                    HStack(spacing: 12) {
                        Button("Make video") {
                            makeVideo()
                        }
                        .buttonStyle(.borderedProminent)
                        .disabled(exporting)
                        .accessibilityHint("Renders and exports a time-lapse video")
                        .accessibilityIdentifier("wc-timelapse-make")

                        Button("Play") {
                            Task {
                                let res = await store.invoke("timelapse.play")
                                if res.ok { dismiss() }
                            }
                        }
                        .buttonStyle(.bordered)
                        .disabled(exporting)
                        .accessibilityHint("Replays your painting strokes on the canvas")
                        .accessibilityIdentifier("wc-timelapse-play")
                    }

                    if exporting {
                        HStack(spacing: 8) {
                            ProgressView()
                            Text("Making time-lapse")
                                .font(.footnote)
                                .foregroundStyle(.secondary)
                        }
                    } else if !statusMessage.isEmpty {
                        Text(statusMessage)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .accessibilityIdentifier("wc-timelapse-status")
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(20)
            }
            .navigationTitle("Time-lapse")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                        .accessibilityHint("Closes time-lapse")
                        .accessibilityIdentifier("wc-timelapse-close")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-timelapse-sheet")
        .presentationDetents([.medium])
        .watercolorPresentationSurface()
    }

    private func makeVideo() {
        exporting = true
        statusMessage = ""
        let spec = "\(framing):\(duration)"
        Task {
            let result = await store.invoke("timelapse", .string(spec))
            exporting = false
            if result.ok {
                dismiss()
            } else {
                statusMessage = result.reason ?? "Could not make the time-lapse."
            }
        }
    }
}
