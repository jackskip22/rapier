import Foundation
import UIKit
import XCTest
@testable import JPEGXL

private actor DelayedViewerMockEngine: JXLEngineProtocol {
    let delayNanoseconds: UInt64

    init(delayNanoseconds: UInt64 = 120_000_000) {
        self.delayNanoseconds = delayNanoseconds
    }

    func encode(_ data: Data, fileName: String?, options: JXLEncodeOptions, onProgress: (@Sendable (Double) -> Void)?) async throws -> JXLEncodeOutput {
        throw JXLError(.unsupported, message: "Not used")
    }

    func encodeFile(at url: URL, options: JXLEncodeOptions, onProgress: (@Sendable (Double) -> Void)?) async throws -> JXLEncodeOutput {
        throw JXLError(.unsupported, message: "Not used")
    }

    func recompressJPEG(_ jpegData: Data, effort: Int, gainMap: Bool, onProgress: (@Sendable (Double) -> Void)?) async throws -> JXLEncodeOutput {
        throw JXLError(.unsupported, message: "Not used")
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data {
        throw JXLError(.unsupported, message: "Not used")
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        try await Task.sleep(nanoseconds: delayNanoseconds)
        return JXLHeaderInfo(
            width: 32,
            height: 24,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: false,
            hasJPEGReconstruction: false,
            hasExif: false,
            hasXMP: false
        )
    }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        try await Task.sleep(nanoseconds: delayNanoseconds)
        return JXLDecodedImage(
            rgbaBytes: Data(repeating: 200, count: 32 * 24 * 4),
            width: 32,
            height: 24,
            bitDepth: 8
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool {
        false
    }
}

@MainActor
final class JPEGXLCodeReviewTests: XCTestCase {
    private func makeScratchDirectory() throws -> URL {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.codereview.\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        return dir
    }

    private func writePNG(in dir: URL, named name: String, width: Int, height: Int) throws -> URL {
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let image = UIGraphicsImageRenderer(size: CGSize(width: width, height: height), format: format).image { ctx in
            UIColor.systemBlue.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: height))
        }
        let data = try XCTUnwrap(image.pngData())
        let url = dir.appendingPathComponent(name)
        try data.write(to: url, options: .atomic)
        return url
    }

    nonisolated private static func runConcurrentBatchAdds(
        batch: JXLSharedContainer.StagingBatch,
        sourceURL: URL,
        attempts: Int
    ) async -> [Result<Void, Error>] {
        await withTaskGroup(of: Result<Void, Error>.self) { group in
            for idx in 0..<attempts {
                group.addTask {
                    do {
                        _ = try batch.addFile(from: sourceURL, preferredFilename: "img-\(idx).png")
                        return .success(())
                    } catch {
                        return .failure(error)
                    }
                }
            }
            var list: [Result<Void, Error>] = []
            for await result in group {
                list.append(result)
            }
            return list
        }
    }

    func testHoldToStopShortTapCoalescingWindow() {
        XCTAssertTrue(JXLHoldToStopPolicy.shouldNotifyShortTap(now: 10.0, lastNotified: nil))
        XCTAssertFalse(JXLHoldToStopPolicy.shouldNotifyShortTap(now: 10.05, lastNotified: 10.0))
        XCTAssertFalse(
            JXLHoldToStopPolicy.shouldNotifyShortTap(
                now: 10.0 + JXLHoldToStopPolicy.shortTapCoalesceWindow - 0.001,
                lastNotified: 10.0
            )
        )
        XCTAssertTrue(
            JXLHoldToStopPolicy.shouldNotifyShortTap(
                now: JXLHoldToStopPolicy.shortTapCoalesceWindow,
                lastNotified: 0.0
            )
        )
    }

    func testAPersonNeverReadsATechnicalError() {
        let technical = "Circular IFD pointer detected at offset 812."
        for code in JXLErrorCode.allCases {
            let told = JXLUserErrorFormatter.plainMessage(for: JXLError(code, message: technical))
            XCTAssertFalse(told.contains("812") || told.contains("IFD") || told.isEmpty, "\(code.rawValue): \(told)")
        }
        XCTAssertEqual(
            JXLUserErrorFormatter.plainMessage(for: JXLError(.input, message: technical)),
            "This picture is damaged and can\u{2019}t be converted."
        )
        XCTAssertEqual(
            JXLUserErrorFormatter.plainMessage(for: JXLError(.target, message: "fidelity: target or alpha mismatch")),
            "The new file failed its check. The original is unchanged."
        )
        XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: JXLError(.target, message: "Cannot fit under 1.5 MB.")), "Cannot fit under 1.5 MB.")
        XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: JXLError(code: "JXL_JPEG", message: technical)), "Could not finish.")
        XCTAssertEqual(JXLUserErrorFormatter.plainMessage(for: JXLCutFile.error), "This file is cut short.")
    }

    func testTypedErrorCodeClassification() {
        let workerErr = JXLError(.worker, message: "Worker failed")
        XCTAssertEqual(workerErr.errorCode, .worker)
        XCTAssertEqual(workerErr.code, "JXL_WORKER")
        XCTAssertTrue(workerErr.isTransientWorkerFailure)
        XCTAssertTrue(workerErr.isNonFallbackEncodeFailure, "A stopped engine says nothing about the JPEG")
        XCTAssertTrue(workerErr.passesWithTime)

        let bridgeRestart = JXLError(code: .bridge, message: "Web process restarted")
        XCTAssertTrue(bridgeRestart.isTransientWorkerFailure)

        let bridgeOther = JXLError(code: .bridge, message: "Invalid payload")
        XCTAssertFalse(bridgeOther.isTransientWorkerFailure)

        for code in [JXLErrorCode.memory, .input, .dimensions, .options] {
            XCTAssertTrue(JXLError(code, message: "fatal").isNonFallbackEncodeFailure)
        }
        XCTAssertFalse(JXLError(.reconstruction, message: "not carryable").isNonFallbackEncodeFailure)
        XCTAssertFalse(JXLError(.decode, message: "not carryable").isNonFallbackEncodeFailure)
        XCTAssertFalse(JXLError(.decode, message: "broken").passesWithTime)
        XCTAssertNil(JXLError(code: "JXL_CUSTOM_UNKNOWN", message: "custom").errorCode)
    }

    func testStagingBatchAtomicItemLimitUnderConcurrency() async throws {
        let dir = try makeScratchDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let sourceURL = try writePNG(in: dir, named: "tiny.png", width: 4, height: 4)
        let container = JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared"))
        let batch = container.beginBatch()
        let attempts = JXLSharedContainer.maximumBatchItems + 16

        let outcomes = await Self.runConcurrentBatchAdds(
            batch: batch,
            sourceURL: sourceURL,
            attempts: attempts
        )

        let published = try batch.publish()
        let successes = outcomes.filter {
            if case .success = $0 { return true }
            return false
        }.count
        let limitFailures = outcomes.filter {
            if case .failure(let err as JXLError) = $0 {
                return err.errorCode == .limit
            }
            return false
        }.count

        XCTAssertEqual(published.items.count, JXLSharedContainer.maximumBatchItems)
        XCTAssertEqual(successes, JXLSharedContainer.maximumBatchItems)
        XCTAssertEqual(limitFailures, 16)
    }

    func testDismissJPEGXLViewerCancelsInFlightDecode() async throws {
        let dir = try makeScratchDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let engine = DelayedViewerMockEngine(delayNanoseconds: 120_000_000)
        let queue = JXLConversionQueue(
            engine: engine,
            storageDirectory: dir.appendingPathComponent("q-viewer"),
            sharedContainer: JXLSharedContainer(overrideRootDirectory: dir.appendingPathComponent("shared-viewer"))
        )
        let vm = JXLConvertViewModel(engine: engine, queue: queue)

        vm.openJPEGXLViewer(data: Data([0xFF, 0x0A, 0x00, 0x00]), filename: "Sample.jxl")
        vm.dismissJPEGXLViewer()

        try await Task.sleep(for: .milliseconds(280))
        XCTAssertNil(vm.openedJXLData)
        XCTAssertNil(vm.decodedHeaderInfo)
        XCTAssertNil(vm.decodedPreviewImage)
        XCTAssertNil(vm.decodedViewedMedia)
    }

    func testGlitchViewModelOverlappingLoadKeepsLatestImage() async throws {
        let dir = try makeScratchDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let firstURL = try writePNG(in: dir, named: "first.png", width: 512, height: 512)
        let secondURL = try writePNG(in: dir, named: "second.png", width: 600, height: 300)
        let vm = JXLGlitchViewModel(engine: DelayedViewerMockEngine())

        vm.loadFileURL(firstURL)
        vm.loadFileURL(secondURL)

        let deadline = Date().addingTimeInterval(5)
        while vm.isLoadingPicture && Date() < deadline {
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertFalse(vm.isLoadingPicture)
        XCTAssertEqual(vm.sourceStem, "second")
        XCTAssertEqual(vm.workingWidth, 600)
        XCTAssertEqual(vm.workingHeight, 300)
    }

    func testNotificationTokenSignalsStopAfterCancellation() async throws {
        let center = NotificationCenter()
        let name = Notification.Name("app.jpegxl.test.signal")
        let count = JXLMutexBox(0)

        let task = Task {
            for await _ in JXLNotificationToken.signals(named: [name], center: center) {
                count.withLock { $0 += 1 }
            }
        }
        try await Task.sleep(for: .milliseconds(30))
        center.post(name: name, object: nil)
        center.post(name: name, object: nil)
        try await Task.sleep(for: .milliseconds(40))
        XCTAssertEqual(count.withLock { $0 }, 2)

        task.cancel()
        await task.value
        center.post(name: name, object: nil)
        try await Task.sleep(for: .milliseconds(30))
        XCTAssertEqual(count.withLock { $0 }, 2)
    }

    func testPlaybackPolicyDisplayFrameClamping() {
        XCTAssertEqual(JXLPlaybackPolicy.clampedDisplayFrameNumber(frameIndex: -3, frameCount: 5), 1)
        XCTAssertEqual(JXLPlaybackPolicy.clampedDisplayFrameNumber(frameIndex: 0, frameCount: 5), 1)
        XCTAssertEqual(JXLPlaybackPolicy.clampedDisplayFrameNumber(frameIndex: 2, frameCount: 5), 3)
        XCTAssertEqual(JXLPlaybackPolicy.clampedDisplayFrameNumber(frameIndex: 9, frameCount: 5), 5)
        XCTAssertEqual(JXLPlaybackPolicy.clampedDisplayFrameNumber(frameIndex: 4, frameCount: 0), 1)
    }

    func testZoomViewportMathFittingAndClamping() {
        let container = CGSize(width: 200, height: 200)
        let fitted = JXLZoomViewportMath.fittedFrame(for: CGSize(width: 400, height: 200), in: container)
        XCTAssertEqual(fitted, CGRect(x: 0, y: 50, width: 200, height: 100))
        XCTAssertEqual(
            JXLZoomViewportMath.clampedPanOffset(CGSize(width: 120, height: 80), baseFrame: fitted, scale: 1.0, in: container),
            .zero
        )
        let clamped = JXLZoomViewportMath.clampedPanOffset(
            CGSize(width: 250, height: -90),
            baseFrame: fitted,
            scale: 2.0,
            in: container
        )
        XCTAssertEqual(clamped, CGSize(width: 100, height: 0))
        let zoomed = JXLZoomViewportMath.zoomedFrame(
            baseFrame: fitted,
            scale: 2.0,
            panOffset: CGSize(width: 250, height: -90),
            in: container
        )
        XCTAssertEqual(zoomed, CGRect(x: 0, y: 0, width: 400, height: 200))
    }

    func testPNGSignatureAndDirectLosslessJPEGPredicateAndZipParity() throws {
        let dir = try makeScratchDirectory()
        defer { try? FileManager.default.removeItem(at: dir) }

        let pngURL = try writePNG(in: dir, named: "check.png", width: 12, height: 12)
        let pngBytes = try Data(contentsOf: pngURL)
        XCTAssertTrue(JXLSignature.isPNG(pngBytes))
        XCTAssertTrue(JXLSignature.isPNG(at: pngURL))
        XCTAssertFalse(JXLSignature.isPNG(Data([0xFF, 0xD8, 0xFF, 0xE0])))
        XCTAssertFalse(JXLConversionQueue.canDirectLosslesslyRecompressJPEG(at: pngURL, options: JXLEncodeOptions(fidelity: .exact, effort: 7)))

        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let img = UIGraphicsImageRenderer(size: CGSize(width: 16, height: 16), format: format).image { ctx in
            UIColor.systemGreen.setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 16, height: 16))
        }
        let jpgData = try XCTUnwrap(img.jpegData(compressionQuality: 0.9))
        let jpgURL = dir.appendingPathComponent("plain.jpg")
        try jpgData.write(to: jpgURL, options: .atomic)

        XCTAssertTrue(JXLConversionQueue.canDirectLosslesslyRecompressJPEG(at: jpgURL, options: JXLEncodeOptions(fidelity: .exact, effort: 7)))
        XCTAssertFalse(JXLConversionQueue.canDirectLosslesslyRecompressJPEG(at: jpgURL, options: JXLEncodeOptions(fidelity: .exact, effort: 10)))
        XCTAssertFalse(JXLConversionQueue.canDirectLosslesslyRecompressJPEG(at: jpgURL, options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 7)))
        XCTAssertFalse(JXLConversionQueue.canDirectLosslesslyRecompressJPEG(at: jpgURL, options: JXLEncodeOptions(fidelity: .exact, effort: 7, removeLocation: true)))

        let stamp = Date(timeIntervalSince1970: 1_765_000_000)
        let memZip = try JXLZipArchive.buildZip(
            entries: [
                JXLZipArchive.Entry(name: "Photo.jxl", data: pngBytes),
                JXLZipArchive.Entry(name: "Photo.jxl", data: jpgData),
            ],
            date: stamp
        )
        let outZipURL = dir.appendingPathComponent("streamed.zip")
        try JXLZipArchive.writeZipFile(
            fileEntries: [
                JXLZipArchive.FileEntry(name: "Photo.jxl", fileURL: pngURL),
                JXLZipArchive.FileEntry(name: "Photo.jxl", fileURL: jpgURL),
            ],
            to: outZipURL,
            date: stamp
        )
        XCTAssertEqual(memZip, try Data(contentsOf: outZipURL))
    }
}
