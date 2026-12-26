// SPDX-License-Identifier: MIT
import CoreLocation
import Foundation
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

final class JPEGXLProRAWDNGTests: XCTestCase {

    func testDNGWithMoreIFDsOrChunksThanTheBoundsAllowIsRefused() {
        func chain(_ count: Int) -> Data {
            var out = Data([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00])
            for i in 0..<count {
                var ifd = Data()
                ifd.append(contentsOf: [0x01, 0x00, 0xFE, 0x00, 0x04, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
                let next = i + 1 < count ? UInt32(8 + (i + 1) * 18) : 0
                withUnsafeBytes(of: next.littleEndian) { ifd.append(contentsOf: $0) }
                out.append(ifd)
            }
            return out
        }
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: chain(JXLDNGConverter.maxIFDCount + 1))) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
            XCTAssertTrue((error as? JXLError)?.message.contains("maximum IFD count") ?? false)
        }

        let tiles = JXLDNGConverter.maxChunksPerIFD + 1
        let table = 8 + 2 + 2 * 12 + 4
        var tiled = Data([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00, 0x02, 0x00])
        for code in [UInt16(324), UInt16(325)] {
            withUnsafeBytes(of: code.littleEndian) { tiled.append(contentsOf: $0) }
            withUnsafeBytes(of: UInt16(4).littleEndian) { tiled.append(contentsOf: $0) }
            withUnsafeBytes(of: UInt32(tiles).littleEndian) { tiled.append(contentsOf: $0) }
            withUnsafeBytes(of: UInt32(table).littleEndian) { tiled.append(contentsOf: $0) }
        }
        tiled.append(Data(count: 4 + tiles * 4))
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: tiled)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
            XCTAssertTrue((error as? JXLError)?.message.contains("exceeds maximum") ?? false)
        }
    }
    private static func step<T>(_ name: String, _ body: () async throws -> T) async throws -> T {
        do {
            return try await body()
        } catch {
            let kind = String(reflecting: type(of: error))
            XCTFail("step \(name) threw \(kind): \(String(reflecting: error))")
            throw error
        }
    }

    override func tearDown() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        try await super.tearDown()
    }


    func testProRAWSwitchIsOnByDefaultAndGatesWhenToggledOff() async throws {
        XCTAssertTrue(JXLProRAWDNGSwitch.isEnabled, "ProRAW DNG 1.7 switch must default to true")
        XCTAssertTrue(JXLEncodeOptions().effectivePreserveProRAWDNG)

        let (dngBytes, _) = try Self.makeSyntheticAppleProRAWDNG(width: 128, height: 96, tileWidth: 64, tileHeight: 48)
        XCTAssertTrue(JXLSignature.isDNG(dngBytes))
        XCTAssertTrue(JXLDNGConverter.canConvertAsProRAWDNG(data: dngBytes))
        XCTAssertFalse(JXLDNGConverter.isJXLEncodedDNG(dngBytes))

        JXLProRAWDNGSwitch.isEnabled = false
        defer { JXLProRAWDNGSwitch.isEnabled = true }
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: dngBytes))
        XCTAssertFalse(JXLDNGConverter.isJXLEncodedDNG(dngBytes))
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: dngBytes)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_UNSUPPORTED")
        }
    }


    func testLosslessJPEGSOF3RoundTripsPredictors1Through7RestartIntervalsAndSSSS16() throws {
        let w = 32
        let h = 24
        let comps = 3
        var raw12 = [UInt8](repeating: 0, count: w * h * comps * 2)
        for y in 0..<h {
            for x in 0..<w {
                for c in 0..<comps {
                    let v = UInt16(((x * 97 + y * 131 + c * 1021) ^ (x * y)) & 0x0FFF)
                    let off = ((y * w + x) * comps + c) * 2
                    raw12[off] = UInt8(v & 0xFF)
                    raw12[off + 1] = UInt8(v >> 8)
                }
            }
        }
        let srcData12 = Data(raw12)

        for pred in 1...7 {
            let rst = (pred % 2 == 0) ? 16 : 0
            let encoded = try JXLLosslessJPEG.encode(
                sampleBytes: srcData12,
                width: w,
                height: h,
                components: comps,
                precision: 12,
                predictor: pred,
                restartInterval: rst
            )
            let decoded = try JXLLosslessJPEG.decode(encoded, expectedSamples: w * h * comps)
            XCTAssertEqual(decoded.width, w)
            XCTAssertEqual(decoded.height, h)
            XCTAssertEqual(decoded.components, comps)
            XCTAssertEqual(decoded.precision, 12)
            XCTAssertEqual(decoded.predictor, pred)
            XCTAssertEqual(decoded.sampleBytes, srcData12, "SOF3 predictor \(pred) (rst=\(rst)) failed bit-exact round-trip")
        }

        var raw16 = [UInt8](repeating: 0, count: 16 * 16 * 2)
        for i in 0..<(16 * 16) {
            let v: UInt16 = (i % 2 == 0) ? 0 : 32_768
            raw16[i * 2] = UInt8(v & 0xFF)
            raw16[i * 2 + 1] = UInt8(v >> 8)
        }
        let src16 = Data(raw16)
        let enc16 = try JXLLosslessJPEG.encode(sampleBytes: src16, width: 16, height: 16, components: 1, precision: 16, predictor: 1)
        let dec16 = try JXLLosslessJPEG.decode(enc16, expectedSamples: 16 * 16)
        XCTAssertEqual(dec16.sampleBytes, src16)
    }


    func testProRAWDNGLosslessAndLossyConversionPreservesBitExactPixelsEveryTagAndShrinksSize() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        defer { JXLProRAWDNGSwitch.isEnabled = true }
        let engine = JXLEngine()
        let (origDNG, expectedPixels) = try Self.makeSyntheticAppleProRAWDNG(
            width: 320,
            height: 240,
            tileWidth: 160,
            tileHeight: 120
        )

        let beforeInfo = try JXLDNGConverter.inspect(data: origDNG)
        XCTAssertEqual(beforeInfo.dngVersion, [1, 6, 0, 0])
        XCTAssertEqual(beforeInfo.compression, JXLDNGConverter.compressionJPEG)
        XCTAssertEqual(beforeInfo.photometricInterpretation, JXLDNGConverter.photometricLinearRaw)
        XCTAssertEqual(beforeInfo.samplesPerPixel, 3)
        XCTAssertEqual(beforeInfo.bitsPerSample, 12)
        XCTAssertEqual(beforeInfo.tileCount, 4)
        XCTAssertTrue(beforeInfo.hasExif)
        XCTAssertTrue(beforeInfo.hasGPS)
        XCTAssertTrue(beforeInfo.hasMakerNote)
        XCTAssertTrue(beforeInfo.hasXMP)
        XCTAssertTrue(beforeInfo.hasProfileGainTableMap)
        XCTAssertGreaterThan(beforeInfo.opcodeList1Bytes, 0)
        XCTAssertGreaterThan(beforeInfo.opcodeList2Bytes, 0)
        XCTAssertGreaterThan(beforeInfo.opcodeList3Bytes, 0)

        let beforeRaw = try await Self.step("beforeRaw") { try await engine.decodeProRAWDNG(origDNG) }
        XCTAssertEqual(beforeRaw.sampleBytes, expectedPixels)

        let losslessOut = try await Self.step("line 188 losslessOut") { try await engine.encode(
            origDNG,
            options: JXLEncodeOptions(fidelity: .exact, effort: 7, allowWebGPU: false)
        ) }
        XCTAssertTrue(JXLSignature.isDNG(losslessOut.bytes))
        XCTAssertTrue(JXLDNGConverter.isJXLEncodedDNG(losslessOut.bytes))
        XCTAssertLessThan(losslessOut.bytes.count, origDNG.count, "Lossless DNG 1.7 with JPEG XL inside must be smaller than SOF3 ProRAW")

        let afterInfo = try JXLDNGConverter.inspect(data: losslessOut.bytes)
        XCTAssertEqual(afterInfo.dngVersion, [1, 7, 0, 0])
        XCTAssertEqual(afterInfo.dngBackwardVersion, [1, 7, 0, 0])
        XCTAssertEqual(afterInfo.compression, JXLDNGConverter.compressionJPEGXL)
        XCTAssertEqual(afterInfo.jxlDistance, 0.0)
        XCTAssertEqual(afterInfo.jxlEffort, 7)
        XCTAssertEqual(afterInfo.ifds.count, beforeInfo.ifds.count)

        let afterRaw = try await Self.step("afterRaw") { try await engine.decodeProRAWDNG(losslessOut.bytes) }
        XCTAssertEqual(afterRaw.sampleBytes, beforeRaw.sampleBytes, "Decoded raw pixels must match bit-for-bit")
        XCTAssertEqual(afterRaw.computedNewRawImageDigest, beforeRaw.computedNewRawImageDigest)
        XCTAssertEqual(afterRaw.computedRawImageDigest, beforeRaw.computedRawImageDigest)

        let allowedMutatedInIFD0: Set<UInt16> = [
            JXLDNGConverter.tagStripOffsets,
            JXLDNGConverter.tagSubIFDs,
            JXLDNGConverter.tagExifOffset,
            JXLDNGConverter.tagGPSInfo,
            JXLDNGConverter.tagDNGVersion,
            JXLDNGConverter.tagDNGBackwardVersion,
        ]
        let allowedMutatedInRawIFD: Set<UInt16> = [
            JXLDNGConverter.tagCompression,
            JXLDNGConverter.tagTileOffsets,
            JXLDNGConverter.tagTileByteCounts,
            JXLDNGConverter.tagJXLDistance,
            JXLDNGConverter.tagJXLEffort,
        ]
        let allowedMutatedInMaskIFD: Set<UInt16> = [
            JXLDNGConverter.tagStripOffsets,
        ]

        for (origIFD, newIFD) in zip(beforeInfo.ifds, afterInfo.ifds) {
            XCTAssertEqual(origIFD.path, newIFD.path)
            for idx in 1..<newIFD.tags.count {
                XCTAssertLessThan(newIFD.tags[idx - 1].code, newIFD.tags[idx].code)
            }
            let allowed: Set<UInt16>
            if origIFD.path == "IFD0" {
                allowed = allowedMutatedInIFD0
            } else if origIFD.path == beforeInfo.rawIFDPath {
                allowed = allowedMutatedInRawIFD
            } else {
                allowed = allowedMutatedInMaskIFD
            }
            for origTag in origIFD.tags where !allowed.contains(origTag.code) {
                let matching = try XCTUnwrap(
                    newIFD.tags.first(where: { $0.code == origTag.code }),
                    "Missing tag \(origTag.code) in \(newIFD.path)"
                )
                XCTAssertEqual(matching.type, origTag.type, "Type changed for tag \(origTag.code) in \(newIFD.path)")
                XCTAssertEqual(matching.count, origTag.count, "Count changed for tag \(origTag.code) in \(newIFD.path)")
                XCTAssertEqual(matching.valueBytes, origTag.valueBytes, "Bytes changed for tag \(origTag.code) in \(newIFD.path)")
            }
        }

        let asked90 = try await Self.step("asked90") { try await engine.encode(
            origDNG,
            options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 6, allowWebGPU: false)
        ) }
        XCTAssertEqual(asked90.kept, .pixels)
        let asked90Raw = try await Self.step("asked90Raw") { try await engine.decodeProRAWDNG(asked90.bytes) }
        XCTAssertEqual(asked90Raw.sampleBytes, beforeRaw.sampleBytes)
        XCTAssertEqual(asked90Raw.inspection.jxlDistance ?? 0, 0)
    }

    func testProRAWWithoutItsPlaceStaysARaw() async throws {
        let engine = JXLEngine()
        let (dng, _) = try Self.makeSyntheticAppleProRAWDNG(width: 192, height: 144, tileWidth: 96, tileHeight: 72)
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("placed-\(UUID().uuidString).DNG")
        try dng.write(to: url)
        defer { try? FileManager.default.removeItem(at: url) }
        var options = JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 5, allowWebGPU: false, removeLocation: true)
        let made = try await engine.encodeFile(at: url, options: options)
        XCTAssertTrue(JXLDNGConverter.isJXLEncodedDNG(made.bytes))
        XCTAssertTrue(made.locationRemoved)
        XCTAssertTrue(try JXLDNGConverter.inspect(data: dng).hasGPS)
        let after = try JXLDNGConverter.inspect(data: made.bytes)
        XCTAssertFalse(after.hasGPS)
        XCTAssertTrue(after.hasExif && after.hasMakerNote && after.hasXMP && after.hasProfileGainTableMap)
        let before = try await engine.decodeProRAWDNG(dng)
        let raw = try await engine.decodeProRAWDNG(made.bytes)
        XCTAssertEqual(raw.sampleBytes, before.sampleBytes)
        let picture = try await engine.verifyConvertedOutput(sourceURL: url, encodedBytes: made.bytes, options: options)
        XCTAssertEqual(picture, .asAsked)

        options.removeLocation = false
        do {
            _ = try await engine.verifyConvertedOutput(sourceURL: url, encodedBytes: made.bytes, options: options)
            XCTFail("A lost place passed")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_VERIFICATION")
        }
    }


    func testStripBigEndianDeflateAndFloat16RawDNGsRoundTripExact() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        defer { JXLProRAWDNGSwitch.isEnabled = true }
        let engine = JXLEngine()

        let (beDeflateDNG, bePixels) = try Self.makeSimpleRawDNG(
            width: 64,
            height: 48,
            channels: 3,
            bitsPerSample: 16,
            sampleFormat: 1,
            isLittleEndian: false,
            useStrips: true,
            useDeflatePredictor2: true,
            make: "Apple"
        )
        let beEncoded = try await Self.step("line 286 beEncoded") { try await engine.encode(
            beDeflateDNG,
            options: JXLEncodeOptions(fidelity: .exact, effort: 5, allowWebGPU: false)
        ) }
        let beDecoded = try await Self.step("line 290 beDecoded") { try await engine.decodeProRAWDNG(beEncoded.bytes) }
        XCTAssertFalse(beDecoded.inspection.isLittleEndian)
        XCTAssertFalse(beDecoded.inspection.isTiled)
        XCTAssertEqual(beDecoded.sampleBytes, bePixels)

        let (f16DNG, f16Pixels) = try Self.makeSimpleRawDNG(
            width: 48,
            height: 32,
            channels: 3,
            bitsPerSample: 16,
            sampleFormat: 3,
            isLittleEndian: true,
            useStrips: false,
            useDeflatePredictor2: false,
            make: "Apple"
        )
        let f16Encoded = try await Self.step("line 306 f16Encoded") { try await engine.encode(
            f16DNG,
            options: JXLEncodeOptions(fidelity: .exact, effort: 5, allowWebGPU: false)
        ) }
        let f16Decoded = try await Self.step("line 310 f16Decoded") { try await engine.decodeProRAWDNG(f16Encoded.bytes) }
        XCTAssertEqual(f16Decoded.sampleFormat, 3)
        XCTAssertEqual(f16Decoded.sampleBytes, f16Pixels)
    }


    func testQueueKeepsOriginalDNGFilenames() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        defer { JXLProRAWDNGSwitch.isEnabled = true }

        let engine = JXLEngine()
        let (dngBytes, _) = try Self.makeSyntheticAppleProRAWDNG(width: 192, height: 144, tileWidth: 96, tileHeight: 72)

        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-proraw-queue-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let srcFile = tempRoot.appendingPathComponent("IMG_4632.DNG")
        try dngBytes.write(to: srcFile)
        let imported = try JXLFilesService.importSecurityScopedURLs([srcFile])
        XCTAssertEqual(imported.count, 1)
        XCTAssertEqual(imported[0].originalFilename, "IMG_4632.DNG")

        let queueDir = tempRoot.appendingPathComponent("queue")
        let queue = await MainActor.run {
            JXLConversionQueue(engine: engine, storageDirectory: queueDir)
        }
        _ = await MainActor.run {
            queue.enqueueFiles(imported, options: JXLEncodeOptions(fidelity: .exact, effort: 5, allowWebGPU: false), autoStart: true)
        }
        await queue.waitUntilIdle()

        let items = await MainActor.run { queue.items }
        XCTAssertEqual(items.first?.state, .completed)
        let outPath = try XCTUnwrap(items.first?.outputFilePath)
        let outURL = URL(fileURLWithPath: outPath)
        XCTAssertEqual(outURL.lastPathComponent, "IMG_4632.DNG")
        XCTAssertTrue(JXLDNGConverter.isJXLEncodedDNG(try Data(contentsOf: outURL)))
    }

    @MainActor
    func testALargeProRAWIsNeverMadeSmaller() throws {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-large-raw-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        XCTAssertTrue(JXLLargePhotoRule.isLargePhoto(width: 2_600, height: 2_000))
        let (dng, _) = try Self.makeSyntheticAppleProRAWDNG(width: 2_600, height: 2_000, tileWidth: 650, tileHeight: 500)
        XCTAssertTrue(JXLDNGConverter.canConvertAsProRAWDNG(data: dng))
        let url = folder.appendingPathComponent("IMG_4633.DNG")
        try dng.write(to: url)
        XCTAssertNil(JXLLargePhotoRule.inspectLargePhoto(at: url))
        XCTAssertNil(JXLLargePhotoRule.inspectLargePhoto(data: dng))

        let engine = JXLEngine()
        let queue = JXLConversionQueue(engine: engine, storageDirectory: folder.appendingPathComponent("queue"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: nil, autoConverter: nil)
        XCTAssertTrue(vm.downsizeLargeImages)
        let imported = try JXLFilesService.importSecurityScopedURLs([url])
        XCTAssertFalse(vm.submitImportedFiles(imported, autoStart: false), "There is nothing to ask")
        XCTAssertNil(try XCTUnwrap(queue.items.first).options.longerSide)
    }


    @MainActor
    func testOwedRuleNativeDesignAutomaticBestResultProRAWDefaultOnAndFeatureControls() async throws {
        XCTAssertTrue(JXLProRAWDNGSwitch.isEnabled, "ProRAW DNG 1.7 must ship enabled by default")
        XCTAssertTrue(JXLEncodeOptions().effectivePreserveProRAWDNG)

        let engine = JXLEngine()
        let tempRoot = FileManager.default.temporaryDirectory
            .appendingPathComponent("jxl-owed-rule4-\(UUID().uuidString.lowercased())", isDirectory: true)
        try FileManager.default.createDirectory(at: tempRoot, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: tempRoot) }

        let queue = JXLConversionQueue(engine: engine, storageDirectory: tempRoot.appendingPathComponent("queue"))
        let vm = JXLConvertViewModel(engine: engine, queue: queue, userDefaults: nil, autoConverter: nil)

        XCTAssertEqual(vm.mode, .smaller)
        XCTAssertEqual(vm.qualityNumber, 90)
        XCTAssertEqual(vm.effort, 7)
        XCTAssertTrue(vm.downsizeLargeImages)

        let smallerOptions = vm.currentOptions()
        XCTAssertEqual(smallerOptions.fidelity, .lossy(quality: 90))
        XCTAssertEqual(smallerOptions.effort, 7)
        XCTAssertTrue(smallerOptions.compareCarriedJPEG, "Smaller mode must compare against carried lossless JPEG so JPEGs never grow")
        XCTAssertTrue(smallerOptions.gainMapInContainer)
        XCTAssertTrue(smallerOptions.preserveMetadata)
        XCTAssertTrue(smallerOptions.effectivePreserveProRAWDNG)
        XCTAssertTrue(vm.shouldAskLargePhotoPrompt(for: smallerOptions))

        let largeCopy = try XCTUnwrap(
            JXLLargePhotoRule.sheetCopy(for: [JXLLargePhotoCandidate(id: "big-1", width: 2_600, height: 2_000)])
        )
        XCTAssertEqual(largeCopy.recommendedLine, "Recommended size: 2,048 \u{00D7} 1,575 px")

        vm.selectMode(.exact, persist: false)
        let exactOptions = vm.currentOptions()
        XCTAssertEqual(exactOptions.fidelity, .exact)
        XCTAssertEqual(exactOptions.jpegMode, .preserveExactBytes)
        XCTAssertFalse(exactOptions.compareCarriedJPEG)
        XCTAssertTrue(exactOptions.effectivePreserveProRAWDNG)
        vm.selectMode(.smaller, persist: false)

        let (dngBytes, _) = try Self.makeSyntheticAppleProRAWDNG(width: 192, height: 144, tileWidth: 96, tileHeight: 72)
        let dngURL = tempRoot.appendingPathComponent("IMG_4632.DNG")
        try dngBytes.write(to: dngURL)
        let imported = try JXLFilesService.importSecurityScopedURLs([dngURL])
        _ = queue.enqueueFiles(imported, options: vm.currentOptions(), autoStart: true)
        await queue.waitUntilIdle()

        let finished = try XCTUnwrap(queue.items.first)
        XCTAssertEqual(finished.state, .completed)
        XCTAssertEqual(finished.effectiveOutputFilename, "IMG_4632.DNG")
        let outPath = try XCTUnwrap(finished.outputFilePath)
        let outData = try Data(contentsOf: URL(fileURLWithPath: outPath))
        XCTAssertTrue(JXLDNGConverter.isJXLEncodedDNG(outData))
        XCTAssertLessThan(outData.count, dngBytes.count)
        let outInfo = try JXLDNGConverter.inspect(data: outData)
        XCTAssertEqual(outInfo.dngVersion, [1, 7, 0, 0])
        XCTAssertEqual(outInfo.compression, JXLDNGConverter.compressionJPEGXL)

        let nativeScreens: [UIViewController] = [
            UIHostingController(rootView: JXLRootView(convertVM: vm)),
            UIHostingController(rootView: JXLConvertSheet(count: 1, wide: false, convertVM: vm, onConvert: {})),
            UIHostingController(rootView: JXLAnimationMakerScreen(makerVM: JXLAnimationMakerViewModel())),
            UIHostingController(rootView: JXLSceneScreen(sceneVM: JXLSceneViewModel(engine: engine))),
            UIHostingController(rootView: JXLGlitchScreen(glitchVM: JXLGlitchViewModel())),
        ]
        for host in nativeScreens {
            host.view.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
            host.view.setNeedsLayout()
            host.view.layoutIfNeeded()
            XCTAssertGreaterThan(host.view.bounds.width, 0)
        }
    }

    func testOversizedIFDCountAndEntryCountAreRefused() throws {
        var b = LittleEndianTIFFBuilder()
        let pixelChunk = b.writeChunk(Data(repeating: 0, count: 24))
        var nextIFD: UInt32 = 0
        for idx in (0...JXLDNGConverter.maxIFDCount).reversed() {
            var entries: [EndianTIFFBuilder.Entry] = [
                b.u32Entry(254, [idx == 0 ? 0 : 1]),
                b.u32Entry(256, [2]),
                b.u32Entry(257, [2]),
                b.u16Entry(258, [16, 16, 16]),
                b.u16Entry(259, [1]),
                b.u16Entry(262, [34892]),
                b.u32Entry(273, [pixelChunk]),
                b.u16Entry(277, [3]),
                b.u32Entry(278, [2]),
                b.u32Entry(279, [24]),
            ]
            if idx == 0 {
                entries.append(b.asciiEntry(271, "Apple"))
                entries.append(b.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])))
            }
            nextIFD = b.writeIFD(entries: entries, nextIFD: nextIFD)
        }
        let oversizedChainDNG = b.finish(ifd0Offset: nextIFD)
        XCTAssertFalse(JXLDNGConverter.isAppleProRAWDNG(data: oversizedChainDNG))
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: oversizedChainDNG))
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: oversizedChainDNG)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }

        let badEntryCount = JXLDNGConverter.maxIFDEntryCount + 1
        var oversizedDirectory = Data([0x49, 0x49, 0x2A, 0x00, 0x08, 0x00, 0x00, 0x00])
        oversizedDirectory.append(UInt8(badEntryCount & 0xFF))
        oversizedDirectory.append(UInt8((badEntryCount >> 8) & 0xFF))
        oversizedDirectory.append(Data(repeating: 0, count: badEntryCount * 12 + 4))
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: oversizedDirectory)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }
    }

    func testTruncatedChunkExtentAndTruncatedPayloadAreRefused() async throws {
        let unusedDecoder: JXLDNGConverter.RawTileDecoder = { _, _, _, _, _, _ in
            throw JXLError(code: "JXL_DECODE", message: "unused")
        }

        var extentBuilder = LittleEndianTIFFBuilder()
        let tinyOff = extentBuilder.writeChunk(Data([1, 2, 3, 4]))
        let badExtentIFD0 = extentBuilder.writeIFD(entries: [
            extentBuilder.u32Entry(254, [0]),
            extentBuilder.u32Entry(256, [2]),
            extentBuilder.u32Entry(257, [2]),
            extentBuilder.u16Entry(258, [16, 16, 16]),
            extentBuilder.u16Entry(259, [1]),
            extentBuilder.u16Entry(262, [34892]),
            extentBuilder.asciiEntry(271, "Apple"),
            extentBuilder.u32Entry(273, [tinyOff]),
            extentBuilder.u16Entry(277, [3]),
            extentBuilder.u32Entry(278, [2]),
            extentBuilder.u32Entry(279, [4096]),
            extentBuilder.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
        ])
        let outOfBoundsChunkDNG = extentBuilder.finish(ifd0Offset: badExtentIFD0)
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: outOfBoundsChunkDNG)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_INPUT")
        }

        var shortUncompressedBuilder = LittleEndianTIFFBuilder()
        let shortStripOff = shortUncompressedBuilder.writeChunk(Data([1, 2, 3, 4]))
        let shortUncompressedIFD0 = shortUncompressedBuilder.writeIFD(entries: [
            shortUncompressedBuilder.u32Entry(254, [0]),
            shortUncompressedBuilder.u32Entry(256, [2]),
            shortUncompressedBuilder.u32Entry(257, [2]),
            shortUncompressedBuilder.u16Entry(258, [16, 16, 16]),
            shortUncompressedBuilder.u16Entry(259, [1]),
            shortUncompressedBuilder.u16Entry(262, [34892]),
            shortUncompressedBuilder.asciiEntry(271, "Apple"),
            shortUncompressedBuilder.u32Entry(273, [shortStripOff]),
            shortUncompressedBuilder.u16Entry(277, [3]),
            shortUncompressedBuilder.u32Entry(278, [2]),
            shortUncompressedBuilder.u32Entry(279, [4]),
            shortUncompressedBuilder.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
        ])
        let shortUncompressedDNG = shortUncompressedBuilder.finish(ifd0Offset: shortUncompressedIFD0)
        do {
            _ = try await JXLDNGConverter.decodeRawImage(dngData: shortUncompressedDNG, decodeJXLTile: unusedDecoder)
            XCTFail("Expected truncated uncompressed strip refusal")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_INPUT")
        }

        var samples = [UInt8](repeating: 0, count: 32 * 24 * 3 * 2)
        for i in 0..<(32 * 24 * 3) {
            let v = UInt16(((i * 73 + 19) ^ (i >> 2)) & 0x0FFF)
            samples[i * 2] = UInt8(v & 0xFF)
            samples[i * 2 + 1] = UInt8(v >> 8)
        }
        let fullSOF3 = try JXLLosslessJPEG.encode(
            sampleBytes: Data(samples),
            width: 32,
            height: 24,
            components: 3,
            precision: 12,
            predictor: 7
        )
        let truncatedSOF3 = Data(fullSOF3.prefix(max(48, fullSOF3.count / 2)))
        var sof3Builder = LittleEndianTIFFBuilder()
        let sof3Off = sof3Builder.writeChunk(truncatedSOF3)
        let sof3IFD0 = sof3Builder.writeIFD(entries: [
            sof3Builder.u32Entry(254, [0]),
            sof3Builder.u32Entry(256, [32]),
            sof3Builder.u32Entry(257, [24]),
            sof3Builder.u16Entry(258, [12, 12, 12]),
            sof3Builder.u16Entry(259, [7]),
            sof3Builder.u16Entry(262, [34892]),
            sof3Builder.asciiEntry(271, "Apple"),
            sof3Builder.u16Entry(277, [3]),
            sof3Builder.u32Entry(322, [32]),
            sof3Builder.u32Entry(323, [24]),
            sof3Builder.u32Entry(324, [sof3Off]),
            sof3Builder.u32Entry(325, [UInt32(truncatedSOF3.count)]),
            sof3Builder.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
        ])
        let truncatedSOF3DNG = sof3Builder.finish(ifd0Offset: sof3IFD0)
        do {
            _ = try await JXLDNGConverter.decodeRawImage(dngData: truncatedSOF3DNG, decodeJXLTile: unusedDecoder)
            XCTFail("Expected truncated SOF3 tile refusal")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_DECODE")
        }
    }

    func testNonAppleDNGIsNotTreatedAsProRAW() async throws {
        let (appleDNG, _) = try Self.makeSyntheticAppleProRAWDNG(width: 64, height: 48, tileWidth: 32, tileHeight: 24)
        XCTAssertTrue(JXLDNGConverter.isAppleProRAWDNG(data: appleDNG))
        XCTAssertTrue(JXLDNGConverter.canConvertAsProRAWDNG(data: appleDNG))

        var canonBuilder = LittleEndianTIFFBuilder()
        let canonChunk = Data(repeating: 0x10, count: 16 * 12 * 3 * 2)
        let canonOff = canonBuilder.writeChunk(canonChunk)
        let canonIFD0 = canonBuilder.writeIFD(entries: [
            canonBuilder.u32Entry(254, [0]),
            canonBuilder.u32Entry(256, [16]),
            canonBuilder.u32Entry(257, [12]),
            canonBuilder.u16Entry(258, [16, 16, 16]),
            canonBuilder.u16Entry(259, [1]),
            canonBuilder.u16Entry(262, [34892]),
            canonBuilder.asciiEntry(271, "Canon"),
            canonBuilder.asciiEntry(272, "Canon EOS R5"),
            canonBuilder.u32Entry(273, [canonOff]),
            canonBuilder.u16Entry(277, [3]),
            canonBuilder.u32Entry(278, [12]),
            canonBuilder.u32Entry(279, [UInt32(canonChunk.count)]),
            canonBuilder.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
            canonBuilder.asciiEntry(50708, "Canon EOS R5"),
        ])
        let canonDNG = canonBuilder.finish(ifd0Offset: canonIFD0)
        XCTAssertFalse(JXLDNGConverter.isAppleProRAWDNG(data: canonDNG))
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: canonDNG))

        let (unbrandedDNG, _) = try Self.makeSimpleRawDNG(
            width: 16,
            height: 12,
            channels: 3,
            bitsPerSample: 16,
            sampleFormat: 1,
            isLittleEndian: true,
            useStrips: true,
            useDeflatePredictor2: false
        )
        XCTAssertFalse(JXLDNGConverter.isAppleProRAWDNG(data: unbrandedDNG))
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: unbrandedDNG))

        var bayerBuilder = LittleEndianTIFFBuilder()
        let bayerChunk = Data(repeating: 0x20, count: 16 * 12 * 2)
        let bayerOff = bayerBuilder.writeChunk(bayerChunk)
        let bayerIFD0 = bayerBuilder.writeIFD(entries: [
            bayerBuilder.u32Entry(254, [0]),
            bayerBuilder.u32Entry(256, [16]),
            bayerBuilder.u32Entry(257, [12]),
            bayerBuilder.u16Entry(258, [12]),
            bayerBuilder.u16Entry(259, [1]),
            bayerBuilder.u16Entry(262, [32803]),
            bayerBuilder.asciiEntry(271, "Apple"),
            bayerBuilder.asciiEntry(272, "iPhone 16 Pro"),
            bayerBuilder.u32Entry(273, [bayerOff]),
            bayerBuilder.u16Entry(277, [1]),
            bayerBuilder.u32Entry(278, [12]),
            bayerBuilder.u32Entry(279, [UInt32(bayerChunk.count)]),
            bayerBuilder.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
            bayerBuilder.asciiEntry(50708, "Apple iPhone 16 Pro"),
        ])
        let appleBayerDNG = bayerBuilder.finish(ifd0Offset: bayerIFD0)
        XCTAssertFalse(JXLDNGConverter.isAppleProRAWDNG(data: appleBayerDNG))
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: appleBayerDNG))
    }

    func testArchiveWhoseMetadataDiffersFromSourceIsRefused() async throws {
        let engine = JXLEngine()
        let (origDNG, _) = try Self.makeSyntheticAppleProRAWDNG(width: 128, height: 96, tileWidth: 64, tileHeight: 48)
        let lossless = try await engine.encode(
            origDNG,
            options: JXLEncodeOptions(fidelity: .exact, effort: 5, allowWebGPU: false)
        )
        try JXLDNGConverter.verifyLosslessArchiveMetadata(originalData: origDNG, archivedData: lossless.bytes)
        let validCandidate = try await engine.verifyArchiveCandidate(originalData: origDNG, encodedJXL: lossless.bytes)
        XCTAssertTrue(validCandidate)

        let modelBytes = Array("iPhone 16 Pro".utf8)
        let alteredModelBytes = Array("iPhone 15 Pro".utf8)
        var tamperedArchive = lossless.bytes
        let range = try XCTUnwrap(tamperedArchive.range(of: Data(modelBytes)))
        tamperedArchive.replaceSubrange(range, with: alteredModelBytes)

        XCTAssertThrowsError(
            try JXLDNGConverter.verifyLosslessArchiveMetadata(originalData: origDNG, archivedData: tamperedArchive)
        ) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_VERIFICATION")
        }

        do {
            _ = try await engine.verifyArchiveCandidate(originalData: origDNG, encodedJXL: tamperedArchive)
            XCTFail("Expected verifyArchiveCandidate to reject tampered metadata")
        } catch let error as JXLError {
            XCTAssertEqual(error.code, "JXL_VERIFICATION")
        }
    }


    private static func makeSyntheticAppleProRAWDNG(
        width: Int,
        height: Int,
        tileWidth: Int,
        tileHeight: Int
    ) throws -> (dng: Data, activePixels: Data) {
        let channels = 3
        var active = [UInt8](repeating: 0, count: width * height * channels * 2)
        for y in 0..<height {
            for x in 0..<width {
                let baseR = (x * 4095) / max(1, width - 1)
                let baseG = (y * 4095) / max(1, height - 1)
                let baseB = ((x + y) * 4095) / max(1, width + height - 2)
                let ripple = ((x * 7 + y * 13) & 31) - 16
                let r = UInt16(max(0, min(4095, baseR + ripple)))
                let g = UInt16(max(0, min(4095, baseG - ripple / 2)))
                let b = UInt16(max(0, min(4095, baseB + ripple / 3)))
                let off = (y * width + x) * 6
                active[off] = UInt8(r & 0xFF); active[off + 1] = UInt8(r >> 8)
                active[off + 2] = UInt8(g & 0xFF); active[off + 3] = UInt8(g >> 8)
                active[off + 4] = UInt8(b & 0xFF); active[off + 5] = UInt8(b >> 8)
            }
        }
        let activeData = Data(active)

        let tilesAcross = (width + tileWidth - 1) / tileWidth
        let tilesDown = (height + tileHeight - 1) / tileHeight
        var compressedTiles: [Data] = []
        for ty in 0..<tilesDown {
            for tx in 0..<tilesAcross {
                var tileSamples = [UInt8](repeating: 0, count: tileWidth * tileHeight * 6)
                for r in 0..<tileHeight {
                    let sy = min(height - 1, ty * tileHeight + r)
                    for c in 0..<tileWidth {
                        let sx = min(width - 1, tx * tileWidth + c)
                        let sOff = (sy * width + sx) * 6
                        let dOff = (r * tileWidth + c) * 6
                        for k in 0..<6 {
                            tileSamples[dOff + k] = active[sOff + k]
                        }
                    }
                }
                let sof3 = try JXLLosslessJPEG.encode(
                    sampleBytes: Data(tileSamples),
                    width: tileWidth,
                    height: tileHeight,
                    components: 3,
                    precision: 12,
                    predictor: 7
                )
                compressedTiles.append(sof3)
            }
        }

        let previewJPEG = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10] + Array("JFIF\0\u{01}\u{01}\0\0\u{01}\0\u{01}\0\0".utf8) + [0xFF, 0xD9])

        let maskW = max(1, width / 2)
        let maskH = max(1, height / 2)
        let rawMask = Data((0..<(maskW * maskH)).map { UInt8($0 & 0xFF) })
        let compressedMask = try JXLDNGConverter.compressRFC1950Zlib(rawMask)

        let opcode1 = Data([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x04, 0x01, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x04, 0x3F, 0x80, 0x00, 0x00])
        let opcode2 = Data([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x03, 0x01, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x08, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00])
        let opcode3 = Data([0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x09, 0x01, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x0C, 0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x3F, 0x80, 0x00, 0x00])
        let gainTableMap = Data((0..<2048).map { UInt8(($0 * 29 + 7) & 0xFF) })
        let makerNote = Data("Apple iOS\0\u{00}\u{01}MM\u{00}\u{01}\u{00}\u{03}\u{00}\u{03}\u{00}\u{00}\u{00}\u{01}\u{00}\u{08}\u{00}\u{00}\u{00}\u{00}\u{00}\u{00}".utf8)
        let xmpBytes = Data("<?xpacket begin=\"\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?><x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"/></x:xmpmeta><?xpacket end=\"w\"?>".utf8)
        let newDigest = JXLDNGConverter.computeNewRawImageDigest(
            sampleBytes: activeData,
            width: width,
            height: height,
            planes: 3,
            bitsPerSample: 12,
            sampleFormat: 1
        )
        let rawDigest = JXLDNGConverter.computeRawImageDigest(
            sampleBytes: activeData,
            width: width,
            height: height,
            planes: 3,
            bitsPerSample: 12,
            sampleFormat: 1
        )

        var w = LittleEndianTIFFBuilder()

        let exifOffset = w.writeIFD(entries: [
            w.u32Entry(33434, type: 5, rawBytes: w.urational([(1, 120)])),
            w.u32Entry(33437, type: 5, rawBytes: w.urational([(178, 100)])),
            w.u16Entry(34855, [64]),
            w.bytesEntry(36864, type: 7, Data("0232".utf8)),
            w.asciiEntry(36867, "2026:11:29 12:30:00"),
            w.bytesEntry(37500, type: 7, makerNote),
            w.asciiEntry(42035, "Apple"),
            w.asciiEntry(42036, "iPhone 16 Pro back triple camera 6.765mm f/1.78"),
        ])

        let gpsOffset = w.writeIFD(entries: [
            w.bytesEntry(0, type: 1, Data([2, 3, 0, 0])),
            w.asciiEntry(1, "N"),
            w.u32Entry(2, type: 5, rawBytes: w.urational([(35, 1), (40, 1), (3432, 100)])),
            w.asciiEntry(3, "E"),
            w.u32Entry(4, type: 5, rawBytes: w.urational([(139, 1), (39, 1), (108, 100)])),
        ])

        let tileOffsets = compressedTiles.map { w.writeChunk($0) }
        let tileByteCounts = compressedTiles.map { UInt32($0.count) }
        let subIFD0Offset = w.writeIFD(entries: [
            w.u32Entry(254, [0]),
            w.u32Entry(256, [UInt32(width)]),
            w.u32Entry(257, [UInt32(height)]),
            w.u16Entry(258, [12, 12, 12]),
            w.u16Entry(259, [7]),
            w.u16Entry(262, [34892]),
            w.u16Entry(277, [3]),
            w.u16Entry(284, [1]),
            w.u32Entry(322, [UInt32(tileWidth)]),
            w.u32Entry(323, [UInt32(tileHeight)]),
            w.u32Entry(324, tileOffsets),
            w.u32Entry(325, tileByteCounts),
            w.u16Entry(339, [1, 1, 1]),
            w.u16Entry(50713, [1, 1]),
            w.u16Entry(50714, [0, 0, 0]),
            w.u16Entry(50717, [4095, 4095, 4095]),
            w.u32Entry(50718, type: 5, rawBytes: w.urational([(1, 1), (1, 1)])),
            w.u32Entry(50719, [0, 0]),
            w.u32Entry(50720, [UInt32(width), UInt32(height)]),
            w.u32Entry(50829, [0, 0, UInt32(height), UInt32(width)]),
            w.bytesEntry(51008, type: 7, opcode1),
            w.bytesEntry(51009, type: 7, opcode2),
            w.bytesEntry(51022, type: 7, opcode3),
            w.bytesEntry(52525, type: 7, gainTableMap),
        ])

        let maskOffset = w.writeChunk(compressedMask)
        let subIFD1Offset = w.writeIFD(entries: [
            w.u32Entry(254, [0x10004]),
            w.u32Entry(256, [UInt32(maskW)]),
            w.u32Entry(257, [UInt32(maskH)]),
            w.u16Entry(258, [8]),
            w.u16Entry(259, [8]),
            w.u16Entry(262, [52527]),
            w.u32Entry(273, [maskOffset]),
            w.u16Entry(277, [1]),
            w.u32Entry(278, [UInt32(maskH)]),
            w.u32Entry(279, [UInt32(compressedMask.count)]),
            w.asciiEntry(52526, "sky"),
        ])

        let previewOffset = w.writeChunk(previewJPEG)
        let colorMat1 = w.srational([
            (12240, 10000), (-5412, 10000), (-1189, 10000),
            (-3056, 10000), (11423, 10000), (1891, 10000),
            (-421, 10000), (1402, 10000), (6185, 10000),
        ])
        let colorMat2 = w.srational([
            (10412, 10000), (-4128, 10000), (-980, 10000),
            (-2890, 10000), (11105, 10000), (2010, 10000),
            (-310, 10000), (1215, 10000), (5890, 10000),
        ])
        let identMat = w.srational([
            (10000, 10000), (0, 10000), (0, 10000),
            (0, 10000), (10000, 10000), (0, 10000),
            (0, 10000), (0, 10000), (10000, 10000),
        ])

        let ifd0Offset = w.writeIFD(entries: [
            w.u32Entry(254, [1]),
            w.u32Entry(256, [UInt32(width / 2)]),
            w.u32Entry(257, [UInt32(height / 2)]),
            w.u16Entry(258, [8, 8, 8]),
            w.u16Entry(259, [7]),
            w.u16Entry(262, [6]),
            w.asciiEntry(271, "Apple"),
            w.asciiEntry(272, "iPhone 16 Pro"),
            w.u32Entry(273, [previewOffset]),
            w.u16Entry(274, [1]),
            w.u16Entry(277, [3]),
            w.u32Entry(278, [UInt32(height / 2)]),
            w.u32Entry(279, [UInt32(previewJPEG.count)]),
            w.asciiEntry(305, "18.1"),
            w.asciiEntry(306, "2026:11:29 12:30:00"),
            w.u32Entry(330, [subIFD0Offset, subIFD1Offset]),
            w.bytesEntry(700, type: 1, xmpBytes),
            w.u32Entry(34665, [exifOffset]),
            w.u32Entry(34853, [gpsOffset]),
            w.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
            w.bytesEntry(50707, type: 1, Data([1, 4, 0, 0])),
            w.asciiEntry(50708, "Apple iPhone 16 Pro"),
            w.u32Entry(50721, type: 10, count: 9, rawBytes: colorMat1),
            w.u32Entry(50722, type: 10, count: 9, rawBytes: colorMat2),
            w.u32Entry(50723, type: 10, count: 9, rawBytes: identMat),
            w.u32Entry(50724, type: 10, count: 9, rawBytes: identMat),
            w.u32Entry(50727, type: 5, rawBytes: w.urational([(1, 1), (1, 1), (1, 1)])),
            w.u32Entry(50728, type: 5, rawBytes: w.urational([(5120, 10000), (10000, 10000), (6280, 10000)])),
            w.u32Entry(50730, type: 10, count: 1, rawBytes: w.srational([(125, 100)])),
            w.u16Entry(50741, [1]),
            w.u16Entry(50778, [17]),
            w.u16Entry(50779, [21]),
            w.u32Entry(50964, type: 10, count: 9, rawBytes: colorMat1),
            w.u32Entry(50965, type: 10, count: 9, rawBytes: colorMat2),
            w.asciiEntry(50936, "Apple ProRAW"),
            w.u32Entry(50941, [3]),
            w.bytesEntry(50972, type: 1, rawDigest),
            w.bytesEntry(51111, type: 1, newDigest),
        ])

        return (w.finish(ifd0Offset: ifd0Offset), activeData)
    }

    private static func makeSimpleRawDNG(
        width: Int,
        height: Int,
        channels: Int,
        bitsPerSample: Int,
        sampleFormat: UInt16,
        isLittleEndian: Bool,
        useStrips: Bool,
        useDeflatePredictor2: Bool,
        make: String? = nil
    ) throws -> (dng: Data, activePixels: Data) {
        let totalSamples = width * height * channels
        var activeLE = [UInt8](repeating: 0, count: totalSamples * 2)
        for i in 0..<totalSamples {
            let v: UInt16
            if sampleFormat == 3 {
                let exp = UInt16(10 + (i % 6))
                let mant = UInt16((i * 17) & 0x03FF)
                v = (exp << 10) | mant
            } else {
                v = UInt16((i * 257 + 19) & 0xFFFF)
            }
            activeLE[i * 2] = UInt8(v & 0xFF)
            activeLE[i * 2 + 1] = UInt8(v >> 8)
        }
        let activeData = Data(activeLE)

        var storedPayload = [UInt8](repeating: 0, count: totalSamples * 2)
        if useDeflatePredictor2 {
            let rowSamples = width * channels
            for y in 0..<height {
                for s in 0..<rowSamples {
                    let idx = y * rowSamples + s
                    let cur = UInt16(activeLE[idx * 2]) | (UInt16(activeLE[idx * 2 + 1]) << 8)
                    let prev: UInt16 = s >= channels
                        ? (UInt16(activeLE[(idx - channels) * 2]) | (UInt16(activeLE[(idx - channels) * 2 + 1]) << 8))
                        : 0
                    let delta = cur &- prev
                    if isLittleEndian {
                        storedPayload[idx * 2] = UInt8(delta & 0xFF)
                        storedPayload[idx * 2 + 1] = UInt8(delta >> 8)
                    } else {
                        storedPayload[idx * 2] = UInt8(delta >> 8)
                        storedPayload[idx * 2 + 1] = UInt8(delta & 0xFF)
                    }
                }
            }
        } else {
            for i in 0..<totalSamples {
                if isLittleEndian {
                    storedPayload[i * 2] = activeLE[i * 2]
                    storedPayload[i * 2 + 1] = activeLE[i * 2 + 1]
                } else {
                    storedPayload[i * 2] = activeLE[i * 2 + 1]
                    storedPayload[i * 2 + 1] = activeLE[i * 2]
                }
            }
        }

        let chunkData = useDeflatePredictor2
            ? try JXLDNGConverter.compressRFC1950Zlib(Data(storedPayload))
            : Data(storedPayload)

        var b = EndianTIFFBuilder(isLittleEndian: isLittleEndian)
        let chunkOff = b.writeChunk(chunkData)
        var entries: [EndianTIFFBuilder.Entry] = [
            b.u32Entry(254, [0]),
            b.u32Entry(256, [UInt32(width)]),
            b.u32Entry(257, [UInt32(height)]),
            b.u16Entry(258, [UInt16](repeating: UInt16(bitsPerSample), count: channels)),
            b.u16Entry(259, [useDeflatePredictor2 ? 8 : 1]),
            b.u16Entry(262, [34892]),
            b.u16Entry(277, [UInt16(channels)]),
            b.u16Entry(284, [1]),
            b.u16Entry(339, [UInt16](repeating: sampleFormat, count: channels)),
            b.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])),
            b.bytesEntry(50707, type: 1, Data([1, 4, 0, 0])),
        ]
        if let make { entries.append(b.asciiEntry(271, make)) }
        if useDeflatePredictor2 {
            entries.append(b.u16Entry(317, [2]))
        }
        if useStrips {
            entries.append(b.u32Entry(273, [chunkOff]))
            entries.append(b.u32Entry(278, [UInt32(height)]))
            entries.append(b.u32Entry(279, [UInt32(chunkData.count)]))
        } else {
            entries.append(b.u32Entry(322, [UInt32(width)]))
            entries.append(b.u32Entry(323, [UInt32(height)]))
            entries.append(b.u32Entry(324, [chunkOff]))
            entries.append(b.u32Entry(325, [UInt32(chunkData.count)]))
        }
        let ifd0 = b.writeIFD(entries: entries)
        return (b.finish(ifd0Offset: ifd0), activeData)
    }
}


private typealias LittleEndianTIFFBuilder = EndianTIFFBuilder

private struct EndianTIFFBuilder {
    struct Entry {
        let code: UInt16
        let type: UInt16
        let count: UInt32
        let bytes: Data
    }

    let isLittleEndian: Bool
    private var buf: Data

    init(isLittleEndian: Bool = true) {
        self.isLittleEndian = isLittleEndian
        self.buf = Data(repeating: 0, count: 8)
    }

    mutating func writeChunk(_ data: Data) -> UInt32 {
        if (buf.count & 1) != 0 { buf.append(0) }
        let off = UInt32(buf.count)
        buf.append(data)
        return off
    }

    mutating func writeIFD(entries: [Entry], nextIFD: UInt32 = 0) -> UInt32 {
        let sorted = entries.sorted { $0.code < $1.code }
        if (buf.count & 1) != 0 { buf.append(0) }
        let start = UInt32(buf.count)
        appendU16(UInt16(sorted.count))
        var extCursor = Int(start) + 2 + sorted.count * 12 + 4
        for e in sorted {
            appendU16(e.code)
            appendU16(e.type)
            appendU32(e.count)
            if e.bytes.count <= 4 {
                buf.append(e.bytes)
                if e.bytes.count < 4 {
                    buf.append(contentsOf: repeatElement(UInt8(0), count: 4 - e.bytes.count))
                }
            } else {
                appendU32(UInt32(extCursor))
                extCursor += (e.bytes.count + 1) & ~1
            }
        }
        appendU32(nextIFD)
        for e in sorted where e.bytes.count > 4 {
            buf.append(e.bytes)
            if (e.bytes.count & 1) != 0 { buf.append(0) }
        }
        return start
    }

    mutating func finish(ifd0Offset: UInt32) -> Data {
        var out = buf
        if isLittleEndian {
            out[0] = 0x49; out[1] = 0x49; out[2] = 0x2A; out[3] = 0x00
            out[4] = UInt8(ifd0Offset & 0xFF)
            out[5] = UInt8((ifd0Offset >> 8) & 0xFF)
            out[6] = UInt8((ifd0Offset >> 16) & 0xFF)
            out[7] = UInt8((ifd0Offset >> 24) & 0xFF)
        } else {
            out[0] = 0x4D; out[1] = 0x4D; out[2] = 0x00; out[3] = 0x2A
            out[4] = UInt8((ifd0Offset >> 24) & 0xFF)
            out[5] = UInt8((ifd0Offset >> 16) & 0xFF)
            out[6] = UInt8((ifd0Offset >> 8) & 0xFF)
            out[7] = UInt8(ifd0Offset & 0xFF)
        }
        return out
    }

    func u16Entry(_ code: UInt16, _ vals: [UInt16]) -> Entry {
        var d = Data(capacity: vals.count * 2)
        for v in vals {
            if isLittleEndian {
                d.append(UInt8(v & 0xFF)); d.append(UInt8(v >> 8))
            } else {
                d.append(UInt8(v >> 8)); d.append(UInt8(v & 0xFF))
            }
        }
        return Entry(code: code, type: 3, count: UInt32(vals.count), bytes: d)
    }

    func u32Entry(_ code: UInt16, _ vals: [UInt32]) -> Entry {
        var d = Data(capacity: vals.count * 4)
        for v in vals {
            d.append(packU32(v))
        }
        return Entry(code: code, type: 4, count: UInt32(vals.count), bytes: d)
    }

    func u32Entry(_ code: UInt16, type: UInt16, count: UInt32? = nil, rawBytes: Data) -> Entry {
        let resolvedCount = count ?? UInt32(rawBytes.count / 8)
        return Entry(code: code, type: type, count: resolvedCount, bytes: rawBytes)
    }

    func bytesEntry(_ code: UInt16, type: UInt16, _ data: Data) -> Entry {
        Entry(code: code, type: type, count: UInt32(data.count), bytes: data)
    }

    func asciiEntry(_ code: UInt16, _ text: String) -> Entry {
        var d = Data(text.utf8)
        d.append(0)
        return Entry(code: code, type: 2, count: UInt32(d.count), bytes: d)
    }

    func urational(_ pairs: [(UInt32, UInt32)]) -> Data {
        var d = Data(capacity: pairs.count * 8)
        for (n, den) in pairs {
            d.append(packU32(n))
            d.append(packU32(den))
        }
        return d
    }

    func srational(_ pairs: [(Int32, Int32)]) -> Data {
        var d = Data(capacity: pairs.count * 8)
        for (n, den) in pairs {
            d.append(packU32(UInt32(bitPattern: n)))
            d.append(packU32(UInt32(bitPattern: den)))
        }
        return d
    }

    private func packU32(_ v: UInt32) -> Data {
        if isLittleEndian {
            return Data([UInt8(v & 0xFF), UInt8((v >> 8) & 0xFF), UInt8((v >> 16) & 0xFF), UInt8((v >> 24) & 0xFF)])
        } else {
            return Data([UInt8((v >> 24) & 0xFF), UInt8((v >> 16) & 0xFF), UInt8((v >> 8) & 0xFF), UInt8(v & 0xFF)])
        }
    }

    private mutating func appendU16(_ v: UInt16) {
        if isLittleEndian {
            buf.append(UInt8(v & 0xFF)); buf.append(UInt8(v >> 8))
        } else {
            buf.append(UInt8(v >> 8)); buf.append(UInt8(v & 0xFF))
        }
    }

    private mutating func appendU32(_ v: UInt32) {
        buf.append(packU32(v))
    }
}
