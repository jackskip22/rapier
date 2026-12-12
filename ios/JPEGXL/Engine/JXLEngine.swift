// SPDX-License-Identifier: MIT
// Typed off-main-thread Swift async interface around rapier-jxl.
// Heavy work (ImageIO 16-bit admission, DNG 1.7 TIFF/SOF3 unpacking, SHA-256/MD5 digests, custom-scheme WKURLSchemeHandler
// binary transport, and WebAssembly SIMD + optional WebGPU execution in `com.apple.WebKit.WebContent`)
// runs off the main thread; only lightweight `WKWebView` lifecycle and JSON control envelopes touch `@MainActor`.
import Foundation
import os
import UIKit
import WebKit

/// The engine's milestones in the system log (subsystem app.jpegxl, category engine): page load, ready, each job's dispatch,
/// its end and every failure, so a stalled conversion on a device or a Release build says where it stopped.
let jxlEngineLog = Logger(subsystem: "app.jpegxl", category: "engine")

public protocol JXLEngineProtocol: Sendable {
    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput

    func encodeProRAWDNG(
        _ dngData: Data,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput

    func decodeProRAWDNG(_ dngData: Data) async throws -> JXLDNGDecodedRawImage

    func restoreJPEG(_ jxlData: Data) async throws -> Data
    func decode(_ jxlData: Data) async throws -> JXLDecodedImage
    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo
    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool
    func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind?,
        achievedQuality: Double?
    ) async throws -> Bool

    func encodeAnimation(
        width: Int,
        height: Int,
        loops: Int,
        frames: [JXLAnimationFrameInput],
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLAnimationEncodeOutput

    func decodeAnimation(_ jxlData: Data) async throws -> JXLDecodedAnimation
    func decodeHDR(_ jxlData: Data) async throws -> JXLDecodedHDRImage
    func encodeRGBA8(
        _ rgbaBytes: Data,
        width: Int,
        height: Int,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput

    func probeMediabunnyVideo(
        at url: URL,
        mimeType: String,
        includePoster: Bool
    ) async throws -> JXLMediabunnyVideoInfo

    func readMediabunnyVideo(
        at url: URL,
        mimeType: String,
        startSeconds: Double,
        endSeconds: Double,
        fps: Int,
        longSide: Int,
        targetWidth: Int?,
        targetHeight: Int?,
        budget: Int,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLMediabunnyVideoFrames

    func prepareVideoTrimSession(
        videoURL: URL?,
        mimeType: String,
        posterPNGData: Data?
    ) async throws -> JXLVideoTrimSession

    func releaseVideoTrimSession(id: String) async
}

public extension JXLEngineProtocol {
    func encodeAnimation(
        width: Int,
        height: Int,
        loops: Int = 0,
        frames: [JXLAnimationFrameInput],
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLAnimationEncodeOutput {
        try await JXLEngine.shared.encodeAnimation(
            width: width,
            height: height,
            loops: loops,
            frames: frames,
            options: options,
            onProgress: onProgress
        )
    }
    func encodeProRAWDNG(
        _ dngData: Data,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        var opts = options
        opts.preserveProRAWDNG = true
        return try await encode(dngData, fileName: "Image.DNG", options: opts, onProgress: onProgress)
    }

    func decodeProRAWDNG(_ dngData: Data) async throws -> JXLDNGDecodedRawImage {
        try await JXLEngine.shared.decodeProRAWDNG(dngData)
    }

    func decodeAnimation(_ jxlData: Data) async throws -> JXLDecodedAnimation {
        try await JXLEngine.shared.decodeAnimation(jxlData)
    }

    func decodeHDR(_ jxlData: Data) async throws -> JXLDecodedHDRImage {
        try await JXLEngine.shared.decodeHDR(jxlData)
    }

    func encodeRGBA8(
        _ rgbaBytes: Data,
        width: Int,
        height: Int,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        try await JXLEngine.shared.encodeRGBA8(
            rgbaBytes,
            width: width,
            height: height,
            options: options,
            onProgress: onProgress
        )
    }

    func probeMediabunnyVideo(
        at url: URL,
        mimeType: String,
        includePoster: Bool = true
    ) async throws -> JXLMediabunnyVideoInfo {
        try await JXLEngine.shared.probeMediabunnyVideo(
            at: url,
            mimeType: mimeType,
            includePoster: includePoster
        )
    }

    func readMediabunnyVideo(
        at url: URL,
        mimeType: String,
        startSeconds: Double,
        endSeconds: Double,
        fps: Int,
        longSide: Int,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil,
        budget: Int,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLMediabunnyVideoFrames {
        try await JXLEngine.shared.readMediabunnyVideo(
            at: url,
            mimeType: mimeType,
            startSeconds: startSeconds,
            endSeconds: endSeconds,
            fps: fps,
            longSide: longSide,
            targetWidth: targetWidth,
            targetHeight: targetHeight,
            budget: budget,
            onProgress: onProgress
        )
    }

    func prepareVideoTrimSession(
        videoURL: URL?,
        mimeType: String,
        posterPNGData: Data?
    ) async throws -> JXLVideoTrimSession {
        try await JXLEngine.shared.prepareVideoTrimSession(
            videoURL: videoURL,
            mimeType: mimeType,
            posterPNGData: posterPNGData
        )
    }

    func releaseVideoTrimSession(id: String) async {
        await JXLEngine.shared.releaseVideoTrimSession(id: id)
    }

    func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind? = nil,
        achievedQuality: Double? = nil
    ) async throws -> Bool {
        try await JXLEngine.shared.verifyConvertedOutput(
            sourceURL: sourceURL,
            encodedBytes: encodedBytes,
            options: options,
            keptKind: keptKind,
            achievedQuality: achievedQuality
        )
    }
}

public struct JXLEngineCapabilities: Equatable, Sendable {
    public let wasmSIMD: Bool
    public let webGPU: Bool
    public let isSecureContext: Bool
}

public struct JXLVideoTrimSession: Equatable, Sendable {
    public let id: String
    public let pageURL: URL
    let schemeHandler: JXLSchemeHandler
    public let videoPath: String?
    public let posterPath: String?

    init(
        id: String,
        pageURL: URL,
        schemeHandler: JXLSchemeHandler,
        videoPath: String?,
        posterPath: String?
    ) {
        self.id = id
        self.pageURL = pageURL
        self.schemeHandler = schemeHandler
        self.videoPath = videoPath
        self.posterPath = posterPath
    }
}

private final class WeakMessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(target: WKScriptMessageHandler) {
        self.target = target
        super.init()
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

@MainActor
private final class EngineWebHost: NSObject, WKScriptMessageHandler, WKNavigationDelegate {
    private static let handlerName = "rapierJXL"
    private static let maxProvisionalRetries = 2
    private static let policyInterruptedErrorCode = 102
    private var pageURL: URL
    private let schemeHandler: JXLSchemeHandler
    private var webView: WKWebView?
    private var starting = false
    private var provisionalRetryCount = 0
    private(set) var webProcessReloadCount = 0
    private(set) var provisionalNavigationRetryCount = 0
    private(set) var blockedNavigationCount = 0
    private var readyWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var activeJob: (
        id: String,
        continuation: CheckedContinuation<[String: Any], Error>,
        onProgress: (@Sendable (Double) -> Void)?,
        onStarted: (@Sendable (String) -> Void)?
    )?
    private var memoryWarningObserver: NSObjectProtocol?

    init(
        pageURL: URL,
        schemeHandler: JXLSchemeHandler
    ) {
        self.pageURL = pageURL
        self.schemeHandler = schemeHandler
        super.init()
        self.memoryWarningObserver = NotificationCenter.default.addObserver(
            forName: UIApplication.didReceiveMemoryWarningNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, self.activeJob == nil else { return }
                self.recycleIfIdle()
            }
        }
    }

    deinit {
        if let obs = memoryWarningObserver {
            NotificationCenter.default.removeObserver(obs)
        }
    }

    private func createAndLoadWebView() {
        starting = true
        let controller = WKUserContentController()
        controller.add(WeakMessageProxy(target: self), name: Self.handlerName)

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.setURLSchemeHandler(schemeHandler, forURLScheme: JXLSchemeHandler.urlScheme)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.suppressesIncrementalRendering = true

        provisionalRetryCount = 0
        let wk = WKWebView(frame: .zero, configuration: config)
        wk.navigationDelegate = self
        #if DEBUG
        wk.isInspectable = true
        #endif
        self.webView = wk
        Self.keepInWindow(wk)
        jxlEngineLog.notice("web view created, loading the engine page")
        wk.load(Self.makePageRequest(url: pageURL))
    }

    /// The engine's web view lives in the app's window, 1 point and fully transparent: WebKit suspends the content process of
    /// a web view outside any window, and a conversion then never finishes (journey runs 48472220973 and 48488632660 on the
    /// Release build: the job started, then RunningBoard and WebKit's process suspension logged, and nothing came back).
    private static func keepInWindow(_ wk: WKWebView) {
        guard wk.window == nil else { return }
        let windows = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows)
        guard let window = windows.first(where: \.isKeyWindow) ?? windows.first else {
            jxlEngineLog.notice("no window yet for the engine web view")
            return
        }
        wk.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
        wk.alpha = 0.01
        wk.isUserInteractionEnabled = false
        wk.isAccessibilityElement = false
        wk.accessibilityElementsHidden = true
        window.insertSubview(wk, at: 0)
    }

    private static func detachAndReleaseWebView(_ old: WKWebView?) {
        guard let old else { return }
        old.removeFromSuperview()
        old.navigationDelegate = nil
        old.stopLoading()
        old.configuration.userContentController.removeAllScriptMessageHandlers()
        DispatchQueue.main.async {
            withExtendedLifetime(old) {}
        }
    }

    func ensureReady() async throws {
        if let wk = webView {
            if !starting {
                if wk.url == nil {
                    starting = true
                    provisionalRetryCount = 0
                    wk.load(Self.makePageRequest(url: pageURL))
                } else {
                    return
                }
            }
        } else if !starting {
            createAndLoadWebView()
        }

        if let webView { Self.keepInWindow(webView) }
        jxlEngineLog.notice("waiting for the engine page to be ready")
        let waiterId = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                if Task.isCancelled {
                    cont.resume(throwing: CancellationError())
                } else {
                    readyWaiters[waiterId] = cont
                }
            }
        } onCancel: {
            Task { @MainActor [weak self] in
                self?.readyWaiters.removeValue(forKey: waiterId)?.resume(throwing: CancellationError())
            }
        }
    }

    func dispatchJob(
        id: String,
        payloadJSON: String,
        onStarted: (@Sendable (String) -> Void)?,
        onProgress: (@Sendable (Double) -> Void)?,
        onCancel: (@Sendable () -> Void)? = nil
    ) async throws -> [String: Any] {
        try await ensureReady()
        if let webView { Self.keepInWindow(webView) }
        do {
            return try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { (cont: CheckedContinuation<[String: Any], Error>) in
                    guard let webView else {
                        cont.resume(throwing: JXLError(code: "JXL_BRIDGE", message: "The WebContent process stopped before dispatch."))
                        return
                    }
                    if Task.isCancelled {
                        onCancel?()
                        cont.resume(throwing: CancellationError())
                        return
                    }
                    self.activeJob = (id, cont, onProgress, onStarted)
                    jxlEngineLog.notice("job \(id, privacy: .public) dispatched")
                    webView.evaluateJavaScript(
                        "Boolean(window.rapierJXL && (window.rapierJXL.run(\(payloadJSON)), true));"
                    ) { [weak self, weak webView] result, evalError in
                        guard let self, self.activeJob?.id == id else { return }
                        if evalError != nil || (result as? Bool) != true {
                            jxlEngineLog.error("job \(id, privacy: .public) did not start: \(String(describing: evalError), privacy: .public)")
                            if let webView, webView === self.webView {
                                self.webViewWebContentProcessDidTerminate(webView)
                            } else {
                                let running = self.activeJob
                                self.activeJob = nil
                                running?.continuation.resume(
                                    throwing: JXLError(code: "JXL_BRIDGE", message: "The encoder worker restarted. Try again.")
                                )
                            }
                        }
                    }
                }
            } onCancel: {
                onCancel?()
                Task { @MainActor [weak self] in
                    self?.webView?.evaluateJavaScript("window.rapierJXL && window.rapierJXL.cancel(\"\(id)\");", completionHandler: nil)
                }
            }
        } catch let error as JXLError where error.code == "JXL_CANCELED" {
            throw CancellationError()
        }
    }

    func recycleWorker() {
        guard activeJob == nil else { return }
        let old = webView
        webView = nil
        starting = false
        Self.detachAndReleaseWebView(old)
    }

    func shutdown() {
        if let obs = memoryWarningObserver {
            NotificationCenter.default.removeObserver(obs)
            memoryWarningObserver = nil
        }
        teardown(with: JXLError(code: "JXL_BRIDGE", message: "The encoder worker stopped."))
    }

    private func recycleIfIdle() {
        guard activeJob == nil && readyWaiters.isEmpty else { return }
        recycleWorker()
    }

    private static func makePageRequest(url: URL) -> URLRequest {
        URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
    }

    func isAllowedNavigationURL(_ candidate: URL?) -> Bool {
        guard let candidate,
              let scheme = candidate.scheme?.lowercased(),
              scheme == JXLSchemeHandler.urlScheme,
              candidate.host?.lowercased() == JXLSchemeHandler.host,
              candidate.port == nil,
              candidate.path == pageURL.path else {
            return false
        }
        return true
    }

    #if DEBUG
    func simulateWebContentTerminationForTesting() {
        guard let webView else { return }
        webViewWebContentProcessDidTerminate(webView)
    }

    func simulateProvisionalNavigationFailureForTesting(_ error: Error) {
        guard let webView else { return }
        self.webView(webView, didFailProvisionalNavigation: nil, withError: error)
    }
    #endif

    // MARK: - WKScriptMessageHandler & WKNavigationDelegate

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard message.frameInfo.isMainFrame,
              origin.protocol.lowercased() == JXLSchemeHandler.urlScheme,
              origin.host.lowercased() == JXLSchemeHandler.host,
              origin.port == 0,
              let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            jxlEngineLog.error("engine message refused from \(message.frameInfo.securityOrigin.protocol, privacy: .public)://\(message.frameInfo.securityOrigin.host, privacy: .public)")
            return
        }

        let kind = dict["type"] as? String
        if kind != "progress" {
            jxlEngineLog.notice("engine says \(kind ?? "?", privacy: .public) for \((dict["id"] as? String) ?? "-", privacy: .public)")
        }
        switch kind {
        case "ready":
            starting = false
            provisionalRetryCount = 0
            let waiters = readyWaiters.values
            readyWaiters.removeAll()
            waiters.forEach { $0.resume() }

        case "started":
            if let id = dict["id"] as? String, activeJob?.id == id {
                activeJob?.onStarted?(id)
            }

        case "progress":
            if let id = dict["id"] as? String,
               activeJob?.id == id,
               let fraction = (dict["fraction"] as? NSNumber)?.doubleValue {
                activeJob?.onProgress?(fraction)
            }

        case "done":
            if let id = dict["id"] as? String, let current = activeJob, current.id == id {
                activeJob = nil
                let meta = (dict["meta"] as? [String: Any]) ?? [:]
                current.continuation.resume(returning: meta)
            }

        case "error":
            let code = (dict["code"] as? String) ?? "JXL_INTERNAL"
            let errMsg = (dict["message"] as? String) ?? "Unknown worker failure."
            let err = JXLError(code: code, message: errMsg)
            if let id = dict["id"] as? String, let current = activeJob, current.id == id {
                activeJob = nil
                current.continuation.resume(throwing: err)
            } else {
                teardown(with: err)
            }

        default:
            break
        }
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        guard webView === self.webView,
              let targetFrame = navigationAction.targetFrame,
              targetFrame.isMainFrame,
              isAllowedNavigationURL(navigationAction.request.url) else {
            blockedNavigationCount += 1
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
    ) {
        guard webView === self.webView,
              navigationResponse.isForMainFrame,
              JXLSchemeHandler.isServedPageResponse(navigationResponse.response),
              isAllowedNavigationURL(navigationResponse.response.url) else {
            blockedNavigationCount += 1
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        jxlEngineLog.error("engine page failed to load: \(error.localizedDescription, privacy: .public)")
        guard webView === self.webView else { return }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == Self.policyInterruptedErrorCode {
            if starting {
                teardown(with: JXLError(code: "JXL_BRIDGE", message: "Engine page navigation was refused by policy (\(blockedNavigationCount) refused by the engine's own checks)."))
            }
            return
        }
        if provisionalRetryCount < Self.maxProvisionalRetries {
            provisionalRetryCount += 1
            provisionalNavigationRetryCount += 1
            starting = true
            let targetURL = pageURL
            Task { @MainActor [weak self, weak webView] in
                try? await Task.sleep(nanoseconds: 40_000_000)
                guard let self, let webView, webView === self.webView, self.starting else { return }
                webView.load(Self.makePageRequest(url: targetURL))
            }
            return
        }
        teardown(with: JXLError(code: "JXL_BRIDGE", message: "Engine page failed to load: \(error.localizedDescription)"))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        jxlEngineLog.error("engine page failed: \(error.localizedDescription, privacy: .public)")
        guard webView === self.webView else { return }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled {
            return
        }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == Self.policyInterruptedErrorCode && !starting {
            return
        }
        teardown(with: JXLError(code: "JXL_BRIDGE", message: "Engine navigation failed: \(error.localizedDescription)"))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView else { return }
        jxlEngineLog.error("engine web content process ended; reloading")
        webProcessReloadCount += 1
        let running = activeJob
        activeJob = nil
        starting = true
        provisionalRetryCount = 0
        webView.load(Self.makePageRequest(url: pageURL))
        running?.continuation.resume(
            throwing: JXLError(code: "JXL_BRIDGE", message: "The encoder worker restarted. Try again.")
        )
    }

    private func teardown(with error: JXLError) {
        jxlEngineLog.error("engine torn down: \(error.code, privacy: .public) \(error.message, privacy: .public)")
        let old = webView
        webView = nil
        starting = false
        provisionalRetryCount = 0
        Self.detachAndReleaseWebView(old)
        let waiters = readyWaiters.values
        readyWaiters.removeAll()
        let running = activeJob
        activeJob = nil
        waiters.forEach { $0.resume(throwing: error) }
        running?.continuation.resume(throwing: error)
    }
}

public actor JXLEngine: JXLEngineProtocol {
    public static let shared = JXLEngine()
    /// Decoded pixel buffers at or above 4 MB stream from disk in 64 KB chunks so Host drops RAM before WebContent Wasm runs.
    public static let pixelFileStreamThresholdBytes: Int = 4 * 1_048_576

    private let bundleDirectoryOverride: URL?
    public private(set) var memoryGuard: JXLMemoryGuard
    private var server: JXLSchemeHandler?
    private var webHost: EngineWebHost?

    private var isBusy = false
    private var turnQueue: [(id: UUID, continuation: CheckedContinuation<Void, Error>)] = []

    /// Test hook notified when the Web Worker begins executing a job.
    var onJobStarted: (@Sendable (String) -> Void)?
    private var maxJobOutputBytesOverride: Int?

    public init(bundleDirectory: URL? = nil, memoryGuard: JXLMemoryGuard = JXLMemoryGuard()) {
        self.bundleDirectoryOverride = bundleDirectory
        self.memoryGuard = memoryGuard
    }

    deinit {
        let host = webHost
        let srv = server
        if let host {
            Task { @MainActor in
                host.shutdown()
                Task.detached { srv?.stop() }
            }
        } else {
            srv?.stop()
        }
    }

    public func updateMemoryGuard(_ guardInstance: JXLMemoryGuard) {
        self.memoryGuard = guardInstance
    }

    public func setOnJobStarted(_ callback: (@Sendable (String) -> Void)?) {
        self.onJobStarted = callback
    }

    func setMaxJobOutputBytesForTesting(_ limit: Int?) {
        self.maxJobOutputBytesOverride = limit
    }

    var schemeHandlerForTesting: JXLSchemeHandler? {
        try? ensureServer()
    }

    public func warmUp() async throws {
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()
        let (_, host) = try await ensureRuntime()
        try await host.ensureReady()
    }

    public func probeCapabilities() async throws -> JXLEngineCapabilities {
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()
        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        defer { srv.clearJobBuffers(jobId: id) }
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: ["id": id, "op": "probe"],
            id: id,
            expectedOutputs: [],
            onProgress: nil
        )
        return JXLEngineCapabilities(
            wasmSIMD: (meta["wasmSimd"] as? Bool) ?? false,
            webGPU: (meta["webgpu"] as? Bool) ?? false,
            isSecureContext: (meta["isSecureContext"] as? Bool) ?? false
        )
    }

    public func encode(
        _ data: Data,
        fileName: String? = nil,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        try validateOptions(options)
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let keepDNG = options.effectivePreserveProRAWDNG
            && options.longerSide == nil
            && options.maxBytes == nil
            && !options.removeLocation
            && options.crop == nil
        let stripLoc = options.removeLocation
        let guardSnapshot = self.memoryGuard
        let effort = options.effort
        let maxPx = options.maxPixels
        let side = options.longerSide
        let cropSpec = options.crop
        let admitted = try await Task.detached(priority: .userInitiated) {
            try JXLImageAdmission.admit(
                data: data,
                fileName: fileName,
                preserveProRAWDNG: keepDNG,
                removeLocation: stripLoc,
                memoryGuard: guardSnapshot,
                effort: effort,
                maxPixels: maxPx,
                longerSide: side,
                crop: cropSpec
            )
        }.value
        return try await runEncode(admitted: admitted, options: options, alreadyHoldingTurn: true, onProgress: onProgress)
    }

    public func encodeFile(
        at url: URL,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        try validateOptions(options)
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let keepDNG = options.effectivePreserveProRAWDNG
            && options.longerSide == nil
            && options.maxBytes == nil
            && !options.removeLocation
            && options.crop == nil
        let stripLoc = options.removeLocation
        let guardSnapshot = self.memoryGuard
        let effort = options.effort
        let maxPx = options.maxPixels
        let side = options.longerSide
        let cropSpec = options.crop
        let admitted = try await Task.detached(priority: .userInitiated) {
            try JXLImageAdmission.admit(
                fileURL: url,
                preserveProRAWDNG: keepDNG,
                removeLocation: stripLoc,
                memoryGuard: guardSnapshot,
                effort: effort,
                maxPixels: maxPx,
                longerSide: side,
                crop: cropSpec
            )
        }.value
        return try await runEncode(admitted: admitted, options: options, alreadyHoldingTurn: true, onProgress: onProgress)
    }

    public func encodeProRAWDNG(
        _ dngData: Data,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        try validateOptions(options)
        let info = try JXLDNGConverter.inspect(data: dngData)
        return try await runProRAWDNGEncode(
            dngData: dngData,
            width: info.width,
            height: info.height,
            bitDepth: info.bitsPerSample,
            tileWidth: info.tileWidth,
            tileHeight: info.tileHeight,
            options: options,
            onProgress: onProgress
        )
    }

    public func decodeProRAWDNG(_ dngData: Data) async throws -> JXLDNGDecodedRawImage {
        guard !dngData.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "DNG input is empty.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        return try await JXLDNGConverter.decodeRawImage(dngData: dngData) { [weak self] jxlChunk, expW, expH, expCh, bits, sf in
            guard let self else {
                throw JXLError(code: "JXL_BRIDGE", message: "Engine was deallocated during DNG tile decode.")
            }
            return try await self.runRawTileDecodeLocked(
                srv: srv,
                host: host,
                jxlBytes: jxlChunk,
                expectedWidth: expW,
                expectedHeight: expH,
                expectedChannels: expCh,
                bitDepth: bits,
                sampleFormat: sf
            )
        }
    }

    public func encodeAnimation(
        width: Int,
        height: Int,
        loops: Int = 0,
        frames: [JXLAnimationFrameInput],
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLAnimationEncodeOutput {
        try validateOptions(options)
        guard width > 0, height > 0 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Animation dimensions must be positive.")
        }
        guard !frames.isEmpty, frames.count <= 3600 else {
            throw JXLError(code: "JXL_FRAMING", message: "Animation requires between 1 and 3600 frames.")
        }
        let pixelsPerFrame = width * height
        guard pixelsPerFrame <= 24_000_000, pixelsPerFrame * frames.count <= 80_000_000 else {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Animation exceeds frame or memory limits.")
        }
        let frameByteCount = pixelsPerFrame * 4
        for (idx, frame) in frames.enumerated() where frame.rgbaBytes.count != frameByteCount {
            throw JXLError(
                code: "JXL_INPUT",
                message: "Frame \(idx + 1) raster size (\(frame.rgbaBytes.count)) does not match \(width)x\(height) RGBA."
            )
        }

        let clampedEffort = min(9, max(1, options.effort))
        let totalRawBytes = frameByteCount * frames.count
        let shouldRecycle = totalRawBytes >= 64 * 1_048_576

        let tempDir = FileManager.default.temporaryDirectory
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(totalRawBytes), at: tempDir)
        let tempURL = tempDir
            .appendingPathComponent("jxl-anim-in-\(UUID().uuidString.lowercased()).rgba", isDirectory: false)
        guard FileManager.default.createFile(atPath: tempURL.path, contents: nil) else {
            try JXLDiskSpace.ensureAvailable(requiredBytes: max(1, Int64(totalRawBytes)), at: tempDir)
            throw JXLError(code: "JXL_IO", message: "Could not create temporary animation frame file.")
        }
        defer { try? FileManager.default.removeItem(at: tempURL) }
        do {
            let handle = try FileHandle(forWritingTo: tempURL)
            defer { try? handle.close() }
            for frame in frames {
                try Task.checkCancellation()
                try handle.write(contentsOf: frame.rgbaBytes)
            }
        } catch is CancellationError {
            throw CancellationError()
        } catch {
            throw JXLDiskSpace.normalizeWriteError(error)
        }

        let durations = frames.map(\.durationMs)
        let clampedLoops = max(0, min(65_535, loops))

        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .file(tempURL, byteCount: totalRawBytes))
        defer {
            srv.clearJobBuffers(jobId: id)
            if shouldRecycle {
                Task { @MainActor in host.recycleWorker() }
            }
        }

        var jsOptions: [String: Any] = [
            "effort": clampedEffort,
        ]
        if !options.allowWebGPU {
            jsOptions["webgpu"] = false
        }
        switch options.fidelity {
        case .exact:
            jsOptions["fidelity"] = "exact"
        case .lossy(let q):
            jsOptions["quality"] = q
        case .ssimulacra2(let s2):
            jsOptions["ssimulacra2"] = s2
        }

        let job: [String: Any] = [
            "id": id,
            "op": "encodeAnimation",
            "mime": "application/x-rgba-animation",
            "animationSpec": [
                "width": width,
                "height": height,
                "loops": clampedLoops,
                "durations": durations,
                "colorSpace": "srgb",
            ],
            "options": jsOptions,
        ]

        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: onProgress
        )
        guard let outBytes = srv.takeOutput(jobId: id, kind: "result"), JXLSignature.isValidJPEGXL(outBytes) else {
            throw JXLError(code: "JXL_BRIDGE", message: "Worker finished animation encode without valid JPEG XL output.")
        }

        let keptRaw = (meta["kept"] as? String) ?? (options.fidelity == .exact ? "pixels" : "lossy")
        let resolvedKept = JXLKeptKind(rawValue: keptRaw) ?? (options.fidelity == .exact ? .pixels : .lossy)
        return JXLAnimationEncodeOutput(
            bytes: outBytes,
            width: (meta["width"] as? NSNumber)?.intValue ?? width,
            height: (meta["height"] as? NSNumber)?.intValue ?? height,
            frameCount: (meta["frameCount"] as? NSNumber)?.intValue ?? frames.count,
            loops: (meta["loops"] as? NSNumber)?.intValue ?? clampedLoops,
            sha256: JXLDigest.sha256Hex(outBytes),
            kept: resolvedKept,
            meetsTarget: (meta["meetsTarget"] as? Bool) ?? true
        )
    }

    public func encodeRGBA8(
        _ rgbaBytes: Data,
        width: Int,
        height: Int,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        try validateOptions(options)
        guard width > 0, height > 0, rgbaBytes.count == width * height * 4 else {
            throw JXLError(code: "JXL_INPUT", message: "RGBA8 buffer does not match \(width)x\(height).")
        }
        let admitted = JXLAdmittedSource.decodedPixels(
            rgbaBytes: rgbaBytes,
            width: width,
            height: height,
            bitDepth: 8,
            colorSpace: "srgb",
            transferFunction: nil,
            iccProfile: nil,
            exifBytes: nil,
            xmpPacket: nil,
            locationRemoved: false,
            originalBytes: rgbaBytes.count
        )
        var cleanOpts = options
        cleanOpts.preserveMetadata = false
        return try await runEncode(admitted: admitted, options: cleanOpts, onProgress: onProgress)
    }

    public func encodeImage(
        _ image: UIImage,
        options: JXLEncodeOptions = JXLEncodeOptions(),
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        guard let pngData = image.pngData() else {
            throw JXLError(code: "JXL_INPUT", message: "UIImage contains no PNG-representable raster.")
        }
        return try await encode(pngData, fileName: "Image.png", options: options, onProgress: onProgress)
    }

    public func recompressJPEG(
        _ jpegData: Data,
        effort: Int = 7,
        gainMap: Bool = true,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLEncodeOutput {
        guard (1...9).contains(effort) else {
            throw JXLError(code: "JXL_OPTIONS", message: "JPEG lossless recompression effort must be 1...9.")
        }
        guard !jpegData.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "JPEG input is empty.")
        }

        if JXLImageAdmission.requiresColorManagedJPEGDecode(data: jpegData) {
            throw JXLError(
                code: "JXL_UNSUPPORTED",
                message: "CMYK or non-YCbCr JPEG requires color-managed pixel conversion instead of lossless YCbCr recompression."
            )
        }
        let admitted = try JXLImageAdmission.admit(data: jpegData, fileName: "input.jpg", preserveProRAWDNG: false)
        let (w, h): (Int, Int)
        switch admitted {
        case .passThroughData(_, _, let width, let height, _, let isJPEG) where isJPEG:
            w = width
            h = height
        default:
            throw JXLError(
                code: "JXL_UNSUPPORTED",
                message: "JPEG input requires color-managed pixel conversion."
            )
        }
        let memEst = try memoryGuard.checkAdmission(
            width: w,
            height: h,
            bitDepth: 8,
            effort: effort,
            isLosslessJPEGRecompress: true,
            hostDecodedPixels: false,
            inputFileBytes: jpegData.count
        )

        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jpegData))
        defer {
            srv.clearJobBuffers(jobId: id)
            if memEst.recycleWorkerAfterJob {
                Task { @MainActor in host.recycleWorker() }
            }
        }

        let job: [String: Any] = [
            "id": id,
            "op": "recompress",
            "mime": "image/jpeg",
            "options": [
                "effort": effort,
                "gainMap": gainMap,
            ],
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: onProgress
        )
        guard let outBytes = srv.takeOutput(jobId: id, kind: "result"), JXLSignature.isValidJPEGXL(outBytes) else {
            throw JXLError(code: "JXL_BRIDGE", message: "Worker finished JPEG recompression without valid JPEG XL bytes.")
        }

        return JXLEncodeOutput(
            bytes: outBytes,
            width: (meta["width"] as? NSNumber)?.intValue ?? w,
            height: (meta["height"] as? NSNumber)?.intValue ?? h,
            kept: .jpegBytes,
            meetsTarget: (meta["meetsTarget"] as? Bool) ?? true,
            sha256: JXLDigest.sha256Hex(outBytes),
            originalBytes: jpegData.count,
            usedWebGPU: false,
            achievedQuality: 100
        )
    }

    public func restoreJPEG(_ jxlData: Data) async throws -> Data {
        guard !jxlData.isEmpty else {
            throw JXLError(code: "JXL_INPUT", message: "JPEG XL input is empty.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jxlData))
        defer { srv.clearJobBuffers(jobId: id) }

        let job: [String: Any] = ["id": id, "op": "restore", "mime": "image/jxl"]
        _ = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: nil
        )
        guard let restored = srv.takeOutput(jobId: id, kind: "result"), JXLSignature.isJPEG(restored) else {
            throw JXLError(code: "JXL_RECONSTRUCTION", message: "Restored output is not a valid JPEG.")
        }
        return restored
    }

    public func probeMediabunnyVideo(
        at url: URL,
        mimeType: String,
        includePoster: Bool = true
    ) async throws -> JXLMediabunnyVideoInfo {
        let byteCount = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard byteCount > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "This file has no picture.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .file(url, byteCount: byteCount))
        defer { srv.clearJobBuffers(jobId: id) }

        let job: [String: Any] = [
            "id": id,
            "op": "probeVideo",
            "mime": mimeType,
            "fileName": url.lastPathComponent,
            "includePoster": includePoster,
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: includePoster ? ["poster"] : [],
            onProgress: nil
        )
        let width = (meta["width"] as? NSNumber)?.intValue ?? 0
        let height = (meta["height"] as? NSNumber)?.intValue ?? 0
        let origin = (meta["origin"] as? NSNumber)?.doubleValue ?? 0
        let duration = (meta["duration"] as? NSNumber)?.doubleValue ?? 0
        let sound = (meta["sound"] as? Bool) ?? false
        guard width > 0, height > 0, duration.isFinite, duration > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "This file has no picture.")
        }
        let posterData = includePoster ? srv.takeOutput(jobId: id, kind: "poster") : nil
        let posterW = (meta["posterWidth"] as? NSNumber)?.intValue ?? 0
        let posterH = (meta["posterHeight"] as? NSNumber)?.intValue ?? 0
        let validPoster: Data?
        if let posterData, posterW > 0, posterH > 0, posterData.count == posterW * posterH * 4 {
            validPoster = posterData
        } else {
            validPoster = nil
        }
        return JXLMediabunnyVideoInfo(
            width: width,
            height: height,
            originSeconds: origin,
            durationSeconds: duration,
            hasAudio: sound,
            posterRGBA: validPoster,
            posterWidth: validPoster != nil ? posterW : 0,
            posterHeight: validPoster != nil ? posterH : 0
        )
    }

    public func prepareVideoTrimSession(
        videoURL: URL?,
        mimeType: String,
        posterPNGData: Data?
    ) async throws -> JXLVideoTrimSession {
        let srv = try ensureServer()
        let id = "trim-\(UUID().uuidString.lowercased())"
        var videoPath: String? = nil
        if let videoURL {
            let byteCount = (try? videoURL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
            if byteCount > 0 {
                srv.registerInput(key: id, source: .file(videoURL, byteCount: byteCount), contentType: mimeType)
                videoPath = "./in/\(id)"
            }
        }
        var posterPath: String? = nil
        if let posterPNGData, !posterPNGData.isEmpty {
            let posterKey = "\(id).poster"
            srv.registerInput(key: posterKey, source: .data(posterPNGData), contentType: "image/png")
            posterPath = "./in/\(posterKey)"
        }
        return JXLVideoTrimSession(
            id: id,
            pageURL: srv.trimPageURL,
            schemeHandler: srv,
            videoPath: videoPath,
            posterPath: posterPath
        )
    }

    public func releaseVideoTrimSession(id: String) async {
        server?.removeInput(key: id)
        server?.removeInput(key: "\(id).poster")
    }

    public func readMediabunnyVideo(
        at url: URL,
        mimeType: String,
        startSeconds: Double,
        endSeconds: Double,
        fps: Int,
        longSide: Int,
        targetWidth: Int? = nil,
        targetHeight: Int? = nil,
        budget: Int,
        onProgress: (@Sendable (Double) -> Void)? = nil
    ) async throws -> JXLMediabunnyVideoFrames {
        let byteCount = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        guard byteCount > 0 else {
            throw JXLError(code: "JXL_INPUT", message: "This file has no picture.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .file(url, byteCount: byteCount))
        var shouldRecycle = false
        defer {
            srv.clearJobBuffers(jobId: id)
            if shouldRecycle {
                Task { @MainActor in host.recycleWorker() }
            }
        }

        var readOptions: [String: Any] = [
            "start": max(0.0, startSeconds),
            "end": max(0.0, endSeconds),
            "fps": fps,
            "longSide": longSide,
            "budget": max(1, budget),
        ]
        if let targetWidth, targetWidth > 0, let targetHeight, targetHeight > 0 {
            readOptions["width"] = targetWidth
            readOptions["height"] = targetHeight
        }

        let job: [String: Any] = [
            "id": id,
            "op": "readVideo",
            "mime": mimeType,
            "fileName": url.lastPathComponent,
            "options": readOptions,
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: onProgress
        )
        guard let packed = srv.takeOutput(jobId: id, kind: "result") else {
            throw JXLError(code: "JXL_INPUT", message: "This file has no picture.")
        }
        shouldRecycle = packed.count >= 64 * 1_048_576
        let width = (meta["width"] as? NSNumber)?.intValue ?? 0
        let height = (meta["height"] as? NSNumber)?.intValue ?? 0
        let outFPS = (meta["fps"] as? NSNumber)?.intValue ?? fps
        let seconds = (meta["seconds"] as? NSNumber)?.doubleValue ?? 0
        let durations = (meta["durations"] as? [NSNumber])?.map(\.intValue) ?? []
        let cut = (meta["cut"] as? Bool) ?? false
        let scaled = (meta["scaled"] as? Bool) ?? false
        let sound = (meta["sound"] as? Bool) ?? false
        let frameLen = width * height * 4
        guard width > 0, height > 0, !durations.isEmpty, packed.count == frameLen * durations.count else {
            throw JXLError(code: "JXL_DECODE", message: "Mediabunny frame buffer size did not match decoded dimensions.")
        }

        var frames: [JXLDecodedAnimationFrame] = []
        frames.reserveCapacity(durations.count)
        for (idx, dur) in durations.enumerated() {
            let start = packed.startIndex + idx * frameLen
            let slice = Data(packed[start..<(start + frameLen)])
            frames.append(JXLDecodedAnimationFrame(rgbaBytes: slice, durationMs: max(1, dur)))
        }
        return JXLMediabunnyVideoFrames(
            width: width,
            height: height,
            fps: outFPS,
            seconds: seconds,
            frames: frames,
            cut: cut,
            scaled: scaled,
            hasAudio: sound
        )
    }

    public func decodeAnimation(_ jxlData: Data) async throws -> JXLDecodedAnimation {
        guard JXLSignature.isValidJPEGXL(jxlData) else {
            throw JXLError(code: "JXL_DECODE", message: "Input does not carry a valid JPEG XL signature.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jxlData))
        defer { srv.clearJobBuffers(jobId: id) }

        let job: [String: Any] = [
            "id": id,
            "op": "decodeAnimation",
            "mime": "image/jxl",
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: nil
        )
        guard let packed = srv.takeOutput(jobId: id, kind: "result") else {
            throw JXLError(code: "JXL_DECODE", message: "Worker decoded animation without returning frame data.")
        }
        let width = (meta["width"] as? NSNumber)?.intValue ?? 0
        let height = (meta["height"] as? NSNumber)?.intValue ?? 0
        let loops = (meta["loops"] as? NSNumber)?.intValue ?? 0
        let durations = (meta["durations"] as? [NSNumber])?.map(\.intValue) ?? [100]
        let frameLen = width * height * 4
        guard width > 0, height > 0, !durations.isEmpty, packed.count == frameLen * durations.count else {
            throw JXLError(code: "JXL_DECODE", message: "Decoded animation frame dimensions did not match buffer.")
        }
        var frames: [JXLDecodedAnimationFrame] = []
        frames.reserveCapacity(durations.count)
        for (idx, dur) in durations.enumerated() {
            let start = packed.startIndex + idx * frameLen
            let slice = Data(packed[start..<(start + frameLen)])
            frames.append(JXLDecodedAnimationFrame(rgbaBytes: slice, durationMs: dur))
        }
        return JXLDecodedAnimation(width: width, height: height, loops: loops, frames: frames)
    }

    public func decodeHDR(_ jxlData: Data) async throws -> JXLDecodedHDRImage {
        guard JXLSignature.isValidJPEGXL(jxlData) else {
            throw JXLError(code: "JXL_DECODE", message: "Input does not carry a valid JPEG XL signature.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jxlData))
        defer { srv.clearJobBuffers(jobId: id) }

        let job: [String: Any] = [
            "id": id,
            "op": "decodeHDR",
            "mime": "image/jxl",
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: nil
        )
        guard let f16Bytes = srv.takeOutput(jobId: id, kind: "result") else {
            throw JXLError(code: "JXL_DECODE", message: "Worker finished HDR decode without float16 output.")
        }
        let width = (meta["width"] as? NSNumber)?.intValue ?? 0
        let height = (meta["height"] as? NSNumber)?.intValue ?? 0
        return JXLDecodedHDRImage(
            rgbaFloat16Bytes: f16Bytes,
            width: width,
            height: height,
            colorSpaceName: (meta["colorSpace"] as? String) ?? "srgb",
            transferFunction: (meta["transferFunction"] as? String) ?? "linear",
            peakLuminanceRatio: (meta["peakLuminanceRatio"] as? NSNumber)?.doubleValue ?? 1.0
        )
    }

    public func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        guard JXLSignature.isValidJPEGXL(jxlData) else {
            throw JXLError(code: "JXL_DECODE", message: "Input does not carry a valid JPEG XL signature.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jxlData))
        defer { srv.clearJobBuffers(jobId: id) }

        let job: [String: Any] = [
            "id": id,
            "op": "decode",
            "mime": "image/jxl",
            "options": ["format": "auto"],
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result", "icc"],
            onProgress: nil
        )
        guard let pixels = srv.takeOutput(jobId: id, kind: "result") else {
            throw JXLError(code: "JXL_DECODE", message: "Worker decoded JPEG XL without returning RGBA pixel bytes.")
        }
        let icc = srv.takeOutput(jobId: id, kind: "icc")
        return JXLDecodedImage(
            rgbaBytes: pixels,
            width: (meta["width"] as? NSNumber)?.intValue ?? 0,
            height: (meta["height"] as? NSNumber)?.intValue ?? 0,
            bitDepth: (meta["bitDepth"] as? NSNumber)?.intValue ?? 8,
            format: (meta["format"] as? String) ?? "uint8",
            colorSpaceName: (meta["colorSpace"] as? String) ?? "srgb",
            frameCount: (meta["frameCount"] as? NSNumber)?.intValue ?? 1,
            iccProfile: icc
        )
    }

    public func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        if JXLDNGConverter.isJXLEncodedDNG(jxlData) {
            let info = try JXLDNGConverter.inspect(data: jxlData)
            return JXLHeaderInfo(
                width: info.width,
                height: info.height,
                bitDepth: info.bitsPerSample,
                hasAlpha: false,
                isAnimated: false,
                hasJPEGReconstruction: false,
                hasExif: info.hasExif,
                hasXMP: info.hasXMP
            )
        }
        guard JXLSignature.isValidJPEGXL(jxlData) else {
            throw JXLError(code: "JXL_INPUT", message: "Input does not carry a valid JPEG XL signature.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jxlData))
        defer { srv.clearJobBuffers(jobId: id) }

        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: ["id": id, "op": "inspect", "mime": "image/jxl"],
            id: id,
            expectedOutputs: [],
            onProgress: nil
        )
        return JXLHeaderInfo(
            width: (meta["width"] as? NSNumber)?.intValue ?? 0,
            height: (meta["height"] as? NSNumber)?.intValue ?? 0,
            bitDepth: (meta["bitDepth"] as? NSNumber)?.intValue ?? 8,
            hasAlpha: (meta["hasAlpha"] as? Bool) ?? false,
            isAnimated: (meta["isAnimated"] as? Bool) ?? false,
            hasJPEGReconstruction: (meta["hasJPEGReconstruction"] as? Bool) ?? false,
            hasExif: (meta["hasExif"] as? Bool) ?? false,
            hasXMP: (meta["hasXMP"] as? Bool) ?? false,
            hasGainMap: (meta["hasGainMap"] as? Bool) ?? false
        )
    }

    /// Independently verifies that `encodedJXL` is valid and:
    /// - when `originalData` is a JPEG, restores byte-for-byte;
    /// - when `encodedJXL` is a DNG 1.7 with JPEG XL inside, decodes all raw tiles and verifies bit-for-bit raw pixels (when lossless) and preserved metadata/opcode tags.
    public func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        if JXLDNGConverter.isJXLEncodedDNG(encodedJXL), JXLSignature.isDNG(originalData) {
            let origDecoded = try await decodeProRAWDNG(originalData)
            let candDecoded = try await decodeProRAWDNG(encodedJXL)
            guard candDecoded.width == origDecoded.width,
                  candDecoded.height == origDecoded.height,
                  candDecoded.samplesPerPixel == origDecoded.samplesPerPixel,
                  candDecoded.bitsPerSample == origDecoded.bitsPerSample,
                  candDecoded.sampleFormat == origDecoded.sampleFormat else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Encoded DNG 1.7 raw geometry or sample format did not match original DNG.")
            }
            if (candDecoded.inspection.jxlDistance ?? 0.0) == 0.0 {
                guard candDecoded.sampleBytes == origDecoded.sampleBytes,
                      candDecoded.computedNewRawImageDigest == origDecoded.computedNewRawImageDigest else {
                    throw JXLError(code: "JXL_RECONSTRUCTION", message: "Decoded DNG 1.7 raw pixels differed from original ProRAW pixels.")
                }
            }
            guard candDecoded.inspection.opcodeList1Bytes == origDecoded.inspection.opcodeList1Bytes,
                  candDecoded.inspection.opcodeList2Bytes == origDecoded.inspection.opcodeList2Bytes,
                  candDecoded.inspection.opcodeList3Bytes == origDecoded.inspection.opcodeList3Bytes,
                  candDecoded.inspection.hasProfileGainTableMap == origDecoded.inspection.hasProfileGainTableMap,
                  candDecoded.inspection.ifds.count == origDecoded.inspection.ifds.count else {
                throw JXLError(code: "JXL_VERIFICATION", message: "Encoded DNG 1.7 metadata IFD tree or opcode lists did not match original DNG.")
            }
            return true
        }

        guard JXLSignature.isValidJPEGXL(encodedJXL) else {
            throw JXLError(code: "JXL_DECODE", message: "Archive candidate does not have a valid JPEG XL signature.")
        }
        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(originalData))
        srv.registerInput(key: "\(id).jxl", source: .data(encodedJXL))
        defer { srv.clearJobBuffers(jobId: id) }

        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: ["id": id, "op": "verifyArchive"],
            id: id,
            expectedOutputs: [],
            onProgress: nil
        )
        let ok = (meta["verified"] as? Bool) ?? false
        if ok && JXLSignature.isJPEG(originalData) {
            let expectedBytes = (meta["restoredBytes"] as? NSNumber)?.intValue ?? -1
            guard expectedBytes == originalData.count else {
                throw JXLError(code: "JXL_RECONSTRUCTION", message: "Restored JPEG byte count mismatch.")
            }
        }
        return ok
    }

    /// Verifies a saved conversion output read back from Photos against `sourceURL`:
    /// - DNG 1.7: decodes raw tiles and checks raw digest + IFDs/opcodes;
    /// - Animated GIF/APNG/WebP: verifies all frames survived and meet exact pixel or SSIMULACRA 2 target;
    /// - Carried JPEG: verifies byte-for-byte restoration (or GPS-blanked restoration when `removeLocation` is on) and ImageIO decodability;
    /// - Lossless still: verifies exact decoded pixels and ImageIO decodability;
    /// - Lossy still: verifies SSIMULACRA 2 look target floor via `verify.mjs` and ImageIO decodability.
    public func verifyConvertedOutput(
        sourceURL: URL,
        encodedBytes: Data,
        options: JXLEncodeOptions,
        keptKind: JXLKeptKind? = nil,
        achievedQuality: Double? = nil
    ) async throws -> Bool {
        if JXLDNGConverter.isJXLEncodedDNG(encodedBytes) {
            let origData = try Data(contentsOf: sourceURL, options: .mappedIfSafe)
            return try await verifyArchiveCandidate(originalData: origData, encodedJXL: encodedBytes)
        }

        guard JXLSignature.isValidJPEGXL(encodedBytes) else {
            throw JXLError(code: "JXL_DECODE", message: "Saved output does not carry a valid JPEG XL signature.")
        }

        if JXLMakerMediaReader.isMultiFrameAnimatedImage(at: sourceURL) {
            let side = options.fidelity == .exact ? nil : options.longerSide
            let animSeq = try await Task.detached(priority: .userInitiated) {
                try JXLMakerMediaReader.readFullAnimationFrames(at: sourceURL, longerSide: side)
            }.value
            let effectiveFidelity: JXLFidelity = animSeq.isAPNG ? .exact : options.fidelity
            let frameByteCount = animSeq.width * animSeq.height * 4
            let totalRawBytes = frameByteCount * animSeq.frames.count
            let tempDir = FileManager.default.temporaryDirectory
            let tempURL = tempDir.appendingPathComponent("jxl-anim-ver-\(UUID().uuidString.lowercased()).rgba", isDirectory: false)
            guard FileManager.default.createFile(atPath: tempURL.path, contents: nil) else {
                throw JXLError(code: "JXL_IO", message: "Could not stage animation frames for verification.")
            }
            defer { try? FileManager.default.removeItem(at: tempURL) }
            do {
                let handle = try FileHandle(forWritingTo: tempURL)
                defer { try? handle.close() }
                for frame in animSeq.frames {
                    try Task.checkCancellation()
                    try handle.write(contentsOf: frame.rgbaBytes)
                }
            }

            try await acquireTurn()
            defer { releaseTurn() }
            try Task.checkCancellation()

            let (srv, host) = try await ensureRuntime()
            let id = UUID().uuidString.lowercased()
            srv.registerInput(key: id, source: .file(tempURL, byteCount: totalRawBytes))
            srv.registerInput(key: "\(id).jxl", source: .data(encodedBytes))
            defer { srv.clearJobBuffers(jobId: id) }

            var jsOpts: [String: Any] = [:]
            if let keptKind {
                jsOpts["kept"] = keptKind.rawValue
            }
            switch effectiveFidelity {
            case .exact:
                jsOpts["fidelity"] = "exact"
            case .lossy(let q):
                jsOpts["quality"] = q
            case .ssimulacra2(let s2):
                jsOpts["ssimulacra2"] = s2
            }

            let meta = try await executeOnHost(
                srv: srv,
                host: host,
                job: [
                    "id": id,
                    "op": "verifyConversion",
                    "mime": "application/x-rgba-animation",
                    "animationSpec": [
                        "width": animSeq.width,
                        "height": animSeq.height,
                        "loops": animSeq.loops,
                        "durations": animSeq.frames.map(\.durationMs),
                        "colorSpace": "srgb",
                    ],
                    "options": jsOpts,
                ],
                id: id,
                expectedOutputs: [],
                onProgress: nil
            )
            return (meta["verified"] as? Bool) ?? false
        }

        guard JXLSignature.canDecodeWithImageIO(encodedBytes) else {
            throw JXLError(code: "JXL_DECODE", message: "iOS ImageIO could not decode the saved JPEG XL file.")
        }

        let guardSnapshot = self.memoryGuard
        let stripLoc = options.removeLocation
        let effort = options.effort
        let maxPx = options.maxPixels
        let side = options.longerSide
        let cropSpec = options.crop
        let admitted = try await Task.detached(priority: .userInitiated) {
            try JXLImageAdmission.admit(
                fileURL: sourceURL,
                preserveProRAWDNG: false,
                removeLocation: stripLoc,
                memoryGuard: guardSnapshot,
                effort: effort,
                maxPixels: maxPx,
                longerSide: side,
                crop: cropSpec
            )
        }.value

        try await acquireTurn()
        defer { releaseTurn() }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: "\(id).jxl", source: .data(encodedBytes))
        defer { srv.clearJobBuffers(jobId: id) }

        var jsOpts: [String: Any] = [
            "removeLocation": options.removeLocation,
        ]
        if let keptKind {
            jsOpts["kept"] = keptKind.rawValue
        }
        if let achievedQuality {
            jsOpts["achievedQuality"] = achievedQuality
        }
        if let crop = options.crop {
            jsOpts["crop"] = [
                "angle": crop.angle,
                "cx": crop.cx,
                "cy": crop.cy,
                "hw": crop.hw,
                "hh": crop.hh,
            ]
        }
        switch options.fidelity {
        case .exact:
            jsOpts["fidelity"] = "exact"
        case .lossy(let q):
            if q >= 100.0 {
                jsOpts["fidelity"] = "exact"
            } else {
                jsOpts["quality"] = q
            }
        case .ssimulacra2(let s2):
            jsOpts["ssimulacra2"] = s2
        }

        var verifyPixelScratchURL: URL?
        defer {
            if let verifyPixelScratchURL {
                try? FileManager.default.removeItem(at: verifyPixelScratchURL)
            }
        }

        var job: [String: Any] = [
            "id": id,
            "op": "verifyConversion",
        ]

        switch admitted {
        case .passThroughData(let data, let mime, let w, let h, _, _):
            srv.registerInput(key: id, source: .data(data))
            job["mime"] = mime
            jsOpts["sourceWidth"] = w
            jsOpts["sourceHeight"] = h

        case .passThroughFile(let url, let count, let mime, let w, let h, _, _):
            srv.registerInput(key: id, source: .file(url, byteCount: count))
            job["mime"] = mime
            jsOpts["sourceWidth"] = w
            jsOpts["sourceHeight"] = h

        case .decodedPixels(let rgba, let w, let h, let depth, let cs, let tf, let icc, _, _, _, let origBytes, _):
            if let spilled = try Self.spillLargePixelBufferToScratchFileIfNeeded(rgba) {
                verifyPixelScratchURL = spilled
                srv.registerInput(key: id, source: .file(spilled, byteCount: rgba.count))
            } else {
                srv.registerInput(key: id, source: .data(rgba))
            }
            if let icc {
                srv.registerInput(key: "\(id).icc", source: .data(icc))
            }
            var spec: [String: Any] = [
                "width": w,
                "height": h,
                "bitDepth": depth,
                "sampleFormat": "uint",
                "colorSpace": cs,
                "hasICC": icc != nil,
                "originalBytes": origBytes,
            ]
            if let tf {
                spec["transferFunction"] = tf
            }
            job["mime"] = "application/x-rgba-pixels"
            job["pixelSpec"] = spec
            jsOpts["sourceWidth"] = w
            jsOpts["sourceHeight"] = h

        case .proRAWDNGData, .proRAWDNGFile:
            throw JXLError(code: "JXL_INTERNAL", message: "Unexpected ProRAW state in non-DNG verification.")
        }

        job["options"] = jsOpts
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: [],
            onProgress: nil
        )
        return (meta["verified"] as? Bool) ?? false
    }

    // MARK: - Internal Helpers

    private static func spillLargePixelBufferToScratchFileIfNeeded(_ rgba: Data) throws -> URL? {
        guard rgba.count >= pixelFileStreamThresholdBytes else { return nil }
        let tempDir = FileManager.default.temporaryDirectory
        try JXLDiskSpace.ensureAvailable(requiredBytes: Int64(rgba.count), at: tempDir)
        let scratchURL = tempDir.appendingPathComponent("jxl-px-in-\(UUID().uuidString.lowercased()).rgba", isDirectory: false)
        do {
            try rgba.write(to: scratchURL, options: .atomic)
            JXLScopedFileAccess.normalizeStagedFile(scratchURL)
            return scratchURL
        } catch {
            try? FileManager.default.removeItem(at: scratchURL)
            throw JXLDiskSpace.normalizeWriteError(error)
        }
    }

    var heldServerPayloadsForTesting: Int {
        server?.heldPayloadCount ?? 0
    }

    #if DEBUG
    func simulateBackgroundResumeForTesting() {
        // Custom WKURLSchemeHandler holds zero listening sockets to drop across background suspension.
        _ = server
    }

    func simulateProcessCrashForTesting() async {
        guard let host = webHost else { return }
        await host.simulateWebContentTerminationForTesting()
    }

    func simulateProvisionalFailureForTesting() async {
        guard let host = webHost else { return }
        let transient = NSError(domain: NSURLErrorDomain, code: NSURLErrorCannotConnectToHost)
        await host.simulateProvisionalNavigationFailureForTesting(transient)
    }

    func webHostCountersForTesting() async -> (reloads: Int, provisionalRetries: Int, blockedNavigations: Int) {
        guard let host = webHost else { return (0, 0, 0) }
        return await MainActor.run {
            (host.webProcessReloadCount, host.provisionalNavigationRetryCount, host.blockedNavigationCount)
        }
    }
    #endif

    private func runProRAWDNGEncode(
        dngData: Data,
        width: Int,
        height: Int,
        bitDepth: Int,
        tileWidth: Int,
        tileHeight: Int,
        options: JXLEncodeOptions,
        alreadyHoldingTurn: Bool = false,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        if let maxPx = options.maxPixels, width * height > maxPx {
            throw JXLError(code: "JXL_DIMENSIONS", message: "Image (\(width)x\(height)) exceeds maxPixels (\(maxPx)).")
        }
        let memEst = try memoryGuard.checkAdmission(
            width: max(1, tileWidth),
            height: max(1, tileHeight),
            bitDepth: bitDepth > 8 ? 16 : 8,
            effort: options.effort,
            isLosslessJPEGRecompress: false,
            hostDecodedPixels: true,
            inputFileBytes: dngData.count
        )
        let shouldRecycle = memEst.recycleWorkerAfterJob || (width * height >= JXLMemoryGuard.bandCodingThresholdPixels)

        if !alreadyHoldingTurn {
            try await acquireTurn()
        }
        defer {
            if !alreadyHoldingTurn {
                releaseTurn()
            }
        }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        defer {
            if shouldRecycle {
                Task { @MainActor in host.recycleWorker() }
            }
        }

        let converted = try await JXLDNGConverter.convert(
            dngData: dngData,
            options: options,
            encodeTile: { [weak self] samples, tW, tH, ch, bits, sf, opts, tileProgress in
                guard let self else {
                    throw JXLError(code: "JXL_BRIDGE", message: "Engine was deallocated during DNG tile encode.")
                }
                return try await self.runRawTileEncodeLocked(
                    srv: srv,
                    host: host,
                    packedSamples: samples,
                    width: tW,
                    height: tH,
                    channels: ch,
                    bitDepth: bits,
                    sampleFormat: sf,
                    options: opts,
                    onProgress: tileProgress
                )
            },
            decodeTile: { [weak self] jxlChunk, expW, expH, expCh, bits, sf in
                guard let self else {
                    throw JXLError(code: "JXL_BRIDGE", message: "Engine was deallocated during DNG tile decode.")
                }
                return try await self.runRawTileDecodeLocked(
                    srv: srv,
                    host: host,
                    jxlBytes: jxlChunk,
                    expectedWidth: expW,
                    expectedHeight: expH,
                    expectedChannels: expCh,
                    bitDepth: bits,
                    sampleFormat: sf
                )
            },
            onProgress: onProgress
        )

        return JXLEncodeOutput(
            bytes: converted.dngBytes,
            width: converted.inspection.width,
            height: converted.inspection.height,
            kept: converted.kept,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(converted.dngBytes),
            originalBytes: dngData.count,
            usedWebGPU: converted.usedWebGPU
        )
    }

    private func runRawTileEncodeLocked(
        srv: JXLSchemeHandler,
        host: EngineWebHost,
        packedSamples: Data,
        width: Int,
        height: Int,
        channels: Int,
        bitDepth: Int,
        sampleFormat: String,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> (codestream: Data, kept: JXLKeptKind, distance: Float, usedWebGPU: Bool) {
        try Task.checkCancellation()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(packedSamples))
        defer { srv.clearJobBuffers(jobId: id) }

        var jsOptions: [String: Any] = [
            "effort": options.effort,
            "bareCodestream": true,
        ]
        if !options.allowWebGPU {
            jsOptions["webgpu"] = false
        }
        switch options.fidelity {
        case .exact:
            jsOptions["fidelity"] = "exact"
        case .lossy(let q):
            jsOptions["quality"] = q
        case .ssimulacra2(let s2):
            jsOptions["ssimulacra2"] = s2
        }

        let job: [String: Any] = [
            "id": id,
            "op": "encodeRawTile",
            "mime": "application/x-dng-raw-samples",
            "pixelSpec": [
                "width": width,
                "height": height,
                "channels": channels,
                "bitDepth": bitDepth,
                "sampleFormat": sampleFormat,
            ],
            "options": jsOptions,
        ]
        let meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: onProgress
        )
        guard let outBytes = srv.takeOutput(jobId: id, kind: "result"), JXLSignature.isValidJPEGXL(outBytes) else {
            throw JXLError(code: "JXL_BRIDGE", message: "Worker finished DNG raw tile encode without valid JPEG XL codestream.")
        }
        let keptRaw = (meta["kept"] as? String) ?? (options.fidelity == .exact ? "pixels" : "lossy")
        let kept = JXLKeptKind(rawValue: keptRaw) ?? .pixels
        let dist = (meta["distance"] as? NSNumber)?.floatValue ?? (options.fidelity == .exact ? 0.0 : 1.0)
        let webgpu = (meta["usedWebGPU"] as? Bool) ?? false
        return (outBytes, kept, dist, webgpu)
    }

    private func runRawTileDecodeLocked(
        srv: JXLSchemeHandler,
        host: EngineWebHost,
        jxlBytes: Data,
        expectedWidth: Int,
        expectedHeight: Int,
        expectedChannels: Int,
        bitDepth: Int,
        sampleFormat: String
    ) async throws -> Data {
        guard JXLSignature.isValidJPEGXL(jxlBytes) else {
            throw JXLError(code: "JXL_DECODE", message: "DNG raw tile does not start with a valid JPEG XL signature.")
        }
        try Task.checkCancellation()
        let id = UUID().uuidString.lowercased()
        srv.registerInput(key: id, source: .data(jxlBytes))
        defer { srv.clearJobBuffers(jobId: id) }

        let job: [String: Any] = [
            "id": id,
            "op": "decodeRawTile",
            "mime": "image/jxl",
            "options": [
                "expectedWidth": expectedWidth,
                "expectedHeight": expectedHeight,
                "expectedChannels": expectedChannels,
                "bitDepth": bitDepth,
                "sampleFormat": sampleFormat,
            ],
        ]
        _ = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: nil
        )
        guard let samples = srv.takeOutput(jobId: id, kind: "result") else {
            throw JXLError(code: "JXL_DECODE", message: "Worker decoded DNG raw tile without returning sample bytes.")
        }
        return samples
    }

    private func runEncode(
        admitted: JXLAdmittedSource,
        options: JXLEncodeOptions,
        alreadyHoldingTurn: Bool = false,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        switch admitted {
        case .proRAWDNGData(let dngData, let w, let h, let depth, let tW, let tH):
            return try await runProRAWDNGEncode(
                dngData: dngData,
                width: w,
                height: h,
                bitDepth: depth,
                tileWidth: tW,
                tileHeight: tH,
                options: options,
                alreadyHoldingTurn: alreadyHoldingTurn,
                onProgress: onProgress
            )

        case .proRAWDNGFile(let url, _, let w, let h, let depth, let tW, let tH):
            let dngData = try Data(contentsOf: url, options: .mappedIfSafe)
            return try await runProRAWDNGEncode(
                dngData: dngData,
                width: w,
                height: h,
                bitDepth: depth,
                tileWidth: tW,
                tileHeight: tH,
                options: options,
                alreadyHoldingTurn: alreadyHoldingTurn,
                onProgress: onProgress
            )

        default:
            break
        }

        let memEst: JXLMemoryEstimate
        let srcWidth: Int
        let srcHeight: Int
        switch admitted {
        case .passThroughData(let d, _, let w, let h, let depth, let isJPEG):
            srcWidth = w
            srcHeight = h
            if let maxPx = options.maxPixels, w * h > maxPx {
                throw JXLError(code: "JXL_DIMENSIONS", message: "Image (\(w)x\(h)) exceeds maxPixels (\(maxPx)).")
            }
            let exactJPEG = isJPEG
                && options.fidelity == .exact
                && options.jpegMode == .preserveExactBytes
                && options.maxBytes == nil
                && options.longerSide == nil
            memEst = try memoryGuard.checkAdmission(
                width: w,
                height: h,
                bitDepth: depth,
                effort: options.effort,
                isLosslessJPEGRecompress: exactJPEG,
                hostDecodedPixels: false,
                inputFileBytes: d.count
            )
        case .passThroughFile(_, let count, _, let w, let h, let depth, let isJPEG):
            srcWidth = w
            srcHeight = h
            if let maxPx = options.maxPixels, w * h > maxPx {
                throw JXLError(code: "JXL_DIMENSIONS", message: "Image (\(w)x\(h)) exceeds maxPixels (\(maxPx)).")
            }
            let exactJPEG = isJPEG
                && options.fidelity == .exact
                && options.jpegMode == .preserveExactBytes
                && options.maxBytes == nil
                && options.longerSide == nil
            memEst = try memoryGuard.checkAdmission(
                width: w,
                height: h,
                bitDepth: depth,
                effort: options.effort,
                isLosslessJPEGRecompress: exactJPEG,
                hostDecodedPixels: false,
                inputFileBytes: count
            )
        case .decodedPixels(_, let w, let h, let depth, _, _, _, _, _, _, let origBytes, _):
            srcWidth = w
            srcHeight = h
            if let maxPx = options.maxPixels, w * h > maxPx {
                throw JXLError(code: "JXL_DIMENSIONS", message: "Image (\(w)x\(h)) exceeds maxPixels (\(maxPx)).")
            }
            memEst = try memoryGuard.checkAdmission(
                width: w,
                height: h,
                bitDepth: depth,
                effort: options.effort,
                isLosslessJPEGRecompress: false,
                hostDecodedPixels: true,
                inputFileBytes: origBytes
            )
        case .proRAWDNGData, .proRAWDNGFile:
            throw JXLError(code: "JXL_INTERNAL", message: "Unexpected ProRAW DNG state in standard encode branch.")
        }

        if !alreadyHoldingTurn {
            try await acquireTurn()
        }
        defer {
            if !alreadyHoldingTurn {
                releaseTurn()
            }
        }
        try Task.checkCancellation()

        let (srv, host) = try await ensureRuntime()
        let id = UUID().uuidString.lowercased()
        defer {
            srv.clearJobBuffers(jobId: id)
            if memEst.recycleWorkerAfterJob {
                Task { @MainActor in host.recycleWorker() }
            }
        }

        var jsOptions: [String: Any] = [
            "effort": options.effort,
            "progressive": options.progressive,
            "jpegPixels": options.jpegMode == .reencodePixels,
            "gainMap": options.gainMapInContainer,
            "preserveMetadata": options.preserveMetadata,
            "sourceWidth": srcWidth,
            "sourceHeight": srcHeight,
        ]
        if !options.allowWebGPU {
            jsOptions["webgpu"] = false
        }
        if let maxBytes = options.maxBytes {
            jsOptions["maxBytes"] = maxBytes
        }
        if let maxPixels = options.maxPixels {
            jsOptions["maxPixels"] = maxPixels
        }
        if let longerSide = options.longerSide, longerSide > 0 {
            jsOptions["longerSide"] = longerSide
        }
        if options.removeLocation {
            jsOptions["removeLocation"] = true
        }
        if options.compareCarriedJPEG && options.crop == nil {
            jsOptions["compareCarriedJPEG"] = true
        }
        if let crop = options.crop {
            jsOptions["crop"] = [
                "angle": crop.angle,
                "cx": crop.cx,
                "cy": crop.cy,
                "hw": crop.hw,
                "hh": crop.hh,
            ]
        }
        switch options.fidelity {
        case .exact:
            jsOptions["fidelity"] = "exact"
        case .lossy(let q):
            if q >= 100.0 {
                jsOptions["fidelity"] = "exact"
            } else {
                jsOptions["quality"] = q
            }
        case .ssimulacra2(let s2):
            jsOptions["ssimulacra2"] = s2
        }

        var job: [String: Any] = [
            "id": id,
            "op": "encode",
        ]

        var pixelScratchURL: URL?
        var pixelScratchByteCount = 0
        if case .decodedPixels(let rgba, _, _, _, _, _, _, _, _, _, _, _) = admitted,
           let spilled = try Self.spillLargePixelBufferToScratchFileIfNeeded(rgba) {
            pixelScratchURL = spilled
            pixelScratchByteCount = rgba.count
        }
        defer {
            if let pixelScratchURL {
                try? FileManager.default.removeItem(at: pixelScratchURL)
            }
        }

        enum PreparedJobInputs {
            case data(Data)
            case file(URL, Int)
            case pixels(
                primary: JXLSchemeHandler.PayloadSource,
                icc: Data?,
                exif: Data?,
                gmJPEG: Data?
            )
        }

        let preparedInputs: PreparedJobInputs
        switch admitted {
        case .passThroughData(let data, _, _, _, _, _):
            preparedInputs = .data(data)
        case .passThroughFile(let url, let count, _, _, _, _, _):
            preparedInputs = .file(url, count)
        case .decodedPixels(let rgba, _, _, _, _, _, let icc, let exif, _, _, _, let gmJPEG):
            let primary: JXLSchemeHandler.PayloadSource = if let pixelScratchURL {
                .file(pixelScratchURL, byteCount: pixelScratchByteCount)
            } else {
                .data(rgba)
            }
            preparedInputs = .pixels(
                primary: primary,
                icc: icc,
                exif: options.preserveMetadata ? exif : nil,
                gmJPEG: options.gainMapInContainer ? gmJPEG : nil
            )
        case .proRAWDNGData, .proRAWDNGFile:
            throw JXLError(code: "JXL_INTERNAL", message: "Unexpected ProRAW DNG state in standard encode branch.")
        }

        let sourceOriginalBytes: Int
        func registerInputs(for jobId: String) {
            switch preparedInputs {
            case .data(let data):
                srv.registerInput(key: jobId, source: .data(data))
            case .file(let url, let count):
                srv.registerInput(key: jobId, source: .file(url, byteCount: count))
            case .pixels(let primary, let icc, let exif, let gmJPEG):
                srv.registerInput(key: jobId, source: primary)
                if let icc {
                    srv.registerInput(key: "\(jobId).icc", source: .data(icc))
                }
                if let exif {
                    srv.registerInput(key: "\(jobId).exif", source: .data(exif))
                }
                if let gmJPEG {
                    srv.registerInput(key: "\(jobId).gmjpeg", source: .data(gmJPEG))
                }
            }
        }

        switch admitted {
        case .passThroughData(let data, let mime, _, _, _, _):
            job["mime"] = mime
            sourceOriginalBytes = data.count

        case .passThroughFile(_, let count, let mime, _, _, _, _):
            job["mime"] = mime
            sourceOriginalBytes = count

        case .decodedPixels(_, let w, let h, let depth, let cs, let tf, let icc, let exif, let xmp, let locRemoved, let origBytes, let gmJPEG):
            if gmJPEG != nil && options.gainMapInContainer {
                jsOptions["hasGainMapSourceJpeg"] = true
            }
            if exif != nil && options.preserveMetadata {
                jsOptions["hasSuppliedExif"] = true
            }
            if let xmp, options.preserveMetadata {
                jsOptions["suppliedXmp"] = xmp
            }
            if locRemoved {
                jsOptions["hostLocationRemoved"] = true
            }
            var spec: [String: Any] = [
                "width": w,
                "height": h,
                "bitDepth": depth,
                "sampleFormat": "uint",
                "colorSpace": cs,
                "hasICC": icc != nil,
                "originalBytes": origBytes,
            ]
            if let tf {
                spec["transferFunction"] = tf
            }
            job["mime"] = "application/x-rgba-pixels"
            job["pixelSpec"] = spec
            sourceOriginalBytes = origBytes

        case .proRAWDNGData, .proRAWDNGFile:
            throw JXLError(code: "JXL_INTERNAL", message: "Unexpected ProRAW DNG state in standard encode branch.")
        }

        job["options"] = jsOptions
        registerInputs(for: id)

        var meta = try await executeOnHost(
            srv: srv,
            host: host,
            job: job,
            id: id,
            expectedOutputs: ["result"],
            onProgress: onProgress
        )
        guard var outBytes = srv.takeOutput(jobId: id, kind: "result"), JXLSignature.isValidJPEGXL(outBytes) else {
            throw JXLError(code: "JXL_BRIDGE", message: "Worker finished without returning valid JPEG XL output bytes.")
        }
        // Release registered input buffers before running host ImageIO verification decode.
        srv.clearJobBuffers(jobId: id)

        var keptRaw = (meta["kept"] as? String) ?? "lossy"
        var kept = JXLKeptKind(rawValue: keptRaw) ?? .lossy
        var usedLosslessFallback = false

        // Mirror `convert.mjs` `opens`: if a lossy encode cannot be decoded by ImageIO, retry once lossless.
        if kept == .lossy && !JXLSignature.canDecodeWithImageIO(outBytes) {
            let retryId = UUID().uuidString.lowercased()
            defer { srv.clearJobBuffers(jobId: retryId) }
            registerInputs(for: retryId)
            var retryOptions = jsOptions
            retryOptions["fidelity"] = "exact"
            retryOptions["exactFallback"] = true
            retryOptions.removeValue(forKey: "quality")
            retryOptions.removeValue(forKey: "ssimulacra2")
            retryOptions.removeValue(forKey: "compareCarriedJPEG")
            var retryJob = job
            retryJob["id"] = retryId
            retryJob["options"] = retryOptions
            if let retryMeta = try? await executeOnHost(
                srv: srv,
                host: host,
                job: retryJob,
                id: retryId,
                expectedOutputs: ["result"],
                onProgress: nil
            ),
               let retryBytes = srv.takeOutput(jobId: retryId, kind: "result"),
               JXLSignature.isValidJPEGXL(retryBytes),
               options.maxBytes.map({ retryBytes.count <= $0 }) ?? true,
               JXLSignature.canDecodeWithImageIO(retryBytes) {
                outBytes = retryBytes
                meta = retryMeta
                keptRaw = (retryMeta["kept"] as? String) ?? "pixels"
                kept = JXLKeptKind(rawValue: keptRaw) ?? .pixels
                usedLosslessFallback = true
            }
        }

        return JXLEncodeOutput(
            bytes: outBytes,
            width: (meta["width"] as? NSNumber)?.intValue ?? srcWidth,
            height: (meta["height"] as? NSNumber)?.intValue ?? srcHeight,
            kept: kept,
            meetsTarget: (meta["meetsTarget"] as? Bool) ?? true,
            sha256: JXLDigest.sha256Hex(outBytes),
            originalBytes: sourceOriginalBytes,
            usedWebGPU: (meta["usedWebGPU"] as? Bool) ?? false,
            locationRemoved: (meta["locationRemoved"] as? Bool) ?? false,
            exactKept: (meta["exactKept"] as? Bool) ?? false,
            losslessFallback: usedLosslessFallback,
            achievedQuality: (meta["achievedQuality"] as? NSNumber)?.doubleValue
        )
    }

    private func validateOptions(_ options: JXLEncodeOptions) throws {
        guard (1...10).contains(options.effort) else {
            throw JXLError(code: "JXL_OPTIONS", message: "Effort must be in 1...10 (got \(options.effort)).")
        }
        if let side = options.longerSide, side < 1 {
            throw JXLError(code: "JXL_OPTIONS", message: "Longer side must be positive (got \(side)).")
        }
        if case .lossy(let q) = options.fidelity, !(1.0...100.0).contains(q) {
            throw JXLError(code: "JXL_OPTIONS", message: "Quality must be in 1...100 (got \(q)).")
        }
    }

    private func ensureServer() throws -> JXLSchemeHandler {
        if let existingServer = server {
            return existingServer
        }
        let srv = try JXLSchemeHandler(bundleDirectory: bundleDirectoryOverride)
        self.server = srv
        return srv
    }

    private func ensureRuntime() async throws -> (JXLSchemeHandler, EngineWebHost) {
        let srv = try ensureServer()
        if let existingHost = webHost {
            return (srv, existingHost)
        }
        let url = srv.pageURL
        let host = await MainActor.run {
            EngineWebHost(
                pageURL: url,
                schemeHandler: srv
            )
        }
        self.webHost = host
        return (srv, host)
    }

    private func executeOnHost(
        srv: JXLSchemeHandler,
        host: EngineWebHost,
        job: [String: Any],
        id: String,
        expectedOutputs: Set<String>,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> [String: Any] {
        let jsonData = try JSONSerialization.data(withJSONObject: job, options: [])
        guard let jsonText = String(data: jsonData, encoding: .utf8) else {
            throw JXLError(code: "JXL_BRIDGE", message: "Could not encode worker job payload as UTF-8.")
        }
        let startCallback = onJobStarted
        let outputLimit: Int
        if expectedOutputs.isEmpty {
            outputLimit = 0
        } else if let overrideLimit = maxJobOutputBytesOverride {
            outputLimit = overrideLimit
        } else {
            outputLimit = JXLSchemeHandler.defaultMaxJobOutputBytes
        }
        srv.beginJob(id: id, expectedOutputs: expectedOutputs, maxOutputBytes: outputLimit)
        jxlEngineLog.notice("job \(id, privacy: .public) begun: \((job["op"] as? String) ?? "?", privacy: .public)")
        do {
            let meta = try await host.dispatchJob(
                id: id,
                payloadJSON: jsonText,
                onStarted: startCallback,
                onProgress: onProgress,
                onCancel: {
                    srv.cancelJob(id: id)
                }
            )
            srv.settleJob(id: id)
            return meta
        } catch {
            srv.cancelJob(id: id)
            throw error
        }
    }

    private func acquireTurn() async throws {
        if !isBusy {
            isBusy = true
            return
        }
        let waiterId = UUID()
        jxlEngineLog.notice("engine busy: waiting behind \(self.turnQueue.count, privacy: .public) jobs")
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { (cont: CheckedContinuation<Void, Error>) in
                if Task.isCancelled {
                    cont.resume(throwing: CancellationError())
                } else {
                    turnQueue.append((waiterId, cont))
                }
            }
        } onCancel: {
            Task { [weak self] in
                await self?.cancelWaitingTurn(id: waiterId)
            }
        }
    }

    private func cancelWaitingTurn(id: UUID) {
        if let idx = turnQueue.firstIndex(where: { $0.id == id }) {
            let removed = turnQueue.remove(at: idx)
            removed.continuation.resume(throwing: CancellationError())
        }
    }

    private func releaseTurn() {
        if turnQueue.isEmpty {
            isBusy = false
        } else {
            let next = turnQueue.removeFirst()
            next.continuation.resume()
        }
    }
}
