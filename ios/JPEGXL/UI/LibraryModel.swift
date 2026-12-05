// SPDX-License-Identifier: MIT
// What the screens read from the conversion queue: sizes in plain words, each photo's kind, the totals, thumbnails
// made by ImageIO, and the sample library that Debug builds open for simulator screenshots.
import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum JXLConvertMode: String, CaseIterable, Identifiable, Sendable {
    case exact
    case smaller

    var id: Self { self }

    var title: String {
        switch self {
        case .exact: return "Exact"
        case .smaller: return "Smaller"
        }
    }

    var symbol: String {
        switch self {
        case .exact: return "checkmark.seal"
        case .smaller: return "arrow.down.forward.and.arrow.up.backward"
        }
    }

    var detail: String {
        switch self {
        case .exact: return "Lossless, no pixels changed. JPEG files restore exactly."
        case .smaller: return "Looks the same and takes less space."
        }
    }
}

extension PlaceholderConvertViewModel {
    var mode: JXLConvertMode {
        exactLossless ? .exact : .smaller
    }

    func apply(_ mode: JXLConvertMode) {
        selectMode(mode, persist: false)
    }
}

enum JXLWords {
    static func bytes(_ count: Int) -> String {
        ByteCountFormatter.string(fromByteCount: Int64(count), countStyle: .file)
    }

    /// "−24%" for a smaller file, "+3%" for a larger one.
    static func change(from source: Int, to output: Int) -> String {
        guard source > 0 else { return "" }
        let percent = Int((Double(output - source) / Double(source) * 100).rounded())
        if percent < 0 { return "\u{2212}\(-percent)%" }
        return "+\(percent)%"
    }

    /// The name a person gave the photo, without its extension: IMG_4632 stays IMG_4632.
    static func name(_ filename: String) -> String {
        let base = (filename as NSString).deletingPathExtension
        return base.isEmpty ? filename : base
    }

    static func kind(_ filename: String) -> String {
        switch (filename as NSString).pathExtension.lowercased() {
        case "jpg", "jpeg": return "JPEG"
        case "png": return "PNG"
        case "heic", "heif": return "HEIC"
        case "dng": return "DNG"
        case "gif": return "GIF"
        case "tif", "tiff": return "TIFF"
        case "webp": return "WebP"
        case "exr": return "OpenEXR"
        case "hdr": return "Radiance HDR"
        case "jxl": return "JPEG XL"
        default: return (filename as NSString).pathExtension.uppercased()
        }
    }

    static func photos(_ count: Int) -> String {
        count == 1 ? "1 photo" : "\(count) photos"
    }

    static func qualityPresetName(for number: Int) -> String? {
        switch number {
        case 90: return "High"
        case 95: return "Very high"
        case 100: return "Lossless"
        default: return nil
        }
    }
}

struct JXLTotals: Equatable {
    var converted = 0
    var waiting = 0
    var sourceBytes = 0
    var outputBytes = 0
    var currentProgress = 0.0
    var allExact = true

    init(items: [JXLQueueItem]) {
        for item in items {
            switch item.state {
            case .completed:
                converted += 1
                sourceBytes += item.sourceBytes
                outputBytes += item.outputBytes ?? item.sourceBytes
                if item.options.fidelity != .exact { allExact = false }
            case .pending:
                waiting += 1
            case .running:
                waiting += 1
                currentProgress = item.progress
            case .failed, .canceled:
                break
            }
        }
    }

    var savedBytes: Int { max(0, sourceBytes - outputBytes) }
}

/// Thumbnails come from the original file through ImageIO, off the main thread, held in a small cache.
final class JXLThumbnails: @unchecked Sendable {
    static let shared = JXLThumbnails()
    private let cache = NSCache<NSString, UIImage>()

    func image(atPath path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) -> UIImage? {
        let cropPart = crop?.cacheKey ?? "full"
        let key = "\(path)#\(Int(maxPixel))#\(cropPart)" as NSString
        if let hit = cache.object(forKey: key) { return hit }

        let decodeMax = crop != nil ? max(maxPixel, 960) : maxPixel
        guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: decodeMax,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), options as CFDictionary) else { return nil }

        let finalImage: UIImage
        if let crop {
            finalImage = Self.renderCroppedPreview(cgImage: cgImage, crop: crop, maxPixel: maxPixel) ?? UIImage(cgImage: cgImage)
        } else {
            finalImage = UIImage(cgImage: cgImage)
        }
        cache.setObject(finalImage, forKey: key)
        return finalImage
    }

    func load(path: String, maxPixel: CGFloat, crop: JXLCropSpec? = nil) async -> UIImage? {
        await Task.detached(priority: .userInitiated) { [self] in
            image(atPath: path, maxPixel: maxPixel, crop: crop)
        }.value
    }

    private static func renderCroppedPreview(cgImage: CGImage, crop: JXLCropSpec, maxPixel: CGFloat) -> UIImage? {
        let imgW = Double(cgImage.width)
        let imgH = Double(cgImage.height)
        guard imgW > 0, imgH > 0 else { return nil }
        let box = JXLCropMath.denormalizeCrop(crop, width: imgW, height: imgH)
        let rawW = max(1.0, (box.hw * 2.0).rounded())
        let rawH = max(1.0, (box.hh * 2.0).rounded())
        let scale = min(1.0, Double(maxPixel) / max(rawW, rawH))
        let outW = max(1, Int((rawW * scale).rounded()))
        let outH = max(1, Int((rawH * scale).rounded()))
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: outW,
            height: outH,
            bitsPerComponent: 8,
            bytesPerRow: outW * 4,
            space: space,
            bitmapInfo: bmp.rawValue
        ) else { return nil }
        ctx.interpolationQuality = .high
        // Convert top-down crop math into CoreGraphics bottom-up coordinates
        ctx.translateBy(x: 0, y: CGFloat(outH))
        ctx.scaleBy(x: 1, y: -1)
        ctx.scaleBy(x: CGFloat(Double(outW) / (box.hw * 2.0)), y: CGFloat(Double(outH) / (box.hh * 2.0)))
        ctx.translateBy(x: CGFloat(box.hw - box.cx), y: CGFloat(box.hh - box.cy))
        ctx.rotate(by: CGFloat(Double(box.angle) * .pi / 180.0))
        ctx.translateBy(x: CGFloat(-imgW * 0.5), y: CGFloat(imgH * 0.5))
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: imgW, height: imgH))
        guard let outCG = ctx.makeImage() else { return nil }
        return UIImage(cgImage: outCG)
    }
}

/// The sample library: 24 Kodak photos carried only by Debug builds, converted for real so every size on screen is
/// measured. Release builds leave the folder out (EXCLUDED_SOURCE_FILE_NAMES in project.yml).
enum JXLSampleLibrary {
    static var isRequested: Bool {
        ProcessInfo.processInfo.arguments.contains("-JXLSampleLibrary")
    }

    static var showsConvertSheet: Bool {
        ProcessInfo.processInfo.arguments.contains("-JXLSampleConvertSheet")
    }

    static var showsLargePhotoConvertSheet: Bool {
        ProcessInfo.processInfo.arguments.contains("-JXLSampleLargePhoto")
    }

    /// All 24 by default. `-JXLSampleCount <n>` takes the first n, so a simulator run converts few enough to finish.
    static var sampleCount: Int {
        let arguments = ProcessInfo.processInfo.arguments
        if let at = arguments.firstIndex(of: "-JXLSampleCount"), at + 1 < arguments.count, let count = Int(arguments[at + 1]), count > 0 {
            return min(count, 24)
        }
        return 24
    }

    @MainActor
    static func openIfRequested(into convertVM: PlaceholderConvertViewModel) {
        #if DEBUG
        guard isRequested else { return }
        convertVM.resetToDefaults(persist: false)
        convertVM.apply(.exact)
        enqueueSamples(count: sampleCount, into: convertVM)
        #endif
    }

    @MainActor
    static func enqueueSamples(count: Int, into convertVM: PlaceholderConvertViewModel) {
        #if DEBUG
        guard let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = try? FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil)
        else { return }
        let already = Set(convertVM.queue.items.map(\.filename))
        let fresh = contents
            .filter { $0.pathExtension.uppercased() == "JPG" && !already.contains($0.lastPathComponent) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .prefix(max(1, min(count, 24)))
        guard !fresh.isEmpty, let imported = try? JXLFilesService.importSecurityScopedURLs(Array(fresh)) else { return }
        _ = convertVM.queue.enqueueFiles(imported, options: convertVM.currentOptions(), autoStart: true)
        #endif
    }

    #if DEBUG
    /// Builds a deterministic 12 MP (4,032 × 3,024 raw with EXIF Orientation 6 -> 3,024 × 4,032 oriented)
    /// Display P3 camera JPEG with EXIF date, camera model, and GPS tags for simulator UI tests.
    static func makeSampleLargePhotoURL() -> URL? {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.sample-large-12mp", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dst = dir.appendingPathComponent("IMG_4032.JPG", isDirectory: false)
        if FileManager.default.fileExists(atPath: dst.path),
           ((try? dst.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0) > 10_000 {
            return dst
        }

        let rawW = 4_032
        let rawH = 3_024
        let colorSpace = CGColorSpace(name: CGColorSpace.displayP3)
            ?? CGColorSpace(name: CGColorSpace.sRGB)
            ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: rawW,
            height: rawH,
            bitsPerComponent: 8,
            bytesPerRow: rawW * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo.rawValue
        ) else {
            return nil
        }

        let colors = [
            CGColor(colorSpace: colorSpace, components: [0.12, 0.34, 0.68, 1.0])!,
            CGColor(colorSpace: colorSpace, components: [0.92, 0.56, 0.28, 1.0])!,
            CGColor(colorSpace: colorSpace, components: [0.18, 0.22, 0.36, 1.0])!,
        ] as CFArray
        let locations: [CGFloat] = [0.0, 0.58, 1.0]
        if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: locations) {
            ctx.drawLinearGradient(
                grad,
                start: CGPoint(x: 0, y: CGFloat(rawH)),
                end: CGPoint(x: CGFloat(rawW), y: 0),
                options: []
            )
        }
        ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.98, 0.86, 0.42, 1.0])!)
        ctx.fillEllipse(in: CGRect(x: 2_560, y: 1_820, width: 620, height: 620))
        ctx.setFillColor(CGColor(colorSpace: colorSpace, components: [0.10, 0.14, 0.20, 1.0])!)
        ctx.fill(CGRect(x: 0, y: 0, width: rawW, height: 760))

        guard let cgImage = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(dst as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.86,
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFOrientation: 6,
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone 16",
                kCGImagePropertyTIFFDateTime: "2026:12:04 19:34:00",
            ],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: "2026:12:04 19:34:00",
            ],
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 31.9523,
                kCGImagePropertyGPSLatitudeRef: "S",
                kCGImagePropertyGPSLongitude: 115.8613,
                kCGImagePropertyGPSLongitudeRef: "E",
            ],
        ]
        CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return dst
    }
    #endif
}
