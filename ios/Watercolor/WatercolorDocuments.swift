// SPDX-License-Identifier: AGPL-3.0-only
// Owns native file open, Save As, in-place security-scoped save, export, share sheet,
// recent files, persisted per-window bound file state across app termination (including
// temporarily unavailable external providers), process-wide live staging protection across
// multiple windows, durable `document.saveResult` receipts, and `RapierIntake` chunk delivery.
import CoreGraphics
import CryptoKit
import Darwin
import Foundation
import ImageIO
import LinkPresentation
import UIKit
import UniformTypeIdentifiers

// Process-wide registry of live `rapier-transfer-*` staging directories across all open scenes/windows
// so a memory-warning or background sweep in Window A never deletes an aged active Save, Export, or
// Share source still open in Window B.
final class LiveStagingRegistry: @unchecked Sendable {
    static let shared = LiveStagingRegistry()

    private let lock = NSLock()
    private var pathsByOwner: [UUID: Set<String>] = [:]
    private var namesByOwner: [UUID: Set<String>] = [:]

    static func canonicalPath(for url: URL) -> String {
        url.resolvingSymlinksInPath().standardizedFileURL.path
    }

    func register(_ url: URL, owner: UUID) {
        let path = Self.canonicalPath(for: url)
        let name = url.lastPathComponent
        lock.lock()
        pathsByOwner[owner, default: []].insert(path)
        if !name.isEmpty {
            namesByOwner[owner, default: []].insert(name)
        }
        lock.unlock()
    }

    func unregister(_ url: URL, owner: UUID) {
        let path = Self.canonicalPath(for: url)
        let name = url.lastPathComponent
        lock.lock()
        pathsByOwner[owner]?.remove(path)
        if pathsByOwner[owner]?.isEmpty == true {
            pathsByOwner.removeValue(forKey: owner)
        }
        namesByOwner[owner]?.remove(name)
        if namesByOwner[owner]?.isEmpty == true {
            namesByOwner.removeValue(forKey: owner)
        }
        lock.unlock()
    }

    func unregisterAll(owner: UUID) -> [String] {
        lock.lock()
        let remaining = Array(pathsByOwner.removeValue(forKey: owner) ?? [])
        namesByOwner.removeValue(forKey: owner)
        lock.unlock()
        return remaining
    }

    func isProtected(_ url: URL) -> Bool {
        let path = Self.canonicalPath(for: url)
        let name = url.lastPathComponent
        lock.lock()
        defer { lock.unlock() }
        for paths in pathsByOwner.values where paths.contains(path) {
            return true
        }
        if !name.isEmpty {
            for names in namesByOwner.values where names.contains(name) {
                return true
            }
        }
        return false
    }
}

enum WatercolorStudioImportMode: String, Equatable, Sendable {
    case brushTip
    case canvasImage
}

struct PreparedStudioImport: Equatable, Sendable {
    let name: String
    let mime: String
    let data: Data
    let pixelWidth: Int
    let pixelHeight: Int
    let wasDownsampled: Bool
}

enum WatercolorImageAdmission {
    static let maxCanvasImagePixelDimension = 4096
    static let maxBrushTipPixelDimension = 1024
    static let maxDirectPassthroughImageBytes = 3 * 1024 * 1024
    static let maxEncodedBridgeImageBytes = 4_500_000
    static let maxStudioVectorOrJSONBytes = 4 * 1024 * 1024
    static let backgroundInterruptedMessage = "Import stopped when Watercolor moved to the background. Try again."

    private static let rasterIntakeExtensions: Set<String> = [
        "png", "jpg", "jpeg", "heic", "heif", "avif", "tif", "tiff", "bmp", "dng", "raw"
    ]
    private static let transcodeAlwaysIntakeExtensions: Set<String> = [
        "heic", "heif", "tif", "tiff", "bmp", "dng", "raw"
    ]

    static func prepareStudioImport(
        from url: URL,
        mode: WatercolorStudioImportMode
    ) throws -> PreparedStudioImport {
        try Task.checkCancellation()
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }

        if (try? url.resourceValues(forKeys: [.isUbiquitousItemKey]).isUbiquitousItem) == true {
            try? FileManager.default.startDownloadingUbiquitousItem(at: url)
        }

        var coordError: NSError?
        var result: Result<PreparedStudioImport, Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordError) { actualURL in
            result = Result {
                try Task.checkCancellation()
                let values = try? actualURL.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
                if values?.isDirectory == true {
                    throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
                }
                if let fileSize = values?.fileSize, fileSize == 0 {
                    throw Self.failure(WatercolorDocuments.emptyFileMessage)
                }

                let ext = actualURL.pathExtension.lowercased()
                let rawName = actualURL.lastPathComponent.isEmpty ? "Picture" : actualURL.lastPathComponent

                if mode == .brushTip && ext == "json" {
                    let data = try WatercolorDocuments.coordinatedRead(
                        from: actualURL,
                        maxBytes: Self.maxStudioVectorOrJSONBytes
                    )
                    guard !data.isEmpty else {
                        throw Self.failure(WatercolorDocuments.emptyFileMessage)
                    }
                    guard (try? JSONSerialization.jsonObject(with: data)) != nil else {
                        throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
                    }
                    return PreparedStudioImport(
                        name: rawName,
                        mime: "application/json",
                        data: data,
                        pixelWidth: 0,
                        pixelHeight: 0,
                        wasDownsampled: false
                    )
                }

                if mode == .canvasImage && ext == "svg" {
                    let data = try WatercolorDocuments.coordinatedRead(
                        from: actualURL,
                        maxBytes: Self.maxStudioVectorOrJSONBytes
                    )
                    guard !data.isEmpty else {
                        throw Self.failure(WatercolorDocuments.emptyFileMessage)
                    }
                    guard let text = String(data: data, encoding: .utf8),
                          text.localizedCaseInsensitiveContains("<svg") else {
                        throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
                    }
                    return PreparedStudioImport(
                        name: rawName,
                        mime: "image/svg+xml",
                        data: data,
                        pixelWidth: 0,
                        pixelHeight: 0,
                        wasDownsampled: false
                    )
                }

                let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
                guard let source = CGImageSourceCreateWithURL(actualURL as CFURL, sourceOptions as CFDictionary),
                      CGImageSourceGetCount(source) > 0 else {
                    if mode == .canvasImage && ext == "jxl" {
                        let data = try WatercolorDocuments.coordinatedRead(
                            from: actualURL,
                            maxBytes: Self.maxDirectPassthroughImageBytes
                        )
                        guard !data.isEmpty else {
                            throw Self.failure(WatercolorDocuments.emptyFileMessage)
                        }
                        let classified = WatercolorDocuments.classifyIntakeType(for: actualURL, data: data)
                        if classified.supported && classified.mime == "image/jxl" {
                            return PreparedStudioImport(
                                name: rawName,
                                mime: "image/jxl",
                                data: data,
                                pixelWidth: 0,
                                pixelHeight: 0,
                                wasDownsampled: false
                            )
                        }
                    }
                    throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
                }

                let props = CGImageSourceCopyPropertiesAtIndex(
                    source,
                    0,
                    sourceOptions as CFDictionary
                ) as? [CFString: Any]
                let pixelWidth = (props?[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
                let pixelHeight = (props?[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
                let hasAlphaProp = (props?[kCGImagePropertyHasAlpha] as? Bool) == true
                let maxDim = mode == .brushTip ? Self.maxBrushTipPixelDimension : Self.maxCanvasImagePixelDimension
                let longestSide = max(pixelWidth, pixelHeight)

                try Task.checkCancellation()

                if mode == .canvasImage,
                   longestSide > 0 && longestSide <= maxDim,
                   let directMime = Self.directWebImageMime(forExtension: ext),
                   (values?.fileSize ?? Int.max) <= Self.maxDirectPassthroughImageBytes {
                    let rawData = try Data(contentsOf: actualURL, options: [.mappedIfSafe])
                    if rawData.isEmpty {
                        throw Self.failure(WatercolorDocuments.emptyFileMessage)
                    }
                    if rawData.count <= Self.maxDirectPassthroughImageBytes {
                        return PreparedStudioImport(
                            name: rawName,
                            mime: directMime,
                            data: rawData,
                            pixelWidth: pixelWidth,
                            pixelHeight: pixelHeight,
                            wasDownsampled: false
                        )
                    }
                }

                let targetMax = max(64, min(maxDim, longestSide > 0 ? longestSide : maxDim))
                let encoded = try Self.downsampleAndEncode(
                    source: source,
                    originalName: rawName,
                    preferPNG: mode == .brushTip || hasAlphaProp || ext == "png",
                    maxPixelSize: targetMax,
                    maxEncodedBytes: Self.maxEncodedBridgeImageBytes
                )
                let didDownsample = longestSide > max(encoded.width, encoded.height)
                return PreparedStudioImport(
                    name: encoded.name,
                    mime: encoded.mime,
                    data: encoded.data,
                    pixelWidth: encoded.width,
                    pixelHeight: encoded.height,
                    wasDownsampled: didDownsample
                )
            }
        }
        if let coordError { throw coordError }
        guard let result else {
            throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
        }
        return try result.get()
    }

    static func prepareOversizedRasterForIntakeIfNeeded(
        at url: URL,
        maxPixelDimension: Int = WatercolorImageAdmission.maxCanvasImagePixelDimension
    ) throws -> (data: Data, mime: String, name: String)? {
        let ext = url.pathExtension.lowercased()
        guard rasterIntakeExtensions.contains(ext) else { return nil }

        var coordError: NSError?
        var outcome: Result<(data: Data, mime: String, name: String)?, Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordError) { actualURL in
            outcome = Result {
                let values = try? actualURL.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey])
                if values?.isDirectory == true {
                    throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
                }
                if let fileSize = values?.fileSize, fileSize == 0 {
                    throw Self.failure(WatercolorDocuments.emptyFileMessage)
                }

                let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
                guard let source = CGImageSourceCreateWithURL(actualURL as CFURL, sourceOptions as CFDictionary),
                      CGImageSourceGetCount(source) > 0 else {
                    return nil
                }
                let props = CGImageSourceCopyPropertiesAtIndex(
                    source,
                    0,
                    sourceOptions as CFDictionary
                ) as? [CFString: Any]
                let width = (props?[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
                let height = (props?[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
                let hasAlpha = (props?[kCGImagePropertyHasAlpha] as? Bool) == true
                let longest = max(width, height)
                let fileBytes = values?.fileSize ?? 0

                let needsDownsample = longest > maxPixelDimension ||
                    fileBytes > 24 * 1024 * 1024 ||
                    transcodeAlwaysIntakeExtensions.contains(ext)
                guard needsDownsample else {
                    return nil
                }

                let rawName = actualURL.lastPathComponent.isEmpty ? "Picture.jpg" : actualURL.lastPathComponent
                let targetMax = max(64, min(maxPixelDimension, longest > 0 ? longest : maxPixelDimension))
                let encoded = try Self.downsampleAndEncode(
                    source: source,
                    originalName: rawName,
                    preferPNG: hasAlpha || ext == "png",
                    maxPixelSize: targetMax,
                    maxEncodedBytes: 24 * 1024 * 1024
                )
                return (encoded.data, encoded.mime, encoded.name)
            }
        }
        if let coordError { throw coordError }
        guard let outcome else { return nil }
        return try outcome.get()
    }

    private static func directWebImageMime(forExtension ext: String) -> String? {
        switch ext {
        case "png": return "image/png"
        case "jpg", "jpeg": return "image/jpeg"
        case "webp": return "image/webp"
        case "jxl": return "image/jxl"
        default: return nil
        }
    }

    private static func downsampleAndEncode(
        source: CGImageSource,
        originalName: String,
        preferPNG: Bool,
        maxPixelSize: Int,
        maxEncodedBytes: Int
    ) throws -> (data: Data, mime: String, name: String, width: Int, height: Int) {
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceShouldCache: false,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: max(64, maxPixelSize),
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbOptions as CFDictionary) else {
            throw Self.failure(WatercolorDocuments.unsupportedFileMessage)
        }
        try Task.checkCancellation()

        let imageHasAlpha: Bool = {
            switch cgImage.alphaInfo {
            case .first, .last, .premultipliedFirst, .premultipliedLast, .alphaOnly:
                return true
            case .none, .noneSkipFirst, .noneSkipLast:
                return false
            @unknown default:
                return preferPNG
            }
        }()
        let usePNG = preferPNG && imageHasAlpha
        if usePNG, let pngData = encodeCGImage(cgImage, typeIdentifier: UTType.png.identifier, quality: nil) {
            if pngData.count <= maxEncodedBytes {
                return (pngData, "image/png", replaceExtension(of: originalName, with: "png"), cgImage.width, cgImage.height)
            }
            if maxPixelSize > 2048 {
                return try downsampleAndEncode(
                    source: source,
                    originalName: originalName,
                    preferPNG: true,
                    maxPixelSize: 2048,
                    maxEncodedBytes: maxEncodedBytes
                )
            }
        }

        if let jpegData = encodeCGImage(cgImage, typeIdentifier: UTType.jpeg.identifier, quality: 0.90),
           jpegData.count <= maxEncodedBytes {
            return (jpegData, "image/jpeg", replaceExtension(of: originalName, with: "jpg"), cgImage.width, cgImage.height)
        }

        if let compactJPEG = encodeCGImage(cgImage, typeIdentifier: UTType.jpeg.identifier, quality: 0.78),
           compactJPEG.count <= maxEncodedBytes {
            return (compactJPEG, "image/jpeg", replaceExtension(of: originalName, with: "jpg"), cgImage.width, cgImage.height)
        }

        if let fallbackPNG = encodeCGImage(cgImage, typeIdentifier: UTType.png.identifier, quality: nil),
           fallbackPNG.count <= maxEncodedBytes {
            return (fallbackPNG, "image/png", replaceExtension(of: originalName, with: "png"), cgImage.width, cgImage.height)
        }

        throw Self.failure(WatercolorDocuments.fileTooLargeMessage)
    }

    private static func encodeCGImage(_ image: CGImage, typeIdentifier: String, quality: Double?) -> Data? {
        let mutableData = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(
            mutableData as CFMutableData,
            typeIdentifier as CFString,
            1,
            nil
        ) else {
            return nil
        }
        var props: [CFString: Any] = [:]
        if let quality {
            props[kCGImageDestinationLossyCompressionQuality] = quality
        }
        CGImageDestinationAddImage(destination, image, props.isEmpty ? nil : (props as CFDictionary))
        guard CGImageDestinationFinalize(destination) else {
            return nil
        }
        return mutableData as Data
    }

    private static func replaceExtension(of fileName: String, with newExtension: String) -> String {
        let base = URL(fileURLWithPath: fileName).deletingPathExtension().lastPathComponent
        let stem = base.isEmpty ? "Picture" : base
        return "\(stem).\(newExtension)"
    }

    private static func failure(_ message: String) -> NSError {
        NSError(domain: "WatercolorDocuments", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}

final class PaintingShareItemSource: NSObject, UIActivityItemSource, @unchecked Sendable {
    let fileURL: URL
    let title: String
    private let previewImage: UIImage?

    init(fileURL: URL, title: String, previewImage: UIImage? = nil) {
        self.fileURL = fileURL
        self.title = title
        self.previewImage = previewImage
        super.init()
    }

    func activityViewControllerPlaceholderItem(_ activityViewController: UIActivityViewController) -> Any {
        fileURL
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        itemForActivityType activityType: UIActivity.ActivityType?
    ) -> Any? {
        fileURL
    }

    func activityViewController(
        _ activityViewController: UIActivityViewController,
        subjectForActivityType activityType: UIActivity.ActivityType?
    ) -> String {
        title
    }

    func activityViewControllerLinkMetadata(_ activityViewController: UIActivityViewController) -> LPLinkMetadata? {
        let metadata = LPLinkMetadata()
        metadata.title = title
        metadata.originalURL = fileURL
        if let previewImage {
            let provider = NSItemProvider(object: previewImage)
            metadata.iconProvider = provider
            metadata.imageProvider = provider
        }
        return metadata
    }
}

@MainActor
final class WatercolorDocuments: NSObject, UIDocumentPickerDelegate {
    nonisolated static let maxDocumentBytes = 64 * 1024 * 1024
    nonisolated static let chunkBytes = 128 * 1024
    nonisolated static let fullDiskMessage = "Storage is full. Free up space and try saving again."
    nonisolated static let emptyFileMessage = "That file is empty."
    nonisolated static let unsupportedFileMessage = "Watercolor cannot open this kind of file."
    nonisolated static let fileTooLargeMessage = "That file is too large for Watercolor to open."
    nonisolated static let saveTooLargeMessage = "This painting is too large to save right now."
    nonisolated static let writePermissionMessage = "Watercolor does not have permission to save in that folder. Choose another folder."
    nonisolated static let writeFailedMessage = "Watercolor could not save to that folder. Choose another folder and try again."
    nonisolated private static let diskSpaceSafetyMargin: Int64 = 512 * 1024

    private static let recentsKey = "app.watercolor.recents"
    private static let saveReceiptsKey = "app.watercolor.pendingSaveReceipts"
    private static let boundDocumentKeyPrefix = "app.watercolor.boundDocument.slot."

    struct ActiveTransfer {
        let purpose: String
        let requestId: String
        let generation: String
        let name: String
        let mime: String
        let documentAuthority: String
        let documentGeneration: Int
        let documentRevision: Int
        let fileGeneration: String?
        let bindingRevisionAtStart: UUID?
        let expectedLength: Int
        let expectedDigest: String
        var nextSequence: Int = 0
        var receivedBytes: Int = 0
        var hasher = SHA256()
        var fileHandle: FileHandle?
        var stagingDirectory: URL?
        var stagedFileURL: URL?
    }

    struct BoundDocument {
        // A reopened file and a confirmed write each start a new revision, even when their bytes match.
        var revisionID = UUID()
        var url: URL
        var bookmark: Data?
        var authority: String
        var fileGeneration: String
        var name: String
    }

    struct IntakeSession {
        let id: Int
        let deliveryGeneration: Int
        let frameGeneration: String
        let name: String
        let path: String
        let authority: String
        let fileGeneration: String
        let purpose: String
        let binary: Bool
        let contentType: String
        let data: Data
        let sourceURL: URL?
        let bookmark: Data?
        var nextSequence: Int = 0
        var offset: Int = 0
    }

    let windowSlot: Int
    weak var presenter: UIViewController?
    var sendHostEvent: ((String, [String: Any]) -> Void)?
    var sendIntakeControl: (([String: Any]) -> Void)?
    var sendIntakeChunkFrame: ((Int, String, Int, Data) -> Void)?
    var onSaveConfirmed: ((String) -> Void)?
    var onOpenAccepted: ((String) -> Void)?
    var onOpenFailed: ((String) -> Void)?
    var availableDiskCapacityProvider: (URL) -> Int64? = WatercolorDocuments.queryAvailableDiskCapacity(at:)

    private let stagingOwnerId = UUID()
    private let defaults: UserDefaults
    private var activeTransfers: [String: ActiveTransfer] = [:]
    private var activeShareDirectories = Set<String>()
    private var pendingPickerTransfer: ActiveTransfer?
    private var openPickerPurpose: String?
    private var openPickerCompletion: (([String: Any]) -> Void)?

    private(set) var boundDocument: BoundDocument?
    // Retained when a persisted bound document's external drive or File Provider is temporarily offline at cold launch.
    private(set) var unavailableBoundDocument: BoundDocument?
    private var pendingOpenCandidate: BoundDocument?
    private var pendingOpenCandidateIntakeId: Int?
    private var queuedExternalURLs: [URL] = []

    private var intakeReady = false
    private var pageReady = false
    private var nextIntakeId: Int = 1
    private var nextDeliveryGeneration: Int = 1
    private var activeIntake: IntakeSession?

    private var pendingSaveReceipts: [[String: Any]] = []

    #if DEBUG
    private let uiTestAutoSave: Bool
    private(set) var lastCompletedIntakeNameForTesting: String = ""
    var pendingPickerStagingDirectoryForTesting: URL? { pendingPickerTransfer?.stagingDirectory }
    var pendingPickerStagedFileURLForTesting: URL? { pendingPickerTransfer?.stagedFileURL }
    var activeShareDirectoryPathsForTesting: Set<String> { activeShareDirectories }
    #endif

    init(windowSlot: Int = 1, defaults: UserDefaults = .standard) {
        self.windowSlot = max(1, windowSlot)
        self.defaults = defaults
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        self.uiTestAutoSave = args.contains("-UITestAutoSave")
        #endif
        super.init()
        loadPersistedSaveReceipts()
        loadPersistedBoundDocument()
        #if DEBUG
        if args.contains("-UITestCleanState") && args.contains("-UITestScenarioProbes") {
            detachCurrentFile()
        }
        #endif
    }

    deinit {
        let remaining = LiveStagingRegistry.shared.unregisterAll(owner: stagingOwnerId)
        for path in remaining {
            try? FileManager.default.removeItem(atPath: path)
        }
    }

    private static func boundDocumentStorageKey(for slot: Int) -> String {
        "\(boundDocumentKeyPrefix)\(max(1, slot))"
    }

    var hasPendingIntake: Bool {
        activeIntake != nil || !queuedExternalURLs.isEmpty
    }

    func markPageReady() {
        pageReady = true
        replaySaveReceipts()
        pumpQueuedExternalOpen()
    }

    func markIntakeReady() {
        intakeReady = true
        pumpQueuedExternalOpen()
    }

    // Clears transient in-flight WebContent state on process crash/reload while retaining the bound file and durable receipts.
    func resetForWebProcessReload() {
        for (_, var transfer) in activeTransfers {
            try? transfer.fileHandle?.close()
            transfer.fileHandle = nil
            cleanupStaging(transfer.stagingDirectory)
        }
        activeTransfers.removeAll()
        activeIntake = nil
        pendingOpenCandidate = nil
        pendingOpenCandidateIntakeId = nil
        pageReady = false
        intakeReady = false
    }

    func registerLiveStagingDirectories() {
        for dir in activeTransfers.values.compactMap(\.stagingDirectory) {
            LiveStagingRegistry.shared.register(dir, owner: stagingOwnerId)
        }
        if let pickerDir = pendingPickerTransfer?.stagingDirectory {
            LiveStagingRegistry.shared.register(pickerDir, owner: stagingOwnerId)
        }
        for sharePath in activeShareDirectories {
            LiveStagingRegistry.shared.register(URL(fileURLWithPath: sharePath, isDirectory: true), owner: stagingOwnerId)
        }
    }

    func sweepStaleTemporaryDirectories(maxAge: TimeInterval = 3600) {
        registerLiveStagingDirectories()
        Self.sweepStaleTemporaryDirectories(maxAge: maxAge)
    }

    nonisolated static func sweepStaleTemporaryDirectories(maxAge: TimeInterval = 3600) {
        let fm = FileManager.default
        let tempRoot = fm.temporaryDirectory
        guard let entries = try? fm.contentsOfDirectory(
            at: tempRoot,
            includingPropertiesForKeys: [.contentModificationDateKey, .isDirectoryKey],
            options: [.skipsHiddenFiles]
        ) else {
            return
        }
        let cutoff = Date().addingTimeInterval(-max(60, maxAge))

        for entry in entries where entry.lastPathComponent.hasPrefix("rapier-transfer-") {
            if LiveStagingRegistry.shared.isProtected(entry) { continue }
            if let values = try? entry.resourceValues(forKeys: [.contentModificationDateKey, .isDirectoryKey]),
               values.isDirectory == true,
               let modified = values.contentModificationDate,
               modified < cutoff {
                try? fm.removeItem(at: entry)
            }
        }
    }

    func currentBindingFields() -> [String: Any] {
        _ = retryUnavailableBoundDocumentIfNeeded()
        guard let bound = boundDocument else {
            return ["currentFileBound": false]
        }
        return [
            "currentFileBound": true,
            "currentFileAuthority": bound.authority,
            "currentFileGeneration": bound.fileGeneration,
        ]
    }

    // MARK: - Transfers (Save, Save As, Export, Share)

    func beginTransfer(_ args: [String: Any]) throws -> [String: Any] {
        let requestId = try Self.boundedString(args["requestId"], max: 160, field: "requestId")
        let purpose = try Self.boundedString(args["purpose"], max: 48, field: "purpose")
        let rawName = (args["name"] as? String) ?? "Painting.svg"
        let name = Self.sanitizeFilename(rawName)
        let mime = String((args["mime"] as? String ?? "application/octet-stream").prefix(128))
        let authority = String((args["documentAuthority"] as? String ?? "").prefix(256))
        let docGen = (args["documentGeneration"] as? NSNumber)?.intValue ?? 0
        let docRev = (args["documentRevision"] as? NSNumber)?.intValue ?? 0
        let fileGen = args["fileGeneration"] as? String
        let payloadLength = (args["payloadLength"] as? NSNumber)?.intValue ?? -1
        let payloadDigest = try Self.boundedString(args["payloadDigest"], max: 128, field: "payloadDigest").lowercased()

        guard payloadLength >= 0 && payloadLength <= Self.maxDocumentBytes else {
            throw Self.failure(Self.saveTooLargeMessage)
        }
        guard payloadDigest.count == 64 else {
            throw Self.failure("Watercolor could not verify this painting before saving.")
        }
        guard activeTransfers[requestId] == nil else {
            throw Self.failure("A save is already in progress.")
        }

        let tempRoot = FileManager.default.temporaryDirectory
        try ensureSufficientDiskSpace(at: tempRoot, requiredLength: payloadLength)

        let stagingRoot = tempRoot
            .appendingPathComponent("rapier-transfer-\(UUID().uuidString.lowercased())", isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: stagingRoot, withIntermediateDirectories: true)
        } catch {
            throw Self.mapFilesystemWriteError(error)
        }
        LiveStagingRegistry.shared.register(stagingRoot, owner: stagingOwnerId)
        let stagedFile = stagingRoot.appendingPathComponent(name, isDirectory: false)
        guard FileManager.default.createFile(atPath: stagedFile.path, contents: nil) else {
            cleanupStaging(stagingRoot)
            throw Self.failure("Could not prepare temporary file for saving.")
        }
        let handle: FileHandle
        do {
            handle = try FileHandle(forWritingTo: stagedFile)
        } catch {
            cleanupStaging(stagingRoot)
            throw Self.mapFilesystemWriteError(error)
        }

        let generation = UUID().uuidString.lowercased()
        let transfer = ActiveTransfer(
            purpose: purpose,
            requestId: requestId,
            generation: generation,
            name: name,
            mime: mime,
            documentAuthority: authority,
            documentGeneration: docGen,
            documentRevision: docRev,
            fileGeneration: fileGen,
            bindingRevisionAtStart: purpose == "saveInPlace" ? boundDocument?.revisionID : nil,
            expectedLength: payloadLength,
            expectedDigest: payloadDigest,
            fileHandle: handle,
            stagingDirectory: stagingRoot,
            stagedFileURL: stagedFile
        )
        activeTransfers[requestId] = transfer

        return [
            "accepted": true,
            "chunkBytes": Self.chunkBytes,
            "generation": generation,
        ]
    }

    func appendTransferChunk(requestId: String, generation: String?, sequence: Int, bytes: Data) throws -> [String: Any] {
        guard var transfer = activeTransfers[requestId] else {
            throw Self.failure("This save was already finished or canceled.")
        }
        if let generation, !generation.isEmpty, generation != transfer.generation {
            throw Self.failure("This save was replaced by a newer attempt.")
        }
        guard sequence == transfer.nextSequence else {
            throw Self.failure("The painting transfer arrived out of order. Try saving again.")
        }
        let nextTotal = transfer.receivedBytes + bytes.count
        guard nextTotal <= transfer.expectedLength && nextTotal <= Self.maxDocumentBytes else {
            try? transfer.fileHandle?.close()
            transfer.fileHandle = nil
            cleanupStaging(transfer.stagingDirectory)
            activeTransfers.removeValue(forKey: requestId)
            throw Self.failure(Self.saveTooLargeMessage)
        }

        if !bytes.isEmpty {
            guard let handle = transfer.fileHandle else {
                cleanupStaging(transfer.stagingDirectory)
                activeTransfers.removeValue(forKey: requestId)
                throw Self.failure("The temporary save file closed unexpectedly. Try saving again.")
            }
            do {
                try handle.write(contentsOf: bytes)
            } catch {
                try? handle.close()
                transfer.fileHandle = nil
                cleanupStaging(transfer.stagingDirectory)
                activeTransfers.removeValue(forKey: requestId)
                throw Self.mapFilesystemWriteError(error)
            }
            transfer.hasher.update(data: bytes)
        }
        transfer.receivedBytes = nextTotal
        transfer.nextSequence += 1
        activeTransfers[requestId] = transfer

        return [
            "sequence": sequence,
            "received": nextTotal,
        ]
    }

    func finishTransfer(_ args: [String: Any]) throws -> [String: Any] {
        let requestId = try Self.boundedString(args["requestId"], max: 160, field: "requestId")
        guard var transfer = activeTransfers.removeValue(forKey: requestId) else {
            throw Self.failure("This save was already finished or canceled.")
        }
        do {
            try transfer.fileHandle?.synchronize()
            try transfer.fileHandle?.close()
            transfer.fileHandle = nil
        } catch {
            try? transfer.fileHandle?.close()
            transfer.fileHandle = nil
            cleanupStaging(transfer.stagingDirectory)
            throw Self.mapFilesystemWriteError(error)
        }
        guard transfer.receivedBytes == transfer.expectedLength else {
            cleanupStaging(transfer.stagingDirectory)
            throw Self.failure("The painting transfer did not finish. Try saving again.")
        }
        let actualDigest = transfer.hasher.finalize().map { String(format: "%02x", $0) }.joined()
        guard actualDigest == transfer.expectedDigest else {
            cleanupStaging(transfer.stagingDirectory)
            throw Self.failure("Watercolor could not verify the finished painting. Try saving again.")
        }

        if transfer.purpose == "saveInPlace" {
            defer { cleanupStaging(transfer.stagingDirectory) }
            return try performSaveInPlace(transfer)
        }

        guard let stagedFile = transfer.stagedFileURL else {
            cleanupStaging(transfer.stagingDirectory)
            throw Self.failure("Missing staged painting file")
        }

        if transfer.purpose == "share" {
            try presentShareSheet(for: transfer)
            return ["shared": true]
        }

        #if DEBUG
        if uiTestAutoSave {
            return try completeUITestDirectSave(transfer)
        }
        #endif

        guard let presenter else {
            cleanupStaging(transfer.stagingDirectory)
            throw Self.failure("No active window to present Files picker")
        }
        guard pendingPickerTransfer == nil else {
            cleanupStaging(transfer.stagingDirectory)
            throw Self.failure("Another save picker is already open")
        }

        let asCopy = transfer.purpose != "saveAs"
        let picker = UIDocumentPickerViewController(forExporting: [stagedFile], asCopy: asCopy)
        picker.delegate = self
        picker.accessibilityLabel = asCopy ? "Export Painting" : "Save Painting"
        pendingPickerTransfer = transfer
        presentSheetSafely(picker, from: presenter) { [weak self] in
            if let cancelled = self?.pendingPickerTransfer {
                self?.pendingPickerTransfer = nil
                self?.cleanupStaging(cancelled.stagingDirectory)
                self?.emitCancelledSaveReceipt(for: cancelled)
            }
        }

        return [
            "accepted": true,
            "picker": true,
        ]
    }

    func cancelTransfer(requestId: String) -> [String: Any] {
        if var removed = activeTransfers.removeValue(forKey: requestId) {
            try? removed.fileHandle?.close()
            removed.fileHandle = nil
            cleanupStaging(removed.stagingDirectory)
        }
        if let pickerTransfer = pendingPickerTransfer,
           requestId.isEmpty || pickerTransfer.requestId == requestId {
            pendingPickerTransfer = nil
            if let presentedPicker = presenter?.presentedViewController as? UIDocumentPickerViewController {
                presentedPicker.dismiss(animated: false)
            }
            cleanupStaging(pickerTransfer.stagingDirectory)
            emitCancelledSaveReceipt(for: pickerTransfer)
        }
        return [
            "accepted": false,
            "cancelled": true,
            "status": "cancelled",
        ]
    }

    func cancelActiveIntake() {
        activeIntake = nil
        pendingOpenCandidate = nil
        pendingOpenCandidateIntakeId = nil
        if let openReply = openPickerCompletion {
            openPickerCompletion = nil
            openPickerPurpose = nil
            if let presentedPicker = presenter?.presentedViewController as? UIDocumentPickerViewController {
                presentedPicker.dismiss(animated: false)
            }
            openReply(["started": false, "cancelled": true])
        }
    }

    func performSaveInPlace(_ transfer: ActiveTransfer) throws -> [String: Any] {
        _ = retryUnavailableBoundDocumentIfNeeded()
        guard var bound = boundDocument, bound.authority == transfer.documentAuthority else {
            throw Self.failure("No matching file is bound for in-place save")
        }

        guard transfer.bindingRevisionAtStart == bound.revisionID else {
            throw Self.failure("The painting changed before this save finished")
        }

        let targetURL = resolveBoundURL(&bound)
        let scoped = targetURL.startAccessingSecurityScopedResource()
        defer { if scoped { targetURL.stopAccessingSecurityScopedResource() } }

        if let requested = transfer.fileGeneration, !requested.isEmpty, requested != bound.fileGeneration {
            throw Self.failure("The file changed outside Watercolor")
        }
        try ensureSufficientDiskSpace(at: targetURL.deletingLastPathComponent(), requiredLength: transfer.expectedLength)
        let newGen = try Self.saveInPlace(transfer, to: targetURL, expectedGeneration: bound.fileGeneration)
        bound.fileGeneration = newGen
        bound.revisionID = UUID()
        bound.name = targetURL.lastPathComponent
        bound.bookmark = try? targetURL.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
        boundDocument = bound
        unavailableBoundDocument = nil
        persistBoundDocument()
        recordRecent(name: bound.name, path: targetURL.path, authority: bound.authority, bookmark: bound.bookmark)

        emitSaveReceipt([
            "requestId": transfer.requestId,
            "purpose": transfer.purpose,
            "documentAuthority": bound.authority,
            "documentGeneration": transfer.documentGeneration,
            "documentRevision": transfer.documentRevision,
            "payloadDigest": transfer.expectedDigest,
            "payloadLength": transfer.expectedLength,
            "status": "confirmed",
            "ok": true,
            "verified": true,
            "bindingPublished": true,
            "destinationName": bound.name,
            "destinationSelected": false,
            "fileGeneration": newGen,
        ])
        onSaveConfirmed?(bound.name)

        return [
            "accepted": true,
            "picker": false,
        ]
    }

    #if DEBUG
    private func completeUITestDirectSave(_ transfer: ActiveTransfer) throws -> [String: Any] {
        defer { cleanupStaging(transfer.stagingDirectory) }
        let baseDocsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let docsDir = baseDocsDir.appendingPathComponent("UITestSaves", isDirectory: true)
        try FileManager.default.createDirectory(at: docsDir, withIntermediateDirectories: true)
        guard let stagedFile = transfer.stagedFileURL else {
            throw Self.failure("Missing staged painting file")
        }
        let destination = docsDir.appendingPathComponent(transfer.name, isDirectory: false)
        if FileManager.default.fileExists(atPath: destination.path) {
            try FileManager.default.removeItem(at: destination)
        }
        try FileManager.default.copyItem(at: stagedFile, to: destination)
        let (digest, length) = try Self.streamedDigestAndLength(at: destination)
        let verified = length == transfer.expectedLength && digest == transfer.expectedDigest
        let boundAuthority = transfer.documentAuthority.isEmpty
            ? ("ios-file:" + Self.sha256Hex(Data(destination.path.utf8)).prefix(24))
            : transfer.documentAuthority
        let fileGen = "sha256:\(digest):\(length)"

        if verified && transfer.purpose == "saveAs" {
            boundDocument = BoundDocument(
                url: destination,
                bookmark: nil,
                authority: boundAuthority,
                fileGeneration: fileGen,
                name: destination.lastPathComponent
            )
            unavailableBoundDocument = nil
            persistBoundDocument()
        }

        emitSaveReceipt([
            "requestId": transfer.requestId,
            "purpose": transfer.purpose,
            "documentAuthority": transfer.documentAuthority,
            "documentGeneration": transfer.documentGeneration,
            "documentRevision": transfer.documentRevision,
            "payloadDigest": transfer.expectedDigest,
            "payloadLength": transfer.expectedLength,
            "status": verified ? "confirmed" : "failed",
            "ok": verified,
            "verified": verified,
            "bindingPublished": verified && transfer.purpose == "saveAs",
            "destinationName": destination.lastPathComponent,
            "destinationSelected": true,
            "fileGeneration": fileGen,
        ])
        if verified {
            onSaveConfirmed?(destination.lastPathComponent)
        }

        return [
            "accepted": true,
            "picker": false,
        ]
    }
    #endif

    static func topRightPopoverAnchor(in view: UIView) -> CGRect {
        let safe = view.safeAreaInsets
        let x = max(safe.left + 24, view.bounds.width - safe.right - 44)
        let y = safe.top + 22
        return CGRect(x: x, y: y, width: 1, height: 1)
    }

    private func presentShareSheet(for transfer: ActiveTransfer) throws {
        guard let presenter, let stagedFile = transfer.stagedFileURL else {
            cleanupStaging(transfer.stagingDirectory)
            throw Self.failure("Unable to present share sheet")
        }
        let displayTitle = URL(fileURLWithPath: transfer.name).deletingPathExtension().lastPathComponent
        let cleanTitle = displayTitle.isEmpty ? "Watercolor Painting" : displayTitle
        let previewImage = Self.makeSharePreviewThumbnail(at: stagedFile)
        let itemSource = PaintingShareItemSource(
            fileURL: stagedFile,
            title: cleanTitle,
            previewImage: previewImage
        )

        let activityVC = UIActivityViewController(activityItems: [itemSource], applicationActivities: nil)
        activityVC.accessibilityLabel = "Share \(cleanTitle)"
        if let popover = activityVC.popoverPresentationController {
            popover.sourceView = presenter.view
            popover.sourceRect = Self.topRightPopoverAnchor(in: presenter.view)
            popover.permittedArrowDirections = [.up, .any]
        }
        let stagingDir = transfer.stagingDirectory
        let canonicalPath = stagingDir.map(LiveStagingRegistry.canonicalPath(for:))
        if let stagingDir, let canonicalPath {
            activeShareDirectories.insert(canonicalPath)
            LiveStagingRegistry.shared.register(stagingDir, owner: stagingOwnerId)
        }
        activityVC.completionWithItemsHandler = { [weak self] _, _, _, _ in
            if let canonicalPath {
                self?.activeShareDirectories.remove(canonicalPath)
            }
            self?.cleanupStaging(stagingDir)
        }
        presentSheetSafely(activityVC, from: presenter) { [weak self] in
            if let canonicalPath {
                self?.activeShareDirectories.remove(canonicalPath)
            }
            self?.cleanupStaging(stagingDir)
        }
    }

    private func presentSheetSafely(
        _ sheet: UIViewController,
        from presenter: UIViewController,
        attempt: Int = 0,
        onFail: @escaping () -> Void
    ) {
        if let existing = presenter.presentedViewController {
            if existing.isBeingDismissed && attempt < 8 {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { [weak self, weak presenter] in
                    MainActor.assumeIsolated {
                        guard let self, let presenter else {
                            onFail()
                            return
                        }
                        self.presentSheetSafely(sheet, from: presenter, attempt: attempt + 1, onFail: onFail)
                    }
                }
                return
            }
            if existing is UIActivityViewController && sheet is UIActivityViewController {
                existing.dismiss(animated: false) { [weak presenter] in
                    guard let presenter else {
                        onFail()
                        return
                    }
                    presenter.present(sheet, animated: true)
                }
                return
            }
            onFail()
            return
        }
        presenter.present(sheet, animated: true)
    }

    // MARK: - Open & External Files (`RapierIntake`)

    func presentOpenPicker(purpose: String?, completion: @escaping ([String: Any]) -> Void) {
        guard let presenter else {
            completion(["started": false, "cancelled": true])
            return
        }
        guard openPickerCompletion == nil && pendingPickerTransfer == nil else {
            completion(["started": false, "cancelled": true])
            return
        }
        var contentTypes: [UTType] = [.svg, .html, .image, .json, .plainText, .data]
        if let jxl = UTType("org.jpeg.jpeg-xl") ?? UTType(filenameExtension: "jxl"), !contentTypes.contains(jxl) {
            contentTypes.insert(jxl, at: 1)
        }
        if let ora = UTType("org.freedesktop.openraster") ?? UTType(filenameExtension: "ora"), !contentTypes.contains(ora) {
            contentTypes.append(ora)
        }
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: contentTypes, asCopy: false)
        picker.allowsMultipleSelection = false
        picker.delegate = self
        picker.accessibilityLabel = "Open Painting"
        if let purpose, !purpose.isEmpty {
            openPickerPurpose = purpose
        } else {
            openPickerPurpose = "open"
        }
        openPickerCompletion = completion
        presentSheetSafely(picker, from: presenter) { [weak self] in
            let reply = self?.openPickerCompletion
            self?.openPickerCompletion = nil
            self?.openPickerPurpose = nil
            reply?(["started": false, "cancelled": true])
        }
    }

    func enqueueExternalURL(_ url: URL) {
        guard url.isFileURL else { return }
        queuedExternalURLs.append(url)
        pumpQueuedExternalOpen()
    }

    func readCurrentDocument(authority: String) throws -> [String: Any] {
        _ = retryUnavailableBoundDocumentIfNeeded()
        guard var bound = boundDocument, bound.authority == authority else {
            return ["started": false, "cancelled": true]
        }
        let url = resolveBoundURL(&bound)
        boundDocument = bound
        persistBoundDocument()
        try startIntake(from: url, purpose: "read-current", existingAuthority: bound.authority)
        return ["started": true, "cancelled": false]
    }

    func checkExternalChange(authority: String) -> [String: Any] {
        _ = retryUnavailableBoundDocumentIfNeeded()
        guard var bound = boundDocument, bound.authority == authority else {
            return ["status": "missing", "fileGeneration": NSNull()]
        }
        let url = resolveBoundURL(&bound)
        boundDocument = bound
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }

        guard FileManager.default.fileExists(atPath: url.path),
              let gen = try? Self.coordinatedFileGeneration(from: url) else {
            return ["status": "missing", "fileGeneration": NSNull()]
        }
        if gen == bound.fileGeneration {
            return ["status": "unchanged", "fileGeneration": gen]
        }
        return ["status": "changed", "fileGeneration": gen]
    }

    func notifyForegroundCheck() {
        let wasUnavailable = (boundDocument == nil && unavailableBoundDocument != nil)
        let recovered = wasUnavailable && retryUnavailableBoundDocumentIfNeeded()
        guard let bound = boundDocument else { return }
        if recovered {
            sendHostEvent?("file.restored", currentBindingFields())
        }
        let check = checkExternalChange(authority: bound.authority)
        if recovered || (check["status"] as? String) == "changed" || (check["status"] as? String) == "missing" {
            sendHostEvent?("file.check", [:])
        }
    }

    func acceptOpened(_ args: [String: Any]) -> [String: Any] {
        let intakeId = (args["intakeId"] as? NSNumber)?.intValue ?? 0
        guard var candidate = pendingOpenCandidate else {
            return ["bound": false]
        }
        if intakeId > 0, let candidateId = pendingOpenCandidateIntakeId, candidateId != intakeId {
            return ["bound": false]
        }
        if intakeId > 0, let active = activeIntake, active.id != intakeId {
            return ["bound": false]
        }
        if let acceptedAuthority = (args["documentAuthority"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines),
           !acceptedAuthority.isEmpty {
            candidate.authority = acceptedAuthority
        }
        boundDocument = candidate
        unavailableBoundDocument = nil
        pendingOpenCandidate = nil
        pendingOpenCandidateIntakeId = nil
        persistBoundDocument()
        recordRecent(
            name: candidate.name,
            path: candidate.url.path,
            authority: candidate.authority,
            bookmark: candidate.bookmark
        )
        onOpenAccepted?(candidate.name)
        return ["bound": true]
    }

    // Detaches the outgoing bound document without discarding an incoming pendingOpenCandidate:
    // rapierLoad releases the outgoing document's binding mid-open before calling document.acceptOpened.
    func detachCurrentFile() {
        boundDocument = nil
        unavailableBoundDocument = nil
        persistBoundDocument()
    }

    func clearIntake(intakeId: Int) {
        if intakeId == 0 || activeIntake?.id == intakeId {
            activeIntake = nil
        }
        if intakeId == 0 || pendingOpenCandidateIntakeId == intakeId {
            pendingOpenCandidate = nil
            pendingOpenCandidateIntakeId = nil
        }
        pumpQueuedExternalOpen()
    }

    func handleIntakeChunkAck(requestId: String?, generation: String?, ok: Bool, sequence: Int?) {
        guard var session = activeIntake,
              let requestId,
              requestId == String(session.id) else {
            return
        }
        if !ok {
            activeIntake = nil
            pendingOpenCandidate = nil
            pendingOpenCandidateIntakeId = nil
            return
        }
        if let sequence, sequence + 1 == session.nextSequence {
            sendNextIntakeChunk(&session)
        }
    }

    private func pumpQueuedExternalOpen() {
        guard pageReady, intakeReady, activeIntake == nil, !queuedExternalURLs.isEmpty else { return }
        let nextURL = queuedExternalURLs.removeFirst()
        do {
            try startIntake(from: nextURL, purpose: "external", existingAuthority: nil)
        } catch {
            let message = Self.plainOpenErrorMessage(for: error)
            sendHostEvent?("file.openFailed", [
                "error": "native_intake_failed",
                "message": message,
            ])
            onOpenFailed?(message)
        }
    }

    func startIntake(from url: URL, purpose: String, existingAuthority: String?) throws {
        let scoped = url.startAccessingSecurityScopedResource()
        defer { if scoped { url.stopAccessingSecurityScopedResource() } }

        let downsampledRaster = (purpose == "open" || purpose == "external")
            ? try WatercolorImageAdmission.prepareOversizedRasterForIntakeIfNeeded(at: url)
            : nil

        let data: Data
        let binary: Bool
        let mime: String
        let name: String
        let wasDownsampledDerivative: Bool

        if let downsampledRaster {
            data = downsampledRaster.data
            binary = true
            mime = downsampledRaster.mime
            name = downsampledRaster.name
            wasDownsampledDerivative = true
        } else {
            let rawData = try Self.coordinatedRead(from: url)
            guard !rawData.isEmpty else {
                throw Self.failure(Self.emptyFileMessage)
            }
            guard rawData.count <= Self.maxDocumentBytes else {
                throw Self.failure(Self.fileTooLargeMessage)
            }
            let classified = Self.classifyIntakeType(for: url, data: rawData)
            guard classified.supported else {
                throw Self.failure(Self.unsupportedFileMessage)
            }
            data = rawData
            binary = classified.binary
            mime = classified.mime
            name = url.lastPathComponent.isEmpty ? "Painting.svg" : url.lastPathComponent
            wasDownsampledDerivative = false
        }

        let bookmark = wasDownsampledDerivative
            ? nil
            : (try? url.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil))
        let authority = existingAuthority ?? ("ios-file:" + Self.sha256Hex(Data(url.standardizedFileURL.path.utf8)).prefix(24))
        let fileGen = Self.fileGeneration(for: data)

        let id = nextIntakeId
        nextIntakeId += 1
        let deliveryGen = nextDeliveryGeneration
        nextDeliveryGeneration += 1
        let frameGen = UUID().uuidString.lowercased()

        if !wasDownsampledDerivative && (purpose == "open" || purpose == "external" || purpose == "read-current") {
            pendingOpenCandidate = BoundDocument(
                url: url,
                bookmark: bookmark,
                authority: authority,
                fileGeneration: fileGen,
                name: name
            )
            pendingOpenCandidateIntakeId = id
        } else if wasDownsampledDerivative {
            pendingOpenCandidate = nil
            pendingOpenCandidateIntakeId = nil
        }

        var session = IntakeSession(
            id: id,
            deliveryGeneration: deliveryGen,
            frameGeneration: frameGen,
            name: name,
            path: url.path,
            authority: authority,
            fileGeneration: fileGen,
            purpose: purpose,
            binary: binary,
            contentType: mime,
            data: data,
            sourceURL: url,
            bookmark: bookmark
        )
        activeIntake = session

        sendIntakeControl?([
            "type": "begin",
            "id": id,
            "deliveryGeneration": deliveryGen,
            "generation": frameGen,
            "name": name,
            "path": url.path,
            "documentAuthority": authority,
            "fileGeneration": fileGen,
            "purpose": purpose,
            "binary": binary,
            "contentType": mime,
        ])

        sendNextIntakeChunk(&session)
    }

    private func sendNextIntakeChunk(_ session: inout IntakeSession) {
        if session.offset >= session.data.count {
            activeIntake = nil
            #if DEBUG
            lastCompletedIntakeNameForTesting = session.name
            #endif
            sendIntakeControl?([
                "type": "end",
                "id": session.id,
                "deliveryGeneration": session.deliveryGeneration,
                "fileGeneration": session.fileGeneration,
            ])
            pumpQueuedExternalOpen()
            return
        }

        let end = min(session.offset + Self.chunkBytes, session.data.count)
        let slice = session.data.subdata(in: session.offset..<end)
        let seq = session.nextSequence
        session.offset = end
        session.nextSequence += 1
        activeIntake = session

        sendIntakeChunkFrame?(session.id, session.frameGeneration, seq, slice)
    }

    // MARK: - UIDocumentPickerDelegate

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        if let transfer = pendingPickerTransfer {
            pendingPickerTransfer = nil
            defer { cleanupStaging(transfer.stagingDirectory) }

            guard let chosenURL = urls.first else {
                emitCancelledSaveReceipt(for: transfer)
                return
            }

            let scoped = chosenURL.startAccessingSecurityScopedResource()
            defer { if scoped { chosenURL.stopAccessingSecurityScopedResource() } }

            // A save is confirmed only when its bytes read back. A provider that has not finished (or refuses the
            // read) gets written-unverified, so the page keeps the painting dirty and its recovery.
            let readback = try? Self.coordinatedDigestAndLength(from: chosenURL)
            let verified = readback.map {
                $0.length == transfer.expectedLength && $0.digest == transfer.expectedDigest
            } ?? false
            let status = verified ? "confirmed" : (readback == nil ? "written-unverified" : "failed")
            let fileGen = "sha256:\(transfer.expectedDigest):\(transfer.expectedLength)"
            let destName = chosenURL.lastPathComponent.isEmpty ? transfer.name : chosenURL.lastPathComponent
            let bookmark = try? chosenURL.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)

            let boundAuthority = transfer.documentAuthority.isEmpty
                ? ("ios-file:" + Self.sha256Hex(Data(chosenURL.standardizedFileURL.path.utf8)).prefix(24))
                : transfer.documentAuthority
            var bindingPublished = false
            if verified && transfer.purpose == "saveAs" {
                boundDocument = BoundDocument(
                    url: chosenURL,
                    bookmark: bookmark,
                    authority: boundAuthority,
                    fileGeneration: fileGen,
                    name: destName
                )
                unavailableBoundDocument = nil
                persistBoundDocument()
                bindingPublished = true
                recordRecent(name: destName, path: chosenURL.path, authority: boundAuthority, bookmark: bookmark)
            }

            emitSaveReceipt([
                "requestId": transfer.requestId,
                "purpose": transfer.purpose,
                "documentAuthority": transfer.documentAuthority,
                "documentGeneration": transfer.documentGeneration,
                "documentRevision": transfer.documentRevision,
                "payloadDigest": transfer.expectedDigest,
                "payloadLength": transfer.expectedLength,
                "status": status,
                "ok": verified,
                "verified": verified,
                "bindingPublished": bindingPublished,
                "destinationName": destName,
                "destinationSelected": true,
                "fileGeneration": fileGen,
            ])
            if verified {
                onSaveConfirmed?(destName)
            }
            return
        }

        if let openReply = openPickerCompletion {
            let purpose = openPickerPurpose ?? "open"
            openPickerCompletion = nil
            openPickerPurpose = nil

            guard let chosenURL = urls.first else {
                openReply(["started": false, "cancelled": true])
                return
            }
            do {
                try startIntake(from: chosenURL, purpose: purpose, existingAuthority: nil)
                openReply(["started": true, "cancelled": false])
            } catch {
                let message = Self.plainOpenErrorMessage(for: error)
                openReply(["started": false, "cancelled": false])
                sendHostEvent?("file.openFailed", [
                    "error": "native_intake_failed",
                    "message": message,
                ])
                onOpenFailed?(message)
            }
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if let transfer = pendingPickerTransfer {
            pendingPickerTransfer = nil
            cleanupStaging(transfer.stagingDirectory)
            emitCancelledSaveReceipt(for: transfer)
            return
        }
        if let openReply = openPickerCompletion {
            openPickerCompletion = nil
            openPickerPurpose = nil
            openReply(["started": false, "cancelled": true])
        }
    }

    // MARK: - Persisted Per-Window Bound Document, Durable Save Receipts & Recents

    private func persistBoundDocument() {
        let key = Self.boundDocumentStorageKey(for: windowSlot)
        guard let bound = boundDocument ?? unavailableBoundDocument else {
            defaults.removeObject(forKey: key)
            return
        }
        var record: [String: Any] = [
            "path": bound.url.path,
            "authority": bound.authority,
            "fileGeneration": bound.fileGeneration,
            "name": bound.name,
        ]
        if let bookmark = bound.bookmark {
            record["bookmark"] = bookmark
        }
        defaults.set(record, forKey: key)
    }

    private func loadPersistedBoundDocument() {
        let key = Self.boundDocumentStorageKey(for: windowSlot)
        guard let record = defaults.dictionary(forKey: key),
              let path = record["path"] as? String,
              let authority = record["authority"] as? String,
              let fileGen = record["fileGeneration"] as? String,
              !path.isEmpty,
              !authority.isEmpty else {
            defaults.removeObject(forKey: key)
            return
        }
        let name = (record["name"] as? String) ?? URL(fileURLWithPath: path).lastPathComponent
        var candidate = BoundDocument(
            url: URL(fileURLWithPath: path),
            bookmark: record["bookmark"] as? Data,
            authority: authority,
            fileGeneration: fileGen,
            name: name.isEmpty ? "Painting.svg" : name
        )
        let resolved = resolveBoundURL(&candidate)
        let scoped = resolved.startAccessingSecurityScopedResource()
        defer { if scoped { resolved.stopAccessingSecurityScopedResource() } }
        if FileManager.default.fileExists(atPath: resolved.path) {
            boundDocument = candidate
            unavailableBoundDocument = nil
            persistBoundDocument()
        } else {
            // An unplugged external drive or unmounted File Provider is not a user detach: keep the bookmark
            // and authority retained as unavailable and retry automatically when the provider returns.
            boundDocument = nil
            unavailableBoundDocument = candidate
        }
    }

    @discardableResult
    func retryUnavailableBoundDocumentIfNeeded() -> Bool {
        if boundDocument != nil { return true }
        guard var candidate = unavailableBoundDocument else { return false }
        let resolved = resolveBoundURL(&candidate)
        let scoped = resolved.startAccessingSecurityScopedResource()
        defer { if scoped { resolved.stopAccessingSecurityScopedResource() } }
        guard FileManager.default.fileExists(atPath: resolved.path) else {
            unavailableBoundDocument = candidate
            return false
        }
        boundDocument = candidate
        unavailableBoundDocument = nil
        persistBoundDocument()
        return true
    }

    func acknowledgeSaveReceipt(requestId: String, payloadDigest: String) -> Bool {
        let normalizedDigest = payloadDigest.lowercased()
        loadPersistedSaveReceipts()
        pendingSaveReceipts.removeAll { item in
            (item["requestId"] as? String) == requestId &&
            (item["payloadDigest"] as? String)?.lowercased() == normalizedDigest
        }
        persistSaveReceipts()
        return true
    }

    private func emitCancelledSaveReceipt(for transfer: ActiveTransfer) {
        emitSaveReceipt([
            "requestId": transfer.requestId,
            "purpose": transfer.purpose,
            "documentAuthority": transfer.documentAuthority,
            "documentGeneration": transfer.documentGeneration,
            "documentRevision": transfer.documentRevision,
            "payloadDigest": transfer.expectedDigest,
            "payloadLength": transfer.expectedLength,
            "status": "cancelled",
            "ok": false,
            "verified": false,
            "bindingPublished": false,
            "destinationName": transfer.name,
            "destinationSelected": false,
            "fileGeneration": NSNull(),
        ])
    }

    private func emitSaveReceipt(_ detail: [String: Any]) {
        let reqId = detail["requestId"] as? String ?? ""
        loadPersistedSaveReceipts()
        pendingSaveReceipts.removeAll { ($0["requestId"] as? String) == reqId }
        pendingSaveReceipts.append(detail)
        persistSaveReceipts()
        if pageReady {
            sendHostEvent?("document.saveResult", detail)
        }
    }

    private func replaySaveReceipts() {
        loadPersistedSaveReceipts()
        for receipt in pendingSaveReceipts {
            sendHostEvent?("document.saveResult", receipt)
        }
    }

    private func persistSaveReceipts() {
        if let data = try? JSONSerialization.data(withJSONObject: pendingSaveReceipts, options: []) {
            defaults.set(data, forKey: Self.saveReceiptsKey)
        }
    }

    // Every window shares one stored list: read it before each change so no window writes back a stale copy.
    private func loadPersistedSaveReceipts() {
        guard let data = defaults.data(forKey: Self.saveReceiptsKey),
              let array = try? JSONSerialization.jsonObject(with: data) as? [[String: Any]] else {
            pendingSaveReceipts = []
            return
        }
        pendingSaveReceipts = array
    }

    func recentFiles() -> [[String: Any]] {
        guard let stored = defaults.array(forKey: Self.recentsKey) as? [[String: Any]] else {
            return []
        }
        return stored.map { row in
            [
                "name": row["name"] as? String ?? "Painting.svg",
                "path": row["path"] as? String ?? "",
                "documentAuthority": row["documentAuthority"] as? String ?? "",
                "ts": row["ts"] as? Double ?? 0,
            ]
        }
    }

    // The page may only refresh a file the host already put in Recents: a path it names cannot become readable.
    func noteRecent(name: String, path: String, authority: String) {
        guard let existing = (defaults.array(forKey: Self.recentsKey) as? [[String: Any]])?
            .first(where: {
                ($0["path"] as? String) == path ||
                (!authority.isEmpty && ($0["documentAuthority"] as? String) == authority)
            }) else { return }
        let keptPath = (existing["path"] as? String) ?? path
        recordRecent(name: name, path: keptPath, authority: authority, bookmark: existing["bookmark"] as? Data)
    }

    func openRecent(path: String) throws {
        let rows = (defaults.array(forKey: Self.recentsKey) as? [[String: Any]]) ?? []
        guard let match = rows.first(where: { ($0["path"] as? String) == path }) else {
            throw Self.failure("Recent file is no longer available. Open it again from Files.")
        }
        var resolvedURL = URL(fileURLWithPath: path)
        var refreshedBookmark = match["bookmark"] as? Data
        if let bookmark = refreshedBookmark {
            var stale = false
            if let bookmarked = try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) {
                resolvedURL = bookmarked
                if stale {
                    let scoped = bookmarked.startAccessingSecurityScopedResource()
                    defer { if scoped { bookmarked.stopAccessingSecurityScopedResource() } }
                    if let fresh = try? bookmarked.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
                        refreshedBookmark = fresh
                    }
                }
            }
        }
        let authority = (match["documentAuthority"] as? String) ?? ""
        if resolvedURL.path != path || refreshedBookmark != (match["bookmark"] as? Data) {
            recordRecent(
                name: resolvedURL.lastPathComponent,
                path: resolvedURL.path,
                authority: authority,
                bookmark: refreshedBookmark
            )
        }
        try startIntake(from: resolvedURL, purpose: "open", existingAuthority: authority.isEmpty ? nil : authority)
    }

    private func recordRecent(name: String, path: String, authority: String, bookmark: Data?) {
        var rows = (defaults.array(forKey: Self.recentsKey) as? [[String: Any]]) ?? []
        rows.removeAll {
            ($0["path"] as? String) == path ||
            (!authority.isEmpty && ($0["documentAuthority"] as? String) == authority)
        }
        var entry: [String: Any] = [
            "name": name,
            "path": path,
            "documentAuthority": authority,
            "ts": Date().timeIntervalSince1970 * 1000.0,
        ]
        if let bookmark {
            entry["bookmark"] = bookmark
        }
        rows.insert(entry, at: 0)
        if rows.count > 12 {
            rows = Array(rows.prefix(12))
        }
        defaults.set(rows, forKey: Self.recentsKey)
    }

    private func resolveBoundURL(_ bound: inout BoundDocument) -> URL {
        guard let bookmark = bound.bookmark else { return bound.url }
        var stale = false
        if let resolved = try? URL(resolvingBookmarkData: bookmark, options: [], relativeTo: nil, bookmarkDataIsStale: &stale) {
            bound.url = resolved
            if stale {
                let scoped = resolved.startAccessingSecurityScopedResource()
                defer { if scoped { resolved.stopAccessingSecurityScopedResource() } }
                if let fresh = try? resolved.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil) {
                    bound.bookmark = fresh
                }
            }
            return resolved
        }
        return bound.url
    }

    private func ensureSufficientDiskSpace(at directory: URL, requiredLength: Int) throws {
        let needed = max(Int64(0), Int64(requiredLength)) + Self.diskSpaceSafetyMargin
        if let available = availableDiskCapacityProvider(directory), available < needed {
            sweepStaleTemporaryDirectories(maxAge: 60)
            if let afterSweep = availableDiskCapacityProvider(directory), afterSweep < needed {
                throw Self.failure(Self.fullDiskMessage)
            }
        }
    }

    nonisolated static func queryAvailableDiskCapacity(at url: URL) -> Int64? {
        let target = url.hasDirectoryPath ? url : url.deletingLastPathComponent()
        if let values = try? target.resourceValues(forKeys: [
            .volumeAvailableCapacityForImportantUsageKey,
            .volumeAvailableCapacityKey,
        ]) {
            if let important = values.volumeAvailableCapacityForImportantUsage, important >= 0 {
                return important
            }
            if let standard = values.volumeAvailableCapacity {
                return Int64(standard)
            }
        }
        if let attrs = try? FileManager.default.attributesOfFileSystem(forPath: target.path),
           let free = (attrs[.systemFreeSize] as? NSNumber)?.int64Value {
            return free
        }
        return nil
    }

    nonisolated static func isOutOfSpaceError(_ error: Error) -> Bool {
        let nsError = error as NSError
        if nsError.domain == NSCocoaErrorDomain && nsError.code == NSFileWriteOutOfSpaceError {
            return true
        }
        if nsError.domain == NSPOSIXErrorDomain && nsError.code == Int(ENOSPC) {
            return true
        }
        if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? Error {
            return isOutOfSpaceError(underlying)
        }
        return false
    }

    nonisolated static func mapFilesystemWriteError(_ error: Error) -> Error {
        if isOutOfSpaceError(error) {
            return failure(fullDiskMessage)
        }
        let nsError = error as NSError
        if nsError.domain == "WatercolorDocuments" {
            return error
        }
        if nsError.domain == NSCocoaErrorDomain {
            if nsError.code == NSFileWriteNoPermissionError || nsError.code == NSFileWriteVolumeReadOnlyError {
                return failure(writePermissionMessage)
            }
            if nsError.code == NSFileNoSuchFileError || nsError.code == NSFileReadNoSuchFileError {
                return failure("That file is no longer in its folder. Use Save As to choose a new spot.")
            }
        }
        if nsError.domain == NSPOSIXErrorDomain {
            if nsError.code == Int(EACCES) || nsError.code == Int(EPERM) || nsError.code == Int(EROFS) {
                return failure(writePermissionMessage)
            }
            if nsError.code == Int(ENOENT) {
                return failure("That file is no longer in its folder. Use Save As to choose a new spot.")
            }
        }
        return failure(writeFailedMessage)
    }

    nonisolated static func plainOpenErrorMessage(for error: Error) -> String {
        let nsError = error as NSError
        if nsError.domain == "WatercolorDocuments" {
            return nsError.localizedDescription
        }
        if nsError.domain == NSCocoaErrorDomain {
            if nsError.code == NSFileReadNoPermissionError {
                return "Watercolor does not have permission to read that file."
            }
            if nsError.code == NSFileReadNoSuchFileError || nsError.code == NSFileNoSuchFileError {
                return "That file could not be found."
            }
        }
        return "Watercolor could not open that file."
    }

    private func cleanupStaging(_ dir: URL?) {
        guard let dir else { return }
        LiveStagingRegistry.shared.unregister(dir, owner: stagingOwnerId)
        try? FileManager.default.removeItem(at: dir)
    }

    // MARK: - Helpers

    nonisolated static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    nonisolated static func fileGeneration(for data: Data) -> String {
        "sha256:\(sha256Hex(data)):\(data.count)"
    }

    nonisolated static func streamedDigestAndLength(at url: URL) throws -> (digest: String, length: Int) {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        var total = 0
        while true {
            var finished = false
            try autoreleasepool {
                if let chunk = try handle.read(upToCount: 256 * 1024), !chunk.isEmpty {
                    hasher.update(data: chunk)
                    total += chunk.count
                } else {
                    finished = true
                }
            }
            if finished { break }
        }
        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
        return (digest, total)
    }

    nonisolated static func streamedFileGeneration(at url: URL) throws -> String {
        let (digest, length) = try streamedDigestAndLength(at: url)
        return "sha256:\(digest):\(length)"
    }

    nonisolated static func makeSharePreviewThumbnail(at fileURL: URL, maxPixelSize: Int = 512) -> UIImage? {
        let sourceOptions: [CFString: Any] = [
            kCGImageSourceShouldCache: false,
        ]
        guard let source = CGImageSourceCreateWithURL(fileURL as CFURL, sourceOptions as CFDictionary) else {
            return nil
        }
        let clampedMax = max(64, maxPixelSize)
        let thumbnailOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: clampedMax,
        ]
        guard let cgImage = CGImageSourceCreateThumbnailAtIndex(source, 0, thumbnailOptions as CFDictionary) else {
            return nil
        }
        return UIImage(cgImage: cgImage)
    }

    nonisolated static func sanitizeFilename(_ raw: String) -> String {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleaned = trimmed
            .replacingOccurrences(of: "/", with: "-")
            .replacingOccurrences(of: "\\", with: "-")
            .replacingOccurrences(of: ":", with: "-")
        if cleaned.isEmpty || cleaned == "." || cleaned == ".." {
            return "Painting.svg"
        }
        return String(cleaned.prefix(240))
    }

    private nonisolated static func byte(at index: Int, in data: Data) -> UInt8? {
        guard index >= 0 && index < data.count else { return nil }
        return data[data.startIndex + index]
    }

    private nonisolated static func sniffBinaryMimeType(in data: Data) -> String? {
        let b0 = byte(at: 0, in: data)
        let b1 = byte(at: 1, in: data)
        let b2 = byte(at: 2, in: data)
        let b3 = byte(at: 3, in: data)
        let b8 = byte(at: 8, in: data)
        let b9 = byte(at: 9, in: data)
        let b10 = byte(at: 10, in: data)
        let b11 = byte(at: 11, in: data)

        if b0 == 0x89 && b1 == 0x50 && b2 == 0x4E && b3 == 0x47 {
            return "image/png"
        }
        if b0 == 0xFF && b1 == 0xD8 && b2 == 0xFF {
            return "image/jpeg"
        }
        if b0 == 0x47 && b1 == 0x49 && b2 == 0x46 && b3 == 0x38 {
            return "image/gif"
        }
        if b0 == 0x52 && b1 == 0x49 && b2 == 0x46 && b3 == 0x46 &&
           b8 == 0x57 && b9 == 0x45 && b10 == 0x42 && b11 == 0x50 {
            return "image/webp"
        }
        if b0 == 0xFF && b1 == 0x0A {
            return "image/jxl"
        }
        if b0 == 0x00 && b1 == 0x00 && b2 == 0x00 && b3 == 0x0C {
            let b4 = byte(at: 4, in: data)
            let b5 = byte(at: 5, in: data)
            let b6 = byte(at: 6, in: data)
            let b7 = byte(at: 7, in: data)
            if b4 == 0x4A && b5 == 0x58 && b6 == 0x4C && b7 == 0x20 {
                return "image/jxl"
            }
        }
        if b0 == 0x25 && b1 == 0x50 && b2 == 0x44 && b3 == 0x46 {
            return "application/pdf"
        }
        if b0 == 0x50 && b1 == 0x4B && b2 == 0x03 && b3 == 0x04 {
            let headerWindow = data.prefix(256)
            if headerWindow.range(of: Data("image/openraster".utf8)) != nil {
                return "image/openraster"
            }
            return nil
        }
        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        if let source = CGImageSourceCreateWithData(data as CFData, sourceOptions as CFDictionary),
           CGImageSourceGetCount(source) > 0 {
            return "image/png"
        }
        return nil
    }

    nonisolated static func classifyIntakeType(for url: URL, data: Data) -> (binary: Bool, mime: String, supported: Bool) {
        let ext = url.pathExtension.lowercased()
        switch ext {
        case "svg":
            return (false, "image/svg+xml", true)
        case "html", "htm":
            return (false, "text/html", true)
        case "md", "markdown":
            return (false, "text/markdown", true)
        case "txt":
            return (false, "text/plain", true)
        case "json":
            return (false, "application/json", true)
        case "png":
            return (true, "image/png", true)
        case "jpg", "jpeg":
            return (true, "image/jpeg", true)
        case "webp":
            return (true, "image/webp", true)
        case "gif":
            return (true, "image/gif", true)
        case "jxl":
            return (true, "image/jxl", true)
        case "ora":
            return (true, "image/openraster", true)
        case "pdf":
            return (true, "application/pdf", true)
        case "heic":
            return (true, "image/heic", true)
        case "heif":
            return (true, "image/heif", true)
        case "avif":
            return (true, "image/avif", true)
        case "tif", "tiff":
            return (true, "image/tiff", true)
        case "bmp":
            return (true, "image/bmp", true)
        default:
            if let sniffed = sniffBinaryMimeType(in: data) {
                return (true, sniffed, true)
            }
            let sample = data.prefix(8192)
            let knownUnsupportedBinaryExts: Set<String> = [
                "exe", "dll", "dylib", "so", "dmg", "pkg", "iso", "zip", "tar", "gz",
                "7z", "rar", "mp3", "wav", "flac", "ogg", "m4a", "mp4", "mov", "mkv", "avi", "bin"
            ]
            if !knownUnsupportedBinaryExts.contains(ext),
               !sample.contains(0),
               String(data: sample, encoding: .utf8) != nil {
                return (false, "text/plain", true)
            }
            return (true, "application/octet-stream", false)
        }
    }

    nonisolated static func coordinatedRead(from url: URL, maxBytes: Int = WatercolorDocuments.maxDocumentBytes) throws -> Data {
        if (try? url.resourceValues(forKeys: [.isUbiquitousItemKey]).isUbiquitousItem) == true {
            try? FileManager.default.startDownloadingUbiquitousItem(at: url)
        }
        var coordError: NSError?
        var readError: Error?
        var output = Data()
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordError) { actualURL in
            do {
                if let size = (try? actualURL.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size > maxBytes {
                    throw Self.failure(Self.fileTooLargeMessage)
                }
                output = try Data(contentsOf: actualURL, options: [.mappedIfSafe])
                if output.count > maxBytes {
                    output = Data()
                    throw Self.failure(Self.fileTooLargeMessage)
                }
            } catch {
                readError = error
            }
        }
        if let coordError { throw coordError }
        if let readError { throw readError }
        return output
    }

    private nonisolated static func coordinatedDigestAndLength(from url: URL) throws -> (digest: String, length: Int) {
        if (try? url.resourceValues(forKeys: [.isUbiquitousItemKey]).isUbiquitousItem) == true {
            try? FileManager.default.startDownloadingUbiquitousItem(at: url)
        }
        var coordError: NSError?
        var readResult: Result<(digest: String, length: Int), Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: url, options: .withoutChanges, error: &coordError) { actualURL in
            readResult = Result { try Self.streamedDigestAndLength(at: actualURL) }
        }
        if let coordError { throw coordError }
        guard let readResult else { throw Self.failure("Could not verify file") }
        return try readResult.get()
    }

    private nonisolated static func coordinatedFileGeneration(from url: URL) throws -> String {
        let (digest, length) = try coordinatedDigestAndLength(from: url)
        return "sha256:\(digest):\(length)"
    }

    private static func saveInPlace(_ transfer: ActiveTransfer, to url: URL, expectedGeneration: String) throws -> String {
        guard let stagedFile = transfer.stagedFileURL else {
            throw Self.failure("Missing staged painting file")
        }
        var coordError: NSError?
        var result: Result<String, Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        // A second window or a file provider can write between separate coordination calls.
        // Hold one write accessor from the comparison of the opened file through readback.
        coordinator.coordinate(writingItemAt: url, options: .forReplacing, error: &coordError) { actualURL in
            result = Result {
                let fm = FileManager.default
                guard fm.fileExists(atPath: actualURL.path) else {
                    throw CocoaError(.fileNoSuchFile)
                }
                guard try Self.streamedFileGeneration(at: actualURL) == expectedGeneration else {
                    throw Self.failure("The file changed outside Watercolor")
                }
                do {
                    let replacementDir = try fm.url(
                        for: .itemReplacementDirectory,
                        in: .userDomainMask,
                        appropriateFor: actualURL,
                        create: true
                    )
                    defer { try? fm.removeItem(at: replacementDir) }
                    let tempTarget = replacementDir.appendingPathComponent(actualURL.lastPathComponent, isDirectory: false)
                    try fm.copyItem(at: stagedFile, to: tempTarget)
                    _ = try fm.replaceItemAt(actualURL, withItemAt: tempTarget, backupItemName: nil, options: [])
                } catch {
                    throw Self.mapFilesystemWriteError(error)
                }
                let (digest, length) = try Self.streamedDigestAndLength(at: actualURL)
                guard length == transfer.expectedLength && digest == transfer.expectedDigest else {
                    throw Self.failure("Watercolor could not verify the saved file. Try saving again.")
                }
                return "sha256:\(digest):\(length)"
            }
        }
        if let coordError { throw coordError }
        guard let result else { throw Self.failure("Watercolor could not verify the saved file. Try saving again.") }
        return try result.get()
    }

    private nonisolated static func boundedString(_ raw: Any?, max: Int, field: String) throws -> String {
        guard let str = raw as? String else {
            throw failure("Missing \(field)")
        }
        let trimmed = str.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty && trimmed.count <= max else {
            throw failure("Invalid \(field)")
        }
        return trimmed
    }

    private nonisolated static func failure(_ message: String) -> NSError {
        NSError(domain: "WatercolorDocuments", code: 1, userInfo: [NSLocalizedDescriptionKey: message])
    }
}
