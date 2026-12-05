// SPDX-License-Identifier: MIT
// Off-main-thread loopback HTTP/1.1 server (`127.0.0.1`, ephemeral port by default) serving the
// SHA-256 verified `EngineWeb` bundle on a W3C Secure Context (`isSecureContext === true` so WebGPU
// and WebAssembly SIMD run at full speed) and streaming binary job inputs (`GET /s/<token>/in/<id>`)
// and outputs (`POST /s/<token>/out/<id>/<kind>`) with zero base64 overhead.
import CryptoKit
import Darwin
import Foundation

final class JXLLoopbackServer: @unchecked Sendable {
    struct Manifest: Decodable, Sendable {
        struct Pin: Decodable, Sendable {
            let path: String
            let bytes: Int
            let sha256: String
        }
        struct ModulePin: Decodable, Sendable {
            let id: String
            let path: String
            let bytes: Int
            let sha256: String
        }

        let app: String
        let bundleId: String
        let packageName: String
        let packageVersion: String
        let marketingVersion: String
        let buildNumber: Int
        let carriedModules: [String]
        let hostFiles: [Pin]
        let modules: [ModulePin]
        let notices: [Pin]
    }

    enum PayloadSource: Sendable {
        case data(Data)
        case file(URL, byteCount: Int)

        var contentLength: Int {
            switch self {
            case .data(let d): return d.count
            case .file(_, let count): return count
            }
        }
    }

    private enum JobLifecycleState {
        case active
        case settled
        case cancelled
        case rejected
    }

    private struct JobSlot {
        var state: JobLifecycleState
        let expectedOutputs: Set<String>
        let maxOutputBytes: Int
        var reservedBytes: Int
        var seenOutputs: Set<String>
        var inFlightChunked: Bool
    }

    private enum PostFraming {
        case exactLength(Int)
        case chunked
    }

    private enum AdmissionResult {
        case admitted(remainingBudget: Int)
        case refused(status: String)
    }

    private enum BodyReadResult {
        case ok(Data)
        case malformed
        case tooLarge
        case cancelled
    }

    static let defaultMaxJobOutputBytes: Int = 512 * 1_048_576
    static let pageCSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob:; img-src 'self' blob: data:; media-src 'self' blob:; base-uri 'none'; frame-ancestors 'none'"

    let bundleDirectory: URL
    let manifest: Manifest
    let capabilityToken: String
    private(set) var port: UInt16 = 0

    private struct StaticAsset {
        let data: Data
        let contentType: String
        let extraHeaders: [(String, String)]
    }

    private let stateLock = NSLock()
    private var staticAssets: [String: StaticAsset] = [:]
    private var inputs: [String: PayloadSource] = [:]
    private var outputs: [String: Data] = [:]
    private var jobs: [String: JobSlot] = [:]
    private var closedJobOrder: [String] = []
    private let maxClosedJobHistory = 256
    private var listenFD: Int32 = -1
    private var acceptSource: DispatchSourceRead?
    private let acceptQueue = DispatchQueue(label: "app.jpegxl.loopback-accept", qos: .userInitiated)
    private let ioQueue = DispatchQueue(label: "app.jpegxl.loopback-io", qos: .userInitiated, attributes: .concurrent)

    init(bundleDirectory: URL? = nil, preferredPort: UInt16 = 0) throws {
        let resolvedDir: URL
        if let bundleDirectory {
            resolvedDir = bundleDirectory
        } else if let url = Bundle.main.url(forResource: "EngineWeb", withExtension: nil) {
            resolvedDir = url
        } else {
            throw JXLError(code: "JXL_BRIDGE", message: "Missing bundled EngineWeb directory (run `node ios-jpegxl/stage-jxl.mjs`).")
        }
        self.bundleDirectory = resolvedDir

        var randomBytes = [UInt8](repeating: 0, count: 24)
        _ = SecRandomCopyBytes(kSecRandomDefault, randomBytes.count, &randomBytes)
        self.capabilityToken = randomBytes.map { String(format: "%02x", $0) }.joined()

        let manifestURL = resolvedDir.appendingPathComponent("manifest.json", isDirectory: false)
        guard FileManager.default.fileExists(atPath: manifestURL.path) else {
            throw JXLError(code: "JXL_BRIDGE", message: "Missing EngineWeb/manifest.json (run `node ios-jpegxl/stage-jxl.mjs`).")
        }
        let manifestData = try Data(contentsOf: manifestURL)
        let decoded = try JSONDecoder().decode(Manifest.self, from: manifestData)
        self.manifest = decoded

        var table: [String: StaticAsset] = [:]
        for pin in decoded.hostFiles {
            let fileURL = resolvedDir.appendingPathComponent(pin.path, isDirectory: false)
            let bytes = try Self.loadVerifiedFile(at: fileURL, expectedBytes: pin.bytes, expectedSha256: pin.sha256)
            let isHTML = pin.path.hasSuffix(".html")
            table["/" + pin.path] = StaticAsset(
                data: bytes,
                contentType: Self.mimeType(for: pin.path),
                extraHeaders: isHTML ? [("Content-Security-Policy", Self.pageCSP)] : []
            )
        }
        for mod in decoded.modules {
            let fileURL = resolvedDir.appendingPathComponent(mod.path, isDirectory: false)
            let bytes = try Self.loadVerifiedFile(at: fileURL, expectedBytes: mod.bytes, expectedSha256: mod.sha256)
            table["/" + mod.path] = StaticAsset(
                data: bytes,
                contentType: "text/javascript; charset=utf-8",
                extraHeaders: []
            )
        }
        for notice in decoded.notices {
            let fileURL = resolvedDir.appendingPathComponent(notice.path, isDirectory: false)
            if FileManager.default.fileExists(atPath: fileURL.path) {
                let bytes = try Self.loadVerifiedFile(at: fileURL, expectedBytes: notice.bytes, expectedSha256: notice.sha256)
                table["/" + notice.path] = StaticAsset(
                    data: bytes,
                    contentType: "text/plain; charset=utf-8",
                    extraHeaders: []
                )
            }
        }
        self.staticAssets = table
        try startListening(preferredPort: preferredPort)
    }

    deinit {
        stop()
    }

    var origin: String {
        stateLock.lock()
        defer { stateLock.unlock() }
        return "http://127.0.0.1:\(port)"
    }

    var pageURL: URL {
        URL(string: "\(origin)/s/\(capabilityToken)/encoder.html")!
    }

    func beginJob(
        id: String,
        expectedOutputs: Set<String>,
        maxOutputBytes: Int = JXLLoopbackServer.defaultMaxJobOutputBytes
    ) {
        let clampedLimit = max(0, min(maxOutputBytes, Self.defaultMaxJobOutputBytes))
        stateLock.lock()
        purgeJobOutputsLocked(jobId: id)
        closedJobOrder.removeAll { $0 == id }
        jobs[id] = JobSlot(
            state: .active,
            expectedOutputs: expectedOutputs,
            maxOutputBytes: clampedLimit,
            reservedBytes: 0,
            seenOutputs: [],
            inFlightChunked: false
        )
        stateLock.unlock()
    }

    func settleJob(id: String) {
        stateLock.lock()
        if var slot = jobs[id] {
            if slot.state == .active {
                slot.state = .settled
            }
            slot.inFlightChunked = false
            jobs[id] = slot
            recordClosedJobLocked(jobId: id)
        }
        stateLock.unlock()
    }

    func cancelJob(id: String) {
        stateLock.lock()
        purgeJobInputsLocked(jobId: id)
        purgeJobOutputsLocked(jobId: id)
        if var slot = jobs[id] {
            slot.state = .cancelled
            slot.reservedBytes = 0
            slot.inFlightChunked = false
            jobs[id] = slot
        } else {
            jobs[id] = JobSlot(
                state: .cancelled,
                expectedOutputs: [],
                maxOutputBytes: 0,
                reservedBytes: 0,
                seenOutputs: [],
                inFlightChunked: false
            )
        }
        recordClosedJobLocked(jobId: id)
        stateLock.unlock()
    }

    func registerInput(key: String, source: PayloadSource) {
        stateLock.lock()
        inputs[key] = source
        stateLock.unlock()
    }

    func removeInput(key: String) {
        stateLock.lock()
        inputs.removeValue(forKey: key)
        stateLock.unlock()
    }

    func takeOutput(jobId: String, kind: String) -> Data? {
        stateLock.lock()
        defer { stateLock.unlock() }
        guard let slot = jobs[jobId] else { return nil }
        guard slot.state == .active || slot.state == .settled else { return nil }
        guard slot.expectedOutputs.contains(kind) else { return nil }
        return outputs.removeValue(forKey: "\(jobId)/\(kind)")
    }

    func clearJobBuffers(jobId: String) {
        stateLock.lock()
        purgeJobInputsLocked(jobId: jobId)
        purgeJobOutputsLocked(jobId: jobId)
        if var slot = jobs[jobId] {
            if slot.state == .active {
                slot.state = .settled
            }
            slot.reservedBytes = 0
            slot.inFlightChunked = false
            jobs[jobId] = slot
            recordClosedJobLocked(jobId: jobId)
        }
        stateLock.unlock()
    }

    var heldPayloadCount: Int {
        stateLock.lock()
        defer { stateLock.unlock() }
        return inputs.count + outputs.count
    }

    func ensureListening() {
        stateLock.lock()
        let healthy = listenFD >= 0 && isSocketHealthyLocked()
        let previousPort = port
        stateLock.unlock()
        if !healthy {
            stop()
            try? startListening(preferredPort: previousPort)
        }
    }

    func stop() {
        stateLock.lock()
        let src = acceptSource
        acceptSource = nil
        let fd = listenFD
        listenFD = -1
        inputs.removeAll()
        outputs.removeAll()
        jobs.removeAll()
        closedJobOrder.removeAll()
        stateLock.unlock()

        if let src {
            src.cancel()
        } else if fd >= 0 {
            Darwin.close(fd)
        }
    }

    // MARK: - Job State Helpers

    private func purgeJobInputsLocked(jobId: String) {
        inputs.removeValue(forKey: jobId)
        inputs.removeValue(forKey: "\(jobId).icc")
        inputs.removeValue(forKey: "\(jobId).exif")
        inputs.removeValue(forKey: "\(jobId).jxl")
    }

    private func purgeJobOutputsLocked(jobId: String) {
        let prefix = "\(jobId)/"
        let matchingKeys = outputs.keys.filter { $0.hasPrefix(prefix) }
        for key in matchingKeys {
            outputs.removeValue(forKey: key)
        }
    }

    private func poisonActiveJobLocked(jobId: String) {
        guard var slot = jobs[jobId], slot.state == .active else { return }
        purgeJobOutputsLocked(jobId: jobId)
        slot.state = .rejected
        slot.reservedBytes = 0
        slot.inFlightChunked = false
        jobs[jobId] = slot
        recordClosedJobLocked(jobId: jobId)
    }

    private func recordClosedJobLocked(jobId: String) {
        closedJobOrder.removeAll { $0 == jobId }
        closedJobOrder.append(jobId)
        while closedJobOrder.count > maxClosedJobHistory {
            let evicted = closedJobOrder.removeFirst()
            if let slot = jobs[evicted], slot.state != .active {
                jobs.removeValue(forKey: evicted)
            }
        }
    }

    private func isJobActive(jobId: String) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return jobs[jobId]?.state == .active
    }

    // MARK: - Checked Arithmetic & Framing Helpers

    private static func checkedAdd(_ a: Int, _ b: Int) -> Int? {
        let res = a.addingReportingOverflow(b)
        if res.overflow { return nil }
        return res.partialValue
    }

    private static func checkedSubtract(_ a: Int, _ b: Int) -> Int? {
        let res = a.subtractingReportingOverflow(b)
        if res.overflow { return nil }
        return res.partialValue
    }

    private static func parseDecimalContentLength(_ raw: String) -> Int? {
        guard !raw.isEmpty else { return nil }
        for byte in raw.utf8 {
            if byte < 0x30 || byte > 0x39 {
                return nil
            }
        }
        guard let value = Int(raw), value >= 0 else { return nil }
        return value
    }

    private static func parseHexChunkSize(_ rawLine: Data) -> Int? {
        guard let text = String(data: rawLine, encoding: .ascii) else { return nil }
        let parts = text.split(separator: ";", maxSplits: 1, omittingEmptySubsequences: false)
        guard let head = parts.first else { return nil }
        let trimmed = head.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty else { return nil }
        for byte in trimmed.utf8 {
            let isDigit = byte >= 0x30 && byte <= 0x39
            let isUpperHex = byte >= 0x41 && byte <= 0x46
            let isLowerHex = byte >= 0x61 && byte <= 0x66
            if !isDigit && !isUpperHex && !isLowerHex {
                return nil
            }
        }
        guard let value = Int(trimmed, radix: 16), value >= 0 else { return nil }
        return value
    }

    private static func parsePostFraming(headers: [String: String]) -> PostFraming? {
        let rawTE = headers["transfer-encoding"]
        let rawCL = headers["content-length"]
        if rawTE != nil && rawCL != nil {
            return nil
        }
        if let rawTE {
            let normalized = rawTE.trimmingCharacters(in: .whitespaces).lowercased()
            guard normalized == "chunked" else { return nil }
            return .chunked
        }
        if let rawCL {
            let trimmed = rawCL.trimmingCharacters(in: .whitespaces)
            guard let expected = parseDecimalContentLength(trimmed) else { return nil }
            return .exactLength(expected)
        }
        return nil
    }

    private static func findCRLF(in bytes: [UInt8], from start: Int) -> Int? {
        guard let limit = checkedSubtract(bytes.count, 1), start < limit else { return nil }
        var idx = start
        while idx < limit {
            let b0 = bytes[idx]
            let b1 = bytes[idx + 1]
            if b0 == 0x0D && b1 == 0x0A {
                return idx
            }
            idx += 1
        }
        return nil
    }

    private static func hasUnexpectedExtraBodyBytes(fd: Int32) -> Bool {
        var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let ready = Darwin.poll(&pfd, 1, 2)
        guard ready > 0 else { return false }
        let flags = Darwin.fcntl(fd, F_GETFL, 0)
        if flags >= 0 {
            _ = Darwin.fcntl(fd, F_SETFL, flags | O_NONBLOCK)
        }
        defer {
            if flags >= 0 {
                _ = Darwin.fcntl(fd, F_SETFL, flags)
            }
        }
        var probe = [UInt8](repeating: 0, count: 1)
        let n = Darwin.recv(fd, &probe, 1, 0)
        return n > 0
    }

    // MARK: - Socket Lifecycle

    private func isSocketHealthyLocked() -> Bool {
        guard listenFD >= 0 else { return false }
        var err: Int32 = 0
        var len = socklen_t(MemoryLayout<Int32>.size)
        return Darwin.getsockopt(listenFD, SOL_SOCKET, SO_ERROR, &err, &len) == 0 && err == 0
    }

    private func startListening(preferredPort: UInt16) throws {
        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw JXLError(code: "JXL_BRIDGE", message: "Could not create loopback socket.")
        }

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
        addr.sin_port = preferredPort.bigEndian
        addr.sin_addr = in_addr(s_addr: UInt32(INADDR_LOOPBACK).bigEndian)

        let bindRC = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.bind(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindRC == 0, Darwin.listen(fd, 64) == 0 else {
            Darwin.close(fd)
            throw JXLError(code: "JXL_BRIDGE", message: "Failed to bind loopback engine socket.")
        }

        var actual = sockaddr_in()
        var actualLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameRC = withUnsafeMutablePointer(to: &actual) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                Darwin.getsockname(fd, sockPtr, &actualLen)
            }
        }
        guard nameRC == 0 else {
            Darwin.close(fd)
            throw JXLError(code: "JXL_BRIDGE", message: "Failed to inspect loopback engine socket port.")
        }

        let boundPort = UInt16(bigEndian: actual.sin_port)
        let source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: acceptQueue)
        source.setEventHandler { [weak self] in
            self?.acceptConnections(on: fd)
        }
        source.setCancelHandler {
            Darwin.close(fd)
        }

        stateLock.lock()
        self.listenFD = fd
        self.port = boundPort
        self.acceptSource = source
        stateLock.unlock()

        source.resume()
    }

    private func acceptConnections(on serverFD: Int32) {
        while true {
            var peer = sockaddr_in()
            var peerLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let clientFD = withUnsafeMutablePointer(to: &peer) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
                    Darwin.accept(serverFD, sockPtr, &peerLen)
                }
            }
            if clientFD < 0 { break }

            if UInt32(bigEndian: peer.sin_addr.s_addr) != UInt32(INADDR_LOOPBACK) {
                Darwin.close(clientFD)
                continue
            }

            ioQueue.async { [weak self] in
                self?.serveConnection(clientFD)
            }
        }
    }

    private func serveConnection(_ fd: Int32) {
        defer { Darwin.close(fd) }

        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
        let flags = Darwin.fcntl(fd, F_GETFL, 0)
        if flags >= 0 && (flags & O_NONBLOCK) != 0 {
            _ = Darwin.fcntl(fd, F_SETFL, flags & ~O_NONBLOCK)
        }

        var timeout = timeval(tv_sec: 30, tv_usec: 0)
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

        var headBuffer = Data()
        var chunk = [UInt8](repeating: 0, count: 8_192)
        let headerSep = Data([0x0D, 0x0A, 0x0D, 0x0A])

        while headBuffer.count < 32_768 {
            let n = Darwin.recv(fd, &chunk, chunk.count, 0)
            if n <= 0 {
                if n < 0 && errno == EINTR { continue }
                break
            }
            headBuffer.append(contentsOf: chunk[0..<n])
            if headBuffer.range(of: headerSep) != nil { break }
        }

        guard let sepRange = headBuffer.range(of: headerSep),
              let headerText = String(data: headBuffer[..<sepRange.lowerBound], encoding: .utf8) else {
            writeSimpleResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain", body: Data("bad request".utf8))
            return
        }

        let lines = headerText.components(separatedBy: "\r\n")
        guard let requestLine = lines.first else { return }
        let reqParts = requestLine.split(separator: " ")
        guard reqParts.count >= 2 else { return }

        let method = String(reqParts[0])
        let rawTarget = String(reqParts[1])

        // Reject query strings, fragments, percent encoding, backslashes, or traversal segments.
        guard !rawTarget.contains("?"),
              !rawTarget.contains("#"),
              !rawTarget.contains(".."),
              !rawTarget.contains("\\"),
              !rawTarget.contains("%"),
              rawTarget.hasPrefix("/s/\(capabilityToken)/") else {
            writeSimpleResponse(fd: fd, status: "404 Not Found", contentType: "text/plain", body: Data("not found".utf8))
            return
        }

        let subPath = String(rawTarget.dropFirst("/s/\(capabilityToken)".count)) // starts with "/"

        var headers: [String: String] = [:]
        var hasDuplicateFramingHeader = false
        for line in lines.dropFirst() {
            if line.isEmpty { continue }
            guard let colon = line.firstIndex(of: ":") else {
                poisonPostTargetIfActive(subPath: subPath)
                writeSimpleResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain", body: Data("bad request".utf8))
                return
            }
            let k = line[..<colon].trimmingCharacters(in: .whitespaces).lowercased()
            let v = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
            if (k == "content-length" || k == "transfer-encoding") && headers[k] != nil {
                hasDuplicateFramingHeader = true
            }
            headers[k] = v
        }

        if hasDuplicateFramingHeader {
            poisonPostTargetIfActive(subPath: subPath)
            writeSimpleResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain", body: Data("bad request".utf8))
            return
        }

        let initialBody = Data(headBuffer[sepRange.upperBound...])

        if method == "POST" {
            handlePost(fd: fd, subPath: subPath, headers: headers, initialBody: initialBody)
            return
        }

        guard method == "GET" || method == "HEAD" else {
            writeSimpleResponse(fd: fd, status: "405 Method Not Allowed", contentType: "text/plain", body: Data())
            return
        }

        if subPath.hasPrefix("/in/") {
            let inputKey = String(subPath.dropFirst(4))
            stateLock.lock()
            let source = inputs[inputKey]
            stateLock.unlock()
            guard let source else {
                writeSimpleResponse(fd: fd, status: "404 Not Found", contentType: "text/plain", body: Data())
                return
            }
            streamPayloadResponse(fd: fd, source: source, includeBody: method == "GET")
            return
        }

        let lookupPath = subPath == "/" ? "/encoder.html" : subPath
        guard let asset = staticAssets[lookupPath] else {
            writeSimpleResponse(fd: fd, status: "404 Not Found", contentType: "text/plain", body: Data())
            return
        }
        writeSimpleResponse(
            fd: fd,
            status: "200 OK",
            contentType: asset.contentType,
            extraHeaders: asset.extraHeaders,
            body: asset.data,
            includeBody: method == "GET"
        )
    }

    private static func parseOutTarget(_ subPath: String) -> (jobId: String, kind: String)? {
        guard subPath.hasPrefix("/out/"), !subPath.hasSuffix("/") else { return nil }
        let rawParts = subPath.split(separator: "/", omittingEmptySubsequences: false)
        guard rawParts.count == 4, rawParts[0].isEmpty, rawParts[1] == "out" else { return nil }
        let jobId = String(rawParts[2])
        let kind = String(rawParts[3])
        guard !jobId.isEmpty, !kind.isEmpty else { return nil }
        return (jobId, kind)
    }

    private func poisonPostTargetIfActive(subPath: String) {
        guard let target = Self.parseOutTarget(subPath) else { return }
        stateLock.lock()
        poisonActiveJobLocked(jobId: target.jobId)
        stateLock.unlock()
    }

    private func admitOutputStart(
        jobId: String,
        kind: String,
        framing: PostFraming,
        initialCount: Int
    ) -> AdmissionResult {
        stateLock.lock()
        defer { stateLock.unlock() }

        guard var slot = jobs[jobId] else {
            return .refused(status: "404 Not Found")
        }
        guard slot.state == .active else {
            return .refused(status: "409 Conflict")
        }
        guard slot.expectedOutputs.contains(kind) else {
            poisonActiveJobLocked(jobId: jobId)
            return .refused(status: "404 Not Found")
        }
        if slot.seenOutputs.contains(kind) || slot.inFlightChunked {
            poisonActiveJobLocked(jobId: jobId)
            return .refused(status: "409 Conflict")
        }
        guard let remainingBudget = Self.checkedSubtract(slot.maxOutputBytes, slot.reservedBytes),
              remainingBudget >= 0 else {
            poisonActiveJobLocked(jobId: jobId)
            return .refused(status: "413 Content Too Large")
        }

        switch framing {
        case .exactLength(let expectedLen):
            if expectedLen > remainingBudget {
                poisonActiveJobLocked(jobId: jobId)
                return .refused(status: "413 Content Too Large")
            }
            if initialCount > expectedLen {
                poisonActiveJobLocked(jobId: jobId)
                return .refused(status: "400 Bad Request")
            }
            guard let updatedReserved = Self.checkedAdd(slot.reservedBytes, expectedLen),
                  updatedReserved <= slot.maxOutputBytes else {
                poisonActiveJobLocked(jobId: jobId)
                return .refused(status: "413 Content Too Large")
            }
            slot.reservedBytes = updatedReserved
            slot.seenOutputs.insert(kind)
            jobs[jobId] = slot
            return .admitted(remainingBudget: remainingBudget)

        case .chunked:
            slot.seenOutputs.insert(kind)
            slot.inFlightChunked = true
            jobs[jobId] = slot
            return .admitted(remainingBudget: remainingBudget)
        }
    }

    private func handlePost(fd: Int32, subPath: String, headers: [String: String], initialBody: Data) {
        guard let target = Self.parseOutTarget(subPath) else {
            writeSimpleResponse(fd: fd, status: "404 Not Found", contentType: "text/plain", body: Data())
            return
        }
        let jobId = target.jobId
        let kind = target.kind

        guard let framing = Self.parsePostFraming(headers: headers) else {
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            writeSimpleResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain", body: Data())
            return
        }

        let admission = admitOutputStart(
            jobId: jobId,
            kind: kind,
            framing: framing,
            initialCount: initialBody.count
        )
        let remainingBudget: Int
        switch admission {
        case .admitted(let budget):
            remainingBudget = budget
        case .refused(let status):
            writeSimpleResponse(fd: fd, status: status, contentType: "text/plain", body: Data())
            return
        }

        if headers["expect"]?.lowercased() == "100-continue" {
            _ = sendAll(fd: fd, data: Data("HTTP/1.1 100 Continue\r\n\r\n".utf8))
        }

        let readResult: BodyReadResult
        switch framing {
        case .exactLength(let expectedLen):
            readResult = readExactBody(fd: fd, initial: initialBody, expectedLength: expectedLen, jobId: jobId)
        case .chunked:
            readResult = readChunkedBody(fd: fd, initial: initialBody, maxBytes: remainingBudget, jobId: jobId)
        }

        switch readResult {
        case .ok(let body):
            var stored = false
            var responseStatus = "204 No Content"
            stateLock.lock()
            if var slot = jobs[jobId], slot.state == .active {
                if case .chunked = framing {
                    if let newReserved = Self.checkedAdd(slot.reservedBytes, body.count),
                       newReserved <= slot.maxOutputBytes {
                        slot.reservedBytes = newReserved
                        slot.inFlightChunked = false
                        jobs[jobId] = slot
                        outputs["\(jobId)/\(kind)"] = body
                        stored = true
                    } else {
                        poisonActiveJobLocked(jobId: jobId)
                        responseStatus = "413 Content Too Large"
                    }
                } else {
                    outputs["\(jobId)/\(kind)"] = body
                    stored = true
                }
            } else {
                poisonActiveJobLocked(jobId: jobId)
                responseStatus = "409 Conflict"
            }
            stateLock.unlock()

            if stored {
                writeSimpleResponse(fd: fd, status: "204 No Content", contentType: "text/plain", body: Data(), includeBody: false)
            } else {
                writeSimpleResponse(fd: fd, status: responseStatus, contentType: "text/plain", body: Data())
            }

        case .tooLarge:
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            writeSimpleResponse(fd: fd, status: "413 Content Too Large", contentType: "text/plain", body: Data())

        case .malformed:
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            writeSimpleResponse(fd: fd, status: "400 Bad Request", contentType: "text/plain", body: Data())

        case .cancelled:
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            writeSimpleResponse(fd: fd, status: "409 Conflict", contentType: "text/plain", body: Data())
        }
    }

    private func readExactBody(fd: Int32, initial: Data, expectedLength: Int, jobId: String) -> BodyReadResult {
        if initial.count > expectedLength {
            return .malformed
        }
        if initial.count == expectedLength {
            if Self.hasUnexpectedExtraBodyBytes(fd: fd) {
                return .malformed
            }
            return .ok(Data(initial))
        }

        var buffer = Data()
        buffer.reserveCapacity(min(expectedLength, 65_536))
        buffer.append(initial)
        var scratch = [UInt8](repeating: 0, count: 65_536)

        while buffer.count < expectedLength {
            if !isJobActive(jobId: jobId) {
                return .cancelled
            }
            guard let remaining = Self.checkedSubtract(expectedLength, buffer.count) else {
                return .malformed
            }
            let maxRead: Int
            if let remainingPlusOne = Self.checkedAdd(remaining, 1) {
                maxRead = min(scratch.count, remainingPlusOne)
            } else {
                maxRead = scratch.count
            }
            let n = Darwin.recv(fd, &scratch, maxRead, 0)
            if n <= 0 {
                if n < 0 && errno == EINTR { continue }
                return isJobActive(jobId: jobId) ? .malformed : .cancelled
            }
            guard let nextCount = Self.checkedAdd(buffer.count, n) else {
                return .malformed
            }
            if nextCount > expectedLength {
                return .malformed
            }
            buffer.append(contentsOf: scratch[0..<n])
        }

        if Self.hasUnexpectedExtraBodyBytes(fd: fd) {
            return .malformed
        }
        return .ok(buffer)
    }

    private func readChunkedBody(fd: Int32, initial: Data, maxBytes: Int, jobId: String) -> BodyReadResult {
        var wire = [UInt8](initial)
        var cursor = 0
        var scratch = [UInt8](repeating: 0, count: 65_536)
        var out = Data()

        func ensureAvailable(_ minCount: Int) -> Bool {
            while true {
                guard let available = Self.checkedSubtract(wire.count, cursor) else { return false }
                if available >= minCount { return true }
                if !isJobActive(jobId: jobId) { return false }
                let n = Darwin.recv(fd, &scratch, scratch.count, 0)
                if n <= 0 {
                    if n < 0 && errno == EINTR { continue }
                    return false
                }
                wire.append(contentsOf: scratch[0..<n])
            }
        }

        while true {
            if !isJobActive(jobId: jobId) {
                return .cancelled
            }
            while Self.findCRLF(in: wire, from: cursor) == nil {
                guard let buffered = Self.checkedSubtract(wire.count, cursor) else {
                    return .malformed
                }
                if buffered > 4_096 {
                    return .malformed
                }
                if !isJobActive(jobId: jobId) {
                    return .cancelled
                }
                let n = Darwin.recv(fd, &scratch, scratch.count, 0)
                if n <= 0 {
                    if n < 0 && errno == EINTR { continue }
                    return isJobActive(jobId: jobId) ? .malformed : .cancelled
                }
                wire.append(contentsOf: scratch[0..<n])
            }

            guard let lineEnd = Self.findCRLF(in: wire, from: cursor) else {
                return .malformed
            }
            let headerBytes = Data(wire[cursor..<lineEnd])
            guard let chunkSize = Self.parseHexChunkSize(headerBytes) else {
                return .malformed
            }
            guard let afterLine = Self.checkedAdd(lineEnd, 2) else {
                return .malformed
            }
            cursor = afterLine

            if chunkSize == 0 {
                guard ensureAvailable(2) else {
                    return isJobActive(jobId: jobId) ? .malformed : .cancelled
                }
                guard let secondPos = Self.checkedAdd(cursor, 1),
                      let endCursor = Self.checkedAdd(cursor, 2) else {
                    return .malformed
                }
                guard wire[cursor] == 0x0D && wire[secondPos] == 0x0A else {
                    return .malformed
                }
                cursor = endCursor
                if cursor != wire.count || Self.hasUnexpectedExtraBodyBytes(fd: fd) {
                    return .malformed
                }
                return .ok(out)
            }

            guard let nextOutCount = Self.checkedAdd(out.count, chunkSize),
                  let chunkPlusCRLF = Self.checkedAdd(chunkSize, 2) else {
                return .tooLarge
            }
            if nextOutCount > maxBytes {
                return .tooLarge
            }
            guard ensureAvailable(chunkPlusCRLF) else {
                return isJobActive(jobId: jobId) ? .malformed : .cancelled
            }
            guard let crPos = Self.checkedAdd(cursor, chunkSize),
                  let lfPos = Self.checkedAdd(crPos, 1),
                  let nextCursor = Self.checkedAdd(crPos, 2) else {
                return .malformed
            }
            guard wire[crPos] == 0x0D && wire[lfPos] == 0x0A else {
                return .malformed
            }
            out.append(contentsOf: wire[cursor..<crPos])
            cursor = nextCursor
            if cursor >= 65_536 {
                wire.removeFirst(cursor)
                cursor = 0
            }
        }
    }

    private func streamPayloadResponse(fd: Int32, source: PayloadSource, includeBody: Bool) {
        let headerLines = [
            "HTTP/1.1 200 OK",
            "Content-Type: application/octet-stream",
            "Content-Length: \(source.contentLength)",
            "Cache-Control: no-store",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
        ]
        let head = headerLines.joined(separator: "\r\n") + "\r\n\r\n"
        guard sendAll(fd: fd, data: Data(head.utf8)), includeBody else { return }

        switch source {
        case .data(let data):
            if !data.isEmpty {
                _ = sendAll(fd: fd, data: data)
            }
        case .file(let url, let expectedCount):
            guard let handle = try? FileHandle(forReadingFrom: url) else { return }
            defer { try? handle.close() }
            var remaining = expectedCount
            while remaining > 0 {
                let toRead = min(65_536, remaining)
                guard let chunk = try? handle.read(upToCount: toRead), !chunk.isEmpty else { break }
                if !sendAll(fd: fd, data: chunk) { break }
                remaining -= chunk.count
            }
        }
    }

    private func writeSimpleResponse(
        fd: Int32,
        status: String,
        contentType: String,
        extraHeaders: [(String, String)] = [],
        body: Data,
        includeBody: Bool = true
    ) {
        var lines = [
            "HTTP/1.1 \(status)",
            "Content-Type: \(contentType)",
            "Content-Length: \(body.count)",
            "Cache-Control: no-store",
            "X-Content-Type-Options: nosniff",
            "Connection: close",
        ]
        for (k, v) in extraHeaders {
            lines.append("\(k): \(v)")
        }
        let headerBlock = lines.joined(separator: "\r\n") + "\r\n\r\n"
        guard sendAll(fd: fd, data: Data(headerBlock.utf8)) else { return }
        if includeBody && !body.isEmpty {
            _ = sendAll(fd: fd, data: body)
        }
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

    private static func mimeType(for path: String) -> String {
        switch (path as NSString).pathExtension.lowercased() {
        case "html": return "text/html; charset=utf-8"
        case "mjs", "js": return "text/javascript; charset=utf-8"
        case "json": return "application/json; charset=utf-8"
        default: return "text/plain; charset=utf-8"
        }
    }

    private static func loadVerifiedFile(at url: URL, expectedBytes: Int, expectedSha256: String) throws -> Data {
        let data = try Data(contentsOf: url)
        guard data.count == expectedBytes else {
            throw JXLError(
                code: "JXL_BRIDGE",
                message: "Bundled engine file size mismatch for \(url.lastPathComponent) (\(data.count) != \(expectedBytes))."
            )
        }
        let digest = JXLDigest.sha256Hex(data)
        guard digest == expectedSha256.lowercased() else {
            throw JXLError(
                code: "JXL_BRIDGE",
                message: "Bundled engine SHA-256 mismatch for \(url.lastPathComponent)."
            )
        }
        return data
    }
}
