// SPDX-License-Identifier: MIT
// Animated JPEG XL frame player and Extended Dynamic Range (EDR / HDR) loader & SwiftUI display surface
// used by `JXLPhotoScreen`, `JXLViewerSheet`, and `JXLAnimationMakerScreen`.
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
           let data = try? Data(contentsOf: url, options: .mappedIfSafe) {
            return await loadJPEGXLData(data, fileURL: url, engine: engine)
        }
        return await loadNonJXLFile(at: url)
    }

    public static func loadJPEGXLData(
        _ data: Data,
        fileURL: URL? = nil,
        engine: JXLEngineProtocol = JXLEngine.shared
    ) async -> JXLViewedMedia? {
        let header = try? await engine.inspect(data)

        // 1. Multi-frame animated JPEG XL: decode frames, durations, and loop count via rapier-jxl.
        if header?.isAnimated == true,
           let anim = try? await engine.decodeAnimation(data),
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

        // 2. Native HDR-capable decode with subsampled display bitmap when source exceeds 16,384 px / 48 MP.
        let hdrW = header?.width ?? 0
        let hdrH = header?.height ?? 0
        let needsSubsampledDisplay = max(hdrW, hdrH) > 16_384 || (hdrW * hdrH) > 48_000_000
        let nativeImage: UIImage? = await Task.detached(priority: .userInitiated) {
            if needsSubsampledDisplay {
                let src: CGImageSource? = if let fileURL {
                    CGImageSourceCreateWithURL(fileURL as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary)
                } else {
                    CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary)
                }
                if let src {
                    let thumbOpts: [CFString: Any] = [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 8192,
                        kCGImageSourceShouldCacheImmediately: true,
                    ]
                    if let cg = CGImageSourceCreateThumbnailAtIndex(src, CGImageSourceGetPrimaryImageIndex(src), thumbOpts as CFDictionary) {
                        return UIImage(cgImage: cg)
                    }
                }
            }
            var config = UIImageReader.Configuration()
            config.prefersHighDynamicRange = true
            config.preparesImagesForDisplay = true
            let reader = UIImageReader(configuration: config)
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

        // 3. Linear float / >8-bit HDR fallback via rapier-jxl `decodeHDR` when peak luminance exceeds SDR white.
        let hasGainMapBox = containsBox(named: "jhgm", in: data)
        if (header?.bitDepth ?? 8) > 8 || hasGainMapBox {
            if let hdr = try? await engine.decodeHDR(data),
               hdr.peakLuminanceRatio > 1.02,
               let edrImage = hdr.makeEDRUIImage() {
                return JXLViewedMedia(
                    primaryImage: edrImage,
                    isHDR: true,
                    pixelWidth: hdr.width,
                    pixelHeight: hdr.height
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

        // 4. Engine uint8/uint16 fallback if host ImageIO could not open the file.
        if let decoded = try? await engine.decode(data),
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
               let seq = try? JXLMakerMediaReader.readImageOrAnimation(at: url, remainingBudget: JXLMakerLogic.framePixelsBudget),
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
                if max(rawW, rawH) > 16_384 || (rawW * rawH) > 48_000_000 {
                    let thumbOpts: [CFString: Any] = [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: 8192,
                        kCGImageSourceShouldCacheImmediately: true,
                    ]
                    if let cg = CGImageSourceCreateThumbnailAtIndex(src, idx, thumbOpts as CFDictionary) {
                        return JXLViewedMedia(primaryImage: UIImage(cgImage: cg), isHDR: false, pixelWidth: rawW, pixelHeight: rawH)
                    }
                }
            }
            var config = UIImageReader.Configuration()
            config.prefersHighDynamicRange = true
            config.preparesImagesForDisplay = true
            let reader = UIImageReader(configuration: config)
            guard let img = reader.image(contentsOf: url) ?? UIImage(contentsOfFile: url.path) else {
                return nil
            }
            return JXLViewedMedia(primaryImage: img, isHDR: img.isHighDynamicRange)
        }.value
    }

    private static func containsBox(named fourCC: String, in data: Data) -> Bool {
        let needle = Array(fourCC.utf8)
        guard needle.count == 4, data.count >= 20, data.starts(with: JXLSignature.containerMagic) else {
            return false
        }
        return data.range(of: Data(needle)) != nil
    }

    /// Synthesizes a Radiance RGBE (`.hdr`) image with specular highlights > 1.0 (`4.0x` SDR white) for HDR tests.
    public static func makeSyntheticRadianceHDR(width: Int = 96, height: Int = 64) -> Data {
        var out = Data("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y \(height) +X \(width)\n".utf8)
        out.reserveCapacity(out.count + width * height * 4)
        for y in 0..<height {
            for x in 0..<width {
                let dx = Double(x) - Double(width) * 0.5
                let dy = Double(y) - Double(height) * 0.5
                let distSq = (dx * dx + dy * dy) / Double(max(1, width * height / 8))
                // Bright sun highlight reaches 4.5 in linear scene light (> 1.0 EDR headroom).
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

/// Renders still, animated, or HDR `JXLViewedMedia` with EDR headroom (`.allowedDynamicRange(.high)`)
/// and a minimal Liquid Glass Play/Pause + HDR indicator.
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
                    ? "HDR image"
                    : (media?.isAnimated == true ? "Animated JPEG XL image" : "Photo"))
                .accessibilityValue(accessibilityVariantValue ?? "")
                .accessibilityIdentifier("jxl-photo-full")

            if !chromeHidden, let media, (media.isAnimated || media.isHDR) {
                VStack {
                    Spacer()
                    HStack(spacing: 10) {
                        if media.isAnimated {
                            Button {
                                isPlaying.toggle()
                                if isPlaying { playSession += 1 }
                            } label: {
                                Label(isPlaying ? "Pause" : "Play", systemImage: isPlaying ? "pause.fill" : "play.fill")
                                    .labelStyle(.iconOnly)
                                    .font(.footnote.weight(.bold))
                                    .frame(width: 28, height: 28)
                            }
                            .buttonStyle(.glass)
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                            .onTapGesture {
                                isPlaying.toggle()
                                if isPlaying { playSession += 1 }
                            }
                            .hoverEffect(.highlight)
                            .accessibilityRepresentation {
                                Button {
                                    isPlaying.toggle()
                                    if isPlaying { playSession += 1 }
                                } label: {
                                    Rectangle()
                                        .frame(minWidth: 44, minHeight: 44)
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel(isPlaying ? "Pause animation" : "Play animation")
                                .accessibilityHint(isPlaying ? "Pauses frame playback." : "Starts playing animation frames.")
                                .accessibilityIdentifier("jxl-viewer-play-toggle")
                            }

                            Text("\(frameIndex + 1) / \(media.frameCount)")
                                .font(.caption2.weight(.semibold).monospacedDigit())
                                .padding(.horizontal, 8)
                                .padding(.vertical, 5)
                                .glassEffect(.regular, in: .capsule)
                                .accessibilityLabel("Frame \(frameIndex + 1) of \(media.frameCount)")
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
        .onChange(of: frameIndex) { _, _ in
            activeImageBinding?.wrappedValue = shownImage
        }
        .onChange(of: reduceMotion) { _, enabled in
            if enabled {
                isPlaying = false
            }
        }
        .task(id: "\(media?.frameCount ?? 1)-\(isPlaying)-\(playSession)") {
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
}

/// Self-contained `.jxl` file player used in `JXLAnimationMakerScreen` (`After` preview) and standalone sheets.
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
                        chromeHidden: true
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

#if DEBUG
enum JXLViewerSampleSeeder {
    private static var didSeed = false

    @MainActor
    static func seedIfRequested(into convertVM: PlaceholderConvertViewModel) {
        guard !didSeed else { return }
        didSeed = true
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-JXLSampleViewerHDR") {
            Task {
                let hdrData = JXLMediaViewerLoader.makeSyntheticRadianceHDR(width: 160, height: 120)
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-hdr-seed-\(UUID().uuidString.lowercased())", isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let srcURL = dir.appendingPathComponent("SunHighlight.hdr")
                try? hdrData.write(to: srcURL)
                if let imported = try? JXLFilesService.importSecurityScopedURLs([srcURL]) {
                    convertVM.apply(.exact)
                    _ = convertVM.queue.enqueueFiles(
                        imported,
                        options: JXLEncodeOptions(fidelity: .lossy(quality: 95), effort: 3, preserveMetadata: false),
                        autoStart: true
                    )
                }
            }
        } else if args.contains("-JXLSampleViewerAnimated") {
            Task {
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-anim-seed-\(UUID().uuidString.lowercased())", isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let w = 160
                let h = 120
                var frames: [JXLAnimationFrameInput] = []
                let palette: [(UInt8, UInt8, UInt8)] = [(235, 75, 60), (65, 185, 110), (60, 130, 235), (240, 180, 50)]
                for (k, c) in palette.enumerated() {
                    var px = [UInt8](repeating: 255, count: w * h * 4)
                    for y in 0..<h {
                        for x in 0..<w {
                            let off = (y * w + x) * 4
                            let band = abs(x - ((k * 40 + 20) % w)) < 24
                            px[off] = band ? 255 : c.0
                            px[off + 1] = band ? 255 : c.1
                            px[off + 2] = band ? 255 : c.2
                        }
                    }
                    frames.append(JXLAnimationFrameInput(rgbaBytes: Data(px), durationMs: 140))
                }
                let jxlURL = dir.appendingPathComponent("AnimatedLoop.jxl")
                let item: JXLQueueItem
                do {
                    let encoded = try await JXLEngine.shared.encodeAnimation(
                        width: w,
                        height: h,
                        loops: 0,
                        frames: frames,
                        options: JXLEncodeOptions(fidelity: .exact, effort: 3, preserveMetadata: false)
                    )
                    try encoded.bytes.write(to: jxlURL)
                    item = JXLQueueItem(
                        filename: "AnimatedLoop.gif",
                        sourceFilePath: jxlURL.path,
                        sourceBytes: frames.count * w * h,
                        options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                        state: .completed,
                        progress: 1.0,
                        outputFilePath: jxlURL.path,
                        outputBytes: encoded.bytes.count,
                        outputSha256: encoded.sha256
                    )
                } catch {
                    // A failed sample shows as a failed photo carrying the engine's reason, so a run says why.
                    let reason = (error as? JXLError).map { "\($0.code): \($0.message)" } ?? String(describing: error)
                    item = JXLQueueItem(
                        filename: "AnimatedLoop.gif",
                        sourceFilePath: jxlURL.path,
                        sourceBytes: frames.count * w * h,
                        options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                        state: .failed,
                        errorCode: (error as? JXLError)?.code ?? "JXL_SAMPLE",
                        errorMessage: "Animated sample failed: \(reason)"
                    )
                }
                convertVM.queue.insertCompletedSample(item)
            }
        }
    }
}
#endif
