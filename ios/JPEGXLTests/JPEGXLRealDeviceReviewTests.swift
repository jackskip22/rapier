// SPDX-License-Identifier: MIT
// Real-device boundary regression tests for IOS-REVIEW-JXL:
// holds every system-boundary fault where simulator/unit fakes previously differed from real iOS hardware.
import CoreGraphics
import Foundation
import ImageIO
import os
import Photos
import PhotosUI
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
        achievedQuality: Double?
    ) async throws -> Bool {
        FileManager.default.fileExists(atPath: sourceURL.path) && JXLSignature.isValidJPEGXL(encodedBytes)
    }
}

/// Simulates real-iOS kernel sandbox extension tokens where:
/// - Only explicitly granted security-scoped URLs carry a token (`startAccessing` returns `true` only for them).
/// - Calling `stopAccessingSecurityScopedResource()` ONCE permanently revokes the token after picker dismissal.
/// - Child files inside a picked folder carry no token of their own and can only be read while the folder's scope is open.
private final class KernelSandboxTokenSimulator: @unchecked Sendable {
    private struct State {
        var grantedRoots: Set<String>
        var revokedRoots: Set<String> = []
        var stopCounts: [String: Int] = [:]
    }

    private let state: OSAllocatedUnfairLock<State>

    init(grantedURLs: [URL]) {
        let paths = Set(grantedURLs.map { $0.standardizedFileURL.path })
        self.state = OSAllocatedUnfairLock(initialState: State(grantedRoots: paths))
    }

    func install() {
        JXLSecurityScopeGate.installTestingHooks(
            start: { [weak self] url in
                guard let self else { return false }
                let key = url.standardizedFileURL.path
                return self.state.withLock { s in
                    guard s.grantedRoots.contains(key), !s.revokedRoots.contains(key) else {
                        return false
                    }
                    return true
                }
            },
            stop: { [weak self] url in
                guard let self else { return }
                let key = url.standardizedFileURL.path
                self.state.withLock { s in
                    s.revokedRoots.insert(key)
                    s.stopCounts[key, default: 0] += 1
                }
            },
            readProbe: { url in
                guard JXLSecurityScopeGate.isCurrentlyActive(url) else {
                    throw NSError(
                        domain: NSCocoaErrorDomain,
                        code: NSFileReadNoPermissionError,
                        userInfo: [NSFilePathErrorKey: url.path]
                    )
                }
            }
        )
    }

    func stopCount(for url: URL) -> Int {
        let key = url.standardizedFileURL.path
        return state.withLock { $0.stopCounts[key] ?? 0 }
    }
}

final class JPEGXLRealDeviceReviewTests: XCTestCase {
    private var scratchRoot: URL!

    override func setUpWithError() throws {
        JXLSecurityScopeGate.resetTestingHooks()
        JXLScopedFileAccess.resetTestingHooks()
        JXLDiskSpace.setAvailableCapacityProviderForTesting(nil)
        JXLSharedContainer.setMaxAttachmentBytesForTesting(nil)
        scratchRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-device-review-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratchRoot, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        JXLSecurityScopeGate.resetTestingHooks()
        JXLScopedFileAccess.resetTestingHooks()
        JXLDiskSpace.setAvailableCapacityProviderForTesting(nil)
        JXLSharedContainer.setMaxAttachmentBytesForTesting(nil)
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

    // MARK: - Item 1: Security-Scoped URL Lifecycle & Premature Kernel Token Revocation

    func testSecurityScopeLeaseSurvivesPrecountAndConvertSheetWithoutPrematureRevocation() throws {
        let externalDir = scratchRoot.appendingPathComponent("FilesProvider", isDirectory: true)
        try FileManager.default.createDirectory(at: externalDir, withIntermediateDirectories: true)
        let pickedFile = externalDir.appendingPathComponent("IMG_0001.PNG")
        try Self.makeSolidPNGData().write(to: pickedFile)

        let kernel = KernelSandboxTokenSimulator(grantedURLs: [pickedFile])
        kernel.install()

        // 1. Synchronous acquisition when `.fileImporter` returns before presenting Convert sheet.
        let pickerLease = JXLSecurityScopeGate.acquire([pickedFile])

        // 2. Precounting for Convert sheet ("Convert 1 photo") must NOT revoke the kernel token.
        let counted = JXLFilesService.supportedImageCount(in: [pickedFile])
        XCTAssertEqual(counted, 1)
        XCTAssertEqual(kernel.stopCount(for: pickedFile), 0)

        // 3. After the person taps Convert on JXLConvertSheet, staging still holds valid kernel access.
        let imported = try JXLFilesService.importSecurityScopedURLs([pickedFile])
        XCTAssertEqual(imported.count, 1)
        XCTAssertEqual(imported.first?.originalFilename, "IMG_0001.PNG")
        XCTAssertEqual(kernel.stopCount(for: pickedFile), 0)

        for file in imported {
            try? FileManager.default.removeItem(at: file.stagedURL.deletingLastPathComponent())
        }

        // 4. Releasing the outer picker lease revokes the kernel token exactly once, and post-release reads fail with 257.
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

        // Only `pickedFolder` carries a kernel security-scope token; `shot1` and `shot2` do not.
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

    // MARK: - Item 2: iCloud Drive `.icloud` Placeholders, Read-Only `0444`, & Locked-Screen File Protection

    func testICloudFolderPrecountAndImportMaterializesPlaceholdersAndDeduplicatesInFlightDownloads() throws {
        let icloudFolder = scratchRoot.appendingPathComponent("iCloudAlbum", isDirectory: true)
        let hiddenTrash = icloudFolder.appendingPathComponent(".Trash", isDirectory: true)
        try FileManager.default.createDirectory(at: hiddenTrash, withIntermediateDirectories: true)

        let bplistPlaceholder = Data("bplist00-evicted-icloud-placeholder".utf8)
        try bplistPlaceholder.write(to: icloudFolder.appendingPathComponent(".IMG_1001.PNG.icloud"))
        try bplistPlaceholder.write(to: icloudFolder.appendingPathComponent(".IMG_1002.JPG.icloud"))
        // In-flight download where both `.IMG_1003.PNG.icloud` and `IMG_1003.PNG` momentarily exist:
        try bplistPlaceholder.write(to: icloudFolder.appendingPathComponent(".IMG_1003.PNG.icloud"))
        let solidPNG = try Self.makeSolidPNGData()
        try solidPNG.write(to: icloudFolder.appendingPathComponent("IMG_1003.PNG"))

        // Genuine hidden metadata files/folders that must stay excluded:
        try Data("dsstore".utf8).write(to: icloudFolder.appendingPathComponent(".DS_Store"))
        try Data("appledouble".utf8).write(to: icloudFolder.appendingPathComponent("._IMG_1001.PNG"))
        try solidPNG.write(to: hiddenTrash.appendingPathComponent("deleted.png"))

        let downloadCounter = OSAllocatedUnfairLock(initialState: 0)
        JXLScopedFileAccess.installUbiquitousDownloadHookForTesting { rawURL in
            let unwrapped = JXLScopedFileAccess.unwrapICloudPlaceholderURL(rawURL)
            if let placeholder = unwrapped.placeholderURL,
               !FileManager.default.fileExists(atPath: unwrapped.logicalURL.path) {
                downloadCounter.withLock { $0 += 1 }
                try solidPNG.write(to: unwrapped.logicalURL)
                try? FileManager.default.removeItem(at: placeholder)
            }
        }

        // Metadata-only precount must see all 3 photos immediately without triggering ubiquitous downloads.
        XCTAssertEqual(JXLFilesService.supportedImageCount(in: [icloudFolder]), 3)
        XCTAssertEqual(downloadCounter.withLock { $0 }, 0)

        // Importing materializes the two evicted `.icloud` files and imports all 3 clean logical names.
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

        // Simulate Airplane Mode: ubiquitous download hook runs but cannot materialize `Vacation.png`.
        JXLScopedFileAccess.installUbiquitousDownloadHookForTesting { _ in }

        XCTAssertThrowsError(try JXLFilesService.importSecurityScopedURLs([icloudFolder])) { error in
            let jxl = error as? JXLError
            XCTAssertEqual(jxl?.code, "JXL_ICLOUD")
        }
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

    // MARK: - Item 3: Mid-Batch App-Kill, `tmp/` Purge, Container-UUID Rotation, & Active-Session Sweep Protection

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

        // Simulate iOS killing the app mid-batch, purging `tmp/` completely, and rotating the container UUID on update.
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

        // Removing the finished item must also clean up its durable `inputs/<id>-...` copy.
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

    // MARK: - Item 4: Photos Picker Limited/Syndicated Fallback & Zero-Byte Export Rejection

    func testPhotosPickerFallsBackToItemProviderWhenLimitedOrSyndicatedPhotoKitReadFailsAndRejectsZeroByteFiles() async throws {
        let pickerStage = scratchRoot.appendingPathComponent("PickerStage", isDirectory: true)
        try FileManager.default.createDirectory(at: pickerStage, withIntermediateDirectories: true)

        let sourcePNG = scratchRoot.appendingPathComponent("Syndicated.png")
        try Self.makeSolidPNGData().write(to: sourcePNG)
        let provider = NSItemProvider(contentsOf: sourcePNG)!

        // 1. Limited / Syndicated asset whose PhotoKit resource stream fails with PHPhotosErrorDomain 3311
        // falls back cleanly to the out-of-process PHPicker itemProvider grant.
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

        // 2. Full-disk and offline iCloud errors must NOT silently fall back or mask the failure.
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

        // 3. Zero-byte placeholder returned by an evicted NSItemProvider must be rejected with JXL_INPUT.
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

    // MARK: - Item 5: Share Extension Screenshot Markup HUD (`UIImage`), `Data`, & `file-url` Providers

    func testShareAttachmentStagerHandlesInMemoryUIImageScreenshotDataAndFileURLAttachments() async throws {
        let sharedRoot = scratchRoot.appendingPathComponent("ShareStagerGroup", isDirectory: true)
        let container = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        let batch = container.beginBatch()

        // 1. Rotated in-memory UIImage (iOS Screenshot Markup HUD / Notes share without file representation):
        let basePNG = try Self.makeSolidPNGData(width: 20, height: 10, color: .systemRed)
        let baseCG = try XCTUnwrap(UIImage(data: basePNG)?.cgImage)
        let rotatedUIImage = UIImage(cgImage: baseCG, scale: 1.0, orientation: .right)
        let uiImageProvider = NSItemProvider(object: rotatedUIImage)
        uiImageProvider.suggestedName = "MarkupScreenshot"

        let stagedScreenshot = try await JXLShareAttachmentStager.stageProvider(uiImageProvider, index: 0, into: batch)
        // A UIImage provider offers the system's own encoding first (HEIC on current iOS, run 48485959359), and that file is
        // what gets staged: the name keeps the suggested stem and a picture extension; the size check below holds upright.
        let screenshotName = stagedScreenshot.originalFilename as NSString
        XCTAssertEqual(screenshotName.deletingPathExtension, "MarkupScreenshot")
        XCTAssertTrue(["png", "heic", "jpg", "jpeg"].contains(screenshotName.pathExtension.lowercased()), "\(screenshotName)")

        // 2. Raw Data-only provider where file-representation fails (e.g. Safari web image buffer):
        let dataOnlyProvider = NSItemProvider()
        let rawPNG = try Self.makeSolidPNGData(width: 16, height: 16, color: .systemGreen)
        dataOnlyProvider.suggestedName = "WebGraphic"
        dataOnlyProvider.registerDataRepresentation(forTypeIdentifier: UTType.png.identifier, visibility: .all) { completion in
            completion(rawPNG, nil)
            return nil
        }
        let stagedDataItem = try await JXLShareAttachmentStager.stageProvider(dataOnlyProvider, index: 1, into: batch)
        XCTAssertEqual(stagedDataItem.originalFilename, "WebGraphic.png")

        // 3. `public.file-url`-only provider (third-party document picker share):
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

        // Verify the rotated UIImage was normalized upright (10x20 after `.right` rotation of 20x10).
        let adoptedScreenshot = try container.adoptFile(for: stagedScreenshot)
        let decodedScreenshot = try XCTUnwrap(UIImage(contentsOfFile: adoptedScreenshot.path))
        XCTAssertEqual(Int(decodedScreenshot.size.width * decodedScreenshot.scale), 10)
        XCTAssertEqual(Int(decodedScreenshot.size.height * decodedScreenshot.scale), 20)
    }

    // MARK: - Item 6: Unified iPad Drag-and-Drop (`JXLDropStager`) Across All Four Tabs

    func testDropStagerHandlesPhotosUIImageFilesFolderAndLivePhotoStillSelection() async throws {
        // 1. Photos.app / Safari in-memory rotated UIImage drop -> upright PNG
        let rawPNG = try Self.makeSolidPNGData(width: 30, height: 12, color: .systemPurple)
        let cg = try XCTUnwrap(UIImage(data: rawPNG)?.cgImage)
        let rotated = UIImage(cgImage: cg, scale: 1.0, orientation: .left)
        let uiProvider = NSItemProvider(object: rotated)
        uiProvider.suggestedName = "DraggedFromPhotos"

        // 2. Files.app folder drop containing two images via `public.file-url`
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

    // MARK: - Item 7: Non-Blocking `JXLPendingPick.count` & First-Launch Panorama Camera Readiness + Cleanup

    @MainActor
    func testPendingPickCountNeverPerformsSynchronousDiskEnumerationOnMainActorAndCameraCleansHandoffDirectory() async throws {
        // 1. `JXLPendingPick.count` is pure O(1) and never hits disk/FileProvider even if a security-scoped URL is un-precounted.
        let unmountedFolder = scratchRoot.appendingPathComponent("UnmountedCloudFolder", isDirectory: true)
        let uncountedPick = JXLPendingPick.files([unmountedFolder], precounted: nil, isPrecounted: false)
        XCTAssertNil(uncountedPick.count)
        let precountedPick = JXLPendingPick.files([unmountedFolder], precounted: 42, isPrecounted: true)
        XCTAssertEqual(precountedPick.count, 42)

        // 2. First-launch camera readiness guard refuses shutter before AVCaptureSession and video connection are active,
        // and refuses capture cleanly when disk space is exhausted.
        XCTAssertFalse(JXLPanoramaCameraAvailability.canTriggerPhotoCapture(isSessionRunning: false, hasActiveEnabledVideoConnection: true))
        XCTAssertFalse(JXLPanoramaCameraAvailability.canTriggerPhotoCapture(isSessionRunning: true, hasActiveEnabledVideoConnection: false))
        XCTAssertTrue(JXLPanoramaCameraAvailability.canTriggerPhotoCapture(isSessionRunning: true, hasActiveEnabledVideoConnection: true))

        JXLDiskSpace.setAvailableCapacityProviderForTesting({ _ in 512 }, safetyReserveBytes: 0)
        let cam = JXLPanoramaCameraController()
        let camDir = cam.captureDir
        cam.captureShot()
        XCTAssertFalse(cam.isCapturing)
        XCTAssertEqual(cam.statusText, JXLDiskSpace.outOfSpaceMessage)
        cam.stop(discardCaptures: true)
        XCTAssertFalse(FileManager.default.fileExists(atPath: camDir.path))
        JXLDiskSpace.setAvailableCapacityProviderForTesting(nil)

        // 3. Handed-off `app.jpegxl.pano-capture-*` directory is cleaned automatically once Scene copies the shots.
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

    // MARK: - Item 8: Simultaneous Host + WebContent Peak Memory & Subsampled Downsize Admission

    func testSubsampledDownsizeDecodeAdmitsLargeRasterAtTargetLongerSideAndPixelStreamThresholdHolds() throws {
        XCTAssertEqual(JXLEngine.pixelFileStreamThresholdBytes, 4 * 1_048_576)

        // Create a 3,200 x 2,400 (7.68 MP, 30.7 MB full RGBA) PNG and admit with `longerSide: 512` under a tight
        // simulated host memory budget (196 MB, where safety floor is 160 MB -> 36 MB usable).
        // Subsampled thumbnail decode keeps the intermediate surface at 512x384 (~786 KB) instead of 30.7 MB.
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

        // Now force host decode (`crop: nil` on TIFF, which is not pass-through) to exercise `decodeHostImageSource` directly:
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
}
