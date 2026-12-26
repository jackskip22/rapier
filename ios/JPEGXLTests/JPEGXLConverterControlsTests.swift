// SPDX-License-Identifier: MIT
import AppIntents
import CoreGraphics
import Foundation
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

final class JPEGXLConverterControlsTests: XCTestCase {
    private var tempDir: URL!
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-controls-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        suiteName = "app.jpegxl.tests.\(UUID().uuidString.lowercased())"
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

    @MainActor
    func testDefaultOptionsRemainAutomaticSmallerQuality90Effort7() {
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-default"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)

        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityNumber, 90)
        XCTAssertEqual(vm.effort, 7)
        XCTAssertFalse(vm.sizeLimitEnabled)
        XCTAssertEqual(vm.sizeLimitChoice, .kb500)
        XCTAssertEqual(vm.longerSide, .original)
        XCTAssertFalse(vm.removeLocation)
        XCTAssertFalse(vm.progressive)
        XCTAssertNil(vm.advancedSummary)

        let opts = vm.currentOptions()
        XCTAssertEqual(opts.fidelity, .lossy(quality: 90))
        XCTAssertEqual(opts.effort, 7)
        XCTAssertNil(opts.maxBytes)
        XCTAssertNil(opts.longerSide)
        XCTAssertFalse(opts.removeLocation)
        XCTAssertFalse(opts.progressive)
        XCTAssertTrue(opts.preserveMetadata)
        XCTAssertTrue(opts.compareCarriedJPEG)
    }

    @MainActor
    func testExactAndSmallerSyncWithQualityChoiceAndMigrateStoredNumbersAcrossLaunches() {
        XCTAssertEqual(JXLQualityChoice.allCases.map(\.label), ["High", "Very high", "Lossless"])
        XCTAssertEqual(JXLQualityChoice.allCases.map(\.rawValue), [90, 95, 100])
        for raw in 1...92 {
            XCTAssertEqual(JXLQualityChoice.nearest(to: raw), .high)
        }
        for raw in 93...97 {
            XCTAssertEqual(JXLQualityChoice.nearest(to: raw), .veryHigh)
        }
        for raw in 98...100 {
            XCTAssertEqual(JXLQualityChoice.nearest(to: raw), .lossless)
        }

        defaults.set(82, forKey: "jxlQuality")
        defaults.set(82, forKey: "jxlSmallerQuality")
        let migratedLow = JXLConverterPreferences.load(from: defaults)
        XCTAssertEqual(migratedLow.qualityChoice, .high)
        XCTAssertEqual(migratedLow.qualityNumber, 90)
        XCTAssertEqual(defaults.integer(forKey: "jxlQuality"), 90)

        defaults.set(94, forKey: "jxlQuality")
        defaults.set(94, forKey: "jxlSmallerQuality")
        let migratedMid = JXLConverterPreferences.load(from: defaults)
        XCTAssertEqual(migratedMid.qualityChoice, .veryHigh)
        XCTAssertEqual(migratedMid.qualityNumber, 95)
        XCTAssertEqual(defaults.integer(forKey: "jxlQuality"), 95)

        defaults.set(99, forKey: "jxlQuality")
        defaults.set(94, forKey: "jxlSmallerQuality")
        let migratedTop = JXLConverterPreferences.load(from: defaults)
        XCTAssertEqual(migratedTop.qualityChoice, .lossless)
        XCTAssertEqual(migratedTop.qualityNumber, 100)
        XCTAssertEqual(migratedTop.smallerQuality, 95)
        XCTAssertEqual(defaults.integer(forKey: "jxlQuality"), 100)

        JXLConverterPreferences.reset(in: defaults)
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-persist"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)

        vm.setQualityChoice(.veryHigh)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityChoice, .veryHigh)
        XCTAssertEqual(vm.qualityNumber, 95)

        vm.selectMode(.exact)
        XCTAssertEqual(vm.mode, .exact)
        XCTAssertEqual(vm.qualityChoice, .lossless)
        XCTAssertEqual(vm.qualityNumber, 100)

        vm.selectMode(.smaller)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityChoice, .veryHigh)
        XCTAssertEqual(vm.qualityNumber, 95)

        vm.setEffort(9)
        vm.setSizeLimitEnabled(true)
        vm.setSizeLimitChoice(.kb250)
        vm.setLongerSide(.px1280)
        vm.setRemoveLocation(true)
        vm.setProgressive(true)

        let relaunched = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertEqual(relaunched.mode, .smaller)
        XCTAssertEqual(relaunched.qualityChoice, .veryHigh)
        XCTAssertEqual(relaunched.qualityNumber, 95)
        XCTAssertEqual(relaunched.effort, 9)
        XCTAssertTrue(relaunched.sizeLimitEnabled)
        XCTAssertEqual(relaunched.sizeLimitChoice, .kb250)
        XCTAssertEqual(relaunched.longerSide, .px1280)
        XCTAssertTrue(relaunched.removeLocation)
        XCTAssertTrue(relaunched.progressive)

        let opts = relaunched.currentOptions()
        XCTAssertEqual(opts.fidelity, .lossy(quality: 95))
        XCTAssertEqual(opts.effort, 9)
        XCTAssertEqual(opts.maxBytes, 250_000)
        XCTAssertEqual(opts.longerSide, 1280)
        XCTAssertTrue(opts.removeLocation)
        XCTAssertTrue(opts.progressive)
    }

    @MainActor
    func testQualityChoiceMapsNamedPresetsAndPersistsAcrossLaunches() {
        XCTAssertEqual(JXLQualityChoice.allCases.map(\.label), ["High", "Very high", "Lossless"])
        XCTAssertEqual(JXLQualityChoice.high.rawValue, 90)
        XCTAssertEqual(JXLQualityChoice.veryHigh.rawValue, 95)
        XCTAssertEqual(JXLQualityChoice.lossless.rawValue, 100)
        XCTAssertEqual(JXLQualityChoice.nearest(to: 80), .high)
        XCTAssertEqual(JXLQualityChoice.nearest(to: 92), .high)
        XCTAssertEqual(JXLQualityChoice.nearest(to: 93), .veryHigh)
        XCTAssertEqual(JXLQualityChoice.nearest(to: 97), .veryHigh)
        XCTAssertEqual(JXLQualityChoice.nearest(to: 98), .lossless)
        XCTAssertEqual(JXLQualityChoice.nearest(to: 100), .lossless)

        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-named-quality"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertEqual(vm.qualityChoice, .high)
        XCTAssertNil(vm.advancedSummary)

        vm.setQualityChoice(.veryHigh)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityNumber, 95)
        XCTAssertEqual(vm.qualityChoice, .veryHigh)
        XCTAssertEqual(vm.advancedSummary, "Very high")

        vm.setQualityChoice(.lossless)
        XCTAssertEqual(vm.mode, .exact)
        XCTAssertEqual(vm.qualityNumber, 100)
        XCTAssertEqual(vm.qualityChoice, .lossless)

        vm.selectMode(.smaller)
        XCTAssertEqual(vm.qualityChoice, .veryHigh)

        let relaunched = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertEqual(relaunched.mode, .smaller)
        XCTAssertEqual(relaunched.qualityNumber, 95)
        XCTAssertEqual(relaunched.qualityChoice, .veryHigh)
    }

    func testIPadHomeLayoutMetricsUseCenteredReadableColumnWidth() {
        XCTAssertTrue(
            JXLHomeLayoutMetrics.usesRegularHome(
                isRegularHorizontalSizeClass: true,
                containerWidth: 1032,
                isAccessibilityDynamicType: false
            )
        )
        XCTAssertFalse(
            JXLHomeLayoutMetrics.usesRegularHome(
                isRegularHorizontalSizeClass: true,
                containerWidth: 500,
                isAccessibilityDynamicType: false
            )
        )
        XCTAssertFalse(
            JXLHomeLayoutMetrics.usesRegularHome(
                isRegularHorizontalSizeClass: true,
                containerWidth: 1032,
                isAccessibilityDynamicType: true
            )
        )
        let regularColumn = JXLHomeLayoutMetrics.columnMaxWidth(
            usesRegularHome: true,
            isAccessibilityDynamicType: false,
            isCompactVerticalSizeClass: false
        )
        XCTAssertEqual(regularColumn, 520)
        XCTAssertEqual(JXLHomeLayoutMetrics.regularCardWidth(columnWidth: regularColumn), 252)
    }

    @MainActor
    func testShareExtensionIngestionHonorsSavedConverterPreferencesAndSinglePassSHA256() throws {
        var prefs = JXLConverterPreferences()
        prefs.qualityNumber = 95
        prefs.effort = 4
        prefs.removeLocation = true
        prefs.progressive = true
        prefs.save(to: defaults)

        let sharedRoot = tempDir.appendingPathComponent("shared-inbox", isDirectory: true)
        let shared = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let srcURL = tempDir.appendingPathComponent("shared-photo.jpg")
        let jpegBytes = try Self.makeJPEGWithDateAndGPS(width: 120, height: 80)
        try jpegBytes.write(to: srcURL)

        let batch = shared.beginBatch()
        let staged = try batch.addFile(from: srcURL, preferredFilename: "shared-photo.jpg", typeIdentifier: UTType.jpeg.identifier)
        XCTAssertEqual(staged.byteCount, jpegBytes.count)
        XCTAssertEqual(staged.sha256, try JXLDigest.sha256Hex(fileAt: srcURL))
        _ = try batch.publish()

        let queue = JXLConversionQueue(
            storageDirectory: tempDir.appendingPathComponent("q-shared-prefs"),
            sharedContainer: shared
        )
        let ingested = queue.ingestSharedExtensionQueue(userDefaults: defaults, autoStart: false)
        XCTAssertEqual(ingested, 1)
        let item = try XCTUnwrap(queue.items.first)
        XCTAssertEqual(item.options.fidelity, .lossy(quality: 95))
        XCTAssertEqual(item.options.effort, 4)
        XCTAssertTrue(item.options.removeLocation)
        XCTAssertTrue(item.options.progressive)
    }

    @MainActor
    func testPanoramaCameraUndoRestoresPreviousYawAndKeepsMonotonicShotNumbers() throws {
        let controller = JXLPanoramaCameraController()
        defer { controller.stop(discardCaptures: true) }

        let u1 = controller.captureDir.appendingPathComponent("shot-01.jpg")
        let u2 = controller.captureDir.appendingPathComponent("shot-02.jpg")
        try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: u1)
        try Data([0xFF, 0xD8, 0xFF, 0xD9]).write(to: u2)

        controller.recordCapturedShot(url: u1, thumb: nil, yaw: 0.25)
        controller.recordCapturedShot(url: u2, thumb: nil, yaw: 0.90)
        XCTAssertEqual(controller.capturedURLs.count, 2)
        XCTAssertEqual(controller.lastShotYawRadians ?? -1, 0.90, accuracy: 0.0001)

        controller.undoLastShot()
        XCTAssertEqual(controller.capturedURLs.count, 1)
        XCTAssertEqual(controller.lastShotYawRadians ?? -1, 0.25, accuracy: 0.0001)
        XCTAssertEqual(controller.capturedShotYaws.count, 1)

        controller.undoLastShot()
        XCTAssertTrue(controller.capturedURLs.isEmpty)
        XCTAssertNil(controller.lastShotYawRadians)
        XCTAssertTrue(controller.capturedShotYaws.isEmpty)
    }

    func testRemoveLocationTakesADronesPlaceAndACityOutOfAPictureMadeFromPixels() async throws {
        let metadata = CGImageMetadataCreateMutable()
        let drone = "http://www.dji.com/drone-dji/1.0/" as CFString
        XCTAssertTrue(CGImageMetadataRegisterNamespaceForPrefix(metadata, drone, "drone-dji" as CFString, nil))
        for (path, value) in [
            ("drone-dji:GpsLatitude", "+31.95"), ("drone-dji:Longitude", "+115.86"), ("photoshop:City", "Perth"), ("tiff:Model", "KEEPCAM"),
        ] {
            XCTAssertTrue(CGImageMetadataSetValueWithPath(metadata, nil, path as CFString, value as CFString), path)
        }
        let picture = try XCTUnwrap(UIGraphicsImageRenderer(size: CGSize(width: 64, height: 48)).image { context in
            UIColor.orange.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 40, height: 30))
        }.cgImage)
        func tells(_ bytes: Data) -> [String] {
            let text = String(decoding: bytes, as: UTF8.self)
            return ["31.95", "115.86", "Perth", "KEEPCAM"].filter { text.contains($0) }
        }
        for type in [UTType.heic, .png, .jpeg] {
            let written = NSMutableData()
            let destination = try XCTUnwrap(CGImageDestinationCreateWithData(written, type.identifier as CFString, 1, nil))
            CGImageDestinationAddImageAndMetadata(destination, picture, metadata, nil)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            for removes in [false, true] {
                let made = try await JXLEngine.shared.encode(
                    written as Data,
                    fileName: "drone.\(type.preferredFilenameExtension ?? "bin")",
                    options: JXLEncodeOptions(
                        fidelity: .lossy(quality: 90), effort: 3, jpegMode: .reencodePixels, preserveMetadata: true, removeLocation: removes
                    ),
                    onProgress: nil
                )
                XCTAssertEqual(tells(made.bytes), removes ? ["KEEPCAM"] : ["31.95", "115.86", "Perth", "KEEPCAM"], "\(type.identifier), removes \(removes)")
                XCTAssertEqual(made.locationRemoved, removes, type.identifier)
            }
        }
    }

    func testEngineAppliesLongerSideSizeLimitRemoveLocationAndProgressive() async throws {
        let engine = JXLEngine()
        let jpegWithGPS = try Self.makeJPEGWithDateAndGPS(width: 960, height: 640)

        let resized = try await engine.encode(
            jpegWithGPS,
            fileName: "trip.jpg",
            options: JXLEncodeOptions(
                fidelity: .lossy(quality: 85),
                effort: 4,
                progressive: true,
                jpegMode: .reencodePixels,
                maxBytes: 100_000,
                preserveMetadata: true,
                allowWebGPU: false,
                longerSide: 640,
                removeLocation: true
            ),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(resized.bytes))
        XCTAssertTrue(JXLSignature.canDecodeWithImageIO(resized.bytes))
        XCTAssertLessThanOrEqual(resized.bytes.count, 100_000)
        XCTAssertEqual(resized.width, 640)
        XCTAssertEqual(resized.height, 427)
        XCTAssertTrue(resized.locationRemoved)

        let header = try await engine.inspect(resized.bytes)
        XCTAssertEqual(header.width, 640)
        XCTAssertEqual(header.height, 427)
        XCTAssertTrue(header.hasExif)

        let losslessCarried = try await engine.encode(
            jpegWithGPS,
            fileName: "trip.jpg",
            options: JXLEncodeOptions(
                fidelity: .exact,
                effort: 5,
                jpegMode: .preserveExactBytes,
                preserveMetadata: true,
                allowWebGPU: false,
                removeLocation: true
            ),
            onProgress: nil
        )
        XCTAssertEqual(losslessCarried.kept, .jpegBytes)
        XCTAssertTrue(losslessCarried.locationRemoved)
        let restoredJPEG = try await engine.restoreJPEG(losslessCarried.bytes)
        XCTAssertEqual(restoredJPEG.count, jpegWithGPS.count)
        XCTAssertFalse(Self.jpegHasNonEmptyGPS(restoredJPEG), "Restored JPEG must have GPS entries removed")

        let smallJPEG = try Self.makeJPEGWithDateAndGPS(width: 320, height: 240)
        let unscaled = try await engine.encode(
            smallJPEG,
            fileName: "small.jpg",
            options: JXLEncodeOptions(
                fidelity: .lossy(quality: 90),
                effort: 3,
                jpegMode: .reencodePixels,
                allowWebGPU: false,
                longerSide: 1920
            ),
            onProgress: nil
        )
        XCTAssertEqual(unscaled.width, 320)
        XCTAssertEqual(unscaled.height, 240)
    }

    @MainActor
    func testQueueRenameReconvertAndConvertBackRestoreAndPNG() async throws {
        let engine = JXLEngine()
        let queueDir = tempDir.appendingPathComponent("q-workflow", isDirectory: true)
        let queue = JXLConversionQueue(engine: engine, storageDirectory: queueDir)

        let srcJPEG = try Self.makeJPEGWithDateAndGPS(width: 640, height: 480)
        let srcURL = tempDir.appendingPathComponent("IMG_5001.JPG")
        try srcJPEG.write(to: srcURL)
        let imported = try JXLFilesService.importSecurityScopedURLs([srcURL])

        let added = queue.enqueueFiles(imported, options: .exactJPEGArchive, autoStart: true)
        let firstID = try XCTUnwrap(added.first?.id)
        queue.rename(id: firstID, to: "BeachSunset")
        await queue.waitUntilIdle()

        let finished = try XCTUnwrap(queue.items.first { $0.id == firstID })
        XCTAssertEqual(finished.state, .completed)
        XCTAssertEqual(finished.displayStem, "BeachSunset")
        XCTAssertEqual(finished.effectiveOutputFilename, "BeachSunset.jxl")
        XCTAssertEqual(JXLSharedContainer.sanitizeFilename("Beach 12/25/2026.jpg"), "Beach 12_25_2026.jpg", "A slash keeps what is before it")
        XCTAssertEqual(JXLSharedContainer.sanitizeFilename("../../a.jpg"), "____a.jpg")
        XCTAssertTrue(finished.canRestoreJPEG)
        let jxlPath = try XCTUnwrap(finished.outputFilePath)
        XCTAssertEqual(URL(fileURLWithPath: jxlPath).lastPathComponent, "BeachSunset.jxl")

        let jxlCopyURL = tempDir.appendingPathComponent("CarryCopy.jxl")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: jxlPath), to: jxlCopyURL)
        let importedJXL = try JXLFilesService.importSecurityScopedURLs([jxlCopyURL])
        let restoredItems = queue.enqueueFiles(importedJXL, autoStart: true)
        await queue.waitUntilIdle()

        let restoredItem = try XCTUnwrap(queue.items.first { $0.id == restoredItems.first?.id })
        XCTAssertEqual(restoredItem.state, .completed)
        XCTAssertEqual(restoredItem.convertedBackExtension, "jpg")
        let restoredPath = try XCTUnwrap(restoredItem.outputFilePath)
        let restoredBytes = try Data(contentsOf: URL(fileURLWithPath: restoredPath))
        XCTAssertEqual(restoredBytes, srcJPEG)

        queue.reconvert(
            ids: [firstID],
            options: JXLEncodeOptions(
                fidelity: .lossy(quality: 80),
                effort: 3,
                jpegMode: .reencodePixels,
                allowWebGPU: false,
                longerSide: 640
            )
        )
        await queue.waitUntilIdle()
        let reconverted = try XCTUnwrap(queue.items.first { $0.id == firstID })
        XCTAssertEqual(reconverted.state, .completed)
        XCTAssertEqual(reconverted.displayStem, "BeachSunset")
        XCTAssertEqual(reconverted.keptKind, .lossy)

        let pixelJXLPath = try XCTUnwrap(reconverted.outputFilePath)
        let pixelCopyURL = tempDir.appendingPathComponent("PixelCopy.jxl")
        try FileManager.default.copyItem(at: URL(fileURLWithPath: pixelJXLPath), to: pixelCopyURL)
        let importedPixelJXL = try JXLFilesService.importSecurityScopedURLs([pixelCopyURL])
        let pngItems = queue.enqueueFiles(importedPixelJXL, autoStart: true)
        await queue.waitUntilIdle()

        let pngItem = try XCTUnwrap(queue.items.first { $0.id == pngItems.first?.id })
        XCTAssertEqual(pngItem.state, .completed)
        XCTAssertEqual(pngItem.convertedBackExtension, "png")
        let pngPath = try XCTUnwrap(pngItem.outputFilePath)
        let pngHead = try Data(contentsOf: URL(fileURLWithPath: pngPath)).prefix(8)
        XCTAssertEqual(Array(pngHead), [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    }

    func testStoredZipArchiveWritesValidLocalCentralAndEndRecordsWithDeduplicatedNames() throws {
        let a = Data("first-jxl-payload".utf8)
        let b = Data("second-jxl-payload".utf8)
        let zip = try JXLZipArchive.buildZip(entries: [
            JXLZipArchive.Entry(name: "IMG_4601.jxl", data: a),
            JXLZipArchive.Entry(name: "img_4601.jxl", data: b),
        ])

        XCTAssertGreaterThan(zip.count, 100)
        XCTAssertEqual(Array(zip.prefix(4)), [0x50, 0x4B, 0x03, 0x04])
        XCTAssertEqual(Array(zip.suffix(22).prefix(4)), [0x50, 0x4B, 0x05, 0x06])

        let ascii = String(decoding: zip, as: UTF8.self)
        XCTAssertTrue(ascii.contains("IMG_4601.jxl"))
        XCTAssertTrue(ascii.contains("img_4601-2.jxl"))
        XCTAssertTrue(ascii.contains("first-jxl-payload"))
        XCTAssertTrue(ascii.contains("second-jxl-payload"))
    }


    @MainActor
    func testSixteenBitPNGWithAlphaPreservesFull16BitPrecisionAndAlphaThroughConvertBack() async throws {
        let w = 24
        let h = 16
        var bigEndianRGBA16 = [UInt8](repeating: 0, count: w * h * 8)
        var expectedLE = [UInt16](repeating: 0, count: w * h * 4)
        for y in 0..<h {
            for x in 0..<w {
                let p = (y * w + x) * 4
                let r: UInt16 = UInt16(0x1205 + x * 257)
                let g: UInt16 = UInt16(0x6409 + y * 513)
                let b: UInt16 = 0xAB3D
                let a: UInt16 = (x == 0 && y == 0) ? 0 : UInt16(0x4007 + (x + y) * 701)
                let er: UInt16 = a == 0 ? 0 : r
                let eg: UInt16 = a == 0 ? 0 : g
                let eb: UInt16 = a == 0 ? 0 : b
                expectedLE[p] = er; expectedLE[p + 1] = eg; expectedLE[p + 2] = eb; expectedLE[p + 3] = a
                let bOff = p * 2
                bigEndianRGBA16[bOff] = UInt8(er >> 8); bigEndianRGBA16[bOff + 1] = UInt8(er & 0xFF)
                bigEndianRGBA16[bOff + 2] = UInt8(eg >> 8); bigEndianRGBA16[bOff + 3] = UInt8(eg & 0xFF)
                bigEndianRGBA16[bOff + 4] = UInt8(eb >> 8); bigEndianRGBA16[bOff + 5] = UInt8(eb & 0xFF)
                bigEndianRGBA16[bOff + 6] = UInt8(a >> 8); bigEndianRGBA16[bOff + 7] = UInt8(a & 0xFF)
            }
        }
        let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
        let provider = try XCTUnwrap(CGDataProvider(data: Data(bigEndianRGBA16) as CFData))
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue).union(.byteOrder16Big)
        let cg = try XCTUnwrap(CGImage(
            width: w,
            height: h,
            bitsPerComponent: 16,
            bitsPerPixel: 64,
            bytesPerRow: w * 8,
            space: srgb,
            bitmapInfo: bmp,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        let pngBuf = NSMutableData()
        let dest = try XCTUnwrap(CGImageDestinationCreateWithData(pngBuf, UTType.png.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cg, [kCGImagePropertyDepth: 16] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        let png16Data = pngBuf as Data

        let engine = JXLEngine()
        let encoded = try await engine.encode(
            png16Data,
            fileName: "alpha16.png",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            onProgress: nil
        )
        let header = try await engine.inspect(encoded.bytes)
        XCTAssertEqual(header.bitDepth, 16)
        XCTAssertTrue(header.hasAlpha)

        let decoded = try await engine.decode(encoded.bytes)
        XCTAssertEqual(decoded.bitDepth, 16)
        XCTAssertEqual(decoded.format, "uint16")
        XCTAssertEqual(decoded.rgbaBytes.count, w * h * 8)
        XCTAssertNotNil(decoded.makeUIImage())

        let exportedPNG = try JXLZipArchive.encodePNGData(from: decoded)
        let pngSrc = try XCTUnwrap(CGImageSourceCreateWithData(exportedPNG as CFData, nil))
        let pngProps = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(pngSrc, 0, nil) as? [CFString: Any])
        XCTAssertEqual(pngProps[kCGImagePropertyDepth] as? Int, 16, "Convert-back PNG must preserve 16-bit depth")
        XCTAssertEqual(pngProps[kCGImagePropertyHasAlpha] as? Bool, true, "Convert-back PNG must preserve alpha")

        decoded.rgbaBytes.withUnsafeBytes { raw in
            let actual = raw.bindMemory(to: UInt16.self)
            let sampleIdx = (2 * w + 3) * 4
            XCTAssertEqual(UInt16(littleEndian: actual[sampleIdx]), expectedLE[sampleIdx])
            XCTAssertEqual(UInt16(littleEndian: actual[sampleIdx + 1]), expectedLE[sampleIdx + 1])
            XCTAssertEqual(UInt16(littleEndian: actual[sampleIdx + 2]), expectedLE[sampleIdx + 2])
            XCTAssertEqual(UInt16(littleEndian: actual[sampleIdx + 3]), expectedLE[sampleIdx + 3])
        }
    }


    @MainActor
    func testHundredPhotosBatchStreamsZipToDiskAndCleansEphemeralStagingWithoutTouchingUserOriginals() throws {
        let userSourceDir = tempDir.appendingPathComponent("user-originals", isDirectory: true)
        try FileManager.default.createDirectory(at: userSourceDir, withIntermediateDirectories: true)

        var sourceURLs: [URL] = []
        var memoryEntries: [JXLZipArchive.Entry] = []
        var diskEntries: [JXLZipArchive.FileEntry] = []

        let fixedDate = Date(timeIntervalSince1970: 1_760_000_000)
        for idx in 1...100 {
            let name = String(format: "IMG_%04d.JPG", idx)
            let payload = Data("jxl-sample-payload-\(idx)-\(String(repeating: "x", count: 96))".utf8)
            let url = userSourceDir.appendingPathComponent(name)
            try payload.write(to: url)
            sourceURLs.append(url)
            let outName = String(format: "IMG_%04d.jxl", idx)
            memoryEntries.append(JXLZipArchive.Entry(name: outName, data: payload))
            diskEntries.append(JXLZipArchive.FileEntry(name: outName, fileURL: url))
        }

        let expectedZip = try JXLZipArchive.buildZip(entries: memoryEntries, date: fixedDate)
        let streamedZipURL = tempDir.appendingPathComponent("rapier-100.zip")
        try JXLZipArchive.writeZipFile(fileEntries: diskEntries, to: streamedZipURL, date: fixedDate)
        let streamedZip = try Data(contentsOf: streamedZipURL)
        XCTAssertEqual(streamedZip, expectedZip, "Streamed 100-file ZIP must match standard stored ZIP byte-for-byte")

        let imported100 = try JXLFilesService.importSecurityScopedURLs(sourceURLs)
        XCTAssertEqual(imported100.count, 100)
        let stagingFolder = imported100[0].stagedURL.deletingLastPathComponent()
        XCTAssertTrue(FileManager.default.fileExists(atPath: stagingFolder.path))

        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-100"))
        _ = queue.enqueueFiles(imported100, autoStart: false)
        XCTAssertEqual(queue.items.count, 100)

        queue.stop()
        XCTAssertTrue(queue.items.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagingFolder.path), "Ephemeral staging folder for 100 items must be cleaned up on stop/clear")
        XCTAssertTrue(FileManager.default.fileExists(atPath: sourceURLs[0].path), "User original files must never be deleted")

        let dummyThumb = UIImage()
        let hundredFrames = (0..<100).map { i in
            JXLPanoramaSourceFrame(
                filename: "P_\(i).JPG",
                fileURL: sourceURLs[i],
                pixelWidth: 4032,
                pixelHeight: 3024,
                focalLength35mm: 26,
                isEquirectangularHint: false,
                thumbnail: dummyThumb
            )
        }
        let workH = JXLPanoramaStitcher.chooseWorkingHeight(for: hundredFrames, sizeChoice: .full)
        XCTAssertLessThanOrEqual(workH, 720, "100-frame panorama must cap per-frame working height inside safe memory budget")
        XCTAssertGreaterThanOrEqual(workH, 240)
    }

    @MainActor
    func testHomeScreenMountsExactAndSmallerWithCollapsedAdvancedAcrossIPhoneAndIPadWidths() {
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-home-screen"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        var pickedPhotos = 0
        var openedFiles = 0

        let viewports: [CGSize] = [
            CGSize(width: 393, height: 620),
            CGSize(width: 852, height: 310),
            CGSize(width: 834, height: 1010),
            CGSize(width: 1194, height: 740),
        ]
        for size in viewports {
            let host = UIHostingController(
                rootView: JXLEmptyLibrary(
                    convertVM: vm,
                    containerWidth: size.width,
                    availableHeight: size.height,
                    choosePhotos: { pickedPhotos += 1 },
                    openFiles: { openedFiles += 1 }
                )
            )
            host.view.frame = CGRect(origin: .zero, size: size)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertEqual(host.view.bounds.size, size)
        }

        XCTAssertEqual(pickedPhotos, 0)
        XCTAssertEqual(openedFiles, 0)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertNil(vm.advancedSummary)

        vm.selectMode(.exact)
        XCTAssertEqual(vm.mode, .exact)
        XCTAssertEqual(vm.qualityNumber, 100)

        vm.selectMode(.smaller)
        vm.setEffort(8)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.advancedSummary, "Effort 8")

        let reloaded = JXLConvertViewModel(
            queue: JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-home-reloaded")),
            userDefaults: defaults
        )
        XCTAssertEqual(reloaded.mode, .smaller)
        XCTAssertEqual(reloaded.effort, 8)
    }

    @MainActor
    func testExactModeOmitsLossySizingFromAdvancedSummaryAndRestoresInSmaller() {
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-exact-summary"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)

        vm.setSizeLimitEnabled(true)
        vm.setSizeLimitChoice(.kb250)
        vm.setLongerSide(.px1280)
        vm.setEffort(8)
        vm.setRemoveLocation(true)
        XCTAssertEqual(vm.advancedSummary, "Effort 8 \u{00B7} 250 KB \u{00B7} 1280 px \u{00B7} No location")

        vm.selectMode(.exact)
        XCTAssertEqual(vm.mode, .exact)
        XCTAssertEqual(vm.advancedSummary, "Effort 8 \u{00B7} No location")
        let exactOpts = vm.currentOptions()
        XCTAssertNil(exactOpts.maxBytes)
        XCTAssertNil(exactOpts.longerSide)

        vm.selectMode(.smaller)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.advancedSummary, "Effort 8 \u{00B7} 250 KB \u{00B7} 1280 px \u{00B7} No location")
    }


    private static func makeJPEGWithDateAndGPS(width: Int, height: Int) throws -> Data {
        var rgba = [UInt8](repeating: 255, count: width * height * 4)
        var state: UInt32 = 0x1234_5678
        let denomX = Double(max(1, width - 1))
        let denomY = Double(max(1, height - 1))
        var idx = 0
        for y in 0..<height {
            let fy = Double(y) / denomY
            for x in 0..<width {
                let fx = Double(x) / denomX
                state = state &* 1_664_525 &+ 1_013_904_223
                let noise = Double(Int((state >> 24) & 0x0F) - 8)
                let r = 40.0 + 180.0 * fx + 25.0 * sin(fx * 18.0 + fy * 9.0) + noise
                let g = 60.0 + 150.0 * fy + 25.0 * cos(fx * 12.0 - fy * 14.0) + noise
                let b = 190.0 - 110.0 * fx + 35.0 * sin((fx + fy) * 15.0) + noise
                rgba[idx] = UInt8(max(0, min(255, Int(r))))
                rgba[idx + 1] = UInt8(max(0, min(255, Int(g))))
                rgba[idx + 2] = UInt8(max(0, min(255, Int(b))))
                idx += 4
            }
        }
        let colorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue)
            .union(.byteOrder32Big)
        guard let provider = CGDataProvider(data: Data(rgba) as CFData),
              let cgImage = CGImage(
                  width: width,
                  height: height,
                  bitsPerComponent: 8,
                  bitsPerPixel: 32,
                  bytesPerRow: width * 4,
                  space: colorSpace,
                  bitmapInfo: bitmapInfo,
                  provider: provider,
                  decode: nil,
                  shouldInterpolate: true,
                  intent: .defaultIntent
              ) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not build test CGImage.")
        }

        let buf = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(buf, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.9,
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: "2026:12:01 14:30:00",
            ],
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone",
            ],
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 31.9523,
                kCGImagePropertyGPSLatitudeRef: "S",
                kCGImagePropertyGPSLongitude: 115.8613,
                kCGImagePropertyGPSLongitudeRef: "E",
            ],
        ]
        CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_IO", message: "Could not finalize test JPEG.")
        }
        return buf as Data
    }

    private static func jpegHasNonEmptyGPS(_ data: Data) -> Bool {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any] else {
            return false
        }
        return !gps.isEmpty
    }

    func testLicensesSheetCombinesAllBundledLicenses() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-licenses-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir.appendingPathComponent("jpegxl"), withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: dir.appendingPathComponent("vendor"), withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }

        try "MIT License".write(to: dir.appendingPathComponent("jpegxl/LICENSE"), atomically: true, encoding: .utf8)
        try "Mozilla Public License Version 2.0".write(to: dir.appendingPathComponent("vendor/MPL-2.0.txt"), atomically: true, encoding: .utf8)
        try "Codec third-party notices".write(to: dir.appendingPathComponent("jpegxl/THIRD_PARTY_NOTICES"), atomically: true, encoding: .utf8)

        let combined = JXLLicensesSheet.combinedLicensesText(engineDirectory: dir)
        XCTAssertTrue(combined.contains("MIT License"))
        XCTAssertTrue(combined.contains("Mozilla Public License Version 2.0"))
        XCTAssertTrue(combined.contains("Codec third-party notices"))
    }

    @MainActor
    func testTypedByteLimitParsesFormatsAndPersistsArbitraryTargets() {
        XCTAssertEqual(JXLByteLimitParser.parse(""), 0)
        XCTAssertEqual(JXLByteLimitParser.parse("500"), 500_000)
        XCTAssertEqual(JXLByteLimitParser.parse("350 KB"), 350_000)
        XCTAssertEqual(JXLByteLimitParser.parse("1.5 MB"), 1_500_000)
        XCTAssertEqual(JXLByteLimitParser.parse("1,500 kb"), 1_500_000)
        XCTAssertEqual(JXLByteLimitParser.parse("1,5 MB"), 1_500_000)
        XCTAssertEqual(JXLByteLimitParser.parse("2,25mb"), 2_250_000)
        XCTAssertEqual(JXLByteLimitParser.parse(".5 mb"), 500_000)
        XCTAssertEqual(JXLByteLimitParser.parse("1000 bytes"), 1_000)
        XCTAssertEqual(JXLByteLimitParser.parse("1 gb"), 1_000_000_000)
        XCTAssertNil(JXLByteLimitParser.parse("999 b"))
        XCTAssertNil(JXLByteLimitParser.parse("2 gb"))
        XCTAssertNil(JXLByteLimitParser.parse("0"))
        XCTAssertNil(JXLByteLimitParser.parse("invalid"))

        XCTAssertEqual(JXLByteLimitParser.format(1_500), "1.5 KB")
        XCTAssertEqual(JXLByteLimitParser.format(350_000), "350 KB")
        XCTAssertEqual(JXLByteLimitParser.format(1_500_000), "1.5 MB")
        XCTAssertEqual(JXLByteLimitParser.format(1_250_000), "1.25 MB")

        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-typed-limit"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertTrue(vm.applyTypedSizeLimit("1.5 MB"))
        XCTAssertTrue(vm.sizeLimitEnabled)
        XCTAssertEqual(vm.sizeLimitBytes, 1_500_000)
        XCTAssertEqual(vm.sizeLimitLabel, "1.5 MB")
        XCTAssertEqual(vm.advancedSummary, "1.5 MB")
        XCTAssertEqual(vm.currentOptions().maxBytes, 1_500_000)

        XCTAssertFalse(vm.applyTypedSizeLimit("999 B"))
        XCTAssertEqual(vm.sizeLimitBytes, 1_500_000)

        let relaunched = JXLConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertTrue(relaunched.sizeLimitEnabled)
        XCTAssertEqual(relaunched.sizeLimitBytes, 1_500_000)
        XCTAssertEqual(relaunched.currentOptions().maxBytes, 1_500_000)

        XCTAssertTrue(relaunched.applyTypedSizeLimit(""))
        XCTAssertFalse(relaunched.sizeLimitEnabled)
        XCTAssertNil(relaunched.currentOptions().maxBytes)
    }

    @MainActor
    func testMainConverterQueueConvertsMP4VideoAndFitsAnimatedSizeLimitWithMediaRowSummary() async throws {
        let engine = JXLEngine()
        let queueDir = tempDir.appendingPathComponent("q-video-batch", isDirectory: true)
        let queue = JXLConversionQueue(engine: engine, storageDirectory: queueDir)

        let mp4URL = tempDir.appendingPathComponent("clip.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(
            at: mp4URL,
            width: 160,
            height: 120,
            frameCount: 6,
            fps: 30
        )
        XCTAssertTrue(JXLFilesService.isSupportedImageFile(mp4URL))

        let imported = try JXLFilesService.importSecurityScopedURLs([mp4URL])
        XCTAssertEqual(imported.count, 1)

        let opts = JXLEncodeOptions(
            fidelity: .lossy(quality: 90),
            effort: 3,
            maxBytes: 120_000,
            allowWebGPU: false
        )
        let added = queue.enqueueFiles(imported, options: opts, autoStart: true)
        let itemID = try XCTUnwrap(added.first?.id)
        await queue.waitUntilIdle()

        let finished = try XCTUnwrap(queue.items.first { $0.id == itemID })
        XCTAssertEqual(finished.state, .completed)
        XCTAssertTrue(finished.isAnimatedItem)
        XCTAssertTrue(finished.isVideoSource)
        XCTAssertEqual(finished.mediaFrameCount, 6)
        let outBytes = try XCTUnwrap(finished.outputBytes)
        XCTAssertLessThanOrEqual(outBytes, 120_000)
        let outPath = try XCTUnwrap(finished.outputFilePath)
        let jxlBytes = try Data(contentsOf: URL(fileURLWithPath: outPath))
        let header = try await engine.inspect(jxlBytes)
        XCTAssertTrue(header.isAnimated)
        XCTAssertEqual(header.width, 160)
        XCTAssertEqual(header.height, 120)

        let summary = JXLResultNotes.rowLine(for: finished)
        XCTAssertTrue(summary.contains("6 frames"))
        XCTAssertFalse(summary.contains("%"))
    }

    @MainActor
    func testShareExtensionStagesVideoAndShortcutsConvertVideoConvertBackAndApplyAdvancedLimits() async throws {
        let mp4URL = tempDir.appendingPathComponent("shared-clip.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(
            at: mp4URL,
            width: 120,
            height: 90,
            frameCount: 4,
            fps: 8
        )
        XCTAssertTrue(JXLSignature.hasRecognizedMediaHeader(at: mp4URL))

        let sharedRoot = tempDir.appendingPathComponent("shared-video-inbox", isDirectory: true)
        let shared = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let batch = shared.beginBatch()
        let stagedVideo = try batch.addFile(
            from: mp4URL,
            preferredFilename: "shared-clip.mp4",
            typeIdentifier: UTType.mpeg4Movie.identifier
        )
        XCTAssertGreaterThan(stagedVideo.byteCount, 0)
        _ = try batch.publish()

        let queue = JXLConversionQueue(
            storageDirectory: tempDir.appendingPathComponent("q-shared-video"),
            sharedContainer: shared
        )
        XCTAssertEqual(queue.ingestSharedExtensionQueue(userDefaults: defaults, autoStart: false), 1)
        let sharedItem = try XCTUnwrap(queue.items.first)
        XCTAssertTrue(sharedItem.isVideoSource)
        XCTAssertTrue(sharedItem.isAnimatedItem)

        let srcJPEG = try Self.makeJPEGWithDateAndGPS(width: 960, height: 640)
        let jpegIntentFile = IntentFile(data: srcJPEG, filename: "intent-gps.jpg", type: .jpeg)
        let constrainedIntent = ConvertToJPEGXLIntent(
            images: [jpegIntentFile],
            preset: .high90,
            effort: 3,
            sizeLimitKB: 80,
            longerSide: 640,
            removeLocation: true
        )
        let constrainedOut = try await constrainedIntent.perform()
        let jxlOut = try XCTUnwrap(constrainedOut.value?.first)
        XCTAssertLessThanOrEqual(jxlOut.data.count, 80_000)
        let jxlHeader = try await JXLEngine.shared.inspect(jxlOut.data)
        XCTAssertEqual(jxlHeader.width, 640)

        let backIntent = ConvertToJPEGXLIntent(
            images: [IntentFile(data: jxlOut.data, filename: "intent-gps.jxl", type: JXLUTType.jpegXL)],
            preset: .losslessJPEGAndHighPhotos,
            effort: 3
        )
        let backOut = try await backIntent.perform()
        let pngOut = try XCTUnwrap(backOut.value?.first)
        XCTAssertTrue(pngOut.filename.lowercased().hasSuffix(".png"))
        XCTAssertTrue(JXLSignature.isPNG(pngOut.data))
    }

    @MainActor
    func testSVGAndAnimatedAVIFAndBMPAndICOSignatureAndSVGConversionParity() async throws {
        let svgString = "<svg xmlns='http://www.w3.org/2000/svg' width='96' height='64' viewBox='0 0 96 64'><rect width='96' height='64' fill='#1e64c8'/><circle cx='48' cy='32' r='20' fill='#f5b400'/></svg>"
        let svgData = Data(svgString.utf8)
        XCTAssertTrue(JXLSignature.isSVG(svgData))

        let icoHead = Data([0x00, 0x00, 0x01, 0x00, 0x01, 0x00])
        XCTAssertTrue(JXLSignature.isICO(icoHead))

        let avisHead = Data([
            0x00, 0x00, 0x00, 0x18,
            0x66, 0x74, 0x79, 0x70,
            0x61, 0x76, 0x69, 0x73,
            0x00, 0x00, 0x00, 0x00,
            0x61, 0x76, 0x69, 0x73,
            0x6D, 0x69, 0x66, 0x31,
        ])
        XCTAssertTrue(JXLSignature.isAnimatedAVIF(avisHead))

        let stillAvifHead = Data([
            0x00, 0x00, 0x00, 0x18,
            0x66, 0x74, 0x79, 0x70,
            0x61, 0x76, 0x69, 0x66,
            0x00, 0x00, 0x00, 0x00,
            0x61, 0x76, 0x69, 0x66,
            0x6D, 0x69, 0x66, 0x31,
        ])
        XCTAssertFalse(JXLSignature.isAnimatedAVIF(stillAvifHead))

        for ext in ["avif", "svg", "bmp", "ico"] {
            XCTAssertTrue(JXLFilesService.supportedExtensions.contains(ext))
        }

        let svgURL = tempDir.appendingPathComponent("badge.svg")
        try svgData.write(to: svgURL)
        XCTAssertTrue(JXLSignature.hasRecognizedImageHeader(at: svgURL))

        let engine = JXLEngine()
        let encoded = try await engine.encodeFile(
            at: svgURL,
            options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3, allowWebGPU: false, longerSide: 48),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))
        let header = try await engine.inspect(encoded.bytes)
        XCTAssertEqual(header.width, 48)
        XCTAssertEqual(header.height, 32)
    }

    @MainActor
    func testConvertBackPNGEmbedsExifAndXMPChunksAndHonorsRemoveLocation() async throws {
        let engine = JXLEngine()
        let srcJPEG = try Self.makeJPEGWithDateAndGPS(width: 240, height: 180)
        let lossyJXL = try await engine.encode(
            srcJPEG,
            fileName: "meta-source.jpg",
            options: JXLEncodeOptions(
                fidelity: .lossy(quality: 90),
                effort: 3,
                jpegMode: .reencodePixels,
                preserveMetadata: true,
                allowWebGPU: false,
                removeLocation: false
            ),
            onProgress: nil
        )
        let decodedWithGPS = try await engine.decode(lossyJXL.bytes, removeLocation: false)
        XCTAssertNotNil(decodedWithGPS.exifBytes)
        let pngWithMeta = try JXLZipArchive.encodePNGData(from: decodedWithGPS)
        let pngAscii = String(decoding: pngWithMeta, as: UTF8.self)
        XCTAssertTrue(pngAscii.contains("eXIf"), "PNG output has no eXIf chunk")
        XCTAssertTrue(Self.jpegHasNonEmptyGPS(pngWithMeta), "PNG eXIf has no GPS, exif \(decodedWithGPS.exifBytes?.count ?? -1) bytes, head \(decodedWithGPS.exifBytes?.prefix(8).map { String($0, radix: 16) } ?? [])")

        let decodedStripped = try await engine.decode(lossyJXL.bytes, removeLocation: true)
        XCTAssertTrue(decodedStripped.locationRemoved, "locationRemoved not set")
        let pngStripped = try JXLZipArchive.encodePNGData(from: decodedStripped)
        XCTAssertFalse(Self.jpegHasNonEmptyGPS(pngStripped))
    }

    @MainActor
    func testSceneReopenedPixelVerificationSummaryAndLosslessPNGExport() async throws {
        let rendered = Data([
            120, 140, 200, 255,
            80, 90, 100, 255,
        ])
        XCTAssertEqual(JXLSceneMetrics.reopenedSummary(decodedRGBA: rendered, renderedRGBA: rendered), "identical")

        let shifted = Data([
            123, 140, 200, 255,
            80, 85, 100, 255,
        ])
        XCTAssertEqual(JXLSceneMetrics.reopenedSummary(decodedRGBA: shifted, renderedRGBA: rendered), "max change 5 of 255")
        XCTAssertEqual(JXLSceneMetrics.reopenedSummary(decodedRGBA: Data([1, 2, 3, 4]), renderedRGBA: rendered), "not opened again")

        let engine = JXLEngine()
        let srcJPEG = try Self.makeJPEGWithDateAndGPS(width: 128, height: 96)
        let queueDir = tempDir.appendingPathComponent("q-dual-export", isDirectory: true)
        let queue = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
        let vm = await MainActor.run { JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults) }

        let jpgURL = tempDir.appendingPathComponent("Carried.jpg")
        try srcJPEG.write(to: jpgURL)
        let imported = try JXLFilesService.importSecurityScopedURLs([jpgURL])
        let added = await MainActor.run { queue.enqueueFiles(imported, options: .exactJPEGArchive, autoStart: true) }
        await queue.waitUntilIdle()

        let finished = try await MainActor.run {
            try XCTUnwrap(queue.items.first { $0.id == added.first?.id })
        }
        let canRestore = await MainActor.run { finished.canRestoreJPEG }
        XCTAssertTrue(canRestore)

        await MainActor.run { vm.exportLosslessPNG(for: finished) }
        let deadline = Date().addingTimeInterval(15)
        while Date() < deadline {
            let ready = await MainActor.run { vm.isPresentingFileExporter && vm.exportContentType == .png }
            if ready { break }
            try await Task.sleep(for: .milliseconds(50))
        }
        let exportedName = await MainActor.run { vm.exportFilename }
        XCTAssertEqual(exportedName, "Carried.png")

        vm.isPresentingFileExporter = false
        vm.restoreOriginalJPEG(for: finished)
        let restoreDeadline = Date().addingTimeInterval(15)
        while Date() < restoreDeadline, !(vm.isPresentingFileExporter && vm.exportContentType == .jpeg) {
            try await Task.sleep(for: .milliseconds(50))
        }
        XCTAssertEqual(vm.exportFilename, "Carried.jpg")
        vm.completeFilesExport(succeeded: true)
        XCTAssertEqual(queue.unsavedCompletedCount, 1)
        XCTAssertFalse(vm.requestClearFinished())
    }
}
