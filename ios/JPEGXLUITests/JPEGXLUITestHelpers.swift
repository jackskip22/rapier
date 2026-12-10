// SPDX-License-Identifier: MIT
// Shared XCUITest helpers for clean simulator screenshots.
import Foundation
import XCTest

/// Closes Apple's first-run QuickPath keyboard onboarding tip
/// ("Speed up your typing by sliding your finger...") before any screenshot is captured.
@MainActor
func jxlDismissAppleKeyboardTipIfPresent() {
    let app = XCUIApplication()
    if app.state == .runningForeground {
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
