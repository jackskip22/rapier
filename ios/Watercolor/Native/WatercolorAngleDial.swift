// SPDX-License-Identifier: AGPL-3.0-only
// Native brush-head angle dial matching the website's rotating-head design (draw/paint-tool.js):
// drag round the dial to turn the oval head mod 180 degrees with 3-degree snap at 0/45/90/135,
// dashed while following the stroke, dragging automatically switches Follow to Held.
import SwiftUI
import UIKit

@available(iOS 26.0, *)
struct WatercolorAngleDial: View {
    var store: ControlStore
    var dialSize: CGFloat = 112
    @State private var liveAngle: Int?
    @State private var dragging = false
    @State private var invokeInFlight = false
    @State private var pendingInvokeAngle: Int?
    @State private var snappedTick: Int?
    @Environment(\.colorScheme) private var colorScheme

    nonisolated static let snapTicks: [Double] = [0, 45, 90, 135, 180]
    nonisolated static let deadCenterRadius: CGFloat = 6
    nonisolated static let snapThresholdDegrees: Double = 3

    /// Mirrors `_rapierPaintAngleSnap` in `draw/paint-tool.js`.
    nonisolated static func snappedAngle(_ degrees: Double) -> Int {
        let normalized = ((degrees.truncatingRemainder(dividingBy: 180)) + 180).truncatingRemainder(dividingBy: 180)
        for tick in snapTicks where abs(normalized - tick) <= snapThresholdDegrees {
            return Int(tick) % 180
        }
        return ((Int(normalized.rounded()) % 180) + 180) % 180
    }

    /// Mirrors `_rapierPaintAngleFromPoint` in `draw/paint-tool.js`: returns nil inside the 6 pt dead center.
    nonisolated static func angleFromCenterOffset(dx: CGFloat, dy: CGFloat) -> Int? {
        guard hypot(dx, dy) >= deadCenterRadius else { return nil }
        let raw = Double(atan2(dy, dx)) * 180.0 / .pi
        return snappedAngle(raw)
    }

    private var following: Bool {
        if liveAngle != nil { return false }
        if let control = store.control(id: "follow") {
            return store.boolValue(for: control)
        }
        return store.state?.boolValue(for: "follow") == true
    }

    private var currentAngle: Int {
        if let liveAngle { return liveAngle }
        if let control = store.control(id: "angle") {
            return ((Int(store.rangeValue(for: control).rounded()) % 180) + 180) % 180
        }
        let raw = store.state?.doubleValue(for: "angle") ?? 45
        return ((Int(raw.rounded()) % 180) + 180) % 180
    }

    var body: some View {
        let angle = currentAngle
        let isFollow = following
        HStack(alignment: .center, spacing: 18) {
            dialFace(angle: angle, isFollow: isFollow)
            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(isFollow ? "Follow" : "\(angle)°")
                        .font(.title3.weight(.semibold).monospacedDigit())
                        .foregroundStyle(.primary)
                        .accessibilityIdentifier("wc-angle-readout")
                    Text(isFollow ? "Turns with stroke" : "Held angle")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }

                Picker("Brush head", selection: Binding(
                    get: { isFollow ? "follow" : "held" },
                    set: { mode in
                        dragging = false
                        pendingInvokeAngle = nil
                        liveAngle = nil
                        Task { await store.invoke("follow", .bool(mode == "follow")) }
                    }
                )) {
                    Text("Held").tag("held")
                    Text("Follow").tag("follow")
                }
                .pickerStyle(.segmented)
                .frame(minWidth: 112, maxWidth: 176)
                .accessibilityHint("Switches between a fixed brush angle and following your stroke")
                .accessibilityIdentifier("wc-angle-mode")
            }
            Spacer(minLength: 0)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-angle-panel")
    }

    private func dialFace(angle: Int, isFollow: Bool) -> some View {
        // Exact proportions of draw/draw.js SVG viewBox="-60 -60 120 120":
        // ring r=54, 8 radial ticks M44 0 H54 at 0/45/90/135/+180, oval rx=40 ry=11
        // solid filled when Held, hollow dashed (stroke-width 3, dash 5 3) when Follow.
        let size = dialSize
        let center = size / 2
        let scale = size / 120.0
        let ringDiameter = 108 * scale
        let ringFill = colorScheme == .dark ? Color(white: 0.14) : Color(uiColor: .systemBackground)
        let ringStroke = colorScheme == .dark ? Color.white.opacity(0.34) : Color.black.opacity(0.28)
        let tickColor = colorScheme == .dark ? Color.white.opacity(0.42) : Color.black.opacity(0.32)

        return ZStack {
            Circle()
                .fill(ringFill)
                .frame(width: ringDiameter, height: ringDiameter)
            Circle()
                .stroke(ringStroke, lineWidth: 1.5)
                .frame(width: ringDiameter, height: ringDiameter)

            ForEach([0, 45, 90, 135], id: \.self) { tick in
                Group {
                    tickMark(tickColor: tickColor, scale: scale)
                        .rotationEffect(.degrees(Double(tick)))
                    tickMark(tickColor: tickColor, scale: scale)
                        .rotationEffect(.degrees(Double(tick + 180)))
                }
            }

            // Rotating oval brush head matching draw/draw.js + rapier-draw.css:
            // solid filled when Held; hollow dashed outline when Follow.
            // Use an explicit ink color so Liquid Glass vibrancy on partial-height sheets never washes out the head.
            let headColor = colorScheme == .dark ? Color.white : Color(white: 0.10)
            Group {
                if isFollow {
                    Ellipse()
                        .stroke(
                            headColor,
                            style: StrokeStyle(
                                lineWidth: max(2.2, 3 * scale),
                                lineCap: .round,
                                dash: [5 * scale, 3 * scale]
                            )
                        )
                } else {
                    Ellipse()
                        .fill(headColor)
                }
            }
            .frame(width: 80 * scale, height: 22 * scale)
            .rotationEffect(.degrees(Double(angle)))
        }
        .frame(width: size, height: size)
        .contentShape(Circle())
        .highPriorityGesture(
            DragGesture(minimumDistance: 0)
                .onChanged { value in
                    dragging = true
                    let dx = value.location.x - center
                    let dy = value.location.y - center
                    guard let next = Self.angleFromCenterOffset(dx: dx, dy: dy) else { return }
                    if liveAngle != next {
                        liveAngle = next
                        if [0, 45, 90, 135].contains(next) {
                            snappedTick = next
                        }
                        enqueueAngleInvoke(next)
                    }
                }
                .onEnded { _ in
                    dragging = false
                    if !invokeInFlight && pendingInvokeAngle == nil {
                        liveAngle = nil
                    }
                }
        )
        .sensoryFeedback(.selection, trigger: snappedTick)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Brush angle dial")
        .accessibilityValue(isFollow ? "Follow, \(angle)°" : "\(angle)°, Held")
        .accessibilityHint("Drag round to turn the brush head")
        .accessibilityAdjustableAction { direction in
            let step = direction == .increment ? 5 : -5
            let next = ((angle + step) % 180 + 180) % 180
            Task { await store.invoke("angle", .number(Double(next))) }
        }
        .accessibilityIdentifier("wc-angle-dial")
    }

    private func enqueueAngleInvoke(_ deg: Int) {
        pendingInvokeAngle = deg
        guard !invokeInFlight else { return }
        invokeInFlight = true
        Task {
            while let next = pendingInvokeAngle {
                pendingInvokeAngle = nil
                _ = await store.invoke("angle", .number(Double(next)))
            }
            invokeInFlight = false
            if !dragging {
                liveAngle = nil
            }
        }
    }

    private func tickMark(tickColor: Color, scale: CGFloat) -> some View {
        // M44 0 H54 in 120x120 viewBox -> length 10*scale centered at x=49*scale, touching ring r=54*scale.
        Rectangle()
            .fill(tickColor)
            .frame(width: 10 * scale, height: 1.5)
            .offset(x: 49 * scale)
    }
}

/// Compact rotating-oval head chip matching `_rapierPaintHeadChipHTML` in `draw/paint-tool.js`.
@available(iOS 26.0, *)
struct WatercolorAngleChip: View {
    var store: ControlStore
    let action: () -> Void

    private var following: Bool {
        if let control = store.control(id: "follow") {
            return store.boolValue(for: control)
        }
        return store.state?.boolValue(for: "follow") == true
    }

    private var angle: Int {
        if let control = store.control(id: "angle") {
            return ((Int(store.rangeValue(for: control).rounded()) % 180) + 180) % 180
        }
        let raw = store.state?.doubleValue(for: "angle") ?? 45
        return ((Int(raw.rounded()) % 180) + 180) % 180
    }

    var body: some View {
        let isFollow = following
        let deg = angle
        Button(action: action) {
            VStack(spacing: 4) {
                ZStack {
                    if isFollow {
                        Ellipse()
                            .stroke(
                                Color.primary,
                                style: StrokeStyle(
                                    lineWidth: 1.75,
                                    lineCap: .round,
                                    dash: [3, 2]
                                )
                            )
                            .frame(width: 24, height: 7)
                            .rotationEffect(.degrees(Double(deg)))
                    } else {
                        Ellipse()
                            .stroke(Color.primary, lineWidth: 1.75)
                            .frame(width: 24, height: 7)
                            .rotationEffect(.degrees(Double(deg)))
                    }
                }
                .frame(width: 44, height: 32)

                Text(isFollow ? "Follow" : "\(deg)°")
                    .font(.caption2.weight(.medium).monospacedDigit())
                    .lineLimit(1)
            }
            .padding(.horizontal, 6)
            .frame(minWidth: 64, minHeight: 64)
            .contentShape(Rectangle())
            .background(Color.primary.opacity(0.06), in: .rect(cornerRadius: 16))
        }
        .buttonStyle(.plain)
        .hoverEffect(.highlight)
        .accessibilityLabel("Brush angle, \(deg) degrees, \(isFollow ? "Follow" : "Held")")
        .accessibilityHint("Opens the angle dial")
        .accessibilityIdentifier("wc-brush-angle-chip")
    }
}

/// Standalone sheet presenting the circular brush angle dial when opened from the brush tray.
@available(iOS 26.0, *)
struct WatercolorAngleDialSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 18) {
                WatercolorAngleDial(store: store, dialSize: 132)
                Text("Drag round the dial to hold a brush angle, or choose Follow to turn with your stroke.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 0)
            }
            .padding(24)
            .navigationTitle("Brush Angle")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes brush angle")
                        .accessibilityIdentifier("wc-angle-sheet-done")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-angle-sheet")
        .presentationDetents([.height(290), .medium])
        .watercolorPresentationSurface()
    }
}
