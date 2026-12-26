// SPDX-License-Identifier: MIT
import CoreGraphics
import CoreLocation
import Foundation
import ImageIO
import Observation
import Photos
import Synchronization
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
    public var skippedNoSmallerCount: Int
    public var keptOriginalCount: Int
    public var keptChangedCount: Int

    public init(
        convertedCount: Int = 0,
        savedBytes: Int = 0,
        skippedLivePhotoCount: Int = 0,
        skippedAlreadyJPEGXLCount: Int = 0,
        skippedUnreadableCount: Int = 0,
        skippedNoSmallerCount: Int = 0,
        keptOriginalCount: Int = 0,
        keptChangedCount: Int = 0
    ) {
        self.convertedCount = convertedCount
        self.savedBytes = savedBytes
        self.skippedLivePhotoCount = skippedLivePhotoCount
        self.skippedAlreadyJPEGXLCount = skippedAlreadyJPEGXLCount
        self.skippedUnreadableCount = skippedUnreadableCount
        self.skippedNoSmallerCount = skippedNoSmallerCount
        self.keptOriginalCount = keptOriginalCount
        self.keptChangedCount = keptChangedCount
    }

    public init(from decoder: any Decoder) throws {
        let saved = try decoder.container(keyedBy: CodingKeys.self)
        convertedCount = try saved.decode(Int.self, forKey: .convertedCount)
        savedBytes = try saved.decode(Int.self, forKey: .savedBytes)
        skippedLivePhotoCount = try saved.decode(Int.self, forKey: .skippedLivePhotoCount)
        skippedAlreadyJPEGXLCount = try saved.decode(Int.self, forKey: .skippedAlreadyJPEGXLCount)
        skippedUnreadableCount = try saved.decode(Int.self, forKey: .skippedUnreadableCount)
        skippedNoSmallerCount = try saved.decodeIfPresent(Int.self, forKey: .skippedNoSmallerCount) ?? 0
        keptOriginalCount = try saved.decodeIfPresent(Int.self, forKey: .keptOriginalCount) ?? 0
        keptChangedCount = try saved.decodeIfPresent(Int.self, forKey: .keptChangedCount) ?? 0
    }

    public var totalSkippedCount: Int {
        skippedLivePhotoCount + skippedAlreadyJPEGXLCount + skippedUnreadableCount + skippedNoSmallerCount
    }

    public var hasActivity: Bool {
        convertedCount > 0 || totalSkippedCount > 0
    }

    public func briefLine(deletesOriginals: Bool) -> String? {
        let count = keptOriginalCount + keptChangedCount
        let kept: String? = !deletesOriginals || count == 0 ? nil : keptChangedCount == 0
            ? String(localized: "\(count) originals kept.")
            : String(localized: "\(count) originals kept, \(keptChangedCount) changed in Photos.")
        let lines = [skippedSummaryLine, kept].compactMap { $0 }
        return lines.isEmpty ? nil : lines.joined(separator: " ")
    }

    public var skippedSummaryLine: String? {
        guard totalSkippedCount > 0 else { return nil }
        var parts: [String] = []
        if skippedLivePhotoCount > 0 {
            parts.append(String(localized: "\(skippedLivePhotoCount) Live Photos"))
        }
        if skippedAlreadyJPEGXLCount > 0 {
            parts.append(String(localized: "\(skippedAlreadyJPEGXLCount) already JPEG XL"))
        }
        if skippedUnreadableCount > 0 {
            parts.append(String(localized: "\(skippedUnreadableCount) unreadable"))
        }
        if skippedNoSmallerCount > 0 {
            parts.append(String(localized: "\(skippedNoSmallerCount) no smaller"))
        }
        return String(localized: "Left as is: \(parts.joined(separator: ", ")).")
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

    public static func depthOrSpatialQualificationFailureReason(_ mediaSubtypes: PHAssetMediaSubtype) -> String? {
        if mediaSubtypes.contains(.photoDepthEffect) {
            return "portrait-photo"
        }
        if mediaSubtypes.contains(.spatialMedia) {
            return "spatial-photo"
        }
        return nil
    }

    public static func hasDepthOrSpatialSubtype(_ mediaSubtypes: PHAssetMediaSubtype) -> Bool {
        depthOrSpatialQualificationFailureReason(mediaSubtypes) != nil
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
            || hasDepthOrSpatialSubtype(mediaSubtypes)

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

public final class JXLAutoAppSavedRegistry: Sendable {
    public static let shared = JXLAutoAppSavedRegistry()

    private struct State {
        var identifiers: Set<String> = []
        var unread = false
    }

    private let fileURL: URL
    private let state: Mutex<State>

    public init(storageURL: URL? = nil) {
        let resolvedURL: URL
        if let storageURL {
            resolvedURL = storageURL
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            let dir = appSupport.appendingPathComponent("app.jpegxl.auto", isDirectory: true)
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            JXLScopedFileAccess.normalizeDirectoryProtection(dir)
            resolvedURL = dir.appendingPathComponent("app-saved-assets.json", isDirectory: false)
        }
        self.fileURL = resolvedURL
        if FileManager.default.fileExists(atPath: resolvedURL.path) {
            JXLScopedFileAccess.normalizeStagedFile(resolvedURL)
        }
        self.state = Mutex(Self.read(from: resolvedURL))
    }

    private static func read(from url: URL) -> State {
        guard FileManager.default.fileExists(atPath: url.path) else { return State() }
        do {
            return State(identifiers: Set(try JSONDecoder().decode([String].self, from: Data(contentsOf: url))))
        } catch {
            Log.io.dropped("read auto seen identifiers", error)
            return State(unread: JXLScopedFileAccess.isTransientReadUnavailableError(error))
        }
    }

    private static func readIfOwed(_ current: inout State, from url: URL) {
        guard current.unread else { return }
        let now = read(from: url)
        current = State(identifiers: current.identifiers.union(now.identifiers), unread: now.unread)
    }

    public func record(_ localIdentifier: String) {
        guard !localIdentifier.isEmpty else { return }
        let snapshot: [String]? = state.withLock { current in
            let inserted = current.identifiers.insert(localIdentifier).inserted
            Self.readIfOwed(&current, from: fileURL)
            return inserted && !current.unread ? Array(current.identifiers) : nil
        }
        if let snapshot, let data = Log.io.catching("encode auto seen identifiers", { try JSONEncoder().encode(snapshot) }) {
            let parent = fileURL.deletingLastPathComponent()
            try? FileManager.default.createDirectory(
                at: parent,
                withIntermediateDirectories: true
            )
            JXLScopedFileAccess.normalizeDirectoryProtection(parent)
            Log.io.catching("write auto seen identifiers", { try data.write(to: fileURL, options: .atomic) })
            JXLScopedFileAccess.normalizeStagedFile(fileURL)
        }
    }

    public func contains(_ localIdentifier: String) -> Bool {
        state.withLock { current in
            Self.readIfOwed(&current, from: fileURL)
            return current.identifiers.contains(localIdentifier)
        }
    }

    public func reset() {
        state.withLock { $0 = State() }
        try? FileManager.default.removeItem(at: fileURL)
    }
}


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
        removeLocation: Bool,
        movie: URL?
    ) async throws -> String
    func movie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)?
    func readStoredAssetBytes(localIdentifier: String) async throws -> Data
    func ownPicture(localIdentifier: String) async -> UIImage?
    func carryLibraryChanges(_ pairs: [(original: String, replacement: String)], withPlace: Bool) async throws
    func deleteOriginalAssets(_ pairs: [(original: String, replacement: String, changed: Date?)]) async throws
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
        return Log.io.catching("archive photo change token", { try NSKeyedArchiver.archivedData(withRootObject: token, requiringSecureCoding: true) })
    }

    public func fetchChanges(since tokenData: Data) throws -> JXLAutoPersistentChangeBatch {
        guard let token = Log.io.catchingOptional("unarchive photo change token", { try NSKeyedUnarchiver.unarchivedObject(ofClass: PHPersistentChangeToken.self, from: tokenData) }) else {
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

            let encodedToken = Log.io.catching("archive latest change token", { try NSKeyedArchiver.archivedData(withRootObject: latestToken, requiringSecureCoding: true) })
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
            && (subtypes.contains(.photoPanorama) || JXLPhotoAssetClassifier.hasDepthOrSpatialSubtype(subtypes))

        do {
            let exported = try await JXLPhotosService.exportAssetForArchive(asset: asset, into: stagingDirectory)
            return .loaded(
                picked: exported.picked,
                custody: exported.custody,
                mediaSubtypesRaw: subtypes.rawValue
            )
        } catch is CancellationError {
            throw CancellationError()
        } catch let error as JXLError where error.passesWithTime {
            throw error
        } catch {
            return .unreadable(hasCameraSubtypeOnly: cameraSubtypeOnly)
        }
    }

    public func assetExists(localIdentifier: String) async -> Bool {
        PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject != nil
    }

    public func currentCustody(localIdentifier: String) async throws -> JXLArchiveAssetCustody {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else {
            throw JXLError(code: "JXL_INPUT", plain: "Original asset is no longer in Photos.")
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
        removeLocation: Bool,
        movie: URL?
    ) async throws -> String {
        try await JXLPhotosService.saveJPEGXLFileToPhotoLibrary(
            fileURL: fileURL,
            preferredFilename: preferredFilename,
            metadata: metadata,
            removeLocation: removeLocation,
            movie: movie
        )
    }

    public func movie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)? {
        try await JXLPhotosService.exportMovie(of: localIdentifier, into: directory)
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

    public func ownPicture(localIdentifier: String) async -> UIImage? {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject else { return nil }
        let options = PHImageRequestOptions()
        options.deliveryMode = .highQualityFormat
        options.resizeMode = .fast
        return await withCheckedContinuation { (continuation: CheckedContinuation<UIImage?, Never>) in
            let gate = JXLContinuationGate(continuation, onAbandoned: { $0.resume(returning: nil) })
            PHImageManager.default().requestImage(
                for: asset, targetSize: CGSize(width: 256, height: 256), contentMode: .aspectFit, options: options
            ) { @Sendable image, info in
                if info?[PHImageResultIsDegradedKey] as? Bool != true { gate.resume(returning: image) }
            }
        }
    }

    public func carryLibraryChanges(_ pairs: [(original: String, replacement: String)], withPlace: Bool) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            func asset(_ identifier: String) -> PHAsset? {
                PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil).firstObject
            }
            for pair in pairs {
                guard let original = asset(pair.original), let replacement = asset(pair.replacement) else { continue }
                let isMoved = withPlace && original.location.map { place in
                    replacement.location.map { $0.distance(from: place) > 1 } ?? true
                } ?? false
                let isDated = original.creationDate != nil && original.creationDate != replacement.creationDate
                if isMoved || isDated || original.isFavorite != replacement.isFavorite {
                    let change = PHAssetChangeRequest(for: replacement)
                    change.isFavorite = original.isFavorite
                    if isDated { change.creationDate = original.creationDate }
                    if isMoved { change.location = original.location }
                }
                let albums = Set(JXLPhotosService.fetchContainingUserAlbumIdentifiers(for: original))
                    .subtracting(JXLPhotosService.fetchContainingUserAlbumIdentifiers(for: replacement))
                PHAssetCollection.fetchAssetCollections(withLocalIdentifiers: Array(albums), options: nil).enumerateObjects { album, _, _ in
                    PHAssetCollectionChangeRequest(for: album)?.addAssets([replacement] as NSArray)
                }
            }
        }
    }

    public func deleteOriginalAssets(_ pairs: [(original: String, replacement: String, changed: Date?)]) async throws {
        try await PHPhotoLibrary.shared().performChanges {
            func asset(_ identifier: String) -> PHAsset? {
                PHAsset.fetchAssets(withLocalIdentifiers: [identifier], options: nil).firstObject
            }
            let assetsToDelete = pairs.compactMap { pair -> PHAsset? in
                guard let original = asset(pair.original), original.modificationDate == pair.changed, asset(pair.replacement) != nil else { return nil }
                return original
            } as NSArray
            if assetsToDelete.count > 0 { PHAssetChangeRequest.deleteAssets(assetsToDelete) }
        }
    }
}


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
    let mediaSubtypesRaw: UInt?
    let resourceRawKinds: [Int]
    let isLivePhoto: Bool
    let hasAdjustments: Bool
    let adjustmentFormatIdentifier: String?
    let modificationDateBitPattern: UInt64?
    let isBurst: Bool?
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
        self.mediaSubtypesRaw = custody.mediaSubtypesRaw
        self.resourceRawKinds = custody.resources.map(Self.encodeKind)
        self.isLivePhoto = custody.isLivePhoto
        self.hasAdjustments = custody.hasAdjustments
        self.adjustmentFormatIdentifier = custody.adjustmentFormatIdentifier
        self.isBurst = custody.isBurst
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
            mediaSubtypes: PHAssetMediaSubtype(rawValue: mediaSubtypesRaw ?? 0),
            resources: resourceRawKinds.map(Self.decodeKind),
            isLivePhoto: isLivePhoto,
            hasAdjustments: hasAdjustments,
            adjustmentFormatIdentifier: adjustmentFormatIdentifier,
            modificationDate: restoredDate,
            isBurst: isBurst ?? false,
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
              lhs.sha256 == rhs.sha256,
              exported.modificationDate == current.modificationDate else {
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
    var waitingIdentifiers: [String] = []
    var inflightEntries: [JXLAutoInflightEntry] = []
    var pendingDeletions: [JXLPendingVerifiedDeletion] = []
    var declinedDeletionIdentifiers: Set<String> = []
    var summary: JXLAutoConversionSummary = JXLAutoConversionSummary()
}


@MainActor
@Observable
public final class JXLAutoPhotoConverter {
    public static let shared = JXLAutoPhotoConverter()

    public private(set) var summary: JXLAutoConversionSummary
    public private(set) var pendingDeletionIdentifiers: [String]
    public private(set) var deleteOfferCount: Int = 0
    public private(set) var lastDeleteDeclined: Bool = false
    public private(set) var lastFailureByOriginalID: [String: String] = [:]

    public var hasChangeToken: Bool {
        state.changeTokenData != nil
    }

    public var hasPhotoLibraryAccess: Bool {
        let status = photoBackend.authorizationStatus()
        return status == .authorized || status == .limited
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
    @ObservationIgnored private var stateUnread = false
    @ObservationIgnored private var putOffThisPass = Set<String>()
    @ObservationIgnored private var isAppActive = false
    @ObservationIgnored private var isScanning = false
    @ObservationIgnored private var activeFinalizeTask: Task<Void, Never>?
    @ObservationIgnored private var activeFinalizeID: UUID?
    @ObservationIgnored private var finalizePassGeneration: UInt64 = 0
    @ObservationIgnored private var isOfferingDeletion = false
    @ObservationIgnored private var enableTransitionGeneration: UInt64 = 0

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
        var excludedRoot = root
        var rootValues = URLResourceValues()
        rootValues.isExcludedFromBackup = true
        Log.io.catching("exclude staging from backup", { try excludedRoot.setResourceValues(rootValues) })
        var durableStaging = root.appendingPathComponent("staging", isDirectory: true)
        try? FileManager.default.createDirectory(at: durableStaging, withIntermediateDirectories: true)
        var stagingValues = URLResourceValues()
        stagingValues.isExcludedFromBackup = true
        Log.io.catching("exclude staging from backup", { try durableStaging.setResourceValues(stagingValues) })
        JXLScopedFileAccess.normalizeDirectoryProtection(root)
        JXLScopedFileAccess.normalizeDirectoryProtection(durableStaging)
        self.storageDirectory = root
        self.stagingRootDirectory = durableStaging
        let stateURL = root.appendingPathComponent("auto-state.json", isDirectory: false)
        self.stateFileURL = stateURL

        let loaded = Self.loadState(from: stateURL, storageDirectory: root)
        let initialState = loaded ?? JXLAutoPersistedState()
        self.state = initialState
        self.summary = initialState.summary
        self.pendingDeletionIdentifiers = initialState.pendingDeletions.map(\.originalIdentifier)
        self.stateUnread = loaded == nil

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

    private static func loadState(from url: URL, storageDirectory: URL) -> JXLAutoPersistedState? {
        guard FileManager.default.fileExists(atPath: url.path) else { return JXLAutoPersistedState() }
        do {
            var loaded = try JSONDecoder().decode(JXLAutoPersistedState.self, from: Data(contentsOf: url))
            let sharedRoot = JXLSharedContainer.shared.queueDirectory
            loaded.inflightEntries = loaded.inflightEntries.map { entry in
                entry.withRebasedStagedPath(JXLContainerPathRebaser.rebasePath(
                    entry.stagedFilePath,
                    storageDirectory: storageDirectory,
                    sharedContainerRoot: sharedRoot
                ))
            }
            return loaded
        } catch {
            Log.io.dropped("read auto converter state", error)
            return JXLScopedFileAccess.isTransientReadUnavailableError(error) ? nil : JXLAutoPersistedState()
        }
    }

    private func readStateIfOwed() {
        guard stateUnread, let loaded = Self.loadState(from: stateFileURL, storageDirectory: storageDirectory) else { return }
        stateUnread = false
        state = loaded
        summary = loaded.summary
        pendingDeletionIdentifiers = loaded.pendingDeletions.map(\.originalIdentifier)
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
        stateUnread = false
        summary = state.summary
        pendingDeletionIdentifiers = []
        deleteOfferCount = 0
        lastDeleteDeclined = false
        lastFailureByOriginalID = [:]
        try? FileManager.default.removeItem(at: stateFileURL)
        try? FileManager.default.removeItem(at: stagingRootDirectory)
        try? FileManager.default.createDirectory(at: stagingRootDirectory, withIntermediateDirectories: true)
        var resetStaging = stagingRootDirectory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        Log.io.catching("exclude staging from backup", { try resetStaging.setResourceValues(values) })
        JXLScopedFileAccess.normalizeDirectoryProtection(stagingRootDirectory)
    }

    public func recordAppSavedAsset(localIdentifier: String) {
        guard !localIdentifier.isEmpty else { return }
        state.appSavedIdentifiers.insert(localIdentifier)
        appSavedRegistry?.record(localIdentifier)
        persistState()
    }

    public nonisolated static func encodeOptions(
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

        let isPNG = JXLSignature.isPNG(at: stagedURL)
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

        var options = preferences.makeEncodeOptions()
        options.longerSide = nil
        options.maxBytes = nil
        return options
    }

    private nonisolated static func isAlreadyJPEGXLOrJXLDNG(at url: URL, uniformTypeIdentifier: String) -> Bool {
        if uniformTypeIdentifier == JXLUTType.jpegXL.identifier || JXLSignature.isValidJPEGXL(at: url) {
            return true
        }
        if JXLSignature.isDNG(at: url),
           let mapped = Log.io.catching("map DNG candidate", { try Data(contentsOf: url, options: .mappedIfSafe) }),
           JXLDNGConverter.isJXLEncodedDNG(mapped) {
            return true
        }
        return false
    }


    public func handleConvertNewPicturesChanged(isEnabled: Bool) async {
        enableTransitionGeneration &+= 1
        let generation = enableTransitionGeneration
        readStateIfOwed()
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
            state.waitingIdentifiers = []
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

    public func onAppDidBecomeActive() async {
        isAppActive = true
        readStateIfOwed()
        await syncDeletedAssetsFromChangeTokenIfAvailable()
        await offerPendingDeletionIfEligible()
        await finalizeCompletedAutoItems()
        await convertNewPictures()
        if isAppActive {
            await offerPendingDeletionIfEligible()
        }
    }

    public func runBackgroundPass() async {
        readStateIfOwed()
        await convertNewPictures()
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        if prefs.convertNewPictures {
            queue.scheduleOvernightProcessingRequest()
        }
    }

    public func runShortcutPass() async -> (converted: Int, savedBytes: Int, skipped: Int, featureEnabled: Bool) {
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.convertNewPictures else {
            return (0, 0, 0, false)
        }
        readStateIfOwed()
        let before = state.summary
        queue.clearBackgroundExpiryPause()
        await convertNewPictures()
        let after = state.summary
        return (
            max(0, after.convertedCount - before.convertedCount),
            max(0, after.savedBytes - before.savedBytes),
            max(0, after.totalSkippedCount - before.totalSkippedCount),
            true
        )
    }

    private func convertNewPictures() async {
        putOffThisPass = []
        var enqueued = await enqueueNewPicturesIfEnabled(autoStart: false)
        while true {
            let finalizeGen = finalizePassGeneration
            if queue.items.contains(where: { $0.state == .pending }) {
                queue.start()
            }
            if enqueued > 0 || queue.isRunning {
                await queue.waitUntilIdle()
            }
            if finalizePassGeneration == finalizeGen {
                await finalizeCompletedAutoItems()
            }
            guard enqueued > 0, !queue.items.contains(where: { $0.state == .pending }) else { return }
            enqueued = await enqueueWaitingPictures(autoStart: false)
            guard enqueued > 0 else { return }
        }
    }


    private func ensureAuthorizationIfNeeded() async -> PHAuthorizationStatus {
        let current = photoBackend.authorizationStatus()
        if current == .notDetermined {
            return await photoBackend.requestReadWriteAuthorization()
        }
        return current
    }

    private func syncDeletedAssetsFromChangeTokenIfAvailable() async {
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard !prefs.convertNewPictures, let tokenData = state.changeTokenData else { return }
        let backend = photoBackend
        if let batch = await Log.engine.catchingAsync("fetch photo library changes", { try await Task.detached(priority: .utility, operation: {
            try backend.fetchChanges(since: tokenData)
        }).value }) {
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
        state.waitingIdentifiers.removeAll { deleted.contains($0) }
        state.declinedDeletionIdentifiers.subtract(deleted)
        pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
    }

    @discardableResult
    public func enqueueNewPicturesIfEnabled(autoStart: Bool) async -> Int {
        guard !isScanning, !stateUnread else { return 0 }
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.convertsSavedPicturesAndScreenshots, hasPhotoLibraryAccess else { return 0 }

        guard let tokenData = state.changeTokenData else {
            state.changeTokenData = photoBackend.currentChangeTokenData()
            persistState()
            return 0
        }

        isScanning = true
        do {
            let backend = photoBackend
            let batch = try await Task.detached(priority: .utility) {
                try backend.fetchChanges(since: tokenData)
            }.value
            state.changeTokenData = batch.newTokenData
            if !batch.deletedAssetIdentifiers.isEmpty {
                applyDeletedAssetIdentifiers(batch.deletedAssetIdentifiers)
            }
            let known = Set(state.waitingIdentifiers).union(state.inflightEntries.map(\.originalIdentifier))
            state.waitingIdentifiers += batch.insertedAssetIdentifiers.filter { id in
                !batch.deletedAssetIdentifiers.contains(id)
                    && !known.contains(id)
                    && !state.processedIdentifiers.contains(id)
                    && !wasSavedByThisApp(id)
            }
            persistState()
        } catch JXLAutoChangeTokenError.expired(let fresh) {
            state.changeTokenData = fresh ?? photoBackend.currentChangeTokenData()
            persistState()
        } catch {
            Log.engine.dropped("fetch photo library changes", error)
        }
        isScanning = false
        return await enqueueWaitingPictures(autoStart: autoStart)
    }

    private func wasSavedByThisApp(_ id: String) -> Bool {
        state.appSavedIdentifiers.contains(id) || (appSavedRegistry?.contains(id) ?? false)
    }

    private func settle(_ assetID: String) {
        state.waitingIdentifiers.removeAll { $0 == assetID }
        state.processedIdentifiers.insert(assetID)
    }

    private enum Examined: Sendable {
        case alreadyJPEGXL
        case unreadable
        case notWanted
        case livePhoto
        case convert(JXLEncodeOptions)
    }

    nonisolated static func isHDRByItsCurve(_ file: URL) -> Bool {
        guard let source = CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary),
              let space = CGImageSourceCreateImageAtIndex(source, CGImageSourceGetPrimaryImageIndex(source), [kCGImageSourceShouldCache: false] as CFDictionary)?.colorSpace else { return false }
        return CGColorSpaceUsesITUR_2100TF(space)
    }

    private nonisolated static func examine(
        picked: JXLPickedPhoto,
        custody: JXLArchiveAssetCustody,
        subtypes: PHAssetMediaSubtype,
        prefs: JXLConverterPreferences
    ) -> Examined {
        let stagedURL = picked.stagedFileURL
        if isAlreadyJPEGXLOrJXLDNG(at: stagedURL, uniformTypeIdentifier: picked.metadata.uniformTypeIdentifier) {
            return .alreadyJPEGXL
        }
        if picked.byteCount <= 0 || !JXLSignature.hasRecognizedImageHeader(at: stagedURL) {
            return subtypes.contains(.photoPanorama) && !prefs.convertsCameraPhotos ? .notWanted : .unreadable
        }
        if isHDRByItsCurve(stagedURL) { return .notWanted }
        let isLive = custody.isMoving || subtypes.contains(.photoLive)
        let kind = JXLPhotoAssetClassifier.classify(JXLPhotoAssetClassifier.extractSignals(
            from: stagedURL,
            mediaSubtypes: subtypes,
            uniformTypeIdentifier: picked.metadata.uniformTypeIdentifier,
            originalFilename: picked.metadata.originalFilename,
            isLivePhoto: isLive
        ))
        if kind == .cameraPhoto && !prefs.convertsCameraPhotos { return .notWanted }
        if isLive && (!custody.isUntouchedLivePhoto || prefs.removeLocation) { return .livePhoto }
        return .convert(encodeOptions(for: kind, stagedURL: stagedURL, preferences: prefs))
    }

    static let picturesPerBatch = 24

    private func enqueueWaitingPictures(autoStart: Bool) async -> Int {
        guard !isScanning else { return 0 }
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.convertsSavedPicturesAndScreenshots, hasPhotoLibraryAccess else { return 0 }
        let candidates = state.waitingIdentifiers.filter { !putOffThisPass.contains($0) }
        guard !candidates.isEmpty else { return 0 }

        isScanning = true
        defer { isScanning = false }

        let stageDir = stagingRootDirectory
            .appendingPathComponent("app.jpegxl.auto-stage-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)
        var enqueuedCount = 0

        for assetID in candidates {
            if Task.isCancelled || enqueuedCount >= Self.picturesPerBatch { break }
            guard state.waitingIdentifiers.contains(assetID) else { continue }
            if wasSavedByThisApp(assetID) {
                settle(assetID)
                continue
            }

            let inspected: JXLAutoInspectedAsset?
            do {
                inspected = try await photoBackend.inspectInsertedAsset(localIdentifier: assetID, into: stageDir)
            } catch is CancellationError {
                break
            } catch let error as JXLError where error.passesWithTime {
                putOffThisPass.insert(assetID)
                if error.errorCode == .diskFull { break }
                continue
            } catch {
                inspected = .unreadable(hasCameraSubtypeOnly: false)
            }

            switch inspected {
            case nil:
                settle(assetID)

            case .unreadable(let hasCameraSubtypeOnly):
                settle(assetID)
                if !(hasCameraSubtypeOnly && !prefs.convertsCameraPhotos) {
                    recordSkip(.unreadable)
                }

            case .loaded(let picked, let custody, let subtypesRaw):
                let prefsNow = JXLConverterPreferences.load(from: userDefaults)
                let examined = await Task.detached(priority: .utility) {
                    Self.examine(
                        picked: picked,
                        custody: custody,
                        subtypes: PHAssetMediaSubtype(rawValue: subtypesRaw),
                        prefs: prefsNow
                    )
                }.value
                guard state.waitingIdentifiers.contains(assetID) else {
                    try? FileManager.default.removeItem(at: picked.stagedFileURL)
                    continue
                }
                settle(assetID)
                guard case .convert(let itemOpts) = examined else {
                    try? FileManager.default.removeItem(at: picked.stagedFileURL)
                    switch examined {
                    case .alreadyJPEGXL: recordSkip(.alreadyJPEGXL)
                    case .unreadable: recordSkip(.unreadable)
                    case .livePhoto: recordSkip(.livePhoto)
                    case .notWanted, .convert: break
                    }
                    continue
                }
                let imported = JXLImportedFile(
                    originalFilename: picked.metadata.originalFilename,
                    stagedURL: picked.stagedFileURL,
                    byteCount: picked.byteCount,
                    sha256: picked.sha256
                )
                let added = queue.enqueueFiles(
                    [imported],
                    options: itemOpts,
                    sourceAssetIdentifiers: [imported.id: assetID],
                    autoStart: autoStart
                )
                guard let queueItem = added.first else {
                    try? FileManager.default.removeItem(at: picked.stagedFileURL)
                    continue
                }
                state.inflightEntries.removeAll { $0.originalIdentifier == assetID }
                state.inflightEntries.append(
                    JXLAutoInflightEntry(
                        originalIdentifier: assetID,
                        queueItemID: queueItem.id,
                        stagedFilePath: picked.stagedFileURL.path,
                        originalBytes: picked.byteCount,
                        originalSha256: picked.sha256,
                        metadata: JXLAutoStoredMetadata(picked.metadata),
                        custody: JXLAutoStoredCustody(custody)
                    )
                )
                persistState()
                enqueuedCount += 1
            }
        }

        if let remaining = Log.io.catching("list auto stage directory", { try FileManager.default.contentsOfDirectory(atPath: stageDir.path) }),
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
                if let remaining = Log.io.catching("list auto output directory", { try FileManager.default.contentsOfDirectory(atPath: parentURL.path) }),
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
                guard let outputSize = Log.io.catching("read auto output size", { try outputURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize,
                      outputSize > 0 else {
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID[entry.originalIdentifier] = "Encoded output file was missing or empty."
                    continue
                }

                if outputSize >= entry.originalBytes {
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    state.summary.skippedNoSmallerCount += 1
                    summary = state.summary
                    continue
                }

                let resolvedSourcePath = JXLContainerPathRebaser.rebasePath(
                    entry.stagedFilePath,
                    storageDirectory: storageDirectory,
                    sharedContainerRoot: sharedRoot
                )
                let sourceURL = URL(fileURLWithPath: resolvedSourcePath)
                guard FileManager.default.fileExists(atPath: sourceURL.path) else {
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID[entry.originalIdentifier] = "Staged original source file was missing before post-save verification."
                    continue
                }
                let metadata = entry.metadata.toMetadata()

                let movies = FileManager.default.temporaryDirectory.appendingPathComponent("auto-movie-\(UUID().uuidString)", isDirectory: true)
                defer { try? FileManager.default.removeItem(at: movies) }

                var newAssetID: String?
                do {
                    try Task.checkCancellation()
                    let mustDecode = requireNativeImageIODecode && !item.isAnimatedItem
                    let encoded = try await Task.detached(priority: .utility) {
                        let bytes = try Data(contentsOf: outputURL, options: .mappedIfSafe)
                        guard item.outputSha256 == nil || item.outputSha256 == JXLDigest.sha256Hex(bytes) else {
                            throw JXLError(code: "JXL_VERIFICATION", message: "The finished file changed on the disk.")
                        }
                        guard !mustDecode || JXLDNGConverter.isJXLEncodedDNG(bytes) || JXLSignature.canDecodeWithImageIO(bytes) else {
                            throw JXLError(code: "JXL_DECODE", message: "ImageIO could not decode the JPEG XL.")
                        }
                        return bytes
                    }.value
                    let check = { [engine] in
                        try await engine.verifyConvertedOutput(
                            sourceURL: sourceURL,
                            encodedBytes: encoded,
                            options: item.options,
                            keptKind: item.keptKind,
                            achievedQuality: item.achievedQuality,
                            measured: item.measured
                        )
                    }
                    let picture: JXLConvertedPicture
                    do {
                        picture = try await check()
                    } catch let error as JXLError where error.errorCode == .bridge || error.errorCode == .worker {
                        Log.engine.dropped("the engine ended during a check", error)
                        try Task.checkCancellation()
                        picture = try await check()
                    }
                    guard picture != .different else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Conversion output failed its check before saving.")
                    }

                    var movie: (file: URL, sha256: String)?
                    if entry.custody.isLivePhoto {
                        try FileManager.default.createDirectory(at: movies, withIntermediateDirectories: true)
                        movie = try await photoBackend.movie(of: entry.originalIdentifier, into: movies)
                        guard movie != nil else { throw JXLError(code: "JXL_INPUT", message: "The Live Photo has no movie.") }
                    }
                    let replacementID: String
                    if let existingSavedID = item.savedToPhotosAssetIdentifier,
                       !existingSavedID.isEmpty,
                       await photoBackend.assetExists(localIdentifier: existingSavedID) {
                        replacementID = existingSavedID
                        recordAppSavedAsset(localIdentifier: existingSavedID)
                    } else {
                        let createdID = try await photoBackend.saveNewJPEGXLAsset(
                            fileURL: outputURL,
                            preferredFilename: metadata.originalFilename,
                            metadata: metadata,
                            removeLocation: item.options.removeLocation,
                            movie: movie?.file
                        )
                        recordAppSavedAsset(localIdentifier: createdID)
                        queue.markSavedToPhotos(id: item.id, assetIdentifier: createdID)
                        replacementID = createdID
                    }
                    newAssetID = replacementID
                    jxlEngineLog.notice("new photo \(item.id, privacy: .public) is in Photos")

                    let storedBytes = try await photoBackend.readStoredAssetBytes(localIdentifier: replacementID)
                    guard await Task.detached(priority: .utility, operation: { storedBytes == encoded }).value else {
                        throw JXLError(code: "JXL_VERIFICATION", message: "Stored PhotoKit bytes differed from encoded output.")
                    }
                    if let movie {
                        guard try await photoBackend.movie(of: replacementID, into: movies)?.sha256 == movie.sha256 else {
                            throw JXLError(code: "JXL_VERIFICATION", message: "Photos did not keep the movie of the Live Photo.")
                        }
                    }

                    let keptKind = item.keptKind
                    let removesLocation = item.options.removeLocation
                    let isWhole = await Task.detached(priority: .utility) {
                        JXLDNGConverter.isJXLEncodedDNG(storedBytes)
                            || (!JXLImageAdmission.holdsMoreThanItsPixels(at: sourceURL)
                                && (keptKind == .jpegBytes
                                    || JXLCarriedMetadata.isWhole(of: sourceURL, in: storedBytes, exceptPlace: removesLocation)))
                    }.value

                    var isSeenAgain = !requireNativeImageIODecode
                    if !isSeenAgain && !item.isAnimatedItem {
                        let needsWitness = keptKind != .jpegBytes && !JXLDNGConverter.isJXLEncodedDNG(storedBytes)
                        let (isSame, inside, new) = await Task.detached(priority: .utility) { () -> (Bool, Bool?, UIImage?) in
                            guard JXLSecondLook.looksTheSame(original: sourceURL, stored: storedBytes) else { return (false, nil, nil) }
                            guard needsWitness else { return (true, true, nil) }
                            let new = JXLSecondLook.smallPicture(of: storedBytes)
                            let inside = JXLSecondLook.embeddedPicture(in: sourceURL)
                            JXLSecondLook.tellOriginal(sourceURL, beside: inside)
                            return (true, JXLSecondLook.agrees(inside, new), new)
                        }.value
                        isSeenAgain = isSame && inside == true
                        if isSame && inside == nil, let own = await photoBackend.ownPicture(localIdentifier: entry.originalIdentifier) {
                            isSeenAgain = JXLSecondLook.agrees(own, new) ?? false
                        }
                    }

                    jxlEngineLog.notice("new photo \(item.id, privacy: .public) read back and seen again: \(isSeenAgain, privacy: .public)")
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    changed = true
                    lastFailureByOriginalID.removeValue(forKey: entry.originalIdentifier)
                    state.summary.convertedCount += 1
                    state.summary.savedBytes += max(0, entry.originalBytes - storedBytes.count)
                    summary = state.summary

                    let custody = entry.custody.toCustody()
                    let isOffered = isWhole && isSeenAgain && picture == .asAsked && item.options.maxBytes == nil
                        && custody.isQualifiedSingleUntouchedPhoto
                        && Self.isAsTaken(created: entry.metadata.creationDate, changed: custody.modificationDate)
                    if !isOffered {
                        let taken = Self.isAsTaken(created: entry.metadata.creationDate, changed: custody.modificationDate)
                        jxlEngineLog.notice("original of \(item.id, privacy: .public) stays: whole \(isWhole, privacy: .public), seen \(isSeenAgain, privacy: .public), as asked \(picture == .asAsked, privacy: .public), size limit \(item.options.maxBytes != nil, privacy: .public), untouched \(custody.isQualifiedSingleUntouchedPhoto, privacy: .public), as taken \(taken, privacy: .public)")
                        state.summary.keptOriginalCount += 1
                        summary = state.summary
                    } else if !state.pendingDeletions.contains(where: { $0.originalIdentifier == entry.originalIdentifier }) {
                        state.pendingDeletions.append(
                            JXLPendingVerifiedDeletion(
                                originalIdentifier: entry.originalIdentifier,
                                replacementIdentifier: replacementID,
                                exportedCustody: entry.custody
                            )
                        )
                        pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
                    }
                } catch is CancellationError {
                    interrupted = true
                } catch let error as JXLError where error.passesWithTime {
                    interrupted = true
                    lastFailureByOriginalID[entry.originalIdentifier] = JXLUserErrorFormatter.plainMessage(for: error)
                } catch {
                    if let newAssetID { queue.reconcileDeletedPhotoAssets([newAssetID]) }
                    retireInflightEntry(originalIdentifier: entry.originalIdentifier)
                    if newAssetID == nil, let code = (error as? JXLError)?.errorCode, code == .verification || code == .decode || code == .target {
                        queue.markCheckFailed(id: item.id)
                    }
                    if entry.custody.isLivePhoto { recordSkip(.livePhoto) }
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

    nonisolated static func isAsTaken(created: Date?, changed: Date?) -> Bool {
        guard let created, let changed else { return false }
        return changed.timeIntervalSince(created) <= 30
    }


    public func offerPendingDeletionIfEligible() async {
        guard isAppActive, !isOfferingDeletion else { return }
        let prefs = JXLConverterPreferences.load(from: userDefaults)
        guard prefs.deleteVerifiedOriginals else { return }
        guard state.pendingDeletions.contains(where: { !state.declinedDeletionIdentifiers.contains($0.originalIdentifier) }) else { return }
        isOfferingDeletion = true
        defer { isOfferingDeletion = false }

        var stillValid: [JXLPendingVerifiedDeletion] = []
        let waiting = state.pendingDeletions
        stillValid.reserveCapacity(waiting.count)
        for pending in waiting {
            let replacementPresent = await photoBackend.assetExists(localIdentifier: pending.replacementIdentifier)
            let originalPresent = await photoBackend.assetExists(localIdentifier: pending.originalIdentifier)
            guard replacementPresent, originalPresent else { continue }
            guard let currentCustody = await Log.engine.catchingAsync("read pending asset custody", {
                try await photoBackend.currentCustody(localIdentifier: pending.originalIdentifier)
            }) else { continue }
            guard pending.exportedCustody.matchesLiveCustodyForDeletion(currentCustody) else {
                state.summary.keptChangedCount += 1
                continue
            }
            stillValid.append(pending)
        }

        let waitingSet = Set(stillValid.map(\.originalIdentifier))
        state.declinedDeletionIdentifiers.formIntersection(waitingSet)
        if stillValid != waiting {
            let gone = Set(waiting.map(\.originalIdentifier)).subtracting(waitingSet)
            state.pendingDeletions.removeAll { gone.contains($0.originalIdentifier) }
            pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
            summary = state.summary
            persistState()
        }
        guard isAppActive, JXLConverterPreferences.load(from: userDefaults).deleteVerifiedOriginals, !stillValid.isEmpty else { return }

        let newSinceDecline = waitingSet.subtracting(state.declinedDeletionIdentifiers)
        guard !newSinceDecline.isEmpty else { return }

        guard await Log.engine.catchingAsync("carry library changes", {
            try await photoBackend.carryLibraryChanges(
                stillValid.map { ($0.originalIdentifier, $0.replacementIdentifier) },
                withPlace: !prefs.removeLocation
            )
        }) != nil else { return }
        deleteOfferCount += 1

        do {
            try await photoBackend.deleteOriginalAssets(stillValid.map {
                ($0.originalIdentifier, $0.replacementIdentifier, $0.exportedCustody.toCustody().modificationDate)
            })
            state.pendingDeletions.removeAll { waitingSet.contains($0.originalIdentifier) }
            state.declinedDeletionIdentifiers.subtract(waitingSet)
            pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
            lastDeleteDeclined = false
            persistState()
        } catch {
            state.declinedDeletionIdentifiers = waitingSet
            pendingDeletionIdentifiers = state.pendingDeletions.map(\.originalIdentifier)
            lastDeleteDeclined = true
            persistState()
        }
    }

    private func persistState() {
        guard !stateUnread else { return }
        do {
            try FileManager.default.createDirectory(at: storageDirectory, withIntermediateDirectories: true)
            JXLScopedFileAccess.normalizeDirectoryProtection(storageDirectory)
            let data = try JSONEncoder().encode(state)
            try data.write(to: stateFileURL, options: .atomic)
            JXLScopedFileAccess.normalizeStagedFile(stateFileURL)
        } catch {
            Log.io.dropped("write auto converter state", error)
        }
    }
}
