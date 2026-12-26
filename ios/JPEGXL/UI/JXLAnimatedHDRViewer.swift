// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import UIKit

public struct JXLPlaybackFrame: Sendable {
    public let image: UIImage
    public let durationMs: Int

    public init(image: UIImage, durationMs: Int) {
        self.image = image
        self.durationMs = max(16, durationMs)
    }
}

public struct JXLViewedMedia: Sendable {
    public let id = UUID()
    public let primaryImage: UIImage
    public let frames: [JXLPlaybackFrame]
    public let loops: Int
    public let isHDR: Bool
    public let pixelWidth: Int
    public let pixelHeight: Int

    public var isAnimated: Bool { frames.count > 1 }
    public var frameCount: Int { max(1, frames.count) }

    public init(
        primaryImage: UIImage,
        frames: [JXLPlaybackFrame] = [],
        loops: Int = 0,
        isHDR: Bool = false,
        pixelWidth: Int? = nil,
        pixelHeight: Int? = nil
    ) {
        self.primaryImage = primaryImage
        self.frames = frames
        self.loops = max(0, loops)
        self.isHDR = isHDR
        self.pixelWidth = pixelWidth ?? Int(primaryImage.size.width * primaryImage.scale)
        self.pixelHeight = pixelHeight ?? Int(primaryImage.size.height * primaryImage.scale)
    }
}

public enum JXLMediaViewerLoader {
    public static func load(atPath path: String, engine: JXLEngineProtocol = JXLEngine.shared) async -> JXLViewedMedia? {
        let url = URL(fileURLWithPath: path)
        if JXLSignature.isValidJPEGXL(at: url),
           let data = Log.io.catching("read viewer file", { try Data(contentsOf: url, options: .mappedIfSafe) }) {
            return await loadJPEGXLData(data, fileURL: url, engine: engine)
        }
        return await loadNonJXLFile(at: url)
    }

    public static func loadJPEGXLData(
        _ data: Data,
        fileURL: URL? = nil,
        engine: JXLEngineProtocol = JXLEngine.shared
    ) async -> JXLViewedMedia? {
        let header = await Log.engine.catchingAsync("inspect viewer jxl", { try await engine.inspect(data) })

        if header?.isAnimated == true,
           let anim = await Log.engine.catchingAsync("decode viewer animation", { try await engine.decodeAnimation(data) }),
           !anim.frames.isEmpty {
            var built: [JXLPlaybackFrame] = []
            built.reserveCapacity(anim.frames.count)
            for idx in anim.frames.indices {
                if let uiImg = anim.makeUIImage(at: idx) {
                    built.append(JXLPlaybackFrame(image: uiImg, durationMs: anim.frames[idx].durationMs))
                }
            }
            if let first = built.first {
                return JXLViewedMedia(
                    primaryImage: first.image,
                    frames: built,
                    loops: anim.loops,
                    isHDR: false,
                    pixelWidth: anim.width,
                    pixelHeight: anim.height
                )
            }
        }

        let hdrW = header?.width ?? 0
        let hdrH = header?.height ?? 0
        let needsSubsampledDisplay = exceedsDirectDisplayLimit(width: hdrW, height: hdrH)
        let nativeImage: UIImage? = await Task.detached(priority: .userInitiated) {
            if needsSubsampledDisplay {
                let src: CGImageSource? = if let fileURL {
                    CGImageSourceCreateWithURL(fileURL as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
                } else {
                    CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
                }
                if let src, let thumb = subsampledDisplayImage(from: src) {
                    return thumb
                }
            }
            let reader = makeHDRImageReader()
            if let fileURL, let img = reader.image(contentsOf: fileURL) {
                return img
            }
            return reader.image(data: data)
        }.value

        if let nativeImage, nativeImage.isHighDynamicRange {
            return JXLViewedMedia(
                primaryImage: nativeImage,
                isHDR: true,
                pixelWidth: header?.width,
                pixelHeight: header?.height
            )
        }

        let hasGainMapBox = containsBox(named: "jhgm", in: data)
        if (header?.bitDepth ?? 8) > 8 || hasGainMapBox {
            if let hdr = await Log.engine.catchingAsync("decode viewer hdr", { try await engine.decodeHDR(data) }),
               hdr.peakLuminanceRatio > 1.02,
               let edrImage = hdr.makeEDRUIImage() {
                return JXLViewedMedia(
                    primaryImage: edrImage,
                    isHDR: true,
                    pixelWidth: header?.width ?? hdr.width,
                    pixelHeight: header?.height ?? hdr.height
                )
            }
        }

        if let nativeImage {
            return JXLViewedMedia(
                primaryImage: nativeImage,
                isHDR: nativeImage.isHighDynamicRange,
                pixelWidth: header?.width,
                pixelHeight: header?.height
            )
        }

        if let decoded = await Log.engine.catchingAsync("decode viewer jxl", { try await engine.decode(data) }),
           let fallback = decoded.makeUIImage() {
            return JXLViewedMedia(
                primaryImage: fallback,
                isHDR: false,
                pixelWidth: decoded.width,
                pixelHeight: decoded.height
            )
        }
        return nil
    }

    private static func loadNonJXLFile(at url: URL) async -> JXLViewedMedia? {
        await Task.detached(priority: .userInitiated) {
            if let src = CGImageSourceCreateWithURL(url as CFURL, nil),
               CGImageSourceGetCount(src) >= 2,
               let seq = Log.engine.catching("read viewer animation frames", { try JXLMakerMediaReader.readImageOrAnimation(at: url, remainingBudget: JXLMakerLogic.framePixelsBudget) }),
               let first = seq.frames.first {
                let playback = seq.frames.map { JXLPlaybackFrame(image: $0.picture.thumbnail, durationMs: $0.durationMs) }
                return JXLViewedMedia(
                    primaryImage: first.picture.thumbnail,
                    frames: playback,
                    loops: seq.loops ?? 0,
                    isHDR: false,
                    pixelWidth: first.picture.width,
                    pixelHeight: first.picture.height
                )
            }
            if let src = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) {
                let idx = CGImageSourceGetPrimaryImageIndex(src)
                let props = (CGImageSourceCopyPropertiesAtIndex(src, idx, nil) as? [CFString: Any]) ?? [:]
                let rawW = (props[kCGImagePropertyPixelWidth] as? Int) ?? 0
                let rawH = (props[kCGImagePropertyPixelHeight] as? Int) ?? 0
                if exceedsDirectDisplayLimit(width: rawW, height: rawH) {
                    let turned = JXLImageAdmission.swapsDimensions(orientation: (props[kCGImagePropertyOrientation] as? UInt32) ?? 1)
                    let (seenW, seenH) = turned ? (rawH, rawW) : (rawW, rawH)
                    var config = makeHDRReaderConfiguration()
                    config.preferredThumbnailSize = CGSize(width: 8192, height: 8192)
                    if let shown = UIImageReader(configuration: config).image(contentsOf: url) ?? subsampledDisplayImage(from: src, index: idx) {
                        return JXLViewedMedia(primaryImage: shown, isHDR: shown.isHighDynamicRange, pixelWidth: seenW, pixelHeight: seenH)
                    }
                }
            }
            let reader = makeHDRImageReader()
            guard let img = reader.image(contentsOf: url) ?? UIImage(contentsOfFile: url.path) else {
                return nil
            }
            return JXLViewedMedia(primaryImage: img, isHDR: img.isHighDynamicRange)
        }.value
    }

    private static func exceedsDirectDisplayLimit(width: Int, height: Int) -> Bool {
        max(width, height) > 16_384 || (width * height) > 48_000_000
    }

    private static func subsampledDisplayImage(
        from source: CGImageSource,
        index: Int? = nil,
        maxPixel: Int = 8192
    ) -> UIImage? {
        let thumbOpts: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: maxPixel,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        let targetIndex = index ?? CGImageSourceGetPrimaryImageIndex(source)
        guard let cg = CGImageSourceCreateThumbnailAtIndex(source, targetIndex, thumbOpts as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: cg)
    }

    private static func makeHDRReaderConfiguration() -> UIImageReader.Configuration {
        var config = UIImageReader.Configuration()
        config.prefersHighDynamicRange = true
        config.preparesImagesForDisplay = true
        return config
    }

    private static func makeHDRImageReader() -> UIImageReader {
        UIImageReader(configuration: makeHDRReaderConfiguration())
    }

    private static func containsBox(named fourCC: String, in data: Data) -> Bool {
        let needle = Array(fourCC.utf8)
        guard needle.count == 4, data.count >= 20, data.starts(with: JXLSignature.containerMagic) else {
            return false
        }
        return data.range(of: Data(needle)) != nil
    }

    public static func makeSyntheticRadianceHDR(width: Int = 96, height: Int = 64) -> Data {
        var out = Data("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y \(height) +X \(width)\n".utf8)
        out.reserveCapacity(out.count + width * height * 4)
        for y in 0..<height {
            for x in 0..<width {
                let dx = Double(x) - Double(width) * 0.5
                let dy = Double(y) - Double(height) * 0.5
                let distSq = (dx * dx + dy * dy) / Double(max(1, width * height / 8))
                let sun = distSq < 0.35 ? 4.5 * exp(-distSq * 3.0) : 0.0
                let r = 0.18 + 0.55 * (Double(x) / Double(max(1, width - 1))) + sun
                let g = 0.22 + 0.45 * (Double(y) / Double(max(1, height - 1))) + sun * 0.92
                let b = 0.35 + sun * 0.75
                let (rb, gb, bb, eb) = floatsToRGBE(r: r, g: g, b: b)
                out.append(contentsOf: [rb, gb, bb, eb])
            }
        }
        return out
    }

    private static func floatsToRGBE(r: Double, g: Double, b: Double) -> (UInt8, UInt8, UInt8, UInt8) {
        let v = max(r, max(g, b))
        if v < 1e-32 {
            return (0, 0, 0, 0)
        }
        var exp: Int32 = 0
        let mant = frexp(v, &exp)
        let scale = mant * 256.0 / v
        let e = UInt8(clamping: Int(exp) + 128)
        return (
            UInt8(clamping: Int(r * scale)),
            UInt8(clamping: Int(g * scale)),
            UInt8(clamping: Int(b * scale)),
            e
        )
    }
}

public enum JXLPlaybackPolicy {
    public static func indexWhenStartingPlayback(currentIndex: Int, frameCount: Int) -> Int {
        guard frameCount > 1 else { return 0 }
        if currentIndex < 0 || currentIndex >= frameCount - 1 {
            return 0
        }
        return currentIndex
    }

    public static func clampedDisplayFrameNumber(frameIndex: Int, frameCount: Int) -> Int {
        max(0, min(frameIndex, max(0, frameCount - 1))) + 1
    }
}

struct JXLMediaDisplaySurface: View {
    let media: JXLViewedMedia?
    let fallbackImage: UIImage
    let fittedFrame: CGRect
    let chromeHidden: Bool
    var activeImageBinding: Binding<UIImage?>? = nil
    var accessibilityVariantValue: String? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var frameIndex = 0
    @State private var isPlaying = true
    @State private var playSession = 0
    @State private var didApplyInitialMotionSetting = false

    private var shownImage: UIImage {
        if let media, media.isAnimated, media.frames.indices.contains(frameIndex) {
            return media.frames[frameIndex].image
        }
        return media?.primaryImage ?? fallbackImage
    }

    var body: some View {
        ZStack {
            Image(uiImage: shownImage)
                .resizable()
                .allowedDynamicRange(.high)
                .frame(width: fittedFrame.width, height: fittedFrame.height)
                .position(x: fittedFrame.midX, y: fittedFrame.midY)
                .accessibilityLabel(media?.isHDR == true
                    ? String(localized: "HDR image")
                    : (media?.isAnimated == true ? String(localized: "Animated JPEG XL image") : String(localized: "Photo")))
                .accessibilityValue(accessibilityVariantValue ?? "")
                .accessibilityIdentifier("jxl-photo-full")

            if !chromeHidden, let media, (media.isAnimated || media.isHDR) {
                VStack {
                    Spacer()
                    GlassEffectContainer(spacing: 10) {
                        HStack(spacing: 10) {
                            if media.isAnimated {
                                Button {
                                    togglePlayback(frameCount: media.frames.count)
                                } label: {
                                    Label(isPlaying ? "Pause" : "Play", systemImage: isPlaying ? "pause.fill" : "play.fill")
                                        .labelStyle(.iconOnly)
                                        .font(.footnote.weight(.bold))
                                        .frame(width: 28, height: 28)
                                }
                                .buttonStyle(.glass)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                                .hoverEffect(.highlight)
                                .accessibilityRepresentation {
                                    Button {
                                        togglePlayback(frameCount: media.frames.count)
                                    } label: {
                                        Rectangle()
                                            .frame(minWidth: 44, minHeight: 44)
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel(isPlaying ? "Pause animation" : "Play animation")
                                    .accessibilityHint(isPlaying ? "Pauses frame playback." : "Starts playing animation frames.")
                                    .accessibilityIdentifier("jxl-viewer-play-toggle")
                                }

                                let displayedFrame = JXLPlaybackPolicy.clampedDisplayFrameNumber(frameIndex: frameIndex, frameCount: media.frameCount)
                                Text("\(displayedFrame) / \(media.frameCount)")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 5)
                                    .glassEffect(.regular, in: .capsule)
                                    .accessibilityLabel("Frame \(displayedFrame) of \(media.frameCount)")
                                    .accessibilityIdentifier("jxl-viewer-frame-counter")
                            }
                            if media.isHDR {
                                Text("HDR")
                                    .font(.caption2.weight(.bold))
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 5)
                                    .glassEffect(.regular, in: .capsule)
                                    .accessibilityLabel("High dynamic range")
                                    .accessibilityIdentifier("jxl-viewer-hdr-badge")
                            }
                        }
                    }
                    .padding(.bottom, 16)
                }
            }
        }
        .onAppear {
            if !didApplyInitialMotionSetting {
                didApplyInitialMotionSetting = true
                if reduceMotion {
                    isPlaying = false
                }
            }
            activeImageBinding?.wrappedValue = shownImage
        }
        .onChange(of: media?.id) { _, _ in
            frameIndex = 0
            if reduceMotion {
                isPlaying = false
            }
            activeImageBinding?.wrappedValue = shownImage
        }
        .onChange(of: frameIndex) { _, _ in
            activeImageBinding?.wrappedValue = shownImage
        }
        .onChange(of: reduceMotion) { _, enabled in
            if enabled {
                isPlaying = false
            }
        }
        .task(id: "\(media?.id.uuidString ?? "none")-\(media?.frameCount ?? 1)-\(isPlaying)-\(playSession)") {
            guard let media, media.isAnimated, isPlaying else { return }
            var completedLoops = 0
            while !Task.isCancelled && isPlaying {
                let idx = frameIndex % media.frames.count
                let waitMs = max(16, media.frames[idx].durationMs)
                try? await Task.sleep(for: .milliseconds(waitMs))
                if Task.isCancelled || !isPlaying { break }
                let next = idx + 1
                if next >= media.frames.count {
                    completedLoops += 1
                    if media.loops > 0 && completedLoops >= media.loops {
                        isPlaying = false
                        break
                    }
                    frameIndex = 0
                } else {
                    frameIndex = next
                }
            }
        }
    }

    private func togglePlayback(frameCount: Int) {
        if isPlaying {
            isPlaying = false
        } else {
            frameIndex = JXLPlaybackPolicy.indexWhenStartingPlayback(currentIndex: frameIndex, frameCount: frameCount)
            isPlaying = true
            playSession += 1
        }
    }
}

struct JXLFilePlaybackView: View {
    let fileURL: URL

    @State private var media: JXLViewedMedia?

    var body: some View {
        GeometryReader { geo in
            ZStack {
                Color.clear
                if let media {
                    let imgSize = media.primaryImage.size
                    let scale = min(
                        geo.size.width / max(1, imgSize.width),
                        geo.size.height / max(1, imgSize.height)
                    )
                    let w = imgSize.width * scale
                    let h = imgSize.height * scale
                    let rect = CGRect(x: (geo.size.width - w) / 2, y: (geo.size.height - h) / 2, width: w, height: h)
                    JXLMediaDisplaySurface(
                        media: media,
                        fallbackImage: media.primaryImage,
                        fittedFrame: rect,
                        chromeHidden: false
                    )
                } else {
                    ProgressView()
                }
            }
        }
        .task(id: fileURL) {
            media = await JXLMediaViewerLoader.load(atPath: fileURL.path)
        }
    }
}
