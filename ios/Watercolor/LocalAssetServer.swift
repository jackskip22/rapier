// SPDX-License-Identifier: AGPL-3.0-only
// Loopback-only HTTP server (127.0.0.1) serving the verified WebBundle (rapier.html, parts/,
// optional plugins/, and license notices) so WKWebView runs on a standard WHATWG origin and
// W3C Secure Context (`window.isSecureContext === true`) with zero external network traffic.
import CryptoKit
import Darwin
import Foundation

final class LocalAssetServer: @unchecked Sendable {
    struct Manifest: Decodable, Sendable {
        struct FilePin: Decodable, Sendable {
            let file: String
            let bytes: Int
            let sha256: String
        }
        struct PartPin: Decodable, Sendable {
            let id: String
            let file: String
            let bytes: Int
            let sha256: String
            let sri: String
        }
        struct PluginPin: Decodable, Sendable {
            let id: String
            let bytes: Int
            let sha256: String
        }

        let app: String
        let bundleId: String
        let version: String
        let marketingVersion: String
        let buildNumber: Int
        let carriedParts: [String]
        let html: FilePin
        let parts: [PartPin]
        let plugins: [PluginPin]
        let notices: [FilePin]
    }

    struct ServedAsset: Sendable {
        let data: Data
        let contentType: String
        let extraHeaders: [(String, String)]
    }

    // security/csp.mjs csp('native'), one literal so tools/build.mjs checks it as it checks Android's and Windows'.
    static let pageCSP = "default-src 'none'; frame-src 'self'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src 'self' data: blob: https:; media-src 'self' blob:; font-src data:; connect-src 'self'; worker-src 'self' blob:; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'self'"

    // One origin for every window and every launch, as Windows' https://rapier.local and Android's asset origin:
    // the page keeps preferences, recovery and pending save intents in this origin's storage, so a second port
    // would split or hide them. The app never falls back to another port.
    static let fixedPort: UInt16 = 47190
    static let readyPath = "/.rapier-ready"
    static let serverGenerationHeader = "X-Rapier-Server-Generation"
    static let serverProofHeader = "X-Rapier-Server-Proof"

    private static let acceptQueueKey = DispatchSpecificKey<Bool>()
    private static let sharedLock = NSLock()
    private static let startupQueue = DispatchQueue(label: "app.watercolor.asset-startup", qos: .userInitiated)
    nonisolated(unsafe) private static var sharedServer: LocalAssetServer?

    // Loads and verifies the immutable WebBundle once without binding the loopback port yet, so launch never discards
    // verified bundle assets or blocks UIKit window creation if a terminating prior instance still holds port 47190.
    static func sharedUnstarted() throws -> LocalAssetServer {
        sharedLock.lock()
        if let existing = sharedServer {
            sharedLock.unlock()
            return existing
        }
        sharedLock.unlock()

        let created = try LocalAssetServer(startImmediately: false)

        sharedLock.lock()
        if let raced = sharedServer {
            sharedLock.unlock()
            return raced
        }
        sharedServer = created
        sharedLock.unlock()
        return created
    }

    // The one server every window of the app loads from.
    static func shared() throws -> LocalAssetServer {
        let server = try sharedUnstarted()
        _ = try server.ensureReady()
        return server
    }

    static func stopSharedIfLoaded() {
        sharedLock.lock()
        let server = sharedServer
        sharedLock.unlock()
        server?.stop()
    }

    // Non-blocking teardown for process termination so UIApplicationDelegate exit never waits on lifecycleLock or acceptQueue semaphores.
    static func stopSharedForTermination() {
        sharedLock.lock()
        let server = sharedServer
        sharedLock.unlock()
        server?.stopForTermination()
    }

    static func prepareForLaunchOffMainActor() async throws -> LocalAssetServer {
        try await withCheckedThrowingContinuation { continuation in
            startupQueue.async {
                do {
                    continuation.resume(returning: try LocalAssetServer.sharedUnstarted())
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    static func sharedOffMainActor() async throws -> LocalAssetServer {
        try await withCheckedThrowingContinuation { continuation in
            startupQueue.async {
                do {
                    continuation.resume(returning: try LocalAssetServer.shared())
                } catch {
                    continuation.resume(throwing: error)
                }
            }
        }
    }

    let bundleDirectory: URL
    let manifest: Manifest
    let preferredPort: UInt16
    let instanceProof = UUID().uuidString
    private let readyToken = UUID().uuidString

    private let lifecycleLock = NSLock()
    private let stateLock = NSLock()
    private var _port: UInt16 = 0
    // The port this server first held. A restart takes the same one or fails: the origin never moves.
    private var heldPort: UInt16 = 0
    // Ready only while this process holds the listener and a probe through it returned this instance's token.
    // Each recovery that proves itself again counts one more generation.
    private var _isReady = false
    private var _generation = 0
    private var servedPageGenerations = Set<Int>()

    private var assetsByPath: [String: ServedAsset] = [:]
    private var pluginIds: Set<String> = []
    private var listenFD: Int32 = -1
    private var activeClientFDs = Set<Int32>()
    private var acceptSource: DispatchSourceRead?
    private var stopSemaphore: DispatchSemaphore?
    private let acceptQueue = DispatchQueue(label: "app.watercolor.asset-accept", qos: .userInitiated)
    private let connectionQueue = DispatchQueue(
        label: "app.watercolor.asset-io",
        qos: .userInitiated,
        attributes: .concurrent
    )

    // `port` 0 takes any free port: only tests use it, so they never hold the app's own origin.
    init(
        bundleDirectory: URL? = nil,
        port: UInt16 = LocalAssetServer.fixedPort,
        startImmediately: Bool = true
    ) throws {
        let resolvedDir: URL
        if let bundleDirectory {
            resolvedDir = bundleDirectory
        } else if let url = Bundle.main.url(forResource: "WebBundle", withExtension: nil) {
            resolvedDir = url
        } else {
            throw NSError(
                domain: "LocalAssetServer",
                code: 1,
                userInfo: [NSLocalizedDescriptionKey: "Missing bundled WebBundle directory"]
            )
        }
        self.bundleDirectory = resolvedDir
        self.preferredPort = port
        self._port = port
        self.acceptQueue.setSpecific(key: Self.acceptQueueKey, value: true)

        let manifestURL = resolvedDir.appendingPathComponent("manifest.json", isDirectory: false)
        let manifestData = try Data(contentsOf: manifestURL)
        let decoded = try JSONDecoder().decode(Manifest.self, from: manifestData)
        self.manifest = decoded

        var table: [String: ServedAsset] = [:]

        let htmlData = try Self.loadVerifiedFile(
            at: resolvedDir.appendingPathComponent(decoded.html.file, isDirectory: false),
            expectedBytes: decoded.html.bytes,
            expectedSha256: decoded.html.sha256
        )
        let htmlAsset = ServedAsset(
            data: htmlData,
            contentType: "text/html; charset=utf-8",
            extraHeaders: [("Content-Security-Policy", Self.pageCSP)]
        )
        table["/rapier.html"] = htmlAsset

        for part in decoded.parts {
            let partURL = resolvedDir
                .appendingPathComponent("parts", isDirectory: true)
                .appendingPathComponent(part.file, isDirectory: false)
            let bytes = try Self.loadVerifiedFile(
                at: partURL,
                expectedBytes: part.bytes,
                expectedSha256: part.sha256
            )
            table["/parts/" + part.file] = ServedAsset(
                data: bytes,
                contentType: "application/octet-stream",
                extraHeaders: []
            )
        }

        var plugins = Set<String>()
        for plugin in decoded.plugins {
            let pluginURL = resolvedDir
                .appendingPathComponent("plugins", isDirectory: true)
                .appendingPathComponent(plugin.id, isDirectory: false)
            let bytes = try Self.loadVerifiedFile(
                at: pluginURL,
                expectedBytes: plugin.bytes,
                expectedSha256: plugin.sha256
            )
            table["/plugins/" + plugin.id] = ServedAsset(
                data: bytes,
                contentType: "application/octet-stream",
                extraHeaders: []
            )
            plugins.insert(plugin.id)
        }

        for notice in decoded.notices {
            let noticeURL = resolvedDir.appendingPathComponent(notice.file, isDirectory: false)
            if FileManager.default.fileExists(atPath: noticeURL.path) {
                let bytes = try Self.loadVerifiedFile(
                    at: noticeURL,
                    expectedBytes: notice.bytes,
                    expectedSha256: notice.sha256
                )
                table["/" + notice.file] = ServedAsset(
                    data: bytes,
                    contentType: "text/plain; charset=utf-8",
                    extraHeaders: []
                )
            }
        }

        self.assetsByPath = table
        self.pluginIds = plugins
        if startImmediately {
            try ensureReady()
        }
    }

    deinit {
        stop()
    }

    var port: UInt16 {
        stateLock.lock()
        defer { stateLock.unlock() }
        return _port
    }

    var isReady: Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return _isReady
    }

    var generation: Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return _generation
    }

    var origin: String {
        "http://127.0.0.1:\(port)"
    }

    var pageURL: URL {
        URL(string: origin + "/rapier.html") ?? URL(fileURLWithPath: "/rapier.html")
    }

    func hasPlugin(_ id: String) -> Bool {
        pluginIds.contains(id)
    }

    func hasServedPage(inGeneration gen: Int) -> Bool {
        guard gen > 0 else { return false }
        stateLock.lock()
        defer { stateLock.unlock() }
        return servedPageGenerations.contains(gen)
    }

    func ensureReadyOffMainActor(maxBindAttempts: Int = 1, retryDelayMs: UInt32 = 150) async throws -> Int {
        let attempts = max(1, maxBindAttempts)
        return try await withCheckedThrowingContinuation { continuation in
            Self.startupQueue.async { [self] in
                var lastError: Error?
                for attempt in 0..<attempts {
                    do {
                        let gen = try self.ensureReady()
                        continuation.resume(returning: gen)
                        return
                    } catch {
                        lastError = error
                        let nsError = error as NSError
                        let isBindBusy = nsError.domain == "LocalAssetServer" && nsError.code == 2
                        if isBindBusy && attempt + 1 < attempts {
                            usleep(retryDelayMs * 1_000)
                            continue
                        }
                        break
                    }
                }
                continuation.resume(
                    throwing: lastError ?? NSError(
                        domain: "LocalAssetServer",
                        code: 2,
                        userInfo: [NSLocalizedDescriptionKey: "Failed to bind loopback HTTP asset socket"]
                    )
                )
            }
        }
    }

    // Proves the listener before any page loads or any bridge message is taken. When the fixed port cannot be
    // held again (another process took it while this app was suspended), this throws and the server stays not ready:
    // the caller must not navigate or answer the page until a later call succeeds.
    @discardableResult
    func ensureReady() throws -> Int {
        lifecycleLock.lock()
        defer { lifecycleLock.unlock() }

        stateLock.lock()
        let active = listenFD >= 0 && isSocketHealthyLocked()
        stateLock.unlock()
        if active, probe(maxAttempts: 1) {
            stateLock.lock()
            _isReady = true
            let current = _generation
            stateLock.unlock()
            return current
        }
        stopLocked()
        do {
            try startListening()
        } catch {
            setReady(false)
            throw error
        }
        guard probe(maxAttempts: 3) else {
            stopLocked()
            throw NSError(
                domain: "LocalAssetServer",
                code: 5,
                userInfo: [NSLocalizedDescriptionKey: "The loopback asset socket did not answer its own probe"]
            )
        }
        stateLock.lock()
        _generation += 1
        _isReady = true
        let current = _generation
        servedPageGenerations = servedPageGenerations.filter { $0 >= current - 2 }
        stateLock.unlock()
        return current
    }

    private func setReady(_ ready: Bool) {
        stateLock.lock()
        _isReady = ready
        stateLock.unlock()
    }

    // One blocking GET of the ready path through 127.0.0.1:port, answered only by this instance's accept loop.
    private func probe(maxAttempts: Int = 3) -> Bool {
        let attempts = max(1, maxAttempts)
        for attempt in 0..<attempts {
            stateLock.lock()
            let target = _port
            let currentFD = listenFD
            stateLock.unlock()
            guard target > 0, currentFD >= 0 else { return false }
            if probeOnce(target: target, serverFD: currentFD) {
                return true
            }
            if attempt + 1 < attempts {
                usleep(25_000)
            }
        }
        return false
    }

    private func probeOnce(target: UInt16, serverFD: Int32) -> Bool {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }
        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 1, tv_usec: 500_000)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = target.bigEndian
        addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)
        let rc = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard rc == 0 else { return false }
        acceptQueue.async { [weak self] in
            self?.acceptPendingConnections(on: serverFD)
        }
        let request = "GET \(Self.readyPath) HTTP/1.1\r\nHost: 127.0.0.1:\(target)\r\nConnection: close\r\n\r\n"
        guard sendAll(fd: fd, data: Data(request.utf8)) else { return false }
        var response = Data()
        var chunk = [UInt8](repeating: 0, count: 1024)
        while response.count < 8192 {
            let count = Darwin.recv(fd, &chunk, chunk.count, 0)
            if count < 0 && errno == EINTR { continue }
            if count <= 0 { break }
            response.append(contentsOf: chunk[0..<count])
        }
        guard let text = String(data: response, encoding: .utf8),
              text.hasPrefix("HTTP/1.1 200 "),
              let split = text.range(of: "\r\n\r\n") else { return false }
        return String(text[split.upperBound...]) == readyToken
    }

    func stop() {
        lifecycleLock.lock()
        defer { lifecycleLock.unlock() }
        stopLocked()
    }

    func stopForTermination() {
        stateLock.lock()
        _isReady = false
        let source = acceptSource
        acceptSource = nil
        stopSemaphore = nil
        let fd = listenFD
        listenFD = -1
        let clients = Array(activeClientFDs)
        stateLock.unlock()

        for clientFD in clients {
            _ = Darwin.shutdown(clientFD, SHUT_RDWR)
        }
        if let source {
            source.cancel()
        } else if fd >= 0 {
            Darwin.close(fd)
        }
    }

    private func stopLocked() {
        stateLock.lock()
        _isReady = false
        let source = acceptSource
        acceptSource = nil
        let sem = stopSemaphore
        stopSemaphore = nil
        let fd = listenFD
        listenFD = -1
        let clients = Array(activeClientFDs)
        stateLock.unlock()

        for clientFD in clients {
            _ = Darwin.shutdown(clientFD, SHUT_RDWR)
        }

        if let source {
            source.cancel()
            if DispatchQueue.getSpecific(key: Self.acceptQueueKey) != true {
                _ = sem?.wait(timeout: .now() + 0.25)
            }
        } else if fd >= 0 {
            Darwin.close(fd)
        }
    }

    private func isSocketHealthyLocked() -> Bool {
        guard listenFD >= 0 else { return false }
        var err: Int32 = 0
        var len = socklen_t(MemoryLayout<Int32>.size)
        let rc = Darwin.getsockopt(listenFD, SOL_SOCKET, SO_ERROR, &err, &len)
        return rc == 0 && err == 0
    }

    private func startListening() throws {
        stateLock.lock()
        let wanted = heldPort > 0 ? heldPort : preferredPort
        stateLock.unlock()
        let candidates: [UInt16] = [wanted]

        var boundFD: Int32 = -1
        var chosenPort: UInt16 = 0

        for candidate in candidates {
            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            if fd < 0 { continue }

            var one: Int32 = 1
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

            let flags = Darwin.fcntl(fd, F_GETFL, 0)
            if flags >= 0 {
                _ = Darwin.fcntl(fd, F_SETFL, flags | O_NONBLOCK)
            }

            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = candidate.bigEndian
            addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

            let bindRC = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if bindRC != 0 || Darwin.listen(fd, 32) != 0 {
                Darwin.close(fd)
                continue
            }

            var actual = sockaddr_in()
            var actualLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let nameRC = withUnsafeMutablePointer(to: &actual) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.getsockname(fd, sockPtr, &actualLen)
                }
            }
            if nameRC != 0 {
                Darwin.close(fd)
                continue
            }

            boundFD = fd
            chosenPort = UInt16(bigEndian: actual.sin_port)
            break
        }

        guard boundFD >= 0, chosenPort > 0, wanted == 0 || chosenPort == wanted else {
            if boundFD >= 0 { Darwin.close(boundFD) }
            throw NSError(
                domain: "LocalAssetServer",
                code: 2,
                userInfo: [NSLocalizedDescriptionKey: "Failed to bind loopback HTTP asset socket"]
            )
        }

        let closedSemaphore = DispatchSemaphore(value: 0)
        let source = DispatchSource.makeReadSource(fileDescriptor: boundFD, queue: acceptQueue)
        source.setEventHandler { [weak self] in
            self?.acceptPendingConnections(on: boundFD)
        }
        source.setCancelHandler {
            Darwin.close(boundFD)
            closedSemaphore.signal()
        }

        stateLock.lock()
        self.listenFD = boundFD
        self._port = chosenPort
        self.heldPort = chosenPort
        self.acceptSource = source
        self.stopSemaphore = closedSemaphore
        stateLock.unlock()

        source.resume()
        acceptQueue.async { [weak self] in
            self?.acceptPendingConnections(on: boundFD)
        }
    }

    private func acceptPendingConnections(on serverFD: Int32) {
        while true {
            var peer = sockaddr_in()
            var peerLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFD = withUnsafeMutablePointer(to: &peer) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.accept(serverFD, sockPtr, &peerLen)
                }
            }
            if clientFD < 0 {
                let err = errno
                if err == EINTR || err == ECONNABORTED { continue }
                break
            }

            // Refuse any peer not strictly on 127.0.0.1.
            if UInt32(bigEndian: peer.sin_addr.s_addr) != UInt32(INADDR_LOOPBACK) {
                Darwin.close(clientFD)
                continue
            }

            stateLock.lock()
            let stillListening = self.listenFD == serverFD
            if stillListening {
                self.activeClientFDs.insert(clientFD)
            }
            stateLock.unlock()
            guard stillListening else {
                Darwin.close(clientFD)
                continue
            }

            connectionQueue.async { [weak self] in
                guard let self else {
                    Darwin.close(clientFD)
                    return
                }
                self.serveConnection(clientFD)
            }
        }
    }

    private func serveConnection(_ fd: Int32) {
        defer {
            stateLock.lock()
            activeClientFDs.remove(fd)
            stateLock.unlock()
            Darwin.close(fd)
        }

        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

        let flags = Darwin.fcntl(fd, F_GETFL, 0)
        if flags >= 0 && (flags & O_NONBLOCK) != 0 {
            _ = Darwin.fcntl(fd, F_SETFL, flags & ~O_NONBLOCK)
        }

        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        var requestBytes = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        let headerTerminator = Data([0x0d, 0x0a, 0x0d, 0x0a])

        while requestBytes.count < 16_384 {
            let readCount = Darwin.recv(fd, &chunk, chunk.count, 0)
            if readCount < 0 && errno == EINTR { continue }
            if readCount <= 0 { break }
            requestBytes.append(contentsOf: chunk[0..<readCount])
            if requestBytes.range(of: headerTerminator) != nil { break }
        }

        guard let headerEnd = requestBytes.range(of: headerTerminator)?.lowerBound,
              let headerText = String(data: requestBytes[..<headerEnd], encoding: .utf8),
              let requestLine = headerText.split(separator: "\r\n", omittingEmptySubsequences: false).first else {
            writeResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("bad request".utf8), includeBody: true)
            return
        }

        let parts = requestLine.split(separator: " ")
        guard parts.count >= 2 else {
            writeResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("bad request".utf8), includeBody: true)
            return
        }

        let method = String(parts[0])
        let rawTarget = String(parts[1])

        guard method == "GET" || method == "HEAD" else {
            writeResponse(fd: fd, status: "405 Method Not Allowed", contentType: "text/plain; charset=utf-8", extraHeaders: [("Allow", "GET, HEAD")], body: Data("method not allowed".utf8), includeBody: method != "HEAD")
            return
        }

        // Strict path admission: reject query strings, percent-encoded traversal, double slashes, or unpinned paths.
        guard !rawTarget.contains("?"),
              !rawTarget.contains("#"),
              !rawTarget.contains(".."),
              !rawTarget.contains("\\"),
              !rawTarget.contains("%"),
              rawTarget.hasPrefix("/") else {
            writeResponse(fd: fd, status: "404 Not Found", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("not found".utf8), includeBody: method != "HEAD")
            return
        }

        if rawTarget == Self.readyPath {
            writeResponse(fd: fd, status: "200 OK", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data(readyToken.utf8), includeBody: method == "GET")
            return
        }

        stateLock.lock()
        let readyNow = _isReady
        let activeGeneration = _generation
        if readyNow && activeGeneration > 0 && rawTarget == "/rapier.html" && method == "GET" {
            servedPageGenerations.insert(activeGeneration)
        }
        stateLock.unlock()

        guard readyNow && activeGeneration > 0 else {
            writeResponse(fd: fd, status: "503 Service Unavailable", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("not ready".utf8), includeBody: method != "HEAD")
            return
        }

        guard let asset = assetsByPath[rawTarget] else {
            writeResponse(fd: fd, status: "404 Not Found", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("not found".utf8), includeBody: method != "HEAD")
            return
        }

        var responseHeaders = asset.extraHeaders
        responseHeaders.append((Self.serverGenerationHeader, String(activeGeneration)))
        responseHeaders.append((Self.serverProofHeader, instanceProof))

        writeResponse(
            fd: fd,
            status: "200 OK",
            contentType: asset.contentType,
            extraHeaders: responseHeaders,
            body: asset.data,
            includeBody: method == "GET"
        )
    }

    private func writeResponse(
        fd: Int32,
        status: String,
        contentType: String,
        extraHeaders: [(String, String)],
        body: Data,
        includeBody: Bool
    ) {
        var headerLines = [
            "HTTP/1.1 \(status)",
            "Content-Type: \(contentType)",
            "Content-Length: \(body.count)",
            "Cache-Control: no-store",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
        ]
        for (name, value) in extraHeaders {
            headerLines.append("\(name): \(value)")
        }
        let headerString = headerLines.joined(separator: "\r\n") + "\r\n\r\n"
        guard sendAll(fd: fd, data: Data(headerString.utf8)) else { return }
        if includeBody && !body.isEmpty {
            _ = sendAll(fd: fd, data: body)
        }
    }

    private func sendAll(fd: Int32, data: Data) -> Bool {
        return data.withUnsafeBytes { rawBuffer -> Bool in
            guard let base = rawBuffer.baseAddress else { return true }
            var offset = 0
            while offset < data.count {
                let sent = Darwin.send(fd, base.advanced(by: offset), data.count - offset, 0)
                if sent <= 0 {
                    if errno == EINTR { continue }
                    return false
                }
                offset += sent
            }
            return true
        }
    }

    private static func loadVerifiedFile(at url: URL, expectedBytes: Int, expectedSha256: String) throws -> Data {
        let data = try Data(contentsOf: url)
        guard data.count == expectedBytes else {
            throw NSError(
                domain: "LocalAssetServer",
                code: 3,
                userInfo: [NSLocalizedDescriptionKey: "Bundled asset size mismatch for \(url.lastPathComponent)"]
            )
        }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard digest == expectedSha256.lowercased() else {
            throw NSError(
                domain: "LocalAssetServer",
                code: 4,
                userInfo: [NSLocalizedDescriptionKey: "Bundled asset SHA-256 mismatch for \(url.lastPathComponent)"]
            )
        }
        return data
    }
}
