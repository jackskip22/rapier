import CoreText
import SwiftUI
import UIKit

// Native Liquid Glass views for Opus Converter. Content leads every screen: the file, its waveform,
// its sound and its result. Adaptive teal harmonizes with OpusAppIcon while keeping surfaces calm.

// MARK: - Theme

enum OpusTheme {
    /// Rapier teal accent (#12A594), matching OpusAppIcon's trim brackets.
    static let accentUI = UIColor(red: 18.0 / 255.0, green: 165.0 / 255.0, blue: 148.0 / 255.0, alpha: 1.0)
    static let accent = Color(red: 18.0 / 255.0, green: 165.0 / 255.0, blue: 148.0 / 255.0)
    static let prominentTint = accent
    static let surfaceTint = accent.opacity(0.14)

    /// Translucent Rapier-teal Liquid Glass for primary action buttons in dark mode.
    static let prominentGlass: Glass = .regular.tint(accent.opacity(0.55))
}

// MARK: - Formatting

enum OpusFormat {
    static func duration(_ seconds: Double?) -> String? {
        guard let seconds, seconds.isFinite, seconds > 0, seconds <= 359_999_999 else { return nil }
        let total = Int(seconds.rounded())
        let hours = total / 3600, minutes = (total % 3600) / 60, secs = total % 60
        return hours > 0 ? String(format: "%d:%02d:%02d", hours, minutes, secs) : String(format: "%d:%02d", minutes, secs)
    }

    static func preciseTime(_ seconds: Double) -> String {
        let clamped = seconds.isFinite && seconds > 0 ? min(seconds, 359_999_999) : 0
        let tenths = Int((clamped * 10).rounded())
        let hours = tenths / 36_000
        let mins = (tenths % 36_000) / 600
        let secs = (tenths % 600) / 10
        let frac = tenths % 10
        if hours > 0 {
            return String(format: "%d:%02d:%02d.%d", hours, mins, secs, frac)
        }
        return String(format: "%d:%02d.%d", mins, secs, frac)
    }

    static func timeMs(_ seconds: Double) -> String {
        let safe = seconds.isFinite && seconds > 0 ? min(seconds, 359_999_999) : 0
        var ms = Int((safe * 1000).rounded())
        let hours = ms / 3_600_000
        ms -= hours * 3_600_000
        let minutes = ms / 60_000
        ms -= minutes * 60_000
        let secs = ms / 1_000
        ms -= secs * 1_000
        return String(format: "%02d:%02d:%02d.%03d", hours, minutes, secs, ms)
    }

    static func fileSize(_ count: Int64?) -> String? {
        guard let count, count > 0 else { return nil }
        if count < 1024 { return "\(count) B" }
        let units = ["KB", "MB", "GB", "TB"]
        var value = Double(count) / 1024.0
        var unit = units[0]
        for next in units.dropFirst() where value >= 1024.0 {
            value /= 1024.0
            unit = next
        }
        if value >= 100 { return String(format: "%.0f %@", value, unit) }
        if value >= 10 { return String(format: "%.1f %@", value, unit) }
        return String(format: "%.2f %@", value, unit)
    }

    static func sampleRate(_ hertz: Int?) -> String? {
        guard let hertz, hertz > 0 else { return nil }
        let khz = Double(hertz) / 1000
        return khz.rounded() == khz ? "\(Int(khz)) kHz" : String(format: "%.1f kHz", khz)
    }

    static func decodeDataURLImage(_ dataURL: String?) -> UIImage? {
        guard let dataURL, let comma = dataURL.firstIndex(of: ",") else { return nil }
        guard let data = Data(base64Encoded: String(dataURL[dataURL.index(after: comma)...])) else { return nil }
        return UIImage(data: data)
    }
}

// MARK: - App Icon Layers (Exact SVG Geometry from OpusAppIcon.icon/Assets/*.svg)

/// Exact trim bracket geometry from `OpusAppIcon.icon/Assets/03_TealTrimBrackets.svg`
/// (`trim-bracket-left` at x: 178...286, y: 246...778, corner radius 12; right is its mirror).
struct OpusTrimBracketShape: Shape {
    var isRight: Bool = false

    func path(in rect: CGRect) -> Path {
        guard rect.width.isFinite, rect.height.isFinite, rect.width > 0, rect.height > 0 else {
            return Path()
        }
        let sx = rect.width / 108.0
        let sy = rect.height / 532.0
        let r = 12.0 * min(sx, sy)
        func pt(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
            CGPoint(x: rect.minX + x * sx, y: rect.minY + y * sy)
        }

        var path = Path()
        path.move(to: pt(0, 12))
        path.addArc(center: pt(12, 12), radius: r, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
        path.addLine(to: pt(96, 0))
        path.addArc(center: pt(96, 12), radius: r, startAngle: .degrees(270), endAngle: .degrees(360), clockwise: false)
        path.addLine(to: pt(108, 44))
        path.addArc(center: pt(96, 44), radius: r, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
        path.addLine(to: pt(68, 56))
        path.addArc(center: pt(68, 68), radius: r, startAngle: .degrees(270), endAngle: .degrees(180), clockwise: true)
        path.addLine(to: pt(56, 464))
        path.addArc(center: pt(68, 464), radius: r, startAngle: .degrees(180), endAngle: .degrees(90), clockwise: true)
        path.addLine(to: pt(96, 476))
        path.addArc(center: pt(96, 488), radius: r, startAngle: .degrees(270), endAngle: .degrees(360), clockwise: false)
        path.addLine(to: pt(108, 520))
        path.addArc(center: pt(96, 520), radius: r, startAngle: .degrees(0), endAngle: .degrees(90), clockwise: false)
        path.addLine(to: pt(12, 532))
        path.addArc(center: pt(12, 520), radius: r, startAngle: .degrees(90), endAngle: .degrees(180), clockwise: false)
        path.closeSubpath()

        guard isRight else { return path }
        let mirror = CGAffineTransform(translationX: rect.maxX + rect.minX, y: 0).scaledBy(x: -1, y: 1)
        return path.applying(mirror)
    }
}

/// Exact layer measurements in the 1024 x 1024 coordinate system of `OpusAppIcon.icon/Assets/*.svg`.
private enum OpusIconMetrics {
    struct PillSpec {
        let centerX: CGFloat
        let height: CGFloat
    }

    static let canvas: CGFloat = 1024
    static let tileCornerFraction: CGFloat = 0.224
    // 01_OuterGhostPills.svg: x=90..138 & x=886..934, y=402..622
    static let outerPillWidth: CGFloat = 48
    static let outerPillHeight: CGFloat = 220
    static let outerPillLeftCenterX: CGFloat = 114
    static let outerPillRightCenterX: CGFloat = 910
    // 02_BacklitStage_Optional.svg: x=206..818, y=206..818, r=124
    static let stageSize: CGFloat = 612
    static let stageCornerRadius: CGFloat = 124
    // 03_TealTrimBrackets.svg: left x=178..286, right x=738..846, y=246..778
    static let bracketWidth: CGFloat = 108
    static let bracketHeight: CGFloat = 532
    static let bracketLeftCenterX: CGFloat = 232
    static let bracketRightCenterX: CGFloat = 792
    // 04_CenterWaveformPills.svg: 5 pills, width=56
    static let centerPillWidth: CGFloat = 56
    static let centerPills: [PillSpec] = [
        PillSpec(centerX: 316, height: 320),
        PillSpec(centerX: 414, height: 532),
        PillSpec(centerX: 512, height: 232),
        PillSpec(centerX: 610, height: 424),
        PillSpec(centerX: 708, height: 232),
    ]
}

/// Start-screen hero logo built from the exact four layers of `OpusAppIcon.icon` rendered as native
/// Clear Liquid Glass (matching the Clear light icon appearance on the dark teal glow) with a slow,
/// GPU-only looping parallax motion that pauses automatically for Reduce Motion or hidden screens.
struct OpusGlassHeroLogo: View {
    var side: CGFloat = 160

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var isVisible = false

    private var pausesMotion: Bool {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if env["OPUS_PAUSE_AMBIENT_MOTION"] == "1" || env["XCTestConfigurationFilePath"] != nil {
            return true
        }
        #endif
        return reduceMotion || scenePhase != .active || !isVisible
    }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1.0 / 30.0, paused: pausesMotion)) { context in
            let elapsed = pausesMotion ? 0.0 : context.date.timeIntervalSinceReferenceDate
            layeredGlassIcon(at: elapsed)
        }
        .frame(width: side, height: side)
        .onAppear { isVisible = true }
        .onDisappear { isVisible = false }
        .accessibilityHidden(true)
    }

    @ViewBuilder
    private func layeredGlassIcon(at time: TimeInterval) -> some View {
        let s = side / OpusIconMetrics.canvas
        let centerY = side * 0.5
        let slow = time * (2.0 * .pi / 9.0)
        let wave = time * (2.0 * .pi / 6.5)

        let tileDriftY = time == 0 ? 0.0 : sin(slow) * (side * 0.010)
        let stageScale = time == 0 ? 1.0 : (1.0 + 0.014 * sin(slow + 0.7))
        let stageDriftY = time == 0 ? 0.0 : cos(slow) * (side * 0.008)
        let outerSpread = time == 0 ? 0.0 : sin(slow + 0.4) * (side * 0.011)
        let bracketSpread = time == 0 ? 0.0 : sin(slow + 1.4) * (side * 0.013)
        let bracketDriftY = time == 0 ? 0.0 : sin(slow + 1.1) * (side * 0.009)

        ZStack {
            // Base rounded squircle tile — clear Liquid Glass catching the subtle teal glow behind it
            Color.clear
                .frame(width: side, height: side)
                .glassEffect(
                    .clear.tint(.white.opacity(0.08)),
                    in: RoundedRectangle(cornerRadius: side * OpusIconMetrics.tileCornerFraction, style: .continuous)
                )

            // Layer 1: 01_OuterGhostPills.svg — two subtle clear glass side pills
            Color.clear
                .frame(width: OpusIconMetrics.outerPillWidth * s, height: OpusIconMetrics.outerPillHeight * s)
                .glassEffect(.clear.tint(.white.opacity(0.10)), in: Capsule(style: .continuous))
                .position(x: OpusIconMetrics.outerPillLeftCenterX * s, y: centerY)
                .offset(x: -outerSpread, y: -stageDriftY * 0.5)

            Color.clear
                .frame(width: OpusIconMetrics.outerPillWidth * s, height: OpusIconMetrics.outerPillHeight * s)
                .glassEffect(.clear.tint(.white.opacity(0.10)), in: Capsule(style: .continuous))
                .position(x: OpusIconMetrics.outerPillRightCenterX * s, y: centerY)
                .offset(x: outerSpread, y: stageDriftY * 0.5)

            // Layer 2: 02_BacklitStage_Optional.svg — crystal-clear inner rounded glass plate
            Color.clear
                .frame(width: OpusIconMetrics.stageSize * s, height: OpusIconMetrics.stageSize * s)
                .glassEffect(
                    .clear.tint(.white.opacity(0.06)),
                    in: RoundedRectangle(cornerRadius: OpusIconMetrics.stageCornerRadius * s, style: .continuous)
                )
                .scaleEffect(stageScale)
                .offset(y: stageDriftY)

            // Layer 3: 03_TealTrimBrackets.svg — clear frosted glass trim brackets gliding over the plate
            Color.clear
                .frame(width: OpusIconMetrics.bracketWidth * s, height: OpusIconMetrics.bracketHeight * s)
                .glassEffect(.clear.tint(.white.opacity(0.30)), in: OpusTrimBracketShape(isRight: false))
                .position(x: OpusIconMetrics.bracketLeftCenterX * s, y: centerY)
                .offset(x: -bracketSpread, y: bracketDriftY)

            Color.clear
                .frame(width: OpusIconMetrics.bracketWidth * s, height: OpusIconMetrics.bracketHeight * s)
                .glassEffect(.clear.tint(.white.opacity(0.30)), in: OpusTrimBracketShape(isRight: true))
                .position(x: OpusIconMetrics.bracketRightCenterX * s, y: centerY)
                .offset(x: bracketSpread, y: -bracketDriftY)

            // Layer 4: 04_CenterWaveformPills.svg — five luminous frosted-white Liquid Glass waveform pills
            ForEach(0..<OpusIconMetrics.centerPills.count, id: \.self) { index in
                let pill = OpusIconMetrics.centerPills[index]
                let phaseOffset = Double(index) * 0.78
                let scaleY = time == 0 ? 1.0 : (1.0 + 0.055 * sin(wave + phaseOffset))
                let barDriftY = time == 0 ? 0.0 : sin(wave + phaseOffset) * (side * 0.008)

                Capsule(style: .continuous)
                    .fill(Color.white.opacity(0.24))
                    .frame(width: OpusIconMetrics.centerPillWidth * s, height: pill.height * s)
                    .glassEffect(.regular.tint(.white.opacity(0.72)), in: Capsule(style: .continuous))
                    .shadow(color: .black.opacity(0.24), radius: max(1.5, 16 * s), y: max(1, 8 * s))
                    .scaleEffect(x: 1.0, y: scaleY)
                    .position(x: pill.centerX * s, y: centerY)
                    .offset(y: barDriftY)
            }
        }
        .frame(width: side, height: side)
        .offset(y: tileDriftY)
    }
}

/// Compact obsidian app-icon tile built from the exact four `OpusAppIcon.icon` layers, used when
/// an audio file has no embedded cover artwork and in the About header.
struct OpusAcousticTile: View {
    var side: CGFloat = 56
    var isPlaying: Bool = false

    var body: some View {
        let s = side / OpusIconMetrics.canvas
        let centerY = side * 0.5
        ZStack {
            LinearGradient(
                colors: [
                    Color(red: 0.09, green: 0.11, blue: 0.12),
                    Color(red: 0.03, green: 0.04, blue: 0.05),
                ],
                startPoint: .topLeading,
                endPoint: .bottomTrailing
            )
            RadialGradient(
                colors: [
                    OpusTheme.accent.opacity(isPlaying ? 0.34 : 0.22),
                    Color.clear,
                ],
                center: .center,
                startRadius: 1,
                endRadius: side * 0.62
            )

            // 01_OuterGhostPills
            Capsule(style: .continuous)
                .fill(Color.white.opacity(0.24))
                .frame(width: max(1.5, OpusIconMetrics.outerPillWidth * s), height: OpusIconMetrics.outerPillHeight * s)
                .position(x: OpusIconMetrics.outerPillLeftCenterX * s, y: centerY)
            Capsule(style: .continuous)
                .fill(Color.white.opacity(0.24))
                .frame(width: max(1.5, OpusIconMetrics.outerPillWidth * s), height: OpusIconMetrics.outerPillHeight * s)
                .position(x: OpusIconMetrics.outerPillRightCenterX * s, y: centerY)

            // 02_BacklitStage_Optional
            RoundedRectangle(cornerRadius: OpusIconMetrics.stageCornerRadius * s, style: .continuous)
                .fill(OpusTheme.accent.opacity(0.16))
                .frame(width: OpusIconMetrics.stageSize * s, height: OpusIconMetrics.stageSize * s)

            // 03_TealTrimBrackets (#12A594)
            OpusTrimBracketShape(isRight: false)
                .fill(OpusTheme.accent)
                .frame(width: OpusIconMetrics.bracketWidth * s, height: OpusIconMetrics.bracketHeight * s)
                .position(x: OpusIconMetrics.bracketLeftCenterX * s, y: centerY)
            OpusTrimBracketShape(isRight: true)
                .fill(OpusTheme.accent)
                .frame(width: OpusIconMetrics.bracketWidth * s, height: OpusIconMetrics.bracketHeight * s)
                .position(x: OpusIconMetrics.bracketRightCenterX * s, y: centerY)

            // 04_CenterWaveformPills
            ForEach(0..<OpusIconMetrics.centerPills.count, id: \.self) { index in
                let pill = OpusIconMetrics.centerPills[index]
                Capsule(style: .continuous)
                    .fill(Color.white.opacity(0.95))
                    .frame(width: max(1.8, OpusIconMetrics.centerPillWidth * s), height: pill.height * s)
                    .position(x: pill.centerX * s, y: centerY)
            }
        }
        .frame(width: side, height: side)
        .clipShape(RoundedRectangle(cornerRadius: side * OpusIconMetrics.tileCornerFraction, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: side * OpusIconMetrics.tileCornerFraction, style: .continuous)
                .strokeBorder(
                    LinearGradient(
                        colors: [Color.white.opacity(0.22), Color.white.opacity(0.06)],
                        startPoint: .topLeading,
                        endPoint: .bottomTrailing
                    ),
                    lineWidth: 0.75
                )
        }
        .accessibilityHidden(true)
    }
}

/// The file's own cover artwork, or the sculpted obsidian acoustic tile when it has none.
struct OpusArtworkTile: View {
    let store: ControlStore
    var side: CGFloat = 56
    @State private var image: UIImage?

    var body: some View {
        let playing = store.boolValue(for: "trim.play")
        Group {
            if let image {
                Image(uiImage: image)
                    .resizable()
                    .scaledToFill()
                    .frame(width: side, height: side)
                    .clipShape(RoundedRectangle(cornerRadius: side * 0.22, style: .continuous))
                    .overlay {
                        RoundedRectangle(cornerRadius: side * 0.22, style: .continuous)
                            .strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.5)
                    }
            } else {
                OpusAcousticTile(side: side, isPlaying: playing)
            }
        }
        .accessibilityHidden(true)
        .onChange(of: store.state.artworkDataUrl, initial: true) { _, dataURL in
            image = OpusFormat.decodeDataURLImage(dataURL)
        }
    }
}

// MARK: - Live Mini Waveform Strip (Content Hero on iPhone)

struct OpusMiniWaveformView: View {
    let peaks: [Float]
    let duration: Double
    let trimStart: Double
    let trimEnd: Double
    let playhead: Double
    let isPlaying: Bool
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        let highContrast = contrast == .increased
        Canvas { context, size in
            guard !peaks.isEmpty, size.width > 12, size.height > 8 else { return }
            let count = peaks.count
            let slotWidth = size.width / CGFloat(count)
            let barWidth = max(1.6, min(2.8, slotWidth * 0.52))
            let midY = size.height * 0.5
            let maxBarHeight = size.height - 4
            let safeDuration = max(duration, 0.001)
            let startFrac = CGFloat(min(max(trimStart / safeDuration, 0), 1))
            let endFrac = CGFloat(min(max(trimEnd / safeDuration, startFrac), 1))
            let playFrac = CGFloat(min(max(playhead / safeDuration, startFrac), endFrac))

            for idx in 0..<count {
                let frac = (CGFloat(idx) + 0.5) / CGFloat(count)
                let amp = CGFloat(max(0.10, min(1.0, peaks[idx])))
                let barHeight = max(3, amp * maxBarHeight)
                let x = frac * size.width - barWidth * 0.5
                let rect = CGRect(x: x, y: midY - barHeight * 0.5, width: barWidth, height: barHeight)
                let path = Path(roundedRect: rect, cornerRadius: barWidth * 0.5)
                let inRange = frac >= startFrac && frac <= endFrac
                let style: Color
                if inRange {
                    let played = frac <= playFrac && (isPlaying || playFrac > startFrac + 0.004)
                    style = played ? OpusTheme.accent : OpusTheme.accent.opacity(highContrast ? 0.82 : 0.58)
                } else {
                    style = Color.secondary.opacity(highContrast ? 0.42 : 0.22)
                }
                context.fill(path, with: .color(style))
            }

            if isPlaying || playFrac > startFrac + 0.004 {
                let x = min(max(playFrac * size.width, 1), size.width - 1)
                let line = Path(roundedRect: CGRect(x: x - 0.75, y: 1, width: 1.5, height: size.height - 2), cornerRadius: 0.75)
                context.fill(line, with: .color(Color.primary.opacity(highContrast ? 0.85 : 0.55)))
            }
        }
        .frame(height: 26)
        .accessibilityHidden(true)
    }
}

// MARK: - Source

/// Subtle Video Shrinker attribution link shown beneath the opened file header only when the opened file is a video.
struct OpusVideoShrinkerCredit: View {
    static let labelText = "powered by Video Shrinker"
    static let urlString = "https://shrinker.video"
    static var destinationURL: URL? { URL(string: urlString) }

    var body: some View {
        if let url = Self.destinationURL {
            Link(destination: url) {
                Text(Self.labelText)
                    .font(.caption)
                    .underline()
                    .foregroundStyle(.secondary)
            }
            .buttonStyle(.borderless)
            .accessibilityLabel(Self.labelText)
            .accessibilityHint("Opens Video Shrinker in your browser.")
            .accessibilityIdentifier("opus.videoShrinkerLink")
        }
    }
}

/// The open file: artwork, title, technical specs, instant preview toggle, and live acoustic contour.
struct OpusSourceRow: View {
    let store: ControlStore
    var showsInlinePlay: Bool = true
    var showsWaveform: Bool = true
    @Environment(\.dynamicTypeSize) private var typeSize

    private var document: ControlDocumentSummary { store.state.document }

    private var title: String {
        if !document.name.isEmpty { return document.name }
        return document.sourceName ?? ""
    }

    private var tagSummary: String {
        let artist = store.stringValue(for: "meta.artist").trimmingCharacters(in: .whitespacesAndNewlines)
        let album = store.stringValue(for: "meta.album").trimmingCharacters(in: .whitespacesAndNewlines)
        return [artist, album].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    private var detail: String {
        let codec = (document.codec ?? "").isEmpty ? nil : document.codec?.uppercased()
        return [OpusFormat.duration(document.duration), codec, OpusFormat.sampleRate(document.sampleRate), OpusFormat.fileSize(document.size)]
            .compactMap { $0 }
            .joined(separator: " · ")
    }

    var body: some View {
        let duration = store.control("trim.end")?.max ?? document.duration ?? 0
        let trimStart = store.doubleValue(for: "trim.start")
        let trimEnd = store.doubleValue(for: "trim.end")
        let playhead = store.doubleValue(for: "trim.position")
        let playControl = store.control("trim.play")
        let isPlaying = store.boolValue(for: "trim.play")

        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 14) {
                OpusArtworkTile(store: store, side: 56)
                VStack(alignment: .leading, spacing: 3) {
                    Text(title)
                        .font(.headline)
                        .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                        .accessibilityAddTraits(.isHeader)
                    if !tagSummary.isEmpty {
                        Text(tagSummary)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                            .accessibilityIdentifier("opus.tagSummary")
                    }
                    if !detail.isEmpty {
                        Text(OpusOutputSection.keepingPartsWhole(detail))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                            .minimumScaleFactor(0.82)
                    }
                    if store.isLoadedMediaVideo {
                        OpusVideoShrinkerCredit()
                    }
                }
                Spacer(minLength: 4)
                if let play = playControl,
                   OpusButtonRules.showsInlinePlay(
                       requested: showsInlinePlay,
                       playControlEnabled: play.isEnabled,
                       isBusy: store.isBusy
                   ) {
                    let playA11y = OpusButtonRules.inlinePlayAccessibility(isPlaying: isPlaying)
                    Button {
                        store.trigger(play.id, value: .bool(!isPlaying))
                    } label: {
                        Image(systemName: isPlaying ? "pause.fill" : "play.fill")
                            .font(.system(size: 14, weight: .semibold))
                            .foregroundStyle(isPlaying ? OpusTheme.accent : .primary)
                            .offset(x: isPlaying ? 0 : 1)
                            .frame(width: 38, height: 38)
                            .glassEffect(
                                isPlaying
                                    ? .regular.tint(OpusTheme.accent.opacity(0.22)).interactive()
                                    : .regular.interactive(),
                                in: Circle()
                            )
                    }
                    .buttonStyle(.borderless)
                    .accessibilityLabel(playA11y.label)
                    .accessibilityHint(playA11y.hint)
                    .accessibilityIdentifier("opus.sourcePlay")
                }
            }

            if OpusButtonRules.showsMiniWaveform(
                requested: showsWaveform,
                hasPeaks: !store.waveformPeaks.isEmpty,
                isInspecting: store.isInspecting,
                duration: duration
            ) {
                OpusMiniWaveformView(
                    peaks: store.waveformPeaks,
                    duration: duration,
                    trimStart: trimStart,
                    trimEnd: trimEnd > 0 ? trimEnd : duration,
                    playhead: playhead,
                    isPlaying: isPlaying
                )
            }

            if let trimmed = store.state.trimmedSummary, !trimmed.isEmpty {
                HStack(spacing: 5) {
                    Image(systemName: "timeline.selection")
                        .font(.caption2.weight(.semibold))
                        .accessibilityHidden(true)
                    Text(trimmed)
                        .font(.caption.weight(.medium))
                        .monospacedDigit()
                }
                .foregroundStyle(OpusTheme.accent)
                .accessibilityElement(children: .combine)
                .accessibilityIdentifier("opus.trimmedRange")
            }
        }
        .padding(.vertical, 4)
        .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.sourceRow")
    }
}

// MARK: - Progress and result

struct OpusInspectingRow: View {
    let store: ControlStore
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let message = OpusPhaseRules.inspectingMessage(
            statusText: store.effectiveStatusText,
            isError: store.effectiveStatusIsError
        )
        let rowLayout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(spacing: 12))
        rowLayout {
            HStack(spacing: 12) {
                ProgressView()
                    .tint(OpusTheme.accent)
                Text(message)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            if !typeSize.isAccessibilitySize {
                Spacer(minLength: 8)
            }
            if let reset = store.control("input.reset"), reset.isEnabled {
                Button("Cancel", role: .cancel) {
                    store.trigger(reset.id)
                }
                .buttonStyle(.borderless)
                .accessibilityHint("Stops reading this file and closes it.")
                .accessibilityIdentifier("opus.cancelInspect")
            }
        }
        .padding(.vertical, 4)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.inspectingRow")
    }
}

/// Full-screen minimal dark converting stage centered on one huge percentage in clear Liquid Glass numerals, like the
/// glass clock on the iPhone lock screen (his 9 Dec 15:09), over a subtle teal glow, with a floating glass Cancel bar.
struct OpusConvertingStage: View {
    let store: ControlStore
    var isWide: Bool = false

    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var headingText: String {
        OpusPhaseRules.convertingHeading(
            isConvertEnabled: store.isConvertEnabled,
            activeFormatLabel: store.activeFormatLabel
        )
    }

    private var telemetryText: String? {
        OpusPhaseRules.convertingTelemetry(progressText: store.state.progressText)
    }

    private var animatesNumericProgress: Bool {
        #if DEBUG
        if ProcessInfo.processInfo.environment["OPUS_PAUSE_AMBIENT_MOTION"] == "1" {
            return false
        }
        #endif
        return !reduceMotion
    }

    var body: some View {
        let (fraction, percent) = OpusPhaseRules.clampedProgress(store.state.progress)

        GeometryReader { proxy in
            let width = max(240, proxy.size.width.isFinite ? proxy.size.width : 390)
            let rawHeight = proxy.size.height.isFinite && proxy.size.height > 0 ? proxy.size.height : 680
            let effectiveSpan = min(width, max(200, rawHeight * 1.05))
            let numberSize: CGFloat = percent >= 100
                ? min(effectiveSpan * 0.34, isWide ? 196 : 136)
                : min(effectiveSpan * 0.46, isWide ? 248 : 176)
            let verticalSpacing: CGFloat = rawHeight < 340 ? 14 : 28
            let bottomPadding: CGFloat = rawHeight < 340 ? 12 : 32

            ZStack {
                RadialGradient(
                    colors: [
                        OpusTheme.accent.opacity(0.14 + 0.08 * fraction),
                        Color.clear,
                    ],
                    center: UnitPoint(x: 0.5, y: 0.45),
                    startRadius: 16,
                    endRadius: isWide ? 420 : 280
                )
                .ignoresSafeArea()
                .allowsHitTesting(false)

                VStack(spacing: verticalSpacing) {
                    OpusGlassNumber(percent: percent, size: numberSize)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Conversion progress")
                    .accessibilityValue("\(percent) percent")
                    .accessibilityIdentifier("opus.progressPercent")

                    VStack(spacing: 12) {
                        Capsule(style: .continuous)
                            .fill(Color.white.opacity(contrast == .increased ? 0.28 : 0.10))
                            .overlay(alignment: .leading) {
                                GeometryReader { bar in
                                    let barWidth = max(0, bar.size.width.isFinite ? bar.size.width : 0)
                                    let fillWidth = barWidth > 0
                                        ? (fraction > 0 ? min(barWidth, max(8, barWidth * fraction)) : min(barWidth, 14))
                                        : 0
                                    Capsule(style: .continuous)
                                        .fill(OpusTheme.accent)
                                        .frame(width: fillWidth)
                                        .opacity(fraction > 0 ? 1.0 : 0.45)
                                }
                            }
                            .frame(maxWidth: isWide ? 280 : 210)
                            .frame(height: 3)
                            .clipShape(Capsule(style: .continuous))

                        VStack(spacing: 4) {
                            Text(headingText)
                                .font(.subheadline.weight(.medium))
                                .foregroundStyle(.secondary)
                            if let telemetryText {
                                Text(telemetryText)
                                    .font(.footnote)
                                    .foregroundStyle(contrast == .increased ? .secondary : .tertiary)
                                    .monospacedDigit()
                            }
                            if !store.effectiveStatusIsError, !store.backgroundNotice.isEmpty {
                                Text(store.backgroundNotice)
                                    .font(.caption)
                                    .foregroundStyle(contrast == .increased ? .secondary : .tertiary)
                                    .multilineTextAlignment(.center)
                                    .padding(.top, 4)
                                    .accessibilityIdentifier("opus.backgroundNotice")
                            }
                        }
                    }
                }
                .padding(.horizontal, 28)
                .padding(.bottom, bottomPadding)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .safeAreaBar(edge: .bottom) {
            OpusConvertBar(store: store, maxButtonWidth: isWide ? 360 : nil)
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.progressRow")
    }
}

/// Zero-hit-testing UIKit anchor view behind the Share button so iPad popovers point directly at Share.
private struct OpusShareAnchorProbe: UIViewRepresentable {
    let store: ControlStore

    func makeUIView(context: Context) -> UIView {
        let view = UIView(frame: .zero)
        view.backgroundColor = .clear
        view.isUserInteractionEnabled = false
        view.isAccessibilityElement = false
        store.shareAnchorView = view
        return view
    }

    func updateUIView(_ uiView: UIView, context: Context) {
        store.shareAnchorView = uiView
    }
}

/// The finished file, how it compares to the source, and direct native Share and Save actions.
struct OpusResultRow: View {
    let store: ControlStore
    @State private var landed = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var document: ControlDocumentSummary { store.state.document }

    private var savingsBadge: OpusSavingsBadge? {
        OpusPhaseRules.savingsBadge(inputBytes: document.size, outputBytes: document.outputBytes)
    }

    private var conciseDetailLine: String {
        var parts: [String] = []
        if let before = OpusFormat.fileSize(document.size), let after = OpusFormat.fileSize(document.outputBytes) {
            parts.append("\(before) → \(after)")
        } else if let after = OpusFormat.fileSize(document.outputBytes) {
            parts.append(after)
        }
        if let summary = store.state.outputSummary, !summary.isEmpty {
            let tokens = summary.components(separatedBy: " · ")
            let specTokens = tokens.count > 1 ? Array(tokens.dropFirst()) : tokens
            parts.append(contentsOf: specTokens)
        }
        return OpusOutputSection.keepingPartsWhole(parts.joined(separator: " · "))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 12) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title2)
                    .foregroundStyle(OpusTheme.accent)
                    .symbolEffect(.bounce, value: landed)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 3) {
                    let titleHeaderLayout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .leading, spacing: 6))
                        : AnyLayout(HStackLayout(alignment: .center, spacing: 8))
                    titleHeaderLayout {
                        Text(document.outputName ?? "")
                            .font(.headline)
                            .lineLimit(typeSize.isAccessibilitySize ? 4 : 2)
                            .accessibilityAddTraits(.isHeader)
                        if !typeSize.isAccessibilitySize {
                            Spacer(minLength: 4)
                        }
                        if let badge = savingsBadge {
                            Text(badge.text)
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(badge.isSmaller ? OpusTheme.accent : .secondary)
                                .padding(.horizontal, 9)
                                .padding(.vertical, 4)
                                .background(
                                    badge.isSmaller ? OpusTheme.surfaceTint : Color(uiColor: .tertiarySystemFill),
                                    in: Capsule(style: .continuous)
                                )
                                .fixedSize()
                        }
                    }
                    if !conciseDetailLine.isEmpty {
                        Text(conciseDetailLine)
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                            .monospacedDigit()
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                            .minimumScaleFactor(0.82)
                            .accessibilityIdentifier("opus.outputSummary")
                    }
                }
            }

            if let saveNote = store.state.saveStatus, !saveNote.isEmpty {
                HStack(spacing: 6) {
                    if saveNote == "Saved to Files." {
                        Image(systemName: "checkmark")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(OpusTheme.accent)
                            .accessibilityHidden(true)
                    }
                    Text(saveNote)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("opus.saveStatus")
            }

            let actionLayout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(spacing: 10))
                : AnyLayout(HStackLayout(spacing: 10))
            GlassEffectContainer(spacing: 10) {
                actionLayout {
                    if let share = store.control("share") {
                        Button {
                            store.trigger(share.id)
                        } label: {
                            Label("Share", systemImage: "square.and.arrow.up")
                                .labelStyle(.titleAndIcon)
                                .fontWeight(.semibold)
                                .foregroundStyle(.white)
                                .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glass(OpusTheme.prominentGlass))
                        .background { OpusShareAnchorProbe(store: store) }
                        .disabled(!share.isEnabled)
                        .accessibilityHint("Opens the share sheet for the converted audio file.")
                        .accessibilityIdentifier("control.\(share.id)")
                    }
                    if let save = store.control("save") {
                        Button {
                            store.trigger(save.id)
                        } label: {
                            Label("Save", systemImage: "folder")
                                .labelStyle(.titleAndIcon)
                                .fontWeight(.medium)
                                .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                                .frame(maxWidth: .infinity)
                        }
                        .buttonStyle(.glass)
                        .disabled(!save.isEnabled)
                        .accessibilityLabel("Save to Files")
                        .accessibilityHint("Saves the converted audio file to a folder in Files.")
                        .accessibilityIdentifier("control.\(save.id)")
                    }
                }
            }
            .controlSize(.large)
        }
        .padding(.vertical, 6)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("opus.resultRow")
        .onAppear { if !reduceMotion { landed = true } }
    }
}

// MARK: - Output settings

/// Format, quality and channels. Uses native menus for multi-value pickers and a 1-tap segmented control for channels.
struct OpusOutputSection: View {
    let store: ControlStore

    /// Lines break only at the " · " separators, so "≈ 288 KB output" stays in one piece.
    static func keepingPartsWhole(_ summary: String) -> String {
        guard summary.contains(" · ") else { return summary }
        return summary.components(separatedBy: " · ")
            .map { $0.replacingOccurrences(of: " ", with: "\u{00A0}") }
            .joined(separator: " · ")
    }

    /// Combines technical encoding details (`fixedSummary`) with the estimated output size from `configSummary`
    /// without repeating the input file's size or input container format.
    static func conciseOutputSummary(fixed: String?, config: String?, formatNote: String?) -> String? {
        if let formatNote, !formatNote.isEmpty {
            return formatNote
        }
        let cleanFixed = fixed?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let cleanConfig = config?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let estimate: String? = cleanConfig
            .components(separatedBy: " · ")
            .first(where: { $0.contains("≈") })?
            .replacingOccurrences(of: " output", with: "")
            .trimmingCharacters(in: .whitespaces)

        if !cleanFixed.isEmpty {
            if let estimate, !estimate.isEmpty {
                return "\(cleanFixed) · \(estimate)"
            }
            return cleanFixed
        }
        return cleanConfig.isEmpty ? nil : cleanConfig
    }

    private var footerSummary: String? {
        Self.conciseOutputSummary(
            fixed: store.state.fixedSummary,
            config: store.state.configSummary,
            formatNote: store.state.formatStatus
        )
    }

    var body: some View {
        Section {
            if store.hasLoadedMedia, let convert = store.control("output.convert") {
                OpusConvertToggleRow(descriptor: convert, store: store)
            }
            if let format = store.control("format") {
                OpusChoiceRow(descriptor: format, store: store)
            }
            if let bitrate = store.control("bitrate"), !store.options(for: bitrate).isEmpty {
                OpusQualityRow(descriptor: bitrate, store: store)
            }
            if let channels = store.control("channels") {
                OpusChannelsRow(descriptor: channels, store: store)
            }
            if let track = store.control("input.track"), store.options(for: track).count > 1 {
                OpusChoiceRow(descriptor: track, store: store)
            }
        } header: {
            Text("Output")
        } footer: {
            if let footerSummary {
                Text(Self.keepingPartsWhole(footerSummary))
                    .monospacedDigit()
            }
        }
    }
}

/// The Convert switch: on by default. Off keeps the source codec, so format, quality and channels gray out
/// (the page disables them) and the primary button reads Save, which only trims or writes tags without re-encoding.
struct OpusConvertToggleRow: View {
    let descriptor: ControlDescriptor
    let store: ControlStore

    var body: some View {
        Toggle(isOn: Binding(
            get: { store.boolValue(for: descriptor.id) },
            set: { store.trigger(descriptor.id, value: .bool($0)) }
        )) {
            Label {
                Text(descriptor.label)
            } icon: {
                Image(systemName: descriptor.symbol ?? "arrow.triangle.2.circlepath")
                    .foregroundStyle(.secondary)
            }
        }
        .tint(OpusTheme.accent)
        .disabled(OpusButtonRules.isConvertToggleDisabled(controlEnabled: descriptor.isEnabled, isBusy: store.isBusy))
        .accessibilityHint("Turn off to trim or edit metadata without re-encoding.")
        .accessibilityIdentifier("control.\(descriptor.id)")
    }
}

struct OpusOutputSettingsSheet: View {
    let store: ControlStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                if store.registry == nil {
                    Section("Output") {
                        HStack(spacing: 12) {
                            ProgressView()
                                .tint(OpusTheme.accent)
                            Text("Loading output settings…")
                                .foregroundStyle(.secondary)
                        }
                    }
                } else {
                    OpusOutputSection(store: store)
                }
            }
            .navigationTitle("Output Settings")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                        .accessibilityHint("Closes Output Settings.")
                        .accessibilityIdentifier("opus.outputSettingsDone")
                }
            }
        }
        .tint(OpusTheme.accent)
        .preferredColorScheme(.dark)
        .presentationDetents([.medium, .large])
    }
}

struct OpusChoiceRow: View {
    let descriptor: ControlDescriptor
    let store: ControlStore

    private static let titles: [String: String] = [
        "format": "Format", "bitrate": "Quality", "channels": "Channels", "input.track": "Audio Track",
    ]

    var body: some View {
        let options = store.options(for: descriptor)
        Picker(selection: Binding(
            get: { store.stringValue(for: descriptor.id) },
            set: { store.trigger(descriptor.id, value: .string($0)) }
        )) {
            ForEach(options) { option in
                Text(option.label)
                    .tag(option.id)
                    .selectionDisabled(!option.isEnabled)
                    .accessibilityIdentifier("option.\(descriptor.id).\(option.id)")
            }
        } label: {
            Label {
                Text(Self.titles[descriptor.id] ?? descriptor.label)
            } icon: {
                Image(systemName: descriptor.symbol ?? "slider.horizontal.3")
                    .foregroundStyle(.secondary)
            }
        }
        .pickerStyle(.menu)
        .tint(OpusTheme.accent)
        .disabled(!descriptor.isEnabled)
        .accessibilityHint(descriptor.id == "input.track" ? "Selects which audio track from the source file to convert." : "Selects the output audio format.")
        .accessibilityIdentifier("control.\(descriptor.id)")
    }
}

/// Native Quality selector presenting the exact Android bitrate options grouped into two sections
/// (Speech Compression and Bitrate) whenever speech compression options are available for the format.
struct OpusQualityRow: View {
    let descriptor: ControlDescriptor
    let store: ControlStore
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let options = store.options(for: descriptor)
        let selectedId = store.stringValue(for: descriptor.id)
        let speechOptions = options.filter(\.isSpeechCompression)
        let standardOptions = options.filter { !$0.isSpeechCompression }
        let selectedLabel = options.first(where: { $0.id == selectedId })?.label ?? selectedId

        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                qualityRowTitle
                qualityMenu(
                    options: options,
                    speechOptions: speechOptions,
                    standardOptions: standardOptions,
                    selectedId: selectedId,
                    selectedLabel: selectedLabel
                )
            }
        } else {
            LabeledContent {
                qualityMenu(
                    options: options,
                    speechOptions: speechOptions,
                    standardOptions: standardOptions,
                    selectedId: selectedId,
                    selectedLabel: selectedLabel
                )
            } label: {
                qualityRowTitle
            }
        }
    }

    private var qualityRowTitle: some View {
        Label {
            Text("Quality")
        } icon: {
            Image(systemName: descriptor.symbol ?? "dial.medium")
                .foregroundStyle(.secondary)
        }
    }

    private func qualityMenu(
        options: [ControlOption],
        speechOptions: [ControlOption],
        standardOptions: [ControlOption],
        selectedId: String,
        selectedLabel: String
    ) -> some View {
        Menu {
            if !speechOptions.isEmpty {
                Section("Speech Compression") {
                    ForEach(speechOptions) { option in
                        optionRow(option, selectedId: selectedId)
                    }
                }
                Section("Bitrate") {
                    ForEach(standardOptions) { option in
                        optionRow(option, selectedId: selectedId)
                    }
                }
            } else {
                ForEach(options) { option in
                    optionRow(option, selectedId: selectedId)
                }
            }
        } label: {
            HStack(spacing: 4) {
                Text(selectedLabel)
                    .lineLimit(typeSize.isAccessibilitySize ? 2 : 1)
                    .minimumScaleFactor(0.85)
                    .monospacedDigit()
                Image(systemName: "chevron.up.chevron.down")
                    .font(.caption2.weight(.semibold))
                    .accessibilityHidden(true)
            }
            .foregroundStyle(descriptor.isEnabled ? OpusTheme.accent : .secondary)
        }
        .disabled(!descriptor.isEnabled)
        .accessibilityLabel("Quality")
        .accessibilityValue(selectedLabel)
        .accessibilityHint("Selects the output bitrate or speech compression preset.")
        .accessibilityIdentifier("control.\(descriptor.id)")
    }

    private func optionRow(_ option: ControlOption, selectedId: String) -> some View {
        Toggle(isOn: Binding(
            get: { selectedId == option.id },
            set: { _ in
                store.trigger(descriptor.id, value: .string(option.id))
            }
        )) {
            Text(option.label)
        }
        .disabled(!option.isEnabled)
        .accessibilityHint("Selects \(option.label) output quality.")
        .accessibilityIdentifier("option.\(descriptor.id).\(option.id)")
    }
}

struct OpusChannelsRow: View {
    let descriptor: ControlDescriptor
    let store: ControlStore
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let options = store.options(for: descriptor)
        if typeSize.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                channelsLabel
                channelsPicker(options: options)
            }
        } else {
            LabeledContent {
                channelsPicker(options: options)
                    .fixedSize()
            } label: {
                channelsLabel
            }
        }
    }

    private var channelsLabel: some View {
        Label {
            Text("Channels")
        } icon: {
            Image(systemName: descriptor.symbol ?? "hifispeaker.2")
                .foregroundStyle(.secondary)
        }
    }

    private func channelsPicker(options: [ControlOption]) -> some View {
        Picker("Channels", selection: Binding(
            get: { store.stringValue(for: descriptor.id) },
            set: { store.trigger(descriptor.id, value: .string($0)) }
        )) {
            ForEach(options) { option in
                Text(option.label)
                    .tag(option.id)
                    .accessibilityIdentifier("option.\(descriptor.id).\(option.id)")
            }
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .disabled(!descriptor.isEnabled)
        .accessibilityLabel("Channels")
        .accessibilityHint("Switches between mono and stereo output.")
        .accessibilityIdentifier("control.\(descriptor.id)")
    }
}

// MARK: - Trim

@MainActor
enum OpusTrimSummary {
    static func isTrimmed(_ store: ControlStore) -> Bool {
        if let trimmed = store.state.trimmedSummary, !trimmed.isEmpty {
            return true
        }
        guard let start = store.control("trim.start"), let end = store.control("trim.end") else { return false }
        let duration = end.max ?? store.state.document.duration ?? 0
        guard duration > 0 else { return false }
        let from = store.doubleValue(for: start.id), to = store.doubleValue(for: end.id)
        return from > 0.001 || to < duration - 0.001
    }

    static func text(_ store: ControlStore) -> String {
        if let trimmed = store.state.trimmedSummary, !trimmed.isEmpty {
            return trimmed
        }
        guard let start = store.control("trim.start"), let end = store.control("trim.end") else { return "" }
        let duration = end.max ?? store.state.document.duration ?? 0
        let from = store.doubleValue(for: start.id), to = store.doubleValue(for: end.id)
        if from <= 0.001 && (duration <= 0 || to >= duration - 0.001) { return "Full Length" }
        return "\(OpusFormat.timeMs(from)) → \(OpusFormat.timeMs(to))"
    }
}

/// Unified acoustic Trim Studio: live clock, waveform trim rail with teal brackets, precision Start/End
/// editors, Liquid Glass playhead transport, and inline step/reset bar inside one clean card.
struct OpusTrimForm: View {
    let store: ControlStore
    /// The Trim page has the word in its title already.
    var showsHeader = true

    @State private var tapHapticCounter = 0
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var duration: Double {
        store.control("trim.end")?.max ?? store.state.document.duration ?? 0
    }

    private var currentStepLabel: String {
        guard let stepDesc = store.control("trim.step") else { return "1 s" }
        let selectedId = store.stringValue(for: stepDesc.id)
        if let match = store.options(for: stepDesc).first(where: { $0.id == selectedId }) {
            return match.label
        }
        return "1 s"
    }

    var body: some View {
        let trimEnabled = (store.control("trim.start")?.isEnabled ?? false) && duration > 0
        let trimStart = store.doubleValue(for: "trim.start")
        let trimEnd = store.doubleValue(for: "trim.end")
        let effectiveEnd = trimEnd > 0 ? trimEnd : duration
        let playhead = store.doubleValue(for: "trim.position")
        let scanDirection = store.state.scanDirection ?? 0
        let scanRate = max(2, store.state.scanRate ?? 2)
        let shownPosition = min(max(playhead, trimStart), max(trimStart, effectiveEnd))
        let keptDuration = max(0, effectiveEnd - trimStart)
        let isTrimmed = OpusTrimSummary.isTrimmed(store)
        let edgeLayout = typeSize >= .xxLarge
            ? AnyLayout(VStackLayout(spacing: 14))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 12))

        Section {
            VStack(spacing: 10) {
                HStack(alignment: .center, spacing: 8) {
                    Text(OpusFormat.timeMs(shownPosition))
                        .font(.system(.subheadline, design: .monospaced).weight(.semibold))
                        .foregroundStyle(.primary)
                        .monospacedDigit()
                        .accessibilityLabel("Current playback position")
                        .accessibilityValue(OpusFormat.timeMs(shownPosition))
                        .accessibilityIdentifier("opus.trimCurrent")

                    if scanDirection != 0 {
                        HStack(spacing: 3) {
                            Image(systemName: scanDirection < 0 ? "backward.fill" : "forward.fill")
                                .font(.caption2)
                                .accessibilityHidden(true)
                            Text("\(scanRate)×")
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                        }
                        .foregroundStyle(OpusTheme.accent)
                        .padding(.horizontal, 7)
                        .padding(.vertical, 3)
                        .background(OpusTheme.surfaceTint, in: Capsule(style: .continuous))
                    }

                    Spacer(minLength: 4)

                    if duration > 0 {
                        Text(isTrimmed ? "\(OpusFormat.preciseTime(keptDuration)) kept" : OpusFormat.preciseTime(keptDuration))
                            .font(.caption.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(isTrimmed ? OpusTheme.accent : .secondary)
                            .padding(.horizontal, 8)
                            .padding(.vertical, 3)
                            .background(
                                isTrimmed ? OpusTheme.surfaceTint : Color(uiColor: .tertiarySystemFill),
                                in: Capsule(style: .continuous)
                            )
                            .contentTransition(reduceMotion ? .identity : .numericText())
                            .animation(reduceMotion ? nil : .snappy, value: keptDuration)
                    }
                }
                .padding(.horizontal, 4)

                OpusPlayheadRail(
                    duration: duration,
                    trimStart: trimStart,
                    trimEnd: effectiveEnd,
                    position: playhead,
                    isEnabled: trimEnabled,
                    onDragStart: { pos in store.trigger("trim.position", value: .string("dragStart:\(pos)")) },
                    onDragMove: { pos in store.trigger("trim.position", value: .string("dragMove:\(pos)")) },
                    onDragEnd: { pos in store.trigger("trim.position", value: .string("dragEnd:\(pos)")) },
                    onDragCancel: { store.trigger("trim.position", value: .string("dragCancel")) },
                    onStep: { mult in store.trigger("trim.scan", value: .string("step:\(mult)")) },
                    onJump: { pos in store.trigger("trim.position", value: .number(pos)) }
                )
                .frame(height: 34)

                OpusTrimRail(
                    duration: duration,
                    trimStart: trimStart,
                    trimEnd: effectiveEnd,
                    playhead: shownPosition,
                    peaks: store.waveformPeaks,
                    isEnabled: trimEnabled,
                    onDragStart: { edge, val in store.trigger("trim.\(edge.rawValue)", value: .string("dragStart:\(val)")) },
                    onDragMove: { edge, val in store.trigger("trim.\(edge.rawValue)", value: .string("dragMove:\(val)")) },
                    onDragEnd: { edge, val in store.trigger("trim.\(edge.rawValue)", value: .string("dragEnd:\(val)")) },
                    onDragCancel: { edge in store.trigger("trim.\(edge.rawValue)", value: .string("dragCancel")) },
                    onStep: { edge, mult in store.trigger("trim.nudge", value: .string("\(edge.rawValue):\(mult)")) },
                    onJump: { edge, val in store.trigger("trim.\(edge.rawValue)", value: .number(val)) }
                )
                .frame(height: 64)

                edgeLayout {
                    if let startDesc = store.control("trim.start") {
                        OpusTrimEdgeRow(edge: .start, descriptor: startDesc, store: store, tapHapticCounter: $tapHapticCounter)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    if let endDesc = store.control("trim.end") {
                        OpusTrimEdgeRow(edge: .end, descriptor: endDesc, store: store, tapHapticCounter: $tapHapticCounter)
                            .frame(maxWidth: .infinity, alignment: .trailing)
                    }
                }
                .padding(.top, 2)

                if let trimError = store.state.trimStatus, !trimError.isEmpty {
                    Label {
                        Text(trimError)
                            .font(.footnote)
                    } icon: {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .foregroundStyle(.orange)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 4)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("opus.trimStatus")
                }

                HStack(spacing: 28) {
                    OpusHoldIconButton(
                        identifier: "control.trim.rewind",
                        label: "Rewind",
                        hint: "Tap to step back, hold to rewind at 2x, or tap then hold for 4x.",
                        idleSymbol: "backward",
                        activeSymbol: "backward.fill",
                        pointSize: 21,
                        weight: .regular,
                        showsPillBackground: false,
                        isEnabled: trimEnabled,
                        isExternallyActive: scanDirection < 0,
                        onBegan: { store.trigger("trim.scan", value: .string("down:-1")) },
                        onEnded: { store.trigger("trim.scan", value: .string("up:-1")) },
                        onCancelled: { store.trigger("trim.scan", value: .string("cancel:-1")) },
                        onAccessibilityTap: { store.trigger("trim.scan", value: .string("step:-1")) }
                    )
                    .frame(width: 48, height: 48)

                    if let play = store.control("trim.play") {
                        let playing = store.boolValue(for: play.id)
                        OpusPlayCenterButton(
                            identifier: "control.\(play.id)",
                            isPlaying: playing,
                            isEnabled: play.isEnabled,
                            onTap: { store.trigger(play.id, value: .bool(!playing)) }
                        )
                        .frame(width: 64, height: 64)
                        .glassEffect(
                            playing
                                ? .regular.tint(OpusTheme.accent.opacity(0.24)).interactive()
                                : .regular.interactive(),
                            in: Circle()
                        )
                    }

                    OpusHoldIconButton(
                        identifier: "control.trim.forward",
                        label: "Forward",
                        hint: "Tap to step forward, hold to scan at 2x, or tap then hold for 4x.",
                        idleSymbol: "forward",
                        activeSymbol: "forward.fill",
                        pointSize: 21,
                        weight: .regular,
                        showsPillBackground: false,
                        isEnabled: trimEnabled,
                        isExternallyActive: scanDirection > 0,
                        onBegan: { store.trigger("trim.scan", value: .string("down:1")) },
                        onEnded: { store.trigger("trim.scan", value: .string("up:1")) },
                        onCancelled: { store.trigger("trim.scan", value: .string("cancel:1")) },
                        onAccessibilityTap: { store.trigger("trim.scan", value: .string("step:1")) }
                    )
                    .frame(width: 48, height: 48)
                }
                .padding(.top, 4)

                Divider()
                    .padding(.top, 2)

                let stepRowLayout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                    : AnyLayout(HStackLayout(spacing: 12))
                stepRowLayout {
                    if let stepDesc = store.control("trim.step") {
                        Button {
                            tapHapticCounter += 1
                            store.trigger(stepDesc.id, value: .string("next"))
                        } label: {
                            HStack(spacing: 6) {
                                Text("Step")
                                    .foregroundStyle(.secondary)
                                Text(currentStepLabel)
                                    .fontWeight(.semibold)
                                    .monospacedDigit()
                                    .foregroundStyle(OpusTheme.accent)
                                    .contentTransition(reduceMotion ? .identity : .numericText())
                                    .animation(reduceMotion ? nil : .snappy, value: currentStepLabel)
                            }
                            .font(.subheadline)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(Color(uiColor: .tertiarySystemFill), in: Capsule(style: .continuous))
                        }
                        .buttonStyle(.borderless)
                        .disabled(!stepDesc.isEnabled)
                        .accessibilityLabel("Trim Step")
                        .accessibilityValue(currentStepLabel)
                        .accessibilityHint("Cycles the nudge and scan step size.")
                        .accessibilityIdentifier("control.\(stepDesc.id)")
                    }

                    if !typeSize.isAccessibilitySize {
                        Spacer(minLength: 8)
                    }

                    if let reset = store.control("trim.reset") {
                        Button {
                            tapHapticCounter += 1
                            store.trigger(reset.id)
                        } label: {
                            Label("Use Full Length", systemImage: "arrow.left.and.right")
                                .font(.subheadline.weight(isTrimmed ? .medium : .regular))
                                .foregroundStyle(isTrimmed ? OpusTheme.accent : .secondary)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 7)
                        }
                        .buttonStyle(.borderless)
                        .disabled(!reset.isEnabled)
                        .accessibilityHint("Resets trim start and end to keep the entire recording.")
                        .accessibilityIdentifier("control.\(reset.id)")
                    }
                }
            }
            .padding(.vertical, 6)
            .alignmentGuide(.listRowSeparatorLeading) { _ in 0 }
        } header: {
            if showsHeader { Text("Trim") }
        }
        .sensoryFeedback(.impact(weight: .light), trigger: tapHapticCounter)
    }
}

struct OpusTrimPage: View {
    let store: ControlStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            OpusTrimForm(store: store, showsHeader: false)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Trim")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    dismiss()
                }
                .accessibilityHint("Returns to the file view.")
                .accessibilityIdentifier("opus.trimDone")
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
                .accessibilityHint("Dismisses the keyboard.")
                .accessibilityIdentifier("opus.keyboardDone")
            }
        }
        .onDisappear {
            store.trigger("trim.play", value: .bool(false))
        }
    }
}

// MARK: - Details (tags and artwork)

@MainActor
enum OpusDetailsSummary {
    static func text(_ store: ControlStore) -> String {
        let filled = store.controls(inGroup: "metadata").filter {
            $0.kind == .text
                && $0.id != "meta.filename"
                && !store.stringValue(for: $0.id).trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
        }
        let hasArt = store.hasArtwork
        guard let first = filled.first else {
            return hasArt ? "Artwork" : "None"
        }
        let value = store.stringValue(for: first.id).trimmingCharacters(in: .whitespacesAndNewlines)
        let tagText = filled.count > 1 ? "\(value), +\(filled.count - 1)" : value
        return hasArt ? "\(tagText) · Artwork" : tagText
    }
}

struct OpusDetailsForm: View {
    let store: ControlStore
    @State private var confirmsClear = false
    @State private var showsAdvanced = false

    var body: some View {
        let allFields = store.controls(inGroup: "metadata").filter { $0.kind == .text }
        let primaryFields = allFields.filter { ControlStore.primaryMetadataIds.contains($0.id) }
        let advancedFields = allFields.filter { !ControlStore.primaryMetadataIds.contains($0.id) }
        let secondaryCount = store.filledSecondaryTagCount

        Section {
            HStack(spacing: 16) {
                OpusArtworkTile(store: store, side: 68)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Cover Artwork")
                        .font(.subheadline.weight(.medium))
                    HStack(spacing: 16) {
                        if let pick = store.control("artwork.pick") {
                            Menu {
                                Button {
                                    store.pickArtworkFromPhotos?()
                                } label: {
                                    Label("Choose from Photos", systemImage: "photo.on.rectangle")
                                }
                                .accessibilityHint("Picks a cover image from Photos.")
                                Button {
                                    store.trigger(pick.id)
                                } label: {
                                    Label("Choose from Files", systemImage: "folder")
                                }
                                .accessibilityHint("Picks a cover image from Files.")
                            } label: {
                                Text(store.hasArtwork ? "Replace" : "Choose Artwork")
                                    .font(.subheadline.weight(.medium))
                            }
                            .disabled(!pick.isEnabled)
                            .accessibilityLabel(store.hasArtwork ? "Replace Artwork" : "Choose Artwork")
                            .accessibilityHint("Chooses a cover image from Photos or Files.")
                            .accessibilityIdentifier("control.\(pick.id)")
                        }
                        if let clear = store.control("artwork.clear"), clear.isEnabled {
                            Button("Remove", role: .destructive) { store.trigger(clear.id) }
                                .font(.subheadline)
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Remove cover artwork")
                                .accessibilityHint("Removes the attached cover image.")
                                .accessibilityIdentifier("control.\(clear.id)")
                        }
                    }
                }
            }
            .padding(.vertical, 2)
            if let artworkError = store.state.artworkStatus, !artworkError.isEmpty {
                Label {
                    Text(artworkError)
                        .font(.footnote)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                .accessibilityIdentifier("opus.artworkStatus")
            }
        } header: {
            Text("Details")
        }
        Section {
            ForEach(primaryFields) { descriptor in
                OpusTagField(descriptor: descriptor, store: store)
            }
            if !advancedFields.isEmpty {
                DisclosureGroup(isExpanded: $showsAdvanced) {
                    ForEach(advancedFields) { descriptor in
                        OpusTagField(descriptor: descriptor, store: store)
                    }
                } label: {
                    HStack {
                        Text("More Tags")
                        if secondaryCount > 0 {
                            Spacer()
                            Text("\(secondaryCount)")
                                .font(.caption.weight(.semibold))
                                .monospacedDigit()
                                .foregroundStyle(OpusTheme.accent)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 2)
                                .background(OpusTheme.surfaceTint, in: Capsule(style: .continuous))
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityHint(showsAdvanced ? "Collapses additional metadata fields." : "Shows additional metadata fields such as genre, year, track number, and lyrics.")
                    .accessibilityIdentifier("opus.detailsAdvanced")
                }
            }
        }
        if let reset = store.control("metadata.reset") {
            Section {
                Button("Clear Details", role: .destructive) { confirmsClear = true }
                    .disabled(!reset.isEnabled || !store.hasEditableDetails)
                    .accessibilityHint("Clears all editable metadata tags and cover artwork after confirmation.")
                    .accessibilityIdentifier("control.\(reset.id)")
                    // Typed tags are lost, so it asks once.
                    .confirmationDialog("Clear the title, artist and every other detail?", isPresented: $confirmsClear,
                                        titleVisibility: .visible) {
                        Button("Clear Details", role: .destructive) {
                            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                            store.trigger(reset.id)
                        }
                    }
            }
        }
    }
}

struct OpusDetailsPage: View {
    let store: ControlStore
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        Form {
            OpusDetailsForm(store: store)
        }
        .scrollDismissesKeyboard(.interactively)
        .navigationTitle("Details")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .confirmationAction) {
                Button("Done") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                    dismiss()
                }
                .accessibilityHint("Returns to the file view.")
                .accessibilityIdentifier("opus.detailsDone")
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button("Done") {
                    UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                }
                .accessibilityHint("Dismisses the keyboard.")
                .accessibilityIdentifier("opus.keyboardDone")
            }
        }
    }
}

/// A tag field that keeps what the person is typing while each edit goes to the page. The page's value
/// is taken only while the field is not focused, so a late reply never overwrites newer typing.
struct OpusTagField: View {
    let descriptor: ControlDescriptor
    let store: ControlStore
    @State private var draft = ""
    @State private var lastSentDraft: String?
    @FocusState private var isFocused: Bool
    @Environment(\.dynamicTypeSize) private var typeSize

    private var keyboardType: UIKeyboardType {
        switch descriptor.inputKind {
        case "integer":
            return .numberPad
        case "date":
            return .numbersAndPunctuation
        default:
            return .default
        }
    }

    private var disablesAutoTextTransforms: Bool {
        descriptor.inputKind == "filename" || descriptor.inputKind == "date" || descriptor.inputKind == "integer"
    }

    private var sourceIdentityKey: String {
        "\(store.state.document.sourceName ?? "")|\(store.state.document.size ?? 0)"
    }

    var body: some View {
        let pageValue = store.stringValue(for: descriptor.id)
        Group {
            if descriptor.inputKind == "multiline" {
                VStack(alignment: .leading, spacing: 6) {
                    Text(descriptor.label)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    TextField(descriptor.label, text: $draft, axis: .vertical)
                        .lineLimit(3...8)
                        .multilineTextAlignment(.leading)
                        .focused($isFocused)
                        .accessibilityLabel(descriptor.label)
                        .accessibilityHint("Edits \(descriptor.label.lowercased()) for the converted file.")
                        .accessibilityIdentifier("control.\(descriptor.id)")
                }
                .padding(.vertical, 2)
            } else if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: 6) {
                    Text(descriptor.label)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    singleLineField(alignment: .leading)
                }
                .padding(.vertical, 2)
            } else {
                LabeledContent(descriptor.label) {
                    singleLineField(alignment: .trailing)
                }
            }
        }
        .disabled(!descriptor.isEnabled)
        .onAppear {
            draft = pageValue
            lastSentDraft = nil
        }
        .onChange(of: sourceIdentityKey) { _, _ in
            isFocused = false
            lastSentDraft = nil
            draft = store.stringValue(for: descriptor.id)
        }
        .onChange(of: pageValue) { _, newValue in
            if !isFocused {
                draft = newValue
                lastSentDraft = nil
            } else if newValue.isEmpty && lastSentDraft != "" && !draft.isEmpty {
                // External reset (such as Clear Details) cleared the tag while this field held focus.
                lastSentDraft = ""
                draft = ""
            }
        }
        .onChange(of: draft) { _, newValue in
            if newValue != pageValue {
                lastSentDraft = newValue
                store.trigger(descriptor.id, value: .string(newValue))
            }
        }
        .onChange(of: isFocused) { _, focused in
            if !focused {
                lastSentDraft = nil
                draft = store.stringValue(for: descriptor.id)
            }
        }
    }

    private func singleLineField(alignment: TextAlignment) -> some View {
        TextField(descriptor.label, text: $draft)
            .keyboardType(keyboardType)
            .textInputAutocapitalization(disablesAutoTextTransforms ? .never : .sentences)
            .autocorrectionDisabled(disablesAutoTextTransforms)
            .multilineTextAlignment(alignment)
            .focused($isFocused)
            .accessibilityLabel(descriptor.label)
            .accessibilityHint("Edits \(descriptor.label.lowercased()) for the converted file.")
            .accessibilityIdentifier("control.\(descriptor.id)")
    }
}

// MARK: - Edit links (Trim and Details)

struct OpusEditSection: View {
    let store: ControlStore
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let trimmed = OpusTrimSummary.isTrimmed(store)
        Section {
            if store.control("trim.start") != nil {
                NavigationLink(value: OpusNarrowRoute.trim) {
                    LabeledContent {
                        Text(OpusTrimSummary.text(store))
                            .monospacedDigit()
                            .foregroundStyle(trimmed ? OpusTheme.accent : .secondary)
                    } label: {
                        Label {
                            Text("Trim")
                        } icon: {
                            Image(systemName: "timeline.selection")
                                .foregroundStyle(trimmed ? OpusTheme.accent : .secondary)
                        }
                    }
                }
                .accessibilityHint("Opens waveform trim and audio preview controls.")
                .accessibilityIdentifier("opus.trimLink")
            }
            if !store.controls(inGroup: "metadata").isEmpty {
                NavigationLink(value: OpusNarrowRoute.details) {
                    LabeledContent {
                        Text(OpusDetailsSummary.text(store))
                            .lineLimit(typeSize.isAccessibilitySize ? 3 : 1)
                    } label: {
                        Label {
                            Text("Details")
                        } icon: {
                            Image(systemName: "tag")
                                .foregroundStyle(.secondary)
                        }
                    }
                }
                .accessibilityHint("Opens metadata tags and cover artwork.")
                .accessibilityIdentifier("opus.detailsLink")
            }
        }
        .disabled(store.isBusy)
    }
}

// MARK: - Status

/// An error or notice the page reported. Nothing when all is well or while another row already shows the same message.
struct OpusStatusSection: View {
    let store: ControlStore

    var body: some View {
        switch OpusPhaseRules.statusBanner(
            statusText: store.effectiveStatusText,
            isError: store.effectiveStatusIsError,
            isInspecting: store.isInspecting,
            hasCompletedOutput: store.hasCompletedOutput,
            saveStatus: store.state.saveStatus
        ) {
        case .error(let text):
            Section {
                Label {
                    Text(text)
                } icon: {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .foregroundStyle(.orange)
                }
                .accessibilityIdentifier("opus.statusError")
            }
        case .notice(let text):
            Section {
                Label {
                    Text(text)
                } icon: {
                    Image(systemName: "info.circle")
                        .foregroundStyle(.secondary)
                }
                .accessibilityIdentifier("opus.statusNotice")
            }
        case nil:
            EmptyView()
        }
    }
}

/// What iOS allows in the background, said once under the conversion, and only when iOS declined to carry it on
/// (Low Power Mode, for one) or stopped it. Nothing is said while iOS carries it on.
struct OpusBackgroundFooter: View {
    let store: ControlStore

    var body: some View {
        if OpusPhaseRules.showsBackgroundFooter(
            isError: store.effectiveStatusIsError,
            hasCompletedOutput: store.hasCompletedOutput,
            backgroundExpired: store.state.background?.expired,
            backgroundNotice: store.backgroundNotice
        ) {
            Text(store.backgroundNotice)
                .accessibilityIdentifier("opus.backgroundNotice")
        }
    }
}

// MARK: - Convert / Cancel / Done Floating Glass Bar

/// Floating Liquid Glass action bar at the bottom of the screen. Morphs cleanly across Ready ("Convert"),
/// Converting ("Cancel"), and Done ("Convert Again" or "Convert to <Format>" alongside "New File").
struct OpusConvertBar: View {
    let store: ControlStore
    var maxButtonWidth: CGFloat? = nil
    @Environment(\.dynamicTypeSize) private var typeSize

    private var barState: OpusConvertBarState {
        OpusButtonRules.convertBarState(
            isConverting: store.isConverting,
            hasLoadedMedia: store.hasLoadedMedia,
            isBusy: store.isBusy,
            hasCompletedOutput: store.hasCompletedOutput,
            isConvertEnabled: store.isConvertEnabled,
            settingsChanged: store.hasSettingsChangedSinceCompletion,
            hasQueuedFile: store.state.hasQueuedFile == true,
            activeFormatLabel: store.activeFormatLabel,
            convertControl: store.control("convert").map { ($0.id, $0.isEnabled) },
            cancelControl: store.control("cancel").map { ($0.id, $0.isEnabled) },
            resetControl: store.control("input.reset").map { ($0.id, $0.isEnabled) }
        )
    }

    var body: some View {
        switch barState {
        case .hidden:
            EmptyView()
        case .canceling(let cancel):
            barContainer {
                Button(role: .cancel) {
                    store.trigger(cancel.controlId)
                } label: {
                    title(cancel.title)
                }
                .buttonStyle(.glass)
                .controlSize(.extraLarge)
                .disabled(!cancel.isEnabled)
                .accessibilityHint(cancel.accessibilityHint)
                .accessibilityIdentifier("control.\(cancel.controlId)")
            }
        case .ready(let primary):
            barContainer {
                primaryButton(primary)
                    .controlSize(.extraLarge)
            }
        case .completed(let primary, let secondary):
            barContainer {
                let completedBarLayout = typeSize.isAccessibilitySize
                    ? AnyLayout(VStackLayout(spacing: 10))
                    : AnyLayout(HStackLayout(spacing: 10))
                GlassEffectContainer(spacing: 10) {
                    completedBarLayout {
                        primaryButton(primary)
                        if let secondary {
                            Button { store.trigger(secondary.controlId) } label: {
                                Label(secondary.title, systemImage: secondary.systemImage)
                                    .font(.headline)
                                    .lineLimit(1)
                                    .minimumScaleFactor(typeSize.isAccessibilitySize ? 0.72 : 1.0)
                            }
                            .buttonStyle(.glass)
                            .accessibilityLabel(secondary.accessibilityLabel)
                            .accessibilityHint(secondary.accessibilityHint)
                            .accessibilityIdentifier("opus.convertAnother")
                        }
                    }
                }
                .controlSize(.extraLarge)
            }
        }
    }

    @ViewBuilder
    private func primaryButton(_ action: OpusPrimaryBarAction) -> some View {
        if action.isProminent {
            Button { store.trigger(action.controlId) } label: {
                title(action.title)
                    .foregroundStyle(.white)
            }
            .buttonStyle(.glass(OpusTheme.prominentGlass))
            .disabled(!action.isEnabled)
            .accessibilityHint(action.accessibilityHint)
            .accessibilityIdentifier("control.\(action.controlId)")
        } else {
            Button { store.trigger(action.controlId) } label: {
                title(action.title)
            }
            .buttonStyle(.glass)
            .disabled(!action.isEnabled)
            .accessibilityHint(action.accessibilityHint)
            .accessibilityIdentifier("control.\(action.controlId)")
        }
    }

    @ViewBuilder
    private func barContainer<Content: View>(@ViewBuilder content: () -> Content) -> some View {
        content()
            .frame(maxWidth: maxButtonWidth ?? .infinity)
            .padding(.horizontal, 20)
            .padding(.top, 18)
            .padding(.bottom, 8)
            .frame(maxWidth: .infinity)
            .background {
                LinearGradient(
                    stops: [
                        .init(color: Color(uiColor: .systemGroupedBackground).opacity(0), location: 0),
                        .init(color: Color(uiColor: .systemGroupedBackground).opacity(0.86), location: 0.28),
                        .init(color: Color(uiColor: .systemGroupedBackground), location: 0.58),
                        .init(color: Color(uiColor: .systemGroupedBackground), location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
                .ignoresSafeArea(edges: .bottom)
                .allowsHitTesting(false)
            }
    }

    private func title(_ text: String) -> some View {
        Text(text)
            .font(.headline)
            .lineLimit(1)
            .minimumScaleFactor(typeSize.isAccessibilitySize ? 0.72 : 1.0)
            .frame(maxWidth: .infinity)
    }
}


// MARK: - Glass numerals

/// A string's glyph outlines as one Shape, so Liquid Glass takes the shape of each numeral and lights its edges.
struct OpusGlyphShape: Shape {
    var text: String
    var size: CGFloat

    func path(in rect: CGRect) -> Path {
        let outline = Self.outline(text, size: size), box = outline.boundingBoxOfPath
        guard !box.isNull, box.width > 0 else { return Path() }
        // Core Text draws upward from the baseline: flip it and center it in the frame.
        return Path(outline).applying(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: rect.midX - box.midX, ty: rect.midY + box.midY))
    }

    static func font(_ size: CGFloat) -> UIFont {
        let base = UIFont.systemFont(ofSize: size, weight: .bold)
        return base.fontDescriptor.withDesign(.rounded).map { UIFont(descriptor: $0, size: size) } ?? base
    }

    static func outline(_ text: String, size: CGFloat) -> CGPath {
        let font = font(size), ctFont = font as CTFont
        let line = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font, .kern: -size * 0.03]))
        let path = CGMutablePath()
        for case let run as CTRun in CTLineGetGlyphRuns(line) as NSArray {
            let count = CTRunGetGlyphCount(run)
            var glyphs = [CGGlyph](repeating: 0, count: count), positions = [CGPoint](repeating: .zero, count: count)
            CTRunGetGlyphs(run, CFRange(location: 0, length: count), &glyphs)
            CTRunGetPositions(run, CFRange(location: 0, length: count), &positions)
            for i in 0..<count {
                if let glyph = CTFontCreatePathForGlyph(ctFont, glyphs[i], nil) {
                    path.addPath(glyph, transform: CGAffineTransform(translationX: positions[i].x, y: positions[i].y))
                }
            }
        }
        return path
    }
}

/// The converting percentage as clear Liquid Glass numerals with a smaller glass percent sign. Reduce Transparency
/// draws the same shapes solid.
struct OpusGlassNumber: View {
    let percent: Int
    let size: CGFloat
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    var body: some View {
        HStack(alignment: .bottom, spacing: max(4, size * 0.05)) {
            glyphs("\(percent)", size: size)
            glyphs("%", size: size * 0.34)
        }
    }

    @ViewBuilder
    private func glyphs(_ text: String, size: CGFloat) -> some View {
        let box = OpusGlyphShape.outline(text, size: size).boundingBoxOfPath
        let shape = OpusGlyphShape(text: text, size: size)
        if reduceTransparency {
            shape.fill(.primary).frame(width: box.width, height: box.height)
        } else {
            Color.clear
                .frame(width: box.width, height: box.height)
                .glassEffect(.clear, in: shape)
        }
    }
}
