import Foundation
import SwiftUI
import WebKit
import XCTest
@testable import OpusConverter

private final class SchemeRequestTestTask: NSObject, WKURLSchemeTask, @unchecked Sendable {
    let request: URLRequest
    private let lock = NSLock()
    private var receivedResponse: URLResponse?
    private var receivedData = Data()
    private var finished = false
    private var continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>?

    init(request: URLRequest, continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>) {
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
        let response = receivedResponse
        let body = receivedData
        let cont = continuation
        continuation = nil
        lock.unlock()

        if let http = response as? HTTPURLResponse {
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
}

@MainActor
private final class SerializedTurnGate {
    private var continuation: CheckedContinuation<Void, Never>?
    private var isReleased = false
    private(set) var events: [String] = []

    func record(_ event: String) {
        events.append(event)
    }

    func wait() async {
        if isReleased { return }
        await withCheckedContinuation { cont in
            continuation = cont
        }
    }

    func release() {
        isReleased = true
        continuation?.resume()
        continuation = nil
    }
}

@MainActor
final class OpusConcurrencyAndErrorTests: XCTestCase {
    private func performRequest(
        _ handler: OpusSchemeHandler,
        request: URLRequest
    ) async throws -> (Data, HTTPURLResponse) {
        try await withCheckedThrowingContinuation { continuation in
            let task = SchemeRequestTestTask(request: request, continuation: continuation)
            handler.startTask(task)
        }
    }

    func testIntentDispatcherCancelsQueuedWaiterWithoutRunningWorkAndPreservesOrder() async throws {
        let dispatcher = OpusIntentDispatcher {
            try OpusSessionController(nativeMode: true, loadEngineImmediately: false)
        }
        let gate = SerializedTurnGate()

        let firstTask = Task {
            try await dispatcher.runSerialized {
                gate.record("first-start")
                await gate.wait()
                gate.record("first-end")
            }
        }
        while gate.events.isEmpty {
            await Task.yield()
        }
        XCTAssertTrue(dispatcher.isBusy)

        let canceledTask = Task {
            try await dispatcher.runSerialized {
                gate.record("canceled-should-not-run")
            }
        }
        await Task.yield()
        await Task.yield()

        let thirdTask = Task {
            try await dispatcher.runSerialized {
                gate.record("third-start")
                gate.record("third-end")
            }
        }
        await Task.yield()
        await Task.yield()

        canceledTask.cancel()
        let canceledResult = await canceledTask.result
        switch canceledResult {
        case .success:
            XCTFail("Canceled queued Shortcut must not succeed")
        case .failure(let error):
            XCTAssertTrue(error is CancellationError)
        }

        gate.release()
        try await firstTask.value
        try await thirdTask.value

        XCTAssertEqual(gate.events, ["first-start", "first-end", "third-start", "third-end"])
        XCTAssertFalse(dispatcher.isBusy)
    }

    func testHeadArtworkRequestDoesNotConsumeOneShotToken() async throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        defer {
            handler.stop()
            store.releaseAll()
        }

        let pngBytes = Data([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
        let registered = store.registerArtwork(data: pngBytes, mime: "image/png", origin: handler.origin)
        let artworkURL = try XCTUnwrap(URL(string: registered.url))

        var headRequest = URLRequest(url: artworkURL)
        headRequest.httpMethod = "HEAD"
        let (headData, headResp) = try await performRequest(handler, request: headRequest)
        XCTAssertEqual(headResp.statusCode, 200)
        XCTAssertTrue(headData.isEmpty)
        XCTAssertEqual(headResp.value(forHTTPHeaderField: "Content-Type"), "image/png")
        XCTAssertEqual(store.activeArtworkCount, 1)

        let (getData, getResp) = try await performRequest(handler, request: URLRequest(url: artworkURL))
        XCTAssertEqual(getResp.statusCode, 200)
        XCTAssertEqual(getData, pngBytes)
        XCTAssertEqual(store.activeArtworkCount, 0)

        let (_, secondGetResp) = try await performRequest(handler, request: URLRequest(url: artworkURL))
        XCTAssertEqual(secondGetResp.statusCode, 404)

        let fresh = store.registerArtwork(data: pngBytes, mime: "image/png", origin: handler.origin)
        let queryURL = try XCTUnwrap(URL(string: "\(fresh.url)?unexpected=1"))
        let (_, queryResp) = try await performRequest(handler, request: URLRequest(url: queryURL))
        XCTAssertEqual(queryResp.statusCode, 404)
        XCTAssertEqual(store.activeArtworkCount, 1)
    }

    func testTypedSchemeBridgeAndFeedbackErrorsPreserveDomainsAndDescriptions() {
        let missingDir = OpusSchemeHandlerError.missingWebBundleDirectory
        XCTAssertEqual((missingDir as NSError).domain, OpusSchemeHandler.errorDomain)
        XCTAssertEqual((missingDir as NSError).code, 1)
        XCTAssertFalse((missingDir.errorDescription ?? "").isEmpty)

        let sizeMismatch = OpusSchemeHandlerError.assetSizeMismatch(fileName: "Opus.html")
        XCTAssertEqual((sizeMismatch as NSError).code, 3)
        XCTAssertTrue((sizeMismatch.errorDescription ?? "").contains("Opus.html"))

        let digestMismatch = OpusSchemeHandlerError.assetDigestMismatch(fileName: "Opus.html")
        XCTAssertEqual((digestMismatch as NSError).code, 4)

        for codeSixError in [
            OpusSchemeHandlerError.invalidManifestHtmlEntry,
            OpusSchemeHandlerError.missingHtmlResource,
            OpusSchemeHandlerError.missingRequiredNotice(fileName: "MPL-2.0.txt"),
        ] {
            XCTAssertEqual((codeSixError as NSError).domain, OpusSchemeHandler.errorDomain)
            XCTAssertEqual((codeSixError as NSError).code, 6)
            XCTAssertFalse((codeSixError.errorDescription ?? "").isEmpty)
        }

        let bridgeError = OpusBridgeError.unsupportedOperation("unknown.op")
        XCTAssertEqual((bridgeError as NSError).domain, "OpusBridge")
        XCTAssertEqual((bridgeError as NSError).code, 404)
        XCTAssertEqual(bridgeError.errorDescription, "Unsupported bridge operation: unknown.op")

        for feedbackError in [OpusFeedbackError.empty, .tooLong, .tooLarge] {
            XCTAssertFalse((feedbackError.errorDescription ?? "").isEmpty)
        }
    }

    func testBridgeInvokeResolvesAndClearsPendingWaiterOnReplyAndProcessTermination() async throws {
        let store = OpusFileStore()
        let handler = try OpusSchemeHandler(fileStore: store)
        let controlStore = ControlStore()
        let bridge = OpusBridge(schemeHandler: handler, fileStore: store, controlStore: controlStore)
        defer {
            bridge.detachCoordinatorObservers()
            handler.stop()
            store.releaseAll()
        }

        let firstTask = Task {
            await bridge.invokeControlOnPage(id: "format", value: .string("opus"))
        }
        while bridge.pendingInvokeCount == 0 {
            await Task.yield()
        }
        XCTAssertEqual(bridge.pendingInvokeCount, 1)

        await bridge.handleRawMessage(#"{"id":"msg-1","operation":"controls.result","arguments":{"requestId":"native-1","ok":true}}"#)
        let firstReply = await firstTask.value
        XCTAssertTrue(firstReply.ok)
        XCTAssertEqual(firstReply.requestId, "native-1")
        XCTAssertEqual(bridge.pendingInvokeCount, 0)

        let secondTask = Task {
            await bridge.invokeControlOnPage(id: "convert")
        }
        while bridge.pendingInvokeCount == 0 {
            await Task.yield()
        }
        bridge.handleWebProcessTerminated()
        let secondReply = await secondTask.value
        XCTAssertFalse(secondReply.ok)
        XCTAssertEqual(secondReply.reason, "engine_restarted")
        XCTAssertEqual(bridge.pendingInvokeCount, 0)
    }

    func testGlyphShapeComputesNonEmptyBoundingBoxAndPath() {
        let shape = OpusGlyphShape(text: "42", size: 96)
        XCTAssertGreaterThan(shape.boundingBox.width, 0)
        XCTAssertGreaterThan(shape.boundingBox.height, 0)
        let path = shape.path(in: CGRect(origin: .zero, size: shape.boundingBox.size))
        XCTAssertFalse(path.isEmpty)
    }
}
