// SPDX-License-Identifier: AGPL-3.0-only
import SwiftUI
import UIKit

struct WatercolorAngleDial: View {
    var store: ControlStore
    var dialSize: CGFloat = 112
    @State private var liveAngle: Int?
    @State private var dragging = false
    @State private var invokeInFlight = false
    @State private var pendingInvokeAngle: Int?
    @State private var snappedTick: Int?
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    nonisolated static let snapTicks: [Double] = [0, 45, 90, 135, 180]
    nonisolated static let deadCenterRadius: CGFloat = 6
    nonisolated static let snapThresholdDegrees: Double = 3

    nonisolated static func snappedAngle(_ degrees: Double) -> Int {
        let normalized = ((degrees.truncatingRemainder(dividingBy: 180)) + 180).truncatingRemainder(dividingBy: 180)
        for tick in snapTicks where abs(normalized - tick) <= snapThresholdDegrees {
            return Int(tick) % 180
        }
        return ((Int(normalized.rounded()) % 180) + 180) % 180
    }

    nonisolated static func angleFromCenterOffset(dx: CGFloat, dy: CGFloat) -> Int? {
        guard hypot(dx, dy) >= deadCenterRadius else { return nil }
        let raw = Double(atan2(dy, dx)) * 180.0 / .pi
        return snappedAngle(raw)
    }

    static func isFollowing(in store: ControlStore) -> Bool {
        if let control = store.control(id: "follow") {
            return store.boolValue(for: control)
        }
        return store.state?.boolValue(for: "follow") == true
    }

    static func currentAngle(in store: ControlStore) -> Int {
        if let control = store.control(id: "angle") {
            return ((Int(store.rangeValue(for: control).rounded()) % 180) + 180) % 180
        }
        let raw = store.state?.doubleValue(for: "angle") ?? 45
        return ((Int(raw.rounded()) % 180) + 180) % 180
    }

    private var following: Bool {
        liveAngle == nil && Self.isFollowing(in: store)
    }

    private var currentAngle: Int {
        liveAngle ?? Self.currentAngle(in: store)
    }

    var body: some View {
        let angle = currentAngle
        let isFollow = following
        let isAX = dynamicTypeSize.isAccessibilitySize
        let layout = isAX ? AnyLayout(VStackLayout(alignment: .leading, spacing: 14)) : AnyLayout(HStackLayout(alignment: .center, spacing: 18))
        layout {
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
                        .fixedSize(horizontal: false, vertical: true)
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
                .watercolorAdaptiveSegmentedPicker()
                .frame(minWidth: 112, maxWidth: isAX ? nil : 176, alignment: .leading)
                .accessibilityHint("Switches between a fixed brush angle and following your stroke")
                .accessibilityIdentifier("wc-angle-mode")
            }
            if !isAX {
                Spacer(minLength: 0)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-angle-panel")
    }

    private func dialFace(angle: Int, isFollow: Bool) -> some View {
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
        Rectangle()
            .fill(tickColor)
            .frame(width: 10 * scale, height: 1.5)
            .offset(x: 49 * scale)
    }
}

struct WatercolorAngleChip: View {
    var store: ControlStore
    let action: () -> Void

    var body: some View {
        let isFollow = WatercolorAngleDial.isFollowing(in: store)
        let deg = WatercolorAngleDial.currentAngle(in: store)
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

struct WatercolorAngleDialSheet: View {
    var store: ControlStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    HStack(alignment: .top) {
                        WatercolorAngleDial(store: store, dialSize: 132)
                        Spacer(minLength: 0)
                        WatercolorInfoButton(about: "Brush Angle",
                                             text: "Drag round the dial to hold a brush angle, or choose Follow to turn with your stroke.",
                                             identifier: "wc-angle-info")
                    }
                }
                .padding(24)
            }
            .navigationTitle("Brush Angle")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes brush angle")
                        .accessibilityIdentifier("wc-angle-sheet-done")
                }
            }
        }
        .frame(minHeight: UIDevice.current.userInterfaceIdiom == .pad ? 420 : nil)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("wc-angle-sheet")
        .watercolorSheetPresentation([.height(290), .medium, .large])
        .watercolorPresentationSurface()
    }
}
