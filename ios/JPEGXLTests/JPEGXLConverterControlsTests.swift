// SPDX-License-Identifier: MIT
// Unit and integration tests for converter controls, UserDefaults persistence, engine options
// (`Size limit`, `Longer side`, `Remove location`, `Progressive`), editable output names,
// `.jxl` convert-back (JPEG restore + lossless PNG), and uncompressed stored ZIP export.
import CoreGraphics
import Foundation
import ImageIO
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
        let vm = PlaceholderConvertViewModel(queue: queue, userDefaults: defaults)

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
    func testExactAndSmallerSyncWithQualityNumberAndPersistAcrossLaunches() {
        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-persist"))
        let vm = PlaceholderConvertViewModel(queue: queue, userDefaults: defaults)

        vm.setQualityNumber(82)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityNumber, 82)

        vm.selectMode(.exact)
        XCTAssertEqual(vm.mode, .exact)
        XCTAssertEqual(vm.qualityNumber, 100)

        // Switching back to Smaller restores the chosen lossy quality (82).
        vm.selectMode(.smaller)
        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityNumber, 82)

        vm.setEffort(9)
        vm.setSizeLimitEnabled(true)
        vm.setSizeLimitChoice(.kb250)
        vm.setLongerSide(.px1280)
        vm.setRemoveLocation(true)
        vm.setProgressive(true)

        let relaunched = PlaceholderConvertViewModel(queue: queue, userDefaults: defaults)
        XCTAssertEqual(relaunched.mode, .smaller)
        XCTAssertEqual(relaunched.qualityNumber, 82)
        XCTAssertEqual(relaunched.effort, 9)
        XCTAssertTrue(relaunched.sizeLimitEnabled)
        XCTAssertEqual(relaunched.sizeLimitChoice, .kb250)
        XCTAssertEqual(relaunched.longerSide, .px1280)
        XCTAssertTrue(relaunched.removeLocation)
        XCTAssertTrue(relaunched.progressive)

        let opts = relaunched.currentOptions()
        XCTAssertEqual(opts.fidelity, .lossy(quality: 82))
        XCTAssertEqual(opts.effort, 9)
        XCTAssertEqual(opts.maxBytes, 250_000)
        XCTAssertEqual(opts.longerSide, 1280)
        XCTAssertTrue(opts.removeLocation)
        XCTAssertTrue(opts.progressive)
    }

    func testEngineAppliesLongerSideSizeLimitRemoveLocationAndProgressive() async throws {
        let engine = JXLEngine()
        let jpegWithGPS = try Self.makeJPEGWithDateAndGPS(width: 960, height: 640)

        // 1. Resize + Size limit + Remove location + Progressive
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

        // 2. Lossless JPEG carry with Remove location keeps exact restoration of GPS-blanked JPEG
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

        // 3. Longer side never enlarges an image smaller than the cap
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
        XCTAssertTrue(finished.canRestoreJPEG)
        let jxlPath = try XCTUnwrap(finished.outputFilePath)
        XCTAssertEqual(URL(fileURLWithPath: jxlPath).lastPathComponent, "BeachSunset.jxl")

        // Convert-back of a carried JPEG XL restores the exact original JPEG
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

        // Reconvert first item at Longer side 640 lossy while keeping its renamed stem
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

        // Convert-back of pixel-encoded JXL produces a lossless PNG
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

        // Local header magic PK\x03\x04 and EOCD magic PK\x05\x06 at the end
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
                // Distinct 16-bit values whose low bytes are non-trivial (would be lost if truncated to 8-bit!)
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
            // Sample non-zero-alpha pixel (x=3, y=2) must match all 16 bits exactly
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

        // 1. Streamed 100-entry disk ZIP matches in-memory buildZip byte-for-byte without holding payloads in RAM
        let expectedZip = try JXLZipArchive.buildZip(entries: memoryEntries, date: fixedDate)
        let streamedZipURL = tempDir.appendingPathComponent("rapier-100.zip")
        try JXLZipArchive.writeZipFile(fileEntries: diskEntries, to: streamedZipURL, date: fixedDate)
        let streamedZip = try Data(contentsOf: streamedZipURL)
        XCTAssertEqual(streamedZip, expectedZip, "Streamed 100-file ZIP must match standard stored ZIP byte-for-byte")

        // 2. Import 100 files through JXLFilesService (`app.jpegxl.files-in-*`), stop/clear queue, verify ephemeral copies are removed while user originals remain untouched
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

        // 3. Panorama stitcher scales working height down safely when given 100 source frames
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

    // MARK: - Helpers

    private static func makeJPEGWithDateAndGPS(width: Int, height: Int) throws -> Data {
        // Synthesize a photographic-style gradient with subtle deterministic grain so
        // lossy VarDCT encoding beats lossless Modular on realistic pixel content.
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
}
