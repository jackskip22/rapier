// SPDX-License-Identifier: MIT
// ITU-T T.81 Annex H (`SOF3`, marker `0xFFC3`) Lossless JPEG decoder and encoder for DNG `Compression = 7`
// raw tiles and strips (8-bit through 16-bit precision, 1-4 components, predictors 1-7, point transform `Al`,
// `SSSS == 16`, `0xFF 0x00` byte stuffing, and `DRI` / `RST0..RST7` restart intervals).
import Foundation

public enum JXLLosslessJPEG {
    public struct DecodedStream: Equatable, Sendable {
        public let width: Int
        public let height: Int
        public let components: Int
        public let precision: Int
        public let predictor: Int
        /// Packed little-endian samples: `UInt8` bytes when `precision <= 8`, `UInt16` little-endian when `precision > 8`.
        public let sampleBytes: Data
    }

    private struct HuffmanTable {
        var minCode = [Int](repeating: -1, count: 17)
        var maxCode = [Int](repeating: -1, count: 17)
        var valPtr = [Int](repeating: 0, count: 17)
        var symbols: [UInt8] = []
        /// Fast 8-bit peek lookup: `(length << 8) | symbol`, or `0` if code length > 8.
        var fastLookup = [UInt16](repeating: 0, count: 256)

        init(counts: [Int], values: [UInt8]) throws {
            guard counts.count == 16 else {
                throw JXLError(code: "JXL_DECODE", message: "Invalid SOF3 DHT count array.")
            }
            self.symbols = values
            var code = 0
            var idx = 0
            for bits in 1...16 {
                let n = counts[bits - 1]
                if n > 0 {
                    minCode[bits] = code
                    valPtr[bits] = idx
                    for k in 0..<n {
                        let sym = values[idx + k]
                        guard sym <= 16 else {
                            throw JXLError(code: "JXL_DECODE", message: "Invalid lossless JPEG Huffman symbol \(sym).")
                        }
                        if bits <= 8 {
                            let shift = 8 - bits
                            let prefixBase = code << shift
                            let span = 1 << shift
                            let packed = (UInt16(bits) << 8) | UInt16(sym)
                            for p in 0..<span where (prefixBase + p) < 256 {
                                fastLookup[prefixBase + p] = packed
                            }
                        }
                        code += 1
                    }
                    maxCode[bits] = code - 1
                    idx += n
                } else {
                    minCode[bits] = -1
                    maxCode[bits] = -1
                }
                if code > (1 << bits) {
                    throw JXLError(code: "JXL_DECODE", message: "Oversubscribed Huffman table in lossless JPEG tile.")
                }
                code <<= 1
            }
        }
    }

    private struct BitReader {
        let bytes: [UInt8]
        var pos: Int
        let end: Int
        var bitBuf: UInt64 = 0
        var bitCount: Int = 0
        var hitMarker: UInt8 = 0

        init(bytes: [UInt8], start: Int, end: Int) {
            self.bytes = bytes
            self.pos = start
            self.end = end
        }

        mutating func fill(_ needed: Int) throws {
            while bitCount < needed {
                if hitMarker != 0 {
                    bitBuf <<= 8
                    bitCount += 8
                    continue
                }
                if pos >= end {
                    bitBuf <<= 8
                    bitCount += 8
                    continue
                }
                let b = bytes[pos]
                pos += 1
                if b == 0xFF {
                    if pos >= end {
                        hitMarker = 0xD9
                        bitBuf <<= 8
                        bitCount += 8
                        continue
                    }
                    var next = bytes[pos]
                    if next == 0x00 {
                        pos += 1
                        bitBuf = (bitBuf << 8) | 0xFF
                        bitCount += 8
                    } else {
                        while next == 0xFF && pos + 1 < end {
                            pos += 1
                            next = bytes[pos]
                        }
                        if next == 0x00 {
                            pos += 1
                            bitBuf = (bitBuf << 8) | 0xFF
                            bitCount += 8
                        } else {
                            hitMarker = next
                            bitBuf <<= 8
                            bitCount += 8
                        }
                    }
                } else {
                    bitBuf = (bitBuf << 8) | UInt64(b)
                    bitCount += 8
                }
            }
        }

        mutating func readBits(_ count: Int) throws -> Int {
            if count == 0 { return 0 }
            try fill(count)
            let shift = bitCount - count
            let mask: UInt64 = (1 << UInt64(count)) - 1
            let val = Int((bitBuf >> UInt64(shift)) & mask)
            bitCount = shift
            if bitCount == 0 {
                bitBuf = 0
            } else {
                bitBuf &= (1 << UInt64(bitCount)) - 1
            }
            return val
        }

        mutating func decodeSymbol(_ table: HuffmanTable) throws -> Int {
            try fill(16)
            let peek8 = Int((bitBuf >> UInt64(bitCount - 8)) & 0xFF)
            let fast = table.fastLookup[peek8]
            if fast != 0 {
                let len = Int(fast >> 8)
                let sym = Int(fast & 0xFF)
                bitCount -= len
                bitBuf = bitCount == 0 ? 0 : (bitBuf & ((1 << UInt64(bitCount)) - 1))
                return sym
            }
            var code = 0
            for len in 1...16 {
                let bit = Int((bitBuf >> UInt64(bitCount - len)) & 1)
                code = (code << 1) | bit
                let maxC = table.maxCode[len]
                if maxC >= 0 && code <= maxC {
                    let idx = table.valPtr[len] + (code - table.minCode[len])
                    bitCount -= len
                    bitBuf = bitCount == 0 ? 0 : (bitBuf & ((1 << UInt64(bitCount)) - 1))
                    return Int(table.symbols[idx])
                }
            }
            throw JXLError(code: "JXL_DECODE", message: "Invalid Huffman code in SOF3 lossless JPEG stream.")
        }

        mutating func consumeRestartMarker() throws {
            bitBuf = 0
            bitCount = 0
            if hitMarker != 0 {
                if hitMarker >= 0xD0 && hitMarker <= 0xD7 {
                    pos += 1
                    hitMarker = 0
                    return
                }
                hitMarker = 0
            }
            while pos < end && bytes[pos] != 0xFF {
                pos += 1
            }
            while pos < end && bytes[pos] == 0xFF {
                pos += 1
            }
            if pos < end && bytes[pos] >= 0xD0 && bytes[pos] <= 0xD7 {
                pos += 1
            }
        }
    }

    public static func decode(_ data: Data, expectedSamples: Int? = nil, output16BitFor8Bit: Bool = false) throws -> DecodedStream {
        let bytes = [UInt8](data)
        guard bytes.count >= 4, bytes[0] == 0xFF, bytes[1] == 0xD8 else {
            throw JXLError(code: "JXL_DECODE", message: "Lossless JPEG tile does not start with SOI (0xFFD8).")
        }

        var pos = 2
        var tables: [Int: HuffmanTable] = [:]
        var restartInterval = 0
        var sofPrecision = 0
        var sofHeight = 0
        var sofWidth = 0
        var compIDs: [Int] = []
        var sosTableSelectors: [Int] = []
        var predictor = 1
        var pointTransform = 0
        var foundSOF3 = false
        var foundSOS = false

        func readU16(_ p: Int) throws -> Int {
            guard p + 2 <= bytes.count else {
                throw JXLError(code: "JXL_DECODE", message: "Truncated marker segment in lossless JPEG tile.")
            }
            return (Int(bytes[p]) << 8) | Int(bytes[p + 1])
        }

        while pos < bytes.count && !foundSOS {
            while pos < bytes.count && bytes[pos] != 0xFF {
                pos += 1
            }
            while pos < bytes.count && bytes[pos] == 0xFF {
                pos += 1
            }
            guard pos < bytes.count else { break }
            let marker = bytes[pos]
            pos += 1

            if marker == 0xD8 || marker == 0x01 || (marker >= 0xD0 && marker <= 0xD7) {
                continue
            }
            if marker == 0xD9 {
                break
            }

            let segLen = try readU16(pos)
            guard segLen >= 2, pos + segLen <= bytes.count else {
                throw JXLError(code: "JXL_DECODE", message: "Invalid segment length (\(segLen)) for marker 0xFF\(String(format: "%02X", marker)).")
            }
            let segEnd = pos + segLen
            var cur = pos + 2

            switch marker {
            case 0xC4: // DHT
                while cur < segEnd {
                    let tcTh = Int(bytes[cur])
                    cur += 1
                    let tc = (tcTh >> 4) & 0x0F
                    let th = tcTh & 0x0F
                    guard tc == 0, th <= 3, cur + 16 <= segEnd else {
                        throw JXLError(code: "JXL_DECODE", message: "Invalid DHT table class/id in SOF3 lossless JPEG.")
                    }
                    var counts = [Int](repeating: 0, count: 16)
                    var totalSyms = 0
                    for i in 0..<16 {
                        counts[i] = Int(bytes[cur + i])
                        totalSyms += counts[i]
                    }
                    cur += 16
                    guard cur + totalSyms <= segEnd else {
                        throw JXLError(code: "JXL_DECODE", message: "Truncated DHT symbol list in SOF3 lossless JPEG.")
                    }
                    let vals = Array(bytes[cur..<(cur + totalSyms)])
                    cur += totalSyms
                    tables[th] = try HuffmanTable(counts: counts, values: vals)
                }

            case 0xDD: // DRI
                guard segLen == 4 else {
                    throw JXLError(code: "JXL_DECODE", message: "Invalid DRI segment length in lossless JPEG.")
                }
                restartInterval = try readU16(cur)

            case 0xC3: // SOF3 (Lossless Huffman sequential)
                guard cur + 6 <= segEnd else {
                    throw JXLError(code: "JXL_DECODE", message: "Truncated SOF3 header.")
                }
                sofPrecision = Int(bytes[cur])
                sofHeight = try readU16(cur + 1)
                sofWidth = try readU16(cur + 3)
                let nf = Int(bytes[cur + 5])
                cur += 6
                guard (2...16).contains(sofPrecision), sofWidth > 0, sofHeight > 0, (1...4).contains(nf), cur + nf * 3 == segEnd else {
                    throw JXLError(code: "JXL_DECODE", message: "Unsupported SOF3 frame parameters (\(sofWidth)x\(sofHeight), \(sofPrecision)-bit, \(nf) components).")
                }
                compIDs.removeAll()
                for _ in 0..<nf {
                    let cid = Int(bytes[cur])
                    let hv = Int(bytes[cur + 1])
                    let h = (hv >> 4) & 0x0F
                    let v = hv & 0x0F
                    guard h == 1, v == 1 else {
                        throw JXLError(code: "JXL_UNSUPPORTED", message: "Subsampled SOF3 lossless JPEG (\(h)x\(v)) is not supported in DNG LinearRaw.")
                    }
                    compIDs.append(cid)
                    cur += 3
                }
                foundSOF3 = true

            case 0xC0, 0xC1, 0xC2:
                throw JXLError(code: "JXL_UNSUPPORTED", message: "Expected SOF3 (0xFFC3) lossless JPEG in raw DNG tile, found lossy DCT SOF marker 0xFF\(String(format: "%02X", marker)).")

            case 0xDA: // SOS
                guard foundSOF3, cur + 1 <= segEnd else {
                    throw JXLError(code: "JXL_DECODE", message: "SOS encountered before SOF3 in lossless JPEG.")
                }
                let ns = Int(bytes[cur])
                cur += 1
                guard ns == compIDs.count, cur + ns * 2 + 3 == segEnd else {
                    throw JXLError(code: "JXL_DECODE", message: "Invalid SOS component count (\(ns)) in SOF3 lossless JPEG.")
                }
                sosTableSelectors = [Int](repeating: 0, count: ns)
                for j in 0..<ns {
                    let cs = Int(bytes[cur])
                    let tdTa = Int(bytes[cur + 1])
                    let td = (tdTa >> 4) & 0x0F
                    if let compIdx = compIDs.firstIndex(of: cs) {
                        sosTableSelectors[compIdx] = td
                    } else {
                        sosTableSelectors[j] = td
                    }
                    cur += 2
                }
                predictor = Int(bytes[cur])
                let ahAl = Int(bytes[cur + 2])
                pointTransform = ahAl & 0x0F
                guard (1...7).contains(predictor), pointTransform < sofPrecision else {
                    throw JXLError(code: "JXL_DECODE", message: "Invalid SOF3 predictor (\(predictor)) or point transform (\(pointTransform)).")
                }
                foundSOS = true

            default:
                break
            }

            pos = segEnd
        }

        guard foundSOF3, foundSOS else {
            throw JXLError(code: "JXL_DECODE", message: "Incomplete SOF3 lossless JPEG tile (missing SOF3 or SOS).")
        }

        let comps = compIDs.count
        var orderedTables: [HuffmanTable] = []
        orderedTables.reserveCapacity(comps)
        for c in 0..<comps {
            guard let tbl = tables[sosTableSelectors[c]] else {
                throw JXLError(code: "JXL_DECODE", message: "Missing DHT table \(sosTableSelectors[c]) referenced by SOS.")
            }
            orderedTables.append(tbl)
        }

        let totalSamples = sofWidth * sofHeight * comps
        if let expectedSamples, expectedSamples != totalSamples {
            throw JXLError(code: "JXL_DECODE", message: "SOF3 sample count (\(totalSamples)) does not match DNG tile sample count (\(expectedSamples)).")
        }

        var reader = BitReader(bytes: bytes, start: pos, end: bytes.count)
        let initialPred = 1 << (sofPrecision - pointTransform - 1)
        let sampleMask = (1 << sofPrecision) - 1
        let rowStride = sofWidth * comps

        var decoded16 = [UInt16](repeating: 0, count: totalSamples)
        var mcusSinceRestart = 0
        var rowsSinceRestart = 0

        for y in 0..<sofHeight {
            let rowBase = y * rowStride
            for x in 0..<sofWidth {
                if restartInterval > 0 && mcusSinceRestart == restartInterval {
                    try reader.consumeRestartMarker()
                    mcusSinceRestart = 0
                    rowsSinceRestart = 0
                }
                let pxOffset = rowBase + x * comps
                for c in 0..<comps {
                    let ssss = try reader.decodeSymbol(orderedTables[c])
                    let diff: Int
                    if ssss == 0 {
                        diff = 0
                    } else if ssss == 16 {
                        diff = 32_768
                    } else {
                        let rawBits = try reader.readBits(ssss)
                        let half = 1 << (ssss - 1)
                        if (rawBits & half) == 0 {
                            diff = rawBits - ((1 << ssss) - 1)
                        } else {
                            diff = rawBits
                        }
                    }

                    let px: Int
                    if rowsSinceRestart == 0 && x == 0 {
                        px = initialPred
                    } else if rowsSinceRestart == 0 {
                        px = Int(decoded16[pxOffset - comps + c]) >> pointTransform
                    } else if x == 0 {
                        px = Int(decoded16[pxOffset - rowStride + c]) >> pointTransform
                    } else {
                        let ra = Int(decoded16[pxOffset - comps + c]) >> pointTransform
                        let rb = Int(decoded16[pxOffset - rowStride + c]) >> pointTransform
                        let rc = Int(decoded16[pxOffset - rowStride - comps + c]) >> pointTransform
                        switch predictor {
                        case 1: px = ra
                        case 2: px = rb
                        case 3: px = rc
                        case 4: px = ra + rb - rc
                        case 5: px = ra + ((rb - rc) >> 1)
                        case 6: px = rb + ((ra - rc) >> 1)
                        case 7: px = (ra + rb) >> 1
                        default: px = ra
                        }
                    }

                    let reconstructed = ((px + diff) & 0xFFFF) << pointTransform
                    decoded16[pxOffset + c] = UInt16(reconstructed & sampleMask)
                }
                mcusSinceRestart += 1
            }
            rowsSinceRestart += 1
        }

        if sofPrecision <= 8 && !output16BitFor8Bit {
            var out8 = Data(count: totalSamples)
            out8.withUnsafeMutableBytes { dst in
                guard let p = dst.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                for i in 0..<totalSamples {
                    p[i] = UInt8(decoded16[i] & 0xFF)
                }
            }
            return DecodedStream(
                width: sofWidth,
                height: sofHeight,
                components: comps,
                precision: sofPrecision,
                predictor: predictor,
                sampleBytes: out8
            )
        } else {
            var out16 = Data(count: totalSamples * 2)
            out16.withUnsafeMutableBytes { dst in
                guard let p = dst.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
                for i in 0..<totalSamples {
                    let v = decoded16[i]
                    p[i * 2] = UInt8(v & 0xFF)
                    p[i * 2 + 1] = UInt8(v >> 8)
                }
            }
            return DecodedStream(
                width: sofWidth,
                height: sofHeight,
                components: comps,
                precision: sofPrecision,
                predictor: predictor,
                sampleBytes: out16
            )
        }
    }

    ///ITU-T T.81 Annex K.2 length-limited (`<= 16`-bit) canonical Huffman builder with reserved all-ones guard leaf.
    private static func buildOptimalHuffman16(freqs: [Int]) -> (counts: [UInt8], symbols: [UInt8], codes: [Int], lengths: [Int]) {
        var active: [(sym: Int, freq: Int)] = []
        for s in 0...16 where freqs[s] > 0 {
            active.append((s, freqs[s]))
        }
        if active.isEmpty {
            active.append((0, 1))
        }
        // Include dummy symbol 17 (`freq = 0`) per ITU-T T.81 Annex K.2 so no real symbol receives the all-ones codeword.
        var nodes: [(freq: Int, syms: [Int])] = active.map { ($0.freq, [$0.sym]) }
        nodes.append((0, [17]))

        var rawLen = [Int](repeating: 0, count: 18)
        while nodes.count > 1 {
            nodes.sort { a, b in
                if a.freq != b.freq { return a.freq < b.freq }
                return (a.syms.max() ?? 0) > (b.syms.max() ?? 0)
            }
            let left = nodes.removeFirst()
            let right = nodes.removeFirst()
            for s in left.syms { rawLen[s] += 1 }
            for s in right.syms { rawLen[s] += 1 }
            nodes.append((left.freq + right.freq, left.syms + right.syms))
        }

        var counts = [Int](repeating: 0, count: 33)
        var maxLen = 0
        for item in active {
            let l = rawLen[item.sym]
            counts[l] += 1
            if l > maxLen { maxLen = l }
        }
        // Also count the dummy symbol before limiting, then drop one leaf from the deepest level per Figure K.2.
        let dummyLen = rawLen[17]
        counts[dummyLen] += 1
        if dummyLen > maxLen { maxLen = dummyLen }

        while maxLen > 16 {
            var j = maxLen - 1
            while j > 0 && counts[j] == 0 { j -= 1 }
            counts[maxLen] -= 2
            counts[maxLen - 1] += 1
            counts[j + 1] += 2
            counts[j] -= 1
            while maxLen > 0 && counts[maxLen] == 0 { maxLen -= 1 }
        }
        while maxLen > 0 && counts[maxLen] == 0 { maxLen -= 1 }
        if maxLen > 0 {
            counts[maxLen] -= 1 // Drop reserved all-ones dummy codeword
        }

        active.sort { a, b in
            if a.freq != b.freq { return b.freq < a.freq }
            return a.sym < b.sym
        }
        var outCounts = [UInt8](repeating: 0, count: 16)
        var outSymbols: [UInt8] = []
        outSymbols.reserveCapacity(active.count)
        var codes = [Int](repeating: 0, count: 17)
        var lengths = [Int](repeating: 0, count: 17)
        var ptr = 0
        for bits in 1...16 {
            let c = counts[bits]
            outCounts[bits - 1] = UInt8(c)
            for _ in 0..<c {
                let s = active[ptr].sym
                outSymbols.append(UInt8(s))
                lengths[s] = bits
                ptr += 1
            }
        }
        var code = 0
        ptr = 0
        for bits in 1...16 {
            for _ in 0..<Int(outCounts[bits - 1]) {
                let s = Int(outSymbols[ptr])
                codes[s] = code
                code += 1
                ptr += 1
            }
            code <<= 1
        }
        return (outCounts, outSymbols, codes, lengths)
    }

    /// Encodes packed little-endian raw samples (`UInt8` for <=8-bit, `UInt16` for 9..16-bit) as an ITU-T T.81
    /// `SOF3` (`0xFFC3`) Lossless JPEG stream with optimal per-tile canonical Huffman tables.
    public static func encode(
        sampleBytes: Data,
        width: Int,
        height: Int,
        components: Int,
        precision: Int,
        predictor: Int = 7,
        restartInterval: Int = 0
    ) throws -> Data {
        guard width > 0, height > 0, (1...4).contains(components), (8...16).contains(precision), (1...7).contains(predictor) else {
            throw JXLError(code: "JXL_OPTIONS", message: "Invalid SOF3 encode parameters.")
        }
        let totalSamples = width * height * components
        let expectedBytes = totalSamples * (precision <= 8 ? 1 : 2)
        guard sampleBytes.count == expectedBytes else {
            throw JXLError(code: "JXL_INPUT", message: "SOF3 input byte count (\(sampleBytes.count)) != expected (\(expectedBytes)).")
        }

        var samples = [Int](repeating: 0, count: totalSamples)
        sampleBytes.withUnsafeBytes { raw in
            guard let base = raw.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return }
            if precision <= 8 {
                for i in 0..<totalSamples {
                    samples[i] = Int(base[i])
                }
            } else {
                for i in 0..<totalSamples {
                    samples[i] = Int(base[i * 2]) | (Int(base[i * 2 + 1]) << 8)
                }
            }
        }

        let initialPred = 1 << (precision - 1)
        let rowStride = width * components
        var diffs = [Int](repeating: 0, count: totalSamples)
        var freqs = [Int](repeating: 0, count: 17)
        var mcusSinceRestart = 0
        var rowsSinceRestart = 0

        for y in 0..<height {
            let rowBase = y * rowStride
            for x in 0..<width {
                if restartInterval > 0 && mcusSinceRestart == restartInterval {
                    mcusSinceRestart = 0
                    rowsSinceRestart = 0
                }
                let pxOffset = rowBase + x * components
                for c in 0..<components {
                    let px: Int
                    if rowsSinceRestart == 0 && x == 0 {
                        px = initialPred
                    } else if rowsSinceRestart == 0 {
                        px = samples[pxOffset - components + c]
                    } else if x == 0 {
                        px = samples[pxOffset - rowStride + c]
                    } else {
                        let ra = samples[pxOffset - components + c]
                        let rb = samples[pxOffset - rowStride + c]
                        let rc = samples[pxOffset - rowStride - components + c]
                        switch predictor {
                        case 1: px = ra
                        case 2: px = rb
                        case 3: px = rc
                        case 4: px = ra + rb - rc
                        case 5: px = ra + ((rb - rc) >> 1)
                        case 6: px = rb + ((ra - rc) >> 1)
                        case 7: px = (ra + rb) >> 1
                        default: px = ra
                        }
                    }
                    let mod16 = (samples[pxOffset + c] - px) & 0xFFFF
                    let diff = mod16 >= 32_768 ? (mod16 - 65_536) : mod16
                    diffs[pxOffset + c] = diff
                    let ssss: Int
                    if diff == 0 {
                        ssss = 0
                    } else if diff == -32_768 {
                        ssss = 16
                    } else {
                        let mag = abs(diff)
                        ssss = Int.bitWidth - mag.leadingZeroBitCount
                    }
                    freqs[ssss] += 1
                }
                mcusSinceRestart += 1
            }
            rowsSinceRestart += 1
        }

        let huff = buildOptimalHuffman16(freqs: freqs)
        var out = [UInt8]()
        out.reserveCapacity(expectedBytes)

        func putU16(_ v: Int) {
            out.append(UInt8((v >> 8) & 0xFF))
            out.append(UInt8(v & 0xFF))
        }

        // SOI + DHT + optional DRI + SOF3 + SOS
        out.append(0xFF); out.append(0xD8)
        out.append(0xFF); out.append(0xC4)
        putU16(2 + 1 + 16 + huff.symbols.count)
        out.append(0x00)
        out.append(contentsOf: huff.counts)
        out.append(contentsOf: huff.symbols)

        if restartInterval > 0 {
            out.append(0xFF); out.append(0xDD)
            putU16(4)
            putU16(restartInterval)
        }

        out.append(0xFF); out.append(0xC3)
        putU16(8 + components * 3)
        out.append(UInt8(precision))
        putU16(height)
        putU16(width)
        out.append(UInt8(components))
        for c in 1...components {
            out.append(UInt8(c))
            out.append(0x11)
            out.append(0x00)
        }

        out.append(0xFF); out.append(0xDA)
        putU16(6 + components * 2)
        out.append(UInt8(components))
        for c in 1...components {
            out.append(UInt8(c))
            out.append(0x00)
        }
        out.append(UInt8(predictor))
        out.append(0x00)
        out.append(0x00)

        var bitAcc: UInt64 = 0
        var bitCount = 0

        func emitBits(_ val: Int, _ nbits: Int) {
            guard nbits > 0 else { return }
            let masked = UInt64(val) & ((1 << UInt64(nbits)) - 1)
            bitAcc = (bitAcc << UInt64(nbits)) | masked
            bitCount += nbits
            while bitCount >= 8 {
                let shift = bitCount - 8
                let byte = UInt8((bitAcc >> UInt64(shift)) & 0xFF)
                out.append(byte)
                if byte == 0xFF {
                    out.append(0x00)
                }
                bitCount = shift
                bitAcc = bitCount == 0 ? 0 : (bitAcc & ((1 << UInt64(bitCount)) - 1))
            }
        }

        func flushBits() {
            if bitCount > 0 {
                let pad = 8 - bitCount
                let byte = UInt8(((bitAcc << UInt64(pad)) | ((1 << UInt64(pad)) - 1)) & 0xFF)
                out.append(byte)
                if byte == 0xFF {
                    out.append(0x00)
                }
                bitAcc = 0
                bitCount = 0
            }
        }

        mcusSinceRestart = 0
        var rstIndex = 0
        for y in 0..<height {
            let rowBase = y * rowStride
            for x in 0..<width {
                if restartInterval > 0 && mcusSinceRestart == restartInterval {
                    flushBits()
                    out.append(0xFF)
                    out.append(UInt8(0xD0 + (rstIndex & 7)))
                    rstIndex += 1
                    mcusSinceRestart = 0
                }
                let pxOffset = rowBase + x * components
                for c in 0..<components {
                    let diff = diffs[pxOffset + c]
                    if diff == 0 {
                        emitBits(huff.codes[0], huff.lengths[0])
                    } else if diff == -32_768 {
                        emitBits(huff.codes[16], huff.lengths[16])
                    } else {
                        let mag = abs(diff)
                        let ssss = Int.bitWidth - mag.leadingZeroBitCount
                        emitBits(huff.codes[ssss], huff.lengths[ssss])
                        let v = diff > 0 ? diff : (diff + (1 << ssss) - 1)
                        emitBits(v, ssss)
                    }
                }
                mcusSinceRestart += 1
            }
        }

        flushBits()
        out.append(0xFF)
        out.append(0xD9)
        return Data(out)
    }
}
