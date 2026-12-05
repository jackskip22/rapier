// SPDX-License-Identifier: MIT
// Memory-safe App Group staging queue shared between `JPEGXLShareExtension` (`app.jpegxl.share`)
// and `JPEGXL` (`app.jpegxl`). Streams attachments directly on disk in 64 KB chunks so the
// Share Extension stays well under iOS's ~120 MB extension Jetsam limit even on 48 MP ProRAW batches.
import Foundation
import UniformTypeIdentifiers

public struct JXLSharedQueueItem: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let originalFilename: String
    public let stagedRelativePath: String
    public let typeIdentifier: String
    public let byteCount: Int
    public let sha256: String
    public let queuedAt: Date
    public var claimOwner: String?

    public init(
        id: String = UUID().uuidString.lowercased(),
        originalFilename: String,
        stagedRelativePath: String,
        typeIdentifier: String,
        byteCount: Int,
        sha256: String,
        queuedAt: Date = Date(),
        claimOwner: String? = nil
    ) {
        self.id = id
        self.originalFilename = originalFilename
        self.stagedRelativePath = stagedRelativePath
        self.typeIdentifier = typeIdentifier
        self.byteCount = byteCount
        self.sha256 = sha256
        self.queuedAt = queuedAt
        self.claimOwner = claimOwner
    }

    private enum CodingKeys: String, CodingKey {
        case id
        case originalFilename
        case stagedRelativePath
        case typeIdentifier
        case byteCount
        case sha256
        case queuedAt
        case claimOwner
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        self.id = try c.decode(String.self, forKey: .id)
        self.originalFilename = try c.decode(String.self, forKey: .originalFilename)
        self.stagedRelativePath = try c.decode(String.self, forKey: .stagedRelativePath)
        self.typeIdentifier = try c.decode(String.self, forKey: .typeIdentifier)
        self.byteCount = try c.decode(Int.self, forKey: .byteCount)
        self.sha256 = try c.decode(String.self, forKey: .sha256)
        self.queuedAt = try c.decode(Date.self, forKey: .queuedAt)
        self.claimOwner = try c.decodeIfPresent(String.self, forKey: .claimOwner)
    }
}

public enum JXLDiskSpace {
    public static let outOfSpaceCode = "JXL_DISK_FULL"
    public static let outOfSpaceMessage = "Not enough storage space to finish saving. Free up space and try again."
    public static let defaultSafetyReserveBytes: Int64 = 4 * 1_048_576

    private static let providerLock = NSLock()
    private static var customCapacityProvider: ((URL) -> Int64?)?
    private static var customSafetyReserveBytes: Int64?

    public static func setAvailableCapacityProviderForTesting(
        _ provider: ((URL) -> Int64?)?,
        safetyReserveBytes: Int64? = nil
    ) {
        providerLock.lock()
        customCapacityProvider = provider
        customSafetyReserveBytes = safetyReserveBytes
        providerLock.unlock()
    }

    public static func availableCapacity(at url: URL) -> Int64? {
        providerLock.lock()
        let custom = customCapacityProvider
        providerLock.unlock()
        if let custom {
            return custom(url)
        }

        var probe = url.standardizedFileURL
        while !FileManager.default.fileExists(atPath: probe.path) && probe.path != "/" {
            let parent = probe.deletingLastPathComponent()
            if parent.path == probe.path { break }
            probe = parent
        }
        guard let values = try? probe.resourceValues(forKeys: [
            .volumeAvailableCapacityForImportantUsageKey,
            .volumeAvailableCapacityKey,
        ]) else {
            return nil
        }
        if let important = values.volumeAvailableCapacityForImportantUsage, important > 0 {
            return important
        }
        if let basic = values.volumeAvailableCapacity {
            return Int64(basic)
        }
        return nil
    }

    public static func ensureAvailable(requiredBytes: Int64, at url: URL) throws {
        let needed = max(0, requiredBytes)
        providerLock.lock()
        let hasCustom = customCapacityProvider != nil
        let customReserve = customSafetyReserveBytes
        providerLock.unlock()

        guard let available = availableCapacity(at: url) else { return }
        let reserve = customReserve ?? (hasCustom ? 0 : defaultSafetyReserveBytes)
        if available < needed + reserve {
            throw JXLError(code: outOfSpaceCode, message: outOfSpaceMessage)
        }
    }

    public static func isOutOfSpaceError(_ error: Error) -> Bool {
        if let jxl = error as? JXLError, jxl.code == outOfSpaceCode {
            return true
        }
        var current: NSError? = error as NSError
        var depth = 0
        while let ns = current, depth < 8 {
            if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError {
                return true
            }
            if ns.domain == NSPOSIXErrorDomain && (
                ns.code == Int(POSIXError.ENOSPC.rawValue) || ns.code == Int(POSIXError.EDQUOT.rawValue)
            ) {
                return true
            }
            current = ns.userInfo[NSUnderlyingErrorKey] as? NSError
            depth += 1
        }
        return false
    }

    public static func normalizeWriteError(_ error: Error) -> Error {
        if let jxl = error as? JXLError {
            return jxl
        }
        if isOutOfSpaceError(error) {
            return JXLError(code: outOfSpaceCode, message: outOfSpaceMessage)
        }
        return error
    }
}

public final class JXLSharedContainer: @unchecked Sendable {
    public static let appGroupIdentifier = "group.app.jpegxl"
    public static let handoffURL = URL(string: "jpegxl://shared-queue")!

    public static let shared = JXLSharedContainer()

    private let rootDirectory: URL
    private let lock = NSLock()

    public init(overrideRootDirectory: URL? = nil) {
        if let overrideRootDirectory {
            self.rootDirectory = overrideRootDirectory
        } else if let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier) {
            self.rootDirectory = groupURL.appendingPathComponent("SharedQueue", isDirectory: true)
        } else {
            let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.rootDirectory = appSupport.appendingPathComponent("app.jpegxl.shared-queue", isDirectory: true)
        }
        try? FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
    }

    public var queueDirectory: URL { rootDirectory }

    public var filesDirectory: URL {
        rootDirectory.appendingPathComponent("files", isDirectory: true)
    }

    private var manifestURL: URL {
        rootDirectory.appendingPathComponent("pending-items.json", isDirectory: false)
    }

    /// Streams `sourceURL` to the shared queue folder without loading the whole file into memory.
    @discardableResult
    public func stageFile(from sourceURL: URL, preferredFilename: String? = nil, typeIdentifier: String? = nil) throws -> JXLSharedQueueItem {
        do {
            try FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        let sourceSize = Int64((try? sourceURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0)
        try JXLDiskSpace.ensureAvailable(requiredBytes: sourceSize + 4_096, at: filesDirectory)

        let id = UUID().uuidString.lowercased()
        let rawName = preferredFilename ?? sourceURL.lastPathComponent
        let cleanName = Self.sanitizeFilename(rawName.isEmpty ? "Image.jpg" : rawName)
        let relativeName = "\(id)-\(cleanName)"
        let destinationURL = filesDirectory.appendingPathComponent(relativeName, isDirectory: false)

        let (byteCount, digest) = try Self.streamCopyAndHash(from: sourceURL, to: destinationURL)
        guard byteCount > 0 else {
            try? FileManager.default.removeItem(at: destinationURL)
            throw JXLError(code: "JXL_INPUT", message: "Shared image file '\(cleanName)' is empty.")
        }

        let resolvedType: String
        if let typeIdentifier, !typeIdentifier.isEmpty {
            resolvedType = typeIdentifier
        } else if let extType = UTType(filenameExtension: (cleanName as NSString).pathExtension) {
            resolvedType = extType.identifier
        } else {
            resolvedType = UTType.image.identifier
        }

        let item = JXLSharedQueueItem(
            id: id,
            originalFilename: cleanName,
            stagedRelativePath: "files/\(relativeName)",
            typeIdentifier: resolvedType,
            byteCount: byteCount,
            sha256: digest
        )

        do {
            try withCoordinatedManifest { items in
                items.append(item)
            }
        } catch {
            try? FileManager.default.removeItem(at: destinationURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        return item
    }

    public func resolvedURL(for item: JXLSharedQueueItem) -> URL {
        rootDirectory.appendingPathComponent(item.stagedRelativePath, isDirectory: false)
    }

    public func pendingItems() -> [JXLSharedQueueItem] {
        (try? readManifest()) ?? []
    }

    /// Recoverably claims pending items in the manifest without removing them until `acknowledgeClaimedItems`
    /// runs after the host queue has durably written its own state. Any item left claimed by a prior interrupted
    /// owner is automatically reclaimed on the next launch.
    public func claimPendingItems(owner: String = UUID().uuidString.lowercased()) throws -> [JXLSharedQueueItem] {
        var claimed: [JXLSharedQueueItem] = []
        try withCoordinatedManifest { items in
            for idx in items.indices where items[idx].claimOwner != owner {
                items[idx].claimOwner = owner
                claimed.append(items[idx])
            }
        }
        return claimed
    }

    /// Removes claimed items from `pending-items.json` only after the caller has durably persisted them.
    public func acknowledgeClaimedItems(ids: Set<String>, owner: String? = nil) throws {
        guard !ids.isEmpty else { return }
        try withCoordinatedManifest { items in
            items.removeAll { item in
                guard ids.contains(item.id) else { return false }
                guard let owner else { return true }
                return item.claimOwner == nil || item.claimOwner == owner
            }
        }
    }

    /// Releases an in-flight claim when app-state persistence fails so a subsequent retry can reclaim immediately.
    public func releaseClaimedItems(ids: Set<String>, owner: String? = nil) {
        guard !ids.isEmpty else { return }
        try? withCoordinatedManifest { items in
            for idx in items.indices where ids.contains(items[idx].id) {
                if owner == nil || items[idx].claimOwner == owner {
                    items[idx].claimOwner = nil
                }
            }
        }
    }

    public func removeStagedFile(for item: JXLSharedQueueItem) {
        try? FileManager.default.removeItem(at: resolvedURL(for: item))
    }

    public static func sanitizeFilename(_ raw: String) -> String {
        let trimmed = (raw as NSString).lastPathComponent.trimmingCharacters(in: .whitespacesAndNewlines)
        let cleaned = trimmed
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "..", with: "_")
        return cleaned.isEmpty ? "Image" : String(cleaned.prefix(180))
    }

    // MARK: - Private Helpers

    private static func streamCopyAndHash(from sourceURL: URL, to destinationURL: URL) throws -> (Int, String) {
        if FileManager.default.fileExists(atPath: destinationURL.path) {
            try FileManager.default.removeItem(at: destinationURL)
        }
        guard let input = InputStream(url: sourceURL) else {
            throw JXLError(code: "JXL_IO", message: "Could not open source file for reading.")
        }
        guard let output = OutputStream(url: destinationURL, append: false) else {
            throw JXLError(code: "JXL_IO", message: "Could not create staged queue file.")
        }
        input.open()
        output.open()
        var succeeded = false
        defer {
            input.close()
            output.close()
            if !succeeded {
                try? FileManager.default.removeItem(at: destinationURL)
            }
        }

        do {
            var buffer = [UInt8](repeating: 0, count: 65_536)
            var totalBytes = 0
            while input.hasBytesAvailable {
                let readCount = input.read(&buffer, maxLength: buffer.count)
                if readCount < 0 {
                    throw input.streamError ?? JXLError(code: "JXL_IO", message: "Failed while reading shared attachment.")
                }
                if readCount == 0 { break }
                var writtenOffset = 0
                while writtenOffset < readCount {
                    let wrote = buffer.withUnsafeBytes { rawPtr -> Int in
                        guard let base = rawPtr.baseAddress?.assumingMemoryBound(to: UInt8.self) else { return -1 }
                        return output.write(base.advanced(by: writtenOffset), maxLength: readCount - writtenOffset)
                    }
                    if wrote <= 0 {
                        let writeErr = output.streamError ?? JXLError(code: "JXL_IO", message: "Failed while writing staged file.")
                        throw JXLDiskSpace.normalizeWriteError(writeErr)
                    }
                    writtenOffset += wrote
                }
                totalBytes += readCount
            }
            output.close()
            let digest = try JXLDigest.sha256Hex(fileAt: destinationURL)
            succeeded = true
            return (totalBytes, digest)
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    private func readManifest() throws -> [JXLSharedQueueItem] {
        lock.lock()
        defer { lock.unlock() }
        var coordinatorError: NSError?
        var result: [JXLSharedQueueItem] = []
        var thrownError: Error?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(readingItemAt: manifestURL, options: .withoutChanges, error: &coordinatorError) { url in
            guard FileManager.default.fileExists(atPath: url.path) else { return }
            do {
                let data = try Data(contentsOf: url)
                guard !data.isEmpty else { return }
                let decoder = JSONDecoder()
                decoder.dateDecodingStrategy = .iso8601
                result = try decoder.decode([JXLSharedQueueItem].self, from: data)
            } catch {
                thrownError = error
            }
        }
        if let coordinatorError { throw coordinatorError }
        if let thrownError { throw thrownError }
        return result
    }

    private func withCoordinatedManifest(_ mutate: (inout [JXLSharedQueueItem]) throws -> Void) throws {
        lock.lock()
        defer { lock.unlock() }
        try FileManager.default.createDirectory(at: rootDirectory, withIntermediateDirectories: true)
        var coordinatorError: NSError?
        var thrownError: Error?
        let coordinator = NSFileCoordinator(filePresenter: nil)
        coordinator.coordinate(writingItemAt: manifestURL, options: .forReplacing, error: &coordinatorError) { url in
            do {
                let decoder = JSONDecoder()
                decoder.dateDecodingStrategy = .iso8601
                var current: [JXLSharedQueueItem] = []
                if FileManager.default.fileExists(atPath: url.path) {
                    let data = try Data(contentsOf: url)
                    if !data.isEmpty {
                        current = try decoder.decode([JXLSharedQueueItem].self, from: data)
                    }
                }
                try mutate(&current)
                let encoder = JSONEncoder()
                encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
                encoder.dateEncodingStrategy = .iso8601
                let encoded = try encoder.encode(current)
                try encoded.write(to: url, options: .atomic)
            } catch {
                thrownError = error
            }
        }
        if let coordinatorError { throw JXLDiskSpace.normalizeWriteError(coordinatorError) }
        if let thrownError { throw JXLDiskSpace.normalizeWriteError(thrownError) }
    }
}
