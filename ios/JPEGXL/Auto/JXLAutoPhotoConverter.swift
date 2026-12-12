// SPDX-License-Identifier: MIT
// Automatic Photos library conversion (`IOS-JPEGXL-AUTO`):
// tracks `PHPersistentChangeToken` starting when enabled so older photos are never touched,
// classifies screenshots, saved pictures, and camera photos, skips app-saved outputs,
// reuses `JXLConversionQueue.shared`, saves and verifies outputs in Photos before queuing originals
// for deletion, and calls `PHAssetChangeRequest.deleteAssets` immediately on app open when enabled.
import Combine
import CoreGraphics
import CoreLocation
import Foundation
import ImageIO
import Photos
import UIKit
import UniformTypeIdentifiers

public enum JXLAutoPictureKind: String, Codable, Equatable, Sendable {
    case screenshot
    case savedImage
    case cameraPhoto
}

public enum JXLAutoSkipReason: String, Codable, Equatable, Sendable {
    case livePhoto
    case alreadyJPEGXL
    case unreadable
}

public struct JXLAutoConversionSummary: Codable, Equatable, Sendable {
    public var convertedCount: Int
    public var savedBytes: Int
    public var skippedLivePhotoCount: Int
    public var skippedAlreadyJPEGXLCount: Int
    public var skippedUnreadableCount: Int

    public init(
        convertedCount: Int = 0,
        savedBytes: Int = 0,
        skippedLivePhotoCount: Int = 0,
        skippedAlreadyJPEGXLCount: Int = 0,
        skippedUnreadableCount: Int = 0
    ) {
        self.convertedCount = convertedCount
        self.savedBytes = savedBytes
        self.skippedLivePhotoCount = skippedLivePhotoCount
        self.skippedAlreadyJPEGXLCount = skippedAlreadyJPEGXLCount
        self.skippedUnreadableCount = skippedUnreadableCount
    }

    public var totalSkippedCount: Int {
        skippedLivePhotoCount + skippedAlreadyJPEGXLCount + skippedUnreadableCount
    }

    public var hasActivity: Bool {
        convertedCount > 0 || totalSkippedCount > 0
    }

    public var skippedSummaryLine: String? {
        guard totalSkippedCount > 0 else { return nil }
        var parts: [String] = []
        if skippedLivePhotoCount > 0 {
            parts.append(skippedLivePhotoCount == 1 ? "1 Live Photo" : "\(skippedLivePhotoCount) Live Photos")
        }
        if skippedAlreadyJPEGXLCount > 0 {
            parts.append("\(skippedAlreadyJPEGXLCount) already JPEG XL")
        }
        if skippedUnreadableCount > 0 {
            parts.append("\(skippedUnreadableCount) unreadable")
        }
        return "Left as is: \(parts.joined(separator: ", "))."
    }
}

public struct JXLPhotoAssetSignals: Equatable, Sendable {
    public var isScreenshotSubtype: Bool
    public var isLivePhoto: Bool
    public var hasCameraCaptureSubtype: Bool
    public var uniformTypeIdentifier: String
    public var originalFilename: String
    public var hasMakerApple: Bool
    public var cameraMake: String?
    public var cameraModel: String?
    public var hasCameraExposureOrLensExif: Bool
    public var exifUserComment: String?

    public init(
        isScreenshotSubtype: Bool = false,
        isLivePhoto: Bool = false,
        hasCameraCaptureSubtype: Bool = false,
        uniformTypeIdentifier: String = UTType.image.identifier,
        originalFilename: String = "Image.jpg",
        hasMakerApple: Bool = false,
        cameraMake: String? = nil,
        cameraModel: String? = nil,
        hasCameraExposureOrLensExif: Bool = false,
        exifUserComment: String? = nil
    ) {
        self.isScreenshotSubtype = isScreenshotSubtype
        self.isLivePhoto = isLivePhoto
        self.hasCameraCaptureSubtype = hasCameraCaptureSubtype
        self.uniformTypeIdentifier = uniformTypeIdentifier
        self.originalFilename = originalFilename
        self.hasMakerApple = hasMakerApple
        self.cameraMake = cameraMake
        self.cameraModel = cameraModel
        self.hasCameraExposureOrLensExif = hasCameraExposureOrLensExif
        self.exifUserComment = exifUserComment
    }
}

public enum JXLPhotoAssetClassifier {
    public static func classify(_ signals: JXLPhotoAssetSignals) -> JXLAutoPictureKind {
        if signals.isScreenshotSubtype {
            return .screenshot
        }
        if let comment = signals.exifUserComment?.trimmingCharacters(in: .whitespacesAndNewlines),
           comment.caseInsensitiveCompare("Screenshot") == .orderedSame {
            return .screenshot
        }
        if signals.hasCameraCaptureSubtype {
            return .cameraPhoto
        }
        if let utType = UTType(signals.uniformTypeIdentifier), utType.conforms(to: .rawImage) {
            return .cameraPhoto
        }
        let lowerExt = (signals.originalFilename as NSString).pathExtension.lowercased()
        if ["dng", "cr2", "cr3", "nef", "arw", "raf", "orf", "rw2"].contains(lowerExt) {
            return .cameraPhoto
        }
        if signals.hasMakerApple {
            return .cameraPhoto
        }
        let hasMake = !(signals.cameraMake?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        let hasModel = !(signals.cameraModel?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        if hasMake && hasModel && signals.hasCameraExposureOrLensExif {
            return .cameraPhoto
        }
        return .savedImage
    }

    public static func extractSignals(
        from fileURL: URL,
        mediaSubtypes: PHAssetMediaSubtype,
        uniformTypeIdentifier: String,
        originalFilename: String,
        isLivePhoto: Bool
    ) -> JXLPhotoAssetSignals {
        let isScreenshot = mediaSubtypes.contains(.photoScreenshot)
        let hasCameraSubtype = mediaSubtypes.contains(.photoPanorama)
            || mediaSubtypes.contains(.photoDepthEffect)
            || mediaSubtypes.contains(.spatialMedia)

        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, opts as CFDictionary) else {
            return JXLPhotoAssetSignals(
                isScreenshotSubtype: isScreenshot,
                isLivePhoto: isLivePhoto,
                hasCameraCaptureSubtype: hasCameraSubtype,
                uniformTypeIdentifier: uniformTypeIdentifier,
                originalFilename: originalFilename
            )
        }

        let resolvedUTI = (CGImageSourceGetType(source) as String?) ?? uniformTypeIdentifier
        let primaryIndex = CGImageSourceGetPrimaryImageIndex(source)
        let props = (CGImageSourceCopyPropertiesAtIndex(source, primaryIndex, nil) as? [CFString: Any]) ?? [:]
        let tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any]
        let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let exifAux = props[kCGImagePropertyExifAuxDictionary] as? [CFString: Any]
        let makerApple = props[kCGImagePropertyMakerAppleDictionary] as? [CFString: Any]

        let hasMaker = !(makerApple?.isEmpty ?? true)
        let make = tiff?[kCGImagePropertyTIFFMake] as? String
        let model = tiff?[kCGImagePropertyTIFFModel] as? String
        let userComment = exif?[kCGImagePropertyExifUserComment] as? String

        let hasExposureOrLens = (exif?[kCGImagePropertyExifLensModel] as? String != nil)
            || (exifAux?[kCGImagePropertyExifAuxLensModel] as? String != nil)
            || (exif?[kCGImagePropertyExifExposureTime] != nil)
            || (exif?[kCGImagePropertyExifFNumber] != nil)
            || (exif?[kCGImagePropertyExifISOSpeedRatings] != nil)
            || (exif?[kCGImagePropertyExifFocalLength] != nil)

        return JXLPhotoAssetSignals(
            isScreenshotSubtype: isScreenshot,
            isLivePhoto: isLivePhoto,
            hasCameraCaptureSubtype: hasCameraSubtype,
            uniformTypeIdentifier: resolvedUTI,
            originalFilename: originalFilename,
            hasMakerApple: hasMaker,
            cameraMake: make,
            cameraModel: model,
            hasCameraExposureOrLensExif: hasExposureOrLens,
            exifUserComment: userComment
        )
    }
}

/// Thread-safe persistent registry of PhotoKit `localIdentifier`s written by JPEG XL itself,
/// ensuring manual saves, Archive saves, and automatic saves are never re-converted.
public final class JXLAutoAppSavedRegistry: @unchecked Sendable {
    public static let shared = JXLAutoAppSavedRegistry()

    private let lock = NSLock()
    private let fileURL: URL
    private var identifiers: Set<String>

    public init(storageURL: URL? = nil) {
        if let storageURL {
            self.fileURL = storageURL
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            let dir = appSupport.appendingPathComponent("app.jpegxl.auto", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            self.fileURL = dir.appendingPathComponent("app-saved-assets.json", isDirectory: false)
        }
        if let data = try? Data(contentsOf: fileURL),
           let decoded = try? JSONDecoder().decode([String].self, from: data) {
            self.identifiers = Set(decoded)
        } else {
            self.identifiers = []
        }
    }

    public func record(_ localIdentifier: String) {
        guard !localIdentifier.isEmpty else { return }
        lock.lock()
        let inserted = identifiers.insert(localIdentifier).inserted
        let snapshot = inserted ? Array(identifiers) : nil
        lock.unlock()
        if let snapshot, let data = try? JSONEncoder().encode(snapshot) {
            try? FileManager.default.createDirectory(
                at: fileURL.deletingLastPathComponent(),
                withIntermediateDirectories: true
            )
            try? data.write(to: fileURL, options: .atomic)
        }
    }

    public func contains(_ localIdentifier: String) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        return identifiers.contains(localIdentifier)
    }

    public func reset() {
        lock.lock()
        identifiers.removeAll()
        lock.unlock()
        try? FileManager.default.removeItem(at: fileURL)
    }
}

// MARK: - Photo Library Backend Protocol

public struct JXLAutoPersistentChangeBatch: Equatable, Sendable {
    public let insertedAssetIdentifiers: [String]
    public let deletedAssetIdentifiers: Set<String>
    public let newTokenData: Data

    public init(
        insertedAssetIdentifiers: [String],
        deletedAssetIdentifiers: Set<String>,
        newTokenData: Data
    ) {
        self.insertedAssetIdentifiers = insertedAssetIdentifiers
        self.deletedAssetIdentifiers = deletedAssetIdentifiers
        self.newTokenData = newTokenData
    }
}

public enum JXLAutoChangeTokenError: Error, Equatable, Sendable {
    case expired(freshTokenData: Data?)
}

public enum JXLAutoInspectedAsset: Sendable {
    case unreadable(hasCameraSubtypeOnly: Bool)
    case loaded(picked: JXLPickedPhoto, custody: JXLArchiveAssetCustody, mediaSubtypesRaw: UInt)
}

public protocol JXLAutoPhotoLibraryBackend: Sendable {
    func authorizationStatus() -> PHAuthorizationStatus
    func requestReadWriteAuthorization() async -> PHAuthorizationStatus
    func currentChangeTokenData() -> Data?
    func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch
    func inspectInsertedAsset(localIdentifier: String, into stagingDirectory: URL) async throws -> JXLAutoInspectedAsset?
    func assetExists(localIdentifier: String) async -> Bool
    func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody
    func saveNewJPEGXLAsset(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata,
        removeLocation: Bool
    ) async throws -> String
    func readStoredAssetBytes(localIdentifier: String) async throws -> Data
    func deleteOriginalAssets(localIdentifiers: [String]) async throws
}

public struct LiveAutoPhotoLibraryBackend: JXLAutoPhotoLibraryBackend {
    public init() {}

    public func authorizationStatus() -> PHAuthorizationStatus {
        PHPhotoLibrary.authorizationStatus(for: .readWrite)
    }

    public func requestReadWriteAuthorization() async -> PHAuthorizationStatus {
        await PHPhotoLibrary.requestAuthorization(for: .readWrite)
    }

    public func currentChangeTokenData() -> Data? {
        let status = authorizationStatus()
        guard status == .authorized || status == .limited else { return nil }
        let token = PHPhotoLibrary.shared().currentChangeToken
        return try? NSKeyedArchiver.archivedData(withRootObject: token, requiringSecureCoding: true)
    }

    public func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch {
        guard let token = try? NSKeyedUnarchiver.unarchivedObject(ofClass: PHPersistentChangeToken.self, from: tokenData) else {
            throw JXLAutoChangeTokenError.expired(freshTokenData: currentChangeTokenData())
        }
        do {
            let changes = try PHPhotoLibrary.shared().fetchPersistentChanges(since: token)
            var latestToken = token
            var insertedOrdered: [String] = []
            var insertedSeen = Set<String>()
            var deleted = Set<String>()

            for change in changes {
                latestToken = change.changeToken
                let details = try change.changeDetails(for: .asset)
                for id in details.insertedLocalIdentifiers.sorted() where !insertedSeen.contains(id) {
                    insertedSeen.insert(id)
                    insertedOrdered.append(id)
                }
                deleted.formUnion(details.deletedLocalIdentifiers)
            }

            let encodedToken = (try? NSKeyedArchiver.archivedData(withRootObject: latestToken, requiringSecureCoding: true))
                ?? currentChangeTokenData()
                ?? tokenData
            return JXLAutoPersistentChangeBatch(
                insertedAssetIdentifiers: insertedOrdered,
                deletedAssetIdentifiers: deleted,
                newTokenData: encodedToken
            )
        } catch let phError as PHPhotosError
            where phError.code == .persistentChangeTokenExpired || phError.code == .persistentChangeDetailsUnavailable {
            throw JXLAutoChangeTokenError.expired(freshTokenData: currentChangeTokenData())
        } catch {
            let ns = error as NSError
            if ns.domain == PHPhotosErrorDomain && (ns.code == 3105 || ns.code == 3106) {
                throw JXLAutoChangeTokenError.expired(freshTokenData: currentChangeTokenData())
            }
            throw error
        }
    }

    public func inspectInsertedAsset(
        localIdentifier: String,
        into stagingDirectory: URL
    ) async throws -> JXLAutoInspectedAsset? {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            return nil
        }
        guard asset.mediaType == .image else {
            return nil
        }
        if asset.sourceType.contains(.typeCloudShared) || asset.sourceType.contains(.typeiTunesSynced) {
            return nil
        }
        let subtypes = asset.mediaSubtypes
        let cameraSubtypeOnly = !subtypes.contains(.photoScreenshot)
            && (subtypes.contains(.photoPanorama) || subtypes.contains(.photoDepthEffect) || subtypes.contains(.spatialMedia))

        do {
            let exported = try await JXLPhotosService.exportAssetForArchive(asset: asset, into: stagingDirectory)
            return .loaded(
                picked: exported.picked,
                custody: exported.custody,
                mediaSubtypesRaw: subtypes.rawValue
            )
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            return .unreadable(hasCameraSubtypeOnly: cameraSubtypeOnly)
        }
    }

    public func assetExists(localIdentifier: String) async -> Bool {
        PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject != nil
    }

    public func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            throw JXLError(code: "JXL_INPUT", message: "Original asset is no longer in Photos.")
        }
        let scratch = FileManager.default.temporaryDirectory
            .appendingPathComponent("auto-check-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        return try await JXLPhotosService.inspectCurrentAssetCustody(asset: asset, into: scratch)
    }

    public func saveNewJPEGXLAsset(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata,
        removeLocation: Bool
    ) async throws -> String {
        try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: fileURL,
            preferredFilename: preferredFilename,
            metadata: metadata,
            removeLocation: removeLocation
        )
    }

    public func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            throw JXLError(code: "JXL_IO", message: "Saved JPEG XL asset could not be fetched from Photos.")
        }
        let scratch = FileManager.default.temporaryDirectory
            .appendingPathComponent("auto-verify-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: scratch, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: scratch) }
        let exported = try await JXLPhotosService.exportOriginalAssetResource(asset: asset, into: scratch)
        return try Data(contentsOf: exported.stagedFileURL)
    }

    public func deleteOriginalAssets(localIdentifiers: [String]) async throws {
        guard !localIdentifiers.isEmpty else { return }
        let assets = PHAsset.fetchAssets(withLocalIdentifiers: localIdentifiers, options: nil)
        guard assets.count > 0 else { return }
        try await PHPhotoLibrary.shared().performChanges {
            PHAssetChangeRequest.deleteAssets(assets)
        }
    }
}

// MARK: - Codable Persistence Records

private struct JXLAutoStoredCoordinate: Codable, Equatable, Sendable {
    let latitude: Double
    let longitude: Double
    let altitude: Double
    let horizontalAccuracy: Double
    let verticalAccuracy: Double
    let timestamp: Date

    init(_ location: CLLocation) {
        self.latitude = location.coordinate.latitude
        self.longitude = location.coordinate.longitude
        self.altitude = location.altitude
        self.horizontalAccuracy = location.horizontalAccuracy
        self.verticalAccuracy = location.verticalAccuracy
        self.timestamp = location.timestamp
    }

    func toLocation() -> CLLocation {
        CLLocation(
            coordinate: CLLocationCoordinate2D(latitude: latitude, longitude: longitude),
            altitude: altitude,
            horizontalAccuracy: horizontalAccuracy,
            verticalAccuracy: verticalAccuracy,
            timestamp: timestamp
        )
    }
}

private struct JXLAutoStoredMetadata: Codable, Equatable, Sendable {
    let localIdentifier: String?
    let originalFilename: String
    let uniformTypeIdentifier: String
    let creationDate: Date?
    let coordinate: JXLAutoStoredCoordinate?
    let isFavorite: Bool
    let albumLocalIdentifiers: [String]

    init(_ meta: JXLAssetMetadata) {
        self.localIdentifier = meta.localIdentifier
        self.originalFilename = meta.originalFilename
        self.uniformTypeIdentifier = meta.uniformTypeIdentifier
        self.creationDate = meta.creationDate
        self.coordinate = meta.location.map(JXLAutoStoredCoordinate.init)
        self.isFavorite = meta.isFavorite
        self.albumLocalIdentifiers = meta.albumLocalIdentifiers
    }

    func toMetadata() -> JXLAssetMetadata {
        JXLAssetMetadata(
            localIdentifier: localIdentifier,
            originalFilename: originalFilename,
            uniformTypeIdentifier: uniformTypeIdentifier,
            creationDate: creationDate,
            location: coordinate?.toLocation(),
            isFavorite: isFavorite,
            albumLocalIdentifiers: albumLocalIdentifiers
        )
    }
}

private struct JXLAutoStoredCustody: Codable, Equatable, Sendable {
    let mediaTypeIsImage: Bool
    let resourceRawKinds: [Int]
    let isLivePhoto: Bool
    let hasAdjustments: Bool
    let adjustmentFormatIdentifier: String?
    let modificationDateBitPattern: UInt64?
    let assetLocalIdentifier: String
    let checkedKindRaw: Int
    let uniformTypeIdentifier: String
    let originalFilename: String
    let pixelWidth: Int
    let pixelHeight: Int
    let byteCount: Int
    let sha256: String

    private static func encodeKind(_ kind: JXLArchiveResourceKind) -> Int {
        switch kind {
        case .photo: return 1
        case .fullSizePhoto: return 5
        case .alternatePhoto: return 4
        case .pairedVideo: return 9
        case .fullSizePairedVideo: return 10
        case .adjustmentData: return 7
        case .adjustmentBasePhoto: return 8
        case .adjustmentBaseVideo: return 12
        case .adjustmentBasePairedVideo: return 11
        case .video: return 2
        case .fullSizeVideo: return 6
        case .audio: return 3
        case .other(let raw): return raw
        }
    }

    private static func decodeKind(_ raw: Int) -> JXLArchiveResourceKind {
        if let phType = PHAssetResourceType(rawValue: raw) {
            return JXLArchiveResourceKind(photoKitType: phType)
        }
        return .other(raw)
    }

    init(_ custody: JXLArchiveAssetCustody) {
        self.mediaTypeIsImage = custody.mediaTypeIsImage
        self.resourceRawKinds = custody.resources.map(Self.encodeKind)
        self.isLivePhoto = custody.isLivePhoto
        self.hasAdjustments = custody.hasAdjustments
        self.adjustmentFormatIdentifier = custody.adjustmentFormatIdentifier
        self.modificationDateBitPattern = custody.modificationDate?.timeIntervalSinceReferenceDate.bitPattern
        self.assetLocalIdentifier = custody.checkedResource.assetLocalIdentifier
        self.checkedKindRaw = Self.encodeKind(custody.checkedResource.kind)
        self.uniformTypeIdentifier = custody.checkedResource.uniformTypeIdentifier
        self.originalFilename = custody.checkedResource.originalFilename
        self.pixelWidth = custody.checkedResource.pixelWidth
        self.pixelHeight = custody.checkedResource.pixelHeight
        self.byteCount = custody.checkedResource.byteCount
        self.sha256 = custody.checkedResource.sha256.lowercased()
    }

    func toCustody() -> JXLArchiveAssetCustody {
        let restoredDate = modificationDateBitPattern.map {
            Date(timeIntervalSinceReferenceDate: Double(bitPattern: $0))
        }
        let identity = JXLArchiveResourceIdentity(
            assetLocalIdentifier: assetLocalIdentifier,
            kind: Self.decodeKind(checkedKindRaw),
            uniformTypeIdentifier: uniformTypeIdentifier,
            originalFilename: originalFilename,
            pixelWidth: pixelWidth,
            pixelHeight: pixelHeight,
            byteCount: byteCount,
            sha256: sha256
        )
        return JXLArchiveAssetCustody(
            mediaTypeIsImage: mediaTypeIsImage,
            resources: resourceRawKinds.map(Self.decodeKind),
            isLivePhoto: isLivePhoto,
            hasAdjustments: hasAdjustments,
            adjustmentFormatIdentifier: adjustmentFormatIdentifier,
            modificationDate: restoredDate,
            checkedResource: identity
        )
    }

    func matchesLiveCustodyForDeletion(_ current: JXLArchiveAssetCustody) -> Bool {
        let exported = toCustody()
        guard exported.isQualifiedSingleUntouchedPhoto, current.isQualifiedSingleUntouchedPhoto else {
            return false
        }
        let lhs = exported.checkedResource
        let rhs = current.checkedResource
        guard lhs.assetLocalIdentifier == rhs.assetLocalIdentifier,
              lhs.kind == rhs.kind,
              lhs.byteCount == rhs.byteCount,
              lhs.sha256 == rhs.sha256 else {
            return false
        }
        if lhs.pixelWidth > 0 && rhs.pixelWidth > 0 && lhs.pixelWidth != rhs.pixelWidth {
            return false
        }
        if lhs.pixelHeight > 0 && rhs.pixelHeight > 0 && lhs.pixelHeight != rhs.pixelHeight {
            return false
        }
        return true
    }
}

private struct JXLAutoInflightEntry: Codable, Equatable, Sendable {
    let originalIdentifier: String
    let queueItemID: String
    let stagedFilePath: String
    let originalBytes: Int
    let originalSha256: String
    let metadata: JXLAutoStoredMetadata
    let custody: JXLAutoStoredCustody

    func withRebasedStagedPath(_ newPath: String) -> JXLAutoInflightEntry {
        guard newPath != stagedFilePath else { return self }
        return JXLAutoInflightEntry(
            originalIdentifier: originalIdentifier,
            queueItemID: queueItemID,
            stagedFilePath: newPath,
            originalBytes: originalBytes,
            originalSha256: originalSha256,
            metadata: metadata,
            custody: custody
        )
    }
}

public struct JXLPendingVerifiedDeletion: Codable, Equatable, Sendable {
    public let originalIdentifier: String
    public let replacementIdentifier: String
    fileprivate let exportedCustody: JXLAutoStoredCustody
}

private struct JXLAutoPersistedState: Codable, Equatable, Sendable {
    var changeTokenData: Data?
    var appSavedIdentifiers: Set<String> = []
    var processedIdentifiers: Set<String> = []
    var inflightEntries: [JXLAutoInflightEntry] = []
    var pendingDeletions: [JXLPendingVerifiedDeletion] = []
    var declinedDeletionIdentifiers: Set<String> = []
    var summary: JXLAutoConversionSummary = JXLAutoConversionSummary()
}

// MARK: - Coordinator

@MainActor
public final class JXLAutoPhotoConverter: ObservableObject {
    public static let shared = JXLAutoPhotoConverter()

    @Published public private(set) var summary: JXLAutoConversionSummary
    @Published public private(set) var pendingDeletionIdentifiers: [String]
    @Published public private(set) var deleteOfferCount: Int = 0
    @Published public private(set) var lastDeleteDeclined: Bool = false
    @Published public private(set) var lastFailureByOriginalID: [String: String] = [:]

    public var hasChangeToken: Bool {
        state.changeTokenData != nil
    }

    public var referencedStagedFilePaths: Set<String> {
        Set(state.inflightEntries.map(\.stagedFilePath))
    }

    public func failureReason(forOriginalIdentifier id: String) -> String? {
        lastFailureByOriginalID[id]
    }

    public let queue: JXLConversionQueue
    private let engine: JXLEngineProtocol
    private let photoBackend: JXLAutoPhotoLibraryBackend
    private let userDefaults: UserDefaults
    private let appSavedRegistry: JXLAutoAppSavedRegistry?
    private let requireNativeImageIODecode: Bool
    private let storageDirectory: URL
    private let stagingRootDirectory: URL
    private let stateFileURL: URL

    private var state: JXLAutoPersistedState
    private var isAppActive = false
    private var isScanning = false
    private var activeFinalizeTask: Task<Void, Never>?
    private var activeFinalizeID: UUID?
    private var finalizePassGeneration: UInt64 = 0
    private var isOfferingDeletion = false
    private var enableTransitionGeneration: UInt64 = 0

    public init(
        queue: JXLConversionQueue = .shared,
        engine: JXLEngineProtocol = JXLEngine.shared,
        photoBackend: JXLAutoPhotoLibraryBackend = LiveAutoPhotoLibraryBackend(),
        userDefaults: UserDefaults = .standard,
        storageDirectory: URL? = nil,
        appSavedRegistry: JXLAutoAppSavedRegistry? = .shared,
        requireNativeImageIODecode: Bool = true
    ) {
        self.queue = queue
        self.engine = engine
        self.photoBackend = photoBackend
        self.userDefaults = userDefaults
        self.appSavedRegistry = appSavedRegistry
        self.requireNativeImageIODecode = requireNativeImageIODecode

        let root: URL
        if let storageDirectory {
            root = storageDirectory
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            root = appSupport.appendingPathComponent("app.jpegxl.auto", isDirectory: true)
        }
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let durableStaging = root.appendingPathComponent("staging", isDirectory: true)
        try? FileManager.default.createDirectory(at: durableStaging, withIntermediateDirectories: true)
        JXLScopedFileAccess.normalizeDirectoryProtection(root)
        JXLScopedFileAccess.normalizeDirectoryProtection(durableStaging)
        self.storageDirectory = root
        self.stagingRootDirectory = durableStaging
        self.stateFileURL = root.appendingPathComponent("auto-state.json", isDirectory: false)

        if let data = try? Data(contentsOf: stateFileURL),
           var loaded = try? JSONDecoder().decode(JXLAutoPersistedState.self, from: data) {
            let sharedRoot = JXLSharedContainer.shared.queueDirectory
            loaded.inflightEntries = loaded.inflightEntries.map { entry in
                let rebased = JXLContainerPathRebaser.rebasePath(
                    entry.stagedFilePath,
                    storageDirectory: root,
                    sharedContainerRoot: sharedRoot
                )
                return entry.withRebasedStagedPath(rebased)
            }
            self.state = loaded
        } else {
            self.state = JXLAutoPersistedState()
        }
        self.summary = state.summary
        self.pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)

        let prevHook = queue.onQueueDidDrain
        queue.onQueueDidDrain = { [weak self] in
            if let prevHook {
                await prevHook()
            }
            guard let self else { return }
            await self.finalizeCompletedAutoItems()
            if self.isAppActive {
                await self.offerPendingDeletionIfEligible()
            }
        }
    }

    public func resetState() {
        enableTransitionGeneration &+= 1
        finalizePassGeneration = 0
        activeFinalizeTask?.cancel()
        activeFinalizeTask = nil
        activeFinalizeID = nil
        for entry in state.inflightEntries {
            queue.promoteSourceToDurableInputIfNeeded(id: entry.queueItemID)
        }
        state = JXLAutoPersistedState()
        summary = state.summary
        pendingDeletionIdentifiers = []
        deleteOfferCount = 0
        lastDeleteDeclined = false
        lastFailureByOriginalID = [:]
        try? FileManager.default.removeItem(at: stateFileURL)
        try? FileManager.default.removeItem(at: stagingRootDirectory)
        try? FileManager.default.createDirectory(at: stagingRootDirectory, withIntermediateDirectories: true)
    }

    public func recordAppSavedAsset(localIdentifier: String) {
        guard !localIdentifier.isEmpty else { return }
        state.appSavedIdentifiers.insert(localIdentifier)
        appSavedRegistry?.record(localIdentifier)
        persistState()
    }

    public static func encodeOptions(
        for kind: JXLAutoPictureKind,
        stagedURL: URL,
        preferences: JXLConverterPreferences
    ) -> JXLEncodeOptions {
        let isCarryableJPEG = JXLSignature.isJPEG(at: stagedURL)
            && !JXLImageAdmission.requiresColorManagedJPEGDecode(at: stagedURL)
        if isCarryableJPEG {
            return JXLEncodeOptions(
                fidelity: .exact,
                effort: preferences.effort,
                progressive: false,
                jpegMode: .preserveExactBytes,
                gainMapInContainer: true,
                maxBytes: nil,
                preserveMetadata: true,
                allowWebGPU: true,
                longerSide: nil,
                removeLocation: preferences.removeLocation,
                compareCarriedJPEG: false
            )
        }

        let isPNG = Self.hasPNGSignature(at: stagedURL)
        if kind == .screenshot || isPNG {
            return JXLEncodeOptions(
                fidelity: .exact,
                effort: preferences.effort,
                progressive: false,
                jpegMode: .preserveExactBytes,
                gainMapInContainer: true,
                maxBytes: nil,
                preserveMetadata: true,
                allowWebGPU: true,
                longerSide: nil,
                removeLocation: preferences.removeLocation,
                compareCarriedJPEG: false
            )
        }

        return preferences.makeEncodeOptions()
    }

    private static func hasPNGSignature(at url: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 8), head.count == 8 else { return false }
        return head.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    }

    private static func isAlreadyJPEGXLOrJXLDNG(at url: URL, uniformTypeIdentifier: String) -> Bool {
        if uniformTypeIdentifier == JXLUTType.jpegXL.identifier || JXLSignature.isValidJPEGXL(at: url) {
            return true
        }
        if JXLSignature.isDNG(at: url),
           let mapped = try? Data(contentsOf: url, options: .mappedIfSafe),
           JXLDNGConverter.isJXLEncodedDNG(mapped) {
            return true
        }
        return false
    }

    // MARK: - Settings Transitions & Lifecycle

    public func handleConvertNewPicturesChanged(isEnabled: Bool) async {
        enableTransitionGeneration &+= 1
        let generation = enableTransitionGeneration
        if isEnabled {
            let status = await ensureAuthorizationIfNeeded()
            guard generation == enableTransitionGeneration else { return }
            if status == .authorized || status == .limited {
                if state.changeTokenData == nil {
                    state.changeTokenData = photoBackend.currentChangeTokenData()
                    persistState()
                }
                queue.scheduleOvernightProcessingRequest()
            }
        } else {
            state.changeTokenData = nil
            persistState()
        }
    }

    public func handleDeleteVerifiedOriginalsChanged(isEnabled: Bool) async {
        guard isEnabled, isAppActive else { return }
        await offerPendingDeletionIfEligible()
    }

    public func onAppDidEnterBackground() {
        isAppActive = false
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        if prefs.convertNewPictures {
            queue.scheduleOvernightProcessingRequest()
        }
    }

    /// Runs each time the app opens (`scenePhase == .active`):
    /// 1. Immediately asks iOS (`PHAssetChangeRequest.deleteAssets`) to delete waiting verified originals when enabled.
    /// 2. Scans persistent changes since the saved token, enqueues new pictures onto `JXLConversionQueue.shared`,
    ///    saves and verifies finished outputs, and offers deletion for newly verified originals while active.
    public func onAppDidBecomeActive() async {
        isAppActive = true
        syncDeletedAssetsFromChangeTokenIfAvailable()
        await offerPendingDeletionIfEligible()
        await finalizeCompletedAutoItems()
        let finalizeGen = finalizePassGeneration
        let enqueued = await enqueueNewPicturesIfEnabled(autoStart: false)
        if queue.items.contains(where: { $0.state == .pending }) {
            queue.start()
        }
        if enqueued > 0 || queue.isRunning {
            await queue.waitUntilIdle()
            if finalizePassGeneration == finalizeGen {
                await finalizeCompletedAutoItems()
            }
        }
        if isAppActive {
            await offerPendingDeletionIfEligible()
        }
    }

    /// Runs during overnight `BGProcessingTask` while charging: converts, saves, and verifies new pictures,
    /// leaving verified originals in the persistent waiting list for the next foreground launch.
    public func runBackgroundPass() async {
        let finalizeGen = finalizePassGeneration
        _ = await enqueueNewPicturesIfEnabled(autoStart: false)
        if queue.items.contains(where: { $0.state == .pending }) {
            queue.start()
        }
        await queue.waitUntilIdle()
        if finalizePassGeneration == finalizeGen {
            await finalizeCompletedAutoItems()
        }
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        if prefs.convertNewPictures {
            queue.scheduleOvernightProcessingRequest()
        }
    }

    /// Runs from the `"Convert new pictures"` App Intent (`openAppWhenRun = false`) without opening the app.
    public func runShortcutPass() async -> (converted: Int, savedBytes: Int, skipped: Int, featureEnabled: Bool) {
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.convertNewPictures else {
            return (0, 0, 0, false)
        }
        let before = state.summary
        let finalizeGen = finalizePassGeneration
        _ = await enqueueNewPicturesIfEnabled(autoStart: false)
        if queue.items.contains(where: { $0.state == .pending }) {
            queue.start()
        }
        await queue.waitUntilIdle()
        if finalizePassGeneration == finalizeGen {
            await finalizeCompletedAutoItems()
        }
        let after = state.summary
        return (
            max(0, after.convertedCount - before.convertedCount),
            max(0, after.savedBytes - before.savedBytes),
            max(0, after.totalSkippedCount - before.totalSkippedCount),
            true
        )
    }

    // MARK: - Change Token Reading & Classification

    private func ensureAuthorizationIfNeeded() async -> PHAuthorizationStatus {
        let current = photoBackend.authorizationStatus()
        if current == .notDetermined {
            return await photoBackend.requestReadWriteAuthorization()
        }
        return current
    }

    private func syncDeletedAssetsFromChangeTokenIfAvailable() {
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard !prefs.convertNewPictures, let tokenData = state.changeTokenData else { return }
        if let batch = try? photoBackend.fetchChanges(since: tokenData) {
            state.changeTokenData = batch.newTokenData
            if !batch.deletedAssetIdentifiers.isEmpty {
                applyDeletedAssetIdentifiers(batch.deletedAssetIdentifiers)
            }
            persistState()
        }
    }

    private func applyDeletedAssetIdentifiers(_ deleted: Set<String>) {
        guard !deleted.isEmpty else { return }
        state.pendingDeletions.removeAll { entry in
            deleted.contains(entry.originalIdentifier) || deleted.contains(entry.replacementIdentifier)
        }
        state.declinedDeletionIdentifiers.subtract(deleted)
        pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
    }

    @discardableResult
    public func enqueueNewPicturesIfEnabled(autoStart: Bool) async -> Int {
        guard !isScanning else { return 0 }
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.convertsSavedPicturesAndScreenshots else { return 0 }

        let auth = photoBackend.authorizationStatus()
        guard auth == .authorized || auth == .limited else { return 0 }

        guard let tokenData = state.changeTokenData else {
            state.changeTokenData = photoBackend.currentChangeTokenData()
            persistState()
            return 0
        }

        isScanning = true
        defer { isScanning = false }

        let batch: JXLAutoPersistentChangeBatch
        do {
            batch = try photoBackend.fetchChanges(since: tokenData)
        } catch JXLAutoChangeTokenError.expired(let fresh) {
            state.changeTokenData = fresh ?? photoBackend.currentChangeTokenData()
            persistState()
            return 0
        } catch {
            return 0
        }

        state.changeTokenData = batch.newTokenData
        if !batch.deletedAssetIdentifiers.isEmpty {
            applyDeletedAssetIdentifiers(batch.deletedAssetIdentifiers)
        }
        persistState()

        let candidates = batch.insertedAssetIdentifiers.filter { id in
            !batch.deletedAssetIdentifiers.contains(id)
                && !state.appSavedIdentifiers.contains(id)
                && !(appSavedRegistry?.contains(id) ?? false)
                && !state.processedIdentifiers.contains(id)
                && !state.inflightEntries.contains(where: { $0.originalIdentifier == id })
        }
        guard !candidates.isEmpty else { return 0 }

        let stageDir = stagingRootDirectory
            .appendingPathComponent("app.jpegxl.auto-stage-\(UUID().uuidString.lowercased())", isDirectory: true)
        var createdStageDir = false
        var enqueuedCount = 0

        for assetID in candidates {
            if Task.isCancelled { break }
            // Re-check app-saved set in case an earlier item finished saving during this pass.
            if state.appSavedIdentifiers.contains(assetID) || (appSavedRegistry?.contains(assetID) ?? false) {
                state.processedIdentifiers.insert(assetID)
                continue
            }

            if !createdStageDir {
                try? FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)
                createdStageDir = true
            }

            let inspected: JXLAutoInspectedAsset?
            do {
                inspected = try await photoBackend.inspectInsertedAsset(localIdentifier: assetID, into: stageDir)
            } catch is CancellationError {
                break
            } catch {
                inspected = .unreadable(hasCameraSubtypeOnly: false)
            }

            guard let inspected else {
                state.processedIdentifiers.insert(assetID)
                continue
            }

            switch inspected {
            case .unreadable(let hasCameraSubtypeOnly):
                state.processedIdentifiers.insert(assetID)
                if !(hasCameraSubtypeOnly && !prefs.convertsCameraPhotos) {
                    recordSkip(.unreadable)
                }

            case .loaded(let picked, let custody, let subtypesRaw):
                let stagedURL = picked.stagedFileURL
                let subtypes = PHAssetMediaSubtype(rawValue: subtypesRaw)
                let isLive = custody.isLivePhoto
                    || subtypes.contains(.photoLive)
                    || custody.resources.contains(.pairedVideo)
                    || custody.resources.contains(.fullSizePairedVideo)
                    || custody.resources.contains(.adjustmentBasePairedVideo)

                if Self.isAlreadyJPEGXLOrJXLDNG(at: stagedURL, uniformTypeIdentifier: picked.metadata.uniformTypeIdentifier) {
                    try? FileManager.default.removeItem(at: stagedURL)
                    state.processedIdentifiers.insert(assetID)
                    recordSkip(.alreadyJPEGXL)
                    continue
                }

                if picked.byteCount <= 0 || !JXLSignature.hasRecognizedImageHeader(at: stagedURL) {
                    try? FileManager.default.removeItem(at: stagedURL)
                    state.processedIdentifiers.insert(assetID)
                    if !(subtypes.contains(.photoPanorama) && !prefs.convertsCameraPhotos) {
                        recordSkip(.unreadable)
                    }
                    continue
                }

                let signals = JXLPhotoAssetClassifier.extractSignals(
                    from: stagedURL,
                    mediaSubtypes: subtypes,
                    uniformTypeIdentifier: picked.metadata.uniformTypeIdentifier,
                    originalFilename: picked.metadata.originalFilename,
                    isLivePhoto: isLive
                )
                let kind = JXLPhotoAssetClassifier.classify(signals)

                if kind == .cameraPhoto && !prefs.convertsCameraPhotos {
                    try? FileManager.default.removeItem(at: stagedURL)
                    state.processedIdentifiers.insert(assetID)
                    continue
                }

                if isLive {
                    try? FileManager.default.removeItem(at: stagedURL)
                    state.processedIdentifiers.insert(assetID)
                    recordSkip(.livePhoto)
                    continue
                }

                let itemOpts = Self.encodeOptions(for: kind, stagedURL: stagedURL, preferences: prefs)
                let imported = JXLImportedFile(
                    originalFilename: picked.metadata.originalFilename,
                    stagedURL: stagedURL,
                    byteCount: picked.byteCount,
                    sha256: picked.sha256
                )
                let added = queue.enqueueFiles(
                    [imported],
                    options: itemOpts,
                    sourceAssetIdentifiers: [imported.id: assetID],
                    autoStart: autoStart
                )
                if let queueItem = added.first {
                    state.inflightEntries.removeAll { $0.originalIdentifier == assetID }
                    state.inflightEntries.append(
                        JXLAutoInflightEntry(
                            originalIdentifier: assetID,
                            queueItemID: queueItem.id,
                            stagedFilePath: stagedURL.path,
                            originalBytes: picked.byteCount,
                            originalSha256: picked.sha256,
                            metadata: JXLAutoStoredMetadata(picked.metadata),
                            custody: JXLAutoStoredCustody(custody)
                        )
                    )
                    state.processedIdentifiers.insert(assetID)
                    enqueuedCount += 1
                } else {
                    try? FileManager.default.removeItem(at: stagedURL)
                }
            }
        }

        if createdStageDir,
           let remaining = try? FileManager.default.contentsOfDirectory(atPath: stageDir.path),
           remaining.isEmpty {
            try? FileManager.default.removeItem(at: stageDir)
        }

        persistState()
        return enqueuedCount
    }

    private func recordSkip(_ reason: JXLAutoSkipReason) {
        switch reason {
        case .livePhoto:
            state.summary.skippedLivePhotoCount += 1
        case .alreadyJPEGXL:
            state.summary.skippedAlreadyJPEGXLCount += 1
        case .unreadable:
            state.summary.skippedUnreadableCount += 1
        }
        summary = state.summary
    }

    // MARK: - Post-Queue Save, Read-Back Verification & Pending Deletion

    private func hasFinalizableInflightEntry() -> Bool {
        for entry in state.inflightEntries {
            guard let item = queue.items.first(where: { $0.id == entry.queueItemID }) else {
                return true
            }
            switch item.state {
            case .pending, .running:
                continue
            case .completed, .failed, .canceled:
                return true
            }
        }
        return false
    }

    public func finalizeCompletedAutoItems() async {
        while let existing = activeFinalizeTask {
            await existing.value
        }
        finalizePassGeneration &+= 1
        guard hasFinalizableInflightEntry() else { return }

        let runID = UUID()
        let task = Task { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.activeFinalizeID == runID {
                    self.activeFinalizeTask = nil
                    self.activeFinalizeID = nil
                }
            }
            while !Task.isCancelled && self.hasFinalizableInflightEntry() {
                let shouldContinue = await self.performSingleFinalizePass()
                if !shouldContinue {
                    break
                }
            }
        }
        activeFinalizeID = runID
        activeFinalizeTask = task
        await task.value
    }

    private func retireInflightEntry(originalIdentifier: String) {
        let retiring = state.inflightEntries.filter { $0.originalIdentifier == originalIdentifier }
        state.inflightEntries.removeAll { $0.originalIdentifier == originalIdentifier }
        let sharedRoot = JXLSharedContainer.shared.queueDirectory
        let canonicalStagingRoot = stagingRootDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        for entry in retiring {
            queue.promoteSourceToDurableInputIfNeeded(id: entry.queueItemID)
            let resolved = JXLContainerPathRebaser.rebasePath(
                entry.stagedFilePath,
                storageDirectory: storageDirectory,
                sharedContainerRoot: sharedRoot
            )
            let fileURL = URL(fileURLWithPath: resolved).resolvingSymlinksInPath().standardizedFileURL
            let parentURL = fileURL.deletingLastPathComponent()
            if parentURL.deletingLastPathComponent().path == canonicalStagingRoot
                && parentURL.lastPathComponent.hasPrefix("app.jpegxl.auto-stage-") {
                try? FileManager.default.removeItem(at: fileURL)
                if let remaining = try? FileManager.default.contentsOfDirectory(atPath: parentURL.path),
                   remaining.isEmpty {
                    try? FileManager.default.removeItem(at: parentURL)
                }
            }
        }
    }

    private func performSingleFinalizePass() async -> Bool {
        let inflightSnapshot = state.inflightEntries
        var changed = false
        var interrupted = false

        for entry in inflightSnapshot {
            guard let item = queue.items.first(where: { $0.id == entry.queueItemID }) else {
                retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                changed = true
                continue
            }

            switch item.state {
            case .pending, .running:
                continue

            case .canceled:
                retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                changed = true

            case .failed:
                retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                lastFailureByOriginalID[entry.originalIdentifier] = item.errorMessage ?? "Queue conversion failed."
                recordSkip(.unreadable)
                changed = true

            case .completed:
                guard item.meetsTarget else {
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID[entry.originalIdentifier] = "Encoded output missed look target."
                    continue
                }
                let sharedRoot = JXLSharedContainer.shared.queueDirectory
                guard let resolvedOutPath = item.outputFilePath.map({
                    JXLContainerPathRebaser.rebasePath(
                        $0,
                        storageDirectory: queue.storageDirectoryURL,
                        sharedContainerRoot: sharedRoot
                    )
                }) else {
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID[entry.originalIdentifier] = "Encoded output file was missing or empty."
                    continue
                }
                let outputURL = URL(fileURLWithPath: resolvedOutPath)
                guard let outputSize = (try? outputURL.resourceValues(forKeys: [.fileSizeKey]).fileSize),
                      outputSize > 0 else {
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID[entry.originalIdentifier] = "Encoded output file was missing or empty."
                    continue
                }

                let resolvedSourcePath = JXLContainerPathRebaser.rebasePath(
                    entry.stagedFilePath,
                    storageDirectory: storageDirectory,
                    sharedContainerRoot: sharedRoot
                )
                let sourceURL = URL(fileURLWithPath: resolvedSourcePath)
                let metadata = entry.metadata.toMetadata()

                do {
                    try Task.checkCancellation()
                    // 1. Save new JPEG XL asset into Photos directly from the verified file on disk,
                    // reusing an already-saved replacement asset if a previous pass was interrupted mid-verification.
                    let newAssetID: String
                    if let existingSavedID = item.savedToPhotosAssetIdentifier,
                       !existingSavedID.isEmpty,
                       await photoBackend.assetExists(localIdentifier: existingSavedID) {
                        newAssetID = existingSavedID
                        recordAppSavedAsset(localIdentifier: existingSavedID)
                    } else {
                        let createdID = try await photoBackend.saveNewJPEGXLAsset(
                            fileURL: outputURL,
                            preferredFilename: metadata.originalFilename,
                            metadata: metadata,
                            removeLocation: item.options.removeLocation
                        )
                        recordAppSavedAsset(localIdentifier: createdID)
                        queue.markSavedToPhotos(id: item.id, assetIdentifier: createdID)
                        newAssetID = createdID
                    }

                    // 2. Read back stored bytes from Photos and check exact byte/SHA-256 identity.
                    let storedBytes = try await photoBackend.readStoredAssetBytes(localIdentifier: newAssetID)
                    let expectedSha = try item.outputSha256 ?? JXLDigest.sha256Hex(fileAt: outputURL)
                    let expectedCount = item.outputBytes ?? outputSize
                    guard storedBytes.count == expectedCount,
                          JXLDigest.sha256Hex(storedBytes) == expectedSha else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Stored PhotoKit bytes differed from encoded output.")
                    }

                    if requireNativeImageIODecode
                        && !item.isAnimatedItem
                        && !JXLDNGConverter.isJXLEncodedDNG(storedBytes) {
                        guard JXLSignature.canDecodeWithImageIO(storedBytes) else {
                            throw JXLError(code: "JXL_DECODE", message: "ImageIO could not decode stored JPEG XL.")
                        }
                    }

                    // 3. Verify decode + exact pixels / byte-for-byte JPEG restore / lossy look target floor.
                    let verified = try await engine.verifyConvertedOutput(
                        sourceURL: sourceURL,
                        encodedBytes: storedBytes,
                        options: item.options,
                        keptKind: item.keptKind,
                        achievedQuality: item.achievedQuality
                    )
                    guard verified else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Conversion output failed post-save verification.")
                    }

                    // 4. Verified complete: retire inflight entry, update library summary, and stage original for deletion.
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID.removeValue(forKey: entry.originalIdentifier)
                    state.summary.convertedCount += 1
                    state.summary.savedBytes += max(0, entry.originalBytes - storedBytes.count)
                    summary = state.summary

                    let custody = entry.custody.toCustody()
                    if custody.isQualifiedSingleUntouchedPhoto,
                       !state.pendingDeletions.contains(where: { $0.originalIdentifier == entry.originalIdentifier }) {
                        state.pendingDeletions.append(
                            JXLPendingVerifiedDeletion(
                                originalIdentifier: entry.originalIdentifier,
                                replacementIdentifier: newAssetID,
                                exportedCustody: entry.custody
                            )
                        )
                        pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
                    }
                } catch is CancellationError {
                    // Preserve inflight entry on disk so the next foreground or background pass finishes verification.
                    interrupted = true
                    break
                } catch {
                    // Verification or save failed permanently: original stays untouched and never enters pendingDeletions.
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID[entry.originalIdentifier] = JXLUserErrorFormatter.plainMessage(for: error)
                    continue
                }
            }
        }

        if changed {
            persistState()
        }
        return changed && !interrupted
    }

    // MARK: - Immediate Native Deletion Offer on App Open

    public func offerPendingDeletionIfEligible() async {
        guard isAppActive, !isOfferingDeletion else { return }
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.deleteVerifiedOriginals else { return }
        guard !state.pendingDeletions.isEmpty else { return }

        // Prune originals already removed/edited or whose replacement `.jxl` was removed.
        var stillValid: [JXLPendingVerifiedDeletion] = []
        stillValid.reserveCapacity(state.pendingDeletions.count)
        for pending in state.pendingDeletions {
            let replacementPresent = await photoBackend.assetExists(localIdentifier: pending.replacementIdentifier)
            let originalPresent = await photoBackend.assetExists(localIdentifier: pending.originalIdentifier)
            guard replacementPresent, originalPresent else { continue }
            guard let currentCustody = try? await photoBackend.currentCustody(localIdentifier: pending.originalIdentifier),
                  pending.exportedCustody.matchesLiveCustodyForDeletion(currentCustody) else {
                continue
            }
            stillValid.append(pending)
        }

        if stillValid != state.pendingDeletions {
            state.pendingDeletions = stillValid
            let validSet = Set(stillValid.map(\.originalIdentifier))
            state.declinedDeletionIdentifiers.formIntersection(validSet)
            pendingDeletionIdentifiers = stillValid.map(\.originalIdentifier)
            persistState()
        }

        let waitingIDs = state.pendingDeletions.map(\.originalIdentifier)
        let waitingSet = Set(waitingIDs)
        state.declinedDeletionIdentifiers.formIntersection(waitingSet)
        guard !waitingIDs.isEmpty else { return }

        // Ask again after a decline ONLY when at least one new verified original is waiting.
        let newSinceDecline = waitingSet.subtracting(state.declinedDeletionIdentifiers)
        guard !newSinceDecline.isEmpty else { return }

        isOfferingDeletion = true
        defer { isOfferingDeletion = false }
        deleteOfferCount += 1

        do {
            try await photoBackend.deleteOriginalAssets(localIdentifiers: waitingIDs)
            state.pendingDeletions.removeAll { waitingSet.contains($0.originalIdentifier) }
            state.declinedDeletionIdentifiers.subtract(waitingSet)
            pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
            lastDeleteDeclined = false
            persistState()
        } catch {
            // User declined iOS's deletion confirmation: keep originals and remember this set so we do not
            // prompt again until a new verified original arrives.
            state.declinedDeletionIdentifiers = waitingSet
            pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
            lastDeleteDeclined = true
            persistState()
        }
    }

    private func persistState() {
        objectWillChange.send()
        do {
            try FileManager.default.createDirectory(at: storageDirectory, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(state)
            try data.write(to: stateFileURL, options: .atomic)
        } catch {
            // Best-effort atomic state persistence
        }
    }
}
