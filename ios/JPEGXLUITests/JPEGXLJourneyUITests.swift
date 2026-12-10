// SPDX-License-Identifier: MIT
// A person's whole journey on the Release build, through the real system: a cold launch on an erased simulator with no
// permissions granted, photos brought in through the real Photos picker (seeded with `simctl addmedia`), converted,
// backgrounded mid-job, saved out through the real Photos permission prompt, the Files save dialog and the share sheet,
// then the app killed and relaunched. No launch arguments and no test harness: only what a person can reach.
// `ios-ci.sh jpegxl <commit> journey` runs it alone on the Release configuration; ordinary runs skip it.
import Foundation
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
    }

    func testRealJourneyThroughTheSystem() throws {
        // 1. Cold launch, as a person opens it.
        app.launch()
        let choosePhotos = app.buttons["Choose Photos"].firstMatch
        try require(choosePhotos.waitForExistence(timeout: 60), "cold launch: Choose Photos never appeared")
        step("cold-launch")

        // 2. The real Photos picker. PHPicker runs out of process and needs no permission.
        choosePhotos.tap()
        let pickerPhotos = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label BEGINSWITH[c] 'Photo'"))
        try require(pickerPhotos.firstMatch.waitForExistence(timeout: 30), "Photos picker: no seeded photo shown")
        step("photos-picker")
        let photoCount = min(pickerPhotos.count, 2)
        try require(photoCount >= 2, "Photos picker: \(pickerPhotos.count) photos shown, 2 seeded")
        for index in 0..<photoCount {
            pickerPhotos.element(boundBy: index).tap()
        }
        let add = app.buttons.matching(NSPredicate(format: "label IN {'Add', 'Done'}")).firstMatch
        try require(add.waitForExistence(timeout: 10), "Photos picker: no Add button after choosing two photos")
        step("photos-picked")
        add.tap()

        // 3. Convert, and send the app to the background while it works.
        let convert = app.buttons["jxl-convert"].firstMatch
        try require(convert.waitForExistence(timeout: 30), "convert sheet never appeared after the pick")
        step("convert-sheet")
        convert.tap()
        XCUIDevice.shared.press(.home)
        sleep(4)
        app.activate()
        try require(app.wait(for: .runningForeground, timeout: 20), "the app did not come back from the background")
        let brief = app.descendants(matching: .any)["jxl-brief"].firstMatch
        try require(brief.waitForExistence(timeout: 240), "conversion did not finish after a trip to the background")
        let photos = app.buttons.matching(identifier: "jxl-photo")
        try require(photos.count >= 2, "library shows \(photos.count) photos after converting 2")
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
        filesSave.tap()
        try require(waitForDisappearance(of: filesSave, timeout: 30), "Files save dialog did not close after Save")
        step("saved-zip")

        // 6. Share one converted photo through the real share sheet, to Files.
        photos.firstMatch.tap()
        let share = app.buttons["Share"].firstMatch
        try require(share.waitForExistence(timeout: 30), "photo screen: Share missing")
        share.tap()
        let saveToFiles = app.descendants(matching: .any)
            .matching(NSPredicate(format: "label == 'Save to Files'")).firstMatch
        try require(saveToFiles.waitForExistence(timeout: 30), "share sheet: Save to Files missing")
        step("share-sheet")
        saveToFiles.tap()
        let shareSave = app.buttons.matching(NSPredicate(format: "label IN {'Save', 'Move'}")).firstMatch
        try require(shareSave.waitForExistence(timeout: 30), "share sheet: Files save dialog never appeared")
        shareSave.tap()
        try require(waitForDisappearance(of: shareSave, timeout: 30), "share sheet: Files dialog did not close")
        step("shared-to-files")

        // 7. Kill and relaunch: the converted photos are still there.
        app.terminate()
        app.launch()
        let relaunchedPhotos = app.buttons.matching(identifier: "jxl-photo")
        try require(relaunchedPhotos.firstMatch.waitForExistence(timeout: 60), "after relaunch the library is empty")
        try require(relaunchedPhotos.count >= 2, "after relaunch the library shows \(relaunchedPhotos.count) photos")
        step("relaunched")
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

    private func waitForDisappearance(of element: XCUIElement, timeout: TimeInterval) -> Bool {
        let gone = XCTNSPredicateExpectation(predicate: NSPredicate(format: "exists == false"), object: element)
        return XCTWaiter.wait(for: [gone], timeout: timeout) == .completed
    }
}
