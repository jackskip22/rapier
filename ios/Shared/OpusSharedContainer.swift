import Darwin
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

final class OpusCancellationToken: @unchecked Sendable {
    private let lock = NSLock()
    private var canceled = false
    private var attachedProgress: Progress?

    var isCanceled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return canceled
    }

    func attach(_ progress: Progress?) {
        guard let progress else { return }
        lock.lock()
        let shouldCancelNow = canceled
        if !shouldCancelNow {
            attachedProgress = progress
        }
        lock.unlock()
        if shouldCancelNow {
            progress.cancel()
        }
    }

    func cancel() {
        lock.lock()
        let wasCanceled = canceled
        canceled = true
        let progress = attachedProgress
        attachedProgress = nil
        lock.unlock()
        if !wasCanceled {
            progress?.cancel()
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

        // Prefer raw file data ahead of public.file-url so dual-typed providers stage media bytes rather than a URL representation
        let genericLoadableTypes: [UTType] = [.data, .fileURL]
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

    /// Prefers a concrete registered movie/audiovisual container UTI (such as QuickTime `.mov` for ProRes, HDR, or Spatial Audio)
    /// ahead of abstract `public.movie` so `PHPicker` hands over the original container without transcoding.
    static func preferredMovieTypeIdentifier(
        registeredTypeIdentifiers: [String],
        hasConformingType: (String) -> Bool
    ) -> String? {
        for candidate in registeredTypeIdentifiers {
            guard let utType = UTType(candidate) else { continue }
            if utType != .movie,
               utType != .audiovisualContent,
               (utType.conforms(to: .movie) || utType.conforms(to: .audiovisualContent)),
               hasConformingType(candidate) {
                return candidate
            }
        }
        let fallbacks = [UTType.movie.identifier, UTType.audiovisualContent.identifier]
        return fallbacks.first(where: hasConformingType)
    }

    /// Unwraps an iCloud sidecar placeholder URL (for example `.Interview.flac.icloud` to `Interview.flac`).
    static func resolvedCloudPlaceholderURL(_ url: URL) -> URL {
        guard url.isFileURL else { return url }
        let name = url.lastPathComponent
        guard name.hasPrefix("."),
              name.lowercased().hasSuffix(".icloud") else {
            return url
        }
        let start = name.index(after: name.startIndex)
        let end = name.index(name.endIndex, offsetBy: -".icloud".count)
        guard start < end else { return url }
        let realName = String(name[start..<end])
        guard !realName.isEmpty, realName != ".", realName != ".." else { return url }
        return url.deletingLastPathComponent().appendingPathComponent(realName, isDirectory: false)
    }

    /// Returns true when `url` is an `.icloud` sidecar, a dataless `SF_DATALESS` placeholder,
    /// or an unmaterialized cloud item that requires `NSFileCoordinator` before POSIX `open`.
    static func needsCloudMaterialization(_ url: URL) -> Bool {
        guard url.isFileURL else { return false }
        let resolved = resolvedCloudPlaceholderURL(url)
        if resolved != url {
            return true
        }
        var st = Darwin.stat()
        if fstatat(AT_FDCWD, resolved.path, &st, 0) != 0 {
            return true
        }
        if (st.st_flags & UInt32(SF_DATALESS)) != 0 {
            return true
        }
        if let values = try? resolved.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]),
           values.ubiquitousItemDownloadingStatus == .notDownloaded {
            return true
        }
        return false
    }

    struct CoordinatedOpenMedia: Sendable {
        let readableURL: URL
        let fileDescriptor: Int32
    }

    /// Coordinates reading through `NSFileCoordinator` so evicted iCloud Drive or File Provider items download on demand.
    static func coordinateReadableMediaURL(_ url: URL) throws -> URL {
        let target = resolvedCloudPlaceholderURL(url)
        var coordinatorError: NSError?
        var readableURL: URL?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: target, options: .withoutChanges, error: &coordinatorError) { coordinatedURL in
            readableURL = coordinatedURL
        }
        if let coordinatorError {
            throw coordinatorError
        }
        guard let readableURL else {
            throw OpusSharedContainerError.streamOpenFailed
        }
        return readableURL
    }

    /// Validates file extension/UTI without touching disk first, coordinates download when `url` is a cloud sidecar,
    /// dataless inode, or 0-byte File Provider placeholder, and opens + verifies the file descriptor inside the
    /// `NSFileCoordinator` reader block so transient File Provider snapshots cannot vanish before `open(2)`.
    static func openCoordinatedReadableMedia(
        _ url: URL,
        preferredName: String? = nil,
        typeIdentifier: String? = nil,
        coordinateRead: ((URL, (URL) throws -> Void) throws -> Void)? = nil
    ) throws -> CoordinatedOpenMedia {
        let candidateName = try validateSupportedMediaIdentity(
            url: url,
            preferredName: preferredName,
            typeIdentifier: typeIdentifier
        )

        func openVerifiedDescriptor(at targetURL: URL) throws -> CoordinatedOpenMedia {
            _ = try validateSupportedMediaIdentity(
                url: targetURL,
                preferredName: candidateName,
                typeIdentifier: typeIdentifier
            )
            let fd = Darwin.open(targetURL.path, O_RDONLY)
            guard fd >= 0 else {
                throw OpusSharedContainerError.streamOpenFailed
            }
            var st = Darwin.stat()
            guard Darwin.fstat(fd, &st) == 0,
                  (st.st_mode & S_IFMT) == S_IFREG,
                  st.st_size >= 0 else {
                Darwin.close(fd)
                throw OpusSharedContainerError.streamOpenFailed
            }
            guard st.st_size > 0 else {
                Darwin.close(fd)
                throw OpusSharedContainerError.emptyFile
            }
            if hasDRMHeaderSignature(fileDescriptor: fd) {
                Darwin.close(fd)
                throw OpusSharedContainerError.protectedMedia(candidateName)
            }
            return CoordinatedOpenMedia(readableURL: targetURL, fileDescriptor: fd)
        }

        let shouldCoordinate = coordinateRead != nil || needsCloudMaterialization(url) || isZeroByteRegularFile(at: url)
        guard shouldCoordinate else {
            return try openVerifiedDescriptor(at: url)
        }

        let target = resolvedCloudPlaceholderURL(url)
        if let coordinateRead {
            var opened: CoordinatedOpenMedia?
            try coordinateRead(target) { coordinatedURL in
                opened = try openVerifiedDescriptor(at: coordinatedURL)
            }
            guard let opened else {
                throw OpusSharedContainerError.streamOpenFailed
            }
            return opened
        }

        var coordinatorError: NSError?
        var openResult: Result<CoordinatedOpenMedia, Error>?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: target, options: .withoutChanges, error: &coordinatorError) { coordinatedURL in
            openResult = Result {
                try openVerifiedDescriptor(at: coordinatedURL)
            }
        }
        if let coordinatorError {
            if case .success(let media) = openResult, media.fileDescriptor >= 0 {
                Darwin.close(media.fileDescriptor)
            }
            throw coordinatorError
        }
        guard let openResult else {
            throw OpusSharedContainerError.streamOpenFailed
        }
        return try openResult.get()
    }

    private static func isZeroByteRegularFile(at url: URL) -> Bool {
        guard url.isFileURL else { return false }
        var st = Darwin.stat()
        guard fstatat(AT_FDCWD, url.path, &st, 0) == 0 else { return false }
        return (st.st_mode & S_IFMT) == S_IFREG && st.st_size == 0
    }

    static func verifyReadableRegularFile(at url: URL) throws {
        let fd = Darwin.open(url.path, O_RDONLY)
        guard fd >= 0 else {
            throw OpusSharedContainerError.streamOpenFailed
        }
        defer { Darwin.close(fd) }
        var st = Darwin.stat()
        guard Darwin.fstat(fd, &st) == 0,
              (st.st_mode & S_IFMT) == S_IFREG,
              st.st_size >= 0 else {
            throw OpusSharedContainerError.streamOpenFailed
        }
        guard st.st_size > 0 else {
            throw OpusSharedContainerError.emptyFile
        }
    }

    /// Validates media extension/UTI and DRM extension/UTI with zero disk I/O so unmaterialized cloud or
    /// File Provider placeholders are never faulted or misclassified as empty before `NSFileCoordinator` runs.
    @discardableResult
    static func validateSupportedMediaIdentity(
        url: URL,
        preferredName: String? = nil,
        typeIdentifier: String? = nil
    ) throws -> String {
        let logicalURL = resolvedCloudPlaceholderURL(url)
        let candidateName = (preferredName?.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isEmpty ? nil : $0 }
            ?? logicalURL.lastPathComponent
        guard url.isFileURL else {
            throw OpusSharedContainerError.unsupportedFile(candidateName)
        }

        let nameExt = URL(fileURLWithPath: candidateName).pathExtension.lowercased()
        let urlExt = logicalURL.pathExtension.lowercased()
        let effectiveExt = !nameExt.isEmpty ? nameExt : urlExt

        if !effectiveExt.isEmpty && (protectedExtensions.contains(effectiveExt) || protectedExtensions.contains(urlExt)) {
            throw OpusSharedContainerError.protectedMedia(candidateName)
        }
        if let typeIdentifier, protectedTypeIdentifiers.contains(typeIdentifier.lowercased()) {
            throw OpusSharedContainerError.protectedMedia(candidateName)
        }

        if !effectiveExt.isEmpty {
            if supportedMediaExtensions.contains(effectiveExt) {
                return candidateName
            }
            if unsupportedExtensions.contains(effectiveExt) {
                throw OpusSharedContainerError.unsupportedFile(candidateName)
            }
        }

        if let typeIdentifier, let utType = UTType(typeIdentifier) {
            if utType.conforms(to: .audio) || utType.conforms(to: .movie) || utType.conforms(to: .audiovisualContent) {
                return candidateName
            }
            if utType.conforms(to: .image) || utType.conforms(to: .pdf) || utType.conforms(to: .archive) {
                throw OpusSharedContainerError.unsupportedFile(candidateName)
            }
        }

        if !effectiveExt.isEmpty, let extType = UTType(filenameExtension: effectiveExt) {
            if extType.conforms(to: .audio) || extType.conforms(to: .movie) || extType.conforms(to: .audiovisualContent) {
                return candidateName
            }
        }

        throw OpusSharedContainerError.unsupportedFile(candidateName)
    }

    /// Validates that a local file URL points to a supported audio or video container rather than a document, photo, or archive.
    static func validateSupportedMedia(
        url: URL,
        preferredName: String? = nil,
        typeIdentifier: String? = nil
    ) throws {
        let candidateName = try validateSupportedMediaIdentity(
            url: url,
            preferredName: preferredName,
            typeIdentifier: typeIdentifier
        )
        if hasDRMHeaderSignature(at: url) {
            throw OpusSharedContainerError.protectedMedia(candidateName)
        }
        try verifyNonEmptyRegularFileIfPresent(at: url)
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
        return hasDRMHeaderSignature(in: [UInt8](head))
    }

    static func hasDRMHeaderSignature(fileDescriptor fd: Int32) -> Bool {
        guard fd >= 0 else { return false }
        var buffer = [UInt8](repeating: 0, count: 65_536)
        var totalRead = 0
        while totalRead < buffer.count {
            let n = buffer.withUnsafeMutableBytes { rawPtr -> Int in
                guard let base = rawPtr.baseAddress else { return -1 }
                return Darwin.pread(fd, base.advanced(by: totalRead), rawPtr.count - totalRead, off_t(totalRead))
            }
            if n < 0 {
                if errno == EINTR { continue }
                break
            }
            if n == 0 { break }
            totalRead += n
        }
        guard totalRead >= 16 else { return false }
        return hasDRMHeaderSignature(in: Array(buffer[0..<totalRead]))
    }

    private static func hasDRMHeaderSignature(in bytes: [UInt8]) -> Bool {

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
        overrideRoot: URL? = nil,
        cancellationToken: OpusCancellationToken? = nil
    ) throws -> OpusSharedInboxItem {
        let root = try resolveWritableRootDirectory(overrideRoot: overrideRoot)
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        try FileManager.default.createDirectory(at: filesDir, withIntermediateDirectories: true)

        let itemId = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
        let logicalSourceURL = resolvedCloudPlaceholderURL(sourceURL)
        let resolvedPreferred = resolvedMediaFileName(
            suggestedName: preferredName,
            sourceURL: logicalSourceURL,
            typeIdentifier: typeIdentifier
        )
        let rawName = resolvedPreferred ?? logicalSourceURL.lastPathComponent
        try validateSupportedMediaIdentity(url: sourceURL, preferredName: rawName, typeIdentifier: typeIdentifier)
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
        coordinator.coordinate(readingItemAt: logicalSourceURL, options: .withoutChanges, error: &coordinatorError) { coordinatedURL in
            copyResult = Result {
                if Task.isCancelled || cancellationToken?.isCanceled == true {
                    throw CancellationError()
                }
                try validateSupportedMedia(url: coordinatedURL, preferredName: rawName, typeIdentifier: typeIdentifier)
                return try cloneOrStreamBytes(
                    from: coordinatedURL,
                    to: destinationURL,
                    cancellationToken: cancellationToken
                )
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

    static func isPureFileURLTypeIdentifier(_ typeIdentifier: String) -> Bool {
        if typeIdentifier == UTType.fileURL.identifier || typeIdentifier == UTType.url.identifier {
            return true
        }
        guard let utType = UTType(typeIdentifier) else { return false }
        return utType.conforms(to: .fileURL) && !utType.conforms(to: .audiovisualContent) && !utType.conforms(to: .audio)
    }

    static func decodeFileURLRepresentation(_ data: Data) -> URL? {
        if let direct = URL(dataRepresentation: data, relativeTo: nil), direct.isFileURL {
            return direct
        }
        if let plist = try? PropertyListSerialization.propertyList(from: data, options: [], format: nil) {
            if let str = plist as? String, let url = URL(string: str), url.isFileURL {
                return url
            }
            if let arr = plist as? [Any], let first = arr.first as? String, let url = URL(string: first), url.isFileURL {
                return url
            }
        }
        if let raw = String(data: data, encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines),
           let url = URL(string: raw),
           url.isFileURL {
            return url
        }
        return nil
    }

    /// Stages an `NSItemProvider` into `overrideRoot` (or `SharedInbox`), wiring Swift structured task cancellation
    /// to `NSItemProvider`'s `Progress` and `OpusCancellationToken` across GCD callbacks, and dereferencing
    /// `public.file-url` representations to their real target file instead of staging URL pointer bytes.
    static func stageFromItemProvider(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        overrideRoot: URL? = nil,
        cancellationToken: OpusCancellationToken? = nil
    ) async throws -> OpusSharedInboxItem {
        let token = cancellationToken ?? OpusCancellationToken()
        let suggested = provider.suggestedName
        nonisolated(unsafe) let itemProvider = provider

        return try await withTaskCancellationHandler {
            if Task.isCancelled || token.isCanceled {
                throw CancellationError()
            }
            if isPureFileURLTypeIdentifier(typeIdentifier) {
                return try await withCheckedThrowingContinuation { continuation in
                    let progress = itemProvider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { data, error in
                        if token.isCanceled {
                            continuation.resume(throwing: CancellationError())
                            return
                        }
                        if let error {
                            continuation.resume(throwing: error)
                            return
                        }
                        guard let data, let targetURL = decodeFileURLRepresentation(data) else {
                            continuation.resume(throwing: OpusSharedContainerError.unsupportedFile(suggested))
                            return
                        }
                        do {
                            let resolvedName = resolvedMediaFileName(
                                suggestedName: suggested,
                                sourceURL: targetURL,
                                typeIdentifier: nil
                            )
                            try validateSupportedMediaIdentity(
                                url: targetURL,
                                preferredName: resolvedName,
                                typeIdentifier: nil
                            )
                            let mime = inferredMimeType(
                                for: targetURL,
                                preferredName: resolvedName,
                                typeIdentifier: nil
                            )
                            let staged = try stageFileStreaming(
                                from: targetURL,
                                preferredName: resolvedName,
                                mimeType: mime,
                                typeIdentifier: nil,
                                overrideRoot: overrideRoot,
                                cancellationToken: token
                            )
                            continuation.resume(returning: staged)
                        } catch {
                            continuation.resume(throwing: error)
                        }
                    }
                    token.attach(progress)
                }
            }

            return try await withCheckedThrowingContinuation { continuation in
                let progress = itemProvider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, error in
                    if token.isCanceled {
                        continuation.resume(throwing: CancellationError())
                        return
                    }
                    if let error {
                        continuation.resume(throwing: error)
                        return
                    }
                    guard let tempURL else {
                        continuation.resume(throwing: OpusSharedContainerError.streamOpenFailed)
                        return
                    }
                    do {
                        let resolvedName = resolvedMediaFileName(
                            suggestedName: suggested,
                            sourceURL: tempURL,
                            typeIdentifier: typeIdentifier
                        )
                        try validateSupportedMediaIdentity(
                            url: tempURL,
                            preferredName: resolvedName,
                            typeIdentifier: typeIdentifier
                        )
                        let mime = inferredMimeType(
                            for: tempURL,
                            preferredName: resolvedName,
                            typeIdentifier: typeIdentifier
                        )
                        let staged = try stageFileStreaming(
                            from: tempURL,
                            preferredName: resolvedName,
                            mimeType: mime,
                            typeIdentifier: typeIdentifier,
                            overrideRoot: overrideRoot,
                            cancellationToken: token
                        )
                        continuation.resume(returning: staged)
                    } catch {
                        continuation.resume(throwing: error)
                    }
                }
                token.attach(progress)
            }
        } onCancel: {
            token.cancel()
        }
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
    static func hasPendingBatches(overrideRoot: URL? = nil) -> Bool {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        guard let names = try? FileManager.default.contentsOfDirectory(atPath: batchesDir.path) else {
            return false
        }
        return names.contains { name in
            name.hasSuffix(".json") || name.hasSuffix(".claiming")
        }
    }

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

    static func cloneOrStreamBytes(
        from source: URL,
        to destination: URL,
        cancellationToken: OpusCancellationToken? = nil
    ) throws -> Int64 {
        var srcStat = Darwin.stat()
        if Darwin.lstat(source.path, &srcStat) == 0,
           (srcStat.st_mode & S_IFMT) == S_IFREG,
           srcStat.st_size > 0,
           (srcStat.st_flags & UInt32(SF_DATALESS)) == 0 {
            try? FileManager.default.removeItem(at: destination)
            if Darwin.clonefile(source.path, destination.path, 0) == 0 {
                _ = Darwin.chmod(destination.path, S_IRUSR | S_IWUSR)
                var dstStat = Darwin.stat()
                if Darwin.lstat(destination.path, &dstStat) == 0,
                   (dstStat.st_mode & S_IFMT) == S_IFREG,
                   dstStat.st_size == srcStat.st_size {
                    if Task.isCancelled || cancellationToken?.isCanceled == true {
                        try? FileManager.default.removeItem(at: destination)
                        throw CancellationError()
                    }
                    return Int64(dstStat.st_size)
                }
                try? FileManager.default.removeItem(at: destination)
            }
        }
        return try streamBytes(from: source, to: destination, cancellationToken: cancellationToken)
    }

    static func streamBytes(
        from source: URL,
        to destination: URL,
        cancellationToken: OpusCancellationToken? = nil
    ) throws -> Int64 {
        let inFd = Darwin.open(source.path, O_RDONLY)
        guard inFd >= 0 else {
            throw OpusSharedContainerError.streamOpenFailed
        }
        defer { Darwin.close(inFd) }

        var st = Darwin.stat()
        let expectedSize: Int64
        if Darwin.fstat(inFd, &st) == 0,
           (st.st_mode & S_IFMT) == S_IFREG,
           st.st_size > 0 {
            expectedSize = Int64(st.st_size)
        } else {
            expectedSize = 0
        }

        let outFd = Darwin.open(destination.path, O_CREAT | O_TRUNC | O_WRONLY, S_IRUSR | S_IWUSR)
        guard outFd >= 0 else {
            throw OpusSharedContainerError.streamWriteFailed
        }
        defer { Darwin.close(outFd) }

        var buffer = [UInt8](repeating: 0, count: chunkSize)
        var total: Int64 = 0
        while true {
            if Task.isCancelled {
                throw CancellationError()
            }
            if cancellationToken?.isCanceled == true {
                throw CancellationError()
            }
            let readCount = Darwin.read(inFd, &buffer, buffer.count)
            if readCount < 0 {
                if errno == EINTR { continue }
                throw OpusSharedContainerError.streamOpenFailed
            }
            if readCount == 0 {
                break
            }
            var writtenOffset = 0
            while writtenOffset < readCount {
                let wrote = buffer.withUnsafeBytes { rawPtr -> Int in
                    guard let base = rawPtr.baseAddress else { return -1 }
                    return Darwin.write(outFd, base.advanced(by: writtenOffset), readCount - writtenOffset)
                }
                if wrote < 0 {
                    if errno == EINTR { continue }
                    throw OpusSharedContainerError.streamWriteFailed
                }
                if wrote == 0 {
                    throw OpusSharedContainerError.streamWriteFailed
                }
                writtenOffset += wrote
            }
            total += Int64(readCount)
        }
        if expectedSize > 0, total < expectedSize {
            throw OpusSharedContainerError.streamOpenFailed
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
