// SPDX-License-Identifier: MIT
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

struct JXLConvertOffer: Identifiable {
    let id = UUID()
    let pick: JXLPendingPick
}

enum JXLPendingPick {
    case photos([PHPickerResult])
    case files([URL], precounted: Int? = nil, isPrecounted: Bool = false, ephemeralDirectories: [URL] = [], scopeLease: JXLSecurityScopeLease? = nil)
    case reconvert([String])

    var count: Int? {
        switch self {
        case .photos(let results): return results.count
        case .files(_, let precounted, _, _, _):
            return precounted
        case .reconvert(let ids): return ids.count
        }
    }
}

struct FullQualityPhotoPickerSheet: UIViewControllerRepresentable {
    let selectionLimit: Int
    var filter: PHPickerFilter = .images
    let onFinish: ([PHPickerResult]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        let config = JXLPhotosService.makeFullQualityPickerConfiguration(
            selectionLimit: selectionLimit,
            filter: filter
        )
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_ uiViewController: PHPickerViewController, context: Context) {}

    func makeCoordinator() -> Coordinator {
        Coordinator(onFinish: onFinish)
    }

    @MainActor
    final class Coordinator: NSObject, PHPickerViewControllerDelegate {
        let onFinish: ([PHPickerResult]) -> Void
        init(onFinish: @escaping ([PHPickerResult]) -> Void) {
            self.onFinish = onFinish
        }
        func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
            picker.dismiss(animated: !JXLReduceMotion.shared.isEnabled)
            onFinish(results)
        }
    }
}

struct JXLRootView: View {
    @Bindable var convertVM: JXLConvertViewModel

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
    @State private var makerVM = JXLAnimationMakerViewModel()
    @State private var glitchVM = JXLGlitchViewModel()
    @State private var sceneVM = JXLSceneViewModel()
    @State private var showingPhotoPicker = false
    @State private var showingFileImporter = false
    @State private var pending: JXLPendingPick?
    @State private var confirmedPick: JXLPendingPick?
    @State private var convertOffer: JXLConvertOffer?
    @State private var photoOpen = false
    @State private var pendingProtectionID = UUID()
    @Environment(\.jxlTestEnvironment) private var testEnvironment
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        withFiles
        .alert("Couldn\u{2019}t finish", isPresented: Binding(
            get: { convertVM.problem != nil },
            set: { if !$0 { convertVM.problem = nil } }
        ), presenting: convertVM.problem) { _ in
            Button("OK", role: .cancel) {}
        } message: { problem in
            Text(problem)
        }
        .sensoryFeedback(trigger: JXLTotals(items: convertVM.queue.items)) { (before: JXLTotals, after: JXLTotals) -> SensoryFeedback? in
            before.waiting > 0 && after.waiting == 0 && after.converted > before.converted ? .success : nil
        }
        .onAppear {
            #if DEBUG
            if let nextSection = JXLUITestLaunchSupport.handleOnAppear(
                launch: testEnvironment.launch,
                convertVM: convertVM,
                alreadyReset: didApplyLaunchSectionReset
            ) {
                sectionRaw = nextSection.rawValue
            }
            didApplyLaunchSectionReset = true
            #endif
        }
        .preferredColorScheme(debugColorScheme)
        .task {
            if scenePhase == .active {
                JPEGXLApp.activateForegroundSessionIfNeeded()
            }
            #if DEBUG
            JXLUITestLaunchSupport.applyWindowStyle(for: testEnvironment.launch)
            if let pick = await JXLUITestLaunchSupport.prepareLaunchPick(for: testEnvironment.launch) {
                pending = pick
                convertOffer = JXLConvertOffer(pick: pick)
            }
            #endif
        }
        .overlay(alignment: .topLeading) {
            #if DEBUG
            if testEnvironment.launch.uiTestMode {
                JXLUITestHarness()
            }
            #endif
        }
    }

    private var library: some View {
        JXLLibraryScreen(
            convertVM: convertVM,
            photoOpen: $photoOpen,
            choosePhotos: { discardPendingEphemeralPick(); showingPhotoPicker = true },
            openFiles: { discardPendingEphemeralPick(); showingFileImporter = true },
            pasteImages: {
                Task {
                    let urls = await convertVM.stagePastedFiles()
                    guard !urls.isEmpty else { return }
                    let dirs = Array(Set(urls.map { $0.deletingLastPathComponent() }))
                    presentFilesConvertOffer(urls, precounted: urls.count, ephemeralDirectories: dirs)
                }
            },
            handleDroppedURLs: { urls in
                guard !urls.isEmpty else { return }
                let dirs = Array(Set(urls.map { $0.deletingLastPathComponent() }))
                if urls.allSatisfy({ $0.pathExtension.lowercased() == "jxl" }) {
                    Task {
                        await convertVM.handleImportedURLsAsync(urls, ephemeralSourceDirectories: dirs)
                        Self.removeEphemeralStagingDirectories(dirs)
                    }
                } else {
                    Task { await presentFilesConvertOfferAsync(urls, ephemeralDirectories: dirs) }
                }
            },
            reconvertIDs: { ids in
                guard convertVM.hasReconvertableSource(for: ids) else { return }
                let pick = JXLPendingPick.reconvert(ids)
                pending = pick
                convertOffer = JXLConvertOffer(pick: pick)
            }
        )
    }

    private var converting: Bool { section == .library && !photoOpen && JXLTotals(items: convertVM.queue.items).waiting > 0 }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        .tabBarMinimizeBehavior(reduceMotion ? .never : .onScrollDown)
    }

    @ViewBuilder private var withAccessory: some View {
        tabs
        .modifier(JXLAccessory(enabled: converting) {
            JXLProgressAccessory(queue: convertVM.queue)
        })
    }

    private var withSheets: some View {
        withAccessory
        .sheet(isPresented: $showingPhotoPicker, onDismiss: offerConvertSheet) {
            FullQualityPhotoPickerSheet(selectionLimit: 0, filter: .any(of: [.images, .videos])) { results in
                if !results.isEmpty { pending = .photos(results) }
            }
            .ignoresSafeArea()
            .presentationDetents([.large])
            .presentationSizing(.page)
            .presentationBackground(Color(.systemBackground))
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
            if convertVM.pendingLargePhotoPrompt == nil { convertVM.cancelPendingLargePhotoPrompt() }
        }) { prompt in
            JXLLargePhotoSheet(
                prompt: prompt,
                wide: horizontalSizeClass == .regular,
                convertVM: convertVM
            )
        }
        .sheet(
            isPresented: Binding(
                get: { convertVM.decodedPreviewImage != nil },
                set: {
                    if !$0 {
                        convertVM.dismissJPEGXLViewer()
                        convertVM.decodedViewedMedia = nil
                    }
                }
            ),
            onDismiss: {
                convertVM.flushPendingExporterAfterViewerDismiss()
            }
        ) {
            if let image = convertVM.decodedPreviewImage {
                JXLViewerSheet(
                    image: image,
                    info: convertVM.decodedHeaderInfo,
                    media: convertVM.decodedViewedMedia,
                    onRestoreOrExport: { convertVM.restoreFromOpenedJXL() },
                    onExportPNG: { convertVM.exportPNGFromOpenedJXL() },
                    onSaveToPhotos: { await convertVM.saveOpenedJXLToPhotos() }
                )
            }
        }
    }

    private var withFiles: some View {
        withSheets
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: JXLUTType.libraryFileImportTypes,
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
                    let msg = String(localized: "File import failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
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
                    convertVM.statusMessage = String(localized: "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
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
        JXLConvertViewModel.removeTransientIntakeDirectories(dirs)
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
                await convertVM.handleImportedURLsAsync(urls, ephemeralSourceDirectories: dirs)
                Self.removeEphemeralStagingDirectories(dirs)
            }
        case .reconvert(let ids):
            Task { _ = await convertVM.submitReconvertAsync(ids: ids) }
        }
    }

    private var debugColorScheme: ColorScheme? {
        #if DEBUG
        return JXLUITestLaunchSupport.colorScheme(for: testEnvironment.launch)
        #else
        return nil
        #endif
    }
}

struct JXLViewerSheet: View {
    let image: UIImage
    let info: JXLHeaderInfo?
    var media: JXLViewedMedia? = nil
    var onRestoreOrExport: (() -> Void)? = nil
    var onExportPNG: (() -> Void)? = nil
    var onSaveToPhotos: (@MainActor () async -> Bool)? = nil
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var zoomScale: CGFloat = 1.0
    @State private var committedZoomScale: CGFloat = 1.0
    @State private var panOffset: CGSize = .zero
    @State private var committedPanOffset: CGSize = .zero
    @State private var savingToPhotos = false
    @State private var savedToPhotos = false

    private var title: String {
        info.map { "\($0.width) \u{00D7} \($0.height)" } ?? "JPEG XL"
    }

    private var restoreLabel: String {
        info?.hasJPEGReconstruction == true ? String(localized: "Restore Original JPEG") : String(localized: "Save PNG")
    }

    var body: some View {
        NavigationStack {
            GeometryReader { geo in
                let baseFrame = JXLZoomViewportMath.fittedFrame(
                    for: CGSize(width: max(1, image.size.width), height: max(1, image.size.height)),
                    in: geo.size
                )
                let rect = JXLZoomViewportMath.zoomedFrame(
                    baseFrame: baseFrame,
                    scale: zoomScale,
                    panOffset: panOffset,
                    in: geo.size
                )
                ZStack {
                    Color(.systemBackground).ignoresSafeArea()
                    JXLMediaDisplaySurface(
                        media: media,
                        fallbackImage: image,
                        fittedFrame: rect,
                        chromeHidden: false
                    )
                }
                .contentShape(Rectangle())
                .onTapGesture(count: 2) {
                    toggleDoubleTapZoom()
                }
                .gesture(
                    JXLPinchRecognizer(
                        onChange: { magnification in
                            let nextScale = min(6.0, max(1.0, committedZoomScale * magnification))
                            zoomScale = nextScale
                            panOffset = clampedPanOffset(committedPanOffset, baseFrame: baseFrame, scale: nextScale, in: geo.size)
                        },
                        onEnd: {
                            committedZoomScale = zoomScale
                            if zoomScale <= 1.01 {
                                zoomScale = 1.0
                                committedZoomScale = 1.0
                                panOffset = .zero
                                committedPanOffset = .zero
                            } else {
                                panOffset = clampedPanOffset(panOffset, baseFrame: baseFrame, scale: zoomScale, in: geo.size)
                                committedPanOffset = panOffset
                            }
                        }
                    )
                )
                .finishingGesture(
                    DragGesture(minimumDistance: 8)
                        .onChanged { value in
                            guard zoomScale > 1.01 else { return }
                            let candidate = CGSize(
                                width: committedPanOffset.width + value.translation.width,
                                height: committedPanOffset.height + value.translation.height
                            )
                            panOffset = clampedPanOffset(candidate, baseFrame: baseFrame, scale: zoomScale, in: geo.size)
                        },
                    including: zoomScale > 1.01 ? .all : .subviews
                ) {
                    if zoomScale > 1.01 {
                        committedPanOffset = panOffset
                    }
                }
                .accessibilityAction(named: zoomScale > 1.05 ? "Reset zoom" : "Zoom in") {
                    toggleDoubleTapZoom()
                }
            }
            .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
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
                if info?.hasJPEGReconstruction == true, info?.isAnimated != true, let onExportPNG {
                    ToolbarItem(placement: .bottomBar) {
                        Button("Save PNG", systemImage: "photo") {
                            onExportPNG()
                        }
                        .accessibilityIdentifier("jxl-viewer-save-png")
                    }
                }
                if onRestoreOrExport != nil && onSaveToPhotos != nil {
                    ToolbarSpacer(.flexible, placement: .bottomBar)
                }
                if let onSaveToPhotos {
                    ToolbarItem(placement: .bottomBar) {
                        Button {
                            guard !savingToPhotos, !savedToPhotos else { return }
                            savingToPhotos = true
                            Task {
                                if await onSaveToPhotos() {
                                    savedToPhotos = true
                                }
                                savingToPhotos = false
                            }
                        } label: {
                            Label("Save to Photos", systemImage: savedToPhotos ? "checkmark" : "square.and.arrow.down")
                        }
                        .disabled(savingToPhotos || savedToPhotos)
                        .accessibilityValue(savedToPhotos ? String(localized: "Saved") : (savingToPhotos ? String(localized: "Saving") : ""))
                        .accessibilityHint("Saves this JPEG XL image to your Photos library.")
                        .accessibilityIdentifier("jxl-viewer-save-photos")
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") { dismiss() }
                        .accessibilityHint("Closes this image viewer.")
                }
            }
        }
        .presentationDetents([.large])
        .presentationSizing(.page)
        .presentationBackground(Color(.systemBackground))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-viewer")
    }

    private func toggleDoubleTapZoom() {
        let nextScale: CGFloat = zoomScale > 1.05 ? 1.0 : 2.5
        let applyZoom = {
            zoomScale = nextScale
            committedZoomScale = nextScale
            panOffset = .zero
            committedPanOffset = .zero
        }
        if reduceMotion {
            applyZoom()
        } else {
            withAnimation(.spring(duration: 0.28)) { applyZoom() }
        }
    }

    private func clampedPanOffset(_ offset: CGSize, baseFrame: CGRect, scale: CGFloat, in container: CGSize) -> CGSize {
        JXLZoomViewportMath.clampedPanOffset(offset, baseFrame: baseFrame, scale: scale, in: container)
    }
}

struct JXLProgressRing: View {
    let progress: Double
    let scale: Double
    let size: Double

    var body: some View {
        Group {
            if progress > 0.01 {
                Gauge(value: progress) { EmptyView() }
                    .gaugeStyle(.accessoryCircularCapacity)
                    .tint(.accentColor)
                    .scaleEffect(scale)
            } else {
                ProgressView()
                    .controlSize(.small)
            }
        }
        .frame(width: size, height: size)
    }
}

struct JXLProgressCapsule: View {
    var queue: JXLConversionQueue

    var body: some View {
        JXLProgressAccessory(queue: queue)
            .padding(.horizontal, 20)
            .padding(.vertical, 12)
            .glassEffect(.regular, in: .capsule)
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
    }
}

struct JXLProgressAccessory: View {
    var queue: JXLConversionQueue
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let totals = JXLTotals(items: queue.items)
        let showingHoldHint = queue.showingHoldToStopHint
        HStack(spacing: 12) {
            if totals.waiting > 0 {
                JXLProgressRing(progress: totals.currentProgress, scale: 0.5, size: 28)
                .accessibilityLabel("Current photo progress")
                Text(showingHoldHint ? "Hold Stop to cancel" : "Converting \(totals.waiting) photos")
                    .font(.subheadline.weight(.semibold))
                    .monospacedDigit()
                    .contentTransition(reduceMotion || showingHoldHint ? .identity : .numericText(countsDown: true))
                Spacer(minLength: 0)
                if queue.requiresHoldToStop {
                    JXLHoldToStopButton(queue: queue, onShortTapBlocked: flashHoldHint)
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
                Spacer(minLength: 0)
            } else {
                Image(systemName: "sparkles")
                    .foregroundStyle(.tint)
                Text("Add photos to make them smaller")
                    .font(.subheadline)
                Spacer(minLength: 0)
            }
        }
        .lineLimit(1)
        .dynamicTypeSize(...DynamicTypeSize.xLarge)
        .padding(.horizontal, 16)
        .accessibilityElement(children: totals.waiting > 0 ? .contain : .combine)
        .accessibilityIdentifier("jxl-progress")
        .animation(reduceMotion ? nil : .smooth, value: totals.waiting)
        .animation(reduceMotion ? nil : .smooth, value: totals.converted)
        .onChange(of: totals.waiting) { _, waiting in
            if waiting == 0 {
                queue.clearHoldToStopHint()
            }
        }
    }

    private func flashHoldHint() {
        queue.flashHoldToStopHint()
        if UIAccessibility.isVoiceOverRunning {
            UIAccessibility.post(notification: .announcement, argument: String(localized: "Hold Stop to cancel"))
        }
    }
}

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
    var queue: JXLConversionQueue
    var onShortTapBlocked: (() -> Void)? = nil
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var isButtonPressing = false
    @GestureState private var isGesturePressing = false
    @State private var holdProgress: Double = 0
    @State private var holdTask: Task<Void, Never>?
    @State private var didCompleteHold = false
    @State private var lastShortTapNotifiedUptime: TimeInterval?
    @State private var pressFeedbackTrigger = 0
    @State private var completeFeedbackTrigger = 0

    private var isActivelyPressed: Bool {
        isButtonPressing || isGesturePressing
    }

    var body: some View {
        Button {
            if !didCompleteHold && !queue.stopFromTap() {
                notifyShortTapBlockedIfNeeded()
            }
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
            if !didCompleteHold && queue.requiresHoldToStop {
                notifyShortTapBlockedIfNeeded()
            }
            cancelHold(resetImmediately: reduceMotion || didCompleteHold)
        }
    }

    private func notifyShortTapBlockedIfNeeded() {
        let now = ProcessInfo.processInfo.systemUptime
        guard JXLHoldToStopPolicy.shouldNotifyShortTap(now: now, lastNotified: lastShortTapNotifiedUptime) else {
            return
        }
        lastShortTapNotifiedUptime = now
        onShortTapBlocked?()
    }

    private func cancelHold(resetImmediately: Bool) {
        holdTask?.cancel()
        holdTask = nil
        if resetImmediately || reduceMotion {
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
