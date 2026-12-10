// SPDX-License-Identifier: MIT
// Simulator UI tests on iPhone and iPad covering:
// - VoiceOver labels, 44x44pt hit targets, and AX5 Accessibility Dynamic Type across all 4 tabs & Settings adaptive pickers
// - Portrait, landscape, and iPad upside-down rotation resilience
// - Dark Mode Grid/List switching, Photo viewer, Loupe, Info, Image details, wordless Crop VoiceOver controls, Feedback, and Animated viewer
// - Offline launch, memory warning, loopback socket close + WKWebView WebContent crash recovery, and background/foreground return.
import Foundation
import UIKit
import XCTest

@MainActor
final class JPEGXLAccessibilityAndMultitaskingUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testVoiceOverLabelsDynamicTypeAccessibilitySizeAndOrientations() throws {
        let app = XCUIApplication()
        app.launchArguments = [
            "-UITestMode",
            "-JXLResetPreferences",
            "-JXLSampleLibrary",
            "-JXLSampleCount",
            "1",
            "-JXLSampleEffort",
            "2",
            "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityExtraExtraExtraLarge",
        ]
        app.launch()
        jxlDismissAppleKeyboardTipIfPresent()

        let addButton = app.buttons["jxl-add"].firstMatch
        XCTAssertTrue(addButton.waitForExistence(timeout: 20), "Library Add button must exist at AX5 Dynamic Type")
        XCTAssertFalse(addButton.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        XCTAssertGreaterThanOrEqual(addButton.frame.width, 44)
        XCTAssertGreaterThanOrEqual(addButton.frame.height, 44)

        // Open Settings via the Library More menu at AX5 and verify adaptive picker controls remain reachable and unclipped.
        if let settingsItem = openLibraryMenuAndFindItem(
            in: app,
            identifier: "jxl-open-settings",
            label: "Settings",
            timeout: 5
        ) {
            XCTAssertFalse(settingsItem.label.isEmpty)
            settingsItem.tap()
            let settingsSheet = app.descendants(matching: .any)["jxl-settings-sheet"].firstMatch
            let settingsDone = app.buttons["jxl-settings-done"].firstMatch
            XCTAssertTrue(
                settingsDone.waitForExistence(timeout: 10) || settingsSheet.waitForExistence(timeout: 5),
                "Settings sheet must open at AX5"
            )
            let settingsScroll = settingsSheet.scrollViews.firstMatch.exists
                ? settingsSheet.scrollViews.firstMatch
                : app.scrollViews.firstMatch
            let longerSide = app.descendants(matching: .any)["jxl-longer-side-picker"].firstMatch
            scrollUntilExists(longerSide, in: settingsScroll, maxSwipes: 5)
            XCTAssertTrue(longerSide.waitForExistence(timeout: 5), "Adaptive Longer side picker must mount at AX5")
            XCTAssertTrue(settingsDone.waitForExistence(timeout: 5))
            settingsDone.tap()
            waitForDisappearance(of: settingsDone, timeout: 5)
        } else {
            XCTFail("Settings item missing from Library More menu at AX5")
        }

        // Exercise all four primary sections at AX5 Dynamic Type.
        let animatedTab = app.buttons["Animated"].firstMatch
        if animatedTab.waitForExistence(timeout: 5) {
            animatedTab.tap()
            let choosePhotos = app.buttons["jxl-maker-choose-photos"].firstMatch
            XCTAssertTrue(choosePhotos.waitForExistence(timeout: 10), "Animated Choose Photos missing at AX5")
            XCTAssertFalse(choosePhotos.label.isEmpty)
            XCTAssertGreaterThanOrEqual(choosePhotos.frame.height, 44)
        }

        let sceneTab = app.buttons["Scene"].firstMatch
        if sceneTab.waitForExistence(timeout: 5) {
            sceneTab.tap()
            let sceneScreen = app.descendants(matching: .any)["jxl-scene-screen"].firstMatch
            let scenePhotos = app.buttons["jxl-scene-choose-photos"].firstMatch
            XCTAssertTrue(
                sceneScreen.waitForExistence(timeout: 10) || scenePhotos.waitForExistence(timeout: 5),
                "Scene screen must mount cleanly at AX5"
            )
        }

        let glitchTab = app.buttons["Glitch"].firstMatch
        if glitchTab.waitForExistence(timeout: 5) {
            glitchTab.tap()
            let glitchChoose = app.buttons["jxl-glitch-choose-photo"].firstMatch
            XCTAssertTrue(glitchChoose.waitForExistence(timeout: 10), "Glitch Choose Photo missing at AX5")
            XCTAssertFalse(glitchChoose.label.isEmpty)
            XCTAssertGreaterThanOrEqual(glitchChoose.frame.height, 44)
        }

        let libraryTab = app.buttons["Library"].firstMatch
        if libraryTab.waitForExistence(timeout: 5) {
            libraryTab.tap()
        }

        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(addButton.waitForExistence(timeout: 5))
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCUIDevice.shared.orientation = .portraitUpsideDown
            XCTAssertTrue(addButton.waitForExistence(timeout: 5))
        }
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(addButton.waitForExistence(timeout: 5))
    }

    func testDarkModeGridListPhotoViewerCropDetailsFeedbackAndAnimatedViewerFlows() throws {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let app = XCUIApplication()
        app.launchArguments = [
            "-JXLResetPreferences",
            "-JXLColorSchemeDark",
            "-JXLSampleLibrary",
            "-JXLSampleCount",
            "2",
            "-JXLSampleEffort",
            "2",
        ]
        app.launch()
        jxlDismissAppleKeyboardTipIfPresent()

        let brief = app.descendants(matching: .any)["jxl-brief"].firstMatch
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Dark-mode sample conversion did not complete")

        // 1. Toggle List view via Library More menu and verify row action hit targets >= 44x44pt, then toggle back to Grid.
        let showAsList = try XCTUnwrap(
            openLibraryMenuAndFindItem(in: app, identifier: "jxl-toggle-list", label: "Show as List", timeout: 5),
            "Show as List menu item did not appear in Library More menu"
        )
        XCTAssertFalse(showAsList.label.isEmpty)
        showAsList.tap()

        let listView = app.descendants(matching: .any)["jxl-results-list"].firstMatch
        XCTAssertTrue(listView.waitForExistence(timeout: 10), "Results list view did not appear")
        let rowActions = app.buttons.matching(identifier: "jxl-row-actions").firstMatch
        if rowActions.waitForExistence(timeout: 5) {
            XCTAssertFalse(rowActions.label.isEmpty)
            XCTAssertGreaterThanOrEqual(rowActions.frame.width, 44)
            XCTAssertGreaterThanOrEqual(rowActions.frame.height, 44)
        }

        let showAsGrid = try XCTUnwrap(
            openLibraryMenuAndFindItem(in: app, identifier: "jxl-toggle-list", label: "Show as Grid", timeout: 5),
            "Show as Grid menu item did not appear in Library More menu"
        )
        showAsGrid.tap()
        waitForDisappearance(of: listView, timeout: 5)

        // 2. Verify Image details sheet VoiceOver controls.
        let editThumb = app.buttons.matching(identifier: "jxl-thumb-edit").firstMatch
        if editThumb.waitForExistence(timeout: 5) {
            editThumb.tap()
            let detailsCancel = app.buttons["jxl-details-cancel"].firstMatch
            XCTAssertTrue(detailsCancel.waitForExistence(timeout: 10), "Image details sheet did not open")
            XCTAssertTrue(app.textFields["jxl-details-filename"].firstMatch.waitForExistence(timeout: 5))
            detailsCancel.tap()
            waitForDisappearance(of: detailsCancel, timeout: 5)
        }

        // 3. Verify wordless Crop sheet exposes full VoiceOver labels on controls and crop box.
        let cropThumb = app.buttons.matching(identifier: "jxl-thumb-crop").firstMatch
        if cropThumb.waitForExistence(timeout: 5) {
            cropThumb.tap()
            let cropCancel = app.buttons["jxl-crop-cancel"].firstMatch
            let cropApply = app.buttons["jxl-crop-apply"].firstMatch
            XCTAssertTrue(cropCancel.waitForExistence(timeout: 10), "Crop sheet did not open")
            XCTAssertFalse(cropCancel.label.isEmpty)
            XCTAssertFalse(cropApply.label.isEmpty)
            let cropBox = app.descendants(matching: .any)["jxl-crop-box"].firstMatch
            if cropBox.waitForExistence(timeout: 5) {
                XCTAssertFalse(cropBox.label.isEmpty)
            }
            cropCancel.tap()
            waitForDisappearance(of: cropCancel, timeout: 5)
        }

        // 4. Open Photo viewer, exercise Info sheet, then return.
        let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstPhoto.waitForExistence(timeout: 10))
        firstPhoto.tap()

        let fullPhoto = app.images["jxl-photo-full"].firstMatch
        XCTAssertTrue(fullPhoto.waitForExistence(timeout: 15), "Full photo viewer did not mount in Dark Mode")

        let infoButton = app.buttons["jxl-info"].firstMatch
        if infoButton.waitForExistence(timeout: 5) {
            infoButton.tap()
            let infoDone = app.buttons["jxl-info-done"].firstMatch
            XCTAssertTrue(infoDone.waitForExistence(timeout: 10))
            infoDone.tap()
            waitForDisappearance(of: infoDone, timeout: 5)
        }

        if !isPad {
            let back = app.navigationBars.buttons.element(boundBy: 0)
            if back.waitForExistence(timeout: 5) {
                back.tap()
            }
            XCTAssertTrue(app.buttons["jxl-add"].firstMatch.waitForExistence(timeout: 5))
        }

        // 5. Open Feedback sheet and verify 44x44pt close target.
        let feedbackButton = app.buttons["jxl-feedback"].firstMatch
        let libraryScroll = app.scrollViews.firstMatch
        if !feedbackButton.exists || !feedbackButton.isHittable {
            for _ in 0..<3 where (!feedbackButton.exists || !feedbackButton.isHittable) && libraryScroll.exists {
                libraryScroll.swipeUp()
            }
        }
        if feedbackButton.waitForExistence(timeout: 5) {
            feedbackButton.tap()
            let feedbackClose = app.buttons["jxl-feedback-close"].firstMatch
            XCTAssertTrue(feedbackClose.waitForExistence(timeout: 10))
            XCTAssertGreaterThanOrEqual(feedbackClose.frame.width, 44)
            XCTAssertGreaterThanOrEqual(feedbackClose.frame.height, 44)
            feedbackClose.tap()
            waitForDisappearance(of: feedbackClose, timeout: 5)
        }
        app.terminate()

        // 6. Verify Animated JXL viewer play/pause button meets 44pt target and exposes VoiceOver labels.
        let viewerApp = XCUIApplication()
        viewerApp.launchArguments = ["-JXLColorSchemeDark", "-JXLSampleViewerAnimated"]
        viewerApp.launch()
        jxlDismissAppleKeyboardTipIfPresent()

        let viewerCell = viewerApp.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(viewerCell.waitForExistence(timeout: 45), "Animated sample cell did not appear")
        viewerCell.tap()

        let playToggle = viewerApp.buttons["jxl-viewer-play-toggle"].firstMatch
        XCTAssertTrue(playToggle.waitForExistence(timeout: 30), "Animated viewer play/pause toggle did not appear")
        XCTAssertFalse(playToggle.label.isEmpty)
        XCTAssertGreaterThanOrEqual(playToggle.frame.height, 44)
        let frameCounter = viewerApp.staticTexts["jxl-viewer-frame-counter"].firstMatch
        if frameCounter.waitForExistence(timeout: 5) {
            XCTAssertFalse(frameCounter.label.isEmpty)
        }
    }

    func testOfflineMemoryWarningWebContentCrashRecoveryAndBackgroundReturnSceneState() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-UITestAutoResilienceCheck"]
        app.launch()
        jxlDismissAppleKeyboardTipIfPresent()

        let statusElement = app.staticTexts["jxl-uitest-status"].firstMatch
        XCTAssertTrue(statusElement.waitForExistence(timeout: 25), "UI test harness status element missing")

        let status = try waitForStatusJSON(in: statusElement, timeout: 90) { dict in
            dict["resilienceCheckPassed"] != nil
        }
        XCTAssertEqual(status["resilienceCheckPassed"] as? Bool, true, "Resilience check failed: \(status)")
        XCTAssertEqual(status["wasmSIMD"] as? Bool, true)
        XCTAssertEqual(status["isSecureContext"] as? Bool, true)
        XCTAssertGreaterThanOrEqual((status["webProcessReloads"] as? Int) ?? 0, 1)
        XCTAssertEqual((status["heldPayloadsAfter"] as? Int) ?? -1, 0)

        // Switch to Glitch tab, send app to background via Home, return to foreground, and verify active section survives.
        let glitchTab = app.buttons["Glitch"].firstMatch
        if glitchTab.waitForExistence(timeout: 5) {
            glitchTab.tap()
            let choosePhoto = app.buttons["jxl-glitch-choose-photo"].firstMatch
            XCTAssertTrue(choosePhoto.waitForExistence(timeout: 10))

            XCUIDevice.shared.press(.home)
            sleep(1)
            app.activate()

            XCTAssertTrue(choosePhoto.waitForExistence(timeout: 10), "Glitch section state must survive background and foreground return")
            XCTAssertTrue(choosePhoto.isHittable)
        }
    }

    private func openLibraryMenuAndFindItem(
        in app: XCUIApplication,
        identifier: String,
        label: String,
        timeout: TimeInterval
    ) -> XCUIElement? {
        let moreMenu = app.buttons["jxl-library-menu"].firstMatch
        guard moreMenu.waitForExistence(timeout: 15) else {
            return nil
        }
        moreMenu.tap()

        let candidates: [XCUIElement] = [
            app.buttons[identifier].firstMatch,
            app.buttons[label].firstMatch,
            app.menuItems[identifier].firstMatch,
            app.menuItems[label].firstMatch,
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch,
        ]
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            for candidate in candidates where candidate.exists {
                return candidate
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        }
        return nil
    }

    private func scrollUntilExists(
        _ element: XCUIElement,
        in scrollContainer: XCUIElement,
        maxSwipes: Int
    ) {
        var swipes = 0
        while !element.exists && swipes < maxSwipes {
            guard scrollContainer.exists else { break }
            scrollContainer.swipeUp()
            swipes += 1
        }
    }

    private func waitForDisappearance(of element: XCUIElement, timeout: TimeInterval) {
        let deadline = Date().addingTimeInterval(timeout)
        while element.exists && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
    }

    private func waitForStatusJSON(
        in element: XCUIElement,
        timeout: TimeInterval,
        predicate: ([String: Any]) -> Bool
    ) throws -> [String: Any] {
        let deadline = Date().addingTimeInterval(timeout)
        var lastDict: [String: Any] = [:]
        while Date() < deadline {
            let candidates = [element.value as? String, element.label]
            for raw in candidates.compactMap({ $0 }) {
                if let data = raw.data(using: .utf8),
                   let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                    lastDict = dict
                    if predicate(dict) {
                        return dict
                    }
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        }
        throw NSError(
            domain: "JPEGXLAccessibilityAndMultitaskingUITests",
            code: 1,
            userInfo: [NSLocalizedDescriptionKey: "Timed out waiting for resilience status; last=\(lastDict)"]
        )
    }
}
