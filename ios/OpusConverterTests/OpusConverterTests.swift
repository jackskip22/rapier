import AVFAudio
import AppIntents
import CryptoKit
import Darwin
import Foundation
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit
import XCTest
@testable import OpusConverter

private final class MockOpusURLSchemeTask: NSObject, WKURLSchemeTask, @unchecked Sendable {
    let request: URLRequest
    private let lock = NSLock()
    private var receivedResponse: URLResponse?
    private var receivedData = Data()
    private var finished = false
    private var continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>?

    init(request: URLRequest, continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>? = nil) {
        self.request = request
        self.continuation = continuation
    }

    func didReceive(_ response: URLResponse) {
        lock.lock()
        receivedResponse = response
        lock.unlock()
    }

    func didReceive(_ data: Data) {
        lock.lock()
        receivedData.append(data)
        lock.unlock()
    }

    func didFinish() {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        finished = true
        let resp = receivedResponse
        let body = receivedData
        let cont = continuation
        continuation = nil
        lock.unlock()

        if let http = resp as? HTTPURLResponse {
            cont?.resume(returning: (body, http))
        } else {
            cont?.resume(throwing: URLError(.badServerResponse))
        }
    }

    func didFailWithError(_ error: any Error) {
        lock.lock()
        guard !finished else {
            lock.unlock()
            return
        }
        finished = true
        let cont = continuation
        continuation = nil
        lock.unlock()
        cont?.resume(throwing: error)
    }

    var isFinished: Bool {
        lock.lock()
        defer { lock.unlock() }
        return finished
    }
}

@MainActor
final class OpusConverterTests: XCTestCase {
    private func performSchemeRequest(
        _ handler: OpusSchemeHandler,
        request: URLRequest
    ) async throws -> (Data, HTTPURLResponse) {
        try await withCheckedThrowingContinuation { continuation in
            let task = MockOpusURLSchemeTask(request: request, continuation: continuation)
            handler.startTask(task)
        }
    }

    private func performSchemeGet(_ handler: OpusSchemeHandler, url: URL) async throws -> (Data, HTTPURLResponse) {
        try await performSchemeRequest(handler, request: URLRequest(url: url))
    }

    func testSchemeHandlerServesVerifiedOpusHtmlMplNoticeAndRejectsTraversal() async throws {
        let handler = try OpusSchemeHandler()
        defer { handler.stop() }

        XCTAssertTrue(handler.isReady)
        XCTAssertEqual(handler.origin, "opus-app://localhost")
        XCTAssertEqual(handler.manifest.app, "opus-converter")
        XCTAssertEqual(handler.manifest.mediabunnyLicense, "MPL-2.0")

        let (htmlData, http) = try await performSchemeGet(handler, url: handler.pageURL)
        XCTAssertEqual(http.statusCode, 200)
        XCTAssertEqual(http.value(forHTTPHeaderField: "Content-Security-Policy"), OpusSchemeHandler.pageCSP)
        XCTAssertEqual(htmlData.count, handler.manifest.html.bytes)

        let mplURL = try XCTUnwrap(URL(string: handler.origin + "/MPL-2.0.txt"))
        let (mplData, mplResp) = try await performSchemeGet(handler, url: mplURL)
        XCTAssertEqual(mplResp.statusCode, 200)
        let mplText = try XCTUnwrap(String(data: mplData, encoding: .utf8))
        XCTAssertTrue(mplText.contains("Mozilla Public License Version 2.0"))

        for rejected in [
            handler.origin + "/unpinned.txt",
            handler.origin + "/%2e%2e/manifest.json",
            "opus-app://otherhost/Opus.html",
            "opus-app://localhost:47191/Opus.html",
        ] {
            let badURL = try XCTUnwrap(URL(string: rejected))
            let (_, badResp) = try await performSchemeGet(handler, url: badURL)
            XCTAssertEqual(badResp.statusCode, 404, "Must reject \(rejected)")
        }
    }

    func testStreamingImportWindowsPositionalOutputHeaderBackpatchAndRawArtwork() async throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        defer {
            handler.stop()
            store.releaseAll()
        }

        let tempInput = FileManager.default.temporaryDirectory.appendingPathComponent("source-\(UUID().uuidString).wav")
        let payload = Data((0..<12_000).map { UInt8(($0 * 37) & 0xff) })
        try payload.write(to: tempInput)
        defer { try? FileManager.default.removeItem(at: tempInput) }

        let imported = try store.registerImport(url: tempInput, preferredName: "VoiceMemo.wav", mimeType: "audio/wav", origin: handler.origin)
        let rangeURL = try XCTUnwrap(URL(string: "\(imported.nativeUrl)?start=1000&end=4500"))
        let (sliceData, sliceHttp) = try await performSchemeGet(handler, url: rangeURL)
        XCTAssertEqual(sliceHttp.statusCode, 200)
        XCTAssertEqual(sliceHttp.value(forHTTPHeaderField: "X-Opus-Range"), "1000-4500/12000")
        XCTAssertEqual(sliceData, payload.subdata(in: 1000..<4500))

        // Verify one-shot raw artwork delivery without base64
        let rawArtwork = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x01, 0x02, 0x03, 0x04])
        let registeredArtwork = store.registerArtwork(data: rawArtwork, mime: "image/png", origin: handler.origin)
        XCTAssertEqual(store.activeArtworkCount, 1)
        let artURL = try XCTUnwrap(URL(string: registeredArtwork.url))
        let (artData, artHttp) = try await performSchemeGet(handler, url: artURL)
        XCTAssertEqual(artHttp.statusCode, 200)
        XCTAssertEqual(artHttp.value(forHTTPHeaderField: "Content-Type"), "image/png")
        XCTAssertEqual(artData, rawArtwork)
        XCTAssertEqual(store.activeArtworkCount, 0, "One-shot raw artwork buffer must be released immediately after transfer")
        let (_, secondArtHttp) = try await performSchemeGet(handler, url: artURL)
        XCTAssertEqual(secondArtHttp.statusCode, 404)

        // Begin streaming output and verify X-Opus-Token capability enforcement
        let started = try store.beginOutput(name: "FieldRecording.opus", mime: "audio/ogg", origin: handler.origin)
        let unauthURL = try XCTUnwrap(URL(string: "\(started.writeUrl)?offset=0"))
        var unauthReq = URLRequest(url: unauthURL)
        unauthReq.httpMethod = "POST"
        unauthReq.httpBody = Data([1, 2, 3, 4])
        let (_, unauthResp) = try await performSchemeRequest(handler, request: unauthReq)
        XCTAssertEqual(unauthResp.statusCode, 403)

        // Write initial placeholder header + body, then backpatch offset 0 just like Ogg/MP4/WAV muxers do
        let initialHeader = Data(repeating: 0x00, count: 64)
        let bodyChunk = Data((0..<4096).map { UInt8($0 & 0xff) })
        let finalizedHeader = Data("OggS".utf8) + Data(repeating: 0xab, count: 60)

        for (offset, bytes) in [(0, initialHeader), (64, bodyChunk), (0, finalizedHeader)] {
            var post = URLRequest(url: try XCTUnwrap(URL(string: "\(started.writeUrl)?offset=\(offset)")))
            post.httpMethod = "POST"
            post.setValue(store.capabilityToken, forHTTPHeaderField: "X-Opus-Token")
            post.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
            post.httpBody = bytes
            let (_, postResp) = try await performSchemeRequest(handler, request: post)
            XCTAssertEqual(postResp.statusCode, 200)
        }

        let expectedCombined = finalizedHeader + bodyChunk
        let sealed = try store.sealOutput(token: started.token, expectedSize: Int64(expectedCombined.count))
        let expectedDigest = SHA256.hash(data: expectedCombined).map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(sealed.sha256, expectedDigest)

        let exportURL = try store.prepareNamedExportURL(token: started.token)
        XCTAssertEqual(exportURL.lastPathComponent, "FieldRecording.opus")
        XCTAssertEqual(try Data(contentsOf: exportURL), expectedCombined)
    }

    func testSharedContainerStreamsFilesAndTracksIgnoredAttachments() throws {
        let tempRoot = FileManager.default.temporaryDirectory.appendingPathComponent("ShareInboxTest-\(UUID().uuidString)", isDirectory: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let sourceURL = FileManager.default.temporaryDirectory.appendingPathComponent("Clip-\(UUID().uuidString).mov")
        let movieLength: Int = 192 * 1024 + 17
        var movieBytes = Data(count: movieLength)
        for index in 0..<movieLength {
            movieBytes[index] = UInt8(truncatingIfNeeded: index &* 13)
        }
        try movieBytes.write(to: sourceURL)
        defer { try? FileManager.default.removeItem(at: sourceURL) }

        let item = try OpusSharedContainer.stageFileStreaming(
            from: sourceURL,
            preferredName: "IMG_4821.MOV",
            mimeType: "video/quicktime",
            overrideRoot: tempRoot
        )
        XCTAssertEqual(item.originalName, "IMG_4821.MOV")
        XCTAssertEqual(item.byteCount, Int64(movieBytes.count))

        let batch = try OpusSharedContainer.writeBatchManifest(items: [item], ignoredCount: 2, overrideRoot: tempRoot)
        var taken: [(entry: OpusSharedStagedEntry, ignored: Int)] = []
        OpusSharedContainer.receivePendingBatches(batchId: batch.batchId, overrideRoot: tempRoot) { entry, manifest in
            taken.append((entry, manifest.ignoredCount))
        }
        XCTAssertEqual(taken.count, 1)
        XCTAssertEqual(taken[0].ignored, 2)
        XCTAssertEqual(taken[0].entry.item, item)
        XCTAssertEqual(try Data(contentsOf: taken[0].entry.url), movieBytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: Self.manifestURL(batch, root: tempRoot).path))
    }

    // MARK: - File custody

    func testPausedRangeReadKeepsItsDescriptorAndStagedFileUntilTheReadEnds() throws {
        let store = OpusFileStore()
        let gate = OpusPauseGate()
        defer {
            gate.resume()
            store.setPauseHookForTesting(nil)
            store.releaseAll()
        }
        let dir = try Self.makeTempDirectory("PausedRead")
        defer { try? FileManager.default.removeItem(at: dir) }
        let staged = dir.appendingPathComponent("staged.wav")
        let neighbor = dir.appendingPathComponent("neighbor.wav")
        let payload = Self.patternBytes(count: 8_192, multiplier: 29)
        let neighborBytes = Data(repeating: 0x5a, count: 8_192)
        try payload.write(to: staged)
        try neighborBytes.write(to: neighbor)

        let imported = try store.registerImport(url: staged, origin: OpusSchemeHandler.origin, deleteWhenReleased: true)
        let token = imported.token
        store.setPauseHookForTesting { point, _ in
            if point == .readLeased {
                gate.pause()
            }
        }
        let readBox = OpusResultBox<Data>()
        let readDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            readBox.set(Result { try store.readImportWindow(token: token, start: 0, end: 8_192).data })
            readDone.signal()
        }
        XCTAssertTrue(gate.waitUntilPaused())

        store.releaseImport(token: token)
        // A descriptor opened now takes a freed number. The paused read must still read its own file.
        let probe = Darwin.open(neighbor.path, O_RDONLY)
        defer {
            if probe >= 0 { Darwin.close(probe) }
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: staged.path), "release removed a file a read still holds")
        XCTAssertThrowsError(try store.readImportWindow(token: token, start: 0, end: 16)) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .unknownToken)
        }

        gate.resume()
        XCTAssertEqual(readDone.wait(timeout: .now() + 5), .success)
        let readResult = try XCTUnwrap(readBox.result)
        XCTAssertEqual(try readResult.get(), payload)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staged.path), "the staged copy outlived its last read")
        XCTAssertEqual(try Data(contentsOf: neighbor), neighborBytes)
    }

    func testSealHoldsItsOutputSoARacingWriteCannotChangeSealedBytes() throws {
        let store = OpusFileStore()
        let gate = OpusPauseGate()
        defer {
            gate.resume()
            store.setPauseHookForTesting(nil)
            store.releaseAll()
        }
        let started = try store.beginOutput(name: "Race.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        let token = started.token
        let original = Self.patternBytes(count: 4_096, multiplier: 7)
        try store.writeOutputChunk(token: token, offset: 0, data: original)

        store.setPauseHookForTesting { point, _ in
            if point == .sealChecked {
                gate.pause()
            }
        }
        let sealBox = OpusResultBox<OpusOutputSealReply>()
        let sealDone = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            sealBox.set(Result { try store.sealOutput(token: token, expectedSize: 4_096) })
            sealDone.signal()
        }
        XCTAssertTrue(gate.waitUntilPaused())

        let writeBox = OpusResultBox<Int64>()
        let writeDone = DispatchSemaphore(value: 0)
        let racing = Data(repeating: 0xee, count: 512)
        DispatchQueue.global().async {
            writeBox.set(Result { try store.writeOutputChunk(token: token, offset: 0, data: racing) })
            writeDone.signal()
        }
        XCTAssertEqual(writeDone.wait(timeout: .now() + 0.5), .timedOut, "a write ran while seal held the output")

        gate.resume()
        XCTAssertEqual(sealDone.wait(timeout: .now() + 5), .success)
        XCTAssertEqual(writeDone.wait(timeout: .now() + 5), .success)
        let sealResult = try XCTUnwrap(sealBox.result)
        XCTAssertEqual(try sealResult.get().sha256, Self.sha256Hex(original))
        let writeResult = try XCTUnwrap(writeBox.result)
        XCTAssertThrowsError(try writeResult.get()) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .unknownToken)
        }
        XCTAssertEqual(try store.sealedOutputData(token: token).data, original)
    }

    func testReleaseWithATokenTheStoreNeverIssuedTouchesNoFileAndAnIssuedTokenRemovesOnlyItsOwnExport() throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }
        let keptBytes = Self.patternBytes(count: 2_048, multiplier: 3)
        let releasedBytes = Self.patternBytes(count: 1_024, multiplier: 5)
        let kept = try store.beginOutput(name: "Kept.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        let released = try store.beginOutput(name: "Released.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try store.writeOutputChunk(token: kept.token, offset: 0, data: keptBytes)
        try store.writeOutputChunk(token: released.token, offset: 0, data: releasedBytes)
        _ = try store.sealOutput(token: kept.token, expectedSize: Int64(keptBytes.count))
        _ = try store.sealOutput(token: released.token, expectedSize: Int64(releasedBytes.count))
        let keptExport = try store.prepareNamedExportURL(token: kept.token)
        let releasedExport = try store.prepareNamedExportURL(token: released.token)
        let exportsDir = keptExport.deletingLastPathComponent().deletingLastPathComponent()
        let decoy = exportsDir.appendingPathComponent("not-issued", isDirectory: true)
        try FileManager.default.createDirectory(at: decoy, withIntermediateDirectories: true)

        for rejected in ["not-issued", "..", ".", "", "../Exports", kept.token + "/..", "/"] {
            store.releaseOutput(token: rejected)
        }
        XCTAssertTrue(FileManager.default.fileExists(atPath: decoy.path), "an unissued token removed a directory")
        XCTAssertEqual(try Data(contentsOf: keptExport), keptBytes)
        XCTAssertEqual(try Data(contentsOf: releasedExport), releasedBytes)
        XCTAssertEqual(try store.sealedOutputData(token: kept.token).data, keptBytes)
        XCTAssertEqual(try store.sealedOutputData(token: released.token).data, releasedBytes)

        store.releaseOutput(token: released.token)
        XCTAssertFalse(FileManager.default.fileExists(atPath: releasedExport.deletingLastPathComponent().path))
        XCTAssertThrowsError(try store.sealedOutputData(token: released.token)) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .unknownToken)
        }
        XCTAssertEqual(try Data(contentsOf: keptExport), keptBytes)
        XCTAssertEqual(try store.sealedOutputData(token: kept.token).data, keptBytes)
        XCTAssertTrue(FileManager.default.fileExists(atPath: decoy.path))
    }

    func testOutputChunkNearTheTopOffsetIsRefusedWithoutOverflow() throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }
        let started = try store.beginOutput(name: "Edge.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        XCTAssertThrowsError(try store.writeOutputChunk(token: started.token, offset: Int64.max, data: Data([1]))) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .outputLimitExceeded)
        }
    }

    func testSharedBatchWithAMissingFirstItemPairsTheNextFileWithItsOwnItem() throws {
        let root = try Self.makeTempDirectory("ShareMissingFirst")
        defer { try? FileManager.default.removeItem(at: root) }
        let first = try Self.stageSample(named: "First.wav", bytes: Self.patternBytes(count: 3_000, multiplier: 3), root: root)
        let secondBytes = Self.patternBytes(count: 5_000, multiplier: 5)
        let second = try Self.stageSample(named: "Second.m4a", bytes: secondBytes, root: root)
        let neighbor = try Self.writeNeighbor(in: root.appendingPathComponent("Files", isDirectory: true))
        try FileManager.default.removeItem(at: root.appendingPathComponent(first.relativePath))
        let batch = try OpusSharedContainer.writeBatchManifest(items: [first, second], overrideRoot: root)

        var taken: [OpusSharedStagedEntry] = []
        OpusSharedContainer.receivePendingBatches(batchId: batch.batchId, overrideRoot: root) { entry, _ in
            taken.append(entry)
        }
        XCTAssertEqual(taken.map(\.item), [second])
        XCTAssertEqual(taken.first?.url.path, root.appendingPathComponent(second.relativePath).path)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent(second.relativePath)), secondBytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: Self.manifestURL(batch, root: root).path))
        XCTAssertEqual(try Data(contentsOf: neighbor.url), neighbor.bytes)
    }

    func testSharedBatchRefusesEntriesOutsideStagedFilesAndTouchesNoNeighbor() throws {
        let base = try Self.makeTempDirectory("ShareConfine")
        defer { try? FileManager.default.removeItem(at: base) }
        let root = base.appendingPathComponent("Inbox", isDirectory: true)
        let valid = try Self.stageSample(named: "Valid.wav", bytes: Self.patternBytes(count: 4_000, multiplier: 11), root: root)
        let outside = try Self.writeNeighbor(in: base)
        let inRoot = try Self.writeNeighbor(in: root)
        let filesDir = root.appendingPathComponent("Files", isDirectory: true)
        let linkId = Self.stagedItemId()
        let linkURL = filesDir.appendingPathComponent("\(linkId)-Link.wav")
        try FileManager.default.createSymbolicLink(at: linkURL, withDestinationURL: outside.url)

        let size = Int64(outside.bytes.count)
        let hostile = [
            Self.inboxItem(id: Self.stagedItemId(), relativePath: "../Neighbor.wav", byteCount: size),
            Self.inboxItem(id: Self.stagedItemId(), relativePath: "Neighbor.wav", byteCount: size),
            Self.inboxItem(id: Self.stagedItemId(), relativePath: "Files/../../Neighbor.wav", byteCount: size),
            Self.inboxItem(id: linkId, relativePath: "Files/\(linkId)-Link.wav", byteCount: size),
            Self.inboxItem(id: "../x", relativePath: "Files/../x-Neighbor.wav", byteCount: size),
        ]
        let batch = try OpusSharedContainer.writeBatchManifest(items: hostile + [valid] + hostile, overrideRoot: root)

        var taken: [OpusSharedStagedEntry] = []
        OpusSharedContainer.receivePendingBatches(batchId: batch.batchId, overrideRoot: root) { entry, _ in
            taken.append(entry)
        }
        XCTAssertEqual(taken.map(\.item), [valid])
        XCTAssertTrue(FileManager.default.fileExists(atPath: root.appendingPathComponent(valid.relativePath).path))
        XCTAssertEqual(try Data(contentsOf: outside.url), outside.bytes)
        XCTAssertEqual(try Data(contentsOf: inRoot.url), inRoot.bytes)
        XCTAssertEqual(try FileManager.default.destinationOfSymbolicLink(atPath: linkURL.path), outside.url.path)
    }

    func testCancelledSharedImportKeepsTheBatchAndItsFileForRetry() throws {
        let root = try Self.makeTempDirectory("ShareCancel")
        defer { try? FileManager.default.removeItem(at: root) }
        let bytes = Self.patternBytes(count: 6_000, multiplier: 13)
        let item = try Self.stageSample(named: "Memo.wav", bytes: bytes, root: root)
        let neighbor = try Self.writeNeighbor(in: root.appendingPathComponent("Files", isDirectory: true))
        let batch = try OpusSharedContainer.writeBatchManifest(items: [item], ignoredCount: 1, overrideRoot: root)
        let stagedURL = root.appendingPathComponent(item.relativePath)

        var attempts = 0
        OpusSharedContainer.receivePendingBatches(overrideRoot: root) { _, _ in
            attempts += 1
            throw CancellationError()
        }
        XCTAssertEqual(attempts, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: Self.manifestURL(batch, root: root).path))
        XCTAssertEqual(try Data(contentsOf: stagedURL), bytes)
        XCTAssertEqual(try Data(contentsOf: neighbor.url), neighbor.bytes)

        var taken: [OpusSharedStagedEntry] = []
        OpusSharedContainer.receivePendingBatches(overrideRoot: root) { entry, _ in
            taken.append(entry)
        }
        XCTAssertEqual(taken.map(\.item), [item])
        XCTAssertEqual(try Data(contentsOf: stagedURL), bytes)
        XCTAssertFalse(FileManager.default.fileExists(atPath: Self.manifestURL(batch, root: root).path))
        XCTAssertEqual(try Data(contentsOf: neighbor.url), neighbor.bytes)
    }

    func testFailClosedBridgeAdmissionRejectsSubframeWrongOriginAndStoppedHandler() throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        let controls = ControlStore()
        let bridge = OpusBridge(schemeHandler: handler, fileStore: store, controlStore: controls)
        bridge.servingEnabled = true
        defer {
            handler.stop()
            store.releaseAll()
        }

        let valid = BridgeFrameEnvelope(
            isMainFrame: true,
            originHost: OpusSchemeHandler.host,
            originPort: 0,
            originScheme: OpusSchemeHandler.urlScheme
        )
        XCTAssertTrue(bridge.isAdmittedFrame(valid))

        // Reject subframes
        XCTAssertFalse(bridge.isAdmittedFrame(BridgeFrameEnvelope(
            isMainFrame: false,
            originHost: OpusSchemeHandler.host,
            originPort: 0,
            originScheme: OpusSchemeHandler.urlScheme
        )))

        // Reject wrong scheme, port, or host
        XCTAssertFalse(bridge.isAdmittedFrame(BridgeFrameEnvelope(
            isMainFrame: true,
            originHost: "127.0.0.1",
            originPort: 47191,
            originScheme: "http"
        )))
        XCTAssertFalse(bridge.isAdmittedFrame(BridgeFrameEnvelope(
            isMainFrame: true,
            originHost: OpusSchemeHandler.host,
            originPort: 47191,
            originScheme: OpusSchemeHandler.urlScheme
        )))
        XCTAssertFalse(bridge.isAdmittedFrame(BridgeFrameEnvelope(
            isMainFrame: true,
            originHost: "example.com",
            originPort: 0,
            originScheme: OpusSchemeHandler.urlScheme
        )))

        // Reject when servingEnabled is off or scheme handler stops
        bridge.servingEnabled = false
        XCTAssertFalse(bridge.isAdmittedFrame(valid))
        bridge.servingEnabled = true
        handler.stop()
        XCTAssertFalse(bridge.isAdmittedFrame(valid))
    }

    func testEveryFormatIsFree() {
        XCTAssertEqual(OpusPricingSwitch.shared.currentMode, .allFormatsFree)
        XCTAssertTrue(OpusPricingSwitch.shared.currentMode.allFormatsFree)
        XCTAssertEqual(OpusPricingMode.allCases, [.allFormatsFree])
    }

    func testBackgroundCoordinatorReportsRestrictionsAndExpirationsPlainly() {
        let coordinator = OpusBackgroundCoordinator()
        var didExpire = false

        let denied = coordinator.beginConversion(
            fileName: "Lecture.m4a",
            refreshStatusOverride: .denied,
            onExpire: { didExpire = true }
        )
        XCTAssertTrue(denied.restricted)
        XCTAssertFalse(denied.message.isEmpty)
        XCTAssertFalse(denied.message.contains(";"))

        _ = coordinator.beginConversion(
            fileName: "Lecture.m4a",
            refreshStatusOverride: .available,
            submitOverride: { _ in },
            onExpire: { didExpire = true }
        )
        coordinator.simulateExpirationForTesting()
        XCTAssertTrue(didExpire)
        XCTAssertTrue(coordinator.status.expired)
        XCTAssertFalse(coordinator.status.message.contains(";"))
    }

    func testBackgroundNoteClearsAndTheNextConversionAsksAgain() {
        let coordinator = OpusBackgroundCoordinator()
        struct Declined: Error {}

        // iOS declines continued processing (Low Power Mode): the note shows while it is true, then goes.
        let declined = coordinator.beginConversion(
            fileName: "Lecture.m4a",
            refreshStatusOverride: .available,
            submitOverride: { _ in throw Declined() },
            onExpire: {}
        )
        XCTAssertTrue(declined.restricted)
        let finished = coordinator.finishConversion(completed: true)
        XCTAssertFalse(finished.restricted, "the next conversion must ask iOS afresh")
        XCTAssertFalse(finished.active)
        XCTAssertTrue(finished.message.isEmpty)

        // iOS stops a conversion: the note stays under the finished file until Convert is tapped again.
        _ = coordinator.beginConversion(
            fileName: "Lecture.m4a",
            refreshStatusOverride: .available,
            submitOverride: { _ in },
            onExpire: {}
        )
        coordinator.simulateExpirationForTesting()
        let afterStop = coordinator.finishConversion(completed: false)
        XCTAssertTrue(afterStop.expired)
        XCTAssertFalse(afterStop.message.isEmpty)
        let again = coordinator.beginConversion(
            fileName: "Lecture.m4a",
            refreshStatusOverride: .available,
            submitOverride: { _ in },
            onExpire: {}
        )
        XCTAssertFalse(again.expired)
        XCTAssertTrue(again.message.isEmpty)
    }

    // Diagnostic: what WebKit's own WebCodecs Opus encoder does in this WebView, apart from the app's page logic.
    func testWebKitOpusEncoderProbe() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()
        let script = """
        const out = {audioEncoder: typeof AudioEncoder, audioData: typeof AudioData};
        const tries = [{codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 64000},
                       {codec: 'opus', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000},
                       {codec: 'mp4a.40.2', sampleRate: 48000, numberOfChannels: 2, bitrate: 128000}];
        out.supported = [];
        for (const c of tries) {
            try { out.supported.push(c.codec + '/' + c.numberOfChannels + ': ' + (await AudioEncoder.isConfigSupported(c)).supported); }
            catch (e) { out.supported.push(c.codec + '/' + c.numberOfChannels + ' threw ' + String(e)); }
        }
        try {
            const chunks = []; let failure = null;
            const enc = new AudioEncoder({output: c => chunks.push(c.byteLength), error: e => { failure = String(e && (e.message || e)); }});
            enc.configure(tries[0]);
            const frames = 48000 / 4, pcm = new Float32Array(frames);
            for (let i = 0; i < frames; i++) pcm[i] = Math.sin(2 * Math.PI * 440 * i / 48000) * 0.3;
            enc.encode(new AudioData({format: 'f32', sampleRate: 48000, numberOfFrames: frames, numberOfChannels: 1, timestamp: 0, data: pcm}));
            await enc.flush();
            out.encoded = {chunks: chunks.length, bytes: chunks.reduce((a, b) => a + b, 0), failure, state: enc.state};
        } catch (e) { out.encodeThrew = String(e && (e.message || e)); }
        out.worker = await new Promise(resolve => {
          const src = `onmessage = async () => {
            const r = {audioEncoder: typeof AudioEncoder};
            try {
              const chunks = []; let failure = null;
              const enc = new AudioEncoder({output: c => chunks.push(c.byteLength), error: e => { failure = String(e && (e.message || e)); }});
              enc.configure({codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 64000});
              const frames = 12000, pcm = new Float32Array(frames);
              for (let i = 0; i < frames; i++) pcm[i] = Math.sin(2 * Math.PI * 440 * i / 48000) * 0.3;
              enc.encode(new AudioData({format: 'f32', sampleRate: 48000, numberOfFrames: frames, numberOfChannels: 1, timestamp: 0, data: pcm}));
              await enc.flush();
              r.encoded = {chunks: chunks.length, failure, state: enc.state};
            } catch (e) { r.threw = String(e && (e.message || e)); }
            postMessage(r);
          };`;
          try {
            const w = new Worker(URL.createObjectURL(new Blob([src], {type: 'text/javascript'})));
            const t = setTimeout(() => resolve({timeout: true}), 15000);
            w.onmessage = e => { clearTimeout(t); resolve(e.data); };
            w.onerror = e => { clearTimeout(t); resolve({workerError: String(e.message || e)}); };
            w.postMessage(1);
          } catch (e) { resolve({spawnThrew: String(e && (e.message || e))}); }
        });
        return JSON.stringify(out);
        """
        let result = try await session.webView.callAsyncJavaScript(script, arguments: [:], contentWorld: .page)
        let text = String(describing: result ?? "nil")
        print("OPUS_ENCODER_PROBE \(text)")
        let attachment = XCTAttachment(string: text)
        attachment.name = "opus-encoder-probe"
        attachment.lifetime = .keepAlways
        add(attachment)
    }

    // Diagnostic: the end-to-end conversion's steps one at a time, each marked, to find the one that throws.
    func testConversionStepByStep() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        func mark(_ step: String) {
            print("OPUS_STEP \(step) phase=\(session.controlStore.state.phase) busy=\(session.controlStore.state.busy) status=\(session.controlStore.state.statusText ?? "nil")")
        }
        do {
            try await session.waitUntilEngineReady(); mark("ready")
            _ = try await session.webView.callAsyncJavaScript("""
            window.__opusTrace = [];
            const keep = (kind, args) => { try { window.__opusTrace.push(kind + ': ' + Array.from(args).map(a => a && a.stack ? a.stack : String(a)).join(' ').slice(0, 600)); } catch (_) {} };
            for (const k of ['error', 'warn', 'log']) { const f = console[k]; console[k] = function () { keep(k, arguments); return f.apply(this, arguments); }; }
            window.addEventListener('error', e => keep('onerror', [e.message, e.filename, e.lineno]));
            window.addEventListener('unhandledrejection', e => keep('rejection', [e.reason]));
            const f0 = window.fetch; window.fetch = async function (input, init) {
              const url = String(input && input.url || input).replace(/token=[^&]+/, 'token=…');
              try { const r = await f0.apply(this, arguments); keep('fetch', [r.status, (init && init.method) || 'GET', url]); return r; }
              catch (e) { keep('fetch-failed', [url, e]); throw e; }
            };
            return true;
            """, arguments: [:], contentWorld: .page)
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("step-\(UUID().uuidString)-SampleTone.wav")
            try Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000).write(to: url, options: .atomic); mark("written")
            try session.importExternalFileURL(url, securityScoped: false, deleteWhenReleased: true); mark("imported")
            for i in 0..<200 {
                if session.controlStore.state.phase != "empty" { break }
                try await Task.sleep(nanoseconds: 50_000_000)
                if i % 40 == 39 { mark("waiting \(i)") }
            }
            for _ in 0..<200 {
                if session.controlStore.state.phase != "inspecting" { break }
                try await Task.sleep(nanoseconds: 50_000_000)
            }
            mark("after wait")
            let trace = try await session.webView.callAsyncJavaScript("return JSON.stringify(window.__opusTrace || [])", arguments: [:], contentWorld: .page)
            print("OPUS_TRACE \(String(describing: trace ?? "nil"))")
            let fmt = await session.controlStore.invoke("format", value: .string("opus")); mark("format ok=\(fmt.ok) reason=\(fmt.reason ?? "nil")")
            let conv = await session.controlStore.invoke("convert"); mark("convert ok=\(conv.ok) reason=\(conv.reason ?? "nil")")
        } catch {
            mark("threw \(String(reflecting: type(of: error))): \(error)")
            throw error
        }
    }

    func testLiveWebViewHandshakeAndEndToEndWavToOpusConversion() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        try await session.waitUntilEngineReady()
        let registry = try XCTUnwrap(session.controlStore.registry)
        XCTAssertEqual(registry.app, "opus-converter")
        XCTAssertNotNil(registry.control(id: "format"))
        XCTAssertNotNil(registry.control(id: "convert"))

        let wavBytes = Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000)
        OpusSessionController.traceConversionForTesting = true
        defer { OpusSessionController.traceConversionForTesting = false }
        defer { print("OPUS_E2E_STATE phase=\(session.controlStore.state.phase) status=\(session.controlStore.state.statusText ?? "nil")") }
        // The plain-bytes core the Shortcuts action wraps: an IntentFile's data is read only inside a running intent.
        let converted = try await session.runConversion(
            inputData: wavBytes,
            filename: "SampleTone.wav",
            format: "opus",
            speech: false,
            channels: "1"
        )
        XCTAssertEqual(converted.name, "SampleTone.opus")
        XCTAssertGreaterThan(converted.data.count, 64)
        XCTAssertEqual(String(data: converted.data.prefix(4), encoding: .ascii), "OggS")
    }

    // MARK: - Convert switch state, packet-copy path, and trim cut points

    func testConvertSwitchStateAndAdtsOutputAdmission() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        try await session.waitUntilEngineReady()

        // 1. Before a file is picked: Convert switch is disabled and home-screen format controls stay active
        XCTAssertEqual(session.controlStore.state.phase, "empty")
        XCTAssertFalse(session.controlStore.hasLoadedMedia)
        XCTAssertTrue(session.controlStore.isConvertEnabled)
        XCTAssertEqual(session.controlStore.control("output.convert")?.isEnabled, false)
        XCTAssertEqual(session.controlStore.control("format")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Convert")

        let noFileReply = await session.controlStore.invoke("output.convert", value: .bool(false))
        XCTAssertFalse(noFileReply.ok)
        XCTAssertEqual(noFileReply.reason, "no_file")

        // 2. OpusFileStore admits audio/aac so ADTS .aac packet-copy saves seal and export cleanly
        let aacStart = try session.fileStore.beginOutput(name: "Broadcast.aac", mime: "audio/aac", origin: session.schemeHandler.origin)
        let aacFrame = Data([0xff, 0xf1, 0x4c, 0x80, 0x01, 0x3f, 0xfc, 0x21])
        try session.fileStore.writeOutputChunk(token: aacStart.token, offset: 0, data: aacFrame)
        let aacSealed = try session.fileStore.sealOutput(token: aacStart.token, expectedSize: Int64(aacFrame.count))
        XCTAssertEqual(aacSealed.mime, "audio/aac")
        XCTAssertEqual(aacSealed.name, "Broadcast.aac")
        session.fileStore.releaseOutput(token: aacStart.token)

        // 3. Seed real M4A and Opus inputs so we test both non-Opus and Opus packet-copy states
        let seedWav = Self.makeSineWav(durationSeconds: 0.4, sampleRate: 48_000)
        let m4aSeed = try await session.runConversion(
            inputData: seedWav,
            filename: "Seed.wav",
            format: "m4a",
            speech: false,
            channels: "1"
        )
        let opusSeed = try await session.runConversion(
            inputData: seedWav,
            filename: "Seed.wav",
            format: "opus",
            speech: false,
            channels: "1"
        )
        _ = await session.controlStore.invoke("input.reset")

        let m4aURL = FileManager.default.temporaryDirectory.appendingPathComponent("switch-\(UUID().uuidString)-Lecture.m4a")
        try m4aSeed.data.write(to: m4aURL, options: .atomic)
        try session.importExternalFileURL(m4aURL, preferredName: "Lecture.m4a", securityScoped: false, deleteWhenReleased: true)
        try await Self.waitUntilReady(session, named: "Lecture.m4a")

        // File loaded: Convert switch defaults to on
        XCTAssertTrue(session.controlStore.hasLoadedMedia)
        XCTAssertTrue(session.controlStore.boolValue(for: "output.convert"))
        XCTAssertTrue(session.controlStore.isConvertEnabled)
        XCTAssertEqual(session.controlStore.control("output.convert")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("format")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("bitrate")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("channels")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Convert")
        XCTAssertEqual(session.controlStore.state.document.outputName, "Lecture.opus")

        // Turn Convert off: format, bitrate, and channels disable while bitrate options stay populated, and Convert reads Save
        let offReply = await session.controlStore.invoke("output.convert", value: .bool(false))
        XCTAssertTrue(offReply.ok)
        XCTAssertFalse(session.controlStore.boolValue(for: "output.convert"))
        XCTAssertFalse(session.controlStore.isConvertEnabled)
        XCTAssertEqual(session.controlStore.control("format")?.isEnabled, false)
        let bitrateCtrl = try XCTUnwrap(session.controlStore.control("bitrate"))
        XCTAssertFalse(bitrateCtrl.isEnabled)
        XCTAssertFalse(session.controlStore.options(for: bitrateCtrl).isEmpty, "Quality options stay present so the control grays out instead of hiding")
        XCTAssertEqual(session.controlStore.control("channels")?.isEnabled, false)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Save")
        XCTAssertEqual(session.controlStore.control("convert")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.state.document.outputName, "Lecture.m4a")

        let blockedFmt = await session.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertFalse(blockedFmt.ok)
        XCTAssertEqual(blockedFmt.reason, "copy_mode")
        let blockedRate = await session.controlStore.invoke("bitrate", value: .string("128000"))
        XCTAssertFalse(blockedRate.ok)
        XCTAssertEqual(blockedRate.reason, "copy_mode")
        let blockedChannels = await session.controlStore.invoke("channels", value: .string("1"))
        XCTAssertFalse(blockedChannels.ok)
        XCTAssertEqual(blockedChannels.reason, "copy_mode")

        let opusURL = FileManager.default.temporaryDirectory.appendingPathComponent("switch-\(UUID().uuidString)-Voice.opus")
        try opusSeed.data.write(to: opusURL, options: .atomic)
        try session.importExternalFileURL(opusURL, preferredName: "Voice.opus", securityScoped: false, deleteWhenReleased: true)
        try await Self.waitUntilReady(session, named: "Voice.opus")
        XCTAssertTrue(session.controlStore.boolValue(for: "output.convert"), "Newly opened file resets Convert to on by default")

        let opusCopyOff = await session.controlStore.invoke("output.convert", value: .bool(false))
        XCTAssertTrue(opusCopyOff.ok)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Save")
        XCTAssertEqual(session.controlStore.control("convert")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("convert")?.isLocked, false)
        XCTAssertEqual(session.controlStore.state.document.outputName, "Voice.opus")

        // Turn Convert back on: conversion controls re-enable and primary button returns to Convert
        let backOn = await session.controlStore.invoke("output.convert", value: .bool(true))
        XCTAssertTrue(backOn.ok)
        XCTAssertTrue(session.controlStore.isConvertEnabled)
        XCTAssertEqual(session.controlStore.control("format")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("bitrate")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("channels")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Convert")
    }

    func testPacketCopyPathPreservesExactAudioPacketsAndTrimCutPointsWithoutReencoding() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        // 2.000-second 48 kHz mono 16-bit WAV stepping from 440 Hz (0..<1.0s) to 1320 Hz (1.0..<2.0s)
        let wavSource = Self.makeTwoToneWav(durationSeconds: 2.0, sampleRate: 48_000)
        let sourceWavPcm = try Self.extractWavDataChunk(wavSource)
        XCTAssertEqual(sourceWavPcm.count, 96_000 * 2)

        // 1. WAV untrimmed copy + metadata edit without re-encoding: PCM samples are byte-for-byte identical
        let untrimmedWavCopy = try await session.runConversion(
            inputData: wavSource,
            filename: "TwoTone.wav",
            format: "opus",
            speech: false,
            channels: nil,
            copy: true,
            title: "Retagged Wave"
        )
        XCTAssertEqual(untrimmedWavCopy.name, "TwoTone.wav")
        let untrimmedCopiedPcm = try Self.extractWavDataChunk(untrimmedWavCopy.data)
        XCTAssertEqual(untrimmedCopiedPcm, sourceWavPcm)

        // 2. WAV trimmed copy [0.500s, 1.500s]: exact sample slice [24_000..<72_000] and step transition at 0.500s
        let trimmedWavCopy = try await session.runConversion(
            inputData: wavSource,
            filename: "TwoTone.wav",
            format: "opus",
            speech: false,
            channels: nil,
            copy: true,
            trimStart: 0.500,
            trimEnd: 1.500
        )
        XCTAssertEqual(trimmedWavCopy.name, "TwoTone.wav")
        let trimmedCopiedPcm = try Self.extractWavDataChunk(trimmedWavCopy.data)
        let expectedWavSlice = sourceWavPcm.subdata(in: (24_000 * 2)..<(72_000 * 2))
        XCTAssertEqual(trimmedCopiedPcm, expectedWavSlice)
        let stepSeconds = Self.detectHighFrequencyStepSeconds(pcm16LEMono: trimmedCopiedPcm, sampleRate: 48_000)
        XCTAssertEqual(stepSeconds, 0.500, accuracy: 0.015)

        // 3. Ogg Opus compressed packet equality (untrimmed + trimmed at packet boundaries + metadata edit)
        let encodedOpus = try await session.runConversion(
            inputData: wavSource,
            filename: "TwoTone.wav",
            format: "opus",
            speech: false,
            channels: "1"
        )
        let sourceOgg = try Self.extractOggOpusStream(encodedOpus.data)
        XCTAssertGreaterThanOrEqual(sourceOgg.audioPackets.count, 95)

        let untrimmedOpusCopy = try await session.runConversion(
            inputData: encodedOpus.data,
            filename: "TwoTone.opus",
            format: "mp3",
            speech: false,
            channels: nil,
            copy: true,
            title: "Tagged Without Reencoding"
        )
        XCTAssertEqual(untrimmedOpusCopy.name, "TwoTone.opus")
        let copiedOgg = try Self.extractOggOpusStream(untrimmedOpusCopy.data)
        XCTAssertEqual(copiedOgg.audioPackets.count, sourceOgg.audioPackets.count)
        XCTAssertEqual(copiedOgg.audioPackets, sourceOgg.audioPackets, "Every Opus packet must equal the source byte-for-byte when Convert is off")
        XCTAssertTrue(String(decoding: copiedOgg.opusTags, as: UTF8.self).contains("Tagged Without Reencoding"))

        let trimmedOpusCopy = try await session.runConversion(
            inputData: encodedOpus.data,
            filename: "TwoTone.opus",
            format: "mp3",
            speech: false,
            channels: nil,
            copy: true,
            trimStart: 0.400,
            trimEnd: 1.600
        )
        XCTAssertEqual(trimmedOpusCopy.name, "TwoTone.opus")
        let trimmedOgg = try Self.extractOggOpusStream(trimmedOpusCopy.data)
        XCTAssertLessThan(trimmedOgg.audioPackets.count, sourceOgg.audioPackets.count)
        // 1.2 s of 20 ms packets is 60. The copy keeps whole packets: it starts one Opus pre-roll (80 ms, 4 packets)
        // before the cut and may keep a packet straddling each cut point (the source's pre-skip puts packet times off
        // the 20 ms grid), so 60 to 66.
        XCTAssertGreaterThanOrEqual(trimmedOgg.audioPackets.count, 60)
        XCTAssertLessThanOrEqual(trimmedOgg.audioPackets.count, 66)
        XCTAssertTrue(
            Self.isContiguousPacketSubslice(trimmedOgg.audioPackets, of: sourceOgg.audioPackets),
            "Trimmed Opus packets must be an untouched contiguous slice of the source Opus packets"
        )
        XCTAssertLessThan(trimmedOgg.finalGranulePosition, sourceOgg.finalGranulePosition)

        // 4. Turning Convert back on converts normally to the selected target format
        let convertedFlac = try await session.runConversion(
            inputData: wavSource,
            filename: "TwoTone.wav",
            format: "flac",
            speech: false,
            channels: "1",
            copy: false
        )
        XCTAssertEqual(convertedFlac.name, "TwoTone.flac")
        XCTAssertEqual(String(data: convertedFlac.data.prefix(4), encoding: .ascii), "fLaC")
    }

    func testPrivacyManifestsBundledInAppAndShareExtension() throws {
        let appManifestURL = try XCTUnwrap(
            Bundle.main.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"),
            "OpusConverter.app is missing bundled PrivacyInfo.xcprivacy"
        )
        try Self.assertValidPrivacyManifest(at: appManifestURL, expectsSystemBootTime: true)

        let plugInsURL = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let shareAppexURL = plugInsURL.appendingPathComponent("OpusShareExtension.appex", isDirectory: true)
        let shareBundle = try XCTUnwrap(Bundle(url: shareAppexURL), "Missing embedded OpusShareExtension.appex")
        let shareManifestURL = try XCTUnwrap(
            shareBundle.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"),
            "OpusShareExtension.appex is missing bundled PrivacyInfo.xcprivacy"
        )
        try Self.assertValidPrivacyManifest(at: shareManifestURL, expectsSystemBootTime: false)
    }

    private static func assertValidPrivacyManifest(at url: URL, expectsSystemBootTime: Bool) throws {
        let data = try Data(contentsOf: url)
        let raw = try PropertyListSerialization.propertyList(from: data, options: [], format: nil)
        let dict = try XCTUnwrap(raw as? [String: Any])
        XCTAssertEqual(dict["NSPrivacyTracking"] as? Bool, false)
        XCTAssertEqual((dict["NSPrivacyTrackingDomains"] as? [String]) ?? ["unexpected"], [])
        XCTAssertEqual((dict["NSPrivacyCollectedDataTypes"] as? [[String: Any]])?.count, 0)

        let apiTypes = try XCTUnwrap(dict["NSPrivacyAccessedAPITypes"] as? [[String: Any]])
        var byType: [String: Set<String>] = [:]
        for entry in apiTypes {
            let category = try XCTUnwrap(entry["NSPrivacyAccessedAPIType"] as? String)
            let reasons = Set((entry["NSPrivacyAccessedAPITypeReasons"] as? [String]) ?? [])
            byType[category] = reasons
        }
        XCTAssertEqual(byType["NSPrivacyAccessedAPICategoryFileTimestamp"], Set(["C617.1", "3B52.1"]))
        if expectsSystemBootTime {
            XCTAssertEqual(apiTypes.count, 2)
            XCTAssertEqual(byType["NSPrivacyAccessedAPICategorySystemBootTime"], Set(["35F9.1"]))
        } else {
            XCTAssertEqual(apiTypes.count, 1)
            XCTAssertNil(byType["NSPrivacyAccessedAPICategorySystemBootTime"])
        }
    }

    func testInfoPlistUsageStringsEncryptionOrientationsAndBackgroundModes() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)

        XCTAssertEqual(info["ITSAppUsesNonExemptEncryption"] as? Bool, false)
        XCTAssertEqual(info["UIRequiresFullScreen"] as? Bool, false)
        XCTAssertEqual(info["LSSupportsOpeningDocumentsInPlace"] as? Bool, true)

        let sceneManifest = try XCTUnwrap(info["UIApplicationSceneManifest"] as? [String: Any])
        XCTAssertEqual(sceneManifest["UIApplicationSupportsMultipleScenes"] as? Bool, true)

        let launchScreen = try XCTUnwrap(info["UILaunchScreen"] as? [String: Any])
        XCTAssertNil(launchScreen["UIColorName"], "UILaunchScreen must not reference an empty color asset")
        XCTAssertNil(launchScreen["UIImageName"], "UILaunchScreen must not reference an empty image asset")

        let photosUsage = try XCTUnwrap(info["NSPhotoLibraryUsageDescription"] as? String)
        let docsUsage = try XCTUnwrap(info["NSDocumentsFolderUsageDescription"] as? String)
        XCTAssertTrue(photosUsage.localizedCaseInsensitiveContains("video"))
        for usage in [photosUsage, docsUsage] {
            XCTAssertFalse(usage.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            XCTAssertFalse(usage.contains(";"), "Usage description must not contain semicolons")
        }
        XCTAssertNil(info["NSCameraUsageDescription"], "Camera is unused and must not be declared")
        XCTAssertNil(info["NSMicrophoneUsageDescription"], "Microphone is unused and must not be declared")

        let bgModes = try XCTUnwrap(info["UIBackgroundModes"] as? [String])
        XCTAssertEqual(bgModes, ["processing"])

        let permittedBG = try XCTUnwrap(info["BGTaskSchedulerPermittedIdentifiers"] as? [String])
        XCTAssertEqual(permittedBG, [OpusBackgroundCoordinator.continuedTaskIdentifier])

        let phoneOrientations = Set((info["UISupportedInterfaceOrientations"] as? [String]) ?? [])
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationPortrait"))
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationLandscapeLeft"))
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationLandscapeRight"))

        // infoDictionary folds device-suffixed keys away on an iPhone, so the iPad list is read from the bundled plist itself.
        let plistURL = try XCTUnwrap(Bundle.main.url(forResource: "Info", withExtension: "plist"))
        let rawInfo = try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: plistURL), format: nil) as? [String: Any])
        let ipadOrientations = Set((rawInfo["UISupportedInterfaceOrientations~ipad"] as? [String]) ?? [])
        XCTAssertEqual(ipadOrientations, Set([
            "UIInterfaceOrientationPortrait",
            "UIInterfaceOrientationPortraitUpsideDown",
            "UIInterfaceOrientationLandscapeLeft",
            "UIInterfaceOrientationLandscapeRight",
        ]))

        let docTypes = try XCTUnwrap(info["CFBundleDocumentTypes"] as? [[String: Any]])
        XCTAssertGreaterThanOrEqual(docTypes.count, 2)
        for doc in docTypes {
            XCTAssertEqual(doc["CFBundleTypeRole"] as? String, "Viewer")
            XCTAssertEqual(doc["LSHandlerRank"] as? String, "Alternate")
        }
        let importedTypes = try XCTUnwrap(info["UTImportedTypeDeclarations"] as? [[String: Any]])
        let importedIds = Set(importedTypes.compactMap { $0["UTTypeIdentifier"] as? String })
        XCTAssertTrue(importedIds.contains("org.xiph.opus"))
        XCTAssertTrue(importedIds.contains("org.matroska.mkv"))
        XCTAssertTrue(importedIds.contains("org.webmproject.webm"))
    }

    func testSchemePageURLNeverForceUnwrapsAndMissingBundledResourcesThrowCleanly() throws {
        let pageURL = OpusSchemeHandler.buildSchemePageURL()
        XCTAssertEqual(pageURL.scheme, OpusSchemeHandler.urlScheme)
        XCTAssertEqual(pageURL.host, OpusSchemeHandler.host)
        XCTAssertNil(pageURL.port)
        XCTAssertEqual(pageURL.path, "/Opus.html")
        XCTAssertEqual(pageURL.absoluteString, "opus-app://localhost/Opus.html")

        let incompleteBundle = try Self.makeTempDirectory("IncompleteWebBundle")
        defer { try? FileManager.default.removeItem(at: incompleteBundle) }

        let htmlBytes = Data("<!doctype html><html></html>".utf8)
        try htmlBytes.write(to: incompleteBundle.appendingPathComponent("Opus.html"))
        let mplBytes = Data("Mozilla Public License Version 2.0".utf8)
        try mplBytes.write(to: incompleteBundle.appendingPathComponent("MPL-2.0.txt"))

        // Omit THIRD_PARTY_NOTICES.txt to verify missing bundled resource detection on launch
        let manifestJSON: [String: Any] = [
            "app": "opus-converter",
            "bundleId": "app.opusconverter",
            "version": "1.6.5",
            "marketingVersion": "1.6.5",
            "buildNumber": 1006005,
            "mediabunnyVersion": "1.66.5",
            "mediabunnyLicense": "MPL-2.0",
            "html": [
                "file": "Opus.html",
                "bytes": htmlBytes.count,
                "sha256": Self.sha256Hex(htmlBytes),
            ],
            "notices": [
                [
                    "file": "MPL-2.0.txt",
                    "bytes": mplBytes.count,
                    "sha256": Self.sha256Hex(mplBytes),
                ],
            ],
        ]
        let manifestData = try JSONSerialization.data(withJSONObject: manifestJSON)
        try manifestData.write(to: incompleteBundle.appendingPathComponent("manifest.json"))

        XCTAssertThrowsError(try OpusSchemeHandler(bundleDirectory: incompleteBundle)) { error in
            let nsErr = error as NSError
            XCTAssertEqual(nsErr.domain, OpusSchemeHandler.errorDomain)
            XCTAssertEqual(nsErr.code, 6)
        }
    }

    func testContainerConfinementBlocksExtensionFallbackAndDotTraversalFileNames() throws {
        // An extension process without a resolved App Group container must refuse to write outside its container
        XCTAssertThrowsError(
            try OpusSharedContainer.resolveWritableRootDirectory(
                overrideRoot: nil,
                isExtensionProcess: true,
                groupContainerProvider: { _ in nil }
            )
        ) { error in
            XCTAssertEqual(error as? OpusSharedContainerError, .containerUnavailable)
        }

        for dotInput in [".", "..", "...", " .. ", "../escape.opus", "..\\escape.opus", "\0\n"] {
            let safe = OpusSharedContainer.sanitizeFileName(dotInput)
            XCTAssertFalse(safe.isEmpty)
            XCTAssertNotEqual(safe, ".")
            XCTAssertNotEqual(safe, "..")
            XCTAssertFalse(safe.contains("/"))
            XCTAssertFalse(safe.contains("\\"))
        }

        let store = OpusFileStore()
        defer { store.releaseAll() }
        let payload = Self.patternBytes(count: 512, multiplier: 19)
        let started = try store.beginOutput(name: "..", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try store.writeOutputChunk(token: started.token, offset: 0, data: payload)
        _ = try store.sealOutput(token: started.token, expectedSize: Int64(payload.count))
        let namedExport = try store.prepareNamedExportURL(token: started.token, preferredName: "..")
        XCTAssertEqual(namedExport.lastPathComponent, "media")
        XCTAssertEqual(try Data(contentsOf: namedExport), payload)
    }

    func testExternalPurchaseLinksAndCheckoutControlsAreBlockedUnderGuideline311() throws {
        XCTAssertTrue(OpusSessionController.isAllowedWebNavigationURL(URL(string: "opus-app://localhost/Opus.html")))
        XCTAssertTrue(OpusSessionController.isAllowedWebNavigationURL(URL(string: "blob:opus-app://localhost/worker")))
        XCTAssertTrue(OpusSessionController.isAllowedWebNavigationURL(URL(string: "about:blank")))

        for blocked in [
            "https://rapier.website/buy",
            "https://checkout.stripe.com/pay/cs_live_123",
            "https://play.google.com/store/apps/details?id=app.opusconverter",
            "http://127.0.0.1:47191/Opus.html",
            "opus-app://otherhost/Opus.html",
            "opus-app://localhost:47191/Opus.html",
            "itms-apps://itunes.apple.com/app/id123",
            "mailto:support@example.com",
        ] {
            XCTAssertFalse(
                OpusSessionController.isAllowedWebNavigationURL(URL(string: blocked)),
                "External URL must be blocked: \(blocked)"
            )
        }

        XCTAssertEqual(OpusPricingSwitch.shared.currentMode, .allFormatsFree)

        let rawRegistry = ControlRegistry(
            version: 1,
            app: "opus-converter",
            hash: "oc1-0000000000000000",
            pricing: ControlPricingState(mode: "opusOnly", allFormatsFree: false, notice: "Buy Pro at https://rapier.website"),
            groups: [ControlGroup(id: "output", label: "Output", symbol: nil)],
            controls: [
                ControlDescriptor(
                    id: "format", kind: .choice, group: "output", label: "Format", symbol: nil,
                    options: "formats", min: nil, max: nil, step: nil, unit: nil, metaKey: nil,
                    inputKind: nil, default: .string("opus"), destructive: false, enabled: true, locked: false
                ),
                ControlDescriptor(
                    id: "billing.purchase", kind: .action, group: "output", label: "Unlock Pro", symbol: nil,
                    options: nil, min: nil, max: nil, step: nil, unit: nil, metaKey: nil,
                    inputKind: nil, default: nil, destructive: false, enabled: true, locked: false
                ),
            ],
            options: [:]
        )

        let store = ControlStore()
        store.applyRegistry(rawRegistry)
        XCTAssertNotNil(store.control("format"))
        XCTAssertNil(store.control("billing.purchase"), "External purchase controls must be stripped on iOS")
        XCTAssertEqual(store.registry?.pricing?.notice, "", "External purchase links must never surface in pricing notices")
    }

    // MARK: - Share extension delivery, closed-app survival, and unsupported files

    func testSharedFileReachesMainAppExactlyOnceAcrossDuplicateLifecycleCallbacks() throws {
        let inboxRoot = try Self.makeTempDirectory("ShareExactlyOnceInbox")
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("ShareOnceWebBundle")
        defer {
            try? FileManager.default.removeItem(at: inboxRoot)
            try? FileManager.default.removeItem(at: bundleRoot)
        }

        let wavBytes = Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000)
        let stagedItem = try Self.stageSample(named: "VoiceNote.m4a", bytes: wavBytes, root: inboxRoot)
        let manifest = try OpusSharedContainer.writeBatchManifest(items: [stagedItem], ignoredCount: 0, overrideRoot: inboxRoot)

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            sharedInboxRootOverride: inboxRoot,
            loadEngineImmediately: false
        )
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        // Simulate willConnectTo + openURLContexts(?batch=...) + sceneDidBecomeActive firing before and after page.ready
        session.consumePendingSharedBatches()
        session.consumePendingSharedBatches(batchId: manifest.batchId)
        XCTAssertEqual(session.importedSharedItemIds.count, 0, "Shared file must wait until engine page is ready")

        session.controlStore.markPageReady()
        session.bridge.onPageReady?()
        session.consumePendingSharedBatches(batchId: manifest.batchId)
        session.consumePendingSharedBatches()

        XCTAssertEqual(session.importedSharedItemIds, [stagedItem.id], "Shared file must reach the main app exactly once")
        XCTAssertFalse(FileManager.default.fileExists(atPath: Self.manifestURL(manifest, root: inboxRoot).path))
    }

    func testSharedFileSurvivesAppClosedBeforeOpeningAndArrivesOnNextLaunch() throws {
        let inboxRoot = try Self.makeTempDirectory("ShareClosedBeforeOpenInbox")
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("ShareSurviveWebBundle")
        defer {
            try? FileManager.default.removeItem(at: inboxRoot)
            try? FileManager.default.removeItem(at: bundleRoot)
        }

        let wavBytes = Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000)
        let stagedItem = try Self.stageSample(named: "Interview.wav", bytes: wavBytes, root: inboxRoot)
        let manifest = try OpusSharedContainer.writeBatchManifest(items: [stagedItem], ignoredCount: 0, overrideRoot: inboxRoot)
        let stagedFileURL = inboxRoot.appendingPathComponent(stagedItem.relativePath)

        // First launch starts while app is closed/cold, then closes before Opus.html ever becomes ready
        do {
            let abortedSession = try OpusSessionController(
                bundleDirectory: bundleRoot,
                nativeMode: true,
                sharedInboxRootOverride: inboxRoot,
                loadEngineImmediately: false
            )
            abortedSession.consumePendingSharedBatches(batchId: manifest.batchId)
            abortedSession.consumePendingSharedBatches()
            abortedSession.schemeHandler.stop()
            abortedSession.fileStore.releaseAll()
        }

        // Both the batch manifest and the staged media bytes must still exist untouched in SharedInbox
        XCTAssertTrue(FileManager.default.fileExists(atPath: Self.manifestURL(manifest, root: inboxRoot).path))
        XCTAssertEqual(try Data(contentsOf: stagedFileURL), wavBytes)

        // Second launch opens completely and receives the preserved file once
        let secondSession = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            sharedInboxRootOverride: inboxRoot,
            loadEngineImmediately: false
        )
        defer {
            secondSession.schemeHandler.stop()
            secondSession.fileStore.releaseAll()
        }

        secondSession.consumePendingSharedBatches()
        secondSession.controlStore.markPageReady()
        secondSession.bridge.onPageReady?()

        XCTAssertEqual(secondSession.importedSharedItemIds, [stagedItem.id])
        XCTAssertFalse(FileManager.default.fileExists(atPath: Self.manifestURL(manifest, root: inboxRoot).path))
    }

    func testUnsupportedFilesAreRejectedPlainlyInShareExtensionAndMainApp() throws {
        // 1. Pre-stage attachment classifier rejects PDFs, photos, archives, and plain text while accepting audio & video
        let pdfDisposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.pdf.identifier, UTType.data.identifier],
            suggestedName: "Invoice.pdf"
        )
        XCTAssertEqual(pdfDisposition, .unsupported(fileName: "Invoice.pdf"))

        let imageDisposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.jpeg.identifier, UTType.data.identifier],
            suggestedName: "Sunset.jpg"
        )
        XCTAssertEqual(imageDisposition, .unsupported(fileName: "Sunset.jpg"))

        let audioDisposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.mp3.identifier],
            suggestedName: "Song.mp3"
        )
        XCTAssertEqual(audioDisposition, .supported(typeIdentifier: UTType.mp3.identifier))

        let opusDataDisposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.data.identifier],
            suggestedName: "Podcast.opus"
        )
        XCTAssertEqual(opusDataDisposition, .supported(typeIdentifier: UTType.data.identifier))

        // 2. Staging an unsupported file directly throws unsupportedFile with a plain, semicolon-free explanation
        let tempDir = try Self.makeTempDirectory("UnsupportedShare")
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("UnsupportedBundle")
        defer {
            try? FileManager.default.removeItem(at: tempDir)
            try? FileManager.default.removeItem(at: bundleRoot)
        }

        let pdfURL = tempDir.appendingPathComponent("Contract.pdf")
        try Data("%PDF-1.7 sample".utf8).write(to: pdfURL)

        XCTAssertThrowsError(
            try OpusSharedContainer.stageFileStreaming(from: pdfURL, preferredName: "Contract.pdf", overrideRoot: tempDir)
        ) { error in
            let containerErr = error as? OpusSharedContainerError
            XCTAssertEqual(containerErr, .unsupportedFile("Contract.pdf"))
            let plain = error.localizedDescription
            XCTAssertTrue(plain.contains("Contract.pdf"))
            XCTAssertTrue(plain.contains("audio"))
            XCTAssertFalse(plain.contains(";"))
        }

        // 3. Main app session surfaces the same plain message in ControlStore if handed an unsupported file URL
        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            sharedInboxRootOverride: tempDir,
            loadEngineImmediately: false
        )
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        XCTAssertThrowsError(try session.importExternalFileURL(pdfURL, securityScoped: false))
        let bannerText = try XCTUnwrap(session.controlStore.effectiveStatusText)
        XCTAssertTrue(bannerText.contains("Contract.pdf"))
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)
        XCTAssertFalse(bannerText.contains(";"))
    }

    // MARK: - Audio sessions: music preservation and mid-convert phone call / route change recovery

    func testAudioSessionPreservesUserMusicWhileConvertingUnlessExclusiveFallbackIsRequired() {
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)

        XCTAssertTrue(audio.configureNonInterruptingSession())
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])
        XCTAssertEqual(backend.activeCalls.count, 0, "Launch configuration must not interrupt background music")

        audio.beginConversion(fileName: "Podcast.wav")
        XCTAssertTrue(audio.isConverting)
        XCTAssertFalse(audio.didTakeExclusiveAudioSession)
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])
        XCTAssertTrue(backend.isOtherAudioPlaying, "User music continues playing during conversion")

        // Own category changes must never cancel the active conversion
        center.post(
            name: AVAudioSession.routeChangeNotification,
            object: nil,
            userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.categoryChange.rawValue]
        )
        XCTAssertTrue(audio.isConverting)
        XCTAssertNil(audio.consumePendingDisruption())

        audio.finishConversion()
        XCTAssertFalse(audio.isConverting)

        // When ambient mixing is rejected by exclusive hardware ("unless it must"), fallback activates playback and notifies others when done
        backend.refuseAmbientMix = true
        audio.beginConversion(fileName: "ExclusiveRoute.wav")
        XCTAssertTrue(audio.didTakeExclusiveAudioSession)
        XCTAssertEqual(backend.lastCategory, .playback)
        XCTAssertEqual(backend.activeCalls.last?.active, true)

        audio.finishConversion()
        XCTAssertFalse(audio.didTakeExclusiveAudioSession)
        XCTAssertEqual(backend.activeCalls.last?.active, false)
        XCTAssertEqual(backend.activeCalls.last?.options, [.notifyOthersOnDeactivation])
    }

    func testPhoneCallAndRouteChangeMidConvertFailActiveFileCleanlyAndKeepTheRest() async throws {
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("AudioDisruptionBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            audioSessionCoordinator: audio,
            loadEngineImmediately: false
        )
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        // Keep an imported source file, a queued import, and an already-completed sealed output
        let sourceURL = FileManager.default.temporaryDirectory.appendingPathComponent("keep-src-\(UUID().uuidString).wav")
        let queuedURL = FileManager.default.temporaryDirectory.appendingPathComponent("keep-next-\(UUID().uuidString).m4a")
        let wavBytes = Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000)
        try wavBytes.write(to: sourceURL)
        try wavBytes.write(to: queuedURL)
        defer {
            try? FileManager.default.removeItem(at: sourceURL)
            try? FileManager.default.removeItem(at: queuedURL)
        }

        try session.importExternalFileURL(sourceURL, preferredName: "First.wav", securityScoped: false)
        try session.importExternalFileURL(queuedURL, preferredName: "QueuedSecond.m4a", securityScoped: false)
        XCTAssertEqual(session.fileStore.activeImportCount, 2)
        XCTAssertEqual(session.bridge.queuedImportCount, 2)

        let completedBytes = Data("OggS-completed-first-output".utf8)
        let completedOut = try session.fileStore.beginOutput(name: "Completed.opus", mime: "audio/ogg", origin: session.schemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: completedOut.token, offset: 0, data: completedBytes)
        _ = try session.fileStore.sealOutput(token: completedOut.token, expectedSize: Int64(completedBytes.count))
        XCTAssertEqual(session.fileStore.sealedOutputCount, 1)

        // Start an unsealed in-flight output for the active conversion, then simulate a mid-convert phone call
        let inFlightOut = try session.fileStore.beginOutput(name: "InFlight.opus", mime: "audio/ogg", origin: session.schemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: inFlightOut.token, offset: 0, data: Data([1, 2, 3, 4]))
        audio.beginConversion(fileName: "InFlight.wav")

        center.post(
            name: AVAudioSession.interruptionNotification,
            object: nil,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )

        XCTAssertFalse(audio.isConverting)
        XCTAssertThrowsError(try session.fileStore.writeOutputChunk(token: inFlightOut.token, offset: 4, data: Data([5]))) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .unknownToken)
        }
        // Sealed output, active imports, and queued files are all preserved
        XCTAssertEqual(session.fileStore.sealedOutputCount, 1)
        XCTAssertEqual(try session.fileStore.sealedOutputData(token: completedOut.token).data, completedBytes)
        XCTAssertEqual(session.fileStore.activeImportCount, 2)
        XCTAssertEqual(session.bridge.queuedImportCount, 2)
        let callBanner = try XCTUnwrap(session.controlStore.effectiveStatusText)
        XCTAssertTrue(callBanner.contains("InFlight.wav"))
        XCTAssertTrue(callBanner.contains("phone call"))
        XCTAssertFalse(callBanner.contains(";"))
        _ = audio.consumePendingDisruption()

        // Verify batch conversion where file #2 hits a mid-convert headphone unplug route change:
        // file #1 and file #3 succeed cleanly while only file #2 fails cleanly.
        let batchItems = [
            OpusBatchConversionItem(data: wavBytes, filename: "Track1.wav"),
            OpusBatchConversionItem(data: wavBytes, filename: "Track2.wav"),
            OpusBatchConversionItem(data: wavBytes, filename: "Track3.wav"),
        ]
        let batchResults = await session.runBatchConversions(items: batchItems, format: "opus") { item in
            if item.filename == "Track2.wav" {
                center.post(
                    name: AVAudioSession.routeChangeNotification,
                    object: nil,
                    userInfo: [AVAudioSessionRouteChangeReasonKey: AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue]
                )
            }
            let outName = item.filename.replacingOccurrences(of: ".wav", with: ".opus")
            return (Data("OggS-converted".utf8), outName, .audio)
        }

        XCTAssertEqual(batchResults.count, 3)
        XCTAssertEqual(batchResults[0], .succeeded(filename: "Track1.wav", outputName: "Track1.opus", outputBytes: 14))
        if case .failed(let failedName, let message) = batchResults[1] {
            XCTAssertEqual(failedName, "Track2.wav")
            XCTAssertTrue(message.contains("Track2.wav"))
            XCTAssertTrue(message.contains("route"))
            XCTAssertFalse(message.contains(";"))
        } else {
            XCTFail("Expected Track2.wav to fail cleanly on mid-convert route change")
        }
        XCTAssertEqual(batchResults[2], .succeeded(filename: "Track3.wav", outputName: "Track3.opus", outputBytes: 14))
    }

    private static func makeMinimalVerifiedWebBundle(_ label: String) throws -> URL {
        let dir = try makeTempDirectory(label)
        let htmlBytes = Data("<!doctype html><html><head><meta charset=\"utf-8\"></head><body></body></html>".utf8)
        let mplBytes = Data("Mozilla Public License Version 2.0\n".utf8)
        let noticesBytes = Data("Third-party open source notices\n".utf8)
        try htmlBytes.write(to: dir.appendingPathComponent("Opus.html"))
        try mplBytes.write(to: dir.appendingPathComponent("MPL-2.0.txt"))
        try noticesBytes.write(to: dir.appendingPathComponent("THIRD_PARTY_NOTICES.txt"))
        let manifestObj: [String: Any] = [
            "app": "opus-converter",
            "bundleId": "app.opusconverter",
            "version": "1.6.5",
            "marketingVersion": "1.6.5",
            "buildNumber": 1006005,
            "mediabunnyVersion": "1.66.5",
            "mediabunnyLicense": "MPL-2.0",
            "html": [
                "file": "Opus.html",
                "bytes": htmlBytes.count,
                "sha256": sha256Hex(htmlBytes),
            ],
            "notices": [
                [
                    "file": "MPL-2.0.txt",
                    "bytes": mplBytes.count,
                    "sha256": sha256Hex(mplBytes),
                ],
                [
                    "file": "THIRD_PARTY_NOTICES.txt",
                    "bytes": noticesBytes.count,
                    "sha256": sha256Hex(noticesBytes),
                ],
            ],
        ]
        let manifestData = try JSONSerialization.data(withJSONObject: manifestObj)
        try manifestData.write(to: dir.appendingPathComponent("manifest.json"))
        return dir
    }

    private static func makeTempDirectory(_ label: String) throws -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("\(label)-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private static func patternBytes(count: Int, multiplier: Int) -> Data {
        var bytes = Data(count: count)
        for index in 0..<count {
            bytes[index] = UInt8(truncatingIfNeeded: index &* multiplier)
        }
        return bytes
    }

    private static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    private static func stagedItemId() -> String {
        UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
    }

    private static func inboxItem(id: String, relativePath: String, byteCount: Int64) -> OpusSharedInboxItem {
        OpusSharedInboxItem(
            id: id,
            relativePath: relativePath,
            originalName: "Neighbor.wav",
            mimeType: "audio/wav",
            byteCount: byteCount,
            createdAt: 0
        )
    }

    private static func stageSample(named name: String, bytes: Data, root: URL) throws -> OpusSharedInboxItem {
        let source = FileManager.default.temporaryDirectory.appendingPathComponent("source-\(UUID().uuidString)-\(name)")
        try bytes.write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        return try OpusSharedContainer.stageFileStreaming(from: source, preferredName: name, mimeType: "audio/wav", overrideRoot: root)
    }

    private static func writeNeighbor(in dir: URL) throws -> (url: URL, bytes: Data) {
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let url = dir.appendingPathComponent("Neighbor.wav")
        let bytes = patternBytes(count: 2_048, multiplier: 17)
        try bytes.write(to: url)
        return (url, bytes)
    }

    private static func manifestURL(_ manifest: OpusSharedBatchManifest, root: URL) -> URL {
        root.appendingPathComponent("Batches", isDirectory: true).appendingPathComponent("\(manifest.batchId).json")
    }

    private static func makeSineWav(durationSeconds: Double, sampleRate: Int) -> Data {
        let frameCount = max(1, Int(durationSeconds * Double(sampleRate)))
        let dataBytes = frameCount * 2
        var out = Data()
        out.append(Data("RIFF".utf8))
        out.append(uint32LE(UInt32(36 + dataBytes)))
        out.append(Data("WAVEfmt ".utf8))
        out.append(uint32LE(16))
        out.append(uint16LE(1))
        out.append(uint16LE(1))
        out.append(uint32LE(UInt32(sampleRate)))
        out.append(uint32LE(UInt32(sampleRate * 2)))
        out.append(uint16LE(2))
        out.append(uint16LE(16))
        out.append(Data("data".utf8))
        out.append(uint32LE(UInt32(dataBytes)))

        for i in 0..<frameCount {
            let angle = 2.0 * Double.pi * 440.0 * Double(i) / Double(sampleRate)
            let sample = Int16((sin(angle) * 12_000.0).rounded())
            out.append(uint16LE(UInt16(bitPattern: sample)))
        }
        return out
    }

    private static func uint16LE(_ value: UInt16) -> Data {
        var le = value.littleEndian
        return Data(bytes: &le, count: 2)
    }

    private static func uint32LE(_ value: UInt32) -> Data {
        var le = value.littleEndian
        return Data(bytes: &le, count: 4)
    }

    func testFileSizeFormatterAndArtworkPayloadPreservation() throws {
        XCTAssertEqual(OpusFormat.fileSize(512), "512 B")
        XCTAssertEqual(OpusFormat.fileSize(1_536), "1.50 KB")
        XCTAssertEqual(OpusFormat.fileSize(2 * 1024 * 1024), "2.00 MB")

        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("artwork-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let jpegBytes = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46])
        let jpegURL = tempDir.appendingPathComponent("cover.jpg")
        try jpegBytes.write(to: jpegURL)
        let jpegPayload = try XCTUnwrap(OpusSessionController.prepareArtworkPayload(from: jpegURL))
        XCTAssertEqual(jpegPayload.data, jpegBytes)
        XCTAssertEqual(jpegPayload.mimeType, "image/jpeg")

        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8))
        let image = renderer.image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }
        if let tiffData = image.pngData() {
            let pngURL = tempDir.appendingPathComponent("cover.png")
            try tiffData.write(to: pngURL)
            let pngPayload = try XCTUnwrap(OpusSessionController.prepareArtworkPayload(from: pngURL))
            XCTAssertEqual(pngPayload.data, tiffData)
            XCTAssertEqual(pngPayload.mimeType, "image/png")
        }
    }

    func testPreviewAudioSessionPredicateAndOutputFooterNonBreakingParts() {
        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.play", value: .bool(true)))
        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.play", value: nil))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.play", value: .bool(false)))

        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.scan", value: .string("down:1")))
        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.scan", value: .string("step:1")))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.scan", value: .string("cancel:1")))

        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.nudge", value: .string("end:-1")))
        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.nudgeHold", value: .string("up:end:-1")))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.nudgeHold", value: .string("cancel:end:-1")))

        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.end", value: .number(23.0)))
        XCTAssertTrue(OpusBridge.mayStartPreviewAudio(id: "trim.end", value: .string("dragEnd:23.0")))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.end", value: .string("dragMove:23.0")))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.end", value: .string("dragCancel")))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "trim.position", value: .string("dragMove:10.0")))
        XCTAssertFalse(OpusBridge.mayStartPreviewAudio(id: "format", value: .string("mp3")))

        let wrapped = OpusOutputSection.keepingPartsWhole("4.39 MB · WAV · 96 kb/s · stereo · ≈ 288 KB output")
        XCTAssertEqual(wrapped, "4.39\u{00A0}MB · WAV · 96\u{00A0}kb/s · stereo · ≈\u{00A0}288\u{00A0}KB\u{00A0}output")
        XCTAssertEqual(OpusOutputSection.keepingPartsWhole("Single part note"), "Single part note")
    }

    func testControlStoreAcceptsFreshRevisionAfterPageReloadAndDropsOutOfOrderSnapshots() {
        func makeSnapshot(revision: Int, phase: String, statusText: String, statusKind: String) -> ControlStateSnapshot {
            ControlStateSnapshot(
                revision: revision,
                values: [:],
                phase: phase,
                busy: false,
                dirty: false,
                canUndo: false,
                canRedo: false,
                canConvert: false,
                canSave: false,
                canShare: false,
                progress: 0,
                progressText: "",
                statusText: statusText,
                statusKind: statusKind,
                configSummary: "",
                fixedSummary: "",
                trimmedSummary: "",
                outputSummary: "",
                trimStatus: "",
                artworkStatus: "",
                formatStatus: "",
                saveStatus: "",
                hasQueuedFile: false,
                scanDirection: 0,
                artworkDataUrl: "",
                pro: ControlProState(unlocked: true, pending: false),
                pricing: .defaultFree,
                background: .idle,
                document: .empty
            )
        }

        let store = ControlStore()
        store.applyState(makeSnapshot(revision: 3, phase: "error", statusText: "Read failed", statusKind: "error"))
        XCTAssertEqual(store.state.phase, "error")

        // Normal operation drops stale lower-revision snapshots
        store.applyState(makeSnapshot(revision: 1, phase: "empty", statusText: "", statusKind: ""))
        XCTAssertEqual(store.state.phase, "error")

        // After the page reloads or restarts, revision 1 from the fresh page must be accepted
        store.markPageNotReady()
        store.applyState(makeSnapshot(revision: 1, phase: "empty", statusText: "", statusKind: ""))
        XCTAssertEqual(store.state.phase, "empty")
        XCTAssertFalse(store.effectiveStatusIsError)

        // Monotonic ordering resumes after the fresh snapshot
        store.applyState(makeSnapshot(revision: 2, phase: "ready", statusText: "", statusKind: ""))
        store.applyState(makeSnapshot(revision: 1, phase: "empty", statusText: "", statusKind: ""))
        XCTAssertEqual(store.state.phase, "ready")
    }

    func testSchemeHandlerSupportsSequentialAndStoppedRangeReadsAndChunkPosts() async throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        defer {
            handler.stop()
            store.releaseAll()
        }

        let tempInput = FileManager.default.temporaryDirectory.appendingPathComponent("scheme-src-\(UUID().uuidString).wav")
        let payload = Self.patternBytes(count: 8_192, multiplier: 19)
        try payload.write(to: tempInput)
        defer { try? FileManager.default.removeItem(at: tempInput) }

        let imported = try store.registerImport(url: tempInput, preferredName: "Clip.wav", mimeType: "audio/wav", origin: handler.origin)
        let started = try store.beginOutput(name: "Clip.opus", mime: "audio/ogg", origin: handler.origin)

        let url1 = try XCTUnwrap(URL(string: "\(imported.nativeUrl)?start=0&end=2048"))
        let (body1, resp1) = try await performSchemeGet(handler, url: url1)
        XCTAssertEqual(resp1.statusCode, 200)
        XCTAssertEqual(body1, payload.subdata(in: 0..<2048))

        let url2 = try XCTUnwrap(URL(string: "\(imported.nativeUrl)?start=2048&end=4096"))
        let (body2, resp2) = try await performSchemeGet(handler, url: url2)
        XCTAssertEqual(resp2.statusCode, 200)
        XCTAssertEqual(body2, payload.subdata(in: 2048..<4096))

        // Verify stopTask suppresses completion callbacks on stopped tasks
        let stoppedTask = MockOpusURLSchemeTask(request: URLRequest(url: url1))
        handler.startTask(stoppedTask)
        handler.stopTask(stoppedTask)
        try await Task.sleep(nanoseconds: 50_000_000)
        XCTAssertFalse(stoppedTask.isFinished, "Stopped WKURLSchemeTask must never receive didReceive or didFinish")

        let chunkA = Data("OggS".utf8) + Self.patternBytes(count: 1020, multiplier: 5)
        let chunkB = Self.patternBytes(count: 1024, multiplier: 11)
        var post1 = URLRequest(url: try XCTUnwrap(URL(string: "\(started.writeUrl)?offset=0")))
        post1.httpMethod = "POST"
        post1.setValue(store.capabilityToken, forHTTPHeaderField: "X-Opus-Token")
        post1.httpBody = chunkA
        let (postBody1, postResp1) = try await performSchemeRequest(handler, request: post1)
        XCTAssertEqual(postResp1.statusCode, 200)
        XCTAssertEqual(String(data: postBody1, encoding: .utf8), "{\"offset\":1024}")

        var post2 = URLRequest(url: try XCTUnwrap(URL(string: "\(started.writeUrl)?offset=1024")))
        post2.httpMethod = "POST"
        post2.setValue(store.capabilityToken, forHTTPHeaderField: "X-Opus-Token")
        post2.httpBody = chunkB
        let (_, postResp2) = try await performSchemeRequest(handler, request: post2)
        XCTAssertEqual(postResp2.statusCode, 200)

        let sealed = try store.sealOutput(token: started.token, expectedSize: 2048)
        XCTAssertEqual(sealed.sha256, Self.sha256Hex(chunkA + chunkB))
    }

    func testWaveformExtractorMeasuresEnvelopeFromWavViaFileStore() throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }

        let sampleRate = 48_000
        let seconds = 3
        let frames = sampleRate * seconds
        let dataSize = frames * 2
        var wav = Data()
        wav.append(Data("RIFF".utf8))
        wav.append(Self.uint32LE(UInt32(36 + dataSize)))
        wav.append(Data("WAVEfmt ".utf8))
        wav.append(Self.uint32LE(16))
        wav.append(Self.uint16LE(1))
        wav.append(Self.uint16LE(1))
        wav.append(Self.uint32LE(UInt32(sampleRate)))
        wav.append(Self.uint32LE(UInt32(sampleRate * 2)))
        wav.append(Self.uint16LE(2))
        wav.append(Self.uint16LE(16))
        wav.append(Data("data".utf8))
        wav.append(Self.uint32LE(UInt32(dataSize)))

        for i in 0..<frames {
            let t = Double(i) / Double(sampleRate)
            // Quiet first second, loud middle second, quiet final second
            let gain: Double = (t >= 1.0 && t < 2.0) ? 0.9 : 0.08
            let sample = Int16((sin(2.0 * .pi * 440.0 * t) * gain * 30_000.0).rounded())
            wav.append(Self.uint16LE(UInt16(bitPattern: sample)))
        }

        let url = FileManager.default.temporaryDirectory.appendingPathComponent("wf-\(UUID().uuidString).wav")
        try wav.write(to: url, options: .atomic)
        defer { try? FileManager.default.removeItem(at: url) }

        let imported = try store.registerImport(url: url, preferredName: "Envelope.wav", mimeType: "audio/wav", origin: OpusSchemeHandler.origin)
        let peaks = try XCTUnwrap(OpusWaveformExtractor.extractWavPeaks(token: imported.token, fileStore: store, barCount: 36))
        XCTAssertEqual(peaks.count, 36)
        XCTAssertTrue(peaks.allSatisfy { $0 >= 0.08 && $0 <= 1.0 })

        let quietStartAvg = peaks[1..<10].reduce(0, +) / 9.0
        let loudMiddleAvg = peaks[14..<22].reduce(0, +) / 8.0
        let quietEndAvg = peaks[26..<35].reduce(0, +) / 9.0
        XCTAssertGreaterThan(loudMiddleAvg, quietStartAvg * 2.0, "Middle section should clearly outweigh quiet start")
        XCTAssertGreaterThan(loudMiddleAvg, quietEndAvg * 2.0, "Middle section should clearly outweigh quiet tail")
    }

    func testConciseOutputSummaryPickerTypesAndDetailsSummary() {
        XCTAssertEqual(
            OpusOutputSection.conciseOutputSummary(
                fixed: "48 kHz · Opus · VBR",
                config: "4.39 MB · WAV · 96 kb/s · stereo · ≈ 288 KB output",
                formatNote: ""
            ),
            "48 kHz · Opus · VBR · ≈ 288 KB"
        )
        XCTAssertEqual(
            OpusOutputSection.conciseOutputSummary(
                fixed: "48 kHz · Lossless",
                config: "4.39 MB · WAV · FLAC · lossless · stereo",
                formatNote: ""
            ),
            "48 kHz · Lossless"
        )
        XCTAssertEqual(
            OpusOutputSection.conciseOutputSummary(
                fixed: "48 kHz · Opus · VBR",
                config: "4.39 MB · WAV",
                formatNote: "Opus encoding is unavailable."
            ),
            "Opus encoding is unavailable."
        )

        let pickerTypes = OpusSharedContainer.pickerContentTypes
        XCTAssertTrue(pickerTypes.contains(.audio))
        XCTAssertTrue(pickerTypes.contains(.movie))
        XCTAssertGreaterThan(pickerTypes.count, 5)

        let store = ControlStore()
        let registry = ControlRegistry(
            version: 1,
            app: "opus-converter",
            hash: "oc1-details-test",
            pricing: .defaultFree,
            groups: [ControlGroup(id: "metadata", label: "Metadata", symbol: "tag")],
            controls: [
                ControlDescriptor(id: "meta.filename", kind: .text, group: "metadata", label: "File Name", symbol: nil, options: nil, min: nil, max: nil, step: nil, unit: nil, metaKey: "filename", inputKind: "filename", default: .string(""), destructive: false, enabled: true, locked: false),
                ControlDescriptor(id: "meta.title", kind: .text, group: "metadata", label: "Title", symbol: nil, options: nil, min: nil, max: nil, step: nil, unit: nil, metaKey: "title", inputKind: "line", default: .string(""), destructive: false, enabled: true, locked: false),
            ],
            options: [:]
        )
        store.applyRegistry(registry)
        XCTAssertEqual(OpusDetailsSummary.text(store), "None")
        XCTAssertFalse(store.hasEditableDetails)

        let artOnly = ControlStateSnapshot(
            revision: 1, values: [:], phase: "ready", busy: false, dirty: true,
            canUndo: false, canRedo: false, canConvert: true, canSave: false, canShare: false,
            progress: 0, progressText: "", statusText: "", statusKind: "",
            configSummary: "", fixedSummary: "", trimmedSummary: "", outputSummary: "",
            trimStatus: "", artworkStatus: "", formatStatus: "", saveStatus: "",
            hasQueuedFile: false, scanDirection: 0, scanRate: 0,
            artworkDataUrl: "data:image/png;base64,iVBORw0KGgo=",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree, background: .idle, document: .empty
        )
        store.applyState(artOnly)
        XCTAssertEqual(OpusDetailsSummary.text(store), "Artwork")
        XCTAssertTrue(store.hasEditableDetails)
    }

    func testPreviewAudioSessionReleasesBackToAmbientWhenStopped() throws {
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        let controls = ControlStore()
        let bridge = OpusBridge(schemeHandler: handler, fileStore: store, controlStore: controls, audioSessionCoordinator: audio)
        defer {
            handler.stop()
            store.releaseAll()
        }

        // Explicit play activates playback+mixWithOthers; explicit pause releases back to ambient+mixWithOthers
        bridge.updateAudioSessionForControlInvoke(id: "trim.play", value: .bool(true))
        XCTAssertEqual(backend.lastCategory, .playback)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])

        bridge.updateAudioSessionForControlInvoke(id: "trim.play", value: .bool(false))
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])

        // Audition triggered by trim edge nudge stays in playback while playing, then releases once playback ends
        bridge.updateAudioSessionForControlInvoke(id: "trim.end", value: .number(23.0))
        XCTAssertEqual(backend.lastCategory, .playback)

        let playingState = ControlStateSnapshot(
            revision: 1, values: ["trim.play": .bool(true)], phase: "ready", busy: false, dirty: true,
            canUndo: false, canRedo: false, canConvert: true, canSave: false, canShare: false,
            progress: 0, progressText: "", statusText: "", statusKind: "",
            configSummary: "", fixedSummary: "", trimmedSummary: "", outputSummary: "",
            trimStatus: "", artworkStatus: "", formatStatus: "", saveStatus: "",
            hasQueuedFile: false, scanDirection: 0, scanRate: 0, artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree, background: .idle, document: .empty
        )
        bridge.updateAudioSessionForState(playingState)
        XCTAssertEqual(backend.lastCategory, .playback)

        let endedState = ControlStateSnapshot(
            revision: 2, values: ["trim.play": .bool(false)], phase: "ready", busy: false, dirty: true,
            canUndo: false, canRedo: false, canConvert: true, canSave: false, canShare: false,
            progress: 0, progressText: "", statusText: "", statusKind: "",
            configSummary: "", fixedSummary: "", trimmedSummary: "", outputSummary: "",
            trimStatus: "", artworkStatus: "", formatStatus: "", saveStatus: "",
            hasQueuedFile: false, scanDirection: 0, scanRate: 0, artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree, background: .idle, document: .empty
        )
        bridge.updateAudioSessionForState(endedState)
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])
    }

    func testConvertAgainSucceedsFromDonePhaseWithUpdatedFormat() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        try await session.waitUntilEngineReady()
        let tempURL = FileManager.default.temporaryDirectory.appendingPathComponent("reconvert-\(UUID().uuidString).wav")
        try Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000).write(to: tempURL, options: .atomic)
        try session.importExternalFileURL(tempURL, preferredName: "Again.wav", securityScoped: false, deleteWhenReleased: true)

        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready")

        // First conversion: Opus
        _ = await session.controlStore.invoke("format", value: .string("opus"))
        let firstReply = await session.controlStore.invoke("convert")
        XCTAssertTrue(firstReply.ok, "First conversion failed to start: \(firstReply.reason ?? "nil")")
        for _ in 0..<800 {
            if session.controlStore.state.phase == "done" && !session.controlStore.state.busy { break }
            if session.controlStore.state.phase == "error" { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "done", "First conversion did not finish: \(session.controlStore.state.statusText ?? "")")
        let firstToken = try XCTUnwrap(session.controlStore.state.document.outputToken)
        XCTAssertEqual(session.controlStore.state.document.outputName, "Again.opus")
        XCTAssertFalse(session.controlStore.hasSettingsChangedSinceCompletion)

        // Change format while on Done screen and convert again without resetting the file
        let fmtReply = await session.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(fmtReply.ok)
        for _ in 0..<40 {
            if session.controlStore.hasSettingsChangedSinceCompletion { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertTrue(session.controlStore.hasSettingsChangedSinceCompletion)

        let secondReply = await session.controlStore.invoke("convert")
        XCTAssertTrue(secondReply.ok, "Convert Again from done phase failed to start: \(secondReply.reason ?? "nil")")
        for _ in 0..<800 {
            if session.controlStore.state.phase == "done" && !session.controlStore.state.busy
                && session.controlStore.state.document.outputToken != firstToken {
                break
            }
            if session.controlStore.state.phase == "error" { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "done", "Second conversion did not finish: \(session.controlStore.state.statusText ?? "")")
        XCTAssertEqual(session.controlStore.state.document.outputName, "Again.mp3")
        let secondToken = try XCTUnwrap(session.controlStore.state.document.outputToken)
        XCTAssertNotEqual(secondToken, firstToken)
        let mp3 = try session.fileStore.sealedOutputData(token: secondToken)
        XCTAssertGreaterThan(mp3.data.count, 128)
    }

    func testRapierTealHexAndAndroidQualityOptionsParity() async throws {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        XCTAssertTrue(OpusTheme.accentUI.getRed(&r, green: &g, blue: &b, alpha: &a))
        XCTAssertEqual(Int((r * 255).rounded()), 0x12)
        XCTAssertEqual(Int((g * 255).rounded()), 0xA5)
        XCTAssertEqual(Int((b * 255).rounded()), 0x94)
        XCTAssertEqual(a, 1.0, accuracy: 0.001)

        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        try await session.waitUntilEngineReady()
        let opusReg = try XCTUnwrap(session.controlStore.registry)
        let bitrateCtrl = try XCTUnwrap(opusReg.control(id: "bitrate"))
        let opusOptions = opusReg.options(for: bitrateCtrl)
        let speechOptions = opusOptions.filter(\.isSpeechCompression)
        let standardOptions = opusOptions.filter { !$0.isSpeechCompression }

        XCTAssertEqual(speechOptions.map(\.id), ["speech-32000", "speech-40000"])
        XCTAssertEqual(speechOptions.map(\.label), [
            "Speech 32 kb/s",
            "Speech 40 kb/s",
        ])
        XCTAssertEqual(standardOptions.map(\.id), [
            "16000", "24000", "32000", "40000", "48000", "56000", "64000",
            "80000", "96000", "128000", "160000", "192000", "256000",
        ])

        // Verify MP3 and AAC/M4A bitrate lists also match Android 1-to-1
        _ = await session.controlStore.invoke("format", value: .string("mp3"))
        for _ in 0..<40 {
            if session.controlStore.stringValue(for: "format") == "mp3",
               let ctrl = session.controlStore.control("bitrate"),
               session.controlStore.options(for: ctrl).count == 12 { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        let mp3Ctrl = try XCTUnwrap(session.controlStore.control("bitrate"))
        XCTAssertEqual(session.controlStore.options(for: mp3Ctrl).map(\.id), [
            "32000", "40000", "48000", "56000", "64000", "80000",
            "96000", "128000", "160000", "192000", "256000", "320000",
        ])

        _ = await session.controlStore.invoke("format", value: .string("m4a"))
        for _ in 0..<40 {
            if session.controlStore.stringValue(for: "format") == "m4a",
               let ctrl = session.controlStore.control("bitrate"),
               session.controlStore.options(for: ctrl).count == 8 { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        let m4aCtrl = try XCTUnwrap(session.controlStore.control("bitrate"))
        XCTAssertEqual(session.controlStore.options(for: m4aCtrl).map(\.id), [
            "32000", "48000", "64000", "96000", "128000", "160000", "192000", "256000",
        ])
    }

    func testThreeHourRecordingTimeoutBudgetAndRf64WaveformExtraction() throws {
        // Long-running conversions and system pickers get a 30-minute bridge budget instead of timing out at 120 seconds.
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "convert"), 30 * 60 * 1_000_000_000)
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "save"), 30 * 60 * 1_000_000_000)
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "input.open"), 30 * 60 * 1_000_000_000)
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "format"), 120 * 1_000_000_000)

        // RF64 WAV header with 0xFFFFFFFF data size (> 4 GB 3-hour recording marker) extracts peaks via sparse range reads.
        let store = OpusFileStore()
        defer { store.releaseAll() }
        var rf64 = Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000)
        rf64.replaceSubrange(0..<4, with: Data("RF64".utf8))
        let maxU32 = Data([0xFF, 0xFF, 0xFF, 0xFF])
        rf64.replaceSubrange(4..<8, with: maxU32)
        rf64.replaceSubrange(40..<44, with: maxU32)

        let tempURL = FileManager.default.temporaryDirectory.appendingPathComponent("rf64-\(UUID().uuidString).wav")
        try rf64.write(to: tempURL)
        defer { try? FileManager.default.removeItem(at: tempURL) }

        let imported = try store.registerImport(url: tempURL, origin: OpusSchemeHandler.origin)
        let peaks = try XCTUnwrap(OpusWaveformExtractor.extractWavPeaks(token: imported.token, fileStore: store, barCount: 72))
        XCTAssertEqual(peaks.count, 72)
        XCTAssertTrue(peaks.allSatisfy { $0.isFinite && $0 >= 0.08 && $0 <= 1.0 })
    }

    func testProtectedMusicLibraryFilesAreRejectedPlainlyBeforeInspectOrConvert() throws {
        // 1. Protected Apple Music / FairPlay UTI & extension classification
        XCTAssertEqual(
            OpusSharedContainer.classifyAttachment(
                registeredTypeIdentifiers: ["com.apple.protected-mpeg-4-audio", UTType.audio.identifier],
                suggestedName: "LibrarySong.m4p"
            ),
            .protected(fileName: "LibrarySong.m4p")
        )
        XCTAssertEqual(
            OpusSharedContainer.classifyAttachment(
                registeredTypeIdentifiers: [UTType.data.identifier],
                suggestedName: "OfflineTrack.movpkg"
            ),
            .protected(fileName: "OfflineTrack.movpkg")
        )

        // 2. Encrypted ISO BMFF ('enca' / 'M4P ') container with a normal .m4a extension is caught by header signature
        let tempDir = try Self.makeTempDirectory("ProtectedMediaTests")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        var drmM4A = Data()
        // ftyp box (16 bytes): size=16, 'ftyp', 'M4P ', 0
        drmM4A.append(contentsOf: [0, 0, 0, 16])
        drmM4A.append(contentsOf: "ftypM4P ".utf8)
        drmM4A.append(contentsOf: [0, 0, 0, 0])
        let disguisedURL = tempDir.appendingPathComponent("PurchasedTrack.m4a")
        try drmM4A.write(to: disguisedURL)

        XCTAssertTrue(OpusSharedContainer.hasDRMHeaderSignature(at: disguisedURL))
        XCTAssertThrowsError(
            try OpusSharedContainer.validateSupportedMedia(url: disguisedURL, preferredName: "PurchasedTrack.m4a", typeIdentifier: UTType.audio.identifier)
        ) { error in
            XCTAssertEqual(error as? OpusSharedContainerError, .protectedMedia("PurchasedTrack.m4a"))
            let msg = error.localizedDescription
            XCTAssertTrue(msg.contains("PurchasedTrack.m4a"))
            XCTAssertTrue(msg.contains("DRM"))
            XCTAssertFalse(msg.contains(";"))
        }

        // Unprotected WAV has no DRM signature
        let cleanWAV = tempDir.appendingPathComponent("Clean.wav")
        try Self.makeSineWav(durationSeconds: 0.05, sampleRate: 48_000).write(to: cleanWAV)
        XCTAssertFalse(OpusSharedContainer.hasDRMHeaderSignature(at: cleanWAV))
    }

    func testExtensionlessSharedAttachmentPreservesUTTypeExtensionAndCleansUpOrphans() throws {
        let tempDir = try Self.makeTempDirectory("ExtensionlessShare")
        let inboxRoot = try Self.makeTempDirectory("ExtensionlessInbox")
        defer {
            try? FileManager.default.removeItem(at: tempDir)
            try? FileManager.default.removeItem(at: inboxRoot)
        }

        // Simulate an extensionless temp file from Voice Memos / Messages with UTType.wav
        let rawAttachmentURL = tempDir.appendingPathComponent("attachment-blob")
        try Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000).write(to: rawAttachmentURL)

        let resolved = OpusSharedContainer.resolvedMediaFileName(
            suggestedName: "Voice Memo",
            sourceURL: rawAttachmentURL,
            typeIdentifier: UTType.wav.identifier
        )
        XCTAssertEqual(resolved, "Voice Memo.wav")

        let staged = try OpusSharedContainer.stageFileStreaming(
            from: rawAttachmentURL,
            preferredName: "Voice Memo",
            mimeType: OpusSharedContainer.inferredMimeType(for: rawAttachmentURL, preferredName: resolved, typeIdentifier: UTType.wav.identifier),
            typeIdentifier: UTType.wav.identifier,
            overrideRoot: inboxRoot
        )
        XCTAssertEqual(staged.originalName, "Voice Memo.wav")
        XCTAssertEqual(staged.mimeType, UTType.wav.preferredMIMEType ?? "audio/wav")
        XCTAssertTrue(staged.mimeType.hasPrefix("audio/"))

        let stagedPath = inboxRoot.appendingPathComponent(staged.relativePath).path
        XCTAssertTrue(FileManager.default.fileExists(atPath: stagedPath))

        // Verify orphan removal deletes the staged copy when manifest creation fails
        OpusSharedContainer.removeStagedItem(staged, overrideRoot: inboxRoot)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedPath))
    }

    func testDamagedInputsDirectoryRejectionAndCorruptDurationSafety() throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }
        let dirURL = try Self.makeTempDirectory("PackagePretendingToBeAudio.m4a")
        defer { try? FileManager.default.removeItem(at: dirURL) }

        // Directories / package bundles disguised with an audio extension must be rejected at registerImport
        XCTAssertThrowsError(try store.registerImport(url: dirURL, origin: OpusSchemeHandler.origin)) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .readFailed)
        }

        // Corrupt huge/NaN/infinite durations or JSON numbers must never trap Int/Int64 conversions
        XCTAssertNil(OpusFormat.duration(.nan))
        XCTAssertNil(OpusFormat.duration(.infinity))
        XCTAssertNil(OpusFormat.duration(1e24))
        XCTAssertEqual(OpusFormat.preciseTime(.nan), "0:00.0")
        XCTAssertEqual(OpusFormat.preciseTime(1e24), "99999:59:59.0")
        XCTAssertEqual(OpusFormat.timeMs(.nan), "00:00:00.000")
        XCTAssertEqual(OpusFormat.timeMs(1e24), "99999:59:59.000")
        XCTAssertEqual(ControlValue.number(.nan).stringValue, "")
        XCTAssertEqual(ControlValue.number(.infinity).stringValue, "")
        XCTAssertFalse(ControlValue.number(1e30).stringValue?.isEmpty ?? true)

        let bg = OpusBackgroundCoordinator()
        bg.updateProgress(fraction: .nan, fileName: "Broken.mp3")
    }

    func testWebProcessTerminationMidConversionCleansUpUnsealedOutputsImportsAndPendingInvokes() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("WebProcessCrashBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        // Stage a temp source file (deleteWhenReleased: true) and an unsealed in-flight output
        let stagedInputURL = FileManager.default.temporaryDirectory.appendingPathComponent("bg-src-\(UUID().uuidString).wav")
        try Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000).write(to: stagedInputURL)
        try session.importExternalFileURL(stagedInputURL, preferredName: "Lecture.wav", securityScoped: false, deleteWhenReleased: true, extractWaveform: false)
        XCTAssertEqual(session.fileStore.activeImportCount, 1)

        let unsealed = try session.fileStore.beginOutput(name: "Lecture.opus", mime: "audio/ogg", origin: session.schemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: unsealed.token, offset: 0, data: Data([1, 2, 3, 4]))

        // Put ControlStore in converting phase and launch an in-flight invoke that would otherwise hang 30 minutes
        session.controlStore.applyState(ControlStateSnapshot(
            revision: 1, values: [:], phase: "converting", busy: true, dirty: true,
            canUndo: false, canRedo: false, canConvert: false, canSave: false, canShare: false,
            progress: 0.42, progressText: "Converting locally", statusText: "", statusKind: "",
            configSummary: "", fixedSummary: "", trimmedSummary: "", outputSummary: "",
            trimStatus: "", artworkStatus: "", formatStatus: "", saveStatus: "",
            hasQueuedFile: false, scanDirection: 0, scanRate: 0, artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree, background: .idle, document: .empty
        ))

        let invokeTask = Task { @MainActor in
            await session.bridge.invokeControlOnPage(id: "convert")
        }
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(session.bridge.pendingInvokeCount, 1)

        // Simulate iOS terminating WKWebView's content process while in background
        session.webViewWebContentProcessDidTerminate(session.webView)

        let reply = await invokeTask.value
        XCTAssertFalse(reply.ok)
        XCTAssertEqual(reply.reason, "engine_restarted")
        XCTAssertEqual(session.bridge.pendingInvokeCount, 0)
        XCTAssertEqual(session.fileStore.activeImportCount, 0)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedInputURL.path), "Temporary staged input must be deleted on engine crash")
        XCTAssertThrowsError(try session.fileStore.writeOutputChunk(token: unsealed.token, offset: 4, data: Data([5]))) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .unknownToken)
        }
        XCTAssertFalse(session.controlStore.isConverting, "UI must not remain stuck on the Converting screen after process loss")
        XCTAssertEqual(session.controlStore.effectiveStatusText, "The audio engine restarted. Choose your file again to convert it.")
    }

    func testOneHundredSharedBatchesAtOnceOpenOneDescriptorAndCleanUpNinetyNine() throws {
        let inboxRoot = try Self.makeTempDirectory("HundredSharedBatches")
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("HundredBatchesBundle")
        defer {
            try? FileManager.default.removeItem(at: inboxRoot)
            try? FileManager.default.removeItem(at: bundleRoot)
        }

        let wavBytes = Self.makeSineWav(durationSeconds: 0.05, sampleRate: 48_000)
        for idx in 1...100 {
            let name = String(format: "Batch_%03d.wav", idx)
            let staged = try Self.stageSample(named: name, bytes: wavBytes, root: inboxRoot)
            _ = try OpusSharedContainer.writeBatchManifest(items: [staged], ignoredCount: 0, overrideRoot: inboxRoot)
        }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            sharedInboxRootOverride: inboxRoot,
            loadEngineImmediately: false
        )
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        session.consumePendingSharedBatches()
        session.controlStore.markPageReady()
        session.bridge.onPageReady?()

        // Only 1 file descriptor stays open in OpusFileStore; the other 99 staged copies were removed immediately
        XCTAssertEqual(session.fileStore.activeImportCount, 1)
        XCTAssertEqual(session.importedSharedItemIds.count, 1)
        let remainingStaged = (try? FileManager.default.contentsOfDirectory(
            at: inboxRoot.appendingPathComponent("Files", isDirectory: true),
            includingPropertiesForKeys: nil
        )) ?? []
        XCTAssertEqual(remainingStaged.count, 1)
    }

    func testOutOfSpaceDetectionAndFailedStreamStagingLeavesZeroPartialFiles() throws {
        let cocoaNoSpace = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
        let posixNoSpace = NSError(domain: NSPOSIXErrorDomain, code: Int(ENOSPC))
        let wrappedNoSpace = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError, userInfo: [NSUnderlyingErrorKey: posixNoSpace])
        let otherErr = NSError(domain: NSCocoaErrorDomain, code: NSFileNoSuchFileError)

        XCTAssertTrue(OpusSharedContainer.isOutOfSpaceError(cocoaNoSpace))
        XCTAssertTrue(OpusSharedContainer.isOutOfSpaceError(posixNoSpace))
        XCTAssertTrue(OpusSharedContainer.isOutOfSpaceError(wrappedNoSpace))
        XCTAssertFalse(OpusSharedContainer.isOutOfSpaceError(otherErr))

        // Staging into a read-only Files directory fails with streamWriteFailed and leaves zero partial files behind
        let tempDir = try Self.makeTempDirectory("ReadOnlyDiskSim")
        let inboxRoot = tempDir.appendingPathComponent("Inbox", isDirectory: true)
        let filesDir = inboxRoot.appendingPathComponent("Files", isDirectory: true)
        try FileManager.default.createDirectory(at: filesDir, withIntermediateDirectories: true)
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: filesDir.path)
            try? FileManager.default.removeItem(at: tempDir)
        }

        let srcWav = tempDir.appendingPathComponent("Clip.wav")
        try Self.makeSineWav(durationSeconds: 0.05, sampleRate: 48_000).write(to: srcWav)
        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: filesDir.path)

        XCTAssertThrowsError(try OpusSharedContainer.stageFileStreaming(from: srcWav, overrideRoot: inboxRoot)) { error in
            XCTAssertEqual(error as? OpusSharedContainerError, .streamWriteFailed)
            XCTAssertTrue(error.localizedDescription.contains("storage"))
        }
        let leftover = (try? FileManager.default.contentsOfDirectory(at: filesDir, includingPropertiesForKeys: nil)) ?? []
        XCTAssertTrue(leftover.isEmpty, "Failed staging must leave zero partial files behind")
    }

    func testTrimUIKitControlsExposeVoiceOverLabelsAndHints() {
        let playCenter = OpusPlayCenterButtonUIView()
        playCenter.configure(with: OpusPlayCenterButton(
            identifier: "control.trim.play",
            isPlaying: false,
            isEnabled: true,
            onTap: {}
        ))
        XCTAssertEqual(playCenter.accessibilityLabel, "Play selection")
        XCTAssertFalse((playCenter.accessibilityHint ?? "").isEmpty)

        playCenter.configure(with: OpusPlayCenterButton(
            identifier: "control.trim.play",
            isPlaying: true,
            isEnabled: true,
            onTap: {}
        ))
        XCTAssertEqual(playCenter.accessibilityLabel, "Pause selection")
        XCTAssertFalse((playCenter.accessibilityHint ?? "").isEmpty)

        let hold = OpusHoldButtonUIView()
        hold.configure(with: OpusHoldIconButton(
            identifier: "control.trim.rewind",
            label: "Rewind",
            hint: "Tap to step back, hold to rewind at 2x, or tap then hold for 4x.",
            idleSymbol: "backward",
            activeSymbol: "backward.fill",
            pointSize: 21,
            weight: .regular,
            showsPillBackground: false,
            isEnabled: true,
            isExternallyActive: false,
            onBegan: {},
            onEnded: {},
            onCancelled: {},
            onAccessibilityTap: {}
        ))
        XCTAssertEqual(hold.accessibilityLabel, "Rewind")
        XCTAssertFalse((hold.accessibilityHint ?? "").isEmpty)
    }

    /// Waits for the named file to be inspected and ready. A file opened over another stays "ready" on the old file
    /// until the page takes the new one, so the name is what tells the two apart.
    private static func waitUntilReady(_ session: OpusSessionController, named name: String) async throws {
        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy
                && session.controlStore.state.document.name == name {
                return
            }
            if session.controlStore.state.statusKind == "error" {
                XCTFail("Unexpected file inspection error: \(session.controlStore.state.statusText ?? "")")
                return
            }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready")
        XCTAssertEqual(session.controlStore.state.document.name, name)
    }

    private static func makeTwoToneWav(durationSeconds: Double, sampleRate: Int) -> Data {
        let frameCount = max(2, Int((durationSeconds * Double(sampleRate)).rounded()))
        let dataBytes = frameCount * 2
        var out = Data()
        out.reserveCapacity(44 + dataBytes)
        out.append(Data("RIFF".utf8))
        out.append(uint32LE(UInt32(36 + dataBytes)))
        out.append(Data("WAVEfmt ".utf8))
        out.append(uint32LE(16))
        out.append(uint16LE(1))
        out.append(uint16LE(1))
        out.append(uint32LE(UInt32(sampleRate)))
        out.append(uint32LE(UInt32(sampleRate * 2)))
        out.append(uint16LE(2))
        out.append(uint16LE(16))
        out.append(Data("data".utf8))
        out.append(uint32LE(UInt32(dataBytes)))

        let midpoint = frameCount / 2
        for i in 0..<frameCount {
            let hz = i < midpoint ? 440.0 : 1320.0
            let angle = 2.0 * Double.pi * hz * Double(i) / Double(sampleRate)
            let sample = Int16((sin(angle) * 12_000.0).rounded())
            out.append(uint16LE(UInt16(bitPattern: sample)))
        }
        return out
    }

    private static func extractWavDataChunk(_ wavData: Data) throws -> Data {
        let bytes = [UInt8](wavData)
        guard bytes.count >= 44,
              String(decoding: bytes[0..<4], as: UTF8.self) == "RIFF",
              String(decoding: bytes[8..<12], as: UTF8.self) == "WAVE" else {
            throw NSError(domain: "OpusConverterTests", code: 101, userInfo: [NSLocalizedDescriptionKey: "Invalid RIFF WAVE header"])
        }
        var cursor = 12
        while cursor + 8 <= bytes.count {
            let chunkId = String(decoding: bytes[cursor..<(cursor + 4)], as: UTF8.self)
            let chunkSize = Int(readTestUInt32LE(bytes, offset: cursor + 4))
            let payloadStart = cursor + 8
            guard chunkSize >= 0, payloadStart + chunkSize <= bytes.count else { break }
            if chunkId == "data" {
                return Data(bytes[payloadStart..<(payloadStart + chunkSize)])
            }
            let padded = chunkSize + (chunkSize & 1)
            cursor = payloadStart + padded
        }
        throw NSError(domain: "OpusConverterTests", code: 102, userInfo: [NSLocalizedDescriptionKey: "Missing WAVE data chunk"])
    }

    private static func detectHighFrequencyStepSeconds(pcm16LEMono: Data, sampleRate: Int) -> Double {
        let bytes = [UInt8](pcm16LEMono)
        let sampleCount = bytes.count / 2
        var samples = [Int16](repeating: 0, count: sampleCount)
        for i in 0..<sampleCount {
            let lo = UInt16(bytes[i * 2])
            let hi = UInt16(bytes[i * 2 + 1]) << 8
            samples[i] = Int16(bitPattern: lo | hi)
        }
        let window = max(16, sampleRate / 200) // 5 ms window
        let stride = max(1, sampleRate / 1000) // 1 ms step
        var start = 0
        while start + window <= sampleCount {
            var crossings = 0
            for idx in (start + 1)..<(start + window) {
                if (samples[idx - 1] <= 0 && samples[idx] > 0) || (samples[idx - 1] >= 0 && samples[idx] < 0) {
                    crossings += 1
                }
            }
            let estHz = Double(crossings * sampleRate) / Double(2 * window)
            if estHz > 900.0 {
                return Double(start + window / 2) / Double(sampleRate)
            }
            start += stride
        }
        return -1.0
    }

    private static func extractOggOpusStream(_ oggData: Data) throws -> (opusHead: Data, opusTags: Data, audioPackets: [Data], finalGranulePosition: UInt64) {
        let bytes = [UInt8](oggData)
        var cursor = 0
        var packets: [Data] = []
        var assembling = Data()
        var lastGranule: UInt64 = 0

        while cursor + 27 <= bytes.count {
            guard bytes[cursor] == 0x4f,
                  bytes[cursor + 1] == 0x67,
                  bytes[cursor + 2] == 0x67,
                  bytes[cursor + 3] == 0x53 else {
                throw NSError(domain: "OpusConverterTests", code: 103, userInfo: [NSLocalizedDescriptionKey: "Invalid OggS page capture pattern"])
            }
            var granule: UInt64 = 0
            for b in 0..<8 {
                granule |= UInt64(bytes[cursor + 6 + b]) << UInt64(b * 8)
            }
            if granule != UInt64.max {
                lastGranule = granule
            }
            let segmentCount = Int(bytes[cursor + 26])
            let tableStart = cursor + 27
            let bodyStart = tableStart + segmentCount
            guard bodyStart <= bytes.count else {
                throw NSError(domain: "OpusConverterTests", code: 104, userInfo: [NSLocalizedDescriptionKey: "Truncated Ogg segment table"])
            }
            var bodyCursor = bodyStart
            for segIdx in 0..<segmentCount {
                let segLen = Int(bytes[tableStart + segIdx])
                guard bodyCursor + segLen <= bytes.count else {
                    throw NSError(domain: "OpusConverterTests", code: 105, userInfo: [NSLocalizedDescriptionKey: "Truncated Ogg packet body"])
                }
                if segLen > 0 {
                    assembling.append(contentsOf: bytes[bodyCursor..<(bodyCursor + segLen)])
                    bodyCursor += segLen
                }
                if segLen < 255 {
                    packets.append(assembling)
                    assembling = Data()
                }
            }
            cursor = bodyCursor
        }

        guard packets.count >= 3,
              String(decoding: packets[0].prefix(8), as: UTF8.self) == "OpusHead",
              String(decoding: packets[1].prefix(8), as: UTF8.self) == "OpusTags" else {
            throw NSError(domain: "OpusConverterTests", code: 106, userInfo: [NSLocalizedDescriptionKey: "Missing OpusHead or OpusTags header packets"])
        }
        return (packets[0], packets[1], Array(packets.dropFirst(2)), lastGranule)
    }

    private static func readTestUInt32LE(_ bytes: [UInt8], offset: Int) -> UInt32 {
        let b0: UInt32 = UInt32(bytes[offset])
        let b1: UInt32 = UInt32(bytes[offset + 1]) << 8
        let b2: UInt32 = UInt32(bytes[offset + 2]) << 16
        let b3: UInt32 = UInt32(bytes[offset + 3]) << 24
        let lo: UInt32 = b0 | b1
        let hi: UInt32 = b2 | b3
        return lo | hi
    }

    private static func isContiguousPacketSubslice(_ needle: [Data], of haystack: [Data]) -> Bool {
        guard !needle.isEmpty, needle.count <= haystack.count else { return false }
        let maxStart = haystack.count - needle.count
        for start in 0...maxStart {
            if Array(haystack[start..<(start + needle.count)]) == needle {
                return true
            }
        }
        return false
    }

    @MainActor
    func testWebNavigationActionAndResponsePoliciesAllowOnlyCustomSchemeOrigin() throws {
        XCTAssertTrue(OpusSessionController.isAllowedWebNavigationURL(URL(string: "opus-app://localhost/Opus.html")))
        XCTAssertTrue(OpusSessionController.isAllowedWebNavigationURL(URL(string: "blob:opus-app://localhost/abc")))
        XCTAssertTrue(OpusSessionController.isAllowedWebNavigationURL(URL(string: "about:blank")))
        XCTAssertFalse(OpusSessionController.isAllowedWebNavigationURL(URL(string: "https://example.com/Opus.html")))
        XCTAssertFalse(OpusSessionController.isAllowedWebNavigationURL(URL(string: "http://127.0.0.1:47191/Opus.html")))
        XCTAssertFalse(OpusSessionController.isAllowedWebNavigationURL(URL(string: "opus-app://localhost:47191/Opus.html")))
        XCTAssertFalse(OpusSessionController.isAllowedWebNavigationURL(URL(string: "file:///etc/passwd")))
        XCTAssertFalse(OpusSessionController.isAllowedWebNavigationURL(nil))
    }

    @MainActor
    func testDeferredLaunchSkipsMainThreadHtmlVerificationUntilAsyncBoot() async throws {
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: NotificationCenter())
        let session = try OpusSessionController(
            audioSessionCoordinator: audio,
            loadEngineImmediately: false
        )
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        XCTAssertFalse(session.schemeHandler.isReady, "Deferred launch init must defer 3 MB HTML SHA-256 verification off @MainActor")
        XCTAssertFalse(session.hasStartedEngineLoad)
        XCTAssertFalse(session.isWebViewCreated, "Cold launch must not instantiate WKWebView before the first frame")
        XCTAssertNil(backend.lastCategory, "Cold launch must not block @MainActor on AVAudioSession IPC before the first frame")
        XCTAssertNotNil(session.schemeHandler.noticeText(named: "MPL-2.0.txt"))

        let vc = OpusViewController(session: session)
        vc.loadViewIfNeeded()
        XCTAssertFalse(session.isWebViewCreated, "Mounting the initial native view must not instantiate WKWebView before first frame")
        XCTAssertFalse(session.hasStartedEngineLoad, "viewDidLoad must commit the first native frame before starting engine boot")

        session.startLoadingEnginePageAsync()
        XCTAssertTrue(session.hasStartedEngineLoad)
        try await session.waitUntilEngineReady()
        XCTAssertTrue(session.isWebViewCreated)
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertTrue(session.schemeHandler.isReady)
        XCTAssertTrue(session.controlStore.isPageReady)
    }

    private static func makeMinimalStereoSineWAV(durationSeconds: Double, sampleRate: Int) -> Data {
        let frameCount = max(2, Int((durationSeconds * Double(sampleRate)).rounded()))
        let channels = 2
        let blockAlign = channels * 2
        let dataBytes = frameCount * blockAlign
        var out = Data()
        out.reserveCapacity(44 + dataBytes)
        out.append(Data("RIFF".utf8))
        out.append(uint32LE(UInt32(36 + dataBytes)))
        out.append(Data("WAVEfmt ".utf8))
        out.append(uint32LE(16))
        out.append(uint16LE(1))
        out.append(uint16LE(UInt16(channels)))
        out.append(uint32LE(UInt32(sampleRate)))
        out.append(uint32LE(UInt32(sampleRate * blockAlign)))
        out.append(uint16LE(UInt16(blockAlign)))
        out.append(uint16LE(16))
        out.append(Data("data".utf8))
        out.append(uint32LE(UInt32(dataBytes)))
        for i in 0..<frameCount {
            let leftAngle = 2.0 * Double.pi * 440.0 * Double(i) / Double(sampleRate)
            let rightAngle = 2.0 * Double.pi * 554.37 * Double(i) / Double(sampleRate)
            let leftSample = Int16((sin(leftAngle) * 11_000.0).rounded())
            let rightSample = Int16((sin(rightAngle) * 11_000.0).rounded())
            out.append(uint16LE(UInt16(bitPattern: leftSample)))
            out.append(uint16LE(UInt16(bitPattern: rightSample)))
        }
        return out
    }

    @MainActor
    func testFortyEightMegapixelPhotoDownsamplesForCoverArtworkAndRejectsAsMediaInput() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("opus-48mp-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        // Build a real 48.77 MP (8064 x 6048) camera-resolution JPEG using an 8-bit planar buffer so generation stays lightweight.
        let width = 8_064
        let height = 6_048
        let graySpace = CGColorSpaceCreateDeviceGray()
        guard let ctx = CGContext(
            data: nil,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: width,
            space: graySpace,
            bitmapInfo: CGImageAlphaInfo.none.rawValue
        ), let cgImage = ctx.makeImage() else {
            XCTFail("Could not synthesize 48 MP test image")
            return
        }

        let photoURL = tempDir.appendingPathComponent("IMG_48MP.JPG")
        guard let dest = CGImageDestinationCreateWithURL(photoURL as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            XCTFail("Could not create JPEG destination")
            return
        }
        CGImageDestinationAddImage(dest, cgImage, [kCGImageDestinationLossyCompressionQuality: 0.7] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))

        // 1. Cover artwork path: downsamples via CGImageSource without OOM and stays within engine 16 MP / 20 MB bounds.
        let payload = try XCTUnwrap(OpusSessionController.prepareArtworkPayload(from: photoURL))
        XCTAssertEqual(payload.mimeType, "image/jpeg")
        XCTAssertLessThanOrEqual(Int64(payload.data.count), OpusSessionController.maxArtworkBytes)

        let outSource = try XCTUnwrap(CGImageSourceCreateWithData(payload.data as CFData, nil))
        let outProps = try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(outSource, 0, nil) as? [CFString: Any])
        let outW = try XCTUnwrap((outProps[kCGImagePropertyPixelWidth] as? NSNumber)?.intValue)
        let outH = try XCTUnwrap((outProps[kCGImagePropertyPixelHeight] as? NSNumber)?.intValue)
        XCTAssertEqual(outW, OpusSessionController.downsampledArtworkMaxSide)
        XCTAssertEqual(outH, 2_250)
        XCTAssertEqual(outProps[kCGImagePropertyColorModel] as? String, kCGImagePropertyColorModelRGB as String)
        XCTAssertLessThanOrEqual(Int64(outW) * Int64(outH), OpusSessionController.maxArtworkPixels)

        // 2. Audio/video intake & Share Extension paths: 48 MP photo is rejected cleanly before reading pixels.
        let disposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.jpeg.identifier, UTType.image.identifier],
            suggestedName: "IMG_48MP.JPG"
        )
        XCTAssertEqual(disposition, .unsupported(fileName: "IMG_48MP.JPG"))

        let inboxRoot = tempDir.appendingPathComponent("SharedInbox", isDirectory: true)
        XCTAssertThrowsError(try OpusSharedContainer.stageFileStreaming(
            from: photoURL,
            preferredName: "IMG_48MP.JPG",
            typeIdentifier: UTType.jpeg.identifier,
            overrideRoot: inboxRoot
        )) { error in
            XCTAssertEqual(error as? OpusSharedContainerError, .unsupportedFile("IMG_48MP.JPG"))
        }

        // 3. End-to-end delivery of downsampled 48 MP cover artwork into the live converter engine.
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let wavURL = tempDir.appendingPathComponent("Note.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000).write(to: wavURL)
        try session.importExternalFileURL(wavURL, securityScoped: false, extractWaveform: false)
        for _ in 0..<200 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready")

        session.bridge.sendArtworkToPage(data: payload.data, fileName: payload.fileName, mimeType: payload.mimeType)
        for _ in 0..<200 {
            if session.controlStore.hasArtwork { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertTrue(session.controlStore.hasArtwork, "Engine must accept downsampled 48 MP cover artwork")
        XCTAssertTrue((session.controlStore.state.artworkStatus ?? "").isEmpty)
    }

    func testExportSlotImmediateCleanupAndShareStagingTaskCancellationLeaveNoPartialFiles() async throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("opus-cleanup-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let store = OpusFileStore(workspaceURL: tempRoot.appendingPathComponent("Store", isDirectory: true))
        defer { store.releaseAll() }

        // 1. Export slot cleanup removes temporary Exports/<token> while keeping sealed output re-exportable.
        let begun = try store.beginOutput(name: "Podcast.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        let payload = Data("OggS-test-opus-stream".utf8)
        _ = try store.writeOutputChunk(token: begun.token, offset: 0, data: payload)
        _ = try store.sealOutput(token: begun.token, expectedSize: Int64(payload.count))

        let firstExportURL = try store.prepareNamedExportURL(token: begun.token, preferredName: "Podcast.opus")
        XCTAssertTrue(FileManager.default.fileExists(atPath: firstExportURL.path))
        XCTAssertTrue(store.hasPreparedExportSlot(token: begun.token))

        store.cleanUpExportSlot(token: begun.token)
        XCTAssertFalse(store.hasPreparedExportSlot(token: begun.token))
        XCTAssertEqual(store.sealedOutputCount, 1, "Sealed output must remain available to Share or Save again")

        let secondExportURL = try store.prepareNamedExportURL(token: begun.token, preferredName: "Podcast.opus")
        XCTAssertTrue(FileManager.default.fileExists(atPath: secondExportURL.path))
        store.releaseOutput(token: begun.token)
        XCTAssertFalse(store.hasPreparedExportSlot(token: begun.token))
        XCTAssertEqual(store.sealedOutputCount, 0)

        // 2. Canceled Share Extension streaming task removes any partial destination file immediately.
        let sourceWAV = tempRoot.appendingPathComponent("Lecture.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 1.0, sampleRate: 48_000).write(to: sourceWAV)
        let inboxRoot = tempRoot.appendingPathComponent("SharedInbox", isDirectory: true)

        let canceledTask = Task.detached { () throws -> OpusSharedInboxItem in
            withUnsafeCurrentTask { $0?.cancel() }
            return try OpusSharedContainer.stageFileStreaming(
                from: sourceWAV,
                preferredName: "Lecture.wav",
                mimeType: "audio/wav",
                typeIdentifier: UTType.wav.identifier,
                overrideRoot: inboxRoot
            )
        }
        do {
            _ = try await canceledTask.value
            XCTFail("Expected canceled staging task to throw CancellationError")
        } catch is CancellationError {
            // Expected
        }
        let filesDir = inboxRoot.appendingPathComponent("Files", isDirectory: true)
        let remaining = (try? FileManager.default.contentsOfDirectory(atPath: filesDir.path)) ?? []
        XCTAssertTrue(remaining.isEmpty, "Canceled Share Extension stream must leave zero partial files")
    }

    @MainActor
    func testIPadPointerInteractionsIncreaseContrastAndHardwareKeyboardCommands() async throws {
        // 1. Custom UIKit controls attach UIPointerInteraction for iPad trackpad/mouse hover.
        let holdBtn = OpusHoldButtonUIView(frame: CGRect(x: 0, y: 0, width: 44, height: 40))
        let playBtn = OpusPlayCenterButtonUIView(frame: CGRect(x: 0, y: 0, width: 64, height: 64))
        let seekRail = OpusPlayheadRailUIView(frame: CGRect(x: 0, y: 0, width: 320, height: 44))
        let trimRail = OpusTrimRailUIView(frame: CGRect(x: 0, y: 0, width: 320, height: 64))

        XCTAssertTrue(holdBtn.interactions.contains { $0 is UIPointerInteraction })
        XCTAssertTrue(playBtn.interactions.contains { $0 is UIPointerInteraction })
        XCTAssertTrue(seekRail.interactions.contains { $0 is UIPointerInteraction })
        XCTAssertTrue(trimRail.interactions.contains { $0 is UIPointerInteraction })

        // 2. Hardware keyboard commands on OpusViewController adapt to empty, loaded, and sheet states.
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let vc = OpusViewController(session: session)
        vc.loadViewIfNeeded()

        let emptyInputs = Set((vc.keyCommands ?? []).compactMap { $0.input })
        XCTAssertTrue(emptyInputs.contains("o"), "Cmd+O must be available on Empty state")
        XCTAssertFalse(emptyInputs.contains("\r"), "Cmd+Return must not appear before a file is loaded")

        let tempWAV = FileManager.default.temporaryDirectory.appendingPathComponent("kb-\(UUID().uuidString).wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.5, sampleRate: 48_000).write(to: tempWAV)
        defer { try? FileManager.default.removeItem(at: tempWAV) }

        try session.importExternalFileURL(tempWAV, securityScoped: false, extractWaveform: false)
        for _ in 0..<200 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }

        let readyInputs = Set((vc.keyCommands ?? []).compactMap { $0.input })
        XCTAssertTrue(readyInputs.contains("\r"), "Cmd+Return must be available when media is ready to convert")
        XCTAssertTrue(readyInputs.contains(" "), "Space preview toggle must be available when media is loaded and no text field is focused")

        session.controlStore.activeSheet = .about
        let sheetInputs = Set((vc.keyCommands ?? []).compactMap { $0.input })
        XCTAssertTrue(sheetInputs.contains(UIKeyCommand.inputEscape), "Escape must dismiss active sheet")
    }

    @MainActor
    func testEveryQualityPresetOutputFormatAndReencodedTrimProducesValidAudio() async throws {
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let clipData = Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000)
        let opusPresets = [
            "speech-32000",
            "speech-40000",
            "16000",
            "24000",
            "32000",
            "40000",
            "48000",
            "56000",
            "64000",
            "80000",
            "96000",
            "128000",
            "160000",
            "192000",
            "256000",
        ]

        // Verify every Opus bitrate and speech preset converts cleanly with valid Ogg Opus headers and channel count.
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("opus-presets-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let inputURL = tempDir.appendingPathComponent("Sample.wav")
        try clipData.write(to: inputURL)

        try session.importExternalFileURL(inputURL, securityScoped: false, extractWaveform: false)
        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready")

        _ = await session.controlStore.invoke("output.convert", value: .bool(true))
        _ = await session.controlStore.invoke("format", value: .string("opus"))
        let opusBitrateCtrl = try XCTUnwrap(session.controlStore.control("bitrate"))
        XCTAssertEqual(session.controlStore.options(for: opusBitrateCtrl).map(\.id), opusPresets)

        var previousToken = ""
        for preset in opusPresets {
            let setReply = await session.controlStore.invoke("bitrate", value: .string(preset))
            XCTAssertTrue(setReply.ok, "Failed to select quality preset \(preset)")
            if !preset.hasPrefix("speech-") {
                let chReply = await session.controlStore.invoke("channels", value: .string("2"))
                XCTAssertTrue(chReply.ok)
            }

            let convReply = await session.controlStore.invoke("convert")
            XCTAssertTrue(convReply.ok, "Opus conversion failed at preset \(preset): \(convReply.reason ?? "")")
            let token = try XCTUnwrap(session.controlStore.state.document.outputToken)
            XCTAssertNotEqual(token, previousToken)
            previousToken = token
            let sealed = try session.fileStore.sealedOutputData(token: token)
            let parsed = try Self.extractOggOpusStream(sealed.data)
            let expectedChannels: UInt8 = preset.hasPrefix("speech-") ? 1 : 2
            XCTAssertEqual(parsed.opusHead[9], expectedChannels, "Unexpected channel count for preset \(preset)")
            XCTAssertFalse(parsed.audioPackets.isEmpty)
        }

        // Verify MP3's top 320 kb/s preset selects and converts cleanly as well.
        let fmtMp3Reply = await session.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(fmtMp3Reply.ok)
        let setMp3TopReply = await session.controlStore.invoke("bitrate", value: .string("320000"))
        XCTAssertTrue(setMp3TopReply.ok, "Failed to select 320000 MP3 preset")
        let mp3TopConvReply = await session.controlStore.invoke("convert")
        XCTAssertTrue(mp3TopConvReply.ok)
        let mp3TopToken = try XCTUnwrap(session.controlStore.state.document.outputToken)
        XCTAssertNotEqual(mp3TopToken, previousToken)
        let mp3TopSealed = try session.fileStore.sealedOutputData(token: mp3TopToken)
        XCTAssertGreaterThan(mp3TopSealed.data.count, 128)
        XCTAssertTrue(mp3TopSealed.name.hasSuffix(".mp3"))

        _ = await session.controlStore.invoke("input.reset")
        for _ in 0..<200 {
            if session.controlStore.state.phase == "empty" { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        // Verify MP3, M4A, FLAC, and trimmed WAV output containers end-to-end.
        let mp3Out = try await session.runConversion(inputData: clipData, filename: "Clip.wav", format: "mp3", speech: false, channels: "2")
        XCTAssertGreaterThan(mp3Out.data.count, 128)
        XCTAssertTrue(mp3Out.name.hasSuffix(".mp3"))

        let m4aOut = try await session.runConversion(inputData: clipData, filename: "Clip.wav", format: "m4a", speech: false, channels: "2")
        XCTAssertGreaterThan(m4aOut.data.count, 128)
        XCTAssertEqual(String(decoding: m4aOut.data[4..<8], as: UTF8.self), "ftyp")

        let flacOut = try await session.runConversion(inputData: clipData, filename: "Clip.wav", format: "flac", speech: false, channels: "2")
        XCTAssertEqual(String(decoding: flacOut.data.prefix(4), as: UTF8.self), "fLaC")

        let trimmedWav = try await session.runConversion(
            inputData: Self.makeMinimalStereoSineWAV(durationSeconds: 1.0, sampleRate: 48_000),
            filename: "Second.wav",
            format: "wav",
            speech: false,
            channels: "2",
            trimStart: 0.25,
            trimEnd: 0.75
        )
        let pcmChunk = try Self.extractWavDataChunk(trimmedWav.data)
        let trimmedSeconds = Double(pcmChunk.count) / Double(48_000 * 2 * 2)
        XCTAssertEqual(trimmedSeconds, 0.50, accuracy: 0.05)
    }

    @MainActor
    func testChoosingFilesSaveToFilesAndShareExportFlowsEndToEnd() async throws {
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let spy = OpusExportFlowTestSpy()
        session.bridge.onPickInputRequested = { source in
            await spy.recordPick(source)
        }

        let openFilesReply = await session.controlStore.invoke("input.open")
        XCTAssertTrue(openFilesReply.ok)
        let openPhotosReply = await session.controlStore.invoke("input.photos")
        XCTAssertTrue(openPhotosReply.ok)
        XCTAssertEqual(spy.pickedSources, ["files", "photos"])

        let tempWAV = FileManager.default.temporaryDirectory
            .appendingPathComponent("Interview-\(UUID().uuidString).wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000).write(to: tempWAV)
        defer { try? FileManager.default.removeItem(at: tempWAV) }

        try session.importExternalFileURL(tempWAV, preferredName: "Interview.wav", securityScoped: false, extractWaveform: false)
        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        let artworkReply = await session.controlStore.invoke("artwork.pick")
        XCTAssertTrue(artworkReply.ok)
        XCTAssertEqual(spy.pickedSources, ["files", "photos", "artwork"])

        let convertReply = await session.controlStore.invoke("convert")
        XCTAssertTrue(convertReply.ok)
        XCTAssertEqual(session.controlStore.state.phase, "done")

        let store = session.fileStore
        session.bridge.onExportRequested = { token, name, mime, intent in
            let exportedURL = try store.prepareNamedExportURL(token: token, preferredName: name)
            let header = try Data(contentsOf: exportedURL).prefix(4)
            let fileName = exportedURL.lastPathComponent
            store.cleanUpExportSlot(token: token)
            return await spy.recordExport(
                intent: intent,
                fileName: fileName,
                headerASCII: String(decoding: header, as: UTF8.self)
            )
        }

        // 1. User cancels Save to Files picker: page reports canceled with no error and no false "Saved to Files." confirmation.
        spy.shouldCompleteExport = false
        let canceledSave = await session.controlStore.invoke("save")
        XCTAssertFalse(canceledSave.ok)
        XCTAssertEqual(canceledSave.reason, "canceled")
        XCTAssertFalse(session.controlStore.effectiveStatusIsError)
        XCTAssertEqual(session.controlStore.exportSuccessCounter, 0)
        XCTAssertEqual(session.controlStore.state.saveStatus, "")

        // 2. User completes Save to Files: confirmation note updates cleanly.
        spy.shouldCompleteExport = true
        let completedSave = await session.controlStore.invoke("save")
        XCTAssertTrue(completedSave.ok)
        XCTAssertEqual(session.controlStore.exportSuccessCounter, 1)
        for _ in 0..<100 {
            if session.controlStore.state.saveStatus == "Saved to Files." { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.saveStatus, "Saved to Files.")

        // 3. User shares via UIActivityViewController path: share export completes cleanly.
        let completedShare = await session.controlStore.invoke("share")
        XCTAssertTrue(completedShare.ok)
        XCTAssertEqual(session.controlStore.exportSuccessCounter, 2)
        XCTAssertEqual(spy.recordedIntents, ["save", "save", "share"])
        XCTAssertEqual(spy.recordedFileNames, ["Interview.opus", "Interview.opus", "Interview.opus"])
        XCTAssertEqual(spy.recordedHeaders, ["OggS", "OggS", "OggS"])
    }

    @MainActor
    func testCancelDuringConversionAbortsPartialOutputAndKeepsSourceReady() async throws {
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let longURL = try XCTUnwrap(OpusSampleAudio.write(seconds: 45))
        defer { try? FileManager.default.removeItem(at: longURL) }

        try session.importExternalFileURL(longURL, preferredName: "LongTalk.wav", securityScoped: false, extractWaveform: false)
        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready")

        let convertTask = Task { @MainActor in
            await session.controlStore.invoke("convert")
        }

        var sawConverting = false
        for _ in 0..<400 {
            if session.controlStore.state.phase == "converting" {
                sawConverting = true
                break
            }
            if session.controlStore.state.phase == "done" { break }
            try await Task.sleep(nanoseconds: 5_000_000)
        }

        if sawConverting {
            let cancelReply = await session.controlStore.invoke("cancel")
            XCTAssertTrue(cancelReply.ok)
            _ = await convertTask.value
            for _ in 0..<400 {
                if !session.controlStore.isBusy { break }
                try await Task.sleep(nanoseconds: 20_000_000)
            }
            XCTAssertEqual(session.controlStore.state.phase, "ready")
            XCTAssertEqual(session.fileStore.sealedOutputCount, 0)
            let outputsDir = session.fileStore.workspaceURL.appendingPathComponent("Outputs", isDirectory: true)
            let filesInOutputs = (try? FileManager.default.contentsOfDirectory(atPath: outputsDir.path)) ?? []
            XCTAssertTrue(filesInOutputs.isEmpty, "Canceled conversion must leave zero partial output files")
        } else {
            _ = await convertTask.value
            XCTAssertEqual(session.controlStore.state.phase, "done")
        }
    }

    @MainActor
    func testEmptyFileAndConversionWriteFailureSurfacePlainErrorsAndLeaveZeroPartialFiles() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("opus-failures-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        // 1. Empty 0-byte file rejected across validation, Share Extension staging, and main app import.
        let emptyWAV = tempDir.appendingPathComponent("Zero.wav")
        try Data().write(to: emptyWAV)

        XCTAssertThrowsError(try OpusSharedContainer.validateSupportedMedia(url: emptyWAV, preferredName: "Zero.wav", typeIdentifier: UTType.wav.identifier)) { err in
            XCTAssertEqual(err as? OpusSharedContainerError, .emptyFile)
            XCTAssertFalse(err.localizedDescription.contains(";"))
        }

        let inboxRoot = tempDir.appendingPathComponent("Inbox", isDirectory: true)
        XCTAssertThrowsError(try OpusSharedContainer.stageFileStreaming(from: emptyWAV, preferredName: "Zero.wav", typeIdentifier: UTType.wav.identifier, overrideRoot: inboxRoot)) { err in
            XCTAssertEqual(err as? OpusSharedContainerError, .emptyFile)
        }

        let session = try OpusSessionController()
        let outputsDir = session.fileStore.workspaceURL.appendingPathComponent("Outputs", isDirectory: true)
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o755], ofItemAtPath: outputsDir.path)
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        XCTAssertThrowsError(try session.importExternalFileURL(emptyWAV, preferredName: "Zero.wav", securityScoped: false)) { err in
            XCTAssertEqual(err as? OpusSharedContainerError, .emptyFile)
        }
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)
        XCTAssertTrue((session.controlStore.effectiveStatusText ?? "").localizedCaseInsensitiveContains("empty"))

        // 2. Conversion write failure (unwritable Outputs directory simulating full/locked storage) leaves zero partial files and reports plainly.
        let validWAV = tempDir.appendingPathComponent("Voice.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000).write(to: validWAV)
        try session.importExternalFileURL(validWAV, preferredName: "Voice.wav", securityScoped: false, extractWaveform: false)
        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready")

        try FileManager.default.setAttributes([.posixPermissions: 0o555], ofItemAtPath: outputsDir.path)
        _ = await session.controlStore.invoke("convert")
        for _ in 0..<200 {
            if !session.controlStore.isBusy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        let leftoverOutputs = (try? FileManager.default.contentsOfDirectory(atPath: outputsDir.path)) ?? []
        XCTAssertTrue(leftoverOutputs.isEmpty, "Failed output write must leave zero partial files")
        let status = session.controlStore.effectiveStatusText ?? ""
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)
        XCTAssertTrue(status.localizedCaseInsensitiveContains("storage") || status.localizedCaseInsensitiveContains("save"))
        XCTAssertFalse(status.contains(";"))
    }

    @MainActor
    func testAboutPrivacyPolicyLinkUsesCanonicalHTTPSURL() throws {
        let url = try XCTUnwrap(AboutLicensesSheet.privacyPolicyURL)
        XCTAssertEqual(url.scheme, "https")
        XCTAssertEqual(url.host, "shrinker.video")
        XCTAssertEqual(url.path, "/privacy")
        XCTAssertEqual(url.absoluteString, "https://shrinker.video/privacy")

        let sheet = AboutLicensesSheet(
            appVersion: "1.6.10",
            mplNoticeText: "Mozilla Public License Version 2.0",
            thirdPartyNoticesText: "MediaBunny"
        )
        let host = UIHostingController(rootView: sheet)
        host.loadViewIfNeeded()
        XCTAssertNotNil(host.view)
    }

    @MainActor
    func testShareExtensionShowsCancelWhileStagingAndHidesCancelOnNotice() throws {
        let stagingVC = ShareViewController()
        stagingVC.loadViewIfNeeded()

        XCTAssertFalse(stagingVC.spinner.isHidden)
        XCTAssertTrue(stagingVC.spinner.isAnimating)
        XCTAssertFalse(stagingVC.cancelButton.isHidden)
        XCTAssertTrue(stagingVC.cancelButton.isEnabled)
        XCTAssertEqual(stagingVC.cancelButton.accessibilityLabel, "Cancel")
        XCTAssertEqual(stagingVC.cancelButton.accessibilityIdentifier, "opus.shareCancel")
        XCTAssertFalse((stagingVC.cancelButton.accessibilityHint ?? "").isEmpty)
        XCTAssertTrue(stagingVC.doneButton.isHidden)
        XCTAssertFalse(stagingVC.didCancelStaging)

        stagingVC.cancelStaging()
        XCTAssertTrue(stagingVC.didCancelStaging)
        XCTAssertFalse(stagingVC.spinner.isAnimating)
        XCTAssertTrue(stagingVC.spinner.isHidden)
        XCTAssertFalse(stagingVC.cancelButton.isEnabled)

        let noticeVC = ShareViewController()
        noticeVC.loadViewIfNeeded()
        noticeVC.presentNoticeAndWaitForDismissal("Opus Converter supports audio and video files only.")
        XCTAssertTrue(noticeVC.cancelButton.isHidden)
        XCTAssertFalse(noticeVC.doneButton.isHidden)
        XCTAssertEqual(noticeVC.statusLabel.text, "Opus Converter supports audio and video files only.")
    }

    @MainActor
    func testVideoShrinkerCreditAppearsOnOpenedVideoFilesOnly() throws {
        let creditURL = try XCTUnwrap(OpusVideoShrinkerCredit.destinationURL)
        XCTAssertEqual(OpusVideoShrinkerCredit.labelText, "powered by Video Shrinker")
        XCTAssertEqual(creditURL.scheme, "https")
        XCTAssertEqual(creditURL.host, "shrinker.video")
        XCTAssertEqual(creditURL.absoluteString, "https://shrinker.video")

        for videoExt in ["Clip.mp4", "Clip.mov", "Clip.m4v", "Clip.mkv", "Clip.webm", "Clip.ts"] {
            XCTAssertTrue(OpusSharedContainer.isVideoMedia(fileName: videoExt), "Expected \(videoExt) to classify as video")
        }
        for audioExt in ["Song.wav", "Song.mp3", "Song.opus", "Song.ogg", "Song.m4a", "Song.flac", "Song.mka", "Song.weba"] {
            XCTAssertFalse(OpusSharedContainer.isVideoMedia(fileName: audioExt), "Expected \(audioExt) to classify as audio-only")
        }
        XCTAssertTrue(OpusSharedContainer.isVideoMedia(fileName: "ExtensionlessClip", mimeType: "video/quicktime"))
        XCTAssertFalse(OpusSharedContainer.isVideoMedia(fileName: "ExtensionlessTrack", mimeType: "audio/mp4"))

        let store = ControlStore()
        XCTAssertFalse(store.isLoadedMediaVideo, "Empty state must not show Video Shrinker credit")

        func makeState(revision: Int, phase: String, name: String, sourceName: String, hasVideo: Bool? = nil) -> ControlStateSnapshot {
            ControlStateSnapshot(
                revision: revision,
                values: [:],
                phase: phase,
                busy: false,
                dirty: true,
                canUndo: false,
                canRedo: false,
                canConvert: true,
                canSave: false,
                canShare: false,
                progress: 0,
                progressText: "",
                statusText: "",
                statusKind: "",
                configSummary: "",
                fixedSummary: "",
                trimmedSummary: "",
                outputSummary: "",
                trimStatus: "",
                artworkStatus: "",
                formatStatus: "",
                saveStatus: "",
                hasQueuedFile: false,
                scanDirection: 0,
                artworkDataUrl: "",
                pro: ControlProState(unlocked: true, pending: false),
                pricing: .defaultFree,
                background: .idle,
                document: ControlDocumentSummary(
                    name: name,
                    sourceName: sourceName,
                    codec: "AAC",
                    sampleRate: 48_000,
                    sourceChannels: 2,
                    size: 385_153,
                    duration: 4.0,
                    outputName: "Interview.opus",
                    outputBytes: 0,
                    outputToken: "",
                    hasVideo: hasVideo
                )
            )
        }

        store.applyState(makeState(revision: 1, phase: "ready", name: "Interview", sourceName: "Interview.wav"))
        XCTAssertFalse(store.isLoadedMediaVideo, "Opened audio files must show nothing new")

        store.applyState(makeState(revision: 2, phase: "ready", name: "Interview", sourceName: "Interview.mov"))
        XCTAssertTrue(store.isLoadedMediaVideo, "Opened video files must show powered by Video Shrinker")

        let narrowHost = UIHostingController(rootView: OpusSourceRow(store: store))
        narrowHost.loadViewIfNeeded()
        XCTAssertNotNil(narrowHost.view)

        let wideHost = UIHostingController(rootView: OpusWideStage(store: store))
        wideHost.loadViewIfNeeded()
        XCTAssertNotNil(wideHost.view)
    }

    @MainActor
    func testSharePopoverAnchorsToShareButtonAndExportGateCompletesOnce() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 1024, height: 1366))
        let hostVC = UIViewController()
        hostVC.view.frame = window.bounds
        window.rootViewController = hostVC
        window.makeKeyAndVisible()

        let anchor = UIView(frame: CGRect(x: 84, y: 312, width: 220, height: 50))
        hostVC.view.addSubview(anchor)

        let dummyModal = UIViewController()
        dummyModal.modalPresentationStyle = .popover
        if let popover = dummyModal.popoverPresentationController {
            OpusSessionController.configureSharePopover(popover, hostView: hostVC.view, anchorView: anchor)
            XCTAssertTrue(popover.sourceView === anchor, "iPad Share popover must anchor to the live Share button view")
            XCTAssertEqual(popover.sourceRect, anchor.bounds)
            XCTAssertEqual(popover.permittedArrowDirections, .any)
        }

        let fallbackModal = UIViewController()
        fallbackModal.modalPresentationStyle = .popover
        if let popover = fallbackModal.popoverPresentationController {
            OpusSessionController.configureSharePopover(popover, hostView: hostVC.view, anchorView: nil)
            XCTAssertTrue(popover.sourceView === hostVC.view)
            XCTAssertNotEqual(popover.sourceRect.midX, hostVC.view.bounds.midX, "Fallback anchor must not center on (0.5, 0.5)")
        }

        var outcomes: [Bool] = []
        let gate = ExportModalContinuationGate { completed in
            outcomes.append(completed)
        }
        gate.complete(false)
        gate.complete(true)
        XCTAssertEqual(gate.completionCount, 1)
        XCTAssertEqual(outcomes, [false], "Duplicate completion and adaptive dismiss callbacks must fire only once")
    }

    @MainActor
    func testTrimTimestampDraftStatePreservesInvalidTimeErrorAcrossDelayedBlur() async throws {
        // 1. State machine proof: reply reverting textDraft while isFocused is still true must not re-arm hasPendingTypedEdit
        var draft = OpusTrimTimestampDraftState()
        let pageTime = "00:00:01.840"
        draft.applyProgrammaticText(pageTime)
        draft.handleDraftChanged(to: pageTime, isFocused: false, formattedPageTime: pageTime)
        XCTAssertFalse(draft.hasPendingTypedEdit)

        draft.textDraft = "invalid"
        draft.handleDraftChanged(to: "invalid", isFocused: true, formattedPageTime: pageTime)
        XCTAssertTrue(draft.hasPendingTypedEdit)

        let submitted = draft.prepareSubmission(formattedPageTime: pageTime)
        XCTAssertEqual(submitted, "invalid")
        XCTAssertNil(draft.prepareSubmission(formattedPageTime: pageTime), "Concurrent blur while invoke is in flight must not double-submit")

        // Engine replies ok=false and reverts textDraft to 00:00:01.840 BEFORE UIKit completes resignFirstResponder (isFocused == true)
        draft.finishSubmission(resolvedFormattedTime: pageTime)
        draft.handleDraftChanged(to: draft.textDraft, isFocused: true, formattedPageTime: pageTime)
        XCTAssertEqual(draft.textDraft, pageTime)
        XCTAssertFalse(draft.hasPendingTypedEdit, "Programmatic revert while still focused must never re-arm hasPendingTypedEdit")

        // Trailing focus loss arrives 10 ms later: must NOT re-submit the reverted valid timestamp
        XCTAssertNil(draft.prepareSubmission(formattedPageTime: pageTime))

        // 2. End-to-end verification against live Opus.html engine
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let tempWAV = FileManager.default.temporaryDirectory.appendingPathComponent("trim-err-\(UUID().uuidString).wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 3.0, sampleRate: 48_000).write(to: tempWAV)
        defer { try? FileManager.default.removeItem(at: tempWAV) }

        try session.importExternalFileURL(tempWAV, preferredName: "Clip.wav", securityScoped: false, extractWaveform: false)
        for _ in 0..<200 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        let badReply = await session.controlStore.invoke("trim.start", value: .string("invalid"))
        XCTAssertFalse(badReply.ok)
        for _ in 0..<40 {
            if !(session.controlStore.state.trimStatus ?? "").isEmpty { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.trimStatus, "Enter seconds or a time such as 1:23:45.500.")
    }

    @MainActor
    func testMultiSceneSchemeHandlersServeIsolatedFileStoresWithoutPortContention() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("MultiSceneSchemeBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let storeA = OpusFileStore()
        let storeB = OpusFileStore()
        let primary = try OpusSchemeHandler(bundleDirectory: bundleRoot, fileStore: storeA)
        let secondary = try OpusSchemeHandler(bundleDirectory: bundleRoot, fileStore: storeB)
        defer {
            primary.stop()
            secondary.stop()
            storeA.releaseAll()
            storeB.releaseAll()
        }

        XCTAssertTrue(primary.isReady)
        XCTAssertTrue(secondary.isReady)
        XCTAssertEqual(primary.origin, OpusSchemeHandler.origin)
        XCTAssertEqual(secondary.origin, OpusSchemeHandler.origin)

        let (pData, pResp) = try await performSchemeGet(primary, url: primary.pageURL)
        let (sData, sResp) = try await performSchemeGet(secondary, url: secondary.pageURL)
        XCTAssertEqual(pResp.statusCode, 200)
        XCTAssertEqual(sResp.statusCode, 200)
        XCTAssertEqual(pData.count, primary.manifest.html.bytes)
        XCTAssertEqual(sData.count, secondary.manifest.html.bytes)

        // Verify per-scene OpusFileStore isolation: Scene B cannot read Scene A's import token
        let tempURL = bundleRoot.appendingPathComponent("scene-a.wav")
        try Data([1, 2, 3, 4, 5, 6, 7, 8]).write(to: tempURL)
        let importedA = try storeA.registerImport(url: tempURL, origin: primary.origin)
        let sliceURL = try XCTUnwrap(URL(string: "\(importedA.nativeUrl)?start=0&end=4"))
        let (sliceA, respA) = try await performSchemeGet(primary, url: sliceURL)
        XCTAssertEqual(respA.statusCode, 200)
        XCTAssertEqual(sliceA, Data([1, 2, 3, 4]))
        let (_, respB) = try await performSchemeGet(secondary, url: sliceURL)
        XCTAssertEqual(respB.statusCode, 404, "Second scene's scheme handler must not see first scene's file tokens")
    }

    @MainActor
    func testDeferredLaunchImportPreservesSchemeOriginOnBridgeDrainAndCleansUpExtraAndRejectedInboxCopies() async throws {
        let tempRoot = try Self.makeTempDirectory("InboxCoalesce")
        defer { try? FileManager.default.removeItem(at: tempRoot) }
        let inboxDir = tempRoot.appendingPathComponent("Documents/Inbox", isDirectory: true)
        try FileManager.default.createDirectory(at: inboxDir, withIntermediateDirectories: true)

        let badInboxPDF = inboxDir.appendingPathComponent("01-Unsupported.pdf")
        let firstInboxWAV = inboxDir.appendingPathComponent("02-First.wav")
        let secondInboxWAV = inboxDir.appendingPathComponent("03-Second.wav")
        try Data("%PDF-1.7\n".utf8).write(to: badInboxPDF)
        let wavBytes = Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000)
        try wavBytes.write(to: firstInboxWAV)
        try wavBytes.write(to: secondInboxWAV)

        let session = try OpusSessionController(nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }
        XCTAssertFalse(session.schemeHandler.isReady, "Deferred launch must defer HTML verification until after first frame")

        SceneDelegate.importCoalescedFileEntries(
            [
                (url: secondInboxWAV, openInPlace: false),
                (url: badInboxPDF, openInPlace: false),
                (url: firstInboxWAV, openInPlace: false),
            ],
            in: session
        )

        XCTAssertFalse(FileManager.default.fileExists(atPath: badInboxPDF.path), "Rejected Inbox copy must be deleted immediately")
        XCTAssertFalse(FileManager.default.fileExists(atPath: secondInboxWAV.path), "Extra coalesced Inbox copy must be deleted immediately")
        XCTAssertTrue(FileManager.default.fileExists(atPath: firstInboxWAV.path), "Primary imported Inbox copy stays leased until released")
        XCTAssertEqual(session.fileStore.activeImportCount, 1)

        try await session.waitUntilEngineReady()
        XCTAssertTrue(session.schemeHandler.isReady)

        for _ in 0..<400 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "ready", "Deferred import must open cleanly on opus-app://localhost")
    }

    @MainActor
    func testMultiObserverCoordinatorsAndIsolatedSerializedShortcutDispatcher() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("CoordinatorIsolationBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let bg = OpusBackgroundCoordinator()
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)

        let sceneA = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            backgroundCoordinator: bg,
            audioSessionCoordinator: audio,
            loadEngineImmediately: false
        )
        defer { sceneA.tearDown() }

        let sceneB = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            backgroundCoordinator: bg,
            audioSessionCoordinator: audio,
            loadEngineImmediately: false
        )
        defer { sceneB.tearDown() }

        XCTAssertEqual(audio.disruptionObserverCount, 2, "Second scene must register alongside primary scene without overwriting it")

        var observedA: [OpusBackgroundStatusSnapshot] = []
        var observedB: [OpusBackgroundStatusSnapshot] = []
        let subA = bg.addStatusObserver { observedA.append($0) }
        let subB = bg.addStatusObserver { observedB.append($0) }
        defer {
            bg.removeStatusObserver(subA)
            bg.removeStatusObserver(subB)
        }

        let ownerA = UUID()
        let ownerB = UUID()
        _ = bg.beginConversion(fileName: "SceneA.wav", refreshStatusOverride: .available, submitOverride: { _ in }, ownerId: ownerA, onExpire: {})
        _ = bg.beginConversion(fileName: "SceneB.wav", refreshStatusOverride: .available, submitOverride: { _ in }, ownerId: ownerB, onExpire: {})
        XCTAssertEqual(observedA.count, 1)
        XCTAssertEqual(observedB.count, 1)
        XCTAssertTrue(bg.hasActiveConversions)

        _ = bg.finishConversion(completed: true, ownerId: ownerB)
        XCTAssertTrue(bg.hasActiveConversions, "Finishing Shortcut/Scene B must not drop background assertion while Scene A is still converting")
        _ = bg.finishConversion(completed: true, ownerId: ownerA)
        XCTAssertFalse(bg.hasActiveConversions)

        // Only Scene A has an unsealed in-flight output; Scene B is idle and must not show a disruption error banner.
        let unsealedA = try sceneA.fileStore.beginOutput(name: "ActiveA.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try sceneA.fileStore.writeOutputChunk(token: unsealedA.token, offset: 0, data: Data([1, 2, 3]))
        audio.beginConversion(fileName: "ActiveA.wav", ownerId: ownerA)
        center.post(
            name: AVAudioSession.interruptionNotification,
            object: nil,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        XCTAssertTrue(sceneA.controlStore.effectiveStatusIsError)
        XCTAssertFalse(sceneB.controlStore.effectiveStatusIsError, "Idle scene must not show mid-convert disruption meant for active scene")

        // Shortcut dispatcher never hijacks visible activeSession and serializes concurrent runs FIFO.
        let dispatcher = OpusIntentDispatcher {
            try OpusSessionController(bundleDirectory: bundleRoot, nativeMode: true, loadEngineImmediately: false)
        }
        dispatcher.activeSession = sceneB
        let headless = try dispatcher.obtainHeadlessSession()
        XCTAssertFalse(headless === sceneB, "Background App Intent must use an isolated headless session instead of visible activeSession")
        XCTAssertTrue(dispatcher.hasHeadlessSession)

        let recorder = SerializedRunRecorder()
        // The second run is issued only once the first holds the dispatcher, so the order checked is the dispatcher's
        // own (two runs started at the same instant may reach it in either order).
        let firstRun = Task {
            await dispatcher.runSerialized {
                await recorder.add("first-start")
                try? await Task.sleep(nanoseconds: 40_000_000)
                await recorder.add("first-end")
            }
        }
        for _ in 0..<1000 where await recorder.events.isEmpty { try? await Task.sleep(nanoseconds: 1_000_000) }
        let secondRun = Task {
            await dispatcher.runSerialized {
                await recorder.add("second-start")
                await recorder.add("second-end")
            }
        }
        await firstRun.value
        await secondRun.value
        let timeline = await recorder.events
        XCTAssertEqual(timeline, ["first-start", "first-end", "second-start", "second-end"])

        dispatcher.releaseIdleHeadlessSession()
        XCTAssertFalse(dispatcher.hasHeadlessSession)
    }

    @MainActor
    func testMemoryWarningEvictsCachedHtmlAndReloadsTransparentlyPlusSweepsStaleWorkspacesAndOrphans() async throws {
        let handler = try OpusSchemeHandler()
        defer { handler.stop() }
        XCTAssertTrue(handler.hasCachedHtmlAsset)

        handler.releaseCachedHtmlAsset()
        XCTAssertFalse(handler.hasCachedHtmlAsset, "Memory warning must release the 2.9 MB cached Opus.html Data buffer")

        let (reloadedData, reloadedResp) = try await performSchemeGet(handler, url: handler.pageURL)
        XCTAssertEqual(reloadedResp.statusCode, 200)
        XCTAssertEqual(reloadedData.count, handler.manifest.html.bytes)
        XCTAssertTrue(handler.hasCachedHtmlAsset)

        // Stale OpusFileStore-* sweep
        let tempRoot = try Self.makeTempDirectory("WorkspaceSweep")
        defer { try? FileManager.default.removeItem(at: tempRoot) }
        let staleWS = tempRoot.appendingPathComponent("OpusFileStore-stale", isDirectory: true)
        let activeWS = tempRoot.appendingPathComponent("OpusFileStore-active", isDirectory: true)
        let freshWS = tempRoot.appendingPathComponent("OpusFileStore-fresh", isDirectory: true)
        for dir in [staleWS, activeWS, freshWS] {
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        let twoHoursAgo = Date().addingTimeInterval(-7200)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: staleWS.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: activeWS.path)

        let sweptWorkspaces = OpusFileStore.sweepStaleWorkspaces(
            in: tempRoot,
            excluding: [activeWS],
            minimumAgeSeconds: 3600
        )
        XCTAssertEqual(sweptWorkspaces, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleWS.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: activeWS.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: freshWS.path))

        // Orphaned SharedInbox/Files sweep
        let inboxRoot = try Self.makeTempDirectory("OrphanInboxSweep")
        defer { try? FileManager.default.removeItem(at: inboxRoot) }
        let filesDir = inboxRoot.appendingPathComponent("Files", isDirectory: true)
        try FileManager.default.createDirectory(at: filesDir, withIntermediateDirectories: true)

        let referencedSource = tempRoot.appendingPathComponent("Ref.wav")
        try Self.patternBytes(count: 1024, multiplier: 7).write(to: referencedSource)
        let stagedItem = try OpusSharedContainer.stageFileStreaming(
            from: referencedSource,
            preferredName: "Referenced.wav",
            mimeType: "audio/wav",
            overrideRoot: inboxRoot
        )
        _ = try OpusSharedContainer.writeBatchManifest(items: [stagedItem], overrideRoot: inboxRoot)

        let staleOrphan = filesDir.appendingPathComponent("orphan-old.mov")
        let freshOrphan = filesDir.appendingPathComponent("orphan-recent.mov")
        try Data("stale".utf8).write(to: staleOrphan)
        try Data("fresh".utf8).write(to: freshOrphan)
        let referencedURL = inboxRoot.appendingPathComponent(stagedItem.relativePath, isDirectory: false)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: staleOrphan.path)
        try FileManager.default.setAttributes([.modificationDate: twoHoursAgo], ofItemAtPath: referencedURL.path)

        let sweptOrphans = OpusSharedContainer.sweepOrphanedStagedFiles(
            overrideRoot: inboxRoot,
            minimumAgeSeconds: 3600
        )
        XCTAssertEqual(sweptOrphans, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleOrphan.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: freshOrphan.path), "Recent in-progress staging file must not be removed")
        XCTAssertTrue(FileManager.default.fileExists(atPath: referencedURL.path), "Manifest-referenced staged file must not be removed")
    }

    @MainActor
    func testWebContentCrashReleasesSealedOutputsClearsSheetsAndPublishesRecoveryNotice() throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("WebCrashBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let sealedOut = try session.fileStore.beginOutput(name: "Finished.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        let outBytes = Data("OggS-finished-bytes".utf8)
        try session.fileStore.writeOutputChunk(token: sealedOut.token, offset: 0, data: outBytes)
        _ = try session.fileStore.sealOutput(token: sealedOut.token, expectedSize: Int64(outBytes.count))
        XCTAssertEqual(session.fileStore.sealedOutputCount, 1)

        session.controlStore.activeSheet = .outputSettings
        session.controlStore.isDropTargeted = true
        let readySnapshot = ControlStateSnapshot(
            revision: 1,
            values: ["output.convert": .bool(true)],
            phase: "done",
            busy: false,
            dirty: false,
            canUndo: false,
            canRedo: false,
            canConvert: true,
            canSave: true,
            canShare: true,
            progress: 1.0,
            progressText: "",
            statusText: "",
            statusKind: "",
            configSummary: "",
            fixedSummary: "",
            trimmedSummary: "",
            outputSummary: "",
            trimStatus: "",
            artworkStatus: "",
            formatStatus: "",
            saveStatus: "",
            hasQueuedFile: false,
            scanDirection: 0,
            artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree,
            background: .idle,
            document: ControlDocumentSummary(
                name: "Finished",
                sourceName: "Finished.wav",
                codec: "WAV",
                sampleRate: 48_000,
                sourceChannels: 2,
                size: 4096,
                duration: 2.0,
                outputName: "Finished.opus",
                outputBytes: Int64(outBytes.count),
                outputToken: sealedOut.token
            )
        )
        session.controlStore.applyState(readySnapshot)

        session.webViewWebContentProcessDidTerminate(session.webView)

        XCTAssertEqual(session.fileStore.sealedOutputCount, 0, "WebContent crash must release orphaned sealed outputs on disk")
        XCTAssertNil(session.controlStore.activeSheet)
        XCTAssertFalse(session.controlStore.isDropTargeted)
        XCTAssertEqual(session.controlStore.state.phase, "empty")
        XCTAssertEqual(
            session.controlStore.effectiveStatusText,
            "The audio engine restarted. Choose your file again to convert it."
        )
        XCTAssertFalse(session.controlStore.effectiveStatusIsError, "Non-converting open file crash notice renders as a calm startup notice")
    }

    @MainActor
    func testWaveformExtractorNeverTouchesReleasedImportOutsideLeaseAndQueuedSharePreservesActiveWaveform() async throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }

        let tempWAV = FileManager.default.temporaryDirectory.appendingPathComponent("released-wf-\(UUID().uuidString).m4a")
        try Data("not-valid-m4a-bytes".utf8).write(to: tempWAV)
        let imported = try store.registerImport(url: tempWAV, origin: OpusSchemeHandler.origin)
        store.releaseImport(token: imported.token)
        try? FileManager.default.removeItem(at: tempWAV)

        let peaksAfterRelease = await OpusWaveformExtractor.extractPeaks(
            token: imported.token,
            fileStore: store,
            fileURL: tempWAV,
            securityScoped: true,
            barCount: 32
        )
        XCTAssertTrue(peaksAfterRelease.isEmpty, "Released import token must return empty peaks immediately without touching fileURL")

        // Verify queued file arrival while on Done preserves active waveform peaks until promoted
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("QueuedWaveformBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        session.controlStore.markPageReady()
        let activePeaks: [Float] = [0.25, 0.75, 0.5, 0.9]
        let doneState = ControlStateSnapshot(
            revision: 1,
            values: ["output.convert": .bool(true)],
            phase: "done",
            busy: false,
            dirty: false,
            canUndo: false,
            canRedo: false,
            canConvert: true,
            canSave: true,
            canShare: true,
            progress: 1.0,
            progressText: "",
            statusText: "",
            statusKind: "",
            configSummary: "",
            fixedSummary: "",
            trimmedSummary: "",
            outputSummary: "",
            trimStatus: "",
            artworkStatus: "",
            formatStatus: "",
            saveStatus: "",
            hasQueuedFile: true,
            scanDirection: 0,
            artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree,
            background: .idle,
            document: ControlDocumentSummary(
                name: "First",
                sourceName: "First.wav",
                codec: "WAV",
                sampleRate: 48_000,
                sourceChannels: 2,
                size: 4096,
                duration: 1.0,
                outputName: "First.opus",
                outputBytes: 1024,
                outputToken: "0123456789abcdef0123456789abcdef"
            )
        )
        session.controlStore.applyState(doneState)
        session.controlStore.setWaveformPeaks(activePeaks)

        let queuedURL = FileManager.default.temporaryDirectory.appendingPathComponent("queued-wf-\(UUID().uuidString).wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.5, sampleRate: 48_000).write(to: queuedURL)
        defer { try? FileManager.default.removeItem(at: queuedURL) }

        try session.importExternalFileURL(queuedURL, preferredName: "Queued.wav", securityScoped: false, extractWaveform: true)
        XCTAssertEqual(session.controlStore.waveformPeaks, activePeaks, "Queued import behind Done must not wipe active file waveform")
    }

    @MainActor
    func testConversionFingerprintDetectsSameLengthPngArtworkChangeConvertToggleAndVoiceOverLiveAnnouncements() {
        let store = ControlStore()
        let artA = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAA1JREFUGFdj+P///38ACfsD/QVDRcoAAAAASUVORK5CYII="
        let artB = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAAAXNSR0IArs4c6QAAAA1JREFUGFdjYGBg+A8AAQQBAHAgZQsAAAAASUVORK5CYII="
        XCTAssertEqual(artA.count, artB.count, "Fixture PNG data URLs share identical length and 24-character prefix")
        XCTAssertEqual(String(artA.prefix(24)), String(artB.prefix(24)))

        func snapshot(revision: Int, phase: String, convertOn: Bool = true, progress: Double? = 0, art: String = "", statusText: String = "", statusKind: String = "") -> ControlStateSnapshot {
            ControlStateSnapshot(
                revision: revision,
                values: ["output.convert": .bool(convertOn), "format": .string("opus")],
                phase: phase,
                busy: phase == "converting" || phase == "inspecting",
                dirty: false,
                canUndo: false,
                canRedo: false,
                canConvert: true,
                canSave: phase == "done",
                canShare: phase == "done",
                progress: progress,
                progressText: "",
                statusText: statusText,
                statusKind: statusKind,
                configSummary: "",
                fixedSummary: "",
                trimmedSummary: "",
                outputSummary: "",
                trimStatus: "",
                artworkStatus: "",
                formatStatus: "",
                saveStatus: "",
                hasQueuedFile: false,
                scanDirection: 0,
                artworkDataUrl: art,
                pro: ControlProState(unlocked: true, pending: false),
                pricing: .defaultFree,
                background: .idle,
                document: ControlDocumentSummary(
                    name: "Song",
                    sourceName: "Song.wav",
                    codec: "WAV",
                    sampleRate: 48_000,
                    sourceChannels: 2,
                    size: 4096,
                    duration: 4.0,
                    outputName: "Song.opus",
                    outputBytes: phase == "done" ? 1024 : 0,
                    outputToken: phase == "done" ? "tok1" : ""
                )
            )
        }

        store.applyState(snapshot(revision: 1, phase: "inspecting"))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Reading file.")

        store.applyState(snapshot(revision: 2, phase: "ready", art: artA))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "File ready to convert.")

        store.applyState(snapshot(revision: 3, phase: "converting", progress: 0.02, art: artA))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Conversion started.")

        store.applyState(snapshot(revision: 4, phase: "converting", progress: 0.14, art: artA))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "10% converted.")

        store.applyState(snapshot(revision: 5, phase: "converting", progress: 0.53, art: artA))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "50% converted.")

        store.applyState(snapshot(revision: 6, phase: "done", progress: 1.0, art: artA))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Conversion complete. Ready to save.")
        XCTAssertFalse(store.hasSettingsChangedSinceCompletion)

        // Replacing PNG cover art with another same-length PNG marks settings changed on Done
        store.applyState(snapshot(revision: 7, phase: "done", progress: 1.0, art: artB))
        XCTAssertTrue(store.hasSettingsChangedSinceCompletion, "Same-length PNG artwork replacement must update fingerprint")

        // Resetting back to artA clears diff, and toggling output.convert off triggers diff
        store.applyState(snapshot(revision: 8, phase: "done", convertOn: true, progress: 1.0, art: artA))
        XCTAssertFalse(store.hasSettingsChangedSinceCompletion)
        store.applyState(snapshot(revision: 9, phase: "done", convertOn: false, progress: 1.0, art: artA))
        XCTAssertTrue(store.hasSettingsChangedSinceCompletion, "Toggling output.convert must update fingerprint")

        // Copy-mode VoiceOver announcements
        var bucket = 0
        let copyStart = ControlStore.voiceOverAnnouncement(
            from: snapshot(revision: 10, phase: "ready", convertOn: false),
            to: snapshot(revision: 11, phase: "converting", convertOn: false),
            previousMilestoneBucket: &bucket
        )
        XCTAssertEqual(copyStart, "Saving file.")
        let copyDone = ControlStore.voiceOverAnnouncement(
            from: snapshot(revision: 11, phase: "converting", convertOn: false),
            to: snapshot(revision: 12, phase: "done", convertOn: false),
            previousMilestoneBucket: &bucket
        )
        XCTAssertEqual(copyDone, "Ready to save.")
    }

    @MainActor
    func testTrimControlsSeparateOverlappingVoiceOverHandleFramesAndShareExtensionScrollsInCompactHeight() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 360, height: 220))
        let railView = OpusTrimRailUIView(frame: CGRect(x: 0, y: 0, width: 320, height: 64))
        let spec = OpusTrimRail(
            duration: 100.0,
            trimStart: 50.0,
            trimEnd: 50.5,
            playhead: 50.0,
            peaks: [0.3, 0.7, 0.5, 0.8],
            isEnabled: true,
            onDragStart: { _, _ in },
            onDragMove: { _, _ in },
            onDragEnd: { _, _ in },
            onDragCancel: { _ in },
            onStep: { _, _ in },
            onJump: { _, _ in }
        )
        railView.configure(with: spec)
        window.addSubview(railView)
        railView.layoutIfNeeded()

        let elements = (railView.accessibilityElements as? [UIView]) ?? []
        XCTAssertEqual(elements.count, 2)
        if elements.count == 2 {
            let startAX = elements[0].accessibilityFrame
            let endAX = elements[1].accessibilityFrame
            XCTAssertGreaterThanOrEqual(startAX.width, 44)
            XCTAssertGreaterThanOrEqual(endAX.width, 44)
            XCTAssertLessThanOrEqual(startAX.maxX, endAX.minX + 0.5, "Close trim handles must expose non-overlapping VoiceOver hit frames")
        }
        railView.removeFromSuperview()

        let shareVC = ShareViewController()
        window.rootViewController = shareVC
        window.makeKeyAndVisible()
        shareVC.view.frame = window.bounds
        shareVC.view.layoutIfNeeded()
        XCTAssertTrue(shareVC.scrollView.isDescendant(of: shareVC.view))
        XCTAssertEqual(shareVC.doneButton.accessibilityIdentifier, "opus.shareDone")
        XCTAssertEqual(shareVC.statusLabel.accessibilityIdentifier, "opus.shareStatus")
    }

    func testStageFileStreamingCopiesMultiChunkFilesToExactEOFAndRejectsTruncatedRead() throws {
        let tempDir = try Self.makeTempDirectory("PosixStreamEOFTests")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let fifoURL = tempDir.appendingPathComponent("delayed-provider.pipe")
        XCTAssertEqual(Darwin.mkfifo(fifoURL.path, S_IRUSR | S_IWUSR), 0)
        let destURL = tempDir.appendingPathComponent("copied.bin")

        var expected = Data(count: 210_000)
        for idx in 0..<expected.count {
            expected[idx] = UInt8((idx * 31 + 7) & 0xFF)
        }
        let fifoPath = fifoURL.path
        let payloadToSend = expected
        DispatchQueue.global(qos: .userInitiated).async {
            let wfd = Darwin.open(fifoPath, O_WRONLY)
            guard wfd >= 0 else { return }
            defer { Darwin.close(wfd) }
            let step = 70_000
            var cursor = 0
            payloadToSend.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return }
                while cursor < payloadToSend.count {
                    let count = min(step, payloadToSend.count - cursor)
                    var sent = 0
                    while sent < count {
                        let n = Darwin.write(wfd, base.advanced(by: cursor + sent), count - sent)
                        if n < 0 {
                            if errno == EINTR { continue }
                            return
                        }
                        sent += n
                    }
                    cursor += count
                    Darwin.usleep(12_000)
                }
            }
        }

        let copiedBytes = try OpusSharedContainer.streamBytes(from: fifoURL, to: destURL)
        XCTAssertEqual(copiedBytes, Int64(expected.count))
        XCTAssertEqual(try Data(contentsOf: destURL), expected)

        let inboxRoot = tempDir.appendingPathComponent("SharedInbox", isDirectory: true)
        let wavURL = tempDir.appendingPathComponent("LongClip.wav")
        let wavData = Self.makeSineWav(durationSeconds: 2.5, sampleRate: 48_000)
        XCTAssertGreaterThan(wavData.count, OpusSharedContainer.chunkSize * 3)
        try wavData.write(to: wavURL)

        let staged = try OpusSharedContainer.stageFileStreaming(
            from: wavURL,
            preferredName: "LongClip.wav",
            mimeType: "audio/wav",
            typeIdentifier: UTType.wav.identifier,
            overrideRoot: inboxRoot
        )
        XCTAssertEqual(staged.byteCount, Int64(wavData.count))
        let stagedFileURL = inboxRoot.appendingPathComponent(staged.relativePath)
        XCTAssertEqual(try Data(contentsOf: stagedFileURL), wavData)
    }

    @MainActor
    func testCloudPlaceholderResolutionExactScopeCustodyAndBadPickPreservesDoneState() async throws {
        let tempDir = try Self.makeTempDirectory("CloudOpenAndAcquireBeforeReset")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let placeholderFLAC = tempDir.appendingPathComponent(".Studio Session.flac.icloud")
        let expectedFLAC = tempDir.appendingPathComponent("Studio Session.flac")
        XCTAssertEqual(OpusSharedContainer.resolvedCloudPlaceholderURL(placeholderFLAC), expectedFLAC)
        XCTAssertTrue(OpusSharedContainer.needsCloudMaterialization(placeholderFLAC))

        let protectedSidecar = tempDir.appendingPathComponent(".Purchased.m4p.icloud")
        XCTAssertThrowsError(try OpusSharedContainer.validateSupportedMedia(url: protectedSidecar)) { err in
            XCTAssertEqual(err as? OpusSharedContainerError, .protectedMedia("Purchased.m4p"))
        }
        let pdfSidecar = tempDir.appendingPathComponent(".Invoice.pdf.icloud")
        XCTAssertThrowsError(try OpusSharedContainer.validateSupportedMedia(url: pdfSidecar)) { err in
            XCTAssertEqual(err as? OpusSharedContainerError, .unsupportedFile("Invoice.pdf"))
        }

        let materializedWAV = tempDir.appendingPathComponent("FieldNote.wav")
        let wavBytes = Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000)
        try wavBytes.write(to: materializedWAV)
        let wavSidecar = tempDir.appendingPathComponent(".FieldNote.wav.icloud")
        let coordinated = try OpusSharedContainer.coordinateReadableMediaURL(wavSidecar)
        XCTAssertEqual(coordinated.standardizedFileURL, materializedWAV.standardizedFileURL)

        let session = try OpusSessionController(nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }

        session.controlStore.markPageReady()
        let doneSnapshot = ControlStateSnapshot(
            revision: 1,
            values: [:],
            phase: "done",
            busy: false,
            dirty: false,
            canUndo: false,
            canRedo: false,
            canConvert: true,
            canSave: true,
            canShare: true,
            progress: 1.0,
            progressText: "",
            statusText: "",
            statusKind: "",
            configSummary: "",
            fixedSummary: "",
            trimmedSummary: "",
            outputSummary: "",
            trimStatus: "",
            artworkStatus: "",
            formatStatus: "",
            saveStatus: "",
            hasQueuedFile: false,
            scanDirection: 0,
            artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false),
            pricing: .defaultFree,
            background: .idle,
            document: ControlDocumentSummary(
                name: "Finished",
                sourceName: "Finished.wav",
                codec: "WAV",
                sampleRate: 48_000,
                sourceChannels: 2,
                size: 48_000,
                duration: 12.0,
                outputName: "Finished.opus",
                outputBytes: 12_000,
                outputToken: "sealed-tok"
            )
        )
        session.controlStore.applyState(doneSnapshot)

        var invokedControls: [String] = []
        session.controlStore.sendInvokeToPage = { controlId, _ in
            invokedControls.append(controlId)
            return ControlInvokeReply(requestId: "test", ok: true, value: nil, reason: nil)
        }

        let badPDF = tempDir.appendingPathComponent("NotAudio.pdf")
        try Data("%PDF-1.7\n".utf8).write(to: badPDF)
        let emptyWAV = tempDir.appendingPathComponent("Empty.wav")
        try Data().write(to: emptyWAV)

        session.openPickedExternalFileURL(badPDF, alreadySecurityScoped: false)
        for _ in 0..<50 {
            if session.controlStore.nativeStatusOverride?.isError == true { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(invokedControls.isEmpty, "Unsupported pick must not invoke input.reset or wipe Done result")
        XCTAssertEqual(session.controlStore.state.phase, "done")

        session.controlStore.clearNativeStatus()
        session.openPickedExternalFileURL(emptyWAV, alreadySecurityScoped: false)
        for _ in 0..<50 {
            if session.controlStore.nativeStatusOverride?.isError == true { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertTrue(invokedControls.isEmpty, "Empty file pick must not invoke input.reset or wipe Done result")

        session.openPickedExternalFileURL(wavSidecar, alreadySecurityScoped: false)
        for _ in 0..<80 {
            if session.fileStore.activeImportCount == 1 { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        XCTAssertEqual(invokedControls, ["input.reset"], "Valid replacement pick resets Done only after validation succeeds")
        XCTAssertEqual(session.fileStore.activeImportCount, 1)
    }

    @MainActor
    func testPreviewPlaybackPausesOnInterruptionHeadphoneUnplugSceneResignAndIdleMediaResetRestoresAmbient() throws {
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)

        var previewInterruptCount = 0
        let obsId = audio.addPreviewInterruptionObserver {
            previewInterruptCount += 1
        }
        defer { audio.removePreviewInterruptionObserver(obsId) }

        audio.configurePreviewPlayback(active: true)
        XCTAssertTrue(audio.isPreviewPlaybackActive)
        XCTAssertEqual(backend.lastCategory, .playback)
        XCTAssertTrue(backend.lastOptions.contains(.mixWithOthers))
        XCTAssertFalse(audio.didTakeExclusiveAudioSession)

        audio.handleRouteChangeReasonRaw(AVAudioSession.RouteChangeReason.newDeviceAvailable.rawValue)
        XCTAssertTrue(audio.isPreviewPlaybackActive, "Connecting headphones during preview must not pause preview")
        XCTAssertEqual(previewInterruptCount, 0)

        audio.handleRouteChangeReasonRaw(AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue)
        XCTAssertFalse(audio.isPreviewPlaybackActive, "Unplugging headphones during preview must pause preview immediately")
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertTrue(backend.lastOptions.contains(.mixWithOthers))
        XCTAssertEqual(previewInterruptCount, 1)

        audio.configurePreviewPlayback(active: true)
        XCTAssertTrue(audio.isPreviewPlaybackActive)
        audio.handleInterruptionTypeRaw(AVAudioSession.InterruptionType.began.rawValue)
        XCTAssertFalse(audio.isPreviewPlaybackActive)
        XCTAssertNil(audio.consumePendingDisruption(), "Preview interruption must not fabricate a conversion failure")
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(previewInterruptCount, 2)

        center.post(name: AVAudioSession.mediaServicesWereResetNotification, object: nil)
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertTrue(backend.lastOptions.contains(.mixWithOthers))
        XCTAssertFalse(audio.didTakeExclusiveAudioSession)

        let session = try OpusSessionController(
            nativeMode: true,
            audioSessionCoordinator: audio,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }
        session.bridge.updateAudioSessionForControlInvoke(id: "trim.play", value: .bool(true))
        XCTAssertTrue(audio.isPreviewPlaybackActive)
        session.handleSceneWillResignActive()
        XCTAssertFalse(audio.isPreviewPlaybackActive)
        XCTAssertEqual(backend.lastCategory, .ambient)
    }

    func testWaveformExtractorParsesRF64Ds64DataSizeAndWalksLargeBWFPreamble() throws {
        let tempDir = try Self.makeTempDirectory("RF64Ds64AndBWFPreamble")
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let store = OpusFileStore()
        defer { store.releaseAll() }

        func putU16(_ value: UInt16) -> Data {
            var le = value.littleEndian
            return withUnsafeBytes(of: &le) { Data($0) }
        }
        func putU32(_ value: UInt32) -> Data {
            var le = value.littleEndian
            return withUnsafeBytes(of: &le) { Data($0) }
        }
        func putU64(_ value: UInt64) -> Data {
            var le = value.littleEndian
            return withUnsafeBytes(of: &le) { Data($0) }
        }

        let pcmFrames = 2_400
        let pcmByteCount = pcmFrames * 4
        var pcm = Data(count: pcmByteCount)
        pcm.withUnsafeMutableBytes { raw in
            guard let samples = raw.baseAddress?.bindMemory(to: Int16.self, capacity: pcmFrames * 2) else { return }
            for f in 0..<pcmFrames {
                let amp: Int16 = f < (pcmFrames / 2) ? 24_000 : 120
                let val: Int16 = (f % 2 == 0) ? amp : -amp
                samples[f * 2] = val.littleEndian
                samples[f * 2 + 1] = val.littleEndian
            }
        }

        let bextSize = 80_000
        let trailingListSize = 40_000
        var rf64 = Data()
        rf64.append(Data("RF64".utf8))
        rf64.append(putU32(UInt32.max))
        rf64.append(Data("WAVE".utf8))

        rf64.append(Data("ds64".utf8))
        rf64.append(putU32(28))
        rf64.append(putU64(UInt64(12 + 36 + 8 + bextSize + 24 + 8 + pcmByteCount + 8 + trailingListSize)))
        rf64.append(putU64(UInt64(pcmByteCount)))
        rf64.append(putU64(UInt64(pcmFrames)))
        rf64.append(putU32(0))

        rf64.append(Data("bext".utf8))
        rf64.append(putU32(UInt32(bextSize)))
        rf64.append(Data(repeating: 0, count: bextSize))

        rf64.append(Data("fmt ".utf8))
        rf64.append(putU32(16))
        rf64.append(putU16(1))
        rf64.append(putU16(2))
        rf64.append(putU32(48_000))
        rf64.append(putU32(48_000 * 4))
        rf64.append(putU16(4))
        rf64.append(putU16(16))

        rf64.append(Data("data".utf8))
        rf64.append(putU32(UInt32.max))
        rf64.append(pcm)

        rf64.append(Data("LIST".utf8))
        rf64.append(putU32(UInt32(trailingListSize)))
        rf64.append(Data(repeating: 0x7F, count: trailingListSize))

        let fileURL = tempDir.appendingPathComponent("BroadcastMaster.wav")
        try rf64.write(to: fileURL)

        let imported = try store.registerImport(url: fileURL, origin: OpusSchemeHandler.origin)
        let peaks = try XCTUnwrap(OpusWaveformExtractor.extractWavPeaks(token: imported.token, fileStore: store, barCount: 36))
        XCTAssertEqual(peaks.count, 36)

        let firstHalfMean = peaks[0..<18].reduce(0, +) / 18.0
        let secondHalfMean = peaks[18..<36].reduce(0, +) / 18.0
        XCTAssertGreaterThan(firstHalfMean, 0.85, "First half of PCM must reflect loud signal")
        XCTAssertLessThan(secondHalfMean, 0.20, "Second half must reflect quiet PCM tail rather than trailing LIST metadata chunk")
    }

    @MainActor
    func testBackgroundCoordinatorCompletesLateContinuedTaskAndSealFailureCleansUpDescriptor() throws {
        let coordinator = OpusBackgroundCoordinator()
        var didExpireCallbackRun = false
        _ = coordinator.beginConversion(
            fileName: "FastClip.wav",
            refreshStatusOverride: .available,
            submitOverride: { _ in },
            onExpire: { didExpireCallbackRun = true }
        )
        var idleCompleted = 0
        XCTAssertFalse(coordinator.completeLateContinuedTaskIfIdle { idleCompleted += 1 })
        XCTAssertEqual(idleCompleted, 0)

        let finished = coordinator.finishConversion(completed: true)
        XCTAssertFalse(finished.active)
        XCTAssertFalse(finished.expired)

        XCTAssertTrue(coordinator.completeLateContinuedTaskIfIdle { idleCompleted += 1 })
        XCTAssertEqual(idleCompleted, 1, "Late BGContinuedProcessingTask arriving after completion must complete immediately")

        coordinator.simulateExpirationForTesting()
        XCTAssertFalse(didExpireCallbackRun, "Late expiration after completed conversion must not fire cancel callback")
        XCTAssertFalse(coordinator.status.expired, "Completed conversion must not be overwritten by late background expiration")

        let store = OpusFileStore()
        defer { store.releaseAll() }
        let outputsDir = store.workspaceURL.appendingPathComponent("Outputs", isDirectory: true)

        let begun = try store.beginOutput(name: "Partial.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        _ = try store.writeOutputChunk(token: begun.token, offset: 0, data: Data([0x4F, 0x67, 0x67, 0x53]))

        XCTAssertThrowsError(try store.sealOutput(token: begun.token, expectedSize: 1024)) { err in
            XCTAssertEqual(err as? OpusFileStoreError, .incompleteOutput)
        }
        let remainingFiles = (try? FileManager.default.contentsOfDirectory(at: outputsDir, includingPropertiesForKeys: nil)) ?? []
        XCTAssertTrue(remainingFiles.isEmpty, "Failed sealOutput must remove partial output file from disk")
        XCTAssertEqual(store.sealedOutputCount, 0)
        XCTAssertThrowsError(try store.sealedOutputData(token: begun.token)) { err in
            XCTAssertEqual(err as? OpusFileStoreError, .unknownToken)
        }
    }

    func testIntakeRulesAttachmentSelectionCancellationAndErrorMapping() {
        XCTAssertEqual(OpusIntakeRules.selectAttachment([]), .unsupported(fileName: nil))
        XCTAssertNil(OpusIntakeRules.preferredDropItemIndex([]))

        let mixed: [OpusShareAttachmentDisposition] = [
            .unsupported(fileName: "Notes.pdf"),
            .protected(fileName: "Track.m4p"),
            .supported(typeIdentifier: "org.xiph.flac"),
            .supported(typeIdentifier: "public.mp3"),
        ]
        XCTAssertEqual(
            OpusIntakeRules.selectAttachment(mixed),
            .accepted(index: 2, typeIdentifier: "org.xiph.flac", ignoredCount: 3)
        )
        XCTAssertEqual(OpusIntakeRules.preferredDropItemIndex(mixed), 2)

        let rejectedWithDRM: [OpusShareAttachmentDisposition] = [
            .unsupported(fileName: "Receipt.pdf"),
            .protected(fileName: "Purchased.m4p"),
            .protected(fileName: "Second.m4p"),
        ]
        XCTAssertEqual(OpusIntakeRules.selectAttachment(rejectedWithDRM), .protected(fileName: "Purchased.m4p"))
        XCTAssertEqual(OpusIntakeRules.preferredDropItemIndex(rejectedWithDRM), 0)

        let onlyUnsupported: [OpusShareAttachmentDisposition] = [
            .unsupported(fileName: "Slide.key"),
            .unsupported(fileName: "Table.csv"),
        ]
        XCTAssertEqual(OpusIntakeRules.selectAttachment(onlyUnsupported), .unsupported(fileName: "Slide.key"))

        XCTAssertNil(OpusIntakeRules.intakeErrorMessage(for: CancellationError()))
        let userCanceled = NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError)
        XCTAssertNil(OpusIntakeRules.intakeErrorMessage(for: userCanceled))

        let diskFull = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
        XCTAssertEqual(
            OpusIntakeRules.intakeErrorMessage(for: diskFull),
            OpusSharedContainerError.streamWriteFailed.errorDescription
        )
        XCTAssertEqual(
            OpusIntakeRules.photosVideoErrorMessage(for: diskFull),
            OpusSharedContainerError.streamWriteFailed.errorDescription
        )
        XCTAssertEqual(
            OpusIntakeRules.photosVideoErrorMessage(for: OpusSharedContainerError.protectedMedia("Clip.movpkg")),
            OpusSharedContainerError.protectedMedia("Clip.movpkg").errorDescription
        )
        XCTAssertEqual(
            OpusIntakeRules.photosVideoErrorMessage(for: NSError(domain: "Test", code: 9)),
            "Opus Converter could not read that video from Photos."
        )
        XCTAssertEqual(
            OpusIntakeRules.artworkErrorMessage(fromPhotos: true),
            "Opus Converter could not read that image from Photos."
        )
        XCTAssertEqual(
            OpusIntakeRules.artworkErrorMessage(fromPhotos: false),
            "Opus Converter could not read that artwork image."
        )
        XCTAssertEqual(
            OpusIntakeRules.resolvedArtworkFileName(suggestedName: "AlbumCover", preparedFileName: "Cover.jpg"),
            "AlbumCover.jpg"
        )
        XCTAssertEqual(
            OpusIntakeRules.resolvedArtworkFileName(suggestedName: "AlbumCover.JPG", preparedFileName: "Cover.jpg"),
            "AlbumCover.JPG"
        )
        XCTAssertEqual(
            OpusIntakeRules.resolvedArtworkFileName(suggestedName: nil, preparedFileName: "Cover.png"),
            "Cover.png"
        )
        XCTAssertEqual(
            OpusIntakeRules.shareHostSavedNotice(fileName: "Memo.m4a"),
            "Saved to Opus Converter. Open Opus Converter to convert Memo.m4a."
        )

        XCTAssertTrue(OpusIntakeRules.resetsCompletedOutputBeforeExplicitOpen(isPageReady: true, phase: "done", isBusy: false))
        XCTAssertFalse(OpusIntakeRules.resetsCompletedOutputBeforeExplicitOpen(isPageReady: true, phase: "ready", isBusy: false))
        XCTAssertFalse(OpusIntakeRules.resetsCompletedOutputBeforeExplicitOpen(isPageReady: false, phase: "done", isBusy: false))

        XCTAssertFalse(OpusIntakeRules.queuesWaveformBehindActiveMedia(isPageReady: true, phase: "ready", isBusy: false, fromSharedInbox: false))
        XCTAssertTrue(OpusIntakeRules.queuesWaveformBehindActiveMedia(isPageReady: true, phase: "done", isBusy: false, fromSharedInbox: false))
        XCTAssertTrue(OpusIntakeRules.queuesWaveformBehindActiveMedia(isPageReady: true, phase: "ready", isBusy: false, fromSharedInbox: true))
    }

    func testPhaseAndButtonRulesAcrossAllPhasesCopyModeAndKeyCommands() {
        XCTAssertFalse(OpusPhaseRules.hasLoadedMedia(phase: "empty"))
        for loadedPhase in ["inspecting", "ready", "converting", "done"] {
            XCTAssertTrue(OpusPhaseRules.hasLoadedMedia(phase: loadedPhase))
        }
        XCTAssertTrue(OpusPhaseRules.isBusy(phase: "inspecting", busy: false))
        XCTAssertTrue(OpusPhaseRules.isBusy(phase: "converting", busy: false))
        XCTAssertTrue(OpusPhaseRules.isBusy(phase: "ready", busy: true))
        XCTAssertFalse(OpusPhaseRules.isBusy(phase: "ready", busy: false))
        XCTAssertTrue(OpusPhaseRules.hasCompletedOutput(phase: "done", canSave: true, canShare: false))
        XCTAssertFalse(OpusPhaseRules.hasCompletedOutput(phase: "done", canSave: false, canShare: false))
        XCTAssertTrue(OpusPhaseRules.isConvertEnabled(phase: "empty", convertToggle: false))
        XCTAssertFalse(OpusPhaseRules.isConvertEnabled(phase: "ready", convertToggle: false))
        XCTAssertTrue(OpusPhaseRules.dismissesOutputSettingsSheet(fromPhase: "empty", toPhase: "inspecting"))
        XCTAssertFalse(OpusPhaseRules.dismissesOutputSettingsSheet(fromPhase: "ready", toPhase: "done"))
        XCTAssertTrue(OpusPhaseRules.promotesQueuedFile(previouslyHadQueued: true, nextHasQueued: false, nextPhase: "inspecting"))
        XCTAssertFalse(OpusPhaseRules.promotesQueuedFile(previouslyHadQueued: true, nextHasQueued: true, nextPhase: "ready"))

        XCTAssertEqual(OpusPhaseRules.convertingHeading(isConvertEnabled: false, activeFormatLabel: "Opus"), "Saving")
        XCTAssertEqual(OpusPhaseRules.convertingHeading(isConvertEnabled: true, activeFormatLabel: "FLAC"), "Converting to FLAC")
        XCTAssertEqual(OpusPhaseRules.convertingHeading(isConvertEnabled: true, activeFormatLabel: nil), "Converting")
        XCTAssertNil(OpusPhaseRules.convertingTelemetry(progressText: "Converting locally"))
        XCTAssertEqual(OpusPhaseRules.convertingTelemetry(progressText: " 01:12 / 03:00 "), "01:12 / 03:00")
        XCTAssertEqual(OpusPhaseRules.clampedProgress(.nan).percent, 0)
        XCTAssertEqual(OpusPhaseRules.clampedProgress(0.429).percent, 42)
        XCTAssertEqual(OpusPhaseRules.savingsBadge(inputBytes: 1_000, outputBytes: 250), OpusSavingsBadge(text: "75% smaller", isSmaller: true))
        XCTAssertEqual(OpusPhaseRules.savingsBadge(inputBytes: 1_000, outputBytes: 1_200), OpusSavingsBadge(text: "20% larger", isSmaller: false))
        XCTAssertEqual(OpusPhaseRules.savingsBadge(inputBytes: 1_000, outputBytes: 1_002), OpusSavingsBadge(text: "Same size", isSmaller: false))

        XCTAssertNil(OpusPhaseRules.statusBanner(
            statusText: "Saved to Files.",
            isError: false,
            isInspecting: false,
            hasCompletedOutput: true,
            saveStatus: "Saved to Files."
        ))
        XCTAssertEqual(
            OpusPhaseRules.statusBanner(
                statusText: "Unsupported codec.",
                isError: true,
                isInspecting: false,
                hasCompletedOutput: false,
                saveStatus: nil
            ),
            .error("Unsupported codec.")
        )

        let convertingBar = OpusButtonRules.convertBarState(
            isConverting: true,
            hasLoadedMedia: true,
            isBusy: true,
            hasCompletedOutput: false,
            isConvertEnabled: true,
            settingsChanged: false,
            hasQueuedFile: false,
            activeFormatLabel: "Opus",
            convertControl: ("convert", false),
            cancelControl: ("cancel", true),
            resetControl: nil
        )
        XCTAssertEqual(convertingBar, .canceling(OpusPrimaryBarAction(
            controlId: "cancel",
            title: "Cancel",
            isProminent: false,
            isEnabled: true,
            accessibilityHint: "Stops the active conversion."
        )))

        let copyReadyBar = OpusButtonRules.convertBarState(
            isConverting: false,
            hasLoadedMedia: true,
            isBusy: false,
            hasCompletedOutput: false,
            isConvertEnabled: false,
            settingsChanged: false,
            hasQueuedFile: false,
            activeFormatLabel: "Opus",
            convertControl: ("convert", true),
            cancelControl: nil,
            resetControl: ("input.reset", true)
        )
        if case .ready(let readyAction) = copyReadyBar {
            XCTAssertEqual(readyAction.title, "Save")
            XCTAssertTrue(readyAction.isProminent)
        } else {
            XCTFail("Expected ready Save bar when Convert toggle is off")
        }

        let completedChangedBar = OpusButtonRules.convertBarState(
            isConverting: false,
            hasLoadedMedia: true,
            isBusy: false,
            hasCompletedOutput: true,
            isConvertEnabled: true,
            settingsChanged: true,
            hasQueuedFile: true,
            activeFormatLabel: "FLAC",
            convertControl: ("convert", true),
            cancelControl: nil,
            resetControl: ("input.reset", true)
        )
        if case .completed(let primary, let secondary) = completedChangedBar {
            XCTAssertEqual(primary.title, "Convert to FLAC")
            XCTAssertTrue(primary.isProminent)
            XCTAssertEqual(secondary?.title, "Shared File")
            XCTAssertEqual(secondary?.accessibilityLabel, "Convert Shared File")
        } else {
            XCTFail("Expected completed bar with updated format title and queued Shared File button")
        }

        let readyKeyCtx = OpusKeyCommandContext(
            hasLoadedMedia: true,
            isBusy: false,
            isConverting: false,
            isInspecting: false,
            isConvertEnabled: false,
            isPlaying: true,
            hasPresentedModal: false,
            hasActiveSheet: false,
            isEditingText: false,
            canOpen: true,
            canConvert: true,
            canCancel: false,
            canReset: true,
            canTogglePlay: true
        )
        let readyCommands = OpusButtonRules.availableKeyCommands(readyKeyCtx)
        XCTAssertEqual(readyCommands.map(\.title), ["Choose Audio", "Save", "Pause Audio"])

        let convertingKeyCtx = OpusKeyCommandContext(
            hasLoadedMedia: true,
            isBusy: true,
            isConverting: true,
            isInspecting: false,
            isConvertEnabled: true,
            isPlaying: false,
            hasPresentedModal: false,
            hasActiveSheet: false,
            isEditingText: false,
            canOpen: true,
            canConvert: false,
            canCancel: true,
            canReset: false,
            canTogglePlay: false
        )
        XCTAssertEqual(OpusButtonRules.availableKeyCommands(convertingKeyCtx).count, 2)
        XCTAssertEqual(OpusButtonRules.cancelOrDismissAction(convertingKeyCtx), .cancelConversion)
    }

    // MARK: - IOS-OPUS-REOPEN: Open-in-place file bookmark, stale refresh, silent clear, mid-convert recovery, and settings restore

    @MainActor
    func testOpenFileBookmarkSavedOnOpenRestoresFileAndSettingsAndClearsOnResetFinishAndNewFile() async throws {
        let tempDir = try Self.makeTempDirectory("OpenFileBookmarkLifecycle")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let sessionFileURL = tempDir.appendingPathComponent("ApplicationSupport/OpusConverter/open-file-session.json")
        let firstURL = tempDir.appendingPathComponent("First.wav")
        let secondURL = tempDir.appendingPathComponent("Second.wav")
        let stagedCopyURL = tempDir.appendingPathComponent("StagedFromPhotos.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 4.0, sampleRate: 48_000).write(to: firstURL)
        try Self.makeMinimalStereoSineWAV(durationSeconds: 3.0, sampleRate: 48_000).write(to: secondURL)
        try Self.makeMinimalStereoSineWAV(durationSeconds: 2.0, sampleRate: 48_000).write(to: stagedCopyURL)

        // 1. Bookmark saved on open, settings persisted as edited, and preserved across background termination (tearDown)
        let store1 = OpusOpenFileStore(storageURL: sessionFileURL)
        let session1 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store1
        )
        try await session1.waitUntilEngineReady()

        try session1.importExternalFileURL(firstURL, preferredName: "First.wav", securityScoped: true, extractWaveform: false)
        XCTAssertTrue(FileManager.default.fileExists(atPath: sessionFileURL.path), "Bookmark record must be saved on open")
        let savedOnOpen = try XCTUnwrap(store1.load())
        XCTAssertEqual(savedOnOpen.preferredName, "First.wav")
        XCTAssertFalse(savedOnOpen.bookmarkData.isEmpty)
        let resolvedOnOpen = try OpusBookmarkOperations.live.resolveBookmark(savedOnOpen.bookmarkData)
        XCTAssertEqual(resolvedOnOpen.url.standardizedFileURL, firstURL.standardizedFileURL)

        try await Self.waitUntilReady(session1, named: "First.wav")

        let fmtReply = await session1.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(fmtReply.ok)
        let rateReply = await session1.controlStore.invoke("bitrate", value: .string("192000"))
        XCTAssertTrue(rateReply.ok)
        let chReply = await session1.controlStore.invoke("channels", value: .string("1"))
        XCTAssertTrue(chReply.ok)
        let startReply = await session1.controlStore.invoke("trim.start", value: .number(0.5))
        XCTAssertTrue(startReply.ok)
        let endReply = await session1.controlStore.invoke("trim.end", value: .number(3.25))
        XCTAssertTrue(endReply.ok)
        let titleReply = await session1.controlStore.invoke("meta.title", value: .string("Morning Field Recording"))
        XCTAssertTrue(titleReply.ok)

        let savedWithSettings = try XCTUnwrap(store1.load())
        let persistedSettings = try XCTUnwrap(savedWithSettings.settings)
        XCTAssertEqual(persistedSettings.outputConvert, true)
        XCTAssertEqual(persistedSettings.format, "mp3")
        XCTAssertEqual(persistedSettings.bitrate, "192000")
        XCTAssertEqual(persistedSettings.channels, "1")
        XCTAssertEqual(persistedSettings.trimStart ?? -1, 0.5, accuracy: 0.01)
        XCTAssertEqual(persistedSettings.trimEnd ?? -1, 3.25, accuracy: 0.01)
        XCTAssertEqual(persistedSettings.editedMetadata["meta.title"], "Morning Field Recording")

        session1.tearDown()
        XCTAssertTrue(FileManager.default.fileExists(atPath: sessionFileURL.path), "Terminating the session must keep the saved bookmark on disk")

        // 2. Relaunch restores the file and every saved setting automatically with no prompt and no preview playback
        let store2 = OpusOpenFileStore(storageURL: sessionFileURL)
        let session2 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store2,
            loadEngineImmediately: false
        )
        defer { session2.tearDown() }

        session2.restorePersistedOpenFileIfNeeded()
        session2.startLoadingEnginePageAsync()
        await session2.waitForOpenFileRestoreIfNeeded()

        XCTAssertEqual(session2.controlStore.state.phase, "ready")
        XCTAssertEqual(session2.controlStore.state.document.name, "First.wav")
        XCTAssertEqual(session2.controlStore.stringValue(for: "format"), "mp3")
        XCTAssertEqual(session2.controlStore.stringValue(for: "bitrate"), "192000")
        XCTAssertEqual(session2.controlStore.stringValue(for: "channels"), "1")
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.start"), 0.5, accuracy: 0.01)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.end"), 3.25, accuracy: 0.01)
        XCTAssertEqual(session2.controlStore.stringValue(for: "meta.title"), "Morning Field Recording")
        XCTAssertFalse(session2.controlStore.boolValue(for: "trim.play"), "Launch restore must not start unsolicited preview audio")
        XCTAssertFalse(session2.controlStore.effectiveStatusIsError)

        // 3. Opening another open-in-place file replaces the bookmark and resets per-file trim settings
        session2.openPickedExternalFileURL(secondURL, alreadySecurityScoped: false)
        try await Self.waitUntilReady(session2, named: "Second.wav")
        let replacedRecord = try XCTUnwrap(store2.load())
        XCTAssertEqual(replacedRecord.preferredName, "Second.wav")
        let resolvedReplaced = try OpusBookmarkOperations.live.resolveBookmark(replacedRecord.bookmarkData)
        XCTAssertEqual(resolvedReplaced.url.standardizedFileURL, secondURL.standardizedFileURL)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.start"), 0.0, accuracy: 0.01)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.end"), 3.0, accuracy: 0.05)

        // 4. Opening a staged non-in-place file (such as Photos video or Inbox copy) clears the previous in-place bookmark
        try session2.importExternalFileURL(
            stagedCopyURL,
            preferredName: "StagedFromPhotos.wav",
            securityScoped: false,
            deleteWhenReleased: true,
            extractWaveform: false
        )
        XCTAssertNil(store2.load(), "Opening a non-in-place staged file must clear the prior bookmark")
        try await Self.waitUntilReady(session2, named: "StagedFromPhotos.wav")

        // 5. Resetting (Close File / New File via input.reset) clears the bookmark immediately
        try session2.importExternalFileURL(firstURL, preferredName: "First.wav", securityScoped: true, extractWaveform: false)
        try await Self.waitUntilReady(session2, named: "First.wav")
        XCTAssertNotNil(store2.load())

        let resetReply = await session2.controlStore.invoke("input.reset")
        XCTAssertTrue(resetReply.ok)
        XCTAssertNil(store2.load(), "Bookmark must be cleared when the person resets")
        XCTAssertFalse(FileManager.default.fileExists(atPath: sessionFileURL.path))

        // 6. Finishing (completing Save/Share export) clears the bookmark, while canceling the export sheet preserves it
        try session2.importExternalFileURL(secondURL, preferredName: "Second.wav", securityScoped: true, extractWaveform: false)
        try await Self.waitUntilReady(session2, named: "Second.wav")
        XCTAssertNotNil(store2.load())

        let convReply = await session2.controlStore.invoke("convert")
        XCTAssertTrue(convReply.ok)
        XCTAssertEqual(session2.controlStore.state.phase, "done")
        XCTAssertNotNil(store2.load(), "Bookmark remains until the person finishes saving or sharing the output")

        var shouldCompleteExport = false
        session2.bridge.onExportRequested = { _, _, _, _ in
            shouldCompleteExport
        }
        let canceledExport = await session2.controlStore.invoke("save")
        XCTAssertFalse(canceledExport.ok)
        XCTAssertNotNil(store2.load(), "Canceling Save must not discard the open file bookmark")

        shouldCompleteExport = true
        let finishedExport = await session2.controlStore.invoke("save")
        XCTAssertTrue(finishedExport.ok)
        XCTAssertNil(store2.load(), "Completing Save clears the open file bookmark")
    }

    @MainActor
    func testStaleBookmarkRefreshesWhileSecurityScopeIsOpenAndRestoresMovedFileWithCopySettings() async throws {
        let tempDir = try Self.makeTempDirectory("StaleBookmarkRefresh")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let sessionFileURL = tempDir.appendingPathComponent("open-file-session.json")
        let originalURL = tempDir.appendingPathComponent("BeforeRename.wav")
        let movedURL = tempDir.appendingPathComponent("AfterRename.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 2.0, sampleRate: 48_000).write(to: originalURL)

        let driver = OpusBookmarkTestDriver()
        let store1 = OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations)
        let session1 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store1
        )
        try await session1.waitUntilEngineReady()

        let grantedScope = driver.operations.startAccess(originalURL)
        XCTAssertTrue(grantedScope)
        try session1.importExternalFileURL(
            originalURL,
            preferredName: "BeforeRename.wav",
            securityScoped: false,
            alreadySecurityScoped: grantedScope,
            securityScopeURL: originalURL,
            extractWaveform: false
        )
        try await Self.waitUntilReady(session1, named: "BeforeRename.wav")

        let copyOff = await session1.controlStore.invoke("output.convert", value: .bool(false))
        XCTAssertTrue(copyOff.ok)
        let trimStartReply = await session1.controlStore.invoke("trim.start", value: .number(0.25))
        XCTAssertTrue(trimStartReply.ok)
        let trimEndReply = await session1.controlStore.invoke("trim.end", value: .number(1.75))
        XCTAssertTrue(trimEndReply.ok)

        let initialBookmark = try XCTUnwrap(store1.load()?.bookmarkData)
        session1.tearDown()

        // Rename the file on disk and force stale detection to verify refresh under active security scope
        try FileManager.default.moveItem(at: originalURL, to: movedURL)
        driver.forceNextResolveStale = true
        let mintCountBeforeLaunch = driver.mintCount

        let store2 = OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations)
        let session2 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store2,
            loadEngineImmediately: false
        )
        session2.restorePersistedOpenFileIfNeeded()
        session2.startLoadingEnginePageAsync()
        await session2.waitForOpenFileRestoreIfNeeded()

        XCTAssertGreaterThan(driver.mintCount, mintCountBeforeLaunch, "Stale bookmark must mint a refreshed bookmark on launch")
        XCTAssertTrue(driver.mintedWhileScopeActive, "Refreshed bookmark must be minted while security-scoped access is open")
        XCTAssertEqual(driver.activeScopeCount, 1, "Restored file must hold one active security-scoped access grant")

        let refreshedRecord = try XCTUnwrap(store2.load())
        XCTAssertNotEqual(refreshedRecord.bookmarkData, initialBookmark, "Stale bookmark data on disk must be replaced")
        XCTAssertEqual(refreshedRecord.preferredName, "AfterRename.wav")
        let reResolved = try OpusBookmarkOperations.live.resolveBookmark(refreshedRecord.bookmarkData)
        XCTAssertFalse(reResolved.isStale, "Refreshed Foundation bookmark must no longer be stale")
        XCTAssertEqual(reResolved.url.standardizedFileURL, movedURL.standardizedFileURL)

        XCTAssertEqual(session2.controlStore.state.phase, "ready")
        XCTAssertEqual(session2.controlStore.state.document.name, "AfterRename.wav")
        XCTAssertFalse(session2.controlStore.boolValue(for: "output.convert"), "Convert-off packet-copy mode must restore")
        XCTAssertEqual(session2.controlStore.control("convert")?.label, "Save")
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.start"), 0.25, accuracy: 0.01)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.end"), 1.75, accuracy: 0.01)

        session2.tearDown()
        XCTAssertEqual(driver.activeScopeCount, 0, "Releasing the restored session must balance stopAccessingSecurityScopedResource")
    }

    @MainActor
    func testMissingFileAndRefusedSecurityScopeClearBookmarkSilentlyWithNoError() async throws {
        let tempDir = try Self.makeTempDirectory("MissingAndRefusedBookmark")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let sessionFileURL = tempDir.appendingPathComponent("open-file-session.json")
        let vanishingURL = tempDir.appendingPathComponent("Vanishing.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 1.0, sampleRate: 48_000).write(to: vanishingURL)

        // 1. Missing file on launch: clears bookmark silently and leaves Empty start screen with zero error
        let store1 = OpusOpenFileStore(storageURL: sessionFileURL)
        XCTAssertTrue(store1.saveOpening(
            scopeURL: vanishingURL,
            readableURL: vanishingURL,
            preferredName: "Vanishing.wav",
            securityScoped: false
        ))
        XCTAssertNotNil(store1.load())
        try FileManager.default.removeItem(at: vanishingURL)

        let missingSession = try OpusSessionController(
            nativeMode: true,
            openFileStore: OpusOpenFileStore(storageURL: sessionFileURL),
            loadEngineImmediately: false
        )
        defer { missingSession.tearDown() }

        missingSession.restorePersistedOpenFileIfNeeded()
        missingSession.startLoadingEnginePageAsync()
        await missingSession.waitForOpenFileRestoreIfNeeded()
        try await missingSession.waitUntilEngineReady()

        XCTAssertNil(missingSession.openFileStore?.load(), "Missing file bookmark must be cleared on launch")
        XCTAssertFalse(FileManager.default.fileExists(atPath: sessionFileURL.path))
        XCTAssertEqual(missingSession.controlStore.state.phase, "empty")
        XCTAssertFalse(missingSession.controlStore.effectiveStatusIsError)
        XCTAssertTrue((missingSession.controlStore.effectiveStatusText ?? "").isEmpty, "Missing file must show start screen with no error")

        // 2. Refused security-scoped access on launch: clears bookmark silently and leaves Empty start screen with no error
        let refusedURL = tempDir.appendingPathComponent("RefusedScope.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 1.0, sampleRate: 48_000).write(to: refusedURL)

        let driver = OpusBookmarkTestDriver()
        let seedStore = OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations)
        XCTAssertTrue(seedStore.saveOpening(
            scopeURL: refusedURL,
            readableURL: refusedURL,
            preferredName: "RefusedScope.wav",
            securityScoped: true
        ))
        driver.allowStartAccess = false

        let refusedSession = try OpusSessionController(
            nativeMode: true,
            openFileStore: OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations),
            loadEngineImmediately: false
        )
        defer { refusedSession.tearDown() }

        refusedSession.restorePersistedOpenFileIfNeeded()
        refusedSession.startLoadingEnginePageAsync()
        await refusedSession.waitForOpenFileRestoreIfNeeded()
        try await refusedSession.waitUntilEngineReady()

        XCTAssertNil(refusedSession.openFileStore?.load(), "Refused security-scoped bookmark must be cleared on launch")
        XCTAssertEqual(driver.activeScopeCount, 0)
        XCTAssertEqual(refusedSession.controlStore.state.phase, "empty")
        XCTAssertFalse(refusedSession.controlStore.effectiveStatusIsError)
        XCTAssertTrue((refusedSession.controlStore.effectiveStatusText ?? "").isEmpty, "Refused access must show start screen with no error")
    }

    @MainActor
    func testMidConversionTerminationSweepsHalfWrittenOutputAndRestoresFileReadyToConvertAgain() async throws {
        let tempDir = try Self.makeTempDirectory("MidConvertReopen")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let tempRoot = tempDir.appendingPathComponent("TempWorkspaces", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        let sessionFileURL = tempDir.appendingPathComponent("open-file-session.json")
        let lectureURL = tempDir.appendingPathComponent("Lecture.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 2.0, sampleRate: 48_000).write(to: lectureURL)

        // Simulate Session 1 opening Lecture.wav, setting MP3 160 kb/s and trim [0.2, 1.8], and getting terminated mid-conversion
        let killedWorkspace = tempRoot.appendingPathComponent("OpusFileStore-killed-run", isDirectory: true)
        let killedFileStore = OpusFileStore(workspaceURL: killedWorkspace)
        let store1 = OpusOpenFileStore(storageURL: sessionFileURL)
        let session1 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store1
        )
        try await session1.waitUntilEngineReady()

        try session1.importExternalFileURL(lectureURL, preferredName: "Lecture.wav", securityScoped: true, extractWaveform: false)
        try await Self.waitUntilReady(session1, named: "Lecture.wav")

        let fmtReply = await session1.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(fmtReply.ok)
        let rateReply = await session1.controlStore.invoke("bitrate", value: .string("160000"))
        XCTAssertTrue(rateReply.ok)
        let trimS = await session1.controlStore.invoke("trim.start", value: .number(0.2))
        XCTAssertTrue(trimS.ok)
        let trimE = await session1.controlStore.invoke("trim.end", value: .number(1.8))
        XCTAssertTrue(trimE.ok)

        // Write an unsealed half-written output chunk in the previous process's OpusFileStore workspace
        let inFlight = try killedFileStore.beginOutput(name: "Lecture.mp3", mime: "audio/mpeg", origin: OpusSchemeHandler.origin)
        try killedFileStore.writeOutputChunk(token: inFlight.token, offset: 0, data: Data("ID3-half-written-partial".utf8))
        let killedOutputsDir = killedWorkspace.appendingPathComponent("Outputs", isDirectory: true)
        let partialFilesBefore = try FileManager.default.contentsOfDirectory(atPath: killedOutputsDir.path)
        XCTAssertEqual(partialFilesBefore.count, 1)

        // Simulate abrupt SIGKILL termination: session1 tears down without clearing bookmark, and killedWorkspace loses process registration
        session1.tearDown()
        OpusFileStore.unregisterActiveWorkspace(killedWorkspace)
        XCTAssertTrue(FileManager.default.fileExists(atPath: killedOutputsDir.path))

        // App relaunch: sweeps dead workspaces immediately (minimumAgeSeconds: 0) while preserving active session2 workspace
        let session2 = try OpusSessionController(
            nativeMode: true,
            openFileStore: OpusOpenFileStore(storageURL: sessionFileURL),
            loadEngineImmediately: false
        )
        defer {
            session2.tearDown()
            killedFileStore.releaseAll()
        }

        let swept = OpusFileStore.sweepStaleWorkspaces(
            in: tempRoot,
            excluding: OpusFileStore.activeWorkspaceURLs(),
            minimumAgeSeconds: 0
        )
        XCTAssertEqual(swept, 1, "Immediate launch sweep must remove half-written outputs from terminated mid-conversion run")
        XCTAssertFalse(FileManager.default.fileExists(atPath: killedWorkspace.path))

        session2.restorePersistedOpenFileIfNeeded()
        session2.startLoadingEnginePageAsync()
        await session2.waitForOpenFileRestoreIfNeeded()

        XCTAssertEqual(session2.controlStore.state.phase, "ready", "File must return in ready phase, never converting or half-done")
        XCTAssertFalse(session2.controlStore.isConverting)
        XCTAssertFalse(session2.controlStore.hasCompletedOutput)
        XCTAssertTrue((session2.controlStore.state.document.outputToken ?? "").isEmpty)
        XCTAssertEqual(session2.fileStore.sealedOutputCount, 0)
        XCTAssertEqual(session2.controlStore.state.document.name, "Lecture.wav")
        XCTAssertEqual(session2.controlStore.stringValue(for: "format"), "mp3")
        XCTAssertEqual(session2.controlStore.stringValue(for: "bitrate"), "160000")
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.start"), 0.2, accuracy: 0.01)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.end"), 1.8, accuracy: 0.01)

        // Converting again from the restored ready state produces a complete valid MP3
        let convertAgain = await session2.controlStore.invoke("convert")
        XCTAssertTrue(convertAgain.ok)
        XCTAssertEqual(session2.controlStore.state.phase, "done")
        let sealedToken = try XCTUnwrap(session2.controlStore.state.document.outputToken)
        let sealedMP3 = try session2.fileStore.sealedOutputData(token: sealedToken)
        XCTAssertEqual(sealedMP3.name, "Lecture.mp3")
        XCTAssertGreaterThan(sealedMP3.data.count, 128)
    }

    /// Thread.isMainThread is unavailable in async code; a synchronous helper reads it where the work runs.
    nonisolated private static func isOffMainThread() -> Bool {
        !Thread.isMainThread
    }

    func testDeferredSchemeHandlerVerifiesOffMainThreadAndPrunesCanceledTaskMarkers() async throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store, startImmediately: false)
        defer {
            handler.stop()
            store.releaseAll()
        }

        XCTAssertFalse(handler.isReady)
        XCTAssertFalse(handler.hasCachedHtmlAsset)

        let verifiedOffMain = try await Task.detached(priority: .userInitiated) { () throws -> Bool in
            let offMain = Self.isOffMainThread()
            try handler.ensureReady()
            return offMain
        }.value

        XCTAssertTrue(verifiedOffMain, "Opus.html disk read and SHA-256 verification must run off the main thread")
        XCTAssertTrue(handler.isReady)
        XCTAssertTrue(handler.hasCachedHtmlAsset)

        for _ in 0..<40 {
            let task = MockOpusURLSchemeTask(request: URLRequest(url: handler.pageURL))
            handler.startTask(task)
            handler.stopTask(task)
        }

        let deadline = Date().addingTimeInterval(3.0)
        while handler.trackedStoppedTaskCount > 0 && Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(handler.trackedStoppedTaskCount, 0, "Early-canceled scheme tasks must prune stoppedTaskIds on ioQueue")

        let (htmlData, response) = try await performSchemeGet(handler, url: handler.pageURL)
        XCTAssertEqual(response.statusCode, 200)
        XCTAssertEqual(htmlData.count, handler.manifest.html.bytes)
    }

    func testZeroByteFileProviderPlaceholderOpensInsideCoordinatorAndTruncatedImportRangeFails() async throws {
        let tempDir = try Self.makeTempDirectory("CoordinatedPlaceholderAndTruncation")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        defer {
            handler.stop()
            store.releaseAll()
        }

        // 1. 0-byte File Provider placeholder whose materialized snapshot vanishes as soon as NSFileCoordinator's reader block exits.
        let placeholderURL = tempDir.appendingPathComponent("CloudInterview.wav")
        try Data().write(to: placeholderURL)
        let wavBytes = Self.makeSineWav(durationSeconds: 0.3, sampleRate: 48_000)

        var coordinatedCount = 0
        let opened = try OpusSharedContainer.openCoordinatedReadableMedia(
            placeholderURL,
            preferredName: "CloudInterview.wav",
            typeIdentifier: nil
        ) { targetURL, reader in
            coordinatedCount += 1
            let attrs = try FileManager.default.attributesOfItem(atPath: targetURL.path)
            XCTAssertEqual((attrs[.size] as? NSNumber)?.int64Value, 0, "Identity precheck must not reject 0-byte placeholders before coordination")
            let transientSnapshot = tempDir.appendingPathComponent("provider-snapshot.wav")
            try wavBytes.write(to: transientSnapshot)
            defer { try? FileManager.default.removeItem(at: transientSnapshot) }
            try reader(transientSnapshot)
        }
        XCTAssertEqual(coordinatedCount, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: opened.readableURL.path), "Snapshot unlinked on coordinator exit")

        let imported = try store.registerImport(
            url: opened.readableURL,
            preferredName: "CloudInterview.wav",
            mimeType: "audio/wav",
            origin: handler.origin,
            preopenedDescriptor: opened.fileDescriptor
        )
        let sliceURL = try XCTUnwrap(URL(string: "\(imported.nativeUrl)?start=0&end=\(wavBytes.count)"))
        let (servedBytes, sliceHTTP) = try await performSchemeGet(handler, url: sliceURL)
        XCTAssertEqual(sliceHTTP.statusCode, 200)
        XCTAssertEqual(servedBytes, wavBytes)

        // 2. DRM-protected file materialized inside coordination must close fd and throw protectedMedia.
        let drmPlaceholder = tempDir.appendingPathComponent("CloudTrack.m4a")
        try Data().write(to: drmPlaceholder)
        var fakeM4PHeader = Data([0x00, 0x00, 0x00, 0x18])
        fakeM4PHeader.append(Data("ftypM4P ".utf8))
        fakeM4PHeader.append(Data(repeating: 0, count: 12))
        XCTAssertThrowsError(
            try OpusSharedContainer.openCoordinatedReadableMedia(drmPlaceholder, preferredName: "CloudTrack.m4a") { _, reader in
                let drmSnap = tempDir.appendingPathComponent("drm-snap.m4a")
                try fakeM4PHeader.write(to: drmSnap)
                defer { try? FileManager.default.removeItem(at: drmSnap) }
                try reader(drmSnap)
            }
        ) { err in
            XCTAssertEqual(err as? OpusSharedContainerError, .protectedMedia("CloudTrack.m4a"))
        }

        // 3. External/cloud file truncated mid-read after import must return HTTP 500 instead of silent short 200.
        let externalFile = tempDir.appendingPathComponent("USBRecording.wav")
        let fullPayload = Self.patternBytes(count: 16_384, multiplier: 19)
        try fullPayload.write(to: externalFile)
        let usbImported = try store.registerImport(
            url: externalFile,
            preferredName: "USBRecording.wav",
            mimeType: "audio/wav",
            origin: handler.origin
        )
        XCTAssertEqual(Darwin.truncate(externalFile.path, 2_048), 0)

        let truncatedRangeURL = try XCTUnwrap(URL(string: "\(usbImported.nativeUrl)?start=4096&end=8192"))
        let (_, truncatedHTTP) = try await performSchemeGet(handler, url: truncatedRangeURL)
        XCTAssertEqual(truncatedHTTP.statusCode, 500, "Truncated external read must fail with 500 instead of returning empty 200 bytes")
    }

    func testWaveformExtractorHandlesInterleavedFourChannelSpatialAudioAndMultichannelCAFWithoutCrash() async throws {
        let tempRoot = try Self.makeTempDirectory("SpatialAudioWaveform")
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let quadLayout = try XCTUnwrap(AVAudioChannelLayout(layoutTag: kAudioChannelLayoutTag_Quadraphonic))
        let interleavedFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: 48_000,
            interleaved: true,
            channelLayout: quadLayout
        )
        let planarFormat = AVAudioFormat(
            commonFormat: .pcmFormatFloat32,
            sampleRate: 48_000,
            interleaved: false,
            channelLayout: quadLayout
        )

        let frameCount: AVAudioFrameCount = 512
        let interleavedBuf = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: interleavedFormat, frameCapacity: frameCount))
        let planarBuf = try XCTUnwrap(AVAudioPCMBuffer(pcmFormat: planarFormat, frameCapacity: frameCount))
        interleavedBuf.frameLength = frameCount
        planarBuf.frameLength = frameCount

        let interleavedPtr = try XCTUnwrap(interleavedBuf.floatChannelData)[0]
        let planarPtrs = try XCTUnwrap(planarBuf.floatChannelData)
        for frame in 0..<Int(frameCount) {
            for ch in 0..<4 {
                let sample = Float(sin(Double(frame * (ch + 1)) * 0.07)) * (0.25 + 0.15 * Float(ch))
                interleavedPtr[frame * 4 + ch] = sample
                planarPtrs[ch][frame] = sample
            }
        }

        let interleavedEnergy = try XCTUnwrap(OpusWaveformExtractor.measureFloatPCMBufferEnergy(interleavedBuf))
        let planarEnergy = try XCTUnwrap(OpusWaveformExtractor.measureFloatPCMBufferEnergy(planarBuf))
        XCTAssertEqual(interleavedEnergy, planarEnergy, accuracy: 0.0001)
        XCTAssertGreaterThan(interleavedEnergy, 0.1)

        // End-to-end 4-channel CAF file read through AVAudioFile fallback path (non-RIFF container).
        let cafURL = tempRoot.appendingPathComponent("SpatialCapture.caf")
        do {
            let writer = try AVAudioFile(
                forWriting: cafURL,
                settings: interleavedFormat.settings,
                commonFormat: .pcmFormatFloat32,
                interleaved: true
            )
            for _ in 0..<24 {
                try writer.write(from: interleavedBuf)
            }
        }

        let store = OpusFileStore()
        defer { store.releaseAll() }
        let peaks = await OpusWaveformExtractor.extractPeaks(token: "", fileStore: store, fileURL: cafURL, securityScoped: false, barCount: 32)
        XCTAssertEqual(peaks.count, 32)
        XCTAssertTrue(peaks.allSatisfy { $0.isFinite && $0 >= 0.06 && $0 <= 1.0 })
    }

    @MainActor
    func testOutputLimitDiscardsPartialFileExportHardLinkSurvivesRepeatedShareAndPresenterWaitsForTransientMenu() async throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }

        // 1. Exceeding the 1 GB output cap immediately closes and deletes the partial unsealed file in Outputs/.
        let begun = try store.beginOutput(name: "Huge.wav", mime: "audio/wav", origin: OpusSchemeHandler.origin)
        let firstChunk = Self.patternBytes(count: 65_536, multiplier: 11)
        _ = try store.writeOutputChunk(token: begun.token, offset: 0, data: firstChunk)
        let outputsDir = store.workspaceURL.appendingPathComponent("Outputs", isDirectory: true)
        XCTAssertEqual(((try? FileManager.default.contentsOfDirectory(atPath: outputsDir.path)) ?? []).count, 1)

        XCTAssertThrowsError(
            try store.writeOutputChunk(token: begun.token, offset: OpusFileStore.maxOutputBytes, data: Data([0x01]))
        ) { err in
            XCTAssertEqual(err as? OpusFileStoreError, .outputLimitExceeded)
        }
        XCTAssertEqual(((try? FileManager.default.contentsOfDirectory(atPath: outputsDir.path)) ?? []).count, 0, "Partial output file must be unlinked on limit exceeded")

        // 2. Repeated prepareNamedExportURL for the same filename preserves the live hard-link inode for in-flight AirDrop,
        // and releaseOutput cleans Exports/<token>.
        let okOut = try store.beginOutput(name: "AirDropTrack.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        let opusPayload = Data("OggS-airdrop-background-payload".utf8)
        _ = try store.writeOutputChunk(token: okOut.token, offset: 0, data: opusPayload)
        _ = try store.sealOutput(token: okOut.token, expectedSize: Int64(opusPayload.count))

        let export1 = try store.prepareNamedExportURL(token: okOut.token, preferredName: "AirDropTrack.opus")
        var st1 = Darwin.stat()
        XCTAssertEqual(Darwin.lstat(export1.path, &st1), 0)

        let export2 = try store.prepareNamedExportURL(token: okOut.token, preferredName: "AirDropTrack.opus")
        var st2 = Darwin.stat()
        XCTAssertEqual(Darwin.lstat(export2.path, &st2), 0)
        XCTAssertEqual(st1.st_ino, st2.st_ino, "Repeated export must keep the existing hard-link inode intact for background AirDrop")

        store.releaseOutput(token: okOut.token)
        XCTAssertFalse(FileManager.default.fileExists(atPath: export1.path))

        // 3. resolveAvailablePresenter waits briefly for a transient SwiftUI Menu to dismiss before presenting pickers.
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        let hostVC = UIViewController()
        window.rootViewController = hostVC
        window.makeKeyAndVisible()

        let session = try OpusSessionController(nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }
        session.presentingController = hostVC

        let transientMenuVC = UIViewController()
        transientMenuVC.modalPresentationStyle = .overFullScreen
        hostVC.present(transientMenuVC, animated: false)
        XCTAssertNotNil(hostVC.presentedViewController)

        Task { @MainActor in
            try? await Task.sleep(nanoseconds: 50_000_000)
            transientMenuVC.dismiss(animated: false)
        }
        let resolvedHost = await session.resolveAvailablePresenter()
        XCTAssertTrue(resolvedHost === hostVC, "Menu-triggered picker must wait briefly for transient menu dismissal")
    }

    @MainActor
    func testBackgroundExpirationRunsCleanupBeforeEndingAssertionAndMidConvertDisruptionSurvivesTrailingProgress() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("BgExpireAndDisruptionBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let bg = OpusBackgroundCoordinator()
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: false)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)

        var ordering: [String] = []
        bg.onWillEndUIAssertion = {
            ordering.append("end_ui_assertion")
        }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            backgroundCoordinator: bg,
            audioSessionCoordinator: audio,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        // 1. Start busy conversion + unsealed output, update progress to 42%, then expire background time.
        let unsealed = try session.fileStore.beginOutput(name: "InFlight.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        _ = try session.fileStore.writeOutputChunk(token: unsealed.token, offset: 0, data: Data("OggS-partial".utf8))

        let busyMsg: [String: Any] = [
            "id": "req-busy-1",
            "operation": "app.busy",
            "arguments": ["busy": true, "fileName": "Lecture.m4a", "progress": 0.42] as [String: Any],
        ]
        let busyRaw = try XCTUnwrap(String(data: try JSONSerialization.data(withJSONObject: busyMsg), encoding: .utf8))
        await session.bridge.handleRawMessage(busyRaw)

        XCTAssertEqual(bg.latestCompletedUnitCount, 420)
        XCTAssertTrue(audio.isConverting)

        // Attach an ordering observer to verify callbacks fire BEFORE UIApplication.endBackgroundTask.
        let extraOwner = UUID()
        _ = bg.beginConversion(fileName: "Lecture.m4a", refreshStatusOverride: .available, submitOverride: { _ in }, ownerId: extraOwner) {
            ordering.append("expire_callback")
        }

        ordering.removeAll()
        bg.simulateExpirationForTesting()

        if ordering.contains("end_ui_assertion") {
            let cbIndex = try XCTUnwrap(ordering.firstIndex(of: "expire_callback"))
            let endIndex = try XCTUnwrap(ordering.firstIndex(of: "end_ui_assertion"))
            XCTAssertLessThan(cbIndex, endIndex, "Expiration callbacks must run before releasing UIApplication background assertion")
        } else {
            XCTAssertEqual(ordering, ["expire_callback"])
        }
        XCTAssertFalse(audio.isConverting, "Background expiration must finish audioSessionCoordinator conversion ownership")
        XCTAssertFalse(UIApplication.shared.isIdleTimerDisabled)
        let outputsDir = session.fileStore.workspaceURL.appendingPathComponent("Outputs", isDirectory: true)
        XCTAssertEqual(((try? FileManager.default.contentsOfDirectory(atPath: outputsDir.path)) ?? []).count, 0, "Background expiration must abort unsealed outputs")

        // 2. Mid-convert phone call / audio disruption error banner survives trailing in-flight 'converting' progress snapshots,
        // and clears only when the user starts a fresh conversion.
        // Snapshot fields are constants, so each state is built whole.
        func snapshot(revision: Int, phase: String, busy: Bool) -> ControlStateSnapshot {
            ControlStateSnapshot(
                revision: revision, values: [:], phase: phase, busy: busy, dirty: false,
                canUndo: false, canRedo: false, canConvert: false, canSave: false, canShare: false,
                progress: 0.4, progressText: "", statusText: "", statusKind: "",
                configSummary: "", fixedSummary: "", trimmedSummary: "", outputSummary: "",
                trimStatus: "", artworkStatus: "", formatStatus: "", saveStatus: "",
                hasQueuedFile: false, scanDirection: 0, artworkDataUrl: "",
                pro: ControlProState(unlocked: true, pending: false), pricing: .defaultFree,
                background: .idle, document: .empty
            )
        }
        let convertingSnap1 = snapshot(revision: 10, phase: "converting", busy: true)
        session.controlStore.applyState(convertingSnap1)

        session.bridge.handleMidConvertAudioDisruption(.phoneCall(fileName: "Interview.m4a"))
        let disruptionBanner = try XCTUnwrap(session.controlStore.effectiveStatusText)
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)

        // Trailing progress update still in phase "converting" arrives from WebKit worker before cancel settles:
        let trailingProgress = snapshot(revision: 11, phase: "converting", busy: true)
        session.controlStore.applyState(trailingProgress)
        XCTAssertEqual(session.controlStore.effectiveStatusText, disruptionBanner, "Trailing converting progress must not wipe phone-call disruption message")
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)

        // Cancel settles back to "ready": banner remains visible so the user sees why conversion stopped.
        let readyAfterCancel = snapshot(revision: 12, phase: "ready", busy: false)
        session.controlStore.applyState(readyAfterCancel)
        XCTAssertEqual(session.controlStore.effectiveStatusText, disruptionBanner)

        // User taps Convert again ("ready" -> "converting"): banner clears cleanly.
        let restartedConvert = snapshot(revision: 13, phase: "converting", busy: true)
        session.controlStore.applyState(restartedConvert)
        XCTAssertNil(session.controlStore.nativeStatusOverride)
    }

    @MainActor
    func testWebContentTerminationRestoresPersistedOpenFileAndPendingShareBatchTakesPrecedenceOnColdLaunch() async throws {
        let tempRoot = try Self.makeTempDirectory("WebContentReopenAndSharePrecedence")
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let openInPlaceWAV = tempRoot.appendingPathComponent("StudioMaster.wav")
        try Self.makeSineWav(durationSeconds: 1.2, sampleRate: 48_000).write(to: openInPlaceWAV)

        let bookmarkDriver = OpusBookmarkTestDriver()
        let openStore = OpusOpenFileStore(
            storageURL: tempRoot.appendingPathComponent("open-file-session.json"),
            operations: bookmarkDriver.operations
        )
        let inboxRoot = tempRoot.appendingPathComponent("SharedInbox", isDirectory: true)

        // 1. Open file in place, edit settings, simulate background WebContent jetsam, and verify file + settings restore automatically.
        let session1 = try OpusSessionController(
            nativeMode: true,
            sharedInboxRootOverride: inboxRoot,
            openFileStore: openStore,
            loadEngineImmediately: true
        )
        defer { session1.tearDown() }
        try await session1.waitUntilEngineReady()

        try session1.importExternalFileURL(
            openInPlaceWAV,
            preferredName: "StudioMaster.wav",
            securityScoped: true,
            extractWaveform: false
        )
        for _ in 0..<400 {
            if session1.controlStore.state.phase == "ready" && !session1.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session1.controlStore.state.phase, "ready")
        _ = await session1.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(openStore.hasSavedRecord)

        session1.webViewWebContentProcessDidTerminate(session1.webView)
        XCTAssertTrue(openStore.hasSavedRecord, "Background WebContent jetsam must preserve open-file-session.json")

        for _ in 0..<400 {
            if session1.controlStore.state.phase == "ready"
                && !session1.controlStore.state.busy
                && session1.controlStore.state.values["format"]?.stringValue == "mp3" {
                break
            }
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session1.controlStore.state.phase, "ready")
        XCTAssertEqual(session1.controlStore.state.document.name, "StudioMaster.wav")
        XCTAssertEqual(session1.controlStore.state.values["format"]?.stringValue, "mp3")
        XCTAssertNil(session1.controlStore.nativeStatusOverride)

        // 2. Cold launch when Share Extension saved a batch while app was closed: new shared file must open instead of yesterday's bookmark.
        let sharedWAV = tempRoot.appendingPathComponent("FreshVoiceMemo.wav")
        try Self.makeSineWav(durationSeconds: 0.5, sampleRate: 48_000).write(to: sharedWAV)
        let staged = try OpusSharedContainer.stageFileStreaming(
            from: sharedWAV,
            preferredName: "FreshVoiceMemo.wav",
            mimeType: "audio/wav",
            typeIdentifier: UTType.wav.identifier,
            overrideRoot: inboxRoot
        )
        _ = try OpusSharedContainer.writeBatchManifest(items: [staged], ignoredCount: 0, overrideRoot: inboxRoot)
        XCTAssertTrue(OpusSharedContainer.hasPendingBatches(overrideRoot: inboxRoot))

        let session2 = try OpusSessionController(
            nativeMode: true,
            sharedInboxRootOverride: inboxRoot,
            openFileStore: openStore,
            loadEngineImmediately: false
        )
        defer { session2.tearDown() }

        session2.consumePendingSharedBatches()
        session2.restorePersistedOpenFileIfNeeded()
        session2.startLoadingEnginePageAsync()
        try await session2.waitUntilEngineReady()

        for _ in 0..<400 {
            if session2.controlStore.state.phase == "ready" && !session2.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session2.controlStore.state.document.name, "FreshVoiceMemo.wav", "Newly shared file must open first instead of yesterday's bookmark")
        XCTAssertFalse(openStore.hasSavedRecord, "Replacing idle state with shared file clears stale open-file bookmark")
    }

    @MainActor
    func testCloudOpenInCoalescesOffMainThreadWithoutWatchdogStallOrPersistedBookmarkRace() async throws {
        let tempRoot = try Self.makeTempDirectory("CloudOpenInWatchdog")
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let savedFile = tempRoot.appendingPathComponent("Yesterday.wav")
        try Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000).write(to: savedFile)

        let bookmarkDriver = OpusBookmarkTestDriver()
        let openStore = OpusOpenFileStore(
            storageURL: tempRoot.appendingPathComponent("open-file-session.json"),
            operations: bookmarkDriver.operations
        )
        XCTAssertTrue(openStore.saveOpening(
            scopeURL: savedFile,
            readableURL: savedFile,
            preferredName: "Yesterday.wav",
            securityScoped: true
        ))

        let session = try OpusSessionController(
            nativeMode: true,
            openFileStore: openStore,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let inboxDir = tempRoot.appendingPathComponent("Documents/Inbox", isDirectory: true)
        try FileManager.default.createDirectory(at: inboxDir, withIntermediateDirectories: true)
        let badSidecar = tempRoot.appendingPathComponent(".01-Report.pdf.icloud")
        let cloudSidecar = tempRoot.appendingPathComponent(".02-CloudLecture.wav.icloud")
        let extraInboxWAV = inboxDir.appendingPathComponent("03-Extra.wav")
        let wavPayload = Self.makeSineWav(durationSeconds: 0.35, sampleRate: 48_000)
        try wavPayload.write(to: extraInboxWAV)

        let gate = OpusPauseGate()
        SceneDelegate.importCoalescedFileEntries(
            [
                (url: extraInboxWAV, openInPlace: false),
                (url: badSidecar, openInPlace: true),
                (url: cloudSidecar, openInPlace: true),
            ],
            in: session
        ) { targetURL, reader in
            gate.pause()
            try wavPayload.write(to: targetURL)
            try reader(targetURL)
        }

        // Main thread returned immediately while cloud download is paused off @MainActor.
        XCTAssertTrue(session.isExternalOpenInFlight, "Cloud Open In must materialize off MainActor and mark external open in flight")
        XCTAssertFalse(FileManager.default.fileExists(atPath: extraInboxWAV.path), "Extra Inbox copy must still be cleaned up synchronously")

        // Launch bookmark restoration called right after handleURLContexts must not overwrite the incoming cloud open.
        session.restorePersistedOpenFileIfNeeded()
        XCTAssertTrue(gate.waitUntilPaused(), "Cloud download coordinator must reach background worker without blocking MainActor")
        XCTAssertEqual(session.fileStore.activeImportCount, 0)

        gate.resume()
        let deadline = Date().addingTimeInterval(5.0)
        while session.fileStore.activeImportCount == 0 && Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }

        XCTAssertFalse(session.isExternalOpenInFlight)
        XCTAssertEqual(session.fileStore.activeImportCount, 1)
        let queued = session.bridge.queuedImportsForTesting
        XCTAssertEqual(queued.first?.name, "02-CloudLecture.wav")
        XCTAssertEqual(queued.first?.ignored, 1, "Ignored count after primary cloud entry must be preserved")
    }

    @MainActor
    func testItemProviderCancellationPropagatesToProgressDereferencesFileURLAndStagesPhotosIntoWorkspace() async throws {
        let tempRoot = try Self.makeTempDirectory("ProviderCancelAndFileURL")
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        // 1. Concrete movie UTI selection prefers com.apple.quicktime-movie over generic public.movie.
        let chosenMovieType = OpusSharedContainer.preferredMovieTypeIdentifier(
            registeredTypeIdentifiers: [UTType.quickTimeMovie.identifier, UTType.movie.identifier],
            hasConformingType: { _ in true }
        )
        XCTAssertEqual(chosenMovieType, UTType.quickTimeMovie.identifier)

        // 2. Dual-typed [public.file-url, public.data] prefers public.data instead of URL pointer bytes.
        let dualDisposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.fileURL.identifier, UTType.data.identifier],
            suggestedName: "Podcast.opus"
        )
        XCTAssertEqual(dualDisposition, .supported(typeIdentifier: UTType.data.identifier))

        // 3. Pure public.file-url NSItemProvider dereferences to real audio bytes rather than a ~68-byte URL representation.
        let realWAV = tempRoot.appendingPathComponent("FieldTake.wav")
        let wavBytes = Self.makeSineWav(durationSeconds: 0.3, sampleRate: 48_000)
        try wavBytes.write(to: realWAV)

        let urlOnlyProvider = NSItemProvider(object: realWAV as NSURL)
        urlOnlyProvider.suggestedName = "FieldTake.wav"
        let stageRoot = tempRoot.appendingPathComponent("StageRoot", isDirectory: true)
        let stagedFromURL = try await OpusSharedContainer.stageFromItemProvider(
            urlOnlyProvider,
            typeIdentifier: UTType.fileURL.identifier,
            overrideRoot: stageRoot
        )
        XCTAssertEqual(stagedFromURL.byteCount, Int64(wavBytes.count))
        let stagedFile = stageRoot.appendingPathComponent(stagedFromURL.relativePath)
        XCTAssertEqual(try Data(contentsOf: stagedFile), wavBytes)
        let perms = (try FileManager.default.attributesOfItem(atPath: stagedFile.path)[.posixPermissions] as? NSNumber)?.intValue ?? 0
        XCTAssertEqual(perms & 0o777, 0o600)

        // 4. Canceling an in-flight NSItemProvider staging task cancels the underlying Progress immediately.
        let slowProvider = NSItemProvider()
        let providerDriver = CancellableItemProviderTestDriver()
        providerDriver.register(on: slowProvider, typeIdentifier: UTType.quickTimeMovie.identifier)

        let cancelRoot = tempRoot.appendingPathComponent("CancelRoot", isDirectory: true)
        nonisolated(unsafe) let sendableSlowProvider = slowProvider
        let stagingTask = Task.detached {
            try await OpusSharedContainer.stageFromItemProvider(
                sendableSlowProvider,
                typeIdentifier: UTType.quickTimeMovie.identifier,
                overrideRoot: cancelRoot
            )
        }
        let enteredProvider = await Task.detached {
            providerDriver.waitUntilStarted()
        }.value
        XCTAssertTrue(enteredProvider)
        stagingTask.cancel()
        do {
            _ = try await stagingTask.value
            XCTFail("Canceled provider task must throw")
        } catch {
            let isCanceled = OpusIntakeRules.isCancellation(error)
            XCTAssertTrue(isCanceled)
        }
        XCTAssertTrue(providerDriver.isProgressCanceled, "Task cancellation must propagate to NSItemProvider Progress")

        // 5. Photos / Drop provider staging uses session.fileStore.workspaceURL (isolated from SharedInbox/Files).
        let sharedInboxOverride = tempRoot.appendingPathComponent("SharedInbox", isDirectory: true)
        let session = try OpusSessionController(
            nativeMode: true,
            sharedInboxRootOverride: sharedInboxOverride,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let dropProvider = NSItemProvider(object: realWAV as NSURL)
        dropProvider.suggestedName = "FieldTake.wav"
        session.importDroppedItemProvider(dropProvider, ignoredCount: 2)

        let deadline = Date().addingTimeInterval(5.0)
        while session.fileStore.activeImportCount == 0 && Date() < deadline {
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.fileStore.activeImportCount, 1)
        let inboxFilesDir = sharedInboxOverride.appendingPathComponent("Files", isDirectory: true)
        let inboxContents = (try? FileManager.default.contentsOfDirectory(atPath: inboxFilesDir.path)) ?? []
        XCTAssertTrue(inboxContents.isEmpty, "Drop and Photos staging must live in session workspace, not persistent SharedInbox/Files")
        let workspaceFilesDir = session.fileStore.workspaceURL.appendingPathComponent("Files", isDirectory: true)
        let workspaceContents = (try? FileManager.default.contentsOfDirectory(atPath: workspaceFilesDir.path)) ?? []
        XCTAssertEqual(workspaceContents.count, 1)
    }
}

/// Holds a file store operation at a pause point until the test resumes it.
final class OpusPauseGate: @unchecked Sendable {
    private let paused = DispatchSemaphore(value: 0)
    private let resumed = DispatchSemaphore(value: 0)

    func pause() {
        paused.signal()
        resumed.wait()
    }

    func waitUntilPaused() -> Bool {
        paused.wait(timeout: .now() + 5) == .success
    }

    func resume() {
        resumed.signal()
    }
}

final class OpusResultBox<Value>: @unchecked Sendable {
    private let lock = NSLock()
    private var stored: Result<Value, Error>?

    func set(_ result: Result<Value, Error>) {
        lock.lock()
        stored = result
        lock.unlock()
    }

    var result: Result<Value, Error>? {
        lock.lock()
        defer { lock.unlock() }
        return stored
    }
}

@MainActor
final class MockAudioSessionBackend: OpusAudioSessionBackend {
    var isOtherAudioPlaying: Bool
    var refuseAmbientMix: Bool = false
    private(set) var lastCategory: AVAudioSession.Category?
    private(set) var lastMode: AVAudioSession.Mode?
    private(set) var lastOptions: AVAudioSession.CategoryOptions = []
    private(set) var activeCalls: [(active: Bool, options: AVAudioSession.SetActiveOptions)] = []

    init(otherAudioPlaying: Bool) {
        self.isOtherAudioPlaying = otherAudioPlaying
    }

    func setCategory(
        _ category: AVAudioSession.Category,
        mode: AVAudioSession.Mode,
        options: AVAudioSession.CategoryOptions
    ) throws {
        if refuseAmbientMix && category == .ambient {
            throw NSError(domain: NSOSStatusErrorDomain, code: -50)
        }
        lastCategory = category
        lastMode = mode
        lastOptions = options
        if category == .playback && !options.contains(.mixWithOthers) {
            isOtherAudioPlaying = false
        }
    }

    func setActive(_ active: Bool, options: AVAudioSession.SetActiveOptions) throws {
        activeCalls.append((active, options))
    }
}

@MainActor
final class OpusExportFlowTestSpy {
    var shouldCompleteExport = false
    private(set) var pickedSources: [String] = []
    private(set) var recordedIntents: [String] = []
    private(set) var recordedFileNames: [String] = []
    private(set) var recordedHeaders: [String] = []

    func recordPick(_ source: String) {
        pickedSources.append(source)
    }

    func recordExport(intent: String, fileName: String, headerASCII: String) -> Bool {
        recordedIntents.append(intent)
        recordedFileNames.append(fileName)
        recordedHeaders.append(headerASCII)
        return shouldCompleteExport
    }
}

/// Records the order serialized runs touch it in, safely across the runs' tasks (Swift 6 region isolation).
actor SerializedRunRecorder {
    private(set) var events: [String] = []
    func add(_ event: String) { events.append(event) }
}

final class OpusBookmarkTestDriver: @unchecked Sendable {
    private let lock = NSLock()
    private var _allowStartAccess = true
    private var _forceNextResolveStale = false
    private var _activeScopes: Int = 0
    private var _mintCount: Int = 0
    private var _mintedWhileScopeActive = false

    var allowStartAccess: Bool {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _allowStartAccess
        }
        set {
            lock.lock()
            _allowStartAccess = newValue
            lock.unlock()
        }
    }

    var forceNextResolveStale: Bool {
        get {
            lock.lock()
            defer { lock.unlock() }
            return _forceNextResolveStale
        }
        set {
            lock.lock()
            _forceNextResolveStale = newValue
            lock.unlock()
        }
    }

    var activeScopeCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return _activeScopes
    }

    var mintCount: Int {
        lock.lock()
        defer { lock.unlock() }
        return _mintCount
    }

    var mintedWhileScopeActive: Bool {
        lock.lock()
        defer { lock.unlock() }
        return _mintedWhileScopeActive
    }

    var operations: OpusBookmarkOperations {
        OpusBookmarkOperations(
            makeBookmark: { [weak self] url in
                if let self {
                    self.lock.lock()
                    self._mintCount += 1
                    if self._activeScopes > 0 {
                        self._mintedWhileScopeActive = true
                    }
                    self.lock.unlock()
                }
                return try OpusBookmarkOperations.live.makeBookmark(url)
            },
            resolveBookmark: { [weak self] data in
                let resolved = try OpusBookmarkOperations.live.resolveBookmark(data)
                var forced = false
                if let self {
                    self.lock.lock()
                    forced = self._forceNextResolveStale
                    self._forceNextResolveStale = false
                    self.lock.unlock()
                }
                return (resolved.url, resolved.isStale || forced)
            },
            startAccess: { [weak self] _ in
                guard let self else { return false }
                self.lock.lock()
                defer { self.lock.unlock() }
                guard self._allowStartAccess else { return false }
                self._activeScopes += 1
                return true
            },
            stopAccess: { [weak self] _ in
                guard let self else { return }
                self.lock.lock()
                self._activeScopes = max(0, self._activeScopes - 1)
                self.lock.unlock()
            }
        )
    }
}

private final class CancellableItemProviderTestDriver: @unchecked Sendable {
    private let lock = NSLock()
    private let started = DispatchSemaphore(value: 0)
    private var completionBox: ((URL?, Bool, (any Error)?) -> Void)?
    private var lastProgress: Progress?

    func register(on provider: NSItemProvider, typeIdentifier: String) {
        provider.registerFileRepresentation(
            forTypeIdentifier: typeIdentifier,
            fileOptions: [],
            visibility: .all
        ) { [weak self] completion in
            let progress = Progress(totalUnitCount: 100)
            if let self {
                self.lock.lock()
                self.completionBox = completion
                self.lastProgress = progress
                self.lock.unlock()
            }
            progress.cancellationHandler = { [weak self] in
                guard let self else { return }
                self.lock.lock()
                let done = self.completionBox
                self.completionBox = nil
                self.lock.unlock()
                done?(nil, false, NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
            }
            self?.started.signal()
            return progress
        }
    }

    func waitUntilStarted() -> Bool {
        started.wait(timeout: .now() + 3) == .success
    }

    var isProgressCanceled: Bool {
        lock.lock()
        defer { lock.unlock() }
        return lastProgress?.isCancelled == true
    }
}
