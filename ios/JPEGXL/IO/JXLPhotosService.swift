// SPDX-License-Identifier: MIT
import CoreLocation
import CryptoKit
import Foundation
import ImageIO
import Photos
import PhotosUI
import SwiftUI
import Synchronization
import UIKit
import UniformTypeIdentifiers

public struct JXLSendablePickerResult: @unchecked Sendable {
    public let result: PHPickerResult

    public init(_ result: PHPickerResult) {
        self.result = result
    }
}

private struct JXLSendableItemProvider: @unchecked Sendable {
    let provider: NSItemProvider
}

public struct JXLAssetMetadata: Equatable, Sendable {
    public var localIdentifier: String?
    public var originalFilename: String
    public var uniformTypeIdentifier: String
    public var creationDate: Date?
    public var location: CLLocation?
    public var isFavorite: Bool
    public var albumLocalIdentifiers: [String]

    public init(
        localIdentifier: String? = nil,
        originalFilename: String,
        uniformTypeIdentifier: String = UTType.image.identifier,
        creationDate: Date? = nil,
        location: CLLocation? = nil,
        isFavorite: Bool = false,
        albumLocalIdentifiers: [String] = []
    ) {
        self.localIdentifier = localIdentifier
        self.originalFilename = originalFilename
        self.uniformTypeIdentifier = uniformTypeIdentifier
        self.creationDate = creationDate
        self.location = location
        self.isFavorite = isFavorite
        self.albumLocalIdentifiers = albumLocalIdentifiers
    }
}

public enum JXLArchiveResourceKind: Equatable, Sendable {
    case photo
    case fullSizePhoto
    case alternatePhoto
    case pairedVideo
    case fullSizePairedVideo
    case adjustmentData
    case adjustmentBasePhoto
    case adjustmentBaseVideo
    case adjustmentBasePairedVideo
    case video
    case fullSizeVideo
    case audio
    case other(Int)

    public init(photoKitType: PHAssetResourceType) {
        switch photoKitType {
        case .photo: self = .photo
        case .fullSizePhoto: self = .fullSizePhoto
        case .alternatePhoto: self = .alternatePhoto
        case .pairedVideo: self = .pairedVideo
        case .fullSizePairedVideo: self = .fullSizePairedVideo
        case .adjustmentData: self = .adjustmentData
        case .adjustmentBasePhoto: self = .adjustmentBasePhoto
        case .adjustmentBaseVideo: self = .adjustmentBaseVideo
        case .adjustmentBasePairedVideo: self = .adjustmentBasePairedVideo
        case .video: self = .video
        case .fullSizeVideo: self = .fullSizeVideo
        case .audio: self = .audio
        @unknown default: self = .other(photoKitType.rawValue)
        }
    }
}

public struct JXLArchiveResourceIdentity: Equatable, Sendable {
    public let assetLocalIdentifier: String
    public let kind: JXLArchiveResourceKind
    public let uniformTypeIdentifier: String
    public let originalFilename: String
    public let pixelWidth: Int
    public let pixelHeight: Int
    public let byteCount: Int
    public let sha256: String

    public init(
        assetLocalIdentifier: String,
        kind: JXLArchiveResourceKind = .photo,
        uniformTypeIdentifier: String,
        originalFilename: String,
        pixelWidth: Int = 0,
        pixelHeight: Int = 0,
        byteCount: Int,
        sha256: String
    ) {
        self.assetLocalIdentifier = assetLocalIdentifier
        self.kind = kind
        self.uniformTypeIdentifier = uniformTypeIdentifier
        self.originalFilename = originalFilename
        self.pixelWidth = pixelWidth
        self.pixelHeight = pixelHeight
        self.byteCount = byteCount
        self.sha256 = sha256.lowercased()
    }
}

public struct JXLArchiveAssetCustody: Equatable, Sendable {
    public let mediaTypeIsImage: Bool
    public let mediaSubtypesRaw: UInt
    public let resources: [JXLArchiveResourceKind]
    public let isLivePhoto: Bool
    public let hasAdjustments: Bool
    public let adjustmentFormatIdentifier: String?
    public let modificationDate: Date?
    public let isBurst: Bool
    public let checkedResource: JXLArchiveResourceIdentity

    public var mediaSubtypes: PHAssetMediaSubtype {
        PHAssetMediaSubtype(rawValue: mediaSubtypesRaw)
    }

    public init(
        mediaTypeIsImage: Bool = true,
        mediaSubtypes: PHAssetMediaSubtype = [],
        resources: [JXLArchiveResourceKind] = [.photo],
        isLivePhoto: Bool = false,
        hasAdjustments: Bool = false,
        adjustmentFormatIdentifier: String? = nil,
        modificationDate: Date? = nil,
        isBurst: Bool = false,
        checkedResource: JXLArchiveResourceIdentity
    ) {
        self.mediaTypeIsImage = mediaTypeIsImage
        self.mediaSubtypesRaw = mediaSubtypes.rawValue
        self.resources = resources
        self.isLivePhoto = isLivePhoto
        self.hasAdjustments = hasAdjustments
        self.adjustmentFormatIdentifier = adjustmentFormatIdentifier
        self.modificationDate = modificationDate
        self.isBurst = isBurst
        self.checkedResource = checkedResource
    }

    var isMoving: Bool {
        isLivePhoto || mediaSubtypes.contains(.photoLive)
            || resources.contains { [.pairedVideo, .fullSizePairedVideo, .adjustmentBasePairedVideo].contains($0) }
    }

    var isUntouchedLivePhoto: Bool {
        isLivePhoto && resources.count == 2 && resources.contains(.photo) && resources.contains(.pairedVideo) && !hasAdjustments
    }

    public var qualificationFailureReason: String? {
        if !mediaTypeIsImage {
            return "non-image-asset"
        }
        if isMoving && !isUntouchedLivePhoto {
            return "live-photo"
        }
        if isBurst {
            return "burst"
        }
        if let matteReason = JXLPhotoAssetClassifier.depthOrSpatialQualificationFailureReason(mediaSubtypes) {
            return matteReason
        }
        if hasAdjustments
            || adjustmentFormatIdentifier != nil
            || resources.contains(.adjustmentData)
            || resources.contains(.fullSizePhoto)
            || resources.contains(.adjustmentBasePhoto)
            || resources.contains(.fullSizeVideo)
            || resources.contains(.adjustmentBaseVideo) {
            return "edited-photo"
        }
        if resources.contains(.alternatePhoto) {
            return "alternate-photo"
        }
        if resources.filter({ $0 != .pairedVideo }) != [.photo] || checkedResource.kind != .photo {
            return "multiple-or-non-primary-resources"
        }
        if checkedResource.byteCount <= 0 || checkedResource.sha256.isEmpty {
            return "empty-resource"
        }
        return nil
    }

    public var isQualifiedSingleUntouchedPhoto: Bool {
        qualificationFailureReason == nil
    }
}


public struct JXLPhotoBatchLoadReport: Sendable {
    public let loaded: [JXLPickedPhoto]
    public let failedCount: Int
    public let firstFailureMessage: String?

    public init(loaded: [JXLPickedPhoto], failedCount: Int, firstFailureMessage: String?) {
        self.loaded = loaded
        self.failedCount = failedCount
        self.firstFailureMessage = firstFailureMessage
    }
}

final class JXLStreamingFileWriter: Sendable {
    private struct State {
        private var hasher = SHA256()
        var finalizedDigest: String?
        var closed = false
        var writeError: (any Error)?

        mutating func updateDigest(_ data: Data) {
            hasher.update(data: data)
        }

        mutating func resolveDigest() -> String {
            if let finalizedDigest {
                return finalizedDigest
            }
            let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            finalizedDigest = digest
            return digest
        }
    }

    private let state = Mutex(State())
    private let fileURL: URL
    private let handle: FileHandle

    init(fileURL: URL) throws {
        self.fileURL = fileURL
        if FileManager.default.fileExists(atPath: fileURL.path) {
            try? FileManager.default.removeItem(at: fileURL)
        }
        guard FileManager.default.createFile(atPath: fileURL.path, contents: nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create staged file at \(fileURL.lastPathComponent).")
        }
        JXLScopedFileAccess.normalizeStagedFile(fileURL)
        do {
            self.handle = try FileHandle(forWritingTo: fileURL)
        } catch {
            try? FileManager.default.removeItem(at: fileURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    func append(_ data: Data) -> Bool {
        state.withLock { current in
            if current.closed || current.writeError != nil {
                return false
            }
            do {
                try handle.write(contentsOf: data)
                current.updateDigest(data)
                return true
            } catch {
                current.writeError = error
                return false
            }
        }
    }

    func finish(removeFile: Bool) -> (any Error)? {
        let err: (any Error)? = state.withLock { current in
            if !current.closed {
                current.closed = true
                if !removeFile && current.writeError == nil {
                    do {
                        try handle.synchronize()
                    } catch {
                        current.writeError = error
                    }
                }
                try? handle.close()
                _ = current.resolveDigest()
            }
            return current.writeError
        }
        if removeFile || err != nil {
            try? FileManager.default.removeItem(at: fileURL)
        } else {
            JXLScopedFileAccess.normalizeStagedFile(fileURL)
        }
        return err
    }

    var sha256Hex: String {
        state.withLock { current in
            current.resolveDigest()
        }
    }
}

public struct JXLStoredPhotoCoordinate: Codable, Equatable, Sendable {
    public let latitude: Double
    public let longitude: Double
    public let altitude: Double?

    public init(latitude: Double, longitude: Double, altitude: Double? = nil) {
        self.latitude = latitude
        self.longitude = longitude
        self.altitude = altitude
    }
}

public struct JXLStoredPhotoMetadata: Codable, Equatable, Sendable {
    public var localIdentifier: String?
    public var originalFilename: String
    public var uniformTypeIdentifier: String
    public var creationDate: Date?
    public var coordinate: JXLStoredPhotoCoordinate?
    public var isFavorite: Bool
    public var albumLocalIdentifiers: [String]

    public init(_ metadata: JXLAssetMetadata) {
        self.localIdentifier = metadata.localIdentifier
        self.originalFilename = metadata.originalFilename
        self.uniformTypeIdentifier = metadata.uniformTypeIdentifier
        self.creationDate = metadata.creationDate
        if let loc = metadata.location {
            let alt = loc.verticalAccuracy >= 0 ? loc.altitude : nil
            self.coordinate = JXLStoredPhotoCoordinate(
                latitude: loc.coordinate.latitude,
                longitude: loc.coordinate.longitude,
                altitude: alt
            )
        } else {
            self.coordinate = nil
        }
        self.isFavorite = metadata.isFavorite
        self.albumLocalIdentifiers = metadata.albumLocalIdentifiers
    }

    public func toAssetMetadata(fallbackFilename: String? = nil) -> JXLAssetMetadata {
        let resolvedLocation: CLLocation?
        if let coord = coordinate,
           coord.latitude.isFinite,
           coord.longitude.isFinite,
           CLLocationCoordinate2DIsValid(CLLocationCoordinate2D(latitude: coord.latitude, longitude: coord.longitude)) {
            if let alt = coord.altitude, alt.isFinite {
                resolvedLocation = CLLocation(
                    coordinate: CLLocationCoordinate2D(latitude: coord.latitude, longitude: coord.longitude),
                    altitude: alt,
                    horizontalAccuracy: 1,
                    verticalAccuracy: 1,
                    timestamp: creationDate ?? Date()
                )
            } else {
                resolvedLocation = CLLocation(latitude: coord.latitude, longitude: coord.longitude)
            }
        } else {
            resolvedLocation = nil
        }
        return JXLAssetMetadata(
            localIdentifier: localIdentifier,
            originalFilename: originalFilename.isEmpty ? (fallbackFilename ?? "Photo.jxl") : originalFilename,
            uniformTypeIdentifier: uniformTypeIdentifier,
            creationDate: creationDate,
            location: resolvedLocation,
            isFavorite: isFavorite,
            albumLocalIdentifiers: albumLocalIdentifiers
        )
    }
}

public struct JXLPickedPhoto: Sendable {
    public let stagedFileURL: URL
    public let byteCount: Int
    public let sha256: String
    public let metadata: JXLAssetMetadata
}

public struct JXLPhotosSaveHooks: Sendable {
    public var authorizationStatus: @Sendable (PHAccessLevel) -> PHAuthorizationStatus
    public var requestAuthorization: @Sendable (PHAccessLevel) async -> PHAuthorizationStatus
    public var performCreation: (@Sendable (
        _ fileURL: URL,
        _ targetUTI: String,
        _ finalFilename: String,
        _ metadata: JXLAssetMetadata?,
        _ removeLocation: Bool,
        _ canAttachAlbums: Bool
    ) async throws -> String)?

    public init(
        authorizationStatus: @escaping @Sendable (PHAccessLevel) -> PHAuthorizationStatus,
        requestAuthorization: @escaping @Sendable (PHAccessLevel) async -> PHAuthorizationStatus,
        performCreation: (@Sendable (URL, String, String, JXLAssetMetadata?, Bool, Bool) async throws -> String)? = nil
    ) {
        self.authorizationStatus = authorizationStatus
        self.requestAuthorization = requestAuthorization
        self.performCreation = performCreation
    }
}

public struct JXLPhotosBackgroundTaskHooks: Sendable {
    public var beginTask: @Sendable (_ name: String, _ onExpire: @escaping @Sendable () -> Void) -> UIBackgroundTaskIdentifier
    public var endTask: @Sendable (_ id: UIBackgroundTaskIdentifier) -> Void

    public init(
        beginTask: @escaping @Sendable (_ name: String, _ onExpire: @escaping @Sendable () -> Void) -> UIBackgroundTaskIdentifier,
        endTask: @escaping @Sendable (_ id: UIBackgroundTaskIdentifier) -> Void
    ) {
        self.beginTask = beginTask
        self.endTask = endTask
    }
}

public struct JXLAppTestHooks: Sendable {
    public var saveHooks: JXLPhotosSaveHooks?
    public var backgroundTaskHooks: JXLPhotosBackgroundTaskHooks?

    public init(
        saveHooks: JXLPhotosSaveHooks? = nil,
        backgroundTaskHooks: JXLPhotosBackgroundTaskHooks? = nil
    ) {
        self.saveHooks = saveHooks
        self.backgroundTaskHooks = backgroundTaskHooks
    }
}

extension JXLTestEnvironment {
    public var photosSaveHooks: JXLPhotosSaveHooks? {
        get { (appHooks as? JXLAppTestHooks)?.saveHooks }
        set {
            var box = (appHooks as? JXLAppTestHooks) ?? JXLAppTestHooks()
            box.saveHooks = newValue
            appHooks = box
        }
    }

    public var photosBackgroundTaskHooks: JXLPhotosBackgroundTaskHooks? {
        get { (appHooks as? JXLAppTestHooks)?.backgroundTaskHooks }
        set {
            var box = (appHooks as? JXLAppTestHooks) ?? JXLAppTestHooks()
            box.backgroundTaskHooks = newValue
            appHooks = box
        }
    }
}

public final class JXLBackgroundDownloadLease: Sendable {
    private let stateLock = Mutex<UIBackgroundTaskIdentifier>(.invalid)
    private let endHandler: @Sendable (UIBackgroundTaskIdentifier) -> Void

    private init(
        endHandler: @escaping @Sendable (UIBackgroundTaskIdentifier) -> Void
    ) {
        self.endHandler = endHandler
    }

    @MainActor
    public static func acquire(name: String = "app.jpegxl.icloud-download") -> JXLBackgroundDownloadLease {
        let hooks = JXLTestEnvironment.current.photosBackgroundTaskHooks
        let defaultEndTask: @Sendable (UIBackgroundTaskIdentifier) -> Void = { taskID in
            if Thread.isMainThread {
                MainActor.assumeIsolated { UIApplication.shared.endBackgroundTask(taskID) }
            } else {
                Task { @MainActor in UIApplication.shared.endBackgroundTask(taskID) }
            }
        }
        let endFn = hooks?.endTask ?? defaultEndTask
        let lease = JXLBackgroundDownloadLease(endHandler: endFn)
        let id: UIBackgroundTaskIdentifier
        if let beginFn = hooks?.beginTask {
            id = beginFn(name) { [weak lease] in
                lease?.end()
            }
        } else {
            id = UIApplication.shared.beginBackgroundTask(withName: name) { [weak lease] in
                lease?.end()
            }
        }
        if id != .invalid {
            lease.stateLock.withLock { slot in
                slot = id
            }
        }
        return lease
    }

    public var isActive: Bool {
        stateLock.withLock { $0 != .invalid }
    }

    public func end() {
        let idToEnd = stateLock.withLock { current -> UIBackgroundTaskIdentifier in
            let prev = current
            current = .invalid
            return prev
        }
        if idToEnd != .invalid {
            endHandler(idToEnd)
        }
    }

    deinit {
        end()
    }
}

public enum JXLPhotosService {
    public static let photosAccessDeniedMessage = String(localized: "Allow Photos access in Settings to save images.")

    static func resolveSaveAuthorization(
        for metadata: JXLAssetMetadata?
    ) async throws -> (canAttachAlbums: Bool, hooks: JXLPhotosSaveHooks?) {
        let hooks = JXLTestEnvironment.current.photosSaveHooks
        let defaultReadStatus: @Sendable (PHAccessLevel) -> PHAuthorizationStatus = { level in
            PHPhotoLibrary.authorizationStatus(for: level)
        }
        let defaultAskStatus: @Sendable (PHAccessLevel) async -> PHAuthorizationStatus = { level in
            await PHPhotoLibrary.requestAuthorization(for: level)
        }
        let readStatus = hooks?.authorizationStatus ?? defaultReadStatus
        let askStatus = hooks?.requestAuthorization ?? defaultAskStatus

        var addStatus = readStatus(.addOnly)
        if addStatus == .notDetermined {
            addStatus = await askStatus(.addOnly)
        }
        switch addStatus {
        case .authorized, .limited:
            break
        case .denied, .restricted, .notDetermined:
            throw JXLError(code: "JXL_PHOTOS_AUTH", words: photosAccessDeniedMessage)
        @unknown default:
            throw JXLError(code: "JXL_PHOTOS_AUTH", words: photosAccessDeniedMessage)
        }

        let rwStatus = readStatus(.readWrite)
        let canAttach = !(metadata?.albumLocalIdentifiers.isEmpty ?? true)
            && (rwStatus == .authorized || rwStatus == .limited)
        return (canAttach, hooks)
    }
    public static func extractImageHeaderMetadata(at url: URL) -> (creationDate: Date?, location: CLLocation?) {
        let opts: [CFString: Any] = [kCGImageSourceShouldCache: false]
        guard let source = CGImageSourceCreateWithURL(url as CFURL, opts as CFDictionary) else {
            return (nil, nil)
        }
        let primaryIndex = CGImageSourceGetPrimaryImageIndex(source)
        guard let props = CGImageSourceCopyPropertiesAtIndex(source, primaryIndex, nil) as? [CFString: Any] else {
            return (nil, nil)
        }
        let exif = props[kCGImagePropertyExifDictionary] as? [CFString: Any]
        let tiff = props[kCGImagePropertyTIFFDictionary] as? [CFString: Any]
        let gps = props[kCGImagePropertyGPSDictionary] as? [CFString: Any]

        let rawDate = (exif?[kCGImagePropertyExifDateTimeOriginal] as? String)
            ?? (exif?[kCGImagePropertyExifDateTimeDigitized] as? String)
            ?? (tiff?[kCGImagePropertyTIFFDateTime] as? String)
        let offset = (exif?[kCGImagePropertyExifOffsetTimeOriginal] as? String)
            ?? (exif?[kCGImagePropertyExifOffsetTimeDigitized] as? String)
            ?? (exif?[kCGImagePropertyExifOffsetTime] as? String)
        let subsec = (exif?[kCGImagePropertyExifSubsecTimeOriginal] as? String)
            ?? (exif?[kCGImagePropertyExifSubsecTimeDigitized] as? String)
            ?? (exif?[kCGImagePropertyExifSubsecTime] as? String)
        let parsedDate = parseExifTimestamp(rawDate, offsetString: offset, subsecString: subsec)
        let parsedLocation = parseGPSLocation(from: gps)
        return (parsedDate, parsedLocation)
    }

    public static func extractEmbeddedMetadata(
        at fileURL: URL,
        fallbackFilename: String? = nil
    ) -> JXLAssetMetadata? {
        let header = extractImageHeaderMetadata(at: fileURL)
        guard header.creationDate != nil || header.location != nil else {
            return nil
        }
        let filename = fallbackFilename ?? fileURL.lastPathComponent
        let uti = UTType(filenameExtension: fileURL.pathExtension)?.identifier ?? UTType.image.identifier
        return JXLAssetMetadata(
            localIdentifier: nil,
            originalFilename: filename,
            uniformTypeIdentifier: uti,
            creationDate: header.creationDate,
            location: header.location
        )
    }

    public static func fallbackAssetMetadata(
        at url: URL,
        originalFilename: String,
        uniformTypeIdentifier: String = UTType.image.identifier,
        localIdentifier: String? = nil
    ) -> JXLAssetMetadata {
        let header = extractImageHeaderMetadata(at: url)
        return JXLAssetMetadata(
            localIdentifier: localIdentifier,
            originalFilename: originalFilename,
            uniformTypeIdentifier: uniformTypeIdentifier,
            creationDate: header.creationDate,
            location: header.location
        )
    }

    private static func parseExifTimestamp(_ raw: String?, offsetString: String?, subsecString: String?) -> Date? {
        guard let trimmed = raw?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty else {
            return nil
        }
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.calendar = Calendar(identifier: .gregorian)
        if let off = offsetString?.trimmingCharacters(in: .whitespacesAndNewlines),
           let tz = parseISOOffsetTimeZone(off) {
            formatter.timeZone = tz
        } else {
            formatter.timeZone = .current
        }
        formatter.dateFormat = "yyyy:MM:dd HH:mm:ss"
        guard var baseDate = formatter.date(from: trimmed) else { return nil }
        if let sub = subsecString?.trimmingCharacters(in: .whitespacesAndNewlines),
           !sub.isEmpty,
           sub.allSatisfy(\.isNumber),
           let frac = Double("0.\(sub)") {
            baseDate = baseDate.addingTimeInterval(frac)
        }
        return baseDate
    }

    private static func parseISOOffsetTimeZone(_ raw: String) -> TimeZone? {
        if raw == "Z" || raw == "z" {
            return TimeZone(secondsFromGMT: 0)
        }
        let sign: Int
        if raw.hasPrefix("+") {
            sign = 1
        } else if raw.hasPrefix("-") {
            sign = -1
        } else {
            return nil
        }
        let body = String(raw.dropFirst())
        let hours: Int
        let mins: Int
        if body.contains(":") {
            let digits = body.split(separator: ":")
            guard digits.count == 2,
                  let h = Int(digits[0]),
                  let m = Int(digits[1]) else {
                return nil
            }
            hours = h
            mins = m
        } else if body.count == 4,
                  let h = Int(body.prefix(2)),
                  let m = Int(body.suffix(2)) {
            hours = h
            mins = m
        } else if body.count == 2,
                  let h = Int(body) {
            hours = h
            mins = 0
        } else {
            return nil
        }
        guard hours >= 0, hours <= 14, mins >= 0, mins < 60 else {
            return nil
        }
        return TimeZone(secondsFromGMT: sign * (hours * 3600 + mins * 60))
    }

    private static func parseGPSLocation(from gps: [CFString: Any]?) -> CLLocation? {
        guard let gps else { return nil }
        let rawLat = (gps[kCGImagePropertyGPSLatitude] as? Double)
            ?? (gps[kCGImagePropertyGPSLatitude] as? NSNumber)?.doubleValue
        let rawLon = (gps[kCGImagePropertyGPSLongitude] as? Double)
            ?? (gps[kCGImagePropertyGPSLongitude] as? NSNumber)?.doubleValue
        guard var lat = rawLat, var lon = rawLon, lat.isFinite, lon.isFinite else {
            return nil
        }
        if let latRef = (gps[kCGImagePropertyGPSLatitudeRef] as? String)?.uppercased(), latRef.hasPrefix("S"), lat > 0 {
            lat = -lat
        }
        if let lonRef = (gps[kCGImagePropertyGPSLongitudeRef] as? String)?.uppercased(), lonRef.hasPrefix("W"), lon > 0 {
            lon = -lon
        }
        let coord = CLLocationCoordinate2D(latitude: lat, longitude: lon)
        guard CLLocationCoordinate2DIsValid(coord) else { return nil }

        if let rawAlt = (gps[kCGImagePropertyGPSAltitude] as? Double)
            ?? (gps[kCGImagePropertyGPSAltitude] as? NSNumber)?.doubleValue,
           rawAlt.isFinite {
            let altRef = (gps[kCGImagePropertyGPSAltitudeRef] as? Int)
                ?? (gps[kCGImagePropertyGPSAltitudeRef] as? NSNumber)?.intValue
                ?? 0
            let altitude = altRef == 1 ? -abs(rawAlt) : rawAlt
            return CLLocation(
                coordinate: coord,
                altitude: altitude,
                horizontalAccuracy: 1,
                verticalAccuracy: 1,
                timestamp: Date()
            )
        }
        return CLLocation(latitude: lat, longitude: lon)
    }

    public static func makeFullQualityPickerConfiguration(
        selectionLimit: Int = 0,
        filter: PHPickerFilter = .images
    ) -> PHPickerConfiguration {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = selectionLimit
        config.selection = .ordered
        config.filter = filter
        config.preferredAssetRepresentationMode = .current
        return config
    }

    public static func describePhotoLoadError(_ error: Error) -> String {
        if JXLDiskSpace.isOutOfSpaceError(error) {
            return JXLDiskSpace.outOfSpaceMessage
        }
        if error is JXLError {
            return JXLUserErrorFormatter.plainMessage(for: error)
        }
        let ns = error as NSError
        if isICloudDownloadError(ns) {
            return String(localized: "Could not download photo from iCloud. Connect to the internet or download the original in Photos first.")
        }
        return error.localizedDescription
    }

    public static func isICloudDownloadError(_ error: Error) -> Bool {
        let ns = error as NSError
        if ns.domain == NSURLErrorDomain {
            let offlineCodes: Set<Int> = [
                NSURLErrorNotConnectedToInternet,
                NSURLErrorTimedOut,
                NSURLErrorNetworkConnectionLost,
                NSURLErrorDataNotAllowed,
                NSURLErrorInternationalRoamingOff,
                NSURLErrorCannotFindHost,
                NSURLErrorCannotConnectToHost,
            ]
            if offlineCodes.contains(ns.code) { return true }
        }
        if ns.domain == PHPhotosErrorDomain && (ns.code == 3164 || ns.code == 3169 || ns.code == 3303) {
            return true
        }
        if ns.domain.lowercased().contains("cloudphotolibrary") {
            return true
        }
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? Error, isICloudDownloadError(underlying) {
            return true
        }
        let desc = ns.localizedDescription.lowercased()
        if desc.contains("icloud") || (desc.contains("network") && ns.domain == NSItemProvider.errorDomain) {
            return true
        }
        return false
    }

    public static func loadBatchWithResilience<Item: Sendable>(
        _ inputs: [Item],
        loader: @Sendable (Int, Item) async throws -> JXLPickedPhoto,
        onItemLoaded: (@Sendable (JXLPickedPhoto) async -> Void)? = nil,
        onStepCompleted: (@Sendable (Int, Int) async -> Void)? = nil
    ) async throws -> JXLPhotoBatchLoadReport {
        var loaded: [JXLPickedPhoto] = []
        loaded.reserveCapacity(inputs.count)
        var failedCount = 0
        var firstFailure: String?

        for (index, item) in inputs.enumerated() {
            try Task.checkCancellation()
            do {
                let picked = try await loader(index, item)
                loaded.append(picked)
                await onItemLoaded?(picked)
            } catch is CancellationError {
                throw CancellationError()
            } catch {
                failedCount += 1
                if firstFailure == nil {
                    firstFailure = describePhotoLoadError(error)
                }
            }
            await onStepCompleted?(index + 1, inputs.count)
        }
        return JXLPhotoBatchLoadReport(loaded: loaded, failedCount: failedCount, firstFailureMessage: firstFailure)
    }

    public static func loadFullQualityResults(
        _ results: [PHPickerResult],
        onItemLoaded: (@Sendable (JXLPickedPhoto) async -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> [JXLPickedPhoto] {
        let report = try await loadFullQualityResultsReport(results, onItemLoaded: onItemLoaded, isolation: isolation)
        if report.loaded.isEmpty, let msg = report.firstFailureMessage {
            throw JXLError(code: "JXL_ICLOUD", words: msg)
        }
        return report.loaded
    }

    public static func shouldFallBackToItemProvider(afterAssetResourceError error: Error) -> Bool {
        if error is CancellationError || JXLUserErrorFormatter.isUserCanceled(error) {
            return false
        }
        if JXLDiskSpace.isOutOfSpaceError(error) {
            return false
        }
        if let jxl = error as? JXLError,
           let code = jxl.errorCode,
           code == .icloud || code == .diskFull {
            return false
        }
        return true
    }

    static func resolvePickedPhotoWithFallback(
        canQueryLibrary: Bool,
        assetIdentifier: String?,
        isolation: isolated (any Actor)? = #isolation,
        exportFromPhotoKit: () async throws -> JXLPickedPhoto?,
        exportFromItemProvider: () async throws -> JXLPickedPhoto
    ) async throws -> JXLPickedPhoto {
        if canQueryLibrary, let assetIdentifier, !assetIdentifier.isEmpty {
            do {
                if let exported = try await exportFromPhotoKit() {
                    return exported
                }
            } catch {
                guard shouldFallBackToItemProvider(afterAssetResourceError: error) else {
                    throw error
                }
            }
        }
        return try await exportFromItemProvider()
    }

    public static func loadSinglePickedResult(
        _ boxed: JXLSendablePickerResult,
        index: Int,
        canQueryLibrary: Bool,
        into stagingDir: URL
    ) async throws -> JXLPickedPhoto {
        let assetIdentifier = boxed.result.assetIdentifier
        let providerBox = JXLSendableItemProvider(provider: boxed.result.itemProvider)
        return try await resolvePickedPhotoWithFallback(
            canQueryLibrary: canQueryLibrary,
            assetIdentifier: assetIdentifier,
            exportFromPhotoKit: {
                guard let assetId = assetIdentifier,
                      let asset = PHAsset.fetchAssets(withLocalIdentifiers: [assetId], options: nil).firstObject else {
                    return nil
                }
                return try await exportOriginalAssetResource(asset: asset, into: stagingDir, index: index)
            },
            exportFromItemProvider: {
                try await copyItemProviderFileRepresentation(
                    provider: providerBox.provider,
                    assetIdentifier: assetIdentifier,
                    into: stagingDir,
                    index: index
                )
            }
        )
    }

    public static func loadSinglePickedResult(
        _ result: PHPickerResult,
        index: Int,
        canQueryLibrary: Bool,
        into stagingDir: URL,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> JXLPickedPhoto {
        try await loadSinglePickedResult(
            JXLSendablePickerResult(result),
            index: index,
            canQueryLibrary: canQueryLibrary,
            into: stagingDir
        )
    }

    public static func loadFullQualityResultsReport(
        _ results: [PHPickerResult],
        onItemLoaded: (@Sendable (JXLPickedPhoto) async -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> JXLPhotoBatchLoadReport {
        guard !results.isEmpty else {
            return JXLPhotoBatchLoadReport(loaded: [], failedCount: 0, firstFailureMessage: nil)
        }
        let stagingDir = JXLFilesService.durableStagingRootDirectory()
            .appendingPathComponent("app.jpegxl.picker-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)

        let resultCount = results.count
        let boxedResults = results.map(JXLSendablePickerResult.init)
        let authStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        let canQueryLibrary = (authStatus == .authorized || authStatus == .limited)
        let bgTask = await MainActor.run { JXLBackgroundTask(operation: "import") }

        let downloadTask = Task {
            try await loadBatchWithResilience(
                boxedResults,
                loader: { index, boxed in
                    try await loadSinglePickedResult(
                        boxed,
                        index: index,
                        canQueryLibrary: canQueryLibrary,
                        into: stagingDir
                    )
                },
                onItemLoaded: onItemLoaded,
                onStepCompleted: { completed, total in
                    await MainActor.run {
                        bgTask.update(
                            fraction: Double(completed) / Double(max(1, total)),
                            title: String(localized: "Importing Photos"),
                            subtitle: "\(completed) / \(total)"
                        )
                    }
                }
            )
        }

        await MainActor.run {
            bgTask.start(
                title: String(localized: "Importing Photos"),
                subtitle: "0 / \(resultCount)"
            ) {
                downloadTask.cancel()
            }
        }

        do {
            let report = try await withTaskCancellationHandler {
                try await downloadTask.value
            } onCancel: {
                downloadTask.cancel()
            }
            await MainActor.run {
                bgTask.finish(success: report.failedCount == 0 && !report.loaded.isEmpty)
            }
            if report.loaded.isEmpty {
                try? FileManager.default.removeItem(at: stagingDir)
            }
            return report
        } catch {
            await MainActor.run {
                bgTask.finish(success: false)
            }
            if onItemLoaded == nil {
                try? FileManager.default.removeItem(at: stagingDir)
            }
            throw error
        }
    }

    public static func exportOriginalAssetResource(
        asset: PHAsset,
        into directory: URL,
        index: Int = 0
    ) async throws -> JXLPickedPhoto {
        let exported = try await exportAssetResourceWithCustody(
            asset: asset,
            into: directory,
            index: index,
            preferJPEGWhenProRAWOff: false
        )
        return exported.picked
    }

    public static func exportAssetForArchive(
        asset: PHAsset,
        into directory: URL
    ) async throws -> (picked: JXLPickedPhoto, custody: JXLArchiveAssetCustody) {
        try await exportAssetResourceWithCustody(
            asset: asset,
            into: directory,
            index: 0,
            preferJPEGWhenProRAWOff: !JXLProRAWDNGSwitch.isEnabled
        )
    }

    public static func inspectCurrentAssetCustody(
        asset: PHAsset,
        into directory: URL
    ) async throws -> JXLArchiveAssetCustody {
        let exported = try await exportAssetResourceWithCustody(
            asset: asset,
            into: directory,
            index: 0,
            preferJPEGWhenProRAWOff: !JXLProRAWDNGSwitch.isEnabled
        )
        return exported.custody
    }

    private static func selectPhotoResource(
        from resources: [PHAssetResource],
        preferJPEGWhenProRAWOff: Bool
    ) -> PHAssetResource? {
        if let fullSize = resources.first(where: { $0.type == .fullSizePhoto }) {
            return fullSize
        }
        if preferJPEGWhenProRAWOff {
            let jpegMatch = resources.first { res in
                guard res.type == .photo || res.type == .alternatePhoto else { return false }
                guard let ut = UTType(res.uniformTypeIdentifier) else { return false }
                return ut.conforms(to: .jpeg)
            }
            if let jpegMatch {
                return jpegMatch
            }
        }
        if let primary = resources.first(where: { $0.type == .photo }) {
            return primary
        }
        return resources.first(where: { $0.type == .alternatePhoto })
    }

    private static func selectAssetResource(
        for asset: PHAsset,
        from resources: [PHAssetResource],
        preferJPEGWhenProRAWOff: Bool
    ) -> PHAssetResource? {
        if asset.mediaType == .video {
            if let fullVideo = resources.first(where: { $0.type == .fullSizeVideo }) {
                return fullVideo
            }
            return resources.first(where: { $0.type == .video })
        }
        return selectPhotoResource(from: resources, preferJPEGWhenProRAWOff: preferJPEGWhenProRAWOff)
    }

    private static func write(_ resource: PHAssetResource, to targetURL: URL) async throws -> String {
        let reqOptions = PHAssetResourceRequestOptions()
        reqOptions.isNetworkAccessAllowed = true

        let writer = try JXLStreamingFileWriter(fileURL: targetURL)
        let cancelBox = JXLCancelHandleSlot<PHAssetResourceDataRequestID> { reqID in
            PHAssetResourceManager.default().cancelDataRequest(reqID)
        }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let reqID = PHAssetResourceManager.default().requestData(
                    for: resource,
                    options: reqOptions,
                    dataReceivedHandler: { chunk in
                        if !writer.append(chunk) {
                            cancelBox.cancel()
                        }
                    },
                    completionHandler: { error in
                        if let writeErr = writer.finish(removeFile: error != nil) {
                            gate.resume(throwing: JXLDiskSpace.normalizeWriteError(writeErr))
                        } else if let error {
                            if (error as NSError).code == NSUserCancelledError {
                                gate.resume(throwing: CancellationError())
                            } else if JXLDiskSpace.isOutOfSpaceError(error) {
                                gate.resume(throwing: JXLError(code: "JXL_DISK_FULL", words: JXLDiskSpace.outOfSpaceMessage))
                            } else if isICloudDownloadError(error) {
                                gate.resume(throwing: JXLError(code: "JXL_ICLOUD", words: describePhotoLoadError(error)))
                            } else {
                                gate.resume(throwing: JXLError(code: "JXL_IO", message: "PhotoKit resource read failed: \(error.localizedDescription)"))
                            }
                        } else {
                            gate.resume(returning: ())
                        }
                    }
                )
                cancelBox.install(reqID)
            }
        } onCancel: {
            cancelBox.cancel()
        }
        return writer.sha256Hex
    }

    static func exportMovie(of localIdentifier: String, into directory: URL) async throws -> (file: URL, sha256: String)? {
        guard let asset = PHAsset.fetchAssets(withLocalIdentifiers: [localIdentifier], options: nil).firstObject,
              asset.mediaSubtypes.contains(.photoLive),
              let resource = PHAssetResource.assetResources(for: asset).first(where: { $0.type == .pairedVideo }) else { return nil }
        let file = directory.appendingPathComponent("\(UUID().uuidString).mov", isDirectory: false)
        return (file, try await write(resource, to: file))
    }

    private static func exportAssetResourceWithCustody(
        asset: PHAsset,
        into directory: URL,
        index: Int,
        preferJPEGWhenProRAWOff: Bool
    ) async throws -> (picked: JXLPickedPhoto, custody: JXLArchiveAssetCustody) {
        let resources = PHAssetResource.assetResources(for: asset)
        guard let resource = selectAssetResource(for: asset, from: resources, preferJPEGWhenProRAWOff: preferJPEGWhenProRAWOff) else {
            throw JXLError(code: "JXL_INPUT", message: "PHAsset \(asset.localIdentifier) has no readable photo resource.")
        }

        let rawFilename = resource.originalFilename
        let fallbackName = asset.mediaType == .video ? "Video-\(index + 1).mov" : "Photo-\(index + 1).jpg"
        let cleanName = JXLSharedContainer.sanitizeFilename(
            rawFilename.isEmpty ? fallbackName : rawFilename
        )
        let targetURL = directory.appendingPathComponent("\(index)-\(UUID().uuidString.prefix(8))-\(cleanName)", isDirectory: false)
        if FileManager.default.fileExists(atPath: targetURL.path) {
            try? FileManager.default.removeItem(at: targetURL)
        }

        let digest = try await write(resource, to: targetURL)
        let values = try targetURL.resourceValues(forKeys: [.fileSizeKey])
        let byteCount = values.fileSize ?? 0
        guard byteCount > 0 else {
            try? FileManager.default.removeItem(at: targetURL)
            throw JXLError(
                code: "JXL_INPUT",
                plain: "Selected photo '\(cleanName)' is empty or hasn\u{2019}t finished downloading from iCloud."
            )
        }
        JXLScopedFileAccess.normalizeStagedFile(targetURL)
        let albums = fetchContainingUserAlbumIdentifiers(for: asset)

        let headerFallback = (asset.mediaType == .image && (asset.creationDate == nil || asset.location == nil))
            ? extractImageHeaderMetadata(at: targetURL)
            : (creationDate: nil, location: nil)
        let meta = JXLAssetMetadata(
            localIdentifier: asset.localIdentifier,
            originalFilename: cleanName,
            uniformTypeIdentifier: resource.uniformTypeIdentifier,
            creationDate: asset.creationDate ?? headerFallback.creationDate,
            location: asset.location ?? headerFallback.location,
            isFavorite: asset.isFavorite,
            albumLocalIdentifiers: albums
        )

        let identity = JXLArchiveResourceIdentity(
            assetLocalIdentifier: resource.assetLocalIdentifier,
            kind: JXLArchiveResourceKind(photoKitType: resource.type),
            uniformTypeIdentifier: resource.uniformTypeIdentifier,
            originalFilename: rawFilename,
            pixelWidth: resource.pixelWidth,
            pixelHeight: resource.pixelHeight,
            byteCount: byteCount,
            sha256: digest
        )

        let resourceKinds = resources.map { JXLArchiveResourceKind(photoKitType: $0.type) }
        let custody = JXLArchiveAssetCustody(
            mediaTypeIsImage: asset.mediaType == .image,
            mediaSubtypes: asset.mediaSubtypes,
            resources: resourceKinds,
            isLivePhoto: asset.mediaSubtypes.contains(.photoLive),
            hasAdjustments: asset.hasAdjustments,
            adjustmentFormatIdentifier: asset.adjustmentFormatIdentifier,
            modificationDate: asset.modificationDate,
            isBurst: asset.burstIdentifier != nil,
            checkedResource: identity
        )

        let picked = JXLPickedPhoto(
            stagedFileURL: targetURL,
            byteCount: byteCount,
            sha256: digest,
            metadata: meta
        )
        return (picked, custody)
    }

    @discardableResult
    public static func saveJPEGXLFileToPhotoLibrary(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata? = nil,
        removeLocation: Bool = false,
        movie: URL? = nil
    ) async throws -> String {
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            throw JXLError(code: "JXL_IO", plain: "Output file to save no longer exists on disk.")
        }
        let isJXL = JXLSignature.isValidJPEGXL(at: fileURL)
        let isJXLDNG: Bool = {
            guard !isJXL, JXLSignature.isDNG(at: fileURL),
                  let mapped = Log.io.catching("map photo video candidate", { try Data(contentsOf: fileURL, options: .mappedIfSafe) }) else {
                return false
            }
            return JXLDNGConverter.isJXLEncodedDNG(mapped)
        }()
        let isRestoredJPEG = !isJXL && !isJXLDNG && JXLSignature.isJPEG(at: fileURL)
        let isRestoredPNG = !isJXL && !isJXLDNG && !isRestoredJPEG && JXLSignature.isPNG(at: fileURL)

        guard isJXL || isJXLDNG || isRestoredJPEG || isRestoredPNG else {
            throw JXLError(code: "JXL_DECODE", message: "Refused to save invalid image data to Photos.")
        }

        let baseName = ((preferredFilename as NSString).deletingPathExtension).isEmpty
            ? "Image"
            : (preferredFilename as NSString).deletingPathExtension
        let ext: String
        let targetUTI: String
        if isJXLDNG {
            ext = JXLFilesService.preservedDNGExtension(from: preferredFilename)
            targetUTI = JXLUTType.dng.identifier
        } else if isRestoredJPEG {
            ext = "jpg"
            targetUTI = UTType.jpeg.identifier
        } else if isRestoredPNG {
            ext = "png"
            targetUTI = UTType.png.identifier
        } else {
            ext = "jxl"
            targetUTI = JXLUTType.jpegXL.identifier
        }
        let finalName = JXLSharedContainer.sanitizeFilename(baseName) + "." + ext
        return try await commitPhotoFileResource(
            at: fileURL,
            targetUTI: targetUTI,
            finalFilename: finalName,
            metadata: metadata,
            removeLocation: removeLocation,
            movie: movie
        )
    }

    private static func commitPhotoFileResource(
        at fileURL: URL,
        targetUTI: String,
        finalFilename: String,
        metadata: JXLAssetMetadata?,
        removeLocation: Bool,
        movie: URL?
    ) async throws -> String {
        let auth = try await resolveSaveAuthorization(for: metadata)
        if let customPerform = auth.hooks?.performCreation {
            let id = try await customPerform(
                fileURL,
                targetUTI,
                finalFilename,
                metadata,
                removeLocation,
                auth.canAttachAlbums
            )
            JXLAutoAppSavedRegistry.shared.record(id)
            return id
        }

        let createdIdentifierBox = JXLMutexBox<String?>(nil)
        let fileIntoAlbum = JXLPhotosAlbum.shouldFile(
            isOn: JXLPhotosAlbum.isOn(),
            isJPEGXL: targetUTI == JXLUTType.jpegXL.identifier || targetUTI == JXLUTType.dng.identifier,
            access: PHPhotoLibrary.authorizationStatus(for: .readWrite)
        )
        let jpegXLAlbumID = fileIntoAlbum ? JXLPhotosAlbum.existingAlbumIdentifier() : nil
        do {
            try await PHPhotoLibrary.shared().performChanges {
                let creation = PHAssetCreationRequest.forAsset()
                let resOptions = PHAssetResourceCreationOptions()
                resOptions.uniformTypeIdentifier = targetUTI
                resOptions.originalFilename = finalFilename
                resOptions.shouldMoveFile = false
                creation.addResource(with: .photo, fileURL: fileURL, options: resOptions)
                if let movie { creation.addResource(with: .pairedVideo, fileURL: movie, options: nil) }

                if let metadata {
                    if let date = metadata.creationDate {
                        creation.creationDate = date
                    }
                    if !removeLocation, let loc = metadata.location {
                        creation.location = loc
                    }
                    creation.isFavorite = metadata.isFavorite

                    if auth.canAttachAlbums,
                       !metadata.albumLocalIdentifiers.isEmpty,
                       let placeholder = creation.placeholderForCreatedAsset {
                        let collections = PHAssetCollection.fetchAssetCollections(
                            withLocalIdentifiers: metadata.albumLocalIdentifiers,
                            options: nil
                        )
                        collections.enumerateObjects { collection, _, _ in
                            guard collection.canPerform(.addContent) else { return }
                            if let albumChange = PHAssetCollectionChangeRequest(for: collection) {
                                albumChange.addAssets([placeholder] as NSArray)
                            }
                        }
                    }
                }
                if fileIntoAlbum, let placeholder = creation.placeholderForCreatedAsset {
                    JXLPhotosAlbum.file(placeholder, intoAlbumWithIdentifier: jpegXLAlbumID)
                }
                let createdID = creation.placeholderForCreatedAsset?.localIdentifier
                createdIdentifierBox.withLock { $0 = createdID }
            }
        } catch {
            let ns = error as NSError
            if ns.domain == PHPhotosErrorDomain && (ns.code == 3310 || ns.code == 3311) {
                throw JXLError(code: "JXL_PHOTOS_AUTH", words: photosAccessDeniedMessage)
            }
            if ns.domain == PHPhotosErrorDomain && ns.code == 3072 {
                throw CancellationError()
            }
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        guard let id = createdIdentifierBox.withLock({ $0 }), !id.isEmpty else {
            throw JXLError(code: "JXL_IO", message: "Photos did not return a localIdentifier for the saved asset.")
        }
        JXLAutoAppSavedRegistry.shared.record(id)
        return id
    }

    public static func fetchContainingUserAlbumIdentifiers(for asset: PHAsset) -> [String] {
        let collections = PHAssetCollection.fetchAssetCollectionsContaining(asset, with: .album, options: nil)
        var ids: [String] = []
        collections.enumerateObjects { collection, _, _ in
            if collection.canPerform(.addContent) {
                ids.append(collection.localIdentifier)
            }
        }
        return ids
    }

    static func copyItemProviderFileRepresentation(
        provider: NSItemProvider,
        assetIdentifier: String?,
        into directory: URL,
        index: Int,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> JXLPickedPhoto {
        let preferredType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: true
        )

        let suggestedName = provider.suggestedName ?? "Photo-\(index + 1)"

        let progressBox = JXLCancelHandleSlot<Progress> { prog in
            prog.cancel()
        }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JXLPickedPhoto, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: preferredType) { tempURL, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else if JXLDiskSpace.isOutOfSpaceError(error) {
                            gate.resume(throwing: JXLError(code: "JXL_DISK_FULL", words: JXLDiskSpace.outOfSpaceMessage))
                        } else if isICloudDownloadError(error) {
                            gate.resume(throwing: JXLError(code: "JXL_ICLOUD", words: describePhotoLoadError(error)))
                        } else {
                            gate.resume(throwing: JXLError(code: "JXL_IO", message: "Picker file representation failed: \(error.localizedDescription)"))
                        }
                        return
                    }
                guard let tempURL else {
                    gate.resume(throwing: JXLError(code: "JXL_INPUT", message: "Picker returned no file URL."))
                    return
                }
                do {
                    let ext = tempURL.pathExtension.isEmpty
                        ? (UTType(preferredType)?.preferredFilenameExtension ?? "jpg")
                        : tempURL.pathExtension
                    let base = (suggestedName as NSString).deletingPathExtension
                    let fileName = JXLSharedContainer.sanitizeFilename("\(base).\(ext)")
                    let sourceSize = Int64(Log.io.catching("read picker photo size", { try tempURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0)
                    try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize, at: directory)
                    let staged = directory.appendingPathComponent("\(index)-\(UUID().uuidString.prefix(8))-\(fileName)", isDirectory: false)
                    do {
                        try FileManager.default.copyItem(at: tempURL, to: staged)
                    } catch {
                        try? FileManager.default.removeItem(at: staged)
                        throw JXLDiskSpace.normalizeWriteError(error)
                    }
                    let size = (try staged.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
                    guard size > 0 else {
                        try? FileManager.default.removeItem(at: staged)
                        throw JXLError(
                            code: "JXL_INPUT",
                            plain: "Selected photo '\(fileName)' is empty or hasn\u{2019}t finished downloading from iCloud."
                        )
                    }
                    JXLScopedFileAccess.normalizeStagedFile(staged)
                    let digest = try JXLDigest.sha256Hex(fileAt: staged)
                    let meta = fallbackAssetMetadata(
                        at: staged,
                        originalFilename: fileName,
                        uniformTypeIdentifier: preferredType,
                        localIdentifier: assetIdentifier
                    )
                    gate.resume(returning: JXLPickedPhoto(
                        stagedFileURL: staged,
                        byteCount: size,
                        sha256: digest,
                        metadata: meta
                    ))
                } catch {
                    gate.resume(throwing: error)
                }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }
}
