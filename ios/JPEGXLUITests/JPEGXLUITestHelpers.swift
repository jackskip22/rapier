// SPDX-License-Identifier: MIT
// Shared XCUITest helpers for clean simulator screenshots.
import Foundation
import XCTest

/// Closes Apple's first-run QuickPath keyboard onboarding tip
/// ("Speed up your typing by sliding your finger...") before any screenshot is captured.
/// Call it only before a screenshot (saveScreenshot does): right after launch there is no keyboard, and a query while the
/// sample library encodes can time out (11 Dec, runs 48787294477 iPhone and 48803592476 iPad, the clear-unsaved test).
@MainActor
func jxlDismissAppleKeyboardTipIfPresent() {
    let app = XCUIApplication()
    // The tip and its Continue button sit over the keyboard. With no keyboard up there is nothing to close, and querying
    // every button on a busy screen can time out (11 Dec, run 48765479266: iPad, the converter controls test, this line).
    if app.state == .runningForeground && app.keyboards.firstMatch.exists {
        let appCandidates: [XCUIElement] = [
            app.keyboards.buttons["Continue"].firstMatch,
            app.buttons["Continue"].firstMatch
        ]
        for button in appCandidates where button.exists {
            if button.isHittable {
                button.tap()
            } else {
                button.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            }
            sleep(1)
            return
        }

        let tipPredicate = NSPredicate(
            format: "label CONTAINS[c] %@ OR label CONTAINS[c] %@",
            "Speed up your typing",
            "sliding your finger"
        )
        // The tip sits over the keyboard. Scanning every text is slow on a 1,000-photo library (11 Dec, run 48708935907:
        // the iPad thumbnail test timed out in this query), so it runs only while a keyboard is up.
        if app.staticTexts.containing(tipPredicate).firstMatch.exists {
            let anyContinue = app.descendants(matching: .any)["Continue"].firstMatch
            if anyContinue.exists {
                anyContinue.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
                sleep(1)
                return
            }
        }
    }

    let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
    let sbContinue = springboard.buttons["Continue"].firstMatch
    if sbContinue.exists {
        if sbContinue.isHittable {
            sbContinue.tap()
        } else {
            sbContinue.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        sleep(1)
    }
}
