// SPDX-License-Identifier: MIT
// Native iOS 26 Liquid Glass Panorama Creator (`JXLSceneScreen`):
// stitch overlapping photos (wide or 360° sphere), open any panorama (including Camera Panos),
// explore in Look Around (with optional Core Motion), create and save Little Planets, and export JPEG XL.
import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

struct JXLSceneScreen: View {
    @ObservedObject var sceneVM: JXLSceneViewModel

    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.colorSchemeContrast) private var colorSchemeContrast
    @Environment(\.displayScale) private var displayScale
    @State private var containerWidth: CGFloat = 1024
    @State private var stripPrefetcher = JXLThumbnailWindowPrefetcher(surfaceID: "scene-source-strip")
    @State private var showingPhotoPicker = false
    @State private var photoPickerAppends = false
    @State private var showingFileImporter = false
    @State private var fileImporterAppends = false
    @State private var showingCameraCapture = false
    @State private var showingAdvanced = false
    @State private var exportingRow: JXLSceneSavedRow?
    @State private var savingPhotoRowID: UUID?
    @State private var savedPhotoTick = 0

    var body: some View {
        NavigationStack {
            contentLayout
                .navigationTitle("Scene")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { sceneToolbar }
        }
        .onAppear {
            sceneVM.loadDebugSampleIfRequested()
        }
        .sheet(isPresented: $showingPhotoPicker) {
            FullQualityPhotoPickerSheet(selectionLimit: 0) { results in
                if !results.isEmpty {
                    sceneVM.importPickedPhotos(results, append: photoPickerAppends)
                }
            }
            .ignoresSafeArea()
        }
        .sheet(isPresented: $showingCameraCapture) {
            JXLPanoramaCameraSheet { urls in
                if !urls.isEmpty {
                    sceneVM.importCapturedCameraURLs(urls)
                }
            }
        }
        .sheet(isPresented: $sceneVM.showingSourceSheet) {
            JXLPanoramaSourceSheet(
                sceneVM: sceneVM,
                onChoosePhotos: {
                    sceneVM.showingSourceSheet = false
                    photoPickerAppends = !sceneVM.sourceFrames.isEmpty
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        showingPhotoPicker = true
                    }
                },
                onOpenFiles: {
                    sceneVM.showingSourceSheet = false
                    fileImporterAppends = !sceneVM.sourceFrames.isEmpty
                    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                        showingFileImporter = true
                    }
                }
            )
        }
        .sheet(item: $sceneVM.openedPreview) { preview in
            JXLViewerSheet(image: preview.image, info: preview.info, media: preview.media)
        }
        .sheet(item: $sceneVM.lookAroundItem) { item in
            JXLPanoramaLookAroundSheet(item: item)
        }
        .sheet(item: $sceneVM.littlePlanetItem) { item in
            JXLLittlePlanetSheet(item: item, sceneVM: sceneVM)
        }
        .fileImporter(
            isPresented: $showingFileImporter,
            allowedContentTypes: [.image, .folder, JXLUTType.jpegXL],
            allowsMultipleSelection: true
        ) { res in
            if case .success(let urls) = res, !urls.isEmpty {
                sceneVM.importFileURLs(urls, append: fileImporterAppends)
            }
        }
        .fileExporter(
            isPresented: Binding(
                get: { exportingRow != nil },
                set: { if !$0 { exportingRow = nil } }
            ),
            document: exportingRow.flatMap { row in
                if let url = row.fileURL, FileManager.default.fileExists(atPath: url.path) {
                    return JXLFileDocument(fileURL: url)
                }
                return row.jxlBytes.map { JXLFileDocument(data: $0) }
            },
            contentType: JXLUTType.jpegXL,
            defaultFilename: exportingRow?.filename ?? "panorama.jxl"
        ) { result in
            if case .failure(let error) = result, !JXLUserErrorFormatter.isUserCanceled(error) {
                sceneVM.problemText = "Export failed: \(JXLUserErrorFormatter.plainMessage(for: error))"
            }
        }
        .alert(
            "Couldn\u{2019}t finish",
            isPresented: Binding(
                get: { sceneVM.problemText != nil },
                set: { if !$0 { sceneVM.problemText = nil } }
            ),
            presenting: sceneVM.problemText
        ) { _ in
            Button("OK", role: .cancel) {}
        } message: { msg in
            Text(msg)
        }
        .onDrop(of: [.fileURL, .folder, .image, JXLUTType.jpegXL], isTargeted: nil) { providers in
            guard !providers.isEmpty else { return false }
            Task {
                let staged = await JXLDropStager.stageProviders(providers, allowVideo: false)
                guard !staged.urls.isEmpty else { return }
                sceneVM.importFileURLs(staged.urls, append: false, cleanupDirectory: staged.stagingDirectory)
            }
            return true
        }
        .onGeometryChange(for: CGFloat.self) { geo in
            geo.size.width
        } action: { width in
            if width > 0 {
                containerWidth = width
            }
        }
        .sensoryFeedback(.success, trigger: savedPhotoTick)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-screen")
    }

    @ToolbarContentBuilder
    private var sceneToolbar: some ToolbarContent {
        if sceneVM.hasContent {
            ToolbarItemGroup(placement: .topBarTrailing) {
                if !sceneVM.sourceFrames.isEmpty {
                    Button {
                        sceneVM.showingSourceSheet = true
                    } label: {
                        Label("\(sceneVM.sourceFrames.count) Photos", systemImage: "photo.stack")
                    }
                    .accessibilityHint("Reviews, adds, or removes source photos for this panorama.")
                    .accessibilityIdentifier("jxl-scene-photos-button")
                }

                Menu {
                    Button("Choose Photos", systemImage: "photo.on.rectangle") {
                        photoPickerAppends = false
                        showingPhotoPicker = true
                    }
                    Button("Open Files", systemImage: "folder") {
                        fileImporterAppends = false
                        showingFileImporter = true
                    }
                    if JXLPanoramaCameraAvailability.hasBackCamera {
                        Button("Capture Panorama", systemImage: "camera.viewfinder") {
                            showingCameraCapture = true
                        }
                    }
                    if !sceneVM.sourceFrames.isEmpty {
                        Section {
                            Button("Add More Photos", systemImage: "plus.rectangle.on.rectangle") {
                                photoPickerAppends = true
                                showingPhotoPicker = true
                            }
                            Button("Start Over", systemImage: "trash", role: .destructive) {
                                sceneVM.startOver()
                            }
                        }
                    }
                } label: {
                    Label("New", systemImage: "plus")
                }
                .accessibilityHint("Starts a new panorama from Photos, Files, or the camera.")
                .accessibilityIdentifier("jxl-scene-new-menu")
            }
        } else if JXLPanoramaCameraAvailability.hasBackCamera {
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    showingCameraCapture = true
                } label: {
                    Label("Capture", systemImage: "camera.viewfinder")
                }
                .accessibilityHint("Opens guided camera capture to take overlapping panorama photos.")
                .accessibilityIdentifier("jxl-scene-capture")
            }
        }
    }

    @ViewBuilder
    private var contentLayout: some View {
        if !sceneVM.hasContent {
            emptyState
        } else if horizontalSizeClass == .regular && containerWidth >= 680 && !dynamicTypeSize.isAccessibilitySize {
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
            Image(systemName: "pano")
                .font(.system(size: 56, weight: .light))
                .foregroundStyle(.tint)
                .accessibilityHidden(true)

            Text("Panorama")
                .font(.title.weight(.bold))
                .multilineTextAlignment(.center)

            Text("Stitch overlapping photos into one seamless panorama, or open any panorama to look around or make a little planet.")
                .font(.body)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .frame(maxWidth: 350)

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

    @ViewBuilder
    private var intakeButtons: some View {
        Button("Choose Photos", systemImage: "photo.on.rectangle") {
            photoPickerAppends = false
            showingPhotoPicker = true
        }
        .buttonStyle(.glassProminent)
        .accessibilityHint("Picks overlapping photos or an existing panorama from your Photos library.")
        .accessibilityIdentifier("jxl-scene-choose-photos")

        Button("Open Files", systemImage: "folder") {
            fileImporterAppends = false
            showingFileImporter = true
        }
        .buttonStyle(.glass)
        .accessibilityHint("Picks overlapping photos, folders, or an existing panorama from Files.")
        .accessibilityIdentifier("jxl-scene-open-files")
    }

    // MARK: - Narrow (iPhone) & Wide (iPad) Workspaces

    private var narrowWorkspace: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                panoramaStageSection
                if sceneVM.panorama != nil {
                    experienceTiles
                }
                if !sceneVM.savedRows.isEmpty {
                    savedListSection
                }
                if sceneVM.sourceFrames.count >= 2 {
                    sourceStripSection
                }
                advancedCard
            }
            .padding(.horizontal, 16)
            .padding(.top, 12)
            .padding(.bottom, 20)
        }
        .safeAreaInset(edge: .bottom) {
            bottomPrimaryBar
                .padding(.horizontal, 16)
                .padding(.bottom, 8)
        }
    }

    private var wideWorkspace: some View {
        HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 16) {
                widePanoramaStageSection
                if sceneVM.sourceFrames.count >= 2 {
                    sourceStripSection
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, 20)
            .padding(.bottom, 12)
            .frame(maxWidth: .infinity, maxHeight: .infinity)

            Divider()

            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if sceneVM.panorama != nil {
                        experienceTiles
                    }
                    if !sceneVM.savedRows.isEmpty {
                        savedListSection
                    }
                    advancedCard
                }
                .padding(20)
            }
            .safeAreaInset(edge: .bottom) {
                bottomPrimaryBar
                    .padding(.horizontal, 20)
                    .padding(.bottom, 12)
            }
            .frame(width: 380)
        }
    }

    // MARK: - Panorama Stage

    @ViewBuilder
    private var panoramaStageSection: some View {
        if sceneVM.isStitching {
            VStack(spacing: 14) {
                if !sceneVM.sourceFrames.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(sceneVM.sourceFrames.prefix(5)) { frame in
                            Image(uiImage: frame.thumbnail)
                                .resizable()
                                .aspectRatio(4.0 / 3.0, contentMode: .fill)
                                .frame(height: 54)
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                }
                ProgressView()
                Text(sceneVM.stitchStatusText.isEmpty ? "Building panorama" : sceneVM.stitchStatusText)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, minHeight: 190)
            .padding(20)
            .glassEffect(.regular, in: .rect(cornerRadius: 24))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("jxl-scene-stitching")
        } else if let pano = sceneVM.panorama {
            VStack(alignment: .leading, spacing: 10) {
                Button {
                    sceneVM.openLookAround()
                } label: {
                    Image(uiImage: pano.previewImage)
                        .resizable()
                        .aspectRatio(contentMode: .fit)
                        .frame(maxWidth: .infinity)
                        .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                        .overlay(
                            RoundedRectangle(cornerRadius: 20, style: .continuous)
                                .strokeBorder(.primary.opacity(0.08), lineWidth: 1)
                        )
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Panorama preview")
                .accessibilityHint("Opens full-screen interactive Look Around.")
                .accessibilityIdentifier("jxl-scene-preview")

                HStack {
                    Text(pano.frameCount > 1 ? "\(pano.frameCount) photos \u{00B7} \(pano.kindLabel)" : pano.kindLabel)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(pano.dimensionsText)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 4)
            }
        } else if !sceneVM.sourceFrames.isEmpty {
            VStack(spacing: 12) {
                Text("\(JXLWords.photos(sceneVM.sourceFrames.count)) selected")
                    .font(.headline)
                Button("Review Photos") {
                    sceneVM.showingSourceSheet = true
                }
                .buttonStyle(.glass)
            }
            .frame(maxWidth: .infinity, minHeight: 150)
            .padding(20)
            .glassEffect(.regular, in: .rect(cornerRadius: 22))
        }
    }

    @ViewBuilder
    private var widePanoramaStageSection: some View {
        if sceneVM.isStitching {
            VStack(spacing: 14) {
                if !sceneVM.sourceFrames.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(sceneVM.sourceFrames.prefix(5)) { frame in
                            Image(uiImage: frame.thumbnail)
                                .resizable()
                                .aspectRatio(4.0 / 3.0, contentMode: .fill)
                                .frame(height: 54)
                                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                        }
                    }
                }
                ProgressView()
                Text(sceneVM.stitchStatusText.isEmpty ? "Building panorama" : sceneVM.stitchStatusText)
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(20)
            .glassEffect(.regular, in: .rect(cornerRadius: 24))
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("jxl-scene-stitching")
        } else if let pano = sceneVM.panorama {
            VStack(alignment: .leading, spacing: 10) {
                JXLPanoramaInlineLookAroundView(panorama: pano)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)

                HStack {
                    Text(pano.frameCount > 1 ? "\(pano.frameCount) photos \u{00B7} \(pano.kindLabel)" : pano.kindLabel)
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.secondary)
                    Spacer(minLength: 8)
                    Text(pano.dimensionsText)
                        .font(.footnote.monospacedDigit())
                        .foregroundStyle(.secondary)
                }
                .padding(.horizontal, 4)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if !sceneVM.sourceFrames.isEmpty {
            VStack(spacing: 12) {
                Text("\(JXLWords.photos(sceneVM.sourceFrames.count)) selected")
                    .font(.headline)
                Button("Review Photos") {
                    sceneVM.showingSourceSheet = true
                }
                .buttonStyle(.glass)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .padding(20)
            .glassEffect(.regular, in: .rect(cornerRadius: 24))
        }
    }

    // MARK: - Look Around & Little Planet Tiles

    private var experienceTiles: some View {
        let tileStack = dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(spacing: 12))
            : AnyLayout(HStackLayout(spacing: 12))
        return GlassEffectContainer(spacing: 12) {
            tileStack {
                Button {
                    sceneVM.openLookAround()
                } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "pano")
                            .font(.title2)
                            .foregroundStyle(.tint)
                        Text("Look Around")
                            .font(.headline)
                            .foregroundStyle(.primary)
                        Text("Explore in 3D")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .contentShape(.rect(cornerRadius: 20))
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 20))
                .overlay {
                    if colorSchemeContrast == .increased {
                        RoundedRectangle(cornerRadius: 20)
                            .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                    }
                }
                .hoverEffect(.highlight)
                .accessibilityHint("Opens full-screen 3D Look Around for this panorama.")
                .accessibilityIdentifier("jxl-scene-look-around")

                Button {
                    sceneVM.openLittlePlanet()
                } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        Image(systemName: "globe")
                            .font(.title2)
                            .foregroundStyle(.tint)
                        Text("Little Planet")
                            .font(.headline)
                            .foregroundStyle(.primary)
                        Text("Wrap into a globe")
                            .font(.caption)
                            .foregroundStyle(.secondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(14)
                    .contentShape(.rect(cornerRadius: 20))
                }
                .buttonStyle(.plain)
                .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 20))
                .overlay {
                    if colorSchemeContrast == .increased {
                        RoundedRectangle(cornerRadius: 20)
                            .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
                    }
                }
                .hoverEffect(.highlight)
                .accessibilityHint("Opens Little Planet studio to wrap this panorama into a stereographic globe.")
                .accessibilityIdentifier("jxl-scene-little-planet")
            }
        }
    }

    // MARK: - Source Photos Strip

    private var sourceStripSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("Source Photos")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                Button("Edit") {
                    sceneVM.showingSourceSheet = true
                }
                .font(.subheadline)
                .accessibilityHint("Opens the source photo list to add or remove frames.")
                .accessibilityIdentifier("jxl-scene-edit-sources")
            }
            .padding(.horizontal, 2)

            let stripMetrics = JXLThumbnailCellMetrics.fixedPointSize(width: 84, height: 63, displayScale: displayScale)
            ScrollView(.horizontal, showsIndicators: false) {
                LazyHStack(spacing: 8) {
                    ForEach(Array(sceneVM.sourceFrames.enumerated()), id: \.element.id) { index, frame in
                        ZStack(alignment: .topLeading) {
                            JXLSceneSourceThumbnailView(
                                frame: frame,
                                targetPixelSize: stripMetrics.targetPixelSize
                            )
                            .aspectRatio(4.0 / 3.0, contentMode: .fill)
                            .frame(width: 84, height: 63)
                            .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
                            .overlay(
                                RoundedRectangle(cornerRadius: 12, style: .continuous)
                                    .strokeBorder(.primary.opacity(0.08), lineWidth: 1)
                            )

                            Text("\(index + 1)")
                                .font(.caption2.weight(.bold).monospacedDigit())
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .glassEffect(.regular, in: .capsule)
                                .padding(5)
                        }
                        .onAppear {
                            stripPrefetcher.cellDidAppear(
                                index: index,
                                itemCount: sceneVM.sourceFrames.count,
                                metrics: stripMetrics,
                                aheadRows: 10,
                                behindRows: 4,
                                itemAt: { idx in
                                    guard idx >= 0, idx < sceneVM.sourceFrames.count else { return JXLThumbnailItemDescriptor() }
                                    let f = sceneVM.sourceFrames[idx]
                                    return JXLThumbnailItemDescriptor(
                                        photoAssetIdentifier: f.assetLocalIdentifier,
                                        sourceFilePath: f.fileURL.path
                                    )
                                }
                            )
                        }
                        .onDisappear {
                            stripPrefetcher.cellDidDisappear(
                                index: index,
                                itemCount: sceneVM.sourceFrames.count,
                                metrics: stripMetrics,
                                aheadRows: 10,
                                behindRows: 4,
                                itemAt: { idx in
                                    guard idx >= 0, idx < sceneVM.sourceFrames.count else { return JXLThumbnailItemDescriptor() }
                                    let f = sceneVM.sourceFrames[idx]
                                    return JXLThumbnailItemDescriptor(
                                        photoAssetIdentifier: f.assetLocalIdentifier,
                                        sourceFilePath: f.fileURL.path
                                    )
                                }
                            )
                        }
                    }

                    Button {
                        sceneVM.showingSourceSheet = true
                    } label: {
                        Image(systemName: "plus")
                            .font(.title3.weight(.medium))
                            .frame(width: 56, height: 63)
                            .contentShape(.rect(cornerRadius: 12))
                    }
                    .buttonStyle(.plain)
                    .glassEffect(.regular.interactive(), in: .rect(cornerRadius: 12))
                    .accessibilityLabel("Add photos")
                    .accessibilityHint("Opens source photos to add more frames to this panorama.")
                }
            }
            .frame(height: 63)
            .onDisappear {
                stripPrefetcher.stop()
            }
        }
    }

    // MARK: - Primary Save Bar

    @ViewBuilder
    private var bottomPrimaryBar: some View {
        if sceneVM.panorama != nil {
            Button {
                sceneVM.saveCurrentPanorama()
            } label: {
                HStack(spacing: 8) {
                    if sceneVM.isSaving {
                        ProgressView()
                            .controlSize(.small)
                    } else {
                        Image(systemName: "square.and.arrow.down")
                    }
                    Text(sceneVM.isSaving ? "Saving JPEG XL" : "Save JPEG XL")
                        .font(.headline)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 6)
            }
            .buttonStyle(.glassProminent)
            .controlSize(.large)
            .disabled(sceneVM.isSaving || sceneVM.isStitching)
            .accessibilityHint("Encodes and saves the stitched panorama as a JPEG XL file.")
            .accessibilityIdentifier("jxl-scene-save")
        }
    }

    // MARK: - Collapsed Advanced Card

    private var advancedCard: some View {
        DisclosureGroup(isExpanded: $showingAdvanced) {
            VStack(alignment: .leading, spacing: 14) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("Quality")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Picker("Quality", selection: $sceneVM.qualityChoice) {
                        ForEach(JXLPanoramaQualityChoice.allCases) { choice in
                            Text(choice.title).tag(choice)
                        }
                    }
                    .modifier(JXLAdaptiveSegmentedPickerStyle())
                    .accessibilityHint("Selects visual quality for exported panorama JPEG XL files.")
                    .accessibilityIdentifier("jxl-scene-quality")
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("Projection")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Picker("Projection", selection: $sceneVM.stitchOptions.layout) {
                        ForEach(JXLPanoramaLayoutChoice.allCases) { layout in
                            Text(layout.title).tag(layout)
                        }
                    }
                    .modifier(JXLAdaptiveSegmentedPickerStyle())
                    .accessibilityHint("Selects automatic, cylindrical, or spherical panorama projection.")
                    .onChange(of: sceneVM.stitchOptions.layout) { _, _ in
                        sceneVM.restitchCurrentFrames()
                    }
                }

                VStack(alignment: .leading, spacing: 6) {
                    Text("Longer side")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                    Picker("Longer side", selection: $sceneVM.stitchOptions.size) {
                        ForEach(JXLPanoramaSizeChoice.allCases) { choice in
                            Text(choice.title).tag(choice)
                        }
                    }
                    .modifier(JXLAdaptiveSegmentedPickerStyle())
                    .accessibilityHint("Selects the maximum pixel dimension of the stitched panorama.")
                    .onChange(of: sceneVM.stitchOptions.size) { _, _ in
                        sceneVM.restitchCurrentFrames()
                    }
                }

                if sceneVM.sourceFrames.count >= 2 {
                    Toggle("Straighten horizon", isOn: $sceneVM.stitchOptions.straightenHorizon)
                        .font(.subheadline)
                        .accessibilityHint("Levels camera roll across the stitched panorama.")
                        .onChange(of: sceneVM.stitchOptions.straightenHorizon) { _, _ in
                            sceneVM.restitchCurrentFrames()
                        }

                    Toggle("Match exposure", isOn: $sceneVM.stitchOptions.matchExposure)
                        .font(.subheadline)
                        .accessibilityHint("Balances brightness across overlapping frames.")
                        .onChange(of: sceneVM.stitchOptions.matchExposure) { _, _ in
                            sceneVM.restitchCurrentFrames()
                        }

                    Toggle("Crop edges", isOn: $sceneVM.stitchOptions.cropEdges)
                        .font(.subheadline)
                        .accessibilityHint("Trims uneven borders around the stitched panorama.")
                        .onChange(of: sceneVM.stitchOptions.cropEdges) { _, _ in
                            sceneVM.restitchCurrentFrames()
                        }
                }

                Toggle("Progressive JPEG XL", isOn: $sceneVM.progressive)
                    .font(.subheadline)
                    .accessibilityHint("Stores a progressive preview pass in saved JPEG XL panoramas.")

                if !sceneVM.savedRows.isEmpty && !sceneVM.isSaving {
                    Button(role: .destructive) {
                        sceneVM.clearSavedRows()
                    } label: {
                        Label("Clear saved", systemImage: "trash")
                            .font(.subheadline)
                    }
                    .accessibilityIdentifier("jxl-scene-clear-saved")
                }
            }
            .padding(.top, 12)
        } label: {
            HStack {
                Text("Advanced")
                    .font(.subheadline.weight(.semibold))
                Spacer()
                if !showingAdvanced {
                    Text(sceneVM.advancedSummary)
                        .font(.subheadline)
                        .foregroundStyle(Color(uiColor: .secondaryLabel))
                        .lineLimit(1)
                }
            }
        }
        .padding(16)
        .glassEffect(.regular, in: .rect(cornerRadius: 20))
        .overlay {
            if colorSchemeContrast == .increased {
                RoundedRectangle(cornerRadius: 20)
                    .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-advanced")
    }

    // MARK: - Saved JPEG XL List

    private var savedListSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(sceneVM.savedRows.enumerated()), id: \.element.id) { index, row in
                savedRowCard(row: row, index: index)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-saved-list")
    }

    private func savedRowCard(row: JXLSceneSavedRow, index: Int) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(row.filename)
                        .font(.subheadline.weight(.semibold))
                        .lineLimit(1)
                        .truncationMode(.middle)
                        .accessibilityIdentifier("jxl-scene-row-name-\(index)")

                    Text(row.note)
                        .font(.caption)
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                        .accessibilityIdentifier("jxl-scene-row-note-\(index)")
                }
                Spacer(minLength: 0)
                if row.isSaving {
                    ProgressView()
                        .controlSize(.small)
                }
            }

            if !row.isSaving, row.jxlBytes != nil {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 8) { savedRowButtons(row: row, index: index) }
                    VStack(alignment: .leading, spacing: 8) { savedRowButtons(row: row, index: index) }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(14)
        .glassEffect(.regular, in: .rect(cornerRadius: 18))
        .overlay {
            if colorSchemeContrast == .increased {
                RoundedRectangle(cornerRadius: 18)
                    .strokeBorder(Color.primary.opacity(0.35), lineWidth: 1)
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-row-\(index)")
    }

    @ViewBuilder
    private func savedRowButtons(row: JXLSceneSavedRow, index: Int) -> some View {
        if let fileURL = row.fileURL {
                        ShareLink(item: fileURL) {
                            Text("Share")
                        }
                        .buttonStyle(.bordered)
                        .controlSize(.small)
                        .accessibilityHint("Shares \(row.filename).")
                        .accessibilityIdentifier("jxl-scene-row-share-\(index)")
                    }

                    Menu {
                        Button {
                            savingPhotoRowID = row.id
                            Task {
                                let ok = await sceneVM.saveRowToPhotos(row)
                                savingPhotoRowID = nil
                                if ok { savedPhotoTick += 1 }
                            }
                        } label: {
                            Label("Save to Photos", systemImage: "photo.badge.plus")
                        }
                        .disabled(savingPhotoRowID == row.id)

                        Button {
                            exportingRow = row
                        } label: {
                            Label("Save to Files", systemImage: "folder")
                        }
                    } label: {
                        Text("Save")
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityHint("Saves \(row.filename) to Photos or Files.")
                    .accessibilityIdentifier("jxl-scene-row-save-\(index)")

                    Button("Open") {
                        sceneVM.openSavedRow(row)
                    }
                    .buttonStyle(.bordered)
                    .controlSize(.small)
                    .accessibilityHint("Opens \(row.filename) in the JPEG XL viewer.")
                    .accessibilityIdentifier("jxl-scene-row-open-\(index)")

        if row.exportKind == .panorama {
            Button("Look Around") {
                sceneVM.openLookAround(for: row)
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
            .accessibilityHint("Explores \(row.filename) in 3D Look Around.")
            .accessibilityIdentifier("jxl-scene-row-pano-\(index)")
        }
    }
}

// MARK: - Inline Hero Look Around Stage (iPad)

private struct JXLPanoramaInlineLookAroundView: View {
    let panorama: JXLStitchedPanorama

    @State private var yaw: Float = 0
    @State private var pitch: Float
    @State private var fovDegrees: Float
    @State private var dragStartYaw: Float = 0
    @State private var dragStartPitch: Float = 0
    @State private var dragActive = false
    @State private var pinchStartFov: Float
    @State private var pinchActive = false
    @State private var viewportAspect: Float = 0.6

    init(panorama: JXLStitchedPanorama) {
        self.panorama = panorama
        let initialFov = Self.defaultFov(for: panorama.projection)
        let initialPitch: Float = panorama.projection.isFull360 ? 0.04 : 0
        _pitch = State(initialValue: initialPitch)
        _fovDegrees = State(initialValue: initialFov)
        _pinchStartFov = State(initialValue: initialFov)
    }

    private static func defaultFov(for projection: JXLPanoramaProjection) -> Float {
        if projection.isFull360 {
            return 75
        }
        return max(32, min(72, projection.verticalSpanRadians * (180.0 / .pi) * 0.88))
    }

    private var defaultFov: Float {
        Self.defaultFov(for: panorama.projection)
    }

    private var maxAllowedFov: Float {
        if panorama.projection.isFull360 {
            return 105
        }
        return max(34, min(90, panorama.projection.verticalSpanRadians * (180.0 / .pi) * 0.96))
    }

    private var defaultPitch: Float {
        panorama.projection.isFull360 ? 0.04 : 0
    }

    private var hasAdjustedView: Bool {
        abs(yaw) > 0.02 || abs(pitch - defaultPitch) > 0.02 || abs(fovDegrees - defaultFov) > 1.0
    }

    var body: some View {
        GeometryReader { geo in
            ZStack {
                JXLPanoramaLookAroundMetalView(
                    rgbaBytes: panorama.rgbaBytes,
                    width: panorama.width,
                    height: panorama.height,
                    projection: panorama.projection,
                    yaw: yaw,
                    pitch: pitch,
                    fovDegrees: fovDegrees,
                    textureID: panorama.id,
                    accessibilityID: "jxl-scene-preview",
                    onAccessibilityAdjust: { dy, dp, dfov in
                        fovDegrees = min(maxAllowedFov, max(24, fovDegrees + dfov))
                        let clamped = panorama.projection.clampedLookAngles(
                            yaw: yaw + dy,
                            pitch: pitch + dp,
                            fovDegrees: fovDegrees,
                            aspect: viewportAspect
                        )
                        yaw = clamped.yaw
                        pitch = clamped.pitch
                    }
                )
                .gesture(lookDragGesture)
                .simultaneousGesture(fovMagnifyGesture)
                .accessibilityLabel(panorama.projection.isFull360 ? "360 degree panorama" : "Interactive panorama")
                .accessibilityHint("Drag to look around, pinch to zoom, or use VoiceOver actions.")
                .accessibilityIdentifier("jxl-scene-preview")

                VStack {
                    if hasAdjustedView {
                        HStack {
                            Spacer()
                            Button("Reset") {
                                yaw = 0
                                pitch = defaultPitch
                                fovDegrees = defaultFov
                            }
                            .font(.caption.weight(.semibold))
                            .buttonStyle(.glass)
                            .controlSize(.small)
                            .accessibilityHint("Resets the panorama view to center and default zoom.")
                            .accessibilityIdentifier("jxl-scene-hero-reset")
                        }
                        .padding(14)
                    }

                    Spacer(minLength: 0)

                    Text("Drag to look around \u{00B7} pinch to zoom")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.bottom, 16)
                        .allowsHitTesting(false)
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(.primary.opacity(0.08), lineWidth: 1)
                    .allowsHitTesting(false)
            )
            .onAppear {
                syncViewport(for: geo.size, resetCamera: true)
            }
            .onChange(of: geo.size) { _, newSize in
                syncViewport(for: newSize, resetCamera: false)
            }
            .onChange(of: panorama.id) { _, _ in
                syncViewport(for: geo.size, resetCamera: true)
            }
        }
    }

    private func syncViewport(for size: CGSize, resetCamera: Bool) {
        guard size.width > 0, size.height > 0 else { return }
        viewportAspect = Float(size.width / size.height)
        if resetCamera {
            yaw = 0
            pitch = defaultPitch
            fovDegrees = defaultFov
        }
        let clamped = panorama.projection.clampedLookAngles(
            yaw: yaw,
            pitch: pitch,
            fovDegrees: fovDegrees,
            aspect: viewportAspect
        )
        yaw = clamped.yaw
        pitch = clamped.pitch
    }

    private var lookDragGesture: some Gesture {
        DragGesture(minimumDistance: 1)
            .onChanged { value in
                if !dragActive {
                    dragActive = true
                    dragStartYaw = yaw
                    dragStartPitch = pitch
                }
                let sensitivity: Float = 0.0045 * (fovDegrees / 70.0)
                let nextYaw = dragStartYaw - Float(value.translation.width) * sensitivity
                let nextPitch = dragStartPitch + Float(value.translation.height) * sensitivity
                let clamped = panorama.projection.clampedLookAngles(
                    yaw: nextYaw,
                    pitch: nextPitch,
                    fovDegrees: fovDegrees,
                    aspect: viewportAspect
                )
                yaw = clamped.yaw
                pitch = clamped.pitch
            }
            .onEnded { _ in
                dragActive = false
            }
    }

    private var fovMagnifyGesture: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                if !pinchActive {
                    pinchActive = true
                    pinchStartFov = fovDegrees
                }
                let mag = Float(max(0.35, min(3.0, value.magnification)))
                fovDegrees = min(maxAllowedFov, max(24, pinchStartFov / mag))
                let clamped = panorama.projection.clampedLookAngles(
                    yaw: yaw,
                    pitch: pitch,
                    fovDegrees: fovDegrees,
                    aspect: viewportAspect
                )
                yaw = clamped.yaw
                pitch = clamped.pitch
            }
            .onEnded { _ in
                pinchActive = false
            }
    }
}

// MARK: - Choosing & Managing Source Photos Sheet

struct JXLPanoramaSourceSheet: View {
    @ObservedObject var sceneVM: JXLSceneViewModel
    let onChoosePhotos: () -> Void
    let onOpenFiles: () -> Void

    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.displayScale) private var displayScale
    @State private var sheetWidth: CGFloat = 600
    @State private var sheetPrefetcher = JXLThumbnailWindowPrefetcher(surfaceID: "scene-source-grid")

    private var columnCount: Int {
        horizontalSizeClass == .regular ? 3 : 2
    }

    private var columns: [GridItem] {
        Array(repeating: GridItem(.flexible(), spacing: 12), count: columnCount)
    }

    private var gridMetrics: JXLThumbnailCellMetrics {
        JXLThumbnailCellMetrics.fixedColumnGrid(
            containerWidth: sheetWidth,
            horizontalPadding: 40,
            columns: columnCount,
            spacing: 12,
            heightToWidthRatio: 0.75,
            displayScale: displayScale
        )
    }

    var body: some View {
        let metrics = gridMetrics
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text(sceneVM.sourceFrames.count >= 2
                         ? "Overlapping photos are ordered, aligned, and blended automatically."
                         : "Pick overlapping photos to stitch a panorama, or open one existing panorama.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)

                    if !sceneVM.sourceFrames.isEmpty {
                        LazyVGrid(columns: columns, spacing: 12) {
                            ForEach(Array(sceneVM.sourceFrames.enumerated()), id: \.element.id) { index, frame in
                                VStack(alignment: .leading, spacing: 6) {
                                    ZStack {
                                        JXLSceneSourceThumbnailView(
                                            frame: frame,
                                            targetPixelSize: metrics.targetPixelSize
                                        )
                                        .aspectRatio(4.0 / 3.0, contentMode: .fill)
                                        .frame(maxWidth: .infinity)
                                        .clipShape(RoundedRectangle(cornerRadius: 14, style: .continuous))

                                        VStack {
                                            HStack {
                                                Text("\(index + 1)")
                                                    .font(.caption.weight(.bold).monospacedDigit())
                                                    .padding(.horizontal, 8)
                                                    .padding(.vertical, 3)
                                                    .glassEffect(.regular, in: .capsule)
                                                Spacer()
                                                Button {
                                                    sceneVM.removeSourceFrame(id: frame.id)
                                                } label: {
                                                    Image(systemName: "xmark")
                                                        .font(.caption2.weight(.bold))
                                                        .foregroundStyle(.primary)
                                                        .frame(width: 24, height: 24)
                                                        .glassEffect(.regular.interactive(), in: .circle)
                                                        .frame(minWidth: 44, minHeight: 44, alignment: .topTrailing)
                                                        .contentShape(Rectangle())
                                                }
                                                .buttonStyle(.plain)
                                                .hoverEffect(.highlight)
                                                .accessibilityLabel("Remove \(frame.filename)")
                                                .accessibilityHint("Removes this photo from the panorama sources.")
                                            }
                                            Spacer()
                                        }
                                        .padding(8)
                                    }

                                    Text("\(JXLWords.name(frame.filename)) \u{00B7} \(frame.pixelWidth) \u{00D7} \(frame.pixelHeight)")
                                        .font(.caption.monospacedDigit())
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }
                                .onAppear {
                                    sheetPrefetcher.cellDidAppear(
                                        index: index,
                                        itemCount: sceneVM.sourceFrames.count,
                                        metrics: metrics,
                                        itemAt: { idx in
                                            guard idx >= 0, idx < sceneVM.sourceFrames.count else { return JXLThumbnailItemDescriptor() }
                                            let f = sceneVM.sourceFrames[idx]
                                            return JXLThumbnailItemDescriptor(
                                                photoAssetIdentifier: f.assetLocalIdentifier,
                                                sourceFilePath: f.fileURL.path
                                            )
                                        }
                                    )
                                }
                                .onDisappear {
                                    sheetPrefetcher.cellDidDisappear(
                                        index: index,
                                        itemCount: sceneVM.sourceFrames.count,
                                        metrics: metrics,
                                        itemAt: { idx in
                                            guard idx >= 0, idx < sceneVM.sourceFrames.count else { return JXLThumbnailItemDescriptor() }
                                            let f = sceneVM.sourceFrames[idx]
                                            return JXLThumbnailItemDescriptor(
                                                photoAssetIdentifier: f.assetLocalIdentifier,
                                                sourceFilePath: f.fileURL.path
                                            )
                                        }
                                    )
                                }
                            }
                        }
                        .onChange(of: metrics) { _, updated in
                            sheetPrefetcher.updateMetrics(
                                updated,
                                itemCount: sceneVM.sourceFrames.count,
                                itemAt: { idx in
                                    guard idx >= 0, idx < sceneVM.sourceFrames.count else { return JXLThumbnailItemDescriptor() }
                                    let f = sceneVM.sourceFrames[idx]
                                    return JXLThumbnailItemDescriptor(
                                        photoAssetIdentifier: f.assetLocalIdentifier,
                                        sourceFilePath: f.fileURL.path
                                    )
                                }
                            )
                        }
                        .onDisappear {
                            sheetPrefetcher.stop()
                        }
                    }

                    GlassEffectContainer(spacing: 10) {
                        ViewThatFits(in: .horizontal) {
                            HStack(spacing: 10) { sourceSheetAddButtons }
                            VStack(spacing: 8) { sourceSheetAddButtons }
                        }
                    }
                    .padding(.top, 4)
                }
                .padding(20)
            }
            .onGeometryChange(for: CGFloat.self) { geo in
                geo.size.width
            } action: { width in
                if width > 0 {
                    sheetWidth = width
                }
            }
            .safeAreaBar(edge: .bottom, spacing: 0) {
                Button {
                    dismiss()
                    sceneVM.restitchCurrentFrames()
                } label: {
                    Text(sceneVM.sourceFrames.count >= 2 ? "Stitch Panorama" : "Open Panorama")
                        .font(.headline)
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .disabled(sceneVM.sourceFrames.isEmpty)
                .padding(.horizontal, 20)
                .padding(.top, 10)
                .padding(.bottom, 12)
                .accessibilityHint("Stitches the selected photos into a panorama.")
                .accessibilityIdentifier("jxl-scene-stitch-go")
            }
            .navigationTitle(sceneVM.sourceFrames.isEmpty ? "Choose Photos" : "\(JXLWords.photos(sceneVM.sourceFrames.count))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close") {
                        dismiss()
                    }
                    .accessibilityHint("Closes the source photos sheet.")
                    .accessibilityIdentifier("jxl-scene-source-close")
                }
            }
        }
        .presentationSizing(.page)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-source-sheet")
    }

    @ViewBuilder
    private var sourceSheetAddButtons: some View {
        Button("Add Photos", systemImage: "photo.on.rectangle") {
            onChoosePhotos()
        }
        .buttonStyle(.glass)
        .frame(maxWidth: .infinity)
        .accessibilityHint("Picks additional overlapping photos from your Photos library.")
        .accessibilityIdentifier("jxl-scene-sheet-add-photos")

        Button("Add Files", systemImage: "folder") {
            onOpenFiles()
        }
        .buttonStyle(.glass)
        .frame(maxWidth: .infinity)
        .accessibilityHint("Picks additional overlapping image files from Files.")
        .accessibilityIdentifier("jxl-scene-sheet-add-files")
    }
}

// MARK: - Interactive 360° & Wide Panorama Look Around Sheet (Reused & Upgraded)

struct JXLPanoramaLookAroundSheet: View {
    let item: JXLSceneLookAroundItem

    @Environment(\.dismiss) private var dismiss
    @StateObject private var motion = JXLDeviceMotionLookController()
    @State private var yaw: Float = 0
    @State private var pitch: Float = 0
    @State private var fovDegrees: Float = 66
    @State private var dragStartYaw: Float = 0
    @State private var dragStartPitch: Float = 0
    @State private var dragActive = false
    @State private var pinchStartFov: Float = 66
    @State private var pinchActive = false
    @State private var viewportAspect: Float = 0.6

    private var defaultFov: Float {
        if item.projection.isFull360 {
            return 75
        }
        // Keep vertical FOV inside wide panorama coverage so initial view fills the screen cleanly.
        let maxV = max(32, min(72, item.projection.verticalSpanRadians * (180.0 / .pi) * 0.88))
        return maxV
    }

    private var maxAllowedFov: Float {
        if item.projection.isFull360 {
            return 105
        }
        return max(34, min(90, item.projection.verticalSpanRadians * (180.0 / .pi) * 0.96))
    }

    var body: some View {
        NavigationStack {
            GeometryReader { geo in
                ZStack(alignment: .bottom) {
                    JXLPanoramaLookAroundMetalView(
                        rgbaBytes: item.rgbaBytes,
                        width: item.width,
                        height: item.height,
                        projection: item.projection,
                        yaw: yaw,
                        pitch: pitch,
                        fovDegrees: fovDegrees,
                        onAccessibilityAdjust: { dy, dp, dfov in
                            fovDegrees = min(maxAllowedFov, max(24, fovDegrees + dfov))
                            let clamped = item.projection.clampedLookAngles(
                                yaw: yaw + dy,
                                pitch: pitch + dp,
                                fovDegrees: fovDegrees,
                                aspect: viewportAspect
                            )
                            yaw = clamped.yaw
                            pitch = clamped.pitch
                        }
                    )
                    .ignoresSafeArea(edges: .bottom)
                    .gesture(lookDragGesture)
                    .simultaneousGesture(fovMagnifyGesture)
                    .accessibilityLabel(item.projection.isFull360 ? "360 degree panorama" : "Interactive panorama")
                    .accessibilityHint("Drag to look around, pinch to zoom, or use VoiceOver actions.")
                    .accessibilityIdentifier("jxl-scene-pano-surface")

                    Text(motion.isActive
                         ? "Move device or drag to look around"
                         : "Drag to look around \u{00B7} pinch to zoom")
                        .font(.caption.weight(.medium))
                        .padding(.horizontal, 14)
                        .padding(.vertical, 8)
                        .glassEffect(.regular, in: .capsule)
                        .padding(.bottom, 20)
                }
                .onAppear {
                    viewportAspect = Float(max(1, geo.size.width) / max(1, geo.size.height))
                    fovDegrees = defaultFov
                    pitch = item.projection.isFull360 ? 0.04 : 0
                    let clamped = item.projection.clampedLookAngles(
                        yaw: yaw,
                        pitch: pitch,
                        fovDegrees: fovDegrees,
                        aspect: viewportAspect
                    )
                    yaw = clamped.yaw
                    pitch = clamped.pitch
                }
                .onChange(of: geo.size) { _, newSize in
                    viewportAspect = Float(max(1, newSize.width) / max(1, newSize.height))
                    let clamped = item.projection.clampedLookAngles(
                        yaw: yaw,
                        pitch: pitch,
                        fovDegrees: fovDegrees,
                        aspect: viewportAspect
                    )
                    yaw = clamped.yaw
                    pitch = clamped.pitch
                }
            }
            .navigationTitle(item.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Reset") {
                        yaw = 0
                        pitch = item.projection.isFull360 ? 0.04 : 0
                        fovDegrees = defaultFov
                    }
                    .accessibilityHint("Resets heading, tilt, and zoom to center.")
                }
                if motion.isAvailable {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            if motion.isActive {
                                motion.stop()
                            } else {
                                let baseYaw = yaw
                                let basePitch = pitch
                                motion.start { dy, dp in
                                    guard !dragActive else { return }
                                    let clamped = item.projection.clampedLookAngles(
                                        yaw: baseYaw + dy,
                                        pitch: basePitch + dp,
                                        fovDegrees: fovDegrees,
                                        aspect: viewportAspect
                                    )
                                    yaw = clamped.yaw
                                    pitch = clamped.pitch
                                }
                            }
                        } label: {
                            Image(systemName: "gyroscope")
                                .symbolVariant(motion.isActive ? .fill : .none)
                        }
                        .accessibilityLabel(motion.isActive ? "Stop motion" : "Use device motion")
                        .accessibilityHint("Toggles turning your phone or tablet to look around the panorama.")
                    }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        motion.stop()
                        dismiss()
                    }
                    .accessibilityHint("Closes Look Around.")
                    .accessibilityIdentifier("jxl-scene-pano-done")
                }
            }
        }
        .presentationSizing(.page)
        .onDisappear {
            motion.stop()
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-pano-sheet")
    }

    private var lookDragGesture: some Gesture {
        DragGesture(minimumDistance: 1)
            .onChanged { value in
                if !dragActive {
                    dragActive = true
                    dragStartYaw = yaw
                    dragStartPitch = pitch
                }
                let sensitivity: Float = 0.0045 * (fovDegrees / 70.0)
                let nextYaw = dragStartYaw - Float(value.translation.width) * sensitivity
                let nextPitch = dragStartPitch + Float(value.translation.height) * sensitivity
                let clamped = item.projection.clampedLookAngles(
                    yaw: nextYaw,
                    pitch: nextPitch,
                    fovDegrees: fovDegrees,
                    aspect: viewportAspect
                )
                yaw = clamped.yaw
                pitch = clamped.pitch
            }
            .onEnded { _ in
                dragActive = false
            }
    }

    private var fovMagnifyGesture: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                if !pinchActive {
                    pinchActive = true
                    pinchStartFov = fovDegrees
                }
                let mag = Float(max(0.35, min(3.0, value.magnification)))
                fovDegrees = min(maxAllowedFov, max(24, pinchStartFov / mag))
                let clamped = item.projection.clampedLookAngles(
                    yaw: yaw,
                    pitch: pitch,
                    fovDegrees: fovDegrees,
                    aspect: viewportAspect
                )
                yaw = clamped.yaw
                pitch = clamped.pitch
            }
            .onEnded { _ in
                pinchActive = false
            }
    }
}

// MARK: - Interactive Stereographic Little Planet Studio Sheet

struct JXLLittlePlanetSheet: View {
    let item: JXLSceneLittlePlanetItem
    @ObservedObject var sceneVM: JXLSceneViewModel

    @Environment(\.dismiss) private var dismiss
    @State private var spin: Float = 0.35
    @State private var zoom: Float = 0.54
    @State private var tilt: Float = 0.0
    @State private var inverted: Bool = false
    @State private var dragStartSpin: Float = 0.35
    @State private var dragStartTilt: Float = 0.0
    @State private var dragActive = false
    @State private var pinchStartZoom: Float = 0.54
    @State private var pinchActive = false
    @State private var savedPlanetRow: JXLSceneSavedRow?
    @State private var savedToPhotos = false
    @State private var savedTick = 0

    @ViewBuilder
    private var planetContent: some View {
        VStack(spacing: 16) {
            JXLLittlePlanetMetalView(
                rgbaBytes: item.rgbaBytes,
                width: item.width,
                height: item.height,
                projection: item.projection,
                spin: spin,
                zoom: zoom,
                tilt: tilt,
                inverted: inverted,
                onAccessibilityAdjust: { dSpin, dTilt, dZoom in
                    spin += dSpin
                    tilt = min(0.55, max(-0.55, tilt + dTilt))
                    zoom = min(1.45, max(0.28, zoom + dZoom))
                }
            )
            .accessibilityLabel("Little planet projection")
            .accessibilityHint("Drag to spin and tilt, pinch to zoom, or use VoiceOver actions.")
            .aspectRatio(1, contentMode: .fit)
            .frame(minHeight: 200)
            .clipShape(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 24, style: .continuous)
                    .strokeBorder(.primary.opacity(0.08), lineWidth: 1)
            )
            .gesture(planetDragGesture)
            .simultaneousGesture(planetPinchGesture)
            .padding(.horizontal, 20)
            .padding(.top, 12)

            Picker("Projection", selection: $inverted) {
                Text("Little Planet").tag(false)
                Text("Invert").tag(true)
            }
            .modifier(JXLAdaptiveSegmentedPickerStyle())
            .padding(.horizontal, 20)
            .accessibilityHint("Switches between outward Little Planet and inverted sky tunnel projection.")
            .accessibilityIdentifier("jxl-scene-planet-mode")

            Text("Drag to spin and tilt \u{00B7} pinch to zoom")
                .font(.caption)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 20)

            if let row = savedPlanetRow, !row.isSaving, let url = row.fileURL {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 10) { savedPlanetBarContents(row: row, url: url) }
                    VStack(alignment: .leading, spacing: 8) { savedPlanetBarContents(row: row, url: url) }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 10)
                .glassEffect(.regular, in: .rect(cornerRadius: 16))
                .padding(.horizontal, 20)
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("jxl-scene-planet-saved-bar")
            }

            Spacer(minLength: 0)
        }
    }

    @ViewBuilder
    private func savedPlanetBarContents(row: JXLSceneSavedRow, url: URL) -> some View {
        Text(row.note)
            .font(.caption.monospacedDigit())
            .foregroundStyle(.secondary)
        Spacer(minLength: 8)
        ShareLink(item: url) {
            Label("Share", systemImage: "square.and.arrow.up")
        }
        .buttonStyle(.bordered)
        .controlSize(.small)

        Button(savedToPhotos ? "Saved" : "Photos") {
            Task {
                if await sceneVM.saveRowToPhotos(row) {
                    savedToPhotos = true
                    savedTick += 1
                }
            }
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(savedToPhotos)
    }

    var body: some View {
        NavigationStack {
            ViewThatFits(in: .vertical) {
                planetContent
                ScrollView {
                    planetContent
                        .padding(.bottom, 16)
                }
            }
            .safeAreaBar(edge: .bottom, spacing: 0) {
                Button {
                    Task {
                        savedToPhotos = false
                        savedPlanetRow = await sceneVM.saveLittlePlanet(
                            from: item,
                            spin: spin,
                            zoom: zoom,
                            tilt: tilt,
                            inverted: inverted
                        )
                    }
                } label: {
                    HStack(spacing: 8) {
                        if sceneVM.isSaving {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "square.and.arrow.down")
                        }
                        Text(sceneVM.isSaving ? "Saving JPEG XL" : "Save JPEG XL")
                            .font(.headline)
                    }
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 6)
                }
                .buttonStyle(.glassProminent)
                .controlSize(.large)
                .disabled(sceneVM.isSaving)
                .padding(.horizontal, 20)
                .padding(.top, 10)
                .padding(.bottom, 12)
                .accessibilityHint("Renders and saves this Little Planet view as a JPEG XL file.")
                .accessibilityIdentifier("jxl-scene-planet-save")
            }
            .navigationTitle("Little Planet")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Reset") {
                        spin = 0.35
                        zoom = 0.54
                        tilt = 0.0
                        inverted = false
                    }
                    .accessibilityHint("Resets spin, tilt, zoom, and projection mode.")
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done", systemImage: "checkmark") {
                        dismiss()
                    }
                    .accessibilityHint("Closes Little Planet studio.")
                    .accessibilityIdentifier("jxl-scene-planet-done")
                }
            }
            .sensoryFeedback(.success, trigger: savedTick)
        }
        .presentationSizing(.page)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("jxl-scene-planet-sheet")
    }

    private var planetDragGesture: some Gesture {
        DragGesture(minimumDistance: 1)
            .onChanged { value in
                if !dragActive {
                    dragActive = true
                    dragStartSpin = spin
                    dragStartTilt = tilt
                }
                spin = dragStartSpin + Float(value.translation.width) * 0.008
                let nextTilt = dragStartTilt + Float(value.translation.height) * 0.004
                tilt = min(0.55, max(-0.55, nextTilt))
            }
            .onEnded { _ in
                dragActive = false
            }
    }

    private var planetPinchGesture: some Gesture {
        MagnifyGesture()
            .onChanged { value in
                if !pinchActive {
                    pinchActive = true
                    pinchStartZoom = zoom
                }
                let mag = Float(max(0.35, min(3.0, value.magnification)))
                zoom = min(1.45, max(0.28, pinchStartZoom * mag))
            }
            .onEnded { _ in
                pinchActive = false
            }
    }
}


private struct JXLSceneSourceThumbnailView: View {
    let frame: JXLPanoramaSourceFrame
    let targetPixelSize: CGSize
    @State private var loadedImage: UIImage?

    private var maxPixelSide: CGFloat {
        max(targetPixelSize.width, targetPixelSize.height)
    }

    private var shownImage: UIImage {
        if let loadedImage { return loadedImage }
        if let assetID = frame.assetLocalIdentifier,
           let cached = JXLPhotoThumbnailCache.shared.cachedImage(assetIdentifier: assetID, targetSize: targetPixelSize) {
            return cached
        }
        if let fileCached = JXLThumbnails.shared.cachedImage(atPath: frame.fileURL.path, maxPixel: maxPixelSide) {
            return fileCached
        }
        return frame.thumbnail
    }

    var body: some View {
        Image(uiImage: shownImage)
            .resizable()
            .task(id: "\(frame.fileURL.path)#\(frame.assetLocalIdentifier ?? "")#\(Int(targetPixelSize.width))x\(Int(targetPixelSize.height))") {
                if let assetID = frame.assetLocalIdentifier,
                   let photoThumb = await JXLPhotoThumbnailCache.shared.loadThumbnail(
                       assetIdentifier: assetID,
                       targetSize: targetPixelSize
                   ) {
                    if !Task.isCancelled {
                        loadedImage = photoThumb
                    }
                    return
                }
                if JXLThumbnails.shared.cachedImage(atPath: frame.fileURL.path, maxPixel: maxPixelSide) != nil {
                    return
                }
                if let fileThumb = await JXLThumbnails.shared.load(
                    sourcePath: frame.fileURL.path,
                    fallbackOutputPath: nil,
                    maxPixel: maxPixelSide,
                    crop: nil
                ), !Task.isCancelled {
                    loadedImage = fileThumb
                }
            }
    }
}
