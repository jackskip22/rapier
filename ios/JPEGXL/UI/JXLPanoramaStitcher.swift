// SPDX-License-Identifier: MIT
// Native Apple-framework panorama stitcher (Vision registration, Accelerate correlation & multi-band
// Laplacian seam blending, ImageIO EXIF/GPano metadata, cylindrical & 360° equirectangular projection).
import Accelerate
import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import simd
import UIKit
import Vision

public enum JXLPanoramaLayoutChoice: String, CaseIterable, Identifiable, Sendable {
    case auto = "auto"
    case wide = "wide"
    case sphere360 = "360"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .auto: return "Auto"
        case .wide: return "Wide"
        case .sphere360: return "360\u{00B0}"
        }
    }
}

public enum JXLPanoramaQualityChoice: String, CaseIterable, Identifiable, Sendable {
    case high = "high"
    case veryHigh = "veryHigh"
    case lossless = "lossless"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .high: return "High"
        case .veryHigh: return "Very high"
        case .lossless: return "Lossless"
        }
    }

    public func encodeOptions(progressive: Bool) -> JXLEncodeOptions {
        switch self {
        case .high:
            return JXLEncodeOptions(
                fidelity: .lossy(quality: 90),
                effort: 7,
                progressive: progressive,
                jpegMode: .reencodePixels,
                gainMapInContainer: false,
                preserveMetadata: false
            )
        case .veryHigh:
            return JXLEncodeOptions(
                fidelity: .lossy(quality: 95),
                effort: 7,
                progressive: progressive,
                jpegMode: .reencodePixels,
                gainMapInContainer: false,
                preserveMetadata: false
            )
        case .lossless:
            return JXLEncodeOptions(
                fidelity: .exact,
                effort: 5,
                progressive: progressive,
                jpegMode: .reencodePixels,
                gainMapInContainer: false,
                preserveMetadata: false
            )
        }
    }
}

public enum JXLPanoramaSizeChoice: String, CaseIterable, Identifiable, Sendable {
    case full = "full"
    case w4096 = "4096"
    case w2048 = "2048"

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .full: return "Full"
        case .w4096: return "4K"
        case .w2048: return "2K"
        }
    }

    public var maxOutputWidth: Int {
        switch self {
        case .full: return 8192
        case .w4096: return 4096
        case .w2048: return 2048
        }
    }

    public var workingFrameHeight: Int {
        switch self {
        case .full: return 1440
        case .w4096: return 960
        case .w2048: return 640
        }
    }
}

public struct JXLPanoramaStitchOptions: Equatable, Sendable {
    public var layout: JXLPanoramaLayoutChoice = .auto
    public var size: JXLPanoramaSizeChoice = .full
    public var straightenHorizon: Bool = true
    public var matchExposure: Bool = true
    public var cropEdges: Bool = true

    public init(
        layout: JXLPanoramaLayoutChoice = .auto,
        size: JXLPanoramaSizeChoice = .full,
        straightenHorizon: Bool = true,
        matchExposure: Bool = true,
        cropEdges: Bool = true
    ) {
        self.layout = layout
        self.size = size
        self.straightenHorizon = straightenHorizon
        self.matchExposure = matchExposure
        self.cropEdges = cropEdges
    }
}

public struct JXLPanoramaProjection: Equatable, Sendable {
    public let width: Int
    public let height: Int
    public let horizontalSpanRadians: Float
    public let verticalSpanRadians: Float
    public let wrapsHorizontally: Bool
    public let isFull360: Bool
    public let zenithColor: SIMD3<Float>
    public let nadirColor: SIMD3<Float>

    public init(
        width: Int,
        height: Int,
        horizontalSpanRadians: Float,
        verticalSpanRadians: Float,
        wrapsHorizontally: Bool,
        isFull360: Bool,
        zenithColor: SIMD3<Float>,
        nadirColor: SIMD3<Float>
    ) {
        self.width = width
        self.height = height
        self.horizontalSpanRadians = horizontalSpanRadians
        self.verticalSpanRadians = verticalSpanRadians
        self.wrapsHorizontally = wrapsHorizontally
        self.isFull360 = isFull360
        self.zenithColor = zenithColor
        self.nadirColor = nadirColor
    }

    public var horizontalSpanDegrees: Int {
        Int((horizontalSpanRadians * 180.0 / .pi).rounded())
    }

    /// Clamps Look Around `(yaw, pitch)` to valid coverage for wide panoramas while leaving 360° spheres free to spin.
    public func clampedLookAngles(
        yaw: Float,
        pitch: Float,
        fovDegrees: Float,
        aspect: Float
    ) -> (yaw: Float, pitch: Float) {
        let halfVFov = max(0.15, min(1.0, fovDegrees * (.pi / 360.0)))
        let halfHFov = atan(tan(halfVFov) * max(0.4, aspect))

        let clampedYaw: Float
        if wrapsHorizontally {
            clampedYaw = yaw
        } else {
            let maxYaw = max(0.0, horizontalSpanRadians * 0.5 - halfHFov * 0.92)
            clampedYaw = min(maxYaw, max(-maxYaw, yaw))
        }

        let maxPitch: Float
        if isFull360 {
            maxPitch = 1.48
        } else {
            maxPitch = max(0.04, min(1.35, verticalSpanRadians * 0.5 - halfVFov * 0.85))
        }
        let clampedPitch = min(maxPitch, max(-maxPitch, pitch))
        return (clampedYaw, clampedPitch)
    }

    public static func detect(
        width: Int,
        height: Int,
        isEquirectangularHint: Bool,
        estimatedHorizontalRadians: Float? = nil,
        forceWrapsHorizontally: Bool? = nil,
        rgbaBytes: Data
    ) -> JXLPanoramaProjection {
        let w = max(1, width)
        let h = max(1, height)
        let aspect = Float(w) / Float(h)
        let (zenith, nadir) = samplePolarColors(rgbaBytes: rgbaBytes, width: w, height: h)

        let isSphere = isEquirectangularHint || (aspect >= 1.94 && aspect <= 2.06 && estimatedHorizontalRadians == nil)
        if isSphere {
            return JXLPanoramaProjection(
                width: w,
                height: h,
                horizontalSpanRadians: .pi * 2.0,
                verticalSpanRadians: .pi,
                wrapsHorizontally: true,
                isFull360: true,
                zenithColor: zenith,
                nadirColor: nadir
            )
        }

        let hSpan: Float
        if let est = estimatedHorizontalRadians {
            hSpan = min(.pi * 2.0, max(.pi * 0.45, est))
        } else {
            // Typical vertical FOV for iPhone Camera Pano or wide panorama is ~52°–62° (~0.95 rad).
            let assumedVFov: Float = aspect >= 2.2 ? 0.96 : 1.05
            hSpan = min(.pi * 2.0, max(.pi * 0.5, aspect * assumedVFov))
        }
        let vSpan = min(.pi, max(0.55, hSpan / max(1.0, aspect)))
        let wraps = forceWrapsHorizontally ?? (hSpan >= (.pi * 1.94))
        return JXLPanoramaProjection(
            width: w,
            height: h,
            horizontalSpanRadians: hSpan,
            verticalSpanRadians: vSpan,
            wrapsHorizontally: wraps,
            isFull360: wraps && vSpan >= (.pi * 0.92),
            zenithColor: zenith,
            nadirColor: nadir
        )
    }

    public static func samplePolarColors(
        rgbaBytes: Data,
        width: Int,
        height: Int
    ) -> (zenith: SIMD3<Float>, nadir: SIMD3<Float>) {
        guard width > 0, height > 0, rgbaBytes.count >= width * height * 4 else {
            return (SIMD3<Float>(0.42, 0.62, 0.88), SIMD3<Float>(0.36, 0.34, 0.30))
        }
        let bandRows = max(1, min(16, height / 24))
        let colStep = max(1, width / 96)
        return rgbaBytes.withUnsafeBytes { raw in
            guard let ptr = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else {
                return (SIMD3<Float>(0.42, 0.62, 0.88), SIMD3<Float>(0.36, 0.34, 0.30))
            }
            var topSum = SIMD3<Double>(repeating: 0)
            var topCount = 0.0
            for y in 0..<bandRows {
                let rowOff = y * width * 4
                var x = 0
                while x < width {
                    let off = rowOff + x * 4
                    if ptr[off + 3] > 128 {
                        topSum += SIMD3<Double>(Double(ptr[off]), Double(ptr[off + 1]), Double(ptr[off + 2]))
                        topCount += 1.0
                    }
                    x += colStep
                }
            }
            var botSum = SIMD3<Double>(repeating: 0)
            var botCount = 0.0
            for y in max(0, height - bandRows)..<height {
                let rowOff = y * width * 4
                var x = 0
                while x < width {
                    let off = rowOff + x * 4
                    if ptr[off + 3] > 128 {
                        botSum += SIMD3<Double>(Double(ptr[off]), Double(ptr[off + 1]), Double(ptr[off + 2]))
                        botCount += 1.0
                    }
                    x += colStep
                }
            }
            let z = topCount > 0
                ? SIMD3<Float>(Float(topSum.x / (topCount * 255.0)), Float(topSum.y / (topCount * 255.0)), Float(topSum.z / (topCount * 255.0)))
                : SIMD3<Float>(0.42, 0.62, 0.88)
            let n = botCount > 0
                ? SIMD3<Float>(Float(botSum.x / (botCount * 255.0)), Float(botSum.y / (botCount * 255.0)), Float(botSum.z / (botCount * 255.0)))
                : SIMD3<Float>(0.36, 0.34, 0.30)
            return (z, n)
        }
    }
}

public struct JXLPanoramaSourceFrame: Identifiable, @unchecked Sendable {
    public let id: UUID
    public let filename: String
    public let fileURL: URL
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let focalLength35mm: Double?
    public let isEquirectangularHint: Bool
    public let thumbnail: UIImage
    public let assetLocalIdentifier: String?

    public init(
        id: UUID = UUID(),
        filename: String,
        fileURL: URL,
        pixelWidth: Int,
        pixelHeight: Int,
        focalLength35mm: Double?,
        isEquirectangularHint: Bool,
        thumbnail: UIImage,
        assetLocalIdentifier: String? = nil
    ) {
        self.id = id
        self.filename = filename
        self.fileURL = fileURL
        self.pixelWidth = pixelWidth
        self.pixelHeight = pixelHeight
        self.focalLength35mm = focalLength35mm
        self.isEquirectangularHint = isEquirectangularHint
        self.thumbnail = thumbnail
        self.assetLocalIdentifier = assetLocalIdentifier
    }
}

public struct JXLStitchedPanorama: Identifiable, @unchecked Sendable {
    public let id: UUID
    public let rgbaBytes: Data
    public let width: Int
    public let height: Int
    public let previewImage: UIImage
    public let projection: JXLPanoramaProjection
    public let frameCount: Int
    public let orderedFrameIDs: [UUID]
    public let usedVisionRegistration: Bool
    public let isLoopClosed: Bool
    public let titleStem: String

    public init(
        id: UUID = UUID(),
        rgbaBytes: Data,
        width: Int,
        height: Int,
        previewImage: UIImage,
        projection: JXLPanoramaProjection,
        frameCount: Int,
        orderedFrameIDs: [UUID],
        usedVisionRegistration: Bool,
        isLoopClosed: Bool,
        titleStem: String
    ) {
        self.id = id
        self.rgbaBytes = rgbaBytes
        self.width = width
        self.height = height
        self.previewImage = previewImage
        self.projection = projection
        self.frameCount = frameCount
        self.orderedFrameIDs = orderedFrameIDs
        self.usedVisionRegistration = usedVisionRegistration
        self.isLoopClosed = isLoopClosed
        self.titleStem = titleStem
    }

    public var dimensionsText: String {
        "\(width.formatted()) \u{00D7} \(height.formatted())"
    }

    public var kindLabel: String {
        if projection.isFull360 {
            return "360\u{00B0} sphere"
        }
        return "\(projection.horizontalSpanDegrees)\u{00B0} panorama"
    }
}

// MARK: - Panorama Stitcher

public enum JXLPanoramaStitcher {
    private struct DecodedBuffer {
        let id: UUID
        let rgba: [UInt8]
        let mask: [UInt8]
        let width: Int
        let height: Int
        let focalPixels: Double
    }

    private struct PairMatch {
        let fromIndex: Int
        let toIndex: Int
        let dx: Double
        let dy: Double
        let score: Double
        let usedVision: Bool
    }

    /// Reads image metadata, EXIF 35mm focal length, GPano equirectangular hints, and a crisp thumbnail.
    public static func loadSourceFrame(
        from url: URL,
        preferredFilename: String? = nil,
        engine: JXLEngineProtocol = JXLEngine.shared,
        assetLocalIdentifier: String? = nil
    ) async throws -> JXLPanoramaSourceFrame {
        let filename = preferredFilename ?? url.lastPathComponent
        let isJXL = JXLSignature.isValidJPEGXL(at: url) || url.pathExtension.lowercased() == "jxl"
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]

        if let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary),
           let props = CGImageSourceCopyPropertiesAtIndex(src, CGImageSourceGetPrimaryImageIndex(src), nil) as? [CFString: Any] {
            let primaryIndex = CGImageSourceGetPrimaryImageIndex(src)
            let rawW = (props[kCGImagePropertyPixelWidth] as? Int) ?? 0
            let rawH = (props[kCGImagePropertyPixelHeight] as? Int) ?? 0
            let orient = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
            let swaps = orient >= 5 && orient <= 8
            let w = swaps ? rawH : rawW
            let h = swaps ? rawW : rawH
            if w > 0 && h > 0 {
                let focal35 = extractFocalLength35mm(from: props)
                let equirectHint = detectGPanoEquirectangular(at: url, source: src, width: w, height: h)
                let thumbOpts: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: 320,
                    kCGImageSourceShouldCacheImmediately: true,
                ]
                let thumbCG = CGImageSourceCreateThumbnailAtIndex(src, primaryIndex, thumbOpts as CFDictionary)
                    ?? CGImageSourceCreateImageAtIndex(src, primaryIndex, opts as CFDictionary)
                if let thumbCG {
                    return JXLPanoramaSourceFrame(
                        filename: filename,
                        fileURL: url,
                        pixelWidth: w,
                        pixelHeight: h,
                        focalLength35mm: focal35,
                        isEquirectangularHint: equirectHint,
                        thumbnail: UIImage(cgImage: thumbCG),
                        assetLocalIdentifier: assetLocalIdentifier
                    )
                }
            }
        }

        if isJXL {
            let data = try Data(contentsOf: url)
            let decoded = try await engine.decode(data)
            guard let img = decoded.makeUIImage() else {
                throw JXLError(code: "JXL_PANO_INPUT", message: "Could not read \(filename).")
            }
            let aspect = Double(decoded.width) / Double(max(1, decoded.height))
            return JXLPanoramaSourceFrame(
                filename: filename,
                fileURL: url,
                pixelWidth: decoded.width,
                pixelHeight: decoded.height,
                focalLength35mm: nil,
                isEquirectangularHint: aspect >= 1.94 && aspect <= 2.06,
                thumbnail: downsampleUIImage(img, maxSide: 320),
                assetLocalIdentifier: assetLocalIdentifier
            )
        }

        throw JXLError(code: "JXL_PANO_INPUT", message: "Could not read \(filename).")
    }

    /// Stitches 2+ overlapping photos into a seamless panorama, or opens a single existing panorama cleanly.
    public static func stitch(
        frames: [JXLPanoramaSourceFrame],
        options: JXLPanoramaStitchOptions = JXLPanoramaStitchOptions(),
        engine: JXLEngineProtocol = JXLEngine.shared,
        onProgress: (@Sendable (String) -> Void)? = nil
    ) async throws -> JXLStitchedPanorama {
        guard !frames.isEmpty else {
            throw JXLError(code: "JXL_PANO_EMPTY", message: "Choose at least one photo.")
        }

        if frames.count == 1 {
            return try await openSinglePanorama(frame: frames[0], options: options, engine: engine, onProgress: onProgress)
        }

        onProgress?("Preparing \(frames.count) photos")
        let targetFrameHeight = chooseWorkingHeight(for: frames, sizeChoice: options.size)

        var cylindrical: [DecodedBuffer] = []
        cylindrical.reserveCapacity(frames.count)

        for (idx, frame) in frames.enumerated() {
            try Task.checkCancellation()
            onProgress?("Projecting photo \(idx + 1) of \(frames.count)")
            let raw = try await decodeRGBA8(from: frame.fileURL, maxHeight: targetFrameHeight, engine: engine)
            let hfov = estimatedHorizontalFOVRadians(focalLength35mm: frame.focalLength35mm, width: raw.width, height: raw.height)
            let focalPx = Double(raw.width) / (2.0 * tan(hfov * 0.5))
            let warped = cylindricalWarp(
                rgba: raw.rgba,
                width: raw.width,
                height: raw.height,
                focalPixels: focalPx,
                id: frame.id
            )
            cylindrical.append(warped)
        }

        try Task.checkCancellation()
        onProgress?("Aligning overlapping photos")

        // Build downsampled luma maps for fast coarse registration & auto-ordering.
        let lumaMaps = cylindrical.map { makeThumbLuma(from: $0, maxWidth: 96) }

        let orderedIndices = determineBestOrder(lumaMaps: lumaMaps)
        let orderedFrames = orderedIndices.map { cylindrical[$0] }
        let orderedLumas = orderedIndices.map { lumaMaps[$0] }
        let orderedIDs = orderedIndices.map { frames[$0].id }

        // Register each adjacent pair using coarse Accelerate correlation + Apple Vision sub-pixel refinement.
        var pairMatches: [PairMatch] = []
        pairMatches.reserveCapacity(max(0, orderedFrames.count - 1))
        var anyVisionUsed = false

        for i in 0..<(orderedFrames.count - 1) {
            try Task.checkCancellation()
            onProgress?("Matching seam \(i + 1) of \(orderedFrames.count - 1)")
            let match = registerAdjacentPair(
                indexA: i,
                indexB: i + 1,
                bufA: orderedFrames[i],
                bufB: orderedFrames[i + 1],
                lumaA: orderedLumas[i],
                lumaB: orderedLumas[i + 1]
            )
            if match.usedVision { anyVisionUsed = true }
            pairMatches.append(match)
        }

        // Accumulate global positions of every frame relative to frame 0.
        var posX = [Double](repeating: 0, count: orderedFrames.count)
        var posY = [Double](repeating: 0, count: orderedFrames.count)
        for (idx, m) in pairMatches.enumerated() {
            posX[idx + 1] = posX[idx] + m.dx
            posY[idx + 1] = posY[idx] + m.dy
        }

        // Check if the chain runs right-to-left overall; flip sign order so panoramas always sweep left-to-right.
        let finalFrames: [DecodedBuffer]
        let finalIDs: [UUID]
        let finalPosX: [Double]
        let finalPosY: [Double]
        if let lastX = posX.last, lastX < 0 {
            finalFrames = Array(orderedFrames.reversed())
            finalIDs = Array(orderedIDs.reversed())
            let revX = Array(posX.reversed())
            let revY = Array(posY.reversed())
            let ox = revX[0]
            let oy = revY[0]
            finalPosX = revX.map { $0 - ox }
            finalPosY = revY.map { $0 - oy }
        } else {
            finalFrames = orderedFrames
            finalIDs = orderedIDs
            finalPosX = posX
            finalPosY = posY
        }

        // Check for 360° loop closure if we have enough frames spanning >= ~280°.
        let meanFocal = finalFrames.map(\.focalPixels).reduce(0, +) / Double(max(1, finalFrames.count))
        let rawSpanWidth = (finalPosX.last ?? 0) + Double(finalFrames.last?.width ?? 0) - (finalPosX.first ?? 0)
        let estSpanRad = rawSpanWidth / max(1.0, meanFocal)

        var loopClosed = false
        var loopCircumference: Double = 0
        var adjustedPosY = finalPosY
        if finalFrames.count >= 4, estSpanRad >= 4.7 {
            let firstLuma = makeThumbLuma(from: finalFrames[0], maxWidth: 96)
            let lastLuma = makeThumbLuma(from: finalFrames[finalFrames.count - 1], maxWidth: 96)
            let wrapMatch = registerAdjacentPair(
                indexA: finalFrames.count - 1,
                indexB: 0,
                bufA: finalFrames[finalFrames.count - 1],
                bufB: finalFrames[0],
                lumaA: lastLuma,
                lumaB: firstLuma
            )
            if wrapMatch.score >= 0.48 && wrapMatch.dx > 0 {
                loopClosed = true
                loopCircumference = (finalPosX.last ?? 0) + wrapMatch.dx
                let totalDriftY = (finalPosY.last ?? 0) + wrapMatch.dy
                let denom = max(1.0, loopCircumference)
                for i in 0..<finalFrames.count {
                    adjustedPosY[i] = finalPosY[i] - totalDriftY * (finalPosX[i] / denom)
                }
            }
        }

        try Task.checkCancellation()
        onProgress?("Matching exposure and blending seams")

        // Exposure gain matching across adjacent overlaps.
        let gains: [SIMD3<Float>]
        if options.matchExposure {
            gains = computeExposureGains(frames: finalFrames, posX: finalPosX, posY: adjustedPosY)
        } else {
            gains = Array(repeating: SIMD3<Float>(repeating: 1.0), count: finalFrames.count)
        }

        // Multi-band (2-band Laplacian) seamless blending into the composite canvas.
        var (canvasRGBA, canvasMask, canvasW, canvasH) = blendTwoBand(
            frames: finalFrames,
            posX: finalPosX,
            posY: adjustedPosY,
            gains: gains,
            loopCircumference: loopClosed ? Int(loopCircumference.rounded()) : nil
        )

        // Straighten horizon tilt by rotating the assembled panorama & mask together (preserving every seam).
        if options.straightenHorizon && !loopClosed && finalFrames.count >= 2 {
            let slope = linearSlopeYvsX(xs: finalPosX, ys: adjustedPosY)
            let tiltAngle = atan(slope)
            if abs(tiltAngle) > 0.0035 && abs(tiltAngle) < 0.22 {
                (canvasRGBA, canvasMask, canvasW, canvasH) = rotateCanvas(
                    rgba: canvasRGBA,
                    mask: canvasMask,
                    width: canvasW,
                    height: canvasH,
                    angleRadians: -tiltAngle
                )
            }
        }

        // Clean auto-crop (for Wide mode) or 2:1 equirectangular framing (for 360° Sphere mode).
        let wantsSphere = (options.layout == .sphere360) || (options.layout == .auto && loopClosed)
        let horizontalRadians: Float
        let isFull360: Bool
        let wrapsHorizontally: Bool

        if wantsSphere {
            onProgress?("Projecting 360\u{00B0} sphere")
            let (eqRGBA, eqW, eqH) = embedInEquirectangular(
                rgba: canvasRGBA,
                mask: canvasMask,
                width: canvasW,
                height: canvasH,
                focalPixels: meanFocal,
                maxWidth: options.size.maxOutputWidth
            )
            canvasRGBA = eqRGBA
            canvasW = eqW
            canvasH = eqH
            horizontalRadians = .pi * 2.0
            isFull360 = true
            wrapsHorizontally = true
        } else {
            if options.cropEdges {
                let crop = cleanInscribedRect(mask: canvasMask, width: canvasW, height: canvasH)
                if crop.width >= 64 && crop.height >= 48 {
                    canvasRGBA = cropRGBA(rgba: canvasRGBA, width: canvasW, height: canvasH, rect: crop)
                    canvasW = crop.width
                    canvasH = crop.height
                }
            }
            let preScaleW = canvasW
            if canvasW > options.size.maxOutputWidth {
                let scale = Double(options.size.maxOutputWidth) / Double(canvasW)
                let newW = max(64, Int((Double(canvasW) * scale).rounded()))
                let newH = max(48, Int((Double(canvasH) * scale).rounded()))
                canvasRGBA = resizeRGBA(rgba: canvasRGBA, width: canvasW, height: canvasH, newWidth: newW, newHeight: newH)
                canvasW = newW
                canvasH = newH
            }
            let computedSpan = Float(Double(preScaleW) / max(1.0, meanFocal))
            horizontalRadians = min(.pi * 2.0, max(.pi * 0.45, computedSpan))
            isFull360 = false
            wrapsHorizontally = loopClosed
        }

        let data = Data(canvasRGBA)
        let projection = JXLPanoramaProjection.detect(
            width: canvasW,
            height: canvasH,
            isEquirectangularHint: isFull360,
            estimatedHorizontalRadians: horizontalRadians,
            forceWrapsHorizontally: wrapsHorizontally,
            rgbaBytes: data
        )
        let preview = makePreviewUIImage(rgbaBytes: data, width: canvasW, height: canvasH, maxWidth: 2048)
        let stem = JXLWords.name(frames[0].filename)

        return JXLStitchedPanorama(
            rgbaBytes: data,
            width: canvasW,
            height: canvasH,
            previewImage: preview,
            projection: projection,
            frameCount: frames.count,
            orderedFrameIDs: finalIDs,
            usedVisionRegistration: anyVisionUsed,
            isLoopClosed: loopClosed,
            titleStem: stem.isEmpty ? "panorama" : "\(stem)-panorama"
        )
    }

    // MARK: - Single Existing Panorama Path (iPhone Camera Pano, 360° Sphere, .jxl)

    private static func openSinglePanorama(
        frame: JXLPanoramaSourceFrame,
        options: JXLPanoramaStitchOptions,
        engine: JXLEngineProtocol,
        onProgress: (@Sendable (String) -> Void)?
    ) async throws -> JXLStitchedPanorama {
        onProgress?("Opening panorama")
        let maxLongSide = options.size.maxOutputWidth
        let raw = try await decodeRGBA8(from: frame.fileURL, maxLongSide: maxLongSide, engine: engine)
        var outRGBA = raw.rgba
        var outW = raw.width
        var outH = raw.height
        let isEquirect = frame.isEquirectangularHint || (options.layout == .sphere360)

        if options.layout == .sphere360 && !(Double(outW) / Double(max(1, outH)) >= 1.94 && Double(outW) / Double(max(1, outH)) <= 2.06) {
            let mask = [UInt8](repeating: 255, count: outW * outH)
            let focal = Double(outW) / (.pi * 2.0)
            let (eqRGBA, eqW, eqH) = embedInEquirectangular(
                rgba: outRGBA,
                mask: mask,
                width: outW,
                height: outH,
                focalPixels: focal,
                maxWidth: options.size.maxOutputWidth
            )
            outRGBA = eqRGBA
            outW = eqW
            outH = eqH
        }

        let data = Data(outRGBA)
        let proj = JXLPanoramaProjection.detect(
            width: outW,
            height: outH,
            isEquirectangularHint: isEquirect,
            rgbaBytes: data
        )
        let preview = makePreviewUIImage(rgbaBytes: data, width: outW, height: outH, maxWidth: 2048)
        let stem = JXLWords.name(frame.filename)

        return JXLStitchedPanorama(
            rgbaBytes: data,
            width: outW,
            height: outH,
            previewImage: preview,
            projection: proj,
            frameCount: 1,
            orderedFrameIDs: [frame.id],
            usedVisionRegistration: false,
            isLoopClosed: proj.wrapsHorizontally,
            titleStem: stem.isEmpty ? "panorama" : stem
        )
    }

    // MARK: - Decoding & Metadata Helpers

    public static func chooseWorkingHeight(for frames: [JXLPanoramaSourceFrame], sizeChoice: JXLPanoramaSizeChoice) -> Int {
        let minSourceH = frames.map(\.pixelHeight).min() ?? 720
        let baseH = max(240, min(minSourceH, sizeChoice.workingFrameHeight))
        guard frames.count > 8 else { return baseH }
        // Keep total warped RGBA buffer footprint across large multi-photo batches (e.g. 50-100 shots) within ~64 MP.
        let maxPixelsPerFrame = max(240 * 320, 64_000_000 / frames.count)
        let budgetH = Int(sqrt(Double(maxPixelsPerFrame) * 0.75).rounded(.down))
        return max(240, min(baseH, budgetH))
    }

    private static func extractFocalLength35mm(from props: [CFString: Any]) -> Double? {
        guard let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any] else { return nil }
        if let f35 = exif[kCGImagePropertyExifFocalLenIn35mmFilm] as? Double, f35 >= 10, f35 <= 200 {
            return f35
        }
        if let f35Int = exif[kCGImagePropertyExifFocalLenIn35mmFilm] as? Int, f35Int >= 10, f35Int <= 200 {
            return Double(f35Int)
        }
        return nil
    }

    private static func detectGPanoEquirectangular(at url: URL, source: CGImageSource, width: Int, height: Int) -> Bool {
        if let meta = CGImageSourceCopyMetadataAtIndex(source, 0, nil) {
            if let tags = CGImageMetadataCopyTags(meta) as? [CGImageMetadataTag] {
                for tag in tags {
                    if let name = CGImageMetadataTagCopyName(tag) as String?,
                       name.lowercased().contains("projectiontype"),
                       let val = CGImageMetadataTagCopyValue(tag) as? String,
                       val.lowercased().contains("equirectangular") {
                        return true
                    }
                }
            }
        }
        // Lightweight header scan for XMP GPano string in JPEG/HEIC files
        if let handle = try? FileHandle(forReadingFrom: url) {
            defer { try? handle.close() }
            if let head = try? handle.read(upToCount: 65_536),
               let ascii = String(data: head, encoding: .isoLatin1),
               ascii.contains("GPano:ProjectionType") && ascii.lowercased().contains("equirectangular") {
                return true
            }
        }
        let aspect = Double(width) / Double(max(1, height))
        return aspect >= 1.98 && aspect <= 2.02 && width >= 1024
    }

    private static func estimatedHorizontalFOVRadians(focalLength35mm: Double?, width: Int, height: Int) -> Double {
        let aspect = Double(max(1, width)) / Double(max(1, height))
        let sensorW = aspect >= 1.0 ? 36.0 : 24.0
        let focal = focalLength35mm ?? 26.0
        let raw = 2.0 * atan((sensorW * 0.5) / max(12.0, min(120.0, focal)))
        return min(1.85, max(0.70, raw))
    }

    private static func decodeRGBA8(
        from url: URL,
        maxHeight: Int? = nil,
        maxLongSide: Int? = nil,
        engine: JXLEngineProtocol
    ) async throws -> (rgba: [UInt8], width: Int, height: Int) {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) {
            let primaryIndex = CGImageSourceGetPrimaryImageIndex(src)
            let props = (CGImageSourceCopyPropertiesAtIndex(src, primaryIndex, nil) as? [CFString: Any]) ?? [:]
            let orient = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
            let swaps = orient >= 5 && orient <= 8
            let propW = (props[kCGImagePropertyPixelWidth] as? Int) ?? 0
            let propH = (props[kCGImagePropertyPixelHeight] as? Int) ?? 0
            if propW > 0 && propH > 0 {
                let origW = swaps ? propH : propW
                let origH = swaps ? propW : propH
                var scale = 1.0
                if let maxHeight, origH > maxHeight {
                    scale = min(scale, Double(maxHeight) / Double(origH))
                }
                if let maxLongSide, max(origW, origH) > maxLongSide {
                    scale = min(scale, Double(maxLongSide) / Double(max(origW, origH)))
                }
                let targetW = max(16, Int((Double(origW) * scale).rounded()))
                let targetH = max(16, Int((Double(origH) * scale).rounded()))
                if scale < 0.999 {
                    let maxPixel = max(targetW, targetH)
                    let thumbOpts: [CFString: Any] = [
                        kCGImageSourceCreateThumbnailFromImageAlways: true,
                        kCGImageSourceCreateThumbnailWithTransform: true,
                        kCGImageSourceThumbnailMaxPixelSize: maxPixel,
                        kCGImageSourceShouldCache: false,
                    ]
                    if let subsampled: (Data, Int, Int) = autoreleasepool(invoking: {
                        guard let thumbCG = CGImageSourceCreateThumbnailAtIndex(src, primaryIndex, thumbOpts as CFDictionary) else {
                            return nil
                        }
                        let tw = max(16, thumbCG.width)
                        let th = max(16, thumbCG.height)
                        let rendered = JXLMakerMediaReader.renderCGImageToStraightRGBA8(
                            thumbCG,
                            targetWidth: tw,
                            targetHeight: th,
                            orientation: 1
                        )
                        return (rendered, tw, th)
                    }) {
                        return ([UInt8](subsampled.0), subsampled.1, subsampled.2)
                    }
                }
            }
            if let fullDecoded: (Data, Int, Int) = autoreleasepool(invoking: {
                guard let cg = CGImageSourceCreateImageAtIndex(src, primaryIndex, opts as CFDictionary) else {
                    return nil
                }
                let origW = swaps ? cg.height : cg.width
                let origH = swaps ? cg.width : cg.height
                var scale = 1.0
                if let maxHeight, origH > maxHeight {
                    scale = min(scale, Double(maxHeight) / Double(origH))
                }
                if let maxLongSide, max(origW, origH) > maxLongSide {
                    scale = min(scale, Double(maxLongSide) / Double(max(origW, origH)))
                }
                let targetW = max(16, Int((Double(origW) * scale).rounded()))
                let targetH = max(16, Int((Double(origH) * scale).rounded()))
                let data = JXLMakerMediaReader.renderCGImageToStraightRGBA8(
                    cg,
                    targetWidth: targetW,
                    targetHeight: targetH,
                    orientation: orient
                )
                return (data, targetW, targetH)
            }) {
                return ([UInt8](fullDecoded.0), fullDecoded.1, fullDecoded.2)
            }
        }

        // Fallback via rapier-jxl engine for .jxl files if ImageIO could not decode
        let bytes = try Data(contentsOf: url)
        let decoded = try await engine.decode(bytes)
        var buf = [UInt8](decoded.rgbaBytes)
        var w = decoded.width
        var h = decoded.height
        var scale = 1.0
        if let maxHeight, h > maxHeight {
            scale = min(scale, Double(maxHeight) / Double(h))
        }
        if let maxLongSide, max(w, h) > maxLongSide {
            scale = min(scale, Double(maxLongSide) / Double(max(w, h)))
        }
        if scale < 1.0 {
            let nw = max(16, Int((Double(w) * scale).rounded()))
            let nh = max(16, Int((Double(h) * scale).rounded()))
            buf = resizeRGBA(rgba: buf, width: w, height: h, newWidth: nw, newHeight: nh)
            w = nw
            h = nh
        }
        return (buf, w, h)
    }

    // MARK: - Cylindrical Projection

    private static func cylindricalWarp(
        rgba: [UInt8],
        width: Int,
        height: Int,
        focalPixels: Double,
        id: UUID
    ) -> DecodedBuffer {
        let cx = Double(width) * 0.5
        let cy = Double(height) * 0.5
        let maxTheta = atan(cx / max(1.0, focalPixels))
        let outW = max(16, Int((2.0 * focalPixels * maxTheta).rounded()))
        let outH = height
        let outCx = Double(outW) * 0.5
        let outCy = Double(outH) * 0.5

        var out = [UInt8](repeating: 0, count: outW * outH * 4)
        var mask = [UInt8](repeating: 0, count: outW * outH)

        // Precompute per-column horizontal map (theta, srcX, invCosTheta)
        var srcXs = [Double](repeating: 0, count: outW)
        var invCos = [Double](repeating: 1, count: outW)
        for u in 0..<outW {
            let theta = (Double(u) + 0.5 - outCx) / focalPixels
            srcXs[u] = focalPixels * tan(theta) + cx
            invCos[u] = 1.0 / max(0.05, cos(theta))
        }

        let maxX = Double(width - 1)
        let maxY = Double(height - 1)

        rgba.withUnsafeBufferPointer { srcPtr in
            out.withUnsafeMutableBufferPointer { dstPtr in
                mask.withUnsafeMutableBufferPointer { maskPtr in
                    guard let sBase = srcPtr.baseAddress,
                          let dBase = dstPtr.baseAddress,
                          let mBase = maskPtr.baseAddress else { return }
                    for y in 0..<outH {
                        let dy = Double(y) + 0.5 - outCy
                        let rowOff = y * outW
                        for x in 0..<outW {
                            let sx = srcXs[x]
                            let sy = dy * invCos[x] + cy
                            if sx < 0.0 || sx >= maxX || sy < 0.0 || sy >= maxY {
                                continue
                            }
                            let x0 = Int(sx)
                            let y0 = Int(sy)
                            let fx = sx - Double(x0)
                            let fy = sy - Double(y0)
                            let w00 = (1.0 - fx) * (1.0 - fy)
                            let w10 = fx * (1.0 - fy)
                            let w01 = (1.0 - fx) * fy
                            let w11 = fx * fy

                            let i00 = (y0 * width + x0) * 4
                            let i10 = i00 + 4
                            let i01 = ((y0 + 1) * width + x0) * 4
                            let i11 = i01 + 4

                            let r = Double(sBase[i00]) * w00 + Double(sBase[i10]) * w10 + Double(sBase[i01]) * w01 + Double(sBase[i11]) * w11
                            let g = Double(sBase[i00 + 1]) * w00 + Double(sBase[i10 + 1]) * w10 + Double(sBase[i01 + 1]) * w01 + Double(sBase[i11 + 1]) * w11
                            let b = Double(sBase[i00 + 2]) * w00 + Double(sBase[i10 + 2]) * w10 + Double(sBase[i01 + 2]) * w01 + Double(sBase[i11 + 2]) * w11

                            let oIdx = (rowOff + x) * 4
                            dBase[oIdx] = UInt8(min(255.0, max(0.0, r.rounded())))
                            dBase[oIdx + 1] = UInt8(min(255.0, max(0.0, g.rounded())))
                            dBase[oIdx + 2] = UInt8(min(255.0, max(0.0, b.rounded())))
                            dBase[oIdx + 3] = 255
                            mBase[rowOff + x] = 255
                        }
                    }
                }
            }
        }

        return DecodedBuffer(id: id, rgba: out, mask: mask, width: outW, height: outH, focalPixels: focalPixels)
    }

    // MARK: - Coarse Accelerate ZNCC + Auto Ordering + Apple Vision Refinement

    private struct ThumbLuma {
        let width: Int
        let height: Int
        let scaleFromFull: Double
        let luma: [Float]
        let mask: [UInt8]
    }

    private static func makeThumbLuma(from buf: DecodedBuffer, maxWidth: Int) -> ThumbLuma {
        let scale = min(1.0, Double(maxWidth) / Double(max(1, buf.width)))
        let tw = max(24, Int((Double(buf.width) * scale).rounded()))
        let th = max(18, Int((Double(buf.height) * scale).rounded()))
        var luma = [Float](repeating: 0, count: tw * th)
        var mask = [UInt8](repeating: 0, count: tw * th)
        let sxStep = Double(buf.width) / Double(tw)
        let syStep = Double(buf.height) / Double(th)

        for y in 0..<th {
            let sy = min(buf.height - 1, Int((Double(y) + 0.5) * syStep))
            for x in 0..<tw {
                let sx = min(buf.width - 1, Int((Double(x) + 0.5) * sxStep))
                let m = buf.mask[sy * buf.width + sx]
                mask[y * tw + x] = m
                if m > 128 {
                    let off = (sy * buf.width + sx) * 4
                    let r = Float(buf.rgba[off])
                    let g = Float(buf.rgba[off + 1])
                    let b = Float(buf.rgba[off + 2])
                    luma[y * tw + x] = 0.299 * r + 0.587 * g + 0.114 * b
                }
            }
        }
        return ThumbLuma(width: tw, height: th, scaleFromFull: Double(tw) / Double(max(1, buf.width)), luma: luma, mask: mask)
    }

    /// Evaluates Zero-Mean Normalized Cross-Correlation on overlapping valid pixels for offset `(dx, dy)` where B sits at `(dx, dy)` relative to A.
    private static func znccScore(a: ThumbLuma, b: ThumbLuma, dx: Int, dy: Int) -> Double {
        let x0 = max(0, dx)
        let y0 = max(0, dy)
        let x1 = min(a.width, dx + b.width)
        let y1 = min(a.height, dy + b.height)
        let ow = x1 - x0
        let oh = y1 - y0
        guard ow >= max(10, min(a.width, b.width) / 7), oh >= max(10, min(a.height, b.height) / 2) else {
            return -1.0
        }

        var sumA: Double = 0
        var sumB: Double = 0
        var count = 0
        let yStep = oh > 40 ? 2 : 1
        let xStep = ow > 40 ? 2 : 1

        a.luma.withUnsafeBufferPointer { aLuma in
            b.luma.withUnsafeBufferPointer { bLuma in
                a.mask.withUnsafeBufferPointer { aMask in
                    b.mask.withUnsafeBufferPointer { bMask in
                        var y = y0
                        while y < y1 {
                            let rowA = y * a.width
                            let rowB = (y - dy) * b.width
                            var x = x0
                            while x < x1 {
                                let ia = rowA + x
                                let ib = rowB + (x - dx)
                                if aMask[ia] > 128 && bMask[ib] > 128 {
                                    sumA += Double(aLuma[ia])
                                    sumB += Double(bLuma[ib])
                                    count += 1
                                }
                                x += xStep
                            }
                            y += yStep
                        }
                    }
                }
            }
        }
        guard count >= 48 else { return -1.0 }
        let meanA = sumA / Double(count)
        let meanB = sumB / Double(count)

        var num: Double = 0
        var denA: Double = 0
        var denB: Double = 0
        a.luma.withUnsafeBufferPointer { aLuma in
            b.luma.withUnsafeBufferPointer { bLuma in
                a.mask.withUnsafeBufferPointer { aMask in
                    b.mask.withUnsafeBufferPointer { bMask in
                        var y = y0
                        while y < y1 {
                            let rowA = y * a.width
                            let rowB = (y - dy) * b.width
                            var x = x0
                            while x < x1 {
                                let ia = rowA + x
                                let ib = rowB + (x - dx)
                                if aMask[ia] > 128 && bMask[ib] > 128 {
                                    let va = Double(aLuma[ia]) - meanA
                                    let vb = Double(bLuma[ib]) - meanB
                                    num += va * vb
                                    denA += va * va
                                    denB += vb * vb
                                }
                                x += xStep
                            }
                            y += yStep
                        }
                    }
                }
            }
        }
        let denom = sqrt(denA * denB)
        guard denom > 1e-4 else { return -1.0 }
        return num / denom
    }

    private static func coarseRegister(a: ThumbLuma, b: ThumbLuma) -> (dx: Int, dy: Int, score: Double) {
        let minShiftX = max(8, Int((Double(min(a.width, b.width)) * 0.10).rounded()))
        let maxShiftX = Int((Double(min(a.width, b.width)) * 0.84).rounded())
        let maxShiftY = max(4, Int((Double(min(a.height, b.height)) * 0.18).rounded()))

        var bestDx = minShiftX
        var bestDy = 0
        var bestScore = -2.0

        // Coarse grid pass (step 4 in x, step 3 in y)
        var dy = -maxShiftY
        while dy <= maxShiftY {
            var dx = -maxShiftX
            while dx <= maxShiftX {
                if abs(dx) >= minShiftX {
                    let s = znccScore(a: a, b: b, dx: dx, dy: dy)
                    if s > bestScore {
                        bestScore = s
                        bestDx = dx
                        bestDy = dy
                    }
                }
                dx += 4
            }
            dy += 3
        }

        // Local 1-pixel refinement around coarse peak
        let cx = bestDx
        let cy = bestDy
        for rdy in (cy - 4)...(cy + 4) {
            for rdx in (cx - 4)...(cx + 4) {
                if abs(rdx) >= minShiftX && abs(rdx) <= maxShiftX && abs(rdy) <= maxShiftY {
                    let s = znccScore(a: a, b: b, dx: rdx, dy: rdy)
                    if s > bestScore {
                        bestScore = s
                        bestDx = rdx
                        bestDy = rdy
                    }
                }
            }
        }
        return (bestDx, bestDy, bestScore)
    }

    private static func determineBestOrder(lumaMaps: [ThumbLuma]) -> [Int] {
        let n = lumaMaps.count
        guard n > 2 else { return Array(0..<n) }

        // First check if user's given order already has strong, directionally consistent adjacent links.
        var allStrong = true
        var posCount = 0
        var negCount = 0
        for i in 0..<(n - 1) {
            let c = coarseRegister(a: lumaMaps[i], b: lumaMaps[i + 1])
            if c.score < 0.45 {
                allStrong = false
                break
            }
            if c.dx >= 0 { posCount += 1 } else { negCount += 1 }
        }
        if allStrong && (posCount == n - 1 || negCount == n - 1) {
            return Array(0..<n)
        }

        // Otherwise build pairwise overlap graph and find the best open chain ordering.
        guard n <= 16 else { return Array(0..<n) }
        var scores = Array(repeating: Array(repeating: -2.0, count: n), count: n)
        for i in 0..<n {
            for j in (i + 1)..<n {
                let c = coarseRegister(a: lumaMaps[i], b: lumaMaps[j])
                scores[i][j] = c.score
                scores[j][i] = c.score
            }
        }

        // Try starting from every node and greedily extending to the highest-scoring unvisited neighbor; pick max-total-score chain.
        var bestPath = Array(0..<n)
        var bestTotal = -1e9
        for start in 0..<n {
            var path = [start]
            var visited = Set([start])
            var total = 0.0
            while path.count < n {
                guard let cur = path.last else { break }
                var nextBest = -1
                var nextScore = -2.0
                for cand in 0..<n where !visited.contains(cand) {
                    if scores[cur][cand] > nextScore {
                        nextScore = scores[cur][cand]
                        nextBest = cand
                    }
                }
                guard nextBest >= 0 else { break }
                path.append(nextBest)
                visited.insert(nextBest)
                total += nextScore
            }
            if path.count == n && total > bestTotal {
                bestTotal = total
                bestPath = path
            }
        }
        return bestPath
    }

    private static func registerAdjacentPair(
        indexA: Int,
        indexB: Int,
        bufA: DecodedBuffer,
        bufB: DecodedBuffer,
        lumaA: ThumbLuma,
        lumaB: ThumbLuma
    ) -> PairMatch {
        let coarse = coarseRegister(a: lumaA, b: lumaB)
        let invScale = 1.0 / max(1e-6, lumaA.scaleFromFull)
        var bestDx = Double(coarse.dx) * invScale
        var bestDy = Double(coarse.dy) * invScale
        var bestErr = overlapPhotometricError(bufA: bufA, bufB: bufB, dx: bestDx, dy: bestDy)

        // Full-res local refinement around coarse estimate (±6 px at step 2, then ±2 px at step 1)
        let baseX = bestDx.rounded()
        let baseY = bestDy.rounded()
        for step in [2.0, 1.0] {
            let cx = bestDx.rounded()
            let cy = bestDy.rounded()
            let rad = step > 1.5 ? 6 : 2
            var dy = -Double(rad)
            while dy <= Double(rad) {
                var dx = -Double(rad)
                while dx <= Double(rad) {
                    let candX = cx + dx
                    let candY = cy + dy
                    if abs(candX - baseX) <= 12 && abs(candY - baseY) <= 12 {
                        let e = overlapPhotometricError(bufA: bufA, bufB: bufB, dx: candX, dy: candY)
                        if e < bestErr {
                            bestErr = e
                            bestDx = candX
                            bestDy = candY
                        }
                    }
                    dx += step
                }
                dy += step
            }
        }

        // Apple Vision sub-pixel registration (`VNTranslationalImageRegistrationRequest`) on the cropped overlap ROI
        var usedVision = false
        if let visionDelta = runVisionOverlapRegistration(
            bufA: bufA,
            bufB: bufB,
            approxDx: bestDx,
            approxDy: bestDy
        ) {
            // Test sign conventions cleanly against actual overlap pixels so Vision is 100% immune to axis conventions.
            let candidates: [(Double, Double)] = [
                (bestDx + visionDelta.tx, bestDy - visionDelta.ty),
                (bestDx - visionDelta.tx, bestDy + visionDelta.ty),
                (bestDx + visionDelta.tx, bestDy + visionDelta.ty),
                (bestDx - visionDelta.tx, bestDy - visionDelta.ty),
            ]
            for (candX, candY) in candidates {
                guard abs(candX - bestDx) <= 24.0 && abs(candY - bestDy) <= 24.0 else { continue }
                let err = overlapPhotometricError(bufA: bufA, bufB: bufB, dx: candX, dy: candY)
                if err <= bestErr + 0.35 {
                    if err < bestErr {
                        bestErr = err
                        bestDx = candX
                        bestDy = candY
                    }
                    usedVision = true
                }
            }
        }

        return PairMatch(
            fromIndex: indexA,
            toIndex: indexB,
            dx: bestDx,
            dy: bestDy,
            score: coarse.score,
            usedVision: usedVision
        )
    }

    private static func runVisionOverlapRegistration(
        bufA: DecodedBuffer,
        bufB: DecodedBuffer,
        approxDx: Double,
        approxDy: Double
    ) -> (tx: Double, ty: Double)? {
        let idx = Int(approxDx.rounded())
        let idy = Int(approxDy.rounded())

        let x0 = max(0, idx)
        let y0 = max(0, idy)
        let x1 = min(bufA.width, idx + bufB.width)
        let y1 = min(bufA.height, idy + bufB.height)
        let w = x1 - x0
        let h = y1 - y0
        guard w >= 48 && h >= 48 else { return nil }

        // Inset slightly so curved cylindrical borders are excluded from the Vision ROI
        let insetY = min(h / 8, 24)
        let rw = w
        let rh = h - insetY * 2
        guard rw >= 48 && rh >= 32 else { return nil }

        let rectA = CGRect(x: x0, y: y0 + insetY, width: rw, height: rh)
        let rectB = CGRect(x: x0 - idx, y: y0 - idy + insetY, width: rw, height: rh)

        guard let cgA = makeSubCGImage(from: bufA, rect: rectA),
              let cgB = makeSubCGImage(from: bufB, rect: rectB) else {
            return nil
        }

        let request = VNTranslationalImageRegistrationRequest(targetedCGImage: cgB, options: [:])
        let handler = VNImageRequestHandler(cgImage: cgA, options: [:])
        do {
            try handler.perform([request])
            if let obs = request.results?.first as? VNImageTranslationAlignmentObservation {
                let t = obs.alignmentTransform
                return (Double(t.tx), Double(t.ty))
            }
        } catch {
            return nil
        }
        return nil
    }

    private static func makeSubCGImage(from buf: DecodedBuffer, rect: CGRect) -> CGImage? {
        let rx = max(0, Int(rect.minX))
        let ry = max(0, Int(rect.minY))
        let rw = min(buf.width - rx, Int(rect.width))
        let rh = min(buf.height - ry, Int(rect.height))
        guard rw > 0 && rh > 0 else { return nil }

        var sub = Data(count: rw * rh * 4)
        sub.withUnsafeMutableBytes { dstRaw in
            buf.rgba.withUnsafeBytes { srcRaw in
                guard let dst = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                let rowBytes = rw * 4
                for y in 0..<rh {
                    let sOff = ((ry + y) * buf.width + rx) * 4
                    let dOff = y * rowBytes
                    memcpy(dst.advanced(by: dOff), src.advanced(by: sOff), rowBytes)
                }
            }
        }
        guard let provider = CGDataProvider(data: sub as CFData),
              let cs = CGColorSpace(name: CGColorSpace.sRGB) else { return nil }
        return CGImage(
            width: rw,
            height: rh,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: rw * 4,
            space: cs,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        )
    }

    /// Mean absolute RGB difference in overlapping valid region at sub-pixel `(dx, dy)`.
    private static func overlapPhotometricError(
        bufA: DecodedBuffer,
        bufB: DecodedBuffer,
        dx: Double,
        dy: Double
    ) -> Double {
        let idx = Int(floor(dx))
        let idy = Int(floor(dy))
        let fx = dx - Double(idx)
        let fy = dy - Double(idy)

        let x0 = max(1, idx + 1)
        let y0 = max(1, idy + 1)
        let x1 = min(bufA.width - 1, idx + bufB.width - 2)
        let y1 = min(bufA.height - 1, idy + bufB.height - 2)
        guard x1 > x0 + 8, y1 > y0 + 8 else { return 1e9 }

        let step = max(2, min(6, (x1 - x0) / 48))
        var errSum = 0.0
        var count = 0

        let w00 = (1.0 - fx) * (1.0 - fy)
        let w10 = fx * (1.0 - fy)
        let w01 = (1.0 - fx) * fy
        let w11 = fx * fy

        var y = y0
        while y < y1 {
            let rowA = y * bufA.width
            let by = y - idy
            let rowB0 = by * bufB.width
            let rowB1 = (by + 1) * bufB.width
            var x = x0
            while x < x1 {
                let bx = x - idx
                if bufA.mask[rowA + x] > 128 && bufB.mask[rowB0 + bx] > 128 && bufB.mask[rowB1 + bx + 1] > 128 {
                    let oa = (rowA + x) * 4
                    let b00 = (rowB0 + bx) * 4
                    let b10 = b00 + 4
                    let b01 = (rowB1 + bx) * 4
                    let b11 = b01 + 4

                    let br = Double(bufB.rgba[b00]) * w00 + Double(bufB.rgba[b10]) * w10 + Double(bufB.rgba[b01]) * w01 + Double(bufB.rgba[b11]) * w11
                    let bg = Double(bufB.rgba[b00 + 1]) * w00 + Double(bufB.rgba[b10 + 1]) * w10 + Double(bufB.rgba[b01 + 1]) * w01 + Double(bufB.rgba[b11 + 1]) * w11
                    let bb = Double(bufB.rgba[b00 + 2]) * w00 + Double(bufB.rgba[b10 + 2]) * w10 + Double(bufB.rgba[b01 + 2]) * w01 + Double(bufB.rgba[b11 + 2]) * w11

                    errSum += abs(Double(bufA.rgba[oa]) - br) + abs(Double(bufA.rgba[oa + 1]) - bg) + abs(Double(bufA.rgba[oa + 2]) - bb)
                    count += 1
                }
                x += step
            }
            y += step
        }
        guard count >= 32 else { return 1e9 }
        return errSum / Double(count * 3)
    }

    // MARK: - Exposure Gain Matching

    private static func computeExposureGains(
        frames: [DecodedBuffer],
        posX: [Double],
        posY: [Double]
    ) -> [SIMD3<Float>] {
        let n = frames.count
        guard n >= 2 else { return Array(repeating: SIMD3<Float>(repeating: 1.0), count: n) }

        var logGains = [SIMD3<Double>](repeating: .zero, count: n)
        for i in 0..<(n - 1) {
            let a = frames[i]
            let b = frames[i + 1]
            let dx = Int((posX[i + 1] - posX[i]).rounded())
            let dy = Int((posY[i + 1] - posY[i]).rounded())

            let x0 = max(0, dx)
            let y0 = max(0, dy)
            let x1 = min(a.width, dx + b.width)
            let y1 = min(a.height, dy + b.height)
            guard x1 > x0 + 8 && y1 > y0 + 8 else {
                logGains[i + 1] = logGains[i]
                continue
            }

            var sumA = SIMD3<Double>(repeating: 0)
            var sumB = SIMD3<Double>(repeating: 0)
            var count = 0
            let step = max(2, (x1 - x0) / 60)

            var y = y0
            while y < y1 {
                let rowA = y * a.width
                let rowB = (y - dy) * b.width
                var x = x0
                while x < x1 {
                    let ia = rowA + x
                    let ib = rowB + (x - dx)
                    if a.mask[ia] > 128 && b.mask[ib] > 128 {
                        let oa = ia * 4
                        let ob = ib * 4
                        let ar = Double(a.rgba[oa]), ag = Double(a.rgba[oa + 1]), ab = Double(a.rgba[oa + 2])
                        let br = Double(b.rgba[ob]), bg = Double(b.rgba[ob + 1]), bb = Double(b.rgba[ob + 2])
                        let la = 0.299 * ar + 0.587 * ag + 0.114 * ab
                        let lb = 0.299 * br + 0.587 * bg + 0.114 * bb
                        if la > 14 && la < 242 && lb > 14 && lb < 242 {
                            sumA += SIMD3<Double>(ar, ag, ab)
                            sumB += SIMD3<Double>(br, bg, bb)
                            count += 1
                        }
                    }
                    x += step
                }
                y += step
            }

            if count >= 40 {
                // Blend luminance ratio (70%) + per-channel ratio (30%) so exposure matches without shifting color casts
                let lumA = 0.299 * sumA.x + 0.587 * sumA.y + 0.114 * sumA.z
                let lumB = 0.299 * sumB.x + 0.587 * sumB.y + 0.114 * sumB.z
                let lumRatio = min(1.35, max(0.74, lumA / max(1.0, lumB)))
                let chRatio = SIMD3<Double>(
                    min(1.35, max(0.74, sumA.x / max(1.0, sumB.x))),
                    min(1.35, max(0.74, sumA.y / max(1.0, sumB.y))),
                    min(1.35, max(0.74, sumA.z / max(1.0, sumB.z)))
                )
                let blended = chRatio * 0.30 + SIMD3<Double>(repeating: lumRatio) * 0.70
                logGains[i + 1] = logGains[i] + SIMD3<Double>(log(blended.x), log(blended.y), log(blended.z))
            } else {
                logGains[i + 1] = logGains[i]
            }
        }

        // Center geometric mean gain at 1.0
        let meanLog = logGains.reduce(.zero, +) / Double(n)
        return logGains.map { lg in
            let d = lg - meanLog
            return SIMD3<Float>(
                Float(min(1.28, max(0.78, exp(d.x)))),
                Float(min(1.28, max(0.78, exp(d.y)))),
                Float(min(1.28, max(0.78, exp(d.z))))
            )
        }
    }

    // MARK: - 2-Band Laplacian Seamless Blending

    private static func blendTwoBand(
        frames: [DecodedBuffer],
        posX: [Double],
        posY: [Double],
        gains: [SIMD3<Float>],
        loopCircumference: Int?
    ) -> (rgba: [UInt8], mask: [UInt8], width: Int, height: Int) {
        var minX = Double.greatestFiniteMagnitude
        var minY = Double.greatestFiniteMagnitude
        var maxX = -Double.greatestFiniteMagnitude
        var maxY = -Double.greatestFiniteMagnitude

        for i in 0..<frames.count {
            minX = min(minX, posX[i])
            minY = min(minY, posY[i])
            maxX = max(maxX, posX[i] + Double(frames[i].width))
            maxY = max(maxY, posY[i] + Double(frames[i].height))
        }

        let originX = loopCircumference != nil ? 0 : Int(floor(minX))
        let originY = Int(floor(minY))
        let canvasW = max(16, loopCircumference ?? Int(ceil(maxX - Double(originX))))
        let canvasH = max(16, Int(ceil(maxY - Double(originY))))
        let pixelCount = canvasW * canvasH

        // Low-frequency accumulator (wide smooth cosine weights -> invisible brightness/color transitions)
        var lowR = [Float](repeating: 0, count: pixelCount)
        var lowG = [Float](repeating: 0, count: pixelCount)
        var lowB = [Float](repeating: 0, count: pixelCount)
        var lowW = [Float](repeating: 0, count: pixelCount)

        // High-frequency accumulator (sharp Voronoi seam weights -> crisp edges, zero ghosting)
        var highR = [Float](repeating: 0, count: pixelCount)
        var highG = [Float](repeating: 0, count: pixelCount)
        var highB = [Float](repeating: 0, count: pixelCount)
        var highW = [Float](repeating: 0, count: pixelCount)
        var outMask = [UInt8](repeating: 0, count: pixelCount)

        let blurRadius = max(10, min(32, frames[0].width / 24))

        for (index, frame) in frames.enumerated() {
            let fw = frame.width
            let fh = frame.height
            let fCount = fw * fh
            let gain = gains[index]

            // Apply gain into Float RGB channels
            var chR = [Float](repeating: 0, count: fCount)
            var chG = [Float](repeating: 0, count: fCount)
            var chB = [Float](repeating: 0, count: fCount)
            for p in 0..<fCount {
                if frame.mask[p] > 128 {
                    let o = p * 4
                    chR[p] = min(255.0, Float(frame.rgba[o]) * gain.x)
                    chG[p] = min(255.0, Float(frame.rgba[o + 1]) * gain.y)
                    chB[p] = min(255.0, Float(frame.rgba[o + 2]) * gain.z)
                }
            }

            // Compute low-frequency band via fast normalized masked box blur (2 passes)
            let blurR = maskedBoxBlur(channel: chR, mask: frame.mask, width: fw, height: fh, radius: blurRadius)
            let blurG = maskedBoxBlur(channel: chG, mask: frame.mask, width: fw, height: fh, radius: blurRadius)
            let blurB = maskedBoxBlur(channel: chB, mask: frame.mask, width: fw, height: fh, radius: blurRadius)

            let fx0 = Int(posX[index].rounded()) - originX
            let fy0 = Int(posY[index].rounded()) - originY

            // Precompute horizontal center weights: smooth cosine bell for low band, steepened power-6 for sharp high band
            var colLowW = [Float](repeating: 0, count: fw)
            var colHighW = [Float](repeating: 0, count: fw)
            let halfFW = max(1.0, Float(fw - 1) * 0.5)
            for x in 0..<fw {
                let dEdge = 1.0 - abs(Float(x) - halfFW) / halfFW // 0 at edges, 1 at center
                let wSmooth = max(1e-4, 0.5 - 0.5 * cos(Float.pi * min(1.0, max(0.0, dEdge))))
                colLowW[x] = wSmooth
                let wSharp = pow(max(1e-4, dEdge), 6.0)
                colHighW[x] = wSharp
            }

            let halfFH = max(1.0, Float(fh - 1) * 0.5)
            for y in 0..<fh {
                let cy = fy0 + y
                guard cy >= 0 && cy < canvasH else { continue }
                let dyEdge = 1.0 - abs(Float(y) - halfFH) / halfFH
                let rowVertW = max(0.05, min(1.0, dyEdge * 3.0))
                let srcRow = y * fw
                let dstRow = cy * canvasW

                for x in 0..<fw {
                    let sp = srcRow + x
                    guard frame.mask[sp] > 128 else { continue }

                    var cx = fx0 + x
                    if loopCircumference != nil {
                        cx = ((cx % canvasW) + canvasW) % canvasW
                    } else if cx < 0 || cx >= canvasW {
                        continue
                    }

                    let dp = dstRow + cx
                    let wl = colLowW[x] * rowVertW
                    let wh = colHighW[x] * rowVertW

                    let lr = blurR[sp]
                    let lg = blurG[sp]
                    let lb = blurB[sp]
                    let hr = chR[sp] - lr
                    let hg = chG[sp] - lg
                    let hb = chB[sp] - lb

                    lowR[dp] += lr * wl
                    lowG[dp] += lg * wl
                    lowB[dp] += lb * wl
                    lowW[dp] += wl

                    highR[dp] += hr * wh
                    highG[dp] += hg * wh
                    highB[dp] += hb * wh
                    highW[dp] += wh

                    outMask[dp] = 255
                }
            }
        }

        var outRGBA = [UInt8](repeating: 0, count: pixelCount * 4)
        for p in 0..<pixelCount {
            let lw = lowW[p]
            guard lw > 0 else { continue }
            let hw = max(1e-6, highW[p])
            let r = (lowR[p] / lw) + (highR[p] / hw)
            let g = (lowG[p] / lw) + (highG[p] / hw)
            let b = (lowB[p] / lw) + (highB[p] / hw)
            let o = p * 4
            outRGBA[o] = UInt8(min(255.0, max(0.0, r.rounded())))
            outRGBA[o + 1] = UInt8(min(255.0, max(0.0, g.rounded())))
            outRGBA[o + 2] = UInt8(min(255.0, max(0.0, b.rounded())))
            outRGBA[o + 3] = 255
        }

        return (outRGBA, outMask, canvasW, canvasH)
    }

    /// Fast O(W*H) separable masked box blur (2 passes) that never bleeds black background into valid pixels.
    private static func maskedBoxBlur(
        channel: [Float],
        mask: [UInt8],
        width: Int,
        height: Int,
        radius: Int
    ) -> [Float] {
        let count = width * height
        guard radius > 0, count > 0 else { return channel }

        var tmpVal = [Float](repeating: 0, count: count)
        var tmpW = [Float](repeating: 0, count: count)
        var out = [Float](repeating: 0, count: count)

        // Horizontal pass using unsafe pointers (avoids Swift Debug bounds-check overhead)
        var prefVal = [Float](repeating: 0, count: width + 1)
        var prefW = [Float](repeating: 0, count: width + 1)
        channel.withUnsafeBufferPointer { chPtr in
            mask.withUnsafeBufferPointer { mPtr in
                tmpVal.withUnsafeMutableBufferPointer { tvPtr in
                    tmpW.withUnsafeMutableBufferPointer { twPtr in
                        prefVal.withUnsafeMutableBufferPointer { pvPtr in
                            prefW.withUnsafeMutableBufferPointer { pwPtr in
                                for y in 0..<height {
                                    let row = y * width
                                    pvPtr[0] = 0
                                    pwPtr[0] = 0
                                    for x in 0..<width {
                                        let w: Float = mPtr[row + x] > 128 ? 1.0 : 0.0
                                        pvPtr[x + 1] = pvPtr[x] + chPtr[row + x] * w
                                        pwPtr[x + 1] = pwPtr[x] + w
                                    }
                                    for x in 0..<width {
                                        let x0 = max(0, x - radius)
                                        let x1 = min(width - 1, x + radius)
                                        let sw = pwPtr[x1 + 1] - pwPtr[x0]
                                        if sw > 0 {
                                            tvPtr[row + x] = (pvPtr[x1 + 1] - pvPtr[x0]) / sw
                                            twPtr[row + x] = 1.0
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }

        // Vertical pass
        var vPrefVal = [Float](repeating: 0, count: height + 1)
        var vPrefW = [Float](repeating: 0, count: height + 1)
        channel.withUnsafeBufferPointer { chPtr in
            tmpVal.withUnsafeBufferPointer { tvPtr in
                tmpW.withUnsafeBufferPointer { twPtr in
                    out.withUnsafeMutableBufferPointer { oPtr in
                        vPrefVal.withUnsafeMutableBufferPointer { pvPtr in
                            vPrefW.withUnsafeMutableBufferPointer { pwPtr in
                                for x in 0..<width {
                                    pvPtr[0] = 0
                                    pwPtr[0] = 0
                                    for y in 0..<height {
                                        let idx = y * width + x
                                        let w = twPtr[idx]
                                        pvPtr[y + 1] = pvPtr[y] + tvPtr[idx] * w
                                        pwPtr[y + 1] = pwPtr[y] + w
                                    }
                                    for y in 0..<height {
                                        let y0 = max(0, y - radius)
                                        let y1 = min(height - 1, y + radius)
                                        let sw = pwPtr[y1 + 1] - pwPtr[y0]
                                        let idx = y * width + x
                                        oPtr[idx] = sw > 0 ? (pvPtr[y1 + 1] - pvPtr[y0]) / sw : chPtr[idx]
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        return out
    }

    // MARK: - Horizon Straightening, Clean Auto-Crop & 360° Equirectangular Framing

    private static func linearSlopeYvsX(xs: [Double], ys: [Double]) -> Double {
        let n = min(xs.count, ys.count)
        guard n >= 2 else { return 0 }
        let mx = xs.reduce(0, +) / Double(n)
        let my = ys.reduce(0, +) / Double(n)
        var num = 0.0
        var den = 0.0
        for i in 0..<n {
            let dx = xs[i] - mx
            num += dx * (ys[i] - my)
            den += dx * dx
        }
        guard abs(den) > 1e-4 else { return 0 }
        return num / den
    }

    private static func rotateCanvas(
        rgba: [UInt8],
        mask: [UInt8],
        width: Int,
        height: Int,
        angleRadians: Double
    ) -> (rgba: [UInt8], mask: [UInt8], width: Int, height: Int) {
        let cx = Double(width) * 0.5
        let cy = Double(height) * 0.5
        let ca = cos(-angleRadians)
        let sa = sin(-angleRadians)
        var outRGBA = [UInt8](repeating: 0, count: width * height * 4)
        var outMask = [UInt8](repeating: 0, count: width * height)
        let maxX = Double(width - 1)
        let maxY = Double(height - 1)

        for y in 0..<height {
            let dy = Double(y) - cy
            for x in 0..<width {
                let dx = Double(x) - cx
                let sx = dx * ca - dy * sa + cx
                let sy = dx * sa + dy * ca + cy
                guard sx >= 0 && sx < maxX && sy >= 0 && sy < maxY else { continue }
                let x0 = Int(sx)
                let y0 = Int(sy)
                let p00 = y0 * width + x0
                let p10 = p00 + 1
                let p01 = (y0 + 1) * width + x0
                let p11 = p01 + 1
                guard mask[p00] > 128 && mask[p10] > 128 && mask[p01] > 128 && mask[p11] > 128 else { continue }

                let fx = sx - Double(x0)
                let fy = sy - Double(y0)
                let w00 = (1.0 - fx) * (1.0 - fy)
                let w10 = fx * (1.0 - fy)
                let w01 = (1.0 - fx) * fy
                let w11 = fx * fy

                let o00 = p00 * 4, o10 = p10 * 4, o01 = p01 * 4, o11 = p11 * 4
                let r = Double(rgba[o00]) * w00 + Double(rgba[o10]) * w10 + Double(rgba[o01]) * w01 + Double(rgba[o11]) * w11
                let g = Double(rgba[o00 + 1]) * w00 + Double(rgba[o10 + 1]) * w10 + Double(rgba[o01 + 1]) * w01 + Double(rgba[o11 + 1]) * w11
                let b = Double(rgba[o00 + 2]) * w00 + Double(rgba[o10 + 2]) * w10 + Double(rgba[o01 + 2]) * w01 + Double(rgba[o11 + 2]) * w11

                let dst = y * width + x
                let o = dst * 4
                outRGBA[o] = UInt8(min(255.0, max(0.0, r.rounded())))
                outRGBA[o + 1] = UInt8(min(255.0, max(0.0, g.rounded())))
                outRGBA[o + 2] = UInt8(min(255.0, max(0.0, b.rounded())))
                outRGBA[o + 3] = 255
                outMask[dst] = 255
            }
        }
        return (outRGBA, outMask, width, height)
    }

    private struct IntRect {
        let x: Int
        let y: Int
        let width: Int
        let height: Int
    }

    /// Finds the largest clean interior rectangle containing 100% valid stitched pixels (no curved black borders).
    private static func cleanInscribedRect(mask: [UInt8], width: Int, height: Int) -> IntRect {
        // Use classic largest-rectangle-in-histogram on the valid mask (exact O(W*H) optimal interior rectangle!)
        var heights = [Int](repeating: 0, count: width)
        var stack: [Int] = []
        stack.reserveCapacity(width)

        var bestArea = 0
        var bestRect = IntRect(x: 0, y: 0, width: width, height: height)

        for y in 0..<height {
            let row = y * width
            for x in 0..<width {
                heights[x] = mask[row + x] > 128 ? (heights[x] + 1) : 0
            }

            stack.removeAll(keepingCapacity: true)
            for x in 0...width {
                let h = x < width ? heights[x] : 0
                while let topIdx = stack.last, heights[topIdx] > h {
                    stack.removeLast()
                    let rectH = heights[topIdx]
                    let left = stack.last.map { $0 + 1 } ?? 0
                    let rectW = x - left
                    let area = rectW * rectH
                    if area > bestArea {
                        bestArea = area
                        bestRect = IntRect(x: left, y: y - rectH + 1, width: rectW, height: rectH)
                    }
                }
                stack.append(x)
            }
        }
        return bestRect
    }

    private static func cropRGBA(rgba: [UInt8], width: Int, height: Int, rect: IntRect) -> [UInt8] {
        var out = [UInt8](repeating: 255, count: rect.width * rect.height * 4)
        let rowBytes = rect.width * 4
        rgba.withUnsafeBytes { srcRaw in
            out.withUnsafeMutableBytes { dstRaw in
                guard let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let dst = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                for y in 0..<rect.height {
                    let sOff = ((rect.y + y) * width + rect.x) * 4
                    let dOff = y * rowBytes
                    memcpy(dst.advanced(by: dOff), src.advanced(by: sOff), rowBytes)
                }
            }
        }
        return out
    }

    private static func embedInEquirectangular(
        rgba: [UInt8],
        mask: [UInt8],
        width: Int,
        height: Int,
        focalPixels: Double,
        maxWidth: Int
    ) -> (rgba: [UInt8], width: Int, height: Int) {
        let crop = cleanInscribedRect(mask: mask, width: width, height: height)
        let cleanRGBA = (crop.width >= 64 && crop.height >= 48)
            ? cropRGBA(rgba: rgba, width: width, height: height, rect: crop)
            : rgba
        let cw = (crop.width >= 64 && crop.height >= 48) ? crop.width : width
        let ch = (crop.width >= 64 && crop.height >= 48) ? crop.height : height

        let outW = min(maxWidth, max(1024, (cw + 1) & ~1))
        let outH = max(512, outW / 2)
        let vFov = min(Double.pi * 0.92, max(0.65, 2.0 * atan(Double(ch) * 0.5 / max(1.0, focalPixels))))
        let bandH = max(64, min(outH, Int((Double(outH) * (vFov / Double.pi)).rounded())))
        let bandTop = (outH - bandH) / 2
        let bandBottom = bandTop + bandH

        let scaledBand = resizeRGBA(rgba: cleanRGBA, width: cw, height: ch, newWidth: outW, newHeight: bandH)
        let (zenith, nadir) = JXLPanoramaProjection.samplePolarColors(rgbaBytes: Data(scaledBand), width: outW, height: bandH)

        var out = [UInt8](repeating: 255, count: outW * outH * 4)

        // Copy main 360° horizon band
        for y in 0..<bandH {
            let srcOff = y * outW * 4
            let dstOff = (bandTop + y) * outW * 4
            out.replaceSubrange(dstOff..<(dstOff + outW * 4), with: scaledBand[srcOff..<(srcOff + outW * 4)])
        }

        // Smooth polar gradient fill for zenith sky cap (above bandTop)
        if bandTop > 0 {
            for y in 0..<bandTop {
                let t = Float(bandTop - y) / Float(max(1, bandTop)) // 0 at seam -> 1 at pole
                let blend = t * t * (3.0 - 2.0 * t)
                let dstRow = y * outW * 4
                for x in 0..<outW {
                    let edgeOff = x * 4
                    let er = Float(scaledBand[edgeOff]) / 255.0
                    let eg = Float(scaledBand[edgeOff + 1]) / 255.0
                    let eb = Float(scaledBand[edgeOff + 2]) / 255.0
                    let r = er * (1.0 - blend) + zenith.x * blend
                    let g = eg * (1.0 - blend) + zenith.y * blend
                    let b = eb * (1.0 - blend) + zenith.z * blend
                    let o = dstRow + x * 4
                    out[o] = UInt8(min(255, max(0, Int((r * 255.0).rounded()))))
                    out[o + 1] = UInt8(min(255, max(0, Int((g * 255.0).rounded()))))
                    out[o + 2] = UInt8(min(255, max(0, Int((b * 255.0).rounded()))))
                    out[o + 3] = 255
                }
            }
        }

        // Smooth polar gradient fill for nadir ground cap (below bandBottom)
        if bandBottom < outH {
            let lastRowOff = (bandH - 1) * outW * 4
            let nadirRows = outH - bandBottom
            for y in bandBottom..<outH {
                let t = Float(y - bandBottom + 1) / Float(max(1, nadirRows))
                let blend = t * t * (3.0 - 2.0 * t)
                let dstRow = y * outW * 4
                for x in 0..<outW {
                    let edgeOff = lastRowOff + x * 4
                    let er = Float(scaledBand[edgeOff]) / 255.0
                    let eg = Float(scaledBand[edgeOff + 1]) / 255.0
                    let eb = Float(scaledBand[edgeOff + 2]) / 255.0
                    let r = er * (1.0 - blend) + nadir.x * blend
                    let g = eg * (1.0 - blend) + nadir.y * blend
                    let b = eb * (1.0 - blend) + nadir.z * blend
                    let o = dstRow + x * 4
                    out[o] = UInt8(min(255, max(0, Int((r * 255.0).rounded()))))
                    out[o + 1] = UInt8(min(255, max(0, Int((g * 255.0).rounded()))))
                    out[o + 2] = UInt8(min(255, max(0, Int((b * 255.0).rounded()))))
                    out[o + 3] = 255
                }
            }
        }

        return (out, outW, outH)
    }

    private static func resizeRGBA(rgba: [UInt8], width: Int, height: Int, newWidth: Int, newHeight: Int) -> [UInt8] {
        guard width != newWidth || height != newHeight else { return rgba }
        var out = [UInt8](repeating: 255, count: newWidth * newHeight * 4)
        let sxScale = Double(width) / Double(max(1, newWidth))
        let syScale = Double(height) / Double(max(1, newHeight))
        let maxX = Double(width - 1)
        let maxY = Double(height - 1)

        for y in 0..<newHeight {
            let sy = min(maxY, max(0.0, (Double(y) + 0.5) * syScale - 0.5))
            let y0 = Int(sy)
            let y1 = min(height - 1, y0 + 1)
            let fy = sy - Double(y0)
            for x in 0..<newWidth {
                let sx = min(maxX, max(0.0, (Double(x) + 0.5) * sxScale - 0.5))
                let x0 = Int(sx)
                let x1 = min(width - 1, x0 + 1)
                let fx = sx - Double(x0)

                let w00 = (1.0 - fx) * (1.0 - fy)
                let w10 = fx * (1.0 - fy)
                let w01 = (1.0 - fx) * fy
                let w11 = fx * fy

                let o00 = (y0 * width + x0) * 4
                let o10 = (y0 * width + x1) * 4
                let o01 = (y1 * width + x0) * 4
                let o11 = (y1 * width + x1) * 4

                let d = (y * newWidth + x) * 4
                out[d] = UInt8(min(255.0, max(0.0, (Double(rgba[o00]) * w00 + Double(rgba[o10]) * w10 + Double(rgba[o01]) * w01 + Double(rgba[o11]) * w11).rounded())))
                out[d + 1] = UInt8(min(255.0, max(0.0, (Double(rgba[o00 + 1]) * w00 + Double(rgba[o10 + 1]) * w10 + Double(rgba[o01 + 1]) * w01 + Double(rgba[o11 + 1]) * w11).rounded())))
                out[d + 2] = UInt8(min(255.0, max(0.0, (Double(rgba[o00 + 2]) * w00 + Double(rgba[o10 + 2]) * w10 + Double(rgba[o01 + 2]) * w01 + Double(rgba[o11 + 2]) * w11).rounded())))
                out[d + 3] = 255
            }
        }
        return out
    }

    private static func makePreviewUIImage(rgbaBytes: Data, width: Int, height: Int, maxWidth: Int) -> UIImage {
        if width <= maxWidth {
            if let img = JXLDecodedImage(rgbaBytes: rgbaBytes, width: width, height: height, bitDepth: 8).makeUIImage() {
                return img
            }
        }
        let scale = min(1.0, Double(maxWidth) / Double(max(1, width)))
        let pw = max(16, Int((Double(width) * scale).rounded()))
        let ph = max(16, Int((Double(height) * scale).rounded()))
        let scaled = resizeRGBA(rgba: [UInt8](rgbaBytes), width: width, height: height, newWidth: pw, newHeight: ph)
        return JXLDecodedImage(rgbaBytes: Data(scaled), width: pw, height: ph, bitDepth: 8).makeUIImage() ?? UIImage()
    }

    private static func downsampleUIImage(_ image: UIImage, maxSide: CGFloat) -> UIImage {
        let sz = image.size
        let longest = max(sz.width, sz.height)
        guard longest > maxSide, longest > 0 else { return image }
        let s = maxSide / longest
        let target = CGSize(width: max(1, (sz.width * s).rounded()), height: max(1, (sz.height * s).rounded()))
        let renderer = UIGraphicsImageRenderer(size: target)
        return renderer.image { _ in
            image.draw(in: CGRect(origin: .zero, size: target))
        }
    }
}
