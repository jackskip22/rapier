// SPDX-License-Identifier: AGPL-3.0-only
// Native iPad and iPhone studio support for Watercolor: default-off visual feature switches,
// Apple Pencil Pro barrel-roll/hover/action/palm-rejection policy, passive touch telemetry,
// UICanvasFeedbackGenerator haptics, and optional hover-ring / squeeze-strip overlays.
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

    /// WatercolorStudio needs iOS 26 and is laid out for iPhone and iPad. Older systems and the Mac keep the page's toolbar.
    static var studioAvailableHere: Bool {
        guard #available(iOS 26.0, *) else { return false }
        return !ProcessInfo.processInfo.isiOSAppOnMac
    }

    init(
        defaults: UserDefaults = .standard,
        arguments: [String] = ProcessInfo.processInfo.arguments,
        studioAvailable: Bool = WatercolorFeatureSwitches.studioAvailableHere
    ) {
        self.hoverBrushRing = defaults.bool(forKey: Self.hoverBrushRingKey) ||
            arguments.contains("-WatercolorSwitchHoverBrushRing")
        self.squeezeQuickStrip = defaults.bool(forKey: Self.squeezeQuickStripKey) ||
            arguments.contains("-WatercolorSwitchSqueezeQuickStrip")
        self.autoHideHomeIndicator = defaults.bool(forKey: Self.autoHideHomeIndicatorKey) ||
            arguments.contains("-WatercolorSwitchAutoHideHomeIndicator")
        // On wherever the studio exists. Off for one launch: -WatercolorSwitchNativeInterfaceOff. Off until changed: the
        // defaults key set to NO (also as launch arguments: -app.watercolor.switch.nativeInterface NO).
        if arguments.contains("-WatercolorSwitchNativeInterfaceOff") {
            self.nativeInterface = false
        } else if arguments.contains("-WatercolorSwitchNativeInterface") {
            self.nativeInterface = true
        } else if defaults.object(forKey: Self.nativeInterfaceKey) != nil {
            self.nativeInterface = defaults.bool(forKey: Self.nativeInterfaceKey)
        } else {
            self.nativeInterface = studioAvailable
        }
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

    // Resting palms on iPad typically report majorRadius >= 45 pt, while a broad thumb or simulator touch reaches ~37 pt.
    // Whenever Apple Pencil is active or hovering, any direct finger touch is already suppressed unconditionally below.
    static let palmMajorRadiusThreshold: CGFloat = 42.0
    static let phonePalmMajorRadiusThreshold: CGFloat = 42.0

    // Converts UIKit barrel-roll radians into W3C PointerEvent.twist integer degrees (0...359).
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

    // Determines when a direct touch on the painting canvas (not toolbar controls or 2-finger pinch-zoom)
    // should be suppressed so resting palms and iPadOS "Only Draw with Apple Pencil" never leave stray marks.
    static func shouldSuppressDirectTouchOnCanvas(
        isPad: Bool,
        prefersPencilOnly: Bool,
        activePencilTouchCount: Int,
        isPencilHovering: Bool,
        majorRadius: CGFloat,
        simultaneousDirectTouchCount: Int,
        uiTestMode: Bool
    ) -> Bool {
        // Whenever an Apple Pencil is touching or hovering, suppress simultaneous finger or palm touches
        // even when two or more resting-hand contacts land at once.
        if activePencilTouchCount > 0 {
            return true
        }
        if isPad && isPencilHovering {
            return true
        }
        // Two-finger pinch-zoom and pan gestures are allowed when no Apple Pencil is active or hovering.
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
        emitTelemetry()
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesMoved(touches, with: event)
        pruneEndedOrCancelledTouches()
        emitTelemetry()
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        super.touchesEnded(touches, with: event)
        for touch in touches {
            activePencilTouches.remove(touch)
            activeDirectTouches.remove(touch)
        }
        pruneEndedOrCancelledTouches()
        emitTelemetry()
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
        emitTelemetry()
        if activePencilTouches.isEmpty && activeDirectTouches.isEmpty {
            state = .failed
        }
    }

    override func reset() {
        super.reset()
        activePencilTouches.removeAll()
        activeDirectTouches.removeAll()
        emitTelemetry()
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        true
    }

    private func emitTelemetry() {
        let primaryPencil = activePencilTouches.first
        let loc = primaryPencil.flatMap { view != nil ? $0.location(in: view) : nil }
        let roll = primaryPencil?.rollAngle ?? 0
        let altitude = primaryPencil?.altitudeAngle ?? (.pi / 2)
        let azimuth = primaryPencil.flatMap { view != nil ? $0.azimuthAngle(in: view) : nil } ?? 0
        let maxRadius = activeDirectTouches.map(\.majorRadius).max() ?? 0

        onTelemetryChanged?(TouchTelemetry(
            activePencilCount: activePencilTouches.count,
            activeDirectCount: activeDirectTouches.count,
            maxDirectMajorRadius: maxRadius,
            pencilLocation: loc,
            rollAngle: roll,
            altitudeAngle: altitude,
            azimuthAngle: azimuth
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

// Default-off visual indicator (`WatercolorFeatureSwitches.hoverBrushRing == true`):
// shows a monochrome hairline ring and barrel-roll orientation tick under a hovering Apple Pencil on M2+ iPads.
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

// Default-off visual strip (`WatercolorFeatureSwitches.squeezeQuickStrip == true`):
// monochrome Rapier-styled quick-strip anchored beside an Apple Pencil Pro squeeze point.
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
