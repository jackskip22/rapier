// SPDX-License-Identifier: MIT
// App entry point (`app.jpegxl`): registers BackgroundTasks, App Shortcuts, URL/Spotlight open handlers,
// Share Extension queue ingestion on foreground activation, and mounts the app's SwiftUI root view.
import AppIntents
import CoreSpotlight
import SwiftUI

@main
struct JPEGXLApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var convertVM = PlaceholderConvertViewModel()

    private let isHostedUnitTestRun: Bool = {
        NSClassFromString("XCTestCase") != nil && !ProcessInfo.processInfo.arguments.contains("-UITestMode")
    }()

    init() {
        JXLConversionQueue.shared.registerBackgroundTasksIfNeeded()
        JPEGXLShortcutsProvider.updateAppShortcutParameters()
    }

    var body: some Scene {
        WindowGroup {
            if isHostedUnitTestRun {
                Color.clear
            } else {
                JXLRootView(convertVM: convertVM)
                    .onOpenURL { url in
                        if url.scheme?.lowercased() == "jpegxl" {
                            _ = JXLConversionQueue.shared.ingestSharedExtensionQueue()
                        } else {
                            convertVM.handleImportedURLs([url])
                        }
                    }
                    .onContinueUserActivity(CSSearchableItemActionType) { activity in
                        if let path = activity.userInfo?[CSSearchableItemActivityIdentifier] as? String {
                            let fileURL = URL(fileURLWithPath: path)
                            if FileManager.default.fileExists(atPath: fileURL.path) {
                                convertVM.handleImportedURLs([fileURL])
                            }
                        }
                    }
            }
        }
        .onChange(of: scenePhase) { _, newPhase in
            guard !isHostedUnitTestRun else { return }
            switch newPhase {
            case .active:
                _ = JXLConversionQueue.shared.ingestSharedExtensionQueue()
            case .background:
                JXLConversionQueue.shared.onAppDidEnterBackground()
            case .inactive:
                break
            @unknown default:
                break
            }
        }
    }
}
