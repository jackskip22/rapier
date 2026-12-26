// SPDX-License-Identifier: MIT
import CryptoKit
import Darwin
import Foundation
import Synchronization
import UIKit
import UniformTypeIdentifiers

public final class JXLMutexBox<Value: Sendable>: Sendable {
    private let mutex: Mutex<Value>

    public init(_ initialValue: Value) {
        self.mutex = Mutex(initialValue)
    }

    public func withLock<Result: Sendable, E: Error>(
        _ body: (inout sending Value) throws(E) -> sending Result
    ) throws(E) -> sending Result {
        try mutex.withLock(body)
    }
}

public enum JXLActiveSessionProtector {
    private static let registry = Mutex<[UUID: Set<String>]>([:])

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

public final class JXLSecurityScopeLease: Sendable {
    private let keys: [String]
    private let released = Mutex(false)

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

public struct JXLTestLaunch: Codable, Equatable, Sendable {
    public static let environmentKey = "JXL_TEST"

    public var uiTestMode: Bool
    public var resetPreferences: Bool
    public var preserveSceneStorage: Bool
    public var colorScheme: String?
    public var sampleMode: String?
    public var sampleCount: Int?
    public var sampleCompletedCount: Int?
    public var sampleEffort: Int?
    public var sampleSceneDirectory: String?
    public var sampleSceneChoosing: Bool
    public var autoSelfCheck: Bool
    public var autoResilienceCheck: Bool
    public var autoSimulateBackgroundArrival: Bool

    public init(
        uiTestMode: Bool = false,
        resetPreferences: Bool = false,
        preserveSceneStorage: Bool = false,
        colorScheme: String? = nil,
        sampleMode: String? = nil,
        sampleCount: Int? = nil,
        sampleCompletedCount: Int? = nil,
        sampleEffort: Int? = nil,
        sampleSceneDirectory: String? = nil,
        sampleSceneChoosing: Bool = false,
        autoSelfCheck: Bool = false,
        autoResilienceCheck: Bool = false,
        autoSimulateBackgroundArrival: Bool = false
    ) {
        self.uiTestMode = uiTestMode
        self.resetPreferences = resetPreferences
        self.preserveSceneStorage = preserveSceneStorage
        self.colorScheme = colorScheme
        self.sampleMode = sampleMode
        self.sampleCount = sampleCount
        self.sampleCompletedCount = sampleCompletedCount
        self.sampleEffort = sampleEffort
        self.sampleSceneDirectory = sampleSceneDirectory
        self.sampleSceneChoosing = sampleSceneChoosing
        self.autoSelfCheck = autoSelfCheck
        self.autoResilienceCheck = autoResilienceCheck
        self.autoSimulateBackgroundArrival = autoSimulateBackgroundArrival
    }

    public var isConfigured: Bool {
        self != JXLTestLaunch()
    }

    public var isSampleQueueLaunch: Bool {
        switch sampleMode {
        case "library", "convertSheet", "largePhoto", "viewerAnimated", "viewerHDR":
            return true
        default:
            return false
        }
    }

    public var resetsLaunchNavigation: Bool {
        !preserveSceneStorage
            && (uiTestMode || resetPreferences || sampleMode != nil || sampleCompletedCount != nil || sampleSceneDirectory != nil)
    }
}

public struct JXLTestEnvironment: Sendable {
    public static let live = JXLTestEnvironment()

    public var launch: JXLTestLaunch
    public var securityScopeStart: (@Sendable (URL) -> Bool)?
    public var securityScopeStop: (@Sendable (URL) -> Void)?
    public var securityScopeReadProbe: (@Sendable (URL) throws -> Void)?
    public var ubiquitousDownload: (@Sendable (URL) throws -> Void)?
    public var availableCapacityProvider: (@Sendable (URL) -> Int64?)?
    public var safetyReserveBytes: Int64?
    public var maxAttachmentBytes: Int?
    public var appHooks: (any Sendable)?

    public init(launch: JXLTestLaunch = JXLTestLaunch()) {
        self.launch = launch
    }

    #if DEBUG
    private static let activeState = Mutex<JXLTestEnvironment>(startupEnvironment())

    private static func startupEnvironment() -> JXLTestEnvironment {
        guard let raw = ProcessInfo.processInfo.environment[JXLTestLaunch.environmentKey],
              let data = raw.data(using: .utf8),
              let decoded = Log.io.catching("decode test launch settings", { try JSONDecoder().decode(JXLTestLaunch.self, from: data) }) else {
            return .live
        }
        return JXLTestEnvironment(launch: decoded)
    }

    public static var current: JXLTestEnvironment {
        activeState.withLock { $0 }
    }

    public static func update(_ transform: (inout JXLTestEnvironment) -> Void) {
        activeState.withLock { transform(&$0) }
    }

    public static func reset() {
        activeState.withLock { $0 = startupEnvironment() }
        JXLSecurityScopeGate.clearActiveCounts()
    }
    #else
    public static var current: JXLTestEnvironment { .live }
    #endif
}

public enum JXLSecurityScopeGate {
    private struct GateState {
        var activeCounts: [String: (url: URL, count: Int)] = [:]
    }

    private static let state = Mutex(GateState())

    private static func canonicalKey(for url: URL) -> String {
        url.standardizedFileURL.path
    }

    fileprivate static func clearActiveCounts() {
        state.withLock { s in
            s.activeCounts.removeAll()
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
        let customStart = JXLTestEnvironment.current.securityScopeStart
        for entry in unique {
            let alreadyHeld = state.withLock { s -> Bool in
                if var current = s.activeCounts[entry.key], current.count > 0 {
                    current.count += 1
                    s.activeCounts[entry.key] = current
                    return true
                }
                return false
            }
            if alreadyHeld {
                heldKeys.append(entry.key)
            } else {
                let started = customStart?(entry.url) ?? entry.url.startAccessingSecurityScopedResource()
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
        let toStop = state.withLock { s -> [URL] in
            var pending: [URL] = []
            for key in keys {
                guard var current = s.activeCounts[key] else { continue }
                current.count -= 1
                if current.count <= 0 {
                    s.activeCounts.removeValue(forKey: key)
                    pending.append(current.url)
                } else {
                    s.activeCounts[key] = current
                }
            }
            return pending
        }
        let customStop = JXLTestEnvironment.current.securityScopeStop
        for url in toStop {
            if let customStop {
                customStop(url)
            } else {
                url.stopAccessingSecurityScopedResource()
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

    public static func isIgnorableHiddenEntry(_ url: URL) -> Bool {
        if unwrapICloudPlaceholderURL(url).placeholderURL != nil {
            return false
        }
        return url.lastPathComponent.hasPrefix(".")
    }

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
            guard let children = Log.io.catching("list scoped directory", { try FileManager.default.contentsOfDirectory(
                at: directoryURL,
                includingPropertiesForKeys: keys,
                options: []
            ) }) else {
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
        guard let handle = Log.io.catching("open video container probe", { try FileHandle(forReadingFrom: url) }) else { return false }
        defer { try? handle.close() }
        guard let head = Log.io.catchingOptional("read video container header", { try handle.read(upToCount: 8) }), head.count == 8 else { return false }
        return Array(head) == [0x62, 0x70, 0x6C, 0x69, 0x73, 0x74, 0x30, 0x30]
    }

    public static func icloudUnavailableError(filename: String) -> JXLError {
        let clean = JXLSharedContainer.sanitizeFilename(filename)
        return JXLError(
            code: "JXL_ICLOUD",
            plain: "'\(clean)' is in iCloud Drive and hasn\u{2019}t finished downloading. Connect to the internet and try again."
        )
    }

    public static func normalizeStagedFile(_ url: URL) {
        Log.io.catching("apply staged file permissions", { try FileManager.default.setAttributes(
            [
                .posixPermissions: NSNumber(value: Int16(0o644)),
                .protectionKey: FileProtectionType.completeUntilFirstUserAuthentication,
            ],
            ofItemAtPath: url.path
        ) })
    }

    public static func normalizeDirectoryProtection(_ url: URL) {
        Log.io.catching("apply shared directory protection", { try FileManager.default.setAttributes(
            [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication],
            ofItemAtPath: url.path
        ) })
    }

    public static func isTransientReadUnavailableError(_ error: Error) -> Bool {
        let ns = error as NSError
        if ns.domain == NSPOSIXErrorDomain {
            let code = Int32(ns.code)
            return code == EPERM || code == EACCES || code == EAGAIN || code == EBUSY || code == EINTR || code == EMFILE || code == ENFILE || code == ENOMEM
        }
        if ns.domain == NSCocoaErrorDomain && ns.code == NSFileReadNoPermissionError {
            return true
        }
        if let underlying = ns.userInfo[NSUnderlyingErrorKey] as? Error {
            return isTransientReadUnavailableError(underlying)
        }
        return false
    }

    public static func coordinateReading<T>(
        at rawURL: URL,
        forMetadataOnly: Bool = false,
        accessor: (URL) throws -> T
    ) throws -> T {
        if let readProbe = JXLTestEnvironment.current.securityScopeReadProbe {
            try readProbe(rawURL)
        }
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
            guard let result else { throw JXLError(code: "JXL_IO", plain: "Could not read selected file.") }
            return try result.get()
        }

        let downloadHook = JXLTestEnvironment.current.ubiquitousDownload
        let values = Log.io.catching("read coordinated cloud status", { try rawURL.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey]) })
        let needsUbiquitousDownload = isPlaceholder
            || values?.isUbiquitousItem == true
            || downloadHook != nil

        if needsUbiquitousDownload {
            if let downloadHook {
                try downloadHook(rawURL)
            } else {
                if let placeholder = unwrapped.placeholderURL {
                    Log.io.catching("start placeholder cloud download", { try FileManager.default.startDownloadingUbiquitousItem(at: placeholder) })
                }
                Log.io.catching("start logical cloud download", { try FileManager.default.startDownloadingUbiquitousItem(at: logicalURL) })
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
            throw JXLError(code: "JXL_IO", plain: "Could not read selected file.")
        }
        return try result.get()
    }
}

public final class JXLContinuationGate<Value: Sendable, Failure: Error>: Sendable {
    private let lock: Mutex<CheckedContinuation<Value, Failure>?>
    private let onAbandoned: @Sendable (CheckedContinuation<Value, Failure>) -> Void

    public init(
        _ continuation: CheckedContinuation<Value, Failure>,
        onAbandoned: @escaping @Sendable (CheckedContinuation<Value, Failure>) -> Void
    ) {
        self.lock = Mutex(continuation)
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

public final class JXLNotificationToken: Sendable {
    private struct ObserverBox: @unchecked Sendable {
        let observer: any NSObjectProtocol
    }

    private let center: NotificationCenter
    private let observer: Mutex<ObserverBox?>

    public init(center: NotificationCenter = .default, observer: NSObjectProtocol) {
        self.center = center
        self.observer = Mutex(ObserverBox(observer: observer))
    }

    public func invalidate() {
        let current = observer.withLock { slot -> ObserverBox? in
            let previous = slot
            slot = nil
            return previous
        }
        if let current {
            center.removeObserver(current.observer)
        }
    }

    public static func signals(
        named names: [Notification.Name],
        center: NotificationCenter = .default
    ) -> AsyncStream<Void> {
        AsyncStream { continuation in
            let tokens = names.map { name in
                JXLNotificationToken(
                    center: center,
                    observer: center.addObserver(forName: name, object: nil, queue: nil) { _ in
                        continuation.yield(())
                    }
                )
            }
            continuation.onTermination = { _ in
                for token in tokens {
                    token.invalidate()
                }
            }
        }
    }

    deinit {
        invalidate()
    }
}

public final class JXLTaskSlot: Sendable {
    private let state = Mutex<Task<Void, Never>?>(nil)

    public init() {}

    public var hasTask: Bool {
        state.withLock { $0 != nil }
    }

    public func set(_ task: Task<Void, Never>?) {
        let previous = state.withLock { current -> Task<Void, Never>? in
            let old = current
            current = task
            return old
        }
        previous?.cancel()
    }

    public func clearWithoutCanceling() {
        state.withLock { $0 = nil }
    }

    public func cancel() {
        set(nil)
    }

    deinit {
        state.withLock { $0 }?.cancel()
    }
}

public final class JXLCancelHandleSlot<Handle: Sendable>: Sendable {
    private struct State: Sendable {
        var handle: Handle?
        var canceled = false
    }

    private let state = Mutex(State())
    private let cancelAction: @Sendable (Handle) -> Void

    public init(cancelAction: @escaping @Sendable (Handle) -> Void) {
        self.cancelAction = cancelAction
    }

    public func install(_ newHandle: Handle) {
        let immediate = state.withLock { current -> Bool in
            if current.canceled {
                return true
            }
            current.handle = newHandle
            return false
        }
        if immediate { cancelAction(newHandle) }
    }

    public func cancel() {
        let existing = state.withLock { current -> Handle? in
            if current.canceled {
                return nil
            }
            current.canceled = true
            let previous = current.handle
            current.handle = nil
            return previous
        }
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
    public static let outOfSpaceCode = JXLErrorCode.diskFull.rawValue
    public static let outOfSpaceMessage = String(localized: "Not enough storage space to finish saving. Free up space and try again.")
    public static let defaultSafetyReserveBytes: Int64 = 4 * 1_048_576

    public static func availableCapacity(at url: URL) -> Int64? {
        if let custom = JXLTestEnvironment.current.availableCapacityProvider {
            return custom(url)
        }

        var probe = url.standardizedFileURL
        while !FileManager.default.fileExists(atPath: probe.path) && probe.path != "/" {
            let parent = probe.deletingLastPathComponent()
            if parent.path == probe.path { break }
            probe = parent
        }
        guard let values = Log.io.catching("read available disk capacity", { try probe.resourceValues(forKeys: [
            .volumeAvailableCapacityForImportantUsageKey,
            .volumeAvailableCapacityKey,
        ]) }) else { return nil }
        if let important = values.volumeAvailableCapacityForImportantUsage, important > 0 { return important }
        return values.volumeAvailableCapacity.map(Int64.init)
    }

    public static func ensureAvailable(requiredBytes: Int64, at url: URL) throws {
        let env = JXLTestEnvironment.current
        let reserve = env.safetyReserveBytes ?? (env.availableCapacityProvider != nil ? 0 : defaultSafetyReserveBytes)
        if let available = availableCapacity(at: url), available < max(0, requiredBytes) + reserve {
            throw JXLError(code: outOfSpaceCode, words: outOfSpaceMessage)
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
        return isOutOfSpaceError(error) ? JXLError(code: outOfSpaceCode, words: outOfSpaceMessage) : error
    }
}

public final class JXLSharedContainer: Sendable {
    public static let appGroupIdentifier = "group.app.jpegxl"
    public static let maximumBatchItems = 500
    public static let handoffURL = URL(string: "jpegxl://shared-queue") ?? URL(fileURLWithPath: "/")
    public static let defaultMaxAttachmentBytes: Int = 512 * 1_048_576

    public static var currentMaxAttachmentBytes: Int {
        JXLTestEnvironment.current.maxAttachmentBytes ?? defaultMaxAttachmentBytes
    }

    public static let shared = JXLSharedContainer()
    private let rootDirectory: URL
    public let isSharedWithAppGroup: Bool

    public final class StagingBatch: Sendable {
        private struct BatchState: Sendable {
            var closed = false
            var inFlight = 0
            var items: [JXLSharedQueueItem] = []
        }

        public let id = UUID().uuidString.lowercased()
        private let root: URL
        private let stagingURL: URL
        private let publishedURL: URL
        private let state = Mutex(BatchState())

        public var isClosed: Bool {
            state.withLock { $0.closed }
        }

        fileprivate init(root: URL) {
            self.root = root
            self.stagingURL = root.appendingPathComponent(".batch-\(id)", isDirectory: true)
            self.publishedURL = root.appendingPathComponent("batch-\(id)", isDirectory: true)
        }

        @discardableResult
        public func addFile(
            from sourceURL: URL,
            preferredFilename: String? = nil,
            typeIdentifier: String? = nil,
            isCanceled: (@Sendable () -> Bool)? = nil
        ) throws -> JXLSharedQueueItem {
            if Task.isCancelled || isCanceled?() == true {
                throw CancellationError()
            }
            try state.withLock { s in
                if s.closed { throw CancellationError() }
                if s.items.count + s.inFlight >= JXLSharedContainer.maximumBatchItems {
                    throw JXLError(code: "JXL_LIMIT", plain: "Too many photos in one share batch.")
                }
                s.inFlight += 1
            }
            var committedSlot = false
            defer {
                if !committedSlot {
                    state.withLock { s in
                        s.inFlight = max(0, s.inFlight - 1)
                    }
                }
            }

            let scopeLease = JXLSecurityScopeGate.acquire([sourceURL])
            defer { scopeLease.release() }

            let unwrapped = JXLScopedFileAccess.unwrapICloudPlaceholderURL(sourceURL)
            let rawName = preferredFilename ?? unwrapped.logicalURL.lastPathComponent
            let cleanName = JXLSharedContainer.sanitizeFilename(rawName.isEmpty ? "Image.jpg" : rawName)
            let maxBytes = JXLSharedContainer.currentMaxAttachmentBytes
            let limitError = JXLError(
                code: "JXL_LIMIT",
                plain: "'\(cleanName)' is too large for the Share sheet. Open JPEG XL and import it from Files."
            )
            let itemID = UUID().uuidString.lowercased()
            let storedName = "\(itemID)-\(cleanName)"
            let destURL = stagingURL.appendingPathComponent(storedName, isDirectory: false)

            let streamed = try JXLScopedFileAccess.coordinateReading(at: sourceURL) { coordinatedURL -> (byteCount: Int, sha256: String) in
                if coordinatedURL.lastPathComponent.lowercased().hasSuffix(".icloud")
                    || JXLScopedFileAccess.isBinaryPlistPlaceholder(at: coordinatedURL) {
                    throw JXLScopedFileAccess.icloudUnavailableError(filename: cleanName)
                }
                let knownSize = Log.io.catching("read shared attachment size", { try coordinatedURL.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize
                if let knownSize, knownSize > maxBytes { throw limitError }
                try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(knownSize ?? 0) + 4_096, at: root)
                do {
                    try FileManager.default.createDirectory(at: stagingURL, withIntermediateDirectories: true)
                    JXLScopedFileAccess.normalizeDirectoryProtection(stagingURL)
                    let result = try Self.streamCopyAndHash(
                        from: coordinatedURL,
                        to: destURL,
                        maxBytes: maxBytes,
                        limitError: limitError,
                        isCanceled: isCanceled
                    )
                    JXLScopedFileAccess.normalizeStagedFile(destURL)
                    return result
                } catch {
                    try? FileManager.default.removeItem(at: destURL)
                    throw JXLDiskSpace.normalizeWriteError(error)
                }
            }

            let byteCount = streamed.byteCount
            guard byteCount > 0 else {
                try? FileManager.default.removeItem(at: destURL)
                throw JXLError(code: "JXL_INPUT", plain: "'\(cleanName)' is empty.")
            }
            guard JXLSignature.hasRecognizedMediaHeader(at: destURL) else {
                try? FileManager.default.removeItem(at: destURL)
                throw JXLError(code: "JXL_INPUT", plain: "'\(cleanName)' is not a supported image.")
            }
            let digest = streamed.sha256

            let uti = (typeIdentifier?.isEmpty == false ? typeIdentifier : nil)
                ?? UTType(filenameExtension: (cleanName as NSString).pathExtension)?.identifier
                ?? UTType.image.identifier
            let item = JXLSharedQueueItem(
                id: itemID, batchID: id, originalFilename: cleanName, storedFilename: storedName,
                typeIdentifier: uti, byteCount: byteCount, sha256: digest
            )
            let closed = state.withLock { s -> Bool in
                s.inFlight = max(0, s.inFlight - 1)
                if s.closed { return true }
                s.items.append(item)
                return false
            }
            committedSlot = true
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
                let manifestURL = stagingURL.appendingPathComponent("manifest.json")
                try JSONEncoder().encode(batch).write(to: manifestURL, options: .atomic)
                JXLScopedFileAccess.normalizeStagedFile(manifestURL)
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

        private static func streamCopyAndHash(
            from sourceURL: URL,
            to destinationURL: URL,
            maxBytes: Int,
            limitError: Error,
            isCanceled: (@Sendable () -> Bool)? = nil
        ) throws -> (byteCount: Int, sha256: String) {
            let inFD = Darwin.open(sourceURL.path, O_RDONLY)
            guard inFD >= 0 else {
                throw JXLError(code: "JXL_IO", message: "Could not open shared attachment.")
            }
            defer { Darwin.close(inFD) }

            let outFD = Darwin.open(destinationURL.path, O_WRONLY | O_CREAT | O_TRUNC | O_NOFOLLOW, S_IRUSR | S_IWUSR)
            guard outFD >= 0 else {
                if errno == ENOSPC || errno == EDQUOT {
                    throw NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
                }
                throw JXLError(code: "JXL_IO", message: "Could not create staged attachment.")
            }
            defer { Darwin.close(outFD) }

            var buffer = [UInt8](repeating: 0, count: 65_536)
            var totalBytes = 0
            var hasher = SHA256()

            while true {
                if Task.isCancelled || isCanceled?() == true {
                    throw CancellationError()
                }
                let readCount = buffer.withUnsafeMutableBytes { rawPtr -> Int in
                    guard let base = rawPtr.baseAddress else { return -1 }
                    while true {
                        let n = Darwin.read(inFD, base, 65_536)
                        if n < 0 && errno == EINTR { continue }
                        return n
                    }
                }
                if readCount < 0 {
                    throw JXLError(code: "JXL_IO", message: "Failed while reading shared attachment.")
                }
                if readCount == 0 {
                    break
                }
                if totalBytes + readCount > maxBytes {
                    throw limitError
                }
                try buffer.withUnsafeBytes { rawPtr in
                    guard let base = rawPtr.baseAddress else {
                        throw JXLError(code: "JXL_IO", message: "Failed while writing shared attachment.")
                    }
                    hasher.update(bufferPointer: UnsafeRawBufferPointer(start: base, count: readCount))
                    var writtenOffset = 0
                    while writtenOffset < readCount {
                        let wrote = Darwin.write(outFD, base.advanced(by: writtenOffset), readCount - writtenOffset)
                        if wrote < 0 {
                            if errno == EINTR { continue }
                            if errno == ENOSPC || errno == EDQUOT {
                                throw NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
                            }
                            throw JXLError(code: "JXL_IO", message: "Failed while writing shared attachment.")
                        }
                        if wrote == 0 {
                            throw JXLError(code: "JXL_IO", message: "Failed while writing shared attachment.")
                        }
                        writtenOffset += wrote
                    }
                }
                totalBytes += readCount
            }

            if Darwin.fsync(outFD) != 0 {
                if errno == ENOSPC || errno == EDQUOT {
                    throw NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
                }
                throw JXLError(code: "JXL_IO", message: "Failed while synchronizing staged attachment.")
            }
            let digest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
            return (totalBytes, digest)
        }
    }

    public init(
        overrideRootDirectory: URL? = nil,
        groupContainer: (String) -> URL? = { FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: $0) }
    ) {
        if let overrideRootDirectory {
            self.rootDirectory = overrideRootDirectory
            self.isSharedWithAppGroup = true
        } else if let groupURL = groupContainer(Self.appGroupIdentifier) {
            self.rootDirectory = groupURL.appendingPathComponent("SharedQueue", isDirectory: true)
            self.isSharedWithAppGroup = true
        } else {
            let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
                ?? FileManager.default.temporaryDirectory
            self.rootDirectory = base.appendingPathComponent("app.jpegxl.shared-queue", isDirectory: true)
            self.isSharedWithAppGroup = false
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

    public func pendingBatches(
        manifestReader: (URL) throws -> Data = { try Data(contentsOf: $0) }
    ) -> [JXLSharedBatch] {
        guard FileManager.default.fileExists(atPath: rootDirectory.path), let entries = Log.io.catching("list shared batches", { try FileManager.default.contentsOfDirectory(
            at: rootDirectory, includingPropertiesForKeys: [.creationDateKey], options: [.skipsHiddenFiles]
        ) }) else { return [] }
        let dirs = entries.filter { $0.lastPathComponent.hasPrefix("batch-") }.sorted { lhs, rhs in
            let ld = Log.io.catching("read batch creation date", { try lhs.resourceValues(forKeys: [.creationDateKey]) })?.creationDate ?? .distantPast
            let rd = Log.io.catching("read compared batch creation date", { try rhs.resourceValues(forKeys: [.creationDateKey]) })?.creationDate ?? .distantPast
            return ld != rd ? ld < rd : lhs.lastPathComponent < rhs.lastPathComponent
        }
        var batches: [JXLSharedBatch] = []
        let decoder = JSONDecoder()
        for dir in dirs {
            let expectedID = String(dir.lastPathComponent.dropFirst("batch-".count))
            let data: Data
            do {
                data = try manifestReader(dir.appendingPathComponent("manifest.json"))
            } catch {
                Log.io.dropped("read shared batch manifest", error)
                if JXLScopedFileAccess.isTransientReadUnavailableError(error) {
                    continue
                }
                try? FileManager.default.removeItem(at: dir)
                continue
            }
            guard let batch = Log.io.catching("decode shared batch manifest", { try decoder.decode(JXLSharedBatch.self, from: data) }),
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
            let v = Log.io.catching("read shared item timestamps", { try url.resourceValues(forKeys: [.contentModificationDateKey, .creationDateKey]) })
            guard let stamp = v?.contentModificationDate ?? v?.creationDate else { return true }
            return now.timeIntervalSince(stamp) >= ageSeconds
        }
        var removed = 0
        for entry in (FileManager.default.fileExists(atPath: rootDirectory.path) ? Log.io.catching("list incomplete batch directories", { try FileManager.default.contentsOfDirectory(
            at: rootDirectory, includingPropertiesForKeys: [.contentModificationDateKey, .creationDateKey], options: []
        ) }) : nil) ?? [] where entry.lastPathComponent.hasPrefix(".batch-") && isExpired(entry) {
            if (try? FileManager.default.removeItem(at: entry)) != nil { removed += 1 }
        }
        let referenced = Set(referencedPaths.map { URL(fileURLWithPath: $0).resolvingSymlinksInPath().standardizedFileURL.path })
        for entry in (FileManager.default.fileExists(atPath: filesDirectory.path) ? Log.io.catching("list staged shared files", { try FileManager.default.contentsOfDirectory(
            at: filesDirectory, includingPropertiesForKeys: [.contentModificationDateKey, .creationDateKey], options: [.skipsHiddenFiles]
        ) }) : nil) ?? [] where !referenced.contains(entry.resolvingSymlinksInPath().standardizedFileURL.path) && isExpired(entry) {
            if (try? FileManager.default.removeItem(at: entry)) != nil { removed += 1 }
        }
        return removed
    }

    public static func sanitizeFilename(_ raw: String) -> String {
        let cleaned = raw
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: "\\", with: "_")
            .replacingOccurrences(of: ":", with: "_")
            .replacingOccurrences(of: "..", with: "_")
        return cleaned.isEmpty ? "Image" : shortened(cleaned)
    }

    public static func shortened(_ name: String, maxBytes: Int = 180) -> String {
        guard name.utf8.count > maxBytes else { return name }
        let ext = (name as NSString).pathExtension
        let ending = ext.isEmpty || ext.utf8.count > 12 ? "" : ".\(ext)"
        var stem = String(name.dropLast(ending.count))
        while stem.utf8.count + ending.utf8.count > maxBytes { stem.removeLast() }
        return stem.trimmingCharacters(in: .whitespaces) + ending
    }
}

public enum JXLShareAttachmentStager {
    public static func acceptsProvider(_ provider: NSItemProvider) -> Bool {
        provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.audiovisualContent.identifier)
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
           let code = jxl.errorCode,
           code == .limit || code == .diskFull || code == .icloud {
            return true
        }
        return false
    }

    public static func stageProvider(
        _ provider: NSItemProvider,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch,
        isCanceled: (@Sendable () -> Bool)? = nil,
        onProgress: (@Sendable (Progress) -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> JXLSharedQueueItem {
        if Task.isCancelled || isCanceled?() == true {
            throw CancellationError()
        }
        let hasImageType = provider.hasItemConformingToTypeIdentifier(UTType.image.identifier)
            || provider.hasItemConformingToTypeIdentifier(JXLUTType.jpegXL.identifier)
        let hasVideoType = provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier)
            || provider.hasItemConformingToTypeIdentifier(UTType.audiovisualContent.identifier)
        let hasMediaFileType = hasImageType || hasVideoType
        let preferredType = JXLItemProviderClassifier.preferredTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            allowVideo: true
        )
        let suggested = provider.suggestedName
        var lastError: Error?

        if hasMediaFileType {
            do {
                return try await stageViaFileRepresentation(
                    provider,
                    typeIdentifier: preferredType,
                    suggestedName: suggested,
                    index: index,
                    into: batch,
                    isCanceled: isCanceled,
                    onProgress: onProgress,
                    isolation: isolation
                )
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
            do {
                if let fileURL = try await loadSharedFileURL(from: provider, onProgress: onProgress, isolation: isolation) {
                    let unwrappedName = JXLScopedFileAccess.unwrapICloudPlaceholderURL(fileURL).logicalURL.lastPathComponent
                    let fallbackExt = (UTType(preferredType)?.conforms(to: .movie) == true) ? "mp4" : "jpg"
                    let preferredName = (suggested?.isEmpty == false)
                        ? ensureExtension(on: suggested!, fallbackFrom: unwrappedName, defaultExt: fallbackExt)
                        : unwrappedName
                    let resolvedType = hasMediaFileType ? preferredType : nil
                    return try await Task.detached(priority: .userInitiated) {
                        try batch.addFile(
                            from: fileURL,
                            preferredFilename: preferredName,
                            typeIdentifier: resolvedType,
                            isCanceled: isCanceled
                        )
                    }.value
                }
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        if hasImageType {
            do {
                return try await stageViaDataRepresentation(
                    provider,
                    typeIdentifier: preferredType,
                    suggestedName: suggested,
                    index: index,
                    into: batch,
                    isCanceled: isCanceled,
                    onProgress: onProgress,
                    isolation: isolation
                )
            } catch {
                if isFatalStagingError(error) { throw error }
                lastError = error
            }
        }

        if provider.canLoadObject(ofClass: UIImage.self) {
            do {
                return try await stageViaUIImageObject(
                    provider,
                    suggestedName: suggested,
                    index: index,
                    into: batch,
                    isCanceled: isCanceled,
                    onProgress: onProgress,
                    isolation: isolation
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
        into batch: JXLSharedContainer.StagingBatch,
        isCanceled: (@Sendable () -> Bool)? = nil,
        onProgress: (@Sendable (Progress) -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> JXLSharedQueueItem {
        let progressBox = JXLCancelHandleSlot<Progress> { $0.cancel() }
        return try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<JXLSharedQueueItem, Error>) in
                let gate = JXLContinuationGate(cont, onAbandoned: { $0.resume(throwing: CancellationError()) })
                let progress = provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { tempURL, error in
                    if isCanceled?() == true {
                        gate.resume(throwing: CancellationError())
                        return
                    }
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
                            typeIdentifier: typeIdentifier,
                            isCanceled: isCanceled
                        )
                        gate.resume(returning: staged)
                    } catch {
                        gate.resume(throwing: error)
                    }
                }
                onProgress?(progress)
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }
    }

    public static func loadSharedFileURL(
        from provider: NSItemProvider,
        onProgress: (@Sendable (Progress) -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
    ) async throws -> URL? {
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
                onProgress?(progress)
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
        into batch: JXLSharedContainer.StagingBatch,
        isCanceled: (@Sendable () -> Bool)? = nil,
        onProgress: (@Sendable (Progress) -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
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
                onProgress?(progress)
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }

        let ext = UTType(typeIdentifier)?.preferredFilenameExtension ?? "png"
        let base = ((suggestedName ?? "") as NSString).deletingPathExtension
        let cleanName = JXLSharedContainer.sanitizeFilename("\(base.isEmpty ? "Shared-\(index + 1)" : base).\(ext)")
        return try await Task.detached(priority: .userInitiated) {
            try writeScratchAndStage(rawData, cleanName: cleanName, typeIdentifier: typeIdentifier, into: batch, isCanceled: isCanceled)
        }.value
    }

    private static func stageViaUIImageObject(
        _ provider: NSItemProvider,
        suggestedName: String?,
        index: Int,
        into batch: JXLSharedContainer.StagingBatch,
        isCanceled: (@Sendable () -> Bool)? = nil,
        onProgress: (@Sendable (Progress) -> Void)? = nil,
        isolation: isolated (any Actor)? = #isolation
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
                        gate.resume(throwing: JXLError(code: "JXL_INPUT", plain: "Could not read shared screenshot image."))
                        return
                    }
                    gate.resume(returning: encoded)
                }
                onProgress?(progress)
                progressBox.install(progress)
            }
        } onCancel: {
            progressBox.cancel()
        }

        let base = ((suggestedName ?? "") as NSString).deletingPathExtension
        let cleanName = JXLSharedContainer.sanitizeFilename("\(base.isEmpty ? "Screenshot-\(index + 1)" : base).png")
        return try await Task.detached(priority: .userInitiated) {
            try writeScratchAndStage(pngData, cleanName: cleanName, typeIdentifier: UTType.png.identifier, into: batch, isCanceled: isCanceled)
        }.value
    }

    private static func writeScratchAndStage(
        _ data: Data,
        cleanName: String,
        typeIdentifier: String,
        into batch: JXLSharedContainer.StagingBatch,
        isCanceled: (@Sendable () -> Bool)? = nil
    ) throws -> JXLSharedQueueItem {
        let maxBytes = JXLSharedContainer.currentMaxAttachmentBytes
        if data.count > maxBytes {
            throw JXLError(
                code: "JXL_LIMIT",
                plain: "'\(cleanName)' is too large for the Share sheet. Open JPEG XL and import it from Files."
            )
        }
        let scratchURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-share-mem-\(UUID().uuidString.lowercased())-\(cleanName)", isDirectory: false)
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(data.count) + 4_096, at: FileManager.default.temporaryDirectory)
        do {
            try data.write(to: scratchURL, options: .atomic)
            JXLScopedFileAccess.normalizeStagedFile(scratchURL)
        } catch {
            try? FileManager.default.removeItem(at: scratchURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
        defer { try? FileManager.default.removeItem(at: scratchURL) }
        return try batch.addFile(from: scratchURL, preferredFilename: cleanName, typeIdentifier: typeIdentifier, isCanceled: isCanceled)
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
        if let appSupport = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first {
            let durableStaging = appSupport.appendingPathComponent("app.jpegxl.staging", isDirectory: true)
            if let hit = relocate(in: durableStaging, defaultMarkers: ["/app.jpegxl.staging/"]) { return hit }
            if let hit = relocate(in: appSupport, defaultMarkers: ["/Library/Application Support/"]) { return hit }
        }
        if let hit = relocate(in: FileManager.default.temporaryDirectory, defaultMarkers: ["/tmp/"]) { return hit }
        if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first,
           let hit = relocate(in: docs, defaultMarkers: ["/Documents/"]) { return hit }
        return storedPath
    }
}
