// SPDX-License-Identifier: MIT
import PhotosUI
import SwiftUI
import UIKit
import UniformTypeIdentifiers

struct JXLPNGFileDocument: FileDocument {
    static var readableContentTypes: [UTType] { [.png] }
    static var writableContentTypes: [UTType] { [.png] }

    var data: Data

    init(data: Data) {
        self.data = data
    }

    init(configuration: ReadConfiguration) throws {
        self.data = configuration.file.regularFileContents ?? Data()
    }

    func fileWrapper(configuration: WriteConfiguration) throws -> FileWrapper {
        FileWrapper(regularFileWithContents: data)
    }
}

struct JXLGlitchScreen: View {
    @Bindable var glitchVM: JXLGlitchViewModel

    @Environment(\.jxlTestEnvironment) private var testEnvironment
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var containerWidth: CGFloat = 1024
    @State private var showingPhotoPicker = false
    @State private var showingFileImporter = false
    @State private var capturingMode = false
    @State private var showingAdvanced = false
    @State private var ringHidden = false
    @State private var exportingJXL = false
    @State private var exportingPNG = false
    @State private var savingPhotos = false
    @State private var savedPhotoTick = 0

    var body: some View {
        NavigationStack {
            mainBody
                .background(JXLToolbarHitTargetEnforcer().allowsHitTesting(false).accessibilityHidden(true))
                .navigationTitle("Glitch")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { glitchToolbar }
        }
        .sheet(isPresented: $showingPhotoPicker) {
            FullQualityPhotoPickerSheet(selectionLimit: 1) { results in
                if let first = results.first {
                    capturingMode = false
                    glitchVM.loadPickedPhoto(first)
                }
            }
            .ignoresSafeArea()
            .presentationDetents([.large])
            .presentationSizing(.page)
            .presentationBackground(Color(.systemBackground))
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.image, .svg, JXLUTType.jpegXL, JXLUTType.openEXR, JXLUTType.radianceHDR],
            allowsMultipleSelection: false
        ) { res in
            switch res {
            case .success(let urls) where !urls.isEmpty:
                if let first = urls.first {
                    capturingMode = false
                    glitchVM.loadFileURL(first)
                }
            case .success:
                break
            case .failure(let error):
                if !JXLUserErrorFormatter.isUserCanceled(error) {
                    glitchVM.problemText = String(localized: "File import failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
                }
            }
        }
        .fileExporter(
            isPresented: $exportingJXL,
            document: glitchVM.captured.map { cap in
                FileManager.default.fileExists(atPath: cap.jxlFileURL.path)
                    ? JXLFileDocument(fileURL: cap.jxlFileURL)
                    : JXLFileDocument(data: cap.jxlBytes)
            },
            contentType: JXLUTType.jpegXL,
            defaultFilename: "\(glitchVM.sourceStem)-glitch.jxl"
        ) { res in
            if case .failure(let error) = res, !JXLUserErrorFormatter.isUserCanceled(error) {
                glitchVM.problemText = String(localized: "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
        .fileExporter(
            isPresented: $exportingPNG,
            document: glitchVM.captured.map { JXLPNGFileDocument(data: $0.pngBytes) },
            contentType: .png,
            defaultFilename: "\(glitchVM.sourceStem)-glitch.png"
        ) { res in
            if case .failure(let error) = res, !JXLUserErrorFormatter.isUserCanceled(error) {
                glitchVM.problemText = String(localized: "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))")
            }
        }
        .alert(
            "Couldn\u{2019}t finish",
            isPresented: Binding(
                get: { glitchVM.problemText != nil },
                set: { if !$0 { glitchVM.problemText = nil } }
            ),
            presenting: glitchVM.problemText
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { msg in
            Text(msg)
        }
        .onDrop(of: [.fileURL, .image, JXLUTType.jpegXL], isTargeted: nil) { providers in
            guard let firstProvider = providers.first else { return false }
            capturingMode = false
            Task.immediate {
                let staged = await JXLDropStager.stageProviders([firstProvider], allowVideo: false)
                guard let firstURL = staged.urls.first else {
                    glitchVM.problemText = JXLDropStager.emptyReason(String(localized: "No supported images found in selection."))
                    return
                }
                glitchVM.loadFileURL(firstURL, cleanupDirectory: staged.stagingDirectory)
            }
            return true
        }
        .onAppear {
            #if DEBUG
            glitchVM.loadDebugSampleIfRequested(launch: testEnvironment.launch)
            #endif
        }
        .onGeometryChange(for: CGFloat.self) { geo in
            geo.size.width
        } action: { width in
            if width > 0 {
                containerWidth = width
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-glitch-screen")
    }

    @ViewBuilder private var mainBody: some View {
        if !glitchVM.hasPicture {
            emptyState
        } else if horizontalSizeClass == .regular && containerWidth >= 680 && !dynamicTypeSize.isAccessibilitySize {
            wideLayout
        } else {
            narrowLayout
        }
    }


    private var emptyState: some View {
        ViewThatFits(in: .vertical) {
            emptyContent
            ScrollView {
                emptyContent
                    .frame(maxWidth: .infinity)
            }
        }
    }

    private var emptyContent: some View {
        VStack(spacing: 18) {
            Image(systemName: "rays")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)
            Text("Glitch")
                .font(.title.weight(.bold))
                .multilineTextAlignment(.center)
            if glitchVM.isLoadingPicture {
                VStack(spacing: 10) {
                    ProgressView()
                    Text("Reading picture")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
                .padding(.top, 6)
            } else {
                GlassEffectContainer(spacing: 12) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { pickButtons }
                        VStack(spacing: 12) { pickButtons }
                    }
                    .controlSize(.large)
                }
                .padding(.top, 6)
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    @ViewBuilder private var pickButtons: some View {
        Button {
            showingPhotoPicker = true
        } label: {
            Label("Choose Photos", systemImage: "photo.on.rectangle")
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .minimumScaleFactor(0.85)
        }
        .buttonStyle(.glassProminent)
        .accessibilityHint("Picks a photo from your library to glitch.")
        .accessibilityIdentifier("jxl-glitch-choose-photo")

        Button {
            showingFileImporter = true
        } label: {
            Label("Open Files", systemImage: "folder")
                .lineLimit(dynamicTypeSize.isAccessibilitySize ? 2 : 1)
                .minimumScaleFactor(0.85)
        }
        .buttonStyle(.glass)
        .accessibilityHint("Picks an image file from Files to glitch.")
        .accessibilityIdentifier("jxl-glitch-open-file")
    }


    private var narrowLayout: some View {
        ScrollView {
            VStack(spacing: 16) {
                stageView
                statusLine
                if capturingMode {
                    capturingControls
                } else {
                    breakingControls
                }
            }
            .frame(maxWidth: 600)
            .padding(.horizontal, JXLActionBarMetrics.horizontalInset)
            .padding(.top, 10)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        .scrollDismissesKeyboard(.interactively)
        .jxlBottomActionBar(maxWidth: 600) {
            glitchBottomActionBar
        }
    }

    private var wideLayout: some View {
        HStack(alignment: .top, spacing: 0) {
            VStack(spacing: 12) {
                stageView
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                statusLine
            }
            .padding(24)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if capturingMode {
                        capturingControls
                    } else {
                        breakingControls
                    }
                }
                .padding(20)
            }
            .scrollDismissesKeyboard(.interactively)
            .jxlBottomActionBar {
                glitchBottomActionBar
            }
            .frame(width: 380)
        }
    }

    @ViewBuilder
    private var glitchBottomActionBar: some View {
        VStack(spacing: 10) {
            if capturingMode {
                if glitchVM.isCapturing {
                    ProgressView(value: glitchVM.captureProgress)
                        .tint(.accentColor)
                }
                GlassEffectContainer(spacing: 12) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { captureNavigationButtons }
                        VStack(spacing: 10) { captureNavigationButtons }
                    }
                }
            } else {
                GlassEffectContainer(spacing: 12) {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 12) { primaryBreakingButtons }
                        VStack(spacing: 10) { primaryBreakingButtons }
                    }
                }
            }
        }
    }


    private var stageView: some View {
        GeometryReader { geo in
            if let img = glitchVM.displayedImage {
                let w = CGFloat(max(1, glitchVM.workingWidth))
                let h = CGFloat(max(1, glitchVM.workingHeight))
                let scale = min(geo.size.width / w, geo.size.height / h)
                let fittedW = max(1, floor(w * scale))
                let fittedH = max(1, floor(h * scale))

                ZStack {
                    ZStack {
                        Image(uiImage: img)
                            .resizable()
                            .interpolation(.none)
                            .frame(width: fittedW, height: fittedH)
                            .accessibilityLabel("The glitched picture")
                            .accessibilityIdentifier("jxl-glitch-picture")

                        if !ringHidden && !capturingMode {
                            JXLGlitchRing(
                                outerSegments: JXLGlitchPipeline.outerSegments,
                                innerSegments: JXLGlitchPipeline.innerSegments,
                                chosenID: $glitchVM.chosenSegmentID,
                                stageSize: CGSize(width: fittedW, height: fittedH),
                                strengthForID: { glitchVM.strength(for: $0) },
                                onBeginDrag: { glitchVM.recordUndoSnapshot() },
                                onChangeStrength: { id, val in glitchVM.setStrength(val, for: id) },
                                onStepKeyboard: { delta in glitchVM.stepChosenByKeyboard(delta: delta) },
                                onCycleSegment: { step in glitchVM.cycleChosenSegment(step: step) }
                            )
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 18))
                }
                .frame(width: geo.size.width, height: geo.size.height)
            }
        }
        .aspectRatio(
            max(0.8, CGFloat(max(1, glitchVM.workingWidth)) / CGFloat(max(1, glitchVM.workingHeight))),
            contentMode: .fit
        )
    }

    private var statusLine: some View {
        let text = capturingMode ? glitchVM.captureStatusText : glitchVM.statusText
        return Group {
            if !text.isEmpty {
                Text(text)
                    .font(.footnote.monospacedDigit())
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .accessibilityIdentifier("jxl-glitch-status")
            }
        }
    }


    private var breakingControls: some View {
        VStack(spacing: 14) {
            GlassEffectContainer(spacing: 8) {
                if dynamicTypeSize.isAccessibilitySize {
                    Grid(horizontalSpacing: 8, verticalSpacing: 8) {
                        GridRow {
                            glitchActionButton(String(localized: "Undo"), symbol: "arrow.uturn.backward", id: "undo", disabled: !glitchVM.canUndo) {
                                glitchVM.undo()
                            }
                            .keyboardShortcut("z", modifiers: .command)
                            glitchActionButton(String(localized: "Reset"), symbol: "arrow.counterclockwise", id: "reset", disabled: !glitchVM.canResetChosen) {
                                glitchVM.resetChosen()
                            }
                        }
                        GridRow {
                            glitchActionButton(String(localized: "Clear"), symbol: "xmark", id: "clear", disabled: !glitchVM.canClearAll) {
                                glitchVM.clearAll()
                            }
                            glitchActionButton(String(localized: "Surprise"), symbol: "shuffle", id: "surprise", disabled: false) {
                                glitchVM.surprise()
                            }
                        }
                    }
                } else {
                    HStack(spacing: 8) {
                        glitchActionButton(String(localized: "Undo"), symbol: "arrow.uturn.backward", id: "undo", disabled: !glitchVM.canUndo) {
                            glitchVM.undo()
                        }
                        .keyboardShortcut("z", modifiers: .command)
                        glitchActionButton(String(localized: "Reset"), symbol: "arrow.counterclockwise", id: "reset", disabled: !glitchVM.canResetChosen) {
                            glitchVM.resetChosen()
                        }
                        glitchActionButton(String(localized: "Clear"), symbol: "xmark", id: "clear", disabled: !glitchVM.canClearAll) {
                            glitchVM.clearAll()
                        }
                        glitchActionButton(String(localized: "Surprise"), symbol: "shuffle", id: "surprise", disabled: false) {
                            glitchVM.surprise()
                        }
                    }
                }
            }
        }
    }

    @ViewBuilder
    private var primaryBreakingButtons: some View {
        Menu {
            Button("Choose Photos", systemImage: "photo.on.rectangle") {
                showingPhotoPicker = true
            }
            Button("Open Files", systemImage: "folder") {
                showingFileImporter = true
            }
            Button("Paste", systemImage: "doc.on.clipboard") {
                glitchVM.pasteFromClipboard()
            }
        } label: {
            Label("Picture", systemImage: "photo")
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .accessibilityHint("Replaces the current picture from Photos, Files, or clipboard.")
        .accessibilityIdentifier("jxl-glitch-picture-btn")

        Button {
            if reduceMotion {
                capturingMode = true
            } else {
                withAnimation(.snappy) {
                    capturingMode = true
                }
            }
        } label: {
            Text("Capture")
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.glassProminent)
        .controlSize(.large)
        .accessibilityHint("Opens capture settings to export the glitched picture.")
        .accessibilityIdentifier("jxl-glitch-open-capture")
    }

    private func glitchActionButton(
        _ title: String,
        symbol: String,
        id: String,
        disabled: Bool,
        action: @escaping () -> Void
    ) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol)
                    .font(.body.weight(.semibold))
                Text(title)
                    .font(.caption2.weight(.medium))
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        .disabled(disabled)
        .hoverEffect(.highlight)
        .accessibilityLabel(title)
        .accessibilityHint(glitchActionHint(for: id))
        .accessibilityIdentifier("jxl-glitch-\(id)")
    }

    private func glitchActionHint(for id: String) -> String {
        switch id {
        case "undo": return String(localized: "Reverts the last adjustment on the glitch ring.")
        case "reset": return String(localized: "Resets the selected encoder stage back to zero.")
        case "clear": return String(localized: "Clears all encoder stage adjustments back to zero.")
        case "surprise": return String(localized: "Applies a random combination of encoder glitches.")
        default: return String(localized: "Runs \(id).")
        }
    }


    private var capturingControls: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Quality")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.secondary)
                Picker("Quality", selection: $glitchVM.qualityChoice) {
                    ForEach(JXLMakerQualityChoice.allCases) { q in
                        Text(q.label).tag(q)
                    }
                }
                .modifier(JXLAdaptiveSegmentedPickerStyle())
                .accessibilityHint("Selects quality for the captured JPEG XL file.")
                .accessibilityIdentifier("jxl-glitch-quality")
            }
            .padding(16)
            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
            .overlay {
                if colorSchemeContrast == .increased {
                    RoundedRectangle(cornerRadius: 20)
                        .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                }
            }

            DisclosureGroup(isExpanded: JXLReduceMotion.disclosureBinding($showingAdvanced, reduceMotion: reduceMotion)) {
                VStack(alignment: .leading, spacing: 6) {
                    HStack {
                        Text("Effort")
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        Text("\(glitchVM.effort)")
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
                                get: { Double(glitchVM.effort) },
                                set: { glitchVM.effort = Int($0.rounded()) }
                            ),
                            in: 1...9,
                            step: 1
                        )
                        .accessibilityLabel("Effort")
                        .accessibilityValue("\(glitchVM.effort)")
                        .accessibilityHint("Adjusts encoding effort from 1 for fastest speed to 9 for smaller size.")
                        Text("Small")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                            .accessibilityHidden(true)
                    }
                }
                .padding(.top, 10)
            } label: {
                Text("Advanced")
                    .font(.headline)
            }
            .padding(16)
            .background(Color(.secondarySystemBackground), in: .rect(cornerRadius: 20))
            .overlay {
                if colorSchemeContrast == .increased {
                    RoundedRectangle(cornerRadius: 20)
                        .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                }
            }
            .jxlReduceMotionDisclosure(reduceMotion)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("jxl-glitch-advanced")

            if let captured = glitchVM.captured {
                GlassEffectContainer(spacing: 10) {
                    VStack(spacing: 10) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 10) { capturedFileExportButtons }
                            VStack(spacing: 8) { capturedFileExportButtons }
                        }

                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 10) { capturedShareAndPhotosButtons(captured: captured) }
                            VStack(spacing: 8) { capturedShareAndPhotosButtons(captured: captured) }
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("jxl-glitch-saves")
            }
        }
    }

    @ViewBuilder
    private var capturedFileExportButtons: some View {
        Button {
            exportingJXL = true
        } label: {
            Text("Save JXL")
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
        }
        .buttonStyle(.glassProminent)
        .accessibilityHint("Exports the captured glitch as a clean JPEG XL file.")
        .accessibilityIdentifier("jxl-glitch-save-jxl")

        Button {
            exportingPNG = true
        } label: {
            Text("Save PNG")
                .font(.subheadline.weight(.semibold))
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
        }
        .buttonStyle(.glass)
        .accessibilityHint("Exports the captured glitch as a lossless PNG file.")
        .accessibilityIdentifier("jxl-glitch-save-png")
    }

    @ViewBuilder
    private func capturedShareAndPhotosButtons(captured: JXLGlitchViewModel.CapturedGlitch) -> some View {
        ShareLink(item: captured.jxlFileURL) {
            Label("Share", systemImage: "square.and.arrow.up")
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .fixedSize(horizontal: true, vertical: false)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .accessibilityHint("Shares the captured JPEG XL file.")
        .accessibilityIdentifier("jxl-glitch-share")

        Button {
            guard !savingPhotos else { return }
            savingPhotos = true
            Task {
                if await glitchVM.saveCapturedJXLToPhotos() {
                    savedPhotoTick += 1
                }
                savingPhotos = false
            }
        } label: {
            Label(glitchVM.savedToPhotos ? "Saved" : "Save to Photos",
                  systemImage: glitchVM.savedToPhotos ? "checkmark" : "square.and.arrow.down")
                .font(.subheadline.weight(.medium))
                .lineLimit(1)
                .minimumScaleFactor(0.85)
                .fixedSize(horizontal: true, vertical: false)
                .frame(maxWidth: .infinity)
        }
        .buttonStyle(.glass)
        .disabled(savingPhotos || glitchVM.savedToPhotos)
        .accessibilityHint("Saves the captured JPEG XL file to your Photos library.")
        .accessibilityIdentifier("jxl-glitch-save-photos")
        .sensoryFeedback(.success, trigger: savedPhotoTick)
    }

    @ViewBuilder
    private var captureNavigationButtons: some View {
        Button {
            glitchVM.cancelCapture()
            if reduceMotion {
                capturingMode = false
            } else {
                withAnimation(.snappy) {
                    capturingMode = false
                }
            }
        } label: {
            Text("Back")
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .buttonStyle(.glass)
        .controlSize(.large)
        .accessibilityHint("Returns to the adjustment ring.")
        .accessibilityIdentifier("jxl-glitch-back")

        if glitchVM.captured != nil {
            captureGoButton
                .buttonStyle(.glass)
        } else {
            captureGoButton
                .buttonStyle(.glassProminent)
        }
    }

    private var captureGoButton: some View {
        Button {
            glitchVM.captureGlitch()
        } label: {
            Text("Capture")
                .font(.headline)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
        }
        .controlSize(.large)
        .disabled(glitchVM.isCapturing)
        .accessibilityHint("Encodes the current glitched picture as a valid JPEG XL file.")
        .accessibilityIdentifier("jxl-glitch-capture-go")
    }


    @ToolbarContentBuilder private var glitchToolbar: some ToolbarContent {
        if glitchVM.hasPicture && !capturingMode {
            ToolbarItem(placement: .topBarLeading) {
                Button(ringHidden ? "Show Ring" : "Hide Ring", systemImage: ringHidden ? "dial.medium.fill" : "dial.medium") {
                    if reduceMotion {
                        ringHidden.toggle()
                    } else {
                        withAnimation(.easeInOut(duration: 0.2)) {
                            ringHidden.toggle()
                        }
                    }
                }
                .accessibilityHint(ringHidden ? "Shows the adjustment ring overlay." : "Hides the adjustment ring overlay to inspect the picture.")
                .accessibilityIdentifier("jxl-glitch-toggle-ring")
            }
        }
    }
}


struct JXLGlitchRing: View {
    let outerSegments: [JXLGlitchSegment]
    let innerSegments: [JXLGlitchSegment]
    @Binding var chosenID: String
    let stageSize: CGSize
    let strengthForID: (String) -> Double
    let onBeginDrag: () -> Void
    let onChangeStrength: (String, Double) -> Void
    let onStepKeyboard: (Double) -> Void
    let onCycleSegment: (Int) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @State private var dragStartPoint: CGPoint?
    @State private var dragStartStrength: Double = 0
    @State private var dragMoving = false
    @State private var labelVisible = false
    @State private var hideLabelTask: Task<Void, Never>?
    @State private var stepTick = 0

    private let gapRadians: Double = 3.0 * .pi / 180.0
    private let slopPoints: CGFloat = 6.0
    private let reachPoints: CGFloat = 14.0

    private var ringGeometry: (square: CGFloat, cx: CGFloat, cy: CGFloat, outerBand: (CGFloat, CGFloat), innerBand: (CGFloat, CGFloat)) {
        let side = min(stageSize.width, stageSize.height)
        let thick = max(14, side * 0.055)
        let outerR1 = side * 0.42
        let outerR0 = outerR1 - thick
        let innerR1 = outerR0 - max(8, side * 0.028)
        let innerR0 = innerR1 - thick
        let square = min(side, ceil(2 * (outerR1 + reachPoints)))
        return (square, square / 2, square / 2, (outerR0, outerR1), (innerR0, innerR1))
    }

    private var chosenSegment: JXLGlitchSegment {
        (outerSegments + innerSegments).first { $0.id == chosenID } ?? outerSegments[0]
    }

    var body: some View {
        let g = ringGeometry
        let chosenValue = Int((strengthForID(chosenID) * 100).rounded())

        ZStack {
            Canvas { context, _ in
                drawBand(
                    context: &context,
                    segments: outerSegments,
                    r0: g.outerBand.0,
                    r1: g.outerBand.1,
                    center: CGPoint(x: g.cx, y: g.cy)
                )
                drawBand(
                    context: &context,
                    segments: innerSegments,
                    r0: g.innerBand.0,
                    r1: g.innerBand.1,
                    center: CGPoint(x: g.cx, y: g.cy)
                )
            }
            .frame(width: g.square, height: g.square)
            .shadow(color: .black.opacity(0.38), radius: 8, y: 2)
            .contentShape(Rectangle())
            .finishingGesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        let loc = value.location
                        if dragStartPoint == nil {
                            dragStartPoint = loc
                            dragMoving = false
                            if let hitID = hitSegment(at: loc, geometry: g), hitID != chosenID {
                                chosenID = hitID
                            }
                            dragStartStrength = strengthForID(chosenID)
                            showLabel(held: true, linger: false)
                            return
                        }
                        guard let start = dragStartPoint else { return }
                        let dy = loc.y - start.y
                        let dx = loc.x - start.x
                        if !dragMoving {
                            if abs(dy) < slopPoints || abs(dy) < abs(dx) {
                                return
                            }
                            dragMoving = true
                            dragStartPoint = loc
                            dragStartStrength = strengthForID(chosenID)
                            onBeginDrag()
                            return
                        }
                        let travel = max(240.0, stageSize.height)
                        let nextVal = max(0.0, min(1.0, dragStartStrength - Double(dy / travel)))
                        let prevBucket = Int((strengthForID(chosenID) * 10).rounded())
                        let nextBucket = Int((nextVal * 10).rounded())
                        if prevBucket != nextBucket {
                            stepTick += 1
                        }
                        onChangeStrength(chosenID, nextVal)
                    }
            ) {
                dragStartPoint = nil
                dragMoving = false
                showLabel(held: false, linger: true)
            }
            .sensoryFeedback(.selection, trigger: chosenID)
            .sensoryFeedback(.impact(weight: .light, intensity: 0.45), trigger: stepTick)

            if labelVisible {
                HStack(spacing: 6) {
                    Text(chosenSegment.name)
                        .font(.footnote.weight(.semibold))
                    Text("\(chosenValue)%")
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                        .contentTransition(reduceMotion ? .identity : .numericText())
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 8)
                .glassEffect(.regular, in: .capsule)
                .allowsHitTesting(false)
                .transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 0.92)))
                .accessibilityHidden(true)
            }
        }
        .frame(width: g.square, height: g.square)
        .focusable()
        .onKeyPress(.leftArrow) {
            onCycleSegment(-1)
            showLabel(held: false, linger: true)
            return .handled
        }
        .onKeyPress(.rightArrow) {
            onCycleSegment(1)
            showLabel(held: false, linger: true)
            return .handled
        }
        .onKeyPress(.upArrow) {
            onStepKeyboard(0.05)
            showLabel(held: false, linger: true)
            return .handled
        }
        .onKeyPress(.downArrow) {
            onStepKeyboard(-0.05)
            showLabel(held: false, linger: true)
            return .handled
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(chosenSegment.name)
        .accessibilityValue("\(chosenValue) percent")
        .accessibilityHint("Swipe up or down to adjust strength, or use actions to switch encoder stages.")
        .accessibilityAdjustableAction { direction in
            switch direction {
            case .increment:
                onStepKeyboard(0.05)
            case .decrement:
                onStepKeyboard(-0.05)
            @unknown default:
                break
            }
        }
        .accessibilityAction(named: "Next stage") {
            onCycleSegment(1)
            showLabel(held: false, linger: true)
        }
        .accessibilityAction(named: "Previous stage") {
            onCycleSegment(-1)
            showLabel(held: false, linger: true)
        }
        .accessibilityIdentifier("jxl-glitch-ring")
        .onDisappear {
            hideLabelTask?.cancel()
            hideLabelTask = nil
        }
    }

    private func drawBand(
        context: inout GraphicsContext,
        segments: [JXLGlitchSegment],
        r0: CGFloat,
        r1: CGFloat,
        center: CGPoint
    ) {
        let count = max(1, segments.count)
        for (idx, seg) in segments.enumerated() {
            let a0 = -.pi / 2.0 + Double(idx) * 2.0 * .pi / Double(count) + gapRadians / 2.0
            let a1 = -.pi / 2.0 + Double(idx + 1) * 2.0 * .pi / Double(count) - gapRadians / 2.0
            let isChosen = seg.id == chosenID
            let val = max(0.0, min(1.0, strengthForID(seg.id)))

            let highContrast = colorSchemeContrast == .increased
            let trackPath = annularSectorPath(center: center, r0: r0, r1: r1, a0: a0, a1: a1)
            context.fill(trackPath, with: .color(.black.opacity(highContrast ? 0.52 : 0.28)))

            if val > 0.002 {
                let fillEnd = a0 + (a1 - a0) * val
                let fillPath = annularSectorPath(center: center, r0: r0, r1: r1, a0: a0, a1: fillEnd)
                context.fill(
                    fillPath,
                    with: .color(isChosen ? .white.opacity(highContrast ? 0.96 : 0.88) : .white.opacity(highContrast ? 0.72 : 0.55))
                )
            }

            context.stroke(
                trackPath,
                with: .color(isChosen ? .white : .white.opacity(highContrast ? 0.72 : 0.45)),
                lineWidth: isChosen ? (highContrast ? 2.6 : 2.2) : (highContrast ? 1.45 : 1.15)
            )
        }
    }

    private func annularSectorPath(
        center: CGPoint,
        r0: CGFloat,
        r1: CGFloat,
        a0: Double,
        a1: Double
    ) -> Path {
        var p = Path()
        p.addArc(center: center, radius: r1, startAngle: .radians(a0), endAngle: .radians(a1), clockwise: false)
        p.addArc(center: center, radius: r0, startAngle: .radians(a1), endAngle: .radians(a0), clockwise: true)
        p.closeSubpath()
        return p
    }

    private func hitSegment(
        at point: CGPoint,
        geometry g: (square: CGFloat, cx: CGFloat, cy: CGFloat, outerBand: (CGFloat, CGFloat), innerBand: (CGFloat, CGFloat))
    ) -> String? {
        let dx = point.x - g.cx
        let dy = point.y - g.cy
        let dist = hypot(dx, dy)

        let list: [JXLGlitchSegment]
        if dist >= g.outerBand.0 - reachPoints && dist <= g.outerBand.1 + reachPoints {
            list = outerSegments
        } else if dist >= g.innerBand.0 - reachPoints && dist <= g.innerBand.1 + reachPoints {
            list = innerSegments
        } else {
            return nil
        }

        let rawAngle = atan2(Double(dy), Double(dx)) + .pi / 2.0
        let turn = (rawAngle.truncatingRemainder(dividingBy: 2.0 * .pi) + 2.0 * .pi)
            .truncatingRemainder(dividingBy: 2.0 * .pi)
        let idx = min(list.count - 1, max(0, Int(floor(turn / (2.0 * .pi / Double(list.count))))))
        return list[idx].id
    }

    private func showLabel(held: Bool, linger: Bool) {
        hideLabelTask?.cancel()
        if reduceMotion {
            labelVisible = true
        } else {
            withAnimation(.easeOut(duration: 0.15)) {
                labelVisible = true
            }
        }
        if !held {
            let skipAnim = reduceMotion
            hideLabelTask = Task {
                if linger {
                    try? await Task.sleep(for: .milliseconds(900))
                }
                guard !Task.isCancelled else { return }
                await MainActor.run {
                    if skipAnim {
                        labelVisible = false
                    } else {
                        withAnimation(.easeIn(duration: 0.2)) {
                            labelVisible = false
                        }
                    }
                }
            }
        }
    }
}
