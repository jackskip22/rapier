import CoreText
import ImageIO
import SwiftUI
import UIKit



enum OpusTheme {
    static let accent = Color(red: 18.0 / 255.0, green: 165.0 / 255.0, blue: 148.0 / 255.0)

    static let prominentGlass: Glass = .clear.tint(accent.opacity(0.45))

    static let fade: Animation = .easeInOut(duration: 0.2)

    static let sheetTarget: CGFloat = 48
}


enum OpusFormat {
    static func duration(_ seconds: Double?) -> String? {
        guard let seconds, seconds.isFinite, seconds > 0, seconds <= 359_999_999 else { return nil }
        let total = Int(seconds.rounded())
        let hours = total / 3600, minutes = (total % 3600) / 60, secs = total % 60
        return hours > 0 ? String(format: "%d:%02d:%02d", hours, minutes, secs) : String(format: "%d:%02d", minutes, secs)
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

    static func trimTime(_ seconds: Double, of duration: Double) -> String {
        let whole = timeMs(seconds)
        let shown = duration < 3600 && whole.hasPrefix("00:") ? whole.dropFirst(3) : whole[...]
        return String(shown.hasPrefix("0") ? shown.dropFirst() : shown)
    }

    static func trimTimeWidth(of duration: Double) -> CGFloat {
        let font = UIFont.monospacedDigitSystemFont(ofSize: 28, weight: .regular)
        return max(1, (trimTime(duration, of: duration) as NSString).size(withAttributes: [.font: font]).width / 28)
    }

    static func fileSize(_ count: Int64?) -> String? {
        guard let count, count > 0 else { return nil }
        if count < 1000 { return "\(count) B" }
        let units = ["KB", "MB", "GB", "TB"]
        var value = Double(count) / 1000.0
        var unit = units[0]
        for next in units.dropFirst() where value >= 1000.0 {
            value /= 1000.0
            unit = next
        }
        if value >= 100 { return String(format: "%.0f %@", value, unit) }
        if value >= 10 { return String(format: "%.1f %@", value, unit) }
        return String(format: "%.2f %@", value, unit)
    }

    static func keepingPartsWhole(_ summary: String) -> String {
        guard summary.contains(" · ") else { return summary }
        return summary.components(separatedBy: " · ")
            .map { $0.replacingOccurrences(of: " ", with: "\u{00A0}") }
            .joined(separator: " · ")
    }

    static func outputNote(
        fixed: String?,
        config: String?,
        formatNote: String?,
        isConvertEnabled: Bool = true
    ) -> String? {
        if let formatNote, !formatNote.isEmpty {
            return formatNote
        }
        if !isConvertEnabled {
            return nil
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

    static func spokenRangeText(_ text: String) -> String {
        text
            .replacingOccurrences(of: "\u{00A0}", with: " ")
            .replacingOccurrences(of: " → ", with: " to ")
            .replacingOccurrences(of: "→", with: " to ")
    }

    static func decodeDataURLImage(_ dataURL: String?, maxPixelSize: Int = 528) -> UIImage? {
        guard let dataURL,
              maxPixelSize > 0,
              let comma = dataURL.firstIndex(of: ",") else { return nil }
        let encoded = String(dataURL[dataURL.index(after: comma)...])
        guard let data = Data(base64Encoded: encoded, options: [.ignoreUnknownCharacters]),
              !data.isEmpty else { return nil }
        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary) else {
            return nil
        }
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: cgImage)
    }
}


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

@MainActor
enum OpusDocumentMetadata {
    static func tagSummary(for store: ControlStore) -> String {
        let artist = store.stringValue(for: "meta.artist").trimmingCharacters(in: .whitespacesAndNewlines)
        let album = store.stringValue(for: "meta.album").trimmingCharacters(in: .whitespacesAndNewlines)
        return [artist, album].filter { !$0.isEmpty }.joined(separator: " · ")
    }
}


struct OpusShareAnchorProbe: UIViewRepresentable {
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
        guard let start = store.control("trim.start"), let end = store.control("trim.end") else { return "" }
        let duration = end.max ?? store.state.document.duration ?? 0
        let from = store.doubleValue(for: start.id), to = store.doubleValue(for: end.id)
        if from <= 0.001 && (duration <= 0 || to >= duration - 0.001) { return "Full Length" }
        return "\(OpusFormat.trimTime(from, of: duration)) → \(OpusFormat.trimTime(to, of: duration))"
    }
}


struct OpusGlyphShape: Shape {
    let outlinePath: Path
    let boundingBox: CGRect

    init(text: String, size: CGFloat) {
        let built = Self.outline(text, size: size)
        self.outlinePath = Path(built)
        self.boundingBox = built.boundingBoxOfPath
    }

    func path(in rect: CGRect) -> Path {
        guard !boundingBox.isNull, boundingBox.width > 0 else { return Path() }
        return outlinePath.applying(CGAffineTransform(a: 1, b: 0, c: 0, d: -1, tx: rect.midX - boundingBox.midX, ty: rect.midY + boundingBox.midY))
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
        return path.copy() ?? path
    }
}

struct OpusGlassNumber: View {
    let percent: Int
    let size: CGFloat
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency
    @Environment(\.colorSchemeContrast) private var contrast

    var body: some View {
        HStack(alignment: .bottom, spacing: max(4, size * 0.05)) {
            glyphs("\(percent)", size: size)
            glyphs("%", size: size * 0.34)
        }
    }

    @ViewBuilder
    private func glyphs(_ text: String, size: CGFloat) -> some View {
        let shape = OpusGlyphShape(text: text, size: size)
        let box = shape.boundingBox
        if reduceTransparency || contrast == .increased {
            shape.fill(.primary).frame(width: box.width, height: box.height)
        } else {
            Color.clear
                .frame(width: box.width, height: box.height)
                .glassEffect(.clear, in: shape)
        }
    }
}

struct OpusRound: View {
    let isDown: Bool
    var isDone = false

    var body: some View {
        Circle()
            .fill(isDone ? AnyShapeStyle(.white) : AnyShapeStyle(Self.inside))
            .overlay {
                if !isDone {
                    Circle().strokeBorder(Self.edge, lineWidth: 1)
                    Circle().stroke(.black.opacity(0.42), lineWidth: 0.75).padding(-0.375)
                }
            }
            .overlay {
                Circle().fill(isDone ? .black : .white)
                    .opacity(isDown ? 0.16 : 0)
                    .animation(.linear(duration: isDown ? 0.05 : 0.16), value: isDown)
            }
    }

    private static let inside = gradient([(0, 0.14), (0.12, 0.116), (0.6, 0.12), (0.84, 0.143), (1, 0.205)])
    private static let edge = gradient([(0, 0.43), (0.5, 0.22), (1, 0.47)])

    private static func gradient(_ stops: [(Double, Double)]) -> LinearGradient {
        LinearGradient(stops: stops.map { .init(color: .white.opacity($0.1), location: $0.0) }, startPoint: .top, endPoint: .bottom)
    }
}

struct OpusRoundStyle: ButtonStyle {
    let size: CGFloat
    var isDone = false

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .foregroundStyle(isDone ? .black : .white)
            .frame(width: size, height: size)
            .background(OpusRound(isDown: configuration.isPressed, isDone: isDone))
            .contentShape(.circle)
            .hoverEffect()
    }
}
