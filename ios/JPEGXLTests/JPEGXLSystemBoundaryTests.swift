// SPDX-License-Identifier: MIT
import CoreGraphics
import Foundation
import ImageIO
import Photos
import PhotosUI
import Synchronization
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private actor RealDeviceMockEngine: JXLEngineProtocol {
    private let cannedJXL: Data
    private let restoredJPEG: Data

    init(
        cannedJXL: Data = Data([0xFF, 0x0A, 0x00, 0x10, 0xB0, 0x00, 0x08, 0x00]),
        restoredJPEG: Data = Data([0xFF, 0xD8, 0xFF, 0xD9])
    ) {
        self.cannedJXL = cannedJXL
        self.restoredJPEG = restoredJPEG
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        onProgress?(1.0)
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: options.longerSide ?? 32,
            height: options.longerSide ?? 32,
            kept: options.fidelity == .exact ? .pixels : .lossy,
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
        let bytes = try Data(contentsOf: url)
        return try await encode(bytes, fileName: url.lastPathComponent, options: options, onProgress: onProgress)
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        onProgress?(1.0)
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 32,
            height: 32,
            kept: .jpegBytes,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: jpegData.count,
            usedWebGPU: false
        )
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data {
        restoredJPEG
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        let rgba = Data(repeating: 200, count: 16 * 16 * 4)
        return JXLDecodedImage(rgbaBytes: rgba, width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 16,
            height: 16,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: false,
            hasExif: false,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        JXLSignature.isValidJPEGXL(encodedJXL)
    }

    func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind?,
        achievedQuality: Double?,
        measured: String?
    ) async throws -> JXLConvertedPicture {
        FileManager.default.fileExists(atPath: sourceURL.path) && JXLSignature.isValidJPEGXL(encodedBytes) ? .asAsked : .different
    }
}

private final class KernelSandboxTokenSimulator: Sendable {
    private struct State: Sendable {
        var grantedRoots: Set<String>
        var revokedRoots: Set<String> = []
        var stopCounts: [String: Int] = [:]
    }

    private let state: Mutex<State>

    init(grantedURLs: [URL]) {
        let paths = Set(grantedURLs.map { $0.standardizedFileURL.path })
        self.state = Mutex(State(grantedRoots: paths))
    }

    func install() {
        JXLTestEnvironment.update { env in
            env.securityScopeStart = { [weak self] url in
                guard let self else { return false }
                let key = url.standardizedFileURL.path
                return self.state.withLock { s in
                    guard s.grantedRoots.contains(key), !s.revokedRoots.contains(key) else {
                        return false
                    }
                    return true
                }
            }
            env.securityScopeStop = { [weak self] url in
                guard let self else { return }
                let key = url.standardizedFileURL.path
                self.state.withLock { s in
                    s.revokedRoots.insert(key)
                    s.stopCounts[key, default: 0] += 1
                }
            }
            env.securityScopeReadProbe = { url in
                guard JXLSecurityScopeGate.isCurrentlyActive(url) else {
                    throw NSError(
                        domain: NSCocoaErrorDomain,
                        code: NSFileReadNoPermissionError,
                        userInfo: [NSFilePathErrorKey: url.path]
                    )
                }
            }
        }
    }

    func stopCount(for url: URL) -> Int {
        let key = url.standardizedFileURL.path
        return state.withLock { $0.stopCounts[key] ?? 0 }
    }
}

final class JPEGXLSystemBoundaryTests: XCTestCase {
    private var scratchRoot: URL!

    override func setUpWithError() throws {
        JXLTestEnvironment.reset()
        JXLTestEnvironment.update { $0.ubiquitousDownload = nil }
        JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }
        JXLTestEnvironment.update { $0.maxAttachmentBytes = nil }
        scratchRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-device-review-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratchRoot, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        JXLTestEnvironment.reset()
        JXLTestEnvironment.update { $0.ubiquitousDownload = nil }
        JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }
        JXLTestEnvironment.update { $0.maxAttachmentBytes = nil }
        if let scratchRoot {
            try? FileManager.default.removeItem(at: scratchRoot)
        }
    }

    static func makeSolidPNGData(width: Int = 24, height: Int = 24, color: UIColor = .systemTeal) throws -> Data {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { ctx in
            color.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try XCTUnwrap(image.pngData())
    }


    func testSecurityScopeLeaseSurvivesPrecountAndConvertSheetWithoutPrematureRevocation() throws {
        let externalDir = scratchRoot.appendingPathComponent("FilesProvider", isDirectory: true)
        try FileManager.default.createDirectory(at: externalDir, withIntermediateDirectories: true)
        let pickedFile = externalDir.appendingPathComponent("IMG_0001.PNG")
        try Self.makeSolidPNGData().write(to: pickedFile)

        let kernel = KernelSandboxTokenSimulator(grantedURLs: [pickedFile])
        kernel.install()

        let pickerLease = JXLSecurityScopeGate.acquire([pickedFile])

        let counted = JXLFilesService.supportedImageCount(in: [pickedFile])
        XCTAssertEqual(counted, 1)
        XCTAssertEqual(kernel.stopCount(for: pickedFile), 0)

        let imported = try JXLFilesService.importSecurityScopedURLs([pickedFile])
        XCTAssertEqual(imported.count, 1)
        XCTAssertEqual(imported.first?.originalFilename, "IMG_0001.PNG")
        XCTAssertEqual(kernel.stopCount(for: pickedFile), 0)

        for file in imported {
            try? FileManager.default.removeItem(at: file.stagedURL.deletingLastPathComponent())
        }

        pickerLease.release()
        XCTAssertEqual(kernel.stopCount(for: pickedFile), 1)
        XCTAssertThrowsError(try JXLFilesService.importSecurityScopedURLs([pickedFile])) { error in
            let ns = error as NSError
            XCTAssertEqual(ns.domain, NSCocoaErrorDomain)
            XCTAssertEqual(ns.code, NSFileReadNoPermissionError)
        }
    }

    @MainActor
    func testSceneFolderImportKeepsParentFolderSecurityScopeOpenAcrossChildCopies() async throws {
        let pickedFolder = scratchRoot.appendingPathComponent("PanoFolder", isDirectory: true)
        try FileManager.default.createDirectory(at: pickedFolder, withIntermediateDirectories: true)
        let shot1 = pickedFolder.appendingPathComponent("pano_01.png")
        let shot2 = pickedFolder.appendingPathComponent("pano_02.png")
        try Self.makeSolidPNGData(width: 64, height: 64, color: .systemBlue).write(to: shot1)
        try Self.makeSolidPNGData(width: 64, height: 64, color: .systemOrange).write(to: shot2)

        let kernel = KernelSandboxTokenSimulator(grantedURLs: [pickedFolder])
        kernel.install()

        let sceneVM = JXLSceneViewModel(engine: RealDeviceMockEngine())
        sceneVM.importFileURLs([pickedFolder], append: false, autoStitch: false)

        for _ in 0..<80 {
            if sceneVM.sourceFrames.count == 2 || sceneVM.problemText != nil {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }

        XCTAssertNil(sceneVM.problemText)
        XCTAssertEqual(sceneVM.sourceFrames.count, 2)
        XCTAssertEqual(kernel.stopCount(for: pickedFolder), 1)
    }

    func testOpenInInboxCleanupDeletesOwnedInboxCopyAndLeavesInPlaceExternalFileUntouched() throws {
        let fakeDocs = scratchRoot.appendingPathComponent("Documents", isDirectory: true)
        let inboxDir = fakeDocs.appendingPathComponent("Inbox", isDirectory: true)
        let externalDir = scratchRoot.appendingPathComponent("ExternalProvider", isDirectory: true)
        try FileManager.default.createDirectory(at: inboxDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: externalDir, withIntermediateDirectories: true)

        let inboxCopy = inboxDir.appendingPathComponent("Handoff.png")
        let externalFile = externalDir.appendingPathComponent("InPlace.png")
        let png = try Self.makeSolidPNGData()
        try png.write(to: inboxCopy)
        try png.write(to: externalFile)

        JXLFilesService.removeInboxCopyIfOwned(externalFile, documentsDirectoryOverride: fakeDocs)
        XCTAssertTrue(FileManager.default.fileExists(atPath: externalFile.path))

        JXLFilesService.removeInboxCopyIfOwned(inboxCopy, documentsDirectoryOverride: fakeDocs)
        XCTAssertFalse(FileManager.default.fileExists(atPath: inboxCopy.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: inboxDir.path))
    }


    func testICloudFolderPrecountAndImportMaterializesPlaceholdersAndDeduplicatesInFlightDownloads() throws {
        let icloudFolder = scratchRoot.appendingPathComponent("iCloudAlbum", isDirectory: true)
        let hiddenTrash = icloudFolder.appendingPathComponent(".Trash", isDirectory: true)
        try FileManager.default.createDirectory(at: hiddenTrash, withIntermediateDirectories: true)

        let bplistPlaceholder = Data("bplist00-evicted-icloud-placeholder".utf8)
        try bplistPlaceholder.write(to: icloudFolder.appendingPathComponent(".IMG_1001.PNG.icloud"))
        try bplistPlaceholder.write(to: icloudFolder.appendingPathComponent(".IMG_1002.JPG.icloud"))
        try bplistPlaceholder.write(to: icloudFolder.appendingPathComponent(".IMG_1003.PNG.icloud"))
        let solidPNG = try Self.makeSolidPNGData()
        try solidPNG.write(to: icloudFolder.appendingPathComponent("IMG_1003.PNG"))

        try Data("dsstore".utf8).write(to: icloudFolder.appendingPathComponent(".DS_Store"))
        try Data("appledouble".utf8).write(to: icloudFolder.appendingPathComponent("._IMG_1001.PNG"))
        try solidPNG.write(to: hiddenTrash.appendingPathComponent("deleted.png"))

        let downloadCounter = JXLMutexBox(0)
        JXLTestEnvironment.update { $0.ubiquitousDownload = { rawURL in
            let unwrapped = JXLScopedFileAccess.unwrapICloudPlaceholderURL(rawURL)
            if let placeholder = unwrapped.placeholderURL,
               !FileManager.default.fileExists(atPath: unwrapped.logicalURL.path) {
                downloadCounter.withLock { $0 += 1 }
                try solidPNG.write(to: unwrapped.logicalURL)
                try? FileManager.default.removeItem(at: placeholder)
            }
        } }

        XCTAssertEqual(JXLFilesService.supportedImageCount(in: [icloudFolder]), 3)
        XCTAssertEqual(downloadCounter.withLock { $0 }, 0)

        let imported = try JXLFilesService.importSecurityScopedURLs([icloudFolder])
        defer {
            for item in imported {
                try? FileManager.default.removeItem(at: item.stagedURL.deletingLastPathComponent())
            }
        }
        XCTAssertEqual(downloadCounter.withLock { $0 }, 2)
        XCTAssertEqual(
            Set(imported.map(\.originalFilename)),
            Set(["IMG_1001.PNG", "IMG_1002.JPG", "IMG_1003.PNG"])
        )
    }

    func testOfflineUnmaterializedICloudPlaceholderRefusesWithJXLICloudErrorInsteadOfSilentEmptySelection() throws {
        let icloudFolder = scratchRoot.appendingPathComponent("OfflineCloud", isDirectory: true)
        try FileManager.default.createDirectory(at: icloudFolder, withIntermediateDirectories: true)
        let placeholder = icloudFolder.appendingPathComponent(".Vacation.png.icloud")
        try Data("bplist00-offline-evicted".utf8).write(to: placeholder)

        JXLTestEnvironment.update { $0.ubiquitousDownload = { _ in } }

        XCTAssertThrowsError(try JXLFilesService.importSecurityScopedURLs([icloudFolder])) { error in
            let jxl = error as? JXLError
            XCTAssertEqual(jxl?.code, "JXL_ICLOUD")
        }
    }

    func testOneFileThatCannotBeReadNeverCostsTheOthersInAPick() throws {
        let folder = scratchRoot.appendingPathComponent("MixedPick", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let good = ["A.png", "B.png"].map { folder.appendingPathComponent($0) }
        for url in good { try Self.makeSolidPNGData().write(to: url) }
        let empty = folder.appendingPathComponent("Empty.png")
        try Data().write(to: empty)
        let away = folder.appendingPathComponent(".Away.png.icloud")
        try Data("bplist00-offline-evicted".utf8).write(to: away)
        JXLTestEnvironment.update { $0.ubiquitousDownload = { _ in } }

        let report = try JXLFilesService.importReport(for: [good[0], empty, away, good[1]])
        XCTAssertEqual(report.files.map(\.originalFilename), ["A.png", "B.png"])
        XCTAssertEqual(report.failedCount, 2)
        XCTAssertEqual((report.firstFailure as? JXLError)?.code, "JXL_INPUT")
    }

    func testReadOnlyAndCompleteProtectedSourceFileNormalizesToWritable0644AndUnlockedBackgroundProtection() throws {
        let usbFolder = scratchRoot.appendingPathComponent("ReadOnlySDCard", isDirectory: true)
        try FileManager.default.createDirectory(at: usbFolder, withIntermediateDirectories: true)
        let roSource = usbFolder.appendingPathComponent("DSC_0042.PNG")
        try Self.makeSolidPNGData().write(to: roSource)
        try FileManager.default.setAttributes(
            [
                .posixPermissions: NSNumber(value: Int16(0o444)),
                .protectionKey: FileProtectionType.complete,
            ],
            ofItemAtPath: roSource.path
        )
        defer {
            try? FileManager.default.setAttributes(
                [.posixPermissions: NSNumber(value: Int16(0o644))],
                ofItemAtPath: roSource.path
            )
        }

        let imported = try JXLFilesService.importSecurityScopedURLs([roSource])
        let staged = try XCTUnwrap(imported.first?.stagedURL)
        defer { try? FileManager.default.removeItem(at: staged.deletingLastPathComponent()) }

        let attrs = try FileManager.default.attributesOfItem(atPath: staged.path)
        let mode = (attrs[.posixPermissions] as? NSNumber)?.int16Value ?? 0
        XCTAssertEqual(mode & 0o777, 0o644)
        XCTAssertTrue(FileManager.default.isWritableFile(atPath: staged.path))
        if let prot = attrs[.protectionKey] as? FileProtectionType {
            XCTAssertEqual(prot, .completeUntilFirstUserAuthentication)
        }

        let sharedRoot = scratchRoot.appendingPathComponent("SharedGroup", isDirectory: true)
        let container = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let sharedItem = try container.stageFile(from: roSource, preferredFilename: "DSC_0042.PNG")
        let adopted = try container.adoptFile(for: sharedItem)
        let sharedAttrs = try FileManager.default.attributesOfItem(atPath: adopted.path)
        let sharedMode = (sharedAttrs[.posixPermissions] as? NSNumber)?.int16Value ?? 0
        XCTAssertEqual(sharedMode & 0o777, 0o644)
    }


    @MainActor
    func testQueueSurvivesMidBatchAppKillTmpPurgeAndContainerUUIDRotation() async throws {
        let oldContainer = scratchRoot.appendingPathComponent("Containers/Data/Application/UUID-OLD", isDirectory: true)
        let newContainer = scratchRoot.appendingPathComponent("Containers/Data/Application/UUID-NEW", isDirectory: true)
        let oldQueueDir = oldContainer.appendingPathComponent("Library/Application Support/app.jpegxl.queue", isDirectory: true)
        let newQueueDir = newContainer.appendingPathComponent("Library/Application Support/app.jpegxl.queue", isDirectory: true)
        let sharedDir = scratchRoot.appendingPathComponent("AppGroup/SharedQueue", isDirectory: true)
        try FileManager.default.createDirectory(at: oldQueueDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: newQueueDir.deletingLastPathComponent(), withIntermediateDirectories: true)

        let sourcePNG = oldContainer.appendingPathComponent("PickedSource.png")
        let pngBytes = try Self.makeSolidPNGData()
        try pngBytes.write(to: sourcePNG)

        let imported = try JXLFilesService.importSecurityScopedURLs([sourcePNG])
        let ephemeralStagedURL = try XCTUnwrap(imported.first?.stagedURL)
        let ephemeralDir = ephemeralStagedURL.deletingLastPathComponent()

        let shared = JXLSharedContainer(overrideRootDirectory: sharedDir)
        let engine = RealDeviceMockEngine()
        let queueBeforeKill = JXLConversionQueue(engine: engine, storageDirectory: oldQueueDir, sharedContainer: shared)
        let queued = queueBeforeKill.enqueueFiles(imported, options: JXLEncodeOptions(effort: 3), autoStart: false)
        let itemID = try XCTUnwrap(queued.first?.id)

        try FileManager.default.removeItem(at: ephemeralDir)
        XCTAssertFalse(FileManager.default.fileExists(atPath: ephemeralStagedURL.path))
        try FileManager.default.moveItem(at: oldQueueDir, to: newQueueDir)

        let resumedQueue = JXLConversionQueue(engine: engine, storageDirectory: newQueueDir, sharedContainer: shared)
        XCTAssertEqual(resumedQueue.items.count, 1)
        let recoveredPath = try XCTUnwrap(resumedQueue.items.first?.sourceFilePath)
        XCTAssertTrue(FileManager.default.fileExists(atPath: recoveredPath))

        resumedQueue.start()
        await resumedQueue.waitUntilIdle()
        XCTAssertEqual(resumedQueue.items.first?.state, .completed)

        resumedQueue.remove(id: itemID)
        XCTAssertFalse(FileManager.default.fileExists(atPath: recoveredPath))
    }

    @MainActor
    func testSweepAbandonedEphemeralFilesProtectsLiveMakerGlitchSceneAndExportFilesWhileCleaningDeadSessions() async throws {
        let tempRoot = FileManager.default.temporaryDirectory
        let twoHoursAgo = Date(timeIntervalSinceNow: -7_200)

        let deadSceneDir = tempRoot.appendingPathComponent("app.jpegxl.scene-dead-\(UUID().uuidString.lowercased())", isDirectory: true)
        let liveProtectedDir = tempRoot.appendingPathComponent("app.jpegxl.scene-live-\(UUID().uuidString.lowercased())", isDirectory: true)
        let liveExportZip = tempRoot.appendingPathComponent("app.jpegxl.export-live-\(UUID().uuidString.lowercased()).zip")
        defer {
            try? FileManager.default.removeItem(at: deadSceneDir)
            try? FileManager.default.removeItem(at: liveProtectedDir)
            try? FileManager.default.removeItem(at: liveExportZip)
        }

        try FileManager.default.createDirectory(at: deadSceneDir, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: liveProtectedDir, withIntermediateDirectories: true)
        let deadFrame = deadSceneDir.appendingPathComponent("orphan.png")
        let liveFrame = liveProtectedDir.appendingPathComponent("active.png")
        let png = try Self.makeSolidPNGData()
        try png.write(to: deadFrame)
        try png.write(to: liveFrame)
        try Data([0x50, 0x4B, 0x05, 0x06]).write(to: liveExportZip)

        for target in [deadFrame, deadSceneDir, liveFrame, liveProtectedDir, liveExportZip] {
            try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: target.path)
        }

        let owner = UUID()
        JXLActiveSessionProtector.setProtectedPaths([liveProtectedDir.path, liveExportZip.path], forOwner: owner)
        defer { JXLActiveSessionProtector.clearOwner(owner) }

        let queue = JXLConversionQueue(
            engine: RealDeviceMockEngine(),
            storageDirectory: scratchRoot.appendingPathComponent("SweepProtectQueue", isDirectory: true),
            sharedContainer: JXLSharedContainer(overrideRootDirectory: scratchRoot.appendingPathComponent("SweepShared", isDirectory: true))
        )
        _ = queue.sweepAbandonedEphemeralFiles(olderThan: 3_600)

        XCTAssertFalse(FileManager.default.fileExists(atPath: deadSceneDir.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: liveFrame.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: liveExportZip.path))
    }


    func testPhotosPickerFallsBackToItemProviderWhenLimitedOrSyndicatedPhotoKitReadFailsAndRejectsZeroByteFiles() async throws {
        let pickerStage = scratchRoot.appendingPathComponent("PickerStage", isDirectory: true)
        try FileManager.default.createDirectory(at: pickerStage, withIntermediateDirectories: true)

        let sourcePNG = scratchRoot.appendingPathComponent("Syndicated.png")
        try Self.makeSolidPNGData().write(to: sourcePNG)
        let provider = NSItemProvider(contentsOf: sourcePNG)!

        let recovered = try await JXLPhotosService.resolvePickedPhotoWithFallback(
            canQueryLibrary: true,
            assetIdentifier: "LIMITED-ASSET-ID/L0/001",
            exportFromPhotoKit: {
                throw JXLError(code: "JXL_IO", message: "PhotoKit resource read failed: unauthorized syndicated asset")
            },
            exportFromItemProvider: {
                try await JXLPhotosService.copyItemProviderFileRepresentation(
                    provider: provider,
                    assetIdentifier: "LIMITED-ASSET-ID/L0/001",
                    into: pickerStage,
                    index: 0
                )
            }
        )
        XCTAssertGreaterThan(recovered.byteCount, 0)
        XCTAssertTrue(FileManager.default.fileExists(atPath: recovered.stagedFileURL.path))

        XCTAssertFalse(
            JXLPhotosService.shouldFallBackToItemProvider(
                afterAssetResourceError: JXLError(code: "JXL_DISK_FULL", message: JXLDiskSpace.outOfSpaceMessage)
            )
        )
        XCTAssertFalse(
            JXLPhotosService.shouldFallBackToItemProvider(
                afterAssetResourceError: JXLError(code: "JXL_ICLOUD", message: "iCloud offline")
            )
        )

        let emptyFile = scratchRoot.appendingPathComponent("EvictedEmpty.jpg")
        try Data().write(to: emptyFile)
        let emptyProvider = NSItemProvider(contentsOf: emptyFile)!
        do {
            _ = try await JXLPhotosService.copyItemProviderFileRepresentation(
                provider: emptyProvider,
                assetIdentifier: nil,
                into: pickerStage,
                index: 1
            )
            XCTFail("Expected 0-byte PHPicker provider file to be rejected")
        } catch let jxl as JXLError {
            XCTAssertEqual(jxl.code, "JXL_INPUT")
        }
    }


    func testShareAttachmentStagerHandlesInMemoryUIImageScreenshotDataAndFileURLAttachments() async throws {
        let sharedRoot = scratchRoot.appendingPathComponent("ShareStagerGroup", isDirectory: true)
        let container = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let batch = container.beginBatch()

        let basePNG = try Self.makeSolidPNGData(width: 20, height: 10, color: .systemRed)
        let baseCG = try XCTUnwrap(UIImage(data: basePNG)?.cgImage)
        let rotatedUIImage = UIImage(cgImage: baseCG, scale: 1.0, orientation: .right)
        let uiImageProvider = NSItemProvider(object: rotatedUIImage)
        uiImageProvider.suggestedName = "MarkupScreenshot"

        let stagedScreenshot = try await JXLShareAttachmentStager.stageProvider(uiImageProvider, index: 0, into: batch)
        let screenshotName = stagedScreenshot.originalFilename as NSString
        XCTAssertEqual(screenshotName.deletingPathExtension, "MarkupScreenshot")
        XCTAssertTrue(["png", "heic", "jpg", "jpeg"].contains(screenshotName.pathExtension.lowercased()), "\(screenshotName)")

        let dataOnlyProvider = NSItemProvider()
        let rawPNG = try Self.makeSolidPNGData(width: 16, height: 16, color: .systemGreen)
        dataOnlyProvider.suggestedName = "WebGraphic"
        dataOnlyProvider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            completion(rawPNG, nil)
            return nil
        }
        let stagedDataItem = try await JXLShareAttachmentStager.stageProvider(dataOnlyProvider, index: 1, into: batch)
        XCTAssertEqual(stagedDataItem.originalFilename, "WebGraphic.png")

        let diskPhoto = scratchRoot.appendingPathComponent("FromFilesShare.png")
        try rawPNG.write(to: diskPhoto)
        let fileURLProvider = NSItemProvider()
        let urlRep = diskPhoto.dataRepresentation
        fileURLProvider.registerDataRepresentation(forTypeIdentifier: UTType.fileURL.identifier, visibility: .all) { completion in
            completion(urlRep, nil)
            return nil
        }
        let stagedURLItem = try await JXLShareAttachmentStager.stageProvider(fileURLProvider, index: 2, into: batch)
        XCTAssertEqual(stagedURLItem.originalFilename, "FromFilesShare.png")

        let published = try batch.publish()
        XCTAssertEqual(published.items.count, 3)

        let adoptedScreenshot = try container.adoptFile(for: stagedScreenshot)
        let decodedScreenshot = try XCTUnwrap(UIImage(contentsOfFile: adoptedScreenshot.path))
        XCTAssertEqual(Int(decodedScreenshot.size.width * decodedScreenshot.scale), 10)
        XCTAssertEqual(Int(decodedScreenshot.size.height * decodedScreenshot.scale), 20)
    }


    func testDropStagerHandlesPhotosUIImageFilesFolderAndLivePhotoStillSelection() async throws {
        let rawPNG = try Self.makeSolidPNGData(width: 30, height: 12, color: .systemPurple)
        let cg = try XCTUnwrap(UIImage(data: rawPNG)?.cgImage)
        let rotated = UIImage(cgImage: cg, scale: 1.0, orientation: .left)
        let uiProvider = NSItemProvider(object: rotated)
        uiProvider.suggestedName = "DraggedFromPhotos"

        let droppedFolder = scratchRoot.appendingPathComponent("DroppedFolder", isDirectory: true)
        try FileManager.default.createDirectory(at: droppedFolder, withIntermediateDirectories: true)
        try rawPNG.write(to: droppedFolder.appendingPathComponent("f1.png"))
        try rawPNG.write(to: droppedFolder.appendingPathComponent("f2.jpg"))
        let folderProvider = NSItemProvider()
        let folderURLData = droppedFolder.dataRepresentation
        folderProvider.registerDataRepresentation(forTypeIdentifier: UTType.fileURL.identifier, visibility: .all) { completion in
            completion(folderURLData, nil)
            return nil
        }

        let staged = await JXLDropStager.stageProviders([uiProvider, folderProvider], allowVideo: false)
        defer {
            if let dir = staged.stagingDirectory {
                try? FileManager.default.removeItem(at: dir)
            }
        }
        XCTAssertEqual(staged.urls.count, 3)
        let uprightDropped = try XCTUnwrap(UIImage(contentsOfFile: staged.urls[0].path))
        XCTAssertEqual(Int(uprightDropped.size.width * uprightDropped.scale), 12)
        XCTAssertEqual(Int(uprightDropped.size.height * uprightDropped.scale), 30)
    }


    @MainActor
    func testPendingPickCountNeverPerformsSynchronousDiskEnumerationOnMainActorAndCameraCleansHandoffDirectory() async throws {
        let unmountedFolder = scratchRoot.appendingPathComponent("UnmountedCloudFolder", isDirectory: true)
        let uncountedPick = JXLPendingPick.files([unmountedFolder], precounted: nil, isPrecounted: false)
        XCTAssertNil(uncountedPick.count)
        let precountedPick = JXLPendingPick.files([unmountedFolder], precounted: 42, isPrecounted: true)
        XCTAssertEqual(precountedPick.count, 42)

        XCTAssertFalse(JXLPanoramaCameraAvailability.canTriggerPhotoCapture(isSessionRunning: false, hasActiveEnabledVideoConnection: true))
        XCTAssertFalse(JXLPanoramaCameraAvailability.canTriggerPhotoCapture(isSessionRunning: true, hasActiveEnabledVideoConnection: false))
        XCTAssertTrue(JXLPanoramaCameraAvailability.canTriggerPhotoCapture(isSessionRunning: true, hasActiveEnabledVideoConnection: true))

        JXLTestEnvironment.update { $0.availableCapacityProvider = { _ in 512 }; $0.safetyReserveBytes = 0 }
        let cam = JXLPanoramaCameraController()
        let camDir = cam.captureDir
        cam.captureShot()
        XCTAssertFalse(cam.isCapturing)
        XCTAssertEqual(cam.statusText, JXLDiskSpace.outOfSpaceMessage)
        cam.stop(discardCaptures: true)
        XCTAssertFalse(FileManager.default.fileExists(atPath: camDir.path))
        JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }

        let fakeCaptureDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.pano-capture-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: fakeCaptureDir, withIntermediateDirectories: true)
        let shotA = fakeCaptureDir.appendingPathComponent("shot-01.png")
        try Self.makeSolidPNGData(width: 48, height: 48).write(to: shotA)

        let sceneVM = JXLSceneViewModel(engine: RealDeviceMockEngine())
        sceneVM.importCapturedCameraURLs([shotA])
        for _ in 0..<80 {
            if !FileManager.default.fileExists(atPath: fakeCaptureDir.path) && !sceneVM.sourceFrames.isEmpty {
                break
            }
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(sceneVM.sourceFrames.count, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: fakeCaptureDir.path))
    }


    func testSubsampledDownsizeDecodeAdmitsLargeRasterAtTargetLongerSideAndPixelStreamThresholdHolds() throws {
        XCTAssertEqual(JXLEngine.pixelFileStreamThresholdBytes, 4 * 1_048_576)

        let bigPNG = try Self.makeSolidPNGData(width: 3200, height: 2400, color: .systemIndigo)
        let bigFile = scratchRoot.appendingPathComponent("LargePano.png")
        try bigPNG.write(to: bigFile)

        let tightGuard = JXLMemoryGuard(
            deviceClass: .phone,
            availableMemoryProvider: { 196 * 1_048_576 }
        )
        let admitted = try JXLImageAdmission.admit(
            fileURL: bigFile,
            preserveProRAWDNG: false,
            removeLocation: true,
            memoryGuard: tightGuard,
            effort: 7,
            maxPixels: nil,
            longerSide: 512,
            crop: nil
        )
        switch admitted {
        case .passThroughFile(_, _, _, let w, let h, _, _):
            XCTAssertEqual(w, 3200)
            XCTAssertEqual(h, 2400)
        case .decodedPixels(let rgba, let w, let h, _, _, _, _, _, _, _, _, _):
            XCTAssertEqual(w, 512)
            XCTAssertEqual(h, 384)
            XCTAssertEqual(rgba.count, 512 * 384 * 4)
        default:
            XCTFail("Unexpected admission case")
        }

        let tiffURL = scratchRoot.appendingPathComponent("LargeHostDecode.tiff")
        let src = try XCTUnwrap(CGImageSourceCreateWithData(bigPNG as CFData, nil))
        let cg = try XCTUnwrap(CGImageSourceCreateImageAtIndex(src, 0, nil))
        let dest = try XCTUnwrap(CGImageDestinationCreateWithURL(tiffURL as CFURL, UTType.tiff.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cg, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))

        let hostDecoded = try JXLImageAdmission.admit(
            fileURL: tiffURL,
            preserveProRAWDNG: false,
            removeLocation: false,
            memoryGuard: tightGuard,
            effort: 7,
            maxPixels: nil,
            longerSide: 512,
            crop: nil
        )
        if case .decodedPixels(let rgba, let w, let h, let depth, _, _, _, _, _, _, _, _) = hostDecoded {
            XCTAssertEqual(w, 512)
            XCTAssertEqual(h, 384)
            XCTAssertEqual(depth, 8)
            XCTAssertEqual(rgba.count, 512 * 384 * 4)
        } else {
            XCTFail("Expected host-decoded subsampled 512x384 RGBA8 buffer")
        }
    }

    @MainActor
    func testPastedAndDroppedPicturesKeepTheirOwnBytes() async throws {
        let pictures = (0..<6).map { Data([0xFF, 0xD8, 0xFF, 0xE0, UInt8($0)]) + Data(repeating: UInt8($0), count: 4_096) }
        let providers = pictures.map { bytes -> NSItemProvider in
            let provider = NSItemProvider()
            provider.suggestedName = "IMG_0001"
            provider.registerDataRepresentation(forTypeIdentifier: UTType.jpeg.identifier, visibility: .all) { done in
                done(bytes, nil)
                return nil
            }
            return provider
        }
        let staged = await JXLDropStager.stageProviders(providers, allowVideo: true)
        defer { if let directory = staged.stagingDirectory { try? FileManager.default.removeItem(at: directory) } }
        XCTAssertEqual(try staged.urls.map { try Data(contentsOf: $0) }, pictures)
        XCTAssertTrue(staged.urls.allSatisfy { $0.pathExtension.hasPrefix("jp") })
    }

    func testLongNamesKeepTheirExtensionAndFitOnTheDisk() {
        for letter in ["a", "写", "👩‍👩‍👧"] {
            let name = JXLSharedContainer.sanitizeFilename(String(repeating: letter, count: 240) + ".heic")
            XCTAssertTrue(name.hasSuffix(".heic"), name)
            XCTAssertLessThanOrEqual(name.utf8.count, 180)
            XCTAssertTrue(name.hasPrefix(letter))
        }
    }
}
