// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit

enum NativeSwatchColor {
    private static func hexNibble(_ asciiByte: UInt8) -> UInt8? {
        switch asciiByte {
        case 0x30...0x39:
            return asciiByte - 0x30
        case 0x41...0x46:
            return asciiByte - 0x41 + 10
        case 0x61...0x66:
            return asciiByte - 0x61 + 10
        default:
            return nil
        }
    }

    private static func readHexByte(_ utf8: [UInt8], at offset: Int) -> UInt8? {
        guard offset >= 0, offset + 1 < utf8.count else { return nil }
        let highAscii = utf8[offset]
        let lowAscii = utf8[offset + 1]
        guard let high = hexNibble(highAscii), let low = hexNibble(lowAscii) else {
            return nil
        }
        return high * 16 + low
    }

    static func rgbBytes(fromHex hex: String?) -> (red: UInt8, green: UInt8, blue: UInt8)? {
        guard let hex else { return nil }
        let trimmed = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        let clean = trimmed.hasPrefix("#") ? String(trimmed.dropFirst()) : trimmed
        let utf8 = Array(clean.utf8)
        guard utf8.count == 6,
              let redByte = readHexByte(utf8, at: 0),
              let greenByte = readHexByte(utf8, at: 2),
              let blueByte = readHexByte(utf8, at: 4) else {
            return nil
        }
        return (redByte, greenByte, blueByte)
    }

    static func color(fromHex hex: String?) -> Color {
        guard let bytes = rgbBytes(fromHex: hex) else {
            return Color.secondary
        }
        let r = Double(bytes.red) / 255.0
        let g = Double(bytes.green) / 255.0
        let b = Double(bytes.blue) / 255.0
        return Color(.sRGB, red: r, green: g, blue: b, opacity: 1.0)
    }
}

@MainActor
enum NativePreviewImageCache {
    private static let maxEntries = 128
    private static var cache: [String: UIImage] = [:]
    private static var insertionOrder: [String] = []

    static var cachedCount: Int { cache.count }

    static func clearCache() {
        cache.removeAll(keepingCapacity: false)
        insertionOrder.removeAll(keepingCapacity: false)
    }

    static func image(fromDataURL dataURL: String?) -> UIImage? {
        guard let dataURL, dataURL.hasPrefix("data:image/png;base64,") else { return nil }
        if let existing = cache[dataURL] { return existing }
        let b64 = String(dataURL.dropFirst("data:image/png;base64,".count))
        guard let data = Data(base64Encoded: b64), let decoded = UIImage(data: data) else {
            return nil
        }
        while cache.count >= maxEntries, !insertionOrder.isEmpty {
            let oldest = insertionOrder.removeFirst()
            cache.removeValue(forKey: oldest)
        }
        cache[dataURL] = decoded
        insertionOrder.append(dataURL)
        return decoded
    }
}

struct GlassActionButton: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        let interactive = store.isActionInteractive(control)
        Button {
            Task { await store.invoke(control.id) }
        } label: {
            HStack(spacing: 6) {
                if let symbol = control.symbol, !symbol.isEmpty {
                    Image(systemName: symbol)
                        .font(.footnote.weight(.medium))
                }
                Text(control.label)
                    .font(.footnote.weight(.medium))
                    .lineLimit(1)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: 44)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.5)
            )
            .opacity(interactive ? (control.isUnavailable ? 0.55 : 1.0) : 0.38)
        }
        .buttonStyle(.plain)
        .disabled(!interactive)
        .accessibilityIdentifier("native-control-\(control.id)")
        .accessibilityLabel(control.label)
        .accessibilityHint("Runs \(control.label)")
    }
}

struct PigmentWell: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        let items = store.options(for: control)
        let selected = store.selectedOptionId(for: control)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(items) { option in
                    let isSelected = option.id == selected
                    Button {
                        Task { await store.invoke(control.id, .string(option.id)) }
                    } label: {
                        Circle()
                            .fill(NativeSwatchColor.color(fromHex: option.swatch?.srgb))
                            .frame(width: 28, height: 28)
                            .overlay(
                                Circle()
                                    .strokeBorder(
                                        isSelected ? Color.primary : Color.primary.opacity(0.22),
                                        lineWidth: isSelected ? 2.2 : 0.75
                                    )
                            )
                            .saturation(option.isUnavailable ? 0 : 1)
                            .opacity(option.isUnavailable ? 0.45 : 1.0)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!control.isEnabled)
                    .accessibilityIdentifier("native-option-\(control.id)-\(option.id)")
                    .accessibilityLabel(option.label)
                    .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
                    .accessibilityHint(option.isUnavailable ? "Shows notice about additional pigments in Rapier" : "Paints with \(option.label)")
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
        }
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-control-\(control.id)")
    }
}

struct BrushStrip: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        let items = store.options(for: control)
        let selected = store.selectedOptionId(for: control)
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(items) { option in
                    let isSelected = option.id == selected
                    Button {
                        Task { await store.invoke(control.id, .string(option.id)) }
                    } label: {
                        HStack(spacing: 6) {
                            if let image = NativePreviewImageCache.image(fromDataURL: option.preview) {
                                Image(uiImage: image)
                                    .resizable()
                                    .interpolation(.high)
                                    .scaledToFit()
                                    .frame(width: 22, height: 22)
                            } else if let symbol = control.symbol {
                                Image(systemName: symbol)
                                    .font(.footnote.weight(.medium))
                            }
                            Text(option.label)
                                .font(.caption.weight(isSelected ? .semibold : .regular))
                                .lineLimit(1)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .frame(minHeight: 44)
                        .background(
                            isSelected ? AnyShapeStyle(Color.primary.opacity(0.14)) : AnyShapeStyle(.clear),
                            in: Capsule()
                        )
                        .overlay(
                            Capsule()
                                .strokeBorder(
                                    isSelected ? Color.primary.opacity(0.6) : Color.primary.opacity(0.12),
                                    lineWidth: isSelected ? 1.2 : 0.5
                                )
                        )
                        .opacity(option.isUnavailable ? 0.45 : 1.0)
                    }
                    .buttonStyle(.plain)
                    .disabled(!control.isEnabled)
                    .accessibilityIdentifier("native-option-\(control.id)-\(option.id)")
                    .accessibilityLabel(option.label)
                    .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
                    .accessibilityHint(option.isUnavailable ? "Shows notice about additional brushes in Rapier" : "Paints with \(option.label)")
                    .accessibilityAddTraits(isSelected ? .isSelected : [])
                }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
        }
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
        )
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-control-\(control.id)")
    }
}

struct ValueDial: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        let lower = control.min ?? 0
        let upper = max(lower + 0.0001, control.max ?? 100)
        let current = min(upper, max(lower, store.rangeValue(for: control)))
        let binding = Binding<Double>(
            get: { current },
            set: { next in
                Task { await store.invoke(control.id, .number(next)) }
            }
        )

        HStack(spacing: 8) {
            if let symbol = control.symbol, !symbol.isEmpty {
                Image(systemName: symbol)
                    .font(.footnote.weight(.medium))
            }
            Text(control.label)
                .font(.caption.weight(.medium))
                .lineLimit(1)
            Slider(value: binding, in: lower...upper)
                .frame(minWidth: 84, idealWidth: 112, maxWidth: 148)
                .accessibilityLabel(control.label)
                .accessibilityValue(formattedValue(current))
                .accessibilityHint("Adjusts \(control.label.lowercased())")
            Text(formattedValue(current))
                .font(.caption2.monospacedDigit())
                .foregroundStyle(.secondary)
                .frame(minWidth: 36, alignment: .trailing)
                .fixedSize(horizontal: true, vertical: false)
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
        .background(.ultraThinMaterial, in: Capsule())
        .overlay(
            Capsule()
                .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
        )
        .disabled(!control.isEnabled)
        .opacity(control.isEnabled ? 1.0 : 0.4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("native-control-\(control.id)")
    }

    private func formattedValue(_ value: Double) -> String {
        let suffix: String
        if let unit = control.unit, !unit.isEmpty {
            suffix = " \(unit)"
        } else {
            suffix = ""
        }
        if (control.max ?? 1) <= 1.0 {
            return String(format: "%.0f%%", value * 100.0)
        }
        return "\(Int(value.rounded()))\(suffix)"
    }
}

struct ChoiceMenu: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        let items = store.options(for: control)
        let selectedId = store.selectedOptionId(for: control)
        let selectedLabel = items.first(where: { $0.id == selectedId })?.label ?? control.label

        Menu {
            ForEach(items) { option in
                Button {
                    Task { await store.invoke(control.id, .string(option.id)) }
                } label: {
                    HStack {
                        Text(option.label)
                        if option.id == selectedId {
                            Image(systemName: "checkmark")
                        }
                    }
                }
                .foregroundStyle(option.isUnavailable ? Color.secondary : Color.primary)
                .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
            }
        } label: {
            HStack(spacing: 6) {
                if let symbol = control.symbol, !symbol.isEmpty {
                    Image(systemName: symbol)
                        .font(.footnote.weight(.medium))
                }
                Text("\(control.label): \(selectedLabel)")
                    .font(.caption.weight(.medium))
                    .lineLimit(1)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: 44)
            .background(.ultraThinMaterial, in: Capsule())
            .overlay(
                Capsule()
                    .strokeBorder(Color.primary.opacity(0.14), lineWidth: 0.5)
            )
            .opacity(control.isEnabled ? (control.isUnavailable ? 0.55 : 1.0) : 0.4)
        }
        .disabled(!control.isEnabled)
        .accessibilityIdentifier("native-control-\(control.id)")
        .accessibilityLabel(control.label)
        .accessibilityValue(selectedLabel)
        .accessibilityHint("Opens \(control.label) options")
    }
}

struct ControlToggleButton: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        let isOn = store.boolValue(for: control)
        Button {
            Task { await store.invoke(control.id, .bool(!isOn)) }
        } label: {
            HStack(spacing: 6) {
                if let symbol = control.symbol, !symbol.isEmpty {
                    Image(systemName: symbol)
                        .font(.footnote.weight(.medium))
                }
                Text(control.label)
                    .font(.caption.weight(isOn ? .semibold : .regular))
                    .lineLimit(1)
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .frame(minHeight: 44)
            .background(
                isOn ? AnyShapeStyle(Color.primary.opacity(0.16)) : AnyShapeStyle(.ultraThinMaterial),
                in: Capsule()
            )
            .overlay(
                Capsule()
                    .strokeBorder(
                        isOn ? Color.primary.opacity(0.55) : Color.primary.opacity(0.14),
                        lineWidth: isOn ? 1.1 : 0.5
                    )
            )
            .opacity(control.isEnabled ? (control.isUnavailable ? 0.55 : 1.0) : 0.4)
        }
        .buttonStyle(.plain)
        .disabled(!control.isEnabled)
        .accessibilityIdentifier("native-control-\(control.id)")
        .accessibilityLabel(control.label)
        .accessibilityValue(isOn ? "On" : "Off")
        .accessibilityHint("Turns \(control.label) on or off")
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}

struct RegistryControlView: View {
    let control: ControlDescriptor
    var store: ControlStore

    var body: some View {
        switch control.kind {
        case .choice:
            let opts = store.options(for: control)
            if opts.contains(where: { $0.preview != nil && !($0.preview?.isEmpty ?? true) }) {
                BrushStrip(control: control, store: store)
            } else if control.options == "pigments" && opts.contains(where: { $0.swatch != nil }) {
                PigmentWell(control: control, store: store)
            } else {
                ChoiceMenu(control: control, store: store)
            }
        case .range:
            ValueDial(control: control, store: store)
        case .toggle:
            ControlToggleButton(control: control, store: store)
        case .action:
            GlassActionButton(control: control, store: store)
        }
    }
}

struct RegistryGroupBar: View {
    let group: ControlGroupDescriptor
    var store: ControlStore
    @State private var showingFeedback = false
    @State private var showingLicenses = false

    var body: some View {
        let items = store.controls(inGroup: group.id)
        if !items.isEmpty {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    ForEach(items) { control in
                        RegistryControlView(control: control, store: store)
                    }
                    if group.id == "file" {
                        Menu {
                            WatercolorFeedbackMenuSection(isPresented: $showingFeedback, licensesPresented: $showingLicenses)
                        } label: {
                            Image(systemName: "ellipsis")
                                .font(.system(size: 17, weight: .semibold))
                                .frame(width: 44, height: 44)
                        }
                        .accessibilityLabel("More")
                        .accessibilityHint("Opens feedback, privacy, and licenses")
                        .accessibilityIdentifier("wc-more")
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 6)
            }
            .background(.ultraThinMaterial, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5)
            )
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("native-group-\(group.id)")
            .sheet(isPresented: $showingFeedback) {
                WatercolorFeedbackSheet()
            }
            .sheet(isPresented: $showingLicenses) {
                WatercolorLicensesSheet()
            }
        }
    }
}
