// SPDX-License-Identifier: MIT
// The XCUITest harness (Debug, -UITestMode only): a hidden status line and a button that runs the engine self-check,
// resilience check (memory warning + loopback socket close + WebContent crash recovery), and pre-foreground background-pass simulation.
#if DEBUG
import Combine
import Foundation
import Photos
import SwiftUI
import UIKit

enum JXLAutoUITestSupport {
    @MainActor private static var didRunSimulationForProcess = false

    /// Runs `JXLAutoPhotoConverter.shared.runBackgroundPass()` before `onAppDidBecomeActive()` when launched with
    /// `-UITestAutoSimulateBackgroundArrival`, converting and verifying externally added Photos library assets
    /// (inserted by `app.jpegxl.uitests` so creator bundle != `app.jpegxl` and iOS shows its native delete prompt).
    @MainActor
    static func runPreForegroundSimulationIfRequested() async {
        let args = ProcessInfo.processInfo.arguments
        guard args.contains("-UITestAutoSimulateBackgroundArrival"), !didRunSimulationForProcess else {
            return
        }
        didRunSimulationForProcess = true

        var status = PHPhotoLibrary.authorizationStatus(for: .readWrite)
        if status == .notDetermined {
            status = await PHPhotoLibrary.requestAuthorization(for: .readWrite)
        }
        guard status == .authorized || status == .limited else { return }

        let prefs = JXLConverterPreferences.load(from: .standard)
        if prefs.convertNewPictures {
            await JXLAutoPhotoConverter.shared.handleConvertNewPicturesChanged(isEnabled: true)
        }

        let beforeConverted = JXLAutoPhotoConverter.shared.summary.convertedCount
        let beforePending = JXLAutoPhotoConverter.shared.pendingDeletionIdentifiers.count
        for attempt in 0..<20 {
            await JXLAutoPhotoConverter.shared.runBackgroundPass()
            if JXLAutoPhotoConverter.shared.summary.convertedCount > beforeConverted
                && JXLAutoPhotoConverter.shared.pendingDeletionIdentifiers.count > beforePending {
                break
            }
            if attempt < 19 {
                try? await Task.sleep(for: .milliseconds(250))
            }
        }
    }
}

struct JXLUITestHarness: View {
    @ObservedObject private var autoConverter = JXLAutoPhotoConverter.shared
    @State private var uiTestStateJSON: String = "{\"ready\":true}"
    @State private var basePayloadJSON: String = "{\"ready\":true}"
    private let refreshTimer = Timer.publish(every: 0.15, on: .main, in: .common).autoconnect()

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
            let args = ProcessInfo.processInfo.arguments
            // -UITestAutoSelfCheck starts the self-check on launch, so the test needs no tap under the glass bars.
            if args.contains("-UITestAutoSelfCheck") {
                try? await Task.sleep(for: .milliseconds(500))
                runUITestSelfCheck()
            } else if args.contains("-UITestAutoResilienceCheck") {
                try? await Task.sleep(for: .milliseconds(500))
                runUITestResilienceCheck()
            }
        }
        .onAppear {
            publishUITestDict(["ready": true])
        }
        .onReceive(autoConverter.objectWillChange) { _ in
            Task { @MainActor in
                refreshMergedState()
            }
        }
        .onReceive(refreshTimer) { _ in
            refreshMergedState()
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
                guard let pngData = sampleImg.pngData() else {
                    throw JXLError(code: "JXL_INPUT", message: "Could not encode sample PNG.")
                }
                let pngOut = try await JXLEngine.shared.encode(
                    pngData,
                    fileName: "sample.png",
                    options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                    onProgress: nil
                )
                publishUITestDict(["ready": true, "selfCheckStep": "recompress"])
                guard let jpgData = sampleImg.jpegData(compressionQuality: 0.9) else {
                    throw JXLError(code: "JXL_INPUT", message: "Could not encode sample JPEG.")
                }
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

    private func runUITestResilienceCheck() {
        Task {
            do {
                publishUITestDict(["ready": true, "resilienceStep": "probe"])
                let caps = try await JXLEngine.shared.probeCapabilities()

                publishUITestDict(["ready": true, "resilienceStep": "memoryWarning"])
                await MainActor.run {
                    NotificationCenter.default.post(
                        name: UIApplication.didReceiveMemoryWarningNotification,
                        object: UIApplication.shared
                    )
                }

                let renderer = UIGraphicsImageRenderer(size: CGSize(width: 28, height: 20))
                let sampleImg = renderer.image { ctx in
                    UIColor(red: 0.82, green: 0.36, blue: 0.18, alpha: 1.0).setFill()
                    ctx.fill(CGRect(x: 0, y: 0, width: 28, height: 20))
                }
                guard let pngData = sampleImg.pngData(),
                      let jpgData = sampleImg.jpegData(compressionQuality: 0.88) else {
                    throw JXLError(code: "JXL_INPUT", message: "Could not prepare resilience test fixture.")
                }

                publishUITestDict(["ready": true, "resilienceStep": "socketRecovery"])
                await JXLEngine.shared.simulateBackgroundResumeForTesting()
                let pngOut = try await JXLEngine.shared.encode(
                    pngData,
                    fileName: "resilience.png",
                    options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                    onProgress: nil
                )

                publishUITestDict(["ready": true, "resilienceStep": "webCrashRecovery"])
                await JXLEngine.shared.simulateProcessCrashForTesting()
                let jpgOut = try await JXLEngine.shared.recompressJPEG(jpgData, effort: 3, gainMap: true, onProgress: nil)
                let rebuiltJpg = try await JXLEngine.shared.restoreJPEG(jpgOut.bytes)
                let counters = await JXLEngine.shared.webHostCountersForTesting()
                let heldPayloads = await JXLEngine.shared.heldServerPayloadsForTesting

                publishUITestDict([
                    "ready": true,
                    "resilienceCheckPassed": JXLSignature.isValidJPEGXL(pngOut.bytes)
                        && JXLSignature.isValidJPEGXL(jpgOut.bytes)
                        && rebuiltJpg == jpgData
                        && counters.reloads >= 1
                        && heldPayloads == 0,
                    "wasmSIMD": caps.wasmSIMD,
                    "isSecureContext": caps.isSecureContext,
                    "webProcessReloads": counters.reloads,
                    "heldPayloadsAfter": heldPayloads,
                ])
            } catch {
                publishUITestDict([
                    "ready": true,
                    "resilienceCheckPassed": false,
                    "error": error.localizedDescription,
                ])
            }
        }
    }

    private func publishUITestDict(_ dict: [String: Any]) {
        if let baseData = try? JSONSerialization.data(withJSONObject: dict),
           let baseStr = String(data: baseData, encoding: .utf8) {
            basePayloadJSON = baseStr
        }
        writeMergedJSON(from: dict)
    }

    private func refreshMergedState() {
        let baseDict: [String: Any]
        if let data = basePayloadJSON.data(using: .utf8),
           let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] {
            baseDict = parsed
        } else {
            baseDict = ["ready": true]
        }
        writeMergedJSON(from: baseDict)
    }

    private func writeMergedJSON(from baseDict: [String: Any]) {
        var merged = baseDict
        let prefs = JXLConverterPreferences.load(from: .standard)
        merged["autoConvertEnabled"] = prefs.convertNewPictures
        merged["autoIncludeCamera"] = prefs.includeCameraPhotos
        merged["autoDeleteOriginals"] = prefs.deleteVerifiedOriginals
        merged["autoHasChangeToken"] = autoConverter.hasChangeToken
        merged["autoConvertedCount"] = autoConverter.summary.convertedCount
        merged["autoSavedBytes"] = autoConverter.summary.savedBytes
        merged["autoSkippedLivePhotoCount"] = autoConverter.summary.skippedLivePhotoCount
        merged["autoSkippedAlreadyJXLCount"] = autoConverter.summary.skippedAlreadyJPEGXLCount
        merged["autoSkippedUnreadableCount"] = autoConverter.summary.skippedUnreadableCount
        merged["photoAuthStatus"] = PHPhotoLibrary.authorizationStatus(for: .readWrite).rawValue
        merged["autoPendingDeletionCount"] = autoConverter.pendingDeletionIdentifiers.count
        merged["autoDeleteOfferCount"] = autoConverter.deleteOfferCount
        merged["autoLastDeleteDeclined"] = autoConverter.lastDeleteDeclined
        if !autoConverter.lastFailureByOriginalID.isEmpty {
            merged["autoLastFailures"] = autoConverter.lastFailureByOriginalID
        }
        let telemetry = JXLThumbnailScrollTelemetry.shared
        merged["thumbVisibleCount"] = telemetry.visibleCellCount
        merged["thumbVisibleBlankCount"] = telemetry.visibleBlankCellCount
        merged["thumbMaxIndexSeen"] = telemetry.maxVisibleIndexSeen
        merged["thumbAppearances"] = telemetry.totalAppearances
        merged["thumbImmediateHits"] = telemetry.immediateHitAppearances
        merged["thumbCacheCount"] = JXLThumbnails.shared.cachedCount
        merged["thumbCacheBytes"] = JXLThumbnails.shared.cachedCostBytes
        merged["thumbCacheMaxBytes"] = JXLThumbnails.shared.maxCostBytes

        if let data = try? JSONSerialization.data(withJSONObject: merged),
           let str = String(data: data, encoding: .utf8) {
            uiTestStateJSON = str
        }
    }
}
#endif
