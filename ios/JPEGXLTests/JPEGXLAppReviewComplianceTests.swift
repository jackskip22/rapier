// SPDX-License-Identifier: MIT
import Foundation
import UIKit
import XCTest
@testable import JPEGXL

final class JPEGXLAppReviewComplianceTests: XCTestCase {
    private func parseReasons(from plistURL: URL) throws -> [String: Set<String>] {
        let data = try Data(contentsOf: plistURL)
        let raw = try XCTUnwrap(
            try PropertyListSerialization.propertyList(from: data, options: [], format: nil) as? [String: Any]
        )
        XCTAssertEqual(raw["NSPrivacyTracking"] as? Bool, false)
        XCTAssertEqual((raw["NSPrivacyTrackingDomains"] as? [String])?.isEmpty, true)
        XCTAssertEqual((raw["NSPrivacyCollectedDataTypes"] as? [Any])?.isEmpty, true)

        let entries = try XCTUnwrap(raw["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        var map: [String: Set<String>] = [:]
        for entry in entries {
            let category = try XCTUnwrap(entry["NSPrivacyAccessedAPIType"] as? String)
            let reasons = try XCTUnwrap(entry["NSPrivacyAccessedAPITypeReasons"] as? [String])
            map[category, default: []].formUnion(reasons)
        }
        return map
    }

    func testAppAndShareExtensionPrivacyManifestsDeclareRequiredReasonAPIs() throws {
        let appManifestURL = try XCTUnwrap(
            Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"),
            "Main app bundle must carry PrivacyInfo.xcprivacy"
        )
        let appReasons = try parseReasons(from: appManifestURL)
        XCTAssertEqual(appReasons["NSPrivacyAccessedAPICategoryUserDefaults"], ["CA92.1", "1C8F.1"])
        XCTAssertEqual(appReasons["NSPrivacyAccessedAPICategoryFileTimestamp"], ["C617.1", "3B52.1"])
        XCTAssertEqual(appReasons["NSPrivacyAccessedAPICategorySystemBootTime"], ["35F9.1"])
        XCTAssertEqual(appReasons["NSPrivacyAccessedAPICategoryDiskSpace"], ["E174.1"])

        let plugInsDir = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let shareManifestURL = plugInsDir
            .appendingPathComponent("JPEGXLShareExtension.appex", isDirectory: true)
            .appendingPathComponent("PrivacyInfo.xcprivacy", isDirectory: false)
        XCTAssertTrue(
            FileManager.default.fileExists(atPath: shareManifestURL.path),
            "Embedded Share Extension must carry PrivacyInfo.xcprivacy"
        )
        let shareReasons = try parseReasons(from: shareManifestURL)
        XCTAssertEqual(shareReasons["NSPrivacyAccessedAPICategoryUserDefaults"], ["CA92.1", "1C8F.1"])
        XCTAssertEqual(shareReasons["NSPrivacyAccessedAPICategoryFileTimestamp"], ["C617.1", "3B52.1"])
        XCTAssertNil(shareReasons["NSPrivacyAccessedAPICategorySystemBootTime"])
        XCTAssertEqual(shareReasons["NSPrivacyAccessedAPICategoryDiskSpace"], ["E174.1"])
    }

    func testBundleMarketingVersionMatchesSubmissionRelease() {
        let shortVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
        XCTAssertEqual(shortVersion, "9.0.0")
    }

    func testBundleDeclaresExportComplianceLaunchScreenOrientationsAndPurposeStrings() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)
        XCTAssertEqual(info["ITSAppUsesNonExemptEncryption"] as? Bool, false)
        XCTAssertEqual(info["UIApplicationSupportsIndirectInputEvents"] as? Bool, true)
        let launchScreen = try XCTUnwrap(info["UILaunchScreen"] as? [String: Any])
        XCTAssertNil(launchScreen["UIColorName"], "UILaunchScreen must not reference an empty UIColorName asset")
        XCTAssertNil(launchScreen["UIImageName"], "UILaunchScreen must not reference an empty UIImageName asset")
        XCTAssertEqual(info["UIRequiresFullScreen"] as? Bool, false)

        for key in [
            "NSPhotoLibraryUsageDescription",
            "NSPhotoLibraryAddUsageDescription",
            "NSCameraUsageDescription",
            "NSDocumentsFolderUsageDescription",
        ] {
            let text = (info[key] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            XCTAssertFalse(text.isEmpty, "Missing purpose string for \(key)")
            XCTAssertFalse(text.contains(";"), "Purpose string for \(key) must not contain semicolons")
        }

        let plistURL = try XCTUnwrap(Bundle.main.url(forResource: "Info", withExtension: "plist"))
        let plistData = try Data(contentsOf: plistURL)
        let rawInfo = try XCTUnwrap(
            try PropertyListSerialization.propertyList(from: plistData, options: [], format: nil) as? [String: Any]
        )

        let docTypes = try XCTUnwrap(rawInfo["CFBundleDocumentTypes"] as? [[String: Any]])
        XCTAssertEqual(docTypes.count, 2)
        for docType in docTypes {
            XCTAssertEqual(docType["CFBundleTypeRole"] as? String, "Editor")
        }

        let plugInsDir = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let shareInfoURL = plugInsDir
            .appendingPathComponent("JPEGXLShareExtension.appex", isDirectory: true)
            .appendingPathComponent("Info.plist", isDirectory: false)
        let shareInfoData = try Data(contentsOf: shareInfoURL)
        let shareInfo = try XCTUnwrap(
            try PropertyListSerialization.propertyList(from: shareInfoData, options: [], format: nil) as? [String: Any]
        )
        XCTAssertEqual(shareInfo["ITSAppUsesNonExemptEncryption"] as? Bool, false)

        let phoneOrientations = Set((rawInfo["UISupportedInterfaceOrientations"] as? [String]) ?? [])
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationPortrait"))
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationLandscapeLeft"))
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationLandscapeRight"))

        let padOrientations = Set((rawInfo["UISupportedInterfaceOrientations~ipad"] as? [String]) ?? [])
        XCTAssertEqual(padOrientations.count, 4)

        let sceneManifest = try XCTUnwrap(rawInfo["UIApplicationSceneManifest"] as? [String: Any])
        XCTAssertEqual(sceneManifest["UIApplicationSupportsMultipleScenes"] as? Bool, false)
        let photoPurpose = try XCTUnwrap(rawInfo["NSPhotoLibraryUsageDescription"] as? String)
        XCTAssertTrue(photoPurpose.contains("new pictures"))
        XCTAssertTrue(photoPurpose.contains("album"))
    }

    @MainActor
    func testMetalPanoramaAndLittlePlanetCoordinatorsExposeVoiceOverCustomActions() throws {
        let projection = JXLPanoramaProjection.detect(
            width: 4096,
            height: 2048,
            isEquirectangularHint: true,
            rgbaBytes: Data(repeating: 180, count: 64 * 32 * 4)
        )
        let lookCoord = JXLPanoramaLookAroundMetalView.Coordinator(projection: projection)
        var lookAdjustments: [(Float, Float, Float)] = []
        lookCoord.onAccessibilityAdjust = { dy, dp, dfov in
            lookAdjustments.append((dy, dp, dfov))
        }
        let lookActions = lookCoord.makeAccessibilityActions()
        XCTAssertEqual(
            lookActions.map(\.name),
            ["Pan left", "Pan right", "Tilt up", "Tilt down", "Zoom in", "Zoom out"]
        )
        for action in lookActions {
            let handler = try XCTUnwrap(action.actionHandler)
            XCTAssertTrue(handler(action))
        }
        XCTAssertEqual(lookAdjustments.count, 6)
        XCTAssertLessThan(lookAdjustments[0].0, 0)
        XCTAssertGreaterThan(lookAdjustments[1].0, 0)
        XCTAssertLessThan(lookAdjustments[4].2, 0)

        let planetCoord = JXLLittlePlanetMetalView.Coordinator(projection: projection)
        var planetAdjustments: [(Float, Float, Float)] = []
        planetCoord.onAccessibilityAdjust = { dSpin, dTilt, dZoom in
            planetAdjustments.append((dSpin, dTilt, dZoom))
        }
        let planetActions = planetCoord.makeAccessibilityActions()
        XCTAssertEqual(
            planetActions.map(\.name),
            ["Spin left", "Spin right", "Tilt up", "Tilt down", "Zoom in", "Zoom out"]
        )
        for action in planetActions {
            let handler = try XCTUnwrap(action.actionHandler)
            XCTAssertTrue(handler(action))
        }
        XCTAssertEqual(planetAdjustments.count, 6)
        XCTAssertLessThan(planetAdjustments[0].0, 0)
        XCTAssertGreaterThan(planetAdjustments[4].2, 0)
    }

    @MainActor
    func testToolbarHitTargetEnforcerExpandsNavigationAndBottomToolbarControlsTo44Pt() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        let navBar = UINavigationBar(frame: CGRect(x: 0, y: 44, width: 393, height: 44))
        let topButton = UIButton(type: .system)
        topButton.frame = CGRect(x: 344, y: 6, width: 32, height: 32)
        topButton.isAccessibilityElement = true
        navBar.addSubview(topButton)

        let bottomToolbar = UIToolbar(frame: CGRect(x: 0, y: 780, width: 393, height: 44))
        let bottomButton = UIButton(type: .system)
        bottomButton.frame = CGRect(x: 16, y: 8, width: 28, height: 28)
        bottomButton.isAccessibilityElement = true
        bottomToolbar.addSubview(bottomButton)

        window.addSubview(navBar)
        window.addSubview(bottomToolbar)
        window.makeKeyAndVisible()
        navBar.layoutIfNeeded()
        bottomToolbar.layoutIfNeeded()

        JXLToolbarHitTargetViewController.applyMinimumAccessibilityFrames(in: navBar, rootBar: navBar)
        JXLToolbarHitTargetViewController.applyMinimumAccessibilityFrames(in: bottomToolbar, rootBar: bottomToolbar)

        XCTAssertGreaterThanOrEqual(topButton.accessibilityFrame.width, 44)
        XCTAssertGreaterThanOrEqual(topButton.accessibilityFrame.height, 44)
        XCTAssertGreaterThanOrEqual(bottomButton.accessibilityFrame.width, 44)
        XCTAssertGreaterThanOrEqual(bottomButton.accessibilityFrame.height, 44)
    }

    @MainActor
    func testCaptureShareExtensionProposalBeforeAfterScreenshots() {
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let kind = isPad ? "ipad" : "iphone"
        let sheetSize = isPad ? CGSize(width: 540, height: 360) : CGSize(width: 393, height: 340)

        @MainActor
        func renderSheet(afterProposal: Bool) -> UIImage {
            let root = UIView(frame: CGRect(origin: .zero, size: sheetSize))
            root.backgroundColor = .systemBackground
            root.overrideUserInterfaceStyle = .light

            let titleLabel = UILabel()
            titleLabel.text = afterProposal ? "Convert to JPEG XL" : "JPEG XL — Placeholder Share Extension"
            titleLabel.font = .preferredFont(forTextStyle: .headline)
            titleLabel.adjustsFontForContentSizeCategory = true
            titleLabel.textAlignment = .center
            titleLabel.numberOfLines = 0

            let statusLabel = UILabel()
            statusLabel.text = afterProposal
                ? "Added 3 photos. They will convert the next time you open the app."
                : "Queued 3 images for JPEG XL conversion."
            statusLabel.font = .preferredFont(forTextStyle: .body)
            statusLabel.adjustsFontForContentSizeCategory = true
            statusLabel.textColor = .secondaryLabel
            statusLabel.textAlignment = .center
            statusLabel.numberOfLines = 0

            let arranged: [UIView]
            if afterProposal {
                let doneButton = UIButton(type: .system)
                var config = UIButton.Configuration.filled()
                config.title = "Done"
                config.cornerStyle = .capsule
                config.contentInsets = NSDirectionalEdgeInsets(top: 10, leading: 28, bottom: 10, trailing: 28)
                doneButton.configuration = config
                arranged = [titleLabel, statusLabel, doneButton]
            } else {
                let openButton = UIButton(type: .system)
                openButton.setTitle("Open JPEG XL", for: .normal)
                let doneButton = UIButton(type: .system)
                doneButton.setTitle("Done", for: .normal)
                let row = UIStackView(arrangedSubviews: [openButton, doneButton])
                row.axis = .horizontal
                row.spacing = 24
                row.distribution = .fillEqually
                arranged = [titleLabel, statusLabel, row]
            }

            let stack = UIStackView(arrangedSubviews: arranged)
            stack.axis = .vertical
            stack.spacing = 16
            stack.alignment = afterProposal ? .center : .fill
            stack.translatesAutoresizingMaskIntoConstraints = false
            root.addSubview(stack)
            NSLayoutConstraint.activate([
                stack.leadingAnchor.constraint(equalTo: root.layoutMarginsGuide.leadingAnchor, constant: 16),
                stack.trailingAnchor.constraint(equalTo: root.layoutMarginsGuide.trailingAnchor, constant: -16),
                stack.centerYAnchor.constraint(equalTo: root.centerYAnchor),
            ])
            root.setNeedsLayout()
            root.layoutIfNeeded()

            let format = UIGraphicsImageRendererFormat()
            format.scale = 2
            let renderer = UIGraphicsImageRenderer(size: sheetSize, format: format)
            return renderer.image { _ in
                root.drawHierarchy(in: root.bounds, afterScreenUpdates: true)
            }
        }

        let beforeImage = renderSheet(afterProposal: false)
        let afterImage = renderSheet(afterProposal: true)
        XCTAssertEqual(beforeImage.size, sheetSize)
        XCTAssertEqual(afterImage.size, sheetSize)
        let beforePNG = try? XCTUnwrap(beforeImage.pngData())
        let afterPNG = try? XCTUnwrap(afterImage.pngData())
        XCTAssertNotNil(beforePNG)
        XCTAssertNotNil(afterPNG)
        XCTAssertFalse(beforePNG?.isEmpty ?? true)
        XCTAssertFalse(afterPNG?.isEmpty ?? true)
        XCTAssertNotEqual(beforePNG, afterPNG)

        let beforeAttachment = XCTAttachment(image: beforeImage)
        beforeAttachment.name = "\(kind)-jxl-share-extension-before"
        beforeAttachment.lifetime = .keepAlways
        add(beforeAttachment)

        let afterAttachment = XCTAttachment(image: afterImage)
        afterAttachment.name = "\(kind)-jxl-share-extension-after"
        afterAttachment.lifetime = .keepAlways
        add(afterAttachment)
    }
}
