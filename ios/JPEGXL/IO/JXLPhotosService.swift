// SPDX-License-Identifier: MIT
// Full-quality PhotoKit intake (`PHPickerConfiguration` with `.current` representation + untouched
// `PHAssetResourceManager` original stream) and PhotoKit `.jxl` / DNG 1.7 / restored image saving
// preserving original filename, `creationDate`, `location` (unless removed), `isFavorite`, and user albums.
import CoreLocation
import Foundation
import ImageIO
import os
import Photos
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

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
    public let resources: [JXLArchiveResourceKind]
    public let isLivePhoto: Bool
    public let hasAdjustments: Bool
    public let adjustmentFormatIdentifier: String?
    public let modificationDate: Date?
    public let checkedResource: JXLArchiveResourceIdentity

    public init(
        mediaTypeIsImage: Bool = true,
        resources: [JXLArchiveResourceKind] = [.photo],
        isLivePhoto: Bool = false,
        hasAdjustments: Bool = false,
        adjustmentFormatIdentifier: String? = nil,
        modificationDate: Date? = nil,
        checkedResource: JXLArchiveResourceIdentity
    ) {
        self.mediaTypeIsImage = mediaTypeIsImage
        self.resources = resources
        self.isLivePhoto = isLivePhoto
        self.hasAdjustments = hasAdjustments
        self.adjustmentFormatIdentifier = adjustmentFormatIdentifier
        self.modificationDate = modificationDate
        self.checkedResource = checkedResource
    }

    public var qualificationFailureReason: String? {
        if !mediaTypeIsImage {
            return "non-image-asset"
        }
        if isLivePhoto
            || resources.contains(.pairedVideo)
            || resources.contains(.fullSizePairedVideo)
            || resources.contains(.adjustmentBasePairedVideo) {
            return "live-photo"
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
        if resources.count != 1 || resources.first != .photo || checkedResource.kind != .photo {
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

    public func isUnchangedForDeletion(atMove current: JXLArchiveAssetCustody) -> Bool {
        guard isQualifiedSingleUntouchedPhoto, current.isQualifiedSingleUntouchedPhoto else {
            return false
        }
        return self == current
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

private final class JXLStreamingFileWriter: @unchecked Sendable {
    private let lock = NSLock()
    private let fileURL: URL
    private let handle: FileHandle
    private var closed = false
    private var writeError: Error?

    init(fileURL: URL) throws {
        self.fileURL = fileURL
        if FileManager.default.fileExists(atPath: fileURL.path) {
            try? FileManager.default.removeItem(at: fileURL)
        }
        guard FileManager.default.createFile(atPath: fileURL.path, contents: nil) else {
            throw JXLError(code: "JXL_IO", message: "Could not create staged file at \(fileURL.lastPathComponent).")
        }
        do {
            self.handle = try FileHandle(forWritingTo: fileURL)
        } catch {
            try? FileManager.default.removeItem(at: fileURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    func append(_ data: Data) -> Bool {
        lock.lock()
        defer { lock.unlock() }
        if closed || writeError != nil {
            return false
        }
        do {
            try handle.write(contentsOf: data)
            return true
        } catch {
            writeError = error
            return false
        }
    }

    func finish(removeFile: Bool) -> Error? {
        lock.lock()
        if !closed {
            closed = true
            try? handle.close()
        }
        let err = writeError
        lock.unlock()
        if removeFile || err != nil {
            try? FileManager.default.removeItem(at: fileURL)
        }
        return err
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

/// Guards slow iCloud picker downloads across app backgrounding using `UIApplication.beginBackgroundTask`,
/// guaranteeing atomic once-only `endBackgroundTask` cleanup on completion, expiration, or `deinit`.
public final class JXLBackgroundDownloadLease: @unchecked Sendable {
    private let stateLock = OSAllocatedUnfairLock<UIBackgroundTaskIdentifier>(initialState: .invalid)
    private let endHandler: @Sendable (UIBackgroundTaskIdentifier) -> Void

    private init(
        endHandler: @escaping @Sendable (UIBackgroundTaskIdentifier) -> Void
    ) {
        self.endHandler = endHandler
    }

    @MainActor
    public static func acquire(name: String = "app.jpegxl.icloud-download") -> JXLBackgroundDownloadLease {
        let hooks = JXLPhotosService.currentBackgroundTaskHooks()
        let endFn: @Sendable (UIBackgroundTaskIdentifier) -> Void = hooks?.endTask ?? { taskID in
            Task { @MainActor in
                UIApplication.shared.endBackgroundTask(taskID)
            }
        }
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
            let alreadyEnded = lease.stateLock.withLock { slot -> Bool in
                slot = id
                return false
            }
            _ = alreadyEnded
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
    public static let photosAccessDeniedMessage = "Allow Photos access in Settings to save images."
    private static let saveHooksLock = OSAllocatedUnfairLock<JXLPhotosSaveHooks?>(initialState: nil)

    public static func setSaveHooksForTesting(_ hooks: JXLPhotosSaveHooks?) {
        saveHooksLock.withLock { $0 = hooks }
    }

    private static let backgroundTaskHooksLock = OSAllocatedUnfairLock<JXLPhotosBackgroundTaskHooks?>(initialState: nil)

    public static func setBackgroundTaskHooksForTesting(_ hooks: JXLPhotosBackgroundTaskHooks?) {
        backgroundTaskHooksLock.withLock { $0 = hooks }
    }

    static func currentBackgroundTaskHooks() -> JXLPhotosBackgroundTaskHooks? {
        backgroundTaskHooksLock.withLock { $0 }
    }

    static func resolveSaveAuthorization(
        for metadata: JXLAssetMetadata?
    ) async throws -> (canAttachAlbums: Bool, hooks: JXLPhotosSaveHooks?) {
        let hooks = saveHooksLock.withLock { $0 }
        let readStatus: (PHAccessLevel) -> PHAuthorizationStatus = hooks?.authorizationStatus ?? { level in
            PHPhotoLibrary.authorizationStatus(for: level)
        }
        let askStatus: (PHAccessLevel) async -> PHAuthorizationStatus = hooks?.requestAuthorization ?? { level in
            await PHPhotoLibrary.requestAuthorization(for: level)
        }

        var addStatus = readStatus(.addOnly)
        if addStatus == .notDetermined {
            addStatus = await askStatus(.addOnly)
        }
        switch addStatus {
        case .authorized, .limited:
            break
        case .denied, .restricted, .notDetermined:
            throw JXLError(code: "JXL_PHOTOS_AUTH", message: photosAccessDeniedMessage)
        @unknown default:
            throw JXLError(code: "JXL_PHOTOS_AUTH", message: photosAccessDeniedMessage)
        }

        let rwStatus = readStatus(.readWrite)
        let canAttach = !(metadata?.albumLocalIdentifiers.isEmpty ?? true)
            && (rwStatus == .authorized || rwStatus == .limited)
        return (canAttach, hooks)
    }
    /// Configures `PHPickerViewController` to deliver original untouched image files (`.current`, never downscaled or re-encoded).
    /// Extracts capture `creationDate` and GPS `CLLocation` directly from image file headers via ImageIO
    /// without decoding pixels or requiring PhotoKit `.readWrite` authorization.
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
        let digits = raw.dropFirst().split(separator: ":")
        guard digits.count == 2,
              let hours = Int(digits[0]),
              let mins = Int(digits[1]),
              hours >= 0, hours <= 14, mins >= 0, mins < 60 else {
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

    public static func makeFullQualityPickerConfiguration(selectionLimit: Int = 0) -> PHPickerConfiguration {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = selectionLimit
        config.selection = .ordered
        config.filter = .images
        config.preferredAssetRepresentationMode = .current
        return config
    }

    /// Translates PhotoKit, NSItemProvider, and NSURLError iCloud/network errors into clear user-facing messages.
    public static func describePhotoLoadError(_ error: Error) -> String {
        if JXLDiskSpace.isOutOfSpaceError(error) {
            return JXLDiskSpace.outOfSpaceMessage
        }
        if let jxl = error as? JXLError {
            return jxl.message
        }
        let ns = error as NSError
        if isICloudDownloadError(ns) {
            return "Could not download photo from iCloud. Connect to the internet or download the original in Photos first."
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

    /// Resolves picked items resiliently so unreachable iCloud photos never discard local photos in the same batch.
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

    /// Resolves picked `PHPickerResult` items to staged disk files at full original quality off the main thread.
    public static func loadFullQualityResults(
        _ results: [PHPickerResult],
        onItemLoaded: (@Sendable (JXLPickedPhoto) async -> Void)? = nil
    ) async throws -> [JXLPickedPhoto] {
        let report = try await loadFullQualityResultsReport(results, onItemLoaded: onItemLoaded)
        if report.loaded.isEmpty, let msg = report.firstFailureMessage {
            throw JXLError(code: "JXL_ICLOUD", message: msg)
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
        if let jxl = error as? JXLError, jxl.code == "JXL_ICLOUD" || jxl.code == "JXL_DISK_FULL" {
            return false
        }
        return true
    }

    static func resolvePickedPhotoWithFallback(
        canQueryLibrary: Bool,
        assetIdentifier: String?,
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
        _ result: PHPickerResult,
        index: Int,
        canQueryLibrary: Bool,
        into stagingDir: URL
    ) async throws -> JXLPickedPhoto {
        try await resolvePickedPhotoWithFallback(
            canQueryLibrary: canQueryLibrary,
            assetIdentifier: result.assetIdentifier,
            exportFromPhotoKit: {
                guard let assetId = result.assetIdentifier,
                      let asset = PHAsset.fetchAssets(withLocalIdentifiers: [assetId], options: nil).firstObject else {
                    return nil
                }
                return try await exportOriginalAssetResource(asset: asset, into: stagingDir, index: index)
            },
            exportFromItemProvider: {
                try await copyItemProviderFileRepresentation(
                    provider: result.itemProvider,
                    assetIdentifier: result.assetIdentifier,
                    into: stagingDir,
                    index: index
                )
            }
        )
    }

    public static func loadFullQualityResultsReport(
        _ results: [PHPickerResult],
        onItemLoaded: (@Sendable (JXLPickedPhoto) async -> Void)? = nil
    ) async throws -> JXLPhotoBatchLoadReport {
        guard !results.isEmpty else {
            return JXLPhotoBatchLoadReport(loaded: [], failedCount: 0, firstFailureMessage: nil)
        }
        let stagingDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.picker-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)

        let authStatus = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        let canQueryLibrary = (authStatus == .authorized || authStatus == .limited)
        let bgTask = await MainActor.run { JXLBackgroundTask(operation: "import") }

        let downloadTask = Task {
            try await loadBatchWithResilience(
                results,
                loader: { index, result in
                    try await loadSinglePickedResult(
                        result,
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
                            title: "Importing Photos",
                            subtitle: "\(completed) / \(total)"
                        )
                    }
                }
            )
        }

        await MainActor.run {
            bgTask.start(
                title: "Importing Photos",
                subtitle: "0 / \(results.count)"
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

    /// Exports a `PHAsset`'s exact primary photo data + library metadata to a temporary file.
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

    /// Exports an archive candidate resource along with the asset's complete PhotoKit custody snapshot.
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

    /// Re-inspects the live PhotoKit asset and streams its resource to verify unchanged identity, size, and modification.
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

    private static func exportAssetResourceWithCustody(
        asset: PHAsset,
        into directory: URL,
        index: Int,
        preferJPEGWhenProRAWOff: Bool
    ) async throws -> (picked: JXLPickedPhoto, custody: JXLArchiveAssetCustody) {
        let resources = PHAssetResource.assetResources(for: asset)
        guard let resource = selectPhotoResource(from: resources, preferJPEGWhenProRAWOff: preferJPEGWhenProRAWOff) else {
            throw JXLError(code: "JXL_INPUT", message: "PHAsset \(asset.localIdentifier) has no readable photo resource.")
        }

        let rawFilename = resource.originalFilename
        let cleanName = JXLSharedContainer.sanitizeFilename(
            rawFilename.isEmpty ? "Photo-\(index + 1).jpg" : rawFilename
        )
        let targetURL = directory.appendingPathComponent("\(index)-\(UUID().uuidString.prefix(8))-\(cleanName)", isDirectory: false)
        if FileManager.default.fileExists(atPath: targetURL.path) {
            try? FileManager.default.removeItem(at: targetURL)
        }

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
                                gate.resume(throwing: JXLError(code: "JXL_DISK_FULL", message: JXLDiskSpace.outOfSpaceMessage))
                            } else if isICloudDownloadError(error) {
                                gate.resume(throwing: JXLError(code: "JXL_ICLOUD", message: describePhotoLoadError(error)))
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

        let values = try targetURL.resourceValues(forKeys: [.fileSizeKey])
        let byteCount = values.fileSize ?? 0
        guard byteCount > 0 else {
            try? FileManager.default.removeItem(at: targetURL)
            throw JXLError(
                code: "JXL_INPUT",
                message: "Selected photo '\(cleanName)' is empty or hasn\u{2019}t finished downloading from iCloud."
            )
        }
        JXLScopedFileAccess.normalizeStagedFile(targetURL)
        let digest = try JXLDigest.sha256Hex(fileAt: targetURL)
        let albums = fetchContainingUserAlbumIdentifiers(for: asset)

        let headerFallback = (asset.creationDate == nil || asset.location == nil)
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
            resources: resourceKinds,
            isLivePhoto: asset.mediaSubtypes.contains(.photoLive),
            hasAdjustments: asset.hasAdjustments,
            adjustmentFormatIdentifier: asset.adjustmentFormatIdentifier,
            modificationDate: asset.modificationDate,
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

    /// Commits an already-written `.jxl`, JPEG-XL-inside-DNG 1.7, `.jpg`, or `.png` file on disk directly to Photos
    /// without reading full file bytes into memory or creating a duplicate temporary copy.
    @discardableResult
    public static func saveJPEGXLFileToPhotoLibrary(
        fileURL: URL,
        preferredFilename: String,
        metadata: JXLAssetMetadata? = nil,
        removeLocation: Bool = false
    ) async throws -> String {
        guard FileManager.default.fileExists(atPath: fileURL.path) else {
            throw JXLError(code: "JXL_IO", message: "Output file to save no longer exists on disk.")
        }
        let isJXL = JXLSignature.isValidJPEGXL(at: fileURL)
        let isJXLDNG: Bool = {
            guard !isJXL, JXLSignature.isDNG(at: fileURL),
                  let mapped = try? Data(contentsOf: fileURL, options: .mappedIfSafe) else {
                return false
            }
            return JXLDNGConverter.isJXLEncodedDNG(mapped)
        }()
        let isRestoredJPEG = !isJXL && !isJXLDNG && JXLSignature.isJPEG(at: fileURL)
        let isRestoredPNG: Bool = {
            guard !isJXL && !isJXLDNG && !isRestoredJPEG,
                  let handle = try? FileHandle(forReadingFrom: fileURL) else {
                return false
            }
            defer { try? handle.close() }
            guard let head = try? handle.read(upToCount: 8), head.count == 8 else { return false }
            return head.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        }()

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
            removeLocation: removeLocation
        )
    }

    private static func commitPhotoFileResource(
        at fileURL: URL,
        targetUTI: String,
        finalFilename: String,
        metadata: JXLAssetMetadata?,
        removeLocation: Bool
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

        var createdIdentifier: String?
        // The JPEG XL album (his 9 Dec words): off by default; JPEG XL and DNG-with-JPEG-XL saves only.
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
                createdIdentifier = creation.placeholderForCreatedAsset?.localIdentifier
            }
        } catch {
            let ns = error as NSError
            if ns.domain == PHPhotosErrorDomain && (ns.code == 3310 || ns.code == 3311) {
                throw JXLError(code: "JXL_PHOTOS_AUTH", message: photosAccessDeniedMessage)
            }
            if ns.domain == PHPhotosErrorDomain && ns.code == 3072 {
                throw CancellationError()
            }
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        guard let id = createdIdentifier, !id.isEmpty else {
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
        index: Int
    ) async throws -> JXLPickedPhoto {
        let preferredType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: false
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
                            gate.resume(throwing: JXLError(code: "JXL_DISK_FULL", message: JXLDiskSpace.outOfSpaceMessage))
                        } else if isICloudDownloadError(error) {
                            gate.resume(throwing: JXLError(code: "JXL_ICLOUD", message: describePhotoLoadError(error)))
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
                    let sourceSize = Int64((try? tempURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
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
                            message: "Selected photo '\(fileName)' is empty or hasn\u{2019}t finished downloading from iCloud."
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
