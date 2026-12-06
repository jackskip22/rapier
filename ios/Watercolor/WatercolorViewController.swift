// SPDX-License-Identifier: AGPL-3.0-only
// Hosts the bundled Watercolor page edge-to-edge on iPad (landscape, portrait, Split View,
// Stage Manager) and iPhone, delivering Apple Pencil (pressure, tilt, M2+ hover zOffset,
// Pencil Pro barrel roll and squeeze, double-tap, palm rejection), hardware keyboard shortcuts,
// canvas haptics, live Dark Mode and safe-area updates, and VoiceOver support.
import CoreGraphics
import ImageIO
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

// App Store Review Guideline 3.1.1: rejects external digital checkout, donation, and competing-store destinations
// while allowing support mailto: links and neutral open-source license documentation.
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
    private var keyboardBottomInset: CGFloat = 0
    private var lastPublishedInsetsSignature: String = ""
    private var startFailureView: UIView?
    nonisolated(unsafe) private var startRetryTimer: Timer?
    nonisolated(unsafe) private var initialLaunchTask: Task<Void, Never>?
    private(set) var initialLaunchInFlight = false
    private var assetServerRetryInFlight = false
    private let loadInitialPage: Bool
    static let maxProvisionalNavigationRetries = 2
    // The verified main-frame navigation finished. Admitting its response headers does not finish its body.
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
    private var nativeCameraGestureActive: Bool = false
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

    #if DEBUG
    private let uiTestMode: Bool
    private var waitingForCleanWebsiteData = false
    private var uiTestStatusView: UIView?
    private var uiTestButtons: [UIButton] = []
    private var uiTestKeyboardEvents: [[String: Any]] = []
    private var uiTestKeyboardEventSequence = 0
    private var uiTestNavigationEvents: [[String: Any]] = []
    private var uiTestNavigationEventSequence = 0
    private var uiTestLastPageStatus: [String: Any] = [:]
    private var uiTestStatusReadInFlight = false
    private var uiTestStatusReadSequence = 0
    private var uiTestStatusReadError = ""
    nonisolated(unsafe) private var uiTestPollTimer: Timer?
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
        startRetryTimer?.invalidate()
        #if DEBUG
        uiTestPollTimer?.invalidate()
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

        // Keep isAccessibilityElement false so VoiceOver traverses every button, swatch, and sheet inside the DOM.
        wk.isAccessibilityElement = false
        wk.accessibilityIdentifier = "watercolor-canvas-webview"
        wk.accessibilityLabel = "Watercolor Studio"
        wk.accessibilityHint = "Paint with your finger or Apple Pencil, or use two fingers to zoom and pan"

        #if DEBUG
        wk.isInspectable = true
        #endif

        // Keep single-finger strokes, two-finger pinch-zoom, and Apple Pencil exclusively inside the canvas.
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
                self.loadWatercolorPage()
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

    // Loads the page only from a listener this process holds and has just probed. Otherwise it fails closed: no
    // navigation, no bridge, the start failure shown over the window, and the page's saved drafts untouched in the
    // fixed origin until a retry holds the port again.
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
        startRetryTimer?.invalidate()
        startRetryTimer = nil
        nativeChromeWatchdog?.cancel()
        nativeChromeWatchdog = nil
        #if DEBUG
        uiTestPollTimer?.invalidate()
        uiTestPollTimer = nil
        controlStore.onUITestStateChanged = nil
        #endif
        webView?.stopLoading()
    }

    func onSceneWillResignActive() {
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
        syncRestingPencilGuardToPage()
    }

    func onSceneForeground() {
        WatercolorIntentDispatcher.shared.activeStore = controlStore
        guard !initialLaunchInFlight else { return }
        guard let gen = proveAssetServer() else { return }
        if !pageLoaded {
            provisionalNavigationRetryCount = 0
            loadWatercolorPage()
        } else {
            bridge.rearmExistingPageAfterServerRecovery(serverGeneration: gen)
            documents.notifyForegroundCheck()
            syncPencilPreferencesToPage()
            syncRestingPencilGuardToPage()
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

    // The same words and look as the app's start failure screen (WatercolorApp.swift), laid over the window.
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
            cover.addSubview(note)
            view.addSubview(cover)
            NSLayoutConstraint.activate([
                cover.leadingAnchor.constraint(equalTo: view.leadingAnchor),
                cover.trailingAnchor.constraint(equalTo: view.trailingAnchor),
                cover.topAnchor.constraint(equalTo: view.topAnchor),
                cover.bottomAnchor.constraint(equalTo: view.bottomAnchor),
                note.leadingAnchor.constraint(equalTo: cover.layoutMarginsGuide.leadingAnchor),
                note.trailingAnchor.constraint(equalTo: cover.layoutMarginsGuide.trailingAnchor),
                note.centerYAnchor.constraint(equalTo: cover.centerYAnchor),
            ])
            startFailureView = cover
            UIAccessibility.post(notification: .screenChanged, argument: note)
        }
        webView?.isUserInteractionEnabled = false
        if startRetryTimer == nil {
            startRetryTimer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    await self?.retryAssetServerOffMainActor()
                }
            }
        }
    }

    private func retryAssetServerOffMainActor() async {
        guard !assetServerRetryInFlight else { return }
        assetServerRetryInFlight = true
        defer { assetServerRetryInFlight = false }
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
        }
    }

    private func hideStartFailure() {
        startRetryTimer?.invalidate()
        startRetryTimer = nil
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

    // The page puts its own toolbar away when the chrome is native. If the registry then never arrives or cannot be read,
    // nothing is left to paint with. So the page gets its toolbar back: checkpoint, clear the flag, load it again.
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
            self?.loadWatercolorPage()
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
        // In native studio mode Watercolor follows the window/system appearance so live Dark Mode changes
        // (Control Center, system schedule) are never blocked by pinning overrideUserInterfaceStyle at boot.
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
        info.jobName = jobName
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

    // MARK: - Apple Pencil (Hover, Barrel Roll, Squeeze, Double-Tap, Palm Rejection)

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

        // Native two-finger pinch-to-zoom and two-finger pan directly driving the canvas camera.
        // Keep cancelsTouchesInView false and recognize simultaneously with WKWebView's touch recognizer
        // so finger-1 WebKit touch recognition never blocks two-finger pinch/pan; JS rolls back any
        // single-finger draft stroke immediately when two touches land or native camera starts.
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
            // A touch that reaches the canvas is paint: Neon's ring steps aside.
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

        if pencilActive != lastPublishedPencilActive || twist != lastPublishedTwist || suppressDirect != lastPublishedSuppressTouch {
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
                "active": pencilActive,
                "hovering": isPencilHovering,
                "rollAngle": Double(telemetry.rollAngle),
                "altitudeAngle": Double(telemetry.altitudeAngle),
                "azimuthAngle": Double(telemetry.azimuthAngle),
                "twist": twist,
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

        // With the native studio on iOS 26, the squeeze opens Neon's paint ring where the pencil is.
        if resolved == .showContextualPalette && featureSwitches.nativeInterface, #available(iOS 26.0, *) {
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

    // MARK: - Hardware Keyboard Shortcuts & Menu Bar Actions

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
        _ = printCurrentPage(jobName: title ?? "Painting")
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

    // MARK: - VoiceOver Actions & Announcements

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

    // MARK: - Apple Pencil Scribble Suppression

    private func stripScribbleInteractions(in rootView: UIView?) {
        guard let rootView else { return }
        for interaction in rootView.interactions where interaction is UIScribbleInteraction {
            rootView.removeInteraction(interaction)
        }
        for child in rootView.subviews {
            stripScribbleInteractions(in: child)
        }
    }

    // MARK: - Trait, Keyboard & Safe-Area Observers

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

    // MARK: - WKNavigationDelegate & Crash Recovery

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
            // A main-frame load of this origin happens only through a listener proven this moment.
            if navigationAction.targetFrame?.isMainFrame == true {
                guard proveAssetServer() != nil else {
                    navigationInFlight = false
                    decisionHandler(.cancel)
                    return
                }
                bridge.disarm(clearCommittedPage: true)
                pageLoaded = false
                #if DEBUG
                resetUITestPageProbe()
                recordUITestNavigationEvent("navigationAllowed")
                #endif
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
              let responseGen = Int(genHeader),
              let activeGen = proveAssetServer(),
              responseGen == activeGen,
              assetServer.hasServedPage(inGeneration: responseGen) else {
            navigationInFlight = false
            pageLoaded = false
            bridge.disarm(clearCommittedPage: true)
            showStartFailure()
            decisionHandler(.cancel)
            return
        }
        bridge.admitVerifiedNavigation(serverGeneration: responseGen)
        #if DEBUG
        recordUITestNavigationEvent("responseAdmitted")
        #endif
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        navigationInFlight = false
        // A listener can become unavailable after the verified response arrived. Keep a completed page in that case;
        // isBridgeAdmitted also requires a live listener and would confuse that outage with an unfinished document.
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
        // Headers may already have admitted the bridge when delivery of the document fails. Only a navigation that
        // actually finished is protected from startup recovery; an incomplete page must use the existing retry path.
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
            if proveAssetServer() != nil {
                loadWatercolorPage()
            }
            return
        }
        showStartFailure()
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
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
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
            MainActor.assumeIsolated {
                guard let self, !self.pageLoaded else { return }
                self.loadWatercolorPage()
            }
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

    // MARK: - DEBUG UI-Test Instrumentation (Stripped from Release / TestFlight)

    #if DEBUG
    private static func makeUITestRecorderScript() -> WKUserScript {
        let js = """
        (function () {
          var diag = {
            pointerTypes: {},
            lastPointers: [],
            penSample: null,
            focusEvents: [],
            bootEvents: [],
            errors: [],
            webgpuChecked: false,
            webgpuAvailable: false,
            webgpuAdapter: false,
            webgpuError: '',
            lastSaveResult: null,
            lastShareDone: false,
            lastAction: ''
          };
          window.__watercolorTestDiag = diag;
          function sourceName(source) {
            var text = String(source || '');
            if (text.startsWith('data:')) return text.split(',')[0].slice(0, 120) + ',[omitted]';
            return text.slice(0, 300);
          }
          diag.describeScript = function (script) {
            return script ? {id: script.id || '', type: script.type || '', src: sourceName(script.src),
              async: script.async === true, defer: script.defer === true} : null;
          };
          function recordBoot(event) {
            diag.bootEvents.push({timestamp: Date.now(), event: event.type, readyState: document.readyState,
              scriptCount: document.scripts.length});
            if (diag.bootEvents.length > 16) diag.bootEvents.shift();
          }
          recordBoot({type: 'documentStart'});
          document.addEventListener('readystatechange', recordBoot);
          document.addEventListener('DOMContentLoaded', recordBoot, {once: true});
          window.addEventListener('load', recordBoot, {once: true});
          function recordError(error) {
            diag.errors.push(error);
            if (diag.errors.length > 16) diag.errors.shift();
          }
          window.addEventListener('error', function (event) {
            recordError({timestamp: Date.now(), kind: 'error', name: event.error && event.error.name || '',
              message: String(event.message || '').slice(0, 500),
              source: sourceName(event.filename || event.target && event.target.src),
              line: event.lineno || 0, column: event.colno || 0});
          }, true);
          window.addEventListener('unhandledrejection', function (event) {
            var reason = event.reason;
            recordError({timestamp: Date.now(), kind: 'unhandledrejection',
              name: reason && typeof reason.name === 'string' ? reason.name : typeof reason,
              message: reason && typeof reason.message === 'string' ? reason.message.slice(0, 500) : '',
              source: '', line: 0, column: 0});
          });
          // Observe focus without moving it. Metadata only: no document text, field values, or selection contents.
          function describeFocus(element) {
            if (!element) return null;
            var inert = element.closest ? element.closest('[inert]') : null;
            return {
              tag: element === window ? 'WINDOW' : element === document ? 'DOCUMENT' : element.tagName || '',
              id: element.id || '',
              type: element.getAttribute ? element.getAttribute('type') || '' : '',
              className: element.getAttribute ? element.getAttribute('class') || '' : '',
              editable: element.isContentEditable === true,
              inputMode: element.getAttribute ? element.getAttribute('inputmode') || '' : '',
              inertOwner: inert ? inert.id || inert.tagName || '' : ''
            };
          }
          diag.readFocus = function () {
            return {
              capturedAt: Date.now(),
              documentHasFocus: document.hasFocus(),
              activeFocus: describeFocus(document.activeElement),
              focusEvents: diag.focusEvents.slice()
            };
          };
          function recordFocus(event) {
            diag.focusEvents.push({
              timestamp: Date.now(),
              event: event.type,
              target: describeFocus(event.target),
              relatedTarget: describeFocus(event.relatedTarget),
              activeFocus: describeFocus(document.activeElement),
              documentHasFocus: document.hasFocus()
            });
            if (diag.focusEvents.length > 32) diag.focusEvents.shift();
          }
          window.addEventListener('focusin', recordFocus, true);
          window.addEventListener('focusout', recordFocus, true);
          window.addEventListener('focus', recordFocus);
          window.addEventListener('blur', recordFocus);
          // On window in the capture phase, registered at document start: it sees every pointer before the page's own listeners.
          function recordPointer(e) {
            var targetTag = e.target && e.target.tagName ? String(e.target.tagName) : '';
            diag.lastPointers.push({
              t: e.type, ptr: e.pointerId, pt: e.pointerType || '',
              w: Math.round((e.width || 0) * 10) / 10, h: Math.round((e.height || 0) * 10) / 10,
              x: Math.round(e.clientX || 0), y: Math.round(e.clientY || 0), target: targetTag
            });
            if (diag.lastPointers.length > 16) diag.lastPointers.shift();
          }
          window.addEventListener('pointerdown', function (e) {
            diag.pointerTypes[e.pointerType || 'unknown'] = (diag.pointerTypes[e.pointerType || 'unknown'] || 0) + 1;
            recordPointer(e);
            if (e.pointerType === 'pen') {
              diag.penSample = { pressure: e.pressure, tiltX: e.tiltX, tiltY: e.tiltY, twist: e.twist || 0,
                altitudeAngle: e.altitudeAngle, azimuthAngle: e.azimuthAngle };
            }
          }, true);
          window.addEventListener('pointerup', recordPointer, true);
          window.addEventListener('pointercancel', recordPointer, true);
          window.addEventListener('rapier:platform-save-result', function (e) {
            diag.lastSaveResult = e.detail || null;
          });
          (async function () {
            try {
              diag.webgpuAvailable = !!(navigator && navigator.gpu);
              if (diag.webgpuAvailable) {
                var adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
                diag.webgpuAdapter = !!adapter;
                if (!adapter) diag.webgpuError = 'requestAdapter_returned_null';
              } else {
                diag.webgpuError = 'navigator_gpu_missing';
              }
            } catch (err) {
              diag.webgpuError = String(err && err.message || err);
            } finally {
              diag.webgpuChecked = true;
            }
          })();
          window.__watercolorTestAction = async function (action) {
            diag.lastAction = String(action);
            if (action === 'probePen') {
              var canvas = document.querySelector('canvas, .rapier-draw-canvas') || document.body;
              var rect = canvas.getBoundingClientRect();
              var cx = rect.left + rect.width * 0.55;
              var cy = rect.top + rect.height * 0.48;
              var down = new PointerEvent('pointerdown', {
                bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true,
                clientX: cx, clientY: cy, pressure: 0.68, tiltX: 22, tiltY: -16, altitudeAngle: 1.1104, azimuthAngle: 5.6657, twist: 30, buttons: 1
              });
              var move = new PointerEvent('pointermove', {
                bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true,
                clientX: cx + 60, clientY: cy + 28, pressure: 0.82, tiltX: 26, tiltY: -14, twist: 35, buttons: 1
              });
              var up = new PointerEvent('pointerup', {
                bubbles: true, cancelable: true, pointerId: 41, pointerType: 'pen', isPrimary: true,
                clientX: cx + 60, clientY: cy + 28, pressure: 0, tiltX: 26, tiltY: -14, twist: 35, buttons: 0
              });
              canvas.dispatchEvent(down);
              canvas.dispatchEvent(move);
              canvas.dispatchEvent(up);
              return true;
            }
            if (action === 'tapUnavailablePigment') {
              var swatches = Array.from(document.querySelectorAll('[data-water-pigment]'));
              if (swatches.length <= 5) {
                var paletteBtn = document.querySelector('[data-draw-act="waterPigments"]');
                if (paletteBtn) paletteBtn.click();
                swatches = Array.from(document.querySelectorAll('[data-water-pigment]'));
              }
              if (swatches.length > 5) {
                swatches[5].click();
                return swatches[5].getAttribute('data-water-pigment');
              }
              return null;
            }
            if (action === 'savePainting') {
              var svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><rect width="320" height="240" fill="#faf9f6"/></svg>');
              var blob = new Blob([svgBytes], { type: 'image/svg+xml' });
              return await window.RapierPlatform.files.saveAs(blob, 'Simulator-Wash.svg', { documentGeneration: 1, documentRevision: 1 });
            }
            if (action === 'sharePainting') {
              var shareBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="320" height="240"><circle cx="160" cy="120" r="72" fill="#2f56c8"/></svg>');
              var shareBlob = new Blob([shareBytes], { type: 'image/svg+xml' });
              var res = await window.RapierPlatform.host.share(shareBlob, 'Watercolor-Share.svg', 'image/svg+xml');
              diag.lastShareDone = !!res;
              return res;
            }
            if (action === 'seedPainting') {
              var c = document.createElement('canvas');
              c.width = 240; c.height = 160;
              var ctx = c.getContext('2d');
              if (ctx) {
                ctx.strokeStyle = 'rgba(47, 86, 200, 0.72)';
                ctx.lineCap = 'round';
                ctx.lineWidth = 28;
                ctx.beginPath();
                ctx.moveTo(32, 112);
                ctx.bezierCurveTo(84, 34, 152, 128, 208, 48);
                ctx.stroke();
              }
              var dataUrl = c.toDataURL('image/png');
              var base64 = dataUrl.split(',')[1] || '';
              if (window.RapierControls && typeof window.RapierControls.invoke === 'function') {
                return await window.RapierControls.invoke('canvas.addImage', JSON.stringify({
                  name: 'study.png',
                  mime: 'image/png',
                  base64: base64
                }));
              }
              return null;
            }
            return null;
          };
        })();
        """
        return WKUserScript(source: js, injectionTime: .atDocumentStart, forMainFrameOnly: true)
    }

    private final class UITestActionButton: UIButton {
        private var customActivationPoint: CGPoint?

        override var accessibilityActivationPoint: CGPoint {
            get {
                if let customActivationPoint {
                    return customActivationPoint
                }
                let screenRect = UIAccessibility.convertToScreenCoordinates(bounds, in: self)
                if !screenRect.isEmpty && !screenRect.isNull {
                    return CGPoint(x: screenRect.midX, y: screenRect.midY)
                }
                return super.accessibilityActivationPoint
            }
            set {
                customActivationPoint = newValue
                super.accessibilityActivationPoint = newValue
            }
        }

        override func accessibilityActivate() -> Bool {
            sendActions(for: .touchUpInside)
            return true
        }
    }

    var uiTestButtonsForTesting: [UIButton] { uiTestButtons }
    var uiTestStatusValueForTesting: String? { uiTestStatusView?.accessibilityValue }

    func installUITestProbeViewForTesting(includeScenarioProbes: Bool, startPollTimer: Bool = false) {
        installUITestProbeView(includeScenarioProbes: includeScenarioProbes, startPollTimer: startPollTimer)
    }

    func uiTestProbeHierarchySnapshotForTesting() -> [String: Any] {
        uiTestProbeHierarchySnapshot()
    }

    private func installUITestProbeView(
        includeScenarioProbes: Bool = ProcessInfo.processInfo.arguments.contains("-UITestScenarioProbes"),
        startPollTimer: Bool = true
    ) {
        guard uiTestStatusView == nil else { return }
        let probe = UIView(frame: CGRect(x: 0, y: 0, width: 1, height: 1))
        probe.backgroundColor = .clear
        probe.isUserInteractionEnabled = false
        probe.isAccessibilityElement = true
        probe.accessibilityIdentifier = "watercolor-uitest-status"
        probe.accessibilityLabel = "Watercolor UI Test Status"
        probe.accessibilityValue = "{}"
        view.addSubview(probe)
        self.uiTestStatusView = probe

        var actions: [(String, Selector)] = [
            ("uitest-probe-pen", #selector(runUITestProbePen)),
            ("uitest-tap-unavailable", #selector(runUITestTapUnavailable)),
            ("uitest-save-painting", #selector(runUITestSavePainting)),
            ("uitest-share-painting", #selector(runUITestSharePainting)),
            ("uitest-seed-painting", #selector(runUITestSeedPainting)),
        ]
        if includeScenarioProbes {
            actions.append(contentsOf: [
                ("uitest-reopen-saved", #selector(runUITestReopenSaved)),
                ("uitest-open-empty", #selector(runUITestOpenEmpty)),
                ("uitest-open-unsupported", #selector(runUITestOpenUnsupported)),
                ("uitest-open-48mp", #selector(runUITestOpen48MP)),
                ("uitest-save-fulldisk", #selector(runUITestSaveFullDisk)),
            ])
        }
        for item in actions {
            let btn = UITestActionButton(type: .custom)
            btn.alpha = 1.0
            btn.backgroundColor = UIColor.white.withAlphaComponent(0.015)
            btn.isOpaque = false
            btn.isAccessibilityElement = true
            btn.accessibilityTraits = .button
            btn.accessibilityIdentifier = item.0
            btn.accessibilityLabel = item.0
            btn.addTarget(self, action: item.1, for: .touchUpInside)
            view.addSubview(btn)
            uiTestButtons.append(btn)
        }
        layoutUITestButtons()

        if startPollTimer {
            uiTestPollTimer = Timer.scheduledTimer(withTimeInterval: 0.35, repeats: true) { [weak self] _ in
                Task { @MainActor in
                    self?.refreshUITestStatus()
                }
            }
        }
    }

    private func layoutUITestButtons() {
        guard !uiTestButtons.isEmpty else { return }
        var visibleBounds = view.bounds
        if let window = view.window {
            let inViewFromWindow = view.convert(window.bounds, from: window)
            let winIntersect = visibleBounds.intersection(inViewFromWindow)
            if !winIntersect.isNull && !winIntersect.isEmpty {
                visibleBounds = winIntersect
            }
            if let sceneSpace = window.windowScene?.coordinateSpace {
                let inViewFromScene = view.convert(sceneSpace.bounds, from: sceneSpace)
                let sceneIntersect = visibleBounds.intersection(inViewFromScene)
                if !sceneIntersect.isNull && !sceneIntersect.isEmpty {
                    visibleBounds = sceneIntersect
                }
            }
        }
        let safe = view.safeAreaInsets
        let minVisibleX = max(visibleBounds.minX, safe.left)
        let maxVisibleX = min(visibleBounds.maxX, view.bounds.width - safe.right)
        let minVisibleY = max(visibleBounds.minY, safe.top)
        let maxVisibleY = min(visibleBounds.maxY, view.bounds.height - safe.bottom)

        let buttonSize: CGFloat = 28
        let step: CGFloat = 32
        let columns = uiTestButtons.count > 5 ? 2 : 1
        let rows = (uiTestButtons.count + columns - 1) / columns
        // Inset well inside iPadOS 26's right-edge window-resize border while staying clear of center canvas strokes (dx <= 0.72),
        // top tool/document bars, notices, left-docked wells, and bottom studio bar/trays in every orientation.
        let trailingInset: CGFloat = visibleBounds.width >= 600 ? 48 : 16
        let baseRightX = max(minVisibleX + CGFloat(columns) * step + 8, maxVisibleX - trailingInset)
        let totalHeight = CGFloat(rows) * step - (step - buttonSize)
        let minStartY = minVisibleY + 148
        let maxStartY = max(minStartY, maxVisibleY - 196 - totalHeight)
        let idealStartY = visibleBounds.minY + (visibleBounds.height - totalHeight) * 0.5
        let startY = min(max(idealStartY, minStartY), maxStartY)
        for (index, button) in uiTestButtons.enumerated() {
            let col = index / rows
            let row = index % rows
            let x = baseRightX - CGFloat(col + 1) * buttonSize - CGFloat(col) * (step - buttonSize)
            let y = startY + CGFloat(row) * step
            let targetFrame = CGRect(x: x, y: y, width: buttonSize, height: buttonSize)
            if button.frame != targetFrame {
                button.frame = targetFrame
            }
            view.bringSubviewToFront(button)
        }
    }

    @objc private func runUITestProbePen() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('probePen');", completionHandler: nil)
    }

    @objc private func runUITestTapUnavailable() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('tapUnavailablePigment');", completionHandler: nil)
    }

    @objc private func runUITestSavePainting() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('savePainting');", completionHandler: nil)
    }

    @objc private func runUITestSharePainting() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('sharePainting');", completionHandler: nil)
    }

    @objc private func runUITestSeedPainting() {
        webView?.evaluateJavaScript("window.__watercolorTestAction && window.__watercolorTestAction('seedPainting');", completionHandler: nil)
    }

    @objc private func runUITestReopenSaved() {
        let baseDocsDir = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let savesDir = baseDocsDir.appendingPathComponent("UITestSaves", isDirectory: true)
        let paintingSVG = savesDir.appendingPathComponent("Painting.svg", isDirectory: false)
        let fallbackSVG = savesDir.appendingPathComponent("Simulator-Wash.svg", isDirectory: false)
        let saved = FileManager.default.fileExists(atPath: paintingSVG.path) ? paintingSVG : fallbackSVG
        Task { @MainActor [weak self] in
            guard let self else { return }
            _ = await self.controlStore.invoke("new")
            self.documents.detachCurrentFile()
            self.publishUITestStatus()
            self.documents.enqueueExternalURL(saved)
        }
    }

    @objc private func runUITestOpenEmpty() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-empty.svg", isDirectory: false)
        try? Data().write(to: url, options: .atomic)
        documents.enqueueExternalURL(url)
    }

    @objc private func runUITestOpenUnsupported() {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-archive.zip", isDirectory: false)
        try? Data([0x50, 0x4B, 0x03, 0x04, 0x00, 0x01, 0x02, 0x03]).write(to: url, options: .atomic)
        documents.enqueueExternalURL(url)
    }

    @objc private func runUITestOpen48MP() {
        documents.detachCurrentFile()
        publishUITestStatus()
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("uitest-48mp.jpg", isDirectory: false)
        Task.detached(priority: .userInitiated) { [weak self] in
            autoreleasepool {
                let width = 8064
                let height = 6048
                let space = CGColorSpaceCreateDeviceGray()
                if let ctx = CGContext(
                    data: nil,
                    width: width,
                    height: height,
                    bitsPerComponent: 8,
                    bytesPerRow: width,
                    space: space,
                    bitmapInfo: CGImageAlphaInfo.none.rawValue
                ) {
                    ctx.setFillColor(gray: 0.9, alpha: 1.0)
                    ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
                    if let cg = ctx.makeImage(),
                       let dest = CGImageDestinationCreateWithURL(url as CFURL, "public.jpeg" as CFString, 1, nil) {
                        CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.8] as CFDictionary)
                        _ = CGImageDestinationFinalize(dest)
                    }
                }
            }
            await MainActor.run {
                self?.documents.enqueueExternalURL(url)
            }
        }
    }

    @objc private func runUITestSaveFullDisk() {
        let originalProvider = documents.availableDiskCapacityProvider
        documents.availableDiskCapacityProvider = { _ in 0 }
        defer { documents.availableDiskCapacityProvider = originalProvider }
        let payload = Data("<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>".utf8)
        do {
            _ = try documents.beginTransfer([
                "purpose": "saveAs",
                "requestId": "uitest-fulldisk-\(UUID().uuidString)",
                "name": "FullDisk.svg",
                "mime": "image/svg+xml",
                "payloadLength": payload.count,
                "payloadDigest": WatercolorDocuments.sha256Hex(payload),
            ])
        } catch {
            controlStore.postLocalNotice(error.localizedDescription)
            publishUITestStatus()
        }
    }

    private func uiTestFirstResponder(in root: UIView) -> UIResponder? {
        if root.isFirstResponder { return root }
        if let controller = root.next as? UIViewController, controller.isFirstResponder { return controller }
        for child in root.subviews {
            if let responder = uiTestFirstResponder(in: child) { return responder }
        }
        return nil
    }

    private func uiTestNativeFocusSnapshot() -> [String: Any] {
        var responder: UIResponder?
        if let window = view.window {
            let windows = window.windowScene?.windows ?? [window]
            // A native presentation can use another window in this scene. Inspect its key window first.
            for candidate in windows.filter({ $0.isKeyWindow }) + windows.filter({ !$0.isKeyWindow }) {
                if let found = uiTestFirstResponder(in: candidate) {
                    responder = found
                    break
                }
            }
        } else {
            responder = uiTestFirstResponder(in: view)
        }
        if responder == nil, isFirstResponder { responder = self }
        var snapshot: [String: Any] = [
            "capturedAt": Date().timeIntervalSince1970 * 1000,
            "keyboardBottomInset": Double(keyboardBottomInset),
            "nativeFirstResponder": NSNull(),
        ]
        if let responder {
            snapshot["nativeFirstResponder"] = [
                "className": String(describing: type(of: responder)),
                "accessibilityIdentifier": (responder as? UIView)?.accessibilityIdentifier ?? "",
            ]
        }
        return snapshot
    }

    private func recordUITestKeyboardEvent(_ name: String, frame: CGRect? = nil) {
        guard uiTestMode else { return }
        uiTestKeyboardEventSequence += 1
        let sequence = uiTestKeyboardEventSequence
        let pageEpoch = controlStore.pageEpoch
        var event = uiTestNativeFocusSnapshot()
        event["sequence"] = sequence
        event["event"] = name
        event["pageEpoch"] = pageEpoch
        event["pageFocus"] = NSNull()
        if let frame {
            event["keyboardFrame"] = [
                "x": Double(frame.minX), "y": Double(frame.minY),
                "width": Double(frame.width), "height": Double(frame.height),
            ]
        }
        uiTestKeyboardEvents.append(event)
        if uiTestKeyboardEvents.count > 32 { uiTestKeyboardEvents.removeFirst() }
        guard let webView else { return }
        // This read completes asynchronously. Its own capturedAt distinguishes it from the native notification time.
        let query = "JSON.stringify(window.__watercolorTestDiag && window.__watercolorTestDiag.readFocus ? window.__watercolorTestDiag.readFocus() : null);"
        webView.evaluateJavaScript(query) { [weak self, weak webView] result, _ in
            guard let text = result as? String else { return }
            MainActor.assumeIsolated {
                guard let self, let webView, self.webView === webView, self.controlStore.pageEpoch == pageEpoch,
                      let data = text.data(using: .utf8),
                      let focus = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
                      let index = self.uiTestKeyboardEvents.firstIndex(where: { ($0["sequence"] as? Int) == sequence }) else { return }
                self.uiTestKeyboardEvents[index]["pageFocus"] = focus
            }
        }
    }

    private func recordUITestNavigationEvent(_ name: String, error: Error? = nil) {
        guard uiTestMode else { return }
        uiTestNavigationEventSequence += 1
        var event: [String: Any] = [
            "sequence": uiTestNavigationEventSequence,
            "event": name,
            "capturedAt": Date().timeIntervalSince1970 * 1000,
            "pageEpoch": controlStore.pageEpoch,
            "pageLoaded": pageLoaded,
            "bridgeAdmitted": bridge.isBridgeAdmitted,
            "navigationInFlight": navigationInFlight,
            "nativeIsLoading": webView?.isLoading ?? false,
            "nativeEstimatedProgress": webView?.estimatedProgress ?? 0,
            "serverGeneration": assetServer.generation,
        ]
        if let error {
            let failure = error as NSError
            event["errorDomain"] = failure.domain
            event["errorCode"] = failure.code
        }
        uiTestNavigationEvents.append(event)
        if uiTestNavigationEvents.count > 32 {
            uiTestNavigationEvents.removeFirst(uiTestNavigationEvents.count - 32)
        }
        publishUITestStatus()
    }

    private func resetUITestPageProbe() {
        guard uiTestMode else { return }
        uiTestStatusReadSequence += 1
        uiTestStatusReadInFlight = false
        uiTestStatusReadError = ""
        uiTestLastPageStatus = [:]
        publishUITestStatus()
    }

    private static func styleName(_ style: UIUserInterfaceStyle?) -> String {
        switch style {
        case .dark: return "dark"
        case .light: return "light"
        default: return "unspecified"
        }
    }

    private static func uiTestRectDict(_ rect: CGRect) -> [String: Double] {
        guard !rect.isNull, rect.origin.x.isFinite, rect.origin.y.isFinite, rect.width.isFinite, rect.height.isFinite else {
            return ["x": 0, "y": 0, "width": 0, "height": 0]
        }
        return [
            "x": Double(rect.origin.x),
            "y": Double(rect.origin.y),
            "width": Double(rect.size.width),
            "height": Double(rect.size.height),
        ]
    }

    private func uiTestProbeHierarchySnapshot() -> [String: Any] {
        let reopenSummary: [String: Any]
        if let reopenBtn = uiTestButtons.first(where: { $0.accessibilityIdentifier == "uitest-reopen-saved" }) {
            reopenSummary = [
                "installed": true,
                "frameInView": Self.uiTestRectDict(reopenBtn.frame),
                "isHidden": reopenBtn.isHidden,
                "alpha": Double(reopenBtn.alpha),
            ]
        } else {
            reopenSummary = ["installed": false]
        }
        return [
            "windowSlot": windowSlot,
            "viewBounds": Self.uiTestRectDict(view.bounds),
            "presentedController": presentedViewController.map { String(describing: type(of: $0)) } ?? "",
            "reopenProbe": reopenSummary,
        ]
    }

    private func publishUITestStatus() {
        guard let probe = uiTestStatusView else { return }
        var status = uiTestLastPageStatus
        let nativeFocus = uiTestNativeFocusSnapshot()
        status["nativeFocusCapturedAt"] = nativeFocus["capturedAt"]
        status["keyboardBottomInset"] = nativeFocus["keyboardBottomInset"]
        status["nativeFirstResponder"] = nativeFocus["nativeFirstResponder"]
        status["nativeKeyboardEvents"] = uiTestKeyboardEvents
        status["nativeNavigationEvents"] = uiTestNavigationEvents
        status["nativeIsLoading"] = webView?.isLoading ?? false
        status["nativeEstimatedProgress"] = webView?.estimatedProgress ?? 0
        status["navigationInFlight"] = navigationInFlight
        status["pageLoaded"] = pageLoaded
        status["bridgeAdmitted"] = bridge.isBridgeAdmitted
        status["serverGeneration"] = assetServer.generation
        status["pageStatusReadInFlight"] = uiTestStatusReadInFlight
        status["pageStatusReadError"] = uiTestStatusReadError
        status["systemUserInterfaceStyle"] = Self.styleName(view.window?.windowScene?.traitCollection.userInterfaceStyle)
        status["effectiveUserInterfaceStyle"] = Self.styleName(traitCollection.userInterfaceStyle)
        status["windowOverrideUserInterfaceStyle"] = Self.styleName(view.window?.overrideUserInterfaceStyle)
        status["isDarkTheme"] = isDarkTheme
        status["preferredStatusBarStyle"] = preferredStatusBarStyle == .lightContent ? "lightContent" : "darkContent"
        status["swiftNativeCameraActive"] = nativeCameraGestureActive
        status["boundDocumentName"] = documents.boundDocument?.name ?? ""
        status["lastCompletedIntakeName"] = documents.lastCompletedIntakeNameForTesting
        status["localNoticeMessage"] = controlStore.localNotice?.message ?? ""
        status["lastControlInvokeId"] = controlStore.lastInvokeControlId
        status["lastControlInvokeOk"] = controlStore.lastInvokeResult?.ok ?? false
        status["lastControlInvokeReason"] = controlStore.lastInvokeResult?.reason ?? ""
        status["uiTestProbeDiagnostics"] = uiTestProbeHierarchySnapshot()
        guard let merged = try? JSONSerialization.data(withJSONObject: status, options: [.sortedKeys]),
              let value = String(data: merged, encoding: .utf8) else { return }
        probe.accessibilityValue = value
    }

    private func refreshUITestStatus() {
        guard let webView, uiTestStatusView != nil else { return }
        if let scene = view.window?.windowScene, scene.activationState == .background {
            return
        }
        // Native progress stays fresh even if the last page read never finishes. Keep only one such read outstanding.
        if uiTestStatusReadInFlight {
            publishUITestStatus()
            return
        }
        uiTestStatusReadInFlight = true
        uiTestStatusReadSequence += 1
        let sequence = uiTestStatusReadSequence
        let pageEpoch = controlStore.pageEpoch
        let query = """
        (function () {
          var p = window.RapierPlatform;
          var diag = window.__watercolorTestDiag || {};
          var bar = document.querySelector('.rapier-draw-toolbar');
          var box = bar ? bar.getBoundingClientRect() : null;
          var focus = diag.readFocus ? diag.readFocus() : {};
          var hint = document.querySelector('.rapier-draw-hint');
          var hintBox = hint ? hint.getBoundingClientRect() : null;
          var hintStyle = hint ? getComputedStyle(hint) : null;
          var confirmEl = document.getElementById('confirm-overlay');
          var webConfirmOpen = !!(confirmEl && !confirmEl.inert && confirmEl.getAttribute('aria-hidden') !== 'true');
          var confirmTitleEl = document.getElementById('confirm-title');
          var confirmMsgEl = document.getElementById('confirm-message');
          var drawState = window._rapierDrawPart && window._rapierDrawPart.state;
          var drawShapes = drawState && drawState.recipe && drawState.recipe.shapes;
          var visibleToasts = Array.from(document.querySelectorAll('#toast-root .toast')).filter(function (el) {
            if (el.hidden) return false;
            var r = el.getBoundingClientRect();
            var s = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0;
          });
          var recoveryToastVisible = visibleToasts.some(function (el) {
            return (el.textContent || '').indexOf('Unfinished drawing kept') >= 0;
          });
          var ctrlState = window.RapierControls && typeof window.RapierControls.state === 'function' ? window.RapierControls.state() : null;
          var nativeConfirm = null;
          try {
            if (ctrlState && ctrlState.values && ctrlState.values.confirmJson) {
              nativeConfirm = JSON.parse(ctrlState.values.confirmJson);
            }
          } catch (_) {}
          var confirmOpen = !!(nativeConfirm || webConfirmOpen);
          function frame(selector) {
            var element = document.querySelector(selector);
            if (!element) return null;
            var rect = element.getBoundingClientRect();
            return {x: rect.x, y: rect.y, width: rect.width, height: rect.height};
          }
          return JSON.stringify({
            pageStatusCapturedAt: Date.now(),
            locationHref: window.location.href,
            readyState: document.readyState,
            bootEvents: diag.bootEvents || [],
            errors: diag.errors || [],
            scriptCount: document.scripts.length,
            currentScript: diag.describeScript ? diag.describeScript(document.currentScript) : null,
            lastScript: diag.describeScript ? diag.describeScript(document.scripts[document.scripts.length - 1]) : null,
            isSecureContext: window.isSecureContext === true,
            nativeChrome: window.__RAPIER_NATIVE_CHROME || '',
            pageToolbarVisible: !!(box && box.width > 0 && box.height > 0 && box.bottom > 0 && box.top < window.innerHeight && getComputedStyle(bar).visibility !== 'hidden'),
            watercolorClass: document.documentElement.classList.contains('rapier-watercolor-app'),
            drawOpen: document.body ? document.body.classList.contains('rapier-draw-open') : false,
            hasCanvas: !!document.querySelector('canvas, .rapier-draw-canvas'),
            viewport: {width: window.innerWidth, height: window.innerHeight},
            stageFrame: frame('.rapier-draw-stage'),
            canvasFrame: frame('.rapier-draw-canvas'),
            paperFrame: frame('.rapier-draw-paper'),
            hintText: hint ? hint.textContent || '' : '',
            hintVisible: !!(hint && hint.textContent.trim() && !hint.hidden && hintBox.width > 0 && hintBox.height > 0 &&
              hintBox.right > 0 && hintBox.left < window.innerWidth && hintBox.bottom > 0 && hintBox.top < window.innerHeight &&
              hintStyle.visibility === 'visible' && hintStyle.display !== 'none' && Number(hintStyle.opacity) > 0),
            focusCapturedAt: focus.capturedAt || null,
            documentHasFocus: focus.documentHasFocus === true,
            activeFocus: focus.activeFocus || null,
            focusEvents: focus.focusEvents || [],
            platformId: p && p.environment ? p.environment.id : '',
            app: p && p.environment ? p.environment.app : '',
            carriedFeaturesAvailable: !!(p && p.environment && p.environment.carriedFeaturesAvailable),
            pointerTypes: diag.pointerTypes || {},
            lastPointers: diag.lastPointers || [],
            penSample: diag.penSample || null,
            webgpuChecked: !!diag.webgpuChecked,
            webgpuAvailable: !!diag.webgpuAvailable,
            webgpuAdapter: !!diag.webgpuAdapter,
            webgpuError: diag.webgpuError || '',
            lastSaveStatus: diag.lastSaveResult ? diag.lastSaveResult.status : '',
            lastSaveVerified: !!(diag.lastSaveResult && diag.lastSaveResult.verified),
            lastShareDone: !!diag.lastShareDone,
            lastAction: diag.lastAction || '',
            shapesCount: Array.isArray(drawShapes) ? drawShapes.length : 0,
            drawTool: drawState ? (drawState.tool || '') : '',
            nativeCameraActive: !!window.__rapierNativeCameraActive,
            canvasTouchesSize: drawState && drawState.canvasTouches ? drawState.canvasTouches.size : -1,
            drawPointerId: drawState && drawState.pointerId != null ? drawState.pointerId : null,
            drawGestureKind: drawState && drawState.gesture ? (drawState.gesture.kind || '') : '',
            drawHeldPress: !!(drawState && drawState.heldPress),
            pencilSuppressTouch: !!(window.__rapierPencilState && window.__rapierPencilState.suppressDirectCanvasTouch),
            progressOpen: !!(ctrlState && ctrlState.values && ctrlState.values.progressJson),
            backupSaved: !!(drawState && Number.isFinite(drawState.backupAt) && drawState.backupAt > 0 && !drawState.backupDirty),
            recoveryToastVisible: recoveryToastVisible,
            visibleToastCount: visibleToasts.length,
            recoveryMessage: ctrlState && ctrlState.values ? (ctrlState.values.recoveryMessage || '') : '',
            recoveryAction: ctrlState && ctrlState.values ? (ctrlState.values.recoveryAction || '') : '',
            noticeMessage: ctrlState && ctrlState.values ? (ctrlState.values.noticeMessage || '') : '',
            nativeNoticeSeq: (drawState && Number.isFinite(drawState.nativeNoticeSeq)) ? drawState.nativeNoticeSeq : 0,
            confirmOpen: confirmOpen,
            confirmNative: !!nativeConfirm,
            confirmWebOpen: webConfirmOpen,
            confirmTitle: nativeConfirm ? (nativeConfirm.title || '') : (webConfirmOpen && confirmTitleEl ? (confirmTitleEl.textContent || '') : ''),
            confirmMessage: nativeConfirm ? (nativeConfirm.message || '') : (webConfirmOpen && confirmMsgEl ? (confirmMsgEl.textContent || '') : ''),
            bodyIsLight: document.body ? document.body.classList.contains('light') : null,
            prefersColorSchemeDark: !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches),
            prefersColorSchemeLight: !!(window.matchMedia && window.matchMedia('(prefers-color-scheme: light)').matches)
          });
        })();
        """
        webView.evaluateJavaScript(query) { [weak self, weak webView] result, error in
            let text = result as? String
            let failure = error.map { String(String(describing: $0).prefix(500)) } ?? ""
            MainActor.assumeIsolated {
                guard let self, self.uiTestStatusReadSequence == sequence else { return }
                self.uiTestStatusReadInFlight = false
                self.uiTestStatusReadError = failure
                if let webView, self.webView === webView, self.controlStore.pageEpoch == pageEpoch,
                   let text, let data = text.data(using: .utf8),
                   let status = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    self.uiTestLastPageStatus = status
                }
                self.publishUITestStatus()
            }
        }
    }
    #endif
}
