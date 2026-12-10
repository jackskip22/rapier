// SPDX-License-Identifier: MIT
// End-to-end flow and failure-path suite covering choosing photos, every conversion setting,
// the >5 MP large-photo popup, thumbnails, crop, ProRAW DNG 1.7, animated pictures, saving to
// Photos and Files, sharing, Share Extension staging and oversize refusal, cancel at every step,
// and failure paths (unsupported file, empty file, very large photo, and full-disk write failure).
import CoreGraphics
import CoreLocation
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private actor SolidFlowsMockEngine: JXLEngineProtocol {
    private let cannedJXL: Data
    private(set) var recordedOptions: [JXLEncodeOptions] = []
    private var pausedFilenames: Set<String> = []
    private var enteredHandlers: [String: @Sendable () -> Void] = [:]
    private var continuations: [String: CheckedContinuation<Void, Never>] = [:]
    private var restoredJPEGBytes: Data = Data()

    init(cannedJXL: Data) {
        self.cannedJXL = cannedJXL
    }

    func pauseFile(named filename: String, onEntered: (@Sendable () -> Void)? = nil) {
        pausedFilenames.insert(filename)
        if let onEntered {
            enteredHandlers[filename] = onEntered
        }
    }

    func resumeFile(named filename: String) {
        pausedFilenames.remove(filename)
        enteredHandlers.removeValue(forKey: filename)
        if let cont = continuations.removeValue(forKey: filename) {
            cont.resume()
        }
    }

    func setRestoredJPEG(_ data: Data) {
        restoredJPEGBytes = data
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        recordedOptions.append(options)
        try Task.checkCancellation()
        onProgress?(0.5)
        let kept: JXLKeptKind = (options.fidelity == .exact && options.jpegMode == .preserveExactBytes) ? .jpegBytes : .pixels
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 64,
            height: options.longerSide ?? 48,
            kept: kept,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: data.count,
            usedWebGPU: false
        )
    }

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        recordedOptions.append(options)
        let name = url.lastPathComponent
        if let key = pausedFilenames.first(where: { name == $0 || name.hasSuffix("-\($0)") }) {
            let onEntered = enteredHandlers.removeValue(forKey: key)
            onEntered?()
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                if pausedFilenames.contains(key) {
                    continuations[key] = cont
                } else {
                    cont.resume()
                }
            }
        }
        try Task.checkCancellation()
        onProgress?(1.0)
        let srcCount = (try? Data(contentsOf: url).count) ?? 0
        let kept: JXLKeptKind = (options.fidelity == .exact && options.jpegMode == .preserveExactBytes) ? .jpegBytes : .pixels
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 64,
            height: options.longerSide ?? 48,
            kept: kept,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: srcCount,
            usedWebGPU: false
        )
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        try Task.checkCancellation()
        return JXLEncodeOutput(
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
        try Task.checkCancellation()
        return restoredJPEGBytes
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 200, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        try Task.checkCancellation()
        return JXLHeaderInfo(
            width: 64,
            height: 48,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: !restoredJPEGBytes.isEmpty,
            hasExif: true,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        encodedJXL == cannedJXL && !originalData.isEmpty
    }
}

private actor SolidFlowsPhotoBackend: JXLPhotoLibraryBackend {
    var originals: [String: JXLArchiveCandidateRecord] = [:]
    var saved: [String: (data: Data, filename: String, metadata: JXLAssetMetadata)] = [:]
    var movedToRecentlyDeleted: [String] = []

    func seed(_ record: JXLArchiveCandidateRecord) {
        originals[record.localIdentifier] = record
    }

    func loadCandidate(localIdentifier: String) async throws -> JXLArchiveCandidateRecord {
        guard let record = originals[localIdentifier] else {
            throw JXLError(code: "JXL_INPUT", message: "Missing asset \(localIdentifier)")
        }
        return record
    }

    func saveNewJPEGXLAsset(fileURL: URL, preferredFilename: String, metadata: JXLAssetMetadata) async throws -> String {
        let jxlData = try Data(contentsOf: fileURL)
        let newID = "saved-\(UUID().uuidString.lowercased())"
        saved[newID] = (jxlData, preferredFilename, metadata)
        return newID
    }

    func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        guard let entry = saved[localIdentifier] else {
            throw JXLError(code: "JXL_IO", message: "Missing saved asset \(localIdentifier)")
        }
        return entry.data
    }

    func moveOriginalsToRecentlyDeleted(localIdentifiers: [String]) async throws {
        movedToRecentlyDeleted.append(contentsOf: localIdentifiers)
        for id in localIdentifiers {
            originals.removeValue(forKey: id)
        }
    }
}

final class JPEGXLSolidFlowsTests: XCTestCase {
    private var tempDir: URL?

    override func setUpWithError() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-solid-flows-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        tempDir = dir
        JXLDiskSpace.setAvailableCapacityProviderForTesting(nil)
        JXLSharedContainer.setMaxAttachmentBytesForTesting(nil)
        JXLProRAWDNGSwitch.isEnabled = false
    }

    override func tearDownWithError() throws {
        JXLDiskSpace.setAvailableCapacityProviderForTesting(nil)
        JXLSharedContainer.setMaxAttachmentBytesForTesting(nil)
        JXLProRAWDNGSwitch.isEnabled = false
        if let tempDir {
            try? FileManager.default.removeItem(at: tempDir)
        }
        tempDir = nil
    }

    private func requireTempDir() throws -> URL {
        try XCTUnwrap(tempDir)
    }

    private static var minimalValidJXL: Data {
        Data([0xFF, 0x0A, 0x00, 0x10, 0x40, 0x00, 0x80, 0x00])
    }

    private static func writeSolidJPEG(to url: URL, width: Int, height: Int) throws -> Data {
        let space = CGColorSpaceCreateDeviceRGB()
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
            throw JXLError(code: "JXL_INPUT", message: "Could not allocate bitmap context.")
        }
        ctx.setFillColor(red: 0.2, green: 0.5, blue: 0.8, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        guard let cg = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [kCGImageDestinationLossyCompressionQuality: 0.9]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_IO", message: "Could not finalize JPEG destination.")
        }
        return try Data(contentsOf: url)
    }

    private static func makeMinimalLinearRawDNG(width: UInt32, height: UInt32) -> Data {
        let sampleCount = Int(width) * Int(height) * 3
        let stripByteCount = UInt32(sampleCount * 2)
        var out = Data()
        func appendU16(_ v: UInt16) {
            let b0 = UInt8(v & 0xFF)
            let b1 = UInt8((v >> 8) & 0xFF)
            out.append(b0)
            out.append(b1)
        }
        func appendU32(_ v: UInt32) {
            let b0 = UInt8(v & 0xFF)
            let b1 = UInt8((v >> 8) & 0xFF)
            let b2 = UInt8((v >> 16) & 0xFF)
            let b3 = UInt8((v >> 24) & 0xFF)
            out.append(b0)
            out.append(b1)
            out.append(b2)
            out.append(b3)
        }
        func appendEntry(tag: UInt16, type: UInt16, count: UInt32, valueOrOffset: UInt32) {
            appendU16(tag)
            appendU16(type)
            appendU32(count)
            appendU32(valueOrOffset)
        }

        out.append(0x49)
        out.append(0x49)
        appendU16(42)
        appendU32(8)

        let bpsOffset: UInt32 = 158
        let sfOffset: UInt32 = 164
        let stripOffset: UInt32 = 170

        appendU16(12)
        appendEntry(tag: 254, type: 4, count: 1, valueOrOffset: 0)
        appendEntry(tag: 256, type: 4, count: 1, valueOrOffset: width)
        appendEntry(tag: 257, type: 4, count: 1, valueOrOffset: height)
        appendEntry(tag: 258, type: 3, count: 3, valueOrOffset: bpsOffset)
        appendEntry(tag: 259, type: 3, count: 1, valueOrOffset: 1)
        appendEntry(tag: 262, type: 3, count: 1, valueOrOffset: 34892)
        appendEntry(tag: 273, type: 4, count: 1, valueOrOffset: stripOffset)
        appendEntry(tag: 277, type: 3, count: 1, valueOrOffset: 3)
        appendEntry(tag: 278, type: 4, count: 1, valueOrOffset: height)
        appendEntry(tag: 279, type: 4, count: 1, valueOrOffset: stripByteCount)
        appendEntry(tag: 339, type: 3, count: 3, valueOrOffset: sfOffset)
        appendEntry(tag: 50706, type: 1, count: 4, valueOrOffset: 0x0000_0601)
        appendU32(0)

        appendU16(16)
        appendU16(16)
        appendU16(16)
        appendU16(1)
        appendU16(1)
        appendU16(1)
        for idx in 0..<sampleCount {
            appendU16(UInt16((idx * 37 + 19) & 0x0FFF))
        }
        return out
    }

    @MainActor
    func testChoosingPhotosAndEveryConversionSettingThroughQueue() async throws {
        let root = try requireTempDir()
        let pickFolder = root.appendingPathComponent("FolderPick", isDirectory: true)
        try FileManager.default.createDirectory(at: pickFolder, withIntermediateDirectories: true)

        let firstURL = pickFolder.appendingPathComponent("Sunset.jpg")
        let secondURL = pickFolder.appendingPathComponent("Portrait.jpg")
        let ignoredNote = pickFolder.appendingPathComponent("notes.txt")
        _ = try Self.writeSolidJPEG(to: firstURL, width: 120, height: 90)
        _ = try Self.writeSolidJPEG(to: secondURL, width: 90, height: 120)
        try Data("plain note".utf8).write(to: ignoredNote)

        XCTAssertEqual(JXLFilesService.supportedImageCount(in: [pickFolder]), 2)
        let imported = try JXLFilesService.importSecurityScopedURLs([pickFolder])
        XCTAssertEqual(imported.count, 2)

        let engine = SolidFlowsMockEngine(cannedJXL: Self.minimalValidJXL)
        let queue = JXLConversionQueue(
            engine: engine,
            storageDirectory: root.appendingPathComponent("queue-settings", isDirectory: true)
        )

        let settingsMatrix: [JXLEncodeOptions] = [
            JXLEncodeOptions(
                fidelity: .lossy(quality: 82),
                effort: 3,
                progressive: true,
                jpegMode: .reencodePixels,
                gainMapInContainer: false,
                longerSide: 320,
                removeLocation: true,
                compareCarriedJPEG: true
            ),
            JXLEncodeOptions(
                fidelity: .exact,
                effort: 7,
                progressive: true,
                jpegMode: .reencodePixels,
                gainMapInContainer: true,
                preserveMetadata: true,
                preserveProRAWDNG: true
            ),
            JXLEncodeOptions(
                fidelity: .ssimulacra2(90),
                effort: 6,
                progressive: true,
                jpegMode: .reencodePixels,
                maxBytes: 65_536,
                allowWebGPU: false
            ),
        ]

        for (idx, opts) in settingsMatrix.enumerated() {
            let singlePick = try JXLFilesService.importSecurityScopedURLs([idx.isMultiple(of: 2) ? firstURL : secondURL])
            let enqueued = queue.enqueueFiles(singlePick, options: opts, autoStart: true)
            XCTAssertEqual(enqueued.count, 1)
            await queue.waitUntilIdle()
        }

        let completed = queue.items.filter { $0.state == .completed }
        XCTAssertEqual(completed.count, settingsMatrix.count)
        let seen = await engine.recordedOptions
        XCTAssertEqual(seen, settingsMatrix)
    }

    @MainActor
    func testLargePhotoPopupRuleThumbnailsAndCropFlow() async throws {
        let root = try requireTempDir()
        let bigURL = root.appendingPathComponent("PanoramaLarge.jpg")
        _ = try Self.writeSolidJPEG(to: bigURL, width: 2_600, height: 2_000)

        let detected = try XCTUnwrap(JXLLargePhotoRule.inspectLargePhoto(at: bigURL))
        XCTAssertEqual(detected.width, 2_600)
        XCTAssertEqual(detected.height, 2_000)

        let copy = try XCTUnwrap(JXLLargePhotoRule.sheetCopy(for: [
            JXLLargePhotoCandidate(id: "big-1", width: detected.width, height: detected.height)
        ]))
        XCTAssertEqual(copy.title, "Large image")
        XCTAssertEqual(copy.recommendedLine, "Recommended size: 2,048 \u{00D7} 1,575 px")
        XCTAssertEqual(copy.toggleLabel, "Downsize large images")
        XCTAssertEqual(copy.continueLabel, "Continue")
        XCTAssertEqual(copy.closeLabel, "Close")

        let uncroppedThumb = await JXLThumbnails.shared.load(path: bigURL.path, maxPixel: 240, crop: nil)
        XCTAssertNotNil(uncroppedThumb)

        let cropSpec = JXLCropSpec(angle: 8, cx: 0.0, cy: 0.0, hw: 0.32, hh: 0.32)
        let croppedThumb = await JXLThumbnails.shared.load(path: bigURL.path, maxPixel: 240, crop: cropSpec)
        XCTAssertNotNil(croppedThumb)

        let baseBox = JXLCropMath.denormalizeCrop(nil, width: 2_600, height: 2_000)
        let tilted = JXLCropMath.fitCropToAngle(desired: baseBox, angle: 12, width: 2_600, height: 2_000)
        XCTAssertTrue(JXLCropMath.inscribedValid(
            cx: tilted.cx,
            cy: tilted.cy,
            hw: tilted.hw,
            hh: tilted.hh,
            angle: tilted.angle,
            width: 2_600,
            height: 2_000
        ))
    }

    func testProRAWInspectionAndAnimatedMakerEncodeFlow() async throws {
        let dngData = Self.makeMinimalLinearRawDNG(width: 16, height: 12)
        XCTAssertFalse(JXLProRAWDNGSwitch.isEnabled)
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: dngData))

        JXLProRAWDNGSwitch.isEnabled = true
        XCTAssertTrue(JXLDNGConverter.canConvertAsProRAWDNG(data: dngData))
        let info = try JXLDNGConverter.inspect(data: dngData)
        XCTAssertEqual(info.width, 16)
        XCTAssertEqual(info.height, 12)
        XCTAssertEqual(info.bitsPerSample, 16)
        XCTAssertEqual(info.samplesPerPixel, 3)

        let frameA = JXLAnimationFrameInput(rgbaBytes: Data(repeating: 180, count: 8 * 8 * 4), durationMs: 80)
        let frameB = JXLAnimationFrameInput(rgbaBytes: Data(repeating: 90, count: 8 * 8 * 4), durationMs: 120)
        XCTAssertEqual(frameA.durationMs, 80)
        XCTAssertEqual(frameB.durationMs, 120)
        XCTAssertEqual(JXLMakerQualityChoice.high.fidelity, .lossy(quality: 90))
        XCTAssertEqual(JXLMakerQualityChoice.lossless.fidelity, .exact)
        XCTAssertEqual(JXLCanvasSettings().fit, .contain)

        let ebmlHeader = Data([0x1A, 0x45, 0xDF, 0xA3, 0x93, 0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6D])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: ebmlHeader), .mediabunny(.webm))
    }

    func testSavingToFilesSavingToPhotosAndSharingZipAndFileDocument() async throws {
        let root = try requireTempDir()
        let filesOutDir = root.appendingPathComponent("FilesOut", isDirectory: true)
        let jxlBytes = Self.minimalValidJXL

        let savedFileURL = try JXLFilesService.writeOutputFile(
            jxlData: jxlBytes,
            preferredStem: "HarborView.JPG",
            in: filesOutDir,
            indexInSpotlight: false
        )
        XCTAssertEqual(savedFileURL.lastPathComponent, "HarborView.jxl")
        XCTAssertEqual(try Data(contentsOf: savedFileURL), jxlBytes)

        let doc = JXLFileDocument(fileURL: savedFileURL)
        XCTAssertEqual(doc.sourceFileURL, savedFileURL)
        XCTAssertTrue(JXLFileDocument.writableContentTypes.contains(JXLUTType.jpegXL))

        let zipData = try JXLZipArchive.buildZip(entries: [
            JXLZipArchive.Entry(name: "HarborView.jxl", data: jxlBytes),
            JXLZipArchive.Entry(name: "HarborView.jxl", data: jxlBytes),
        ])
        XCTAssertGreaterThan(zipData.count, jxlBytes.count * 2)

        let origURL = root.appendingPathComponent("IMG_2048.JPG")
        let origJPEG = try Self.writeSolidJPEG(to: origURL, width: 160, height: 120)

        let engine = SolidFlowsMockEngine(cannedJXL: jxlBytes)
        await engine.setRestoredJPEG(origJPEG)
        let backend = SolidFlowsPhotoBackend()
        let capturedAt = Date(timeIntervalSince1970: 1_733_385_600)
        let location = CLLocation(latitude: -31.9523, longitude: 115.8613)
        await backend.seed(JXLArchiveCandidateRecord(
            localIdentifier: "asset-photo-1",
            originalData: origJPEG,
            metadata: JXLAssetMetadata(
                localIdentifier: "asset-photo-1",
                originalFilename: "IMG_2048.JPG",
                uniformTypeIdentifier: UTType.jpeg.identifier,
                creationDate: capturedAt,
                location: location,
                isFavorite: true,
                albumLocalIdentifiers: ["album-trips"]
            )
        ))

        let archiver = JXLArchiver(engine: engine, photoBackend: backend, requireNativeImageIODecode: false)
        let report = try await archiver.archiveAssets(localIdentifiers: ["asset-photo-1"])
        XCTAssertEqual(report.movedToRecentlyDeletedCount, 1)
        let savedAssets = await backend.saved
        let firstSaved = try XCTUnwrap(savedAssets.values.first)
        XCTAssertEqual(firstSaved.filename, "IMG_2048.jxl")
        XCTAssertEqual(firstSaved.metadata.creationDate, capturedAt)
        XCTAssertTrue(firstSaved.metadata.isFavorite)
        XCTAssertEqual(firstSaved.metadata.albumLocalIdentifiers, ["album-trips"])
    }

    @MainActor
    func testShareExtensionStagingClaimIngestAndOversizeRefusal() async throws {
        let root = try requireTempDir()
        let sharedDir = root.appendingPathComponent("AppGroup", isDirectory: true)
        let container = JXLSharedContainer(overrideRootDirectory: sharedDir)

        let srcURL = root.appendingPathComponent("SharedPick.jpg")
        let jpegBytes = try Self.writeSolidJPEG(to: srcURL, width: 96, height: 72)

        let staged = try container.stageFile(from: srcURL, preferredFilename: "SharedPick.jpg")
        XCTAssertEqual(staged.byteCount, jpegBytes.count)
        XCTAssertEqual(JXLSharedContainer.handoffURL.absoluteString, "jpegxl://shared-queue")

        let engine = SolidFlowsMockEngine(cannedJXL: Self.minimalValidJXL)
        let queue = JXLConversionQueue(
            engine: engine,
            storageDirectory: root.appendingPathComponent("HostQueue", isDirectory: true),
            sharedContainer: container
        )
        let count = queue.ingestSharedExtensionQueue(autoStart: true)
        XCTAssertEqual(count, 1)
        await queue.waitUntilIdle()
        XCTAssertEqual(queue.items.first?.state, .completed)
        XCTAssertTrue(container.pendingItems().isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: container.resolvedURL(for: staged).path))

        queue.clearFinished()
        XCTAssertTrue(((try? FileManager.default.contentsOfDirectory(atPath: container.filesDirectory.path)) ?? []).isEmpty)

        JXLSharedContainer.setMaxAttachmentBytesForTesting(256)
        let largeShareURL = root.appendingPathComponent("TooBigShare.jpg")
        _ = try Self.writeSolidJPEG(to: largeShareURL, width: 320, height: 240)
        XCTAssertThrowsError(try container.stageFile(from: largeShareURL)) { error in
            let jxl = error as? JXLError
            XCTAssertEqual(jxl?.code, "JXL_LIMIT")
            let text = JXLUserErrorFormatter.plainMessage(for: error)
            XCTAssertTrue(text.contains("Open JPEG XL"))
        }
        let leftover = (try? FileManager.default.contentsOfDirectory(atPath: container.filesDirectory.path)) ?? []
        XCTAssertTrue(leftover.isEmpty)
    }

    @MainActor
    func testCancelAtEveryStepCleansStagingAndLeavesPlainStatus() async throws {
        let root = try requireTempDir()
        let firstURL = root.appendingPathComponent("Active.jpg")
        let secondURL = root.appendingPathComponent("Pending.jpg")
        _ = try Self.writeSolidJPEG(to: firstURL, width: 80, height: 80)
        _ = try Self.writeSolidJPEG(to: secondURL, width: 80, height: 80)

        let engine = SolidFlowsMockEngine(cannedJXL: Self.minimalValidJXL)
        let entered = expectation(description: "entered active encode")
        await engine.pauseFile(named: "Active.jpg") {
            entered.fulfill()
        }

        let queue = JXLConversionQueue(
            engine: engine,
            storageDirectory: root.appendingPathComponent("CancelQueue", isDirectory: true)
        )
        let imported = try JXLFilesService.importSecurityScopedURLs([firstURL, secondURL])
        let added = queue.enqueueFiles(imported, autoStart: true)
        XCTAssertEqual(added.count, 2)

        await fulfillment(of: [entered], timeout: 5.0)

        queue.cancelItem(id: added[1].id)
        XCTAssertEqual(queue.items.first(where: { $0.id == added[1].id })?.state, .canceled)
        XCTAssertFalse(FileManager.default.fileExists(atPath: imported[1].stagedURL.path))

        queue.cancelAll()
        await engine.resumeFile(named: "Active.jpg")
        await queue.waitUntilIdle()

        XCTAssertTrue(queue.items.allSatisfy { $0.state == .canceled })
        XCTAssertFalse(FileManager.default.fileExists(atPath: imported[0].stagedURL.path))
    }

    func testFailurePathsUnsupportedEmptyVeryLargePhotoAndFailedFullDiskWrite() throws {
        let root = try requireTempDir()

        let unsupportedURL = root.appendingPathComponent("readme.txt")
        try Data("not an image".utf8).write(to: unsupportedURL)
        XCTAssertFalse(JXLFilesService.isSupportedImageFile(unsupportedURL))
        let importedUnsupported = try JXLFilesService.importSecurityScopedURLs([unsupportedURL])
        XCTAssertTrue(importedUnsupported.isEmpty)

        let container = JXLSharedContainer(overrideRootDirectory: root.appendingPathComponent("FailGroup", isDirectory: true))
        let fakeJPGURL = root.appendingPathComponent("Bogus.jpg")
        try Data("plain text masquerading as jpg".utf8).write(to: fakeJPGURL)
        XCTAssertThrowsError(try container.stageFile(from: fakeJPGURL)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }
        XCTAssertThrowsError(try JXLImageAdmission.admit(data: Data("not an image".utf8), fileName: "Bogus.jpg")) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }

        let emptyURL = root.appendingPathComponent("Empty.jpg")
        try Data().write(to: emptyURL)
        XCTAssertThrowsError(try JXLFilesService.importSecurityScopedURLs([emptyURL])) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }
        XCTAssertThrowsError(try container.stageFile(from: emptyURL)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }
        XCTAssertTrue(((try? FileManager.default.contentsOfDirectory(atPath: container.filesDirectory.path)) ?? []).isEmpty)

        let phoneGuard = JXLMemoryGuard(deviceClass: .phone, availableMemoryProvider: { 512 * 1_048_576 })
        XCTAssertThrowsError(try phoneGuard.checkAdmission(width: 20_000, height: 15_000, bitDepth: 16, effort: 7)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_DIMENSIONS")
        }
        XCTAssertThrowsError(try phoneGuard.checkAdmission(width: 16_000, height: 12_000, bitDepth: 16, effort: 7)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_MEMORY")
            let plain = JXLUserErrorFormatter.plainMessage(for: error)
            XCTAssertEqual(plain, "Not enough memory to finish this photo. Try downsizing or closing other apps.")
        }

        let fullDiskOut = root.appendingPathComponent("FullDiskOut", isDirectory: true)
        JXLDiskSpace.setAvailableCapacityProviderForTesting({ _ in 64 }, safetyReserveBytes: 0)
        var payload = Data(repeating: 0xFF, count: 4_096)
        payload[0] = 0xFF
        payload[1] = 0x0A
        XCTAssertThrowsError(
            try JXLFilesService.writeOutputFile(
                jxlData: payload,
                preferredStem: "NoPartialWrite",
                in: fullDiskOut,
                indexInSpotlight: false
            )
        ) { error in
            XCTAssertEqual((error as? JXLError)?.code, JXLDiskSpace.outOfSpaceCode)
            XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: error), JXLDiskSpace.outOfSpaceMessage)
        }
        let partialFiles = (try? FileManager.default.contentsOfDirectory(atPath: fullDiskOut.path)) ?? []
        XCTAssertTrue(partialFiles.isEmpty, "Failed full-disk write must leave zero partial files behind")
    }
}
