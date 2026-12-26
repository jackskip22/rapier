import CryptoKit
import Foundation
import Synchronization
import WebKit

enum OpusSchemeHandlerError: LocalizedError, CustomNSError, Equatable, Sendable {
    case missingWebBundleDirectory
    case assetSizeMismatch(fileName: String)
    case assetDigestMismatch(fileName: String)
    case invalidManifestHtmlEntry
    case missingHtmlResource
    case missingRequiredNotice(fileName: String)

    static var errorDomain: String { "OpusSchemeHandler" }

    var errorCode: Int {
        switch self {
        case .missingWebBundleDirectory:
            return 1
        case .assetSizeMismatch:
            return 3
        case .assetDigestMismatch:
            return 4
        case .invalidManifestHtmlEntry, .missingHtmlResource, .missingRequiredNotice:
            return 6
        }
    }

    var errorDescription: String? {
        switch self {
        case .missingWebBundleDirectory:
            return "Missing bundled WebBundle directory"
        case .assetSizeMismatch(let fileName):
            return "Bundled asset size mismatch for \(fileName)"
        case .assetDigestMismatch(let fileName):
            return "Bundled asset SHA-256 mismatch for \(fileName)"
        case .invalidManifestHtmlEntry:
            return "Bundled WebBundle manifest is missing a valid Opus.html entry"
        case .missingHtmlResource:
            return "Missing bundled Opus.html resource"
        case .missingRequiredNotice(let fileName):
            return "Missing required bundled notice resource: \(fileName)"
        }
    }

    var errorUserInfo: [String: Any] {
        [NSLocalizedDescriptionKey: errorDescription ?? ""]
    }
}

/// bundled MPL-2.0 and third-party license notices, bounded raw range reads from `OpusFileStore`,
final class OpusSchemeHandler: NSObject, WKURLSchemeHandler {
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

        nonisolated init(data: Data, contentType: String, extraHeaders: [(String, String)]) {
            self.data = data
            self.contentType = contentType
            self.extraHeaders = extraHeaders
        }
    }

    private struct HandlerState: Sendable {
        var readyFlag = false
        var stoppedFlag = false
        var stoppedTaskIds: Set<UUID> = []
    }

    private struct AssetState: Sendable {
        var assetsByPath: [String: ServedAsset]
        var didLoadHtmlAsset = false
    }

    private struct SchemeReply: Sendable {
        let url: URL
        let statusCode: Int
        let headers: [String: String]
        let body: Data
        let includeBody: Bool

        nonisolated init(url: URL, statusCode: Int, headers: [String: String], body: Data, includeBody: Bool) {
            self.url = url
            self.statusCode = statusCode
            self.headers = headers
            self.body = body
            self.includeBody = includeBody
        }
    }

    nonisolated static let errorDomain = OpusSchemeHandlerError.errorDomain
    nonisolated static let urlScheme = "opus-app"
    nonisolated static let host = "localhost"
    nonisolated static let origin = "opus-app://localhost"
    nonisolated static let pageCSP = "default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval' blob:; style-src 'unsafe-inline'; img-src 'self' data: blob: opus-app:; font-src data:; media-src 'self' blob: opus-app:; connect-src 'self' opus-app: blob:; worker-src 'self' blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
    nonisolated static let requiredNoticeFiles: [String] = ["MPL-2.0.txt", "THIRD_PARTY_NOTICES.txt"]

    nonisolated static var pageURL: URL {
        buildSchemePageURL()
    }

    nonisolated static func buildSchemePageURL() -> URL {
        var components = URLComponents()
        components.scheme = urlScheme
        components.host = host
        components.path = "/Opus.html"
        return components.url ?? URL(fileURLWithPath: "/Opus.html")
    }

    let bundleDirectory: URL
    let manifest: Manifest
    let fileStore: OpusFileStore

    private let state = Mutex(HandlerState())
    private let assets: Mutex<AssetState>
    private let ioQueue = DispatchQueue(
        label: "app.opusconverter.scheme-io",
        qos: .userInitiated,
        attributes: .concurrent
    )

    @MainActor private var activeTasks: [UUID: any WKURLSchemeTask] = [:]
    @MainActor private var taskIdsByObject: [ObjectIdentifier: UUID] = [:]

    init(
        bundleDirectory: URL? = nil,
        fileStore: OpusFileStore = OpusFileStore(),
        startImmediately: Bool = true
    ) throws {
        let resolvedDir: URL
        if let bundleDirectory {
            resolvedDir = bundleDirectory
        } else if let url = Bundle.main.url(forResource: "WebBundle", withExtension: nil) {
            resolvedDir = url
        } else {
            throw OpusSchemeHandlerError.missingWebBundleDirectory
        }
        self.bundleDirectory = resolvedDir
        self.fileStore = fileStore

        let manifestURL = resolvedDir.appendingPathComponent("manifest.json", isDirectory: false)
        let manifestData = try Data(contentsOf: manifestURL)
        let decoded = try JSONDecoder().decode(Manifest.self, from: manifestData)
        self.manifest = decoded

        guard decoded.html.file == "Opus.html", decoded.html.bytes > 0 else {
            throw OpusSchemeHandlerError.invalidManifestHtmlEntry
        }

        let htmlURL = resolvedDir.appendingPathComponent(decoded.html.file, isDirectory: false)
        guard FileManager.default.fileExists(atPath: htmlURL.path) else {
            throw OpusSchemeHandlerError.missingHtmlResource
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
                throw OpusSchemeHandlerError.missingRequiredNotice(fileName: requiredNotice)
            }
        }

        self.assets = Mutex(AssetState(assetsByPath: table))
        super.init()

        if startImmediately {
            try ensureHtmlAssetLoaded()
            try ensureReady()
        }
    }

    nonisolated var origin: String {
        Self.origin
    }

    nonisolated var pageURL: URL {
        Self.pageURL
    }

    nonisolated var isReady: Bool {
        state.withLock { $0.readyFlag && !$0.stoppedFlag }
    }

    nonisolated var hasCachedHtmlAsset: Bool {
        assets.withLock { $0.didLoadHtmlAsset && $0.assetsByPath["/Opus.html"] != nil }
    }

    nonisolated var trackedStoppedTaskCount: Int {
        state.withLock { $0.stoppedTaskIds.count }
    }

    nonisolated func noticeText(named fileName: String) -> String? {
        guard let asset = servedAsset(forPath: "/" + fileName) else { return nil }
        return String(data: asset.data, encoding: .utf8)
    }

    nonisolated func releaseCachedHtmlAsset() {
        assets.withLock { current in
            current.assetsByPath.removeValue(forKey: "/Opus.html")
            current.didLoadHtmlAsset = false
        }
    }

    nonisolated func ensureReady() throws {
        try ensureHtmlAssetLoaded()
        state.withLock { current in
            current.stoppedFlag = false
            current.readyFlag = true
            current.stoppedTaskIds.removeAll()
        }
    }

    nonisolated func stop() {
        state.withLock { current in
            current.stoppedFlag = true
            current.readyFlag = false
        }
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                cancelAllActiveTasks()
            }
        } else {
            Task { @MainActor [weak self] in
                self?.cancelAllActiveTasks()
            }
        }
    }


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
        let headers = Self.lowercasedHeaders(from: request.allHTTPHeaderFields)
        let bodyResult: Data? = method == "POST"
            ? Self.readRequestBody(
                inlineBody: request.httpBody,
                stream: request.httpBodyStream,
                maxBytes: OpusFileStore.maxOutputChunkBytes
            )
            : nil

        ioQueue.async { [weak self] in
            guard let self, !self.consumeCanceledOrStopped(taskId) else { return }
            let reply = self.evaluateRequest(
                url: requestURL,
                method: method,
                headers: headers,
                bodyResult: bodyResult
            )
            guard !self.consumeCanceledOrStopped(taskId) else { return }
            Task { @MainActor [weak self] in
                self?.completeTask(taskId: taskId, reply: reply)
            }
        }
    }

    @MainActor
    func stopTask(_ urlSchemeTask: any WKURLSchemeTask) {
        let objId = ObjectIdentifier(urlSchemeTask)
        guard let taskId = taskIdsByObject.removeValue(forKey: objId) else { return }
        activeTasks.removeValue(forKey: taskId)
        _ = state.withLock { $0.stoppedTaskIds.insert(taskId) }
    }

    @MainActor
    private func completeTask(taskId: UUID, reply: SchemeReply) {
        let wasCanceled = clearStoppedMarker(for: taskId)
        guard let task = activeTasks.removeValue(forKey: taskId) else { return }
        taskIdsByObject.removeValue(forKey: ObjectIdentifier(task))
        guard !wasCanceled, !checkIsStopped() else { return }

        guard let response = HTTPURLResponse(
            url: reply.url,
            statusCode: reply.statusCode,
            httpVersion: "HTTP/1.1",
            headerFields: reply.headers
        ) else {
            task.didFailWithError(URLError(.cannotParseResponse))
            return
        }
        task.didReceive(response)
        if reply.includeBody && !reply.body.isEmpty {
            task.didReceive(reply.body)
        }
        task.didFinish()
    }

    @MainActor
    private func cancelAllActiveTasks() {
        let ids = Array(activeTasks.keys)
        activeTasks.removeAll()
        taskIdsByObject.removeAll()
        if !ids.isEmpty {
            state.withLock { $0.stoppedTaskIds.formUnion(ids) }
        }
    }


    nonisolated private func evaluateRequest(
        url: URL,
        method: String,
        headers: [String: String],
        bodyResult: Data?
    ) -> SchemeReply {
        let includeBody = method != "HEAD"
        let lowerRaw = url.absoluteString.lowercased()
        guard url.scheme?.lowercased() == Self.urlScheme,
              url.host?.lowercased() == Self.host,
              url.port == nil,
              !lowerRaw.contains("%2e%2e"),
              !lowerRaw.contains("%5c") else {
            return makeReply(
                url: url,
                statusCode: 404,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("not found".utf8),
                includeBody: includeBody
            )
        }

        let pathOnly = url.path.isEmpty ? "/" : url.path
        let queryString = url.query ?? ""
        guard pathOnly.hasPrefix("/"),
              !pathOnly.contains(".."),
              !pathOnly.contains("\\") else {
            return makeReply(
                url: url,
                statusCode: 404,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("not found".utf8),
                includeBody: includeBody
            )
        }

        if let outputToken = Self.matchOutputChunkPath(pathOnly), method == "POST" {
            return handleOutputChunkPost(
                url: url,
                token: outputToken,
                query: queryString,
                headers: headers,
                bodyResult: bodyResult
            )
        }

        if let importToken = Self.matchImportMediaPath(pathOnly), method == "GET" || method == "HEAD" {
            return handleImportRangeRequest(
                url: url,
                token: importToken,
                query: queryString,
                includeBody: method == "GET"
            )
        }

        if let artworkToken = Self.matchArtworkPath(pathOnly), method == "GET" || method == "HEAD" {
            guard queryString.isEmpty,
                  let artwork = (method == "GET"
                    ? fileStore.takeArtwork(token: artworkToken)
                    : fileStore.peekArtwork(token: artworkToken)) else {
                return makeReply(
                    url: url,
                    statusCode: 404,
                    contentType: "text/plain; charset=utf-8",
                    extraHeaders: [],
                    body: Data("unknown artwork token".utf8),
                    includeBody: includeBody
                )
            }
            return makeReply(
                url: url,
                statusCode: 200,
                contentType: artwork.mime,
                extraHeaders: [],
                body: artwork.data,
                includeBody: method == "GET"
            )
        }

        guard method == "GET" || method == "HEAD" else {
            return makeReply(
                url: url,
                statusCode: 405,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [("Allow", "GET, HEAD, POST")],
                body: Data("method not allowed".utf8),
                includeBody: includeBody
            )
        }

        let lookupPath = pathOnly == "/" ? "/Opus.html" : pathOnly
        if lookupPath == "/Opus.html", queryString.isEmpty, servedAsset(forPath: lookupPath) == nil {
            Log.engine.catching("preload engine html", { try ensureHtmlAssetLoaded() })
        }

        guard queryString.isEmpty, let asset = servedAsset(forPath: lookupPath) else {
            return makeReply(
                url: url,
                statusCode: 404,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("not found".utf8),
                includeBody: includeBody
            )
        }

        return makeReply(
            url: url,
            statusCode: 200,
            contentType: asset.contentType,
            extraHeaders: asset.extraHeaders,
            body: asset.data,
            includeBody: method == "GET"
        )
    }

    nonisolated private func handleImportRangeRequest(
        url: URL,
        token: String,
        query: String,
        includeBody: Bool
    ) -> SchemeReply {
        let params = Self.parseQuery(query)
        guard let startStr = params["start"], let start = Int64(startStr),
              let endStr = params["end"], let end = Int64(endStr) else {
            return makeReply(
                url: url,
                statusCode: 400,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("invalid range query".utf8),
                includeBody: includeBody
            )
        }
        do {
            let result = try fileStore.readImportWindow(token: token, start: start, end: end)
            return makeReply(
                url: url,
                statusCode: 200,
                contentType: "application/octet-stream",
                extraHeaders: [("X-Opus-Range", "\(start)-\(result.actualEnd)/\(result.totalSize)")],
                body: result.data,
                includeBody: includeBody
            )
        } catch OpusFileStoreError.unknownToken {
            return makeReply(
                url: url,
                statusCode: 404,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("unknown import token".utf8),
                includeBody: includeBody
            )
        } catch OpusFileStoreError.invalidRange {
            return makeReply(
                url: url,
                statusCode: 416,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("range not satisfiable".utf8),
                includeBody: includeBody
            )
        } catch {
            return makeReply(
                url: url,
                statusCode: 500,
                contentType: "text/plain; charset=utf-8",
                extraHeaders: [],
                body: Data("read error".utf8),
                includeBody: includeBody
            )
        }
    }

    nonisolated private func handleOutputChunkPost(
        url: URL,
        token: String,
        query: String,
        headers: [String: String],
        bodyResult: Data?
    ) -> SchemeReply {
        guard fileStore.verifyCapabilityToken(headers["x-opus-token"]) else {
            return makeReply(
                url: url,
                statusCode: 403,
                contentType: "application/json",
                extraHeaders: [],
                body: Data("{\"error\":\"forbidden\"}".utf8),
                includeBody: true
            )
        }

        let params = Self.parseQuery(query)
        guard let offsetStr = params["offset"], let offset = Int64(offsetStr), offset >= 0 else {
            return makeReply(
                url: url,
                statusCode: 400,
                contentType: "application/json",
                extraHeaders: [],
                body: Data("{\"error\":\"invalid_chunk\"}".utf8),
                includeBody: true
            )
        }

        if let lenStr = headers["content-length"] {
            guard let declaredLength = Int(lenStr),
                  declaredLength >= 1,
                  declaredLength <= OpusFileStore.maxOutputChunkBytes else {
                return makeReply(
                    url: url,
                    statusCode: 400,
                    contentType: "application/json",
                    extraHeaders: [],
                    body: Data("{\"error\":\"invalid_chunk\"}".utf8),
                    includeBody: true
                )
            }
        }

        guard let body = bodyResult,
              body.count >= 1,
              body.count <= OpusFileStore.maxOutputChunkBytes else {
            return makeReply(
                url: url,
                statusCode: 400,
                contentType: "application/json",
                extraHeaders: [],
                body: Data("{\"error\":\"invalid_chunk\"}".utf8),
                includeBody: true
            )
        }

        if let lenStr = headers["content-length"], let declaredLength = Int(lenStr), body.count != declaredLength {
            return makeReply(
                url: url,
                statusCode: 400,
                contentType: "application/json",
                extraHeaders: [],
                body: Data("{\"error\":\"truncated_chunk\"}".utf8),
                includeBody: true
            )
        }

        do {
            let endOffset = try fileStore.writeOutputChunk(token: token, offset: offset, data: body)
            return makeReply(
                url: url,
                statusCode: 200,
                contentType: "application/json",
                extraHeaders: [],
                body: Data("{\"offset\":\(endOffset)}".utf8),
                includeBody: true
            )
        } catch {
            let isStorageError: Bool
            if case OpusFileStoreError.storageFull = error {
                isStorageError = true
            } else {
                isStorageError = OpusSharedContainer.isOutOfSpaceError(error)
            }
            let statusCode = isStorageError ? 507 : 409
            let payload: [String: String] = [
                "error": "write_failed",
                "message": error.localizedDescription,
            ]
            let bodyData = Log.bridge.catching("encode scheme error payload", { try JSONSerialization.data(withJSONObject: payload) })
                ?? Data("{\"error\":\"write_failed\"}".utf8)
            return makeReply(
                url: url,
                statusCode: statusCode,
                contentType: "application/json",
                extraHeaders: [],
                body: bodyData,
                includeBody: true
            )
        }
    }


    nonisolated private func servedAsset(forPath path: String) -> ServedAsset? {
        assets.withLock { $0.assetsByPath[path] }
    }

    nonisolated private func ensureHtmlAssetLoaded() throws {
        if assets.withLock({ $0.didLoadHtmlAsset }) {
            return
        }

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

        assets.withLock { current in
            current.assetsByPath["/Opus.html"] = htmlAsset
            current.didLoadHtmlAsset = true
        }
    }

    nonisolated private func checkIsStopped() -> Bool {
        state.withLock { $0.stoppedFlag }
    }

    nonisolated private func consumeCanceledOrStopped(_ taskId: UUID) -> Bool {
        state.withLock { current in
            let wasCanceled = current.stoppedTaskIds.remove(taskId) != nil
            return current.stoppedFlag || wasCanceled
        }
    }

    nonisolated private func clearStoppedMarker(for taskId: UUID) -> Bool {
        state.withLock { $0.stoppedTaskIds.remove(taskId) != nil }
    }

    nonisolated private func makeReply(
        url: URL,
        statusCode: Int,
        contentType: String,
        extraHeaders: [(String, String)],
        body: Data,
        includeBody: Bool
    ) -> SchemeReply {
        var headers: [String: String] = [
            "Content-Type": contentType,
            "Content-Length": String(body.count),
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        ]
        for (name, value) in extraHeaders {
            headers[name] = value
        }
        return SchemeReply(
            url: url,
            statusCode: statusCode,
            headers: headers,
            body: body,
            includeBody: includeBody
        )
    }

    nonisolated private static func readRequestBody(
        inlineBody: Data?,
        stream: InputStream?,
        maxBytes: Int
    ) -> Data? {
        if let inlineBody {
            return inlineBody.count <= maxBytes ? inlineBody : nil
        }
        guard let stream else {
            return Data()
        }
        stream.open()
        defer { stream.close() }
        var out = Data()
        var buffer = [UInt8](repeating: 0, count: 32_768)
        while true {
            let readCount = stream.read(&buffer, maxLength: buffer.count)
            if readCount < 0 {
                return nil
            }
            if readCount == 0 {
                break
            }
            if out.count + readCount > maxBytes {
                return nil
            }
            out.append(buffer, count: readCount)
        }
        return out
    }

    nonisolated private static func lowercasedHeaders(from raw: [String: String]?) -> [String: String] {
        guard let raw, !raw.isEmpty else { return [:] }
        var out: [String: String] = [:]
        out.reserveCapacity(raw.count)
        for (k, v) in raw {
            out[k.lowercased()] = v
        }
        return out
    }

    nonisolated private static func matchImportMediaPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 3, parts[0] == "imports", parts[2] == "media", isHexToken32(parts[1]) else {
            return nil
        }
        return String(parts[1])
    }

    nonisolated private static func matchOutputChunkPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 3, parts[0] == "outputs", parts[2] == "chunk", isHexToken32(parts[1]) else {
            return nil
        }
        return String(parts[1])
    }

    nonisolated private static func matchArtworkPath(_ path: String) -> String? {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true)
        guard parts.count == 2, parts[0] == "artwork", isHexToken32(parts[1]) else {
            return nil
        }
        return String(parts[1])
    }

    nonisolated private static func isHexToken32(_ sub: Substring) -> Bool {
        guard sub.count == 32 else { return false }
        for b in sub.utf8 {
            let isDigit = b >= 0x30 && b <= 0x39
            let isLowerHex = b >= 0x61 && b <= 0x66
            if !isDigit && !isLowerHex { return false }
        }
        return true
    }

    nonisolated private static func parseQuery(_ query: String) -> [String: String] {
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

    nonisolated private static func loadVerifiedFile(at url: URL, expectedBytes: Int, expectedSha256: String) throws -> Data {
        let data = try Data(contentsOf: url)
        guard data.count == expectedBytes else {
            throw OpusSchemeHandlerError.assetSizeMismatch(fileName: url.lastPathComponent)
        }
        let digest = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        guard digest == expectedSha256.lowercased() else {
            throw OpusSchemeHandlerError.assetDigestMismatch(fileName: url.lastPathComponent)
        }
        return data
    }
}
