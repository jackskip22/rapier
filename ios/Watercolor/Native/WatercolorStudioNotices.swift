// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI

struct WatercolorRecoveryLine: View {
    var store: ControlStore
    let offer: WatercolorRecoveryOffer
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let darkScrim = WatercolorStudioGlass.needsDarkScrim(colorScheme: colorScheme, canvasDark: canvasDark)
        let glass = WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: true
        )
        let secondaryColor = WatercolorStudioGlass.secondaryForeground(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast
        )
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 10) {
                Text(offer.message)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityIdentifier("wc-recovery-message")

                HStack(spacing: 12) {
                    Button {
                        Task { await store.invoke("recovery.open") }
                    } label: {
                        Text(offer.actionLabel)
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 14)
                            .padding(.vertical, 8)
                            .frame(minHeight: 44)
                            .background(Color.primary.opacity(darkScrim ? 0.22 : 0.14), in: .capsule)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Restores the unfinished painting")
                    .accessibilityIdentifier("wc-recovery-open")

                    Spacer(minLength: 0)

                    Button {
                        Task { await store.invoke("recovery.dismiss") }
                    } label: {
                        Image(systemName: "xmark")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(secondaryColor)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityLabel("Dismiss")
                    .accessibilityHint("Discards the recovery banner")
                    .accessibilityIdentifier("wc-recovery-dismiss")
                }
            }
            .padding(14)
            .glassEffect(glass, in: .rect(cornerRadius: 24))
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-recovery-line")
        } else {
            HStack(spacing: 10) {
                Text(offer.message)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                    .accessibilityIdentifier("wc-recovery-message")

                Button {
                    Task { await store.invoke("recovery.open") }
                } label: {
                    Text(offer.actionLabel)
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(Color.primary.opacity(darkScrim ? 0.18 : 0.1), in: .capsule)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityHint("Restores the unfinished painting")
                .accessibilityIdentifier("wc-recovery-open")

                Button {
                    Task { await store.invoke("recovery.dismiss") }
                } label: {
                    Image(systemName: "xmark")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(secondaryColor)
                        .frame(width: 44, height: 44)
                        .contentShape(Circle())
                }
                .buttonStyle(.plain)
                .hoverEffect(.highlight)
                .accessibilityLabel("Dismiss")
                .accessibilityHint("Discards the recovery banner")
                .accessibilityIdentifier("wc-recovery-dismiss")
            }
            .padding(.leading, 16)
            .padding(.trailing, 4)
            .padding(.vertical, 2)
            .glassEffect(glass, in: .capsule)
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-recovery-line")
        }
    }
}

struct WatercolorNoticeLine: View {
    var store: ControlStore
    let notice: WatercolorNotice
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let glass = WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: true
        )
        let secondaryColor = WatercolorStudioGlass.secondaryForeground(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast
        )
        let isAX = dynamicTypeSize.isAccessibilitySize
        let content = HStack(alignment: isAX ? .top : .center, spacing: 8) {
            Text(notice.message)
                .font(.footnote.weight(.medium))
                .foregroundStyle(.primary)
                .lineLimit(isAX ? nil : 2)
                .fixedSize(horizontal: false, vertical: isAX)
                .multilineTextAlignment(.leading)
                .accessibilityIdentifier("wc-notice-message")

            Button {
                Task { await store.invoke("notice.dismiss") }
            } label: {
                Image(systemName: "xmark")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(secondaryColor)
                    .frame(width: 44, height: 44)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .hoverEffect(.highlight)
            .accessibilityLabel("Dismiss")
            .accessibilityHint("Dismisses this notice")
            .accessibilityIdentifier("wc-notice-dismiss")
        }
        .padding(.leading, 16)
        .padding(.trailing, 4)
        .padding(.vertical, isAX ? 8 : 2)

        if isAX {
            content
                .glassEffect(glass, in: .rect(cornerRadius: 24))
                .padding(.horizontal, 12)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("wc-notice-line")
        } else {
            content
                .glassEffect(glass, in: .capsule)
                .padding(.horizontal, 12)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("wc-notice-line")
        }
    }
}

struct WatercolorProgressLine: View {
    var store: ControlStore
    let progress: WatercolorProgressState
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.watercolorCanvasDark) private var canvasDark

    var body: some View {
        let glass = WatercolorStudioGlass.glass(
            colorScheme: colorScheme,
            canvasDark: canvasDark,
            contrast: colorSchemeContrast,
            interactive: progress.cancellable
        )
        if dynamicTypeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 10) {
                    if let fraction = progress.fraction {
                        ProgressView(value: min(1, max(0, fraction)))
                            .progressViewStyle(.circular)
                            .controlSize(.regular)
                            .frame(width: 24, height: 24)
                            .accessibilityAddTraits(.updatesFrequently)
                    } else {
                        ProgressView()
                            .controlSize(.regular)
                            .accessibilityAddTraits(.updatesFrequently)
                    }

                    Text(progress.label.isEmpty ? "Working…" : progress.label)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("wc-progress-label")
                }

                if progress.cancellable {
                    Button("Cancel") {
                        Task { await store.invoke("progress.cancel") }
                    }
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(.primary)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
                    .frame(minHeight: 44)
                    .background(Color.primary.opacity(0.14), in: Capsule())
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Cancels the operation in progress")
                    .accessibilityIdentifier("wc-progress-cancel")
                }
            }
            .padding(14)
            .glassEffect(glass, in: .rect(cornerRadius: 24))
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-progress-line")
        } else {
            HStack(spacing: 10) {
                if let fraction = progress.fraction {
                    ProgressView(value: min(1, max(0, fraction)))
                        .progressViewStyle(.circular)
                        .controlSize(.small)
                        .frame(width: 18, height: 18)
                        .accessibilityAddTraits(.updatesFrequently)
                } else {
                    ProgressView()
                        .controlSize(.small)
                        .accessibilityAddTraits(.updatesFrequently)
                }

                Text(progress.label.isEmpty ? "Working…" : progress.label)
                    .font(.footnote.weight(.medium))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                    .accessibilityIdentifier("wc-progress-label")

                if progress.cancellable {
                    Button {
                        Task { await store.invoke("progress.cancel") }
                    } label: {
                        Text("Cancel")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(.primary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(Color.primary.opacity(0.1), in: Capsule())
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .hoverEffect(.highlight)
                    .accessibilityHint("Cancels the operation in progress")
                    .accessibilityIdentifier("wc-progress-cancel")
                }
            }
            .padding(.leading, 14)
            .padding(.trailing, progress.cancellable ? 6 : 14)
            .padding(.vertical, progress.cancellable ? 2 : 10)
            .glassEffect(glass, in: .capsule)
            .padding(.horizontal, 12)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("wc-progress-line")
        }
    }
}
