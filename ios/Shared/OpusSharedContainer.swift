import Foundation
import UniformTypeIdentifiers

struct OpusSharedInboxItem: Codable, Equatable, Sendable {
    let id: String
    let relativePath: String
    let originalName: String
    let mimeType: String
    let byteCount: Int64
    let createdAt: TimeInterval
}

struct OpusSharedBatchManifest: Codable, Equatable, Sendable {
    let batchId: String
    let items: [OpusSharedInboxItem]
    let ignoredCount: Int
    let createdAt: TimeInterval
}

struct OpusSharedStagedEntry: Equatable, Sendable {
    let item: OpusSharedInboxItem
    let url: URL
}

enum OpusShareAttachmentDisposition: Equatable, Sendable {
    case supported(typeIdentifier: String)
    case protected(fileName: String?)
    case unsupported(fileName: String?)
}

enum OpusSharedContainerError: LocalizedError, Equatable, Sendable {
    case emptyFile
    case streamOpenFailed
    case streamWriteFailed
    case containerUnavailable
    case outsideContainer
    case protectedMedia(String?)
    case unsupportedFile(String?)

    var errorDescription: String? {
        switch self {
        case .emptyFile:
            return "The selected media file is empty."
        case .streamOpenFailed:
            return "Opus Converter could not read the selected media file."
        case .streamWriteFailed:
            return "Opus Converter could not prepare this file. Check available storage and try again."
        case .containerUnavailable:
            return "Opus Converter could not open its shared folder. Open the app and try again."
        case .outsideContainer:
            return "Opus Converter could not access that file location."
        case .protectedMedia(let rawName):
            if let rawName {
                let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    let clean = OpusSharedContainer.sanitizeFileName(trimmed)
                    return "Opus Converter cannot convert \(clean) because it is protected by DRM. Choose an unprotected audio or video file."
                }
            }
            return "Songs from Apple Music and other DRM-protected files cannot be converted. Choose an unprotected audio or video file."
        case .unsupportedFile(let rawName):
            if let rawName {
                let trimmed = rawName.trimmingCharacters(in: .whitespacesAndNewlines)
                if !trimmed.isEmpty {
                    let clean = OpusSharedContainer.sanitizeFileName(trimmed)
                    return "Opus Converter cannot convert \(clean). Share an audio file or a video with audio."
                }
            }
            return "Opus Converter supports audio and video files only. Share an audio file or a video with audio."
        }
    }
}

enum OpusSharedContainer {
    static let appGroupIdentifier = "group.app.opusconverter"
    static let urlScheme = "opusconverter"
    static let chunkSize = 64 * 1024

    static let supportedMediaExtensions: Set<String> = [
        "opus", "ogg", "oga", "spx", "mp3", "mp2", "m4a", "m4b", "m4r", "aac",
        "wav", "wave", "flac", "alac", "aif", "aiff", "aifc", "caf", "amr",
        "ac3", "eac3", "dts", "mp4", "mov", "m4v", "mkv", "mka", "webm", "weba",
        "ts", "mts", "m2ts", "3gp", "3g2", "avi", "wma",
    ]

    static let videoMediaExtensions: Set<String> = [
        "mp4", "mov", "m4v", "mkv", "webm", "ts", "mts", "m2ts", "3gp", "3g2", "avi",
    ]

    static let audioOnlyMediaExtensions: Set<String> = [
        "opus", "ogg", "oga", "spx", "mp3", "mp2", "m4a", "m4b", "m4r", "aac",
        "wav", "wave", "flac", "alac", "aif", "aiff", "aifc", "caf", "amr",
        "ac3", "eac3", "dts", "mka", "weba", "wma",
    ]

    /// Determines whether an opened media file is a video container rather than audio-only media.
    static func isVideoMedia(
        fileName: String?,
        mimeType: String? = nil,
        typeIdentifier: String? = nil
    ) -> Bool {
        if let rawName = fileName?.trimmingCharacters(in: .whitespacesAndNewlines), !rawName.isEmpty {
            let ext = URL(fileURLWithPath: rawName).pathExtension.lowercased()
            if audioOnlyMediaExtensions.contains(ext) {
                return false
            }
            if videoMediaExtensions.contains(ext) {
                return true
            }
        }
        if let rawMime = mimeType?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(), !rawMime.isEmpty {
            let baseMime = String(rawMime.prefix { $0 != Character(UnicodeScalar(59)) }).trimmingCharacters(in: .whitespaces)
            if baseMime.hasPrefix("audio/") {
                return false
            }
            if baseMime.hasPrefix("video/") {
                return true
            }
        }
        if let rawType = typeIdentifier?.trimmingCharacters(in: .whitespacesAndNewlines),
           !rawType.isEmpty,
           let ut = UTType(rawType) {
            if ut.conforms(to: .audio) && !ut.conforms(to: .movie) && !ut.conforms(to: .video) {
                return false
            }
            if ut.conforms(to: .movie) || ut.conforms(to: .video) {
                return true
            }
        }
        return false
    }

    /// Content types offered to `UIDocumentPickerViewController` so containers like Opus, Ogg, MKV, WebM,
    /// AC-3, DTS, and FLAC are never greyed out in Files even when iOS does not map them to `.audio` or `.movie`.
    static var pickerContentTypes: [UTType] {
        var types: [UTType] = [.audio, .movie, .audiovisualContent]
        var seen: Set<String> = Set(types.map(\.identifier))
        for ext in supportedMediaExtensions.sorted() {
            if let ut = UTType(filenameExtension: ext), !seen.contains(ut.identifier) {
                seen.insert(ut.identifier)
                types.append(ut)
            }
        }
        return types
    }

    static let protectedExtensions: Set<String> = [
        "m4p", "movpkg", "aa", "aax",
    ]

    static let protectedTypeIdentifiers: Set<String> = [
        "com.apple.protected-mpeg-4-audio",
        "com.apple.protected-mpeg-4-video",
        "com.apple.streaming-movie-package",
        "com.audible.aa-audio",
        "com.audible.aax-audio",
    ]

    static let unsupportedExtensions: Set<String> = [
        "pdf", "jpg", "jpeg", "png", "heic", "heif", "gif", "webp", "jxl",
        "svg", "bmp", "tif", "tiff", "txt", "md", "rtf", "rtfd", "html", "htm",
        "xml", "json", "csv", "plist", "zip", "tar", "gz", "7z", "rar",
        "doc", "docx", "xls", "xlsx", "ppt", "pptx", "pages", "numbers", "key",
    ]

    static var isRunningInAppExtension: Bool {
        Bundle.main.bundleURL.pathExtension.lowercased() == "appex"
    }

    static func resolveWritableRootDirectory(
        overrideRoot: URL? = nil,
        isExtensionProcess: Bool = isRunningInAppExtension,
        groupContainerProvider: (String) -> URL? = { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    ) throws -> URL {
        if let overrideRoot {
            try FileManager.default.createDirectory(at: overrideRoot, withIntermediateDirectories: true)
            return overrideRoot
        }
        if let groupURL = groupContainerProvider(appGroupIdentifier) {
            let dir = groupURL.appendingPathComponent("SharedInbox", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            return dir
        }
        if isExtensionProcess {
            throw OpusSharedContainerError.containerUnavailable
        }
        let fallback = FileManager.default.temporaryDirectory.appendingPathComponent("OpusSharedInboxFallback", isDirectory: true)
        try FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
        return fallback
    }

    static func rootDirectory(overrideRoot: URL? = nil) -> URL {
        if let resolved = try? resolveWritableRootDirectory(overrideRoot: overrideRoot) {
            return resolved
        }
        let fallback = FileManager.default.temporaryDirectory.appendingPathComponent("OpusSharedInboxFallback", isDirectory: true)
        try? FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
        return fallback
    }

    static func isURLConfined(_ targetURL: URL, inside directoryURL: URL) -> Bool {
        let parentPath = directoryURL.standardizedFileURL.path
        let childPath = targetURL.standardizedFileURL.path
        let prefix = parentPath.hasSuffix("/") ? parentPath : (parentPath + "/")
        return childPath.hasPrefix(prefix) && childPath.count > prefix.count
    }

    /// Classifies an incoming Share Extension attachment's registered UTI list and suggested name
    /// before loading bytes so audio/video files are accepted and unsupported items report a plain message.
    static func classifyAttachment(
        registeredTypeIdentifiers: [String],
        suggestedName: String?
    ) -> OpusShareAttachmentDisposition {
        let trimmedSuggested = suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines)
        let ext = trimmedSuggested.map { URL(fileURLWithPath: $0).pathExtension.lowercased() } ?? ""

        if !ext.isEmpty && protectedExtensions.contains(ext) {
            return .protected(fileName: trimmedSuggested)
        }
        if registeredTypeIdentifiers.contains(where: { protectedTypeIdentifiers.contains($0.lowercased()) }) {
            return .protected(fileName: trimmedSuggested)
        }
        if registeredTypeIdentifiers.contains(where: { $0.lowercased().hasPrefix("com.apple.itunes.") }) {
            return .protected(fileName: trimmedSuggested)
        }

        let explicitMediaTypes: [UTType] = [.audio, .movie, .mpeg4Movie, .quickTimeMovie, .audiovisualContent]
        for candidateId in registeredTypeIdentifiers {
            guard let utType = UTType(candidateId) else { continue }
            for mediaType in explicitMediaTypes where utType.conforms(to: mediaType) {
                return .supported(typeIdentifier: candidateId)
            }
        }

        if !ext.isEmpty && unsupportedExtensions.contains(ext) {
            return .unsupported(fileName: trimmedSuggested)
        }

        // Check if any registered UTI maps to a known supported audio/video extension (such as org.xiph.opus or matroska)
        for candidateId in registeredTypeIdentifiers {
            if let utType = UTType(candidateId) {
                if let prefExt = utType.preferredFilenameExtension?.lowercased(),
                   supportedMediaExtensions.contains(prefExt) {
                    return .supported(typeIdentifier: candidateId)
                }
                if utType.conforms(to: .image) || utType.conforms(to: .pdf) || utType.conforms(to: .archive) {
                    return .unsupported(fileName: trimmedSuggested)
                }
            }
        }

        // Generic file URL or data attachments from Files may carry a supported extension on the file itself
        let genericLoadableTypes: [UTType] = [.fileURL, .data]
        for genericType in genericLoadableTypes {
            if let match = registeredTypeIdentifiers.first(where: { id in
                id == genericType.identifier || (UTType(id)?.conforms(to: genericType) == true)
            }) {
                if !ext.isEmpty && !supportedMediaExtensions.contains(ext) {
                    return .unsupported(fileName: trimmedSuggested)
                }
                return .supported(typeIdentifier: match)
            }
        }

        return .unsupported(fileName: trimmedSuggested)
    }

    /// Validates that a local file URL points to a supported audio or video container rather than a document, photo, or archive.
    static func validateSupportedMedia(
        url: URL,
        preferredName: String? = nil,
        typeIdentifier: String? = nil
    ) throws {
        let candidateName = (preferredName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? url.lastPathComponent
        guard url.isFileURL else {
            throw OpusSharedContainerError.unsupportedFile(candidateName)
        }

        let nameExt = URL(fileURLWithPath: candidateName).pathExtension.lowercased()
        let urlExt = url.pathExtension.lowercased()
        let effectiveExt = !nameExt.isEmpty ? nameExt : urlExt

        if !effectiveExt.isEmpty && (protectedExtensions.contains(effectiveExt) || protectedExtensions.contains(urlExt)) {
            throw OpusSharedContainerError.protectedMedia(candidateName)
        }
        if let typeIdentifier, protectedTypeIdentifiers.contains(typeIdentifier.lowercased()) {
            throw OpusSharedContainerError.protectedMedia(candidateName)
        }
        if hasDRMHeaderSignature(at: url) {
            throw OpusSharedContainerError.protectedMedia(candidateName)
        }

        if !effectiveExt.isEmpty {
            if supportedMediaExtensions.contains(effectiveExt) {
                try verifyNonEmptyRegularFileIfPresent(at: url)
                return
            }
            if unsupportedExtensions.contains(effectiveExt) {
                throw OpusSharedContainerError.unsupportedFile(candidateName)
            }
        }

        if let typeIdentifier, let utType = UTType(typeIdentifier) {
            if utType.conforms(to: .audio) || utType.conforms(to: .movie) || utType.conforms(to: .audiovisualContent) {
                try verifyNonEmptyRegularFileIfPresent(at: url)
                return
            }
            if utType.conforms(to: .image) || utType.conforms(to: .pdf) || utType.conforms(to: .archive) {
                throw OpusSharedContainerError.unsupportedFile(candidateName)
            }
        }

        if !effectiveExt.isEmpty, let extType = UTType(filenameExtension: effectiveExt) {
            if extType.conforms(to: .audio) || extType.conforms(to: .movie) || extType.conforms(to: .audiovisualContent) {
                try verifyNonEmptyRegularFileIfPresent(at: url)
                return
            }
        }

        throw OpusSharedContainerError.unsupportedFile(candidateName)
    }

    private static func verifyNonEmptyRegularFileIfPresent(at url: URL) throws {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else {
            return
        }
        let fileType = attributes[.type] as? FileAttributeType
        let fileSize = (attributes[.size] as? NSNumber)?.int64Value
        if fileType == .typeRegular && fileSize == 0 {
            throw OpusSharedContainerError.emptyFile
        }
    }

    /// Inspects up to the first 64 KiB of a local file for FairPlay / ISO BMFF (`M4P `, `drms`, `enca`, `sinf`)
    /// or Windows Media DRM Content Encryption header objects without calling any FileTimestamp APIs.
    static func hasDRMHeaderSignature(at url: URL) -> Bool {
        guard url.isFileURL,
              let handle = try? FileHandle(forReadingFrom: url) else {
            return false
        }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 65_536), head.count >= 16 else {
            return false
        }
        let bytes = [UInt8](head)

        // 1. ASF / WMA Header Object with Content Encryption or Extended Content Encryption sub-object
        let asfHeaderGUID: [UInt8] = [0x30, 0x26, 0xB2, 0x75, 0x8E, 0x66, 0xCF, 0x11, 0xA6, 0xD9, 0x00, 0xAA, 0x00, 0x62, 0xCE, 0x6C]
        if bytes.count >= 30 && Array(bytes[0..<16]) == asfHeaderGUID {
            let contentEncryptionGUID: [UInt8] = [0xFB, 0xB3, 0x11, 0x22, 0x23, 0xBD, 0xD2, 0x11, 0xB4, 0xB7, 0x00, 0xA0, 0xC9, 0x55, 0xFC, 0x6E]
            let extContentEncryptionGUID: [UInt8] = [0x14, 0xE6, 0x8A, 0x29, 0x22, 0x26, 0x17, 0x4C, 0xB9, 0x35, 0xDA, 0xE0, 0x7E, 0xE9, 0x28, 0x9C]
            var pos = 30
            while pos + 24 <= bytes.count {
                let guid = Array(bytes[pos..<(pos + 16)])
                if guid == contentEncryptionGUID || guid == extContentEncryptionGUID {
                    return true
                }
                var objSize: UInt64 = 0
                for b in 0..<8 {
                    objSize |= UInt64(bytes[pos + 16 + b]) << (UInt64(b) * 8)
                }
                guard objSize >= 24, objSize <= UInt64(bytes.count - pos) else { break }
                pos += Int(objSize)
            }
            return false
        }

        // 2. ISO BMFF / QuickTime box walk (`ftyp` major brand `M4P ` or encrypted sample entries `enca` / `drms`)
        func fourCC(_ offset: Int) -> String? {
            guard offset + 4 <= bytes.count else { return nil }
            return String(bytes: bytes[offset..<(offset + 4)], encoding: .isoLatin1)
        }
        func u32BE(_ offset: Int) -> Int {
            let b0: Int = Int(bytes[offset]) << 24
            let b1: Int = Int(bytes[offset + 1]) << 16
            let b2: Int = Int(bytes[offset + 2]) << 8
            let b3: Int = Int(bytes[offset + 3])
            let hi: Int = b0 | b1
            let lo: Int = b2 | b3
            return hi | lo
        }
        func scanBoxes(from start: Int, to limit: Int, depth: Int) -> Bool {
            guard depth <= 8 else { return false }
            var cursor = start
            let containerBoxes: Set<String> = ["moov", "trak", "mdia", "minf", "stbl"]
            while cursor + 8 <= limit {
                let rawSize = u32BE(cursor)
                guard let kind = fourCC(cursor + 4) else { break }
                let headerLen: Int
                let boxEnd: Int
                if rawSize == 1 {
                    guard cursor + 16 <= limit else { break }
                    let hi = UInt64(UInt32(bitPattern: Int32(truncatingIfNeeded: u32BE(cursor + 8))))
                    let lo = UInt64(UInt32(bitPattern: Int32(truncatingIfNeeded: u32BE(cursor + 12))))
                    let size64 = (hi << 32) | lo
                    guard size64 >= 16 else { break }
                    headerLen = 16
                    boxEnd = size64 > UInt64(limit - cursor) ? limit : cursor + Int(size64)
                } else if rawSize == 0 {
                    headerLen = 8
                    boxEnd = limit
                } else {
                    guard rawSize >= 8 else { break }
                    headerLen = 8
                    boxEnd = min(limit, cursor + rawSize)
                }
                let payloadStart = cursor + headerLen
                if kind == "ftyp", payloadStart + 4 <= boxEnd, fourCC(payloadStart) == "M4P " {
                    return true
                }
                if kind == "enca" || kind == "drms" || kind == "sinf" {
                    return true
                }
                if kind == "stsd", payloadStart + 8 <= boxEnd {
                    if scanBoxes(from: payloadStart + 8, to: boxEnd, depth: depth + 1) {
                        return true
                    }
                } else if containerBoxes.contains(kind), payloadStart < boxEnd {
                    if scanBoxes(from: payloadStart, to: boxEnd, depth: depth + 1) {
                        return true
                    }
                }
                if boxEnd <= cursor { break }
                cursor = boxEnd
            }
            return false
        }

        if fourCC(4) == "ftyp" || fourCC(4) == "moov" {
            return scanBoxes(from: 0, to: bytes.count, depth: 0)
        }
        return false
    }

    /// Copies a file into the shared inbox using a fixed 64 KiB buffer so multi-gigabyte 4K videos
    /// stay well inside the Share Extension memory ceiling.
    /// Resolves a clean file name that preserves a media extension even when an app shares an attachment
    /// whose temporary file URL and `suggestedName` both omit an extension (for example `"Voice Memo"` with `com.apple.m4a-audio`).
    static func resolvedMediaFileName(
        suggestedName: String?,
        sourceURL: URL,
        typeIdentifier: String? = nil
    ) -> String? {
        let trimmedSuggested = (suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
        let urlExt = sourceURL.pathExtension
        let typeExt = typeIdentifier.flatMap { UTType($0)?.preferredFilenameExtension }
        let fallbackExt = !urlExt.isEmpty ? urlExt : (typeExt ?? "")

        if let trimmedSuggested {
            let suggestedExt = URL(fileURLWithPath: trimmedSuggested).pathExtension
            if !suggestedExt.isEmpty || fallbackExt.isEmpty {
                return trimmedSuggested
            }
            return "\(trimmedSuggested).\(fallbackExt)"
        }
        if !urlExt.isEmpty {
            return nil
        }
        if !fallbackExt.isEmpty {
            let base = sourceURL.lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
            let stem = base.isEmpty ? "Shared Audio" : base
            return "\(stem).\(fallbackExt)"
        }
        return nil
    }

    static func removeStagedItem(_ item: OpusSharedInboxItem, overrideRoot: URL? = nil) {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        let targetURL = root.appendingPathComponent(item.relativePath, isDirectory: false)
        guard isURLConfined(targetURL, inside: filesDir) else { return }
        try? FileManager.default.removeItem(at: targetURL)
    }

    static func stageFileStreaming(
        from sourceURL: URL,
        preferredName: String? = nil,
        mimeType: String = "application/octet-stream",
        typeIdentifier: String? = nil,
        overrideRoot: URL? = nil
    ) throws -> OpusSharedInboxItem {
        let root = try resolveWritableRootDirectory(overrideRoot: overrideRoot)
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        try FileManager.default.createDirectory(at: filesDir, withIntermediateDirectories: true)

        let itemId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let resolvedPreferred = resolvedMediaFileName(
            suggestedName: preferredName,
            sourceURL: sourceURL,
            typeIdentifier: typeIdentifier
        )
        let rawName = resolvedPreferred ?? sourceURL.lastPathComponent
        try validateSupportedMedia(url: sourceURL, preferredName: rawName, typeIdentifier: typeIdentifier)
        let safeFileName = sanitizeFileName(rawName)
        let relativePath = "Files/\(itemId)-\(safeFileName)"
        let destinationURL = root.appendingPathComponent(relativePath, isDirectory: false)
        guard isURLConfined(destinationURL, inside: filesDir) else {
            throw OpusSharedContainerError.outsideContainer
        }

        let scoped = sourceURL.startAccessingSecurityScopedResource()
        defer {
            if scoped { sourceURL.stopAccessingSecurityScopedResource() }
        }

        var coordinatorError: NSError?
        var copyResult: Result<Int64, Error> = .failure(OpusSharedContainerError.streamOpenFailed)
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: sourceURL, options: .withoutChanges, error: &coordinatorError) { coordinatedURL in
            copyResult = Result {
                try streamBytes(from: coordinatedURL, to: destinationURL)
            }
        }
        if let coordinatorError {
            try? FileManager.default.removeItem(at: destinationURL)
            if isOutOfSpaceError(coordinatorError) {
                throw OpusSharedContainerError.streamWriteFailed
            }
            throw coordinatorError
        }
        let totalBytes: Int64
        do {
            totalBytes = try copyResult.get()
        } catch {
            try? FileManager.default.removeItem(at: destinationURL)
            if isOutOfSpaceError(error) {
                throw OpusSharedContainerError.streamWriteFailed
            }
            throw error
        }
        guard totalBytes > 0 else {
            try? FileManager.default.removeItem(at: destinationURL)
            throw OpusSharedContainerError.emptyFile
        }

        return OpusSharedInboxItem(
            id: itemId,
            relativePath: relativePath,
            originalName: safeFileName,
            mimeType: mimeType,
            byteCount: totalBytes,
            createdAt: Date().timeIntervalSince1970
        )
    }

    static func writeBatchManifest(
        items: [OpusSharedInboxItem],
        ignoredCount: Int = 0,
        overrideRoot: URL? = nil
    ) throws -> OpusSharedBatchManifest {
        let root = try resolveWritableRootDirectory(overrideRoot: overrideRoot)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        try FileManager.default.createDirectory(at: batchesDir, withIntermediateDirectories: true)

        let batchId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let manifest = OpusSharedBatchManifest(
            batchId: batchId,
            items: items,
            ignoredCount: max(0, ignoredCount),
            createdAt: Date().timeIntervalSince1970
        )
        let data = try JSONEncoder().encode(manifest)
        let manifestURL = batchesDir.appendingPathComponent("\(batchId).json", isDirectory: false)
        guard isURLConfined(manifestURL, inside: batchesDir) else {
            throw OpusSharedContainerError.outsideContainer
        }
        try data.write(to: manifestURL, options: .atomic)
        return manifest
    }

    /// Restores any `.claiming` manifest left behind if the host process exited mid-claim while its staged file still exists,
    /// and sweeps stale orphaned files left in `Files/` if the extension exited before writing a manifest.
    static func recoverInterruptedClaims(overrideRoot: URL? = nil) {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        if let entries = try? FileManager.default.contentsOfDirectory(at: batchesDir, includingPropertiesForKeys: nil) {
            for claimURL in entries where claimURL.pathExtension == "claiming" {
                let base = claimURL.deletingPathExtension().lastPathComponent
                let jsonURL = batchesDir.appendingPathComponent("\(base).json", isDirectory: false)
                if FileManager.default.fileExists(atPath: jsonURL.path) {
                    try? FileManager.default.removeItem(at: claimURL)
                } else {
                    try? FileManager.default.moveItem(at: claimURL, to: jsonURL)
                }
            }
        }
        _ = sweepOrphanedStagedFiles(overrideRoot: overrideRoot)
    }

    /// Removes regular files in `SharedInbox/Files` that are not referenced by any manifest in `Batches`
    /// and are older than `minimumAgeSeconds`, keeping active in-progress staging untouched.
    @discardableResult
    static func sweepOrphanedStagedFiles(
        overrideRoot: URL? = nil,
        minimumAgeSeconds: TimeInterval = 3600,
        now: Date = Date()
    ) -> Int {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        guard let stagedCandidates = try? FileManager.default.contentsOfDirectory(
            at: filesDir,
            includingPropertiesForKeys: [.isRegularFileKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return 0
        }

        var referencedPaths: Set<String> = []
        if let batchFiles = try? FileManager.default.contentsOfDirectory(at: batchesDir, includingPropertiesForKeys: nil) {
            for batchURL in batchFiles {
                let ext = batchURL.pathExtension
                guard ext == "json" || ext == "claiming" else { continue }
                guard let data = try? Data(contentsOf: batchURL),
                      let manifest = try? JSONDecoder().decode(OpusSharedBatchManifest.self, from: data) else {
                    // Abort sweep conservatively if a manifest is unreadable or mid-write.
                    return 0
                }
                for item in manifest.items {
                    let candidate = root.appendingPathComponent(item.relativePath, isDirectory: false)
                    referencedPaths.insert(candidate.standardizedFileURL.path)
                }
            }
        }

        var removed = 0
        for fileURL in stagedCandidates where isURLConfined(fileURL, inside: filesDir) {
            let standardized = fileURL.standardizedFileURL.path
            if referencedPaths.contains(standardized) {
                continue
            }
            guard let values = try? fileURL.resourceValues(forKeys: [.isRegularFileKey, .contentModificationDateKey]),
                  values.isRegularFile == true else {
                continue
            }
            let modified = values.contentModificationDate ?? .distantPast
            guard now.timeIntervalSince(modified) >= minimumAgeSeconds else {
                continue
            }
            if (try? FileManager.default.removeItem(at: fileURL)) != nil {
                removed += 1
            }
        }
        return removed
    }

    /// Hands each pending batch's first valid staged file, with its own item, to `take`, then clears the batch.
    /// Atomically renames `<batchId>.json` to `<batchId>.claiming` before invoking `take` so concurrent or repeated
    /// lifecycle callbacks never deliver the same shared file twice. A batch whose `take` throws restores its manifest
    /// and files so the next launch retries it.
    static func receivePendingBatches(
        batchId: String? = nil,
        overrideRoot: URL? = nil,
        take: (OpusSharedStagedEntry, OpusSharedBatchManifest) throws -> Void
    ) {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        for manifestURL in manifestURLs(batchId: batchId, root: root) {
            let baseName = manifestURL.deletingPathExtension().lastPathComponent
            let claimingURL = batchesDir.appendingPathComponent("\(baseName).claiming", isDirectory: false)
            do {
                try FileManager.default.moveItem(at: manifestURL, to: claimingURL)
            } catch {
                // Another caller already claimed or removed this manifest.
                continue
            }

            guard let data = try? Data(contentsOf: claimingURL),
                  let manifest = try? JSONDecoder().decode(OpusSharedBatchManifest.self, from: data) else {
                try? FileManager.default.removeItem(at: claimingURL)
                continue
            }
            let entries = stagedEntries(of: manifest, root: root)
            if let first = entries.first {
                do {
                    try take(first, manifest)
                } catch {
                    try? FileManager.default.moveItem(at: claimingURL, to: manifestURL)
                    continue
                }
                for extra in entries.dropFirst() where isStagedRegularFile(extra.url, byteCount: extra.item.byteCount) {
                    try? FileManager.default.removeItem(at: extra.url)
                }
            }
            try? FileManager.default.removeItem(at: claimingURL)
        }
    }

    private static func manifestURLs(batchId: String?, root: URL) -> [URL] {
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        guard let entries = try? FileManager.default.contentsOfDirectory(at: batchesDir, includingPropertiesForKeys: nil) else {
            return []
        }
        if let batchId, !batchId.isEmpty {
            return entries.filter { $0.lastPathComponent == "\(batchId).json" }
        }
        return entries.filter { $0.pathExtension == "json" }.sorted { $0.lastPathComponent < $1.lastPathComponent }
    }

    private static func stagedEntries(of manifest: OpusSharedBatchManifest, root: URL) -> [OpusSharedStagedEntry] {
        var entries: [OpusSharedStagedEntry] = []
        for item in manifest.items {
            guard let url = stagedFileURL(for: item, root: root) else { continue }
            guard !entries.contains(where: { $0.url == url }) else { continue }
            entries.append(OpusSharedStagedEntry(item: item, url: url))
        }
        return entries
    }

    /// The staged file an item names, only when it is `Files/<item id>-<name>` and a regular file of the recorded size.
    private static func stagedFileURL(for item: OpusSharedInboxItem, root: URL) -> URL? {
        let parts = item.relativePath.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 2, parts[0] == "Files", isStagedItemId(item.id) else { return nil }
        let fileName = String(parts[1])
        let prefix = "\(item.id)-"
        guard fileName.hasPrefix(prefix), fileName.count > prefix.count else { return nil }
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        let url = filesDir.appendingPathComponent(fileName, isDirectory: false)
        return isStagedRegularFile(url, byteCount: item.byteCount) ? url : nil
    }

    private static func isStagedItemId(_ id: String) -> Bool {
        let hexDigits = Set("0123456789abcdef")
        return id.count == 32 && id.allSatisfy { hexDigits.contains($0) }
    }

    /// `attributesOfItem` does not follow a symbolic link, so a link never counts as a staged file.
    private static func isStagedRegularFile(_ url: URL, byteCount: Int64) -> Bool {
        guard let attributes = try? FileManager.default.attributesOfItem(atPath: url.path) else { return false }
        let type = attributes[.type] as? FileAttributeType
        let size = attributes[.size] as? NSNumber
        return type == .typeRegular && size?.int64Value == byteCount
    }

    static func sanitizeFileName(_ raw: String) -> String {
        var forbidden = CharacterSet.controlCharacters
        forbidden.insert(charactersIn: "/\\:*?\"<>|")
        let replaced = raw.components(separatedBy: forbidden).joined(separator: "_")
        let trimmed = replaced
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != ".", trimmed != ".." else {
            return "media"
        }
        return String(trimmed.prefix(160))
    }

    static func inferredMimeType(for url: URL, preferredName: String? = nil, typeIdentifier: String? = nil) -> String {
        let nameExt = preferredName.map { URL(fileURLWithPath: $0).pathExtension } ?? ""
        let ext = !nameExt.isEmpty ? nameExt : url.pathExtension
        if !ext.isEmpty,
           let type = UTType(filenameExtension: ext),
           let mime = type.preferredMIMEType {
            return mime
        }
        if let typeIdentifier,
           let utType = UTType(typeIdentifier),
           let mime = utType.preferredMIMEType {
            return mime
        }
        return "application/octet-stream"
    }

    private static func streamBytes(from source: URL, to destination: URL) throws -> Int64 {
        guard let input = InputStream(url: source),
              let output = OutputStream(url: destination, append: false) else {
            throw OpusSharedContainerError.streamOpenFailed
        }
        input.open()
        output.open()
        defer {
            input.close()
            output.close()
        }

        var buffer = [UInt8](repeating: 0, count: chunkSize)
        var total: Int64 = 0
        while input.hasBytesAvailable {
            if Task.isCancelled {
                throw CancellationError()
            }
            let readCount = input.read(&buffer, maxLength: buffer.count)
            if readCount < 0 {
                throw input.streamError ?? OpusSharedContainerError.streamOpenFailed
            }
            if readCount == 0 {
                break
            }
            var writtenOffset = 0
            while writtenOffset < readCount {
                let wrote = buffer.withUnsafeBytes { rawPtr -> Int in
                    guard let base = rawPtr.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return -1 }
                    return output.write(base.advanced(by: writtenOffset), maxLength: readCount - writtenOffset)
                }
                if wrote <= 0 {
                    if let streamErr = output.streamError, !isOutOfSpaceError(streamErr) {
                        throw OpusSharedContainerError.streamWriteFailed
                    }
                    throw OpusSharedContainerError.streamWriteFailed
                }
                writtenOffset += wrote
            }
            total += Int64(readCount)
        }
        return total
    }

    static func isOutOfSpaceError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        if nsErr.domain == NSCocoaErrorDomain && nsErr.code == NSFileWriteOutOfSpaceError {
            return true
        }
        if nsErr.domain == NSPOSIXErrorDomain && nsErr.code == Int(ENOSPC) {
            return true
        }
        if let underlying = nsErr.userInfo[NSUnderlyingErrorKey] as? Error {
            return isOutOfSpaceError(underlying)
        }
        return false
    }
}
