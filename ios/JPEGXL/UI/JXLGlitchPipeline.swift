import CoreGraphics
import Foundation
import UIKit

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
        JXLGlitchSegment(id: "dc_quant", name: String(localized: "DC Quant"), isInner: false),
        JXLGlitchSegment(id: "ac_drop", name: String(localized: "AC Drop"), isInner: false),
        JXLGlitchSegment(id: "hf_ring", name: String(localized: "HF Ringing"), isInner: false),
        JXLGlitchSegment(id: "block_swap", name: String(localized: "Block Swap"), isInner: false),
        JXLGlitchSegment(id: "dct_tilt", name: String(localized: "DCT Tilt"), isInner: false),
        JXLGlitchSegment(id: "quant_stride", name: String(localized: "Quant Stride"), isInner: false),
        JXLGlitchSegment(id: "band_tear", name: String(localized: "Band Tear"), isInner: false),
        JXLGlitchSegment(id: "bit_flip", name: String(localized: "Bit Flip"), isInner: false),
    ]

    public static let innerSegments: [JXLGlitchSegment] = [
        JXLGlitchSegment(id: "xyb_x", name: String(localized: "XYB Red-Green"), isInner: true),
        JXLGlitchSegment(id: "xyb_b", name: String(localized: "XYB Blue"), isInner: true),
        JXLGlitchSegment(id: "cfl_drift", name: String(localized: "Chroma Drift"), isInner: true),
        JXLGlitchSegment(id: "opsin_bias", name: String(localized: "Opsin Curve"), isInner: true),
        JXLGlitchSegment(id: "patch_echo", name: String(localized: "Patch Echo"), isInner: true),
        JXLGlitchSegment(id: "gaborish", name: String(localized: "Gaborish"), isInner: true),
    ]

    public static let allSegments: [JXLGlitchSegment] = outerSegments + innerSegments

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
                bPlane[i] = sCbrt - yPlane[i]
            }
        }

        let blocksX = width / 8
        let blocksY = height / 8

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
                let h = hash32(seed ^ UInt32(truncatingIfNeeded: p &* 265_443_576 &+ 73))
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
        guard let cg = JXLImageGraphics.makePremultipliedCGImage(
            fromStraightRGBA: rgba,
            width: width,
            height: height
        ) else {
            return nil
        }
        return UIImage(cgImage: cg)
    }
}
