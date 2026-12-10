import CryptoKit
import Darwin
import Foundation

struct OpusImportedFileDescriptor: Codable, Equatable, Sendable {
    let token: String
    let name: String
    let mime: String
    let size: Int64
    let lastModified: Int64
    let nativeUrl: String
    let operationId: Int
    var ignored: Int
    var queueIfOpen: Bool? = nil
}

struct OpusOutputBeginReply: Codable, Equatable, Sendable {
    let token: String
    let chunkBytes: Int
    let writeUrl: String
}

struct OpusOutputSealReply: Codable, Equatable, Sendable {
    let token: String
    let size: Int64
    let sha256: String
    let name: String
    let mime: String
}

enum OpusFileStoreError: LocalizedError, Sendable {
    case unknownToken
    case invalidRange
    case readFailed
    case invalidOutputChunk
    case writeFailed
    case incompleteOutput
    case outputLimitExceeded

    var errorDescription: String? {
        switch self {
        case .unknownToken:
            return "This file is no longer open. Choose it again from Files."
        case .invalidRange:
            return "Opus Converter could not read part of this file. Choose it again from Files."
        case .readFailed:
            return "Opus Converter could not read the selected file. Choose it again from Files."
        case .invalidOutputChunk:
            return "Opus Converter could not write part of the converted audio. Try converting again."
        case .writeFailed:
            return "Opus Converter could not save the converted audio. Check available storage and try again."
        case .incompleteOutput:
            return "The converted audio file is incomplete. Try converting again."
        case .outputLimitExceeded:
            return "The converted audio exceeded the 1 GB safety limit."
        }
    }
}

/// Points where a test can hold an operation still, to check what another operation does meanwhile.
enum OpusFileStorePausePoint: Equatable, Sendable {
    case readLeased
    case sealChecked
}

/// Thread-safe positional file store backing `/imports/<token>/media` reads and `/outputs/<token>/chunk` writes.
/// Uses POSIX `pread` and `pwrite` so multi-gigabyte video sources and muxer header backpatches stream cleanly on disk.
final class OpusFileStore: @unchecked Sendable {
    static let maxReadWindowBytes: Int = 8 * 1024 * 1024
    static let maxOutputChunkBytes: Int = 262_144
    static let maxOutputBytes: Int64 = 1024 * 1024 * 1024
    private static let allowedOutputMimes: Set<String> = [
        "audio/ogg", "audio/mpeg", "audio/wav", "audio/flac", "audio/mp4", "audio/aac",
    ]

    private final class ImportRecord {
        let token: String
        let url: URL
        let scopeURL: URL
        let name: String
        let mime: String
        let size: Int64
        let lastModified: Int64
        let securityScoped: Bool
        let stopSecurityScope: @Sendable (URL) -> Void
        let deleteWhenReleased: Bool
        let fd: Int32
        // Guarded by the store lock. The descriptor closes only once the record is released and no read holds a lease.
        var leases: Int = 0
        var released: Bool = false

        init(
            token: String,
            url: URL,
            scopeURL: URL,
            name: String,
            mime: String,
            size: Int64,
            lastModified: Int64,
            securityScoped: Bool,
            stopSecurityScope: @escaping @Sendable (URL) -> Void,
            deleteWhenReleased: Bool,
            fd: Int32
        ) {
            self.token = token
            self.url = url
            self.scopeURL = scopeURL
            self.name = name
            self.mime = mime
            self.size = size
            self.lastModified = lastModified
            self.securityScoped = securityScoped
            self.stopSecurityScope = stopSecurityScope
            self.deleteWhenReleased = deleteWhenReleased
            self.fd = fd
        }

        func closeAndCleanUp() {
            if fd >= 0 {
                Darwin.close(fd)
            }
            if securityScoped {
                stopSecurityScope(scopeURL)
            }
            if deleteWhenReleased {
                try? FileManager.default.removeItem(at: url)
            }
        }
    }

    private final class OutputRecord {
        let token: String
        let url: URL
        let name: String
        let mime: String
        // Serializes write, seal, export and release of this output. It guards every field below.
        let io = NSLock()
        var fd: Int32
        var writtenEnd: Int64 = 0
        var sealed: Bool = false
        var released: Bool = false
        var sha256Hex: String = ""

        init(token: String, url: URL, name: String, mime: String, fd: Int32) {
            self.token = token
            self.url = url
            self.name = name
            self.mime = mime
            self.fd = fd
        }

        func closeDescriptorIfOpen() {
            if fd >= 0 {
                Darwin.close(fd)
                fd = -1
            }
        }

        func release() {
            io.lock()
            released = true
            closeDescriptorIfOpen()
            try? FileManager.default.removeItem(at: url)
            io.unlock()
        }
    }

    private static let activeWorkspacesLock = NSLock()
    // Guarded by activeWorkspacesLock on every read and write.
    nonisolated(unsafe) private static var activeWorkspaces: Set<String> = []

    static func activeWorkspaceURLs() -> Set<URL> {
        activeWorkspacesLock.lock()
        let paths = activeWorkspaces
        activeWorkspacesLock.unlock()
        return Set(paths.map { URL(fileURLWithPath: $0, isDirectory: true) })
    }

    private static func registerActiveWorkspace(_ url: URL) {
        let path = url.standardizedFileURL.path
        activeWorkspacesLock.lock()
        activeWorkspaces.insert(path)
        activeWorkspacesLock.unlock()
    }

    static func unregisterActiveWorkspace(_ url: URL) {
        let path = url.standardizedFileURL.path
        activeWorkspacesLock.lock()
        activeWorkspaces.remove(path)
        activeWorkspacesLock.unlock()
    }

    let capabilityToken: String
    let workspaceURL: URL
    private let lock = NSLock()
    private var imports: [String: ImportRecord] = [:]
    private var outputs: [String: OutputRecord] = [:]
    private var artworks: [String: (data: Data, mime: String)] = [:]
    private var nextOperationId: Int = 1
    private var pauseHook: (@Sendable (OpusFileStorePausePoint, String) -> Void)?

    init(workspaceURL: URL? = nil) {
        var randomBytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, randomBytes.count, &randomBytes)
        self.capabilityToken = randomBytes.map { String(format: "%02x", $0) }.joined()

        let base = workspaceURL ?? FileManager.default.temporaryDirectory
            .appendingPathComponent("OpusFileStore-\(UUID().uuidString)", isDirectory: true)
        self.workspaceURL = base
        Self.registerActiveWorkspace(base)
        try? FileManager.default.createDirectory(at: base.appendingPathComponent("Outputs", isDirectory: true), withIntermediateDirectories: true)
        try? FileManager.default.createDirectory(at: base.appendingPathComponent("Exports", isDirectory: true), withIntermediateDirectories: true)
    }

    deinit {
        releaseAll()
    }

    /// Removes orphaned `OpusFileStore-*` temporary directories left behind by a previous process run
    /// (for example after background jetsam termination) without touching active or recent workspaces.
    @discardableResult
    static func sweepStaleWorkspaces(
        in temporaryRoot: URL = FileManager.default.temporaryDirectory,
        excluding activeWorkspaceURLs: Set<URL> = [],
        minimumAgeSeconds: TimeInterval = 3600,
        now: Date = Date()
    ) -> Int {
        let excludedPaths = Set(activeWorkspaceURLs.map { $0.standardizedFileURL.path })
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: temporaryRoot,
            includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) else {
            return 0
        }
        var removed = 0
        for entry in entries where entry.lastPathComponent.hasPrefix("OpusFileStore-") {
            let standardized = entry.standardizedFileURL.path
            if excludedPaths.contains(standardized) {
                continue
            }
            guard let values = try? entry.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey]),
                  values.isDirectory == true else {
                continue
            }
            let modified = values.contentModificationDate ?? .distantPast
            guard now.timeIntervalSince(modified) >= minimumAgeSeconds else {
                continue
            }
            if (try? FileManager.default.removeItem(at: entry)) != nil {
                removed += 1
            }
        }
        return removed
    }

    func releaseAll() {
        lock.lock()
        let activeImports = Array(imports.values)
        let activeOutputs = Array(outputs.values)
        imports.removeAll()
        outputs.removeAll()
        artworks.removeAll()
        var idleImports: [ImportRecord] = []
        for item in activeImports {
            item.released = true
            if item.leases == 0 {
                idleImports.append(item)
            }
        }
        lock.unlock()

        for item in idleImports {
            item.closeAndCleanUp()
        }
        for item in activeOutputs {
            item.release()
        }
        Self.unregisterActiveWorkspace(workspaceURL)
        try? FileManager.default.removeItem(at: workspaceURL)
    }

    func registerImport(
        url: URL,
        preferredName: String? = nil,
        mimeType: String? = nil,
        origin: String,
        securityScoped: Bool = false,
        alreadySecurityScoped: Bool = false,
        securityScopeURL: URL? = nil,
        stopSecurityScope: (@Sendable (URL) -> Void)? = nil,
        deleteWhenReleased: Bool = false,
        ignoredCount: Int = 0,
        preopenedDescriptor: Int32? = nil
    ) throws -> OpusImportedFileDescriptor {
        let scopeTarget = securityScopeURL ?? url
        let stopScope: @Sendable (URL) -> Void = stopSecurityScope ?? { $0.stopAccessingSecurityScopedResource() }
        let didScope = alreadySecurityScoped || (securityScoped ? scopeTarget.startAccessingSecurityScopedResource() : false)
        let fd: Int32
        if let preopenedDescriptor, preopenedDescriptor >= 0 {
            fd = preopenedDescriptor
        } else {
            fd = Darwin.open(url.path, O_RDONLY)
        }
        guard fd >= 0 else {
            if didScope { stopScope(scopeTarget) }
            throw OpusFileStoreError.readFailed
        }

        var st = Darwin.stat()
        guard Darwin.fstat(fd, &st) == 0,
              (st.st_mode & S_IFMT) == S_IFREG,
              st.st_size >= 0 else {
            Darwin.close(fd)
            if didScope { stopScope(scopeTarget) }
            throw OpusFileStoreError.readFailed
        }
        guard st.st_size > 0 else {
            Darwin.close(fd)
            if didScope { stopScope(scopeTarget) }
            throw OpusSharedContainerError.emptyFile
        }

        let size = Int64(st.st_size)
        let clampedSeconds = max(0, min(Int64(st.st_mtimespec.tv_sec), Int64.max / 1000))
        let modifiedMs = clampedSeconds * 1000
        let token = Self.randomTokenHex()
        let rawName = preferredName ?? url.lastPathComponent
        let cleanName = OpusSharedContainer.sanitizeFileName(rawName)
        let cleanMime = mimeType ?? OpusSharedContainer.inferredMimeType(for: url)

        lock.lock()
        let operationId = nextOperationId
        nextOperationId += 1
        let record = ImportRecord(
            token: token,
            url: url,
            scopeURL: scopeTarget,
            name: cleanName,
            mime: cleanMime,
            size: size,
            lastModified: modifiedMs,
            securityScoped: didScope,
            stopSecurityScope: stopScope,
            deleteWhenReleased: deleteWhenReleased,
            fd: fd
        )
        imports[token] = record
        lock.unlock()

        return OpusImportedFileDescriptor(
            token: token,
            name: cleanName,
            mime: cleanMime,
            size: size,
            lastModified: modifiedMs,
            nativeUrl: "\(origin)/imports/\(token)/media",
            operationId: operationId,
            ignored: max(0, ignoredCount)
        )
    }

    func releaseImport(token: String) {
        lock.lock()
        guard let record = imports.removeValue(forKey: token) else {
            lock.unlock()
            return
        }
        record.released = true
        let idle = record.leases == 0
        lock.unlock()
        if idle {
            record.closeAndCleanUp()
        }
    }

    /// A read leases its record, so a release that lands mid-read closes the descriptor only after the read ends.
    func readImportWindow(token: String, start: Int64, end: Int64) throws -> (data: Data, totalSize: Int64, actualEnd: Int64) {
        lock.lock()
        guard let record = imports[token] else {
            lock.unlock()
            throw OpusFileStoreError.unknownToken
        }
        record.leases += 1
        lock.unlock()
        defer { endLease(record) }
        pause(.readLeased, token)

        let fd = record.fd
        let totalSize = record.size

        guard start >= 0, end >= start, start <= totalSize else {
            throw OpusFileStoreError.invalidRange
        }
        let clampedEnd = min(end, totalSize)
        let length = clampedEnd - start
        guard length <= Int64(Self.maxReadWindowBytes) else {
            throw OpusFileStoreError.invalidRange
        }
        if length == 0 {
            return (Data(), totalSize, start)
        }

        let count = Int(length)
        var buffer = Data(count: count)
        let bytesRead: Int = try buffer.withUnsafeMutableBytes { rawPtr in
            guard let base = rawPtr.baseAddress else { return 0 }
            var offset = 0
            while offset < count {
                let n = Darwin.pread(fd, base.advanced(by: offset), count - offset, off_t(start) + off_t(offset))
                if n < 0 {
                    if errno == EINTR { continue }
                    throw OpusFileStoreError.readFailed
                }
                if n == 0 { break }
                offset += n
            }
            return offset
        }
        guard bytesRead == count else {
            throw OpusFileStoreError.readFailed
        }
        return (buffer, totalSize, start + Int64(bytesRead))
    }

    /// Leases an imported record while a native reader (such as waveform extraction) inspects its URL,
    /// keeping its security scope and temporary file alive until the reader finishes.
    func withImportLease<T>(token: String, _ body: (URL) throws -> T) rethrows -> T? {
        lock.lock()
        guard let record = imports[token] else {
            lock.unlock()
            return nil
        }
        record.leases += 1
        let targetURL = record.url
        lock.unlock()
        defer { endLease(record) }
        return try body(targetURL)
    }

    private func endLease(_ record: ImportRecord) {
        lock.lock()
        record.leases -= 1
        let finished = record.released && record.leases == 0
        lock.unlock()
        if finished {
            record.closeAndCleanUp()
        }
    }

    func beginOutput(name: String, mime: String, origin: String) throws -> OpusOutputBeginReply {
        guard Self.allowedOutputMimes.contains(mime) else {
            throw OpusFileStoreError.invalidOutputChunk
        }
        let token = Self.randomTokenHex()
        let cleanName = OpusSharedContainer.sanitizeFileName(name)
        let outputsDir = workspaceURL.appendingPathComponent("Outputs", isDirectory: true)
        try FileManager.default.createDirectory(at: outputsDir, withIntermediateDirectories: true)
        let fileURL = outputsDir.appendingPathComponent("\(token)-\(cleanName)", isDirectory: false)
        guard OpusSharedContainer.isURLConfined(fileURL, inside: outputsDir) else {
            throw OpusFileStoreError.writeFailed
        }

        let fd = Darwin.open(fileURL.path, O_CREAT | O_TRUNC | O_RDWR, S_IRUSR | S_IWUSR)
        guard fd >= 0 else {
            throw OpusFileStoreError.writeFailed
        }

        let record = OutputRecord(token: token, url: fileURL, name: cleanName, mime: mime, fd: fd)
        lock.lock()
        outputs[token] = record
        lock.unlock()

        return OpusOutputBeginReply(
            token: token,
            chunkBytes: Self.maxOutputChunkBytes,
            writeUrl: "\(origin)/outputs/\(token)/chunk"
        )
    }

    @discardableResult
    func writeOutputChunk(token: String, offset: Int64, data: Data) throws -> Int64 {
        guard !data.isEmpty, data.count <= Self.maxOutputChunkBytes, offset >= 0 else {
            throw OpusFileStoreError.invalidOutputChunk
        }
        let chunkLength = Int64(data.count)
        guard offset <= Self.maxOutputBytes - chunkLength else {
            if let doomed = try? outputRecord(token: token) {
                doomed.io.lock()
                discardFailedOutput(doomed)
                doomed.io.unlock()
            }
            throw OpusFileStoreError.outputLimitExceeded
        }
        let endOffset = offset + chunkLength

        let record = try outputRecord(token: token)
        record.io.lock()
        defer { record.io.unlock() }
        guard !record.released, !record.sealed, record.fd >= 0 else {
            throw OpusFileStoreError.unknownToken
        }
        guard offset <= record.writtenEnd else {
            throw OpusFileStoreError.invalidOutputChunk
        }
        let fd = record.fd

        do {
            try data.withUnsafeBytes { rawPtr in
                guard let base = rawPtr.baseAddress else { return }
                var written = 0
                while written < data.count {
                    let n = Darwin.pwrite(fd, base.advanced(by: written), data.count - written, off_t(offset) + off_t(written))
                    if n <= 0 {
                        if errno == EINTR { continue }
                        throw OpusFileStoreError.writeFailed
                    }
                    written += n
                }
            }
        } catch {
            record.released = true
            record.closeDescriptorIfOpen()
            try? FileManager.default.removeItem(at: record.url)
            lock.lock()
            outputs.removeValue(forKey: token)
            lock.unlock()
            throw error
        }

        record.writtenEnd = max(record.writtenEnd, endOffset)
        return endOffset
    }

    private func discardFailedOutput(_ record: OutputRecord) {
        record.released = true
        record.sealed = false
        record.closeDescriptorIfOpen()
        try? FileManager.default.removeItem(at: record.url)
        lock.lock()
        outputs.removeValue(forKey: record.token)
        lock.unlock()
    }

    /// Holds the output from the end check through the hash, so no write or release can change the sealed bytes.
    func sealOutput(token: String, expectedSize: Int64) throws -> OpusOutputSealReply {
        let record = try outputRecord(token: token)
        record.io.lock()
        defer { record.io.unlock() }
        guard !record.released, !record.sealed, record.fd >= 0 else {
            throw OpusFileStoreError.unknownToken
        }
        guard expectedSize > 0, record.writtenEnd == expectedSize else {
            discardFailedOutput(record)
            throw OpusFileStoreError.incompleteOutput
        }
        pause(.sealChecked, token)
        let fd = record.fd
        let url = record.url
        let name = record.name
        let mime = record.mime

        guard Darwin.fsync(fd) == 0 else {
            discardFailedOutput(record)
            throw OpusFileStoreError.writeFailed
        }

        // Stream SHA-256 verification without holding the entire file in memory.
        var hasher = SHA256()
        var cursor: Int64 = 0
        var chunk = [UInt8](repeating: 0, count: 64 * 1024)
        while cursor < expectedSize {
            let toRead = Int(min(Int64(chunk.count), expectedSize - cursor))
            let n = Darwin.pread(fd, &chunk, toRead, off_t(cursor))
            if n < 0 {
                if errno == EINTR { continue }
                discardFailedOutput(record)
                throw OpusFileStoreError.readFailed
            }
            if n == 0 { break }
            hasher.update(data: chunk[0..<n])
            cursor += Int64(n)
        }
        guard cursor == expectedSize else {
            discardFailedOutput(record)
            throw OpusFileStoreError.incompleteOutput
        }
        let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()

        record.closeDescriptorIfOpen()
        guard FileManager.default.fileExists(atPath: url.path) else {
            discardFailedOutput(record)
            throw OpusFileStoreError.incompleteOutput
        }
        record.sealed = true
        record.sha256Hex = digest

        return OpusOutputSealReply(
            token: token,
            size: expectedSize,
            sha256: digest,
            name: name,
            mime: mime
        )
    }

    /// Creates or refreshes a human-named file URL (for example `Interview.opus`, never a token UUID)
    /// so Save to Files and the Share Sheet always preserve the user's exact output filename.
    func prepareNamedExportURL(token: String, preferredName: String? = nil) throws -> URL {
        let record = try outputRecord(token: token)
        record.io.lock()
        defer { record.io.unlock() }
        guard record.sealed, !record.released else {
            throw OpusFileStoreError.unknownToken
        }
        let sourceURL = record.url
        let baseName = OpusSharedContainer.sanitizeFileName(preferredName ?? record.name)

        let exportSlot = workspaceURL
            .appendingPathComponent("Exports", isDirectory: true)
            .appendingPathComponent(token, isDirectory: true)
        let namedURL = exportSlot.appendingPathComponent(baseName, isDirectory: false)
        guard OpusSharedContainer.isURLConfined(namedURL, inside: exportSlot) else {
            throw OpusFileStoreError.writeFailed
        }
        var srcStat = Darwin.stat()
        var dstStat = Darwin.stat()
        if Darwin.lstat(sourceURL.path, &srcStat) == 0,
           Darwin.lstat(namedURL.path, &dstStat) == 0,
           (dstStat.st_mode & S_IFMT) == S_IFREG,
           srcStat.st_dev == dstStat.st_dev,
           srcStat.st_ino == dstStat.st_ino {
            return namedURL
        }
        try? FileManager.default.removeItem(at: exportSlot)
        try FileManager.default.createDirectory(at: exportSlot, withIntermediateDirectories: true)
        // The sealed output is immutable; hard-linking on APFS is instantaneous and uses zero extra storage.
        do {
            try FileManager.default.linkItem(at: sourceURL, to: namedURL)
        } catch {
            do {
                try FileManager.default.copyItem(at: sourceURL, to: namedURL)
            } catch {
                try? FileManager.default.removeItem(at: exportSlot)
                throw OpusFileStoreError.writeFailed
            }
        }
        return namedURL
    }

    func sealedOutputData(token: String) throws -> (data: Data, name: String, mime: String) {
        let record = try outputRecord(token: token)
        record.io.lock()
        defer { record.io.unlock() }
        guard record.sealed, !record.released else {
            throw OpusFileStoreError.unknownToken
        }
        let data = try Data(contentsOf: record.url)
        return (data, record.name, record.mime)
    }

    func stageSealedOutputFile(token: String, destinationDirectory: URL) throws -> (fileURL: URL, name: String, mime: String) {
        let record = try outputRecord(token: token)
        record.io.lock()
        defer { record.io.unlock() }
        guard record.sealed, !record.released else {
            throw OpusFileStoreError.unknownToken
        }
        let slotDir = destinationDirectory.appendingPathComponent(UUID().uuidString.lowercased(), isDirectory: true)
        try FileManager.default.createDirectory(at: slotDir, withIntermediateDirectories: true)
        let cleanName = OpusSharedContainer.sanitizeFileName(record.name)
        let targetURL = slotDir.appendingPathComponent(cleanName, isDirectory: false)
        guard OpusSharedContainer.isURLConfined(targetURL, inside: slotDir) else {
            try? FileManager.default.removeItem(at: slotDir)
            throw OpusFileStoreError.writeFailed
        }
        do {
            try FileManager.default.linkItem(at: record.url, to: targetURL)
        } catch {
            do {
                _ = try OpusSharedContainer.cloneOrStreamBytes(from: record.url, to: targetURL)
            } catch {
                try? FileManager.default.removeItem(at: slotDir)
                throw OpusFileStoreError.writeFailed
            }
        }
        return (targetURL, record.name, record.mime)
    }

    /// Removes the temporary human-named hard-link/copy directory created for UIDocumentPicker or UIActivityViewController
    /// while leaving the sealed output intact for subsequent Save or Share actions.
    func cleanUpExportSlot(token: String) {
        lock.lock()
        let knownToken = outputs[token]?.token
        lock.unlock()
        guard let knownToken else { return }
        let exportsDir = workspaceURL.appendingPathComponent("Exports", isDirectory: true)
        let exportSlot = exportsDir.appendingPathComponent(knownToken, isDirectory: true)
        guard OpusSharedContainer.isURLConfined(exportSlot, inside: exportsDir) else { return }
        try? FileManager.default.removeItem(at: exportSlot)
    }

    func hasPreparedExportSlot(token: String) -> Bool {
        let exportsDir = workspaceURL.appendingPathComponent("Exports", isDirectory: true)
        let exportSlot = exportsDir.appendingPathComponent(token, isDirectory: true)
        guard OpusSharedContainer.isURLConfined(exportSlot, inside: exportsDir) else { return false }
        return FileManager.default.fileExists(atPath: exportSlot.path)
    }

    /// Only an app-issued output's own token reaches the disk: a token the store never issued is a no-op, and the export
    /// slot is named from the removed record, never from the page's value.
    func releaseOutput(token: String) {
        lock.lock()
        let removed = outputs.removeValue(forKey: token)
        lock.unlock()
        guard let removed else { return }
        removed.release()
        let exportSlot = workspaceURL
            .appendingPathComponent("Exports", isDirectory: true)
            .appendingPathComponent(removed.token, isDirectory: true)
        try? FileManager.default.removeItem(at: exportSlot)
    }

    /// Releases every currently registered source import (closing idle descriptors and deleting temporary staged copies).
    @discardableResult
    func releaseAllImports() -> Int {
        lock.lock()
        let activeImports = Array(imports.values)
        imports.removeAll()
        artworks.removeAll()
        var idleImports: [ImportRecord] = []
        for item in activeImports {
            item.released = true
            if item.leases == 0 {
                idleImports.append(item)
            }
        }
        lock.unlock()

        for item in idleImports {
            item.closeAndCleanUp()
        }
        return activeImports.count
    }

    /// Aborts and removes only unsealed in-flight outputs while keeping every sealed output and every imported source file intact.
    @discardableResult
    func abortUnsealedOutputs() -> Int {
        lock.lock()
        let candidates = Array(outputs.values)
        lock.unlock()

        var unsealedRecords: [OutputRecord] = []
        for record in candidates {
            record.io.lock()
            let shouldAbort = !record.sealed && !record.released
            if shouldAbort {
                record.released = true
                record.closeDescriptorIfOpen()
                try? FileManager.default.removeItem(at: record.url)
            }
            record.io.unlock()
            if shouldAbort {
                unsealedRecords.append(record)
            }
        }
        if !unsealedRecords.isEmpty {
            lock.lock()
            for record in unsealedRecords {
                outputs.removeValue(forKey: record.token)
            }
            lock.unlock()
        }

        for record in unsealedRecords {
            let exportSlot = workspaceURL
                .appendingPathComponent("Exports", isDirectory: true)
                .appendingPathComponent(record.token, isDirectory: true)
            try? FileManager.default.removeItem(at: exportSlot)
        }
        return unsealedRecords.count
    }

    /// Releases every output (both unsealed and sealed) and cleans up all export staging slots,
    /// used when the WebContent process terminates and drops its output tokens.
    @discardableResult
    func releaseAllOutputs() -> Int {
        lock.lock()
        let activeOutputs = Array(outputs.values)
        outputs.removeAll()
        lock.unlock()

        for record in activeOutputs {
            record.release()
            let exportSlot = workspaceURL
                .appendingPathComponent("Exports", isDirectory: true)
                .appendingPathComponent(record.token, isDirectory: true)
            try? FileManager.default.removeItem(at: exportSlot)
        }
        return activeOutputs.count
    }

    func registerArtwork(data: Data, mime: String, origin: String) -> (token: String, url: String) {
        let token = Self.randomTokenHex()
        lock.lock()
        artworks.removeAll()
        artworks[token] = (data, mime)
        lock.unlock()
        return (token, "\(origin)/artwork/\(token)")
    }

    func takeArtwork(token: String) -> (data: Data, mime: String)? {
        lock.lock()
        defer { lock.unlock() }
        return artworks.removeValue(forKey: token)
    }

    var activeArtworkCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return artworks.count
    }

    var activeImportCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return imports.count
    }

    var sealedOutputCount: Int {
        lock.lock()
        let records = Array(outputs.values)
        lock.unlock()
        var count = 0
        for record in records {
            record.io.lock()
            if record.sealed && !record.released {
                count += 1
            }
            record.io.unlock()
        }
        return count
    }

    func verifyCapabilityToken(_ candidate: String?) -> Bool {
        guard let candidate, candidate.count == capabilityToken.count else { return false }
        let lhs = Array(candidate.utf8)
        let rhs = Array(capabilityToken.utf8)
        guard lhs.count == rhs.count else { return false }
        var diff: UInt8 = 0
        for idx in 0..<lhs.count {
            diff |= lhs[idx] ^ rhs[idx]
        }
        return diff == 0
    }

    func setPauseHookForTesting(_ hook: (@Sendable (OpusFileStorePausePoint, String) -> Void)?) {
        lock.lock()
        pauseHook = hook
        lock.unlock()
    }

    private func pause(_ point: OpusFileStorePausePoint, _ token: String) {
        lock.lock()
        let hook = pauseHook
        lock.unlock()
        hook?(point, token)
    }

    private func outputRecord(token: String) throws -> OutputRecord {
        lock.lock()
        defer { lock.unlock() }
        guard let record = outputs[token] else {
            throw OpusFileStoreError.unknownToken
        }
        return record
    }

    private static func randomTokenHex() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        _ = SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes)
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}
