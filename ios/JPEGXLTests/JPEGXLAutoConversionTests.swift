// SPDX-License-Identifier: MIT
import Compression
import CoreGraphics
import CoreImage
import CoreLocation
import CoreVideo
import Foundation
import ImageIO
import Photos
import SwiftUI
import Synchronization
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private final class MockAutoPhotoLibraryBackend: JXLAutoPhotoLibraryBackend, Sendable {
    struct SeededAsset: Sendable {
        var inspected: JXLAutoInspectedAsset?
        var exists: Bool
        var currentCustody: JXLArchiveAssetCustody?
        var rawBytes: Data?
    }

    struct State: Sendable {
        var authStatus: PHAuthorizationStatus = .authorized
        var requestedAuthCount = 0
        var tokenCounter = 1
        var currentToken: Data = Data("token-1".utf8)
        var pendingChanges: [JXLAutoPersistentChangeBatch] = []
        var throwExpiredOnNextFetch = false
        var inspectErrors: [String: JXLError] = [:]
        var whileInspecting: (@Sendable (String) async -> Void)?
        var whileChecking: (@Sendable (String) -> Void)?
        var assets: [String: SeededAsset] = [:]
        var savedAssets: [String: (data: Data, filename: String, metadata: JXLAssetMetadata, removeLocation: Bool)] = [:]
        var corruptedReadBackByAssetID: [String: Data] = [:]
        var shownInPhotos: [String: Data] = [:]
        var movies: [String: Data] = [:]
        var refusesLivePhotos = false
        var losesMovies = false
        var deleteError: (any Error)?
        var carryError: (any Error)?
        var laterChanges: [String: JXLAssetMetadata] = [:]
        var deleteCalls: [[String]] = []
        var nextSavedIndex = 1
    }

    private let state = Mutex(State())

    var savedAssets: [String: (data: Data, filename: String, metadata: JXLAssetMetadata, removeLocation: Bool)] {
        state.withLock { $0.savedAssets }
    }

    var deleteCalls: [[String]] {
        state.withLock { $0.deleteCalls }
    }

    func withLock<T: Sendable>(_ body: (inout State) throws -> T) rethrows -> T {
        try state.withLock { try body(&$0) }
    }

    func seedPhoto(
        id: String,
        data content: Data,
        filename: String,
        uti: String,
        mediaSubtypes: PHAssetMediaSubtype = [],
        creationDate: Date? = Date(timeIntervalSince1970: 1_733_400_000),
        location: CLLocation? = nil,
        isFavorite: Bool = false,
        albums: [String] = [],
        resources: [JXLArchiveResourceKind] = [.photo],
        isLivePhoto: Bool = false,
        hasAdjustments: Bool = false,
        isPadded: Bool = true
    ) {
        let isPicture = isPadded && [UTType.jpeg, .png, .heic].contains { $0.identifier == uti }
        let data = isPicture ? content + Data(count: 32_768) : content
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
            mediaSubtypes: mediaSubtypes,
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
        withLock { s in
            s.assets[id] = SeededAsset(
                inspected: .loaded(picked: picked, custody: custody, mediaSubtypesRaw: mediaSubtypes.rawValue),
                exists: true,
                currentCustody: custody,
                rawBytes: data
            )
        }
    }

    func seedUnreadable(id: String, hasCameraSubtypeOnly: Bool = false) {
        withLock { s in
            s.assets[id] = SeededAsset(
                inspected: .unreadable(hasCameraSubtypeOnly: hasCameraSubtypeOnly),
                exists: true,
                currentCustody: nil,
                rawBytes: nil
            )
        }
    }

    func enqueueChange(inserted: [String], deleted: Set<String> = []) {
        withLock { s in
            s.tokenCounter += 1
            let nextToken = Data("token-\(s.tokenCounter)".utf8)
            s.currentToken = nextToken
            s.pendingChanges.append(
                JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: inserted,
                    deletedAssetIdentifiers: deleted,
                    newTokenData: nextToken
                )
            )
        }
    }

    func authorizationStatus() -> PHAuthorizationStatus {
        withLock { $0.authStatus }
    }

    func requestReadWriteAuthorization() async -> PHAuthorizationStatus {
        withLock { s in
            s.requestedAuthCount += 1
            if s.authStatus == .notDetermined {
                s.authStatus = .authorized
            }
            return s.authStatus
        }
    }

    func currentChangeTokenData() -> Data? {
        withLock { $0.currentToken }
    }

    func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch {
        try withLock { s in
            if s.throwExpiredOnNextFetch {
                s.throwExpiredOnNextFetch = false
                s.tokenCounter += 1
                let fresh = Data("token-fresh-\(s.tokenCounter)".utf8)
                s.currentToken = fresh
                throw JXLAutoChangeTokenError.expired(freshTokenData: fresh)
            }
            guard !s.pendingChanges.isEmpty else {
                return JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: [],
                    deletedAssetIdentifiers: [],
                    newTokenData: s.currentToken
                )
            }
            var inserted: [String] = []
            var seen = Set<String>()
            var deleted = Set<String>()
            var latest = tokenData
            for batch in s.pendingChanges {
                latest = batch.newTokenData
                for id in batch.insertedAssetIdentifiers where !seen.contains(id) {
                    seen.insert(id)
                    inserted.append(id)
                }
                deleted.formUnion(batch.deletedAssetIdentifiers)
            }
            s.pendingChanges.removeAll()
            return JXLAutoPersistentChangeBatch(
                insertedAssetIdentifiers: inserted,
                deletedAssetIdentifiers: deleted,
                newTokenData: latest
            )
        }
    }

    func inspectInsertedAsset(localIdentifier: String, into stagingDirectory: URL) async throws -> JXLAutoInspectedAsset? {
        if let error = withLock({ $0.inspectErrors[localIdentifier] }) { throw error }
        await withLock({ $0.whileInspecting })?(localIdentifier)
        let entry = withLock { $0.assets[localIdentifier] }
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
        withLock { s in
            if let orig = s.assets[localIdentifier] {
                return orig.exists
            }
            return s.savedAssets[localIdentifier] != nil
        }
    }

    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        withLock({ $0.whileChecking })?(localIdentifier)
        return try withLock { s in
            guard let orig = s.assets[localIdentifier], orig.exists, let custody = orig.currentCustody else {
                throw JXLError(code: "JXL_INPUT", message: "Missing custody for \(localIdentifier)")
            }
            return custody
        }
    }

    func saveNewJPEGXLAsset(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata,
        removeLocation: Bool,
        movie: URL?
    ) async throws -> String {
        let jxlData = try Data(contentsOf: fileURL)
        let movieData = try movie.map { try Data(contentsOf: $0) }
        if movieData != nil, withLock({ $0.refusesLivePhotos }) { throw JXLError(code: "JXL_IO", message: "Photos refused the Live Photo.") }
        return withLock { s in
            let newID = "saved-jxl-\(s.nextSavedIndex)"
            s.nextSavedIndex += 1
            s.movies[newID] = s.losesMovies ? nil : movieData
            s.savedAssets[newID] = (jxlData, preferredFilename, metadata, removeLocation)
            s.tokenCounter += 1
            let nextToken = Data("token-\(s.tokenCounter)".utf8)
            s.currentToken = nextToken
            s.pendingChanges.append(
                JXLAutoPersistentChangeBatch(
                    insertedAssetIdentifiers: [newID],
                    deletedAssetIdentifiers: [],
                    newTokenData: nextToken
                )
            )
            return newID
        }
    }

    func movie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)? {
        guard let data = withLock({ $0.movies[localIdentifier] }) else { return nil }
        let file = directory.appendingPathComponent("\(UUID().uuidString).mov")
        try data.write(to: file)
        return (file, JXLDigest.sha256Hex(data))
    }

    func ownPicture(localIdentifier: String) async -> UIImage? {
        withLock { $0.shownInPhotos[localIdentifier] ?? $0.assets[localIdentifier]?.rawBytes }.flatMap { JXLSecondLook.smallPicture(of: $0) }
    }

    func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        try withLock { s in
            if let corrupted = s.corruptedReadBackByAssetID[localIdentifier] {
                return corrupted
            }
            guard let saved = s.savedAssets[localIdentifier] else {
                throw JXLError(code: "JXL_IO", message: "Missing saved asset \(localIdentifier)")
            }
            return saved.data
        }
    }

    func carryLibraryChanges(_ pairs: [(original: String, replacement: String)], withPlace: Bool) async throws {
        try withLock { s in
            if let carryError = s.carryError { throw carryError }
            for pair in pairs {
                guard let changed = s.laterChanges[pair.original], let saved = s.savedAssets[pair.replacement] else { continue }
                s.savedAssets[pair.replacement] = (saved.data, saved.filename, changed, saved.removeLocation)
            }
        }
    }

    func deleteOriginalAssets(_ pairs: [(original: String, replacement: String, changed: Date?)]) async throws {
        try withLock { s in
            let localIdentifiers = pairs.filter { pair in
                s.assets[pair.original]?.currentCustody?.modificationDate == pair.changed && s.savedAssets[pair.replacement] != nil
            }.map { $0.original }
            s.deleteCalls.append(localIdentifiers)
            if let deleteError = s.deleteError {
                throw deleteError
            }
            for id in localIdentifiers {
                s.assets[id]?.exists = false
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
    var verifyResultOverride: JXLConvertedPicture = .asAsked
    var throwOnVerify = false
    var engineEndsDuringChecks = 0
    private(set) var checks = 0
    private(set) var recordedFileOptions: [String: JXLEncodeOptions] = [:]
    private var jpegFailures: [JXLError] = []
    private var forgottenTags: Set<String> = []
    private var forgottenPlaces: Set<String> = []
    private var extraBytes = 0

    func setExtraBytes(_ count: Int) { extraBytes = count }

    func forget(tagsOf tags: Set<String> = [], placeOf places: Set<String> = []) {
        forgottenTags = tags
        forgottenPlaces = places
    }

    private func jxl(from url: URL, options: JXLEncodeOptions) -> Data {
        func forgotten(_ names: Set<String>) -> Bool { names.contains { url.lastPathComponent.hasSuffix($0) } }
        let noPlace = options.removeLocation || forgotten(forgottenPlaces)
        var file = Data(JXLSignature.containerMagic)
        func append(_ type: String, _ payload: Data) {
            withUnsafeBytes(of: UInt32(payload.count + 8).bigEndian) { file.append(contentsOf: $0) }
            file.append(Data(type.utf8) + payload)
        }
        guard !forgotten(forgottenTags), let source = CGImageSourceCreateWithURL(url as CFURL, nil),
              let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any] else {
            append("jxlc", cannedJXL)
            return file
        }
        if let exif = JXLImageAdmission.buildNormalizedExifTIFF(from: properties, removeLocation: noPlace).exif {
            append("Exif", Data(count: 4) + exif)
        }
        if let xmp = JXLImageAdmission.extractNormalizedXMP(from: source) {
            append("xml ", Data(xmp.utf8))
        }
        if extraBytes > 0 { append("free", Data(count: extraBytes)) }
        append("jxlc", cannedJXL)
        return file
    }

    func failJPEG(with errors: [JXLError]) {
        jpegFailures = errors
    }

    private func failJPEGIfAsked() throws {
        if !jpegFailures.isEmpty { throw jpegFailures.removeFirst() }
    }

    func endDuringChecks(_ count: Int) {
        engineEndsDuringChecks = count
        checks = 0
    }

    func setBehavior(meetsTarget: Bool = true, verifyResult: JXLConvertedPicture = .asAsked, throwOnVerify: Bool = false) {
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
        let bytes = isCarry ? cannedJXL : jxl(from: url, options: options)
        return JXLEncodeOutput(
            bytes: bytes,
            width: 64,
            height: 48,
            kept: kept,
            meetsTarget: meetsTargetOverride,
            sha256: JXLDigest.sha256Hex(bytes),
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
        try failJPEGIfAsked()
        return JXLEncodeOutput(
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
        try failJPEGIfAsked()
        return Data([0xFF, 0xD8, 0xFF, 0xD9])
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
            hasJPEGReconstruction: !jxlData.starts(with: JXLSignature.containerMagic),
            hasExif: jxlData.range(of: Data("Exif".utf8)) != nil,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        if throwOnVerify {
            throw JXLError(code: "JXL_VERIFICATION", message: "Simulated archive verification failure.")
        }
        return verifyResultOverride != .different && encodedJXL.suffix(cannedJXL.count) == cannedJXL
    }

    func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind?,
        achievedQuality: Double?,
        measured: String?
    ) async throws -> JXLConvertedPicture {
        checks += 1
        if checks <= engineEndsDuringChecks {
            throw JXLError(code: "JXL_BRIDGE", message: "The encoder worker restarted. Try again.")
        }
        if throwOnVerify {
            throw JXLError(code: "JXL_TARGET", message: "Simulated verification target failure.")
        }
        return encodedBytes.suffix(cannedJXL.count) == cannedJXL ? verifyResultOverride : .different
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


    @MainActor
    func testThreeSwitchesDefaultOffNestingAndPersistenceAcrossLaunches() {
        let freshPrefs = JXLConverterPreferences.load(from: defaults)
        XCTAssertFalse(freshPrefs.convertNewPictures)
        XCTAssertFalse(freshPrefs.includeCameraPhotos)
        XCTAssertFalse(freshPrefs.deleteVerifiedOriginals)
        XCTAssertFalse(freshPrefs.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(freshPrefs.convertsCameraPhotos)

        let queue = JXLConversionQueue(storageDirectory: tempDir.appendingPathComponent("q-switches"))
        let vm = JXLConvertViewModel(queue: queue, userDefaults: defaults, autoConverter: nil)

        XCTAssertFalse(vm.convertNewPictures)
        XCTAssertFalse(vm.includeCameraPhotos)
        XCTAssertFalse(vm.deleteVerifiedOriginals)
        XCTAssertNil(vm.advancedSummary)

        vm.setConvertNewPictures(true)
        XCTAssertTrue(vm.convertNewPictures)
        XCTAssertFalse(vm.includeCameraPhotos)
        XCTAssertTrue(vm.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(vm.convertsCameraPhotos)
        XCTAssertEqual(vm.advancedSummary, "Auto")

        vm.setIncludeCameraPhotos(true)
        XCTAssertTrue(vm.includeCameraPhotos)
        XCTAssertTrue(vm.convertsCameraPhotos)

        vm.setConvertNewPictures(false)
        XCTAssertFalse(vm.convertNewPictures)
        XCTAssertFalse(vm.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(vm.convertsCameraPhotos)
        XCTAssertTrue(vm.includeCameraPhotos)

        vm.setConvertNewPictures(true)
        XCTAssertTrue(vm.convertNewPictures)
        XCTAssertTrue(vm.includeCameraPhotos)
        XCTAssertTrue(vm.convertsCameraPhotos)

        vm.setDeleteVerifiedOriginals(true)
        XCTAssertTrue(vm.deleteVerifiedOriginals)

        let relaunched = JXLConvertViewModel(queue: queue, userDefaults: defaults, autoConverter: nil)
        XCTAssertTrue(relaunched.convertNewPictures)
        XCTAssertTrue(relaunched.includeCameraPhotos)
        XCTAssertTrue(relaunched.deleteVerifiedOriginals)

        relaunched.resetToDefaults()
        XCTAssertFalse(relaunched.convertNewPictures)
        XCTAssertFalse(relaunched.includeCameraPhotos)
        XCTAssertFalse(relaunched.deleteVerifiedOriginals)
    }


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

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.save(to: defaults)
        backend.withLock { $0.pendingChanges.removeAll() }
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 0, "Pre-existing photos before enable must never be touched")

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

        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertEqual(converter.summary.totalSkippedCount, 0)

        backend.withLock { $0.throwExpiredOnNextFetch = true }
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 1)
    }

    @MainActor
    private func makeConverter(_ name: String, engine: FastAutoMockEngine, backend: MockAutoPhotoLibraryBackend) async -> JXLAutoPhotoConverter {
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.save(to: defaults)
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-\(name)")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-\(name)", isDirectory: true),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("registry-\(name).json")),
            requireNativeImageIODecode: false
        )
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        return converter
    }

    @MainActor
    func testPictureStillInICloudIsConvertedOnALaterOpenEvenAfterRelaunch() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        let converter = await makeConverter("cloud", engine: engine, backend: backend)
        for id in ["in-cloud", "local"] {
            backend.seedPhoto(id: id, data: sample, filename: "\(id).jpg", uti: UTType.jpeg.identifier)
        }
        backend.withLock { $0.inspectErrors["in-cloud"] = JXLError(.icloud, message: "offline") }
        backend.enqueueChange(inserted: ["in-cloud", "local"])
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertEqual(converter.summary.skippedUnreadableCount, 0, "A picture that is only offline is not unreadable")

        backend.withLock { $0.inspectErrors = [:] }
        let relaunched = await makeConverter("cloud", engine: engine, backend: backend)
        await relaunched.onAppDidBecomeActive()
        XCTAssertEqual(relaunched.summary.convertedCount, 2)
        XCTAssertEqual(Set(backend.savedAssets.values.map(\.filename)), ["in-cloud.jpg", "local.jpg"])
    }

    @MainActor
    func testNewPicturesKeepTheirFullSizeAndQuality() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = await makeConverter("full", engine: engine, backend: backend)
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.includeCameraPhotos = true
        prefs.deleteVerifiedOriginals = true
        prefs.longerSide = .px640
        prefs.sizeLimitEnabled = true
        prefs.save(to: defaults)
        XCTAssertNotNil(prefs.makeEncodeOptions().maxBytes)
        let heic = try Self.makeCameraHEIC(width: 96, height: 64)
        for id in ["left alone", "limited by hand"] { backend.seedPhoto(id: id, data: heic, filename: "\(id).HEIC", uti: UTType.heic.identifier) }
        backend.enqueueChange(inserted: ["left alone", "limited by hand"])
        let enqueued = await converter.enqueueNewPicturesIfEnabled(autoStart: false)
        XCTAssertEqual(enqueued, 2)
        for item in converter.queue.items {
            XCTAssertNil(item.options.longerSide)
            XCTAssertNil(item.options.maxBytes)
            XCTAssertEqual(item.options.fidelity, prefs.makeEncodeOptions().fidelity)
        }

        let limited = try XCTUnwrap(converter.queue.items.first { $0.sourceAssetLocalIdentifier == "limited by hand" })
        XCTAssertEqual(converter.queue.reconvert(ids: [limited.id], options: prefs.makeEncodeOptions()), 1)
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 2)
        XCTAssertEqual(backend.deleteCalls, [["left alone"]])
    }

    @MainActor
    func testASwitchTurnedOffStopsThePictureOnItsWayOutOfPhotos() async throws {
        let backend = MockAutoPhotoLibraryBackend()
        let converter = await makeConverter("off", engine: FastAutoMockEngine(), backend: backend)
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        for id in ["first", "second", "third"] { backend.seedPhoto(id: id, data: sample, filename: "\(id).jpg", uti: UTType.jpeg.identifier) }
        let suite = try XCTUnwrap(suiteName)
        backend.withLock {
            $0.whileInspecting = { id in
                guard id == "second", let defaults = UserDefaults(suiteName: suite) else { return }
                var prefs = JXLConverterPreferences.load(from: defaults)
                prefs.convertNewPictures = false
                prefs.save(to: defaults)
                await converter.handleConvertNewPicturesChanged(isEnabled: false)
            }
        }
        backend.enqueueChange(inserted: ["first", "second", "third"])
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.queue.items.map(\.filename), ["first.jpg"])
        XCTAssertEqual(backend.savedAssets.values.map(\.filename), ["first.jpg"])
    }

    @MainActor
    func testAnOriginalIsOfferedOnlyWhenNothingButARemovedPlaceIsMissing() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = await makeConverter("whole", engine: engine, backend: backend)
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.includeCameraPhotos = true
        prefs.deleteVerifiedOriginals = true
        prefs.removeLocation = true
        prefs.save(to: defaults)

        let depth = try Self.makeCameraHEIC(width: 96, height: 64, depth: true, location: true)
        let probe = tempDir.appendingPathComponent("depth.heic")
        try depth.write(to: probe)
        XCTAssertTrue(JXLImageAdmission.holdsMoreThanItsPixels(at: probe))

        await engine.forget(tagsOf: ["LOST.HEIC"], placeOf: ["PLACELOST.HEIC"])
        func seed(_ id: String, _ data: Data, _ name: String) {
            backend.seedPhoto(id: id, data: data, filename: name, uti: UTType.heic.identifier)
        }
        seed("placed", try Self.makeCameraHEIC(width: 96, height: 64, location: true), "IMG_1.HEIC")
        seed("placed-captioned", try Self.makeCameraHEIC(width: 96, height: 64, location: true, caption: "At the lake"), "IMG_2.HEIC")
        seed("placed-caption-lost", try Self.makeCameraHEIC(width: 96, height: 64, location: true, caption: "At the lake"), "LOST.HEIC")
        seed("placed-depth", depth, "IMG_3.HEIC")
        backend.enqueueChange(inserted: ["placed", "placed-captioned", "placed-caption-lost", "placed-depth"])
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 4)
        XCTAssertEqual(backend.deleteCalls, [["placed", "placed-captioned"]])

        prefs.removeLocation = false
        prefs.save(to: defaults)
        seed("place-kept", try Self.makeCameraHEIC(width: 96, height: 64, location: true), "IMG_4.HEIC")
        seed("place-lost", try Self.makeCameraHEIC(width: 96, height: 64, location: true), "PLACELOST.HEIC")
        backend.enqueueChange(inserted: ["place-kept", "place-lost"])
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 6)
        XCTAssertEqual(backend.deleteCalls, [["placed", "placed-captioned"], ["place-kept"]])
        XCTAssertEqual(converter.summary.briefLine(deletesOriginals: true), "3 originals kept.")
        XCTAssertNil(converter.summary.briefLine(deletesOriginals: false))
    }

    private static func packed(_ file: Data, cut: Int = 0) throws -> Data {
        var out = Data()
        var rest = file[...]
        while rest.count >= 8 {
            let size = rest.prefix(4).reduce(0) { ($0 << 8) | Int($1) }
            let type = Data(rest.dropFirst(4).prefix(4))
            let whole = size == 0 ? rest.count : size
            if ["Exif", "xml "].contains(String(decoding: type, as: UTF8.self)) {
                var brotli = Data()
                let filter = try OutputFilter(.compress, using: .brotli) { if let part = $0 { brotli += part } }
                try filter.write(Data(rest.prefix(whole).dropFirst(8)))
                try filter.finalize()
                let body = Data("brob".utf8) + type + brotli.dropLast(cut)
                withUnsafeBytes(of: UInt32(body.count + 4).bigEndian) { out += Data($0) }
                out += body
            } else {
                out += rest.prefix(whole)
            }
            rest = rest.dropFirst(whole)
        }
        return out
    }

    func testTheEngineCarriesEveryTagOfACameraPhoto() async throws {
        let url = tempDir.appendingPathComponent("tags.heic")
        try Self.makeCameraHEIC(width: 96, height: 64, location: true, caption: "At the lake").write(to: url)
        var options = JXLEncodeOptions(fidelity: .lossy(quality: 90), jpegMode: .reencodePixels)
        let whole = try await JXLEngine.shared.encodeFile(at: url, options: options).bytes
        XCTAssertTrue(JXLCarriedMetadata.isWhole(of: url, in: whole, exceptPlace: false))
        XCTAssertTrue(JXLCarriedMetadata.isWhole(of: url, in: try Self.packed(whole), exceptPlace: false))
        XCTAssertFalse(JXLCarriedMetadata.isWhole(of: url, in: try Self.packed(whole, cut: 8), exceptPlace: false))
        options.removeLocation = true
        let placeless = try await JXLEngine.shared.encodeFile(at: url, options: options).bytes
        XCTAssertTrue(JXLCarriedMetadata.isWhole(of: url, in: placeless, exceptPlace: true))
        XCTAssertFalse(JXLCarriedMetadata.isWhole(of: url, in: placeless, exceptPlace: false))
        options.preserveMetadata = false
        let bare = try await JXLEngine.shared.encodeFile(at: url, options: options).bytes
        XCTAssertFalse(JXLCarriedMetadata.isWhole(of: url, in: bare, exceptPlace: true))
    }

    func testRemoveLocationLeavesNoPlaceOfACameraPhoto() async throws {
        let url = tempDir.appendingPathComponent("placed.heic")
        try Self.makeCameraHEIC(width: 96, height: 64, location: true, caption: "At the lake", city: "Zzcity").write(to: url)
        XCTAssertNotNil(try Data(contentsOf: url).range(of: Data("Zzcity".utf8)))
        for fidelity in [JXLFidelity.lossy(quality: 90), .exact] {
            var options = JXLEncodeOptions(fidelity: fidelity, jpegMode: .reencodePixels)
            let whole = try await JXLEngine.shared.encodeFile(at: url, options: options).bytes
            XCTAssertNotNil(whole.range(of: Data("Zzcity".utf8)))
            options.removeLocation = true
            let made = try await JXLEngine.shared.encodeFile(at: url, options: options)
            let lost = try XCTUnwrap(JXLCarriedMetadata.missing(of: url, in: made.bytes, exceptPlace: false))
            for tag in ["GPSLatitude", "GPSLongitude", "City"] {
                XCTAssertTrue(lost.contains { $0.hasSuffix(":" + tag) }, "\(tag) is still there, gone are \(lost)")
            }
            XCTAssertNil(made.bytes.range(of: Data("Zzcity".utf8)))
            XCTAssertNotNil(made.bytes.range(of: Data("At the lake".utf8)))
            XCTAssertTrue(made.locationRemoved)
        }
    }

    @MainActor
    func testAnOriginalWhoseHDRDidNotComeAcrossIsNeverOfferedForDeletion() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = await makeConverter("hdr", engine: engine, backend: backend)
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.includeCameraPhotos = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)

        let plain = try Self.makeCameraHEIC(width: 96, height: 64)
        let hdr = try Self.makeCameraHEIC(width: 96, height: 64, gainMap: true)
        let probe = tempDir.appendingPathComponent("probe.heic")
        try hdr.write(to: probe)
        XCTAssertTrue(JXLImageAdmission.holdsMoreThanItsPixels(at: probe))
        try plain.write(to: probe)
        XCTAssertFalse(JXLImageAdmission.holdsMoreThanItsPixels(at: probe))

        backend.seedPhoto(id: "plain", data: plain, filename: "IMG_1.HEIC", uti: UTType.heic.identifier)
        backend.seedPhoto(id: "hdr", data: hdr, filename: "IMG_2.HEIC", uti: UTType.heic.identifier)
        for (id, name, isHDR) in [("plain-jpeg", "IMG_3.JPG", false), ("hdr-jpeg", "IMG_4.JPG", true)] {
            let jpeg = try Self.makeCameraHEIC(width: 96, height: 64, gainMap: isHDR, as: .jpeg)
            try jpeg.write(to: probe)
            XCTAssertEqual(JXLImageAdmission.holdsMoreThanItsPixels(at: probe), isHDR, id)
            backend.seedPhoto(id: id, data: jpeg, filename: name, uti: UTType.jpeg.identifier)
        }
        backend.enqueueChange(inserted: ["plain", "hdr", "plain-jpeg", "hdr-jpeg"])
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 4)
        XCTAssertEqual(backend.deleteCalls, [["plain", "plain-jpeg"]])
        for id in ["hdr", "hdr-jpeg"] {
            let stays = await backend.assetExists(localIdentifier: id)
            XCTAssertTrue(stays, id)
        }
    }

    func testTheLibraryLineSaysHowManyOriginalsWereKept() throws {
        var summary = JXLAutoConversionSummary(convertedCount: 4, skippedLivePhotoCount: 2, keptOriginalCount: 1)
        XCTAssertEqual(summary.briefLine(deletesOriginals: true), "Left as is: 2 Live Photos. 1 original kept.")
        XCTAssertEqual(summary.briefLine(deletesOriginals: false), "Left as is: 2 Live Photos.")
        summary.keptChangedCount = 2
        XCTAssertEqual(summary.briefLine(deletesOriginals: true), "Left as is: 2 Live Photos. 3 originals kept, 2 changed in Photos.")
        summary.keptChangedCount = 0
        summary.keptOriginalCount = 0
        XCTAssertEqual(summary.briefLine(deletesOriginals: true), "Left as is: 2 Live Photos.")
        var saved = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(summary)) as? [String: Any])
        saved["keptOriginalCount"] = nil
        XCTAssertEqual(try JSONDecoder().decode(JXLAutoConversionSummary.self, from: JSONSerialization.data(withJSONObject: saved)), summary)
    }

    func testAnHDRPhotoKeepsItsGainMapInTheJPEGXL() async throws {
        XCTAssertEqual(JXLGainMapCarrier.headroom(makerNote33: 1, makerNote48: 0), 8, accuracy: 1e-9)
        XCTAssertEqual(JXLGainMapCarrier.headroom(makerNote33: 0, makerNote48: 0.5), pow(2, 1.5505), accuracy: 1e-9)
        let levels = JXLGainMapCarrier.levels(headroom: 8)
        XCTAssertEqual([levels[0], levels[255]], [0, 255])
        XCTAssertEqual(levels, levels.sorted())

        let url = tempDir.appendingPathComponent("hdr.heic")
        try Self.makeCameraHEIC(width: 96, height: 64, gainMap: true).write(to: url)
        let options = JXLEncodeOptions(fidelity: .lossy(quality: 90), jpegMode: .reencodePixels)
        let encoded = try await JXLEngine.shared.encodeFile(at: url, options: options)
        let header = try await JXLEngine.shared.inspect(encoded.bytes)
        XCTAssertTrue(header.hasGainMap)
        XCTAssertTrue(JXLSignature.canDecodeWithImageIO(encoded.bytes))
    }

    @MainActor
    func testMoreNewPicturesThanOneBatchAreAllConvertedInOneOpen() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        let converter = await makeConverter("many", engine: engine, backend: backend)
        let ids = (0..<(JXLAutoPhotoConverter.picturesPerBatch * 2 + 3)).map { "new-\($0)" }
        for id in ids {
            backend.seedPhoto(id: id, data: sample, filename: "\(id).jpg", uti: UTType.jpeg.identifier)
        }
        backend.enqueueChange(inserted: ids)
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, ids.count)
        XCTAssertEqual(backend.savedAssets.count, ids.count)
    }

    @MainActor
    func testAnEngineThatStopsNeverCostsTheExactJPEG() async throws {
        let engine = FastAutoMockEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-exact"))
        let stopped = JXLError(.worker, message: "The encoder worker stopped.")
        func convert(_ name: String, _ bytes: Data) async throws -> JXLQueueItem {
            let url = tempDir.appendingPathComponent(name)
            try bytes.write(to: url)
            let file = JXLImportedFile(originalFilename: name, stagedURL: url, byteCount: bytes.count, sha256: "")
            let id = try XCTUnwrap(queue.enqueueFiles([file], options: JXLEncodeOptions(fidelity: .exact)).first?.id)
            await queue.waitUntilIdle()
            return try XCTUnwrap(queue.items.first { $0.id == id })
        }
        let jpeg = try Self.makeSavedWebJPEG(width: 64, height: 48)

        await engine.failJPEG(with: [stopped])
        let carried = try await convert("carried.jpg", jpeg)
        XCTAssertEqual(carried.state, .completed)
        let reencoded = await engine.recordedFileOptions
        XCTAssertTrue(reencoded.isEmpty, "The JPEG's pixels must not be encoded in place of its bytes")

        await engine.failJPEG(with: [stopped])
        let restored = try await convert("restored.jxl", engine.cannedJXL)
        XCTAssertEqual(restored.state, .completed)
        XCTAssertEqual(restored.convertedBackExtension, "jpg", "A JPEG must not come back as a PNG")

        await engine.failJPEG(with: [stopped, stopped])
        let failed = try await convert("twice.jxl", engine.cannedJXL)
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.errorCode, "JXL_WORKER")
    }


    @MainActor
    func testClassificationTellsScreenshotsSavedImagesAndCameraPhotosApartAndCountsSkipReasons() async throws {
        let screenshotURL = tempDir.appendingPathComponent("IMG_1001.PNG")
        try Self.makePNG(width: 80, height: 120, userComment: "Screenshot").write(to: screenshotURL)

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
            resources: [.photo, .pairedVideo, .adjustmentData],
            isLivePhoto: true,
            hasAdjustments: true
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

        prefs.includeCameraPhotos = true
        prefs.qualityChoice = .veryHigh
        prefs.save(to: defaults)
        let camHEIC = try Self.makeCameraHEIC(width: 96, height: 64)
        backend.seedPhoto(id: "cam-heic-2", data: camHEIC, filename: "IMG_2046.HEIC", uti: UTType.heic.identifier)
        backend.enqueueChange(inserted: ["cam-heic-2"])

        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.convertedCount, 3)
        let recorded = await engine.recordedFileOptions
        let heicOpts = try XCTUnwrap(recorded.first { $0.key.hasSuffix("IMG_2046.HEIC") }?.value)
        XCTAssertEqual(heicOpts.fidelity, .lossy(quality: 95))
    }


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
        prefs.effort = 5
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let captureDate = Date(timeIntervalSince1970: 1_733_390_000)
        let captureLoc = CLLocation(latitude: -31.9523, longitude: 115.8613)
        let webJPEG = try Self.photo(as: .jpeg, [kCGImageDestinationLossyCompressionQuality: 0.95])
        let screenshotPNG = try Self.photo(as: .png, [kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "Screenshot"]])
        let camHEIC = try Self.photo(as: .heic, [
            kCGImageDestinationLossyCompressionQuality: 1,
            kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFMake: "Apple", kCGImagePropertyTIFFModel: "iPhone 16"],
            kCGImagePropertyExifDictionary: [kCGImagePropertyExifExposureTime: 0.01, kCGImagePropertyExifFNumber: 1.6],
        ])
        let animGIF = try Self.makeAnimatedGIF(width: 48, height: 48)

        backend.seedPhoto(
            id: "real-jpeg",
            data: webJPEG,
            filename: "ArticleChart.jpg",
            uti: UTType.jpeg.identifier,
            creationDate: captureDate,
            location: captureLoc,
            isFavorite: true,
            albums: ["album-favorites-trip"],
            isPadded: false
        )
        backend.seedPhoto(
            id: "real-shot",
            data: screenshotPNG,
            filename: "IMG_9001.PNG",
            uti: UTType.png.identifier,
            mediaSubtypes: [.photoScreenshot],
            isPadded: false
        )
        backend.seedPhoto(
            id: "real-heic",
            data: camHEIC,
            filename: "IMG_9002.HEIC",
            uti: UTType.heic.identifier,
            isPadded: false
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
            let mayGo = expected.id != "real-gif"
            XCTAssertEqual(wasStaged, mayGo, "\(expected.kind) (\(expected.id)) waiting to be deleted\(reasonSuffix)")
            if !wasSaved {
                missingSavedKinds.append("\(expected.kind) (\(expected.filename))\(reasonSuffix)")
            }
            if !wasStaged && mayGo {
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
            3,
            "Unstaged kinds: \(missingPendingKinds.joined(separator: ", "))"
        )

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

        let savedShotEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "IMG_9001.PNG" },
            "Missing converted lossless screenshot PNG (IMG_9001.PNG)"
        )
        let shotHeader = try await engine.inspect(savedShotEntry.data)
        XCTAssertEqual(shotHeader.width, 768)
        XCTAssertEqual(shotHeader.height, 512)

        let savedHEICEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "IMG_9002.HEIC" },
            "Missing converted camera HEIC (IMG_9002.HEIC)"
        )
        let heicHeader = try await engine.inspect(savedHEICEntry.data)
        XCTAssertEqual(heicHeader.width, 768)
        XCTAssertEqual(heicHeader.height, 512)

        let savedGIFEntry = try XCTUnwrap(
            backend.savedAssets.values.first { $0.filename == "Reaction.gif" },
            "Missing converted animated GIF (Reaction.gif)"
        )
        let gifHeader = try await engine.inspect(savedGIFEntry.data)
        XCTAssertTrue(gifHeader.isAnimated, "Animated GIF must never lose its moving frames")
        let decodedAnim = try await engine.decodeAnimation(savedGIFEntry.data)
        XCTAssertEqual(decodedAnim.frames.count, 3)
    }


    @MainActor
    func testALivePhotoKeepsItsMovieOrStaysAsItIs() async throws {
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        let film = Data("a movie".utf8)
        for (name, isOffered, setUp) in [
            ("whole", true, { @Sendable _ in }),
            ("refused", false, { @Sendable state in state.refusesLivePhotos = true }),
            ("movie lost", false, { @Sendable state in state.losesMovies = true }),
        ] as [(String, Bool, @Sendable (inout MockAutoPhotoLibraryBackend.State) -> Void)] {
            let backend = MockAutoPhotoLibraryBackend()
            let converter = await makeConverter("live-\(name)", engine: FastAutoMockEngine(), backend: backend)
            backend.seedPhoto(
                id: "live", data: sample, filename: "live.jpg", uti: UTType.jpeg.identifier,
                mediaSubtypes: [.photoLive], resources: [.photo, .pairedVideo], isLivePhoto: true
            )
            backend.withLock { $0.movies["live"] = film; setUp(&$0) }
            backend.enqueueChange(inserted: ["live"])
            await converter.onAppDidBecomeActive()
            XCTAssertEqual(converter.pendingDeletionIdentifiers, isOffered ? ["live"] : [], name)
            XCTAssertEqual(converter.summary.convertedCount, isOffered ? 1 : 0, name)
            XCTAssertEqual(converter.summary.skippedLivePhotoCount, isOffered ? 0 : 1, name)
            if isOffered { XCTAssertEqual(backend.withLock { $0.movies["saved-jxl-1"] }, film) }
        }
    }

    @MainActor
    func testALivePhotoStaysAsItIsWhenPlacesAreLeftOut() async throws {
        let backend = MockAutoPhotoLibraryBackend()
        let converter = await makeConverter("live-place", engine: FastAutoMockEngine(), backend: backend)
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.removeLocation = true
        prefs.save(to: defaults)
        backend.seedPhoto(
            id: "live", data: try Self.makeSavedWebJPEG(width: 64, height: 48), filename: "live.jpg", uti: UTType.jpeg.identifier,
            mediaSubtypes: [.photoLive], resources: [.photo, .pairedVideo], isLivePhoto: true
        )
        backend.withLock { $0.movies["live"] = Data("a movie".utf8) }
        backend.enqueueChange(inserted: ["live"])
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(converter.summary.skippedLivePhotoCount, 1)
        XCTAssertTrue(backend.savedAssets.isEmpty)
    }

    @MainActor
    func testAPictureWithAnHDRCurveStaysAsItIs() async throws {
        let backend = MockAutoPhotoLibraryBackend()
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.includeCameraPhotos = true
        prefs.save(to: defaults)
        let converter = await makeConverter("hdr-curve", engine: FastAutoMockEngine(), backend: backend)
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "kodim03", withExtension: "png", subdirectory: "Fixtures"))
        let picture = try XCTUnwrap(CIImage(contentsOf: url))
        var ids: [String] = []
        for (name, curve) in [("pq", CGColorSpace.displayP3_PQ), ("hlg", CGColorSpace.displayP3_HLG), ("pq2100", CGColorSpace.itur_2100_PQ), ("ordinary", CGColorSpace.displayP3)] {
            let space = try XCTUnwrap(CGColorSpace(name: curve))
            let heic = try CIContext().heif10Representation(of: picture, colorSpace: space, options: [:])
            let png = try XCTUnwrap(CIContext().pngRepresentation(of: picture, format: .RGBA16, colorSpace: space))
            let jpeg = try XCTUnwrap(CIContext().jpegRepresentation(of: picture, colorSpace: space, options: [:]))
            for (kind, data, type) in [("heic", heic, UTType.heic), ("png", png, .png), ("jpg", jpeg, .jpeg)] {
                let id = "\(name)-\(kind)"
                ids.append(id)
                backend.seedPhoto(id: id, data: data, filename: "\(id).\(kind)", uti: type.identifier, mediaSubtypes: kind == "png" ? .photoScreenshot : [])
            }
        }
        backend.enqueueChange(inserted: ids)
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(Set(backend.savedAssets.values.map(\.filename)), ["ordinary-heic.heic", "ordinary-png.png", "ordinary-jpg.jpg"])
        XCTAssertEqual(Set(converter.pendingDeletionIdentifiers), ["ordinary-heic", "ordinary-png", "ordinary-jpg"])
    }

    @MainActor
    func testAnOriginalPhotosShowsDifferentlyIsNotOffered() async throws {
        let engine = JXLEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-second-look")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-second-look"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-second-look.json"))
        )
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.includeCameraPhotos = true
        prefs.effort = 5
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)

        let heic = try Self.photo(as: .heic, [kCGImageDestinationLossyCompressionQuality: 1])
        let png = try Self.photo(as: .png, [:])
        for (kind, data, type, subtypes) in [
            ("heic", heic, UTType.heic, []), ("png", png, .png, []), ("screenshot", png, .png, .photoScreenshot),
        ] as [(String, Data, UTType, PHAssetMediaSubtype)] {
            for name in ["same", "other"] {
                backend.seedPhoto(id: "\(kind)-\(name)", data: data, filename: "\(kind)-\(name).\(type.preferredFilenameExtension ?? "")", uti: type.identifier, mediaSubtypes: subtypes, isPadded: false)
            }
        }
        let another = UIGraphicsImageRenderer(size: CGSize(width: 768, height: 512)).pngData { context in
            UIColor.white.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 384, height: 512))
        }
        backend.withLock { state in for kind in ["heic", "png", "screenshot"] { state.shownInPhotos["\(kind)-other"] = another } }
        backend.enqueueChange(inserted: ["heic-same", "heic-other", "png-same", "png-other", "screenshot-same", "screenshot-other"])

        let outcome = await converter.runShortcutPass()
        XCTAssertEqual(outcome.converted, 6)
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["heic-same", "png-same", "screenshot-same"])
        XCTAssertEqual(converter.summary.keptOriginalCount, 3)
    }

    @MainActor
    func testACheckTheEngineDidNotSurviveIsAskedOnceMore() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-ended")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-ended"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-ended.json")),
            requireNativeImageIODecode: false
        )
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)

        await engine.endDuringChecks(1)
        backend.seedPhoto(id: "ended-once", data: sample, filename: "Once.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["ended-once"])
        await converter.runBackgroundPass()
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["ended-once"])

        await engine.endDuringChecks(2)
        backend.seedPhoto(id: "ended-twice", data: sample, filename: "Twice.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["ended-twice"])
        await converter.runBackgroundPass()
        let asked = await engine.checks
        XCTAssertEqual(asked, 2)
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["ended-once"])
    }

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

        await engine.setBehavior(meetsTarget: false, verifyResult: .asAsked)
        backend.seedPhoto(id: "missed-target", data: sample, filename: "Missed.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["missed-target"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)

        await engine.setBehavior(meetsTarget: true, verifyResult: .different)
        backend.seedPhoto(id: "verify-failed", data: sample, filename: "BadVerify.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["verify-failed"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertTrue(backend.savedAssets.isEmpty, "A file that fails its check never reaches Photos")
        let failed = try XCTUnwrap(queue.items.first { $0.filename == "BadVerify.jpg" })
        XCTAssertEqual(failed.state, .failed, "Nor is it called finished in the library")
        XCTAssertNil(failed.outputFilePath)
        XCTAssertTrue(FileManager.default.fileExists(atPath: failed.sourceFilePath), "Convert Again has the photo")
        XCTAssertEqual(queue.items.first { $0.filename == "Missed.jpg" }?.state, .completed)

        await engine.setBehavior(meetsTarget: true, verifyResult: .belowAskedQuality)
        backend.seedPhoto(id: "below-quality", data: sample, filename: "Below.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["below-quality"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertEqual(converter.summary.convertedCount, 1)
        XCTAssertEqual(converter.summary.keptOriginalCount, 1)

        await engine.setBehavior(meetsTarget: true, verifyResult: .asAsked)
        backend.withLock {
            $0.corruptedReadBackByAssetID["saved-jxl-2"] = Data([0x00, 0x01, 0x02])
        }
        backend.seedPhoto(id: "corrupt-readback", data: sample, filename: "Tampered.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["corrupt-readback"])
        await converter.runBackgroundPass()
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertEqual(backend.savedAssets.count, 2)
        for item in queue.items {
            XCTAssertEqual(item.isSavedOrExported, item.filename == "Below.jpg", "\(item.filename): only a file that passed is called Saved")
        }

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
        XCTAssertEqual(converter.summary.convertedCount, 2)
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)

        backend.seedPhoto(id: "verified-then-orphaned", data: sample, filename: "Clean.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["verified-then-orphaned"])
        await converter.runBackgroundPass()
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["verified-then-orphaned"])

        backend.withLock {
            $0.savedAssets.removeAll()
        }
        await converter.onAppDidBecomeActive()
        XCTAssertTrue(backend.deleteCalls.isEmpty, "Original must never be deleted if its replacement JXL was removed")
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
    }

    @MainActor
    func testWhatAPersonDidToTheOriginalSinceReachesTheNewPictureBeforeTheQuestion() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-later")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-later"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-later.json")),
            requireNativeImageIODecode: false
        )
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        backend.seedPhoto(id: "loved", data: try Self.makeSavedWebJPEG(width: 64, height: 48), filename: "Loved.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["loved"])
        await converter.runBackgroundPass()
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["loved"])

        backend.withLock {
            $0.laterChanges["loved"] = JXLAssetMetadata(
                localIdentifier: "loved",
                originalFilename: "Loved.jpg",
                uniformTypeIdentifier: UTType.jpeg.identifier,
                creationDate: nil,
                isFavorite: true
            )
            $0.carryError = JXLError(code: "JXL_IO", message: "Photos refused")
        }
        await converter.onAppDidBecomeActive()
        XCTAssertTrue(backend.deleteCalls.isEmpty)
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["loved"])

        backend.withLock { $0.carryError = nil }
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(backend.deleteCalls, [["loved"]])
        XCTAssertEqual(backend.savedAssets.values.map(\.metadata.isFavorite), [true])
    }

    @MainActor
    func testAnOriginalEditedSinceItWasConvertedIsNeverDeleted() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-edit")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-edit"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-edit.json")),
            requireNativeImageIODecode: false
        )
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        for id in ["cropped", "untouched"] { backend.seedPhoto(id: id, data: sample, filename: "\(id).jpg", uti: UTType.jpeg.identifier) }
        backend.enqueueChange(inserted: ["cropped", "untouched"])
        await converter.runBackgroundPass()
        XCTAssertEqual(Set(converter.pendingDeletionIdentifiers), ["cropped", "untouched"])

        try backend.withLock {
            let before = try XCTUnwrap($0.assets["cropped"]?.currentCustody)
            $0.assets["cropped"]?.currentCustody = JXLArchiveAssetCustody(
                mediaTypeIsImage: true,
                resources: [.photo, .adjustmentData, .fullSizePhoto],
                isLivePhoto: false,
                hasAdjustments: true,
                adjustmentFormatIdentifier: "com.apple.photo",
                modificationDate: Date(),
                checkedResource: before.checkedResource
            )
        }
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(backend.deleteCalls, [["untouched"]])
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertEqual(converter.summary.briefLine(deletesOriginals: true), "1 original kept, 1 changed in Photos.")
    }

    @MainActor
    func testAnOriginalChangedInPhotosSinceItWasConvertedIsNeverDeleted() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-caption")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-caption"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-caption.json")),
            requireNativeImageIODecode: false
        )
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        for id in ["captioned", "untouched"] { backend.seedPhoto(id: id, data: sample, filename: "\(id).jpg", uti: UTType.jpeg.identifier) }
        backend.enqueueChange(inserted: ["captioned", "untouched"])
        await converter.runBackgroundPass()
        XCTAssertEqual(Set(converter.pendingDeletionIdentifiers), ["captioned", "untouched"])

        try backend.withLock {
            let before = try XCTUnwrap($0.assets["captioned"]?.currentCustody)
            $0.assets["captioned"]?.currentCustody = JXLArchiveAssetCustody(
                mediaTypeIsImage: before.mediaTypeIsImage,
                mediaSubtypes: before.mediaSubtypes,
                resources: before.resources,
                modificationDate: Date(),
                checkedResource: before.checkedResource
            )
        }
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(backend.deleteCalls, [["untouched"]])
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertEqual(converter.summary.briefLine(deletesOriginals: true), "1 original kept, 1 changed in Photos.")
    }

    @MainActor
    func testAnOriginalGoesOnlyAsItWasCheckedAndIOSAsksOnce() async throws {
        let backend = MockAutoPhotoLibraryBackend()
        let converter = await makeConverter("checks", engine: FastAutoMockEngine(), backend: backend)
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        let sample = try Self.makeSavedWebJPEG(width: 64, height: 48)
        let ids = ["edited", "new one gone", "untouched"]
        for id in ids { backend.seedPhoto(id: id, data: sample, filename: "\(id).jpg", uti: UTType.jpeg.identifier) }
        backend.enqueueChange(inserted: ids)
        await converter.runBackgroundPass()
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ids)

        let goneID = try XCTUnwrap(backend.savedAssets.first { $0.value.filename == "new one gone.jpg" }?.key)
        backend.withLock {
            $0.whileChecking = { [backend] id in
                guard id == "untouched" else { return }
                backend.withLock { s in
                    s.savedAssets[goneID] = nil
                    guard let before = s.assets["edited"]?.currentCustody else { return }
                    s.assets["edited"]?.currentCustody = JXLArchiveAssetCustody(
                        mediaTypeIsImage: before.mediaTypeIsImage,
                        mediaSubtypes: before.mediaSubtypes,
                        resources: before.resources,
                        modificationDate: Date(),
                        checkedResource: before.checkedResource
                    )
                }
            }
        }
        async let one: Void = converter.onAppDidBecomeActive()
        async let other: Void = converter.onAppDidBecomeActive()
        _ = await (one, other)
        XCTAssertEqual(backend.deleteCalls, [["untouched"]])
        XCTAssertEqual(converter.deleteOfferCount, 1)
    }

    func testAnOriginalChangedInPhotosBeforeItsConversionIsNotOffered() {
        let taken = Date(timeIntervalSince1970: 1_733_400_000)
        XCTAssertTrue(JXLAutoPhotoConverter.isAsTaken(created: taken, changed: taken))
        XCTAssertTrue(JXLAutoPhotoConverter.isAsTaken(created: taken, changed: taken + 8.6), "An iPhone finishing its own photo")
        XCTAssertFalse(JXLAutoPhotoConverter.isAsTaken(created: taken, changed: taken + 60))
        XCTAssertFalse(JXLAutoPhotoConverter.isAsTaken(created: taken, changed: nil))
        XCTAssertFalse(JXLAutoPhotoConverter.isAsTaken(created: nil, changed: taken))
    }

    @MainActor
    func testAPictureThatComesOutNoSmallerIsLeftAsItIs() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let converter = JXLAutoPhotoConverter(
            queue: JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-size")),
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-size"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-size.json")),
            requireNativeImageIODecode: false
        )
        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        await engine.setExtraBytes(1 << 20)
        backend.seedPhoto(id: "dense", data: try Self.makePNG(width: 64, height: 48, userComment: nil), filename: "Dense.png", uti: UTType.png.identifier, mediaSubtypes: [.photoScreenshot])
        backend.enqueueChange(inserted: ["dense"])
        await converter.runBackgroundPass()
        XCTAssertTrue(backend.savedAssets.isEmpty)
        XCTAssertTrue(converter.pendingDeletionIdentifiers.isEmpty)
        XCTAssertEqual(converter.summary.convertedCount, 0)
        XCTAssertEqual(converter.summary.briefLine(deletesOriginals: true), "Left as is: 1 no smaller.")
    }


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

        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)
        backend.withLock {
            $0.deleteError = JXLError(code: "JXL_USER_DECLINED", message: "User declined deletion.")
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

        backend.withLock {
            $0.assets["orig-1"]?.exists = false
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

        backend.withLock {
            $0.deleteError = nil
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


    @MainActor
    func testOwedRuleAutoConvertsNewPicturesOneFeatureWithThreeDefaultOffSwitchesAndVerifiedDeletion() async throws {
        let sections: [JXLSection] = [.library, .animated, .scene, .glitch]
        XCTAssertEqual(sections.map(\.rawValue), ["library", "animated", "scene", "glitch"])
        XCTAssertNil(JXLSection(rawValue: "camera"))

        let freshPrefs = JXLConverterPreferences.load(from: defaults)
        XCTAssertFalse(freshPrefs.convertNewPictures)
        XCTAssertFalse(freshPrefs.includeCameraPhotos)
        XCTAssertFalse(freshPrefs.deleteVerifiedOriginals)

        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempDir.appendingPathComponent("q-owed-rule1"))
        let converter = JXLAutoPhotoConverter(
            queue: queue,
            engine: engine,
            photoBackend: backend,
            userDefaults: defaults,
            storageDirectory: tempDir.appendingPathComponent("auto-owed-rule1"),
            appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: tempDir.appendingPathComponent("reg-owed-rule1.json")),
            requireNativeImageIODecode: false
        )
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: defaults, autoConverter: nil)

        XCTAssertFalse(vm.convertNewPictures)
        XCTAssertFalse(vm.includeCameraPhotos)
        XCTAssertFalse(vm.deleteVerifiedOriginals)
        XCTAssertFalse(vm.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(vm.convertsCameraPhotos)

        let settingsHost = UIHostingController(rootView: JXLSettingsSheet(convertVM: vm))
        settingsHost.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        settingsHost.view.setNeedsLayout()
        settingsHost.view.layoutIfNeeded()

        let convertHost = UIHostingController(rootView: JXLConvertSheet(count: 2, wide: false, convertVM: vm, onConvert: {}))
        convertHost.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        convertHost.view.setNeedsLayout()
        convertHost.view.layoutIfNeeded()

        vm.setConvertNewPictures(true)
        await converter.handleConvertNewPicturesChanged(isEnabled: true)
        settingsHost.view.setNeedsLayout()
        settingsHost.view.layoutIfNeeded()

        XCTAssertTrue(vm.convertNewPictures)
        XCTAssertFalse(vm.includeCameraPhotos, "Turning on saved-image auto-conversion must never enable camera photos")
        XCTAssertFalse(vm.deleteVerifiedOriginals)
        XCTAssertTrue(vm.convertsSavedPicturesAndScreenshots)
        XCTAssertFalse(vm.convertsCameraPhotos)

        let savedJPEG = try Self.makeSavedWebJPEG(width: 80, height: 60)
        let screenshotPNG = try Self.makePNG(width: 80, height: 120, userComment: "Screenshot")
        let cameraHEIC = try Self.makeCameraHEIC(width: 96, height: 72)

        backend.seedPhoto(id: "owed1-saved-1", data: savedJPEG, filename: "SavedMeme.jpg", uti: UTType.jpeg.identifier)
        backend.seedPhoto(
            id: "owed1-shot-1",
            data: screenshotPNG,
            filename: "IMG_5101.PNG",
            uti: UTType.png.identifier,
            mediaSubtypes: [.photoScreenshot]
        )
        backend.seedPhoto(id: "owed1-cam-skipped", data: cameraHEIC, filename: "IMG_5102.HEIC", uti: UTType.heic.identifier)
        backend.enqueueChange(inserted: ["owed1-saved-1", "owed1-shot-1", "owed1-cam-skipped"])

        let pass1 = await converter.runShortcutPass()
        XCTAssertEqual(pass1.converted, 2)
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["owed1-saved-1", "owed1-shot-1"])
        XCTAssertEqual(backend.deleteCalls.count, 0, "Delete originals is off by default, so originals stay untouched")

        vm.setIncludeCameraPhotos(true)
        XCTAssertTrue(vm.convertsCameraPhotos)
        backend.seedPhoto(id: "owed1-cam-converted", data: cameraHEIC, filename: "IMG_5103.HEIC", uti: UTType.heic.identifier)
        backend.enqueueChange(inserted: ["owed1-cam-converted"])

        let pass2 = await converter.runShortcutPass()
        XCTAssertEqual(pass2.converted, 1)
        XCTAssertEqual(converter.pendingDeletionIdentifiers, ["owed1-saved-1", "owed1-shot-1", "owed1-cam-converted"])

        vm.setDeleteVerifiedOriginals(true)
        await engine.setBehavior(meetsTarget: true, verifyResult: .different)
        backend.seedPhoto(id: "owed1-unverified", data: savedJPEG, filename: "Unverified.jpg", uti: UTType.jpeg.identifier)
        backend.enqueueChange(inserted: ["owed1-unverified"])
        await converter.runBackgroundPass()
        XCTAssertFalse(converter.pendingDeletionIdentifiers.contains("owed1-unverified"))

        await engine.setBehavior(meetsTarget: true, verifyResult: .asAsked)
        await converter.onAppDidBecomeActive()
        XCTAssertEqual(backend.deleteCalls, [["owed1-saved-1", "owed1-shot-1", "owed1-cam-converted"]])
        let unverifiedStillExists = await backend.assetExists(localIdentifier: "owed1-unverified")
        XCTAssertTrue(unverifiedStillExists, "Unverified original must remain in Photos")
    }

    @MainActor
    func testOwedRuleCameraParkedConversionAfterCaptureAndSingleImmediatePopupForAllVerifiedOriginalsOnNextOpen() async throws {
        let engine = FastAutoMockEngine()
        let backend = MockAutoPhotoLibraryBackend()
        let autoDir = tempDir.appendingPathComponent("auto-owed-rule2", isDirectory: true)
        let regURL = tempDir.appendingPathComponent("reg-owed-rule2.json")
        let queueDir = tempDir.appendingPathComponent("q-owed-rule2", isDirectory: true)

        var prefs = JXLConverterPreferences.load(from: defaults)
        prefs.convertNewPictures = true
        prefs.includeCameraPhotos = true
        prefs.deleteVerifiedOriginals = false
        prefs.save(to: defaults)

        let cameraJPEG = try Self.makeCameraJPEG(width: 96, height: 64)
        let cameraHEIC = try Self.makeCameraHEIC(width: 96, height: 64)
        let savedJPEG = try Self.makeSavedWebJPEG(width: 80, height: 60)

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

            backend.seedPhoto(id: "cam-cap-1", data: cameraJPEG, filename: "IMG_6001.JPG", uti: UTType.jpeg.identifier)
            backend.seedPhoto(id: "cam-cap-2", data: cameraHEIC, filename: "IMG_6002.HEIC", uti: UTType.heic.identifier)
            backend.seedPhoto(id: "saved-cap-3", data: savedJPEG, filename: "SavedClip.jpg", uti: UTType.jpeg.identifier)
            backend.enqueueChange(inserted: ["cam-cap-1", "cam-cap-2", "saved-cap-3"])

            await converter1.runBackgroundPass()
            XCTAssertEqual(converter1.summary.convertedCount, 3)
            XCTAssertEqual(converter1.pendingDeletionIdentifiers, ["cam-cap-1", "cam-cap-2", "saved-cap-3"])
            XCTAssertTrue(backend.deleteCalls.isEmpty)
        }

        prefs.deleteVerifiedOriginals = true
        prefs.save(to: defaults)

        do {
            let queue2 = JXLConversionQueue(engine: engine, storageDirectory: queueDir)
            let nextOpenConverter = JXLAutoPhotoConverter(
                queue: queue2,
                engine: engine,
                photoBackend: backend,
                userDefaults: defaults,
                storageDirectory: autoDir,
                appSavedRegistry: JXLAutoAppSavedRegistry(storageURL: regURL),
                requireNativeImageIODecode: false
            )
            XCTAssertEqual(nextOpenConverter.pendingDeletionIdentifiers, ["cam-cap-1", "cam-cap-2", "saved-cap-3"])

            await nextOpenConverter.onAppDidBecomeActive()
            XCTAssertEqual(
                backend.deleteCalls,
                [["cam-cap-1", "cam-cap-2", "saved-cap-3"]],
                "App open must request deletion of all X verified originals at once in a single native PhotoKit batch popup"
            )
            XCTAssertTrue(nextOpenConverter.pendingDeletionIdentifiers.isEmpty)
            let cam1Exists = await backend.assetExists(localIdentifier: "cam-cap-1")
            let cam2Exists = await backend.assetExists(localIdentifier: "cam-cap-2")
            let saved3Exists = await backend.assetExists(localIdentifier: "saved-cap-3")
            XCTAssertFalse(cam1Exists)
            XCTAssertFalse(cam2Exists)
            XCTAssertFalse(saved3Exists)
        }
    }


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

    private static func photo(as type: UTType, _ properties: [CFString: Any]) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "kodim03", withExtension: "png", subdirectory: "Fixtures"))
        let picture = try XCTUnwrap(CGImageSourceCreateWithURL(url as CFURL, nil).flatMap { CGImageSourceCreateImageAtIndex($0, 0, nil) })
        let data = NSMutableData()
        let destination = try XCTUnwrap(CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(destination, picture, properties as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(destination))
        return data as Data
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

    private static func makeCameraHEIC(width: Int, height: Int, gainMap: Bool = false, depth: Bool = false, location: Bool = false, caption: String? = nil, city: String? = nil, as type: UTType = .heic) throws -> Data {
        let cg = try makeCGImage(width: width, height: height)
        let data = NSMutableData()
        guard let dest = CGImageDestinationCreateWithData(data, type.identifier as CFString, 1, nil) else {
            throw JXLError(code: "JXL_TEST", message: "Could not create HEIC destination.")
        }
        var props: [CFString: Any] = [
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
        if location {
            props[kCGImagePropertyGPSDictionary] = [
                kCGImagePropertyGPSLatitude: 10.5, kCGImagePropertyGPSLatitudeRef: "N",
                kCGImagePropertyGPSLongitude: 20.5, kCGImagePropertyGPSLongitudeRef: "E",
            ]
        }
        var iptc: [CFString: Any] = [:]
        if let caption { iptc[kCGImagePropertyIPTCCaptionAbstract] = caption }
        if let city { iptc[kCGImagePropertyIPTCCity] = city }
        if !iptc.isEmpty { props[kCGImagePropertyIPTCDictionary] = iptc }
        CGImageDestinationAddImage(dest, cg, props as CFDictionary)
        if depth {
            let info: [CFString: Any] = [
                kCGImageAuxiliaryDataInfoData: Data(repeating: 0x3C, count: 32 * 24 * 4),
                kCGImageAuxiliaryDataInfoDataDescription: [
                    kCGImagePropertyWidth: 32, kCGImagePropertyHeight: 24, kCGImagePropertyBytesPerRow: 128,
                    kCGImagePropertyPixelFormat: kCVPixelFormatType_DisparityFloat32,
                ],
            ]
            CGImageDestinationAddAuxiliaryDataInfo(dest, kCGImageAuxiliaryDataTypeDisparity, info as CFDictionary)
        }
        if gainMap {
            let (mapWidth, mapHeight) = (width / 2, height / 2)
            let info: [CFString: Any] = [
                kCGImageAuxiliaryDataInfoData: Data(repeating: 128, count: mapWidth * mapHeight),
                kCGImageAuxiliaryDataInfoDataDescription: [
                    kCGImagePropertyWidth: mapWidth,
                    kCGImagePropertyHeight: mapHeight,
                    kCGImagePropertyBytesPerRow: mapWidth,
                    kCGImagePropertyPixelFormat: kCVPixelFormatType_OneComponent8,
                ],
                kCGImageAuxiliaryDataInfoMetadata: try gainMapMetadata(headroom: 8),
            ]
            CGImageDestinationAddAuxiliaryDataInfo(dest, kCGImageAuxiliaryDataTypeHDRGainMap, info as CFDictionary)
        }
        guard CGImageDestinationFinalize(dest) else {
            throw JXLError(code: "JXL_TEST", message: "Could not finalize camera HEIC.")
        }
        return data as Data
    }

    private static func gainMapMetadata(headroom: Double) throws -> CGImageMetadata {
        let packet = """
        <x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description rdf:about="" \
        xmlns:HDRGainMap="http://ns.apple.com/HDRGainMap/1.0/"><HDRGainMap:HDRGainMapVersion>131072</HDRGainMap:HDRGainMapVersion>\
        <HDRGainMap:HDRGainMapHeadroom>\(headroom)</HDRGainMap:HDRGainMapHeadroom></rdf:Description></rdf:RDF></x:xmpmeta>
        """
        return try XCTUnwrap(CGImageMetadataCreateFromXMPData(Data(packet.utf8) as CFData))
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

extension JXLSecondLook {
    static func smallPicture(of stored: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(stored as CFData, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, [
            kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 256, kCGImageSourceShouldCache: false,
        ] as CFDictionary).map { UIImage(cgImage: $0) }
    }
}
