// SPDX-License-Identifier: MIT
import Compression
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum JXLCarriedMetadata {
    private static let layoutTags: Set<String> = [
        "Orientation", "PixelXDimension", "PixelYDimension", "ImageWidth", "ImageLength", "TileWidth", "TileLength",
        "XResolution", "YResolution", "ResolutionUnit", "BitsPerSample", "SamplesPerPixel", "Compression",
        "PhotometricInterpretation", "PlanarConfiguration", "YCbCrPositioning", "YCbCrSubSampling", "ColorSpace",
        "ComponentsConfiguration", "CompressedBitsPerPixel", "NativeDigest", "hasXMP",
    ]
    private static let pngTextKeys: [String] = [
        kCGImagePropertyPNGAuthor as String, kCGImagePropertyPNGComment as String, kCGImagePropertyPNGCopyright as String,
        kCGImagePropertyPNGCreationTime as String, kCGImagePropertyPNGDescription as String, kCGImagePropertyPNGDisclaimer as String,
        kCGImagePropertyPNGModificationTime as String, kCGImagePropertyPNGSoftware as String, kCGImagePropertyPNGSource as String,
        kCGImagePropertyPNGTitle as String, kCGImagePropertyPNGWarning as String,
    ]

    static func isWhole(of original: URL, in jxl: Data, exceptPlace: Bool) -> Bool {
        missing(of: original, in: jxl, exceptPlace: exceptPlace)?.isEmpty == true
    }

    static func missing(of original: URL, in jxl: Data, exceptPlace: Bool) -> [String]? {
        guard let source = CGImageSourceCreateWithURL(original as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              CGImageSourceGetCount(source) > 0 else { return nil }
        let before = tags(of: source).filter { path, _ in
            let tag = name(of: path)
            return !layoutTags.contains(tag) && !(exceptPlace && tag.hasPrefix("GPS"))
        }
        guard !before.isEmpty else { return [] }
        let after = titlePage(of: jxl).flatMap { CGImageSourceCreateWithData($0 as CFData, nil) }.map(tags(of:)) ?? [:]
        return before.filter { after[$0.key] != $0.value }.keys.sorted()
    }

    private static func name(of path: String) -> String {
        let last = path.split(separator: ":").last.map(String.init) ?? path
        return String(last.prefix { $0 != "[" })
    }

    private static func tags(of source: CGImageSource) -> [String: String] {
        let index = CGImageSourceGetPrimaryImageIndex(source)
        var found: [String: String] = [:]
        if let metadata = CGImageSourceCopyMetadataAtIndex(source, index, nil) {
            CGImageMetadataEnumerateTagsUsingBlock(
                metadata, nil, [kCGImageMetadataEnumerateRecursively: true] as CFDictionary
            ) { path, tag in
                if let value = CGImageMetadataTagCopyValue(tag) as? String { found[path as String] = value }
                return true
            }
        }
        let properties = CGImageSourceCopyPropertiesAtIndex(source, index, nil) as? [String: Any] ?? [:]
        for (group, value) in properties where group.hasPrefix("{Maker") {
            for key in ((value as? NSDictionary)?.allKeys ?? []) { found["\(group):\(key)"] = "" }
        }
        let png = properties[kCGImagePropertyPNGDictionary as String] as? [String: Any] ?? [:]
        for key in pngTextKeys {
            if let text = png[key] as? String { found["{PNG}:\(key)"] = text }
        }
        return found
    }

    private static func titlePage(of jxl: Data) -> Data? {
        var segments = Data()
        for (type, payload) in boxes(in: jxl) {
            let body: Data
            switch type {
            case "Exif":
                guard payload.count > 4 else { continue }
                let skip = payload.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
                guard payload.count > 4 + skip else { continue }
                body = Data("Exif\0\0".utf8) + payload.dropFirst(4 + skip)
            case "xml ":
                body = Data("http://ns.adobe.com/xap/1.0/\0".utf8) + payload
            default:
                continue
            }
            let length = body.count + 2
            guard length <= 0xFFFF else { return nil }
            segments += [0xFF, 0xE1, UInt8(length >> 8), UInt8(length & 0xFF)]
            segments += body
        }
        guard !segments.isEmpty, let blank = blankJPEG() else { return nil }
        return blank.prefix(2) + segments + blank.dropFirst(2)
    }

    private static func blankJPEG() -> Data? {
        guard let context = CGContext(
            data: nil, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
        ), let pixel = context.makeImage() else { return nil }
        let file = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(file, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, pixel, nil)
        guard CGImageDestinationFinalize(destination) else { return nil }
        let bytes = [UInt8](file as Data)
        var plain = Data(bytes.prefix(2))
        var at = 2
        while at + 4 <= bytes.count, bytes[at] == 0xFF, bytes[at + 1] != 0xDA {
            let end = at + 2 + ((Int(bytes[at + 2]) << 8) | Int(bytes[at + 3]))
            guard end <= bytes.count else { return nil }
            if bytes[at + 1] & 0xF0 != 0xE0 { plain += bytes[at..<end] }
            at = end
        }
        return plain + bytes[at...]
    }

    private static func unpacked(_ packed: Data) -> Data? {
        var at = 0
        var whole = Data()
        do {
            let filter = try InputFilter(.decompress, using: .brotli) { (length: Int) -> Data? in
                let part = packed.dropFirst(at).prefix(length)
                at += part.count
                return part.isEmpty ? nil : Data(part)
            }
            while let part = try filter.readData(ofLength: 65_536), !part.isEmpty {
                whole += part
                guard whole.count <= 16_777_216 else { return nil }
            }
        } catch {
            Log.engine.dropped("a packed part of a JPEG XL did not open", error)
            return nil
        }
        return whole
    }

    private static func boxes(in file: Data) -> [(type: String, payload: Data)] {
        var found: [(type: String, payload: Data)] = []
        var rest = file[...]
        while rest.count >= 8 {
            var size = rest.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
            let type = String(decoding: rest.dropFirst(4).prefix(4), as: UTF8.self)
            var header = 8
            if size == 1 {
                guard rest.count >= 16, rest[rest.startIndex + 8] < 0x40 else { break }
                size = rest.dropFirst(8).prefix(8).reduce(0) { ($0 << 8) | Int($1) }
                header = 16
            } else if size == 0 {
                size = rest.count
            }
            guard size >= header, size <= rest.count else { break }
            let payload = Data(rest.prefix(size).dropFirst(header))
            if type == "brob", payload.count > 4 {
                if let whole = unpacked(Data(payload.dropFirst(4))) {
                    found.append((type: String(decoding: payload.prefix(4), as: UTF8.self), payload: whole))
                }
            } else {
                found.append((type: type, payload: payload))
            }
            rest = rest.dropFirst(size)
        }
        return found
    }
}
