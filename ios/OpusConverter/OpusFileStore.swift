import CryptoKit
import Darwin
import Foundation
import Synchronization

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
    let readUrl: String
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
    case storageFull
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
        case .writeFailed, .storageFull:
            return "Opus Converter could not save the converted audio. Check available storage and try again."
        case .incompleteOutput:
            return "The converted audio file is incomplete. Try converting again."
        case .outputLimitExceeded:
            return "The converted audio exceeded the 1.07 GB safety limit."
        }
    }
}

enum OpusFileStorePausePoint: Equatable, Sendable {
    case readLeased
    case sealChecked
    case outputReadBack
}

final class OpusFileStore: Sendable {
    static let maxReadWindowBytes: Int = 8 * 1024 * 1024
    static let maxOutputChunkBytes: Int = 262_144
    static let maxOutputBytes: Int64 = 1024 * 1024 * 1024
    private static let allowedOutputMimes: Set<String> = [
        "audio/ogg", "audio/mpeg", "audio/wav", "audio/flac", "audio/mp4", "audio/aac",
    ]

    private struct ImportLeaseState: Sendable {
        var leases: Int = 0
        var released: Bool = false
        var wasRead: Bool = false
    }

    private final class ImportRecord: Sendable {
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
        let leaseState = Mutex(ImportLeaseState())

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

    private struct OutputIOState: Sendable {
        var fd: Int32
        var writtenEnd: Int64 = 0
        var sealed: Bool = false
        var released: Bool = false
        var sha256Hex: String = ""

        mutating func closeDescriptorIfOpen() {
            if fd >= 0 {
                Darwin.close(fd)
                fd = -1
            }
        }
    }

    private final class OutputRecord: Sendable {
        let token: String
        let url: URL
        let name: String
        let mime: String
        let receiptURL: URL?
        let io: Mutex<OutputIOState>

        init(token: String, url: URL, name: String, mime: String, receiptURL: URL?, io: OutputIOState) {
            self.token = token
            self.url = url
            self.name = name
            self.mime = mime
            self.receiptURL = receiptURL
            self.io = Mutex(io)
        }

        var isKept: Bool {
            guard let receiptURL else { return false }
            return FileManager.default.fileExists(atPath: receiptURL.path)
        }

        func release() {
            let targetURL = url
            if let receiptURL { try? FileManager.default.removeItem(at: receiptURL) }
            io.withLock { current in
                current.released = true
                current.sealed = false
                current.closeDescriptorIfOpen()
                try? FileManager.default.removeItem(at: targetURL)
            }
        }
    }

    private struct StoreState: Sendable {
        var imports: [String: ImportRecord] = [:]
        var outputs: [String: OutputRecord] = [:]
        var artworks: [String: (data: Data, mime: String)] = [:]
        var nextOperationId: Int = 1
        var activeImportLeaseTotal: Int = 0
        var pendingWorkspaceRemoval: Bool = false
        var pauseHook: (@Sendable (OpusFileStorePausePoint, String) -> Void)?
    }

    private static let activeWorkspaces = Mutex<Set<String>>([])
    private static let openFinishedTokens = Mutex<Set<String>>([])

    static func defaultFinishedDirectory() -> URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base
            .appendingPathComponent("OpusConverter", isDirectory: true)
            .appendingPathComponent("Finished", isDirectory: true)
    }

    private static func canonicalWorkspacePath(_ url: URL) -> String {
        url.deletingLastPathComponent()
            .resolvingSymlinksInPath()
            .appendingPathComponent(url.lastPathComponent, isDirectory: true)
            .standardizedFileURL
            .path
    }

    static func activeWorkspaceURLs() -> Set<URL> {
        let paths = activeWorkspaces.withLock { $0 }
        return Set(paths.map { URL(fileURLWithPath: $0, isDirectory: true) })
    }

    static func isActiveWorkspace(_ url: URL) -> Bool {
        let path = canonicalWorkspacePath(url)
        return activeWorkspaces.withLock { $0.contains(path) }
    }

    private static func registerActiveWorkspace(_ url: URL) {
        let path = canonicalWorkspacePath(url)
        _ = activeWorkspaces.withLock { $0.insert(path) }
    }

    static func unregisterActiveWorkspace(_ url: URL) {
        let path = canonicalWorkspacePath(url)
        _ = activeWorkspaces.withLock { $0.remove(path) }
    }

    let capabilityToken: String
    let workspaceURL: URL
    let finishedDirectory: URL?
    private let state = Mutex(StoreState())

    init(workspaceURL: URL? = nil, finishedDirectory: URL? = nil) {
        self.capabilityToken = Self.randomTokenHex()
        self.finishedDirectory = finishedDirectory

        let base = workspaceURL ?? FileManager.default.temporaryDirectory
            .appendingPathComponent("OpusFileStore-\(UUID().uuidString)", isDirectory: true)
        self.workspaceURL = base
        Self.registerActiveWorkspace(base)
        let outputsDir = base.appendingPathComponent("Outputs", isDirectory: true)
        let exportsDir = base.appendingPathComponent("Exports", isDirectory: true)
        let protectionAttrs: [FileAttributeKey: Any] = [
            .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
        ]
        try? FileManager.default.createDirectory(at: outputsDir, withIntermediateDirectories: true, attributes: protectionAttrs)
        try? FileManager.default.createDirectory(at: exportsDir, withIntermediateDirectories: true, attributes: protectionAttrs)
    }

    deinit {
        releaseAll()
    }

    @discardableResult
    static func sweepStaleWorkspaces(
        in temporaryRoot: URL = FileManager.default.temporaryDirectory,
        excluding activeWorkspaceURLs: Set<URL> = [],
        minimumAgeSeconds: TimeInterval = 3600,
        now: Date = Date()
    ) -> Int {
        let excludedPaths = Set(activeWorkspaceURLs.map { canonicalWorkspacePath($0) })
        guard let entries = Log.io.catching("list temporary workspaces", { try FileManager.default.contentsOfDirectory(
            at: temporaryRoot,
            includingPropertiesForKeys: [.isDirectoryKey, .contentModificationDateKey],
            options: [.skipsHiddenFiles]
        ) }) else {
            return 0
        }
        var removed = 0
        for entry in entries where entry.lastPathComponent.hasPrefix("OpusFileStore-") {
            let canonical = canonicalWorkspacePath(entry)
            if excludedPaths.contains(canonical) || Self.isActiveWorkspace(entry) {
                continue
            }
            guard let values = Log.io.catching("read workspace attributes", { try entry.resourceValues(forKeys: [.isDirectoryKey, .contentModificationDateKey]) }),
                  values.isDirectory == true else {
                continue
            }
            let modified = values.contentModificationDate ?? .distantPast
            guard now.timeIntervalSince(modified) >= minimumAgeSeconds,
                  !Self.isActiveWorkspace(entry) else {
                continue
            }
            if (try? FileManager.default.removeItem(at: entry)) != nil {
                removed += 1
            }
        }
        return removed
    }

    func releaseAll() {
        let snapshot: (idleImports: [ImportRecord], activeOutputs: [OutputRecord], removeWorkspaceNow: Bool) = state.withLock { current in
            let activeImports = Array(current.imports.values)
            let activeOutputs = Array(current.outputs.values)
            current.imports.removeAll()
            current.outputs.removeAll()
            current.artworks.removeAll()
            let idle = Self.markImportsReleasedLocked(activeImports)
            if current.activeImportLeaseTotal > 0 {
                current.pendingWorkspaceRemoval = true
                return (idle, activeOutputs, false)
            }
            current.pendingWorkspaceRemoval = false
            return (idle, activeOutputs, true)
        }

        for item in snapshot.idleImports {
            item.closeAndCleanUp()
        }
        for item in snapshot.activeOutputs {
            if item.isKept {
                _ = Self.openFinishedTokens.withLock { $0.remove(item.token) }
            } else {
                item.release()
            }
        }
        if snapshot.removeWorkspaceNow {
            Self.unregisterActiveWorkspace(workspaceURL)
            try? FileManager.default.removeItem(at: workspaceURL)
        }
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
        let operationId = state.withLock { current in
            let id = current.nextOperationId
            current.nextOperationId += 1
            current.imports[token] = record
            return id
        }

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
        let idleRecord: ImportRecord? = state.withLock { current in
            guard let record = current.imports.removeValue(forKey: token) else {
                return nil
            }
            let isIdle = record.leaseState.withLock { lease in
                lease.released = true
                return lease.leases == 0
            }
            return isIdle ? record : nil
        }
        idleRecord?.closeAndCleanUp()
    }

    func readImportWindow(token: String, start: Int64, end: Int64) throws -> (data: Data, totalSize: Int64, actualEnd: Int64) {
        let leasedRecord: ImportRecord? = state.withLock { current in
            guard let record = current.imports[token] else { return nil }
            record.leaseState.withLock { lease in
                lease.leases += 1
                lease.wasRead = true
            }
            current.activeImportLeaseTotal += 1
            return record
        }
        guard let record = leasedRecord else {
            return try readOutputWindow(token: token, start: start, end: end)
        }
        defer { endLease(record) }
        pause(.readLeased, token)
        return try Self.readWindow(fd: record.fd, totalSize: record.size, start: start, end: end)
    }

    private func readOutputWindow(token: String, start: Int64, end: Int64) throws -> (data: Data, totalSize: Int64, actualEnd: Int64) {
        let record = try outputRecord(token: token)
        pause(.outputReadBack, token)
        return try record.io.withLock { ioState in
            guard ioState.fd >= 0 else { throw OpusFileStoreError.unknownToken }
            return try Self.readWindow(fd: ioState.fd, totalSize: ioState.writtenEnd, start: start, end: end)
        }
    }

    private static func readWindow(
        fd: Int32,
        totalSize: Int64,
        start: Int64,
        end: Int64
    ) throws -> (data: Data, totalSize: Int64, actualEnd: Int64) {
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

    private func endLease(_ record: ImportRecord) {
        let outcome: (closeRecord: Bool, removeWorkspace: Bool) = state.withLock { current in
            let finished = record.leaseState.withLock { lease in
                lease.leases -= 1
                return lease.released && lease.leases == 0
            }
            current.activeImportLeaseTotal = max(0, current.activeImportLeaseTotal - 1)
            let removeWorkspace = current.pendingWorkspaceRemoval && current.activeImportLeaseTotal == 0
            if removeWorkspace {
                current.pendingWorkspaceRemoval = false
            }
            return (finished, removeWorkspace)
        }
        if outcome.closeRecord {
            record.closeAndCleanUp()
        }
        if outcome.removeWorkspace {
            Self.unregisterActiveWorkspace(workspaceURL)
            try? FileManager.default.removeItem(at: workspaceURL)
        }
    }

    func beginOutput(name: String, mime: String, origin: String) throws -> OpusOutputBeginReply {
        guard Self.allowedOutputMimes.contains(mime) else {
            throw OpusFileStoreError.invalidOutputChunk
        }
        let token = Self.randomTokenHex()
        let cleanName = OpusSharedContainer.sanitizeFileName(name)
        let outputsDir = finishedDirectory ?? workspaceURL.appendingPathComponent("Outputs", isDirectory: true)
        try FileManager.default.createDirectory(at: outputsDir, withIntermediateDirectories: true)
        if finishedDirectory != nil {
            _ = Self.openFinishedTokens.withLock { $0.insert(token) }
            var folder = outputsDir
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            Log.io.catching("exclude finished files from backup", { try folder.setResourceValues(values) })
        }
        let fileURL = outputsDir.appendingPathComponent("\(token)-\(cleanName)", isDirectory: false)
        guard OpusSharedContainer.isURLConfined(fileURL, inside: outputsDir) else {
            throw OpusFileStoreError.writeFailed
        }

        OpusSharedContainer.applyBackgroundProtection(at: outputsDir)
        let fd = Darwin.open(fileURL.path, O_CREAT | O_TRUNC | O_RDWR, S_IRUSR | S_IWUSR)
        guard fd >= 0 else {
            if errno == ENOSPC || errno == EDQUOT {
                throw OpusFileStoreError.storageFull
            }
            throw OpusFileStoreError.writeFailed
        }
        OpusSharedContainer.applyBackgroundProtection(at: fileURL)

        let record = OutputRecord(
            token: token,
            url: fileURL,
            name: cleanName,
            mime: mime,
            receiptURL: finishedDirectory?.appendingPathComponent("\(token).json", isDirectory: false),
            io: OutputIOState(fd: fd)
        )
        state.withLock { $0.outputs[token] = record }

        return OpusOutputBeginReply(
            token: token,
            chunkBytes: Self.maxOutputChunkBytes,
            writeUrl: "\(origin)/outputs/\(token)/chunk",
            readUrl: "\(origin)/imports/\(token)/media"
        )
    }

    @discardableResult
    func writeOutputChunk(token: String, offset: Int64, data: Data) throws -> Int64 {
        guard !data.isEmpty, data.count <= Self.maxOutputChunkBytes, offset >= 0 else {
            throw OpusFileStoreError.invalidOutputChunk
        }
        let chunkLength = Int64(data.count)
        guard offset <= Self.maxOutputBytes - chunkLength else {
            if let doomed = Log.io.catching("lookup evicted output", { try outputRecord(token: token) }) {
                doomed.release()
                _ = state.withLock { $0.outputs.removeValue(forKey: token) }
            }
            throw OpusFileStoreError.outputLimitExceeded
        }
        let endOffset = offset + chunkLength

        let record = try outputRecord(token: token)
        let recordURL = record.url
        var shouldRemoveFromStore = false
        defer {
            if shouldRemoveFromStore {
                _ = state.withLock { $0.outputs.removeValue(forKey: token) }
            }
        }

        return try record.io.withLock { ioState in
            guard !ioState.released, !ioState.sealed, ioState.fd >= 0 else {
                throw OpusFileStoreError.unknownToken
            }
            guard offset <= ioState.writtenEnd else {
                throw OpusFileStoreError.invalidOutputChunk
            }
            let fd = ioState.fd
            do {
                try data.withUnsafeBytes { rawPtr in
                    guard let base = rawPtr.baseAddress else { return }
                    var written = 0
                    while written < data.count {
                        let n = Darwin.pwrite(fd, base.advanced(by: written), data.count - written, off_t(offset) + off_t(written))
                        if n <= 0 {
                            if errno == EINTR { continue }
                            if errno == ENOSPC || errno == EDQUOT {
                                throw OpusFileStoreError.storageFull
                            }
                            throw OpusFileStoreError.writeFailed
                        }
                        written += n
                    }
                }
            } catch {
                Self.discardLockedOutput(&ioState, url: recordURL)
                shouldRemoveFromStore = true
                throw error
            }
            ioState.writtenEnd = max(ioState.writtenEnd, endOffset)
            return endOffset
        }
    }

    private static func discardLockedOutput(_ ioState: inout OutputIOState, url: URL) {
        ioState.released = true
        ioState.sealed = false
        ioState.closeDescriptorIfOpen()
        try? FileManager.default.removeItem(at: url)
    }

    func sealOutput(token: String, expectedSize: Int64) throws -> OpusOutputSealReply {
        let record = try outputRecord(token: token)
        let hook = state.withLock { $0.pauseHook }
        let url = record.url
        let name = record.name
        let mime = record.mime
        var shouldRemoveFromStore = false
        defer {
            if shouldRemoveFromStore {
                _ = state.withLock { $0.outputs.removeValue(forKey: token) }
            }
        }

        return try record.io.withLock { ioState in
            guard !ioState.released, !ioState.sealed, ioState.fd >= 0 else {
                throw OpusFileStoreError.unknownToken
            }
            guard expectedSize > 0, ioState.writtenEnd == expectedSize else {
                Self.discardLockedOutput(&ioState, url: url)
                shouldRemoveFromStore = true
                throw OpusFileStoreError.incompleteOutput
            }
            hook?(.sealChecked, token)
            let fd = ioState.fd

            guard Darwin.fsync(fd) == 0 else {
                let errCode = errno
                Self.discardLockedOutput(&ioState, url: url)
                shouldRemoveFromStore = true
                if errCode == ENOSPC || errCode == EDQUOT {
                    throw OpusFileStoreError.storageFull
                }
                throw OpusFileStoreError.writeFailed
            }

            var hasher = SHA256()
            var cursor: Int64 = 0
            var chunk = [UInt8](repeating: 0, count: 64 * 1024)
            while cursor < expectedSize {
                let toRead = Int(min(Int64(chunk.count), expectedSize - cursor))
                let n = Darwin.pread(fd, &chunk, toRead, off_t(cursor))
                if n < 0 {
                    if errno == EINTR { continue }
                    Self.discardLockedOutput(&ioState, url: url)
                    shouldRemoveFromStore = true
                    throw OpusFileStoreError.readFailed
                }
                if n == 0 { break }
                hasher.update(data: chunk[0..<n])
                cursor += Int64(n)
            }
            guard cursor == expectedSize else {
                Self.discardLockedOutput(&ioState, url: url)
                shouldRemoveFromStore = true
                throw OpusFileStoreError.incompleteOutput
            }
            let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()

            ioState.closeDescriptorIfOpen()
            guard FileManager.default.fileExists(atPath: url.path) else {
                Self.discardLockedOutput(&ioState, url: url)
                shouldRemoveFromStore = true
                throw OpusFileStoreError.incompleteOutput
            }
            ioState.sealed = true
            ioState.sha256Hex = digest

            let reply = OpusOutputSealReply(
                token: token,
                size: expectedSize,
                sha256: digest,
                name: name,
                mime: mime
            )
            if let receiptURL = record.receiptURL {
                Log.io.catching("keep finished output", { try JSONEncoder().encode(reply).write(to: receiptURL, options: .atomic) })
                OpusSharedContainer.applyBackgroundProtection(at: receiptURL)
            }
            return reply
        }
    }

    func retainedOutput() -> OpusOutputSealReply? {
        guard let finishedDirectory,
              FileManager.default.fileExists(atPath: finishedDirectory.path),
              let entries = Log.io.catching("list finished outputs", { try FileManager.default.contentsOfDirectory(at: finishedDirectory, includingPropertiesForKeys: [.contentModificationDateKey], options: [.skipsHiddenFiles]) }) else {
            return nil
        }
        let mine = Set(state.withLock { Array($0.outputs.keys) })
        let others = Self.openFinishedTokens.withLock { $0 }.subtracting(mine)
        var found: OpusOutputSealReply?
        var waiting: Set<String> = []
        for receiptURL in Self.newestFirst(entries.filter { $0.pathExtension == "json" }) {
            let token = receiptURL.deletingPathExtension().lastPathComponent
            guard !others.contains(token), found == nil else {
                waiting.insert(token)
                continue
            }
            do {
                let reply = try JSONDecoder().decode(OpusOutputSealReply.self, from: Data(contentsOf: receiptURL))
                if !mine.contains(token) {
                    try adoptFinishedOutput(reply, in: finishedDirectory, receiptURL: receiptURL)
                }
                waiting.insert(token)
                found = reply
            } catch {
                Log.io.dropped("read finished output", error)
                if OpusSharedContainer.isTransientReadUnavailableError(error) {
                    waiting.insert(token)
                }
            }
        }
        for entry in entries {
            let token = String(entry.lastPathComponent.prefix(32))
            if !waiting.contains(token) && !mine.contains(token) && !others.contains(token) {
                try? FileManager.default.removeItem(at: entry)
            }
        }
        return found
    }

    private func adoptFinishedOutput(_ reply: OpusOutputSealReply, in directory: URL, receiptURL: URL) throws {
        let fileURL = directory.appendingPathComponent("\(reply.token)-\(reply.name)", isDirectory: false)
        guard OpusSharedContainer.isURLConfined(fileURL, inside: directory),
              try Self.sha256(of: fileURL) == reply.sha256 else {
            throw OpusFileStoreError.incompleteOutput
        }
        let record = OutputRecord(
            token: reply.token,
            url: fileURL,
            name: reply.name,
            mime: reply.mime,
            receiptURL: receiptURL,
            io: OutputIOState(fd: -1, writtenEnd: reply.size, sealed: true, sha256Hex: reply.sha256)
        )
        _ = Self.openFinishedTokens.withLock { $0.insert(reply.token) }
        state.withLock { $0.outputs[reply.token] = record }
    }

    private static func newestFirst(_ urls: [URL]) -> [URL] {
        let dated = urls.map { url in
            (url: url, saved: Log.io.catching("read finished output date", { try url.resourceValues(forKeys: [.contentModificationDateKey]) })?.contentModificationDate ?? .distantPast)
        }
        return dated.sorted { $0.saved > $1.saved }.map { $0.url }
    }

    private static func sha256(of url: URL) throws -> String {
        let handle = try FileHandle(forReadingFrom: url)
        defer { try? handle.close() }
        var hasher = SHA256()
        while try autoreleasepool(invoking: {
            guard let chunk = try handle.read(upToCount: 1 << 20), !chunk.isEmpty else { return false }
            hasher.update(data: chunk)
            return true
        }) {}
        return hasher.finalize().map { String(format: "%02x", $0) }.joined()
    }

    func forgetFinishedOutput(token: String) {
        guard let receiptURL = state.withLock({ $0.outputs[token]?.receiptURL }) else { return }
        try? FileManager.default.removeItem(at: receiptURL)
    }

    var keepsFinishedOutput: Bool {
        state.withLock { Array($0.outputs.values) }.contains { $0.isKept }
    }

    var hasFinishedOutputWaiting: Bool {
        guard let finishedDirectory,
              FileManager.default.fileExists(atPath: finishedDirectory.path),
              let names = Log.io.catching("list finished output names", { try FileManager.default.contentsOfDirectory(atPath: finishedDirectory.path) }) else {
            return false
        }
        let open = Self.openFinishedTokens.withLock { $0 }
        return names.contains { $0.hasSuffix(".json") && !open.contains(String($0.dropLast(".json".count))) }
    }

    func prepareNamedExportURL(token: String, preferredName: String? = nil) throws -> URL {
        let record = try outputRecord(token: token)
        return try record.io.withLock { ioState in
            try prepareNamedExportURLLocked(record: record, ioState: ioState, token: token, preferredName: preferredName)
        }
    }

    private func prepareNamedExportURLLocked(
        record: OutputRecord,
        ioState: OutputIOState,
        token: String,
        preferredName: String?
    ) throws -> URL {
        guard ioState.sealed, !ioState.released else {
            throw OpusFileStoreError.unknownToken
        }
        let sourceURL = record.url
        let baseName = OpusSharedContainer.sanitizeFileName(preferredName ?? record.name)

        guard let exportSlot = exportSlotURL(for: token) else {
            throw OpusFileStoreError.writeFailed
        }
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
        OpusSharedContainer.applyBackgroundProtection(at: exportSlot)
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
        OpusSharedContainer.applyBackgroundProtection(at: namedURL)
        return namedURL
    }

    func sealedOutputData(token: String) throws -> (data: Data, name: String, mime: String) {
        let record = try outputRecord(token: token)
        let recordURL = record.url
        let recordName = record.name
        let recordMime = record.mime
        return try record.io.withLock { ioState in
            guard ioState.sealed, !ioState.released else {
                throw OpusFileStoreError.unknownToken
            }
            let data = try Data(contentsOf: recordURL)
            return (data, recordName, recordMime)
        }
    }

    func stageSealedOutputFile(token: String, destinationDirectory: URL) throws -> (fileURL: URL, name: String, mime: String) {
        let record = try outputRecord(token: token)
        return try record.io.withLock { ioState in
            try stageSealedOutputFileLocked(record: record, ioState: ioState, destinationDirectory: destinationDirectory)
        }
    }

    private func stageSealedOutputFileLocked(
        record: OutputRecord,
        ioState: OutputIOState,
        destinationDirectory: URL
    ) throws -> (fileURL: URL, name: String, mime: String) {
        guard ioState.sealed, !ioState.released else {
            throw OpusFileStoreError.unknownToken
        }
        let slotDir = destinationDirectory.appendingPathComponent(UUID().uuidString.lowercased(), isDirectory: true)
        try FileManager.default.createDirectory(at: slotDir, withIntermediateDirectories: true)
        OpusSharedContainer.applyBackgroundProtection(at: destinationDirectory)
        OpusSharedContainer.applyBackgroundProtection(at: slotDir)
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
        OpusSharedContainer.applyBackgroundProtection(at: targetURL)
        return (targetURL, record.name, record.mime)
    }

    func cleanUpExportSlot(token: String) {
        let knownToken = state.withLock { $0.outputs[token]?.token }
        guard let knownToken, let exportSlot = exportSlotURL(for: knownToken) else { return }
        try? FileManager.default.removeItem(at: exportSlot)
    }

    func hasPreparedExportSlot(token: String) -> Bool {
        guard let exportSlot = exportSlotURL(for: token) else { return false }
        return FileManager.default.fileExists(atPath: exportSlot.path)
    }

    func releaseOutput(token: String) {
        let removed = state.withLock { $0.outputs.removeValue(forKey: token) }
        guard let removed else { return }
        removed.release()
        if let exportSlot = exportSlotURL(for: removed.token) {
            try? FileManager.default.removeItem(at: exportSlot)
        }
    }

    var unreadImportTokens: [String] {
        state.withLock { Array($0.imports.values) }
            .filter { record in !record.leaseState.withLock { $0.wasRead } }
            .map(\.token)
    }

    func openImports(origin: String) -> [(descriptor: OpusImportedFileDescriptor, url: URL)] {
        state.withLock { Array($0.imports.values) }.map { record in
            (descriptor: OpusImportedFileDescriptor(
                token: record.token,
                name: record.name,
                mime: record.mime,
                size: record.size,
                lastModified: record.lastModified,
                nativeUrl: "\(origin)/imports/\(record.token)/media",
                operationId: 0,
                ignored: 0
            ), url: record.url)
        }
    }

    @discardableResult
    func releaseAllImports() -> Int {
        let snapshot: (totalCount: Int, idleImports: [ImportRecord]) = state.withLock { current in
            let activeImports = Array(current.imports.values)
            current.imports.removeAll()
            current.artworks.removeAll()
            let idle = Self.markImportsReleasedLocked(activeImports)
            return (activeImports.count, idle)
        }

        for item in snapshot.idleImports {
            item.closeAndCleanUp()
        }
        return snapshot.totalCount
    }

    @discardableResult
    func abortUnsealedOutputs() -> Int {
        let candidates = state.withLock { Array($0.outputs.values) }

        var unsealedRecords: [OutputRecord] = []
        for record in candidates {
            let recordURL = record.url
            let shouldAbort = record.io.withLock { ioState in
                guard !ioState.sealed && !ioState.released else { return false }
                ioState.released = true
                ioState.closeDescriptorIfOpen()
                try? FileManager.default.removeItem(at: recordURL)
                return true
            }
            if shouldAbort {
                unsealedRecords.append(record)
            }
        }
        if !unsealedRecords.isEmpty {
            state.withLock { current in
                for record in unsealedRecords {
                    current.outputs.removeValue(forKey: record.token)
                }
            }
        }

        for record in unsealedRecords {
            if let exportSlot = exportSlotURL(for: record.token) {
                try? FileManager.default.removeItem(at: exportSlot)
            }
        }
        return unsealedRecords.count
    }

    @discardableResult
    func releaseAllOutputs() -> Int {
        let activeOutputs: [OutputRecord] = state.withLock { current in
            let all = Array(current.outputs.values)
            current.outputs.removeAll()
            return all
        }

        for record in activeOutputs {
            record.release()
            if let exportSlot = exportSlotURL(for: record.token) {
                try? FileManager.default.removeItem(at: exportSlot)
            }
        }
        return activeOutputs.count
    }

    func registerArtwork(data: Data, mime: String, origin: String) -> (token: String, url: String) {
        let token = Self.randomTokenHex()
        state.withLock { current in
            current.artworks.removeAll()
            current.artworks[token] = (data, mime)
        }
        return (token, "\(origin)/artwork/\(token)")
    }

    func peekArtwork(token: String) -> (data: Data, mime: String)? {
        state.withLock { $0.artworks[token] }
    }

    func takeArtwork(token: String) -> (data: Data, mime: String)? {
        state.withLock { $0.artworks.removeValue(forKey: token) }
    }

    var activeArtworkCount: Int {
        state.withLock { $0.artworks.count }
    }

    var activeImportCount: Int {
        state.withLock { $0.imports.count }
    }

    func wasImportRead(token: String) -> Bool {
        guard let record = state.withLock({ $0.imports[token] }) else { return false }
        return record.leaseState.withLock { $0.wasRead }
    }

    var holdsUnreadImport: Bool {
        let records = state.withLock { Array($0.imports.values) }
        return records.contains { record in !record.leaseState.withLock { $0.wasRead } }
    }

    var sealedOutputCount: Int {
        let records = state.withLock { Array($0.outputs.values) }
        var count = 0
        for record in records {
            let isSealed = record.io.withLock { $0.sealed && !$0.released }
            if isSealed {
                count += 1
            }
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
        state.withLock { $0.pauseHook = hook }
    }

    private func pause(_ point: OpusFileStorePausePoint, _ token: String) {
        let hook = state.withLock { $0.pauseHook }
        hook?(point, token)
    }

    private func outputRecord(token: String) throws -> OutputRecord {
        guard let record = state.withLock({ $0.outputs[token] }) else {
            throw OpusFileStoreError.unknownToken
        }
        return record
    }

    private static func markImportsReleasedLocked(_ records: [ImportRecord]) -> [ImportRecord] {
        var idleImports: [ImportRecord] = []
        for item in records {
            let isIdle = item.leaseState.withLock { lease in
                lease.released = true
                return lease.leases == 0
            }
            if isIdle {
                idleImports.append(item)
            }
        }
        return idleImports
    }

    private func exportSlotURL(for token: String) -> URL? {
        let exportsDir = workspaceURL.appendingPathComponent("Exports", isDirectory: true)
        let exportSlot = exportsDir.appendingPathComponent(token, isDirectory: true)
        guard OpusSharedContainer.isURLConfined(exportSlot, inside: exportsDir) else { return nil }
        return exportSlot
    }

    private static func randomTokenHex() -> String {
        var bytes = [UInt8](repeating: 0, count: 16)
        if SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) != errSecSuccess {
            var rng = SystemRandomNumberGenerator()
            for index in bytes.indices {
                bytes[index] = UInt8.random(in: .min ... .max, using: &rng)
            }
        }
        return bytes.map { String(format: "%02x", $0) }.joined()
    }
}
