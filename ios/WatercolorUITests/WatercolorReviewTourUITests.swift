// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import XCTest

@MainActor
final class WatercolorReviewTourUITests: XCTestCase {
    private var stepIndex = 0

    override func setUpWithError() throws {
        guard ProcessInfo.processInfo.environment["WATERCOLOR_REVIEW_TOUR"] == "1" else {
            throw XCTSkip("The review tour runs only when asked for")
        }
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
            XCUIDevice.shared.appearance = .light
        }
    }

    func testReviewTourLight() throws {
        try runTour(.light)
    }

    func testReviewTourDark() throws {
        try runTour(.dark)
    }

    private func runTour(_ appearance: XCUIDevice.Appearance) throws {
        executionTimeAllowance = 600
        stepIndex = appearance == .dark ? 100 : 0
        try runTourPass(appearance: appearance)
    }


    private func runTourPass(appearance: XCUIDevice.Appearance) throws {
        let mode = appearance == .dark ? "dark" : "light"
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let appearanceArg = appearance == .dark ? "-UITestAppearanceDark" : "-UITestAppearanceLight"

        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.appearance = appearance

        let app = makeApp(arguments: [
            "-UITestMode",
            "-UITestCleanState",
            "-WatercolorSwitchNativeInterface",
            "-UITestAutoSave",
            "-UITestScenarioProbes",
            appearanceArg,
        ])
        app.launch()
        defer { app.terminate() }

        let colorButton = app.buttons["wc-color"]
        XCTAssertTrue(
            colorButton.waitForExistence(timeout: 150),
            "Watercolor native studio bar did not appear (\(mode)): \(nativeStatus(app))"
        )
        let statusElement = app.otherElements["watercolor-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 30), "Bridge status element missing (\(mode))")

        let restStatus = try waitForStudioAtRest(app, statusElement: statusElement, expectCleanRecovery: true)
        XCTAssertEqual(
            restStatus["effectiveUserInterfaceStyle"] as? String,
            mode,
            "Expected \(mode) UI appearance, got: \(restStatus)"
        )

        captureStep(app, mode: mode, screen: "studio-rest")

        colorButton.tap()
        let swatchTray = app.descendants(matching: .any)["wc-tray"]
        XCTAssertTrue(swatchTray.waitForExistence(timeout: 5), "Pigment swatch tray did not open (\(mode))")
        settle(swatchTray)
        captureStep(app, mode: mode, screen: "pigment-tray")

        let greyedPigment = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND value == %@",
            "native-option-pigment-",
            "Rapier exclusive"
        )).firstMatch
        if !greyedPigment.exists || !greyedPigment.isHittable {
            swatchTray.swipeLeft()
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }
        if greyedPigment.waitForExistence(timeout: 4) {
            let greyedId = greyedPigment.identifier
            if !greyedId.isEmpty {
                app.buttons[greyedId].firstMatch.tap()
            } else {
                greyedPigment.tap()
            }
            let quietLine = app.staticTexts["wc-more-in-rapier"]
            if quietLine.waitForExistence(timeout: 5) {
                settle(quietLine)
                captureStep(app, mode: mode, screen: "pigment-rapier-exclusive")
            }
        }
        colorButton.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))

        let brushButton = app.buttons["wc-brush"]
        XCTAssertTrue(brushButton.waitForExistence(timeout: 5), "Brush button missing (\(mode))")
        brushButton.tap()
        let brushTray = app.descendants(matching: .any)["wc-brushes"]
        XCTAssertTrue(brushTray.waitForExistence(timeout: 5), "Brush tray did not open (\(mode))")
        settle(brushTray)
        captureStep(app, mode: mode, screen: "brush-tray")

        let angleChip = app.buttons["wc-brush-angle-chip"]
        XCTAssertTrue(angleChip.waitForExistence(timeout: 5), "Brush angle chip missing (\(mode))")
        angleChip.tap()
        let angleSheet = app.descendants(matching: .any)["wc-angle-sheet"]
        XCTAssertTrue(angleSheet.waitForExistence(timeout: 5), "Brush angle sheet did not open (\(mode))")
        assertPadFormSheetDetentIfNeeded(angleSheet, isPad: isPad, named: "wc-angle-sheet", mode: mode)
        let angleDial = app.descendants(matching: .any)["wc-angle-dial"]
        if angleDial.waitForExistence(timeout: 3) {
            settle(angleDial)
        }
        captureStep(app, mode: mode, screen: "brush-angle-sheet")
        dismissAngleSheet(app, sheet: angleSheet)
        if brushTray.exists {
            brushButton.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        }

        let sizePill = sizeControl(app)
        XCTAssertTrue(sizePill.waitForExistence(timeout: 5), "Size/Water pill missing (\(mode))")
        sizePill.tap()
        let exact = app.descendants(matching: .any)["wc-exact"]
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Exact values sheet did not open (\(mode))")
        settle(exact)
        assertPadFormSheetDetentIfNeeded(exact, isPad: isPad, named: "wc-exact", mode: mode)
        captureStep(app, mode: mode, screen: "exact-values-collapsed")

        openAdvancedInExactValues(app, exact: exact)
        let waterSlider = app.sliders["wc-exact-water"]
        XCTAssertTrue(waterSlider.waitForExistence(timeout: 5), "Water slider missing in Advanced (\(mode))")
        XCTAssertEqual(waterSlider.label, "Water", "Advanced water slider must read Water (\(mode))")
        XCTAssertTrue(exact.staticTexts["Water"].exists, "Main Water presets heading must remain Water (\(mode))")
        XCTAssertTrue(exact.staticTexts["Water"].exists, "Advanced Water heading missing (\(mode))")
        settle(waterSlider)
        captureStep(app, mode: mode, screen: "exact-values-advanced-top")

        let findMixBtn = app.buttons["wc-adv-find-mix"]
        scrollToHittable(findMixBtn, in: exact, app: app, maxSwipes: 8, allowReverse: false)
        XCTAssertTrue(findMixBtn.waitForExistence(timeout: 5), "Find mix button missing in Advanced (\(mode))")
        settle(findMixBtn)
        assertInsideSafeArea(findMixBtn, in: app, named: "wc-adv-find-mix (\(mode))")
        captureStep(app, mode: mode, screen: "exact-values-advanced-bottom")

        findMixBtn.tap()
        let findMixSheet = app.descendants(matching: .any)["wc-find-mix-sheet"]
        XCTAssertTrue(findMixSheet.waitForExistence(timeout: 5), "Find mix sheet did not open (\(mode))")
        settle(findMixSheet)
        assertPadFormSheetDetentIfNeeded(findMixSheet, isPad: isPad, named: "wc-find-mix-sheet", mode: mode)
        let useMixBtn = app.buttons["wc-find-mix-use"]
        if useMixBtn.waitForExistence(timeout: 3) {
            assertInsideSafeArea(useMixBtn, in: app, named: "wc-find-mix-use (\(mode))")
        }
        captureStep(app, mode: mode, screen: "find-mix-sheet")

        let findMixInfo = app.buttons["wc-find-mix-info"]
        if findMixInfo.waitForExistence(timeout: 3) && findMixInfo.isHittable {
            findMixInfo.tap()
            let infoText = app.staticTexts["wc-find-mix-info-text"]
            if infoText.waitForExistence(timeout: 4) {
                settle(infoText)
                captureStep(app, mode: mode, screen: "find-mix-info-popover")
                findMixSheet.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.85)).tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
        }

        let findMixDropper = app.buttons["wc-find-mix-dropper"]
        if findMixDropper.waitForExistence(timeout: 3) && findMixDropper.isHittable {
            assertInsideSafeArea(findMixDropper, in: app, named: "wc-find-mix-dropper (\(mode))")
            findMixDropper.tap()
            let findMixBanner = app.descendants(matching: .any)["wc-find-mix-banner"]
            if findMixBanner.waitForExistence(timeout: 5) {
                settle(findMixBanner)
                assertInsideSafeArea(findMixBanner, in: app, named: "wc-find-mix-banner (\(mode))")
                captureStep(app, mode: mode, screen: "find-mix-dropper-banner")
                app.buttons["wc-find-mix-cancel-banner"].tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
        } else {
            let closeFindMix = app.buttons["wc-find-mix-close"]
            if closeFindMix.exists && closeFindMix.isHittable { closeFindMix.tap() }
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        }

        sizePill.tap()
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Exact values sheet did not reopen for Palettes (\(mode))")
        openAdvancedInExactValues(app, exact: exact)
        let palettesBtn = app.buttons["wc-adv-palettes"]
        scrollToHittable(palettesBtn, in: exact, app: app, maxSwipes: 8, allowReverse: false)
        XCTAssertTrue(palettesBtn.waitForExistence(timeout: 5), "Palettes button missing in Advanced (\(mode))")
        palettesBtn.tap()
        let palettesSheet = app.descendants(matching: .any)["wc-palettes-sheet"]
        XCTAssertTrue(palettesSheet.waitForExistence(timeout: 5), "Palettes sheet did not open (\(mode))")
        settle(palettesSheet)
        assertPadFormSheetDetentIfNeeded(palettesSheet, isPad: isPad, named: "wc-palettes-sheet", mode: mode)
        captureStep(app, mode: mode, screen: "palettes-empty")

        let paletteNameField = app.textFields["wc-palette-name-field"]
        let fullPaletteName = "Evening Harbor Study Palette"
        if paletteNameField.waitForExistence(timeout: 4) && paletteNameField.isHittable {
            paletteNameField.tap()
            _ = app.keyboards.firstMatch.waitForExistence(timeout: 4)
            dismissAppleKeyboardTipIfNeeded(in: app)
            paletteNameField.typeText(fullPaletteName + "\n")
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        let newPaletteBtn = app.buttons["wc-palette-new"]
        scrollToHittable(newPaletteBtn, in: palettesSheet, app: app)
        if newPaletteBtn.waitForExistence(timeout: 4) && newPaletteBtn.isHittable {
            newPaletteBtn.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            let savedPaletteRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@", "wc-palette-tab-", fullPaletteName)).firstMatch
            XCTAssertTrue(savedPaletteRow.waitForExistence(timeout: 5), "Full palette name row missing in Palettes Form (\(mode))")

            let pigmentNameField = app.textFields["wc-palette-keep-field"]
            scrollToHittable(pigmentNameField, in: palettesSheet, app: app)
            let fullPigmentName = "Deep Evening Harbor Wash Mix"
            if pigmentNameField.waitForExistence(timeout: 4) && pigmentNameField.isHittable {
                pigmentNameField.tap()
                _ = app.keyboards.firstMatch.waitForExistence(timeout: 4)
                dismissAppleKeyboardTipIfNeeded(in: app)
                pigmentNameField.typeText(fullPigmentName + "\n")
                RunLoop.current.run(until: Date().addingTimeInterval(0.25))
            }
            let keepPigmentBtn = app.buttons["wc-palette-keep"]
            scrollToHittable(keepPigmentBtn, in: palettesSheet, app: app)
            if keepPigmentBtn.waitForExistence(timeout: 4) && keepPigmentBtn.isHittable {
                keepPigmentBtn.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
            let savedEntryRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@", "wc-palette-entry-", fullPigmentName)).firstMatch
            scrollToHittable(savedEntryRow, in: palettesSheet, app: app)
            XCTAssertTrue(savedEntryRow.waitForExistence(timeout: 5), "Full pigment name row missing in Palettes Form (\(mode))")
            let entryDeleteBtn = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@", "wc-palette-entry-delete-")).firstMatch
            XCTAssertTrue(entryDeleteBtn.exists && entryDeleteBtn.isHittable, "Destructive entry Delete button missing in Palettes Form (\(mode))")
            let deletePaletteBtn = app.buttons["wc-palette-delete"]
            scrollToHittable(deletePaletteBtn, in: palettesSheet, app: app)
            XCTAssertTrue(deletePaletteBtn.waitForExistence(timeout: 5) && deletePaletteBtn.isHittable, "Destructive Delete palette row missing in Palettes Form (\(mode))")
            captureStep(app, mode: mode, screen: "palettes-populated")
        }
        let palettesClose = app.buttons["wc-palettes-close"]
        if palettesClose.waitForExistence(timeout: 3) && palettesClose.isHittable {
            palettesClose.tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        sizePill.tap()
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Exact values sheet did not reopen for Resize (\(mode))")
        openAdvancedInExactValues(app, exact: exact)
        let resizeBtn = app.buttons["wc-adv-resize"]
        scrollToHittable(resizeBtn, in: exact, app: app, maxSwipes: 8, allowReverse: false)
        XCTAssertTrue(resizeBtn.waitForExistence(timeout: 5), "Resize button missing in Advanced (\(mode))")
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        resizeBtn.tap()
        let resizeBar = app.descendants(matching: .any)["wc-resize-bar"]
        XCTAssertTrue(resizeBar.waitForExistence(timeout: 5), "Canvas resize bar did not open (\(mode))")
        settle(resizeBar)
        captureStep(app, mode: mode, screen: "canvas-resize-bar")
        app.buttons["wc-resize-cancel"].tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        let more = app.buttons["wc-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 5), "More button missing (\(mode))")
        more.tap()
        let morePopover = app.descendants(matching: .any)["wc-more-popover"]
        XCTAssertTrue(morePopover.waitForExistence(timeout: 5), "More popover did not open (\(mode))")
        let topFeedback = app.buttons["wc-more-item-feedback"]
        XCTAssertTrue(topFeedback.waitForExistence(timeout: 5), "Feedback must appear at the top of More (\(mode))")
        settle(morePopover)
        captureStep(app, mode: mode, screen: "more-popover")

        let paperItem = waitForMoreItem(app, "wc-more-item-paper", timeout: 5)
        XCTAssertTrue(paperItem.exists, "Paper item missing in More (\(mode))")
        paperItem.tap()
        let paperChoices = app.descendants(matching: .any)["wc-more-choices-paper"]
        XCTAssertTrue(paperChoices.waitForExistence(timeout: 5), "Paper choices subpage did not open (\(mode))")
        settle(paperChoices)
        captureStep(app, mode: mode, screen: "more-paper-choices")
        navigateBackOrReopenMore(app, more: more, popover: morePopover)

        let strengthItem = waitForMoreItem(app, "wc-more-item-strength", timeout: 5)
        if strengthItem.exists {
            scrollToHittable(strengthItem, in: morePopover, app: app, maxSwipes: 4)
            strengthItem.tap()
            let strengthChoices = app.descendants(matching: .any)["wc-more-choices-strength"]
            if strengthChoices.waitForExistence(timeout: 5) {
                settle(strengthChoices)
                captureStep(app, mode: mode, screen: "more-strength-choices")
            }
            navigateBackOrReopenMore(app, more: more, popover: morePopover)
        }

        let followItem = waitForMoreItem(app, "wc-more-item-follow", timeout: 5)
        if followItem.exists {
            scrollToHittable(followItem, in: morePopover, app: app, maxSwipes: 4)
            followItem.tap()
            let subDial = app.descendants(matching: .any)["wc-angle-dial"]
            if subDial.waitForExistence(timeout: 5) {
                settle(subDial)
                captureStep(app, mode: mode, screen: "more-brush-angle")
            }
            navigateBackOrReopenMore(app, more: more, popover: morePopover)
        }

        let toolItem = waitForMoreItem(app, "wc-more-item-tool", timeout: 5)
        XCTAssertTrue(toolItem.exists, "Tool item missing in More (\(mode))")
        scrollToHittable(toolItem, in: morePopover, app: app, maxSwipes: 4)
        toolItem.tap()
        let toolChoices = app.descendants(matching: .any)["wc-more-choices-tool"]
        XCTAssertTrue(toolChoices.waitForExistence(timeout: 5), "Tool choices subpage did not open (\(mode))")
        settle(toolChoices)
        captureStep(app, mode: mode, screen: "more-tool-choices")

        let brushTextOption = app.buttons["wc-more-option-tool-text"]
        scrollToHittable(brushTextOption, in: toolChoices, app: app, maxSwipes: 6, allowReverse: false)
        XCTAssertTrue(brushTextOption.waitForExistence(timeout: 5), "Brush text option missing in Tool list (\(mode))")
        brushTextOption.tap()
        let brushTextSheet = app.descendants(matching: .any)["wc-brush-text-sheet"]
        XCTAssertTrue(brushTextSheet.waitForExistence(timeout: 5), "Brush text sheet did not open (\(mode))")
        settle(brushTextSheet)
        assertPadFormSheetDetentIfNeeded(brushTextSheet, isPad: isPad, named: "wc-brush-text-sheet", mode: mode)
        captureStep(app, mode: mode, screen: "brush-text-sheet")

        let wordsField = app.textFields["wc-brush-text-words"]
        if wordsField.waitForExistence(timeout: 4) && wordsField.isHittable {
            wordsField.tap()
            _ = app.keyboards.firstMatch.waitForExistence(timeout: 4)
            dismissAppleKeyboardTipIfNeeded(in: app)
            wordsField.typeText("Tide")
            let placeBtn = app.buttons["wc-brush-text-place"]
            if waitUntilEnabled(placeBtn, timeout: 4) {
                if !placeBtn.isHittable {
                    scrollToHittable(placeBtn, in: brushTextSheet, app: app, maxSwipes: 2, allowReverse: false)
                }
                placeBtn.tap()
                let brushTextBanner = app.descendants(matching: .any)["wc-brush-text-banner"]
                if brushTextBanner.waitForExistence(timeout: 5) {
                    settle(brushTextBanner)
                    captureStep(app, mode: mode, screen: "brush-text-banner")
                    app.buttons["wc-brush-text-done"].tap()
                    RunLoop.current.run(until: Date().addingTimeInterval(0.35))
                }
            }
        }
        if brushTextSheet.exists {
            let closeBtn = app.buttons["wc-brush-text-close"]
            if closeBtn.exists && closeBtn.isHittable { closeBtn.tap() }
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        }

        more.tap()
        let sampleItem = waitForMoreItem(app, "wc-more-item-sample", timeout: 5)
        XCTAssertTrue(sampleItem.exists, "Pick color item missing in More (\(mode))")
        sampleItem.tap()
        let sampleBanner = app.descendants(matching: .any)["wc-sample-banner"]
        XCTAssertTrue(sampleBanner.waitForExistence(timeout: 5), "Pick color banner did not open (\(mode))")
        settle(sampleBanner)
        captureStep(app, mode: mode, screen: "pick-color-banner")
        app.buttons["wc-sample-cancel"].tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        more.tap()
        let feedbackItem = waitForMoreItem(app, "wc-more-item-feedback", timeout: 5)
        XCTAssertTrue(feedbackItem.exists, "Feedback item missing in More (\(mode))")
        feedbackItem.tap()
        let feedbackSheet = app.descendants(matching: .any)["wc-feedback-sheet"]
        XCTAssertTrue(feedbackSheet.waitForExistence(timeout: 5), "Feedback sheet did not open (\(mode))")
        settle(feedbackSheet)
        assertPadFormSheetDetentIfNeeded(feedbackSheet, isPad: isPad, named: "wc-feedback-sheet", mode: mode)
        captureStep(app, mode: mode, screen: "feedback-sheet-empty")

        let feedbackField = app.descendants(matching: .any)["wc-feedback-message"]
        if feedbackField.waitForExistence(timeout: 4) && feedbackField.isHittable {
            feedbackField.tap()
            _ = app.keyboards.firstMatch.waitForExistence(timeout: 4)
            dismissAppleKeyboardTipIfNeeded(in: app)
            feedbackField.typeText("Wash edge looks soft.")
            dismissAppleKeyboardTipIfNeeded(in: app)
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            captureStep(app, mode: mode, screen: "feedback-sheet-filled")
        }
        for label in ["Hide keyboard", "Dismiss", "Done"] {
            let keyBtn = app.keyboards.buttons[label].firstMatch
            if keyBtn.exists && keyBtn.isHittable {
                keyBtn.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
                break
            }
        }
        let feedbackClose = app.buttons["wc-feedback-close"]
        if feedbackClose.waitForExistence(timeout: 3) && feedbackClose.isHittable {
            feedbackClose.tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))

        more.tap()
        let licensesItem = waitForMoreItem(app, "wc-more-item-licenses", timeout: 5)
        XCTAssertTrue(licensesItem.exists, "Licenses item missing in More (\(mode))")
        licensesItem.tap()
        let licensesSheet = app.descendants(matching: .any)["wc-licenses-sheet"]
        XCTAssertTrue(licensesSheet.waitForExistence(timeout: 5), "Licenses sheet did not open (\(mode))")
        settle(licensesSheet)
        assertPadFormSheetDetentIfNeeded(licensesSheet, isPad: isPad, named: "wc-licenses-sheet", mode: mode)
        captureStep(app, mode: mode, screen: "licenses-sheet")
        let licensesDone = app.buttons["wc-licenses-done"]
        if licensesDone.waitForExistence(timeout: 3) && licensesDone.isHittable {
            licensesDone.tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))

        if isPad {
            let wellsToggle = app.buttons["wc-wells-toggle"]
            XCTAssertTrue(wellsToggle.waitForExistence(timeout: 5), "iPad Mixing Wells toggle missing (\(mode))")
            wellsToggle.tap()
            let well0 = app.buttons["wc-well-0"]
            XCTAssertTrue(well0.waitForExistence(timeout: 5), "iPad Mixing Wells did not open (\(mode))")
            well0.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            captureStep(app, mode: mode, screen: "mixing-wells")

            well0.press(forDuration: 0.9)
            let addBrushColor = app.buttons["Add Brush Color"]
            if addBrushColor.waitForExistence(timeout: 4) {
                settle(addBrushColor)
                captureStep(app, mode: mode, screen: "mixing-well-menu")
                addBrushColor.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
            wellsToggle.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        } else {
            more.tap()
            let wellsItem = waitForMoreItem(app, "wc-more-item-wells", timeout: 5)
            XCTAssertTrue(wellsItem.exists, "iPhone Mixing Wells item missing in More (\(mode))")
            wellsItem.tap()
            let wellsSheet = app.descendants(matching: .any)["wc-wells-sheet"]
            XCTAssertTrue(wellsSheet.waitForExistence(timeout: 5), "iPhone Mixing Wells sheet did not open (\(mode))")
            let well0 = app.buttons["wc-well-0"]
            XCTAssertTrue(well0.waitForExistence(timeout: 5), "Well 0 missing in sheet (\(mode))")
            well0.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            captureStep(app, mode: mode, screen: "mixing-wells")

            well0.press(forDuration: 0.9)
            let addBrushColor = app.buttons["Add Brush Color"]
            if addBrushColor.waitForExistence(timeout: 4) {
                settle(addBrushColor)
                captureStep(app, mode: mode, screen: "mixing-well-menu")
                addBrushColor.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
            dismissWellsSheet(app, sheet: wellsSheet)
        }

        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        let seedBtn = app.buttons["uitest-seed-painting"]
        XCTAssertTrue(seedBtn.waitForExistence(timeout: 5), "Missing uitest-seed-painting button (\(mode))")
        seedBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 15) { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        captureStep(app, mode: mode, screen: "studio-with-painting")

        let docMenu = app.buttons["wc-document"]
        XCTAssertTrue(waitUntilHittable(docMenu, timeout: 10), "Document menu button missing (\(mode))")
        docMenu.tap()
        let timelapseOption = waitForDocumentOption(app, id: "wc-doc-option-timelapse", label: "Time-lapse")
        XCTAssertTrue(timelapseOption.exists, "Document menu did not open (\(mode))")
        settle(timelapseOption)
        captureStep(app, mode: mode, screen: "document-menu")

        timelapseOption.tap()
        let timelapseSheet = app.descendants(matching: .any)["wc-timelapse-sheet"]
        XCTAssertTrue(timelapseSheet.waitForExistence(timeout: 5), "Time-lapse sheet did not open (\(mode))")
        settle(timelapseSheet)
        assertPadFormSheetDetentIfNeeded(timelapseSheet, isPad: isPad, named: "wc-timelapse-sheet", mode: mode)
        captureStep(app, mode: mode, screen: "timelapse-sheet")
        app.buttons["wc-timelapse-close"].tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))

        more.tap()
        let clearItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(clearItem.exists && clearItem.isHittable, "Clear item missing in More (\(mode))")
        let precedingMoreId = isPad ? "wc-more-item-paper" : "wc-more-item-wells"
        let precedingMoreItem = app.buttons[precedingMoreId]
        if precedingMoreItem.exists && precedingMoreItem.isHittable {
            XCTAssertGreaterThan(clearItem.frame.midY, precedingMoreItem.frame.midY, "Clear must sit last in More after \(precedingMoreId) (\(mode))")
        }
        settle(clearItem)
        captureStep(app, mode: mode, screen: "more-clear-last")
        clearItem.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            (status["confirmOpen"] as? Bool) == true
        }
        let confirmClearBtn = nativeAlertButton(app, label: "Clear", timeout: 5)
        XCTAssertTrue(confirmClearBtn.waitForExistence(timeout: 5), "Clear confirmation alert did not appear (\(mode))")
        settle(confirmClearBtn)
        captureStep(app, mode: mode, screen: "clear-confirm-alert")

        let cancelClearBtn = nativeAlertButton(app, label: "Cancel", timeout: 3)
        if cancelClearBtn.exists && cancelClearBtn.isHittable {
            cancelClearBtn.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.25)).tap()
        }
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            (status["confirmOpen"] as? Bool) == false
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        app.pinch(withScale: 1.8, velocity: 1.0)
        let zoomFit = app.buttons["wc-zoom-fit"]
        if zoomFit.waitForExistence(timeout: 6) {
            settle(zoomFit)
            captureStep(app, mode: mode, screen: "zoom-fit-pill")
            zoomFit.tap()
            let fitGone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: zoomFit)
            _ = XCTWaiter.wait(for: [fitGone], timeout: 5)
            RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        }

        let toolMenu = app.buttons["wc-tool-menu"].firstMatch
        XCTAssertTrue(waitUntilHittable(toolMenu, timeout: 10), "Top tool menu button missing (\(mode))")
        toolMenu.tap()
        let penOption = app.buttons["Pen"].firstMatch
        XCTAssertTrue(penOption.waitForExistence(timeout: 6), "Tool menu did not open (\(mode))")
        settle(penOption)
        captureStep(app, mode: mode, screen: "tool-menu")

        penOption.tap()
        XCTAssertTrue(app.buttons["wc-pen-mode"].waitForExistence(timeout: 6), "Pen bar did not appear (\(mode))")
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.42))
            .press(forDuration: 0.06, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.72, dy: 0.56)))
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 2
        }
        captureStep(app, mode: mode, screen: "tool-pen")

        let drawSize = app.buttons["wc-draw-size"]
        if drawSize.waitForExistence(timeout: 4) && drawSize.isHittable {
            drawSize.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-pen-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        let drawColor = app.buttons["wc-draw-color"]
        if drawColor.waitForExistence(timeout: 4) && drawColor.isHittable {
            drawColor.tap()
            let drawColorTray = app.descendants(matching: .any)["wc-draw-color-tray"]
            if drawColorTray.waitForExistence(timeout: 5) {
                settle(drawColorTray)
                captureStep(app, mode: mode, screen: "draw-color-tray")
                drawColor.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            }
        }

        selectDrawTool(app, menuButton: toolMenu, label: "Brushes")
        let paintBrush = app.buttons["wc-paint-brush"]
        if paintBrush.waitForExistence(timeout: 5) {
            paintBrush.tap()
            let paintTray = app.descendants(matching: .any)["wc-paint-brush-tray"]
            if paintTray.waitForExistence(timeout: 5) {
                settle(paintTray)
                captureStep(app, mode: mode, screen: "tool-brushes-tray")
                paintBrush.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            }
        }
        let paintControls = app.buttons["wc-paint-controls"]
        if paintControls.waitForExistence(timeout: 4) && paintControls.isHittable {
            paintControls.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-brushes-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        selectDrawTool(app, menuButton: toolMenu, label: "Shape")
        let shapeKind = app.buttons["wc-shape-kind"]
        if shapeKind.waitForExistence(timeout: 5) {
            shapeKind.tap()
            let shapeTray = app.descendants(matching: .any)["wc-shape-tray"]
            if shapeTray.waitForExistence(timeout: 5) {
                settle(shapeTray)
                captureStep(app, mode: mode, screen: "tool-shape-tray")
                shapeKind.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            }
        }
        let shapeOptions = app.buttons["wc-shape-options"]
        if shapeOptions.waitForExistence(timeout: 4) && shapeOptions.isHittable {
            shapeOptions.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-shape-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        selectDrawTool(app, menuButton: toolMenu, label: "Text")
        let textAdd = app.buttons["wc-text-add"]
        if textAdd.waitForExistence(timeout: 5) {
            textAdd.tap()
            let labelSheet = app.descendants(matching: .any)["wc-label-edit-sheet"]
            if labelSheet.waitForExistence(timeout: 5) {
                settle(labelSheet)
                assertPadFormSheetDetentIfNeeded(labelSheet, isPad: isPad, named: "wc-label-edit-sheet-add", mode: mode)
                XCTAssertTrue(app.descendants(matching: .any)["wc-label-edit-field"].exists, "Add Text field missing (\(mode))")
                XCTAssertTrue(app.buttons["wc-label-edit-save"].exists, "Add Text Place button missing (\(mode))")
                captureStep(app, mode: mode, screen: "tool-text-add-sheet")
                let closeLabel = app.buttons["wc-label-edit-close"]
                if closeLabel.exists && closeLabel.isHittable { closeLabel.tap() }
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
        }
        let textStyle = app.buttons["wc-text-style"]
        if textStyle.waitForExistence(timeout: 4) && textStyle.isHittable {
            textStyle.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-text-style-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        selectDrawTool(app, menuButton: toolMenu, label: "Eraser")
        let eraseControls = app.buttons["wc-erase-controls"]
        if eraseControls.waitForExistence(timeout: 5) {
            eraseControls.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-eraser-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        selectDrawTool(app, menuButton: toolMenu, label: "Effects (Beta)")
        let effectsControls = app.buttons["wc-effects-controls"]
        if effectsControls.waitForExistence(timeout: 5) {
            effectsControls.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-effects-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        selectDrawTool(app, menuButton: toolMenu, label: "Select")
        let selectAll = app.buttons["wc-select-toggle-all"]
        XCTAssertTrue(selectAll.waitForExistence(timeout: 5), "Select All button missing (\(mode))")
        selectAll.tap()
        let selectionBar = app.descendants(matching: .any)["wc-selection-bar"]
        XCTAssertTrue(selectionBar.waitForExistence(timeout: 5), "Selection bar did not appear (\(mode))")
        settle(selectionBar)
        captureStep(app, mode: mode, screen: "tool-select-bar")

        let arrangeBtn = app.buttons["wc-selection-arrange"]
        if arrangeBtn.waitForExistence(timeout: 4) && arrangeBtn.isHittable {
            arrangeBtn.tap()
            let arrangeItem = app.buttons["Bring to Front"].firstMatch
            if arrangeItem.waitForExistence(timeout: 4) {
                settle(arrangeItem)
                captureStep(app, mode: mode, screen: "selection-arrange-menu")
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.25)).tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
        }

        let styleBtn = app.buttons["wc-selection-style"]
        if styleBtn.waitForExistence(timeout: 4) && styleBtn.isHittable {
            styleBtn.tap()
            let styleSheet = app.descendants(matching: .any)["wc-selection-style-sheet"]
            if styleSheet.waitForExistence(timeout: 5) {
                settle(styleSheet)
                captureStep(app, mode: mode, screen: "selection-style-sheet")
                let doneBtn = app.buttons["wc-selection-style-done"]
                if doneBtn.exists && doneBtn.isHittable { doneBtn.tap() }
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
        }

        let labelBtn = app.buttons["wc-selection-label"]
        if labelBtn.waitForExistence(timeout: 4) && labelBtn.isHittable {
            labelBtn.tap()
            let labelSheet = app.descendants(matching: .any)["wc-label-edit-sheet"]
            if labelSheet.waitForExistence(timeout: 5) {
                settle(labelSheet)
                assertPadFormSheetDetentIfNeeded(labelSheet, isPad: isPad, named: "wc-label-edit-sheet-edit", mode: mode)
                captureStep(app, mode: mode, screen: "selection-label-sheet")
                let closeBtn = app.buttons["wc-label-edit-close"]
                if closeBtn.exists && closeBtn.isHittable { closeBtn.tap() }
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            }
        }

        let selectOptions = app.buttons["wc-select-options"]
        if selectOptions.waitForExistence(timeout: 4) && selectOptions.isHittable {
            selectOptions.tap()
            let toolSheet = app.descendants(matching: .any)["wc-tool-sheet"]
            if toolSheet.waitForExistence(timeout: 5) {
                settle(toolSheet)
                captureStep(app, mode: mode, screen: "tool-select-options-sheet")
                dismissToolSheet(app, sheet: toolSheet)
            }
        }

        let layersBtn = app.buttons["wc-layers"]
        XCTAssertTrue(waitUntilHittable(layersBtn, timeout: 6), "Layers button missing (\(mode))")
        layersBtn.tap()
        let layersSheet = app.descendants(matching: .any)["wc-layers-sheet"]
        XCTAssertTrue(layersSheet.waitForExistence(timeout: 5), "Layers view did not open (\(mode))")
        let addLayer = app.buttons["wc-layers-add"]
        if addLayer.waitForExistence(timeout: 4) && addLayer.isHittable {
            addLayer.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        }
        settle(layersSheet)
        captureStep(app, mode: mode, screen: "layers")
        dismissLayers(app, sheet: layersSheet, isPad: isPad)

        let openEmptyBtn = app.buttons["uitest-open-empty"]
        if waitUntilHittable(openEmptyBtn, timeout: 6) {
            openEmptyBtn.tap()
            let noticeLine = app.descendants(matching: .any)["wc-notice-line"]
            if noticeLine.waitForExistence(timeout: 8) {
                settle(noticeLine)
                captureStep(app, mode: mode, screen: "notice-banner")
                let dismissNotice = app.buttons["wc-notice-dismiss"]
                if dismissNotice.exists && dismissNotice.isHittable {
                    dismissNotice.tap()
                    RunLoop.current.run(until: Date().addingTimeInterval(0.35))
                }
            }
        }

        _ = try waitForBridgeStatus(in: statusElement, timeout: 15) { status in
            (status["backupSaved"] as? Bool) == true
        }

        let shareBtn = app.buttons["uitest-share-painting"]
        if waitUntilHittable(shareBtn, timeout: 6) {
            shareBtn.tap()
            _ = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
                (status["lastShareDone"] as? Bool) == true
            }
            RunLoop.current.run(until: Date().addingTimeInterval(1.0))
            captureStep(app, mode: mode, screen: "share-sheet")
        }

        app.terminate()

        let recoveryApp = makeApp(arguments: [
            "-UITestMode",
            "-WatercolorSwitchNativeInterface",
            appearanceArg,
        ])
        recoveryApp.launch()
        defer { recoveryApp.terminate() }
        XCTAssertTrue(
            recoveryApp.buttons["wc-color"].waitForExistence(timeout: 150),
            "Studio bar did not appear on recovery relaunch (\(mode))"
        )
        let recoveryStatus = recoveryApp.otherElements["watercolor-uitest-status"]
        _ = try waitForStudioAtRest(recoveryApp, statusElement: recoveryStatus, expectCleanRecovery: false)
        let recoveryLine = recoveryApp.descendants(matching: .any)["wc-recovery-line"]
        if recoveryLine.waitForExistence(timeout: 15) {
            settle(recoveryLine)
            captureStep(recoveryApp, mode: mode, screen: "recovery-banner")
        }
        recoveryApp.terminate()

        if isPad {
            let ringApp = makeApp(arguments: [
                "-UITestMode",
                "-UITestCleanState",
                "-WatercolorSwitchNativeInterface",
                "-WatercolorShowRing",
                appearanceArg,
            ])
            ringApp.launch()
            defer { ringApp.terminate() }
            if ringApp.buttons["wc-color"].waitForExistence(timeout: 150) {
                let ringStatus = ringApp.otherElements["watercolor-uitest-status"]
                _ = try waitForStudioAtRest(ringApp, statusElement: ringStatus, expectCleanRecovery: true)
                let ring = ringApp.descendants(matching: .any)["wc-ring"]
                if ring.waitForExistence(timeout: 5) {
                    settle(ring)
                    captureStep(ringApp, mode: mode, screen: "paint-ring")
                }
            }
            ringApp.terminate()
        }
    }


    private func makeApp(arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        app.launchArguments = arguments
        return app
    }

    private func captureStep(_ app: XCUIApplication, mode: String, screen: String) {
        stepIndex += 1
        let baseName = String(format: "%02d-%@-%@", stepIndex, mode, screen)

        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = baseName
        shot.lifetime = .keepAlways
        add(shot)

        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "\(baseName)-tree.txt"
        tree.lifetime = .keepAlways
        add(tree)
    }


    private func selectDrawTool(_ app: XCUIApplication, menuButton: XCUIElement, label: String) {
        XCTAssertTrue(waitUntilHittable(menuButton, timeout: 8), "Tool menu not reachable before selecting \(label)")
        menuButton.tap()
        let option = app.buttons[label].firstMatch
        if !option.waitForExistence(timeout: 6) {
            menuButton.tap()
            XCTAssertTrue(option.waitForExistence(timeout: 6), "Tool option \(label) did not appear")
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        option.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.45))
    }

    private func navigateBackOrReopenMore(_ app: XCUIApplication, more: XCUIElement, popover: XCUIElement) {
        let backBtn = popover.navigationBars.buttons.firstMatch
        if backBtn.exists && backBtn.isHittable {
            backBtn.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.35))
            if app.buttons["wc-more-item-feedback"].waitForExistence(timeout: 3) {
                return
            }
        }
        if popover.exists {
            dismissMorePopover(app, popover: popover)
        }
        more.tap()
        _ = popover.waitForExistence(timeout: 5)
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    }

    private func dismissMorePopover(_ app: XCUIApplication, popover: XCUIElement) {
        guard popover.exists else { return }
        let win = app.windows.firstMatch.frame
        let popFrame = popover.frame
        let tapOffset: CGVector
        if popFrame.minX > win.minX + 120 {
            tapOffset = CGVector(dx: (win.minX + 60) / max(win.width, 1), dy: 0.5)
        } else if popFrame.minY > win.minY + 180 {
            tapOffset = CGVector(dx: 0.25, dy: max(120, popFrame.minY * 0.52) / max(win.height, 1))
        } else {
            tapOffset = CGVector(dx: 0.12, dy: 0.25)
        }
        app.coordinate(withNormalizedOffset: tapOffset).tap()
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: popover)
        if XCTWaiter.wait(for: [gone], timeout: 4) != .completed && popover.exists {
            app.coordinate(withNormalizedOffset: tapOffset).tap()
            _ = XCTWaiter.wait(for: [gone], timeout: 4)
        }
    }

    private func dismissAngleSheet(_ app: XCUIApplication, sheet: XCUIElement) {
        let done = app.buttons["wc-angle-sheet-done"]
        if done.exists && done.isHittable {
            done.tap()
        } else {
            app.swipeDown(velocity: .fast)
        }
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: sheet)
        _ = XCTWaiter.wait(for: [gone], timeout: 4)
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }

    private func dismissWellsSheet(_ app: XCUIApplication, sheet: XCUIElement) {
        let close = app.buttons["wc-wells-close"]
        if close.exists && close.isHittable {
            close.tap()
        } else {
            app.swipeDown(velocity: .fast)
        }
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: sheet)
        if XCTWaiter.wait(for: [gone], timeout: 3) != .completed && sheet.exists {
            app.swipeDown(velocity: .fast)
            _ = XCTWaiter.wait(for: [gone], timeout: 3)
        }
        if sheet.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
            _ = XCTWaiter.wait(for: [gone], timeout: 3)
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }

    private func dismissToolSheet(_ app: XCUIApplication, sheet: XCUIElement) {
        let done = app.buttons["wc-tool-sheet-done"]
        if done.exists && done.isHittable {
            done.tap()
        } else {
            app.swipeDown(velocity: .fast)
        }
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: sheet)
        _ = XCTWaiter.wait(for: [gone], timeout: 4)
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }

    private func dismissLayers(_ app: XCUIApplication, sheet: XCUIElement, isPad: Bool) {
        let close = app.buttons["wc-layers-close"]
        if close.exists && close.isHittable {
            close.tap()
        } else if isPad {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.72)).tap()
        } else {
            app.swipeDown(velocity: .fast)
        }
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: sheet)
        if XCTWaiter.wait(for: [gone], timeout: 4) != .completed && sheet.exists {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.72)).tap()
            _ = XCTWaiter.wait(for: [gone], timeout: 4)
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
    }

    private func openAdvancedInExactValues(_ app: XCUIApplication, exact: XCUIElement) {
        let waterSlider = app.sliders["wc-exact-water"]
        if waterSlider.exists && waterSlider.isHittable { return }
        let disclosureBtn = app.buttons["wc-advanced-disclosure"].firstMatch
        let disclosureAny = app.descendants(matching: .any)["wc-advanced-disclosure"].firstMatch
        let target = disclosureBtn.exists ? disclosureBtn : disclosureAny
        if !(target.exists && target.isHittable) {
            scrollToHittable(target, in: exact, app: app, maxSwipes: 3, allowReverse: false)
        }
        if disclosureBtn.exists && disclosureBtn.isHittable {
            disclosureBtn.tap()
        } else if disclosureAny.exists && disclosureAny.isHittable {
            disclosureAny.tap()
        } else {
            let fallback = app.buttons["Advanced"].firstMatch
            if fallback.waitForExistence(timeout: 3) {
                fallback.tap()
            } else {
                app.staticTexts["Advanced"].firstMatch.tap()
            }
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.55))
    }

    private func sizeControl(_ app: XCUIApplication) -> XCUIElement {
        let button = app.buttons["wc-size"]
        return button.exists ? button : app.descendants(matching: .any)["wc-size"]
    }

    private func waitForMoreItem(_ app: XCUIApplication, _ identifier: String, timeout: TimeInterval = 5) -> XCUIElement {
        let popover = app.descendants(matching: .any)["wc-more-popover"]
        _ = popover.waitForExistence(timeout: timeout)
        let button = app.buttons[identifier]
        if button.exists && button.isHittable { return button }
        let cell = app.cells[identifier]
        if cell.exists && cell.isHittable { return cell }
        if button.waitForExistence(timeout: 0.8) && button.isHittable { return button }
        scrollToHittable(button, in: popover, app: app, maxSwipes: 5)
        if button.exists { return button }
        if cell.waitForExistence(timeout: 0.5) { return cell }
        return button
    }

    private func waitForDocumentOption(_ app: XCUIApplication, id: String, label: String) -> XCUIElement {
        let byId = app.buttons[id]
        if byId.waitForExistence(timeout: 5) { return byId }
        let byLabel = app.buttons.matching(NSPredicate(format: "label == %@", label)).firstMatch
        if byLabel.waitForExistence(timeout: 2) { return byLabel }
        let menuItem = app.menuItems[id]
        if menuItem.waitForExistence(timeout: 2) { return menuItem }
        return byId
    }

    private func nativeAlertButton(_ app: XCUIApplication, label: String, timeout: TimeInterval = 5) -> XCUIElement {
        let alert = app.alerts.firstMatch
        if alert.waitForExistence(timeout: timeout) {
            let button = alert.buttons[label].firstMatch
            if button.exists || button.waitForExistence(timeout: 1) { return button }
        }
        let sheet = app.sheets.firstMatch
        if sheet.exists {
            let button = sheet.buttons[label].firstMatch
            if button.exists { return button }
        }
        return app.buttons[label].firstMatch
    }

    private func scrollToHittable(
        _ element: XCUIElement,
        in container: XCUIElement,
        app: XCUIApplication,
        maxSwipes: Int = 6,
        allowReverse: Bool = true
    ) {
        func performScroll(up: Bool) {
            let window = app.windows.firstMatch.frame
            let containerFrame = container.exists ? container.frame : .zero
            let visible = containerFrame.intersection(window)
            if !visible.isNull && visible.width > 20 && visible.height > 40 {
                let dragX = visible.minX + min(12, visible.width * 0.05)
                let startY = visible.minY + visible.height * (up ? 0.78 : 0.38)
                let endY = visible.minY + visible.height * (up ? 0.30 : 0.68)
                let start = app.coordinate(withNormalizedOffset: .zero)
                    .withOffset(CGVector(dx: dragX, dy: startY))
                let end = app.coordinate(withNormalizedOffset: .zero)
                    .withOffset(CGVector(dx: dragX, dy: endY))
                start.press(forDuration: 0.05, thenDragTo: end)
                RunLoop.current.run(until: Date().addingTimeInterval(0.22))
                return
            }
            if container.exists && container.isHittable {
                if up { container.swipeUp() } else { container.swipeDown() }
                RunLoop.current.run(until: Date().addingTimeInterval(0.22))
            }
        }
        func comfortablyVisible() -> Bool {
            guard element.exists && element.isHittable else { return false }
            let frame = element.frame
            guard !frame.isNull && !frame.isEmpty else { return false }
            let safe = expectedSafeAreaFrame(in: app)
            let containerVisible = container.exists ? container.frame.intersection(safe) : safe
            if !containerVisible.isNull && containerVisible.height > 140 {
                return frame.minY >= safe.minY - 1 && frame.maxY <= min(safe.maxY + 1, containerVisible.maxY - 8)
            }
            return frame.minY >= safe.minY - 1 && frame.maxY <= safe.maxY + 1
        }
        for _ in 0..<maxSwipes {
            if comfortablyVisible() { return }
            performScroll(up: true)
        }
        if element.exists && element.isHittable && expectedSafeAreaFrame(in: app).insetBy(dx: -2, dy: -2).contains(element.frame) {
            return
        }
        guard allowReverse else { return }
        for _ in 0..<maxSwipes {
            if comfortablyVisible() { return }
            performScroll(up: false)
        }
    }

    private func expectedSafeAreaFrame(in app: XCUIApplication) -> CGRect {
        let win = app.windows.firstMatch.frame
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let isLandscape = win.width > win.height
        let topInset: CGFloat = isPad ? 24 : (isLandscape ? 0 : 44)
        let bottomInset: CGFloat = isPad ? 20 : (isLandscape ? 21 : 34)
        let sideInset: CGFloat = (!isPad && isLandscape) ? 44 : 0
        return CGRect(
            x: win.minX + sideInset,
            y: win.minY + topInset,
            width: max(0, win.width - sideInset * 2),
            height: max(0, win.height - topInset - bottomInset)
        )
    }

    private func assertInsideSafeArea(_ element: XCUIElement, in app: XCUIApplication, named name: String) {
        let safe = expectedSafeAreaFrame(in: app).insetBy(dx: -1.5, dy: -1.5)
        let frame = element.frame
        XCTAssertFalse(frame.isNull || frame.isEmpty, "\(name) has empty frame")
        XCTAssertTrue(
            safe.contains(frame),
            "\(name) \(frame) sits outside safe area \(safe) (window \(app.windows.firstMatch.frame))"
        )
    }

    private func assertPadFormSheetDetentIfNeeded(_ sheet: XCUIElement, isPad: Bool, named name: String, mode: String) {
        guard isPad else { return }
        let frame = sheet.frame
        XCTAssertGreaterThanOrEqual(
            frame.height,
            420,
            "iPad \(name) must open at full .large form detent (\(mode)), got \(frame)"
        )
    }

    private func dismissAppleKeyboardTipIfNeeded(in app: XCUIApplication) {
        let tipPredicate = NSPredicate(
            format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
            "sliding your finger", "Speed up your typing", "Slide to Type"
        )
        for target in [app, XCUIApplication(bundleIdentifier: "com.apple.springboard")] {
            let tipText = target.staticTexts.matching(tipPredicate).firstMatch
            guard tipText.exists else { continue }
            for label in ["Continue", "Dismiss", "OK", "Not Now", "Close"] {
                let button = target.buttons[label].firstMatch
                if button.exists && button.isHittable {
                    button.tap()
                    RunLoop.current.run(until: Date().addingTimeInterval(0.35))
                    return
                }
            }
        }
    }

    private func settle(_ element: XCUIElement, delay: TimeInterval = 0.4) {
        let before = element.frame
        RunLoop.current.run(until: Date().addingTimeInterval(delay))
        let after = element.frame
        if before.isEmpty || before.isNull ||
           abs(before.minX - after.minX) > 0.5 ||
           abs(before.minY - after.minY) > 0.5 ||
           abs(before.width - after.width) > 0.5 ||
           abs(before.height - after.height) > 0.5 {
            RunLoop.current.run(until: Date().addingTimeInterval(delay))
        }
    }

    private func waitUntilEnabled(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isEnabled { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return false
    }

    private func waitUntilHittable(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isHittable { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        return false
    }

    private func nativeStatus(_ app: XCUIApplication) -> String {
        let status = app.staticTexts["wc-native-status"]
        return status.exists ? status.label : "no status"
    }

    @discardableResult
    private func waitForStudioAtRest(
        _ app: XCUIApplication,
        statusElement: XCUIElement,
        expectCleanRecovery: Bool
    ) throws -> [String: Any] {
        let ready = try waitForBridgeStatus(in: statusElement, timeout: 60) { status in
            (status["readyState"] as? String) == "complete" &&
            (status["nativeChrome"] as? String) == "native" &&
            (status["drawOpen"] as? Bool) == true &&
            (status["hasCanvas"] as? Bool) == true &&
            (status["webgpuChecked"] as? Bool) == true
        }
        let hasWebGPU = (ready["webgpuAdapter"] as? Bool) == true
        if !hasWebGPU {
            let waitStart = Date()
            _ = try waitForBridgeStatus(in: statusElement, timeout: 15) { status in
                let notice = (status["noticeMessage"] as? String) ?? ""
                let seq = (status["nativeNoticeSeq"] as? NSNumber)?.intValue ?? 0
                if seq >= 1 && notice.isEmpty { return true }
                return Date().timeIntervalSince(waitStart) >= 6.5 && notice.isEmpty
            }
            let noticeLine = app.descendants(matching: .any)["wc-notice-line"]
            if noticeLine.exists {
                let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: noticeLine)
                _ = XCTWaiter.wait(for: [gone], timeout: 5)
            }
        }
        let settled = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            let notice = (status["noticeMessage"] as? String) ?? ""
            if !notice.isEmpty { return false }
            if expectCleanRecovery && !((status["recoveryMessage"] as? String) ?? "").isEmpty { return false }
            return (status["readyState"] as? String) == "complete"
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))
        return settled
    }

    private func waitForBridgeStatus(
        in element: XCUIElement,
        timeout: TimeInterval,
        predicate: ([String: Any]) -> Bool
    ) throws -> [String: Any] {
        let deadline = Date().addingTimeInterval(timeout)
        var lastParsed: [String: Any] = [:]
        while Date() < deadline {
            if element.exists,
               let raw = element.value as? String,
               let data = raw.data(using: .utf8),
               let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                lastParsed = dict
                if predicate(dict) {
                    return dict
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        XCTFail("Timed out waiting for Watercolor bridge state; last state: \(lastParsed)")
        return lastParsed
    }
}
