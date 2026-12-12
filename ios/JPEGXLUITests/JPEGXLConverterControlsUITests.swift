// SPDX-License-Identifier: MIT
// XCUITests on iPhone and iPad simulators for the Convert sheet:
// captures screenshots of the Convert sheet open and with Advanced expanded, verifies the About sheet
// and Effort 10 warning, sets every Advanced control, checks toolbar clearance, converts a sample photo,
// and verifies settings persistence across launches.
import Foundation
import XCTest

@MainActor
final class JPEGXLConverterControlsUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        XCUIDevice.shared.orientation = .portrait
    }

    func testConvertSheetScreenshotsAndEveryAdvancedControlConvertsASample() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.launchArguments = ["-JXLResetPreferences", "-JXLSampleConvertSheet", "-JXLSampleCount", "1"]
        app.launch()

        let sheet = app.descendants(matching: .any)["jxl-convert-sheet"]
        let convertButton = app.buttons["jxl-convert"]
        XCTAssertTrue(
            sheet.waitForExistence(timeout: 30) || convertButton.waitForExistence(timeout: 5),
            "Convert sheet did not appear"
        )
        XCTAssertTrue(app.staticTexts["Convert 1 photo"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["jxl-mode-exact"].exists)
        XCTAssertTrue(app.buttons["jxl-mode-smaller"].exists)
        XCTAssertTrue(convertButton.isHittable, "Convert button must remain clear of toolbars")

        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-convert-sheet-open")

        // Verify Converter Information sheet opens and closes cleanly
        let aboutButton = app.buttons["jxl-convert-about"]
        if aboutButton.waitForExistence(timeout: 5) {
            aboutButton.tap()
            let aboutDone = app.buttons["jxl-convert-about-done"]
            XCTAssertTrue(aboutDone.waitForExistence(timeout: 5), "About JPEG XL sheet did not open")
            sleep(1)
            saveScreenshot(named: "\(kind)-jxl-convert-about")
            aboutDone.tap()
        }

        // Expand collapsed Advanced section and save iPhone/iPad screenshot
        let advancedButton = app.buttons["jxl-advanced"]
        XCTAssertTrue(advancedButton.waitForExistence(timeout: 5), "Advanced disclosure button missing")
        advancedButton.tap()
        sleep(1)

        let qualitySlider = app.sliders["jxl-quality-slider"]
        let effortSlider = app.sliders["jxl-effort-slider"]
        XCTAssertTrue(qualitySlider.waitForExistence(timeout: 5), "Quality number slider missing in Advanced")
        XCTAssertTrue(effortSlider.waitForExistence(timeout: 5), "Effort slider missing in Advanced")
        saveScreenshot(named: "\(kind)-jxl-convert-sheet-advanced")

        let sheetScroll = sheet.scrollViews.firstMatch.exists ? sheet.scrollViews.firstMatch : app.scrollViews.firstMatch

        // 1. Quality number
        qualitySlider.adjust(toNormalizedSliderPosition: 0.80)

        // 2. Effort (exercise Effort 10 confirmation alert + warning, then pick Effort 4 for fast simulator conversion)
        effortSlider.adjust(toNormalizedSliderPosition: 1.0)
        let effortAlert = app.alerts["Effort 10"]
        if effortAlert.waitForExistence(timeout: 3) {
            let confirmEffort10 = effortAlert.buttons["Use effort 10"]
            if confirmEffort10.exists {
                confirmEffort10.tap()
                XCTAssertTrue(
                    app.staticTexts["jxl-effort-warning"].waitForExistence(timeout: 3),
                    "Effort 10 slow warning did not appear after confirmation"
                )
            } else {
                effortAlert.buttons["Cancel"].tap()
            }
        }
        effortSlider.adjust(toNormalizedSliderPosition: 0.33)

        // 3. Size limit -> On -> 250 KB
        let sizeLimitToggle = app.switches["jxl-size-limit-toggle"]
        scrollIntoViewIfNeeded(sizeLimitToggle, in: sheetScroll, above: convertButton)
        enableToggle(sizeLimitToggle)
        let sizeLimitPicker = app.segmentedControls["jxl-size-limit-picker"]
        scrollIntoViewIfNeeded(sizeLimitPicker, in: sheetScroll, above: convertButton)
        XCTAssertTrue(sizeLimitPicker.waitForExistence(timeout: 5), "Size limit choices did not appear")
        let kb250 = sizeLimitPicker.buttons["250 KB"]
        if kb250.waitForExistence(timeout: 3) {
            kb250.tap()
        }

        // 4. Longer side -> 640
        let longerSidePicker = app.segmentedControls["jxl-longer-side-picker"]
        scrollIntoViewIfNeeded(longerSidePicker, in: sheetScroll, above: convertButton)
        XCTAssertTrue(longerSidePicker.waitForExistence(timeout: 5), "Longer side picker missing")
        let side640 = longerSidePicker.buttons["640"]
        XCTAssertTrue(side640.waitForExistence(timeout: 3))
        side640.tap()

        // 5. Remove location -> On
        let removeLocationToggle = app.switches["jxl-remove-location-toggle"]
        scrollIntoViewIfNeeded(removeLocationToggle, in: sheetScroll, above: convertButton)
        enableToggle(removeLocationToggle)

        // 6. Progressive -> On
        let progressiveToggle = app.switches["jxl-progressive-toggle"]
        scrollIntoViewIfNeeded(progressiveToggle, in: sheetScroll, above: convertButton)
        enableToggle(progressiveToggle)
        XCTAssertLessThanOrEqual(
            progressiveToggle.frame.maxY,
            convertButton.frame.minY + 4,
            "Bottom Advanced control must scroll cleanly above the Convert bar"
        )

        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-convert-sheet-advanced-configured")

        // Convert the sample photo and verify completion + resized dimensions
        XCTAssertTrue(convertButton.isHittable, "Convert button must remain hittable with Advanced expanded")
        convertButton.tap()

        let brief = app.descendants(matching: .any)["jxl-brief"]
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Sample photo did not finish converting with Advanced settings")

        let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstPhoto.waitForExistence(timeout: 15))
        firstPhoto.tap()

        let fullPhoto = app.images["jxl-photo-full"]
        XCTAssertTrue(fullPhoto.waitForExistence(timeout: 15), "Converted photo did not decode")

        let infoButton = app.buttons["jxl-info"]
        if infoButton.waitForExistence(timeout: 5) {
            infoButton.tap()
            sleep(1)
            XCTAssertTrue(
                app.staticTexts["640 \u{00D7} 427"].waitForExistence(timeout: 5),
                "Expected Longer side 640 resize on 768x512 Kodak sample"
            )
            saveScreenshot(named: "\(kind)-jxl-convert-advanced-info")
            let doneButton = app.buttons["jxl-info-done"]
            if doneButton.waitForExistence(timeout: 5) { doneButton.tap() }
        }

        // Relaunch without -JXLResetPreferences to verify Advanced settings were remembered across launches
        app.terminate()
        let relaunched = XCUIApplication()
        relaunched.launchArguments = ["-JXLSampleConvertSheet", "-JXLSampleCount", "1"]
        relaunched.launch()

        let relaunchedAdvanced = relaunched.buttons["jxl-advanced"]
        XCTAssertTrue(relaunchedAdvanced.waitForExistence(timeout: 30))
        relaunchedAdvanced.tap()
        XCTAssertTrue(
            relaunched.segmentedControls["jxl-size-limit-picker"].waitForExistence(timeout: 5),
            "Size limit setting was not remembered across launches"
        )
        relaunched.terminate()

        // Leave simulator defaults clean for any subsequent UI test suite
        let cleanup = XCUIApplication()
        cleanup.launchArguments = ["-JXLResetPreferences", "-UITestMode"]
        cleanup.launch()
        cleanup.terminate()
    }

    private func scrollIntoViewIfNeeded(_ element: XCUIElement, in scrollView: XCUIElement, above bottomBar: XCUIElement) {
        var attempts = 0
        while (!element.exists || !element.isHittable || (bottomBar.exists && element.frame.maxY > bottomBar.frame.minY)) && attempts < 4 {
            if scrollView.exists {
                scrollView.swipeUp()
            }
            attempts += 1
        }
    }

    private func enableToggle(_ toggle: XCUIElement) {
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        if (toggle.value as? String) == "1" { return }
        let innerSwitch = toggle.switches.firstMatch
        if innerSwitch.exists && innerSwitch.isHittable {
            innerSwitch.tap()
        } else {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        }
        if (toggle.value as? String) != "1" {
            toggle.tap()
        }
        XCTAssertEqual(toggle.value as? String, "1", "Toggle \(toggle.identifier) did not turn on")
    }

    private func saveScreenshot(named name: String) {
        jxlDismissAppleKeyboardTipIfPresent()
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
