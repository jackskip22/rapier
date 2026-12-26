// SPDX-License-Identifier: MIT
import Foundation

enum JXLHEICExif {
    static func tiff(in file: Data) -> Data? {
        let bytes = Reader(data: file)
        guard let meta = bytes.boxes(in: 0..<file.count).first(where: { $0.type == "meta" }), meta.body.count > 4 else { return nil }
        let inside = bytes.boxes(in: meta.body.lowerBound + 4..<meta.body.upperBound)
        guard let items = inside.first(where: { $0.type == "iinf" })?.body,
              let places = inside.first(where: { $0.type == "iloc" })?.body,
              let item = exifItem(bytes, items),
              let block = content(of: item, bytes, places),
              block.count > 4 else { return nil }
        let skip = block.prefix(4).reduce(0) { $0 << 8 | Int($1) }
        guard block.count > 4 + skip else { return nil }
        let tiff = Data(block.dropFirst(4 + skip))
        return JXLSignature.isTIFF(tiff) ? tiff : nil
    }

    private static func exifItem(_ bytes: Reader, _ items: Range<Int>) -> Int? {
        guard let version = bytes.number(at: items.lowerBound, 1) else { return nil }
        let first = items.lowerBound + 4 + (version == 0 ? 2 : 4)
        guard first <= items.upperBound else { return nil }
        for entry in bytes.boxes(in: first..<items.upperBound) where entry.type == "infe" {
            guard let version = bytes.number(at: entry.body.lowerBound, 1), version >= 2 else { continue }
            let size = version == 2 ? 2 : 4
            guard let identifier = bytes.number(at: entry.body.lowerBound + 4, size),
                  bytes.text(at: entry.body.lowerBound + 4 + size + 2) == "Exif" else { continue }
            return identifier
        }
        return nil
    }

    private static func content(of item: Int, _ bytes: Reader, _ places: Range<Int>) -> Data? {
        var at = places.lowerBound
        func next(_ size: Int) -> Int? {
            defer { at += size }
            return size == 0 ? 0 : at + size <= places.upperBound ? bytes.number(at: at, size) : nil
        }
        guard let version = next(1), version <= 2, next(3) != nil, let sizes = next(1), let moreSizes = next(1),
              let count = next(version < 2 ? 2 : 4) else { return nil }
        let (offsetSize, lengthSize, baseSize) = (sizes >> 4, sizes & 15, moreSizes >> 4)
        let indexSize = version == 0 ? 0 : moreSizes & 15
        guard [offsetSize, lengthSize, baseSize, indexSize].allSatisfy({ [0, 4, 8].contains($0) }) else { return nil }
        for _ in 0..<count {
            guard let identifier = next(version < 2 ? 2 : 4), let method = next(version == 0 ? 0 : 2), next(2) != nil,
                  let base = next(baseSize), let extents = next(2) else { return nil }
            var found = Data()
            for _ in 0..<extents {
                guard next(indexSize) != nil, let offset = next(offsetSize), let length = next(lengthSize) else { return nil }
                guard identifier == item else { continue }
                guard method & 15 == 0, let part = bytes.part(at: base, plus: offset, length) else { return nil }
                found += part
            }
            if identifier == item { return found }
        }
        return nil
    }

    private struct Reader {
        let data: Data

        func number(at offset: Int, _ size: Int) -> Int? {
            guard offset >= 0, offset <= data.count - size else { return nil }
            let value = data[data.startIndex + offset..<data.startIndex + offset + size].reduce(UInt64(0)) { $0 << 8 | UInt64($1) }
            return Int(exactly: value)
        }

        func text(at offset: Int) -> String? {
            guard offset >= 0, offset <= data.count - 4 else { return nil }
            return String(decoding: data[data.startIndex + offset..<data.startIndex + offset + 4], as: UTF8.self)
        }

        func part(at base: Int, plus offset: Int, _ length: Int) -> Data? {
            let (start, tooFar) = base.addingReportingOverflow(offset)
            guard !tooFar, length > 0, length <= 1 << 20, start >= 0, start <= data.count - length else { return nil }
            return Data(data[data.startIndex + start..<data.startIndex + start + length])
        }

        func boxes(in range: Range<Int>) -> [(type: String, body: Range<Int>)] {
            var found: [(type: String, body: Range<Int>)] = []
            var at = range.lowerBound
            while at <= range.upperBound - 8, let short = number(at: at, 4), let type = text(at: at + 4) {
                var header = 8
                var size = short
                if short == 1 {
                    guard let long = number(at: at + 8, 8) else { break }
                    (header, size) = (16, long)
                } else if short == 0 {
                    size = range.upperBound - at
                }
                guard size >= header, size <= range.upperBound - at else { break }
                found.append((type: type, body: at + header..<at + size))
                at += size
            }
            return found
        }
    }
}
