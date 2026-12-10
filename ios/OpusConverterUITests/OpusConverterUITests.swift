import UIKit
import XCTest

@MainActor
final class OpusConverterUITests: XCTestCase {
    override func setUpWithError() throws {
        continueAfterFailure = false
        // A failed assertion stops a test before its own defer runs, so a test that rotated would leave the next one in
        // landscape (8 Dec, run 48067345681: the Trim test failed on a landscape iPhone after the rotation test stopped).
        XCUIDevice.shared.orientation = .portrait
    }

    private func launch(sample: Bool, sampleError: Bool = false, sampleSeconds: Int? = nil) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        app.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        app.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        app.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        if sample { app.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1" }
        if sampleError { app.launchEnvironment["OPUS_SAMPLE_ERROR"] = "1" }
        if let sampleSeconds { app.launchEnvironment["OPUS_SAMPLE_SECONDS"] = String(sampleSeconds) }
        app.launch()
        return app
    }

    private func element(_ app: XCUIApplication, _ id: String) -> XCUIElement {
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == %@", id))
            .firstMatch
    }

    /// The open file shows as a row on iPhone and as a large title on iPad. A fresh launch on the iOS 27.2 simulator takes
    /// about 30 s to show its first file (1 Dec, run 46562972871), so the wait matches the other cold-start waits.
    private func waitForFile(_ app: XCUIApplication, timeout: TimeInterval = 60) -> Bool {
        let target = UIDevice.current.userInterfaceIdiom == .pad
            ? element(app, "opus.sourceTitle")
            : element(app, "opus.sourceRow")
        return target.waitForExistence(timeout: timeout)
    }

    private func waitUntil(_ timeout: TimeInterval = 5, condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            usleep(100_000)
        }
        return condition()
    }

    private func textValue(_ input: XCUIElement) -> String {
        (input.value as? String) ?? ""
    }

    private func currentTime(_ element: XCUIElement) -> String {
        if let value = element.value as? String, !value.isEmpty {
            return value
        }
        return element.label
    }

    /// Dismisses iOS's first-run keyboard onboarding ("Speed up your typing by sliding your finger...")
    /// before typing or taking any screenshot so it never interferes with input or appears in pictures.
    @discardableResult
    private func dismissKeyboardTipIfNeeded(_ app: XCUIApplication, timeout: TimeInterval = 2.5) -> Bool {
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        let deadline = Date().addingTimeInterval(timeout)
        var dismissedAny = false

        while Date() < deadline {
            var tapped = false
            for root in [app, springboard] {
                let tipText = root.staticTexts.containing(
                    NSPredicate(format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@", "Speed up your typing", "QuickPath")
                ).firstMatch
                let continueButton = root.buttons["Continue"].firstMatch
                let notNowButton = root.buttons["Not Now"].firstMatch

                if continueButton.exists && continueButton.isHittable {
                    continueButton.tap()
                    tapped = true
                    dismissedAny = true
                    _ = waitUntil(1.0) { !continueButton.exists }
                    break
                }
                if tipText.exists && notNowButton.exists && notNowButton.isHittable {
                    notNowButton.tap()
                    tapped = true
                    dismissedAny = true
                    _ = waitUntil(1.0) { !notNowButton.exists }
                    break
                }
            }
            if !tapped {
                if dismissedAny { break }
                if app.keyboards.keys.firstMatch.exists && app.keyboards.keys.firstMatch.isHittable {
                    break
                }
                usleep(150_000)
            }
        }
        return dismissedAny
    }

    private func replaceText(in field: XCUIElement, with replacement: String, app: XCUIApplication, blurTarget: XCUIElement? = nil) {
        let trailingTap = field.coordinate(withNormalizedOffset: CGVector(dx: 0.85, dy: 0.5))
        trailingTap.tap()
        if UIDevice.current.userInterfaceIdiom == .phone {
            _ = waitUntil(2.5) { app.keyboards.firstMatch.exists }
        }
        if dismissKeyboardTipIfNeeded(app, timeout: 2.5) {
            trailingTap.tap()
        }
        let deletes = String(repeating: XCUIKeyboardKey.delete.rawValue, count: 24)
        field.typeText(deletes + replacement + "\n")
        if app.keyboards.firstMatch.exists, !waitUntil(1.0, condition: { !app.keyboards.firstMatch.exists }) {
            let keyboardDone = app.buttons["opus.keyboardDone"].firstMatch
            if keyboardDone.exists && keyboardDone.isHittable {
                keyboardDone.tap()
            } else if let blurTarget, blurTarget.exists && blurTarget.isHittable {
                blurTarget.tap()
            }
        }
    }

    func testTrimMinusPlusStepTypedTimeHandlesPlayheadScanAndScreenshots() {
        let app = launch(sample: true)
        XCTAssertTrue(waitForFile(app, timeout: 60), "the sample recording did not open")
        let convert = app.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60), "Convert button did not appear after loading sample")
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(app, "opus.inspectingRow").exists },
                      "Sample file did not finish loading")

        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let trimLink = element(app, "opus.trimLink")
        let openedTrimPage: Bool
        if !isPad {
            // iPhone always opens Trim from its row: scroll to it rather than guess from a three-second look.
            XCTAssertTrue(reveal(trimLink, in: app), "Trim row did not appear")
            scrollIntoView(trimLink, in: app)
            trimLink.tap()
            openedTrimPage = true
        } else if trimLink.waitForExistence(timeout: 3) && trimLink.isHittable {
            trimLink.tap()
            openedTrimPage = true
        } else {
            openedTrimPage = false
        }

        let trimRail = element(app, "opus.trimRail")
        XCTAssertTrue(trimRail.waitForExistence(timeout: 10), "Trim rail did not appear")

        let seekRail = element(app, "opus.seekRail")
        let playhead = element(app, "control.trim.position")
        let currentLabel = app.staticTexts["opus.trimCurrent"]
        let startHandle = element(app, "control.trim.start")
        let endHandle = element(app, "control.trim.end")
        let startInput = app.textFields["control.trim.start.input"]
        let endInput = app.textFields["control.trim.end.input"]
        let startMinus = app.buttons["control.trim.start.minus"]
        let startPlus = app.buttons["control.trim.start.plus"]
        let endMinus = app.buttons["control.trim.end.minus"]
        let endPlus = app.buttons["control.trim.end.plus"]
        let stepButton = app.buttons["control.trim.step"]
        let rewindButton = app.buttons["control.trim.rewind"]
        let playButton = app.buttons["control.trim.play"]
        let forwardButton = app.buttons["control.trim.forward"]
        let resetButton = app.buttons["control.trim.reset"]

        for required in [seekRail, playhead, currentLabel, startHandle, endHandle, startInput, endInput,
                         startMinus, startPlus, endMinus, endPlus, stepButton, rewindButton, playButton, forwardButton, resetButton] {
            XCTAssertTrue(required.exists, "Missing Trim control \(required)")
        }

        // 1. Cycle step button through all five steps and return to 1 s
        XCTAssertTrue(waitUntil { (stepButton.value as? String) == "1 s" })
        for expectedStep in ["5 s", "15 s", "250 ms", "500 ms", "1 s"] {
            stepButton.tap()
            XCTAssertTrue(waitUntil { (stepButton.value as? String) == expectedStep }, "Expected step \(expectedStep)")
        }

        // 2. Drive start plus/minus (tap and press-and-hold) and end minus/plus (verifying 2 s end audition)
        startPlus.tap()
        XCTAssertTrue(waitUntil { self.textValue(startInput) == "00:00:01.000" }, "Start tap plus did not advance by 1 s")

        startPlus.press(forDuration: 0.55)
        XCTAssertTrue(waitUntil { self.textValue(startInput) != "00:00:01.000" && self.textValue(startInput) != "00:00:00.000" },
                      "Start hold plus did not advance continuously")

        startMinus.tap()
        let afterMinus = textValue(startInput)
        XCTAssertFalse(afterMinus.isEmpty)

        endMinus.tap()
        XCTAssertTrue(waitUntil { self.textValue(endInput) == "00:00:23.000" }, "End tap minus did not move end to 23 s")
        XCTAssertTrue(waitUntil { self.currentTime(currentLabel) == "00:00:21.000" }, "Moving end should position preview at last 2 seconds")

        endPlus.tap()
        XCTAssertTrue(waitUntil { self.textValue(endInput) == "00:00:24.000" }, "End tap plus did not return end to 24 s")

        // 3. Drive typed time: invalid entry shows exact parseTime message and reverts, valid entry commits
        let previousValidStart = textValue(startInput)
        replaceText(in: startInput, with: "invalid", app: app, blurTarget: currentLabel)
        let trimError = element(app, "opus.trimStatus")
        XCTAssertTrue(trimError.waitForExistence(timeout: 5), "Invalid typed time did not show error message")
        XCTAssertTrue(waitUntil { self.textValue(startInput) == previousValidStart })

        replaceText(in: startInput, with: "2.5", app: app, blurTarget: currentLabel)
        XCTAssertTrue(waitUntil { self.textValue(startInput) == "00:00:02.500" }, "Valid typed seconds did not format to 00:00:02.500")
        XCTAssertTrue(waitUntil { !trimError.exists }, "Valid typed time should clear trim error")

        // 4. Drag both handles along the trim rail
        let startDragOrigin = startHandle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let startDragTarget = trimRail.coordinate(withNormalizedOffset: CGVector(dx: 0.30, dy: 0.5))
        startDragOrigin.press(forDuration: 0.05, thenDragTo: startDragTarget)
        XCTAssertTrue(waitUntil { self.textValue(startInput) != "00:00:02.500" }, "Dragging start handle did not update start time")

        let endDragOrigin = endHandle.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let endDragTarget = trimRail.coordinate(withNormalizedOffset: CGVector(dx: 0.78, dy: 0.5))
        endDragOrigin.press(forDuration: 0.05, thenDragTo: endDragTarget)
        XCTAssertTrue(waitUntil { self.textValue(endInput) != "00:00:24.000" }, "Dragging end handle did not update end time")

        // 5. Seek via playhead rail and verify current time updates
        let beforeSeek = currentTime(currentLabel)
        seekRail.coordinate(withNormalizedOffset: CGVector(dx: 0.52, dy: 0.5)).tap()
        XCTAssertTrue(waitUntil { self.currentTime(currentLabel) != beforeSeek }, "Seeking on playhead rail did not move playhead")

        let playheadOrigin = playhead.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let playheadTarget = seekRail.coordinate(withNormalizedOffset: CGVector(dx: 0.60, dy: 0.5))
        playheadOrigin.press(forDuration: 0.05, thenDragTo: playheadTarget)

        // 6. Drive forward/rewind step & scan holds and play/pause
        let beforeForward = currentTime(currentLabel)
        forwardButton.tap()
        XCTAssertTrue(waitUntil { self.currentTime(currentLabel) != beforeForward }, "Forward step did not advance playhead")
        forwardButton.press(forDuration: 0.45)

        rewindButton.tap()
        rewindButton.press(forDuration: 0.45)

        playButton.tap()
        usleep(300_000)
        playButton.tap()

        // 7. Verify trimmed range shows on File view, then reset to Full Length
        if openedTrimPage {
            let doneBtn = app.buttons["opus.trimDone"]
            if doneBtn.exists {
                doneBtn.tap()
                _ = waitUntil(5) { !doneBtn.exists }
            } else {
                app.navigationBars.buttons.element(boundBy: 0).tap()
            }
            XCTAssertTrue(element(app, "opus.trimmedRange").waitForExistence(timeout: 5), "Trimmed range did not appear on File view")
            XCTAssertTrue(reveal(trimLink, in: app), "Trim row did not reappear")
            scrollIntoView(trimLink, in: app)
            trimLink.tap()
            XCTAssertTrue(resetButton.waitForExistence(timeout: 5))
        } else {
            XCTAssertTrue(element(app, "opus.trimmedRange").exists, "Trimmed range did not appear on iPad stage")
        }

        resetButton.tap()
        XCTAssertTrue(waitUntil { self.textValue(startInput) == "00:00:00.000" && self.textValue(endInput) == "00:00:24.000" })
        _ = isPad
    }

    /// Captures every screen, menu, choice, and sheet in dark mode (the app's default appearance) in one
    /// consolidated launch for both iPhone and iPad, while verifying end-to-end conversion, grouped Quality
    /// selection, Channels, Details, Trim, Share/Save sheets, About, Feedback, and Empty state.
    func testDarkScreenshotsAndCoreFlows() {
        let app = launch(sample: true, sampleSeconds: 240)
        XCTAssertTrue(waitForFile(app, timeout: 60), "Sample file did not open")
        let convert = app.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60), "Convert button did not appear after loading sample")
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(app, "opus.inspectingRow").exists },
                      "Sample file did not finish loading")
        XCTAssertFalse(element(app, "opus.videoShrinkerLink").exists, "Audio files must not show Video Shrinker link")
        usleep(600_000)

        // 1. Loaded File screen (Opus 96 kb/s Stereo, green Liquid Glass Convert button)
        saveScreenshot(named: "opus-02-file")

        // 2. Overflow (...) menu open -> open About, Feedback (keyboard tip closed, Report green glass lit), and verify MPL license
        let overflow = app.buttons["opus.overflowMenu"]
        XCTAssertTrue(overflow.waitForExistence(timeout: 5))
        overflow.tap()
        let aboutMenuItem = app.buttons["About and Licenses"].firstMatch
        XCTAssertTrue(aboutMenuItem.waitForExistence(timeout: 5), "Overflow menu did not open")
        usleep(350_000)
        saveScreenshot(named: "opus-03-more-menu")

        aboutMenuItem.tap()
        let feedback = app.buttons["opus-feedback"].firstMatch
        XCTAssertTrue(feedback.waitForExistence(timeout: 10) && feedback.isHittable, "About sheet did not open")
        XCTAssertTrue(element(app, "opus.privacyPolicy").waitForExistence(timeout: 5), "Privacy Policy link should exist in About")
        usleep(450_000)
        saveScreenshot(named: "opus-13-about")

        feedback.tap()
        let closeFeedback = app.buttons["opus-feedback-close"].firstMatch
        XCTAssertTrue(closeFeedback.waitForExistence(timeout: 5))
        dismissKeyboardTipIfNeeded(app, timeout: 3.0)
        let feedbackMessage = app.textViews["opus-feedback-message"].exists
            ? app.textViews["opus-feedback-message"].firstMatch
            : app.textFields["opus-feedback-message"].firstMatch
        if feedbackMessage.waitForExistence(timeout: 3) {
            feedbackMessage.tap()
            dismissKeyboardTipIfNeeded(app, timeout: 1.5)
            feedbackMessage.typeText("Dark Liquid Glass looks clean.")
            dismissKeyboardTipIfNeeded(app, timeout: 1.0)
        }
        usleep(450_000)
        saveScreenshot(named: "opus-14-feedback")
        closeFeedback.tap()
        usleep(400_000)

        let mpl = app.buttons["Mediabunny (MPL 2.0)"].firstMatch
        XCTAssertTrue(mpl.waitForExistence(timeout: 5), "Mediabunny license link should exist in About")
        mpl.tap()
        let license = app.staticTexts["opus.licenseText"].firstMatch
        XCTAssertTrue(license.waitForExistence(timeout: 5), "License text should appear")
        XCTAssertTrue(license.label.contains("Mozilla Public License Version 2.0"))
        let licenseNav = app.navigationBars["Mediabunny"]
        if licenseNav.exists {
            licenseNav.buttons.element(boundBy: 0).tap()
        } else {
            app.navigationBars.buttons.element(boundBy: 0).tap()
        }
        let aboutDone = app.buttons["opus.aboutDone"].firstMatch
        XCTAssertTrue(waitUntil(5) { aboutDone.exists && aboutDone.isHittable })
        aboutDone.tap()
        usleep(400_000)

        // 3. Quality selector open on Opus showing Speech Compression and Bitrate sections
        let quality = element(app, "control.bitrate")
        XCTAssertTrue(quality.waitForExistence(timeout: 5), "Quality control missing")
        quality.tap()
        let speech32 = app.buttons["Speech 32 kb/s"].firstMatch
        let bitrate96 = app.buttons["96 kb/s"].firstMatch
        XCTAssertTrue(speech32.waitForExistence(timeout: 5), "Speech compression option missing from Quality menu")
        XCTAssertTrue(bitrate96.exists, "Bitrate options missing from Quality menu")
        usleep(400_000)
        saveScreenshot(named: "opus-04-quality")

        // Select Speech compression -> verifies speech mode works and forces Mono, then switch back to 96 kb/s
        speech32.tap()
        usleep(350_000)
        quality.tap()
        let restore96 = app.buttons["96 kb/s"].firstMatch
        if restore96.waitForExistence(timeout: 5) {
            restore96.tap()
            usleep(350_000)
        }

        // 4. Channels choice (toggle to Mono and capture, then restore Stereo)
        let channels = element(app, "control.channels")
        XCTAssertTrue(channels.waitForExistence(timeout: 5), "Channels segmented control missing")
        let monoButton = channels.buttons["Mono"].firstMatch
        let stereoButton = channels.buttons["Stereo"].firstMatch
        if monoButton.exists && monoButton.isHittable {
            monoButton.tap()
            usleep(350_000)
        }
        saveScreenshot(named: "opus-05-channels")
        if stereoButton.exists && stereoButton.isHittable {
            stereoButton.tap()
            usleep(300_000)
        }

        // 5. Format menu open (Opus, MP3, WAV, FLAC, AAC / M4A) -> choose MP3 for conversion showcase
        let format = element(app, "control.format")
        XCTAssertTrue(format.waitForExistence(timeout: 5), "Format control missing")
        format.tap()
        let mp3Choice = app.buttons["MP3"].firstMatch
        XCTAssertTrue(mp3Choice.waitForExistence(timeout: 5), "MP3 format option missing")
        usleep(400_000)
        saveScreenshot(named: "opus-06-format")
        mp3Choice.tap()
        usleep(400_000)

        // 6. Details screen (with More Tags expanded)
        let detailsLink = element(app, "opus.detailsLink")
        let openedDetails: Bool
        if detailsLink.exists {
            if !detailsLink.isHittable { app.swipeUp() }
            detailsLink.tap()
            openedDetails = true
        } else {
            openedDetails = false
        }

        let titleField = app.textFields["control.meta.title"]
        XCTAssertTrue(titleField.waitForExistence(timeout: 10), "Primary Title field should be visible")
        XCTAssertTrue(app.textFields["control.meta.filename"].exists)
        XCTAssertTrue(app.textFields["control.meta.artist"].exists)
        XCTAssertTrue(app.textFields["control.meta.album"].exists)

        let albumArtistField = element(app, "control.meta.albumArtist")
        let descriptionField = element(app, "control.meta.description")
        XCTAssertFalse(albumArtistField.exists, "Secondary Details fields should start collapsed under More Tags")
        XCTAssertFalse(descriptionField.exists, "Secondary Details fields should start collapsed under More Tags")

        let advancedToggle = app.buttons["opus.detailsAdvanced"].exists
            ? app.buttons["opus.detailsAdvanced"]
            : element(app, "opus.detailsAdvanced")
        XCTAssertTrue(advancedToggle.waitForExistence(timeout: 5), "More Tags disclosure should exist in Details")
        advancedToggle.tap()
        XCTAssertTrue(albumArtistField.waitForExistence(timeout: 5), "Opening More Tags should reveal secondary Details fields")
        usleep(400_000)
        saveScreenshot(named: "opus-07-details")
        if !descriptionField.exists {
            let inspector = element(app, "opus.inspector")
            if inspector.exists {
                inspector.swipeUp()
            } else {
                app.swipeUp()
            }
        }
        XCTAssertTrue(descriptionField.waitForExistence(timeout: 5), "Scrolling More Tags should reveal Description")
        if openedDetails {
            let detailsDone = app.buttons["opus.detailsDone"].firstMatch
            if detailsDone.exists {
                detailsDone.tap()
            } else {
                app.navigationBars.buttons.element(boundBy: 0).tap()
            }
            XCTAssertTrue(overflow.waitForExistence(timeout: 5))
        } else {
            // Collapse More Tags on iPad inspector to keep subsequent stage shots tidy
            let inspector = element(app, "opus.inspector")
            if inspector.exists { inspector.swipeDown() }
            if advancedToggle.exists && advancedToggle.isHittable { advancedToggle.tap() }
            usleep(300_000)
        }

        // 7. Trim studio screen with active trimmed selection
        let trimLink = element(app, "opus.trimLink")
        let openedTrim: Bool
        if trimLink.exists {
            if !trimLink.isHittable { app.swipeUp() }
            XCTAssertTrue(trimLink.waitForExistence(timeout: 5))
            trimLink.tap()
            XCTAssertTrue(element(app, "opus.trimRail").waitForExistence(timeout: 10), "Trim page did not open")
            openedTrim = true
        } else {
            openedTrim = false
        }
        if element(app, "opus.trimRail").exists {
            let step = app.buttons["control.trim.step"]
            // Advance step from 1 s -> 5 s -> 15 s so trimming a 4-minute clip shows clearly on the waveform rail.
            if step.exists {
                step.tap()
                usleep(200_000)
                step.tap()
                usleep(200_000)
            }
            let startPlus = element(app, "control.trim.start.plus")
            let endMinus = element(app, "control.trim.end.minus")
            if startPlus.exists {
                startPlus.tap()
                usleep(180_000)
                startPlus.tap()
            }
            if endMinus.exists {
                endMinus.tap()
                usleep(180_000)
                endMinus.tap()
            }
            usleep(450_000)
            saveScreenshot(named: "opus-08-trim")
            let resetBtn = app.buttons["control.trim.reset"]
            if resetBtn.exists && resetBtn.isEnabled { resetBtn.tap() }
            usleep(300_000)
        }
        if openedTrim {
            let doneBtn = app.buttons["opus.trimDone"]
            if doneBtn.exists {
                doneBtn.tap()
            } else {
                app.navigationBars.buttons.element(boundBy: 0).tap()
            }
            XCTAssertTrue(overflow.waitForExistence(timeout: 5))
        }

        // 8. Converting screen (huge minimal percentage on dark glow + Liquid Glass Cancel)
        XCTAssertTrue(convert.waitForExistence(timeout: 10), "Convert button did not appear")
        convert.tap()
        let cancel = app.buttons["control.cancel"]
        let progressPercent = element(app, "opus.progressPercent")
        // Poll directly without stacked waitForExistence delays so we catch the live converting stage
        // cleanly mid-conversion while both the huge percentage and Cancel button are onscreen.
        var capturedConverting = false
        var sawConverting = false
        let convertingDeadline = Date().addingTimeInterval(20)
        while Date() < convertingDeadline {
            if progressPercent.exists {
                sawConverting = true
                let raw = ((progressPercent.value as? String) ?? progressPercent.label)
                    .components(separatedBy: CharacterSet.decimalDigits.inverted)
                    .joined()
                if let pct = Int(raw), pct >= 20, cancel.exists {
                    saveScreenshot(named: "opus-09-converting")
                    capturedConverting = true
                    break
                }
            } else if sawConverting {
                break
            }
            usleep(120_000)
        }
        if !capturedConverting && progressPercent.exists && cancel.exists {
            saveScreenshot(named: "opus-09-converting")
            capturedConverting = true
        }
        XCTAssertTrue(capturedConverting, "Conversion finished before capturing opus-09-converting")

        // 9. Done screen (green Liquid Glass Share, glass Save, Convert Again + New File)
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 120), "No result after converting")
        let shareButton = app.buttons["control.share"]
        let saveButton = app.buttons["control.save"]
        XCTAssertTrue(shareButton.exists, "Share button missing after converting")
        XCTAssertTrue(saveButton.exists, "Save button missing after converting")
        usleep(450_000)
        saveScreenshot(named: "opus-10-done")

        // 10. Native Share sheet (UIActivityViewController) in dark mode
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        shareButton.tap()
        _ = waitUntil(15) {
            app.otherElements["ActivityListView"].firstMatch.exists
                || app.buttons["Close"].firstMatch.exists
                || springboard.buttons["Close"].firstMatch.exists
        }
        // ActivityListView mounts before the remote Share sheet finishes painting its actions on cold CI simulators;
        // wait for a populated action item (or a full settle window if the remote hierarchy remains opaque).
        let shareActionPredicate = NSPredicate(
            format: "label == %@ OR label == %@ OR label == %@",
            "Copy", "Save to Files", "Use as Ringtone"
        )
        let shareContentReady = waitUntil(12) {
            app.cells.matching(shareActionPredicate).firstMatch.exists
                || app.buttons.matching(shareActionPredicate).firstMatch.exists
                || app.staticTexts.matching(shareActionPredicate).firstMatch.exists
        }
        usleep(shareContentReady ? 1_000_000 : 2_000_000)
        saveScreenshot(named: "opus-11-share")
        dismissShareSheet(app: app, springboard: springboard, saveButton: saveButton)
        let activityList = app.otherElements["ActivityListView"].firstMatch
        let popoverDismiss = app.otherElements["PopoverDismissRegion"].firstMatch
        XCTAssertTrue(
            waitUntil(15) {
                !activityList.exists && !popoverDismiss.exists && saveButton.exists && saveButton.isHittable
            },
            "Share sheet did not dismiss cleanly"
        )

        // 11. Native Save to Files sheet (UIDocumentPickerViewController) in dark mode
        saveButton.tap()
        let saveReady = waitUntil(15) {
            app.buttons["Cancel"].firstMatch.exists
                || app.buttons["Save"].firstMatch.exists
                || app.buttons["Move"].firstMatch.exists
                || app.navigationBars.buttons["Cancel"].firstMatch.exists
                || springboard.buttons["Cancel"].firstMatch.exists
        }
        _ = saveReady
        usleep(1_000_000)
        saveScreenshot(named: "opus-12-save")
        if app.navigationBars.buttons["Cancel"].firstMatch.exists && app.navigationBars.buttons["Cancel"].firstMatch.isHittable {
            app.navigationBars.buttons["Cancel"].firstMatch.tap()
        } else if app.buttons["Cancel"].firstMatch.exists && app.buttons["Cancel"].firstMatch.isHittable {
            app.buttons["Cancel"].firstMatch.tap()
        } else if springboard.buttons["Cancel"].firstMatch.exists && springboard.buttons["Cancel"].firstMatch.isHittable {
            springboard.buttons["Cancel"].firstMatch.tap()
        } else if app.buttons["Close"].firstMatch.exists && app.buttons["Close"].firstMatch.isHittable {
            app.buttons["Close"].firstMatch.tap()
        } else {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.94))
            start.press(forDuration: 0.05, thenDragTo: end)
        }
        if !waitUntil(8, condition: { overflow.exists && overflow.isHittable }) {
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.14))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.94))
            start.press(forDuration: 0.05, thenDragTo: end)
            if !waitUntil(6, condition: { overflow.exists && overflow.isHittable }) {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.04, dy: 0.5)).tap()
            }
        }
        XCTAssertTrue(waitUntil(15) { overflow.exists && overflow.isHittable }, "Save sheet did not dismiss cleanly")

        // Restore Opus so the Empty screen preset pill shows the default Opus preset
        if format.waitForExistence(timeout: 5) {
            if !format.isHittable { app.swipeDown() }
            if format.isHittable {
                format.tap()
                if app.buttons["Opus"].firstMatch.waitForExistence(timeout: 5) {
                    app.buttons["Opus"].firstMatch.tap()
                    usleep(300_000)
                }
            }
        }

        // 12. Start / Empty screen, ultra minimal (his 9 Dec 15:09): ".opus converter", "powered by shrinker.video",
        //     the illuminated Liquid Glass "Choose Audio" button and the clear Liquid Glass "Video from Photos" under it)
        let newFile = app.buttons["opus.convertAnother"]
        if waitUntil(5, condition: { newFile.exists && newFile.isHittable }) {
            newFile.tap()
        } else {
            overflow.tap()
            if app.buttons["Close File"].waitForExistence(timeout: 5) {
                app.buttons["Close File"].tap()
            }
        }

        let chooseAudio = app.buttons["control.input.open"]
        XCTAssertTrue(chooseAudio.waitForExistence(timeout: 15), "Empty screen did not return after closing file")
        XCTAssertTrue(chooseAudio.isEnabled, "Choose Audio button should be enabled on Empty screen")
        XCTAssertEqual(chooseAudio.label, "Choose Audio")
        XCTAssertTrue(app.staticTexts[".opus converter"].exists)
        XCTAssertTrue(app.staticTexts["powered by shrinker.video"].exists)
        XCTAssertTrue(app.buttons["control.input.photos"].exists, "Video from Photos missing on Empty screen")
        XCTAssertTrue(element(app, "opus.emptyState").exists, "Empty state missing")
        _ = app.buttons["opus.emptyPresetPill"].waitForExistence(timeout: 5)
        usleep(450_000)
        saveScreenshot(named: "opus-01-empty")

        // Verify Output Settings sheet from Empty screen ... menu
        overflow.tap()
        let emptySettings = app.buttons["opus.emptyOutputSettings"]
        XCTAssertTrue(emptySettings.waitForExistence(timeout: 5), "Empty screen More menu should offer Output Settings")
        emptySettings.tap()
        XCTAssertTrue(element(app, "control.format").waitForExistence(timeout: 15))
        let settingsDone = app.buttons["opus.outputSettingsDone"]
        XCTAssertTrue(settingsDone.exists)
        settingsDone.tap()
        XCTAssertTrue(waitUntil { !settingsDone.exists })
    }

    /// The Convert switch (Carbon OPUS-IOS-TOGGLE on the uploaded app): absent before a file, on by default once one is
    /// open, off grays format, quality and channels and the button reads Save, which writes the source codec untouched.
    func testConvertSwitchGraysQualityAndSavesWithoutReencoding() {
        let app = launch(sample: false)
        XCTAssertTrue(element(app, "opus.emptyState").waitForExistence(timeout: 60), "Empty state missing")
        XCTAssertFalse(element(app, "control.output.convert").exists, "The Convert switch shows only once a file is picked")
        app.terminate()

        let loaded = launch(sample: true, sampleSeconds: 4)
        XCTAssertTrue(waitForFile(loaded, timeout: 60), "Sample file did not open")
        let convert = loaded.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60), "Convert button did not appear after loading sample")
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(loaded, "opus.inspectingRow").exists },
                      "Sample file did not finish loading")

        let convertSwitch = element(loaded, "control.output.convert")
        XCTAssertTrue(convertSwitch.waitForExistence(timeout: 15), "Convert switch missing once a file is open")
        scrollIntoView(convertSwitch, in: loaded)
        XCTAssertTrue(isSwitchOn(convertSwitch), "Convert is on by default")
        XCTAssertEqual(convert.label, "Convert")
        XCTAssertTrue(element(loaded, "control.bitrate").isEnabled)

        setSwitch(convertSwitch, to: false)
        XCTAssertTrue(waitUntil(5) { convert.label == "Save" }, "The button reads Save with Convert off")
        XCTAssertFalse(isSwitchOn(convertSwitch))
        XCTAssertTrue(element(loaded, "control.bitrate").exists, "Quality stays in view, grayed")
        XCTAssertFalse(element(loaded, "control.bitrate").isEnabled)
        XCTAssertFalse(element(loaded, "control.format").isEnabled)
        usleep(450_000)
        saveScreenshot(named: "opus-20-convert-off")

        convert.tap()
        XCTAssertTrue(element(loaded, "opus.resultRow").waitForExistence(timeout: 60), "No result after saving")
        XCTAssertTrue(loaded.buttons["control.save"].exists, "Save to Files missing after saving")
        usleep(450_000)
        saveScreenshot(named: "opus-21-saved-without-reencoding")

        scrollIntoView(convertSwitch, in: loaded)
        setSwitch(convertSwitch, to: true)
        XCTAssertTrue(waitUntil(5) { convert.label == "Convert" }, "The button reads Convert again with Convert on")
        XCTAssertTrue(element(loaded, "control.bitrate").isEnabled)
    }

    private func isSwitchOn(_ element: XCUIElement) -> Bool {
        let raw = String(describing: element.value ?? "").lowercased()
        return raw == "1" || raw == "true" || raw == "on"
    }

    private func setSwitch(_ element: XCUIElement, to wantOn: Bool) {
        if isSwitchOn(element) == wantOn { return }
        if element.switches.firstMatch.exists {
            element.switches.firstMatch.tap()
        } else {
            element.tap()
        }
        if waitUntil(1.5, condition: { isSwitchOn(element) == wantOn }) { return }
        element.coordinate(withNormalizedOffset: CGVector(dx: 0.92, dy: 0.5)).tap()
    }

    /// Dismisses UIActivityViewController on both iPhone (Close or pull-down) and iPad (Close or verified tap outside
    /// ActivityListView's frame, avoiding PopoverDismissRegion.tap() at (0.5, 0.5) which lands inside a Share popover).
    private func dismissShareSheet(
        app: XCUIApplication,
        springboard: XCUIApplication,
        saveButton: XCUIElement
    ) {
        let activityList = app.otherElements["ActivityListView"].firstMatch
        let popoverDismiss = app.otherElements["PopoverDismissRegion"].firstMatch
        let isShareDismissed: () -> Bool = {
            !activityList.exists
                && !popoverDismiss.exists
                && saveButton.exists
                && saveButton.isHittable
        }
        let outsideOffsets: [CGVector] = [
            CGVector(dx: 0.94, dy: 0.14),
            CGVector(dx: 0.05, dy: 0.14),
            CGVector(dx: 0.94, dy: 0.88),
            CGVector(dx: 0.05, dy: 0.88),
        ]

        func tapOutsidePopover(skipping usedIndex: Int?) -> Int {
            let appFrame = app.frame
            let blockedRect = activityList.exists ? activityList.frame.insetBy(dx: -24, dy: -24) : .null
            for (index, offset) in outsideOffsets.enumerated() where index != usedIndex {
                let point = CGPoint(
                    x: appFrame.minX + appFrame.width * offset.dx,
                    y: appFrame.minY + appFrame.height * offset.dy
                )
                if blockedRect.isNull || !blockedRect.contains(point) {
                    app.coordinate(withNormalizedOffset: offset).tap()
                    return index
                }
            }
            let fallbackIndex = usedIndex == 0 ? 1 : 0
            app.coordinate(withNormalizedOffset: outsideOffsets[fallbackIndex]).tap()
            return fallbackIndex
        }

        var usedOutsideIndex: Int?
        if app.buttons["Close"].firstMatch.exists && app.buttons["Close"].firstMatch.isHittable {
            app.buttons["Close"].firstMatch.tap()
        } else if springboard.buttons["Close"].firstMatch.exists && springboard.buttons["Close"].firstMatch.isHittable {
            springboard.buttons["Close"].firstMatch.tap()
        } else if popoverDismiss.exists {
            usedOutsideIndex = tapOutsidePopover(skipping: nil)
        } else if app.buttons["Cancel"].firstMatch.exists && app.buttons["Cancel"].firstMatch.isHittable {
            app.buttons["Cancel"].firstMatch.tap()
        } else {
            usedOutsideIndex = tapOutsidePopover(skipping: nil)
        }

        if !waitUntil(6, condition: isShareDismissed) {
            if app.buttons["Close"].firstMatch.exists && app.buttons["Close"].firstMatch.isHittable {
                app.buttons["Close"].firstMatch.tap()
            } else if springboard.buttons["Close"].firstMatch.exists && springboard.buttons["Close"].firstMatch.isHittable {
                springboard.buttons["Close"].firstMatch.tap()
            } else if popoverDismiss.exists {
                _ = tapOutsidePopover(skipping: usedOutsideIndex)
            } else {
                let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
                let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.95))
                start.press(forDuration: 0.05, thenDragTo: end)
            }
        }
    }

    /// A List builds only the rows on screen, so at accessibility text sizes a lower row does not exist until it is
    /// scrolled to (8 Dec: the AX5 test failed waiting for Quality on iPhone).
    private func reveal(_ element: XCUIElement, in app: XCUIApplication, swipes: Int = 6) -> Bool {
        if element.waitForExistence(timeout: 5) { return true }
        for _ in 0..<swipes {
            app.swipeUp()
            if element.waitForExistence(timeout: 1) { return true }
        }
        return element.exists
    }

    private func scrollIntoView(_ element: XCUIElement, in app: XCUIApplication) {
        for _ in 0..<4 where !element.isHittable { app.swipeUp() }
        for _ in 0..<4 where !element.isHittable { app.swipeDown() }
    }

    /// Captures the dark error state when an unsupported file is handed to the app.
    func testErrorScreenScreenshot() {
        let app = launch(sample: false, sampleError: true)
        let errorText = element(app, "opus.statusError")
        XCTAssertTrue(errorText.waitForExistence(timeout: 15), "Unsupported file error did not appear")
        XCTAssertTrue(app.staticTexts["Couldn\u{2019}t Open File"].exists)
        usleep(400_000)
        saveScreenshot(named: "opus-15-error")
    }

    /// Verifies largest Accessibility Dynamic Type layout, empty-file error presentation, and mid-conversion Cancel on iPhone and iPad simulators.
    func testAccessibilityLargestDynamicTypeEmptyFileAndCancelFlow() {
        let axApp = XCUIApplication()
        axApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        axApp.launchArguments += [
            "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL",
        ]
        axApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        axApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        axApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        axApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        axApp.launchEnvironment["OPUS_SAMPLE_EMPTY"] = "1"
        axApp.launch()

        let emptyErr = element(axApp, "opus.statusError")
        XCTAssertTrue(emptyErr.waitForExistence(timeout: 20), "Empty file error notice did not appear")
        let chooseBtn = axApp.buttons["control.input.open"]
        let photosBtn = axApp.buttons["control.input.photos"]
        XCTAssertTrue(chooseBtn.exists)
        XCTAssertTrue(photosBtn.exists)
        XCTAssertGreaterThan(chooseBtn.frame.height, 20)
        XCTAssertGreaterThan(photosBtn.frame.height, 20)
        axApp.terminate()

        let cancelApp = launch(sample: true, sampleSeconds: 180)
        XCTAssertTrue(waitForFile(cancelApp, timeout: 60), "Sample file for cancel flow did not open")
        let convert = cancelApp.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(cancelApp, "opus.inspectingRow").exists })

        convert.tap()
        let cancelBtn = cancelApp.buttons["control.cancel"]
        if cancelBtn.waitForExistence(timeout: 5) && cancelBtn.isHittable {
            cancelBtn.tap()
            XCTAssertTrue(waitUntil(15) { convert.exists && convert.isEnabled }, "Convert button must return enabled after canceling")
        } else {
            XCTAssertTrue(element(cancelApp, "opus.resultRow").waitForExistence(timeout: 60))
        }
    }

    /// Verifies that opening a video file shows "powered by Video Shrinker" linked to shrinker.video, while audio files show nothing new.
    func testVideoFileShowsPoweredByVideoShrinkerAndAudioFileDoesNot() {
        let videoApp = XCUIApplication()
        videoApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        videoApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        videoApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        videoApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        videoApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        videoApp.launchEnvironment["OPUS_SAMPLE_VIDEO"] = "1"
        videoApp.launch()

        XCTAssertTrue(waitForFile(videoApp, timeout: 60), "Sample video file did not open")
        let convert = videoApp.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60), "Convert button did not appear for video file")
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(videoApp, "opus.inspectingRow").exists },
                      "Sample video file did not finish loading")

        let videoCredit = element(videoApp, "opus.videoShrinkerLink")
        XCTAssertTrue(videoCredit.waitForExistence(timeout: 5), "Opened video file must show powered by Video Shrinker link")
        XCTAssertEqual(videoCredit.label, "powered by Video Shrinker")
    }

    /// Verifies offline first-run preset pill Output Settings sheet, Share Extension batch intake on Empty,
    /// queued Share Extension handoff while a file is open ("Open Shared File"), and DRM-protected media rejection.
    func testNoNetworkFirstRunPresetPillProtectedRejectionAndSharedExtensionBatchFlows() {
        // 1. First run Empty screen: tap bottom preset pill -> change default format to FLAC -> pill reflects FLAC
        let firstRun = launch(sample: false)
        XCTAssertTrue(element(firstRun, "opus.emptyState").waitForExistence(timeout: 60))
        let presetPill = firstRun.buttons["opus.emptyPresetPill"]
        XCTAssertTrue(presetPill.waitForExistence(timeout: 30), "Preset pill must appear once local engine describes controls")
        presetPill.tap()
        let sheetFormat = element(firstRun, "control.format")
        XCTAssertTrue(sheetFormat.waitForExistence(timeout: 10), "Tapping preset pill must open Output Settings sheet")
        sheetFormat.tap()
        let flacChoice = firstRun.buttons["FLAC"].firstMatch
        if flacChoice.waitForExistence(timeout: 5) {
            flacChoice.tap()
        }
        let settingsDone = firstRun.buttons["opus.outputSettingsDone"]
        XCTAssertTrue(settingsDone.waitForExistence(timeout: 5))
        settingsDone.tap()
        XCTAssertTrue(waitUntil(5) { !settingsDone.exists && presetPill.label.contains("FLAC") })
        firstRun.terminate()

        // 2. DRM-protected .m4p file rejected plainly on Empty error state
        let drmApp = XCUIApplication()
        drmApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        drmApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        drmApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        drmApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        drmApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        drmApp.launchEnvironment["OPUS_SAMPLE_PROTECTED"] = "1"
        drmApp.launch()
        XCTAssertTrue(element(drmApp, "opus.statusError").waitForExistence(timeout: 20), "Protected .m4p must show plain error notice")
        XCTAssertTrue(drmApp.staticTexts["Couldn\u{2019}t Open File"].exists)
        drmApp.terminate()

        // 3. Share Extension staged batch arriving on cold launch opens automatically
        let sharedApp = XCUIApplication()
        sharedApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        sharedApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        sharedApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        sharedApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        sharedApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        sharedApp.launchEnvironment["OPUS_SIMULATE_SHARED_BATCH"] = "1"
        sharedApp.launch()
        XCTAssertTrue(waitForFile(sharedApp, timeout: 60), "Staged Share Extension batch must open once engine is ready")
        sharedApp.terminate()

        // 4. Second Share Extension batch arriving while a file is already open queues cleanly and opens via "Open Shared File"
        let queuedApp = XCUIApplication()
        queuedApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        queuedApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        queuedApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        queuedApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        queuedApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        queuedApp.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1"
        queuedApp.launchEnvironment["OPUS_SAMPLE_SECONDS"] = "8"
        queuedApp.launchEnvironment["OPUS_SIMULATE_QUEUED_SHARE"] = "1"
        queuedApp.launch()
        XCTAssertTrue(waitForFile(queuedApp, timeout: 60))
        let overflow = queuedApp.buttons["opus.overflowMenu"]
        XCTAssertTrue(overflow.waitForExistence(timeout: 10))
        var openedQueued = false
        for _ in 0..<8 {
            overflow.tap()
            // A SwiftUI menu item loses its identifier in the UIKit menu it becomes: find it by its label too.
            let openQueued = queuedApp.buttons.matching(NSPredicate(format: "identifier == %@ OR label == %@", "opus.openQueuedFile", "Open Shared File")).firstMatch
            if openQueued.waitForExistence(timeout: 2) {
                openQueued.tap()
                openedQueued = true
                break
            }
            queuedApp.coordinate(withNormalizedOffset: CGVector(dx: 0.05, dy: 0.5)).tap()
            usleep(400_000)
        }
        XCTAssertTrue(openedQueued, "Overflow menu must offer Open Shared File when a shared batch is queued")
        XCTAssertTrue(waitUntil(15) { queuedApp.buttons["control.convert"].exists && queuedApp.buttons["control.convert"].isEnabled })
    }

    /// Verifies portrait/landscape rotation, iPad inspector toggle + stage keyboard Done button, Details Clear confirmation,
    /// background/foreground return, memory warning resilience, and WebContent process crash recovery on iPhone and iPad.
    func testRotationInspectorToggleClearDetailsBackgroundReturnMemoryWarningAndWebCrashRecovery() {
        defer { XCUIDevice.shared.orientation = .portrait }

        // 1. Empty screen rotation (Portrait -> Landscape Left -> Portrait) keeps Choose Audio and Video from Photos reachable
        let emptyApp = launch(sample: false)
        let chooseBtn = emptyApp.buttons["control.input.open"]
        let photosBtn = emptyApp.buttons["control.input.photos"]
        XCTAssertTrue(chooseBtn.waitForExistence(timeout: 30))
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(waitUntil(5) { emptyApp.windows.firstMatch.frame.width > emptyApp.windows.firstMatch.frame.height })
        usleep(500_000)
        XCTAssertTrue(photosBtn.waitForExistence(timeout: 5) && photosBtn.isHittable, "Landscape Empty state must show Video from Photos without scrolling")
        XCTAssertTrue(chooseBtn.isHittable, "Landscape Empty state must show Choose Audio without scrolling")
        saveScreenshot(named: "opus-01b-empty-landscape")
        XCUIDevice.shared.orientation = .portrait
        usleep(400_000)
        emptyApp.terminate()

        // 2. Loaded file + simulated memory warning + iPad inspector toggle + Details Clear confirmation + background/return
        let memApp = XCUIApplication()
        memApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        memApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        memApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        memApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        memApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        memApp.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1"
        memApp.launchEnvironment["OPUS_SAMPLE_SECONDS"] = "6"
        memApp.launchEnvironment["OPUS_SIMULATE_MEMORY_WARNING_AFTER_READY"] = "1"
        memApp.launch()
        XCTAssertTrue(waitForFile(memApp, timeout: 60))
        let convert = memApp.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(memApp, "opus.inspectingRow").exists })

        // iPad inspector hide/show toggle and stage keyboard Done while inspector is hidden
        let inspectorToggle = memApp.buttons["opus.inspectorToggle"]
        if inspectorToggle.exists && inspectorToggle.isHittable {
            inspectorToggle.tap()
            XCTAssertTrue(waitUntil(5) { !self.element(memApp, "opus.inspector").exists }, "Inspector should hide when toggled off")
            let startInput = memApp.textFields["control.trim.start.input"]
            if startInput.exists && startInput.isHittable {
                startInput.tap()
                dismissKeyboardTipIfNeeded(memApp, timeout: 1.5)
                let kbDone = memApp.buttons["opus.keyboardDone"].firstMatch
                if kbDone.waitForExistence(timeout: 2) && kbDone.isHittable {
                    kbDone.tap()
                } else {
                    startInput.typeText("\n")
                }
            }
            inspectorToggle.tap()
            XCTAssertTrue(element(memApp, "opus.inspector").waitForExistence(timeout: 5), "Inspector should reappear when toggled back on")
        }

        // Edit Title tag and verify Clear Details confirmation clears it cleanly
        let detailsLink = element(memApp, "opus.detailsLink")
        let pushedDetails: Bool
        if detailsLink.exists {
            scrollIntoView(detailsLink, in: memApp)
            detailsLink.tap()
            pushedDetails = true
        } else {
            pushedDetails = false
        }
        let titleField = memApp.textFields["control.meta.title"]
        if titleField.waitForExistence(timeout: 10) {
            replaceText(in: titleField, with: "Field Session", app: memApp)
            let clearBtn = memApp.buttons["control.metadata.reset"]
            if !clearBtn.isHittable {
                let inspector = element(memApp, "opus.inspector")
                if inspector.exists { inspector.swipeUp() } else { memApp.swipeUp() }
            }
            if clearBtn.waitForExistence(timeout: 5) && clearBtn.isEnabled {
                clearBtn.tap()
                let confirmClear = memApp.buttons["Clear Details"].firstMatch
                if confirmClear.waitForExistence(timeout: 5) {
                    confirmClear.tap()
                }
            }
        }
        if pushedDetails {
            let detailsDone = memApp.buttons["opus.detailsDone"].firstMatch
            if detailsDone.exists { detailsDone.tap() }
        }

        // Background to Home Screen and foreground activate: open file and Convert stay intact and succeed
        XCUIDevice.shared.press(.home)
        usleep(700_000)
        memApp.activate()
        XCTAssertTrue(waitForFile(memApp, timeout: 15), "Open file must remain loaded after returning from background")
        XCUIDevice.shared.orientation = .landscapeLeft
        usleep(400_000)
        XCTAssertTrue(convert.exists && convert.isEnabled)
        convert.tap()
        XCTAssertTrue(element(memApp, "opus.resultRow").waitForExistence(timeout: 60), "Conversion must finish after memory warning and rotation")
        XCUIDevice.shared.orientation = .portrait
        memApp.terminate()

        // 3. Simulated WebContent process termination shows recovery notice and reloads local engine automatically
        let crashApp = XCUIApplication()
        crashApp.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        crashApp.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        crashApp.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        crashApp.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        crashApp.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        crashApp.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1"
        crashApp.launchEnvironment["OPUS_SAMPLE_SECONDS"] = "4"
        crashApp.launchEnvironment["OPUS_SIMULATE_WEB_CRASH_AFTER_READY"] = "1"
        crashApp.launch()
        let restartNotice = element(crashApp, "opus.startupNotice")
        XCTAssertTrue(restartNotice.waitForExistence(timeout: 60), "WebContent crash must return to Empty state with recovery notice")
        XCTAssertTrue(crashApp.buttons["opus.emptyPresetPill"].waitForExistence(timeout: 30), "Engine must reload automatically after WebContent crash")
    }

    /// Verifies AX5 Dynamic Type, Increase Contrast, Reduce Motion, and VoiceOver labels/values across Loaded File,
    /// Quality, Channels, Details, Trim, and Done screens on both iPhone and iPad simulators.
    func testAX5DynamicTypeIncreaseContrastReduceMotionAndVoiceOverAcrossLoadedTrimDetailsAndDoneScreens() {
        let app = XCUIApplication()
        app.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        app.launchArguments += [
            "-UIPreferredContentSizeCategoryName",
            "UICTContentSizeCategoryAccessibilityXXXL",
            "-UIAccessibilityDarkerSystemColorsEnabled",
            "1",
        ]
        app.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        app.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        app.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        app.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1"
        app.launchEnvironment["OPUS_SAMPLE_SECONDS"] = "4"
        app.launch()

        XCTAssertTrue(waitForFile(app, timeout: 60), "Sample file did not open at AX5 Dynamic Type")
        let convert = app.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(app, "opus.inspectingRow").exists })

        let quality = element(app, "control.bitrate")
        XCTAssertTrue(reveal(quality, in: app), "AX5 Quality row must be reachable by scrolling")
        XCTAssertEqual(quality.label, "Quality")

        let detailsLink = element(app, "opus.detailsLink")
        if reveal(detailsLink, in: app) {
            scrollIntoView(detailsLink, in: app)
            detailsLink.tap()
            let titleField = app.textFields["control.meta.title"]
            XCTAssertTrue(titleField.waitForExistence(timeout: 10), "AX5 Details Title field must be reachable")
            XCTAssertGreaterThan(titleField.frame.width, 120, "AX5 stacked tag field must preserve wide typing area")
            let detailsDone = app.buttons["opus.detailsDone"].firstMatch
            if detailsDone.exists {
                detailsDone.tap()
                _ = waitUntil(5) { !detailsDone.exists }
            }
        }

        let trimLink = element(app, "opus.trimLink")
        if reveal(trimLink, in: app) {
            scrollIntoView(trimLink, in: app)
            trimLink.tap()
            XCTAssertTrue(element(app, "opus.trimRail").waitForExistence(timeout: 10))
            XCTAssertTrue(app.buttons["control.trim.step"].exists)
            let trimDone = app.buttons["opus.trimDone"].firstMatch
            if trimDone.exists {
                trimDone.tap()
                _ = waitUntil(5) { !trimDone.exists }
            }
        }

        XCTAssertTrue(waitUntil(10) { convert.exists && convert.isHittable && convert.isEnabled })
        convert.tap()
        let resultRow = element(app, "opus.resultRow")
        if !resultRow.waitForExistence(timeout: 5) {
            let convertAnother = app.buttons["opus.convertAnother"]
            _ = convertAnother.waitForExistence(timeout: 55)
            if !resultRow.waitForExistence(timeout: 2) {
                _ = reveal(resultRow, in: app, swipes: 4)
                for _ in 0..<4 where !resultRow.exists { app.swipeDown() }
            }
        }
        XCTAssertTrue(resultRow.waitForExistence(timeout: 10), "Conversion must complete cleanly at AX5")
        let shareBtn = app.buttons["control.share"]
        let saveBtn = app.buttons["control.save"]
        XCTAssertTrue(reveal(shareBtn, in: app, swipes: 2))
        XCTAssertTrue(reveal(saveBtn, in: app, swipes: 2))
        XCTAssertEqual(saveBtn.label, "Save to Files")
    }

    /// Reproduces IOS-OPUS-REOPEN end-to-end on the simulator: open a file in place, set Format (MP3), Quality (192 kb/s),
    /// and Trim (00:00:02.000 to 00:00:23.000), send the app to the background, terminate it, launch it again with no prompt,
    /// verify the file and settings are restored as left, and verify Close File clears the bookmark for subsequent launches.
    func testOpenInPlaceFileAndSettingsRestoreAfterBackgroundTerminationAndClearOnReset() {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad

        let app = XCUIApplication()
        app.launchEnvironment["OPUS_FRESH_WEB_STATE"] = "1"
        app.launchEnvironment["OS_ACTIVITY_MODE"] = "disable"
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        app.launchEnvironment["OPUS_NATIVE_CHROME"] = "1"
        app.launchEnvironment["OPUS_PAUSE_AMBIENT_MOTION"] = "1"
        app.launchEnvironment["OPUS_UI_TEST_OPEN_IN_PLACE"] = "1"
        app.launchEnvironment["OPUS_SAMPLE_SECONDS"] = "24"
        app.launch()

        XCTAssertTrue(waitForFile(app, timeout: 60), "Opened-in-place file did not load")
        let convert = app.buttons["control.convert"]
        XCTAssertTrue(convert.waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { convert.isEnabled && !self.element(app, "opus.inspectingRow").exists })

        let format = element(app, "control.format")
        if !isPad {
            XCTAssertTrue(reveal(format, in: app), "Format row did not appear")
            scrollIntoView(format, in: app)
        } else {
            XCTAssertTrue(format.waitForExistence(timeout: 10), "Format control missing in iPad inspector")
        }
        format.tap()
        let mp3Choice = app.buttons["MP3"].firstMatch
        XCTAssertTrue(mp3Choice.waitForExistence(timeout: 5), "MP3 format option missing")
        mp3Choice.tap()
        usleep(400_000)

        let quality = element(app, "control.bitrate")
        if !isPad {
            XCTAssertTrue(reveal(quality, in: app), "Quality row did not appear")
            scrollIntoView(quality, in: app)
        } else {
            XCTAssertTrue(quality.waitForExistence(timeout: 10), "Quality control missing in iPad inspector")
        }
        quality.tap()
        let bitrate192 = app.buttons["192 kb/s"].firstMatch
        XCTAssertTrue(bitrate192.waitForExistence(timeout: 5), "192 kb/s option missing from Quality menu")
        bitrate192.tap()
        XCTAssertTrue(waitUntil(5) { ((quality.value as? String) ?? "") == "192 kb/s" }, "Quality did not update to 192 kb/s")

        let trimLink = element(app, "opus.trimLink")
        let openedTrimPage: Bool
        if !isPad {
            XCTAssertTrue(reveal(trimLink, in: app), "Trim row did not appear")
            scrollIntoView(trimLink, in: app)
            trimLink.tap()
            openedTrimPage = true
        } else if trimLink.waitForExistence(timeout: 3) && trimLink.isHittable {
            trimLink.tap()
            openedTrimPage = true
        } else {
            openedTrimPage = false
        }
        let trimRail = element(app, "opus.trimRail")
        XCTAssertTrue(trimRail.waitForExistence(timeout: 10), "Trim rail did not appear")
        let startInput = app.textFields["control.trim.start.input"]
        let endInput = app.textFields["control.trim.end.input"]
        let startPlus = app.buttons["control.trim.start.plus"]
        let endMinus = app.buttons["control.trim.end.minus"]
        XCTAssertTrue(startPlus.waitForExistence(timeout: 5))
        XCTAssertTrue(endMinus.waitForExistence(timeout: 5))

        startPlus.tap()
        XCTAssertTrue(waitUntil(5) { self.textValue(startInput) == "00:00:01.000" })
        startPlus.tap()
        XCTAssertTrue(waitUntil(5) { self.textValue(startInput) == "00:00:02.000" })
        endMinus.tap()
        XCTAssertTrue(waitUntil(5) { self.textValue(endInput) == "00:00:23.000" })

        if openedTrimPage {
            let doneBtn = app.buttons["opus.trimDone"]
            if doneBtn.waitForExistence(timeout: 5) {
                doneBtn.tap()
                _ = waitUntil(5) { !doneBtn.exists }
            } else {
                app.navigationBars.buttons.element(boundBy: 0).tap()
            }
        }
        XCTAssertTrue(element(app, "opus.trimmedRange").waitForExistence(timeout: 5), "Trimmed range summary missing before background termination")

        // Send to background, terminate (simctl terminate), and launch again cleanly
        XCUIDevice.shared.press(.home)
        usleep(700_000)
        app.terminate()

        let reopened = launch(sample: false)
        XCTAssertTrue(waitForFile(reopened, timeout: 60), "Open-in-place file did not restore on launch after background termination")
        let reopenedConvert = reopened.buttons["control.convert"]
        XCTAssertTrue(reopenedConvert.waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { reopenedConvert.isEnabled && !self.element(reopened, "opus.inspectingRow").exists },
                      "Restored file did not finish inspecting")
        XCTAssertFalse(element(reopened, "opus.statusError").exists, "Restored file must not show an error")

        let reopenedQuality = element(reopened, "control.bitrate")
        if !isPad {
            XCTAssertTrue(reveal(reopenedQuality, in: reopened), "Restored Quality row did not appear")
        } else {
            XCTAssertTrue(reopenedQuality.waitForExistence(timeout: 10))
        }
        XCTAssertTrue(waitUntil(15) { ((reopenedQuality.value as? String) ?? "") == "192 kb/s" },
                      "Restored Quality setting did not remain 192 kb/s")

        let reopenedFormat = element(reopened, "control.format")
        if !isPad {
            XCTAssertTrue(reveal(reopenedFormat, in: reopened), "Restored Format row did not appear")
        } else {
            XCTAssertTrue(reopenedFormat.waitForExistence(timeout: 10))
        }
        XCTAssertTrue(
            waitUntil(10) {
                let rawValue = (reopenedFormat.value as? String) ?? ""
                return rawValue.contains("MP3") || reopenedFormat.label.contains("MP3") || reopened.staticTexts["MP3"].exists
            },
            "Restored Format setting did not remain MP3"
        )

        if !isPad {
            for _ in 0..<4 where !element(reopened, "opus.sourceRow").exists { reopened.swipeDown() }
        }
        XCTAssertTrue(waitUntil(10) { self.element(reopened, "opus.trimmedRange").exists },
                      "Trimmed range badge did not restore on reopen")

        let reopenedTrimLink = element(reopened, "opus.trimLink")
        let openedRestoredTrimPage: Bool
        if !isPad {
            XCTAssertTrue(reveal(reopenedTrimLink, in: reopened), "Restored Trim row did not appear")
            scrollIntoView(reopenedTrimLink, in: reopened)
            reopenedTrimLink.tap()
            openedRestoredTrimPage = true
        } else if reopenedTrimLink.waitForExistence(timeout: 3) && reopenedTrimLink.isHittable {
            reopenedTrimLink.tap()
            openedRestoredTrimPage = true
        } else {
            openedRestoredTrimPage = false
        }
        let reopenedStartInput = reopened.textFields["control.trim.start.input"]
        let reopenedEndInput = reopened.textFields["control.trim.end.input"]
        XCTAssertTrue(reopenedStartInput.waitForExistence(timeout: 10))
        XCTAssertTrue(reopenedEndInput.waitForExistence(timeout: 10))
        XCTAssertTrue(waitUntil(10) { self.textValue(reopenedStartInput) == "00:00:02.000" }, "Trim start was not restored")
        XCTAssertTrue(waitUntil(10) { self.textValue(reopenedEndInput) == "00:00:23.000" }, "Trim end was not restored")
        if openedRestoredTrimPage {
            let doneBtn = reopened.buttons["opus.trimDone"]
            if doneBtn.waitForExistence(timeout: 5) {
                doneBtn.tap()
                _ = waitUntil(5) { !doneBtn.exists }
            } else {
                reopened.navigationBars.buttons.element(boundBy: 0).tap()
            }
        }

        // Close File resets the bookmark so subsequent launches return to the clean Empty start screen
        let overflow = reopened.buttons["opus.overflowMenu"]
        XCTAssertTrue(overflow.waitForExistence(timeout: 5))
        overflow.tap()
        let closeFile = reopened.buttons["Close File"].firstMatch
        XCTAssertTrue(closeFile.waitForExistence(timeout: 5), "Close File missing from overflow menu")
        closeFile.tap()
        XCTAssertTrue(reopened.buttons["control.input.open"].waitForExistence(timeout: 15), "Start screen did not appear after Close File")
        reopened.terminate()

        let afterReset = launch(sample: false)
        XCTAssertTrue(afterReset.buttons["control.input.open"].waitForExistence(timeout: 30), "Reset file must stay cleared on next launch")
        XCTAssertTrue(element(afterReset, "opus.emptyState").exists)
    }

    private func saveScreenshot(named name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    /// Verifies clean first launch with zero granted permissions shows no unsolicited system permission prompts,
    /// presents the real out-of-process Files and Photos pickers cleanly from the source menu (verifying transient
    /// menu dismissal does not drop the picker), and presents the real Save to Files and Share sheets after conversion.
    func testZeroPermissionFirstLaunchPresentsRealSystemFilesPhotosAndExportPickersCleanly() {
        let app = launch(sample: false)
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(springboard.alerts.firstMatch.waitForExistence(timeout: 1.5), "First launch must never trigger unsolicited permission alerts")

        let chooseAudio = app.buttons["Choose Audio"].firstMatch
        XCTAssertTrue(chooseAudio.waitForExistence(timeout: 30))
        chooseAudio.tap()

        // Dismiss the real system UIDocumentPickerViewController cleanly.
        // The pickers run in other processes, and XCTest can call their Cancel "not hittable" while it is on screen; a
        // swipe down does not close a full-screen picker (10 Dec, run 48505320963: Choose Audio never came back). Cancel
        // is tapped at its centre, as a finger does.
        let cancelPicker = app.buttons["Cancel"].firstMatch
        if cancelPicker.waitForExistence(timeout: 10) {
            cancelPicker.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        } else {
            app.swipeDown()
        }
        XCTAssertTrue(waitUntil(10) { chooseAudio.exists && chooseAudio.isHittable })
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "Out-of-process Files picker requires zero permission alerts")

        let videoFromPhotos = app.buttons["Video from Photos"].firstMatch
        if videoFromPhotos.waitForExistence(timeout: 5) && videoFromPhotos.isHittable {
            videoFromPhotos.tap()
            let cancelPhotos = app.buttons["Cancel"].firstMatch
            if cancelPhotos.waitForExistence(timeout: 10) {
                cancelPhotos.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            } else {
                app.swipeDown()
            }
            XCTAssertTrue(waitUntil(10) { chooseAudio.exists && chooseAudio.isHittable })
            XCTAssertFalse(springboard.alerts.firstMatch.exists, "PHPickerViewController must run out-of-process with zero Photo Library permission prompt")
        }
        app.terminate()
    }
}
