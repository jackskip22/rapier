// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers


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

    static func textFonts(from raw: String?) -> [WatercolorTextFontChoice] {
        if let raw, !raw.isEmpty, let data = raw.data(using: .utf8),
           let decoded = try? JSONDecoder().decode([WatercolorTextFontChoice].self, from: data),
           !decoded.isEmpty {
            return decoded
        }
        return [
            WatercolorTextFontChoice(id: "sans", label: "Sans", group: "builtin"),
            WatercolorTextFontChoice(id: "serif", label: "Serif", group: "builtin"),
            WatercolorTextFontChoice(id: "mono", label: "Mono", group: "builtin"),
        ]
    }

    static func selectionDetail(from raw: String?) -> WatercolorSelectionDetail? {
        guard let raw, !raw.isEmpty, let data = raw.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(WatercolorSelectionDetail.self, from: data)
    }

    static func effectDetail(from raw: String?, fallbackType: String, fallbackActive: Bool, fallbackStrength: Double) -> WatercolorEffectDetail {
        if let raw, !raw.isEmpty, let data = raw.data(using: .utf8),
           let decoded = try? JSONDecoder().decode(WatercolorEffectDetail.self, from: data) {
            return decoded
        }
        return WatercolorEffectDetail(
            type: fallbackType,
            active: fallbackActive,
            scope: "canvas",
            original: false,
            canReseed: fallbackType == "copier" || fallbackType == "liquid",
            reseedLabel: fallbackType == "liquid" ? "New swirl" : "New grain",
            presets: [],
            palettes: [],
            palette: "",
            sliders: [
                WatercolorBackgroundSliderItem(key: "strength", label: "Strength", min: 0, max: 1, step: 0.01, value: fallbackStrength),
            ]
        )
    }

    static func choiceOptions(from raw: String?) -> [WatercolorChoiceOption] {
        guard let raw, !raw.isEmpty, let data = raw.data(using: .utf8) else { return [] }
        return (try? JSONDecoder().decode([WatercolorChoiceOption].self, from: data)) ?? []
    }

    static func recentInks(from raw: String?) -> [String] {
        guard let raw, !raw.isEmpty, let data = raw.data(using: .utf8) else { return [] }
        return (try? JSONDecoder().decode([String].self, from: data)) ?? []
    }

    static func normalizedHex(_ raw: String) -> String? {
        var digits = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if digits.hasPrefix("#") { digits.removeFirst() }
        let validChars = digits.unicodeScalars.allSatisfy {
            ("0"..."9").contains($0) || ("a"..."f").contains($0) || ("A"..."F").contains($0)
        }
        guard validChars else { return nil }
        if digits.count == 3 {
            let expanded = digits.map { "\($0)\($0)" }.joined()
            return "#" + expanded.lowercased()
        }
        if digits.count == 6 {
            return "#" + digits.lowercased()
        }
        return nil
    }

    static func backgroundDetail(from raw: String?, fallbackKind: String, fallbackStrength: Double) -> WatercolorBackgroundDetail {
        if let raw, !raw.isEmpty, let data = raw.data(using: .utf8),
           let decoded = try? JSONDecoder().decode(WatercolorBackgroundDetail.self, from: data) {
            return decoded
        }
        return WatercolorBackgroundDetail(
            kind: fallbackKind,
            kinds: [
                WatercolorChoiceOption(id: "none", label: "None"),
                WatercolorChoiceOption(id: "paper", label: "Paper"),
            ],
            presets: [],
            solidColor: "",
            choiceKey: "",
            choiceLabel: "",
            choiceValue: "",
            choices: [],
            hasGlowModes: false,
            glowMode: "off",
            canShuffle: false,
            sliders: fallbackKind == "paper" ? [
                WatercolorBackgroundSliderItem(key: "strength", label: "Texture", min: 0, max: 1, step: 0.01, value: fallbackStrength),
            ] : [],
            stops: [],
            canAddStop: false,
            canRemoveStop: false,
            points: [],
            canAddPoint: false,
            canRemovePoint: false
        )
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


struct WatercolorAdaptiveSegmentedPickerModifier: ViewModifier {
    var threshold: DynamicTypeSize = .accessibility1
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    func body(content: Content) -> some View {
        if dynamicTypeSize >= threshold {
            content.pickerStyle(.menu)
        } else {
            content.pickerStyle(.segmented)
        }
    }
}

extension View {
    func watercolorAdaptiveSegmentedPicker(threshold: DynamicTypeSize = .accessibility1) -> some View {
        modifier(WatercolorAdaptiveSegmentedPickerModifier(threshold: threshold))
    }
}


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
                HStack(spacing: 4) {
                    ForEach(Self.resizePresets, id: \.id) { preset in
                        Button {
                            Task { await store.invoke("canvas.resize", .string("preset:\(preset.id)")) }
                        } label: {
                            Text(preset.label)
                                .font(.caption.weight(activePreset == preset.id ? .semibold : .regular))
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .background(activePreset == preset.id ? Color.primary.opacity(0.14) : .clear, in: .capsule)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("\(preset.label) aspect ratio")
                        .accessibilityHint("Sets resize frame to \(preset.label)")
                        .accessibilityAddTraits(activePreset == preset.id ? .isSelected : [])
                        .accessibilityIdentifier("wc-resize-preset-\(preset.id)")
                    }
                    Button {
                        Task { await store.invoke("canvas.resize", .string("cancel")) }
                    } label: {
                        Text("Cancel")
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 10)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityHint("Cancels canvas resize")
                    .accessibilityIdentifier("wc-resize-cancel")

                    Button {
                        Task { await store.invoke("canvas.resize", .string("done")) }
                    } label: {
                        Text("Done")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(Color.accentColor.opacity(0.2), in: .capsule)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityHint("Applies the new canvas size")
                    .accessibilityIdentifier("wc-resize-done")
                }
                .padding(.horizontal, 8)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-resize-bar")
        } else if replay {
            HStack(spacing: 6) {
                Button {
                    Task { await store.invoke("replay.faster") }
                } label: {
                    Text("Faster")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 12)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Speeds up stroke replay")
                .accessibilityIdentifier("wc-replay-faster")

                Button {
                    Task { await store.invoke("replay.skip") }
                } label: {
                    Text("Skip")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 12)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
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
                Button {
                    Task { await store.invoke("sample", .bool(false)) }
                } label: {
                    Text("Cancel")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Exits color sampling")
                .accessibilityIdentifier("wc-sample-cancel")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-sample-banner")
        } else if store.state?.boolValue(for: "findingMix") == true {
            HStack(spacing: 8) {
                Label("Touch a color", systemImage: "eyedropper.halffull")
                    .font(.caption.weight(.medium))
                Button {
                    Task { await store.invoke("findMix.cancel") }
                } label: {
                    Text("Cancel")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Exits color mix sampling")
                .accessibilityIdentifier("wc-find-mix-cancel-banner")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-find-mix-banner")
        } else if store.state?.boolValue(for: "colorDropperActive") == true {
            let sampledHex = store.state?.stringValue(for: "colorDropperHex") ?? ""
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if sampledHex.isEmpty {
                        Label("Touch a color", systemImage: "eyedropper")
                            .font(.caption.weight(.medium))
                            .padding(.leading, 8)
                    } else {
                        Button {
                            UIPasteboard.general.string = sampledHex.uppercased()
                        } label: {
                            HStack(spacing: 6) {
                                Circle()
                                    .fill(NativeSwatchColor.color(fromHex: sampledHex))
                                    .frame(width: 18, height: 18)
                                    .overlay(Circle().strokeBorder(.primary.opacity(0.2), lineWidth: 1))
                                Text(sampledHex.uppercased())
                                    .font(.caption.monospaced().weight(.semibold))
                                Image(systemName: "doc.on.doc")
                                    .font(.caption2)
                            }
                            .padding(.horizontal, 8)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .accessibilityLabel("Copy \(sampledHex.uppercased())")
                        .accessibilityIdentifier("wc-color-dropper-copy")
                    }

                    Button {
                        Task { await store.invoke("colorDropper.cancel") }
                    } label: {
                        Text("Cancel")
                            .font(.caption.weight(.medium))
                            .padding(.horizontal, 10)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityIdentifier("wc-color-dropper-cancel")

                    Button {
                        Task { await store.invoke("colorDropper.confirm") }
                    } label: {
                        Text("Use color")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(sampledHex.isEmpty ? Color.clear : Color.accentColor.opacity(0.2), in: .capsule)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .disabled(sampledHex.isEmpty)
                    .accessibilityIdentifier("wc-color-dropper-use")
                }
                .padding(.horizontal, 6)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-color-dropper-banner")
        } else if tool == "text" && drawTool == "water" {
            let words = store.state?.stringValue(for: "brushText") ?? ""
            let isAX = dynamicTypeSize.isAccessibilitySize
            let content = HStack(spacing: 8) {
                Button(action: onEditBrushText) {
                    Label(words.isEmpty ? "Brush text" : words, systemImage: "textformat")
                        .font(.caption.weight(.medium))
                        .lineLimit(isAX ? 3 : 1)
                        .padding(.horizontal, 6)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Edits the words painted by the brush")
                .accessibilityIdentifier("wc-brush-text-edit")

                Button {
                    Task { await store.invoke("tool", .string("brush")) }
                } label: {
                    Text("Done")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityHint("Returns to normal brush painting")
                .accessibilityIdentifier("wc-brush-text-done")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.horizontal, 8)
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
        } else if store.state?.boolValue(for: "pathEditActive") == true {
            HStack(spacing: 8) {
                Label("Edit points", systemImage: "point.topleft.down.to.point.bottomright.curvepath")
                    .font(.caption.weight(.medium))
                Button {
                    Task { await store.invoke("selection.pathEdit", .string("done")) }
                } label: {
                    Text("Done")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityIdentifier("wc-path-edit-done")
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .padding(.leading, 14)
            .padding(.trailing, 6)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-path-edit-banner")
        } else if store.state?.boolValue(for: "wand") == true {
            let wandMove = store.state?.boolValue(for: "wandMove") == true
            let zoomPct = Int((store.state?.doubleValue(for: "zoomPercent") ?? 100).rounded())
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 4) {
                    Button {
                        Task { await store.invoke("zoom", .string("out")) }
                    } label: {
                        Image(systemName: "minus")
                            .font(.caption.weight(.semibold))
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Zoom out")
                    .accessibilityHint("Zooms out on the painting")
                    .accessibilityIdentifier("wc-wand-zoom-out")

                    Button {
                        Task { await store.invoke("zoom", .string("fit")) }
                    } label: {
                        Text("\(zoomPct)%")
                            .font(.caption.monospacedDigit().weight(.medium))
                            .padding(.horizontal, 6)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Reset zoom")
                    .accessibilityValue("\(zoomPct) percent")
                    .accessibilityHint("Resets zoom to fit the window")
                    .accessibilityIdentifier("wc-wand-zoom-reset")

                    Button {
                        Task { await store.invoke("zoom", .string("in")) }
                    } label: {
                        Image(systemName: "plus")
                            .font(.caption.weight(.semibold))
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Zoom in")
                    .accessibilityHint("Zooms in on the painting")
                    .accessibilityIdentifier("wc-wand-zoom-in")

                    Button {
                        Task { await store.invoke("canvas.wandMove", .bool(!wandMove)) }
                    } label: {
                        Text("Move")
                            .font(.caption.weight(wandMove ? .semibold : .regular))
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(wandMove ? Color.accentColor.opacity(0.22) : .clear, in: .capsule)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityLabel("Move view")
                    .accessibilityHint("Toggles one-finger canvas panning")
                    .accessibilityAddTraits(wandMove ? .isSelected : [])
                    .accessibilityIdentifier("wc-wand-move")

                    Button {
                        Task { await store.invoke("canvas.wand", .bool(false)) }
                    } label: {
                        Text("Done")
                            .font(.caption.weight(.semibold))
                            .padding(.horizontal, 10)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .accessibilityHint("Turns off Wand touch offset")
                    .accessibilityIdentifier("wc-wand-done")
                }
                .padding(.horizontal, 6)
            }
            .buttonStyle(.plain)
            .foregroundStyle(.primary)
            .glassEffect(bannerGlass, in: .capsule)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-wand-banner")
        }
    }
}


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
                .frame(minHeight: 44)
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
                    WatercolorSliderRow(
                        title: control.label,
                        value: Binding(
                            get: { store.rangeValue(for: control) },
                            set: { value in Task { await store.invoke(control.id, .number(value)) } }
                        ),
                        in: low...high,
                        step: control.step ?? 0.01,
                        readout: formatRangeValue(control),
                        accessibilityIdentifier: "wc-exact-\(control.id)"
                    )
                }

                Divider()

                ViewThatFits(in: .horizontal) {
                    HStack {
                        dryWashButton
                        Spacer()
                        valuesToggle.fixedSize()
                    }
                    VStack(alignment: .leading, spacing: 10) {
                        dryWashButton
                        valuesToggle
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 10) {
                    Toggle("Mix", isOn: Binding(
                        get: { store.state?.boolValue(for: "mix") == true },
                        set: { next in Task { await store.invoke("mix", .bool(next)) } }
                    ))
                    .accessibilityHint("Enables pigment mixing on the brush")
                    .accessibilityIdentifier("wc-adv-mix")

                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) {
                            findMixButton
                            palettesButton
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            findMixButton
                            palettesButton
                        }
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 8) {
                    Text("Brush tip")
                        .font(.subheadline.weight(.medium))
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { brushTipButtons }
                        VStack(alignment: .leading, spacing: 8) { brushTipButtons }
                    }
                }

                Divider()

                VStack(alignment: .leading, spacing: 12) {
                    ViewThatFits(in: .horizontal) {
                        HStack {
                            Text("Canvas")
                                .font(.subheadline.weight(.medium))
                            Spacer()
                            canvasPaperPicker
                                .frame(maxWidth: 160)
                        }
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Canvas")
                                .font(.subheadline.weight(.medium))
                            canvasPaperPicker
                        }
                    }

                    WatercolorBackgroundControlsView(store: store)

                    let adaptiveOn = store.state?.boolValue(for: "adaptive") ?? true
                    Toggle("Adaptive", isOn: Binding(
                        get: { adaptiveOn },
                        set: { next in Task { await store.invoke("canvas.adaptive", .bool(next)) } }
                    ))
                    .accessibilityHint("Adjusts strokes automatically for paper contrast")
                    .accessibilityIdentifier("wc-adv-adaptive")

                    Toggle("Crop", isOn: Binding(
                        get: { adaptiveOn && (store.state?.boolValue(for: "crop") ?? true) },
                        set: { next in Task { await store.invoke("canvas.crop", .bool(next)) } }
                    ))
                    .disabled(!adaptiveOn)
                    .accessibilityHint("Trims exported pictures to the painted marks")
                    .accessibilityIdentifier("wc-adv-crop")

                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) { canvasActionButtons }
                        VStack(alignment: .leading, spacing: 8) { canvasActionButtons }
                    }

                    let zoomPct = Int((store.state?.doubleValue(for: "zoomPercent") ?? 100).rounded())
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 10) {
                            Text("Zoom")
                                .font(.subheadline.weight(.medium))
                            Spacer()
                            zoomButtons(zoomPct: zoomPct)
                        }
                        VStack(alignment: .leading, spacing: 8) {
                            Text("Zoom")
                                .font(.subheadline.weight(.medium))
                            HStack(spacing: 10) {
                                zoomButtons(zoomPct: zoomPct)
                            }
                        }
                    }

                    let wandOn = store.state?.boolValue(for: "wand") == true
                    Toggle("Wand", isOn: Binding(
                        get: { wandOn },
                        set: { next in Task { await store.invoke("canvas.wand", .bool(next)) } }
                    ))
                    .accessibilityHint("Offsets finger touches above your fingertip and shows one-finger Move")
                    .accessibilityIdentifier("wc-adv-wand")

                    if wandOn {
                        Toggle("Move", isOn: Binding(
                            get: { store.state?.boolValue(for: "wandMove") == true },
                            set: { next in Task { await store.invoke("canvas.wandMove", .bool(next)) } }
                        ))
                        .accessibilityHint("Pans the canvas with one finger instead of painting")
                        .accessibilityIdentifier("wc-adv-wand-move")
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

    private var dryWashButton: some View {
        Button {
            Task { await store.invoke("dryWash") }
        } label: {
            Label("Dry", systemImage: "sun.max")
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Dries wet watercolor across the painting")
        .accessibilityIdentifier("wc-adv-dry-wash")
    }

    private var valuesToggle: some View {
        Toggle("Values", isOn: Binding(
            get: { store.state?.boolValue(for: "values") == true },
            set: { next in Task { await store.invoke("values", .bool(next)) } }
        ))
        .accessibilityHint("Shows or hides tonal value preview")
        .accessibilityIdentifier("wc-adv-values")
    }

    private var findMixButton: some View {
        Button(action: onStartFindMix) {
            Label("Find mix", systemImage: "eyedropper.halffull")
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Finds paint recipes matching a target color")
        .accessibilityIdentifier("wc-adv-find-mix")
    }

    private var palettesButton: some View {
        Button(action: onOpenPalettes) {
            Label("Palettes", systemImage: "swatchpalette")
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Opens saved pigment palettes")
        .accessibilityIdentifier("wc-adv-palettes")
    }

    @ViewBuilder
    private var brushTipButtons: some View {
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

    private var canvasPaperPicker: some View {
        Picker("Canvas", selection: Binding(
            get: { store.state?.boolValue(for: "canvasDark") == true ? "black" : "white" },
            set: { next in Task { await store.invoke("canvas.paper", .string(next)) } }
        )) {
            Text("Light").tag("white")
            Text("Dark").tag("black")
        }
        .watercolorAdaptiveSegmentedPicker()
        .accessibilityHint("Switches between light and dark paper")
        .accessibilityIdentifier("wc-adv-canvas-paper")
    }

    @ViewBuilder
    private var canvasActionButtons: some View {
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

    @ViewBuilder
    private func zoomButtons(zoomPct: Int) -> some View {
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


struct WatercolorBrushTextSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var words: String
    @State private var size: Double
    @State private var errorText = ""

    init(store: ControlStore) {
        self.store = store
        let currentWords = store.state?.stringValue(for: "brushText") ?? ""
        let currentSize = store.state?.doubleValue(for: "brushTextSize") ?? 48
        _words = State(initialValue: currentWords)
        _size = State(initialValue: min(512, max(4, currentSize)))
    }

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

                    WatercolorSliderRow(
                        title: "Size",
                        value: $size,
                        in: 4...512,
                        step: 1,
                        readout: "\(Int(size.rounded()))",
                        accessibilityHint: "Adjusts painted text size",
                        accessibilityIdentifier: "wc-brush-text-size"
                    )

                    HStack(spacing: 4) {
                        Button("Place", action: place)
                            .buttonStyle(.borderedProminent)
                            .disabled(!isValid)
                            .accessibilityHint("Arms the brush to place these words on the painting")
                            .accessibilityIdentifier("wc-brush-text-place")
                        WatercolorInfoButton(about: "Place", text: "Tap the painting to place these words with your brush.",
                                             identifier: "wc-brush-text-info")
                    }

                    if !errorText.isEmpty {
                        Text(errorText)
                            .font(.footnote)
                            .foregroundStyle(.red)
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
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
        .onAppear {
            let currentWords = store.state?.stringValue(for: "brushText") ?? ""
            let currentSize = store.state?.doubleValue(for: "brushTextSize") ?? 48
            words = currentWords
            size = min(512, max(4, currentSize))
        }
    }

    private struct BrushTextPayload: Encodable, Sendable {
        let text: String
        let size: Int
    }

    private func place() {
        let trimmed = words.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return }
        let payload = BrushTextPayload(text: trimmed, size: Int(size.rounded()))
        Task {
            let res = await store.invokeEncoded("brushText", payload: payload)
            if res.ok {
                dismiss()
            } else {
                errorText = res.reason ?? "Enter words and a size from 4 to 512."
            }
        }
    }
}


struct WatercolorFindMixSheet: View {
    var store: ControlStore
    let onSampleCanvas: () -> Void
    @Environment(\.dismiss) private var dismiss
    @State private var targetColor: Color
    @State private var selectedIndex = 0

    init(store: ControlStore, onSampleCanvas: @escaping () -> Void) {
        self.store = store
        self.onSampleCanvas = onSampleCanvas
        if let existing = store.state?.stringValue(for: "findMixHex"), !existing.isEmpty {
            _targetColor = State(initialValue: NativeSwatchColor.color(fromHex: existing))
        } else {
            _targetColor = State(initialValue: Color(red: 0.18, green: 0.44, blue: 0.31))
        }
    }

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
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) {
                            findMixTargetColorPicker
                            Text("Mixes for \(targetHex)")
                                .font(.subheadline.weight(.semibold).monospacedDigit())
                                .lineLimit(1)
                            Spacer(minLength: 8)
                            findMixDropperButton
                            findMixInfoButton
                        }
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 12) {
                                findMixTargetColorPicker
                                Text("Mixes for \(targetHex)")
                                    .font(.subheadline.weight(.semibold).monospacedDigit())
                                Spacer(minLength: 0)
                                findMixInfoButton
                            }
                            findMixDropperButton
                        }
                    }

                    if !candidates.isEmpty {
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
                ToolbarItem(placement: .confirmationAction) {
                    Button("Use mix") {
                        Task {
                            let res = await store.invoke("findMix.use", .number(Double(selectedIndex)))
                            if res.ok { dismiss() }
                        }
                    }
                    .disabled(candidates.isEmpty)
                    .accessibilityHint("Loads the selected mix onto your brush")
                    .accessibilityIdentifier("wc-find-mix-use")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-find-mix-sheet")
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
        .onAppear {
            let existing = store.state?.stringValue(for: "findMixHex") ?? ""
            if existing.isEmpty, let hex = WatercolorStateDecoders.hexString(from: targetColor) {
                Task { await store.invoke("findMix.hex", .string(hex)) }
            }
        }
        .onChange(of: targetColor) { _, next in
            let existing = store.state?.stringValue(for: "findMixHex") ?? ""
            if let hex = WatercolorStateDecoders.hexString(from: next),
               !WatercolorSelectionStyleSheet.isSwatchSelected(swatchHex: hex, activeInk: existing) {
                selectedIndex = 0
                Task { await store.invoke("findMix.hex", .string(hex)) }
            }
        }
    }

    private var findMixTargetColorPicker: some View {
        ColorPicker("Color", selection: $targetColor, supportsOpacity: false)
            .labelsHidden()
            .frame(minWidth: 44, minHeight: 44)
            .accessibilityLabel("Target color")
            .accessibilityHint("Chooses a color to match with your paints")
            .accessibilityIdentifier("wc-find-mix-color-picker")
    }

    private var findMixDropperButton: some View {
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

    private var findMixInfoButton: some View {
        WatercolorInfoButton(about: "Find a mix",
                             text: "Choose a color or touch the painting to see mixes from your paints.",
                             identifier: "wc-find-mix-info")
    }
}


struct WatercolorPalettesSheet: View {
    private enum Field: Hashable {
        case paletteName
        case pigmentName
    }

    struct EditTarget: Identifiable, Equatable, Sendable {
        let isEntry: Bool
        let paletteId: String
        let entryId: String?
        let initialName: String
        let initialIndex: Int
        let totalCount: Int

        var id: String {
            if let entryId { return "\(paletteId):\(entryId)" }
            return paletteId
        }
    }

    private struct PaletteRenamePayload: Encodable, Sendable {
        let id: String
        let name: String
        let toIndex: Int
    }

    private struct PaletteMovePayload: Encodable, Sendable {
        let id: String
        let toIndex: Int
    }

    private struct EntryRenamePayload: Encodable, Sendable {
        let paletteId: String
        let entryId: String
        let name: String
        let toIndex: Int
    }

    private struct EntryMovePayload: Encodable, Sendable {
        let paletteId: String
        let entryId: String
        let toIndex: Int
    }

    var store: ControlStore
    @Environment(\.dismiss) private var dismiss
    @State private var newPaletteName = ""
    @State private var newPigmentName = ""

    @State private var editingTarget: EditTarget?
    @FocusState private var focusedField: Field?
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
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) {
                            paletteNameField.frame(minWidth: 130)
                            newPaletteButton
                            paletteInfoButton
                        }
                        VStack(alignment: .leading, spacing: 10) {
                            HStack(spacing: 8) {
                                paletteNameField
                                paletteInfoButton
                            }
                            newPaletteButton
                        }
                    }

                    if let current = activePalette {
                        ScrollView(.horizontal, showsIndicators: false) {
                            HStack(spacing: 8) {
                                ForEach(Array(palettes.enumerated()), id: \.element.id) { index, row in
                                    Button(row.name) {
                                        Task { await store.invoke("palette.select", .string(row.id)) }
                                    }
                                    .contextMenu {
                                        Button("Edit palette") { openPaletteEdit(row, index: index) }
                                    }
                                    .buttonStyle(.bordered)
                                    .tint(row.id == current.id ? .accentColor : nil)
                                    .accessibilityHint("Switches to \(row.name) palette")
                                    .accessibilityAddTraits(row.id == current.id ? .isSelected : [])
                                    .accessibilityIdentifier("wc-palette-tab-\(row.id)")
                                }
                            }
                        }

                        LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 12)], spacing: 12) {
                            ForEach(Array(current.entries.enumerated()), id: \.element.id) { entryIndex, entry in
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
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .contextMenu {
                                    Button("Delete", systemImage: "trash", role: .destructive) {
                                        Task { await store.invoke("palette.deleteEntry", .string("\(current.id):\(entry.id)")) }
                                    }
                                    Button("Edit pigment") {
                                        openEntryEdit(entry, in: current, index: entryIndex)
                                    }
                                    .accessibilityIdentifier("wc-edit-palette-entry-\(entry.id)")
                                }
                                .accessibilityLabel(entry.name)
                                .accessibilityHint("Loads \(entry.name) onto your brush")
                                .accessibilityAction(named: "Delete") {
                                    Task { await store.invoke("palette.deleteEntry", .string("\(current.id):\(entry.id)")) }
                                }
                                .accessibilityIdentifier("wc-palette-entry-\(entry.id)")
                            }
                        }

                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 8) {
                                pigmentNameField.frame(minWidth: 130)
                                keepPigmentButton
                            }
                            VStack(alignment: .leading, spacing: 10) {
                                pigmentNameField
                                keepPigmentButton
                            }
                        }

                        Button("Edit palette") {
                            let idx = palettes.firstIndex(where: { $0.id == current.id }) ?? 0
                            openPaletteEdit(current, index: idx)
                        }
                        .font(.footnote)
                        .accessibilityHint("Renames or reorders the active saved palette")
                        .accessibilityIdentifier("wc-edit-palette")

                        Button("Delete palette", role: .destructive) {
                            Task { await store.invoke("palette.delete", .string(current.id)) }
                        }
                        .font(.footnote)
                        .accessibilityHint("Deletes the active saved palette")
                        .accessibilityIdentifier("wc-palette-delete")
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
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
        .task {
            _ = await store.invoke("palette.load")
        }
        .sheet(item: $editingTarget) { target in
            WatercolorPaletteItemEditSheet(target: target) { nextName, nextIndex in
                if let entryId = target.entryId {
                    let payload = EntryRenamePayload(paletteId: target.paletteId, entryId: entryId, name: nextName, toIndex: nextIndex)
                    Task { await store.invokeEncoded("palette.renameEntry", payload: payload) }
                } else {
                    let payload = PaletteRenamePayload(id: target.paletteId, name: nextName, toIndex: nextIndex)
                    Task { await store.invokeEncoded("palette.rename", payload: payload) }
                }
            } onDelete: {
                if let entryId = target.entryId {
                    Task { await store.invoke("palette.deleteEntry", .string("\(target.paletteId):\(entryId)")) }
                } else {
                    Task { await store.invoke("palette.delete", .string(target.paletteId)) }
                }
            }
        }
    }

    private func openPaletteEdit(_ palette: WatercolorSavedPalette, index: Int) {
        focusedField = nil
        editingTarget = EditTarget(
            isEntry: false,
            paletteId: palette.id,
            entryId: nil,
            initialName: palette.name,
            initialIndex: index,
            totalCount: max(1, palettes.count)
        )
    }

    private func openEntryEdit(_ entry: WatercolorSavedPigmentEntry, in palette: WatercolorSavedPalette, index: Int) {
        focusedField = nil
        editingTarget = EditTarget(
            isEntry: true,
            paletteId: palette.id,
            entryId: entry.id,
            initialName: entry.name,
            initialIndex: index,
            totalCount: max(1, palette.entries.count)
        )
    }

    private func movePalette(_ id: String, toIndex: Int) {
        let payload = PaletteMovePayload(id: id, toIndex: toIndex)
        Task { await store.invokeEncoded("palette.move", payload: payload) }
    }

    private func moveEntry(_ entryId: String, paletteId: String, toIndex: Int) {
        let payload = EntryMovePayload(paletteId: paletteId, entryId: entryId, toIndex: toIndex)
        Task { await store.invokeEncoded("palette.moveEntry", payload: payload) }
    }

    private func reorderPalettes(from source: IndexSet, to destination: Int) {
        guard let from = source.first, from < palettes.count else { return }
        let raw = destination > from ? destination - 1 : destination
        let target = max(0, min(palettes.count - 1, raw))
        movePalette(palettes[from].id, toIndex: target)
    }

    private func reorderEntries(in palette: WatercolorSavedPalette, from source: IndexSet, to destination: Int) {
        guard let from = source.first, from < palette.entries.count else { return }
        let raw = destination > from ? destination - 1 : destination
        let target = max(0, min(palette.entries.count - 1, raw))
        moveEntry(palette.entries[from].id, paletteId: palette.id, toIndex: target)
    }

    private var paletteNameField: some View {
        TextField("Palette name", text: $newPaletteName)
            .textFieldStyle(.roundedBorder)
            .accessibilityLabel("Palette name")
            .accessibilityHint("Enter a name for a new palette")
            .accessibilityIdentifier("wc-palette-name-field")
    }

    private var newPaletteButton: some View {
        Button("New palette") {
            let name = newPaletteName.trimmingCharacters(in: .whitespacesAndNewlines)
            newPaletteName = ""
            Task { await store.invoke("palette.new", .string(name)) }
        }
        .buttonStyle(.borderedProminent)
        .accessibilityHint("Creates a new saved palette")
        .accessibilityIdentifier("wc-palette-new")
    }

    private var paletteInfoButton: some View {
        WatercolorInfoButton(about: "Palettes", text: "Keep your pigments and mixes together.",
                             identifier: "wc-palette-info")
    }

    private var pigmentNameField: some View {
        TextField("Pigment name", text: $newPigmentName)
            .textFieldStyle(.roundedBorder)
            .accessibilityLabel("Pigment name")
            .accessibilityHint("Enter a name for the current brush color")
            .accessibilityIdentifier("wc-palette-keep-field")
    }

    private var keepPigmentButton: some View {
        Button("Keep pigment") {
            let label = newPigmentName.trimmingCharacters(in: .whitespacesAndNewlines)
            newPigmentName = ""
            Task { await store.invoke("palette.keep", .string(label)) }
        }
        .buttonStyle(.bordered)
        .accessibilityHint("Saves the current brush color to this palette")
        .accessibilityIdentifier("wc-palette-keep")
    }
}

struct WatercolorPaletteItemEditSheet: View {
    let target: WatercolorPalettesSheet.EditTarget
    let onKeep: (String, Int) -> Void
    let onDelete: () -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var name: String
    @State private var positionIndex: Int
    @FocusState private var nameFocused: Bool

    init(
        target: WatercolorPalettesSheet.EditTarget,
        onKeep: @escaping (String, Int) -> Void,
        onDelete: @escaping () -> Void
    ) {
        self.target = target
        self.onKeep = onKeep
        self.onDelete = onDelete
        _name = State(initialValue: target.initialName)
        _positionIndex = State(initialValue: target.initialIndex)
    }

    private var trimmedName: String {
        String(name.trimmingCharacters(in: .whitespacesAndNewlines).prefix(80))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Name", text: $name)
                        .focused($nameFocused)
                        .submitLabel(.done)
                        .onSubmit { nameFocused = false }
                        .accessibilityLabel("Name")
                        .accessibilityIdentifier("wc-palette-edit-name")

                    if target.totalCount > 1 {
                        Picker("Position", selection: $positionIndex) {
                            ForEach(0..<target.totalCount, id: \.self) { idx in
                                Text("\(idx + 1)").tag(idx)
                            }
                        }
                        .accessibilityIdentifier("wc-palette-edit-position")
                    }
                }

                Section {
                    Button("Delete", role: .destructive) {
                        nameFocused = false
                        onDelete()
                        dismiss()
                    }
                    .accessibilityIdentifier("wc-palette-edit-delete")
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .navigationTitle(target.isEntry ? "Edit pigment" : "Edit palette")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        nameFocused = false
                        dismiss()
                    }
                    .accessibilityIdentifier("wc-palette-edit-cancel")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Keep") {
                        let clean = trimmedName
                        guard !clean.isEmpty else { return }
                        nameFocused = false
                        onKeep(clean, positionIndex)
                        dismiss()
                    }
                    .disabled(trimmedName.isEmpty)
                    .accessibilityIdentifier("wc-palette-edit-keep")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-palette-item-edit-sheet")
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
    }
}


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
                        .watercolorAdaptiveSegmentedPicker()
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
                        .watercolorAdaptiveSegmentedPicker(threshold: .xxLarge)
                        .accessibilityHint("Chooses the exported video duration")
                        .accessibilityIdentifier("wc-timelapse-length")
                    }

                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { timelapseActionButtons }
                        VStack(alignment: .leading, spacing: 10) { timelapseActionButtons }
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
        .watercolorSheetPresentation([.medium, .large])
        .watercolorPresentationSurface()
    }

    @ViewBuilder
    private var timelapseActionButtons: some View {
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

struct WatercolorBackgroundControlsView: View {
    private struct ParamPayload: Encodable, Sendable {
        let key: String
        let value: Double
    }

    private struct ChoicePayload: Encodable, Sendable {
        let key: String
        let value: String
    }

    private struct StopPayload: Encodable, Sendable {
        let op: String
        var index: Int?
        var color: String?
        var at: Double?
    }

    private struct PointPayload: Encodable, Sendable {
        let op: String
        var index: Int?
        var color: String?
        var spread: Double?
    }

    var store: ControlStore

    private var detail: WatercolorBackgroundDetail {
        let fallbackKind = store.state?.stringValue(for: "backgroundKind") ?? "paper"
        let fallbackStrength = store.state?.doubleValue(for: "backgroundStrength") ?? 1.0
        return WatercolorStateDecoders.backgroundDetail(
            from: store.state?.stringValue(for: "backgroundDetailJson"),
            fallbackKind: fallbackKind,
            fallbackStrength: fallbackStrength
        )
    }

    var body: some View {
        let info = detail
        VStack(alignment: .leading, spacing: 12) {
            ViewThatFits(in: .horizontal) {
                HStack {
                    Text("Background")
                        .font(.subheadline.weight(.medium))
                    Spacer()
                    backgroundKindPicker(info: info)
                }
                VStack(alignment: .leading, spacing: 6) {
                    Text("Background")
                        .font(.subheadline.weight(.medium))
                    backgroundKindPicker(info: info)
                }
            }

            if !info.presets.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(info.presets) { preset in
                            Button {
                                Task { await store.invoke("background.preset", .number(Double(preset.index))) }
                            } label: {
                                HStack(spacing: 6) {
                                    Circle()
                                        .fill(NativeSwatchColor.color(fromHex: preset.hex))
                                        .frame(width: 18, height: 18)
                                        .overlay(Circle().strokeBorder(.primary.opacity(0.2), lineWidth: 1))
                                    Text("\(preset.index + 1)")
                                        .font(.caption.monospacedDigit().weight(.medium))
                                }
                                .padding(.horizontal, 10)
                                .frame(minWidth: 44, minHeight: 44)
                                .background(.primary.opacity(0.08), in: .capsule)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(preset.label)
                            .accessibilityIdentifier("wc-adv-bg-preset-\(preset.index)")
                        }
                    }
                }
            }

            if info.kind == "solid" || info.kind == "texture" {
                HStack {
                    Text("Color")
                        .font(.subheadline.weight(.medium))
                    Spacer()
                    ColorPicker(
                        "Color",
                        selection: Binding(
                            get: { NativeSwatchColor.color(fromHex: info.solidColor.isEmpty ? "#888888" : info.solidColor) },
                            set: { next in
                                if let hex = WatercolorStateDecoders.hexString(from: next) {
                                    Task { await store.invoke("background.color", .string(hex)) }
                                }
                            }
                        ),
                        supportsOpacity: false
                    )
                    .labelsHidden()
                    .frame(minWidth: 44, minHeight: 44)
                    .accessibilityLabel("Color")
                    .accessibilityIdentifier("wc-adv-bg-solid-color")
                }
            }

            if !info.stops.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Colors")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        if info.canAddStop {
                            Button {
                                Task { await store.invokeEncoded("background.stop", payload: StopPayload(op: "add")) }
                            } label: {
                                Label("Add", systemImage: "plus")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("wc-adv-bg-stop-add")
                        }
                    }
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 8) {
                            ForEach(info.stops) { stop in
                                HStack(spacing: 4) {
                                    ColorPicker(
                                        "Color \(stop.index + 1)",
                                        selection: Binding(
                                            get: { NativeSwatchColor.color(fromHex: stop.color) },
                                            set: { next in
                                                if let hex = WatercolorStateDecoders.hexString(from: next) {
                                                    let payload = StopPayload(op: "color", index: stop.index, color: hex)
                                                    Task { await store.invokeEncoded("background.stop", payload: payload) }
                                                }
                                            }
                                        ),
                                        supportsOpacity: false
                                    )
                                    .labelsHidden()
                                    .frame(minWidth: 44, minHeight: 44)
                                    .accessibilityLabel("Color \(stop.index + 1)")
                                    .accessibilityIdentifier("wc-adv-bg-stop-color-\(stop.index)")

                                    if info.canRemoveStop {
                                        Button(role: .destructive) {
                                            let payload = StopPayload(op: "remove", index: stop.index)
                                            Task { await store.invokeEncoded("background.stop", payload: payload) }
                                        } label: {
                                            Image(systemName: "xmark.circle.fill")
                                                .foregroundStyle(.secondary)
                                                .frame(minWidth: 44, minHeight: 44)
                                        }
                                        .buttonStyle(.plain)
                                        .accessibilityLabel("Remove")
                                        .accessibilityIdentifier("wc-adv-bg-stop-remove-\(stop.index)")
                                    }
                                }
                            }
                        }
                    }
                }
            }

            if !info.points.isEmpty {
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text("Colors")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        if info.canAddPoint {
                            Button {
                                Task { await store.invokeEncoded("background.point", payload: PointPayload(op: "add")) }
                            } label: {
                                Label("Add", systemImage: "plus")
                                    .font(.caption.weight(.medium))
                            }
                            .buttonStyle(.bordered)
                            .frame(minHeight: 44)
                            .accessibilityIdentifier("wc-adv-bg-point-add")
                        }
                    }
                    ForEach(info.points) { point in
                        VStack(alignment: .leading, spacing: 6) {
                            HStack {
                                ColorPicker(
                                    "Color \(point.index + 1)",
                                    selection: Binding(
                                        get: { NativeSwatchColor.color(fromHex: point.color) },
                                        set: { next in
                                            if let hex = WatercolorStateDecoders.hexString(from: next) {
                                                let payload = PointPayload(op: "color", index: point.index, color: hex)
                                                Task { await store.invokeEncoded("background.point", payload: payload) }
                                            }
                                        }
                                    ),
                                    supportsOpacity: false
                                )
                                .labelsHidden()
                                .frame(minWidth: 44, minHeight: 44)
                                .accessibilityIdentifier("wc-adv-bg-point-color-\(point.index)")

                                Spacer()

                                if info.canRemovePoint {
                                    Button("Remove", role: .destructive) {
                                        let payload = PointPayload(op: "remove", index: point.index)
                                        Task { await store.invokeEncoded("background.point", payload: payload) }
                                    }
                                    .buttonStyle(.bordered)
                                    .frame(minHeight: 44)
                                    .accessibilityIdentifier("wc-adv-bg-point-remove-\(point.index)")
                                }
                            }
                            WatercolorSliderRow(
                                title: "Glow",
                                value: Binding(
                                    get: { point.spread },
                                    set: { next in
                                        let payload = PointPayload(op: "spread", index: point.index, spread: next)
                                        Task { await store.invokeEncoded("background.point", payload: payload) }
                                    }
                                ),
                                in: 0.05...1.5,
                                step: 0.01,
                                readout: String(format: "%.2f", point.spread),
                                accessibilityIdentifier: "wc-adv-bg-point-glow-\(point.index)"
                            )
                        }
                    }
                }
            }

            if !info.choices.isEmpty {
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Text(info.choiceLabel)
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        choicePicker(info: info)
                    }
                    VStack(alignment: .leading, spacing: 6) {
                        Text(info.choiceLabel)
                            .font(.subheadline.weight(.medium))
                        choicePicker(info: info)
                    }
                }
            }

            if info.hasGlowModes {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Glow")
                        .font(.subheadline.weight(.medium))
                    Picker("Glow", selection: Binding(
                        get: { info.glowMode },
                        set: { next in Task { await store.invoke("background.glowMode", .string(next)) } }
                    )) {
                        Text("Glow Off").tag("off")
                        Text("Glow Soft").tag("soft")
                        Text("Glow Neon").tag("neon")
                    }
                    .watercolorAdaptiveSegmentedPicker(threshold: .xxLarge)
                    .accessibilityIdentifier("wc-adv-bg-glow-mode")
                }
            }

            ForEach(info.sliders) { slider in
                let sliderId = info.kind == "paper" && slider.key == "strength"
                    ? "wc-adv-background-strength"
                    : "wc-adv-bg-slider-\(slider.key)"
                let readout = slider.step >= 1
                    ? "\(Int(slider.value.rounded()))"
                    : (slider.max <= 1 ? "\(Int((slider.value * 100).rounded()))" : String(format: "%.3f", slider.value))
                WatercolorSliderRow(
                    title: slider.label,
                    value: Binding(
                        get: { slider.value },
                        set: { next in
                            if info.kind == "paper" && slider.key == "strength" {
                                Task { await store.invoke("background.strength", .number(next)) }
                            } else {
                                let payload = ParamPayload(key: slider.key, value: next)
                                Task { await store.invokeEncoded("background.param", payload: payload) }
                            }
                        }
                    ),
                    in: slider.min...max(slider.max, slider.min + 0.0001),
                    step: slider.step,
                    readout: readout,
                    accessibilityIdentifier: sliderId
                )
            }

            if info.canShuffle {
                Button("Shuffle") {
                    Task { await store.invoke("background.shuffle") }
                }
                .buttonStyle(.bordered)
                .frame(minHeight: 44)
                .accessibilityIdentifier("wc-adv-bg-shuffle")
            }
        }
    }

    private func backgroundKindPicker(info: WatercolorBackgroundDetail) -> some View {
        Picker("Background", selection: Binding(
            get: { info.kind },
            set: { next in Task { await store.invoke("background.kind", .string(next)) } }
        )) {
            ForEach(info.kinds) { kind in
                Text(kind.label).tag(kind.id)
            }
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
        .accessibilityHint("Chooses the canvas background pattern")
        .accessibilityIdentifier("wc-adv-background-kind")
    }

    private func choicePicker(info: WatercolorBackgroundDetail) -> some View {
        Picker(info.choiceLabel, selection: Binding(
            get: { info.choiceValue },
            set: { next in
                let payload = ChoicePayload(key: info.choiceKey, value: next)
                Task { await store.invokeEncoded("background.choice", payload: payload) }
            }
        )) {
            ForEach(info.choices) { option in
                Text(option.label).tag(option.id)
            }
        }
        .pickerStyle(.menu)
        .frame(minHeight: 44)
        .accessibilityIdentifier("wc-adv-bg-choice")
    }
}
