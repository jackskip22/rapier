import AppIntents
import CoreGraphics
import Foundation
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

struct OpusBatchConversionItem: Sendable {
    let data: Data
    let filename: String
}

enum OpusBatchConversionResult: Equatable, Sendable {
    case succeeded(filename: String, outputName: String, outputBytes: Int)
    case failed(filename: String, message: String)
}

/// Owns a custom-scheme `OpusSchemeHandler`, `OpusFileStore`, `OpusBridge`, and hidden `WKWebView`
/// running the canonical `Opus.html` engine, paired with the native Liquid Glass SwiftUI host.
@MainActor
final class OpusSessionController: NSObject, WKNavigationDelegate, WKUIDelegate {
    let schemeHandler: OpusSchemeHandler
    let fileStore: OpusFileStore
    let controlStore: ControlStore
    let audioSessionCoordinator: OpusAudioSessionCoordinator
    let bridge: OpusBridge
    let nativeMode: Bool
    nonisolated(unsafe) private var backingWebView: WKWebView?
    private var didConfigureInitialAudioSession = false

    var isWebViewCreated: Bool {
        backingWebView != nil
    }

    var webView: WKWebView {
        if let existing = backingWebView {
            return existing
        }
        let created = makeConfiguredWebView()
        backingWebView = created
        return created
    }

    weak var presentingController: UIViewController?
    let sharedInboxRootOverride: URL?
    let openFileStore: OpusOpenFileStore?
    /// Starts and stops every security-scoped grant this session takes or is handed, so each grant is stopped exactly
    /// once by the same operations that started it (the open-file store's, or the system's when there is none).
    let securityScope: OpusBookmarkOperations
    private var readyWaiters: [CheckedContinuation<Void, Error>] = []
    private var activeDocumentDelegate: DocumentPickerContinuationDelegate?
    private var activeExportGate: ExportModalContinuationGate?
    private var activePhotosDelegate: PhotosVideoContinuationDelegate?
    private var didRecoverInterruptedClaims = false
    private var engineLoadAttempts = 0
    private var engineLoadGeneration = 0
    private var engineLoadTerminalError: Error?
    private(set) var hasStartedEngineLoad = false
    private var hasCommittedNavigation = false
    private var navigationWatchdogTask: Task<Void, Never>?
    private var pendingSharedBatchScan = false
    private var pendingSpecificBatchIds: [String] = []
    private var consumedBatchIds: Set<String> = []
    private var consumedItemIds: Set<String> = []
    private(set) var importedSharedItemIds: [String] = []
    private var waveformTask: Task<Void, Never>?
    private var activeWaveformToken: String?
    private var queuedWaveformSource: (token: String, url: URL, securityScoped: Bool)?
    private var waveformGeneration: Int = 0
    private var externalOpenTask: Task<Void, Never>?
    private var externalOpenGeneration: Int = 0
    private var activePersistedImportToken: String?
    private var activePersistedFileName: String?
    private var queuedPersistedCandidate: (token: String, scopeURL: URL, readableURL: URL, preferredName: String, securityScoped: Bool)?
    private var initialMetadataBaseline: [String: String] = [:]
    private var didCaptureMetadataBaselineForActiveToken = false
    private var pendingRestoredSettings: OpusOpenFileSettings?
    private var restoreOpenFileTask: Task<Void, Never>?
    private var isRestoreResolutionInFlight = false
    private var didAttemptLaunchRestore = false
    private var hasImportedFileThisSession = false

    init(
        bundleDirectory: URL? = nil,
        nativeMode: Bool = OpusFeatureSwitches.isNativeInterfaceEnabled,
        pricingSwitch: OpusPricingSwitch = .shared,
        backgroundCoordinator: OpusBackgroundCoordinator = .shared,
        audioSessionCoordinator: OpusAudioSessionCoordinator = .shared,
        sharedInboxRootOverride: URL? = nil,
        openFileStore: OpusOpenFileStore? = nil,
        loadEngineImmediately: Bool = true
    ) throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(
            bundleDirectory: bundleDirectory,
            fileStore: store,
            startImmediately: loadEngineImmediately
        )
        let controls = ControlStore()
        let opusBridge = OpusBridge(
            schemeHandler: handler,
            fileStore: store,
            controlStore: controls,
            pricingSwitch: pricingSwitch,
            backgroundCoordinator: backgroundCoordinator,
            audioSessionCoordinator: audioSessionCoordinator
        )

        self.schemeHandler = handler
        self.fileStore = store
        self.controlStore = controls
        self.audioSessionCoordinator = audioSessionCoordinator
        self.bridge = opusBridge
        self.nativeMode = nativeMode
        self.sharedInboxRootOverride = sharedInboxRootOverride
        self.openFileStore = openFileStore
        self.securityScope = openFileStore?.operations ?? .live
        super.init()

        opusBridge.servingEnabled = true

        opusBridge.onPageReady = { [weak self] in
            guard let self else { return }
            self.engineLoadTerminalError = nil
            self.flushPendingSharedBatchesIfReady()
            let waiters = self.readyWaiters
            self.readyWaiters.removeAll()
            for waiter in waiters {
                waiter.resume()
            }
        }
        opusBridge.onImportReleased = { [weak self] releasedToken in
            guard let self else { return }
            if self.queuedWaveformSource?.token == releasedToken {
                self.queuedWaveformSource = nil
            }
            if self.activeWaveformToken == releasedToken {
                self.waveformTask?.cancel()
                self.waveformTask = nil
                self.activeWaveformToken = nil
            }
            if self.queuedPersistedCandidate?.token == releasedToken {
                self.queuedPersistedCandidate = nil
            }
            if self.activePersistedImportToken == releasedToken {
                self.clearPersistedOpenFile()
            }
        }
        opusBridge.onControlInvoked = { [weak self] controlId, _ in
            guard let self, controlId == "input.reset" else { return }
            if let candidate = self.queuedPersistedCandidate {
                self.queuedPersistedCandidate = nil
                self.activePersistedImportToken = candidate.token
                self.activePersistedFileName = candidate.preferredName
                self.initialMetadataBaseline = [:]
                self.didCaptureMetadataBaselineForActiveToken = false
                self.pendingRestoredSettings = nil
                _ = self.openFileStore?.saveOpening(
                    scopeURL: candidate.scopeURL,
                    readableURL: candidate.readableURL,
                    preferredName: candidate.preferredName,
                    securityScoped: candidate.securityScoped
                )
            } else {
                self.clearPersistedOpenFile()
            }
        }
        opusBridge.onExportCompleted = { [weak self] in
            self?.clearPersistedOpenFile()
        }
        opusBridge.onStatePublished = { [weak self] snapshot in
            self?.handlePublishedControlState(snapshot)
        }
        controls.onQueuedFilePromoted = { [weak self] in
            self?.promoteQueuedWaveformIfNeeded()
        }
        opusBridge.onPickInputRequested = { [weak self] source in
            try await self?.presentInputPicker(source: source)
        }
        opusBridge.onExportRequested = { [weak self] token, name, mime, intent in
            guard let self else { return false }
            return try await self.presentExportFlow(token: token, name: name, mime: mime, intent: intent)
        }
        controls.pickArtworkFromPhotos = { [weak self] in
            Task { @MainActor [weak self] in
                try? await self?.presentInputPicker(source: "artwork.photos")
            }
        }

        if loadEngineImmediately {
            ensureInitialAudioSessionConfigured()
            _ = self.webView
            try startLoadingEnginePage()
        }
    }

    deinit {
        guard let wv = backingWebView else { return }
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                wv.stopLoading()
                wv.configuration.userContentController.removeScriptMessageHandler(forName: OpusBridge.handlerName)
                wv.removeFromSuperview()
            }
        } else {
            Task { @MainActor in
                wv.stopLoading()
                wv.configuration.userContentController.removeScriptMessageHandler(forName: OpusBridge.handlerName)
                wv.removeFromSuperview()
            }
        }
    }

    func ensureInitialAudioSessionConfigured() {
        guard !didConfigureInitialAudioSession else { return }
        didConfigureInitialAudioSession = true
        _ = audioSessionCoordinator.configureNonInterruptingSession()
    }

    /// The page keeps its format and quality in localStorage, and opus-app://localhost is one origin on every launch, so
    /// a test run would start from the last test's choices (9 Dec: the reopen test's MP3 192 kb/s hid the Speech options
    /// from the tests after it). Test launches get a store of their own; the shipping app keeps the default store.
    static func webDataStore() -> WKWebsiteDataStore {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        if env["OPUS_FRESH_WEB_STATE"] == "1" || env["XCTestConfigurationFilePath"] != nil {
            return .nonPersistent()
        }
        #endif
        return .default()
    }

    private func makeConfiguredWebView() -> WKWebView {
        ensureInitialAudioSessionConfigured()
        let config = WKWebViewConfiguration()
        config.websiteDataStore = Self.webDataStore()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.setURLSchemeHandler(schemeHandler, forURLScheme: OpusSchemeHandler.urlScheme)

        let contentController = WKUserContentController()
        if let bootstrap = OpusBridge.makeBootstrapScript(nativeMode: nativeMode) {
            contentController.addUserScript(bootstrap)
        }
        contentController.add(bridge, name: OpusBridge.handlerName)
        config.userContentController = contentController

        let wv = WKWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
        wv.allowsLinkPreview = false
        if nativeMode {
            wv.isUserInteractionEnabled = false
            wv.isAccessibilityElement = false
            wv.accessibilityElementsHidden = true
            wv.alpha = 0.01
        }
        wv.navigationDelegate = self
        wv.uiDelegate = self
        bridge.webView = wv
        return wv
    }

    /// Releases transient in-memory caches when iOS signals memory pressure without interrupting any open file or conversion.
    func handleMemoryWarning() {
        if controlStore.isPageReady {
            schemeHandler.releaseCachedHtmlAsset()
        }
    }

    /// Pauses Trim preview playback when the scene transitions to inactive without disturbing active file conversions.
    func handleSceneWillResignActive() {
        bridge.pausePreviewPlaybackIfActive()
    }

    /// Stops all network listeners, WebKit handlers, active tasks, and file descriptors when a scene or headless session closes.
    func tearDown() {
        navigationWatchdogTask?.cancel()
        navigationWatchdogTask = nil
        restoreOpenFileTask?.cancel()
        restoreOpenFileTask = nil
        isRestoreResolutionInFlight = false
        pendingRestoredSettings = nil
        activePersistedImportToken = nil
        activePersistedFileName = nil
        queuedPersistedCandidate = nil
        bridge.suppressPreviewAudio = false
        externalOpenTask?.cancel()
        externalOpenTask = nil
        externalOpenGeneration += 1
        waveformTask?.cancel()
        waveformTask = nil
        activeWaveformToken = nil
        queuedWaveformSource = nil
        let exportGate = activeExportGate
        activeExportGate = nil
        exportGate?.complete(false)
        let docDelegate = activeDocumentDelegate
        activeDocumentDelegate = nil
        docDelegate?.cancel()
        let photosDelegate = activePhotosDelegate
        activePhotosDelegate = nil
        photosDelegate?.cancel()
        let waiters = readyWaiters
        readyWaiters.removeAll()
        for waiter in waiters {
            waiter.resume(throwing: CancellationError())
        }
        bridge.servingEnabled = false
        bridge.handleWebProcessTerminated()
        bridge.detachCoordinatorObservers()
        if let wv = backingWebView {
            backingWebView = nil
            wv.stopLoading()
            wv.configuration.userContentController.removeScriptMessageHandler(forName: OpusBridge.handlerName)
            wv.navigationDelegate = nil
            wv.uiDelegate = nil
            wv.removeFromSuperview()
        }
        schemeHandler.stop()
        fileStore.releaseAll()
    }

    func startLoadingEnginePage() throws {
        try schemeHandler.ensureReady()
        beginEnginePageNavigation()
    }

    /// Verifies the bundled HTML hash off the main thread before starting WKWebView navigation on @MainActor,
    /// so cold launch never blocks UI rendering on 3 MB disk or SHA-256 work.
    func startLoadingEnginePageAsync() {
        engineLoadTerminalError = nil
        hasStartedEngineLoad = true
        hasCommittedNavigation = false
        navigationWatchdogTask?.cancel()
        engineLoadGeneration += 1
        let expectedGeneration = engineLoadGeneration
        controlStore.markPageNotReady()
        bridge.servingEnabled = true
        backingWebView?.stopLoading()
        let handler = schemeHandler

        Task.detached(priority: .userInitiated) { [weak self] in
            do {
                try handler.ensureReady()
                await MainActor.run {
                    guard let self, self.engineLoadGeneration == expectedGeneration else { return }
                    self.loadVerifiedEngineRequest(expectedGeneration: expectedGeneration)
                }
            } catch {
                await MainActor.run {
                    guard let self, self.engineLoadGeneration == expectedGeneration else { return }
                    self.retryEnginePage(after: error)
                }
            }
        }
    }

    private func beginEnginePageNavigation() {
        engineLoadTerminalError = nil
        hasStartedEngineLoad = true
        hasCommittedNavigation = false
        navigationWatchdogTask?.cancel()
        engineLoadGeneration += 1
        let expectedGeneration = engineLoadGeneration
        controlStore.markPageNotReady()
        bridge.servingEnabled = true
        webView.stopLoading()
        loadVerifiedEngineRequest(expectedGeneration: expectedGeneration)
    }

    func attachHeadlessWebViewIfNeeded() {
        let wv = self.webView
        guard nativeMode else { return }
        if let hostVC = presentingController, hostVC.isViewLoaded, let containerView = hostVC.view {
            guard wv.superview !== containerView else { return }
            wv.removeFromSuperview()
            wv.translatesAutoresizingMaskIntoConstraints = false
            wv.isUserInteractionEnabled = false
            wv.isAccessibilityElement = false
            wv.accessibilityElementsHidden = true
            wv.alpha = 0.01
            containerView.insertSubview(wv, at: 0)
            NSLayoutConstraint.activate([
                wv.leadingAnchor.constraint(equalTo: containerView.leadingAnchor),
                wv.topAnchor.constraint(equalTo: containerView.topAnchor),
                wv.widthAnchor.constraint(equalToConstant: 1),
                wv.heightAnchor.constraint(equalToConstant: 1),
            ])
            return
        }
        guard wv.superview == nil else { return }
        let windowScenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let activeWindow = windowScenes
            .first { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }?
            .windows.first { $0.isKeyWindow }
            ?? windowScenes.flatMap(\.windows).first
        guard let hostWindow = activeWindow else { return }
        wv.frame = CGRect(x: 0, y: 0, width: 1, height: 1)
        hostWindow.insertSubview(wv, at: 0)
    }

    private func loadVerifiedEngineRequest(expectedGeneration: Int) {
        attachHeadlessWebViewIfNeeded()
        let request = URLRequest(url: schemeHandler.pageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        webView.load(request)
        // Recover only when the initial HTTP navigation itself stalls before committing a single byte;
        // once didCommit fires, the live page and worker are left untouched.
        navigationWatchdogTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 12_000_000_000)
            guard let self,
                  !Task.isCancelled,
                  self.engineLoadGeneration == expectedGeneration,
                  !self.hasCommittedNavigation,
                  !self.controlStore.isPageReady,
                  self.engineLoadAttempts < 3 else { return }
            self.engineLoadAttempts += 1
            self.startLoadingEnginePageAsync()
        }
    }

    func waitUntilEngineReady() async throws {
        if controlStore.isPageReady { return }
        if let terminalError = engineLoadTerminalError {
            throw terminalError
        }
        if !hasStartedEngineLoad {
            startLoadingEnginePageAsync()
        }
        try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
            readyWaiters.append(continuation)
        }
    }

    // MARK: - Strict Custom-Scheme Navigation Policy (Nothing Leaves the Device)

    static func isAllowedWebNavigationURL(_ url: URL?) -> Bool {
        guard let url, let scheme = url.scheme?.lowercased() else {
            return false
        }
        if scheme == "blob" || scheme == "about" {
            return true
        }
        if scheme == OpusSchemeHandler.urlScheme,
           url.host?.lowercased() == OpusSchemeHandler.host,
           url.port == nil {
            return true
        }
        return false
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        let allowed = Self.isAllowedWebNavigationURL(navigationAction.request.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
    ) {
        let allowed = Self.isAllowedWebNavigationURL(navigationResponse.response.url)
        decisionHandler(allowed ? .allow : .cancel)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        hasCommittedNavigation = true
        navigationWatchdogTask?.cancel()
        navigationWatchdogTask = nil
    }

    // The engine page comes back by itself (1 Dec): a first load that failed on a slow launch was never tried again, and
    // nothing reloaded the page after iOS ended its web process, which iOS does to apps in the background, so the
    // converter stayed empty until the app was closed.
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        retryEnginePage(after: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        retryEnginePage(after: error)
    }

    /// Reloads the custom-scheme engine page after returning from the background if iOS terminated WebContent while suspended.
    func verifyEngineAfterForegroundResume() {
        if (!schemeHandler.isReady || !controlStore.isPageReady) && !controlStore.isConverting {
            startLoadingEnginePageAsync()
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let wasConverting = controlStore.isConverting
        let hadOpenMedia = controlStore.hasLoadedMedia
        if hadOpenMedia {
            handlePublishedControlState(controlStore.state)
        }
        restoreOpenFileTask?.cancel()
        restoreOpenFileTask = nil
        isRestoreResolutionInFlight = false
        queuedPersistedCandidate = nil
        let canRestorePersistedFile = (openFileStore?.hasSavedRecord == true)
            && pendingSpecificBatchIds.isEmpty
            && !OpusSharedContainer.hasPendingBatches(overrideRoot: sharedInboxRootOverride)
        if canRestorePersistedFile {
            activePersistedImportToken = nil
            activePersistedFileName = nil
            initialMetadataBaseline = [:]
            didCaptureMetadataBaselineForActiveToken = false
            pendingRestoredSettings = nil
            bridge.suppressPreviewAudio = false
            hasImportedFileThisSession = false
            didAttemptLaunchRestore = false
        } else {
            clearPersistedOpenFile()
        }
        waveformTask?.cancel()
        waveformTask = nil
        activeWaveformToken = nil
        queuedWaveformSource = nil
        _ = fileStore.abortUnsealedOutputs()
        _ = fileStore.releaseAllOutputs()
        _ = fileStore.releaseAllImports()
        bridge.handleWebProcessTerminated()
        controlStore.resetAfterEngineCrash()
        if !canRestorePersistedFile && (wasConverting || hadOpenMedia) {
            controlStore.publishNativeStatus(
                "The audio engine restarted. Choose your file again to convert it.",
                isError: wasConverting
            )
        }
        engineLoadAttempts = 0
        engineLoadTerminalError = nil
        startLoadingEnginePageAsync()
        if canRestorePersistedFile {
            restorePersistedOpenFileIfNeeded()
        }
    }

    private func retryEnginePage(after error: Error) {
        guard !controlStore.isPageReady else { return }
        let code = (error as NSError).code
        if code == NSURLErrorCancelled || code == 102 { return }  // a load this controller replaced or refused
        engineLoadAttempts += 1
        guard engineLoadAttempts <= 5 else {
            engineLoadTerminalError = error
            let waiters = readyWaiters
            readyWaiters.removeAll()
            for waiter in waiters {
                waiter.resume(throwing: error)
            }
            return
        }
        let expectedGeneration = engineLoadGeneration
        Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 500_000_000)
            guard let self, !self.controlStore.isPageReady, self.engineLoadGeneration == expectedGeneration else { return }
            self.startLoadingEnginePageAsync()
        }
    }

    // MARK: - File, Share Sheet & Photos Video Intake

    func importExternalFileURL(
        _ url: URL,
        preferredName: String? = nil,
        securityScoped: Bool = true,
        alreadySecurityScoped: Bool = false,
        securityScopeURL: URL? = nil,
        deleteWhenReleased: Bool = false,
        ignoredCount: Int = 0,
        extractWaveform: Bool = true,
        preopenedDescriptor: Int32? = nil
    ) throws {
        let scopeTarget = securityScopeURL ?? url
        let scoped = alreadySecurityScoped || (securityScoped ? securityScope.startAccess(scopeTarget) : false)
        let logicalName = preferredName ?? OpusSharedContainer.resolvedCloudPlaceholderURL(url).lastPathComponent
        let readableURL: URL
        let openedDescriptor: Int32
        if let preopened = preopenedDescriptor, preopened >= 0 {
            readableURL = url
            openedDescriptor = preopened
        } else {
            do {
                let opened = try OpusSharedContainer.openCoordinatedReadableMedia(
                    url,
                    preferredName: logicalName,
                    typeIdentifier: nil
                )
                readableURL = opened.readableURL
                openedDescriptor = opened.fileDescriptor
            } catch {
                if scoped { securityScope.stopAccess(scopeTarget) }
                reportFileIntakeError(error)
                throw error
            }
        }

        controlStore.clearNativeStatus()
        let descriptor: OpusImportedFileDescriptor
        do {
            descriptor = try fileStore.registerImport(
                url: readableURL,
                preferredName: preferredName ?? logicalName,
                origin: schemeHandler.origin,
                securityScoped: false,
                alreadySecurityScoped: scoped,
                securityScopeURL: scopeTarget,
                stopSecurityScope: securityScope.stopAccess,
                deleteWhenReleased: deleteWhenReleased,
                ignoredCount: ignoredCount,
                preopenedDescriptor: openedDescriptor
            )
        } catch {
            reportFileIntakeError(error)
            throw error
        }
        restoreOpenFileTask?.cancel()
        restoreOpenFileTask = nil
        isRestoreResolutionInFlight = false
        pendingRestoredSettings = nil
        bridge.suppressPreviewAudio = false
        hasImportedFileThisSession = true
        externalOpenGeneration += 1

        let willQueueBehindActiveMedia = OpusIntakeRules.queuesWaveformBehindActiveMedia(
            isPageReady: controlStore.isPageReady,
            phase: controlStore.state.phase,
            isBusy: controlStore.isBusy,
            fromSharedInbox: false
        )
        if let store = openFileStore {
            if !deleteWhenReleased {
                if willQueueBehindActiveMedia {
                    queuedPersistedCandidate = (
                        token: descriptor.token,
                        scopeURL: scopeTarget,
                        readableURL: readableURL,
                        preferredName: descriptor.name,
                        securityScoped: scoped
                    )
                } else {
                    queuedPersistedCandidate = nil
                    activePersistedImportToken = descriptor.token
                    activePersistedFileName = descriptor.name
                    initialMetadataBaseline = [:]
                    didCaptureMetadataBaselineForActiveToken = false
                    _ = store.saveOpening(
                        scopeURL: scopeTarget,
                        readableURL: readableURL,
                        preferredName: descriptor.name,
                        securityScoped: scoped
                    )
                }
            } else if !willQueueBehindActiveMedia {
                queuedPersistedCandidate = nil
                clearPersistedOpenFile()
            }
        }
        bridge.enqueueImportedFiles([descriptor])
        if extractWaveform {
            if willQueueBehindActiveMedia {
                queuedWaveformSource = (token: descriptor.token, url: readableURL, securityScoped: false)
            } else {
                queuedWaveformSource = nil
                startWaveformExtraction(token: descriptor.token, url: readableURL, securityScoped: false)
            }
        }
    }

    // MARK: - Persisted Open-in-Place File Bookmark & Settings Restoration

    private func clearPersistedOpenFile() {
        activePersistedImportToken = nil
        activePersistedFileName = nil
        initialMetadataBaseline = [:]
        didCaptureMetadataBaselineForActiveToken = false
        pendingRestoredSettings = nil
        bridge.suppressPreviewAudio = false
        openFileStore?.clear()
    }

    private static func extractMetadataValues(from snapshot: ControlStateSnapshot) -> [String: String] {
        var baseline: [String: String] = [:]
        for (key, value) in snapshot.values where key.hasPrefix("meta.") {
            baseline[key] = value.stringValue ?? ""
        }
        return baseline
    }

    private func handlePublishedControlState(_ snapshot: ControlStateSnapshot) {
        guard let store = openFileStore,
              activePersistedImportToken != nil,
              pendingRestoredSettings == nil else {
            return
        }
        guard snapshot.phase == "ready" || snapshot.phase == "converting" || snapshot.phase == "done" else {
            return
        }
        if let expectedName = activePersistedFileName,
           !expectedName.isEmpty,
           !snapshot.document.name.isEmpty,
           snapshot.document.name != expectedName {
            return
        }
        if !didCaptureMetadataBaselineForActiveToken && snapshot.phase == "ready" {
            initialMetadataBaseline = Self.extractMetadataValues(from: snapshot)
            didCaptureMetadataBaselineForActiveToken = true
        }
        let captured = OpusOpenFileSettings.capture(
            from: snapshot,
            initialMetadataBaseline: initialMetadataBaseline
        )
        store.updateSettings(captured)
    }

    /// Resolves any persisted security-scoped file bookmark off the main actor on launch, refreshes stale bookmarks,
    /// starts security-scoped access, reloads the file with its saved settings, or clears missing/refused bookmarks silently.
    func restorePersistedOpenFileIfNeeded() {
        guard !didAttemptLaunchRestore,
              let store = openFileStore else { return }
        didAttemptLaunchRestore = true

        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        let debugSampleFlags = [
            "OPUS_SAMPLE_AUDIO",
            "OPUS_SAMPLE_VIDEO",
            "OPUS_SAMPLE_ERROR",
            "OPUS_SAMPLE_EMPTY",
            "OPUS_SAMPLE_PROTECTED",
            "OPUS_SIMULATE_SHARED_BATCH",
            "OPUS_UI_TEST_OPEN_IN_PLACE",
        ]
        if debugSampleFlags.contains(where: { env[$0] == "1" }) {
            store.clear()
            return
        }
        #endif

        guard !hasImportedFileThisSession,
              pendingSpecificBatchIds.isEmpty,
              !OpusSharedContainer.hasPendingBatches(overrideRoot: sharedInboxRootOverride),
              fileStore.activeImportCount == 0,
              store.hasSavedRecord else {
            return
        }

        isRestoreResolutionInFlight = true
        let expectedGeneration = externalOpenGeneration
        restoreOpenFileTask = Task { @MainActor [weak self] in
            let resolved = await Task.detached(priority: .userInitiated) {
                store.resolveForLaunch()
            }.value

            guard let self else {
                if let resolved {
                    if resolved.fileDescriptor >= 0 { Darwin.close(resolved.fileDescriptor) }
                    if resolved.securityScoped { store.operations.stopAccess(resolved.scopeURL) }
                }
                return
            }
            defer {
                self.isRestoreResolutionInFlight = false
                if self.bridge.servingEnabled {
                    self.flushPendingSharedBatchesIfReady()
                }
            }
            guard !Task.isCancelled,
                  self.externalOpenGeneration == expectedGeneration,
                  !self.hasImportedFileThisSession else {
                if let resolved {
                    if resolved.fileDescriptor >= 0 { Darwin.close(resolved.fileDescriptor) }
                    if resolved.securityScoped { store.operations.stopAccess(resolved.scopeURL) }
                }
                return
            }

            guard let resolved else {
                store.clear()
                self.controlStore.clearNativeStatus()
                return
            }

            if let refreshed = resolved.refreshedBookmarkData {
                store.updateRefreshedBookmark(refreshed, preferredName: resolved.preferredName)
            }

            let descriptor: OpusImportedFileDescriptor
            do {
                descriptor = try self.fileStore.registerImport(
                    url: resolved.readableURL,
                    preferredName: resolved.preferredName,
                    origin: self.schemeHandler.origin,
                    securityScoped: false,
                    alreadySecurityScoped: resolved.securityScoped,
                    securityScopeURL: resolved.scopeURL,
                    stopSecurityScope: store.operations.stopAccess,
                    deleteWhenReleased: false,
                    ignoredCount: 0,
                    preopenedDescriptor: resolved.fileDescriptor
                )
            } catch {
                store.clear()
                self.controlStore.clearNativeStatus()
                return
            }

            self.hasImportedFileThisSession = true
            self.activePersistedImportToken = descriptor.token
            self.activePersistedFileName = descriptor.name
            self.initialMetadataBaseline = [:]
            self.didCaptureMetadataBaselineForActiveToken = false
            self.pendingRestoredSettings = resolved.settings
            self.controlStore.clearNativeStatus()
            self.bridge.enqueueImportedFiles([descriptor])
            self.queuedWaveformSource = nil
            self.startWaveformExtraction(token: descriptor.token, url: resolved.readableURL, securityScoped: false)

            await self.finishApplyingRestoredSettings(
                token: descriptor.token,
                expectedFileName: descriptor.name,
                settings: resolved.settings,
                expectedGeneration: expectedGeneration
            )
        }
    }

    func waitForOpenFileRestoreIfNeeded() async {
        await restoreOpenFileTask?.value
    }

    private func finishApplyingRestoredSettings(
        token: String,
        expectedFileName: String,
        settings: OpusOpenFileSettings?,
        expectedGeneration: Int
    ) async {
        do {
            try await waitUntilEngineReady()
        } catch {
            return
        }

        for _ in 0..<4_800 {
            if Task.isCancelled
                || externalOpenGeneration != expectedGeneration
                || activePersistedImportToken != token {
                return
            }
            let phase = controlStore.state.phase
            let loadedName = controlStore.state.document.name
            if phase == "ready" && !controlStore.state.busy && (loadedName.isEmpty || loadedName == expectedFileName) {
                break
            }
            if phase == "error" || controlStore.state.statusKind == "error" {
                clearPersistedOpenFile()
                _ = await controlStore.invoke("input.reset")
                controlStore.clearNativeStatus()
                return
            }
            try? await Task.sleep(nanoseconds: 25_000_000)
        }

        guard !Task.isCancelled,
              externalOpenGeneration == expectedGeneration,
              activePersistedImportToken == token,
              controlStore.state.phase == "ready" else {
            return
        }

        if !didCaptureMetadataBaselineForActiveToken {
            initialMetadataBaseline = Self.extractMetadataValues(from: controlStore.state)
            didCaptureMetadataBaselineForActiveToken = true
        }

        if let settings {
            await applyRestoredSettingsToEngine(
                settings,
                token: token,
                expectedGeneration: expectedGeneration
            )
        }

        guard !Task.isCancelled,
              externalOpenGeneration == expectedGeneration,
              activePersistedImportToken == token else {
            return
        }

        pendingRestoredSettings = nil
        if controlStore.state.phase == "ready" {
            let synced = OpusOpenFileSettings.capture(
                from: controlStore.state,
                initialMetadataBaseline: initialMetadataBaseline
            )
            openFileStore?.updateSettings(synced)
        }
    }

    private func applyRestoredSettingsToEngine(
        _ settings: OpusOpenFileSettings,
        token: String,
        expectedGeneration: Int
    ) async {
        func isStillCurrent() -> Bool {
            !Task.isCancelled
                && externalOpenGeneration == expectedGeneration
                && activePersistedImportToken == token
                && controlStore.state.phase == "ready"
        }
        guard isStillCurrent() else { return }

        if let track = settings.inputTrack,
           !track.isEmpty,
           let trackCtrl = controlStore.control("input.track"),
           trackCtrl.isEnabled,
           controlStore.options(for: trackCtrl).contains(where: { $0.id == track && $0.isEnabled }),
           controlStore.stringValue(for: "input.track") != track {
            _ = await controlStore.invoke("input.track", value: .string(track))
            for _ in 0..<400 {
                if !isStillCurrent() { return }
                if !controlStore.state.busy && controlStore.state.phase == "ready" { break }
                try? await Task.sleep(nanoseconds: 25_000_000)
            }
        }
        guard isStillCurrent() else { return }

        if !controlStore.boolValue(for: "output.convert") {
            _ = await controlStore.invoke("output.convert", value: .bool(true))
            guard isStillCurrent() else { return }
        }

        if let format = settings.format,
           !format.isEmpty,
           let formatCtrl = controlStore.control("format"),
           formatCtrl.isEnabled,
           controlStore.options(for: formatCtrl).contains(where: { $0.id == format && $0.isEnabled }),
           controlStore.stringValue(for: "format") != format {
            _ = await controlStore.invoke("format", value: .string(format))
            guard isStillCurrent() else { return }
        }

        if let bitrate = settings.bitrate,
           !bitrate.isEmpty,
           let bitrateCtrl = controlStore.control("bitrate"),
           bitrateCtrl.isEnabled,
           controlStore.options(for: bitrateCtrl).contains(where: { $0.id == bitrate && $0.isEnabled }),
           controlStore.stringValue(for: "bitrate") != bitrate {
            _ = await controlStore.invoke("bitrate", value: .string(bitrate))
            guard isStillCurrent() else { return }
        }

        if let channels = settings.channels,
           !channels.isEmpty,
           let channelsCtrl = controlStore.control("channels"),
           channelsCtrl.isEnabled,
           controlStore.options(for: channelsCtrl).contains(where: { $0.id == channels && $0.isEnabled }),
           controlStore.stringValue(for: "channels") != channels {
            _ = await controlStore.invoke("channels", value: .string(channels))
            guard isStillCurrent() else { return }
        }

        if settings.outputConvert == false,
           controlStore.boolValue(for: "output.convert") != false {
            _ = await controlStore.invoke("output.convert", value: .bool(false))
            guard isStillCurrent() else { return }
        }

        if let trimStep = settings.trimStep,
           !trimStep.isEmpty,
           let stepDesc = controlStore.control("trim.step"),
           controlStore.stringValue(for: "trim.step") != trimStep {
            let validIds = Set(controlStore.options(for: stepDesc).map(\.id))
            if validIds.isEmpty || validIds.contains(trimStep) {
                let reply = await controlStore.invoke("trim.step", value: .string(trimStep))
                if !reply.ok || controlStore.stringValue(for: "trim.step") != trimStep {
                    for _ in 0..<max(1, validIds.count) {
                        if !isStillCurrent() || controlStore.stringValue(for: "trim.step") == trimStep { break }
                        _ = await controlStore.invoke("trim.step", value: .string("next"))
                    }
                }
            }
            guard isStillCurrent() else { return }
        }

        let duration = controlStore.control("trim.end")?.max ?? controlStore.state.document.duration ?? 0
        if duration > 0, (settings.trimStart != nil || settings.trimEnd != nil) {
            let currentStart = controlStore.doubleValue(for: "trim.start")
            let currentEnd = controlStore.doubleValue(for: "trim.end")
            let clampedStart = min(max(0, settings.trimStart ?? currentStart), duration)
            let clampedEnd = min(max(0, settings.trimEnd ?? currentEnd), duration)

            if clampedEnd > clampedStart + 0.0005 {
                let needsStart = abs(clampedStart - currentStart) > 0.0005
                let needsEnd = abs(clampedEnd - currentEnd) > 0.0005
                if needsStart || needsEnd {
                    bridge.suppressPreviewAudio = true
                    if clampedStart >= currentEnd && clampedEnd > currentStart {
                        if needsEnd {
                            _ = await controlStore.invoke("trim.end", value: .number(clampedEnd))
                        }
                        if isStillCurrent() && needsStart {
                            _ = await controlStore.invoke("trim.start", value: .number(clampedStart))
                        }
                    } else {
                        if needsStart {
                            _ = await controlStore.invoke("trim.start", value: .number(clampedStart))
                        }
                        if isStillCurrent(), abs(clampedEnd - controlStore.doubleValue(for: "trim.end")) > 0.0005 {
                            _ = await controlStore.invoke("trim.end", value: .number(clampedEnd))
                        }
                    }
                    if isStillCurrent() {
                        _ = await controlStore.invoke("trim.position", value: .number(clampedStart))
                        _ = await controlStore.invoke("trim.play", value: .bool(false))
                    }
                    bridge.suppressPreviewAudio = false
                }
            }
            guard isStillCurrent() else {
                bridge.suppressPreviewAudio = false
                return
            }
        }

        for key in settings.editedMetadata.keys.sorted() {
            guard isStillCurrent() else { return }
            if let value = settings.editedMetadata[key],
               controlStore.control(key) != nil,
               controlStore.stringValue(for: key) != value {
                _ = await controlStore.invoke(key, value: .string(value))
            }
        }
    }

    /// Acquires security scope on the exact picker-granted URL, materializes cloud placeholders off the main actor
    /// under a generation guard, and resets a finished Done screen only after the replacement file validates.
    func openPickedExternalFileURL(_ grantedURL: URL, alreadySecurityScoped: Bool = false) {
        let scope = securityScope
        let scoped = alreadySecurityScoped || scope.startAccess(grantedURL)
        externalOpenTask?.cancel()
        externalOpenGeneration += 1
        let expectedGeneration = externalOpenGeneration
        let logicalName = OpusSharedContainer.resolvedCloudPlaceholderURL(grantedURL).lastPathComponent

        externalOpenTask = Task { @MainActor [weak self] in
            let prepared: Result<OpusSharedContainer.CoordinatedOpenMedia, Error> = await Task.detached(priority: .userInitiated) {
                do {
                    if Task.isCancelled { throw CancellationError() }
                    let opened = try OpusSharedContainer.openCoordinatedReadableMedia(
                        grantedURL,
                        preferredName: logicalName,
                        typeIdentifier: nil
                    )
                    if Task.isCancelled {
                        Darwin.close(opened.fileDescriptor)
                        throw CancellationError()
                    }
                    return .success(opened)
                } catch {
                    return .failure(error)
                }
            }.value

            guard let self else {
                if case .success(let opened) = prepared { Darwin.close(opened.fileDescriptor) }
                if scoped { scope.stopAccess(grantedURL) }
                return
            }
            guard !Task.isCancelled, self.externalOpenGeneration == expectedGeneration else {
                if case .success(let opened) = prepared { Darwin.close(opened.fileDescriptor) }
                if scoped { scope.stopAccess(grantedURL) }
                return
            }

            switch prepared {
            case .failure(let error):
                if scoped { scope.stopAccess(grantedURL) }
                self.reportFileIntakeError(error)
            case .success(let opened):
                await self.prepareForExplicitFileReplacementIfNeeded()
                guard !Task.isCancelled, self.externalOpenGeneration == expectedGeneration else {
                    Darwin.close(opened.fileDescriptor)
                    if scoped { scope.stopAccess(grantedURL) }
                    return
                }
                _ = try? self.importExternalFileURL(
                    opened.readableURL,
                    preferredName: logicalName,
                    securityScoped: false,
                    alreadySecurityScoped: scoped,
                    securityScopeURL: grantedURL,
                    deleteWhenReleased: false,
                    preopenedDescriptor: opened.fileDescriptor
                )
            }
        }
    }

    private func promoteQueuedWaveformIfNeeded() {
        guard let queued = queuedWaveformSource else { return }
        queuedWaveformSource = nil
        startWaveformExtraction(token: queued.token, url: queued.url, securityScoped: queued.securityScoped)
    }

    /// Resets a completed Done screen before opening an explicitly chosen file (Files, Photos, or iPad Drop)
    /// so the newly chosen file opens right away instead of queuing behind the finished result.
    private func prepareForExplicitFileReplacementIfNeeded() async {
        if OpusIntakeRules.resetsCompletedOutputBeforeExplicitOpen(
            isPageReady: controlStore.isPageReady,
            phase: controlStore.state.phase,
            isBusy: controlStore.isBusy
        ) {
            _ = await controlStore.invoke("input.reset")
        }
    }

    private func startWaveformExtraction(token: String, url: URL, securityScoped: Bool) {
        waveformTask?.cancel()
        activeWaveformToken = token
        waveformGeneration += 1
        let expectedGeneration = waveformGeneration
        controlStore.clearWaveformPeaks()
        let store = fileStore
        waveformTask = Task { @MainActor [weak self] in
            let peaks = await OpusWaveformExtractor.extractPeaks(
                token: token,
                fileStore: store,
                fileURL: url,
                securityScoped: securityScoped
            )
            guard let self, !Task.isCancelled, self.waveformGeneration == expectedGeneration else { return }
            self.activeWaveformToken = nil
            self.controlStore.setWaveformPeaks(peaks)
        }
    }

    private func reportIntakeMessage(_ message: String) {
        controlStore.publishNativeStatus(message, isError: true)
        bridge.sendEventToPage(name: "fileerror", detail: ["message": message])
    }

    func reportFileIntakeError(_ error: Error) {
        guard let message = OpusIntakeRules.intakeErrorMessage(for: error) else { return }
        reportIntakeMessage(message)
    }

    /// Queues or drains pending Share Extension batches. Batches remain untouched on disk until `controlStore.isPageReady`
    /// becomes true, so closing the app before the engine opens never loses a shared file, and batch/item deduplication
    /// guarantees each shared file reaches the main app at most once.
    func consumePendingSharedBatches(batchId: String? = nil) {
        if let batchId, !batchId.isEmpty {
            if !consumedBatchIds.contains(batchId) && !pendingSpecificBatchIds.contains(batchId) {
                pendingSpecificBatchIds.append(batchId)
            }
        } else {
            pendingSharedBatchScan = true
        }
        flushPendingSharedBatchesIfReady()
    }

    private func flushPendingSharedBatchesIfReady() {
        guard controlStore.isPageReady else { return }
        guard !isRestoreResolutionInFlight else { return }
        guard pendingSharedBatchScan || !pendingSpecificBatchIds.isEmpty else { return }

        if !didRecoverInterruptedClaims {
            didRecoverInterruptedClaims = true
            OpusSharedContainer.recoverInterruptedClaims(overrideRoot: sharedInboxRootOverride)
        }

        let specificIds = pendingSpecificBatchIds
        let scanAll = pendingSharedBatchScan
        pendingSpecificBatchIds.removeAll()
        pendingSharedBatchScan = false

        for targetBatchId in specificIds where !consumedBatchIds.contains(targetBatchId) {
            drainSharedContainer(batchId: targetBatchId)
        }
        if scanAll {
            drainSharedContainer(batchId: nil)
        }
    }

    private func drainSharedContainer(batchId: String?) {
        var primaryDescriptor: OpusImportedFileDescriptor?
        var primaryURL: URL?
        var extraIgnoredCount = 0

        OpusSharedContainer.receivePendingBatches(batchId: batchId, overrideRoot: sharedInboxRootOverride) { entry, manifest in
            if consumedBatchIds.contains(manifest.batchId) || consumedItemIds.contains(entry.item.id) {
                try? FileManager.default.removeItem(at: entry.url)
                return
            }

            if primaryDescriptor != nil {
                consumedBatchIds.insert(manifest.batchId)
                consumedItemIds.insert(entry.item.id)
                extraIgnoredCount += 1 + max(0, manifest.ignoredCount)
                try? FileManager.default.removeItem(at: entry.url)
                return
            }

            let inferredUTType = UTType(mimeType: entry.item.mimeType)?.identifier
            do {
                try OpusSharedContainer.validateSupportedMedia(
                    url: entry.url,
                    preferredName: entry.item.originalName,
                    typeIdentifier: inferredUTType
                )
            } catch {
                consumedBatchIds.insert(manifest.batchId)
                consumedItemIds.insert(entry.item.id)
                try? FileManager.default.removeItem(at: entry.url)
                reportFileIntakeError(error)
                return
            }

            controlStore.clearNativeStatus()
            let descriptor = try fileStore.registerImport(
                url: entry.url,
                preferredName: entry.item.originalName,
                mimeType: entry.item.mimeType,
                origin: schemeHandler.origin,
                securityScoped: false,
                deleteWhenReleased: true,
                ignoredCount: manifest.ignoredCount
            )
            consumedBatchIds.insert(manifest.batchId)
            consumedItemIds.insert(entry.item.id)
            importedSharedItemIds.append(entry.item.id)
            primaryDescriptor = descriptor
            primaryURL = entry.url
        }

        if var descriptor = primaryDescriptor, let url = primaryURL {
            descriptor.ignored += extraIgnoredCount
            descriptor.queueIfOpen = true
            let willQueueBehindActiveMedia = OpusIntakeRules.queuesWaveformBehindActiveMedia(
                isPageReady: controlStore.isPageReady,
                phase: controlStore.state.phase,
                isBusy: controlStore.isBusy,
                fromSharedInbox: true
            )
            if !willQueueBehindActiveMedia {
                queuedPersistedCandidate = nil
                clearPersistedOpenFile()
            }
            bridge.enqueueImportedFiles([descriptor])
            if willQueueBehindActiveMedia {
                queuedWaveformSource = (token: descriptor.token, url: url, securityScoped: false)
            } else {
                queuedWaveformSource = nil
                startWaveformExtraction(token: descriptor.token, url: url, securityScoped: false)
            }
        }
    }

    /// Waits briefly when a transient context menu, popover, or sheet is mid-dismissal so an immediate
    /// Choose Audio, Cover Artwork, Save, or Share tap presents cleanly instead of being dropped.
    func resolveAvailablePresenter() async -> UIViewController? {
        guard let root = presentingController else { return nil }
        for tick in 0..<25 {
            guard let presented = root.presentedViewController else {
                return root
            }
            if !presented.isBeingDismissed {
                let hasOwnPersistentModal = activeDocumentDelegate != nil || activePhotosDelegate != nil || activeExportGate != nil
                if hasOwnPersistentModal || tick >= 8 {
                    return nil
                }
            }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        return root.presentedViewController == nil ? root : nil
    }

    private func presentInputPicker(source: String) async throws {
        guard let host = await resolveAvailablePresenter() else { return }
        switch source {
        case "photos":
            var config = PHPickerConfiguration()
            config.filter = .videos
            config.selectionLimit = 1
            // Request `.current` so Photos streams the original movie container directly without transcoding video frames.
            config.preferredAssetRepresentationMode = .current

            let picker = PHPickerViewController(configuration: config)
            let delegate = PhotosVideoContinuationDelegate { [weak self] result in
                self?.activePhotosDelegate = nil
                guard let self, let itemProvider = result?.itemProvider else { return }
                self.startPhotosVideoImport(itemProvider)
            }
            activePhotosDelegate = delegate
            picker.delegate = delegate
            picker.presentationController?.delegate = delegate
            host.present(picker, animated: true)

        case "artwork.photos":
            var config = PHPickerConfiguration()
            config.filter = .images
            config.selectionLimit = 1
            config.preferredAssetRepresentationMode = .current

            let picker = PHPickerViewController(configuration: config)
            let delegate = PhotosVideoContinuationDelegate { [weak self] result in
                self?.activePhotosDelegate = nil
                guard let self, let itemProvider = result?.itemProvider else { return }
                Task { @MainActor in
                    await self.importArtworkFromPhotosProvider(itemProvider)
                }
            }
            activePhotosDelegate = delegate
            picker.delegate = delegate
            picker.presentationController?.delegate = delegate
            host.present(picker, animated: true)

        case "artwork":
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.image], asCopy: true)
            picker.allowsMultipleSelection = false
            let delegate = DocumentPickerContinuationDelegate { [weak self] urls in
                self?.activeDocumentDelegate = nil
                guard let self, let first = urls.first else { return }
                Task { @MainActor in
                    let payload = await Task.detached(priority: .userInitiated) {
                        Self.prepareArtworkPayload(from: first)
                    }.value
                    guard let payload else {
                        self.controlStore.publishNativeStatus(OpusIntakeRules.artworkErrorMessage(fromPhotos: false), isError: true)
                        return
                    }
                    self.bridge.sendArtworkToPage(data: payload.data, fileName: payload.fileName, mimeType: payload.mimeType)
                }
            }
            activeDocumentDelegate = delegate
            picker.delegate = delegate
            picker.presentationController?.delegate = delegate
            host.present(picker, animated: true)

        default:
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: OpusSharedContainer.pickerContentTypes, asCopy: false)
            picker.allowsMultipleSelection = false
            let delegate = DocumentPickerContinuationDelegate { [weak self] urls in
                self?.activeDocumentDelegate = nil
                guard let self, let first = urls.first else { return }
                let scoped = self.securityScope.startAccess(first)
                self.openPickedExternalFileURL(first, alreadySecurityScoped: scoped)
            }
            activeDocumentDelegate = delegate
            picker.delegate = delegate
            picker.presentationController?.delegate = delegate
            host.present(picker, animated: true)
        }
    }

    nonisolated static let maxArtworkBytes: Int64 = 20 * 1024 * 1024
    nonisolated static let maxArtworkSide: Int = 16_384
    nonisolated static let maxArtworkPixels: Int64 = 16_777_216
    nonisolated static let downsampledArtworkMaxSide: Int = 3_000

    /// Prepares cover artwork without decoding full-resolution camera bitmaps into memory.
    /// Web-compatible PNG, JPEG, and WebP files within the engine's 16 MP and 20 MB limits pass through untouched,
    /// while 48 MP camera photos, oversized images, and HEIC/TIFF/GIF sources downsample via ImageIO thumbnailing.
    nonisolated static func prepareArtworkPayload(from url: URL) -> (data: Data, fileName: String, mimeType: String)? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }

        guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
              let fileType = attrs[.type] as? FileAttributeType,
              fileType == .typeRegular,
              let sizeNumber = attrs[.size] as? NSNumber else {
            return nil
        }
        let byteCount = sizeNumber.int64Value
        guard byteCount > 0 else { return nil }

        guard let handle = try? FileHandle(forReadingFrom: url) else { return nil }
        let headerData = (try? handle.read(upToCount: 12)) ?? Data()
        try? handle.close()
        let header = [UInt8](headerData)

        let pngSig: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        let jpegSig: [UInt8] = [0xFF, 0xD8, 0xFF]
        let riffSig: [UInt8] = [0x52, 0x49, 0x46, 0x46]
        let webpSig: [UInt8] = [0x57, 0x45, 0x42, 0x50]

        let directMime: String?
        if header.starts(with: pngSig) {
            directMime = "image/png"
        } else if header.starts(with: jpegSig) {
            directMime = "image/jpeg"
        } else if header.count >= 12, header.starts(with: riffSig), Array(header[8..<12]) == webpSig {
            directMime = "image/webp"
        } else {
            directMime = nil
        }

        let sourceOptions: [CFString: Any] = [kCGImageSourceShouldCache: false]
        let imageSource = CGImageSourceCreateWithURL(url as CFURL, sourceOptions as CFDictionary)
        var pixelWidth = 0
        var pixelHeight = 0
        var hasAlpha = false
        if let imageSource,
           let props = CGImageSourceCopyPropertiesAtIndex(imageSource, 0, sourceOptions as CFDictionary) as? [CFString: Any] {
            pixelWidth = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
            pixelHeight = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
            hasAlpha = (props[kCGImagePropertyHasAlpha] as? Bool) ?? false
        }
        let exceedsPixelLimit = pixelWidth > maxArtworkSide
            || pixelHeight > maxArtworkSide
            || (Int64(pixelWidth) * Int64(pixelHeight)) > maxArtworkPixels

        if let directMime, byteCount <= maxArtworkBytes, !exceedsPixelLimit {
            guard let data = try? Data(contentsOf: url, options: [.mappedIfSafe]) else { return nil }
            return (data, url.lastPathComponent, directMime)
        }

        guard let imageSource else { return nil }
        let thumbOptions: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: downsampledArtworkMaxSide,
        ]
        return autoreleasepool {
            guard let thumbnail = CGImageSourceCreateThumbnailAtIndex(imageSource, 0, thumbOptions as CFDictionary) else {
                return nil
            }
            let srgbImage = normalizeThumbnailToSRGB(thumbnail, hasAlpha: hasAlpha)

            let stem = url.deletingPathExtension().lastPathComponent
            let safeStem = stem.isEmpty ? "Cover" : stem

            if hasAlpha,
               let pngData = encodeCGImage(srgbImage, type: UTType.png.identifier as CFString, quality: nil),
               Int64(pngData.count) <= maxArtworkBytes {
                return (pngData, "\(safeStem).png", "image/png")
            }
            if let jpegData = encodeCGImage(srgbImage, type: UTType.jpeg.identifier as CFString, quality: 0.88),
               Int64(jpegData.count) <= maxArtworkBytes {
                return (jpegData, "\(safeStem).jpg", "image/jpeg")
            }
            return nil
        }
    }

    private nonisolated static func normalizeThumbnailToSRGB(_ image: CGImage, hasAlpha: Bool) -> CGImage {
        guard let srgb = CGColorSpace(name: CGColorSpace.sRGB) else { return image }
        let width = image.width
        let height = image.height
        guard width > 0, height > 0 else { return image }
        let bitmapInfo = hasAlpha
            ? CGImageAlphaInfo.premultipliedLast.rawValue
            : CGImageAlphaInfo.noneSkipLast.rawValue
        guard let context = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: 0,
            space: srgb,
            bitmapInfo: bitmapInfo
        ) else {
            return image
        }
        context.interpolationQuality = .high
        context.draw(image, in: CGRect(x: 0, y: 0, width: width, height: height))
        return context.makeImage() ?? image
    }

    private nonisolated static func encodeCGImage(_ image: CGImage, type: CFString, quality: Double?) -> Data? {
        let mutableData = NSMutableData()
        guard let destination = CGImageDestinationCreateWithData(mutableData, type, 1, nil) else {
            return nil
        }
        var props: [CFString: Any] = [:]
        if let quality {
            props[kCGImageDestinationLossyCompressionQuality] = quality
        }
        CGImageDestinationAddImage(destination, image, props.isEmpty ? nil : (props as CFDictionary))
        guard CGImageDestinationFinalize(destination) else { return nil }
        return mutableData as Data
    }

    private nonisolated static func stageItemProvider(
        _ provider: NSItemProvider,
        typeIdentifier: String,
        stagingRoot: URL
    ) async throws -> OpusSharedInboxItem {
        try await OpusSharedContainer.stageFromItemProvider(
            provider,
            typeIdentifier: typeIdentifier,
            overrideRoot: stagingRoot
        )
    }

    private func importStagedProviderItem(
        _ stagedItem: OpusSharedInboxItem,
        stagingRoot: URL,
        expectedGeneration: Int,
        ignoredCount: Int = 0
    ) async throws {
        await prepareForExplicitFileReplacementIfNeeded()
        guard !Task.isCancelled, externalOpenGeneration == expectedGeneration else {
            OpusSharedContainer.removeStagedItem(stagedItem, overrideRoot: stagingRoot)
            throw CancellationError()
        }
        let stagedURL = stagingRoot.appendingPathComponent(stagedItem.relativePath, isDirectory: false)
        do {
            try importExternalFileURL(
                stagedURL,
                preferredName: stagedItem.originalName,
                securityScoped: false,
                deleteWhenReleased: true,
                ignoredCount: ignoredCount
            )
        } catch {
            OpusSharedContainer.removeStagedItem(stagedItem, overrideRoot: stagingRoot)
            throw error
        }
    }

    private func importArtworkFromPhotosProvider(_ provider: NSItemProvider) async {
        let imageType = UTType.image.identifier
        guard provider.hasItemConformingToTypeIdentifier(imageType) else {
            controlStore.publishNativeStatus(OpusIntakeRules.artworkErrorMessage(fromPhotos: true), isError: true)
            return
        }
        let suggested = provider.suggestedName
        let token = OpusCancellationToken()
        nonisolated(unsafe) let itemProvider = provider

        do {
            let payload: (data: Data, fileName: String, mimeType: String) = try await withTaskCancellationHandler {
                try await withCheckedThrowingContinuation { continuation in
                    let progress = itemProvider.loadFileRepresentation(forTypeIdentifier: imageType) { tempURL, error in
                        if token.isCanceled {
                            continuation.resume(throwing: CancellationError())
                            return
                        }
                        if let error {
                            continuation.resume(throwing: error)
                            return
                        }
                        guard let tempURL,
                              let prepared = Self.prepareArtworkPayload(from: tempURL) else {
                            continuation.resume(throwing: OpusFileStoreError.readFailed)
                            return
                        }
                        let finalName = OpusIntakeRules.resolvedArtworkFileName(
                            suggestedName: suggested,
                            preparedFileName: prepared.fileName
                        )
                        continuation.resume(returning: (prepared.data, finalName, prepared.mimeType))
                    }
                    token.attach(progress)
                }
            } onCancel: {
                token.cancel()
            }
            bridge.sendArtworkToPage(data: payload.data, fileName: payload.fileName, mimeType: payload.mimeType)
        } catch {
            guard !OpusIntakeRules.isCancellation(error) else { return }
            controlStore.publishNativeStatus(OpusIntakeRules.artworkErrorMessage(fromPhotos: true), isError: true)
        }
    }

    func startPhotosVideoImport(_ provider: NSItemProvider) {
        guard let movieType = OpusSharedContainer.preferredMovieTypeIdentifier(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            hasConformingType: { provider.hasItemConformingToTypeIdentifier($0) }
        ) else {
            reportIntakeMessage(OpusIntakeRules.photosVideoErrorMessage())
            return
        }
        restoreOpenFileTask?.cancel()
        restoreOpenFileTask = nil
        isRestoreResolutionInFlight = false
        externalOpenTask?.cancel()
        externalOpenGeneration += 1
        isExternalOpenInFlight = true
        let expectedGeneration = externalOpenGeneration
        let stagingRoot = fileStore.workspaceURL
        nonisolated(unsafe) let itemProvider = provider

        externalOpenTask = Task { @MainActor [weak self] in
            defer {
                if let self, self.externalOpenGeneration == expectedGeneration {
                    self.isExternalOpenInFlight = false
                }
            }
            do {
                let stagedItem = try await Self.stageItemProvider(
                    itemProvider,
                    typeIdentifier: movieType,
                    stagingRoot: stagingRoot
                )
                guard let self, !Task.isCancelled, self.externalOpenGeneration == expectedGeneration else {
                    OpusSharedContainer.removeStagedItem(stagedItem, overrideRoot: stagingRoot)
                    return
                }
                try await self.importStagedProviderItem(
                    stagedItem,
                    stagingRoot: stagingRoot,
                    expectedGeneration: expectedGeneration
                )
            } catch {
                guard let self,
                      !Task.isCancelled,
                      self.externalOpenGeneration == expectedGeneration,
                      !OpusIntakeRules.isCancellation(error) else { return }
                self.reportIntakeMessage(OpusIntakeRules.photosVideoErrorMessage(for: error))
            }
        }
    }

    func importDroppedItemProvider(_ provider: NSItemProvider, ignoredCount: Int = 0) {
        let disposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
            suggestedName: provider.suggestedName
        )
        switch disposition {
        case .protected(let protectedName):
            reportFileIntakeError(OpusSharedContainerError.protectedMedia(protectedName))
        case .unsupported(let rejectedName):
            reportFileIntakeError(OpusSharedContainerError.unsupportedFile(rejectedName))
        case .supported(let typeIdentifier):
            restoreOpenFileTask?.cancel()
            restoreOpenFileTask = nil
            isRestoreResolutionInFlight = false
            externalOpenTask?.cancel()
            externalOpenGeneration += 1
            isExternalOpenInFlight = true
            let expectedGeneration = externalOpenGeneration
            let stagingRoot = fileStore.workspaceURL
            nonisolated(unsafe) let itemProvider = provider

            externalOpenTask = Task { @MainActor [weak self] in
                defer {
                    if let self, self.externalOpenGeneration == expectedGeneration {
                        self.isExternalOpenInFlight = false
                    }
                }
                do {
                    let stagedItem = try await Self.stageItemProvider(
                        itemProvider,
                        typeIdentifier: typeIdentifier,
                        stagingRoot: stagingRoot
                    )
                    guard let self, !Task.isCancelled, self.externalOpenGeneration == expectedGeneration else {
                        OpusSharedContainer.removeStagedItem(stagedItem, overrideRoot: stagingRoot)
                        return
                    }
                    try await self.importStagedProviderItem(
                        stagedItem,
                        stagingRoot: stagingRoot,
                        expectedGeneration: expectedGeneration,
                        ignoredCount: ignoredCount
                    )
                } catch {
                    guard let self,
                          !Task.isCancelled,
                          self.externalOpenGeneration == expectedGeneration,
                          !OpusIntakeRules.isCancellation(error) else { return }
                    self.reportFileIntakeError(error)
                }
            }
        }
    }

    // MARK: - Export to Files or Share Sheet

    static func configureSharePopover(
        _ popover: UIPopoverPresentationController,
        hostView: UIView,
        anchorView: UIView?
    ) {
        if let anchorView,
           anchorView.window != nil,
           anchorView.bounds.width > 0,
           anchorView.bounds.height > 0,
           anchorView.isDescendant(of: hostView) {
            popover.sourceView = anchorView
            popover.sourceRect = anchorView.bounds
            popover.permittedArrowDirections = .any
        } else {
            popover.sourceView = hostView
            let safeBounds = hostView.bounds.inset(by: hostView.safeAreaInsets)
            let spanWidth = max(1, safeBounds.width)
            let spanHeight = max(1, safeBounds.height)
            let anchorX = safeBounds.minX + spanWidth * 0.28
            let anchorY = safeBounds.minY + min(spanHeight * 0.35, 220)
            popover.sourceRect = CGRect(x: anchorX, y: anchorY, width: 1, height: 1)
            popover.permittedArrowDirections = .any
        }
    }

    private func presentExportFlow(token: String, name: String, mime: String, intent: String) async throws -> Bool {
        guard await resolveAvailablePresenter() != nil else { return false }
        let store = fileStore
        let namedURL = try await Task.detached(priority: .userInitiated) {
            try store.prepareNamedExportURL(token: token, preferredName: name)
        }.value

        guard let host = await resolveAvailablePresenter() else {
            store.cleanUpExportSlot(token: token)
            return false
        }

        if intent == "share" {
            let anchor = controlStore.shareAnchorView
            return await withCheckedContinuation { continuation in
                let activity = UIActivityViewController(activityItems: [namedURL], applicationActivities: nil)
                let gate = ExportModalContinuationGate(continuation: continuation) { [weak self] completed in
                    self?.activeExportGate = nil
                    // Keep the zero-cost APFS hard-link alive after completed Share so background AirDrop and async
                    // share extensions finish reading namedURL; releaseOutput / releaseAll cleans Exports/<token>.
                    if !completed {
                        Task.detached(priority: .utility) {
                            store.cleanUpExportSlot(token: token)
                        }
                    }
                }
                activeExportGate = gate
                if let popover = activity.popoverPresentationController {
                    Self.configureSharePopover(popover, hostView: host.view, anchorView: anchor)
                    popover.delegate = gate
                }
                activity.presentationController?.delegate = gate
                activity.completionWithItemsHandler = { _, completed, _, _ in
                    if Thread.isMainThread {
                        MainActor.assumeIsolated {
                            gate.complete(completed)
                        }
                    } else {
                        Task { @MainActor in
                            gate.complete(completed)
                        }
                    }
                }
                host.present(activity, animated: true)
            }
        }

        return await withCheckedContinuation { continuation in
            let exporter = UIDocumentPickerViewController(forExporting: [namedURL], asCopy: true)
            let delegate = DocumentPickerContinuationDelegate { [weak self] urls in
                self?.activeDocumentDelegate = nil
                if urls.isEmpty {
                    Task.detached(priority: .utility) {
                        store.cleanUpExportSlot(token: token)
                    }
                }
                continuation.resume(returning: !urls.isEmpty)
            }
            activeDocumentDelegate = delegate
            exporter.delegate = delegate
            exporter.presentationController?.delegate = delegate
            host.present(exporter, animated: true)
        }
    }

    // MARK: - Shortcut / App Intents Conversion Runner

    nonisolated static func defaultShortcutOutputsDirectory() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("OpusShortcutOutputs", isDirectory: true)
    }

    @discardableResult
    nonisolated static func sweepStaleShortcutOutputs(
        in directory: URL = OpusSessionController.defaultShortcutOutputsDirectory(),
        minimumAgeSeconds: TimeInterval = 3600
    ) -> Int {
        guard let entries = try? FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) else {
            return 0
        }
        let now = Date()
        var removed = 0
        for entry in entries {
            if minimumAgeSeconds > 0,
               let attrs = try? FileManager.default.attributesOfItem(atPath: entry.path),
               let modified = attrs[.modificationDate] as? Date,
               now.timeIntervalSince(modified) < minimumAgeSeconds {
                continue
            }
            if (try? FileManager.default.removeItem(at: entry)) != nil {
                removed += 1
            }
        }
        return removed
    }

    /// The Shortcuts action: streams file-backed IntentFile inputs directly on disk and returns a file-backed IntentFile
    /// so multi-gigabyte video and multi-hour audio Shortcuts never load whole files into heap memory.
    func runShortcutConversion(
        inputFile: IntentFile,
        format: String,
        speech: Bool,
        channels: String?
    ) async throws -> IntentFile {
        _ = Self.sweepStaleShortcutOutputs()
        if let sourceURL = inputFile.fileURL, sourceURL.isFileURL {
            let converted = try await runConversionToFile(
                sourceURL: sourceURL,
                deleteSourceWhenDone: false,
                filename: inputFile.filename,
                format: format,
                speech: speech,
                channels: channels
            )
            return IntentFile(fileURL: converted.fileURL, filename: converted.name, type: converted.type)
        }
        let tempInputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("intent-\(UUID().uuidString)-\(OpusSharedContainer.sanitizeFileName(inputFile.filename))")
        try inputFile.data.write(to: tempInputURL, options: .atomic)
        let converted = try await runConversionToFile(
            sourceURL: tempInputURL,
            deleteSourceWhenDone: true,
            filename: inputFile.filename,
            format: format,
            speech: speech,
            channels: channels
        )
        return IntentFile(fileURL: converted.fileURL, filename: converted.name, type: converted.type)
    }

    #if DEBUG
    /// Tests turn this on to print each step of a conversion.
    static var traceConversionForTesting = false
    #endif
    private func trace(_ step: String) {
        #if DEBUG
        if Self.traceConversionForTesting {
            print("OPUS_RUN \(step) phase=\(controlStore.state.phase) busy=\(controlStore.state.busy)")
        }
        #endif
    }

    /// The conversion itself, on plain bytes, so it runs the same with or without an App Intents context.
    /// With `copy` the Convert switch is off: the page trims or writes tags in the source codec without re-encoding.
    func runConversion(
        inputData: Data,
        filename: String,
        format: String,
        speech: Bool,
        channels: String?,
        copy: Bool = false,
        trimStart: Double? = nil,
        trimEnd: Double? = nil,
        title: String? = nil
    ) async throws -> (data: Data, name: String, type: UTType) {
        let tempInputURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("intent-\(UUID().uuidString)-\(OpusSharedContainer.sanitizeFileName(filename))")
        try inputData.write(to: tempInputURL, options: .atomic)
        let staged = try await runConversionToFile(
            sourceURL: tempInputURL,
            deleteSourceWhenDone: true,
            filename: filename,
            format: format,
            speech: speech,
            channels: channels,
            copy: copy,
            trimStart: trimStart,
            trimEnd: trimEnd,
            title: title
        )
        defer { try? FileManager.default.removeItem(at: staged.fileURL.deletingLastPathComponent()) }
        let outData = try Data(contentsOf: staged.fileURL)
        return (outData, staged.name, staged.type)
    }

    func runConversionToFile(
        sourceURL: URL,
        deleteSourceWhenDone: Bool = false,
        filename: String,
        format: String,
        speech: Bool,
        channels: String?,
        copy: Bool = false,
        trimStart: Double? = nil,
        trimEnd: Double? = nil,
        title: String? = nil,
        outputDirectory: URL = OpusSessionController.defaultShortcutOutputsDirectory()
    ) async throws -> (fileURL: URL, name: String, type: UTType) {
        try await waitUntilEngineReady()
        trace("ready")

        if controlStore.state.phase != "empty" && !controlStore.isBusy {
            _ = await controlStore.invoke("input.reset")
            for _ in 0..<80 {
                if controlStore.state.phase == "empty" { break }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
        }

        var didRegisterImport = false
        defer {
            if deleteSourceWhenDone && !didRegisterImport {
                try? FileManager.default.removeItem(at: sourceURL)
            }
        }

        try importExternalFileURL(
            sourceURL,
            preferredName: OpusSharedContainer.sanitizeFileName(filename),
            securityScoped: !deleteSourceWhenDone,
            deleteWhenReleased: deleteSourceWhenDone,
            extractWaveform: false
        )
        didRegisterImport = true
        trace("imported")

        do {
            for _ in 0..<4_800 {
                if controlStore.state.phase == "ready" && !controlStore.state.busy { break }
                if controlStore.state.statusKind == "error" || controlStore.state.phase == "error" {
                    throw OpusIntentError.conversionFailed(controlStore.state.statusText ?? "")
                }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
            guard controlStore.state.phase == "ready" else {
                throw OpusIntentError.conversionFailed(controlStore.state.statusText ?? "Could not inspect the input file.")
            }

            trace("inspected")
            if let trimStart {
                let startReply = await controlStore.invoke("trim.start", value: .number(trimStart))
                guard startReply.ok else {
                    throw OpusIntentError.conversionFailed(startReply.reason ?? "Invalid trim start time.")
                }
            }
            if let trimEnd {
                let endReply = await controlStore.invoke("trim.end", value: .number(trimEnd))
                guard endReply.ok else {
                    throw OpusIntentError.conversionFailed(endReply.reason ?? "Invalid trim end time.")
                }
            }
            if let title {
                let titleReply = await controlStore.invoke("meta.title", value: .string(title))
                guard titleReply.ok else {
                    throw OpusIntentError.conversionFailed(titleReply.reason ?? "Could not update metadata.")
                }
            }

            if copy {
                let copyReply = await controlStore.invoke("output.convert", value: .bool(false))
                trace("copy ok=\(copyReply.ok)")
                guard copyReply.ok else {
                    throw OpusIntentError.conversionFailed(copyReply.reason ?? "This audio cannot be saved without converting.")
                }
            } else {
                // A Shortcut always re-encodes, even when the Convert switch was left off in the app.
                let convertToggleReply = await controlStore.invoke("output.convert", value: .bool(true))
                guard convertToggleReply.ok else {
                    throw OpusIntentError.conversionFailed(convertToggleReply.reason ?? "Could not turn on audio conversion.")
                }
                let fmtReply = await controlStore.invoke("format", value: .string(format))
                trace("format ok=\(fmtReply.ok)")
                guard fmtReply.ok else {
                    throw OpusIntentError.conversionFailed(fmtReply.reason ?? "Unsupported output format.")
                }

                if format == "opus" && speech {
                    _ = await controlStore.invoke("bitrate", value: .string("speech-32000"))
                }
                if let channels, !channels.isEmpty, !(format == "opus" && speech) {
                    _ = await controlStore.invoke("channels", value: .string(channels))
                }
            }

            audioSessionCoordinator.beginConversion(fileName: filename)
            defer { audioSessionCoordinator.finishConversion() }

            let convertReply = await controlStore.invoke("convert")
            trace("convert ok=\(convertReply.ok) reason=\(convertReply.reason ?? "nil")")
            // Convert answers when it finishes, a packet-copy Save possibly before its output token arrives.
            // Keep polling up to 30 minutes for multi-hour recordings.
            for _ in 0..<72_000 {
                if let disruption = audioSessionCoordinator.consumePendingDisruption() {
                    throw OpusIntentError.conversionFailed(disruption.userMessage)
                }
                let waitingOnPhase = controlStore.state.phase == "converting"
                let waitingOnToken = convertReply.ok && (controlStore.state.document.outputToken ?? "").isEmpty
                    && controlStore.state.phase != "error" && controlStore.state.statusKind != "error"
                if !waitingOnPhase && !waitingOnToken { break }
                try await Task.sleep(nanoseconds: 25_000_000)
            }
            if let disruption = audioSessionCoordinator.consumePendingDisruption() {
                throw OpusIntentError.conversionFailed(disruption.userMessage)
            }
            trace("after convert")
            guard convertReply.ok,
                  let outToken = controlStore.state.document.outputToken,
                  !outToken.isEmpty else {
                throw OpusIntentError.conversionFailed(convertReply.reason ?? (controlStore.effectiveStatusText ?? "Conversion failed."))
            }

            trace("sealing")
            let stagedOutput = try fileStore.stageSealedOutputFile(token: outToken, destinationDirectory: outputDirectory)
            fileStore.releaseOutput(token: outToken)
            if !controlStore.isBusy {
                _ = await controlStore.invoke("input.reset")
            }
            if deleteSourceWhenDone {
                try? FileManager.default.removeItem(at: sourceURL)
            }
            trace("sealed")
            let ext = URL(fileURLWithPath: stagedOutput.name).pathExtension
            let contentType = UTType(mimeType: stagedOutput.mime) ?? UTType(filenameExtension: ext) ?? .audio
            return (stagedOutput.fileURL, stagedOutput.name, contentType)
        } catch {
            _ = fileStore.abortUnsealedOutputs()
            if !controlStore.isBusy {
                _ = await controlStore.invoke("input.reset")
            }
            if deleteSourceWhenDone {
                try? FileManager.default.removeItem(at: sourceURL)
            }
            throw error
        }
    }

    /// Runs a sequence of file conversions so a mid-convert phone call or audio route change fails only
    /// the interrupted file cleanly while preserving completed outputs and continuing the remaining files.
    func runBatchConversions(
        items: [OpusBatchConversionItem],
        format: String,
        speech: Bool = false,
        channels: String? = nil,
        converterOverride: (@MainActor (_ item: OpusBatchConversionItem) async throws -> (data: Data, name: String, type: UTType))? = nil
    ) async -> [OpusBatchConversionResult] {
        var results: [OpusBatchConversionResult] = []
        results.reserveCapacity(items.count)

        for item in items {
            do {
                let output: (data: Data, name: String, type: UTType)
                if let converterOverride {
                    audioSessionCoordinator.beginConversion(fileName: item.filename)
                    defer { audioSessionCoordinator.finishConversion() }
                    output = try await converterOverride(item)
                    if let disruption = audioSessionCoordinator.consumePendingDisruption() {
                        throw OpusIntentError.conversionFailed(disruption.userMessage)
                    }
                } else {
                    output = try await runConversion(
                        inputData: item.data,
                        filename: item.filename,
                        format: format,
                        speech: speech,
                        channels: channels
                    )
                }
                results.append(.succeeded(
                    filename: item.filename,
                    outputName: output.name,
                    outputBytes: output.data.count
                ))
            } catch {
                _ = fileStore.abortUnsealedOutputs()
                results.append(.failed(
                    filename: item.filename,
                    message: error.localizedDescription
                ))
            }
        }

        return results
    }
}

// MARK: - Root UIViewController Combining Hidden Engine WebView + Liquid Glass SwiftUI

@MainActor
final class OpusViewController: UIViewController, UIDropInteractionDelegate {
    let session: OpusSessionController
    private var hostingController: UIHostingController<OpusRootContainerView>?
    private var didRunPostFirstFrameBootstrap = false

    init(session: OpusSessionController) {
        self.session = session
        super.init(nibName: nil, bundle: nil)
        self.session.presentingController = self
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("init(coder:) has not been implemented")
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .systemGroupedBackground
        view.addInteraction(UIDropInteraction(delegate: self))

        if session.nativeMode {
            // Mount the native Liquid Glass SwiftUI hierarchy immediately so the first frame commits
            // with zero WKWebView XPC spawn and zero AVAudioSession IPC blocking launch.
            let rootView = OpusRootContainerView(
                store: session.controlStore,
                appVersion: session.schemeHandler.manifest.marketingVersion,
                mplNoticeText: session.schemeHandler.noticeText(named: "MPL-2.0.txt") ?? "",
                thirdPartyNoticesText: session.schemeHandler.noticeText(named: "THIRD_PARTY_NOTICES.txt") ?? ""
            )
            let host = UIHostingController(rootView: rootView)
            addChild(host)
            host.view.translatesAutoresizingMaskIntoConstraints = false
            host.view.backgroundColor = .clear
            view.addSubview(host.view)
            NSLayoutConstraint.activate([
                host.view.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                host.view.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                host.view.topAnchor.constraint(equalTo: view.topAnchor),
                host.view.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            ])
            host.didMove(toParent: self)
            self.hostingController = host

            if session.isWebViewCreated {
                session.attachHeadlessWebViewIfNeeded()
            }
        } else {
            // Switch-off mode: Opus.html renders directly with zero native chrome interference.
            let webView = session.webView
            webView.translatesAutoresizingMaskIntoConstraints = false
            view.addSubview(webView)
            NSLayoutConstraint.activate([
                webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                webView.topAnchor.constraint(equalTo: view.topAnchor),
                webView.bottomAnchor.constraint(equalTo: view.bottomAnchor),
            ])
            if !session.hasStartedEngineLoad {
                session.startLoadingEnginePageAsync()
            }
        }
    }

    override func didReceiveMemoryWarning() {
        super.didReceiveMemoryWarning()
        session.handleMemoryWarning()
        OpusIntentDispatcher.shared.releaseIdleHeadlessSession()
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        guard session.nativeMode, !didRunPostFirstFrameBootstrap else { return }
        didRunPostFirstFrameBootstrap = true
        DispatchQueue.main.async { [weak self] in
            MainActor.assumeIsolated {
                self?.runPostFirstFrameBootstrap()
            }
        }
    }

    private func runPostFirstFrameBootstrap() {
        if !session.hasStartedEngineLoad {
            session.startLoadingEnginePageAsync()
        }
        #if DEBUG
        let session = self.session
        let env = ProcessInfo.processInfo.environment
        // UI tests only: generate a recording at utility priority so it never competes with app launch or XCTest startup.
        if env["OPUS_SAMPLE_AUDIO"] == "1" {
            let sampleSeconds = max(1, min(300, Int(env["OPUS_SAMPLE_SECONDS"] ?? "") ?? 24))
            let queueShareAfterReady = env["OPUS_SIMULATE_QUEUED_SHARE"] == "1"
            let memoryWarnAfterReady = env["OPUS_SIMULATE_MEMORY_WARNING_AFTER_READY"] == "1"
            let crashWebAfterReady = env["OPUS_SIMULATE_WEB_CRASH_AFTER_READY"] == "1"
            let sampleTask = Task.detached(priority: .utility) {
                OpusSampleAudio.write(seconds: sampleSeconds)
            }
            Task { @MainActor [weak self, session] in
                try? await session.waitUntilEngineReady()
                guard let url = await sampleTask.value else { return }
                try? session.importExternalFileURL(url, preferredName: "Evening Walk.wav", securityScoped: false, deleteWhenReleased: true)
                if queueShareAfterReady || memoryWarnAfterReady || crashWebAfterReady {
                    for _ in 0..<400 {
                        if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
                        try? await Task.sleep(nanoseconds: 25_000_000)
                    }
                    if memoryWarnAfterReady {
                        self?.didReceiveMemoryWarning()
                    }
                    if queueShareAfterReady,
                       let sharedURL = await Task.detached(priority: .utility, operation: { OpusSampleAudio.write(seconds: 4) }).value {
                        defer { try? FileManager.default.removeItem(at: sharedURL) }
                        if let staged = try? OpusSharedContainer.stageFileStreaming(
                            from: sharedURL,
                            preferredName: "Shared Voice Memo.wav",
                            mimeType: "audio/wav",
                            typeIdentifier: UTType.wav.identifier
                        ),
                        let batch = try? OpusSharedContainer.writeBatchManifest(items: [staged], ignoredCount: 0) {
                            session.consumePendingSharedBatches(batchId: batch.batchId)
                        }
                    }
                    if crashWebAfterReady {
                        try? await Task.sleep(nanoseconds: 350_000_000)
                        session.webViewWebContentProcessDidTerminate(session.webView)
                    }
                }
            }
        } else if env["OPUS_SIMULATE_SHARED_BATCH"] == "1" {
            let sharedTask = Task.detached(priority: .utility) {
                OpusSampleAudio.write(seconds: 6)
            }
            Task { @MainActor [session] in
                guard let sharedURL = await sharedTask.value else { return }
                defer { try? FileManager.default.removeItem(at: sharedURL) }
                if let staged = try? OpusSharedContainer.stageFileStreaming(
                    from: sharedURL,
                    preferredName: "Field Note.wav",
                    mimeType: "audio/wav",
                    typeIdentifier: UTType.wav.identifier
                ),
                let batch = try? OpusSharedContainer.writeBatchManifest(items: [staged], ignoredCount: 1) {
                    session.consumePendingSharedBatches(batchId: batch.batchId)
                }
            }
        } else if env["OPUS_SAMPLE_PROTECTED"] == "1" {
            Task { @MainActor [session] in
                let protectedURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("sample-protected-\(UUID().uuidString).m4p")
                try? Data("protected-track".utf8).write(to: protectedURL)
                _ = try? session.importExternalFileURL(protectedURL, preferredName: "Purchased Song.m4p", securityScoped: false, deleteWhenReleased: true)
                try? FileManager.default.removeItem(at: protectedURL)
            }
        } else if env["OPUS_SAMPLE_ERROR"] == "1" {
            Task { @MainActor [session] in
                let badURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("sample-error-\(UUID().uuidString).pdf")
                try? Data("%PDF-1.7\n".utf8).write(to: badURL)
                _ = try? session.importExternalFileURL(badURL, preferredName: "Contract.pdf", securityScoped: false, deleteWhenReleased: true)
                try? FileManager.default.removeItem(at: badURL)
            }
        } else if env["OPUS_SAMPLE_EMPTY"] == "1" {
            Task { @MainActor [session] in
                let emptyURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("sample-empty-\(UUID().uuidString).wav")
                try? Data().write(to: emptyURL)
                _ = try? session.importExternalFileURL(emptyURL, preferredName: "Silence.wav", securityScoped: false, deleteWhenReleased: true)
                try? FileManager.default.removeItem(at: emptyURL)
            }
        } else if env["OPUS_SAMPLE_VIDEO"] == "1" {
            let videoTask = Task.detached(priority: .utility) {
                OpusSampleAudio.writeVideo()
            }
            Task { @MainActor [session] in
                try? await session.waitUntilEngineReady()
                guard let url = await videoTask.value else { return }
                try? session.importExternalFileURL(url, preferredName: "Evening Clip.mov", securityScoped: false, deleteWhenReleased: true)
            }
        } else if env["OPUS_UI_TEST_OPEN_IN_PLACE"] == "1" {
            let sampleSeconds = max(1, min(300, Int(env["OPUS_SAMPLE_SECONDS"] ?? "") ?? 24))
            let fileTask = Task.detached(priority: .utility) { () -> URL? in
                guard let generated = OpusSampleAudio.write(seconds: sampleSeconds) else { return nil }
                defer { try? FileManager.default.removeItem(at: generated) }
                let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
                    ?? FileManager.default.temporaryDirectory
                let folder = caches.appendingPathComponent("UITestExternalFiles", isDirectory: true)
                try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let dest = folder.appendingPathComponent("Field Interview.wav", isDirectory: false)
                try? FileManager.default.removeItem(at: dest)
                do {
                    try FileManager.default.copyItem(at: generated, to: dest)
                    return dest
                } catch {
                    return nil
                }
            }
            Task { @MainActor [session] in
                try? await session.waitUntilEngineReady()
                guard let externalURL = await fileTask.value else { return }
                let scoped = session.securityScope.startAccess(externalURL)
                session.openPickedExternalFileURL(externalURL, alreadySecurityScoped: scoped)
            }
        }
        #endif
    }

    override var canBecomeFirstResponder: Bool {
        session.nativeMode
    }

    private static func hasActiveTextInputResponder(in rootView: UIView?) -> Bool {
        guard let rootView else { return false }
        if rootView.isFirstResponder {
            return rootView is UITextInput
        }
        for subview in rootView.subviews where hasActiveTextInputResponder(in: subview) {
            return true
        }
        return false
    }

    private func makeKeyCommandContext() -> OpusKeyCommandContext {
        let store = session.controlStore
        return OpusKeyCommandContext(
            hasLoadedMedia: store.hasLoadedMedia,
            isBusy: store.isBusy,
            isConverting: store.isConverting,
            isInspecting: store.isInspecting,
            isConvertEnabled: store.isConvertEnabled,
            isPlaying: store.boolValue(for: "trim.play"),
            hasPresentedModal: presentedViewController != nil,
            hasActiveSheet: store.activeSheet != nil,
            isEditingText: Self.hasActiveTextInputResponder(in: view.window),
            canOpen: store.control("input.open")?.isEnabled ?? true,
            canConvert: store.control("convert")?.isEnabled == true,
            canCancel: store.control("cancel")?.isEnabled == true,
            canReset: store.control("input.reset")?.isEnabled == true,
            canTogglePlay: store.control("trim.play")?.isEnabled == true
        )
    }

    override var keyCommands: [UIKeyCommand]? {
        guard session.nativeMode else { return nil }
        return OpusButtonRules.availableKeyCommands(makeKeyCommandContext()).map { spec in
            let selector: Selector
            switch spec.action {
            case .openFile:
                selector = #selector(handleOpenFileKeyCommand(_:))
            case .convert:
                selector = #selector(handleConvertKeyCommand(_:))
            case .cancelConversion, .cancelInspect, .dismissSheet:
                selector = #selector(handleCancelOrDismissKeyCommand(_:))
            case .togglePreview:
                selector = #selector(handleTogglePreviewKeyCommand(_:))
            }
            let keyInput: String
            switch spec.input {
            case .character(let text):
                keyInput = text
            case .escape:
                keyInput = UIKeyCommand.inputEscape
            }
            return UIKeyCommand(
                title: spec.title,
                action: selector,
                input: keyInput,
                modifierFlags: spec.requiresCommandModifier ? .command : []
            )
        }
    }

    @objc private func handleOpenFileKeyCommand(_ sender: UIKeyCommand) {
        guard OpusButtonRules.canOpenFileCommand(makeKeyCommandContext()) else { return }
        session.controlStore.trigger("input.open")
    }

    @objc private func handleConvertKeyCommand(_ sender: UIKeyCommand) {
        guard OpusButtonRules.canConvertCommand(makeKeyCommandContext()) else { return }
        session.controlStore.trigger("convert")
    }

    @objc private func handleCancelOrDismissKeyCommand(_ sender: UIKeyCommand) {
        let store = session.controlStore
        switch OpusButtonRules.cancelOrDismissAction(makeKeyCommandContext()) {
        case .cancelConversion:
            store.trigger("cancel")
        case .cancelInspect:
            store.trigger("input.reset")
        case .dismissSheet:
            store.activeSheet = nil
        default:
            break
        }
    }

    @objc private func handleTogglePreviewKeyCommand(_ sender: UIKeyCommand) {
        guard OpusButtonRules.canTogglePreviewCommand(makeKeyCommandContext()) else { return }
        session.controlStore.trigger("trim.play")
    }

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
        guard OpusButtonRules.allowsDrop(nativeMode: self.session.nativeMode, isBusy: self.session.controlStore.isBusy) else {
            return false
        }
        return session.hasItemsConforming(toTypeIdentifiers: [
            UTType.audio.identifier,
            UTType.movie.identifier,
            UTType.audiovisualContent.identifier,
            UTType.fileURL.identifier,
            UTType.data.identifier,
        ])
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnter session: any UIDropSession) {
        if OpusButtonRules.allowsDrop(nativeMode: self.session.nativeMode, isBusy: self.session.controlStore.isBusy) {
            self.session.controlStore.isDropTargeted = true
        }
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession) -> UIDropProposal {
        guard OpusButtonRules.allowsDrop(nativeMode: self.session.nativeMode, isBusy: self.session.controlStore.isBusy) else {
            self.session.controlStore.isDropTargeted = false
            return UIDropProposal(operation: .cancel)
        }
        return UIDropProposal(operation: .copy)
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidExit session: any UIDropSession) {
        self.session.controlStore.isDropTargeted = false
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidEnd session: any UIDropSession) {
        self.session.controlStore.isDropTargeted = false
    }

    func dropInteraction(_ interaction: UIDropInteraction, performDrop session: any UIDropSession) {
        self.session.controlStore.isDropTargeted = false
        let dispositions = session.items.map {
            OpusSharedContainer.classifyAttachment(
                registeredTypeIdentifiers: $0.itemProvider.registeredTypeIdentifiers,
                suggestedName: $0.itemProvider.suggestedName
            )
        }
        guard let index = OpusIntakeRules.preferredDropItemIndex(dispositions) else { return }
        let ignoredCount = max(0, session.items.count - 1)
        self.session.importDroppedItemProvider(session.items[index].itemProvider, ignoredCount: ignoredCount)
    }
}

// MARK: - Picker Continuation Helpers

@MainActor
final class ExportModalContinuationGate: NSObject, UIAdaptivePresentationControllerDelegate, UIPopoverPresentationControllerDelegate {
    private var continuation: CheckedContinuation<Bool, Never>?
    private let onFinish: @MainActor (Bool) -> Void
    private(set) var completionCount = 0

    init(
        continuation: CheckedContinuation<Bool, Never>? = nil,
        onFinish: @escaping @MainActor (Bool) -> Void
    ) {
        self.continuation = continuation
        self.onFinish = onFinish
    }

    func complete(_ completed: Bool) {
        guard completionCount == 0 else { return }
        completionCount += 1
        let pending = continuation
        continuation = nil
        onFinish(completed)
        pending?.resume(returning: completed)
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        complete(false)
    }
}

@MainActor
private final class DocumentPickerContinuationDelegate: NSObject, UIDocumentPickerDelegate, UIAdaptivePresentationControllerDelegate {
    private let completion: ([URL]) -> Void
    private var finished = false

    init(completion: @escaping ([URL]) -> Void) {
        self.completion = completion
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard !finished else { return }
        finished = true
        completion(urls)
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        guard !finished else { return }
        finished = true
        completion([])
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        cancel()
    }

    func cancel() {
        guard !finished else { return }
        finished = true
        completion([])
    }
}

private final class PhotosVideoContinuationDelegate: NSObject, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate, @unchecked Sendable {
    private let lock = NSLock()
    private let completion: (PHPickerResult?) -> Void
    private var finished = false

    init(completion: @escaping (PHPickerResult?) -> Void) {
        self.completion = completion
    }

    private func finishOnce(_ result: PHPickerResult?) {
        lock.lock()
        let shouldFinish = !finished
        finished = true
        lock.unlock()
        if shouldFinish {
            completion(result)
        }
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        nonisolated(unsafe) let picked = results.first
        nonisolated(unsafe) let pickerRef = picker
        if Thread.isMainThread {
            MainActor.assumeIsolated {
                pickerRef.dismiss(animated: true)
            }
            finishOnce(picked)
        } else {
            DispatchQueue.main.async { [weak self] in
                MainActor.assumeIsolated {
                    pickerRef.dismiss(animated: true)
                }
                self?.finishOnce(picked)
            }
        }
    }

    @MainActor
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finishOnce(nil)
    }

    func cancel() {
        finishOnce(nil)
    }
}

#if DEBUG
/// A stereo chord recording that swells and fades for UI tests and store pictures.
enum OpusSampleAudio {
    static func write(seconds: Int = 24) -> URL? {
        let rate = 48_000, channels = 2
        let clampedSeconds = max(1, min(300, seconds))
        let bytesPerSecond = rate * channels * 2
        let pcmByteCount = clampedSeconds * bytesPerSecond
        var wav = Data(count: 44 + pcmByteCount)
        let n0 = 2.0 * .pi * 220.0 / Double(rate)
        let n1 = 2.0 * .pi * 277.18 / Double(rate)
        let n2 = 2.0 * .pi * 329.63 / Double(rate)
        let n3 = 2.0 * .pi * 440.0 / Double(rate)

        // Precompute one second of unit stereo chord PCM and replicate per second with memcpy, so even
        // 4-minute recordings build in milliseconds without contending with simulator launch CPU.
        var baseLeft = [Double](repeating: 0, count: rate)
        var baseRight = [Double](repeating: 0, count: rate)
        for i in 0..<rate {
            let fi = Double(i)
            let w0 = sin(n0 * fi) * 0.18
            let w1 = sin(n1 * fi) * 0.15
            let w2 = sin(n2 * fi) * 0.12
            let w3 = sin(n3 * fi) * 0.09
            baseLeft[i] = (w0 + w2) + 0.6 * (w1 + w3)
            baseRight[i] = 0.6 * (w0 + w2) + (w1 + w3)
        }

        let swellLevels: [Double] = [0.44, 0.58, 0.74, 0.90, 1.00, 0.88, 0.68, 0.52, 0.70, 0.94, 0.62]
        let prebuiltChunks: [Data] = swellLevels.map { gain in
            var chunk = Data(count: bytesPerSecond)
            chunk.withUnsafeMutableBytes { raw in
                guard let dst = raw.baseAddress?.bindMemory(to: Int16.self, capacity: rate * channels) else { return }
                let scale = gain * 26_000.0
                for i in 0..<rate {
                    dst[i * 2] = Int16(max(-1.0, min(1.0, baseLeft[i])) * scale).littleEndian
                    dst[i * 2 + 1] = Int16(max(-1.0, min(1.0, baseRight[i])) * scale).littleEndian
                }
            }
            return chunk
        }

        wav.withUnsafeMutableBytes { raw in
            guard let base = raw.baseAddress else { return }
            func putASCII(_ offset: Int, _ text: StaticString) {
                text.withUTF8Buffer { buf in
                    guard let src = buf.baseAddress else { return }
                    base.advanced(by: offset).copyMemory(from: src, byteCount: buf.count)
                }
            }
            func putU32(_ offset: Int, _ value: UInt32) {
                var le = value.littleEndian
                withUnsafeBytes(of: &le) { src in
                    guard let ptr = src.baseAddress else { return }
                    base.advanced(by: offset).copyMemory(from: ptr, byteCount: 4)
                }
            }
            func putU16(_ offset: Int, _ value: UInt16) {
                var le = value.littleEndian
                withUnsafeBytes(of: &le) { src in
                    guard let ptr = src.baseAddress else { return }
                    base.advanced(by: offset).copyMemory(from: ptr, byteCount: 2)
                }
            }
            putASCII(0, "RIFF")
            putU32(4, UInt32(36 + pcmByteCount))
            putASCII(8, "WAVEfmt ")
            putU32(16, 16)
            putU16(20, 1)
            putU16(22, UInt16(channels))
            putU32(24, UInt32(rate))
            putU32(28, UInt32(bytesPerSecond))
            putU16(32, UInt16(channels * 2))
            putU16(34, 16)
            putASCII(36, "data")
            putU32(40, UInt32(pcmByteCount))

            for s in 0..<clampedSeconds {
                let dst = base.advanced(by: 44 + s * bytesPerSecond)
                let chunkIndex: Int
                if s == 0 || s + 1 == clampedSeconds {
                    chunkIndex = prebuiltChunks.count - 1
                } else {
                    chunkIndex = s % prebuiltChunks.count
                }
                prebuiltChunks[chunkIndex].withUnsafeBytes { src in
                    guard let ptr = src.baseAddress else { return }
                    dst.copyMemory(from: ptr, byteCount: bytesPerSecond)
                }
            }
        }
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("sample-\(UUID().uuidString).wav")
        do { try wav.write(to: url); return url } catch { return nil }
    }

    static func writeVideo() -> URL? {
        let movHeaderBase64 =
            "AAAAFGZ0eXBxdCAgAAACAHF0ICAAAARbbW9vdgAAAGxtdmhkAAAAAOc50gDnOdIAAADhAAABwgAAAQAAAQAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAwAAAhR0cmFrAAAAXHRraGQAAAAD5znSAOc50gAAAAABAAAAAAABwgAAAAAAAAAAAAAAAAAAAAAAAAEAAAAAAAAAAAAAAAAAAAABAAAAAAAAAAAAAAAAAABAAAAAABAAAAAQAAAAAAGwbWRpYQAAACBtZGhkAAAAAOc50gDnOdIAAADhAAABwgBVxAAAAAAAN2hkbHIAAAAAbWhscnZpZGUAAAAAAAAAAAAAAAAWTWVkaWFidW5ueVZpZGVvSGFuZGxlcgAAAVFtaW5mAAAAFHZtaGQAAAABAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAAERc3RibAAAAKlzdHNkAAAAAAAAAAEAAACZYXZjMQAAAAAAAAABAAAAAAAAAAAAAAAAAAAAAAAQABAASAAAAEgAAAAAAAAAAQpNZWRpYWJ1bm55AAAAAAAAAAAAAAAAAAAAAAAAAAAAABj//wAAAC9hdmNDAULACv/hABdnQsAK2Q+IiIQAAAMABAAAAwDIPEiZIAEABWjLg8sgAAAAFGJ0cnQAAAAAAAAAUAAAACgAAAAYc3R0cwAAAAAAAAABAAAAAQABwgAAAAAcc3RzYwAAAAAAAAABAAAAAQAAAAEAAAABAAAAGHN0c3oAAAAAAAAAAAAAAAEAAAAKAAAAFHN0Y28AAAAAAAAAAQAABHcAAAHTdHJhawAAAFx0a2hkAAAAA+c50gDnOdIAAAAAAgAAAAAAAcIAAAAAAAAAAAAAAAABAQAAAAABAAAAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAAQAAAAAAAAAAAAAAAAAABb21kaWEAAAAgbWRoZAAAAADnOdIA5znSAAAAu4AAAXcAVcQAAAAAADdoZGxyAAAAAG1obHJzb3VuAAAAAAAAAAAAAAAAFk1lZGlhYnVubnlTb3VuZEhhbmRsZXIAAAEQbWluZgAAABBzbWhkAAAAAAAAAAAAAAAkZGluZgAAABxkcmVmAAAAAAAAAAEAAAAMdXJsIAAAAAEAAADUc3RibAAAAFhzdHNkAAAAAAAAAAEAAABIc293dAAAAAAAAAABAAEAAAAAAAAAAgAQAAAAALuAAAAAAAABAAAAAgAAAAQAAAACAAAAFGJ0cnQAAAAAABgAAAAXcAAAAAAYc3R0cwAAAAAAAAABAAF3AAAAAAEAAAAoc3RzYwAAAAAAAAACAAAAAQAAYAAAAAABAAAABAAAVwAAAAABAAAAFHN0c3oAAAAAAAAABAABdwAAAAAgc3RjbwAAAAAAAAAEAAAEgQABhIEAAwSBAASEgQAF3BJtZGF0AAAABmWIhAAz/w=="
        guard let prefix = Data(base64Encoded: movHeaderBase64) else { return nil }
        let sampleCount = 192_000
        var pcm = Data(count: sampleCount * 2)
        pcm.withUnsafeMutableBytes { raw in
            guard let samples = raw.baseAddress?.bindMemory(to: Int16.self, capacity: sampleCount) else { return }
            let angular = 2.0 * .pi * 440.0 / 48_000.0
            for i in 0..<sampleCount {
                samples[i] = Int16(sin(angular * Double(i)) * 12_000.0).littleEndian
            }
        }
        var mov = Data()
        mov.reserveCapacity(prefix.count + pcm.count)
        mov.append(prefix)
        mov.append(pcm)
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("sample-video-\(UUID().uuidString).mov")
        do {
            try mov.write(to: url)
            return url
        } catch {
            return nil
        }
    }
}
#endif
