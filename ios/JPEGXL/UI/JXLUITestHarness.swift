// SPDX-License-Identifier: MIT
// The XCUITest harness (Debug, -UITestMode only): a hidden status line and a button that runs the engine self-check,
// so the tests drive the real engine without depending on the layout.
#if DEBUG
import SwiftUI
import UIKit

struct JXLUITestHarness: View {
    @State private var uiTestStateJSON: String = "{\"ready\":true}"

    var body: some View {
        HStack(spacing: 6) {
            Text(uiTestStateJSON)
                .font(.system(size: 1))
                .opacity(0.01)
                .accessibilityIdentifier("jxl-uitest-status")
                .accessibilityValue(uiTestStateJSON)

            Button("SC") {
                runUITestSelfCheck()
            }
            .font(.caption2)
            .accessibilityIdentifier("jxl-uitest-run-selfcheck")
        }
        .padding(.top, 4)
        .padding(.leading, 8)
        .task {
            // -UITestAutoSelfCheck starts the self-check on launch, so the test needs no tap under the glass bars.
            if ProcessInfo.processInfo.arguments.contains("-UITestAutoSelfCheck") {
                try? await Task.sleep(for: .milliseconds(500))
                runUITestSelfCheck()
            }
        }
        .onAppear {
            publishUITestDict([
                "ready": true,
            ])
        }
    }

    private func runUITestSelfCheck() {
        Task {
            do {
                publishUITestDict(["ready": true, "selfCheckStep": "probe"])
                let caps = try await JXLEngine.shared.probeCapabilities()
                publishUITestDict(["ready": true, "selfCheckStep": "encode"])
                let renderer = UIGraphicsImageRenderer(size: CGSize(width: 32, height: 24))
                let sampleImg = renderer.image { ctx in
                    UIColor(red: 0.2, green: 0.5, blue: 0.85, alpha: 1.0).setFill()
                    ctx.fill(CGRect(x: 0, y: 0, width: 32, height: 24))
                }
                let pngData = sampleImg.pngData()!
                let pngOut = try await JXLEngine.shared.encode(
                    pngData,
                    fileName: "sample.png",
                    options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                    onProgress: nil
                )
                publishUITestDict(["ready": true, "selfCheckStep": "recompress"])
                let jpgData = sampleImg.jpegData(compressionQuality: 0.9)!
                let jpgOut = try await JXLEngine.shared.recompressJPEG(jpgData, effort: 3, gainMap: true, onProgress: nil)
                publishUITestDict(["ready": true, "selfCheckStep": "restore"])
                let rebuiltJpg = try await JXLEngine.shared.restoreJPEG(jpgOut.bytes)

                publishUITestDict([
                    "ready": true,
                    "selfCheckPassed": JXLSignature.isValidJPEGXL(pngOut.bytes)
                        && JXLSignature.isValidJPEGXL(jpgOut.bytes)
                        && rebuiltJpg == jpgData,
                    "wasmSIMD": caps.wasmSIMD,
                    "webGPU": caps.webGPU,
                    "isSecureContext": caps.isSecureContext,
                    "pngJXLBytes": pngOut.bytes.count,
                    "jpgJXLBytes": jpgOut.bytes.count,
                ])
            } catch {
                publishUITestDict([
                    "ready": true,
                    "selfCheckPassed": false,
                    "error": error.localizedDescription,
                ])
            }
        }
    }

    private func publishUITestDict(_ dict: [String: Any]) {
        if let data = try? JSONSerialization.data(withJSONObject: dict),
           let str = String(data: data, encoding: .utf8) {
            uiTestStateJSON = str
        }
    }
}
#endif
