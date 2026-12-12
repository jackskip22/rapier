// SPDX-License-Identifier: MIT
// App Group staging inbox shared between `JPEGXLShareExtension` (`app.jpegxl.share`) and `JPEGXL` (`app.jpegxl`).
// Shared batches stage inside a hidden `.batch-<uuid>` folder with `manifest.json` and publish with one `FileManager.moveItem`.
import Foundation
import os
import UIKit
import UniformTypeIdentifiers

public enum JXLActiveSessionProtector {
    private static let registry = OSAllocatedUnfairLock<[UUID: Set<String>]>(initialState: [:])

    public static func setProtectedPaths(_ paths: Set<String>, forOwner ownerID: UUID) {
        let cleaned = Set(paths.filter { !$0.isEmpty })
        registry.withLock { map in
            if cleaned.isEmpty {
                map.removeValue(forKey: ownerID)
            } else {
                map[ownerID] = cleaned
            }
        }
    }

    public static func clearOwner(_ ownerID: UUID) {
        _ = registry.withLock { $0.removeValue(forKey: ownerID) }
    }

    public static func allProtectedPaths() -> Set<String> {
        registry.withLock { map in
            var out = Set<String>()
            for paths in map.values {
                out.formUnion(paths)
            }
            return out
        }
    }
}

public final class JXLSecurityScopeLease: @unchecked Sendable {
    private let keys: [String]
    private let released = OSAllocatedUnfairLock(initialState: false)

    fileprivate init(keys: [String]) {
        self.keys = keys
    }

    deinit {
        release()
    }

    public func release() {
        let shouldRelease = released.withLock { done -> Bool in
            if done { return false }
            done = true
            return true
        }
        if shouldRelease && !keys.isEmpty {
            JXLSecurityScopeGate.releaseKeys(keys)
        }
    }
}

public enum JXLSecurityScopeGate {
    private struct GateState {
        var activeCounts: [String: (url: URL, count: Int)] = [:]
        var startHook: (@Sendable (URL) -> Bool)?
        var stopHook: (@Sendable (URL) -> Void)?
        var readProbe: (@Sendable (URL) throws -> Void)?
    }

    private static let state = OSAllocatedUnfairLock(initialState: GateState())

    private static func canonicalKey(for url: URL) -> String {
        url.standardizedFileURL.path
    }

    public static func installTestingHooks(
        start: (@Sendable (URL) -> Bool)?,
        stop: (@Sendable (URL) -> Void)?,
        readProbe: (@Sendable (URL) throws -> Void)? = nil
    ) {
        state.withLock { s in
            s.startHook = start
            s.stopHook = stop
            s.readProbe = readProbe
        }
    }

    public static func resetTestingHooks() {
        state.withLock { s in
            s.activeCounts.removeAll()
            s.startHook = nil
            s.stopHook = nil
            s.readProbe = nil
        }
    }

    public static func isCurrentlyActive(_ url: URL) -> Bool {
        let target = canonicalKey(for: url)
        return state.withLock { s in
            for (activePath, entry) in s.activeCounts where entry.count > 0 {
                if target == activePath { return true }
                let prefix = activePath.hasSuffix("/") ? activePath : activePath + "/"
                if target.hasPrefix(prefix) { return true }
            }
            return false
        }
    }

    public static func verifyReadableForTesting(_ url: URL) throws {
        let probe = state.withLock { $0.readProbe }
        if let probe {
            try probe(url)
        }
    }

    @discardableResult
    public static func acquire(_ urls: [URL]) -> JXLSecurityScopeLease {
        guard !urls.isEmpty else { return JXLSecurityScopeLease(keys: []) }
        var seen = Set<String>()
        var unique: [(key: String, url: URL)] = []
        for url in urls where url.isFileURL {
            let key = canonicalKey(for: url)
            if seen.insert(key).inserted {
                unique.append((key, url))
            }
        }
        guard !unique.isEmpty else { return JXLSecurityScopeLease(keys: []) }

        var heldKeys: [String] = []
        for entry in unique {
            let existingHook: (@Sendable (URL) -> Bool)? = state.withLock { s in
                if var current = s.activeCounts[entry.key], current.count > 0 {
                    current.count += 1
                    s.activeCounts[entry.key] = current
                    heldKeys.append(entry.key)
                    return nil
                }
                return s.startHook ?? { $0.startAccessingSecurityScopedResource() }
            }
            if let startFn = existingHook {
                let started = startFn(entry.url)
                if started {
                    state.withLock { s in
                        if var current = s.activeCounts[entry.key], current.count > 0 {
                            current.count += 1
                            s.activeCounts[entry.key] = current
                        } else {
                            s.activeCounts[entry.key] = (entry.url, 1)
                        }
                    }
                    heldKeys.append(entry.key)
                }
            }
        }
        return JXLSecurityScopeLease(keys: heldKeys)
    }

    fileprivate static func releaseKeys(_ keys: [String]) {
        var toStop: [(url: URL, stop: (@Sendable (URL) -> Void)?)] = []
        state.withLock { s in
            for key in keys {
                guard var current = s.activeCounts[key] else { continue }
                current.count -= 1
                if current.count <= 0 {
                    s.activeCounts.removeValue(forKey: key)
                    toStop.append((current.url, s.stopHook))
                } else {
                    s.activeCounts[key] = current
                }
            }
        }
        for item in toStop {
            if let hook = item.stop {
                hook(item.url)
            } else {
                item.url.stopAccessingSecurityScopedResource()
            }
        }
    }

    public static func withAccess<T>(to url: URL, _ body: () throws -> T) rethrows -> T {
        let lease = acquire([url])
        defer { lease.release() }
        return try body()
    }

    public static func withAccess<T>(to urls: [URL], _ body: () throws -> T) rethrows -> T {
        let lease = acquire(urls)
        defer { lease.release() }
        return try body()
    }
}

public enum JXLScopedFileAccess {
    private static let hookLock = OSAllocatedUnfairLock<(@Sendable (URL) throws -> Void)?>(initialState: nil)

    public static func installUbiquitousDownloadHookForTesting(_ hook: (@Sendable (URL) throws -> Void)?) {
        hookLock.withLock { $0 = hook }
    }

    public static func resetTestingHooks() {
        hookLock.withLock { $0 = nil }
    }

    /// Unwraps iCloud Drive placeholder filenames (`.<RealName>.icloud` -> `<RealName>`).
    public static func unwrapICloudPlaceholderURL(_ url: URL) -> (logicalURL: URL, placeholderURL: URL?) {
        let name = url.lastPathComponent
        if name.hasPrefix("."),
           name.count > ".icloud".count + 1,
           name.lowercased().hasSuffix(".icloud") {
            let start = name.index(after: name.startIndex)
            let end = name.index(name.endIndex, offsetBy: -".icloud".count)
            let realName = String(name[start..<end])
            if !realName.isEmpty && realName != "." && realName != ".." {
                let logical = url.deletingLastPathComponent().appendingPathComponent(realName, isDirectory: false)
                return (logical, url)
            }
        }
        return (url, nil)
    }

    /// True for genuine hidden metadata entries (`.DS_Store`, `._*`, `.Trash`, `.git`, `.batch-*`),
    /// but FALSE for `.icloud` placeholder files so iCloud Drive folders enumerate un-downloaded photos.
    public static func isIgnorableHiddenEntry(_ url: URL) -> Bool {
        if unwrapICloudPlaceholderURL(url).placeholderURL != nil {
            return false
        }
        return url.lastPathComponent.hasPrefix(".")
    }

    /// Lists visible files in `directoryURL` while keeping `.icloud` placeholders, skipping hidden metadata
    /// folders/files, and deduplicating in-flight downloads where both `Name.ext` and `.Name.ext.icloud` exist.
    public static func visibleFiles(
        in directoryURL: URL,
        keys: [URLResourceKey] = [.isRegularFileKey, .isDirectoryKey, .fileSizeKey],
        recursive: Bool = true
    ) -> [URL]? {
        var chosenByLogicalPath: [String: (url: URL, isPlaceholder: Bool)] = [:]
        var orderedKeys: [String] = []

        func record(_ candidate: URL) {
            let unwrapped = unwrapICloudPlaceholderURL(candidate)
            let logicalKey = unwrapped.logicalURL.standardizedFileURL.path
            let isPlaceholder = (unwrapped.placeholderURL != nil)
            if let existing = chosenByLogicalPath[logicalKey] {
                if existing.isPlaceholder && !isPlaceholder {
                    chosenByLogicalPath[logicalKey] = (candidate, false)
                }
            } else {
                orderedKeys.append(logicalKey)
                chosenByLogicalPath[logicalKey] = (candidate, isPlaceholder)
            }
        }

        if recursive {
            guard let enumerator = FileManager.default.enumerator(
                at: directoryURL,
                includingPropertiesForKeys: keys,
                options: []
            ) else {
                return nil
            }
            for case let entry as URL in enumerator {
                if isIgnorableHiddenEntry(entry) {
                    var isDir: ObjCBool = false
                    if FileManager.default.fileExists(atPath: entry.path, isDirectory: &isDir), isDir.boolValue {
                        enumerator.skipDescendants()
                    }
                    continue
                }
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: entry.path, isDirectory: &isDir), isDir.boolValue {
                    continue
                }
                record(entry)
            }
        } else {
            guard let children = try? FileManager.default.contentsOfDirectory(
                at: directoryURL,
                includingPropertiesForKeys: keys,
                options: []
            ) else {
                return nil
            }
            for entry in children where !isIgnorableHiddenEntry(entry) {
                var isDir: ObjCBool = false
                if FileManager.default.fileExists(atPath: entry.path, isDirectory: &isDir), isDir.boolValue {
                    continue
                }
                record(entry)
            }
        }

        return orderedKeys.compactMap { chosenByLogicalPath[$0]?.url }
    }

    public static func isBinaryPlistPlaceholder(at url: URL) -> Bool {
        guard let handle = try? FileHandle(forReadingFrom: url) else { return false }
        defer { try? handle.close() }
        guard let head = try? handle.read(upToCount: 8), head.count == 8 else { return false }
        return Array(head) == [0x62, 0x70, 0x6C, 0x69, 0x73, 0x74, 0x30, 0x30]
    }

    public static func icloudUnavailableError(filename: String) -> JXLError {
        let clean = JXLSharedContainer.sanitizeFilename(filename)
        return JXLError(
            code: "JXL_ICLOUD",
            message: "'\(clean)' is in iCloud Drive and hasn\u{2019}t finished downloading. Connect to the internet and try again."
        )
    }

    /// Normalizes copied/staged local files so read-only (`0444`) provider permissions become writable (`0644`)
    /// and background conversions keep file access after the iPhone screen locks (`completeUntilFirstUserAuthentication`).
    public static func normalizeStagedFile(_ url: URL) {
        try? FileManager.default.setAttributes(
            [
                .posixPermissions: NSNumber(value: Int16(0o644)),
                .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
            ],
            ofItemAtPath: url.path
        )
    }

    public static func normalizeDirectoryProtection(_ url: URL) {
        try? FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        )
    }

    public static func coordinateReading<T>(
        at rawURL: URL,
        forMetadataOnly: Bool = false,
        accessor: (URL) throws -> T
    ) throws -> T {
        try JXLSecurityScopeGate.verifyReadableForTesting(rawURL)
        let unwrapped = unwrapICloudPlaceholderURL(rawURL)
        let logicalURL = unwrapped.logicalURL
        let isPlaceholder = (unwrapped.placeholderURL != nil)

        if forMetadataOnly {
            if isPlaceholder && !FileManager.default.fileExists(atPath: logicalURL.path) {
                return try accessor(logicalURL)
            }
            let stdPath = logicalURL.standardizedFileURL.path
            let bundlePath = Bundle.main.bundleURL.standardizedFileURL.path
            if stdPath.hasPrefix(bundlePath) || FileManager.default.fileExists(atPath: logicalURL.path) {
                return try accessor(logicalURL)
            }
            let coordinator = NSFileCoordinator(filePresenter: nil)
            var coordinatorError: NSError?
            var result: Result<T, Error>?
            coordinator.coordinate(readingItemAt: logicalURL, options: .withoutChanges, error: &coordinatorError) { coordinatedURL in
                result = Result { try accessor(coordinatedURL) }
            }
            if let coordinatorError { throw coordinatorError }
            guard let result else { throw JXLError(code: "JXL_IO", message: "Could not read selected file.") }
            return try result.get()
        }

        let downloadHook = hookLock.withLock { $0 }
        let values = try? rawURL.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey])
        let needsUbiquitousDownload = isPlaceholder
            || values?.isUbiquitousItem == true
            || downloadHook != nil

        if needsUbiquitousDownload {
            if let downloadHook {
                try downloadHook(rawURL)
            } else {
                if let placeholder = unwrapped.placeholderURL {
                    try? FileManager.default.startDownloadingUbiquitousItem(at: placeholder)
                }
                try? FileManager.default.startDownloadingUbiquitousItem(at: logicalURL)
            }
        }

        let stdPath = logicalURL.standardizedFileURL.path
        let bundlePath = Bundle.main.bundleURL.standardizedFileURL.path
        if stdPath.hasPrefix(bundlePath) {
            return try accessor(logicalURL)
        }

        let homePath = URL(fileURLWithPath: NSHomeDirectory()).standardizedFileURL.path
        let tempPath = FileManager.default.temporaryDirectory.standardizedFileURL.path
        if !needsUbiquitousDownload && (stdPath.hasPrefix(homePath) || stdPath.hasPrefix(tempPath)) {
            return try accessor(logicalURL)
        }

        let coordinator = NSFileCoordinator(filePresenter: nil)
        var coordinatorError: NSError?
        var result: Result<T, Error>?
        coordinator.coordinate(readingItemAt: logicalURL, options: [], error: &coordinatorError) { coordinatedURL in
            result = Result {
                if isPlaceholder && !FileManager.default.fileExists(atPath: coordinatedURL.path) {
                    throw icloudUnavailableError(filename: logicalURL.lastPathComponent)
                }
                if isPlaceholder && isBinaryPlistPlaceholder(at: coordinatedURL) {
                    throw icloudUnavailableError(filename: logicalURL.lastPathComponent)
                }
                return try accessor(coordinatedURL)
            }
        }
        if let coordinatorError {
            if isPlaceholder && !FileManager.default.fileExists(atPath: logicalURL.path) {
                throw icloudUnavailableError(filename: logicalURL.lastPathComponent)
            }
            throw coordinatorError
        }
        guard let result else {
            throw JXLError(code: "JXL_IO", message: "Could not read selected file.")
        }
        return try result.get()
    }
}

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

            let scopeLease = JXLSecurityScopeGate.acquire([sourceURL])
            defer { scopeLease.release() }

            let unwrapped = JXLScopedFileAccess.unwrapICloudPlaceholderURL(sourceURL)
            let rawName = preferredFilename ?? unwrapped.logicalURL.lastPathComponent
            let cleanName = JXLSharedContainer.sanitizeFilename(rawName.isEmpty ? "Image.jpg" : rawName)
            let maxBytes = JXLSharedContainer.currentMaxAttachmentBytes
            let limitError = JXLError(
                code: "JXL_LIMIT",
                message: "'\(cleanName)' is too large for the Share sheet. Open JPEG XL and import it from Files."
            )
            let itemID = UUID().uuidString.lowercased()
            let storedName = "\(itemID)-\(cleanName)"
            let destURL = stagingURL.appendingPathComponent(storedName, isDirectory: false)

            try JXLScopedFileAccess.coordinateReading(at: sourceURL) { coordinatedURL in
                if coordinatedURL.lastPathComponent.lowercased().hasSuffix(".icloud")
                    || JXLScopedFileAccess.isBinaryPlistPlaceholder(at: coordinatedURL) {
                    throw JXLScopedFileAccess.icloudUnavailableError(filename: cleanName)
                }
                let knownSize = try? coordinatedURL.resourceValues(forKeys: [.fileSizeKey]).fileSize
                if let knownSize, knownSize > maxBytes { throw limitError }
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(knownSize ?? 0) + 4_096, at: root)
                do {
                    try FileManager.default.createDirectory(at: stagingURL, withIntermediateDirectories: true)
                    JXLScopedFileAccess.normalizeDirectoryProtection(stagingURL)
                    try FileManager.default.copyItem(at: coordinatedURL, to: destURL)
                    JXLScopedFileAccess.normalizeStagedFile(destURL)
                } catch {
                    try? FileManager.default.removeItem(at: destURL)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }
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
        JXLScopedFileAccess.normalizeDirectoryProtection(rootDirectory)
        JXLScopedFileAccess.normalizeDirectoryProtection(filesDirectory)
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
        JXLScopedFileAccess.normalizeStagedFile(dst)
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

public enum JXLShareAttachmentStager {
    public static func acceptsProvider(_ provider: NSItemProvider) -> Bool {
        provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
            || provider.canLoadObject(ofClass: UIImage.self)
    }

    public static func isFatalStagingError(_ error: Error) -> Bool {
        if error is CancellationError || JXLUserErrorFormatter.isUserCanceled(error) {
            return true
        }
        if JXLDiskSpace.isOutOfSpaceError(error) {
            return true
        }
        if let jxl = error as? JXLError,
           jxl.code == "JXL_LIMIT" || jxl.code == "JXL_DISK_FULL" || jxl.code == "JXL_ICLOUD" {
            return true
        }
        return false
    }

    public static func stageProvider(
        _ provider: NSItemProvider,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch
    ) async throws -> JXLSharedQueueItem {
        let hasImageType = provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
        let preferredType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: false
        )
        let suggested = provider.suggestedName
        var lastError: Error?

        // 1. Primary zero-RAM path: direct disk file representation for concrete image UTTypes.
        if hasImageType {
            do {
                return try await stageViaFileRepresentation(
                    provider,
                    typeIdentifier: preferredType,
                    suggestedName: suggested,
                    index: index,
                    into: batch
                )
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        // 2. Coordinated file-URL share (e.g. Files app or third-party document share sheet).
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            do {
                if let fileURL = try await loadSharedFileURL(from: provider) {
                    let unwrappedName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(fileURL).logicalURL.lastPathComponent
                    let preferredName = (suggested?.isEmpty == false)
                        ? ensureExtension(on: suggested!, fallbackFrom: unwrappedName, defaultExt: "jpg")
                        : unwrappedName
                    return try batch.addFile(
                        from: fileURL,
                        preferredFilename: preferredName,
                        typeIdentifier: hasImageType ? preferredType : nil
                    )
                }
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        // 3. Raw Data representation fallback (in-memory Safari / WebKit / Notes image attachments).
        if hasImageType {
            do {
                return try await stageViaDataRepresentation(
                    provider,
                    typeIdentifier: preferredType,
                    suggestedName: suggested,
                    index: index,
                    into: batch
                )
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        // 4. In-memory UIImage fallback (iOS Screenshot Markup HUD shares UIImage without a backing file URL).
        if provider.canLoadObject(ofClass: UIImage.self) {
            do {
                return try await stageViaUIImageObject(
                    provider,
                    suggestedName: suggested,
                    index: index,
                    into: batch
                )
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        throw lastError ?? JXLError(code: "JXL_INPUT", message: "Attachment returned no supported image representation.")
    }

    private static func ensureExtension(on rawName: String, fallbackFrom otherName: String, defaultExt: String) -> String {
        if !(rawName as NSString).pathExtension.isEmpty { return rawName }
        let ext = (otherName as NSString).pathExtension
        return "\(rawName).\(ext.isEmpty ? defaultExt : ext)"
    }

    private static func stageViaFileRepresentation(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        suggestedName: String?,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch
    ) async throws -> JXLSharedQueueItem {
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JXLSharedQueueItem, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: error)
                        }
                        return
                    }
                    guard let tempURL else {
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", message: "Attachment returned no file representation."))
                        return
                    }
                    do {
                        let unwrapped = JXLScopedFileAccess.unwrapICloudPlaceholderURL(tempURL).logicalURL
                        let ext = unwrapped.pathExtension.isEmpty
                            ? (UTType(typeIdentifier)?.preferredFilenameExtension ?? "jpg")
                            : unwrapped.pathExtension
                        let base = ((suggestedName ?? unwrapped.lastPathComponent) as NSString).deletingPathExtension
                        let cleanName = "\(base.isEmpty ? "Shared-\(index + 1)" : base).\(ext)"
                        let staged = try batch.addFile(
                            from: tempURL,
                            preferredFilename: cleanName,
                            typeIdentifier: typeIdentifier
                        )
                        gate.resume(returning: staged)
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

    public static func loadSharedFileURL(from provider: NSItemProvider) async throws -> URL? {
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<URL?, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadDataRepresentation(forTypeIdentifier: UTType.fileURL.identifier) { data, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: error)
                        }
                        return
                    }
                    if let data, let url = URL(dataRepresentation: data, relativeTo: nil), url.isFileURL {
                        gate.resume(returning: url)
                    } else {
                        gate.resume(returning: nil)
                    }
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }

    private static func stageViaDataRepresentation(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        suggestedName: String?,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch
    ) async throws -> JXLSharedQueueItem {
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        let rawData: Data = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadDataRepresentation(forTypeIdentifier: typeIdentifier) { data, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: error)
                        }
                        return
                    }
                    guard let data, !data.isEmpty else {
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", message: "Attachment returned empty data."))
                        return
                    }
                    gate.resume(returning: data)
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }

        let ext = UTType(typeIdentifier)?.preferredFilenameExtension ?? "png"
        let base = ((suggestedName ?? "") as NSString).deletingPathExtension
        let cleanName = JXLSharedContainer.sanitizeFilename("\(base.isEmpty ? "Shared-\(index + 1)" : base).\(ext)")
        return try writeScratchAndStage(rawData, cleanName: cleanName, typeIdentifier: typeIdentifier, into: batch)
    }

    private static func stageViaUIImageObject(
        _ provider: NSItemProvider,
        suggestedName: String?,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch
    ) async throws -> JXLSharedQueueItem {
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        let pngData: Data = try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Data, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadObject(ofClass: UIImage.self) { object, error in
                    if let error {
                        let ns = error as NSError
                        if ns.domain == NSCocoaErrorDomain && ns.code == NSUserCancelledError {
                            gate.resume(throwing: CancellationError())
                        } else {
                            gate.resume(throwing: error)
                        }
                        return
                    }
                    guard let image = object as? UIImage,
                          let encoded = JXLNormalizedPNG.pngData(for: image) else {
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", message: "Could not read shared screenshot image."))
                        return
                    }
                    gate.resume(returning: encoded)
                }
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }

        let base = ((suggestedName ?? "") as NSString).deletingPathExtension
        let cleanName = JXLSharedContainer.sanitizeFilename("\(base.isEmpty ? "Screenshot-\(index + 1)" : base).png")
        return try writeScratchAndStage(pngData, cleanName: cleanName, typeIdentifier: UTType.png.identifier, into: batch)
    }

    private static func writeScratchAndStage(
        _ data: Data,
        cleanName: String,
        typeIdentifier: String,
        into batch: JXLSharedContainer.StagingBatch
    ) throws -> JXLSharedQueueItem {
        let maxBytes = JXLSharedContainer.currentMaxAttachmentBytes
        if data.count > maxBytes {
            throw JXLError(
                code: "JXL_LIMIT",
                message: "'\(cleanName)' is too large for the Share sheet. Open JPEG XL and import it from Files."
            )
        }
        let scratchURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-share-mem-\(UUID().uuidString.lowercased())-\(cleanName)", isDirectory: false)
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(data.count) + 4_096, at: FileManager.default.temporaryDirectory)
        do {
            try data.write(to: scratchURL, options: .atomic)
        } catch {
            try? FileManager.default.removeItem(at: scratchURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        defer { try? FileManager.default.removeItem(at: scratchURL) }
        return try batch.addFile(from: scratchURL, preferredFilename: cleanName, typeIdentifier: typeIdentifier)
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
