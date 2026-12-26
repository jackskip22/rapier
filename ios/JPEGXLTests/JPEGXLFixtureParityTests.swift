// SPDX-License-Identifier: MIT
import Foundation
import XCTest
@testable import JPEGXL

final class JPEGXLFixtureParityTests: XCTestCase {
    private struct ExpectedVectors: Decodable {
        struct CaseSpec: Decodable {
            let op: String
            let bytes: Int
            let sha256: String
            let restoredSha256: String?
            let nodeFile: String?
        }
        struct FixtureSpec: Decodable {
            let sourceBytes: Int
            let sourceSha256: String
            let width: Int
            let height: Int
            let cases: [String: CaseSpec]
        }
        let packageVersion: String
        let fixtures: [String: FixtureSpec]
    }

    private func fixturesDirectory() throws -> URL {
        let testBundle = Bundle(for: Self.self)
        if let url = testBundle.url(forResource: "Fixtures", withExtension: nil) {
            return url
        }
        throw XCTSkip("Staged Fixtures directory not present in JPEGXLTests bundle (run `node ios-jpegxl/stage-jxl.mjs`).")
    }

    func testEngineRunsInSecureContextWithWebAssemblySIMD() async throws {
        let engine = JXLEngine()
        let caps = try await engine.probeCapabilities()
        XCTAssertTrue(caps.isSecureContext, "Custom-scheme jxl-app://localhost engine page must run in a W3C Secure Context")
        XCTAssertTrue(caps.wasmSIMD, "WKWebView WebContent must compile rapier-jxl WebAssembly 128-bit SIMD kernels")
    }

    func testKodimPNGFixturesMatchNodeOutputByteForByte() async throws {
        let dir = try fixturesDirectory()
        let vectorsURL = dir.appendingPathComponent("expected-vectors.json")
        let vectors = try JSONDecoder().decode(ExpectedVectors.self, from: Data(contentsOf: vectorsURL))
        let engine = JXLEngine()

        for fixtureName in ["kodim03.png", "kodim23.png"] {
            let spec = try XCTUnwrap(vectors.fixtures[fixtureName], "Missing vector spec for \(fixtureName)")
            let srcURL = dir.appendingPathComponent(fixtureName)
            let srcData = try Data(contentsOf: srcURL)
            XCTAssertEqual(srcData.count, spec.sourceBytes)
            XCTAssertEqual(JXLDigest.sha256Hex(srcData), spec.sourceSha256)

            let casesToRun: [(key: String, options: JXLEncodeOptions)] = [
                ("exact_e3", JXLEncodeOptions(fidelity: .exact, effort: 3, preserveMetadata: false, allowWebGPU: false)),
                ("lossy_q80_e3", JXLEncodeOptions(fidelity: .lossy(quality: 80), effort: 3, preserveMetadata: false, allowWebGPU: false)),
                ("default_q90_e7", JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 7, preserveMetadata: false, allowWebGPU: false)),
            ]

            for (caseKey, encodeOpts) in casesToRun {
                let expected = try XCTUnwrap(spec.cases[caseKey], "Missing case \(caseKey) for \(fixtureName)")
                let output = try await engine.encode(srcData, fileName: fixtureName, options: encodeOpts, onProgress: nil)

                XCTAssertEqual(output.width, spec.width, "\(fixtureName) [\(caseKey)] width mismatch")
                XCTAssertEqual(output.height, spec.height, "\(fixtureName) [\(caseKey)] height mismatch")
                XCTAssertEqual(output.bytes.count, expected.bytes, "\(fixtureName) [\(caseKey)] byte length mismatch vs Node")
                XCTAssertEqual(output.sha256, expected.sha256, "\(fixtureName) [\(caseKey)] SHA-256 mismatch vs Node")

                if let nodeFilename = expected.nodeFile {
                    let nodeFileURL = dir.appendingPathComponent(nodeFilename)
                    if FileManager.default.fileExists(atPath: nodeFileURL.path) {
                        let nodeBytes = try Data(contentsOf: nodeFileURL)
                        XCTAssertEqual(output.bytes, nodeBytes, "\(fixtureName) [\(caseKey)] differed from Node .jxl file")
                    }
                }
            }
        }
    }

    func testAnotherPictureOfTheSameSizeIsNeverAsAsked() async throws {
        let dir = try fixturesDirectory()
        let engine = JXLEngine()
        let original = dir.appendingPathComponent("kodim03.png")
        for (kind, quality, effort) in [("lossy_q80_e3", 80.0, 3), ("default_q90_e7", 90.0, 7)] {
            let options = JXLEncodeOptions(fidelity: .lossy(quality: quality), effort: effort, allowWebGPU: false)
            func check(_ stem: String) async throws -> JXLConvertedPicture {
                try await engine.verifyConvertedOutput(
                    sourceURL: original,
                    encodedBytes: try Data(contentsOf: dir.appendingPathComponent("\(stem).\(kind).node.jxl")),
                    options: options,
                    keptKind: .lossy
                )
            }
            let own = try await check("kodim03")
            XCTAssertNotEqual(own, .different, kind)
            if effort >= 5 { XCTAssertEqual(own, .asAsked, kind) }
            do {
                let other = try await check("kodim23")
                XCTAssertEqual(other, .different, kind)
            } catch let error as JXLError {
                XCTAssertEqual(error.code, "JXL_TARGET", kind)
            }
        }
    }

    func testPhonePixel9JPEGMatchesNodeByteForByteAndRestoresExactOriginal() async throws {
        let dir = try fixturesDirectory()
        let vectorsURL = dir.appendingPathComponent("expected-vectors.json")
        let vectors = try JSONDecoder().decode(ExpectedVectors.self, from: Data(contentsOf: vectorsURL))
        let spec = try XCTUnwrap(vectors.fixtures["phone01-pixel9.jpg"])
        let jpgURL = dir.appendingPathComponent("phone01-pixel9.jpg")
        let jpgData = try Data(contentsOf: jpgURL)

        XCTAssertEqual(jpgData.count, spec.sourceBytes)
        XCTAssertEqual(JXLDigest.sha256Hex(jpgData), spec.sourceSha256)

        let engine = JXLEngine()

        let expRec7 = try XCTUnwrap(spec.cases["recompress_e7"])
        let rec7 = try await engine.recompressJPEG(jpgData, effort: 7, gainMap: true, onProgress: nil)
        XCTAssertEqual(rec7.kept, .jpegBytes)
        XCTAssertEqual(rec7.bytes.count, expRec7.bytes, "phone01-pixel9.jpg recompress e7 byte count mismatch vs Node")
        XCTAssertEqual(rec7.sha256, expRec7.sha256, "phone01-pixel9.jpg recompress e7 SHA-256 mismatch vs Node")
        if let nodeFile = expRec7.nodeFile {
            let nodeURL = dir.appendingPathComponent(nodeFile)
            if FileManager.default.fileExists(atPath: nodeURL.path) {
                XCTAssertEqual(rec7.bytes, try Data(contentsOf: nodeURL))
            }
        }

        let restoredJPEG = try await engine.restoreJPEG(rec7.bytes)
        XCTAssertEqual(restoredJPEG.count, jpgData.count)
        XCTAssertEqual(restoredJPEG, jpgData, "Restored JPEG must match phone01-pixel9.jpg byte-for-byte")
        XCTAssertEqual(JXLDigest.sha256Hex(restoredJPEG), spec.sourceSha256)

        let expRec3 = try XCTUnwrap(spec.cases["recompress_e3"])
        let rec3 = try await engine.recompressJPEG(jpgData, effort: 3, gainMap: true, onProgress: nil)
        XCTAssertEqual(rec3.bytes.count, expRec3.bytes)
        XCTAssertEqual(rec3.sha256, expRec3.sha256)

        for effort in [3, 4, 5, 7] {
            let expected = try XCTUnwrap(spec.cases["lossy_pixels_q80_e\(effort)"])
            let output = try await engine.encode(
                jpgData,
                fileName: "phone01-pixel9.jpg",
                options: JXLEncodeOptions(
                    fidelity: .lossy(quality: 80),
                    effort: effort,
                    jpegMode: .reencodePixels,
                    preserveMetadata: false,
                    allowWebGPU: false
                ),
                onProgress: nil
            )
            XCTAssertEqual(output.bytes.count, expected.bytes, "phone01-pixel9.jpg lossy q80 e\(effort) byte count mismatch vs Node")
            XCTAssertEqual(output.sha256, expected.sha256, "phone01-pixel9.jpg lossy q80 e\(effort) SHA-256 mismatch vs Node")
        }
    }
}
