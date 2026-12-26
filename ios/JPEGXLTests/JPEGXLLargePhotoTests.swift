// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

final class JPEGXLLargePhotoTests: XCTestCase {
    private var tempDir: URL!
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-large-photo-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        suiteName = "app.jpegxl.largephoto.\(UUID().uuidString.lowercased())"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDownWithError() throws {
        if let suiteName {
            defaults?.removePersistentDomain(forName: suiteName)
        }
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
    }

    func testSizeThresholdRecommendedSizeAndSheetCopyMatchWebConverter() {
        XCTAssertFalse(JXLLargePhotoRule.isLargePhoto(width: 2_500, height: 2_000))
        XCTAssertFalse(JXLLargePhotoRule.isLargePhoto(width: 768, height: 512))
        XCTAssertTrue(JXLLargePhotoRule.isLargePhoto(width: 2_501, height: 2_000))
        XCTAssertTrue(JXLLargePhotoRule.isLargePhoto(width: 3_024, height: 4_032))

        let small = JXLLargePhotoRule.recommendedSize(width: 1_600, height: 1_200)
        XCTAssertEqual(small.width, 1_600)
        XCTAssertEqual(small.height, 1_200)

        let portrait = JXLLargePhotoRule.recommendedSize(width: 3_024, height: 4_032)
        XCTAssertEqual(portrait.width, 1_536)
        XCTAssertEqual(portrait.height, 2_048)

        let landscape = JXLLargePhotoRule.recommendedSize(width: 3_000, height: 2_000)
        XCTAssertEqual(landscape.width, 2_048)
        XCTAssertEqual(landscape.height, 1_365)

        let singleCopy = JXLLargePhotoRule.sheetCopy(for: [
            JXLLargePhotoCandidate(id: "1", width: 3_024, height: 4_032),
        ])
        XCTAssertEqual(singleCopy?.title, "Large image")
        XCTAssertEqual(singleCopy?.sizeLine, "Image size: 3,024 \u{00D7} 4,032 px")
        XCTAssertEqual(singleCopy?.recommendedLine, "Recommended size: 1,536 \u{00D7} 2,048 px")
        XCTAssertEqual(singleCopy?.toggleLabel, "Downsize large images")
        XCTAssertEqual(singleCopy?.continueLabel, "Continue")

        let uniformCopy = JXLLargePhotoRule.sheetCopy(for: [
            JXLLargePhotoCandidate(id: "1", width: 3_024, height: 4_032),
            JXLLargePhotoCandidate(id: "2", width: 3_024, height: 4_032),
        ])
        XCTAssertEqual(uniformCopy?.title, "Large images")
        XCTAssertEqual(uniformCopy?.sizeLine, "2 images \u{00B7} 3,024 \u{00D7} 4,032 px")
        XCTAssertEqual(uniformCopy?.recommendedLine, "Recommended size: 1,536 \u{00D7} 2,048 px")

        let mixedCopy = JXLLargePhotoRule.sheetCopy(for: [
            JXLLargePhotoCandidate(id: "1", width: 3_000, height: 2_000),
            JXLLargePhotoCandidate(id: "2", width: 3_024, height: 4_032),
        ])
        XCTAssertEqual(mixedCopy?.title, "Large images")
        XCTAssertEqual(mixedCopy?.sizeLine, "2 large images \u{00B7} up to 3,024 \u{00D7} 4,032 px")
        XCTAssertEqual(mixedCopy?.recommendedLine, "Recommended size: 2,048 px on the longer side (1,536 \u{00D7} 2,048 px)")
    }

    @MainActor
    func testLargePhotoPromptPersistenceCancelExactBypassAndMixedBatchSizing() throws {
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-large"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)

        XCTAssertTrue(vm.downsizeLargeImages, "Downsize large images must default to On")

        let smallURL = tempDir.appendingPathComponent("small.jpg")
        let largeURL = tempDir.appendingPathComponent("large-12mp.jpg")
        try Self.writeOrientedJPEG(to: smallURL, rawWidth: 1_600, rawHeight: 1_200, orientation: 1)
        try Self.writeOrientedJPEG(to: largeURL, rawWidth: 4_032, rawHeight: 3_024, orientation: 6)

        let inspected = try XCTUnwrap(JXLLargePhotoRule.inspectLargePhoto(at: largeURL))
        XCTAssertEqual(inspected.width, 3_024)
        XCTAssertEqual(inspected.height, 4_032)
        XCTAssertNil(JXLLargePhotoRule.inspectLargePhoto(at: smallURL))

        let importedForCancel = try JXLFilesService.importSecurityScopedURLs([largeURL])
        let cancelStagingDir = importedForCancel[0].stagedURL.deletingLastPathComponent()
        XCTAssertTrue(vm.submitImportedFiles(importedForCancel, ephemeralDirectories: [cancelStagingDir], autoStart: false))
        XCTAssertNotNil(vm.pendingLargePhotoPrompt)
        vm.cancelPendingLargePhotoPrompt()
        XCTAssertNil(vm.pendingLargePhotoPrompt)
        XCTAssertTrue(queue.items.isEmpty, "Dismissing the large-photo sheet must cancel without enqueuing")
        XCTAssertFalse(FileManager.default.fileExists(atPath: cancelStagingDir.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: largeURL.path), "Original user file stays untouched")

        let mixedImported = try JXLFilesService.importSecurityScopedURLs([smallURL, largeURL])
        XCTAssertTrue(vm.submitImportedFiles(mixedImported, autoStart: false))
        XCTAssertEqual(vm.pendingLargePhotoPrompt?.candidates.count, 1)
        vm.confirmPendingLargePhotoPrompt(downsize: true)
        XCTAssertEqual(queue.items.count, 2)
        XCTAssertNil(queue.items[0].options.longerSide, "<= 5 MP photo must not be touched")
        XCTAssertEqual(queue.items[1].options.longerSide, 2_048, "> 5 MP photo receives 2,048 px longer side")

        queue.stop()
        let importedOff = try JXLFilesService.importSecurityScopedURLs([largeURL])
        XCTAssertTrue(vm.submitImportedFiles(importedOff, autoStart: false))
        vm.confirmPendingLargePhotoPrompt(downsize: false)
        XCTAssertFalse(vm.downsizeLargeImages)
        XCTAssertNil(queue.items.last?.options.longerSide)

        let relaunched = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertFalse(relaunched.downsizeLargeImages, "Downsize switch state must persist across launches")

        relaunched.setLongerSide(.px1280)
        relaunched.selectMode(.exact)
        XCTAssertNil(relaunched.currentOptions().longerSide, "Exact never downsizes")
        let importedExact = try JXLFilesService.importSecurityScopedURLs([largeURL])
        XCTAssertFalse(relaunched.submitImportedFiles(importedExact, autoStart: false), "Exact mode never shows large-photo sheet")
        XCTAssertNil(queue.items.last?.options.longerSide)
    }

    @MainActor
    func testASecondBatchOfLargePhotosWaitsBehindTheFirst() throws {
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-two-batches"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        func submit(_ name: String) throws -> URL {
            let url = tempDir.appendingPathComponent("\(name).jpg")
            try Self.writeOrientedJPEG(to: url, rawWidth: 4_032, rawHeight: 3_024, orientation: 1)
            let imported = try JXLFilesService.importSecurityScopedURLs([url])
            XCTAssertTrue(vm.submitImportedFiles(imported, autoStart: false))
            return imported[0].stagedURL
        }
        _ = try submit("first")
        let asked = vm.pendingLargePhotoPrompt?.id
        let second = try submit("second")
        _ = try submit("third")
        XCTAssertEqual(vm.pendingLargePhotoPrompt?.id, asked, "The question on the screen stays")

        vm.confirmPendingLargePhotoPrompt(downsize: true)
        XCTAssertEqual(queue.items.map(\.filename), ["first.jpg"])
        XCTAssertNotNil(vm.pendingLargePhotoPrompt)
        XCTAssertNotEqual(vm.pendingLargePhotoPrompt?.id, asked)

        vm.pendingLargePhotoPrompt = nil
        vm.cancelPendingLargePhotoPrompt()
        XCTAssertFalse(FileManager.default.fileExists(atPath: second.path))
        XCTAssertNotNil(vm.pendingLargePhotoPrompt)

        vm.confirmPendingLargePhotoPrompt(downsize: false)
        XCTAssertEqual(queue.items.map(\.filename), ["first.jpg", "third.jpg"])
        XCTAssertEqual(queue.items.map(\.options.longerSide), [2_048, nil])
        XCTAssertNil(vm.pendingLargePhotoPrompt)
    }

    func testEngineDownsizesLargeRgbaPngTo2048PreservingStraightAlpha() async throws {
        let pngData = try Self.makeLargeAlphaPNG(width: 3_000, height: 2_000)
        let engine = JXLEngine()
        let encoded = try await engine.encode(
            pngData,
            fileName: "cutout-6mp.png",
            options: JXLEncodeOptions(
                fidelity: .lossy(quality: 90),
                effort: 3,
                preserveMetadata: true,
                allowWebGPU: false,
                longerSide: 2_048
            ),
            onProgress: nil
        )
        XCTAssertEqual(encoded.width, 2_048)
        XCTAssertEqual(encoded.height, 1_365)

        let header = try await engine.inspect(encoded.bytes)
        XCTAssertEqual(header.width, 2_048)
        XCTAssertEqual(header.height, 1_365)
        XCTAssertTrue(header.hasAlpha)

        let decoded = try await engine.decode(encoded.bytes)
        XCTAssertEqual(decoded.width, 2_048)
        XCTAssertEqual(decoded.height, 1_365)
        let topAlpha = decoded.rgbaBytes[(80 * 2_048 + 1_024) * 4 + 3]
        let midAlpha = decoded.rgbaBytes[(680 * 2_048 + 1_024) * 4 + 3]
        let botAlpha = decoded.rgbaBytes[(1_250 * 2_048 + 1_024) * 4 + 3]
        XCTAssertEqual(topAlpha, 0)
        XCTAssertTrue((118...138).contains(midAlpha), "Expected straight semi-transparent alpha ~128, got \(midAlpha)")
        XCTAssertEqual(botAlpha, 255)
    }


    private static func writeOrientedJPEG(to url: URL, rawWidth: Int, rawHeight: Int, orientation: Int) throws {
        let space = CGColorSpace(name: CGColorSpace.displayP3) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: rawWidth,
            height: rawHeight,
            bitsPerComponent: 8,
            bytesPerRow: rawWidth * 4,
            space: space,
            bitmapInfo: bmp.rawValue
        ) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not allocate test context.")
        }
        ctx.setFillColor(CGColor(colorSpace: space, components: [0.22, 0.48, 0.82, 1.0])!)
        ctx.fill(CGRect(x: 0, y: 0, width: rawWidth, height: rawHeight))
        guard let cg = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.82,
            kCGImagePropertyOrientation: orientation,
            kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFOrientation: orientation],
        ]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
    }

    private static func makeLargeAlphaPNG(width: Int, height: Int) throws -> Data {
        var rgba = [UInt8](repeating: 0, count: width * height * 4)
        for y in 0..<height {
            let a: UInt8 = y < height / 3 ? 0 : (y < (2 * height) / 3 ? 128 : 255)
            let rowBase = y * width * 4
            for x in 0..<width {
                let p = rowBase + x * 4
                if a > 0 {
                    rgba[p] = 64
                    rgba[p + 1] = UInt8((x * 200) / width)
                    rgba[p + 2] = 196
                    rgba[p + 3] = a
                }
            }
        }
        let srgb = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue).union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(rgba) as CFData),
              let cg = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: width * 4,
                  space: srgb,
                  bitmapInfo: bmp,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: false,
                  intent: .defaultIntent
              ) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not build > 5 MP RGBA CGImage.")
        }
        let out = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(out, UTType.png.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create PNG destination.")
        }
        CGImageDestinationAddImage(dest, cg, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return out as Data
    }
}
