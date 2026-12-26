import UIKit
import XCTest

@MainActor
final class OpusConverterUITests: XCTestCase, OpusUITestHelpers {
    override func setUpWithError() throws {
        continueAfterFailure = false
        XCUIDevice.shared.orientation = .portrait
    }

    private func launchConfigured(_ app: XCUIApplication) {
        terminateApp(app)
        app.launch()
        if !app.wait(for: .runningForeground, timeout: 25) {
            terminateApp(app)
            app.launch()
            _ = app.wait(for: .runningForeground, timeout: 25)
        }
    }

    private func launch(
        sample: Bool = false, sampleSeconds: Int? = nil, _ extra: [String: String] = [:], arguments: [String] = []
    ) -> XCUIApplication {
        let app = XCUIApplication()
        app.launchEnvironment = [
            "OPUS_FRESH_WEB_STATE": "1", "OS_ACTIVITY_MODE": "disable", "OS_ACTIVITY_DT_MODE": "NO",
            "OPUS_NATIVE_CHROME": "1", "OPUS_PAUSE_AMBIENT_MOTION": "1",
        ].merging(extra) { $1 }
        app.launchArguments = arguments
        if sample { app.launchEnvironment["OPUS_SAMPLE_AUDIO"] = "1" }
        if let sampleSeconds { app.launchEnvironment["OPUS_SAMPLE_SECONDS"] = String(sampleSeconds) }
        launchConfigured(app)
        return app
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

    func testTrimMinusPlusStepTypedTimeHandlesPlayheadScanAndScreenshots() {
        let app = launch(sample: true)
        XCTAssertTrue(waitForFile(app, timeout: 60), "the sample recording did not open")
        openTrim(app)

        let seekRail = element(app, "opus.seekRail"), trimRail = element(app, "opus.trimRail")
        let playhead = element(app, "control.trim.position"), current = app.staticTexts["opus.trimCurrent"]
        let startBar = element(app, "control.trim.start"), endBar = element(app, "control.trim.end")
        let start = app.textFields["control.trim.start.input"], end = app.textFields["control.trim.end.input"]
        let startMinus = app.buttons["control.trim.start.minus"], startPlus = app.buttons["control.trim.start.plus"]
        let endMinus = app.buttons["control.trim.end.minus"], endPlus = app.buttons["control.trim.end.plus"]
        let step = app.buttons["control.trim.step"], play = app.buttons["control.trim.play"]
        let back = app.buttons["control.trim.rewind"], forward = app.buttons["control.trim.forward"]
        let done = app.buttons["opus.trimDone"]

        for target in [playhead, startBar, endBar, startMinus, startPlus, endMinus, endPlus, step, play, back, forward] {
            XCTAssertTrue(target.exists, "Missing \(target)")
            XCTAssertGreaterThanOrEqual(target.frame.height, 43.5, "\(target) is too low for a thumb")
            XCTAssertGreaterThanOrEqual(target.frame.width, 43.5, "\(target) is too narrow for a thumb")
            XCTAssertFalse(target.label.isEmpty, "\(target) has nothing for VoiceOver to say")
        }
        for own in [done, app.buttons["opus.trimCancel"]] {
            XCTAssertFalse(own.label.isEmpty)
            XCTAssertGreaterThanOrEqual(own.frame.height, 43.5, "\(own) is too low for a thumb")
            XCTAssertGreaterThanOrEqual(own.frame.width, 43.5, "\(own) is too narrow for a thumb")
        }
        XCTAssertEqual(textValue(start), "0:00.000")
        XCTAssertEqual(textValue(end), "0:24.000")
        XCTAssertGreaterThanOrEqual(start.frame.height, 43.5)
        start.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 1)).withOffset(CGVector(dx: 0, dy: -1)).tap()
        XCTAssertTrue(waitUntil { app.keyboards.firstMatch.exists || self.hasFocus(start) }, "A touch at the foot of the start time types into it")
        dismissKeyboardTipIfNeeded(app, timeout: 1.5)
        start.typeText("\n")
        XCTAssertTrue(waitUntil { !self.hasFocus(start) })

        for expected in ["5 s", "15 s", "250 ms", "500 ms", "1 s"] {
            step.tap()
            XCTAssertTrue(waitUntil { (step.value as? String) == expected }, "Expected step \(expected)")
        }

        startPlus.tap()
        XCTAssertTrue(waitUntil { self.textValue(start) == "0:01.000" }, "A tap on plus moves the start one step")
        XCTAssertTrue(waitUntil { self.currentTime(current) == "0:01.000" }, "The playhead goes to the start that moved")
        startMinus.tap()
        XCTAssertTrue(waitUntil { self.textValue(start) == "0:00.000" })
        startPlus.press(forDuration: 1.2)
        XCTAssertTrue(waitUntil { self.seconds(self.textValue(start)) > 1.2 }, "Holding plus runs at two seconds a second: \(textValue(start))")
        let held = seconds(textValue(start))
        usleep(500_000)
        XCTAssertEqual(seconds(textValue(start)), held, "Letting go stops it")

        endMinus.tap()
        XCTAssertTrue(waitUntil { self.textValue(end) == "0:23.000" }, "A tap on minus moves the end one step")
        XCTAssertTrue(waitUntil { self.currentTime(current) == "0:21.000" }, "Moving the end plays its last two seconds")
        endPlus.tap()
        XCTAssertTrue(waitUntil { self.textValue(end) == "0:24.000" })

        let kept = textValue(start)
        type("9:99", into: start, app: app)
        let problem = element(app, "opus.trimStatus")
        XCTAssertTrue(problem.waitForExistence(timeout: 5), "A time that cannot be says so")
        XCTAssertTrue(waitUntil { self.textValue(start) == kept }, "and the old time stays")
        type("2.5", into: start, app: app)
        XCTAssertTrue(waitUntil { self.textValue(start) == "0:02.500" }, "Typed seconds: \(textValue(start))")
        XCTAssertTrue(waitUntil { !problem.exists }, "A good time clears the sentence")
        type("9:00:00", into: end, app: app)
        XCTAssertTrue(waitUntil { self.textValue(end) == "0:24.000" }, "Past the end is the end")

        startBar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: trimRail.coordinate(withNormalizedOffset: CGVector(dx: 0.30, dy: 0.5)))
        XCTAssertTrue(waitUntil { self.seconds(self.textValue(start)) > 4 }, "Dragging the start bar: \(textValue(start))")
        endBar.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: trimRail.coordinate(withNormalizedOffset: CGVector(dx: 0.78, dy: 0.5)))
        XCTAssertTrue(waitUntil { self.seconds(self.textValue(end)) < 21 }, "Dragging the end bar: \(textValue(end))")

        let before = currentTime(current)
        seekRail.coordinate(withNormalizedOffset: CGVector(dx: 0.52, dy: 0.5)).tap()
        XCTAssertTrue(waitUntil { self.currentTime(current) != before }, "A touch on the upper line takes the playhead there")
        playhead.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
            .press(forDuration: 0.05, thenDragTo: seekRail.coordinate(withNormalizedOffset: CGVector(dx: 0.40, dy: 0.5)))
        usleep(300_000)
        let parked = seconds(currentTime(current))
        forward.tap()
        XCTAssertTrue(waitUntil { abs(self.seconds(self.currentTime(current)) - parked - 1) < 0.002 }, "Forward is one step")
        back.tap()
        XCTAssertTrue(waitUntil { abs(self.seconds(self.currentTime(current)) - parked) < 0.002 }, "and back one step")
        forward.press(forDuration: 1.0)
        XCTAssertTrue(waitUntil { self.seconds(self.currentTime(current)) > parked + 0.5 }, "Holding forward runs ahead")
        back.press(forDuration: 0.8)
        play.tap()
        XCTAssertTrue(waitUntil { play.label == "Pause" }, "Play became pause")
        play.tap()
        XCTAssertTrue(waitUntil { play.label == "Play" })

        let from = textValue(start), to = textValue(end)
        done.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 1)).withOffset(CGVector(dx: 0, dy: -2)).tap()
        let range = element(app, "opus.trimmedRange")
        XCTAssertTrue(range.waitForExistence(timeout: 5), "The kept part shows on the file screen")
        XCTAssertEqual(range.label, "\(from) to \(to)")
        openTrim(app)
        XCTAssertEqual(textValue(start), from)
        XCTAssertEqual(textValue(end), to)
        startPlus.tap()
        endMinus.tap()
        XCTAssertTrue(waitUntil { self.textValue(start) != from && self.textValue(end) != to })
        app.buttons["opus.trimCancel"].tap()
        XCTAssertTrue(waitUntil { range.exists && range.label == "\(from) to \(to)" }, "Cancel brings both back: \(range.label)")
    }

    private func seconds(_ time: String) -> Double {
        time.split(separator: ":").reduce(0) { $0 * 60 + (Double($1) ?? .nan) }
    }

    private func hasFocus(_ field: XCUIElement) -> Bool { field.value(forKey: "hasKeyboardFocus") as? Bool ?? false }

    private func type(_ text: String, into field: XCUIElement, app: XCUIApplication) {
        field.tap()
        dismissKeyboardTipIfNeeded(app, timeout: 1.5)
        if !waitUntil(3, condition: { hasFocus(field) }) { field.tap() }
        usleep(300_000)
        field.typeText(text + "\n")
    }

    func testOpensDarkWhateverTheSystemAppearance() {
        let systemStyle = UIScreen.main.traitCollection.userInterfaceStyle
        let app = launch(sample: true)
        XCTAssertTrue(waitForFile(app, timeout: 60), "Sample file did not open")
        usleep(800_000)
        let luminance = Self.meanLuminance(XCUIScreen.main.screenshot().image)
        saveScreenshot(named: "opus-opens-dark")
        XCTAssertLessThan(
            luminance, 0.3,
            "Opus Converter must open dark (mean luminance \(luminance), system style \(systemStyle.rawValue))"
        )
    }

    private static func meanLuminance(_ image: UIImage) -> Double {
        guard let cg = image.cgImage else { return 1 }
        let side = 16
        var pixels = [UInt8](repeating: 0, count: side * side * 4)
        guard let ctx = CGContext(
            data: &pixels, width: side, height: side, bitsPerComponent: 8, bytesPerRow: side * 4,
            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return 1 }
        ctx.interpolationQuality = .medium
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: side, height: side))
        var sum = 0.0
        for i in stride(from: 0, to: pixels.count, by: 4) {
            sum += (0.2126 * Double(pixels[i]) + 0.7152 * Double(pixels[i + 1]) + 0.0722 * Double(pixels[i + 2])) / 255
        }
        return sum / Double(side * side)
    }

    func testDarkScreenshotsAndCoreFlows() {
        executionTimeAllowance = 600
        let app = launch(sample: true, sampleSeconds: 240)
        waitUntilReady(app)
        XCTAssertFalse(element(app, "opus.videoShrinkerLink").exists, "An audio file must not name Video Shrinker")
        usleep(600_000)
        saveScreenshot(named: "opus-02-file")

        openAbout(app)
        let feedback = app.buttons["opus-feedback"].firstMatch
        XCTAssertTrue(feedback.exists && feedback.isHittable, "About has no report")
        XCTAssertTrue(element(app, "opus.privacyPolicy").exists, "About has no privacy policy")
        usleep(450_000)
        saveScreenshot(named: "opus-13-about")
        feedback.tap()
        let message = element(app, "opus-feedback-message")
        XCTAssertTrue(message.waitForExistence(timeout: 5))
        dismissKeyboardTipIfNeeded(app, timeout: 3.0)
        message.tap()
        message.typeText("The end time jumps back when I let go.")
        dismissKeyboardTipIfNeeded(app, timeout: 1.0)
        usleep(450_000)
        XCTAssertTrue(app.buttons["opus-feedback-report"].isEnabled)
        saveScreenshot(named: "opus-14-feedback")
        closeSheet(app, "opus-feedback")

        app.buttons["opus.licenses"].firstMatch.tap()
        let license = app.staticTexts["opus.licenseText"].firstMatch
        XCTAssertTrue(license.waitForExistence(timeout: 5), "Licenses did not open")
        XCTAssertTrue(license.label.contains("Mozilla Public License Version 2.0"))
        closeSheet(app, "opus.licenses")
        closeSheet(app, "opus.about")
        closeSheet(app, "opus.settings")

        openSettings(app)
        saveScreenshot(named: "opus-04-settings")
        element(app, "control.bitrate").tap()
        XCTAssertTrue(app.buttons["Speech 32 kb/s"].firstMatch.waitForExistence(timeout: 5), "Quality has no speech compression")
        XCTAssertTrue(app.buttons["96 kb/s"].firstMatch.exists, "Quality has no bitrates")
        usleep(400_000)
        saveScreenshot(named: "opus-04-quality")
        app.buttons["Speech 32 kb/s"].firstMatch.tap()
        usleep(350_000)
        choose(app, "bitrate", "96 kb/s")
        let channels = element(app, "control.channels")
        XCTAssertTrue(channels.waitForExistence(timeout: 5), "Channels are missing")
        channels.buttons["Mono"].firstMatch.tap()
        XCTAssertTrue(waitUntil { channels.buttons["Mono"].firstMatch.isSelected })
        saveScreenshot(named: "opus-05-channels")
        channels.buttons["Stereo"].firstMatch.tap()
        XCTAssertTrue(waitUntil { channels.buttons["Stereo"].firstMatch.isSelected })
        element(app, "control.format").tap()
        XCTAssertTrue(app.buttons["MP3"].firstMatch.waitForExistence(timeout: 5))
        usleep(400_000)
        saveScreenshot(named: "opus-06-format")
        app.buttons["MP3"].firstMatch.tap()
        XCTAssertTrue(waitUntil { (self.element(app, "control.format").value as? String) == "MP3" })
        app.buttons["Advanced"].firstMatch.tap()
        XCTAssertTrue(element(app, "control.location.keep").waitForExistence(timeout: 5), "Advanced has no Keep location")
        XCTAssertTrue(app.buttons["opus.outputFolderChoose"].exists, "Advanced has no output folder")
        XCTAssertTrue(app.buttons["opus.backgroundSettingsOpen"].exists, "Advanced has no background conversion")
        usleep(500_000)
        saveScreenshot(named: "opus-04-settings-advanced")
        closeSheet(app, "opus.settings")

        app.buttons["opus.detailsLink"].tap()
        XCTAssertTrue(app.textFields["control.meta.title"].waitForExistence(timeout: 10), "The tags did not open")
        for field in ["filename", "artist", "album", "albumArtist", "description"] {
            XCTAssertTrue(element(app, "control.meta.\(field)").exists, "\(field) is missing")
        }
        usleep(400_000)
        saveScreenshot(named: "opus-07-details")
        closeSheet(app, "opus.details")

        openTrim(app)
        let step = app.buttons["control.trim.step"]
        step.tap()
        step.tap()
        XCTAssertTrue(waitUntil { (step.value as? String) == "15 s" })
        for button in ["control.trim.start.plus", "control.trim.end.minus"] {
            app.buttons[button].tap()
            usleep(500_000)
            app.buttons[button].tap()
        }
        XCTAssertTrue(waitUntil { self.textValue(app.textFields["control.trim.start.input"]) == "0:30.000" })
        XCTAssertTrue(waitUntil { self.textValue(app.textFields["control.trim.end.input"]) == "3:30.000" })
        usleep(450_000)
        saveScreenshot(named: "opus-08-trim")
        closeSheet(app, "opus.trim")

        app.buttons["control.convert"].tap()
        let percent = element(app, "opus.progressPercent")
        XCTAssertTrue(percent.waitForExistence(timeout: 20), "The percentage did not appear")
        XCTAssertTrue(app.buttons["control.cancel"].exists)
        _ = waitUntil(15) { (Int(((percent.value as? String) ?? "").prefix { $0.isNumber }) ?? 0) >= 20 || !percent.exists }
        XCTAssertTrue(percent.exists, "It finished before the picture of it converting")
        saveScreenshot(named: "opus-09-converting")

        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 120), "No result after converting")
        let share = app.buttons["control.share"], save = app.buttons["control.save"]
        XCTAssertTrue(share.exists && save.exists)
        XCTAssertEqual(element(app, "opus.outputName").label.suffix(4), ".mp3")
        usleep(450_000)
        saveScreenshot(named: "opus-10-done")

        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        share.tap()
        let activityList = app.otherElements["ActivityListView"].firstMatch
        XCTAssertTrue(waitUntil(20) { activityList.exists || app.buttons["Close"].firstMatch.exists || springboard.buttons["Close"].firstMatch.exists })
        usleep(2_000_000)
        saveScreenshot(named: "opus-11-share")
        dismissShareSheet(app: app, springboard: springboard, saveButton: save)
        XCTAssertTrue(waitUntil(15) { !activityList.exists && save.exists && save.isHittable }, "The share sheet did not close")

        save.tap()
        let cancel = app.buttons.matching(NSPredicate(format: "label == %@", "Cancel")).firstMatch
        XCTAssertTrue(cancel.waitForExistence(timeout: 60), "Save to Files did not open")
        usleep(1_000_000)
        saveScreenshot(named: "opus-12-save")
        cancel.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(waitUntil(15) { save.exists && save.isHittable }, "Save to Files did not close")

        goBack(app)
        saveScreenshot(named: "opus-02c-file-after-result")
        app.buttons["opus.forward"].tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 5), "Forward did not bring the result")
        goBack(app)
        openSettings(app)
        choose(app, "format", "Opus")
        closeSheet(app, "opus.settings")
        XCTAssertTrue(app.buttons["control.convert"].waitForExistence(timeout: 10), "The file cannot be converted again")
        XCTAssertTrue(element(app, "opus.trimmedRange").exists, "The trim did not stay")
        app.buttons["control.convert"].tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 120), "It did not convert again")
        XCTAssertEqual(element(app, "opus.outputName").label.suffix(5), ".opus")

        app.buttons["opus.convertAnother"].tap()
        let open = app.buttons["control.input.open"]
        XCTAssertTrue(open.waitForExistence(timeout: 15), "The start screen did not come back")
        XCTAssertTrue(open.isEnabled)
        XCTAssertEqual(open.label, "Choose Audio")
        XCTAssertTrue(app.staticTexts[".opus converter"].exists)
        XCTAssertTrue(app.staticTexts["powered by shrinker.video"].exists)
        XCTAssertTrue(app.buttons["control.input.photos"].exists)
        usleep(450_000)
        saveScreenshot(named: "opus-01-empty")
        openSettings(app)
        XCTAssertFalse(element(app, "control.output.convert").exists, "Convert shows only once a file is open")
        closeSheet(app, "opus.settings")
    }

    func testConvertSwitchGraysQualityAndSavesWithoutReencoding() {
        let app = launch(sample: true, sampleSeconds: 4)
        waitUntilReady(app)
        let convert = app.buttons["control.convert"]
        XCTAssertEqual(convert.label, "Convert")
        openSettings(app)
        let convertSwitch = app.switches["control.output.convert"].firstMatch
        XCTAssertTrue(convertSwitch.waitForExistence(timeout: 5), "Convert is missing once a file is open")
        XCTAssertTrue(isSwitchOn(convertSwitch), "Convert is on by default")
        XCTAssertTrue(element(app, "control.bitrate").isEnabled)
        setSwitch(convertSwitch, to: false)
        XCTAssertTrue(waitUntil { !self.element(app, "control.bitrate").isEnabled }, "Quality stays in view, grayed")
        XCTAssertFalse(element(app, "control.format").isEnabled)
        usleep(450_000)
        saveScreenshot(named: "opus-20-convert-off")
        closeSheet(app, "opus.settings")
        XCTAssertTrue(waitUntil { convert.label == "Save" }, "The button reads Save with Convert off")

        convert.tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60), "No result after saving")
        XCTAssertTrue(app.buttons["control.save"].exists)
        XCTAssertEqual(element(app, "opus.outputName").label.suffix(4), ".wav", "A copy keeps its own format")
        usleep(450_000)
        saveScreenshot(named: "opus-21-saved-without-reencoding")

        goBack(app)
        openSettings(app)
        setSwitch(convertSwitch, to: true)
        XCTAssertTrue(waitUntil { self.element(app, "control.bitrate").isEnabled })
        closeSheet(app, "opus.settings")
        XCTAssertTrue(waitUntil(10) { convert.exists && convert.label == "Convert" }, "The button reads Convert again")
    }

    func testErrorScreenScreenshot() {
        let app = launch(["OPUS_SAMPLE_ERROR": "1"])
        let error = element(app, "opus.statusError")
        XCTAssertTrue(error.waitForExistence(timeout: 20), "The refused file said nothing")
        XCTAssertFalse(error.label.isEmpty)
        usleep(400_000)
        saveScreenshot(named: "opus-15-error")
    }

    private static let largestText = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]

    func testAccessibilityLargestDynamicTypeEmptyFileAndCancelFlow() {
        let largest = launch(["OPUS_SAMPLE_EMPTY": "1"], arguments: Self.largestText)
        XCTAssertTrue(element(largest, "opus.statusError").waitForExistence(timeout: 20), "An empty file must say so")
        for id in ["control.input.open", "control.input.photos"] {
            let button = largest.buttons[id]
            scrollIntoView(button, in: largest)
            XCTAssertTrue(button.isHittable, "\(id) cannot be reached at the largest text")
            XCTAssertGreaterThanOrEqual(button.frame.height, 44)
        }
        saveScreenshot(named: "opus-ax5-00-empty-file")
        terminateApp(largest)

        let app = launch(sample: true, sampleSeconds: 1_800)
        waitUntilReady(app)
        app.buttons["control.convert"].tap()
        let cancel = app.buttons["control.cancel"]
        XCTAssertTrue(waitUntil(10) { cancel.exists && cancel.isHittable && cancel.isEnabled }, "Cancel did not appear")
        cancel.tap()
        XCTAssertTrue(waitUntil(20) { app.buttons["control.convert"].exists && app.buttons["control.convert"].isEnabled },
                      "Cancel did not bring the file back")
        XCTAssertFalse(element(app, "opus.resultRow").exists)
    }

    func testVideoFileShowsPoweredByVideoShrinkerAndAudioFileDoesNot() {
        let app = launch(["OPUS_SAMPLE_VIDEO": "1"])
        waitUntilReady(app)
        let credit = element(app, "opus.videoShrinkerLink")
        XCTAssertTrue(credit.waitForExistence(timeout: 5), "A video names Video Shrinker")
        XCTAssertEqual(credit.label, "powered by Video Shrinker")
    }

    func testSettingsBeforeAFileProtectedFileAndSharedFiles() {
        let first = launch()
        XCTAssertTrue(element(first, "opus.emptyState").waitForExistence(timeout: 60))
        XCTAssertTrue(waitUntil(30) { first.buttons["control.input.open"].isEnabled })
        openSettings(first)
        choose(first, "format", "FLAC")
        closeSheet(first, "opus.settings")
        openSettings(first)
        XCTAssertEqual(element(first, "control.format").value as? String, "FLAC", "The format did not stay")
        terminateApp(first)

        let protected = launch(["OPUS_SAMPLE_PROTECTED": "1"])
        XCTAssertTrue(element(protected, "opus.statusError").waitForExistence(timeout: 20), "A protected file must say so")
        terminateApp(protected)

        let shared = launch(["OPUS_SIMULATE_SHARED_BATCH": "1"])
        XCTAssertTrue(waitForFile(shared, timeout: 60), "A shared file must open once the page is ready")
        terminateApp(shared)

        let queued = launch(sample: true, sampleSeconds: 8, ["OPUS_SIMULATE_QUEUED_SHARE": "1"])
        XCTAssertTrue(waitForFile(queued))
        let next = queued.buttons["opus.convertAnother"]
        XCTAssertTrue(waitUntil(20) { next.exists && next.label == "Open Shared File" && next.isEnabled }, "The waiting file is not offered")
        let title = element(queued, "opus.sourceTitle").label
        saveScreenshot(named: "opus-22-shared-file-waiting")
        next.tap()
        XCTAssertTrue(waitUntil(30) { self.element(queued, "opus.sourceTitle").exists && self.element(queued, "opus.sourceTitle").label != title },
                      "The shared file did not open")
        waitUntilReady(queued)
        XCTAssertEqual(next.label, "Choose Another")
    }

    func testRotationClearDetailsBackgroundReturnMemoryWarningAndWebCrashRecovery() {
        defer { XCUIDevice.shared.orientation = .portrait }
        let start = launch()
        let open = start.buttons["control.input.open"], photos = start.buttons["control.input.photos"]
        XCTAssertTrue(open.waitForExistence(timeout: 30))
        XCUIDevice.shared.orientation = .landscapeLeft
        XCTAssertTrue(waitUntil { start.windows.firstMatch.frame.width > start.windows.firstMatch.frame.height })
        usleep(500_000)
        XCTAssertTrue(open.isHittable && photos.isHittable, "Both buttons show in landscape without scrolling")
        saveScreenshot(named: "opus-01b-empty-landscape")
        XCUIDevice.shared.orientation = .portrait
        terminateApp(start)

        let app = launch(sample: true, sampleSeconds: 6, ["OPUS_SIMULATE_MEMORY_WARNING_AFTER_READY": "1"])
        waitUntilReady(app)
        app.buttons["opus.detailsLink"].tap()
        let title = app.textFields["control.meta.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        type("Field Session", into: title, app: app)
        XCTAssertTrue(waitUntil { self.textValue(title) == "Field Session" })
        let reset = app.buttons["control.metadata.reset"]
        XCTAssertTrue(waitUntil { reset.exists && reset.isEnabled })
        if !reset.isHittable { app.swipeDown() }
        reset.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == %@ AND identifier != %@", "Reset", "control.metadata.reset")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5), "Clearing every tag must ask first")
        confirm.tap()
        XCTAssertTrue(waitUntil { self.textValue(title) != "Field Session" }, "Reset left the title")
        closeSheet(app, "opus.details")

        XCUIDevice.shared.press(.home)
        usleep(700_000)
        app.activate()
        XCTAssertTrue(waitForFile(app, timeout: 15), "The file must still be open after the background")
        XCUIDevice.shared.orientation = .landscapeLeft
        usleep(700_000)
        saveScreenshot(named: "opus-02b-file-landscape")
        let convert = app.buttons["control.convert"]
        XCTAssertTrue(convert.isHittable && convert.isEnabled, "Convert shows in landscape without scrolling")
        convert.tap()
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60), "It must finish after a memory warning and a rotation")
        saveScreenshot(named: "opus-10b-done-landscape")
        XCUIDevice.shared.orientation = .portrait
        terminateApp(app)

        let crashed = launch(sample: true, sampleSeconds: 4, ["OPUS_SIMULATE_WEB_CRASH_AFTER_READY": "1"])
        XCTAssertTrue(element(crashed, "opus.statusNotice").waitForExistence(timeout: 60), "A page that died must say so on the start screen")
        XCTAssertTrue(element(crashed, "opus.emptyState").exists)
        openSettings(crashed)
    }

    func testAX5DynamicTypeAndIncreaseContrastAcrossEveryScreen() {
        let app = launch(sample: true, sampleSeconds: 4, arguments: Self.largestText + ["-UIAccessibilityDarkerSystemColorsEnabled", "1"])
        waitUntilReady(app)
        saveScreenshot(named: "opus-ax5-01-file")
        func open(_ id: String) {
            let link = app.buttons[id]
            scrollIntoView(link, in: app)
            XCTAssertTrue(link.isHittable, "\(id) cannot be reached at the largest text")
            link.tap()
        }
        open("opus.settingsLink")
        let quality = element(app, "control.bitrate")
        XCTAssertTrue(quality.waitForExistence(timeout: 10))
        XCTAssertEqual(quality.label, "Quality")
        usleep(500_000)
        saveScreenshot(named: "opus-ax5-05-settings")
        closeSheet(app, "opus.settings")
        open("opus.detailsLink")
        let title = app.textFields["control.meta.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 10))
        XCTAssertGreaterThan(title.frame.width, 120)
        usleep(500_000)
        saveScreenshot(named: "opus-ax5-02-details")
        closeSheet(app, "opus.details")
        open("opus.trimLink")
        XCTAssertTrue(element(app, "opus.trimRail").waitForExistence(timeout: 10))
        usleep(500_000)
        for id in ["control.trim.start.minus", "control.trim.end.plus", "control.trim.step", "control.trim.play"] {
            XCTAssertTrue(app.buttons[id].isHittable, "\(id) cannot be reached at the largest text")
        }
        saveScreenshot(named: "opus-ax5-03-trim")
        closeSheet(app, "opus.trim")
        open("control.convert")
        XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60), "No result at the largest text")
        let save = app.buttons["control.save"]
        scrollIntoView(save, in: app)
        XCTAssertTrue(save.isHittable)
        XCTAssertEqual(save.label, "Save to Files")
        saveScreenshot(named: "opus-ax5-04-done")
    }

    func testOpenInPlaceFileAndSettingsRestoreAfterBackgroundTerminationAndClearOnReset() {
        let app = launch(sampleSeconds: 24, ["OPUS_UI_TEST_OPEN_IN_PLACE": "1"])
        waitUntilReady(app)
        openSettings(app)
        choose(app, "format", "MP3")
        choose(app, "bitrate", "192 kb/s")
        closeSheet(app, "opus.settings")
        openTrim(app)
        let start = app.textFields["control.trim.start.input"], end = app.textFields["control.trim.end.input"]
        app.buttons["control.trim.start.plus"].tap()
        XCTAssertTrue(waitUntil { self.textValue(start) == "0:01.000" })
        usleep(500_000)
        app.buttons["control.trim.start.plus"].tap()
        XCTAssertTrue(waitUntil { self.textValue(start) == "0:02.000" })
        app.buttons["control.trim.end.minus"].tap()
        XCTAssertTrue(waitUntil { self.textValue(end) == "0:23.000" })
        closeSheet(app, "opus.trim")
        XCTAssertTrue(element(app, "opus.trimmedRange").waitForExistence(timeout: 5))
        terminateApp(app)

        let reopened = launch()
        waitUntilReady(reopened)
        XCTAssertFalse(element(reopened, "opus.statusError").exists)
        XCTAssertTrue(waitUntil(15) { self.element(reopened, "opus.trimmedRange").exists }, "The trim did not come back")
        openSettings(reopened)
        XCTAssertTrue(waitUntil(15) { (self.element(reopened, "control.format").value as? String) == "MP3" }, "The format did not come back")
        XCTAssertTrue(waitUntil { (self.element(reopened, "control.bitrate").value as? String) == "192 kb/s" }, "The quality did not come back")
        closeSheet(reopened, "opus.settings")
        openTrim(reopened)
        XCTAssertEqual(textValue(reopened.textFields["control.trim.start.input"]), "0:02.000")
        XCTAssertEqual(textValue(reopened.textFields["control.trim.end.input"]), "0:23.000")
        closeSheet(reopened, "opus.trim")
        reopened.buttons["opus.convertAnother"].tap()
        XCTAssertTrue(reopened.buttons["control.input.open"].waitForExistence(timeout: 15), "The start screen did not come back")
        terminateApp(reopened)

        let after = launch()
        XCTAssertTrue(after.buttons["control.input.open"].waitForExistence(timeout: 30), "The file must stay closed on the next launch")
        XCTAssertTrue(element(after, "opus.emptyState").exists)
    }

    private func saveScreenshot(named name: String) {
        let attachment = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    func testZeroPermissionFirstLaunchPresentsRealSystemFilesPhotosAndExportPickersCleanly() {
        let app = launch()
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        XCTAssertFalse(springboard.alerts.firstMatch.waitForExistence(timeout: 1.5), "First launch must never trigger unsolicited permission alerts")

        let chooseAudio = app.buttons["Choose Audio"].firstMatch
        XCTAssertTrue(chooseAudio.waitForExistence(timeout: 30))
        chooseAudio.tap()

        let cancelPicker = app.buttons.matching(NSPredicate(format: "label == %@", "Cancel")).firstMatch
        if cancelPicker.waitForExistence(timeout: 30) {
            cancelPicker.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        } else {
            app.swipeDown()
        }
        if !waitUntil(10, condition: { chooseAudio.exists && chooseAudio.isHittable }) {
            saveScreenshot(named: "opus-zero-permission-files-picker-stayed")
            let tree = XCTAttachment(string: app.debugDescription)
            tree.name = "opus-zero-permission-files-picker-tree"
            tree.lifetime = .keepAlways
            add(tree)
            XCTFail("Choose Audio did not come back after the Files picker's Cancel")
        }
        XCTAssertFalse(springboard.alerts.firstMatch.exists, "Out-of-process Files picker requires zero permission alerts")

        let videoFromPhotos = app.buttons["Video from Photos"].firstMatch
        XCTAssertTrue(videoFromPhotos.waitForExistence(timeout: 5) && videoFromPhotos.isHittable, "videoFromPhotos is missing")
        do {
            videoFromPhotos.tap()
            let cancelPhotos = app.buttons.matching(NSPredicate(format: "label == %@", "Cancel")).firstMatch
            if cancelPhotos.waitForExistence(timeout: 30) {
                cancelPhotos.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            } else {
                app.swipeDown()
            }
            XCTAssertTrue(waitUntil(10) { chooseAudio.exists && chooseAudio.isHittable })
            XCTAssertFalse(springboard.alerts.firstMatch.exists, "PHPickerViewController must run out-of-process with zero Photo Library permission prompt")
        }
        terminateApp(app)
    }

    private static func regionMeanLuminance(_ image: UIImage, normalizedRect: CGRect) -> Double {
        guard let cg = image.cgImage else { return 1 }
        let imgW = CGFloat(cg.width)
        let imgH = CGFloat(cg.height)
        let cropRect = CGRect(
            x: max(0, min(imgW - 1, normalizedRect.minX * imgW)),
            y: max(0, min(imgH - 1, normalizedRect.minY * imgH)),
            width: max(1, min(imgW, normalizedRect.width * imgW)),
            height: max(1, min(imgH, normalizedRect.height * imgH))
        ).integral
        guard let cropped = cg.cropping(to: cropRect) else { return meanLuminance(image) }
        return meanLuminance(UIImage(cgImage: cropped))
    }

    func testNoKeyboardAndSettingsFitItsRowsInLightAndDark() {
        let original = XCUIDevice.shared.appearance
        defer { XCUIDevice.shared.appearance = original }
        for appearance in [XCUIDevice.Appearance.light, .dark] {
            XCUIDevice.shared.appearance = appearance
            let mode = appearance == .light ? "light" : "dark"
            let start = launch()
            func noKeyboard(_ app: XCUIApplication, _ place: String) {
                usleep(350_000)
                XCTAssertFalse(app.keyboards.firstMatch.exists, "A keyboard on \(place) in \(mode)")
            }
            XCTAssertTrue(element(start, "opus.emptyState").waitForExistence(timeout: 60))
            XCTAssertTrue(waitUntil(30) { start.buttons["control.input.open"].isEnabled })
            noKeyboard(start, "the start screen")
            XCTAssertLessThan(Self.meanLuminance(XCUIScreen.main.screenshot().image), 0.3, "The start screen must stay dark in \(mode)")
            openSettings(start)
            noKeyboard(start, "Settings")
            let sheet = element(start, "opus.settingsSheet").frame, last = element(start, "opus.about").frame
            let window = start.windows.firstMatch.frame
            XCTAssertLessThanOrEqual(sheet.height, 520, "Settings is taller than its rows in \(mode)")
            XCTAssertLessThanOrEqual(sheet.maxY - last.maxY, 80, "Settings has an empty lower part in \(mode)")
            let shot = XCUIScreen.main.screenshot().image
            func look(_ y: CGFloat) -> Double {
                Self.regionMeanLuminance(shot, normalizedRect: CGRect(
                    x: (sheet.minX + 6) / window.width, y: y / window.height, width: 12 / window.width, height: 12 / window.height))
            }
            let upper = look(sheet.minY + sheet.height * 0.3), lower = look(sheet.minY + sheet.height * 0.7)
            XCTAssertLessThan(upper, 0.28, "Settings must be dark glass in \(mode)")
            XCTAssertLessThan(abs(upper - lower), 0.10, "Settings must be one surface in \(mode)")
            closeSheet(start, "opus.settings")
            noKeyboard(start, "the start screen after Settings")
            terminateApp(start)

            let app = launch(sample: true, sampleSeconds: 24)
            waitUntilReady(app)
            noKeyboard(app, "the file")
            let icons = ["opus.detailsLink", "opus.trimLink", "opus.settingsLink"].map { app.buttons[$0].frame }
            for id in ["opus.sourceTitle", "opus.tagSummary", "opus.duration", "opus.sourceDetail"] where element(app, id).exists {
                XCTAssertFalse(icons.contains { $0.intersects(element(app, id).frame) }, "\(id) runs under a symbol in \(mode)")
            }
            openTrim(app)
            noKeyboard(app, "Trim")
            closeSheet(app, "opus.trim")
            noKeyboard(app, "the file after Trim")
            app.buttons["control.convert"].tap()
            XCTAssertTrue(element(app, "opus.resultRow").waitForExistence(timeout: 60))
            noKeyboard(app, "the result")
            terminateApp(app)
        }
    }
}
