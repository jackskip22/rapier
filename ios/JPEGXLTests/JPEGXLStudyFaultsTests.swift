// SPDX-License-Identifier: MIT
// Regression tests for photo metadata preservation, Photos authorization levels,
// large-photo memory safety, async continuation gates, and ephemeral staging cleanup.
import CoreGraphics
import CoreLocation
import Foundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private actor StudyMockEngine: JXLEngineProtocol {
    private let cannedJXL: Data

    init(cannedJXL: Data = Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])) {
        self.cannedJXL = cannedJXL
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 64,
            height: options.longerSide ?? 48,
            kept: options.fidelity == .exact ? .pixels : .lossy,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: data.count,
            usedWebGPU: false,
            locationRemoved: options.removeLocation
        )
    }

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let count = ((try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 64,
            height: options.longerSide ?? 48,
            kept: options.fidelity == .exact ? .pixels : .lossy,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: count,
            usedWebGPU: false,
            locationRemoved: options.removeLocation
        )
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        JXLEncodeOutput(
            bytes: cannedJXL,
            width: 64,
            height: 48,
            kept: .jpegBytes,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: jpegData.count,
            usedWebGPU: false
        )
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data {
        Data()
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 180, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 64,
            height: 48,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: false,
            hasExif: true,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        true
    }
}

final class JPEGXLStudyFaultsTests: XCTestCase {
    private var tempDir: URL?

    override func setUpWithError() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-study-faults-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        tempDir = dir
    }

    override func tearDownWithError() throws {
        JXLPhotosService.setSaveHooksForTesting(nil)
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        tempDir = nil
    }

    private func requireTempDir() throws -> URL {
        try XCTUnwrap(tempDir)
    }

    private static func writeMetadataJPEG(
        to url: URL,
        width: Int = 64,
        height: Int = 48,
        dateTimeOriginal: String = "2026:11:18 14:22:09",
        offsetTimeOriginal: String = "+08:00",
        subsecOriginal: String = "250",
        latitude: Double = 31.9523,
        latitudeRef: String = "S",
        longitude: Double = 115.8613,
        longitudeRef: String = "E",
        altitude: Double = 14.5
    ) throws {
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let bmp = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue).union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: bmp.rawValue
        ) else {
            throw JXLError(code: "JXL_INPUT", message: "Could not create test bitmap context.")
        }
        ctx.setFillColor(red: 0.25, green: 0.45, blue: 0.75, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cg = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.9,
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone 16 Pro",
                kCGImagePropertyTIFFDateTime: dateTimeOriginal,
            ],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: dateTimeOriginal,
                kCGImagePropertyExifOffsetTimeOriginal: offsetTimeOriginal,
                kCGImagePropertyExifSubsecTimeOriginal: subsecOriginal,
            ],
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: latitude,
                kCGImagePropertyGPSLatitudeRef: latitudeRef,
                kCGImagePropertyGPSLongitude: longitude,
                kCGImagePropertyGPSLongitudeRef: longitudeRef,
                kCGImagePropertyGPSAltitude: altitude,
                kCGImagePropertyGPSAltitudeRef: 0,
            ],
        ]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_IO", message: "Could not finalize test JPEG.")
        }
    }

    func testExtractImageHeaderMetadataFromEXIFAndGPSWithoutAssetAccess() throws {
        let root = try requireTempDir()
        let jpgURL = root.appendingPathComponent("PerthHarbor.jpg")
        try Self.writeMetadataJPEG(to: jpgURL)

        let extracted = JXLPhotosService.extractImageHeaderMetadata(at: jpgURL)
        let date = try XCTUnwrap(extracted.creationDate)
        let loc = try XCTUnwrap(extracted.location)

        var cal = Calendar(identifier: .gregorian)
        cal.timeZone = TimeZone(secondsFromGMT: 8 * 3600)!
        let comps = cal.dateComponents([.year, .month, .day, .hour, .minute, .second], from: date)
        XCTAssertEqual(comps.year, 2026)
        XCTAssertEqual(comps.month, 11)
        XCTAssertEqual(comps.day, 18)
        XCTAssertEqual(comps.hour, 14)
        XCTAssertEqual(comps.minute, 22)
        XCTAssertEqual(comps.second, 9)

        XCTAssertEqual(loc.coordinate.latitude, -31.9523, accuracy: 0.0002)
        XCTAssertEqual(loc.coordinate.longitude, 115.8613, accuracy: 0.0002)
        XCTAssertEqual(loc.altitude, 14.5, accuracy: 0.01)
    }

    /// Puts an EXIF TIFF block into a JPEG's APP1 in place of the carrier's own, so ImageIO reads it as a photo's EXIF.
    private static func jpegCarryingEXIF(_ tiff: Data, carrier: Data) -> Data {
        let segLen = 2 + 6 + tiff.count
        var wrapped = Data([0xFF, 0xD8, 0xFF, 0xE1, UInt8((segLen >> 8) & 0xFF), UInt8(segLen & 0xFF)])
        wrapped.append(contentsOf: [0x45, 0x78, 0x69, 0x66, 0x00, 0x00])
        wrapped.append(tiff)
        let bytes = [UInt8](carrier)
        var cursor = 2
        while cursor + 4 <= bytes.count, bytes[cursor] == 0xFF {
            let marker = bytes[cursor + 1]
            if marker == 0xDA || marker == 0xD9 { break }
            let len = (Int(bytes[cursor + 2]) << 8) | Int(bytes[cursor + 3])
            if marker != 0xE1 {
                wrapped.append(contentsOf: bytes[cursor..<(cursor + 2 + len)])
            }
            cursor += 2 + len
        }
        if cursor < bytes.count {
            wrapped.append(contentsOf: bytes[cursor...])
        }
        return wrapped
    }

    func testNormalizedExifAndXMPPreserveMakerAppleStripGPSAndNormalizeAllEightOrientations() throws {
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: nil,
            width: 12,
            height: 8,
            bitsPerComponent: 8,
            bytesPerRow: 48,
            space: space,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ), let baseCG = ctx.makeImage() else {
            XCTFail("Could not create test CGImage")
            return
        }
        // A Live Photo ID is a 36-character UUID, which ImageIO stores in a fixed 36-byte field.
        let livePhotoID = "4F6A2E1C-8B3D-4E5F-9A7B-1C2D3E4F5A6B"

        for orientation in UInt32(1)...UInt32(8) {
            for includeGPS in [true, false] {
                var props: [CFString: Any] = [
                    kCGImageDestinationLossyCompressionQuality: 0.9,
                    kCGImagePropertyOrientation: orientation,
                    kCGImagePropertyTIFFDictionary: [
                        kCGImagePropertyTIFFMake: "Apple",
                        kCGImagePropertyTIFFModel: "iPhone 16 Pro",
                        kCGImagePropertyTIFFOrientation: orientation,
                    ],
                    kCGImagePropertyExifDictionary: [
                        kCGImagePropertyExifDateTimeOriginal: "2026:12:04 19:34:00",
                        kCGImagePropertyExifPixelXDimension: 4032,
                        kCGImagePropertyExifPixelYDimension: 3024,
                    ],
                    kCGImagePropertyMakerAppleDictionary: [
                        "17" as CFString: livePhotoID,
                    ],
                ]
                if includeGPS {
                    props[kCGImagePropertyGPSDictionary] = [
                        kCGImagePropertyGPSLatitude: 31.9523,
                        kCGImagePropertyGPSLatitudeRef: "S",
                        kCGImagePropertyGPSLongitude: 115.8613,
                        kCGImagePropertyGPSLongitudeRef: "E",
                    ]
                }

                let srcBuf = NSMutableData()
                let srcDest = try XCTUnwrap(CGImageDestinationCreateWithData(srcBuf, UTType.jpeg.identifier as CFString, 1, nil))
                CGImageDestinationAddImage(srcDest, baseCG, props as CFDictionary)
                XCTAssertTrue(CGImageDestinationFinalize(srcDest))
                let source = try XCTUnwrap(CGImageSourceCreateWithData(srcBuf as CFData, nil))
                let sourceProps = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])

                let expectedW = (orientation >= 5 && orientation <= 8) ? 1536 : 2048
                let expectedH = (orientation >= 5 && orientation <= 8) ? 2048 : 1536

                for removeLocation in [false, true] {
                    let label = "orientation \(orientation), GPS \(includeGPS), removeLocation \(removeLocation)"
                    let built = JXLImageAdmission.buildNormalizedExifTIFF(
                        from: sourceProps,
                        removeLocation: removeLocation,
                        targetWidth: expectedW,
                        targetHeight: expectedH
                    )
                    XCTAssertEqual(built.removedLocation, removeLocation && includeGPS, label)
                    let tiff = try XCTUnwrap(built.exif, label)
                    let wrapped = Self.jpegCarryingEXIF(tiff, carrier: srcBuf as Data)
                    let parsedSrc = try XCTUnwrap(CGImageSourceCreateWithData(wrapped as CFData, nil), label)
                    let parsed = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(parsedSrc, 0, nil) as? [CFString: Any], label)
                    XCTAssertEqual((parsed[kCGImagePropertyOrientation] as? UInt32) ?? 1, 1, label)
                    let parsedTIFF = parsed[kCGImagePropertyTIFFDictionary] as? [CFString: Any]
                    XCTAssertEqual((parsedTIFF?[kCGImagePropertyTIFFOrientation] as? Int) ?? 1, 1, label)
                    XCTAssertEqual(parsedTIFF?[kCGImagePropertyTIFFMake] as? String, "Apple", label)
                    let makerApple = parsed[kCGImagePropertyMakerAppleDictionary] as? [String: Any]
                    XCTAssertEqual(makerApple?["17"] as? String, livePhotoID, label)
                    let parsedExif = try XCTUnwrap(parsed[kCGImagePropertyExifDictionary] as? [CFString: Any], label)
                    XCTAssertEqual(parsedExif[kCGImagePropertyExifPixelXDimension] as? Int, expectedW, label)
                    XCTAssertEqual(parsedExif[kCGImagePropertyExifPixelYDimension] as? Int, expectedH, label)
                    let parsedGPS = parsed[kCGImagePropertyGPSDictionary] as? [CFString: Any]
                    if includeGPS && !removeLocation {
                        XCTAssertNotNil(parsedGPS?[kCGImagePropertyGPSLatitude], label)
                    } else {
                        XCTAssertTrue(parsedGPS == nil || parsedGPS?.isEmpty == true, label)
                    }

                    // Whatever XMP goes with the EXIF says orientation 1 and, when location is removed, has no GPS tag.
                    let xmp = JXLImageAdmission.extractNormalizedXMP(from: source, removeLocation: removeLocation)
                    if !removeLocation {
                        XCTAssertFalse(xmp.removedLocation, label)
                    }
                    if let xmpString = xmp.xmp {
                        let xmpMeta = try XCTUnwrap(CGImageMetadataCreateFromXMPData(Data(xmpString.utf8) as CFData), label)
                        XCTAssertEqual(
                            CGImageMetadataCopyStringValueWithPath(xmpMeta, nil, "tiff:Orientation" as CFString) as String?,
                            "1",
                            label
                        )
                        if removeLocation {
                            let gpsTags = ((CGImageMetadataCopyTags(xmpMeta) as? [CGImageMetadataTag]) ?? []).filter {
                                ((CGImageMetadataTagCopyName($0) as String?) ?? "").hasPrefix("GPS")
                            }
                            XCTAssertTrue(gpsTags.isEmpty, label)
                        }
                    }
                }
            }
        }
    }

    @MainActor
    func testQueuePersistsAndReconstructsPhotoMetadataAcrossRestart() async throws {
        let root = try requireTempDir()
        let jpgURL = root.appendingPathComponent("AlbumShot.jpg")
        try Self.writeMetadataJPEG(to: jpgURL)

        let imported = try JXLFilesService.importSecurityScopedURLs([jpgURL])
        XCTAssertEqual(imported.count, 1)
        let firstMeta = try XCTUnwrap(imported.first?.sourceMetadata)
        XCTAssertNotNil(firstMeta.creationDate)
        XCTAssertNotNil(firstMeta.location)

        let enriched = JXLImportedFile(
            id: imported[0].id,
            originalFilename: imported[0].originalFilename,
            stagedURL: imported[0].stagedURL,
            byteCount: imported[0].byteCount,
            sha256: imported[0].sha256,
            sourceMetadata: JXLAssetMetadata(
                localIdentifier: "asset-42",
                originalFilename: imported[0].originalFilename,
                uniformTypeIdentifier: UTType.jpeg.identifier,
                creationDate: firstMeta.creationDate,
                location: firstMeta.location,
                isFavorite: true,
                albumLocalIdentifiers: ["album-family", "album-holidays"]
            )
        )

        let queueDir = root.appendingPathComponent("QueueStore", isDirectory: true)
        let engine = StudyMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
        let added = queue.enqueueFiles([enriched], autoStart: true)
        XCTAssertEqual(added.count, 1)
        await queue.waitUntilIdle()

        let reloaded = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
        let item = try XCTUnwrap(reloaded.items.first)
        let resolved = item.resolvedAssetMetadata

        XCTAssertEqual(resolved.localIdentifier, "asset-42")
        XCTAssertEqual(resolved.creationDate, firstMeta.creationDate)
        XCTAssertEqual(try XCTUnwrap(resolved.location).coordinate.latitude, -31.9523, accuracy: 0.0002)
        XCTAssertEqual(try XCTUnwrap(resolved.location).coordinate.longitude, 115.8613, accuracy: 0.0002)
        XCTAssertTrue(resolved.isFavorite)
        XCTAssertEqual(resolved.albumLocalIdentifiers, ["album-family", "album-holidays"])
    }

    func testSaveAuthorizationRequestsAddOnlySkipsInaccessibleAlbumsAndTranslatesDenial() async throws {
        let root = try requireTempDir()
        let minimalJXL = Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])
        let jxlFileURL = root.appendingPathComponent("IMG_1001.jxl")
        try minimalJXL.write(to: jxlFileURL, options: .atomic)
        let requestedLock = NSLock()
        var requestedLevels: [PHAccessLevel] = []
        var sawCanAttachAlbums = true

        JXLPhotosService.setSaveHooksForTesting(JXLPhotosSaveHooks(
            authorizationStatus: { level in
                level == .addOnly ? .notDetermined : .denied
            },
            requestAuthorization: { level in
                requestedLock.lock()
                requestedLevels.append(level)
                requestedLock.unlock()
                return .authorized
            },
            performCreation: { _, targetUTI, finalName, meta, _, canAttach in
                requestedLock.lock()
                sawCanAttachAlbums = canAttach
                requestedLock.unlock()
                XCTAssertEqual(targetUTI, JXLUTType.jpegXL.identifier)
                XCTAssertEqual(finalName, "IMG_1001.jxl")
                XCTAssertEqual(meta?.isFavorite, true)
                return "created-addonly-1"
            }
        ))

        let savedID = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: jxlFileURL,
            preferredFilename: "IMG_1001.jxl",
            metadata: JXLAssetMetadata(
                originalFilename: "IMG_1001.JPG",
                isFavorite: true,
                albumLocalIdentifiers: ["album-unavailable-under-addonly"]
            )
        )
        XCTAssertEqual(savedID, "created-addonly-1")
        XCTAssertEqual(requestedLevels, [.addOnly])
        XCTAssertFalse(sawCanAttachAlbums)

        var invokedPerformOnDenied = false
        JXLPhotosService.setSaveHooksForTesting(JXLPhotosSaveHooks(
            authorizationStatus: { _ in .denied },
            requestAuthorization: { _ in .denied },
            performCreation: { _, _, _, _, _, _ in
                invokedPerformOnDenied = true
                return "unexpected"
            }
        ))

        do {
            _ = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
                fileURL: jxlFileURL,
                preferredFilename: "Blocked.jxl"
            )
            XCTFail("Expected JXL_PHOTOS_AUTH error when .addOnly is denied")
        } catch let err as JXLError {
            XCTAssertEqual(err.code, "JXL_PHOTOS_AUTH")
            XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: err), "Allow Photos access in Settings to save images.")
        }
        XCTAssertFalse(invokedPerformOnDenied)

        let userCancelErr = NSError(domain: "PHPhotosErrorDomain", code: 3072)
        XCTAssertTrue(JXLUserErrorFormatter.isUserCanceled(userCancelErr))
        let rawDeniedErr = NSError(domain: "PHPhotosErrorDomain", code: 3311)
        XCTAssertEqual(
            JXLUserErrorFormatter.plainMessage(for: rawDeniedErr),
            "Allow Photos access in Settings to save images."
        )
    }

    func testAnimationMakerDownsamples48MPSingleStillWithinBudgetAndFileSaveAvoidsDuplicateCopy() async throws {
        let root = try requireTempDir()
        let bigURL = root.appendingPathComponent("Camera48MP.jpg")
        try Self.writeMetadataJPEG(to: bigURL, width: 8_064, height: 6_048)

        let tightBudget = 6_000_000
        let imported = try JXLMakerMediaReader.readImageOrAnimation(at: bigURL, remainingBudget: tightBudget)
        XCTAssertEqual(imported.frames.count, 1)
        let frame = try XCTUnwrap(imported.frames.first)
        XCTAssertLessThanOrEqual(frame.picture.width * frame.picture.height, tightBudget)
        XCTAssertGreaterThan(frame.picture.width, 1_000)
        XCTAssertGreaterThan(frame.picture.height, 1_000)

        let diskJXLURL = root.appendingPathComponent("DirectOnDisk.jxl")
        let minimalJXL = Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])
        try minimalJXL.write(to: diskJXLURL, options: .atomic)

        var committedPath = ""
        JXLPhotosService.setSaveHooksForTesting(JXLPhotosSaveHooks(
            authorizationStatus: { _ in .authorized },
            requestAuthorization: { _ in .authorized },
            performCreation: { passedURL, targetUTI, finalName, _, _, _ in
                committedPath = passedURL.standardizedFileURL.path
                XCTAssertEqual(targetUTI, JXLUTType.jpegXL.identifier)
                XCTAssertEqual(finalName, "DirectOnDisk.jxl")
                return "saved-direct-url-1"
            }
        ))

        let savedID = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: diskJXLURL,
            preferredFilename: "DirectOnDisk.jxl"
        )
        XCTAssertEqual(savedID, "saved-direct-url-1")
        XCTAssertEqual(committedPath, diskJXLURL.standardizedFileURL.path)
    }

    func testContinuationGatePreventsDoubleResumeAndSettlesOnAbandonment() async throws {
        let value: Int = await withCheckedContinuation { (cont: CheckedContinuation<Int, Never>) in
            let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(returning: -1) })
            let firstApplied = gate.resume(returning: 42)
            let secondApplied = gate.resume(returning: 99)
            XCTAssertTrue(firstApplied)
            XCTAssertFalse(secondApplied)
        }
        XCTAssertEqual(value, 42)

        do {
            let _: Int = try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Int, Error>) in
                _ = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
            }
            XCTFail("Expected CancellationError when continuation gate deallocates unsettled")
        } catch is CancellationError {
        }

        let cancelFlag = NSLock()
        var canceledCount = 0
        let slot = JXLCancelHandleSlot<Int> { _ in
            cancelFlag.lock()
            canceledCount += 1
            cancelFlag.unlock()
        }
        slot.cancel()
        slot.install(7)
        slot.cancel()
        XCTAssertEqual(canceledCount, 1)
    }

    @MainActor
    func testAnimationMakerReplacingImportSettlesPendingVideoTrimContinuation() async throws {
        let root = try requireTempDir()
        let clipURL = root.appendingPathComponent("TrimWait.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(at: clipURL, width: 160, height: 120, frameCount: 6, fps: 6)

        let stillURL = root.appendingPathComponent("ReplacementStill.jpg")
        try Self.writeMetadataJPEG(to: stillURL, width: 64, height: 48)

        let makerVM = JXLAnimationMakerViewModel(engine: StudyMockEngine())
        makerVM.importFileURLs([clipURL])

        for _ in 0..<50 {
            if makerVM.pendingClip != nil { break }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertNotNil(makerVM.pendingClip)

        makerVM.importFileURLs([stillURL])
        for _ in 0..<50 {
            if !makerVM.isWorking && !makerVM.frames.isEmpty { break }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertNil(makerVM.pendingClip)
        XCTAssertEqual(makerVM.frames.count, 1)
    }

    @MainActor
    func testDropEphemeralCleanupSupersededOutputsAndAbandonedOrphanSweeps() async throws {
        let root = try requireTempDir()
        let tempRoot = FileManager.default.temporaryDirectory

        let dropDir = tempRoot.appendingPathComponent("app.jpegxl.drop-\(UUID().uuidString.lowercased())", isDirectory: true)
        let pasteDir = tempRoot.appendingPathComponent("app.jpegxl.paste-\(UUID().uuidString.lowercased())", isDirectory: true)
        let userDir = root.appendingPathComponent("UserOriginals", isDirectory: true)
        try FileManager.default.createDirectory(at: dropDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: pasteDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: userDir, withIntermediateDirectories: true)
        let droppedFile = dropDir.appendingPathComponent("Dropped.jpg")
        let pastedFile = pasteDir.appendingPathComponent("Paste-1.png")
        let userFile = userDir.appendingPathComponent("KeepMe.jpg")
        try Self.writeMetadataJPEG(to: droppedFile)
        try Self.writeMetadataJPEG(to: pastedFile)
        try Self.writeMetadataJPEG(to: userFile)

        JXLRootView.removeEphemeralStagingDirectories([dropDir, pasteDir, userDir])
        XCTAssertFalse(FileManager.default.fileExists(atPath: dropDir.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: pasteDir.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: userFile.path))

        let sharedRoot = root.appendingPathComponent("SharedQueue", isDirectory: true)
        let shared = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let pendingItem = try shared.stageFile(from: userFile, preferredFilename: "Pending.jpg")
        let staleStagingDir = sharedRoot.appendingPathComponent(".batch-crashed-half-session", isDirectory: true)
        try FileManager.default.createDirectory(at: staleStagingDir, withIntermediateDirectories: true)
        try Self.writeMetadataJPEG(to: staleStagingDir.appendingPathComponent("half.jpg"))
        let orphanSharedURL = shared.filesDirectory.appendingPathComponent("crashed-orphan.jpg")
        let referencedSharedURL = shared.filesDirectory.appendingPathComponent("claimed-by-queue.jpg")
        try Self.writeMetadataJPEG(to: orphanSharedURL)
        try Self.writeMetadataJPEG(to: referencedSharedURL)
        let twoHoursAgo = Date(timeIntervalSinceNow: -7_200)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: staleStagingDir.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: orphanSharedURL.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: referencedSharedURL.path)

        let prunedShared = shared.pruneOrphanedFiles(
            referencedPaths: [referencedSharedURL.path],
            olderThan: 3_600
        )
        XCTAssertEqual(prunedShared, 2)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleStagingDir.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: orphanSharedURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: referencedSharedURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: shared.resolvedURL(for: pendingItem).path))

        let staleDropDir = tempRoot.appendingPathComponent("app.jpegxl.drop-\(UUID().uuidString.lowercased())", isDirectory: true)
        let activeAutoDir = tempRoot.appendingPathComponent("app.jpegxl.auto-stage-\(UUID().uuidString.lowercased())", isDirectory: true)
        let staleExportZip = tempRoot.appendingPathComponent("app.jpegxl.export-\(UUID().uuidString.lowercased()).zip")
        defer {
            try? FileManager.default.removeItem(at: staleDropDir)
            try? FileManager.default.removeItem(at: activeAutoDir)
            try? FileManager.default.removeItem(at: staleExportZip)
        }
        try FileManager.default.createDirectory(at: staleDropDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: activeAutoDir, withIntermediateDirectories: true)
        let staleDropFile = staleDropDir.appendingPathComponent("Abandoned.jpg")
        let activeAutoFile = activeAutoDir.appendingPathComponent("InflightAuto.jpg")
        try Self.writeMetadataJPEG(to: staleDropFile)
        try Self.writeMetadataJPEG(to: activeAutoFile)
        try Data([0x50, 0x4B, 0x05, 0x06]).write(to: staleExportZip)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: staleDropFile.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: staleDropDir.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: activeAutoFile.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: activeAutoDir.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: staleExportZip.path)

        let queueStore = root.appendingPathComponent("SweepQueue", isDirectory: true)
        let queue = JXLConversionQueue(engine: StudyMockEngine(), storageDirectory: queueStore, sharedContainer: shared)
        _ = queue.sweepAbandonedEphemeralFiles(
            additionalProtectedPaths: [activeAutoFile.path, referencedSharedURL.path],
            olderThan: 3_600
        )
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleDropDir.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleExportZip.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: activeAutoFile.path))

        let glitchVM = JXLGlitchViewModel(engine: StudyMockEngine())
        glitchVM.loadFileURL(userFile)
        for _ in 0..<50 {
            if glitchVM.hasPicture { break }
            try await Task.sleep(for: .milliseconds(40))
        }
        XCTAssertTrue(glitchVM.hasPicture)
        glitchVM.captureGlitch()
        for _ in 0..<50 {
            if !glitchVM.isCapturing && glitchVM.captured != nil { break }
            try await Task.sleep(for: .milliseconds(40))
        }
        let capturedURL = try XCTUnwrap(glitchVM.captured?.jxlFileURL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: capturedURL.path))
        glitchVM.effort = 5
        XCTAssertNil(glitchVM.captured)
        XCTAssertFalse(FileManager.default.fileExists(atPath: capturedURL.path))
    }

    @MainActor
    func testBackgroundTaskHelperBuildsUniqueCPUOnlyPermittedIdentifiersAndFinishesCleanly() throws {
        let bundleID = Bundle.main.bundleIdentifier ?? "app.jpegxl"
        let importHelper = JXLBackgroundTask(operation: "import", bundlePrefix: bundleID)
        let firstImport = importHelper.makeRequest(token: "first", title: "Importing Photos", subtitle: "0 / 2")
        let secondImport = importHelper.makeRequest(token: "second", title: "Importing Photos", subtitle: "1 / 2")
        XCTAssertEqual(firstImport.identifier, "\(bundleID).import.first")
        XCTAssertNotEqual(firstImport.identifier, secondImport.identifier)
        XCTAssertFalse(firstImport.identifier.contains("*"))
        XCTAssertEqual(firstImport.strategy, .fail)
        XCTAssertTrue(firstImport.requiredResources.isEmpty)

        let convertHelper = JXLBackgroundTask(operation: "convert", bundlePrefix: bundleID)
        let convertReq = convertHelper.makeRequest(token: "batch", title: "Converting to JPEG XL", subtitle: "3 remaining")
        XCTAssertEqual(convertReq.identifier, "\(bundleID).convert.batch")
        XCTAssertEqual(convertReq.strategy, .fail)
        XCTAssertTrue(convertReq.requiredResources.isEmpty)

        if let permitted = Bundle.main.object(forInfoDictionaryKey: "BGTaskSchedulerPermittedIdentifiers") as? [String] {
            XCTAssertTrue(permitted.contains("\(bundleID).import.*"))
            XCTAssertTrue(permitted.contains("\(bundleID).convert.*"))
            XCTAssertTrue(permitted.contains(JXLConversionQueue.processingTaskIdentifier))
        }

        importHelper.start(title: "Importing Photos", subtitle: "0 / 1", submitContinuedTask: false) {}
        importHelper.finish(success: true)
        XCTAssertFalse(importHelper.isActive)
    }
}
