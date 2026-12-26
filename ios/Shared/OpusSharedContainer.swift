import Darwin
import Foundation
import Synchronization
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

struct OpusShareAttachmentCandidate {
    let provider: NSItemProvider
    let typeIdentifier: String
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

final class OpusCancellationToken: Sendable {
    private struct State {
        var canceled = false
        var attachedProgress: Progress?
    }

    private let state = Mutex(State())

    var isCanceled: Bool {
        state.withLock { $0.canceled }
    }

    func attach(_ progress: Progress?) {
        guard let progress else { return }
        let shouldCancelNow = state.withLock { current in
            if current.canceled {
                return true
            }
            current.attachedProgress = progress
            return false
        }
        if shouldCancelNow {
            progress.cancel()
        }
    }

    func cancel() {
        let progressToCancel: Progress? = state.withLock { current in
            if current.canceled {
                return nil
            }
            current.canceled = true
            let existing = current.attachedProgress
            current.attachedProgress = nil
            return existing
        }
        progressToCancel?.cancel()
    }
}

final class OpusAsyncLatch<Value: Sendable>: Sendable {
    private enum State {
        case pending([UUID: CheckedContinuation<Value, any Error>])
        case resolved(Result<Value, any Error>)
    }

    private let state = Mutex<State>(.pending([:]))

    func resolve(_ result: Result<Value, any Error>) {
        let waiters: [CheckedContinuation<Value, any Error>] = state.withLock { current in
            switch current {
            case .pending(let map):
                current = .resolved(result)
                return Array(map.values)
            case .resolved:
                return []
            }
        }
        for waiter in waiters {
            waiter.resume(with: result)
        }
    }

    func wait(cancelling token: OpusCancellationToken) async throws -> Value {
        let waiterId = UUID()
        return try await withTaskCancellationHandler {
            if Task.isCancelled || token.isCanceled {
                token.cancel()
                throw CancellationError()
            }
            return try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Value, any Error>) in
                let immediate: Result<Value, any Error>? = state.withLock { current in
                    if token.isCanceled {
                        return .failure(CancellationError())
                    }
                    switch current {
                    case .pending(var map):
                        map[waiterId] = continuation
                        current = .pending(map)
                        return nil
                    case .resolved(let result):
                        return result
                    }
                }
                if let immediate {
                    continuation.resume(with: immediate)
                }
            }
        } onCancel: {
            token.cancel()
            let cancelledWaiter: CheckedContinuation<Value, any Error>? = state.withLock { current in
                guard case .pending(var map) = current else { return nil }
                let removed = map.removeValue(forKey: waiterId)
                current = .pending(map)
                return removed
            }
            cancelledWaiter?.resume(throwing: CancellationError())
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

    static func applyBackgroundProtection(at url: URL) {
        Log.io.catching("apply shared file protection", { try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        ) })
    }

    static func isTransientReadUnavailableError(_ error: Error) -> Bool {
        let nsError = error as NSError
        if nsError.domain == NSPOSIXErrorDomain {
            let code = Int32(nsError.code)
            return code == EPERM || code == EACCES || code == EAGAIN || code == EBUSY || code == EINTR || code == EMFILE || code == ENFILE || code == ENOMEM
        }
        if nsError.domain == NSCocoaErrorDomain && nsError.code == NSFileReadNoPermissionError {
            return true
        }
        if let underlying = nsError.userInfo[NSUnderlyingErrorKey] as? Error {
            return isTransientReadUnavailableError(underlying)
        }
        return false
    }

    static func resolveWritableRootDirectory(
        overrideRoot: URL? = nil,
        isExtensionProcess: Bool = isRunningInAppExtension,
        groupContainerProvider: (String) -> URL? = { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    ) throws -> URL {
        if let overrideRoot {
            try FileManager.default.createDirectory(at: overrideRoot, withIntermediateDirectories: true)
            applyBackgroundProtection(at: overrideRoot)
            return overrideRoot
        }
        if let groupURL = groupContainerProvider(appGroupIdentifier) {
            let dir = groupURL.appendingPathComponent("SharedInbox", isDirectory: true)
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            applyBackgroundProtection(at: dir)
            return dir
        }
        if isExtensionProcess {
            throw OpusSharedContainerError.containerUnavailable
        }
        let fallback = FileManager.default.temporaryDirectory.appendingPathComponent("OpusSharedInboxFallback", isDirectory: true)
        try FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
        applyBackgroundProtection(at: fallback)
        return fallback
    }

    static func rootDirectory(overrideRoot: URL? = nil) -> URL {
        if let resolved = Log.io.catching("resolve shared container root", { try resolveWritableRootDirectory(overrideRoot: overrideRoot) }) {
            return resolved
        }
        let fallback = FileManager.default.temporaryDirectory.appendingPathComponent("OpusSharedInboxFallback", isDirectory: true)
        try? FileManager.default.createDirectory(at: fallback, withIntermediateDirectories: true)
        return fallback
    }

    static func isURLConfined(_ targetURL: URL, inside directoryURL: URL) -> Bool {
        let parentPath = confinementPath(directoryURL)
        let childPath = confinementPath(targetURL)
        let prefix = parentPath.hasSuffix("/") ? parentPath : (parentPath + "/")
        return childPath.hasPrefix(prefix) && childPath.count > prefix.count
    }

    static func confinementPath(_ url: URL) -> String {
        let path = url.standardizedFileURL.path
        for alias in ["/private/var/", "/private/tmp/"] where path.hasPrefix(alias) {
            return String(path.dropFirst("/private".count))
        }
        return path
    }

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

        let genericLoadableTypes: [UTType] = [.data, .fileURL]
        for genericType in genericLoadableTypes {
            let exact = registeredTypeIdentifiers.first(where: { $0 == genericType.identifier })
            let conforming = registeredTypeIdentifiers.first(where: { id in
                guard let type = UTType(id), type.conforms(to: genericType) else { return false }
                return genericType != .data || !type.conforms(to: .url)
            })
            if let match = exact ?? conforming {
                if !ext.isEmpty && !supportedMediaExtensions.contains(ext) {
                    return .unsupported(fileName: trimmedSuggested)
                }
                return .supported(typeIdentifier: match)
            }
        }

        return .unsupported(fileName: trimmedSuggested)
    }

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
        if let values = Log.io.catching("read shared cloud status", { try resolved.resourceValues(forKeys: [.ubiquitousItemDownloadingStatusKey]) }),
           values.ubiquitousItemDownloadingStatus == .notDownloaded {
            return true
        }
        return false
    }

    struct CoordinatedOpenMedia: Sendable {
        let readableURL: URL
        let fileDescriptor: Int32
    }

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
        guard let attributes = Log.io.catching("read shared item attributes", { try FileManager.default.attributesOfItem(atPath: url.path) }) else {
            return
        }
        let fileType = attributes[.type] as? FileAttributeType
        let fileSize = (attributes[.size] as? NSNumber)?.int64Value
        if fileType == .typeRegular && fileSize == 0 {
            throw OpusSharedContainerError.emptyFile
        }
    }

    static func hasDRMHeaderSignature(at url: URL) -> Bool {
        guard url.isFileURL,
              let handle = Log.io.catching("open media probe handle", { try FileHandle(forReadingFrom: url) }) else {
            return false
        }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read media probe header", { try handle.read(upToCount: 65_536) }), head.count >= 16 else {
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
        applyBackgroundProtection(at: filesDir)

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
        applyBackgroundProtection(at: destinationURL)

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
        if let plist = Log.io.catching("decode shared url plist", { try PropertyListSerialization.propertyList(from: data, options: [], format: nil) }) {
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

    private static func stageResolvedItemURL(
        _ sourceURL: URL,
        suggestedName: String?,
        typeIdentifier: String?,
        overrideRoot: URL?,
        cancellationToken: OpusCancellationToken
    ) throws -> OpusSharedInboxItem {
        let resolvedName = resolvedMediaFileName(
            suggestedName: suggestedName,
            sourceURL: sourceURL,
            typeIdentifier: typeIdentifier
        )
        try validateSupportedMediaIdentity(
            url: sourceURL,
            preferredName: resolvedName,
            typeIdentifier: typeIdentifier
        )
        let mime = inferredMimeType(
            for: sourceURL,
            preferredName: resolvedName,
            typeIdentifier: typeIdentifier
        )
        return try stageFileStreaming(
            from: sourceURL,
            preferredName: resolvedName,
            mimeType: mime,
            typeIdentifier: typeIdentifier,
            overrideRoot: overrideRoot,
            cancellationToken: cancellationToken
        )
    }

    static func beginStagingFromItemProvider(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        overrideRoot: URL? = nil,
        cancellationToken: OpusCancellationToken? = nil
    ) -> (latch: OpusAsyncLatch<OpusSharedInboxItem>, token: OpusCancellationToken) {
        let token = cancellationToken ?? OpusCancellationToken()
        let latch = OpusAsyncLatch<OpusSharedInboxItem>()
        if token.isCanceled {
            latch.resolve(.failure(CancellationError()))
            return (latch, token)
        }
        let suggested = provider.suggestedName
        if isPureFileURLTypeIdentifier(typeIdentifier) {
            let progress = provider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { data, error in
                if token.isCanceled {
                    latch.resolve(.failure(CancellationError()))
                    return
                }
                if let error {
                    latch.resolve(.failure(error))
                    return
                }
                guard let data, let targetURL = decodeFileURLRepresentation(data) else {
                    latch.resolve(.failure(OpusSharedContainerError.unsupportedFile(suggested)))
                    return
                }
                do {
                    let staged = try stageResolvedItemURL(
                        targetURL,
                        suggestedName: suggested,
                        typeIdentifier: nil,
                        overrideRoot: overrideRoot,
                        cancellationToken: token
                    )
                    latch.resolve(.success(staged))
                } catch {
                    latch.resolve(.failure(error))
                }
            }
            token.attach(progress)
            return (latch, token)
        }

        let progress = provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, error in
            if token.isCanceled {
                latch.resolve(.failure(CancellationError()))
                return
            }
            if let error {
                latch.resolve(.failure(error))
                return
            }
            guard let tempURL else {
                latch.resolve(.failure(OpusSharedContainerError.streamOpenFailed))
                return
            }
            do {
                let staged = try stageResolvedItemURL(
                    tempURL,
                    suggestedName: suggested,
                    typeIdentifier: typeIdentifier,
                    overrideRoot: overrideRoot,
                    cancellationToken: token
                )
                latch.resolve(.success(staged))
            } catch {
                latch.resolve(.failure(error))
            }
        }
        token.attach(progress)
        return (latch, token)
    }

    static func stageFromItemProvider(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        overrideRoot: URL? = nil,
        cancellationToken: OpusCancellationToken? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> OpusSharedInboxItem {
        _ = isolation
        if Task.isCancelled || cancellationToken?.isCanceled == true {
            throw CancellationError()
        }
        let started = beginStagingFromItemProvider(
            provider,
            typeIdentifier: typeIdentifier,
            overrideRoot: overrideRoot,
            cancellationToken: cancellationToken
        )
        return try await started.latch.wait(cancelling: started.token)
    }

    static func stageFirstValidCandidate(
        _ candidates: [OpusShareAttachmentCandidate],
        overrideRoot: URL? = nil,
        cancellationToken: OpusCancellationToken? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> OpusSharedInboxItem {
        var lastError: Error = OpusSharedContainerError.streamOpenFailed
        for candidate in candidates {
            if Task.isCancelled || cancellationToken?.isCanceled == true {
                throw CancellationError()
            }
            do {
                return try await stageFromItemProvider(
                    candidate.provider,
                    typeIdentifier: candidate.typeIdentifier,
                    overrideRoot: overrideRoot,
                    cancellationToken: cancellationToken,
                    isolation: isolation
                )
            } catch is CancellationError {
                throw CancellationError()
            } catch let containerError as OpusSharedContainerError where containerError == .streamWriteFailed {
                throw containerError
            } catch {
                if Task.isCancelled || cancellationToken?.isCanceled == true {
                    throw CancellationError()
                }
                lastError = error
            }
        }
        throw lastError
    }

    static func writeBatchManifest(
        items: [OpusSharedInboxItem],
        ignoredCount: Int = 0,
        overrideRoot: URL? = nil
    ) throws -> OpusSharedBatchManifest {
        let root = try resolveWritableRootDirectory(overrideRoot: overrideRoot)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        try FileManager.default.createDirectory(at: batchesDir, withIntermediateDirectories: true)
        applyBackgroundProtection(at: batchesDir)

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
        applyBackgroundProtection(at: manifestURL)
        return manifest
    }

    static func hasPendingBatches(overrideRoot: URL? = nil) -> Bool {
        let root: URL
        if let overrideRoot {
            root = overrideRoot
        } else if let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: appGroupIdentifier) {
            root = groupURL.appendingPathComponent("SharedInbox", isDirectory: true)
        } else {
            root = FileManager.default.temporaryDirectory.appendingPathComponent("OpusSharedInboxFallback", isDirectory: true)
        }
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        guard FileManager.default.fileExists(atPath: batchesDir.path), let names = Log.io.catching("list shared batch names", { try FileManager.default.contentsOfDirectory(atPath: batchesDir.path) }) else {
            return false
        }
        let open = openBatches.withLock { $0 }
        return names.contains { name in
            name.hasSuffix(".json") || (name.hasSuffix(".claiming") && !open.contains(String(name.dropLast(".claiming".count))))
        }
    }

    private static let openBatches = Mutex<Set<String>>([])

    static func finishBatch(_ batchId: String, overrideRoot: URL? = nil) {
        let batchesDir = rootDirectory(overrideRoot: overrideRoot).appendingPathComponent("Batches", isDirectory: true)
        try? FileManager.default.removeItem(at: batchesDir.appendingPathComponent("\(batchId).claiming", isDirectory: false))
        _ = openBatches.withLock { $0.remove(batchId) }
    }

    static func returnBatch(_ batchId: String, overrideRoot: URL? = nil) {
        let batchesDir = rootDirectory(overrideRoot: overrideRoot).appendingPathComponent("Batches", isDirectory: true)
        Log.io.catching("return shared batch", { try FileManager.default.moveItem(
            at: batchesDir.appendingPathComponent("\(batchId).claiming", isDirectory: false),
            to: batchesDir.appendingPathComponent("\(batchId).json", isDirectory: false)
        ) })
        _ = openBatches.withLock { $0.remove(batchId) }
    }

    static func recoverInterruptedClaims(overrideRoot: URL? = nil) {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        if FileManager.default.fileExists(atPath: batchesDir.path), let entries = Log.io.catching("list claiming batches", { try FileManager.default.contentsOfDirectory(at: batchesDir, includingPropertiesForKeys: nil) }) {
            for claimURL in entries where claimURL.pathExtension == "claiming" {
                let base = claimURL.deletingPathExtension().lastPathComponent
                guard !openBatches.withLock({ $0.contains(base) }) else { continue }
                let jsonURL = batchesDir.appendingPathComponent("\(base).json", isDirectory: false)
                if FileManager.default.fileExists(atPath: jsonURL.path) {
                    try? FileManager.default.removeItem(at: claimURL)
                } else {
                    Log.io.catching("restore interrupted batch", { try FileManager.default.moveItem(at: claimURL, to: jsonURL) })
                }
            }
        }
        _ = sweepOrphanedStagedFiles(overrideRoot: overrideRoot)
    }

    @discardableResult
    static func sweepOrphanedStagedFiles(
        overrideRoot: URL? = nil,
        minimumAgeSeconds: TimeInterval = 3600,
        now: Date = Date()
    ) -> Int {
        let root = rootDirectory(overrideRoot: overrideRoot)
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        guard FileManager.default.fileExists(atPath: filesDir.path), let stagedCandidates = Log.io.catching("list staged shared files", { try FileManager.default.contentsOfDirectory(
            at: filesDir,
            includingPropertiesForKeys: [.isRegularFileKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) }) else {
            return 0
        }

        var referencedPaths: Set<String> = []
        if FileManager.default.fileExists(atPath: batchesDir.path), let batchFiles = Log.io.catching("list active batch manifests", { try FileManager.default.contentsOfDirectory(at: batchesDir, includingPropertiesForKeys: nil) }) {
            for batchURL in batchFiles {
                let ext = batchURL.pathExtension
                guard ext == "json" || ext == "claiming" else { continue }
                guard let data = Log.io.catching("read batch manifest", { try Data(contentsOf: batchURL) }),
                      let manifest = Log.io.catching("decode batch manifest", { try JSONDecoder().decode(OpusSharedBatchManifest.self, from: data) }) else {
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
            guard let values = Log.io.catching("read staged file attributes", { try fileURL.resourceValues(forKeys: [.isRegularFileKey, .contentModificationDateKey]) }),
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
                continue
            }

            let data: Data
            do {
                data = try Data(contentsOf: claimingURL)
            } catch {
                Log.io.dropped("read claimed manifest", error)
                if isTransientReadUnavailableError(error) {
                    Log.io.catching("release claimed manifest", { try FileManager.default.moveItem(at: claimingURL, to: manifestURL) })
                } else {
                    try? FileManager.default.removeItem(at: claimingURL)
                }
                continue
            }
            guard let manifest = Log.io.catching("decode claimed manifest", { try JSONDecoder().decode(OpusSharedBatchManifest.self, from: data) }) else {
                try? FileManager.default.removeItem(at: claimingURL)
                continue
            }
            let entries = stagedEntries(of: manifest, root: root)
            if let first = entries.first {
                do {
                    try take(first, manifest)
                } catch {
                    Log.io.catching("requeue overflow batch", { try FileManager.default.moveItem(at: claimingURL, to: manifestURL) })
                    continue
                }
                for extra in entries.dropFirst() where isStagedRegularFile(extra.url, byteCount: extra.item.byteCount) {
                    try? FileManager.default.removeItem(at: extra.url)
                }
                if FileManager.default.fileExists(atPath: first.url.path) {
                    _ = openBatches.withLock { $0.insert(baseName) }
                    return
                }
            }
            try? FileManager.default.removeItem(at: claimingURL)
        }
    }

    private static func manifestURLs(batchId: String?, root: URL) -> [URL] {
        let batchesDir = root.appendingPathComponent("Batches", isDirectory: true)
        guard FileManager.default.fileExists(atPath: batchesDir.path), let entries = Log.io.catching("list pending batches", { try FileManager.default.contentsOfDirectory(at: batchesDir, includingPropertiesForKeys: [.contentModificationDateKey]) }) else {
            return []
        }
        if let batchId, !batchId.isEmpty {
            return entries.filter { $0.lastPathComponent == "\(batchId).json" }
        }
        let pending = entries.filter { $0.pathExtension == "json" }.map { url in
            (url: url, saved: Log.io.catching("read shared batch date", { try url.resourceValues(forKeys: [.contentModificationDateKey]) })?.contentModificationDate ?? .distantPast)
        }
        return pending.sorted { ($0.saved, $0.url.lastPathComponent) < ($1.saved, $1.url.lastPathComponent) }.map { $0.url }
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
        guard id.utf8.count == 32 else { return false }
        for b in id.utf8 {
            let isDigit = b >= 0x30 && b <= 0x39
            let isLowerHex = b >= 0x61 && b <= 0x66
            if !isDigit && !isLowerHex { return false }
        }
        return true
    }

    private static func isStagedRegularFile(_ url: URL, byteCount: Int64) -> Bool {
        guard let attributes = Log.io.catching("validate staged file attributes", { try FileManager.default.attributesOfItem(atPath: url.path) }) else { return false }
        let type = attributes[.type] as? FileAttributeType
        let size = attributes[.size] as? NSNumber
        return type == .typeRegular && size?.int64Value == byteCount
    }

    static let unseenCharacters = CharacterSet.controlCharacters.subtracting(CharacterSet(charactersIn: "\u{200C}\u{200D}"))

    static func sanitizeFileName(_ raw: String) -> String {
        var forbidden = unseenCharacters
        forbidden.insert(charactersIn: "/\\:*?\"<>|")
        let replaced = raw.components(separatedBy: forbidden).joined(separator: "_")
        let trimmed = replaced
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .trimmingCharacters(in: CharacterSet(charactersIn: "."))
            .trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, trimmed != ".", trimmed != ".." else {
            return "media"
        }
        if raw.trimmingCharacters(in: .whitespacesAndNewlines).hasPrefix("."), supportedMediaExtensions.contains(trimmed.lowercased()) {
            return "audio.\(trimmed)"
        }
        return shortened(trimmed)
    }

    static func shortened(_ name: String, maxBytes: Int = 180) -> String {
        guard name.utf8.count > maxBytes else { return name }
        let ext = (name as NSString).pathExtension
        let ending = ext.isEmpty || ext.utf8.count > 12 ? "" : ".\(ext)"
        var stem = String(name.dropLast(ending.count))
        while stem.utf8.count + ending.utf8.count > maxBytes { stem.removeLast() }
        return stem.trimmingCharacters(in: .whitespaces) + ending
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

        let outFd = Darwin.open(destination.path, O_CREAT | O_TRUNC | O_WRONLY | O_NOFOLLOW, S_IRUSR | S_IWUSR)
        guard outFd >= 0 else {
            if errno == ENOSPC || errno == EDQUOT {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
            }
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
                if Task.isCancelled || cancellationToken?.isCanceled == true {
                    throw CancellationError()
                }
                let wrote = buffer.withUnsafeBytes { rawPtr -> Int in
                    guard let base = rawPtr.baseAddress else { return -1 }
                    return Darwin.write(outFd, base.advanced(by: writtenOffset), readCount - writtenOffset)
                }
                if wrote < 0 {
                    if errno == EINTR { continue }
                    if errno == ENOSPC || errno == EDQUOT {
                        throw NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
                    }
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
        if Darwin.fsync(outFd) != 0 {
            if errno == ENOSPC || errno == EDQUOT {
                throw NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
            }
            throw OpusSharedContainerError.streamWriteFailed
        }
        return total
    }

    static func isOutOfSpaceError(_ error: Error) -> Bool {
        let nsErr = error as NSError
        if nsErr.domain == NSCocoaErrorDomain && nsErr.code == NSFileWriteOutOfSpaceError {
            return true
        }
        if nsErr.domain == NSPOSIXErrorDomain && (nsErr.code == Int(ENOSPC) || nsErr.code == Int(EDQUOT)) {
            return true
        }
        if let underlying = nsErr.userInfo[NSUnderlyingErrorKey] as? Error {
            return isOutOfSpaceError(underlying)
        }
        return false
    }
}
