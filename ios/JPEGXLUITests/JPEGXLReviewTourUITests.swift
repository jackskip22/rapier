// SPDX-License-Identifier: MIT
import Foundation
import Synchronization
import UIKit
import XCTest

final class JPEGXLReviewTourUITests: XCTestCase {
    private let stepIndexState = Mutex(0)

    override func setUpWithError() throws {
        continueAfterFailure = false
        stepIndexState.withLock { $0 = 0 }
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
        }
    }

    override func tearDownWithError() throws {
        MainActor.assumeIsolated {
            XCUIDevice.shared.orientation = .portrait
            XCUIDevice.shared.appearance = .light
        }
    }

    @MainActor
    func testReviewTourLightAndDark() throws {
        executionTimeAllowance = 2400

        for appearance in [XCUIDevice.Appearance.light, .dark] {
            try runTourPass(appearance: appearance)
        }

        let resetApp = makeApp(arguments: ["-UITestMode", "-JXLResetPreferences", "-JXLColorSchemeLight"])
        resetApp.launch()
        _ = element(resetApp, "jxl-home-screen").waitForExistence(timeout: 20)
        resetApp.terminate()
    }

    @MainActor
    func testReviewTourInKorean() throws {
        try runTourPass(in: "ko")
    }

    @MainActor
    func testReviewTourInJapanese() throws {
        try runTourPass(in: "ja")
    }

    @MainActor
    private func runTourPass(in language: String) throws {
        executionTimeAllowance = 2400
        JXLTestLanguage.code = language
        defer { JXLTestLanguage.code = nil }
        XCTAssertNotEqual(JXLTestLanguage.said("Choose Photos"), "Choose Photos", "The test has no words in \(language)")
        try runTourPass(appearance: .light)
    }


    @MainActor
    private func runTourPass(appearance: XCUIDevice.Appearance) throws {
        let mode = JXLTestLanguage.code ?? (appearance == .dark ? "dark" : "light")
        let themeArg = appearance == .dark ? "-JXLColorSchemeDark" : "-JXLColorSchemeLight"
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

        XCUIDevice.shared.orientation = .portrait
        XCUIDevice.shared.appearance = appearance

        do {
            let app = makeApp(arguments: ["-UITestMode", "-JXLResetPreferences", themeArg])
            app.launch()
            defer { app.terminate() }

            XCTAssertTrue(
                element(app, "jxl-home-screen").waitForExistence(timeout: 60),
                "Empty Library home screen did not appear (\(mode))"
            )
            usleep(450_000)
            captureStep(app, mode: mode, screen: "library-empty-home")

            let homeAdvanced = element(app, "jxl-home-advanced")
            if homeAdvanced.waitForExistence(timeout: 5) {
                scrollToVisible(homeAdvanced, in: app)
                homeAdvanced.tap()
                usleep(450_000)
                captureStep(app, mode: mode, screen: "library-home-advanced-open")
                homeAdvanced.tap()
                usleep(350_000)
            }

            let addBtn = app.buttons["jxl-add"].firstMatch
            if addBtn.waitForExistence(timeout: 5) && addBtn.isHittable {
                addBtn.tap()
                if app.buttons[JXLTestLanguage.said("Choose Photos")].firstMatch.waitForExistence(timeout: 4) {
                    usleep(300_000)
                    captureStep(app, mode: mode, screen: "library-add-menu")
                }
                dismissMenu(app)
            }

            let libMenu = app.buttons["jxl-library-menu"].firstMatch
            if libMenu.waitForExistence(timeout: 5) && libMenu.isHittable {
                libMenu.tap()
                let settingsItem = app.buttons["jxl-open-settings"].firstMatch
                if settingsItem.waitForExistence(timeout: 4) {
                    usleep(300_000)
                    captureStep(app, mode: mode, screen: "library-more-menu")

                    settingsItem.tap()
                    let settingsSheet = element(app, "jxl-settings-sheet")
                    if settingsSheet.waitForExistence(timeout: 6) {
                        usleep(400_000)
                        captureStep(app, mode: mode, screen: "settings-sheet-top")

                        settingsSheet.swipeUp()
                        usleep(350_000)
                        captureStep(app, mode: mode, screen: "settings-sheet-bottom")

                        let settingsDone = app.buttons["jxl-settings-done"].firstMatch
                        if settingsDone.exists && settingsDone.isHittable {
                            settingsDone.tap()
                            _ = waitUntil(5) { !settingsSheet.exists }
                        }
                    }
                } else {
                    dismissMenu(app)
                }

                libMenu.tap()
                let aboutItem = app.buttons[JXLTestLanguage.said("About JPEG XL")].firstMatch
                if aboutItem.waitForExistence(timeout: 4) {
                    aboutItem.tap()
                    let aboutSheet = element(app, "jxl-convert-about-sheet")
                    if aboutSheet.waitForExistence(timeout: 6) {
                        usleep(400_000)
                        captureStep(app, mode: mode, screen: "about-sheet")

                        let licensesButton = element(app, "jxl-about-licenses")
                        if scrollToVisible(licensesButton, in: aboutSheet, maxSwipes: 5) {
                            licensesButton.tap()
                            let licensesSheet = element(app, "jxl-licenses-sheet")
                            let licensesText = element(app, "jxl-licenses-text")
                            if licensesSheet.waitForExistence(timeout: 5) || licensesText.waitForExistence(timeout: 2) {
                                usleep(350_000)
                                captureStep(app, mode: mode, screen: "about-licenses-sheet")
                                let licensesDone = app.buttons["jxl-licenses-done"].firstMatch
                                if licensesDone.exists && licensesDone.isHittable {
                                    licensesDone.tap()
                                    _ = waitUntil(5) { !licensesSheet.exists }
                                }
                            }
                        }

                        let aboutDone = app.buttons["jxl-convert-about-done"].firstMatch
                        if aboutDone.exists && aboutDone.isHittable {
                            aboutDone.tap()
                            _ = waitUntil(5) { !aboutSheet.exists }
                        }
                    }
                } else {
                    dismissMenu(app)
                }
            }

            let feedbackBtn = app.buttons["jxl-feedback"].firstMatch
            if scrollToVisible(feedbackBtn, in: app, maxSwipes: 4) {
                feedbackBtn.tap()
                let feedbackSheet = element(app, "jxl-feedback-sheet")
                if feedbackSheet.waitForExistence(timeout: 6) {
                    usleep(350_000)
                    captureStep(app, mode: mode, screen: "feedback-sheet-empty")

                    let messageField = element(app, "jxl-feedback-message")
                    if messageField.waitForExistence(timeout: 4) && messageField.isHittable {
                        messageField.tap()
                        _ = app.keyboards.firstMatch.waitForExistence(timeout: 4)
                        jxlDismissAppleKeyboardTipIfPresent()
                        messageField.typeText("Exact and Smaller modes read clearly.")
                        jxlDismissAppleKeyboardTipIfPresent()
                        usleep(300_000)
                        captureStep(app, mode: mode, screen: "feedback-sheet-filled")
                    }
                    dismissKeyboard(app)
                    let closeFeedback = app.buttons["jxl-feedback-close"].firstMatch
                    if closeFeedback.exists && closeFeedback.isHittable {
                        closeFeedback.tap()
                        _ = waitUntil(5) { !feedbackSheet.exists }
                    }
                    dismissKeyboard(app)
                }
            }

            if selectTab(app, named: JXLTestLanguage.said("Animated"), isPad: isPad) {
                if element(app, "jxl-maker-screen").waitForExistence(timeout: 8) {
                    usleep(350_000)
                    captureStep(app, mode: mode, screen: "animated-empty")
                }
            }
            if selectTab(app, named: JXLTestLanguage.said("Scene"), isPad: isPad) {
                if app.buttons["jxl-scene-choose-photos"].waitForExistence(timeout: 8) {
                    usleep(350_000)
                    captureStep(app, mode: mode, screen: "scene-empty")
                }
            }
            if selectTab(app, named: JXLTestLanguage.said("Glitch"), isPad: isPad) {
                if element(app, "jxl-glitch-screen").waitForExistence(timeout: 8) {
                    usleep(350_000)
                    captureStep(app, mode: mode, screen: "glitch-empty")
                }
            }
        }

        do {
            let app = makeApp(arguments: [
                "-UITestMode",
                "-JXLResetPreferences",
                "-JXLSampleConvertSheet",
                "-JXLSampleCount", "4",
                themeArg,
            ])
            app.launch()
            defer { app.terminate() }

            let convertSheet = element(app, "jxl-convert-sheet")
            XCTAssertTrue(convertSheet.waitForExistence(timeout: 30), "Convert sheet did not appear (\(mode))")
            usleep(450_000)
            captureStep(app, mode: mode, screen: "convert-sheet-collapsed")

            let advancedBtn = element(app, "jxl-advanced")
            if advancedBtn.waitForExistence(timeout: 5) {
                advancedBtn.tap()
                usleep(450_000)
                captureStep(app, mode: mode, screen: "convert-sheet-advanced")

                let effortSlider = app.sliders["jxl-effort-slider"].firstMatch
                if scrollToVisible(effortSlider, in: convertSheet, maxSwipes: 4) {
                    effortSlider.adjust(toNormalizedSliderPosition: 1.0)
                    let effortAlert = app.alerts[JXLTestLanguage.said("Effort 10")].firstMatch
                    if effortAlert.waitForExistence(timeout: 5) {
                        usleep(350_000)
                        captureStep(app, mode: mode, screen: "effort-10-alert")
                        let cancelEffort = effortAlert.buttons.matching(NSPredicate(format: "label != %@", JXLTestLanguage.said("Use effort 10"))).firstMatch
                        if cancelEffort.exists {
                            cancelEffort.tap()
                        } else {
                            effortAlert.buttons.element(boundBy: 0).tap()
                        }
                        usleep(300_000)
                    }
                }
            }
        }

        do {
            let app = makeApp(arguments: [
                "-UITestMode",
                "-JXLResetPreferences",
                "-JXLSampleLargePhoto",
                themeArg,
            ])
            app.launch()
            defer { app.terminate() }

            let convertGo = app.buttons["jxl-convert"].firstMatch
            if convertGo.waitForExistence(timeout: 30) {
                convertGo.tap()
                let largeSheet = element(app, "jxl-large-photo-sheet")
                if largeSheet.waitForExistence(timeout: 15) {
                    usleep(450_000)
                    captureStep(app, mode: mode, screen: "large-photo-sheet-downsize-on")

                    let toggle = element(app, "jxl-large-photo-toggle")
                    if toggle.waitForExistence(timeout: 5) {
                        if toggle.switches.firstMatch.exists {
                            toggle.switches.firstMatch.tap()
                        } else {
                            toggle.tap()
                        }
                        usleep(350_000)
                        captureStep(app, mode: mode, screen: "large-photo-sheet-downsize-off")
                    }
                }
            }
        }

        do {
            let app = makeApp(arguments: [
                "-UITestMode",
                "-JXLResetPreferences",
                "-JXLSampleLibrary",
                "-JXLSampleCount", "3",
                "-JXLSampleEffort", "3",
                themeArg,
            ])
            app.launch()
            defer { app.terminate() }

            let progressCapsule = element(app, "jxl-progress")
            if progressCapsule.waitForExistence(timeout: 15) {
                usleep(250_000)
                captureStep(app, mode: mode, screen: "library-converting")
            }

            let brief = jxlConversionEnd(app)
            XCTAssertTrue(brief.waitForExistence(timeout: 120), "Sample library did not finish converting (\(mode))")
            usleep(600_000)
            captureStep(app, mode: mode, screen: "library-grid-finished")

            let thumbEdit = app.buttons["jxl-thumb-edit"].firstMatch
            if thumbEdit.waitForExistence(timeout: 5) && thumbEdit.isHittable {
                thumbEdit.tap()
                let detailsSheet = element(app, "jxl-details-sheet")
                if detailsSheet.waitForExistence(timeout: 6) {
                    usleep(350_000)
                    captureStep(app, mode: mode, screen: "image-details-sheet")
                    let cancelDetails = app.buttons["jxl-details-cancel"].firstMatch
                    if cancelDetails.exists && cancelDetails.isHittable {
                        cancelDetails.tap()
                        _ = waitUntil(5) { !detailsSheet.exists }
                    }
                }
            }

            let thumbCrop = app.buttons["jxl-thumb-crop"].firstMatch
            if thumbCrop.waitForExistence(timeout: 5) && thumbCrop.isHittable {
                thumbCrop.tap()
                let cropSheet = element(app, "jxl-crop-sheet")
                if cropSheet.waitForExistence(timeout: 8) {
                    usleep(500_000)
                    captureStep(app, mode: mode, screen: "crop-and-straighten")
                    let cancelCrop = app.buttons["jxl-crop-cancel"].firstMatch
                    if cancelCrop.exists && cancelCrop.isHittable {
                        cancelCrop.tap()
                        _ = waitUntil(5) { !cropSheet.exists }
                    }
                }
            }

            let libMenu = app.buttons["jxl-library-menu"].firstMatch
            if libMenu.waitForExistence(timeout: 5) && libMenu.isHittable {
                libMenu.tap()
                let toggleList = app.buttons["jxl-toggle-list"].firstMatch
                if toggleList.waitForExistence(timeout: 4) {
                    toggleList.tap()
                    if element(app, "jxl-results-list").waitForExistence(timeout: 6) {
                        usleep(400_000)
                        captureStep(app, mode: mode, screen: "library-list-view")

                        let rowActions = app.buttons["jxl-row-actions"].firstMatch
                        if rowActions.waitForExistence(timeout: 4) && rowActions.isHittable {
                            rowActions.tap()
                            if app.buttons[JXLTestLanguage.said("Save to Files")].firstMatch.waitForExistence(timeout: 4) {
                                usleep(300_000)
                                captureStep(app, mode: mode, screen: "library-row-actions-menu")
                            }
                            dismissMenu(app)
                        }
                    }

                    libMenu.tap()
                    let toggleGrid = app.buttons["jxl-toggle-list"].firstMatch
                    if toggleGrid.waitForExistence(timeout: 4) {
                        toggleGrid.tap()
                        usleep(350_000)
                    } else {
                        dismissMenu(app)
                    }
                } else {
                    dismissMenu(app)
                }

                libMenu.tap()
                let clearFinished = app.buttons["jxl-clear-finished"].firstMatch
                if clearFinished.waitForExistence(timeout: 4) {
                    clearFinished.tap()
                    let clearAlert = app.alerts[JXLTestLanguage.said("Clear Finished")].firstMatch
                    if clearAlert.waitForExistence(timeout: 5) {
                        usleep(350_000)
                        captureStep(app, mode: mode, screen: "clear-finished-alert")
                        let cancelBtn = clearAlert.buttons[JXLTestLanguage.said("Cancel")].firstMatch
                        if cancelBtn.exists {
                            cancelBtn.tap()
                        } else {
                            clearAlert.buttons.element(boundBy: 0).tap()
                        }
                        usleep(300_000)
                    }
                } else {
                    dismissMenu(app)
                }
            }

            let firstPhoto = app.buttons["jxl-photo"].firstMatch
            if firstPhoto.waitForExistence(timeout: 8) {
                firstPhoto.tap()
                let compareBtn = app.buttons["jxl-photo-compare"].firstMatch
                if compareBtn.waitForExistence(timeout: 15) {
                    usleep(500_000)
                    captureStep(app, mode: mode, screen: "photo-viewer-jxl")

                    compareBtn.tap()
                    usleep(450_000)
                    captureStep(app, mode: mode, screen: "photo-viewer-original")
                    compareBtn.tap()
                    usleep(350_000)

                    let loupeBtn = app.buttons["jxl-loupe"].firstMatch
                    if loupeBtn.waitForExistence(timeout: 4) && loupeBtn.isHittable {
                        loupeBtn.tap()
                        if element(app, "jxl-loupe-view").waitForExistence(timeout: 5) {
                            usleep(400_000)
                            captureStep(app, mode: mode, screen: "photo-viewer-loupe")
                        }
                        loupeBtn.tap()
                        usleep(300_000)
                    }

                    let infoBtn = app.buttons["jxl-info"].firstMatch
                    if infoBtn.waitForExistence(timeout: 4) && infoBtn.isHittable {
                        infoBtn.tap()
                        let infoDone = app.buttons["jxl-info-done"].firstMatch
                        if infoDone.waitForExistence(timeout: 6) {
                            usleep(350_000)
                            captureStep(app, mode: mode, screen: "photo-info-sheet")
                            infoDone.tap()
                            _ = waitUntil(5) { !infoDone.exists }
                        }
                    }

                    let photoMore = app.buttons["jxl-photo-more"].firstMatch
                    if photoMore.waitForExistence(timeout: 4) && photoMore.isHittable {
                        photoMore.tap()
                        let renameOption = app.buttons[JXLTestLanguage.said("Rename")].firstMatch
                        if renameOption.waitForExistence(timeout: 4) {
                            usleep(300_000)
                            captureStep(app, mode: mode, screen: "photo-more-menu")

                            renameOption.tap()
                            let renameAlert = app.alerts[JXLTestLanguage.said("Rename Photo")].firstMatch
                            if renameAlert.waitForExistence(timeout: 5) {
                                jxlDismissAppleKeyboardTipIfPresent()
                                usleep(350_000)
                                captureStep(app, mode: mode, screen: "photo-rename-alert")
                                let cancelRename = renameAlert.buttons[JXLTestLanguage.said("Cancel")].firstMatch
                                if cancelRename.exists {
                                    cancelRename.tap()
                                } else {
                                    renameAlert.buttons.element(boundBy: 0).tap()
                                }
                                usleep(350_000)
                            }
                        } else {
                            dismissMenu(app)
                        }

                        let shareOption = app.buttons[JXLTestLanguage.said("Share")].firstMatch
                        if shareOption.waitForExistence(timeout: 4) {
                            shareOption.tap()
                            let activityList = app.otherElements["ActivityListView"].firstMatch
                            _ = activityList.waitForExistence(timeout: 12)
                            usleep(600_000)
                            captureStep(app, mode: mode, screen: "photo-share-sheet")
                            dismissShareSheet(app: app, springboard: springboard)
                        } else {
                            dismissMenu(app)
                        }
                    }
                }
            }
        }

        do {
            let app = makeApp(arguments: ["-UITestMode", "-JXLSampleViewerAnimated", themeArg])
            app.launch()
            defer { app.terminate() }

            let photo = app.buttons["jxl-photo"].firstMatch
            if photo.waitForExistence(timeout: 45) {
                photo.tap()
                let playToggle = element(app, "jxl-viewer-play-toggle")
                if playToggle.waitForExistence(timeout: 20) {
                    usleep(400_000)
                    captureStep(app, mode: mode, screen: "viewer-animated-jxl")
                }
            }
        }

        do {
            let app = makeApp(arguments: ["-UITestMode", "-JXLSampleViewerHDR", themeArg])
            app.launch()
            defer { app.terminate() }

            let brief = jxlConversionEnd(app)
            if brief.waitForExistence(timeout: 60) {
                let photo = app.buttons["jxl-photo"].firstMatch
                if photo.waitForExistence(timeout: 10) {
                    photo.tap()
                    let hdrBadge = element(app, "jxl-viewer-hdr-badge")
                    if hdrBadge.waitForExistence(timeout: 20) {
                        usleep(400_000)
                        captureStep(app, mode: mode, screen: "viewer-hdr-jxl")
                    }
                }
            }
        }

        do {
            let app = makeApp(arguments: ["-UITestMode", "-JXLSampleMaker", themeArg])
            app.launch()
            defer { app.terminate() }

            let strip = element(app, "jxl-maker-strip")
            XCTAssertTrue(strip.waitForExistence(timeout: 45), "Animation Maker strip did not load (\(mode))")
            usleep(450_000)
            captureStep(app, mode: mode, screen: "animated-maker-populated")

            let makerScroll = controlsScrollContainer(in: app, isPad: isPad)
            let makerAdvanced = element(app, "jxl-maker-advanced")
            if scrollToVisible(makerAdvanced, in: makerScroll, maxSwipes: 4) {
                toggleDisclosure(makerAdvanced)
                usleep(400_000)
                captureStep(app, mode: mode, screen: "animated-maker-advanced")
            }

            let makeBtn = app.buttons["jxl-maker-make"].firstMatch
            if makeBtn.waitForExistence(timeout: 8) && makeBtn.isEnabled {
                makeBtn.tap()
                let makerShare = app.buttons["jxl-maker-share"].firstMatch
                if makerShare.waitForExistence(timeout: 60) {
                    usleep(450_000)
                    captureStep(app, mode: mode, screen: "animated-maker-encoded")
                }
            }
        }

        do {
            let app = makeApp(arguments: ["-UITestMode", "-JXLSampleMakerVideo", themeArg])
            app.launch()
            defer { app.terminate() }

            let trimWebView = app.webViews["jxl-video-trim-webview"].firstMatch
            XCTAssertTrue(trimWebView.waitForExistence(timeout: 45), "Video trim WebView did not appear (\(mode))")
            let trimDone = trimWebView.buttons[JXLTestLanguage.said("Done")].firstMatch
            XCTAssertTrue(trimDone.waitForExistence(timeout: 25), "Video trim controls did not render inside trim sheet (\(mode))")
            usleep(400_000)
            captureStep(app, mode: mode, screen: "animated-video-trim-sheet")
        }

        if let sampleDir = Bundle(for: Self.self).url(forResource: "PanoramaSample", withExtension: nil) {
            let app = makeApp(arguments: [
                "-UITestMode",
                "-JXLSampleSceneDir", sampleDir.path,
                "-JXLSampleSceneChoosing",
                themeArg,
            ])
            app.launch()
            defer { app.terminate() }

            let sourceSheet = element(app, "jxl-scene-source-sheet")
            if sourceSheet.waitForExistence(timeout: 30) {
                usleep(500_000)
                captureStep(app, mode: mode, screen: "scene-source-sheet")

                let stitchGo = app.buttons["jxl-scene-stitch-go"].firstMatch
                if stitchGo.waitForExistence(timeout: 5) && stitchGo.isEnabled {
                    stitchGo.tap()
                }
            }

            let sceneSave = app.buttons["jxl-scene-save"].firstMatch
            if sceneSave.waitForExistence(timeout: 90) {
                usleep(500_000)
                captureStep(app, mode: mode, screen: "scene-panorama-stitched")

                let sceneScroll = controlsScrollContainer(in: app, isPad: isPad)
                let sceneAdvanced = element(app, "jxl-scene-advanced")
                if scrollToVisible(sceneAdvanced, in: sceneScroll, maxSwipes: 4) {
                    toggleDisclosure(sceneAdvanced)
                    usleep(400_000)
                    captureStep(app, mode: mode, screen: "scene-panorama-advanced")
                    toggleDisclosure(sceneAdvanced)
                    usleep(300_000)
                }

                let lookAround = app.buttons["jxl-scene-look-around"].firstMatch
                if scrollToVisible(lookAround, in: sceneScroll, maxSwipes: 4) {
                    lookAround.tap()
                    let panoSheet = element(app, "jxl-scene-pano-sheet")
                    if panoSheet.waitForExistence(timeout: 10) {
                        usleep(600_000)
                        captureStep(app, mode: mode, screen: "scene-look-around-sheet")
                        let panoDone = app.buttons["jxl-scene-pano-done"].firstMatch
                        if panoDone.exists && panoDone.isHittable {
                            panoDone.tap()
                            _ = waitUntil(5) { !panoSheet.exists }
                        }
                    }
                }

                let littlePlanet = app.buttons["jxl-scene-little-planet"].firstMatch
                if scrollToVisible(littlePlanet, in: sceneScroll, maxSwipes: 4) {
                    littlePlanet.tap()
                    let planetSheet = element(app, "jxl-scene-planet-sheet")
                    if planetSheet.waitForExistence(timeout: 10) {
                        usleep(600_000)
                        captureStep(app, mode: mode, screen: "scene-little-planet-sheet")
                        let planetDone = app.buttons["jxl-scene-planet-done"].firstMatch
                        if planetDone.exists && planetDone.isHittable {
                            planetDone.tap()
                            _ = waitUntil(5) { !planetSheet.exists }
                        }
                    }
                }

                if scrollToVisible(sceneSave, in: sceneScroll, maxSwipes: 4), sceneSave.isEnabled {
                    sceneSave.tap()
                    let savedRow = element(app, "jxl-scene-row-0")
                    if savedRow.waitForExistence(timeout: 60) {
                        _ = waitUntil(40) { app.buttons["jxl-scene-row-open-0"].exists }
                        scrollToVisible(savedRow, in: sceneScroll, maxSwipes: 4)
                        usleep(400_000)
                        captureStep(app, mode: mode, screen: "scene-panorama-saved")
                    }
                }
            }
        }

        do {
            let app = makeApp(arguments: ["-UITestMode", "-JXLSampleGlitch", themeArg])
            app.launch()
            defer { app.terminate() }

            let ring = element(app, "jxl-glitch-ring")
            XCTAssertTrue(ring.waitForExistence(timeout: 45), "Glitch adjustment ring did not appear (\(mode))")
            usleep(500_000)
            captureStep(app, mode: mode, screen: "glitch-ring")

            let glitchScroll = controlsScrollContainer(in: app, isPad: isPad)
            let openCapture = app.buttons["jxl-glitch-open-capture"].firstMatch
            if scrollToVisible(openCapture, in: glitchScroll, maxSwipes: 4) {
                openCapture.tap()
                let captureGo = app.buttons["jxl-glitch-capture-go"].firstMatch
                if captureGo.waitForExistence(timeout: 8) {
                    usleep(400_000)
                    captureStep(app, mode: mode, screen: "glitch-capture-controls")

                    let glitchAdvanced = element(app, "jxl-glitch-advanced")
                    if scrollToVisible(glitchAdvanced, in: glitchScroll, maxSwipes: 3) {
                        toggleDisclosure(glitchAdvanced)
                        usleep(350_000)
                        captureStep(app, mode: mode, screen: "glitch-capture-advanced")
                    }

                    if scrollToVisible(captureGo, in: glitchScroll, maxSwipes: 3), captureGo.isEnabled {
                        captureGo.tap()
                        let saves = element(app, "jxl-glitch-saves")
                        if saves.waitForExistence(timeout: 60) {
                            scrollToVisible(saves, in: glitchScroll, maxSwipes: 3)
                            usleep(400_000)
                            captureStep(app, mode: mode, screen: "glitch-captured-result")
                        }
                    }
                }
            }
        }
    }


    @MainActor
    private func makeApp(arguments: [String]) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        app.configureJXLTest(arguments)
        return app
    }

    @MainActor
    private func captureStep(_ app: XCUIApplication, mode: String, screen: String) {
        let currentStep = stepIndexState.withLock { index in
            index += 1
            return index
        }
        let baseName = String(format: "%02d-%@-%@", currentStep, mode, screen)

        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = baseName
        shot.lifetime = .keepAlways
        add(shot)

        let tree = XCTAttachment(string: app.debugDescription)
        tree.name = "\(baseName)-tree.txt"
        tree.lifetime = .keepAlways
        add(tree)
    }

    @MainActor
    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", id))
            .firstMatch
    }

    @discardableResult
    @MainActor
    private func selectTab(_ app: XCUIApplication, named name: String, isPad: Bool) -> Bool {
        if !isPad && app.tabBars.firstMatch.waitForExistence(timeout: 4) {
            let tab = app.tabBars.firstMatch.buttons[name].firstMatch
            if tab.waitForExistence(timeout: 5) {
                tab.tap()
                return true
            }
        }
        let button = app.buttons[name].firstMatch
        if button.waitForExistence(timeout: 5) {
            button.tap()
            return true
        }
        return false
    }

    @MainActor
    private func controlsScrollContainer(in app: XCUIApplication, isPad: Bool) -> XCUIElement {
        guard isPad else { return app }
        let scrollViews = app.scrollViews.allElementsBoundByIndex
        if let trailing = scrollViews.last(where: { $0.exists && $0.isHittable }) {
            return trailing
        }
        return app
    }

    @MainActor
    private func toggleDisclosure(_ container: XCUIElement) {
        let headerButton = container.buttons[JXLTestLanguage.said("Advanced")].firstMatch
        if headerButton.exists && headerButton.isHittable {
            headerButton.tap()
            return
        }
        let headerText = container.staticTexts[JXLTestLanguage.said("Advanced")].firstMatch
        if headerText.exists && headerText.isHittable {
            headerText.tap()
            return
        }
        container.tap()
    }

    @discardableResult
    @MainActor
    private func scrollToVisible(_ target: XCUIElement, in container: XCUIElement, maxSwipes: Int = 5) -> Bool {
        if target.exists && target.isHittable { return true }
        for _ in 0..<maxSwipes {
            container.swipeUp()
            usleep(200_000)
            if target.exists && target.isHittable { return true }
        }
        for _ in 0..<maxSwipes {
            container.swipeDown()
            usleep(200_000)
            if target.exists && target.isHittable { return true }
        }
        return target.exists && target.isHittable
    }

    @MainActor
    private func dismissMenu(_ app: XCUIApplication) {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.5)).tap()
        usleep(300_000)
    }

    @MainActor
    private func dismissKeyboard(_ app: XCUIApplication) {
        jxlDismissAppleKeyboardTipIfPresent()
        guard app.keyboards.firstMatch.exists else { return }
        for label in ["Hide keyboard", "Dismiss", "Done"] {
            let keyButton = app.keyboards.buttons[label].firstMatch
            if keyButton.exists && keyButton.isHittable {
                keyButton.tap()
                if waitUntil(3) { !app.keyboards.firstMatch.exists } {
                    usleep(300_000)
                    return
                }
            }
        }
        if app.keyboards.firstMatch.exists {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.75))
            start.press(forDuration: 0.05, thenDragTo: end)
            _ = waitUntil(3) { !app.keyboards.firstMatch.exists }
            usleep(300_000)
        }
    }

    @MainActor
    private func waitUntil(_ timeout: TimeInterval = 5, condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            usleep(100_000)
        }
        return condition()
    }

    @MainActor
    private func dismissShareSheet(app: XCUIApplication, springboard: XCUIApplication) {
        let closeBtn = app.buttons[JXLTestLanguage.said("Close")].firstMatch
        if closeBtn.exists && closeBtn.isHittable {
            closeBtn.tap()
        } else if springboard.buttons["Close"].firstMatch.exists && springboard.buttons["Close"].firstMatch.isHittable {
            springboard.buttons["Close"].firstMatch.tap()
        } else {
            let activityList = app.otherElements["ActivityListView"].firstMatch
            let offsets: [CGVector] = [
                CGVector(dx: 0.94, dy: 0.14),
                CGVector(dx: 0.05, dy: 0.14),
                CGVector(dx: 0.94, dy: 0.88),
                CGVector(dx: 0.05, dy: 0.88),
            ]
            let appFrame = app.frame
            let blocked = activityList.exists ? activityList.frame.insetBy(dx: -24, dy: -24) : .null
            var tapped = false
            for offset in offsets {
                let pt = CGPoint(x: appFrame.minX + appFrame.width * offset.dx, y: appFrame.minY + appFrame.height * offset.dy)
                if blocked.isNull || !blocked.contains(pt) {
                    app.coordinate(withNormalizedOffset: offset).tap()
                    tapped = true
                    break
                }
            }
            if !tapped {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.14)).tap()
            }
        }
        usleep(450_000)
    }
}
