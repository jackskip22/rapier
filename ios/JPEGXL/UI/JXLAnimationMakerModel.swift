// SPDX-License-Identifier: MIT
// Native state, strip geometry, straight-alpha crossfades, ImageIO multi-frame intake, and AVFoundation
// video frame extraction for the Animated JPEG XL maker, matching `jxl/maker.mjs` and `jxl/frames.mjs`.
import AVFoundation
import CoreGraphics
import CoreMedia
import CoreVideo
import Foundation
import ImageIO
import Photos
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public enum JXLCanvasSizeChoice: String, CaseIterable, Identifiable, Sendable {
    case first
    case largest
    case smallest

    public var id: String { rawValue }

    public var label: String {
        switch self {
        case .first: return "First"
        case .largest: return "Largest"
        case .smallest: return "Smallest"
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
        case .contain: return "Fit"
        case .cover: return "Fill"
        case .none: return "Original"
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
        case .high: return "High"
        case .veryHigh: return "Very high"
        case .lossless: return "Lossless"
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

public final class JXLMakerPicture: @unchecked Sendable, Identifiable {
    public struct Mix {
        public let a: JXLMakerPicture
        public let b: JXLMakerPicture
        public let t: Double
    }

    public let id = UUID()
    public let width: Int
    public let height: Int
    /// Straight (unpremultiplied) RGBA8 raster (`width * height * 4`), empty for synthetic crossfade frames.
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
        guard width > 0, height > 0, rgba.count == width * height * 4 else {
            return UIImage()
        }
        // Premultiply a copy for CoreGraphics display so transparent edges draw cleanly.
        var premul = [UInt8](rgba)
        var idx = 0
        while idx + 3 < premul.count {
            let a = UInt16(premul[idx + 3])
            if a < 255 {
                premul[idx] = UInt8((UInt16(premul[idx]) * a + 127) / 255)
                premul[idx + 1] = UInt8((UInt16(premul[idx + 1]) * a + 127) / 255)
                premul[idx + 2] = UInt8((UInt16(premul[idx + 2]) * a + 127) / 255)
            }
            idx += 4
        }
        let cfData = Data(premul) as CFData
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: cfData),
              let fullCG = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: width * 4,
                  space: space,
                  bitmapInfo: bitmapInfo,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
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
    case video = "Video"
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

public struct JXLVideoClipCandidate: Identifiable, @unchecked Sendable {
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

    private static let serialLock = NSLock()
    private static var nextSerialValue = 0

    public static func nextSerial() -> Int {
        serialLock.lock()
        defer { serialLock.unlock() }
        nextSerialValue += 1
        return nextSerialValue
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
        guard pictureWidth > 0, pictureHeight > 0, canvasWidth > 0, canvasHeight > 0,
              pictureRGBA.count == pictureWidth * pictureHeight * 4 else {
            return Data(count: max(0, total))
        }
        // Premultiply source for Lanczos/high-quality CGContext resampling, then unpremultiply back to straight RGBA.
        var srcPremul = [UInt8](pictureRGBA)
        var i = 0
        while i + 3 < srcPremul.count {
            let a = UInt16(srcPremul[i + 3])
            if a < 255 {
                srcPremul[i] = UInt8((UInt16(srcPremul[i]) * a + 127) / 255)
                srcPremul[i + 1] = UInt8((UInt16(srcPremul[i + 1]) * a + 127) / 255)
                srcPremul[i + 2] = UInt8((UInt16(srcPremul[i + 2]) * a + 127) / 255)
            }
            i += 4
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(srcPremul) as CFData),
              let cgImage = CGImage(
                  width: pictureWidth,
                  height: pictureHeight,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: pictureWidth * 4,
                  space: space,
                  bitmapInfo: bitmapInfo,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else {
            return Data(count: total)
        }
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
            // CoreGraphics origin is bottom-left; flip y so top-left placement matches HTML canvas.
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

    /// Straight-alpha blend matching `maker.mjs` `mixed(a, b, t)`.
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
            return (false, "Over 24 megapixels a frame.")
        }
        if keptCount > maxFrames {
            return (false, "At most \(maxFrames) frames at this size.")
        }
        let most = max(1, framePixelsBudget / max(1, area))
        if keptCount > most {
            return (false, "Too many frames: at most \(most) at this size.")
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
        let frameWord = tl.count == 1 ? "frame" : "frames"
        let secFormat = tl.totalMs < 10_000
            ? String(format: "%.2f", Double(tl.totalMs) / 1000.0)
            : String(format: "%.1f", Double(tl.totalMs) / 1000.0)
        return "\(tl.count) \(frameWord) \u{00B7} \(secFormat) s \u{00B7} \(canvas.width) \u{00D7} \(canvas.height)"
    }

    public static func buildAnimationFrames(
        frames: [JXLMakerFrame],
        settings: JXLCanvasSettings
    ) throws -> (width: Int, height: Int, encodedFrames: [JXLAnimationFrameInput]) {
        guard let canvas = canvasSize(for: frames, settings: settings) else {
            throw JXLError(code: "JXL_FRAMING", message: "No active frames to encode.")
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

    // MARK: - Strip Edits (`maker.mjs` parity)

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

    /// Computes exact video frame dimensions and duration cap (`frames.mjs` `videoPlan`).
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

// MARK: - ImageIO Still & Multi-Frame Reader + AVFoundation Video Extractor

public enum JXLMakerMediaReader {
    public struct ImportedSequence: Sendable {
        public let frames: [JXLMakerFrame]
        public let sourceKind: JXLMakerSourceKind
        public let loops: Int?
        public let note: String
    }

    public static func inspectVideoCandidate(
        at url: URL,
        fileSize: Int,
        route explicitRoute: JXLVideoContainerRoute? = nil,
        engine: JXLEngineProtocol = JXLEngine.shared
    ) async throws -> JXLVideoClipCandidate {
        guard let route = explicitRoute ?? JXLVideoContainerRouter.classify(fileAt: url) else {
            throw JXLError(code: "JXL_INPUT", message: "This video cannot be played.")
        }
        switch route {
        case .avFoundation:
            let asset = AVURLAsset(url: url)
            let durationTime = try await asset.load(.duration)
            let seconds = max(0.1, CMTimeGetSeconds(durationTime).isFinite ? CMTimeGetSeconds(durationTime) : 1.0)
            let videoTracks = try await asset.loadTracks(withMediaType: .video)
            guard let track = videoTracks.first else {
                throw JXLError(code: "JXL_INPUT", message: "This file has no picture.")
            }
            let naturalSize = try await track.load(.naturalSize)
            let preferredTransform = try await track.load(.preferredTransform)
            let transformed = naturalSize.applying(preferredTransform)
            let width = max(2, Int(abs(transformed.width).rounded()))
            let height = max(2, Int(abs(transformed.height).rounded()))
            let audioTracks = (try? await asset.loadTracks(withMediaType: .audio)) ?? []
            return JXLVideoClipCandidate(
                url: url,
                filename: url.lastPathComponent,
                fileSize: fileSize,
                naturalWidth: width,
                naturalHeight: height,
                durationSeconds: seconds,
                hasAudio: !audioTracks.isEmpty,
                route: route,
                posterImage: nil
            )

        case .mediabunny(let container):
            let info = try await engine.probeMediabunnyVideo(
                at: url,
                mimeType: container.mimeType,
                includePoster: true
            )
            let poster: UIImage?
            if let rgba = info.posterRGBA, info.posterWidth > 0, info.posterHeight > 0 {
                poster = JXLMakerPicture.make(
                    width: info.posterWidth,
                    height: info.posterHeight,
                    straightRGBA: rgba
                ).thumbnail
            } else {
                poster = nil
            }
            return JXLVideoClipCandidate(
                url: url,
                filename: url.lastPathComponent,
                fileSize: fileSize,
                naturalWidth: max(2, info.width),
                naturalHeight: max(2, info.height),
                durationSeconds: max(0.1, info.durationSeconds),
                hasAudio: info.hasAudio,
                route: route,
                posterImage: poster
            )
        }
    }

    public static func extractVideoFrames(
        candidate: JXLVideoClipCandidate,
        startSeconds: Double,
        endSeconds: Double,
        fps: Int = 30,
        longSide: Int = 1920,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil,
        remainingBudget: Int,
        engine: JXLEngineProtocol = JXLEngine.shared,
        onProgress: (@Sendable (Int, Int) -> Void)? = nil
    ) async throws -> ImportedSequence {
        switch candidate.route {
        case .avFoundation:
            let minGap = min(0.05, candidate.durationSeconds)
            let clampedStart = max(0.0, min(startSeconds, max(0.0, candidate.durationSeconds - minGap)))
            let clampedEnd = min(candidate.durationSeconds, max(clampedStart + minGap, endSeconds))
            let requestedSpan = clampedEnd - clampedStart
            let plan = JXLMakerLogic.videoPlan(
                width: candidate.naturalWidth,
                height: candidate.naturalHeight,
                seconds: requestedSpan,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: remainingBudget
            )
            guard plan.width * plan.height <= remainingBudget, plan.seconds > 0 else {
                throw JXLError(code: "JXL_MEMORY", message: "No room for more frames.")
            }

            let asset = AVURLAsset(url: candidate.url)
            let generator = AVAssetImageGenerator(asset: asset)
            generator.appliesPreferredTrackTransform = true
            let step = 1.0 / Double(plan.fps)
            let tol = CMTime(seconds: min(0.04, step * 0.35), preferredTimescale: 600)
            generator.requestedTimeToleranceBefore = tol
            generator.requestedTimeToleranceAfter = tol
            generator.maximumSize = CGSize(
                width: CGFloat(max(plan.width, plan.height) * 2),
                height: CGFloat(max(plan.width, plan.height) * 2)
            )

            var sampleTimes: [Double] = []
            var cursor = clampedStart
            let stopAt = clampedStart + plan.seconds
            while cursor < stopAt - 1e-6 && sampleTimes.count < JXLMakerLogic.maxFrames {
                sampleTimes.append(cursor)
                cursor += step
            }
            if sampleTimes.isEmpty {
                sampleTimes.append(clampedStart)
            }

            var extracted: [JXLMakerFrame] = []
            extracted.reserveCapacity(sampleTimes.count)
            let total = sampleTimes.count

            for (index, tSec) in sampleTimes.enumerated() {
                try Task.checkCancellation()
                onProgress?(index + 1, total)
                let reqTime = CMTime(seconds: tSec, preferredTimescale: 600)
                let cgImage = try await generator.image(at: reqTime).image
                let rgba = renderCGImageToStraightRGBA8(cgImage, targetWidth: plan.width, targetHeight: plan.height, orientation: 1)
                let pic = JXLMakerPicture.make(width: plan.width, height: heightOrOne(plan.height), straightRGBA: rgba)
                let nextSec = index + 1 < sampleTimes.count ? sampleTimes[index + 1] : max(stopAt, tSec + step)
                let durationMs = max(1, Int(((nextSec - tSec) * 1000.0).rounded()))
                extracted.append(JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: durationMs))
            }

            return ImportedSequence(
                frames: extracted,
                sourceKind: .video,
                loops: nil,
                note: formatVideoNotes(filename: candidate.filename, hasAudio: candidate.hasAudio, cut: plan.cut, seconds: plan.seconds)
            )

        case .mediabunny(let container):
            let clampedStart = max(0.0, min(startSeconds, max(0.0, candidate.durationSeconds - 0.001)))
            let clampedEnd = min(candidate.durationSeconds, endSeconds > clampedStart ? endSeconds : candidate.durationSeconds)
            let requestedSpan = max(0.001, clampedEnd - clampedStart)
            let plan = JXLMakerLogic.videoPlan(
                width: candidate.naturalWidth,
                height: candidate.naturalHeight,
                seconds: requestedSpan,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: remainingBudget
            )
            guard plan.width * plan.height <= remainingBudget, plan.seconds > 0 else {
                throw JXLError(code: "JXL_MEMORY", message: "No room for more frames.")
            }
            let estTotal = plan.estimatedFrameCount
            let decoded = try await engine.readMediabunnyVideo(
                at: candidate.url,
                mimeType: container.mimeType,
                startSeconds: clampedStart,
                endSeconds: clampedEnd,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: remainingBudget
            ) { frac in
                let current = min(estTotal, max(1, Int(ceil(frac * Double(estTotal)))))
                onProgress?(current, estTotal)
            }

            var extracted: [JXLMakerFrame] = []
            extracted.reserveCapacity(decoded.frames.count)
            for item in decoded.frames.prefix(JXLMakerLogic.maxFrames) {
                try Task.checkCancellation()
                let pic = JXLMakerPicture.make(
                    width: decoded.width,
                    height: heightOrOne(decoded.height),
                    straightRGBA: item.rgbaBytes
                )
                extracted.append(JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: item.durationMs))
            }
            guard !extracted.isEmpty else {
                throw JXLError(code: "JXL_INPUT", message: "This file has no picture.")
            }

            return ImportedSequence(
                frames: extracted,
                sourceKind: .video,
                loops: nil,
                note: formatVideoNotes(
                    filename: candidate.filename,
                    hasAudio: decoded.hasAudio || candidate.hasAudio,
                    cut: decoded.cut,
                    seconds: decoded.seconds
                )
            )
        }
    }

    private static func formatVideoNotes(filename: String, hasAudio: Bool, cut: Bool, seconds: Double) -> String {
        var notes: [String] = []
        if hasAudio {
            notes.append("\(filename): sound dropped")
        }
        if cut {
            notes.append(hasAudio ? "cut to \(String(format: "%.1f", seconds)) s" : "\(filename): cut to \(String(format: "%.1f", seconds)) s")
        }
        return notes.joined(separator: " \u{00B7} ")
    }

    private static func heightOrOne(_ h: Int) -> Int { max(1, h) }

    public struct FullAnimationSequence: Equatable, Sendable {
        public let width: Int
        public let height: Int
        public let loops: Int
        public let isAPNG: Bool
        public let frames: [JXLAnimationFrameInput]
    }

    /// True only when `url` is a multi-frame animated GIF, APNG, or animated WebP (never multi-image HEIC/DNG/TIFF).
    public static func isMultiFrameAnimatedImage(at url: URL) -> Bool {
        if JXLSignature.isValidJPEGXL(at: url) || JXLSignature.isJPEG(at: url) || JXLSignature.isTIFF(at: url) {
            return false
        }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary),
              CGImageSourceGetCount(source) >= 2 else {
            return false
        }
        let uti = (CGImageSourceGetType(source) as String?) ?? ""
        let kind = animatedKind(forUTI: uti, filename: url.lastPathComponent)
        return kind == .gif || kind == .apng || kind == .webp
    }

    /// Reads every frame of an animated GIF, APNG, or animated WebP without dropping any frame.
    /// Refuses with `JXL_DIMENSIONS` / `JXL_FRAMING` if the animation exceeds the encoder ceiling so motion is never cut.
    public static func readFullAnimationFrames(
        at url: URL,
        longerSide: Int? = nil
    ) throws -> FullAnimationSequence {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else {
            throw JXLError(code: "JXL_INPUT", message: "This animation cannot be read.")
        }
        let uti = (CGImageSourceGetType(source) as String?) ?? ""
        let kind = animatedKind(forUTI: uti, filename: url.lastPathComponent)
        let count = CGImageSourceGetCount(source)
        guard (kind == .gif || kind == .apng || kind == .webp), count >= 2 else {
            throw JXLError(code: "JXL_INPUT", message: "Input is not a multi-frame animated image.")
        }
        guard count <= 3600 else {
            throw JXLError(code: "JXL_FRAMING", message: "Animation exceeds the 3,600-frame limit.")
        }

        let firstProps = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
        let rawW = (firstProps[kCGImagePropertyPixelWidth] as? Int) ?? 1
        let rawH = (firstProps[kCGImagePropertyPixelHeight] as? Int) ?? 1
        let orient = (firstProps[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let swaps = orient >= 5 && orient <= 8
        let origW = max(1, swaps ? rawH : rawW)
        let origH = max(1, swaps ? rawW : rawH)

        var targetW = origW
        var targetH = origH
        if let side = longerSide, side > 0, max(origW, origH) > side {
            if origW >= origH {
                targetW = side
                targetH = max(1, Int((Double(origH) * Double(side) / Double(origW)).rounded()))
            } else {
                targetH = side
                targetW = max(1, Int((Double(origW) * Double(side) / Double(origH)).rounded()))
            }
        }

        let (framePixels, frameOverflow) = targetW.multipliedReportingOverflow(by: targetH)
        let (totalPixels, totalOverflow) = framePixels.multipliedReportingOverflow(by: count)
        if frameOverflow || totalOverflow || framePixels > 24_000_000 || totalPixels > 80_000_000 {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Animation exceeds frame or memory limits.")
        }

        let containerProps = (CGImageSourceCopyProperties(source, nil) as? [CFString: Any]) ?? [:]
        let loops = extractLoopCount(from: containerProps, kind: kind)
        var frames: [JXLAnimationFrameInput] = []
        frames.reserveCapacity(count)

        for idx in 0..<count {
            try Task.checkCancellation()
            let frameInput: JXLAnimationFrameInput = try autoreleasepool {
                guard let cg = CGImageSourceCreateImageAtIndex(source, idx, opts as CFDictionary) else {
                    throw JXLError(code: "JXL_INPUT", message: "Animated frame \(idx + 1) could not be decoded.")
                }
                let frameProps = (CGImageSourceCopyPropertiesAtIndex(source, idx, nil) as? [CFString: Any]) ?? [:]
                let delayMs = extractFrameDelayMs(from: frameProps, kind: kind)
                let frameOrient = (frameProps[kCGImagePropertyOrientation] as? UInt32) ?? orient
                let rgba = renderCGImageToStraightRGBA8(
                    cg,
                    targetWidth: targetW,
                    targetHeight: targetH,
                    orientation: frameOrient
                )
                return JXLAnimationFrameInput(rgbaBytes: rgba, durationMs: delayMs)
            }
            frames.append(frameInput)
        }

        return FullAnimationSequence(
            width: targetW,
            height: targetH,
            loops: loops,
            isAPNG: kind == .apng,
            frames: frames
        )
    }

    public static func readImageOrAnimation(
        at url: URL,
        remainingBudget: Int,
        onProgress: (@Sendable (Int, Int) -> Void)? = nil
    ) throws -> ImportedSequence {
        if JXLSignature.isValidJPEGXL(at: url) || url.pathExtension.lowercased() == "jxl" {
            throw JXLError(code: "JXL_ALREADY", message: "Already JPEG XL.")
        }
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else {
            throw JXLError(code: "JXL_INPUT", message: "This picture cannot be read.")
        }
        let uti = (CGImageSourceGetType(source) as String?) ?? ""
        let count = CGImageSourceGetCount(source)
        guard count >= 1 else {
            throw JXLError(code: "JXL_INPUT", message: "This picture cannot be read.")
        }

        if count >= 2 {
            let firstProps = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
            let rawW = (firstProps[kCGImagePropertyPixelWidth] as? Int) ?? 1
            let rawH = (firstProps[kCGImagePropertyPixelHeight] as? Int) ?? 1
            let orient = (firstProps[kCGImagePropertyOrientation] as? UInt32) ?? 1
            let swaps = orient >= 5 && orient <= 8
            let origW = max(1, swaps ? rawH : rawW)
            let origH = max(1, swaps ? rawW : rawH)
            let kind = animatedKind(forUTI: uti, filename: url.lastPathComponent)
            let desiredCount = min(count, JXLMakerLogic.maxFrames)
            guard remainingBudget >= 64 * 64 else {
                throw JXLError(code: "JXL_MEMORY", message: "No room for more frames.")
            }

            var w = origW
            var h = origH
            let (origPixels, pxOverflow) = origW.multipliedReportingOverflow(by: origH)
            let maxPerFrameBudget = kind == .pictures
                ? max(64 * 64, min(JXLMakerLogic.maxSingleFramePixels, remainingBudget / max(1, desiredCount)))
                : JXLMakerLogic.maxSingleFramePixels
            if pxOverflow || origPixels > maxPerFrameBudget {
                if kind != .pictures && (pxOverflow || origPixels > JXLMakerLogic.maxSingleFramePixels) {
                    throw JXLError(code: "JXL_DIMENSIONS", message: "Over 24 megapixels a frame.")
                }
                let scale = sqrt(Double(maxPerFrameBudget) / Double(max(1, origPixels)))
                w = max(16, Int((Double(origW) * scale).rounded(.down)))
                h = max(16, Int((Double(origH) * scale).rounded(.down)))
            }
            if w * h > remainingBudget {
                throw JXLError(code: "JXL_MEMORY", message: "No room for more frames.")
            }

            let useThumbnailSubsample = (w < origW || h < origH)
            let maxThumbSide = max(w, h)
            let kept = max(1, min(desiredCount, remainingBudget / max(1, w * h)))
            let containerProps = (CGImageSourceCopyProperties(source, nil) as? [CFString: Any]) ?? [:]
            let loops = extractLoopCount(from: containerProps, kind: kind)

            var frames: [JXLMakerFrame] = []
            frames.reserveCapacity(kept)
            for idx in 0..<kept {
                try Task.checkCancellation()
                onProgress?(idx + 1, kept)
                let frameResult: JXLMakerFrame? = autoreleasepool {
                    let frameProps = (CGImageSourceCopyPropertiesAtIndex(source, idx, nil) as? [CFString: Any]) ?? [:]
                    let delayMs = extractFrameDelayMs(from: frameProps, kind: kind)
                    if useThumbnailSubsample {
                        let thumbOpts: [CFString: Any] = [
                            kCGImageSourceCreateThumbnailFromImageAlways: true,
                            kCGImageSourceCreateThumbnailWithTransform: true,
                            kCGImageSourceThumbnailMaxPixelSize: maxThumbSide,
                            kCGImageSourceShouldCache: false,
                        ]
                        guard let thumbCG = CGImageSourceCreateThumbnailAtIndex(source, idx, thumbOpts as CFDictionary) else {
                            return nil
                        }
                        let rgba = renderCGImageToStraightRGBA8(thumbCG, targetWidth: w, targetHeight: h, orientation: 1)
                        let pic = JXLMakerPicture.make(width: w, height: h, straightRGBA: rgba)
                        return JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: delayMs)
                    } else {
                        guard let cg = CGImageSourceCreateImageAtIndex(source, idx, opts as CFDictionary) else {
                            return nil
                        }
                        let frameOrient = (frameProps[kCGImagePropertyOrientation] as? UInt32) ?? orient
                        let rgba = renderCGImageToStraightRGBA8(cg, targetWidth: w, targetHeight: h, orientation: frameOrient)
                        let pic = JXLMakerPicture.make(width: w, height: h, straightRGBA: rgba)
                        return JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: delayMs)
                    }
                }
                if let frameResult {
                    frames.append(frameResult)
                }
            }
            guard !frames.isEmpty else {
                throw JXLError(code: "JXL_INPUT", message: "This animation had no readable frames.")
            }
            let cutNote = kept < count ? "\(url.lastPathComponent): first \(frames.count) of \(count) frames kept" : ""
            return ImportedSequence(frames: frames, sourceKind: kind, loops: loops, note: cutNote)
        }

        // Single still image: inspect header dimensions before decoding pixels so 48 MP camera stills
        // downsample proportionally in one pass instead of spiking memory or failing the 24 MP frame ceiling.
        guard remainingBudget >= 64 * 64 else {
            throw JXLError(code: "JXL_MEMORY", message: "No room for more frames.")
        }
        let props = (CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any]) ?? [:]
        let orient = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
        let swaps = orient >= 5 && orient <= 8
        let headerW = (props[kCGImagePropertyPixelWidth] as? Int) ?? 0
        let headerH = (props[kCGImagePropertyPixelHeight] as? Int) ?? 0
        let maxAllowedPixels = max(64 * 64, min(JXLMakerLogic.maxSingleFramePixels, remainingBudget))

        let pic: JXLMakerPicture = try autoreleasepool {
            if headerW > 0, headerH > 0 {
                let origW = max(1, swaps ? headerH : headerW)
                let origH = max(1, swaps ? headerW : headerH)
                let (origPixels, overflow) = origW.multipliedReportingOverflow(by: origH)
                if overflow || origPixels > maxAllowedPixels {
                    let scale = sqrt(Double(maxAllowedPixels) / Double(max(1, origPixels)))
                    let targetW = max(16, Int((Double(origW) * scale).rounded(.down)))
                    let targetH = max(16, Int((Double(origH) * scale).rounded(.down)))
                    let maxPixelSide = max(targetW, targetH)
                    let thumbOpts: [CFString: Any] = [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: maxPixelSide,
                        kCGImageSourceShouldCache: false,
                    ]
                    if let thumbCG = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOpts as CFDictionary),
                       thumbCG.width > 0, thumbCG.height > 0 {
                        let outW = thumbCG.width
                        let outH = thumbCG.height
                        let rgba = renderCGImageToStraightRGBA8(thumbCG, targetWidth: outW, targetHeight: outH, orientation: 1)
                        return JXLMakerPicture.make(width: outW, height: outH, straightRGBA: rgba)
                    }
                }
            }

            guard let cg = CGImageSourceCreateImageAtIndex(source, 0, opts as CFDictionary) else {
                throw JXLError(code: "JXL_INPUT", message: "This picture cannot be read.")
            }
            let rawW = max(1, swaps ? cg.height : cg.width)
            let rawH = max(1, swaps ? cg.width : cg.height)
            var outW = rawW
            var outH = rawH
            let (px, overflow) = rawW.multipliedReportingOverflow(by: rawH)
            if overflow || px > maxAllowedPixels {
                let scale = sqrt(Double(maxAllowedPixels) / Double(max(1, px)))
                outW = max(16, Int((Double(rawW) * scale).rounded(.down)))
                outH = max(16, Int((Double(rawH) * scale).rounded(.down)))
            }
            let rgba = renderCGImageToStraightRGBA8(cg, targetWidth: outW, targetHeight: outH, orientation: orient)
            return JXLMakerPicture.make(width: outW, height: outH, straightRGBA: rgba)
        }
        return ImportedSequence(
            frames: [JXLMakerFrame(id: JXLMakerLogic.nextSerial(), picture: pic, durationMs: JXLMakerLogic.defaultDelayMs)],
            sourceKind: .pictures,
            loops: nil,
            note: ""
        )
    }

    private static func animatedKind(forUTI uti: String, filename: String) -> JXLMakerSourceKind {
        let lowerUTI = uti.lowercased()
        let ext = (filename as NSString).pathExtension.lowercased()
        if lowerUTI.contains("gif") || ext == "gif" { return .gif }
        if lowerUTI.contains("png") || ext == "png" || ext == "apng" { return .apng }
        if lowerUTI.contains("webp") || ext == "webp" { return .webp }
        return .pictures
    }

    private static func extractLoopCount(from props: [CFString: Any], kind: JXLMakerSourceKind) -> Int {
        switch kind {
        case .gif:
            if let dict = props[kCGImagePropertyGIFDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyGIFLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
        case .apng:
            if let dict = props[kCGImagePropertyPNGDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyAPNGLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
        case .webp:
            if let dict = props[kCGImagePropertyWebPDictionary] as? [CFString: Any],
               let n = dict[kCGImagePropertyWebPLoopCount] as? Int {
                return max(0, min(65_535, n))
            }
        case .pictures, .video:
            break
        }
        return 0
    }

    private static func extractFrameDelayMs(from props: [CFString: Any], kind: JXLMakerSourceKind) -> Int {
        var seconds: Double?
        if let gif = props[kCGImagePropertyGIFDictionary] as? [CFString: Any] {
            seconds = (gif[kCGImagePropertyGIFUnclampedDelayTime] as? Double)
                ?? (gif[kCGImagePropertyGIFDelayTime] as? Double)
        } else if let png = props[kCGImagePropertyPNGDictionary] as? [CFString: Any] {
            seconds = (png[kCGImagePropertyAPNGUnclampedDelayTime] as? Double)
                ?? (png[kCGImagePropertyAPNGDelayTime] as? Double)
        } else if let webp = props[kCGImagePropertyWebPDictionary] as? [CFString: Any] {
            seconds = (webp[kCGImagePropertyWebPUnclampedDelayTime] as? Double)
                ?? (webp[kCGImagePropertyWebPDelayTime] as? Double)
        }
        let ms = Int(((seconds ?? 0.1) * 1000.0).rounded())
        if kind == .gif && ms <= 10 {
            return 100
        }
        return JXLMakerLogic.clampDelay(ms)
    }

    public static func renderCGImageToStraightRGBA8(
        _ cgImage: CGImage,
        targetWidth: Int,
        targetHeight: Int,
        orientation: UInt32
    ) -> Data {
        let total = targetWidth * targetHeight * 4
        var pixelData = Data(count: total)
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        let swaps = orientation >= 5 && orientation <= 8
        pixelData.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress,
                  let ctx = CGContext(
                      data: base,
                      width: targetWidth,
                      height: targetHeight,
                      bitsPerComponent: 8,
                      bytesPerRow: targetWidth * 4,
                      space: space,
                      bitmapInfo: bitmapInfo.rawValue
                  ) else { return }
            ctx.interpolationQuality = .high
            applyEXIFOrientation(to: ctx, orientation: orientation, width: targetWidth, height: targetHeight)
            let rect = swaps
                ? CGRect(x: 0, y: 0, width: targetHeight, height: targetWidth)
                : CGRect(x: 0, y: 0, width: targetWidth, height: targetHeight)
            ctx.draw(cgImage, in: rect)
        }
        if cgImage.alphaInfo != .none && cgImage.alphaInfo != .noneSkipLast && cgImage.alphaInfo != .noneSkipFirst {
            JXLMakerLogic.unpremultiplyRGBA8InPlace(&pixelData)
        }
        return pixelData
    }

    private static func applyEXIFOrientation(to ctx: CGContext, orientation: UInt32, width: Int, height: Int) {
        let w = CGFloat(width)
        let h = CGFloat(height)
        switch orientation {
        case 2:
            ctx.translateBy(x: w, y: 0)
            ctx.scaleBy(x: -1, y: 1)
        case 3:
            ctx.translateBy(x: w, y: h)
            ctx.rotate(by: .pi)
        case 4:
            ctx.translateBy(x: 0, y: h)
            ctx.scaleBy(x: 1, y: -1)
        case 5:
            ctx.translateBy(x: 0, y: h)
            ctx.rotate(by: -.pi / 2)
            ctx.translateBy(x: h, y: 0)
            ctx.scaleBy(x: -1, y: 1)
        case 6:
            ctx.translateBy(x: 0, y: h)
            ctx.rotate(by: -.pi / 2)
        case 7:
            ctx.translateBy(x: w, y: 0)
            ctx.rotate(by: .pi / 2)
            ctx.translateBy(x: h, y: 0)
            ctx.scaleBy(x: -1, y: 1)
        case 8:
            ctx.translateBy(x: w, y: 0)
            ctx.rotate(by: .pi / 2)
        default:
            break
        }
    }

    /// Synthesizes a compact colorful MP4 clip for unit and simulator UI tests.
    public static func makeSyntheticMP4Video(
        at outputURL: URL,
        width: Int = 320,
        height: Int = 240,
        frameCount: Int = 12,
        fps: Int = 12
    ) async throws {
        if FileManager.default.fileExists(atPath: outputURL.path) {
            try? FileManager.default.removeItem(at: outputURL)
        }
        let writer = try AVAssetWriter(outputURL: outputURL, fileType: .mp4)
        let videoSettings: [String: Any] = [
            AVVideoCodecKey: AVVideoCodecType.h264,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
        ]
        let input = AVAssetWriterInput(mediaType: .video, outputSettings: videoSettings)
        input.expectsMediaDataInRealTime = false
        let attrs: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: Int(kCVPixelFormatType_32BGRA),
            kCVPixelBufferWidthKey as String: width,
            kCVPixelBufferHeightKey as String: height,
        ]
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: attrs)
        writer.add(input)
        guard writer.startWriting() else {
            throw JXLError(code: "JXL_IO", message: "Could not start MP4 test writer.")
        }
        writer.startSession(atSourceTime: .zero)

        for idx in 0..<frameCount {
            while !input.isReadyForMoreMediaData {
                try await Task.sleep(for: .milliseconds(10))
            }
            var pb: CVPixelBuffer?
            CVPixelBufferCreate(kCFAllocatorDefault, width, height, kCVPixelFormatType_32BGRA, attrs as CFDictionary, &pb)
            if let buffer = pb {
                CVPixelBufferLockBaseAddress(buffer, [])
                if let base = CVPixelBufferGetBaseAddress(buffer)?.assumingMemoryBound(to: UInt8.self) {
                    let strideBytes = CVPixelBufferGetBytesPerRow(buffer)
                    let barX = (idx * width) / max(1, frameCount)
                    for y in 0..<height {
                        for x in 0..<width {
                            let off = y * strideBytes + x * 4
                            let inBar = abs(x - barX) < 28
                            base[off] = inBar ? 250 : UInt8((y * 200) / max(1, height) + 30)     // B
                            base[off + 1] = inBar ? 190 : UInt8((x * 180) / max(1, width) + 40)  // G
                            base[off + 2] = inBar ? 60 : UInt8(60 + (idx * 15) % 160)            // R
                            base[off + 3] = 255
                        }
                    }
                }
                CVPixelBufferUnlockBaseAddress(buffer, [])
                let pts = CMTime(value: CMTimeValue(idx), timescale: CMTimeScale(fps))
                adaptor.append(buffer, withPresentationTime: pts)
            }
        }
        input.markAsFinished()
        await writer.finishWriting()
    }
}

// MARK: - Observable ViewModel

@MainActor
public final class JXLAnimationMakerViewModel: ObservableObject {
    public struct EncodedAnimationResult: Equatable {
        public let jxlBytes: Data
        public let fileURL: URL
        public let outputFilename: String
        public let sourceBytes: Int
        public let hasVideoSource: Bool
        public let everyFrameExact: Bool
        public let stateKey: String
    }

    @Published public private(set) var frames: [JXLMakerFrame] = []
    @Published public var selectedIDs: Set<Int> = []
    @Published public var anchorID: Int = 0
    @Published public private(set) var history: [[JXLMakerFrame]] = []
    @Published public private(set) var future: [[JXLMakerFrame]] = []
    @Published public private(set) var sources: [JXLMakerSourceRecord] = []

    @Published public var settings = JXLCanvasSettings() {
        didSet { invalidateMadeIfStale() }
    }
    @Published public var qualityChoice: JXLMakerQualityChoice = .lossless {
        didSet { invalidateMadeIfStale() }
    }
    @Published public var qualityChosenByUser = false
    @Published public var effort: Int = 7 {
        didSet { invalidateMadeIfStale() }
    }
    @Published public var delayFieldText: String = "100"
    @Published public var loopsFieldText: String = "" {
        didSet { invalidateMadeIfStale() }
    }
    @Published public var loopsChosenByUser = false

    @Published public var rangeFrom: Int = 1
    @Published public var rangeTo: Int = 1
    @Published public var rangeEvery: Int = 1

    @Published public var pendingClip: JXLVideoClipCandidate? { didSet { syncMakerProtectedPaths() } }
    @Published public private(set) var isWorking = false
    @Published public private(set) var progressFraction: Double = 0
    @Published public var statusText: String = ""
    @Published public var problemText: String?

    @Published public private(set) var result: EncodedAnimationResult? {
        didSet {
            resultFileURL = result?.fileURL
            syncMakerProtectedPaths()
        }
    }
    private var resultFileURL: URL?
    private let sessionProtectionID = UUID()
    @Published public private(set) var previewFrames: [(image: UIImage, durationMs: Int)] = []
    @Published public var savedToPhotos = false
    @Published public var exportDocument: JXLFileDocument?
    @Published public var isPresentingExporter = false

    private let engine: JXLEngineProtocol
    private var activeTask: Task<Void, Never>?
    private var clipContinuation: CheckedContinuation<Void, Never>?
    private var didLoadDebugSample = false
    private var memoryWarningObserver: NSObjectProtocol?

    public init(engine: JXLEngineProtocol = JXLEngine.shared) {
        self.engine = engine
        self.memoryWarningObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            Task { @MainActor [weak self] in
                self?.handleMemoryWarning()
            }
        }
    }

    deinit {
        activeTask?.cancel()
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
        Self.removeMakerOutputFileIfTemporary(resultFileURL)
        if let cont = clipContinuation {
            clipContinuation = nil
            cont.resume()
        }
        if let obs = memoryWarningObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    nonisolated private static func removeMakerOutputFileIfTemporary(_ url: URL?) {
        guard let url else { return }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let outDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-maker-out", isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL
        guard resolved.deletingLastPathComponent().path == outDir.path else { return }
        try? FileManager.default.removeItem(at: resolved)
        if let remaining = try? FileManager.default.contentsOfDirectory(atPath: outDir.path), remaining.isEmpty {
            try? FileManager.default.removeItem(at: outDir)
        }
    }

    /// Drops retained undo/redo frame snapshots under system memory pressure while keeping active timeline frames intact.
    private func syncMakerProtectedPaths() {
        var paths = Set<String>()
        if let url = resultFileURL { paths.insert(url.path) }
        if let clipURL = pendingClip?.url { paths.insert(clipURL.path) }
        JXLActiveSessionProtector.setProtectedPaths(paths, forOwner: sessionProtectionID)
    }

    public func handleMemoryWarning() {
        if !history.isEmpty { history.removeAll() }
        if !future.isEmpty { future.removeAll() }
    }

    public var canUndo: Bool { !history.isEmpty }
    public var canRedo: Bool { !future.isEmpty }
    public var canMake: Bool { !isWorking && JXLMakerLogic.timeline(for: frames).count > 0 }
    public var summaryText: String { JXLMakerLogic.summary(frames: frames, settings: settings) }

    public var beforeCaption: String {
        let total = sources.reduce(0) { $0 + $1.size }
        var seen = Set<JXLMakerSourceKind>()
        var orderedKinds: [String] = []
        for src in sources where seen.insert(src.kind).inserted {
            orderedKinds.append(src.kind.rawValue)
        }
        guard !orderedKinds.isEmpty else { return "" }
        return "\(orderedKinds.joined(separator: " + ")) \u{00B7} \(JXLWords.bytes(total))"
    }

    public var afterCaption: String {
        guard let result else { return "" }
        var parts = ["JPEG XL", JXLWords.bytes(result.jxlBytes.count)]
        if !result.hasVideoSource && result.sourceBytes > 0 {
            let change = Int(((1.0 - Double(result.jxlBytes.count) / Double(result.sourceBytes)) * 100.0).rounded())
            if change > 0 {
                parts.append("\(change)% smaller")
            } else if change < 0 {
                parts.append("\(-change)% larger")
            }
        }
        if result.everyFrameExact {
            parts.append("every frame exact")
        }
        return parts.joined(separator: " \u{00B7} ")
    }

    public var parsedLoops: Int {
        let trimmed = loopsFieldText.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, let n = Int(trimmed) else { return 0 }
        return JXLMakerLogic.clampLoops(n)
    }

    private var currentStateKey: String {
        let frameDesc = frames.map { "\($0.id):\($0.durationMs):\($0.skip)" }.joined(separator: ",")
        return "\(frameDesc)|\(settings.size.rawValue)|\(settings.scale.rawValue)|\(settings.fit.rawValue)|\(settings.alignX)|\(settings.alignY)|\(qualityChoice.rawValue)|\(effort)|\(parsedLoops)"
    }

    // MARK: - Selection & Strip Actions

    public func tapFrame(_ id: Int, multiSelect: Bool = false, extendRange: Bool = false) {
        if extendRange && anchorID != 0 {
            selectedIDs = JXLMakerLogic.span(frames, anchorID: anchorID, targetID: id)
        } else if multiSelect {
            if selectedIDs.contains(id) {
                selectedIDs.remove(id)
            } else {
                selectedIDs.insert(id)
            }
            anchorID = id
        } else {
            if selectedIDs.count == 1 && selectedIDs.contains(id) {
                selectedIDs.removeAll()
            } else {
                selectedIDs = [id]
            }
            anchorID = id
        }
        syncDelayFieldFromSelection()
    }

    public func selectRange() {
        selectedIDs = JXLMakerLogic.pickRange(frames, from: rangeFrom, to: rangeTo, every: rangeEvery)
        anchorID = selectedIDs.first ?? 0
        syncDelayFieldFromSelection()
    }

    public func toggleSelectAll() {
        if selectedIDs.count == frames.count {
            selectedIDs.removeAll()
        } else {
            selectedIDs = Set(frames.map(\.id))
        }
        syncDelayFieldFromSelection()
    }

    public func commitDelayField() {
        let parsed = Int(delayFieldText.trimmingCharacters(in: .whitespaces)) ?? JXLMakerLogic.defaultDelayMs
        let clamped = JXLMakerLogic.clampDelay(parsed)
        delayFieldText = "\(clamped)"
        commit(JXLMakerLogic.applyDelay(frames, selected: selectedIDs, delayMs: clamped), selected: selectedIDs)
    }

    public func performAction(_ action: String) {
        switch action {
        case "undo":
            undo()
        case "redo":
            redo()
        case "skip":
            guard !selectedIDs.isEmpty else { return }
            commit(JXLMakerLogic.skip(frames, selected: selectedIDs), selected: selectedIDs)
        case "copy":
            guard !selectedIDs.isEmpty else { return }
            let dup = JXLMakerLogic.duplicate(frames, selected: selectedIDs)
            commit(dup.frames, selected: dup.made)
        case "remove":
            guard !selectedIDs.isEmpty else { return }
            let firstIdx = frames.firstIndex { selectedIDs.contains($0.id) } ?? 0
            let remaining = JXLMakerLogic.remove(frames, selected: selectedIDs)
            let nextSelected: Set<Int>
            if !remaining.isEmpty {
                let pick = remaining[min(firstIdx, remaining.count - 1)].id
                anchorID = pick
                nextSelected = [pick]
            } else {
                anchorID = 0
                nextSelected = []
            }
            commit(remaining, selected: nextSelected)
        case "reverse":
            guard !frames.isEmpty else { return }
            commit(JXLMakerLogic.reverse(frames, selected: selectedIDs), selected: selectedIDs)
        case "boomerang":
            guard !frames.isEmpty else { return }
            commit(JXLMakerLogic.boomerang(frames, selected: selectedIDs), selected: selectedIDs)
        case "fade":
            guard !frames.isEmpty else { return }
            let faded = JXLMakerLogic.fade(frames, selected: selectedIDs)
            if !faded.made.isEmpty {
                commit(faded.frames, selected: faded.made)
            }
        default:
            break
        }
    }

    public func nudgeSelected(step: Int) {
        guard !selectedIDs.isEmpty else { return }
        commit(JXLMakerLogic.nudge(frames, selected: selectedIDs, step: step), selected: selectedIDs)
    }

    public func commitReorderedFrames(_ moved: [JXLMakerFrame], previous: [JXLMakerFrame]) {
        guard moved.map(\.id) != previous.map(\.id) else { return }
        history.append(previous)
        if history.count > 200 { history.removeFirst() }
        future.removeAll()
        frames = moved
        onFramesChanged()
    }

    public func previewReorder(from baseFrames: [JXLMakerFrame], movingSelectedTo slot: Int) {
        frames = JXLMakerLogic.move(baseFrames, selected: selectedIDs, to: slot)
    }

    public func undo() {
        guard let prev = history.popLast() else { return }
        future.append(frames)
        frames = prev
        selectedIDs = selectedIDs.filter { id in frames.contains(where: { $0.id == id }) }
        onFramesChanged()
    }

    public func redo() {
        guard let next = future.popLast() else { return }
        history.append(frames)
        frames = next
        selectedIDs = selectedIDs.filter { id in frames.contains(where: { $0.id == id }) }
        onFramesChanged()
    }

    private func commit(_ nextFrames: [JXLMakerFrame], selected: Set<Int>) {
        history.append(frames)
        if history.count > 200 { history.removeFirst() }
        future.removeAll()
        frames = nextFrames
        selectedIDs = selected.filter { id in nextFrames.contains(where: { $0.id == id }) }
        onFramesChanged()
    }

    private func onFramesChanged() {
        let count = max(1, frames.count)
        if rangeFrom > count { rangeFrom = count }
        if rangeTo < 2 || rangeTo > count { rangeTo = count }
        syncDelayFieldFromSelection()
        rebuildPreviewFrames()
        invalidateMadeIfStale()
    }

    private func syncDelayFieldFromSelection() {
        let chosen = frames.filter { selectedIDs.contains($0.id) }
        if let first = (chosen.isEmpty ? frames : chosen).first {
            delayFieldText = "\(first.durationMs)"
        }
    }

    private func rebuildPreviewFrames() {
        let kept = frames.filter { !$0.skip }
        previewFrames = kept.map { ($0.picture.thumbnail, $0.durationMs) }
    }

    private func invalidateMadeIfStale() {
        guard let result else { return }
        if result.stateKey != currentStateKey {
            Self.removeMakerOutputFileIfTemporary(result.fileURL)
            self.result = nil
            self.savedToPhotos = false
        }
    }

    // MARK: - Media Intake (Photos, Files, Videos, Drop, Paste)

    private func settlePendingClipContinuation() {
        pendingClip = nil
        if let cont = clipContinuation {
            clipContinuation = nil
            cont.resume()
        }
    }

    public func cancelActiveWork() {
        activeTask?.cancel()
        activeTask = nil
        settlePendingClipContinuation()
        isWorking = false
        statusText = "Canceled"
    }

    public func importFileURLs(_ rawURLs: [URL]) {
        importDroppedStagedURLs(rawURLs, cleanupDirectory: nil)
    }

    public func importDroppedStagedURLs(_ rawURLs: [URL], cleanupDirectory: URL?) {
        guard !rawURLs.isEmpty else { return }
        let lease = JXLSecurityScopeGate.acquire(rawURLs)
        activeTask?.cancel()
        settlePendingClipContinuation()
        activeTask = Task {
            defer {
                lease.release()
                if let cleanupDirectory {
                    JXLRootView.removeEphemeralStagingDirectories([cleanupDirectory])
                }
            }
            await ingestURLsSequentially(rawURLs)
        }
    }

    public func importPickedPhotoOrVideoResults(_ results: [PHPickerResult]) {
        guard !results.isEmpty else { return }
        activeTask?.cancel()
        settlePendingClipContinuation()
        activeTask = Task { [weak self] in
            guard let self else { return }
            self.isWorking = true
            self.statusText = "Reading selection"
            self.progressFraction = 0
            let importBGTask = JXLBackgroundTask(operation: "import")
            var importSucceeded = false
            importBGTask.start(
                title: "Importing Media",
                subtitle: "0 / \(results.count)"
            ) { [weak self] in
                self?.activeTask?.cancel()
            }
            defer { importBGTask.finish(success: importSucceeded) }
            let tempDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-maker-pick-\(UUID().uuidString.lowercased())", isDirectory: true)
            try? FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: tempDir) }
            var stagedURLs: [URL] = []
            var hitDiskFull = false
            var firstFailure: Error?
            for (idx, item) in results.enumerated() {
                if Task.isCancelled { break }
                do {
                    let url = try await Self.copyPickerResult(item, index: idx, into: tempDir)
                    stagedURLs.append(url)
                    importBGTask.update(
                        fraction: Double(idx + 1) / Double(results.count),
                        title: "Importing Media",
                        subtitle: "\(idx + 1) / \(results.count)"
                    )
                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                    hitDiskFull = true
                    break
                } catch is CancellationError {
                    break
                } catch {
                    if firstFailure == nil {
                        firstFailure = error
                    }
                    continue
                }
            }
            if hitDiskFull {
                self.isWorking = false
                self.progressFraction = 0
                self.statusText = JXLDiskSpace.outOfSpaceMessage
                self.problemText = JXLDiskSpace.outOfSpaceMessage
                return
            }
            if stagedURLs.isEmpty, let firstFailure, !JXLUserErrorFormatter.isUserCanceled(firstFailure) {
                self.isWorking = false
                self.progressFraction = 0
                let msg = JXLPhotosService.describePhotoLoadError(firstFailure)
                self.statusText = msg
                self.problemText = msg
                return
            }
            importSucceeded = !Task.isCancelled && !stagedURLs.isEmpty
            await self.ingestURLsSequentially(stagedURLs, alreadySorted: true)
        }
    }

    private static func copyPickerResult(_ result: PHPickerResult, index: Int, into dir: URL) async throws -> URL {
        let provider = result.itemProvider
        let chosenType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: true
        )
        let suggested = provider.suggestedName ?? "Item-\(index + 1)"
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { cont in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: chosenType) { tempURL, err in
                    if let err {
                        let ns = err as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: JXLError(code: "JXL_ICLOUD", message: JXLPhotosService.describePhotoLoadError(err)))
                        }
                        return
                    }
                    guard let tempURL else {
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", message: "Selection returned no file."))
                        return
                    }
                    let ext = tempURL.pathExtension.isEmpty
                        ? (UTType(chosenType)?.preferredFilenameExtension ?? "jpg")
                        : tempURL.pathExtension
                    let base = (suggested as NSString).deletingPathExtension
                    let clean = JXLSharedContainer.sanitizeFilename("\(base).\(ext)")
                    let dst = dir.appendingPathComponent("\(String(format: "%04d", index))-\(clean)", isDirectory: false)
                    do {
                        let sourceSize = Int64((try? tempURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                        try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: dir)
                        if FileManager.default.fileExists(atPath: dst.path) {
                            try? FileManager.default.removeItem(at: dst)
                        }
                        try FileManager.default.copyItem(at: tempURL, to: dst)
                        JXLScopedFileAccess.normalizeStagedFile(dst)
                        gate.resume(returning: dst)
                    } catch {
                        try? FileManager.default.removeItem(at: dst)
                        gate.resume(throwing: JXLDiskSpace.normalizeWriteError(error))
                    }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }

    private func ingestURLsSequentially(_ urls: [URL], alreadySorted: Bool = false) async {
        isWorking = true
        defer {
            isWorking = false
            progressFraction = 0
        }

        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-maker-files-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: stagingDir) }

        let expansionOutcome = await Task.detached(priority: .userInitiated) { () -> Result<[URL], Error> in
            var staged: [URL] = []
            for url in urls {
                if Task.isCancelled { break }
                let scopeLease = JXLSecurityScopeGate.acquire([url])
                defer { scopeLease.release() }
                do {
                    try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                        var isDir: ObjCBool = false
                        guard FileManager.default.fileExists(atPath: coordinatedURL.path, isDirectory: &isDir) else { return }
                        if isDir.boolValue {
                            if let children = JXLScopedFileAccess.visibleFiles(in: coordinatedURL, recursive: true) {
                                let sortedChildren = children.sorted {
                                    let lhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($0).logicalURL.lastPathComponent
                                    let rhs = JXLScopedFileAccess.unwrapICloudPlaceholderURL($1).logicalURL.lastPathComponent
                                    return lhs.localizedStandardCompare(rhs) == .orderedAscending
                                }
                                for sortedChild in sortedChildren {
                                    let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(sortedChild).logicalURL.lastPathComponent
                                    let dst = stagingDir.appendingPathComponent("\(staged.count)-\(logicalName)")
                                    do {
                                        try JXLFilesService.coordinateReading(at: sortedChild) { materializedChild in
                                            let childSize = Int64((try? materializedChild.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                                            try JXLDiskSpace.ensureAvailable(requiredBytes: childSize, at: stagingDir)
                                            try FileManager.default.copyItem(at: materializedChild, to: dst)
                                            JXLScopedFileAccess.normalizeStagedFile(dst)
                                        }
                                        staged.append(dst)
                                    } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                                        throw JXLDiskSpace.normalizeWriteError(error)
                                    } catch {
                                        continue
                                    }
                                }
                            }
                        } else {
                            let logicalName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(coordinatedURL).logicalURL.lastPathComponent
                            let dst = stagingDir.appendingPathComponent("\(staged.count)-\(logicalName)")
                            do {
                                let fileSize = Int64((try? coordinatedURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
                                try JXLDiskSpace.ensureAvailable(requiredBytes: fileSize, at: stagingDir)
                                try FileManager.default.copyItem(at: coordinatedURL, to: dst)
                                JXLScopedFileAccess.normalizeStagedFile(dst)
                                staged.append(dst)
                            } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                                throw JXLDiskSpace.normalizeWriteError(error)
                            } catch {
                                staged.append(coordinatedURL)
                            }
                        }
                    }
                } catch where JXLDiskSpace.isOutOfSpaceError(error) {
                    return .failure(JXLDiskSpace.normalizeWriteError(error))
                } catch {
                    continue
                }
            }
            return .success(staged)
        }.value

        let expanded: [URL]
        switch expansionOutcome {
        case .success(let staged):
            expanded = staged
        case .failure:
            statusText = JXLDiskSpace.outOfSpaceMessage
            problemText = JXLDiskSpace.outOfSpaceMessage
            return
        }

        let ordered = alreadySorted ? expanded : JXLMakerLogic.sortURLsNaturally(expanded)
        for fileURL in ordered {
            if Task.isCancelled {
                statusText = "Canceled"
                break
            }
            let displayName = cleanDisplayFilename(fileURL.lastPathComponent)
            let fileSize = (try? fileURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            do {
                if let videoRoute = JXLVideoContainerRouter.classify(fileAt: fileURL) {
                    statusText = "Opening \(displayName)"
                    let candidate = try await JXLMakerMediaReader.inspectVideoCandidate(
                        at: fileURL,
                        fileSize: fileSize,
                        route: videoRoute,
                        engine: engine
                    )
                    let trimmedCandidate = JXLVideoClipCandidate(
                        url: candidate.url,
                        filename: displayName,
                        fileSize: candidate.fileSize,
                        naturalWidth: candidate.naturalWidth,
                        naturalHeight: candidate.naturalHeight,
                        durationSeconds: candidate.durationSeconds,
                        hasAudio: candidate.hasAudio,
                        route: candidate.route,
                        posterImage: candidate.posterImage
                    )
                    settlePendingClipContinuation()
                    pendingClip = trimmedCandidate
                    isWorking = false
                    await withTaskCancellationHandler {
                        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                            if Task.isCancelled {
                                pendingClip = nil
                                cont.resume()
                            } else {
                                clipContinuation = cont
                            }
                        }
                    } onCancel: {
                        Task { @MainActor [weak self] in
                            self?.settlePendingClipContinuation()
                        }
                    }
                    isWorking = true
                } else if Self.isUnsupportedVideoExtension(fileURL) {
                    throw JXLError(code: "JXL_INPUT", message: "This video cannot be played.")
                } else {
                    statusText = "Reading \(displayName)"
                    let budgetLeft = max(0, JXLMakerLogic.framePixelsBudget - JXLMakerLogic.heldUniquePixels(in: frames))
                    let imported = try await Task.detached(priority: .userInitiated) {
                        try JXLMakerMediaReader.readImageOrAnimation(at: fileURL, remainingBudget: budgetLeft) { cur, total in
                            Task { @MainActor [weak self] in
                                self?.statusText = "\(displayName) \u{00B7} Frame \(cur) of \(total)"
                                self?.progressFraction = Double(cur) / Double(max(1, total))
                            }
                        }
                    }.value
                    recordSource(name: displayName, size: fileSize, kind: imported.sourceKind, loops: imported.loops)
                    commit(frames + imported.frames, selected: [])
                    statusText = imported.note
                }
            } catch is CancellationError {
                statusText = "Canceled"
            } catch let jxlErr as JXLError {
                statusText = "\(displayName): \(JXLUserErrorFormatter.plainMessage(for: jxlErr))"
            } catch {
                statusText = "\(displayName): \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
    }

    public func prepareVideoTrimSession(for candidate: JXLVideoClipCandidate) async throws -> JXLVideoTrimSession {
        let videoURL: URL? = candidate.route.usesMediabunny ? nil : candidate.url
        let posterData: Data? = candidate.posterImage?.pngData()
        return try await engine.prepareVideoTrimSession(
            videoURL: videoURL,
            mimeType: candidate.route.mimeType,
            posterPNGData: posterData
        )
    }

    public func releaseVideoTrimSession(id: String) async {
        await engine.releaseVideoTrimSession(id: id)
    }

    public func confirmVideoTrim(_ choice: JXLVideoTrimChoice) {
        confirmVideoClip(
            start: choice.start,
            end: choice.end,
            fps: 30,
            longSide: max(choice.width, choice.height),
            targetWidth: choice.width,
            targetHeight: choice.height
        )
    }

    public func confirmVideoClip(
        start: Double,
        end: Double,
        fps: Int = 30,
        longSide: Int = 1920,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil
    ) {
        guard let candidate = pendingClip else { return }
        pendingClip = nil
        let cont = clipContinuation
        clipContinuation = nil

        Task {
            isWorking = true
            statusText = "Reading \(candidate.filename)"
            progressFraction = 0
            let budgetLeft = max(0, JXLMakerLogic.framePixelsBudget - JXLMakerLogic.heldUniquePixels(in: frames))
            do {
                let imported = try await JXLMakerMediaReader.extractVideoFrames(
                    candidate: candidate,
                    startSeconds: start,
                    endSeconds: end,
                    fps: fps,
                    longSide: longSide,
                    targetWidth: targetWidth,
                    targetHeight: targetHeight,
                    remainingBudget: budgetLeft,
                    engine: engine
                ) { [weak self] cur, total in
                    Task { @MainActor [weak self] in
                        self?.statusText = "\(candidate.filename) \u{00B7} Frame \(cur) of \(total)"
                        self?.progressFraction = Double(cur) / Double(max(1, total))
                    }
                }
                recordSource(name: candidate.filename, size: candidate.fileSize, kind: .video, loops: nil)
                commit(frames + imported.frames, selected: [])
                statusText = imported.note
            } catch is CancellationError {
                statusText = "Canceled"
            } catch let jxlErr as JXLError {
                statusText = "\(candidate.filename): \(JXLUserErrorFormatter.plainMessage(for: jxlErr))"
            } catch {
                statusText = "\(candidate.filename): \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
            isWorking = false
            progressFraction = 0
            cont?.resume()
        }
    }

    public func cancelVideoClip() {
        pendingClip = nil
        statusText = ""
        let cont = clipContinuation
        clipContinuation = nil
        cont?.resume()
    }

    public func dismissPendingClipIfUnsettled() {
        guard clipContinuation != nil || pendingClip != nil else { return }
        cancelVideoClip()
    }

    private func recordSource(name: String, size: Int, kind: JXLMakerSourceKind, loops: Int?) {
        sources.append(JXLMakerSourceRecord(name: name, size: size, kind: kind))
        if let loops, sources.count == 1, !loopsChosenByUser {
            loopsFieldText = loops > 0 ? "\(loops)" : ""
        }
        if !qualityChosenByUser {
            let hasVideo = sources.contains { $0.kind == .video }
            qualityChoice = hasVideo ? .high : .lossless
        }
    }

    private func cleanDisplayFilename(_ raw: String) -> String {
        if let dash = raw.firstIndex(of: "-"), raw[..<dash].allSatisfy(\.isNumber) {
            return String(raw[raw.index(after: dash)...])
        }
        return raw
    }

    private static func isUnsupportedVideoExtension(_ url: URL) -> Bool {
        let ext = url.pathExtension.lowercased()
        return ["avi", "flv", "wmv", "asf"].contains(ext)
    }

    // MARK: - Encoding via JXLEngine (`./jpegxl/animation.mjs`)

    public func makeAnimatedJPEGXL() {
        guard !isWorking else { return }
        let canvas = JXLMakerLogic.canvasSize(for: frames, settings: settings)
        let check = JXLMakerLogic.fitsBudget(frames: frames, canvas: canvas)
        guard check.ok else {
            if let msg = check.message {
                statusText = msg
            }
            return
        }

        let snapshotFrames = frames
        let snapshotSettings = settings
        let snapshotQuality = qualityChoice
        let snapshotEffort = min(9, max(1, effort))
        let snapshotLoops = parsedLoops
        let snapshotKey = currentStateKey
        let totalSourceSize = sources.reduce(0) { $0 + $1.size }
        let hasVideo = sources.contains { $0.kind == .video }
        let preferredBase = (sources.first?.name as NSString?)?.deletingPathExtension ?? "Animation"
        let outName = JXLFilesService.outputFilename(for: preferredBase.isEmpty ? "Animation" : preferredBase)

        isWorking = true
        progressFraction = 0
        statusText = "Making the file"

        activeTask = Task {
            defer {
                isWorking = false
                progressFraction = 0
            }
            do {
                let prepared = try await Task.detached(priority: .userInitiated) {
                    try JXLMakerLogic.buildAnimationFrames(frames: snapshotFrames, settings: snapshotSettings)
                }.value
                let count = prepared.encodedFrames.count
                let opts = JXLEncodeOptions(
                    fidelity: snapshotQuality.fidelity,
                    effort: snapshotEffort,
                    preserveMetadata: false
                )
                let progressHandler: @Sendable (Double) -> Void = { [weak self] frac in
                    Task { @MainActor [weak self] in
                        let currentFrame = min(count, max(1, Int(ceil(frac * Double(count)))))
                        self?.statusText = "Making frame \(currentFrame) of \(count)"
                        self?.progressFraction = frac
                    }
                }
                let encoded: JXLAnimationEncodeOutput
                do {
                    encoded = try await engine.encodeAnimation(
                        width: prepared.width,
                        height: prepared.height,
                        loops: snapshotLoops,
                        frames: prepared.encodedFrames,
                        options: opts,
                        onProgress: progressHandler
                    )
                } catch let jxlErr as JXLError where !Task.isCancelled && (
                    jxlErr.code == "JXL_WORKER"
                    || (jxlErr.code == "JXL_BRIDGE" && jxlErr.message.localizedCaseInsensitiveContains("restarted"))
                ) {
                    encoded = try await engine.encodeAnimation(
                        width: prepared.width,
                        height: prepared.height,
                        loops: snapshotLoops,
                        frames: prepared.encodedFrames,
                        options: opts,
                        onProgress: progressHandler
                    )
                }
                let outDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-maker-out", isDirectory: true)
                try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(encoded.bytes.count), at: outDir)
                let outURL = outDir.appendingPathComponent("\(UUID().uuidString.prefix(8))-\(outName)")
                do {
                    try encoded.bytes.write(to: outURL, options: .atomic)
                } catch {
                    try? FileManager.default.removeItem(at: outURL)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }

                let exact = snapshotQuality == .lossless
                    && JXLMakerLogic.isEveryFrameExact(frames: snapshotFrames, settings: snapshotSettings)
                if let previousURL = self.result?.fileURL,
                   previousURL.resolvingSymlinksInPath().standardizedFileURL.path != outURL.resolvingSymlinksInPath().standardizedFileURL.path {
                    Self.removeMakerOutputFileIfTemporary(previousURL)
                }
                self.result = EncodedAnimationResult(
                    jxlBytes: encoded.bytes,
                    fileURL: outURL,
                    outputFilename: outName,
                    sourceBytes: totalSourceSize,
                    hasVideoSource: hasVideo,
                    everyFrameExact: exact,
                    stateKey: snapshotKey
                )
                self.savedToPhotos = false
                self.statusText = ""
            } catch is CancellationError {
                statusText = "Canceled"
            } catch let jxlErr as JXLError {
                if jxlErr.code == "JXL_MEMORY" {
                    statusText = "Out of memory. Try fewer frames or a smaller scale."
                } else {
                    statusText = JXLUserErrorFormatter.plainMessage(for: jxlErr)
                }
            } catch {
                statusText = JXLUserErrorFormatter.plainMessage(for: error)
            }
        }
    }

    public func saveResultToPhotos() async -> Bool {
        guard let result else { return false }
        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: result.fileURL,
                preferredFilename: result.outputFilename
            )
            savedToPhotos = true
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) { return false }
            problemText = "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
            return false
        }
    }

    public func prepareFilesExport() {
        guard let result else { return }
        if FileManager.default.fileExists(atPath: result.fileURL.path) {
            exportDocument = JXLFileDocument(fileURL: result.fileURL)
        } else {
            exportDocument = JXLFileDocument(data: result.jxlBytes)
        }
        isPresentingExporter = true
    }

    public func pasteFromClipboard() {
        guard let images = UIPasteboard.general.images, !images.isEmpty else { return }
        activeTask?.cancel()
        settlePendingClipContinuation()
        activeTask = Task {
            isWorking = true
            statusText = "Reading pasted images"
            let tempDir = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-maker-paste-\(UUID().uuidString.lowercased())", isDirectory: true)
            defer { try? FileManager.default.removeItem(at: tempDir) }
            let stagedOutcome = await Task.detached(priority: .userInitiated) { () -> Result<[URL], Error> in
                do {
                    try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
                    var urls: [URL] = []
                    for (idx, image) in images.enumerated() {
                        try Task.checkCancellation()
                        if let png = PlaceholderConvertViewModel.normalizedPNGData(for: image) {
                            let u = tempDir.appendingPathComponent("Paste-\(idx + 1).png")
                            try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(png.count), at: tempDir)
                            try png.write(to: u, options: .atomic)
                            urls.append(u)
                        }
                    }
                    return .success(urls)
                } catch {
                    return .failure(JXLDiskSpace.normalizeWriteError(error))
                }
            }.value

            switch stagedOutcome {
            case .success(let urls) where !urls.isEmpty:
                await ingestURLsSequentially(urls, alreadySorted: true)
            case .success:
                isWorking = false
                statusText = ""
            case .failure(let error) where error is CancellationError:
                isWorking = false
                statusText = "Canceled"
            case .failure(let error):
                isWorking = false
                let normalized = JXLDiskSpace.normalizeWriteError(error)
                statusText = JXLDiskSpace.isOutOfSpaceError(normalized)
                    ? JXLDiskSpace.outOfSpaceMessage
                    : JXLUserErrorFormatter.plainMessage(for: normalized)
                problemText = statusText
            }
        }
    }

    // MARK: - Debug Sample Loader for Simulator Screenshots

    public func loadDebugSampleIfRequested() {
        #if DEBUG
        guard !didLoadDebugSample else { return }
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-JXLSampleMakerVideo") {
            didLoadDebugSample = true
            effort = 3
            Task {
                let videoURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("SampleClip.mp4", isDirectory: false)
                try? await JXLMakerMediaReader.makeSyntheticMP4Video(at: videoURL, width: 640, height: 480, frameCount: 20, fps: 10)
                importFileURLs([videoURL])
            }
            return
        }
        guard args.contains("-JXLSampleMaker"),
              let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) else {
            return
        }
        didLoadDebugSample = true
        let picks = contents
            .filter { $0.pathExtension.uppercased() == "JPG" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .prefix(3)
        settings.scale = .quarter
        effort = 3
        importFileURLs(Array(picks))
        #endif
    }
}
