// SPDX-License-Identifier: MIT
// Native iOS 26 Liquid Glass Animation Maker (`Animated` tab):
// photos, GIF/APNG/WebP animations, or AVFoundation video clips edited on a tactile frame strip
// and encoded into animated JPEG XL by rapier-jxl (`./jpegxl/animation.mjs`).
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

struct JXLMediaPickerSheet: UIViewControllerRepresentable {
    let onFinish: ([PHPickerResult]) -> Void

    func makeUIViewController(context: Context) -> PHPickerViewController {
        var config = PHPickerConfiguration(photoLibrary: .shared())
        config.selectionLimit = 0
        config.selection = .ordered
        config.filter = .any(of: [.images, .videos])
        config.preferredAssetRepresentationMode = .current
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

struct JXLAnimationMakerScreen: View {
    @ObservedObject var makerVM: JXLAnimationMakerViewModel

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var containerWidth: CGFloat = 1024
    @State private var showingMediaPicker = false
    @State private var showingFileImporter = false
    @State private var showingAdvanced = false
    @State private var multiSelectMode = false
    @State private var showingAfterPreview = true
    @State private var cellFrames: [Int: CGRect] = [:]
    @State private var dragSnapshot: [JXLMakerFrame]?
    @Environment(\.displayScale) private var displayScale
    @State private var stripPrefetcher = JXLMakerStripPrefetcher()
    @State private var reorderFeedbackTick = 0
    @State private var savingToPhotos = false
    @State private var savedPhotoTick = 0

    var body: some View {
        NavigationStack {
            contentLayout
                .navigationTitle("Animated")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { makerToolbar }
        }
        .sheet(isPresented: $showingMediaPicker) {
            JXLMediaPickerSheet { picked in
                if !picked.isEmpty {
                    makerVM.importPickedPhotoOrVideoResults(picked)
                }
            }
            .ignoresSafeArea()
        }
        .sheet(item: $makerVM.pendingClip, onDismiss: {
            makerVM.dismissPendingClipIfUnsettled()
        }) { clip in
            JXLVideoTrimSheet(
                candidate: clip,
                prepareSession: { try await makerVM.prepareVideoTrimSession(for: clip) },
                releaseSession: { id in await makerVM.releaseVideoTrimSession(id: id) },
                onCancel: { makerVM.cancelVideoClip() },
                onConfirm: { choice in
                    makerVM.confirmVideoTrim(choice)
                }
            )
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: JXLUTType.makerFileImportTypes,
            allowsMultipleSelection: true
        ) { res in
            if case .success(let urls) = res, !urls.isEmpty {
                makerVM.importFileURLs(urls)
            }
        }
        .fileExporter(
            isPresented: $makerVM.isPresentingExporter,
            document: makerVM.exportDocument,
            contentType: JXLUTType.jpegXL,
            defaultFilename: makerVM.result?.outputFilename ?? "Animation.jxl"
        ) { res in
            if case .failure(let error) = res, !JXLUserErrorFormatter.isUserCanceled(error) {
                makerVM.problemText = "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
        .alert(
            "Couldn\u{2019}t finish",
            isPresented: Binding(
                get: { makerVM.problemText != nil },
                set: { if !$0 { makerVM.problemText = nil } }
            ),
            presenting: makerVM.problemText
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { msg in
            Text(msg)
        }
        .onDrop(of: [.fileURL, .folder, .image, .movie, .audiovisualContent, JXLUTType.jpegXL], isTargeted: nil) { providers in
            guard !providers.isEmpty else { return false }
            Task {
                let staged = await JXLDropStager.stageProviders(providers, allowVideo: true)
                guard !staged.urls.isEmpty else { return }
                makerVM.importDroppedStagedURLs(staged.urls, cleanupDirectory: staged.stagingDirectory)
            }
            return true
        }
        .onAppear {
            makerVM.loadDebugSampleIfRequested()
        }
        .onChange(of: makerVM.result) { _, newResult in
            if newResult != nil {
                showingAfterPreview = true
            }
        }
        .onGeometryChange(for: CGFloat.self) { geo in
            geo.size.width
        } action: { width in
            if width > 0 {
                containerWidth = width
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-maker-screen")
    }

    @ViewBuilder private var contentLayout: some View {
        if makerVM.frames.isEmpty && !makerVM.isWorking {
            emptyState
        } else if horizontalSizeClass == .regular && containerWidth >= 680 && !dynamicTypeSize.isAccessibilitySize && !makerVM.frames.isEmpty {
            wideWorkspace
        } else {
            narrowWorkspace
        }
    }

    // MARK: - Empty State

    private var emptyState: some View {
        ViewThatFits(in: .vertical) {
            emptyBody
            ScrollView {
                emptyBody
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private var emptyBody: some View {
        VStack(spacing: 18) {
            Image(systemName: "film.stack")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text("Animated JPEG XL")
                .font(.title.weight(.bold))
                .multilineTextAlignment(.center)
            Text("Turn photos, GIFs, APNGs, WebPs or a video into one smaller animated JPEG XL.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 340)
            if !makerVM.statusText.isEmpty {
                Text(makerVM.statusText)
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
            }
            GlassEffectContainer(spacing: 12) {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) { intakeButtons }
                    VStack(spacing: 12) { intakeButtons }
                }
                .controlSize(.large)
            }
            .padding(.top, 6)
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var intakeButtons: some View {
        Button("Choose Photos", systemImage: "photo.on.rectangle") {
            showingMediaPicker = true
        }
        .buttonStyle(.glassProminent)
        .accessibilityHint("Picks photos, animations, or videos from your library.")
        .accessibilityIdentifier("jxl-maker-choose-photos")

        Button("Open Files", systemImage: "folder") {
            showingFileImporter = true
        }
        .buttonStyle(.glass)
        .accessibilityHint("Picks images, animations, videos, or folders from Files.")
        .accessibilityIdentifier("jxl-maker-open-files")
    }

    // MARK: - Narrow & Wide Workspaces

    private var narrowWorkspace: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                previewCard
                stripSection
                coreControlsSection
                advancedSection
            }
            .padding(.horizontal, 16)
            .padding(.top, 10)
            .padding(.bottom, 24)
        }
        .safeAreaInset(edge: .bottom) {
            bottomActionBar
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
        }
    }

    private var wideWorkspace: some View {
        HStack(alignment: .top, spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    previewCard
                    stripSection
                }
                .padding(20)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    coreControlsSection
                    advancedSection
                }
                .padding(20)
            }
            .safeAreaInset(edge: .bottom) {
                bottomActionBar
                    .padding(.horizontal, 20)
                    .padding(.bottom, 12)
            }
            .frame(width: 380)
        }
    }

    // MARK: - Preview Stage (`Before` & `JPEG XL`)

    private var previewCard: some View {
        VStack(spacing: 10) {
            if makerVM.result != nil {
                Picker("Preview", selection: $showingAfterPreview) {
                    Text("Before").tag(false)
                    Text("JPEG XL").tag(true)
                }
                .modifier(JXLAdaptiveSegmentedPickerStyle())
                .accessibilityHint("Switches the preview between source frames and the encoded animated JPEG XL.")
                .accessibilityIdentifier("jxl-maker-preview-picker")
            }

            ZStack {
                RoundedRectangle(cornerRadius: 24)
                    .fill(Color(.secondarySystemBackground))
                    .overlay {
                        if colorSchemeContrast == .increased {
                            RoundedRectangle(cornerRadius: 24)
                                .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                        }
                    }
                if showingAfterPreview, let result = makerVM.result {
                    JXLFilePlaybackView(fileURL: result.fileURL)
                        .clipShape(RoundedRectangle(cornerRadius: 20))
                        .padding(8)
                        .accessibilityIdentifier("jxl-maker-preview-canvas")
                } else if !makerVM.previewFrames.isEmpty {
                    JXLMakerLoopingCanvas(
                        frames: makerVM.frames,
                        settings: makerVM.settings
                    )
                    .clipShape(RoundedRectangle(cornerRadius: 20))
                    .padding(8)
                    .accessibilityIdentifier("jxl-maker-preview-canvas")
                } else {
                    ProgressView()
                }
            }
            .frame(height: horizontalSizeClass == .regular ? 320 : 230)

            HStack {
                if showingAfterPreview, let _ = makerVM.result {
                    Text(makerVM.afterCaption)
                        .font(.footnote.weight(.medium).monospacedDigit())
                        .foregroundStyle(.primary)
                        .accessibilityIdentifier("jxl-maker-after-note")
                } else if !makerVM.beforeCaption.isEmpty {
                    Text(makerVM.beforeCaption)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("jxl-maker-before-note")
                }
                Spacer(minLength: 0)
                if !makerVM.summaryText.isEmpty {
                    Text(makerVM.summaryText)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("jxl-maker-summary")
                }
            }
        }
    }

    // MARK: - Tactile Frame Strip

    private var stripSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Frames")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Button(multiSelectMode ? "Done Selecting" : "Select Multiple") {
                    multiSelectMode.toggle()
                }
                .font(.caption.weight(.semibold))
                .buttonStyle(.glass)
                .controlSize(.small)
                .accessibilityHint("Toggles selecting multiple frames at once.")
            }

            ScrollViewReader { proxy in
                ZStack {
                    VStack(spacing: 4) {
                        Color.clear.frame(width: 1, height: 74)
                        Text("100 ms").font(.caption2.monospacedDigit())
                    }
                    .padding(.vertical, 4)
                    .hidden()
                    .accessibilityHidden(true)

                    ScrollView(.horizontal, showsIndicators: false) {
                        LazyHStack(spacing: 8) {
                            ForEach(Array(makerVM.frames.enumerated()), id: \.element.id) { index, frame in
                                JXLMakerFrameCell(
                                    frame: frame,
                                    index: index + 1,
                                    isSelected: makerVM.selectedIDs.contains(frame.id),
                                    preparedImage: stripPrefetcher.preparedImage(for: frame.picture.id)
                                )
                                .id(frame.id)
                                .onAppear {
                                    stripPrefetcher.cellDidAppear(index: index, frames: makerVM.frames, displayScale: displayScale)
                                }
                                .onDisappear {
                                    if dragSnapshot == nil {
                                        cellFrames.removeValue(forKey: frame.id)
                                    }
                                    stripPrefetcher.cellDidDisappear(index: index, frames: makerVM.frames, displayScale: displayScale)
                                }
                            .onGeometryChange(for: CGRect.self) { geo in
                                geo.frame(in: .named("maker-strip"))
                            } action: { rect in
                                cellFrames[frame.id] = rect
                            }
                            .onTapGesture {
                                makerVM.tapFrame(frame.id, multiSelect: multiSelectMode)
                            }
                            .accessibilityAction {
                                makerVM.tapFrame(frame.id, multiSelect: multiSelectMode)
                            }
                            .accessibilityAction(named: frame.skip ? "Restore frame" : "Skip frame") {
                                makerVM.selectedIDs = [frame.id]
                                makerVM.performAction("skip")
                            }
                            .accessibilityAction(named: "Move earlier") {
                                guard index > 0 else { return }
                                makerVM.selectedIDs = [frame.id]
                                makerVM.nudgeSelected(step: -1)
                            }
                            .accessibilityAction(named: "Move later") {
                                guard index + 1 < makerVM.frames.count else { return }
                                makerVM.selectedIDs = [frame.id]
                                makerVM.nudgeSelected(step: 1)
                            }
                            .gesture(
                                LongPressGesture(minimumDuration: 0.38)
                                    .sequenced(before: DragGesture(minimumDistance: 0, coordinateSpace: .named("maker-strip")))
                                    .onChanged { value in
                                        switch value {
                                        case .first(true):
                                            if !makerVM.selectedIDs.contains(frame.id) {
                                                makerVM.selectedIDs = [frame.id]
                                                makerVM.anchorID = frame.id
                                            }
                                            if dragSnapshot == nil {
                                                dragSnapshot = makerVM.frames
                                                reorderFeedbackTick += 1
                                            }
                                        case .second(true, let drag?):
                                            guard let base = dragSnapshot else { return }
                                            let slot = targetSlot(forX: drag.location.x, in: base)
                                            makerVM.previewReorder(from: base, movingSelectedTo: slot)
                                        default:
                                            break
                                        }
                                    }
                                    .onEnded { _ in
                                        if let base = dragSnapshot {
                                            dragSnapshot = nil
                                            makerVM.commitReorderedFrames(makerVM.frames, previous: base)
                                        }
                                    }
                            )
                            .contextMenu {
                                Button(frame.skip ? "Restore" : "Skip", systemImage: frame.skip ? "eye" : "eye.slash") {
                                    makerVM.selectedIDs = [frame.id]
                                    makerVM.performAction("skip")
                                }
                                Button("Copy", systemImage: "plus.square.on.square") {
                                    makerVM.selectedIDs = [frame.id]
                                    makerVM.performAction("copy")
                                }
                                Button("Delete", systemImage: "trash", role: .destructive) {
                                    makerVM.selectedIDs = [frame.id]
                                    makerVM.performAction("remove")
                                }
                            }
                        }
                    }
                        .padding(.vertical, 4)
                    }
                    .coordinateSpace(name: "maker-strip")
                    .onDisappear {
                        stripPrefetcher.stop()
                    }
                }
                .sensoryFeedback(.selection, trigger: reorderFeedbackTick)
                .onChange(of: makerVM.anchorID) { _, id in
                    if id != 0 {
                        if reduceMotion {
                            proxy.scrollTo(id, anchor: .center)
                        } else {
                            withAnimation(.snappy) { proxy.scrollTo(id, anchor: .center) }
                        }
                    }
                }
            }
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("jxl-maker-strip")

            // Strip edit bar (`Reverse`, `Boomerang`, `Fade`, `Skip`, `Copy`, `Delete`)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    stripActionButton("Reverse", symbol: "arrow.counterclockwise", act: "reverse")
                    stripActionButton("Boomerang", symbol: "arrow.left.and.right", act: "boomerang")
                    stripActionButton("Fade", symbol: "circle.lefthalf.filled.righthalf.striped.horizontal", act: "fade")
                    stripActionButton("Skip", symbol: "eye.slash", act: "skip", disabled: makerVM.selectedIDs.isEmpty)
                    stripActionButton("Copy", symbol: "plus.square.on.square", act: "copy", disabled: makerVM.selectedIDs.isEmpty)
                    stripActionButton("Delete", symbol: "trash", act: "remove", disabled: makerVM.selectedIDs.isEmpty)
                }
            }
        }
    }

    private func stripActionButton(_ label: String, symbol: String, act: String, disabled: Bool = false) -> some View {
        Button {
            makerVM.performAction(act)
        } label: {
            Label(label, systemImage: symbol)
                .font(.footnote.weight(.medium))
        }
        .buttonStyle(.glass)
        .controlSize(.small)
        .disabled(disabled)
        .accessibilityHint(stripActionHint(for: act))
        .accessibilityIdentifier("jxl-maker-act-\(act)")
    }

    private func stripActionHint(for act: String) -> String {
        switch act {
        case "reverse": return "Reverses the order of selected frames or the whole strip."
        case "boomerang": return "Appends frames in reverse so playback bounces smoothly."
        case "fade": return "Inserts crossfade frames between consecutive pictures."
        case "skip": return "Excludes or restores the selected frames without deleting them."
        case "copy": return "Duplicates the selected frames."
        case "remove": return "Removes the selected frames from the strip."
        default: return "Applies \(act) to the frame strip."
        }
    }

    private func targetSlot(forX x: CGFloat, in baseFrames: [JXLMakerFrame]) -> Int {
        var lastVisibleBaseIndex: Int?
        for (baseIdx, f) in baseFrames.enumerated() {
            guard let rect = cellFrames[f.id] else { continue }
            if x < rect.midX {
                return baseIdx
            }
            lastVisibleBaseIndex = baseIdx
        }
        if let lastVisibleBaseIndex {
            return min(baseFrames.count, lastVisibleBaseIndex + 1)
        }
        return baseFrames.count
    }

    // MARK: - Core Controls in View (`Delay`, `Loops`, `Quality`)

    @ViewBuilder
    private var delayAndLoopsFields: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Delay")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            HStack(spacing: 6) {
                TextField("100", text: $makerVM.delayFieldText)
                    .keyboardType(.numberPad)
                    .textFieldStyle(.roundedBorder)
                    .monospacedDigit()
                    .frame(minWidth: 84, maxWidth: dynamicTypeSize.isAccessibilitySize ? 160 : 84)
                    .onSubmit { makerVM.commitDelayField() }
                    .accessibilityLabel("Delay in milliseconds")
                    .accessibilityHint("Sets frame duration in milliseconds.")
                    .accessibilityIdentifier("jxl-maker-delay")
                Text("ms")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Button("Set") { makerVM.commitDelayField() }
                    .buttonStyle(.glass)
                    .controlSize(.small)
                    .accessibilityHint("Applies the typed delay to selected frames or all frames.")
            }
        }

        VStack(alignment: .leading, spacing: 6) {
            Text("Loops")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            TextField("Forever", text: Binding(
                get: { makerVM.loopsFieldText },
                set: {
                    makerVM.loopsChosenByUser = true
                    makerVM.loopsFieldText = $0
                }
            ))
            .keyboardType(.numberPad)
            .textFieldStyle(.roundedBorder)
            .monospacedDigit()
            .frame(minWidth: 96, maxWidth: dynamicTypeSize.isAccessibilitySize ? 180 : 96)
            .accessibilityLabel("Loops")
            .accessibilityHint("Sets how many times the animation repeats, or leave empty to loop forever.")
            .accessibilityIdentifier("jxl-maker-loops")
        }
    }

    private var coreControlsSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 12) {
                    delayAndLoopsFields
                }
                VStack(alignment: .leading, spacing: 12) {
                    delayAndLoopsFields
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Quality")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Picker("Quality", selection: Binding(
                    get: { makerVM.qualityChoice },
                    set: {
                        makerVM.qualityChosenByUser = true
                        makerVM.qualityChoice = $0
                    }
                )) {
                    ForEach(JXLMakerQualityChoice.allCases) { q in
                        Text(q.label).tag(q)
                    }
                }
                .modifier(JXLAdaptiveSegmentedPickerStyle())
                .accessibilityHint("Selects visual quality for the animated JPEG XL output.")
                .accessibilityIdentifier("jxl-maker-quality")
            }
        }
        .padding(16)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
        .overlay {
            if colorSchemeContrast == .increased {
                RoundedRectangle(cornerRadius: 22)
                    .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
            }
        }
    }

    // MARK: - Collapsed `Advanced` Section

    private var advancedSection: some View {
        DisclosureGroup(isExpanded: $showingAdvanced) {
            VStack(alignment: .leading, spacing: 16) {
                // Effort 1..9 (`Fast` to `Small`)
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Effort")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        Text("\(makerVM.effort)")
                            .monospacedDigit()
                            .foregroundStyle(.secondary)
                    }
                    HStack(spacing: 10) {
                        Text("Fast")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                        Slider(
                            value: Binding(
                                get: { Double(makerVM.effort) },
                                set: { makerVM.effort = Int($0.rounded()) }
                            ),
                            in: 1...9,
                            step: 1
                        )
                        .accessibilityLabel("Effort")
                        .accessibilityValue("\(makerVM.effort)")
                        .accessibilityHint("Adjusts encoding effort from 1 for fastest speed to 9 for smaller size.")
                        Text("Small")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                }

                Divider()

                // Canvas size (`First`, `Largest`, `Smallest`)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Canvas")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Picker("Canvas", selection: $makerVM.settings.size) {
                        ForEach(JXLCanvasSizeChoice.allCases) { item in
                            Text(item.label).tag(item)
                        }
                    }
                    .modifier(JXLAdaptiveSegmentedPickerStyle())
                    .accessibilityHint("Chooses whether the canvas matches the first, largest, or smallest frame.")
                }

                // Fit (`Fit`, `Fill`, `Original`)
                VStack(alignment: .leading, spacing: 6) {
                    Text("Fit")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Picker("Fit", selection: $makerVM.settings.fit) {
                        ForEach(JXLCanvasFitChoice.allCases) { item in
                            Text(item.label).tag(item)
                        }
                    }
                    .modifier(JXLAdaptiveSegmentedPickerStyle())
                    .accessibilityHint("Chooses how frames of different proportions fit inside the canvas.")
                }

                // Align (3x3 anchor grid) + Scale (`100%`, `75%`, `50%`, `25%`)
                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 18) {
                        alignAndScaleControls
                    }
                    VStack(alignment: .leading, spacing: 14) {
                        alignAndScaleControls
                    }
                }

                Divider()

                // Range selector (`From`, `To`, `Every`, `Select`, `All`)
                VStack(alignment: .leading, spacing: 8) {
                    Text("Select Frames")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    Stepper("From: \(makerVM.rangeFrom)", value: $makerVM.rangeFrom, in: 1...max(1, makerVM.frames.count))
                        .font(.subheadline.monospacedDigit())
                        .accessibilityHint("Adjusts the starting frame number for range selection.")
                    Stepper("To: \(makerVM.rangeTo)", value: $makerVM.rangeTo, in: 1...max(1, makerVM.frames.count))
                        .font(.subheadline.monospacedDigit())
                        .accessibilityHint("Adjusts the ending frame number for range selection.")
                    Stepper("Every: \(makerVM.rangeEvery)", value: $makerVM.rangeEvery, in: 1...999)
                        .font(.subheadline.monospacedDigit())
                        .accessibilityHint("Adjusts the frame step interval for range selection.")
                    HStack(spacing: 10) {
                        Button("Select") { makerVM.selectRange() }
                            .buttonStyle(.glass)
                            .accessibilityHint("Selects frames matching the From, To, and Every settings.")
                            .accessibilityIdentifier("jxl-maker-range-select")
                        Button("All") { makerVM.toggleSelectAll() }
                            .buttonStyle(.glass)
                            .accessibilityHint("Selects all frames or clears the current selection.")
                            .accessibilityIdentifier("jxl-maker-range-all")
                    }
                }
            }
            .padding(.top, 12)
        } label: {
            Text("Advanced")
                .font(.headline)
        }
        .padding(16)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
        .overlay {
            if colorSchemeContrast == .increased {
                RoundedRectangle(cornerRadius: 22)
                    .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-maker-advanced")
    }

    @ViewBuilder
    private var alignAndScaleControls: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("Align")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            JXLMakerAlignGrid(
                alignX: $makerVM.settings.alignX,
                alignY: $makerVM.settings.alignY
            )
        }

        VStack(alignment: .leading, spacing: 6) {
            Text("Scale")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
            Picker("Scale", selection: $makerVM.settings.scale) {
                ForEach(JXLCanvasScaleChoice.allCases) { sc in
                    Text(sc.label).tag(sc)
                }
            }
            .modifier(JXLAdaptiveSegmentedPickerStyle())
            .accessibilityHint("Scales output dimensions down by percentage.")
        }
    }

    // MARK: - Bottom Action Bar (`Make JPEG XL`, Progress, Export)

    private var bottomActionBar: some View {
        VStack(spacing: 8) {
            if makerVM.isWorking {
                VStack(spacing: 6) {
                    ProgressView(value: makerVM.progressFraction)
                        .tint(.accentColor)
                    HStack {
                        Text(makerVM.statusText)
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                        Spacer()
                        Button("Cancel") { makerVM.cancelActiveWork() }
                            .buttonStyle(.glass)
                            .controlSize(.small)
                            .accessibilityHint("Cancels the active animation import or encode.")
                    }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 10)
                .glassEffect(.regular, in: .rect(cornerRadius: 20))
            } else {
                if !makerVM.statusText.isEmpty {
                    Text(makerVM.statusText)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .lineLimit(2)
                }

                if let result = makerVM.result {
                    GlassEffectContainer(spacing: 10) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 10) { makerResultExportButtons(for: result) }
                            VStack(spacing: 8) { makerResultExportButtons(for: result) }
                        }
                        .controlSize(.large)
                    }
                } else {
                    Button {
                        makerVM.makeAnimatedJPEGXL()
                    } label: {
                        Text("Make JPEG XL")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.glassProminent)
                    .controlSize(.large)
                    .disabled(!makerVM.canMake)
                    .keyboardShortcut(.return, modifiers: .command)
                    .accessibilityHint("Encodes the active strip frames into one animated JPEG XL file.")
                    .accessibilityIdentifier("jxl-maker-make")
                }
            }
        }
    }

    @ViewBuilder
    private func makerResultExportButtons(for result: JXLAnimationMakerViewModel.EncodedAnimationResult) -> some View {
        ShareLink(item: result.fileURL) {
            Label("Share", systemImage: "square.and.arrow.up")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glassProminent)
        .accessibilityHint("Shares the encoded animated JPEG XL file.")
        .accessibilityIdentifier("jxl-maker-share")

        Button {
            guard !savingToPhotos else { return }
            savingToPhotos = true
            Task {
                if await makerVM.saveResultToPhotos() {
                    savedPhotoTick += 1
                }
                savingToPhotos = false
            }
        } label: {
            Label(makerVM.savedToPhotos ? "Saved" : "Photos",
                  systemImage: makerVM.savedToPhotos ? "checkmark" : "square.and.arrow.down")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .disabled(savingToPhotos || makerVM.savedToPhotos)
        .sensoryFeedback(.success, trigger: savedPhotoTick)
        .accessibilityHint("Saves the animated JPEG XL file to your Photos library.")
        .accessibilityIdentifier("jxl-maker-save-photos")

        Button {
            makerVM.prepareFilesExport()
        } label: {
            Label("Files", systemImage: "folder")
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .accessibilityHint("Exports the animated JPEG XL file to the Files app.")
        .accessibilityIdentifier("jxl-maker-save-files")
    }

    // MARK: - Toolbar

    @ToolbarContentBuilder private var makerToolbar: some ToolbarContent {
        if !makerVM.frames.isEmpty {
            ToolbarItemGroup(placement: .topBarLeading) {
                Button("Undo", systemImage: "arrow.uturn.backward") {
                    makerVM.undo()
                }
                .disabled(!makerVM.canUndo)
                .keyboardShortcut("z", modifiers: .command)
                .accessibilityHint("Undoes the last frame strip change.")
                .accessibilityIdentifier("jxl-maker-undo")

                Button("Redo", systemImage: "arrow.uturn.forward") {
                    makerVM.redo()
                }
                .disabled(!makerVM.canRedo)
                .keyboardShortcut("z", modifiers: [.command, .shift])
                .accessibilityHint("Redoes the previously undone frame strip change.")
                .accessibilityIdentifier("jxl-maker-redo")
            }
        }
        ToolbarItem(placement: .topBarTrailing) {
            Menu {
                Button("Choose Photos", systemImage: "photo.on.rectangle") {
                    showingMediaPicker = true
                }
                Button("Open Files", systemImage: "folder") {
                    showingFileImporter = true
                }
                Button("Paste", systemImage: "doc.on.clipboard") {
                    makerVM.pasteFromClipboard()
                }
            } label: {
                Label("Add", systemImage: "plus")
            }
            .accessibilityHint("Adds more photos, files, videos, or pasted images to the frame strip.")
            .accessibilityIdentifier("jxl-maker-add")
        }
    }
}

// MARK: - Subviews

private struct JXLMakerFrameCell: View {
    let frame: JXLMakerFrame
    let index: Int
    let isSelected: Bool
    var preparedImage: UIImage? = nil

    var body: some View {
        let thumbSize = frame.picture.thumbnail.size
        let cellH: CGFloat = 74
        let ratio = thumbSize.height > 0 ? thumbSize.width / thumbSize.height : 1.0
        let cellW = min(148, max(54, cellH * ratio))
        let displayImage = preparedImage ?? frame.picture.thumbnail

        VStack(spacing: 4) {
            ZStack(alignment: .topLeading) {
                Image(uiImage: displayImage)
                    .resizable()
                    .scaledToFill()
                    .frame(width: cellW, height: cellH)
                    .clipped()
                    .opacity(frame.skip ? 0.35 : 1.0)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .overlay {
                        RoundedRectangle(cornerRadius: 12)
                            .strokeBorder(isSelected ? Color.accentColor : Color.primary.opacity(0.12),
                                          lineWidth: isSelected ? 3 : 1)
                    }

                Text("\(index)")
                    .font(.caption2.weight(.bold).monospacedDigit())
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .glassEffect(.regular, in: .capsule)
                    .padding(4)

                if frame.skip {
                    Image(systemName: "eye.slash.fill")
                        .font(.caption2)
                        .padding(5)
                        .glassEffect(.regular, in: .circle)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottomTrailing)
                        .padding(4)
                }
            }
            Text("\(frame.durationMs) ms")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(isSelected ? Color.accentColor : Color.secondary)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Frame \(index), \(frame.durationMs) ms\(frame.skip ? ", skipped" : "")")
        .accessibilityHint("Double-tap to select or deselect, or use actions to reorder or skip.")
        .accessibilityAddTraits(isSelected ? [.isButton, .isSelected] : .isButton)
    }
}

private struct JXLMakerAlignGrid: View {
    @Binding var alignX: Double
    @Binding var alignY: Double
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private let stops: [Double] = [0.0, 0.5, 1.0]

    var body: some View {
        let cellSide: CGFloat = dynamicTypeSize.isAccessibilitySize ? 44 : 26
        Grid(horizontalSpacing: 6, verticalSpacing: 6) {
            ForEach(stops, id: \.self) { y in
                GridRow {
                    ForEach(stops, id: \.self) { x in
                        let active = abs(alignX - x) < 0.01 && abs(alignY - y) < 0.01
                        Button {
                            alignX = x
                            alignY = y
                        } label: {
                            RoundedRectangle(cornerRadius: 6)
                                .fill(active ? Color.accentColor : Color(.tertiarySystemFill))
                                .frame(width: cellSide, height: cellSide)
                                .overlay {
                                    Circle()
                                        .fill(active ? Color.white : Color.secondary)
                                        .frame(width: 6, height: 6)
                                }
                        }
                        .buttonStyle(.plain)
                        .hoverEffect(.highlight)
                        .accessibilityLabel("Align \(alignLabel(x: x, y: y))")
                        .accessibilityHint("Positions frames at the \(alignLabel(x: x, y: y)) of the canvas.")
                        .accessibilityAddTraits(active ? .isSelected : [])
                    }
                }
            }
        }
    }

    private func alignLabel(x: Double, y: Double) -> String {
        let v = y == 0 ? "top" : (y == 0.5 ? "middle" : "bottom")
        let h = x == 0 ? "left" : (x == 0.5 ? "center" : "right")
        return "\(v) \(h)"
    }
}

/// Plays the active strip frames on a canvas respecting `Canvas`, `Fit`, `Align`, `Scale`, and per-frame delays.
private struct JXLMakerLoopingCanvas: View {
    let frames: [JXLMakerFrame]
    let settings: JXLCanvasSettings

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var currentIndex = 0

    private var activeFrames: [JXLMakerFrame] {
        frames.filter { !$0.skip }
    }

    var body: some View {
        GeometryReader { geo in
            let kept = activeFrames
            let canvasDims = JXLMakerLogic.canvasSize(for: frames, settings: settings) ?? (width: 1, height: 1)
            let fitScale = min(
                geo.size.width / CGFloat(max(1, canvasDims.width)),
                geo.size.height / CGFloat(max(1, canvasDims.height))
            )
            let boxW = max(1, CGFloat(canvasDims.width) * fitScale)
            let boxH = max(1, CGFloat(canvasDims.height) * fitScale)

            ZStack {
                Color.clear
                if !kept.isEmpty {
                    let safeIdx = currentIndex % kept.count
                    let frame = kept[safeIdx]
                    let place = JXLMakerLogic.placement(
                        pictureWidth: frame.picture.width,
                        pictureHeight: frame.picture.height,
                        canvasWidth: canvasDims.width,
                        canvasHeight: canvasDims.height,
                        settings: settings
                    )
                    ZStack(alignment: .topLeading) {
                        Color(.systemBackground)
                        Image(uiImage: frame.picture.thumbnail)
                            .resizable()
                            .frame(width: CGFloat(place.dw) * fitScale, height: CGFloat(place.dh) * fitScale)
                            .offset(x: CGFloat(place.dx) * fitScale, y: CGFloat(place.dy) * fitScale)
                    }
                    .frame(width: boxW, height: boxH)
                    .clipped()
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Animation preview")
        .task(id: "\(reduceMotion)-" + activeFrames.map { "\($0.id):\($0.durationMs)" }.joined(separator: ",")) {
            currentIndex = 0
            guard !reduceMotion else { return }
            while !Task.isCancelled {
                let kept = activeFrames
                guard kept.count > 1 else { break }
                let idx = currentIndex % kept.count
                let waitMs = max(16, kept[idx].durationMs)
                try? await Task.sleep(for: .milliseconds(waitMs))
                if Task.isCancelled { break }
                currentIndex = (idx + 1) % kept.count
            }
        }
    }
}

// MARK: - Shared Video Trim Sheet (`EngineWeb/trim.html` -> `family/video-trim.mjs`)

private final class WeakTrimMessageProxy: NSObject, WKScriptMessageHandler {
    weak var target: WKScriptMessageHandler?
    init(target: WKScriptMessageHandler) {
        self.target = target
        super.init()
    }
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.userContentController(userContentController, didReceive: message)
    }
}

private struct JXLVideoTrimWebView: UIViewRepresentable {
    let session: JXLVideoTrimSession
    let candidate: JXLVideoClipCandidate
    let onConfirm: (JXLVideoTrimChoice) -> Void
    let onCancel: () -> Void
    let onError: (String) -> Void
    let onWebContentCrash: () -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            session: session,
            candidate: candidate,
            onConfirm: onConfirm,
            onCancel: onCancel,
            onError: onError,
            onWebContentCrash: onWebContentCrash
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let controller = WKUserContentController()
        controller.add(WeakTrimMessageProxy(target: context.coordinator), name: Coordinator.handlerName)

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.setURLSchemeHandler(session.schemeHandler, forURLScheme: JXLSchemeHandler.urlScheme)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.uiDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.isScrollEnabled = false
        webView.scrollView.bounces = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.accessibilityIdentifier = "jxl-video-trim-webview"
        #if DEBUG
        webView.isInspectable = true
        #endif

        context.coordinator.attach(webView: webView)
        let request = URLRequest(url: session.pageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        webView.load(request)
        return webView
    }

    func updateUIView(_ uiView: WKWebView, context: Context) {}

    static func dismantleUIView(_ uiView: WKWebView, coordinator: Coordinator) {
        coordinator.teardown(webView: uiView)
    }

    @MainActor
    final class Coordinator: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
        static let handlerName = "rapierVideoTrim"
        private static let policyInterruptedErrorCode = 102

        private let session: JXLVideoTrimSession
        private let candidate: JXLVideoClipCandidate
        private let onConfirm: (JXLVideoTrimChoice) -> Void
        private let onCancel: () -> Void
        private let onError: (String) -> Void
        private let onWebContentCrash: () -> Void
        private weak var webView: WKWebView?
        private var didOpen = false
        private var didFinish = false

        init(
            session: JXLVideoTrimSession,
            candidate: JXLVideoClipCandidate,
            onConfirm: @escaping (JXLVideoTrimChoice) -> Void,
            onCancel: @escaping () -> Void,
            onError: @escaping (String) -> Void,
            onWebContentCrash: @escaping () -> Void
        ) {
            self.session = session
            self.candidate = candidate
            self.onConfirm = onConfirm
            self.onCancel = onCancel
            self.onError = onError
            self.onWebContentCrash = onWebContentCrash
            super.init()
        }

        func attach(webView: WKWebView) {
            self.webView = webView
        }

        func teardown(webView: WKWebView) {
            didFinish = true
            webView.stopLoading()
            webView.navigationDelegate = nil
            webView.uiDelegate = nil
            webView.configuration.userContentController.removeAllScriptMessageHandlers()
            self.webView = nil
        }

        private func openTrimInWebView() {
            guard let webView, !didOpen, !didFinish else { return }
            didOpen = true
            let safeDuration = (candidate.durationSeconds.isFinite && candidate.durationSeconds > 0)
                ? candidate.durationSeconds
                : 1.0
            var payload: [String: Any] = [
                "width": max(2, candidate.naturalWidth),
                "height": max(2, candidate.naturalHeight),
                "duration": safeDuration,
                "mime": candidate.route.mimeType,
                "fileName": candidate.filename,
            ]
            if let videoPath = session.videoPath {
                payload["videoUrl"] = videoPath
            }
            if let posterPath = session.posterPath {
                payload["posterUrl"] = posterPath
            }
            guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []),
                  let json = String(data: data, encoding: .utf8) else {
                onError("Could not start video trim sheet.")
                return
            }
            webView.evaluateJavaScript("window.rapierVideoTrim && window.rapierVideoTrim.open(\(json));", completionHandler: nil)
        }

        private func isAllowedTrimPageURL(_ url: URL?) -> Bool {
            guard let url,
                  let scheme = url.scheme?.lowercased(),
                  scheme == JXLSchemeHandler.urlScheme,
                  url.host?.lowercased() == JXLSchemeHandler.host,
                  url.port == nil,
                  url.path == session.pageURL.path else {
                return false
            }
            return true
        }

        private static func isAllowedExternalCreditURL(_ url: URL?) -> Bool {
            guard let url,
                  let scheme = url.scheme?.lowercased(),
                  scheme == "https",
                  let host = url.host?.lowercased(),
                  host == "shrinker.video" || host == "www.shrinker.video" else {
                return false
            }
            return true
        }

        func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
            let origin = message.frameInfo.securityOrigin
            guard message.frameInfo.isMainFrame,
                  origin.protocol.lowercased() == JXLSchemeHandler.urlScheme,
                  origin.host.lowercased() == JXLSchemeHandler.host,
                  origin.port == 0,
                  let raw = message.body as? String,
                  let data = raw.data(using: .utf8),
                  let dict = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else {
                return
            }

            switch dict["type"] as? String {
            case "ready":
                openTrimInWebView()

            case "done":
                guard !didFinish else { return }
                didFinish = true
                if let choiceDict = dict["choice"] as? [String: Any],
                   let choice = JXLVideoTrimChoice(dictionary: choiceDict) {
                    onConfirm(choice)
                } else {
                    onCancel()
                }

            case "cancel":
                guard !didFinish else { return }
                didFinish = true
                onCancel()

            case "error":
                guard !didFinish else { return }
                didFinish = true
                let msg = (dict["message"] as? String) ?? "Could not open video trim sheet."
                onError(msg)

            default:
                break
            }
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationAction: WKNavigationAction,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void
        ) {
            if Self.isAllowedExternalCreditURL(navigationAction.request.url) {
                if let url = navigationAction.request.url {
                    UIApplication.shared.open(url)
                }
                decisionHandler(.cancel)
                return
            }
            guard let targetFrame = navigationAction.targetFrame,
                  targetFrame.isMainFrame,
                  isAllowedTrimPageURL(navigationAction.request.url) else {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            decidePolicyFor navigationResponse: WKNavigationResponse,
            decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void
        ) {
            guard navigationResponse.isForMainFrame,
                  JXLSchemeHandler.isServedPageResponse(navigationResponse.response),
                  isAllowedTrimPageURL(navigationResponse.response.url) else {
                decisionHandler(.cancel)
                return
            }
            decisionHandler(.allow)
        }

        func webView(
            _ webView: WKWebView,
            createWebViewWith configuration: WKWebViewConfiguration,
            for navigationAction: WKNavigationAction,
            windowFeatures: WKWindowFeatures
        ) -> WKWebView? {
            if Self.isAllowedExternalCreditURL(navigationAction.request.url),
               let url = navigationAction.request.url {
                UIApplication.shared.open(url)
            }
            return nil
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            guard !didFinish else { return }
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
            if nsError.domain == "WebKitErrorDomain" && nsError.code == Self.policyInterruptedErrorCode { return }
            didFinish = true
            onError("Could not open video trim sheet: \(JXLUserErrorFormatter.plainMessage(for: error))")
        }

        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            guard !didFinish else { return }
            let nsError = error as NSError
            if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
            if nsError.domain == "WebKitErrorDomain" && nsError.code == Self.policyInterruptedErrorCode { return }
            didFinish = true
            onError("Could not open video trim sheet: \(JXLUserErrorFormatter.plainMessage(for: error))")
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            guard !didFinish else { return }
            didFinish = true
            onWebContentCrash()
        }
    }
}

struct JXLVideoTrimSheet: View {
    let candidate: JXLVideoClipCandidate
    let prepareSession: () async throws -> JXLVideoTrimSession
    let releaseSession: (String) async -> Void
    let onCancel: () -> Void
    let onConfirm: (JXLVideoTrimChoice) -> Void

    @State private var session: JXLVideoTrimSession?
    @State private var loadError: String?
    @State private var crashRecoveryCount = 0
    @State private var sessionGeneration = 0

    private var sheetBackground: Color {
        Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 17.0 / 255.0, green: 17.0 / 255.0, blue: 17.0 / 255.0, alpha: 1.0)
                : UIColor.white
        })
    }

    var body: some View {
        ZStack {
            sheetBackground.ignoresSafeArea()
            if let loadError {
                VStack(spacing: 16) {
                    Text(loadError)
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    Button("Close") {
                        onCancel()
                    }
                    .buttonStyle(.glassProminent)
                }
                .padding(24)
            } else if let session {
                JXLVideoTrimWebView(
                    session: session,
                    candidate: candidate,
                    onConfirm: onConfirm,
                    onCancel: onCancel,
                    onError: { msg in loadError = msg },
                    onWebContentCrash: {
                        if let stale = self.session {
                            self.session = nil
                            Task { await releaseSession(stale.id) }
                        }
                        if crashRecoveryCount < 2 {
                            crashRecoveryCount += 1
                            sessionGeneration += 1
                        } else {
                            loadError = "Video trim view restarted unexpectedly. Close and try again."
                        }
                    }
                )
                .id(session.id)
                .ignoresSafeArea(edges: .bottom)
            } else {
                ProgressView()
            }
        }
        .task(id: "\(candidate.id.uuidString)-\(sessionGeneration)") {
            guard loadError == nil else { return }
            do {
                session = try await prepareSession()
            } catch {
                loadError = JXLUserErrorFormatter.plainMessage(for: error)
            }
        }
        .onDisappear {
            if let active = session {
                session = nil
                Task {
                    await releaseSession(active.id)
                }
            }
        }
        .presentationDetents([.large])
        .presentationSizing(.page)
        .presentationDragIndicator(.visible)
    }
}
