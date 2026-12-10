// SPDX-License-Identifier: MIT
// Unit and integration tests for ProRAW DNG 1.7 JPEG XL (`Compression = 52546`) inside `app.jpegxl`:
// - Verifies `JXLProRAWDNGSwitch.isEnabled` defaults to `false` (no visible UI/default/archive change).
// - Verifies ITU-T T.81 `SOF3` (`0xFFC3`) Lossless JPEG round-trip across predictors 1...7, 12/16-bit, `SSSS == 16`, and `DRI`.
// - Verifies full multi-tile 12-bit 3-channel Apple ProRAW DNG -> DNG 1.7 JPEG XL conversion via `rapier-jxl`:
//   smaller file size, bit-for-bit identical raw pixels, matching `NewRawImageDigest` (51111), and tag-by-tag
//   preservation across IFD0 preview, SubIFD0 LinearRaw, SubIFD1 semantic mask, Exif/MakerNote, GPS, XMP,
//   `ProfileGainTableMap` (52525), and `OpcodeList1/2/3` (51008, 51009, 51022).
// - Verifies lossy DNG 1.7 (`JXLDistance > 0`), strip/big-endian/Deflate/float16 DNGs, original `.DNG` filename
//   preservation in `JXLConversionQueue` / `JXLFilesService`, and zero-loss `JXLArchiver` custody checks.
import CoreLocation
import Foundation
import UniformTypeIdentifiers
import XCTest
@testable import JPEGXL

private actor MockProRAWPhotoLibrary: JXLPhotoLibraryBackend {
    var originals: [String: JXLArchiveCandidateRecord] = [:]
    var savedAssets: [String: (data: Data, filename: String, metadata: JXLAssetMetadata)] = [:]
    var deletedOriginalIDs: [String] = []
    var corruptReadBackForOriginalID: Set<String> = []

    func seed(_ record: JXLArchiveCandidateRecord) {
        originals[record.localIdentifier] = record
    }

    func setCorruptReadBack(for originalID: String) {
        corruptReadBackForOriginalID.insert(originalID)
    }

    func loadCandidate(localIdentifier: String) async throws -> JXLArchiveCandidateRecord {
        guard let record = originals[localIdentifier] else {
            throw JXLError(code: "JXL_INPUT", message: "Missing mock asset \(localIdentifier)")
        }
        return record
    }

    func saveNewJPEGXLAsset(fileURL: URL, preferredFilename: String, metadata: JXLAssetMetadata) async throws -> String {
        let newID = "dng-asset-\(UUID().uuidString.lowercased())"
        var stored = try Data(contentsOf: fileURL)
        if let origID = metadata.localIdentifier, corruptReadBackForOriginalID.contains(origID), !stored.isEmpty {
            stored[stored.count - 1] ^= 0xFF
        }
        savedAssets[newID] = (stored, preferredFilename, metadata)
        return newID
    }

    func readStoredAssetBytes(localIdentifier: String) async throws -> Data {
        guard let saved = savedAssets[localIdentifier] else {
            throw JXLError(code: "JXL_IO", message: "Missing saved mock asset \(localIdentifier)")
        }
        return saved.data
    }

    func moveOriginalsToRecentlyDeleted(localIdentifiers: [String]) async throws {
        deletedOriginalIDs.append(contentsOf: localIdentifiers)
        for id in localIdentifiers {
            originals.removeValue(forKey: id)
        }
    }
}

final class JPEGXLProRAWDNGTests: XCTestCase {
    /// Names the step and the thrown error's type, so a failure says which call threw and what threw it.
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
        JXLProRAWDNGSwitch.isEnabled = false
        try await super.tearDown()
    }

    // MARK: - Default Switch Off Invariants

    func testProRAWSwitchIsOffByDefaultAndLeavesExistingBehaviorUnchanged() async throws {
        XCTAssertFalse(JXLProRAWDNGSwitch.isEnabled, "ProRAW DNG 1.7 switch must default to false")
        XCTAssertFalse(JXLEncodeOptions().effectivePreserveProRAWDNG)

        let (dngBytes, _) = try Self.makeSyntheticAppleProRAWDNG(width: 128, height: 96, tileWidth: 64, tileHeight: 48)
        XCTAssertTrue(JXLSignature.isDNG(dngBytes))
        // Switch off: no path reaches the DNG parser.
        XCTAssertFalse(JXLDNGConverter.canConvertAsProRAWDNG(data: dngBytes))
        XCTAssertFalse(JXLDNGConverter.isJXLEncodedDNG(dngBytes))
        XCTAssertThrowsError(try JXLDNGConverter.inspect(data: dngBytes)) { error in
            XCTAssertEqual((error as? JXLError)?.code, "JXL_UNSUPPORTED")
        }
        JXLProRAWDNGSwitch.isEnabled = true
        XCTAssertTrue(JXLDNGConverter.canConvertAsProRAWDNG(data: dngBytes))
        XCTAssertFalse(JXLDNGConverter.isJXLEncodedDNG(dngBytes))
        JXLProRAWDNGSwitch.isEnabled = false

        let mockLib = MockProRAWPhotoLibrary()
        await mockLib.seed(JXLArchiveCandidateRecord(
            localIdentifier: "proraw-off-1",
            originalData: dngBytes,
            metadata: JXLAssetMetadata(
                localIdentifier: "proraw-off-1",
                originalFilename: "IMG_4632.DNG",
                uniformTypeIdentifier: JXLUTType.dng.identifier
            )
        ))

        let archiver = JXLArchiver(
            engine: JXLEngine(),
            photoBackend: mockLib,
            requireNativeImageIODecode: false
        )
        let report = try await archiver.archiveAssets(localIdentifiers: ["proraw-off-1"], allowLargerFiles: true)
        XCTAssertEqual(report.movedToRecentlyDeletedCount, 0)
        XCTAssertEqual(report.keptOriginalsCount, 1)
        XCTAssertEqual(report.items.first?.status, .skippedOriginalKeptNotJPEG)
        let deleted = await mockLib.deletedOriginalIDs
        XCTAssertTrue(deleted.isEmpty)
    }

    // MARK: - ITU-T T.81 SOF3 Lossless JPEG All Predictors & Edge Cases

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

        // Exercise SSSS == 16 (-32768 modular jump on 16-bit precision)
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

    // MARK: - Full Apple ProRAW DNG 1.7 JPEG XL Lossless & Lossy Round-Trip

    func testProRAWDNGLosslessAndLossyConversionPreservesBitExactPixelsEveryTagAndShrinksSize() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        defer { JXLProRAWDNGSwitch.isEnabled = false }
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

        let beforeRaw = try await Self.step("line 184 beforeRaw") { try await engine.decodeProRAWDNG(origDNG) }
        XCTAssertEqual(beforeRaw.sampleBytes, expectedPixels)

        // 1. Lossless DNG 1.7 JPEG XL (`fidelity: .exact`, `effort: 7`)
        let losslessOut = try await Self.step("line 188 losslessOut") { try await engine.encodeProRAWDNG(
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

        let afterRaw = try await Self.step("line 204 afterRaw") { try await engine.decodeProRAWDNG(losslessOut.bytes) }
        XCTAssertEqual(afterRaw.sampleBytes, beforeRaw.sampleBytes, "Decoded raw pixels must match bit-for-bit")
        XCTAssertEqual(afterRaw.computedNewRawImageDigest, beforeRaw.computedNewRawImageDigest)
        XCTAssertEqual(afterRaw.computedRawImageDigest, beforeRaw.computedRawImageDigest)

        // Verify every untouched tag across all IFDs (IFD0, SubIFD0, SubIFD1, Exif, GPS) matches byte-for-byte.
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
            // Verify strictly ascending tag order required by TIFF 6.0 / dng_validate.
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

        // 2. Visually lossless (`quality: 90`, `effort: 7`) DNG 1.7
        let lossyOut = try await Self.step("line 255 lossyOut") { try await engine.encodeProRAWDNG(
            origDNG,
            options: JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 6, allowWebGPU: false)
        ) }
        XCTAssertTrue(JXLDNGConverter.isJXLEncodedDNG(lossyOut.bytes))
        XCTAssertLessThan(lossyOut.bytes.count, losslessOut.bytes.count)
        let lossyDecoded = try await Self.step("line 261 lossyDecoded") { try await engine.decodeProRAWDNG(lossyOut.bytes) }
        XCTAssertGreaterThan(lossyDecoded.inspection.jxlDistance ?? 0, 0)
        let storedLossyDigest = lossyDecoded.inspection.ifds
            .first(where: { $0.path == "IFD0" })?
            .tags.first(where: { $0.code == JXLDNGConverter.tagNewRawImageDigest })?
            .valueBytes
        XCTAssertEqual(storedLossyDigest, lossyDecoded.computedNewRawImageDigest, "Lossy DNG 1.7 must update NewRawImageDigest to match decoded Stage-1 raw pixels")
    }

    // MARK: - Strip Layout, Big-Endian MM, Deflate Predictor 2 & Float16 HDR Raw DNGs

    func testStripBigEndianDeflateAndFloat16RawDNGsRoundTripExact() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        defer { JXLProRAWDNGSwitch.isEnabled = false }
        let engine = JXLEngine()

        // 1. Big-endian (`MM`) Deflate (`Compression = 8`, `Predictor = 2`) strip-based 16-bit DNG
        let (beDeflateDNG, bePixels) = try Self.makeSimpleRawDNG(
            width: 64,
            height: 48,
            channels: 3,
            bitsPerSample: 16,
            sampleFormat: 1,
            isLittleEndian: false,
            useStrips: true,
            useDeflatePredictor2: true
        )
        let beEncoded = try await Self.step("line 286 beEncoded") { try await engine.encodeProRAWDNG(
            beDeflateDNG,
            options: JXLEncodeOptions(fidelity: .exact, effort: 5, allowWebGPU: false)
        ) }
        let beDecoded = try await Self.step("line 290 beDecoded") { try await engine.decodeProRAWDNG(beEncoded.bytes) }
        XCTAssertFalse(beDecoded.inspection.isLittleEndian)
        XCTAssertFalse(beDecoded.inspection.isTiled)
        XCTAssertEqual(beDecoded.sampleBytes, bePixels)

        // 2. Little-endian 16-bit IEEE half-float (`SampleFormat = 3`) HDR LinearRaw DNG
        let (f16DNG, f16Pixels) = try Self.makeSimpleRawDNG(
            width: 48,
            height: 32,
            channels: 3,
            bitsPerSample: 16,
            sampleFormat: 3,
            isLittleEndian: true,
            useStrips: false,
            useDeflatePredictor2: false
        )
        let f16Encoded = try await Self.step("line 306 f16Encoded") { try await engine.encodeProRAWDNG(
            f16DNG,
            options: JXLEncodeOptions(fidelity: .exact, effort: 5, allowWebGPU: false)
        ) }
        let f16Decoded = try await Self.step("line 310 f16Decoded") { try await engine.decodeProRAWDNG(f16Encoded.bytes) }
        XCTAssertEqual(f16Decoded.sampleFormat, 3)
        XCTAssertEqual(f16Decoded.sampleBytes, f16Pixels)
    }

    // MARK: - Queue, Original Filename Preservation & Archiver Custody When Switch Enabled

    func testQueueAndArchiverKeepOriginalDNGFilenamesAndEnforceCustodyWhenSwitchEnabled() async throws {
        JXLProRAWDNGSwitch.isEnabled = true
        defer { JXLProRAWDNGSwitch.isEnabled = false }

        let engine = JXLEngine()
        let (dngBytes, _) = try Self.makeSyntheticAppleProRAWDNG(width: 192, height: 144, tileWidth: 96, tileHeight: 72)

        // 1. Queue + FilesService preserves exact `IMG_4632.DNG` filename (never a UUID or `.jxl`).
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

        // 2. Archiver verifies bit-for-bit raw pixels + stored PhotoKit read-back before Recently Deleted,
        //    and refuses deletion if PhotoKit read-back is corrupted.
        let mockLib = MockProRAWPhotoLibrary()
        let captureDate = Date(timeIntervalSince1970: 1_732_880_000)
        let captureLoc = CLLocation(latitude: 35.6762, longitude: 139.6503)

        await mockLib.seed(JXLArchiveCandidateRecord(
            localIdentifier: "proraw-ok",
            originalData: dngBytes,
            metadata: JXLAssetMetadata(
                localIdentifier: "proraw-ok",
                originalFilename: "IMG_4632.DNG",
                uniformTypeIdentifier: JXLUTType.dng.identifier,
                creationDate: captureDate,
                location: captureLoc,
                isFavorite: true,
                albumLocalIdentifiers: ["album-pro"]
            )
        ))
        await mockLib.seed(JXLArchiveCandidateRecord(
            localIdentifier: "proraw-corrupt",
            originalData: dngBytes,
            metadata: JXLAssetMetadata(
                localIdentifier: "proraw-corrupt",
                originalFilename: "IMG_4633.DNG",
                uniformTypeIdentifier: JXLUTType.dng.identifier,
                creationDate: captureDate
            )
        ))
        await mockLib.setCorruptReadBack(for: "proraw-corrupt")

        let archiver = JXLArchiver(
            engine: engine,
            photoBackend: mockLib,
            requireNativeImageIODecode: false
        )
        let report = try await archiver.archiveAssets(
            localIdentifiers: ["proraw-ok", "proraw-corrupt"],
            nonJPEGEffort: 5,
            allowLargerFiles: false
        )
        print("PRORAW-ARCHIVE-REPORT", String(reflecting: report.items))
        XCTAssertEqual(report.movedToRecentlyDeletedCount, 1)
        XCTAssertEqual(report.keptOriginalsCount, 1)

        let deletedIDs = await mockLib.deletedOriginalIDs
        XCTAssertEqual(deletedIDs, ["proraw-ok"])
        let remainingOriginals = await mockLib.originals
        XCTAssertNotNil(remainingOriginals["proraw-corrupt"], "Corrupted DNG read-back must keep original untouched")

        let savedEntries = await mockLib.savedAssets
        let verifiedSaved = try XCTUnwrap(savedEntries.values.first(where: { $0.metadata.localIdentifier == "proraw-ok" }))
        XCTAssertEqual(verifiedSaved.filename, "IMG_4632.DNG")
        XCTAssertTrue(JXLDNGConverter.isJXLEncodedDNG(verifiedSaved.data))
    }

    // MARK: - Synthetic Apple ProRAW DNG 1.6 Builder (SOF3 Tiles + Preview + Mask + Opcodes + GainMap)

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

        // Synthetic preview JPEG in IFD0 (`NewSubfileType = 1`)
        let previewJPEG = Data([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10] + Array("JFIF\0\u{01}\u{01}\0\0\u{01}\0\u{01}\0\0".utf8) + [0xFF, 0xD9])

        // Synthetic semantic mask in SubIFD1 (`NewSubfileType = 0x10004`, `PhotometricInterpretation = 52527`, Deflate)
        let maskW = max(1, width / 2)
        let maskH = max(1, height / 2)
        let rawMask = Data((0..<(maskW * maskH)).map { UInt8($0 & 0xFF) })
        let compressedMask = try JXLDNGConverter.compressRFC1950Zlib(rawMask)

        // Realistic big-endian DNG OpcodeList1/2/3 payloads & ProfileGainTableMap (52525)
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

        // Exif IFD
        let exifOffset = w.writeIFD(entries: [
            w.u32Entry(33434, type: 5, rawBytes: w.urational([(1, 120)])), // ExposureTime
            w.u32Entry(33437, type: 5, rawBytes: w.urational([(178, 100)])), // FNumber
            w.u16Entry(34855, [64]), // ISOSpeedRatings
            w.bytesEntry(36864, type: 7, Data("0232".utf8)), // ExifVersion
            w.asciiEntry(36867, "2026:11:29 12:30:00"), // DateTimeOriginal
            w.bytesEntry(37500, type: 7, makerNote), // MakerNote
            w.asciiEntry(42035, "Apple"), // LensMake
            w.asciiEntry(42036, "iPhone 16 Pro back triple camera 6.765mm f/1.78"), // LensModel
        ])

        // GPS IFD
        let gpsOffset = w.writeIFD(entries: [
            w.bytesEntry(0, type: 1, Data([2, 3, 0, 0])),
            w.asciiEntry(1, "N"),
            w.u32Entry(2, type: 5, rawBytes: w.urational([(35, 1), (40, 1), (3432, 100)])),
            w.asciiEntry(3, "E"),
            w.u32Entry(4, type: 5, rawBytes: w.urational([(139, 1), (39, 1), (108, 100)])),
        ])

        // Write SubIFD0 tiles
        let tileOffsets = compressedTiles.map { w.writeChunk($0) }
        let tileByteCounts = compressedTiles.map { UInt32($0.count) }
        let subIFD0Offset = w.writeIFD(entries: [
            w.u32Entry(254, [0]), // NewSubfileType = Main Raw
            w.u32Entry(256, [UInt32(width)]),
            w.u32Entry(257, [UInt32(height)]),
            w.u16Entry(258, [12, 12, 12]),
            w.u16Entry(259, [7]), // Compression = Lossless JPEG
            w.u16Entry(262, [34892]), // LinearRaw
            w.u16Entry(277, [3]), // SamplesPerPixel
            w.u16Entry(284, [1]), // PlanarConfiguration
            w.u32Entry(322, [UInt32(tileWidth)]),
            w.u32Entry(323, [UInt32(tileHeight)]),
            w.u32Entry(324, tileOffsets),
            w.u32Entry(325, tileByteCounts),
            w.u16Entry(339, [1, 1, 1]), // SampleFormat = uint
            w.u16Entry(50713, [1, 1]), // BlackLevelRepeatDim
            w.u16Entry(50714, [0, 0, 0]), // BlackLevel
            w.u16Entry(50717, [4095, 4095, 4095]), // WhiteLevel
            w.u32Entry(50718, type: 5, rawBytes: w.urational([(1, 1), (1, 1)])), // DefaultScale
            w.u32Entry(50719, [0, 0]), // DefaultCropOrigin
            w.u32Entry(50720, [UInt32(width), UInt32(height)]), // DefaultCropSize
            w.u32Entry(50829, [0, 0, UInt32(height), UInt32(width)]), // ActiveArea
            w.bytesEntry(51008, type: 7, opcode1), // OpcodeList1
            w.bytesEntry(51009, type: 7, opcode2), // OpcodeList2
            w.bytesEntry(51022, type: 7, opcode3), // OpcodeList3
            w.bytesEntry(52525, type: 7, gainTableMap), // ProfileGainTableMap
        ])

        // Write SubIFD1 semantic mask
        let maskOffset = w.writeChunk(compressedMask)
        let subIFD1Offset = w.writeIFD(entries: [
            w.u32Entry(254, [0x10004]),
            w.u32Entry(256, [UInt32(maskW)]),
            w.u32Entry(257, [UInt32(maskH)]),
            w.u16Entry(258, [8]),
            w.u16Entry(259, [8]), // Deflate
            w.u16Entry(262, [52527]), // PhotometricMask
            w.u32Entry(273, [maskOffset]),
            w.u16Entry(277, [1]),
            w.u32Entry(278, [UInt32(maskH)]),
            w.u32Entry(279, [UInt32(compressedMask.count)]),
            w.asciiEntry(52526, "sky"), // SemanticName
        ])

        // Write IFD0 preview + DNG root metadata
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
            w.u32Entry(254, [1]), // Preview image
            w.u32Entry(256, [UInt32(width / 2)]),
            w.u32Entry(257, [UInt32(height / 2)]),
            w.u16Entry(258, [8, 8, 8]),
            w.u16Entry(259, [7]), // JPEG preview
            w.u16Entry(262, [6]), // YCbCr
            w.asciiEntry(271, "Apple"),
            w.asciiEntry(272, "iPhone 16 Pro"),
            w.u32Entry(273, [previewOffset]),
            w.u16Entry(274, [1]), // Orientation
            w.u16Entry(277, [3]),
            w.u32Entry(278, [UInt32(height / 2)]),
            w.u32Entry(279, [UInt32(previewJPEG.count)]),
            w.asciiEntry(305, "18.1"),
            w.asciiEntry(306, "2026:11:29 12:30:00"),
            w.u32Entry(330, [subIFD0Offset, subIFD1Offset]), // SubIFDs
            w.bytesEntry(700, type: 1, xmpBytes), // XMP
            w.u32Entry(34665, [exifOffset]), // ExifOffset
            w.u32Entry(34853, [gpsOffset]), // GPSInfo
            w.bytesEntry(50706, type: 1, Data([1, 6, 0, 0])), // DNGVersion
            w.bytesEntry(50707, type: 1, Data([1, 4, 0, 0])), // DNGBackwardVersion
            w.asciiEntry(50708, "Apple iPhone 16 Pro"), // UniqueCameraModel
            w.u32Entry(50721, type: 10, count: 9, rawBytes: colorMat1), // ColorMatrix1
            w.u32Entry(50722, type: 10, count: 9, rawBytes: colorMat2), // ColorMatrix2
            w.u32Entry(50723, type: 10, count: 9, rawBytes: identMat), // CameraCalibration1
            w.u32Entry(50724, type: 10, count: 9, rawBytes: identMat), // CameraCalibration2
            w.u32Entry(50727, type: 5, rawBytes: w.urational([(1, 1), (1, 1), (1, 1)])), // AnalogBalance
            w.u32Entry(50728, type: 5, rawBytes: w.urational([(5120, 10000), (10000, 10000), (6280, 10000)])), // AsShotNeutral
            w.u32Entry(50730, type: 10, count: 1, rawBytes: w.srational([(125, 100)])), // BaselineExposure
            w.u16Entry(50741, [1]), // MakerNoteSafety
            w.u16Entry(50778, [17]), // CalibrationIlluminant1
            w.u16Entry(50779, [21]), // CalibrationIlluminant2
            w.u32Entry(50964, type: 10, count: 9, rawBytes: colorMat1), // ForwardMatrix1
            w.u32Entry(50965, type: 10, count: 9, rawBytes: colorMat2), // ForwardMatrix2
            w.asciiEntry(50936, "Apple ProRAW"), // ProfileName
            w.u32Entry(50941, [3]), // ProfileEmbedPolicy
            w.bytesEntry(50972, type: 1, rawDigest), // RawImageDigest
            w.bytesEntry(51111, type: 1, newDigest), // NewRawImageDigest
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
        useDeflatePredictor2: Bool
    ) throws -> (dng: Data, activePixels: Data) {
        let totalSamples = width * height * channels
        var activeLE = [UInt8](repeating: 0, count: totalSamples * 2)
        for i in 0..<totalSamples {
            let v: UInt16
            if sampleFormat == 3 {
                // Finite positive IEEE binary16 values around 0.0...1.5 (`exp = 10...15`)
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

// MARK: - Compact TIFF Test Builders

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
