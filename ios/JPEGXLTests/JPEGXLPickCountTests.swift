// SPDX-License-Identifier: MIT
// The Convert sheet's count: a folder counts the images inside it, and only a folder that cannot be read has no count.
import XCTest
@testable import JPEGXL

final class JPEGXLPickCountTests: XCTestCase {
    private var root: URL!

    override func setUpWithError() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("jxl-count-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDownWithError() throws {
        try? FileManager.default.removeItem(at: root)
    }

    func testAFolderCountsItsImagesAndNothingElse() throws {
        let folder = root.appendingPathComponent("Photos", isDirectory: true)
        let nested = folder.appendingPathComponent("Trip", isDirectory: true)
        try FileManager.default.createDirectory(at: nested, withIntermediateDirectories: true)
        for name in ["a.jpg", "b.JPG", "c.png"] { try Data("x".utf8).write(to: folder.appendingPathComponent(name)) }
        try Data("x".utf8).write(to: nested.appendingPathComponent("d.heic"))
        try Data("x".utf8).write(to: folder.appendingPathComponent("notes.txt"))
        XCTAssertEqual(JXLFilesService.supportedImageCount(in: [folder]), 4)
    }

    func testFilesAndFoldersAddUp() throws {
        let folder = root.appendingPathComponent("Photos", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        try Data("x".utf8).write(to: folder.appendingPathComponent("a.jpg"))
        let file = root.appendingPathComponent("b.jpg")
        try Data("x".utf8).write(to: file)
        XCTAssertEqual(JXLFilesService.supportedImageCount(in: [folder, file]), 2)
    }

    func testAFolderThatCannotBeReadHasNoCount() {
        XCTAssertNil(JXLFilesService.supportedImageCount(in: [root.appendingPathComponent("Missing", isDirectory: true)]))
    }
}
