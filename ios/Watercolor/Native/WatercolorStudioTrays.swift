// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI

struct WatercolorSwatchTray: View {
    let options: [ControlOptionDescriptor]
    let selected: String
    let onChoose: (ControlOptionDescriptor) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        ViewThatFits(in: .horizontal) {
            grid.fixedSize(horizontal: true, vertical: false)
            ScrollView(.horizontal, showsIndicators: false) { grid }
        }
        .frame(minHeight: 120)
        .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .rect(cornerRadius: 30))
        .frame(maxWidth: 560)
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-tray")
    }

    private var columnPairs: [(top: ControlOptionDescriptor, bottom: ControlOptionDescriptor?)] {
        stride(from: 0, to: options.count, by: 2).map { index in
            (options[index], index + 1 < options.count ? options[index + 1] : nil)
        }
    }

    private var grid: some View {
        HStack(alignment: .top, spacing: 8) {
            ForEach(Array(columnPairs.enumerated()), id: \.offset) { _, pair in
                VStack(spacing: 8) {
                    swatchButton(for: pair.top)
                    if let bottom = pair.bottom {
                        swatchButton(for: bottom)
                    } else {
                        Color.clear.frame(width: 44, height: 44)
                    }
                }
            }
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
    }

    private func swatchButton(for option: ControlOptionDescriptor) -> some View {
        Button { onChoose(option) } label: {
            WatercolorSwatch(hex: option.swatch?.srgb, selected: option.id == selected, unavailable: option.isUnavailable)
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .frame(width: 44, height: 44)
        .draggable(option.id)
        .accessibilityLabel(option.label)
        .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
        .accessibilityHint(option.isUnavailable ? "Shows notice about additional pigments in Rapier" : "Paints with \(option.label), or drag into a mixing well")
        .accessibilityIdentifier("native-option-pigment-\(option.id)")
        .accessibilityAddTraits(option.id == selected ? .isSelected : [])
    }
}

struct WatercolorSwatch: View {
    let hex: String?
    let selected: Bool
    let unavailable: Bool
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast

    var body: some View {
        let highContrast = colorSchemeContrast == .increased
        Circle()
            .fill(NativeSwatchColor.color(fromHex: hex))
            .saturation(unavailable ? 0 : 1)
            .opacity(unavailable ? 0.4 : 1)
            .overlay(Circle().strokeBorder(Color.primary.opacity(highContrast ? 0.55 : 0.18), lineWidth: highContrast ? 1.5 : 1))
            .frame(width: 34, height: 34)
            .padding(5)
            .contentShape(Rectangle())
            .overlay(Circle().strokeBorder(Color.primary, lineWidth: selected ? (highContrast ? 3 : 2) : 0))
            .scaleEffect(selected ? 1.06 : 1)
    }
}

struct WatercolorBrushTray: View {
    var store: ControlStore? = nil
    let options: [ControlOptionDescriptor]
    let selected: String
    let fallback: String?
    var onOpenAngleDial: (() -> Void)? = nil
    let onChoose: (ControlOptionDescriptor) -> Void
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                if let store, let onOpenAngleDial {
                    WatercolorAngleChip(store: store, action: onOpenAngleDial)
                }
                ForEach(options) { option in
                    Button { onChoose(option) } label: {
                        VStack(spacing: 4) {
                            WatercolorBrushIcon(option: option, fallback: fallback, size: 26)
                                .frame(width: 44, height: 32)
                            Text(option.label)
                                .font(.caption2.weight(option.id == selected ? .semibold : .regular))
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                        }
                        .padding(.horizontal, 6)
                        .frame(minWidth: 68, minHeight: 64)
                        .contentShape(Rectangle())
                        .background(option.id == selected ? Color.primary.opacity(0.08) : .clear, in: .rect(cornerRadius: 16))
                        .saturation(option.isUnavailable ? 0 : 1)
                        .opacity(option.isUnavailable ? 0.4 : 1)
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityLabel(option.label)
                    .accessibilityValue(option.isUnavailable ? ControlStore.moreInRapierMessage : "")
                    .accessibilityHint(option.isUnavailable ? "Shows notice about additional brushes in Rapier" : "Paints with \(option.label)")
                    .accessibilityIdentifier("native-option-brush-\(option.id)")
                    .accessibilityAddTraits(option.id == selected ? .isSelected : [])
                }
            }
            .padding(10)
        }
        .foregroundStyle(.primary)
        .frame(maxWidth: 560)
        .glassEffect(WatercolorStudioGlass.glass(colorScheme: colorScheme, canvasDark: canvasDark), in: .rect(cornerRadius: 30))
        .padding(.horizontal, 12)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-brushes")
    }
}

struct WatercolorBrushIcon: View {
    let option: ControlOptionDescriptor?
    let fallback: String?
    let size: CGFloat

    var body: some View {
        if let image = NativePreviewImageCache.image(fromDataURL: option?.preview) {
            Image(uiImage: image)
                .resizable()
                .renderingMode(.template)
                .interpolation(.high)
                .scaledToFit()
                .frame(width: size, height: size)
        } else {
            Image(systemName: option?.symbol ?? fallback ?? "paintbrush.pointed")
                .font(.system(size: size * 0.75, weight: .medium))
        }
    }
}
