// SPDX-License-Identifier: AGPL-3.0-only
import CoreGraphics
import SwiftUI
import UIKit
import WebKit

@MainActor
private final class WeakScriptMessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: (any WKScriptMessageHandler)?
    init(target: any WKScriptMessageHandler) {
        self.target = target
        super.init()
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

enum WatercolorExternalLinkPolicy {
    private static let blockedHosts: Set<String> = [
        "buy.stripe.com",
        "checkout.stripe.com",
        "billing.stripe.com",
        "buymeacoffee.com",
        "www.buymeacoffee.com",
        "ko-fi.com",
        "www.ko-fi.com",
        "paypal.com",
        "www.paypal.com",
        "patreon.com",
        "www.patreon.com",
        "gumroad.com",
        "www.gumroad.com",
        "paddle.com",
        "www.paddle.com",
        "lemonsqueezy.com",
        "www.lemonsqueezy.com",
        "itch.io",
        "www.itch.io",
        "store.steampowered.com",
        "apps.microsoft.com",
        "play.google.com",
    ]

    private static let blockedRapierRoots: Set<String> = [
        "commercial",
        "watercolor",
        "pro",
        "pricing",
        "buy",
        "checkout",
        "store",
    ]

    private static func normalizedSegments(for rawPath: String) -> [String]? {
        let decoded = rawPath.removingPercentEncoding ?? rawPath
        guard !decoded.contains("\\") else { return nil }
        var resolved: [String] = []
        for rawPart in decoded.split(separator: "/", omittingEmptySubsequences: true) {
            let part = rawPart.lowercased()
            if part == "." { continue }
            if part == ".." {
                if !resolved.isEmpty { resolved.removeLast() }
                continue
            }
            resolved.append(part)
        }
        return resolved
    }

    static func isAllowed(_ raw: String) -> Bool {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: trimmed),
              let scheme = url.scheme?.lowercased() else {
            return false
        }
        if scheme == "mailto" {
            return true
        }
        guard scheme == "https",
              let host = url.host?.lowercased(),
              !host.isEmpty else {
            return false
        }
        if blockedHosts.contains(host) ||
            host.hasSuffix(".stripe.com") ||
            host.hasSuffix(".gumroad.com") ||
            host.hasSuffix(".paddle.com") ||
            host.hasSuffix(".lemonsqueezy.com") ||
            host.hasSuffix(".itch.io") {
            return false
        }
        if host == "rapier.website" || host.hasSuffix(".rapier.website") {
            guard let segments = normalizedSegments(for: url.path) else { return false }
            if let first = segments.first {
                let stem = first.hasSuffix(".html") ? String(first.dropLast(5))
                    : (first.hasSuffix(".htm") ? String(first.dropLast(4)) : first)
                if blockedRapierRoots.contains(first) || blockedRapierRoots.contains(stem) {
                    return false
                }
            }
        }
        return true
    }
}

@MainActor
final class WatercolorViewController: UIViewController, WKNavigationDelegate, WKUIDelegate, UIPencilInteractionDelegate, UIGestureRecognizerDelegate {
    private static let darkCanvasColor = UIColor(red: 0x14 / 255.0, green: 0x14 / 255.0, blue: 0x15 / 255.0, alpha: 1.0)
    private static let lightCanvasColor = UIColor(red: 0xfa / 255.0, green: 0xf9 / 255.0, blue: 0xf6 / 255.0, alpha: 1.0)

    let windowSlot: Int
    let assetServer: LocalAssetServer
    let documents: WatercolorDocuments
    let bridge: RapierBridge
    let controlStore: ControlStore
    private(set) var featureSwitches: WatercolorFeatureSwitches
    let haptics = WatercolorHaptics()

    private(set) var webView: WKWebView?
    private var nativeChromeContainer: PassThroughHostingView?
    private var nativeChromeHostingController: UIHostingController<NativeChromeContainerView>?
    private(set) var isDarkTheme: Bool = false
    private var hasExplicitPageTheme: Bool = false
    private var lastStatusBarCanvasDark: Bool?
    var keyboardBottomInset: CGFloat = 0
    private var lastPublishedInsetsSignature: String = ""
    private var startFailureView: UIView?
    nonisolated(unsafe) private var startRetryTask: Task<Void, Never>?
    nonisolated(unsafe) private var initialLaunchTask: Task<Void, Never>?
    nonisolated(unsafe) private var webProcessRecoveryTask: Task<Void, Never>?
    private(set) var initialLaunchInFlight = false
    private var assetServerRetryInFlight = false
    private var assetServerRetryQueued = false
    private let loadInitialPage: Bool
    static let maxProvisionalNavigationRetries = 2
    private(set) var pageLoaded = false
    private(set) var navigationInFlight = false
    private(set) var provisionalNavigationRetryCount = 0
    private var nativeChromeWatchdog: Task<Void, Never>?

    var isShowingStartFailure: Bool {
        startFailureView != nil
    }

    private var pencilInteraction: UIPencilInteraction?
    private var hoverRecognizer: UIHoverGestureRecognizer?
    private var touchObserver: PencilTouchObserverGestureRecognizer?
    private var cameraPinchRecognizer: UIPinchGestureRecognizer?
    private var cameraPanRecognizer: UIPanGestureRecognizer?
    var nativeCameraGestureActive: Bool = false
    private var nativeCameraLastScale: Double = 1.0
    private var nativeCameraLastPoint: CGPoint?
    private var hoverRingView: PencilHoverRingView?
    private var squeezeStripView: PencilSqueezeStripView?

    var cameraPinchGestureRecognizer: UIPinchGestureRecognizer? { cameraPinchRecognizer }
    var cameraPanGestureRecognizer: UIPanGestureRecognizer? { cameraPanRecognizer }

    private var isPencilHovering: Bool = false
    private var lastHoverSyncTimestamp: TimeInterval = 0
    private var lastPublishedPencilActive: Bool = false
    private var lastPublishedTwist: Int = -1
    private var lastPublishedSuppressTouch: Bool = false
    private var didReceiveTouchSinceResign: Bool = false

    #if DEBUG
    let uiTestMode: Bool
    private var waitingForCleanWebsiteData = false
    var uiTestStatusView: UIView?
    var uiTestButtons: [UIButton] = []
    var uiTestKeyboardEvents: [[String: Any]] = []
    var uiTestKeyboardEventSequence = 0
    var uiTestNavigationEvents: [[String: Any]] = []
    var uiTestNavigationEventSequence = 0
    var uiTestLastPageStatus: [String: Any] = [:]
    var uiTestStatusReadInFlight = false
    var uiTestStatusReadSequence = 0
    var uiTestStatusReadError = ""
    nonisolated(unsafe) var uiTestPollTask: Task<Void, Never>?
    #else
    private let uiTestMode: Bool = false
    #endif

    init(
        windowSlot: Int = 1,
        defaults: UserDefaults = .standard,
        assetServer: LocalAssetServer? = nil,
        loadInitialPage: Bool = true
    ) throws {
        self.windowSlot = windowSlot
        self.loadInitialPage = loadInitialPage
        self.featureSwitches = WatercolorFeatureSwitches(defaults: defaults)
        #if DEBUG
        self.uiTestMode = ProcessInfo.processInfo.arguments.contains("-UITestMode")
        #endif
        let server: LocalAssetServer
        if let assetServer {
            server = assetServer
        } else {
            server = try LocalAssetServer.shared()
        }
        let docsOwner = WatercolorDocuments(windowSlot: windowSlot, defaults: defaults)
        self.assetServer = server
        self.documents = docsOwner
        let bridgeInstance = RapierBridge(
            windowSlot: windowSlot,
            carriedParts: server.manifest.carriedParts,
            assetServer: server,
            documents: docsOwner
        )
        bridgeInstance.nativeChromeEnabled = self.featureSwitches.nativeInterface
        let ctrlStore = ControlStore { [weak bridgeInstance] id, value, reqId in
            guard let bridgeInstance else {
                return ControlInvokeResult(requestId: reqId, ok: false, value: nil, reason: "unavailable")
            }
            return await bridgeInstance.invokeControl(id: id, value: value, requestId: reqId)
        }
        bridgeInstance.controlStore = ctrlStore
        self.bridge = bridgeInstance
        self.controlStore = ctrlStore
        super.init(nibName: nil, bundle: nil)
        self.documents.presenter = self
        self.bridge.hostController = self
        WatercolorIntentDispatcher.shared.activeStore = ctrlStore
        #if DEBUG
        ctrlStore.onUITestStateChanged = { [weak self] in
            self?.publishUITestStatus()
        }
        #endif
        self.documents.onSaveConfirmed = { [weak self] fileName in
            guard let self else { return }
            self.haptics.notifySuccess()
            self.announceForVoiceOver("Saved \(fileName)")
            #if DEBUG
            if self.uiTestMode { self.publishUITestStatus() }
            #endif
        }
        self.documents.onOpenAccepted = { [weak self] _ in
            guard let self else { return }
            #if DEBUG
            if self.uiTestMode { self.publishUITestStatus() }
            #endif
        }
        self.documents.onOpenFailed = { [weak self] message in
            guard let self else { return }
            if self.featureSwitches.nativeInterface {
                self.controlStore.postLocalNotice(message)
            } else {
                self.announceForVoiceOver(message)
            }
            #if DEBUG
            if self.uiTestMode { self.publishUITestStatus() }
            #endif
        }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("WatercolorViewController is created programmatically")
    }

    deinit {
        NotificationCenter.default.removeObserver(self)
        initialLaunchTask?.cancel()
        startRetryTask?.cancel()
        webProcessRecoveryTask?.cancel()
        #if DEBUG
        uiTestPollTask?.cancel()
        #endif
    }

    override var prefersStatusBarHidden: Bool {
        traitCollection.verticalSizeClass == .compact
    }

    var isCanvasDarkForStatusBar: Bool {
        if featureSwitches.nativeInterface {
            return controlStore.state?.boolValue(for: "canvasDark") == true
        }
        return isDarkTheme
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        isCanvasDarkForStatusBar ? .lightContent : .darkContent
    }

    func handleControlStateUpdated() {
        let darkPaper = isCanvasDarkForStatusBar
        if lastStatusBarCanvasDark != darkPaper {
            lastStatusBarCanvasDark = darkPaper
            setNeedsStatusBarAppearanceUpdate()
        }
    }

    override var prefersHomeIndicatorAutoHidden: Bool {
        featureSwitches.autoHideHomeIndicator
    }

    override var preferredScreenEdgesDeferringSystemGestures: UIRectEdge {
        .all
    }

    override func viewDidLoad() {
        super.viewDidLoad()

        isDarkTheme = traitCollection.userInterfaceStyle == .dark
        view.backgroundColor = isDarkTheme ? Self.darkCanvasColor : Self.lightCanvasColor

        let contentController = WKUserContentController()
        contentController.addUserScript(bridge.makeBootstrapUserScript())

        #if DEBUG
        if uiTestMode {
            contentController.addUserScript(Self.makeUITestRecorderScript())
        }
        #endif

        let proxy = WeakScriptMessageProxy(target: bridge)
        contentController.add(proxy, name: RapierBridge.hostHandlerName)
        contentController.add(proxy, name: RapierBridge.intakeHandlerName)

        let config = WKWebViewConfiguration()
        config.userContentController = contentController
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []
        config.suppressesIncrementalRendering = false
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false

        let wk = WKWebView(frame: view.bounds, configuration: config)
        wk.translatesAutoresizingMaskIntoConstraints = false
        wk.navigationDelegate = self
        wk.uiDelegate = self
        wk.isOpaque = false
        wk.backgroundColor = view.backgroundColor
        wk.allowsBackForwardNavigationGestures = false
        wk.allowsLinkPreview = false
        wk.isFindInteractionEnabled = false
        wk.isMultipleTouchEnabled = true

        wk.isAccessibilityElement = false
        wk.accessibilityIdentifier = "watercolor-canvas-webview"
        wk.accessibilityLabel = "Watercolor Studio"
        wk.accessibilityHint = "Paint with your finger or Apple Pencil, or use two fingers to zoom and pan"

        #if DEBUG
        wk.isInspectable = true
        #endif

        wk.scrollView.isScrollEnabled = false
        wk.scrollView.bounces = false
        wk.scrollView.bouncesZoom = false
        wk.scrollView.minimumZoomScale = 1.0
        wk.scrollView.maximumZoomScale = 1.0
        wk.scrollView.contentInsetAdjustmentBehavior = .never
        wk.scrollView.delaysContentTouches = false
        wk.scrollView.canCancelContentTouches = false
        wk.scrollView.showsVerticalScrollIndicator = false
        wk.scrollView.showsHorizontalScrollIndicator = false
        wk.scrollView.backgroundColor = view.backgroundColor

        view.addSubview(wk)
        NSLayoutConstraint.activate([
            wk.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            wk.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            wk.topAnchor.constraint(equalTo: view.topAnchor),
            wk.bottomAnchor.constraint(equalTo: view.bottomAnchor),
        ])

        self.webView = wk
        self.bridge.webView = wk

        haptics.attach(to: view)
        installPencilAndStudioInteractions(on: wk)
        if featureSwitches.nativeInterface {
            installNativeChromeOverlay()
        }
        stripScribbleInteractions(in: wk)
        registerKeyboardObservers()
        registerTraitObservers()

        #if DEBUG
        if uiTestMode {
            installUITestProbeView()
        }
        if loadInitialPage && ProcessInfo.processInfo.arguments.contains("-UITestCleanState") {
            waitingForCleanWebsiteData = true
            let dataStore = wk.configuration.websiteDataStore
            let allTypes = WKWebsiteDataStore.allWebsiteDataTypes()
            Task { @MainActor [weak self] in
                await dataStore.removeData(ofTypes: allTypes, modifiedSince: .distantPast)
                guard let self else { return }
                self.waitingForCleanWebsiteData = false
                await self.loadWatercolorPageOffMainActor()
            }
            return
        }
        #endif

        if loadInitialPage {
            loadWatercolorPage()
        }
    }

    override func viewWillAppear(_ animated: Bool) {
        super.viewWillAppear(animated)
        syncSystemThemeIfNeeded(notifyPage: false)
    }

    override func viewDidAppear(_ animated: Bool) {
        super.viewDidAppear(animated)
        stripScribbleInteractions(in: webView)
        #if DEBUG
        layoutUITestButtons()
        #endif
        setNeedsStatusBarAppearanceUpdate()
        setNeedsUpdateOfHomeIndicatorAutoHidden()
        setNeedsUpdateOfScreenEdgesDeferringSystemGestures()
        publishInsetsIfNeeded()
    }

    override func viewSafeAreaInsetsDidChange() {
        super.viewSafeAreaInsetsDidChange()
        #if DEBUG
        layoutUITestButtons()
        #endif
        publishInsetsIfNeeded()
    }

    override func viewWillTransition(to size: CGSize, with coordinator: UIViewControllerTransitionCoordinator) {
        super.viewWillTransition(to: size, with: coordinator)
        squeezeStripView?.dismissStrip()
        coordinator.animate(alongsideTransition: { [weak self] _ in
            guard let self else { return }
            self.reanchorActivePopoverIfNeeded()
            self.publishInsetsIfNeeded()
        })
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        stripScribbleInteractions(in: webView)
        reanchorActivePopoverIfNeeded()
        #if DEBUG
        layoutUITestButtons()
        #endif
        publishInsetsIfNeeded()
    }

    func startInitialLaunchLoad() {
        guard !initialLaunchInFlight else { return }
        initialLaunchInFlight = true
        initialLaunchTask?.cancel()
        initialLaunchTask = Task { @MainActor [weak self] in
            defer { self?.initialLaunchInFlight = false }
            guard let self, !Task.isCancelled else { return }
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-UITestCleanState"), let wk = self.webView {
                self.waitingForCleanWebsiteData = true
                let dataStore = wk.configuration.websiteDataStore
                let allTypes = WKWebsiteDataStore.allWebsiteDataTypes()
                await dataStore.removeData(ofTypes: allTypes, modifiedSince: .distantPast)
                self.waitingForCleanWebsiteData = false
            }
            #endif
            guard !Task.isCancelled else { return }
            await self.loadWatercolorPageOffMainActor(launchBindAttempts: 10)
        }
    }

    func loadWatercolorPageOffMainActor(launchBindAttempts: Int = 1) async {
        guard webView != nil, !navigationInFlight else { return }
        #if DEBUG
        guard !waitingForCleanWebsiteData else { return }
        #endif
        do {
            let generation = try await assetServer.ensureReadyOffMainActor(
                maxBindAttempts: launchBindAttempts,
                retryDelayMs: 150
            )
            guard !Task.isCancelled else { return }
            if pageLoaded && bridge.hasCommittedVerifiedPage {
                bridge.rearmExistingPageAfterServerRecovery(serverGeneration: generation)
            }
            hideStartFailure()
            startVerifiedNavigation()
        } catch {
            guard !Task.isCancelled else { return }
            bridge.disarm(clearCommittedPage: false)
            showStartFailure()
        }
    }

    private func startVerifiedNavigation() {
        guard let webView, !navigationInFlight else { return }
        #if DEBUG
        guard !waitingForCleanWebsiteData else { return }
        #endif
        navigationInFlight = true
        let request = URLRequest(
            url: assetServer.pageURL,
            cachePolicy: .reloadIgnoringLocalCacheData,
            timeoutInterval: 30
        )
        webView.load(request)
        #if DEBUG
        recordUITestNavigationEvent("loadRequested")
        #endif
    }

    func loadWatercolorPage() {
        guard webView != nil, !navigationInFlight else { return }
        #if DEBUG
        guard !waitingForCleanWebsiteData else { return }
        #endif
        guard proveAssetServer() != nil else { return }
        startVerifiedNavigation()
    }

    var hasActiveCanvasStroke: Bool {
        touchObserver?.hasActiveTouches == true
    }

    func handleMemoryWarning() {
        NativePreviewImageCache.clearCache()
        documents.sweepStaleTemporaryDirectories(maxAge: 300)
        bridge.notifyMemoryWarning(strokeActive: hasActiveCanvasStroke)
    }

    func prepareForTermination() {
        initialLaunchTask?.cancel()
        initialLaunchTask = nil
        initialLaunchInFlight = false
        startRetryTask?.cancel()
        startRetryTask = nil
        webProcessRecoveryTask?.cancel()
        webProcessRecoveryTask = nil
        nativeChromeWatchdog?.cancel()
        nativeChromeWatchdog = nil
        #if DEBUG
        uiTestPollTask?.cancel()
        uiTestPollTask = nil
        controlStore.onUITestStateChanged = nil
        #endif
        webView?.stopLoading()
    }

    static func releaseHeldTouchRecognizers(in rootView: UIView?) {
        guard let rootView else { return }
        var held: [UIGestureRecognizer] = []
        func collect(from view: UIView) {
            if !(view is UIWindow), let recognizers = view.gestureRecognizers {
                for recognizer in recognizers where recognizer.isEnabled && recognizer.numberOfTouches > 0 {
                    held.append(recognizer)
                }
            }
            for subview in view.subviews {
                collect(from: subview)
            }
        }
        collect(from: rootView)
        guard !held.isEmpty else { return }
        for recognizer in held {
            recognizer.isEnabled = false
        }
        for recognizer in held {
            recognizer.isEnabled = true
        }
    }

    func onSceneWillResignActive() {
        didReceiveTouchSinceResign = false
        endNativeCameraIfNeeded()
        isPencilHovering = false
        lastPublishedPencilActive = false
        lastPublishedTwist = -1
        hoverRingView?.hideRing()
        squeezeStripView?.dismissStrip()
        if controlStore.ringAnchor != nil {
            controlStore.ringAnchor = nil
        }
        if let observer = touchObserver, observer.hasActiveTouches {
            observer.isEnabled = false
            observer.isEnabled = true
        }
        Self.releaseHeldTouchRecognizers(in: view.window ?? view)
        syncRestingPencilGuardToPage()
    }

    func onSceneDidBecomeActive() {
        if touchObserver?.hasActiveTouches == true {
            didReceiveTouchSinceResign = true
        }
        if !didReceiveTouchSinceResign {
            Self.releaseHeldTouchRecognizers(in: view.window ?? view)
        }
        didReceiveTouchSinceResign = false
    }

    func onSceneForeground() {
        WatercolorIntentDispatcher.shared.activeStore = controlStore
        guard !initialLaunchInFlight else { return }
        assetServer.invalidateCachedProbe()
        if !assetServer.isReady {
            bridge.disarm(clearCommittedPage: false)
        }
        provisionalNavigationRetryCount = 0
        if isShowingStartFailure && assetServer.isReady && !pageLoaded && !navigationInFlight {
            hideStartFailure()
            startVerifiedNavigation()
        }
        Task { @MainActor [weak self] in
            await self?.retryAssetServerOffMainActor()
        }
    }

    @discardableResult
    func proveAssetServer() -> Int? {
        do {
            let generation = try assetServer.ensureReady()
            if pageLoaded && bridge.hasCommittedVerifiedPage {
                bridge.rearmExistingPageAfterServerRecovery(serverGeneration: generation)
            }
            hideStartFailure()
            return generation
        } catch {
            bridge.disarm(clearCommittedPage: false)
            showStartFailure()
            return nil
        }
    }

    @discardableResult
    func proveAssetServerOffMainActor() async -> Int? {
        do {
            let generation = try await assetServer.ensureReadyOffMainActor()
            if pageLoaded && bridge.hasCommittedVerifiedPage {
                bridge.rearmExistingPageAfterServerRecovery(serverGeneration: generation)
            }
            hideStartFailure()
            return generation
        } catch {
            bridge.disarm(clearCommittedPage: false)
            showStartFailure()
            return nil
        }
    }

    private func showStartFailure() {
        if startFailureView == nil {
            let cover = UIView()
            cover.backgroundColor = .systemBackground
            cover.translatesAutoresizingMaskIntoConstraints = false
            let note = UILabel()
            note.text = "Watercolor could not start. Close it and open it again."
            note.textColor = .label
            note.textAlignment = .center
            note.numberOfLines = 0
            note.font = .preferredFont(forTextStyle: .body)
            note.adjustsFontForContentSizeCategory = true
            note.isAccessibilityElement = true
            note.accessibilityIdentifier = "watercolor-startup-error"
            note.accessibilityLabel = note.text
            note.accessibilityTraits = .staticText
            note.translatesAutoresizingMaskIntoConstraints = false

            var retryConfig = UIButton.Configuration.borderedProminent()
            retryConfig.title = "Try Again"
            let retryButton = UIButton(
                configuration: retryConfig,
                primaryAction: UIAction { [weak self] _ in
                    Task { @MainActor in
                        await self?.retryAssetServerOffMainActor()
                    }
                }
            )
            retryButton.accessibilityIdentifier = "watercolor-startup-retry"
            retryButton.accessibilityHint = "Tries starting Watercolor again"
            retryButton.translatesAutoresizingMaskIntoConstraints = false

            cover.addSubview(note)
            cover.addSubview(retryButton)
            view.addSubview(cover)
            NSLayoutConstraint.activate([
                cover.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                cover.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                cover.topAnchor.constraint(equalTo: view.topAnchor),
                cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                note.leadingAnchor.constraint(equalTo: cover.layoutMarginsGuide.leadingAnchor),
                note.trailingAnchor.constraint(equalTo: cover.layoutMarginsGuide.trailingAnchor),
                note.centerYAnchor.constraint(equalTo: cover.centerYAnchor, constant: -24),
                retryButton.topAnchor.constraint(equalTo: note.bottomAnchor, constant: 16),
                retryButton.centerXAnchor.constraint(equalTo: cover.centerXAnchor),
                retryButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
                retryButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
            ])
            startFailureView = cover
            UIAccessibility.post(notification: .screenChanged, argument: note)
        }
        webView?.isUserInteractionEnabled = false
        if startRetryTask == nil {
            startRetryTask = Task { @MainActor [weak self] in
                while !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(2))
                    guard !Task.isCancelled, let self else { break }
                    await self.retryAssetServerOffMainActor()
                }
            }
        }
    }

    private func retryAssetServerOffMainActor() async {
        if assetServerRetryInFlight {
            assetServerRetryQueued = true
            return
        }
        assetServerRetryInFlight = true
        defer { assetServerRetryInFlight = false }
        repeat {
            assetServerRetryQueued = false
            do {
                let gen = try await assetServer.ensureReadyOffMainActor()
                hideStartFailure()
                if !pageLoaded {
                    provisionalNavigationRetryCount = 0
                    startVerifiedNavigation()
                } else {
                    bridge.rearmExistingPageAfterServerRecovery(serverGeneration: gen)
                    documents.notifyForegroundCheck()
                    syncPencilPreferencesToPage()
                    syncRestingPencilGuardToPage()
                }
            } catch {
                bridge.disarm(clearCommittedPage: false)
                showStartFailure()
            }
        } while assetServerRetryQueued
    }

    private func hideStartFailure() {
        startRetryTask?.cancel()
        startRetryTask = nil
        startFailureView?.removeFromSuperview()
        startFailureView = nil
        webView?.isUserInteractionEnabled = true
    }

    func onPageReady() {
        stripScribbleInteractions(in: webView)
        syncPencilPreferencesToPage()
        syncRestingPencilGuardToPage()
        publishInsetsIfNeeded(force: true)
        armNativeChromeWatchdog()
    }

    private func armNativeChromeWatchdog() {
        guard featureSwitches.nativeInterface else { return }
        nativeChromeWatchdog?.cancel()
        nativeChromeWatchdog = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(8))
            guard let self, !Task.isCancelled else { return }
            #if DEBUG
            let forced = ProcessInfo.processInfo.arguments.contains("-UITestForceChromeFallback")
            #else
            let forced = false
            #endif
            if forced || self.controlStore.description == nil { self.fallBackToPageChrome() }
        }
    }

    private func fallBackToPageChrome() {
        guard featureSwitches.nativeInterface, let webView else { return }
        featureSwitches.nativeInterface = false
        bridge.nativeChromeEnabled = false
        nativeChromeContainer?.isHidden = true
        controlStore.ringAnchor = nil
        let content = webView.configuration.userContentController
        content.removeAllUserScripts()
        content.addUserScript(bridge.makeBootstrapUserScript())
        #if DEBUG
        if uiTestMode {
            content.addUserScript(Self.makeUITestRecorderScript())
        }
        #endif
        bridge.requestPauseCheckpoint { [weak self] in
            Task { @MainActor [weak self] in
                await self?.loadWatercolorPageOffMainActor()
            }
        }
    }

    private var currentSystemUserInterfaceStyle: UIUserInterfaceStyle {
        let sceneStyle = view.window?.windowScene?.traitCollection.userInterfaceStyle ?? .unspecified
        if sceneStyle != .unspecified { return sceneStyle }
        let windowStyle = view.window?.traitCollection.userInterfaceStyle ?? .unspecified
        if windowStyle != .unspecified { return windowStyle }
        return traitCollection.userInterfaceStyle
    }

    private func syncSystemThemeIfNeeded(notifyPage: Bool) {
        guard !hasExplicitPageTheme else { return }
        let dark = traitCollection.userInterfaceStyle == .dark
        let changed = dark != isDarkTheme
        isDarkTheme = dark
        applyCanvasBackgroundColors(dark: dark)
        setNeedsStatusBarAppearanceUpdate()
        if notifyPage && changed {
            bridge.sendHostEvent("window.systemThemeChanged", detail: ["dark": dark])
        }
    }

    func applyPageTheme(dark: Bool) {
        if featureSwitches.nativeInterface {
            hasExplicitPageTheme = false
            let effectiveDark = traitCollection.userInterfaceStyle == .dark
            isDarkTheme = effectiveDark
            applyCanvasBackgroundColors(dark: effectiveDark)
            setNeedsStatusBarAppearanceUpdate()
            return
        }
        let systemStyle = currentSystemUserInterfaceStyle
        let systemMatches = (systemStyle == .dark && dark) || (systemStyle == .light && !dark)
        hasExplicitPageTheme = !systemMatches
        isDarkTheme = dark
        let overrideStyle: UIUserInterfaceStyle = systemMatches ? .unspecified : (dark ? .dark : .light)
        overrideUserInterfaceStyle = overrideStyle
        view.window?.overrideUserInterfaceStyle = overrideStyle
        applyCanvasBackgroundColors(dark: dark)
        setNeedsStatusBarAppearanceUpdate()
    }

    private func applyCanvasBackgroundColors(dark: Bool) {
        let bg = dark ? Self.darkCanvasColor : Self.lightCanvasColor
        view.backgroundColor = bg
        webView?.backgroundColor = bg
        webView?.scrollView.backgroundColor = bg
        view.window?.backgroundColor = bg
    }

    func updateSceneTitle(_ title: String) {
        self.title = title
        view.window?.windowScene?.title = title
    }

    func currentWindowInsets() -> [String: Any] {
        let safe = view.safeAreaInsets
        let effectiveBottom = max(safe.bottom, keyboardBottomInset)
        return [
            "top": Double(safe.top),
            "right": Double(safe.right),
            "bottom": Double(effectiveBottom),
            "left": Double(safe.left),
            "imeBottom": Double(keyboardBottomInset),
            "windowWidth": Double(view.bounds.width),
            "windowHeight": Double(view.bounds.height),
        ]
    }

    func triggerHaptic(kind: String, x: Double?, y: Double?) {
        let point = CGPoint(
            x: x.map { CGFloat($0) } ?? view.bounds.midX,
            y: y.map { CGFloat($0) } ?? view.bounds.midY
        )
        switch kind {
        case "alignment":
            haptics.canvasAlignment(at: point)
        case "pathCompleted":
            haptics.canvasPathCompleted(at: point)
        case "success":
            haptics.notifySuccess()
        case "warning":
            haptics.notifyWarning()
        default:
            haptics.toolSwitched()
        }
    }

    func printCurrentPage(jobName: String) -> Bool {
        guard UIPrintInteractionController.isPrintingAvailable, let webView else {
            return false
        }
        let controller = UIPrintInteractionController.shared
        let info = UIPrintInfo(dictionary: nil)
        info.jobName = WatercolorDocuments.paintingDisplayTitle(jobName)
        info.outputType = .general
        controller.printInfo = info
        controller.printFormatter = webView.viewPrintFormatter()

        let completion: UIPrintInteractionController.CompletionHandler = { [weak self] _, completed, error in
            if let error {
                self?.bridge.sendHostEvent("document.printFailed", detail: ["message": error.localizedDescription])
            } else if completed {
                self?.bridge.sendHostEvent("document.printFinished", detail: [:])
            }
        }

        if UIDevice.current.userInterfaceIdiom == .pad {
            controller.present(
                from: WatercolorDocuments.topRightPopoverAnchor(in: view),
                in: view,
                animated: true,
                completionHandler: completion
            )
        } else {
            controller.present(animated: true, completionHandler: completion)
        }
        return true
    }

    func openExternalURL(_ raw: String, completion: @escaping (Bool) -> Void) {
        let trimmed = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard WatercolorExternalLinkPolicy.isAllowed(trimmed),
              let url = URL(string: trimmed) else {
            completion(false)
            return
        }
        UIApplication.shared.open(url, options: [:]) { opened in
            completion(opened)
        }
    }

    private func reanchorActivePopoverIfNeeded() {
        if let presented = presentedViewController,
           let popover = presented.popoverPresentationController,
           popover.sourceView === view {
            popover.sourceRect = WatercolorDocuments.topRightPopoverAnchor(in: view)
        }
    }


    private func installNativeChromeOverlay() {
        let regions = NativeHitRegions()
        let rootView = NativeChromeContainerView(store: controlStore, regions: regions)
        let hosting = UIHostingController(rootView: rootView)
        hosting.view.backgroundColor = .clear
        hosting.view.isOpaque = false
        hosting.view.isMultipleTouchEnabled = true
        hosting.view.translatesAutoresizingMaskIntoConstraints = false

        let container = PassThroughHostingView(frame: view.bounds)
        container.backgroundColor = .clear
        container.isOpaque = false
        container.translatesAutoresizingMaskIntoConstraints = false

        addChild(hosting)
        container.addSubview(hosting.view)
        container.hostedView = hosting.view
        container.regions = regions
        view.addSubview(container)
        NSLayoutConstraint.activate([
            container.leadingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.leadingAnchor),
            container.trailingAnchor.constraint(equalTo: view.safeAreaLayoutGuide.trailingAnchor),
            container.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            container.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor),
            hosting.view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
            hosting.view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
            hosting.view.topAnchor.constraint(equalTo: container.topAnchor),
            hosting.view.bottomAnchor.constraint(equalTo: container.bottomAnchor),
        ])
        hosting.didMove(toParent: self)
        self.nativeChromeContainer = container
        self.nativeChromeHostingController = hosting
    }

    private func installPencilAndStudioInteractions(on wk: WKWebView) {
        let pencil = UIPencilInteraction()
        pencil.delegate = self
        view.addInteraction(pencil)
        self.pencilInteraction = pencil

        let hover = UIHoverGestureRecognizer(target: self, action: #selector(handlePencilHover(_:)))
        hover.cancelsTouchesInView = false
        hover.delegate = self
        wk.addGestureRecognizer(hover)
        self.hoverRecognizer = hover

        let observer = PencilTouchObserverGestureRecognizer()
        observer.onTelemetryChanged = { [weak self] telemetry in
            self?.handleTouchTelemetry(telemetry)
        }
        wk.addGestureRecognizer(observer)
        self.touchObserver = observer

        let pinch = UIPinchGestureRecognizer(target: self, action: #selector(handleCanvasCameraGesture(_:)))
        pinch.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        pinch.cancelsTouchesInView = false
        pinch.delaysTouchesBegan = false
        pinch.delegate = self
        wk.addGestureRecognizer(pinch)
        self.cameraPinchRecognizer = pinch

        let twoFingerPan = UIPanGestureRecognizer(target: self, action: #selector(handleCanvasCameraGesture(_:)))
        twoFingerPan.allowedTouchTypes = [NSNumber(value: UITouch.TouchType.direct.rawValue)]
        twoFingerPan.minimumNumberOfTouches = 2
        twoFingerPan.maximumNumberOfTouches = 2
        twoFingerPan.cancelsTouchesInView = false
        twoFingerPan.delaysTouchesBegan = false
        twoFingerPan.delegate = self
        wk.addGestureRecognizer(twoFingerPan)
        self.cameraPanRecognizer = twoFingerPan

        if featureSwitches.hoverBrushRing || featureSwitches.nativeInterface {
            let ring = PencilHoverRingView(frame: .zero)
            view.addSubview(ring)
            self.hoverRingView = ring
        }
        if featureSwitches.squeezeQuickStrip {
            let strip = PencilSqueezeStripView(frame: .zero)
            strip.onSelectAction = { [weak self] action in
                guard let self else { return }
                self.haptics.toolSwitched()
                self.bridge.dispatchNativeCommand("pencilAction", detail: ["action": action, "source": "squeezeStrip"])
                self.announceForVoiceOver("Selected \(action)")
            }
            view.addSubview(strip)
            self.squeezeStripView = strip
        }
    }

    func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
        if gestureRecognizer === cameraPinchRecognizer || gestureRecognizer === cameraPanRecognizer {
            guard featureSwitches.nativeInterface, bridge.isBridgeAdmitted else { return false }
            if (touchObserver?.activePencilTouchCount ?? 0) > 0 || isPencilHovering {
                return false
            }
            if let container = nativeChromeContainer, let hosted = container.hostedView {
                let point = gestureRecognizer.location(in: hosted)
                if container.regions.frames.contains(where: { $0.contains(point) }) {
                    return false
                }
            }
        }
        return true
    }

    func gestureRecognizer(
        _ gestureRecognizer: UIGestureRecognizer,
        shouldRecognizeSimultaneouslyWith otherGestureRecognizer: UIGestureRecognizer
    ) -> Bool {
        true
    }

    private func isTwoFingerCameraRecognizerActive(_ recognizer: UIGestureRecognizer?) -> Bool {
        guard let recognizer else { return false }
        return (recognizer.state == .began || recognizer.state == .changed) && recognizer.numberOfTouches >= 2
    }

    private func endNativeCameraIfNeeded(at fallbackPoint: CGPoint? = nil) {
        guard nativeCameraGestureActive else { return }
        let point = nativeCameraLastPoint ?? fallbackPoint ?? CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        let finalScale = nativeCameraLastScale
        nativeCameraGestureActive = false
        nativeCameraLastScale = 1.0
        nativeCameraLastPoint = nil
        bridge.sendNativeCamera(op: "end", x: Double(point.x), y: Double(point.y), scale: finalScale)
    }

    @objc private func handleCanvasCameraGesture(_ recognizer: UIGestureRecognizer) {
        guard let wk = webView, featureSwitches.nativeInterface else { return }
        if (touchObserver?.activePencilTouchCount ?? 0) > 0 || isPencilHovering {
            endNativeCameraIfNeeded(at: recognizer.location(in: wk))
            return
        }
        let pinchActive = isTwoFingerCameraRecognizerActive(cameraPinchRecognizer)
        let panActive = isTwoFingerCameraRecognizerActive(cameraPanRecognizer)

        switch recognizer.state {
        case .began:
            guard recognizer.numberOfTouches >= 2 else { return }
            let anchor = activeCameraLocation(in: wk, fallback: recognizer)
            if !nativeCameraGestureActive {
                nativeCameraGestureActive = true
                nativeCameraLastScale = 1.0
                nativeCameraLastPoint = anchor
                bridge.sendNativeCamera(op: "begin", x: Double(anchor.x), y: Double(anchor.y), scale: 1.0)
            }
        case .changed:
            guard pinchActive || panActive else {
                endNativeCameraIfNeeded(at: recognizer.location(in: wk))
                return
            }
            let point: CGPoint
            if let live = activeTwoFingerCameraLocation(in: wk) {
                point = live
                nativeCameraLastPoint = live
            } else if let held = nativeCameraLastPoint {
                point = held
            } else {
                point = recognizer.location(in: wk)
                nativeCameraLastPoint = point
            }
            if pinchActive, let pinch = cameraPinchRecognizer, pinch.numberOfTouches >= 2 {
                let s = Double(pinch.scale)
                if s.isFinite && s > 0 {
                    nativeCameraLastScale = s
                }
            }
            if !nativeCameraGestureActive {
                nativeCameraGestureActive = true
                nativeCameraLastScale = 1.0
                nativeCameraLastPoint = point
                bridge.sendNativeCamera(op: "begin", x: Double(point.x), y: Double(point.y), scale: 1.0)
            }
            bridge.sendNativeCamera(op: "update", x: Double(point.x), y: Double(point.y), scale: nativeCameraLastScale)
        case .ended, .cancelled, .failed:
            if nativeCameraGestureActive && !pinchActive && !panActive {
                endNativeCameraIfNeeded(at: recognizer.location(in: wk))
            }
        default:
            break
        }
    }

    private func activeTwoFingerCameraLocation(in wk: WKWebView) -> CGPoint? {
        if let pinch = cameraPinchRecognizer, (pinch.state == .began || pinch.state == .changed), pinch.numberOfTouches >= 2 {
            return pinch.location(in: wk)
        }
        if let pan = cameraPanRecognizer, (pan.state == .began || pan.state == .changed), pan.numberOfTouches >= 2 {
            return pan.location(in: wk)
        }
        return nil
    }

    private func activeCameraLocation(in wk: WKWebView, fallback: UIGestureRecognizer) -> CGPoint {
        if let twoFinger = activeTwoFingerCameraLocation(in: wk) {
            return twoFinger
        }
        return fallback.location(in: wk)
    }

    private func handleTouchTelemetry(_ telemetry: PencilTouchObserverGestureRecognizer.TouchTelemetry) {
        if nativeCameraGestureActive {
            let pinchActive = isTwoFingerCameraRecognizerActive(cameraPinchRecognizer)
            let panActive = isTwoFingerCameraRecognizerActive(cameraPanRecognizer)
            if telemetry.activePencilCount > 0 || telemetry.activeDirectCount == 0 || (telemetry.activeDirectCount < 2 && !pinchActive && !panActive) {
                endNativeCameraIfNeeded()
            }
        }
        if telemetry.activePencilCount > 0 || telemetry.activeDirectCount > 0 {
            hoverRingView?.hideRing()
            if controlStore.ringAnchor != nil {
                controlStore.ringAnchor = nil
            }
            if squeezeStripView?.isHidden == false,
               let loc = telemetry.pencilLocation,
               !(squeezeStripView?.frame.contains(loc) ?? false) {
                squeezeStripView?.dismissStrip()
            }
        }

        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let suppressDirect = PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: isPad,
            prefersPencilOnly: UIPencilInteraction.prefersPencilOnlyDrawing,
            activePencilTouchCount: telemetry.activePencilCount,
            isPencilHovering: isPencilHovering,
            majorRadius: telemetry.maxDirectMajorRadius,
            simultaneousDirectTouchCount: telemetry.activeDirectCount,
            uiTestMode: uiTestMode
        )

        let pencilActive = telemetry.activePencilCount > 0
        let twist = pencilActive
            ? PencilInputPolicy.twistDegrees(fromRollAngleRadians: telemetry.rollAngle)
            : 0

        if pencilActive {
            let twistChanged = twist != lastPublishedTwist
            lastPublishedPencilActive = true
            lastPublishedTwist = twist
            lastPublishedSuppressTouch = suppressDirect
            if featureSwitches.nativeInterface && twistChanged {
                Task { @MainActor [weak self] in
                    await self?.controlStore.handlePencilBarrelRoll(radians: telemetry.rollAngle)
                }
            }
            bridge.syncPencilStateToPage([
                "active": true,
                "hovering": isPencilHovering,
                "x": Double(telemetry.pencilLocation?.x ?? 0),
                "y": Double(telemetry.pencilLocation?.y ?? 0),
                "pressure": telemetry.normalizedForce,
                "timestamp": telemetry.timestamp,
                "rollAngle": Double(telemetry.rollAngle),
                "altitudeAngle": Double(telemetry.altitudeAngle),
                "azimuthAngle": Double(telemetry.azimuthAngle),
                "twist": twist,
                "coalescedSamples": telemetry.coalescedSamples.map { $0.dictionary() },
                "predictedSamples": telemetry.predictedSamples.map { $0.dictionary() },
                "suppressDirectCanvasTouch": suppressDirect,
            ])
        } else if pencilActive != lastPublishedPencilActive || twist != lastPublishedTwist || suppressDirect != lastPublishedSuppressTouch {
            let twistChanged = twist != lastPublishedTwist
            lastPublishedPencilActive = pencilActive
            lastPublishedTwist = twist
            lastPublishedSuppressTouch = suppressDirect
            if featureSwitches.nativeInterface && pencilActive && twistChanged {
                Task { @MainActor [weak self] in
                    await self?.controlStore.handlePencilBarrelRoll(radians: telemetry.rollAngle)
                }
            }
            bridge.syncPencilStateToPage([
                "active": false,
                "hovering": isPencilHovering,
                "pressure": 0.0,
                "rollAngle": Double(telemetry.rollAngle),
                "altitudeAngle": Double(telemetry.altitudeAngle),
                "azimuthAngle": Double(telemetry.azimuthAngle),
                "twist": twist,
                "coalescedSamples": [],
                "predictedSamples": [],
                "suppressDirectCanvasTouch": suppressDirect,
            ])
        }
    }

    @objc private func handlePencilHover(_ recognizer: UIHoverGestureRecognizer) {
        switch recognizer.state {
        case .began, .changed:
            isPencilHovering = true
            let location = recognizer.location(in: view)
            let zOffset = recognizer.zOffset
            let rollAngle = recognizer.rollAngle
            let altitude = recognizer.altitudeAngle
            let azimuth = recognizer.azimuthAngle(in: view)
            let twist = PencilInputPolicy.twistDegrees(fromRollAngleRadians: rollAngle)

            if (featureSwitches.hoverBrushRing || featureSwitches.nativeInterface) && UIPencilInteraction.prefersHoverToolPreview {
                let liveSize = controlStore.state?.doubleValue(for: "size")
                let angleFallback: CGFloat = {
                    if rollAngle != 0 { return rollAngle }
                    let deg = controlStore.state?.doubleValue(for: "angle") ?? 45
                    return CGFloat(deg * Double.pi / 180.0)
                }()
                hoverRingView?.update(
                    location: location,
                    zOffset: zOffset,
                    rollAngle: angleFallback,
                    isDark: isDarkTheme,
                    brushSizeUI: liveSize
                )
            } else {
                hoverRingView?.hideRing()
            }

            let now = ProcessInfo.processInfo.systemUptime
            if now - lastHoverSyncTimestamp >= (1.0 / 60.0) || recognizer.state == .began {
                lastHoverSyncTimestamp = now
                if featureSwitches.nativeInterface && rollAngle != 0 && twist != lastPublishedTwist {
                    Task { @MainActor [weak self] in
                        await self?.controlStore.handlePencilBarrelRoll(radians: rollAngle)
                    }
                }
                lastPublishedTwist = twist
                bridge.syncPencilStateToPage([
                    "hovering": true,
                    "x": Double(location.x),
                    "y": Double(location.y),
                    "zOffset": Double(zOffset),
                    "altitudeAngle": Double(altitude),
                    "azimuthAngle": Double(azimuth),
                    "rollAngle": Double(rollAngle),
                    "twist": twist,
                    "suppressDirectCanvasTouch": UIDevice.current.userInterfaceIdiom == .pad,
                ])
            }

        case .ended, .cancelled, .failed:
            isPencilHovering = false
            hoverRingView?.hideRing()
            let suppressDirect = PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
                isPad: UIDevice.current.userInterfaceIdiom == .pad,
                prefersPencilOnly: UIPencilInteraction.prefersPencilOnlyDrawing,
                activePencilTouchCount: 0,
                isPencilHovering: false,
                majorRadius: 0,
                simultaneousDirectTouchCount: 0,
                uiTestMode: uiTestMode
            )
            lastPublishedSuppressTouch = suppressDirect
            bridge.syncPencilStateToPage([
                "hovering": false,
                "zOffset": 0,
                "suppressDirectCanvasTouch": suppressDirect,
            ])

        default:
            break
        }
    }

    private func syncPencilPreferencesToPage() {
        bridge.sendHostEvent("pencil.preferencesChanged", detail: [
            "prefersPencilOnlyDrawing": UIPencilInteraction.prefersPencilOnlyDrawing,
            "prefersHoverToolPreview": UIPencilInteraction.prefersHoverToolPreview,
        ])
    }

    private func syncRestingPencilGuardToPage() {
        let activePencilCount = touchObserver?.activePencilTouchCount ?? 0
        let suppressDirect = PencilInputPolicy.shouldSuppressDirectTouchOnCanvas(
            isPad: UIDevice.current.userInterfaceIdiom == .pad,
            prefersPencilOnly: UIPencilInteraction.prefersPencilOnlyDrawing,
            activePencilTouchCount: activePencilCount,
            isPencilHovering: isPencilHovering,
            majorRadius: 0,
            simultaneousDirectTouchCount: 0,
            uiTestMode: uiTestMode
        )
        lastPublishedPencilActive = activePencilCount > 0
        lastPublishedSuppressTouch = suppressDirect
        bridge.syncPencilStateToPage([
            "active": activePencilCount > 0,
            "hovering": isPencilHovering,
            "suppressDirectCanvasTouch": suppressDirect,
        ])
    }

    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveTap tap: UIPencilInteraction.Tap) {
        let resolved = PencilInputPolicy.resolveAction(for: UIPencilInteraction.preferredTapAction)
        guard resolved != .ignore else { return }

        let anchor = tap.hoverPose?.location ?? CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        haptics.toolSwitched()
        if featureSwitches.nativeInterface {
            let inset = view.safeAreaInsets
            let point = CGPoint(x: anchor.x - inset.left, y: anchor.y - inset.top)
            Task { @MainActor [weak self] in
                await self?.controlStore.handlePencilAction(resolved, anchor: point)
            }
            announcePencilActionForVoiceOver(resolved)
            return
        }
        bridge.dispatchNativeCommand("pencilAction", detail: [
            "action": resolved.rawValue,
            "source": "doubleTap",
            "x": Double(anchor.x),
            "y": Double(anchor.y),
        ])
        announcePencilActionForVoiceOver(resolved)
    }

    func pencilInteraction(_ interaction: UIPencilInteraction, didReceiveSqueeze squeeze: UIPencilInteraction.Squeeze) {
        guard squeeze.phase == .ended else { return }
        let resolved = PencilInputPolicy.resolveAction(for: UIPencilInteraction.preferredSqueezeAction)
        guard resolved != .ignore else { return }

        let anchor = squeeze.hoverPose?.location ?? CGPoint(x: view.bounds.midX, y: view.bounds.midY)
        haptics.canvasAlignment(at: anchor)

        if resolved == .showContextualPalette && featureSwitches.nativeInterface {
            let inset = view.safeAreaInsets
            let point = CGPoint(x: anchor.x - inset.left, y: anchor.y - inset.top)
            controlStore.presentedGroupPopover = nil
            controlStore.ringAnchor = controlStore.ringAnchor == nil ? point : nil
            announcePencilActionForVoiceOver(resolved)
            return
        }

        if resolved == .showContextualPalette && featureSwitches.squeezeQuickStrip, let strip = squeezeStripView {
            if strip.isHidden {
                strip.present(near: anchor, in: view.bounds, safeArea: view.safeAreaInsets, isDark: isDarkTheme)
            } else {
                strip.dismissStrip()
            }
            return
        }

        if featureSwitches.nativeInterface {
            let inset = view.safeAreaInsets
            let point = CGPoint(x: anchor.x - inset.left, y: anchor.y - inset.top)
            Task { @MainActor [weak self] in
                await self?.controlStore.handlePencilAction(resolved, anchor: point)
            }
            announcePencilActionForVoiceOver(resolved)
            return
        }

        bridge.dispatchNativeCommand("pencilAction", detail: [
            "action": resolved.rawValue,
            "source": "squeeze",
            "x": Double(anchor.x),
            "y": Double(anchor.y),
        ])
        announcePencilActionForVoiceOver(resolved)
    }

    private func announcePencilActionForVoiceOver(_ action: PencilInputPolicy.ResolvedPencilAction) {
        switch action {
        case .ignore:
            break
        case .switchEraser:
            announceForVoiceOver("Switched eraser")
        case .switchPrevious:
            announceForVoiceOver("Switched to previous tool")
        case .toggleColorPalette, .showContextualPalette:
            announceForVoiceOver("Toggled pigment palette")
        case .toggleBrushAttributes:
            announceForVoiceOver("Toggled brush controls")
        }
    }


    static func makeFileMenu() -> UIMenu {
        let commands: [UIKeyCommand] = [
            UIKeyCommand(
                title: "Open…",
                action: #selector(WatercolorViewController.performOpenShortcut(_:)),
                input: "o",
                modifierFlags: .command
            ),
            UIKeyCommand(
                title: "Save",
                action: #selector(WatercolorViewController.performSaveShortcut(_:)),
                input: "s",
                modifierFlags: .command
            ),
            UIKeyCommand(
                title: "Save As…",
                action: #selector(WatercolorViewController.performSaveAsShortcut(_:)),
                input: "s",
                modifierFlags: [.command, .shift]
            ),
            UIKeyCommand(
                title: "Share…",
                action: #selector(WatercolorViewController.performShareShortcut(_:)),
                input: "e",
                modifierFlags: [.command, .shift]
            ),
            UIKeyCommand(
                title: "Print…",
                action: #selector(WatercolorViewController.performPrintShortcut(_:)),
                input: "p",
                modifierFlags: .command
            ),
        ]
        return UIMenu(title: "", options: .displayInline, children: commands)
    }

    static func makeUndoRedoMenu() -> UIMenu {
        let commands: [UIKeyCommand] = [
            UIKeyCommand(
                title: "Undo",
                action: #selector(WatercolorViewController.performUndoShortcut(_:)),
                input: "z",
                modifierFlags: .command
            ),
            UIKeyCommand(
                title: "Redo",
                action: #selector(WatercolorViewController.performRedoShortcut(_:)),
                input: "z",
                modifierFlags: [.command, .shift]
            ),
        ]
        return UIMenu(title: "", identifier: .undoRedo, options: .displayInline, children: commands)
    }

    @objc func performUndoShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "undo"])
    }

    @objc func performRedoShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "redo"])
    }

    @objc func performSaveShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "save"])
    }

    @objc func performSaveAsShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "saveAs"])
    }

    @objc func performOpenShortcut(_ sender: Any?) {
        if bridge.isBridgeAdmitted {
            bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "open"])
        } else {
            documents.presentOpenPicker(purpose: "open") { _ in }
        }
    }

    @objc func performShareShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "share"])
    }

    @objc func performPrintShortcut(_ sender: Any?) {
        let docName = controlStore.state?.document.name ?? ""
        _ = printCurrentPage(jobName: docName.isEmpty ? (title ?? "Painting") : docName)
    }

    static func makeNewDocumentMenu() -> UIMenu {
        let newCmd = UIKeyCommand(
            title: "New Painting",
            action: #selector(WatercolorViewController.performNewShortcut(_:)),
            input: "n",
            modifierFlags: .command
        )
        return UIMenu(title: "", options: .displayInline, children: [newCmd])
    }

    static func makeCanvasMenu() -> UIMenu {
        let commands: [UIKeyCommand] = [
            UIKeyCommand(
                title: "Zoom In",
                action: #selector(WatercolorViewController.performZoomInShortcut(_:)),
                input: "=",
                modifierFlags: .command
            ),
            UIKeyCommand(
                title: "Zoom Out",
                action: #selector(WatercolorViewController.performZoomOutShortcut(_:)),
                input: "-",
                modifierFlags: .command
            ),
            UIKeyCommand(
                title: "Actual Size",
                action: #selector(WatercolorViewController.performZoomFitShortcut(_:)),
                input: "0",
                modifierFlags: .command
            ),
            UIKeyCommand(
                title: "Decrease Brush Size",
                action: #selector(WatercolorViewController.performBrushSmallerShortcut(_:)),
                input: "[",
                modifierFlags: []
            ),
            UIKeyCommand(
                title: "Increase Brush Size",
                action: #selector(WatercolorViewController.performBrushLargerShortcut(_:)),
                input: "]",
                modifierFlags: []
            ),
        ]
        return UIMenu(title: "", options: .displayInline, children: commands)
    }

    override var keyCommands: [UIKeyCommand]? {
        [
            UIKeyCommand(title: "Select All", action: #selector(keySelectAll), input: "a", modifierFlags: .command),
            UIKeyCommand(title: "Duplicate", action: #selector(keyDuplicateSelection), input: "d", modifierFlags: .command),
            UIKeyCommand(title: "Copy", action: #selector(keyCopySelection), input: "c", modifierFlags: .command),
            UIKeyCommand(title: "Cut", action: #selector(keyCutSelection), input: "x", modifierFlags: .command),
            UIKeyCommand(title: "Paste", action: #selector(keyPasteSelection), input: "v", modifierFlags: .command),
            UIKeyCommand(title: "Group", action: #selector(keyGroupSelection), input: "g", modifierFlags: .command),
            UIKeyCommand(title: "Ungroup", action: #selector(keyUngroupSelection), input: "g", modifierFlags: [.command, .shift]),
            UIKeyCommand(title: "Delete Selection", action: #selector(keyDeleteSelection), input: "\u{8}", modifierFlags: []),

            UIKeyCommand(
                input: "n",
                modifierFlags: .command,
                action: #selector(WatercolorViewController.performNewShortcut(_:))
            ),
            UIKeyCommand(
                input: "y",
                modifierFlags: .command,
                action: #selector(WatercolorViewController.performRedoShortcut(_:))
            ),
            UIKeyCommand(
                input: "+",
                modifierFlags: [.command, .shift],
                action: #selector(WatercolorViewController.performZoomInShortcut(_:))
            ),
            UIKeyCommand(
                input: "=",
                modifierFlags: .command,
                action: #selector(WatercolorViewController.performZoomInShortcut(_:))
            ),
            UIKeyCommand(
                input: "-",
                modifierFlags: .command,
                action: #selector(WatercolorViewController.performZoomOutShortcut(_:))
            ),
            UIKeyCommand(
                input: "0",
                modifierFlags: .command,
                action: #selector(WatercolorViewController.performZoomFitShortcut(_:))
            ),
            UIKeyCommand(
                input: "[",
                modifierFlags: [],
                action: #selector(WatercolorViewController.performBrushSmallerShortcut(_:))
            ),
            UIKeyCommand(
                input: "]",
                modifierFlags: [],
                action: #selector(WatercolorViewController.performBrushLargerShortcut(_:))
            ),
            UIKeyCommand(
                input: UIKeyCommand.inputEscape,
                modifierFlags: [],
                action: #selector(WatercolorViewController.performEscapeShortcut(_:))
            ),
        ]
    }

    override func canPerformAction(_ action: Selector, withSender sender: Any?) -> Bool {
        if action == #selector(WatercolorViewController.performBrushSmallerShortcut(_:)) ||
           action == #selector(WatercolorViewController.performBrushLargerShortcut(_:)) {
            if Self.hasNativeTextInputFirstResponder(in: view.window) {
                return false
            }
        }
        return super.canPerformAction(action, withSender: sender)
    }

    private static func hasNativeTextInputFirstResponder(in root: UIView?) -> Bool {
        guard let root else { return false }
        if root.isFirstResponder && (root is UITextField || root is UITextView) {
            return true
        }
        for child in root.subviews where hasNativeTextInputFirstResponder(in: child) {
            return true
        }
        return false
    }

    @objc func performNewShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "new"])
    }

    @objc func performZoomInShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "zoomIn"])
    }

    @objc func performZoomOutShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "zoomOut"])
    }

    @objc func performZoomFitShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "zoomFit"])
    }

    @objc func performBrushSmallerShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "brushSmaller"])
    }

    @objc func performBrushLargerShortcut(_ sender: Any?) {
        bridge.dispatchNativeCommand("keyShortcut", detail: ["shortcut": "brushLarger"])
    }

    @objc func performEscapeShortcut(_ sender: Any?) {
        if controlStore.presentedGroupPopover != nil {
            controlStore.presentedGroupPopover = nil
            return
        }
        _ = accessibilityPerformEscape()
    }


    override func accessibilityPerformEscape() -> Bool {
        if let strip = squeezeStripView, !strip.isHidden {
            strip.dismissStrip()
            return true
        }
        if controlStore.localProgressState != nil {
            Task { @MainActor [weak self] in
                _ = await self?.controlStore.invoke("progress.cancel")
            }
            return true
        }
        if controlStore.localNotice != nil {
            controlStore.clearLocalNotice()
            return true
        }
        if controlStore.ringAnchor != nil {
            controlStore.ringAnchor = nil
            return true
        }
        bridge.dispatchNativeCommand("closeTransientUI")
        return true
    }

    override func accessibilityPerformMagicTap() -> Bool {
        if featureSwitches.nativeInterface {
            Task { @MainActor [weak self] in
                await self?.controlStore.handlePencilAction(.toggleColorPalette)
            }
            announceForVoiceOver("Toggled pigment palette")
            return true
        }
        bridge.dispatchNativeCommand("pencilAction", detail: [
            "action": PencilInputPolicy.ResolvedPencilAction.toggleColorPalette.rawValue,
            "source": "magicTap",
        ])
        announceForVoiceOver("Toggled pigment palette")
        return true
    }

    private func announceForVoiceOver(_ text: String) {
        guard UIAccessibility.isVoiceOverRunning, !text.isEmpty else { return }
        UIAccessibility.post(notification: .announcement, argument: text)
    }


    private func stripScribbleInteractions(in rootView: UIView?) {
        guard let rootView else { return }
        for interaction in rootView.interactions where interaction is UIScribbleInteraction {
            rootView.removeInteraction(interaction)
        }
        for child in rootView.subviews {
            stripScribbleInteractions(in: child)
        }
    }


    private func registerTraitObservers() {
        registerForTraitChanges([
            UITraitUserInterfaceStyle.self,
            UITraitVerticalSizeClass.self,
            UITraitHorizontalSizeClass.self,
        ]) { (self: Self, previous: UITraitCollection) in
            if previous.verticalSizeClass != self.traitCollection.verticalSizeClass {
                self.setNeedsStatusBarAppearanceUpdate()
            }
            if previous.userInterfaceStyle != self.traitCollection.userInterfaceStyle && !self.hasExplicitPageTheme {
                let dark = self.traitCollection.userInterfaceStyle == .dark
                self.isDarkTheme = dark
                self.applyCanvasBackgroundColors(dark: dark)
                self.setNeedsStatusBarAppearanceUpdate()
                self.bridge.sendHostEvent("window.systemThemeChanged", detail: ["dark": dark])
            }
            self.publishInsetsIfNeeded()
        }
    }

    private func registerKeyboardObservers() {
        let center = NotificationCenter.default
        center.addObserver(
            self,
            selector: #selector(handleKeyboardFrame(_:)),
            name: UIResponder.keyboardWillChangeFrameNotification,
            object: nil
        )
        center.addObserver(
            self,
            selector: #selector(handleKeyboardHide(_:)),
            name: UIResponder.keyboardWillHideNotification,
            object: nil
        )
    }

    @objc private func handleKeyboardFrame(_ note: Notification) {
        guard let frameValue = note.userInfo?[UIResponder.keyboardFrameEndUserInfoKey] as? NSValue else { return }
        let endInView = view.convert(frameValue.cgRectValue, from: nil)
        let overlap = max(0, view.bounds.maxY - endInView.minY)
        keyboardBottomInset = overlap
        publishInsetsIfNeeded()
        #if DEBUG
        recordUITestKeyboardEvent("willChangeFrame", frame: endInView)
        #endif
    }

    @objc private func handleKeyboardHide(_ note: Notification) {
        keyboardBottomInset = 0
        publishInsetsIfNeeded()
        #if DEBUG
        recordUITestKeyboardEvent("willHide")
        #endif
    }

    private func publishInsetsIfNeeded(force: Bool = false) {
        let insets = currentWindowInsets()
        let sig = "\(insets["top"] ?? 0),\(insets["right"] ?? 0),\(insets["bottom"] ?? 0),\(insets["left"] ?? 0),\(insets["imeBottom"] ?? 0),\(insets["windowWidth"] ?? 0),\(insets["windowHeight"] ?? 0)"
        guard force || sig != lastPublishedInsetsSignature else { return }
        lastPublishedInsetsSignature = sig
        bridge.publishWindowInsets(insets)
    }


    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
    ) {
        guard let url = navigationAction.request.url else {
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "blob" || scheme == "data" || scheme == "about" {
            decisionHandler(.allow)
            return
        }
        if scheme == "http" && url.host == "127.0.0.1" && url.port == Int(assetServer.port) && assetServer.port > 0 {
            if navigationAction.targetFrame?.isMainFrame == true {
                Task { @MainActor [weak self] in
                    guard let self else {
                        decisionHandler(.cancel)
                        return
                    }
                    guard await self.proveAssetServerOffMainActor() != nil else {
                        self.navigationInFlight = false
                        decisionHandler(.cancel)
                        return
                    }
                    self.bridge.disarm(clearCommittedPage: true)
                    self.pageLoaded = false
                    #if DEBUG
                    self.resetUITestPageProbe()
                    self.recordUITestNavigationEvent("navigationAllowed")
                    #endif
                    decisionHandler(.allow)
                }
                return
            }
            decisionHandler(.allow)
            return
        }
        if navigationAction.targetFrame?.isMainFrame == true && (scheme == "https" || scheme == "mailto") {
            openExternalURL(url.absoluteString) { _ in }
        }
        decisionHandler(.cancel)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationResponse: WKNavigationResponse,
        decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
    ) {
        guard navigationResponse.isForMainFrame else {
            decisionHandler(.allow)
            return
        }
        guard let url = navigationResponse.response.url else {
            navigationInFlight = false
            pageLoaded = false
            bridge.disarm(clearCommittedPage: true)
            showStartFailure()
            decisionHandler(.cancel)
            return
        }
        let scheme = url.scheme?.lowercased() ?? ""
        if scheme == "blob" || scheme == "data" || scheme == "about" {
            decisionHandler(.allow)
            return
        }
        guard scheme == "http",
              url.host == "127.0.0.1",
              url.port == Int(assetServer.port),
              let http = navigationResponse.response as? HTTPURLResponse,
              http.statusCode == 200,
              http.value(forHTTPHeaderField: LocalAssetServer.serverProofHeader) == assetServer.instanceProof,
              let genHeader = http.value(forHTTPHeaderField: LocalAssetServer.serverGenerationHeader),
              let responseGen = Int(genHeader) else {
            navigationInFlight = false
            pageLoaded = false
            bridge.disarm(clearCommittedPage: true)
            showStartFailure()
            decisionHandler(.cancel)
            return
        }
        Task { @MainActor [weak self] in
            guard let self else {
                decisionHandler(.cancel)
                return
            }
            guard let activeGen = await self.proveAssetServerOffMainActor(),
                  responseGen == activeGen,
                  self.assetServer.hasServedPage(inGeneration: responseGen) else {
                self.navigationInFlight = false
                self.pageLoaded = false
                self.bridge.disarm(clearCommittedPage: true)
                self.showStartFailure()
                decisionHandler(.cancel)
                return
            }
            self.bridge.admitVerifiedNavigation(serverGeneration: responseGen)
            #if DEBUG
            self.recordUITestNavigationEvent("responseAdmitted")
            #endif
            decisionHandler(.allow)
        }
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navigationInFlight = false
        pageLoaded = bridge.hasCommittedVerifiedPage
        if pageLoaded {
            provisionalNavigationRetryCount = 0
        }
        #if DEBUG
        recordUITestNavigationEvent("didFinish")
        #endif
        stripScribbleInteractions(in: webView)
        setNeedsStatusBarAppearanceUpdate()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        navigationInFlight = false
        #if DEBUG
        recordUITestNavigationEvent("didFail", error: error)
        #endif
        if (error as NSError).code == NSURLErrorCancelled { return }
        if !pageLoaded {
            pageLoaded = false
            bridge.disarm(clearCommittedPage: true)
            showStartFailure()
        }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        navigationInFlight = false
        #if DEBUG
        recordUITestNavigationEvent("didFailProvisionalNavigation", error: error)
        #endif
        if (error as NSError).code == NSURLErrorCancelled { return }
        pageLoaded = false
        bridge.disarm(clearCommittedPage: true)
        if provisionalNavigationRetryCount < Self.maxProvisionalNavigationRetries {
            provisionalNavigationRetryCount += 1
            if assetServer.isReady {
                startVerifiedNavigation()
            } else {
                Task { @MainActor [weak self] in
                    await self?.loadWatercolorPageOffMainActor()
                }
            }
            return
        }
        showStartFailure()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        Self.releaseHeldTouchRecognizers(in: view.window ?? view)
        #if DEBUG
        recordUITestNavigationEvent("webContentProcessDidTerminate")
        #endif
        navigationInFlight = false
        pageLoaded = false
        provisionalNavigationRetryCount = 0
        nativeChromeWatchdog?.cancel()
        nativeChromeWatchdog = nil
        endNativeCameraIfNeeded()
        isPencilHovering = false
        lastPublishedPencilActive = false
        lastPublishedTwist = -1
        lastPublishedInsetsSignature = ""
        hoverRingView?.hideRing()
        squeezeStripView?.dismissStrip()
        if let observer = touchObserver {
            observer.isEnabled = false
            observer.isEnabled = true
        }
        #if DEBUG
        resetUITestPageProbe()
        #endif
        bridge.handleWebContentProcessDidTerminate()
        if view.window?.windowScene?.activationState == .background {
            return
        }
        webProcessRecoveryTask?.cancel()
        webProcessRecoveryTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(250))
            guard !Task.isCancelled, let self, !self.pageLoaded else { return }
            await self.loadWatercolorPageOffMainActor()
        }
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        if let url = navigationAction.request.url {
            openExternalURL(url.absoluteString) { _ in }
        }
        return nil
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptAlertPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor () -> Void
    ) {
        guard view.window != nil, presentedViewController == nil else {
            completionHandler()
            return
        }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptConfirmPanelWithMessage message: String,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor (Bool) -> Void
    ) {
        guard view.window != nil, presentedViewController == nil else {
            completionHandler(false)
            return
        }
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
        present(alert, animated: true)
    }

    func webView(
        _ webView: WKWebView,
        runJavaScriptTextInputPanelWithPrompt prompt: String,
        defaultText: String?,
        initiatedByFrame frame: WKFrameInfo,
        completionHandler: @escaping @MainActor (String?) -> Void
    ) {
        guard view.window != nil, presentedViewController == nil else {
            completionHandler(nil)
            return
        }
        let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        alert.addTextField { field in
            field.text = defaultText
        }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in
            completionHandler(alert.textFields?.first?.text)
        })
        present(alert, animated: true)
    }

    @objc private func keySelectAll() { Task { await ctrlStore.invoke("selection.selectAll") } }
    @objc private func keyDuplicateSelection() { Task { await ctrlStore.invoke("selection.duplicate") } }
    @objc private func keyCopySelection() { Task { await ctrlStore.invoke("selection.clipboard", .string("copy")) } }
    @objc private func keyCutSelection() { Task { await ctrlStore.invoke("selection.clipboard", .string("cut")) } }
    @objc private func keyPasteSelection() { Task { await ctrlStore.invoke("selection.clipboard", .string("paste")) } }
    @objc private func keyGroupSelection() { Task { await ctrlStore.invoke("selection.arrange", .string("group")) } }
    @objc private func keyUngroupSelection() { Task { await ctrlStore.invoke("selection.arrange", .string("ungroup")) } }
    @objc private func keyDeleteSelection() { Task { await ctrlStore.invoke("selection.delete") } }

}
