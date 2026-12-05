// SPDX-License-Identifier: MIT
// Native iOS 26 Liquid Glass Animation Maker (`Animated` tab):
// photos, GIF/APNG/WebP animations, or AVFoundation video clips edited on a tactile frame strip
// and encoded into animated JPEG XL by rapier-jxl (`./jpegxl/animation.mjs`).
import AVFoundation
import CoreMedia
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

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
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var showingMediaPicker = false
    @State private var showingFileImporter = false
    @State private var showingAdvanced = false
    @State private var multiSelectMode = false
    @State private var showingAfterPreview = true
    @State private var cellFrames: [Int: CGRect] = [:]
    @State private var dragSnapshot: [JXLMakerFrame]?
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
        .sheet(item: $makerVM.pendingClip) { clip in
            JXLVideoClipSheet(
                candidate: clip,
                remainingBudget: max(0, JXLMakerLogic.framePixelsBudget - JXLMakerLogic.heldUniquePixels(in: makerVM.frames)),
                onCancel: { makerVM.cancelVideoClip() },
                onConfirm: { start, end, fps, side in
                    makerVM.confirmVideoClip(start: start, end: end, fps: fps, longSide: side)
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
            if case .failure(let error) = res {
                makerVM.problemText = "Export failed: \(error.localizedDescription)"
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
        .dropDestination(for: URL.self) { urls, _ in
            guard !urls.isEmpty else { return false }
            makerVM.importFileURLs(urls)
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
        .accessibilityIdentifier("jxl-maker-screen")
    }

    @ViewBuilder private var contentLayout: some View {
        if makerVM.frames.isEmpty && !makerVM.isWorking {
            emptyState
        } else if horizontalSizeClass == .regular && !makerVM.frames.isEmpty {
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
                .pickerStyle(.segmented)
                .accessibilityHint("Switches the preview between source frames and the encoded animated JPEG XL.")
                .accessibilityIdentifier("jxl-maker-preview-picker")
            }

            ZStack {
                RoundedRectangle(cornerRadius: 24)
                    .fill(Color(.secondarySystemBackground))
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
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(Array(makerVM.frames.enumerated()), id: \.element.id) { index, frame in
                            JXLMakerFrameCell(
                                frame: frame,
                                index: index + 1,
                                isSelected: makerVM.selectedIDs.contains(frame.id)
                            )
                            .id(frame.id)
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
        let orderedRects = baseFrames.compactMap { f -> CGRect? in cellFrames[f.id] }
        for (idx, rect) in orderedRects.enumerated() where x < rect.midX {
            return idx
        }
        return baseFrames.count
    }

    // MARK: - Core Controls in View (`Delay`, `Loops`, `Quality`)

    private var coreControlsSection: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Delay")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(.secondary)
                    HStack(spacing: 6) {
                        TextField("100", text: $makerVM.delayFieldText)
                            .keyboardType(.numberPad)
                            .textFieldStyle(.roundedBorder)
                            .monospacedDigit()
                            .frame(width: 84)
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

                Spacer(minLength: 8)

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
                    .frame(width: 96)
                    .accessibilityLabel("Loops")
                    .accessibilityHint("Sets how many times the animation repeats, or leave empty to loop forever.")
                    .accessibilityIdentifier("jxl-maker-loops")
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
                .pickerStyle(.segmented)
                .accessibilityHint("Selects visual quality for the animated JPEG XL output.")
                .accessibilityIdentifier("jxl-maker-quality")
            }
        }
        .padding(16)
        .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 22))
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
                    .pickerStyle(.segmented)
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
                    .pickerStyle(.segmented)
                    .accessibilityHint("Chooses how frames of different proportions fit inside the canvas.")
                }

                // Align (3x3 anchor grid) + Scale (`100%`, `75%`, `50%`, `25%`)
                HStack(alignment: .top, spacing: 18) {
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
                        .pickerStyle(.segmented)
                        .accessibilityHint("Scales output dimensions down by percentage.")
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
        .accessibilityIdentifier("jxl-maker-advanced")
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
                        HStack(spacing: 10) {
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

    var body: some View {
        let thumbSize = frame.picture.thumbnail.size
        let cellH: CGFloat = 74
        let ratio = thumbSize.height > 0 ? thumbSize.width / thumbSize.height : 1.0
        let cellW = min(148, max(54, cellH * ratio))

        VStack(spacing: 4) {
            ZStack(alignment: .topLeading) {
                Image(uiImage: frame.picture.thumbnail)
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

    private let stops: [Double] = [0.0, 0.5, 1.0]

    var body: some View {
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
                                .frame(width: 26, height: 26)
                                .overlay {
                                    Circle()
                                        .fill(active ? Color.white : Color.secondary)
                                        .frame(width: 6, height: 6)
                                }
                        }
                        .buttonStyle(.plain)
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

// MARK: - Video Clip Trimmer Sheet (`Start`, `End`, `Frames a second`, `Longer side`)

private struct JXLPlayerPreviewView: UIViewRepresentable {
    let player: AVPlayer

    func makeUIView(context: Context) -> PlayerContainerView {
        let view = PlayerContainerView()
        view.playerLayer.player = player
        view.playerLayer.videoGravity = .resizeAspect
        return view
    }

    func updateUIView(_ uiView: PlayerContainerView, context: Context) {
        if uiView.playerLayer.player !== player {
            uiView.playerLayer.player = player
        }
    }

    final class PlayerContainerView: UIView {
        override static var layerClass: AnyClass { AVPlayerLayer.self }
        var playerLayer: AVPlayerLayer { layer as! AVPlayerLayer }
    }
}

struct JXLVideoClipSheet: View {
    let candidate: JXLVideoClipCandidate
    let remainingBudget: Int
    let onCancel: () -> Void
    let onConfirm: (Double, Double, Int, Int) -> Void

    @State private var player: AVPlayer?
    @State private var startSeconds: Double = 0
    @State private var endSeconds: Double
    @State private var fps: Int = 30
    @State private var longSide: Int = 720
    @State private var showingAdvanced = false

    init(
        candidate: JXLVideoClipCandidate,
        remainingBudget: Int,
        onCancel: @escaping () -> Void,
        onConfirm: @escaping (Double, Double, Int, Int) -> Void
    ) {
        self.candidate = candidate
        self.remainingBudget = remainingBudget
        self.onCancel = onCancel
        self.onConfirm = onConfirm
        if candidate.route.usesMediabunny {
            _player = State(initialValue: nil)
        } else {
            let playerInstance = AVPlayer(url: candidate.url)
            playerInstance.isMuted = true
            _player = State(initialValue: playerInstance)
        }
        _endSeconds = State(initialValue: min(candidate.durationSeconds, JXLMakerLogic.maxVideoSeconds))
    }

    private var plan: JXLVideoPlan {
        JXLMakerLogic.videoPlan(
            width: candidate.naturalWidth,
            height: candidate.naturalHeight,
            seconds: max(0.05, endSeconds - startSeconds),
            fps: fps,
            longSide: longSide,
            budget: remainingBudget
        )
    }

    private var clipSummary: String {
        let base = "\(JXLWords.bytes(candidate.fileSize)) \u{00B7} \(plan.estimatedFrameCount) frames at \(plan.width) \u{00D7} \(plan.height)"
        if plan.cut {
            return "\(base) \u{00B7} first \(String(format: "%.1f", plan.seconds)) s"
        }
        return base
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    ZStack {
                        if let player {
                            JXLPlayerPreviewView(player: player)
                        } else if let poster = candidate.posterImage {
                            Image(uiImage: poster)
                                .resizable()
                                .scaledToFit()
                        } else {
                            Image(systemName: "film")
                                .font(.system(size: 40, weight: .light))
                                .foregroundStyle(.white.opacity(0.75))
                        }
                    }
                    .frame(maxWidth: .infinity)
                    .frame(height: 220)
                    .background(Color.black)
                    .clipShape(RoundedRectangle(cornerRadius: 20))
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("jxl-clip-video")

                    Text(clipSummary)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .accessibilityIdentifier("jxl-clip-note")

                    VStack(alignment: .leading, spacing: 12) {
                        HStack {
                            Text("Start")
                                .font(.subheadline.weight(.medium))
                            Spacer()
                            Text(clockText(startSeconds))
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Slider(
                            value: Binding(
                                get: { startSeconds },
                                set: { newVal in
                                    startSeconds = newVal
                                    if startSeconds > endSeconds - 0.1 {
                                        endSeconds = min(candidate.durationSeconds, startSeconds + 0.1)
                                    }
                                    seekPreview(to: startSeconds)
                                }
                            ),
                            in: 0...max(0.1, candidate.durationSeconds)
                        )
                        .accessibilityLabel("Start")
                        .accessibilityValue(clockText(startSeconds))
                        .accessibilityHint("Adjusts the clip start time.")

                        HStack {
                            Text("End")
                                .font(.subheadline.weight(.medium))
                            Spacer()
                            Text(clockText(endSeconds))
                                .font(.subheadline.monospacedDigit())
                                .foregroundStyle(.secondary)
                        }
                        Slider(
                            value: Binding(
                                get: { endSeconds },
                                set: { newVal in
                                    endSeconds = newVal
                                    if endSeconds < startSeconds + 0.1 {
                                        startSeconds = max(0, endSeconds - 0.1)
                                    }
                                    seekPreview(to: endSeconds)
                                }
                            ),
                            in: 0...max(0.1, candidate.durationSeconds)
                        )
                        .accessibilityLabel("End")
                        .accessibilityValue(clockText(endSeconds))
                        .accessibilityHint("Adjusts the clip end time.")
                    }
                    .padding(16)
                    .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))

                    VStack(alignment: .leading, spacing: 6) {
                        Text("Frames a second")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(.secondary)
                        Picker("Frames a second", selection: $fps) {
                            ForEach(JXLMakerLogic.videoRates, id: \.self) { r in
                                Text("\(r)").tag(r)
                            }
                        }
                        .pickerStyle(.segmented)
                        .accessibilityHint("Selects how many frames per second to extract from the video.")
                        .accessibilityIdentifier("jxl-clip-fps")
                    }

                    DisclosureGroup(isExpanded: $showingAdvanced) {
                        VStack(alignment: .leading, spacing: 6) {
                            Text("Longer side")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(.secondary)
                            Picker("Longer side", selection: $longSide) {
                                ForEach(JXLMakerLogic.videoSides, id: \.self) { s in
                                    Text("\(s)").tag(s)
                                }
                            }
                            .pickerStyle(.segmented)
                            .accessibilityHint("Selects the maximum pixel length for the longer side of extracted frames.")
                            .accessibilityIdentifier("jxl-clip-side")
                        }
                        .padding(.top, 10)
                    } label: {
                        Text("Advanced")
                            .font(.headline)
                    }
                    .padding(16)
                    .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
                }
                .padding(20)
            }
            .navigationTitle(candidate.filename)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") {
                        player?.pause()
                        onCancel()
                    }
                    .accessibilityHint("Closes video clip trimming without adding frames.")
                }
            }
            .safeAreaBar(edge: .bottom) {
                Button {
                    player?.pause()
                    onConfirm(startSeconds, endSeconds, fps, longSide)
                } label: {
                    Text("Add frames")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .padding(.horizontal, 20)
                .padding(.top, 8)
                .padding(.bottom, 12)
                .accessibilityHint("Extracts frames from the trimmed clip and adds them to the strip.")
                .accessibilityIdentifier("jxl-clip-add-frames")
            }
        }
        .presentationDetents([.large])
        .accessibilityIdentifier("jxl-clip-sheet")
    }

    private func seekPreview(to seconds: Double) {
        let cm = CMTime(seconds: seconds, preferredTimescale: 600)
        player?.seek(to: cm, toleranceBefore: .zero, toleranceAfter: .zero)
    }

    private func clockText(_ sec: Double) -> String {
        if sec < 60 {
            return String(format: "%.1f s", sec)
        }
        let mins = Int(floor(sec / 60.0))
        let rem = sec - Double(mins * 60)
        return String(format: "%d:%04.1f s", mins, rem)
    }
}
