import SwiftUI
import UIKit
import UIKit.UIGestureRecognizerSubclass

// MARK: - Immediate Touch Gesture Recognizer

/// Delivers frame-zero touch down, move, end and cancellation inside `Form`, `List` or `ScrollView`
/// without `UIScrollView`'s 150 ms touch delay or sheet/scroll pan preemption.
@MainActor
final class OpusImmediateTouchRecognizer: UIGestureRecognizer {
    var shouldAcceptTouchAt: ((CGPoint) -> Bool)?
    var maximumSlopOutsideBounds: CGFloat?

    private weak var activeTouch: UITouch?
    private(set) var currentLocation: CGPoint = .zero

    override init(target: Any?, action: Selector?) {
        super.init(target: target, action: action)
        delaysTouchesBegan = false
        delaysTouchesEnded = false
        cancelsTouchesInView = true
    }

    override func reset() {
        super.reset()
        activeTouch = nil
    }

    override func shouldBeRequiredToFail(by otherGestureRecognizer: UIGestureRecognizer) -> Bool {
        otherGestureRecognizer is UIPanGestureRecognizer
    }

    override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) {
        guard activeTouch == nil, let first = touches.first, let host = view else {
            if activeTouch == nil { state = .failed }
            return
        }
        let point = first.location(in: host)
        if let check = shouldAcceptTouchAt, !check(point) {
            state = .failed
            return
        }
        activeTouch = first
        currentLocation = point
        state = .began
    }

    override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let tracked = activeTouch, touches.contains(tracked), let host = view else { return }
        let point = tracked.location(in: host)
        currentLocation = point
        if let slop = maximumSlopOutsideBounds, !host.bounds.insetBy(dx: -slop, dy: -slop).contains(point) {
            state = .cancelled
            return
        }
        state = .changed
    }

    override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let tracked = activeTouch, touches.contains(tracked), let host = view else { return }
        currentLocation = tracked.location(in: host)
        state = .ended
    }

    override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent) {
        guard let tracked = activeTouch, touches.contains(tracked) else { return }
        state = .cancelled
    }
}

// MARK: - Hold Button (Tap / 220 ms Hold / 340 ms Double-Tap Hold)

struct OpusHoldIconButton: UIViewRepresentable {
    let identifier: String
    let label: String
    let hint: String
    let idleSymbol: String
    let activeSymbol: String
    let pointSize: CGFloat
    let weight: UIImage.SymbolWeight
    let showsPillBackground: Bool
    let isEnabled: Bool
    let isExternallyActive: Bool
    let onBegan: @MainActor () -> Void
    let onEnded: @MainActor () -> Void
    let onCancelled: @MainActor () -> Void
    let onAccessibilityTap: @MainActor () -> Void

    func makeUIView(context: Context) -> OpusHoldButtonUIView {
        let view = OpusHoldButtonUIView()
        view.configure(with: self)
        return view
    }

    func updateUIView(_ uiView: OpusHoldButtonUIView, context: Context) {
        uiView.configure(with: self)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: OpusHoldButtonUIView, context: Context) -> CGSize? {
        let width: CGFloat
        if let proposedWidth = proposal.width {
            guard proposedWidth.isFinite else { return nil }
            width = max(0, proposedWidth)
        } else {
            width = 44
        }
        let height: CGFloat
        if let proposedHeight = proposal.height {
            guard proposedHeight.isFinite else { return nil }
            height = max(0, proposedHeight)
        } else {
            height = 40
        }
        return CGSize(width: width, height: height)
    }
}

@MainActor
final class OpusHoldButtonUIView: UIView, UIPointerInteractionDelegate {
    private let pillView = UIView()
    private let imageView = UIImageView()
    private var isPressed = false
    private var isExternallyActive = false
    private var isEnabledControl = true
    private var idleSymbol = "plus"
    private var activeSymbol = "plus"
    private var pointSize: CGFloat = 17
    private var symbolWeight: UIImage.SymbolWeight = .semibold
    private var showsPillBackground = true

    private var onBegan: (@MainActor () -> Void)?
    private var onEnded: (@MainActor () -> Void)?
    private var onCancelled: (@MainActor () -> Void)?
    private var onAccessibilityTap: (@MainActor () -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isMultipleTouchEnabled = false

        pillView.isUserInteractionEnabled = false
        pillView.layer.cornerCurve = .continuous
        addSubview(pillView)

        imageView.isUserInteractionEnabled = false
        imageView.contentMode = .center
        imageView.tintColor = .label
        addSubview(imageView)

        let recognizer = OpusImmediateTouchRecognizer(target: self, action: #selector(handleTouch(_:)))
        recognizer.maximumSlopOutsideBounds = 28
        addGestureRecognizer(recognizer)
        addInteraction(UIPointerInteraction(delegate: self))

        isAccessibilityElement = true
        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (self: Self, _) in
            self.refreshAppearance()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(with spec: OpusHoldIconButton) {
        if !spec.isEnabled && isPressed {
            isPressed = false
            onCancelled?()
        }
        isEnabledControl = spec.isEnabled
        isExternallyActive = spec.isExternallyActive
        idleSymbol = spec.idleSymbol
        activeSymbol = spec.activeSymbol
        pointSize = spec.pointSize
        symbolWeight = spec.weight
        showsPillBackground = spec.showsPillBackground
        onBegan = spec.onBegan
        onEnded = spec.onEnded
        onCancelled = spec.onCancelled
        onAccessibilityTap = spec.onAccessibilityTap

        accessibilityIdentifier = spec.identifier
        accessibilityLabel = spec.label
        accessibilityHint = spec.hint.isEmpty ? nil : spec.hint
        accessibilityTraits = spec.isEnabled ? [.button] : [.button, .notEnabled]
        refreshAppearance()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil && isPressed {
            isPressed = false
            transform = .identity
            refreshAppearance()
            onCancelled?()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else { return }
        let inset: CGFloat = (showsPillBackground && bounds.width <= 46) ? min(4, min(bounds.width, bounds.height) * 0.25) : 0
        let pillRect = bounds.insetBy(dx: inset, dy: inset)
        pillView.frame = pillRect
        pillView.layer.cornerRadius = max(0, min(pillRect.width, pillRect.height) * 0.5)
        imageView.frame = bounds
        refreshAppearance()
    }

    @objc private func handleTouch(_ recognizer: OpusImmediateTouchRecognizer) {
        switch recognizer.state {
        case .began:
            guard isEnabledControl else { return }
            isPressed = true
            animatePress(true)
            refreshAppearance()
            onBegan?()
        case .ended:
            guard isPressed else { return }
            isPressed = false
            animatePress(false)
            refreshAppearance()
            onEnded?()
        case .cancelled, .failed:
            guard isPressed else { return }
            isPressed = false
            animatePress(false)
            refreshAppearance()
            onCancelled?()
        default:
            break
        }
    }

    private func animatePress(_ pressed: Bool) {
        if UIAccessibility.isReduceMotionEnabled {
            self.transform = .identity
            return
        }
        UIView.animate(withDuration: 0.14, delay: 0, usingSpringWithDamping: 0.78, initialSpringVelocity: 0.5, options: [.allowUserInteraction]) {
            self.transform = pressed ? CGAffineTransform(scaleX: 0.94, y: 0.94) : .identity
        }
    }

    override func accessibilityActivate() -> Bool {
        guard isEnabledControl else { return false }
        onAccessibilityTap?()
        return true
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        guard isEnabledControl, window != nil, bounds.width > 0, bounds.height > 0 else { return nil }
        let shapeRect = showsPillBackground && !pillView.frame.isEmpty ? pillView.frame : bounds
        let radius = showsPillBackground ? pillView.layer.cornerRadius : min(bounds.width, bounds.height) * 0.5
        return UIPointerStyle(
            effect: .highlight(UITargetedPreview(view: self)),
            shape: .roundedRect(shapeRect, radius: radius)
        )
    }

    private func refreshAppearance() {
        let highContrast = traitCollection.accessibilityContrast == .high
        let active = isPressed || isExternallyActive
        let symbolName = active ? activeSymbol : idleSymbol
        let config = UIImage.SymbolConfiguration(pointSize: pointSize, weight: symbolWeight)
        imageView.image = UIImage(systemName: symbolName, withConfiguration: config)
        imageView.tintColor = isExternallyActive ? OpusTheme.accentUI : .label
        if isExternallyActive {
            pillView.backgroundColor = OpusTheme.accentUI.withAlphaComponent(highContrast ? 0.28 : 0.16)
            pillView.layer.borderWidth = highContrast ? 1 : 0
            pillView.layer.borderColor = highContrast ? OpusTheme.accentUI.resolvedColor(with: traitCollection).cgColor : nil
        } else if isPressed {
            pillView.backgroundColor = UIColor.label.withAlphaComponent(highContrast ? 0.24 : 0.14)
            pillView.layer.borderWidth = 0
            pillView.layer.borderColor = nil
        } else if showsPillBackground {
            pillView.backgroundColor = highContrast ? .secondarySystemFill : .tertiarySystemFill
            pillView.layer.borderWidth = highContrast ? 1 : 0
            pillView.layer.borderColor = highContrast ? UIColor.separator.resolvedColor(with: traitCollection).cgColor : nil
        } else {
            pillView.backgroundColor = .clear
            pillView.layer.borderWidth = 0
            pillView.layer.borderColor = nil
        }
        alpha = isEnabledControl ? 1.0 : (highContrast ? 0.48 : 0.35)
    }
}

// MARK: - Focusable & VoiceOver-Adjustable Rail Element

@MainActor
final class OpusAdjustableRailHandleView: UIView {
    var isEnabledControl: Bool = true {
        didSet {
            accessibilityTraits = isEnabledControl ? [.adjustable] : [.adjustable, .notEnabled]
        }
    }
    var onStep: (@MainActor (_ multiplier: Int) -> Void)?
    var onJumpStart: (@MainActor () -> Void)?
    var onJumpEnd: (@MainActor () -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isAccessibilityElement = true
        accessibilityTraits = [.adjustable]
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        false
    }

    override var canBecomeFocused: Bool {
        isEnabledControl
    }

    override func accessibilityIncrement() {
        guard isEnabledControl else { return }
        onStep?(1)
    }

    override func accessibilityDecrement() {
        guard isEnabledControl else { return }
        onStep?(-1)
    }

    override func pressesBegan(_ presses: Set<UIPress>, with event: UIPressesEvent?) {
        guard isEnabledControl else {
            super.pressesBegan(presses, with: event)
            return
        }
        var handled = false
        for press in presses {
            guard let key = press.key else { continue }
            let mult = key.modifierFlags.contains(.shift) ? 5 : 1
            switch key.keyCode {
            case .keyboardLeftArrow, .keyboardDownArrow:
                onStep?(-mult)
                handled = true
            case .keyboardRightArrow, .keyboardUpArrow:
                onStep?(mult)
                handled = true
            case .keyboardHome:
                onJumpStart?()
                handled = true
            case .keyboardEnd:
                onJumpEnd?()
                handled = true
            default:
                break
            }
        }
        if !handled {
            super.pressesBegan(presses, with: event)
        }
    }
}

// MARK: - Playhead Rail (`#seek-rail`)

struct OpusPlayheadRail: UIViewRepresentable {
    let duration: Double
    let trimStart: Double
    let trimEnd: Double
    let position: Double
    let isEnabled: Bool
    let onDragStart: @MainActor (Double) -> Void
    let onDragMove: @MainActor (Double) -> Void
    let onDragEnd: @MainActor (Double) -> Void
    let onDragCancel: @MainActor () -> Void
    let onStep: @MainActor (Int) -> Void
    let onJump: @MainActor (Double) -> Void

    func makeUIView(context: Context) -> OpusPlayheadRailUIView {
        let view = OpusPlayheadRailUIView()
        view.configure(with: self)
        return view
    }

    func updateUIView(_ uiView: OpusPlayheadRailUIView, context: Context) {
        uiView.configure(with: self)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: OpusPlayheadRailUIView, context: Context) -> CGSize? {
        let width: CGFloat
        if let proposedWidth = proposal.width {
            guard proposedWidth.isFinite else { return nil }
            width = max(0, proposedWidth)
        } else {
            width = 240
        }
        let height: CGFloat
        if let proposedHeight = proposal.height {
            guard proposedHeight.isFinite else { return nil }
            height = max(0, proposedHeight)
        } else {
            height = 34
        }
        return CGSize(width: width, height: height)
    }
}

@MainActor
final class OpusPlayheadRailUIView: UIView, UIPointerInteractionDelegate {
    static let railInset: CGFloat = 22

    private let trackView = UIView()
    private let selectionFillView = UIView()
    private let playedFillView = UIView()
    private let playheadHandle = OpusAdjustableRailHandleView(frame: CGRect(x: 0, y: 0, width: 44, height: 44))
    private let playheadCircle = UIView()
    private let feedback = UIImpactFeedbackGenerator(style: .light)

    private var duration: Double = 0
    private var trimStart: Double = 0
    private var trimEnd: Double = 0
    private var pagePosition: Double = 0
    private var draftPosition: Double?
    private var isDragging = false
    private var isEnabledControl = true

    private var onDragStart: (@MainActor (Double) -> Void)?
    private var onDragMove: (@MainActor (Double) -> Void)?
    private var onDragEnd: (@MainActor (Double) -> Void)?
    private var onDragCancel: (@MainActor () -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isMultipleTouchEnabled = false

        isAccessibilityElement = false
        accessibilityContainerType = .semanticGroup
        accessibilityIdentifier = "opus.seekRail"
        accessibilityLabel = "Playback position"

        trackView.isUserInteractionEnabled = false
        trackView.layer.cornerRadius = 1.5
        addSubview(trackView)

        selectionFillView.isUserInteractionEnabled = false
        selectionFillView.layer.cornerRadius = 1.5
        addSubview(selectionFillView)

        playedFillView.isUserInteractionEnabled = false
        playedFillView.layer.cornerRadius = 1.5
        addSubview(playedFillView)

        playheadCircle.isUserInteractionEnabled = false
        playheadCircle.frame = CGRect(x: 13, y: 13, width: 18, height: 18)
        playheadCircle.layer.cornerRadius = 9
        playheadCircle.layer.borderWidth = 2.0
        playheadCircle.layer.shadowColor = UIColor.black.cgColor
        playheadCircle.layer.shadowOpacity = 0.16
        playheadCircle.layer.shadowRadius = 4
        playheadCircle.layer.shadowOffset = CGSize(width: 0, height: 1.5)
        playheadHandle.addSubview(playheadCircle)
        playheadHandle.accessibilityIdentifier = "control.trim.position"
        playheadHandle.accessibilityLabel = "Playback position"
        playheadHandle.accessibilityHint = "Swipe up or down to move the playback position by one trim step."
        playheadHandle.focusEffect = UIFocusHaloEffect(rect: CGRect(x: 8, y: 8, width: 28, height: 28))
        addSubview(playheadHandle)
        accessibilityElements = [playheadHandle]

        let recognizer = OpusImmediateTouchRecognizer(target: self, action: #selector(handleTouch(_:)))
        addGestureRecognizer(recognizer)
        addInteraction(UIPointerInteraction(delegate: self))

        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (self: Self, _) in
            self.refreshColors()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(with spec: OpusPlayheadRail) {
        if !spec.isEnabled && isDragging {
            isDragging = false
            draftPosition = nil
            onDragCancel?()
        }
        duration = max(0, spec.duration)
        trimStart = min(max(0, spec.trimStart), duration)
        trimEnd = min(max(trimStart, spec.trimEnd), duration)
        pagePosition = min(max(spec.position, trimStart), trimEnd)
        if !isDragging {
            draftPosition = nil
        }
        isEnabledControl = spec.isEnabled
        onDragStart = spec.onDragStart
        onDragMove = spec.onDragMove
        onDragEnd = spec.onDragEnd
        onDragCancel = spec.onDragCancel

        let onJump = spec.onJump
        let startBound = trimStart
        let endBound = trimEnd
        playheadHandle.isEnabledControl = spec.isEnabled
        playheadHandle.onStep = spec.onStep
        playheadHandle.onJumpStart = { onJump(startBound) }
        playheadHandle.onJumpEnd = { onJump(endBound) }

        setNeedsLayout()
        updateAccessibilityValue()
        refreshColors()
    }

    private var effectivePosition: Double {
        min(max(draftPosition ?? pagePosition, trimStart), trimEnd)
    }

    private func time(forX x: CGFloat) -> Double {
        let usable = max(1, bounds.width - Self.railInset * 2)
        let fraction = min(max((x - Self.railInset) / usable, 0), 1)
        return Double(fraction) * duration
    }

    private func xPosition(for timeValue: Double) -> CGFloat {
        let usable = max(1, bounds.width - Self.railInset * 2)
        guard duration > 0 else { return Self.railInset }
        let fraction = min(max(timeValue / duration, 0), 1)
        return Self.railInset + CGFloat(fraction) * usable
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil && isDragging {
            isDragging = false
            draftPosition = nil
            updateAccessibilityValue()
            setNeedsLayout()
            onDragCancel?()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else { return }
        let usable = max(1, bounds.width - Self.railInset * 2)
        let midY = bounds.midY
        trackView.frame = CGRect(x: Self.railInset, y: midY - 1.5, width: usable, height: 3)

        let startX = xPosition(for: trimStart)
        let endX = xPosition(for: trimEnd)
        let playX = xPosition(for: effectivePosition)

        selectionFillView.frame = CGRect(x: startX, y: midY - 1.5, width: max(0, endX - startX), height: 3)
        playedFillView.frame = CGRect(x: startX, y: midY - 1.5, width: max(0, playX - startX), height: 3)

        playheadHandle.frame = CGRect(x: playX - 22, y: midY - 22, width: 44, height: 44)
        let circleSize: CGFloat = isDragging ? 21 : 18
        playheadCircle.frame = CGRect(x: 22 - circleSize * 0.5, y: 22 - circleSize * 0.5, width: circleSize, height: circleSize)
        playheadCircle.layer.cornerRadius = circleSize * 0.5
        refreshColors()
    }

    @objc private func handleTouch(_ recognizer: OpusImmediateTouchRecognizer) {
        let raw = time(forX: recognizer.currentLocation.x)
        let clamped = min(max(raw, trimStart), trimEnd)
        switch recognizer.state {
        case .began:
            guard isEnabledControl, duration > 0 else { return }
            isDragging = true
            draftPosition = clamped
            feedback.impactOccurred(intensity: 0.55)
            updateAccessibilityValue()
            setNeedsLayout()
            layoutIfNeeded()
            onDragStart?(clamped)
        case .changed:
            guard isDragging else { return }
            draftPosition = clamped
            updateAccessibilityValue()
            setNeedsLayout()
            layoutIfNeeded()
            onDragMove?(clamped)
        case .ended:
            guard isDragging else { return }
            isDragging = false
            draftPosition = clamped
            updateAccessibilityValue()
            setNeedsLayout()
            layoutIfNeeded()
            onDragEnd?(clamped)
        case .cancelled, .failed:
            guard isDragging else { return }
            isDragging = false
            draftPosition = nil
            updateAccessibilityValue()
            setNeedsLayout()
            layoutIfNeeded()
            onDragCancel?()
        default:
            break
        }
    }

    private func updateAccessibilityValue() {
        playheadHandle.accessibilityValue = OpusFormat.timeMs(effectivePosition)
    }

    func pointerInteraction(
        _ interaction: UIPointerInteraction,
        regionFor request: UIPointerRegionRequest,
        defaultRegion: UIPointerRegion
    ) -> UIPointerRegion? {
        guard isEnabledControl, duration > 0, !playheadHandle.frame.isEmpty else { return nil }
        let playX = xPosition(for: effectivePosition)
        guard abs(request.location.x - playX) <= 22 else { return nil }
        return UIPointerRegion(rect: playheadHandle.frame, identifier: "playhead" as NSString)
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        guard isEnabledControl, playheadCircle.window != nil, playheadCircle.bounds.width > 0 else { return nil }
        return UIPointerStyle(effect: .lift(UITargetedPreview(view: playheadCircle)))
    }

    private func refreshColors() {
        let highContrast = traitCollection.accessibilityContrast == .high
        trackView.backgroundColor = highContrast ? .secondarySystemFill : .quaternarySystemFill
        selectionFillView.backgroundColor = UIColor.label.withAlphaComponent(highContrast ? 0.46 : 0.24)
        playedFillView.backgroundColor = OpusTheme.accentUI
        playheadCircle.layer.borderWidth = highContrast ? 2.5 : 2.0
        playheadCircle.layer.borderColor = (isDragging ? OpusTheme.accentUI : UIColor.label)
            .resolvedColor(with: traitCollection).cgColor
        playheadCircle.backgroundColor = isDragging ? OpusTheme.accentUI : .secondarySystemGroupedBackground
        alpha = isEnabledControl ? 1.0 : (highContrast ? 0.48 : 0.35)
    }
}

// MARK: - Waveform Canvas inside Trim Rail

@MainActor
private final class OpusTrimWaveformCanvasView: UIView {
    var peaks: [Float] = [] { didSet { setNeedsDisplay() } }
    var startFraction: CGFloat = 0 { didSet { setNeedsDisplay() } }
    var endFraction: CGFloat = 1 { didSet { setNeedsDisplay() } }
    var playheadFraction: CGFloat = 0 { didSet { setNeedsDisplay() } }
    var railInset: CGFloat = 22

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isUserInteractionEnabled = false
        contentMode = .redraw
        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (self: Self, _) in
            self.setNeedsDisplay()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func draw(_ rect: CGRect) {
        guard let ctx = UIGraphicsGetCurrentContext() else { return }
        let usable = max(1, rect.width - railInset * 2)
        let midY = rect.midY
        let highContrast = traitCollection.accessibilityContrast == .high
        let accent = OpusTheme.accentUI.resolvedColor(with: traitCollection)
        let ghost = UIColor.tertiaryLabel.withAlphaComponent(highContrast ? 0.54 : 0.32).resolvedColor(with: traitCollection)

        if !peaks.isEmpty {
            let count = peaks.count
            let slotWidth = usable / CGFloat(count)
            let barWidth = max(1.75, min(3.2, slotWidth * 0.54))
            let maxBarHeight = max(8, rect.height - 16)

            for idx in 0..<count {
                let frac = (CGFloat(idx) + 0.5) / CGFloat(count)
                let amp = CGFloat(max(0.08, min(1.0, peaks[idx])))
                let barHeight = max(4, amp * maxBarHeight)
                let x = railInset + frac * usable - barWidth * 0.5
                let y = midY - barHeight * 0.5
                let barRect = CGRect(x: x, y: y, width: barWidth, height: barHeight)
                let path = UIBezierPath(roundedRect: barRect, cornerRadius: barWidth * 0.5)
                let inRange = frac >= startFraction && frac <= endFraction
                if inRange {
                    let played = frac <= playheadFraction && playheadFraction > startFraction + 0.002
                    ctx.setFillColor((played ? accent : accent.withAlphaComponent(highContrast ? 0.90 : 0.72)).cgColor)
                } else {
                    ctx.setFillColor(ghost.cgColor)
                }
                ctx.addPath(path.cgPath)
                ctx.fillPath()
            }
        }

        // Crisp hairline showing playhead alignment directly on the acoustic contour
        let playX = railInset + min(max(playheadFraction, startFraction), endFraction) * usable
        let hairline = CGRect(x: playX - 0.75, y: 6, width: 1.5, height: max(0, rect.height - 12))
        ctx.setFillColor(UIColor.label.withAlphaComponent(highContrast ? 0.78 : 0.45).resolvedColor(with: traitCollection).cgColor)
        ctx.addPath(UIBezierPath(roundedRect: hairline, cornerRadius: 0.75).cgPath)
        ctx.fillPath()
    }
}

// MARK: - Trim Rail (`#trim-rail` with Real Waveform Pills & 44 pt Start / End Handles)

struct OpusTrimRail: UIViewRepresentable {
    enum HandleEdge: String {
        case start
        case end
    }

    let duration: Double
    let trimStart: Double
    let trimEnd: Double
    let playhead: Double
    let peaks: [Float]
    let isEnabled: Bool
    let onDragStart: @MainActor (HandleEdge, Double) -> Void
    let onDragMove: @MainActor (HandleEdge, Double) -> Void
    let onDragEnd: @MainActor (HandleEdge, Double) -> Void
    let onDragCancel: @MainActor (HandleEdge) -> Void
    let onStep: @MainActor (HandleEdge, Int) -> Void
    let onJump: @MainActor (HandleEdge, Double) -> Void

    func makeUIView(context: Context) -> OpusTrimRailUIView {
        let view = OpusTrimRailUIView()
        view.configure(with: self)
        return view
    }

    func updateUIView(_ uiView: OpusTrimRailUIView, context: Context) {
        uiView.configure(with: self)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: OpusTrimRailUIView, context: Context) -> CGSize? {
        let width: CGFloat
        if let proposedWidth = proposal.width {
            guard proposedWidth.isFinite else { return nil }
            width = max(0, proposedWidth)
        } else {
            width = 240
        }
        let height: CGFloat
        if let proposedHeight = proposal.height {
            guard proposedHeight.isFinite else { return nil }
            height = max(0, proposedHeight)
        } else {
            height = 64
        }
        return CGSize(width: width, height: height)
    }
}

@MainActor
final class OpusTrimRailUIView: UIView, UIPointerInteractionDelegate {
    static let railInset: CGFloat = 22

    private let trackView = UIView()
    private let selectionBandView = UIView()
    private let selectionFillView = UIView()
    private let waveformCanvas = OpusTrimWaveformCanvasView()
    private let startHandle = OpusAdjustableRailHandleView(frame: CGRect(x: 0, y: 0, width: 44, height: 60))
    private let endHandle = OpusAdjustableRailHandleView(frame: CGRect(x: 0, y: 0, width: 44, height: 60))
    private let startBar = UIView()
    private let endBar = UIView()
    private let startGrip = UIView()
    private let endGrip = UIView()
    private let feedback = UIImpactFeedbackGenerator(style: .light)

    private var duration: Double = 0
    private var pageStart: Double = 0
    private var pageEnd: Double = 0
    private var pagePlayhead: Double = 0
    private var peaks: [Float] = []
    private var draftStart: Double?
    private var draftEnd: Double?
    private var activeEdge: OpusTrimRail.HandleEdge?
    private var dragOffset: Double = 0
    private var isEnabledControl = true

    private var onDragStart: (@MainActor (OpusTrimRail.HandleEdge, Double) -> Void)?
    private var onDragMove: (@MainActor (OpusTrimRail.HandleEdge, Double) -> Void)?
    private var onDragEnd: (@MainActor (OpusTrimRail.HandleEdge, Double) -> Void)?
    private var onDragCancel: (@MainActor (OpusTrimRail.HandleEdge) -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isMultipleTouchEnabled = false

        isAccessibilityElement = false
        accessibilityContainerType = .semanticGroup
        accessibilityIdentifier = "opus.trimRail"
        accessibilityLabel = "Trim range"

        trackView.isUserInteractionEnabled = false
        trackView.layer.cornerRadius = 1.5
        addSubview(trackView)

        selectionBandView.isUserInteractionEnabled = false
        selectionBandView.layer.cornerRadius = 8
        selectionBandView.layer.cornerCurve = .continuous
        selectionBandView.layer.borderWidth = 1
        addSubview(selectionBandView)

        selectionFillView.isUserInteractionEnabled = false
        selectionFillView.layer.cornerRadius = 1.5
        addSubview(selectionFillView)

        waveformCanvas.railInset = Self.railInset
        addSubview(waveformCanvas)

        for (handle, bar, grip, id, label) in [
            (startHandle, startBar, startGrip, "control.trim.start", "Trim start"),
            (endHandle, endBar, endGrip, "control.trim.end", "Trim end"),
        ] {
            bar.isUserInteractionEnabled = false
            bar.layer.cornerRadius = 3
            bar.layer.cornerCurve = .continuous
            grip.isUserInteractionEnabled = false
            grip.backgroundColor = UIColor.white.withAlphaComponent(0.75)
            grip.layer.cornerRadius = 0.75
            bar.addSubview(grip)
            handle.addSubview(bar)
            handle.accessibilityIdentifier = id
            handle.accessibilityLabel = label
            handle.accessibilityHint = "Swipe up or down to adjust \(label.lowercased()) by one trim step."
            handle.focusEffect = UIFocusHaloEffect(rect: CGRect(x: 12, y: 2, width: 20, height: 56))
            addSubview(handle)
        }
        accessibilityElements = [startHandle, endHandle]

        let recognizer = OpusImmediateTouchRecognizer(target: self, action: #selector(handleTouch(_:)))
        recognizer.shouldAcceptTouchAt = { [weak self] point in
            self?.canBeginHandleDrag(at: point) ?? false
        }
        addGestureRecognizer(recognizer)
        addInteraction(UIPointerInteraction(delegate: self))

        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (self: Self, _) in
            self.refreshColors()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(with spec: OpusTrimRail) {
        if !spec.isEnabled, let edge = activeEdge {
            activeEdge = nil
            draftStart = nil
            draftEnd = nil
            onDragCancel?(edge)
        }
        duration = max(0, spec.duration)
        pageStart = min(max(0, spec.trimStart), duration)
        pageEnd = min(max(pageStart, spec.trimEnd), duration)
        pagePlayhead = min(max(spec.playhead, pageStart), pageEnd)
        peaks = spec.peaks
        if activeEdge == nil {
            draftStart = nil
            draftEnd = nil
        }
        isEnabledControl = spec.isEnabled
        onDragStart = spec.onDragStart
        onDragMove = spec.onDragMove
        onDragEnd = spec.onDragEnd
        onDragCancel = spec.onDragCancel

        startHandle.isEnabledControl = spec.isEnabled
        endHandle.isEnabledControl = spec.isEnabled

        let onStep = spec.onStep
        let onJump = spec.onJump
        let maxDuration = duration
        startHandle.onStep = { mult in onStep(.start, mult) }
        startHandle.onJumpStart = { onJump(.start, 0) }
        startHandle.onJumpEnd = { onJump(.start, maxDuration) }

        endHandle.onStep = { mult in onStep(.end, mult) }
        endHandle.onJumpStart = { onJump(.end, 0) }
        endHandle.onJumpEnd = { onJump(.end, maxDuration) }

        updateAccessibilityValues()
        setNeedsLayout()
        refreshColors()
    }

    private var effectiveStart: Double { draftStart ?? pageStart }
    private var effectiveEnd: Double { draftEnd ?? pageEnd }

    private func time(forX x: CGFloat) -> Double {
        let usable = max(1, bounds.width - Self.railInset * 2)
        let fraction = min(max((x - Self.railInset) / usable, 0), 1)
        return Double(fraction) * duration
    }

    private func xPosition(for timeValue: Double) -> CGFloat {
        let usable = max(1, bounds.width - Self.railInset * 2)
        guard duration > 0 else { return Self.railInset }
        let fraction = min(max(timeValue / duration, 0), 1)
        return Self.railInset + CGFloat(fraction) * usable
    }

    private func canBeginHandleDrag(at point: CGPoint) -> Bool {
        guard isEnabledControl, duration > 0 else { return false }
        let startX = xPosition(for: effectiveStart)
        let endX = xPosition(for: effectiveEnd)
        return abs(point.x - startX) <= 24 || abs(point.x - endX) <= 24
    }

    private func pickEdge(at point: CGPoint) -> OpusTrimRail.HandleEdge {
        let s = effectiveStart
        let e = effectiveEnd
        let startX = xPosition(for: s)
        let endX = xPosition(for: e)
        let hitStart = abs(point.x - startX) <= 24
        let hitEnd = abs(point.x - endX) <= 24
        let overlaps = abs(endX - startX) < 44
        let touchTime = time(forX: point.x)
        if overlaps || (hitStart && hitEnd) {
            return touchTime < (s + e) / 2 ? .start : .end
        }
        return hitStart ? .start : .end
    }

    private func clampedTarget(for edge: OpusTrimRail.HandleEdge, rawValue: Double) -> Double {
        let minGap = min(0.02, duration)
        switch edge {
        case .start:
            return min(max(0, rawValue), max(0, effectiveEnd - minGap))
        case .end:
            return min(max(min(duration, effectiveStart + minGap), rawValue), duration)
        }
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil, let edge = activeEdge {
            activeEdge = nil
            draftStart = nil
            draftEnd = nil
            updateAccessibilityValues()
            setNeedsLayout()
            onDragCancel?(edge)
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else { return }
        let usable = max(1, bounds.width - Self.railInset * 2)
        let midY = bounds.midY
        let hasWaveform = !peaks.isEmpty

        trackView.isHidden = hasWaveform
        selectionFillView.isHidden = hasWaveform
        trackView.frame = CGRect(x: Self.railInset, y: midY - 1.5, width: usable, height: 3)

        let startX = xPosition(for: effectiveStart)
        let endX = xPosition(for: effectiveEnd)
        let span = max(0, endX - startX)
        selectionBandView.frame = CGRect(x: startX, y: 4, width: span, height: max(0, bounds.height - 8))
        selectionFillView.frame = CGRect(x: startX, y: midY - 1.5, width: span, height: 3)

        waveformCanvas.frame = bounds
        waveformCanvas.peaks = peaks
        if duration > 0 {
            waveformCanvas.startFraction = CGFloat(min(max(effectiveStart / duration, 0), 1))
            waveformCanvas.endFraction = CGFloat(min(max(effectiveEnd / duration, 0), 1))
            waveformCanvas.playheadFraction = CGFloat(min(max(pagePlayhead / duration, 0), 1))
        } else {
            waveformCanvas.startFraction = 0
            waveformCanvas.endFraction = 1
            waveformCanvas.playheadFraction = 0
        }

        let handleHeight = bounds.height
        let barHeight = max(24, handleHeight - 8)
        let startBarWidth: CGFloat = activeEdge == .start ? 7.5 : 6
        let endBarWidth: CGFloat = activeEdge == .end ? 7.5 : 6
        startHandle.frame = CGRect(x: startX - 22, y: 0, width: 44, height: handleHeight)
        endHandle.frame = CGRect(x: endX - 22, y: 0, width: 44, height: handleHeight)
        if (endX - startX) < 44 {
            let mid = (startX + endX) * 0.5
            // UIView has no container-space frame: set the screen frame from this view's coordinates.
            startHandle.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(CGRect(
                x: max(0, mid - 44),
                y: 0,
                width: 44,
                height: handleHeight
            ), in: self)
            endHandle.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(CGRect(
                x: min(max(0, bounds.width - 44), mid),
                y: 0,
                width: 44,
                height: handleHeight
            ), in: self)
        } else {
            startHandle.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(startHandle.frame, in: self)
            endHandle.accessibilityFrame = UIAccessibility.convertToScreenCoordinates(endHandle.frame, in: self)
        }
        startBar.frame = CGRect(x: 22 - startBarWidth * 0.5, y: 4, width: startBarWidth, height: barHeight)
        endBar.frame = CGRect(x: 22 - endBarWidth * 0.5, y: 4, width: endBarWidth, height: barHeight)
        startBar.layer.cornerRadius = startBarWidth * 0.5
        endBar.layer.cornerRadius = endBarWidth * 0.5
        startGrip.frame = CGRect(x: (startBarWidth - 1.5) * 0.5, y: (barHeight - 14) * 0.5, width: 1.5, height: 14)
        endGrip.frame = CGRect(x: (endBarWidth - 1.5) * 0.5, y: (barHeight - 14) * 0.5, width: 1.5, height: 14)
        refreshColors()
    }

    @objc private func handleTouch(_ recognizer: OpusImmediateTouchRecognizer) {
        let loc = recognizer.currentLocation
        switch recognizer.state {
        case .began:
            guard isEnabledControl, duration > 0 else { return }
            let edge = pickEdge(at: loc)
            activeEdge = edge
            feedback.impactOccurred(intensity: 0.6)
            let currentEdgeTime = edge == .start ? effectiveStart : effectiveEnd
            dragOffset = currentEdgeTime - time(forX: loc.x)
            if edge == .start {
                draftStart = currentEdgeTime
            } else {
                draftEnd = currentEdgeTime
            }
            updateAccessibilityValues()
            setNeedsLayout()
            layoutIfNeeded()
            onDragStart?(edge, currentEdgeTime)
        case .changed:
            guard let edge = activeEdge else { return }
            let target = clampedTarget(for: edge, rawValue: time(forX: loc.x) + dragOffset)
            if edge == .start {
                draftStart = target
            } else {
                draftEnd = target
            }
            updateAccessibilityValues()
            setNeedsLayout()
            layoutIfNeeded()
            onDragMove?(edge, target)
        case .ended:
            guard let edge = activeEdge else { return }
            let target = clampedTarget(for: edge, rawValue: time(forX: loc.x) + dragOffset)
            activeEdge = nil
            if edge == .start {
                draftStart = target
            } else {
                draftEnd = target
            }
            updateAccessibilityValues()
            setNeedsLayout()
            layoutIfNeeded()
            onDragEnd?(edge, target)
        case .cancelled, .failed:
            guard let edge = activeEdge else { return }
            activeEdge = nil
            draftStart = nil
            draftEnd = nil
            updateAccessibilityValues()
            setNeedsLayout()
            layoutIfNeeded()
            onDragCancel?(edge)
        default:
            break
        }
    }

    private func updateAccessibilityValues() {
        startHandle.accessibilityValue = OpusFormat.timeMs(effectiveStart)
        endHandle.accessibilityValue = OpusFormat.timeMs(effectiveEnd)
    }

    func pointerInteraction(
        _ interaction: UIPointerInteraction,
        regionFor request: UIPointerRegionRequest,
        defaultRegion: UIPointerRegion
    ) -> UIPointerRegion? {
        guard canBeginHandleDrag(at: request.location) else { return nil }
        let edge = pickEdge(at: request.location)
        let handleFrame = edge == .start ? startHandle.frame : endHandle.frame
        guard !handleFrame.isEmpty else { return nil }
        return UIPointerRegion(rect: handleFrame, identifier: edge.rawValue as NSString)
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        guard isEnabledControl else { return nil }
        let isStart = (region.identifier as? NSString as String?) == OpusTrimRail.HandleEdge.start.rawValue
        let bar = isStart ? startBar : endBar
        guard bar.window != nil, bar.bounds.width > 0, bar.bounds.height > 0 else { return nil }
        return UIPointerStyle(effect: .lift(UITargetedPreview(view: bar)))
    }

    private func refreshColors() {
        let highContrast = traitCollection.accessibilityContrast == .high
        let accent = OpusTheme.accentUI
        trackView.backgroundColor = highContrast ? .secondarySystemFill : .quaternarySystemFill
        selectionBandView.backgroundColor = accent.withAlphaComponent(highContrast ? 0.20 : 0.11)
        selectionBandView.layer.borderWidth = highContrast ? 1.5 : 1
        selectionBandView.layer.borderColor = accent.withAlphaComponent(highContrast ? 0.65 : 0.32).resolvedColor(with: traitCollection).cgColor
        selectionFillView.backgroundColor = accent
        startBar.backgroundColor = accent
        endBar.backgroundColor = accent
        startGrip.backgroundColor = UIColor.white.withAlphaComponent(highContrast ? 0.95 : 0.75)
        endGrip.backgroundColor = UIColor.white.withAlphaComponent(highContrast ? 0.95 : 0.75)
        waveformCanvas.setNeedsDisplay()
        alpha = isEnabledControl ? 1.0 : (highContrast ? 0.48 : 0.35)
    }
}

// MARK: - Play / Pause Center Button (Liquid Glass Container, Frame-Zero Touch, Never Hijacks Form Row)

struct OpusPlayCenterButton: UIViewRepresentable {
    let identifier: String
    let isPlaying: Bool
    let isEnabled: Bool
    let onTap: @MainActor () -> Void

    func makeUIView(context: Context) -> OpusPlayCenterButtonUIView {
        let view = OpusPlayCenterButtonUIView()
        view.configure(with: self)
        return view
    }

    func updateUIView(_ uiView: OpusPlayCenterButtonUIView, context: Context) {
        uiView.configure(with: self)
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: OpusPlayCenterButtonUIView, context: Context) -> CGSize? {
        let width: CGFloat
        if let proposedWidth = proposal.width {
            guard proposedWidth.isFinite else { return nil }
            width = max(0, proposedWidth)
        } else {
            width = 64
        }
        let height: CGFloat
        if let proposedHeight = proposal.height {
            guard proposedHeight.isFinite else { return nil }
            height = max(0, proposedHeight)
        } else {
            height = 64
        }
        return CGSize(width: width, height: height)
    }
}

@MainActor
final class OpusPlayCenterButtonUIView: UIView, UIPointerInteractionDelegate {
    private let highlightView = UIView()
    private let imageView = UIImageView()
    private var isPressed = false
    private var isPlayingState = false
    private var isEnabledControl = true
    private var onTap: (@MainActor () -> Void)?

    override init(frame: CGRect) {
        super.init(frame: frame)
        isOpaque = false
        backgroundColor = .clear
        isMultipleTouchEnabled = false

        highlightView.isUserInteractionEnabled = false
        addSubview(highlightView)

        imageView.isUserInteractionEnabled = false
        imageView.contentMode = .center
        imageView.tintColor = .label
        addSubview(imageView)

        let recognizer = OpusImmediateTouchRecognizer(target: self, action: #selector(handleTouch(_:)))
        recognizer.maximumSlopOutsideBounds = 24
        addGestureRecognizer(recognizer)
        addInteraction(UIPointerInteraction(delegate: self))

        isAccessibilityElement = true
        _ = registerForTraitChanges([UITraitUserInterfaceStyle.self, UITraitAccessibilityContrast.self]) { (self: Self, _) in
            self.refreshAppearance()
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    func configure(with spec: OpusPlayCenterButton) {
        if !spec.isEnabled && isPressed {
            isPressed = false
        }
        isPlayingState = spec.isPlaying
        isEnabledControl = spec.isEnabled
        onTap = spec.onTap
        accessibilityIdentifier = spec.identifier
        accessibilityLabel = spec.isPlaying ? "Pause selection" : "Play selection"
        accessibilityHint = spec.isPlaying ? "Pauses preview playback of the trimmed range." : "Plays the selected trim range."
        accessibilityTraits = spec.isEnabled ? [.button] : [.button, .notEnabled]
        refreshAppearance()
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if window == nil && isPressed {
            isPressed = false
            transform = .identity
            refreshAppearance()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard bounds.width.isFinite, bounds.height.isFinite, bounds.width > 0, bounds.height > 0 else { return }
        highlightView.frame = bounds
        highlightView.layer.cornerRadius = min(bounds.width, bounds.height) * 0.5
        let xNudge: CGFloat = isPlayingState ? 0 : 1.5
        imageView.frame = bounds.offsetBy(dx: xNudge, dy: 0)
        refreshAppearance()
    }

    @objc private func handleTouch(_ recognizer: OpusImmediateTouchRecognizer) {
        switch recognizer.state {
        case .began:
            guard isEnabledControl else { return }
            isPressed = true
            animatePress(true)
            refreshAppearance()
        case .ended:
            guard isPressed else { return }
            isPressed = false
            animatePress(false)
            refreshAppearance()
            onTap?()
        case .cancelled, .failed:
            guard isPressed else { return }
            isPressed = false
            animatePress(false)
            refreshAppearance()
        default:
            break
        }
    }

    private func animatePress(_ pressed: Bool) {
        if UIAccessibility.isReduceMotionEnabled {
            self.transform = .identity
            return
        }
        UIView.animate(withDuration: 0.14, delay: 0, usingSpringWithDamping: 0.78, initialSpringVelocity: 0.5, options: [.allowUserInteraction]) {
            self.transform = pressed ? CGAffineTransform(scaleX: 0.94, y: 0.94) : .identity
        }
    }

    override func accessibilityActivate() -> Bool {
        guard isEnabledControl else { return false }
        onTap?()
        return true
    }

    func pointerInteraction(_ interaction: UIPointerInteraction, styleFor region: UIPointerRegion) -> UIPointerStyle? {
        guard isEnabledControl, window != nil, bounds.width > 0, bounds.height > 0 else { return nil }
        return UIPointerStyle(
            effect: .highlight(UITargetedPreview(view: self)),
            shape: .roundedRect(bounds, radius: min(bounds.width, bounds.height) * 0.5)
        )
    }

    private func refreshAppearance() {
        let highContrast = traitCollection.accessibilityContrast == .high
        let symbol = isPlayingState ? "pause.fill" : "play.fill"
        let config = UIImage.SymbolConfiguration(pointSize: 25, weight: .semibold)
        imageView.image = UIImage(systemName: symbol, withConfiguration: config)
        imageView.tintColor = isPlayingState ? OpusTheme.accentUI : .label
        let xNudge: CGFloat = isPlayingState ? 0 : 1.5
        imageView.frame = bounds.offsetBy(dx: xNudge, dy: 0)
        highlightView.backgroundColor = isPressed
            ? UIColor.label.withAlphaComponent(highContrast ? 0.22 : 0.12)
            : .clear
        alpha = isEnabledControl ? 1.0 : (highContrast ? 0.48 : 0.35)
    }
}

// MARK: - Editable Timestamp over a Minus / Plus Pair (Start and End sit side by side)

/// Pure state machine for editable trim timestamps so programmatic reverts after an invalid submission
/// never re-arm `hasPendingTypedEdit` while UIKit finishes resigning first responder.
struct OpusTrimTimestampDraftState: Equatable, Sendable {
    var textDraft: String = ""
    var sentDraft: String?
    var programmaticDraft: String?
    var hasPendingTypedEdit: Bool = false
    var isCommitting: Bool = false

    mutating func applyProgrammaticText(_ nextText: String) {
        hasPendingTypedEdit = false
        if textDraft == nextText {
            programmaticDraft = nil
        } else {
            programmaticDraft = nextText
            textDraft = nextText
        }
    }

    mutating func handleDraftChanged(to newDraft: String, isFocused: Bool, formattedPageTime: String) {
        if newDraft == programmaticDraft {
            programmaticDraft = nil
            return
        }
        if newDraft != sentDraft && (isFocused || newDraft != formattedPageTime) {
            hasPendingTypedEdit = true
        }
    }

    mutating func prepareSubmission(formattedPageTime: String) -> String? {
        if isCommitting { return nil }
        let trimmed = textDraft.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed == sentDraft { return nil }
        if !hasPendingTypedEdit && trimmed == formattedPageTime {
            applyProgrammaticText(formattedPageTime)
            return nil
        }
        isCommitting = true
        hasPendingTypedEdit = false
        sentDraft = trimmed
        return trimmed
    }

    mutating func finishSubmission(resolvedFormattedTime: String) {
        applyProgrammaticText(resolvedFormattedTime)
        sentDraft = nil
        isCommitting = false
    }
}

struct OpusTrimEdgeRow: View {
    enum Edge {
        case start
        case end

        var controlId: String { self == .start ? "trim.start" : "trim.end" }
        var prefix: String { self == .start ? "start" : "end" }
        var title: String { self == .start ? "Start" : "End" }
        var fieldLabel: String { self == .start ? "Trim start" : "Trim end" }
        var minusLabel: String { self == .start ? "Move start earlier" : "Move end earlier" }
        var plusLabel: String { self == .start ? "Move start later" : "Move end later" }
    }

    let edge: Edge
    let descriptor: ControlDescriptor
    let store: ControlStore
    @Binding var tapHapticCounter: Int

    @State private var draftState = OpusTrimTimestampDraftState()
    @FocusState private var isFocused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorSchemeContrast) private var contrast

    private var pageSeconds: Double {
        store.doubleValue(for: edge.controlId)
    }

    private var formattedPageTime: String {
        OpusFormat.timeMs(pageSeconds)
    }

    var body: some View {
        let enabled = descriptor.isEnabled
        let stacked = typeSize >= .xxLarge
        VStack(alignment: (edge == .end && !stacked) ? .trailing : .leading, spacing: 6) {
            Text(edge.title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 4)

            TextField(edge.fieldLabel, text: $draftState.textDraft)
                .font(.system(.subheadline, design: .monospaced).weight(.semibold))
                .monospacedDigit()
                .multilineTextAlignment(.center)
                .keyboardType(.numbersAndPunctuation)
                .submitLabel(.done)
                .autocorrectionDisabled()
                .textInputAutocapitalization(.never)
                .focused($isFocused)
                .padding(.horizontal, 6)
                .frame(maxWidth: .infinity, minHeight: 42)
                .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                .simultaneousGesture(
                    TapGesture().onEnded {
                        if enabled && !isFocused {
                            isFocused = true
                        }
                    }
                )
                .background(Color(uiColor: .tertiarySystemFill), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 12, style: .continuous)
                        .strokeBorder(
                            isFocused ? OpusTheme.accent : (contrast == .increased ? Color(uiColor: .separator) : Color.clear),
                            lineWidth: isFocused ? 1.5 : 1.0
                        )
                }
                .disabled(!enabled)
                .accessibilityLabel(edge.fieldLabel)
                .accessibilityHint("Enter time in hours, minutes, and seconds, then press Done.")
                .accessibilityIdentifier("control.\(edge.controlId).input")
                .onSubmit {
                    commitTypedTime()
                    isFocused = false
                }

            HStack(spacing: 6) {
                holdButton(direction: -1, enabled: enabled)
                holdButton(direction: 1, enabled: enabled)
            }
        }
        .frame(maxWidth: stacked ? .infinity : 210)
        .onAppear {
            draftState.applyProgrammaticText(formattedPageTime)
        }
        .onChange(of: draftState.textDraft) { _, newDraft in
            draftState.handleDraftChanged(
                to: newDraft,
                isFocused: isFocused,
                formattedPageTime: formattedPageTime
            )
        }
        .onChange(of: formattedPageTime) { _, nextFormatted in
            if !isFocused && !draftState.isCommitting {
                draftState.applyProgrammaticText(nextFormatted)
            }
        }
        .onChange(of: isFocused) { _, focused in
            if !focused {
                commitTypedTime()
            }
        }
    }

    private func holdButton(direction: Int, enabled: Bool) -> some View {
        OpusHoldIconButton(
            identifier: "control.\(edge.controlId).\(direction < 0 ? "minus" : "plus")",
            label: direction < 0 ? edge.minusLabel : edge.plusLabel,
            hint: "Tap to nudge by the step, hold to move continuously, or tap then hold for fast movement.",
            idleSymbol: direction < 0 ? "minus" : "plus",
            activeSymbol: direction < 0 ? "minus" : "plus",
            pointSize: 16,
            weight: .semibold,
            showsPillBackground: true,
            isEnabled: enabled,
            isExternallyActive: false,
            onBegan: { beginHold(direction: direction) },
            onEnded: { endHold(direction: direction) },
            onCancelled: { cancelHold(direction: direction) },
            onAccessibilityTap: { accessibilityNudge(direction: direction) }
        )
        .frame(maxWidth: .infinity)
        .frame(height: 40)
    }

    private func beginHold(direction: Int) {
        isFocused = false
        let spec = "\(edge.prefix):\(direction)"
        Task { @MainActor in
            _ = await store.invoke("trim.nudgeHold", value: .string("down:\(spec)"))
        }
    }

    private func endHold(direction: Int) {
        let spec = "\(edge.prefix):\(direction)"
        Task { @MainActor in
            let reply = await store.invoke("trim.nudgeHold", value: .string("up:\(spec)"))
            if reply.value == .string("tap") {
                tapHapticCounter += 1
            }
        }
    }

    private func cancelHold(direction: Int) {
        let spec = "\(edge.prefix):\(direction)"
        Task { @MainActor in
            _ = await store.invoke("trim.nudgeHold", value: .string("cancel:\(spec)"))
        }
    }

    private func accessibilityNudge(direction: Int) {
        let spec = "\(edge.prefix):\(direction)"
        tapHapticCounter += 1
        Task { @MainActor in
            _ = await store.invoke("trim.nudge", value: .string(spec))
        }
    }

    private func commitTypedTime() {
        guard let trimmed = draftState.prepareSubmission(formattedPageTime: formattedPageTime) else {
            return
        }
        Task { @MainActor in
            let reply = await store.invoke(edge.controlId, value: .string(trimmed))
            let resolved: String
            if let confirmed = reply.value?.doubleValue {
                resolved = OpusFormat.timeMs(confirmed)
            } else {
                resolved = OpusFormat.timeMs(store.doubleValue(for: edge.controlId))
            }
            draftState.finishSubmission(resolvedFormattedTime: resolved)
        }
    }
}
