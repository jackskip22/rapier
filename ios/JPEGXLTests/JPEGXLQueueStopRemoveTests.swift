// SPDX-License-Identifier: MIT
// Stop and Remove, as a person means them. Stop leaves the converted photos and drops the rest. Remove takes one photo
// out and deletes its JPEG XL file, but only from the queue's own outputs folder, and never the file it was read from.
import XCTest
@testable import JPEGXL

@MainActor
final class JPEGXLQueueStopRemoveTests: XCTestCase {
    private var root: URL!

    override func setUp() async throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("jxl-stop-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root.appendingPathComponent("outputs"), withIntermediateDirectories: true)
    }

    override func tearDown() async throws {
        try? FileManager.default.removeItem(at: root)
    }

    private func item(_ name: String, _ state: JXLQueueItemState, output: URL? = nil, source: URL? = nil) -> JXLQueueItem {
        JXLQueueItem(filename: name, sourceFilePath: (source ?? root.appendingPathComponent(name)).path, sourceBytes: 1000,
                     state: state, outputFilePath: output?.path, outputBytes: output == nil ? nil : 400)
    }

    /// A queue that loads `items` from its state file, the way it does after a relaunch.
    private func queue(with items: [JXLQueueItem]) throws -> JXLConversionQueue {
        try JSONEncoder().encode(items).write(to: root.appendingPathComponent("queue-state.json"))
        return JXLConversionQueue(storageDirectory: root)
    }

    func testStopKeepsConvertedPhotosAndDropsTheRest() throws {
        let done = item("done.jpg", .completed, output: root.appendingPathComponent("outputs/done.jxl"))
        let failed = item("failed.jpg", .failed)
        let waiting = item("waiting.jpg", .pending)
        let queue = try queue(with: [done, waiting, failed])
        queue.stop()
        XCTAssertEqual(queue.items.map(\.id).sorted(), [done.id, failed.id].sorted())
        XCTAssertFalse(queue.items.contains { $0.state == .canceled })
        XCTAssertEqual(queue.items.first { $0.id == done.id }?.state, .completed)
        XCTAssertFalse(queue.isRunning)
    }

    func testRemoveDeletesTheOutputInTheQueuesOwnFolderOnly() throws {
        let output = root.appendingPathComponent("outputs/done.jxl")
        try Data("jxl".utf8).write(to: output)
        let source = root.appendingPathComponent("done.jpg")
        try Data("jpg".utf8).write(to: source)
        let done = item("done.jpg", .completed, output: output, source: source)
        let queue = try queue(with: [done])
        queue.remove(id: done.id)
        XCTAssertTrue(queue.items.isEmpty)
        XCTAssertFalse(FileManager.default.fileExists(atPath: output.path), "its JPEG XL file goes")
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path), "the file it was read from stays")
    }

    func testRemoveLeavesAFileOutsideTheOutputsFolder() throws {
        let elsewhere = root.appendingPathComponent("elsewhere.jxl")
        try Data("jxl".utf8).write(to: elsewhere)
        let done = item("done.jpg", .completed, output: elsewhere)
        let queue = try queue(with: [done])
        queue.remove(id: done.id)
        XCTAssertTrue(queue.items.isEmpty)
        XCTAssertTrue(FileManager.default.fileExists(atPath: elsewhere.path))
    }

    func testRemoveOfAnUnknownIDChangesNothing() throws {
        let waiting = item("waiting.jpg", .pending)
        let queue = try queue(with: [waiting])
        queue.remove(id: "nope")
        XCTAssertEqual(queue.items.map(\.id), [waiting.id])
      }

    func testCancelAndRenameCleanStagingAndPreserveRenamedOutput() throws {
        let ephemeralDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.files-in-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: ephemeralDir, withIntermediateDirectories: true)
        let stagedInput = ephemeralDir.appendingPathComponent("temp-pick.jpg")
        try Data("jpg".utf8).write(to: stagedInput)

        let outURL = root.appendingPathComponent("outputs/kept.jxl")
        try Data([0xFF, 0x0A, 0x00, 0x10]).write(to: outURL)

        let waiting = item("temp-pick.jpg", .pending, source: stagedInput)
        let done = item("kept.jpg", .completed, output: outURL)
        let q = try queue(with: [waiting, done])

        q.cancelItem(id: waiting.id)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedInput.path))

        q.rename(id: done.id, to: "renamed-photo")
        let renamedPath = try XCTUnwrap(q.items.first(where: { $0.id == done.id })?.outputFilePath)
        XCTAssertTrue(renamedPath.hasSuffix("/renamed-photo.jxl"))
        XCTAssertTrue(FileManager.default.fileExists(atPath: renamedPath))
        XCTAssertFalse(FileManager.default.fileExists(atPath: outURL.path))
    }
}
