import Foundation
import UIKit

@main
@MainActor
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        OpusBackgroundCoordinator.shared.registerSystemHandlerIfNeeded()
        Task.detached(priority: .utility) {
            _ = OpusFileStore.sweepStaleWorkspaces(
                excluding: OpusFileStore.activeWorkspaceURLs(),
                minimumAgeSeconds: 0
            )
            _ = OpusSessionController.sweepStaleShortcutOutputs()
        }
        return true
    }

    func applicationDidReceiveMemoryWarning(_ application: UIApplication) {
        OpusIntentDispatcher.shared.releaseIdleHeadlessSession()
    }

    nonisolated static func isPrimaryApplicationSceneRole(_ role: UISceneSession.Role) -> Bool {
        role == .windowApplication
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        let config = UISceneConfiguration(name: "Default Configuration", sessionRole: connectingSceneSession.role)
        if Self.isPrimaryApplicationSceneRole(connectingSceneSession.role) {
            config.delegateClass = SceneDelegate.self
        }
        return config
    }
}

@MainActor
final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var sessionController: OpusSessionController?
    private var didEnterBackground = false
    private var didResignActive = false

    func scene(
        _ scene: UIScene,
        willConnectTo session: UISceneSession,
        options connectionOptions: UIScene.ConnectionOptions
    ) {
        guard AppDelegate.isPrimaryApplicationSceneRole(session.role),
              let windowScene = scene as? UIWindowScene else { return }
        windowScene.sizeRestrictions?.minimumSize = CGSize(width: 320, height: 360)
        let mainWindow = UIWindow(windowScene: windowScene)
        mainWindow.overrideUserInterfaceStyle = .dark

        do {
            let opusSession = try OpusSessionController(
                openFileStore: OpusOpenFileStore(),
                outputFolderStore: OpusOutputFolderStore(),
                finishedDirectory: OpusSessionController.finishedDirectory(),
                loadEngineImmediately: false
            )
            self.sessionController = opusSession
            OpusIntentDispatcher.shared.activeSession = opusSession
            mainWindow.rootViewController = OpusViewController(session: opusSession)
            mainWindow.makeKeyAndVisible()
            self.window = mainWindow

            OpusSessionController.emptySharedInboxIfStartingFresh()
            opusSession.consumePendingSharedBatches()
            handleURLContexts(connectionOptions.urlContexts, in: opusSession)
            opusSession.restorePersistedOpenFileIfNeeded()
        } catch {
            let fallback = UIViewController()
            fallback.view.backgroundColor = .systemBackground
            let label = UILabel()
            label.text = "Opus Converter could not start its local audio engine. Close the app and reopen it."
            label.font = .preferredFont(forTextStyle: .body)
            label.adjustsFontForContentSizeCategory = true
            label.numberOfLines = 0
            label.textAlignment = .center
            label.translatesAutoresizingMaskIntoConstraints = false
            fallback.view.addSubview(label)
            let safeArea = fallback.view.safeAreaLayoutGuide
            NSLayoutConstraint.activate([
                label.leadingAnchor.constraint(equalTo: safeArea.leadingAnchor, constant: 24),
                label.trailingAnchor.constraint(equalTo: safeArea.trailingAnchor, constant: -24),
                label.centerYAnchor.constraint(equalTo: safeArea.centerYAnchor),
            ])
            mainWindow.rootViewController = fallback
            mainWindow.makeKeyAndVisible()
            self.window = mainWindow
        }
    }

    func sceneDidDisconnect(_ scene: UIScene) {
        guard let sessionController else { return }
        if OpusIntentDispatcher.shared.activeSession === sessionController {
            OpusIntentDispatcher.shared.activeSession = nil
        }
        sessionController.tearDown()
        self.sessionController = nil
        self.window = nil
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

    func sceneWillResignActive(_ scene: UIScene) {
        didResignActive = true
        Self.releaseHeldTouchRecognizers(in: window)
        sessionController?.handleSceneWillResignActive()
    }

    func sceneDidEnterBackground(_ scene: UIScene) {
        didEnterBackground = true
        sessionController?.handleSceneDidEnterBackground()
    }

    func sceneDidBecomeActive(_ scene: UIScene) {
        if didResignActive {
            didResignActive = false
            Self.releaseHeldTouchRecognizers(in: window)
        }
        guard let sessionController else { return }
        sessionController.handleSceneDidBecomeActive()
        OpusIntentDispatcher.shared.activeSession = sessionController
        if didEnterBackground {
            didEnterBackground = false
            sessionController.verifyEngineAfterForegroundResume()
        }
        sessionController.consumePendingSharedBatches()
    }

    func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
        guard let sessionController else { return }
        handleURLContexts(URLContexts, in: sessionController)
    }

    static func isInboxCopyURL(_ url: URL, openInPlace: Bool) -> Bool {
        !openInPlace && url.standardizedFileURL.path.contains("/Documents/Inbox/")
    }

    private func handleURLContexts(_ contexts: Set<UIOpenURLContext>, in session: OpusSessionController) {
        var fileEntries: [(url: URL, openInPlace: Bool)] = []
        for context in contexts {
            let url = context.url
            if url.scheme?.lowercased() == OpusSharedContainer.urlScheme {
                let components = URLComponents(url: url, resolvingAgainstBaseURL: false)
                let batchId = components?.queryItems?.first(where: { $0.name == "batch" })?.value
                session.consumePendingSharedBatches(batchId: batchId)
            } else if url.isFileURL {
                fileEntries.append((url: url, openInPlace: context.options.openInPlace))
            }
        }
        Self.importCoalescedFileEntries(fileEntries, in: session)
    }

    static func importCoalescedFileEntries(
        _ entries: [(url: URL, openInPlace: Bool)],
        in session: OpusSessionController,
        coordinateCloudRead: (@Sendable (URL, (URL) throws -> Void) throws -> Void)? = nil
    ) {
        guard !entries.isEmpty else { return }
        let ordered = entries.sorted { lhs, rhs in
            let nameOrder = lhs.url.lastPathComponent.localizedStandardCompare(rhs.url.lastPathComponent)
            if nameOrder != .orderedSame {
                return nameOrder == .orderedAscending
            }
            return lhs.url.path < rhs.url.path
        }

        var didImportPrimary = false
        for (index, entry) in ordered.enumerated() {
            let url = entry.url
            let isInboxCopy = isInboxCopyURL(url, openInPlace: entry.openInPlace)
            if didImportPrimary {
                if isInboxCopy {
                    try? FileManager.default.removeItem(at: url)
                }
                continue
            }
            let remainingAfterThis = ordered.count - index - 1
            let shouldMaterializeAsync = coordinateCloudRead != nil || OpusSharedContainer.needsCloudMaterialization(url)
            if shouldMaterializeAsync {
                do {
                    try OpusSharedContainer.validateSupportedMediaIdentity(url: url)
                } catch {
                    if isInboxCopy {
                        try? FileManager.default.removeItem(at: url)
                    }
                    if index == ordered.count - 1 {
                        session.reportFileIntakeError(error)
                    }
                    continue
                }
                session.openPickedExternalFileURL(
                    url,
                    securityScoped: entry.openInPlace || !isInboxCopy,
                    deleteWhenReleased: isInboxCopy,
                    ignoredCount: remainingAfterThis,
                    coordinateRead: coordinateCloudRead
                )
                didImportPrimary = true
                continue
            }
            do {
                try session.importExternalFileURL(
                    url,
                    securityScoped: entry.openInPlace || !isInboxCopy,
                    deleteWhenReleased: isInboxCopy,
                    ignoredCount: remainingAfterThis
                )
                didImportPrimary = true
            } catch {
                if isInboxCopy {
                    try? FileManager.default.removeItem(at: url)
                }
                if index == ordered.count - 1 {
                    session.reportFileIntakeError(error)
                }
            }
        }
    }
}
