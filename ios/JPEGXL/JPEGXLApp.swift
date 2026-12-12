// SPDX-License-Identifier: MIT
// App entry point (`app.jpegxl`): registers BackgroundTasks, App Shortcuts, URL/Spotlight open handlers,
// Share Extension queue ingestion on foreground activation, automatic Photos conversion, and mounts the SwiftUI root view.
import AppIntents
import CoreSpotlight
import SwiftUI

@main
struct JPEGXLApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var convertVM = PlaceholderConvertViewModel()

    @MainActor private static var isForegroundSessionActive = false

    private static let isHostedUnitTestRun: Bool = {
        NSClassFromString("XCTestCase") != nil && !ProcessInfo.processInfo.arguments.contains("-UITestMode")
    }()

    init() {
        JXLMemoryGuard.primeMainActorDeviceClass()
        JXLConversionQueue.registerSystemBackgroundTasks()
        Task.detached(priority: .utility) {
            JPEGXLShortcutsProvider.updateAppShortcutParameters()
        }
    }

    @MainActor
    static func activateForegroundSessionIfNeeded() {
        guard !isHostedUnitTestRun, !isForegroundSessionActive else { return }
        isForegroundSessionActive = true
        Task { @MainActor in
            #if DEBUG
            await JXLAutoUITestSupport.runPreForegroundSimulationIfRequested()
            #endif
            JXLConversionQueue.shared.onAppDidBecomeActive()
            await JXLAutoPhotoConverter.shared.onAppDidBecomeActive()
            _ = JXLConversionQueue.shared.sweepAbandonedEphemeralFiles(
                additionalProtectedPaths: JXLAutoPhotoConverter.shared.referencedStagedFilePaths
            )
        }
    }

    @MainActor
    static func handleDidEnterBackground() {
        guard !isHostedUnitTestRun else { return }
        isForegroundSessionActive = false
        JXLConversionQueue.shared.onAppDidEnterBackground()
        JXLAutoPhotoConverter.shared.onAppDidEnterBackground()
    }

    var body: some Scene {
        WindowGroup {
            if Self.isHostedUnitTestRun {
                Color.clear
            } else {
                JXLRootView(convertVM: convertVM)
                    .onOpenURL { url in
                        if url.scheme?.lowercased() == "jpegxl" {
                            _ = JXLConversionQueue.shared.ingestSharedExtensionQueue()
                        } else {
                            let lease = JXLSecurityScopeGate.acquire([url])
                            Task {
                                defer {
                                    lease.release()
                                    JXLFilesService.removeInboxCopyIfOwned(url)
                                }
                                await convertVM.handleImportedURLsAsync([url])
                            }
                        }
                    }
                    .onContinueUserActivity(CSSearchableItemActionType) { activity in
                        if let path = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String {
                            let rebased = JXLContainerPathRebaser.rebasePath(
                                path,
                                storageDirectory: JXLConversionQueue.shared.storageDirectoryURL,
                                sharedContainerRoot: JXLSharedContainer.shared.queueDirectory
                            )
                            let fileURL = URL(fileURLWithPath: rebased)
                            if FileManager.default.fileExists(atPath: fileURL.path) {
                                Task { await convertVM.handleImportedURLsAsync([fileURL]) }
                            }
                        }
                    }
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            convertVM.handleScenePhaseChanged(newPhase)
            switch newPhase {
            case .active:
                Self.activateForegroundSessionIfNeeded()
            case .background:
                Self.handleDidEnterBackground()
            case .inactive:
                break
            @unknown default:
                break
            }
        }
    }
}
