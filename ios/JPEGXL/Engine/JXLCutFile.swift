// SPDX-License-Identifier: MIT
import Foundation

enum JXLCutFile {
    static let error = JXLError(code: "JXL_INPUT", plain: "This file is cut short.")

    static let damaged = JXLError(code: "JXL_INPUT", plain: "This file is damaged.")

    static func refuseUndrawn(_ canvas: Data, width: Int, height: Int, bytesPerPixel: Int, hasAlpha: Bool) throws {
        let step = hasAlpha ? 1 : 16
        let isDrawn = canvas.withUnsafeBytes { (raw: UnsafeRawBufferPointer) -> Bool in
            for y in stride(from: 0, to: height, by: step) {
                for x in stride(from: 0, to: width, by: step) {
                    let pixel = (y * width + x) * bytesPerPixel
                    let isClear = raw[pixel + bytesPerPixel - 1] == 0 && raw[pixel + bytesPerPixel - bytesPerPixel / 4] == 0
                    if isClear != hasAlpha { return hasAlpha }
                }
            }
            return !hasAlpha
        }
        guard isDrawn else { throw damaged }
    }

    static func refuse(at url: URL) throws {
        try refuse(Data(contentsOf: url, options: .mappedIfSafe))
    }

    static func refuse(_ file: Data) throws {
        let isWhole = file.withUnsafeBytes { raw -> Bool in
            let bytes = Reader(raw)
            guard bytes.count >= 16 else { return true }
            if bytes.has("ftyp", 4) { return isWholeBoxes(bytes) }
            if raw[0] == 0xFF, raw[1] == 0xD8 { return isWholeJPEG(bytes) }
            if raw[0] == 0x89, bytes.has("PNG", 1) { return isWholePNG(bytes) }
            if bytes.has("GIF8", 0) { return isWholeGIF(bytes) }
            if bytes.has("RIFF", 0), bytes.has("WEBP", 8) { return bytes.little(4, 4) + 8 <= bytes.count }
            if bytes.has("BM", 0) { return bytes.little(2, 4) <= bytes.count }
            if bytes.has("FUJIFILM", 0) {
                return bytes.count >= 108 && [84, 92, 100].allSatisfy { bytes.big($0, 4) + bytes.big($0 + 4, 4) <= bytes.count }
            }
            let mark = [raw[2], raw[3]]
            if bytes.has("II", 0), [[0x2A, 0], [0x52, 0x4F], [0x52, 0x53], [0x55, 0]].contains(mark) { return isWholeTIFF(bytes, bigEndian: false) }
            if bytes.has("MM", 0), [[0, 0x2A], [0x4F, 0x52]].contains(mark) { return isWholeTIFF(bytes, bigEndian: true) }
            return true
        }
        guard isWhole else { throw error }
    }

    private struct Reader {
        let raw: UnsafeRawBufferPointer
        var count: Int { raw.count }
        init(_ raw: UnsafeRawBufferPointer) { self.raw = raw }
        func big(_ at: Int, _ size: Int) -> Int { raw[at..<at + size].reduce(0) { $0 << 8 | Int($1) } }
        func little(_ at: Int, _ size: Int) -> Int { raw[at..<at + size].reversed().reduce(0) { $0 << 8 | Int($1) } }
        func has(_ text: String, _ at: Int) -> Bool { raw[at...].starts(with: text.utf8) }
    }

    private static func isWholeBoxes(_ bytes: Reader) -> Bool {
        var at = 0
        while at + 8 <= bytes.count {
            var size = bytes.big(at, 4)
            if size == 0 { return true }
            if size == 1 {
                guard at + 16 <= bytes.count, bytes.big(at + 8, 4) == 0 else { return false }
                size = bytes.big(at + 12, 4)
            }
            guard size >= 8, size <= bytes.count - at else { return false }
            at += size
        }
        return at == bytes.count
    }

    private static func isWholeJPEG(_ bytes: Reader) -> Bool {
        var at = 2
        var isScanned = false
        while at + 2 <= bytes.count {
            guard bytes.raw[at] == 0xFF else { at += 1; continue }
            let marker = bytes.raw[at + 1]
            if marker == 0xFF { at += 1; continue }
            if marker == 0xD9, isScanned { return true }
            if marker <= 1 || (0xD0...0xD9).contains(marker) { at += 2; continue }
            guard at + 4 <= bytes.count else { return false }
            if marker == 0xDA { isScanned = true }
            at += 2 + bytes.big(at + 2, 2)
        }
        return false
    }

    private static func isWholePNG(_ bytes: Reader) -> Bool {
        var at = 8
        while at + 12 <= bytes.count {
            let end = at + 12 + bytes.big(at, 4)
            if bytes.has("IEND", at + 4) { return end <= bytes.count }
            at = end
        }
        return false
    }

    private static func isWholeGIF(_ bytes: Reader) -> Bool {
        func colors(_ flags: UInt8) -> Int { flags & 0x80 == 0 ? 0 : 3 * (2 << Int(flags & 7)) }
        var at = 13 + colors(bytes.raw[10])
        while at < bytes.count {
            switch bytes.raw[at] {
            case 0x3B: return true
            case 0x21: at += 2
            case 0x2C:
                guard at + 10 <= bytes.count else { return false }
                at += 11 + colors(bytes.raw[at + 9])
            default: return false
            }
            while at < bytes.count, bytes.raw[at] != 0 { at += Int(bytes.raw[at]) + 1 }
            at += 1
        }
        return false
    }

    private static func isWholeTIFF(_ bytes: Reader, bigEndian: Bool) -> Bool {
        func number(_ at: Int, _ size: Int) -> Int { bigEndian ? bytes.big(at, size) : bytes.little(at, size) }
        let sizes = [1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4]
        let read: Set = [256, 257, 258, 259, 273, 277, 279, 324, 325, 330, 513, 514]
        var waiting = [(at: number(4, 4), isInner: false)]
        var seen = Set<Int>()
        while let (at, isInner) = waiting.popLast() {
            guard at != 0, seen.insert(at).inserted, seen.count <= 64 else { continue }
            guard at + 2 <= bytes.count else { return false }
            let count = number(at, 2)
            guard at + 6 + 12 * count <= bytes.count else { return false }
            var values: [Int: [Int]] = [:]
            for entry in stride(from: at + 2, to: at + 2 + 12 * count, by: 12) {
                guard let size = sizes[number(entry + 2, 2)] else { continue }
                let length = size * number(entry + 4, 4)
                let place = length <= 4 ? entry + 8 : number(entry + 8, 4)
                guard place + length <= bytes.count else { return false }
                let tag = number(entry, 2)
                guard read.contains(tag), size == 2 || size == 4 else { continue }
                values[tag] = stride(from: place, to: place + length, by: size).map { number($0, size) }
            }
            func first(_ tag: Int) -> Int { values[tag]?.first ?? 1 }
            let unpacked = first(259) == 1 ? nil : Double(first(256)) * Double(first(257)) * Double(first(258)) * Double(first(277)) / 8
            for (starts, lengths) in [(273, 279), (324, 325), (513, 514)] {
                for (start, length) in zip(values[starts] ?? [], values[lengths] ?? []) where length > 0 && start != 0xFFFF_FFFF {
                    guard start + (Double(length) == unpacked ? 1 : length) <= bytes.count else { return false }
                }
            }
            waiting += (values[330] ?? []).map { (at: $0, isInner: true) }
            if !isInner { waiting.append((at: number(at + 2 + 12 * count, 4), isInner: false)) }
        }
        return true
    }
}
