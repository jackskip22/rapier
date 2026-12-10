// SPDX-License-Identifier: MIT
// App Group staging inbox shared between `JPEGXLShareExtension` (`app.jpegxl.share`) and `JPEGXL` (`app.jpegxl`).
// Shared batches stage inside a hidden `.batch-<uuid>` folder with `manifest.json` and publish with one `FileManager.moveItem`.
import Foundation
import os
import UniformTypeIdentifiers

public final class JXLContinuationGate<Value: Sendable, Failure: Error>: @unchecked Sendable {
    private let lock: OSAllocatedUnfairLock<CheckedContinuation<Value, Failure>?>
    private let onAbandoned: @Sendable (CheckedContinuation<Value, Failure>) -> Void

    public init(
        _ continuation: CheckedContinuation<Value, Failure>,
        onAbandoned: @escaping @Sendable (CheckedContinuation<Value, Failure>) -> Void
    ) {
        self.lock = OSAllocatedUnfairLock(initialState: continuation)
        self.onAbandoned = onAbandoned
    }

    deinit {
        if let remaining = lock.withLock({ slot -> CheckedContinuation<Value, Failure>? in
            defer { slot = nil }
            return slot
        }) {
            onAbandoned(remaining)
        }
    }

    @discardableResult
    public func resume(returning value: Value) -> Bool {
        guard let target = lock.withLock({ slot -> CheckedContinuation<Value, Failure>? in
            defer { slot = nil }
            return slot
        }) else { return false }
        target.resume(returning: value)
        return true
    }

    @discardableResult
    public func resume(throwing error: Failure) -> Bool {
        guard let target = lock.withLock({ slot -> CheckedContinuation<Value, Failure>? in
            defer { slot = nil }
            return slot
        }) else { return false }
        target.resume(throwing: error)
        return true
    }
}

public final class JXLCancelHandleSlot<Handle>: @unchecked Sendable {
    private let lock = NSLock()
    private var handle: Handle?
    private var canceled = false
    private let cancelAction: (Handle) -> Void

    public init(cancelAction: @escaping (Handle) -> Void) {
        self.cancelAction = cancelAction
    }

    public func install(_ newHandle: Handle) {
        lock.lock()
        let immediate = canceled
        if !immediate { handle = newHandle }
        lock.unlock()
        if immediate { cancelAction(newHandle) }
    }

    public func cancel() {
        lock.lock()
        let existing = canceled ? nil : handle
        canceled = true
        handle = nil
        lock.unlock()
        if let existing { cancelAction(existing) }
    }
}

public struct JXLSharedQueueItem: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let batchID: String
    public let originalFilename: String
    public let storedFilename: String
    public let typeIdentifier: String
    public let byteCount: Int
    public let sha256: String
}

public struct JXLSharedBatch: Codable, Equatable, Sendable, Identifiable {
    public let id: String
    public let items: [JXLSharedQueueItem]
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
        if let custom { return custom(url) }

        var probe = url.standardizedFileURL
        while !FileManager.default.fileExists(atPath: probe.path) && probe.path != "/" {
            let parent = probe.deletingLastPathComponent()
            if parent.path == probe.path { break }
            probe = parent
        }
        guard let values = try? probe.resourceValues(forKeys: [
            .volumeAvailableCapacityForImportantUsageKey,
            .volumeAvailableCapacityKey,
        ]) else { return nil }
        if let important = values.volumeAvailableCapacityForImportantUsage, important > 0 { return important }
        return values.volumeAvailableCapacity.map(Int64.init)
    }

    public static func ensureAvailable(requiredBytes: Int64, at url: URL) throws {
        providerLock.lock()
        let reserve = customSafetyReserveBytes ?? (customCapacityProvider != nil ? 0 : defaultSafetyReserveBytes)
        providerLock.unlock()
        if let available = availableCapacity(at: url), available < max(0, requiredBytes) + reserve {
            throw JXLError(code: outOfSpaceCode, message: outOfSpaceMessage)
        }
    }

    public static func isOutOfSpaceError(_ error: Error) -> Bool {
        if let jxl = error as? JXLError, jxl.code == outOfSpaceCode { return true }
        var current: NSError? = error as NSError
        var depth = 0
        while let ns = current, depth < 8 {
            if ns.domain == NSCocoaErrorDomain && ns.code == NSFileWriteOutOfSpaceError { return true }
            if ns.domain == NSPOSIXErrorDomain && (
                ns.code == Int(POSIXError.ENOSPC.rawValue) || ns.code == Int(POSIXError.EDQUOT.rawValue)
            ) { return true }
            current = ns.userInfo[NSUnderlyingErrorKey] as? NSError
            depth += 1
        }
        return false
    }

    public static func normalizeWriteError(_ error: Error) -> Error {
        if let jxl = error as? JXLError { return jxl }
        return isOutOfSpaceError(error) ? JXLError(code: outOfSpaceCode, message: outOfSpaceMessage) : error
    }
}

public final class JXLSharedContainer: @unchecked Sendable {
    public static let appGroupIdentifier = "group.app.jpegxl"
    public static let maximumBatchItems = 500
    public static let handoffURL = URL(string: "jpegxl://shared-queue") ?? URL(fileURLWithPath: "/")
    public static let defaultMaxAttachmentBytes: Int = 512 * 1_048_576
    private static let limitLock = NSLock()
    private static var customMaxAttachmentBytes: Int?

    public static func setMaxAttachmentBytesForTesting(_ limit: Int?) {
        limitLock.lock()
        customMaxAttachmentBytes = limit
        limitLock.unlock()
    }

    public static var currentMaxAttachmentBytes: Int {
        limitLock.lock()
        defer { limitLock.unlock() }
        return customMaxAttachmentBytes ?? defaultMaxAttachmentBytes
    }

    public static let shared = JXLSharedContainer()
    private let rootDirectory: URL

    public final class StagingBatch: @unchecked Sendable {
        public let id = UUID().uuidString.lowercased()
        private let root: URL
        private let stagingURL: URL
        private let publishedURL: URL
        private let state = OSAllocatedUnfairLock(initialState: (closed: false, items: [JXLSharedQueueItem]()))

        fileprivate init(root: URL) {
            self.root = root
            self.stagingURL = root.appendingPathComponent(".batch-\(id)", isDirectory: true)
            self.publishedURL = root.appendingPathComponent("batch-\(id)", isDirectory: true)
        }

        @discardableResult
        public func addFile(from sourceURL: URL, preferredFilename: String? = nil, typeIdentifier: String? = nil) throws -> JXLSharedQueueItem {
            let count = try state.withLock { s -> Int in
                if s.closed { throw CancellationError() }
                return s.items.count
            }
            if count >= JXLSharedContainer.maximumBatchItems {
                throw JXLError(code: "JXL_LIMIT", message: "Too many photos in one share batch.")
            }

            let accessed = sourceURL.startAccessingSecurityScopedResource()
            defer { if accessed { sourceURL.stopAccessingSecurityScopedResource() } }

            let rawName = preferredFilename ?? sourceURL.lastPathComponent
            let cleanName = JXLSharedContainer.sanitizeFilename(rawName.isEmpty ? "Image.jpg" : rawName)
            let maxBytes = JXLSharedContainer.currentMaxAttachmentBytes
            let limitError = JXLError(
                code: "JXL_LIMIT",
                message: "'\(cleanName)' is too large for the Share sheet. Open JPEG XL and import it from Files."
            )
            let knownSize = try? sourceURL.resourceValues(forKeys: [.fileSizeKey]).fileSize
            if let knownSize, knownSize > maxBytes { throw limitError }

            try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(knownSize ?? 0) + 4_096, at: root)
            let itemID = UUID().uuidString.lowercased()
            let storedName = "\(itemID)-\(cleanName)"
            let destURL = stagingURL.appendingPathComponent(storedName, isDirectory: false)
            do {
                try FileManager.default.createDirectory(at: stagingURL, withIntermediateDirectories: true)
                try FileManager.default.copyItem(at: sourceURL, to: destURL)
            } catch {
                try? FileManager.default.removeItem(at: destURL)
                throw JXLDiskSpace.normalizeWriteError(error)
            }

            let byteCount = (try? destURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            if byteCount > maxBytes {
                try? FileManager.default.removeItem(at: destURL)
                throw limitError
            }
            guard byteCount > 0 else {
                try? FileManager.default.removeItem(at: destURL)
                throw JXLError(code: "JXL_INPUT", message: "'\(cleanName)' is empty.")
            }
            guard JXLSignature.hasRecognizedImageHeader(at: destURL) else {
                try? FileManager.default.removeItem(at: destURL)
                throw JXLError(code: "JXL_INPUT", message: "'\(cleanName)' is not a supported image.")
            }
            let digest: String
            do {
                digest = try JXLDigest.sha256Hex(fileAt: destURL)
            } catch {
                try? FileManager.default.removeItem(at: destURL)
                throw JXLDiskSpace.normalizeWriteError(error)
            }

            let uti = (typeIdentifier?.isEmpty == false ? typeIdentifier : nil)
                ?? UTType(filenameExtension: (cleanName as NSString).pathExtension)?.identifier
                ?? UTType.image.identifier
            let item = JXLSharedQueueItem(
                id: itemID, batchID: id, originalFilename: cleanName, storedFilename: storedName,
                typeIdentifier: uti, byteCount: byteCount, sha256: digest
            )
            let closed = state.withLock { s -> Bool in
                if s.closed { return true }
                s.items.append(item)
                return false
            }
            if closed {
                try? FileManager.default.removeItem(at: stagingURL)
                throw CancellationError()
            }
            return item
        }

        @discardableResult
        public func publish() throws -> JXLSharedBatch {
            let items = try state.withLock { s -> [JXLSharedQueueItem] in
                if s.closed { throw CancellationError() }
                s.closed = true
                return s.items
            }
            guard !items.isEmpty else {
                try? FileManager.default.removeItem(at: stagingURL)
                return JXLSharedBatch(id: id, items: [])
            }
            let batch = JXLSharedBatch(id: id, items: items)
            do {
                try JSONEncoder().encode(batch).write(to: stagingURL.appendingPathComponent("manifest.json"), options: .atomic)
                try FileManager.default.moveItem(at: stagingURL, to: publishedURL)
                return batch
            } catch {
                try? FileManager.default.removeItem(at: stagingURL)
                throw JXLDiskSpace.normalizeWriteError(error)
            }
        }

        public func discard() {
            state.withLock { s in
                s.closed = true
                s.items.removeAll()
            }
            try? FileManager.default.removeItem(at: stagingURL)
        }
    }

    public init(overrideRootDirectory: URL? = nil) {
        if let overrideRootDirectory {
            self.rootDirectory = overrideRootDirectory
        } else if let groupURL = FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: Self.appGroupIdentifier) {
            self.rootDirectory = groupURL.appendingPathComponent("SharedQueue", isDirectory: true)
        } else {
            let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.rootDirectory = base.appendingPathComponent("app.jpegxl.shared-queue", isDirectory: true)
        }
        try? FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
    }

    public var queueDirectory: URL { rootDirectory }
    public var filesDirectory: URL { rootDirectory.appendingPathComponent("files", isDirectory: true) }
    public func beginBatch() -> StagingBatch { StagingBatch(root: rootDirectory) }

    @discardableResult
    public func stageFile(from sourceURL: URL, preferredFilename: String? = nil, typeIdentifier: String? = nil) throws -> JXLSharedQueueItem {
        let batch = beginBatch()
        do {
            let item = try batch.addFile(from: sourceURL, preferredFilename: preferredFilename, typeIdentifier: typeIdentifier)
            _ = try batch.publish()
            return item
        } catch {
            batch.discard()
            throw error
        }
    }

    public func adoptedURL(for item: JXLSharedQueueItem) -> URL {
        filesDirectory.appendingPathComponent(item.storedFilename, isDirectory: false)
    }

    public func resolvedURL(for item: JXLSharedQueueItem) -> URL {
        let adopted = adoptedURL(for: item)
        if FileManager.default.fileExists(atPath: adopted.path) { return adopted }
        return rootDirectory.appendingPathComponent("batch-\(item.batchID)/\(item.storedFilename)", isDirectory: false)
    }

    public func adoptFile(for item: JXLSharedQueueItem) throws -> URL {
        try FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
        let src = rootDirectory.appendingPathComponent("batch-\(item.batchID)/\(item.storedFilename)", isDirectory: false)
        let dst = adoptedURL(for: item)
        if FileManager.default.fileExists(atPath: dst.path) {
            if !FileManager.default.fileExists(atPath: src.path) { return dst }
            try? FileManager.default.removeItem(at: dst)
        }
        if (try? FileManager.default.linkItem(at: src, to: dst)) == nil {
            try FileManager.default.copyItem(at: src, to: dst)
        }
        return dst
    }

    public func removeBatch(id: String) {
        try? FileManager.default.removeItem(at: rootDirectory.appendingPathComponent("batch-\(id)", isDirectory: true))
    }

    public func pendingBatches() -> [JXLSharedBatch] {
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: rootDirectory, includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles]
        ) else { return [] }
        let dirs = entries.filter { $0.lastPathComponent.hasPrefix("batch-") }.sorted { lhs, rhs in
            let ld = (try? lhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            let rd = (try? rhs.resourceValues(forKeys: [.creationDateKey]).creationDate) ?? .distantPast
            return ld != rd ? ld < rd : lhs.lastPathComponent < rhs.lastPathComponent
        }
        var batches: [JXLSharedBatch] = []
        let decoder = JSONDecoder()
        for dir in dirs {
            let expectedID = String(dir.lastPathComponent.dropFirst("batch-".count))
            guard let data = try? Data(contentsOf: dir.appendingPathComponent("manifest.json")),
                  let batch = try? decoder.decode(JXLSharedBatch.self, from: data),
                  batch.id == expectedID,
                  !batch.items.isEmpty,
                  batch.items.count <= Self.maximumBatchItems,
                  Set(batch.items.map(\.storedFilename)).count == batch.items.count,
                  batch.items.allSatisfy({
                      $0.batchID == expectedID
                      && URL(fileURLWithPath: $0.storedFilename).lastPathComponent == $0.storedFilename
                      && FileManager.default.fileExists(atPath: dir.appendingPathComponent($0.storedFilename).path)
                  }) else {
                try? FileManager.default.removeItem(at: dir)
                continue
            }
            batches.append(batch)
        }
        return batches
    }

    public func pendingItems() -> [JXLSharedQueueItem] { pendingBatches().flatMap(\.items) }

    @discardableResult
    public func pruneOrphanedFiles(
        referencedPaths: Set<String> = [],
        olderThan ageSeconds: TimeInterval = 3600,
        now: Date = Date()
    ) -> Int {
        func isExpired(_ url: URL) -> Bool {
            let v = try? url.resourceValues(forKeys: [.contentModificationDateKey, .creationDateKey])
            guard let stamp = v?.contentModificationDate ?? v?.creationDate else { return true }
            return now.timeIntervalSince(stamp) >= ageSeconds
        }
        var removed = 0
        for entry in (try? FileManager.default.contentsOfDirectory(
            at: rootDirectory, includingPropertiesForKeys: [.contentModificationDateKey, .creationDateKey], options: []
        )) ?? [] where entry.lastPathComponent.hasPrefix(".batch-") && isExpired(entry) {
            if (try? FileManager.default.removeItem(at: entry)) != nil { removed += 1 }
        }
        let referenced = Set(referencedPaths.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().standardizedFileURL.path })
        for entry in (try? FileManager.default.contentsOfDirectory(
            at: filesDirectory, includingPropertiesForKeys: [.contentModificationDateKey, .creationDateKey], options: [.skipsHiddenFiles]
        )) ?? [] where !referenced.contains(entry.resolvingSymlinksInPath().standardizedFileURL.path) && isExpired(entry) {
            if (try? FileManager.default.removeItem(at: entry)) != nil { removed += 1 }
        }
        return removed
    }

    public static func sanitizeFilename(_ raw: String) -> String {
        let cleaned = (raw as NSString).lastPathComponent
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "..", with: "_")
        return cleaned.isEmpty ? "Image" : String(cleaned.prefix(180))
    }
}

public enum JXLContainerPathRebaser {
    public static func rebasePath(
        _ storedPath: String,
        storageDirectory: URL? = nil,
        sharedContainerRoot: URL? = nil
    ) -> String {
        guard !storedPath.isEmpty, !FileManager.default.fileExists(atPath: storedPath) else { return storedPath }
        let normalized = (storedPath as NSString).standardizingPath

        func relocate(in root: URL?, defaultMarkers: [String]) -> String? {
            guard let root else { return nil }
            var markers = defaultMarkers
            let name = root.lastPathComponent
            if !name.isEmpty && !markers.contains("/\(name)/") { markers.insert("/\(name)/", at: 0) }
            for marker in markers {
                if let range = normalized.range(of: marker, options: .backwards) {
                    let candidate = root.appendingPathComponent(String(normalized[range.upperBound...])).path
                    if FileManager.default.fileExists(atPath: candidate) { return candidate }
                }
            }
            return nil
        }

        if let hit = relocate(in: storageDirectory, defaultMarkers: ["/app.jpegxl.queue/", "/app.jpegxl.auto/"]) { return hit }
        if let hit = relocate(in: sharedContainerRoot, defaultMarkers: ["/SharedQueue/", "/app.jpegxl.shared-queue/"]) { return hit }
        if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first,
           let hit = relocate(in: appSupport, defaultMarkers: ["/Library/Application Support/"]) { return hit }
        if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
           let hit = relocate(in: docs, defaultMarkers: ["/Documents/"]) { return hit }
        return storedPath
    }
}
