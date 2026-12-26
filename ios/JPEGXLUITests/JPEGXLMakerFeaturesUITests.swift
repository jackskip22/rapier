// SPDX-License-Identifier: MIT
import Foundation
import XCTest

final class JPEGXLMakerFeaturesUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
        }
    }

    @MainActor
    func testAnimationMakerFromPhotosAndVideo() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLSampleMaker"])
        app.launch()

        let makeButton = app.buttons["jxl-maker-make"]
        XCTAssertTrue(makeButton.waitForExistence(timeout: 30), "Animated maker did not load sample frames")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-20-maker-strip")

        let boomerang = app.buttons["jxl-maker-act-boomerang"]
        if boomerang.waitForExistence(timeout: 5) {
            boomerang.tap()
        }

        let advanced = app.descendants(matching: .any)["jxl-maker-advanced"].firstMatch
        if advanced.waitForExistence(timeout: 5) {
            advanced.tap()
            sleep(1)
            saveScreenshot(named: "\(kind)-jxl-21-maker-advanced")
            advanced.tap()
        }

        makeButton.tap()
        let afterNote = app.staticTexts["jxl-maker-after-note"]
        XCTAssertTrue(afterNote.waitForExistence(timeout: 120), "Animated JPEG XL did not finish encoding")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-22-maker-made")

        app.terminate()
        let videoApp = XCUIApplication()
        videoApp.configureJXLTest(["-JXLSampleMakerVideo"])
        videoApp.launch()

        let trimWebView = videoApp.webViews["jxl-video-trim-webview"].firstMatch
        if !trimWebView.waitForExistence(timeout: 30) {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-webview",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("Shared video trim web view did not appear")
            return
        }

        let trimDone = trimWebView.buttons.matching(
            NSPredicate(format: "label ==[c] %@ OR title ==[c] %@", "Done", "Done")
        ).firstMatch
        if !trimDone.waitForExistence(timeout: 30) {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-done",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("Shared video trim sheet Done button did not appear")
            return
        }
        let trimStartHandle = trimWebView.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS[c] %@", "Trim start")
        ).firstMatch
        let trimEndHandle = trimWebView.descendants(matching: .any).matching(
            NSPredicate(format: "label CONTAINS[c] %@", "Trim end")
        ).firstMatch
        XCTAssertTrue(trimStartHandle.waitForExistence(timeout: 5), "Trim start handle must be visible when trim sheet opens")
        XCTAssertTrue(trimEndHandle.waitForExistence(timeout: 5), "Trim end handle must be visible when trim sheet opens")

        attachTrimDebugDescriptions(
            named: "\(kind)-jxl-23-maker-video-clip",
            app: videoApp,
            webView: trimWebView
        )

        guard let res360 = waitForTrimToggleControl(in: trimWebView, label: "360p", timeout: 10) else {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-360p",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("Shared resolution bar 360p control did not appear")
            return
        }

        guard waitForTrimToggleControl(in: trimWebView, label: "Original", timeout: 5) != nil else {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-original",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("Shared resolution bar Original control did not appear")
            return
        }

        guard waitForTrimCreditLink(in: trimWebView, containing: "shrinker.video", timeout: 10) != nil else {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-credit-link",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("powered by shrinker.video credit link did not appear")
            return
        }

        let poweredByText = trimWebView.descendants(matching: .any).matching(
            NSPredicate(
                format: "label CONTAINS[c] %@ OR title CONTAINS[c] %@ OR value CONTAINS[c] %@",
                "powered by",
                "powered by",
                "powered by"
            )
        ).firstMatch
        if !poweredByText.waitForExistence(timeout: 5) {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-powered-by",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("powered by credit text did not appear")
            return
        }
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-23-maker-video-clip")

        let nudgeStartLater = trimWebView.buttons.matching(
            NSPredicate(format: "label ==[c] %@ OR title ==[c] %@", "Move start later", "Move start later")
        ).firstMatch
        if !nudgeStartLater.waitForExistence(timeout: 5) {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-nudge",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("Trim start nudge button did not appear")
            return
        }
        nudgeStartLater.tap()
        if !res360.isHittable {
            trimWebView.swipeUp()
        }
        if res360.isHittable {
            res360.tap()
        } else {
            res360.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        trimDone.tap()

        let videoMake = videoApp.buttons["jxl-maker-make"]
        if !videoMake.waitForExistence(timeout: 30) {
            attachTrimDebugDiagnostics(
                named: "\(kind)-jxl-23-maker-video-clip-no-strip",
                app: videoApp,
                webView: trimWebView
            )
            XCTFail("Video frames did not land in strip")
            return
        }
        let summary = videoApp.staticTexts["jxl-maker-summary"]
        XCTAssertTrue(summary.waitForExistence(timeout: 10), "Video strip summary did not appear")
        XCTAssertTrue(
            summary.label.contains("480 \u{00D7} 360"),
            "Expected chosen 360p resolution (480 × 360) in strip summary, got: \(summary.label)"
        )
        let summaryParts = summary.label.components(separatedBy: " \u{00B7} ")
        if summaryParts.count >= 2,
           let secondsText = summaryParts[1].split(separator: " ").first,
           let trimmedSeconds = Double(secondsText) {
            XCTAssertGreaterThan(trimmedSeconds, 0.3, "Expected trimmed clip > 0.3 s, got \(summary.label)")
            XCTAssertLessThan(trimmedSeconds, 1.5, "Expected +1 s trim to shorten ~2 s clip below 1.5 s, got \(summary.label)")
        } else {
            XCTFail("Could not parse trimmed duration from strip summary: \(summary.label)")
        }
        videoMake.tap()

        let videoAfter = videoApp.staticTexts["jxl-maker-after-note"]
        XCTAssertTrue(videoAfter.waitForExistence(timeout: 120), "Video animated JPEG XL did not finish encoding")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-24-maker-video-made")
    }

    @MainActor
    func testViewerPlaysAnimatedJXLAndShowsHDRInPhotoScreen() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let animApp = XCUIApplication()
        animApp.configureJXLTest(["-JXLSampleViewerAnimated"])
        animApp.launch()

        let firstCell = animApp.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(firstCell.waitForExistence(timeout: 45), "Animated sample encode did not return within 45 s")
        if (firstCell.value as? String) == "Failed" {
            saveScreenshot(named: "\(kind)-jxl-30-viewer-animated-failed")
            XCTFail("Animated sample encode failed; its reason is on the photo in \(kind)-jxl-30-viewer-animated-failed")
            return
        }
        firstCell.tap()

        let fullPhoto = animApp.images["jxl-photo-full"]
        XCTAssertTrue(fullPhoto.waitForExistence(timeout: 20), "Animated JPEG XL did not open in photo screen")
        let playToggle = animApp.buttons["jxl-viewer-play-toggle"]
        XCTAssertTrue(playToggle.waitForExistence(timeout: 20), "Animated JPEG XL playback controls did not appear")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-30-viewer-animated")

        animApp.terminate()
        let hdrApp = XCUIApplication()
        hdrApp.configureJXLTest(["-JXLSampleViewerHDR"])
        hdrApp.launch()

        let brief = jxlConversionEnd(hdrApp)
        XCTAssertTrue(brief.waitForExistence(timeout: 90), "HDR sample did not finish converting")
        let hdrCell = hdrApp.buttons.matching(identifier: "jxl-photo").firstMatch
        XCTAssertTrue(hdrCell.waitForExistence(timeout: 15))
        hdrCell.tap()

        let hdrFull = hdrApp.images["jxl-photo-full"]
        XCTAssertTrue(hdrFull.waitForExistence(timeout: 20), "HDR JPEG XL did not open in photo screen")
        let hdrBadge = hdrApp.staticTexts["jxl-viewer-hdr-badge"]
        XCTAssertTrue(hdrBadge.waitForExistence(timeout: 20), "HDR badge did not appear for HDR JPEG XL")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-31-viewer-hdr")
    }

    @MainActor
    func testGlitchRingAdjustmentAndCapture() throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLSampleGlitch"])
        app.launch()

        let ring = app.descendants(matching: .any)["jxl-glitch-ring"].firstMatch
        XCTAssertTrue(ring.waitForExistence(timeout: 30), "Glitch adjustment ring did not mount")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-40-glitch-ring")

        let start = ring.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.50))
        let end = ring.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.22))
        start.press(forDuration: 0.12, thenDragTo: end)
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-41-glitch-dragged")

        let openCapture = app.buttons["jxl-glitch-open-capture"]
        XCTAssertTrue(openCapture.waitForExistence(timeout: 10))
        openCapture.tap()

        let runCapture = app.buttons["jxl-glitch-capture-go"]
        XCTAssertTrue(runCapture.waitForExistence(timeout: 10))
        runCapture.tap()

        let saveJXL = app.buttons["jxl-glitch-save-jxl"]
        XCTAssertTrue(saveJXL.waitForExistence(timeout: 90), "Glitch capture did not finish encoding")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-42-glitch-captured")
    }

    @MainActor
    func testScenePanoramaCreatorLightAndDark() throws {
        try runPanoramaCreatorFlow(darkMode: false)
        try runPanoramaCreatorFlow(darkMode: true)
    }

    @MainActor
    func testOwedRuleIPhoneLaunchTabOrderAndSceneNavigation() throws {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        XCUIDevice.shared.orientation = .portrait

        let app = XCUIApplication()
        app.configureJXLTest(["-JXLResetPreferences", "-UITestMode"])
        app.launch()

        let libraryChoose = app.buttons["Choose Photos"].firstMatch
        XCTAssertTrue(libraryChoose.waitForExistence(timeout: 25), "Default Library tab did not appear on launch")

        assertTabOrder(in: app, isPad: isPad)
        if !isPad {
            let tabBar = app.tabBars.firstMatch
            XCTAssertTrue(tabBar.waitForExistence(timeout: 5))
            XCTAssertEqual(tabBar.buttons.count, 4)
            tabBar.buttons["Scene"].firstMatch.tap()
        } else {
            app.buttons["Scene"].firstMatch.tap()
        }

        XCTAssertTrue(app.staticTexts["Panorama"].waitForExistence(timeout: 15), "Scene Panorama Creator title missing")
        XCTAssertTrue(app.buttons["jxl-scene-choose-photos"].waitForExistence(timeout: 10), "Scene Choose Photos intake button missing")
        XCTAssertTrue(app.buttons["jxl-scene-open-files"].waitForExistence(timeout: 10), "Scene Open Files intake button missing")

        app.terminate()
    }

    @MainActor
    private func runPanoramaCreatorFlow(darkMode: Bool) throws {
        let kind = UIDevice.current.userInterfaceIdiom == .pad ? "ipad" : "iphone"
        let suffix = darkMode ? "-dark" : ""
        let themeArg = darkMode ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"
        XCUIDevice.shared.orientation = .portrait

        let sampleDir = try XCTUnwrap(
            Bundle(for: Self.self).url(forResource: "PanoramaSample", withExtension: nil),
            "PanoramaSample must be present in JPEGXLUITests bundle"
        )

        let emptyApp = XCUIApplication()
        emptyApp.configureJXLTest(["-JXLSampleSceneEmpty", themeArg])
        emptyApp.launch()

        let chooseBtn = emptyApp.buttons["jxl-scene-choose-photos"]
        XCTAssertTrue(chooseBtn.waitForExistence(timeout: 30), "Scene empty state did not mount")

        assertTabOrder(in: emptyApp, isPad: kind == "ipad")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-50-scene-empty\(suffix)")
        emptyApp.terminate()

        let app = XCUIApplication()
        app.configureJXLTest([
            "-JXLSampleSceneChoosing",
            "-JXLSampleSceneDir", sampleDir.path,
            themeArg
        ])
        app.launch()

        let stitchGo = app.buttons["jxl-scene-stitch-go"]
        XCTAssertTrue(stitchGo.waitForExistence(timeout: 30), "Choosing photos sheet did not open")
        let enableDeadline = Date().addingTimeInterval(20)
        while Date() < enableDeadline && !stitchGo.isEnabled {
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        }
        XCTAssertTrue(stitchGo.isEnabled, "Sample photos did not load into choosing sheet")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-51-scene-choosing\(suffix)")

        stitchGo.tap()
        let lookAroundTile = app.buttons["jxl-scene-look-around"]
        XCTAssertTrue(lookAroundTile.waitForExistence(timeout: 90), "Stitched panorama did not appear")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-52-scene-panorama\(suffix)")

        if kind == "ipad" {
            let heroPreview = app.descendants(matching: .any)["jxl-scene-preview"].firstMatch
            XCTAssertTrue(heroPreview.waitForExistence(timeout: 10), "iPad hero Look Around stage missing")
            XCTAssertGreaterThan(
                heroPreview.frame.height,
                400,
                "iPad hero Look Around stage should fill the left column, got height \(heroPreview.frame.height)"
            )
            let heroFrom = heroPreview.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.50))
            let heroTo = heroPreview.coordinate(withNormalizedOffset: CGVector(dx: 0.40, dy: 0.50))
            heroFrom.press(forDuration: 0.08, thenDragTo: heroTo)
            let heroReset = app.buttons["jxl-scene-hero-reset"]
            XCTAssertTrue(heroReset.waitForExistence(timeout: 10), "Dragging iPad hero Look Around did not pan live view")
            heroReset.tap()
        }

        lookAroundTile.tap()
        let panoSurface = app.descendants(matching: .any)["jxl-scene-pano-surface"].firstMatch
        XCTAssertTrue(panoSurface.waitForExistence(timeout: 30), "Look Around sheet did not open")
        let dragFrom = panoSurface.coordinate(withNormalizedOffset: CGVector(dx: 0.62, dy: 0.50))
        let dragTo = panoSurface.coordinate(withNormalizedOffset: CGVector(dx: 0.40, dy: 0.50))
        dragFrom.press(forDuration: 0.08, thenDragTo: dragTo)
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-53-scene-look-around\(suffix)")

        let panoDone = app.buttons["jxl-scene-pano-done"]
        XCTAssertTrue(panoDone.waitForExistence(timeout: 10), "Look Around Done button missing")
        panoDone.tap()

        let littlePlanetTile = app.buttons["jxl-scene-little-planet"]
        XCTAssertTrue(littlePlanetTile.waitForExistence(timeout: 15), "Little Planet button missing")
        littlePlanetTile.tap()
        let planetSurface = app.descendants(matching: .any)["jxl-scene-planet-surface"].firstMatch
        XCTAssertTrue(planetSurface.waitForExistence(timeout: 30), "Little Planet sheet did not open")
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-54-scene-little-planet\(suffix)")

        let planetDone = app.buttons["jxl-scene-planet-done"]
        XCTAssertTrue(planetDone.waitForExistence(timeout: 10), "Little Planet Done button missing")
        planetDone.tap()

        let saveButton = app.buttons["jxl-scene-save"]
        XCTAssertTrue(saveButton.waitForExistence(timeout: 15), "Save JPEG XL button missing")
        saveButton.tap()

        let openRowButton = app.buttons["jxl-scene-row-open-0"]
        let noteLabel = app.staticTexts["jxl-scene-row-note-0"]
        if !openRowButton.waitForExistence(timeout: 120) {
            let note = noteLabel.exists ? noteLabel.label : "no row note"
            saveScreenshot(named: "\(kind)-jxl-55-scene-save-stuck\(suffix)")
            XCTFail("Panorama JPEG XL save did not complete in 120 s; row note: \(note)")
            return
        }
        XCTAssertTrue(noteLabel.waitForExistence(timeout: 10), "Saved panorama note missing")
        XCTAssertTrue(
            noteLabel.label.contains("KB") || noteLabel.label.contains("MB"),
            "Expected saved file size in note, got: \(noteLabel.label)"
        )
        sleep(1)
        saveScreenshot(named: "\(kind)-jxl-55-scene-saved\(suffix)")
    }

    @MainActor
    private func assertTabOrder(in app: XCUIApplication, isPad: Bool) {
        let names = ["Library", "Animated", "Scene", "Glitch"]
        let useTabBar = !isPad && app.tabBars.firstMatch.waitForExistence(timeout: 5)
        let container: XCUIElementQuery = useTabBar ? app.tabBars.firstMatch.buttons : app.buttons
        var midXs: [CGFloat] = []
        for name in names {
            let tab = container[name].firstMatch
            XCTAssertTrue(tab.waitForExistence(timeout: 10), "Tab '\(name)' missing")
            midXs.append(tab.frame.midX)
        }
        XCTAssertLessThan(midXs[0], midXs[1], "Library must come before Animated: \(midXs)")
        XCTAssertLessThan(midXs[1], midXs[2], "Animated must come before Scene: \(midXs)")
        XCTAssertLessThan(midXs[2], midXs[3], "Scene must come before Glitch: \(midXs)")
    }

    @MainActor
    private func waitForTrimToggleControl(
        in webView: XCUIElement,
        label: String,
        timeout: TimeInterval
    ) -> XCUIElement? {
        let exactPredicate = NSPredicate(format: "label ==[c] %@ OR title ==[c] %@", label, label)
        let containsPredicate = NSPredicate(format: "label CONTAINS[c] %@ OR title CONTAINS[c] %@", label, label)
        let candidates: [XCUIElement] = [
            webView.switches.matching(exactPredicate).firstMatch,
            webView.buttons.matching(exactPredicate).firstMatch,
            webView.checkBoxes.matching(exactPredicate).firstMatch,
            webView.switches.matching(containsPredicate).firstMatch,
            webView.buttons.matching(containsPredicate).firstMatch,
            webView.descendants(matching: .any).matching(exactPredicate).firstMatch,
        ]
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            for candidate in candidates where candidate.exists {
                return candidate
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        } while Date() < deadline
        return nil
    }

    @MainActor
    private func waitForTrimCreditLink(
        in webView: XCUIElement,
        containing text: String,
        timeout: TimeInterval
    ) -> XCUIElement? {
        let predicate = NSPredicate(
            format: "label CONTAINS[c] %@ OR title CONTAINS[c] %@ OR value CONTAINS[c] %@",
            text,
            text,
            text
        )
        let candidates: [XCUIElement] = [
            webView.links.matching(predicate).firstMatch,
            webView.links.containing(predicate).firstMatch,
            webView.descendants(matching: .any).matching(predicate).firstMatch,
        ]
        let deadline = Date().addingTimeInterval(timeout)
        repeat {
            for candidate in candidates where candidate.exists {
                return candidate
            }
            RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        } while Date() < deadline
        return nil
    }

    @MainActor
    private func attachTrimDebugDescriptions(
        named prefix: String,
        app: XCUIApplication,
        webView: XCUIElement
    ) {
        let webAttachment = XCTAttachment(string: webView.debugDescription)
        webAttachment.name = "\(prefix)-webview-debug.txt"
        webAttachment.lifetime = .keepAlways
        add(webAttachment)

        let appAttachment = XCTAttachment(string: app.debugDescription)
        appAttachment.name = "\(prefix)-app-debug.txt"
        appAttachment.lifetime = .keepAlways
        add(appAttachment)
    }

    @MainActor
    private func attachTrimDebugDiagnostics(
        named prefix: String,
        app: XCUIApplication,
        webView: XCUIElement
    ) {
        let shot = XCUIScreen.main.screenshot()
        let shotAttachment = XCTAttachment(screenshot: shot)
        shotAttachment.name = "\(prefix)-screen"
        shotAttachment.lifetime = .keepAlways
        add(shotAttachment)

        attachTrimDebugDescriptions(named: prefix, app: app, webView: webView)
    }

    @MainActor
    private func saveScreenshot(named name: String) {
        jxlDismissAppleKeyboardTipIfPresent()
        let shot = XCUIScreen.main.screenshot()
        let attachment = XCTAttachment(screenshot: shot)
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
