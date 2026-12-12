// SPDX-License-Identifier: MIT
// Unit and integration tests for automatic Photos library conversion (`IOS-JPEGXL-AUTO`):
//   1. Three switches default OFF on fresh install, nested camera-photo visibility & state restoration, persistence.
//   2. `PHPersistentChangeToken` baseline on enable (pre-existing untouched), inserted/deleted/app-saved handling, expiry.
//   3. Screenshot, saved-image, and camera-photo classification + Live Photo / already-JXL / unreadable skip counting.
//   4. Real `JXLEngine` conversion + post-save verification (carried JPEG byte restore, lossless PNG, camera lossy, GIF).
//   5. Verify-before-delete gating (missed target, corrupted read-back, edited custody, missing replacement).
//   6. Persistent pending-deletion list across launches, immediate `deleteAssets` on open, decline suppression, re-offer.
import CoreGraphics
import CoreLocation
import Foundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private final class MockAutoPhotoLibraryBackend: JXLAutoPhotoLibraryBackend, @unchecked Sendable {
    private let lock = NSLock()

    var authStatus: PHAuthorizationStatus = .authorized
    var requestedAuthCount = 0
    var tokenCounter = 1
    var currentToken: Data = Data("token-1".utf8)
    var pendingChanges: [JXLAutoPersistentChangeBatch] = []
    var throwExpiredOnNextFetch = false

    struct SeededAsset {
        var inspected: JXLAutoInspectedAsset?
        var exists: Bool
        var currentCustody: JXLArchiveAssetCustody?
        var rawBytes: Data?
    }

    var assets: [String: SeededAsset] = [:]
    var savedAssets: [String: (data: Data, filename: String, metadata: JXLAssetMetadata, removeLocation: Bool)] = [:]
    var corruptedReadBackByAssetID: [String: Data] = [:]
    var deleteError: Error?
    private(set) var deleteCalls: [[String]] = []
    private var nextSavedIndex = 1

    func withLock<T>(_ body: () throws -> T) rethrows -> T {
        lock.lock()
        defer { lock.unlock() }
        return try body()
    }

    func seedPhoto(
        id: String,
        data: Data,
        filename: String,
        uti: String,
        mediaSubtypes: PHAssetMediaSubtype = [],
        creationDate: Date? = Date(timeIntervalSince1970: 1_733_400_000),
        location: CLLocation? = nil,
        isFavorite: Bool = false,
        albums: [String] = [],
        resources: [JXLArchiveResourceKind] = [.photo],
        isLivePhoto: Bool = false,
        hasAdjustments: Bool = false
    ) {
        let sha = JXLDigest.sha256Hex(data)
        let dims = Self.pixelDimensions(of: data)
        let identity = JXLArchiveResourceIdentity(
            assetLocalIdentifier: id,
            kind: .photo,
            uniformTypeIdentifier: uti,
            originalFilename: filename,
            pixelWidth: dims.width,
            pixelHeight: dims.height,
            byteCount: data.count,
            sha256: sha
        )
        let custody = JXLArchiveAssetCustody(
            mediaTypeIsImage: true,
            resources: resources,
            isLivePhoto: isLivePhoto,
            hasAdjustments: hasAdjustments,
            adjustmentFormatIdentifier: hasAdjustments ? "com.apple.photo" : nil,
            modificationDate: creationDate,
            checkedResource: identity
        )
        let placeholderURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("seed-\(UUID().uuidString.lowercased())-\(filename)")
        let metadata = JXLAssetMetadata(
            localIdentifier: id,
            originalFilename: filename,
            uniformTypeIdentifier: uti,
            creationDate: creationDate,
            location: location,
            isFavorite: isFavorite,
            albumLocalIdentifiers: albums
        )
        let picked = JXLPickedPhoto(
            stagedFileURL: placeholderURL,
            byteCount: data.count,
            sha256: sha,
            metadata: metadata
        )
        withLock {
            assets[id] = SeededAsset(
                inspected: .loaded(picked: picked, custody: custody, mediaSubtypesRaw: mediaSubtypes.rawValue),
                exists: true,
                currentCustody: custody,
                rawBytes: data
            )
        }
    }

    func seedUnreadable(id: String, hasCameraSubtypeOnly: Bool = false) {
        withLock {
            assets[id] = SeededAsset(
                inspected: .unreadable(hasCameraSubtypeOnly: hasCameraSubtypeOnly),
                exists: true,
                currentCustody: nil,
                rawBytes: nil
            )
        }
    }

    func enqueueChange(inserted: [String], deleted: Set<String> = []) {
        withLock {
            tokenCounter += 1
            let nextToken = Data("token-\(tokenCounter)".utf8)
            currentToken = nextToken
            pendingChanges.append(
                JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: inserted,
                    deletedAssetIdentifiers: deleted,
                    newTokenData: nextToken
                )
            )
        }
    }

    func authorizationStatus() -> PHAuthorizationStatus {
        withLock { authStatus }
    }

    func requestReadWriteAuthorization() async -> PHAuthorizationStatus {
        withLock {
            requestedAuthCount += 1
            if authStatus == .notDetermined {
                authStatus = .authorized
            }
            return authStatus
        }
    }

    func currentChangeTokenData() -> Data? {
        withLock { currentToken }
    }

    func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch {
        try withLock {
            if throwExpiredOnNextFetch {
                throwExpiredOnNextFetch = false
                tokenCounter += 1
                let fresh = Data("token-fresh-\(tokenCounter)".utf8)
                currentToken = fresh
                throw JXLAutoChangeTokenError.expired(freshTokenData: fresh)
            }
            guard !pendingChanges.isEmpty else {
                return JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: [],
                    deletedAssetIdentifiers: [],
                    newTokenData: currentToken
                )
            }
            var inserted: [String] = []
            var seen = Set<String>()
            var deleted = Set<String>()
            var latest = tokenData
            for batch in pendingChanges {
                latest = batch.newTokenData
                for id in batch.insertedAssetIdentifiers where !seen.contains(id) {
                    seen.insert(id)
                    inserted.append(id)
                }
                deleted.formUnion(batch.deletedAssetIdentifiers)
            }
            pendingChanges.removeAll()
            return JXLAutoPersistentChangeBatch(
                insertedAssetIdentifiers: inserted,
                deletedAssetIdentifiers: deleted,
                newTokenData: latest
            )
        }
    }

    func inspectInsertedAsset(localIdentifier: String, into stagingDirectory: URL) async throws -> JXLAutoInspectedAsset? {
        let entry = withLock { assets[localIdentifier] }
        guard let entry, entry.exists, let inspected = entry.inspected else { return nil }
        switch inspected {
        case .unreadable(let camOnly):
            return .unreadable(hasCameraSubtypeOnly: camOnly)
        case .loaded(let picked, let custody, let subtypesRaw):
            guard let bytes = entry.rawBytes else {
                return .unreadable(hasCameraSubtypeOnly: false)
            }
            try FileManager.default.createDirectory(at: stagingDirectory, withIntermediateDirectories: true)
            let dst = stagingDirectory.appendingPathComponent(
                "\(UUID().uuidString.prefix(8))-\(picked.metadata.originalFilename)",
                isDirectory: false
            )
            try bytes.write(to: dst, options: .atomic)
            let stagedPicked = JXLPickedPhoto(
                stagedFileURL: dst,
                byteCount: bytes.count,
                sha256: JXLDigest.sha256Hex(bytes),
                metadata: picked.metadata
            )
            return .loaded(picked: stagedPicked, custody: custody, mediaSubtypesRaw: subtypesRaw)
        }
    }

    func assetExists(localIdentifier: String) async -> Bool {
        withLock {
            if let orig = assets[localIdentifier] {
                return orig.exists
            }
            return savedAssets[localIdentifier] != nil
        }
    }

    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        try withLock {
            guard let orig = assets[localIdentifier], orig.exists, let custody = orig.currentCustody else {
                throw JXLError(code: "JXL_INPUT", message: "Missing custody for \(localIdentifier)")
            }
            return custody
        }
    }

    func saveNewJPEGXLAsset(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata,
        removeLocation: Bool
    ) async throws -> String {
        let jxlData = try Data(contentsOf: fileURL)
        return withLock {
            let newID = "saved-jxl-\(nextSavedIndex)"
            nextSavedIndex += 1
            savedAssets[newID] = (jxlData, preferredFilename, metadata, removeLocation)
            // Photos records every newly saved asset in its persistent change history too.
            tokenCounter += 1
            let nextToken = Data("token-\(tokenCounter)".utf8)
            currentToken = nextToken
            pendingChanges.append(
                JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: [newID],
                    deletedAssetIdentifiers: [],
                    newTokenData: nextToken
                )
            )
            return newID
        }
    }

    func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        try withLock {
            if let corrupted = corruptedReadBackByAssetID[localIdentifier] {
                return corrupted
            }
            guard let saved = savedAssets[localIdentifier] else {
                throw JXLError(code: "JXL_IO", message: "Missing saved asset \(localIdentifier)")
            }
            return saved.data
        }
    }

    func deleteOriginalAssets(localIdentifiers: [String]) async throws {
        try withLock {
            deleteCalls.append(localIdentifiers)
            if let deleteError {
                throw deleteError
            }
            for id in localIdentifiers {
                assets[id]?.exists = false
            }
        }
    }

    private static func pixelDimensions(of data: Data) -> (width: Int, height: Int) {
        guard let src = CGImageSourceCreateWithData(data as CFData, nil),
              let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
              let w = props[kCGImagePropertyPixelWidth] as? Int,
              let h = props[kCGImagePropertyPixelHeight] as? Int else {
            return (64, 48)
        }
        return (w, h)
    }
}

private actor FastAutoMockEngine: JXLEngineProtocol {
    nonisolated let cannedJXL = Data([0xFF, 0x0A, 0x10, 0x20, 0x30, 0x40, 0x50, 0x60])
    var meetsTargetOverride: Bool = true
    var verifyResultOverride: Bool = true
    var throwOnVerify = false
    private(set) var recordedFileOptions: [String: JXLEncodeOptions] = [:]

    func setBehavior(meetsTarget: Bool = true, verifyResult: Bool = true, throwOnVerify: Bool = false) {
        self.meetsTargetOverride = meetsTarget
        self.verifyResultOverride = verifyResult
        self.throwOnVerify = throwOnVerify
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let kept: JXLKeptKind = options.fidelity == .exact ? .pixels : .lossy
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 64,
            height: 48,
            kept: kept,
            meetsTarget: meetsTargetOverride,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: data.count,
            usedWebGPU: false,
            achievedQuality: 90
        )
    }

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let data = try Data(contentsOf: url)
        recordedFileOptions[url.lastPathComponent] = options
        let isCarry = JXLSignature.isJPEG(data) && options.fidelity == .exact && options.jpegMode == .preserveExactBytes
        let kept: JXLKeptKind = isCarry ? .jpegBytes : (options.fidelity == .exact ? .pixels : .lossy)
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 64,
            height: 48,
            kept: kept,
            meetsTarget: meetsTargetOverride,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: data.count,
            usedWebGPU: false,
            achievedQuality: options.fidelity == .exact ? 100 : 90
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
            meetsTarget: meetsTargetOverride,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: jpegData.count,
            usedWebGPU: false,
            achievedQuality: 100
        )
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data {
        Data()
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 128, count: 64 * 48 * 4), width: 64, height: 48, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 64,
            height: 48,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: true,
            hasExif: true,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        if throwOnVerify {
            throw JXLError(code: "JXL_VERIFICATION", message: "Simulated archive verification failure.")
        }
        return verifyResultOverride && encodedJXL == cannedJXL
    }

    func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind?,
        achievedQuality: Double?
    ) async throws -> Bool {
        if throwOnVerify {
            throw JXLError(code: "JXL_TARGET", message: "Simulated verification target failure.")
        }
        return verifyResultOverride && encodedBytes == cannedJXL
    }
}

final class JPEGXLAutoConversionTests: XCTestCase {
    private var tempDir: URL!
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-auto-tests-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        suiteName = "app.jpegxl.auto.tests.\(UUID().uuidString.lowercased())"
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

    // MARK: - 1. Switch Defaults, Nesting & Persistence

    @MainActor
    func testThreeSwitchesDefaultOffNestingAndPersistenceAcrossLaunches() {
        let freshPrefs = JXLConverterPreferences.load(from: defaults)
        XCTAssertFalse(freshPrefs.convertNewPictures)
        XCTAssertFalse(freshPrefs.includeCameraPhotos)
        XCTAssertFalse(freshPrefs.deleteVerifiedOriginals)
        XCTAssertFalse(freshPrefs.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(freshPrefs.convertsCameraPhotos)

        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-switches"))
        let vm = PlaceholderConvertViewModel(queue: queue, userDefaults: defaults, autoConverter: nil)

        XCTAssertFalse(vm.convertNewPictures)
        XCTAssertFalse(vm.includeCameraPhotos)
        XCTAssertFalse(vm.deleteVerifiedOriginals)
        XCTAssertNil(vm.advancedSummary)

        // Turning the first switch ON never turns camera photos ON.
        vm.setConvertNewPictures(true)
        XCTAssertTrue(vm.convertNewPictures)
        XCTAssertFalse(vm.includeCameraPhotos)
        XCTAssertTrue(vm.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(vm.convertsCameraPhotos)
        XCTAssertEqual(vm.advancedSummary, "Auto")

        // Turning camera photos ON enables both modes while parent is ON.
        vm.setIncludeCameraPhotos(true)
        XCTAssertTrue(vm.includeCameraPhotos)
        XCTAssertTrue(vm.convertsCameraPhotos)

        // Turning parent OFF disables conversion for both while remembering includeCameraPhotos.
        vm.setConvertNewPictures(false)
        XCTAssertFalse(vm.convertNewPictures)
        XCTAssertFalse(vm.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(vm.convertsCameraPhotos)
        XCTAssertTrue(vm.includeCameraPhotos)

        // Turning parent back ON restores includeCameraPhotos to its last setting.
        vm.setConvertNewPictures(true)
        XCTAssertTrue(vm.convertNewPictures)
        XCTAssertTrue(vm.includeCameraPhotos)
        XCTAssertTrue(vm.convertsCameraPhotos)

        vm.setDeleteVerifiedOriginals(true)
        XCTAssertTrue(vm.deleteVerifiedOriginals)

        // Relaunching loads all three switches accurately.
        let relaunched = PlaceholderConvertViewModel(queue: queue, userDefaults: defaults, autoConverter: nil)
        XCTAssertTrue(relaunched.convertNewPictures)
        XCTAssertTrue(relaunched.includeCameraPhotos)
        XCTAssertTrue(relaunched.deleteVerifiedOriginals)

        relaunched.resetToDefaults()
        XCTAssertFalse(relaunched.convertNewPictures)
        XCTAssertFalse(relaunched.includeCameraPhotos)
        XCTAssertFalse(relaunched.deleteVerifiedOriginals)
    }

    // MARK: - 2. Change-Token Reading (Pre-existing, Inserted, Deleted, App-Saved & Expired)

    @MainActor
    func testChangeTokenStartsOnEnableSkipsPreExistingAndAppSavedAndHandlesDeletedAndExpiredTokens() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let registry = JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("registry.json"))
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-token"))
        let autoDir = tempDir.appendingPathComponent("auto-token", isDirectory: true)

        let savedSample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        backend.seedPhoto(id: "pre-existing-1", data: savedSample, filename: "OldSaved.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["pre-existing-1"])

        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: autoDir,
            appSavedRegistry: registry,
            requireNativeImageIODecode: false
        )

        // Enable feature: baseline token starts NOW (`currentToken`), ignoring earlier history.
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.save(to: defaults)
        backend.withLock { backend.pendingChanges.removeAll() }
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 0, "Pre-existing photos before enable must never be touched")

        // Seed 3 post-enable insertions:
        //  - "new-saved-1": valid new saved image (should convert)
        //  - "deleted-before-scan": inserted then deleted before scan (must skip)
        //  - "manual-app-save": written by the app itself and recorded in JXLAutoAppSavedRegistry (must skip)
        backend.seedPhoto(id: "new-saved-1", data: savedSample, filename: "NewSaved.jpg", uti: UTType.jpeg.identifier)
        backend.seedPhoto(id: "deleted-before-scan", data: savedSample, filename: "Transient.jpg", uti: UTType.jpeg.identifier)
        backend.seedPhoto(id: "manual-app-save", data: engine.cannedJXL, filename: "ManualOut.jxl", uti: JXLUTType.jpegXL.identifier)
        registry.record("manual-app-save")
        backend.enqueueChange(
            inserted: ["new-saved-1", "deleted-before-scan", "manual-app-save"],
            deleted: ["deleted-before-scan"]
        )

        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertEqual(converter.summary.totalSkippedCount, 0, "App-saved JXL must not be counted as externally skipped")
        XCTAssertEqual(backend.savedAssets.count, 1)
        let savedReplacementID = try XCTUnwrap(backend.savedAssets.keys.first)
        XCTAssertTrue(registry.contains(savedReplacementID), "Auto-saved JXL must be registered so it is never re-converted")

        // Next foreground scan sees `savedReplacementID` in PhotoKit's persistent change batch and must skip it silently.
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertEqual(converter.summary.totalSkippedCount, 0)

        // Simulate expired PHPersistentChangeToken: converter refreshes token cleanly without touching older items.
        backend.withLock { backend.throwExpiredOnNextFetch = true }
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 1)
    }

    // MARK: - 3. Classification & Skip-Reason Accounting

    @MainActor
    func testClassificationTellsScreenshotsSavedImagesAndCameraPhotosApartAndCountsSkipReasons() async throws {
        let screenshotURL = tempDir.appendingPathComponent("IMG_1001.PNG")
        try Self.makePNG(width: 80, height: 120, userComment: "Screenshot").write(to: screenshotURL)

        // 1. Screenshot via PhotoKit `.photoScreenshot` subtype AND via EXIF UserComment fallback
        let subtypeSignals = JXLPhotoAssetClassifier.extractSignals(
            from: screenshotURL,
            mediaSubtypes: [.photoScreenshot],
            uniformTypeIdentifier: UTType.png.identifier,
            originalFilename: "IMG_1001.PNG",
            isLivePhoto: false
        )
        XCTAssertEqual(JXLPhotoAssetClassifier.classify(subtypeSignals), .screenshot)

        let exifSignals = JXLPhotoAssetClassifier.extractSignals(
            from: screenshotURL,
            mediaSubtypes: [],
            uniformTypeIdentifier: UTType.png.identifier,
            originalFilename: "ForwardedScreen.png",
            isLivePhoto: false
        )
        XCTAssertEqual(JXLPhotoAssetClassifier.classify(exifSignals), .screenshot)

        // 2. Camera photo with EXIF Make + Model + Lens/Exposure metadata
        let cameraURL = tempDir.appendingPathComponent("IMG_2045.JPG")
        try Self.makeCameraJPEG(width: 96, height: 64).write(to: cameraURL)
        let cameraSignals = JXLPhotoAssetClassifier.extractSignals(
            from: cameraURL,
            mediaSubtypes: [],
            uniformTypeIdentifier: UTType.jpeg.identifier,
            originalFilename: "IMG_2045.JPG",
            isLivePhoto: false
        )
        XCTAssertEqual(JXLPhotoAssetClassifier.classify(cameraSignals), .cameraPhoto)

        // 3. Raw DNG & camera capture subtypes classify as cameraPhoto
        XCTAssertEqual(
            JXLPhotoAssetClassifier.classify(
                JXLPhotoAssetSignals(uniformTypeIdentifier: "com.adobe.raw-image", originalFilename: "IMG_3001.DNG")
            ),
            .cameraPhoto
        )
        XCTAssertEqual(
            JXLPhotoAssetClassifier.classify(
                JXLPhotoAssetSignals(hasCameraCaptureSubtype: true, originalFilename: "Pano.jpg")
            ),
            .cameraPhoto
        )

        // 4. Web/chat saved JPEG with no MakerApple and no exposure/lens EXIF classifies as savedImage
        let webURL = tempDir.appendingPathComponent("SafariSave.jpg")
        let webData = try Self.makeSavedWebJPEG(width: 96, height: 64)
        try webData.write(to: webURL)
        let webSignals = JXLPhotoAssetClassifier.extractSignals(
            from: webURL,
            mediaSubtypes: [],
            uniformTypeIdentifier: UTType.jpeg.identifier,
            originalFilename: "SafariSave.jpg",
            isLivePhoto: false
        )
        XCTAssertEqual(JXLPhotoAssetClassifier.classify(webSignals), .savedImage)

        // 5. End-to-end skip reasons & camera-switch filtering
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-classify"))
        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-classify"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-classify.json")),
            requireNativeImageIODecode: false
        )

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.includeCameraPhotos = false
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let cameraData = try Data(contentsOf: cameraURL)
        let screenshotData = try Data(contentsOf: screenshotURL)
        backend.seedPhoto(id: "cam-ignored", data: cameraData, filename: "IMG_2045.JPG", uti: UTType.jpeg.identifier)
        backend.seedPhoto(id: "shot-1", data: screenshotData, filename: "IMG_1001.PNG", uti: UTType.png.identifier, mediaSubtypes: [.photoScreenshot])
        backend.seedPhoto(id: "web-1", data: webData, filename: "SafariSave.jpg", uti: UTType.jpeg.identifier)
        backend.seedPhoto(
            id: "live-saved-1",
            data: webData,
            filename: "SharedLive.jpg",
            uti: UTType.jpeg.identifier,
            mediaSubtypes: [.photoLive],
            resources: [.photo, .pairedVideo],
            isLivePhoto: true
        )
        backend.seedPhoto(
            id: "external-jxl-1",
            data: engine.cannedJXL,
            filename: "Downloaded.jxl",
            uti: JXLUTType.jpegXL.identifier
        )
        backend.seedUnreadable(id: "corrupt-1")
        backend.enqueueChange(inserted: ["cam-ignored", "shot-1", "web-1", "live-saved-1", "external-jxl-1", "corrupt-1"])

        await converter.onAppDidBecomeActive()

        XCTAssertEqual(converter.summary.convertedCount, 2, "Screenshot and saved image convert while camera photo is ignored")
        XCTAssertEqual(converter.summary.skippedLivePhotoCount, 1)
        XCTAssertEqual(converter.summary.skippedAlreadyJPEGXLCount, 1)
        XCTAssertEqual(converter.summary.skippedUnreadableCount, 1)
        XCTAssertEqual(
            converter.summary.skippedSummaryLine,
            "Left as is: 1 Live Photo, 1 already JPEG XL, 1 unreadable."
        )

        // Enabling `includeCameraPhotos` converts subsequent camera photos using the converter's default photo setting.
        prefs.includeCameraPhotos = true
        prefs.qualityNumber = 88
        prefs.save(to: defaults)
        let camHEIC = try Self.makeCameraHEIC(width: 96, height: 64)
        backend.seedPhoto(id: "cam-heic-2", data: camHEIC, filename: "IMG_2046.HEIC", uti: UTType.heic.identifier)
        backend.enqueueChange(inserted: ["cam-heic-2"])

        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 3)
        let recorded = await engine.recordedFileOptions
        let heicOpts = try XCTUnwrap(recorded.first { $0.key.hasSuffix("IMG_2046.HEIC") }?.value)
        XCTAssertEqual(heicOpts.fidelity, .lossy(quality: 88))
    }

    // MARK: - 4. Real Engine Conversion, Metadata Preservation & Multi-Frame Animation

    @MainActor
    func testRealEngineAutoConvertsCarriedJPEGLosslessScreenshotCameraHEICAndAnimatedGIF() async throws {
        let engine = JXLEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-real"))
        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-real"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-real.json"))
        )

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.includeCameraPhotos = true
        prefs.effort = 3
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let captureDate = Date(timeIntervalSince1970: 1_733_390_000)
        let captureLoc = CLLocation(latitude: -31.9523, longitude: 115.8613)
        let webJPEG = try Self.makeSavedWebJPEG(width: 96, height: 72)
        let screenshotPNG = try Self.makePNG(width: 80, height: 60, userComment: "Screenshot")
        let camHEIC = try Self.makeCameraHEIC(width: 96, height: 72)
        let animGIF = try Self.makeAnimatedGIF(width: 48, height: 48)

        backend.seedPhoto(
            id: "real-jpeg",
            data: webJPEG,
            filename: "ArticleChart.jpg",
            uti: UTType.jpeg.identifier,
            creationDate: captureDate,
            location: captureLoc,
            isFavorite: true,
            albums: ["album-favorites-trip"]
        )
        backend.seedPhoto(
            id: "real-shot",
            data: screenshotPNG,
            filename: "IMG_9001.PNG",
            uti: UTType.png.identifier,
            mediaSubtypes: [.photoScreenshot]
        )
        backend.seedPhoto(
            id: "real-heic",
            data: camHEIC,
            filename: "IMG_9002.HEIC",
            uti: UTType.heic.identifier
        )
        backend.seedPhoto(
            id: "real-gif",
            data: animGIF,
            filename: "Reaction.gif",
            uti: UTType.gif.identifier
        )
        backend.enqueueChange(inserted: ["real-jpeg", "real-shot", "real-heic", "real-gif"])

        let shortcutOutcome = await converter.runShortcutPass()
        XCTAssertTrue(shortcutOutcome.featureEnabled)

        let expectedKinds: [(kind: String, id: String, filename: String)] = [
            ("carried JPEG", "real-jpeg", "ArticleChart.jpg"),
            ("lossless screenshot PNG", "real-shot", "IMG_9001.PNG"),
            ("camera HEIC", "real-heic", "IMG_9002.HEIC"),
            ("animated GIF", "real-gif", "Reaction.gif"),
        ]
        var missingSavedKinds: [String] = []
        var missingPendingKinds: [String] = []
        for expected in expectedKinds {
            let reasonSuffix = converter.failureReason(forOriginalIdentifier: expected.id).map { " — \($0)" } ?? ""
            let wasSaved = backend.savedAssets.values.contains { $0.filename == expected.filename }
            let wasStaged = converter.pendingDeletionIdentifiers.contains(expected.id)
            XCTAssertTrue(
                wasSaved,
                "Auto-conversion failed to convert and verify \(expected.kind) (\(expected.filename))\(reasonSuffix)"
            )
            XCTAssertTrue(
                wasStaged,
                "Auto-conversion failed to stage \(expected.kind) (\(expected.id)) for verified deletion\(reasonSuffix)"
            )
            if !wasSaved {
                missingSavedKinds.append("\(expected.kind) (\(expected.filename))\(reasonSuffix)")
            }
            if !wasStaged {
                missingPendingKinds.append("\(expected.kind) (\(expected.id))\(reasonSuffix)")
            }
        }
        XCTAssertEqual(
            shortcutOutcome.converted,
            4,
            "Failed kinds: \(missingSavedKinds.joined(separator: ", "))"
        )
        XCTAssertEqual(
            converter.pendingDeletionIdentifiers.count,
            4,
            "Unstaged kinds: \(missingPendingKinds.joined(separator: ", "))"
        )

        // Verify saved JPEG XL restores the exact original JPEG bytes and preserves Photos metadata.
        let savedJPEGEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "ArticleChart.jpg" },
            "Missing converted carried JPEG (ArticleChart.jpg)"
        )
        let restoredBytes = try await engine.restoreJPEG(savedJPEGEntry.data)
        XCTAssertEqual(restoredBytes, webJPEG, "Carried JPEG must restore byte for byte")
        XCTAssertEqual(savedJPEGEntry.metadata.creationDate, captureDate)
        XCTAssertEqual(savedJPEGEntry.metadata.isFavorite, true)
        XCTAssertEqual(savedJPEGEntry.metadata.albumLocalIdentifiers, ["album-favorites-trip"])
        XCTAssertFalse(savedJPEGEntry.removeLocation)

        // Verify lossless screenshot PNG and camera HEIC saved valid decodable JPEG XL outputs.
        let savedShotEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "IMG_9001.PNG" },
            "Missing converted lossless screenshot PNG (IMG_9001.PNG)"
        )
        let shotHeader = try await engine.inspect(savedShotEntry.data)
        XCTAssertEqual(shotHeader.width, 80)
        XCTAssertEqual(shotHeader.height, 60)

        let savedHEICEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "IMG_9002.HEIC" },
            "Missing converted camera HEIC (IMG_9002.HEIC)"
        )
        let heicHeader = try await engine.inspect(savedHEICEntry.data)
        XCTAssertEqual(heicHeader.width, 96)
        XCTAssertEqual(heicHeader.height, 72)

        // Verify animated GIF kept all moving frames in JPEG XL.
        let savedGIFEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "Reaction.gif" },
            "Missing converted animated GIF (Reaction.gif)"
        )
        let gifHeader = try await engine.inspect(savedGIFEntry.data)
        XCTAssertTrue(gifHeader.isAnimated, "Animated GIF must never lose its moving frames")
        let decodedAnim = try await engine.decodeAnimation(savedGIFEntry.data)
        XCTAssertEqual(decodedAnim.frames.count, 3)
    }

    // MARK: - 5. Verify-Before-Delete Rule

    @MainActor
    func testVerifyBeforeDeleteRejectsMissedTargetCorruptReadBackEditedCustodyAndMissingReplacement() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-verify"))
        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-verify"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-verify.json")),
            requireNativeImageIODecode: false
        )

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)

        // Case A: Lossy target floor missed (`meetsTarget == false`) -> never saved or queued for deletion.
        await engine.setBehavior(meetsTarget: false, verifyResult: true)
        backend.seedPhoto(id: "missed-target", data: sample, filename: "Missed.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["missed-target"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)

        // Case B: Engine post-save verification fails -> original never enters pendingDeletions.
        await engine.setBehavior(meetsTarget: true, verifyResult: false)
        backend.seedPhoto(id: "verify-failed", data: sample, filename: "BadVerify.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["verify-failed"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)

        // Case C: Stored PhotoKit read-back bytes corrupted -> original never enters pendingDeletions.
        await engine.setBehavior(meetsTarget: true, verifyResult: true)
        backend.withLock {
            backend.corruptedReadBackByAssetID["saved-jxl-2"] = Data([0x00, 0x01, 0x02])
        }
        backend.seedPhoto(id: "corrupt-readback", data: sample, filename: "Tampered.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["corrupt-readback"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)

        // Case D: Edited multi-resource asset (`hasAdjustments == true`) converts & saves, but original is kept out of deletion list.
        backend.seedPhoto(
            id: "edited-asset",
            data: sample,
            filename: "Edited.jpg",
            uti: UTType.jpeg.identifier,
            resources: [.photo, .fullSizePhoto, .adjustmentData],
            hasAdjustments: true
        )
        backend.enqueueChange(inserted: ["edited-asset"])
        await converter.runBackgroundPass()
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)

        // Case E: Verified untouched original staged, then replacement `.jxl` removed before app open -> pruned, never deleted.
        backend.seedPhoto(id: "verified-then-orphaned", data: sample, filename: "Clean.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["verified-then-orphaned"])
        await converter.runBackgroundPass()
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["verified-then-orphaned"])

        backend.withLock {
            backend.savedAssets.removeAll()
        }
        await converter.onAppDidBecomeActive()
        XCTAssertTrue(backend.deleteCalls.isEmpty, "Original must never be deleted if its replacement JXL was removed")
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
    }

    // MARK: - 6. Pending-Deletion Persistence, Immediate Offer on Open, Decline Suppression & New-Original Re-Offer

    @MainActor
    func testPendingDeletionPersistsOffersImmediatelyOnOpenHonorsDeclineAndAsksAgainOnlyWhenNewOriginalsArrive() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let autoDir = tempDir.appendingPathComponent("auto-persist", isDirectory: true)
        let regURL = tempDir.appendingPathComponent("reg-persist.json")
        let queueDir = tempDir.appendingPathComponent("q-persist", isDirectory: true)

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = false
        prefs.save(to: defaults)

        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)

        // Session 1 (background while charging): converts 2 pictures while deletion switch is OFF.
        do {
            let queue1 = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
            let converter1 = JXLAutoPhotoConverter(
                queue: queue1,
                engine: engine,
                photoBackend: backend,
                userDefaults: defaults,
                storageDirectory: autoDir,
                appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: regURL),
                requireNativeImageIODecode: false
            )
            await converter1.handleConvertNewPicturesChanged(isEnabled: true)
            backend.seedPhoto(id: "orig-1", data: sample, filename: "One.jpg", uti: UTType.jpeg.identifier)
            backend.seedPhoto(id: "orig-2", data: sample, filename: "Two.jpg", uti: UTType.jpeg.identifier)
            backend.enqueueChange(inserted: ["orig-1", "orig-2"])
            await converter1.runBackgroundPass()
            XCTAssertEqual(converter1.pendingDeletionIdentifiers, ["orig-1", "orig-2"])
            XCTAssertEqual(backend.deleteCalls.count, 0)
        }

        // Session 2 (app opens with deletion switch still OFF): no deletion call.
        do {
            let queue2 = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
            let converter2 = JXLAutoPhotoConverter(
                queue: queue2,
                engine: engine,
                photoBackend: backend,
                userDefaults: defaults,
                storageDirectory: autoDir,
                appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: regURL),
                requireNativeImageIODecode: false
            )
            XCTAssertEqual(converter2.pendingDeletionIdentifiers, ["orig-1", "orig-2"])
            await converter2.onAppDidBecomeActive()
            XCTAssertEqual(backend.deleteCalls.count, 0)
        }

        // Session 3 (app opens with deletion switch ON; person declines iOS popup).
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        backend.withLock {
            backend.deleteError = JXLError(code: "JXL_USER_DECLINED", message: "User declined deletion.")
        }
        do {
            let queue3 = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
            let converter3 = JXLAutoPhotoConverter(
                queue: queue3,
                engine: engine,
                photoBackend: backend,
                userDefaults: defaults,
                storageDirectory: autoDir,
                appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: regURL),
                requireNativeImageIODecode: false
            )
            await converter3.onAppDidBecomeActive()
            XCTAssertEqual(backend.deleteCalls, [["orig-1", "orig-2"]])
            XCTAssertTrue(converter3.lastDeleteDeclined)
            XCTAssertEqual(converter3.pendingDeletionIdentifiers, ["orig-1", "orig-2"])
        }

        // Session 4 (app reopens with NO new originals, even if user manually deleted orig-1 in Photos): must NOT prompt!
        backend.withLock {
            backend.assets["orig-1"]?.exists = false
        }
        backend.enqueueChange(inserted: [], deleted: ["orig-1"])
        do {
            let queue4 = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
            let converter4 = JXLAutoPhotoConverter(
                queue: queue4,
                engine: engine,
                photoBackend: backend,
                userDefaults: defaults,
                storageDirectory: autoDir,
                appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: regURL),
                requireNativeImageIODecode: false
            )
            await converter4.onAppDidBecomeActive()
            XCTAssertEqual(backend.deleteCalls.count, 1, "Must not ask again when no new verified originals arrived")
            XCTAssertEqual(converter4.pendingDeletionIdentifiers, ["orig-2"])
        }

        // Session 5 (new picture `orig-3` arrives and verifies; person accepts iOS popup -> deletes `orig-2` and `orig-3`).
        backend.withLock {
            backend.deleteError = nil
        }
        backend.seedPhoto(id: "orig-3", data: sample, filename: "Three.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["orig-3"])
        do {
            let queue5 = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
            let converter5 = JXLAutoPhotoConverter(
                queue: queue5,
                engine: engine,
                photoBackend: backend,
                userDefaults: defaults,
                storageDirectory: autoDir,
                appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: regURL),
                requireNativeImageIODecode: false
            )
            await converter5.onAppDidBecomeActive()
            XCTAssertEqual(backend.deleteCalls.count, 2)
            XCTAssertEqual(backend.deleteCalls.last, ["orig-2", "orig-3"])
            XCTAssertTrue(converter5.pendingDeletionIdentifiers.isEmpty)
            XCTAssertFalse(converter5.lastDeleteDeclined)
            let orig2StillThere = await backend.assetExists(localIdentifier: "orig-2")
            let orig3StillThere = await backend.assetExists(localIdentifier: "orig-3")
            XCTAssertFalse(orig2StillThere)
            XCTAssertFalse(orig3StillThere)
        }
    }

    // MARK: - Synthetic Fixture Builders

    private static func makeCGImage(width: Int, height: Int, accentOffset: CGFloat = 0) throws -> CGImage {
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
            throw JXLError(code: "JXL_TEST", message: "Could not allocate test CGContext.")
        }
        ctx.setFillColor(red: 0.18, green: 0.44, blue: 0.78, alpha: 1.0)
        ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        ctx.setFillColor(red: 0.94, green: 0.68, blue: 0.22, alpha: 1.0)
        ctx.fillEllipse(
            in: CGRect(
                x: CGFloat(width) * 0.22 + accentOffset,
                y: CGFloat(height) * 0.2,
                width: CGFloat(width) * 0.45,
                height: CGFloat(height) * 0.45
            )
        )
        guard let img = ctx.makeImage() else {
            throw JXLError(code: "JXL_TEST", message: "Could not render test CGImage.")
        }
        return img
    }

    private static func makeSavedWebJPEG(width: Int, height: Int) throws -> Data {
        let cg = try makeCGImage(width: width, height: height)
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create JPEG destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.88,
        ]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_TEST", message: "Could not finalize saved JPEG.")
        }
        return data as Data
    }

    private static func makeCameraJPEG(width: Int, height: Int) throws -> Data {
        let cg = try makeCGImage(width: width, height: height)
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create camera JPEG destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.9,
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone 16 Pro",
            ],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifExposureTime: 0.008,
                kCGImagePropertyExifFNumber: 1.78,
                kCGImagePropertyExifFocalLength: 6.86,
                kCGImagePropertyExifLensModel: "iPhone 16 Pro back main camera 6.86mm f/1.78",
            ],
        ]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_TEST", message: "Could not finalize camera JPEG.")
        }
        return data as Data
    }

    private static func makeCameraHEIC(width: Int, height: Int) throws -> Data {
        let cg = try makeCGImage(width: width, height: height)
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.heic.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create HEIC destination.")
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.88,
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone 16",
            ],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifExposureTime: 0.01,
                kCGImagePropertyExifFNumber: 1.6,
                kCGImagePropertyExifFocalLength: 5.96,
            ],
        ]
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_TEST", message: "Could not finalize camera HEIC.")
        }
        return data as Data
    }

    private static func makePNG(width: Int, height: Int, userComment: String?) throws -> Data {
        let cg = try makeCGImage(width: width, height: height)
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.png.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create PNG destination.")
        }
        var props: [CFString: Any] = [:]
        if let userComment {
            props[kCGImagePropertyExifDictionary] = [
                kCGImagePropertyExifUserComment: userComment,
            ]
        }
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_TEST", message: "Could not finalize PNG.")
        }
        return data as Data
    }

    private static func makeAnimatedGIF(width: Int, height: Int) throws -> Data {
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, UTType.gif.identifier as CFString, 3, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create GIF destination.")
        }
        let fileProps: [CFString: Any] = [
            kCGImagePropertyGIFDictionary: [
                kCGImagePropertyGIFLoopCount: 0,
            ],
        ]
        CGImageDestinationSetProperties(dest, fileProps as CFDictionary)
        let frameProps: [CFString: Any] = [
            kCGImagePropertyGIFDictionary: [
                kCGImagePropertyGIFDelayTime: 0.12,
                kCGImagePropertyGIFUnclampedDelayTime: 0.12,
            ],
        ]
        for idx in 0..<3 {
            let frame = try makeCGImage(width: width, height: height, accentOffset: CGFloat(idx * 6))
            CGImageDestinationAddImage(dest, frame, frameProps as CFDictionary)
        }
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_TEST", message: "Could not finalize animated GIF.")
        }
        return data as Data
    }
}
