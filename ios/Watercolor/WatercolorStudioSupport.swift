// SPDX-License-Identifier: AGPL-3.0-only
import Darwin
import Foundation
import UIKit
import UIKit.UIGestureRecognizerSubclass

struct WatercolorFeatureSwitches: Equatable, Sendable {
    static let hoverBrushRingKey = "app.watercolor.switch.hoverBrushRing"
    static let squeezeQuickStripKey = "app.watercolor.switch.squeezeQuickStrip"
    static let autoHideHomeIndicatorKey = "app.watercolor.switch.autoHideHomeIndicator"
    static let nativeInterfaceKey = "app.watercolor.switch.nativeInterface"

    var hoverBrushRing: Bool
    var squeezeQuickStrip: Bool
    var autoHideHomeIndicator: Bool
    var nativeInterface: Bool

    static var studioAvailableHere: Bool {
        !ProcessInfo.processInfo.isiOSAppOnMac
    }

    init(
        defaults: UserDefaults = .standard,
        arguments: [String] = ProcessInfo.processInfo.arguments,
        studioAvailable: Bool = WatercolorFeatureSwitches.studioAvailableHere
    ) {
        #if DEBUG
        self.hoverBrushRing = defaults.bool(forKey: Self.hoverBrushRingKey) ||
            arguments.contains("-WatercolorSwitchHoverBrushRing")
        self.squeezeQuickStrip = defaults.bool(forKey: Self.squeezeQuickStripKey) ||
            arguments.contains("-WatercolorSwitchSqueezeQuickStrip")
        self.autoHideHomeIndicator = defaults.bool(forKey: Self.autoHideHomeIndicatorKey) ||
            arguments.contains("-WatercolorSwitchAutoHideHomeIndicator")
        if arguments.contains("-WatercolorSwitchNativeInterfaceOff") {
            self.nativeInterface = false
        } else if arguments.contains("-WatercolorSwitchNativeInterface") {
            self.nativeInterface = true
        } else if defaults.object(forKey: Self.nativeInterfaceKey) != nil {
            self.nativeInterface = defaults.bool(forKey: Self.nativeInterfaceKey)
        } else {
            self.nativeInterface = studioAvailable
        }
        #else
        self.hoverBrushRing = false
        self.squeezeQuickStrip = false
        self.autoHideHomeIndicator = false
        self.nativeInterface = studioAvailable
        #endif
    }

    func dictionary() -> [String: Bool] {
        [
            "hoverBrushRing": hoverBrushRing,
            "squeezeQuickStrip": squeezeQuickStrip,
            "autoHideHomeIndicator": autoHideHomeIndicator,
            "nativeInterface": nativeInterface,
        ]
    }
}

enum PencilInputPolicy {
    enum ResolvedPencilAction: String, Equatable, Sendable {
        case ignore
        case switchEraser
        case switchPrevious
        case toggleColorPalette
        case toggleBrushAttributes
        case showContextualPalette
    }

    static let palmMajorRadiusThreshold: CGFloat = 42.0
    static let phonePalmMajorRadiusThreshold: CGFloat = 42.0

    struct PencilTouchSample: Equatable {
        let x: Double
        let y: Double
        let pressure: Double
        let altitudeAngle: Double
        let azimuthAngle: Double
        let tiltX: Double
        let tiltY: Double
        let rollAngle: Double
        let twist: Int
        let timestamp: TimeInterval

        func dictionary() -> [String: Any] {
            [
                "x": x,
                "y": y,
                "pressure": pressure,
                "altitudeAngle": altitudeAngle,
                "azimuthAngle": azimuthAngle,
                "tiltX": tiltX,
                "tiltY": tiltY,
                "rollAngle": rollAngle,
                "twist": twist,
                "timestamp": timestamp,
            ]
        }
    }

    static func normalizedPressure(force: CGFloat, maximumPossibleForce: CGFloat) -> Double {
        let rawForce = Double(force)
        let rawMax = Double(maximumPossibleForce)
        guard rawForce.isFinite, rawMax.isFinite, rawMax > 0 else { return 0.5 }
        return min(1.0, max(0.0, rawForce / rawMax))
    }

    static func tiltDegrees(altitudeAngle: CGFloat, azimuthAngle: CGFloat) -> (tiltX: Double, tiltY: Double) {
        let alt = Double(altitudeAngle)
        let az = Double(azimuthAngle)
        guard alt.isFinite, az.isFinite else { return (0, 0) }
        let clampedAlt = min(Double.pi / 2.0, max(0.0, alt))
        if clampedAlt >= (Double.pi / 2.0) - 1e-6 {
            return (0, 0)
        }
        let tanAlt = Darwin.tan(clampedAlt)
        guard tanAlt > 1e-6 else {
            let signX = Darwin.cos(az) >= 0 ? 90.0 : -90.0
            let signY = Darwin.sin(az) >= 0 ? 90.0 : -90.0
            return (signX, signY)
        }
        let tx = Darwin.atan(Darwin.cos(az) / tanAlt) * 180.0 / Double.pi
        let ty = Darwin.atan(Darwin.sin(az) / tanAlt) * 180.0 / Double.pi
        return (
            min(90.0, max(-90.0, (tx * 100.0).rounded() / 100.0)),
            min(90.0, max(-90.0, (ty * 100.0).rounded() / 100.0))
        )
    }

    static func makeTouchSample(from touch: UITouch, in view: UIView?) -> PencilTouchSample {
        let loc = view != nil ? touch.location(in: view) : .zero
        let altitude = touch.altitudeAngle
        let azimuth = view != nil ? touch.azimuthAngle(in: view) : 0
        let roll = touch.rollAngle
        let tilt = tiltDegrees(altitudeAngle: altitude, azimuthAngle: azimuth)
        return PencilTouchSample(
            x: Double(loc.x),
            y: Double(loc.y),
            pressure: normalizedPressure(force: touch.force, maximumPossibleForce: touch.maximumPossibleForce),
            altitudeAngle: Double(altitude),
            azimuthAngle: Double(azimuth),
            tiltX: tilt.tiltX,
            tiltY: tilt.tiltY,
            rollAngle: Double(roll),
            twist: twistDegrees(fromRollAngleRadians: roll),
            timestamp: touch.timestamp
        )
    }

    static func twistDegrees(fromRollAngleRadians rollAngle: CGFloat) -> Int {
        let raw = Double(rollAngle)
        guard raw.isFinite else { return 0 }
        let degrees = Int((raw * 180.0 / Double.pi).rounded())
        return ((degrees % 360) + 360) % 360
    }

    static func resolveAction(for preferred: UIPencilPreferredAction) -> ResolvedPencilAction {
        switch preferred {
        case .ignore:
            return .ignore
        case .switchEraser:
            return .switchEraser
        case .switchPrevious:
            return .switchPrevious
        case .showColorPalette:
            return .toggleColorPalette
        case .showInkAttributes:
            return .toggleBrushAttributes
        case .showContextualPalette:
            return .showContextualPalette
        case .runSystemShortcut:
            return .ignore
        @unknown default:
            return .switchEraser
        }
    }

    static func shouldSuppressDirectTouchOnCanvas(
        isPad: Bool,
        prefersPencilOnly: Bool,
        activePencilTouchCount: Int,
        isPencilHovering: Bool,
        majorRadius: CGFloat,
        simultaneousDirectTouchCount: Int,
        uiTestMode: Bool
    ) -> Bool {
        if activePencilTouchCount > 0 {
            return true
        }
        if isPad && isPencilHovering {
            return true
        }
        if simultaneousDirectTouchCount >= 2 {
            return false
        }
        if !isPad {
            return majorRadius >= phonePalmMajorRadiusThreshold
        }
        if majorRadius >= palmMajorRadiusThreshold {
            return true
        }
        if prefersPencilOnly && !uiTestMode {
            return true
        }
        return false
    }
}

@MainActor
final class PencilTouchObserverGestureRecognizer: UIGestureRecognizer, UIGestureRecognizerDelegate {
    struct TouchTelemetry {
        let activePencilCount: Int
        let activeDirectCount: Int
        let maxDirectMajorRadius: CGFloat
        let pencilLocation: CGPoint?
        let rollAngle: CGFloat
        let altitudeAngle: CGFloat
        let azimuthAngle: CGFloat
        let normalizedForce: Double
        let timestamp: TimeInterval
        let coalescedSamples: [PencilInputPolicy.PencilTouchSample]
        let predictedSamples: [PencilInputPolicy.PencilTouchSample]
    }

    var onTelemetryChanged: ((TouchTelemetry) -> Void)?

    private var activePencilTouches = Set<UITouch>()
    private var activeDirectTouches = Set<UITouch>()

    var hasActiveTouches: Bool {
        !activePencilTouches.isEmpty || !activeDirectTouches.isEmpty
    }

    var activePencilTouchCount: Int {
        activePencilTouches.count
    }

    init() {
        super.init(target: nil, action: nil)
        cancelsTouchesInView = false
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        requiresExclusiveTouchType = false
        allowedTouchTypes = [
            NSNumber(value: UITouch.TouchType.pencil.rawValue),
            NSNumber(value: UITouch.TouchType.direct.rawValue),
        ]
        delegate = self
    }

    override func canPrevent(_ preventedGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    override func canBePrevented(by preventingGestureRecognizer: UIGestureRecognizer) -> Bool {
        false
    }

    private func pruneEndedOrCancelledTouches() {
        activePencilTouches = activePencilTouches.filter { $0.phase != .ended && $0.phase != .cancelled }
        activeDirectTouches = activeDirectTouches.filter { $0.phase != .ended && $0.phase != .cancelled }
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesBegan(touches, with: event)
        pruneEndedOrCancelledTouches()
        for touch in touches {
            if touch.type == .pencil {
                activePencilTouches.insert(touch)
            } else if touch.type == .direct {
                activeDirectTouches.insert(touch)
            }
        }
        emitTelemetry(event: event)
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        pruneEndedOrCancelledTouches()
        emitTelemetry(event: event)
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        for touch in touches {
            activePencilTouches.remove(touch)
            activeDirectTouches.remove(touch)
        }
        pruneEndedOrCancelledTouches()
        emitTelemetry(event: nil)
        if activePencilTouches.isEmpty && activeDirectTouches.isEmpty {
            state = .failed
        }
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesCancelled(touches, with: event)
        for touch in touches {
            activePencilTouches.remove(touch)
            activeDirectTouches.remove(touch)
        }
        pruneEndedOrCancelledTouches()
        emitTelemetry(event: nil)
        if activePencilTouches.isEmpty && activeDirectTouches.isEmpty {
            state = .failed
        }
    }

    override func reset() {
        super.reset()
        activePencilTouches.removeAll()
        activeDirectTouches.removeAll()
        emitTelemetry(event: nil)
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        true
    }

    private func emitTelemetry(event: UIEvent?) {
        let primaryPencil = activePencilTouches.first
        let loc = primaryPencil.flatMap { view != nil ? $0.location(in: view) : nil }
        let roll = primaryPencil?.rollAngle ?? 0
        let altitude = primaryPencil?.altitudeAngle ?? (.pi / 2)
        let azimuth = primaryPencil.flatMap { view != nil ? $0.azimuthAngle(in: view) : nil } ?? 0
        let normForce = primaryPencil.map {
            PencilInputPolicy.normalizedPressure(force: $0.force, maximumPossibleForce: $0.maximumPossibleForce)
        } ?? 0
        let stamp = primaryPencil?.timestamp ?? 0
        let maxRadius = activeDirectTouches.map(\.majorRadius).max() ?? 0

        var coalesced: [PencilInputPolicy.PencilTouchSample] = []
        var predicted: [PencilInputPolicy.PencilTouchSample] = []
        if let primaryPencil, let event {
            let rawCoalesced = event.coalescedTouches(for: primaryPencil) ?? [primaryPencil]
            coalesced = rawCoalesced.map { PencilInputPolicy.makeTouchSample(from: $0, in: view) }
            let rawPredicted = event.predictedTouches(for: primaryPencil) ?? []
            predicted = rawPredicted.map { PencilInputPolicy.makeTouchSample(from: $0, in: view) }
        }

        onTelemetryChanged?(TouchTelemetry(
            activePencilCount: activePencilTouches.count,
            activeDirectCount: activeDirectTouches.count,
            maxDirectMajorRadius: maxRadius,
            pencilLocation: loc,
            rollAngle: roll,
            altitudeAngle: altitude,
            azimuthAngle: azimuth,
            normalizedForce: normForce,
            timestamp: stamp,
            coalescedSamples: coalesced,
            predictedSamples: predicted
        ))
    }
}

@MainActor
final class WatercolorHaptics {
    private weak var hostView: UIView?
    private var canvasGenerator: UICanvasFeedbackGenerator?
    private var selectionGenerator: UISelectionFeedbackGenerator?
    private var notificationGenerator: UINotificationFeedbackGenerator?

    private(set) var eventCount: Int = 0
    private(set) var lastEventKind: String = ""

    func attach(to view: UIView) {
        hostView = view
        let canvas = UICanvasFeedbackGenerator(view: view)
        let selection = UISelectionFeedbackGenerator(view: view)
        let notification = UINotificationFeedbackGenerator(view: view)
        canvas.prepare()
        selection.prepare()
        notification.prepare()
        canvasGenerator = canvas
        selectionGenerator = selection
        notificationGenerator = notification
    }

    func canvasAlignment(at point: CGPoint) {
        eventCount += 1
        lastEventKind = "alignment"
        canvasGenerator?.alignmentOccurred(at: point)
    }

    func canvasPathCompleted(at point: CGPoint) {
        eventCount += 1
        lastEventKind = "pathCompleted"
        canvasGenerator?.pathCompleted(at: point)
    }

    func toolSwitched() {
        eventCount += 1
        lastEventKind = "selection"
        selectionGenerator?.selectionChanged()
        selectionGenerator?.prepare()
    }

    func notifySuccess() {
        eventCount += 1
        lastEventKind = "success"
        notificationGenerator?.notificationOccurred(.success)
        notificationGenerator?.prepare()
    }

    func notifyWarning() {
        eventCount += 1
        lastEventKind = "warning"
        notificationGenerator?.notificationOccurred(.warning)
        notificationGenerator?.prepare()
    }
}

final class PencilHoverRingView: UIView {
    private let ringLayer = CAShapeLayer()
    private let tickLayer = CAShapeLayer()

    override init(frame: CGRect) {
        super.init(frame: frame)
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        backgroundColor = .clear
        isHidden = true

        ringLayer.fillColor = UIColor.clear.cgColor
        ringLayer.lineWidth = 1.25
        tickLayer.fillColor = UIColor.clear.cgColor
        tickLayer.lineWidth = 1.25
        layer.addSublayer(ringLayer)
        layer.addSublayer(tickLayer)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("PencilHoverRingView is created programmatically")
    }

    func update(location: CGPoint, zOffset: CGFloat, rollAngle: CGFloat, isDark: Bool, brushSizeUI: Double? = nil) {
        let clampedZ = min(max(zOffset, 0), 1)
        let sizedRadius: CGFloat = {
            guard let ui = brushSizeUI, ui.isFinite else { return 13.0 }
            let clamped = min(max(ui, 0), 100)
            let scaled = 18.0 * Darwin.pow(3.0, (clamped / 100.0) - 0.5)
            return CGFloat(min(max(scaled, 6.0), 72.0))
        }()
        let baseRadius: CGFloat = sizedRadius + clampedZ * 6.0
        let diameter = baseRadius * 2.0
        bounds = CGRect(x: 0, y: 0, width: diameter + 12, height: diameter + 12)
        center = location

        let c = CGPoint(x: bounds.midX, y: bounds.midY)
        let circlePath = UIBezierPath(arcCenter: c, radius: baseRadius, startAngle: 0, endAngle: .pi * 2, clockwise: true)
        ringLayer.path = circlePath.cgPath

        let cosRoll = CGFloat(Darwin.cos(Double(rollAngle)))
        let sinRoll = CGFloat(Darwin.sin(Double(rollAngle)))
        let tickPath = UIBezierPath()
        let inner = baseRadius - 3.5
        let outer = baseRadius + 3.5
        tickPath.move(to: CGPoint(x: c.x + cosRoll * inner, y: c.y + sinRoll * inner))
        tickPath.addLine(to: CGPoint(x: c.x + cosRoll * outer, y: c.y + sinRoll * outer))
        tickLayer.path = tickPath.cgPath

        let alpha = max(0.22, 0.62 - clampedZ * 0.35)
        let stroke = isDark
            ? UIColor(white: 0.96, alpha: alpha).cgColor
            : UIColor(white: 0.08, alpha: alpha).cgColor
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        ringLayer.strokeColor = stroke
        tickLayer.strokeColor = stroke
        CATransaction.commit()
        isHidden = false
    }

    func hideRing() {
        isHidden = true
    }
}

final class PencilSqueezeStripView: UIView {
    var onSelectAction: ((String) -> Void)?

    private let stackView = UIStackView()
    private var actionButtons: [UIButton] = []

    override init(frame: CGRect) {
        super.init(frame: frame)
        isHidden = true
        accessibilityViewIsModal = false
        layer.borderWidth = 1.0

        stackView.axis = .horizontal
        stackView.distribution = .fillEqually
        stackView.spacing = 1
        stackView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(stackView)

        NSLayoutConstraint.activate([
            stackView.leadingAnchor.constraint(equalTo: leadingAnchor),
            stackView.trailingAnchor.constraint(equalTo: trailingAnchor),
            stackView.topAnchor.constraint(equalTo: topAnchor),
            stackView.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])

        let items: [(title: String, action: String, label: String, hint: String)] = [
            ("BRUSH", "brush", "Brush", "Switches to the active watercolor brush"),
            ("ERASE", "eraser", "Eraser", "Switches between brush and eraser"),
            ("UNDO", "undo", "Undo", "Undoes the previous stroke"),
            ("PIGMENT", "pigment", "Pigments", "Opens or closes the pigment bar"),
        ]
        for (index, item) in items.enumerated() {
            let button = UIButton(type: .system)
            button.tag = index
            button.setTitle(item.title, for: .normal)
            let baseFont = UIFont.monospacedSystemFont(ofSize: 11, weight: .medium)
            button.titleLabel?.font = UIFontMetrics(forTextStyle: .caption2).scaledFont(for: baseFont, maximumPointSize: 18)
            button.titleLabel?.adjustsFontForContentSizeCategory = true
            button.titleLabel?.adjustsFontSizeToFitWidth = true
            button.titleLabel?.minimumScaleFactor = 0.75
            button.isPointerInteractionEnabled = true
            button.accessibilityIdentifier = "watercolor-squeeze-\(item.action)"
            button.accessibilityLabel = item.label
            button.accessibilityHint = item.hint
            button.addAction(UIAction { [weak self] _ in
                self?.dismissStrip()
                self?.onSelectAction?(item.action)
            }, for: .touchUpInside)
            actionButtons.append(button)
            stackView.addArrangedSubview(button)
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("PencilSqueezeStripView is created programmatically")
    }

    func present(near point: CGPoint, in bounds: CGRect, safeArea: UIEdgeInsets, isDark: Bool) {
        let stripWidth: CGFloat = 264
        let stripHeight: CGFloat = 44
        let minX = safeArea.left + 12
        let maxX = max(minX, bounds.width - safeArea.right - stripWidth - 12)
        let minY = safeArea.top + 56
        let maxY = max(minY, bounds.height - safeArea.bottom - stripHeight - 12)

        let originX = min(max(point.x - stripWidth * 0.5, minX), maxX)
        let preferredAbove = point.y - stripHeight - 18
        let originY = preferredAbove >= minY ? preferredAbove : min(point.y + 18, maxY)

        frame = CGRect(x: originX, y: originY, width: stripWidth, height: stripHeight)
        let bg = isDark
            ? UIColor(red: 0x1e / 255.0, green: 0x1e / 255.0, blue: 0x20 / 255.0, alpha: 0.96)
            : UIColor(red: 0x14 / 255.0, green: 0x14 / 255.0, blue: 0x15 / 255.0, alpha: 0.96)
        let fg = UIColor(red: 0xfa / 255.0, green: 0xf9 / 255.0, blue: 0xf6 / 255.0, alpha: 1.0)
        backgroundColor = bg
        layer.borderColor = UIColor(white: isDark ? 0.32 : 0.22, alpha: 1.0).cgColor
        for button in actionButtons {
            button.setTitleColor(fg, for: .normal)
            button.backgroundColor = bg
        }

        isHidden = false
        accessibilityViewIsModal = true
        UIAccessibility.post(notification: .layoutChanged, argument: actionButtons.first)
    }

    func dismissStrip() {
        guard !isHidden else { return }
        isHidden = true
        accessibilityViewIsModal = false
    }
}
