// SPDX-License-Identifier: MIT
// Simulator UI tests on iPhone and iPad (Light and Dark mode) for IOS-JXL-FLOW:
// - Verifies the single-photo Before/After switch (`jxl-photo-compare`) displays the Original and JPEG XL
//   result in the exact same frame (`CGRect`) at 1x, pinched zoom, and 4x pixel loupe, and stays absent on
//   the multi-photo grid and list screens.
import Foundation
import UIKit
import XCTest

@MainActor
final class JPEGXLFlowUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testSinglePhotoBeforeAndAfterSwitchKeepsExactSameFrameAndZoomInLightAndDark() throws {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let kind = isPad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        for scheme in ["light", "dark"] {
            let schemeFlag = scheme == "dark" ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"
            let app = XCUIApplication()
            app.launchArguments = [
                "-JXLResetPreferences",
                schemeFlag,
                "-JXLSampleConvertSheet",
                "-JXLSampleCount",
                "1",
                "-JXLSampleEffort",
                "3",
            ]
            app.launch()

            let convertButton = app.buttons["jxl-convert"]
            XCTAssertTrue(convertButton.waitForExistence(timeout: 30), "Convert sheet did not appear")
            let smallerTile = app.buttons["jxl-mode-smaller"]
            if smallerTile.waitForExistence(timeout: 5) {
                smallerTile.tap()
            }
            convertButton.tap()

            let brief = app.descendants(matching: .any)["jxl-brief"]
            XCTAssertTrue(brief.waitForExistence(timeout: 180), "Sample photo did not finish converting")

            if !isPad {
                // Multi-photo library grid on iPhone must not show a single-photo comparison switch.
                XCTAssertFalse(app.buttons["jxl-photo-compare"].exists)
            }

            let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
            XCTAssertTrue(firstPhoto.waitForExistence(timeout: 10))
            firstPhoto.tap()

            let fullPhoto = app.images["jxl-photo-full"].firstMatch
            XCTAssertTrue(fullPhoto.waitForExistence(timeout: 15), "Converted photo did not decode")

            let compareSwitch = app.buttons["jxl-photo-compare"].firstMatch
            XCTAssertTrue(compareSwitch.waitForExistence(timeout: 10), "Before/After switch missing on single-photo screen")
            XCTAssertTrue(waitForEnabled(compareSwitch, timeout: 15), "Original comparison decode did not become ready")
            XCTAssertFalse(compareSwitch.label.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            // The switch is a plain system toolbar button, so iOS sizes it. It must take the
            // same system size and hit area as the system Info button beside it.
            let infoButton = app.buttons["jxl-info"].firstMatch
            XCTAssertTrue(infoButton.waitForExistence(timeout: 5), "Info button missing beside the switch")
            XCTAssertEqual(compareSwitch.frame.height, infoButton.frame.height, accuracy: 1)
            XCTAssertGreaterThanOrEqual(compareSwitch.frame.width, infoButton.frame.width - 1)
            XCTAssertEqual(compareSwitch.label, "Original, Off", "Switch state not exposed: \(compareSwitch.debugDescription)")
            XCTAssertEqual(fullPhoto.value as? String, "JPEG XL")

            let resultFrame = fullPhoto.frame
            XCTAssertGreaterThan(resultFrame.width, 80)
            XCTAssertGreaterThan(resultFrame.height, 80)
            saveScreenshot(named: "\(kind)-jxl-flow-photo-result-\(scheme)")

            // Switch to Original: must occupy the exact same CGRect frame in place of the JPEG XL result.
            compareSwitch.tap()
            XCTAssertEqual(compareSwitch.label, "Original, On")
            XCTAssertEqual(fullPhoto.value as? String, "Original")
            let originalFrame = fullPhoto.frame
            assertSameFrame(resultFrame, originalFrame, tolerance: 0.5)
            saveScreenshot(named: "\(kind)-jxl-flow-photo-original-\(scheme)")

            // Verify pinch-zoom and 4x pixel loupe retain exact position and zoom across Before/After toggling.
            fullPhoto.pinch(withScale: 1.8, velocity: 1.0)
            let zoomedOriginalFrame = fullPhoto.frame
            XCTAssertTrue(
                zoomedOriginalFrame.height > resultFrame.height + 4 || zoomedOriginalFrame.width > resultFrame.width + 4,
                "Expected pinch gesture to enlarge displayed photo frame: \(resultFrame) -> \(zoomedOriginalFrame), "
                    + app.staticTexts["jxl-photo-zoom-debug"].firstMatch.label
            )

            compareSwitch.tap()
            XCTAssertEqual(compareSwitch.label, "Original, Off")
            XCTAssertEqual(fullPhoto.value as? String, "JPEG XL")
            assertSameFrame(zoomedOriginalFrame, fullPhoto.frame, tolerance: 0.5)

            let loupeButton = app.buttons["jxl-loupe"].firstMatch
            if loupeButton.waitForExistence(timeout: 5) {
                loupeButton.tap()
                let loupeView = app.descendants(matching: .any)["jxl-loupe-view"].firstMatch
                XCTAssertTrue(loupeView.waitForExistence(timeout: 5))
                let loupeResultFrame = loupeView.frame
                XCTAssertTrue((loupeView.value as? String ?? "").contains("JPEG XL"))

                compareSwitch.tap()
                XCTAssertEqual(compareSwitch.label, "Original, On")
                XCTAssertEqual(loupeView.value as? String, "Original")
                assertSameFrame(loupeResultFrame, loupeView.frame, tolerance: 0.5)
                saveScreenshot(named: "\(kind)-jxl-flow-photo-loupe-original-\(scheme)")

                compareSwitch.tap()
                loupeButton.tap()
            }

            app.terminate()
        }

        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
    }

    func testSettingsKeepScreenAwakeSwitchScreenshotsInLightAndDark() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        for scheme in ["light", "dark"] {
            let schemeFlag = scheme == "dark" ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"
            let app = XCUIApplication()
            app.launchArguments = ["-JXLResetPreferences", schemeFlag, "-UITestMode"]
            app.launch()

            let settingsItem = try XCTUnwrap(
                openLibraryMenuItem(in: app, identifier: "jxl-open-settings", label: "Settings", timeout: 10),
                "Settings item missing from Library More menu"
            )
            settingsItem.tap()

            let settingsSheet = app.descendants(matching: .any)["jxl-settings-sheet"].firstMatch
            let settingsDone = app.buttons["jxl-settings-done"].firstMatch
            XCTAssertTrue(settingsDone.waitForExistence(timeout: 10) || settingsSheet.waitForExistence(timeout: 5))

            let scroll = settingsSheet.scrollViews.firstMatch.exists
                ? settingsSheet.scrollViews.firstMatch
                : app.scrollViews.firstMatch
            let keepAwakeToggle = app.switches["jxl-keep-awake-toggle"].firstMatch
            scrollIntoView(keepAwakeToggle, in: scroll)
            XCTAssertTrue(keepAwakeToggle.waitForExistence(timeout: 5), "Keep screen awake switch missing in Settings")
            XCTAssertEqual(keepAwakeToggle.value as? String, "0", "Keep screen awake must default off")
            saveScreenshot(named: "\(kind)-jxl-flow-settings-keep-awake-off-\(scheme)")

            setSwitch(keepAwakeToggle, to: true)
            saveScreenshot(named: "\(kind)-jxl-flow-settings-keep-awake-on-\(scheme)")

            if settingsDone.exists {
                settingsDone.tap()
            }
            app.terminate()
        }

        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
    }

    func testClearUnsavedResultsNativeAlertWithCountInLightAndDark() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        for scheme in ["light", "dark"] {
            let schemeFlag = scheme == "dark" ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"
            let app = XCUIApplication()
            app.launchArguments = [
                "-JXLResetPreferences",
                schemeFlag,
                "-JXLSampleLibrary",
                "-JXLSampleCount",
                "2",
                "-JXLSampleEffort",
                "3",
            ]
            app.launch()

            let brief = app.descendants(matching: .any)["jxl-brief"]
            XCTAssertTrue(brief.waitForExistence(timeout: 180), "Sample library did not finish converting")
            XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 2)

            let clearItem = try XCTUnwrap(
                openLibraryMenuItem(in: app, identifier: "jxl-clear-finished", label: "Clear Finished", timeout: 10),
                "Clear Finished missing from Library More menu"
            )
            clearItem.tap()

            let alert = app.alerts["Clear Finished"].firstMatch.exists
                ? app.alerts["Clear Finished"].firstMatch
                : app.alerts.firstMatch
            XCTAssertTrue(alert.waitForExistence(timeout: 5), "Expected native alert before clearing unsaved results")
            let countPredicate = NSPredicate(format: "label CONTAINS %@", "2 photos")
            XCTAssertTrue(
                alert.staticTexts.containing(countPredicate).firstMatch.waitForExistence(timeout: 3),
                "Expected unsaved count line in Clear Finished alert"
            )
            saveScreenshot(named: "\(kind)-jxl-flow-clear-unsaved-alert-\(scheme)")

            let cancelButton = alert.buttons["Cancel"].firstMatch
            XCTAssertTrue(cancelButton.exists)
            cancelButton.tap()
            XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 2)

            let clearAgain = try XCTUnwrap(
                openLibraryMenuItem(in: app, identifier: "jxl-clear-finished", label: "Clear Finished", timeout: 10)
            )
            clearAgain.tap()
            let confirmAlert = app.alerts["Clear Finished"].firstMatch.exists
                ? app.alerts["Clear Finished"].firstMatch
                : app.alerts.firstMatch
            XCTAssertTrue(confirmAlert.waitForExistence(timeout: 5))
            confirmAlert.buttons["Clear Finished"].firstMatch.tap()

            let emptyDeadline = Date().addingTimeInterval(5)
            while Date() < emptyDeadline && app.buttons.matching(identifier: "jxl-photo").count > 0 {
                RunLoop.current.run(until: Date().addingTimeInterval(0.1))
            }
            XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 0)

            app.terminate()
        }

        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
    }

    func testHoldToStopLargeBatchInLight() throws {
        try holdToStopLargeBatch(scheme: "light")
    }

    // Light and dark are two tests: the second 24-photo launch of one test stalled the iPad's accessibility queries while the
    // app's start-up work ran (11 Dec, runs 48863379008 and 48881094042).
    func testHoldToStopLargeBatchInDark() throws {
        try holdToStopLargeBatch(scheme: "dark")
    }

    private func holdToStopLargeBatch(scheme: String) throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let schemeFlag = scheme == "dark" ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"
        let app = XCUIApplication()
        app.launchArguments = [
            "-JXLResetPreferences",
            schemeFlag,
            "-JXLSampleConvertSheet",
            "-JXLSampleCount",
            "24",
            "-JXLSampleEffort",
            "7",
        ]
        app.launch()

        let convertButton = app.buttons["jxl-convert"]
        XCTAssertTrue(convertButton.waitForExistence(timeout: 30), "Convert sheet did not appear for 24-photo batch")
        let smallerTile = app.buttons["jxl-mode-smaller"]
        if smallerTile.waitForExistence(timeout: 5) {
            smallerTile.tap()
        }
        convertButton.tap()

        let stopButton = app.buttons["jxl-stop"].firstMatch
        XCTAssertTrue(stopButton.waitForExistence(timeout: 20), "Stop button did not appear during 24-photo batch")
        saveScreenshot(named: "\(kind)-jxl-flow-large-batch-running-\(scheme)")

        stopButton.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.45))
        XCTAssertTrue(stopButton.exists, "Single tap must not stop a running batch of more than 20 photos")

        stopButton.press(forDuration: 1.35)
        XCTAssertTrue(waitForDisappearance(stopButton, timeout: 8), "Press-and-hold did not stop the 24-photo batch")

        app.terminate()
    }

    func testTapStopsSmallBatch() throws {
        XCUIDevice.shared.orientation = .portrait

        let smallApp = XCUIApplication()
        smallApp.launchArguments = [
            "-JXLResetPreferences",
            "-JXLColorSchemeLight",
            "-JXLSampleConvertSheet",
            "-JXLSampleCount",
            "8",
            "-JXLSampleEffort",
            "7",
        ]
        smallApp.launch()

        let smallConvert = smallApp.buttons["jxl-convert"]
        XCTAssertTrue(smallConvert.waitForExistence(timeout: 30))
        let smallerTile = smallApp.buttons["jxl-mode-smaller"]
        if smallerTile.waitForExistence(timeout: 5) {
            smallerTile.tap()
        }
        smallConvert.tap()

        let smallStop = smallApp.buttons["jxl-stop"].firstMatch
        XCTAssertTrue(smallStop.waitForExistence(timeout: 20), "Stop button did not appear during 8-photo batch")
        smallStop.tap()
        XCTAssertTrue(waitForDisappearance(smallStop, timeout: 8), "Single tap must stop a <= 20 photo batch")
        smallApp.terminate()

        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
    }

    func waitForDisappearance(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if !element.exists {
                return true
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        return !element.exists
    }

    func openLibraryMenuItem(
        in app: XCUIApplication,
        identifier: String,
        label: String,
        timeout: TimeInterval
    ) -> XCUIElement? {
        let moreMenu = app.buttons["jxl-library-menu"].firstMatch
        guard moreMenu.waitForExistence(timeout: 15) else { return nil }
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

    func scrollIntoView(_ element: XCUIElement, in scrollView: XCUIElement) {
        var swipes = 0
        while (!element.exists || !element.isHittable) && swipes < 5 {
            guard scrollView.exists else { break }
            scrollView.swipeUp()
            swipes += 1
        }
    }

    func setSwitch(_ toggle: XCUIElement, to desiredOn: Bool) {
        let target = desiredOn ? "1" : "0"
        if (toggle.value as? String) == target { return }
        let inner = toggle.switches.firstMatch
        if inner.exists && inner.isHittable {
            inner.tap()
        } else {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        }
        if (toggle.value as? String) != target {
            toggle.tap()
        }
        XCTAssertEqual(toggle.value as? String, target)
    }

    func waitForEnabled(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isEnabled {
                return true
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.15))
        }
        return element.exists && element.isEnabled
    }

    func assertSameFrame(_ a: CGRect, _ b: CGRect, tolerance: CGFloat, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(a.origin.x, b.origin.x, accuracy: tolerance, file: file, line: line)
        XCTAssertEqual(a.origin.y, b.origin.y, accuracy: tolerance, file: file, line: line)
        XCTAssertEqual(a.size.width, b.size.width, accuracy: tolerance, file: file, line: line)
        XCTAssertEqual(a.size.height, b.size.height, accuracy: tolerance, file: file, line: line)
    }

    func saveScreenshot(named name: String) {
        jxlDismissAppleKeyboardTipIfPresent()
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
