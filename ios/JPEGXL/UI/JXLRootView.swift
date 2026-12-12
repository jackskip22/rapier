// SPDX-License-Identifier: MIT
// The app's frame: Library, Animated, Scene, and Glitch as system tabs (a sidebar on iPad), the conversion in a Liquid Glass accessory
// above the tab bar, the photo picker and Files, then the Convert sheet with its two choices and the Large image sheet when needed.
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

enum JXLSection: String, Hashable {
    case library
    case animated
    case scene
    case glitch
}

/// One showing of the Convert sheet, carrying the pick it is about.
struct JXLConvertOffer: Identifiable {
    let id = UUID()
    let pick: JXLPendingPick
}

/// What the person picked, held while the Convert sheet asks Exact or Smaller.
enum JXLPendingPick {
    case photos([PHPickerResult])
    case files([URL], precounted: Int? = nil, isPrecounted: Bool = false, ephemeralDirectories: [URL] = [], scopeLease: JXLSecurityScopeLease? = nil)
    case sample(Int)
    case reconvert([String])

    /// A folder counts the images inside it. Nil only when a folder cannot be read.
    var count: Int? {
        switch self {
        case .photos(let results): return results.count
        case .files(_, let precounted, _, _, _):
            return precounted
        case .sample(let count): return count
        case .reconvert(let ids): return ids.count
        }
    }
}

struct FullQualityPhotoPickerSheet: UIViewControllerRepresentable {
    let selectionLimit: Int
    let onFinish: ([PHPickerResult]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        let config = JXLPhotosService.makeFullQualityPickerConfiguration(selectionLimit: selectionLimit)
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: PHPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(onFinish: onFinish)
    }

    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let onFinish: ([PHPickerResult]) -> Void
        init(onFinish: @escaping ([PHPickerResult]) -> Void) {
            self.onFinish = onFinish
        }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picker.dismiss(animated: true)
            onFinish(results)
        }
    }
}

struct JXLRootView: View {
    @ObservedObject var convertVM: PlaceholderConvertViewModel

    @SceneStorage("jxl.root.section") private var sectionRaw: String = JXLSection.library.rawValue
    @State private var didApplyLaunchSectionReset = false

    private var section: JXLSection {
        JXLSection(rawValue: sectionRaw) ?? .library
    }

    private var sectionBinding: Binding<JXLSection> {
        Binding(
            get: { JXLSection(rawValue: sectionRaw) ?? .library },
            set: { sectionRaw = $0.rawValue }
        )
    }
    @StateObject private var makerVM = JXLAnimationMakerViewModel()
    @StateObject private var glitchVM = JXLGlitchViewModel()
    @StateObject private var sceneVM = JXLSceneViewModel()
    @State private var showingPhotoPicker = false
    @State private var showingFileImporter = false
    @State private var pending: JXLPendingPick?
    @State private var confirmedPick: JXLPendingPick?
    /// The Convert sheet is presented from the pick itself, so it can never open without it.
    @State private var convertOffer: JXLConvertOffer?
    @State private var photoOpen = false
    @State private var pendingProtectionID = UUID()
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase

    // The body is split in steps so the compiler type-checks each in reasonable time.
    var body: some View {
        withFiles
        // A failure used to end in a status line no screen shows. Now it is told once, plainly.
        .alert("Couldn\u{2019}t finish", isPresented: Binding(
            get: { convertVM.problem != nil },
            set: { if !$0 { convertVM.problem = nil } }
        ), presenting: convertVM.problem) { _ in
            Button("OK", role: .cancel) {}
        } message: { problem in
            Text(problem)
        }
        // One success tap when the last photo of a batch lands. Stop does not earn it.
        .sensoryFeedback(trigger: JXLTotals(items: convertVM.queue.items)) { (before: JXLTotals, after: JXLTotals) -> SensoryFeedback? in
            before.waiting > 0 && after.waiting == 0 && after.converted > before.converted ? .success : nil
        }
        .onAppear {
            JXLSampleLibrary.openIfRequested(into: convertVM)
            #if DEBUG
            applyDebugWindowStyle()
            let args = ProcessInfo.processInfo.arguments
            if !didApplyLaunchSectionReset {
                didApplyLaunchSectionReset = true
                if !args.contains("-JXLPreserveSceneStorage"),
                   (args.contains("-UITestMode") || args.contains("-JXLResetPreferences") || args.contains(where: { $0.hasPrefix("-JXLSample") })) {
                    sectionRaw = JXLSection.library.rawValue
                }
                if args.contains("-JXLSampleMaker") || args.contains("-JXLSampleMakerVideo") {
                    sectionRaw = JXLSection.animated.rawValue
                } else if args.contains("-JXLSampleGlitch") {
                    sectionRaw = JXLSection.glitch.rawValue
                } else if args.contains("-JXLSampleScene") || args.contains("-JXLSampleSceneDir") || args.contains("-JXLSampleSceneEmpty") {
                    sectionRaw = JXLSection.scene.rawValue
                }
            }
            if args.contains("-JXLSampleViewerAnimated") || args.contains("-JXLSampleViewerHDR") {
                JXLViewerSampleSeeder.seedIfRequested(into: convertVM)
            }
            #endif
        }
        .preferredColorScheme(debugColorScheme)
        .task {
            if scenePhase == .active {
                JPEGXLApp.activateForegroundSessionIfNeeded()
            }
            #if DEBUG
            applyDebugWindowStyle()
            if JXLSampleLibrary.showsLargePhotoConvertSheet {
                try? await Task.sleep(for: .milliseconds(800))
                if let url = JXLSampleLibrary.makeSampleLargePhotoURL() {
                    let pick = JXLPendingPick.files([url], precounted: 1, isPrecounted: true)
                    pending = pick
                    convertOffer = JXLConvertOffer(pick: pick)
                }
                return
            }
            #endif
            // A sheet asked for before the window is on screen is dropped, so the sample sheet waits a moment.
            guard JXLSampleLibrary.showsConvertSheet else { return }
            try? await Task.sleep(for: .milliseconds(800))
            let pick = JXLPendingPick.sample(JXLSampleLibrary.sampleCount)
            pending = pick
            convertOffer = JXLConvertOffer(pick: pick)
        }
        .overlay(alignment: .topLeading) {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("-UITestMode") {
                JXLUITestHarness()
            }
            #endif
        }
    }

    private var library: some View {
        JXLLibraryScreen(
            convertVM: convertVM,
            photoOpen: $photoOpen,
            // A new pick starts clean. The pick is not cleared when the sheet goes away: a sheet the system puts up
            // again (it did once at launch) still converts what was picked.
            choosePhotos: { discardPendingEphemeralPick(); showingPhotoPicker = true },
            openFiles: { discardPendingEphemeralPick(); showingFileImporter = true },
            pasteImages: {
                Task {
                    let urls = await convertVM.stagePasteboardImagesAsync()
                    guard !urls.isEmpty else { return }
                    let dirs = Array(Set(urls.map { $0.deletingLastPathComponent() }))
                    presentFilesConvertOffer(urls, precounted: urls.count, ephemeralDirectories: dirs)
                }
            },
            handleDroppedURLs: { urls in
                guard !urls.isEmpty else { return }
                let dirs = Array(Set(urls.map { $0.deletingLastPathComponent() }))
                if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
                    Task {
                        await convertVM.handleImportedURLsAsync(urls)
                        Self.removeEphemeralStagingDirectories(dirs)
                    }
                } else {
                    Task { await presentFilesConvertOfferAsync(urls, ephemeralDirectories: dirs) }
                }
            },
            reconvertIDs: { ids in
                guard !ids.isEmpty else { return }
                let pick = JXLPendingPick.reconvert(ids)
                pending = pick
                convertOffer = JXLConvertOffer(pick: pick)
            }
        )
    }

    /// While converting, the progress floats over the library's foot in glass.
    private var converting: Bool { section == .library && !photoOpen && JXLTotals(items: convertVM.queue.items).waiting > 0 }

    private var tabs: some View {
        TabView(selection: sectionBinding) {
            Tab("Library", systemImage: "photo.on.rectangle.angled", value: JXLSection.library) {
                library
            }
            Tab("Animated", systemImage: "film.stack", value: JXLSection.animated) {
                JXLAnimationMakerScreen(makerVM: makerVM)
            }
            Tab("Scene", systemImage: "pano", value: JXLSection.scene) {
                JXLSceneScreen(sceneVM: sceneVM)
            }
            Tab("Glitch", systemImage: "rays", value: JXLSection.glitch) {
                JXLGlitchScreen(glitchVM: glitchVM)
            }
        }
        .tabViewStyle(.sidebarAdaptable)
        .tabBarMinimizeBehavior(.onScrollDown)
    }

    @ViewBuilder private var withAccessory: some View {
        tabs
        // On iOS 26.1 the bar is there only while photos are converting; the brief in the library carries the result.
        // On 26.0 it cannot be switched off and stays as it was.
        .modifier(JXLAccessory(enabled: converting) {
            JXLProgressAccessory(queue: convertVM.queue)
        })
    }

    private var withSheets: some View {
        withAccessory
        .sheet(isPresented: $showingPhotoPicker, onDismiss: offerConvertSheet) {
            FullQualityPhotoPickerSheet(selectionLimit: 0) { results in
                if !results.isEmpty { pending = .photos(results) }
            }
            .ignoresSafeArea()
        }
        .sheet(item: $convertOffer, onDismiss: runConfirmedPickIfNeeded) { offer in
            JXLConvertSheet(
                count: offer.pick.count,
                wide: horizontalSizeClass == .regular,
                convertVM: convertVM,
                onConvert: convert
            )
        }
        .sheet(item: $convertVM.pendingLargePhotoPrompt, onDismiss: {
            convertVM.cancelPendingLargePhotoPrompt()
        }) { prompt in
            JXLLargePhotoSheet(
                prompt: prompt,
                wide: horizontalSizeClass == .regular,
                convertVM: convertVM
            )
        }
        // A .jxl opened from Files: show the picture the engine decoded, with Restore JPEG or Export PNG.
        .sheet(isPresented: Binding(
            get: { convertVM.decodedPreviewImage != nil },
            set: {
                if !$0 {
                    convertVM.dismissJPEGXLViewer()
                    convertVM.decodedViewedMedia = nil
                }
            }
        )) {
            if let image = convertVM.decodedPreviewImage {
                JXLViewerSheet(
                    image: image,
                    info: convertVM.decodedHeaderInfo,
                    media: convertVM.decodedViewedMedia,
                    onRestoreOrExport: { convertVM.restoreFromOpenedJXL() }
                )
            }
        }
    }

    private var withFiles: some View {
        withSheets
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.image, .folder, JXLUTType.jpegXL, JXLUTType.openEXR, JXLUTType.radianceHDR],
            allowsMultipleSelection: true
        ) { result in
            switch result {
            case .success(let urls) where !urls.isEmpty:
                let lease = JXLSecurityScopeGate.acquire(urls)
                if urls.allSatisfy({ $0.pathExtension.lowercased() == "jxl" }) {
                    Task {
                        defer { lease.release() }
                        await convertVM.handleImportedURLsAsync(urls)
                    }
                } else {
                    Task { await presentFilesConvertOfferAsync(urls, scopeLease: lease) }
                }
            case .success:
                break
            case .failure(let error):
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    let msg = "File import failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
                    convertVM.statusMessage = msg
                    convertVM.problem = msg
                }
            }
        }
        .fileExporter(
            isPresented: $convertVM.isPresentingFileExporter,
            document: convertVM.exportDocument,
            contentType: convertVM.exportContentType,
            defaultFilename: convertVM.exportFilename
        ) { result in
            switch result {
            case .success:
                convertVM.completeFilesExport(succeeded: true)
            case .failure(let error):
                convertVM.completeFilesExport(succeeded: false)
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    convertVM.statusMessage = "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
                    convertVM.problem = convertVM.statusMessage
                }
            }
        }
    }

    private func offerConvertSheet() {
        if let pending { convertOffer = JXLConvertOffer(pick: pending) }
    }

    private func syncPendingSessionProtection() {
        var paths = Set<String>()
        for pick in [pending, confirmedPick] {
            if case .files(let urls, _, _, let dirs, _) = pick {
                for u in urls { paths.insert(u.path) }
                for d in dirs { paths.insert(d.path) }
            }
        }
        JXLActiveSessionProtector.setProtectedPaths(paths, forOwner: pendingProtectionID)
    }

    private func convert() {
        confirmedPick = pending
        pending = nil
        convertOffer = nil
        syncPendingSessionProtection()
    }

    private func presentFilesConvertOffer(
        _ urls: [URL],
        precounted: Int?,
        ephemeralDirectories: [URL] = [],
        scopeLease: JXLSecurityScopeLease? = nil
    ) {
        discardPendingEphemeralPick()
        let pick = JXLPendingPick.files(
            urls,
            precounted: precounted,
            isPrecounted: true,
            ephemeralDirectories: ephemeralDirectories,
            scopeLease: scopeLease
        )
        pending = pick
        convertOffer = JXLConvertOffer(pick: pick)
        syncPendingSessionProtection()
    }

    private func presentFilesConvertOfferAsync(
        _ urls: [URL],
        ephemeralDirectories: [URL] = [],
        scopeLease: JXLSecurityScopeLease? = nil
    ) async {
        let counted = await Task.detached(priority: .userInitiated) {
            JXLFilesService.supportedImageCount(in: urls)
        }.value
        presentFilesConvertOffer(
            urls,
            precounted: counted,
            ephemeralDirectories: ephemeralDirectories,
            scopeLease: scopeLease
        )
    }

    static func removeEphemeralStagingDirectories(_ dirs: [URL]) {
        guard !dirs.isEmpty else { return }
        let tempRootPath = FileManager.default.temporaryDirectory.resolvingSymlinksInPath().standardizedFileURL.path
        for dir in dirs {
            let std = dir.resolvingSymlinksInPath().standardizedFileURL
            let name = std.lastPathComponent
            if std.deletingLastPathComponent().path == tempRootPath,
               (name.hasPrefix("app.jpegxl.paste-") || name.hasPrefix("app.jpegxl.drop-")) {
                try? FileManager.default.removeItem(at: std)
            }
        }
    }

    private func discardPendingEphemeralPick() {
        if case .files(_, _, _, let dirs, let lease) = pending {
            lease?.release()
            if !dirs.isEmpty {
                Self.removeEphemeralStagingDirectories(dirs)
            }
        }
        pending = nil
        syncPendingSessionProtection()
    }

    private func runConfirmedPickIfNeeded() {
        guard let chosen = confirmedPick else {
            discardPendingEphemeralPick()
            return
        }
        confirmedPick = nil
        syncPendingSessionProtection()
        switch chosen {
        case .photos(let results):
            convertVM.handlePickedPhotos(results)
        case .files(let urls, _, _, let dirs, let lease):
            Task {
                defer { lease?.release() }
                await convertVM.handleImportedURLsAsync(urls)
                Self.removeEphemeralStagingDirectories(dirs)
            }
        case .sample(let count):
            JXLSampleLibrary.enqueueSamples(count: count, into: convertVM)
        case .reconvert(let ids):
            Task { _ = await convertVM.submitReconvertAsync(ids: ids) }
        }
    }

    private var debugColorScheme: ColorScheme? {
        #if DEBUG
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-JXLColorSchemeDark") { return .dark }
        if args.contains("-JXLColorSchemeLight") { return .light }
        #endif
        return nil
    }

    #if DEBUG
    private func applyDebugWindowStyle() {
        let args = ProcessInfo.processInfo.arguments
        let style: UIUserInterfaceStyle?
        if args.contains("-JXLColorSchemeDark") {
            style = .dark
        } else if args.contains("-JXLColorSchemeLight") {
            style = .light
        } else {
            style = nil
        }
        guard let style else { return }
        for scene in UIApplication.shared.connectedScenes {
            guard let windowScene = scene as? UIWindowScene else { continue }
            for window in windowScene.windows {
                window.overrideUserInterfaceStyle = style
            }
        }
    }
    #endif
}

/// A JPEG XL file opened from Files: the picture the engine decoded, its size in the title, Restore/Export, and Done.
struct JXLViewerSheet: View {
    let image: UIImage
    let info: JXLHeaderInfo?
    var media: JXLViewedMedia? = nil
    var onRestoreOrExport: (() -> Void)? = nil
    @Environment(\.dismiss) private var dismiss

    private var title: String {
        info.map { "\($0.width) \u{00D7} \($0.height)" } ?? "JPEG XL"
    }

    private var restoreLabel: String {
        info?.hasJPEGReconstruction == true ? "Restore Original JPEG" : "Save PNG"
    }

    var body: some View {
        NavigationStack {
            GeometryReader { geo in
                let size = image.size
                let scale = min(geo.size.width / max(1, size.width), geo.size.height / max(1, size.height))
                let w = size.width * scale
                let h = size.height * scale
                let rect = CGRect(x: (geo.size.width - w) / 2, y: (geo.size.height - h) / 2, width: w, height: h)
                JXLMediaDisplaySurface(
                    media: media,
                    fallbackImage: image,
                    fittedFrame: rect,
                    chromeHidden: false
                )
            }
            .accessibilityLabel("JPEG XL picture")
                .navigationTitle(title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    if let onRestoreOrExport {
                        ToolbarItem(placement: .bottomBar) {
                            Button(restoreLabel, systemImage: "arrow.uturn.backward") {
                                onRestoreOrExport()
                            }
                            .accessibilityHint(info?.hasJPEGReconstruction == true
                                ? "Exports the original JPEG file."
                                : "Exports a lossless PNG copy.")
                            .accessibilityIdentifier("jxl-viewer-restore")
                        }
                    }
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done", systemImage: "checkmark") { dismiss() }
                            .accessibilityHint("Closes this image viewer.")
                    }
                }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-viewer")
    }
}

/// The conversion floating in a glass capsule over the foot of the library.
struct JXLProgressCapsule: View {
    @ObservedObject var queue: JXLConversionQueue

    var body: some View {
        JXLProgressAccessory(queue: queue)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .glassEffect(.regular, in: .capsule)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
    }
}

/// The conversion as it happens, in the accessory above the tab bar, like Now Playing in Music.
struct JXLProgressAccessory: View {
    @ObservedObject var queue: JXLConversionQueue
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let totals = JXLTotals(items: queue.items)
        HStack(spacing: 12) {
            if totals.waiting > 0 {
                // The ring is the photo being converted, the same ring as on its square. The number counts down.
                Gauge(value: totals.currentProgress) {
                    EmptyView()
                }
                .gaugeStyle(.accessoryCircularCapacity)
                .tint(.accentColor)
                .scaleEffect(0.5)
                .frame(width: 28, height: 28)
                .accessibilityLabel("Current photo progress")
                Text("Converting \(JXLWords.photos(totals.waiting))")
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .contentTransition(reduceMotion ? .identity : .numericText(countsDown: true))
                Spacer(minLength: 0)
                if queue.requiresHoldToStop {
                    JXLHoldToStopButton(queue: queue)
                } else {
                    Button {
                        _ = queue.stopFromTap()
                    } label: {
                        Image(systemName: "stop.fill")
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .hoverEffect(.highlight)
                    .accessibilityLabel("Stop")
                    .accessibilityHint("Stops converting remaining photos and removes waiting items.")
                    .accessibilityIdentifier("jxl-stop")
                }
            } else if totals.converted > 0 {
                Image(systemName: "checkmark.circle.fill")
                    .font(.title3)
                    .foregroundStyle(.green)
                VStack(alignment: .leading, spacing: 0) {
                    Text("\(JXLWords.photos(totals.converted)) in JPEG XL")
                        .font(.subheadline.weight(.semibold))
                    Text("\(JXLWords.bytes(totals.savedBytes)) saved")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            } else {
                Image(systemName: "sparkles")
                    .foregroundStyle(.tint)
                Text("Add photos to make them smaller")
                    .font(.subheadline)
                Spacer(minLength: 0)
            }
        }
        // The bar keeps one height, like the tab bar under it: one line each, and type stops growing at bar size.
        .lineLimit(1)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .padding(.horizontal, 16)
        .accessibilityElement(children: totals.waiting > 0 ? .contain : .combine)
        .accessibilityIdentifier("jxl-progress")
        .animation(reduceMotion ? nil : .smooth, value: totals)
    }
}

/// The accessory steps aside while a photo fills the screen (its own bar takes the bottom). iOS 26.1 can switch it off;
/// on 26.0 it stays.
private struct JXLPressTrackingButtonStyle: ButtonStyle {
    @Binding var isPressed: Bool

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .onChange(of: configuration.isPressed, initial: true) { _, pressed in
                if isPressed != pressed {
                    isPressed = pressed
                }
            }
    }
}

private struct JXLHoldToStopButton: View {
    @ObservedObject var queue: JXLConversionQueue
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isButtonPressing = false
    @GestureState private var isGesturePressing = false
    @State private var holdProgress: Double = 0
    @State private var holdTask: Task<Void, Never>?
    @State private var didCompleteHold = false
    @State private var pressFeedbackTrigger = 0
    @State private var completeFeedbackTrigger = 0

    private var isActivelyPressed: Bool {
        isButtonPressing || isGesturePressing
    }

    var body: some View {
        Button {
            _ = queue.stopFromTap()
        } label: {
            ZStack {
                if isActivelyPressed || holdProgress > 0 {
                    Circle()
                        .stroke(Color.primary.opacity(0.16), lineWidth: 2.5)
                        .frame(width: 30, height: 30)
                    Circle()
                        .trim(from: 0, to: holdProgress)
                        .stroke(
                            Color.accentColor,
                            style: StrokeStyle(lineWidth: 2.5, lineCap: .round)
                        )
                        .rotationEffect(.degrees(-90))
                        .frame(width: 30, height: 30)
                        .transaction { tx in
                            if isActivelyPressed {
                                tx.animation = nil
                            }
                        }
                }
                Image(systemName: "stop.fill")
                    .foregroundStyle(.tint)
                    .scaleEffect(!reduceMotion && isActivelyPressed ? 0.88 : 1.0)
                    .animation(reduceMotion ? nil : .easeOut(duration: 0.12), value: isActivelyPressed)
            }
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(JXLPressTrackingButtonStyle(isPressed: $isButtonPressing))
        .simultaneousGesture(
            DragGesture(minimumDistance: 0)
                .updating($isGesturePressing) { _, state, _ in
                    state = true
                }
        )
        .hoverEffect(.highlight)
        .sensoryFeedback(.impact(weight: .light), trigger: pressFeedbackTrigger)
        .sensoryFeedback(.impact(weight: .medium), trigger: completeFeedbackTrigger)
        .accessibilityLabel("Stop")
        .accessibilityValue(holdProgress > 0 ? "\(Int((holdProgress * 100).rounded())) percent" : "")
        .accessibilityHint("Press and hold to stop converting remaining photos and remove waiting items.")
        .accessibilityAction(named: "Stop") {
            queue.stopFromCompletedHold()
        }
        .accessibilityIdentifier("jxl-stop")
        .onChange(of: isActivelyPressed) { _, pressing in
            handlePressChange(pressing)
        }
        .onDisappear {
            cancelHold(resetImmediately: true)
        }
    }

    private func handlePressChange(_ pressing: Bool) {
        if pressing {
            holdTask?.cancel()
            didCompleteHold = false
            pressFeedbackTrigger += 1
            let startUptime = ProcessInfo.processInfo.systemUptime
            holdTask = Task { @MainActor in
                while !Task.isCancelled {
                    let elapsed = ProcessInfo.processInfo.systemUptime - startUptime
                    holdProgress = JXLHoldToStopPolicy.progress(forElapsed: elapsed)
                    if JXLHoldToStopPolicy.isComplete(forElapsed: elapsed) {
                        didCompleteHold = true
                        completeFeedbackTrigger += 1
                        queue.stopFromCompletedHold()
                        break
                    }
                    try? await Task.sleep(for: .milliseconds(16))
                }
            }
        } else {
            cancelHold(resetImmediately: reduceMotion || didCompleteHold)
        }
    }

    private func cancelHold(resetImmediately: Bool) {
        holdTask?.cancel()
        holdTask = nil
        if resetImmediately {
            holdProgress = 0
        } else {
            withAnimation(.easeOut(duration: 0.16)) {
                holdProgress = 0
            }
        }
    }
}

struct JXLAccessory<Accessory: View>: ViewModifier {
    let enabled: Bool
    @ViewBuilder let accessory: () -> Accessory

    func body(content: Content) -> some View {
        if #available(iOS 26.1, *) {
            content.tabViewBottomAccessory(isEnabled: enabled, content: accessory)
        } else {
            content.tabViewBottomAccessory(content: accessory)
        }
    }
}
