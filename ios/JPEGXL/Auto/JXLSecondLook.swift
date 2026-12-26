// SPDX-License-Identifier: MIT
import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers

enum JXLSecondLook {
    static func limit(for picture: UIImage) -> Double {
        max(picture.size.width, picture.size.height) * picture.scale < 2_000 ? 11 : 5
    }

    static let witnessLimit = 22.0

    static func looksTheSame(original: URL, stored: Data) -> Bool {
        let whole = UIImage(contentsOfFile: original.path)
        guard let apart = apart(original: original, stored: stored) else {
            jxlEngineLog.notice("second look: nothing to compare, \(told(whole), privacy: .public) and \(told(UIImage(data: stored)), privacy: .public)")
            return false
        }
        let allowed = whole.map { Self.limit(for: $0) } ?? 5
        jxlEngineLog.notice("second look: \(apart, privacy: .public) apart, \(allowed, privacy: .public) allowed, \(told(whole), privacy: .public) and \(told(UIImage(data: stored)), privacy: .public)")
        return apart <= allowed
    }

    static func apart(original: URL, stored: Data) -> Double? {
        if JXLDNGConverter.isJXLEncodedDNG(stored) {
            return worst(developed(CIRAWFilter(imageURL: original)), developed(CIRAWFilter(imageData: stored, identifierHint: "com.adobe.raw-image")), side: 256)
        }
        guard let whole = UIImage(contentsOfFile: original.path), let new = UIImage(data: stored), pixels(whole) == pixels(new) else { return nil }
        return worst(whole, new, side: min(256, max(8, Int(pixels(whole).max() ?? 0) / 2)))
    }

    private static func told(_ picture: UIImage?) -> String {
        guard let picture else { return "no picture" }
        let image = picture.preparingForDisplay()?.cgImage ?? picture.cgImage
        let colors = image?.colorSpace?.name.map { $0 as String } ?? "no name"
        return "\(pixels(picture)) turned \(picture.imageOrientation.rawValue), \(image?.bitsPerComponent ?? 0) bits, \(colors)"
    }

    private static func pixels(_ picture: UIImage) -> [CGFloat] {
        [picture.size.width, picture.size.height].map { ($0 * picture.scale).rounded() }
    }

    static func agrees(_ witness: UIImage?, _ new: UIImage?) -> Bool? {
        guard let witness, let grid = cells(witness, side: 128), let low = grid.values.min(), let high = grid.values.max(), high - low >= 12 else { return nil }
        let apart = worst(witness, new, side: 128)
        jxlEngineLog.notice("second look: \(apart ?? -1, privacy: .public) from the picture nobody converted, \(witnessLimit, privacy: .public) allowed")
        return apart.map { $0 <= witnessLimit }
    }

    static func tellOriginal(_ original: URL, beside inside: UIImage?) {
        guard let inside, let bytes = Log.io.catching("read original for its own small picture", { try Data(contentsOf: original, options: .mappedIfSafe) }) else { return }
        let apart = worst(inside, smallPicture(of: bytes), side: 128)
        jxlEngineLog.notice("second look: the original itself is \(apart ?? -1, privacy: .public) from the picture inside it")
    }

    static func embeddedPicture(in file: URL) -> UIImage? {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, nil),
              let type = CGImageSourceGetType(source).flatMap({ UTType($0 as String) }), type.conforms(to: .heic) || type.conforms(to: .heif) else { return nil }
        let options = [kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceShouldCache: false] as CFDictionary
        return CGImageSourceCreateThumbnailAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), options).map { UIImage(cgImage: $0) }
    }

    static func smallPicture(of stored: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(stored as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 256, kCGImageSourceShouldCache: false,
        ] as CFDictionary).map { UIImage(cgImage: $0) }
    }

    private static func developed(_ raw: CIRAWFilter?) -> UIImage? {
        guard let raw else { return nil }
        raw.scaleFactor = 0.125
        return raw.outputImage.flatMap { CIContext().createCGImage($0, from: $0.extent) }.map { UIImage(cgImage: $0) }
    }

    static func worst(_ one: UIImage?, _ other: UIImage?, side: Int) -> Double? {
        guard let one, let other, one.size.height > 0, other.size.width > 0,
              abs(one.size.width * other.size.height / (one.size.height * other.size.width) - 1) < 0.03,
              let a = cells(one, side: side), let b = cells(other, side: side, like: a) else { return nil }
        var worst = 0.0
        for spot in stride(from: 0, to: a.values.count, by: 3) {
            var sum = 0.0
            for color in spot..<(spot + 3) { sum += abs(a.values[color] - b.values[color]) }
            worst = max(worst, sum / 3)
        }
        return worst
    }

    private struct Grid {
        let across: Int, down: Int, values: [Double]
    }

    private static func cells(_ picture: UIImage, side: Int, like: Grid? = nil) -> Grid? {
        guard let image = picture.preparingForDisplay() else { return nil }
        let scale = Double(side) / Double(max(image.size.width, image.size.height)) / 4
        let across = like?.across ?? max(1, Int((Double(image.size.width) * scale).rounded()))
        let down = like?.down ?? max(1, Int((Double(image.size.height) * scale).rounded()))
        let (width, height) = (across * 4, down * 4)
        var bytes = [UInt8](repeating: 0, count: width * height * 4)
        let isDrawn = bytes.withUnsafeMutableBytes { raw -> Bool in
            guard let space = CGColorSpace(name: CGColorSpace.sRGB), let context = CGContext(
                data: raw.baseAddress, width: width, height: height, bitsPerComponent: 8, bytesPerRow: width * 4,
                space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue
            ) else { return false }
            context.interpolationQuality = .high
            UIGraphicsPushContext(context)
            defer { UIGraphicsPopContext() }
            image.draw(in: CGRect(x: 0, y: 0, width: width, height: height))
            return true
        }
        guard isDrawn else { return nil }
        var sums = [Double](repeating: 0, count: across * down * 3)
        for y in 0..<height {
            for x in 0..<width {
                for color in 0..<3 { sums[(y / 4 * across + x / 4) * 3 + color] += Double(bytes[(y * width + x) * 4 + color]) / 16 }
            }
        }
        return Grid(across: across, down: down, values: sums)
    }
}
