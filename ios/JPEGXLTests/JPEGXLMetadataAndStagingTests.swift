// SPDX-License-Identifier: MIT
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

final class JPEGXLMetadataAndStagingTests: XCTestCase {
    private var tempDir: URL?

    override func setUpWithError() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-study-faults-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        tempDir = dir
    }

    override func tearDownWithError() throws {
        JXLTestEnvironment.update { $0.photosSaveHooks = nil }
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

                    if let xmpString = JXLImageAdmission.extractNormalizedXMP(from: source) {
                        let xmpMeta = try XCTUnwrap(CGImageMetadataCreateFromXMPData(Data(xmpString.utf8) as CFData), label)
                        XCTAssertEqual(
                            CGImageMetadataCopyStringValueWithPath(xmpMeta, nil, "tiff:Orientation" as CFString) as String?,
                            "1",
                            label
                        )
                    }
                }
            }
        }
    }

    func testDecodedPicturesStandUprightInEveryOrientation() throws {
        let width = 48, height = 32
        var pixels = [UInt8]()
        for y in 0..<height {
            for x in 0..<width {
                switch (y < height / 2, x < width / 2) {
                case (true, true): pixels += [255, 0, 0, 255]
                case (true, false): pixels += [0, 255, 0, 255]
                case (false, true): pixels += [0, 0, 255, 255]
                case (false, false): pixels += [255, 255, 255, 255]
                }
            }
        }
        let provider = try XCTUnwrap(CGDataProvider(data: Data(pixels) as CFData))
        let stored = try XCTUnwrap(CGImage(
            width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: width * 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
            provider: provider, decode: nil, shouldInterpolate: false, intent: .defaultIntent
        ))
        let seen: [UInt32: String] = [
            1: "RGBW", 2: "GRWB", 3: "WBGR", 4: "BWRG",
            5: "RBGW", 6: "BRWG", 7: "WGBR", 8: "GWRB",
        ]
        for (orientation, expected) in seen.sorted(by: { $0.key < $1.key }) {
            let file = NSMutableData()
            let destination = try XCTUnwrap(CGImageDestinationCreateWithData(file, UTType.tiff.identifier as CFString, 1, nil))
            CGImageDestinationAddImage(destination, stored, [
                kCGImagePropertyOrientation: orientation,
                kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFOrientation: orientation],
            ] as CFDictionary)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            let admitted = try JXLImageAdmission.admit(data: file as Data, fileName: "turned.tiff", preserveProRAWDNG: false)
            guard case .decodedPixels(let rgba, let w, let h, let depth, _, _, _, _, _, _, _, _) = admitted else {
                XCTFail("orientation \(orientation) was not decoded"); continue
            }
            XCTAssertEqual(depth, 8)
            XCTAssertEqual(w, orientation >= 5 ? height : width, "orientation \(orientation)")
            XCTAssertEqual(h, orientation >= 5 ? width : height, "orientation \(orientation)")
            let corners = [(4, 4), (w - 5, 4), (4, h - 5), (w - 5, h - 5)].map { x, y -> Character in
                let at = (y * w + x) * 4
                switch (rgba[at] > 128, rgba[at + 1] > 128, rgba[at + 2] > 128) {
                case (true, false, false): return "R"
                case (false, true, false): return "G"
                case (false, false, true): return "B"
                case (true, true, true): return "W"
                default: return "?"
                }
            }
            XCTAssertEqual(String(corners), expected, "orientation \(orientation)")
        }
    }

    func testBT2020PictureKeepsItsOwnCurve() throws {
        let space = try XCTUnwrap(CGColorSpace(name: CGColorSpace.itur_2020))
        let declared = JXLImageAdmission.resolveColorDeclaration(for: space)
        XCTAssertNil(declared.transferFunction)
        XCTAssertEqual(declared.icc, space.copyICCData() as Data?)
        XCTAssertNotNil(declared.icc)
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
        let requestedLevels = JXLMutexBox<[PHAccessLevel]>([])
        let sawCanAttachAlbums = JXLMutexBox(true)

        JXLTestEnvironment.update { $0.photosSaveHooks = JXLPhotosSaveHooks(
            authorizationStatus: { level in
                level == .addOnly ? .notDetermined : .denied
            },
            requestAuthorization: { level in
                requestedLevels.withLock { $0.append(level) }
                return .authorized
            },
            performCreation: { _, targetUTI, finalName, meta, _, canAttach in
                sawCanAttachAlbums.withLock { $0 = canAttach }
                XCTAssertEqual(targetUTI, JXLUTType.jpegXL.identifier)
                XCTAssertEqual(finalName, "IMG_1001.jxl")
                XCTAssertEqual(meta?.isFavorite, true)
                return "created-addonly-1"
            }
        ) }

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
        XCTAssertEqual(requestedLevels.withLock { $0 }, [.addOnly])
        XCTAssertFalse(sawCanAttachAlbums.withLock { $0 })

        let invokedPerformOnDenied = JXLMutexBox(false)
        JXLTestEnvironment.update { $0.photosSaveHooks = JXLPhotosSaveHooks(
            authorizationStatus: { _ in .denied },
            requestAuthorization: { _ in .denied },
            performCreation: { _, _, _, _, _, _ in
                invokedPerformOnDenied.withLock { $0 = true }
                return "unexpected"
            }
        ) }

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
        XCTAssertFalse(invokedPerformOnDenied.withLock { $0 })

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

        let committedPath = JXLMutexBox("")
        JXLTestEnvironment.update { $0.photosSaveHooks = JXLPhotosSaveHooks(
            authorizationStatus: { _ in .authorized },
            requestAuthorization: { _ in .authorized },
            performCreation: { passedURL, targetUTI, finalName, _, _, _ in
                committedPath.withLock { $0 = passedURL.standardizedFileURL.path }
                XCTAssertEqual(targetUTI, JXLUTType.jpegXL.identifier)
                XCTAssertEqual(finalName, "DirectOnDisk.jxl")
                return "saved-direct-url-1"
            }
        ) }

        let savedID = try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: diskJXLURL,
            preferredFilename: "DirectOnDisk.jxl"
        )
        XCTAssertEqual(savedID, "saved-direct-url-1")
        XCTAssertEqual(committedPath.withLock { $0 }, diskJXLURL.standardizedFileURL.path)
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

        let canceledCount = JXLMutexBox(0)
        let slot = JXLCancelHandleSlot<Int> { _ in
            canceledCount.withLock { $0 += 1 }
        }
        slot.cancel()
        slot.install(7)
        slot.cancel()
        XCTAssertEqual(canceledCount.withLock { $0 }, 1)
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

    private static func makeNoisyPNG(width: Int, height: Int) throws -> Data {
        var pixels = [UInt8](repeating: 255, count: width * height * 4)
        var state: UInt32 = 0x9E37_79B9
        for idx in stride(from: 0, to: pixels.count, by: 4) {
            state = state &* 1_664_525 &+ 1_013_904_223
            pixels[idx] = UInt8((state / 65_536) & 0xFF)
            pixels[idx + 1] = UInt8((state / 256) & 0xFF)
            pixels[idx + 2] = UInt8(state & 0xFF)
        }
        let space = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()
        let provider = try XCTUnwrap(CGDataProvider(data: Data(pixels) as CFData))
        let cg = try XCTUnwrap(CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        return try XCTUnwrap(UIImage(cgImage: cg).pngData())
    }

    func testCancelingBlockedWorkerReleasesEngineTurnImmediatelyAndRunsNextEncode() async throws {
        let engine = JXLEngine()
        try await engine.warmUp()

        let heavyPNG = try Self.makeNoisyPNG(width: 512, height: 512)
        let smallPNG = try Self.makeNoisyPNG(width: 32, height: 24)

        let started = expectation(description: "Heavy Wasm encode entered worker")
        let startedBox = JXLTestExpectationBox(started)
        await engine.setOnJobStarted { _ in
            startedBox.fulfill()
        }

        let heavyTask = Task {
            try await engine.encode(
                heavyPNG,
                fileName: "Heavy512.png",
                options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 9, allowWebGPU: false),
                onProgress: nil
            )
        }

        await fulfillment(of: [started], timeout: 15.0)
        await engine.setOnJobStarted(nil)

        let cancelStart = ContinuousClock.now
        heavyTask.cancel()
        do {
            _ = try await heavyTask.value
            XCTFail("Canceled encode must throw CancellationError")
        } catch is CancellationError {
        }
        let cancelElapsed = ContinuousClock.now - cancelStart
        XCTAssertLessThan(cancelElapsed, .milliseconds(500))

        let nextOut = try await engine.encode(
            smallPNG,
            fileName: "FollowUp.png",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3, allowWebGPU: false),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(nextOut.bytes))
        let heldPayloads = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(heldPayloads, 0)
    }

    private static func makeSampleJPEG(width: Int = 64, height: Int = 48) throws -> Data {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let img = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: fmt).image { ctx in
            UIColor(red: 0.72, green: 0.36, blue: 0.24, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try XCTUnwrap(img.jpegData(compressionQuality: 0.9))
    }

    @MainActor
    func testSharedContainerSinglePassHashAndIngestHonorsSavedSmallerPreferences() throws {
        let root = try requireTempDir()
        let suiteName = "app.jpegxl.telegram-audit.share.\(UUID().uuidString.lowercased())"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suiteName))
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let prefs = JXLConverterPreferences(
            qualityNumber: 90,
            smallerQuality: 90,
            effort: 5,
            sizeLimitEnabled: true,
            sizeLimitChoice: .kb250,
            longerSide: .px1280,
            removeLocation: true,
            progressive: true,
            downsizeLargeImages: true
        )
        prefs.save(to: defaults)

        let jpegBytes = try Self.makeSampleJPEG(width: 96, height: 72)
        let srcURL = root.appendingPathComponent("SharedSmaller.jpg")
        try jpegBytes.write(to: srcURL, options: .atomic)

        let container = JXLSharedContainer(overrideRootDirectory: root.appendingPathComponent("SharedGroup", isDirectory: true))
        let staged = try container.stageFile(from: srcURL, preferredFilename: "SharedSmaller.jpg")
        XCTAssertEqual(staged.byteCount, jpegBytes.count)
        XCTAssertEqual(staged.sha256, JXLDigest.sha256Hex(jpegBytes))

        let queue = JXLConversionQueue(
            engine: StudyMockEngine(),
            storageDirectory: root.appendingPathComponent("SharedQueueHost", isDirectory: true),
            sharedContainer: container
        )
        let count = queue.ingestSharedExtensionQueue(userDefaults: defaults, autoStart: false)
        XCTAssertEqual(count, 1)

        let item = try XCTUnwrap(queue.items.first)
        XCTAssertEqual(item.options.fidelity, .lossy(quality: 90))
        XCTAssertEqual(item.options.jpegMode, .reencodePixels)
        XCTAssertEqual(item.options.effort, 5)
        XCTAssertEqual(item.options.maxBytes, 250_000)
        XCTAssertEqual(item.options.longerSide, 1280)
        XCTAssertTrue(item.options.removeLocation)
        XCTAssertTrue(item.options.progressive)
    }

    @MainActor
    func testDurableBackupExcludedStagingPathRebasingAndStaleOrphanSweep() throws {
        let root = try requireTempDir()
        let durableRoot = JXLFilesService.durableStagingRootDirectory()
        let resourceValues = try durableRoot.resourceValues(forKeys: [.isExcludedFromBackupKey])
        XCTAssertEqual(resourceValues.isExcludedFromBackup, true)

        let jpegBytes = try Self.makeSampleJPEG(width: 48, height: 36)
        let originalURL = root.appendingPathComponent("UserOriginal.jpg")
        try jpegBytes.write(to: originalURL, options: .atomic)

        let imported = try JXLFilesService.importSecurityScopedURLs([originalURL])
        let stagedFile = try XCTUnwrap(imported.first)
        let stagedFolder = stagedFile.stagedURL.deletingLastPathComponent()
        XCTAssertTrue(stagedFolder.standardizedFileURL.path.hasPrefix(durableRoot.standardizedFileURL.path))

        let staleRotatedPath = "/var/mobile/Containers/Data/Application/OLD-UUID-9999/Library/Application Support/app.jpegxl.staging/"
            + stagedFolder.lastPathComponent + "/" + stagedFile.stagedURL.lastPathComponent
        XCTAssertEqual(JXLContainerPathRebaser.rebasePath(staleRotatedPath), stagedFile.stagedURL.path)

        let sweepRoot = root.appendingPathComponent("SweepArena", isDirectory: true)
        let staleOrphan = sweepRoot.appendingPathComponent("app.jpegxl.picker-stale", isDirectory: true)
        let freshUnqueued = sweepRoot.appendingPathComponent("app.jpegxl.picker-fresh", isDirectory: true)
        try FileManager.default.createDirectory(at: staleOrphan, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: freshUnqueued, withIntermediateDirectories: true)
        let staleFile = staleOrphan.appendingPathComponent("orphan.jpg")
        try jpegBytes.write(to: staleFile, options: .atomic)
        let pastDate = Date(timeIntervalSinceNow: -3_600)
        try FileManager.default.setAttributes([.modificationDate: pastDate], ofItemAtPath: staleFile.path)
        try FileManager.default.setAttributes([.modificationDate: pastDate], ofItemAtPath: staleOrphan.path)

        let queue = JXLConversionQueue(
            engine: StudyMockEngine(),
            storageDirectory: root.appendingPathComponent("DurableQueue", isDirectory: true)
        )
        _ = queue.enqueueFiles(imported, autoStart: false)

        _ = queue.sweepStaleUnreferencedStagingDirectories(in: [durableRoot], minimumAge: 600, now: Date())
        let swept = queue.sweepStaleUnreferencedStagingDirectories(in: [sweepRoot, durableRoot], minimumAge: 600, now: Date())
        XCTAssertEqual(swept, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleOrphan.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: freshUnqueued.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: stagedFile.stagedURL.path))

        queue.stop()
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedFolder.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: originalURL.path))
    }

    private static func makeJPEGWithEXIFDateAndGPS() throws -> Data {
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        fmt.opaque = true
        let img = UIGraphicsImageRenderer(size: CGSize(width: 48, height: 32), format: fmt).image { ctx in
            UIColor(red: 0.25, green: 0.55, blue: 0.78, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 48, height: 32))
        }
        let cg = try XCTUnwrap(img.cgImage)
        let out = NSMutableData()
        let dst = try XCTUnwrap(CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil))
        let props: [CFString: Any] = [
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: "2024:07:14 18:32:10",
                kCGImagePropertyExifOffsetTimeOriginal: "+08:00",
            ],
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 31.9505,
                kCGImagePropertyGPSLatitudeRef: "S",
                kCGImagePropertyGPSLongitude: 115.8605,
                kCGImagePropertyGPSLongitudeRef: "E",
                kCGImagePropertyGPSAltitude: 22.5,
                kCGImagePropertyGPSAltitudeRef: 0,
            ],
        ]
        CGImageDestinationAddImage(dst, cg, props as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dst))
        return out as Data
    }

    @MainActor
    func testManualSaveMetadataExtractionAndQueuePersistenceWithoutOverloadingAutoAssetIdentifier() throws {
        let root = try requireTempDir()
        let jpegWithEXIF = try Self.makeJPEGWithEXIFDateAndGPS()
        let srcURL = root.appendingPathComponent("FremantleSunset.jpg")
        try jpegWithEXIF.write(to: srcURL, options: .atomic)

        let extracted = try XCTUnwrap(JXLPhotosService.extractEmbeddedMetadata(at: srcURL))
        let expectedDate = try XCTUnwrap(ISO8601DateFormatter().date(from: "2024-07-14T18:32:10+08:00"))
        let actualDate = try XCTUnwrap(extracted.creationDate)
        XCTAssertEqual(actualDate.timeIntervalSince1970, expectedDate.timeIntervalSince1970, accuracy: 0.5)

        var colonless = jpegWithEXIF
        let written = try XCTUnwrap(colonless.range(of: Data("+08:00\0".utf8)))
        colonless.replaceSubrange(written, with: Data("+0800\0\0".utf8))
        let colonlessURL = root.appendingPathComponent("Colonless.jpg")
        try colonless.write(to: colonlessURL)
        let colonlessDate = try XCTUnwrap(JXLPhotosService.extractEmbeddedMetadata(at: colonlessURL)?.creationDate)
        XCTAssertEqual(colonlessDate.timeIntervalSince1970, expectedDate.timeIntervalSince1970, accuracy: 0.5)

        let loc = try XCTUnwrap(extracted.location)
        XCTAssertEqual(loc.coordinate.latitude, -31.9505, accuracy: 0.0005)
        XCTAssertEqual(loc.coordinate.longitude, 115.8605, accuracy: 0.0005)
        XCTAssertEqual(loc.altitude, 22.5, accuracy: 0.1)

        let imported = try JXLFilesService.importSecurityScopedURLs([srcURL])
        let file = try XCTUnwrap(imported.first)
        defer { try? FileManager.default.removeItem(at: file.stagedURL.deletingLastPathComponent()) }

        var richMeta = extracted
        richMeta.localIdentifier = "picked-phasset-123"
        richMeta.isFavorite = true
        richMeta.albumLocalIdentifiers = ["album-summer-2024"]

        let queueRoot = root.appendingPathComponent("ManualMetaQueue", isDirectory: true)
        let queue = JXLConversionQueue(engine: StudyMockEngine(), storageDirectory: queueRoot)
        _ = queue.enqueueFiles(
            [file],
            sourcePhotoMetadata: [file.id: JXLStoredPhotoMetadata(richMeta)],
            autoStart: false
        )

        let reloadedQueue = JXLConversionQueue(engine: StudyMockEngine(), storageDirectory: queueRoot)
        let item = try XCTUnwrap(reloadedQueue.items.first)
        XCTAssertNil(item.sourceAssetLocalIdentifier)

        let resolved = try XCTUnwrap(JXLConvertViewModel.resolveMetadataForPhotoLibrarySave(for: item))
        XCTAssertTrue(resolved.isFavorite)
        XCTAssertEqual(resolved.albumLocalIdentifiers, ["album-summer-2024"])
        let resolvedDate = try XCTUnwrap(resolved.creationDate)
        XCTAssertEqual(resolvedDate.timeIntervalSince1970, expectedDate.timeIntervalSince1970, accuracy: 0.5)
        let resolvedLoc = try XCTUnwrap(resolved.location)
        XCTAssertEqual(resolvedLoc.coordinate.latitude, -31.9505, accuracy: 0.0005)
        XCTAssertEqual(resolvedLoc.coordinate.longitude, 115.8605, accuracy: 0.0005)
        reloadedQueue.stop()
    }

    @MainActor
    func testPanoramaCameraSafeCaptureUndoYawRestorationAndSceneScratchCleanup() async throws {
        let controller = JXLPanoramaCameraController()
        defer { controller.stop(discardCaptures: true) }

        controller.captureShot()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertFalse(controller.isCapturing)

        let jpeg = try Self.makeSampleJPEG(width: 64, height: 48)
        let s1 = controller.captureDir.appendingPathComponent("shot-01.jpg")
        let s2 = controller.captureDir.appendingPathComponent("shot-02.jpg")
        let s3 = controller.captureDir.appendingPathComponent("shot-03.jpg")
        try jpeg.write(to: s1, options: .atomic)
        try jpeg.write(to: s2, options: .atomic)
        try jpeg.write(to: s3, options: .atomic)

        controller.recordCapturedShot(url: s1, thumb: UIImage(data: jpeg), yaw: 0.15)
        controller.recordCapturedShot(url: s2, thumb: UIImage(data: jpeg), yaw: 0.74)
        controller.recordCapturedShot(url: s3, thumb: UIImage(data: jpeg), yaw: 1.33)
        XCTAssertEqual(controller.lastShotYawRadians ?? -1, 1.33, accuracy: 0.0001)

        controller.undoLastShot()
        XCTAssertEqual(controller.capturedURLs.count, 2)
        XCTAssertFalse(FileManager.default.fileExists(atPath: s3.path))
        XCTAssertEqual(controller.lastShotYawRadians ?? -1, 0.74, accuracy: 0.0001)

        let handedOff = controller.handOffCapturedURLs()
        let captureFolder = controller.captureDir
        XCTAssertTrue(FileManager.default.fileExists(atPath: captureFolder.path))

        var sceneVM: JXLSceneViewModel? = JXLSceneViewModel(engine: StudyMockEngine())
        let sceneStageDir = try XCTUnwrap(sceneVM?.stagingDirectory)
        sceneVM?.importFileURLs(
            handedOff,
            append: false,
            autoStitch: false,
            cleanupSourceDirectoriesAfterCopy: [captureFolder]
        )

        let deadline = Date().addingTimeInterval(5.0)
        while Date() < deadline {
            if sceneVM?.sourceFrames.count == 2 && !FileManager.default.fileExists(atPath: captureFolder.path) {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertFalse(FileManager.default.fileExists(atPath: captureFolder.path))
        XCTAssertEqual(sceneVM?.sourceFrames.count, 2)
        let firstStagedURL = try XCTUnwrap(sceneVM?.sourceFrames.first?.fileURL)
        XCTAssertTrue(FileManager.default.fileExists(atPath: firstStagedURL.path))

        sceneVM?.startOver()
        XCTAssertFalse(FileManager.default.fileExists(atPath: firstStagedURL.path))

        sceneVM = nil
        XCTAssertFalse(FileManager.default.fileExists(atPath: sceneStageDir.path))
    }

    @MainActor
    func testAnimationMakerClipContinuationSupersedingAndMakerGlitchSupersededOutputCleanup() async throws {
        let root = try requireTempDir()
        let engine = JXLEngine()
        try await engine.warmUp()

        let clip1URL = root.appendingPathComponent("ClipOne.mp4")
        let clip2URL = root.appendingPathComponent("ClipTwo.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(at: clip1URL, width: 160, height: 120, frameCount: 8, fps: 8)
        try await JXLMakerMediaReader.makeSyntheticMP4Video(at: clip2URL, width: 192, height: 144, frameCount: 8, fps: 8)

        let makerVM = JXLAnimationMakerViewModel(engine: engine)
        makerVM.effort = 3
        makerVM.importFileURLs([clip1URL])

        let firstClipDeadline = Date().addingTimeInterval(15.0)
        while makerVM.pendingClip == nil && Date() < firstClipDeadline {
            try await Task.sleep(for: .milliseconds(30))
        }
        let firstPending = try XCTUnwrap(makerVM.pendingClip)
        let firstStagingFolder = firstPending.url.deletingLastPathComponent()
        XCTAssertEqual(firstPending.filename, "ClipOne.mp4")

        makerVM.importFileURLs([clip2URL])
        let secondClipDeadline = Date().addingTimeInterval(15.0)
        while makerVM.pendingClip?.filename != "ClipTwo.mp4" && Date() < secondClipDeadline {
            try await Task.sleep(for: .milliseconds(30))
        }
        let secondPending = try XCTUnwrap(makerVM.pendingClip)
        XCTAssertEqual(secondPending.filename, "ClipTwo.mp4")
        XCTAssertFalse(FileManager.default.fileExists(atPath: firstStagingFolder.path))

        makerVM.cancelVideoClip()
        XCTAssertNil(makerVM.pendingClip)

        let frameA = root.appendingPathComponent("Frame1.png")
        let frameB = root.appendingPathComponent("Frame2.png")
        try Self.makeNoisyPNG(width: 32, height: 24).write(to: frameA, options: .atomic)
        try Self.makeNoisyPNG(width: 32, height: 24).write(to: frameB, options: .atomic)

        makerVM.importFileURLs([frameA, frameB])
        let loadDeadline = Date().addingTimeInterval(10.0)
        while (makerVM.frames.count < 2 || makerVM.isWorking) && Date() < loadDeadline {
            try await Task.sleep(for: .milliseconds(30))
        }
        XCTAssertEqual(makerVM.frames.count, 2)

        makerVM.makeAnimatedJPEGXL()
        let makeDeadline = Date().addingTimeInterval(20.0)
        while (makerVM.result == nil || makerVM.isWorking) && Date() < makeDeadline {
            try await Task.sleep(for: .milliseconds(30))
        }
        let encodedMaker = try XCTUnwrap(makerVM.result)
        let makerOutURL = encodedMaker.fileURL
        XCTAssertEqual(makerOutURL.lastPathComponent, "Frame1.jxl")
        XCTAssertTrue(FileManager.default.fileExists(atPath: makerOutURL.path))

        makerVM.effort = 4
        XCTAssertNil(makerVM.result)
        XCTAssertFalse(FileManager.default.fileExists(atPath: makerOutURL.path))

        let glitchVM = JXLGlitchViewModel(engine: engine)
        glitchVM.effort = 3
        let sampleImg = try XCTUnwrap(UIImage(data: Self.makeNoisyPNG(width: 48, height: 48)))
        glitchVM.applyPastedUIImage(sampleImg, stem: "GlitchSample")
        let renderDeadline = Date().addingTimeInterval(5.0)
        while !glitchVM.hasPicture && Date() < renderDeadline {
            try await Task.sleep(for: .milliseconds(25))
        }
        glitchVM.captureGlitch()
        let glitchDeadline = Date().addingTimeInterval(20.0)
        while (glitchVM.captured == nil || glitchVM.isCapturing) && Date() < glitchDeadline {
            try await Task.sleep(for: .milliseconds(30))
        }
        let capturedGlitch = try XCTUnwrap(glitchVM.captured)
        let glitchOutURL = capturedGlitch.jxlFileURL
        XCTAssertEqual(glitchOutURL.lastPathComponent, "GlitchSample-glitch.jxl")
        XCTAssertTrue(FileManager.default.fileExists(atPath: glitchOutURL.path))

        glitchVM.setStrength(0.5, for: glitchVM.chosenSegmentID)
        XCTAssertNil(glitchVM.captured)
        XCTAssertFalse(FileManager.default.fileExists(atPath: glitchOutURL.path))
    }

    @MainActor
    func testConfirmedPasteAndDropScratchCleanupAndThumbnailCacheMemoryWarningTrim() async throws {
        let root = try requireTempDir()
        let engine = StudyMockEngine()
        let queue = JXLConversionQueue(
            engine: engine,
            storageDirectory: root.appendingPathComponent("PasteDropQueue", isDirectory: true)
        )
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: nil, autoConverter: nil)

        let dropDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.drop-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: dropDir, withIntermediateDirectories: true)
        let droppedFile = dropDir.appendingPathComponent("DroppedSample.jpg")
        try Self.makeSampleJPEG(width: 48, height: 36).write(to: droppedFile, options: .atomic)

        await vm.handleImportedURLsAsync([droppedFile], ephemeralSourceDirectories: [dropDir])
        XCTAssertFalse(FileManager.default.fileExists(atPath: dropDir.path))
        XCTAssertEqual(queue.items.count, 1)
        queue.stop()

        let thumbImgURL = root.appendingPathComponent("ThumbTarget.jpg")
        try Self.makeSampleJPEG(width: 120, height: 90).write(to: thumbImgURL, options: .atomic)

        let thumbs = JXLThumbnails(maxCount: 16, maxCostBytes: 4 * 1_048_576)
        let rendered = thumbs.image(atPath: thumbImgURL.path, maxPixel: 64)
        XCTAssertNotNil(rendered)
        XCTAssertNotNil(thumbs.cachedImageForTesting(atPath: thumbImgURL.path, maxPixel: 64))

        NotificationCenter.default.post(name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
        XCTAssertNil(thumbs.cachedImageForTesting(atPath: thumbImgURL.path, maxPixel: 64))
    }

    @MainActor
    func testPendingBatchesAndQueuePreserveStateAcrossTransientLockErrorsWhileRemovingCorruptBatches() async throws {
        let root = try requireTempDir()
        let photoURL = root.appendingPathComponent("LockedShare.jpg")
        try Self.writeMetadataJPEG(to: photoURL)

        let sharedRoot = root.appendingPathComponent("SharedInbox", isDirectory: true)
        let shared = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let item = try shared.stageFile(from: photoURL, preferredFilename: "LockedShare.jpg")
        let batchDir = sharedRoot.appendingPathComponent("batch-\(item.batchID)", isDirectory: true)
        XCTAssertTrue(FileManager.default.fileExists(atPath: batchDir.path))

        let eperm = NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
        XCTAssertTrue(JXLScopedFileAccess.isTransientReadUnavailableError(eperm))
        let whileEperm = shared.pendingBatches { _ in throw eperm }
        XCTAssertTrue(whileEperm.isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: batchDir.path))

        let cocoaPerm = NSError(domain: NSCocoaErrorDomain, code: NSFileReadNoPermissionError)
        XCTAssertTrue(JXLScopedFileAccess.isTransientReadUnavailableError(cocoaPerm))
        let whileCocoaPerm = shared.pendingBatches { _ in throw cocoaPerm }
        XCTAssertTrue(whileCocoaPerm.isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: batchDir.path))

        let unlockedBatches = shared.pendingBatches()
        XCTAssertEqual(unlockedBatches.count, 1)
        XCTAssertEqual(unlockedBatches.first?.items.first?.id, item.id)

        let corruptDir = sharedRoot.appendingPathComponent("batch-corrupt", isDirectory: true)
        try FileManager.default.createDirectory(at: corruptDir, withIntermediateDirectories: true)
        try Data("{corrupt".utf8).write(to: corruptDir.appendingPathComponent("manifest.json"))
        _ = shared.pendingBatches()
        XCTAssertFalse(FileManager.default.fileExists(atPath: corruptDir.path))

        let queueDir = root.appendingPathComponent("LockedQueue", isDirectory: true)
        let imported = try JXLFilesService.importSecurityScopedURLs([photoURL])
        let engine = StudyMockEngine()
        let initialQueue = JXLConversionQueue(engine: engine, storageDirectory: queueDir, sharedContainer: shared)
        _ = initialQueue.enqueueFiles(imported, autoStart: false)
        XCTAssertEqual(initialQueue.items.count, 1)
        let stateFile = queueDir.appendingPathComponent("queue-state.json")
        let savedBytesBeforeLock = try Data(contentsOf: stateFile)

        let lockedQueue = JXLConversionQueue(
            engine: engine,
            storageDirectory: queueDir,
            sharedContainer: shared,
            stateReadOverride: { _ in throw eperm }
        )
        XCTAssertTrue(lockedQueue.isStateLoadDeferredForTesting)
        XCTAssertTrue(lockedQueue.items.isEmpty)
        XCTAssertEqual(lockedQueue.ingestSharedExtensionQueue(autoStart: false), 0)
        XCTAssertEqual(try Data(contentsOf: stateFile), savedBytesBeforeLock)

        lockedQueue.stateReadOverrideForTesting = nil
        lockedQueue.onAppDidBecomeActive()
        await lockedQueue.waitUntilIdle()
        XCTAssertFalse(lockedQueue.isStateLoadDeferredForTesting)
        XCTAssertGreaterThanOrEqual(lockedQueue.items.count, 2)
    }

    func testStagingBatchAbortsOnCancellationAndStreamingWriterSynchronizesOnFinish() async throws {
        let root = try requireTempDir()
        let bigURL = root.appendingPathComponent("LargeCancelable.jpg")
        try Self.writeMetadataJPEG(to: bigURL, width: 1_024, height: 1_024)

        let sharedRoot = root.appendingPathComponent("CancelInbox", isDirectory: true)
        let shared = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let batch = shared.beginBatch()

        let canceledTask = Task<Void, Error> {
            withUnsafeCurrentTask { $0?.cancel() }
            _ = try batch.addFile(from: bigURL, preferredFilename: "LargeCancelable.jpg")
        }
        do {
            try await canceledTask.value
            XCTFail("Expected CancellationError when staging task is canceled")
        } catch is CancellationError {
        }
        batch.discard()
        XCTAssertTrue(batch.isClosed)
        XCTAssertTrue(shared.pendingBatches().isEmpty)

        let writerURL = root.appendingPathComponent("StreamedOut.jxl")
        let payload = Data("streamed-jpegxl-output-payload".utf8)
        let writer = try JXLStreamingFileWriter(fileURL: writerURL)
        XCTAssertTrue(writer.append(payload))
        XCTAssertNil(writer.finish(removeFile: false))
        XCTAssertEqual(writer.sha256Hex, JXLDigest.sha256Hex(payload))
        XCTAssertEqual(try Data(contentsOf: writerURL), payload)

        let discardedURL = root.appendingPathComponent("DiscardedOut.jxl")
        let discardedWriter = try JXLStreamingFileWriter(fileURL: discardedURL)
        XCTAssertTrue(discardedWriter.append(payload))
        XCTAssertNil(discardedWriter.finish(removeFile: true))
        XCTAssertFalse(FileManager.default.fileExists(atPath: discardedURL.path))
    }

    private static func makeSyntheticPNGHeader(width: UInt32, height: UInt32, interlace: UInt8) -> Data {
        let bytes: [UInt8] = [
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D,
            0x49, 0x48, 0x44, 0x52,
            UInt8((width / 16_777_216) & 0xFF), UInt8((width / 65_536) & 0xFF), UInt8((width / 256) & 0xFF), UInt8(width & 0xFF),
            UInt8((height / 16_777_216) & 0xFF), UInt8((height / 65_536) & 0xFF), UInt8((height / 256) & 0xFF), UInt8(height & 0xFF),
            0x08, 0x06, 0x00, 0x00, interlace,
            0x00, 0x00, 0x00, 0x00,
        ]
        return Data(bytes)
    }

    @MainActor
    func testDecompressionBombCeilingsGuardThumbnailsAnimationMakerGlitchAndPanorama() async throws {
        let root = try requireTempDir()

        XCTAssertTrue(JXLImageAdmission.canDownsampleWhileDecoding(sourceType: "public.jpeg", imageCount: 1, properties: nil))
        XCTAssertTrue(JXLImageAdmission.canDownsampleWhileDecoding(sourceType: "public.png", imageCount: 1, properties: nil, pngInterlacedHeader: false))
        XCTAssertFalse(JXLImageAdmission.canDownsampleWhileDecoding(sourceType: "public.png", imageCount: 1, properties: nil, pngInterlacedHeader: true))
        XCTAssertFalse(JXLImageAdmission.canDownsampleWhileDecoding(sourceType: "com.compuserve.gif", imageCount: 4, properties: nil))
        XCTAssertFalse(JXLImageAdmission.canDownsampleWhileDecoding(sourceType: "public.heic", imageCount: 1, properties: nil))
        XCTAssertTrue(JXLImageAdmission.canDownsampleWhileDecoding(
            sourceType: "public.heic",
            imageCount: 1,
            properties: [
                kCGImagePropertyTIFFDictionary: [
                    kCGImagePropertyTIFFTileWidth: 512,
                    kCGImagePropertyTIFFTileLength: 512,
                ],
            ]
        ))

        XCTAssertTrue(JXLImageAdmission.isWithinThumbnailDecodeBudget(pixelWidth: 8_064, pixelHeight: 6_048, canStreamDownsample: true))
        XCTAssertTrue(JXLImageAdmission.isWithinThumbnailDecodeBudget(pixelWidth: 8_064, pixelHeight: 6_048, canStreamDownsample: false))
        XCTAssertFalse(JXLImageAdmission.isWithinThumbnailDecodeBudget(pixelWidth: 10_000, pixelHeight: 10_000, canStreamDownsample: false))
        XCTAssertFalse(JXLImageAdmission.isWithinThumbnailDecodeBudget(pixelWidth: 20_000, pixelHeight: 20_000, canStreamDownsample: true))

        let interlacedBombURL = root.appendingPathComponent("Interlaced100MP.png")
        try Self.makeSyntheticPNGHeader(width: 10_000, height: 10_000, interlace: 1).write(to: interlacedBombURL)

        let hugeNonInterlacedBombURL = root.appendingPathComponent("Huge400MP.png")
        try Self.makeSyntheticPNGHeader(width: 20_000, height: 20_000, interlace: 0).write(to: hugeNonInterlacedBombURL)

        XCTAssertThrowsError(try JXLImageAdmission.inspectPNGHeaderBudgetIfPresent(at: interlacedBombURL))
        XCTAssertThrowsError(try JXLImageAdmission.inspectPNGHeaderBudgetIfPresent(at: hugeNonInterlacedBombURL))

        let thumbCache = JXLThumbnails(maxCount: 8, maxCostBytes: 4 * 1_048_576)
        XCTAssertNil(thumbCache.image(atPath: interlacedBombURL.path, maxPixel: 160))
        XCTAssertNil(thumbCache.image(atPath: hugeNonInterlacedBombURL.path, maxPixel: 160))

        XCTAssertThrowsError(try JXLMakerMediaReader.readImageOrAnimation(at: interlacedBombURL, remainingBudget: 24_000_000)) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_DIMENSIONS")
        }

        let glitchVM = JXLGlitchViewModel(engine: StudyMockEngine())
        glitchVM.loadFileURL(interlacedBombURL)
        for _ in 0..<30 {
            if !(glitchVM.problemText ?? "").isEmpty { break }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertFalse(glitchVM.hasPicture)
        XCTAssertFalse((glitchVM.problemText ?? "").isEmpty)

        do {
            _ = try await JXLPanoramaStitcher.loadSourceFrame(from: interlacedBombURL, engine: StudyMockEngine())
            XCTFail("Expected panorama source loader to reject 100 MP interlaced PNG decompression bomb")
        } catch let err as JXLError {
            XCTAssertEqual(err.code, "JXL_DIMENSIONS")
        }
    }
}
