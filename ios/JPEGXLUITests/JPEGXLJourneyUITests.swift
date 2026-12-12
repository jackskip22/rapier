// SPDX-License-Identifier: MIT
// A person's whole journey on the Release build, through the real system: a cold launch on an erased simulator with no
// permissions granted, photos brought in through the real Photos picker (seeded with `simctl addmedia`), converted,
// backgrounded mid-job, saved out through the real Photos permission prompt, the Files save dialog and the share sheet,
// then the app killed and relaunched. No launch arguments and no test harness: only what a person can reach.
// `ios-ci.sh jpegxl <commit> journey` runs it alone on the Release configuration; ordinary runs skip it.
import Foundation
import Photos
import UniformTypeIdentifiers
import XCTest

/// Ends the journey at the first step that fails; the failure itself is already recorded.
struct JourneyStopped: Error {
    let step: String
}

@MainActor
final class JPEGXLJourneyUITests: XCTestCase {
    private let app = XCUIApplication()
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    private var stepNumber = 0

    override func setUpWithError() throws {
        continueAfterFailure = false
        // Xcode echoes every system log line of an app it launches to stderr. XCTest's element snapshots then wait on the
        // app's main thread, which spent the time in that echo, and timed out (10 Dec, run 48528321816, a sample of the
        // app). A person's launch has no such echo, so the journey turns it off. Nothing in the app reads it.
        app.launchEnvironment["OS_ACTIVITY_DT_MODE"] = "NO"
        #if !targetEnvironment(simulator)
        // A Test Lab iPhone has no photos (10 Dec, run 48528568565: "No Photos"); ios-ci.sh seeds only simulators.
        try seedDevicePhotos()
        #endif
    }

    /// Adds three of the UI test bundle's sample JPEGs to the device's Photos from the test runner, through the runner's
    /// own add-only permission prompt, so the journey's picker has photos to choose.
    private func seedDevicePhotos() throws {
        let bundle = Bundle(for: Self.self)
        let urls = (1...3).compactMap { bundle.url(forResource: "pano-0\($0)", withExtension: "jpg", subdirectory: "PanoramaSample") }
        try require(urls.count == 3, "the UI test bundle has no PanoramaSample photos")
        var status: PHAuthorizationStatus?
        PHPhotoLibrary.requestAuthorization(for: .addOnly) { result in DispatchQueue.main.async { status = result } }
        try runUntil(30, "seeding: Photos access for the test runner") {
            self.tapSpringboardAllow()
            return status != nil
        }
        try require(status == .authorized || status == .limited, "seeding: Photos access refused (\(status?.rawValue ?? -1))")
        var done = false
        var failure: Error?
        PHPhotoLibrary.shared().performChanges({
            for url in urls {
                let options = PHAssetResourceCreationOptions()
                options.uniformTypeIdentifier = UTType.jpeg.identifier
                options.originalFilename = url.lastPathComponent
                PHAssetCreationRequest.forAsset().addResource(with: .photo, fileURL: url, options: options)
            }
        }, completionHandler: { success, error in
            DispatchQueue.main.async {
                failure = success ? nil : (error ?? JourneyStopped(step: "seeding"))
                done = true
            }
        })
        try runUntil(60, "seeding: Photos did not take the three photos") { done }
        try require(failure == nil, "seeding: \(failure.map { String(describing: $0) } ?? "")")
    }

    private func tapSpringboardAllow() {
        let allow = springboard.alerts.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] 'Allow' AND NOT (label CONTAINS[c] 'Don')")
        ).firstMatch
        if allow.exists { allow.tap() }
    }

    /// Taps an element in a system sheet. On a real iPhone those sheets are other processes and XCTest can call their
    /// buttons "not hittable" while they are on screen (Test Lab run 48536870807); the centre is then tapped, as a finger does.
    private func press(_ element: XCUIElement) {
        if element.isHittable {
            element.tap()
        } else {
            element.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
    }

    private func runUntil(_ timeout: TimeInterval, _ message: String, _ condition: () -> Bool) throws {
        let deadline = Date().addingTimeInterval(timeout)
        while !condition() && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.3)) }
        try require(condition(), message)
    }

    func testRealJourneyThroughTheSystem() throws {
        // 1. Cold launch, as a person opens it.
        app.launch()
        let choosePhotos = app.buttons["Choose Photos"].firstMatch
        try require(choosePhotos.waitForExistence(timeout: 60), "cold launch: Choose Photos never appeared")
        step("cold-launch")

        // 2. Two photos through the real Photos picker (PHPicker runs out of process and needs no permission), converted
        // while the app stays open.
        choosePhotos.tap()
        try pickPhotos(at: [0, 1])
        try convertPick()
        let brief = app.descendants(matching: .any)["jxl-brief"].firstMatch
        try require(brief.waitForExistence(timeout: 240), "two photos did not finish converting in the foreground")
        try requireAllConverted(count: 2, timeout: 60, "after converting in the foreground")
        step("converted-in-foreground")

        // 3. A third photo, the phone JPEG, through Add > Choose Photos, with a trip to the background while it converts.
        let addButton = app.buttons["jxl-add"].firstMatch
        // The Add button's frame as XCTest and VoiceOver see it, beside this step's picture of where it is drawn: on the
        // Test Lab iPhone SE 3 the first tap did not open the menu twice (runs 48541278111, 48681167004). A frame that
        // disagrees with the picture is a stale accessibility frame, which a finger would not see.
        let addFrame = XCTAttachment(string: "jxl-add frame before the first tap: \(addButton.frame)")
        addFrame.name = "journey-add-frame"
        addFrame.lifetime = .keepAlways
        add(addFrame)
        step("before-add-tap")
        addButton.tap()
        let menuChoose = app.buttons["Choose Photos"].firstMatch
        // On the Test Lab iPhone SE 3 (iOS 26.3) the Add menu did not open on the first tap (run 48541278111). The
        // picture records it; a second tap tells a tap that was lost from a menu that never opens.
        if !menuChoose.waitForExistence(timeout: 8) {
            step("add-menu-did-not-open")
            let after = XCTAttachment(string: "jxl-add frame after the lost tap: \(addButton.frame)")
            after.name = "journey-add-frame-after"
            after.lifetime = .keepAlways
            add(after)
            addButton.tap()
        }
        try require(menuChoose.waitForExistence(timeout: 10), "Add menu: Choose Photos missing after a second tap")
        menuChoose.tap()
        try pickPhotos(at: [2])
        try convertPick()
        XCUIDevice.shared.press(.home)
        sleep(4)
        app.activate()
        try require(app.wait(for: .runningForeground, timeout: 20), "the app did not come back from the background")
        step("back-from-background")
        try requireAllConverted(count: 3, timeout: 240, "after a trip to the background mid-conversion")
        let photos = app.buttons.matching(identifier: "jxl-photo")
        step("converted")

        // 4. Save to Photos through the real add-only permission prompt.
        let saveToPhotos = app.buttons["jxl-save-all-photos"].firstMatch
        try require(saveToPhotos.waitForExistence(timeout: 10), "Save All to Photos missing")
        saveToPhotos.tap()
        try allowSystemPrompt("Save to Photos")
        try require(waitForDisappearance(of: saveToPhotos, timeout: 60), "Save All to Photos still offered after saving")
        step("saved-to-photos")

        // 5. Save as ZIP through the real Files save dialog.
        let saveZip = app.buttons["jxl-save-all-zip"].firstMatch
        try require(saveZip.waitForExistence(timeout: 10), "Save All as ZIP missing")
        saveZip.tap()
        let filesSave = app.buttons.matching(NSPredicate(format: "label IN {'Save', 'Move'}")).firstMatch
        try require(filesSave.waitForExistence(timeout: 30), "Files save dialog never appeared for the ZIP")
        step("files-save-dialog")
        press(filesSave)
        try require(waitForDisappearance(of: filesSave, timeout: 30), "Files save dialog did not close after Save")
        // Save turns into a spinner while Files writes the ZIP; the sheet stays up until the write ends (10 Dec, run
        // 48517762969: the next tap landed on the closing sheet). The library's Save All as ZIP is reachable again
        // once the sheet is gone. The app hands Files the finished ZIP before the sheet opens; on a loaded iPhone
        // simulator Files itself showed LOADING for over 60 s (run 48555559657), so the wait is 180 s.
        try require(saveZip.waitForExistence(timeout: 10) && waitUntilHittable(saveZip, timeout: 180),
                    "Files save dialog still on screen after the ZIP was written")
        step("saved-zip")

        // 6. Share one converted photo through the real share sheet, to Files.
        photos.firstMatch.tap()
        let share = app.buttons["Share"].firstMatch
        try require(share.waitForExistence(timeout: 30), "photo screen: Share missing")
        share.tap()
        let saveToFiles = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == 'Save to Files'")).firstMatch
        // On iPad the share sheet's first row may not hold Save to Files; it sits behind View More (run 48504773760).
        let viewMore = app.cells.matching(NSPredicate(format: "label == 'View More'")).firstMatch
        if !saveToFiles.waitForExistence(timeout: 10), viewMore.exists {
            press(viewMore)
        }
        try require(saveToFiles.waitForExistence(timeout: 30), "share sheet: Save to Files missing")
        step("share-sheet")
        press(saveToFiles)
        let shareSave = app.buttons.matching(NSPredicate(format: "label IN {'Save', 'Move'}")).firstMatch
        try require(shareSave.waitForExistence(timeout: 30), "share sheet: Files save dialog never appeared")
        press(shareSave)
        try require(waitForDisappearance(of: shareSave, timeout: 30), "share sheet: Files dialog did not close")
        step("shared-to-files")

        // 7. Kill and relaunch: the converted photos are still there.
        app.terminate()
        app.launch()
        let relaunchedPhotos = app.buttons.matching(identifier: "jxl-photo")
        try require(relaunchedPhotos.firstMatch.waitForExistence(timeout: 60), "after relaunch the library is empty")
        try require(relaunchedPhotos.count >= 3, "after relaunch the library shows \(relaunchedPhotos.count) of 3 photos")
        step("relaunched")
        // The 12 MP photo's tile was blank grey in the first picture after a relaunch (run 48536767332): a second picture
        // after 15 s tells a slow tile from one that never comes.
        sleep(15)
        step("relaunched-after-15-s")
    }

    // MARK: - Helpers

    /// Saves a picture of this step so each journey run shows what a person saw.
    private func step(_ name: String) {
        stepNumber += 1
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = String(format: "journey-%02d-%@", stepNumber, name)
        shot.lifetime = .keepAlways
        add(shot)
    }

    /// Fails with the app's and SpringBoard's element trees attached, so a run says what was on screen instead.
    private func require(_ condition: Bool, _ message: String) throws {
        guard !condition else { return }
        step("failed")
        for (name, target) in [("app", app), ("springboard", springboard)] {
            let tree = XCTAttachment(string: target.debugDescription)
            tree.name = "journey-tree-\(name)"
            tree.lifetime = .keepAlways
            add(tree)
        }
        let appTree = app.debugDescription
        XCTFail("\(message)\n-- app tree (first 3000 characters):\n\(appTree.prefix(3000))")
        throw JourneyStopped(step: message)
    }

    /// Taps the allow choice of the system prompt that the last action raised.
    private func allowSystemPrompt(_ context: String) throws {
        let alert = springboard.alerts.firstMatch
        guard alert.waitForExistence(timeout: 20) else {
            try require(false, "\(context): no system permission prompt appeared")
            return
        }
        step("system-prompt")
        let allow = alert.buttons.matching(
            NSPredicate(format: "label CONTAINS[c] 'Allow' AND NOT (label CONTAINS[c] 'Don')")
        ).firstMatch
        try require(allow.exists, "\(context): the prompt has no Allow choice")
        allow.tap()
        _ = waitForDisappearance(of: alert, timeout: 10)
    }

    /// Chooses the picker's photos at these grid positions (the seeded photos come first, newest first) and taps Done.
    /// The picker's cells and Done button, not labels (run 48464178766: a search for "Photo" matched the app's own icons
    /// under the sheet, and "Add" matched the app's Add button, while the picker was still loading).
    private func pickPhotos(at positions: [Int]) throws {
        let cells = app.images.matching(identifier: "PXGGridLayout-Info")
        // The picker can open on "Unable to Load Photos" (run 48493420446, iPad, its second opening). That screen is kept as
        // a picture and the journey reports it; Try Again is what a person would tap, once.
        let tryAgain = app.buttons["Try Again"].firstMatch
        if !cells.firstMatch.waitForExistence(timeout: 30), tryAgain.exists {
            step("photos-picker-unable-to-load")
            press(tryAgain)
        }
        try require(cells.firstMatch.waitForExistence(timeout: 60), "Photos picker: no photo shown")
        try require(cells.count > positions.max() ?? 0, "Photos picker: \(cells.count) photos shown, 3 seeded")
        step("photos-picker")
        // On a real iPhone the picker is another process and XCTest calls its cells "not hittable" while they are on
        // screen (10 Dec, Test Lab run 48536870807): the journey taps each cell's centre, as a finger does.
        for position in positions {
            cells.element(boundBy: position).coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        let done = app.navigationBars["Photos"].buttons["Done"].firstMatch
        try require(done.waitForExistence(timeout: 10), "Photos picker: no Done button")
        try require(waitFor(done, "isEnabled == true", timeout: 10), "Photos picker: Done stayed disabled after choosing")
        step("photos-picked")
        press(done)
        // The next query waits for the out-of-process picker to finish handing over and closing: on a loaded simulator a
        // query into it timed out while the app itself sat idle (run 48512773851, main thread waiting in its run loop).
        _ = done.waitForNonExistence(timeout: 60)
    }

    /// Confirms the convert sheet that follows a pick.
    private func convertPick() throws {
        let convert = app.buttons["jxl-convert"].firstMatch
        try require(convert.waitForExistence(timeout: 30), "convert sheet never appeared after the pick")
        step("convert-sheet")
        convert.tap()
        // A photo larger than the recommended size first offers to downsize it (run 48493420446: the 3072 x 4080 phone JPEG).
        if app.switches["jxl-large-photo-toggle"].firstMatch.waitForExistence(timeout: 10) {
            step("large-image-sheet")
            app.buttons["Continue"].firstMatch.tap()
        }
    }

    /// Waits until the library holds this many photos and none is still waiting or converting; fails with each state.
    private func requireAllConverted(count: Int, timeout: TimeInterval, _ context: String) throws {
        let photos = app.buttons.matching(identifier: "jxl-photo")
        let deadline = Date().addingTimeInterval(timeout)
        var states: [String] = []
        repeat {
            states = (0..<photos.count).map { "\(photos.element(boundBy: $0).value as? String ?? "?")" }
            let busy = states.contains { $0.contains("Converting") || $0.contains("Waiting") }
            if states.count >= count && !busy { return }
            sleep(2)
        } while Date() < deadline
        try require(false, "\(context): photo states after \(Int(timeout)) s: \(states)")
    }

    private func waitFor(_ element: XCUIElement, _ predicate: String, timeout: TimeInterval) -> Bool {
        let met = XCTNSPredicateExpectation(predicate: NSPredicate(format: predicate), object: element)
        return XCTWaiter.wait(for: [met], timeout: timeout) == .completed
    }

    private func waitUntilHittable(_ element: XCUIElement, timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if element.exists && element.isHittable { return true }
            usleep(300_000)
        }
        return element.exists && element.isHittable
    }

    private func waitForDisappearance(of element: XCUIElement, timeout: TimeInterval) -> Bool {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        return XCTWaiter.wait(for: [gone], timeout: timeout) == .completed
    }
}
