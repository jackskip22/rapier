// SPDX-License-Identifier: MIT
// Native JPEG XL encoder-stage glitch engine (XYB opsin transform, 8x8 DCT frequency & quantization stages,
// chroma-from-luma drift, patch echo, and Gaborish restoration breaking) + ObservableObject view model
// for the Glitch tab (`jxl/glitch.js` & `jxl/glitch-ring.mjs`).
import Accelerate
import CoreGraphics
import Foundation
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

public struct JXLGlitchSegment: Identifiable, Equatable, Sendable {
    public let id: String
    public let name: String
    public let isInner: Bool

    public init(id: String, name: String, isInner: Bool) {
        self.id = id
        self.name = name
        self.isInner = isInner
    }
}

public enum JXLGlitchPipeline {
    public static let longMax = 1_280
    public static let longMin = 512

    public static let outerSegments: [JXLGlitchSegment] = [
        JXLGlitchSegment(id: "dc_quant", name: "DC Quant", isInner: false),
        JXLGlitchSegment(id: "ac_drop", name: "AC Drop", isInner: false),
        JXLGlitchSegment(id: "hf_ring", name: "HF Ringing", isInner: false),
        JXLGlitchSegment(id: "block_swap", name: "Block Swap", isInner: false),
        JXLGlitchSegment(id: "dct_tilt", name: "DCT Tilt", isInner: false),
        JXLGlitchSegment(id: "quant_stride", name: "Quant Stride", isInner: false),
        JXLGlitchSegment(id: "band_tear", name: "Band Tear", isInner: false),
        JXLGlitchSegment(id: "bit_flip", name: "Bit Flip", isInner: false),
    ]

    public static let innerSegments: [JXLGlitchSegment] = [
        JXLGlitchSegment(id: "xyb_x", name: "XYB Red-Green", isInner: true),
        JXLGlitchSegment(id: "xyb_b", name: "XYB Blue", isInner: true),
        JXLGlitchSegment(id: "cfl_drift", name: "Chroma Drift", isInner: true),
        JXLGlitchSegment(id: "opsin_bias", name: "Opsin Curve", isInner: true),
        JXLGlitchSegment(id: "patch_echo", name: "Patch Echo", isInner: true),
        JXLGlitchSegment(id: "gaborish", name: "Gaborish", isInner: true),
    ]

    public static let allSegments: [JXLGlitchSegment] = outerSegments + innerSegments

    // Precomputed 8x8 orthonormal DCT-II matrix
    private static let dctMatrix: [Float] = {
        var m = [Float](repeating: 0, count: 64)
        let invSqrt8 = Float(1.0 / sqrt(8.0))
        let sqrt2Over8 = Float(sqrt(2.0 / 8.0))
        for k in 0..<8 {
            let alpha = k == 0 ? invSqrt8 : sqrt2Over8
            for n in 0..<8 {
                m[k * 8 + n] = alpha * cos(Float.pi * Float(2 * n + 1) * Float(k) / 16.0)
            }
        }
        return m
    }()

    @inline(__always)
    private static func hash32(_ x: UInt32) -> UInt32 {
        var v = x
        v ^= v >> 16
        v &*= 0x7feb_352d
        v ^= v >> 15
        v &*= 0x846c_a68b
        v ^= v >> 16
        return v
    }

    @inline(__always)
    private static func randUnit(_ state: UInt32) -> Float {
        Float(hash32(state) & 0x00FF_FFFF) / Float(0x0100_0000)
    }

    /// Clamps source picture long side into `512...1280` px (`glitch.js` `LONG_MIN..LONG_MAX`) and returns RGBA8.
    public static func prepareWorkingImage(from cgImage: CGImage, orientation: UInt32 = 1) -> (width: Int, height: Int, rgba: Data)? {
        let swaps = orientation >= 5 && orientation <= 8
        let rawW = swaps ? cgImage.height : cgImage.width
        let rawH = swaps ? cgImage.width : cgImage.height
        guard rawW > 0, rawH > 0 else { return nil }
        let longSide = max(rawW, rawH)
        let scale: Double
        if longSide > longMax {
            scale = Double(longMax) / Double(longSide)
        } else if longSide < longMin {
            scale = Double(longMin) / Double(longSide)
        } else {
            scale = 1.0
        }
        let width = max(8, Int((Double(rawW) * scale).rounded()))
        let height = max(8, Int((Double(rawH) * scale).rounded()))
        let rgba = JXLMakerMediaReader.renderCGImageToStraightRGBA8(
            cgImage,
            targetWidth: width,
            targetHeight: height,
            orientation: orientation
        )
        return (width, height, rgba)
    }

    /// Runs the JPEG XL XYB + 8x8 VarDCT stage-breaking pipeline and returns a straight RGBA8 buffer.
    public static func renderGlitchedRGBA(
        sourceRGBA: Data,
        width: Int,
        height: Int,
        strengths: [String: Double],
        seed: UInt32
    ) -> Data {
        let active = strengths.values.contains { $0 > 0.001 }
        guard active, width >= 8, height >= 8, sourceRGBA.count == width * height * 4 else {
            return sourceRGBA
        }

        let sDC = Float(strengths["dc_quant"] ?? 0)
        let sDrop = Float(strengths["ac_drop"] ?? 0)
        let sRing = Float(strengths["hf_ring"] ?? 0)
        let sSwap = Float(strengths["block_swap"] ?? 0)
        let sTilt = Float(strengths["dct_tilt"] ?? 0)
        let sStride = Float(strengths["quant_stride"] ?? 0)
        let sTear = Float(strengths["band_tear"] ?? 0)
        let sFlip = Float(strengths["bit_flip"] ?? 0)
        let sX = Float(strengths["xyb_x"] ?? 0)
        let sB = Float(strengths["xyb_b"] ?? 0)
        let sDrift = Float(strengths["cfl_drift"] ?? 0)
        let sBias = Float(strengths["opsin_bias"] ?? 0)
        let sEcho = Float(strengths["patch_echo"] ?? 0)
        let sGab = Float(strengths["gaborish"] ?? 0)

        let pxCount = width * height
        var xPlane = [Float](repeating: 0, count: pxCount)
        var yPlane = [Float](repeating: 0, count: pxCount)
        var bPlane = [Float](repeating: 0, count: pxCount)
        var aPlane = [UInt8](repeating: 255, count: pxCount)

        // Stage 1: Forward JPEG XL XYB perceptual opsin transform (cube-root opsin absorbance)
        let biasShift = 0.0037930733 * (1.0 + sBias * 18.0)
        let biasRoot = Float(cbrt(biasShift))
        sourceRGBA.withUnsafeBytes { raw in
            guard let src = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            for i in 0..<pxCount {
                let off = i * 4
                let r = Float(src[off]) / 255.0
                let g = Float(src[off + 1]) / 255.0
                let bl = Float(src[off + 2]) / 255.0
                aPlane[i] = src[off + 3]

                // Approximate sRGB -> linear -> opsin mix -> cube root
                let rl = r * r
                let gl = g * g
                let blin = bl * bl
                let lMix = max(0, 0.30 * rl + 0.622 * gl + 0.078 * blin + Float(biasShift))
                let mMix = max(0, 0.23 * rl + 0.692 * gl + 0.078 * blin + Float(biasShift))
                let sMix = max(0, 0.24342269 * rl + 0.20476744 * gl + 0.55180987 * blin + Float(biasShift))

                let lCbrt = cbrtf(lMix) - biasRoot
                let mCbrt = cbrtf(mMix) - biasRoot
                let sCbrt = cbrtf(sMix) - biasRoot

                xPlane[i] = 0.5 * (lCbrt - mCbrt)
                yPlane[i] = 0.5 * (lCbrt + mCbrt)
                bPlane[i] = sCbrt - yPlane[i] // Chroma-from-luma residual
            }
        }

        let blocksX = width / 8
        let blocksY = height / 8

        // Stage 2: 8x8 VarDCT frequency & quantization stage breaking on Y (and opsin X/B when strong)
        if sDC > 0 || sDrop > 0 || sRing > 0 || sTilt > 0 || sStride > 0 || sFlip > 0 {
            let c = dctMatrix
            var block = [Float](repeating: 0, count: 64)
            var temp = [Float](repeating: 0, count: 64)
            var coeff = [Float](repeating: 0, count: 64)

            for by in 0..<blocksY {
                for bx in 0..<blocksX {
                    if Task.isCancelled { return sourceRGBA }
                    let blockSeed = seed &+ UInt32(by * 4099 + bx * 131)
                    for r in 0..<8 {
                        let rowStart = (by * 8 + r) * width + bx * 8
                        for col in 0..<8 {
                            block[r * 8 + col] = yPlane[rowStart + col]
                        }
                    }

                    // Forward 8x8 DCT: temp = C * block, coeff = temp * C^T
                    for i in 0..<8 {
                        for j in 0..<8 {
                            var sum: Float = 0
                            for k in 0..<8 {
                                sum += c[i * 8 + k] * block[k * 8 + j]
                            }
                            temp[i * 8 + j] = sum
                        }
                    }
                    for i in 0..<8 {
                        for j in 0..<8 {
                            var sum: Float = 0
                            for k in 0..<8 {
                                sum += temp[i * 8 + k] * c[j * 8 + k]
                            }
                            coeff[i * 8 + j] = sum
                        }
                    }

                    // Apply frequency-stage breaks
                    if sDC > 0 {
                        let qStep = 0.08 + sDC * 1.85
                        coeff[0] = round(coeff[0] / qStep) * qStep
                    }
                    let strideFactor: Float = sStride > 0
                        ? (((bx + by) % 2 == 0) ? (1.0 + sStride * 2.4) : max(0.05, 1.0 - sStride * 0.95))
                        : 1.0

                    for u in 0..<8 {
                        for v in 0..<8 {
                            let k = u * 8 + v
                            if k == 0 { continue }
                            var val = coeff[k] * strideFactor
                            let freq = Float(u + v)

                            if sDrop > 0 {
                                let thresh = sDrop * 0.65 * (1.0 + freq * 0.12)
                                if abs(val) < thresh || randUnit(blockSeed &+ UInt32(k * 17)) < sDrop * 0.55 {
                                    val = 0
                                }
                            }
                            if sRing > 0 && (u + v >= 4) {
                                let boost = 1.0 + sRing * (freq * 0.85)
                                val *= boost
                            }
                            if sTilt > 0 {
                                if u > v {
                                    val *= (1.0 + sTilt * 2.2)
                                } else if v > u {
                                    val *= max(0, 1.0 - sTilt * 0.95)
                                }
                            }
                            if sFlip > 0 && randUnit(blockSeed ^ UInt32(k * 977 + 19)) < sFlip * 0.18 {
                                val = -val * (1.4 + sFlip * 2.0) + (randUnit(blockSeed &+ UInt32(k)) - 0.5) * sFlip * 1.6
                            }
                            coeff[k] = val
                        }
                    }

                    // Inverse 8x8 DCT: temp = C^T * coeff, block = temp * C
                    for i in 0..<8 {
                        for j in 0..<8 {
                            var sum: Float = 0
                            for k in 0..<8 {
                                sum += c[k * 8 + i] * coeff[k * 8 + j]
                            }
                            temp[i * 8 + j] = sum
                        }
                    }
                    for i in 0..<8 {
                        let rowStart = (by * 8 + i) * width + bx * 8
                        for j in 0..<8 {
                            var sum: Float = 0
                            for k in 0..<8 {
                                sum += temp[i * 8 + k] * c[k * 8 + j]
                            }
                            yPlane[rowStart + j] = sum
                        }
                    }
                }
            }
        }

        // Stage 3: Block Swap & Patch Echo (8x8 macroblock & JXL patch dictionary corruption)
        if sSwap > 0 && blocksX > 1 && blocksY > 1 {
            let srcY = yPlane
            let srcX = xPlane
            let maxRadius = max(1, Int((sSwap * Float(min(blocksX, blocksY)) * 0.35).rounded()))
            for by in 0..<blocksY {
                for bx in 0..<blocksX {
                    let h = hash32(seed &+ UInt32(by * 7919 + bx * 104_729))
                    guard Float(h & 0xFFFF) / 65535.0 < sSwap * 0.65 else { continue }
                    let dx = Int((h >> 8) % UInt32(maxRadius * 2 + 1)) - maxRadius
                    let dy = Int((h >> 16) % UInt32(maxRadius * 2 + 1)) - maxRadius
                    let sbx = min(blocksX - 1, max(0, bx + dx))
                    let sby = min(blocksY - 1, max(0, by + dy))
                    for r in 0..<8 {
                        let dstOff = (by * 8 + r) * width + bx * 8
                        let srcOff = (sby * 8 + r) * width + sbx * 8
                        for col in 0..<8 {
                            yPlane[dstOff + col] = srcY[srcOff + col]
                            xPlane[dstOff + col] = srcX[srcOff + col]
                        }
                    }
                }
            }
        }

        if sEcho > 0 && blocksX >= 4 && blocksY >= 4 {
            let srcY = yPlane
            let patchCount = max(2, Int(sEcho * 26.0))
            for p in 0..<patchCount {
                let h = hash32(seed ^ UInt32(p * 265_443_576 + 73))
                let pw = min(blocksX, 2 + Int(h % 5)) * 8
                let ph = min(blocksY, 1 + Int((h >> 4) % 4)) * 8
                let sx = Int((h >> 8) % UInt32(max(1, width - pw)))
                let sy = Int((h >> 16) % UInt32(max(1, height - ph)))
                let dx = Int((hash32(h &+ 91) >> 5) % UInt32(max(1, width - pw)))
                let dy = Int((hash32(h &+ 211) >> 7) % UInt32(max(1, height - ph)))
                for r in 0..<ph {
                    for col in 0..<pw {
                        let dIdx = (dy + r) * width + (dx + col)
                        let sIdx = (sy + r) * width + (sx + col)
                        yPlane[dIdx] = 0.25 * yPlane[dIdx] + 0.75 * srcY[sIdx]
                    }
                }
            }
        }

        // Stage 4: Band Tear (progressive VarDCT group horizontal slip)
        if sTear > 0 {
            let srcY = yPlane
            let srcX = xPlane
            let srcB = bPlane
            let bandHeight = 16
            let numBands = (height + bandHeight - 1) / bandHeight
            for band in 0..<numBands {
                let h = hash32(seed &+ UInt32(band * 31_337))
                guard Float(h & 0xFFFF) / 65535.0 < 0.35 + sTear * 0.55 else { continue }
                let shift = Int((Float(Int(h >> 16) % 200 - 100) / 100.0) * sTear * Float(width) * 0.22)
                guard shift != 0 else { continue }
                let y0 = band * bandHeight
                let y1 = min(height, y0 + bandHeight)
                for y in y0..<y1 {
                    let row = y * width
                    for x in 0..<width {
                        let sx = (x - shift + width * 4) % width
                        yPlane[row + x] = srcY[row + sx]
                        xPlane[row + x] = srcX[row + sx]
                        bPlane[row + x] = srcB[row + sx]
                    }
                }
            }
        }

        // Stage 5: XYB Opsin & Chroma-from-Luma Drift
        if sX > 0 || sB > 0 || sDrift > 0 {
            let srcX = xPlane
            let srcB = bPlane
            let shiftX = Int((sDrift * Float(width) * 0.08).rounded())
            let shiftY = Int((sDrift * Float(height) * 0.05).rounded())
            let xGain: Float = 1.0 + sX * 3.8
            let xQuant: Float = sX > 0.35 ? (0.015 + sX * 0.08) : 0
            let bGain: Float = 1.0 + sB * 3.2
            for y in 0..<height {
                let sy = min(height - 1, max(0, y + shiftY))
                let sy2 = min(height - 1, max(0, y - shiftY))
                for x in 0..<width {
                    let idx = y * width + x
                    let sx = (x + shiftX + width) % width
                    let sx2 = (x - shiftX + width) % width
                    var xv = srcX[sy * width + sx] * xGain
                    if xQuant > 0 {
                        xv = round(xv / xQuant) * xQuant
                    }
                    var bv = srcB[sy2 * width + sx2] * bGain
                    if sB > 0.25 {
                        bv += sin(yPlane[idx] * (6.0 + sB * 18.0)) * sB * 0.22
                    }
                    xPlane[idx] = xv
                    bPlane[idx] = bv
                }
            }
        }

        // Stage 6: Gaborish / Edge-Preserving Restoration Overdrive
        if sGab > 0 {
            let srcY = yPlane
            let weight = sGab * 2.6
            for y in 1..<(height - 1) {
                let row = y * width
                for x in 1..<(width - 1) {
                    let c = srcY[row + x]
                    let neighbors = 0.25 * (srcY[row + x - 1] + srcY[row + x + 1] + srcY[row - width + x] + srcY[row + width + x])
                    yPlane[row + x] = c + (c - neighbors) * weight
                }
            }
        }

        // Stage 7: Inverse XYB -> sRGB 8-bit output
        var out = Data(count: pxCount * 4)
        let invBiasShift = Float(0.0037930733)
        let invBiasRoot = cbrtf(invBiasShift)
        out.withUnsafeMutableBytes { rawOut in
            guard let dst = rawOut.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            for i in 0..<pxCount {
                let xv = xPlane[i]
                let yv = yPlane[i]
                let bv = bPlane[i] + yv

                let lC = yv + xv + invBiasRoot
                let mC = yv - xv + invBiasRoot
                let sC = bv + invBiasRoot

                let lLin = max(0, lC * lC * lC - invBiasShift)
                let mLin = max(0, mC * mC * mC - invBiasShift)
                let sLin = max(0, sC * sC * sC - invBiasShift)

                // Inverse opsin absorbance matrix
                let rLin = max(0, min(1, 11.031567 * lLin - 9.866944 * mLin - 0.164623 * sLin))
                let gLin = max(0, min(1, -3.254147 * lLin + 4.418770 * mLin - 0.164623 * sLin))
                let bLin = max(0, min(1, -0.365887 * lLin + 0.194367 * mLin + 1.171520 * sLin))

                let off = i * 4
                dst[off] = UInt8(clamping: Int((sqrtf(rLin) * 255.0).rounded()))
                dst[off + 1] = UInt8(clamping: Int((sqrtf(gLin) * 255.0).rounded()))
                dst[off + 2] = UInt8(clamping: Int((sqrtf(bLin) * 255.0).rounded()))
                dst[off + 3] = aPlane[i]
            }
        }
        return out
    }

    public static func makeUIImage(fromStraightRGBA rgba: Data, width: Int, height: Int) -> UIImage? {
        guard width > 0, height > 0, rgba.count == width * height * 4 else { return nil }
        var premul = [UInt8](rgba)
        var i = 0
        while i + 3 < premul.count {
            let a = UInt16(premul[i + 3])
            if a < 255 {
                premul[i] = UInt8((UInt16(premul[i]) * a + 127) / 255)
                premul[i + 1] = UInt8((UInt16(premul[i + 1]) * a + 127) / 255)
                premul[i + 2] = UInt8((UInt16(premul[i + 2]) * a + 127) / 255)
            }
            i += 4
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(premul) as CFData),
              let cg = CGImage(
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
            return nil
        }
        return UIImage(cgImage: cg)
    }
}

@MainActor
public final class JXLGlitchViewModel: ObservableObject {
    public struct HistoryEntry: Equatable {
        public let strengths: [String: Double]
        public let seed: UInt32
    }

    public struct CapturedGlitch: Equatable {
        public let jxlBytes: Data
        public let pngBytes: Data
        public let jxlFileURL: URL
        public let originalJXLSize: Int?
    }

    @Published public private(set) var workingWidth: Int = 0
    @Published public private(set) var workingHeight: Int = 0
    @Published public private(set) var sourceRGBA: Data = Data()
    @Published public private(set) var currentGlitchedRGBA: Data = Data()
    @Published public private(set) var displayedImage: UIImage?
    @Published public var sourceStem: String = "picture"

    @Published public var chosenSegmentID: String = JXLGlitchPipeline.outerSegments[0].id
    @Published public private(set) var strengths: [String: Double] = [:]
    @Published public private(set) var seed: UInt32 = 1
    @Published public private(set) var history: [HistoryEntry] = []

    @Published public var qualityChoice: JXLMakerQualityChoice = .high {
        didSet { invalidateCapture() }
    }
    @Published public var effort: Int = 7 {
        didSet { invalidateCapture() }
    }

    @Published public var statusText: String = ""
    @Published public var captureStatusText: String = ""
    @Published public var problemText: String?
    @Published public private(set) var isCapturing = false
    @Published public private(set) var captureProgress: Double = 0
    @Published public private(set) var captured: CapturedGlitch? {
        didSet {
            capturedFileURL = captured?.jxlFileURL
            if let url = capturedFileURL {
                JXLActiveSessionProtector.setProtectedPaths([url.path], forOwner: sessionProtectionID)
            } else {
                JXLActiveSessionProtector.clearOwner(sessionProtectionID)
            }
        }
    }
    private var capturedFileURL: URL?
    private let sessionProtectionID = UUID()
    @Published public var savedToPhotos = false

    private let engine: JXLEngineProtocol
    private var renderBusy = false
    private var renderWanted = false
    private var captureTask: Task<Void, Never>?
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
        captureTask?.cancel()
        JXLActiveSessionProtector.clearOwner(sessionProtectionID)
        Self.removeGlitchOutputFileIfTemporary(capturedFileURL)
        if let obs = memoryWarningObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    nonisolated private static func removeGlitchOutputFileIfTemporary(_ url: URL?) {
        guard let url else { return }
        let resolved = url.resolvingSymlinksInPath().standardizedFileURL
        let outDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-glitch-out", isDirectory: true)
            .resolvingSymlinksInPath()
            .standardizedFileURL
        guard resolved.deletingLastPathComponent().path == outDir.path else { return }
        try? FileManager.default.removeItem(at: resolved)
        if let remaining = try? FileManager.default.contentsOfDirectory(atPath: outDir.path), remaining.isEmpty {
            try? FileManager.default.removeItem(at: outDir)
        }
    }

    public func handleMemoryWarning() {
        if !history.isEmpty {
            history.removeAll()
        }
    }

    public var hasPicture: Bool { displayedImage != nil && workingWidth > 0 && workingHeight > 0 }
    public var canUndo: Bool { !history.isEmpty }
    public var canResetChosen: Bool { strength(for: chosenSegmentID) > 0.001 }
    public var canClearAll: Bool { strengths.values.contains { $0 > 0.001 } }

    public var chosenSegment: JXLGlitchSegment {
        JXLGlitchPipeline.allSegments.first { $0.id == chosenSegmentID } ?? JXLGlitchPipeline.outerSegments[0]
    }

    public func strength(for id: String) -> Double {
        strengths[id] ?? 0.0
    }

    public func recordUndoSnapshot() {
        history.append(HistoryEntry(strengths: strengths, seed: seed))
        if history.count > 200 {
            history.removeFirst()
        }
    }

    public func setStrength(_ value: Double, for id: String) {
        let clamped = max(0.0, min(1.0, value))
        if abs(clamped - strength(for: id)) > 1e-5 {
            strengths[id] = clamped
            invalidateCapture()
            scheduleRender()
        }
    }

    public func undo() {
        guard let prev = history.popLast() else { return }
        strengths = prev.strengths
        seed = prev.seed
        invalidateCapture()
        scheduleRender()
    }

    public func resetChosen() {
        guard canResetChosen else { return }
        recordUndoSnapshot()
        strengths[chosenSegmentID] = 0
        invalidateCapture()
        scheduleRender()
    }

    public func clearAll() {
        guard canClearAll else { return }
        recordUndoSnapshot()
        strengths.removeAll()
        invalidateCapture()
        scheduleRender()
    }

    public func surprise() {
        recordUndoSnapshot()
        seed = UInt32.random(in: 1...2_147_483_646)
        var next: [String: Double] = [:]
        for seg in JXLGlitchPipeline.allSegments {
            if Double.random(in: 0..<1) < 0.28 {
                next[seg.id] = 0.2 + 0.75 * Double.random(in: 0..<1)
            }
        }
        if next.isEmpty {
            next["dc_quant"] = 0.45
            next["xyb_b"] = 0.55
            next["band_tear"] = 0.35
        }
        strengths = next
        invalidateCapture()
        scheduleRender()
    }

    public func stepChosenByKeyboard(delta: Double) {
        recordUndoSnapshot()
        let stepped = ((strength(for: chosenSegmentID) + delta) * 20.0).rounded() / 20.0
        setStrength(stepped, for: chosenSegmentID)
    }

    public func cycleChosenSegment(step: Int) {
        let all = JXLGlitchPipeline.allSegments
        let idx = all.firstIndex { $0.id == chosenSegmentID } ?? 0
        let nextIdx = (idx + step + all.count) % all.count
        chosenSegmentID = all[nextIdx].id
    }

    // MARK: - Picture Loading

    public func loadPickedPhoto(_ result: PHPickerResult) {
        Task {
            do {
                let picked = try await JXLPhotosService.loadFullQualityResults([result])
                if let first = picked.first {
                    defer {
                        try? FileManager.default.removeItem(at: first.stagedFileURL.deletingLastPathComponent())
                    }
                    await loadFile(at: first.stagedFileURL, displayName: first.metadata.originalFilename)
                }
            } catch {
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problemText = "Photo could not be read: \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
    }

    public func loadFileURL(_ url: URL, cleanupDirectory: URL? = nil) {
        let outerLease = JXLSecurityScopeGate.acquire([url])
        Task {
            defer {
                if let cleanupDirectory {
                    JXLRootView.removeEphemeralStagingDirectories([cleanupDirectory])
                }
            }
            let displayName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(url).logicalURL.lastPathComponent
            let tempURL = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-glitch-in-\(UUID().uuidString.prefix(8))-\(displayName)")
            let copyResult = await Task.detached(priority: .userInitiated) { () -> Result<Void, Error> in
                defer { outerLease.release() }
                let scopeLease = JXLSecurityScopeGate.acquire([url])
                defer { scopeLease.release() }
                return Result {
                    try JXLFilesService.coordinateReading(at: url) { coordinatedURL in
                        try FileManager.default.copyItem(at: coordinatedURL, to: tempURL)
                        JXLScopedFileAccess.normalizeStagedFile(tempURL)
                    }
                }
            }.value
            switch copyResult {
            case .success:
                defer { try? FileManager.default.removeItem(at: tempURL) }
                await loadFile(at: tempURL, displayName: displayName)
            case .failure(let error):
                guard !JXLUserErrorFormatter.isUserCanceled(error) else { return }
                problemText = JXLUserErrorFormatter.plainMessage(for: error)
            }
        }
    }

    public func pasteFromClipboard() {
        guard let image = UIPasteboard.general.image else { return }
        applyPastedUIImage(image, stem: "pasted")
    }

    public func applyPastedUIImage(_ image: UIImage, stem: String = "pasted") {
        if image.imageOrientation == .up, let cg = image.cgImage {
            applyCGImage(cg, orientation: 1, stem: stem)
            return
        }
        let rawW = max(1, image.size.width * image.scale)
        let rawH = max(1, image.size.height * image.scale)
        let maxSide = max(rawW, rawH)
        let clampScale = maxSide > CGFloat(JXLGlitchPipeline.longMax) ? CGFloat(JXLGlitchPipeline.longMax) / maxSide : 1.0
        let targetSize = CGSize(
            width: max(8, (rawW * clampScale).rounded()),
            height: max(8, (rawH * clampScale).rounded())
        )
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = false
        let upright = UIGraphicsImageRenderer(size: targetSize, format: fmt).image { _ in
            image.draw(in: CGRect(origin: .zero, size: targetSize))
        }
        guard let cg = upright.cgImage else {
            problemText = "This picture cannot be read."
            return
        }
        applyCGImage(cg, orientation: 1, stem: stem)
    }

    private func loadFile(at url: URL, displayName: String) async {
        let stem = (displayName as NSString).deletingPathExtension
        let cleanStem = stem.isEmpty ? "picture" : stem
        if JXLSignature.isValidJPEGXL(at: url),
           let data = try? Data(contentsOf: url, options: .mappedIfSafe),
           let decoded = try? await engine.decode(data),
           let cg = decoded.makeCGImage() {
            applyCGImage(cg, orientation: 1, stem: cleanStem)
            return
        }
        let prepared = await Task.detached(priority: .userInitiated) { () -> (rgba: Data, width: Int, height: Int)? in
            let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
            guard let src = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else { return nil }
            let primaryIndex = CGImageSourceGetPrimaryImageIndex(src)
            let props = (CGImageSourceCopyPropertiesAtIndex(src, primaryIndex, nil) as? [CFString: Any]) ?? [:]
            let rawW = (props[kCGImagePropertyPixelWidth] as? Int) ?? 0
            let rawH = (props[kCGImagePropertyPixelHeight] as? Int) ?? 0
            if max(rawW, rawH) > JXLGlitchPipeline.longMax {
                let thumbOpts: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceThumbnailMaxPixelSize: JXLGlitchPipeline.longMax,
                    kCGImageSourceShouldCache: false,
                ]
                if let thumbCG = CGImageSourceCreateThumbnailAtIndex(src, primaryIndex, thumbOpts as CFDictionary) {
                    return JXLGlitchPipeline.prepareWorkingImage(from: thumbCG, orientation: 1)
                }
            }
            guard let cg = CGImageSourceCreateImageAtIndex(src, primaryIndex, opts as CFDictionary) else { return nil }
            let orient = (props[kCGImagePropertyOrientation] as? UInt32) ?? 1
            return JXLGlitchPipeline.prepareWorkingImage(from: cg, orientation: orient)
        }.value

        guard let prepared else {
            problemText = "This picture cannot be read."
            return
        }
        workingWidth = prepared.width
        workingHeight = prepared.height
        sourceRGBA = prepared.rgba
        currentGlitchedRGBA = prepared.rgba
        sourceStem = JXLSharedContainer.sanitizeFilename(cleanStem)
        displayedImage = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: prepared.rgba, width: prepared.width, height: prepared.height)
        invalidateCapture()
        scheduleRender()
    }

    private func applyCGImage(_ cg: CGImage, orientation: UInt32, stem: String) {
        guard let prepared = JXLGlitchPipeline.prepareWorkingImage(from: cg, orientation: orientation) else {
            problemText = "This picture cannot be read."
            return
        }
        workingWidth = prepared.width
        workingHeight = prepared.height
        sourceRGBA = prepared.rgba
        currentGlitchedRGBA = prepared.rgba
        sourceStem = JXLSharedContainer.sanitizeFilename(stem)
        displayedImage = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: prepared.rgba, width: prepared.width, height: prepared.height)
        invalidateCapture()
        scheduleRender()
    }

    // MARK: - Live Coalesced Stage Rendering (`pump` in `glitch.js`)

    private func scheduleRender() {
        guard !sourceRGBA.isEmpty else { return }
        renderWanted = true
        guard !renderBusy else { return }
        Task { await pumpRenderLoop() }
    }

    private func pumpRenderLoop() async {
        renderBusy = true
        defer { renderBusy = false }

        while renderWanted && !sourceRGBA.isEmpty {
            renderWanted = false
            let snapRGBA = sourceRGBA
            let w = workingWidth
            let h = workingHeight
            let snapStrengths = strengths
            let snapSeed = seed

            let rendered = await Task.detached(priority: .userInitiated) {
                let glitched = JXLGlitchPipeline.renderGlitchedRGBA(
                    sourceRGBA: snapRGBA,
                    width: w,
                    height: h,
                    strengths: snapStrengths,
                    seed: snapSeed
                )
                let img = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: glitched, width: w, height: h)
                return (glitched, img)
            }.value

            currentGlitchedRGBA = rendered.0
            if let uiImg = rendered.1 {
                displayedImage = uiImg
            }
        }
    }

    // MARK: - Capture via `JXLEngine` (`Save JXL` & `Save PNG`)

    private func invalidateCapture() {
        if let oldURL = captured?.jxlFileURL {
            Self.removeGlitchOutputFileIfTemporary(oldURL)
        }
        captured = nil
        captureStatusText = ""
        savedToPhotos = false
    }

    public func cancelCapture() {
        captureTask?.cancel()
        captureTask = nil
        isCapturing = false
        captureStatusText = "Canceled"
    }

    public func captureGlitch() {
        guard hasPicture, !isCapturing, let currentImage = displayedImage else {
            return
        }
        let snapSourceRGBA = sourceRGBA
        let snapW = workingWidth
        let snapH = workingHeight
        let opts = JXLEncodeOptions(
            fidelity: qualityChoice.fidelity,
            effort: min(9, max(1, effort)),
            preserveMetadata: false
        )
        let stem = sourceStem

        isCapturing = true
        captureProgress = 0
        captureStatusText = "Making the file"

        captureTask = Task {
            defer {
                isCapturing = false
                captureProgress = 0
            }
            do {
                let preparedPNGs = await Task.detached(priority: .userInitiated) { () -> (glitchPNG: Data?, origPNG: Data?) in
                    let gPNG = currentImage.pngData()
                    let oPNG = JXLGlitchPipeline.makeUIImage(fromStraightRGBA: snapSourceRGBA, width: snapW, height: snapH)?.pngData()
                    return (gPNG, oPNG)
                }.value
                guard let pngData = preparedPNGs.glitchPNG else {
                    throw JXLError(code: "JXL_INPUT", message: "This picture cannot be read.")
                }
                let origPNG = preparedPNGs.origPNG
                let made = try await engine.encode(pngData, fileName: "\(stem)-glitch.png", options: opts) { [weak self] frac in
                    Task { @MainActor [weak self] in
                        self?.captureProgress = frac
                    }
                }
                let outDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-glitch-out", isDirectory: true)
                try FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(made.bytes.count), at: outDir)
                let jxlURL = outDir.appendingPathComponent("\(stem)-glitch.jxl")
                do {
                    try made.bytes.write(to: jxlURL, options: .atomic)
                } catch {
                    try? FileManager.default.removeItem(at: jxlURL)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }

                var origSize: Int? = nil
                captureStatusText = "Glitch \(JXLWords.bytes(made.bytes.count))"
                if let origPNG {
                    captureProgress = 0
                    if let origOut = try? await engine.encode(origPNG, fileName: "\(stem).png", options: opts, onProgress: nil) {
                        origSize = origOut.bytes.count
                        captureStatusText = "Glitch \(JXLWords.bytes(made.bytes.count)) \u{00B7} original \(JXLWords.bytes(origOut.bytes.count))"
                    }
                }
                if let previousURL = captured?.jxlFileURL,
                   previousURL.resolvingSymlinksInPath().standardizedFileURL.path != jxlURL.resolvingSymlinksInPath().standardizedFileURL.path {
                    Self.removeGlitchOutputFileIfTemporary(previousURL)
                }
                captured = CapturedGlitch(
                    jxlBytes: made.bytes,
                    pngBytes: pngData,
                    jxlFileURL: jxlURL,
                    originalJXLSize: origSize
                )
                savedToPhotos = false
            } catch is CancellationError {
                captureStatusText = "Canceled"
            } catch let jxlErr as JXLError {
                captureStatusText = JXLUserErrorFormatter.plainMessage(for: jxlErr)
            } catch {
                captureStatusText = JXLUserErrorFormatter.plainMessage(for: error)
            }
        }
    }

    public func saveCapturedJXLToPhotos() async -> Bool {
        guard let captured else { return false }
        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: captured.jxlFileURL,
                preferredFilename: "\(sourceStem)-glitch.jxl"
            )
            savedToPhotos = true
            return true
        } catch {
            if JXLUserErrorFormatter.isUserCanceled(error) { return false }
            problemText = "Save to Photos failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
            return false
        }
    }

    public func loadDebugSampleIfRequested() {
        #if DEBUG
        guard !didLoadDebugSample,
              ProcessInfo.processInfo.arguments.contains("-JXLSampleGlitch"),
              let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil),
              let sample = contents.filter({ $0.pathExtension.uppercased() == "JPG" }).sorted(by: { $0.lastPathComponent < $1.lastPathComponent }).dropFirst(2).first else {
            return
        }
        didLoadDebugSample = true
        effort = 3
        Task {
            await loadFile(at: sample, displayName: sample.lastPathComponent)
            seed = 42
            strengths = [
                "dc_quant": 0.42,
                "band_tear": 0.36,
                "xyb_b": 0.58,
                "hf_ring": 0.30,
            ]
            chosenSegmentID = "xyb_b"
            scheduleRender()
        }
        #endif
    }
}
