// SPDX-License-Identifier: MIT
import AppIntents
import CoreGraphics
import CoreLocation
import Darwin
import Foundation
import ImageIO
import Photos
import Synchronization
import UIKit
import UniformTypeIdentifiers
import WebKit
import XCTest
@testable import JPEGXL

struct JXLTestExpectationBox: @unchecked Sendable {
    let raw: XCTestExpectation

    init(_ raw: XCTestExpectation) {
        self.raw = raw
    }

    func fulfill() {
        raw.fulfill()
    }
}

final class JXLMockURLSchemeTask: NSObject, WKURLSchemeTask, Sendable {
    private struct State: Sendable {
        var receivedResponse: URLResponse?
        var receivedData = Data()
        var finished = false
        var continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>?
    }

    let request: URLRequest
    private let state: Mutex<State>

    init(request: URLRequest, continuation: CheckedContinuation<(Data, HTTPURLResponse), Error>? = nil) {
        self.request = request
        self.state = Mutex(State(continuation: continuation))
    }

    func didReceive(_ response: URLResponse) {
        state.withLock { $0.receivedResponse = response }
    }

    func didReceive(_ data: Data) {
        state.withLock { $0.receivedData.append(data) }
    }

    func didFinish() {
        let outcome: (URLResponse?, Data, CheckedContinuation<(Data, HTTPURLResponse), Error>?)? = state.withLock { current in
            guard !current.finished else { return nil }
            current.finished = true
            let resp = current.receivedResponse
            let body = current.receivedData
            let cont = current.continuation
            current.continuation = nil
            return (resp, body, cont)
        }
        guard let (resp, body, cont) = outcome else { return }
        if let http = resp as? HTTPURLResponse {
            cont?.resume(returning: (body, http))
        } else {
            cont?.resume(throwing: URLError(.badServerResponse))
        }
    }

    func didFailWithError(_ error: Error) {
        let cont: CheckedContinuation<(Data, HTTPURLResponse), Error>? = state.withLock { current in
            guard !current.finished else { return nil }
            current.finished = true
            let pending = current.continuation
            current.continuation = nil
            return pending
        }
        cont?.resume(throwing: error)
    }

    var isFinished: Bool {
        state.withLock { $0.finished }
    }

    @MainActor
    static func perform(on handler: JXLSchemeHandler, request: URLRequest) async throws -> (Data, HTTPURLResponse) {
        try await withCheckedThrowingContinuation { continuation in
            let task = JXLMockURLSchemeTask(request: request, continuation: continuation)
            handler.startTask(task)
        }
    }

    @MainActor
    static func performGet(on handler: JXLSchemeHandler, url: URL) async throws -> (Data, HTTPURLResponse) {
        try await perform(on: handler, request: URLRequest(url: url))
    }

    @MainActor
    static func performPost(
        on handler: JXLSchemeHandler,
        token: String,
        jobId: String,
        kind: String,
        contentLengthHeader: String? = nil,
        body: Data? = nil,
        bodyStreamData: Data? = nil
    ) async throws -> Int {
        guard let url = URL(string: "\(handler.origin)/s/\(token)/out/\(jobId)/\(kind)") else {
            return -1
        }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        if let contentLengthHeader {
            req.setValue(contentLengthHeader, forHTTPHeaderField: "Content-Length")
        }
        if let bodyStreamData {
            req.httpBodyStream = InputStream(data: bodyStreamData)
        } else {
            req.httpBody = body
        }
        let (_, http) = try await perform(on: handler, request: req)
        return http.statusCode
    }
}

private actor GateQueueEngine: JXLEngineProtocol {
    private let cannedJXL: Data
    private(set) var encodeCallCounts: [String: Int] = [:]
    private var pausedEncodeFilenames: Set<String> = []
    private var encodeEnteredHandlers: [String: @Sendable () -> Void] = [:]
    private var encodeGates: [String: CheckedContinuation<Void, Never>] = [:]
    private var pauseNextInspect = false
    private var failInspectAfterResume = false
    private var inspectEnteredHandler: (@Sendable () -> Void)?
    private var inspectGate: CheckedContinuation<Void, Never>?

    init(cannedJXL: Data) {
        self.cannedJXL = cannedJXL
    }

    func pauseEncode(forFilename name: String, onEntered: (@Sendable () -> Void)? = nil) {
        pausedEncodeFilenames.insert(name)
        if let onEntered {
            encodeEnteredHandlers[name] = onEntered
        }
    }

    func resumeEncode(forFilename name: String) {
        pausedEncodeFilenames.remove(name)
        encodeEnteredHandlers.removeValue(forKey: name)
        if let cont = encodeGates.removeValue(forKey: name) {
            cont.resume()
        }
    }

    func pauseInspectOnce(failWithNonCancellationError: Bool = false, onEntered: (@Sendable () -> Void)? = nil) {
        pauseNextInspect = true
        failInspectAfterResume = failWithNonCancellationError
        inspectEnteredHandler = onEntered
    }

    func resumeInspect() {
        pauseNextInspect = false
        inspectEnteredHandler = nil
        if let cont = inspectGate {
            inspectGate = nil
            cont.resume()
        }
    }

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let key = fileName ?? "memory"
        encodeCallCounts[key, default: 0] += 1
        try Task.checkCancellation()
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 16,
            height: 16,
            kept: .pixels,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: data.count,
            usedWebGPU: false
        )
    }

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        let name = url.lastPathComponent
        encodeCallCounts[url.path, default: 0] += 1
        let matchedKey = pausedEncodeFilenames.first { name == $0 || name.hasSuffix("-\($0)") }
        if let key = matchedKey {
            let entered = encodeEnteredHandlers.removeValue(forKey: key)
            entered?()
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                if pausedEncodeFilenames.contains(key) {
                    encodeGates[key] = cont
                } else {
                    cont.resume()
                }
            }
        }
        try Task.checkCancellation()
        let srcBytes = (try? Data(contentsOf: url).count) ?? 0
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 16,
            height: 16,
            kept: .pixels,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: srcBytes,
            usedWebGPU: false
        )
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        encodeCallCounts["recompress", default: 0] += 1
        try Task.checkCancellation()
        return JXLEncodeOutput(
            bytes: cannedJXL,
            width: 16,
            height: 16,
            kept: .jpegBytes,
            meetsTarget: true,
            sha256: JXLDigest.sha256Hex(cannedJXL),
            originalBytes: jpegData.count,
            usedWebGPU: false
        )
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data {
        Data()
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(repeating: 255, count: 16 * 16 * 4), width: 16, height: 16, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        if pauseNextInspect {
            pauseNextInspect = false
            let shouldFail = failInspectAfterResume
            failInspectAfterResume = false
            let entered = inspectEnteredHandler
            inspectEnteredHandler = nil
            entered?()
            await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
                inspectGate = cont
            }
            if shouldFail {
                throw JXLError(code: "JXL_DECODE", message: "Simulated best-effort inspect failure after cancel")
            }
        }
        try Task.checkCancellation()
        return JXLHeaderInfo(
            width: 16,
            height: 16,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: false,
            hasExif: false,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        true
    }
}

private actor InjectionTracker {
    private var tasks: [Task<Void, Never>] = []

    func add(_ task: Task<Void, Never>) {
        tasks.append(task)
    }

    func waitAll() async {
        let current = tasks
        tasks.removeAll()
        for t in current {
            await t.value
        }
    }
}

final class JPEGXLEngineAndPlumbingTests: XCTestCase {
    static var onePixelPerPoint: UIGraphicsImageRendererFormat {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        return format
    }


    @MainActor
    func testSchemeHandlerEnforcesCapabilityTokenRejectsTraversalAndReadsPostBodies() async throws {
        let handler = try JXLSchemeHandler()
        defer { handler.stop() }

        let unauthURL = try XCTUnwrap(URL(string: "\(handler.origin)/encoder.html"))
        let (_, unauthHTTP) = try await JXLMockURLSchemeTask.performGet(on: handler, url: unauthURL)
        XCTAssertEqual(unauthHTTP.statusCode, 404)

        let wrongTokenURL = try XCTUnwrap(URL(string: "\(handler.origin)/s/00000000000000000000000000000000/encoder.html"))
        let (_, wrongHTTP) = try await JXLMockURLSchemeTask.performGet(on: handler, url: wrongTokenURL)
        XCTAssertEqual(wrongHTTP.statusCode, 404)

        let (htmlData, http) = try await JXLMockURLSchemeTask.performGet(on: handler, url: handler.pageURL)
        XCTAssertEqual(http.statusCode, 200)
        XCTAssertEqual(http.value(forHTTPHeaderField: "Content-Security-Policy"), JXLSchemeHandler.pageCSP)
        XCTAssertFalse(htmlData.isEmpty)

        let traversal = try XCTUnwrap(URL(string: "\(handler.origin)/s/\(handler.capabilityToken)/%2e%2e/manifest.json"))
        let (_, travHTTP) = try await JXLMockURLSchemeTask.performGet(on: handler, url: traversal)
        XCTAssertEqual(travHTTP.statusCode, 404)

        let stopReq = URLRequest(url: handler.pageURL)
        let cancelledTask = JXLMockURLSchemeTask(request: stopReq)
        handler.startTask(cancelledTask)
        handler.stopTask(cancelledTask)
        try await Task.sleep(nanoseconds: 30_000_000)
        XCTAssertFalse(cancelledTask.isFinished)

        let sample = Data((0..<4096).map { UInt8($0 & 0xFF) })
        handler.beginJob(id: "job-1", expectedOutputs: ["result"])
        handler.registerInput(key: "job-1", source: .data(sample))
        let inURL = try XCTUnwrap(URL(string: "\(handler.origin)/s/\(handler.capabilityToken)/in/job-1"))
        let (fetchedIn, inHTTP) = try await JXLMockURLSchemeTask.performGet(on: handler, url: inURL)
        XCTAssertEqual(inHTTP.statusCode, 200)
        XCTAssertEqual(fetchedIn, sample)

        let postStatus = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: handler.capabilityToken,
            jobId: "job-1",
            kind: "result",
            contentLengthHeader: "\(sample.count)",
            body: sample
        )
        XCTAssertEqual(postStatus, 204)
        handler.settleJob(id: "job-1")
        XCTAssertEqual(handler.takeOutput(jobId: "job-1", kind: "result"), sample)
        handler.clearJobBuffers(jobId: "job-1")

        handler.beginJob(id: "job-stream-ok", expectedOutputs: ["result"], maxOutputBytes: 64)
        let streamPayload = Data("hello world".utf8)
        let streamOKStatus = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: handler.capabilityToken,
            jobId: "job-stream-ok",
            kind: "result",
            bodyStreamData: streamPayload
        )
        XCTAssertEqual(streamOKStatus, 204)
        handler.settleJob(id: "job-stream-ok")
        XCTAssertEqual(handler.takeOutput(jobId: "job-stream-ok", kind: "result"), streamPayload)
        handler.clearJobBuffers(jobId: "job-stream-ok")
    }

    func testSchemeHandlerRejectsStaleUnexpectedDuplicateMalformedTruncatedAndOverLimitOutputsWithoutPublishing() async throws {
        let handler = try JXLSchemeHandler()
        defer { handler.stop() }
        let token = handler.capabilityToken
        let payload = Data((0..<32).map { UInt8($0) })

        let unknownStatus = await MainActor.run { handler }
        _ = unknownStatus
        let s1 = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "unknown-job", kind: "result", body: payload)
        XCTAssertEqual(s1, 409)
        XCTAssertNil(handler.takeOutput(jobId: "unknown-job", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "settled-job", expectedOutputs: ["result"])
        handler.settleJob(id: "settled-job")
        let s2 = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "settled-job", kind: "result", body: payload)
        XCTAssertEqual(s2, 409)
        XCTAssertNil(handler.takeOutput(jobId: "settled-job", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "cancelled-job", expectedOutputs: ["result"])
        handler.cancelJob(id: "cancelled-job")
        let s3 = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "cancelled-job", kind: "result", body: payload)
        XCTAssertEqual(s3, 409)
        XCTAssertNil(handler.takeOutput(jobId: "cancelled-job", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "unexpected-kind", expectedOutputs: ["result"])
        let s4 = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "unexpected-kind", kind: "icc", body: payload)
        XCTAssertEqual(s4, 403)
        XCTAssertNil(handler.takeOutput(jobId: "unexpected-kind", kind: "icc"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "dup-job", expectedOutputs: ["result"])
        let dup1 = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "dup-job", kind: "result", body: payload)
        XCTAssertEqual(dup1, 204)
        let dup2 = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "dup-job", kind: "result", body: payload)
        XCTAssertEqual(dup2, 409)
        XCTAssertNil(handler.takeOutput(jobId: "dup-job", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "bad-cl-job", expectedOutputs: ["result"])
        let s6 = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: token,
            jobId: "bad-cl-job",
            kind: "result",
            contentLengthHeader: "invalid",
            body: payload
        )
        XCTAssertEqual(s6, 400)
        XCTAssertNil(handler.takeOutput(jobId: "bad-cl-job", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "overlen-inline", expectedOutputs: ["result"])
        let s7a = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: token,
            jobId: "overlen-inline",
            kind: "result",
            contentLengthHeader: "8",
            body: payload
        )
        XCTAssertEqual(s7a, 400)
        XCTAssertNil(handler.takeOutput(jobId: "overlen-inline", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "overlen-stream", expectedOutputs: ["result"])
        let s7b = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: token,
            jobId: "overlen-stream",
            kind: "result",
            contentLengthHeader: "8",
            bodyStreamData: payload
        )
        XCTAssertEqual(s7b, 400)
        XCTAssertNil(handler.takeOutput(jobId: "overlen-stream", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "trunc-cl", expectedOutputs: ["result"])
        let s8 = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: token,
            jobId: "trunc-cl",
            kind: "result",
            contentLengthHeader: "64",
            bodyStreamData: Data(repeating: 0x77, count: 12)
        )
        XCTAssertEqual(s8, 400)
        XCTAssertNil(handler.takeOutput(jobId: "trunc-cl", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "limit-stream", expectedOutputs: ["result"], maxOutputBytes: 64)
        let s9a = try await JXLMockURLSchemeTask.performPost(
            on: handler,
            token: token,
            jobId: "limit-stream",
            kind: "result",
            bodyStreamData: Data(repeating: 0xAA, count: 65)
        )
        XCTAssertEqual(s9a, 413)
        XCTAssertNil(handler.takeOutput(jobId: "limit-stream", kind: "result"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        handler.beginJob(id: "limit-multi", expectedOutputs: ["result", "icc"], maxOutputBytes: 64)
        let partA = Data(repeating: 0x11, count: 40)
        let partB = Data(repeating: 0x22, count: 32)
        let partAStatus = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "limit-multi", kind: "result", body: partA)
        XCTAssertEqual(partAStatus, 204)
        let partBStatus = try await JXLMockURLSchemeTask.performPost(on: handler, token: token, jobId: "limit-multi", kind: "icc", body: partB)
        XCTAssertEqual(partBStatus, 413)
        XCTAssertNil(handler.takeOutput(jobId: "limit-multi", kind: "result"))
        XCTAssertNil(handler.takeOutput(jobId: "limit-multi", kind: "icc"))
        XCTAssertEqual(handler.heldPayloadCount, 0)

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-scheme-pub-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let heavyPNG = try Self.makeNoisyPNG(width: 384, height: 384)
        let heavyFile = tempRoot.appendingPathComponent("heavy.png")
        try heavyPNG.write(to: heavyFile)
        let importedHeavy = try JXLFilesService.importSecurityScopedURLs([heavyFile])

        let engine = JXLEngine()
        try await engine.warmUp()
        let maybeLiveHandler = await engine.schemeHandlerForTesting
        let liveHandler = try XCTUnwrap(maybeLiveHandler)
        let liveToken = liveHandler.capabilityToken
        let injections = InjectionTracker()

        let cancelDir = tempRoot.appendingPathComponent("q-cancel")
        let cancelStarted = expectation(description: "Queue encode started before cancel")
        let cancelStartedBox = JXLTestExpectationBox(cancelStarted)
        await engine.setOnJobStarted { _ in
            cancelStartedBox.fulfill()
        }
        let cancelQueue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: cancelDir)
        }
        _ = await MainActor.run {
            cancelQueue.enqueueFiles(importedHeavy, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 9), autoStart: true)
        }
        await fulfillment(of: [cancelStarted], timeout: 15.0)
        await MainActor.run {
            cancelQueue.cancelAll()
        }
        await cancelQueue.waitUntilIdle()
        await engine.setOnJobStarted(nil)
        let cancelItems = await MainActor.run { cancelQueue.items }
        XCTAssertEqual(cancelItems.first?.state, .canceled)
        XCTAssertNil(cancelItems.first?.outputFilePath)
        XCTAssertTrue(Self.publishedFiles(in: cancelDir).isEmpty)
        let afterCancelHeld = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(afterCancelHeld, 0)

        let dupDir = tempRoot.appendingPathComponent("q-dup")
        await engine.setOnJobStarted { jobId in
            let t = Task.detached(priority: .userInitiated) {
                let bogus = Data([0xFF, 0x0A, 0x00, 0x01])
                _ = try? await JXLMockURLSchemeTask.performPost(on: liveHandler, token: liveToken, jobId: jobId, kind: "result", body: bogus)
                _ = try? await JXLMockURLSchemeTask.performPost(on: liveHandler, token: liveToken, jobId: jobId, kind: "result", body: bogus)
            }
            Task { await injections.add(t) }
        }
        let dupQueue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: dupDir)
        }
        _ = await MainActor.run {
            dupQueue.enqueueFiles(importedHeavy, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 8), autoStart: true)
        }
        await dupQueue.waitUntilIdle()
        await engine.setOnJobStarted(nil)
        await injections.waitAll()
        let dupItems = await MainActor.run { dupQueue.items }
        XCTAssertEqual(dupItems.first?.state, .failed)
        XCTAssertNil(dupItems.first?.outputFilePath)
        XCTAssertTrue(Self.publishedFiles(in: dupDir).isEmpty)
        let afterDupHeld = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(afterDupHeld, 0)

        let overLenDir = tempRoot.appendingPathComponent("q-overlen")
        await engine.setOnJobStarted { jobId in
            let t = Task.detached(priority: .userInitiated) {
                let extraBody = Data(repeating: 0x88, count: 20)
                _ = try? await JXLMockURLSchemeTask.performPost(
                    on: liveHandler,
                    token: liveToken,
                    jobId: jobId,
                    kind: "result",
                    contentLengthHeader: "4",
                    body: extraBody
                )
            }
            Task { await injections.add(t) }
        }
        let overLenQueue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: overLenDir)
        }
        _ = await MainActor.run {
            overLenQueue.enqueueFiles(importedHeavy, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 8), autoStart: true)
        }
        await overLenQueue.waitUntilIdle()
        await engine.setOnJobStarted(nil)
        await injections.waitAll()
        let overLenItems = await MainActor.run { overLenQueue.items }
        XCTAssertEqual(overLenItems.first?.state, .failed)
        XCTAssertNil(overLenItems.first?.outputFilePath)
        XCTAssertTrue(Self.publishedFiles(in: overLenDir).isEmpty)
        let afterOverLenHeld = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(afterOverLenHeld, 0)

        let truncDir = tempRoot.appendingPathComponent("q-trunc")
        await engine.setOnJobStarted { jobId in
            let t = Task.detached(priority: .userInitiated) {
                _ = try? await JXLMockURLSchemeTask.performPost(
                    on: liveHandler,
                    token: liveToken,
                    jobId: jobId,
                    kind: "result",
                    contentLengthHeader: "64",
                    bodyStreamData: Data(repeating: 0x77, count: 12)
                )
            }
            Task { await injections.add(t) }
        }
        let truncQueue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: truncDir)
        }
        _ = await MainActor.run {
            truncQueue.enqueueFiles(importedHeavy, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 8), autoStart: true)
        }
        await truncQueue.waitUntilIdle()
        await engine.setOnJobStarted(nil)
        await injections.waitAll()
        let truncItems = await MainActor.run { truncQueue.items }
        XCTAssertEqual(truncItems.first?.state, .failed)
        XCTAssertNil(truncItems.first?.outputFilePath)
        XCTAssertTrue(Self.publishedFiles(in: truncDir).isEmpty)
        let afterTruncHeld = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(afterTruncHeld, 0)

        let limitDir = tempRoot.appendingPathComponent("q-limit")
        await engine.setMaxJobOutputBytesForTesting(16)
        let limitQueue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: limitDir)
        }
        _ = await MainActor.run {
            limitQueue.enqueueFiles(importedHeavy, options: JXLEncodeOptions(fidelity: .lossy(quality: 85), effort: 3), autoStart: true)
        }
        await limitQueue.waitUntilIdle()
        await engine.setMaxJobOutputBytesForTesting(nil)
        let limitItems = await MainActor.run { limitQueue.items }
        XCTAssertEqual(limitItems.first?.state, .failed)
        XCTAssertNil(limitItems.first?.outputFilePath)
        XCTAssertTrue(Self.publishedFiles(in: limitDir).isEmpty)
        let afterLimitHeld = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(afterLimitHeld, 0)
    }


    func testEngineEncodeDecodeInspectProgressAndWebContentRecovery() async throws {
        let engine = JXLEngine()
        let pngData = try Self.makeSamplePNG(width: 64, height: 48)

        let reportedFractions = JXLMutexBox<[Double]>([])
        let encoded = try await engine.encode(
            pngData,
            fileName: "gradient.png",
            options: JXLEncodeOptions(fidelity: .exact, effort: 5)
        ) { fraction in
            reportedFractions.withLock { $0.append(fraction) }
        }

        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))
        XCTAssertEqual(encoded.width, 64)
        XCTAssertEqual(encoded.height, 48)
        XCTAssertFalse(reportedFractions.withLock { $0 }.isEmpty)

        let header = try await engine.inspect(encoded.bytes)
        XCTAssertEqual(header.width, 64)
        XCTAssertEqual(header.height, 48)

        let decoded = try await engine.decode(encoded.bytes)
        XCTAssertEqual(decoded.width, 64)
        XCTAssertEqual(decoded.height, 48)
        XCTAssertEqual(decoded.rgbaBytes.count, 64 * 48 * 4)
        XCTAssertNotNil(decoded.makeCGImage())

        let payloadsLeft = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(payloadsLeft, 0, "All temporary job buffers must be cleared after completion")

        await engine.simulateProcessCrashForTesting()
        let recovered = try await engine.encode(
            pngData,
            fileName: "gradient.png",
            options: JXLEncodeOptions(fidelity: .lossy(quality: 85), effort: 3),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(recovered.bytes))
    }

    func testTheJobAfterALargePictureGetsAFreshEngine() async throws {
        let engine = JXLEngine()
        let options = JXLEncodeOptions(fidelity: .lossy(quality: 85), effort: 1)
        let small = try await engine.encode(try Self.makeSamplePNG(width: 64, height: 48), fileName: "small.png", options: options, onProgress: nil)
        _ = try await engine.inspect(small.bytes)
        let before = await engine.enginesStartedForTesting()
        XCTAssertEqual(before, 1, "A small picture leaves the engine as it is")
        for turn in 1...3 {
            let large = try await engine.encode(try Self.makeSamplePNG(width: 2_400, height: 1_800), fileName: "large.png", options: options, onProgress: nil)
            _ = try await engine.inspect(large.bytes)
            let started = await engine.enginesStartedForTesting()
            XCTAssertEqual(started, before + turn, "The job right after a picture of 4 megapixels came to the same engine")
        }
    }

    func testEngineSupports16BitHostDecodedTIFFInputs() async throws {
        let tiff16 = try Self.makeSample16BitTIFF(width: 32, height: 24)
        let engine = JXLEngine()
        let output = try await engine.encode(
            tiff16,
            fileName: "sixteen-bit.tiff",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(output.bytes))
        let header = try await engine.inspect(output.bytes)
        XCTAssertEqual(header.width, 32)
        XCTAssertEqual(header.height, 24)
        XCTAssertEqual(header.bitDepth, 16)
    }

    func testEngineCancellationStopsInFlightEncodeAndCleansBuffers() async throws {
        let engine = JXLEngine()
        try await engine.warmUp()
        let largePNG = try Self.makeNoisyPNG(width: 512, height: 512)

        let startedExp = expectation(description: "Worker started heavy job")
        let startedBox = JXLTestExpectationBox(startedExp)
        await engine.setOnJobStarted { _ in
            startedBox.fulfill()
        }

        let jobTask = Task {
            try await engine.encode(
                largePNG,
                fileName: "heavy.png",
                options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 9),
                onProgress: nil
            )
        }

        await fulfillment(of: [startedExp], timeout: 15.0)
        jobTask.cancel()

        do {
            _ = try await jobTask.value
        } catch is CancellationError {
        }

        await engine.setOnJobStarted(nil)
        let left = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(left, 0, "Canceled jobs must release loopback input/output buffers")

        let small = try Self.makeSamplePNG(width: 16, height: 16)
        let nextOut = try await engine.encode(small, fileName: "after-cancel.png", options: JXLEncodeOptions(effort: 2), onProgress: nil)
        XCTAssertTrue(JXLSignature.isValidJPEGXL(nextOut.bytes))
    }


    func testMemoryGuardAdmits48MPWithBandCodingAndRefusesLowHeadroom() throws {
        let phoneGuard = JXLMemoryGuard(deviceClass: .phone) { 1_800 * 1_048_576 }
        let est48MP = try phoneGuard.checkAdmission(
            width: 8064,
            height: 6048,
            bitDepth: 16,
            effort: 7,
            isLosslessJPEGRecompress: false,
            hostDecodedPixels: true,
            inputFileBytes: 65 * 1_048_576
        )
        XCTAssertEqual(est48MP.pixels, 48_771_072)
        XCTAssertTrue(est48MP.usesBandCoding, "48 MP still (>40M px) must use rapier-jxl ~4 MP band coding")
        XCTAssertTrue(est48MP.recycleWorkerAfterJob, "48 MP job must recycle WebContent worker afterwards to free Wasm pages")

        let starvedGuard = JXLMemoryGuard(deviceClass: .phone) { 96 * 1_048_576 }
        XCTAssertThrowsError(try starvedGuard.checkAdmission(width: 4032, height: 3024, bitDepth: 8, effort: 7)) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_MEMORY")
        }
    }


    func testOpenEXRAndRadianceTellTheirOwnSizeBeforeTheyAreRead() async throws {
        func exr(_ width: Int32, _ height: Int32, _ channels: KeyValuePairs<String, Int32> = ["B": 1, "G": 1, "R": 1], listLength: Int32? = nil) -> Data {
            var file = Data([0x76, 0x2F, 0x31, 0x01, 2, 0, 0, 0])
            func attribute(_ name: String, _ type: String, _ value: Data, length: Int32? = nil) {
                file.append(Data("\(name)\0\(type)\0".utf8))
                withUnsafeBytes(of: (length ?? Int32(value.count)).littleEndian) { file.append(contentsOf: $0) }
                file.append(value)
            }
            var list = Data()
            for (name, kind) in channels {
                list.append(Data("\(name)\0".utf8))
                for part in [kind, 0, 1, 1] { withUnsafeBytes(of: part.littleEndian) { list.append(contentsOf: $0) } }
            }
            attribute("channels", "chlist", list + Data([0]), length: listLength)
            attribute("cryptomatte/manifest", "string", Data(repeating: 0x20, count: 70_000))
            let window = [Int32(-5), 10, width - 6, height + 9].flatMap { value in withUnsafeBytes(of: value.littleEndian) { [UInt8]($0) } }
            attribute("dataWindow", "box2i", Data(window))
            return file + Data([0])
        }
        let small = try XCTUnwrap(JXLImageAdmission.probeHDRFormat(data: exr(640, 480)))
        XCTAssertEqual([small.width, small.height], [640, 480])
        let radiance = try XCTUnwrap(JXLImageAdmission.probeHDRFormat(data: Data("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 1024 +X 2048\n".utf8)))
        XCTAssertEqual([radiance.width, radiance.height], [2_048, 1_024])
        XCTAssertThrowsError(try JXLImageAdmission.probeHDRFormat(data: exr(640, 480).prefix(100)))

        XCTAssertEqual(small.bitDepth, 16)
        XCTAssertEqual(radiance.bitDepth, 16)
        XCTAssertEqual(try JXLImageAdmission.probeHDRFormat(data: exr(64, 48, ["B": 2, "G": 2, "R": 2]))?.bitDepth, 32)
        XCTAssertEqual(try JXLImageAdmission.probeHDRFormat(data: exr(64, 48, ["A": 2, "B": 1, "G": 1, "R": 1]))?.bitDepth, 32)
        XCTAssertEqual(try JXLImageAdmission.probeHDRFormat(data: exr(64, 48, ["B": 1, "G": 1, "R": 1, "Z": 2, "diffuse.R": 2]))?.bitDepth, 16)

        XCTAssertThrowsError(try JXLImageAdmission.probeHDRFormat(data: exr(64, 48, listLength: 9_000_000)))
        XCTAssertThrowsError(try JXLImageAdmission.probeHDRFormat(data: exr(64, 48, listLength: -1)))
        let backwards = try XCTUnwrap(JXLImageAdmission.probeHDRFormat(data: exr(-64, 48)))
        let phone = JXLMemoryGuard(deviceClass: .phone) { 4_000 * 1_048_576 }
        XCTAssertThrowsError(try phone.checkAdmission(width: backwards.width, height: backwards.height, bitDepth: 16, readsHDRFile: true))

        XCTAssertThrowsError(try phone.checkAdmission(width: 6_000, height: 4_000, bitDepth: 32, readsHDRFile: true, inputFileBytes: 288_000_000)) {
            XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: $0), "Not enough memory to finish this photo. Try downsizing or closing other apps.")
        }
        XCTAssertNoThrow(try phone.checkAdmission(width: 6_000, height: 4_000, bitDepth: 16, readsHDRFile: true, inputFileBytes: 144_000_000))
        XCTAssertNoThrow(try phone.checkAdmission(width: 8_192, height: 4_096, bitDepth: 16, readsHDRFile: true, inputFileBytes: 150_000_000))
        XCTAssertThrowsError(try phone.checkAdmission(width: 7_100, height: 6_000, bitDepth: 32, readsHDRFile: true, inputFileBytes: 200_000_000))
        XCTAssertThrowsError(try phone.checkAdmission(width: 4_096, height: 2_160, bitDepth: 16, readsHDRFile: true, inputFileBytes: 800_000_000))
        XCTAssertNoThrow(try phone.checkAdmission(width: 6_000, height: 4_000, bitDepth: 16, hostDecodedPixels: true, inputFileBytes: 144_000_000))

        do {
            _ = try await JXLEngine().encode(exr(40_000, 30_000), fileName: "Wall.exr", options: JXLEncodeOptions(), onProgress: nil)
            XCTFail("1200 MP was let in")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_DIMENSIONS")
        }

        XCTAssertEqual(JXLWords.change(from: 1_000, to: 1_001), "0%")
        XCTAssertEqual(JXLWords.change(from: 1_000, to: 1_030), "+3%")
        XCTAssertEqual(JXLWords.change(from: 1_000, to: 760), "\u{2212}24%")
    }

    func testPreDecodeAdmissionRejects48MPProRAWBeforeRasterAllocationWhenLowMemoryAndDownscalesLongerSide() async throws {
        let lowMemoryGuard = JXLMemoryGuard(deviceClass: .phone) { 220 * 1_048_576 }
        XCTAssertThrowsError(
            try JXLImageAdmission.preflightHostDecodeAdmission(
                width: 8064,
                height: 6048,
                bitDepth: 16,
                originalBytes: 75 * 1_048_576,
                memoryGuard: lowMemoryGuard,
                effort: 7,
                maxPixels: nil,
                longerSide: nil
            )
        ) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_MEMORY")
        }

        let scaledDims = try JXLImageAdmission.preflightHostDecodeAdmission(
            width: 8064,
            height: 6048,
            bitDepth: 16,
            originalBytes: 75 * 1_048_576,
            memoryGuard: lowMemoryGuard,
            effort: 7,
            maxPixels: nil,
            longerSide: 1920
        )
        XCTAssertEqual(scaledDims.targetWidth, 1920)
        XCTAssertEqual(scaledDims.targetHeight, 1440)

        let tiff16 = try Self.makeSample16BitTIFF(width: 128, height: 96)
        let starvedEngine = JXLEngine(memoryGuard: JXLMemoryGuard(deviceClass: .phone) { 64 * 1_048_576 })
        do {
            _ = try await starvedEngine.encode(tiff16, fileName: "IMG_48MP.DNG", options: JXLEncodeOptions(effort: 7))
            XCTFail("Expected JXL_MEMORY before raster decode")
        } catch let err as JXLError {
            XCTAssertEqual(err.code, "JXL_MEMORY")
        }
    }


    func testCMYKJPEGRoutesThroughColorManagedImageIOAdmissionAndPreservesColor() async throws {
        let cmykJPEG = try Self.makeSampleCMYKJPEG(width: 48, height: 48)
        XCTAssertTrue(JXLSignature.isJPEG(cmykJPEG))
        XCTAssertTrue(JXLImageAdmission.requiresColorManagedJPEGDecode(data: cmykJPEG))

        let admitted = try JXLImageAdmission.admit(data: cmykJPEG, fileName: "press-proof.jpg", preserveProRAWDNG: false)
        switch admitted {
        case .decodedPixels(_, let w, let h, _, _, _, _, _, _, _, _, _):
            XCTAssertEqual(w, 48)
            XCTAssertEqual(h, 48)
        default:
            XCTFail("CMYK JPEG must convert via host ImageIO color management rather than raw YCbCr pass-through")
        }

        let engine = JXLEngine()
        let out = try await engine.encode(
            cmykJPEG,
            fileName: "press-proof.jpg",
            options: JXLEncodeOptions(fidelity: .exact, effort: 3),
            onProgress: nil
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(out.bytes))
        let decoded = try await engine.decode(out.bytes)
        XCTAssertEqual(decoded.width, 48)
        XCTAssertEqual(decoded.height, 48)
        let r = Int(decoded.rgbaBytes[0])
        let g = Int(decoded.rgbaBytes[1])
        let b = Int(decoded.rgbaBytes[2])
        XCTAssertGreaterThan(b, r + 40, "CMYK cyan swatch must convert to cyan RGB, got R=\(r) G=\(g) B=\(b)")
        XCTAssertGreaterThan(g, r + 40, "CMYK cyan swatch must convert to cyan RGB, got R=\(r) G=\(g) B=\(b)")
    }


    func testDamagedAndTruncatedJPEGsFailCleanlyAtAdmissionWithout1x1BypassOrDoubleRetry() async throws {
        let validJPEG = try Self.makeSampleJPEG(width: 96, height: 72)

        let truncatedScan = validJPEG.prefix(max(32, (validJPEG.count * 55) / 100))
        XCTAssertThrowsError(try JXLImageAdmission.admit(data: Data(truncatedScan), fileName: "cut.jpg", preserveProRAWDNG: false)) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_INPUT")
        }

        let corruptSegment = Data([0xFF, 0xD8, 0xFF, 0xE0, 0xFF, 0xFF, 0x4A, 0x46, 0xFF, 0xD9])
        XCTAssertThrowsError(try JXLImageAdmission.admit(data: corruptSegment, fileName: "bad-len.jpg", preserveProRAWDNG: false)) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_INPUT")
        }

        let garbage = Data([0xFF, 0xD8, 0x00, 0x11, 0x22, 0x33, 0x44, 0x55])
        XCTAssertThrowsError(try JXLImageAdmission.admit(data: garbage, fileName: "garbage.jpg", preserveProRAWDNG: false)) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_INPUT")
        }

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-damaged-jpg-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let badFile = tempRoot.appendingPathComponent("IMG_CORRUPT.JPG")
        try Data(truncatedScan).write(to: badFile)
        let imported = try JXLFilesService.importSecurityScopedURLs([badFile])
        let queueDir = tempRoot.appendingPathComponent("queue")
        let engine = JXLEngine()
        let queue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: queueDir)
        }
        _ = await MainActor.run {
            queue.enqueueFiles(imported, options: .exactJPEGArchive, autoStart: true)
        }
        await queue.waitUntilIdle()
        let item = await MainActor.run { queue.items.first }
        XCTAssertEqual(item?.state, .failed)
        XCTAssertEqual(item?.errorCode, "JXL_INPUT")
        XCTAssertNil(item?.outputFilePath)
        XCTAssertTrue(Self.publishedFiles(in: queueDir).isEmpty)
    }


    func testICloudOfflineErrorsTranslateCleanlyAndPartialBatchKeepsLocalPhotos() async throws {
        let offlineErr = NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
        XCTAssertTrue(JXLPhotosService.isICloudDownloadError(offlineErr))
        let msg = JXLPhotosService.describePhotoLoadError(offlineErr)
        XCTAssertTrue(msg.contains("iCloud"))

        let photoKitCloudErr = NSError(domain: "PHPhotosErrorDomain", code: 3164)
        XCTAssertTrue(JXLPhotosService.isICloudDownloadError(photoKitCloudErr))

        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-icloud-batch-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let localURL = tempDir.appendingPathComponent("IMG_LOCAL.JPG")
        let jpg = try Self.makeSampleJPEG(width: 32, height: 24)
        try jpg.write(to: localURL)

        let streamedNames = JXLMutexBox<[String]>([])
        let report = try await JXLPhotosService.loadBatchWithResilience(
            ["local-1", "icloud-offline", "local-2"],
            loader: { idx, token in
                if token == "icloud-offline" {
                    throw NSError(domain: NSURLErrorDomain, code: NSURLErrorNotConnectedToInternet)
                }
                return JXLPickedPhoto(
                    stagedFileURL: localURL,
                    byteCount: jpg.count,
                    sha256: JXLDigest.sha256Hex(jpg),
                    metadata: JXLAssetMetadata(originalFilename: "IMG_\(idx).JPG")
                )
            },
            onItemLoaded: { picked in
                streamedNames.withLock { $0.append(picked.metadata.originalFilename) }
            }
        )
        XCTAssertEqual(report.loaded.count, 2)
        XCTAssertEqual(report.failedCount, 1)
        XCTAssertEqual(streamedNames.withLock { $0 }, ["IMG_0.JPG", "IMG_2.JPG"])
        XCTAssertEqual(report.firstFailureMessage?.contains("iCloud"), true)
    }

    func testSharedContainerQueuePersistenceAndSpotlightAttributes() async throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-plumbing-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let container = JXLSharedContainer(overrideRootDirectory: tempRoot.appendingPathComponent("shared"))
        let sampleFile = tempRoot.appendingPathComponent("shot.png")
        let pngBytes = try Self.makeSamplePNG(width: 40, height: 30)
        try pngBytes.write(to: sampleFile)

        let stagedItem = try container.stageFile(from: sampleFile, preferredFilename: "Screenshot.png")
        XCTAssertEqual(stagedItem.byteCount, pngBytes.count)
        XCTAssertEqual(container.pendingItems().count, 1)

        let queueDir = tempRoot.appendingPathComponent("queue")
        let engine = JXLEngine()
        let queue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: queueDir, sharedContainer: container)
        }
        let ingested = await MainActor.run {
            queue.ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions(fidelity: .exact, effort: 3), autoStart: true)
        }
        XCTAssertEqual(ingested, 1)
        await queue.waitUntilIdle()

        let finishedItems = await MainActor.run { queue.items }
        XCTAssertEqual(finishedItems.count, 1)
        XCTAssertEqual(finishedItems.first?.state, .completed)
        let outPath = try XCTUnwrap(finishedItems.first?.outputFilePath)
        let outURL = URL(fileURLWithPath: outPath)
        XCTAssertTrue(JXLSignature.isValidJPEGXL(at: outURL))

        let attrs = JXLSpotlightIndexer.makeAttributeSet(
            fileURL: outURL,
            byteCount: try Data(contentsOf: outURL).count,
            header: JXLHeaderInfo(
                width: 40,
                height: 30,
                bitDepth: 8,
                hasAlpha: true,
                isAnimated: false,
                hasJPEGReconstruction: false,
                hasExif: false,
                hasXMP: false
            ),
            location: CLLocation(latitude: 37.7749, longitude: -122.4194)
        )
        XCTAssertEqual(attrs.pixelWidth, 40)
        XCTAssertEqual(attrs.pixelHeight, 30)
        XCTAssertEqual(attrs.latitude?.doubleValue ?? 0, 37.7749, accuracy: 0.001)
    }

    func testShareInboxRecoverableClaimRefusedWriteAndInterruptionResumeExactlyOnce() async throws {
        let realEngine = JXLEngine()
        let tinyPNG = try Self.makeSamplePNG(width: 16, height: 16)
        let cannedJXL = try await realEngine.encode(tinyPNG, fileName: "seed.png", options: JXLEncodeOptions(effort: 2), onProgress: nil).bytes

        let pngA = try Self.makeSamplePNG(width: 20, height: 16)
        let pngB = try Self.makeSamplePNG(width: 24, height: 18)

        do {
            let root1 = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-share-refused-\(UUID().uuidString.lowercased())", isDirectory: true)
            try FileManager.default.createDirectory(at: root1, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: root1) }

            let srcA = root1.appendingPathComponent("PrevQueued.png")
            let srcB = root1.appendingPathComponent("NewShared.png")
            try pngA.write(to: srcA)
            try pngB.write(to: srcB)

            let importedA = try JXLFilesService.importSecurityScopedURLs([srcA])
            let prevStagedURL = importedA[0].stagedURL

            let sharedDir = root1.appendingPathComponent("shared")
            let queueDir = root1.appendingPathComponent("queue")
            let container = JXLSharedContainer(overrideRootDirectory: sharedDir)
            let gateEngine = GateQueueEngine(cannedJXL: cannedJXL)

            let queue1 = await MainActor.run {
                JXLConversionQueue(engine: gateEngine, storageDirectory: queueDir, sharedContainer: container)
            }
            _ = await MainActor.run {
                queue1.enqueueFiles(importedA, options: JXLEncodeOptions(effort: 3), autoStart: false)
            }

            let stagedShared = try container.stageFile(from: srcB, preferredFilename: "NewShared.png")
            let sharedStagedURL = container.resolvedURL(for: stagedShared)

            await MainActor.run {
                queue1.stateWriteOverrideForTesting = { _, _ in
                    throw JXLError(code: "JXL_IO", message: "Refused queue-state write")
                }
            }
            let refusedIngestCount = await MainActor.run {
                queue1.ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions(effort: 3), autoStart: false)
            }
            XCTAssertEqual(refusedIngestCount, 0)
            let q1ItemsAfterRefusal = await MainActor.run { queue1.items }
            XCTAssertEqual(q1ItemsAfterRefusal.count, 1)
            XCTAssertEqual(container.pendingItems().count, 1, "Unpersisted shared item must remain in manifest")
            XCTAssertEqual(try Data(contentsOf: prevStagedURL), pngA)
            XCTAssertEqual(try Data(contentsOf: sharedStagedURL), pngB)

            let resumedContainer = JXLSharedContainer(overrideRootDirectory: sharedDir)
            let queue2 = await MainActor.run {
                JXLConversionQueue(engine: gateEngine, storageDirectory: queueDir, sharedContainer: resumedContainer)
            }
            let resumedIngestCount = await MainActor.run {
                queue2.ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions(effort: 3), autoStart: true)
            }
            XCTAssertEqual(resumedIngestCount, 1)
            let secondIngestCount = await MainActor.run {
                queue2.ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions(effort: 3), autoStart: true)
            }
            XCTAssertEqual(secondIngestCount, 0)
            await queue2.waitUntilIdle()

            let finalItems = await MainActor.run { queue2.items }
            XCTAssertEqual(finalItems.count, 2)
            XCTAssertTrue(finalItems.allSatisfy { $0.state == .completed })
            XCTAssertTrue(resumedContainer.pendingItems().isEmpty)

            let adoptedSharedURL = resumedContainer.resolvedURL(for: stagedShared)
            let callCounts = await gateEngine.encodeCallCounts
            XCTAssertEqual(callCounts[prevStagedURL.path], 1, "Previously queued item must execute exactly once")
            XCTAssertEqual(callCounts[adoptedSharedURL.path], 1, "Recovered shared item must execute exactly once")
            XCTAssertEqual(try Data(contentsOf: prevStagedURL), pngA, "Previously queued source copy must stay intact")
            XCTAssertEqual(try Data(contentsOf: adoptedSharedURL), pngB, "Shared staged source copy must stay intact")
        }

        do {
            let root2 = FileManager.default.temporaryDirectory
                .appendingPathComponent("jxl-share-interrupt-\(UUID().uuidString.lowercased())", isDirectory: true)
            try FileManager.default.createDirectory(at: root2, withIntermediateDirectories: true)
            defer { try? FileManager.default.removeItem(at: root2) }

            let srcA = root2.appendingPathComponent("PrevQueued2.png")
            let srcB = root2.appendingPathComponent("NewShared2.png")
            try pngA.write(to: srcA)
            try pngB.write(to: srcB)

            let importedA = try JXLFilesService.importSecurityScopedURLs([srcA])
            let prevStagedURL = importedA[0].stagedURL

            let sharedDir = root2.appendingPathComponent("shared")
            let queueDir = root2.appendingPathComponent("queue")
            let container = JXLSharedContainer(overrideRootDirectory: sharedDir)
            let gateEngine = GateQueueEngine(cannedJXL: cannedJXL)

            let queueBeforeCrash = await MainActor.run {
                JXLConversionQueue(engine: gateEngine, storageDirectory: queueDir, sharedContainer: container)
            }
            _ = await MainActor.run {
                queueBeforeCrash.enqueueFiles(importedA, options: JXLEncodeOptions(effort: 3), autoStart: false)
            }

            let stagedShared = try container.stageFile(from: srcB, preferredFilename: "NewShared2.png")
            let sharedStagedURL = container.resolvedURL(for: stagedShared)

            await MainActor.run {
                queueBeforeCrash.beforeRegisterSharedItemsHookForTesting = {
                    throw JXLError(code: "JXL_INTERRUPTED", message: "Simulated process exit after claim before register")
                }
            }
            let interruptedCount = await MainActor.run {
                queueBeforeCrash.ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions(effort: 3), autoStart: false)
            }
            XCTAssertEqual(interruptedCount, 0)
            XCTAssertEqual(container.pendingItems().count, 1, "Claimed item must remain recoverable in manifest across interruption")
            XCTAssertEqual(try Data(contentsOf: prevStagedURL), pngA)
            XCTAssertEqual(try Data(contentsOf: sharedStagedURL), pngB)

            let resumedQueue = await MainActor.run {
                JXLConversionQueue(engine: gateEngine, storageDirectory: queueDir, sharedContainer: container)
            }
            let recoveredCount = await MainActor.run {
                resumedQueue.ingestSharedExtensionQueue(defaultOptions: JXLEncodeOptions(effort: 3), autoStart: true)
            }
            XCTAssertEqual(recoveredCount, 1)
            await resumedQueue.waitUntilIdle()

            let finalItems = await MainActor.run { resumedQueue.items }
            XCTAssertEqual(finalItems.count, 2)
            XCTAssertTrue(finalItems.allSatisfy { $0.state == .completed })
            XCTAssertTrue(container.pendingItems().isEmpty)

            let adoptedSharedURL = container.resolvedURL(for: stagedShared)
            let callCounts = await gateEngine.encodeCallCounts
            XCTAssertEqual(callCounts[prevStagedURL.path], 1, "Previously queued item must execute exactly once")
            XCTAssertEqual(callCounts[adoptedSharedURL.path], 1, "Claimed-then-interrupted item must execute exactly once")
            XCTAssertEqual(try Data(contentsOf: prevStagedURL), pngA)
            XCTAssertEqual(try Data(contentsOf: adoptedSharedURL), pngB)
        }
    }

    func testQueueCancelAllPreservesWorkerOwnershipUntilTeardownAndRechecksCancelAfterInspect() async throws {
        let realEngine = JXLEngine()
        let tinyPNG = try Self.makeSamplePNG(width: 16, height: 16)
        let cannedJXL = try await realEngine.encode(tinyPNG, fileName: "seed.png", options: JXLEncodeOptions(effort: 2), onProgress: nil).bytes

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-worker-cancel-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let firstSrc = tempRoot.appendingPathComponent("First.png")
        let secondSrc = tempRoot.appendingPathComponent("Second.png")
        try tinyPNG.write(to: firstSrc)
        try tinyPNG.write(to: secondSrc)
        let firstImported = try JXLFilesService.importSecurityScopedURLs([firstSrc])
        let secondImported = try JXLFilesService.importSecurityScopedURLs([secondSrc])

        let gateEngine = GateQueueEngine(cannedJXL: cannedJXL)
        let firstInspectEntered = expectation(description: "First worker reached best-effort inspect")
        let secondEncodeEntered = expectation(description: "Replacement worker started encoding Second.png")
        let firstInspectBox = JXLTestExpectationBox(firstInspectEntered)
        let secondEncodeBox = JXLTestExpectationBox(secondEncodeEntered)

        await gateEngine.pauseInspectOnce(failWithNonCancellationError: true) {
            firstInspectBox.fulfill()
        }
        await gateEngine.pauseEncode(forFilename: "Second.png") {
            secondEncodeBox.fulfill()
        }

        let queueDir = tempRoot.appendingPathComponent("queue")
        let queue = await MainActor.run {
            JXLConversionQueue(engine: gateEngine, storageDirectory: queueDir)
        }

        let firstAdded = await MainActor.run {
            queue.enqueueFiles(firstImported, options: JXLEncodeOptions(effort: 3), autoStart: true)
        }
        let firstID = try XCTUnwrap(firstAdded.first?.id)

        await fulfillment(of: [firstInspectEntered], timeout: 10.0)

        let workerStillOwnedRightAfterCancel = await MainActor.run { () -> Bool in
            queue.cancelAll()
            let ownedDuringTeardown = queue.hasActiveWorkerForTesting
            _ = queue.enqueueFiles(secondImported, options: JXLEncodeOptions(effort: 3), autoStart: true)
            return ownedDuringTeardown
        }
        XCTAssertTrue(workerStillOwnedRightAfterCancel, "cancelAll must keep worker ownership until prior worker teardown")

        await gateEngine.resumeInspect()
        await fulfillment(of: [secondEncodeEntered], timeout: 10.0)

        let replacementWorkerIntact = await MainActor.run { queue.hasActiveWorkerForTesting }
        XCTAssertTrue(replacementWorkerIntact, "Prior worker teardown must never clear the replacement worker")

        let filesBeforeSecondFinishes = Self.publishedFiles(in: queueDir)
        XCTAssertTrue(filesBeforeSecondFinishes.isEmpty, "Canceled first item must not publish a file after best-effort inspect")

        await gateEngine.resumeEncode(forFilename: "Second.png")
        await queue.waitUntilIdle()

        let items = await MainActor.run { queue.items }
        let firstFinal = try XCTUnwrap(items.first(where: { $0.id == firstID }))
        let secondFinal = try XCTUnwrap(items.first(where: { $0.filename == "Second.png" }))
        XCTAssertEqual(firstFinal.state, .canceled)
        XCTAssertNil(firstFinal.outputFilePath)
        XCTAssertEqual(secondFinal.state, .completed)
        XCTAssertNotNil(secondFinal.outputFilePath)

        let finalPublished = Self.publishedFiles(in: queueDir)
        XCTAssertEqual(finalPublished, ["Second.jxl"])
    }

    @MainActor
    func testAppIntentConvertsAndRestores() async throws {
        let jpgBytes = try Self.makeSampleJPEG(width: 48, height: 48)
        let inFile = IntentFile(data: jpgBytes, filename: "Camera.jpg", type: .jpeg)
        let convertIntent = ConvertToJPEGXLIntent(images: [inFile], preset: .losslessJPEGAndHighPhotos, effort: 3)
        let intentResult = try await convertIntent.perform()
        let outFiles = try XCTUnwrap(intentResult.value)
        XCTAssertEqual(outFiles.count, 1)
        XCTAssertEqual(outFiles[0].filename, "Camera.jxl")
        XCTAssertTrue(JXLSignature.isValidJPEGXL(outFiles[0].data))

        let restoreIntent = RestoreJPEGFromJXLIntent(file: outFiles[0])
        let restoredResult = try await restoreIntent.perform()
        let restoredFile = try XCTUnwrap(restoredResult.value)
        XCTAssertEqual(restoredFile.data, jpgBytes)

        var broken = outFiles[0].data
        let box = try XCTUnwrap(broken.range(of: Data("jbrd".utf8)))
        broken.replaceSubrange(box.upperBound..<(box.upperBound + 4), with: Data(repeating: 0xFF, count: 4))
        let back = ConvertToJPEGXLIntent(images: [IntentFile(data: broken, filename: "Camera.jxl", type: JXLUTType.jpegXL)], effort: 3)
        do {
            let made = try await back.perform()
            XCTFail("Gave \(made.value?.first?.filename ?? "nothing")")
        } catch let error as JXLError {
            XCTAssertTrue(error.message.hasPrefix("Could not restore original JPEG: "), error.message)
        }

        XCTAssertEqual(ConvertToJPEGXLIntent.summary(of: ["Camera.jxl"], from: 100, to: 76), "Converted 1 image to JPEG XL (24% smaller).")
        XCTAssertEqual(ConvertToJPEGXLIntent.summary(of: ["a.jpg", "b.png", "c.png"], from: 100, to: 130), "Converted 3 images to JPEG, PNG (30% larger).")
        XCTAssertEqual(ConvertToJPEGXLIntent.summary(of: ["raw.dng"], from: 1_000, to: 1_001), "Converted 1 image to DNG.")
    }

    func testFullDiskPreflightRejectsWritesAndRollsBackPartialFolderImport() throws {
        defer { JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil } }

        let cocoaFull = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteOutOfSpaceError)
        let posixFull = NSError(domain: NSPOSIXErrorDomain, code: Int(POSIXError.ENOSPC.rawValue))
        let wrappedFull = NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError, userInfo: [NSUnderlyingErrorKey: posixFull])
        XCTAssertTrue(JXLDiskSpace.isOutOfSpaceError(cocoaFull))
        XCTAssertTrue(JXLDiskSpace.isOutOfSpaceError(posixFull))
        XCTAssertTrue(JXLDiskSpace.isOutOfSpaceError(wrappedFull))
        let normalized = JXLDiskSpace.normalizeWriteError(wrappedFull) as? JXLError
        XCTAssertEqual(normalized?.code, "JXL_DISK_FULL")
        XCTAssertEqual(normalized?.message, JXLDiskSpace.outOfSpaceMessage)

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-disk-full-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let fakeJXL = Data([0xFF, 0x0A] + Array(repeating: UInt8(0x42), count: 2_048))
        let outDir = tempRoot.appendingPathComponent("out", isDirectory: true)
        JXLTestEnvironment.update { $0.availableCapacityProvider = { _ in 512 }; $0.safetyReserveBytes = 0 }
        XCTAssertThrowsError(try JXLFilesService.writeOutputFile(jxlData: fakeJXL, preferredStem: "Photo.jpg", in: outDir, indexInSpotlight: false)) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_DISK_FULL")
        }
        let leftoverOutputs = (try? FileManager.default.contentsOfDirectory(atPath: outDir.path)) ?? []
        XCTAssertTrue(leftoverOutputs.isEmpty, "Refused full-disk output write must leave zero partial files")

        JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }
        let sourceFolder = tempRoot.appendingPathComponent("folder", isDirectory: true)
        try FileManager.default.createDirectory(at: sourceFolder, withIntermediateDirectories: true)
        let samplePNG = try Self.makeNoisyPNG(width: 48, height: 48)
        try samplePNG.write(to: sourceFolder.appendingPathComponent("01.png"))
        try samplePNG.write(to: sourceFolder.appendingPathComponent("02.png"))

        let durableRoot = JXLFilesService.durableStagingRootDirectory()
        let stagingBefore = Set((try? FileManager.default.contentsOfDirectory(atPath: durableRoot.path)) ?? [])
        let remainingSimulatedBytes = JXLMutexBox<Int64>(Int64(samplePNG.count + 64))
        JXLTestEnvironment.update { $0.availableCapacityProvider = { _ in
            remainingSimulatedBytes.withLock { bytes in
                let current = bytes
                bytes = 0
                return current
            }
        }; $0.safetyReserveBytes = 0 }

        XCTAssertThrowsError(try JXLFilesService.importSecurityScopedURLs([sourceFolder])) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_DISK_FULL")
        }
        let stagingAfter = Set((try? FileManager.default.contentsOfDirectory(atPath: durableRoot.path)) ?? [])
        let leakedDirs = stagingAfter.subtracting(stagingBefore).filter { $0.hasPrefix("app.jpegxl.files-in-") }
        XCTAssertTrue(leakedDirs.isEmpty, "Failed full-disk folder import must roll back its staging directory")

        let srcFile = sourceFolder.appendingPathComponent("01.png")
        let sharedRoot = tempRoot.appendingPathComponent("shared", isDirectory: true)
        let container = JXLSharedContainer(overrideRootDirectory: sharedRoot)
        JXLTestEnvironment.update { $0.availableCapacityProvider = { _ in 128 }; $0.safetyReserveBytes = 0 }
        XCTAssertThrowsError(try container.stageFile(from: srcFile, preferredFilename: "01.png")) { err in
            XCTAssertEqual((err as? JXLError)?.code, "JXL_DISK_FULL")
        }
        let stagedFiles = (try? FileManager.default.contentsOfDirectory(atPath: container.filesDirectory.path)) ?? []
        XCTAssertTrue(stagedFiles.isEmpty, "Full-disk shared staging must leave zero partial files")
        XCTAssertTrue(container.pendingItems().isEmpty)
    }

    func testConversionQueuePausesOnFullDiskPreservingRemainingPendingItems() async throws {
        defer { JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil } }

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-queue-disk-full-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let samplePNG = try Self.makeSamplePNG(width: 24, height: 24)
        var sources: [URL] = []
        for idx in 1...3 {
            let u = tempRoot.appendingPathComponent("Batch-\(idx).png")
            try samplePNG.write(to: u)
            sources.append(u)
        }
        let imported = try JXLFilesService.importSecurityScopedURLs(sources)
        XCTAssertEqual(imported.count, 3)

        let cannedJXL = Data([0xFF, 0x0A] + Array(repeating: UInt8(0x33), count: 4_096))
        let gateEngine = GateQueueEngine(cannedJXL: cannedJXL)
        let queueDir = tempRoot.appendingPathComponent("queue", isDirectory: true)
        let queue = await MainActor.run {
            JXLConversionQueue(engine: gateEngine, storageDirectory: queueDir)
        }

        JXLTestEnvironment.update { $0.availableCapacityProvider = { url in
            if url.lastPathComponent == "outputs" {
                return 256
            }
            return 64 * 1_048_576
        }; $0.safetyReserveBytes = 0 }

        await MainActor.run {
            _ = queue.enqueueFiles(imported, options: JXLEncodeOptions(effort: 3), autoStart: true)
        }
        await queue.waitUntilIdle()

        let pausedSnapshot = await MainActor.run { (queue.isPausedForDiskFull, queue.isRunning, queue.items) }
        XCTAssertTrue(pausedSnapshot.0, "Queue must mark itself paused for full disk instead of looping")
        XCTAssertFalse(pausedSnapshot.1, "Queue worker must stop cleanly on full disk")
        XCTAssertEqual(pausedSnapshot.2.count, 3)
        XCTAssertEqual(pausedSnapshot.2[0].state, .failed)
        XCTAssertEqual(pausedSnapshot.2[0].errorCode, "JXL_DISK_FULL")
        XCTAssertEqual(pausedSnapshot.2[1].state, .pending, "Remaining queued items must stay pending so no queued work is lost")
        XCTAssertEqual(pausedSnapshot.2[2].state, .pending, "Remaining queued items must stay pending so no queued work is lost")

        JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }
        let failedID = pausedSnapshot.2[0].id
        await MainActor.run {
            queue.reconvert(ids: [failedID], options: JXLEncodeOptions(effort: 3))
        }
        await queue.waitUntilIdle()

        let finalItems = await MainActor.run { queue.items }
        XCTAssertTrue(finalItems.allSatisfy { $0.state == .completed }, "All queued items should complete after freeing disk space")
    }


    private static func publishedFiles(in queueStorageDir: URL) -> [String] {
        let outDir = queueStorageDir.appendingPathComponent("outputs", isDirectory: true)
        let names = (try? FileManager.default.contentsOfDirectory(atPath: outDir.path)) ?? []
        return names.sorted()
    }


    private static func makeSamplePNG(width: Int, height: Int) throws -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: Self.onePixelPerPoint)
        let img = renderer.image { ctx in
            for y in 0..<height {
                UIColor(
                    red: CGFloat(y) / CGFloat(max(1, height)),
                    green: 0.35,
                    blue: 0.75,
                    alpha: 1.0
                ).setFill()
                ctx.fill(CGRect(x: 0, y: y, width: width, height: 1))
            }
        }
        return try XCTUnwrap(img.pngData())
    }

    private static func makeNoisyPNG(width: Int, height: Int) throws -> Data {
        var pixels = [UInt8](repeating: 255, count: width * height * 4)
        var state: UInt32 = 0x1234_5678
        for i in stride(from: 0, to: pixels.count, by: 4) {
            state = state &* 1_664_525 &+ 1_013_904_223
            pixels[i] = UInt8((state >> 16) & 0xFF)
            pixels[i + 1] = UInt8((state >> 8) & 0xFF)
            pixels[i + 2] = UInt8(state & 0xFF)
            pixels[i + 3] = 255
        }
        let data = Data(pixels)
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let provider = CGDataProvider(data: data as CFData)!
        let cg = try XCTUnwrap(CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: width * 4,
            space: space,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        return try XCTUnwrap(UIImage(cgImage: cg).pngData())
    }

    private static func makeSampleJPEG(width: Int, height: Int) throws -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: Self.onePixelPerPoint)
        let img = renderer.image { ctx in
            UIColor(red: 0.85, green: 0.42, blue: 0.18, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        return try XCTUnwrap(img.jpegData(compressionQuality: 0.92))
    }

    private static func makeSampleHEIC(width: Int, height: Int) throws -> Data {
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: Self.onePixelPerPoint)
        let img = renderer.image { ctx in
            UIColor(red: 0.24, green: 0.56, blue: 0.82, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        let cg = try XCTUnwrap(img.cgImage)
        let out = NSMutableData()
        let dest = try XCTUnwrap(CGImageDestinationCreateWithData(out, UTType.heic.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.88] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return out as Data
    }

    private static func makeSample16BitTIFF(width: Int, height: Int) throws -> Data {
        var samples = [UInt16](repeating: 0, count: width * height * 4)
        for y in 0..<height {
            for x in 0..<width {
                let idx = (y * width + x) * 4
                samples[idx] = UInt16((x * 65535) / max(1, width - 1))
                samples[idx + 1] = UInt16((y * 65535) / max(1, height - 1))
                samples[idx + 2] = 32_768
                samples[idx + 3] = 65_535
            }
        }
        let rawData = samples.withUnsafeBufferPointer { Data(buffer: $0) }
        let space = CGColorSpace(name: CGColorSpace.sRGB)!
        let provider = CGDataProvider(data: rawData as CFData)!
        var bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
        bitmapInfo.insert(.byteOrder16Little)
        let cg = try XCTUnwrap(CGImage(
            width: width,
            height: height,
            bitsPerComponent: 16,
            bitsPerPixel: 64,
            bytesPerRow: width * 8,
            space: space,
            bitmapInfo: bitmapInfo,
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        let out = NSMutableData()
        let dest = try XCTUnwrap(CGImageDestinationCreateWithData(out, UTType.tiff.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cg, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return out as Data
    }

    private static func makeSampleCMYKJPEG(width: Int, height: Int) throws -> Data {
        var cmyk = [UInt8](repeating: 0, count: width * height * 4)
        for y in 0..<height {
            for x in 0..<width {
                let off = (y * width + x) * 4
                if x < width / 2 {
                    cmyk[off] = 255; cmyk[off + 1] = 0; cmyk[off + 2] = 0; cmyk[off + 3] = 0
                } else {
                    cmyk[off] = 0; cmyk[off + 1] = 200; cmyk[off + 2] = 240; cmyk[off + 3] = 15
                }
            }
        }
        let cmykSpace = CGColorSpaceCreateDeviceCMYK()
        let provider = try XCTUnwrap(CGDataProvider(data: Data(cmyk) as CFData))
        let cg = try XCTUnwrap(CGImage(
            width: width,
            height: height,
            bitsPerComponent: 8,
            bitsPerPixel: 32,
            bytesPerRow: width * 4,
            space: cmykSpace,
            bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.none.rawValue),
            provider: provider,
            decode: nil,
            shouldInterpolate: false,
            intent: .defaultIntent
        ))
        let out = NSMutableData()
        let dest = try XCTUnwrap(CGImageDestinationCreateWithData(out, UTType.jpeg.identifier as CFString, 1, nil))
        CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.95] as CFDictionary)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return out as Data
      }

    func testWebContentInPlaceReloadAndProvisionalNavigationRetry() async throws {
        let engine = JXLEngine()
        try await engine.warmUp()
        await engine.simulateProvisionalFailureForTesting()
        let pngData = try Self.makeSamplePNG(width: 32, height: 24)
        let out = try await engine.encode(
            pngData,
            fileName: "retry.png",
            options: JXLEncodeOptions(fidelity: .lossy(quality: 85), effort: 3, allowWebGPU: false)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(out.bytes))
        await engine.simulateProcessCrashForTesting()
        let afterReload = try await engine.encode(
            pngData,
            fileName: "reload.png",
            options: JXLEncodeOptions(fidelity: .lossy(quality: 85), effort: 3, allowWebGPU: false)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(afterReload.bytes))
        let counters = await engine.webHostCountersForTesting()
        XCTAssertGreaterThanOrEqual(counters.provisionalRetries, 1)
        XCTAssertGreaterThanOrEqual(counters.reloads, 1)
      }

    @MainActor
    func testMemoryGuardInitNeverDeadlocksWhenMainThreadWaitsOnBackgroundWork() async throws {
        JXLMemoryGuard.primeMainActorDeviceClass()
        let est = try await Task.detached {
            let bgGuard = JXLMemoryGuard()
            return try bgGuard.estimate(width: 4032, height: 3024, bitDepth: 8, effort: 7)
        }.value
        XCTAssertEqual(est.pixels, 12_192_768)
        XCTAssertEqual(JXLSharedContainer.handoffURL.absoluteString, "jpegxl://shared-queue")
      }

    func testShareContainerEnforcesAttachmentCeilingAndPlainErrorFormatting() throws {
        defer {
            JXLTestEnvironment.update { $0.maxAttachmentBytes = nil }
            JXLTestEnvironment.update { $0.availableCapacityProvider = nil; $0.safetyReserveBytes = nil }
        }
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("share-cap-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let png = try Self.makeSamplePNG(width: 64, height: 48)
        let srcURL = tempRoot.appendingPathComponent("BigShare.png")
        try png.write(to: srcURL)

        let container = JXLSharedContainer(overrideRootDirectory: tempRoot.appendingPathComponent("group", isDirectory: true))
        JXLTestEnvironment.update { $0.maxAttachmentBytes = 64 }
        XCTAssertThrowsError(try container.stageFile(from: srcURL)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_LIMIT")
            XCTAssertTrue(JXLUserErrorFormatter.plainMessage(for: error).contains("Open JPEG XL"))
        }
      }

    @MainActor
    func testBackgroundTimeExpirationStopsCleanlyAndRecordsPlainNotice() async throws {
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("bg-expire-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let srcURL = tempRoot.appendingPathComponent("Slow.png")
        try Self.makeSamplePNG(width: 48, height: 48).write(to: srcURL)
        let imported = try JXLFilesService.importSecurityScopedURLs([srcURL])

        let canned = Data([0xFF, 0x0A] + Array(repeating: UInt8(0x20), count: 64))
        let gateEngine = GateQueueEngine(cannedJXL: canned)
        let entered = expectation(description: "Entered encode before background expiration")
        let enteredBox = JXLTestExpectationBox(entered)
        await gateEngine.pauseEncode(forFilename: "Slow.png") {
            enteredBox.fulfill()
        }

        let queue = JXLConversionQueue(engine: gateEngine, storageDirectory: tempRoot.appendingPathComponent("q", isDirectory: true))
        _ = queue.enqueueFiles(imported, autoStart: true)
        await fulfillment(of: [entered], timeout: 5.0)

        queue.handleBackgroundTimeExpired()
        XCTAssertEqual(queue.backgroundStopNotice, "Conversion paused in the background. Open JPEG XL to continue.")
        await gateEngine.resumeEncode(forFilename: "Slow.png")
        await queue.waitUntilIdle()
        XCTAssertTrue(queue.items.contains(where: { $0.state == .pending || $0.state == .completed }))
    }
}
