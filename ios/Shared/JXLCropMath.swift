import Foundation

public struct JXLCropSpec: Codable, Equatable, Sendable {
    public var angle: Int
    public var cx: Double
    public var cy: Double
    public var hw: Double
    public var hh: Double

    public init(angle: Int, cx: Double, cy: Double, hw: Double, hh: Double) {
        self.angle = max(-45, min(45, angle))
        self.cx = cx
        self.cy = cy
        self.hw = hw
        self.hh = hh
    }

    public var cacheKey: String {
        String(format: "%d,%.5f,%.5f,%.5f,%.5f", angle, cx, cy, hw, hh)
    }
}

public struct JXLCropBox: Equatable, Sendable {
    public var cx: Double
    public var cy: Double
    public var hw: Double
    public var hh: Double
    public var angle: Int

    public init(cx: Double, cy: Double, hw: Double, hh: Double, angle: Int) {
        self.cx = cx
        self.cy = cy
        self.hw = hw
        self.hh = hh
        self.angle = angle
    }
}

public enum JXLCropHandle: String, CaseIterable, Equatable, Sendable {
    case n, s, e, w, nw, ne, sw, se
}

public enum JXLCropMath {
    public static func inscribedValid(
        cx: Double,
        cy: Double,
        hw: Double,
        hh: Double,
        angle: Int,
        width: Double,
        height: Double
    ) -> Bool {
        guard hw > 0, hh > 0 else { return false }
        let rad = Double(angle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let absS = abs(s)
        let u0 = cx * c + cy * s
        let v0 = -cx * s + cy * c
        return abs(u0) + hw * c + hh * absS <= width * 0.5 + 1e-5
            && abs(v0) + hw * absS + hh * c <= height * 0.5 + 1e-5
    }

    public static func fitCropToAngle(
        desired: JXLCropBox,
        angle: Int,
        width: Double,
        height: Double,
        minSide: Double = 24.0
    ) -> JXLCropBox {
        let clampedAngle = max(-45, min(45, angle))
        let rad = Double(clampedAngle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let absS = abs(s)
        let minHalf = min(minSide * 0.5, min(width * 0.25, height * 0.25))
        var hw = max(minHalf, desired.hw)
        var hh = max(minHalf, desired.hh)
        let kW = (width * 0.5) / max(1e-9, hw * c + hh * absS)
        let kH = (height * 0.5) / max(1e-9, hw * absS + hh * c)
        let k = min(1.0, min(kW, kH))
        hw *= k
        hh *= k
        let u0 = desired.cx * c + desired.cy * s
        let v0 = -desired.cx * s + desired.cy * c
        let uMax = max(0.0, width * 0.5 - (hw * c + hh * absS))
        let vMax = max(0.0, height * 0.5 - (hw * absS + hh * c))
        let cu = max(-uMax, min(uMax, u0))
        let cv = max(-vMax, min(vMax, v0))
        return JXLCropBox(
            cx: cu * c - cv * s,
            cy: cu * s + cv * c,
            hw: hw,
            hh: hh,
            angle: clampedAngle
        )
    }

    public static func panCrop(
        box: JXLCropBox,
        dx: Double,
        dy: Double,
        width: Double,
        height: Double
    ) -> JXLCropBox {
        let rad = Double(box.angle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let absS = abs(s)
        let nx = box.cx + dx
        let ny = box.cy + dy
        let u0 = nx * c + ny * s
        let v0 = -nx * s + ny * c
        let uMax = max(0.0, width * 0.5 - (box.hw * c + box.hh * absS))
        let vMax = max(0.0, height * 0.5 - (box.hw * absS + box.hh * c))
        let cu = max(-uMax, min(uMax, u0))
        let cv = max(-vMax, min(vMax, v0))
        return JXLCropBox(
            cx: cu * c - cv * s,
            cy: cu * s + cv * c,
            hw: box.hw,
            hh: box.hh,
            angle: box.angle
        )
    }

    private static func clipPointRay(
        ax: Double,
        ay: Double,
        bx: Double,
        by: Double,
        c: Double,
        s: Double,
        halfW: Double,
        halfH: Double
    ) -> (Double, Double) {
        var tMax = 1.0
        let du = (bx - ax) * c + (by - ay) * s
        let uA = ax * c + ay * s
        let dv = -(bx - ax) * s + (by - ay) * c
        let vA = -ax * s + ay * c
        let constraints: [(Double, Double, Double)] = [
            (uA, du, halfW),
            (-uA, -du, halfW),
            (vA, dv, halfH),
            (-vA, -dv, halfH),
        ]
        for (valA, dVal, lim) in constraints {
            if valA + dVal > lim && dVal > 1e-9 {
                tMax = min(tMax, max(0.0, (lim - valA) / dVal))
            }
        }
        return (ax + (bx - ax) * tMax, ay + (by - ay) * tMax)
    }

    public static func resizeCrop(
        start: JXLCropBox,
        handle: JXLCropHandle,
        dx: Double,
        dy: Double,
        width: Double,
        height: Double,
        minSide: Double = 24.0
    ) -> JXLCropBox {
        let rad = Double(start.angle) * .pi / 180.0
        let c = cos(rad)
        let s = sin(rad)
        let halfW = width * 0.5
        let halfH = height * 0.5
        let minDim = min(minSide, min(width * 0.5, height * 0.5))
        var left = start.cx - start.hw
        var right = start.cx + start.hw
        var top = start.cy - start.hh
        var bottom = start.cy + start.hh

        func xRange(_ y1: Double, _ y2: Double) -> (Double, Double) {
            var lo = -Double.infinity
            var hi = Double.infinity
            for y in [y1, y2] {
                lo = max(lo, (-halfW - y * s) / c)
                hi = min(hi, (halfW - y * s) / c)
                if abs(s) > 1e-9 {
                    let a = (y * c - halfH) / s
                    let b = (y * c + halfH) / s
                    lo = max(lo, min(a, b))
                    hi = min(hi, max(a, b))
                }
            }
            return (lo, hi)
        }

        func yRange(_ x1: Double, _ x2: Double) -> (Double, Double) {
            var lo = -Double.infinity
            var hi = Double.infinity
            for x in [x1, x2] {
                lo = max(lo, (-halfH + x * s) / c)
                hi = min(hi, (halfH + x * s) / c)
                if abs(s) > 1e-9 {
                    let a = (-halfW - x * c) / s
                    let b = (halfW - x * c) / s
                    lo = max(lo, min(a, b))
                    hi = min(hi, max(a, b))
                }
            }
            return (lo, hi)
        }

        switch handle {
        case .e:
            let (_, hi) = xRange(top, bottom)
            right = max(left + minDim, min(hi, right + dx))
        case .w:
            let (lo, _) = xRange(top, bottom)
            left = min(right - minDim, max(lo, left + dx))
        case .s:
            let (_, hi) = yRange(left, right)
            bottom = max(top + minDim, min(hi, bottom + dy))
        case .n:
            let (lo, _) = yRange(left, right)
            top = min(bottom - minDim, max(lo, top + dy))
        case .nw, .ne, .sw, .se:
            let raw = handle.rawValue
            let moveW = raw.contains("w")
            let moveN = raw.contains("n")
            let ax = moveW ? right : left
            let ay = moveN ? bottom : top
            let minX = moveW ? ax - minDim : ax + minDim
            let minY = moveN ? ay - minDim : ay + minDim
            var tx = moveW ? min(minX, left + dx) : max(minX, right + dx)
            var ty = moveN ? min(minY, top + dy) : max(minY, bottom + dy)
            let (xLo, xHi) = xRange(ay, ay)
            let (yLo, yHi) = yRange(ax, ax)
            tx = max(xLo, min(xHi, tx))
            ty = max(yLo, min(yHi, ty))
            let clipped = clipPointRay(ax: minX, ay: minY, bx: tx, by: ty, c: c, s: s, halfW: halfW, halfH: halfH)
            if moveW { left = clipped.0 } else { right = clipped.0 }
            if moveN { top = clipped.1 } else { bottom = clipped.1 }
        }

        let candidate = JXLCropBox(
            cx: (left + right) * 0.5,
            cy: (top + bottom) * 0.5,
            hw: (right - left) * 0.5,
            hh: (bottom - top) * 0.5,
            angle: start.angle
        )
        if inscribedValid(cx: candidate.cx, cy: candidate.cy, hw: candidate.hw, hh: candidate.hh, angle: candidate.angle, width: width, height: height) {
            return candidate
        }
        return fitCropToAngle(desired: candidate, angle: start.angle, width: width, height: height, minSide: minDim)
    }

    public static func normalizeCrop(box: JXLCropBox, width: Double, height: Double) -> JXLCropSpec? {
        guard width > 0, height > 0 else { return nil }
        let angle = box.angle
        let cx = box.cx / width
        let cy = box.cy / height
        let hw = box.hw / width
        let hh = box.hh / height
        if angle == 0 && abs(cx) < 5e-4 && abs(cy) < 5e-4 && hw > 0.4995 && hh > 0.4995 {
            return nil
        }
        return JXLCropSpec(angle: angle, cx: cx, cy: cy, hw: hw, hh: hh)
    }

    public static func denormalizeCrop(_ crop: JXLCropSpec?, width: Double, height: Double) -> JXLCropBox {
        guard let crop else {
            return JXLCropBox(cx: 0, cy: 0, hw: width * 0.5, hh: height * 0.5, angle: 0)
        }
        let desired = JXLCropBox(
            cx: crop.cx * width,
            cy: crop.cy * height,
            hw: crop.hw * width,
            hh: crop.hh * height,
            angle: crop.angle
        )
        return fitCropToAngle(desired: desired, angle: crop.angle, width: width, height: height)
    }

    public static func cropPixels8(
        _ rgba: Data,
        width srcW: Int,
        height srcH: Int,
        crop: JXLCropSpec
    ) -> (data: Data, width: Int, height: Int) {
        let (pxCount, pxOverflow) = srcW.multipliedReportingOverflow(by: srcH)
        let (minBytes, byteOverflow) = pxCount.multipliedReportingOverflow(by: 4)
        guard srcW > 0, srcH > 0, !pxOverflow, !byteOverflow, rgba.count >= minBytes else {
            return (Data(), 0, 0)
        }
        let maxSide = max(srcW, srcH) * 2
        let rawOutW = max(1, Int((2.0 * max(0.0, crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero)))
        let rawOutH = max(1, Int((2.0 * max(0.0, crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero)))
        let outW = crop.angle == 0 ? min(srcW, rawOutW) : min(maxSide, rawOutW)
        let outH = crop.angle == 0 ? min(srcH, rawOutH) : min(maxSide, rawOutH)
        var out = Data(count: outW * outH * 4)

        rgba.withUnsafeBytes { srcRaw in
            out.withUnsafeMutableBytes { dstRaw in
                guard let src = srcRaw.baseAddress?.assumingMemoryBound(to: UInt8.self),
                      let dst = dstRaw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                if crop.angle == 0 {
                    let rawX0 = Int((Double(srcW) * 0.5 + (crop.cx - crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero))
                    let rawY0 = Int((Double(srcH) * 0.5 + (crop.cy - crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero))
                    let x0 = max(0, min(max(0, srcW - outW), rawX0))
                    let y0 = max(0, min(max(0, srcH - outH), rawY0))
                    let rowBytes = min(outW, srcW - x0) * 4
                    let safeRows = min(outH, srcH - y0)
                    for y in 0..<safeRows {
                        let sOff = ((y0 + y) * srcW + x0) * 4
                        let dOff = y * outW * 4
                        memcpy(dst + dOff, src + sOff, rowBytes)
                    }
                    return
                }
                let rad = Double(crop.angle) * .pi / 180.0
                let c = cos(rad)
                let s = sin(rad)
                let cxPx = crop.cx * Double(srcW)
                let cyPx = crop.cy * Double(srcH)
                let halfW = crop.hw * Double(srcW)
                let halfH = crop.hh * Double(srcH)
                let stepX = outW > 1 ? 2.0 * halfW / Double(outW) : 0.0
                let stepY = outH > 1 ? 2.0 * halfH / Double(outH) : 0.0
                let startX = cxPx - halfW + stepX * 0.5
                let startY = cyPx - halfH + stepY * 0.5
                let centerSrcX = Double(srcW) * 0.5 - 0.5
                let centerSrcY = Double(srcH) * 0.5 - 0.5
                let maxX = Double(srcW - 1)
                let maxY = Double(srcH - 1)

                for dy in 0..<outH {
                    let py = startY + Double(dy) * stepY
                    for dx in 0..<outW {
                        let px = startX + Double(dx) * stepX
                        let su = max(0.0, min(maxX, centerSrcX + px * c + py * s))
                        let sv = max(0.0, min(maxY, centerSrcY - px * s + py * c))
                        let x0 = Int(floor(su))
                        let y0 = Int(floor(sv))
                        let x1 = min(srcW - 1, x0 + 1)
                        let y1 = min(srcH - 1, y0 + 1)
                        let fx = su - Double(x0)
                        let fy = sv - Double(y0)
                        let w00 = (1.0 - fx) * (1.0 - fy)
                        let w10 = fx * (1.0 - fy)
                        let w01 = (1.0 - fx) * fy
                        let w11 = fx * fy
                        let i00 = (y0 * srcW + x0) * 4
                        let i10 = (y0 * srcW + x1) * 4
                        let i01 = (y1 * srcW + x0) * 4
                        let i11 = (y1 * srcW + x1) * 4
                        let a00 = Double(src[i00 + 3])
                        let a10 = Double(src[i10 + 3])
                        let a01 = Double(src[i01 + 3])
                        let a11 = Double(src[i11 + 3])
                        let a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
                        let dIdx = (dy * outW + dx) * 4
                        if (a00 == 255.0 && a10 == 255.0 && a01 == 255.0 && a11 == 255.0) || a <= 0.0 {
                            for ch in 0..<3 {
                                let v = w00 * Double(src[i00 + ch]) + w10 * Double(src[i10 + ch]) + w01 * Double(src[i01 + ch]) + w11 * Double(src[i11 + ch])
                                dst[dIdx + ch] = UInt8(max(0, min(255, Int(v.rounded()))))
                            }
                        } else {
                            let aw00 = w00 * a00
                            let aw10 = w10 * a10
                            let aw01 = w01 * a01
                            let aw11 = w11 * a11
                            for ch in 0..<3 {
                                let v = (aw00 * Double(src[i00 + ch]) + aw10 * Double(src[i10 + ch]) + aw01 * Double(src[i01 + ch]) + aw11 * Double(src[i11 + ch])) / a
                                dst[dIdx + ch] = UInt8(max(0, min(255, Int(v.rounded()))))
                            }
                        }
                        dst[dIdx + 3] = UInt8(max(0, min(255, Int(a.rounded()))))
                    }
                }
            }
        }
        return (out, outW, outH)
    }

    public static func cropPixels16(
        _ rgba: Data,
        width srcW: Int,
        height srcH: Int,
        crop: JXLCropSpec
    ) -> (data: Data, width: Int, height: Int) {
        let (pxCount, pxOverflow) = srcW.multipliedReportingOverflow(by: srcH)
        let (minBytes, byteOverflow) = pxCount.multipliedReportingOverflow(by: 8)
        guard srcW > 0, srcH > 0, !pxOverflow, !byteOverflow, rgba.count >= minBytes else {
            return (Data(), 0, 0)
        }
        let maxSide = max(srcW, srcH) * 2
        let rawOutW = max(1, Int((2.0 * max(0.0, crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero)))
        let rawOutH = max(1, Int((2.0 * max(0.0, crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero)))
        let outW = crop.angle == 0 ? min(srcW, rawOutW) : min(maxSide, rawOutW)
        let outH = crop.angle == 0 ? min(srcH, rawOutH) : min(maxSide, rawOutH)
        var out = Data(count: outW * outH * 8)

        rgba.withUnsafeBytes { srcRaw in
            out.withUnsafeMutableBytes { dstRaw in
                let src = srcRaw.bindMemory(to: UInt16.self)
                let dst = dstRaw.bindMemory(to: UInt16.self)
                guard let srcBase = src.baseAddress, let dstBase = dst.baseAddress else { return }
                if crop.angle == 0 {
                    let rawX0 = Int((Double(srcW) * 0.5 + (crop.cx - crop.hw) * Double(srcW)).rounded(.toNearestOrAwayFromZero))
                    let rawY0 = Int((Double(srcH) * 0.5 + (crop.cy - crop.hh) * Double(srcH)).rounded(.toNearestOrAwayFromZero))
                    let x0 = max(0, min(max(0, srcW - outW), rawX0))
                    let y0 = max(0, min(max(0, srcH - outH), rawY0))
                    let rowSamples = min(outW, srcW - x0) * 4
                    let safeRows = min(outH, srcH - y0)
                    for y in 0..<safeRows {
                        let sOff = ((y0 + y) * srcW + x0) * 4
                        let dOff = y * outW * 4
                        dstBase.advanced(by: dOff).update(from: srcBase.advanced(by: sOff), count: rowSamples)
                    }
                    return
                }
                let rad = Double(crop.angle) * .pi / 180.0
                let c = cos(rad)
                let s = sin(rad)
                let cxPx = crop.cx * Double(srcW)
                let cyPx = crop.cy * Double(srcH)
                let halfW = crop.hw * Double(srcW)
                let halfH = crop.hh * Double(srcH)
                let stepX = outW > 1 ? 2.0 * halfW / Double(outW) : 0.0
                let stepY = outH > 1 ? 2.0 * halfH / Double(outH) : 0.0
                let startX = cxPx - halfW + stepX * 0.5
                let startY = cyPx - halfH + stepY * 0.5
                let centerSrcX = Double(srcW) * 0.5 - 0.5
                let centerSrcY = Double(srcH) * 0.5 - 0.5
                let maxX = Double(srcW - 1)
                let maxY = Double(srcH - 1)

                for dy in 0..<outH {
                    let py = startY + Double(dy) * stepY
                    for dx in 0..<outW {
                        let px = startX + Double(dx) * stepX
                        let su = max(0.0, min(maxX, centerSrcX + px * c + py * s))
                        let sv = max(0.0, min(maxY, centerSrcY - px * s + py * c))
                        let x0 = Int(floor(su))
                        let y0 = Int(floor(sv))
                        let x1 = min(srcW - 1, x0 + 1)
                        let y1 = min(srcH - 1, y0 + 1)
                        let fx = su - Double(x0)
                        let fy = sv - Double(y0)
                        let w00 = (1.0 - fx) * (1.0 - fy)
                        let w10 = fx * (1.0 - fy)
                        let w01 = (1.0 - fx) * fy
                        let w11 = fx * fy
                        let i00 = (y0 * srcW + x0) * 4
                        let i10 = (y0 * srcW + x1) * 4
                        let i01 = (y1 * srcW + x0) * 4
                        let i11 = (y1 * srcW + x1) * 4
                        let a00 = Double(srcBase[i00 + 3])
                        let a10 = Double(srcBase[i10 + 3])
                        let a01 = Double(srcBase[i01 + 3])
                        let a11 = Double(srcBase[i11 + 3])
                        let a = w00 * a00 + w10 * a10 + w01 * a01 + w11 * a11
                        let dIdx = (dy * outW + dx) * 4
                        if (a00 == 65535.0 && a10 == 65535.0 && a01 == 65535.0 && a11 == 65535.0) || a <= 0.0 {
                            for ch in 0..<3 {
                                let v = w00 * Double(srcBase[i00 + ch]) + w10 * Double(srcBase[i10 + ch]) + w01 * Double(srcBase[i01 + ch]) + w11 * Double(srcBase[i11 + ch])
                                dstBase[dIdx + ch] = UInt16(max(0, min(65535, Int(v.rounded()))))
                            }
                        } else {
                            let aw00 = w00 * a00
                            let aw10 = w10 * a10
                            let aw01 = w01 * a01
                            let aw11 = w11 * a11
                            for ch in 0..<3 {
                                let v = (aw00 * Double(srcBase[i00 + ch]) + aw10 * Double(srcBase[i10 + ch]) + aw01 * Double(srcBase[i01 + ch]) + aw11 * Double(srcBase[i11 + ch])) / a
                                dstBase[dIdx + ch] = UInt16(max(0, min(65535, Int(v.rounded()))))
                            }
                        }
                        dstBase[dIdx + 3] = UInt16(max(0, min(65535, Int(a.rounded()))))
                    }
                }
            }
        }
        return (out, outW, outH)
    }
}
