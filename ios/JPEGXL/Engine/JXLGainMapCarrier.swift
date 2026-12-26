// SPDX-License-Identifier: MIT
import CoreGraphics
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers

enum JXLGainMapCarrier {
    static func headroom(makerNote33: Double, makerNote48: Double) -> Double {
        let stops: Double
        if makerNote33 < 1 {
            stops = makerNote48 <= 0.01 ? -20 * makerNote48 + 1.8 : -0.101 * makerNote48 + 1.601
        } else {
            stops = makerNote48 <= 0.01 ? -70 * makerNote48 + 3 : -0.303 * makerNote48 + 2.303
        }
        return pow(2, max(stops, 0))
    }

    static func levels(headroom: Double) -> [UInt8] {
        (0...255).map { level in
            let coded = Double(level) / 255
            let linear = coded < 0.081 ? coded / 4.5 : pow((coded + 0.099) / 1.099, 1 / 0.45)
            return UInt8((255 * log2(1 + (headroom - 1) * linear) / log2(headroom)).rounded())
        }
    }

    static func jpeg(from source: CGImageSource, index: Int, properties: [CFString: Any], orientation: UInt32) -> Data? {
        guard let info = CGImageSourceCopyAuxiliaryDataInfoAtIndex(source, index, kCGImageAuxiliaryDataTypeHDRGainMap) as? [CFString: Any],
              let map = info[kCGImageAuxiliaryDataInfoData] as? Data,
              let shape = info[kCGImageAuxiliaryDataInfoDataDescription] as? [CFString: Any],
              let width = shape[kCGImagePropertyWidth] as? Int, width > 0,
              let height = shape[kCGImagePropertyHeight] as? Int, height > 0,
              let rowBytes = shape[kCGImagePropertyBytesPerRow] as? Int, rowBytes >= width,
              (shape[kCGImagePropertyPixelFormat] as? NSNumber)?.uint32Value == kCVPixelFormatType_OneComponent8,
              map.count >= rowBytes * (height - 1) + width,
              let headroom = Self.writtenHeadroom(info) ?? Self.headroom(properties), headroom > 1, headroom.isFinite else { return nil }

        let levels = Self.levels(headroom: headroom)
        guard let upright = gray(Data(map.map { levels[Int($0)] }), width: width, height: height, rowBytes: rowBytes),
              let turned = turn(upright, orientation: orientation),
              let gainPixels = encode(turned),
              let front = gray(
                  Data(repeating: 128, count: turned.width * turned.height), width: turned.width, height: turned.height, rowBytes: turned.width
              ).flatMap(encode) else { return nil }

        let stops = String(format: "%.6f", locale: Locale(identifier: "en_US_POSIX"), log2(headroom))
        let gain = insert(into: gainPixels, xmp(
            " hdrgm:Version=\"1.0\" hdrgm:GainMapMin=\"0\" hdrgm:GainMapMax=\"\(stops)\" hdrgm:Gamma=\"1\" hdrgm:OffsetSDR=\"0\""
                + " hdrgm:OffsetHDR=\"0\" hdrgm:HDRCapacityMin=\"0\" hdrgm:HDRCapacityMax=\"\(stops)\" hdrgm:BaseRenditionIsHDR=\"False\""
        ))
        let directory = xmp(
            " xmlns:Container=\"http://ns.google.com/photos/1.0/container/\" xmlns:Item=\"http://ns.google.com/photos/1.0/container/item/\" hdrgm:Version=\"1.0\"",
            "<Container:Directory><rdf:Seq><rdf:li rdf:parseType=\"Resource\"><Container:Item Item:Semantic=\"Primary\" Item:Mime=\"image/jpeg\"/></rdf:li>"
                + "<rdf:li rdf:parseType=\"Resource\"><Container:Item Item:Semantic=\"GainMap\" Item:Mime=\"image/jpeg\" Item:Length=\"\(gain.count)\"/></rdf:li></rdf:Seq></Container:Directory>"
        )
        let frontSize = front.count + directory.count + mpf(frontSize: 0, gainSize: 0, gainAt: 0).count
        let offsets = mpf(frontSize: frontSize, gainSize: gain.count, gainAt: frontSize - (2 + directory.count + 8))
        return insert(into: front, directory + offsets) + gain
    }

    private static func writtenHeadroom(_ info: [CFString: Any]) -> Double? {
        guard let value = info[kCGImageAuxiliaryDataInfoMetadata], CFGetTypeID(value as CFTypeRef) == CGImageMetadataGetTypeID() else { return nil }
        let metadata = value as! CGImageMetadata
        return (CGImageMetadataCopyStringValueWithPath(metadata, nil, "HDRGainMap:HDRGainMapHeadroom" as CFString) as String?).flatMap(Double.init)
    }

    private static func headroom(_ properties: [CFString: Any]) -> Double? {
        guard let maker = properties[kCGImagePropertyMakerAppleDictionary] as? [String: Any],
              let note33 = (maker["33"] as? NSNumber)?.doubleValue,
              let note48 = (maker["48"] as? NSNumber)?.doubleValue else { return nil }
        return headroom(makerNote33: note33, makerNote48: note48)
    }

    private static func gray(_ pixels: Data, width: Int, height: Int, rowBytes: Int) -> CGImage? {
        CGDataProvider(data: pixels as CFData).flatMap {
            CGImage(
                width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 8, bytesPerRow: rowBytes,
                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
                provider: $0, decode: nil, shouldInterpolate: false, intent: .defaultIntent
            )
        }
    }

    private static func turn(_ image: CGImage, orientation: UInt32) -> CGImage? {
        guard orientation > 1 else { return image }
        let swaps = JXLImageAdmission.swapsDimensions(orientation: orientation)
        let (width, height) = swaps ? (image.height, image.width) : (image.width, image.height)
        guard let context = CGContext(
            data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue
        ) else { return nil }
        context.interpolationQuality = .none
        JXLImageAdmission.applyOrientationTransform(to: context, orientation: orientation, width: width, height: height)
        context.draw(image, in: CGRect(x: 0, y: 0, width: image.width, height: image.height))
        return context.makeImage()
    }

    private static func encode(_ image: CGImage) -> Data? {
        let data = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
        return CGImageDestinationFinalize(destination) ? data as Data : nil
    }

    private static func segment(_ marker: UInt8, _ body: Data) -> Data {
        let size = body.count + 2
        return Data([0xFF, marker, UInt8(size >> 8), UInt8(size & 255)]) + body
    }

    private static func insert(into jpeg: Data, _ segments: Data) -> Data {
        jpeg.prefix(2) + segments + jpeg.dropFirst(2)
    }

    private static func xmp(_ attributes: String, _ inner: String = "") -> Data {
        let end = inner.isEmpty ? "/>" : ">\(inner)</rdf:Description>"
        return segment(0xE1, Data((
            "http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">"
                + "<rdf:Description rdf:about=\"\" xmlns:hdrgm=\"http://ns.adobe.com/hdr-gain-map/1.0/\"\(attributes)\(end)</rdf:RDF></x:xmpmeta>"
        ).utf8))
    }

    private static func mpf(frontSize: Int, gainSize: Int, gainAt: Int) -> Data {
        var body = Data("MPF\0".utf8)
        func put16(_ value: Int) { body.append(contentsOf: [UInt8(value >> 8 & 255), UInt8(value & 255)]) }
        func put32(_ value: Int) { put16(value >> 16 & 0xFFFF); put16(value & 0xFFFF) }
        body.append(contentsOf: [0x4D, 0x4D, 0, 0x2A])
        put32(8)
        put16(3)
        for (tag, type, count, value) in [(0xB000, 7, 4, 0x3031_3030), (0xB001, 4, 1, 2), (0xB002, 7, 32, 50)] {
            put16(tag); put16(type); put32(count); put32(value)
        }
        put32(0)
        for (attributes, size, offset) in [(0x030000, frontSize, 0), (0, gainSize, gainAt)] {
            put32(attributes); put32(size); put32(offset); put32(0)
        }
        return segment(0xE2, body)
    }
}
