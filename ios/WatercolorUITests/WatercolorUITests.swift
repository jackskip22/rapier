// SPDX-License-Identifier: AGPL-3.0-only
import Foundation
import XCTest

@MainActor
final class WatercolorUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
        }
    }

    func testOpenPaintStrokeSaveShareAndRelaunch() throws {

        let deviceKind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"

        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-UITestAutoSave", "-UITestCleanState"]
        app.launch()

        let statusElement = app.otherElements["watercolor-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 60), "Watercolor host view did not mount")

        let readyStatus = try waitForBridgeStatus(in: statusElement, timeout: 60) { status in
            (status["readyState"] as? String) == "complete" &&
            (status["platformId"] as? String) == "ios" &&
            (status["app"] as? String) == "watercolor" &&
            (status["carriedFeaturesAvailable"] as? Bool) == true &&
            (status["webgpuChecked"] as? Bool) == true
        }

        XCTAssertEqual(readyStatus["isSecureContext"] as? Bool, true, "Loopback origin must be a W3C Secure Context")
        XCTAssertEqual(readyStatus["watercolorClass"] as? Bool, true, "Page must carry html.rapier-watercolor-app")
        XCTAssertEqual(readyStatus["carriedFeaturesAvailable"] as? Bool, true, "Carried features must be available immediately")

        let colorButton = app.buttons["wc-color"]
        XCTAssertTrue(colorButton.waitForExistence(timeout: 60), "The native studio bar did not appear: \(nativeStatus(app))")
        let chromeStatus = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            (status["nativeChrome"] as? String) == "native"
        }
        XCTAssertEqual(chromeStatus["pageToolbarVisible"] as? Bool, false, "The page's toolbar shows under the studio")
        XCTAssertEqual(chromeStatus["hintText"] as? String, "", "The native paper carries a page instruction")
        for identifier in ["wc-tool-menu", "wc-layers", "wc-brush", "wc-size", "wc-undo", "wc-redo", "wc-set", "wc-more", "wc-document"] {
            let control = identifier == "wc-size" ? sizeControl(app) : app.buttons[identifier]
            XCTAssertTrue(control.exists, "The studio is missing \(identifier): \(nativeStatus(app))")
        }
        let set = app.buttons["wc-set"]
        XCTAssertEqual(set.label, "Set")
        XCTAssertTrue(set.isHittable, "Set is not reachable on the studio bar")
        let registryAttachment = XCTAttachment(string: nativeStatus(app))
        registryAttachment.name = "\(deviceKind)-00-registry.txt"
        registryAttachment.lifetime = .keepAlways
        add(registryAttachment)

        let webgpuAvailable = (readyStatus["webgpuAvailable"] as? Bool) ?? false
        let webgpuAdapter = (readyStatus["webgpuAdapter"] as? Bool) ?? false
        let webgpuError = (readyStatus["webgpuError"] as? String) ?? ""
        let webgpuReport = """
        device=\(deviceKind)
        navigator.gpu=\(webgpuAvailable)
        adapter=\(webgpuAdapter)
        fallback=\(webgpuAdapter ? "none (hardware/Metal WebGPU active)" : (webgpuError.isEmpty ? "water_webgpu_unavailable" : webgpuError))
        """
        let webgpuAttachment = XCTAttachment(string: webgpuReport)
        webgpuAttachment.name = "\(deviceKind)-00-webgpu-status.txt"
        webgpuAttachment.lifetime = .keepAlways
        add(webgpuAttachment)

        _ = try waitForStudioAtRest(app, named: "\(deviceKind)-00-open-rest")
        XCUIDevice.shared.orientation = .portrait
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: false)
        XCUIDevice.shared.orientation = .landscapeLeft
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: true)
        saveScreenshot(named: "\(deviceKind)-00-paper-landscape")
        XCUIDevice.shared.orientation = .portrait
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: false)
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCUIDevice.shared.orientation = .landscapeLeft
            try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: true)
        }
        saveScreenshot(named: "\(deviceKind)-01-open-free")

        let canvasStart = app.coordinate(withNormalizedOffset: CGVector(dx: 0.32, dy: 0.48))
        let canvasMid = app.coordinate(withNormalizedOffset: CGVector(dx: 0.54, dy: 0.42))
        let canvasEnd = app.coordinate(withNormalizedOffset: CGVector(dx: 0.68, dy: 0.55))
        canvasStart.press(forDuration: 0.08, thenDragTo: canvasMid)
        canvasMid.press(forDuration: 0.05, thenDragTo: canvasEnd)

        app.buttons["uitest-probe-pen"].tap()
        let strokeStatus = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            let types = status["pointerTypes"] as? [String: Any]
            return types?["pen"] != nil
        }
        let penSample = try XCTUnwrap(strokeStatus["penSample"] as? [String: Any], "Apple Pencil PointerEvent did not reach page")
        XCTAssertGreaterThan((penSample["pressure"] as? Double) ?? 0, 0.5)
        let tiltX = (penSample["tiltX"] as? Double) ?? 0, tiltY = (penSample["tiltY"] as? Double) ?? 0
        let altitude = (penSample["altitudeAngle"] as? Double) ?? 0, azimuth = (penSample["azimuthAngle"] as? Double) ?? 0
        let tiltForm = abs(tiltX - 22) <= 1 && abs(tiltY + 16) <= 1
        let angleForm = abs(altitude - 1.1104) <= 0.02 && abs(azimuth - 5.6657) <= 0.02
        XCTAssertTrue(tiltForm || angleForm, "Apple Pencil tilt did not reach the page: \(penSample)")
        let twist = (penSample["twist"] as? NSNumber)?.intValue ?? 0
        XCTAssertEqual(twist, 30, "Apple Pencil Pro barrel-roll twist did not reach the page: \(penSample)")
        saveScreenshot(named: "\(deviceKind)-02-after-stroke")

        let undo = app.buttons["wc-undo"]
        let redo = app.buttons["wc-redo"]
        if webgpuAdapter {
            XCTAssertTrue(waitUntilEnabled(undo, timeout: 10), "Undo stayed off after a stroke: \(nativeStatus(app))")
            undo.tap()
            XCTAssertTrue(waitUntilEnabled(redo, timeout: 10), "Redo stayed off after Undo: \(nativeStatus(app))")
            redo.tap()
        } else {
            XCTAssertTrue(undo.waitForExistence(timeout: 5), "No Undo on the studio's bar: \(nativeStatus(app))")
            XCTAssertFalse(undo.isEnabled, "Undo is on with nothing painted: \(nativeStatus(app))")
        }

        colorButton.tap()
        let greyed = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND value == %@", "native-option-pigment-", "Rapier exclusive"
        )).firstMatch
        if !greyed.waitForExistence(timeout: 5) {
            app.descendants(matching: .any)["wc-tray"].swipeLeft()
        }
        XCTAssertTrue(greyed.waitForExistence(timeout: 5), "No greyed pigment in the swatches: \(nativeStatus(app))")
        let greyedPigmentId = greyed.identifier
        if !greyedPigmentId.isEmpty {
            app.buttons[greyedPigmentId].firstMatch.tap()
        } else {
            greyed.tap()
        }
        let quietLine = app.staticTexts["wc-more-in-rapier"]
        XCTAssertTrue(quietLine.waitForExistence(timeout: 5), "A greyed pigment did not show the quiet line")
        XCTAssertEqual(quietLine.label, "Rapier exclusive")
        XCTAssertFalse(app.descendants(matching: .any)["native-pro-sheet"].exists, "Nothing is sold here: no purchase sheet")
        saveScreenshot(named: "\(deviceKind)-03-greyed-pigment-line")
        colorButton.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))
        saveScreenshot(named: "\(deviceKind)-04-studio-at-rest")

        if UIDevice.current.userInterfaceIdiom == .pad {
            XCUIDevice.shared.orientation = .portrait
            RunLoop.current.run(until: Date().addingTimeInterval(0.6))
        }
        saveScreenshot(named: "\(deviceKind)-05-portrait")

        app.buttons["uitest-save-painting"].tap()
        let savedStatus = try waitForBridgeStatus(in: statusElement, timeout: 15) { status in
            (status["lastSaveStatus"] as? String) == "confirmed"
        }
        XCTAssertEqual(savedStatus["lastSaveVerified"] as? Bool, true)

        app.buttons["uitest-share-painting"].tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10) { status in
            (status["lastShareDone"] as? Bool) == true
        }
        RunLoop.current.run(until: Date().addingTimeInterval(1.2))
        saveScreenshot(named: "\(deviceKind)-06-share-sheet")

        app.terminate()
        let relaunched = XCUIApplication()
        relaunched.launchArguments = ["-UITestMode", "-UITestAutoSave", "-UITestCleanState"]
        relaunched.launch()

        let relaunchedStatusElement = relaunched.otherElements["watercolor-uitest-status"]
        XCTAssertTrue(relaunchedStatusElement.waitForExistence(timeout: 60))
        let reopenedStatus = try waitForBridgeStatus(in: relaunchedStatusElement, timeout: 60) { status in
            (status["readyState"] as? String) == "complete" &&
            (status["carriedFeaturesAvailable"] as? Bool) == true
        }
        XCTAssertEqual(reopenedStatus["carriedFeaturesAvailable"] as? Bool, true)
        XCTAssertTrue(relaunched.buttons["wc-color"].waitForExistence(timeout: 60))
        _ = try waitForStudioAtRest(relaunched, named: "\(deviceKind)-07-reopened-rest")
        relaunched.buttons["uitest-save-painting"].tap()
        let reopenedSave = try waitForBridgeStatus(in: relaunchedStatusElement, timeout: 15) { status in
            (status["lastSaveStatus"] as? String) == "confirmed"
        }
        XCTAssertEqual(reopenedSave["lastSaveVerified"] as? Bool, true)
        saveScreenshot(named: "\(deviceKind)-07-reopened-session")
    }

    func testTranslatedControlsCollapsedAdvancedAndGestures() throws {
        executionTimeAllowance = 720
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"

        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-UITestAutoSave", "-WatercolorSwitchNativeInterface", "-UITestCleanState"]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        defer { app.terminate() }

        let colorButton = app.buttons["wc-color"]
        XCTAssertTrue(colorButton.waitForExistence(timeout: 120), "Studio bar did not appear: \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-translated-ready")
        let statusElement = app.otherElements["watercolor-uitest-status"]
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: false)
        let barFrames = studioBarFrames(in: app)
        let barTop = try XCTUnwrap(barFrames.values.map(\.minY).min())

        let sizePill = sizeControl(app)
        XCTAssertTrue(sizePill.waitForExistence(timeout: 5))
        let pillStart = sizePill.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.6))
        let pillEnd = sizePill.coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.3))
        pillStart.press(forDuration: 0.06, thenDragTo: pillEnd)

        sizePill.tap()
        let exact = app.descendants(matching: .any)["wc-exact"]
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Exact values sheet did not open")
        XCTAssertTrue(app.sliders["wc-exact-size"].exists)
        XCTAssertTrue(app.buttons["wc-strength-tea"].exists, "Tea preset missing up front")
        XCTAssertTrue(app.buttons["wc-strength-milk"].exists, "Milk preset missing up front")
        XCTAssertTrue(app.buttons["wc-strength-cream"].exists, "Cream preset missing up front")
        XCTAssertTrue(app.buttons["wc-strength-butter"].exists, "Butter preset missing up front")
        XCTAssertTrue(app.descendants(matching: .any)["wc-angle-dial"].exists, "Circular brush angle dial missing")
        XCTAssertTrue(app.descendants(matching: .any)["wc-angle-mode"].exists, "Held/Follow angle switch missing")
        app.buttons["wc-strength-tea"].tap()

        XCTAssertFalse(isElementVisible(app.sliders["wc-exact-water"]), "Water slider should start collapsed in Advanced")
        XCTAssertFalse(isElementVisible(app.sliders["wc-exact-load"]), "Paint load slider should start collapsed in Advanced")
        XCTAssertFalse(isElementVisible(app.sliders["wc-exact-flow"]), "Advanced sliders should start collapsed")
        nativeShot("\(kind)-translated-01-exact-closed")

        try openAdvancedInExactValues(app, exact: exact)
        let waterSlider = app.sliders["wc-exact-water"]
        XCTAssertTrue(waterSlider.waitForExistence(timeout: 5), "Water slider did not open in Advanced")
        XCTAssertTrue(waitUntilHittable(waterSlider, timeout: 3), "Water slider should be visible above the fold after opening Advanced")
        XCTAssertEqual(waterSlider.label, "Water", "Advanced water slider must read Water")
        XCTAssertTrue(exact.staticTexts["Water"].exists, "Main Water presets heading must remain Water")
        XCTAssertTrue(exact.staticTexts["Water"].exists, "Advanced Water heading missing")
        let flowSlider = app.sliders["wc-exact-flow"]
        scrollToHittable(flowSlider, in: exact, app: app, allowReverse: false)
        XCTAssertTrue(flowSlider.waitForExistence(timeout: 5), "Flow slider did not open in Advanced")
        let dryWash = app.buttons["wc-adv-dry-wash"]
        scrollToHittable(dryWash, in: exact, app: app, allowReverse: false)
        XCTAssertTrue(dryWash.exists)
        XCTAssertTrue(app.switches["wc-adv-values"].exists)
        XCTAssertTrue(app.switches["wc-adv-mix"].exists)
        nativeShot("\(kind)-translated-02-exact-advanced-open")

        let findMixBtn = app.buttons["wc-adv-find-mix"]
        scrollToHittable(findMixBtn, in: exact, app: app, allowReverse: false)
        XCTAssertTrue(findMixBtn.waitForExistence(timeout: 5), "Find mix button did not appear in Advanced")
        assertInsideSafeArea(findMixBtn, in: app, named: "wc-adv-find-mix")
        findMixBtn.tap()
        let findMixSheet = app.descendants(matching: .any)["wc-find-mix-sheet"]
        XCTAssertTrue(findMixSheet.waitForExistence(timeout: 5), "Find mix sheet did not open")
        XCTAssertFalse(app.keyboards.firstMatch.exists, "Find mix must not raise keyboard")
        let findMixDropper = app.buttons["wc-find-mix-dropper"]
        if findMixDropper.waitForExistence(timeout: 3) {
            assertInsideSafeArea(findMixDropper, in: app, named: "wc-find-mix-dropper")
        }
        nativeShot("\(kind)-translated-03-find-mix")
        let useMix = app.buttons["wc-find-mix-use"]
        if useMix.waitForExistence(timeout: 3) && useMix.isEnabled {
            assertInsideSafeArea(useMix, in: app, named: "wc-find-mix-use")
            useMix.tap()
        } else {
            app.buttons["wc-find-mix-close"].tap()
        }

        sizePill.tap()
        XCTAssertTrue(exact.waitForExistence(timeout: 5))
        try openAdvancedInExactValues(app, exact: exact)
        let palettesBtn = app.buttons["wc-adv-palettes"]
        scrollToHittable(palettesBtn, in: exact, app: app, allowReverse: false)
        XCTAssertTrue(palettesBtn.waitForExistence(timeout: 5), "Palettes button did not appear in Advanced")
        palettesBtn.tap()
        let palettesSheet = app.descendants(matching: .any)["wc-palettes-sheet"]
        XCTAssertTrue(palettesSheet.waitForExistence(timeout: 5), "Palettes sheet did not open")
        let paletteNameField = app.textFields["wc-palette-name-field"]
        XCTAssertTrue(paletteNameField.waitForExistence(timeout: 5), "Palette name field missing in Palettes Form")
        let fullPaletteName = "Evening Harbor Study Palette"
        paletteNameField.tap()
        dismissAppleKeyboardTipIfNeeded(in: app, checkSpringBoard: true)
        paletteNameField.typeText(fullPaletteName + "\n")
        let newPaletteBtn = app.buttons["wc-palette-new"]
        scrollToHittable(newPaletteBtn, in: palettesSheet, app: app)
        XCTAssertTrue(newPaletteBtn.waitForExistence(timeout: 5))
        newPaletteBtn.tap()
        let savedPaletteRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@", "wc-palette-tab-", fullPaletteName)).firstMatch
        XCTAssertTrue(savedPaletteRow.waitForExistence(timeout: 5), "Full palette name row missing in Palettes Form")

        let pigmentNameField = app.textFields["wc-palette-keep-field"]
        scrollToHittable(pigmentNameField, in: palettesSheet, app: app)
        XCTAssertTrue(pigmentNameField.waitForExistence(timeout: 5), "Pigment name field missing in Palettes Form")
        let fullPigmentName = "Deep Evening Harbor Wash Mix"
        pigmentNameField.tap()
        dismissAppleKeyboardTipIfNeeded(in: app, checkSpringBoard: true)
        pigmentNameField.typeText(fullPigmentName + "\n")
        let keepPigmentBtn = app.buttons["wc-palette-keep"]
        scrollToHittable(keepPigmentBtn, in: palettesSheet, app: app)
        XCTAssertTrue(keepPigmentBtn.waitForExistence(timeout: 5), "Keep pigment button missing in Palettes Form")
        keepPigmentBtn.tap()

        let savedEntryRow = app.buttons.matching(NSPredicate(format: "identifier BEGINSWITH %@ AND label == %@", "wc-palette-entry-", fullPigmentName)).firstMatch
        scrollToHittable(savedEntryRow, in: palettesSheet, app: app)
        XCTAssertTrue(savedEntryRow.waitForExistence(timeout: 5), "Full pigment name row missing in Palettes Form")
        let savedEntryId = String(savedEntryRow.identifier.dropFirst("wc-palette-entry-".count))
        let entryDeleteBtn = app.buttons["wc-palette-entry-delete-" + savedEntryId]
        XCTAssertTrue(entryDeleteBtn.exists && entryDeleteBtn.isHittable, "Destructive entry Delete button missing in Palettes Form")
        nativeShot("\(kind)-translated-04-palettes")

        entryDeleteBtn.tap()
        let removedExpectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: savedEntryRow)
        XCTAssertEqual(XCTWaiter().wait(for: [removedExpectation], timeout: 5), .completed, "Entry Delete did not remove saved pigment")

        let deletePaletteBtn = app.buttons["wc-palette-delete"]
        scrollToHittable(deletePaletteBtn, in: palettesSheet, app: app)
        XCTAssertTrue(deletePaletteBtn.waitForExistence(timeout: 5) && deletePaletteBtn.isHittable, "Destructive Delete palette row missing in Palettes Form")
        deletePaletteBtn.tap()
        let paletteRemovedExpectation = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: savedPaletteRow)
        XCTAssertEqual(XCTWaiter().wait(for: [paletteRemovedExpectation], timeout: 5), .completed, "Delete palette did not remove saved palette")
        app.buttons["wc-palettes-close"].tap()

        sizePill.tap()
        XCTAssertTrue(exact.waitForExistence(timeout: 5))
        try openAdvancedInExactValues(app, exact: exact)
        let zoomIn = app.buttons["wc-adv-zoom-in"]
        scrollToHittable(zoomIn, in: exact, app: app, allowReverse: false)
        if zoomIn.exists && zoomIn.isHittable {
            zoomIn.tap()
            let zoomFit = app.buttons["wc-adv-zoom-fit"]
            if zoomFit.exists && zoomFit.isHittable { zoomFit.tap() }
        }
        let resizeBtn = app.buttons["wc-adv-resize"]
        scrollToHittable(resizeBtn, in: exact, app: app, maxSwipes: 8, allowReverse: false)
        XCTAssertTrue(resizeBtn.waitForExistence(timeout: 5), "Resize button did not appear in Advanced")
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
        resizeBtn.tap()
        let resizeBar = app.descendants(matching: .any)["wc-resize-bar"]
        XCTAssertTrue(resizeBar.waitForExistence(timeout: 5), "Native resize bar did not appear")
        let resizeBarFrame = resizeBar.frame
        XCTAssertLessThan(resizeBarFrame.maxY, barTop, "Resize bar must stay clear of bottom studio bar")
        let preset16x9 = app.buttons["wc-resize-preset-16:9"]
        if preset16x9.waitForExistence(timeout: 3) { preset16x9.tap() }
        nativeShot("\(kind)-translated-05-resize-frame")
        app.buttons["wc-resize-cancel"].tap()

        let more = app.buttons["wc-more"]
        more.tap()
        let paperItem = waitForMoreItem(app, "wc-more-item-paper", timeout: 5)
        XCTAssertTrue(paperItem.exists)
        paperItem.tap()
        let paperChoices = app.descendants(matching: .any)["wc-more-choices-paper"]
        XCTAssertTrue(paperChoices.waitForExistence(timeout: 5), "Paper choice list did not appear in More")
        let ragOption = app.buttons["wc-more-option-paper-handmade-rag"]
        scrollToHittable(ragOption, in: paperChoices, app: app, maxSwipes: 10, allowReverse: false)
        if !(ragOption.exists && ragOption.isHittable) {
            let dump = XCTAttachment(string: app.debugDescription)
            dump.name = "\(kind)-paper-list-debug.txt"
            dump.lifetime = .keepAlways
            add(dump)
        }
        XCTAssertTrue(ragOption.waitForExistence(timeout: 5), "Handmade Rag paper missing from Paper list")
        XCTAssertTrue(ragOption.isHittable, "Handmade Rag paper is not reachable in Paper list")
        ragOption.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        nativeShot("\(kind)-translated-06-pro-paper")

        more.tap()
        let sampleItem = app.buttons["wc-more-item-sample"]
        XCTAssertTrue(sampleItem.waitForExistence(timeout: 5))
        sampleItem.tap()
        let sampleBanner = app.descendants(matching: .any)["wc-sample-banner"]
        XCTAssertTrue(sampleBanner.waitForExistence(timeout: 5), "Pick color banner did not appear")
        let sampleBannerFrame = sampleBanner.frame
        XCTAssertLessThan(sampleBannerFrame.maxY, barTop)
        nativeShot("\(kind)-translated-07-pick-color")
        app.buttons["wc-sample-cancel"].tap()

        more.tap()
        let toolItem = waitForMoreItem(app, "wc-more-item-tool", timeout: 5)
        XCTAssertTrue(toolItem.exists)
        toolItem.tap()
        let toolChoices = app.descendants(matching: .any)["wc-more-choices-tool"]
        XCTAssertTrue(toolChoices.waitForExistence(timeout: 5), "Tool choice list did not appear in More")
        let traceOption = app.buttons["wc-more-option-tool-trace"]
        scrollToHittable(traceOption, in: toolChoices, app: app, maxSwipes: 4, allowReverse: false)
        XCTAssertTrue(traceOption.waitForExistence(timeout: 5), "Trace tool missing")
        let textOption = app.buttons["wc-more-option-tool-text"]
        scrollToHittable(textOption, in: toolChoices, app: app, maxSwipes: 6, allowReverse: false)
        XCTAssertTrue(textOption.waitForExistence(timeout: 5), "Text tool missing")
        let beforeBrushText = try attachStudioStatus(app, named: "\(kind)-brush-text-before.json")
        textOption.tap()

        let textSheet = app.descendants(matching: .any)["wc-brush-text-sheet"]
        let textOpened = textSheet.waitForExistence(timeout: 5)
        let textKb = app.keyboards.firstMatch.waitForExistence(timeout: 1)
        let textStatus = try attachStudioStatus(app, named: "\(kind)-brush-text-open.json")
        XCTAssertTrue(textOpened, "Brush text sheet did not open")
        try assertNoKeyboard(since: beforeBrushText, status: textStatus, keyboardAppeared: textKb, context: "Brush text opening")
        if UIDevice.current.userInterfaceIdiom == .pad {
            XCTAssertGreaterThanOrEqual(textSheet.frame.height, 420, "iPad Brush text form sheet must use .large form detent, got \(textSheet.frame)")
        }

        let wordsField = app.textFields["wc-brush-text-words"]
        XCTAssertTrue(wordsField.waitForExistence(timeout: 5))
        wordsField.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Tapping Words field did not open keyboard")
        dismissAppleKeyboardTipIfNeeded(in: app, checkSpringBoard: true)
        wordsField.typeText("Tide")
        let placeBtn = app.buttons["wc-brush-text-place"]
        XCTAssertTrue(waitUntilEnabled(placeBtn, timeout: 5))
        if !placeBtn.isHittable {
            scrollToHittable(placeBtn, in: textSheet, app: app, maxSwipes: 2, allowReverse: false)
        }
        placeBtn.tap()

        let textBanner = app.descendants(matching: .any)["wc-brush-text-banner"]
        XCTAssertTrue(textBanner.waitForExistence(timeout: 5), "Brush text banner did not appear")
        nativeShot("\(kind)-translated-08-brush-text")
        app.buttons["wc-brush-text-done"].tap()

        let brushBtn = app.buttons["wc-brush"]
        brushBtn.tap()
        let greyedBrush = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND value == %@", "native-option-brush-", "Rapier exclusive"
        )).firstMatch
        let brushTray = app.descendants(matching: .any)["wc-brushes"]
        for _ in 0..<3 {
            if greyedBrush.exists && greyedBrush.isHittable { break }
            brushTray.swipeLeft()
        }
        XCTAssertTrue(greyedBrush.waitForExistence(timeout: 5), "No greyed brush found in brush tray")
        let greyedBrushId = greyedBrush.identifier
        if !greyedBrushId.isEmpty {
            app.buttons[greyedBrushId].firstMatch.tap()
        } else {
            greyedBrush.tap()
        }
        XCTAssertTrue(app.staticTexts["wc-more-in-rapier"].waitForExistence(timeout: 5))
        brushBtn.tap()

        app.pinch(withScale: 1.3, velocity: 1.0)
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))
        nativeShot("\(kind)-translated-09-pinch-zoom")

        if kind == "ipad" {
            let wellsToggle = app.buttons["wc-wells-toggle"]
            if wellsToggle.waitForExistence(timeout: 3) { wellsToggle.tap() }
        } else {
            more.tap()
            let wellsItem = app.buttons["wc-more-item-wells"]
            XCTAssertTrue(wellsItem.waitForExistence(timeout: 5))
            wellsItem.tap()
        }
        let well0 = app.buttons["wc-well-0"]
        XCTAssertTrue(well0.waitForExistence(timeout: 5))
        well0.press(forDuration: 0.9)
        let addBrushColor = app.buttons["Add Brush Color"]
        if addBrushColor.waitForExistence(timeout: 5) {
            nativeShot("\(kind)-translated-10-well-longpress")
            addBrushColor.tap()
        }
        if kind == "iphone" {
            app.swipeDown(velocity: .fast)
            sleep(1)
            if app.descendants(matching: .any)["wc-wells-sheet"].exists {
                app.swipeDown(velocity: .fast)
                sleep(1)
            }
            if app.descendants(matching: .any)["wc-wells-sheet"].exists {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.12)).tap()
                sleep(1)
            }
        }

        let docMenu = app.buttons["wc-document"]
        XCTAssertTrue(docMenu.waitForExistence(timeout: 5))
        docMenu.tap()
        let timelapseById = app.buttons["wc-doc-option-timelapse"]
        let timelapseBtn = timelapseById.waitForExistence(timeout: 5) ? timelapseById : app.menuItems["wc-doc-option-timelapse"]
        XCTAssertTrue(timelapseBtn.waitForExistence(timeout: 3), "Time-lapse missing in Document menu")
        timelapseBtn.tap()
        let timelapseSheet = app.descendants(matching: .any)["wc-timelapse-sheet"]
        XCTAssertTrue(timelapseSheet.waitForExistence(timeout: 5), "Time-lapse sheet did not open")
        XCTAssertTrue(app.buttons["wc-timelapse-make"].exists)
        XCTAssertTrue(app.buttons["wc-timelapse-play"].exists)
        nativeShot("\(kind)-translated-11-timelapse-sheet")
        app.buttons["wc-timelapse-close"].tap()
    }


    func testClearAsksFirstAndShowsClearQuestion() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-WatercolorSwitchNativeInterface", "-UITestCleanState"]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        defer { app.terminate() }

        let more = app.buttons["wc-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 150), "The native More control did not appear: \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-clear-ready")
        let statusElement = app.otherElements["watercolor-uitest-status"]

        let seedBtn = app.buttons["uitest-seed-painting"]
        XCTAssertTrue(seedBtn.waitForExistence(timeout: 5), "Missing uitest-seed-painting button")
        seedBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 15, failureName: "\(kind)-clear-seed") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }

        let barFrames = studioBarFrames(in: app)
        let beforeMore = try attachStudioStatus(app, named: "\(kind)-clear-more-before.json")
        more.tap()
        try assertMoreHasNoKeyboard(app, since: beforeMore, barFrames: barFrames, named: "\(kind)-clear-more")

        let clearItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(clearItem.exists, "Clear item missing in More")
        XCTAssertTrue(clearItem.isHittable, "Clear item is unreachable in More")
        let beforeConfirm = try attachStudioStatus(app, named: "\(kind)-clear-question-before.json")
        clearItem.tap()

        let askedStatus = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-clear-question-open") { status in
            (status["confirmOpen"] as? Bool) == true
        }
        XCTAssertEqual(askedStatus["confirmNative"] as? Bool, true, "Clear must use a native confirmation dialog, not a web popup")
        XCTAssertEqual(askedStatus["confirmWebOpen"] as? Bool, false, "Web HTML confirm popup must stay closed under native chrome")
        XCTAssertEqual(askedStatus["confirmTitle"] as? String, "Clear the painting?")
        XCTAssertEqual(askedStatus["confirmMessage"] as? String, "Undo brings it back.")
        let firstConfirmClearBtn = nativeAlertButton(app, label: "Clear", timeout: 5)
        waitForElementSettled(firstConfirmClearBtn, timeout: 5)
        let keyboardAppeared = app.keyboards.firstMatch.waitForExistence(timeout: 1)
        nativeShot("\(kind)-clear-question")
        let confirmFocus = try attachStudioStatus(app, named: "\(kind)-clear-question.json")
        try assertNoKeyboard(since: beforeConfirm, status: confirmFocus,
                             keyboardAppeared: keyboardAppeared, context: "Clear confirmation")

        let cancelBtn = nativeAlertButton(app, label: "Cancel", timeout: 3)
        if cancelBtn.exists && cancelBtn.isHittable {
            cancelBtn.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.25)).tap()
        }
        let afterCancel = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-clear-cancel") { status in
            (status["confirmOpen"] as? Bool) == false
        }
        XCTAssertEqual((afterCancel["shapesCount"] as? NSNumber)?.intValue, 1, "Cancel on Clear changed the painting")

        more.tap()
        let clearAgainItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(clearAgainItem.exists && clearAgainItem.isHittable)
        clearAgainItem.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-clear-question-again") { status in
            (status["confirmOpen"] as? Bool) == true && (status["confirmNative"] as? Bool) == true
        }
        XCTAssertFalse(app.webViews.buttons["Clear"].firstMatch.exists || app.webViews.buttons["clear"].firstMatch.exists,
                       "Clear must be a native destructive button, never a web button")
        let confirmClearBtn = nativeAlertButton(app, label: "Clear", timeout: 5)
        XCTAssertTrue(confirmClearBtn.waitForExistence(timeout: 5), "Native Clear confirm button missing")
        confirmClearBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-clear-accepted") { status in
            (status["confirmOpen"] as? Bool) == false &&
            ((status["shapesCount"] as? NSNumber)?.intValue ?? -1) == 0
        }

        let undo = app.buttons["wc-undo"]
        XCTAssertTrue(waitUntilEnabled(undo, timeout: 10), "Undo stayed off after Clear")
        undo.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-clear-undone") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }
    }

    private func sizeControl(_ app: XCUIApplication) -> XCUIElement {
        let button = app.buttons["wc-size"]
        return button.exists ? button : app.descendants(matching: .any)["wc-size"]
    }

    private func waitForMoreItem(_ app: XCUIApplication, _ identifier: String, timeout: TimeInterval = 5) -> XCUIElement {
        let popover = app.descendants(matching: .any)["wc-more-popover"]
        _ = popover.waitForExistence(timeout: timeout)
        let button = app.buttons[identifier]
        if button.exists && button.isHittable {
            return button
        }
        let cell = app.cells[identifier]
        if cell.exists && cell.isHittable {
            return cell
        }
        if button.waitForExistence(timeout: 0.8) && button.isHittable {
            return button
        }
        scrollToHittable(button, in: popover, app: app, maxSwipes: 5)
        if button.exists {
            return button
        }
        if cell.waitForExistence(timeout: 0.5) {
            return cell
        }
        return button
    }

    private func nativeAlertButton(_ app: XCUIApplication, label: String, timeout: TimeInterval = 5) -> XCUIElement {
        let alert = app.alerts.firstMatch
        if alert.waitForExistence(timeout: timeout) {
            let button = alert.buttons[label].firstMatch
            if button.exists || button.waitForExistence(timeout: 1) {
                return button
            }
        }
        let sheet = app.sheets.firstMatch
        if sheet.exists {
            let button = sheet.buttons[label].firstMatch
            if button.exists {
                return button
            }
        }
        return app.buttons[label].firstMatch
    }

    private func openAdvancedInExactValues(_ app: XCUIApplication, exact: XCUIElement) throws {
        let waterSlider = app.sliders["wc-exact-water"]
        if waterSlider.exists && waterSlider.isHittable { return }
        let disclosureButton = app.buttons["wc-advanced-disclosure"].firstMatch
        let disclosureAny = app.descendants(matching: .any)["wc-advanced-disclosure"].firstMatch
        let target = disclosureButton.exists ? disclosureButton : disclosureAny
        if !(target.exists && target.isHittable) {
            scrollToHittable(target, in: exact, app: app, maxSwipes: 3, allowReverse: false)
        }
        if disclosureButton.exists && disclosureButton.isHittable {
            disclosureButton.tap()
        } else if disclosureAny.exists && disclosureAny.isHittable {
            disclosureAny.tap()
        } else {
            let button = app.buttons["Advanced"].firstMatch
            if button.waitForExistence(timeout: 3) {
                button.tap()
            } else {
                app.staticTexts["Advanced"].firstMatch.tap()
            }
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))
    }

    private func scrollToHittable(
        _ element: XCUIElement,
        in container: XCUIElement,
        app: XCUIApplication? = nil,
        maxSwipes: Int = 6,
        allowReverse: Bool = true
    ) {
        func performScroll(up: Bool) {
            if let app {
                let window = app.windows.firstMatch.frame
                let containerFrame = container.exists ? container.frame : .zero
                let morePopover = app.descendants(matching: .any)["wc-more-popover"]
                let morePopoverFrame = morePopover.exists ? morePopover.frame : .zero
                for rawFrame in [containerFrame, morePopoverFrame] {
                    let visible = rawFrame.intersection(window)
                    if !visible.isNull && visible.width > 20 && visible.height > 40 {
                        let dragX = visible.minX + min(12, visible.width * 0.05)
                        let startY = visible.minY + visible.height * (up ? 0.78 : 0.38)
                        let endY = visible.minY + visible.height * (up ? 0.30 : 0.68)
                        let start = app.coordinate(withNormalizedOffset: .zero)
                            .withOffset(CGVector(dx: dragX, dy: startY))
                        let end = app.coordinate(withNormalizedOffset: .zero)
                            .withOffset(CGVector(dx: dragX, dy: endY))
                        start.press(forDuration: 0.05, thenDragTo: end)
                        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
                        return
                    }
                }
                let optionFrames: [CGRect] = app.buttons
                    .matching(NSPredicate(format: "identifier BEGINSWITH %@", "wc-more-option-"))
                    .allElementsBoundByIndex
                    .compactMap { option in
                        guard option.isHittable else { return nil }
                        let frame = option.frame
                        return frame.isNull || frame.isEmpty ? nil : frame
                    }
                    .sorted { $0.midY < $1.midY }
                if let top = optionFrames.first, let bottom = optionFrames.last, top.midY < bottom.midY {
                    let origin = app.coordinate(withNormalizedOffset: .zero)
                    let topCoord = origin.withOffset(CGVector(dx: top.midX, dy: top.midY))
                    let bottomCoord = origin.withOffset(CGVector(dx: bottom.midX, dy: bottom.midY))
                    if up {
                        bottomCoord.press(forDuration: 0.05, thenDragTo: topCoord)
                    } else {
                        topCoord.press(forDuration: 0.05, thenDragTo: bottomCoord)
                    }
                    RunLoop.current.run(until: Date().addingTimeInterval(0.2))
                    return
                }
            }
            if container.exists && container.isHittable {
                let containerFrame = container.frame
                if !containerFrame.isNull && !containerFrame.isEmpty {
                    if up { container.swipeUp() } else { container.swipeDown() }
                }
            }
        }
        func comfortablyVisible() -> Bool {
            guard element.exists && element.isHittable else { return false }
            guard let app else { return true }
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
        if element.exists && element.isHittable, let app, expectedSafeAreaFrame(in: app).insetBy(dx: -2, dy: -2).contains(element.frame) {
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

    func testFeedbackSheetWaitsForFieldTapBeforeShowingKeyboard() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-WatercolorSwitchNativeInterface", "-UITestCleanState"]
        app.launch()
        defer { app.terminate() }
        let more = app.buttons["wc-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 150), "The native More control did not appear")
        _ = try waitForStudioAtRest(app, named: "\(kind)-feedback-ready")
        let barFrames = studioBarFrames(in: app)
        let beforeMore = try attachStudioStatus(app, named: "\(kind)-feedback-more-before.json")
        more.tap()
        try assertMoreHasNoKeyboard(app, since: beforeMore, barFrames: barFrames, named: "\(kind)-feedback-more")

        let entry = app.buttons["wc-more-item-feedback"]
        XCTAssertTrue(entry.waitForExistence(timeout: 5), "More has no Feedback choice")
        XCTAssertEqual(entry.label, "Feedback")
        XCTAssertTrue(entry.isHittable)
        let feedbackChoices = app.buttons.matching(NSPredicate(format: "label == %@", "Feedback"))
        XCTAssertEqual(feedbackChoices.count, 1, "More must expose one Feedback choice")
        XCTAssertEqual(app.buttons.matching(NSPredicate(format: "label == %@", "Report")).count, 0,
                       "More must keep the word Feedback rather than Report")
        let beforeSheet = try attachStudioStatus(app, named: "\(kind)-feedback-sheet-before.json")
        entry.tap()
        let sheet = app.descendants(matching: .any)["wc-feedback-sheet"]
        let opened = sheet.waitForExistence(timeout: 5)
        let keyboardAppeared = app.keyboards.firstMatch.waitForExistence(timeout: 1)
        nativeShot("\(kind)-feedback-sheet")
        let openedStatus = try attachStudioStatus(app, named: "\(kind)-feedback-sheet.json")
        XCTAssertTrue(opened, "The Feedback sheet did not open")
        try assertNoKeyboard(since: beforeSheet, status: openedStatus,
                             keyboardAppeared: keyboardAppeared, context: "Feedback sheet opening")

        let field = app.descendants(matching: .any)["wc-feedback-message"]
        let report = app.buttons["wc-feedback-report"]
        XCTAssertTrue(field.waitForExistence(timeout: 5))
        XCTAssertTrue(report.waitForExistence(timeout: 5))
        XCTAssertTrue(field.isHittable)
        XCTAssertFalse(report.isEnabled, "An empty report must not open the browser")
        field.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5), "Tapping the report field did not open the keyboard")
        dismissAppleKeyboardTipIfNeeded(in: app, checkSpringBoard: true)
        let message = "The brush edge looks uneven."
        field.typeText(message)
        XCTAssertEqual(field.value as? String, message)
        XCTAssertTrue(waitUntilEnabled(report, timeout: 5), "The typed report is not ready")
        dismissAppleKeyboardTipIfNeeded(in: app, checkSpringBoard: true)
        nativeShot("\(kind)-feedback-editing")
    }

    func testMoreAtRestDoesNotOpenKeyboard() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-WatercolorSwitchNativeInterface", "-UITestCleanState"]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        defer { app.terminate() }
        let more = app.buttons["wc-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 150), "The native More control did not appear: \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-native-more-direct-ready")
        let statusElement = app.otherElements["watercolor-uitest-status"]
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: false)
        let barFrames = studioBarFrames(in: app)
        let before = try attachStudioStatus(app, named: "\(kind)-native-more-direct-before.json")
        more.tap()
        try assertMoreHasNoKeyboard(app, since: before, barFrames: barFrames, named: "\(kind)-native-more-direct")
        dismissMorePopover(app)

        XCUIDevice.shared.orientation = .landscapeLeft
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: true)
        let landscapeBarFrames = studioBarFrames(in: app)
        let beforeLandscape = try attachStudioStatus(app, named: "\(kind)-native-more-landscape-before.json")
        more.tap()
        try assertMoreHasNoKeyboard(app, since: beforeLandscape, barFrames: landscapeBarFrames,
                                    named: "\(kind)-native-more-landscape")

        let beforeRotation = try attachStudioStatus(app, named: "\(kind)-native-more-rotation-before.json")
        XCUIDevice.shared.orientation = .portrait
        try assertCanvasFillsWindow(app, statusElement: statusElement, landscape: false)
        try assertMoreHasNoKeyboard(app, since: beforeRotation, barFrames: barFrames,
                                    named: "\(kind)-native-more-returned-portrait")
        dismissMorePopover(app)
    }

    func testNativeStudioScreens() throws {
        executionTimeAllowance = 720
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        for appearance in [XCUIDevice.Appearance.light, .dark] {
            XCUIDevice.shared.appearance = appearance
            let mode = appearance == .dark ? "dark" : "light"
            var app = XCUIApplication()
            app.launchArguments = ["-UITestMode", "-UITestCleanState", "-WatercolorSwitchNativeInterface"]
            app.launch()
            var color = app.buttons["wc-color"]
            if !color.waitForExistence(timeout: 150) {
                nativeShot("\(kind)-native-00-no-bar-\(mode)")
                let status = app.staticTexts["wc-native-status"]
                let said = status.exists ? status.label : "no status (the native chrome overlay is not installed)"
                XCTFail("The native studio bar did not appear: \(said)")
                app.terminate()
                return
            }
            try waitForStudioPaper(app, named: "\(kind)-native-01-ready-\(mode)")
            var restStatus = try attachStudioStatus(app, named: "\(kind)-native-01-rest-\(mode)-probe.json")
            let systemStyle = (restStatus["systemUserInterfaceStyle"] as? String) ?? "unknown"
            let effectiveStyle = (restStatus["effectiveUserInterfaceStyle"] as? String) ?? "unknown"
            if effectiveStyle != mode {
                let diag = XCTAttachment(string: """
                mode=\(mode)
                xcuiDeviceAppearance=\(XCUIDevice.shared.appearance == .dark ? "dark" : "light")
                systemUserInterfaceStyle=\(systemStyle)
                effectiveUserInterfaceStyle=\(effectiveStyle)
                windowOverrideUserInterfaceStyle=\(String(describing: restStatus["windowOverrideUserInterfaceStyle"]))
                prefersColorSchemeDark=\(String(describing: restStatus["prefersColorSchemeDark"]))
                bodyIsLight=\(String(describing: restStatus["bodyIsLight"]))
                """)
                diag.name = "\(kind)-appearance-fallback-\(mode).txt"
                diag.lifetime = .keepAlways
                add(diag)
                app.terminate()
                app = XCUIApplication()
                app.launchArguments = [
                    "-UITestMode",
                    "-UITestCleanState",
                    "-WatercolorSwitchNativeInterface",
                    appearance == .dark ? "-UITestAppearanceDark" : "-UITestAppearanceLight",
                ]
                app.launch()
                color = app.buttons["wc-color"]
                XCTAssertTrue(color.waitForExistence(timeout: 150), "Studio bar did not appear after appearance relaunch")
            }
            restStatus = try waitForStudioAtRest(app, named: "\(kind)-native-01-rest-\(mode)")
            XCTAssertEqual(restStatus["effectiveUserInterfaceStyle"] as? String, mode,
                           "Expected \(mode) UI appearance, got: \(restStatus)")
            XCTAssertEqual(restStatus["isDarkTheme"] as? Bool, appearance == .dark,
                           "Expected isDarkTheme=\(appearance == .dark), got: \(restStatus)")
            XCTAssertEqual(restStatus["prefersColorSchemeDark"] as? Bool, appearance == .dark,
                           "Expected WebView prefers-color-scheme:dark=\(appearance == .dark), got: \(restStatus)")
            XCTAssertEqual(restStatus["bodyIsLight"] as? Bool, appearance == .light,
                           "Expected page body.light=\(appearance == .light), got: \(restStatus)")
            XCTAssertEqual(restStatus["preferredStatusBarStyle"] as? String, "darkContent",
                           "Status bar must stay darkContent over light cream paper in \(mode) mode: \(restStatus)")
            nativeShot("\(kind)-native-01-rest-\(mode)")
            XCTAssertEqual(restStatus["hintText"] as? String, "", "The native paper carries a page instruction")
            XCTAssertEqual(restStatus["recoveryToastVisible"] as? Bool, false,
                           "The page must not draw its own recovery strip under native chrome")
            XCTAssertEqual((restStatus["visibleToastCount"] as? NSNumber)?.intValue, 0,
                           "The page must not draw web toast bars behind the native studio trays: \(restStatus)")
            color.tap()
            sleep(1)
            nativeShot("\(kind)-native-02-swatches-\(mode)")
            color.tap()
            if appearance == .light {
                let brush = app.buttons["wc-brush"]
                if brush.waitForExistence(timeout: 3) {
                    brush.tap(); sleep(1)
                    nativeShot("\(kind)-native-03-brushes")
                    brush.tap()
                }
                let size = sizeControl(app)
                XCTAssertTrue(size.waitForExistence(timeout: 3), "The exact-value control is missing")
                _ = try attachStudioStatus(app, named: "\(kind)-native-04-exact-before.json")
                size.tap(); sleep(1)
                let exact = app.descendants(matching: .any)["wc-exact"]
                let exactOpened = exact.waitForExistence(timeout: 5)
                nativeShot("\(kind)-native-04-exact")
                XCTAssertTrue(exactOpened, "Exact values did not open")
                _ = try attachStudioStatus(app, named: "\(kind)-native-04-exact-open.json")
                app.swipeDown(velocity: .fast)
                sleep(1)
                if exact.exists { app.swipeDown(velocity: .fast); sleep(1) }
                if exact.exists { app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).tap(); sleep(1) }
                _ = try attachStudioStatus(app, named: "\(kind)-native-04-exact-dismissed.json")
                XCTAssertFalse(exact.exists, "Exact values still cover the studio")
                let more = app.buttons["wc-more"]
                XCTAssertTrue(more.waitForExistence(timeout: 3))
                let barFrames = studioBarFrames(in: app)
                let beforeMore = try attachStudioStatus(app, named: "\(kind)-native-05-more-before.json")
                more.tap()
                try assertMoreHasNoKeyboard(app, since: beforeMore, barFrames: barFrames, named: "\(kind)-native-05-more")
                if kind == "iphone" {
                    let wellsItem = app.buttons["wc-more-item-wells"]
                    XCTAssertTrue(wellsItem.waitForExistence(timeout: 3), "More has no Mixing Wells choice")
                    XCTAssertTrue(wellsItem.isHittable, "Mixing Wells is covered in More")
                    wellsItem.tap()
                    let sheet = app.descendants(matching: .any)["wc-wells-sheet"]
                    let wellsOpened = sheet.waitForExistence(timeout: 5)
                    nativeShot("iphone-native-05b-wells")
                    XCTAssertTrue(wellsOpened, "The Mixing Wells sheet did not open; menu item remains: \(wellsItem.exists)")
                    let wellsClose = app.buttons["wc-wells-close"]
                    XCTAssertFalse(wellsClose.exists && wellsClose.isHittable,
                                   "Portrait Wells sheet with a grabber should not show a Close button")
                    assertAllWellsVisible(app)
                    XCUIDevice.shared.orientation = .landscapeLeft
                    sleep(2)
                    nativeShot("iphone-native-05c-wells-landscape")
                    let landscapeWinFrame = app.windows.firstMatch.frame
                    XCTAssertGreaterThan(landscapeWinFrame.width, landscapeWinFrame.height)
                    XCTAssertTrue(wellsClose.waitForExistence(timeout: 3), "Landscape Wells sheet must show a Close button")
                    XCTAssertTrue(wellsClose.isHittable, "Landscape Wells Close button is not reachable")
                    assertAllWellsVisible(app)
                    XCUIDevice.shared.orientation = .portrait
                    sleep(2)
                    app.swipeDown(velocity: .fast); sleep(1)
                    if app.buttons["wc-well-0"].exists { app.swipeDown(velocity: .fast); sleep(1) }
                } else {
                    app.coordinate(withNormalizedOffset: CGVector(dx: 0.1, dy: 0.25)).tap()
                }
                let document = app.buttons["wc-document"]
                if document.waitForExistence(timeout: 3) {
                    document.tap(); sleep(1)
                    nativeShot("\(kind)-native-06-document")
                    app.tap()
                    sleep(1)
                }
            }
            if kind == "ipad" {
                XCUIDevice.shared.orientation = .landscapeLeft
                sleep(2)
                let wells = app.buttons["wc-wells-toggle"]
                if wells.waitForExistence(timeout: 5) {
                    wells.tap(); sleep(1)
                    let well = app.buttons["wc-well-0"]
                    if well.waitForExistence(timeout: 3) { well.tap(); sleep(1) }
                    nativeShot("ipad-native-07-wells-\(mode)")
                }
                XCUIDevice.shared.orientation = .portrait
            }
            app.terminate()
        }
        XCUIDevice.shared.appearance = .light
        for mode in ["light", "dark"] {
            let line = XCUIApplication()
            line.launchArguments = [
                "-UITestMode",
                "-UITestCleanState",
                "-WatercolorSwitchNativeInterface",
                "-WatercolorShowMoreInRapier",
                "-WatercolorShowSwatches",
                mode == "dark" ? "-UITestAppearanceDark" : "-UITestAppearanceLight",
            ]
            line.launch()
            if line.buttons["wc-color"].waitForExistence(timeout: 120) {
                let lineStatus = try waitForStudioAtRest(line, named: "\(kind)-native-08-more-in-rapier-\(mode)")
                XCTAssertEqual(lineStatus["preferredStatusBarStyle"] as? String, "darkContent")
                XCTAssertTrue(line.staticTexts["wc-more-in-rapier"].waitForExistence(timeout: 5))
                nativeShot(mode == "light" ? "\(kind)-native-08-more-in-rapier" : "\(kind)-native-08-more-in-rapier-dark")
            }
            line.terminate()
        }
        if kind == "ipad" {
            let ringApp = XCUIApplication()
            ringApp.launchArguments = [
                "-UITestMode",
                "-UITestCleanState",
                "-WatercolorSwitchNativeInterface",
                "-WatercolorShowRing",
                "-UITestAppearanceLight",
            ]
            ringApp.launch()
            if ringApp.buttons["wc-color"].waitForExistence(timeout: 120) {
                _ = try waitForStudioAtRest(ringApp, named: "ipad-native-09-paint-ring")
                nativeShot("ipad-native-09-paint-ring")
            }
            ringApp.terminate()
        }
    }

    func testNativeInterfaceOffKeepsThePageToolbar() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-UITestCleanState", "-WatercolorSwitchNativeInterfaceOff"]
        app.launch()
        let statusElement = app.otherElements["watercolor-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 60), "Watercolor host view did not mount")
        let status = try waitForBridgeStatus(in: statusElement, timeout: 60) { status in
            (status["readyState"] as? String) == "complete" && (status["pageToolbarVisible"] as? Bool) == true
        }
        XCTAssertEqual(status["nativeChrome"] as? String, "", "The page was told the chrome is native with the switch off")
        XCTAssertFalse(app.buttons["wc-color"].exists, "The studio shows with the switch off")
        XCTAssertFalse(app.descendants(matching: .any)["wc-recovery-line"].exists, "The native recovery line shows with the switch off")
        app.terminate()
    }

    func testRecoveryLineShowsNativelyDismissesAndOpens() throws {
        executionTimeAllowance = 480
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.appearance = .light
        XCUIDevice.shared.orientation = .portrait

        let seedApp = XCUIApplication()
        seedApp.launchArguments = ["-UITestMode", "-UITestCleanState", "-WatercolorSwitchNativeInterface"]
        seedApp.launch()
        XCTAssertTrue(seedApp.buttons["wc-color"].waitForExistence(timeout: 120),
                      "Studio bar did not appear before seeding recovery: \(nativeStatus(seedApp))")
        try waitForStudioPaper(seedApp, named: "\(kind)-recovery-seed-ready")
        let seedStatus = seedApp.otherElements["watercolor-uitest-status"]
        let seedBtn = seedApp.buttons["uitest-seed-painting"]
        XCTAssertTrue(seedBtn.waitForExistence(timeout: 5), "Missing uitest-seed-painting button")
        seedBtn.tap()
        _ = try waitForBridgeStatus(in: seedStatus, timeout: 20, failureName: "\(kind)-recovery-seed-backup") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1 &&
            (status["backupSaved"] as? Bool) == true
        }
        seedApp.terminate()

        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-WatercolorSwitchNativeInterface", "-UITestAppearanceLight"]
        app.launch()
        defer { app.terminate() }
        XCTAssertTrue(app.buttons["wc-color"].waitForExistence(timeout: 120),
                      "Studio bar did not appear on recovery relaunch: \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-recovery-offer-settled", expectCleanRecovery: false)
        let statusElement = app.otherElements["watercolor-uitest-status"]
        let offerStatus = try waitForBridgeStatus(in: statusElement, timeout: 15, failureName: "\(kind)-recovery-offer-state") { status in
            (status["recoveryMessage"] as? String) == "Unfinished drawing kept"
        }
        XCTAssertEqual(offerStatus["recoveryAction"] as? String, "Open")
        XCTAssertEqual(offerStatus["recoveryToastVisible"] as? Bool, false,
                       "The page drew its own recovery strip while nativeChrome was active")
        XCTAssertEqual((offerStatus["visibleToastCount"] as? NSNumber)?.intValue, 0,
                       "The page drew a web toast bar while nativeChrome was active: \(offerStatus)")

        let recoveryLine = app.descendants(matching: .any)["wc-recovery-line"]
        XCTAssertTrue(recoveryLine.waitForExistence(timeout: 15), "Native recovery line did not appear")
        XCTAssertFalse(app.descendants(matching: .any)["wc-notice-line"].exists,
                       "Recovery line must stand alone without a second stacked notice pill")
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        let recoveryMsg = app.staticTexts["wc-recovery-message"]
        let openBtn = app.buttons["wc-recovery-open"]
        let dismissBtn = app.buttons["wc-recovery-dismiss"]
        XCTAssertTrue(recoveryMsg.waitForExistence(timeout: 3))
        XCTAssertEqual(recoveryMsg.label, "Unfinished drawing kept")
        XCTAssertTrue(openBtn.waitForExistence(timeout: 3))
        XCTAssertEqual(openBtn.label, "Open")
        XCTAssertTrue(openBtn.isHittable, "Native recovery Open button is not reachable")
        XCTAssertTrue(dismissBtn.waitForExistence(timeout: 3))
        XCTAssertTrue(dismissBtn.isHittable, "Native recovery Dismiss button is not reachable")

        let window = app.windows.firstMatch.frame
        let lineFrame = recoveryLine.frame
        let docFrame = app.buttons["wc-document"].frame
        let barTop = try XCTUnwrap(studioBarFrames(in: app).values.map(\.minY).min())
        XCTAssertTrue(window.insetBy(dx: -1, dy: -1).contains(lineFrame),
                      "Native recovery line is clipped: \(lineFrame), window \(window)")
        XCTAssertGreaterThanOrEqual(lineFrame.minY, docFrame.maxY - 1,
                                    "Native recovery line overlaps the Document menu: \(lineFrame), doc \(docFrame)")
        XCTAssertLessThan(lineFrame.maxY, barTop,
                          "Native recovery line must stay near the top, clear of the bar: \(lineFrame), barTop \(barTop)")
        nativeShot("\(kind)-native-10-recovery")

        dismissBtn.tap()
        let dismissed = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: recoveryLine)
        XCTAssertEqual(XCTWaiter.wait(for: [dismissed], timeout: 5), .completed, "Dismiss did not hide the recovery line")
        let afterDismiss = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-recovery-after-dismiss") { status in
            (status["recoveryMessage"] as? String) == ""
        }
        XCTAssertEqual((afterDismiss["shapesCount"] as? NSNumber)?.intValue, 0, "Dismiss should leave the blank canvas untouched")
        app.terminate()

        let reopenApp = XCUIApplication()
        reopenApp.launchArguments = ["-UITestMode", "-WatercolorSwitchNativeInterface", "-UITestAppearanceDark"]
        reopenApp.launch()
        defer { reopenApp.terminate() }
        XCTAssertTrue(reopenApp.buttons["wc-color"].waitForExistence(timeout: 120),
                      "Studio bar did not appear on second recovery relaunch: \(nativeStatus(reopenApp))")
        let reopenSettled = try waitForStudioAtRest(reopenApp, named: "\(kind)-recovery-reopen-settled", expectCleanRecovery: false)
        XCTAssertEqual(reopenSettled["effectiveUserInterfaceStyle"] as? String, "dark")
        XCTAssertEqual(reopenSettled["preferredStatusBarStyle"] as? String, "darkContent")
        let reopenStatus = reopenApp.otherElements["watercolor-uitest-status"]
        let reopenLine = reopenApp.descendants(matching: .any)["wc-recovery-line"]
        XCTAssertTrue(reopenLine.waitForExistence(timeout: 15), "Recovery line did not return after dismiss + relaunch")
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        nativeShot("\(kind)-native-10-recovery-dark")
        let reopenOpen = reopenApp.buttons["wc-recovery-open"]
        XCTAssertTrue(reopenOpen.waitForExistence(timeout: 5))
        XCTAssertTrue(reopenOpen.isHittable)
        reopenOpen.tap()

        let closedAfterOpen = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: reopenLine)
        XCTAssertEqual(XCTWaiter.wait(for: [closedAfterOpen], timeout: 5), .completed, "Open did not dismiss the recovery line")
        let restoredStatus = try waitForBridgeStatus(in: reopenStatus, timeout: 15, failureName: "\(kind)-recovery-restored") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1 &&
            (status["recoveryMessage"] as? String) == ""
        }
        XCTAssertGreaterThanOrEqual((restoredStatus["shapesCount"] as? NSNumber)?.intValue ?? 0, 1,
                                    "Tapping Open on the native recovery line did not restore the kept drawing")
        XCTAssertEqual((restoredStatus["visibleToastCount"] as? NSNumber)?.intValue, 0,
                       "Restoring the kept drawing must not show a page toast behind the native bar: \(restoredStatus)")
    }

    func testRound7DrawModeLight() throws {
        try runRound7DrawModeJourney(mode: "light")
    }

    func testRound7DrawModeDark() throws {
        try runRound7DrawModeJourney(mode: "dark")
    }

    private func runRound7DrawModeJourney(mode: String) throws {
        executionTimeAllowance = 480
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"

        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.appearance = mode == "dark" ? .dark : .light
        let app = XCUIApplication()
        app.launchArguments = [
            "-UITestMode",
            "-UITestCleanState",
            "-WatercolorSwitchNativeInterface",
            mode == "dark" ? "-UITestAppearanceDark" : "-UITestAppearanceLight",
        ]
        app.launch()
        defer {
            app.terminate()
            XCUIDevice.shared.appearance = .light
        }

        let toolMenu = app.buttons["wc-tool-menu"]
        XCTAssertTrue(toolMenu.waitForExistence(timeout: 150), "Top Watercolor tool menu did not appear (\(mode)): \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-r7-ready-\(mode)")
        let statusElement = app.otherElements["watercolor-uitest-status"]
        waitForElementSettled(toolMenu, timeout: 5)
        nativeShot("\(kind)-r7-01-rest-\(mode)")

        XCTAssertTrue(toolMenu.label.localizedCaseInsensitiveContains("Watercolor"),
                      "Top title must say Watercolor by default, got: \(toolMenu.label)")
        toolMenu.tap()
        let penOption = app.buttons["Pen"].firstMatch
        XCTAssertTrue(penOption.waitForExistence(timeout: 5), "Pen missing from Watercolor tool menu (\(mode))")
        XCTAssertTrue(app.buttons["Brushes"].firstMatch.exists, "Brushes missing from Watercolor tool menu (\(mode))")
        XCTAssertFalse(app.buttons["Oil (Beta)"].firstMatch.exists, "Oil (Beta) must be omitted from Watercolor iOS tool menu (\(mode))")
        XCTAssertFalse(app.buttons["Oil"].firstMatch.exists, "Oil must be omitted from Watercolor iOS tool menu (\(mode))")
        XCTAssertFalse(app.buttons["Acrylic (Beta)"].firstMatch.exists, "Acrylic (Beta) must be omitted from Watercolor iOS tool menu (\(mode))")
        XCTAssertFalse(app.buttons["Acrylic"].firstMatch.exists, "Acrylic must be omitted from Watercolor iOS tool menu (\(mode))")
        XCTAssertTrue(app.buttons["Select"].firstMatch.exists, "Select missing from Watercolor tool menu (\(mode))")
        XCTAssertTrue(app.buttons["Shape"].firstMatch.exists, "Shape missing from Watercolor tool menu (\(mode))")
        XCTAssertTrue(app.buttons["Eraser"].firstMatch.exists, "Eraser missing from Watercolor tool menu (\(mode))")
        XCTAssertTrue(app.buttons["Image"].firstMatch.exists, "Image missing from Watercolor tool menu (\(mode))")
        let effectsOption = app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Effects'")).firstMatch
        XCTAssertTrue(effectsOption.exists, "Effects missing from Watercolor tool menu (\(mode))")
        XCTAssertEqual(effectsOption.label, "Effects (Beta)", "Effects must say (Beta) in the Watercolor tool menu (\(mode))")
        waitForElementSettled(effectsOption, timeout: 5)
        nativeShot("\(kind)-r7-02-tool-menu-\(mode)")
        let watercolorOption = app.buttons["Watercolor"].firstMatch
        if watercolorOption.exists && watercolorOption.isHittable {
            watercolorOption.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.35))

        let brushBtn = app.buttons["wc-brush"]
        XCTAssertTrue(brushBtn.waitForExistence(timeout: 5))
        brushBtn.tap()
        let angleChip = app.buttons["wc-brush-angle-chip"]
        XCTAssertTrue(angleChip.waitForExistence(timeout: 5), "Oval angle chip missing from brush tray (\(mode))")
        angleChip.tap()
        let angleSheet = app.descendants(matching: .any)["wc-angle-sheet"]
        XCTAssertTrue(angleSheet.waitForExistence(timeout: 5), "Circular angle dial sheet did not open (\(mode))")
        if kind == "ipad" {
            XCTAssertGreaterThanOrEqual(angleSheet.frame.height, 420, "iPad Brush Angle sheet must open at full form detent (\(mode)): \(angleSheet.frame)")
        }
        let dial = app.descendants(matching: .any)["wc-angle-dial"]
        XCTAssertTrue(dial.waitForExistence(timeout: 5), "Circular angle dial missing (\(mode))")
        let dialStart = dial.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
        let dialEnd = dial.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.85))
        dialStart.press(forDuration: 0.05, thenDragTo: dialEnd)
        waitForElementSettled(dial, timeout: 5)
        nativeShot("\(kind)-r7-03-dial-\(mode)")
        let angleDone = app.buttons["wc-angle-sheet-done"]
        if angleDone.exists && angleDone.isHittable { angleDone.tap() } else { app.swipeDown(velocity: .fast) }
        RunLoop.current.run(until: Date().addingTimeInterval(0.45))

        let sizePill = sizeControl(app)
        XCTAssertTrue(sizePill.waitForExistence(timeout: 5))
        sizePill.tap()
        let exact = app.descendants(matching: .any)["wc-exact"]
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Water controls sheet did not open (\(mode))")
        if kind == "ipad" {
            XCTAssertGreaterThanOrEqual(exact.frame.height, 420, "iPad Exact Values sheet must open at full form detent (\(mode)): \(exact.frame)")
            XCTAssertTrue(app.buttons["wc-exact-close"].exists, "iPad single-detent Exact Values sheet must expose Close button (\(mode))")
        }
        for presetId in ["wc-strength-tea", "wc-strength-milk", "wc-strength-cream", "wc-strength-butter"] {
            XCTAssertTrue(app.buttons[presetId].exists, "Missing preset \(presetId) (\(mode))")
        }
        XCTAssertFalse(isElementVisible(app.sliders["wc-exact-water"]), "Water slider must stay hidden inside collapsed Advanced")
        XCTAssertFalse(isElementVisible(app.sliders["wc-exact-load"]), "Paint load slider must stay hidden inside collapsed Advanced")
        let milkPreset = app.buttons["wc-strength-milk"]
        milkPreset.tap()
        waitForElementSettled(milkPreset, timeout: 5)
        nativeShot("\(kind)-r7-04-water-presets-closed-\(mode)")

        try openAdvancedInExactValues(app, exact: exact)
        let exactWaterSlider = app.sliders["wc-exact-water"]
        XCTAssertTrue(exactWaterSlider.waitForExistence(timeout: 5), "Water slider missing inside Advanced")
        XCTAssertEqual(exactWaterSlider.label, "Water", "Advanced water slider must read Water (\(mode))")
        XCTAssertTrue(exact.staticTexts["Water"].exists, "Main Water presets heading must stay Water (\(mode))")
        XCTAssertTrue(exact.staticTexts["Water"].exists, "Advanced Water heading missing (\(mode))")
        XCTAssertTrue(app.sliders["wc-exact-load"].exists, "Paint load slider missing inside Advanced")
        waitForElementSettled(exactWaterSlider, timeout: 5)
        nativeShot("\(kind)-r7-05-water-advanced-open-\(mode)")

        dismissExactValuesSheet(app, exact: exact, kind: kind)
        sizePill.tap()
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Water controls sheet did not reopen (\(mode))")
        XCTAssertFalse(isElementVisible(app.sliders["wc-exact-water"]), "Advanced must auto-collapse when closed and reopened")
        dismissExactValuesSheet(app, exact: exact, kind: kind)

        let more = app.buttons["wc-more"]
        XCTAssertTrue(more.waitForExistence(timeout: 5), "More button missing (\(mode))")
        more.tap()
        let moreFeedbackItem = app.buttons["wc-more-item-feedback"]
        XCTAssertTrue(moreFeedbackItem.waitForExistence(timeout: 5), "Feedback item missing in More (\(mode))")
        let moreClearItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(moreClearItem.exists && moreClearItem.isHittable, "Clear item missing in More (\(mode))")
        let prevMoreId = UIDevice.current.userInterfaceIdiom == .pad ? "wc-more-item-paper" : "wc-more-item-wells"
        let prevMoreItem = app.buttons[prevMoreId]
        if prevMoreItem.exists && prevMoreItem.isHittable {
            XCTAssertGreaterThan(moreClearItem.frame.midY, prevMoreItem.frame.midY, "Clear must sit last in More (\(mode))")
        }
        waitForElementSettled(moreClearItem, timeout: 5)
        nativeShot("\(kind)-r7-10-more-\(mode)")
        dismissMorePopover(app)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))

        let seedBtn = app.buttons["uitest-seed-painting"]
        XCTAssertTrue(seedBtn.waitForExistence(timeout: 5))
        seedBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 15, failureName: "\(kind)-r7-seed-\(mode)") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }
        more.tap()
        let clearItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(clearItem.exists && clearItem.isHittable, "Clear item missing before Clear alert (\(mode))")
        clearItem.tap()
        let confirmStatus = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-r7-confirm-\(mode)") { status in
            (status["confirmOpen"] as? Bool) == true
        }
        XCTAssertEqual(confirmStatus["confirmNative"] as? Bool, true, "Clear prompt must be native")
        XCTAssertEqual(confirmStatus["confirmWebOpen"] as? Bool, false, "Web HTML clear popup must never appear")
        let confirmClearBtn = nativeAlertButton(app, label: "Clear", timeout: 5)
        let cancelBtn = nativeAlertButton(app, label: "Cancel", timeout: 5)
        XCTAssertTrue(confirmClearBtn.waitForExistence(timeout: 5), "Native Clear confirm button missing (\(mode))")
        XCTAssertTrue(cancelBtn.waitForExistence(timeout: 5), "Native Cancel button missing on Clear confirmation (\(mode))")
        waitForElementSettled(confirmClearBtn, timeout: 5)
        nativeShot("\(kind)-r7-06-clear-confirm-\(mode)")
        if cancelBtn.exists && cancelBtn.isHittable {
            cancelBtn.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.25)).tap()
        }
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-r7-confirm-closed-\(mode)") { status in
            (status["confirmOpen"] as? Bool) == false
        }
        let deselectBeforeZoom = app.buttons["wc-select-toggle-all"]
        if deselectBeforeZoom.exists && deselectBeforeZoom.label == "Deselect" && deselectBeforeZoom.isHittable {
            deselectBeforeZoom.tap()
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))

        app.pinch(withScale: 1.85, velocity: 1.0)
        let zoomFit = app.buttons["wc-zoom-fit"]
        XCTAssertTrue(zoomFit.waitForExistence(timeout: 8), "Native pinch-to-zoom did not reveal the Zoom/Fit pill (\(mode))")
        waitForElementSettled(zoomFit, timeout: 5)
        nativeShot("\(kind)-r7-07-zoomed-\(mode)")
        zoomFit.tap()
        let fitGone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: zoomFit)
        XCTAssertEqual(XCTWaiter.wait(for: [fitGone], timeout: 6), .completed, "Tapping Fit must return zoom to 100%")
        RunLoop.current.run(until: Date().addingTimeInterval(0.6))

        let toolMenuBtn = app.buttons["wc-tool-menu"].firstMatch
        toolMenuBtn.tap()
        let penChoice = app.buttons["Pen"].firstMatch
        if !penChoice.waitForExistence(timeout: 6) {
            toolMenuBtn.tap()
            XCTAssertTrue(penChoice.waitForExistence(timeout: 6), "Pen menu item did not appear after zoom fit (\(mode))")
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        penChoice.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))
        let p1 = app.coordinate(withNormalizedOffset: CGVector(dx: 0.25, dy: 0.42))
        let p2 = app.coordinate(withNormalizedOffset: CGVector(dx: 0.72, dy: 0.56))
        p1.press(forDuration: 0.06, thenDragTo: p2)
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-r7-pen-stroke-\(mode)") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 2
        }

        toolMenuBtn.tap()
        let selectOption = app.buttons["Select"].firstMatch
        if !selectOption.waitForExistence(timeout: 6) {
            toolMenuBtn.tap()
            XCTAssertTrue(selectOption.waitForExistence(timeout: 6), "Select menu item did not appear (\(mode))")
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        selectOption.tap()
        let selectAllBtn = app.buttons["wc-select-toggle-all"]
        XCTAssertTrue(selectAllBtn.waitForExistence(timeout: 5), "Select All control missing in Select tool (\(mode))")
        selectAllBtn.tap()
        let selectionBar = app.descendants(matching: .any)["wc-selection-bar"]
        XCTAssertTrue(selectionBar.waitForExistence(timeout: 5), "Native selection bar did not appear (\(mode))")
        XCTAssertEqual(selectAllBtn.label, "Deselect", "Select bottom bar must read Deselect (no abbreviations) (\(mode))")
        XCTAssertFalse(app.staticTexts["Clear Sel."].exists, "Abbreviated Clear Sel. label must not appear (\(mode))")
        waitForElementSettled(selectionBar, timeout: 5)
        nativeShot("\(kind)-r7-08-selection-\(mode)")

        toolMenuBtn.tap()
        let textToolChoice = app.buttons["Text"].firstMatch
        if !textToolChoice.waitForExistence(timeout: 6) {
            toolMenuBtn.tap()
            XCTAssertTrue(textToolChoice.waitForExistence(timeout: 6), "Text menu item did not appear (\(mode))")
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        textToolChoice.tap()
        let textAddBtn = app.buttons["wc-text-add"]
        XCTAssertTrue(textAddBtn.waitForExistence(timeout: 5), "Add Text button missing in Text tool (\(mode))")
        let beforeAddText = try attachStudioStatus(app, named: "\(kind)-r7-add-text-before-\(mode).json")
        textAddBtn.tap()
        let addTextSheet = app.descendants(matching: .any)["wc-label-edit-sheet"]
        let addTextOpened = addTextSheet.waitForExistence(timeout: 5)
        let addTextKb = app.keyboards.firstMatch.waitForExistence(timeout: 1)
        let addTextStatus = try attachStudioStatus(app, named: "\(kind)-r7-add-text-open-\(mode).json")
        XCTAssertTrue(addTextOpened, "Add Text form sheet did not open (\(mode))")
        try assertNoKeyboard(since: beforeAddText, status: addTextStatus, keyboardAppeared: addTextKb, context: "Add Text sheet opening (\(mode))")
        if kind == "ipad" {
            XCTAssertGreaterThanOrEqual(addTextSheet.frame.height, 420, "iPad Add Text form sheet must use .large form detent (\(mode)): \(addTextSheet.frame)")
        }
        let addTextField = app.descendants(matching: .any)["wc-label-edit-field"]
        let addTextPlaceBtn = app.buttons["wc-label-edit-save"]
        XCTAssertTrue(addTextField.waitForExistence(timeout: 5), "Text field missing in Add Text form sheet (\(mode))")
        XCTAssertTrue(addTextPlaceBtn.waitForExistence(timeout: 5), "Place button missing in Add Text form sheet (\(mode))")
        XCTAssertFalse(addTextPlaceBtn.isEnabled, "Empty Add Text form sheet must keep Place disabled (\(mode))")
        app.buttons["wc-label-edit-close"].tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.4))

        let layersBtn = app.buttons["wc-layers"]
        XCTAssertTrue(layersBtn.waitForExistence(timeout: 5), "Top Layers button missing (\(mode))")
        layersBtn.tap()
        let layersSheet = app.descendants(matching: .any)["wc-layers-sheet"]
        XCTAssertTrue(layersSheet.waitForExistence(timeout: 5), "Native Layers presentation did not open (\(mode))")
        let layersAdd = app.buttons["wc-layers-add"]
        XCTAssertTrue(layersAdd.waitForExistence(timeout: 5), "Add layer button missing (\(mode))")
        waitForElementSettled(layersAdd, timeout: 5)
        if kind == "ipad" {
            let winFrame = app.windows.firstMatch.frame
            let layersFrame = layersSheet.frame
            XCTAssertLessThan(layersFrame.minY, winFrame.midY,
                              "iPad Layers must open as a top popover from its button, not a bottom sheet: \(layersFrame) in \(winFrame)")
            XCTAssertLessThanOrEqual(layersFrame.width, 420,
                                     "iPad Layers popover must stay compact, got: \(layersFrame)")
            XCTAssertFalse(app.buttons["wc-layers-close"].exists,
                           "iPad Layers popover should dismiss by tapping outside rather than showing a sheet Done button")
        } else {
            XCTAssertTrue(app.buttons["wc-layers-close"].exists,
                          "iPhone Layers keeps its sheet with Done button")
        }
        nativeShot("\(kind)-r7-09-layers-\(mode)")
    }

    func testStudioFallsBackToThePageToolbarWithoutARegistry() throws {
        let app = XCUIApplication()
        app.launchArguments = ["-UITestMode", "-UITestCleanState", "-UITestForceChromeFallback"]
        app.launch()
        let statusElement = app.otherElements["watercolor-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 60), "Watercolor host view did not mount")
        let status = try waitForBridgeStatus(in: statusElement, timeout: 120) { status in
            (status["readyState"] as? String) == "complete" &&
            (status["nativeChrome"] as? String) == "" &&
            (status["pageToolbarVisible"] as? Bool) == true
        }
        XCTAssertEqual(status["hasCanvas"] as? Bool, true, "The page did not come back after the fallback")
        XCTAssertFalse(app.buttons["wc-color"].exists, "The studio still shows after the fallback")
        app.terminate()
    }

    private struct StudioRect {
        let x: Double
        let y: Double
        let width: Double
        let height: Double

        init?(_ raw: Any?) {
            guard let fields = raw as? [String: Double],
                  let x = fields["x"], let y = fields["y"],
                  let width = fields["width"], let height = fields["height"],
                  [x, y, width, height].allSatisfy({ $0.isFinite }),
                  width > 0, height > 0 else { return nil }
            self.x = x
            self.y = y
            self.width = width
            self.height = height
        }

        func fills(width: Double, height: Double) -> Bool {
            abs(x) <= 1 && abs(y) <= 1 &&
            abs(self.width - width) <= 1 && abs(self.height - height) <= 1
        }
    }

    private func assertCanvasFillsWindow(
        _ app: XCUIApplication,
        statusElement: XCUIElement,
        landscape: Bool
    ) throws {
        let failureName = landscape ? "canvas-frame-landscape" : "canvas-frame-portrait"
        let status = try waitForBridgeStatus(in: statusElement, timeout: 15, failureName: failureName) { status in
            let window = app.windows.firstMatch.frame
            let width = Double(window.width), height = Double(window.height)
            guard width > 0, height > 0,
                  (landscape ? width > height : height > width),
                  let viewport = status["viewport"] as? [String: Double],
                  let pageWidth = viewport["width"], let pageHeight = viewport["height"],
                  abs(pageWidth - width) <= 1, abs(pageHeight - height) <= 1 else { return false }
            return ["stageFrame", "canvasFrame", "paperFrame"].allSatisfy { key in
                StudioRect(status[key])?.fills(width: width, height: height) == true
            }
        }
        let bytes = try JSONSerialization.data(withJSONObject: status, options: [.prettyPrinted, .sortedKeys])
        let attachment = XCTAttachment(string: String(decoding: bytes, as: UTF8.self))
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        attachment.name = "\(kind)-\(failureName).json"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitForStudioPaper(_ app: XCUIApplication, named name: String) throws {
        let probe = app.otherElements["watercolor-uitest-status"]
        _ = try waitForBridgeStatus(in: probe, timeout: 60, failureName: name) { status in
            (status["readyState"] as? String) == "complete" &&
            (status["nativeChrome"] as? String) == "native" &&
            (status["drawOpen"] as? Bool) == true &&
            (status["hasCanvas"] as? Bool) == true
        }
    }

    @discardableResult
    private func waitForStudioAtRest(
        _ app: XCUIApplication,
        named name: String,
        expectCleanRecovery: Bool = true
    ) throws -> [String: Any] {
        let probe = app.otherElements["watercolor-uitest-status"]
        let ready = try waitForBridgeStatus(in: probe, timeout: 60, failureName: name + "-ready") { status in
            (status["readyState"] as? String) == "complete" &&
            (status["nativeChrome"] as? String) == "native" &&
            (status["drawOpen"] as? Bool) == true &&
            (status["hasCanvas"] as? Bool) == true &&
            (status["webgpuChecked"] as? Bool) == true
        }
        let hasWebGPU = (ready["webgpuAdapter"] as? Bool) == true
        if !hasWebGPU {
            let waitStart = Date()
            _ = try waitForBridgeStatus(in: probe, timeout: 15, failureName: name + "-notice-settled") { status in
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
        } else {
            XCTAssertEqual((ready["noticeMessage"] as? String) ?? "", "",
                           "A device with a working WebGPU adapter must never show the WebGPU unavailable notice")
        }
        let settled = try attachStudioStatus(app, named: name + ".json")
        XCTAssertEqual((settled["noticeMessage"] as? String) ?? "", "",
                       "Transient startup notice still showing at rest: \(settled)")
        XCTAssertFalse(app.descendants(matching: .any)["wc-notice-line"].exists,
                       "Native notice line still mounted at rest")
        if expectCleanRecovery {
            XCTAssertEqual((settled["recoveryMessage"] as? String) ?? "", "",
                           "Unexpected kept drawing on a clean-state launch: \(settled)")
            XCTAssertFalse(app.descendants(matching: .any)["wc-recovery-line"].exists,
                           "Recovery line must not show on clean-state pictures")
        }
        return settled
    }

    @discardableResult
    private func attachStudioStatus(_ app: XCUIApplication, named name: String) throws -> [String: Any] {
        let probe = app.otherElements["watercolor-uitest-status"]
        var previous: [String: Any] = [:]
        if probe.exists, let raw = probe.value as? String, let data = raw.data(using: .utf8),
           let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            previous = parsed
        }
        let previousPage = (previous["focusCapturedAt"] as? Double) ?? 0
        let previousNative = (previous["nativeFocusCapturedAt"] as? Double) ?? 0
        let failureName = name.hasSuffix(".json") ? String(name.dropLast(5)) : name
        let status = try waitForBridgeStatus(in: probe, timeout: 5, failureName: failureName) { status in
            guard (status["readyState"] as? String) == "complete",
                  let page = status["focusCapturedAt"] as? Double,
                  let native = status["nativeFocusCapturedAt"] as? Double else { return false }
            return page > previousPage && native > previousNative
        }
        let bytes = try JSONSerialization.data(withJSONObject: status, options: [.prettyPrinted, .sortedKeys])
        let attachment = XCTAttachment(string: String(decoding: bytes, as: UTF8.self))
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        return status
    }

    private func studioBarFrames(in app: XCUIApplication) -> [String: CGRect] {
        let window = app.windows.firstMatch.frame
        var frames: [String: CGRect] = [:]
        for identifier in ["wc-brush", "wc-color", "wc-size", "wc-undo", "wc-redo", "wc-set", "wc-wells-toggle", "wc-more"] {
            let control = identifier == "wc-size" ? sizeControl(app) : app.buttons[identifier]
            guard control.exists else { continue }
            let frame = control.frame.intersection(window)
            if !frame.isNull && !frame.isEmpty { frames[identifier] = frame }
        }
        XCTAssertNotNil(frames["wc-more"], "More has no visible bar frame before opening")
        XCTAssertNotNil(frames["wc-redo"], "Redo has no visible bar frame before opening More")
        return frames
    }

    private func assertMorePopoverAboveBar(_ app: XCUIApplication, barFrames: [String: CGRect]) throws -> CGRect {
        let popover = app.descendants(matching: .any)["wc-more-popover"]
        XCTAssertTrue(popover.waitForExistence(timeout: 5), "The More popover container is missing")
        let frame = popover.frame
        let window = app.windows.firstMatch.frame
        let barTop = try XCTUnwrap(barFrames.values.map(\.minY).min())
        XCTAssertGreaterThan(frame.width, 0)
        XCTAssertGreaterThan(frame.height, 0)
        XCTAssertTrue(window.insetBy(dx: -1, dy: -1).contains(frame),
                      "More is clipped outside the window: \(frame), window \(window)")
        XCTAssertLessThanOrEqual(frame.maxY, barTop + 1,
                                "More expanded over the painting bar: \(frame), bar top \(barTop)")
        return frame
    }

    private func dismissMorePopover(_ app: XCUIApplication) {
        XCTAssertFalse(app.buttons["wc-more-close"].exists, "More must not show a Close button")
        let popover = app.descendants(matching: .any)["wc-more-popover"]
        XCTAssertTrue(popover.exists, "More popover is not open before dismissal")
        let win = app.windows.firstMatch.frame
        let popFrame = popover.frame
        let tapOffset: CGVector
        if popFrame.minX > win.minX + 120 {
            tapOffset = CGVector(dx: (win.minX + 60) / max(win.width, 1), dy: 0.5)
        } else if popFrame.minY > win.minY + 180 {
            tapOffset = CGVector(dx: 0.25, dy: max(120, popFrame.minY * 0.52) / max(win.height, 1))
        } else if popFrame.minX > win.minX + 40 {
            tapOffset = CGVector(dx: (win.minX + 20) / max(win.width, 1), dy: 0.35)
        } else {
            tapOffset = CGVector(dx: 0.12, dy: 0.25)
        }
        app.coordinate(withNormalizedOffset: tapOffset).tap()
        let dismissedFirst = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: popover)
        if XCTWaiter.wait(for: [dismissedFirst], timeout: 5) != .completed && popover.exists {
            app.coordinate(withNormalizedOffset: tapOffset).tap()
            let dismissedSecond = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: popover)
            XCTAssertEqual(XCTWaiter.wait(for: [dismissedSecond], timeout: 10), .completed, "More did not dismiss after outside tap")
        }
    }

    private func assertMoreHasNoKeyboard(
        _ app: XCUIApplication,
        since before: [String: Any],
        barFrames: [String: CGRect],
        named name: String
    ) throws {
        var expectedOrder = [
            "wc-more-item-feedback",
            "wc-more-item-privacy",
            "wc-more-item-licenses",
            "wc-more-item-sample",
            "wc-more-item-follow",
            "wc-more-item-firm",
            "wc-more-item-tool",
            "wc-more-item-strength",
            "wc-more-item-paper",
        ]
        if UIDevice.current.userInterfaceIdiom != .pad {
            expectedOrder.append("wc-more-item-wells")
        }
        expectedOrder.append("wc-more-item-clear")
        let feedbackItem = app.buttons["wc-more-item-feedback"]
        let clearItem = app.buttons["wc-more-item-clear"]
        let appeared = feedbackItem.waitForExistence(timeout: 5) || clearItem.waitForExistence(timeout: 2)
        if appeared {
            waitForElementSettled(feedbackItem.exists ? feedbackItem : clearItem, timeout: 5)
        }
        let keyboardAppeared = app.keyboards.firstMatch.waitForExistence(timeout: 1)
        nativeShot(name)
        let status = try attachStudioStatus(app, named: name + ".json")
        XCTAssertTrue(appeared, "More did not open")
        try assertNoKeyboard(since: before, status: status, keyboardAppeared: keyboardAppeared, context: "More")
        let popoverFrame = try assertMorePopoverAboveBar(app, barFrames: barFrames)
        let popover = app.descendants(matching: .any)["wc-more-popover"]
        XCTAssertFalse(app.buttons["wc-more-close"].exists, "More must not show a Close button")
        XCTAssertFalse(popover.navigationBars["More"].exists, "More must not show a More header")
        let window = app.windows.firstMatch.frame
        var reachableCount = 0
        var visibleCount = 0
        var visibleFramesById: [String: CGRect] = [:]
        for itemId in expectedOrder {
            let buttonCandidate = app.buttons[itemId]
            let item = buttonCandidate.exists ? buttonCandidate : app.cells[itemId]
            guard item.exists && item.isHittable else { continue }
            reachableCount += 1
            let itemFrame = item.frame.intersection(window).intersection(popoverFrame)
            guard !itemFrame.isNull && !itemFrame.isEmpty else { continue }
            visibleCount += 1
            visibleFramesById[itemId] = itemFrame
            for (identifier, barFrame) in barFrames {
                let overlap = itemFrame.intersection(barFrame)
                XCTAssertFalse(overlap.width > 1 && overlap.height > 1,
                               "More choice \(itemId) \(itemFrame) overlaps \(identifier) \(barFrame)")
            }
        }
        XCTAssertGreaterThan(reachableCount, 0, "More has no reachable choices")
        XCTAssertGreaterThan(visibleCount, 0, "More has no visible reachable choices inside its popover")
        XCTAssertFalse(app.buttons["wc-more-item-set"].exists,
                       "Set remains in More instead of its own bar control")

        var previousId: String?
        var previousMidY: CGFloat = -.greatestFiniteMagnitude
        for id in expectedOrder {
            guard let frame = visibleFramesById[id] else { continue }
            if let prev = previousId {
                XCTAssertLessThan(previousMidY, frame.midY,
                                  "More order violated: \(prev) (\(previousMidY)) must sit above \(id) (\(frame.midY))")
            }
            previousId = id
            previousMidY = frame.midY
        }
    }

    private func assertNoKeyboard(
        since before: [String: Any],
        status: [String: Any],
        keyboardAppeared: Bool,
        context: String
    ) throws {
        XCTAssertEqual(try XCTUnwrap(before["keyboardBottomInset"] as? Double), 0, accuracy: 1,
                       "The keyboard was already visible before \(context)")
        let beforeEvents = try XCTUnwrap(before["nativeKeyboardEvents"] as? [[String: Any]])
        let lastBefore = beforeEvents.compactMap { ($0["sequence"] as? NSNumber)?.intValue }.max() ?? 0
        let events = try XCTUnwrap(status["nativeKeyboardEvents"] as? [[String: Any]])
        let newEvents = events.filter { (($0["sequence"] as? NSNumber)?.intValue ?? 0) > lastBefore }
        if let first = newEvents.first, let sequence = (first["sequence"] as? NSNumber)?.intValue {
            XCTAssertEqual(sequence, lastBefore + 1, "Keyboard history was truncated during \(context)")
        }
        XCTAssertTrue(newEvents.allSatisfy { (($0["keyboardBottomInset"] as? Double) ?? .infinity) <= 1 },
                      "\(context) raised the software keyboard, even if it has since hidden: \(newEvents)")
        XCTAssertFalse(keyboardAppeared, "\(context) raised the software keyboard: \(status)")
        let inset = try XCTUnwrap(status["keyboardBottomInset"] as? Double)
        XCTAssertEqual(inset, 0, accuracy: 1, "\(context) is still covered by the keyboard")
    }

    private func assertAllWellsVisible(_ app: XCUIApplication) {
        let sheet = app.descendants(matching: .any)["wc-wells-sheet"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5), "The Mixing Wells sheet did not open")
        let windowFrame = app.windows.firstMatch.frame
        let visible = sheet.frame.intersection(windowFrame).insetBy(dx: -1, dy: -1)
        XCTAssertFalse(visible.isNull)
        for index in 0..<6 {
            let well = app.buttons["wc-well-\(index)"]
            XCTAssertTrue(well.waitForExistence(timeout: 5), "Missing well \(index)")
            let wellFrame = well.frame
            XCTAssertGreaterThan(wellFrame.width, 0)
            XCTAssertGreaterThan(wellFrame.height, 0)
            XCTAssertTrue(visible.contains(wellFrame), "Well \(index) is clipped: \(wellFrame), viewport \(visible)")
            XCTAssertTrue(well.isHittable, "Well \(index) cannot be reached")
        }
    }

    private func nativeStatus(_ app: XCUIApplication) -> String {
        let status = app.staticTexts["wc-native-status"]
        return status.exists ? status.label : "no status (the native chrome overlay is not installed)"
    }

    private func waitUntilEnabled(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isEnabled { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    private func waitUntilHittable(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isHittable { return true }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        return false
    }

    private func waitForElementSettled(
        _ element: XCUIElement,
        timeout: TimeInterval = 5,
        settleDelay: TimeInterval = 0.45,
        file: StaticString = #filePath,
        line: UInt = #line
    ) {
        if !element.isHittable {
            XCTAssertTrue(element.waitForExistence(timeout: timeout), "Expected element did not appear", file: file, line: line)
            if !element.isHittable {
                let hittable = XCTNSPredicateExpectation(predicate: NSPredicate(format: "hittable == true"), object: element)
                _ = XCTWaiter.wait(for: [hittable], timeout: timeout)
            }
        }
        let before = element.frame
        RunLoop.current.run(until: Date().addingTimeInterval(settleDelay))
        let after = element.frame
        if before.isEmpty || before.isNull ||
           abs(before.minX - after.minX) > 0.5 ||
           abs(before.minY - after.minY) > 0.5 ||
           abs(before.width - after.width) > 0.5 ||
           abs(before.height - after.height) > 0.5 {
            RunLoop.current.run(until: Date().addingTimeInterval(settleDelay))
        }
    }

    private func isElementVisible(_ element: XCUIElement) -> Bool {
        element.exists && element.isHittable
    }

    private func dismissExactValuesSheet(_ app: XCUIApplication, exact: XCUIElement, kind: String) {
        let exactClose = app.buttons["wc-exact-close"]
        if exactClose.exists && exactClose.isHittable {
            exactClose.tap()
        } else if kind == "ipad" {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.06, dy: 0.2)).tap()
        }
        let goneFirst = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: exact)
        if XCTWaiter.wait(for: [goneFirst], timeout: 3) == .completed {
            RunLoop.current.run(until: Date().addingTimeInterval(0.3))
            return
        }
        for _ in 0..<3 {
            guard exact.exists else { break }
            let grabber = exact.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.02))
            let bottom = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.94))
            grabber.press(forDuration: 0.04, thenDragTo: bottom, withVelocity: .fast, thenHoldForDuration: 0.0)
            let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: exact)
            if XCTWaiter.wait(for: [gone], timeout: 3) == .completed {
                break
            }
        }
        XCTAssertFalse(exact.exists, "Exact values sheet did not dismiss before reopening")
        RunLoop.current.run(until: Date().addingTimeInterval(0.3))
    }

    private func dismissAppleKeyboardTipIfNeeded(in app: XCUIApplication? = nil, checkSpringBoard: Bool = false) {
        let tipPredicate = NSPredicate(
            format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@ OR label CONTAINS[c] %@",
            "sliding your finger", "Speed up your typing", "Slide to Type"
        )
        var targets: [XCUIApplication] = [app ?? XCUIApplication()]
        if checkSpringBoard {
            targets.append(XCUIApplication(bundleIdentifier: "com.apple.springboard"))
        }
        for target in targets {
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
            let anyContinue = target.buttons.matching(
                NSPredicate(format: "label ==[c] %@", "Continue")
            ).firstMatch
            if anyContinue.exists && anyContinue.isHittable {
                anyContinue.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.35))
                return
            }
        }
    }

    private func nativeShot(_ name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    private func waitForBridgeStatus(
        in element: XCUIElement,
        timeout: TimeInterval,
        failureName: String? = nil,
        predicate: ([String: Any]) -> Bool
    ) throws -> [String: Any] {
        let deadline = Date().addingTimeInterval(timeout)
        var lastParsed: [String: Any] = [:]
        while Date() < deadline {
            if element.exists, let raw = element.value as? String,
               let data = raw.data(using: .utf8),
               let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                lastParsed = dict
                if predicate(dict) {
                    return dict
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }
        if let failureName {
            nativeShot(failureName + "-failed")
            let bytes = try JSONSerialization.data(withJSONObject: lastParsed, options: [.prettyPrinted, .sortedKeys])
            let attachment = XCTAttachment(string: String(decoding: bytes, as: UTF8.self))
            attachment.name = failureName + "-failed.json"
            attachment.lifetime = .keepAlways
            add(attachment)
        }
        XCTFail("Timed out waiting for Watercolor bridge state; last state: \(lastParsed)")
        return lastParsed
    }

    private func saveScreenshot(named name: String) {
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testBrushesColorsUndoRedoClearReopenAndFailurePaths() throws {
        executionTimeAllowance = 600
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"

        let app = XCUIApplication()
        app.launchArguments = [
            "-UITestMode",
            "-UITestAutoSave",
            "-WatercolorSwitchNativeInterface",
            "-UITestCleanState",
            "-UITestScenarioProbes",
        ]
        XCUIDevice.shared.orientation = .portrait
        app.launch()
        defer { app.terminate() }

        let colorButton = app.buttons["wc-color"]
        XCTAssertTrue(colorButton.waitForExistence(timeout: 150), "Studio bar did not appear: \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-flows-ready")
        let statusElement = app.otherElements["watercolor-uitest-status"]
        XCTAssertTrue(statusElement.waitForExistence(timeout: 10))

        let brushButton = app.buttons["wc-brush"]
        XCTAssertTrue(brushButton.waitForExistence(timeout: 10))
        brushButton.tap()
        let brushTray = app.descendants(matching: .any)["wc-brushes"]
        XCTAssertTrue(brushTray.waitForExistence(timeout: 10))
        let unlockedBrushIds = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND value != %@", "native-option-brush-", "Rapier exclusive"
        )).allElementsBoundByIndex.map(\.identifier).filter { !$0.isEmpty }
        XCTAssertGreaterThan(unlockedBrushIds.count, 0)
        for brushId in unlockedBrushIds {
            if !brushTray.exists {
                brushButton.tap()
                XCTAssertTrue(brushTray.waitForExistence(timeout: 5))
            }
            let item = app.buttons[brushId].firstMatch
            if item.waitForExistence(timeout: 3) && item.isHittable {
                item.tap()
                RunLoop.current.run(until: Date().addingTimeInterval(0.15))
            }
        }
        if brushTray.exists {
            brushButton.tap()
            RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        }

        colorButton.tap()
        let swatchTray = app.descendants(matching: .any)["wc-tray"]
        XCTAssertTrue(swatchTray.waitForExistence(timeout: 10))
        let unlockedPigmentIds = app.buttons.matching(NSPredicate(
            format: "identifier BEGINSWITH %@ AND value != %@", "native-option-pigment-", "Rapier exclusive"
        )).allElementsBoundByIndex.map(\.identifier).filter { !$0.isEmpty }
        XCTAssertGreaterThan(unlockedPigmentIds.count, 0)
        for pigmentId in unlockedPigmentIds {
            let pigment = app.buttons[pigmentId].firstMatch
            if pigment.exists && pigment.isHittable {
                pigment.tap()
            }
        }
        colorButton.tap()
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))

        let toolMenuBtn = app.buttons["wc-tool-menu"]
        XCTAssertTrue(toolMenuBtn.waitForExistence(timeout: 10))
        toolMenuBtn.tap()
        let penById = app.buttons["wc-tool-option-brush"]
        let penChoice = penById.waitForExistence(timeout: 6) ? penById : app.buttons["Pen"].firstMatch
        if !penChoice.exists {
            toolMenuBtn.tap()
            XCTAssertTrue(
                penById.waitForExistence(timeout: 6) || app.buttons["Pen"].firstMatch.waitForExistence(timeout: 2),
                "Pen missing from Watercolor tool menu"
            )
        }
        let resolvedPenChoice = penById.exists ? penById : app.buttons["Pen"].firstMatch
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        resolvedPenChoice.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-pen-selected") { status in
            let activeTool = status["drawTool"] as? String
            return activeTool == "brush" || activeTool == "pen"
        }
        XCTAssertTrue(
            app.buttons["wc-pen-mode"].waitForExistence(timeout: 5),
            "Native Pen mode pill missing after selecting Pen"
        )
        XCTAssertTrue(
            toolMenuBtn.label.localizedCaseInsensitiveContains("Pen"),
            "Top tool menu label did not switch to Pen, got: \(toolMenuBtn.label)"
        )
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))

        let strokeStart = app.coordinate(withNormalizedOffset: CGVector(dx: 0.28, dy: 0.44))
        let strokeEnd = app.coordinate(withNormalizedOffset: CGVector(dx: 0.70, dy: 0.54))
        strokeStart.press(forDuration: 0.08, thenDragTo: strokeEnd)

        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-pen-stroke") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }

        let undo = app.buttons["wc-undo"]
        let redo = app.buttons["wc-redo"]
        XCTAssertTrue(waitUntilEnabled(undo, timeout: 10))
        undo.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-undo") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? -1) == 0
        }
        XCTAssertTrue(waitUntilEnabled(redo, timeout: 10))
        redo.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-redo") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }

        let more = app.buttons["wc-more"]
        more.tap()
        let firstClearItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(firstClearItem.exists && firstClearItem.isHittable)
        firstClearItem.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-clear-ask-1") { status in
            (status["confirmOpen"] as? Bool) == true
        }
        let cancelBtn = nativeAlertButton(app, label: "Cancel", timeout: 3)
        if cancelBtn.exists && cancelBtn.isHittable {
            cancelBtn.tap()
        } else {
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.2, dy: 0.25)).tap()
        }
        let afterCancel = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-clear-cancel") { status in
            (status["confirmOpen"] as? Bool) == false
        }
        XCTAssertGreaterThanOrEqual((afterCancel["shapesCount"] as? NSNumber)?.intValue ?? 0, 1)

        more.tap()
        let secondClearItem = waitForMoreItem(app, "wc-more-item-clear", timeout: 5)
        XCTAssertTrue(secondClearItem.exists && secondClearItem.isHittable)
        secondClearItem.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-clear-ask-2") { status in
            (status["confirmOpen"] as? Bool) == true
        }
        let confirmClearBtn = nativeAlertButton(app, label: "Clear", timeout: 5)
        XCTAssertTrue(confirmClearBtn.waitForExistence(timeout: 5))
        confirmClearBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-clear-confirmed") { status in
            (status["confirmOpen"] as? Bool) == false &&
            ((status["shapesCount"] as? NSNumber)?.intValue ?? -1) == 0
        }

        XCTAssertTrue(waitUntilEnabled(undo, timeout: 10))
        undo.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-restore-before-save") { status in
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }

        RunLoop.current.run(until: Date().addingTimeInterval(0.25))
        let docMenu = app.buttons["wc-document"]
        XCTAssertTrue(waitUntilHittable(docMenu, timeout: 10), "Document menu control is not reachable")
        waitForElementSettled(docMenu, timeout: 5)

        func readStatusDict() -> [String: Any] {
            guard statusElement.exists,
                  let raw = statusElement.value as? String,
                  let data = raw.data(using: .utf8),
                  let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return [:]
            }
            return dict
        }

        func isNativeContextMenuPresented() -> Bool {
            let diag = readStatusDict()["uiTestProbeDiagnostics"] as? [String: Any]
            let presented = (diag?["presentedController"] as? String) ?? ""
            return presented.localizedCaseInsensitiveContains("ContextMenu")
        }

        let timelapseButton = app.buttons["wc-doc-option-timelapse"]
        let timelapseMenuItem = app.menuItems["wc-doc-option-timelapse"]
        let saveButton = app.buttons["wc-doc-export-ora"]
        let saveMenuItem = app.menuItems["wc-doc-export-ora"]

        func isDocumentMenuOpen() -> Bool {
            isNativeContextMenuPresented() || timelapseButton.exists || timelapseMenuItem.exists
        }

        func openDocumentMenuAndTapSave(useCoordinateTap: Bool) {
            if isDocumentMenuOpen() {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.25)).tap()
                let resetDeadline = Date().addingTimeInterval(2.5)
                while Date() < resetDeadline {
                    if !isDocumentMenuOpen() {
                        break
                    }
                    RunLoop.current.run(until: Date().addingTimeInterval(0.2))
                }
            }

            docMenu.tap()
            let saveSubmenu = app.buttons.matching(
                NSPredicate(format: "label == %@ AND identifier != %@", "Save", "wc-document")
            ).firstMatch
            if !saveButton.waitForExistence(timeout: 2) && !saveMenuItem.exists {
                if !saveSubmenu.waitForExistence(timeout: 5) {
                    docMenu.tap()
                    XCTAssertTrue(
                        saveSubmenu.waitForExistence(timeout: 5) || saveButton.waitForExistence(timeout: 2) || saveMenuItem.exists,
                        "Document menu Save option did not appear"
                    )
                }
                if saveSubmenu.exists && !saveButton.exists && !saveMenuItem.exists {
                    saveSubmenu.tap()
                }
                XCTAssertTrue(
                    saveButton.waitForExistence(timeout: 5) || saveMenuItem.waitForExistence(timeout: 2),
                    "Document menu Save option did not appear"
                )
            }
            let saveOption = saveButton.exists ? saveButton : saveMenuItem
            XCTAssertTrue(saveOption.isEnabled, "Document menu Save option is disabled")
            waitForElementSettled(saveOption, timeout: 4)
            if useCoordinateTap {
                let saveFrame = saveOption.frame
                if !saveFrame.isNull && !saveFrame.isEmpty {
                    app.coordinate(withNormalizedOffset: .zero)
                        .withOffset(CGVector(dx: saveFrame.midX, dy: saveFrame.midY))
                        .tap()
                    return
                }
            }
            saveOption.tap()
        }

        openDocumentMenuAndTapSave(useCoordinateTap: false)
        let invokeDeadline = Date().addingTimeInterval(6.0)
        var saveDispatched = false
        while Date() < invokeDeadline {
            let dict = readStatusDict()
            if (dict["lastControlInvokeId"] as? String) == "save" ||
               (dict["lastSaveStatus"] as? String) == "confirmed" ||
               (dict["boundDocumentName"] as? String) == "Painting.ora" {
                saveDispatched = true
                break
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        if !saveDispatched {
            openDocumentMenuAndTapSave(useCoordinateTap: true)
        }
        _ = try waitForBridgeStatus(in: statusElement, timeout: 20, failureName: "\(kind)-flows-saved") { status in
            (status["lastSaveStatus"] as? String) == "confirmed" &&
            (status["boundDocumentName"] as? String) == "Painting.ora"
        }

        let naturalDismissDeadline = Date().addingTimeInterval(2.5)
        while Date() < naturalDismissDeadline {
            if !isDocumentMenuOpen() {
                break
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        for _ in 0..<2 {
            guard isDocumentMenuOpen() else { break }
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.25)).tap()
            let dismissStepDeadline = Date().addingTimeInterval(2.5)
            while Date() < dismissStepDeadline {
                if !isDocumentMenuOpen() {
                    break
                }
                RunLoop.current.run(until: Date().addingTimeInterval(0.2))
            }
        }
        RunLoop.current.run(until: Date().addingTimeInterval(0.25))

        let reopenBtn = app.buttons["uitest-reopen-saved"]
        func reopenProbeDiagnostic() -> String {
            let reopenFrame = reopenBtn.frame
            let firstWinFrame = app.windows.firstMatch.frame
            let diag = readStatusDict()["uiTestProbeDiagnostics"] ?? "none"
            return "exists=\(reopenBtn.exists) hittable=\(reopenBtn.isHittable) frame=\(reopenFrame) window=\(firstWinFrame) nativeDiag=\(diag)"
        }
        XCTAssertTrue(
            waitUntilHittable(reopenBtn, timeout: 10),
            "Reopen probe button is not reachable after Save (\(reopenProbeDiagnostic()))"
        )
        reopenBtn.tap()
        let reopenInvokeDeadline = Date().addingTimeInterval(5.0)
        var reopenDispatched = false
        while Date() < reopenInvokeDeadline {
            if statusElement.exists,
               let raw = statusElement.value as? String,
               let data = raw.data(using: .utf8),
               let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
                if (dict["lastControlInvokeId"] as? String) == "new" ||
                   (dict["lastCompletedIntakeName"] as? String) == "Painting.ora" {
                    reopenDispatched = true
                    break
                }
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        if !reopenDispatched {
            reopenBtn.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        let reopened = try waitForBridgeStatus(in: statusElement, timeout: 20, failureName: "\(kind)-flows-reopened") { status in
            (status["lastCompletedIntakeName"] as? String) == "Painting.ora" &&
            (status["boundDocumentName"] as? String) == "Painting.ora" &&
            ((status["shapesCount"] as? NSNumber)?.intValue ?? 0) >= 1
        }
        XCTAssertEqual(reopened["boundDocumentName"] as? String, "Painting.ora")

        let dismissBtn = app.buttons["wc-notice-dismiss"]

        let openEmptyBtn = app.buttons["uitest-open-empty"]
        XCTAssertTrue(waitUntilHittable(openEmptyBtn, timeout: 10))
        openEmptyBtn.tap()
        let emptyStatus = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-empty") { status in
            (status["localNoticeMessage"] as? String) == "That file is empty."
        }
        XCTAssertEqual(emptyStatus["localNoticeMessage"] as? String, "That file is empty.")
        XCTAssertTrue(dismissBtn.waitForExistence(timeout: 5))
        dismissBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-empty-dismissed") { status in
            ((status["localNoticeMessage"] as? String) ?? "").isEmpty
        }

        let openUnsupportedBtn = app.buttons["uitest-open-unsupported"]
        XCTAssertTrue(waitUntilHittable(openUnsupportedBtn, timeout: 10))
        openUnsupportedBtn.tap()
        let unsupportedStatus = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-unsupported") { status in
            (status["localNoticeMessage"] as? String) == "Watercolor cannot open this kind of file."
        }
        XCTAssertEqual(unsupportedStatus["localNoticeMessage"] as? String, "Watercolor cannot open this kind of file.")
        XCTAssertTrue(dismissBtn.waitForExistence(timeout: 5))
        dismissBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-unsupported-dismissed") { status in
            ((status["localNoticeMessage"] as? String) ?? "").isEmpty
        }

        let fullDiskBtn = app.buttons["uitest-save-fulldisk"]
        XCTAssertTrue(waitUntilHittable(fullDiskBtn, timeout: 10))
        fullDiskBtn.tap()
        let fullDiskStatus = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-fulldisk") { status in
            (status["localNoticeMessage"] as? String) == "Storage is full. Free up space and try saving again."
        }
        XCTAssertEqual(
            fullDiskStatus["localNoticeMessage"] as? String,
            "Storage is full. Free up space and try saving again."
        )
        XCTAssertTrue(dismissBtn.waitForExistence(timeout: 5))
        dismissBtn.tap()
        _ = try waitForBridgeStatus(in: statusElement, timeout: 10, failureName: "\(kind)-flows-fulldisk-dismissed") { status in
            ((status["localNoticeMessage"] as? String) ?? "").isEmpty
        }

        let open48MPBtn = app.buttons["uitest-open-48mp"]
        XCTAssertTrue(waitUntilHittable(open48MPBtn, timeout: 10))
        open48MPBtn.tap()
        let photoStatus = try waitForBridgeStatus(in: statusElement, timeout: 30, failureName: "\(kind)-flows-48mp") { status in
            (status["lastCompletedIntakeName"] as? String) == "uitest-48mp.jpg" &&
            (status["readyState"] as? String) == "complete" &&
            (status["pageLoaded"] as? Bool) == true
        }
        XCTAssertEqual(photoStatus["boundDocumentName"] as? String, "")
    }

    func testAccessibilityDynamicTypeStudioChromeAndSheetsStayReachable() throws {
        executionTimeAllowance = 480
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"

        XCUIDevice.shared.orientation = .portrait
        let app = XCUIApplication()
        app.launchArguments = [
            "-UITestMode",
            "-UITestCleanState",
            "-WatercolorSwitchNativeInterface",
            "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityExtraExtraExtraLarge",
        ]
        app.launch()
        defer { app.terminate() }

        XCTAssertTrue(app.buttons["wc-color"].waitForExistence(timeout: 120),
                      "Studio bar did not appear under AX5 Dynamic Type: \(nativeStatus(app))")
        _ = try waitForStudioAtRest(app, named: "\(kind)-ax5-settled")

        let winFrame = app.windows.firstMatch.frame.insetBy(dx: -2, dy: -2)
        for identifier in ["wc-tool-menu", "wc-layers", "wc-document", "wc-brush", "wc-color", "wc-size", "wc-undo", "wc-more"] {
            let element = identifier == "wc-size" ? sizeControl(app) : app.buttons[identifier]
            XCTAssertTrue(element.exists, "Missing \(identifier) under AX5 Dynamic Type")
            XCTAssertTrue(winFrame.contains(element.frame),
                          "\(identifier) clipped outside window under AX5 Dynamic Type: \(element.frame) in \(winFrame)")
            XCTAssertGreaterThanOrEqual(element.frame.height, 43,
                                        "\(identifier) shorter than 44pt HIG target under AX5: \(element.frame)")
        }
        nativeShot("\(kind)-ax5-01-studio")

        app.buttons["wc-brush"].tap()
        let angleChip = app.buttons["wc-brush-angle-chip"]
        XCTAssertTrue(angleChip.waitForExistence(timeout: 5), "Brush angle chip missing in brush tray under AX5")
        angleChip.tap()
        let angleSheet = app.descendants(matching: .any)["wc-angle-sheet"]
        XCTAssertTrue(angleSheet.waitForExistence(timeout: 5), "Angle dial sheet did not open under AX5")
        XCTAssertTrue(app.descendants(matching: .any)["wc-angle-dial"].exists)
        XCTAssertTrue(app.descendants(matching: .any)["wc-angle-mode"].exists)
        nativeShot("\(kind)-ax5-02-angle-sheet")
        let angleDone = app.buttons["wc-angle-sheet-done"]
        if angleDone.exists && angleDone.isHittable { angleDone.tap() } else { app.swipeDown(velocity: .fast) }
        RunLoop.current.run(until: Date().addingTimeInterval(0.5))

        let sizePill = sizeControl(app)
        sizePill.tap()
        let exact = app.descendants(matching: .any)["wc-exact"]
        XCTAssertTrue(exact.waitForExistence(timeout: 5), "Exact values sheet did not open under AX5")
        try openAdvancedInExactValues(app, exact: exact)
        let waterSlider = app.sliders["wc-exact-water"]
        scrollToHittable(waterSlider, in: exact, app: app, allowReverse: false)
        XCTAssertTrue(waterSlider.waitForExistence(timeout: 5), "Water slider missing in Advanced under AX5")
        let findMixBtn = app.buttons["wc-adv-find-mix"]
        scrollToHittable(findMixBtn, in: exact, app: app, maxSwipes: 10, allowReverse: false)
        XCTAssertTrue(findMixBtn.exists, "Find mix missing in Advanced under AX5")
        assertInsideSafeArea(findMixBtn, in: app, named: "wc-adv-find-mix-ax5")
        nativeShot("\(kind)-ax5-03-exact-advanced")
        dismissExactValuesSheet(app, exact: exact, kind: kind)

        let docMenu = app.buttons["wc-document"]
        XCTAssertTrue(waitUntilHittable(docMenu, timeout: 5))
        docMenu.tap()
        let timelapseByLabel = app.buttons.matching(NSPredicate(format: "label == %@", "Time-lapse")).firstMatch
        let timelapseTarget = timelapseByLabel.waitForExistence(timeout: 5)
            ? timelapseByLabel
            : app.menuItems["wc-doc-option-timelapse"]
        XCTAssertTrue(timelapseTarget.waitForExistence(timeout: 5), "Time-lapse missing in document menu under AX5")
        timelapseTarget.tap()
        let timelapseSheet = app.descendants(matching: .any)["wc-timelapse-sheet"]
        XCTAssertTrue(timelapseSheet.waitForExistence(timeout: 5), "Time-lapse sheet did not open under AX5")
        let makeVideoBtn = app.buttons["wc-timelapse-make"]
        scrollToHittable(makeVideoBtn, in: timelapseSheet, app: app, allowReverse: false)
        XCTAssertTrue(makeVideoBtn.exists && makeVideoBtn.isHittable, "Make video button not reachable under AX5")
        nativeShot("\(kind)-ax5-04-timelapse")
        app.buttons["wc-timelapse-close"].tap()
    }
}
