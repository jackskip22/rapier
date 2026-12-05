// SPDX-License-Identifier: MIT
// Full-quality PhotoKit intake (`PHPickerConfiguration` with `.current` representation + untouched
// `PHAssetResourceManager` original stream) and PhotoKit `.jxl` / DNG 1.7 / restored image saving
// preserving original filename, `creationDate`, `location` (unless removed), `isFavorite`, and user albums.
import CoreLocation
import Foundation
import Photos
import PhotosUI
import SwiftUI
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

private final class JXLAtomicCancelBox<Handle>: @unchecked Sendable {
    private let lock = NSLock()
    private var handle: Handle?
    private var canceled = false
    private let cancelAction: (Handle) -> Void

    init(cancelAction: @escaping (Handle) -> Void) {
        self.cancelAction = cancelAction
    }

    func install(_ newHandle: Handle) {
        var immediateCancel = false
        lock.lock()
        if canceled {
            immediateCancel = true
        } else {
            handle = newHandle
        }
        lock.unlock()
        if immediateCancel {
            cancelAction(newHandle)
        }
    }

    func cancel() {
        var existing: Handle?
        lock.lock()
        if !canceled {
            canceled = true
            existing = handle
            handle = nil
        }
        lock.unlock()
        if let existing {
            cancelAction(existing)
        }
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

public enum JXLPhotosService {
    /// Configures `PHPickerViewController` to deliver original untouched image files (`.current`, never downscaled or re-encoded).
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
        onItemLoaded: (@Sendable (JXLPickedPhoto) async -> Void)? = nil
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

        do {
            let report = try await loadBatchWithResilience(
                results,
                loader: { index, result in
                    if canQueryLibrary,
                       let assetId = result.assetIdentifier,
                       let asset = PHAsset.fetchAssets(withLocalIdentifiers: [assetId], options: nil).firstObject {
                        return try await exportOriginalAssetResource(asset: asset, into: stagingDir, index: index)
                    }
                    return try await copyItemProviderFileRepresentation(
                        provider: result.itemProvider,
                        assetIdentifier: result.assetIdentifier,
                        into: stagingDir,
                        index: index
                    )
                },
                onItemLoaded: onItemLoaded
            )
            if report.loaded.isEmpty {
                try? FileManager.default.removeItem(at: stagingDir)
            }
            return report
        } catch {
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
        let cancelBox = JXLAtomicCancelBox<PHAssetResourceDataRequestID> { reqID in
            PHAssetResourceManager.default().cancelDataRequest(reqID)
        }
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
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
                            cont.resume(throwing: JXLDiskSpace.normalizeWriteError(writeErr))
                        } else if let error {
                            if (error as NSError).code == NSUserCancelledError {
                                cont.resume(throwing: CancellationError())
                            } else if JXLDiskSpace.isOutOfSpaceError(error) {
                                cont.resume(throwing: JXLError(code: "JXL_DISK_FULL", message: JXLDiskSpace.outOfSpaceMessage))
                            } else if isICloudDownloadError(error) {
                                cont.resume(throwing: JXLError(code: "JXL_ICLOUD", message: describePhotoLoadError(error)))
                            } else {
                                cont.resume(throwing: JXLError(code: "JXL_IO", message: "PhotoKit resource read failed: \(error.localizedDescription)"))
                            }
                        } else {
                            cont.resume()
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
        let digest = try JXLDigest.sha256Hex(fileAt: targetURL)
        let albums = fetchContainingUserAlbumIdentifiers(for: asset)

        let meta = JXLAssetMetadata(
            localIdentifier: asset.localIdentifier,
            originalFilename: cleanName,
            uniformTypeIdentifier: resource.uniformTypeIdentifier,
            creationDate: asset.creationDate,
            location: asset.location,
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

    /// Saves a `.jxl`, JPEG-XL-inside-DNG 1.7, or restored `.jpg` / `.png` file into the Photos library,
    /// preserving filename, creationDate, favorite flag, user albums, and GPS location unless `removeLocation` is set.
    @discardableResult
    public static func saveJPEGXLToPhotoLibrary(
        jxlData: Data,
        preferredFilename: String,
        metadata: JXLAssetMetadata? = nil,
        removeLocation: Bool = false
    ) async throws -> String {
        let isJXL = JXLSignature.isValidJPEGXL(jxlData)
        let isJXLDNG = !isJXL && JXLDNGConverter.isJXLEncodedDNG(jxlData)
        let isRestoredJPEG = !isJXL && !isJXLDNG && JXLSignature.isJPEG(jxlData)
        let isRestoredPNG = !isJXL && !isJXLDNG && !isRestoredJPEG
            && jxlData.count >= 8
            && jxlData.starts(with: [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])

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

        let tempDir = FileManager.default.temporaryDirectory
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(jxlData.count), at: tempDir)
        let tempURL = tempDir
            .appendingPathComponent("save-\(UUID().uuidString.lowercased())-\(finalName)", isDirectory: false)
        do {
            try jxlData.write(to: tempURL, options: .atomic)
        } catch {
            try? FileManager.default.removeItem(at: tempURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        defer { try? FileManager.default.removeItem(at: tempURL) }

        var createdIdentifier: String?
        do {
        try await PHPhotoLibrary.shared().performChanges {
            let creation = PHAssetCreationRequest.forAsset()
            let resOptions = PHAssetResourceCreationOptions()
            resOptions.uniformTypeIdentifier = targetUTI
            resOptions.originalFilename = finalName
            resOptions.shouldMoveFile = false
            creation.addResource(with: .photo, fileURL: tempURL, options: resOptions)

            if let metadata {
                if let date = metadata.creationDate {
                    creation.creationDate = date
                }
                if !removeLocation, let loc = metadata.location {
                    creation.location = loc
                }
                creation.isFavorite = metadata.isFavorite

                if !metadata.albumLocalIdentifiers.isEmpty,
                   let placeholder = creation.placeholderForCreatedAsset {
                    let collections = PHAssetCollection.fetchAssetCollections(
                        withLocalIdentifiers: metadata.albumLocalIdentifiers,
                        options: nil
                    )
                    collections.enumerateObjects { collection, _, _ in
                        if let albumChange = PHAssetCollectionChangeRequest(for: collection) {
                            albumChange.addAssets([placeholder] as NSArray)
                        }
                    }
                }
            }
            createdIdentifier = creation.placeholderForCreatedAsset?.localIdentifier
        }
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        guard let id = createdIdentifier, !id.isEmpty else {
            throw JXLError(code: "JXL_IO", message: "Photos did not return a localIdentifier for the saved asset.")
        }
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

    private static func copyItemProviderFileRepresentation(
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

        let progressBox = JXLAtomicCancelBox<Progress> { prog in
            prog.cancel()
        }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JXLPickedPhoto, Error>) in
                let progress = provider.loadFileRepresentation(forTypeIdentifier: preferredType) { tempURL, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            cont.resume(throwing: CancellationError())
                        } else if JXLDiskSpace.isOutOfSpaceError(error) {
                            cont.resume(throwing: JXLError(code: "JXL_DISK_FULL", message: JXLDiskSpace.outOfSpaceMessage))
                        } else if isICloudDownloadError(error) {
                            cont.resume(throwing: JXLError(code: "JXL_ICLOUD", message: describePhotoLoadError(error)))
                        } else {
                            cont.resume(throwing: JXLError(code: "JXL_IO", message: "Picker file representation failed: \(error.localizedDescription)"))
                        }
                        return
                    }
                guard let tempURL else {
                    cont.resume(throwing: JXLError(code: "JXL_INPUT", message: "Picker returned no file URL."))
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
                    let digest = try JXLDigest.sha256Hex(fileAt: staged)
                    let meta = JXLAssetMetadata(
                        localIdentifier: assetIdentifier,
                        originalFilename: fileName,
                        uniformTypeIdentifier: preferredType
                    )
                    cont.resume(returning: JXLPickedPhoto(
                        stagedFileURL: staged,
                        byteCount: size,
                        sha256: digest,
                        metadata: meta
                    ))
                } catch {
                    cont.resume(throwing: error)
                }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }
}
