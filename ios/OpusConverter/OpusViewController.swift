import AppIntents
import CoreGraphics
import Foundation
import Synchronization
import ImageIO
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

@MainActor
final class WeakOpusScriptMessageHandler: NSObject, WKScriptMessageHandler {
    weak var target: (any WKScriptMessageHandler)?

    init(target: any WKScriptMessageHandler) {
        self.target = target
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

@MainActor
final class OpusEngineWebView: WKWebView {
    var suppressesFocus: Bool = false {
        didSet {
            if suppressesFocus {
                applyFocusSuppression()
            }
        }
    }

    override var canBecomeFirstResponder: Bool {
        suppressesFocus ? false : super.canBecomeFirstResponder
    }

    override func becomeFirstResponder() -> Bool {
        suppressesFocus ? false : super.becomeFirstResponder()
    }

    override var canBecomeFocused: Bool {
        suppressesFocus ? false : super.canBecomeFocused
    }

    override func hitTest(_ point: CGPoint, with event: UIEvent?) -> UIView? {
        suppressesFocus ? nil : super.hitTest(point, with: event)
    }

    override func point(inside point: CGPoint, with event: UIEvent?) -> Bool {
        suppressesFocus ? false : super.point(inside: point, with: event)
    }

    override func didMoveToWindow() {
        super.didMoveToWindow()
        if suppressesFocus {
            applyFocusSuppression()
        }
    }

    override func didAddSubview(_ subview: UIView) {
        super.didAddSubview(subview)
        if suppressesFocus {
            applyFocusSuppression()
        }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        if suppressesFocus {
            applyFocusSuppression()
        }
    }

    var hasFirstResponderInSubtree: Bool {
        Self.containsFirstResponder(in: self)
    }

    func applyFocusSuppression() {
        guard suppressesFocus else { return }
        isUserInteractionEnabled = false
        isAccessibilityElement = false
        accessibilityElementsHidden = true
        focusGroupIdentifier = nil
        scrollView.isUserInteractionEnabled = false
        scrollView.isScrollEnabled = false
        Self.disableInteractionAndFocus(in: self)
        if Self.containsFirstResponder(in: self) {
            _ = endEditing(true)
        }
    }

    private static func disableInteractionAndFocus(in root: UIView) {
        for child in root.subviews {
            child.isUserInteractionEnabled = false
            child.accessibilityElementsHidden = true
            child.focusGroupIdentifier = nil
            if child.isFirstResponder {
                _ = child.resignFirstResponder()
            }
            disableInteractionAndFocus(in: child)
        }
    }

    private static func containsFirstResponder(in root: UIView) -> Bool {
        if root.isFirstResponder {
            return true
        }
        for child in root.subviews where containsFirstResponder(in: child) {
            return true
        }
        return false
    }
}

@MainActor
final class OpusSessionController: NSObject, WKNavigationDelegate, WKUIDelegate {
    let schemeHandler: OpusSchemeHandler
    let fileStore: OpusFileStore
    let controlStore: ControlStore
    let audioSessionCoordinator: OpusAudioSessionCoordinator
    let bridge: OpusBridge
    let nativeMode: Bool
    private let backingWebView = Mutex<WKWebView?>(nil)
    private var didConfigureInitialAudioSession = false

    var isWebViewCreated: Bool {
        backingWebView.withLock { $0 != nil }
    }

    var webView: WKWebView {
        if let existing = backingWebView.withLock({ $0 }) {
            return existing
        }
        let created = makeConfiguredWebView()
        backingWebView.withLock { $0 = created }
        return created
    }

    weak var presentingController: UIViewController?
    let sharedInboxRootOverride: URL?
    let openFileStore: OpusOpenFileStore?
    let outputFolderStore: OpusOutputFolderStore?
    let notificationCoordinator: OpusNotificationCoordinator
    let diagnosticsStore: OpusDiagnosticsStore
    let securityScope: OpusBookmarkOperations
    private var readyWaiters: [UUID: CheckedContinuation<Void, Error>] = [:]
    private var engineLoadTask: Task<Void, Never>?
    private var engineRetryTask: Task<Void, Never>?
    private var artworkImportTask: Task<Void, Never>?

    var pendingReadyWaiterCount: Int {
        readyWaiters.count
    }
    private var activeDocumentDelegate: DocumentPickerContinuationDelegate?
    var activeExportGate: ExportModalContinuationGate?
    private var activePhotosDelegate: PhotosVideoContinuationDelegate?
    private var activeFolderPicker: OpusFolderPickerCoordinator?
    private var automaticSaveTask: Task<Void, Never>?
    private var lastAutoSavedOutputToken: String?
    private var powerStateObserver: (any NSObjectProtocol)?
    private var previousNotificationPhase: String = "empty"
    private var previousNotificationExpired: Bool = false
    private var didRecoverInterruptedClaims = false
    private var engineLoadAttempts = 0
    private var engineLoadGeneration = 0
    private var engineLoadTerminalError: Error?
    private(set) var hasStartedEngineLoad = false
    private var hasCommittedNavigation = false
    private var navigationWatchdogTask: Task<Void, Never>?
    private var pendingSharedBatchScan = false
    private var pendingSpecificBatchIds: [String] = []
    private(set) var sharedFiles: [String: (batchId: String, url: URL)] = [:]
    private var returnedBatchIds: Set<String> = []
    private(set) var importedSharedItemIds: [String] = []
    private var isSourceReturning = false
    private var externalOpenTask: Task<Void, Never>?
    private var externalOpenGeneration: Int = 0
    private(set) var isExternalOpenInFlight = false {
        didSet {
            controlStore.setPreparingImport(isExternalOpenInFlight)
        }
    }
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
        outputFolderStore: OpusOutputFolderStore? = nil,
        notificationCoordinator: OpusNotificationCoordinator? = nil,
        diagnosticsStore: OpusDiagnosticsStore = .shared,
        finishedDirectory: URL? = nil,
        loadEngineImmediately: Bool = true
    ) throws {
        let store = OpusFileStore(finishedDirectory: finishedDirectory)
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
            audioSessionCoordinator: audioSessionCoordinator,
            diagnosticsStore: diagnosticsStore
        )

        self.schemeHandler = handler
        self.fileStore = store
        self.controlStore = controls
        self.audioSessionCoordinator = audioSessionCoordinator
        self.bridge = opusBridge
        self.nativeMode = nativeMode
        self.sharedInboxRootOverride = sharedInboxRootOverride
        self.openFileStore = openFileStore
        self.outputFolderStore = outputFolderStore
        self.notificationCoordinator = notificationCoordinator ?? OpusNotificationCoordinator()
        self.diagnosticsStore = diagnosticsStore
        self.securityScope = openFileStore?.operations ?? outputFolderStore?.operations ?? .live
        super.init()

        opusBridge.servingEnabled = true
        diagnosticsStore.record(kind: "launch", detail: handler.manifest.marketingVersion)

        opusBridge.onPageReady = { [weak self] in
            guard let self else { return }
            self.clearEngineFailure()
            self.flushPendingSharedBatchesIfReady()
            let waiters = Array(self.readyWaiters.values)
            self.readyWaiters.removeAll()
            for waiter in waiters {
                waiter.resume()
            }
        }
        opusBridge.onConversionWillEnd = { [weak self] in
            self?.holdBackgroundTimeUntilDelivered(backgroundCoordinator)
        }
        opusBridge.onImportReleased = { [weak self] releasedToken in
            guard let self else { return }
            if self.queuedPersistedCandidate?.token == releasedToken {
                self.queuedPersistedCandidate = nil
            }
            if self.activePersistedImportToken == releasedToken {
                self.clearPersistedOpenFile()
            }
            if let shared = self.sharedFiles.removeValue(forKey: releasedToken) {
                self.releaseSharedFile(shared, wasOpened: self.fileStore.wasImportRead(token: releasedToken))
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
        opusBridge.onExportCompleted = { [weak self] token in
            self?.fileStore.forgetFinishedOutput(token: token)
            self?.forgetSavedFile()
        }
        controls.setOutputFolderName(outputFolderStore?.currentFolderName())
        controls.onChooseOutputFolder = { [weak self] in
            Task { @MainActor [weak self] in
                await self?.chooseOutputFolderFromPicker(retryCompletedOutput: false)
            }
        }
        controls.onRetryOutputFolderSave = { [weak self] in
            Task { @MainActor [weak self] in
                await self?.chooseOutputFolderFromPicker(retryCompletedOutput: true)
            }
        }
        controls.onClearOutputFolder = { [weak self] in
            self?.clearConfiguredOutputFolder()
        }
        controls.onOpenBackgroundSettings = {
            _ = OpusBackgroundCoordinator.openSystemSettings()
        }
        powerStateObserver = NotificationCenter.default.addObserver(
            forName: Notification.Name.NSProcessInfoPowerStateDidChange,
            object: nil,
            queue: .main
        ) { [weak controls] _ in
            MainActor.assumeIsolated {
                controls?.refreshBackgroundSettingSummary()
            }
        }
        opusBridge.onStatePublished = { [weak self] snapshot in
            guard let self else { return }
            self.handlePublishedControlState(snapshot)
            self.observeNotificationTransitions(snapshot)
            self.scheduleAutomaticOutputFolderSaveIfNeeded(snapshot)
            if self.controlStore.hasLoadedMedia { self.isSourceReturning = false }
            if snapshot.phase != "error" {
                self.flushPendingSharedBatchesIfReady()
            }
        }
        controls.onCancelPreparingImport = { [weak self] in
            self?.cancelExternalOpen()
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
                await Log.ui.catchingAsyncOptional("present artwork picker", { try await self?.presentInputPicker(source: "artwork.photos") })
            }
        }

        if loadEngineImmediately {
            ensureInitialAudioSessionConfigured()
            _ = self.webView
            try startLoadingEnginePage()
        }
    }

    deinit {
        guard let wv = backingWebView.withLock({ current -> WKWebView? in
            let taken = current
            current = nil
            return taken
        }) else { return }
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

    static func webDataStore() -> WKWebsiteDataStore {
        startsFresh ? .nonPersistent() : .default()
    }

    static func finishedDirectory() -> URL? {
        startsFresh ? nil : OpusFileStore.defaultFinishedDirectory()
    }

    static func emptySharedInboxIfStartingFresh() {
        guard startsFresh else { return }
        try? FileManager.default.removeItem(at: OpusSharedContainer.rootDirectory())
    }

    private static var startsFresh: Bool {
        #if DEBUG
        let env = ProcessInfo.processInfo.environment
        return env["OPUS_FRESH_WEB_STATE"] == "1" || env["XCTestConfigurationFilePath"] != nil
        #else
        return false
        #endif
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
        contentController.add(WeakOpusScriptMessageHandler(target: bridge), name: OpusBridge.handlerName)
        config.userContentController = contentController

        let wv = OpusEngineWebView(frame: CGRect(x: 0, y: 0, width: 1, height: 1), configuration: config)
        wv.isOpaque = false
        wv.backgroundColor = .clear
        wv.scrollView.backgroundColor = .clear
        wv.allowsLinkPreview = false
        if nativeMode {
            wv.suppressesFocus = true
            wv.alpha = 0.01
        }
        wv.navigationDelegate = self
        wv.uiDelegate = self
        bridge.webView = wv
        return wv
    }

    func handleMemoryWarning() {
        diagnosticsStore.record(kind: "memory", detail: "warning busy=\(controlStore.isBusy)")
        if controlStore.isPageReady {
            schemeHandler.releaseCachedHtmlAsset()
        }
    }

    func handleSceneWillResignActive() {
        bridge.pausePreviewPlaybackIfActive()
    }

    func handleSceneDidEnterBackground() {
        notificationCoordinator.noteSceneForegroundChanged(
            isForeground: false,
            isConverting: controlStore.isConverting
        )
    }

    func handleSceneDidBecomeActive() {
        notificationCoordinator.noteSceneForegroundChanged(
            isForeground: true,
            isConverting: controlStore.isConverting
        )
    }

    func cancelExternalOpen() {
        externalOpenGeneration += 1
        externalOpenTask?.cancel()
        externalOpenTask = nil
        isExternalOpenInFlight = false
    }

    func tearDown() {
        engineLoadTask?.cancel()
        engineLoadTask = nil
        engineRetryTask?.cancel()
        engineRetryTask = nil
        artworkImportTask?.cancel()
        artworkImportTask = nil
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
        cancelExternalOpen()
        let exportGate = activeExportGate
        activeExportGate = nil
        exportGate?.complete(false)
        let docDelegate = activeDocumentDelegate
        activeDocumentDelegate = nil
        docDelegate?.cancel()
        let photosDelegate = activePhotosDelegate
        activePhotosDelegate = nil
        photosDelegate?.cancel()
        let folderPicker = activeFolderPicker
        activeFolderPicker = nil
        folderPicker?.cancel()
        automaticSaveTask?.cancel()
        automaticSaveTask = nil
        lastAutoSavedOutputToken = nil
        if let observer = powerStateObserver {
            NotificationCenter.default.removeObserver(observer)
            powerStateObserver = nil
        }
        notificationCoordinator.tearDown()
        let waiters = Array(readyWaiters.values)
        readyWaiters.removeAll()
        for waiter in waiters {
            waiter.resume(throwing: CancellationError())
        }
        bridge.servingEnabled = false
        bridge.handleWebProcessTerminated()
        bridge.detachCoordinatorObservers()
        if let wv = backingWebView.withLock({ current -> WKWebView? in
            let taken = current
            current = nil
            return taken
        }) {
            wv.stopLoading()
            wv.configuration.userContentController.removeScriptMessageHandler(forName: OpusBridge.handlerName)
            wv.navigationDelegate = nil
            wv.uiDelegate = nil
            wv.removeFromSuperview()
        }
        schemeHandler.stop()
        returnSharedFiles()
        fileStore.releaseAll()
    }

    func startLoadingEnginePage() throws {
        try schemeHandler.ensureReady()
        beginEnginePageNavigation()
    }

    func startLoadingEnginePageAsync() {
        clearEngineFailure()
        hasStartedEngineLoad = true
        hasCommittedNavigation = false
        navigationWatchdogTask?.cancel()
        engineLoadGeneration += 1
        let expectedGeneration = engineLoadGeneration
        controlStore.markPageNotReady()
        bridge.servingEnabled = true
        engineLoadTask?.cancel()
        engineRetryTask?.cancel()
        engineRetryTask = nil
        backingWebView.withLock({ $0 })?.stopLoading()
        let handler = schemeHandler

        engineLoadTask = Task.detached(priority: .userInitiated) { [weak self] in
            guard !Task.isCancelled else { return }
            do {
                try handler.ensureReady()
                guard !Task.isCancelled else { return }
                await MainActor.run {
                    guard let self, !Task.isCancelled, self.engineLoadGeneration == expectedGeneration else { return }
                    self.loadVerifiedEngineRequest(expectedGeneration: expectedGeneration)
                }
            } catch {
                guard !Task.isCancelled else { return }
                await MainActor.run {
                    guard let self, !Task.isCancelled, self.engineLoadGeneration == expectedGeneration else { return }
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
            (wv as? OpusEngineWebView)?.applyFocusSuppression()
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
        wv.isUserInteractionEnabled = false
        wv.isAccessibilityElement = false
        wv.accessibilityElementsHidden = true
        wv.alpha = 0.01
        hostWindow.insertSubview(wv, at: 0)
        (wv as? OpusEngineWebView)?.applyFocusSuppression()
    }

    private func loadVerifiedEngineRequest(expectedGeneration: Int) {
        attachHeadlessWebViewIfNeeded()
        let request = URLRequest(url: schemeHandler.pageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 60)
        webView.load(request)
        navigationWatchdogTask = Task { @MainActor [weak self] in
            try? await Task.sleep(nanoseconds: 12_000_000_000)
            if self?.hasCommittedNavigation == true || (self?.engineLoadAttempts ?? 0) >= 3 {
                try? await Task.sleep(nanoseconds: 48_000_000_000)
            }
            guard let self,
                  !Task.isCancelled,
                  self.engineLoadGeneration == expectedGeneration,
                  !self.controlStore.isPageReady else { return }
            guard self.engineLoadAttempts < 3 else {
                self.giveUpEnginePage(after: URLError(.timedOut))
                return
            }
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
        let waiterId = UUID()
        try await withTaskCancellationHandler {
            if Task.isCancelled {
                throw CancellationError()
            }
            try await withCheckedThrowingContinuation { (continuation: CheckedContinuation<Void, Error>) in
                if Task.isCancelled {
                    continuation.resume(throwing: CancellationError())
                    return
                }
                if controlStore.isPageReady {
                    continuation.resume()
                    return
                }
                if let terminalError = engineLoadTerminalError {
                    continuation.resume(throwing: terminalError)
                    return
                }
                readyWaiters[waiterId] = continuation
            }
        } onCancel: { [weak self] in
            Task { @MainActor [weak self] in
                if let cancelled = self?.readyWaiters.removeValue(forKey: waiterId) {
                    cancelled.resume(throwing: CancellationError())
                }
            }
        }
    }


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
        (webView as? OpusEngineWebView)?.applyFocusSuppression()
        hasCommittedNavigation = true
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        retryEnginePage(after: error)
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        retryEnginePage(after: error)
    }

    func verifyEngineAfterForegroundResume() {
        if (!schemeHandler.isReady || !controlStore.isPageReady) && !controlStore.isConverting {
            startLoadingEnginePageAsync()
        }
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        let wasConverting = controlStore.isConverting
        let wasInspecting = controlStore.isInspecting
        diagnosticsStore.record(kind: "engine", detail: "restarted converting=\(wasConverting)")
        if fileStore.keepsFinishedOutput {
            replacePageAroundFinishedOutput()
            return
        }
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
        automaticSaveTask?.cancel()
        automaticSaveTask = nil
        lastAutoSavedOutputToken = nil
        _ = fileStore.abortUnsealedOutputs()
        if activeExportGate == nil && activeDocumentDelegate == nil {
            _ = fileStore.releaseAllOutputs()
        }
        _ = fileStore.releaseAllImports()
        bridge.handleWebProcessTerminated()
        previousNotificationPhase = "empty"
        previousNotificationExpired = false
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
        returnSharedFiles()
        pendingSharedBatchScan = !wasInspecting
    }

    private func replacePageAroundFinishedOutput() {
        for token in fileStore.unreadImportTokens {
            bridge.onImportReleased?(token)
            fileStore.releaseImport(token: token)
        }
        bridge.handleWebProcessTerminated()
        previousNotificationPhase = "empty"
        previousNotificationExpired = false
        controlStore.resetAfterEngineCrash()
        if let source = fileStore.openImports(origin: schemeHandler.origin).first {
            isSourceReturning = true
            bridge.enqueueImportedFiles([source.descriptor])
        }
        engineLoadAttempts = 0
        engineLoadTerminalError = nil
        startLoadingEnginePageAsync()
    }

    private func retryEnginePage(after error: Error) {
        guard !controlStore.isPageReady else { return }
        let code = (error as NSError).code
        if code == NSURLErrorCancelled || code == 102 { return }
        engineLoadAttempts += 1
        guard engineLoadAttempts <= 5 else {
            giveUpEnginePage(after: error)
            return
        }
        let expectedGeneration = engineLoadGeneration
        engineRetryTask?.cancel()
        engineRetryTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(nanoseconds: 500_000_000)
            } catch {
                return
            }
            guard let self, !Task.isCancelled, !self.controlStore.isPageReady, self.engineLoadGeneration == expectedGeneration else { return }
            self.startLoadingEnginePageAsync()
        }
    }

    private func giveUpEnginePage(after error: Error) {
        engineLoadTerminalError = error
        controlStore.publishNativeStatus("Opus Converter could not start its local audio engine. Close the app and reopen it.")
        let waiters = Array(readyWaiters.values)
        readyWaiters.removeAll()
        for waiter in waiters {
            waiter.resume(throwing: error)
        }
    }

    private func clearEngineFailure() {
        guard engineLoadTerminalError != nil else { return }
        engineLoadTerminalError = nil
        controlStore.clearNativeStatus()
    }


    func importExternalFileURL(
        _ url: URL,
        preferredName: String? = nil,
        securityScoped: Bool = true,
        alreadySecurityScoped: Bool = false,
        securityScopeURL: URL? = nil,
        deleteWhenReleased: Bool = false,
        ignoredCount: Int = 0,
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
        isExternalOpenInFlight = false
        externalOpenGeneration += 1

        let willQueueBehindActiveMedia = OpusIntakeRules.queuesBehindActiveMedia(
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
    }


    private func clearPersistedOpenFile() {
        activePersistedImportToken = nil
        activePersistedFileName = nil
        initialMetadataBaseline = [:]
        didCaptureMetadataBaselineForActiveToken = false
        pendingRestoredSettings = nil
        bridge.suppressPreviewAudio = false
        openFileStore?.clear()
    }

    private func forgetSavedFile() {
        clearPersistedOpenFile()
        for (token, shared) in sharedFiles where fileStore.wasImportRead(token: token) {
            OpusSharedContainer.finishBatch(shared.batchId, overrideRoot: sharedInboxRootOverride)
        }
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
        if debugSampleFlags.contains(where: { env[$0] == "1" }) || env["OPUS_FRESH_WEB_STATE"] == "1" {
            if let folderStore = outputFolderStore,
               folderStore.storageURL.standardizedFileURL == OpusOutputFolderStore.defaultStorageURL().standardizedFileURL {
                folderStore.clear()
                controlStore.setOutputFolderName(nil)
            }
        }
        if debugSampleFlags.contains(where: { env[$0] == "1" }) {
            store.clear()
            return
        }
        #endif

        guard !hasImportedFileThisSession,
              store.hasSavedRecord,
              pendingSpecificBatchIds.isEmpty,
              !isExternalOpenInFlight,
              !fileStore.hasFinishedOutputWaiting,
              fileStore.activeImportCount == 0,
              !OpusSharedContainer.hasPendingBatches(overrideRoot: sharedInboxRootOverride) else {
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

    func openPickedExternalFileURL(
        _ grantedURL: URL,
        securityScoped: Bool = true,
        alreadySecurityScoped: Bool = false,
        deleteWhenReleased: Bool = false,
        ignoredCount: Int = 0,
        coordinateRead: (@Sendable (URL, (URL) throws -> Void) throws -> Void)? = nil
    ) {
        let scope = securityScope
        let scoped = alreadySecurityScoped || (securityScoped ? scope.startAccess(grantedURL) : false)
        restoreOpenFileTask?.cancel()
        restoreOpenFileTask = nil
        isRestoreResolutionInFlight = false
        externalOpenTask?.cancel()
        externalOpenGeneration += 1
        isExternalOpenInFlight = true
        let expectedGeneration = externalOpenGeneration
        let logicalName = OpusSharedContainer.resolvedCloudPlaceholderURL(grantedURL).lastPathComponent

        externalOpenTask = Task { @MainActor [weak self] in
            defer {
                if let self, self.externalOpenGeneration == expectedGeneration {
                    self.isExternalOpenInFlight = false
                }
            }
            let prepared: Result<OpusSharedContainer.CoordinatedOpenMedia, Error> = await Task.detached(priority: .userInitiated) {
                do {
                    if Task.isCancelled { throw CancellationError() }
                    let opened = try OpusSharedContainer.openCoordinatedReadableMedia(
                        grantedURL,
                        preferredName: logicalName,
                        typeIdentifier: nil,
                        coordinateRead: coordinateRead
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

            let cleanUp: (Int32?) -> Void = { fd in
                if let fd, fd >= 0 { Darwin.close(fd) }
                if scoped { scope.stopAccess(grantedURL) }
                if deleteWhenReleased { try? FileManager.default.removeItem(at: grantedURL) }
            }

            guard let self, !Task.isCancelled, self.externalOpenGeneration == expectedGeneration else {
                if case .success(let opened) = prepared {
                    cleanUp(opened.fileDescriptor)
                } else {
                    cleanUp(nil)
                }
                return
            }

            switch prepared {
            case .failure(let error):
                cleanUp(nil)
                self.reportFileIntakeError(error)
            case .success(let opened):
                await self.prepareForExplicitFileReplacementIfNeeded()
                guard !Task.isCancelled, self.externalOpenGeneration == expectedGeneration else {
                    cleanUp(opened.fileDescriptor)
                    return
                }
                do {
                    try self.importExternalFileURL(
                        opened.readableURL,
                        preferredName: logicalName,
                        securityScoped: false,
                        alreadySecurityScoped: scoped,
                        securityScopeURL: grantedURL,
                        deleteWhenReleased: deleteWhenReleased,
                        ignoredCount: ignoredCount,
                        preopenedDescriptor: opened.fileDescriptor
                    )
                } catch {
                    if deleteWhenReleased { try? FileManager.default.removeItem(at: grantedURL) }
                }
            }
        }
    }

    private func prepareForExplicitFileReplacementIfNeeded() async {
        if OpusIntakeRules.resetsCompletedOutputBeforeExplicitOpen(
            isPageReady: controlStore.isPageReady,
            phase: controlStore.state.phase,
            isBusy: controlStore.isBusy
        ) {
            _ = await controlStore.invoke("input.reset")
        }
    }

    private func reportIntakeMessage(_ message: String) {
        controlStore.publishNativeStatus(message, isError: true)
        bridge.sendEventToPage(name: "fileerror", detail: ["message": message])
    }

    private static func diagnosticIntakeCategory(for error: Error) -> String {
        if let containerErr = error as? OpusSharedContainerError {
            switch containerErr {
            case .emptyFile:
                return "empty-file"
            case .streamOpenFailed:
                return "stream-open-failed"
            case .streamWriteFailed:
                return "storage-full"
            case .containerUnavailable:
                return "container-unavailable"
            case .outsideContainer:
                return "outside-container"
            case .protectedMedia:
                return "protected-media"
            case .unsupportedFile:
                return "unsupported-file"
            }
        }
        if OpusSharedContainer.isOutOfSpaceError(error) {
            return "storage-full"
        }
        return "read-failed"
    }

    func reportFileIntakeError(_ error: Error) {
        guard let message = OpusIntakeRules.intakeErrorMessage(for: error) else { return }
        diagnosticsStore.record(kind: "intake", detail: Self.diagnosticIntakeCategory(for: error))
        reportIntakeMessage(message)
    }

    func consumePendingSharedBatches(batchId: String? = nil) {
        if let batchId, !batchId.isEmpty {
            returnedBatchIds.remove(batchId)
            if !sharedFiles.values.contains(where: { $0.batchId == batchId }) && !pendingSpecificBatchIds.contains(batchId) {
                pendingSpecificBatchIds.append(batchId)
            }
        } else {
            returnedBatchIds.removeAll()
            pendingSharedBatchScan = true
        }
        flushPendingSharedBatchesIfReady()
    }

    private func flushPendingSharedBatchesIfReady() {
        guard controlStore.isPageReady else { return }
        guard !isRestoreResolutionInFlight, !isSourceReturning else { return }
        guard pendingSharedBatchScan || !pendingSpecificBatchIds.isEmpty else { return }

        if !didRecoverInterruptedClaims {
            didRecoverInterruptedClaims = true
            OpusSharedContainer.recoverInterruptedClaims(overrideRoot: sharedInboxRootOverride)
        }

        while controlStore.state.hasQueuedFile != true, !fileStore.holdsUnreadImport {
            if !pendingSpecificBatchIds.isEmpty {
                _ = drainSharedContainer(batchId: pendingSpecificBatchIds.removeFirst())
            } else if pendingSharedBatchScan {
                pendingSharedBatchScan = drainSharedContainer(batchId: nil)
            } else {
                return
            }
        }
    }

    private func releaseSharedFile(_ shared: (batchId: String, url: URL), wasOpened: Bool) {
        if wasOpened {
            OpusSharedContainer.finishBatch(shared.batchId, overrideRoot: sharedInboxRootOverride)
            try? FileManager.default.removeItem(at: shared.url)
            return
        }
        OpusSharedContainer.returnBatch(shared.batchId, overrideRoot: sharedInboxRootOverride)
        if controlStore.state.hasQueuedFile == true {
            pendingSharedBatchScan = true
        } else {
            returnedBatchIds.insert(shared.batchId)
        }
    }

    private func returnSharedFiles() {
        for shared in sharedFiles.values {
            OpusSharedContainer.returnBatch(shared.batchId, overrideRoot: sharedInboxRootOverride)
        }
        sharedFiles.removeAll()
    }

    private func drainSharedContainer(batchId: String?) -> Bool {
        var primaryDescriptor: OpusImportedFileDescriptor?

        OpusSharedContainer.receivePendingBatches(batchId: batchId, overrideRoot: sharedInboxRootOverride) { entry, manifest in
            if returnedBatchIds.contains(manifest.batchId) {
                throw CancellationError()
            }

            let inferredUTType = UTType(mimeType: entry.item.mimeType)?.identifier
            do {
                try OpusSharedContainer.validateSupportedMedia(
                    url: entry.url,
                    preferredName: entry.item.originalName,
                    typeIdentifier: inferredUTType
                )
            } catch {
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
                ignoredCount: manifest.ignoredCount
            )
            sharedFiles[descriptor.token] = (batchId: manifest.batchId, url: entry.url)
            importedSharedItemIds.append(entry.item.id)
            primaryDescriptor = descriptor
        }

        if var descriptor = primaryDescriptor {
            descriptor.queueIfOpen = true
            let willQueueBehindActiveMedia = OpusIntakeRules.queuesBehindActiveMedia(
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
        }
        return primaryDescriptor != nil
    }

    func resolveAvailablePresenter() async -> UIViewController? {
        guard let root = presentingController, root.viewIfLoaded?.window != nil else { return nil }
        for tick in 0..<25 {
            guard root.viewIfLoaded?.window != nil else { return nil }
            guard let presented = root.presentedViewController else {
                return root
            }
            if !presented.isBeingDismissed {
                let hasOwnPersistentModal = activeDocumentDelegate != nil || activePhotosDelegate != nil || activeExportGate != nil || activeFolderPicker?.isPresenting == true
                if hasOwnPersistentModal || tick >= 8 {
                    return nil
                }
            }
            try? await Task.sleep(nanoseconds: 20_000_000)
        }
        return (root.presentedViewController == nil && root.viewIfLoaded?.window != nil) ? root : nil
    }

    private func presentPhotosPicker(
        on host: UIViewController,
        filter: PHPickerFilter,
        mode: PhotosVideoContinuationDelegate.Mode,
        completion: @escaping @MainActor (PhotosVideoContinuationDelegate.Outcome) -> Void
    ) {
        var config = PHPickerConfiguration()
        config.filter = filter
        config.selectionLimit = 1
        config.preferredAssetRepresentationMode = .current

        let picker = PHPickerViewController(configuration: config)
        let delegate = PhotosVideoContinuationDelegate(mode: mode) { [weak self] outcome in
            self?.activePhotosDelegate = nil
            completion(outcome)
        }
        activePhotosDelegate = delegate
        picker.delegate = delegate
        picker.presentationController?.delegate = delegate
        host.present(picker, animated: true)
    }

    private func presentDocumentPicker(
        _ picker: UIDocumentPickerViewController,
        on host: UIViewController,
        completion: @escaping @MainActor ([URL]) -> Void
    ) {
        let delegate = DocumentPickerContinuationDelegate { [weak self] urls in
            self?.activeDocumentDelegate = nil
            completion(urls)
        }
        activeDocumentDelegate = delegate
        picker.delegate = delegate
        picker.presentationController?.delegate = delegate
        host.present(picker, animated: true)
    }

    private func presentInputPicker(source: String) async throws {
        guard let host = await resolveAvailablePresenter() else { return }
        switch source {
        case "photos":
            let stagingRoot = fileStore.workspaceURL
            presentPhotosPicker(on: host, filter: .videos, mode: .video(stagingRoot: stagingRoot)) { [weak self] outcome in
                guard let self else { return }
                switch outcome {
                case .cancelled, .unsupportedArtwork, .artwork:
                    break
                case .unsupportedVideo:
                    self.reportIntakeMessage(OpusIntakeRules.photosVideoErrorMessage())
                case .video(let latch, let token):
                    self.startPhotosVideoImport(latch: latch, token: token, stagingRoot: stagingRoot)
                }
            }

        case "artwork.photos":
            presentPhotosPicker(on: host, filter: .images, mode: .artwork) { [weak self] outcome in
                guard let self else { return }
                switch outcome {
                case .cancelled, .unsupportedVideo, .video:
                    break
                case .unsupportedArtwork:
                    self.controlStore.publishNativeArtworkStatus(OpusIntakeRules.artworkErrorMessage(fromPhotos: true))
                case .artwork(let latch, let token):
                    self.artworkImportTask?.cancel()
                    self.artworkImportTask = Task { @MainActor [weak self] in
                        await self?.completeArtworkImport(latch: latch, token: token)
                    }
                }
            }

        case "artwork":
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.image], asCopy: true)
            picker.allowsMultipleSelection = false
            presentDocumentPicker(picker, on: host) { [weak self] urls in
                guard let self, let first = urls.first else { return }
                self.artworkImportTask?.cancel()
                self.artworkImportTask = Task { @MainActor [weak self] in
                    let payload = await Task.detached(priority: .userInitiated) {
                        Self.consumeCopiedArtworkFile(at: first)
                    }.value
                    guard let self, !Task.isCancelled else { return }
                    guard let payload else {
                        self.controlStore.publishNativeArtworkStatus(OpusIntakeRules.artworkErrorMessage(fromPhotos: false))
                        return
                    }
                    self.bridge.sendArtworkToPage(data: payload.data, fileName: payload.fileName, mimeType: payload.mimeType)
                }
            }

        default:
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: OpusSharedContainer.pickerContentTypes, asCopy: false)
            picker.allowsMultipleSelection = false
            presentDocumentPicker(picker, on: host) { [weak self] urls in
                guard let self, let first = urls.first else { return }
                let scoped = self.securityScope.startAccess(first)
                self.openPickedExternalFileURL(first, alreadySecurityScoped: scoped)
            }
        }
    }

    nonisolated static let maxArtworkBytes: Int64 = 20 * 1024 * 1024
    nonisolated static let maxArtworkSide: Int = 16_384
    nonisolated static let maxArtworkPixels: Int64 = 16_777_216
    nonisolated static let maxFullDecodeArtworkSide: Int = 8_192
    nonisolated static let maxStreamingDownsamplePixels: Int64 = 100_000_000
    nonisolated static let maxStreamingDownsampleSide: Int = 65_535
    nonisolated static let maxTiledHEICTilePixels: Int64 = 4_194_304
    nonisolated static let downsampledArtworkMaxSide: Int = 3_000

    nonisolated static func canDownsampleArtworkWhileDecoding(
        sourceType: String?,
        imageCount: Int,
        properties: [CFString: Any],
        pngInterlacedHeader: Bool = false
    ) -> Bool {
        guard imageCount == 1 else { return false }
        let normalized = (sourceType ?? "").lowercased()
        if normalized == "public.jpeg" || normalized == "public.jpg" {
            return true
        }
        if normalized == "public.png" {
            if pngInterlacedHeader { return false }
            if let pngDict = properties[kCGImagePropertyPNGDictionary] as? [CFString: Any] {
                let interlace = (pngDict[kCGImagePropertyPNGInterlaceType] as? NSNumber)?.intValue ?? 0
                if interlace != 0 { return false }
                if pngDict[kCGImagePropertyAPNGDelayTime] != nil { return false }
            }
            return true
        }
        if normalized == "public.heic" || normalized == "public.heif" {
            if let tiffDict = properties[kCGImagePropertyTIFFDictionary] as? [CFString: Any],
               let tileW = (tiffDict[kCGImagePropertyTIFFTileWidth] as? NSNumber)?.intValue,
               let tileH = (tiffDict[kCGImagePropertyTIFFTileLength] as? NSNumber)?.intValue,
               tileW > 0, tileH > 0 {
                return Int64(tileW) * Int64(tileH) <= maxTiledHEICTilePixels
            }
            if let heifDict = properties["{HEIF}" as CFString] as? [String: Any],
               let tileW = (heifDict["TileWidth"] as? NSNumber)?.intValue,
               let tileH = (heifDict["TileLength"] as? NSNumber)?.intValue,
               tileW > 0, tileH > 0 {
                return Int64(tileW) * Int64(tileH) <= maxTiledHEICTilePixels
            }
            return false
        }
        return false
    }

    nonisolated static func isArtworkWithinDecodeBudget(
        pixelWidth: Int,
        pixelHeight: Int,
        canStreamDownsample: Bool
    ) -> Bool {
        guard pixelWidth > 0, pixelHeight > 0 else { return false }
        let pixels = Int64(pixelWidth) * Int64(pixelHeight)
        if canStreamDownsample {
            return pixelWidth <= maxStreamingDownsampleSide
                && pixelHeight <= maxStreamingDownsampleSide
                && pixels <= maxStreamingDownsamplePixels
        }
        return pixelWidth <= maxFullDecodeArtworkSide
            && pixelHeight <= maxFullDecodeArtworkSide
            && pixels <= maxArtworkPixels
    }

    nonisolated static func consumeCopiedArtworkFile(at url: URL) -> (data: Data, fileName: String, mimeType: String)? {
        defer { try? FileManager.default.removeItem(at: url) }
        return prepareArtworkPayload(from: url)
    }

    nonisolated static func prepareArtworkPayload(from url: URL) -> (data: Data, fileName: String, mimeType: String)? {
        let scoped = url.startAccessingSecurityScopedResource()
        defer {
            if scoped { url.stopAccessingSecurityScopedResource() }
        }

        guard let attrs = Log.io.catching("read artwork attributes", { try FileManager.default.attributesOfItem(atPath: url.path) }),
              let fileType = attrs[.type] as? FileAttributeType,
              fileType == .typeRegular,
              let sizeNumber = attrs[.size] as? NSNumber else {
            return nil
        }
        let byteCount = sizeNumber.int64Value
        guard byteCount > 0 else { return nil }

        guard let handle = Log.io.catching("open artwork header", { try FileHandle(forReadingFrom: url) }) else { return nil }
        let headerData = Log.io.catchingOptional("read artwork header", { try handle.read(upToCount: 33) }) ?? Data()
        try? handle.close()
        let header = [UInt8](headerData)

        let pngSig: [UInt8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]
        let ihdrSig: [UInt8] = [0x49, 0x48, 0x44, 0x52]
        let jpegSig: [UInt8] = [0xFF, 0xD8, 0xFF]
        let riffSig: [UInt8] = [0x52, 0x49, 0x46, 0x46]
        let webpSig: [UInt8] = [0x57, 0x45, 0x42, 0x50]

        var pngHeaderInterlaced = false
        if header.starts(with: pngSig), header.count >= 29, Array(header[12..<16]) == ihdrSig {
            let w0 = UInt32(header[16]) * 16_777_216
            let w1 = UInt32(header[17]) * 65_536
            let w2 = UInt32(header[18]) * 256
            let w3 = UInt32(header[19])
            let h0 = UInt32(header[20]) * 16_777_216
            let h1 = UInt32(header[21]) * 65_536
            let h2 = UInt32(header[22]) * 256
            let h3 = UInt32(header[23])
            let ihdrWidth = Int(w0 + w1 + w2 + w3)
            let ihdrHeight = Int(h0 + h1 + h2 + h3)
            pngHeaderInterlaced = header[28] != 0
            if !isArtworkWithinDecodeBudget(
                pixelWidth: ihdrWidth,
                pixelHeight: ihdrHeight,
                canStreamDownsample: !pngHeaderInterlaced
            ) {
                return nil
            }
        }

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
        guard let imageSource = CGImageSourceCreateWithURL(url as CFURL, sourceOptions as CFDictionary) else {
            return nil
        }
        let imageCount = CGImageSourceGetCount(imageSource)
        guard imageCount >= 1,
              let props = CGImageSourceCopyPropertiesAtIndex(imageSource, 0, sourceOptions as CFDictionary) as? [CFString: Any] else {
            return nil
        }
        let pixelWidth = (props[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue ?? 0
        let pixelHeight = (props[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue ?? 0
        let hasAlpha = (props[kCGImagePropertyHasAlpha] as? Bool) ?? false
        let sourceType = CGImageSourceGetType(imageSource) as String?
        let canStream = canDownsampleArtworkWhileDecoding(
            sourceType: sourceType,
            imageCount: imageCount,
            properties: props,
            pngInterlacedHeader: pngHeaderInterlaced
        )
        guard isArtworkWithinDecodeBudget(
            pixelWidth: pixelWidth,
            pixelHeight: pixelHeight,
            canStreamDownsample: canStream
        ) else {
            return nil
        }

        let exceedsDirectLimit = pixelWidth > maxFullDecodeArtworkSide
            || pixelHeight > maxFullDecodeArtworkSide
            || (Int64(pixelWidth) * Int64(pixelHeight)) > maxArtworkPixels

        let isTurned = ((props[kCGImagePropertyOrientation] as? NSNumber)?.intValue ?? 1) != 1
        let saysWhere = props[kCGImagePropertyGPSDictionary] != nil

        if let directMime,
           !isTurned,
           !saysWhere,
           byteCount <= maxArtworkBytes,
           !exceedsDirectLimit,
           imageCount == 1,
           !pngHeaderInterlaced,
           (directMime != "image/png" || canStream) {
            guard let data = Log.io.catching("read direct artwork", { try Data(contentsOf: url, options: [.mappedIfSafe]) }) else { return nil }
            return (data, url.lastPathComponent, directMime)
        }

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

    struct PreparedArtworkPayload: Sendable {
        let data: Data
        let fileName: String
        let mimeType: String
    }

    nonisolated static func beginArtworkLoadFromPhotosProvider(
        _ provider: NSItemProvider
    ) -> (latch: OpusAsyncLatch<PreparedArtworkPayload>, token: OpusCancellationToken)? {
        let imageType = UTType.image.identifier
        guard provider.hasItemConformingToTypeIdentifier(imageType) else {
            return nil
        }
        let suggested = provider.suggestedName
        let token = OpusCancellationToken()
        let latch = OpusAsyncLatch<PreparedArtworkPayload>()
        let progress = provider.loadFileRepresentation(forTypeIdentifier: imageType) { tempURL, error in
            if token.isCanceled {
                latch.resolve(.failure(CancellationError()))
                return
            }
            if let error {
                latch.resolve(.failure(error))
                return
            }
            guard let tempURL,
                  let prepared = Self.prepareArtworkPayload(from: tempURL) else {
                latch.resolve(.failure(OpusFileStoreError.readFailed))
                return
            }
            let finalName = OpusIntakeRules.resolvedArtworkFileName(
                suggestedName: suggested,
                preparedFileName: prepared.fileName
            )
            latch.resolve(.success(PreparedArtworkPayload(
                data: prepared.data,
                fileName: finalName,
                mimeType: prepared.mimeType
            )))
        }
        token.attach(progress)
        return (latch, token)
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

    private func completeArtworkImport(
        latch: OpusAsyncLatch<PreparedArtworkPayload>,
        token: OpusCancellationToken
    ) async {
        do {
            let payload = try await latch.wait(cancelling: token)
            guard !Task.isCancelled else { return }
            bridge.sendArtworkToPage(data: payload.data, fileName: payload.fileName, mimeType: payload.mimeType)
        } catch {
            guard !OpusIntakeRules.isCancellation(error) else { return }
            controlStore.publishNativeArtworkStatus(OpusIntakeRules.artworkErrorMessage(fromPhotos: true))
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
        let stagingRoot = fileStore.workspaceURL
        let started = OpusSharedContainer.beginStagingFromItemProvider(
            provider,
            typeIdentifier: movieType,
            overrideRoot: stagingRoot
        )
        startPhotosVideoImport(latch: started.latch, token: started.token, stagingRoot: stagingRoot)
    }

    private func stageAndImportExternalLatch(
        latch: OpusAsyncLatch<OpusSharedInboxItem>,
        token: OpusCancellationToken,
        stagingRoot: URL,
        ignoredCount: Int = 0,
        onError: @escaping @MainActor (Error) -> Void
    ) {
        restoreOpenFileTask?.cancel()
        restoreOpenFileTask = nil
        isRestoreResolutionInFlight = false
        externalOpenTask?.cancel()
        externalOpenGeneration += 1
        isExternalOpenInFlight = true
        let expectedGeneration = externalOpenGeneration

        externalOpenTask = Task { @MainActor [weak self] in
            defer {
                if let self, self.externalOpenGeneration == expectedGeneration {
                    self.isExternalOpenInFlight = false
                }
            }
            do {
                let stagedItem = try await latch.wait(cancelling: token)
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
                onError(error)
            }
        }
    }

    private func startPhotosVideoImport(
        latch: OpusAsyncLatch<OpusSharedInboxItem>,
        token: OpusCancellationToken,
        stagingRoot: URL
    ) {
        stageAndImportExternalLatch(latch: latch, token: token, stagingRoot: stagingRoot) { [weak self] error in
            self?.reportIntakeMessage(OpusIntakeRules.photosVideoErrorMessage(for: error))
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
            let stagingRoot = fileStore.workspaceURL
            let started = OpusSharedContainer.beginStagingFromItemProvider(
                provider,
                typeIdentifier: typeIdentifier,
                overrideRoot: stagingRoot
            )
            stageAndImportExternalLatch(
                latch: started.latch,
                token: started.token,
                stagingRoot: stagingRoot,
                ignoredCount: ignoredCount
            ) { [weak self] error in
                self?.reportFileIntakeError(error)
            }
        }
    }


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
            presentDocumentPicker(exporter, on: host) { urls in
                if urls.isEmpty {
                    Task.detached(priority: .utility) {
                        store.cleanUpExportSlot(token: token)
                    }
                }
                continuation.resume(returning: !urls.isEmpty)
            }
        }
    }

    func clearConfiguredOutputFolder() {
        automaticSaveTask?.cancel()
        automaticSaveTask = nil
        outputFolderStore?.clear()
        controlStore.setOutputFolderName(nil)
        controlStore.clearAutomaticSaveReceipt()
    }

    func selectOutputFolderURL(
        _ folderURL: URL,
        securityScoped: Bool = true,
        alreadySecurityScoped: Bool = false,
        retryCompletedOutput: Bool = false
    ) async {
        guard let folderStore = outputFolderStore else { return }
        do {
            let folderName = try await Task.detached(priority: .userInitiated) {
                try folderStore.selectFolder(
                    folderURL,
                    securityScoped: securityScoped,
                    alreadySecurityScoped: alreadySecurityScoped
                )
            }.value
            controlStore.setOutputFolderName(folderName)
            controlStore.clearAutomaticSaveReceipt()
            if retryCompletedOutput, controlStore.hasCompletedOutput {
                lastAutoSavedOutputToken = nil
                scheduleAutomaticOutputFolderSaveIfNeeded(controlStore.state)
                await waitForAutomaticSaveIfNeeded()
            }
        } catch {
            if retryCompletedOutput && controlStore.hasCompletedOutput {
                controlStore.recordAutomaticFolderSaveFailure(error.localizedDescription)
            } else {
                controlStore.publishNativeStatus(error.localizedDescription, isError: true)
            }
        }
    }

    private func chooseOutputFolderFromPicker(retryCompletedOutput: Bool) async {
        guard outputFolderStore != nil else { return }
        guard !controlStore.isConverting, !controlStore.isPreparingImport else { return }
        if controlStore.activeSheet == .outputSettings {
            controlStore.activeSheet = nil
            try? await Task.sleep(nanoseconds: 250_000_000)
        }
        guard let host = await resolveAvailablePresenter() else { return }
        let coordinator = OpusFolderPickerCoordinator()
        activeFolderPicker = coordinator
        coordinator.present(on: host) { [weak self] pickedURL in
            guard let self else { return }
            self.activeFolderPicker = nil
            guard let pickedURL else { return }
            Task { @MainActor [weak self] in
                await self?.selectOutputFolderURL(
                    pickedURL,
                    securityScoped: true,
                    alreadySecurityScoped: false,
                    retryCompletedOutput: retryCompletedOutput
                )
            }
        }
    }

    func scheduleAutomaticOutputFolderSaveIfNeeded(_ snapshot: ControlStateSnapshot) {
        guard let folderStore = outputFolderStore,
              folderStore.hasSavedFolder else {
            return
        }
        guard snapshot.phase == "done",
              !snapshot.busy,
              let token = snapshot.document.outputToken,
              !token.isEmpty else {
            return
        }
        guard token != lastAutoSavedOutputToken else { return }
        lastAutoSavedOutputToken = token

        let preferredName = snapshot.document.outputName
        let expectedSize = snapshot.document.outputBytes
        let store = fileStore
        automaticSaveTask?.cancel()
        automaticSaveTask = Task { @MainActor [weak self] in
            let outcome: Result<OpusSavedFolderReceipt, Error> = await Task.detached(priority: .userInitiated) {
                do {
                    let receipt = try folderStore.saveSealedOutput(
                        token: token,
                        preferredName: preferredName,
                        expectedSize: expectedSize,
                        fileStore: store
                    )
                    return .success(receipt)
                } catch {
                    return .failure(error)
                }
            }.value
            if case .success = outcome {
                store.forgetFinishedOutput(token: token)
            }
            guard let self, !Task.isCancelled else { return }
            guard self.controlStore.state.document.outputToken == token else { return }
            switch outcome {
            case .success(let receipt):
                self.controlStore.setOutputFolderName(receipt.folderName)
                self.controlStore.recordAutomaticFolderSave(
                    folderName: receipt.folderName,
                    fileName: receipt.fileName
                )
                self.controlStore.recordExportSuccess()
                self.forgetSavedFile()
                self.notificationCoordinator.notifyCompletionIfBackgrounded(
                    outputName: receipt.fileName,
                    folderName: receipt.folderName
                )
            case .failure(let error):
                self.controlStore.recordAutomaticFolderSaveFailure(error.localizedDescription)
                self.notificationCoordinator.notifyFailureIfBackgrounded(
                    body: "Tap to retry or choose another output folder."
                )
            }
        }
    }

    private func holdBackgroundTimeUntilDelivered(_ coordinator: OpusBackgroundCoordinator) {
        let hold = coordinator.holdBackgroundTime()
        Task { @MainActor [weak self] in
            for _ in 0..<60 {
                guard let self, self.controlStore.state.phase != "done" || self.controlStore.state.busy else { break }
                try? await Task.sleep(nanoseconds: 50_000_000)
            }
            await self?.waitForAutomaticSaveIfNeeded()
            await self?.notificationCoordinator.waitForPendingTasks()
            coordinator.releaseBackgroundTime(hold)
        }
    }

    func waitForAutomaticSaveIfNeeded() async {
        await automaticSaveTask?.value
    }

    func observeNotificationTransitions(_ snapshot: ControlStateSnapshot) {
        let prevPhase = previousNotificationPhase
        let prevExpired = previousNotificationExpired
        let nextPhase = snapshot.phase
        let nextExpired = snapshot.background?.expired == true
        previousNotificationPhase = nextPhase
        previousNotificationExpired = nextExpired

        if nextPhase == "converting" && prevPhase != "converting" {
            notificationCoordinator.noteConversionStarted()
            return
        }
        if nextExpired && !prevExpired {
            notificationCoordinator.notifyFailureIfBackgrounded(
                body: snapshot.background?.message ?? ""
            )
            return
        }
        if nextPhase == "done" && prevPhase != "done" {
            if outputFolderStore?.hasSavedFolder != true {
                let outputName = (snapshot.document.outputName ?? "").isEmpty
                    ? snapshot.document.name
                    : (snapshot.document.outputName ?? "")
                notificationCoordinator.notifyCompletionIfBackgrounded(
                    outputName: outputName,
                    folderName: nil
                )
            }
            return
        }
        if prevPhase == "converting" && nextPhase != "converting" && nextPhase != "done" && snapshot.statusKind == "error" {
            notificationCoordinator.notifyFailureIfBackgrounded(
                body: snapshot.statusText ?? ""
            )
        }
    }


    nonisolated static func defaultShortcutOutputsDirectory() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("OpusShortcutOutputs", isDirectory: true)
    }

    @discardableResult
    nonisolated static func sweepStaleShortcutOutputs(
        in directory: URL = OpusSessionController.defaultShortcutOutputsDirectory(),
        minimumAgeSeconds: TimeInterval = 86_400
    ) -> Int {
        guard FileManager.default.fileExists(atPath: directory.path), let entries = Log.io.catching("list shortcut outputs", { try FileManager.default.contentsOfDirectory(
            at: directory,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) }) else {
            return 0
        }
        let now = Date()
        var removed = 0
        for entry in entries {
            if minimumAgeSeconds > 0,
               let attrs = Log.io.catching("read shortcut output attributes", { try FileManager.default.attributesOfItem(atPath: entry.path) }),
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
        OpusSharedContainer.applyBackgroundProtection(at: tempInputURL)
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
    static var traceConversionForTesting = false
    #endif
    private func trace(_ step: String) {
        #if DEBUG
        if Self.traceConversionForTesting {
            print("OPUS_RUN \(step) phase=\(controlStore.state.phase) busy=\(controlStore.state.busy)")
        }
        #endif
    }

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
        OpusSharedContainer.applyBackgroundProtection(at: tempInputURL)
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

        let safeName = OpusSharedContainer.sanitizeFileName(filename)
        let scoped = !deleteSourceWhenDone && securityScope.startAccess(sourceURL)
        let opened: OpusSharedContainer.CoordinatedOpenMedia
        do {
            opened = try await Task.detached(priority: .userInitiated) {
                try OpusSharedContainer.openCoordinatedReadableMedia(sourceURL, preferredName: safeName)
            }.value
        } catch {
            if scoped { securityScope.stopAccess(sourceURL) }
            reportFileIntakeError(error)
            throw error
        }
        try importExternalFileURL(
            opened.readableURL,
            preferredName: safeName,
            securityScoped: false,
            alreadySecurityScoped: scoped,
            securityScopeURL: sourceURL,
            deleteWhenReleased: deleteSourceWhenDone,
            preopenedDescriptor: opened.fileDescriptor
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

            audioSessionCoordinator.beginConversion()
            defer { audioSessionCoordinator.finishConversion() }

            let convertReply = await controlStore.invoke("convert")
            trace("convert ok=\(convertReply.ok) reason=\(convertReply.reason ?? "nil")")
            for _ in 0..<72_000 {
                let waitingOnPhase = controlStore.state.phase == "converting"
                let waitingOnToken = convertReply.ok && (controlStore.state.document.outputToken ?? "").isEmpty
                    && controlStore.state.phase != "error" && controlStore.state.statusKind != "error"
                if !waitingOnPhase && !waitingOnToken { break }
                try await Task.sleep(nanoseconds: 25_000_000)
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
            await Task { @MainActor in
                if controlStore.isBusy {
                    _ = await controlStore.invoke("cancel")
                    for _ in 0..<200 where controlStore.isBusy {
                        try? await Task.sleep(nanoseconds: 25_000_000)
                    }
                }
                _ = fileStore.abortUnsealedOutputs()
                if !controlStore.isBusy {
                    _ = await controlStore.invoke("input.reset")
                }
            }.value
            if deleteSourceWhenDone {
                try? FileManager.default.removeItem(at: sourceURL)
            }
            throw error
        }
    }
}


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
            let rootView = OpusRootContainerView(
                store: session.controlStore,
                appVersion: session.schemeHandler.manifest.marketingVersion,
                mplNoticeText: session.schemeHandler.noticeText(named: "MPL-2.0.txt") ?? "",
                thirdPartyNoticesText: session.schemeHandler.noticeText(named: "THIRD_PARTY_NOTICES.txt") ?? "",
                diagnosticsStore: session.diagnosticsStore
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
        Task { @MainActor [weak self] in
            self?.runPostFirstFrameBootstrap()
        }
    }

    private func runPostFirstFrameBootstrap() {
        if !session.hasStartedEngineLoad {
            session.startLoadingEnginePageAsync()
        }
        #if DEBUG
        let session = self.session
        let env = ProcessInfo.processInfo.environment
        if env["OPUS_SAMPLE_AUDIO"] == "1" {
            let sampleSeconds = max(1, min(36_000, Int(env["OPUS_SAMPLE_SECONDS"] ?? "") ?? 24))
            let queueShareAfterReady = env["OPUS_SIMULATE_QUEUED_SHARE"] == "1"
            let memoryWarnAfterReady = env["OPUS_SIMULATE_MEMORY_WARNING_AFTER_READY"] == "1"
            let crashWebAfterReady = env["OPUS_SIMULATE_WEB_CRASH_AFTER_READY"] == "1"
            let sampleTask = Task.detached(priority: .utility) {
                OpusSampleAudio.write(seconds: sampleSeconds)
            }
            Task { @MainActor [weak self, session] in
                await Log.engine.catchingAsync("wait engine ready for sample", { try await session.waitUntilEngineReady() })
                guard let url = await sampleTask.value else { return }
                Log.io.catching("import sample audio", { try session.importExternalFileURL(url, preferredName: env["OPUS_SAMPLE_NAME"] ?? "Evening Walk.wav", securityScoped: false, deleteWhenReleased: true) })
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
                        if let staged = Log.io.catching("stage sample shared file", { try OpusSharedContainer.stageFileStreaming(
                            from: sharedURL,
                            preferredName: "Shared Voice Memo.wav",
                            mimeType: "audio/wav",
                            typeIdentifier: UTType.wav.identifier
                        ) }),
                        let batch = Log.io.catching("write sample shared manifest", { try OpusSharedContainer.writeBatchManifest(items: [staged], ignoredCount: 0) }) {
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
                if let staged = Log.io.catching("stage batch shared file", { try OpusSharedContainer.stageFileStreaming(
                    from: sharedURL,
                    preferredName: "Field Note.wav",
                    mimeType: "audio/wav",
                    typeIdentifier: UTType.wav.identifier
                ) }),
                let batch = Log.io.catching("write batch shared manifest", { try OpusSharedContainer.writeBatchManifest(items: [staged], ignoredCount: 1) }) {
                    session.consumePendingSharedBatches(batchId: batch.batchId)
                }
            }
        } else if env["OPUS_SAMPLE_PROTECTED"] == "1" {
            Task { @MainActor [session] in
                let protectedURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("sample-protected-\(UUID().uuidString).m4p")
                Log.io.catching("write protected fixture", { try Data("protected-track".utf8).write(to: protectedURL) })
                _ = Log.io.catching("import protected fixture", { try session.importExternalFileURL(protectedURL, preferredName: "Purchased Song.m4p", securityScoped: false, deleteWhenReleased: true) })
                try? FileManager.default.removeItem(at: protectedURL)
            }
        } else if env["OPUS_SAMPLE_ERROR"] == "1" {
            Task { @MainActor [session] in
                let badURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("sample-error-\(UUID().uuidString).pdf")
                Log.io.catching("write invalid fixture", { try Data("%PDF-1.7\n".utf8).write(to: badURL) })
                _ = Log.io.catching("import invalid fixture", { try session.importExternalFileURL(badURL, preferredName: "Contract.pdf", securityScoped: false, deleteWhenReleased: true) })
                try? FileManager.default.removeItem(at: badURL)
            }
        } else if env["OPUS_SAMPLE_EMPTY"] == "1" {
            Task { @MainActor [session] in
                let emptyURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("sample-empty-\(UUID().uuidString).wav")
                Log.io.catching("write empty fixture", { try Data().write(to: emptyURL) })
                _ = Log.io.catching("import empty fixture", { try session.importExternalFileURL(emptyURL, preferredName: "Silence.wav", securityScoped: false, deleteWhenReleased: true) })
                try? FileManager.default.removeItem(at: emptyURL)
            }
        } else if env["OPUS_SAMPLE_VIDEO"] == "1" {
            let videoTask = Task.detached(priority: .utility) {
                OpusSampleAudio.writeVideo()
            }
            Task { @MainActor [session] in
                await Log.engine.catchingAsync("wait engine ready for video", { try await session.waitUntilEngineReady() })
                guard let url = await videoTask.value else { return }
                Log.io.catching("import sample video", { try session.importExternalFileURL(url, preferredName: "Evening Clip.mov", securityScoped: false, deleteWhenReleased: true) })
            }
        } else if env["OPUS_UI_TEST_OPEN_IN_PLACE"] == "1" {
            let sampleSeconds = max(1, min(36_000, Int(env["OPUS_SAMPLE_SECONDS"] ?? "") ?? 24))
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
                await Log.engine.catchingAsync("wait engine ready for open in place", { try await session.waitUntilEngineReady() })
                guard let externalURL = await fileTask.value else { return }
                let scoped = session.securityScope.startAccess(externalURL)
                session.openPickedExternalFileURL(externalURL, alreadySecurityScoped: scoped)
            }
        }
        #endif
    }

    override var canBecomeFirstResponder: Bool {
        false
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
            hasCompletedOutput: store.hasCompletedOutput,
            isBusy: store.isBusy,
            isConverting: store.isConverting,
            isInspecting: store.isInspecting,
            isPreparingImport: store.isPreparingImport,
            isConvertEnabled: store.isConvertEnabled,
            isPlaying: store.boolValue(for: "trim.play"),
            hasPresentedModal: presentedViewController != nil,
            hasActiveSheet: store.activeSheet != nil,
            isEditingText: Self.hasActiveTextInputResponder(in: view.window),
            canOpen: store.control("input.open")?.isEnabled ?? true,
            canConvert: store.control("convert")?.isEnabled == true,
            canSave: store.control("save")?.isEnabled == true,
            canCancel: store.control("cancel")?.isEnabled == true,
            canReset: store.control("input.reset")?.isEnabled == true,
            canTogglePlay: store.control("trim.play")?.isEnabled == true,
            canOpenOutputSettings: !store.isConverting && !store.isPreparingImport
                && (store.activeSheet == nil || store.activeSheet == .outputSettings)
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
            case .saveOutput:
                selector = #selector(handleSaveOutputKeyCommand(_:))
            case .openOutputSettings:
                selector = #selector(handleOutputSettingsKeyCommand(_:))
            case .cancelConversion, .cancelInspect, .cancelPreparingImport, .dismissSheet:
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

    @objc private func handleSaveOutputKeyCommand(_ sender: UIKeyCommand) {
        guard OpusButtonRules.canSaveOutputCommand(makeKeyCommandContext()) else { return }
        session.controlStore.trigger("save")
    }

    func performOutputSettingsKeyCommand() {
        guard OpusButtonRules.canOpenOutputSettingsCommand(makeKeyCommandContext()) else { return }
        let store = session.controlStore
        store.activeSheet = (store.activeSheet == .outputSettings) ? nil : .outputSettings
    }

    func performCancelOrDismissKeyCommand() {
        let store = session.controlStore
        switch OpusButtonRules.cancelOrDismissAction(makeKeyCommandContext()) {
        case .cancelPreparingImport:
            store.cancelPreparingImport()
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

    @objc private func handleOutputSettingsKeyCommand(_ sender: UIKeyCommand) {
        performOutputSettingsKeyCommand()
    }

    @objc private func handleCancelOrDismissKeyCommand(_ sender: UIKeyCommand) {
        performCancelOrDismissKeyCommand()
    }

    @objc private func handleTogglePreviewKeyCommand(_ sender: UIKeyCommand) {
        guard OpusButtonRules.canTogglePreviewCommand(makeKeyCommandContext()) else { return }
        let isPlaying = session.controlStore.boolValue(for: "trim.play")
        session.controlStore.trigger("trim.play", value: .bool(!isPlaying))
    }

    func dropInteraction(_ interaction: UIDropInteraction, canHandle session: any UIDropSession) -> Bool {
        guard OpusButtonRules.allowsDrop(nativeMode: self.session.nativeMode, isBusy: self.session.controlStore.isBusy || self.session.controlStore.isPreparingImport) else {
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
        if OpusButtonRules.allowsDrop(nativeMode: self.session.nativeMode, isBusy: self.session.controlStore.isBusy || self.session.controlStore.isPreparingImport) {
            self.session.controlStore.isDropTargeted = true
        }
    }

    func dropInteraction(_ interaction: UIDropInteraction, sessionDidUpdate session: any UIDropSession) -> UIDropProposal {
        guard OpusButtonRules.allowsDrop(nativeMode: self.session.nativeMode, isBusy: self.session.controlStore.isBusy || self.session.controlStore.isPreparingImport) else {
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
    private let completion: @MainActor ([URL]) -> Void
    private var finished = false

    init(completion: @escaping @MainActor ([URL]) -> Void) {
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

@MainActor
private final class PhotosVideoContinuationDelegate: NSObject, PHPickerViewControllerDelegate, UIAdaptivePresentationControllerDelegate {
    enum Mode: Sendable {
        case video(stagingRoot: URL)
        case artwork
    }

    enum Outcome: Sendable {
        case cancelled
        case unsupportedVideo
        case video(OpusAsyncLatch<OpusSharedInboxItem>, OpusCancellationToken)
        case unsupportedArtwork
        case artwork(OpusAsyncLatch<OpusSessionController.PreparedArtworkPayload>, OpusCancellationToken)
    }

    nonisolated let mode: Mode
    private let completion: @MainActor (Outcome) -> Void
    private var finished = false

    init(mode: Mode, completion: @escaping @MainActor (Outcome) -> Void) {
        self.mode = mode
        self.completion = completion
    }

    private func finishOnce(_ outcome: Outcome) {
        guard !finished else { return }
        finished = true
        completion(outcome)
    }

    nonisolated func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        let outcome: Outcome
        if let provider = results.first?.itemProvider {
            switch mode {
            case .video(let stagingRoot):
                if let movieType = OpusSharedContainer.preferredMovieTypeIdentifier(
                    registeredTypeIdentifiers: provider.registeredTypeIdentifiers,
                    hasConformingType: { provider.hasItemConformingToTypeIdentifier($0) }
                ) {
                    let started = OpusSharedContainer.beginStagingFromItemProvider(
                        provider,
                        typeIdentifier: movieType,
                        overrideRoot: stagingRoot
                    )
                    outcome = .video(started.latch, started.token)
                } else {
                    outcome = .unsupportedVideo
                }
            case .artwork:
                if let started = OpusSessionController.beginArtworkLoadFromPhotosProvider(provider) {
                    outcome = .artwork(started.latch, started.token)
                } else {
                    outcome = .unsupportedArtwork
                }
            }
        } else {
            outcome = .cancelled
        }

        Task { @MainActor [weak self] in
            picker.dismiss(animated: true)
            self?.finishOnce(outcome)
        }
    }

    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) {
        finishOnce(.cancelled)
    }

    func cancel() {
        finishOnce(.cancelled)
    }
}

