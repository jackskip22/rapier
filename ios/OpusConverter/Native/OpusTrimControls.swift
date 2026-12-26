import SwiftUI
import UIKit


enum OpusTrimEdge: String, Sendable {
    case start, end
    var control: String { "trim.\(rawValue)" }
    var label: String { self == .start ? "Trim Start" : "Trim End" }
    var alignment: Alignment { self == .start ? .leading : .trailing }
}

struct OpusTrimLine: Equatable, Sendable {
    static let handle: CGFloat = 20
    static let inset: CGFloat = 24 + handle
    let duration: Double
    let width: CGFloat

    private var usable: CGFloat { max(1, width - Self.inset * 2) }

    func x(_ time: Double) -> CGFloat {
        Self.inset + (duration > 0 ? usable * CGFloat(min(max(time / duration, 0), 1)) : 0)
    }

    func time(_ x: CGFloat) -> Double {
        (Double((x - Self.inset) / usable) * duration * 1000).rounded() / 1000
    }

    func middle(_ edge: OpusTrimEdge, _ time: Double) -> CGFloat {
        x(time) + (edge == .start ? -Self.handle : Self.handle) / 2
    }

    func edge(at x: CGFloat, start: Double, end: Double) -> OpusTrimEdge? {
        let from = middle(.start, start), to = middle(.end, end)
        guard abs(x - from) <= 24 || abs(x - to) <= 24 else { return nil }
        if to - from < OpusTheme.sheetTarget { return x < (from + to) / 2 ? .start : .end }
        return abs(x - from) <= 24 ? .start : .end
    }

    func reach(_ edge: OpusTrimEdge, start: Double, end: Double) -> CGFloat {
        let from = middle(.start, start), to = middle(.end, end)
        let apart = OpusTheme.sheetTarget
        guard to - from < apart else { return edge == .start ? from : to }
        return (from + to + (edge == .start ? -apart : apart)) / 2
    }

    func limited(_ time: Double, _ edge: OpusTrimEdge, start: Double, end: Double) -> Double {
        let gap = min(0.02, duration)
        return edge == .start ? min(max(0, time), max(0, end - gap)) : min(max(min(duration, start + gap), time), duration)
    }
}

struct OpusTouch: UIGestureRecognizerRepresentable {
    enum Phase: Sendable { case down, move, up, cancel }
    let action: @MainActor (Phase, CGPoint) -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let recognizer = UILongPressGestureRecognizer()
        recognizer.minimumPressDuration = 0
        recognizer.allowableMovement = .greatestFiniteMagnitude
        return recognizer
    }

    func handleUIGestureRecognizerAction(_ recognizer: UILongPressGestureRecognizer, context: Context) {
        let point = context.converter.localLocation
        switch recognizer.state {
        case .began: action(.down, point)
        case .changed: action(.move, point)
        case .ended: action(.up, point)
        case .cancelled, .failed: action(.cancel, point)
        default: break
        }
    }
}

@MainActor
final class OpusHandleMotion {
    struct Pose: Equatable {
        var grown = 0.0, light = 0.0
    }

    private var last: Date?
    private var poses: [OpusTrimEdge?: Pose] = [:]

    func poses(at now: Date, held: OpusTrimEdge??, isStill: Bool) -> [OpusTrimEdge?: Pose] {
        let passed = min(max(0, now.timeIntervalSince(last ?? now)), 0.1)
        last = now
        for edge in [OpusTrimEdge.start, .end, nil] {
            var pose = poses[edge] ?? Pose()
            if held == .some(edge) {
                pose.grown = isStill ? 1 : min(1, pose.grown + passed / 0.05)
                pose.light = min(1, pose.light + passed / 0.05)
            } else {
                pose.grown = isStill ? 0 : max(0, pose.grown - passed / 0.09)
                pose.light = held == nil ? max(0, pose.light - passed / 0.13) : 0
            }
            poses[edge] = pose
        }
        return poses.mapValues { Pose(grown: Self.eased($0.grown), light: Self.eased($0.light)) }
    }

    func rest() { last = nil }

    private static func eased(_ x: Double) -> Double { x * x * (3 - 2 * x) }
}

struct OpusTrimSheet: View {
    let store: ControlStore

    private struct Hand: Equatable {
        var edge: OpusTrimEdge?
        var time: Double
        var offset: Double = 0
        var isDown = true
    }

    private static let margin = OpusSheet<EmptyView>.margin

    @State private var hand: Hand?
    @State private var pressed: String?
    @State private var width: CGFloat = 390
    @State private var hasTyped = false
    @State private var motion = OpusHandleMotion()
    @State private var isMoving = false
    @State private var resting: Task<Void, Never>?
    @State private var opened: (start: Double, end: Double)?
    @ScaledMetric(relativeTo: .largeTitle) private var largest: CGFloat = 36
    @ScaledMetric(relativeTo: .largeTitle) private var playSize: CGFloat = 34
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.legibilityWeight) private var legibilityWeight
    @Environment(\.verticalSizeClass) private var verticalSizeClass

    private var duration: Double { store.control("trim.end")?.max ?? store.state.document.duration ?? 0 }
    private var line: OpusTrimLine { OpusTrimLine(duration: duration, width: width) }
    private var isPlaying: Bool { store.boolValue(for: "trim.play") }
    private var isBold: Bool { contrast == .increased || legibilityWeight == .bold }
    private func room(_ points: CGFloat) -> CGFloat { verticalSizeClass == .compact ? 0 : points }
    private var stroke: CGFloat { isBold ? 3 : 1.5 }

    private func time(_ edge: OpusTrimEdge) -> Double {
        if let hand, hand.edge == edge { return hand.time }
        return store.doubleValue(for: edge.control)
    }

    private var playhead: Double {
        let position: Double
        switch hand {
        case let hand? where hand.edge == .start: position = hand.time
        case let hand? where hand.edge == .end: position = hand.time - 2
        case let hand?: position = hand.time
        case nil: position = store.doubleValue(for: "trim.position")
        }
        return min(max(position, time(.start)), max(time(.start), time(.end)))
    }

    private var isHeld: Bool { hand?.isDown == true }

    private func isHeld(_ edge: OpusTrimEdge?) -> Bool { isHeld && hand?.edge == edge }

    var body: some View {
        OpusSheet(title: "Trim", id: "opus.trim", cancel: undo) {
            TimelineView(.animation(paused: !isMoving)) { frame in rows(poses(at: frame.date)) }
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        }
        .dynamicTypeSize(...DynamicTypeSize.accessibility2)
        .onChange(of: isHeld) { move() }
        .sensoryFeedback(trigger: hand?.isDown) { _, down in down == true ? .impact(flexibility: .soft) : nil }
        .sensoryFeedback(trigger: hand?.time) { old, new in knock(from: old, to: new) }
        .onAppear { opened = opened ?? (time(.start), time(.end)) }
        .onDisappear { store.trigger("trim.play", value: .bool(false)) }
    }

    private func poses(at now: Date) -> [OpusTrimEdge?: OpusHandleMotion.Pose] {
        let held: OpusTrimEdge?? = isHeld ? .some(hand?.edge) : nil
        if isMoving { return motion.poses(at: now, held: held, isStill: reduceMotion) }
        return held.map { [$0: .init(grown: 1, light: 1)] } ?? [:]
    }

    private func undo() {
        guard let opened, opened != (time(.start), time(.end)) else { return }
        store.trigger("trim.start", value: .number(0))
        store.trigger("trim.end", value: .number(opened.end))
        store.trigger("trim.start", value: .number(opened.start))
    }

    private func rows(_ poses: [OpusTrimEdge?: OpusHandleMotion.Pose]) -> some View {
        VStack(spacing: 0) {
            times
            steps
            seekLine(poses[nil] ?? .init())
            Text(OpusFormat.trimTime(playhead, of: duration))
                .font(.footnote.monospacedDigit())
                .foregroundStyle(.white.opacity(isBold ? 0.8 : 0.42))
                .padding(.vertical, -2)
                .accessibilityLabel("Playback Position")
                .accessibilityValue(OpusFormat.trimTime(playhead, of: duration))
                .accessibilityIdentifier("opus.trimCurrent")
            trimLine(poses)
            transport
            if hasTyped, let error = store.state.trimStatus, !error.isEmpty {
                Text(error)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, Self.margin)
                    .padding(.top, 12)
                    .accessibilityIdentifier("opus.trimStatus")
            }
        }
    }

    private func knock(from old: Double?, to new: Double?) -> SensoryFeedback? {
        guard let edge = hand?.edge, let old, let new, old != new else { return nil }
        let limits: [Double] = edge == .start ? [0, max(0, time(.end) - 0.02)] : [duration, time(.start) + 0.02]
        return limits.contains { abs($0 - new) < 0.0005 } ? .impact(flexibility: .soft) : nil
    }

    private func move() {
        resting?.cancel()
        if !isMoving { motion.rest() }
        isMoving = true
        resting = Task {
            guard (try? await Task.sleep(for: .milliseconds(200))) != nil else { return }
            isMoving = false
        }
    }


    private var times: some View {
        let half = (width - Self.margin * 2 - 12) / 2
        let size = min(largest, half / OpusFormat.trimTimeWidth(of: duration)).rounded(.down)
        return HStack(spacing: 12) {
            ForEach([OpusTrimEdge.start, .end], id: \.self) { edge in
                OpusTrimTime(
                    edge: edge, text: OpusFormat.trimTime(time(edge), of: duration),
                    font: .system(size: size, weight: isBold ? .regular : .thin).monospacedDigit()
                ) { typed in
                    hasTyped = true
                    store.trigger(edge.control, value: .string(typed))
                }
            }
        }
        .frame(minHeight: 48)
        .padding(.horizontal, Self.margin)
        .padding(.top, room(12))
    }

    private var steps: some View {
        let step = store.control("trim.step")
        let label = step.flatMap { step in store.options(for: step).first { $0.id == store.stringValue(for: step.id) }?.label } ?? "1 s"
        return HStack(spacing: 0) {
            hold("minus", "Move Start Earlier", "trim.nudgeHold", "start:-1", id: "trim.start.minus", .leading)
            hold("plus", "Move Start Later", "trim.nudgeHold", "start:1", id: "trim.start.plus", .leading)
            Button { store.trigger("trim.step", value: .string("next")) } label: {
                Text(label)
                    .font(.title3.monospacedDigit())
                    .lineLimit(1)
                    .minimumScaleFactor(0.6)
                    .frame(maxWidth: .infinity, minHeight: 48)
                    .contentShape(.rect)
            }
            .buttonStyle(.plain)
            .sensoryFeedback(.selection, trigger: label)
            .accessibilityLabel("Trim Step")
            .accessibilityValue(label)
            .accessibilityIdentifier("control.trim.step")
            hold("minus", "Move End Earlier", "trim.nudgeHold", "end:-1", id: "trim.end.minus", .trailing)
            hold("plus", "Move End Later", "trim.nudgeHold", "end:1", id: "trim.end.plus", .trailing)
        }
        .padding(.horizontal, Self.margin)
        .padding(.top, room(1))
    }


    private func seekLine(_ pose: OpusHandleMotion.Pose) -> some View {
        ZStack {
            rail
            handle(nil, pose)
            adjustable("Playback Position", playhead, id: "trim.position", at: line.x(playhead)) { store.trigger("trim.scan", value: .string("step:\($0)")) }
        }
        .frame(height: 56)
        .contentShape(.rect)
        .gesture(OpusTouch { phase, point in
            touch(phase, edge: nil, at: min(max(line.time(point.x), time(.start)), time(.end)))
        })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.seekRail")
        .padding(.top, room(2))
    }

    private func trimLine(_ poses: [OpusTrimEdge?: OpusHandleMotion.Pose]) -> some View {
        ZStack {
            rail
            ForEach([OpusTrimEdge.start, .end], id: \.self) { handle($0, poses[$0] ?? .init()) }
            ForEach([OpusTrimEdge.start, .end], id: \.self) { edge in
                adjustable(edge.label, time(edge), id: edge.control, at: line.reach(edge, start: time(.start), end: time(.end))) { store.trigger("trim.nudge", value: .string("\(edge.rawValue):\($0)")) }
            }
        }
        .frame(height: 56)
        .contentShape(.rect)
        .gesture(OpusTouch { phase, point in
            if phase == .down {
                guard let edge = line.edge(at: point.x, start: time(.start), end: time(.end)) else { return }
                touch(.down, edge: edge, at: time(edge), offset: time(edge) - line.time(point.x))
            } else if let hand, hand.isDown, let edge = hand.edge {
                touch(phase, edge: edge, at: line.limited(line.time(point.x) + hand.offset, edge, start: time(.start), end: time(.end)))
            }
        })
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.trimRail")
    }

    @ViewBuilder private func handle(_ edge: OpusTrimEdge?, _ pose: OpusHandleMotion.Pose) -> some View {
        let size = edge == nil ? CGSize(width: 28 + 4 * pose.grown, height: 28 + 4 * pose.grown)
            : CGSize(width: OpusTrimLine.handle + 3 * pose.grown, height: 46 + 3 * pose.grown)
        let cut = line.x(edge.map(time) ?? playhead)
        let middle = CGPoint(x: edge == nil ? cut : cut + (edge == .start ? -size.width : size.width) / 2, y: 28)
        Group {
            if reduceTransparency {
                Capsule().fill(isHeld(edge) ? OpusTheme.accent : Color(white: 0.35))
                    .frame(width: size.width, height: size.height)
                    .position(middle)
            } else {
                let from = line.x(time(.start))
                let around = OpusHandleLight.Scene.around(
                    middle, size, on: pose.light, rail: line.x(0)...line.x(duration), kept: from...max(from, line.x(time(.end))), sheet: width)
                OpusHandleLight(scene: around.scene)
                    .frame(width: OpusHandleLight.side, height: OpusHandleLight.side)
                    .position(around.center)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    private var rail: some View {
        let from = line.x(time(.start)), to = line.x(time(.end)), whole = line.x(duration)
        return ZStack {
            Capsule().fill(.white.opacity(isBold ? 0.3 : 0.09))
                .frame(width: max(0, whole - OpusTrimLine.inset), height: stroke)
                .position(x: (OpusTrimLine.inset + whole) / 2, y: 28)
            Capsule().fill(.white)
                .frame(width: max(0, to - from), height: stroke)
                .position(x: (from + to) / 2, y: 28)
        }
        .accessibilityHidden(true)
    }

    private func touch(_ phase: OpusTouch.Phase, edge: OpusTrimEdge?, at time: Double, offset: Double = 0) {
        let control = edge?.control ?? "trim.position"
        switch phase {
        case .down:
            hand = Hand(edge: edge, time: time, offset: offset)
            store.trigger(control, value: .string("dragStart:\(time)"))
        case .move:
            guard let last = hand, last.isDown, last.time != time else { return }
            hand?.time = time
            store.trigger(control, value: .string("dragMove:\(time)"))
        case .up, .cancel:
            guard hand?.isDown == true else { return }
            hand?.isDown = false
            Task {
                _ = await store.invoke(control, value: .string(phase == .up ? "dragEnd:\(time)" : "dragCancel"))
                try? await Task.sleep(for: .milliseconds(100))
                if hand?.isDown == false { hand = nil }
            }
        }
    }

    private func adjustable(_ label: String, _ value: Double, id: String, at x: CGFloat,
                            step: @escaping @MainActor (Int) -> Void) -> some View {
        Color.clear
            .frame(width: OpusTheme.sheetTarget, height: OpusTheme.sheetTarget)
            .contentShape(.accessibility, .rect)
            .accessibilityElement()
            .accessibilityLabel(label)
            .accessibilityValue(OpusFormat.trimTime(value, of: duration))
            .accessibilityAdjustableAction { step($0 == .increment ? 1 : -1) }
            .accessibilityIdentifier("control.\(id)")
            .focusable()
            .onKeyPress(keys: [.leftArrow, .rightArrow, .upArrow, .downArrow]) { press in
                let forward = press.key == .rightArrow || press.key == .upArrow
                step((forward ? 1 : -1) * (press.modifiers.contains(.shift) ? 5 : 1))
                return .handled
            }
            .onKeyPress(keys: [.home, .end]) { press in
                store.trigger(id, value: .number(press.key == .home ? 0 : duration))
                return .handled
            }
            .position(x: x, y: 28)
            .allowsHitTesting(false)
    }


    private var transport: some View {
        HStack(spacing: 0) {
            hold("backward", "Back", "trim.scan", "-1", id: "trim.rewind")
            Button { store.trigger("trim.play", value: .bool(!isPlaying)) } label: {
                Image(systemName: isPlaying ? "pause" : "play")
                    .font(.system(size: min(playSize, 44), weight: isBold ? .semibold : .light))
            }
            .buttonStyle(OpusRoundStyle(size: 78))
            .keyboardShortcut(.space, modifiers: [])
            .accessibilityLabel(isPlaying ? "Pause" : "Play")
            .accessibilityIdentifier("control.trim.play")
            hold("forward", "Forward", "trim.scan", "1", id: "trim.forward")
        }
        .padding(.top, room(12))
    }

    private func hold(_ symbol: String, _ label: String, _ control: String, _ spec: String, id: String,
                      _ alignment: Alignment = .center) -> some View {
        let isDown = pressed == spec
        let scans = control == "trim.scan" && String(store.state.scanDirection ?? 0) == spec
        return Image(systemName: symbol)
            .symbolVariant(scans ? .fill : .none)
            .font(control == "trim.scan" ? .title2 : .title3)
            .fontWeight(isBold ? .semibold : .light)
            .dynamicTypeSize(...DynamicTypeSize.xxLarge)
            .frame(width: 46, height: 46)
            .background(OpusRound(isDown: isDown))
            .frame(minWidth: OpusTheme.sheetTarget, maxWidth: control == "trim.scan" ? 90 : 62, minHeight: OpusTheme.sheetTarget, alignment: alignment)
            .contentShape(.rect)
            .hoverEffect()
            .gesture(OpusTouch { phase, _ in
                switch phase {
                case .down:
                    guard pressed == nil else { return }
                    pressed = spec
                    store.trigger(control, value: .string("down:\(spec)"))
                case .move: break
                case .up, .cancel:
                    guard pressed == spec else { return }
                    pressed = nil
                    store.trigger(control, value: .string("\(phase == .up ? "up" : "cancel"):\(spec)"))
                }
            })
            .sensoryFeedback(.impact(weight: .light), trigger: isDown) { _, down in down }
            .accessibilityElement()
            .accessibilityLabel(label)
            .accessibilityAddTraits(.isButton)
            .accessibilityAction {
                store.trigger(control == "trim.scan" ? control : "trim.nudge", value: .string(control == "trim.scan" ? "step:\(spec)" : spec))
            }
            .accessibilityIdentifier("control.\(id)")
    }
}

private struct OpusTrimTime: View {
    let edge: OpusTrimEdge
    let text: String
    let font: Font
    let commit: @MainActor (String) -> Void

    @State private var typed: String?
    @State private var selection: TextSelection?
    @FocusState private var isTyping: Bool

    var body: some View {
        TextField(text: Binding(get: { typed ?? text }, set: { typed = $0 }), selection: $selection) { Text(edge.label) }
            .foregroundStyle(isTyping ? Color.primary : .clear)
            .multilineTextAlignment(edge == .start ? .leading : .trailing)
            .keyboardType(.numbersAndPunctuation)
            .submitLabel(.done)
            .autocorrectionDisabled()
            .textInputAutocapitalization(.never)
            .focused($isTyping)
            .overlay(alignment: edge.alignment) {
                Text(text)
                    .opacity(isTyping ? 0 : 1)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
            }
            .font(font)
            .lineLimit(1)
            .frame(maxWidth: .infinity, minHeight: 48)
            .contentShape(.rect)
            .onTapGesture { isTyping = true }
            .onChange(of: isTyping) { _, typing in
                if typing { selection = TextSelection(range: text.startIndex..<text.endIndex) } else { finish() }
            }
            .onDisappear(perform: finish)
            .accessibilityIdentifier("control.\(edge.control).input")
    }

    private func finish() {
        guard let entry = typed?.trimmingCharacters(in: .whitespaces) else { return }
        typed = nil
        if entry != text { commit(entry) }
    }
}
