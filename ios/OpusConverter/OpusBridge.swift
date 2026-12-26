import Foundation
import Synchronization
import UIKit
import WebKit

enum OpusBridgeError: LocalizedError, CustomNSError, Equatable, Sendable {
    case unsupportedOperation(String)

    static var errorDomain: String { "OpusBridge" }

    var errorCode: Int {
        switch self {
        case .unsupportedOperation:
            return 404
        }
    }

    var errorDescription: String? {
        switch self {
        case .unsupportedOperation(let operation):
            return "Unsupported bridge operation: \(operation)"
        }
    }

    var errorUserInfo: [String: Any] {
        [NSLocalizedDescriptionKey: errorDescription ?? ""]
    }
}

struct BridgeFrameEnvelope: Sendable {
    let isMainFrame: Bool
    let originHost: String?
    let originPort: Int?
    let originScheme: String?
}

@MainActor
final class OpusBridge: NSObject, WKScriptMessageHandler {
    nonisolated static let handlerName = "rapierHost"
    nonisolated static let maxMessageUTF8Bytes: Int = 32 * 1024 * 1024

    weak var webView: WKWebView?
    let schemeHandler: OpusSchemeHandler
    let fileStore: OpusFileStore
    let controlStore: ControlStore
    let pricingSwitch: OpusPricingSwitch
    let backgroundCoordinator: OpusBackgroundCoordinator
    let audioSessionCoordinator: OpusAudioSessionCoordinator
    let diagnosticsStore: OpusDiagnosticsStore

    var servingEnabled: Bool = false
    var suppressPreviewAudio: Bool = false
    var onPickInputRequested: ((_ source: String) async throws -> Void)?
    var onExportRequested: ((_ token: String, _ name: String, _ mime: String, _ intent: String) async throws -> Bool)?
    var onExportCompleted: ((_ token: String) -> Void)?
    var onImportReleased: ((_ token: String) -> Void)?
    var onControlInvoked: ((_ id: String, _ value: ControlValue?) -> Void)?
    var onStatePublished: ((ControlStateSnapshot) -> Void)?
    var onPageReady: (() -> Void)?
    var onConversionWillEnd: (() -> Void)?

    private let bridgeOwnerId = UUID()
    private var queuedImports: [OpusImportedFileDescriptor] = []
    private(set) var handedImports: [OpusImportedFileDescriptor] = []
    private var invokeSequence: Int = 0
    private struct TeardownSnapshot: Sendable {
        var backgroundObserverId: UUID?
        var previewInterruptionObserverId: UUID?
        var isBridgeConverting: Bool = false
        var pendingInvokes: [String: CheckedContinuation<ControlInvokeReply, Never>] = [:]
        var timeoutTasks: [String: Task<Void, Never>] = [:]
        var previewSessionActive: Bool = false
        var observedPreviewPlaying: Bool = false
        var artworkSyncTask: Task<Void, Never>?
    }

    private let teardownState = Mutex(TeardownSnapshot())

    private var backgroundObserverId: UUID? {
        didSet { syncTeardownSnapshot() }
    }
    private var previewInterruptionObserverId: UUID? {
        didSet { syncTeardownSnapshot() }
    }
    private var isBridgeConverting: Bool = false {
        didSet { syncTeardownSnapshot() }
    }
    private var timeoutTasks: [String: Task<Void, Never>] = [:] {
        didSet { syncTeardownSnapshot() }
    }
    private var pendingInvokes: [String: CheckedContinuation<ControlInvokeReply, Never>] = [:] {
        didSet {
            let activeIds = Set(pendingInvokes.keys)
            var staleIds: [String] = []
            for (reqId, task) in timeoutTasks where !activeIds.contains(reqId) {
                task.cancel()
                staleIds.append(reqId)
            }
            for reqId in staleIds {
                timeoutTasks.removeValue(forKey: reqId)
            }
            syncTeardownSnapshot()
        }
    }
    private var previewSessionActive: Bool = false {
        didSet { syncTeardownSnapshot() }
    }
    private var observedPreviewPlaying: Bool = false {
        didSet { syncTeardownSnapshot() }
    }
    private var artworkSyncTask: Task<Void, Never>? {
        didSet { syncTeardownSnapshot() }
    }

    var activeTimeoutTaskCount: Int {
        timeoutTasks.count
    }

    private func syncTeardownSnapshot() {
        teardownState.withLock { snapshot in
            snapshot.backgroundObserverId = backgroundObserverId
            snapshot.previewInterruptionObserverId = previewInterruptionObserverId
            snapshot.isBridgeConverting = isBridgeConverting
            snapshot.pendingInvokes = pendingInvokes
            snapshot.timeoutTasks = timeoutTasks
            snapshot.previewSessionActive = previewSessionActive
            snapshot.observedPreviewPlaying = observedPreviewPlaying
            snapshot.artworkSyncTask = artworkSyncTask
        }
    }

    init(
        schemeHandler: OpusSchemeHandler,
        fileStore: OpusFileStore,
        controlStore: ControlStore,
        pricingSwitch: OpusPricingSwitch = .shared,
        backgroundCoordinator: OpusBackgroundCoordinator = .shared,
        audioSessionCoordinator: OpusAudioSessionCoordinator = .shared,
        diagnosticsStore: OpusDiagnosticsStore = .shared
    ) {
        self.schemeHandler = schemeHandler
        self.fileStore = fileStore
        self.controlStore = controlStore
        self.pricingSwitch = pricingSwitch
        self.backgroundCoordinator = backgroundCoordinator
        self.audioSessionCoordinator = audioSessionCoordinator
        self.diagnosticsStore = diagnosticsStore
        super.init()

        self.controlStore.sendInvokeToPage = { [weak self] controlId, value in
            guard let self else {
                return ControlInvokeReply(requestId: "", ok: false, value: nil, reason: "deallocated")
            }
            return await self.invokeControlOnPage(id: controlId, value: value)
        }

        self.backgroundObserverId = self.backgroundCoordinator.addStatusObserver { [weak self] snapshot in
            self?.pushBackgroundStatus(snapshot)
        }

        self.previewInterruptionObserverId = self.audioSessionCoordinator.addPreviewInterruptionObserver { [weak self] in
            self?.pausePreviewPlaybackIfActive()
        }
    }

    deinit {
        let snapshot = teardownState.withLock { current -> TeardownSnapshot in
            let taken = current
            current = TeardownSnapshot()
            return taken
        }
        snapshot.artworkSyncTask?.cancel()
        for (_, task) in snapshot.timeoutTasks {
            task.cancel()
        }
        for (reqId, continuation) in snapshot.pendingInvokes {
            continuation.resume(returning: ControlInvokeReply(
                requestId: reqId,
                ok: false,
                value: nil,
                reason: "deallocated"
            ))
        }
        let bgObs = snapshot.backgroundObserverId
        let previewObs = snapshot.previewInterruptionObserverId
        let wasConverting = snapshot.isBridgeConverting
        let wasPreviewing = snapshot.previewSessionActive || snapshot.observedPreviewPlaying
        let owner = bridgeOwnerId
        let bgCoord = backgroundCoordinator
        let audioCoord = audioSessionCoordinator
        if bgObs != nil || previewObs != nil || wasConverting || wasPreviewing {
            if Thread.isMainThread {
                MainActor.assumeIsolated {
                    Self.cleanUpResources(
                        backgroundObserverId: bgObs,
                        previewInterruptionObserverId: previewObs,
                        wasConverting: wasConverting,
                        wasPreviewing: wasPreviewing,
                        ownerId: owner,
                        backgroundCoordinator: bgCoord,
                        audioSessionCoordinator: audioCoord
                    )
                }
            } else {
                Task { @MainActor in
                    Self.cleanUpResources(
                        backgroundObserverId: bgObs,
                        previewInterruptionObserverId: previewObs,
                        wasConverting: wasConverting,
                        wasPreviewing: wasPreviewing,
                        ownerId: owner,
                        backgroundCoordinator: bgCoord,
                        audioSessionCoordinator: audioCoord
                    )
                }
            }
        }
    }

    private static func cleanUpResources(
        backgroundObserverId: UUID?,
        previewInterruptionObserverId: UUID?,
        wasConverting: Bool,
        wasPreviewing: Bool,
        ownerId: UUID,
        backgroundCoordinator: OpusBackgroundCoordinator,
        audioSessionCoordinator: OpusAudioSessionCoordinator
    ) {
        if let backgroundObserverId {
            backgroundCoordinator.removeStatusObserver(backgroundObserverId)
        }
        if let previewInterruptionObserverId {
            audioSessionCoordinator.removePreviewInterruptionObserver(previewInterruptionObserverId)
        }
        if wasConverting {
            audioSessionCoordinator.finishConversion(ownerId: ownerId)
            _ = backgroundCoordinator.finishConversion(completed: false, ownerId: ownerId)
            UIApplication.shared.isIdleTimerDisabled = backgroundCoordinator.hasActiveConversions
        } else if wasPreviewing {
            audioSessionCoordinator.configurePreviewPlayback(active: false)
        }
    }

    func detachCoordinatorObservers() {
        let bgObs = backgroundObserverId
        backgroundObserverId = nil
        let previewObs = previewInterruptionObserverId
        previewInterruptionObserverId = nil
        let wasConverting = isBridgeConverting
        isBridgeConverting = false
        Self.cleanUpResources(
            backgroundObserverId: bgObs,
            previewInterruptionObserverId: previewObs,
            wasConverting: wasConverting,
            wasPreviewing: false,
            ownerId: bridgeOwnerId,
            backgroundCoordinator: backgroundCoordinator,
            audioSessionCoordinator: audioSessionCoordinator
        )
    }

    static func makeBootstrapScript(nativeMode: Bool) -> WKUserScript? {
        guard nativeMode else { return nil }
        let source = """
        (() => {
          'use strict';
          if (location.protocol !== 'opus-app:' || location.hostname !== 'localhost') return;
          const noopFocus = function () {};
          if (typeof HTMLElement !== 'undefined' && HTMLElement.prototype) {
            HTMLElement.prototype.focus = noopFocus;
          }
          if (typeof SVGElement !== 'undefined' && SVGElement.prototype) {
            SVGElement.prototype.focus = noopFocus;
          }
          if (document.documentElement) {
            document.documentElement.setAttribute('data-chrome', 'native');
            document.documentElement.inert = true;
          }
          document.addEventListener('DOMContentLoaded', () => {
            if (document.body) document.body.inert = true;
            const active = document.activeElement;
            if (active && active !== document.body && typeof active.blur === 'function') {
              active.blur();
            }
          }, { once: true });
          Object.defineProperty(window, '__RAPIER_NATIVE_CHROME', {
            value: 'native',
            configurable: false,
            enumerable: false,
            writable: false
          });
          let listener = null;
          const deliver = payload => {
            if (typeof listener !== 'function') return;
            try { listener({ data: payload }); } catch (_) {}
          };
          Object.defineProperty(window, '__opusHostDeliver', {
            value: deliver,
            configurable: false,
            enumerable: false,
            writable: false
          });
          const host = Object.freeze({
            postMessage(raw) {
              window.webkit?.messageHandlers?.rapierHost?.postMessage(String(raw));
            },
            set onmessage(fn) {
              listener = typeof fn === 'function' ? fn : null;
            },
            get onmessage() {
              return listener;
            }
          });
          Object.defineProperty(window, 'RapierHost', {
            value: host,
            configurable: false,
            enumerable: false,
            writable: false
          });
        })();
        """
        return WKUserScript(source: source, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let securityOrigin = message.frameInfo.securityOrigin
        let frame = BridgeFrameEnvelope(
            isMainFrame: message.frameInfo.isMainFrame,
            originHost: securityOrigin.host,
            originPort: securityOrigin.port,
            originScheme: securityOrigin.protocol
        )
        guard isAdmittedFrame(frame),
              let rawBody = message.body as? String else {
            return
        }
        Task { @MainActor [weak self] in
            await self?.handleRawMessage(rawBody)
        }
    }

    func isAdmittedFrame(_ frame: BridgeFrameEnvelope) -> Bool {
        guard servingEnabled,
              schemeHandler.isReady,
              frame.isMainFrame,
              frame.originScheme?.lowercased() == OpusSchemeHandler.urlScheme,
              frame.originHost?.lowercased() == OpusSchemeHandler.host,
              (frame.originPort ?? 0) == 0 else {
            return false
        }
        return true
    }

    var queuedImportsForTesting: [OpusImportedFileDescriptor] { resolvedImportsForCurrentOrigin(queuedImports) }

    private func resolvedImportsForCurrentOrigin(_ items: [OpusImportedFileDescriptor]) -> [OpusImportedFileDescriptor] {
        let currentOrigin = schemeHandler.origin
        return items.map { item in
            let expectedUrl = "\(currentOrigin)/imports/\(item.token)/media"
            guard item.nativeUrl != expectedUrl else { return item }
            return OpusImportedFileDescriptor(
                token: item.token,
                name: item.name,
                mime: item.mime,
                size: item.size,
                lastModified: item.lastModified,
                nativeUrl: expectedUrl,
                operationId: item.operationId,
                ignored: item.ignored,
                queueIfOpen: item.queueIfOpen
            )
        }
    }

    func enqueueImportedFiles(_ items: [OpusImportedFileDescriptor]) {
        guard !items.isEmpty else { return }
        let resolved = resolvedImportsForCurrentOrigin(items)
        controlStore.recordImportedFiles(resolved)
        if controlStore.isPageReady {
            if let data = Log.bridge.catching("encode imported files", { try JSONEncoder().encode(resolved) }),
               let arrayObj = Log.bridge.catching("decode imported files payload", { try JSONSerialization.jsonObject(with: data) }) {
                sendEventToPage(name: "files", detail: ["files": arrayObj])
            }
        } else {
            queuedImports.append(contentsOf: resolved)
        }
    }

    func sendArtworkToPage(data: Data, fileName: String, mimeType: String) {
        artworkSyncTask?.cancel()
        controlStore.clearNativeArtworkStatus()
        let baselineArtwork = controlStore.state.artworkDataUrl ?? ""
        let registered = fileStore.registerArtwork(data: data, mime: mimeType, origin: schemeHandler.origin)
        sendEventToPage(name: "artwork", detail: [
            "artworkUrl": registered.url,
            "name": fileName,
            "mime": mimeType,
        ])
        artworkSyncTask = Task { @MainActor [weak self] in
            for _ in 0..<80 {
                try? await Task.sleep(nanoseconds: 50_000_000)
                guard let self,
                      !Task.isCancelled,
                      self.servingEnabled,
                      self.schemeHandler.isReady,
                      let webView = self.webView else {
                    return
                }
                let currentArtwork = self.controlStore.state.artworkDataUrl ?? ""
                let currentError = self.controlStore.state.artworkStatus ?? ""
                if (!currentArtwork.isEmpty && currentArtwork != baselineArtwork) || !currentError.isEmpty {
                    return
                }
                webView.evaluateJavaScript(
                    "window.RapierControls && window.OpusPlatform?.publishControlsState?.(window.RapierControls.state())",
                    completionHandler: nil
                )
            }
        }
    }


    private static func backgroundPayload(_ snapshot: OpusBackgroundStatusSnapshot) -> [String: Any] {
        [
            "supported": snapshot.supported,
            "active": snapshot.active,
            "restricted": snapshot.restricted,
            "expired": snapshot.expired,
            "message": snapshot.message,
        ]
    }

    func pushBackgroundStatus(_ snapshot: OpusBackgroundStatusSnapshot) {
        sendEventToPage(name: "background.changed", detail: Self.backgroundPayload(snapshot))
    }

    static func mayStartPreviewAudio(id: String, value: ControlValue?) -> Bool {
        switch id {
        case "trim.play":
            if case .bool(false)? = value {
                return false
            }
            return true
        case "trim.scan", "trim.nudgeHold":
            if case .string(let text)? = value, text == "cancel" || text.hasPrefix("cancel:") {
                return false
            }
            if case .bool(false)? = value {
                return false
            }
            return true
        case "trim.nudge":
            return true
        case "trim.start", "trim.end", "trim.position":
            if case .string(let text)? = value, text.hasPrefix("dragMove:") || text == "dragCancel" {
                return false
            }
            return true
        default:
            return false
        }
    }

    func updateAudioSessionForControlInvoke(id: String, value: ControlValue?) {
        if suppressPreviewAudio { return }
        if Self.mayStartPreviewAudio(id: id, value: value) {
            previewSessionActive = true
            audioSessionCoordinator.configurePreviewPlayback(active: true)
        } else if id == "trim.play", case .bool(false)? = value {
            previewSessionActive = false
            observedPreviewPlaying = false
            audioSessionCoordinator.configurePreviewPlayback(active: false)
        }
    }

    func updateAudioSessionForState(_ snapshot: ControlStateSnapshot) {
        let playingNow = (snapshot.values["trim.play"]?.boolValue == true) || ((snapshot.scanDirection ?? 0) != 0)
        if playingNow {
            observedPreviewPlaying = true
        } else if previewSessionActive && observedPreviewPlaying && !snapshot.busy {
            previewSessionActive = false
            observedPreviewPlaying = false
            audioSessionCoordinator.configurePreviewPlayback(active: false)
        }
    }

    func pausePreviewPlaybackIfActive() {
        let snapshotPlaying = (controlStore.state.values["trim.play"]?.boolValue == true)
            || ((controlStore.state.scanDirection ?? 0) != 0)
        let wasPreviewing = previewSessionActive
            || observedPreviewPlaying
            || audioSessionCoordinator.isPreviewPlaybackActive
            || snapshotPlaying
        previewSessionActive = false
        observedPreviewPlaying = false
        audioSessionCoordinator.configurePreviewPlayback(active: false)
        guard wasPreviewing, controlStore.isPageReady else { return }
        if (controlStore.state.scanDirection ?? 0) != 0 {
            sendEventToPage(name: "controls.invoke", detail: [
                "requestId": "preview-stop-scan",
                "id": "trim.scan",
                "value": "cancel",
            ])
        }
        sendEventToPage(name: "controls.invoke", detail: [
            "requestId": "preview-stop-play",
            "id": "trim.play",
            "value": false,
        ])
    }

    static func invokeTimeoutNanoseconds(for controlId: String) -> UInt64 {
        switch controlId {
        case "convert", "input.open", "input.photos", "artwork.pick", "save", "share", "input.track":
            return 30 * 60 * 1_000_000_000
        default:
            return 120 * 1_000_000_000
        }
    }

    func invokeControlOnPage(id: String, value: ControlValue? = nil) async -> ControlInvokeReply {
        onControlInvoked?(id, value)
        updateAudioSessionForControlInvoke(id: id, value: value)
        invokeSequence += 1
        let reqId = "native-\(invokeSequence)"
        var detail: [String: Any] = ["requestId": reqId, "id": id]
        if let value {
            detail["value"] = value.jsonAny
        }
        let timeoutNs = Self.invokeTimeoutNanoseconds(for: id)

        return await withTaskCancellationHandler {
            if Task.isCancelled {
                return ControlInvokeReply(requestId: reqId, ok: false, value: nil, reason: "canceled")
            }
            return await withCheckedContinuation { continuation in
                if Task.isCancelled {
                    continuation.resume(returning: ControlInvokeReply(requestId: reqId, ok: false, value: nil, reason: "canceled"))
                    return
                }
                pendingInvokes[reqId] = continuation
                let timeoutTask = Task { @MainActor [weak self] in
                    do {
                        try await Task.sleep(nanoseconds: timeoutNs)
                    } catch {
                        return
                    }
                    guard !Task.isCancelled else { return }
                    if let pending = self?.pendingInvokes.removeValue(forKey: reqId) {
                        pending.resume(returning: ControlInvokeReply(requestId: reqId, ok: false, value: nil, reason: "timeout"))
                    }
                }
                if pendingInvokes[reqId] != nil {
                    timeoutTasks[reqId] = timeoutTask
                } else {
                    timeoutTask.cancel()
                }
                sendEventToPage(name: "controls.invoke", detail: detail)
            }
        } onCancel: { [weak self] in
            Task { @MainActor [weak self] in
                if let pending = self?.pendingInvokes.removeValue(forKey: reqId) {
                    pending.resume(returning: ControlInvokeReply(requestId: reqId, ok: false, value: nil, reason: "canceled"))
                }
            }
        }
    }

    private static func extractOversizedRequestId(from rawText: String) -> String? {
        let prefixText = String(rawText.prefix(512))
        guard let keyRange = prefixText.range(of: "\"id\"") else { return nil }
        let afterKey = prefixText[keyRange.upperBound...]
        guard let colon = afterKey.firstIndex(of: ":") else { return nil }
        let afterColon = afterKey[afterKey.index(after: colon)...].drop(while: { $0.isWhitespace })
        guard afterColon.first == "\"" else { return nil }
        let body = afterColon.dropFirst()
        var out = ""
        for ch in body {
            if ch == "\"" { return out.isEmpty ? nil : out }
            if ch == "\\" || out.count >= 128 { return nil }
            out.append(ch)
        }
        return nil
    }

    private struct BridgeMessageHeader: Decodable {
        let id: String
        let operation: String
    }

    private struct BridgeTypedEnvelope<Arguments: Decodable>: Decodable {
        let id: String
        let operation: String
        let arguments: Arguments
    }

    func handleRawMessage(_ rawText: String) async {
        if rawText.utf8.count > Self.maxMessageUTF8Bytes {
            if let oversizedId = Self.extractOversizedRequestId(from: rawText) {
                sendResponse(id: oversizedId, ok: false, result: nil, error: "Bridge payload exceeded safety limit")
            }
            return
        }
        guard let rawData = rawText.data(using: .utf8),
              let header = Log.bridge.catching("decode bridge message header", { try JSONDecoder().decode(BridgeMessageHeader.self, from: rawData) }) else {
            return
        }

        do {
            switch header.operation {
            case "controls.describe":
                let decoded = try JSONDecoder().decode(BridgeTypedEnvelope<ControlRegistry>.self, from: rawData).arguments
                controlStore.applyRegistry(decoded)
                sendResponse(id: header.id, ok: true, result: ["accepted": true, "hash": decoded.hash], error: nil)
                return

            case "controls.state":
                let decoded = try JSONDecoder().decode(BridgeTypedEnvelope<ControlStateSnapshot>.self, from: rawData).arguments
                controlStore.applyState(decoded)
                onStatePublished?(decoded)
                updateAudioSessionForState(decoded)
                sendResponse(id: header.id, ok: true, result: ["accepted": true, "revision": decoded.revision], error: nil)
                return

            case "controls.result":
                let reply = try JSONDecoder().decode(BridgeTypedEnvelope<ControlInvokeReply>.self, from: rawData).arguments
                if let waiter = pendingInvokes.removeValue(forKey: reply.requestId) {
                    waiter.resume(returning: reply)
                }
                sendResponse(id: header.id, ok: true, result: ["accepted": true], error: nil)
                return

            default:
                break
            }

            guard let json = Log.bridge.catching("decode bridge body", { try JSONSerialization.jsonObject(with: rawData) }) as? [String: Any] else {
                return
            }
            let arguments = (json["arguments"] as? [String: Any]) ?? [:]
            let result = try await dispatchOperation(header.operation, arguments: arguments)
            sendResponse(id: header.id, ok: true, result: result, error: nil)
        } catch {
            sendResponse(id: header.id, ok: false, result: nil, error: error.localizedDescription)
        }
    }

    private func dispatchOperation(_ operation: String, arguments: [String: Any]) async throws -> [String: Any] {
        switch operation {
        case "platform.state":
            let mode = pricingSwitch.currentMode
            let drained = resolvedImportsForCurrentOrigin(handedImports + queuedImports)
            queuedImports.removeAll()
            handedImports = drained
            if !drained.isEmpty {
                controlStore.recordImportedFiles(drained)
            }
            let filesArray: Any
            if let encoded = Log.bridge.catching("encode shared batch files", { try JSONEncoder().encode(drained) }),
               let obj = Log.bridge.catching("decode shared batch payload", { try JSONSerialization.jsonObject(with: encoded) }) {
                filesArray = obj
            } else {
                filesArray = []
            }
            return [
                "capabilityToken": fileStore.capabilityToken,
                "pricing": [
                    "pricingMode": mode.rawValue,
                    "allFormatsFree": mode.allFormatsFree,
                ],
                "background": Self.backgroundPayload(backgroundCoordinator.status),
                "files": filesArray,
            ]

        case "page.ready":
            controlStore.markPageReady()
            handedImports.removeAll()
            if !queuedImports.isEmpty {
                let pending = queuedImports
                queuedImports.removeAll()
                enqueueImportedFiles(pending)
            }
            onPageReady?()
            return ["ready": true]

        case "input.pick":
            let source = (arguments["source"] as? String) ?? "files"
            try await onPickInputRequested?(source)
            return ["opened": true]

        case "imports.release":
            if let token = arguments["token"] as? String {
                onImportReleased?(token)
                fileStore.releaseImport(token: token)
                handedImports.removeAll { $0.token == token }
            }
            return ["released": true]

        case "files.begin":
            guard let name = arguments["name"] as? String,
                  let mime = arguments["mime"] as? String else {
                throw OpusFileStoreError.invalidOutputChunk
            }
            let started = try fileStore.beginOutput(name: name, mime: mime, origin: schemeHandler.origin)
            return [
                "token": started.token,
                "chunkBytes": started.chunkBytes,
                "writeUrl": started.writeUrl,
                "readUrl": started.readUrl,
            ]

        case "files.seal":
            guard let token = arguments["token"] as? String,
                  let sizeNum = arguments["size"] as? NSNumber else {
                throw OpusFileStoreError.incompleteOutput
            }
            let expectedSize = sizeNum.int64Value
            let store = fileStore
            let sealed = try await Task.detached(priority: .userInitiated) {
                try store.sealOutput(token: token, expectedSize: expectedSize)
            }.value
            return [
                "token": sealed.token,
                "size": sealed.size,
                "sha256": sealed.sha256,
                "name": sealed.name,
                "mime": sealed.mime,
            ]

        case "files.export":
            guard let token = arguments["token"] as? String,
                  let name = arguments["name"] as? String,
                  let mime = arguments["mime"] as? String,
                  let intent = arguments["intent"] as? String else {
                throw OpusFileStoreError.unknownToken
            }
            guard let exporter = onExportRequested else {
                return ["canceled": true]
            }
            let completed = try await exporter(token, name, mime, intent)
            if completed {
                controlStore.recordExportSuccess()
                onExportCompleted?(token)
            }
            return completed ? ["saved": true, "name": name] : ["canceled": true]

        case "files.retained":
            let store = fileStore
            guard let kept = await Task.detached(priority: .userInitiated, operation: { store.retainedOutput() }).value else {
                return [:]
            }
            return ["token": kept.token, "size": kept.size, "name": kept.name, "mime": kept.mime]

        case "files.release":
            if let token = arguments["token"] as? String {
                let store = fileStore
                await Task.detached(priority: .utility) {
                    store.releaseOutput(token: token)
                }.value
            }
            return ["released": true]

        case "app.busy":
            let isBusy = (arguments["busy"] as? Bool) == true
            let fileName = arguments["fileName"] as? String
            if isBusy {
                if !isBridgeConverting {
                    pausePreviewPlaybackIfActive()
                } else {
                    previewSessionActive = false
                    observedPreviewPlaying = false
                }
                if !isBridgeConverting {
                    isBridgeConverting = true
                    audioSessionCoordinator.beginConversion(ownerId: bridgeOwnerId)
                    _ = backgroundCoordinator.beginConversion(fileName: fileName, ownerId: bridgeOwnerId) { [weak self] in
                        self?.handleBackgroundExpiration()
                    }
                }
                if let progress = (arguments["progress"] as? NSNumber)?.doubleValue {
                    backgroundCoordinator.updateProgress(fraction: progress, fileName: fileName)
                }
            } else {
                let completed = (arguments["completed"] as? Bool) == true
                if completed, isBridgeConverting {
                    onConversionWillEnd?()
                }
                isBridgeConverting = false
                audioSessionCoordinator.finishConversion(ownerId: bridgeOwnerId)
                _ = backgroundCoordinator.finishConversion(completed: completed, ownerId: bridgeOwnerId)
            }
            UIApplication.shared.isIdleTimerDisabled = isBusy || backgroundCoordinator.hasActiveConversions
            return [
                "background": Self.backgroundPayload(backgroundCoordinator.status)
            ]

        case "diagnostics.mark":
            if let action = arguments["action"] as? String {
                diagnosticsStore.mark(action)
            }
            return ["marked": true]

        default:
            throw OpusBridgeError.unsupportedOperation(operation)
        }
    }

    func handleBackgroundExpiration() {
        diagnosticsStore.record(kind: "background", detail: "expired")
        isBridgeConverting = false
        previewSessionActive = false
        observedPreviewPlaying = false
        _ = fileStore.abortUnsealedOutputs()
        audioSessionCoordinator.finishConversion(ownerId: bridgeOwnerId)
        UIApplication.shared.isIdleTimerDisabled = backgroundCoordinator.hasActiveConversions
        sendEventToPage(name: "workcancel", detail: [
            "reason": "background_expired",
            "message": backgroundCoordinator.status.message,
        ])
        sendEventToPage(name: "controls.invoke", detail: [
            "requestId": "background-expired-cancel",
            "id": "cancel",
        ])
    }

    func handleWebProcessTerminated() {
        diagnosticsStore.record(kind: "engine", detail: "terminated")
        isBridgeConverting = false
        audioSessionCoordinator.finishConversion(ownerId: bridgeOwnerId)
        _ = backgroundCoordinator.finishConversion(completed: false, ownerId: bridgeOwnerId)
        UIApplication.shared.isIdleTimerDisabled = backgroundCoordinator.hasActiveConversions
        artworkSyncTask?.cancel()
        artworkSyncTask = nil
        previewSessionActive = false
        observedPreviewPlaying = false
        audioSessionCoordinator.configurePreviewPlayback(active: false)

        let droppedImports = queuedImports
        queuedImports.removeAll()
        handedImports.removeAll()
        for item in droppedImports {
            fileStore.releaseImport(token: item.token)
        }

        let waiters = pendingInvokes
        pendingInvokes.removeAll()
        for (reqId, continuation) in waiters {
            continuation.resume(returning: ControlInvokeReply(
                requestId: reqId,
                ok: false,
                value: nil,
                reason: "engine_restarted"
            ))
        }
    }

    var pendingInvokeCount: Int {
        pendingInvokes.count
    }

    var queuedImportCount: Int {
        queuedImports.count
    }

    private func sendResponse(id: String, ok: Bool, result: [String: Any]?, error: String?) {
        var payload: [String: Any] = [
            "type": "response",
            "id": id,
            "ok": ok,
        ]
        if let result { payload["result"] = result }
        if let error { payload["error"] = error }
        deliverJSONToPage(payload)
    }

    func sendEventToPage(name: String, detail: [String: Any]) {
        let payload: [String: Any] = [
            "type": "event",
            "event": name,
            "detail": detail,
        ]
        deliverJSONToPage(payload)
    }

    private func deliverJSONToPage(_ object: [String: Any]) {
        guard servingEnabled,
              schemeHandler.isReady,
              let webView,
              let data = Log.bridge.catching("encode page event", { try JSONSerialization.data(withJSONObject: object) }),
              let jsonText = String(data: data, encoding: .utf8) else {
            return
        }
        let escaped = jsonText
            .replacingOccurrences(of: "\\", with: "\\\\")
            .replacingOccurrences(of: "'", with: "\\'")
            .replacingOccurrences(of: "\n", with: "\\n")
            .replacingOccurrences(of: "\r", with: "\\r")
        webView.evaluateJavaScript("window.__opusHostDeliver && window.__opusHostDeliver('\(escaped)');", completionHandler: nil)
    }
}
