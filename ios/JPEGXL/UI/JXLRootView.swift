// SPDX-License-Identifier: MIT
// The app's frame: Library, Animated, Scene, and Glitch as system tabs (a sidebar on iPad), the conversion in a Liquid Glass accessory
// above the tab bar, the photo picker and Files, then the Convert sheet with its two choices and the Large image sheet when needed.
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

enum JXLSection: Hashable {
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
    case files([URL])
    case sample(Int)
    case reconvert([String])

    /// A folder counts the images inside it. Nil only when a folder cannot be read.
    var count: Int? {
        switch self {
        case .photos(let results): return results.count
        case .files(let urls): return JXLFilesService.supportedImageCount(in: urls)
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

    @State private var section: JXLSection = .library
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
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass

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
            if args.contains("-JXLSampleMaker") || args.contains("-JXLSampleMakerVideo") {
                section = .animated
            } else if args.contains("-JXLSampleGlitch") {
                section = .glitch
            } else if args.contains("-JXLSampleScene") || args.contains("-JXLSampleSceneDir") || args.contains("-JXLSampleSceneEmpty") {
                section = .scene
            }
            if args.contains("-JXLSampleViewerAnimated") || args.contains("-JXLSampleViewerHDR") {
                JXLViewerSampleSeeder.seedIfRequested(into: convertVM)
            }
            #endif
        }
        .preferredColorScheme(debugColorScheme)
        .task {
            #if DEBUG
            applyDebugWindowStyle()
            if JXLSampleLibrary.showsLargePhotoConvertSheet {
                try? await Task.sleep(for: .milliseconds(800))
                if let url = JXLSampleLibrary.makeSampleLargePhotoURL() {
                    let pick = JXLPendingPick.files([url])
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
            choosePhotos: { pending = nil; showingPhotoPicker = true },
            openFiles: { pending = nil; showingFileImporter = true },
            pasteImages: {
                let urls = convertVM.stagePasteboardImages()
                guard !urls.isEmpty else { return }
                let pick = JXLPendingPick.files(urls)
                pending = pick
                convertOffer = JXLConvertOffer(pick: pick)
            },
            handleDroppedURLs: { urls in
                guard !urls.isEmpty else { return }
                if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
                    convertVM.handleImportedURLs(urls)
                } else {
                    let pick = JXLPendingPick.files(urls)
                    pending = pick
                    convertOffer = JXLConvertOffer(pick: pick)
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
        TabView(selection: $section) {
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
            guard case .success(let urls) = result, !urls.isEmpty else { return }
            if urls.count == 1, urls[0].pathExtension.lowercased() == "jxl" {
                convertVM.handleImportedURLs(urls)
            } else if urls.allSatisfy({ $0.pathExtension.lowercased() == "jxl" }) {
                convertVM.handleImportedURLs(urls)
            } else {
                let pick = JXLPendingPick.files(urls)
                pending = pick
                convertOffer = JXLConvertOffer(pick: pick)
            }
        }
        .fileExporter(
            isPresented: $convertVM.isPresentingFileExporter,
            document: convertVM.exportDocument,
            contentType: convertVM.exportContentType,
            defaultFilename: convertVM.exportFilename
        ) { result in
            if case .failure(let error) = result {
                convertVM.statusMessage = "Export failed: \(error.localizedDescription)"
                convertVM.problem = convertVM.statusMessage
            }
        }
    }

    private func offerConvertSheet() {
        if let pending { convertOffer = JXLConvertOffer(pick: pending) }
    }

    private func convert() {
        confirmedPick = pending
        pending = nil
        convertOffer = nil
    }

    private func runConfirmedPickIfNeeded() {
        guard let chosen = confirmedPick else { return }
        confirmedPick = nil
        switch chosen {
        case .photos(let results):
            convertVM.handlePickedPhotos(results)
        case .files(let urls):
            convertVM.handleImportedURLs(urls)
        case .sample(let count):
            JXLSampleLibrary.enqueueSamples(count: count, into: convertVM)
        case .reconvert(let ids):
            _ = convertVM.submitReconvert(ids: ids)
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
                Button {
                    queue.stop()
                } label: {
                    Image(systemName: "stop.fill")
                }
                .accessibilityLabel("Stop")
                .accessibilityHint("Stops converting remaining photos and removes waiting items.")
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
