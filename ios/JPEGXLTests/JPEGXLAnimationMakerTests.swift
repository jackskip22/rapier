// SPDX-License-Identifier: MIT
// Unit and integration tests for `JXLMakerLogic`, `JXLVideoContainerRouter`,
// `JXLMakerMediaReader` (AVFoundation MP4/MOV + Mediabunny WebM/MKV/Ogg/TS routing + ImageIO GIF),
// and `JXLEngine.encodeAnimation` (`./jpegxl/animation.mjs`).
import Foundation
import ImageIO
import UIKit
import UniformTypeIdentifiers
import WebKit
import XCTest
@testable import JPEGXL

private actor RecordingMediabunnyEngine: JXLEngineProtocol {
    struct ReadCall: Equatable, Sendable {
        let mime: String
        let start: Double
        let end: Double
        let fps: Int
        let longSide: Int
        let targetWidth: Int?
        let targetHeight: Int?
        let budget: Int
    }

    private(set) var probedMIMEs: [String] = []
    private(set) var readCalls: [ReadCall] = []

    func encode(
        _ data: Data,
        fileName: String?,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        throw JXLError(code: "JXL_UNEXPECTED", message: "Unexpected still encode call")
    }

    func encodeFile(
        at url: URL,
        options: JXLEncodeOptions,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        throw JXLError(code: "JXL_UNEXPECTED", message: "Unexpected file encode call")
    }

    func recompressJPEG(
        _ jpegData: Data,
        effort: Int,
        gainMap: Bool,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLEncodeOutput {
        throw JXLError(code: "JXL_UNEXPECTED", message: "Unexpected recompress call")
    }

    func restoreJPEG(_ jxlData: Data) async throws -> Data { Data() }

    func decode(_ jxlData: Data) async throws -> JXLDecodedImage {
        JXLDecodedImage(rgbaBytes: Data(count: 4), width: 1, height: 1, bitDepth: 8)
    }

    func inspect(_ jxlData: Data) async throws -> JXLHeaderInfo {
        JXLHeaderInfo(
            width: 1,
            height: 1,
            bitDepth: 8,
            hasAlpha: false,
            isAnimated: true,
            hasJPEGReconstruction: false,
            hasExif: false,
            hasXMP: false
        )
    }

    func verifyArchiveCandidate(originalData: Data, encodedJXL: Data) async throws -> Bool { true }

    func probeMediabunnyVideo(
        at url: URL,
        mimeType: String,
        includePoster: Bool
    ) async throws -> JXLMediabunnyVideoInfo {
        probedMIMEs.append(mimeType)
        let poster = Data([240, 80, 40, 255, 40, 180, 240, 255, 40, 220, 90, 255, 250, 220, 60, 255])
        return JXLMediabunnyVideoInfo(
            width: 640,
            height: 360,
            originSeconds: 0,
            durationSeconds: 12.0,
            hasAudio: true,
            posterRGBA: includePoster ? poster : nil,
            posterWidth: includePoster ? 2 : 0,
            posterHeight: includePoster ? 2 : 0
        )
    }

    func readMediabunnyVideo(
        at url: URL,
        mimeType: String,
        startSeconds: Double,
        endSeconds: Double,
        fps: Int,
        longSide: Int,
        targetWidth: Int?,
        targetHeight: Int?,
        budget: Int,
        onProgress: (@Sendable (Double) -> Void)?
    ) async throws -> JXLMediabunnyVideoFrames {
        readCalls.append(
            ReadCall(
                mime: mimeType,
                start: startSeconds,
                end: endSeconds,
                fps: fps,
                longSide: longSide,
                targetWidth: targetWidth,
                targetHeight: targetHeight,
                budget: budget
            )
        )
        let plan = JXLMakerLogic.videoPlan(
            width: 640,
            height: 360,
            seconds: max(0.1, endSeconds - startSeconds),
            fps: fps,
            longSide: longSide,
            targetWidth: targetWidth,
            targetHeight: targetHeight,
            budget: budget
        )
        let frameBytes = plan.width * plan.height * 4
        let count = max(1, min(6, plan.estimatedFrameCount))
        let stepMs = max(1, Int((1000.0 / Double(plan.fps)).rounded()))
        var frames: [JXLDecodedAnimationFrame] = []
        for idx in 0..<count {
            onProgress?(Double(idx + 1) / Double(count))
            var px = [UInt8](repeating: 255, count: frameBytes)
            px[0] = UInt8(30 + idx * 25)
            frames.append(JXLDecodedAnimationFrame(rgbaBytes: Data(px), durationMs: stepMs))
        }
        return JXLMediabunnyVideoFrames(
            width: plan.width,
            height: plan.height,
            fps: plan.fps,
            seconds: plan.seconds,
            frames: frames,
            cut: plan.cut,
            scaled: plan.scaled,
            hasAudio: true
        )
    }
}

@MainActor
private final class TrimSheetTestMessageHandler: NSObject, WKScriptMessageHandler {
    private(set) var messages: [[String: Any]] = []

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        let origin = message.frameInfo.securityOrigin
        guard origin.protocol.lowercased() == JXLSchemeHandler.urlScheme,
              origin.host.lowercased() == JXLSchemeHandler.host,
              origin.port == 0,
              let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
            return
        }
        messages.append(dict)
    }
}

final class JPEGXLAnimationMakerTests: XCTestCase {
    private func makeFrame(id: Int, r: UInt8, g: UInt8, b: UInt8, width: Int = 16, height: Int = 12, durationMs: Int = 100) -> JXLMakerFrame {
        var bytes = [UInt8](repeating: 255, count: width * height * 4)
        for i in stride(from: 0, to: bytes.count, by: 4) {
            bytes[i] = r
            bytes[i + 1] = g
            bytes[i + 2] = b
        }
        let pic = JXLMakerPicture.make(width: width, height: height, straightRGBA: Data(bytes))
        return JXLMakerFrame(id: id, picture: pic, durationMs: durationMs)
    }

    func testStripOperationsMatchMakerSpec() {
        let f1 = makeFrame(id: 1, r: 220, g: 40, b: 40, durationMs: 80)
        let f2 = makeFrame(id: 2, r: 40, g: 220, b: 40, durationMs: 120)
        let f3 = makeFrame(id: 3, r: 40, g: 40, b: 220, durationMs: 160)
        let strip = [f1, f2, f3]

        // Reverse whole strip
        let rev = JXLMakerLogic.reverse(strip, selected: [])
        XCTAssertEqual(rev.map(\.id), [3, 2, 1])

        // Boomerang adds inner reversed frames without repeating endpoints
        let boom = JXLMakerLogic.boomerang(strip, selected: [])
        XCTAssertEqual(boom.count, 4)
        XCTAssertEqual(boom.prefix(3).map(\.id), [1, 2, 3])
        XCTAssertEqual(boom[3].picture.id, f2.picture.id)

        // Move and nudge multi-selected frames together
        let moved = JXLMakerLogic.move(strip, selected: [1, 3], to: 3)
        XCTAssertEqual(moved.map(\.id), [2, 1, 3])
        let nudged = JXLMakerLogic.nudge(strip, selected: [2], step: -1)
        XCTAssertEqual(nudged.map(\.id), [2, 1, 3])

        // Skip toggles and restores when all chosen are skipped
        let skipped = JXLMakerLogic.skip(strip, selected: [2])
        XCTAssertTrue(skipped[1].skip)
        let restored = JXLMakerLogic.skip(skipped, selected: [2])
        XCTAssertFalse(restored[1].skip)

        // Fade wraps around end-to-first when full strip fades (3 * 4 = 12 synthetic frames -> 15 total)
        let faded = JXLMakerLogic.fade(strip, selected: [])
        XCTAssertEqual(faded.made.count, 12)
        XCTAssertEqual(faded.frames.count, 15)

        // Range selection 1..3 every 2 -> frames 1 and 3
        let picked = JXLMakerLogic.pickRange(strip, from: 1, to: 3, every: 2)
        XCTAssertEqual(picked, [1, 3])

        // Summary line format
        let summary = JXLMakerLogic.summary(frames: strip, settings: JXLCanvasSettings())
        XCTAssertEqual(summary, "3 frames \u{00B7} 0.36 s \u{00B7} 16 \u{00D7} 12")
        XCTAssertTrue(JXLMakerLogic.isEveryFrameExact(frames: strip, settings: JXLCanvasSettings()))
    }

    func testVideoPlanHonorsPixelRateAndBudget() {
        let plan = JXLMakerLogic.videoPlan(width: 3840, height: 2160, seconds: 10.0, fps: 30, longSide: 720)
        XCTAssertLessThanOrEqual(max(plan.width, plan.height), 720)
        XCTAssertEqual(plan.width % 2, 0)
        XCTAssertEqual(plan.height % 2, 0)
        XCTAssertEqual(plan.fps, 30)
        XCTAssertFalse(plan.cut)
    }

    func testVideoContainerRouterClassifiesEveryContainerStrictlyByLeadingBytes() {
        // 1. ISO BMFF MP4 (`ftypisom`, `ftypmp42`, and headerless `wide` + `moov`) -> AVFoundation
        let mp4Header = Data([
            0x00, 0x00, 0x00, 0x18,
            0x66, 0x74, 0x79, 0x70, // 'ftyp'
            0x69, 0x73, 0x6F, 0x6D, // 'isom'
            0x00, 0x00, 0x02, 0x00,
        ])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: mp4Header), .avFoundation(.mp4))

        let boxlessMP4 = Data([
            0x00, 0x00, 0x00, 0x08, 0x77, 0x69, 0x64, 0x65, // 'wide'
            0x00, 0x00, 0x00, 0x20, 0x6D, 0x6F, 0x6F, 0x76, // 'moov'
        ])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: boxlessMP4), .avFoundation(.mp4))

        // 2. QuickTime MOV (`ftypqt  `) -> AVFoundation
        let movHeader = Data([
            0x00, 0x00, 0x00, 0x14,
            0x66, 0x74, 0x79, 0x70, // 'ftyp'
            0x71, 0x74, 0x20, 0x20, // 'qt  '
            0x00, 0x00, 0x00, 0x00,
        ])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: movHeader), .avFoundation(.quickTime))

        // 3. WebM EBML (`1A 45 DF A3` + DocType `webm`) -> Mediabunny
        let webmHeader = Data([
            0x1A, 0x45, 0xDF, 0xA3, // EBML ID
            0x8B,                   // size = 11
            0x42, 0x86, 0x81, 0x01, // EBMLVersion = 1
            0x42, 0x82, 0x84, 0x77, 0x65, 0x62, 0x6D, // DocType = "webm"
        ])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: webmHeader), .mediabunny(.webm))

        // 4. Matroska EBML (`1A 45 DF A3` + DocType `matroska`) -> Mediabunny
        let mkvHeader = Data([
            0x1A, 0x45, 0xDF, 0xA3, // EBML ID
            0x8F,                   // size = 15
            0x42, 0x86, 0x81, 0x01, // EBMLVersion = 1
            0x42, 0x82, 0x88, 0x6D, 0x61, 0x74, 0x72, 0x6F, 0x73, 0x6B, 0x61, // DocType = "matroska"
        ])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: mkvHeader), .mediabunny(.matroska))

        // 5. Ogg (`OggS`) -> Mediabunny
        let oggHeader = Data([0x4F, 0x67, 0x67, 0x53, 0x00, 0x02, 0x00, 0x00])
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: oggHeader), .mediabunny(.ogg))

        // 6. MPEG Transport Stream: 188-byte TS, 204-byte TS, and 192-byte M2TS -> Mediabunny
        var ts188 = [UInt8](repeating: 0, count: 376)
        ts188[0] = 0x47
        ts188[188] = 0x47
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: Data(ts188)), .mediabunny(.mpegTS))

        var ts204 = [UInt8](repeating: 0, count: 210)
        ts204[0] = 0x47
        ts204[204] = 0x47
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: Data(ts204)), .mediabunny(.mpegTS))

        var m2ts192 = [UInt8](repeating: 0, count: 210)
        m2ts192[4] = 0x47
        m2ts192[196] = 0x47
        XCTAssertEqual(JXLVideoContainerRouter.classify(headerBytes: Data(m2ts192)), .mediabunny(.mpegTS))

        // 7. Still images and animations are excluded even when carrying `ftyp` or `0x47` ('G') bytes
        let heicHeader = Data([
            0x00, 0x00, 0x00, 0x18,
            0x66, 0x74, 0x79, 0x70,
            0x68, 0x65, 0x69, 0x63, // 'heic'
        ])
        XCTAssertNil(JXLVideoContainerRouter.classify(headerBytes: heicHeader))

        let avifHeader = Data([
            0x00, 0x00, 0x00, 0x18,
            0x66, 0x74, 0x79, 0x70,
            0x61, 0x76, 0x69, 0x66, // 'avif'
        ])
        XCTAssertNil(JXLVideoContainerRouter.classify(headerBytes: avifHeader))

        // GIF starts with 0x47 ('G'); placing 0x47 at byte 188 must still classify as nil (not MPEG-TS)
        var gifWithSyncByte = [UInt8](repeating: 0, count: 220)
        gifWithSyncByte[0] = 0x47
        gifWithSyncByte[1] = 0x49
        gifWithSyncByte[2] = 0x46
        gifWithSyncByte[3] = 0x38
        gifWithSyncByte[188] = 0x47
        XCTAssertNil(JXLVideoContainerRouter.classify(headerBytes: Data(gifWithSyncByte)))
        XCTAssertNil(JXLVideoContainerRouter.classify(headerBytes: Data([0xFF, 0xD8, 0xFF, 0xE0])))
        XCTAssertNil(JXLVideoContainerRouter.classify(headerBytes: Data([0xFF, 0x0A, 0x00, 0x00])))
    }

    func testMediabunnyContainersRouteDirectlyToEngineWithoutTouchingAVFoundation() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-mb-route-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let mkvURL = tempDir.appendingPathComponent("mkv-h264-gop10s.mkv")
        let mkvBytes = Data([
            0x1A, 0x45, 0xDF, 0xA3,
            0x8F,
            0x42, 0x86, 0x81, 0x01,
            0x42, 0x82, 0x88, 0x6D, 0x61, 0x74, 0x72, 0x6F, 0x73, 0x6B, 0x61,
        ] + [UInt8](repeating: 0xAA, count: 64))
        try mkvBytes.write(to: mkvURL)

        let fakeEngine = RecordingMediabunnyEngine()
        let candidate = try await JXLMakerMediaReader.inspectVideoCandidate(
            at: mkvURL,
            fileSize: mkvBytes.count,
            engine: fakeEngine
        )
        XCTAssertEqual(candidate.route, .mediabunny(.matroska))
        XCTAssertEqual(candidate.naturalWidth, 640)
        XCTAssertEqual(candidate.naturalHeight, 360)
        XCTAssertEqual(candidate.durationSeconds, 12.0, accuracy: 0.001)
        XCTAssertTrue(candidate.hasAudio)
        XCTAssertNotNil(candidate.posterImage)

        let probed = await fakeEngine.probedMIMEs
        XCTAssertEqual(probed, ["video/x-matroska"])

        let imported = try await JXLMakerMediaReader.extractVideoFrames(
            candidate: candidate,
            startSeconds: 2.0,
            endSeconds: 5.0,
            fps: 15,
            longSide: 480,
            remainingBudget: JXLMakerLogic.framePixelsBudget,
            engine: fakeEngine
        )
        XCTAssertEqual(imported.sourceKind, .video)
        XCTAssertFalse(imported.frames.isEmpty)
        XCTAssertEqual(imported.frames.first?.picture.width, 480)
        XCTAssertEqual(imported.frames.first?.picture.height, 270)
        XCTAssertTrue(imported.note.contains("sound dropped"))

        let reads = await fakeEngine.readCalls
        XCTAssertEqual(reads.count, 1)
        XCTAssertEqual(reads.first?.mime, "video/x-matroska")
        XCTAssertEqual(reads.first?.start, 2.0)
        XCTAssertEqual(reads.first?.end, 5.0)
        XCTAssertEqual(reads.first?.fps, 15)
        XCTAssertEqual(reads.first?.longSide, 480)
    }

    func testAVFoundationExtractsFramesAndEngineEncodesAnimatedJPEGXL() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-anim-test-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let mp4URL = tempDir.appendingPathComponent("Clip.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(at: mp4URL, width: 64, height: 48, frameCount: 6, fps: 10)
        let size = (try mp4URL.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
        let candidate = try await JXLMakerMediaReader.inspectVideoCandidate(at: mp4URL, fileSize: size)
        XCTAssertEqual(candidate.route, .avFoundation(.mp4))
        XCTAssertEqual(candidate.naturalWidth, 64)
        XCTAssertEqual(candidate.naturalHeight, 48)

        let extracted = try await JXLMakerMediaReader.extractVideoFrames(
            candidate: candidate,
            startSeconds: 0,
            endSeconds: candidate.durationSeconds,
            fps: 10,
            longSide: 320,
            remainingBudget: JXLMakerLogic.framePixelsBudget
        )
        XCTAssertGreaterThanOrEqual(extracted.frames.count, 3)

        let prepared = try JXLMakerLogic.buildAnimationFrames(frames: extracted.frames, settings: JXLCanvasSettings())
        let engine = JXLEngine()
        let encoded = try await engine.encodeAnimation(
            width: prepared.width,
            height: prepared.height,
            loops: 0,
            frames: prepared.encodedFrames,
            options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 3)
        )
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.bytes))
        let inspected = try await engine.inspect(encoded.bytes)
        XCTAssertEqual(inspected.width, prepared.width)
        XCTAssertEqual(inspected.height, prepared.height)
        XCTAssertTrue(inspected.isAnimated)
    }

    func testLongHEICBurstPreservesAllFramesWithinBudgetAndAdmitsPrimaryShot() throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-heic-burst-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let burstCount = 30
        let frameW = 1600
        let frameH = 1200
        let heicURL = tempDir.appendingPathComponent("IMG_BURST.HEIC")
        guard let dest = CGImageDestinationCreateWithURL(
            heicURL as CFURL,
            UTType.heic.identifier as CFString,
            burstCount,
            nil
        ) else {
            throw XCTSkip("HEIC CGImageDestination unavailable on host runtime")
        }

        let srgb = CGColorSpace(name: CGColorSpace.sRGB)!
        for idx in 0..<burstCount {
            let val = UInt8(20 + (idx * 7) % 200)
            var rgba = [UInt8](repeating: 255, count: frameW * frameH * 4)
            for p in stride(from: 0, to: rgba.count, by: 4) {
                rgba[p] = val
                rgba[p + 1] = 100
                rgba[p + 2] = UInt8(220 - Int(val / 2))
            }
            let prov = try XCTUnwrap(CGDataProvider(data: Data(rgba) as CFData))
            let cg = try XCTUnwrap(CGImage(
                width: frameW,
                height: frameH,
                bitsPerComponent: 8,
                bitsPerPixel: 32,
                bytesPerRow: frameW * 4,
                space: srgb,
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.noneSkipLast.rawValue),
                provider: prov,
                decode: nil,
                shouldInterpolate: false,
                intent: .defaultIntent
            ))
            CGImageDestinationAddImage(dest, cg, [kCGImageDestinationLossyCompressionQuality: 0.75] as CFDictionary)
        }
        XCTAssertTrue(CGImageDestinationFinalize(dest))

        let tightBudget = 12_000_000
        let imported = try JXLMakerMediaReader.readImageOrAnimation(at: heicURL, remainingBudget: tightBudget)
        XCTAssertEqual(imported.frames.count, burstCount, "All 30 HEIC burst frames must import without premature truncation")
        let heldPixels = JXLMakerLogic.heldUniquePixels(in: imported.frames)
        XCTAssertLessThanOrEqual(heldPixels, tightBudget)

        let admitted = try JXLImageAdmission.admit(fileURL: heicURL, preserveProRAWDNG: false)
        if case .decodedPixels(_, let outW, let outH, _, _, _, _, _, _, _, _, _) = admitted {
            XCTAssertEqual(outW, frameW)
            XCTAssertEqual(outH, frameH)
        } else {
            XCTFail("Expected host-decoded pixels for HEIC container")
        }
    }

    func testLivePhotoItemProvidersResolveToConcreteStillImageWhileRealVideosKeepMovieType() {
        // 1. iOS Live Photo with bundle marker + HEIC + paired QuickTime movie -> concrete still HEIC
        let liveBundleTypes = [
            "com.apple.live-photo-bundle",
            UTType.heic.identifier,
            UTType.quickTimeMovie.identifier,
        ]
        XCTAssertEqual(
            JXLItemProviderClassifier.preferredTypeIdentifier(registeredTypeIdentifiers: liveBundleTypes, allowVideo: true),
            UTType.heic.identifier
        )
        XCTAssertEqual(
            JXLItemProviderClassifier.preferredTypeIdentifier(registeredTypeIdentifiers: liveBundleTypes, allowVideo: false),
            UTType.heic.identifier
        )

        // 2. Live Photo advertising still JPEG before paired QuickTime movie (no bundle UTI) -> concrete still JPEG
        let liveJPEGTypes = [UTType.jpeg.identifier, UTType.quickTimeMovie.identifier]
        XCTAssertEqual(
            JXLItemProviderClassifier.preferredTypeIdentifier(registeredTypeIdentifiers: liveJPEGTypes, allowVideo: true),
            UTType.jpeg.identifier
        )

        // 3. ProRAW Live Photo advertising DNG + abstract public.image -> concrete DNG
        let liveProRAWTypes = ["com.apple.live-photo-bundle", UTType.image.identifier, JXLUTType.dng.identifier, UTType.quickTimeMovie.identifier]
        XCTAssertEqual(
            JXLItemProviderClassifier.preferredTypeIdentifier(registeredTypeIdentifiers: liveProRAWTypes, allowVideo: false),
            JXLUTType.dng.identifier
        )

        // 4. Genuine standalone video clip (QuickTime movie primary, optional preview image after) -> movie in Animated
        let realVideoTypes = [UTType.quickTimeMovie.identifier, UTType.jpeg.identifier]
        XCTAssertEqual(
            JXLItemProviderClassifier.preferredTypeIdentifier(registeredTypeIdentifiers: realVideoTypes, allowVideo: true),
            UTType.quickTimeMovie.identifier
        )

        // 5. Animated GIF never resolves to movie
        let gifTypes = [UTType.gif.identifier, UTType.image.identifier]
        XCTAssertEqual(
            JXLItemProviderClassifier.preferredTypeIdentifier(registeredTypeIdentifiers: gifTypes, allowVideo: true),
            UTType.gif.identifier
        )
    }

    @MainActor
    func testSharedTrimChoiceSpanAndResolutionReachAnimationEncode() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-trim-encode-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let mp4URL = tempDir.appendingPathComponent("TrimSource.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(
            at: mp4URL,
            width: 640,
            height: 480,
            frameCount: 24,
            fps: 12
        )

        let engine = JXLEngine()
        let makerVM = JXLAnimationMakerViewModel(engine: engine)
        makerVM.effort = 3
        makerVM.importFileURLs([mp4URL])

        let clipDeadline = Date().addingTimeInterval(20)
        while makerVM.pendingClip == nil && Date() < clipDeadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        let pending = try XCTUnwrap(makerVM.pendingClip, "Picking a video must present pendingClip for the shared trim sheet")
        XCTAssertEqual(pending.naturalWidth, 640)
        XCTAssertEqual(pending.naturalHeight, 480)
        XCTAssertGreaterThan(pending.durationSeconds, 1.5)

        // Apply a 0.7 s trimmed span at 360p (480 x 360) from the shared trim module contract.
        let choice = JXLVideoTrimChoice(
            start: 0.5,
            end: 1.2,
            resolution: 360,
            width: 480,
            height: 360,
            duration: pending.durationSeconds,
            sourceWidth: pending.naturalWidth,
            sourceHeight: pending.naturalHeight
        )
        makerVM.confirmVideoTrim(choice)

        let framesDeadline = Date().addingTimeInterval(30)
        while (makerVM.frames.isEmpty || makerVM.isWorking) && Date() < framesDeadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertFalse(makerVM.frames.isEmpty, "Confirmed trim choice must extract frames into the strip")
        XCTAssertTrue(makerVM.frames.allSatisfy { $0.picture.width == 480 && $0.picture.height == 360 })

        let timeline = JXLMakerLogic.timeline(for: makerVM.frames)
        XCTAssertGreaterThanOrEqual(timeline.totalMs, 550)
        XCTAssertLessThanOrEqual(timeline.totalMs, 900)

        makerVM.makeAnimatedJPEGXL()
        let encodeDeadline = Date().addingTimeInterval(60)
        while (makerVM.result == nil || makerVM.isWorking) && Date() < encodeDeadline {
            try await Task.sleep(for: .milliseconds(50))
        }
        let encoded = try XCTUnwrap(makerVM.result, "Animation encode did not produce a JPEG XL file")
        XCTAssertTrue(JXLSignature.isValidJPEGXL(encoded.jxlBytes))

        let inspected = try await engine.inspect(encoded.jxlBytes)
        XCTAssertEqual(inspected.width, 480)
        XCTAssertEqual(inspected.height, 360)
        XCTAssertTrue(inspected.isAnimated)

        let decoded = try await engine.decodeAnimation(encoded.jxlBytes)
        XCTAssertEqual(decoded.width, 480)
        XCTAssertEqual(decoded.height, 360)
        let decodedTotalMs = decoded.frames.reduce(0) { $0 + $1.durationMs }
        XCTAssertGreaterThanOrEqual(decodedTotalMs, 550)
        XCTAssertLessThanOrEqual(decodedTotalMs, 900)
    }

    func testSharedTrimChoiceForwardsExactTargetSizeAndSpanToMediabunnyReader() async throws {
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-mb-trim-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }

        let mkvURL = tempDir.appendingPathComponent("Clip.mkv")
        let mkvBytes = Data([
            0x1A, 0x45, 0xDF, 0xA3,
            0x8F,
            0x42, 0x86, 0x81, 0x01,
            0x42, 0x82, 0x88, 0x6D, 0x61, 0x74, 0x72, 0x6F, 0x73, 0x6B, 0x61,
        ] + [UInt8](repeating: 0xAA, count: 64))
        try mkvBytes.write(to: mkvURL)

        let fakeEngine = RecordingMediabunnyEngine()
        let candidate = try await JXLMakerMediaReader.inspectVideoCandidate(
            at: mkvURL,
            fileSize: mkvBytes.count,
            engine: fakeEngine
        )
        let imported = try await JXLMakerMediaReader.extractVideoFrames(
            candidate: candidate,
            startSeconds: 3.0,
            endSeconds: 6.5,
            fps: 30,
            longSide: 854,
            targetWidth: 854,
            targetHeight: 480,
            remainingBudget: JXLMakerLogic.framePixelsBudget,
            engine: fakeEngine
        )
        XCTAssertEqual(imported.frames.first?.picture.width, 854)
        XCTAssertEqual(imported.frames.first?.picture.height, 480)

        let reads = await fakeEngine.readCalls
        XCTAssertEqual(reads.count, 1)
        XCTAssertEqual(reads.first?.start, 3.0)
        XCTAssertEqual(reads.first?.end, 6.5)
        XCTAssertEqual(reads.first?.targetWidth, 854)
        XCTAssertEqual(reads.first?.targetHeight, 480)
    }

    @MainActor
    func testSchemeHandlerServesTrimPageRangeRequestsAndSharedWebTrimSheetDeliversChoice() async throws {
        // 1. JXLSchemeHandler serves trim.html with trimPageCSP, staged vendor/video-trim.mjs, and HTTP 206 byte ranges.
        let schemeHandler = try JXLSchemeHandler()
        defer { schemeHandler.stop() }

        let (trimHTML, trimHTTP) = try await JXLMockURLSchemeTask.performGet(on: schemeHandler, url: schemeHandler.trimPageURL)
        XCTAssertEqual(trimHTTP.statusCode, 200)
        XCTAssertEqual(trimHTTP.value(forHTTPHeaderField: "Content-Security-Policy"), JXLSchemeHandler.trimPageCSP)
        let trimHTMLText = String(decoding: trimHTML, as: UTF8.self)
        XCTAssertTrue(trimHTMLText.contains("./trim.mjs"))
        XCTAssertFalse(trimHTMLText.contains("id=\"trim-overlay\""))

        let modURL = try XCTUnwrap(URL(string: "\(schemeHandler.origin)/s/\(schemeHandler.capabilityToken)/vendor/video-trim.mjs"))
        let (modData, modHTTP) = try await JXLMockURLSchemeTask.performGet(on: schemeHandler, url: modURL)
        XCTAssertEqual(modHTTP.statusCode, 200)
        XCTAssertTrue(String(decoding: modData, as: UTF8.self).contains("openVideoTrim"))

        let sample = Data((0..<1024).map { UInt8($0 & 0xFF) })
        schemeHandler.registerInput(key: "trim-range-sample", source: .data(sample), contentType: "video/mp4")
        defer { schemeHandler.removeInput(key: "trim-range-sample") }

        let mediaURL = try XCTUnwrap(URL(string: "\(schemeHandler.origin)/s/\(schemeHandler.capabilityToken)/in/trim-range-sample"))
        var probeReq = URLRequest(url: mediaURL)
        probeReq.setValue("bytes=0-1", forHTTPHeaderField: "Range")
        let (probeData, probeHTTP) = try await JXLMockURLSchemeTask.perform(on: schemeHandler, request: probeReq)
        XCTAssertEqual(probeHTTP.statusCode, 206)
        XCTAssertEqual(probeHTTP.value(forHTTPHeaderField: "Accept-Ranges"), "bytes")
        XCTAssertEqual(probeHTTP.value(forHTTPHeaderField: "Content-Range"), "bytes 0-1/1024")
        XCTAssertEqual(probeHTTP.value(forHTTPHeaderField: "Content-Type"), "video/mp4")
        XCTAssertEqual(probeData, sample.prefix(2))

        var sliceReq = URLRequest(url: mediaURL)
        sliceReq.setValue("bytes=100-119", forHTTPHeaderField: "Range")
        let (sliceData, sliceHTTP) = try await JXLMockURLSchemeTask.perform(on: schemeHandler, request: sliceReq)
        XCTAssertEqual(sliceHTTP.statusCode, 206)
        XCTAssertEqual(sliceHTTP.value(forHTTPHeaderField: "Content-Range"), "bytes 100-119/1024")
        XCTAssertEqual(sliceData, Data(sample[100...119]))

        var badRangeReq = URLRequest(url: mediaURL)
        badRangeReq.setValue("bytes=4096-5000", forHTTPHeaderField: "Range")
        let (_, badRangeHTTP) = try await JXLMockURLSchemeTask.perform(on: schemeHandler, request: badRangeReq)
        XCTAssertEqual(badRangeHTTP.statusCode, 416)

        // 2. Real WKWebView loads trim.html + staged vendor/video-trim.mjs, renders credit + resolution bar,
        //    nudges start (+1 s), chooses 480p (854x480), clicks Done, and posts JXLVideoTrimChoice to Swift.
        let tempDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-wk-trim-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempDir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempDir) }
        let mp4URL = tempDir.appendingPathComponent("WebTrim.mp4")
        try await JXLMakerMediaReader.makeSyntheticMP4Video(at: mp4URL, width: 320, height: 240, frameCount: 6, fps: 6)

        let engine = JXLEngine()
        let session = try await engine.prepareVideoTrimSession(
            videoURL: mp4URL,
            mimeType: "video/mp4",
            posterPNGData: nil
        )

        let handler = TrimSheetTestMessageHandler()
        let controller = WKUserContentController()
        controller.add(handler, name: "rapierVideoTrim")
        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.setURLSchemeHandler(session.schemeHandler, forURLScheme: JXLSchemeHandler.urlScheme)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let webView = WKWebView(frame: CGRect(x: 0, y: 0, width: 390, height: 760), configuration: config)
        defer {
            webView.stopLoading()
            webView.configuration.userContentController.removeAllScriptMessageHandlers()
        }
        webView.load(URLRequest(url: session.pageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30))

        func waitForMessage(type: String, timeout: TimeInterval = 15) async throws -> [String: Any] {
            let deadline = Date().addingTimeInterval(timeout)
            while Date() < deadline {
                if let match = handler.messages.first(where: { ($0["type"] as? String) == type }) {
                    return match
                }
                try await Task.sleep(for: .milliseconds(25))
            }
            XCTFail("Timed out waiting for trim message '\(type)'; received: \(handler.messages)")
            return [:]
        }

        _ = try await waitForMessage(type: "ready")
        let payloadObj: [String: Any] = [
            "width": 1920,
            "height": 1080,
            "duration": 10.0,
            "videoUrl": session.videoPath ?? "",
            "mime": "video/mp4",
            "fileName": "WebTrim.mp4",
        ]
        let payloadData = try JSONSerialization.data(withJSONObject: payloadObj)
        let payloadJSON = try XCTUnwrap(String(data: payloadData, encoding: .utf8))
        webView.evaluateJavaScript("window.rapierVideoTrim && window.rapierVideoTrim.open(\(payloadJSON));", completionHandler: nil)

        _ = try await waitForMessage(type: "opened")

        let domCheckRaw = try await webView.evaluateJavaScript("""
        (() => {
          const overlay = document.getElementById('trim-overlay');
          const bar = document.getElementById('resolution-bar');
          const credit = document.querySelector('.video-trim-credit');
          const link = credit ? credit.querySelector('a') : null;
          return JSON.stringify({
            open: Boolean(overlay && overlay.classList.contains('open')),
            hasResolutionBar: Boolean(bar),
            creditText: credit ? credit.textContent : '',
            creditHref: link ? link.getAttribute('href') : ''
          });
        })()
        """) as? String
        let domCheckData = try XCTUnwrap(domCheckRaw?.data(using: .utf8))
        let domCheck = try XCTUnwrap(try JSONSerialization.jsonObject(with: domCheckData) as? [String: Any])
        XCTAssertEqual(domCheck["open"] as? Bool, true)
        XCTAssertEqual(domCheck["hasResolutionBar"] as? Bool, true)
        XCTAssertEqual(domCheck["creditText"] as? String, "powered by shrinker.video")
        XCTAssertEqual(domCheck["creditHref"] as? String, "https://shrinker.video")

        webView.evaluateJavaScript("""
        (() => {
          document.querySelector('[data-nudge="start:1"]').click();
          document.querySelector('[data-resolution="480"]').click();
          document.getElementById('trim-done').click();
        })()
        """, completionHandler: nil)

        let doneMsg = try await waitForMessage(type: "done")
        let choiceDict = try XCTUnwrap(doneMsg["choice"] as? [String: Any])
        let choice = try XCTUnwrap(JXLVideoTrimChoice(dictionary: choiceDict))
        XCTAssertEqual(choice.start, 1.0, accuracy: 0.001)
        XCTAssertEqual(choice.end, 10.0, accuracy: 0.001)
        XCTAssertEqual(choice.resolution, 480)
        XCTAssertEqual(choice.width, 854)
        XCTAssertEqual(choice.height, 480)

        await engine.releaseVideoTrimSession(id: session.id)
        let left = await engine.heldServerPayloadsForTesting
        XCTAssertEqual(left, 0)
    }
}
