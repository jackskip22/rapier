// SPDX-License-Identifier: AGPL-3.0-only
// Application and multi-scene lifecycle owner for Watercolor on iPadOS (Stage Manager,
// Split View, Portrait/Landscape) and iOS: cold/warm external file intake, scene state
// restoration across app termination, menu bar shortcuts, coalesced background pause
// checkpoints, foreground file refresh, and memory-warning trims.
import UIKit

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    fileprivate static var nextWindowSlot: Int = 0
    fileprivate static var claimedSlots = Set<Int>()
    fileprivate static var activeControllers = NSHashTable<WatercolorViewController>.weakObjects()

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
        #if DEBUG
        if !SceneDelegate.shouldUseUnitTestPlaceholderWindow(
            isDebugBuild: true,
            hasXCTestRuntime: NSClassFromString("XCTestCase") != nil,
            arguments: ProcessInfo.processInfo.arguments
        ) {
            LocalAssetServer.prewarmShared()
        }
        #else
        LocalAssetServer.prewarmShared()
        #endif
        return true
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
    private var reservedSlot: Int?
    private var startupTask: Task<Void, Never>?
    private(set) var pendingOpenURLs: [URL] = []
    private var activeBackgroundTask: UIBackgroundTaskIdentifier = .invalid
    private var activeCheckpointGeneration: Int = 0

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
        // Skip mounting a full WKWebView window when running fast in-process unit tests unless requested.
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

        let restoredSlot = (session.stateRestorationActivity?.userInfo?[Self.windowSlotUserInfoKey] as? NSNumber)?.intValue
        let slot = AppDelegate.allocateWindowSlot(preferred: restoredSlot)
        self.reservedSlot = slot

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

        startupTask = Task { @MainActor [weak self, weak windowScene] in
            do {
                let server = try await LocalAssetServer.sharedOffMainActor()
                guard let self, !Task.isCancelled, let windowScene else {
                    AppDelegate.releaseWindowSlot(slot)
                    return
                }
                let controller = try WatercolorViewController(windowSlot: slot, assetServer: server)
                self.reservedSlot = nil
                AppDelegate.activeControllers.add(controller)
                win.rootViewController = controller
                self.rootController = controller
                let activeOrRetained = controller.documents.boundDocument ?? controller.documents.unavailableBoundDocument
                windowScene.title = activeOrRetained?.name ?? "Watercolor"
                if windowScene.activationState == .foregroundActive {
                    WatercolorIntentDispatcher.shared.activeStore = controller.controlStore
                }
                self.flushPendingOpenURLs(into: controller.documents)
                AppDelegate.broadcastSceneCountChanged()
            } catch {
                guard let self else {
                    AppDelegate.releaseWindowSlot(slot)
                    return
                }
                self.reservedSlot = nil
                AppDelegate.releaseWindowSlot(slot)
                let vc = UIViewController()
                vc.view.backgroundColor = .systemBackground
                // The page could not be served (its files failed their check, or its one address is taken): say so plainly.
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
                vc.view.addSubview(note)
                NSLayoutConstraint.activate([
                    note.leadingAnchor.constraint(equalTo: vc.view.layoutMarginsGuide.leadingAnchor),
                    note.trailingAnchor.constraint(equalTo: vc.view.layoutMarginsGuide.trailingAnchor),
                    note.centerYAnchor.constraint(equalTo: vc.view.centerYAnchor),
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

    func sceneDidDisconnect(_ scene: UIScene) {
        startupTask?.cancel()
        startupTask = nil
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
        endActiveBackgroundTaskIfNeeded()
        AppDelegate.broadcastSceneCountChanged()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        if let store = rootController?.controlStore {
            WatercolorIntentDispatcher.shared.activeStore = store
        }
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        for context in URLContexts {
            recordExternalOpenURL(context.url)
        }
    }

    func sceneWillEnterForeground(_ scene: UIScene) {
        activeCheckpointGeneration += 1
        endActiveBackgroundTaskIfNeeded()
        rootController?.onSceneForeground()
    }

    func sceneWillResignActive(_ scene: UIScene) {
        rootController?.onSceneWillResignActive()
        requestBackgroundCheckpoint()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        rootController?.documents.registerLiveStagingDirectories()
        DispatchQueue.global(qos: .utility).async {
            WatercolorDocuments.sweepStaleTemporaryDirectories()
        }
        requestBackgroundCheckpoint()
    }

    private func requestBackgroundCheckpoint() {
        guard let controller = rootController else { return }
        activeCheckpointGeneration += 1
        let generation = activeCheckpointGeneration

        if activeBackgroundTask == .invalid {
            activeBackgroundTask = UIApplication.shared.beginBackgroundTask(withName: "app.watercolor.pause-checkpoint") { [weak self] in
                Task { @MainActor in
                    self?.endActiveBackgroundTaskIfNeeded()
                }
            }
        }

        controller.bridge.requestPauseCheckpoint { [weak self] in
            guard let self, self.activeCheckpointGeneration == generation else { return }
            self.endActiveBackgroundTaskIfNeeded()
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
        guard activeBackgroundTask != .invalid else { return }
        let task = activeBackgroundTask
        activeBackgroundTask = .invalid
        UIApplication.shared.endBackgroundTask(task)
    }
}
