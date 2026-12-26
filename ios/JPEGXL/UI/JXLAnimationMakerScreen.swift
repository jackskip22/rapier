// SPDX-License-Identifier: MIT
import Observation
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

struct JXLAnimationMakerScreen: View {
    @Bindable var makerVM: JXLAnimationMakerViewModel

    @Environment(\.jxlTestEnvironment) private var testEnvironment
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
    @GestureState private var isReordering = false
    @Environment(\.displayScale) private var displayScale
    @State private var stripPrefetcher = JXLMakerStripPrefetcher()
    @State private var reorderFeedbackTick = 0
    private enum NumericFocusField: Hashable {
        case delay
        case loops
    }

    @FocusState private var focusedNumericField: NumericFocusField?
    @State private var savingToPhotos = false
    @State private var savedPhotoTick = 0
    @State private var pendingMediaPickerResults: [PHPickerResult] = []
    @State private var presentedTrimClip: JXLVideoClipCandidate?
    @State private var preloadedTrimController: JXLVideoTrimPreloadController?

    private func flushPendingMediaPickerResults() {
        let queued = pendingMediaPickerResults
        pendingMediaPickerResults = []
        if !queued.isEmpty {
            makerVM.importPickedPhotoOrVideoResults(queued)
        }
    }

    private func syncPendingTrimPresentation(with candidate: JXLVideoClipCandidate?) {
        guard let candidate else {
            presentedTrimClip = nil
            preloadedTrimController?.teardown()
            preloadedTrimController = nil
            return
        }
        if preloadedTrimController?.candidate.id == candidate.id {
            return
        }
        presentedTrimClip = nil
        preloadedTrimController?.teardown()
        let controller = JXLVideoTrimPreloadController(
            candidate: candidate,
            prepareSession: { try await makerVM.prepareVideoTrimSession(for: candidate) },
            releaseSession: { id in await makerVM.releaseVideoTrimSession(id: id) },
            onConfirm: { choice in
                presentedTrimClip = nil
                preloadedTrimController = nil
                makerVM.confirmVideoTrim(choice)
            },
            onCancel: {
                presentedTrimClip = nil
                preloadedTrimController = nil
                makerVM.cancelVideoClip()
            }
        )
        preloadedTrimController = controller
        controller.startIfNeeded()
        Task { @MainActor in
            await controller.waitUntilReadyToPresent()
            guard makerVM.pendingClip?.id == candidate.id,
                  preloadedTrimController === controller else {
                return
            }
            presentedTrimClip = candidate
        }
    }

    var body: some View {
        NavigationStack {
            contentLayout
                .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
                .navigationTitle("Animated")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { makerToolbar }
        }
        .sheet(isPresented: $showingMediaPicker, onDismiss: flushPendingMediaPickerResults) {
            FullQualityPhotoPickerSheet(selectionLimit: 0, filter: .any(of: [.images, .videos])) { picked in
                if !picked.isEmpty {
                    pendingMediaPickerResults = picked
                }
            }
            .ignoresSafeArea()
            .presentationDetents([.large])
            .presentationSizing(.page)
            .presentationBackground(Color(.systemBackground))
        }
        .sheet(item: $presentedTrimClip, onDismiss: {
            preloadedTrimController?.teardown()
            preloadedTrimController = nil
            makerVM.dismissPendingClipIfUnsettled()
        }) { clip in
            JXLVideoTrimSheet(
                candidate: clip,
                prepareSession: { try await makerVM.prepareVideoTrimSession(for: clip) },
                releaseSession: { id in await makerVM.releaseVideoTrimSession(id: id) },
                onCancel: {
                    presentedTrimClip = nil
                    preloadedTrimController?.teardown()
                    preloadedTrimController = nil
                    makerVM.cancelVideoClip()
                },
                onConfirm: { choice in
                    presentedTrimClip = nil
                    preloadedTrimController?.teardown()
                    preloadedTrimController = nil
                    makerVM.confirmVideoTrim(choice)
                },
                preloadedController: preloadedTrimController?.candidate.id == clip.id ? preloadedTrimController : nil
            )
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: JXLUTType.makerFileImportTypes,
            allowsMultipleSelection: true
        ) { res in
            switch res {
            case .success(let urls) where !urls.isEmpty:
                makerVM.importFileURLs(urls)
            case .success:
                break
            case .failure(let error):
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    makerVM.problemText = String(localized: "File import failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
                }
            }
        }
        .fileExporter(
            isPresented: $makerVM.isPresentingExporter,
            document: makerVM.exportDocument,
            contentType: JXLUTType.jpegXL,
            defaultFilename: makerVM.result?.outputFilename ?? "Animation.jxl"
        ) { res in
            if case .failure(let error) = res, !JXLUserErrorFormatter.isUserCanceled(error) {
                makerVM.problemText = String(localized: "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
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
            Task.immediate {
                let staged = await JXLDropStager.stageProviders(providers, allowVideo: true)
                guard !staged.urls.isEmpty else {
                    makerVM.problemText = JXLDropStager.emptyReason(String(localized: "No supported media found in selection."))
                    return
                }
                makerVM.importDroppedStagedURLs(staged.urls, cleanupDirectory: staged.stagingDirectory)
            }
            return true
        }
        .onAppear {
            #if DEBUG
            makerVM.loadDebugSampleIfRequested(launch: testEnvironment.launch)
            #endif
            syncPendingTrimPresentation(with: makerVM.pendingClip)
        }
        .onChange(of: makerVM.pendingClip?.id) { _, _ in
            syncPendingTrimPresentation(with: makerVM.pendingClip)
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
        if makerVM.frames.isEmpty {
            emptyState
        } else if horizontalSizeClass == .regular && containerWidth >= 680 && !dynamicTypeSize.isAccessibilitySize {
            wideWorkspace
        } else {
            narrowWorkspace
        }
    }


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
            if makerVM.isWorking {
                VStack(spacing: 10) {
                    ProgressView(value: makerVM.progressFraction)
                        .tint(.accentColor)
                        .frame(maxWidth: 260)
                    if !makerVM.statusText.isEmpty {
                        Text(makerVM.statusText)
                            .font(.footnote.monospacedDigit())
                            .foregroundStyle(.secondary)
                            .multilineTextAlignment(.center)
                    }
                    Button("Cancel") {
                        makerVM.cancelActiveWork()
                    }
                    .buttonStyle(.glass)
                    .controlSize(.small)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
                    .accessibilityHint("Cancels importing media into the animation strip.")
                }
                .padding(.top, 6)
            } else {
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
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var intakeButtons: some View {
        Button {
            showingMediaPicker = true
        } label: {
            Label("Choose Photos", systemImage: "photo.on.rectangle")
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .minimumScaleFactor(0.85)
        }
        .buttonStyle(.glassProminent)
        .accessibilityHint("Picks photos, animations, or videos from your library.")
        .accessibilityIdentifier("jxl-maker-choose-photos")

        Button {
            showingFileImporter = true
        } label: {
            Label("Open Files", systemImage: "folder")
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .minimumScaleFactor(0.85)
        }
        .buttonStyle(.glass)
        .accessibilityHint("Picks images, animations, videos, or folders from Files.")
        .accessibilityIdentifier("jxl-maker-open-files")
    }


    private var narrowWorkspace: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                previewCard
                stripSection
                coreControlsSection
                advancedSection
            }
            .frame(maxWidth: 600, alignment: .leading)
            .padding(.horizontal, JXLActionBarMetrics.horizontalInset)
            .padding(.top, 10)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .jxlBottomActionBar(maxWidth: 600) {
            bottomActionBar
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
            .scrollDismissesKeyboard(.interactively)
            .jxlBottomActionBar {
                bottomActionBar
            }
            .frame(width: 380)
        }
    }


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

            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) {
                    previewCaptionViews
                }
                VStack(alignment: .leading, spacing: 4) {
                    previewCaptionViews
                }
            }
        }
    }

    @ViewBuilder
    private var previewCaptionViews: some View {
        if showingAfterPreview, makerVM.result != nil {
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
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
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
                                    .updating($isReordering) { value, state, _ in
                                        if case .second = value { state = true }
                                    }
                                    .onChanged { value in
                                        guard case .second(true, let drag) = value else { return }
                                        if !makerVM.selectedIDs.contains(frame.id) {
                                            makerVM.selectedIDs = [frame.id]
                                            makerVM.anchorID = frame.id
                                        }
                                        if dragSnapshot == nil {
                                            dragSnapshot = makerVM.frames
                                            reorderFeedbackTick += 1
                                        }
                                        guard let drag, let base = dragSnapshot else { return }
                                        let slot = targetSlot(forX: drag.location.x, in: base)
                                        makerVM.previewReorder(from: base, movingSelectedTo: slot)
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
                .onChange(of: isReordering) { _, reordering in
                    guard !reordering, let base = dragSnapshot else { return }
                    dragSnapshot = nil
                    makerVM.commitReorderedFrames(makerVM.frames, previous: base)
                }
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

            ScrollView(.horizontal, showsIndicators: false) {
                GlassEffectContainer(spacing: 8) {
                    HStack(spacing: 8) {
                        stripActionButton(String(localized: "Reverse"), symbol: "arrow.counterclockwise", act: "reverse")
                        stripActionButton(String(localized: "Boomerang"), symbol: "arrow.left.and.right", act: "boomerang")
                        stripActionButton(String(localized: "Fade"), symbol: "circle.lefthalf.filled.righthalf.striped.horizontal", act: "fade")
                        stripActionButton(String(localized: "Skip"), symbol: "eye.slash", act: "skip", disabled: makerVM.selectedIDs.isEmpty)
                        stripActionButton(String(localized: "Copy"), symbol: "plus.square.on.square", act: "copy", disabled: makerVM.selectedIDs.isEmpty)
                        stripActionButton(String(localized: "Delete"), symbol: "trash", act: "remove", disabled: makerVM.selectedIDs.isEmpty)
                    }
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
        .frame(minWidth: 44, minHeight: 44)
        .contentShape(Rectangle())
        .disabled(disabled)
        .accessibilityHint(stripActionHint(for: act))
        .accessibilityIdentifier("jxl-maker-act-\(act)")
    }

    private func stripActionHint(for act: String) -> String {
        switch act {
        case "reverse": return String(localized: "Reverses the order of selected frames or the whole strip.")
        case "boomerang": return String(localized: "Appends frames in reverse so playback bounces smoothly.")
        case "fade": return String(localized: "Inserts crossfade frames between consecutive pictures.")
        case "skip": return String(localized: "Excludes or restores the selected frames without deleting them.")
        case "copy": return String(localized: "Duplicates the selected frames.")
        case "remove": return String(localized: "Removes the selected frames from the strip.")
        default: return String(localized: "Applies \(act) to the frame strip.")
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
                    .focused($focusedNumericField, equals: .delay)
                    .frame(minWidth: 84, idealWidth: dynamicTypeSize.isAccessibilitySize ? 160 : 84, maxWidth: dynamicTypeSize.isAccessibilitySize ? 160 : 84)
                    .onSubmit {
                        makerVM.commitDelayField()
                        focusedNumericField = nil
                    }
                    .accessibilityLabel("Delay in milliseconds")
                    .accessibilityHint("Sets frame duration in milliseconds.")
                    .accessibilityIdentifier("jxl-maker-delay")
                Text("ms")
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Button("Set") {
                    makerVM.commitDelayField()
                    focusedNumericField = nil
                }
                    .buttonStyle(.glass)
                    .controlSize(.small)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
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
            .focused($focusedNumericField, equals: .loops)
            .frame(minWidth: 96, idealWidth: dynamicTypeSize.isAccessibilitySize ? 180 : 96, maxWidth: dynamicTypeSize.isAccessibilitySize ? 180 : 96)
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


    private var advancedSection: some View {
        DisclosureGroup(isExpanded: JXLReduceMotion.disclosureBinding($showingAdvanced, reduceMotion: reduceMotion)) {
            VStack(alignment: .leading, spacing: 16) {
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
                            .accessibilityHidden(true)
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
                            .accessibilityHidden(true)
                    }
                }

                Divider()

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

                ViewThatFits(in: .horizontal) {
                    HStack(alignment: .top, spacing: 18) {
                        alignAndScaleControls
                    }
                    VStack(alignment: .leading, spacing: 14) {
                        alignAndScaleControls
                    }
                }

                Divider()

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
                    GlassEffectContainer(spacing: 10) {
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
        .jxlReduceMotionDisclosure(reduceMotion)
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
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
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
                            HStack(spacing: 10) { makerResultExportButtons(for: result) }
                                .labelStyle(.titleOnly)
                            VStack(spacing: 8) { makerResultExportButtons(for: result) }
                        }
                        .controlSize(.large)
                    }
                } else {
                    Button {
                        if focusedNumericField == .delay {
                            makerVM.commitDelayField()
                        }
                        focusedNumericField = nil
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
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .fixedSize(horizontal: true, vertical: false)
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
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .fixedSize(horizontal: true, vertical: false)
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
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .fixedSize(horizontal: true, vertical: false)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .accessibilityHint("Exports the animated JPEG XL file to the Files app.")
        .accessibilityIdentifier("jxl-maker-save-files")
    }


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
                if !makerVM.frames.isEmpty {
                    Section {
                        Button("Start Over", systemImage: "trash", role: .destructive) {
                            focusedNumericField = nil
                            makerVM.startOver()
                        }
                    }
                }
            } label: {
                Label("Add", systemImage: "plus")
            }
            .accessibilityHint("Adds more photos, files, videos, or pasted images to the frame strip.")
            .accessibilityIdentifier("jxl-maker-add")
        }
        ToolbarItemGroup(placement: .keyboard) {
            Spacer()
            Button("Done") {
                if focusedNumericField == .delay {
                    makerVM.commitDelayField()
                }
                focusedNumericField = nil
            }
            .accessibilityIdentifier("jxl-maker-keyboard-done")
        }
    }
}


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
        .accessibilityLabel(frame.skip ? "Frame \(index), \(frame.durationMs) ms, skipped" : "Frame \(index), \(frame.durationMs) ms")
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
        let cellSide: CGFloat = dynamicTypeSize.isAccessibilitySize ? 44 : 28
        Grid(horizontalSpacing: 2, verticalSpacing: 2) {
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
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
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
        switch (y, x) {
        case (0, 0): return String(localized: "top left")
        case (0, 0.5): return String(localized: "top center")
        case (0, _): return String(localized: "top right")
        case (0.5, 0): return String(localized: "middle left")
        case (0.5, 0.5): return String(localized: "middle center")
        case (0.5, _): return String(localized: "middle right")
        case (_, 0): return String(localized: "bottom left")
        case (_, 0.5): return String(localized: "bottom center")
        default: return String(localized: "bottom right")
        }
    }
}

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


@MainActor
@Observable
final class JXLVideoTrimPreloadController: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    static let handlerName = "rapierVideoTrim"

    private static let words: [String: String] = [
        "trim": String(localized: "trim"),
        "Done": String(localized: "Done"),
        "Original": String(localized: "Original"),
        "Resolution": String(localized: "Resolution"),
        "Trim preview": String(localized: "Trim preview"),
        "Trim range": String(localized: "Trim range"),
        "Trim start": String(localized: "Trim start"),
        "Trim end": String(localized: "Trim end"),
        "Playback position": String(localized: "Playback position"),
        "Step back": String(localized: "Step back"),
        "Step forward": String(localized: "Step forward"),
        "Play selection": String(localized: "Play selection"),
        "Pause selection": String(localized: "Pause selection"),
        "Move start earlier": String(localized: "Move start earlier"),
        "Move start later": String(localized: "Move start later"),
        "Move end earlier": String(localized: "Move end earlier"),
        "Move end later": String(localized: "Move end later"),
        "Change trim step": String(localized: "Change trim step"),
        "Change trim step. Current step 250 milliseconds.": String(localized: "Change trim step. Current step 250 milliseconds."),
        "Change trim step. Current step 500 milliseconds.": String(localized: "Change trim step. Current step 500 milliseconds."),
        "Change trim step. Current step 1 second.": String(localized: "Change trim step. Current step 1 second."),
        "Change trim step. Current step 5 seconds.": String(localized: "Change trim step. Current step 5 seconds."),
        "Change trim step. Current step 15 seconds.": String(localized: "Change trim step. Current step 15 seconds."),
        "Preview playback unavailable.": String(localized: "Preview playback unavailable."),
        "Enter seconds or hh:mm:ss.mmm.": String(localized: "Enter seconds or hh:mm:ss.mmm."),
    ]
    private static let policyInterruptedErrorCode = 102
    private static let maxProvisionalRetries = 3
    private static let maxCrashRecoveries = 1

    let candidate: JXLVideoClipCandidate
    private let prepareSession: @MainActor () async throws -> JXLVideoTrimSession
    private let releaseSession: @MainActor (String) async -> Void
    private let onConfirm: @MainActor (JXLVideoTrimChoice) -> Void
    private let onCancel: @MainActor () -> Void

    private(set) var isOpened = false
    private(set) var loadError: String?
    private(set) var webView: WKWebView?

    @ObservationIgnored private var session: JXLVideoTrimSession?
    @ObservationIgnored private var hasStarted = false
    @ObservationIgnored private var didOpenInPage = false
    @ObservationIgnored private var pageSaidReady = false
    @ObservationIgnored private var didFinish = false
    @ObservationIgnored private var provisionalRetryCount = 0
    @ObservationIgnored private var crashRecoveryCount = 0
    @ObservationIgnored private var watchdogTask: Task<Void, Never>?
    @ObservationIgnored private var readinessWaiters: [CheckedContinuation<Void, Never>] = []

    init(
        candidate: JXLVideoClipCandidate,
        prepareSession: @escaping @MainActor () async throws -> JXLVideoTrimSession,
        releaseSession: @escaping @MainActor (String) async -> Void,
        onConfirm: @escaping @MainActor (JXLVideoTrimChoice) -> Void,
        onCancel: @escaping @MainActor () -> Void
    ) {
        self.candidate = candidate
        self.prepareSession = prepareSession
        self.releaseSession = releaseSession
        self.onConfirm = onConfirm
        self.onCancel = onCancel
        super.init()
    }

    func startIfNeeded() {
        guard !hasStarted, !didFinish else { return }
        hasStarted = true
        Task { @MainActor [weak self] in
            await self?.bootSession()
        }
    }

    func retry() {
        guard !didFinish else { return }
        loadError = nil
        isOpened = false
        didOpenInPage = false
        pageSaidReady = false
        provisionalRetryCount = 0
        crashRecoveryCount = 0
        hasStarted = true
        Task { @MainActor [weak self] in
            await self?.bootSession()
        }
    }

    func waitUntilReadyToPresent() async {
        if isOpened || loadError != nil || didFinish {
            return
        }
        startIfNeeded()
        await withCheckedContinuation { (cont: CheckedContinuation<Void, Never>) in
            if isOpened || loadError != nil || didFinish {
                cont.resume()
            } else {
                readinessWaiters.append(cont)
            }
        }
    }

    private func resumeAllReadinessWaiters() {
        let waiters = readinessWaiters
        readinessWaiters.removeAll()
        for waiter in waiters {
            waiter.resume()
        }
    }

    private func detachWebView() {
        guard let existing = webView else { return }
        existing.stopLoading()
        existing.navigationDelegate = nil
        existing.uiDelegate = nil
        existing.configuration.userContentController.removeAllScriptMessageHandlers()
        existing.removeFromSuperview()
        webView = nil
    }

    func teardown() {
        guard !didFinish else { return }
        didFinish = true
        watchdogTask?.cancel()
        watchdogTask = nil
        detachWebView()
        if let active = session {
            session = nil
            Task {
                await releaseSession(active.id)
            }
        }
        resumeAllReadinessWaiters()
    }

    private func failWithError(_ message: String) {
        guard !didFinish else { return }
        watchdogTask?.cancel()
        watchdogTask = nil
        detachWebView()
        loadError = message
        resumeAllReadinessWaiters()
    }

    private static func activeKeyWindow() -> UIWindow? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        let foreground = scenes.filter { $0.activationState == .foregroundActive || $0.activationState == .foregroundInactive }
        for scene in (foreground.isEmpty ? scenes : foreground) {
            if let key = scene.windows.first(where: { $0.isKeyWindow && !$0.isHidden }) {
                return key
            }
            if let first = scene.windows.first(where: { !$0.isHidden }) {
                return first
            }
        }
        return nil
    }

    private static func initialViewportBounds() -> CGRect {
        if let win = activeKeyWindow(), win.bounds.width >= 200, win.bounds.height >= 200 {
            return CGRect(x: 0, y: 0, width: min(win.bounds.width, 560), height: max(480, win.bounds.height - 64))
        }
        return CGRect(x: 0, y: 0, width: 393, height: 760)
    }

    private static func stageInKeyWindow(_ webView: WKWebView) {
        guard let window = activeKeyWindow() else { return }
        webView.alpha = 0.01
        webView.isUserInteractionEnabled = false
        webView.isAccessibilityElement = false
        webView.accessibilityElementsHidden = true
        webView.accessibilityIdentifier = nil
        window.insertSubview(webView, at: 0)
    }

    private func bootSession() async {
        guard !didFinish else { return }
        detachWebView()
        if let stale = session {
            session = nil
            await releaseSession(stale.id)
        }
        do {
            let prepared = try await prepareSession()
            guard !didFinish else {
                await releaseSession(prepared.id)
                return
            }
            self.session = prepared
            mountAndLoadWebView(for: prepared)
        } catch {
            failWithError(JXLUserErrorFormatter.plainMessage(for: error))
        }
    }

    private func mountAndLoadWebView(for session: JXLVideoTrimSession) {
        didOpenInPage = false
        pageSaidReady = false
        provisionalRetryCount = 0

        let controller = WKUserContentController()
        controller.add(JXLWeakScriptMessageProxy(target: self), name: Self.handlerName)

        let config = WKWebViewConfiguration()
        config.userContentController = controller
        config.setURLSchemeHandler(session.schemeHandler, forURLScheme: JXLSchemeHandler.urlScheme)
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.allowsInlineMediaPlayback = true
        config.mediaTypesRequiringUserActionForPlayback = []

        let wk = WKWebView(frame: Self.initialViewportBounds(), configuration: config)
        wk.navigationDelegate = self
        wk.uiDelegate = self
        wk.isOpaque = false
        wk.backgroundColor = .clear
        wk.scrollView.backgroundColor = .clear
        wk.scrollView.isScrollEnabled = false
        wk.scrollView.bounces = false
        wk.scrollView.contentInsetAdjustmentBehavior = .never
        #if DEBUG
        wk.isInspectable = true
        #endif

        self.webView = wk
        Self.stageInKeyWindow(wk)
        startWatchdog(seconds: Self.loadWatchdogSeconds)
        let request = URLRequest(url: session.pageURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
        wk.load(request)
    }

    private static let loadWatchdogSeconds = 45
    private static let openWatchdogSeconds = 12

    private func startWatchdog(seconds: Int) {
        watchdogTask?.cancel()
        watchdogTask = Task { @MainActor [weak self] in
            do {
                try await Task.sleep(for: .seconds(seconds))
            } catch {
                return
            }
            guard !Task.isCancelled, let self, !self.didFinish, !self.isOpened, self.loadError == nil else {
                return
            }
            self.failWithError(String(localized: "Could not open video trim sheet."))
        }
    }

    func openTrimInWebView() {
        guard let webView, let session, !didOpenInPage, !didFinish else { return }
        didOpenInPage = true
        let safeDuration = (candidate.durationSeconds.isFinite && candidate.durationSeconds > 0)
            ? candidate.durationSeconds
            : 1.0
        var payload: [String: Any] = [
            "width": max(2, candidate.naturalWidth),
            "height": max(2, candidate.naturalHeight),
            "duration": safeDuration,
            "mime": candidate.route.mimeType,
            "fileName": candidate.filename,
            "videoBytes": max(0, candidate.fileSize),
            "words": Self.words,
        ]
        if let videoPath = session.videoPath {
            payload["videoUrl"] = videoPath
        }
        if let posterPath = session.posterPath {
            payload["posterUrl"] = posterPath
        }
        if let posterImage = candidate.posterImage,
           let jpegData = posterImage.jpegData(compressionQuality: 0.85) {
            payload["posterDataUrl"] = "data:image/jpeg;base64,\(jpegData.base64EncodedString())"
        }
        guard let data = Log.bridge.catching("encode trim preview payload", { try JSONSerialization.data(withJSONObject: payload, options: []) }),
              let rawJSON = String(data: data, encoding: .utf8) else {
            failWithError(String(localized: "Could not start video trim sheet."))
            return
        }
        let safeJSON = rawJSON
            .replacingOccurrences(of: "\u{2028}", with: "\\u2028")
            .replacingOccurrences(of: "\u{2029}", with: "\\u2029")
        let script = "Boolean(window.rapierVideoTrim && (window.rapierVideoTrim.isOpened() || (window.rapierVideoTrim.open(\(safeJSON)), true)));"
        let askedAfterReady = pageSaidReady
        webView.evaluateJavaScript(script) { [weak self] result, error in
            guard let self, !self.didFinish else { return }
            if let error {
                self.failWithError(String(localized: "Could not open video trim sheet: \(JXLUserErrorFormatter.plainMessage(for: error))"))
                return
            }
            if (result as? Bool) != true {
                if askedAfterReady {
                    self.failWithError(String(localized: "Could not start video trim sheet."))
                    return
                }
                self.didOpenInPage = false
                if self.pageSaidReady {
                    self.openTrimInWebView()
                }
            }
        }
    }

    private func isAllowedTrimPageURL(_ url: URL?) -> Bool {
        guard let url,
              let session,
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
        guard !didFinish,
              message.frameInfo.isMainFrame,
              origin.protocol.lowercased() == JXLSchemeHandler.urlScheme,
              origin.host.lowercased() == JXLSchemeHandler.host,
              origin.port == 0,
              let raw = message.body as? String,
              let data = raw.data(using: .utf8),
              let dict = Log.bridge.catching("decode trim preview message", { try JSONSerialization.jsonObject(with: data) }) as? [String: Any] else {
            return
        }

        switch dict["type"] as? String {
        case "ready":
            pageSaidReady = true
            startWatchdog(seconds: Self.openWatchdogSeconds)
            openTrimInWebView()

        case "opened":
            watchdogTask?.cancel()
            watchdogTask = nil
            Task { @MainActor [weak self] in
                try? await Task.sleep(for: .milliseconds(35))
                guard let self, !self.didFinish else { return }
                self.webView?.accessibilityIdentifier = "jxl-video-trim-webview"
                self.isOpened = true
                self.resumeAllReadinessWaiters()
            }

        case "done":
            guard !didFinish else { return }
            let choiceDict = dict["choice"] as? [String: Any]
            let parsedChoice = choiceDict.flatMap(JXLVideoTrimChoice.init(dictionary:))
            teardown()
            if let parsedChoice {
                onConfirm(parsedChoice)
            } else {
                onCancel()
            }

        case "cancel":
            guard !didFinish else { return }
            teardown()
            onCancel()

        case "error":
            let msg = (dict["message"] as? String) ?? String(localized: "Could not open video trim sheet.")
            failWithError(msg)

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
        guard webView === self.webView,
              let targetFrame = navigationAction.targetFrame,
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
        guard webView === self.webView,
              navigationResponse.isForMainFrame,
              JXLSchemeHandler.isServedPageResponse(navigationResponse.response),
              isAllowedTrimPageURL(navigationResponse.response.url) else {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard webView === self.webView, !didFinish, !didOpenInPage else { return }
        openTrimInWebView()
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
        guard webView === self.webView, !didFinish else { return }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == Self.policyInterruptedErrorCode && didOpenInPage {
            return
        }
        if provisionalRetryCount < Self.maxProvisionalRetries, let targetURL = session?.pageURL {
            provisionalRetryCount += 1
            Task { @MainActor [weak self, weak webView] in
                try? await Task.sleep(for: .milliseconds(40))
                guard let self, let webView, webView === self.webView, !self.didFinish, !self.didOpenInPage else { return }
                let req = URLRequest(url: targetURL, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 30)
                webView.load(req)
            }
            return
        }
        failWithError(String(localized: "Could not open video trim sheet: \(JXLUserErrorFormatter.plainMessage(for: error))"))
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        guard webView === self.webView, !didFinish else { return }
        let nsError = error as NSError
        if nsError.domain == NSURLErrorDomain && nsError.code == NSURLErrorCancelled { return }
        if nsError.domain == "WebKitErrorDomain" && nsError.code == Self.policyInterruptedErrorCode && didOpenInPage {
            return
        }
        failWithError(String(localized: "Could not open video trim sheet: \(JXLUserErrorFormatter.plainMessage(for: error))"))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard webView === self.webView, !didFinish else { return }
        if crashRecoveryCount < Self.maxCrashRecoveries {
            crashRecoveryCount += 1
            isOpened = false
            Task { @MainActor [weak self] in
                await self?.bootSession()
            }
        } else {
            failWithError(String(localized: "Video trim view restarted unexpectedly. Close and try again."))
        }
    }
}

private final class JXLVideoTrimHostUIView: UIView {
    private weak var hostedWebView: WKWebView?

    func embed(_ webView: WKWebView) {
        guard hostedWebView !== webView || webView.superview !== self else {
            restoreInteractiveAttributes(on: webView)
            return
        }
        hostedWebView?.removeFromSuperview()
        hostedWebView = webView
        webView.removeFromSuperview()
        restoreInteractiveAttributes(on: webView)
        webView.translatesAutoresizingMaskIntoConstraints = false
        addSubview(webView)
        NSLayoutConstraint.activate([
            webView.leadingAnchor.constraint(equalTo: leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: trailingAnchor),
            webView.topAnchor.constraint(equalTo: topAnchor),
            webView.bottomAnchor.constraint(equalTo: bottomAnchor),
        ])
        setNeedsLayout()
        layoutIfNeeded()
    }

    private func restoreInteractiveAttributes(on webView: WKWebView) {
        webView.alpha = 1.0
        webView.isUserInteractionEnabled = true
        webView.isAccessibilityElement = false
        webView.accessibilityElementsHidden = false
        webView.accessibilityIdentifier = "jxl-video-trim-webview"
    }
}

private struct JXLVideoTrimHostedWebView: UIViewRepresentable {
    var controller: JXLVideoTrimPreloadController

    func makeUIView(context: Context) -> JXLVideoTrimHostUIView {
        let host = JXLVideoTrimHostUIView(frame: .zero)
        host.backgroundColor = .clear
        host.isOpaque = false
        if let webView = controller.webView {
            host.embed(webView)
        }
        return host
    }

    func updateUIView(_ uiView: JXLVideoTrimHostUIView, context: Context) {
        if let webView = controller.webView {
            uiView.embed(webView)
        }
    }
}

struct JXLVideoTrimSheet: View {
    let candidate: JXLVideoClipCandidate
    let prepareSession: @MainActor () async throws -> JXLVideoTrimSession
    let releaseSession: @MainActor (String) async -> Void
    let onCancel: @MainActor () -> Void
    let onConfirm: @MainActor (JXLVideoTrimChoice) -> Void
    var preloadedController: JXLVideoTrimPreloadController? = nil

    @State private var fallbackController: JXLVideoTrimPreloadController? = nil

    private var sheetBackground: Color {
        Color(UIColor { traits in
            traits.userInterfaceStyle == .dark
                ? UIColor(red: 17.0 / 255.0, green: 17.0 / 255.0, blue: 17.0 / 255.0, alpha: 1.0)
                : UIColor.white
        })
    }

    var body: some View {
        Group {
            if let controller = preloadedController ?? fallbackController {
                JXLVideoTrimSheetBody(
                    controller: controller,
                    ownsController: preloadedController == nil,
                    sheetBackground: sheetBackground,
                    onCancel: onCancel
                )
            } else {
                sheetBackground.ignoresSafeArea()
            }
        }
        .onAppear {
            if preloadedController == nil, fallbackController == nil {
                fallbackController = JXLVideoTrimPreloadController(
                    candidate: candidate,
                    prepareSession: prepareSession,
                    releaseSession: releaseSession,
                    onConfirm: onConfirm,
                    onCancel: onCancel
                )
            }
        }
        .presentationDetents([.large])
        .presentationSizing(.page)
        .presentationBackground(sheetBackground)
        .presentationDragIndicator(.visible)
    }
}

private struct JXLVideoTrimSheetBody: View {
    var controller: JXLVideoTrimPreloadController
    let ownsController: Bool
    let sheetBackground: Color
    let onCancel: @MainActor () -> Void

    var body: some View {
        ZStack {
            sheetBackground.ignoresSafeArea()
            if let loadError = controller.loadError {
                VStack(spacing: 16) {
                    Text(loadError)
                        .font(.body)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                    GlassEffectContainer(spacing: 12) {
                        HStack(spacing: 12) {
                            Button("Try Again") {
                                controller.retry()
                            }
                            .buttonStyle(.glass)
                            Button("Close") {
                                onCancel()
                            }
                            .buttonStyle(.glassProminent)
                        }
                    }
                }
                .padding(24)
            } else if controller.isOpened, controller.webView != nil {
                JXLVideoTrimHostedWebView(controller: controller)
                    .ignoresSafeArea(edges: .bottom)
            } else {
                ProgressView()
                    .accessibilityIdentifier("jxl-video-trim-loading")
            }
        }
        .onAppear {
            controller.startIfNeeded()
        }
        .onDisappear {
            if ownsController {
                controller.teardown()
            }
        }
    }
}
