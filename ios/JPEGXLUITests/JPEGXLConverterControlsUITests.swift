// SPDX-License-Identifier: MIT
import Foundation
import XCTest

final class JPEGXLConverterControlsUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
        }
    }

    @MainActor
    func testConvertSheetScreenshotsAndEveryAdvancedControlConvertsASample() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLResetPreferences", "-JXLSampleConvertSheet", "-JXLSampleCount", "1"])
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

        let aboutButton = app.buttons["jxl-convert-about"]
        XCTAssertTrue(aboutButton.waitForExistence(timeout: 5), "aboutButton is missing")
        do {
            aboutButton.tap()
            let aboutDone = app.buttons["jxl-convert-about-done"]
            XCTAssertTrue(aboutDone.waitForExistence(timeout: 5), "About JPEG XL sheet did not open")
            sleep(1)
            saveScreenshot(named: "\(kind)-jxl-convert-about")
            aboutDone.tap()
        }

        let advancedButton = app.buttons["jxl-advanced"]
        XCTAssertTrue(advancedButton.waitForExistence(timeout: 5), "Advanced disclosure button missing")
        advancedButton.tap()
        sleep(1)

        let qualityPicker = app.segmentedControls["jxl-quality-picker"]
        let effortSlider = app.sliders["jxl-effort-slider"]
        XCTAssertTrue(qualityPicker.waitForExistence(timeout: 5), "Quality picker missing in Advanced")
        XCTAssertFalse(app.sliders["jxl-quality-slider"].exists, "Legacy Quality number slider must not exist")
        XCTAssertTrue(effortSlider.waitForExistence(timeout: 5), "Effort slider missing in Advanced")
        saveScreenshot(named: "\(kind)-jxl-convert-sheet-advanced")

        let sheetScroll = sheet.scrollViews.firstMatch.exists ? sheet.scrollViews.firstMatch : app.scrollViews.firstMatch

        let veryHighChoice = qualityPicker.buttons["Very high"]
        XCTAssertTrue(veryHighChoice.waitForExistence(timeout: 3), "Very high quality choice missing")
        veryHighChoice.tap()

        effortSlider.adjust(toNormalizedSliderPosition: 1.0)
        let effortAlert = app.alerts["Effort 10"]
        if effortAlert.waitForExistence(timeout: 3) {
            let confirmEffort10 = effortAlert.buttons["Use effort 10"]
            if confirmEffort10.exists {
                confirmEffort10.tap()
            } else {
                effortAlert.buttons["Cancel"].tap()
            }
        }
        effortSlider.adjust(toNormalizedSliderPosition: 0.33)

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

        let longerSidePicker = app.segmentedControls["jxl-longer-side-picker"]
        scrollIntoViewIfNeeded(longerSidePicker, in: sheetScroll, above: convertButton)
        XCTAssertTrue(longerSidePicker.waitForExistence(timeout: 5), "Longer side picker missing")
        let side640 = longerSidePicker.buttons["640"]
        XCTAssertTrue(side640.waitForExistence(timeout: 3))
        side640.tap()

        let removeLocationToggle = app.switches["jxl-remove-location-toggle"]
        scrollIntoViewIfNeeded(removeLocationToggle, in: sheetScroll, above: convertButton)
        enableToggle(removeLocationToggle)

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

        XCTAssertTrue(convertButton.isHittable, "Convert button must remain hittable with Advanced expanded")
        convertButton.tap()

        let brief = jxlConversionEnd(app)
        XCTAssertTrue(brief.waitForExistence(timeout: 180), "Sample photo did not finish converting with Advanced settings")

        let firstPhoto = app.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstPhoto.waitForExistence(timeout: 15))
        firstPhoto.tap()

        let fullPhoto = app.images["jxl-photo-full"]
        XCTAssertTrue(fullPhoto.waitForExistence(timeout: 15), "Converted photo did not decode")

        let infoButton = app.buttons["jxl-info"]
        XCTAssertTrue(infoButton.waitForExistence(timeout: 5), "infoButton is missing")
        do {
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

        app.terminate()
        let relaunched = XCUIApplication()
        relaunched.configureJXLTest(["-JXLSampleConvertSheet", "-JXLSampleCount", "1"])
        relaunched.launch()

        let relaunchedAdvanced = relaunched.buttons["jxl-advanced"]
        XCTAssertTrue(relaunchedAdvanced.waitForExistence(timeout: 30))
        relaunchedAdvanced.tap()
        XCTAssertTrue(
            relaunched.segmentedControls["jxl-size-limit-picker"].waitForExistence(timeout: 5),
            "Size limit setting was not remembered across launches"
        )
        relaunched.terminate()

        let cleanup = XCUIApplication()
        cleanup.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        cleanup.launch()
        cleanup.terminate()
    }

    @MainActor
    func testConvertSheetCloseButtonDismissesAndExactDisablesLossySizingControls() throws {
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLResetPreferences", "-JXLSampleConvertSheet", "-JXLSampleCount", "1"])
        app.launch()

        let closeButton = app.buttons["jxl-convert-close"]
        XCTAssertTrue(closeButton.waitForExistence(timeout: 30), "Convert sheet Close button missing")
        XCTAssertFalse(closeButton.label.isEmpty)
        XCTAssertGreaterThanOrEqual(closeButton.frame.width, 44)
        XCTAssertGreaterThanOrEqual(closeButton.frame.height, 44)

        let exactTile = app.buttons["jxl-mode-exact"]
        XCTAssertTrue(exactTile.waitForExistence(timeout: 5))
        exactTile.tap()

        let advancedButton = app.buttons["jxl-advanced"]
        XCTAssertTrue(advancedButton.waitForExistence(timeout: 5))
        advancedButton.tap()

        let sheet = app.descendants(matching: .any)["jxl-convert-sheet"]
        let convertButton = app.buttons["jxl-convert"]
        let sheetScroll = sheet.scrollViews.firstMatch.exists ? sheet.scrollViews.firstMatch : app.scrollViews.firstMatch
        let sizeLimitToggle = app.switches["jxl-size-limit-toggle"]
        scrollIntoViewIfNeeded(sizeLimitToggle, in: sheetScroll, above: convertButton)
        XCTAssertTrue(sizeLimitToggle.waitForExistence(timeout: 5), "Size limit toggle missing in Advanced")
        XCTAssertFalse(sizeLimitToggle.isEnabled, "Size limit must disable in Exact mode")

        var scrollUpAttempts = 0
        while !closeButton.isHittable && scrollUpAttempts < 4 {
            if sheetScroll.exists {
                sheetScroll.swipeDown()
            }
            scrollUpAttempts += 1
        }
        closeButton.tap()
        let deadline = Date().addingTimeInterval(5)
        while closeButton.exists && Date() < deadline {
            RunLoop.current.run(until: Date().addingTimeInterval(0.1))
        }
        XCTAssertFalse(closeButton.exists, "Close button must dismiss the Convert sheet without converting")
        XCTAssertEqual(app.buttons.matching(identifier: "jxl-photo").count, 0)
        app.terminate()

        let cleanup = XCUIApplication()
        cleanup.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        cleanup.launch()
        cleanup.terminate()
    }

    @MainActor
    func testIPadHomeExactAndSmallerCardsAreSideBySideReadableWidthAndCenteredInLightAndDark() throws {
        guard UIDevice.current.userInterfaceIdiom == .pad else {
            return
        }
        XCUIDevice.shared.orientation = .portrait

        var recordedFrames: [String: (exact: CGRect, smaller: CGRect)] = [:]
        for (scheme, flag) in [("light", "-JXLColorSchemeLight"), ("dark", "-JXLColorSchemeDark")] {
            let app = XCUIApplication()
            app.configureJXLTest(["-JXLResetPreferences", flag])
            app.launch()

            let exact = app.buttons["jxl-home-mode-exact"].firstMatch
            let smaller = app.buttons["jxl-home-mode-smaller"].firstMatch
            XCTAssertTrue(exact.waitForExistence(timeout: 20))
            XCTAssertTrue(smaller.waitForExistence(timeout: 10))

            let win = app.windows.firstMatch.frame
            let ef = exact.frame
            let sf = smaller.frame
            recordedFrames[scheme] = (ef, sf)

            XCTAssertLessThan(abs(ef.minY - sf.minY), 4, "Exact and Smaller must align side by side on iPad (\(scheme))")
            XCTAssertLessThanOrEqual(ef.width, 300, "Exact card stretched too wide on iPad (\(scheme)): \(ef.width)")
            XCTAssertLessThanOrEqual(sf.width, 300, "Smaller card stretched too wide on iPad (\(scheme)): \(sf.width)")
            XCTAssertLessThanOrEqual(ef.height, 260, "Exact card stretched vertically on iPad (\(scheme)): \(ef.height)")
            XCTAssertLessThanOrEqual(sf.height, 260, "Smaller card stretched vertically on iPad (\(scheme)): \(sf.height)")
            let pairMidX = (ef.minX + sf.maxX) * 0.5
            XCTAssertLessThanOrEqual(abs(pairMidX - win.midX), 24, "iPad card pair must sit horizontally centered (\(scheme))")

            saveScreenshot(named: "ipad-jxl-home-polish-\(scheme)")
            app.terminate()
        }

        if let light = recordedFrames["light"], let dark = recordedFrames["dark"] {
            XCTAssertLessThanOrEqual(abs(light.exact.width - dark.exact.width), 2)
            XCTAssertLessThanOrEqual(abs(light.exact.height - dark.exact.height), 2)
            XCTAssertLessThanOrEqual(abs(light.exact.minX - dark.exact.minX), 2)
            XCTAssertLessThanOrEqual(abs(light.smaller.minX - dark.smaller.minX), 2)
        }
    }

    @MainActor
    private func scrollIntoViewIfNeeded(_ element: XCUIElement, in scrollView: XCUIElement, above bottomBar: XCUIElement) {
        var attempts = 0
        while (!element.exists || !element.isHittable || (bottomBar.exists && element.frame.maxY > bottomBar.frame.minY)) && attempts < 4 {
            if scrollView.exists {
                scrollView.swipeUp()
            }
            attempts += 1
        }
    }

    @MainActor
    private func enableToggle(_ toggle: XCUIElement) {
        XCTAssertTrue(toggle.waitForExistence(timeout: 5))
        if (toggle.value as? String) == "1" { return }
        let innerSwitch = toggle.switches.firstMatch
        if innerSwitch.exists && innerSwitch.isHittable {
            innerSwitch.tap()
        } else {
            toggle.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
        }
    }

    @MainActor
    private func saveScreenshot(named name: String) {
        let png = XCUIScreen.main.screenshot().pngRepresentation
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)

        if let outDir = ProcessInfo.processInfo.environment["JXL_SCREENSHOT_DIR"], !outDir.isEmpty {
            let dirURL = URL(fileURLWithPath: outDir, isDirectory: true)
            try? FileManager.default.createDirectory(at: dirURL, withIntermediateDirectories: true)
            try? png.write(to: dirURL.appendingPathComponent("\(name).png"), options: .atomic)
        }
    }
}
