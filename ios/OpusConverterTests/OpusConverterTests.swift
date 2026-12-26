import AVFAudio
import AppIntents
import CryptoKit
import Darwin
import Foundation
import ImageIO
import SwiftUI
import Synchronization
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

        let started = try store.beginOutput(name: "FieldRecording.opus", mime: "audio/ogg", origin: handler.origin)
        let unauthURL = try XCTUnwrap(URL(string: "\(started.writeUrl)?offset=0"))
        var unauthReq = URLRequest(url: unauthURL)
        unauthReq.httpMethod = "POST"
        unauthReq.httpBody = Data([1, 2, 3, 4])
        let (_, unauthResp) = try await performSchemeRequest(handler, request: unauthReq)
        XCTAssertEqual(unauthResp.statusCode, 403)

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
        let readBackURL = try XCTUnwrap(URL(string: "\(started.readUrl)?start=0&end=\(expectedCombined.count)"))
        let (readBack, readBackHttp) = try await performSchemeGet(handler, url: readBackURL)
        XCTAssertEqual(readBackHttp.statusCode, 200)
        XCTAssertEqual(readBackHttp.value(forHTTPHeaderField: "X-Opus-Range"), "0-\(expectedCombined.count)/\(expectedCombined.count)")
        XCTAssertEqual(readBack, expectedCombined)
        let sealed = try store.sealOutput(token: started.token, expectedSize: Int64(expectedCombined.count))
        let expectedDigest = SHA256.hash(data: expectedCombined).map { String(format: "%02x", $0) }.joined()
        XCTAssertEqual(sealed.sha256, expectedDigest)

        let exportURL = try store.prepareNamedExportURL(token: started.token)
        XCTAssertEqual(exportURL.lastPathComponent, "FieldRecording.opus")
        XCTAssertEqual(try Data(contentsOf: exportURL), expectedCombined)
    }

    func testConfinementReadsADevicePathTheSameWithOrWithoutPrivate() {
        let folder = URL(fileURLWithPath: "/var/mobile/Containers/Data/Application/A/tmp/Files", isDirectory: true)
        let file = URL(fileURLWithPath: "/private/var/mobile/Containers/Data/Application/A/tmp/Files/1-clip.mp4")
        XCTAssertTrue(OpusSharedContainer.isURLConfined(file, inside: folder))
        XCTAssertTrue(OpusSharedContainer.isURLConfined(URL(fileURLWithPath: "/var/mobile/x/Files/a.wav"),
                                                        inside: URL(fileURLWithPath: "/private/var/mobile/x/Files", isDirectory: true)))
        XCTAssertFalse(OpusSharedContainer.isURLConfined(URL(fileURLWithPath: "/private/var/mobile/x/Other/a.wav"),
                                                         inside: URL(fileURLWithPath: "/var/mobile/x/Files", isDirectory: true)))
        XCTAssertFalse(OpusSharedContainer.isURLConfined(URL(fileURLWithPath: "/private/var/mobile/x/Files/../a.wav"),
                                                         inside: URL(fileURLWithPath: "/var/mobile/x/Files", isDirectory: true)))
        XCTAssertFalse(OpusSharedContainer.isURLConfined(URL(fileURLWithPath: "/private/var/mobile/x/Files", isDirectory: true),
                                                         inside: URL(fileURLWithPath: "/var/mobile/x/Files", isDirectory: true)))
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

        XCTAssertFalse(bridge.isAdmittedFrame(BridgeFrameEnvelope(
            isMainFrame: false,
            originHost: OpusSchemeHandler.host,
            originPort: 0,
            originScheme: OpusSchemeHandler.urlScheme
        )))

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

        let declined = coordinator.beginConversion(
            fileName: "Lecture.m4a",
            refreshStatusOverride: .available,
            submitOverride: { _ in throw Declined() },
            onExpire: {}
        )
        XCTAssertTrue(declined.restricted)
        XCTAssertTrue(declined.message.isEmpty)
        let finished = coordinator.finishConversion(completed: true)
        XCTAssertFalse(finished.restricted, "the next conversion must ask iOS afresh")
        XCTAssertFalse(finished.active)
        XCTAssertTrue(finished.message.isEmpty)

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

    func testACanceledShortcutStopsItsConversionAndTheNextOneRuns() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer { session.tearDown() }
        try await session.waitUntilEngineReady()

        let long = Self.makeSineWav(durationSeconds: 600, sampleRate: 48_000)
        let first = Task { @MainActor in
            try await session.runConversion(inputData: long, filename: "Long.wav", format: "opus", speech: false, channels: "1")
        }
        for _ in 0..<2_400 where session.controlStore.state.phase != "converting" {
            try await Task.sleep(nanoseconds: 25_000_000)
        }
        XCTAssertEqual(session.controlStore.state.phase, "converting")
        first.cancel()
        do {
            _ = try await first.value
            XCTFail("A canceled Shortcut must not answer with a file")
        } catch {}
        XCTAssertFalse(session.controlStore.isBusy, "The canceled conversion must have stopped")

        let next = try await session.runConversion(
            inputData: Self.makeSineWav(durationSeconds: 0.25, sampleRate: 48_000),
            filename: "Next.wav", format: "opus", speech: false, channels: "1"
        )
        XCTAssertEqual(next.name, "Next.opus")
        XCTAssertEqual(String(data: next.data.prefix(4), encoding: .ascii), "OggS")
    }

    func testBackgroundTimeLastsUntilTheFinishedFileIsDelivered() {
        let bg = OpusBackgroundCoordinator()
        var ended = 0
        bg.onWillEndUIAssertion = { ended += 1 }
        let owner = UUID()
        _ = bg.beginConversion(fileName: "Talk.wav", refreshStatusOverride: .available, submitOverride: { _ in }, ownerId: owner, onExpire: {})
        ended = 0

        let hold = bg.holdBackgroundTime()
        _ = bg.finishConversion(completed: true, ownerId: owner)
        XCTAssertFalse(bg.hasActiveConversions)
        XCTAssertTrue(bg.holdsBackgroundTime)
        XCTAssertEqual(ended, 0, "The file is not in its folder yet")

        bg.releaseBackgroundTime(hold)
        XCTAssertFalse(bg.holdsBackgroundTime)
        XCTAssertEqual(ended, 1)
        bg.releaseBackgroundTime(hold)
        XCTAssertEqual(ended, 1)
    }

    func testCoverPhotoIsUprightAndDoesNotSayWhereItWasTaken() throws {
        let dir = try Self.makeTempDirectory("TurnedCover")
        defer { try? FileManager.default.removeItem(at: dir) }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let wide = UIGraphicsImageRenderer(size: CGSize(width: 40, height: 20), format: format).image { context in
            UIColor.red.setFill()
            context.fill(CGRect(x: 0, y: 0, width: 40, height: 20))
        }
        func write(_ name: String, _ properties: [CFString: Any]) throws -> URL {
            let url = dir.appendingPathComponent(name)
            let destination = try XCTUnwrap(CGImageDestinationCreateWithURL(url as CFURL, UTType.jpeg.identifier as CFString, 1, nil))
            CGImageDestinationAddImage(destination, try XCTUnwrap(wide.cgImage), properties as CFDictionary)
            XCTAssertTrue(CGImageDestinationFinalize(destination))
            return url
        }
        func read(_ data: Data) throws -> [CFString: Any] {
            let source = try XCTUnwrap(CGImageSourceCreateWithData(data as CFData, nil))
            return try XCTUnwrap(CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any])
        }

        let turned = try XCTUnwrap(OpusSessionController.prepareArtworkPayload(from: write("turned.jpg", [kCGImagePropertyOrientation: 6])))
        let turnedProperties = try read(turned.data)
        XCTAssertEqual(turnedProperties[kCGImagePropertyPixelWidth] as? Int, 20)
        XCTAssertEqual(turnedProperties[kCGImagePropertyPixelHeight] as? Int, 40)
        XCTAssertEqual((turnedProperties[kCGImagePropertyOrientation] as? Int) ?? 1, 1)

        let place: [CFString: Any] = [kCGImagePropertyGPSLatitude: 10.5, kCGImagePropertyGPSLatitudeRef: "N"]
        let placed = try XCTUnwrap(OpusSessionController.prepareArtworkPayload(from: write("placed.jpg", [kCGImagePropertyGPSDictionary: place])))
        XCTAssertNil(try read(placed.data)[kCGImagePropertyGPSDictionary])
    }

    func testSavingIntoAFolderNeverWritesOverAnotherFile() throws {
        let folder = try Self.makeTempDirectory("SharedFolder")
        defer { try? FileManager.default.removeItem(at: folder) }
        let mine = FileManager.default.temporaryDirectory.appendingPathComponent("mine-\(UUID().uuidString).opus")
        try Data("mine".utf8).write(to: mine)
        defer { try? FileManager.default.removeItem(at: mine) }
        let theirs = folder.appendingPathComponent("Talk.opus")
        try Data("theirs".utf8).write(to: theirs)

        XCTAssertThrowsError(try OpusOutputFolderStore.copyWithoutReplacing(mine, to: theirs)) { error in
            XCTAssertEqual((error as? CocoaError)?.code, .fileWriteFileExists)
        }
        XCTAssertEqual(try Data(contentsOf: theirs), Data("theirs".utf8))

        try Data().write(to: folder.appendingPathComponent(".Talk (1).opus.icloud"))
        let next = OpusOutputFolderStore.uniqueDestinationURL(in: folder, preferredName: "Talk.opus")
        XCTAssertEqual(next.lastPathComponent, "Talk (2).opus")
        XCTAssertEqual(try OpusOutputFolderStore.copyWithoutReplacing(mine, to: next), 4)

        let before = try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted()
        let short = folder.appendingPathComponent("Short.opus")
        XCTAssertThrowsError(try OpusOutputFolderStore.copyWithoutReplacing(mine, to: short, expectedSize: 5))
        XCTAssertThrowsError(try OpusOutputFolderStore.copyWithoutReplacing(folder.appendingPathComponent("gone.opus"), to: theirs))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path).sorted(), before)
        XCTAssertEqual(try Data(contentsOf: theirs), Data("theirs".utf8))
    }


    func testConvertSwitchStateAndAdtsOutputAdmission() async throws {
        let session = try OpusSessionController(nativeMode: true)
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }

        try await session.waitUntilEngineReady()

        XCTAssertEqual(session.controlStore.state.phase, "empty")
        XCTAssertFalse(session.controlStore.hasLoadedMedia)
        XCTAssertTrue(session.controlStore.isConvertEnabled)
        XCTAssertEqual(session.controlStore.control("output.convert")?.isEnabled, false)
        XCTAssertEqual(session.controlStore.control("format")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Convert")

        let noFileReply = await session.controlStore.invoke("output.convert", value: .bool(false))
        XCTAssertFalse(noFileReply.ok)
        XCTAssertEqual(noFileReply.reason, "no_file")

        let aacStart = try session.fileStore.beginOutput(name: "Broadcast.aac", mime: "audio/aac", origin: session.schemeHandler.origin)
        let aacFrame = Data([0xff, 0xf1, 0x4c, 0x80, 0x01, 0x3f, 0xfc, 0x21])
        try session.fileStore.writeOutputChunk(token: aacStart.token, offset: 0, data: aacFrame)
        let aacSealed = try session.fileStore.sealOutput(token: aacStart.token, expectedSize: Int64(aacFrame.count))
        XCTAssertEqual(aacSealed.mime, "audio/aac")
        XCTAssertEqual(aacSealed.name, "Broadcast.aac")
        session.fileStore.releaseOutput(token: aacStart.token)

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

        XCTAssertTrue(session.controlStore.hasLoadedMedia)
        XCTAssertTrue(session.controlStore.boolValue(for: "output.convert"))
        XCTAssertTrue(session.controlStore.isConvertEnabled)
        XCTAssertEqual(session.controlStore.control("output.convert")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("format")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("bitrate")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("channels")?.isEnabled, true)
        XCTAssertEqual(session.controlStore.control("convert")?.label, "Convert")
        XCTAssertEqual(session.controlStore.state.document.outputName, "Lecture.opus")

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

        let wavSource = Self.makeTwoToneWav(durationSeconds: 2.0, sampleRate: 48_000)
        let sourceWavPcm = try Self.extractWavDataChunk(wavSource)
        XCTAssertEqual(sourceWavPcm.count, 96_000 * 2)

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
        XCTAssertGreaterThanOrEqual(trimmedOgg.audioPackets.count, 60)
        XCTAssertLessThanOrEqual(trimmedOgg.audioPackets.count, 66)
        XCTAssertTrue(
            Self.isContiguousPacketSubslice(trimmedOgg.audioPackets, of: sourceOgg.audioPackets),
            "Trimmed Opus packets must be an untouched contiguous slice of the source Opus packets"
        )
        XCTAssertLessThan(trimmedOgg.finalGranulePosition, sourceOgg.finalGranulePosition)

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
        try Self.assertValidPrivacyManifest(at: appManifestURL)

        let plugInsURL = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let shareAppexURL = plugInsURL.appendingPathComponent("OpusShareExtension.appex", isDirectory: true)
        let shareBundle = try XCTUnwrap(Bundle(url: shareAppexURL), "Missing embedded OpusShareExtension.appex")
        let shareManifestURL = try XCTUnwrap(
            shareBundle.url(forResource: "PrivacyInfo", withExtension: "xcprivacy"),
            "OpusShareExtension.appex is missing bundled PrivacyInfo.xcprivacy"
        )
        try Self.assertValidPrivacyManifest(at: shareManifestURL)
    }

    private static func assertValidPrivacyManifest(at url: URL) throws {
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
        XCTAssertEqual(apiTypes.count, 1)
    }

    func testInfoPlistUsageStringsEncryptionOrientationsAndBackgroundModes() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)

        XCTAssertEqual(info["ITSAppUsesNonExemptEncryption"] as? Bool, false)
        XCTAssertEqual(info["UIApplicationSupportsIndirectInputEvents"] as? Bool, true)
        XCTAssertEqual(info["UIRequiresFullScreen"] as? Bool, false)
        XCTAssertEqual(info["LSSupportsOpeningDocumentsInPlace"] as? Bool, true)

        let plugInsURL = try XCTUnwrap(Bundle.main.builtInPlugInsURL)
        let shareInfoURL = plugInsURL
            .appendingPathComponent("OpusShareExtension.appex", isDirectory: true)
            .appendingPathComponent("Info.plist", isDirectory: false)
        let shareInfo = try XCTUnwrap(
            PropertyListSerialization.propertyList(from: Data(contentsOf: shareInfoURL), format: nil) as? [String: Any]
        )
        XCTAssertEqual(shareInfo["ITSAppUsesNonExemptEncryption"] as? Bool, false)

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

        XCTAssertNil(info["UIBackgroundModes"], "BGContinuedProcessingTask uses BGTaskSchedulerPermittedIdentifiers without UIBackgroundModes")

        let permittedBG = try XCTUnwrap(info["BGTaskSchedulerPermittedIdentifiers"] as? [String])
        XCTAssertEqual(permittedBG, [OpusBackgroundCoordinator.continuedTaskIdentifier])

        let phoneOrientations = Set((info["UISupportedInterfaceOrientations"] as? [String]) ?? [])
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationPortrait"))
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationLandscapeLeft"))
        XCTAssertTrue(phoneOrientations.contains("UIInterfaceOrientationLandscapeRight"))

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

        XCTAssertTrue(FileManager.default.fileExists(atPath: Self.manifestURL(manifest, root: inboxRoot).path))
        XCTAssertEqual(try Data(contentsOf: stagedFileURL), wavBytes)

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


    func testConvertingNeverTakesTheAudioSessionFromMusic() {
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)

        XCTAssertTrue(audio.configureNonInterruptingSession())
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])
        XCTAssertEqual(backend.activeCalls.count, 0, "Launch configuration must not interrupt background music")

        audio.beginConversion()
        XCTAssertTrue(audio.isConverting)
        XCTAssertFalse(audio.didTakeExclusiveAudioSession)
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])
        XCTAssertTrue(backend.isOtherAudioPlaying, "User music continues playing during conversion")

        audio.finishConversion()
        XCTAssertFalse(audio.isConverting)

        backend.refuseAmbientMix = true
        audio.beginConversion()
        XCTAssertTrue(audio.isConverting)
        XCTAssertFalse(audio.didTakeExclusiveAudioSession)
        XCTAssertEqual(backend.activeCalls.count, 0)
        audio.finishConversion()
    }

    func testAConversionGoesOnThroughAPhoneCallAndUnpluggedHeadphones() throws {
        let center = NotificationCenter()
        let backend = MockAudioSessionBackend(otherAudioPlaying: true)
        let audio = OpusAudioSessionCoordinator(backend: backend, notificationCenter: center)
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("AudioCallBundle")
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

        let inFlightOut = try session.fileStore.beginOutput(name: "InFlight.opus", mime: "audio/ogg", origin: session.schemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: inFlightOut.token, offset: 0, data: Data([1, 2, 3, 4]))
        audio.beginConversion()

        center.post(
            name: AVAudioSession.interruptionNotification,
            object: nil,
            userInfo: [AVAudioSessionInterruptionTypeKey: AVAudioSession.InterruptionType.began.rawValue]
        )
        for reason in [AVAudioSession.RouteChangeReason.oldDeviceUnavailable, .newDeviceAvailable, .categoryChange, .override] {
            center.post(
                name: AVAudioSession.routeChangeNotification,
                object: nil,
                userInfo: [AVAudioSessionRouteChangeReasonKey: reason.rawValue]
            )
        }
        center.post(name: AVAudioSession.mediaServicesWereResetNotification, object: nil)

        XCTAssertTrue(audio.isConverting)
        XCTAssertNil(session.controlStore.effectiveStatusText)
        try session.fileStore.writeOutputChunk(token: inFlightOut.token, offset: 4, data: Data([5]))
        _ = try session.fileStore.sealOutput(token: inFlightOut.token, expectedSize: 5)
        audio.finishConversion()
        XCTAssertEqual(try session.fileStore.sealedOutputData(token: inFlightOut.token).data, Data([1, 2, 3, 4, 5]))

        XCTAssertEqual(session.fileStore.sealedOutputCount, 2)
        XCTAssertEqual(try session.fileStore.sealedOutputData(token: completedOut.token).data, completedBytes)
        XCTAssertEqual(session.fileStore.activeImportCount, 2)
        XCTAssertEqual(session.bridge.queuedImportCount, 2)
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

    private static func makeSharedSnapshot(revision: Int, phase: String, hasQueuedFile: Bool) -> ControlStateSnapshot {
        ControlStateSnapshot(
            revision: revision, values: [:], phase: phase, busy: false, dirty: false,
            canUndo: false, canRedo: false, canConvert: true, canSave: false, canShare: false,
            progress: 0, progressText: "", statusText: "", statusKind: "",
            configSummary: "", fixedSummary: "", trimmedSummary: "", outputSummary: "",
            trimStatus: "", artworkStatus: "", formatStatus: "", saveStatus: "",
            hasQueuedFile: hasQueuedFile, scanDirection: 0, artworkDataUrl: "",
            pro: ControlProState(unlocked: true, pending: false), pricing: .defaultFree,
            background: .idle, document: .empty
        )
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
        XCTAssertEqual(OpusFormat.fileSize(999), "999 B")
        XCTAssertEqual(OpusFormat.fileSize(1_000), "1.00 KB")
        XCTAssertEqual(OpusFormat.fileSize(1_536), "1.54 KB")
        XCTAssertEqual(OpusFormat.fileSize(288_000), "288 KB")
        XCTAssertEqual(OpusFormat.fileSize(2_000_000), "2.00 MB")
        XCTAssertEqual(OpusFormat.fileSize(4_600_000), "4.60 MB")
        XCTAssertEqual(OpusFormat.fileSize(29_884_416), "29.9 MB")
        XCTAssertEqual(OpusFormat.fileSize(1_500_000_000), "1.50 GB")

        let tempDir = FileManager.default.temporaryDirectory.appendingPathComponent("artwork-test-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 8, height: 8))
        let image = renderer.image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }

        let jpegBytes = try XCTUnwrap(image.jpegData(compressionQuality: 0.9))
        let jpegURL = tempDir.appendingPathComponent("cover.jpg")
        try jpegBytes.write(to: jpegURL)
        let jpegPayload = try XCTUnwrap(OpusSessionController.prepareArtworkPayload(from: jpegURL))
        XCTAssertEqual(jpegPayload.data, jpegBytes)
        XCTAssertEqual(jpegPayload.mimeType, "image/jpeg")

        let truncatedJpegURL = tempDir.appendingPathComponent("truncated-header.jpg")
        try Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46]).write(to: truncatedJpegURL)
        XCTAssertNil(
            OpusSessionController.prepareArtworkPayload(from: truncatedJpegURL),
            "Truncated JPEG header without readable pixel dimensions must fail closed"
        )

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

        let wrapped = OpusFormat.keepingPartsWhole("4.39 MB · WAV · 96 kb/s · stereo · ≈ 288 KB output")
        XCTAssertEqual(wrapped, "4.39\u{00A0}MB · WAV · 96\u{00A0}kb/s · stereo · ≈\u{00A0}288\u{00A0}KB\u{00A0}output")
        XCTAssertEqual(OpusFormat.keepingPartsWhole("Single part note"), "Single part note")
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

        store.applyState(makeSnapshot(revision: 1, phase: "empty", statusText: "", statusKind: ""))
        XCTAssertEqual(store.state.phase, "error")

        store.markPageNotReady()
        store.applyState(makeSnapshot(revision: 1, phase: "empty", statusText: "", statusKind: ""))
        XCTAssertEqual(store.state.phase, "empty")
        XCTAssertFalse(store.effectiveStatusIsError)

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

    func testConciseOutputSummaryPickerTypesAndDetailsSummary() {
        XCTAssertEqual(
            OpusFormat.outputNote(
                fixed: "48 kHz · Opus · VBR",
                config: "4.39 MB · WAV · 96 kb/s · stereo · ≈ 288 KB output",
                formatNote: ""
            ),
            "48 kHz · Opus · VBR · ≈ 288 KB"
        )
        XCTAssertEqual(
            OpusFormat.outputNote(
                fixed: "48 kHz · Lossless",
                config: "4.39 MB · WAV · FLAC · lossless · stereo",
                formatNote: ""
            ),
            "48 kHz · Lossless"
        )
        XCTAssertEqual(
            OpusFormat.outputNote(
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

        bridge.updateAudioSessionForControlInvoke(id: "trim.play", value: .bool(true))
        XCTAssertEqual(backend.lastCategory, .playback)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])

        bridge.updateAudioSessionForControlInvoke(id: "trim.play", value: .bool(false))
        XCTAssertEqual(backend.lastCategory, .ambient)
        XCTAssertEqual(backend.lastOptions, [.mixWithOthers])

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

        XCTAssertTrue(session.controlStore.hasSource)
        session.controlStore.convertsAgain = true
        XCTAssertEqual(session.controlStore.state.document.outputToken, firstToken)

        let fmtReply = await session.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(fmtReply.ok)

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
        XCTAssertFalse(session.controlStore.convertsAgain, "The new file shows its own done screen")
        let mp3 = try session.fileStore.sealedOutputData(token: secondToken)
        XCTAssertGreaterThan(mp3.data.count, 128)
    }

    func testRapierTealHexAndAndroidQualityOptionsParity() async throws {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        XCTAssertTrue(UIColor(OpusTheme.accent).getRed(&r, green: &g, blue: &b, alpha: &a))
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

    func testThreeHourRecordingTimeoutBudget() throws {
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "convert"), 30 * 60 * 1_000_000_000)
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "save"), 30 * 60 * 1_000_000_000)
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "input.open"), 30 * 60 * 1_000_000_000)
        XCTAssertEqual(OpusBridge.invokeTimeoutNanoseconds(for: "format"), 120 * 1_000_000_000)
    }

    func testProtectedMusicLibraryFilesAreRejectedPlainlyBeforeInspectOrConvert() throws {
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

        let tempDir = try Self.makeTempDirectory("ProtectedMediaTests")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        var drmM4A = Data()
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

        OpusSharedContainer.removeStagedItem(staged, overrideRoot: inboxRoot)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedPath))
    }

    func testDamagedInputsDirectoryRejectionAndCorruptDurationSafety() throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }
        let dirURL = try Self.makeTempDirectory("PackagePretendingToBeAudio.m4a")
        defer { try? FileManager.default.removeItem(at: dirURL) }

        XCTAssertThrowsError(try store.registerImport(url: dirURL, origin: OpusSchemeHandler.origin)) { error in
            XCTAssertEqual(error as? OpusFileStoreError, .readFailed)
        }

        XCTAssertNil(OpusFormat.duration(.nan))
        XCTAssertNil(OpusFormat.duration(.infinity))
        XCTAssertNil(OpusFormat.duration(1e24))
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

        let stagedInputURL = FileManager.default.temporaryDirectory.appendingPathComponent("bg-src-\(UUID().uuidString).wav")
        try Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000).write(to: stagedInputURL)
        try session.importExternalFileURL(stagedInputURL, preferredName: "Lecture.wav", securityScoped: false, deleteWhenReleased: true)
        XCTAssertEqual(session.fileStore.activeImportCount, 1)

        let unsealed = try session.fileStore.beginOutput(name: "Lecture.opus", mime: "audio/ogg", origin: session.schemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: unsealed.token, offset: 0, data: Data([1, 2, 3, 4]))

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

    func testAFinishedFileIsThereAfterIosEndedTheAppUntilThePersonHasIt() throws {
        let folder = try Self.makeTempDirectory("FinishedFiles")
        defer { try? FileManager.default.removeItem(at: folder) }
        let bytes = Self.patternBytes(count: 9_000, multiplier: 23)
        func finish(_ name: String, in store: OpusFileStore) throws -> OpusOutputSealReply {
            let output = try store.beginOutput(name: name, mime: "audio/ogg", origin: OpusSchemeHandler.origin)
            try store.writeOutputChunk(token: output.token, offset: 0, data: bytes)
            return try store.sealOutput(token: output.token, expectedSize: Int64(bytes.count))
        }
        func names() throws -> [String] { try FileManager.default.contentsOfDirectory(atPath: folder.path) }

        let first = OpusFileStore(finishedDirectory: folder)
        let finished = try finish("Interview.opus", in: first)
        _ = try first.beginOutput(name: "Half.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        XCTAssertEqual(first.retainedOutput(), finished, "A new page in the same session gets it")
        XCTAssertNil(OpusFileStore(finishedDirectory: folder).retainedOutput(), "A second window leaves it alone")
        XCTAssertFalse(first.hasFinishedOutputWaiting)
        first.releaseAll()
        try Data("half".utf8).write(to: folder.appendingPathComponent("\(String(repeating: "a", count: 32))-Half.opus"))

        let second = OpusFileStore(finishedDirectory: folder)
        XCTAssertTrue(second.hasFinishedOutputWaiting)
        XCTAssertEqual(second.retainedOutput(), finished)
        XCTAssertEqual(try names().count, 2)
        XCTAssertEqual(try Data(contentsOf: second.prepareNamedExportURL(token: finished.token)), bytes)
        second.forgetFinishedOutput(token: finished.token)
        XCTAssertNil(second.retainedOutput(), "A saved file is not offered again")
        XCTAssertEqual(try Data(contentsOf: second.prepareNamedExportURL(token: finished.token)), bytes, "It can still be shared")
        second.releaseAll()
        XCTAssertEqual(try names(), [])

        let third = OpusFileStore(finishedDirectory: folder)
        third.releaseOutput(token: try finish("Closed.opus", in: third).token)
        XCTAssertEqual(try names(), [])
        let cut = try finish("Cut.opus", in: third)
        third.releaseAll()
        try Data("cut".utf8).write(to: folder.appendingPathComponent("\(cut.token)-Cut.opus"))
        XCTAssertNil(OpusFileStore(finishedDirectory: folder).retainedOutput())
        XCTAssertEqual(try names(), [])
    }

    func testAFinishedFileAndItsSourceStayWhenIosEndsTheWebProcess() async throws {
        let folder = try Self.makeTempDirectory("FinishedOverCrash")
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("FinishedOverCrashBundle")
        defer {
            try? FileManager.default.removeItem(at: folder)
            try? FileManager.default.removeItem(at: bundleRoot)
        }
        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            finishedDirectory: folder.appendingPathComponent("Finished", isDirectory: true),
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let source = folder.appendingPathComponent("Interview.wav")
        try Self.makeSineWav(durationSeconds: 0.05, sampleRate: 48_000).write(to: source)
        try session.importExternalFileURL(source, securityScoped: false, deleteWhenReleased: true)
        let token = try XCTUnwrap(session.bridge.queuedImportsForTesting.first?.token)
        await session.bridge.handleRawMessage(#"{"id":"1","operation":"platform.state","arguments":{}}"#)
        _ = try session.fileStore.readImportWindow(token: token, start: 0, end: 16)
        let bytes = Data("OggS-finished".utf8)
        let output = try session.fileStore.beginOutput(name: "Interview.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: output.token, offset: 0, data: bytes)
        let finished = try session.fileStore.sealOutput(token: output.token, expectedSize: Int64(bytes.count))

        session.webViewWebContentProcessDidTerminate(session.webView)
        XCTAssertEqual(session.fileStore.retainedOutput(), finished)
        XCTAssertEqual(session.bridge.queuedImportsForTesting.map(\.token), [token], "The new page gets the source under its own token")
        XCTAssertTrue(FileManager.default.fileExists(atPath: source.path))
        XCTAssertNil(session.controlStore.nativeStatusOverride)

        session.bridge.onExportCompleted?(output.token)
        session.webViewWebContentProcessDidTerminate(session.webView)
        XCTAssertNil(session.fileStore.retainedOutput())
        XCTAssertEqual(session.fileStore.sealedOutputCount, 0)
    }

    func testAnOpenShareSheetKeepsItsFileWhenIosEndsTheWebProcess() throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("SheetOverCrash")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let session = try OpusSessionController(bundleDirectory: bundleRoot, nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }

        let bytes = Data("OggS-finished".utf8)
        let output = try session.fileStore.beginOutput(name: "Talk.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: output.token, offset: 0, data: bytes)
        _ = try session.fileStore.sealOutput(token: output.token, expectedSize: Int64(bytes.count))
        let shared = try session.fileStore.prepareNamedExportURL(token: output.token)

        session.activeExportGate = ExportModalContinuationGate { _ in }
        session.webViewWebContentProcessDidTerminate(session.webView)
        XCTAssertEqual(try Data(contentsOf: shared), bytes)

        session.activeExportGate = nil
        session.webViewWebContentProcessDidTerminate(session.webView)
        XCTAssertFalse(FileManager.default.fileExists(atPath: shared.path))
    }

    func testAFileHandedToAPageThatNeverStartedGoesToTheNextPage() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("HandedOver")
        let folder = try Self.makeTempDirectory("HandedOverFiles")
        defer {
            try? FileManager.default.removeItem(at: bundleRoot)
            try? FileManager.default.removeItem(at: folder)
        }
        let session = try OpusSessionController(bundleDirectory: bundleRoot, nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }
        let source = folder.appendingPathComponent("Memo.wav")
        try Self.makeSineWav(durationSeconds: 0.05, sampleRate: 48_000).write(to: source)
        try session.importExternalFileURL(source, securityScoped: false)
        let token = try XCTUnwrap(session.bridge.queuedImportsForTesting.first?.token)

        for _ in 1...2 {
            await session.bridge.handleRawMessage(#"{"id":"1","operation":"platform.state","arguments":{}}"#)
            XCTAssertEqual(session.bridge.handedImports.map(\.token), [token])
        }
        await session.bridge.handleRawMessage(#"{"id":"2","operation":"page.ready","arguments":{}}"#)
        XCTAssertTrue(session.bridge.handedImports.isEmpty)
    }

    func testAnEngineThatCannotStartSaysSoInsteadOfLoadingForever() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("EngineNeverStarts")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let session = try OpusSessionController(bundleDirectory: bundleRoot, nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }

        for _ in 1...6 {
            session.webView(session.webView, didFailProvisionalNavigation: nil, withError: URLError(.cannotOpenFile))
        }
        do {
            try await session.waitUntilEngineReady()
            XCTFail("A Shortcut must not wait for an engine that gave up")
        } catch {
            XCTAssertEqual((error as? URLError)?.code, .cannotOpenFile)
        }
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)
        XCTAssertFalse((session.controlStore.effectiveStatusText ?? "").isEmpty)
    }

    func testOneHundredSharedBatchesAtOnceOpenOneDescriptorAndKeepTheOthersInTheInbox() throws {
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

        XCTAssertEqual(session.fileStore.activeImportCount, 1)
        XCTAssertEqual(session.importedSharedItemIds.count, 1)
        let remainingStaged = try FileManager.default.contentsOfDirectory(
            at: inboxRoot.appendingPathComponent("Files", isDirectory: true),
            includingPropertiesForKeys: nil
        )
        XCTAssertEqual(remainingStaged.count, 100)
    }

    func testSharedRecordingsOpenOneAfterAnotherAndNoneIsLost() async throws {
        let inboxRoot = try Self.makeTempDirectory("SharedOneByOne")
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("SharedOneByOneBundle")
        defer {
            try? FileManager.default.removeItem(at: inboxRoot)
            try? FileManager.default.removeItem(at: bundleRoot)
        }

        var items: [OpusSharedInboxItem] = []
        var batches: [OpusSharedBatchManifest] = []
        for (index, name) in ["First.wav", "Second.wav", "Third.wav"].enumerated() {
            let item = try Self.stageSample(named: name, bytes: Self.makeSineWav(durationSeconds: 0.05, sampleRate: 48_000), root: inboxRoot)
            let batch = try OpusSharedContainer.writeBatchManifest(items: [item], overrideRoot: inboxRoot)
            try FileManager.default.setAttributes(
                [.modificationDate: Date(timeIntervalSinceNow: Double(index - 3) * 60)],
                ofItemAtPath: Self.manifestURL(batch, root: inboxRoot).path
            )
            items.append(item)
            batches.append(batch)
        }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            sharedInboxRootOverride: inboxRoot,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        func token(_ index: Int) throws -> String {
            try XCTUnwrap(session.sharedFiles.first { $0.value.batchId == batches[index].batchId }?.key)
        }
        func isKept(_ index: Int) -> Bool {
            FileManager.default.fileExists(atPath: inboxRoot.appendingPathComponent(items[index].relativePath).path)
        }
        func publish(_ revision: Int, phase: String, queued: Bool) {
            let snapshot = Self.makeSharedSnapshot(revision: revision, phase: phase, hasQueuedFile: queued)
            session.controlStore.applyState(snapshot)
            session.bridge.onStatePublished?(snapshot)
        }
        func pageReleases(_ token: String) async {
            await session.bridge.handleRawMessage(#"{"id":"r","operation":"imports.release","arguments":{"token":"\#(token)"}}"#)
        }

        session.consumePendingSharedBatches()
        session.controlStore.markPageReady()
        session.bridge.onPageReady?()
        XCTAssertEqual(session.importedSharedItemIds, [items[0].id], "The recording saved first opens first")

        _ = try session.fileStore.readImportWindow(token: try token(0), start: 0, end: 16)
        publish(1, phase: "ready", queued: false)
        publish(2, phase: "ready", queued: true)
        session.consumePendingSharedBatches()
        XCTAssertEqual(session.importedSharedItemIds, [items[0].id, items[1].id])

        await pageReleases(try token(1))
        XCTAssertTrue(isKept(1))
        publish(3, phase: "ready", queued: false)
        XCTAssertEqual(session.importedSharedItemIds, [items[0].id, items[1].id, items[1].id])

        _ = try session.fileStore.readImportWindow(token: try token(1), start: 0, end: 16)
        await pageReleases(try token(0))
        XCTAssertFalse(isKept(0))
        publish(4, phase: "ready", queued: false)
        XCTAssertEqual(session.importedSharedItemIds.last, items[2].id)

        session.webViewWebContentProcessDidTerminate(session.webView)
        for index in 1...2 {
            XCTAssertTrue(isKept(index))
            XCTAssertTrue(FileManager.default.fileExists(atPath: Self.manifestURL(batches[index], root: inboxRoot).path))
        }
    }

    func testAnOpenSharedRecordingIsThereAfterIosEndedTheAppUntilItsResultIsSaved() throws {
        let inboxRoot = try Self.makeTempDirectory("SharedAfterKill")
        defer { try? FileManager.default.removeItem(at: inboxRoot) }
        let item = try Self.stageSample(named: "Memo.wav", bytes: Self.patternBytes(count: 4_000, multiplier: 7), root: inboxRoot)
        let batch = try OpusSharedContainer.writeBatchManifest(items: [item], overrideRoot: inboxRoot)
        let claim = Self.manifestURL(batch, root: inboxRoot).deletingPathExtension().appendingPathExtension("claiming")

        OpusSharedContainer.receivePendingBatches(overrideRoot: inboxRoot) { _, _ in }
        XCTAssertTrue(FileManager.default.fileExists(atPath: claim.path), "The next launch finds the recording by its claim")

        OpusSharedContainer.recoverInterruptedClaims(overrideRoot: inboxRoot)
        XCTAssertTrue(FileManager.default.fileExists(atPath: claim.path))
        XCTAssertFalse(OpusSharedContainer.hasPendingBatches(overrideRoot: inboxRoot))

        OpusSharedContainer.finishBatch(batch.batchId, overrideRoot: inboxRoot)
        XCTAssertFalse(FileManager.default.fileExists(atPath: claim.path))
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
        let window = max(16, sampleRate / 200)
        let stride = max(1, sampleRate / 1000)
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

        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let wavURL = tempDir.appendingPathComponent("Note.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000).write(to: wavURL)
        try session.importExternalFileURL(wavURL, securityScoped: false)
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
        }
        let filesDir = inboxRoot.appendingPathComponent("Files", isDirectory: true)
        let remaining = (try? FileManager.default.contentsOfDirectory(atPath: filesDir.path)) ?? []
        XCTAssertTrue(remaining.isEmpty, "Canceled Share Extension stream must leave zero partial files")
    }

    @MainActor
    func testHardwareKeyboardCommandsFollowTheScreen() async throws {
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

        try session.importExternalFileURL(tempWAV, securityScoped: false)
        for _ in 0..<200 {
            if session.controlStore.state.phase == "ready" && !session.controlStore.state.busy { break }
            try await Task.sleep(nanoseconds: 25_000_000)
        }

        let readyInputs = Set((vc.keyCommands ?? []).compactMap { $0.input })
        XCTAssertTrue(readyInputs.contains("\r"), "Cmd+Return must be available when media is ready to convert")
        XCTAssertTrue(readyInputs.contains(" "), "Space preview toggle must be available when media is loaded and no text field is focused")

        session.controlStore.activeSheet = .details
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

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("opus-presets-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let inputURL = tempDir.appendingPathComponent("Sample.wav")
        try clipData.write(to: inputURL)

        try session.importExternalFileURL(inputURL, securityScoped: false)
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

        try session.importExternalFileURL(tempWAV, preferredName: "Interview.wav", securityScoped: false)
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

        spy.shouldCompleteExport = false
        let canceledSave = await session.controlStore.invoke("save")
        XCTAssertFalse(canceledSave.ok)
        XCTAssertEqual(canceledSave.reason, "canceled")
        XCTAssertFalse(session.controlStore.effectiveStatusIsError)
        XCTAssertEqual(session.controlStore.exportSuccessCounter, 0)
        XCTAssertEqual(session.controlStore.state.saveStatus, "")

        spy.shouldCompleteExport = true
        let completedSave = await session.controlStore.invoke("save")
        XCTAssertTrue(completedSave.ok)
        XCTAssertEqual(session.controlStore.exportSuccessCounter, 1)
        for _ in 0..<100 {
            if session.controlStore.state.saveStatus == "Saved to Files." { break }
            try await Task.sleep(nanoseconds: 20_000_000)
        }
        XCTAssertEqual(session.controlStore.state.saveStatus, "Saved to Files.")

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

        try session.importExternalFileURL(longURL, preferredName: "LongTalk.wav", securityScoped: false)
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

        let validWAV = tempDir.appendingPathComponent("Voice.wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 0.4, sampleRate: 48_000).write(to: validWAV)
        try session.importExternalFileURL(validWAV, preferredName: "Voice.wav", securityScoped: false)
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
        let url = try XCTUnwrap(OpusAboutSheet.privacyPolicyURL)
        XCTAssertEqual(url.scheme, "https")
        XCTAssertEqual(url.host, "shrinker.video")
        XCTAssertEqual(url.path, "/privacy")
        XCTAssertEqual(url.absoluteString, "https://shrinker.video/privacy")

        let sheet = OpusAboutSheet(
            appVersion: "1.6.10",
            mplNoticeText: "Mozilla Public License Version 2.0",
            thirdPartyNoticesText: "MediaBunny"
        )
        let host = UIHostingController(rootView: sheet)
        host.loadViewIfNeeded()
        XCTAssertNotNil(host.view)

        let combined = OpusAboutSheet.combinedLicensesText(
            mplNoticeText: "Mozilla Public License Version 2.0",
            thirdPartyNoticesText: "Bundled notices"
        )
        XCTAssertTrue(combined.contains("Bundled notices"))
        XCTAssertTrue(combined.contains("Mozilla Public License Version 2.0"))
        let deduped = OpusAboutSheet.combinedLicensesText(
            mplNoticeText: "Mozilla Public License Version 2.0",
            thirdPartyNoticesText: "Bundled notices\nMozilla Public License Version 2.0"
        )
        XCTAssertEqual(deduped.components(separatedBy: "Mozilla Public License Version 2.0").count - 1, 1)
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

        let host = UIHostingController(rootView: OpusRootContainerView(
            store: store, appVersion: "1.6.10", mplNoticeText: "", thirdPartyNoticesText: ""))
        host.loadViewIfNeeded()
        XCTAssertNotNil(host.view)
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
    func testAnInvalidTypedTimeKeepsTheOldTimeAndSaysWhy() async throws {
        let session = try OpusSessionController()
        defer {
            session.schemeHandler.stop()
            session.fileStore.releaseAll()
        }
        try await session.waitUntilEngineReady()

        let tempWAV = FileManager.default.temporaryDirectory.appendingPathComponent("trim-err-\(UUID().uuidString).wav")
        try Self.makeMinimalStereoSineWAV(durationSeconds: 3.0, sampleRate: 48_000).write(to: tempWAV)
        defer { try? FileManager.default.removeItem(at: tempWAV) }

        try session.importExternalFileURL(tempWAV, preferredName: "Clip.wav", securityScoped: false)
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

        let dispatcher = OpusIntentDispatcher {
            try OpusSessionController(bundleDirectory: bundleRoot, nativeMode: true, loadEngineImmediately: false)
        }
        dispatcher.activeSession = sceneB
        let headless = try dispatcher.obtainHeadlessSession()
        XCTAssertFalse(headless === sceneB, "Background App Intent must use an isolated headless session instead of visible activeSession")
        XCTAssertTrue(dispatcher.hasHeadlessSession)

        let recorder = SerializedRunRecorder()
        let firstRun = Task {
            try await dispatcher.runSerialized {
                await recorder.add("first-start")
                try? await Task.sleep(nanoseconds: 40_000_000)
                await recorder.add("first-end")
            }
        }
        for _ in 0..<1000 where await recorder.events.isEmpty { try? await Task.sleep(nanoseconds: 1_000_000) }
        let secondRun = Task {
            try await dispatcher.runSerialized {
                await recorder.add("second-start")
                await recorder.add("second-end")
            }
        }
        try await firstRun.value
        try await secondRun.value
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
    func testVoiceOverAnnouncesEachStepOfAConversionAndOfACopy() {
        let store = ControlStore()
        func snapshot(revision: Int, phase: String, convertOn: Bool = true, progress: Double? = 0, statusText: String = "", statusKind: String = "") -> ControlStateSnapshot {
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
                artworkDataUrl: "",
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

        store.applyState(snapshot(revision: 2, phase: "ready"))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "File ready to convert.")

        store.applyState(snapshot(revision: 3, phase: "converting", progress: 0.02))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Conversion started.")

        store.applyState(snapshot(revision: 4, phase: "converting", progress: 0.14))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "10% converted.")

        store.applyState(snapshot(revision: 5, phase: "converting", progress: 0.53))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "50% converted.")

        store.applyState(snapshot(revision: 6, phase: "done", progress: 1.0))
        XCTAssertEqual(store.lastVoiceOverAnnouncement, "Conversion complete. Ready to save.")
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
    func testShareExtensionScrollsInCompactHeight() {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 360, height: 220))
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

        XCTAssertFalse(OpusIntakeRules.queuesBehindActiveMedia(isPageReady: true, phase: "ready", isBusy: false, fromSharedInbox: false))
        XCTAssertTrue(OpusIntakeRules.queuesBehindActiveMedia(isPageReady: true, phase: "done", isBusy: false, fromSharedInbox: false))
        XCTAssertTrue(OpusIntakeRules.queuesBehindActiveMedia(isPageReady: true, phase: "ready", isBusy: false, fromSharedInbox: true))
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

        XCTAssertEqual(OpusPhaseRules.clampedProgress(.nan).percent, 0)
        XCTAssertEqual(OpusPhaseRules.clampedProgress(0.429).percent, 42)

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

        let store1 = OpusOpenFileStore(storageURL: sessionFileURL)
        let session1 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store1
        )
        try await session1.waitUntilEngineReady()

        try session1.importExternalFileURL(firstURL, preferredName: "First.wav", securityScoped: true)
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

        session2.openPickedExternalFileURL(secondURL, alreadySecurityScoped: false)
        try await Self.waitUntilReady(session2, named: "Second.wav")
        let replacedRecord = try XCTUnwrap(store2.load())
        XCTAssertEqual(replacedRecord.preferredName, "Second.wav")
        let resolvedReplaced = try OpusBookmarkOperations.live.resolveBookmark(replacedRecord.bookmarkData)
        XCTAssertEqual(resolvedReplaced.url.standardizedFileURL, secondURL.standardizedFileURL)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.start"), 0.0, accuracy: 0.01)
        XCTAssertEqual(session2.controlStore.doubleValue(for: "trim.end"), 3.0, accuracy: 0.05)

        try session2.importExternalFileURL(
            stagedCopyURL,
            preferredName: "StagedFromPhotos.wav",
            securityScoped: false,
            deleteWhenReleased: true
        )
        XCTAssertNil(store2.load(), "Opening a non-in-place staged file must clear the prior bookmark")
        try await Self.waitUntilReady(session2, named: "StagedFromPhotos.wav")

        try session2.importExternalFileURL(firstURL, preferredName: "First.wav", securityScoped: true)
        try await Self.waitUntilReady(session2, named: "First.wav")
        XCTAssertNotNil(store2.load())

        let resetReply = await session2.controlStore.invoke("input.reset")
        XCTAssertTrue(resetReply.ok)
        XCTAssertNil(store2.load(), "Bookmark must be cleared when the person resets")
        XCTAssertFalse(FileManager.default.fileExists(atPath: sessionFileURL.path))

        try session2.importExternalFileURL(secondURL, preferredName: "Second.wav", securityScoped: true)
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
            securityScopeURL: originalURL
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

        let killedWorkspace = tempRoot.appendingPathComponent("OpusFileStore-killed-run", isDirectory: true)
        let killedFileStore = OpusFileStore(workspaceURL: killedWorkspace)
        let store1 = OpusOpenFileStore(storageURL: sessionFileURL)
        let session1 = try OpusSessionController(
            nativeMode: true,
            openFileStore: store1
        )
        try await session1.waitUntilEngineReady()

        try session1.importExternalFileURL(lectureURL, preferredName: "Lecture.wav", securityScoped: true)
        try await Self.waitUntilReady(session1, named: "Lecture.wav")

        let fmtReply = await session1.controlStore.invoke("format", value: .string("mp3"))
        XCTAssertTrue(fmtReply.ok)
        let rateReply = await session1.controlStore.invoke("bitrate", value: .string("160000"))
        XCTAssertTrue(rateReply.ok)
        let trimS = await session1.controlStore.invoke("trim.start", value: .number(0.2))
        XCTAssertTrue(trimS.ok)
        let trimE = await session1.controlStore.invoke("trim.end", value: .number(1.8))
        XCTAssertTrue(trimE.ok)

        let inFlight = try killedFileStore.beginOutput(name: "Lecture.mp3", mime: "audio/mpeg", origin: OpusSchemeHandler.origin)
        try killedFileStore.writeOutputChunk(token: inFlight.token, offset: 0, data: Data("ID3-half-written-partial".utf8))
        let killedOutputsDir = killedWorkspace.appendingPathComponent("Outputs", isDirectory: true)
        let partialFilesBefore = try FileManager.default.contentsOfDirectory(atPath: killedOutputsDir.path)
        XCTAssertEqual(partialFilesBefore.count, 1)

        session1.tearDown()
        OpusFileStore.unregisterActiveWorkspace(killedWorkspace)
        XCTAssertTrue(FileManager.default.fileExists(atPath: killedOutputsDir.path))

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

        let convertAgain = await session2.controlStore.invoke("convert")
        XCTAssertTrue(convertAgain.ok)
        XCTAssertEqual(session2.controlStore.state.phase, "done")
        let sealedToken = try XCTUnwrap(session2.controlStore.state.document.outputToken)
        let sealedMP3 = try session2.fileStore.sealedOutputData(token: sealedToken)
        XCTAssertEqual(sealedMP3.name, "Lecture.mp3")
        XCTAssertGreaterThan(sealedMP3.data.count, 128)
    }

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

    @MainActor
    func testOutputLimitDiscardsPartialFileExportHardLinkSurvivesRepeatedShareAndPresenterWaitsForTransientMenu() async throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }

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
    func testBackgroundExpirationRunsCleanupBeforeEndingAssertionAndItsMessageSurvivesTrailingProgress() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("BgExpireBundle")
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

        session.controlStore.publishNativeStatus("Conversion stopped for Interview.m4a.", isError: true)
        let stoppedBanner = try XCTUnwrap(session.controlStore.effectiveStatusText)
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)

        let trailingProgress = snapshot(revision: 11, phase: "converting", busy: true)
        session.controlStore.applyState(trailingProgress)
        XCTAssertEqual(session.controlStore.effectiveStatusText, stoppedBanner, "Trailing converting progress must not wipe the message")
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)

        let readyAfterCancel = snapshot(revision: 12, phase: "ready", busy: false)
        session.controlStore.applyState(readyAfterCancel)
        XCTAssertEqual(session.controlStore.effectiveStatusText, stoppedBanner)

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
            securityScoped: true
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
            if session1.fileStore.activeImportCount == 1
                && !session1.fileStore.holdsUnreadImport
                && session1.controlStore.state.phase == "ready"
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
        session1.tearDown()
        XCTAssertTrue(openStore.hasSavedRecord, "Closing the app keeps yesterday's bookmark")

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

        XCTAssertTrue(session.isExternalOpenInFlight, "Cloud Open In must materialize off MainActor and mark external open in flight")
        XCTAssertFalse(FileManager.default.fileExists(atPath: extraInboxWAV.path), "Extra Inbox copy must still be cleaned up synchronously")

        session.restorePersistedOpenFileIfNeeded()
        let reachedWorker = await Task.detached { gate.waitUntilPaused() }.value
        XCTAssertTrue(reachedWorker, "Cloud download coordinator must reach background worker without blocking MainActor")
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

        let chosenMovieType = OpusSharedContainer.preferredMovieTypeIdentifier(
            registeredTypeIdentifiers: [UTType.quickTimeMovie.identifier, UTType.movie.identifier],
            hasConformingType: { _ in true }
        )
        XCTAssertEqual(chosenMovieType, UTType.quickTimeMovie.identifier)

        let dualDisposition = OpusSharedContainer.classifyAttachment(
            registeredTypeIdentifiers: [UTType.fileURL.identifier, UTType.data.identifier],
            suggestedName: "Podcast.opus"
        )
        XCTAssertEqual(dualDisposition, .supported(typeIdentifier: UTType.data.identifier))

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

        let slowProvider = NSItemProvider()
        let providerDriver = CancellableItemProviderTestDriver()
        providerDriver.register(on: slowProvider, typeIdentifier: UTType.quickTimeMovie.identifier)

        let cancelRoot = tempRoot.appendingPathComponent("CancelRoot", isDirectory: true)
        let startedSlow = OpusSharedContainer.beginStagingFromItemProvider(
            slowProvider,
            typeIdentifier: UTType.quickTimeMovie.identifier,
            overrideRoot: cancelRoot
        )
        let stagingTask = Task.detached {
            try await startedSlow.latch.wait(cancelling: startedSlow.token)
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

    @MainActor
    func testBridgeAcceptsLargeEmbeddedArtworkStateDownsamplesDataURLThumbnailsAndCleansCopiedArtworkFile() async throws {
        let tempRoot = try Self.makeTempDirectory("LargeArtworkBridgeAndThumb")
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let rendererFormat = UIGraphicsImageRendererFormat()
        rendererFormat.scale = 1.0
        let largeImage = UIGraphicsImageRenderer(size: CGSize(width: 2400, height: 1800), format: rendererFormat).image { ctx in
            UIColor.systemTeal.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 2400, height: 1800))
            UIColor.orange.setFill()
            ctx.fill(CGRect(x: 300, y: 300, width: 900, height: 900))
        }
        let pngData = try XCTUnwrap(largeImage.pngData())
        let dataURL = "data:image/png;base64," + pngData.base64EncodedString()
        let thumb = try XCTUnwrap(OpusFormat.decodeDataURLImage(dataURL))
        let cgThumb = try XCTUnwrap(thumb.cgImage)
        XCTAssertLessThanOrEqual(max(cgThumb.width, cgThumb.height), 528)
        XCTAssertEqual(cgThumb.width, 528)

        let session = try OpusSessionController(nativeMode: true, loadEngineImmediately: false)
        defer { session.tearDown() }

        let paddedBase64 = String(repeating: "QUJDRA==", count: 360_000)
        let bigArtworkURL = "data:image/jpeg;base64," + paddedBase64
        let stateEnvelope: [String: Any] = [
            "id": "req-big-art",
            "operation": "controls.state",
            "arguments": [
                "revision": 7,
                "values": [:],
                "phase": "ready",
                "busy": false,
                "dirty": false,
                "canUndo": false,
                "canRedo": false,
                "canConvert": true,
                "canSave": false,
                "canShare": false,
                "artworkDataUrl": bigArtworkURL,
                "pro": ["unlocked": false, "pending": false],
                "document": ["name": "Cover.mp3"],
            ] as [String: Any],
        ]
        let rawJSONData = try JSONSerialization.data(withJSONObject: stateEnvelope)
        XCTAssertGreaterThan(rawJSONData.count, 2 * 1024 * 1024)
        let rawJSONString = try XCTUnwrap(String(data: rawJSONData, encoding: .utf8))

        await session.bridge.handleRawMessage(rawJSONString)
        XCTAssertEqual(session.controlStore.state.revision, 7, "controls.state > 2 MB with embedded cover art must not be dropped")
        XCTAssertEqual(session.controlStore.state.phase, "ready")
        XCTAssertEqual(session.controlStore.state.artworkDataUrl?.count, bigArtworkURL.count)

        let copiedArtworkURL = tempRoot.appendingPathComponent("PickedCover.png")
        try pngData.write(to: copiedArtworkURL)
        let consumed = OpusSessionController.consumeCopiedArtworkFile(at: copiedArtworkURL)
        XCTAssertNotNil(consumed)
        XCTAssertFalse(FileManager.default.fileExists(atPath: copiedArtworkURL.path), "asCopy artwork temp file must be removed")
    }

    @MainActor
    func testShortcutConversionStreamsFileBackedIntentFileWithoutFullHeapLoadAndSweepsStaleShortcutOutputs() async throws {
        let tempRoot = try Self.makeTempDirectory("FileBackedShortcutConversion")
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let sourceWAV = tempRoot.appendingPathComponent("LongRecording.wav")
        try Self.makeSineWav(durationSeconds: 0.5, sampleRate: 48_000).write(to: sourceWAV)

        let session = try OpusSessionController(nativeMode: true, loadEngineImmediately: true)
        defer { session.tearDown() }
        try await session.waitUntilEngineReady()

        let inputIntentFile = IntentFile(fileURL: sourceWAV, filename: "LongRecording.wav", type: .wav)
        let outputIntentFile = try await session.runShortcutConversion(
            inputFile: inputIntentFile,
            format: "opus",
            speech: true,
            channels: nil
        )
        let outputURL = try XCTUnwrap(outputIntentFile.fileURL, "Shortcut conversion must return a file-backed IntentFile on disk")
        defer { try? FileManager.default.removeItem(at: outputURL.deletingLastPathComponent()) }
        XCTAssertTrue(FileManager.default.fileExists(atPath: sourceWAV.path), "Caller-owned fileURL input must never be deleted by Shortcut conversion")
        XCTAssertTrue(FileManager.default.fileExists(atPath: outputURL.path))
        XCTAssertEqual(outputIntentFile.filename, "LongRecording.opus")
        let magic = try FileHandle(forReadingFrom: outputURL).read(upToCount: 4)
        XCTAssertEqual(magic, Data("OggS".utf8))

        let shortcutOutRoot = tempRoot.appendingPathComponent("ShortcutOutSweep", isDirectory: true)
        let staleSlot = shortcutOutRoot.appendingPathComponent("old-slot", isDirectory: true)
        let freshSlot = shortcutOutRoot.appendingPathComponent("fresh-slot", isDirectory: true)
        try FileManager.default.createDirectory(at: staleSlot, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: freshSlot, withIntermediateDirectories: true)
        try FileManager.default.setAttributes(
            [.modificationDate: Date().addingTimeInterval(-7200)],
            ofItemAtPath: staleSlot.path
        )
        XCTAssertEqual(OpusSessionController.sweepStaleShortcutOutputs(in: shortcutOutRoot), 0, "A Shortcut still working through a long list keeps its first results")
        let swept = OpusSessionController.sweepStaleShortcutOutputs(in: shortcutOutRoot, minimumAgeSeconds: 3600)
        XCTAssertEqual(swept, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleSlot.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: freshSlot.path))
    }
    func testSweepStaleWorkspacesNeverDeletesLiveRegisteredWorkspaceWithoutExclusionSnapshot() throws {
        let root = try Self.makeTempDirectory("SweepLiveWorkspaceRace")
        defer { try? FileManager.default.removeItem(at: root) }

        let liveURL = root.appendingPathComponent("OpusFileStore-live", isDirectory: true)
        let liveStore = OpusFileStore(workspaceURL: liveURL)
        defer { liveStore.releaseAll() }

        let stagedFilesDir = liveURL.appendingPathComponent("Files", isDirectory: true)
        try FileManager.default.createDirectory(at: stagedFilesDir, withIntermediateDirectories: true)
        let inFlightFile = stagedFilesDir.appendingPathComponent("inflight.mov", isDirectory: false)
        try Data("video-bytes".utf8).write(to: inFlightFile)

        let sweptLiveOnly = OpusFileStore.sweepStaleWorkspaces(
            in: root,
            excluding: [],
            minimumAgeSeconds: 0,
            now: Date().addingTimeInterval(60)
        )
        XCTAssertEqual(sweptLiveOnly, 0, "A registered live workspace must survive even when registered after the exclusion snapshot")
        XCTAssertTrue(FileManager.default.fileExists(atPath: liveURL.appendingPathComponent("Outputs").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: inFlightFile.path))

        let staleURL = root.appendingPathComponent("OpusFileStore-stale", isDirectory: true)
        try FileManager.default.createDirectory(at: staleURL, withIntermediateDirectories: true)
        let sweptWithOrphan = OpusFileStore.sweepStaleWorkspaces(
            in: root,
            excluding: [],
            minimumAgeSeconds: 0,
            now: Date().addingTimeInterval(60)
        )
        XCTAssertEqual(sweptWithOrphan, 1)
        XCTAssertFalse(FileManager.default.fileExists(atPath: staleURL.path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: liveURL.appendingPathComponent("Outputs").path))
        XCTAssertTrue(FileManager.default.fileExists(atPath: inFlightFile.path))
    }
    func testReopenBookmarkMintsFullSecurityScopedBookmarkWhileAccessIsActive() async throws {
        let root = try Self.makeTempDirectory("FullSecurityScopeBookmark")
        defer { try? FileManager.default.removeItem(at: root) }

        let externalWAV = root.appendingPathComponent("CloudRecording.wav", isDirectory: false)
        let wavBytes = Self.makeSineWav(durationSeconds: 0.1, sampleRate: 48_000)
        try wavBytes.write(to: externalWAV)

        let sessionFileURL = root.appendingPathComponent("open-file-session.json", isDirectory: false)
        let driver = OpusBookmarkTestDriver()
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("BookmarkScopeBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        do {
            let session1 = try OpusSessionController(
                bundleDirectory: bundleRoot,
                nativeMode: true,
                openFileStore: OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations),
                loadEngineImmediately: false
            )
            let scoped = session1.securityScope.startAccess(externalWAV)
            XCTAssertTrue(scoped)
            session1.openPickedExternalFileURL(externalWAV, alreadySecurityScoped: scoped)
            for _ in 0..<80 {
                if session1.fileStore.activeImportCount == 1 { break }
                try await Task.sleep(nanoseconds: 10_000_000)
            }
            XCTAssertEqual(session1.fileStore.activeImportCount, 1)
            XCTAssertTrue(driver.mintedWhileScopeActive, "Bookmark must be minted while security-scoped resource access is active")
            session1.tearDown()
        }

        XCTAssertEqual(driver.activeScopeCount, 0, "Teardown must balance security-scoped resource stopAccess")

        let persisted = try XCTUnwrap(OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations).load())
        XCTAssertEqual(String(data: persisted.bookmarkData.prefix(4), encoding: .ascii), "book")
        XCTAssertTrue(persisted.securityScoped)

        let reopenedStore = OpusOpenFileStore(storageURL: sessionFileURL, operations: driver.operations)
        let resolved = try XCTUnwrap(reopenedStore.resolveForLaunch())
        XCTAssertEqual(driver.activeScopeCount, 1, "Launch resolution must re-activate security-scoped access from full bookmark")
        XCTAssertGreaterThanOrEqual(resolved.fileDescriptor, 0)
        Darwin.close(resolved.fileDescriptor)
        if resolved.securityScoped {
            driver.operations.stopAccess(resolved.scopeURL)
        }
        XCTAssertEqual(driver.activeScopeCount, 0)
    }
    func testControlStateSnapshotAndBridgeDecodeFractionalNumbersCleanly() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("FractionalStateDecodeBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let rawMessage = """
        {
          "id": "req-frac-1",
          "operation": "controls.state",
          "arguments": {
            "revision": 9.0,
            "values": { "trim.start": 1.25, "format": "opus" },
            "phase": "ready",
            "busy": false,
            "dirty": false,
            "canUndo": false,
            "canRedo": false,
            "canConvert": true,
            "canSave": false,
            "canShare": false,
            "progress": 0.0,
            "scanDirection": -0.75,
            "scanRate": 1.5,
            "pro": { "unlocked": true, "pending": false },
            "document": {
              "name": "Interview.wav",
              "sourceName": "Interview.wav",
              "codec": "PCM",
              "sampleRate": 44100.5,
              "sourceChannels": 2.0,
              "size": 1048576.25,
              "duration": 18.75,
              "outputName": "Interview.opus",
              "outputBytes": 262144.75,
              "outputToken": "tok-1"
            }
          }
        }
        """

        await session.bridge.handleRawMessage(rawMessage)
        let state = session.controlStore.state
        XCTAssertEqual(state.revision, 9)
        XCTAssertEqual(state.phase, "ready")
        XCTAssertEqual(state.scanDirection, -1)
        XCTAssertEqual(state.scanRate, 2)
        XCTAssertEqual(state.document.sampleRate, 44_101)
        XCTAssertEqual(state.document.sourceChannels, 2)
        XCTAssertEqual(state.document.size, 1_048_576)
        XCTAssertEqual(state.document.outputBytes, 262_145)

        let reEncoded = try JSONEncoder().encode(state)
        let roundTripped = try JSONDecoder().decode(ControlStateSnapshot.self, from: reEncoded)
        XCTAssertEqual(roundTripped, state)

        let invalidNonNumeric = Data(#"{"name":"Bad.wav","sampleRate":"not-a-number"}"#.utf8)
        XCTAssertThrowsError(try JSONDecoder().decode(ControlDocumentSummary.self, from: invalidNonNumeric))
    }

    @MainActor
    func testShareExtensionFallsBackAcrossAttachmentsAndAppliesBackgroundProtection() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("opus-hardening-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: root) }

        let missingSource = root.appendingPathComponent("missing.wav")
        let validSource = root.appendingPathComponent("clip.wav")
        let wavHeader = Data([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45]) + Data(repeating: 0x00, count: 64)
        try wavHeader.write(to: validSource)

        let brokenProvider = NSItemProvider()
        brokenProvider.suggestedName = "broken.wav"
        brokenProvider.registerFileRepresentation(forTypeIdentifier: UTType.wav.identifier, fileOptions: [], visibility: .all) { completion in
            completion(missingSource, false, nil)
            return nil
        }
        let workingProvider = NSItemProvider()
        workingProvider.suggestedName = "working.wav"
        workingProvider.registerFileRepresentation(forTypeIdentifier: UTType.wav.identifier, fileOptions: [], visibility: .all) { completion in
            completion(validSource, false, nil)
            return nil
        }

        let fallbackStaged = try await OpusSharedContainer.stageFirstValidCandidate(
            [
                OpusShareAttachmentCandidate(provider: brokenProvider, typeIdentifier: UTType.wav.identifier),
                OpusShareAttachmentCandidate(provider: workingProvider, typeIdentifier: UTType.wav.identifier),
            ],
            overrideRoot: root
        )
        XCTAssertEqual(fallbackStaged.originalName, "working.wav")
        XCTAssertEqual(fallbackStaged.byteCount, Int64(wavHeader.count))
        OpusSharedContainer.removeStagedItem(fallbackStaged, overrideRoot: root)

        let storeWorkspace = root.appendingPathComponent("StoreWorkspace", isDirectory: true)
        let store = OpusFileStore(workspaceURL: storeWorkspace)
        let begun = try store.beginOutput(name: "episode.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        _ = try store.writeOutputChunk(token: begun.token, offset: 0, data: Data([0x4F, 0x67, 0x67, 0x53]))
        _ = try store.sealOutput(token: begun.token, expectedSize: 4)
        let namedURL = try store.prepareNamedExportURL(token: begun.token, preferredName: "episode.opus")
        XCTAssertTrue(FileManager.default.fileExists(atPath: namedURL.path))
        store.releaseAll()
    }

    @MainActor
    func testHeldTouchReleaseAndArtworkDecompressionBombGuards() throws {
        let hostView = UIView(frame: CGRect(x: 0, y: 0, width: 100, height: 100))
        let pan = UIPanGestureRecognizer()
        hostView.addGestureRecognizer(pan)
        SceneDelegate.releaseHeldTouchRecognizers(in: hostView)
        XCTAssertTrue(pan.isEnabled)

        XCTAssertTrue(OpusSessionController.isArtworkWithinDecodeBudget(pixelWidth: 8064, pixelHeight: 6048, canStreamDownsample: true))
        XCTAssertFalse(OpusSessionController.isArtworkWithinDecodeBudget(pixelWidth: 8064, pixelHeight: 6048, canStreamDownsample: false))
        XCTAssertFalse(OpusSessionController.isArtworkWithinDecodeBudget(pixelWidth: 20_000, pixelHeight: 20_000, canStreamDownsample: true))

        XCTAssertFalse(
            OpusSessionController.canDownsampleArtworkWhileDecoding(
                sourceType: "public.png",
                imageCount: 1,
                properties: [:],
                pngInterlacedHeader: true
            )
        )
        XCTAssertTrue(
            OpusSessionController.canDownsampleArtworkWhileDecoding(
                sourceType: "public.heic",
                imageCount: 1,
                properties: [
                    kCGImagePropertyTIFFDictionary: [
                        kCGImagePropertyTIFFTileWidth: 512,
                        kCGImagePropertyTIFFTileLength: 512,
                    ]
                ]
            )
        )
        XCTAssertFalse(
            OpusSessionController.canDownsampleArtworkWhileDecoding(
                sourceType: "public.heic",
                imageCount: 1,
                properties: [:]
            )
        )

        let bombURL = FileManager.default.temporaryDirectory.appendingPathComponent("bomb-\(UUID().uuidString).png")
        defer { try? FileManager.default.removeItem(at: bombURL) }
        let bombBytes: [UInt8] = [
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A,
            0x00, 0x00, 0x00, 0x0D, 0x49, 0x48, 0x44, 0x52,
            0x00, 0x00, 0x27, 0x10, 0x00, 0x00, 0x27, 0x10,
            0x08, 0x06, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00,
        ]
        try Data(bombBytes).write(to: bombURL)
        XCTAssertNil(OpusSessionController.prepareArtworkPayload(from: bombURL))
    }

    @MainActor
    func testShortcutIntentsOpenAppAndHideHeadlessWebViewFromAccessibility() throws {
        XCTAssertTrue(ConvertToOpusIntent.openAppWhenRun)
        XCTAssertTrue(ConvertToMP3Intent.openAppWhenRun)
        XCTAssertTrue(ConvertToWAVIntent.openAppWhenRun)
        XCTAssertTrue(ConvertToFLACIntent.openAppWhenRun)
        XCTAssertTrue(ConvertToM4AIntent.openAppWhenRun)
        XCTAssertTrue(ConvertToFormatIntent.openAppWhenRun)

        let session = try OpusSessionController(loadEngineImmediately: false)
        defer { session.tearDown() }
        session.attachHeadlessWebViewIfNeeded()
        if session.webView.superview != nil {
            XCTAssertFalse(session.webView.isUserInteractionEnabled)
            XCTAssertFalse(session.webView.isAccessibilityElement)
            XCTAssertTrue(session.webView.accessibilityElementsHidden)
        }
    }

    func testArtworkHeadPeeksNonDestructivelyThenGetTakesOnceAndSecondGetIs404() async throws {
        let store = OpusFileStore()
        defer { store.releaseAll() }
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("ArtworkHeadPeekBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let handler = try OpusSchemeHandler(bundleDirectory: bundleRoot, fileStore: store)
        defer { handler.stop() }

        let artworkBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x11, 0x22, 0x33, 0x44])
        let registered = store.registerArtwork(data: artworkBytes, mime: "image/png", origin: handler.origin)
        XCTAssertEqual(store.activeArtworkCount, 1)
        let artURL = try XCTUnwrap(URL(string: registered.url))

        var headRequest = URLRequest(url: artURL)
        headRequest.httpMethod = "HEAD"
        let (headBody, headResponse) = try await performSchemeRequest(handler, request: headRequest)
        XCTAssertEqual(headResponse.statusCode, 200)
        XCTAssertEqual(headResponse.value(forHTTPHeaderField: "Content-Type"), "image/png")
        XCTAssertEqual(headResponse.value(forHTTPHeaderField: "Content-Length"), String(artworkBytes.count))
        XCTAssertTrue(headBody.isEmpty)
        XCTAssertEqual(store.activeArtworkCount, 1)

        let (getBody, getResponse) = try await performSchemeGet(handler, url: artURL)
        XCTAssertEqual(getResponse.statusCode, 200)
        XCTAssertEqual(getResponse.value(forHTTPHeaderField: "Content-Type"), "image/png")
        XCTAssertEqual(getBody, artworkBytes)
        XCTAssertEqual(store.activeArtworkCount, 0)

        let (_, secondGetResponse) = try await performSchemeGet(handler, url: artURL)
        XCTAssertEqual(secondGetResponse.statusCode, 404)

        var secondHeadRequest = URLRequest(url: artURL)
        secondHeadRequest.httpMethod = "HEAD"
        let (_, secondHeadResponse) = try await performSchemeRequest(handler, request: secondHeadRequest)
        XCTAssertEqual(secondHeadResponse.statusCode, 404)
    }

    func testEngineWebViewSuppressesFocusAndBridgeTracksTimeoutAndWaiterCancellation() async throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("FocusAndCancellationBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let hostVC = OpusViewController(session: session)
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 393, height: 852))
        window.rootViewController = hostVC
        window.makeKeyAndVisible()
        hostVC.loadViewIfNeeded()
        session.attachHeadlessWebViewIfNeeded()

        XCTAssertFalse(hostVC.canBecomeFirstResponder)
        let engineWebView = try XCTUnwrap(session.webView as? OpusEngineWebView)
        XCTAssertTrue(engineWebView.suppressesFocus)
        XCTAssertFalse(engineWebView.canBecomeFirstResponder)
        XCTAssertFalse(engineWebView.becomeFirstResponder())
        XCTAssertFalse(engineWebView.canBecomeFocused)
        XCTAssertFalse(engineWebView.scrollView.isUserInteractionEnabled)
        XCTAssertFalse(engineWebView.hasFirstResponderInSubtree)
        XCTAssertNil(engineWebView.hitTest(CGPoint(x: 0.5, y: 0.5), with: nil))

        let bootstrap = try XCTUnwrap(OpusBridge.makeBootstrapScript(nativeMode: true))
        XCTAssertTrue(bootstrap.source.contains("HTMLElement.prototype.focus = noopFocus"))

        let unstartedSession = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { unstartedSession.tearDown() }

        let waiterTask = Task { @MainActor in
            try await unstartedSession.waitUntilEngineReady()
        }
        try await Task.sleep(nanoseconds: 20_000_000)
        waiterTask.cancel()
        do {
            try await waiterTask.value
            XCTFail("Canceled waitUntilEngineReady waiter should throw CancellationError")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(unstartedSession.pendingReadyWaiterCount, 0)
        let invokeTask = Task { @MainActor in
            await session.bridge.invokeControlOnPage(id: "convert")
        }
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(session.bridge.activeTimeoutTaskCount, 1)
        invokeTask.cancel()
        let canceledReply = await invokeTask.value
        XCTAssertFalse(canceledReply.ok)
        XCTAssertEqual(canceledReply.reason, "canceled")
        try await Task.sleep(nanoseconds: 20_000_000)
        XCTAssertEqual(session.bridge.activeTimeoutTaskCount, 0)
    }

    func testLocalOpenInSingleUnsupportedFilePublishesPlainErrorBanner() throws {
        let tempDir = try Self.makeTempDirectory("LocalSingleUnsupportedIntake")
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let badPDF = tempDir.appendingPathComponent("Contract.pdf")
        try Data("%PDF-1.7\n".utf8).write(to: badPDF)

        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("LocalUnsupportedBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        SceneDelegate.importCoalescedFileEntries([(url: badPDF, openInPlace: true)], in: session)
        XCTAssertTrue(session.controlStore.effectiveStatusIsError)
        let banner = try XCTUnwrap(session.controlStore.effectiveStatusText)
        XCTAssertTrue(banner.contains("Contract.pdf"))
    }
}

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

final class OpusResultBox<Value: Sendable>: Sendable {
    private let stored = Mutex<Result<Value, any Error>?>(nil)

    func set(_ result: Result<Value, any Error>) {
        stored.withLock { $0 = result }
    }

    var result: Result<Value, any Error>? {
        stored.withLock { $0 }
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

actor SerializedRunRecorder {
    private(set) var events: [String] = []
    func add(_ event: String) { events.append(event) }
}

private struct OpusBookmarkDriverState: Sendable {
    var allowStartAccess = true
    var forceNextResolveStale = false
    var activeScopes = 0
    var mintCount = 0
    var mintedWhileScopeActive = false
}

final class OpusBookmarkTestDriver: Sendable {
    private let state = Mutex(OpusBookmarkDriverState())

    var allowStartAccess: Bool {
        get { state.withLock { $0.allowStartAccess } }
        set { state.withLock { $0.allowStartAccess = newValue } }
    }

    var forceNextResolveStale: Bool {
        get { state.withLock { $0.forceNextResolveStale } }
        set { state.withLock { $0.forceNextResolveStale = newValue } }
    }

    var activeScopeCount: Int {
        state.withLock { $0.activeScopes }
    }

    var mintCount: Int {
        state.withLock { $0.mintCount }
    }

    var mintedWhileScopeActive: Bool {
        state.withLock { $0.mintedWhileScopeActive }
    }

    var operations: OpusBookmarkOperations {
        OpusBookmarkOperations(
            makeBookmark: { [weak self] url in
                self?.state.withLock { current in
                    current.mintCount += 1
                    if current.activeScopes > 0 {
                        current.mintedWhileScopeActive = true
                    }
                }
                return try OpusBookmarkOperations.live.makeBookmark(url)
            },
            resolveBookmark: { [weak self] data in
                let resolved = try OpusBookmarkOperations.live.resolveBookmark(data)
                let forced = self?.state.withLock { current -> Bool in
                    let value = current.forceNextResolveStale
                    current.forceNextResolveStale = false
                    return value
                } ?? false
                return (resolved.url, resolved.isStale || forced)
            },
            startAccess: { [weak self] _ in
                guard let self else { return false }
                return self.state.withLock { current in
                    guard current.allowStartAccess else { return false }
                    current.activeScopes += 1
                    return true
                }
            },
            stopAccess: { [weak self] _ in
                self?.state.withLock { current in
                    current.activeScopes = max(0, current.activeScopes - 1)
                }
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

extension OpusConverterTests {
    @MainActor
    func testAuthoritativeDocumentVideoFlagOverridesAmbiguousContainerExtension() {
        let store = ControlStore()
        let audioOnlyWebM = ControlStateSnapshot(
            revision: 1,
            values: [:],
            phase: "ready",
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
                name: "AudioOnly",
                sourceName: "AudioOnly.webm",
                codec: "OPUS",
                sampleRate: 48_000,
                sourceChannels: 2,
                size: 40_960,
                duration: 5.0,
                outputName: "AudioOnly.opus",
                outputBytes: 0,
                outputToken: "",
                video: false,
                mime: "audio/webm"
            )
        )
        store.applyState(audioOnlyWebM)
        XCTAssertFalse(store.isLoadedMediaVideo)

        let theoraOgg = ControlStateSnapshot(
            revision: 2,
            values: [:],
            phase: "ready",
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
                name: "Clip",
                sourceName: "Clip.ogg",
                codec: "VORBIS",
                sampleRate: 48_000,
                sourceChannels: 2,
                size: 98_304,
                duration: 7.0,
                outputName: "Clip.opus",
                outputBytes: 0,
                outputToken: "",
                video: true,
                mime: "video/ogg"
            )
        )
        store.applyState(theoraOgg)
        XCTAssertTrue(store.isLoadedMediaVideo)
    }

    @MainActor
    func testOutputFolderBookmarkSavesAutomaticallyDeduplicatesCollisionsHandlesMissingFolderAndClears() async throws {
        let tempDir = try Self.makeTempDirectory("OutputFolderAutoSave")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let folderStorageURL = tempDir.appendingPathComponent("ApplicationSupport/OpusConverter/output-folder.json")
        let exportFolderA = tempDir.appendingPathComponent("ConvertedAudio", isDirectory: true)
        let exportFolderB = tempDir.appendingPathComponent("RecoveredAudio", isDirectory: true)
        try FileManager.default.createDirectory(at: exportFolderA, withIntermediateDirectories: true)
        try FileManager.default.createDirectory(at: exportFolderB, withIntermediateDirectories: true)

        let driver = OpusBookmarkTestDriver()
        let folderStore = OpusOutputFolderStore(storageURL: folderStorageURL, operations: driver.operations)
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("OutputFolderBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }

        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            outputFolderStore: folderStore,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        XCTAssertNil(session.controlStore.outputFolderName)
        await session.selectOutputFolderURL(exportFolderA, securityScoped: true)
        XCTAssertEqual(session.controlStore.outputFolderName, "ConvertedAudio")
        XCTAssertTrue(FileManager.default.fileExists(atPath: folderStorageURL.path))
        XCTAssertEqual(driver.activeScopeCount, 0)

        let outBytes1 = Data("OggS-converted-payload-one".utf8)
        let started1 = try session.fileStore.beginOutput(name: "Episode.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: started1.token, offset: 0, data: outBytes1)
        _ = try session.fileStore.sealOutput(token: started1.token, expectedSize: Int64(outBytes1.count))

        func makeDoneSnap(revision: Int, bytes: Int64, token: String) -> ControlStateSnapshot {
            ControlStateSnapshot(
                revision: revision,
                values: ["output.convert": .bool(true)],
                phase: "done",
                busy: false,
                dirty: true,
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
                    name: "Episode",
                    sourceName: "Episode.wav",
                    codec: "WAV",
                    sampleRate: 48_000,
                    sourceChannels: 2,
                    size: 8192,
                    duration: 3.0,
                    outputName: "Episode.opus",
                    outputBytes: bytes,
                    outputToken: token
                )
            )
        }
        let doneSnap1 = makeDoneSnap(revision: 10, bytes: Int64(outBytes1.count), token: started1.token)
        session.controlStore.applyState(doneSnap1)
        session.scheduleAutomaticOutputFolderSaveIfNeeded(doneSnap1)
        await session.waitForAutomaticSaveIfNeeded()

        XCTAssertEqual(session.controlStore.automaticSavedFolderName, "ConvertedAudio")
        XCTAssertEqual(session.controlStore.automaticSavedFileName, "Episode.opus")
        XCTAssertNil(session.controlStore.automaticSaveErrorText)
        let savedData1 = try Data(contentsOf: exportFolderA.appendingPathComponent("Episode.opus"))
        XCTAssertEqual(savedData1, outBytes1)
        XCTAssertEqual(driver.activeScopeCount, 0)

        let outBytes2 = Data("OggS-converted-payload-two-collision".utf8)
        let started2 = try session.fileStore.beginOutput(name: "Episode.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: started2.token, offset: 0, data: outBytes2)
        _ = try session.fileStore.sealOutput(token: started2.token, expectedSize: Int64(outBytes2.count))

        driver.forceNextResolveStale = true
        let mintBefore = driver.mintCount
        let doneSnap2 = makeDoneSnap(revision: 11, bytes: Int64(outBytes2.count), token: started2.token)
        session.controlStore.applyState(doneSnap2)
        session.scheduleAutomaticOutputFolderSaveIfNeeded(doneSnap2)
        await session.waitForAutomaticSaveIfNeeded()

        XCTAssertGreaterThan(driver.mintCount, mintBefore)
        XCTAssertTrue(driver.mintedWhileScopeActive)
        XCTAssertEqual(session.controlStore.automaticSavedFileName, "Episode (1).opus")
        let savedData2 = try Data(contentsOf: exportFolderA.appendingPathComponent("Episode (1).opus"))
        XCTAssertEqual(savedData2, outBytes2)

        try FileManager.default.removeItem(at: exportFolderA)
        let outBytes3 = Data("OggS-converted-payload-three".utf8)
        let started3 = try session.fileStore.beginOutput(name: "Episode.opus", mime: "audio/ogg", origin: OpusSchemeHandler.origin)
        try session.fileStore.writeOutputChunk(token: started3.token, offset: 0, data: outBytes3)
        _ = try session.fileStore.sealOutput(token: started3.token, expectedSize: Int64(outBytes3.count))

        let doneSnap3 = makeDoneSnap(revision: 12, bytes: Int64(outBytes3.count), token: started3.token)
        session.controlStore.applyState(doneSnap3)
        session.scheduleAutomaticOutputFolderSaveIfNeeded(doneSnap3)
        await session.waitForAutomaticSaveIfNeeded()

        XCTAssertNil(session.controlStore.automaticSavedFolderName)
        XCTAssertNotNil(session.controlStore.automaticSaveErrorText)

        await session.selectOutputFolderURL(exportFolderB, securityScoped: true, retryCompletedOutput: true)
        XCTAssertEqual(session.controlStore.outputFolderName, "RecoveredAudio")
        XCTAssertEqual(session.controlStore.automaticSavedFolderName, "RecoveredAudio")
        XCTAssertNil(session.controlStore.automaticSaveErrorText)
        let savedData3 = try Data(contentsOf: exportFolderB.appendingPathComponent("Episode.opus"))
        XCTAssertEqual(savedData3, outBytes3)

        session.clearConfiguredOutputFolder()
        XCTAssertNil(session.controlStore.outputFolderName)
        XCTAssertFalse(folderStore.hasSavedFolder)
    }

    @MainActor
    func testBackgroundConversionSettingSummaryReflectsRefreshAndLowPowerModeAndOpensSettingsURL() {
        let store = ControlStore()
        store.refreshBackgroundSettingSummary(refreshStatus: .available, isLowPowerModeEnabled: false)
        XCTAssertEqual(store.backgroundSettingLabel, "Unrestricted")
        XCTAssertFalse(store.isBackgroundSettingRestricted)

        store.refreshBackgroundSettingSummary(refreshStatus: .denied, isLowPowerModeEnabled: false)
        XCTAssertEqual(store.backgroundSettingLabel, "Restricted")
        XCTAssertTrue(store.isBackgroundSettingRestricted)

        store.refreshBackgroundSettingSummary(refreshStatus: .restricted, isLowPowerModeEnabled: false)
        XCTAssertEqual(store.backgroundSettingLabel, "Restricted")
        XCTAssertTrue(store.isBackgroundSettingRestricted)

        store.refreshBackgroundSettingSummary(refreshStatus: .available, isLowPowerModeEnabled: true)
        XCTAssertEqual(store.backgroundSettingLabel, "Restricted")
        XCTAssertTrue(store.isBackgroundSettingRestricted)

        var openedURL: URL?
        let opened = OpusBackgroundCoordinator.openSystemSettings { url in
            openedURL = url
        }
        XCTAssertTrue(opened)
        XCTAssertEqual(openedURL?.absoluteString, UIApplication.openSettingsURLString)

        var callbackCount = 0
        store.onOpenBackgroundSettings = { callbackCount += 1 }
        store.openBackgroundSettings()
        XCTAssertEqual(callbackCount, 1)
    }

    @MainActor
    func testBackgroundNotificationCoordinatorSuppressesForegroundPromptsOnceAndPostsCompletionAndFailure() async throws {
        final class MockNotificationClient: OpusNotificationCenterClient {
            struct State: Sendable {
                var authorized: Bool = false
                var grantOnPrompt: Bool = true
                var promptCount: Int = 0
                var delivered: [OpusDeliveredNotificationRecord] = []
                var removedIds: [String] = []
            }

            let state = Mutex(State())

            func isAuthorizedForAlerts() async -> Bool {
                state.withLock { $0.authorized }
            }

            func requestAlertAuthorization() async -> Bool {
                state.withLock { current in
                    current.promptCount += 1
                    if current.grantOnPrompt {
                        current.authorized = true
                    }
                    return current.authorized
                }
            }

            func postNotification(identifier: String, title: String, body: String) async {
                state.withLock { current in
                    current.delivered.append(OpusDeliveredNotificationRecord(
                        identifier: identifier,
                        title: title,
                        body: body
                    ))
                }
            }

            func removeNotification(identifier: String) {
                state.withLock { current in
                    current.removedIds.append(identifier)
                }
            }
        }

        let tempDir = try Self.makeTempDirectory("NotificationCoordinatorTest")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let promptURL = tempDir.appendingPathComponent("ApplicationSupport/OpusConverter/notification-state.json")
        let mockClient = MockNotificationClient()
        let promptStore = OpusNotificationPromptStore(storageURL: promptURL)
        let coordinator = OpusNotificationCoordinator(
            client: mockClient,
            promptStore: promptStore,
            allowsSystemPrompt: true
        )
        defer { coordinator.tearDown() }

        coordinator.notifyCompletionIfBackgrounded(outputName: "Foreground.opus", folderName: nil)
        await coordinator.waitForPendingTasks()
        let fgDelivered = mockClient.state.withLock { $0.delivered }
        XCTAssertTrue(fgDelivered.isEmpty)

        coordinator.noteSceneForegroundChanged(isForeground: false, isConverting: true)
        await coordinator.waitForPendingTasks()
        let firstPromptCount = mockClient.state.withLock { $0.promptCount }
        XCTAssertEqual(firstPromptCount, 1)
        XCTAssertTrue(FileManager.default.fileExists(atPath: promptURL.path))

        coordinator.noteSceneForegroundChanged(isForeground: true, isConverting: true)
        coordinator.noteSceneForegroundChanged(isForeground: false, isConverting: true)
        await coordinator.waitForPendingTasks()
        let secondPromptCount = mockClient.state.withLock { $0.promptCount }
        XCTAssertEqual(secondPromptCount, 1)

        coordinator.notifyCompletionIfBackgrounded(outputName: "Lecture.opus", folderName: "Podcasts")
        await coordinator.waitForPendingTasks()
        let bgDelivered = mockClient.state.withLock { $0.delivered }
        XCTAssertEqual(bgDelivered.count, 1)
        XCTAssertEqual(bgDelivered.first?.title, "Audio Saved")
        XCTAssertEqual(bgDelivered.first?.body, "Lecture.opus · Podcasts")

        coordinator.notifyCompletionIfBackgrounded(outputName: "Lecture.opus", folderName: nil)
        await coordinator.waitForPendingTasks()
        XCTAssertEqual(mockClient.state.withLock { $0.delivered.last?.title }, "Audio Ready")

        coordinator.notifyFailureIfBackgrounded(body: "iOS stopped the conversion in the background. Tap Convert to try again.")
        await coordinator.waitForPendingTasks()
        let afterFail = mockClient.state.withLock { $0.delivered }
        XCTAssertEqual(afterFail.count, 3)
        XCTAssertEqual(afterFail.last?.title, "Audio Not Saved")

        coordinator.noteSceneForegroundChanged(isForeground: true, isConverting: false)
        let removedIds = mockClient.state.withLock { $0.removedIds }
        XCTAssertTrue(removedIds.contains(OpusNotificationCoordinator.completionIdentifier))
    }

    @MainActor
    func testOpeningTheAppAndConvertingDoNotWaitForTheNotificationService() {
        let coordinator = OpusNotificationCoordinator(allowsSystemPrompt: false)
        defer { coordinator.tearDown() }
        let mayAnswer = DispatchSemaphore(value: 0), answers = Mutex(0)
        OpusSystemNotificationCenterClient.queue.async {
            mayAnswer.wait()
            answers.withLock { $0 += 1 }
        }
        coordinator.noteSceneForegroundChanged(isForeground: true, isConverting: false)
        coordinator.noteConversionStarted()
        XCTAssertEqual(answers.withLock { $0 }, 0, "Both came back while the service was silent")
        mayAnswer.signal()
    }

    @MainActor
    func testDiagnosticsStorePersistsBoundedScrubbedRingBufferDeduplicatesRepeatsAndFormatsReport() throws {
        let tempDir = try Self.makeTempDirectory("DiagnosticsStoreTest")
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let storageURL = tempDir.appendingPathComponent("ApplicationSupport/OpusConverter/diagnostics.json")
        let store = OpusDiagnosticsStore(storageURL: storageURL)
        let t0 = Date(timeIntervalSince1970: 1_765_000_000)

        store.mark("INVALID ACTION", now: t0)
        XCTAssertEqual(store.snapshot().action, "startup")
        XCTAssertTrue(store.snapshot().events.isEmpty)

        store.mark("trim.open", now: t0)
        store.mark("trim.open", now: t0.addingTimeInterval(0.2))
        XCTAssertEqual(store.snapshot().action, "trim.open")
        XCTAssertEqual(store.snapshot().events.count, 1)

        let sampleDetail = "failed file:" + "/" + "/private/var/mobile/SecretSong.m4a and opus-app:" + "/" + "/localhost/imports/abc/media"
        store.record(
            kind: "intake",
            detail: sampleDetail,
            now: t0.addingTimeInterval(2.0)
        )
        store.record(
            kind: "intake",
            detail: sampleDetail,
            now: t0.addingTimeInterval(2.4)
        )
        XCTAssertEqual(store.snapshot().events.count, 2)
        XCTAssertFalse(store.snapshot().events.last?.contains("SecretSong.m4a") ?? true)
        XCTAssertTrue(store.snapshot().events.last?.contains("[URI]") ?? false)

        for idx in 0..<25 {
            store.record(
                kind: "step",
                detail: "item-\(idx)",
                now: t0.addingTimeInterval(Double(10 + idx * 2))
            )
        }
        let reloaded = OpusDiagnosticsStore(storageURL: storageURL)
        let snap = reloaded.snapshot()
        XCTAssertEqual(snap.action, "trim.open")
        XCTAssertEqual(snap.events.count, OpusDiagnosticsStore.maxEvents)
        XCTAssertTrue(snap.events.last?.contains("step item-24") ?? false)

        let report = reloaded.reportText(
            appVersion: "1.6.17",
            systemVersion: "26.0",
            deviceModel: "iPhone",
            now: t0.addingTimeInterval(100)
        )
        XCTAssertTrue(report.contains("Opus Converter diagnostics"))
        XCTAssertTrue(report.contains("This report is stored locally, never uploaded automatically."))
        XCTAssertTrue(report.contains("app.opusconverter"))
        XCTAssertTrue(report.contains("Recent actions and errors"))
    }

    @MainActor
    func testHardwareKeyboardOutputSettingsAndEscapeCloseEverySheet() throws {
        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("KeyCommandBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }

        let vc = OpusViewController(session: session)
        _ = vc.view
        XCTAssertNil(session.controlStore.activeSheet)
        vc.performOutputSettingsKeyCommand()
        XCTAssertEqual(session.controlStore.activeSheet, .outputSettings)
        vc.performCancelOrDismissKeyCommand()
        XCTAssertNil(session.controlStore.activeSheet)

        for sheet in [OpusDetailSheet.trim, .details] {
            session.controlStore.activeSheet = sheet
            vc.performOutputSettingsKeyCommand()
            XCTAssertEqual(session.controlStore.activeSheet, sheet, "Command-comma leaves an open sheet alone")
            vc.performCancelOrDismissKeyCommand()
            XCTAssertNil(session.controlStore.activeSheet)
        }
    }

    @MainActor
    func testSceneRoleFilterRejectsNonPrimaryExternalDisplayRolesAndUnwindowedPresenterReturnsNil() async throws {
        XCTAssertTrue(AppDelegate.isPrimaryApplicationSceneRole(.windowApplication))
        XCTAssertFalse(AppDelegate.isPrimaryApplicationSceneRole(.windowExternalDisplayNonInteractive))

        let bundleRoot = try Self.makeMinimalVerifiedWebBundle("SceneRolePresenterBundle")
        defer { try? FileManager.default.removeItem(at: bundleRoot) }
        let session = try OpusSessionController(
            bundleDirectory: bundleRoot,
            nativeMode: true,
            loadEngineImmediately: false
        )
        defer { session.tearDown() }
        let detachedVC = UIViewController()
        _ = detachedVC.view
        session.presentingController = detachedVC
        let resolvedDetached = await session.resolveAvailablePresenter()
        XCTAssertNil(resolvedDetached)

        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        window.rootViewController = detachedVC
        window.makeKeyAndVisible()
        defer {
            window.isHidden = true
            window.rootViewController = nil
        }
        let resolvedAttached = await session.resolveAvailablePresenter()
        XCTAssertTrue(resolvedAttached === detachedVC)
    }

    func testOpenFileStorePreservesSessionAcrossTransientLockErrorsAndProtectsStagedShortcutOutputs() throws {
        let fm = FileManager.default
        let tempDir = fm.temporaryDirectory.appendingPathComponent("opus-lock-test-\(UUID().uuidString)", isDirectory: true)
        try fm.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? fm.removeItem(at: tempDir) }

        let sampleAudio = tempDir.appendingPathComponent("voice.wav")
        try Data("RIFFtestWAVEfmt ".utf8).write(to: sampleAudio)
        let sessionJSON = tempDir.appendingPathComponent("Session/open-file-session.json")

        let lockFlag = Mutex(false)
        let store = OpusOpenFileStore(
            storageURL: sessionJSON,
            dataReader: { url in
                if lockFlag.withLock({ $0 }) {
                    throw NSError(domain: NSPOSIXErrorDomain, code: Int(EPERM))
                }
                return try Data(contentsOf: url)
            }
        )
        XCTAssertTrue(store.saveOpening(
            scopeURL: sampleAudio,
            readableURL: sampleAudio,
            preferredName: "voice.wav",
            securityScoped: false
        ))
        XCTAssertTrue(fm.fileExists(atPath: sessionJSON.path))

        lockFlag.withLock { $0 = true }
        XCTAssertEqual(store.load()?.preferredName, "voice.wav")

        let coldLockedStore = OpusOpenFileStore(
            storageURL: sessionJSON,
            dataReader: { _ in
                throw NSError(domain: NSCocoaErrorDomain, code: NSFileReadNoPermissionError)
            }
        )
        XCTAssertNil(coldLockedStore.load())
        XCTAssertTrue(fm.fileExists(atPath: sessionJSON.path))

        lockFlag.withLock { $0 = false }
        let unlockedStore = OpusOpenFileStore(storageURL: sessionJSON)
        XCTAssertEqual(unlockedStore.load()?.preferredName, "voice.wav")

        try Data("not-json".utf8).write(to: sessionJSON)
        let corruptStore = OpusOpenFileStore(storageURL: sessionJSON)
        XCTAssertNil(corruptStore.load())
        XCTAssertFalse(fm.fileExists(atPath: sessionJSON.path))

        let fileStore = OpusFileStore()
        defer { fileStore.releaseAll() }
        let payload = Data("OggS-opus-test-payload".utf8)
        let begun = try fileStore.beginOutput(name: "clip.opus", mime: "audio/ogg", origin: "opus-local:" + "/" + "/app")
        try fileStore.writeOutputChunk(token: begun.token, offset: 0, data: payload)
        _ = try fileStore.sealOutput(token: begun.token, expectedSize: Int64(payload.count))
        let outDir = tempDir.appendingPathComponent("ShortcutOutputs", isDirectory: true)
        let staged = try fileStore.stageSealedOutputFile(token: begun.token, destinationDirectory: outDir)
        XCTAssertTrue(fm.fileExists(atPath: staged.fileURL.path))
        if let protection = (try? fm.attributesOfItem(atPath: staged.fileURL.path))?[.protectionKey] as? FileProtectionType {
            XCTAssertEqual(protection, .completeUntilFirstUserAuthentication)
        }
    }

    func testLongNamesKeepTheirExtensionAndFitOnTheDisk() throws {
        for letter in ["a", "録", "क्षि", "👩‍👩‍👧"] {
            let name = OpusSharedContainer.sanitizeFileName(String(repeating: letter, count: 240) + ".m4a")
            XCTAssertTrue(name.hasSuffix(".m4a"), name)
            XCTAssertLessThanOrEqual(name.utf8.count, 180)
            XCTAssertTrue(name.hasPrefix(letter))
            let url = FileManager.default.temporaryDirectory.appendingPathComponent("\(String(repeating: "f", count: 32))-\(name)")
            defer { try? FileManager.default.removeItem(at: url) }
            XCTAssertNoThrow(try Data([1]).write(to: url))
        }
        XCTAssertEqual(OpusSharedContainer.sanitizeFileName("Interview 1.m4a"), "Interview 1.m4a")
        XCTAssertEqual(OpusSharedContainer.sanitizeFileName(".opus"), "audio.opus")
        XCTAssertEqual(OpusSharedContainer.sanitizeFileName(" .M4A"), "audio.M4A")
        XCTAssertEqual(OpusSharedContainer.sanitizeFileName(".Interview.m4a"), "Interview.m4a")
        XCTAssertEqual(OpusSharedContainer.sanitizeFileName("opus"), "opus")
        XCTAssertEqual(OpusSharedContainer.sanitizeFileName("a\u{202E}b\u{7}c.m4a"), "a_b_c.m4a")
    }

    func testOutputFolderIsKeptWhenItsRecordCannotBeReadYet() throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("opus-locked-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        let record = root.appendingPathComponent("output-folder.json")
        defer {
            try? FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: record.path)
            try? FileManager.default.removeItem(at: root)
        }
        try JSONEncoder().encode(OpusPersistedOutputFolder(bookmarkData: Data([1]), displayName: "Podcasts", securityScoped: false)).write(to: record)
        try FileManager.default.setAttributes([.posixPermissions: 0], ofItemAtPath: record.path)
        let store = OpusOutputFolderStore(storageURL: record)
        XCTAssertNil(store.load())
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: record.path)
        XCTAssertEqual(store.currentFolderName(), "Podcasts")
    }
}
