// SPDX-License-Identifier: MIT
// The JPEG XL album switch: off by default, and only JPEG XL saves with full Photos access are filed.
import Photos
import XCTest
@testable import JPEGXL

final class JPEGXLPhotosAlbumTests: XCTestCase {
    private var suiteName: String!
    private var defaults: UserDefaults!

    override func setUpWithError() throws {
        suiteName = "app.jpegxl.tests.album.\(UUID().uuidString.lowercased())"
        defaults = UserDefaults(suiteName: suiteName)
    }

    override func tearDownWithError() throws {
        defaults?.removePersistentDomain(forName: suiteName)
    }

    func testAlbumSwitchIsOffByDefaultAndPersists() {
        XCTAssertFalse(JXLPhotosAlbum.isOn(defaults))
        JXLPhotosAlbum.setOn(true, defaults)
        XCTAssertTrue(JXLPhotosAlbum.isOn(defaults))
        JXLPhotosAlbum.setOn(false, defaults)
        XCTAssertFalse(JXLPhotosAlbum.isOn(defaults))
        XCTAssertEqual(JXLPhotosAlbum.title, "JPEG XL")
    }

    func testOnlyJPEGXLSavesWithFullAccessAreFiled() {
        XCTAssertTrue(JXLPhotosAlbum.shouldFile(isOn: true, isJPEGXL: true, access: .authorized))
        XCTAssertFalse(JXLPhotosAlbum.shouldFile(isOn: false, isJPEGXL: true, access: .authorized))
        XCTAssertFalse(JXLPhotosAlbum.shouldFile(isOn: true, isJPEGXL: false, access: .authorized))
        for access: PHAuthorizationStatus in [.limited, .denied, .restricted, .notDetermined] {
            XCTAssertFalse(JXLPhotosAlbum.shouldFile(isOn: true, isJPEGXL: true, access: access))
        }
    }
}
