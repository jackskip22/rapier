import CryptoKit
import Darwin
import Foundation

/// Loopback-only HTTP server (`127.0.0.1`) serving the SHA-256 verified `Opus.html` WebBundle,
/// bundled MPL-2.0 and third-party license notices, bounded range reads from `OpusFileStore`,
/// and capability-gated positional output chunk writes with zero external network traffic.
final class LocalAssetServer: @unchecked Sendable {
    struct Manifest: Decodable, Sendable {
        struct FilePin: Decodable, Sendable {
            let file: String
            let bytes: Int
            let sha256: String
        }

        let app: String
        let bundleId: String
        let version: String
        let marketingVersion: String
        let buildNumber: Int
        let mediabunnyVersion: String
        let mediabunnyLicense: String
        let html: FilePin
        let notices: [FilePin]
    }

    struct ServedAsset: Sendable {
        let data: Data
        let contentType: String
        let extraHeaders: [(String, String)]
    }

    static let pageCSP = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src 'self' data: blob:; font-src data:; media-src 'self' blob:; connect-src 'self' blob:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

    /// Dedicated fixed loopback port for Opus Converter (`47191`, sibling to Watercolor's `47190`)
    /// so `localStorage` preferences remain bound to one stable origin across launches.
    static let fixedPort: UInt16 = 47191
    static let readyPath = "/.opus-ready"
    static let requiredNoticeFiles: [String] = ["MPL-2.0.txt", "THIRD_PARTY_NOTICES.txt"]

    private static let claimedPortsLock = NSLock()
    // Guarded by claimedPortsLock on every read and write.
    nonisolated(unsafe) private static var claimedPorts: Set<UInt16> = []

    let bundleDirectory: URL
    let manifest: Manifest
    let preferredPort: UInt16
    let allowEphemeralFallback: Bool
    let fileStore: OpusFileStore

    private(set) var port: UInt16 = 0
    private var heldPort: UInt16 = 0
    private var claimedInProcessPort: UInt16 = 0
    private(set) var isReady = false
    private(set) var generation = 0
    private var lastProbeSuccessUptime: TimeInterval = 0
    private let readyToken = UUID().uuidString

    private let stateLock = NSLock()
    private let assetLock = NSLock()
    private var assetsByPath: [String: ServedAsset] = [:]
    private var didLoadHtmlAsset = false
    private var listenFD: Int32 = -1
    private var acceptSource: DispatchSourceRead?
    private let acceptQueue = DispatchQueue(label: "app.opusconverter.asset-accept", qos: .userInitiated)
    private let connectionQueue = DispatchQueue(
        label: "app.opusconverter.asset-io",
        qos: .userInitiated,
        attributes: .concurrent
    )

    init(
        bundleDirectory: URL? = nil,
        port: UInt16 = LocalAssetServer.fixedPort,
        fileStore: OpusFileStore = OpusFileStore(),
        startImmediately: Bool = true,
        allowEphemeralFallback: Bool = true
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
        self.allowEphemeralFallback = allowEphemeralFallback
        self.fileStore = fileStore

        let manifestURL = resolvedDir.appendingPathComponent("manifest.json", isDirectory: false)
        let manifestData = try Data(contentsOf: manifestURL)
        let decoded = try JSONDecoder().decode(Manifest.self, from: manifestData)
        self.manifest = decoded

        guard decoded.html.file == "Opus.html", decoded.html.bytes > 0 else {
            throw NSError(
                domain: "LocalAssetServer",
                code: 6,
                userInfo: [NSLocalizedDescriptionKey: "Bundled WebBundle manifest is missing a valid Opus.html entry"]
            )
        }

        let htmlURL = resolvedDir.appendingPathComponent(decoded.html.file, isDirectory: false)
        guard FileManager.default.fileExists(atPath: htmlURL.path) else {
            throw NSError(
                domain: "LocalAssetServer",
                code: 6,
                userInfo: [NSLocalizedDescriptionKey: "Missing bundled Opus.html resource"]
            )
        }

        var table: [String: ServedAsset] = [:]
        for notice in decoded.notices {
            let noticeURL = resolvedDir.appendingPathComponent(notice.file, isDirectory: false)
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

        for requiredNotice in Self.requiredNoticeFiles {
            guard let noticeAsset = table["/" + requiredNotice], !noticeAsset.data.isEmpty else {
                throw NSError(
                    domain: "LocalAssetServer",
                    code: 6,
                    userInfo: [NSLocalizedDescriptionKey: "Missing required bundled notice resource: \(requiredNotice)"]
                )
            }
        }

        self.assetsByPath = table
        if startImmediately {
            try ensureHtmlAssetLoaded()
            try ensureReady()
        }
    }

    deinit {
        stop()
    }

    var origin: String {
        stateLock.lock()
        let activePort = port > 0 ? port : preferredPort
        stateLock.unlock()
        return "http://127.0.0.1:\(activePort)"
    }

    var pageURL: URL {
        stateLock.lock()
        let currentPort = port
        stateLock.unlock()
        return Self.buildLoopbackPageURL(port: currentPort)
    }

    static func buildLoopbackPageURL(port: UInt16) -> URL {
        var components = URLComponents()
        components.scheme = "http"
        components.host = "127.0.0.1"
        if port > 0 {
            components.port = Int(port)
        }
        components.path = "/Opus.html"
        return components.url ?? URL(fileURLWithPath: "/Opus.html")
    }

    func noticeText(named fileName: String) -> String? {
        guard let asset = servedAsset(forPath: "/" + fileName) else { return nil }
        return String(data: asset.data, encoding: .utf8)
    }

    private func servedAsset(forPath path: String) -> ServedAsset? {
        assetLock.lock()
        defer { assetLock.unlock() }
        return assetsByPath[path]
    }

    /// Releases the in-memory copy of `Opus.html` on memory pressure after `WKWebView` has loaded the page.
    /// Any subsequent reload or `ensureReady()` transparently re-reads and re-verifies SHA-256 from the app bundle.
    func releaseCachedHtmlAsset() {
        assetLock.lock()
        assetsByPath.removeValue(forKey: "/Opus.html")
        didLoadHtmlAsset = false
        assetLock.unlock()
    }

    var hasCachedHtmlAsset: Bool {
        assetLock.lock()
        defer { assetLock.unlock() }
        return didLoadHtmlAsset && assetsByPath["/Opus.html"] != nil
    }

    private func ensureHtmlAssetLoaded() throws {
        assetLock.lock()
        if didLoadHtmlAsset {
            assetLock.unlock()
            return
        }
        assetLock.unlock()

        let htmlData = try Self.loadVerifiedFile(
            at: bundleDirectory.appendingPathComponent(manifest.html.file, isDirectory: false),
            expectedBytes: manifest.html.bytes,
            expectedSha256: manifest.html.sha256
        )
        let htmlAsset = ServedAsset(
            data: htmlData,
            contentType: "text/html; charset=utf-8",
            extraHeaders: [("Content-Security-Policy", Self.pageCSP)]
        )

        assetLock.lock()
        assetsByPath["/Opus.html"] = htmlAsset
        didLoadHtmlAsset = true
        assetLock.unlock()
    }

    @discardableResult
    func ensureReady() throws -> Int {
        try ensureHtmlAssetLoaded()
        let now = ProcessInfo.processInfo.systemUptime
        stateLock.lock()
        let active = listenFD >= 0 && isSocketHealthyLocked()
        let recentlyVerified = isReady && active && lastProbeSuccessUptime > 0 && (now - lastProbeSuccessUptime) < 2.0
        let currentGen = generation
        stateLock.unlock()
        if recentlyVerified {
            return currentGen
        }
        if active, probe() {
            stateLock.lock()
            isReady = true
            lastProbeSuccessUptime = ProcessInfo.processInfo.systemUptime
            let gen = generation
            stateLock.unlock()
            return gen
        }
        stop()
        do {
            try startListening()
        } catch {
            setReady(false)
            throw error
        }
        guard probe() else {
            stop()
            throw NSError(
                domain: "LocalAssetServer",
                code: 5,
                userInfo: [NSLocalizedDescriptionKey: "The loopback socket did not answer its readiness probe"]
            )
        }
        stateLock.lock()
        generation += 1
        isReady = true
        lastProbeSuccessUptime = ProcessInfo.processInfo.systemUptime
        let current = generation
        stateLock.unlock()
        return current
    }

    func stop() {
        stateLock.lock()
        isReady = false
        lastProbeSuccessUptime = 0
        let releasedPort = claimedInProcessPort
        claimedInProcessPort = 0
        let source = acceptSource
        acceptSource = nil
        let fd = listenFD
        listenFD = -1
        stateLock.unlock()

        if releasedPort > 0 {
            Self.unclaimPortInProcess(releasedPort)
        }
        if let source {
            source.cancel()
        } else if fd >= 0 {
            Darwin.close(fd)
        }
    }

    private static func isPortClaimedInProcess(_ candidate: UInt16) -> Bool {
        guard candidate > 0 else { return false }
        claimedPortsLock.lock()
        defer { claimedPortsLock.unlock() }
        return claimedPorts.contains(candidate)
    }

    private static func claimPortInProcess(_ candidate: UInt16) {
        guard candidate > 0 else { return }
        claimedPortsLock.lock()
        claimedPorts.insert(candidate)
        claimedPortsLock.unlock()
    }

    private static func unclaimPortInProcess(_ candidate: UInt16) {
        guard candidate > 0 else { return }
        claimedPortsLock.lock()
        claimedPorts.remove(candidate)
        claimedPortsLock.unlock()
    }

    private func setReady(_ ready: Bool) {
        stateLock.lock()
        isReady = ready
        stateLock.unlock()
    }


    private func isSocketHealthyLocked() -> Bool {
        guard listenFD >= 0 else { return false }
        var err: Int32 = 0
        var len = socklen_t(MemoryLayout<Int32>.size)
        let rc = Darwin.getsockopt(listenFD, SOL_SOCKET, SO_ERROR, &err, &len)
        return rc == 0 && err == 0
    }

    private func probe() -> Bool {
        stateLock.lock()
        let target = port
        stateLock.unlock()
        guard target > 0 else { return false }

        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else { return false }
        defer { Darwin.close(fd) }

        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        var timeout = timeval(tv_sec: 5, tv_usec: 0)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = target.bigEndian
        addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

        var rc: Int32 = -1
        while true {
            rc = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if rc == 0 || errno != EINTR { break }
        }
        guard rc == 0 else { return false }

        let request = "GET \(Self.readyPath) HTTP/1.1\r\nHost: 127.0.0.1:\(target)\r\nConnection: close\r\n\r\n"
        guard sendAll(fd: fd, data: Data(request.utf8)) else { return false }

        var response = Data()
        var chunk = [UInt8](repeating: 0, count: 1024)
        while response.count < 8192 {
            let count = Darwin.recv(fd, &chunk, chunk.count, 0)
            if count < 0 {
                if errno == EINTR { continue }
                break
            }
            if count == 0 { break }
            response.append(contentsOf: chunk[0..<count])
        }
        guard let text = String(data: response, encoding: .utf8),
              text.hasPrefix("HTTP/1.1 200 "),
              let split = text.range(of: "\r\n\r\n") else { return false }
        return String(text[split.upperBound...]) == readyToken
    }

    private func startListening() throws {
        stateLock.lock()
        let requestedPort = heldPort > 0 ? heldPort : preferredPort
        stateLock.unlock()

        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw NSError(domain: "LocalAssetServer", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to allocate loopback socket"])
        }

        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

        let flags = Darwin.fcntl(fd, F_GETFL, 0)
        if flags >= 0 {
            _ = Darwin.fcntl(fd, F_SETFL, flags | O_NONBLOCK)
        }

        // If another live scene in this process already owns `requestedPort`, skip straight to an ephemeral loopback port.
        var effectiveWanted: UInt16 = (requestedPort != 0 && allowEphemeralFallback && Self.isPortClaimedInProcess(requestedPort))
            ? 0
            : requestedPort

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = effectiveWanted.bigEndian
        addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

        var bindRC: Int32 = -1
        let maxBindAttempts = effectiveWanted != 0 ? (allowEphemeralFallback ? 2 : 10) : 1
        for attempt in 0..<maxBindAttempts {
            bindRC = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            if bindRC == 0 { break }
            if errno != EADDRINUSE || attempt + 1 == maxBindAttempts { break }
            usleep(25_000)
        }
        if bindRC != 0, errno == EADDRINUSE, effectiveWanted != 0, allowEphemeralFallback {
            effectiveWanted = 0
            addr.sin_port = 0
            bindRC = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
        }
        guard bindRC == 0, Darwin.listen(fd, 64) == 0 else {
            Darwin.close(fd)
            throw NSError(domain: "LocalAssetServer", code: 2, userInfo: [NSLocalizedDescriptionKey: "Failed to bind loopback HTTP socket"])
        }

        var actual = sockaddr_in()
        var actualLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameRC = withUnsafeMutablePointer(to: &actual) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.getsockname(fd, sockPtr, &actualLen)
            }
        }
        let chosenPort = UInt16(bigEndian: actual.sin_port)
        guard nameRC == 0, chosenPort > 0, effectiveWanted == 0 || chosenPort == effectiveWanted else {
            Darwin.close(fd)
            throw NSError(domain: "LocalAssetServer", code: 2, userInfo: [NSLocalizedDescriptionKey: "Loopback socket port mismatch"])
        }

        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: acceptQueue)
        source.setEventHandler { [weak self] in
            self?.acceptPendingConnections(on: fd)
        }
        source.setCancelHandler {
            Darwin.close(fd)
        }

        Self.claimPortInProcess(chosenPort)
        stateLock.lock()
        self.listenFD = fd
        self.port = chosenPort
        self.heldPort = chosenPort
        self.claimedInProcessPort = chosenPort
        self.acceptSource = source
        stateLock.unlock()

        source.resume()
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
                if errno == EINTR { continue }
                break
            }
            if UInt32(bigEndian: peer.sin_addr.s_addr) != UInt32(INADDR_LOOPBACK) {
                Darwin.close(clientFD)
                continue
            }
            connectionQueue.async { [weak self] in
                self?.serveConnection(clientFD)
            }
        }
    }

    private static let maxKeepAliveRequests = 256

    private func setSocketReceiveTimeout(fd: Int32, seconds: Int) {
        var timeout = timeval(tv_sec: seconds, tv_usec: 0)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
    }

    private func serveConnection(_ fd: Int32) {
        defer {
            _ = Darwin.shutdown(fd, SHUT_WR)
            Darwin.close(fd)
        }

        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        _ = Darwin.setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &one, socklen_t(MemoryLayout<Int32>.size))

        let flags = Darwin.fcntl(fd, F_GETFL, 0)
        if flags >= 0 && (flags & O_NONBLOCK) != 0 {
            _ = Darwin.fcntl(fd, F_SETFL, flags & ~O_NONBLOCK)
        }

        var sendTimeout = timeval(tv_sec: 30, tv_usec: 0)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &sendTimeout, socklen_t(MemoryLayout<timeval>.size))

        let headerEndMarker = Data([0x0d, 0x0a, 0x0d, 0x0a])
        var carryover = Data()
        var chunk = [UInt8](repeating: 0, count: 4096)
        var requestsHandled = 0

        while requestsHandled < Self.maxKeepAliveRequests {
            setSocketReceiveTimeout(fd: fd, seconds: requestsHandled == 0 ? 30 : 2)
            var receivedFollowUpBytes = false

            while carryover.range(of: headerEndMarker) == nil && carryover.count < 16_384 {
                let n = Darwin.recv(fd, &chunk, chunk.count, 0)
                if n < 0 {
                    if errno == EINTR { continue }
                    break
                }
                if n == 0 { break }
                if requestsHandled > 0 && !receivedFollowUpBytes {
                    receivedFollowUpBytes = true
                    setSocketReceiveTimeout(fd: fd, seconds: 30)
                }
                carryover.append(contentsOf: chunk[0..<n])
            }

            if carryover.isEmpty {
                return
            }

            guard let markerRange = carryover.range(of: headerEndMarker),
                  let headerText = String(data: carryover[..<markerRange.lowerBound], encoding: .utf8) else {
                _ = writeResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("bad request".utf8), includeBody: true, keepAlive: false)
                return
            }

            let remainder = Data(carryover[markerRange.upperBound...])
            carryover = Data()

            let lines = headerText.components(separatedBy: "\r\n")
            guard let requestLine = lines.first else {
                _ = writeResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("bad request".utf8), includeBody: true, keepAlive: false)
                return
            }
            let reqParts = requestLine.split(separator: " ")
            guard reqParts.count >= 2 else {
                _ = writeResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("bad request".utf8), includeBody: true, keepAlive: false)
                return
            }

            let method = String(reqParts[0])
            let rawTarget = String(reqParts[1])
            let httpVersion = reqParts.count >= 3 ? String(reqParts[2]) : "HTTP/1.0"
            var headers: [String: String] = [:]
            for line in lines.dropFirst() where !line.isEmpty {
                if let colon = line.firstIndex(of: ":") {
                    let name = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
                    let val = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
                    headers[name] = val
                }
            }

            let clientWantsClose = headers["connection"]?.lowercased().contains("close") == true
            let canKeepAlive = httpVersion == "HTTP/1.1"
                && !clientWantsClose
                && (requestsHandled + 1) < Self.maxKeepAliveRequests

            guard !rawTarget.contains("#"),
                  !rawTarget.contains(".."),
                  !rawTarget.contains("\\"),
                  !rawTarget.contains("%"),
                  rawTarget.hasPrefix("/") else {
                _ = writeResponse(fd: fd, status: "404 Not Found", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("not found".utf8), includeBody: method != "HEAD", keepAlive: false)
                return
            }

            let splitTarget = rawTarget.split(separator: "?", maxSplits: 1, omittingEmptySubsequences: false)
            let pathOnly = String(splitTarget[0])
            let queryString = splitTarget.count > 1 ? String(splitTarget[1]) : ""

            if pathOnly == Self.readyPath && (method == "GET" || method == "HEAD") && queryString.isEmpty {
                _ = writeResponse(fd: fd, status: "200 OK", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data(readyToken.utf8), includeBody: method == "GET", keepAlive: false)
                return
            }

            // Positional output chunk endpoint: POST /outputs/<32-hex>/chunk?offset=N
            if let outputToken = Self.matchOutputChunkPath(pathOnly), method == "POST" {
                setSocketReceiveTimeout(fd: fd, seconds: 30)
                let outcome = handleOutputChunkPost(
                    fd: fd,
                    token: outputToken,
                    query: queryString,
                    headers: headers,
                    initialBody: remainder,
                    keepAlive: canKeepAlive
                )
                guard outcome.keepConnectionOpen else { return }
                carryover = outcome.nextCarryover
                requestsHandled += 1
                continue
            }

            // Streaming input range endpoint: GET /imports/<32-hex>/media?start=N&end=N
            if let importToken = Self.matchImportMediaPath(pathOnly), method == "GET" || method == "HEAD" {
                carryover = remainder
                let keepOpen = handleImportRangeRequest(
                    fd: fd,
                    token: importToken,
                    query: queryString,
                    includeBody: method == "GET",
                    keepAlive: canKeepAlive
                )
                guard keepOpen else { return }
                requestsHandled += 1
                continue
            }

            guard method == "GET" || method == "HEAD" else {
                _ = writeResponse(fd: fd, status: "405 Method Not Allowed", contentType: "text/plain; charset=utf-8", extraHeaders: [("Allow", "GET, HEAD, POST")], body: Data("method not allowed".utf8), includeBody: method != "HEAD", keepAlive: false)
                return
            }

            if pathOnly == "/Opus.html", queryString.isEmpty, servedAsset(forPath: pathOnly) == nil {
                try? ensureHtmlAssetLoaded()
            }

            guard queryString.isEmpty, let asset = servedAsset(forPath: pathOnly) else {
                _ = writeResponse(fd: fd, status: "404 Not Found", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("not found".utf8), includeBody: method != "HEAD", keepAlive: false)
                return
            }

            // Static page and license resources are fetched once per launch; closing the socket prevents
            // WKWebView's out-of-process networking pool from reusing a stale keep-alive connection across restarts.
            _ = writeResponse(
                fd: fd,
                status: "200 OK",
                contentType: asset.contentType,
                extraHeaders: asset.extraHeaders,
                body: asset.data,
                includeBody: method == "GET",
                keepAlive: false
            )
            return
        }
    }

    private func handleImportRangeRequest(
        fd: Int32,
        token: String,
        query: String,
        includeBody: Bool,
        keepAlive: Bool
    ) -> Bool {
        let params = Self.parseQuery(query)
        guard let startStr = params["start"], let start = Int64(startStr),
              let endStr = params["end"], let end = Int64(endStr) else {
            _ = writeResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("invalid range query".utf8), includeBody: includeBody, keepAlive: false)
            return false
        }
        do {
            let result = try fileStore.readImportWindow(token: token, start: start, end: end)
            let sent = writeResponse(
                fd: fd,
                status: "200 OK",
                contentType: "application/octet-stream",
                extraHeaders: [("X-Opus-Range", "\(start)-\(result.actualEnd)/\(result.totalSize)")],
                body: result.data,
                includeBody: includeBody,
                keepAlive: keepAlive
            )
            return sent && keepAlive
        } catch OpusFileStoreError.unknownToken {
            _ = writeResponse(fd: fd, status: "404 Not Found", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("unknown import token".utf8), includeBody: includeBody, keepAlive: false)
            return false
        } catch OpusFileStoreError.invalidRange {
            _ = writeResponse(fd: fd, status: "416 Range Not Satisfiable", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("range not satisfiable".utf8), includeBody: includeBody, keepAlive: false)
            return false
        } catch {
            _ = writeResponse(fd: fd, status: "500 Internal Server Error", contentType: "text/plain; charset=utf-8", extraHeaders: [], body: Data("read error".utf8), includeBody: includeBody, keepAlive: false)
            return false
        }
    }

    private func handleOutputChunkPost(
        fd: Int32,
        token: String,
        query: String,
        headers: [String: String],
        initialBody: Data,
        keepAlive: Bool
    ) -> (keepConnectionOpen: Bool, nextCarryover: Data) {
        guard fileStore.verifyCapabilityToken(headers["x-opus-token"]) else {
            _ = writeResponse(fd: fd, status: "403 Forbidden", contentType: "application/json", extraHeaders: [], body: Data("{\"error\":\"forbidden\"}".utf8), includeBody: true, keepAlive: false)
            return (false, Data())
        }
        let params = Self.parseQuery(query)
        guard let offsetStr = params["offset"], let offset = Int64(offsetStr), offset >= 0,
              let lenStr = headers["content-length"], let contentLength = Int(lenStr),
              contentLength >= 1, contentLength <= OpusFileStore.maxOutputChunkBytes else {
            _ = writeResponse(fd: fd, status: "400 Bad Request", contentType: "application/json", extraHeaders: [], body: Data("{\"error\":\"invalid_chunk\"}".utf8), includeBody: true, keepAlive: false)
            return (false, Data())
        }

        var body = Data(capacity: contentLength)
        let nextCarryover: Data
        if initialBody.count >= contentLength {
            body.append(initialBody.prefix(contentLength))
            nextCarryover = Data(initialBody.dropFirst(contentLength))
        } else {
            body.append(initialBody)
            nextCarryover = Data()
            var scratch = [UInt8](repeating: 0, count: 32_768)
            while body.count < contentLength {
                let needed = min(scratch.count, contentLength - body.count)
                let n = Darwin.recv(fd, &scratch, needed, 0)
                if n <= 0 {
                    if errno == EINTR { continue }
                    break
                }
                body.append(contentsOf: scratch[0..<n])
            }
        }
        guard body.count == contentLength else {
            _ = writeResponse(fd: fd, status: "400 Bad Request", contentType: "application/json", extraHeaders: [], body: Data("{\"error\":\"truncated_chunk\"}".utf8), includeBody: true, keepAlive: false)
            return (false, Data())
        }

        do {
            let endOffset = try fileStore.writeOutputChunk(token: token, offset: offset, data: body)
            let reply = Data("{\"offset\":\(endOffset)}".utf8)
            let sent = writeResponse(fd: fd, status: "200 OK", contentType: "application/json", extraHeaders: [], body: reply, includeBody: true, keepAlive: keepAlive)
            return (sent && keepAlive, nextCarryover)
        } catch {
            let isStorageError: Bool
            if case OpusFileStoreError.writeFailed = error {
                isStorageError = true
            } else {
                isStorageError = false
            }
            let statusLine = isStorageError ? "507 Insufficient Storage" : "409 Conflict"
            let payload: [String: String] = [
                "error": "write_failed",
                "message": error.localizedDescription,
            ]
            let bodyData = (try? JSONSerialization.data(withJSONObject: payload))
                ?? Data("{\"error\":\"write_failed\"}".utf8)
            _ = writeResponse(fd: fd, status: statusLine, contentType: "application/json", extraHeaders: [], body: bodyData, includeBody: true, keepAlive: false)
            return (false, Data())
        }
    }

    private static func matchImportMediaPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 3, parts[0] == "imports", parts[2] == "media", isHexToken32(parts[1]) else {
            return nil
        }
        return String(parts[1])
    }

    private static func matchOutputChunkPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 3, parts[0] == "outputs", parts[2] == "chunk", isHexToken32(parts[1]) else {
            return nil
        }
        return String(parts[1])
    }

    private static func isHexToken32(_ sub: Substring) -> Bool {
        guard sub.count == 32 else { return false }
        for b in sub.utf8 {
            let isDigit = b >= 0x30 && b <= 0x39
            let isLowerHex = b >= 0x61 && b <= 0x66
            if !isDigit && !isLowerHex { return false }
        }
        return true
    }

    private static func parseQuery(_ query: String) -> [String: String] {
        guard !query.isEmpty else { return [:] }
        var out: [String: String] = [:]
        for pair in query.split(separator: "&") {
            let kv = pair.split(separator: "=", maxSplits: 1, omittingEmptySubsequences: false)
            if kv.count == 2 {
                out[String(kv[0])] = String(kv[1])
            }
        }
        return out
    }

    @discardableResult
    private func writeResponse(
        fd: Int32,
        status: String,
        contentType: String,
        extraHeaders: [(String, String)],
        body: Data,
        includeBody: Bool,
        keepAlive: Bool
    ) -> Bool {
        var headerLines = [
            "HTTP/1.1 \(status)",
            "Content-Type: \(contentType)",
            "Content-Length: \(body.count)",
            "Cache-Control: no-store",
            "X-Content-Type-Options: nosniff",
            keepAlive ? "Connection: keep-alive" : "Connection: close",
        ]
        if keepAlive {
            headerLines.append("Keep-Alive: timeout=2, max=\(Self.maxKeepAliveRequests)")
        }
        for (name, value) in extraHeaders {
            headerLines.append("\(name): \(value)")
        }
        let headerString = headerLines.joined(separator: "\r\n") + "\r\n\r\n"
        guard sendAll(fd: fd, data: Data(headerString.utf8)) else { return false }
        if includeBody && !body.isEmpty {
            return sendAll(fd: fd, data: body)
        }
        return true
    }

    private func sendAll(fd: Int32, data: Data) -> Bool {
        data.withUnsafeBytes { rawBuffer -> Bool in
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
