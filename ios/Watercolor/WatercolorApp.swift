// SPDX-License-Identifier: AGPL-3.0-only
import UIKit

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    fileprivate static var nextWindowSlot: Int = 0
    fileprivate static var claimedSlots = Set<Int>()
    fileprivate static var activeControllers = NSHashTable<WatercolorViewController>.weakObjects()
    fileprivate static var activeScenes = NSHashTable<SceneDelegate>.weakObjects()

    static func allocateWindowSlot(preferred: Int? = nil) -> Int {
        if let preferred, preferred >= 1, !claimedSlots.contains(preferred) {
            claimedSlots.insert(preferred)
            nextWindowSlot = max(nextWindowSlot, preferred)
            return preferred
        }
        repeat {
            nextWindowSlot += 1
        } while claimedSlots.contains(nextWindowSlot)
        claimedSlots.insert(nextWindowSlot)
        return nextWindowSlot
    }

    static func releaseWindowSlot(_ slot: Int) {
        claimedSlots.remove(slot)
    }

    static func broadcastSceneCountChanged() {
        for controller in activeControllers.allObjects {
            controller.bridge.publishSceneCountChanged()
        }
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        true
    }

    func applicationWillTerminate(_ application: UIApplication) {
        var terminatedControllers = Set<ObjectIdentifier>()
        for scene in Self.activeScenes.allObjects {
            if let controller = scene.attachedController {
                terminatedControllers.insert(ObjectIdentifier(controller))
            }
            scene.prepareForTermination()
        }
        for controller in Self.activeControllers.allObjects where !terminatedControllers.contains(ObjectIdentifier(controller)) {
            controller.prepareForTermination()
        }
        LocalAssetServer.stopSharedForTermination()
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        config.delegateClass = SceneDelegate.self
        return config
    }

    override func buildMenu(with builder: UIMenuBuilder) {
        super.buildMenu(with: builder)
        guard builder.system == .main else { return }
        builder.insertChild(WatercolorViewController.makeFileMenu(), atStartOfMenu: .file)
        builder.insertChild(WatercolorViewController.makeNewDocumentMenu(), atStartOfMenu: .file)
        builder.replace(menu: .undoRedo, with: WatercolorViewController.makeUndoRedoMenu())
        builder.insertChild(WatercolorViewController.makeCanvasMenu(), atEndOfMenu: .view)
    }

    static func fallbackControlStore(excluding controller: WatercolorViewController? = nil) -> ControlStore? {
        activeControllers.allObjects.first(where: { $0 !== controller })?.controlStore
    }

    func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
        URLCache.shared.removeAllCachedResponses()
        NativePreviewImageCache.clearCache()
        let controllers = Self.activeControllers.allObjects
        for controller in controllers {
            controller.handleMemoryWarning()
        }
        if controllers.isEmpty {
            WatercolorDocuments.sweepStaleTemporaryDirectories(maxAge: 300)
        }
    }
}

@MainActor
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    private static let stateActivityType = "app.watercolor.scene.state"
    private static let windowSlotUserInfoKey = "windowSlot"

    var window: UIWindow?
    private var rootController: WatercolorViewController?
    fileprivate var attachedController: WatercolorViewController? { rootController }
    private var reservedSlot: Int?
    private var startupTask: Task<Void, Never>?
    private(set) var pendingOpenURLs: [URL] = []
    private let checkpointBackgroundGuard = BackgroundTaskGuard(name: "app.watercolor.pause-checkpoint")
    private(set) var activeCheckpointGeneration: Int = 0
    private(set) var checkpointInFlight: Bool = false

    func recordExternalOpenURL(_ url: URL) {
        guard url.isFileURL else { return }
        if let controller = rootController {
            controller.documents.enqueueExternalURL(url)
        } else {
            pendingOpenURLs.append(url)
        }
    }

    func flushPendingOpenURLs(into documents: WatercolorDocuments) {
        guard !pendingOpenURLs.isEmpty else { return }
        let urls = pendingOpenURLs
        pendingOpenURLs.removeAll()
        for url in urls {
            documents.enqueueExternalURL(url)
        }
    }

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard let windowScene = scene as? UIWindowScene else { return }

        #if DEBUG
        if Self.shouldUseUnitTestPlaceholderWindow(
            isDebugBuild: true,
            hasXCTestRuntime: NSClassFromString("XCTestCase") != nil,
            arguments: ProcessInfo.processInfo.arguments
        ) {
            let placeholderWindow = UIWindow(windowScene: windowScene)
            placeholderWindow.rootViewController = UIViewController()
            placeholderWindow.makeKeyAndVisible()
            self.window = placeholderWindow
            return
        }
        #endif

        AppDelegate.activeScenes.add(self)
        let restoredSlot = (session.stateRestorationActivity?.userInfo?[Self.windowSlotUserInfoKey] as? NSNumber)?.intValue

        for context in connectionOptions.urlContexts {
            recordExternalOpenURL(context.url)
        }

        let win = UIWindow(windowScene: windowScene)
        #if DEBUG
        let launchArgs = ProcessInfo.processInfo.arguments
        if launchArgs.contains("-UITestAppearanceDark") {
            win.overrideUserInterfaceStyle = .dark
        } else if launchArgs.contains("-UITestAppearanceLight") {
            win.overrideUserInterfaceStyle = .light
        }
        #endif
        let launchCanvasVC = UIViewController()
        let canvasBackground = UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 0x14 / 255.0, green: 0x14 / 255.0, blue: 0x15 / 255.0, alpha: 1.0)
                : UIColor(red: 0xfa / 255.0, green: 0xf9 / 255.0, blue: 0xf6 / 255.0, alpha: 1.0)
        }
        launchCanvasVC.view.backgroundColor = canvasBackground
        win.backgroundColor = canvasBackground
        win.rootViewController = launchCanvasVC
        win.makeKeyAndVisible()
        self.window = win
        windowScene.title = "Watercolor"

        startSceneLaunch(in: win, windowScene: windowScene, preferredSlot: restoredSlot)
    }

    private func startSceneLaunch(in win: UIWindow, windowScene: UIWindowScene, preferredSlot: Int?) {
        startupTask?.cancel()
        if let previousSlot = reservedSlot {
            reservedSlot = nil
            AppDelegate.releaseWindowSlot(previousSlot)
        }
        let slot = AppDelegate.allocateWindowSlot(preferred: preferredSlot)
        self.reservedSlot = slot

        startupTask = Task { @MainActor [weak self, weak windowScene, weak win] in
            try? await Task.sleep(for: .milliseconds(25))
            guard let self else {
                AppDelegate.releaseWindowSlot(slot)
                return
            }
            guard !Task.isCancelled, self.reservedSlot == slot else {
                if self.reservedSlot == slot {
                    self.reservedSlot = nil
                    AppDelegate.releaseWindowSlot(slot)
                }
                return
            }
            do {
                let server = try await LocalAssetServer.prepareForLaunchOffMainActor()
                guard !Task.isCancelled, self.reservedSlot == slot, let windowScene, let win else {
                    if self.reservedSlot == slot {
                        self.reservedSlot = nil
                        AppDelegate.releaseWindowSlot(slot)
                    }
                    return
                }
                let controller = try WatercolorViewController(
                    windowSlot: slot,
                    assetServer: server,
                    loadInitialPage: false
                )
                self.reservedSlot = nil
                AppDelegate.activeControllers.add(controller)
                win.rootViewController = controller
                win.layoutIfNeeded()
                self.rootController = controller
                let activeOrRetained = controller.documents.boundDocument ?? controller.documents.unavailableBoundDocument
                windowScene.title = activeOrRetained?.name ?? "Watercolor"
                if windowScene.activationState == .foregroundActive {
                    WatercolorIntentDispatcher.shared.activeStore = controller.controlStore
                }
                self.flushPendingOpenURLs(into: controller.documents)
                AppDelegate.broadcastSceneCountChanged()
                controller.startInitialLaunchLoad()
            } catch {
                self.reservedSlot = nil
                AppDelegate.releaseWindowSlot(slot)
                guard let win, let windowScene else { return }
                let vc = UIViewController()
                vc.view.backgroundColor = .systemBackground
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

                var buttonConfig = UIButton.Configuration.borderedProminent()
                buttonConfig.title = "Try Again"
                buttonConfig.cornerStyle = .capsule
                buttonConfig.contentInsets = NSDirectionalEdgeInsets(top: 12, leading: 24, bottom: 12, trailing: 24)
                let retryButton = UIButton(
                    configuration: buttonConfig,
                    primaryAction: UIAction { [weak self, weak win, weak windowScene] _ in
                        guard let self, let win, let windowScene else { return }
                        self.startSceneLaunch(in: win, windowScene: windowScene, preferredSlot: preferredSlot)
                    }
                )
                retryButton.accessibilityIdentifier = "watercolor-startup-retry"
                retryButton.accessibilityHint = "Tries starting Watercolor again"
                retryButton.translatesAutoresizingMaskIntoConstraints = false

                vc.view.addSubview(note)
                vc.view.addSubview(retryButton)
                NSLayoutConstraint.activate([
                    note.leadingAnchor.constraint(equalTo: vc.view.layoutMarginsGuide.leadingAnchor),
                    note.trailingAnchor.constraint(equalTo: vc.view.layoutMarginsGuide.trailingAnchor),
                    note.centerYAnchor.constraint(equalTo: vc.view.centerYAnchor, constant: -24),
                    retryButton.topAnchor.constraint(equalTo: note.bottomAnchor, constant: 16),
                    retryButton.centerXAnchor.constraint(equalTo: vc.view.centerXAnchor),
                    retryButton.widthAnchor.constraint(greaterThanOrEqualToConstant: 44),
                    retryButton.heightAnchor.constraint(greaterThanOrEqualToConstant: 44),
                ])
                win.rootViewController = vc
                UIAccessibility.post(notification: .screenChanged, argument: note)
            }
        }
    }

    func stateRestorationActivity(for scene: UIScene) -> NSUserActivity? {
        guard let controller = rootController else { return nil }
        let retained = controller.documents.boundDocument ?? controller.documents.unavailableBoundDocument
        let activity = NSUserActivity(activityType: Self.stateActivityType)
        activity.title = retained?.name ?? "Watercolor"
        var info: [String: Any] = [
            Self.windowSlotUserInfoKey: controller.windowSlot,
        ]
        if let retained {
            info["documentAuthority"] = retained.authority
        }
        activity.addUserInfoEntries(from: info)
        return activity
    }

    func attachRootControllerForTesting(_ controller: WatercolorViewController) {
        self.rootController = controller
    }

    func prepareForTermination() {
        startupTask?.cancel()
        startupTask = nil
        activeCheckpointGeneration += 1
        checkpointInFlight = false
        endActiveBackgroundTaskIfNeeded()
        rootController?.prepareForTermination()
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        prepareForTermination()
        if let reserved = reservedSlot {
            reservedSlot = nil
            AppDelegate.releaseWindowSlot(reserved)
        }
        if let controller = rootController {
            AppDelegate.releaseWindowSlot(controller.windowSlot)
            if WatercolorIntentDispatcher.shared.activeStore === controller.controlStore {
                WatercolorIntentDispatcher.shared.activeStore = AppDelegate.fallbackControlStore(excluding: controller)
            }
        }
        pendingOpenURLs.removeAll()
        AppDelegate.broadcastSceneCountChanged()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        handleSceneDidBecomeActive()
    }

    func handleSceneDidBecomeActive() {
        if checkpointInFlight || checkpointBackgroundGuard.isActive {
            activeCheckpointGeneration += 1
            checkpointInFlight = false
            checkpointBackgroundGuard.endIfNeeded()
        }
        if let store = rootController?.controlStore {
            WatercolorIntentDispatcher.shared.activeStore = store
        }
        rootController?.onSceneDidBecomeActive()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            recordExternalOpenURL(context.url)
        }
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        activeCheckpointGeneration += 1
        checkpointInFlight = false
        checkpointBackgroundGuard.endIfNeeded()
        rootController?.onSceneForeground()
    }

    func sceneWillResignActive(_ scene: UIScene) {
        rootController?.onSceneWillResignActive()
        requestBackgroundCheckpoint()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        rootController?.documents.registerLiveStagingDirectories()
        Task.detached(priority: .utility) {
            WatercolorDocuments.sweepStaleTemporaryDirectories()
        }
        requestBackgroundCheckpoint()
    }

    func requestBackgroundCheckpoint() {
        guard let controller = rootController else { return }
        if checkpointInFlight {
            return
        }
        activeCheckpointGeneration += 1
        let generation = activeCheckpointGeneration
        checkpointInFlight = true

        checkpointBackgroundGuard.beginIfNeeded { [weak self] in
            self?.checkpointInFlight = false
        }

        controller.bridge.requestPauseCheckpoint { [weak self] in
            guard let self, self.activeCheckpointGeneration == generation else { return }
            self.checkpointInFlight = false
            self.checkpointBackgroundGuard.endIfNeeded()
        }
    }

    nonisolated static func shouldUseUnitTestPlaceholderWindow(
        isDebugBuild: Bool,
        hasXCTestRuntime: Bool,
        arguments: [String]
    ) -> Bool {
        isDebugBuild && hasXCTestRuntime && !arguments.contains("-UITestMode")
    }

    private func endActiveBackgroundTaskIfNeeded() {
        checkpointBackgroundGuard.endIfNeeded()
    }
}
