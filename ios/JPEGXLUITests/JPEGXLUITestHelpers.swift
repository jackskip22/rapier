// SPDX-License-Identifier: MIT
import Foundation
import Synchronization
import XCTest

@MainActor
func jxlDismissAppleKeyboardTipIfPresent() {
    let app = XCUIApplication()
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

final class JXLUITestMutexBox<Value: Sendable>: Sendable {
    private let mutex: Mutex<Value>

    init(_ initialValue: Value) {
        self.mutex = Mutex(initialValue)
    }

    func withLock<Result: Sendable, E: Error>(
        _ body: (inout sending Value) throws(E) -> sending Result
    ) throws(E) -> sending Result {
        try mutex.withLock(body)
    }
}

struct JXLUITestLaunchPayload: Codable, Equatable, Sendable {
    static let environmentKey = "JXL_TEST"

    var uiTestMode: Bool = false
    var resetPreferences: Bool = false
    var preserveSceneStorage: Bool = false
    var colorScheme: String? = nil
    var sampleMode: String? = nil
    var sampleCount: Int? = nil
    var sampleCompletedCount: Int? = nil
    var sampleEffort: Int? = nil
    var sampleSceneDirectory: String? = nil
    var sampleSceneChoosing: Bool = false
    var autoSelfCheck: Bool = false
    var autoResilienceCheck: Bool = false
    var autoSimulateBackgroundArrival: Bool = false

    static func fromLegacyFlags(_ flags: [String]) -> JXLUITestLaunchPayload {
        var payload = JXLUITestLaunchPayload()
        var idx = 0
        while idx < flags.count {
            let flag = flags[idx]
            switch flag {
            case "-UITestMode":
                payload.uiTestMode = true
            case "-JXLResetPreferences":
                payload.resetPreferences = true
            case "-JXLPreserveSceneStorage":
                payload.preserveSceneStorage = true
            case "-JXLColorSchemeDark":
                payload.colorScheme = "dark"
            case "-JXLColorSchemeLight":
                payload.colorScheme = "light"
            case "-JXLSampleLibrary":
                payload.sampleMode = "library"
            case "-JXLSampleConvertSheet":
                payload.sampleMode = "convertSheet"
            case "-JXLSampleLargePhoto":
                payload.sampleMode = "largePhoto"
            case "-JXLSampleViewerAnimated":
                payload.sampleMode = "viewerAnimated"
            case "-JXLSampleViewerHDR":
                payload.sampleMode = "viewerHDR"
            case "-JXLSampleMaker":
                payload.sampleMode = "maker"
            case "-JXLSampleMakerVideo":
                payload.sampleMode = "makerVideo"
            case "-JXLSampleGlitch":
                payload.sampleMode = "glitch"
            case "-JXLSampleScene":
                payload.sampleMode = "scene"
            case "-JXLSampleSceneEmpty":
                payload.sampleMode = "sceneEmpty"
            case "-JXLSampleSceneChoosing":
                payload.sampleSceneChoosing = true
            case "-JXLSampleSceneDir":
                if idx + 1 < flags.count {
                    payload.sampleSceneDirectory = flags[idx + 1]
                    idx += 1
                }
            case "-JXLSampleCount":
                if idx + 1 < flags.count, let v = Int(flags[idx + 1]) {
                    payload.sampleCount = v
                    idx += 1
                }
            case "-JXLSampleCompletedCount":
                if idx + 1 < flags.count, let v = Int(flags[idx + 1]) {
                    payload.sampleCompletedCount = v
                    idx += 1
                }
            case "-JXLSampleEffort":
                if idx + 1 < flags.count, let v = Int(flags[idx + 1]) {
                    payload.sampleEffort = v
                    idx += 1
                }
            case "-UITestAutoSelfCheck":
                payload.autoSelfCheck = true
            case "-UITestAutoResilienceCheck":
                payload.autoResilienceCheck = true
            case "-UITestAutoSimulateBackgroundArrival":
                payload.autoSimulateBackgroundArrival = true
            default:
                break
            }
            idx += 1
        }
        return payload
    }
}

extension XCUIApplication {
    func configureJXLTest(_ flags: [String]) {
        let payload = JXLUITestLaunchPayload.fromLegacyFlags(flags)
        if let data = try? JSONEncoder().encode(payload),
           let json = String(data: data, encoding: .utf8) {
            launchEnvironment[JXLUITestLaunchPayload.environmentKey] = json
        }
        if let language = JXLTestLanguage.code {
            launchArguments += ["-AppleLanguages", "(\(language))", "-AppleLocale", language == "ko" ? "ko_KR" : "ja_JP"]
        }
    }
}

enum JXLTestLanguage {
    private static let chosen = JXLUITestMutexBox<String?>(nil)

    static var code: String? {
        get { chosen.withLock { $0 } }
        set { chosen.withLock { $0 = newValue } }
    }

    static func said(_ english: String) -> String {
        guard let code, let folder = Bundle(for: JPEGXLReviewTourUITests.self).url(forResource: code, withExtension: "lproj"),
              let words = Bundle(url: folder) else { return english }
        return words.localizedString(forKey: english, value: english, table: nil)
    }
}

struct JXLConversionEnd {
    let app: XCUIApplication

    @MainActor
    func waitForExistence(timeout: TimeInterval) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        let photos = app.descendants(matching: .any).matching(identifier: "jxl-photo")
        let converting = JXLTestLanguage.said("Converting, %lld percent").components(separatedBy: "%lld")[0]
        let waiting = JXLTestLanguage.said("Waiting")
        while Date() < deadline {
            let count = photos.count
            if count > 0, !app.buttons["jxl-stop"].exists {
                var busy = false
                for index in 0..<count {
                    let value = photos.element(boundBy: index).value as? String ?? ""
                    if value.hasPrefix(converting) || value == waiting {
                        busy = true
                        break
                    }
                }
                if !busy { return true }
            }
            Thread.sleep(forTimeInterval: 1)
        }
        return false
    }
}

@MainActor
func jxlConversionEnd(_ app: XCUIApplication) -> JXLConversionEnd {
    JXLConversionEnd(app: app)
}
