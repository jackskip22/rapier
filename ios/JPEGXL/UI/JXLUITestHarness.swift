#if DEBUG
import CoreGraphics
import Foundation
import ImageIO
import Photos
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum JXLAutoUITestSupport {
    @MainActor private static var didRunSimulationForProcess = false

    @MainActor
    static func runPreForegroundSimulationIfRequested(launch: JXLTestLaunch) async {
        guard launch.autoSimulateBackgroundArrival, !didRunSimulationForProcess else {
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

@MainActor
enum JXLUITestLaunchSupport {
    static func colorScheme(for launch: JXLTestLaunch) -> ColorScheme? {
        switch launch.colorScheme {
        case "dark": return .dark
        case "light": return .light
        default: return nil
        }
    }

    static func applyWindowStyle(for launch: JXLTestLaunch) {
        let style: UIUserInterfaceStyle?
        switch launch.colorScheme {
        case "dark": style = .dark
        case "light": style = .light
        default: style = nil
        }
        guard let style else { return }
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            for window in windowScene.windows {
                window.overrideUserInterfaceStyle = style
            }
        }
    }

    static func handleOnAppear(
        launch: JXLTestLaunch,
        convertVM: JXLConvertViewModel,
        alreadyReset: Bool
    ) -> JXLSection? {
        JXLSampleLibrary.openIfRequested(launch: launch, into: convertVM)
        applyWindowStyle(for: launch)
        var resolvedSection: JXLSection?
        if !alreadyReset {
            if launch.resetsLaunchNavigation {
                resolvedSection = .library
            }
            switch launch.sampleMode {
            case "maker", "makerVideo":
                resolvedSection = .animated
            case "glitch":
                resolvedSection = .glitch
            case "scene", "sceneEmpty":
                resolvedSection = .scene
            default:
                if launch.sampleSceneDirectory != nil {
                    resolvedSection = .scene
                }
            }
        }
        if launch.sampleMode == "viewerAnimated" || launch.sampleMode == "viewerHDR" {
            JXLViewerSampleSeeder.seedIfRequested(launch: launch, into: convertVM)
        }
        return resolvedSection
    }

    static func prepareLaunchPick(for launch: JXLTestLaunch) async -> JXLPendingPick? {
        if launch.sampleMode == "largePhoto" {
            try? await Task.sleep(for: .milliseconds(800))
            guard let url = JXLSampleLibrary.makeSampleLargePhotoURL() else { return nil }
            return .files([url], precounted: 1, isPrecounted: true)
        }
        guard launch.sampleMode == "convertSheet" else { return nil }
        try? await Task.sleep(for: .milliseconds(800))
        let count = JXLSampleLibrary.resolvedSampleCount(for: launch)
        let urls = JXLSampleLibrary.sampleFileURLs(count: count)
        guard !urls.isEmpty else { return nil }
        return .files(urls, precounted: urls.count, isPrecounted: true)
    }
}

enum JXLSampleLibrary {
    @MainActor private static var didSeedCompletedStress = false

    static func resolvedSampleCount(for launch: JXLTestLaunch) -> Int {
        if let count = launch.sampleCount, count > 0 {
            return min(count, 24)
        }
        return 24
    }

    static func sampleFileURLs(count: Int) -> [URL] {
        guard let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = Log.io.catching("list sample photos folder", { try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) }) else {
            return []
        }
        return Array(
            contents
                .filter { $0.pathExtension.uppercased() == "JPG" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
                .prefix(max(1, min(count, 24)))
        )
    }

    @MainActor
    static func openIfRequested(launch: JXLTestLaunch, into convertVM: JXLConvertViewModel) {
        if let rawStress = launch.sampleCompletedCount, rawStress > 0 {
            guard !didSeedCompletedStress else { return }
            didSeedCompletedStress = true
            seedCompletedStressItems(count: min(rawStress, 5_000), into: convertVM)
            return
        }
        guard launch.sampleMode == "library" else { return }
        convertVM.resetToDefaults(persist: false)
        convertVM.apply(.exact)
        enqueueSamples(count: resolvedSampleCount(for: launch), into: convertVM)
    }

    @MainActor
    static func enqueueSamples(count: Int, into convertVM: JXLConvertViewModel) {
        let candidates = sampleFileURLs(count: count)
        let already = Set(convertVM.queue.items.map(\.filename))
        let fresh = candidates.filter { !already.contains($0.lastPathComponent) }
        guard !fresh.isEmpty, let imported = Log.io.catching("import seeded sample files", { try JXLFilesService.importSecurityScopedURLs(fresh) }) else { return }
        _ = convertVM.queue.enqueueFiles(imported, options: convertVM.currentOptions(), autoStart: true)
    }

    @MainActor
    static func seedCompletedStressItems(count: Int, into convertVM: JXLConvertViewModel) {
        JXLThumbnails.shared.removeAll()
        JXLPhotoThumbnailCache.shared.resetAll()
        JXLThumbnailScrollTelemetry.shared.reset()

        let stageDir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.thumb-stress-\(UUID().uuidString.lowercased())", isDirectory: true)
        try? FileManager.default.createDirectory(at: stageDir, withIntermediateDirectories: true)

        var baseFiles: [URL] = []
        if let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
           let contents = Log.io.catching("list sample photos folder", { try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: [.fileSizeKey]) }) {
            baseFiles = contents
                .filter { $0.pathExtension.uppercased() == "JPG" }
                .sorted { $0.lastPathComponent < $1.lastPathComponent }
        }
        if baseFiles.isEmpty, let fallback = makeFallbackStressJPEG(in: stageDir) {
            baseFiles = [fallback]
        }
        guard !baseFiles.isEmpty else { return }

        let baseSizes: [Int] = baseFiles.map { url in
            (Log.io.catching("read sample photo size", { try url.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 120_000)
        }

        var seeded: [JXLQueueItem] = []
        seeded.reserveCapacity(count)
        let fm = FileManager.default
        let opts = JXLEncodeOptions(fidelity: .lossy(quality: 90), effort: 7)

        for idx in 0..<count {
            let baseIdx = idx % baseFiles.count
            let srcURL = baseFiles[baseIdx]
            let srcBytes = baseSizes[baseIdx]
            let filename = String(format: "IMG_%04d.JPG", idx + 1)
            let uniqueURL = stageDir.appendingPathComponent(filename, isDirectory: false)
            if !fm.fileExists(atPath: uniqueURL.path) {
                if (try? fm.linkItem(at: srcURL, to: uniqueURL)) == nil {
                    Log.io.catching("copy sample fixture", { try fm.copyItem(at: srcURL, to: uniqueURL) })
                }
            }
            let outBytes = max(1_024, Int(Double(srcBytes) * 0.62))
            seeded.append(
                JXLQueueItem(
                    id: String(format: "stress-item-%04d", idx + 1),
                    filename: filename,
                    sourceFilePath: uniqueURL.path,
                    sourceBytes: srcBytes,
                    options: opts,
                    state: .completed,
                    progress: 1.0,
                    outputFilePath: uniqueURL.path,
                    outputBytes: outBytes,
                    outputWidth: 768,
                    outputHeight: 512,
                    keptKind: .lossy,
                    meetsTarget: true
                )
            )
        }

        convertVM.queue.replaceCompletedItemsForTesting(seeded)
    }

    private static func makeFallbackStressJPEG(in dir: URL) -> URL? {
        let dst = dir.appendingPathComponent("BaseFallback.jpg", isDirectory: false)
        let fmt = UIGraphicsImageRendererFormat()
        fmt.scale = 1
        let img = UIGraphicsImageRenderer(size: CGSize(width: 320, height: 240), format: fmt).image { ctx in
            UIColor(red: 0.22, green: 0.48, blue: 0.78, alpha: 1.0).setFill()
            ctx.fill(CGRect(x: 0, y: 0, width: 320, height: 240))
        }
        guard let jpg = img.jpegData(compressionQuality: 0.85) else { return nil }
        Log.io.catching("write generated sample jpeg", { try jpg.write(to: dst, options: .atomic) })
        return dst
    }

    static func makeSampleLargePhotoURL() -> URL? {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("app.jpegxl.sample-large-12mp", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let dst = dir.appendingPathComponent("IMG_4032.JPG", isDirectory: false)
        if FileManager.default.fileExists(atPath: dst.path),
           (Log.io.catching("read existing sample size", { try dst.resourceValues(forKeys: [.fileSizeKey]) })?.fileSize ?? 0) > 10_000 {
            return dst
        }

        let rawW = 4_032
        let rawH = 3_024
        let colorSpace = CGColorSpace(name: CGColorSpace.displayP3)
            ?? CGColorSpace(name: CGColorSpace.sRGB)
            ?? CGColorSpaceCreateDeviceRGB()
        let bitmapInfo = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue)
            .union(.byteOrder32Big)
        guard let ctx = CGContext(
            data: nil,
            width: rawW,
            height: rawH,
            bitsPerComponent: 8,
            bytesPerRow: rawW * 4,
            space: colorSpace,
            bitmapInfo: bitmapInfo.rawValue
        ) else {
            return nil
        }

        guard let c0 = CGColor(colorSpace: colorSpace, components: [0.12, 0.34, 0.68, 1.0]),
              let c1 = CGColor(colorSpace: colorSpace, components: [0.92, 0.56, 0.28, 1.0]),
              let c2 = CGColor(colorSpace: colorSpace, components: [0.18, 0.22, 0.36, 1.0]),
              let sunColor = CGColor(colorSpace: colorSpace, components: [0.98, 0.86, 0.42, 1.0]),
              let ridgeColor = CGColor(colorSpace: colorSpace, components: [0.10, 0.14, 0.20, 1.0]) else {
            return nil
        }
        let colors = [c0, c1, c2] as CFArray
        let locations: [CGFloat] = [0.0, 0.58, 1.0]
        if let grad = CGGradient(colorsSpace: colorSpace, colors: colors, locations: locations) {
            ctx.drawLinearGradient(
                grad,
                start: CGPoint(x: 0, y: CGFloat(rawH)),
                end: CGPoint(x: CGFloat(rawW), y: 0),
                options: []
            )
        }
        ctx.setFillColor(sunColor)
        ctx.fillEllipse(in: CGRect(x: 2_560, y: 1_820, width: 620, height: 620))
        ctx.setFillColor(ridgeColor)
        ctx.fill(CGRect(x: 0, y: 0, width: rawW, height: 760))

        guard let cgImage = ctx.makeImage(),
              let dest = CGImageDestinationCreateWithURL(dst as CFURL, UTType.jpeg.identifier as CFString, 1, nil) else {
            return nil
        }
        let props: [CFString: Any] = [
            kCGImageDestinationLossyCompressionQuality: 0.86,
            kCGImagePropertyOrientation: 6,
            kCGImagePropertyTIFFDictionary: [
                kCGImagePropertyTIFFOrientation: 6,
                kCGImagePropertyTIFFMake: "Apple",
                kCGImagePropertyTIFFModel: "iPhone 16",
                kCGImagePropertyTIFFDateTime: "2026:12:04 19:34:00",
            ],
            kCGImagePropertyExifDictionary: [
                kCGImagePropertyExifDateTimeOriginal: "2026:12:04 19:34:00",
            ],
            kCGImagePropertyGPSDictionary: [
                kCGImagePropertyGPSLatitude: 31.9523,
                kCGImagePropertyGPSLatitudeRef: "S",
                kCGImagePropertyGPSLongitude: 115.8613,
                kCGImagePropertyGPSLongitudeRef: "E",
            ],
        ]
        CGImageDestinationAddImage(dest, cgImage, props as CFDictionary)
        guard CGImageDestinationFinalize(dest) else { return nil }
        return dst
    }
}

@MainActor
enum JXLViewerSampleSeeder {
    private static var didSeed = false

    static func seedIfRequested(launch: JXLTestLaunch, into convertVM: JXLConvertViewModel) {
        guard !didSeed else { return }
        didSeed = true
        if launch.sampleMode == "viewerHDR" {
            Task {
                let hdrData = JXLMediaViewerLoader.makeSyntheticRadianceHDR(width: 160, height: 120)
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-hdr-seed-\(UUID().uuidString.lowercased())", isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let srcURL = dir.appendingPathComponent("SunHighlight.hdr")
                Log.io.catching("write sample hdr fixture", { try hdrData.write(to: srcURL) })
                if let imported = Log.io.catching("import sample hdr fixture", { try JXLFilesService.importSecurityScopedURLs([srcURL]) }) {
                    convertVM.apply(.exact)
                    _ = convertVM.queue.enqueueFiles(
                        imported,
                        options: JXLEncodeOptions(fidelity: .lossy(quality: 95), effort: 3, preserveMetadata: false),
                        autoStart: true
                    )
                }
            }
        } else if launch.sampleMode == "viewerAnimated" {
            Task {
                let dir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("jxl-anim-seed-\(UUID().uuidString.lowercased())", isDirectory: true)
                try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
                let w = 160
                let h = 120
                var frames: [JXLAnimationFrameInput] = []
                let palette: [(UInt8, UInt8, UInt8)] = [(235, 75, 60), (65, 185, 110), (60, 130, 235), (240, 180, 50)]
                for (k, c) in palette.enumerated() {
                    var px = [UInt8](repeating: 255, count: w * h * 4)
                    for y in 0..<h {
                        for x in 0..<w {
                            let off = (y * w + x) * 4
                            let band = abs(x - ((k * 40 + 20) % w)) < 24
                            px[off] = band ? 255 : c.0
                            px[off + 1] = band ? 255 : c.1
                            px[off + 2] = band ? 255 : c.2
                        }
                    }
                    frames.append(JXLAnimationFrameInput(rgbaBytes: Data(px), durationMs: 140))
                }
                let jxlURL = dir.appendingPathComponent("AnimatedLoop.jxl")
                let item: JXLQueueItem
                do {
                    let encoded = try await JXLEngine.shared.encodeAnimation(
                        width: w,
                        height: h,
                        loops: 0,
                        frames: frames,
                        options: JXLEncodeOptions(fidelity: .exact, effort: 3, preserveMetadata: false)
                    )
                    try encoded.bytes.write(to: jxlURL)
                    item = JXLQueueItem(
                        filename: "AnimatedLoop.gif",
                        sourceFilePath: jxlURL.path,
                        sourceBytes: frames.count * w * h,
                        options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                        state: .completed,
                        progress: 1.0,
                        outputFilePath: jxlURL.path,
                        outputBytes: encoded.bytes.count,
                        outputSha256: encoded.sha256
                    )
                } catch {
                    let reason = (error as? JXLError).map { "\($0.code): \($0.message)" } ?? String(describing: error)
                    item = JXLQueueItem(
                        filename: "AnimatedLoop.gif",
                        sourceFilePath: jxlURL.path,
                        sourceBytes: frames.count * w * h,
                        options: JXLEncodeOptions(fidelity: .exact, effort: 3),
                        state: .failed,
                        errorCode: (error as? JXLError)?.code ?? JXLErrorCode.sample.rawValue,
                        errorMessage: "Animated sample failed: \(reason)"
                    )
                }
                convertVM.queue.insertCompletedSample(item)
            }
        }
    }
}

@MainActor
private enum JXLModelSampleRegistry {
    static var seededModels = Set<ObjectIdentifier>()

    static func claim(_ instance: AnyObject) -> Bool {
        seededModels.insert(ObjectIdentifier(instance)).inserted
    }
}

extension JXLAnimationMakerViewModel {
    func loadDebugSampleIfRequested(launch: JXLTestLaunch) {
        if launch.sampleMode == "makerVideo" {
            guard JXLModelSampleRegistry.claim(self) else { return }
            effort = 3
            Task {
                let videoURL = FileManager.default.temporaryDirectory
                    .appendingPathComponent("SampleClip.mp4", isDirectory: false)
                await Log.engine.catchingAsync("write synthetic animation video", { try await JXLMakerMediaReader.makeSyntheticMP4Video(at: videoURL, width: 640, height: 480, frameCount: 20, fps: 10) })
                importFileURLs([videoURL])
            }
            return
        }
        guard launch.sampleMode == "maker",
              let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = Log.io.catching("list seed photos folder", { try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) }),
              JXLModelSampleRegistry.claim(self) else {
            return
        }
        let picks = contents
            .filter { $0.pathExtension.uppercased() == "JPG" }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
            .prefix(3)
        settings.scale = .quarter
        effort = 3
        importFileURLs(Array(picks))
    }
}

extension JXLGlitchViewModel {
    func loadDebugSampleIfRequested(launch: JXLTestLaunch) {
        guard launch.sampleMode == "glitch",
              let folder = Bundle.main.url(forResource: "DemoLibrary", withExtension: nil),
              let contents = Log.io.catching("list seed photos folder", { try FileManager.default.contentsOfDirectory(at: folder, includingPropertiesForKeys: nil) }),
              let sample = contents
                  .filter({ $0.pathExtension.uppercased() == "JPG" })
                  .sorted(by: { $0.lastPathComponent < $1.lastPathComponent })
                  .dropFirst(2)
                  .first,
              JXLModelSampleRegistry.claim(self) else {
            return
        }
        effort = 3
        Task {
            await loadFile(at: sample, displayName: sample.lastPathComponent)
            seed = 42
            strengths = [
                "dc_quant": 0.42,
                "band_tear": 0.36,
                "xyb_b": 0.58,
                "hf_ring": 0.30,
            ]
            chosenSegmentID = "xyb_b"
            scheduleRender()
        }
    }
}

extension JXLSceneViewModel {
    func loadDebugSampleIfRequested(launch: JXLTestLaunch) {
        if launch.sampleMode == "sceneEmpty" {
            _ = JXLModelSampleRegistry.claim(self)
            return
        }
        guard let dirPath = launch.sampleSceneDirectory,
              JXLModelSampleRegistry.claim(self) else {
            return
        }
        let folder = URL(fileURLWithPath: dirPath, isDirectory: true)
        guard let entries = Log.io.catching("list scene seed folder", { try FileManager.default.contentsOfDirectory(
            at: folder,
            includingPropertiesForKeys: nil,
            options: [.skipsHiddenFiles]
        ) }) else {
            return
        }
        let imageURLs = entries
            .filter { ["jpg", "jpeg", "png", "heic", "jxl"].contains($0.pathExtension.lowercased()) }
            .sorted { $0.lastPathComponent < $1.lastPathComponent }
        guard !imageURLs.isEmpty else { return }

        if launch.sampleSceneChoosing {
            importFileURLs(imageURLs, append: false, autoStitch: false)
            showingSourceSheet = true
        } else {
            importFileURLs(imageURLs, append: false, autoStitch: true)
        }
    }
}

struct JXLUITestHarness: View {
    @Environment(\.jxlTestEnvironment) private var testEnvironment
    private let autoConverter = JXLAutoPhotoConverter.shared
    @State private var uiTestStateJSON: String = "{\"ready\":true}"
    @State private var basePayloadJSON: String = "{\"ready\":true}"

    var body: some View {
        Text(uiTestStateJSON)
            .font(.system(size: 1))
            .frame(width: 1, height: 1)
            .opacity(0.01)
            .allowsHitTesting(false)
            .accessibilityIdentifier("jxl-uitest-status")
            .accessibilityValue(uiTestStateJSON)
        .task {
            let launch = testEnvironment.launch
            if launch.autoSelfCheck {
                try? await Task.sleep(for: .milliseconds(500))
                runUITestSelfCheck()
            } else if launch.autoResilienceCheck {
                try? await Task.sleep(for: .milliseconds(500))
                runUITestResilienceCheck()
            }
        }
        .task {
            while !Task.isCancelled {
                try? await Task.sleep(for: .milliseconds(500))
                refreshMergedState()
            }
        }
        .onAppear {
            publishUITestDict(["ready": true])
        }
        .onChange(of: autoConverter.summary) { _, _ in
            refreshMergedState()
        }
        .onChange(of: autoConverter.pendingDeletionIdentifiers) { _, _ in
            refreshMergedState()
        }
        .onChange(of: autoConverter.deleteOfferCount) { _, _ in
            refreshMergedState()
        }
        .onChange(of: autoConverter.lastDeleteDeclined) { _, _ in
            refreshMergedState()
        }
        .onChange(of: autoConverter.lastFailureByOriginalID) { _, _ in
            refreshMergedState()
        }
        .onChange(of: autoConverter.hasChangeToken) { _, _ in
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
        if let baseData = Log.bridge.catching("encode harness base status", { try JSONSerialization.data(withJSONObject: dict) }),
           let baseStr = String(data: baseData, encoding: .utf8) {
            basePayloadJSON = baseStr
        }
        writeMergedJSON(from: dict)
    }

    private func refreshMergedState() {
        let baseDict: [String: Any]
        if let data = basePayloadJSON.data(using: .utf8),
           let parsed = Log.bridge.catching("decode harness extra status", { try JSONSerialization.jsonObject(with: data) }) as? [String: Any] {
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

        if let data = Log.bridge.catching("encode harness merged status", { try JSONSerialization.data(withJSONObject: merged, options: [.sortedKeys]) }),
           let str = String(data: data, encoding: .utf8),
           uiTestStateJSON != str {
            uiTestStateJSON = str
        }
    }
}
#endif
