// SPDX-License-Identifier: MIT
// In-process `WKURLSchemeHandler` (`jxl-app://localhost`) serving the SHA-256 verified `EngineWeb`
// bundle on a W3C Secure Context (`isSecureContext === true` so WebGPU and WebAssembly SIMD run at
// full speed), streaming binary job inputs and HTTP 206 byte-range video previews (`GET /s/<token>/in/<id>`),
// and receiving raw binary job outputs (`POST /s/<token>/out/<id>/<kind>`) with zero sockets, zero
// ephemeral ports, and zero base64 overhead.
import CryptoKit
import Darwin
import Foundation
import Security
import WebKit

final class JXLSchemeHandler: NSObject, WKURLSchemeHandler, @unchecked Sendable {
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
    }

    private struct StaticAsset: Sendable {
        let data: Data
        let contentType: String
        let extraHeaders: [(String, String)]
    }

    private struct InputEntry: Sendable {
        let source: PayloadSource
        let contentType: String
    }

    enum ByteRangeResult: Equatable {
        case none
        case satisfied(start: Int, end: Int)
        case unsatisfiable
    }

    private final class InputStreamBox: @unchecked Sendable {
        let stream: InputStream
        init(_ stream: InputStream) { self.stream = stream }
    }

    private enum BodyReadResult {
        case ok(Data)
        case malformed
        case tooLarge
    }

    private enum StreamOutcome: Sendable {
        case buffered(statusCode: Int, headers: [String: String], body: Data, includeBody: Bool)
        case fileSlice(url: URL, offset: Int64, length: Int, headers: [String: String], statusCode: Int, includeBody: Bool)
    }

    static let urlScheme = "jxl-app"
    static let host = "localhost"
    static let origin = "jxl-app://localhost"
    static let defaultMaxJobOutputBytes: Int = 512 * 1_048_576
    static let streamChunkBytes: Int = 65_536
    static let pageCSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: jxl-app:; img-src 'self' blob: data: jxl-app:; media-src 'self' blob: jxl-app:; base-uri 'none'; frame-ancestors 'none'"
    static let trimPageCSP = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; connect-src 'self' blob: jxl-app:; img-src 'self' blob: data: jxl-app:; media-src 'self' blob: jxl-app:; base-uri 'none'; frame-ancestors 'none'"

    let bundleDirectory: URL
    let manifest: Manifest
    let capabilityToken: String

    private let stateLock = NSLock()
    private var stoppedFlag = false
    private var stoppedTaskIds: Set<UUID> = []
    private var staticAssets: [String: StaticAsset] = [:]
    private var inputs: [String: InputEntry] = [:]
    private var outputs: [String: Data] = [:]
    private var jobs: [String: JobSlot] = [:]
    private var closedJobOrder: [String] = []
    private let maxClosedJobHistory = 256
    private let ioQueue = DispatchQueue(label: "app.jpegxl.scheme-io", qos: .userInitiated, attributes: .concurrent)

    @MainActor private var activeTasks: [UUID: any WKURLSchemeTask] = [:]
    @MainActor private var taskIdsByObject: [ObjectIdentifier: UUID] = [:]

    init(bundleDirectory: URL? = nil) throws {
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

        let canonicalRoot = resolvedDir.resolvingSymlinksInPath().standardizedFileURL.path
        let rootPrefix = canonicalRoot.hasSuffix("/") ? canonicalRoot : (canonicalRoot + "/")

        var table: [String: StaticAsset] = [:]
        for pin in decoded.hostFiles {
            let fileURL = try Self.resolveContainedPath(pin.path, inside: resolvedDir, rootPrefix: rootPrefix)
            let bytes = try Self.loadVerifiedFile(at: fileURL, expectedBytes: pin.bytes, expectedSha256: pin.sha256)
            let extraHeaders: [(String, String)]
            if pin.path == "trim.html" {
                extraHeaders = [("Content-Security-Policy", Self.trimPageCSP)]
            } else if pin.path.hasSuffix(".html") {
                extraHeaders = [("Content-Security-Policy", Self.pageCSP)]
            } else {
                extraHeaders = []
            }
            table["/" + pin.path] = StaticAsset(
                data: bytes,
                contentType: Self.mimeType(for: pin.path),
                extraHeaders: extraHeaders
            )
        }
        for mod in decoded.modules {
            let fileURL = try Self.resolveContainedPath(mod.path, inside: resolvedDir, rootPrefix: rootPrefix)
            let bytes = try Self.loadVerifiedFile(at: fileURL, expectedBytes: mod.bytes, expectedSha256: mod.sha256)
            table["/" + mod.path] = StaticAsset(
                data: bytes,
                contentType: Self.mimeType(for: mod.path),
                extraHeaders: []
            )
        }
        for notice in decoded.notices {
            let fileURL = try Self.resolveContainedPath(notice.path, inside: resolvedDir, rootPrefix: rootPrefix)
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
        super.init()
    }

    // deinit can run off the main thread (a released closure, runs 48280281964): stop() there formed a weak reference to
    // the object being freed and aborted. The handler's task table goes with it, so deinit only drops the held payloads.
    deinit {
        markStopped()
    }

    var origin: String {
        Self.origin
    }

    /// Whether a main-frame response is a page this handler served. WebKit can hand a custom-scheme response to the
    /// navigation delegate as a plain URLResponse rather than the HTTPURLResponse the handler sent (9 Dec, run 48267875682:
    /// every engine load ended in WebKit error 102), so an HTTP response must be status 200 and any other must be HTML.
    static func isServedPageResponse(_ response: URLResponse) -> Bool {
        if let http = response as? HTTPURLResponse {
            return http.statusCode == 200
        }
        return response.mimeType?.lowercased() == "text/html"
    }

    var pageURL: URL {
        var components = URLComponents()
        components.scheme = Self.urlScheme
        components.host = Self.host
        components.path = "/s/\(capabilityToken)/encoder.html"
        return components.url ?? URL(fileURLWithPath: "/")
    }

    var trimPageURL: URL {
        var components = URLComponents()
        components.scheme = Self.urlScheme
        components.host = Self.host
        components.path = "/s/\(capabilityToken)/trim.html"
        return components.url ?? URL(fileURLWithPath: "/")
    }

    // MARK: - Job & Payload Lifecycle

    func beginJob(
        id: String,
        expectedOutputs: Set<String>,
        maxOutputBytes: Int = JXLSchemeHandler.defaultMaxJobOutputBytes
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
            seenOutputs: []
        )
        stateLock.unlock()
    }

    func settleJob(id: String) {
        stateLock.lock()
        if var slot = jobs[id] {
            if slot.state == .active {
                slot.state = .settled
            }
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
            jobs[id] = slot
        } else {
            jobs[id] = JobSlot(
                state: .cancelled,
                expectedOutputs: [],
                maxOutputBytes: 0,
                reservedBytes: 0,
                seenOutputs: []
            )
        }
        recordClosedJobLocked(jobId: id)
        stateLock.unlock()
    }

    func registerInput(key: String, source: PayloadSource, contentType: String = "application/octet-stream") {
        stateLock.lock()
        inputs[key] = InputEntry(source: source, contentType: contentType)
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

    private func markStopped() {
        stateLock.lock()
        stoppedFlag = true
        inputs.removeAll()
        outputs.removeAll()
        jobs.removeAll()
        closedJobOrder.removeAll()
        stateLock.unlock()
    }

    func stop() {
        markStopped()
        if Thread.isMainThread {
            MainActor.assumeIsolated { cancelAllActiveTasks() }
        } else {
            Task { @MainActor [weak self] in self?.cancelAllActiveTasks() }
        }
    }

    private func purgeJobInputsLocked(jobId: String) {
        let prefix = "\(jobId)."
        let matchingKeys = inputs.keys.filter { $0 == jobId || $0.hasPrefix(prefix) }
        for key in matchingKeys {
            inputs.removeValue(forKey: key)
        }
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

    // MARK: - WKURLSchemeHandler

    @MainActor
    func webView(_ webView: WKWebView, start urlSchemeTask: any WKURLSchemeTask) {
        startTask(urlSchemeTask)
    }

    @MainActor
    func webView(_ webView: WKWebView, stop urlSchemeTask: any WKURLSchemeTask) {
        stopTask(urlSchemeTask)
    }

    @MainActor
    func startTask(_ urlSchemeTask: any WKURLSchemeTask) {
        if checkIsStopped() {
            urlSchemeTask.didFailWithError(URLError(.cancelled))
            return
        }
        let request = urlSchemeTask.request
        guard let requestURL = request.url else {
            urlSchemeTask.didFailWithError(URLError(.badURL))
            return
        }

        let taskId = UUID()
        let objId = ObjectIdentifier(urlSchemeTask)
        activeTasks[taskId] = urlSchemeTask
        taskIdsByObject[objId] = taskId

        let method = (request.httpMethod ?? "GET").uppercased()
        let (headers, hasDuplicateFraming) = Self.parseHeaders(from: request.allHTTPHeaderFields)
        let inlineBody = request.httpBody
        let streamBox = (inlineBody == nil) ? request.httpBodyStream.map(InputStreamBox.init) : nil

        ioQueue.async { [weak self] in
            guard let self, !self.isTaskCanceledOrStopped(taskId) else { return }
            let outcome = self.evaluateRequest(
                url: requestURL,
                method: method,
                headers: headers,
                hasDuplicateFraming: hasDuplicateFraming,
                inlineBody: inlineBody,
                streamBox: streamBox
            )
            self.deliverOutcome(taskId: taskId, requestURL: requestURL, outcome: outcome)
        }
    }

    @MainActor
    func stopTask(_ urlSchemeTask: any WKURLSchemeTask) {
        let objId = ObjectIdentifier(urlSchemeTask)
        guard let taskId = taskIdsByObject.removeValue(forKey: objId) else { return }
        activeTasks.removeValue(forKey: taskId)
        stateLock.lock()
        stoppedTaskIds.insert(taskId)
        stateLock.unlock()
    }

    private func deliverOutcome(taskId: UUID, requestURL: URL, outcome: StreamOutcome) {
        switch outcome {
        case .buffered(let statusCode, let headers, let body, let includeBody):
            guard !isTaskCanceledOrStopped(taskId) else { return }
            Task { @MainActor [weak self] in
                self?.completeBufferedTask(
                    taskId: taskId,
                    url: requestURL,
                    statusCode: statusCode,
                    headers: headers,
                    body: body,
                    includeBody: includeBody
                )
            }

        case .fileSlice(let fileURL, let offset, let length, let headers, let statusCode, let includeBody):
            streamFileSlice(
                taskId: taskId,
                requestURL: requestURL,
                fileURL: fileURL,
                offset: offset,
                length: length,
                statusCode: statusCode,
                headers: headers,
                includeBody: includeBody
            )
        }
    }

    private func streamFileSlice(
        taskId: UUID,
        requestURL: URL,
        fileURL: URL,
        offset: Int64,
        length: Int,
        statusCode: Int,
        headers: [String: String],
        includeBody: Bool
    ) {
        let fd = Darwin.open(fileURL.path, O_RDONLY)
        guard fd >= 0 else {
            Task { @MainActor [weak self] in
                self?.completeBufferedTask(
                    taskId: taskId,
                    url: requestURL,
                    statusCode: 404,
                    headers: [
                        "Content-Type": "text/plain; charset=utf-8",
                        "Content-Length": "9",
                        "Cache-Control": "no-store",
                        "X-Content-Type-Options": "nosniff",
                    ],
                    body: Data("not found".utf8),
                    includeBody: includeBody
                )
            }
            return
        }
        defer { Darwin.close(fd) }

        let headerSem = DispatchSemaphore(value: 0)
        var accepted = false
        DispatchQueue.main.async { [weak self] in
            defer { headerSem.signal() }
            guard let self,
                  !self.isTaskCanceledOrStopped(taskId),
                  let task = self.activeTasks[taskId],
                  let response = HTTPURLResponse(
                      url: requestURL,
                      statusCode: statusCode,
                      httpVersion: "HTTP/1.1",
                      headerFields: headers
                  ) else {
                return
            }
            task.didReceive(response)
            if !includeBody || length == 0 {
                self.finishActiveTaskOnMain(taskId: taskId)
                return
            }
            accepted = true
        }
        headerSem.wait()
        guard accepted, includeBody, length > 0 else { return }

        var remaining = length
        var currentOffset: off_t = off_t(offset)
        var buf = [UInt8](repeating: 0, count: min(Self.streamChunkBytes, max(1, length)))

        while remaining > 0 {
            if isTaskCanceledOrStopped(taskId) { return }
            let toRead = min(buf.count, remaining)
            let n = Darwin.pread(fd, &buf, toRead, currentOffset)
            if n < 0 {
                if errno == EINTR { continue }
                DispatchQueue.main.async { [weak self] in
                    self?.failActiveTaskOnMain(taskId: taskId, error: URLError(.cannotLoadFromNetwork))
                }
                return
            }
            if n == 0 {
                DispatchQueue.main.async { [weak self] in
                    self?.failActiveTaskOnMain(taskId: taskId, error: URLError(.cannotLoadFromNetwork))
                }
                return
            }
            let chunk = Data(buf[0..<n])
            remaining -= n
            currentOffset += off_t(n)
            let isLast = remaining == 0
            let stepSem = DispatchSemaphore(value: 0)
            var keepGoing = false
            DispatchQueue.main.async { [weak self] in
                defer { stepSem.signal() }
                guard let self,
                      !self.isTaskCanceledOrStopped(taskId),
                      let task = self.activeTasks[taskId] else {
                    return
                }
                task.didReceive(chunk)
                if isLast {
                    self.finishActiveTaskOnMain(taskId: taskId)
                } else {
                    keepGoing = true
                }
            }
            stepSem.wait()
            if !keepGoing { return }
        }
    }

    @MainActor
    private func completeBufferedTask(
        taskId: UUID,
        url: URL,
        statusCode: Int,
        headers: [String: String],
        body: Data,
        includeBody: Bool
    ) {
        let wasCanceled = clearStoppedMarker(for: taskId)
        guard let task = activeTasks.removeValue(forKey: taskId) else { return }
        taskIdsByObject.removeValue(forKey: ObjectIdentifier(task))
        guard !wasCanceled, !checkIsStopped() else { return }

        guard let response = HTTPURLResponse(
            url: url,
            statusCode: statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: headers
        ) else {
            task.didFailWithError(URLError(.cannotParseResponse))
            return
        }
        task.didReceive(response)
        if includeBody && !body.isEmpty {
            task.didReceive(body)
        }
        task.didFinish()
    }

    @MainActor
    private func finishActiveTaskOnMain(taskId: UUID) {
        let wasCanceled = clearStoppedMarker(for: taskId)
        guard let task = activeTasks.removeValue(forKey: taskId) else { return }
        taskIdsByObject.removeValue(forKey: ObjectIdentifier(task))
        guard !wasCanceled, !checkIsStopped() else { return }
        task.didFinish()
    }

    @MainActor
    private func failActiveTaskOnMain(taskId: UUID, error: Error) {
        let wasCanceled = clearStoppedMarker(for: taskId)
        guard let task = activeTasks.removeValue(forKey: taskId) else { return }
        taskIdsByObject.removeValue(forKey: ObjectIdentifier(task))
        guard !wasCanceled, !checkIsStopped() else { return }
        task.didFailWithError(error)
    }

    @MainActor
    private func cancelAllActiveTasks() {
        let ids = Array(activeTasks.keys)
        activeTasks.removeAll()
        taskIdsByObject.removeAll()
        if !ids.isEmpty {
            stateLock.lock()
            stoppedTaskIds.formUnion(ids)
            stateLock.unlock()
        }
    }

    // MARK: - Route Evaluation

    private func evaluateRequest(
        url: URL,
        method: String,
        headers: [String: String],
        hasDuplicateFraming: Bool,
        inlineBody: Data?,
        streamBox: InputStreamBox?
    ) -> StreamOutcome {
        let includeBody = method != "HEAD"
        let rawString = url.absoluteString
        let lowerRaw = rawString.lowercased()

        guard url.scheme?.lowercased() == Self.urlScheme,
              url.host?.lowercased() == Self.host,
              url.port == nil else {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
        }

        let pathOnly = url.path.isEmpty ? "/" : url.path
        let prefix = "/s/\(capabilityToken)/"
        guard pathOnly.hasPrefix(prefix) else {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
        }

        // Reject raw or percent-encoded dot-segment / backslash traversal before dispatching
        if lowerRaw.contains("%2e%2e") || lowerRaw.contains("%5c") || rawString.contains("..") || rawString.contains("\\") || pathOnly.contains("..") || pathOnly.contains("\\") {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
        }

        let subPath = "/" + String(pathOnly.dropFirst(prefix.count))

        if method == "POST" {
            return handleOutputPost(
                subPath: subPath,
                headers: headers,
                hasDuplicateFraming: hasDuplicateFraming,
                inlineBody: inlineBody,
                streamBox: streamBox
            )
        }

        guard method == "GET" || method == "HEAD" else {
            return makeBuffered(
                statusCode: 405,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [("Allow", "GET, HEAD, POST")],
                body: Data("method not allowed".utf8),
                includeBody: includeBody
            )
        }

        if subPath.hasPrefix("/in/") {
            let key = String(subPath.dropFirst(4))
            return handleInputGet(key: key, rangeHeader: headers["range"], includeBody: method == "GET")
        }

        let lookupPath = subPath == "/" ? "/encoder.html" : subPath
        guard let asset = staticAssets[lookupPath] else {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
        }
        return makeBuffered(
            statusCode: 200,
            contentType: asset.contentType,
            extraHeaders: asset.extraHeaders,
            body: asset.data,
            includeBody: method == "GET"
        )
    }

    private func handleInputGet(
        key: String,
        rangeHeader: String?,
        includeBody: Bool
    ) -> StreamOutcome {
        guard !key.isEmpty else {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
        }
        stateLock.lock()
        let entry = inputs[key]
        stateLock.unlock()

        guard let entry else {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
        }

        let totalBytes: Int
        switch entry.source {
        case .data(let data):
            totalBytes = data.count
        case .file(let fileURL, let declaredCount):
            var st = Darwin.stat()
            guard fstatat(AT_FDCWD, fileURL.path, &st, 0) == 0, (st.st_mode & S_IFMT) == S_IFREG else {
                return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: includeBody)
            }
            totalBytes = declaredCount > 0 ? min(declaredCount, Int(st.st_size)) : Int(st.st_size)
        }

        var statusCode = 200
        var rangeStart = 0
        var rangeLength = totalBytes
        var extraHeaders: [(String, String)] = [("Accept-Ranges", "bytes")]

        if let rangeHeader, !rangeHeader.isEmpty {
            switch Self.parseSingleByteRange(rangeHeader, totalLength: totalBytes) {
            case .none:
                break
            case .unsatisfiable:
                return makeBuffered(
                    statusCode: 416,
                    contentType: "text/plain; charset=utf-8",
                    extraHeaders: [("Content-Range", "bytes */\(totalBytes)")],
                    body: Data("range not satisfiable".utf8),
                    includeBody: includeBody
                )
            case .satisfied(let start, let end):
                statusCode = 206
                rangeStart = start
                rangeLength = end - start + 1
                extraHeaders.append(("Content-Range", "bytes \(start)-\(end)/\(totalBytes)"))
            }
        }

        switch entry.source {
        case .data(let data):
            let body = rangeLength > 0 ? data.subdata(in: rangeStart..<(rangeStart + rangeLength)) : Data()
            return makeBuffered(
                statusCode: statusCode,
                contentType: entry.contentType,
                extraHeaders: extraHeaders,
                body: body,
                includeBody: includeBody
            )

        case .file(let fileURL, _):
            var headers: [String: String] = [
                "Content-Type": entry.contentType,
                "Content-Length": String(rangeLength),
                "Cache-Control": "no-store",
                "X-Content-Type-Options": "nosniff",
            ]
            for (k, v) in extraHeaders {
                headers[k] = v
            }
            return .fileSlice(
                url: fileURL,
                offset: Int64(rangeStart),
                length: rangeLength,
                headers: headers,
                statusCode: statusCode,
                includeBody: includeBody
            )
        }
    }

    private func handleOutputPost(
        subPath: String,
        headers: [String: String],
        hasDuplicateFraming: Bool,
        inlineBody: Data?,
        streamBox: InputStreamBox?
    ) -> StreamOutcome {
        let rawParts = subPath.split(separator: "/", omittingEmptySubsequences: false)
        // subPath starts with "/", so "/out/<jobId>/<kind>" splits into ["", "out", "<jobId>", "<kind>"]
        guard rawParts.count == 4, rawParts[1] == "out" else {
            return makeBuffered(statusCode: 404, contentType: "text/plain; charset=utf-8", body: Data("not found".utf8), includeBody: true)
        }
        let jobId = String(rawParts[2])
        let kind = String(rawParts[3])
        guard !jobId.isEmpty, !kind.isEmpty else {
            return makeBuffered(statusCode: 400, contentType: "text/plain; charset=utf-8", body: Data("bad output path".utf8), includeBody: true)
        }

        if hasDuplicateFraming {
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 400, contentType: "text/plain; charset=utf-8", body: Data("duplicate framing header".utf8), includeBody: true)
        }

        // Validate optional Content-Length header upfront before reading body
        var declaredLength: Int? = nil
        if let rawCL = headers["content-length"] {
            guard let parsedCL = Self.parseDecimalContentLength(rawCL.trimmingCharacters(in: .whitespaces)) else {
                stateLock.lock()
                poisonActiveJobLocked(jobId: jobId)
                stateLock.unlock()
                return makeBuffered(statusCode: 400, contentType: "text/plain; charset=utf-8", body: Data("invalid content-length".utf8), includeBody: true)
            }
            declaredLength = parsedCL
        }

        // Admit against job slot state, allowed output kinds, duplicate output check, and remaining byte budget
        stateLock.lock()
        guard let slot = jobs[jobId], slot.state == .active else {
            stateLock.unlock()
            return makeBuffered(statusCode: 409, contentType: "text/plain; charset=utf-8", body: Data("job not active".utf8), includeBody: true)
        }
        guard slot.expectedOutputs.contains(kind) else {
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 403, contentType: "text/plain; charset=utf-8", body: Data("unexpected output kind".utf8), includeBody: true)
        }
        if slot.seenOutputs.contains(kind) || outputs["\(jobId)/\(kind)"] != nil {
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 409, contentType: "text/plain; charset=utf-8", body: Data("duplicate output kind".utf8), includeBody: true)
        }
        let remainingBudget = max(0, slot.maxOutputBytes - slot.reservedBytes)
        if let declaredLength, declaredLength > remainingBudget {
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 413, contentType: "text/plain; charset=utf-8", body: Data("output budget exceeded".utf8), includeBody: true)
        }
        stateLock.unlock()

        let readCap = declaredLength ?? remainingBudget
        let bodyResult = Self.readRequestBody(
            inlineBody: inlineBody,
            streamBox: streamBox,
            maxBytes: remainingBudget,
            declaredLength: declaredLength
        )
        _ = readCap

        let body: Data
        switch bodyResult {
        case .ok(let data):
            body = data
        case .tooLarge:
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 413, contentType: "text/plain; charset=utf-8", body: Data("output budget exceeded".utf8), includeBody: true)
        case .malformed:
            stateLock.lock()
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 400, contentType: "text/plain; charset=utf-8", body: Data("malformed output body".utf8), includeBody: true)
        }

        stateLock.lock()
        guard var currentSlot = jobs[jobId], currentSlot.state == .active else {
            stateLock.unlock()
            return makeBuffered(statusCode: 409, contentType: "text/plain; charset=utf-8", body: Data("job not active".utf8), includeBody: true)
        }
        if currentSlot.seenOutputs.contains(kind) || outputs["\(jobId)/\(kind)"] != nil {
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 409, contentType: "text/plain; charset=utf-8", body: Data("duplicate output kind".utf8), includeBody: true)
        }
        guard let newReserved = Self.checkedAdd(currentSlot.reservedBytes, body.count),
              newReserved <= currentSlot.maxOutputBytes else {
            poisonActiveJobLocked(jobId: jobId)
            stateLock.unlock()
            return makeBuffered(statusCode: 413, contentType: "text/plain; charset=utf-8", body: Data("output budget exceeded".utf8), includeBody: true)
        }
        currentSlot.reservedBytes = newReserved
        currentSlot.seenOutputs.insert(kind)
        jobs[jobId] = currentSlot
        outputs["\(jobId)/\(kind)"] = body
        stateLock.unlock()

        return makeBuffered(statusCode: 204, contentType: "text/plain; charset=utf-8", body: Data(), includeBody: false)
    }

    // MARK: - Helpers

    private func makeBuffered(
        statusCode: Int,
        contentType: String,
        extraHeaders: [(String, String)] = [],
        body: Data,
        includeBody: Bool
    ) -> StreamOutcome {
        var headers: [String: String] = [
            "Content-Type": contentType,
            "Content-Length": statusCode == 204 ? "0" : String(body.count),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        ]
        for (k, v) in extraHeaders {
            headers[k] = v
        }
        return .buffered(statusCode: statusCode, headers: headers, body: body, includeBody: includeBody)
    }

    private func checkIsStopped() -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return stoppedFlag
    }

    private func isTaskCanceledOrStopped(_ taskId: UUID) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return stoppedFlag || stoppedTaskIds.contains(taskId)
    }

    private func clearStoppedMarker(for taskId: UUID) -> Bool {
        stateLock.lock()
        defer { stateLock.unlock() }
        return stoppedTaskIds.remove(taskId) != nil
    }

    private static func checkedAdd(_ a: Int, _ b: Int) -> Int? {
        let res = a.addingReportingOverflow(b)
        return res.overflow ? nil : res.partialValue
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

    static func parseSingleByteRange(_ rawHeader: String, totalLength: Int) -> ByteRangeResult {
        let trimmed = rawHeader.trimmingCharacters(in: .whitespaces)
        guard trimmed.lowercased().hasPrefix("bytes=") else { return .none }
        let spec = String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        if spec.contains(",") || spec.isEmpty { return .unsatisfiable }
        let parts = spec.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        guard parts.count == 2, totalLength > 0 else { return .unsatisfiable }

        let startStr = parts[0].trimmingCharacters(in: .whitespaces)
        let endStr = parts[1].trimmingCharacters(in: .whitespaces)

        if startStr.isEmpty {
            guard let suffix = parseDecimalContentLength(endStr), suffix > 0 else { return .unsatisfiable }
            let len = min(suffix, totalLength)
            return .satisfied(start: totalLength - len, end: totalLength - 1)
        }

        guard let start = parseDecimalContentLength(startStr), start < totalLength else {
            return .unsatisfiable
        }
        if endStr.isEmpty {
            return .satisfied(start: start, end: totalLength - 1)
        }
        guard let end = parseDecimalContentLength(endStr), end >= start else {
            return .unsatisfiable
        }
        return .satisfied(start: start, end: min(end, totalLength - 1))
    }

    private static func readRequestBody(
        inlineBody: Data?,
        streamBox: InputStreamBox?,
        maxBytes: Int,
        declaredLength: Int?
    ) -> BodyReadResult {
        if let inlineBody {
            if let declaredLength, inlineBody.count != declaredLength {
                return .malformed
            }
            if inlineBody.count > maxBytes {
                return .tooLarge
            }
            return .ok(inlineBody)
        }
        guard let stream = streamBox?.stream else {
            if let declaredLength, declaredLength != 0 {
                return .malformed
            }
            return .ok(Data())
        }
        stream.open()
        defer { stream.close() }

        var out = Data()
        if let declaredLength, declaredLength <= maxBytes {
            out.reserveCapacity(min(declaredLength, 1_048_576))
        }
        var buf = [UInt8](repeating: 0, count: streamChunkBytes)
        while true {
            let n = stream.read(&buf, maxLength: buf.count)
            if n < 0 {
                return .malformed
            }
            if n == 0 {
                break
            }
            if let declaredLength, out.count + n > declaredLength {
                return .malformed
            }
            if out.count + n > maxBytes {
                return .tooLarge
            }
            out.append(buf, count: n)
        }
        if let declaredLength, out.count != declaredLength {
            return .malformed
        }
        return .ok(out)
    }

    private static func parseHeaders(from raw: [String: String]?) -> ([String: String], Bool) {
        guard let raw else { return ([:], false) }
        var out: [String: String] = [:]
        var duplicateFraming = false
        for (k, v) in raw {
            let lk = k.trimmingCharacters(in: .whitespaces).lowercased()
            let tv = v.trimmingCharacters(in: .whitespaces)
            if (lk == "content-length" || lk == "transfer-encoding") && out[lk] != nil {
                duplicateFraming = true
            }
            if lk == "content-length" && tv.contains(",") {
                duplicateFraming = true
            }
            out[lk] = tv
        }
        return (out, duplicateFraming)
    }

    private static func resolveContainedPath(_ relativePath: String, inside root: URL, rootPrefix: String) throws -> URL {
        guard !relativePath.isEmpty,
              !relativePath.hasPrefix("/"),
              !relativePath.contains(".."),
              !relativePath.contains("\\") else {
            throw JXLError(code: "JXL_BRIDGE", message: "Unsafe asset path in EngineWeb manifest: \(relativePath)")
        }
        let candidate = root.appendingPathComponent(relativePath, isDirectory: false)
        let resolved = candidate.resolvingSymlinksInPath().standardizedFileURL.path
        guard resolved.hasPrefix(rootPrefix) else {
            throw JXLError(code: "JXL_BRIDGE", message: "EngineWeb asset escaped bundle directory: \(relativePath)")
        }
        return candidate
    }

    private static func loadVerifiedFile(at url: URL, expectedBytes: Int, expectedSha256: String) throws -> Data {
        let data = try Data(contentsOf: url)
        guard data.count == expectedBytes else {
            throw JXLError(
                code: "JXL_BRIDGE",
                message: "EngineWeb asset byte count mismatch for \(url.lastPathComponent) (expected \(expectedBytes), got \(data.count))."
            )
        }
        let digest = JXLDigest.sha256Hex(data)
        guard digest == expectedSha256.lowercased() else {
            throw JXLError(
                code: "JXL_BRIDGE",
                message: "EngineWeb asset SHA-256 mismatch for \(url.lastPathComponent)."
            )
        }
        return data
    }

    private static func mimeType(for path: String) -> String {
        let lower = path.lowercased()
        if lower.hasSuffix(".html") { return "text/html; charset=utf-8" }
        if lower.hasSuffix(".mjs") || lower.hasSuffix(".js") { return "text/javascript; charset=utf-8" }
        if lower.hasSuffix(".wasm") { return "application/wasm" }
        if lower.hasSuffix(".css") { return "text/css; charset=utf-8" }
        if lower.hasSuffix(".json") { return "application/json; charset=utf-8" }
        if lower.hasSuffix(".svg") { return "image/svg+xml" }
        if lower.hasSuffix(".png") { return "image/png" }
        return "text/plain; charset=utf-8"
    }
}
