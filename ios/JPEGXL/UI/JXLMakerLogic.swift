import CoreGraphics
import Foundation
import Synchronization
import UIKit

public enum JXLCanvasSizeChoice: String, CaseIterable, Identifiable, Sendable {
    case first
    case largest
    case smallest

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .first: return String(localized: "First")
        case .largest: return String(localized: "Largest")
        case .smallest: return String(localized: "Smallest")
        }
    }
}

public enum JXLCanvasFitChoice: String, CaseIterable, Identifiable, Sendable {
    case contain
    case cover
    case none

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .contain: return String(localized: "Fit")
        case .cover: return String(localized: "Fill")
        case .none: return String(localized: "Original")
        }
    }
}

public enum JXLCanvasScaleChoice: Double, CaseIterable, Identifiable, Sendable {
    case full = 1.0
    case threeQuarters = 0.75
    case half = 0.5
    case quarter = 0.25

    public var id: Double { rawValue }

    public var label: String {
        "\(Int((rawValue * 100).rounded()))%"
    }
}

public enum JXLMakerQualityChoice: String, CaseIterable, Identifiable, Sendable {
    case high
    case veryHigh
    case lossless

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .high: return String(localized: "High")
        case .veryHigh: return String(localized: "Very high")
        case .lossless: return String(localized: "Lossless")
        }
    }

    public var qualityValue: Double {
        switch self {
        case .high: return 90
        case .veryHigh: return 95
        case .lossless: return 100
        }
    }

    public var fidelity: JXLFidelity {
        switch self {
        case .high: return .lossy(quality: 90)
        case .veryHigh: return .lossy(quality: 95)
        case .lossless: return .exact
        }
    }
}

public struct JXLCanvasSettings: Equatable, Sendable {
    public var size: JXLCanvasSizeChoice = .first
    public var scale: JXLCanvasScaleChoice = .full
    public var fit: JXLCanvasFitChoice = .contain
    public var alignX: Double = 0.5
    public var alignY: Double = 0.5

    public init(
        size: JXLCanvasSizeChoice = .first,
        scale: JXLCanvasScaleChoice = .full,
        fit: JXLCanvasFitChoice = .contain,
        alignX: Double = 0.5,
        alignY: Double = 0.5
    ) {
        self.size = size
        self.scale = scale
        self.fit = fit
        self.alignX = alignX
        self.alignY = alignY
    }
}

public struct JXLFramePlacement: Equatable, Sendable {
    public let dx: Double
    public let dy: Double
    public let dw: Double
    public let dh: Double
    public let exact: Bool
}

public final class JXLMakerPicture: Sendable, Identifiable {
    public struct Mix: Sendable {
        public let a: JXLMakerPicture
        public let b: JXLMakerPicture
        public let t: Double
    }

    public let id = UUID()
    public let width: Int
    public let height: Int
    public let rgbaData: Data
    public let mix: Mix?
    public let thumbnail: UIImage

    public init(width: Int, height: Int, rgbaData: Data, thumbnail: UIImage) {
        self.width = width
        self.height = height
        self.rgbaData = rgbaData
        self.mix = nil
        self.thumbnail = thumbnail
    }

    public init(mixA: JXLMakerPicture, mixB: JXLMakerPicture, t: Double) {
        self.width = mixA.width
        self.height = mixA.height
        self.rgbaData = Data()
        self.mix = Mix(a: mixA, b: mixB, t: t)
        self.thumbnail = Self.blendThumbnails(a: mixA.thumbnail, b: mixB.thumbnail, t: t)
    }

    public static func make(width: Int, height: Int, straightRGBA: Data) -> JXLMakerPicture {
        let thumb = makeThumbnail(fromStraightRGBA: straightRGBA, width: width, height: height, maxSide: 360)
        return JXLMakerPicture(width: width, height: height, rgbaData: straightRGBA, thumbnail: thumb)
    }

    private static func makeThumbnail(fromStraightRGBA rgba: Data, width: Int, height: Int, maxSide: CGFloat) -> UIImage {
        guard let fullCG = JXLImageGraphics.makePremultipliedCGImage(
            fromStraightRGBA: rgba,
            width: width,
            height: height
        ) else {
            return UIImage()
        }
        let scale = min(1.0, maxSide / CGFloat(max(width, height)))
        if scale >= 0.999 {
            return UIImage(cgImage: fullCG)
        }
        let tw = max(1, Int((CGFloat(width) * scale).rounded()))
        let th = max(1, Int((CGFloat(height) * scale).rounded()))
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        return UIGraphicsImageRenderer(size: CGSize(width: tw, height: th), format: fmt).image { _ in
            UIImage(cgImage: fullCG).draw(in: CGRect(x: 0, y: 0, width: tw, height: th))
        }
    }

    private static func blendThumbnails(a: UIImage, b: UIImage, t: Double) -> UIImage {
        let size = CGSize(width: max(1, a.size.width), height: max(1, a.size.height))
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        return UIGraphicsImageRenderer(size: size, format: fmt).image { _ in
            a.draw(in: CGRect(origin: .zero, size: size), blendMode: .normal, alpha: 1.0)
            b.draw(in: CGRect(origin: .zero, size: size), blendMode: .normal, alpha: CGFloat(t))
        }
    }
}

public struct JXLMakerFrame: Identifiable, Sendable {
    public let id: Int
    public let picture: JXLMakerPicture
    public var durationMs: Int
    public var skip: Bool

    public init(id: Int, picture: JXLMakerPicture, durationMs: Int = JXLMakerLogic.defaultDelayMs, skip: Bool = false) {
        self.id = id
        self.picture = picture
        self.durationMs = JXLMakerLogic.clampDelay(durationMs)
        self.skip = skip
    }
}

public struct JXLVideoPlan: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let fps: Int
    public let seconds: Double
    public let cut: Bool
    public let scaled: Bool

    public var estimatedFrameCount: Int {
        max(1, Int(ceil(seconds * Double(fps))))
    }
}

public enum JXLMakerSourceKind: String, Equatable, Sendable {
    case pictures = "Pictures"
    case gif = "GIF"
    case apng = "APNG"
    case webp = "WebP"
    case avif = "AVIF"
    case video = "Video"

    public var label: String {
        switch self {
        case .pictures: return String(localized: "Pictures")
        case .video: return String(localized: "Video")
        default: return rawValue
        }
    }
}

public struct JXLMakerSourceRecord: Equatable, Sendable {
    public let name: String
    public let size: Int
    public let kind: JXLMakerSourceKind
}

public struct JXLVideoTrimChoice: Equatable, Sendable {
    public let start: Double
    public let end: Double
    public let resolution: Int
    public let width: Int
    public let height: Int
    public let duration: Double
    public let sourceWidth: Int
    public let sourceHeight: Int

    public init(
        start: Double,
        end: Double,
        resolution: Int,
        width: Int,
        height: Int,
        duration: Double,
        sourceWidth: Int,
        sourceHeight: Int
    ) {
        self.start = start
        self.end = end
        self.resolution = resolution
        self.width = width
        self.height = height
        self.duration = duration
        self.sourceWidth = sourceWidth
        self.sourceHeight = sourceHeight
    }

    public init?(dictionary: [String: Any]) {
        guard let startNum = dictionary["start"] as? NSNumber,
              let endNum = dictionary["end"] as? NSNumber,
              let resNum = dictionary["resolution"] as? NSNumber,
              let widthNum = dictionary["width"] as? NSNumber,
              let heightNum = dictionary["height"] as? NSNumber else {
            return nil
        }
        let start = startNum.doubleValue
        let end = endNum.doubleValue
        let width = widthNum.intValue
        let height = heightNum.intValue
        guard start.isFinite, end.isFinite, start >= 0, end > start, width >= 2, height >= 2 else {
            return nil
        }
        let duration = (dictionary["duration"] as? NSNumber)?.doubleValue ?? end
        let sourceWidth = (dictionary["sourceWidth"] as? NSNumber)?.intValue ?? width
        let sourceHeight = (dictionary["sourceHeight"] as? NSNumber)?.intValue ?? height
        self.init(
            start: start,
            end: end,
            resolution: resNum.intValue,
            width: width,
            height: height,
            duration: duration.isFinite && duration > 0 ? duration : end,
            sourceWidth: max(2, sourceWidth),
            sourceHeight: max(2, sourceHeight)
        )
    }
}

public struct JXLVideoClipCandidate: Identifiable, Sendable {
    public let id = UUID()
    public let url: URL
    public let filename: String
    public let fileSize: Int
    public let naturalWidth: Int
    public let naturalHeight: Int
    public let durationSeconds: Double
    public let hasAudio: Bool
    public let route: JXLVideoContainerRoute
    public let posterImage: UIImage?

    public init(
        url: URL,
        filename: String,
        fileSize: Int,
        naturalWidth: Int,
        naturalHeight: Int,
        durationSeconds: Double,
        hasAudio: Bool,
        route: JXLVideoContainerRoute = .avFoundation(.mp4),
        posterImage: UIImage? = nil
    ) {
        self.url = url
        self.filename = filename
        self.fileSize = fileSize
        self.naturalWidth = naturalWidth
        self.naturalHeight = naturalHeight
        self.durationSeconds = durationSeconds
        self.hasAudio = hasAudio
        self.route = route
        self.posterImage = posterImage
    }
}

public enum JXLMakerLogic {
    public static let framePixelsBudget = 80_000_000
    public static let maxSingleFramePixels = 24_000_000
    public static let maxFrames = 3_600
    public static let maxVideoSeconds: Double = 60.0
    public static let maxPixelRate: Double = 16_000_000
    public static let minDelayMs = 1
    public static let maxDelayMs = 600_000
    public static let defaultDelayMs = 100
    public static let maxLoops = 65_535
    public static let fadeCount = 4
    public static let fadeStepMs = 40
    public static let alignStops: [Double] = [0.0, 0.5, 1.0]

    private static let serialState = Mutex(0)

    public static func nextSerial() -> Int {
        serialState.withLock { value in
            value += 1
            return value
        }
    }

    public static func clampDelay(_ value: Int) -> Int {
        min(maxDelayMs, max(minDelayMs, value == 0 ? defaultDelayMs : value))
    }

    public static func clampLoops(_ value: Int) -> Int {
        min(maxLoops, max(0, value))
    }

    public static func sortURLsNaturally(_ urls: [URL]) -> [URL] {
        urls.sorted {
            $0.lastPathComponent.localizedStandardCompare($1.lastPathComponent) == .orderedAscending
        }
    }

    public static func heldUniquePixels(in frames: [JXLMakerFrame]) -> Int {
        var seen = Set<UUID>()
        var pixels = 0
        for frame in frames where frame.picture.mix == nil {
            if seen.insert(frame.picture.id).inserted {
                pixels += frame.picture.width * frame.picture.height
            }
        }
        return pixels
    }

    public static func canvasSize(for frames: [JXLMakerFrame], settings: JXLCanvasSettings) -> (width: Int, height: Int)? {
        let kept = frames.filter { !$0.skip }
        guard let first = kept.first else { return nil }
        var pick = first.picture
        if settings.size != .first {
            for frame in kept {
                let area = frame.picture.width * frame.picture.height
                let best = pick.width * pick.height
                if settings.size == .largest ? (area > best) : (area < best) {
                    pick = frame.picture
                }
            }
        }
        let s = settings.scale.rawValue
        return (
            width: max(1, Int((Double(pick.width) * s).rounded())),
            height: max(1, Int((Double(pick.height) * s).rounded()))
        )
    }

    public static func placement(
        pictureWidth w: Int,
        pictureHeight h: Int,
        canvasWidth cw: Int,
        canvasHeight ch: Int,
        settings: JXLCanvasSettings
    ) -> JXLFramePlacement {
        var scale = 1.0
        switch settings.fit {
        case .contain:
            scale = min(Double(cw) / Double(max(1, w)), Double(ch) / Double(max(1, h)))
        case .cover:
            scale = max(Double(cw) / Double(max(1, w)), Double(ch) / Double(max(1, h)))
        case .none:
            scale = 1.0
        }
        if w == cw && h == ch {
            scale = 1.0
        }
        let exactScale = abs(scale - 1.0) < 1e-9
        let dw = exactScale ? Double(w) : Double(w) * scale
        let dh = exactScale ? Double(h) : Double(h) * scale
        let dx = exactScale
            ? Double(Int(((Double(cw - w)) * settings.alignX).rounded()))
            : (Double(cw) - dw) * settings.alignX
        let dy = exactScale
            ? Double(Int(((Double(ch - h)) * settings.alignY).rounded()))
            : (Double(ch) - dh) * settings.alignY
        return JXLFramePlacement(dx: dx, dy: dy, dw: dw, dh: dh, exact: exactScale)
    }

    public static func blit(
        pictureRGBA: Data,
        pictureWidth: Int,
        pictureHeight: Int,
        canvasWidth: Int,
        canvasHeight: Int,
        dx: Int,
        dy: Int
    ) -> Data {
        let total = canvasWidth * canvasHeight * 4
        if dx == 0 && dy == 0 && pictureWidth == canvasWidth && pictureHeight == canvasHeight && pictureRGBA.count >= total {
            return pictureRGBA.prefix(total)
        }
        var out = Data(count: total)
        let x0 = max(0, dx)
        let y0 = max(0, dy)
        let x1 = min(canvasWidth, dx + pictureWidth)
        let y1 = min(canvasHeight, dy + pictureHeight)
        guard x1 > x0, y1 > y0 else { return out }

        pictureRGBA.withUnsafeBytes { srcRaw in
            out.withUnsafeMutableBytes { dstRaw in
                guard let srcBase = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let dstBase = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                let rowLen = (x1 - x0) * 4
                for y in y0..<y1 {
                    let fromOffset = ((y - dy) * pictureWidth + (x0 - dx)) * 4
                    let toOffset = (y * canvasWidth + x0) * 4
                    memcpy(dstBase.advanced(by: toOffset), srcBase.advanced(by: fromOffset), rowLen)
                }
            }
        }
        return out
    }

    public static func resample(
        pictureRGBA: Data,
        pictureWidth: Int,
        pictureHeight: Int,
        canvasWidth: Int,
        canvasHeight: Int,
        place: JXLFramePlacement
    ) -> Data {
        let total = canvasWidth * canvasHeight * 4
        guard canvasWidth > 0, canvasHeight > 0,
              let cgImage = JXLImageGraphics.makePremultipliedCGImage(
                  fromStraightRGBA: pictureRGBA,
                  width: pictureWidth,
                  height: pictureHeight
              ) else {
            return Data(count: max(0, total))
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        var out = Data(count: total)
        out.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: canvasWidth,
                      height: canvasHeight,
                      bitsPerComponent: 8,
                      bytesPerRow: canvasWidth * 4,
                      space: space,
                      bitmapInfo: bitmapInfo.rawValue
                  ) else { return }
            ctx.interpolationQuality = .high
            let flippedY = Double(canvasHeight) - place.dy - place.dh
            ctx.draw(cgImage, in: CGRect(x: place.dx, y: flippedY, width: place.dw, height: place.dh))
        }
        unpremultiplyRGBA8InPlace(&out)
        return out
    }

    public static func unpremultiplyRGBA8InPlace(_ data: inout Data) {
        data.withUnsafeMutableBytes { raw in
            let bytes = raw.bindMemory(to: UInt8.self)
            var idx = 0
            while idx + 3 < bytes.count {
                let a = UInt32(bytes[idx + 3])
                if a > 0 && a < 255 {
                    bytes[idx] = UInt8(min(255, (UInt32(bytes[idx]) * 255 + a / 2) / a))
                    bytes[idx + 1] = UInt8(min(255, (UInt32(bytes[idx + 1]) * 255 + a / 2) / a))
                    bytes[idx + 2] = UInt8(min(255, (UInt32(bytes[idx + 2]) * 255 + a / 2) / a))
                }
                idx += 4
            }
        }
    }

    public static func mixStraightRGBA(_ a: Data, _ b: Data, t: Double) -> Data {
        guard a.count == b.count else { return a }
        var out = Data(count: a.count)
        let u = 1.0 - t
        a.withUnsafeBytes { aRaw in
            b.withUnsafeBytes { bRaw in
                out.withUnsafeMutableBytes { oRaw in
                    guard let ap = aRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                          let bp = bRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                          let op = oRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                    var idx = 0
                    while idx + 3 < a.count {
                        let aAlpha = Double(ap[idx + 3])
                        let bAlpha = Double(bp[idx + 3])
                        let alpha = aAlpha * u + bAlpha * t
                        let roundedAlpha = UInt8(min(255, max(0, Int(alpha.rounded()))))
                        op[idx + 3] = roundedAlpha
                        if alpha > 0 {
                            let wa = (aAlpha * u) / alpha
                            let wb = (bAlpha * t) / alpha
                            op[idx] = UInt8(min(255, max(0, Int((Double(ap[idx]) * wa + Double(bp[idx]) * wb).rounded()))))
                            op[idx + 1] = UInt8(min(255, max(0, Int((Double(ap[idx + 1]) * wa + Double(bp[idx + 1]) * wb).rounded()))))
                            op[idx + 2] = UInt8(min(255, max(0, Int((Double(ap[idx + 2]) * wa + Double(bp[idx + 2]) * wb).rounded()))))
                        }
                        idx += 4
                    }
                }
            }
        }
        return out
    }

    public static func timeline(for frames: [JXLMakerFrame]) -> (count: Int, totalMs: Int) {
        let kept = frames.filter { !$0.skip }
        return (kept.count, kept.reduce(0) { $0 + $1.durationMs })
    }

    public static func fitsBudget(
        frames: [JXLMakerFrame],
        canvas: (width: Int, height: Int)?
    ) -> (ok: Bool, message: String?) {
        let keptCount = frames.filter { !$0.skip }.count
        guard let canvas, keptCount > 0 else {
            return (false, nil)
        }
        let area = canvas.width * canvas.height
        if area > maxSingleFramePixels {
            return (false, String(localized: "Over 24 megapixels a frame."))
        }
        if keptCount > maxFrames {
            return (false, String(localized: "At most \(maxFrames) frames at this size."))
        }
        let most = max(1, framePixelsBudget / max(1, area))
        if keptCount > most {
            return (false, String(localized: "Too many frames: at most \(most) at this size."))
        }
        return (true, nil)
    }

    public static func isEveryFrameExact(frames: [JXLMakerFrame], settings: JXLCanvasSettings) -> Bool {
        guard let canvas = canvasSize(for: frames, settings: settings) else { return false }
        let kept = frames.filter { !$0.skip }
        guard !kept.isEmpty else { return false }
        return kept.allSatisfy { frame in
            guard frame.picture.mix == nil else { return false }
            let place = placement(
                pictureWidth: frame.picture.width,
                pictureHeight: frame.picture.height,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                settings: settings
            )
            return place.exact
                && Int(place.dx) >= 0
                && Int(place.dy) >= 0
                && Int(place.dx) + frame.picture.width <= canvas.width
                && Int(place.dy) + frame.picture.height <= canvas.height
        }
    }

    public static func summary(frames: [JXLMakerFrame], settings: JXLCanvasSettings) -> String {
        let tl = timeline(for: frames)
        guard tl.count > 0, let canvas = canvasSize(for: frames, settings: settings) else { return "" }
        let secFormat = tl.totalMs < 10_000
            ? String(format: "%.2f", Double(tl.totalMs) / 1000.0)
            : String(format: "%.1f", Double(tl.totalMs) / 1000.0)
        return [
            String(localized: "\(tl.count) frames"),
            String(localized: "\(secFormat) s"),
            "\(canvas.width) \u{00D7} \(canvas.height)",
        ].joined(separator: " \u{00B7} ")
    }

    public static func buildAnimationFrames(
        frames: [JXLMakerFrame],
        settings: JXLCanvasSettings
    ) throws -> (width: Int, height: Int, encodedFrames: [JXLAnimationFrameInput]) {
        guard let canvas = canvasSize(for: frames, settings: settings) else {
            throw JXLError(code: "JXL_FRAMING", plain: "No active frames to encode.")
        }
        let kept = frames.filter { !$0.skip }
        var output: [JXLAnimationFrameInput] = []
        var lastPictureID: UUID?

        func lay(_ picture: JXLMakerPicture) -> Data {
            let place = placement(
                pictureWidth: picture.width,
                pictureHeight: picture.height,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                settings: settings
            )
            if place.exact {
                return blit(
                    pictureRGBA: picture.rgbaData,
                    pictureWidth: picture.width,
                    pictureHeight: picture.height,
                    canvasWidth: canvas.width,
                    canvasHeight: canvas.height,
                    dx: Int(place.dx),
                    dy: Int(place.dy)
                )
            }
            return resample(
                pictureRGBA: picture.rgbaData,
                pictureWidth: picture.width,
                pictureHeight: picture.height,
                canvasWidth: canvas.width,
                canvasHeight: canvas.height,
                place: place
            )
        }

        for frame in kept {
            try Task.checkCancellation()
            if frame.picture.mix == nil, let prevID = lastPictureID, prevID == frame.picture.id, !output.isEmpty {
                let prev = output.removeLast()
                output.append(JXLAnimationFrameInput(rgbaBytes: prev.rgbaBytes, durationMs: prev.durationMs + frame.durationMs))
                continue
            }
            let rgba: Data
            if let mix = frame.picture.mix {
                rgba = mixStraightRGBA(lay(mix.a), lay(mix.b), t: mix.t)
                lastPictureID = nil
            } else {
                rgba = lay(frame.picture)
                lastPictureID = frame.picture.id
            }
            output.append(JXLAnimationFrameInput(rgbaBytes: rgba, durationMs: frame.durationMs))
        }
        return (canvas.width, canvas.height, output)
    }

    public static func remove(_ frames: [JXLMakerFrame], selected: Set<Int>) -> [JXLMakerFrame] {
        frames.filter { !selected.contains($0.id) }
    }

    public static func duplicate(_ frames: [JXLMakerFrame], selected: Set<Int>) -> (frames: [JXLMakerFrame], made: Set<Int>) {
        var out: [JXLMakerFrame] = []
        var made = Set<Int>()
        for frame in frames {
            out.append(frame)
            if selected.contains(frame.id) {
                let copyID = nextSerial()
                out.append(JXLMakerFrame(id: copyID, picture: frame.picture, durationMs: frame.durationMs, skip: frame.skip))
                made.insert(copyID)
            }
        }
        return (out, made)
    }

    public static func skip(_ frames: [JXLMakerFrame], selected: Set<Int>) -> [JXLMakerFrame] {
        let chosen = frames.filter { selected.contains($0.id) }
        guard !chosen.isEmpty else { return frames }
        let allSkipped = chosen.allSatisfy(\.skip)
        return frames.map { frame in
            guard selected.contains(frame.id) else { return frame }
            var copy = frame
            copy.skip = !allSkipped
            return copy
        }
    }

    public static func applyDelay(_ frames: [JXLMakerFrame], selected: Set<Int>, delayMs: Int) -> [JXLMakerFrame] {
        let clamped = clampDelay(delayMs)
        return frames.map { frame in
            guard selected.isEmpty || selected.contains(frame.id) else { return frame }
            var copy = frame
            copy.durationMs = clamped
            return copy
        }
    }

    public static func move(_ frames: [JXLMakerFrame], selected: Set<Int>, to targetIndex: Int) -> [JXLMakerFrame] {
        let moving = frames.filter { selected.contains($0.id) }
        guard !moving.isEmpty else { return frames }
        let split = max(0, min(frames.count, targetIndex))
        let before = frames.prefix(split).filter { !selected.contains($0.id) }
        let after = frames.dropFirst(split).filter { !selected.contains($0.id) }
        return Array(before) + moving + Array(after)
    }

    public static func nudge(_ frames: [JXLMakerFrame], selected: Set<Int>, step: Int) -> [JXLMakerFrame] {
        let indices = frames.enumerated().compactMap { selected.contains($0.element.id) ? $0.offset : nil }
        guard let first = indices.first, let last = indices.last else { return frames }
        if step < 0 {
            return first == 0 ? frames : move(frames, selected: selected, to: first - 1)
        }
        return last == frames.count - 1 ? frames : move(frames, selected: selected, to: last + 2)
    }

    public static func reverse(_ frames: [JXLMakerFrame], selected: Set<Int>) -> [JXLMakerFrame] {
        let places = frames.enumerated().compactMap { (selected.isEmpty || selected.contains($0.element.id)) ? $0.offset : nil }
        guard places.count > 1 else { return frames }
        var out = frames
        let reversedSlice = places.map { frames[$0] }.reversed()
        for (idx, place) in places.enumerated() {
            out[place] = reversedSlice[reversedSlice.index(reversedSlice.startIndex, offsetBy: idx)]
        }
        return out
    }

    public static func boomerang(_ frames: [JXLMakerFrame], selected: Set<Int>) -> [JXLMakerFrame] {
        let run = frames.filter { selected.isEmpty || selected.contains($0.id) }
        guard run.count >= 3, let lastRunItem = run.last,
              let insertAfter = frames.lastIndex(where: { $0.id == lastRunItem.id }) else {
            return frames
        }
        let bounce = run.dropFirst().dropLast().reversed().map { item in
            JXLMakerFrame(id: nextSerial(), picture: item.picture, durationMs: item.durationMs, skip: item.skip)
        }
        return Array(frames.prefix(insertAfter + 1)) + bounce + Array(frames.dropFirst(insertAfter + 1))
    }

    public static func fade(
        _ frames: [JXLMakerFrame],
        selected: Set<Int>,
        count: Int = fadeCount,
        stepMs: Int = fadeStepMs
    ) -> (frames: [JXLMakerFrame], made: Set<Int>) {
        let effectiveSelected = selected.count < 2 ? Set<Int>() : selected
        let wrapAround = effectiveSelected.isEmpty || effectiveSelected.count == frames.count
        let run = frames.filter { !$0.skip && $0.picture.mix == nil && (effectiveSelected.isEmpty || effectiveSelected.contains($0.id)) }
        guard run.count >= 2 else { return (frames, []) }

        var pairs: [Int: JXLMakerFrame] = [:]
        for idx in 0..<(run.count - 1) {
            pairs[run[idx].id] = run[idx + 1]
        }
        if wrapAround, let last = run.last, let first = run.first {
            pairs[last.id] = first
        }

        var out: [JXLMakerFrame] = []
        var made = Set<Int>()
        for frame in frames {
            out.append(frame)
            if let next = pairs[frame.id] {
                for k in 0..<count {
                    let t = Double(k + 1) / Double(count + 1)
                    let mixPic = JXLMakerPicture(mixA: frame.picture, mixB: next.picture, t: t)
                    let newID = nextSerial()
                    out.append(JXLMakerFrame(id: newID, picture: mixPic, durationMs: stepMs, skip: false))
                    made.insert(newID)
                }
            }
        }
        return (out, made)
    }

    public static func pickRange(
        _ frames: [JXLMakerFrame],
        from: Int,
        to: Int,
        every: Int
    ) -> Set<Int> {
        guard !frames.isEmpty else { return [] }
        let start = max(1, min(frames.count, from))
        let end = max(start, min(frames.count, to))
        let strideStep = max(1, every)
        var ids = Set<Int>()
        var idx = start - 1
        while idx < end {
            ids.insert(frames[idx].id)
            idx += strideStep
        }
        return ids
    }

    public static func span(_ frames: [JXLMakerFrame], anchorID: Int, targetID: Int) -> Set<Int> {
        guard let a = frames.firstIndex(where: { $0.id == anchorID }),
              let b = frames.firstIndex(where: { $0.id == targetID }) else {
            return [targetID]
        }
        let lo = min(a, b)
        let hi = max(a, b)
        return Set(frames[lo...hi].map(\.id))
    }

    public static func videoPlan(
        width: Int,
        height: Int,
        seconds: Double,
        fps: Int = 30,
        longSide: Int = 720,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil,
        budget: Int = framePixelsBudget
    ) -> JXLVideoPlan {
        let rate = min(30, max(1, fps))
        let w = max(2, width)
        let h = max(2, height)
        let validSpan = seconds.isFinite && seconds > 0 ? min(seconds, maxVideoSeconds) : maxVideoSeconds
        let outW: Int
        let outH: Int
        if let cw = targetWidth, let ch = targetHeight, cw > 0, ch > 0 {
            let fit = min(1.0, sqrt(Double(maxSingleFramePixels) / Double(cw * ch)))
            outW = max(2, Int(floor(Double(cw) * fit / 2.0)) * 2)
            outH = max(2, Int(floor(Double(ch) * fit / 2.0)) * 2)
        } else {
            let side = min(1920, max(16, longSide))
            let longDim = Double(max(w, h))
            let estFrames = max(1.0, ceil(validSpan * Double(rate)))
            let area = Double(w * h)
            let floorScale = min(1.0, Double(min(480, side)) / longDim)
            let floorPixels = floorScale * floorScale * area
            let sideScale = min(1.0, Double(side) / longDim)
            let most = max(
                floorPixels,
                min(
                    sideScale * sideScale * area,
                    min(maxPixelRate / Double(rate), Double(max(1, budget)) / estFrames)
                )
            )
            let scale = min(1.0, sqrt(most / area))
            func even(_ v: Int) -> Int {
                max(2, Int(floor(Double(v) * scale / 2.0)) * 2)
            }
            outW = scale < 1.0 ? even(w) : w
            outH = scale < 1.0 ? even(h) : h
        }
        let rawLimit = floor((Double(max(1, budget)) / Double(outW * outH) / Double(rate)) * 10.0) / 10.0
        let limitSeconds = min(validSpan, max(0.0, rawLimit))
        let cut = seconds.isFinite ? (limitSeconds < seconds - 1e-3) : true
        return JXLVideoPlan(
            width: outW,
            height: outH,
            fps: rate,
            seconds: limitSeconds,
            cut: cut,
            scaled: outW != w || outH != h
        )
    }
}
