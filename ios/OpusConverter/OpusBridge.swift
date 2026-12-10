import Foundation
import UIKit
import WebKit

struct BridgeFrameEnvelope: Sendable {
    let isMainFrame: Bool
    let originHost: String?
    let originPort: Int?
    let originScheme: String?
}

/// Fail-closed `WKScriptMessageHandler` bridging `Opus.html` (`window.RapierHost`) to `OpusFileStore`,
/// `ControlStore`, `OpusPricingSwitch`, and `OpusBackgroundCoordinator`.
@MainActor
final class OpusBridge: NSObject, WKScriptMessageHandler {
    nonisolated static let handlerName = "rapierHost"

    weak var webView: WKWebView?
    let schemeHandler: OpusSchemeHandler
    let fileStore: OpusFileStore
    let controlStore: ControlStore
    let pricingSwitch: OpusPricingSwitch
    let backgroundCoordinator: OpusBackgroundCoordinator
    let audioSessionCoordinator: OpusAudioSessionCoordinator

    var servingEnabled: Bool = false
    var suppressPreviewAudio: Bool = false
    var onPickInputRequested: ((_ source: String) async throws -> Void)?
    var onExportRequested: ((_ token: String, _ name: String, _ mime: String, _ intent: String) async throws -> Bool)?
    var onExportCompleted: (() -> Void)?
    var onImportReleased: ((_ token: String) -> Void)?
    var onControlInvoked: ((_ id: String, _ value: ControlValue?) -> Void)?
    var onStatePublished: ((ControlStateSnapshot) -> Void)?
    var onPageReady: (() -> Void)?

    private let bridgeOwnerId = UUID()
    private var backgroundObserverId: UUID?
    private var audioDisruptionObserverId: UUID?
    private var previewInterruptionObserverId: UUID?
    private var isBridgeConverting: Bool = false
    private var queuedImports: [OpusImportedFileDescriptor] = []
    private var pendingInvokes: [String: CheckedContinuation<ControlInvokeReply, Never>] = [:]
    private var invokeSequence: Int = 0
    private var previewSessionActive: Bool = false
    private var observedPreviewPlaying: Bool = false
    private var artworkSyncTask: Task<Void, Never>?

    init(
        schemeHandler: OpusSchemeHandler,
        fileStore: OpusFileStore,
        controlStore: ControlStore,
        pricingSwitch: OpusPricingSwitch = .shared,
        backgroundCoordinator: OpusBackgroundCoordinator = .shared,
        audioSessionCoordinator: OpusAudioSessionCoordinator = .shared
    ) {
        self.schemeHandler = schemeHandler
        self.fileStore = fileStore
        self.controlStore = controlStore
        self.pricingSwitch = pricingSwitch
        self.backgroundCoordinator = backgroundCoordinator
        self.audioSessionCoordinator = audioSessionCoordinator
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

        self.audioDisruptionObserverId = self.audioSessionCoordinator.addMidConvertDisruptionObserver { [weak self] disruption in
            self?.handleMidConvertAudioDisruption(disruption)
        }

        self.previewInterruptionObserverId = self.audioSessionCoordinator.addPreviewInterruptionObserver { [weak self] in
            self?.pausePreviewPlaybackIfActive()
        }
    }

    func detachCoordinatorObservers() {
        if let id = backgroundObserverId {
            backgroundObserverId = nil
            backgroundCoordinator.removeStatusObserver(id)
        }
        if let id = audioDisruptionObserverId {
            audioDisruptionObserverId = nil
            audioSessionCoordinator.removeMidConvertDisruptionObserver(id)
        }
        if let id = previewInterruptionObserverId {
            previewInterruptionObserverId = nil
            audioSessionCoordinator.removePreviewInterruptionObserver(id)
        }
        if isBridgeConverting {
            isBridgeConverting = false
            audioSessionCoordinator.finishConversion(ownerId: bridgeOwnerId)
            _ = backgroundCoordinator.finishConversion(completed: false, ownerId: bridgeOwnerId)
            UIApplication.shared.isIdleTimerDisabled = backgroundCoordinator.hasActiveConversions
        }
    }

    /// Document-start bootstrap injected ONLY when native mode is enabled.
    /// With the switch off, zero scripts are injected so `Opus.html` runs untouched.
    static func makeBootstrapScript(nativeMode: Bool) -> WKUserScript? {
        guard nativeMode else { return nil }
        let source = """
        (() => {
          'use strict';
          if (location.protocol !== 'opus-app:' || location.hostname !== 'localhost') return;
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

    /// Exposed internal check so XCTests verify fail-closed frame, scheme, host, and readiness admission directly.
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

    /// The queued imports as the page sees them, for tests (the cloud Open In test reads the ignored count).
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
            if let data = try? JSONEncoder().encode(resolved),
               let arrayObj = try? JSONSerialization.jsonObject(with: data) {
                sendEventToPage(name: "files", detail: ["files": arrayObj])
            }
        } else {
            queuedImports.append(contentsOf: resolved)
        }
    }

    func sendArtworkToPage(data: Data, fileName: String, mimeType: String) {
        artworkSyncTask?.cancel()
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


    func pushBackgroundStatus(_ snapshot: OpusBackgroundStatusSnapshot) {
        sendEventToPage(name: "background.changed", detail: [
            "supported": snapshot.supported,
            "active": snapshot.active,
            "restricted": snapshot.restricted,
            "expired": snapshot.expired,
            "message": snapshot.message,
        ])
    }

    /// Controls after which the page may start preview audio: play (when not stopping), scan, and every way of
    /// settling a trim edge or the playhead (the page previews the last 2 seconds after an edge moves). Drag moves
    /// and cancellations are left out, so a drag sets the audio session once and leaving the app never interrupts music.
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

    /// Stops audible Trim preview or shuttle scan and restores the non-interrupting ambient session
    /// when headphones unplug, a call begins, system audio resets, conversion starts, or the scene resigns active.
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

        return await withCheckedContinuation { continuation in
            pendingInvokes[reqId] = continuation
            sendEventToPage(name: "controls.invoke", detail: detail)

            Task { @MainActor [weak self] in
                try? await Task.sleep(nanoseconds: timeoutNs)
                if let pending = self?.pendingInvokes.removeValue(forKey: reqId) {
                    pending.resume(returning: ControlInvokeReply(requestId: reqId, ok: false, value: nil, reason: "timeout"))
                }
            }
        }
    }

    func handleRawMessage(_ rawText: String) async {
        guard rawText.utf8.count <= 2 * 1024 * 1024,
              let rawData = rawText.data(using: .utf8),
              let json = try? JSONSerialization.jsonObject(with: rawData) as? [String: Any],
              let id = json["id"] as? String,
              let operation = json["operation"] as? String else {
            return
        }
        let arguments = (json["arguments"] as? [String: Any]) ?? [:]

        do {
            let result = try await dispatchOperation(operation, arguments: arguments)
            sendResponse(id: id, ok: true, result: result, error: nil)
        } catch {
            sendResponse(id: id, ok: false, result: nil, error: error.localizedDescription)
        }
    }

    private func dispatchOperation(_ operation: String, arguments: [String: Any]) async throws -> [String: Any] {
        switch operation {
        case "platform.state":
            let mode = pricingSwitch.currentMode
            let drained = resolvedImportsForCurrentOrigin(queuedImports)
            queuedImports.removeAll()
            if !drained.isEmpty {
                controlStore.recordImportedFiles(drained)
            }
            let filesArray: Any
            if let encoded = try? JSONEncoder().encode(drained),
               let obj = try? JSONSerialization.jsonObject(with: encoded) {
                filesArray = obj
            } else {
                filesArray = []
            }
            let bg = backgroundCoordinator.status
            return [
                "capabilityToken": fileStore.capabilityToken,
                "pricing": [
                    "pricingMode": mode.rawValue,
                    "allFormatsFree": mode.allFormatsFree,
                ],
                "background": [
                    "supported": bg.supported,
                    "active": bg.active,
                    "restricted": bg.restricted,
                    "expired": bg.expired,
                    "message": bg.message,
                ],
                "files": filesArray,
            ]

        case "page.ready":
            controlStore.markPageReady()
            if !queuedImports.isEmpty {
                let pending = queuedImports
                queuedImports.removeAll()
                enqueueImportedFiles(pending)
            }
            onPageReady?()
            return ["ready": true]

        case "controls.describe":
            let data = try JSONSerialization.data(withJSONObject: arguments)
            let decoded = try JSONDecoder().decode(ControlRegistry.self, from: data)
            controlStore.applyRegistry(decoded)
            return ["accepted": true, "hash": decoded.hash]

        case "controls.state":
            let data = try JSONSerialization.data(withJSONObject: arguments)
            let decoded = try JSONDecoder().decode(ControlStateSnapshot.self, from: data)
            controlStore.applyState(decoded)
            onStatePublished?(decoded)
            updateAudioSessionForState(decoded)
            return ["accepted": true, "revision": decoded.revision]

        case "controls.result":
            let data = try JSONSerialization.data(withJSONObject: arguments)
            let reply = try JSONDecoder().decode(ControlInvokeReply.self, from: data)
            if let waiter = pendingInvokes.removeValue(forKey: reply.requestId) {
                waiter.resume(returning: reply)
            }
            return ["accepted": true]

        case "input.pick":
            let source = (arguments["source"] as? String) ?? "files"
            try await onPickInputRequested?(source)
            return ["opened": true]

        case "imports.release":
            if let token = arguments["token"] as? String {
                onImportReleased?(token)
                fileStore.releaseImport(token: token)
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
                onExportCompleted?()
            }
            return completed ? ["saved": true, "name": name] : ["canceled": true]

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
                    let effectiveName = fileName ?? (controlStore.state.document.name.isEmpty ? nil : controlStore.state.document.name)
                    audioSessionCoordinator.beginConversion(fileName: effectiveName, ownerId: bridgeOwnerId)
                    _ = backgroundCoordinator.beginConversion(fileName: fileName, ownerId: bridgeOwnerId) { [weak self] in
                        self?.handleBackgroundExpiration()
                    }
                }
                if let progress = (arguments["progress"] as? NSNumber)?.doubleValue {
                    backgroundCoordinator.updateProgress(fraction: progress, fileName: fileName)
                }
            } else {
                let completed = (arguments["completed"] as? Bool) == true
                isBridgeConverting = false
                audioSessionCoordinator.finishConversion(ownerId: bridgeOwnerId)
                _ = backgroundCoordinator.finishConversion(completed: completed, ownerId: bridgeOwnerId)
            }
            UIApplication.shared.isIdleTimerDisabled = isBusy || backgroundCoordinator.hasActiveConversions
            let bg = backgroundCoordinator.status
            return [
                "background": [
                    "supported": bg.supported,
                    "active": bg.active,
                    "restricted": bg.restricted,
                    "expired": bg.expired,
                    "message": bg.message,
                ]
            ]

        default:
            throw NSError(
                domain: "OpusBridge",
                code: 404,
                userInfo: [NSLocalizedDescriptionKey: "Unsupported bridge operation: \(operation)"]
            )
        }
    }

    func handleBackgroundExpiration() {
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

    /// Fails only the active unsealed conversion cleanly on a mid-convert phone call or route change,
    /// keeping sealed outputs, loaded source imports, user settings, and any queued imports intact.
    func handleMidConvertAudioDisruption(_ disruption: OpusAudioDisruption) {
        let abortedOutputs = fileStore.abortUnsealedOutputs()
        let wasActive = isBridgeConverting
            || controlStore.isBusy
            || abortedOutputs > 0
            || audioSessionCoordinator.disruptionObserverCount <= 1
        isBridgeConverting = false
        guard wasActive else { return }

        previewSessionActive = false
        observedPreviewPlaying = false
        _ = backgroundCoordinator.finishConversion(completed: false, ownerId: bridgeOwnerId)
        UIApplication.shared.isIdleTimerDisabled = backgroundCoordinator.hasActiveConversions
        controlStore.publishNativeStatus(disruption.userMessage, isError: true)
        sendEventToPage(name: "workcancel", detail: [
            "reason": disruption.reasonCode,
            "message": disruption.userMessage,
        ])
        sendEventToPage(name: "controls.invoke", detail: [
            "requestId": "audio-disruption-cancel",
            "id": "cancel",
        ])
    }

    /// Cleans up pending invoke continuations, preview session state, and queued imports when WebKit's content process exits.
    func handleWebProcessTerminated() {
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
              let data = try? JSONSerialization.data(withJSONObject: object),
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
